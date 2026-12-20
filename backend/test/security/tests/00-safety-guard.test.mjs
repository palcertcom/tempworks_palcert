// Harness self-checks that run INSIDE the suite (against the live fixture
// processes). The exhaustive pure checks of the guard, the classifier and the
// runner live in test/security/selftest/ and run before the suite (REV-009/
// REV-010/REV-011); these confirm the same properties in the running suite.
import net from 'node:net';
import dns from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { secTest, assert } from '../lib/harness.mjs';
import { assertSafeDatabaseUrl, assertCleanShellEnvironment, assertSafeChildEnv, SafetyError, pgPort } from '../lib/safety.mjs';
import { EGRESS_LOG, startServer } from '../lib/server.mjs';

const refused = (fn) => { try { fn(); return false; } catch (e) { return e instanceof SafetyError; } };
const P = pgPort();

secTest('GUARD-URL-01', { area: 'harness', sec: [], title: 'guard refuses non-loopback hosts, other ports, unapproved databases and other roles' }, async () => {
  const bad = [
    `postgresql://tw_secfix:x@db.example.com:${P}/tw_secfix_main`,          // remote host
    `postgresql://tw_secfix:x@10.0.0.5:${P}/tw_secfix_main`,                // private, not loopback
    `postgresql://tw_secfix:x@localhost:${P}/tw_secfix_main`,               // name, not the literal address
    'postgresql://tw_secfix:x@127.0.0.1:5432/tw_secfix_main',               // shared/system cluster port
    `postgresql://tw_secfix:x@127.0.0.1:${P}/tempworks`,                    // not an approved fixture DB
    `postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main_copy`,          // near-miss name
    `postgresql://postgres:x@127.0.0.1:${P}/tw_secfix_main`,                // superuser / other role
    `postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main?host=db.example.com`, // host override
    `postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main?sslmode=require`,     // TLS to elsewhere
    `mysql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main`,                    // other protocol
    '',
  ];
  for (const u of bad) assert.ok(refused(() => assertSafeDatabaseUrl(u)), `guard accepted ${u || '(empty)'}`);
  assert.ok(!refused(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main?sslmode=disable`, { expect: 'main' })));
  assert.ok(refused(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_dbpush`, { expect: 'main' })), 'diagnostic db accepted where main expected');
});

secTest('GUARD-ENV-01', { area: 'harness', sec: [], title: 'guard refuses shells and child environments carrying real-environment, PG*, proxy or cloud variables' }, async () => {
  assert.ok(refused(() => assertCleanShellEnvironment({ DATABASE_URL: 'postgresql://app:x@prod.example.com:25060/tempworks' })));
  assert.ok(refused(() => assertCleanShellEnvironment({ RESEND_API_KEY: 'x' })));
  assert.ok(refused(() => assertCleanShellEnvironment({ DO_SPACES_SECRET_KEY: 'x' })));
  assert.ok(!refused(() => assertCleanShellEnvironment({})));
  for (const k of ['PGHOST', 'PGPORT', 'PGSERVICE', 'PGPASSFILE', 'HTTPS_PROXY', 'https_proxy', 'AWS_SECRET_ACCESS_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    assert.ok(refused(() => assertSafeChildEnv({ PATH: '/usr/bin', [k]: 'x' })), `child env accepted ${k}`);
  }
  assert.ok(!refused(() => assertSafeChildEnv({ PATH: '/usr/bin', PGPASSWORD: 'x' })), 'PGPASSWORD alone (explicit host/port given) is allowed for pg_dump');
});

secTest('GUARD-PILOT-01', { area: 'harness', sec: ['SEC-03'], title: 'the production-mode server refuses to start with a tenant-pilot flag' }, async () => {
  let err;
  try { await startServer({ port: 39126, extra: { TENANT_PRISMA_PILOT_ENABLED: 'true' }, logName: 'server-pilot-refused.log' }); } catch (e) { err = e; }
  assert.ok(err && /must not be set/.test(err.message), 'server launcher accepted a pilot flag');
});

secTest('GUARD-OVERRIDE-01', { area: 'harness', sec: [], title: 'an environment override cannot redirect the server to another database, origin or guard' }, async () => {
  for (const extra of [
    { DATABASE_URL: `postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_dbpush` },
    { DATABASE_URL: 'postgresql://tw_secfix:x@db.example.com:5432/tw_secfix_main' },
    { NODE_OPTIONS: '' },
    { FRONTEND_URL: 'https://app.example.com' },
    { UPLOAD_STORAGE_DRIVER: 'spaces' },
    { PGHOST: '10.0.0.5' },
  ]) {
    let err;
    try { const s = await startServer({ port: 39127, extra, logName: 'server-override-refused.log' }); await s.stop(); } catch (e) { err = e; }
    assert.ok(err instanceof SafetyError, `override ${Object.keys(extra)[0]} was accepted`);
  }
});

secTest('GUARD-EGRESS-01', { area: 'harness', sec: [], title: 'the test process itself cannot reach a non-loopback host or resolve a public name' }, async () => {
  const blocked = await new Promise((resolve) => {
    const s = net.connect({ host: '192.0.2.1', port: 443 }); // TEST-NET-1, never routable
    s.on('error', (e) => resolve(/secfix-egress-guard/.test(e.message)));
    s.on('connect', () => { s.destroy(); resolve(false); });
  });
  assert.ok(blocked, 'outbound TCP connection was not blocked by the egress guard');
  let dnsBlocked = false;
  try { await dns.lookup('example.com'); } catch (e) { dnsBlocked = /secfix-egress-guard/.test(e.message); }
  assert.ok(dnsBlocked, 'DNS lookup of a public name was not blocked');
  assert.ok(existsSync(EGRESS_LOG) && /"role":"tests".*192\.0\.2\.1|192\.0\.2\.1.*"role":"tests"/.test(readFileSync(EGRESS_LOG, 'utf8')), 'blocked attempt was not recorded with role "tests"');
});
