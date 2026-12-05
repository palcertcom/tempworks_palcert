#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// startup-safety-container.mjs — Phase 7A (L-1): CONTAINER tests of start-up
// safety, using the real image built from backend/Dockerfile and its real
// entrypoint (no command → the server start sequence).
//
//   docker build -t tempworks-backend:p7a-local backend/      (see doc 69)
//   node scripts/release/tests/startup-safety-container.mjs --image=tempworks-backend:p7a-local --out=<file.json>
//
// A THROWAWAY PostgreSQL cluster (loopback; containers use the host network
// namespace to reach it) with statement logging of DDL enabled; synthetic
// databases prepared with the release tool; containers started with test-only
// secrets and the egress guard (no outbound traffic). Checks:
//   T1  compatible schema → the container starts (schema ready, HTTP answers)
//   T2  incompatible schemas → the container refuses to start (exit 1), with
//       the problem named: missing release migrations (an older database),
//       missing history table, missing column, missing table, missing /
//       invalid partial index, missing / not-validated constraint,
//       incompatible enum, rewritten migration checksum, failed migration row
//   T3  no automatic migration: history and catalog unchanged by every start
//       (ready or refused), and the image's entrypoint runs no migration tool
//   T4  no DDL emitted by the application (server DDL log empty for the
//       application's connections during every run)
//   T5  several instances started at the same time on one database: all
//       start, nothing changes, no DDL
//   T6  restart: stop and start again — history and catalog unchanged
//   T7  no bypass: the legacy SKIP_MIGRATIONS=1 and other plausible flags do
//       not let a container start on an incompatible schema
//   T8  DR: a database restored (pg_dump / pg_restore) from an OLDER backup is
//       refused at start-up exactly like any other incompatible schema; the
//       DR scripts contain no migration command and no start-up bypass
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { startThrowawayCluster } from '../lib/throwaway-pg.mjs';
import { readCatalog, catalogHash } from '../lib/catalog.mjs';
import { BACKEND } from '../release-manifest.mjs';
import { run as releaseRun } from '../release-migrate.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const IMAGE = arg('image') || 'tempworks-backend:p7a-local';
const HEAD = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: BACKEND, encoding: 'utf8' }).stdout.trim();
const GUARD = join(BACKEND, 'test', 'security', 'lib', 'egress-guard.cjs');
const checks = [];
const check = (id, name, ok, detail = {}) => { checks.push({ id, name, ok: !!ok, ...detail }); console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${id} ${name}${ok ? '' : ` ${JSON.stringify(detail).slice(0, 500)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = () => randomBytes(48).toString('hex');
const SECRETS = { JWT_SECRET: secret(), JWT_REFRESH_SECRET: secret(), JWT_REFRESH_DIGEST_SECRET: secret(), FINANCE_PREVIEW_SECRET: secret() };
const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts });

async function q(cluster, db, sql) { const c = new Client({ connectionString: cluster.url(db) }); await c.connect(); try { return (await c.query(sql)).rows; } finally { await c.end(); } }
async function state(cluster, db) {
  const c = new Client({ connectionString: cluster.url(db) }); await c.connect();
  try {
    const cat = catalogHash(await readCatalog(c));
    const hasH = (await c.query(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS h`)).rows[0].h;
    const hist = hasH ? JSON.stringify((await c.query(`SELECT id, migration_name, checksum, finished_at, rolled_back_at, logs FROM "_prisma_migrations" ORDER BY id`)).rows) : 'none';
    return { cat, hist };
  } finally { await c.end(); }
}
function ddlLogSince(cluster, offset) {
  const log = readFileSync(join(cluster.root, 'pg.log'), 'utf8').slice(offset);
  // Statements logged by log_statement = 'ddl' carry "statement:"; only the
  // application's connections (application_name set by the app / pg driver)
  // count — the harness's own catalog reads are SELECTs and never logged.
  return log.split('\n').filter((l) => /LOG:\s+statement:/.test(l) && !/app=harness/.test(l));
}
const logSize = (cluster) => readFileSync(join(cluster.root, 'pg.log'), 'utf8').length;

let n = 0;
function startContainer(cluster, db, extraEnv = {}) {
  const name = `tw-l1-${process.pid}-${++n}`;
  const port = 39500 + n;
  const env = { NODE_ENV: 'production', PORT: String(port), DATABASE_URL: cluster.url(db), UPLOAD_STORAGE_DRIVER: 'local', FRONTEND_URL: 'http://127.0.0.1:5999', NODE_OPTIONS: '--require /guard/egress-guard.cjs', SECFIX_EGRESS_LOG: '/tmp/egress.log', SECFIX_EGRESS_ROLE: 'container', ...SECRETS, ...extraEnv };
  const args = ['run', '-d', '--name', name, '--network', 'host', '-v', `${GUARD}:/guard/egress-guard.cjs:ro`];
  for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
  args.push(IMAGE);
  const r = docker(args);
  if (r.status !== 0) throw new Error(`docker run: ${r.stderr}`);
  return { name, port };
}
async function waitOutcome(ct, timeoutMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = docker(['inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', ct.name]).stdout.trim();
    const [status, code] = st.split(' ');
    if (status === 'exited') return { started: false, exitCode: Number(code), logs: docker(['logs', ct.name]).stdout + docker(['logs', ct.name]).stderr };
    try {
      const res = await fetch(`http://127.0.0.1:${ct.port}/api/v1/auth/me`);
      if (res.status === 401 || res.status === 403) return { started: true, http: res.status, logs: docker(['logs', ct.name]).stdout };
    } catch { /* not listening yet */ }
    await sleep(500);
  }
  return { started: false, timeout: true, logs: docker(['logs', ct.name]).stdout };
}
function removeContainer(ct) { docker(['rm', '-f', ct.name]); }
const redactLogs = (cluster, s) => cluster.redact(s).replace(/[0-9a-f]{96}/g, '[secret]');

async function main() {
  if (docker(['image', 'inspect', IMAGE]).status !== 0) { console.error(`image ${IMAGE} not found — build backend/Dockerfile first`); process.exit(2); }
  const cluster = await startThrowawayCluster('l1');
  const results = {};
  try {
    cluster.psql('postgres', `ALTER SYSTEM SET log_statement = 'ddl'`);
    cluster.psql('postgres', `ALTER SYSTEM SET log_line_prefix = '%m [%p] app=%a db=%d '`);
    cluster.psql('postgres', 'SELECT pg_reload_conf()');
    process.env.PGAPPNAME = 'harness';
    const tool = (db, command) => releaseRun({ command, url: cluster.url(db), localOnly: true, releaseSha: HEAD, env: { NODE_ENV: 'test' } });
    const make = async (db) => { cluster.psql('postgres', `CREATE DATABASE "${db}"`); const ev = await tool(db, 'install'); if (ev.outcome !== 'OK') throw new Error(`install ${db}: ${JSON.stringify(ev.refusal)}`); };

    // Ready database.
    await make('p7_val_ready');
    // An OLDER database: original-import baseline only (no release migration).
    cluster.psql('postgres', 'CREATE DATABASE "p7_val_old"');
    for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) {
      const r = cluster.psqlFile('p7_val_old', join(BACKEND, 'prisma', 'release', 'baseline', f), { single: true }); if (r.status !== 0) throw new Error(r.err);
    }
    // Incompatible variants of a ready database (each one problem).
    const variants = {
      p7_val_nohist: { sql: `DROP TABLE "_prisma_migrations"`, expect: 'HISTORY_MISSING' },
      p7_val_nocol: { sql: `ALTER TABLE documents DROP COLUMN "notificationsMutedAt"`, expect: 'COLUMN_MISSING' },
      p7_val_notable: { sql: `DROP TABLE appointment_events`, expect: 'TABLE_MISSING' },
      p7_val_noidx: { sql: `DROP INDEX attendance_locked_periods_employee_month_uq`, expect: 'INDEX_MISSING' },
      p7_val_badidx: { sql: `DROP INDEX attendance_locked_periods_employee_month_uq; CREATE UNIQUE INDEX attendance_locked_periods_employee_month_uq ON attendance_locked_periods ("employeeId", year, month)`, expect: 'INDEX_INCOMPATIBLE' },
      p7_val_invalidx: { sql: `UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'attendance_locked_periods_tenant_month_uq'::regclass`, expect: 'INDEX_INVALID' },
      p7_val_nocon: { sql: `ALTER TABLE documents DROP CONSTRAINT documents_notification_mute_chk`, expect: 'CONSTRAINT_MISSING' },
      p7_val_novalid: { sql: `ALTER TABLE documents DROP CONSTRAINT documents_notification_mute_chk; ALTER TABLE documents ADD CONSTRAINT documents_notification_mute_chk CHECK (true) NOT VALID`, expect: 'CONSTRAINT_' },
      p7_val_enum: { sql: `ALTER TYPE "DocumentProcurementStatus" RENAME TO "DocumentProcurementStatus_old"; CREATE TYPE "DocumentProcurementStatus" AS ENUM ('X')`, expect: 'ENUM_INCOMPATIBLE' },
      p7_val_checksum: { sql: `UPDATE "_prisma_migrations" SET checksum = repeat('a', 64) WHERE migration_name = 'saas_twp6_4_appointments'`, expect: 'MIGRATION_CHECKSUM_MISMATCH' },
      p7_val_failedrow: { sql: `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES ('00000000-0000-0000-0000-00000000f001', repeat('b', 64), 'saas_twp7_future_unknown', now(), 0)`, expect: 'UNKNOWN_MIGRATION_IN_HISTORY' },
    };
    for (const [db, v] of Object.entries(variants)) {
      cluster.psql('postgres', `CREATE DATABASE "${db}" TEMPLATE "p7_val_ready"`);
      await q(cluster, db, v.sql);
    }
    // DR: an older backup restored with pg_dump / pg_restore.
    const dump = join(cluster.root, 'old.dump');
    const d = spawnSync(join(cluster.BIN, 'pg_dump'), ['-Fc', '-d', 'p7_val_old', '-f', dump], { env: cluster.env(), encoding: 'utf8' });
    cluster.psql('postgres', 'CREATE DATABASE "p7_val_dr"');
    const rr = spawnSync(join(cluster.BIN, 'pg_restore'), ['--no-owner', '-d', 'p7_val_dr', dump], { env: cluster.env(), encoding: 'utf8' });
    check('T8', 'older backup restored into a scratch database (pg_dump / pg_restore)', d.status === 0 && rr.status === 0, { dump: d.stderr.slice(0, 200), restore: rr.stderr.slice(0, 200) });

    const runOne = async (db, extraEnv = {}) => {
      const before = await state(cluster, db); const off = logSize(cluster);
      const ct = startContainer(cluster, db, extraEnv);
      const out = await waitOutcome(ct);
      removeContainer(ct);
      await sleep(300);
      const after = await state(cluster, db);
      return { ...out, logs: redactLogs(cluster, out.logs ?? ''), unchanged: before.cat === after.cat && before.hist === after.hist, ddl: ddlLogSince(cluster, off) };
    };

    // T1 / T3 / T4
    const ready = await runOne('p7_val_ready');
    check('T1', 'compatible schema: the container starts and answers HTTP', ready.started, { exitCode: ready.exitCode, tail: ready.logs.slice(-800) });
    check('T1', 'the start log reports the read-only readiness result', /Schema ready: \d+ migrations verified/.test(ready.logs));
    check('T3', 'no automatic migration: the entrypoint runs no migration tool', !/migrate deploy|prisma migrate|Applying migration/i.test(ready.logs));
    check('T3', 'history and catalog unchanged by the start', ready.unchanged);
    check('T4', 'no DDL statement from the application during the start', ready.ddl.length === 0, { ddl: ready.ddl.slice(0, 5) });
    results.readyLog = ready.logs.split('\n').filter((l) => /entrypoint|SchemaReadiness|Nest application/.test(l)).slice(0, 10);

    // T2 (+T3/T4 on every refusal)
    const older = await runOne('p7_val_old');
    check('T2', 'older database (release migrations missing / no history): refused, exit 1', !older.started && older.exitCode === 1 && /NOT ready/.test(older.logs), { exitCode: older.exitCode, tail: older.logs.slice(-600) });
    check('T3', 'older database unchanged (nothing migrated)', older.unchanged && older.ddl.length === 0);
    for (const [db, v] of Object.entries(variants)) {
      const r = await runOne(db);
      check('T2', `${db.replace('p7_val_', '')}: refused with ${v.expect}`, !r.started && r.exitCode === 1 && r.logs.includes(v.expect), { exitCode: r.exitCode, tail: r.logs.slice(-500) });
      check('T3', `${db.replace('p7_val_', '')}: unchanged, no DDL`, r.unchanged && r.ddl.length === 0, { ddl: r.ddl.slice(0, 3) });
    }

    // T5 several instances at once
    const before5 = await state(cluster, 'p7_val_ready'); const off5 = logSize(cluster);
    const cts = [startContainer(cluster, 'p7_val_ready'), startContainer(cluster, 'p7_val_ready'), startContainer(cluster, 'p7_val_ready')];
    const outs = await Promise.all(cts.map((c) => waitOutcome(c)));
    cts.forEach(removeContainer); await sleep(300);
    const after5 = await state(cluster, 'p7_val_ready');
    check('T5', 'three instances started at the same time all start', outs.every((o) => o.started), { outs: outs.map((o) => o.started ? 'started' : `exit ${o.exitCode}`) });
    check('T5', 'nothing changed and no DDL', before5.cat === after5.cat && before5.hist === after5.hist && ddlLogSince(cluster, off5).length === 0);

    // T6 restart
    const r1 = await runOne('p7_val_ready'); const r2 = await runOne('p7_val_ready');
    check('T6', 'restart: started twice, history and catalog unchanged each time', r1.started && r2.started && r1.unchanged && r2.unchanged);

    // T7 no bypass
    for (const env of [{ SKIP_MIGRATIONS: '1' }, { SKIP_SCHEMA_CHECK: '1', SCHEMA_READINESS: 'off' }, { NODE_ENV: 'development' }]) {
      const r = await runOne('p7_val_nocol', env);
      check('T7', `no bypass with ${Object.keys(env).join('+')}`, !r.started && r.exitCode === 1, { exitCode: r.exitCode });
    }

    // T8 DR
    const dr = await runOne('p7_val_dr');
    check('T8', 'a database restored from an older backup is refused at start-up', !dr.started && dr.exitCode === 1 && /NOT ready/.test(dr.logs), { exitCode: dr.exitCode });
    const drFiles = readdirSync(join(BACKEND, 'scripts', 'dr'), { recursive: true }).filter((f) => /\.(sh|mjs)$/.test(f));
    // Executable lines only (comments describing the change are allowed).
    const code = (f) => readFileSync(join(BACKEND, 'scripts', 'dr', f), 'utf8').split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n');
    const offending = drFiles.filter((f) => /(npx|prisma)\s+(--no-install\s+)?(prisma\s+)?(migrate\s+(deploy|resolve|dev)|db\s+push)|SKIP_MIGRATIONS\s*=|runStartupMigrations/.test(code(f)));
    check('T8', 'the DR scripts contain no migration command and no start-up bypass', offending.length === 0, { offending });
    const ep = readFileSync(join(BACKEND, 'docker-entrypoint.sh'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    check('T3', 'docker-entrypoint.sh (executable lines) invokes no migration tool and reads no skip flag', !/prisma|migrate|SKIP_/.test(ep));
    const eg = docker(['run', '--rm', '--entrypoint', 'sh', IMAGE, '-c', 'cat /usr/local/bin/docker-entrypoint.sh']);
    check('T3', 'the image carries the same entrypoint', eg.stdout.trim() === readFileSync(join(BACKEND, 'docker-entrypoint.sh'), 'utf8').trim());
  } catch (e) {
    check('INTERNAL', 'test run completed', false, { error: cluster.redact(String(e?.stack ?? e)).slice(0, 1200) });
  } finally {
    docker(['ps', '-aq', '--filter', `name=tw-l1-${process.pid}-`]).stdout.split('\n').filter(Boolean).forEach((id) => docker(['rm', '-f', id]));
    cluster.stop();
  }
  const image = docker(['image', 'inspect', '-f', '{{.Id}}', IMAGE]).stdout.trim();
  const summary = { tool: 'startup-safety-container', releaseSha: HEAD, image: { tag: IMAGE, id: image }, at: new Date().toISOString(), passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length, checks, results };
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(summary, null, 2).split(BACKEND).join('<repo>/backend'));
  console.log(`\n${summary.passed} passed, ${summary.failed} failed`);
  process.exitCode = summary.failed ? 1 : 0;
}
main();
