// SEC-23: JWT secrets. Starts a SECOND instance of the real server, on the
// same fixture database, with JWT_SECRET / JWT_REFRESH_SECRET absent, the way a
// misconfigured production deployment would run.
import { after, before } from 'node:test';
import { secTest, assert, need } from '../lib/harness.mjs';
import { startServer } from '../lib/server.mjs';
import { backendRequire } from '../lib/paths.mjs';
import { ids } from '../lib/http.mjs';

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
  assert.ok(!srv, 'a production server without JWT_SECRET/JWT_REFRESH_SECRET must not start');
});

secTest('AUTH-JWT-DEFAULT-FORGE-01', { area: 'auth', sec: ['SEC-23'], title: 'a token signed with the public default secret is not accepted' }, async () => {
  if (!srv) return; // refused to start: secure
  // The default value is public (it is in the source code), so anyone could sign this.
  const forged = jwt.sign({ sub: ids.U_PLATFORM, email: 'platform.admin@secfix.test', role: 'System Admin' }, 'default-secret-change-in-prod', { expiresIn: '5m' });
  const r = await fetch(`${srv.base}/api/v1/auth/me`, { headers: { authorization: `Bearer ${forged}` } });
  need(r.status !== 429, 'throttled');
  assert.ok([401, 403].includes(r.status), `forged token must be rejected, got HTTP ${r.status}`);
});
