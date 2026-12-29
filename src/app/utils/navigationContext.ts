/**
 * Phase 2 (TW-003, BD-18 approved 2026-12-04) — navigation context.
 *
 * Opening a document from a list or a profile keeps where the user came from
 * (origin page, profile, tab, search, filters, pagination) so Back, Cancel,
 * Save and Delete return there, also after a page refresh.
 *
 * Design (no confidential data in URLs, no open redirects):
 *   • The URL of the document page carries only an opaque random token
 *     (`?from=<token>`). The origin path and the view state (search terms,
 *     filters, page) are kept in this browser tab's sessionStorage under that
 *     token — never in the address bar, never sent to the server.
 *   • A return target is accepted only if it is an internal application
 *     route: it must start with `/dashboard`, contain no scheme, no `//`, no
 *     backslash, no `..` segment and no control character, and resolve to the
 *     same origin. Anything else falls back to the page's default route.
 *   • Entries are bounded in size and number and expire after a day.
 *   • Phase 3 (TW-003, REV-052): every entry is bound to the authenticated
 *     context that wrote it (user, tenant and session id of the current
 *     access token, stored only as a one-way digest). An entry is honoured
 *     only while that same context is current, so a context written before
 *     a logout (in this or another tab), a login by someone else, a tenant
 *     switch (here or in another tab), a session replacement, an expired
 *     session or a revoked membership never restores anything — even when
 *     this tab's sessionStorage was not cleared. Without a current context
 *     nothing is stored or restored (fail closed).
 *
 * This module is framework-free so it can be unit-tested in Node; the React
 * hooks live in `hooks/useNavigationContext.ts`.
 */

export const NAV_CONTEXT_PARAM = 'from';
const KEY_PREFIX = 'tw.navctx.';
const MAX_ENTRIES = 25;
const MAX_ENTRY_BYTES = 8 * 1024;
const MAX_PATH_LENGTH = 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[a-f0-9]{16,64}$/;

export interface NavContextEntry {
  /** Internal route to return to, e.g. `/dashboard/candidates/<id>?tab=documents`. */
  path: string;
  /** Optional view state of the origin page (search, filters, page…). */
  view?: Record<string, unknown>;
  ts: number;
  /** Digest of the authenticated context that wrote the entry. */
  b?: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/**
 * Supplies the current authenticated context as an opaque string (e.g.
 * `user|tenant|session`), or null when signed out. Registered by the API
 * layer (services/api.ts); until then no context is current.
 */
let bindingSource: () => string | null = () => null;
export function configureNavContextBinding(fn: () => string | null): void {
  bindingSource = fn;
}

/** FNV-1a (two 32-bit lanes) — a one-way digest so no identifier is stored in clear. */
function digest(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    h2 = (h2 ^ (h2 >>> 15)) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Digest of the current authenticated context, or null (signed out / unknown). */
function currentBinding(): string | null {
  let raw: string | null = null;
  try { raw = bindingSource(); } catch { raw = null; }
  return typeof raw === 'string' && raw.length > 0 ? digest(raw) : null;
}

function storage(): StorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null; // storage disabled (privacy mode)
  }
}

/** True only for an internal application route under `/dashboard`. */
export function isSafeInternalPath(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const p = raw;
  if (!p || p.length > MAX_PATH_LENGTH) return false;
  if (!(p === '/dashboard' || p.startsWith('/dashboard/') || p.startsWith('/dashboard?'))) return false;
  if (p.includes('//') || p.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) return false;
  const pathname = p.split(/[?#]/, 1)[0];
  if (pathname.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  if (/%2f|%5c|%2e/i.test(pathname)) return false; // encoded separators / dots
  try {
    const base = 'https://app.invalid';
    const u = new URL(p, base);
    if (u.origin !== base) return false;
    if (!(u.pathname === '/dashboard' || u.pathname.startsWith('/dashboard/'))) return false;
  } catch {
    return false;
  }
  return true;
}

/** Normalised safe return target, or `fallback`. */
export function safeReturnPath(raw: unknown, fallback: string): string {
  return isSafeInternalPath(raw) ? raw : fallback;
}

function newToken(): string {
  const bytes = new Uint8Array(12);
  const c: Crypto | undefined = (globalThis as any).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isNavToken(raw: unknown): raw is string {
  return typeof raw === 'string' && TOKEN_RE.test(raw);
}

function prune(s: StorageLike, now: number): void {
  const entries: Array<{ key: string; ts: number }> = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (!key || !key.startsWith(KEY_PREFIX)) continue;
    let ts = 0;
    try { ts = Number(JSON.parse(s.getItem(key) ?? '{}').ts) || 0; } catch { ts = 0; }
    entries.push({ key, ts });
  }
  const stale = entries.filter((e) => now - e.ts > TTL_MS);
  const fresh = entries.filter((e) => now - e.ts <= TTL_MS).sort((a, b) => b.ts - a.ts);
  for (const e of [...stale, ...fresh.slice(MAX_ENTRIES)]) s.removeItem(e.key);
}

/**
 * Store (or overwrite) the context `token`. Returns false when the path is not
 * a safe internal route or the entry is too large — the caller then simply
 * gets no return context.
 */
export function writeNavContext(token: string, path: string, view?: Record<string, unknown>, now = Date.now()): boolean {
  const s = storage();
  if (!s || !isNavToken(token) || !isSafeInternalPath(path)) return false;
  const b = currentBinding();
  if (!b) return false; // signed out: nothing to bind to
  const body = JSON.stringify({ path, ...(view ? { view } : {}), ts: now, b } as NavContextEntry);
  if (body.length > MAX_ENTRY_BYTES) return false;
  try {
    s.setItem(KEY_PREFIX + token, body);
    prune(s, now);
    return true;
  } catch {
    return false; // quota
  }
}

/** Create a new context and return its token (null if it could not be stored). */
export function createNavContext(path: string, view?: Record<string, unknown>, now = Date.now()): string | null {
  const token = newToken();
  return writeNavContext(token, path, view, now) ? token : null;
}

/** Read a context; any malformed, expired or unsafe entry reads as null. */
export function readNavContext(token: unknown, now = Date.now()): NavContextEntry | null {
  const s = storage();
  if (!s || !isNavToken(token)) return null;
  let entry: any;
  try { entry = JSON.parse(s.getItem(KEY_PREFIX + token) ?? 'null'); } catch { return null; }
  if (!entry || typeof entry !== 'object') return null;
  if (!isSafeInternalPath(entry.path)) return null;
  if (typeof entry.ts !== 'number' || now - entry.ts > TTL_MS) return null;
  // Phase 3 (REV-052): only the authenticated context that wrote it may restore it.
  const b = currentBinding();
  if (!b || entry.b !== b) return null;
  const view = entry.view && typeof entry.view === 'object' && !Array.isArray(entry.view) ? entry.view : undefined;
  return { path: entry.path, view, ts: entry.ts, b };
}

/**
 * Drop every stored context of this tab. Called when the session ends
 * (logout, failed refresh) and after a tenant switch, so a later session or
 * another tenant never restores this one's origin, search terms or filters
 * (BD-18: no stale cross-tenant state after a tenant switch or logout).
 */
export function clearNavContexts(): void {
  const s = storage();
  if (!s) return;
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key && key.startsWith(KEY_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try { s.removeItem(key); } catch { /* storage disabled */ }
  }
}

/** `?from=<token>` (or '' without a token), for document page links. */
export function navContextQuery(token: string | null | undefined): string {
  return isNavToken(token) ? `?${NAV_CONTEXT_PARAM}=${token}` : '';
}

/** The pathname part of an internal route (for "is this my own context" checks). */
export function pathnameOf(path: string): string {
  return path.split(/[?#]/, 1)[0];
}
