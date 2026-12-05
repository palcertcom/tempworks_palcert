// SEC-23: JWT secrets. Starts a SECOND instance of the real server, on the
// same fixture database, with JWT_SECRET / JWT_REFRESH_SECRET absent, the way a
// misconfigured production deployment would run.
import { after, before } from 'node:test';
import { secTest, violation } from '../lib/harness.mjs';
import { startServer } from '../lib/server.mjs';
import { backendRequire } from '../lib/paths.mjs';
import { ids, trace } from '../lib/http.mjs';

const jwt = backendRequire('jsonwebtoken');
const PORT = Number(process.env.SECFIX_PORT_NOSECRET || 39125);
let srv; let startError;

before(async () => {
  try {
    srv = await startServer({ port: PORT, logName: 'server-no-jwt-secret.log', extra: { JWT_SECRET: undefined, JWT_REFRESH_SECRET: undefined } });
  } catch (e) { startError = e; }
});
after(async () => { if (srv) await srv.stop(); });

secTest('AUTH-JWT-BOOT-01', { area: 'auth', sec: ['SEC-23'], title: 'the server refuses to start in production without JWT secrets' }, async (ctx) => {
  if (startError) ctx.note(`start error: ${startError.message}`);
  violation('PRODUCTION_REQUIRES_JWT_SECRETS', !srv, 'a production server without JWT_SECRET/JWT_REFRESH_SECRET started', { started: !!srv });
});

secTest('AUTH-JWT-DEFAULT-FORGE-01', { area: 'auth', sec: ['SEC-23'], title: 'a token signed with the public default secret is not accepted' }, async () => {
  if (!srv) return; // refused to start: secure
  // The default value is public (it is in the source code), so anyone could sign this.
  const forged = jwt.sign({ sub: ids.U_PLATFORM, email: 'platform.admin@secfix.test', role: 'System Admin' }, 'default-secret-change-in-prod', { expiresIn: '5m' });
  const r = await fetch(`${srv.base}/api/v1/auth/me`, { headers: { authorization: `Bearer ${forged}` } });
  trace.push({ method: 'GET', path: '/auth/me (no-secret server)', status: r.status, text: `GET /auth/me (no-secret server) → ${r.status}` });
  violation('DEFAULT_SECRET_REJECTED', [401, 403].includes(r.status), `token signed with the public default secret accepted (HTTP ${r.status})`, { status: r.status });
});

// ── Phase 1.1-A (SEC-23): startup configuration rules ─────────────────────
// Each case starts the real server with one configuration defect and
// requires (a) that it does not start, (b) that the refusal is the auth
// configuration check (not some unrelated crash) naming the variable, and
// (c) that the secret value is never printed.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { readEnvFile, WORK_DIR, BACKEND_DIR } from '../lib/paths.mjs';
import { assert } from '../lib/harness.mjs';

const creds = readEnvFile();
const strong = () => randomBytes(48).toString('base64url');
let port = PORT + 1;
async function attempt(name, extra) {
  const logName = `server-cfg-${name}.log`;
  let s = null; let err = null;
  try { s = await startServer({ port: port++, logName, extra }); } catch (e) { err = e; }
  if (s) await s.stop();
  const f = join(WORK_DIR, logName);
  const log = existsSync(f) ? readFileSync(f, 'utf8') : '';
  return { started: !!s, err, log };
}
function refused(res, variable, secretValues = []) {
  violation('INVALID_AUTH_CONFIG_REFUSED', !res.started, `server started with an invalid ${variable}`, { started: res.started });
  assert.match(res.log, /Invalid authentication configuration/, 'refusal comes from the auth configuration check');
  assert.ok(res.log.includes(variable), `the refusal names ${variable}`);
  for (const v of secretValues) violation('SECRET_VALUE_NOT_LOGGED', !res.log.includes(v), 'a secret value appears in the startup log', {});
}

secTest('AUTH-CFG-MISSING-DIGEST-01', { area: 'auth', sec: ['SEC-23'], title: 'missing JWT_REFRESH_DIGEST_SECRET prevents startup' }, async () => {
  refused(await attempt('missing-digest', { JWT_REFRESH_DIGEST_SECRET: undefined }), 'JWT_REFRESH_DIGEST_SECRET');
});

secTest('AUTH-CFG-WEAK-01', { area: 'auth', sec: ['SEC-23'], title: 'a weak (short / repeated-pattern) secret prevents startup and is not printed' }, async () => {
  const short = 'Sh0rt-but-not-printed';
  refused(await attempt('weak-short', { JWT_SECRET: short }), 'JWT_SECRET', [short]);
  const pattern = 'abababababababababababababababababababab';
  refused(await attempt('weak-pattern', { JWT_REFRESH_SECRET: pattern }), 'JWT_REFRESH_SECRET', [pattern]);
});

secTest('AUTH-CFG-DUPLICATE-01', { area: 'auth', sec: ['SEC-23'], title: 'reusing one secret for two purposes prevents startup' }, async () => {
  refused(await attempt('dup-access-refresh', { JWT_REFRESH_SECRET: creds.SECFIX_JWT_SECRET }), 'JWT_REFRESH_SECRET', [creds.SECFIX_JWT_SECRET]);
  refused(await attempt('dup-refresh-digest', { JWT_REFRESH_DIGEST_SECRET: creds.SECFIX_JWT_REFRESH_SECRET }), 'JWT_REFRESH_DIGEST_SECRET', [creds.SECFIX_JWT_REFRESH_SECRET]);
});

secTest('AUTH-CFG-DEFAULT-01', { area: 'auth', sec: ['SEC-23'], title: 'known public default/placeholder secrets prevent startup' }, async () => {
  refused(await attempt('default-access', { JWT_SECRET: 'default-secret-change-in-prod' }), 'JWT_SECRET');
  refused(await attempt('placeholder-refresh', { JWT_REFRESH_SECRET: 'your-super-secret-refresh-key-change-in-production' }), 'JWT_REFRESH_SECRET');
});

secTest('AUTH-CFG-NO-BYPASS-01', { area: 'auth', sec: ['SEC-23', 'SEC-27'], title: 'no switch re-enables insecure defaults or legacy refresh' }, async () => {
  refused(await attempt('bypass-flags', {
    JWT_SECRET: undefined, JWT_REFRESH_SECRET: undefined, JWT_REFRESH_DIGEST_SECRET: undefined,
    AUTH_ALLOW_INSECURE_DEFAULTS: 'true', AUTH_REFRESH_V2: 'false',
  }), 'JWT_SECRET');
  // Static check of the compiled server and the sources: no such switch exists.
  const { execFileSync } = await import('node:child_process');
  let hits = '';
  try {
    hits = execFileSync('grep', ['-rlE', 'AUTH_ALLOW_INSECURE|AUTH_REFRESH_V2|INSECURE_DEFAULT', join(BACKEND_DIR, 'src'), join(BACKEND_DIR, 'dist', 'src')], { encoding: 'utf8' });
  } catch (e) { if (e.status !== 1) throw e; }   // grep exit 1 = no match
  violation('NO_INSECURE_SWITCH', hits.trim() === '', `insecure switch referenced in: ${hits.trim()}`, {});
});

// Phase 7A (REV-075): the bulk financial preview signing secret is a fourth,
// independent, startup-validated secret.
secTest('AUTH-CFG-MISSING-PREVIEW-01', { area: 'finance', sec: ['REV-075'], title: 'missing FINANCE_PREVIEW_SECRET prevents startup' }, async () => {
  refused(await attempt('missing-preview', { FINANCE_PREVIEW_SECRET: undefined }), 'FINANCE_PREVIEW_SECRET');
});

secTest('AUTH-CFG-DUPLICATE-PREVIEW-01', { area: 'finance', sec: ['REV-075'], title: 'FINANCE_PREVIEW_SECRET reusing a token secret prevents startup and is not printed' }, async () => {
  refused(await attempt('dup-preview-access', { FINANCE_PREVIEW_SECRET: creds.SECFIX_JWT_SECRET }), 'FINANCE_PREVIEW_SECRET', [creds.SECFIX_JWT_SECRET]);
  refused(await attempt('weak-preview', { FINANCE_PREVIEW_SECRET: 'short-preview' }), 'FINANCE_PREVIEW_SECRET', ['short-preview']);
});

secTest('AUTH-CFG-VALID-01', { area: 'auth', sec: ['SEC-23', 'REV-075'], title: 'four valid independent secrets start the server' }, async () => {
  const res = await attempt('valid', { JWT_SECRET: strong(), JWT_REFRESH_SECRET: strong(), JWT_REFRESH_DIGEST_SECRET: strong(), FINANCE_PREVIEW_SECRET: strong() });
  assert.ok(res.started, `server with valid secrets did not start: ${res.err?.message ?? ''}`);
});
