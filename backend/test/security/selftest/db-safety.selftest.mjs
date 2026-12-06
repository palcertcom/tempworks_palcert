// Database-safety and isolation self-tests (REV-011). Pure checks always run;
// LIVE checks run only when SECFIX_LIVE=1 (the runner sets it after building
// the fixture) and touch nothing but the dedicated disposable instance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, rmdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { SafetyError, assertSafeDatabaseUrl, assertSafeChildEnv, scrubPgEnvironment, pgPort } from '../lib/safety.mjs';
import { adminConnect, createFixtureDatabase, dropMarkedDatabase, ensureFixtureRole, readIdentity, verifyAdminConnection, DB_MARKER } from '../lib/pg-instance.mjs';
import { acquireLock } from '../lib/lock.mjs';
import { listeningSockets } from '../lib/server.mjs';
import { BACKEND_DIR, SECURITY_DIR, WORK_DIR, readEnvFile } from '../lib/paths.mjs';

const LIVE = process.env.SECFIX_LIVE === '1';
// Phase 7A (E4): a skipped test is a failed self-test run, so the LIVE checks
// are not declared at all in the pure set (they are not part of it); the live
// set must run every one of them (run.mjs counts `liveTest('LIVE:` here and
// requires at least that many passes).
const liveTest = LIVE ? test : () => {};
const refusedSync = (fn) => { try { fn(); return false; } catch (e) { return e instanceof SafetyError; } };
const refused = async (fn) => { try { await fn(); return false; } catch (e) { return e instanceof SafetyError; } };

// ── Pure ────────────────────────────────────────────────────────────────────
test('PG* variables are scrubbed and never accepted in a child environment', () => {
  const env = { PGHOST: 'db.example.com', PGPORT: '5432', PGUSER: 'x', PGSERVICEFILE: '/x', PATH: '/bin' };
  assert.deepEqual(scrubPgEnvironment(env).sort(), ['PGHOST', 'PGPORT', 'PGSERVICEFILE', 'PGUSER']);
  assert.deepEqual(env, { PATH: '/bin' });
  assert.ok(refusedSync(() => assertSafeChildEnv({ PGHOST: 'x' })));
});
test('database URLs: only 127.0.0.1, the instance port, approved names, the fixture role', () => {
  const P = pgPort();
  assert.ok(refusedSync(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@127.0.0.1:${P + 1}/tw_secfix_main`)));
  assert.ok(refusedSync(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@[::1]:${P}/tw_secfix_main`)));
  assert.ok(refusedSync(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main?options=-c%20search_path%3Devil`)));
  assert.ok(!refusedSync(() => assertSafeDatabaseUrl(`postgresql://tw_secfix:x@127.0.0.1:${P}/tw_secfix_main`)));
});
test('admin access has no command-prefix or connection override hooks', () => {
  const src = readFileSync(join(SECURITY_DIR, 'lib', 'pg-instance.mjs'), 'utf8') + readFileSync(join(SECURITY_DIR, 'fixture', 'build.mjs'), 'utf8');
  for (const forbidden of ['SECFIX_ADMIN_PSQL', 'SECFIX_ADMIN_URL', 'psql', 'DROP DATABASE IF EXISTS']) {
    assert.ok(!src.includes(forbidden), `found "${forbidden}" in the fixture admin code`);
  }
});
test('build.mjs and run.mjs take the lock before any destructive step', () => {
  const build = readFileSync(join(SECURITY_DIR, 'fixture', 'build.mjs'), 'utf8');
  const main = build.slice(build.indexOf('async function main()'));
  assert.ok(main.indexOf('acquireLock(') > 0 && main.indexOf('acquireLock(') < main.indexOf('prepareInstance()'), 'build: lock after instance creation');
  const run = readFileSync(join(SECURITY_DIR, 'run.mjs'), 'utf8');
  assert.ok(run.indexOf('acquireLock(') > 0 && run.indexOf('acquireLock(') < run.indexOf("'build.mjs'"), 'run: lock after build start');
});

// ── Lock ────────────────────────────────────────────────────────────────────
const LOCK_T = join(WORK_DIR, '.selftest.lock');
const childAcquire = (file, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { acquireLock } from ${JSON.stringify(join(SECURITY_DIR, 'lib', 'lock.mjs'))};
   try { acquireLock('child', { file: ${JSON.stringify(file)}, env: ${JSON.stringify(env)} }); process.exit(0); } catch (e) { process.exit(e.name === 'SafetyError' ? 2 : 1); }`],
{ env: { PATH: process.env.PATH }, encoding: 'utf8' });

test('lock: a second holder is refused; a nested child inherits; a wrong inherited token is refused', () => {
  rmSync(LOCK_T, { force: true });
  const l = acquireLock('selftest', { file: LOCK_T, env: {} });
  try {
    assert.equal(childAcquire(LOCK_T).status, 2, 'concurrent lock not refused');
    const nested = acquireLock('nested', { file: LOCK_T, env: { SECFIX_LOCK_TOKEN: l.token } });
    assert.equal(nested.inherited, true);
    assert.deepEqual(nested.release(), { released: false, reason: 'inherited' }, 'an inherited holder must never release');
    assert.ok(existsSync(LOCK_T));
    assert.ok(refusedSync(() => acquireLock('bad-token', { file: LOCK_T, env: { SECFIX_LOCK_TOKEN: 'not-the-token' } })), 'mismatched inherited token accepted');
    assert.ok(l.held());
  } finally { assert.equal(l.release().released, true); }
  assert.ok(!existsSync(LOCK_T));
});

test('lock: stale holders are taken over (dead pid, reused pid); recent unreadable or in-takeover locks are refused', () => {
  rmSync(LOCK_T, { force: true });
  writeFileSync(LOCK_T, JSON.stringify({ pid: 2 ** 22 + 12345, purpose: 'dead', token: 'x', at: 'then' }));
  let s = acquireLock('after-dead', { file: LOCK_T, env: {} }); assert.equal(s.release().released, true);
  // pid exists (this process) but its start time differs: the pid was reused → stale.
  writeFileSync(LOCK_T, JSON.stringify({ pid: process.pid, start: '1', purpose: 'reused', token: 'y', at: 'then' }));
  s = acquireLock('after-reuse', { file: LOCK_T, env: {} }); assert.equal(s.release().released, true);
  // Partially written / unreadable lock: refused while recent, taken over when old.
  writeFileSync(LOCK_T, '{"pid": 12');
  assert.ok(refusedSync(() => acquireLock('partial', { file: LOCK_T, env: {} })), 'recent partial lock was taken over');
  utimesSync(LOCK_T, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  s = acquireLock('after-partial', { file: LOCK_T, env: {} }); assert.equal(s.release().released, true);
  // Another process is in the middle of a takeover (fresh guard) → refused; dead lock untouched.
  writeFileSync(LOCK_T, JSON.stringify({ pid: 2 ** 22 + 1, purpose: 'dead', token: 'z', at: 'then' }));
  mkdirSync(`${LOCK_T}.takeover`);
  try {
    assert.ok(refusedSync(() => acquireLock('racing', { file: LOCK_T, env: {} })), 'takeover race not serialised');
    assert.equal(JSON.parse(readFileSync(LOCK_T, 'utf8')).token, 'z');
  } finally { rmdirSync(`${LOCK_T}.takeover`); rmSync(LOCK_T, { force: true }); }
});

test('lock: release never removes a lock that is no longer ours, and reports it', () => {
  rmSync(LOCK_T, { force: true });
  const l = acquireLock('mine', { file: LOCK_T, env: {} });
  writeFileSync(LOCK_T, JSON.stringify({ pid: process.pid, purpose: 'someone else', token: 'other', at: 'now' }));
  const r = l.release();
  assert.equal(r.released, false); assert.ok(r.error, 'release must report the foreign lock');
  assert.equal(JSON.parse(readFileSync(LOCK_T, 'utf8')).token, 'other', 'foreign lock removed');
  rmSync(LOCK_T, { force: true });
});

test('lock: many concurrent contenders → exactly one holder', async () => {
  rmSync(LOCK_T, { force: true });
  const { spawn } = await import('node:child_process');
  const code = `import { acquireLock } from ${JSON.stringify(join(SECURITY_DIR, 'lib', 'lock.mjs'))};
    try { const l = acquireLock('race', { file: ${JSON.stringify(LOCK_T)}, env: {} }); setTimeout(() => { l.release(); process.exit(0); }, 1500); } catch (e) { process.exit(e.name === 'SafetyError' ? 2 : 1); }`;
  const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise((res) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH }, stdio: 'ignore' });
    c.on('close', (st) => res(st));
  })));
  assert.equal(runs.filter((x) => x === 0).length, 1, `holders: ${runs}`);
  assert.equal(runs.filter((x) => x === 2).length, 7, `refusals: ${runs}`);
  assert.ok(!existsSync(LOCK_T));
});

// ── Egress guard (this process is started with NODE_OPTIONS=--require guard) ──
test('egress: outbound TCP, UDP and DNS are blocked; listen is forced to loopback', async () => {
  assert.ok(global.__secfixEgressGuard, 'egress guard not loaded in the self-test process');
  const tcp = await new Promise((r) => { const s = net.connect(443, '198.51.100.7'); s.on('error', (e) => r(/secfix-egress-guard/.test(e.message))); s.on('connect', () => { s.destroy(); r(false); }); });
  assert.ok(tcp, 'TCP egress not blocked');
  const udp = await new Promise((r) => { const s = dgram.createSocket('udp4'); s.send(Buffer.from('x'), 53, '198.51.100.7', (e) => { s.close(); r(!!e && /secfix-egress-guard/.test(e.message)); }); });
  assert.ok(udp, 'UDP egress not blocked');
  const dnsBlocked = await new Promise((r) => dns.resolve4('example.org', (e) => r(!!e && /secfix-egress-guard/.test(e.message))));
  assert.ok(dnsBlocked, 'DNS resolve not blocked');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  try {
    assert.equal(srv.address().address, '127.0.0.1', 'listen on 0.0.0.0 was not forced to 127.0.0.1');
    const socks = listeningSockets(process.pid).filter((x) => x.port === srv.address().port);
    assert.deepEqual(socks.map((x) => x.address), ['127.0.0.1'], 'kernel view of the listening socket is not loopback-only');
  } finally { srv.close(); }
});

// ── Live (dedicated disposable instance only) ───────────────────────────────
liveTest('LIVE: admin connection is refused on a port/identity that is not the recorded instance', async () => {
  const pw = readEnvFile().SECFIX_PG_ADMIN_PASSWORD;
  const saved = process.env.SECFIX_PG_PORT;
  process.env.SECFIX_PG_PORT = String(pgPort() + 1);
  try { assert.ok(await refused(() => adminConnect(pw)), 'admin connect on another port not refused'); }
  finally { if (saved === undefined) delete process.env.SECFIX_PG_PORT; else process.env.SECFIX_PG_PORT = saved; }
  const c = await adminConnect(pw);
  try {
    const id = readIdentity();
    assert.ok(await refused(() => verifyAdminConnection(c, { ...id, systemIdentifier: '1' })), 'foreign system identifier accepted');
    assert.ok(await refused(() => verifyAdminConnection(c, { ...id, dataDir: '/var/lib/postgresql/16/main' })), 'foreign data directory accepted');
  } finally { await c.end(); }
});

liveTest('LIVE: unmarked databases are never dropped; invalid names are never created', async () => {
  const pw = readEnvFile().SECFIX_PG_ADMIN_PASSWORD;
  const c = await adminConnect(pw);
  const UNMARKED = 'tw_secfix_selftest_unmarked'; const COMMENT_ONLY = 'tw_secfix_selftest_comment';
  const approved = [UNMARKED, COMMENT_ONLY, 'tw_secfix_main'];
  try {
    await c.query(`CREATE DATABASE ${UNMARKED}`);
    await c.query(`CREATE DATABASE ${COMMENT_ONLY}`); await c.query(`COMMENT ON DATABASE ${COMMENT_ONLY} IS '${DB_MARKER}'`);
    assert.ok(await refused(() => dropMarkedDatabase(c, pw, UNMARKED, { approved })), 'unmarked database drop not refused');
    assert.ok(await refused(() => dropMarkedDatabase(c, pw, COMMENT_ONLY, { approved })), 'comment-only (no marker table) database drop not refused');
    assert.ok(await refused(() => dropMarkedDatabase(c, pw, 'postgres', { approved })), 'non-fixture name accepted');
    assert.ok(await refused(() => createFixtureDatabase(c, 'tw_secfix_main', { approved })), 'existing database reused');
    assert.ok(await refused(() => createFixtureDatabase(c, 'Evil";DROP', { approved })), 'unsafe name accepted');
    assert.ok(await refused(() => createFixtureDatabase(c, 'tw_secfix_other', { approved })), 'unapproved name accepted');
    assert.ok((await c.query('SELECT 1 FROM pg_database WHERE datname = ANY($1)', [[UNMARKED, COMMENT_ONLY, 'tw_secfix_main']])).rowCount === 3, 'a refused operation removed a database');
  } finally {
    // Clean-up of the self-test's OWN databases inside the disposable instance.
    await c.query(`DROP DATABASE IF EXISTS ${UNMARKED}`); await c.query(`DROP DATABASE IF EXISTS ${COMMENT_ONLY}`);
    await c.end();
  }
});

liveTest('LIVE: an existing unmarked or superuser role is never modified', async () => {
  const pw = readEnvFile().SECFIX_PG_ADMIN_PASSWORD;
  const c = await adminConnect(pw);
  try {
    await c.query(`CREATE ROLE tw_secfix_selftest_role LOGIN PASSWORD 'unchanged'`);
    const before = (await c.query(`SELECT rolpassword IS NOT NULL AS pw, rolsuper FROM pg_authid WHERE rolname = 'tw_secfix_selftest_role'`)).rows[0];
    assert.ok(await refused(() => ensureFixtureRole(c, 'new-password', { role: 'tw_secfix_selftest_role' })), 'unmarked role modified');
    assert.ok(await refused(() => ensureFixtureRole(c, 'new-password', { role: 'secfix_admin' })), 'superuser role accepted');
    const after = (await c.query(`SELECT rolpassword IS NOT NULL AS pw, rolsuper, shobj_description(oid, 'pg_authid') AS c FROM pg_authid WHERE rolname = 'tw_secfix_selftest_role'`)).rows[0];
    assert.equal(after.c, null, 'unmarked role received a marker'); assert.equal(after.rolsuper, before.rolsuper);
  } finally { await c.query('DROP ROLE IF EXISTS tw_secfix_selftest_role'); await c.end(); }
});

liveTest('LIVE: the fixture instance accepts loopback TCP only, with password', async () => {
  const id = readIdentity();
  const hba = spawnSync('cat', [join(id.dataDir, 'pg_hba.conf')], { encoding: 'utf8' }).stdout || readFileSync(join(WORK_DIR, 'pg', 'data', 'pg_hba.conf'), 'utf8');
  const rules = hba.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  assert.deepEqual(rules, ['host all all 127.0.0.1/32 scram-sha-256']);
  const c = await adminConnect(readEnvFile().SECFIX_PG_ADMIN_PASSWORD);
  try {
    const s = (await c.query(`SELECT current_setting('listen_addresses') la, current_setting('unix_socket_directories') us`)).rows[0];
    assert.equal(s.la, '127.0.0.1'); assert.equal(s.us, '');
  } finally { await c.end(); }
  assert.ok(BACKEND_DIR);
});

// REV-015: a second runner/builder started while the first holds the lock
// (this LIVE stage runs inside the first runner, with its instance up) must
// be refused and must leave the first runner's lock, instance and data intact.
liveTest('LIVE: a concurrent second runner and builder are refused and leave the first run untouched', async () => {
  const { LOCK_FILE, readLock } = await import('../lib/lock.mjs');
  const { instanceRunning } = await import('../lib/pg-instance.mjs');
  const before = readLock(LOCK_FILE);
  assert.equal(before.state, 'present', 'the first runner must hold the lock during the LIVE stage');
  const idBefore = readIdentity();
  assert.ok(instanceRunning(), 'first runner instance not running');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME || '/tmp' };
  for (const script of ['run.mjs', join('fixture', 'build.mjs')]) {
    const r = spawnSync(process.execPath, [join(SECURITY_DIR, script)], { cwd: BACKEND_DIR, env, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 2, `${script}: second process not refused (exit ${r.status}) ${r.stderr.slice(-400)}`);
    assert.match(r.stderr + r.stdout, /another fixture process holds the lock/);
    const after = readLock(LOCK_FILE);
    assert.equal(after.state, 'present'); assert.equal(after.holder.token, before.holder.token, `${script} changed the lock`);
    assert.ok(instanceRunning(), `${script} stopped the first runner's instance`);
    assert.deepEqual(readIdentity(), idBefore, `${script} changed the instance identity`);
    const pg = (await import('../lib/paths.mjs')).backendRequire('pg');
    const creds = readEnvFile();
    const c = new pg.Client({ connectionString: (await import('../lib/paths.mjs')).dbUrl(creds, 'tw_secfix_main') });
    await c.connect();
    try { const m = await c.query('SELECT count(*)::int AS n FROM _secfix_marker'); assert.ok(m.rows[0].n >= 1, 'marker gone'); } finally { await c.end(); }
  }
});
