// Phase 2 (TW-003, BD-18) — component test of the frontend navigation-context
// helper (src/app/utils/navigationContext.ts). The module is framework-free;
// it is transpiled with the backend's TypeScript compiler and run against an
// in-memory sessionStorage. No network, no database, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const ts = req('typescript');
const SRC = join(BACKEND_DIR, '..', 'src', 'app', 'utils', 'navigationContext.ts');

function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}

// Phase 3 (REV-052): entries are bound to the authenticated context; the
// tests below run as one signed-in context unless they change `auth.current`.
function load(storage = memoryStorage(), auth = { current: 'user-1|tenant-a|session-1' }) {
  const js = ts.transpileModule(readFileSync(SRC, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const ctx = vm.createContext({ module, exports: module.exports, sessionStorage: storage, crypto: globalThis.crypto, URL, JSON, Math, Date, Uint8Array, Array, Number, String });
  vm.runInContext(js, ctx);
  module.exports.configureNavContextBinding(() => auth.current);
  return { N: module.exports, storage, auth };
}

test('safe internal routes are accepted', () => {
  const { N } = load();
  for (const p of [
    '/dashboard',
    '/dashboard/documents-compliance',
    '/dashboard/candidates/3f0c2d1e-0000-4000-8000-000000000001?tab=documents',
    '/dashboard/employees/abc?tab=contracts',
  ]) assert.equal(N.isSafeInternalPath(p), true, p);
});

test('external, protocol-relative, scheme, traversal and malformed targets are rejected', () => {
  const { N } = load();
  for (const p of [
    'https://example.invalid/', '//example.invalid/dashboard', '/\\example.invalid', 'javascript:alert(1)',
    'dashboard/documents', '/dashboardx', '/login', '/dashboard//x', '/dashboard/../login',
    '/dashboard/./x', '/dashboard/%2e%2e/login', '/dashboard/%2F%2Fexample.invalid', '/dashboard/x\ny',
    '/dashboard/\u0000', '', null, undefined, 42, {}, '/dashboard/' + 'a'.repeat(2000),
  ]) assert.equal(N.isSafeInternalPath(p), false, JSON.stringify(p));
  assert.equal(N.safeReturnPath('//evil.invalid', '/dashboard/documents-compliance'), '/dashboard/documents-compliance');
});

test('a context round-trips through session storage; the URL part is only an opaque token', () => {
  const { N, storage } = load();
  const view = { search: 'Synthetic Person', status: 'EXPIRED', page: 3, tenantFilter: '' };
  const token = N.createNavContext('/dashboard/documents-compliance', view);
  assert.match(token, /^[a-f0-9]{24}$/);
  const q = N.navContextQuery(token);
  assert.equal(q, `?from=${token}`);
  assert.ok(!q.includes('Synthetic') && !q.includes('EXPIRED'), 'no view data in the URL part');
  const e = N.readNavContext(token);
  assert.equal(e.path, '/dashboard/documents-compliance');
  assert.deepEqual({ ...e.view }, view);
  assert.equal(storage.length, 1);
});

test('unsafe paths are never stored; tampered entries read as null', () => {
  const { N, storage } = load();
  assert.equal(N.createNavContext('https://evil.invalid/'), null);
  assert.equal(N.createNavContext('//evil.invalid'), null);
  assert.equal(storage.length, 0);
  const token = N.createNavContext('/dashboard/employees/x?tab=documents');
  storage.setItem(`tw.navctx.${token}`, JSON.stringify({ path: '//evil.invalid', ts: Date.now() }));
  assert.equal(N.readNavContext(token), null, 'tampered path');
  storage.setItem(`tw.navctx.${token}`, '{not json');
  assert.equal(N.readNavContext(token), null, 'malformed entry');
  assert.equal(N.readNavContext('../../etc'), null, 'malformed token');
  assert.equal(N.readNavContext('ABCDEF0123456789'), null, 'upper-case token');
  assert.equal(N.navContextQuery('x"><script>'), '', 'unsafe token never reaches a URL');
});

test('entries expire after a day and the store is bounded', () => {
  const { N, storage } = load();
  const t0 = 1_800_000_000_000;
  const old = N.createNavContext('/dashboard/documents-compliance', undefined, t0);
  assert.ok(N.readNavContext(old, t0 + 60_000));
  assert.equal(N.readNavContext(old, t0 + 25 * 3600_000), null, 'expired');
  for (let i = 0; i < 40; i++) N.createNavContext(`/dashboard/employees/e${i}`, undefined, t0 + i);
  assert.ok(storage.length <= 25, `bounded: ${storage.length}`);
  assert.equal(N.writeNavContext('a'.repeat(24), '/dashboard', { big: 'x'.repeat(9000) }), false, 'oversized view refused');
});

test('session end, login and tenant switch drop every stored context (no stale cross-tenant restore)', () => {
  const { N, storage } = load();
  const a = N.createNavContext('/dashboard/documents-compliance', { search: 'Synthetic Person', tenantFilter: 'tenant-a' });
  const b = N.createNavContext('/dashboard/employees/e1?tab=documents');
  storage.setItem('unrelated.key', 'kept');
  assert.ok(N.readNavContext(a) && N.readNavContext(b));
  N.clearNavContexts();
  assert.equal(N.readNavContext(a), null, 'context of the previous session / tenant is gone');
  assert.equal(N.readNavContext(b), null);
  assert.equal(storage.getItem('unrelated.key'), 'kept', 'only navigation contexts are removed');
  assert.equal(storage.length, 1);
  // Wiring: the helper is called when tokens are cleared (logout, failed
  // refresh), after a login / 2FA login, and after a tenant switch.
  const api = readFileSync(join(BACKEND_DIR, '..', 'src', 'app', 'services', 'api.ts'), 'utf8');
  const body = (start) => { const i = api.indexOf(start); assert.ok(i >= 0, start); return api.slice(i, api.indexOf('\n}', i) + 2); };
  assert.match(body('export function clearTokens(): void {'), /clearNavContexts\(\);/, 'clearTokens');
  const sw = api.slice(api.indexOf("'/auth/switch-tenant'"), api.indexOf("'/auth/switch-tenant'") + 600);
  assert.match(sw, /setTokens\(res\.accessToken, res\.refreshToken\);\s*\n(?:\s*\/\/.*\n)*\s*clearNavContexts\(\);/, 'tenant switch');
  const li = api.indexOf("'/auth/login-v2' : '/auth/login'");
  assert.ok(li >= 0, 'login path');
  const lg = api.slice(li, api.indexOf("'/auth/2fa/verify'", li) + 300);
  assert.equal((lg.match(/clearNavContexts\(\)/g) || []).length, 2, 'login and 2FA login');
});

test('pathnameOf strips the query', () => {
  const { N } = load();
  assert.equal(N.pathnameOf('/dashboard/candidates/x?tab=documents'), '/dashboard/candidates/x');
});

test('no storage available: helpers degrade to "no context"', () => {
  const js = ts.transpileModule(readFileSync(SRC, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInContext(js, vm.createContext({ module, exports: module.exports, URL, JSON, Math, Date, Uint8Array, Array, Number, String }));
  const N = module.exports;
  assert.equal(N.createNavContext('/dashboard'), null);
  assert.equal(N.readNavContext('a'.repeat(24)), null);
});

test('Phase 3 (REV-052): a context restores only for the authenticated context that wrote it', () => {
  const { N, storage, auth } = load();
  const view = { search: 'Synthetic Person', tenantFilter: 'tenant-a' };
  const token = N.createNavContext('/dashboard/documents-compliance', view);
  assert.ok(N.readNavContext(token), 'same user, tenant and session');
  const raw = storage.getItem(`tw.navctx.${token}`);
  assert.ok(!raw.includes('user-1') && !raw.includes('session-1') && !raw.includes('tenant-a|'), 'the binding is stored only as a digest');
  // Each change of the authenticated context hides the entry (sessionStorage NOT cleared):
  for (const [what, ctx] of [
    ['logout (here or in another tab)', null],
    ['another user', 'user-2|tenant-a|session-9'],
    ['tenant switch (new session id)', 'user-1|tenant-b|session-2'],
    ['tenant switch keeping the session id', 'user-1|tenant-b|session-1'],
    ['session replacement (same user and tenant)', 'user-1|tenant-a|session-3'],
    ['expired session (no token)', ''],
  ]) {
    auth.current = ctx;
    assert.equal(N.readNavContext(token), null, what);
  }
  // Back to the original context (e.g. the same session after a token refresh): restorable again.
  auth.current = 'user-1|tenant-a|session-1';
  assert.deepEqual({ ...N.readNavContext(token).view }, view);
  // A forged entry without a binding, or with another binding, is refused.
  storage.setItem(`tw.navctx.${token}`, JSON.stringify({ path: '/dashboard/documents-compliance', ts: Date.now() }));
  assert.equal(N.readNavContext(token), null, 'entry without a binding');
});

test('Phase 3 (REV-052): signed out → nothing is stored; a failing binding source fails closed', () => {
  const { N, storage, auth } = load();
  auth.current = null;
  assert.equal(N.createNavContext('/dashboard/documents-compliance', { search: 'x' }), null);
  assert.equal(storage.length, 0);
  const t2 = load();
  const token = t2.N.createNavContext('/dashboard');
  t2.N.configureNavContextBinding(() => { throw new Error('storage unavailable'); });
  assert.equal(t2.N.readNavContext(token), null);
});

test('Phase 3 (REV-052): wiring — the API layer binds contexts to user, tenant and session id', () => {
  const api = readFileSync(join(BACKEND_DIR, '..', 'src', 'app', 'services', 'api.ts'), 'utf8');
  assert.match(api, /configureNavContextBinding\(\(\) => \{\s*const c = currentSessionContext\(\);\s*return c \? `\$\{c\.userId\}\|\$\{c\.tenantId \?\? ''\}\|\$\{c\.sid\}` : null;/);
});
