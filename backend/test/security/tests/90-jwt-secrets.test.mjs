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
