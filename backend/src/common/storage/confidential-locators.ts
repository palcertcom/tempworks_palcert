import { classifyStorageKey } from './storage-asset-policy';

/**
 * Phase 1.2 (BD-47, approved 2026-12-04): API responses never contain the
 * stored locator of a confidential file or a personal image.
 *
 *   fileUrl   → hasFile    (documents, attachments, vehicle documents, …)
 *   photoUrl  → hasPhoto   (employees, applicants, candidates, users, drafts)
 *   avatarUrl → hasAvatar
 *
 * The database columns are unchanged; only the HTTP representation is. The
 * bytes are fetched through the authenticated file / image routes, keyed by
 * the record id. Approved public assets (logos, branding) keep their URL
 * (`logoUrl`, `branding.*`).
 *
 * Besides the named fields, any other string value that IS a storage
 * locator (a `/uploads/…` path or a URL under an approved storage base) is
 * removed unless its key classifies as a public asset — this covers nested
 * relations, audit payloads (`changes.photoUrl`, `oldValues.fileUrl`),
 * draft document entries (`url`) and any field added later.
 */
export const LOCATOR_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  fileUrl: 'hasFile',
  photoUrl: 'hasPhoto',
  avatarUrl: 'hasAvatar',
});

/** Approved public-asset fields: never altered (BD-47 keeps public logos). */
export const PUBLIC_LOCATOR_KEYS: ReadonlySet<string> = new Set(['logoUrl']);

const MAX_DEPTH = 32;

function storageBases(): string[] {
  return [process.env.DO_SPACES_PUBLIC_URL, ...(process.env.STORAGE_LEGACY_PUBLIC_URLS || '').split(',')]
    .map((b) => (b || '').trim().replace(/\/+$/, ''))
    .filter((b) => /^https?:\/\/[^/?#]+/i.test(b));
}

/** The storage key of `value` when it is a storage locator, else null. */
export function storageKeyOfLocator(value: string, bases: string[] = storageBases()): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  if (value.startsWith('/uploads/')) return value.slice('/uploads/'.length).split(/[?#]/)[0];
  for (const b of bases) {
    if (value.startsWith(b + '/')) return value.slice(b.length + 1).split(/[?#]/)[0];
  }
  return null;
}

/** True for a locator whose object is not an approved public asset. */
export function isConfidentialLocator(value: unknown, bases: string[] = storageBases()): boolean {
  if (typeof value !== 'string') return false;
  const key = storageKeyOfLocator(value, bases);
  return key !== null && classifyStorageKey(key) !== 'public-asset';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Objects serialised to JSON through their own enumerable properties —
 * plain objects AND record-like instances (ORM rows, proxies, DTO class
 * instances): JSON.stringify walks those the same way, so they must be
 * sanitised too. Values with their own serialisation (Date, Decimal via
 * toJSON, Buffer, typed arrays, Map/Set, streams, StreamableFile) are left
 * untouched.
 */
function isWalkableRecord(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  if (isPlainObject(v)) return true;
  const o = v as any;
  if (o instanceof Date || o instanceof RegExp || o instanceof Map || o instanceof Set || o instanceof Promise) return false;
  if (Buffer.isBuffer(o) || ArrayBuffer.isView(o) || o instanceof ArrayBuffer) return false;
  if (typeof o.toJSON === 'function') return false;
  if (typeof o.pipe === 'function' || typeof o.getStream === 'function') return false;
  return true;
}

function flagFor(key: string): string | null {
  if (LOCATOR_FLAGS[key]) return LOCATOR_FLAGS[key];
  if (key === 'url') return 'hasFile';
  const m = /^(.+)Url$/.exec(key);
  return m ? `has${m[1].charAt(0).toUpperCase()}${m[1].slice(1)}` : null;
}

/**
 * A copy of `value` without confidential locators. Arrays, plain objects and
 * record-like instances are walked; Dates, Decimals, Buffers, streams and
 * primitives are returned unchanged.
 */
export function sanitizeLocators<T>(value: T, bases: string[] = storageBases(), depth = 0): T {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeLocators(v, bases, depth + 1)) as unknown as T;
  if (!isWalkableRecord(value)) return value;
  const out: Record<string, unknown> = {};
  const flags: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value)) {
    if (LOCATOR_FLAGS[k]) {
      // Named locator fields are removed whatever they hold (even a value
      // that does not look like a locator): the flag says whether one exists.
      flags[LOCATOR_FLAGS[k]] = typeof v === 'string' ? v.trim() !== '' : v != null;
      continue;
    }
    if (PUBLIC_LOCATOR_KEYS.has(k)) { out[k] = v; continue; }
    if (typeof v === 'string' && isConfidentialLocator(v, bases)) {
      const f = flagFor(k);
      if (f) flags[f] = true;
      continue;
    }
    out[k] = sanitizeLocators(v, bases, depth + 1);
  }
  for (const [f, has] of Object.entries(flags)) {
    if (!(f in out)) out[f] = has;
  }
  return out as T;
}

/** Replace storage locators inside free text (error messages). */
export function redactLocatorsInText(text: string, bases: string[] = storageBases()): string {
  if (typeof text !== 'string' || !text) return text;
  let s = text.replace(/\/uploads\/[^\s"'<>)]+/g, '[file]');
  for (const b of bases) {
    s = s.split(b + '/').join('[storage]/');
  }
  s = s.replace(/\[storage\]\/[^\s"'<>)]+/g, '[file]');
  // Bare server-built keys (`documents/<uuid>.pdf`, `employees/<id>/photos/…`).
  s = s.replace(/\b(?:documents|finance|vehicles|profile-notes|employees|applicants|users|application-drafts|avatars)\/[A-Za-z0-9._\-/]+\.[A-Za-z0-9]{1,10}\b/g, '[file]');
  return s;
}
