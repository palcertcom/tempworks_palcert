// Harness self-test: the fail-closed database guard refuses anything that is
// not the local fixture. Pure checks (no connection is opened for refusals).
import { secTest, assert } from '../lib/harness.mjs';
import { assertSafeDatabaseUrl, assertCleanShellEnvironment, SafetyError } from '../lib/safety.mjs';
import { startServer } from '../lib/server.mjs';

const refused = (fn) => { try { fn(); return false; } catch (e) { return e instanceof SafetyError; } };

secTest('GUARD-URL-01', { area: 'harness', sec: [], title: 'guard refuses non-loopback hosts, unapproved databases and other roles' }, async () => {
  const bad = [
    'postgresql://tw_secfix:x@db.example.com:5432/tw_secfix_main',          // remote host
    'postgresql://tw_secfix:x@10.0.0.5:5432/tw_secfix_main',                // private, not loopback
    'postgresql://tw_secfix:x@127.0.0.1:5432/tempworks',                    // not an approved fixture DB
    'postgresql://tw_secfix:x@127.0.0.1:5432/tw_secfix_main_copy',          // near-miss name
    'postgresql://postgres:x@127.0.0.1:5432/tw_secfix_main',                // superuser / other role
    'postgresql://tw_secfix:x@127.0.0.1:5432/tw_secfix_main?host=db.example.com', // host override
    'mysql://tw_secfix:x@127.0.0.1:3306/tw_secfix_main',                    // other protocol
    '',
  ];
  for (const u of bad) assert.ok(refused(() => assertSafeDatabaseUrl(u)), `guard accepted ${u || '(empty)'}`);
  assert.ok(!refused(() => assertSafeDatabaseUrl('postgresql://tw_secfix:x@127.0.0.1:5432/tw_secfix_main?sslmode=disable', { expect: 'main' })));
  assert.ok(refused(() => assertSafeDatabaseUrl('postgresql://tw_secfix:x@127.0.0.1:5432/tw_secfix_dbpush', { expect: 'main' })), 'diagnostic db accepted where main expected');
});

secTest('GUARD-ENV-01', { area: 'harness', sec: [], title: 'guard refuses shells carrying real-environment variables' }, async () => {
  assert.ok(refused(() => assertCleanShellEnvironment({ DATABASE_URL: 'postgresql://app:x@prod.example.com:25060/tempworks' })));
  assert.ok(refused(() => assertCleanShellEnvironment({ RESEND_API_KEY: 'x' })));
  assert.ok(refused(() => assertCleanShellEnvironment({ DO_SPACES_SECRET_KEY: 'x' })));
  assert.ok(!refused(() => assertCleanShellEnvironment({})));
});

secTest('GUARD-PILOT-01', { area: 'harness', sec: ['SEC-03'], title: 'the production-mode server refuses to start with a tenant-pilot flag' }, async () => {
  let err;
  try { await startServer({ port: 39126, extra: { TENANT_PRISMA_PILOT_ENABLED: 'true' }, logName: 'server-pilot-refused.log' }); } catch (e) { err = e; }
  assert.ok(err && /must not be set/.test(err.message), 'server launcher accepted a pilot flag');
});
