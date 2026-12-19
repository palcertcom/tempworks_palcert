// Doc 100 X-12 correction — environment for the PostgreSQL client programs
// (pg_dump, pg_restore, psql) that the release self-tests start as
// subprocesses, on Linux and on Windows.
//
// Password resolution, in this order:
//   1. the password in the connection URL (if the URL has one);
//   2. PGPASSWORD from the caller's environment (the documented Windows
//      procedure, doc 99 §8.2: a passwordless URL plus PGPASSWORD);
//   3. otherwise none: libpq may still use PGPASSFILE or the default pgpass
//      file (HOME on Linux, APPDATA on Windows), which are passed through.
// The password is only ever placed in the child's environment: never in an
// argument, never in output. Every client call must also pass
// --no-password (-w for psql), so a missing password fails at once instead of
// waiting for a prompt; `noPrompt` holds that flag per program.
// `redact` removes the password (raw and percent-encoded) from any text
// before it reaches the console, an evidence file or a log.

const PASS_THROUGH = [
  'PATH', 'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'HOME', 'LANG', 'LC_ALL',
  // Windows: the socket and crypto libraries libpq loads need these, and the
  // default pgpass file lives under APPDATA.
  'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'ComSpec', 'PATHEXT',
  'PGPASSFILE',
];

/**
 * @param {string} connectionUrl postgresql:// URL of the server (user, host, port; the password is optional)
 * @param {Record<string, string|undefined>} [base] the caller's environment (default: process.env)
 * @returns {{ env: Record<string,string>, passwordSource: 'url'|'environment'|'none', redact: (s: unknown) => string }}
 */
export function pgClientEnv(connectionUrl, base = process.env) {
  const u = new URL(connectionUrl);
  const env = {};
  for (const k of PASS_THROUGH) if (typeof base[k] === 'string' && base[k] !== '') env[k] = base[k];
  if (!env.PATH && typeof base.Path === 'string') env.PATH = base.Path; // Windows spelling when `base` is a plain object
  if (!env.PATH) env.PATH = '/usr/bin:/bin';
  if (!env.LANG) env.LANG = 'C.UTF-8';
  env.PGHOST = u.hostname.replace(/^\[|\]$/g, '');
  env.PGPORT = u.port || '5432';
  env.PGUSER = decodeURIComponent(u.username || 'postgres');
  env.PGSSLMODE = u.searchParams.get('sslmode') || 'disable';
  env.PGCONNECT_TIMEOUT = '15';
  let password = null; let passwordSource = 'none';
  if (u.password) { password = decodeURIComponent(u.password); passwordSource = 'url'; }
  else if (typeof base.PGPASSWORD === 'string' && base.PGPASSWORD !== '') { password = base.PGPASSWORD; passwordSource = 'environment'; }
  if (password !== null) env.PGPASSWORD = password;
  const secrets = password ? [...new Set([password, encodeURIComponent(password), u.password].filter((s) => s && s.length >= 1))] : [];
  const redact = (s) => { let t = String(s ?? ''); for (const x of secrets) t = t.split(x).join('***'); return t; };
  return { env, passwordSource, redact };
}

/** The flag that makes each client program fail instead of prompting for a password. */
export const noPrompt = { pg_dump: '--no-password', pg_restore: '--no-password', psql: '--no-password' };
