// Synthetic lab only. No external dump, URL, application secrets or live service.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { startThrowawayCluster } from '../../scripts/release/lib/throwaway-pg.mjs';
import { buildSynthetic } from './synthetic.mjs';
import { buildManaged, fastDefaults } from './managed-layout.mjs';
import { randomBytes } from 'node:crypto';
import { buildOrdered } from './ordered-layout.mjs';
import { fingerprint, layout, catalog, digest } from './identity.mjs';
import { predeploy, authorization } from '../../scripts/ops/ao1/predeploy.mjs';
const require = createRequire(import.meta.url);
const { Client } = require('pg');
const exceptions = require('../../dist/src/schema/schema-readiness').loadReleaseFiles().fkExceptions.file
  .exceptions;
const lock = require('../../prisma/release/ao/tier-s.lock.json');
const managed = process.argv[2] === '--managed-18';
const ordered = managed || process.argv[2] === '--ordered-18';
assert.equal(process.argv.length, ordered ? 3 : 2);
assert(
  !existsSync('.env') &&
    !Object.keys(process.env).some((k) =>
      /^(AO1_|DATABASE_URL$|DIRECT_URL$|PGHOST|PGPORT|PGDATABASE|PGPASSWORD|PGUSER|PGSERVICE)/.test(k),
    ),
);
const cluster = await startThrowawayCluster('ao1-job');
try {
  async function session(db, fn) {
    const client = new Client({ connectionString: cluster.url(db) });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }
  cluster.psql('postgres', 'CREATE DATABASE tier_s');
  const server = await session('tier_s', async (c) => {
    const version = (await c.query('SHOW server_version')).rows[0].server_version;
    const build = (client) => buildSynthetic(client, exceptions);
    if (ordered) {
      assert.equal(version.split('.')[0], '18');
      await buildOrdered(cluster, c, build, lock[18]);
    } else await build(c);
    return version;
  });
  const major = server.split('.')[0];
  assert(['16', '18'].includes(major));
  const db = 'ao_lab_' + major;
  if (managed) {
    buildManaged(cluster);
    cluster.psql('postgres', 'CREATE DATABASE ' + db + ' OWNER doadmin TEMPLATE managed_seed');
    assert.match(cluster.password, /^[a-zA-Z0-9_-]{24}$/);
    cluster.psql('postgres', "ALTER ROLE doadmin LOGIN PASSWORD '" + cluster.password + "'");
  } else cluster.psql('postgres', 'CREATE DATABASE ' + db + ' TEMPLATE tier_s');
  const url = managed ? cluster.url(db).replace('://postgres:', '://doadmin:') : cluster.url(db);
  const u = new URL(url),
    endpoint = [u.hostname, u.port, u.pathname];
  const original = await session(db, layout);
  const snapshot = () => session(db, (c) => fingerprint(c, original, exceptions));
  const state = () => session(db, async (c) => digest(await catalog(c)));
  const before = await snapshot(),
    initial = await state();
  assert.equal(before.count, 285);
  assert.equal(before.triggerCount, 324);
  const commit = 'c'.repeat(40),
    target = u.host + u.pathname,
    profile = managed ? 'managed-18' : ordered ? 'ordered-18' : major;
  const env = {
    PATH: process.env.PATH,
    AO1_DATABASE_URL: url,
    AO1_EXPECTED_TARGET: target,
    AO1_SERVICE_COMMIT: commit,
  };
  const backup = 'verified-lab-restore',
    actor = 'lab-agent-01';
  const permit = (action = 'APPLY', delta = 1800) =>
    [
      action,
      commit,
      target,
      profile,
      new Date(Date.now() + delta * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      backup,
      actor,
      'RESTORE_VERIFIED_WRITERS_STOPPED',
    ].join('|');
  const checks = [];
  function job(expected, approval, extra = {}, args = []) {
    const out = spawnSync(process.execPath, ['scripts/ops/ao1.mjs', 'PRE_DEPLOY', ...args], {
      encoding: 'utf8',
      timeout: 180000,
      env: { ...env, AO1_APPROVAL: approval, ...extra },
    });
    for (const secret of [
      cluster.password,
      backup,
      actor,
      commit,
      'receipt',
      'RESTORE_VERIFIED_WRITERS_STOPPED',
    ])
      assert(!(out.stdout + out.stderr).includes(secret));
    const report = out.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const result = report.at(-1);
    console.log(result.reason ?? result.status, result.stage ?? '', result.sqlState ?? '');
    assert.equal(result.reason ?? result.status, expected);
    assert.equal(out.status, result.status === 'STOP' ? 1 : 0);
    if (expected === 'APPLIED_WRITES_DISABLED') {
      assert.equal(result.postcheck, 'VERIFIED_NOOP');
      assert.equal(result.originalRows, 285);
      assert.equal(result.resolved, 228);
      assert.equal(result.writes, 'DISABLED');
      assert.equal(report.filter((o) => o.phase === 'TARGET' && o.ro === 'on').length, 3);
    }
    if (expected === 'VERIFIED_NOOP') {
      assert.equal(report.filter((o) => o.phase === 'TARGET').length, 1);
      assert(!report.some((o) => o.phase?.endsWith('_VERIFIED')));
    }
    checks.push(expected);
    return report;
  }
  job('AO1_JOB_ARGUMENTS', permit(), {}, ['--guided']);
  job('AO1_DEPLOY_TARGET', permit(), { AO1_EXPECTED_TARGET: target + 'wrong' });
  job('AO1_SERVICE_COMMIT', permit(), { AO1_SERVICE_COMMIT: '' });
  job('AO1_TLS_DISABLED', permit(), { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  const denied = job('AO1_APPROVAL_REQUIRED');
  assert.equal(String(denied.find((e) => e.phase === 'CHECKED').profile), profile);
  if (managed) {
    const admission = require('../../dist/src/ao/admission');
    assert.equal(initial, admission.managed18.pre);
    assert.notEqual(
      admission.layoutManifest(admission.managed18.post),
      admission.layoutManifest(admission.ordered18.post),
    );
    job('AO1_RELEASE_APPROVAL', permit().replace('managed-18', 'ordered-18'));
    job('AO1_OPERATOR_ROLE', permit(), { AO1_DATABASE_URL: cluster.url(db) });
    await session(db, async (c) => {
      const raw = await catalog(c);
      for (const [t, n] of Object.entries(fastDefaults)) assert.equal(raw['attr:' + t + '.' + n], '/t');
      assert.equal(raw['col:agencies.tenantId#attnum'], '28');
    });
  }
  const rejected = (value, reason) =>
    assert.throws(() => authorization({ stage: 0, profile }, { ...env, AO1_APPROVAL: value }), reason);
  rejected(permit().replace(backup, 'none'), /AO1_ATTESTATION/);
  rejected(permit().replace(actor, ''), /AO1_ATTESTATION/);
  rejected(permit().replace('STOPPED', 'ACTIVE'), /AO1_ATTESTATION/);
  rejected(permit().replace(target, 'wrong'), /AO1_APPROVAL_TARGET/);
  rejected(permit().replace(commit, 'e'.repeat(40)), /AO1_RELEASE_APPROVAL/);
  rejected(permit().replace(/\d{4}-\d\d-\d\dT/, '2026-02-31T'), /AO1_APPROVAL_TIME/);
  rejected(permit('RESUME-91'), /AO1_STAGE_APPROVAL/);
  if (ordered) {
    job('AO1_APPROVAL_WINDOW', permit('APPLY', -60));
    job('AO1_APPROVAL_WINDOW', permit('APPLY', 7200));
    job('AO1_RELEASE_APPROVAL', permit(), { AO1_SERVICE_COMMIT: 'b'.repeat(40) });
    await session(db, async (c) => {
      job('AO1_DRAIN_REQUIRED', permit());
      await c.query("SELECT pg_advisory_lock(hashtextextended('tw:ao1:writer-generation',0))");
      job('AO1_OVERLAP', permit());
    });
  }
  assert.equal(await state(), initial);
  assert.deepEqual(await snapshot(), before);
  let action = 'APPLY';
  if (major === '18' && !ordered) {
    // Crash between independently committed indexes. No production fault flag.
    await assert.rejects(
      session(db, (c) =>
        predeploy(c, { local: true, endpoint }, { ...env, AO1_APPROVAL: permit() }, (event) => {
          if (event.stage === 91) throw Error('SIMULATED_EXIT');
        }),
      ),
      /SIMULATED_EXIT/,
    );
    const partial = await state();
    assert.notEqual(partial, initial);
    job('AO1_STAGE_APPROVAL', permit());
    job('AO1_STAGE_APPROVAL', permit('RESUME-90'));
    action = 'RESUME-91';
    job('AO1_PRESERVATION', permit(action).replace(backup, 'other-restore'));
    assert.equal(await state(), partial);
    assert.deepEqual(await snapshot(), before);
  }
  const report = job('APPLIED_WRITES_DISABLED', permit(action));
  assert.deepEqual(
    report.filter((e) => e.phase === 'INDEX_VERIFIED').map((e) => e.stage),
    action === 'APPLY' ? [90, 91, 92, 93, 94] : [92, 93, 94],
  );
  const log = () =>
    session(db, async (c) => {
      const rows = async (table) =>
        (await c.query('SELECT xmin::text AS tx, * FROM public.' + table + ' ORDER BY 1,2')).rows;
      const histories = await rows('release_migration_history'),
        events = await rows('release_control_events'),
        epochs = await rows('release_compatibility_epochs');
      assert.equal(histories.length, 4);
      assert.equal(epochs.length, 1);
      assert.equal(events.length, 1);
      assert.equal(events[0].action, 'WRITES_DISABLED');
      assert.equal(events[0].detail.predeploy.action, action);
      assert.equal(events[0].detail.predeploy.revision, commit);
      return digest([histories, events, epochs, await catalog(c)]);
    });
  const after = await log();
  // Subsequent deploys require no active grant and can coexist with another session.
  await session(db, async (c) => {
    await c.query("SELECT pg_advisory_lock(hashtextextended('tw:ao1:writer-generation',0))");
    job('VERIFIED_NOOP');
  });
  job('VERIFIED_NOOP', permit());
  assert.equal(await log(), after);
  assert.deepEqual(await snapshot(), before);
  if (managed) {
    await managedServer(url);
    assert.equal(await log(), after);
    assert.deepEqual(await snapshot(), before);
    cluster.psql(db, 'ALTER TABLE agencies ALTER COLUMN "name" SET STATISTICS 71');
    job('AO1_UNRECOGNIZED_CATALOG', permit());
  } else if (ordered) {
    cluster.psql(db, 'CREATE TABLE synthetic_drift(id int)');
    job('AO1_UNRECOGNIZED_CATALOG', permit());
  }
  console.log(
    JSON.stringify({
      server,
      profile,
      originalTables: Object.keys(original).length,
      rows: before.count,
      triggers: before.triggerCount,
      action,
      checks,
      history: 4,
      epochs: 1,
      events: 1,
      writes: 'DISABLED',
      verdict: 'PASS_PRE_DEPLOY',
    }),
  );
} finally {
  await cluster.stop();
}

async function managedServer(url) {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const secrets = Object.fromEntries(
    ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'JWT_REFRESH_DIGEST_SECRET', 'FINANCE_PREVIEW_SECRET'].map((k) => [
      k,
      randomBytes(32).toString('hex'),
    ]),
  );
  const child = spawn(
    process.execPath,
    ['--require', './test/security/lib/egress-guard.cjs', 'dist/src/main.js'],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: 'production',
        TZ: 'UTC',
        PORT: '0',
        DATABASE_URL: url,
        ...secrets,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
      killSignal: 'SIGKILL',
    },
  );
  const exited = once(child, 'exit');
  try {
    const ready = await new Promise((resolve, reject) => {
      let text = '';
      function onData(data) {
        text += data;
        const m = /AO-1 ready (\{[^\n]+\})/.exec(text);
        if (m) resolve(JSON.parse(m[1]));
      }
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      exited.then(() => reject(Error('entry stopped: ' + (text.match(/AO_[A-Z_]+/g) ?? []).join(','))));
    });
    assert.equal(ready.resolved, 228);
    const res = await fetch('http://127.0.0.1:' + ready.port + '/api/v1/auth/me', {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.status, 401);
    console.log('MANAGED_ENTRY_OK 228 HTTP_401');
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
}
