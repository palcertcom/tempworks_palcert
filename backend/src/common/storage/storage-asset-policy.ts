/**
 * Phase 1.1-C (REV-026 / SEC-16): the storage asset policy.
 *
 * Every stored object belongs to exactly one asset class. The class is
 * derived ONLY from the server-built object key (`<keyPrefix>/<uuid>.<ext>`,
 * StorageService.buildKey). No request field, header or client value can
 * choose it, so clients cannot select storage visibility.
 *
 *   confidential    business and personal documents: employee / candidate /
 *                   agency / attendance documents (passports, residence
 *                   permits, contracts, termination letters, proof files),
 *                   finance attachments, vehicle documents, work-history and
 *                   profile-note attachments, application-draft documents.
 *                   Stored PRIVATE. Served only through authenticated,
 *                   authorised API routes (never by a public URL, never by
 *                   the static /uploads route).
 *   personal-image  profile photographs (employee, applicant, candidate,
 *                   application-draft) and user avatars, including the
 *                   historical local `avatars/` path. Personal data (BD-46,
 *                   approved 2026-12-04): stored PRIVATE, never served by the
 *                   static route, retrieved only through authenticated,
 *                   authorised image routes (the SPA renders them from Blob
 *                   URLs and shows a placeholder when unavailable).
 *   public-asset    intentionally public branding: agency logos and tenant /
 *                   system branding (shown before sign-in). Public-read by
 *                   design.
 *
 * An unrecognised key is treated as CONFIDENTIAL (fail closed): it is
 * written private and is never served by the static route.
 */
export type StorageAssetClass = 'confidential' | 'personal-image' | 'public-asset';

const SEG = '[^/]+';

const PUBLIC_ASSET_KEYS: RegExp[] = [
  new RegExp(`^agencies/${SEG}/logos/${SEG}$`),
  new RegExp(`^tenants/${SEG}/branding/${SEG}$`),
  new RegExp(`^settings/branding/${SEG}$`),
];

const PERSONAL_IMAGE_KEYS: RegExp[] = [
  new RegExp(`^users/${SEG}/avatars/${SEG}$`),
  new RegExp(`^employees/${SEG}/photos/${SEG}$`),
  new RegExp(`^applicants/${SEG}/photos/${SEG}$`),
  new RegExp(`^application-drafts/${SEG}/photo/${SEG}$`),
  // Historical local avatars (main.ts kept `uploads/avatars` for them).
  new RegExp(`^avatars/${SEG}$`),
];

/** Known confidential prefixes. They are listed for the inventory report;
 * classification is fail-closed either way. */
export const CONFIDENTIAL_KEY_PREFIXES: readonly string[] = [
  'documents/',
  'finance/',
  'vehicles/',
  'profile-notes/',
  'employees/*/work-history/',
  'application-drafts/*/docs/',
];

const CONFIDENTIAL_KEYS: RegExp[] = [
  /^documents\//,
  /^finance\//,
  /^vehicles\//,
  /^profile-notes\//,
  new RegExp(`^employees/${SEG}/work-history/`),
  new RegExp(`^application-drafts/${SEG}/docs/`),
];

/** True when the key matches a known confidential prefix (inventory only). */
export function isKnownConfidentialKey(key: string): boolean {
  return CONFIDENTIAL_KEYS.some((r) => r.test(key));
}

function wellFormed(key: string): boolean {
  if (!key || key.length > 1024 || key.includes('\0') || key.includes('\\')) return false;
  return !key.split('/').some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'));
}

/** The asset class of an object key. Malformed or unknown keys → confidential. */
export function classifyStorageKey(key: string): StorageAssetClass {
  const k = (key ?? '').replace(/^\/+/, '');
  if (!wellFormed(k)) return 'confidential';
  if (PUBLIC_ASSET_KEYS.some((r) => r.test(k))) return 'public-asset';
  if (PERSONAL_IMAGE_KEYS.some((r) => r.test(k))) return 'personal-image';
  return 'confidential';
}

/**
 * The object ACL written for a NEW object of a class. Only approved public
 * assets (logos, branding) are public-read; confidential documents and
 * personal images (BD-46) are private. Existing objects are not touched:
 * no production ACL is changed by this code (doc 32).
 */
export function aclForClass(cls: StorageAssetClass): 'private' | 'public-read' {
  return cls === 'public-asset' ? 'public-read' : 'private';
}

/**
 * Whether the unauthenticated static `/uploads/<path>` route may serve
 * `path`. Only approved public assets (logos, branding) are served there.
 * Confidential documents, personal images (BD-46: including historical
 * avatar and photo paths) and unrecognised files are not, whatever their
 * name: authorised API routes read them through StorageService.readStoredFile.
 */
export function isStaticallyServable(relPath: string): boolean {
  let p: string;
  try { p = decodeURIComponent(relPath ?? ''); } catch { return false; }
  p = p.replace(/^\/+/, '');
  if (!wellFormed(p)) return false;
  return classifyStorageKey(p) === 'public-asset';
}
