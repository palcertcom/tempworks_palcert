/**
 * Phase 1.1-C (SEC-15) — server-issued capability for the public
 * application document upload.
 *
 * The public /apply flow creates the applicant (POST /applicants/public/submit)
 * and then uploads the photo and documents (POST /documents/public/upload).
 * The upload used to be authorised by the client-supplied applicant id alone.
 * Now the submit response carries a short-lived token that is bound to that
 * ONE applicant id; the upload must present it. No schema change: the token
 * is stateless and verified with a MAC.
 *
 *   token = "v1." + exp + "." + base64url(HMAC-SHA256(K, "v1|" + applicantId + "|" + exp))
 *   K     = HMAC-SHA256(JWT_REFRESH_DIGEST_SECRET, "tw:public-application-upload:v1")
 *           (a purpose-separated subkey of an existing, validated server
 *           secret; no new secret to provision)
 *   exp   = issue time + PUBLIC_APPLICATION_UPLOAD_TTL_MS (default 2 h,
 *           maximum 24 h)
 *
 * Limits: the token cannot be revoked before it expires; anyone holding it
 * can add files to that one applicant until then (the submitter's browser
 * holds it in memory only). The number of documents added through the
 * public path per applicant is capped (PUBLIC_APPLICATION_MAX_UPLOADS,
 * default 30).
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { getAuthConfig } from '../auth/auth-config';

const PURPOSE = 'tw:public-application-upload:v1';
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

function subkey(): Buffer {
  return createHmac('sha256', getAuthConfig().refreshDigestSecret).update(PURPOSE).digest();
}

function ttlMs(): number {
  const n = Number(process.env.PUBLIC_APPLICATION_UPLOAD_TTL_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_TTL_MS) : DEFAULT_TTL_MS;
}

export function publicApplicationMaxUploads(): number {
  const n = Number(process.env.PUBLIC_APPLICATION_MAX_UPLOADS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 30;
}

function mac(applicantId: string, exp: number): string {
  return createHmac('sha256', subkey()).update(`v1|${applicantId}|${exp}`).digest('base64url');
}

export function issuePublicUploadToken(applicantId: string, now = Date.now()): { uploadToken: string; uploadTokenExpiresAt: string } {
  const exp = Math.floor((now + ttlMs()) / 1000);
  return { uploadToken: `v1.${exp}.${mac(applicantId, exp)}`, uploadTokenExpiresAt: new Date(exp * 1000).toISOString() };
}

/** True only for an unexpired token issued for exactly this applicant id. */
export function verifyPublicUploadToken(token: string | null | undefined, applicantId: string, now = Date.now()): boolean {
  if (typeof token !== 'string' || token.length > 200 || !applicantId) return false;
  const m = /^v1\.(\d{9,11})\.([A-Za-z0-9_-]{43})$/.exec(token.trim());
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isSafeInteger(exp) || exp * 1000 <= now || exp * 1000 > now + MAX_TTL_MS + 60_000) return false;
  const expected = Buffer.from(mac(applicantId, exp));
  const given = Buffer.from(m[2]);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
