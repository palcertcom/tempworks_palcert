// Dedicated, disposable PostgreSQL instance for the security fixture (REV-011).
//
// The fixture never uses a shared or system PostgreSQL cluster. Each fixture
// build creates its OWN instance with `initdb` under the git-ignored
// test/security/.work/pg/ directory:
//
//   * listens on 127.0.0.1 only, on SECFIX_PG_PORT (default 54329), with NO
//     Unix socket and a pg_hba.conf that admits only 127.0.0.1/32 with
//     scram-sha-256 (every other connection is rejected);
//   * its bootstrap superuser `secfix_admin` has a freshly generated password;
//   * its identity (random instance token, PostgreSQL system identifier,
//     data directory, port) is recorded in .work/pg/instance.json and in a
//     token file inside the data directory.
//
// Every administrative connection is made by this module with an EXPLICIT
// configuration (no inherited PG* variables, no service or password files,
// no command-prefix overrides) and is verified against that identity before
// any SQL runs. Destructive helpers refuse anything that is not provably
// fixture-owned.
import { spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { WORK_DIR, backendRequire } from './paths.mjs';
import { FIXTURE_ROLE, MARKER_TABLE, MARKER_TOKEN, SafetyError, pgPort, scrubPgEnvironment } from './safety.mjs';
export { pgPort };

export const PG_ROOT = join(WORK_DIR, 'pg');
export const PG_DATA = join(PG_ROOT, 'data');
export const PG_LOG = join(PG_ROOT, 'postgres.log');
export const IDENTITY_FILE = join(PG_ROOT, 'instance.json');
const DATA_TOKEN_FILE = 'secfix-instance.json';
export const ADMIN_ROLE = 'secfix_admin';
export const ROLE_MARKER = `${MARKER_TOKEN}:role`;
export const DB_MARKER = `${MARKER_TOKEN}:database`;
const NAME_RE = /^tw_secfix_[a-z0-9_]{1,40}$/;


// PostgreSQL server binaries: the newest /usr/lib/postgresql/<ver>/bin that
// contains every tool needed. No user-supplied command or prefix is accepted.
export function pgBinDir() {
  const base = '/usr/lib/postgresql';
  const need = ['initdb', 'pg_ctl', 'postgres', 'pg_controldata', 'pg_dump'];
  const cands = existsSync(base) ? readdirSync(base).filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a)) : [];
  for (const v of cands) {
    const dir = join(base, v, 'bin');
    if (need.every((b) => existsSync(join(dir, b)))) return dir;
  }
  throw new SafetyError(`no PostgreSQL server binaries found under ${base}/<version>/bin (need ${need.join(', ')})`);
}

// Root cannot run initdb/postgres; drop to the `postgres` OS user in that case.
function asServerUser(cmd, args, opts = {}) {
  const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', HOME: PG_ROOT };
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  let r;
  if (isRoot) {
    const runuser = ['/usr/sbin/runuser', '/sbin/runuser', '/usr/bin/runuser'].find((x) => existsSync(x));
    if (!runuser) throw new SafetyError('running as root but runuser is not available to drop to the postgres OS user');
    r = spawnSync(runuser, ['-u', 'postgres', '--', cmd, ...args], { env, encoding: 'utf8', timeout: 120_000, ...opts });
  } else {
    r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 120_000, ...opts });
  }
  if (r.error) r.stderr = `${r.stderr || ''}${r.error.message}`;
  return r;
}

function inside(child, parent) {
  const c = resolve(child); const p = resolve(parent);
  return c === p || c.startsWith(p + sep);
}

export function readIdentity() {
  if (!existsSync(IDENTITY_FILE)) return null;
  return JSON.parse(readFileSync(IDENTITY_FILE, 'utf8'));
}

function serverUserIds() {
  const r = spawnSync('id', ['-u', 'postgres'], { encoding: 'utf8' });
  const g = spawnSync('id', ['-g', 'postgres'], { encoding: 'utf8' });
  if (r.status !== 0 || g.status !== 0) throw new SafetyError('OS user "postgres" not found (needed to run initdb as root)');
  return { uid: Number(r.stdout.trim()), gid: Number(g.stdout.trim()) };
}

// Is a postmaster running for OUR data directory?
export function instanceRunning() {
  if (!existsSync(join(PG_DATA, 'PG_VERSION'))) return false;
  const r = asServerUser(join(pgBinDir(), 'pg_ctl'), ['-D', PG_DATA, 'status']);
  return r.status === 0;
}

export function stopInstance() {
  if (!existsSync(join(PG_DATA, 'PG_VERSION'))) return { stopped: false, reason: 'no instance' };
  if (!instanceRunning()) return { stopped: false, reason: 'not running' };
  const r = asServerUser(join(pgBinDir(), 'pg_ctl'), ['-D', PG_DATA, '-m', 'fast', '-w', '-t', '60', 'stop']);
  return { stopped: r.status === 0, exit: r.status };
}

// Remove the instance directory, but ONLY if it is provably ours: inside
// .work/pg, and the token in the data directory equals instance.json.
export function destroyInstance() {
  if (!existsSync(PG_ROOT)) return;
  if (!inside(PG_ROOT, WORK_DIR)) throw new SafetyError(`instance root ${PG_ROOT} is outside ${WORK_DIR}`);
  if (existsSync(PG_DATA)) {
    const id = readIdentity();
    const tokFile = join(PG_DATA, DATA_TOKEN_FILE);
    const tok = existsSync(tokFile) ? JSON.parse(readFileSync(tokFile, 'utf8')).token : null;
    if (!id || !tok || id.token !== tok) {
      throw new SafetyError(`${PG_DATA} exists but is not a verifiable secfix instance (token missing or mismatched). Refusing to delete it; remove it manually if it is yours.`);
    }
    stopInstance();
  }
  rmSync(PG_ROOT, { recursive: true, force: true });
}

// Create and start a brand-new instance. Returns its identity.
// When running as root the server runs as the `postgres` OS user, which must
// be able to traverse every ancestor of PG_ROOT. Permissions of directories
// outside the fixture are never changed; the build refuses with the first
// inaccessible ancestor instead (e.g. a checkout under a private /tmp dir).
function assertServerUserCanReach(dir) {
  const test = ['/usr/bin/test', '/bin/test'].find((x) => existsSync(x));
  if (!test) return;
  const chain = [];
  for (let d = resolve(dir); ; d = dirname(d)) { chain.unshift(d); if (d === dirname(d)) break; }
  for (const d of chain) {
    const r = asServerUser(test, ['-x', d]);
    if (r.status !== 0) {
      throw new SafetyError(`the postgres OS user cannot traverse ${d}; the fixture instance cannot live below it. `
        + 'Run the suite from a checkout whose parent directories are traversable by that user (directory permissions outside the fixture are never changed).');
    }
  }
}

export function createInstance(adminPassword) {
  const bin = pgBinDir();
  const port = pgPort();
  destroyInstance();
  mkdirSync(PG_ROOT, { recursive: true, mode: 0o700 });
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const ids = isRoot ? serverUserIds() : null;
  if (ids) chownSync(PG_ROOT, ids.uid, ids.gid);
  if (isRoot) assertServerUserCanReach(PG_ROOT);
  const pwfile = join(PG_ROOT, '.pw');
  writeFileSync(pwfile, `${adminPassword}\n`, { mode: 0o600 });
  if (ids) chownSync(pwfile, ids.uid, ids.gid);
  const init = asServerUser(join(bin, 'initdb'), ['-D', PG_DATA, '-U', ADMIN_ROLE, `--pwfile=${pwfile}`, '-A', 'scram-sha-256', '-E', 'UTF8', '--no-locale', '--no-instructions']);
  rmSync(pwfile, { force: true });
  if (init.status !== 0) throw new Error(`initdb failed (exit ${init.status}): ${(init.stderr || '').slice(0, 800)}`);

  // Network surface: loopback TCP only, no Unix socket, scram for 127.0.0.1/32 only.
  writeFileSync(join(PG_DATA, 'pg_hba.conf'), '# secfix: loopback TCP with password only; everything else is rejected\nhost all all 127.0.0.1/32 scram-sha-256\n');
  const conf = [
    '', '# ── secfix disposable fixture instance ──',
    "listen_addresses = '127.0.0.1'", `port = ${port}`, "unix_socket_directories = ''",
    'ssl = off', 'fsync = off', 'synchronous_commit = off', 'full_page_writes = off', 'max_connections = 100',
  ].join('\n');
  writeFileSync(join(PG_DATA, 'postgresql.conf'), readFileSync(join(PG_DATA, 'postgresql.conf'), 'utf8') + conf + '\n');

  const ctrl = spawnSync(join(bin, 'pg_controldata'), [PG_DATA], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  const sysid = (ctrl.stdout.match(/Database system identifier:\s+(\d+)/) || [])[1];
  if (!sysid) throw new Error(`pg_controldata did not report a system identifier: ${ctrl.stderr}`);
  const identity = {
    token: randomBytes(24).toString('hex'),
    systemIdentifier: sysid,
    dataDir: realpathSync(PG_DATA),
    port,
    host: '127.0.0.1',
    binDir: bin,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(join(PG_DATA, DATA_TOKEN_FILE), JSON.stringify({ token: identity.token }));
  writeFileSync(IDENTITY_FILE, JSON.stringify(identity, null, 2));
  if (ids) {
    for (const f of ['pg_hba.conf', 'postgresql.conf', DATA_TOKEN_FILE]) chownSync(join(PG_DATA, f), ids.uid, ids.gid);
  }
  startInstance();
  return identity;
}

export function startInstance() {
  const id = readIdentity();
  if (!id) throw new SafetyError('no secfix instance identity (.work/pg/instance.json); build the fixture first');
  if (!existsSync(join(PG_DATA, DATA_TOKEN_FILE)) || JSON.parse(readFileSync(join(PG_DATA, DATA_TOKEN_FILE), 'utf8')).token !== id.token) {
    throw new SafetyError('data directory token does not match instance.json');
  }
  if (instanceRunning()) return { started: false, reason: 'already running' };
  if (existsSync(PG_LOG) && typeof process.getuid === 'function' && process.getuid() === 0) {
    const ids = serverUserIds(); chownSync(PG_LOG, ids.uid, ids.gid);
  } else if (!existsSync(PG_LOG) && typeof process.getuid === 'function' && process.getuid() === 0) {
    writeFileSync(PG_LOG, ''); const ids = serverUserIds(); chownSync(PG_LOG, ids.uid, ids.gid);
  }
  const r = asServerUser(join(id.binDir, 'pg_ctl'), ['-D', PG_DATA, '-l', PG_LOG, '-w', '-t', '60', 'start']);
  if (r.status !== 0) {
    const tail = existsSync(PG_LOG) ? readFileSync(PG_LOG, 'utf8').slice(-1200) : '';
    throw new Error(`pg_ctl start failed (exit ${r.status}); is port ${id.port} already in use? ${r.stderr || ''}\n${tail}`);
  }
  return { started: true };
}

// ── Verified administrative connection ───────────────────────────────────────
// Explicit configuration only. The pg library would otherwise fill missing
// fields from PGHOST/PGPORT/PGUSER/...; those variables are removed from this
// process first, and every field is given explicitly anyway.
export async function adminConnect(adminPassword, { database = 'postgres' } = {}) {
  scrubPgEnvironment();
  const id = readIdentity();
  if (!id) throw new SafetyError('no secfix instance identity; refusing administrative SQL');
  if (id.host !== '127.0.0.1') throw new SafetyError(`instance host ${id.host} is not 127.0.0.1`);
  if (id.port !== pgPort()) throw new SafetyError(`SECFIX_PG_PORT (${pgPort()}) differs from the instance port (${id.port})`);
  const pg = backendRequire('pg');
  const client = new pg.Client({ host: '127.0.0.1', port: id.port, user: ADMIN_ROLE, password: adminPassword, database, ssl: false, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await verifyAdminConnection(client, id);
  } catch (e) { await client.end().catch(() => {}); throw e; }
  return client;
}

// Server identity: the connected server must be THE instance recorded at initdb.
export async function verifyAdminConnection(client, id = readIdentity()) {
  const r = (await client.query(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS sysid,
      current_setting('data_directory') AS datadir, inet_server_addr()::text AS addr, inet_server_port() AS port,
      current_user AS usr, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su`)).rows[0];
  const problems = [];
  if (r.sysid !== id.systemIdentifier) problems.push(`system identifier ${r.sysid} ≠ ${id.systemIdentifier}`);
  if (r.datadir !== id.dataDir) problems.push(`data directory ${r.datadir} ≠ ${id.dataDir}`);
  if (!/^127\.0\.0\.1(\/32)?$/.test(r.addr || '')) problems.push(`server address ${r.addr} is not 127.0.0.1`);
  if (Number(r.port) !== id.port) problems.push(`server port ${r.port} ≠ ${id.port}`);
  if (r.usr !== ADMIN_ROLE || !r.su) problems.push(`connected as ${r.usr} (superuser=${r.su}), expected ${ADMIN_ROLE}`);
  if (problems.length) throw new SafetyError(`administrative connection is not the secfix instance: ${problems.join('; ')}`);
  return r;
}

const ident = (n) => { if (!/^[a-z_][a-z0-9_]{0,62}$/.test(n)) throw new SafetyError(`unsafe identifier ${n}`); return `"${n}"`; };

// A role may be created, or changed only if it carries the fixture marker.
export async function ensureFixtureRole(client, password, { role = FIXTURE_ROLE } = {}) {
  const row = (await client.query(`SELECT r.rolsuper, shobj_description(r.oid, 'pg_authid') AS marker FROM pg_roles r WHERE rolname = $1`, [role])).rows[0];
  if (row && row.marker !== ROLE_MARKER) throw new SafetyError(`role ${role} already exists and is not marked as fixture-owned; refusing to modify it`);
  if (row && row.rolsuper) throw new SafetyError(`role ${role} is a superuser; refusing to use it`);
  const pw = password.replace(/'/g, "''");
  if (!row) await client.query(`CREATE ROLE ${ident(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${pw}'`);
  else await client.query(`ALTER ROLE ${ident(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${pw}'`);
  await client.query(`COMMENT ON ROLE ${ident(role)} IS '${ROLE_MARKER}'`);
  return { created: !row };
}

function checkName(name, approved) {
  if (!NAME_RE.test(name)) throw new SafetyError(`database name ${name} does not match ${NAME_RE}`);
  if (!approved.includes(name)) throw new SafetyError(`database ${name} is not in the approved list (${approved.join(', ')})`);
}

// Creates a NEW database. Never drops: an existing database of the same name is refused.
export async function createFixtureDatabase(client, name, { approved, owner = FIXTURE_ROLE }) {
  checkName(name, approved);
  const exists = (await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount > 0;
  if (exists) throw new SafetyError(`database ${name} already exists; the fixture never drops or reuses an existing database`);
  await client.query(`CREATE DATABASE ${ident(name)} OWNER ${ident(owner)} TEMPLATE template0 ENCODING 'UTF8'`);
  await client.query(`COMMENT ON DATABASE ${ident(name)} IS '${DB_MARKER}'`);
}

// Drop only a database that carries BOTH fixture marks: the database comment
// and the marker table with this instance's token.
export async function dropMarkedDatabase(client, adminPassword, name, { approved }) {
  checkName(name, approved);
  const row = (await client.query(`SELECT shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname = $1`, [name])).rows[0];
  if (!row) throw new SafetyError(`database ${name} does not exist`);
  if (row.marker !== DB_MARKER) throw new SafetyError(`database ${name} is not marked as fixture-owned; refusing to drop it`);
  const id = readIdentity();
  const c2 = await adminConnect(adminPassword, { database: name });
  try {
    const present = (await c2.query(`SELECT to_regclass('public.${MARKER_TABLE}') IS NOT NULL AS p`)).rows[0].p;
    if (!present) throw new SafetyError(`database ${name} has no marker table; refusing to drop it`);
    const t = (await c2.query(`SELECT token, instance_token FROM "${MARKER_TABLE}" LIMIT 1`)).rows[0];
    if (t?.token !== MARKER_TOKEN || t?.instance_token !== id.token) throw new SafetyError(`database ${name} marker does not belong to this instance; refusing to drop it`);
  } finally { await c2.end(); }
  await client.query(`DROP DATABASE ${ident(name)} WITH (FORCE)`);
}

// Write the marker table (fixture token + this instance's token) into a database.
export async function writeMarkerTable(client, purpose) {
  const id = readIdentity();
  await client.query(`CREATE TABLE IF NOT EXISTS "${MARKER_TABLE}" (token text NOT NULL, instance_token text NOT NULL, purpose text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  await client.query(`DELETE FROM "${MARKER_TABLE}"`);
  await client.query(`INSERT INTO "${MARKER_TABLE}" (token, instance_token, purpose) VALUES ($1, $2, $3)`, [MARKER_TOKEN, id.token, purpose]);
}

// Proof that a file system path is the instance's own (for diagnostics).
export function instanceSummary() {
  const id = readIdentity();
  if (!id) return null;
  return { systemIdentifier: id.systemIdentifier, port: id.port, host: id.host, dataDirInsideWork: inside(id.dataDir, realpathSync(WORK_DIR)), createdAt: id.createdAt, binDir: id.binDir, statOk: existsSync(PG_DATA) && statSync(PG_DATA).isDirectory() };
}
