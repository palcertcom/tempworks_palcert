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
//   A  tw_secfix_migrate  PURE MIGRATION-PATH VALIDATION (Phase 7A): empty
//                         database, then the supported FRESH-INSTALL path —
//                         scripts/release/release-migrate.mjs `install`
//                         (original-import baseline verified, then every release
//                         migration through the guarded executor), then the
//                         application's read-only readiness check. Nothing is
//                         substituted. (`prisma migrate deploy` is no longer a
//                         supported path: doc 69.)
//   B  tw_secfix_main     PRODUCTION-SHAPED COMPATIBILITY FIXTURE (the only one
//                         the tests use). The ORIGINAL IMPORTED schema rebuilt
//                         with revision 63527e8's own recipe (db push, its
//                         hand-written SQL, its 13 folder migrations, its
//                         start-up DDL), then the supported UPGRADE path —
//                         release-migrate `upgrade` — exactly as a database of
//                         the original deployment would be upgraded; then the
//                         real server boots (read-only readiness check, no DDL)
//                         and the seeds run. NOT claimed to be equivalent to any
//                         production database (see doc 09 §2, doc 69).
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
import { dirname, join } from 'node:path';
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
import { run as releaseRun, FIXTURE_BUILD } from '../../../scripts/release/release-migrate.mjs';
import { buildRecipeDb } from '../../../scripts/release/lib/recipe-db.mjs';
import { BASELINE_REVISION, HISTORICAL_MIGRATIONS } from '../../../scripts/release/release-manifest.mjs';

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
  console.log('Mode A — pure migration-path validation: empty database + release-migrate install (supported fresh-install path)');
  const url = dbUrl(creds, APPROVED_DATABASES.migrate);
  assertSafeDatabaseUrl(url, { expect: 'migrate' });
  await verifyLiveDatabase(pg, url, { requireMarker: false });
  const t0 = Date.now();
  const ev = await releaseRun({ command: 'install', url, localOnly: true, allowDb: APPROVED_DATABASES.migrate, env: { NODE_ENV: 'test' }, fixtureBuild: FIXTURE_BUILD });
  evidence('A-release-install.json', JSON.stringify(ev, null, 2));
  const readiness = ev.steps.find((x) => x.step === 'READINESS');
  summary.steps.push({ label: 'A: release-migrate install on an empty database', exit: ev.outcome === 'OK' ? 0 : 1, ms: Date.now() - t0, evidence: 'A-release-install.json' });
  summary.modeA = {
    purpose: 'pure migration-path validation (not used by tests): the supported fresh-install path',
    succeeded: ev.outcome === 'OK',
    refusal: ev.refusal ?? null,
    applied: (ev.steps.find((x) => x.step === 'APPLY')?.results ?? []).map((r) => `${r.name}: ${r.outcome}`),
    readiness: readiness ? { ready: readiness.ok, failures: readiness.failureCount } : null,
  };
  console.log(`  [${ev.outcome === 'OK' ? 'ok' : 'FAIL'}] A: install ${ev.outcome}${ev.refusal ? ' ' + ev.refusal.code : ''}; readiness ${readiness?.ok ? 'READY' : 'NOT READY'}`);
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

  // B1–B3: the ORIGINAL IMPORTED schema, rebuilt with revision 63527e8's own
  // recipe (scripts/release/lib/recipe-db.mjs). REV-014 still applies: a
  // historical folder migration is recorded only when its SQL succeeded or
  // when every declared postcondition holds (saas_phase249, MIG-02).
  // The recipe's SQL runs through the node pg driver in a child process
  // (lib/sql-child.mjs) as the fixture role, never through a client binary,
  // with the same allow-listed, re-validated environment as every child.
  const SQL_CHILD = join(BACKEND_DIR, 'test', 'security', 'lib', 'sql-child.mjs');
  const recipeEnv = (db) => assertSafeChildEnv({ ...childEnv({ DATABASE_URL: dbUrl(creds, db), NODE_ENV: 'development' }), PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, { expectDb: 'main' });
  const sqlChild = (db, args) => spawnSync(process.execPath, [SQL_CHILD, ...args], { cwd: BACKEND_DIR, env: recipeEnv(db), encoding: 'utf8', timeout: 300_000 });
  const fx = {
    childEnv: recipeEnv,
    redact: (t) => sanitize(String(t), creds),
    scalar: (db, q) => { const r = sqlChild(db, ['scalar', q]); if (r.status !== 0) throw new Error(sanitize(r.stderr, creds)); return r.stdout.trim(); },
    execFile: (db, f) => { const r = sqlChild(db, ['file', f]); return { status: r.status, out: r.stdout, err: r.stderr }; },
    execStatements: (db, f) => { const r = sqlChild(db, ['statements', f]); if (r.status !== 0) throw new Error(sanitize(r.stderr, creds)); return { status: 0, stderr: r.stderr }; },
  };
  const t1 = Date.now();
  const recipe = buildRecipeDb(fx, APPROVED_DATABASES.main, { ref: BASELINE_REVISION, work: join(BACKEND_DIR, '.release-work', 'secfix-b0'), folders: HISTORICAL_MIGRATIONS, postconditions: MIGRATION_POSTCONDITIONS, create: false });
  evidence('B1-B3-original-import-recipe.json', JSON.stringify(recipe, null, 2));
  summary.steps.push({ label: `B1–B3: original imported schema (revision ${BASELINE_REVISION.slice(0, 7)} recipe: db push, hand-written SQL, 13 historical migrations, its start-up DDL)`, exit: 0, ms: Date.now() - t1, evidence: 'B1-B3-original-import-recipe.json' });
  console.log('  [ok] B1–B3: original imported schema rebuilt with its own recipe');
  await marker(url, 'mode-B production-shaped compatibility fixture (synthetic data only)');
  summary.modeB = {
    purpose: 'production-shaped compatibility fixture (used by tests; not claimed equivalent to production): original imported schema + supported upgrade path',
    recipe: { revision: BASELINE_REVISION, steps: recipe.steps, startup: recipe.boot },
    folderMigrations: recipe.folder.map((f) => ({ migration: f.name, recordedAs: f.recorded ? (f.how === 'sql' ? 'applied (SQL succeeded)' : 'applied (documented exception: postconditions verified)') : 'NOT recorded', ...(f.recovered ? { postconditions: f.recovered.postconditions } : {}) })),
  };
  for (const f of recipe.folder) {
    if (!f.recorded) qualify({ id: `B3:${f.name}`, issue: 'historical folder migration not reproducible', status: 'unsatisfied', affectedAreas: Object.keys(AREA_PRECONDITIONS) });
    else if (f.how !== 'sql') qualify({ id: `B3:${f.name}`, issue: 'historical folder migration conflicts with a db-push object (MIG-02); recorded because every declared postcondition holds', status: 'verified-postconditions', migration: f.name, affectedAreas: [], exception: 'documented exception (fixture/postconditions.mjs)' });
  }

  // B4: the supported upgrade path (scripts/release/release-migrate.mjs).
  const t2 = Date.now();
  const up = await releaseRun({ command: 'upgrade', url, localOnly: true, allowDb: APPROVED_DATABASES.main, env: { NODE_ENV: 'test' }, fixtureBuild: FIXTURE_BUILD });
  evidence('B4-release-upgrade.json', JSON.stringify(up, null, 2));
  summary.steps.push({ label: 'B4: release-migrate upgrade (supported path; guarded executor; read-only readiness)', exit: up.outcome === 'OK' ? 0 : 1, ms: Date.now() - t2, evidence: 'B4-release-upgrade.json' });
  summary.modeB.upgrade = { outcome: up.outcome, refusal: up.refusal ?? null, applied: (up.steps.find((x) => x.step === 'APPLY')?.results ?? []).map((r) => `${r.name}: ${r.outcome}`) };
  if (up.outcome !== 'OK') throw new Error(`B4: release upgrade refused: ${JSON.stringify(up.refusal).slice(0, 600)}`);
  console.log('  [ok] B4: release-migrate upgrade');

  console.log('  … booting the real server once (read-only schema readiness; no DDL)');
  mkdirSync(join(SERVER_CWD, 'uploads'), { recursive: true });
  const srv = await startServer({ db: 'main', logName: 'B5-server-bootstrap.log' });
  const stopped = await srv.stop();
  summary.steps.push({ label: 'B5: real server boot (read-only schema readiness), then stop', exit: 0, stopped });
  const bootLog = readFileSync(join(WORK_DIR, 'B5-server-bootstrap.log'), 'utf8');
  summary.modeB.readiness = (bootLog.match(/Schema ready: [^\n\x1b]*/) || [null])[0];
  if (!summary.modeB.readiness) throw new Error('B5: the server did not report a ready schema');
  console.log(`  [ok] B5: ${summary.modeB.readiness}`);

  const seedEnv = { ...env, SEED_ADMIN_EMAIL: creds.SECFIX_ADMIN_EMAIL, SEED_ADMIN_PASSWORD: creds.SECFIX_ADMIN_PASSWORD };
  run('B6: canonical seed (prisma/seed.ts: roles, permissions, owner tenant, platform admin)', TS_NODE, ['--transpile-only', 'prisma/seed.ts'], { env: seedEnv, file: 'B6-seed.txt' });
  run('B7: read-only permission reconciliation report (P4, prisma/sync-permissions.ts; changes nothing)', TS_NODE, ['--transpile-only', 'prisma/sync-permissions.ts'], { env, file: 'B7-sync-permissions.txt' });

  await verifyLiveDatabase(pg, url, { requireMarker: true });
  // Phase 7A-RBAC E1: SECFIX_RBAC_PROFILE=A (default, explicit-grant fixture)
  // or B (genuine default-role fixture, verified against the approved matrix).
  const profile = process.env.SECFIX_RBAC_PROFILE || 'A';
  const ids = await seedSecurityFixture(url, creds, { profile });
  summary.rbacProfile = ids.RBAC_PROFILE;
  writeFileSync(join(EVIDENCE_DIR, 'rbac-profile.json'), JSON.stringify(ids.RBAC_PROFILE, null, 2) + '\n');
  summary.steps.push({ label: `B8: deterministic security seed (seed-security.mjs), RBAC profile ${profile}`, exit: 0, records: ids.__counts });
  console.log(`  [ok] B8: deterministic security seed — RBAC profile ${profile}: ${ids.RBAC_PROFILE.persistedBuiltInGrants} built-in grants, sha256 ${ids.RBAC_PROFILE.persistedBuiltInSha256.slice(0, 16)}… (approved defaults ${ids.RBAC_PROFILE.approvedDefaultsSha256.slice(0, 16)}…, equal: ${ids.RBAC_PROFILE.equalsApprovedDefaults})`);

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
