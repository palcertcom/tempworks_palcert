// Fail-closed safety guard for the Phase 1.0 security fixture.
//
// This guard is deliberately INDEPENDENT of the application's own runtime
// classification (saas/tenancy/env-safety). The application server is started
// with NODE_ENV=production so that it behaves like production (tenant pilot
// inert); the application's classifier would therefore call the environment
// "UNSAFE_PRODUCTION". The checks below decide on their own whether a database
// may be touched, and refuse on any doubt.
//
// A database URL is accepted only when ALL of the following hold:
//   1. protocol postgres:/postgresql:
//   2. host is a literal loopback address (127.0.0.1, ::1 or "localhost")
//   3. database name is one of the approved fixture names (APPROVED_DATABASES)
//   4. user name is the dedicated fixture role (FIXTURE_ROLE)
//   5. no TLS / sslmode parameters pointing at a remote server
// After connecting, verifyLiveDatabase() additionally checks the server-side
// view (current_database(), current_user, inet_server_addr()) and, for every
// step after creation, the presence of the fixture marker row.

export const FIXTURE_ROLE = 'tw_secfix';
export const APPROVED_DATABASES = Object.freeze({
  main: 'tw_secfix_main',          // production-shaped fixture used by the tests
  migrate: 'tw_secfix_migrate',    // empty database: pure `prisma migrate deploy` attempt
  dbpush: 'tw_secfix_dbpush',      // DIAGNOSTIC ONLY: `prisma db push` schema for comparison
});
export const MARKER_TABLE = '_secfix_marker';
export const MARKER_TOKEN = 'tempworks-phase1.0-security-fixture-synthetic-data-only';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export class SafetyError extends Error {
  constructor(msg) {
    super(`[secfix-safety] REFUSED: ${msg}`);
    this.name = 'SafetyError';
  }
}

export function assertSafeDatabaseUrl(url, { expect } = {}) {
  if (!url || typeof url !== 'string') throw new SafetyError('no database URL given');
  let u;
  try { u = new URL(url); } catch { throw new SafetyError('database URL is not parseable'); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new SafetyError(`protocol ${u.protocol} not allowed`);
  if (!LOOPBACK_HOSTS.has(u.hostname)) throw new SafetyError(`host "${u.hostname}" is not a loopback address`);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const approved = Object.values(APPROVED_DATABASES);
  if (!approved.includes(db)) throw new SafetyError(`database "${db}" is not an approved fixture database (${approved.join(', ')})`);
  if (expect && db !== APPROVED_DATABASES[expect]) throw new SafetyError(`expected database "${APPROVED_DATABASES[expect]}", got "${db}"`);
  if (decodeURIComponent(u.username) !== FIXTURE_ROLE) throw new SafetyError(`user "${u.username}" is not the fixture role "${FIXTURE_ROLE}"`);
  for (const k of ['sslrootcert', 'sslcert', 'sslkey', 'host', 'hostaddr']) {
    if (u.searchParams.has(k)) throw new SafetyError(`URL parameter "${k}" is not allowed for the local fixture`);
  }
  return { db, host: u.hostname, port: u.port || '5432' };
}

// Server-side verification. `pg` is resolved from the backend's node_modules.
export async function verifyLiveDatabase(pg, url, { requireMarker = true } = {}) {
  const { db } = assertSafeDatabaseUrl(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const r = await client.query(
      `SELECT current_database() AS db, current_user AS usr, inet_server_addr()::text AS addr,
              current_setting('server_version') AS version`,
    );
    const row = r.rows[0];
    if (row.db !== db) throw new SafetyError(`server reports database "${row.db}", URL says "${db}"`);
    if (row.usr !== FIXTURE_ROLE) throw new SafetyError(`server reports user "${row.usr}"`);
    // NULL addr = Unix socket; otherwise it must be a loopback address.
    if (row.addr && !/^(127\.|::1)/.test(row.addr)) throw new SafetyError(`server address ${row.addr} is not loopback`);
    if (requireMarker) {
      const m = await client.query(
        `SELECT to_regclass('public.${MARKER_TABLE}') IS NOT NULL AS present`,
      );
      if (!m.rows[0].present) throw new SafetyError(`marker table ${MARKER_TABLE} missing — not a fixture database`);
      const t = await client.query(`SELECT token FROM "${MARKER_TABLE}" LIMIT 1`);
      if (t.rows[0]?.token !== MARKER_TOKEN) throw new SafetyError('fixture marker token mismatch');
    }
    return row;
  } finally {
    await client.end();
  }
}

// Environment variables that must never reach the fixture or the server
// started for the tests. Their presence means the shell may be configured for
// a real environment; refuse rather than guess.
const FORBIDDEN_ENV = [
  'DO_SPACES_ACCESS_KEY', 'DO_SPACES_SECRET_KEY', 'BACKUP_SPACES_ACCESS_KEY',
  'RESEND_API_KEY', 'DATABASE_CA_CERT',
];
export function assertCleanShellEnvironment(env = process.env) {
  const present = FORBIDDEN_ENV.filter((k) => env[k]);
  if (present.length) throw new SafetyError(`refusing to run with real-environment variables set: ${present.join(', ')}`);
  if (env.DATABASE_URL) {
    // A pre-set DATABASE_URL is only tolerated if it is itself a fixture URL.
    assertSafeDatabaseUrl(env.DATABASE_URL);
  }
}
