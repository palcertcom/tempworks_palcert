/**
 * Phase 1.2 (REV-034): the real content type of an uploaded file, from its
 * leading bytes ("magic bytes"). The multipart Content-Type and the file
 * name are client-controlled; a public upload is accepted only when the
 * bytes really are the declared kind of file.
 *
 * Recognised: PDF, JPEG, PNG, GIF, WebP, legacy Word (OLE compound file) and
 * Office Open XML (ZIP container). Anything else is `null`.
 */
export type SniffedType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'ole' | 'zip';

export function sniffContent(buf: Buffer | null | undefined): SniffedType | null {
  if (!buf || buf.length < 4) return null;
  const at = (i: number, bytes: number[]) => bytes.every((b, k) => buf[i + k] === b);
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (buf.length >= 8 && at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (buf.subarray(0, 6).toString('latin1') === 'GIF87a' || buf.subarray(0, 6).toString('latin1') === 'GIF89a') return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 8 && at(0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  if (at(0, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  return null;
}

const DECLARED_TO_SNIFFED: Readonly<Record<string, SniffedType>> = Object.freeze({
  'application/pdf': 'application/pdf',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/png': 'image/png',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'application/msword': 'ole',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'zip',
});

/** True when the bytes are the declared type (unknown declared types are refused). */
export function contentMatchesDeclared(buf: Buffer | null | undefined, declaredMime: string | null | undefined): boolean {
  const want = DECLARED_TO_SNIFFED[(declaredMime ?? '').toLowerCase().split(';')[0].trim()];
  return !!want && sniffContent(buf) === want;
}

/** The canonical image MIME of `buf` when it is a JPEG or PNG photo, else null. */
export function photoMimeOf(buf: Buffer | null | undefined): 'image/jpeg' | 'image/png' | null {
  const s = sniffContent(buf);
  return s === 'image/jpeg' || s === 'image/png' ? s : null;
}
