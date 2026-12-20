import type { Response } from 'express';

/**
 * Phase 1.1-C (REV-026 / SEC-16): the one way an authorised route sends
 * confidential file bytes.
 *
 * - `Cache-Control: private, no-store`: no shared or browser cache keeps a
 *   copy after the response (revocation takes effect on the next request).
 * - `X-Content-Type-Options: nosniff` and a sandboxing CSP: a stored HTML or
 *   SVG file cannot run script on the API origin even if opened directly.
 * - `Content-Disposition`: an RFC 6266 / 5987 filename, never the stored
 *   locator.
 */
export interface StoredFilePayload {
  buffer: Buffer;
  mimeType?: string | null;
  name?: string | null;
}

/** Types a browser may render inline. Everything else is sent as an attachment. */
const INLINE_SAFE = /^(application\/pdf|image\/(png|jpeg|gif|webp|bmp))$/i;

export function isInlineSafeMime(mime: string | null | undefined): boolean {
  return INLINE_SAFE.test((mime ?? '').trim());
}

export function contentDisposition(kind: 'inline' | 'attachment', name: string | null | undefined): string {
  const raw = (name ?? '').toString().replace(/[\r\n"\\]/g, '').trim() || 'file';
  const ascii = raw.replace(/[^\x20-\x7e]/g, '_').slice(0, 150);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(raw).slice(0, 600)}`;
}

export function applyPrivateFileHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
}

export function sendStoredFile(res: Response, file: StoredFilePayload, mode: 'inline' | 'attachment' = 'inline'): void {
  const mime = (file.mimeType ?? '').trim() || 'application/octet-stream';
  const kind = mode === 'inline' && isInlineSafeMime(mime) ? 'inline' : 'attachment';
  applyPrivateFileHeaders(res);
  const active = /(html|svg|xml|javascript|ecmascript)/i.test(mime);
  res.setHeader('Content-Type', active ? 'application/octet-stream' : mime);
  res.setHeader('Content-Disposition', contentDisposition(kind, file.name));
  res.setHeader('Content-Length', file.buffer.length);
  res.end(file.buffer);
}

const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv',
};

/** Best-effort MIME for rows that never stored one (vehicle documents). */
export function mimeFromName(...names: Array<string | null | undefined>): string {
  for (const n of names) {
    const m = /\.([a-z0-9]{1,8})(?:$|[?#])/i.exec(n ?? '');
    if (m && EXT_MIME[m[1].toLowerCase()]) return EXT_MIME[m[1].toLowerCase()];
  }
  return 'application/octet-stream';
}
