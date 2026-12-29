// Shared paths, generated-credential handling and deterministic identifiers
// for the Phase 1.0 security fixture. Nothing here talks to a database.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const SECURITY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BACKEND_DIR = resolve(SECURITY_DIR, '..', '..');
export const WORK_DIR = join(SECURITY_DIR, '.work');            // git-ignored
export const EVIDENCE_DIR = join(WORK_DIR, 'evidence');          // raw (sanitized) logs
export const SERVER_CWD = join(WORK_DIR, 'server');              // server cwd: uploads/ live here
export const ENV_FILE = join(WORK_DIR, 'secfix.env');            // generated test-only credentials
export const IDS_FILE = join(WORK_DIR, 'fixture-ids.json');      // seeded ids (no secrets)

// The compiled application the tests exercise. Normally the authoritative
// build (backend/dist). The negative-control runner (Phase 7A, E5) points
// SECFIX_DIST_DIR at a DISPOSABLE mutated copy, so that tests which load
// compiled services in-process (not only over HTTP) run the mutation too.
// Only a copy under the runner's own work root is accepted.
export const NC_ROOT = join(WORK_DIR, 'nc');
export function resolveDistDir(env = process.env) {
  const v = env.SECFIX_DIST_DIR;
  if (!v) return join(BACKEND_DIR, 'dist');
  const d = resolve(v);
  if (!d.startsWith(NC_ROOT + '/') || !/\/dist$/.test(d)) throw new Error(`SECFIX_DIST_DIR must be a disposable copy <work>/nc/<control>/dist (got ${d})`);
  if (!existsSync(join(d, 'src', 'main.js'))) throw new Error(`SECFIX_DIST_DIR has no src/main.js: ${d}`);
  return d;
}
export const DIST_DIR = resolveDistDir();

// Resolve the backend's own dependencies (pg, bcrypt, @prisma/client, …)
// so the fixture never installs or pins anything of its own.
export const backendRequire = createRequire(join(BACKEND_DIR, 'package.json'));

export function ensureDirs() {
  for (const d of [WORK_DIR, EVIDENCE_DIR, SERVER_CWD]) mkdirSync(d, { recursive: true });
}

// Deterministic UUID (v4 layout) derived from a label, so every fixture run
// produces the same ids and test expectations can name records by label.
export function detId(label) {
  const h = createHash('sha256').update(`secfix:${label}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function secret(bytes = 24) {
  // URL-safe and free of characters that need quoting in a connection URL.
  return randomBytes(bytes).toString('base64url');
}

// Generated once per fixture build. Never committed (.work/ is git-ignored),
// never printed: evidence files are passed through sanitize().
export function generateCredentials() {
  return {
    SECFIX_PG_ADMIN_PASSWORD: secret(),   // superuser of the dedicated fixture instance
    SECFIX_DB_PASSWORD: secret(),
    SECFIX_JWT_SECRET: secret(48),
    SECFIX_JWT_REFRESH_SECRET: secret(48),
    SECFIX_JWT_REFRESH_DIGEST_SECRET: secret(48), // test-only, independent (SEC-23/SEC-27)
    SECFIX_FINANCE_PREVIEW_SECRET: secret(48), // test-only, independent (Phase 7A, REV-075)
    SECFIX_ADMIN_EMAIL: 'platform.admin@secfix.test',
    SECFIX_ADMIN_PASSWORD: `Pa1!${secret(18)}`,
    SECFIX_USER_PASSWORD: `Us1!${secret(18)}`,
  };
}

export function writeEnvFile(vars) {
  ensureDirs();
  const body = Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(ENV_FILE, body, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
}

export function readEnvFile() {
  if (!existsSync(ENV_FILE)) {
    throw new Error(`${ENV_FILE} not found — build the fixture first: node test/security/fixture/build.mjs`);
  }
  const out = {};
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function dbUrl(creds, dbName) {
  return `postgresql://tw_secfix:${creds.SECFIX_DB_PASSWORD}@127.0.0.1:${process.env.SECFIX_PG_PORT || '54329'}/${dbName}?sslmode=disable`;
}

// Remove every generated secret from text before it is written as evidence.
export function sanitize(text, creds) {
  let out = String(text);
  for (const [k, v] of Object.entries(creds || {})) {
    if (!v || k === 'SECFIX_ADMIN_EMAIL') continue;
    out = out.split(v).join(`<${k}>`);
  }
  // Defensive: any remaining postgres URL password and JWT-looking strings.
  out = out.replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+@/g, '$1<redacted>@');
  out = out.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '<jwt>');
  out = out.replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '<bcrypt-hash>');
  return out;
}
