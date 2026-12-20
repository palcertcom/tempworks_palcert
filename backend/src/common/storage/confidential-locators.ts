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

/**
 * Approved public-asset fields (BD-47 keeps public logos). Phase 1.3
 * (REV-040): the value is kept only when it really references an approved
 * public asset (or is not a storage locator at all); a confidential or
 * personal-image locator stored in a logo field is removed like any other.
 */
export const PUBLIC_LOCATOR_KEYS: ReadonlySet<string> = new Set(['logoUrl']);

const MAX_DEPTH = 32;

/** Server-built key prefixes (bare keys, without `/uploads/` or a host). */
const KEY_PREFIXES = '(?:documents|finance|vehicles|profile-notes|employees|applicants|users|application-drafts|avatars|attendance|contracts|agencies|tenants|settings|logos|branding|uploads)';
const BARE_KEY_RE = new RegExp(`^${KEY_PREFIXES}/[A-Za-z0-9._\\-/]+\\.[A-Za-z0-9]{1,10}$`);
/**
 * Phase 1.3 (REV-040): object-storage hosts recognised even when they are
 * not configured as a storage base — historical or unknown buckets of the
 * S3-compatible providers in use (DigitalOcean Spaces, its CDN, AWS S3).
 */
const PROVIDER_HOST_RE = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:digitaloceanspaces\.com|amazonaws\.com)(?::\d+)?\//i;

function storageBases(): string[] {
  return [process.env.DO_SPACES_PUBLIC_URL, ...(process.env.STORAGE_LEGACY_PUBLIC_URLS || '').split(',')]
    .map((b) => (b || '').trim().replace(/\/+$/, ''))
    .filter((b) => /^https?:\/\/[^/?#]+/i.test(b));
}

const stripQuery = (v: string) => v.split(/[?#]/)[0];

/** The storage key of `value` when it is a storage locator, else null. */
export function storageKeyOfLocator(value: string, bases: string[] = storageBases()): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const v = value.trim();
  if (v.startsWith('/uploads/')) return stripQuery(v.slice('/uploads/'.length));
  if (v.startsWith('uploads/')) return stripQuery(v.slice('uploads/'.length));
  for (const b of bases) {
    if (v.startsWith(b + '/')) return stripQuery(v.slice(b.length + 1));
  }
  const host = PROVIDER_HOST_RE.exec(v);
  if (host) return stripQuery(v.slice(host[0].length));
  if (BARE_KEY_RE.test(v)) return v;
  return null;
}

/**
 * Public only when the key (or, for a path-style provider URL, the key
 * after the bucket segment) classifies as an approved public asset.
 * Anything unrecognised is confidential (fail closed).
 */
function isPublicKey(key: string): boolean {
  if (classifyStorageKey(key) === 'public-asset') return true;
  const slash = key.indexOf('/');
  return slash > 0 && classifyStorageKey(key.slice(slash + 1)) === 'public-asset';
}

/** True for a locator whose object is not an approved public asset. */
export function isConfidentialLocator(value: unknown, bases: string[] = storageBases()): boolean {
  if (typeof value !== 'string') return false;
  const key = storageKeyOfLocator(value, bases);
  return key !== null && !isPublicKey(key);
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

// ── Free text (REV-040) ─────────────────────────────────────────────────────

const LOCATOR_IN_TEXT_RE = new RegExp(
  [
    String.raw`https?:\/\/[^\s"'<>()\\]+`,                    // any URL (classified below)
    String.raw`\/?uploads\/[^\s"'<>()\\]+`,                    // /uploads/… or uploads/…
    String.raw`\b${KEY_PREFIXES}\/[A-Za-z0-9._\-/]+\.[A-Za-z0-9]{1,10}\b`, // bare server-built keys
  ].join('|'),
  'gi',
);

/** Cheap pre-check before the regex pass. */
function mayContainLocator(text: string, bases: string[]): boolean {
  return text.includes('/') && (
    text.includes('uploads/') || /digitaloceanspaces\.com|amazonaws\.com/i.test(text)
    || bases.some((b) => text.includes(b)) || new RegExp(`\\b${KEY_PREFIXES}/`).test(text)
  );
}

/**
 * Replace every CONFIDENTIAL storage locator embedded in free text (audit
 * details, notes, messages, serialised JSON strings) by `[file]`. Approved
 * public assets and non-storage URLs are left as they are.
 */
export function redactConfidentialLocatorsInText(text: string, bases: string[] = storageBases()): string {
  if (typeof text !== 'string' || !text || !mayContainLocator(text, bases)) return text;
  return text.replace(LOCATOR_IN_TEXT_RE, (m) => {
    // Trailing punctuation of a sentence is not part of the locator.
    const t = /[.,;:!?]+$/.exec(m);
    const core = t ? m.slice(0, -t[0].length) : m;
    const tail = t ? t[0] : '';
    const candidate = core.startsWith('uploads/') ? '/' + core : core;
    return isConfidentialLocator(candidate, bases) ? '[file]' + tail : m;
  });
}

/** Replace storage locators inside free text (error messages): every locator, public or not. */
export function redactLocatorsInText(text: string, bases: string[] = storageBases()): string {
  if (typeof text !== 'string' || !text) return text;
  let s = text.replace(/\/uploads\/[^\s"'<>)]+/g, '[file]');
  for (const b of bases) {
    s = s.split(b + '/').join('[storage]/');
  }
  s = s.replace(/\[storage\]\/[^\s"'<>)]+/g, '[file]');
  s = s.replace(/https?:\/\/(?:[a-z0-9-]+\.)*(?:digitaloceanspaces\.com|amazonaws\.com)(?::\d+)?\/[^\s"'<>)]+/gi, '[file]');
  // Bare server-built keys (`documents/<uuid>.pdf`, `employees/<id>/photos/…`).
  s = s.replace(new RegExp(`\\b${KEY_PREFIXES}\\/[A-Za-z0-9._\\-/]+\\.[A-Za-z0-9]{1,10}\\b`, 'g'), '[file]');
  return s;
}

/** True when a (serialisable) subtree contains any confidential locator. */
function subtreeHasLocator(value: unknown, bases: string[]): boolean {
  let text: string;
  try { text = JSON.stringify(value) ?? ''; } catch { return true; }
  return redactConfidentialLocatorsInText(text, bases) !== text;
}

/**
 * A copy of `value` without confidential locators. Arrays, plain objects and
 * record-like instances are walked; Dates, Decimals, Buffers, streams and
 * primitives are returned unchanged, except strings:
 *   - a string that IS a confidential locator is removed (object field:
 *     replaced by its has* flag; array element: dropped);
 *   - any other string has embedded confidential locators replaced by
 *     `[file]` (free text, audit details, serialised JSON).
 * Phase 1.3 (REV-040): beyond the depth limit a subtree is returned only if
 * it contains no confidential locator; otherwise it is replaced by null —
 * never returned unsanitised.
 */
export function sanitizeLocators<T>(value: T, bases: string[] = storageBases(), depth = 0): T {
  if (depth > MAX_DEPTH) return (subtreeHasLocator(value, bases) ? null : value) as T;
  if (typeof value === 'string') return redactConfidentialLocatorsInText(value, bases) as unknown as T;
  if (Array.isArray(value)) {
    return value
      .filter((v) => !(typeof v === 'string' && isConfidentialLocator(v, bases)))
      .map((v) => sanitizeLocators(v, bases, depth + 1)) as unknown as T;
  }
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
    if (typeof v === 'string' && isConfidentialLocator(v, bases)) {
      // Also for a public-asset key (logoUrl) holding a confidential locator.
      const f = flagFor(k);
      if (f) flags[f] = true;
      continue;
    }
    if (PUBLIC_LOCATOR_KEYS.has(k)) { out[k] = v; continue; }
    out[k] = sanitizeLocators(v, bases, depth + 1);
  }
  for (const [f, has] of Object.entries(flags)) {
    if (!(f in out)) out[f] = has;
  }
  return out as T;
}

/**
 * Phase 1.3 (REV-040): tabular export rows (CSV / Excel / PDF / Word): every
 * cell value goes through the same rule as a JSON response.
 */
export function sanitizeExportRows<T>(rows: T[]): T[] {
  return sanitizeLocators(rows);
}
