// Phase 1.1-A (REV-018) and Phase 1.1-B (REV-020, REV-021, REV-022):
// frontend session consistency.
//
// Loads the REAL frontend module src/app/services/api.ts (bundled with the
// repository's own esbuild, no new dependency) twice, as two browser tabs that
// share one localStorage and one Web Locks manager, and drives its refresh
// logic against a scripted /auth/refresh. No server is involved: these tests
// check that a stale or losing refresh never erases a newer session.
import { after, before } from 'node:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import { secTest, assert, need, violation } from '../lib/harness.mjs';
import { BACKEND_DIR, WORK_DIR } from '../lib/paths.mjs';

const ROOT = join(BACKEND_DIR, '..');
const OUT_DIR = join(WORK_DIR, 'frontend-bundle');
const OUT = join(OUT_DIR, 'api.bundle.mjs');

// ── Browser stand-ins shared by both "tabs" ─────────────────────────────
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  get length() { return store.size; },
  key: (i) => [...store.keys()][i] ?? null,
};
let lockChain = Promise.resolve();
let locksEnabled = true;
const locks = { request: (_name, fn) => { const run = lockChain.then(() => fn()); lockChain = run.catch(() => {}); return run; } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true,
  value: { onLine: true, language: 'en', get locks() { return locksEnabled ? locks : undefined; } } });
let reloads = 0;
const storageListeners = [];         // one per loaded "tab" (module instance), in load order
globalThis.window = {
  location: { href: '/dashboard', reload() { reloads += 1; } },
  addEventListener(type, fn) { if (type === 'storage') storageListeners.push(fn); },
  removeEventListener() {},
};

let handler = null;                  // (refreshToken) => Promise<{status, body} | 'network-error'>
let apiHandler = null;               // (path, init) => Promise<{status, body} | 'network-error'>
const calls = [];
const apiCalls = [];
const respond = (r) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, statusText: '', json: async () => r.body ?? {}, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) });
globalThis.fetch = async (url, init) => {
  const path = String(url);
  if (path.endsWith('/auth/refresh')) {
    const { refreshToken } = JSON.parse(init.body);
    calls.push(refreshToken);
    const r = await handler(refreshToken);
    if (r === 'network-error') throw new TypeError('fetch failed');
    return respond(r);
  }
  if (!apiHandler) throw new Error(`unexpected request ${url}`);
  apiCalls.push({ path, method: init?.method ?? 'GET', auth: init?.headers?.Authorization ?? null });
  const r = await apiHandler(path, init);
  if (r === 'network-error') throw new TypeError('fetch failed');
  return respond(r);
};

// JWT-shaped tokens (unsigned; the frontend only decodes them, the server verifies).
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tok = (sub, sid, tenantId, tag, expInSec = 3600) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, sid, ...(tenantId ? { tenantId } : {}), tag, exp: Math.floor(Date.now() / 1000) + expInSec })}.sig`;
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

let tab1; let tab2;
before(async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const esbuild = createRequire(join(ROOT, 'package.json'))('esbuild');
  await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'app', 'services', 'api.ts')],
    bundle: true, format: 'esm', platform: 'neutral', outfile: OUT, logLevel: 'silent',
    define: { 'import.meta.env.VITE_API_URL': '""' },
  });
  tab1 = await import(`${pathToFileURL(OUT).href}?tab=1`);
  tab2 = await import(`${pathToFileURL(OUT).href}?tab=2`);
});
after(() => rmSync(OUT_DIR, { recursive: true, force: true }));

function reset({ access = 'A1', refresh = 'R1', withLocks = true } = {}) {
  store.clear(); calls.length = 0; apiCalls.length = 0; apiHandler = null; reloads = 0; locksEnabled = withLocks;
  window.location.href = '/dashboard';
  store.set('access_token', access); store.set('refresh_token', refresh); store.set('current_user', '{"id":"u"}');
}
const sessionKept = (what, expectRefresh) => violation('NEWER_SESSION_KEPT',
  store.get('refresh_token') === expectRefresh && store.has('access_token') && window.location.href !== '/login',
  `${what}: session erased or replaced (refresh=${store.get('refresh_token') ?? 'none'}, location=${window.location.href})`,
  { refresh: store.get('refresh_token') ?? null, location: window.location.href });

secTest('FE-SESSION-STALE-FAILURE-01', { area: 'auth', sec: ['SEC-27'], title: 'a refresh that fails after a newer session was stored does not erase it' }, async () => {
  reset();
  let release;
  handler = () => new Promise((r) => { release = () => r({ status: 401 }); });
  const p = tab1.authApi.refresh().catch(() => 'rejected');
  await new Promise((r) => setTimeout(r, 10));
  store.set('access_token', 'A9'); store.set('refresh_token', 'R9');   // e.g. a login in another tab
  release();
  await p;
  sessionKept('stale 401', 'R9');
  assert.equal(store.get('access_token'), 'A9');
});

secTest('FE-SESSION-TWO-TABS-01', { area: 'auth', sec: ['SEC-27'], title: 'two tabs refreshing together send one refresh and both keep the winner\'s session' }, async () => {
  reset();
  handler = async (t) => (t === 'R1' && calls.filter((c) => c === 'R1').length === 1
    ? { status: 200, body: { accessToken: 'A2', refreshToken: 'R2' } } : { status: 401 });
  const [a, b] = await Promise.all([tab1.authApi.refresh().then(() => 'ok', () => 'err'), tab2.authApi.refresh().then(() => 'ok', () => 'err')]);
  assert.deepEqual(calls, ['R1'], 'only one network refresh (the second tab saw the rotated token)');
  assert.deepEqual([a, b], ['ok', 'ok']);
  sessionKept('two tabs', 'R2');
});

secTest('FE-SESSION-TWO-TABS-NOLOCK-01', { area: 'auth', sec: ['SEC-27'], title: 'without Web Locks, the losing tab still does not erase the winner\'s session' }, async () => {
  reset({ withLocks: false });
  let n = 0;
  handler = async () => {
    n += 1;
    if (n === 1) return { status: 200, body: { accessToken: 'A2', refreshToken: 'R2' } };
    await new Promise((r) => setTimeout(r, 20));   // the loser's 401 arrives after the winner stored its tokens
    return { status: 401 };
  };
  await Promise.all([tab1.authApi.refresh().catch(() => {}), tab2.authApi.refresh().catch(() => {})]);
  assert.equal(calls.length, 2, 'both tabs sent a request (no lock available)');
  sessionKept('no-lock race', 'R2');
});

secTest('FE-SESSION-TRANSIENT-01', { area: 'auth', sec: ['SEC-27'], title: 'network errors and 5xx during refresh keep the session' }, async () => {
  reset();
  handler = async () => 'network-error';
  await tab1.authApi.refresh().catch(() => {});
  sessionKept('network error', 'R1');
  handler = async () => ({ status: 503 });
  await tab1.authApi.refresh().catch(() => {});
  sessionKept('HTTP 503', 'R1');
});

secTest('FE-SESSION-REJECTED-01', { area: 'auth', sec: ['SEC-27'], title: 'a rejected current credential ends the session and returns to login' }, async () => {
  reset();
  handler = async () => ({ status: 401 });
  await tab1.authApi.refresh().catch(() => {});
  assert.equal(store.get('refresh_token'), undefined, 'tokens cleared');
  assert.equal(store.get('access_token'), undefined, 'tokens cleared');
  assert.equal(window.location.href, '/login');
});

// ── Phase 1.1-B (REV-020): refresh coordination without Web Locks ─────────
secTest('FE-SESSION-NOLOCK-ORDER2-01', { area: 'auth', sec: ['SEC-27'], title: 'without Web Locks, a losing 401 that arrives BEFORE the winner\'s 200 does not erase the winner\'s session' }, async () => {
  reset({ withLocks: false });
  const win = deferred(); const lose = deferred();
  let n = 0;
  handler = () => { n += 1; return n === 1 ? win.promise : lose.promise; };
  const p = Promise.all([tab1.authApi.refresh().then(() => 'ok', () => 'err'), tab2.authApi.refresh().then(() => 'ok', () => 'err')]);
  await tick();
  assert.equal(calls.length, 2, 'both tabs sent a request (no lock available)');
  lose.resolve({ status: 401 });                       // the loser's answer arrives first
  await tick(120);
  violation('NEWER_SESSION_KEPT', store.get('refresh_token') === 'R1' && window.location.href !== '/login',
    'the loser ended the session before the winner\'s response arrived', { refresh: store.get('refresh_token') ?? null });
  win.resolve({ status: 200, body: { accessToken: 'A2', refreshToken: 'R2' } });
  const outcomes = await p;
  sessionKept('order: 401 then 200', 'R2');
  assert.deepEqual(outcomes, ['ok', 'ok'], 'both callers continue with the winner\'s session');
});

secTest('FE-SESSION-BOUNDED-WAIT-01', { area: 'auth', sec: ['SEC-27'], title: 'a rejected refresh waits only for live operations and only for a bounded time; a crashed tab\'s marker is ignored' }, async () => {
  reset({ withLocks: false });
  store.set('auth.sessionOp.crashed', String(Date.now() - 1));          // expired marker of a crashed tab
  handler = async () => ({ status: 401 });
  let t0 = Date.now();
  await tab1.authApi.refresh().catch(() => {});
  assert.ok(Date.now() - t0 < 1000, 'no wait for an expired marker');
  assert.equal(store.get('refresh_token'), undefined, 'a genuinely expired session is ended');
  assert.equal(window.location.href, '/login');
  reset({ withLocks: false });
  store.set('auth.sessionOp.stuck', String(Date.now() + 300));         // live marker that never completes
  t0 = Date.now();
  await tab1.authApi.refresh().catch(() => {});
  const waited = Date.now() - t0;
  assert.ok(waited >= 250 && waited < 2000, `waited ${waited} ms: bounded by the marker's expiry`);
  assert.equal(store.get('refresh_token'), undefined, 'the session is ended once the other operation is gone');
});

secTest('FE-SESSION-LOGOUT-DURING-REFRESH-01', { area: 'auth', sec: ['SEC-27'], title: 'a refresh response arriving after an intentional logout does not restore the session' }, async () => {
  reset();
  const resp = deferred();
  handler = () => resp.promise;
  apiHandler = async () => ({ status: 200, body: {} });                    // POST /auth/logout
  const p = tab1.authApi.refresh().then(() => 'ok', () => 'err');
  await tick();
  await tab2.authApi.logout();
  resp.resolve({ status: 200, body: { accessToken: 'A2', refreshToken: 'R2' } });
  await p;
  violation('LOGOUT_NOT_UNDONE', !store.has('refresh_token') && !store.has('access_token'),
    'a stale refresh response restored a logged-out session', { refresh: store.get('refresh_token') ?? null });
});

secTest('FE-SESSION-LOGIN-DURING-REFRESH-01', { area: 'auth', sec: ['SEC-27'], title: 'a new login during a refresh is kept whether the stale refresh succeeds or is rejected' }, async () => {
  for (const outcome of [{ status: 200, body: { accessToken: 'A2', refreshToken: 'R2' } }, { status: 401 }]) {
    reset({ withLocks: false });
    const resp = deferred();
    handler = () => resp.promise;
    const A9 = tok('u2', 's9', 't1', 'login');
    apiHandler = async (path) => (path.endsWith('/auth/login')
      ? { status: 200, body: { accessToken: A9, refreshToken: 'R9', user: { id: 'u2' } } }
      : { status: 200, body: { id: 'u2' } });                           // GET /auth/me
    const p = tab1.authApi.refresh().then(() => 'ok', () => 'err');
    await tick();
    await tab2.authApi.login('u2@example.test', 'x');
    resp.resolve(outcome);
    await p;
    sessionKept(`login during refresh (refresh HTTP ${outcome.status})`, 'R9');
    assert.equal(store.get('access_token'), A9);
  }
});

// ── Phase 1.1-B (REV-021): request identity and tenant consistency ─────────
const U1T1 = (tag, exp) => tok('u1', 's1', 't1', tag, exp);
secTest('FE-REQ-RETRY-SAME-CONTEXT-01', { area: 'auth', sec: ['SEC-12'], title: 'an unauthorized request is retried once after refresh within the same user, tenant and session' }, async () => {
  reset({ access: U1T1('a1'), refresh: 'R1' });
  const A2 = U1T1('a2');
  handler = async () => ({ status: 200, body: { accessToken: A2, refreshToken: 'R2' } });
  let n = 0;
  apiHandler = async () => { n += 1; return n === 1 ? { status: 401, body: { message: 'expired' } } : { status: 200, body: { ok: true } }; };
  const r = await tab1.apiFetch('/employees', { method: 'POST', body: '{}' });
  assert.deepEqual(r, { ok: true });
  assert.equal(apiCalls.length, 2, 'sent, refreshed, retried once');
  assert.equal(apiCalls[1].auth, `Bearer ${A2}`, 'the retry carries the refreshed token of the same session');
});

async function expectNoReplay(what, during) {
  reset({ access: U1T1('a1'), refresh: 'R1' });
  handler = async () => ({ status: 401 });
  const first = deferred();
  apiHandler = () => first.promise;
  const p = tab1.apiFetch('/employees/e1', { method: 'PATCH', body: '{"x":1}' }).then(() => 'resolved', (e) => e);
  await tick();
  await during();
  first.resolve({ status: 401, body: { message: 'Unauthorized' } });
  const out = await p;
  violation('NO_CROSS_CONTEXT_REPLAY', apiCalls.length === 1, `${what}: the PATCH was sent ${apiCalls.length} times`, { sent: apiCalls.length });
  assert.equal(out?.error, 'SessionChanged', `${what}: the caller is told the session changed`);
  assert.equal(calls.length, 0, `${what}: no refresh is attempted for a replaced session`);
}
secTest('FE-REQ-NO-REPLAY-SWITCH-01', { area: 'auth', sec: ['SEC-12'], title: 'a write is not replayed after a tenant switch' }, async () => {
  await expectNoReplay('tenant switch', async () => { store.set('access_token', tok('u1', 's2', 't2', 'switched')); store.set('refresh_token', 'R2'); });
});
secTest('FE-REQ-NO-REPLAY-USER-01', { area: 'auth', sec: ['SEC-12'], title: 'a write is not replayed after a different user signs in' }, async () => {
  await expectNoReplay('other user', async () => { store.set('access_token', tok('u2', 's3', 't1', 'other')); store.set('refresh_token', 'R3'); });
});
secTest('FE-REQ-NO-REPLAY-LOGOUT-01', { area: 'auth', sec: ['SEC-12'], title: 'a write is not replayed after logout' }, async () => {
  await expectNoReplay('logout', async () => { store.delete('access_token'); store.delete('refresh_token'); store.delete('current_user'); });
});

secTest('FE-REQ-NO-REPLAY-DURING-REFRESH-01', { area: 'auth', sec: ['SEC-12'], title: 'a tenant switch that lands while the retry refresh is in flight prevents the replay' }, async () => {
  reset({ access: U1T1('a1'), refresh: 'R1' });
  handler = async () => { store.set('access_token', tok('u1', 's2', 't2', 'switched')); store.set('refresh_token', 'R2'); return { status: 401 }; };
  apiHandler = async () => ({ status: 401, body: { message: 'Unauthorized' } });
  const out = await tab1.apiFetch('/employees/e1', { method: 'DELETE' }).then(() => 'resolved', (e) => e);
  violation('NO_CROSS_CONTEXT_REPLAY', apiCalls.length === 1, `the DELETE was sent ${apiCalls.length} times`, { sent: apiCalls.length });
  assert.equal(out?.error, 'SessionChanged');
  sessionKept('switch during retry refresh', 'R2');
});

secTest('FE-REQ-PREEMPTIVE-CONTEXT-01', { area: 'auth', sec: ['SEC-12'], title: 'a request is not sent if the session changed during its preemptive refresh' }, async () => {
  reset({ access: U1T1('a1', 5), refresh: 'R1' });                       // expires within 30 s
  handler = async () => { store.set('access_token', tok('u1', 's2', 't2', 'switched')); store.set('refresh_token', 'R2'); return { status: 200, body: { accessToken: U1T1('a2'), refreshToken: 'R1b' } }; };
  apiHandler = async () => ({ status: 200, body: {} });
  const out = await tab1.apiFetch('/employees', { method: 'POST', body: '{}' }).then(() => 'resolved', (e) => e);
  violation('NO_CROSS_CONTEXT_REPLAY', apiCalls.length === 0, 'the request was sent under the new tenant session', { sent: apiCalls.length });
  assert.equal(out?.error, 'SessionChanged');
  assert.equal(store.get('refresh_token'), 'R2', 'the stale refresh response did not overwrite the newer session');
});

secTest('FE-REQ-STALE-RESPONSE-01', { area: 'auth', sec: ['SEC-12'], title: 'a response that arrives after a tenant switch is discarded (cannot overwrite newer user or tenant state)' }, async () => {
  reset({ access: U1T1('a1'), refresh: 'R1' });
  const resp = deferred();
  apiHandler = () => resp.promise;
  const p = tab1.authApi.me().then((v) => v, (e) => e);
  await tick();
  store.set('access_token', tok('u1', 's2', 't2', 'switched')); store.set('refresh_token', 'R2');
  resp.resolve({ status: 200, body: { id: 'u1', activeTenantId: 't1' } });
  const out = await p;
  violation('STALE_RESPONSE_DISCARDED', out?.error === 'SessionChanged', 'a /auth/me response of the previous tenant session was returned to the caller', { returned: out?.activeTenantId ?? null });
});

// ── Phase 1.1-B (REV-022): cross-tab synchronisation ──────────────────────
secTest('FE-SESSION-TABS-SYNC-01', { area: 'auth', sec: ['SEC-12'], title: 'other tabs reload on a tenant or user change, go to login on sign-out, and ignore an ordinary refresh' }, async () => {
  need(storageListeners.length >= 1, 'the module registered no storage listener');
  const fire = (oldValue, newValue) => storageListeners[0]({ key: 'access_token', oldValue, newValue });
  reset();
  fire(U1T1('a1'), U1T1('a2'));
  assert.equal(reloads, 0, 'ordinary refresh (same user, tenant, session): no reload');
  fire(U1T1('a2'), tok('u1', 's2', 't2', 'switched'));
  assert.equal(reloads, 1, 'tenant switch in another tab: reload');
  fire(tok('u1', 's2', 't2', 'x'), tok('u2', 's3', 't2', 'other'));
  assert.equal(reloads, 2, 'another user signed in: reload');
  fire(tok('u2', 's3', 't2', 'other'), null);
  assert.equal(window.location.href, '/login', 'sign-out in another tab: go to login');
});
