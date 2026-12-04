// Phase 1.1-A (REV-018): frontend session consistency.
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
import { secTest, assert, violation } from '../lib/harness.mjs';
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
};
let lockChain = Promise.resolve();
let locksEnabled = true;
const locks = { request: (_name, fn) => { const run = lockChain.then(() => fn()); lockChain = run.catch(() => {}); return run; } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true,
  value: { onLine: true, language: 'en', get locks() { return locksEnabled ? locks : undefined; } } });
globalThis.window = { location: { href: '/dashboard' }, addEventListener() {}, removeEventListener() {} };

let handler = null;                  // (refreshToken) => Promise<{status, body} | 'network-error'>
const calls = [];
globalThis.fetch = async (url, init) => {
  if (!String(url).endsWith('/auth/refresh')) throw new Error(`unexpected request ${url}`);
  const { refreshToken } = JSON.parse(init.body);
  calls.push(refreshToken);
  const r = await handler(refreshToken);
  if (r === 'network-error') throw new TypeError('fetch failed');
  return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? {} };
};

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
  store.clear(); calls.length = 0; locksEnabled = withLocks;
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
