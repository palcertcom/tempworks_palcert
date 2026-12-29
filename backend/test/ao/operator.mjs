import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { startThrowawayCluster } from '../../scripts/release/lib/throwaway-pg.mjs';
import { buildSynthetic } from './synthetic.mjs';
import { buildOrdered } from './ordered-layout.mjs';
import { fingerprint, layout } from './identity.mjs';
import { run } from '../../scripts/ops/ao1/engine.mjs';
const require = createRequire(import.meta.url);
const { Client } = require('pg');
const { loadReleaseFiles } = require('../../dist/src/schema/schema-readiness');
const { AoAdmission } = require('../../dist/src/ao/admission');
const lock = require('../../prisma/release/ao/tier-s.lock.json');
const exceptions = loadReleaseFiles().fkExceptions.file.exceptions;
const ordered = process.argv[2] === '--ordered-18';
assert.equal(process.argv.length, ordered ? 3 : 2);
assert(
  !existsSync('.env') &&
    !Object.keys(process.env).some((k) =>
      /^(AO1_DATABASE_URL|DATABASE_URL|DIRECT_URL|PGHOST|PGPORT|PGDATABASE|PGPASSWORD|PGUSER|PGSERVICE)$/.test(
        k,
      ),
    ),
);
const cluster = await startThrowawayCluster('ao1-operator');
try {
  const connect = async (db) => {
    const c = new Client({ connectionString: cluster.url(db) });
    await c.connect();
    return c;
  };
  cluster.psql('postgres', 'CREATE DATABASE tier_s');
  const setup = await connect('tier_s');
  const server = (await setup.query('SHOW server_version')).rows[0].server_version;
  const major = server.split('.')[0];
  assert(['16', '18'].includes(major));
  const build = (c) => buildSynthetic(c, exceptions);
  if (ordered) {
    assert.equal(major, '18');
    await buildOrdered(cluster, setup, build, lock[major]);
  } else await build(setup);
  await setup.end();
  const name = 'ao_lab_' + major;
  cluster.psql('postgres', 'CREATE DATABASE ' + name + ' TEMPLATE tier_s');
  const url = cluster.url(name);
  const withDb = async (fn) => {
    const c = await connect(name);
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };
  const original = await withDb(layout);
  const snapshot = () => withDb((c) => fingerprint(c, original, exceptions));
  const before = await snapshot();
  assert.equal(before.count, 285);
  assert.equal(before.triggerCount, 324);
  const cli = (args, expected, extra = {}) => {
    const r = spawnSync(process.execPath, ['scripts/ops/ao1.mjs', ...args], {
      env: { PATH: process.env.PATH, AO1_DATABASE_URL: url, ...extra },
      encoding: 'utf8',
      timeout: 120000,
    });
    assert(![r.stdout, r.stderr].join('').includes(cluster.password));
    const report = r.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const result = report.at(-1);
    if (expected === 'READY_FOR_REVIEW') {
      const meta = report.find((x) => x.phase === 'LAYOUT_VS_ORIGINAL');
      assert.equal(meta.read_only_now, 'on');
      assert.equal(Number(meta.visible_columns), 1118);
      assert.equal(Number(meta.ordered_diff), ordered ? 0 : 24);
    }
    console.log(result.reason ?? result.status, result.stage ?? '', result.sqlState ?? '');
    assert.equal(result.reason ?? result.status, expected);
    assert.equal(r.status, result.reason ? 1 : 0);
    return { ...result, revision: report.find((x) => x.revision)?.revision };
  };
  const check = ['AO1-CHECK'];
  const backup = 'restore-trial-001',
    actor = 'operator-01';
  const args = (ticket) => ['AO1-APPLY', ticket, backup, actor, '--backup-verified-writers-stopped'];
  cli(['AO1-APPLY'], 'AO1_EXPLICIT_APPLY');
  cli(['AO1-APPLY', '--guided'], 'AO1_INTERACTIVE_CONSOLE_REQUIRED');
  cli(check, 'AO1_TLS_MODE', {
    AO1_DATABASE_URL: 'postgresql://demo:unused@fake.db.ondigitalocean.com:25060/staging?sslmode=require',
  });
  cli(check, 'AO1_MISSING_AO1_DATABASE_URL', { AO1_DATABASE_URL: '', DATABASE_URL: url });
  cli(check, 'AO1_TLS_DISABLED', { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  cli(check, 'AO1_TARGET_URL', { AO1_DATABASE_URL: cluster.url('tier_s') });
  const first = cli(check, 'READY_FOR_REVIEW');
  assert.equal(first.profile, ordered ? 'ordered-18' : Number(major));
  assert.deepEqual(await snapshot(), before);
  let ticket = first.receipt;
  if (ordered) {
    cli(args('1000000000.' + '0'.repeat(64)), 'AO1_STALE_RECEIPT');
    await withDb(async (c) => {
      cli(args(ticket), 'AO1_DRAIN_REQUIRED');
      await c.query("SELECT pg_advisory_lock(hashtextextended('tw:ao1:writer-generation',0))");
      cli(args(ticket), 'AO1_OVERLAP');
    });
    const u = new URL(url);
    const simulate = async (stop, options = {}) =>
      withDb(async (c) => {
        const query = c.query.bind(c);
        let n = 0;
        c.query = (q, ...params) => {
          if (stop === 1 && typeof q === 'string' && q.startsWith('CREATE TABLE') && ++n === 2)
            throw Error('CUT');
          // Fault injection at the driver boundary, never mutate fixture records.
          if (stop === -1 && typeof q === 'string' && q.startsWith('FETCH FORWARD') && ++n === 1)
            return query(q, ...params).then((result) => {
              assert.ok(result.rows.length);
              result.rows[0].h[0] ^= 1;
              return result;
            });
          return query(q, ...params);
        };
        return run(
          c,
          {
            mode: 'AO1-APPLY',
            endpoint: [u.hostname, u.port, u.pathname],
            local: true,
            ticket,
            backup,
            actor,
            ...options,
          },
          (event) => {
            if (event.stage === stop) throw Error('CUT');
          },
        );
      });
    await assert.rejects(simulate(1), /CUT/);
    assert.deepEqual(await snapshot(), before);
    await assert.rejects(simulate(91), /CUT/);
    const resume = cli(check, 'RESUME_REVIEW');
    assert.equal(resume.stage, 91);
    ticket = resume.receipt;
    await assert.rejects(simulate(-1), /AO1_PRESERVATION/);
    await assert.rejects(simulate(102, { backup: 'other-backup' }), /AO1_PRESERVATION/);
    await assert.rejects(simulate(102), /CUT/);
    const post = cli(check, 'RESUME_REVIEW');
    assert.equal(post.stage, 102);
    ticket = post.receipt;
  }

  // Exercise the same interactive console used on mobile in a real Linux PTY.
  async function guided(confirm) {
    const proc = spawn('script', ['-qec', 'node scripts/ops/ao1.mjs AO1-APPLY --guided', '/dev/null'], {
      env: { PATH: process.env.PATH, TERM: 'dumb', AO1_DATABASE_URL: url },
      timeout: 120000,
    });
    let log = '',
      index = 0;
    const steps = [
      ['restore test reference', backup],
      ['Approved operator ID', actor],
      ['exact database name', confirm ? 'APPLY ' + name : 'APPLY other'],
    ];
    proc.stdout.on('data', (chunk) => {
      log += chunk.toString();
      if (index < steps.length && log.includes(steps[index][0])) proc.stdin.write(steps[index++][1] + '\n');
    });
    const code = await new Promise((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', resolve);
    });
    assert(!log.includes(cluster.password));
    assert.equal(index, 3);
    assert.equal(code, confirm ? 0 : 1);
    const final = log
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{"status":'))
      .at(-1);
    assert.ok(final);
    const result = JSON.parse(final);
    assert.equal(result.reason ?? result.status, confirm ? 'APPLIED_WRITES_DISABLED' : 'AO1_CANCELLED');
    console.log('GUIDED', result.reason ?? result.status);
    return result;
  }
  const mobile = major === '18' && !ordered;
  if (mobile) {
    await guided(false);
    assert.deepEqual(await snapshot(), before);
  }
  const done = mobile ? await guided(true) : cli(args(ticket), 'APPLIED_WRITES_DISABLED');
  assert.equal(done.originalRows, 285);
  assert.equal(done.resolved, 228);
  assert.equal(done.writes, 'DISABLED');
  cli(check, 'VERIFIED_NOOP');
  cli(args(ticket), ordered ? 'VERIFIED_NOOP' : 'AO1_STALE_RECEIPT');
  assert.deepEqual(await snapshot(), before);
  await withDb(async (c) => {
    const e = (await c.query('SELECT epoch FROM release_compatibility_epochs')).rows;
    assert.equal(e.length, 1);
    assert.deepEqual((await c.query('SELECT action FROM release_control_events')).rows, [
      { action: 'WRITES_DISABLED' },
    ]);
    const admission = new AoAdmission(c, 'NEW', first.revision, e[0].epoch);
    await admission.start();
  });
  if (ordered) {
    cluster.psql(name, 'CREATE TABLE unreviewed_drift(id int)');
    cli(check, 'AO1_UNRECOGNIZED_CATALOG');
  }
  console.log(
    JSON.stringify({
      server,
      profile: first.profile,
      rows: before.count,
      originalTables: Object.keys(original).length,
      triggers: before.triggerCount,
      legacyOrphans: Object.keys(before.orphans).length,
      matched: done.resolved,
      verdict: 'PASS_OPERATOR',
    }),
  );
} finally {
  await cluster.stop();
}
