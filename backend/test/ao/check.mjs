import { buildOrdered } from './ordered-layout.mjs';
import { writers } from './writers.mjs';
import { verifyCoverage } from './coverage.mjs';
import assert from 'node:assert/strict';
import { exercise } from './runtime.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { startThrowawayCluster } from '../../scripts/release/lib/throwaway-pg.mjs';
import {
  verifyManifest,
  HISTORICAL_MIGRATIONS,
  migrationChecksum,
  BACKEND,
} from '../../scripts/release/release-manifest.mjs';
import { loadSpec } from '../../scripts/release/reconcile-production-schema.mjs';
import {
  HISTORY_DDL,
  driftStatements,
  seed,
} from '../../../docs/software2-improvements/evidence/ao-1a/tools/fixture-lib.mjs';
import {
  SESSION_SETTINGS,
  splitSql,
} from '../../../docs/software2-improvements/evidence/ao-1a/tools/lib.mjs';
import { catalog, layout, fingerprint, assertAdditions, sha, digest, qi } from './identity.mjs';
import { execFileSync } from 'node:child_process';
import { behavior, inventory, sqlReview, mutations } from './controls.mjs';
import { readiness, parentProbes, reconcile, contention } from './reconcile.mjs';
import { readProjection, withApplicationClient } from './projection.mjs';
// Synthetic only. Never accept a connection URL, existing database or dump.

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const { runReadOnlyReadiness, loadReleaseFiles } = require('../../dist/src/schema/schema-readiness.js');
const release = join(BACKEND, 'prisma/release');
const files = loadReleaseFiles(release);
const legacy = async (c) => (await runReadOnlyReadiness(c, files)).failures;
async function build(c) {
  const { spec, baseline } = loadSpec();
  // Only fixture construction may introduce drift and historical synthetic rows.
  for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql'])
    await c.query(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
  await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
  await c.query(HISTORY_DDL);
  for (const n of HISTORICAL_MIGRATIONS)
    await c.query(
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, now(), $2, 'synthetic Tier S (pilot)', now(), 1)`,
      [migrationChecksum(n), n],
    );
  await c.query('BEGIN');
  for (const s of await driftStatements(c, spec)) {
    if (typeof s === 'string') {
      await c.query(s);
      continue;
    }
    const ix = (
      await c.query(
        `SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`,
        [s.name],
      )
    ).rowCount;
    await c.query(
      ix
        ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}`
        : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`,
    );
  }
  await c.query('COMMIT');

  const seeded = await seed(c, spec, baseline);
  assert.deepEqual(seeded.failures, []);
  assert.equal(seeded.tablesSeeded, 87);
  for (const e of exceptions) {
    const col = qi(e.column),
      table = qi(e.table);
    await c.query(`UPDATE ${table} SET ${col}=$1 WHERE id::text=(SELECT min(id::text) FROM ${table})`, [
      'fixture-missing-' + e.column,
    ]);
  }
  for (const sql of [...SESSION_SETTINGS, 'SET standard_conforming_strings=on', "SET client_encoding='UTF8'"])
    await c.query(sql);
}
const exceptions = files.fkExceptions.file.exceptions;
const dir = join(release, 'ao');
const read = (file) => readFileSync(join(dir, file), 'utf8');
const rawSpec = read('ao-spec.json');
const spec = JSON.parse(rawSpec);
const sqlFiles = ['001-structures.sql', '002-columns.sql', '003-concurrent.sql'];
const hashSpec = sha(rawSpec);
const scripts = sqlFiles.map((file) => {
  const raw = read(file);
  return { file, raw, hash: sha(raw), commands: splitSql(raw).map((x) => x.sql) };
});
const descriptors = scripts.map(({ file, hash, commands }) => ({ file, hash, count: commands.length }));
const key = (r) => r.code + ' ' + r.object;
const diagnostics = (rs) => rs.map(key).sort();
const evidence = { tier: 'S', operations: 'HOLD', descriptors, spec: hashSpec };
assert.deepEqual(verifyManifest(), []);
const ordered = process.argv[2] === '--ordered-18';
assert.equal(process.argv.length, ordered ? 3 : 2);
assert.equal(process.cwd(), BACKEND, 'Run from backend using the additive-compat gate');
assert.equal(
  existsSync(join(BACKEND, '.env')),
  false,
  'The synthetic runner needs an isolated build directory',
);
assert.ok(
  !Object.keys(process.env).some((k) =>
    /^(?:DATABASE_URL|DIRECT_URL|PGHOST|PGPORT|PGDATABASE|PGSERVICE|PGUSER|PGPASSWORD)$/.test(k),
  ),
  'External DB configuration refused',
);
assert.deepEqual(
  readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort(),
  sqlFiles,
);
const lock = JSON.parse(read('tier-s.lock.json'));
assert.equal(hashSpec, lock.spec);
assert.equal(sha(read('tier-s.prisma')), lock.prisma);
assert.equal(sha(read('application.prisma')), lock.application);
sqlReview(scripts, lock);
evidence.sqlTamperChecks = mutations(scripts, lock);
const cluster = await startThrowawayCluster('ao1');
try {
  cluster.psql('postgres', 'CREATE DATABASE tier_s');
  const c = new Client({ connectionString: cluster.url('tier_s') });
  await c.connect();
  try {
    evidence.server = (await c.query('SHOW server_version')).rows[0].server_version;
    const major = evidence.server.split('.')[0];
    assert.ok(['16', '18'].includes(major));
    if (ordered) assert.equal(major, '18');
    const profile = ordered ? await buildOrdered(cluster, c, build, lock[major]) : lock[major];
    if (!ordered) await build(c);
    evidence.layout = ordered ? 'ordered-18' : 'reference';
    const initial = await legacy(c);
    assert.equal(initial.length, 249);
    const old = await layout(c),
      before = await catalog(c);
    const snapshot = async () => fingerprint(c, old, exceptions);
    const data = await snapshot();
    assert.equal(Object.keys(old).length, 88);
    assert.equal(data.count, 285);
    assert.ok(data.microseconds > 0);
    assert.equal(data.triggerCount, 324);
    assert.equal(Object.keys(data.orphans).length, 6);
    assert.ok(Object.values(data.orphans).every((o) => o.count === 1));
    const { tables, ...stats } = data;
    evidence.data = { ...stats, tables: Object.keys(tables).length, sha256: digest(tables) };
    evidence.pre = digest(before);
    assert.equal(evidence.pre, profile.pre);
    assert.deepEqual(diagnostics(initial), lock.initial);
    const preflight = sha(JSON.stringify(evidence));
    evidence.preflight = preflight;
    const actor = (await c.query('SELECT current_user AS actor')).rows[0].actor;
    const history = [];
    const steps = [];
    async function verifyPreserved() {
      const now = await catalog(c);
      for (const [k, v] of Object.entries(before)) assert.equal(now[k], v, k);
      assert.deepEqual(await snapshot(), data);
      return digest(now);
    }
    // A completed, identical replay is a read-only verification. Never adopt
    // partial history or attempt to recover an index on an unknown schema.
    const apply = async () => {
      const current = digest(await catalog(c));
      if (current === profile.post) {
        assert.equal(history.length, scripts.length);
        await readiness(c, current, history, data, snapshot);
        return 'verified-no-op';
      }
      assert.equal(current, profile.pre, 'refuse unknown or partial state');
      for (const { file, commands, hash } of scripts) {
        const concurrent = file === '003-concurrent.sql';
        if (!concurrent) await c.query('BEGIN');
        const started = (await c.query('SELECT clock_timestamp()::text AS t')).rows[0].t;
        for (const sql of commands) {
          assert.equal(/^CREATE (UNIQUE )?INDEX CONCURRENTLY /.test(sql), concurrent);
          await c.query(sql);
          steps.push(await verifyPreserved());
          assert.equal(steps.at(-1), profile.steps[steps.length - 1], file + ' step ' + steps.length);
        }
        if (concurrent) await c.query('BEGIN');
        const row = [file, 'AO1-S', file, hash, hashSpec, preflight, actor, started, commands.length];
        await c.query(
          `INSERT INTO release_migration_history
        (id,"releaseId","migrationName","sqlSha256","specSha256","gateEvidenceSha256","executedBy","startedAt","finishedAt",status,"statementCount")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp(),'APPLIED',$9)`,
          row,
        );
        await c.query('COMMIT');
        history.push(row);
      }
      return 'applied';
    };
    assert.equal(await apply(), 'applied');
    evidence.replay = await apply();
    assert.equal(evidence.replay, 'verified-no-op');
    await assertAdditions(c, spec, old);
    evidence.post = await verifyPreserved();
    assert.deepEqual(steps, profile.steps);
    assert.equal(evidence.post, profile.post);
    evidence.steps = steps;
    evidence.relationships = await inventory(c, spec);
    evidence.behavior = await behavior(c, spec, major);
    const final = await legacy(c);
    evidence.initial = diagnostics(initial);
    evidence.final = diagnostics(final);
    assert.deepEqual(evidence.final, lock.final);
    const ops = loadSpec().spec.operations;
    evidence.decisions = reconcile(evidence.initial, evidence.final, ops, before, await catalog(c), spec);
    evidence.parents = await parentProbes(c, ops, spec);
    const other = new Client({ connectionString: cluster.url('tier_s') });
    await other.connect();
    try {
      evidence.rowLocks = await contention(c, other, ops);
    } finally {
      await other.end();
    }
    const prisma = (...args) =>
      execFileSync('node_modules/.bin/prisma', args, {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DATABASE_URL: cluster.url('tier_s'),
          DOTENV_CONFIG_QUIET: 'true',
          CHECKPOINT_DISABLE: '1',
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const diff = prisma(
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/release/ao/tier-s.prisma',
      '--script',
      '--exit-code',
    );
    assert.equal(splitSql(diff).length, 0);
    evidence.prismaDiff = 0;
    evidence.projection = await readProjection(BACKEND, read('tier-s.prisma'), prisma, cluster.url('tier_s'));
    assert.equal(evidence.projection.reads, data.count - 13 + history.length);
    const check = () => readiness(c, profile.post, history, data, snapshot);
    evidence.readiness = await check();
    await assert.rejects(
      readiness(c, profile.post, history.slice(1), data, snapshot),
      /AO history mismatch/,
    );
    await assert.rejects(readiness(c, profile.pre, history, data, snapshot), /catalog mismatch/);
    assert.equal(await check(), 'PASS');
    await assertAdditions(c, spec, old);
    evidence.legacyReady = final.length === 0;
    evidence.history = { original: 13, ao: history.length };
    const appDiff = prisma(
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/release/ao/application.prisma',
      '--script',
    );
    if (splitSql(appDiff).length) throw new Error('Application projection drift ' + appDiff.slice(0, 800));
    evidence.application = await withApplicationClient(
      BACKEND,
      read('application.prisma'),
      prisma,
      cluster.url('tier_s'),
      (client, dir) => exercise(cluster, major, exceptions, client, dir),
    );
    const addonSchema = read('application.prisma') + '\n' + read('extensions/customer.prisma');
    const addonUrl = cluster.url('ao_lab_' + major);
    const addonCli = (...args) =>
      execFileSync('node_modules/.bin/prisma', args, {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DATABASE_URL: addonUrl,
          CHECKPOINT_DISABLE: '1',
          DOTENV_CONFIG_QUIET: 'true',
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const extended = mkdtempSync(join(BACKEND, '.ao-app-'));
    try {
      const path = join(extended, 'customer.prisma');
      writeFileSync(path, addonSchema);
      const statements = splitSql(
        addonCli('migrate', 'diff', '--from-config-datasource', '--to-schema', path, '--script'),
      );
      assert.deepEqual(statements, [], 'Extended client drift: ' + statements.join(' ').slice(0, 360));
      const checked = await withApplicationClient(BACKEND, addonSchema, addonCli, addonUrl, async () => ({}));
      assert.equal(checked.native.models, 117);
      evidence.application.extensions.client = { ...checked.native, diff: 0, sha256: sha(addonSchema) };
    } finally {
      rmSync(extended, { recursive: true, force: true });
    }
    evidence.coverage = await verifyCoverage(
      c,
      evidence.decisions,
      await catalog(c),
      files.manifest,
      evidence.application,
    );
    assert.deepEqual(Object.keys(evidence.coverage.report).sort(), [...evidence.final].sort());
    const certified=evidence.application.r2.diagnostics;
    assert.equal(certified.resolved,228);
    const ordinary = evidence.application.fullApplication;
    assert.equal(ordinary.status, 'PASS');
    assert.equal(ordinary.resolved, certified.resolved);
    assert.equal(ordinary.proofDigest, certified.proofDigest);
    assert.equal(ordinary.unresolved, 0);
    assert.deepEqual(certified.groups,evidence.coverage.groups);
    assert.equal(certified.proofDigest,sha(JSON.stringify(Object.fromEntries(evidence.final.map(k=>[k,evidence.coverage.report[k]])))));
    evidence.application.prismaDiff = 0;
    evidence.application.schemaHash = lock.application;
    evidence.writers = writers();
    evidence.verdict = 'PASS_SYNTHETIC_SCHEMA_AND_SCOPED_APPLICATION';
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await c.end();
  }
} finally {
  cluster.stop();
}
