// Phase 7B operator toolkit — core: target file, credential handling, the
// read-only guarded client, evidence locations and pseudonymization.
//
// Rules this module enforces (README §2):
//   * no connection string anywhere: the target is host / port / database /
//     user fields in an operator-local JSON file; the password comes only
//     from PHASE7B_PGPASSWORD (set for one process by the launcher from a
//     hidden prompt, removed from this process's environment on read) or the
//     operator's own pgpass file. PGPASSWORD / DATABASE_URL are ignored;
//   * every session starts read-only (default_transaction_read_only=on) with
//     bounded statement / lock / idle timeouts, and every statement passes
//     through assertReadOnlySql (SELECT / WITH / SHOW and read-only
//     transaction control only; no locking clause, no side-effect function);
//   * evidence is written outside the repository only.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOLKIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BACKEND = resolve(TOOLKIT_DIR, '..', '..', '..');
export const REPO_ROOT = resolve(BACKEND, '..');
export const require = createRequire(join(BACKEND, 'package.json'));

export const TOOLKIT_NAME = 'tempworks-phase7b-readonly';
export const TOOLKIT_VERSION = 1;
/** The original-import baseline revision (the code production is expected to run before the release). */
export const BASELINE_REVISION = '63527e88f8b4b93c02cddeb78912b69be2028526';
/** The reviewed engineering HEAD whose semantics the release projections use (doc 94 §5). */
export const RELEASE_REVISION = '5864a0ae3f9c8005432dfaace266229c383e54dd';
export const MAX_STATEMENT_TIMEOUT_MS = 30000;

export class Refusal extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

// ── Toolkit revision (no git process: read .git directly) ────────────────────
export function toolkitRevision() {
  try {
    const gitDir = join(REPO_ROOT, '.git');
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = head.replace(/^ref:\s*/, '');
    const loose = join(gitDir, ref);
    if (existsSync(loose)) return readFileSync(loose, 'utf8').trim();
    const packed = readFileSync(join(gitDir, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
    return packed ? packed.split(' ')[0] : 'unknown';
  } catch { return 'unknown'; }
}

// ── Target file ──────────────────────────────────────────────────────────────
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const FORBIDDEN_TARGET_KEYS = ['password', 'pass', 'passwd', 'url', 'uri', 'connectionstring', 'connection_string', 'databaseurl', 'database_url', 'secret', 'token'];

/** Load and validate the operator's target description (never a credential). */
export function loadTarget(path) {
  if (!path) throw new Refusal('TARGET_FILE_REQUIRED', { hint: 'pass --target=<file> (see target.example.json)' });
  let t;
  try { t = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Refusal('TARGET_FILE_UNREADABLE', { reason: e.code ?? 'invalid JSON' }); }
  const walk = (o, p = '') => {
    for (const [k, v] of Object.entries(o ?? {})) {
      if (FORBIDDEN_TARGET_KEYS.includes(k.toLowerCase().replace(/[^a-z_]/g, ''))) throw new Refusal('TARGET_FILE_CONTAINS_CREDENTIAL_FIELD', { field: `${p}${k}` });
      if (typeof v === 'string' && /postgres(ql)?:\/\//i.test(v)) throw new Refusal('TARGET_FILE_CONTAINS_CONNECTION_STRING', { field: `${p}${k}` });
      if (v && typeof v === 'object') walk(v, `${p}${k}.`);
    }
  };
  walk(t);
  if (t.kind !== 'tempworks-phase7b-target' || t.version !== 1) throw new Refusal('TARGET_FILE_KIND', { expected: 'tempworks-phase7b-target v1' });
  for (const f of ['environment', 'host', 'port', 'database', 'user', 'sslmode']) if (t[f] === undefined || t[f] === '') throw new Refusal('TARGET_FIELD_MISSING', { field: f });
  if (!['production', 'synthetic'].includes(t.environment)) throw new Refusal('TARGET_ENVIRONMENT', { allowed: ['production', 'synthetic'] });
  if (!['verify-full', 'require', 'disable'].includes(t.sslmode)) throw new Refusal('TARGET_SSLMODE', { allowed: ['verify-full', 'require', 'disable'] });
  const loopback = LOOPBACK.has(String(t.host));
  if (t.sslmode === 'disable' && !(loopback && t.environment === 'synthetic')) throw new Refusal('TLS_REQUIRED', { note: 'sslmode=disable is accepted only for a loopback synthetic database' });
  if (t.environment === 'production' && loopback) throw new Refusal('PRODUCTION_TARGET_ON_LOOPBACK', { note: 'a production target must be the provider host, not a tunnel or local copy' });
  if (t.environment === 'synthetic' && !loopback) throw new Refusal('SYNTHETIC_TARGET_NOT_LOOPBACK');
  const timeout = t.statementTimeoutMs ?? MAX_STATEMENT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > MAX_STATEMENT_TIMEOUT_MS) throw new Refusal('TARGET_TIMEOUT_OUT_OF_RANGE', { min: 100, max: MAX_STATEMENT_TIMEOUT_MS });
  const expected = t.expected ?? {};
  for (const f of ['database', 'user']) if (!expected[f]) throw new Refusal('TARGET_EXPECTED_FIELD_MISSING', { field: `expected.${f}` });
  return { ...t, statementTimeoutMs: timeout, expected, loopback, applicationRoles: Array.isArray(t.applicationRoles) ? t.applicationRoles : [], acknowledge: t.acknowledge ?? {} };
}

/** The password: PHASE7B_PGPASSWORD (consumed and removed), else the operator's pgpass file, else none. */
function takePassword(target) {
  const v = process.env.PHASE7B_PGPASSWORD;
  delete process.env.PHASE7B_PGPASSWORD;
  if (v) return { source: 'PHASE7B_PGPASSWORD (hidden prompt)', value: v };
  try {
    const pgpass = require('pgpass');
    return { source: 'pgpass', value: () => new Promise((res) => pgpass({ host: target.host, port: String(target.port), database: target.database, user: target.user }, (pw) => res(pw ?? ''))) };
  } catch { return { source: 'none', value: undefined }; }
}

/** Credential-free description of where the password came from (for evidence). */
export function connectionWarnings() {
  const w = [];
  for (const k of ['PGPASSWORD', 'DATABASE_URL', 'PGSERVICE']) if (process.env[k]) w.push({ code: 'ENV_IGNORED', variable: k });
  return w;
}

/** Open one read-only session to the target. Returns { client, secrets, passwordSource, tls }. */
export async function openSession(target) {
  const { Client } = require('pg');
  const pw = takePassword(target);
  const ms = target.statementTimeoutMs;
  let ssl = false; let tls = 'disabled';
  if (target.sslmode !== 'disable') {
    const ca = target.sslRootCert ? readFileSync(target.sslRootCert, 'utf8') : undefined;
    if (target.sslmode === 'verify-full') {
      if (!ca && target.environment === 'production') throw new Refusal('CA_CERTIFICATE_REQUIRED', { note: 'sslmode verify-full needs sslRootCert (the provider CA certificate file)' });
      ssl = { rejectUnauthorized: true, ca, servername: target.host }; tls = 'verify-full';
    } else { ssl = ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false }; tls = ca ? 'require+ca' : 'require (server certificate NOT verified)'; }
  }
  const client = new Client({
    host: target.host, port: Number(target.port), database: target.database, user: target.user,
    password: pw.value, ssl, application_name: 'tempworks-phase7b-readonly',
    connectionTimeoutMillis: 15000,
    options: `-c default_transaction_read_only=on -c statement_timeout=${ms} -c lock_timeout=2000 -c idle_in_transaction_session_timeout=60000`,
  });
  const secrets = typeof pw.value === 'string' && pw.value ? [pw.value] : [];
  try { await client.connect(); } catch (e) { throw new Refusal('CONNECTION_FAILED', { sqlstate: e.code ?? null, reason: scrub(e.message, secrets) }); }
  client.on('error', () => {});
  return { client: guard(client, secrets), raw: client, secrets, passwordSource: pw.source, tls };
}

/** Remove every secret (and anything that looks like a connection string) from a message. */
export function scrub(msg, secrets = []) {
  let s = String(msg ?? '');
  for (const x of secrets) if (x) s = s.split(x).join('[REDACTED]');
  return s.replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED-URL]').slice(0, 300);
}

// ── Read-only statement guard ────────────────────────────────────────────────
const TX_CONTROL = [
  /^BEGIN( TRANSACTION)?( ISOLATION LEVEL (REPEATABLE READ|SERIALIZABLE|READ COMMITTED))? READ ONLY$/i,
  /^BEGIN( TRANSACTION)? ISOLATION LEVEL (REPEATABLE READ|SERIALIZABLE|READ COMMITTED) READ ONLY$/i,
  /^(COMMIT|ROLLBACK)$/i,
  /^SET LOCAL (statement_timeout|lock_timeout) = '\d+(ms|s)?'$/i,
];
const FORBIDDEN_WORDS = /\b(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|copy|vacuum|analy[sz]e|cluster|reindex|lock|listen|notify|unlisten|call|do|refresh|comment|discard|prepare|execute|deallocate|checkpoint|import|load|reset|security\s+label|set\s+role|set\s+session)\b/i;
const FORBIDDEN_CALLS = /\b(pg_advisory\w*|nextval|setval|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|lo_\w+|dblink\w*|pg_sleep\w*|set_config|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|pg_switch_wal|pg_create\w*|pg_drop\w*|pg_promote|pg_logical\w*|txid_current|pg_current_xact_id|pg_notify)\s*\(/i;
const LOCKING_CLAUSE = /\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b/i;

/** Throws unless `sql` is a SELECT / WITH / SHOW statement or read-only transaction control. */
export function assertReadOnlySql(sql) {
  const text = String(sql).trim().replace(/;\s*$/, '');
  if (TX_CONTROL.some((r) => r.test(text))) return;
  // Judge the statement without its string literals, quoted identifiers and comments.
  const bare = text.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
  if (bare.includes(';')) throw new Refusal('SQL_MULTIPLE_STATEMENTS');
  if (!/^\s*(select|with|show)\b/i.test(bare)) throw new Refusal('SQL_NOT_READ_ONLY', { start: bare.slice(0, 20) });
  if (LOCKING_CLAUSE.test(bare)) throw new Refusal('SQL_ROW_LOCKING');
  const w = bare.match(FORBIDDEN_WORDS); if (w) throw new Refusal('SQL_FORBIDDEN_KEYWORD', { keyword: w[1].toLowerCase() });
  const f = bare.match(FORBIDDEN_CALLS); if (f) throw new Refusal('SQL_FORBIDDEN_FUNCTION', { fn: f[1].toLowerCase() });
}

/** A client whose query() refuses anything but read-only SQL, and scrubs secrets from errors. */
export function guard(client, secrets = []) {
  return {
    async query(sql, params) {
      const text = typeof sql === 'string' ? sql : sql?.text;
      assertReadOnlySql(text);
      try { return await client.query(sql, params); } catch (e) { e.message = scrub(e.message, secrets); throw e; }
    },
    end: () => client.end(),
  };
}

/**
 * Run `fn` in one READ ONLY transaction with a bounded statement timeout and
 * lock timeout; always rolled back. Verifies transaction_read_only = on first.
 */
export async function roTx(c, fn, { timeoutMs = MAX_STATEMENT_TIMEOUT_MS } = {}) {
  const ms = Math.min(Math.max(100, timeoutMs), MAX_STATEMENT_TIMEOUT_MS);
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await c.query(`SET LOCAL statement_timeout = '${ms}'`);
    await c.query(`SET LOCAL lock_timeout = '2000'`);
    const ro = (await c.query(`SELECT current_setting('transaction_read_only') AS ro`)).rows[0].ro;
    if (ro !== 'on') throw new Refusal('TRANSACTION_NOT_READ_ONLY');
    return await fn();
  } finally {
    await c.query('ROLLBACK').catch(() => {});
  }
}

/** Classify a query failure for the evidence (no message text that could carry data). */
export function failureOf(e) {
  if (e instanceof Refusal) return { status: 'REFUSED', code: e.code, detail: e.detail };
  const code = e?.code ?? null;
  if (code === '57014') return { status: 'TIMEOUT', sqlstate: code, cause: 'statement_timeout' };
  if (code === '55P03') return { status: 'TIMEOUT', sqlstate: code, cause: 'lock_timeout' };
  if (code === '42501') return { status: 'PERMISSION_DENIED', sqlstate: code };
  if (code === '42P01' || code === '42703' || code === '42883' || code === '42704') return { status: 'ABSENT_OBJECT', sqlstate: code };
  if (code === '25006') return { status: 'REFUSED_BY_SERVER_READ_ONLY', sqlstate: code };
  return { status: 'ERROR', sqlstate: code, reason: String(e?.message ?? e).slice(0, 160) };
}

// ── Evidence locations ───────────────────────────────────────────────────────
/** Refuse an output directory inside the repository working tree. */
export function evidenceDir(dir) {
  if (!dir) throw new Refusal('OUTPUT_DIR_REQUIRED', { hint: 'pass --out=<directory outside the repository>' });
  const abs = resolve(dir);
  const repo = realpathSync(REPO_ROOT);
  const inside = (p) => p === repo || p.startsWith(repo + sep);
  // Check BEFORE creating anything: real path of the nearest existing ancestor + the rest.
  let anc = abs; const rest = [];
  while (!existsSync(anc)) { rest.unshift(basename(anc)); anc = dirname(anc); }
  if (inside(join(realpathSync(anc), ...rest)) || inside(abs)) throw new Refusal('OUTPUT_INSIDE_REPOSITORY', { note: 'raw evidence must stay outside the repository; choose an operator-controlled folder' });
  mkdirSync(abs, { recursive: true, mode: 0o700 });
  const real = realpathSync(abs);
  if (inside(real)) throw new Refusal('OUTPUT_INSIDE_REPOSITORY', { note: 'raw evidence must stay outside the repository; choose an operator-controlled folder' });
  return real;
}

export function writeJson(file, obj) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* Windows */ }
}
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// ── Pseudonymization (per-assessment random key, kept in the raw area only) ─
export function pseudonymizer(outDir) {
  const keyFile = join(outDir, 'raw', 'pseudonym.key');
  let key;
  if (existsSync(keyFile)) key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
  else { key = randomBytes(32); mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 }); writeFileSync(keyFile, key.toString('hex') + '\n', { mode: 0o600 }); }
  const map = {};
  const p = (kind, value) => {
    if (value === null || value === undefined || value === '') return value ?? null;
    const id = `${kind}-${createHmac('sha256', key).update(`${kind}\u001f${value}`).digest('hex').slice(0, 10)}`;
    map[id] = String(value);
    return id;
  };
  p.flush = () => {
    const f = join(outDir, 'raw', 'pseudonym-map.json');
    const prev = existsSync(f) ? readJson(f) : {};
    writeJson(f, { note: 'OPERATOR-ONLY. Maps the pseudonyms of the sanitized bundle back to real identifiers. Never share.', map: { ...(prev.map ?? {}), ...map } });
  };
  return p;
}

export function parseArgs(argv) {
  const o = { _: [] };
  for (const a of argv) {
    const m = a.match(/^--([a-z0-9-]+)(?:=(.*))?$/i);
    if (m) o[m[1]] = m[2] === undefined ? true : m[2]; else o._.push(a);
  }
  return o;
}
