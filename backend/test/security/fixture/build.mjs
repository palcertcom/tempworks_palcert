#!/usr/bin/env node
// Phase 1.0 — build the disposable LOCAL security fixture from a clean checkout.
//
//   cd backend && npm ci && npm run build      # once (no new dependencies)
//   node test/security/fixture/build.mjs       # creates/recreates the fixture
//
// Three databases are (re)created on the local PostgreSQL cluster, owned by a
// dedicated NOSUPERUSER role `tw_secfix` with a freshly generated password:
//
//   A  tw_secfix_migrate  EMPTY database, then `prisma migrate deploy` exactly
//                         as docker-entrypoint.sh runs it. Records whether the
//                         committed migration history can build a schema from
//                         nothing and, if not, the exact blocking migration and
//                         error. Nothing is substituted when it fails.
//   B  tw_secfix_main     the PRODUCTION-SHAPED fixture the tests use. Follows
//                         the repository's own fresh-database recipe
//                         (scripts/dr/drill/drill.sh, scripts/ci/image-checks.sh):
//                         db push → hand-written SQL migrations → each folder
//                         migration executed and recorded as applied → the real
//                         `prisma migrate deploy` (must report nothing pending)
//                         → the real server boot (main.ts startup DDL +
//                         PrismaService.healAdditiveDrift) → canonical seed +
//                         permission sync → deterministic security seed.
//   C  tw_secfix_dbpush   DIAGNOSTIC ONLY: `prisma db push` schema, used solely
//                         to diff against B. Never used by tests.
//
// Admin SQL (role/database creation) runs through `runuser -u postgres -- psql`
// by default; override with SECFIX_ADMIN_PSQL (a command prefix) if your local
// cluster is administered differently. Only the three approved database names
// can ever be dropped or created.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BACKEND_DIR, EVIDENCE_DIR, SERVER_CWD, backendRequire, dbUrl, ensureDirs, generateCredentials,
  sanitize, writeEnvFile,
} from '../lib/paths.mjs';
import {
  APPROVED_DATABASES, FIXTURE_ROLE, MARKER_TABLE, MARKER_TOKEN, SafetyError,
  assertCleanShellEnvironment, assertSafeDatabaseUrl, verifyLiveDatabase,
} from '../lib/safety.mjs';
import { startServer } from '../lib/server.mjs';
import { seedSecurityFixture } from './seed-security.mjs';

const pg = backendRequire('pg');
const PRISMA = join(BACKEND_DIR, 'node_modules', '.bin', 'prisma');
const TS_NODE = join(BACKEND_DIR, 'node_modules', '.bin', 'ts-node');
const summary = { startedAt: new Date().toISOString(), steps: [] };
let creds;

function evidence(name, text) {
  writeFileSync(join(EVIDENCE_DIR, name), sanitize(text, creds));
}

function run(label, cmd, args, { env = {}, file, allowFail = false, timeout = 600_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    cwd: BACKEND_DIR,
    env: { PATH: process.env.PATH, HOME: process.env.HOME || '/tmp', TZ: 'UTC', ...env },
    encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024,
  });
  const out = `$ ${[cmd.replace(BACKEND_DIR + '/', ''), ...args].join(' ')}\n# exit ${r.status}\n${r.stdout || ''}${r.stderr || ''}`;
  if (file) evidence(file, out);
  const step = { label, exit: r.status, ms: Date.now() - t0, evidence: file };
  summary.steps.push(step);
  console.log(`  [${r.status === 0 ? 'ok' : 'EXIT ' + r.status}] ${label}`);
  if (r.status !== 0 && !allowFail) {
    finish(1);
    throw new Error(`${label} failed (exit ${r.status}); see .work/evidence/${file}`);
  }
  return { ...r, out };
}

function adminPsql(sql) {
  const prefix = (process.env.SECFIX_ADMIN_PSQL || 'runuser -u postgres -- psql').split(' ');
  const r = spawnSync(prefix[0], [...prefix.slice(1), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c', sql], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`admin psql failed: ${sanitize(r.stderr, creds)}`);
}

async function query(url, sql, params) {
  assertSafeDatabaseUrl(url);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(sql, params)).rows; } finally { await c.end(); }
}

function finish(code) {
  summary.finishedAt = new Date().toISOString();
  summary.exitCode = code;
  writeFileSync(join(EVIDENCE_DIR, 'fixture-build.json'), sanitize(JSON.stringify(summary, null, 2), creds));
}

async function recreateDatabases() {
  const names = Object.values(APPROVED_DATABASES);
  for (const n of names) if (!/^tw_secfix_[a-z0-9_]+$/.test(n)) throw new SafetyError(`unexpected database name ${n}`);
  adminPsql(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${FIXTURE_ROLE}') THEN
        CREATE ROLE ${FIXTURE_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF; END $$;`);
  adminPsql(`ALTER ROLE ${FIXTURE_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${creds.SECFIX_DB_PASSWORD}'`);
  for (const n of names) {
    adminPsql(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
    adminPsql(`CREATE DATABASE ${n} OWNER ${FIXTURE_ROLE} TEMPLATE template0 ENCODING 'UTF8'`);
  }
  console.log(`  [ok] role ${FIXTURE_ROLE} (NOSUPERUSER) and databases ${names.join(', ')} recreated`);
}

async function writeMarker(url, purpose) {
  await query(url, `CREATE TABLE IF NOT EXISTS "${MARKER_TABLE}" (token text NOT NULL, purpose text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  await query(url, `DELETE FROM "${MARKER_TABLE}"`);
  await query(url, `INSERT INTO "${MARKER_TABLE}" (token, purpose) VALUES ($1, $2)`, [MARKER_TOKEN, purpose]);
}

function folderMigrations() {
  const dir = join(BACKEND_DIR, 'prisma', 'migrations');
  return readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory()).sort();
}

// ── Mode A ───────────────────────────────────────────────────────────────────
async function modeA() {
  console.log('Mode A — empty database + prisma migrate deploy (production entrypoint command)');
  const url = dbUrl(creds, APPROVED_DATABASES.migrate);
  assertSafeDatabaseUrl(url, { expect: 'migrate' });
  await verifyLiveDatabase(pg, url, { requireMarker: false });
  const r = run('A: prisma migrate deploy on an empty database', PRISMA, ['migrate', 'deploy'],
    { env: { DATABASE_URL: url }, file: 'A-migrate-deploy-empty.txt', allowFail: true });
  let rows = [];
  try {
    rows = await query(url, `SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back, left(coalesce(logs,''), 600) AS logs FROM _prisma_migrations ORDER BY started_at`);
  } catch (e) { rows = [{ error: e.message }]; }
  const failed = rows.find((x) => x.finished === false);
  const errLine = (r.out.match(/(ERROR|Error|error)[^\n]*\n?[^\n]*/g) || []).slice(0, 6).join('\n');
  summary.modeA = {
    exit: r.status,
    succeeded: r.status === 0,
    appliedBeforeFailure: rows.filter((x) => x.finished).map((x) => x.migration_name),
    blockingMigration: failed?.migration_name ?? null,
    error: sanitize(errLine, creds).slice(0, 1500),
    totalFolderMigrations: folderMigrations().length,
  };
  console.log(`    → migrate deploy exit ${r.status}; blocking migration: ${summary.modeA.blockingMigration ?? '(none)'}`);
  await writeMarker(url, 'mode-A empty-database migrate-deploy attempt');
}

// ── Mode C (diagnostic) ──────────────────────────────────────────────────────
async function modeC() {
  console.log('Mode C — DIAGNOSTIC ONLY: prisma db push schema for comparison (not used by tests)');
  const url = dbUrl(creds, APPROVED_DATABASES.dbpush);
  assertSafeDatabaseUrl(url, { expect: 'dbpush' });
  run('C: prisma db push (diagnostic comparison only)', PRISMA, ['db', 'push', '--accept-data-loss'],
    { env: { DATABASE_URL: url }, file: 'C-dbpush-diagnostic.txt' });
  dumpSchema(url, 'schema-C-dbpush-diagnostic.sql');
  await writeMarker(url, 'mode-C db push DIAGNOSTIC comparison only');
}

function dumpSchema(url, file) {
  const u = new URL(url);
  const r = spawnSync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '-h', '127.0.0.1', '-p', u.port || '5432', '-U', FIXTURE_ROLE, '-d', u.pathname.slice(1)],
    { env: { PATH: process.env.PATH, PGPASSWORD: creds.SECFIX_DB_PASSWORD }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`pg_dump failed: ${r.stderr}`);
  // Drop volatile lines so two dumps are comparable.
  const text = r.stdout.split('\n').filter((l) => !/^-- Dumped (from|by)|^\\(un)?restrict /.test(l)).join('\n');
  evidence(file, text);
  return text;
}

// ── Mode B ───────────────────────────────────────────────────────────────────
async function modeB() {
  console.log('Mode B — production-shaped fixture (tw_secfix_main)');
  const url = dbUrl(creds, APPROVED_DATABASES.main);
  assertSafeDatabaseUrl(url, { expect: 'main' });
  await verifyLiveDatabase(pg, url, { requireMarker: false });
  const env = { DATABASE_URL: url };

  run('B1: prisma db push (base schema; repository fresh-DB recipe step 1)', PRISMA, ['db', 'push', '--accept-data-loss'], { env, file: 'B1-dbpush.txt' });
  await writeMarker(url, 'mode-B production-shaped security fixture (synthetic data only)');

  const sql = run('B2: hand-written SQL migrations (prisma/run-all-migrations.ts)', TS_NODE, ['--transpile-only', 'prisma/run-all-migrations.ts'],
    { env, file: 'B2-sql-migrations.txt', allowFail: true });
  const failedSql = [...sql.out.matchAll(/^\s+· (\S+\.sql): (.*)$/gm)].map((m) => ({ file: m[1], error: m[2].slice(0, 300) }));
  summary.modeB = { sqlMigrations: { exit: sql.status, succeeded: (sql.out.match(/Succeeded: (\d+\/\d+)/) || [])[1] || null, failed: failedSql } };

  const folder = [];
  for (const m of folderMigrations()) {
    const file = join('prisma', 'migrations', m, 'migration.sql');
    const ex = run(`B3: execute folder migration ${m}`, PRISMA, ['db', 'execute', '--file', file], { env, file: `B3-exec-${m}.txt`, allowFail: true });
    const rs = run(`B3: migrate resolve --applied ${m}`, PRISMA, ['migrate', 'resolve', '--applied', m], { env, file: `B3-resolve-${m}.txt`, allowFail: true });
    folder.push({ migration: m, executeExit: ex.status, resolveExit: rs.status, error: ex.status ? sanitize((ex.out.match(/Error[^\n]*\n?[^\n]*\n?[^\n]*/) || [''])[0], creds).slice(0, 600) : undefined });
  }
  summary.modeB.folderMigrations = folder;

  const dep = run('B4: prisma migrate deploy (production entrypoint command)', PRISMA, ['migrate', 'deploy'], { env, file: 'B4-migrate-deploy.txt', allowFail: true });
  summary.modeB.migrateDeploy = { exit: dep.status, noPending: /No pending migrations/i.test(dep.out) };

  console.log('  … booting the real server once (startup DDL + healAdditiveDrift)');
  mkdirSync(join(SERVER_CWD, 'uploads'), { recursive: true });
  const srv = await startServer({ db: 'main', logName: 'B5-server-bootstrap.log' });
  const stopped = await srv.stop();
  summary.steps.push({ label: 'B5: real server boot (main.ts startup DDL + heal), then stop', exit: 0, stopped });
  console.log('  [ok] B5: real server boot completed and stopped');

  const seedEnv = { ...env, SEED_ADMIN_EMAIL: creds.SECFIX_ADMIN_EMAIL, SEED_ADMIN_PASSWORD: creds.SECFIX_ADMIN_PASSWORD };
  run('B6: canonical seed (prisma/seed.ts: roles, permissions, owner tenant, platform admin)', TS_NODE, ['--transpile-only', 'prisma/seed.ts'], { env: seedEnv, file: 'B6-seed.txt' });
  run('B7: permission sync (prisma/sync-permissions.ts)', TS_NODE, ['--transpile-only', 'prisma/sync-permissions.ts'], { env, file: 'B7-sync-permissions.txt' });

  await verifyLiveDatabase(pg, url, { requireMarker: true });
  const ids = await seedSecurityFixture(url, creds);
  summary.steps.push({ label: 'B8: deterministic security seed (seed-security.mjs)', exit: 0, records: ids.__counts });
  console.log('  [ok] B8: deterministic security seed');

  const mainSchema = dumpSchema(url, 'schema-B-main.sql');
  return mainSchema;
}

async function main() {
  assertCleanShellEnvironment();
  if (existsSync(join(BACKEND_DIR, '.env'))) {
    throw new SafetyError('backend/.env exists — it could inject a real configuration into Prisma/seed scripts. Move it away before building the fixture.');
  }
  ensureDirs();
  creds = generateCredentials();
  writeEnvFile(creds);
  console.log('Generated test-only credentials → test/security/.work/secfix.env (git-ignored, mode 600)');
  await recreateDatabases();
  await modeA();
  await modeC();
  await modeB();
  // Diff B vs C (schema objects only).
  const d = spawnSync('diff', ['-u', join(EVIDENCE_DIR, 'schema-C-dbpush-diagnostic.sql'), join(EVIDENCE_DIR, 'schema-B-main.sql')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  evidence('schema-diff-C-vs-B.diff', d.stdout);
  const added = (d.stdout.match(/^\+(?!\+\+)/gm) || []).length;
  const removed = (d.stdout.match(/^-(?!--)/gm) || []).length;
  summary.schemaDiff = { linesOnlyInMain: added, linesOnlyInDbPush: removed };
  console.log(`Schema diff (db push diagnostic vs production-shaped): +${added} / -${removed} lines`);
  finish(0);
  console.log('Fixture ready. Evidence: test/security/.work/evidence/');
}

main().catch((e) => {
  console.error(sanitize(e.stack || String(e), creds));
  try { finish(e instanceof SafetyError ? 2 : 1); } catch { /* ignore */ }
  process.exit(e instanceof SafetyError ? 2 : 1);
});
