#!/usr/bin/env node
// Build the disposable LOCAL security fixture from a clean checkout.
//
//   cd backend && npm ci && npm run build      # once (no new dependencies)
//   node test/security/fixture/build.mjs       # creates a fresh fixture
//
// Every build starts from a NEW dedicated PostgreSQL instance (lib/pg-instance.mjs):
// initdb under test/security/.work/pg/, loopback TCP only, no Unix socket,
// generated superuser password, identity verified on every administrative
// connection. No system or shared PostgreSQL cluster is used, no existing
// database is ever dropped, and no PG* environment variable is honoured.
//
// Three databases are created in that instance, owned by the NOSUPERUSER role
// `tw_secfix`:
//
//   A  tw_secfix_migrate  PURE MIGRATION-PATH VALIDATION: empty database, then
//                         `prisma migrate deploy` exactly as docker-entrypoint.sh
//                         runs it. Records success or the exact blocking
//                         migration and error. Nothing is substituted.
//   B  tw_secfix_main     PRODUCTION-SHAPED COMPATIBILITY FIXTURE (the only one
//                         the tests use). Follows the repository's own
//                         fresh-database recipe; NOT claimed to be equivalent to
//                         any production database (see doc 09 §2).
//   C  tw_secfix_dbpush   DIAGNOSTIC ONLY: `prisma db push`, used solely to diff
//                         against B. Never used by tests.
//
// Fixture status (evidence/fixture-build.json → status):
//   ok        every step succeeded
//   qualified a step failed but its effect was independently verified, or a
//             startup problem touches no tested area; each item is listed in
//             `qualifications` with the affected test areas
//   degraded  a failure could not be verified away; affected areas are BLOCKED
//             and the runner cannot report success
//   failed    the build stopped; no test result is valid
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BACKEND_DIR, EVIDENCE_DIR, SERVER_CWD, WORK_DIR, backendRequire, dbUrl, ensureDirs, generateCredentials,
  sanitize, writeEnvFile,
} from '../lib/paths.mjs';
import {
  APPROVED_DATABASES, FIXTURE_ROLE, SafetyError, assertCleanShellEnvironment, assertSafeChildEnv,
  assertSafeDatabaseUrl, scrubPgEnvironment, verifyLiveDatabase,
} from '../lib/safety.mjs';
import {
  adminConnect, createFixtureDatabase, createInstance, ensureFixtureRole, instanceSummary, readIdentity, writeMarkerTable,
} from '../lib/pg-instance.mjs';
import { acquireLock } from '../lib/lock.mjs';
import { startServer } from '../lib/server.mjs';
import { seedSecurityFixture } from './seed-security.mjs';
import { AREA_PRECONDITIONS, MIGRATION_POSTCONDITIONS, TABLE_AREAS } from './postconditions.mjs';

const pg = backendRequire('pg');
const PRISMA = join(BACKEND_DIR, 'node_modules', '.bin', 'prisma');
const TS_NODE = join(BACKEND_DIR, 'node_modules', '.bin', 'ts-node');
const CHILD_HOME = join(WORK_DIR, 'home'); // empty HOME: no ~/.pgpass, ~/.npmrc, … can be picked up
const summary = { startedAt: new Date().toISOString(), status: 'failed', steps: [], qualifications: [], blockedAreas: [] };
let creds;

function evidence(name, text) {
  writeFileSync(join(EVIDENCE_DIR, name), sanitize(text, creds));
}

function childEnv(extra = {}) {
  const env = { PATH: process.env.PATH, HOME: CHILD_HOME, TZ: 'UTC', LANG: 'C.UTF-8', ...extra };
  return assertSafeChildEnv(env);
}

function run(label, cmd, args, { env = {}, file, allowFail = false, timeout = 600_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: BACKEND_DIR, env: childEnv(env), encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  const out = `$ ${[cmd.replace(BACKEND_DIR + '/', ''), ...args].join(' ')}\n# exit ${r.status}${r.signal ? ' signal ' + r.signal : ''}\n${r.stdout || ''}${r.stderr || ''}`;
  if (file) evidence(file, out);
  const step = { label, exit: r.status, signal: r.signal || undefined, ms: Date.now() - t0, evidence: file };
  summary.steps.push(step);
  console.log(`  [${r.status === 0 ? 'ok' : 'EXIT ' + r.status}] ${label}`);
  if (r.status !== 0 && !allowFail) throw new Error(`${label} failed (exit ${r.status}); see .work/evidence/${file}`);
  return { ...r, out };
}

async function asFixture(url, fn) {
  assertSafeDatabaseUrl(url);
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const rows = (url, sql, params) => asFixture(url, async (c) => (await c.query(sql, params)).rows);

function finish(code) {
  summary.finishedAt = new Date().toISOString();
  summary.exitCode = code;
  if (code !== 0) summary.status = 'failed';
  writeFileSync(join(EVIDENCE_DIR, 'fixture-build.json'), sanitize(JSON.stringify(summary, null, 2), creds));
}

function qualify(item) {
  summary.qualifications.push(item);
  if (item.status === 'unsatisfied') for (const a of item.affectedAreas) if (!summary.blockedAreas.includes(a)) summary.blockedAreas.push(a);
}

async function checkAll(url, checks) {
  const out = [];
  for (const c of checks) {
    let ok = false; let error;
    try { ok = (await rows(url, c.sql))[0]?.ok === true; } catch (e) { error = e.message; }
    out.push({ what: c.what, ok, ...(error ? { error } : {}) });
  }
  return out;
}

function folderMigrations() {
  const dir = join(BACKEND_DIR, 'prisma', 'migrations');
  return readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory()).sort();
}

// ── Instance, role, databases ────────────────────────────────────────────────
async function prepareInstance() {
  const id = createInstance(creds.SECFIX_PG_ADMIN_PASSWORD);
  summary.instance = instanceSummary();
  console.log(`  [ok] dedicated PostgreSQL instance on 127.0.0.1:${id.port} (system id ${id.systemIdentifier}, ${id.binDir})`);
  const admin = await adminConnect(creds.SECFIX_PG_ADMIN_PASSWORD);
  try {
    await ensureFixtureRole(admin, creds.SECFIX_DB_PASSWORD);
    const approved = Object.values(APPROVED_DATABASES);
    for (const n of approved) await createFixtureDatabase(admin, n, { approved });
  } finally { await admin.end(); }
  console.log(`  [ok] role ${FIXTURE_ROLE} (NOSUPERUSER, marked) and NEW databases ${Object.values(APPROVED_DATABASES).join(', ')}`);
}

const marker = (url, purpose) => asFixture(url, (c) => writeMarkerTable(c, purpose));

// ── Mode A: pure migration-path validation ───────────────────────────────────
async function modeA() {
  console.log('Mode A — pure migration-path validation: empty database + prisma migrate deploy');
  const url = dbUrl(creds, APPROVED_DATABASES.migrate);
  assertSafeDatabaseUrl(url, { expect: 'migrate' });
  await verifyLiveDatabase(pg, url, { requireMarker: false });
  const r = run('A: prisma migrate deploy on an empty database', PRISMA, ['migrate', 'deploy'],
    { env: { DATABASE_URL: url }, file: 'A-migrate-deploy-empty.txt', allowFail: true });
  let rs = [];
  try {
    rs = await rows(url, `SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations ORDER BY started_at`);
  } catch (e) { rs = [{ error: e.message }]; }
  const failed = rs.find((x) => x.finished === false);
  const errLine = (r.out.match(/(ERROR|Error|error)[^\n]*\n?[^\n]*/g) || []).slice(0, 6).join('\n');
  summary.modeA = {
    purpose: 'pure migration-path validation (not used by tests)',
    exit: r.status,
    succeeded: r.status === 0,
    appliedBeforeFailure: rs.filter((x) => x.finished).map((x) => x.migration_name),
    blockingMigration: failed?.migration_name ?? null,
    error: sanitize(errLine, creds).slice(0, 1500),
    totalFolderMigrations: folderMigrations().length,
  };
  console.log(`    → migrate deploy exit ${r.status}; blocking migration: ${summary.modeA.blockingMigration ?? '(none)'}`);
  await marker(url, 'mode-A pure migration-path validation');
}

// ── Mode C: diagnostic db push ───────────────────────────────────────────────
async function modeC() {
  console.log('Mode C — DIAGNOSTIC ONLY: prisma db push schema for comparison (not used by tests)');
  const url = dbUrl(creds, APPROVED_DATABASES.dbpush);
  assertSafeDatabaseUrl(url, { expect: 'dbpush' });
  run('C: prisma db push (diagnostic comparison only)', PRISMA, ['db', 'push', '--accept-data-loss'],
    { env: { DATABASE_URL: url }, file: 'C-dbpush-diagnostic.txt' });
  dumpSchema(url, 'schema-C-dbpush-diagnostic.sql');
  await marker(url, 'mode-C db push DIAGNOSTIC comparison only');
}

function dumpSchema(url, file) {
  const u = new URL(url);
  const id = readIdentity();
  const env = assertSafeChildEnv({ PATH: process.env.PATH, HOME: CHILD_HOME, PGPASSWORD: creds.SECFIX_DB_PASSWORD });
  const r = spawnSync(join(id.binDir, 'pg_dump'), ['--schema-only', '--no-owner', '--no-privileges', '-h', '127.0.0.1', '-p', String(id.port), '-U', FIXTURE_ROLE, '-d', u.pathname.slice(1)],
    { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`pg_dump failed: ${r.stderr}`);
  const text = r.stdout.split('\n').filter((l) => !/^-- Dumped (from|by)|^\\(un)?restrict /.test(l)).join('\n');
  evidence(file, text);
  return text;
}

// ── Mode B: production-shaped compatibility fixture ─────────────────────────
async function modeB() {
  console.log('Mode B — production-shaped compatibility fixture (tw_secfix_main)');
  const url = dbUrl(creds, APPROVED_DATABASES.main);
  assertSafeDatabaseUrl(url, { expect: 'main' });
  await verifyLiveDatabase(pg, url, { requireMarker: false });
  const env = { DATABASE_URL: url };

  run('B1: prisma db push (base schema; repository fresh-DB recipe step 1)', PRISMA, ['db', 'push', '--accept-data-loss'], { env, file: 'B1-dbpush.txt' });
  await marker(url, 'mode-B production-shaped compatibility fixture (synthetic data only)');

  const sql = run('B2: hand-written SQL migrations (prisma/run-all-migrations.ts)', TS_NODE, ['--transpile-only', 'prisma/run-all-migrations.ts'],
    { env, file: 'B2-sql-migrations.txt', allowFail: true });
  const failedSql = [...sql.out.matchAll(/^\s+· (\S+\.sql): (.*)$/gm)].map((m) => ({ file: m[1], error: m[2].slice(0, 300) }));
  summary.modeB = { purpose: 'production-shaped compatibility fixture (used by tests; not claimed equivalent to production)', sqlMigrations: { exit: sql.status, succeeded: (sql.out.match(/Succeeded: (\d+\/\d+)/) || [])[1] || null, failed: failedSql } };
  if (sql.status !== 0 || failedSql.length) {
    qualify({ id: 'B2', issue: 'hand-written SQL migration failure', status: 'unsatisfied', detail: failedSql, affectedAreas: Object.keys(AREA_PRECONDITIONS) });
  }

  // REV-014: a folder migration is recorded as applied ONLY when its SQL ran
  // successfully, or when its declared postconditions hold (documented exception).
  const folder = [];
  for (const m of folderMigrations()) {
    const file = join('prisma', 'migrations', m, 'migration.sql');
    const ex = run(`B3: execute folder migration ${m}`, PRISMA, ['db', 'execute', '--file', file], { env, file: `B3-exec-${m}.txt`, allowFail: true });
    const entry = { migration: m, executeExit: ex.status };
    let record = ex.status === 0;
    if (ex.status !== 0) {
      entry.error = sanitize((ex.out.match(/Error[^\n]*\n?[^\n]*\n?[^\n]*/) || [''])[0], creds).slice(0, 600);
      const checks = MIGRATION_POSTCONDITIONS[m];
      entry.postconditions = checks ? await checkAll(url, checks) : null;
      const failedChecks = checks ? checks.filter((c, i) => !entry.postconditions[i].ok) : null;
      const verified = !!checks && failedChecks.length === 0;
      const tables = [...new Set((readFileSync(join(BACKEND_DIR, file), 'utf8').match(/"([a-z_]+)"/g) || []).map((s) => s.slice(1, -1)).filter((x) => TABLE_AREAS[x] !== undefined))];
      const touched = [...new Set(tables.flatMap((x) => TABLE_AREAS[x]))];
      const onlyQualifying = !!checks && failedChecks.length > 0 && failedChecks.every((c) => c.impact?.effect === 'qualify');
      let status; let affectedAreas;
      if (verified) { status = 'verified-postconditions'; affectedAreas = touched; }
      else if (onlyQualifying) { status = 'qualified'; affectedAreas = [...new Set(failedChecks.flatMap((c) => c.impact.areas))]; }
      else { status = 'unsatisfied'; affectedAreas = touched.length ? touched : Object.keys(AREA_PRECONDITIONS); }
      qualify({
        id: `B3:${m}`, issue: 'folder migration SQL failed when executed', migration: m, error: entry.error, tables, status, affectedAreas,
        unsatisfiedPostconditions: failedChecks ? failedChecks.map((c) => ({ what: c.what, impact: c.impact ?? { effect: 'block' } })) : 'no postconditions declared',
        verifyAfterRun: onlyQualifying ? failedChecks.map((c) => ({ ...c.impact.verifyAfterRun, areas: c.impact.areas })) : undefined,
        exception: verified ? 'recorded as applied ONLY because every declared postcondition was verified independently (fixture/postconditions.mjs)' : undefined,
      });
      record = verified;
    }
    if (record) {
      const rs = run(`B3: migrate resolve --applied ${m}`, PRISMA, ['migrate', 'resolve', '--applied', m], { env, file: `B3-resolve-${m}.txt`, allowFail: true });
      entry.resolveExit = rs.status;
      entry.recordedAs = ex.status === 0 ? 'applied (SQL succeeded)' : 'applied (documented exception: postconditions verified)';
      if (rs.status !== 0) qualify({ id: `B3-resolve:${m}`, issue: 'migrate resolve failed', status: 'unsatisfied', affectedAreas: Object.keys(AREA_PRECONDITIONS) });
    } else {
      entry.recordedAs = 'NOT recorded as applied (SQL failed and postconditions not verified)';
    }
    folder.push(entry);
  }
  summary.modeB.folderMigrations = folder;

  const dep = run('B4: prisma migrate deploy (production entrypoint command)', PRISMA, ['migrate', 'deploy'], { env, file: 'B4-migrate-deploy.txt', allowFail: true });
  const applying = [...dep.out.matchAll(/Applying migration `([^`]+)`/g)].map((x) => x[1]);
  const failingMig = applying[applying.length - 1] || null;
  summary.modeB.migrateDeploy = { exit: dep.status, noPending: /No pending migrations/i.test(dep.out), failingMigration: dep.status !== 0 ? failingMig : null };
  if (dep.status !== 0) {
    // migrate deploy stops at the first migration that is not recorded. If that
    // is a migration already reported in B3 (its SQL failed there), the failure
    // is the same root cause and inherits that item's impact; anything else is
    // a new, unexplained failure and blocks every area.
    const prior = summary.qualifications.find((q) => q.id === `B3:${failingMig}`);
    if (prior) qualify({ id: 'B4', issue: `prisma migrate deploy stops at ${failingMig} (same root cause as ${prior.id})`, status: prior.status === 'unsatisfied' ? 'unsatisfied' : 'consequence', causedBy: prior.id, affectedAreas: prior.affectedAreas });
    else qualify({ id: 'B4', issue: 'prisma migrate deploy failed on the compatibility fixture (unexplained)', status: 'unsatisfied', affectedAreas: Object.keys(AREA_PRECONDITIONS) });
  }

  console.log('  … booting the real server once (startup DDL + healAdditiveDrift)');
  mkdirSync(join(SERVER_CWD, 'uploads'), { recursive: true });
  const srv = await startServer({ db: 'main', logName: 'B5-server-bootstrap.log' });
  const stopped = await srv.stop();
  summary.steps.push({ label: 'B5: real server boot (main.ts startup DDL + heal), then stop', exit: 0, stopped });
  console.log('  [ok] B5: real server boot completed and stopped');
  const bootLog = readFileSync(join(WORK_DIR, 'B5-server-bootstrap.log'), 'utf8');
  summary.modeB.heal = (bootLog.match(/drift-heal: [^\n\x1b]*/) || [null])[0];
  const seen = new Map();
  for (const m of bootLog.matchAll(/Startup migration error: ([^\n\x1b]*)/g)) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  for (const [msg, count] of seen) {
    const m = [null, msg];
    const table = (m[1].match(/relation "([a-z_]+)"/) || [])[1] || null;
    const known = table !== null && TABLE_AREAS[table] !== undefined;
    const affected = known ? TABLE_AREAS[table] : Object.keys(AREA_PRECONDITIONS);
    qualify({
      id: `B5:${table ?? 'unknown'}`, issue: 'startup DDL error during the real server boot', error: m[1].slice(0, 300), occurrences: count, tables: table ? [table] : [],
      status: known && affected.length === 0 ? 'no-tested-area' : 'unsatisfied', affectedAreas: affected,
    });
  }

  const seedEnv = { ...env, SEED_ADMIN_EMAIL: creds.SECFIX_ADMIN_EMAIL, SEED_ADMIN_PASSWORD: creds.SECFIX_ADMIN_PASSWORD };
  run('B6: canonical seed (prisma/seed.ts: roles, permissions, owner tenant, platform admin)', TS_NODE, ['--transpile-only', 'prisma/seed.ts'], { env: seedEnv, file: 'B6-seed.txt' });
  run('B7: permission sync (prisma/sync-permissions.ts)', TS_NODE, ['--transpile-only', 'prisma/sync-permissions.ts'], { env, file: 'B7-sync-permissions.txt' });

  await verifyLiveDatabase(pg, url, { requireMarker: true });
  const ids = await seedSecurityFixture(url, creds);
  summary.steps.push({ label: 'B8: deterministic security seed (seed-security.mjs)', exit: 0, records: ids.__counts });
  console.log('  [ok] B8: deterministic security seed');

  // Schema preconditions of every test area.
  summary.areaPreconditions = {};
  for (const [area, checks] of Object.entries(AREA_PRECONDITIONS)) {
    const res = await checkAll(url, checks);
    summary.areaPreconditions[area] = res;
    if (res.some((c) => !c.ok)) qualify({ id: `PRE:${area}`, issue: 'schema precondition of a test area not satisfied', status: 'unsatisfied', detail: res.filter((c) => !c.ok), affectedAreas: [area] });
  }
  return dumpSchema(url, 'schema-B-main.sql');
}

async function main() {
  scrubPgEnvironment();
  assertCleanShellEnvironment();
  if (existsSync(join(BACKEND_DIR, '.env'))) {
    throw new SafetyError('backend/.env exists — it could inject a real configuration into Prisma/seed scripts. Move it away before building the fixture.');
  }
  ensureDirs();
  mkdirSync(CHILD_HOME, { recursive: true });
  const lock = acquireLock('fixture build');
  try {
    creds = generateCredentials();
    writeEnvFile(creds);
    console.log('Generated test-only credentials → test/security/.work/secfix.env (git-ignored, mode 600)');
    await prepareInstance();
    await modeA();
    await modeC();
    await modeB();
    const d = spawnSync('diff', ['-u', join(EVIDENCE_DIR, 'schema-C-dbpush-diagnostic.sql'), join(EVIDENCE_DIR, 'schema-B-main.sql')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    evidence('schema-diff-C-vs-B.diff', d.stdout);
    const added = (d.stdout.match(/^\+(?!\+\+)/gm) || []).length;
    const removed = (d.stdout.match(/^-(?!--)/gm) || []).length;
    summary.schemaDiff = { linesOnlyInMain: added, linesOnlyInDbPush: removed };
    console.log(`Schema diff (db push diagnostic vs production-shaped): +${added} / -${removed} lines`);
    summary.qualifiedAreas = [...new Set(summary.qualifications.filter((q) => q.status !== 'unsatisfied').flatMap((q) => q.affectedAreas))].filter((a) => !summary.blockedAreas.includes(a));
    summary.verifyAfterRun = summary.qualifications.flatMap((q) => (q.verifyAfterRun || []).map((v) => ({ ...v, from: q.id })));
    summary.status = summary.blockedAreas.length ? 'degraded' : (summary.qualifications.length ? 'qualified' : 'ok');
    finish(0);
    console.log(`Fixture status: ${summary.status}${summary.blockedAreas.length ? ' — BLOCKED areas: ' + summary.blockedAreas.join(', ') : ''}${summary.qualifiedAreas.length ? ' — QUALIFIED areas: ' + summary.qualifiedAreas.join(', ') : ''}`);
    for (const q of summary.qualifications) console.log(`  qualification ${q.id}: ${q.status} (areas: ${q.affectedAreas.join(', ') || 'none'})`);
  } finally {
    lock.release();
  }
}

main().catch((e) => {
  console.error(sanitize(e.stack || String(e), creds));
  try { finish(e instanceof SafetyError ? 2 : 1); } catch { /* ignore */ }
  process.exit(e instanceof SafetyError ? 2 : 1);
});
