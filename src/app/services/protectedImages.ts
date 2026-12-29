// Phase 1.2 (BD-46, approved 2026-12-04): personal images are private.
//
// Employee / applicant / candidate photos, user avatars and draft photos are
// no longer reachable by a public URL, and API responses no longer contain a
// locator for them (BD-47: `hasPhoto` instead of `photoUrl`). The browser
// asks the authenticated image route for the bytes with the normal Bearer
// session (apiFetch) and shows them through a `blob:` object URL.
//
//   - Cached per session (user + tenant + session id): a logout, an idle
//     logout or a tenant switch drops and revokes every cached image, so a
//     later user of the same browser never sees the previous session's
//     images.
//   - A missing / refused image (404 IMAGE.NOT_FOUND, 403) resolves to null:
//     callers show their existing placeholder (initials / icon).
//   - Only raster image types are turned into object URLs.
import { useEffect, useState } from 'react';
import { apiFetch, currentSessionContext, onSessionCleared } from './api';

export type PersonalImageRef =
  | { kind: 'employee'; id: string }
  | { kind: 'applicant'; id: string }
  | { kind: 'user'; id: string }
  | { kind: 'draft' };

const enc = encodeURIComponent;

export function personalImagePath(ref: PersonalImageRef): string {
  switch (ref.kind) {
    case 'employee': return `/employees/${enc(ref.id)}/photo`;
    case 'applicant': return `/applicants/${enc(ref.id)}/photo`;
    case 'user': return `/users/${enc(ref.id)}/avatar`;
    case 'draft': return '/application-drafts/mine/photo';
  }
}

const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/i;

let cacheSession = '';
const cache = new Map<string, Promise<string | null>>();
const resolved = new Map<string, string>();
const listeners = new Set<() => void>();

function sessionKey(): string {
  const c = currentSessionContext();
  return c ? `${c.userId}|${c.tenantId ?? ''}|${c.sid}` : '';
}

/** Drop and revoke every cached image (logout, session or tenant change). */
export function clearProtectedImageCache(): void {
  for (const url of resolved.values()) URL.revokeObjectURL(url);
  resolved.clear();
  cache.clear();
  cacheSession = '';
  for (const fn of listeners) fn();
}

onSessionCleared(clearProtectedImageCache);

function ensureSession(): string {
  const key = sessionKey();
  if (key !== cacheSession) {
    clearProtectedImageCache();
    cacheSession = key;
  }
  return key;
}

/** Forget one image (after an upload / removal), so the next render refetches it. */
export function invalidateProtectedImage(ref: PersonalImageRef): void {
  const path = personalImagePath(ref);
  const url = resolved.get(path);
  if (url) URL.revokeObjectURL(url);
  resolved.delete(path);
  cache.delete(path);
  for (const fn of listeners) fn();
}

/** Object URL of a personal image, or null when it is missing / not allowed. */
export function getProtectedImageUrl(ref: PersonalImageRef): Promise<string | null> {
  const session = ensureSession();
  if (!session) return Promise.resolve(null);
  const path = personalImagePath(ref);
  const hit = cache.get(path);
  if (hit) return hit;
  const p = apiFetch<{ blob: Blob; contentType: string }>(path, { method: 'GET' }, false, null, 'blob')
    .then((res) => {
      const mime = (res.contentType || '').split(';')[0].trim();
      if (!IMAGE_MIME.test(mime) || session !== sessionKey()) return null;
      const url = URL.createObjectURL(new Blob([res.blob], { type: mime }));
      resolved.set(path, url);
      return url;
    })
    .catch(() => null);
  cache.set(path, p);
  return p;
}

/**
 * React hook: the object URL of a personal image, or null (placeholder).
 * Pass `null` (or `has = false`, e.g. `!entity.hasPhoto`) to skip the request.
 */
export function useProtectedImage(ref: PersonalImageRef | null, has: boolean = true): string | null {
  const key = ref && has ? personalImagePath(ref) : '';
  const [url, setUrl] = useState<string | null>(() => (key ? resolved.get(key) ?? null : null));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => { listeners.delete(bump); };
  }, []);
  useEffect(() => {
    let alive = true;
    if (!ref || !has) { setUrl(null); return; }
    getProtectedImageUrl(ref).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
  return url;
}

/** A data: URL of a personal image (for PDF generation), or null. */
export async function protectedImageDataUrl(ref: PersonalImageRef): Promise<string | null> {
  try {
    const res = await apiFetch<{ blob: Blob; contentType: string }>(personalImagePath(ref), { method: 'GET' }, false, null, 'blob');
    const mime = (res.contentType || '').split(';')[0].trim();
    if (!IMAGE_MIME.test(mime)) return null;
    return await new Promise<string | null>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(res.blob);
    });
  } catch {
    return null;
  }
}
