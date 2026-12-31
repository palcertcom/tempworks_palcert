// Phase 1.1-C (REV-026 / SEC-16): authorised access to confidential files.
//
// Confidential files (documents, attachments) are PRIVATE in storage. The
// browser never receives a storage URL for them: it asks the API for the
// bytes with the normal Bearer session (apiFetch: preemptive refresh, 401
// retry within the same session, responses of a replaced session dropped).
// Each call is authorised by the server; nothing is cached.
//
// Bytes are shown through a short-lived `blob:` object URL. A blob URL runs
// with the APP's origin, so only inert types (PDF, raster images) are ever
// opened inline. Everything else is downloaded, never rendered (an HTML or
// SVG file could otherwise run script with access to the session).
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { apiFetch, currentSessionContext, onSessionTokensChanged } from './api';
import { apiError } from '../../i18n/apiError';

export type ProtectedFileRef =
  | { kind: 'document'; id: string }
  | { kind: 'finance-attachment'; recordId: string; attachmentId: string }
  | { kind: 'vehicle-document'; vehicleId: string; documentId: string }
  | { kind: 'work-history-attachment'; employeeId: string; entryId: string; attachmentId: string }
  | { kind: 'profile-note-attachment'; attachmentId: string };

const enc = encodeURIComponent;

export function protectedFilePath(ref: ProtectedFileRef): string {
  switch (ref.kind) {
    case 'document': return `/documents/${enc(ref.id)}/file`;
    case 'finance-attachment': return `/finance/${enc(ref.recordId)}/attachments/${enc(ref.attachmentId)}/file`;
    case 'vehicle-document': return `/vehicles/${enc(ref.vehicleId)}/documents/${enc(ref.documentId)}/file`;
    case 'work-history-attachment':
      return `/employees/${enc(ref.employeeId)}/work-history/${enc(ref.entryId)}/attachments/${enc(ref.attachmentId)}/file`;
    case 'profile-note-attachment': return `/profile-notes/attachments/${enc(ref.attachmentId)}/file`;
  }
}

const INLINE_SAFE = /^(application\/pdf|image\/(png|jpeg|gif|webp|bmp))$/i;

export function isInlineSafe(mime: string | null | undefined): boolean {
  return INLINE_SAFE.test((mime ?? '').split(';')[0].trim());
}

function filenameFrom(disposition: string, fallback: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star) { try { return decodeURIComponent(star[1].trim()); } catch { /* fall through */ } }
  const plain = /filename="([^"]*)"/i.exec(disposition);
  return (plain?.[1] || fallback || 'file').trim();
}

// During a rolling update the API may still send a display title, or a
// proxy may hide Content-Disposition. Never use a free-text title as a
// document filename. The public document id is stable across retries.
const DOCUMENT_EXTENSION = new Map([
  ['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'],
  ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/bmp', 'bmp'],
  ['application/msword', 'doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['text/plain', 'txt'], ['text/csv', 'csv'],
]);

function documentFilename(id: string, disposition: string, mime: string): string {
  const name = filenameFrom(disposition, '');
  if (/^(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|document)\.(?:pdf|jpe?g|png|webp|gif|bmp|docx?|xlsx?|txt|csv|bin)$/i.test(name)) {
    return name;
  }
  const base = /^[a-z0-9_-]{1,64}$/i.test(id) ? id : 'document';
  return `${base}.${DOCUMENT_EXTENSION.get(mime.toLowerCase()) ?? 'bin'}`;
}

export interface ProtectedFile { blob: Blob; mime: string; filename: string }

/** Fetch an authorised file. Throws the usual ApiError on 401/403/404. */
export async function fetchProtectedFile(ref: ProtectedFileRef, fallbackName = 'file'): Promise<ProtectedFile> {
  const res = await apiFetch<{ blob: Blob; contentType: string; disposition: string }>(
    protectedFilePath(ref), { method: 'GET' }, false, null, 'blob',
  );
  const mime = (res.contentType || '').split(';')[0].trim();
  const filename = ref.kind === 'document'
    ? documentFilename(ref.id, res.disposition, mime)
    : filenameFrom(res.disposition, fallbackName);
  return { blob: res.blob, mime, filename };
}

/** An object URL that is safe to render: inert types keep their MIME, anything else becomes a download. */
function objectUrl(file: ProtectedFile, inline: boolean): string {
  const type = inline && isInlineSafe(file.mime) ? file.mime : 'application/octet-stream';
  return URL.createObjectURL(new Blob([file.blob], { type }));
}

function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Open (PDF / image, in a new tab) or download (anything else, or when
 * `download` is set) an authorised file. The tab is opened synchronously
 * so popup blockers allow it, then pointed at the blob once it arrives.
 */
export async function openProtectedFile(
  ref: ProtectedFileRef,
  opts: { download?: boolean; filename?: string } = {},
): Promise<void> {
  const win = !opts.download && typeof window !== 'undefined' ? window.open('', '_blank') : null;
  try {
    const file = await fetchProtectedFile(ref, opts.filename);
    // As with the November <a download>, use the file response name. A
    // document title (e.g. "Employment Contract") is not a filename.
    const name = ref.kind === 'document' ? file.filename : opts.filename || file.filename;
    const inline = !opts.download && isInlineSafe(file.mime);
    const url = objectUrl(file, inline);
    if (inline && win) {
      try { win.opener = null; } catch { /* ignore */ }
      win.location.href = url;
    } else {
      win?.close();
      triggerDownload(url, name);
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    win?.close();
    throw err;
  }
}

function sessionKeyNow(): string {
  const c = currentSessionContext();
  return c ? `${c.userId}|${c.tenantId ?? ''}|${c.sid}` : '';
}

/**
 * Phase 3 (TW-004): the authenticated context (user, tenant, session id) as
 * a render key; '' when signed out. Changes on login / logout / tenant
 * switch in this tab and, via the 'storage' event, in other tabs. A token
 * refresh keeps the session id and therefore the key.
 */
export function useSessionKey(): string {
  const [key, setKey] = useState(sessionKeyNow);
  useEffect(() => {
    const update = () => setKey(sessionKeyNow());
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === 'access_token') update(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', update);
    const off = onSessionTokensChanged(update);
    update();
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', update);
      off();
    };
  }, []);
  return key;
}

/**
 * Preview hook: an object URL for an authorised file (PDF / image only; any
 * other type yields `url: null` and `inlineSafe: false`). Revoked on change
 * and unmount. Phase 3 (TW-004): also revoked — and fetched again under the
 * new session, if any — when the user, tenant or session changes, so a
 * preview of the previous identity or tenant never stays on screen.
 */
export function useProtectedFileUrl(ref: ProtectedFileRef | null): {
  pdf?: Blob; url: string | null; mime: string | null; inlineSafe: boolean; loading: boolean; error: unknown;
} {
  const session = useSessionKey();
  const key = ref && session ? `${protectedFilePath(ref)}#${session}` : '';
  const [state, setState] = useState<{ key?: string; pdf?: Blob; url: string | null; mime: string | null; loading: boolean; error: unknown }>(
    { url: null, mime: null, loading: !!ref, error: null },
  );
  useEffect(() => {
    if (!ref || !session) { setState({ url: null, mime: null, loading: false, error: null }); return; }
    let cancelled = false;
    let created: string | null = null;
    setState({ url: null, mime: null, loading: true, error: null });
    fetchProtectedFile(ref)
      .then((file) => {
        if (cancelled) return;
        if (isInlineSafe(file.mime)) created = objectUrl(file, true);
        setState({ key, pdf: file.mime === 'application/pdf' ? file.blob : undefined, url: created, mime: file.mime, loading: false, error: null });
      })
      .catch((error) => { if (!cancelled) setState({ url: null, mime: null, loading: false, error }); });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // A tenant or identity switch must synchronously hide the preceding file.
  if (state.url && state.key !== key) return { url: null, mime: null, inlineSafe: false, loading: !!key, error: null };
  return { ...state, inlineSafe: isInlineSafe(state.mime) };
}

/** UI action: open or download an authorised file; failures become a toast. */
export function openProtectedFileOrToast(
  ref: ProtectedFileRef,
  opts: { download?: boolean; filename?: string } = {},
): void {
  openProtectedFile(ref, opts).catch((e) => toast.error(apiError(e)));
}

/** UI action: download a confidential document by id (never by its stored locator). */
export function downloadProtectedDocument(doc: { id: string; name?: string | null }): void {
  openProtectedFileOrToast({ kind: 'document', id: doc.id }, { download: true, filename: doc.name ?? undefined });
}
