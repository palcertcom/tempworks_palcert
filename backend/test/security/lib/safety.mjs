// Fail-closed safety guard for the security fixture.
//
// This guard is deliberately INDEPENDENT of the application's own runtime
// classification (saas/tenancy/env-safety). The application server is started
// with NODE_ENV=production so that it behaves like production (tenant pilot
// inert); the application's classifier would therefore call the environment
// "UNSAFE_PRODUCTION". The checks below decide on their own whether a database
// may be touched, and refuse on any doubt.
//
// A fixture database URL is accepted only when ALL of the following hold:
//   1. protocol postgres:/postgresql:
//   2. host is literally 127.0.0.1
//   3. port is the dedicated fixture instance port (SECFIX_PG_PORT, default 54329)
//   4. database name is one of the approved fixture names (APPROVED_DATABASES)
//   5. user name is the dedicated fixture role (FIXTURE_ROLE)
//   6. no host/hostaddr/TLS-file/service parameters that could redirect it
// After connecting, verifyLiveDatabase() additionally checks the server-side
// view (current_database(), current_user, inet_server_addr(), inet_server_port())
// and the fixture marker table, whose instance token must equal the token of
// the dedicated instance recorded in .work/pg/instance.json.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORK_DIR } from './paths.mjs';

export const FIXTURE_ROLE = 'tw_secfix';
export const APPROVED_DATABASES = Object.freeze({
  main: 'tw_secfix_main',          // production-shaped compatibility fixture used by the tests
  migrate: 'tw_secfix_migrate',    // empty database: pure `prisma migrate deploy` attempt
  dbpush: 'tw_secfix_dbpush',      // DIAGNOSTIC ONLY: `prisma db push` schema for comparison
});
export const MARKER_TABLE = '_secfix_marker';
export const MARKER_TOKEN = 'tempworks-phase1.0-security-fixture-synthetic-data-only';
const INSTANCE_IDENTITY = join(WORK_DIR, 'pg', 'instance.json');

export class SafetyError extends Error {
  constructor(msg) {
    super(`[secfix-safety] REFUSED: ${msg}`);
    this.name = 'SafetyError';
  }
}

export function pgPort(env = process.env) {
  const p = Number(env.SECFIX_PG_PORT || 54329);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new SafetyError(`SECFIX_PG_PORT ${env.SECFIX_PG_PORT} is not a valid unprivileged port`);
  return p;
}

function instanceToken() {
  if (!existsSync(INSTANCE_IDENTITY)) return null;
  try { return JSON.parse(readFileSync(INSTANCE_IDENTITY, 'utf8')); } catch { return null; }
}

// PostgreSQL client libraries read PGHOST, PGPORT, PGUSER, PGPASSWORD,
// PGDATABASE, PGSERVICE, PGPASSFILE, PGSSL*, … to fill in missing settings.
// The fixture must never depend on them: remove them from this process.
export function scrubPgEnvironment(env = process.env) {
  const removed = Object.keys(env).filter((k) => /^PG[A-Z_]*$/.test(k));
  for (const k of removed) delete env[k];
  return removed;
}

export function assertSafeDatabaseUrl(url, { expect, port = pgPort() } = {}) {
  if (!url || typeof url !== 'string') throw new SafetyError('no database URL given');
  let u;
  try { u = new URL(url); } catch { throw new SafetyError('database URL is not parseable'); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new SafetyError(`protocol ${u.protocol} not allowed`);
  if (u.hostname !== '127.0.0.1') throw new SafetyError(`host "${u.hostname}" is not 127.0.0.1`);
  if (Number(u.port || 5432) !== port) throw new SafetyError(`port ${u.port || 5432} is not the fixture instance port ${port}`);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const approved = Object.values(APPROVED_DATABASES);
  if (!approved.includes(db)) throw new SafetyError(`database "${db}" is not an approved fixture database (${approved.join(', ')})`);
  if (expect && db !== APPROVED_DATABASES[expect]) throw new SafetyError(`expected database "${APPROVED_DATABASES[expect]}", got "${db}"`);
  if (decodeURIComponent(u.username) !== FIXTURE_ROLE) throw new SafetyError(`user "${u.username}" is not the fixture role "${FIXTURE_ROLE}"`);
  for (const k of u.searchParams.keys()) {
    if (!['sslmode', 'connection_limit', 'schema'].includes(k)) throw new SafetyError(`URL parameter "${k}" is not allowed for the local fixture`);
  }
  if (u.searchParams.has('sslmode') && u.searchParams.get('sslmode') !== 'disable') throw new SafetyError('sslmode must be "disable" for the loopback fixture');
  return { db, host: u.hostname, port: Number(u.port) };
}

// Server-side verification. `pg` is resolved from the backend's node_modules.
export async function verifyLiveDatabase(pg, url, { requireMarker = true } = {}) {
  scrubPgEnvironment();
  const { db, port } = assertSafeDatabaseUrl(url);
  const id = instanceToken();
  if (!id) throw new SafetyError('no dedicated fixture instance identity (.work/pg/instance.json)');
  if (id.port !== port) throw new SafetyError(`URL port ${port} differs from the instance port ${id.port}`);
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const r = await client.query(
      `SELECT current_database() AS db, current_user AS usr, inet_server_addr()::text AS addr,
              inet_server_port() AS port, current_setting('server_version') AS version`,
    );
    const row = r.rows[0];
    if (row.db !== db) throw new SafetyError(`server reports database "${row.db}", URL says "${db}"`);
    if (row.usr !== FIXTURE_ROLE) throw new SafetyError(`server reports user "${row.usr}"`);
    if (!/^127\.0\.0\.1(\/32)?$/.test(row.addr || '')) throw new SafetyError(`server address ${row.addr} is not 127.0.0.1`);
    if (Number(row.port) !== id.port) throw new SafetyError(`server port ${row.port} is not the instance port ${id.port}`);
    if (requireMarker) {
      const m = await client.query(`SELECT to_regclass('public.${MARKER_TABLE}') IS NOT NULL AS present`);
      if (!m.rows[0].present) throw new SafetyError(`marker table ${MARKER_TABLE} missing — not a fixture database`);
      const t = await client.query(`SELECT token, instance_token FROM "${MARKER_TABLE}" LIMIT 1`);
      if (t.rows[0]?.token !== MARKER_TOKEN) throw new SafetyError('fixture marker token mismatch');
      if (t.rows[0]?.instance_token !== id.token) throw new SafetyError('fixture marker belongs to a different instance');
    }
    return row;
  } finally {
    await client.end();
  }
}

// Environment variables that must never reach the fixture or the server
// started for the tests. Their presence means the shell may be configured for
// a real environment; refuse rather than guess.
export const FORBIDDEN_ENV = [
  'DO_SPACES_ACCESS_KEY', 'DO_SPACES_SECRET_KEY', 'DO_SPACES_ENDPOINT', 'DO_SPACES_BUCKET',
  'BACKUP_SPACES_ACCESS_KEY', 'BACKUP_SPACES_SECRET_KEY', 'RESEND_API_KEY', 'DATABASE_CA_CERT',
];
export function assertCleanShellEnvironment(env = process.env) {
  const present = FORBIDDEN_ENV.filter((k) => env[k]);
  if (present.length) throw new SafetyError(`refusing to run with real-environment variables set: ${present.join(', ')}`);
  if (env.DATABASE_URL) {
    // A pre-set DATABASE_URL is only tolerated if it is itself a fixture URL.
    assertSafeDatabaseUrl(env.DATABASE_URL);
  }
}

// Every child process (server, prisma, seed scripts, node --test) gets an
// environment built from an allow-list. This re-validates the FINAL
// environment after all overrides, so an override cannot redirect a child.
const PROXY_RE = /^(https?|all|no|ftp|ws|wss|grpc|global_agent_https?|npm_config_(https_)?proxy|yarn_https?|docker_https?)_?proxy$/i;
export function assertSafeChildEnv(env, { expectDb } = {}) {
  const problems = [];
  for (const k of Object.keys(env)) {
    if (/^PG[A-Z_]*$/.test(k) && k !== 'PGPASSWORD') problems.push(`${k} (PostgreSQL client variable)`);
    if (PROXY_RE.test(k) || /PROXY/i.test(k)) problems.push(`${k} (proxy variable)`);
    if (FORBIDDEN_ENV.includes(k)) problems.push(`${k} (real-environment variable)`);
    if (/^(AWS_|GH_|GITHUB_|CLOUDSDK_|GOOGLE_)/.test(k)) problems.push(`${k} (cloud/SCM credential variable)`);
  }
  if (problems.length) throw new SafetyError(`child environment carries forbidden variables: ${problems.join(', ')}`);
  if (env.DATABASE_URL !== undefined) assertSafeDatabaseUrl(env.DATABASE_URL, expectDb ? { expect: expectDb } : {});
  return env;
}
