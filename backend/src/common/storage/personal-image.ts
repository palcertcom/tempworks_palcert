import { Logger, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { StorageService, StoredFileUnavailableError } from './storage.service';
import { classifyStorageKey } from './storage-asset-policy';
import { storageKeyOfLocator } from './confidential-locators';
import { sendStoredFile } from './file-response';

/**
 * Phase 1.2 (BD-46, approved 2026-12-04): authenticated retrieval of
 * personal images (employee / applicant / candidate photos, user avatars,
 * application-draft photos).
 *
 * The route that calls `sendPersonalImage` has already authorised the caller
 * for the OWNER record (same rule as viewing that record). This helper then:
 *   - reads only a locator whose key is a personal image (or a historical
 *     flat image file under the local storage root) — never a confidential
 *     document, whatever the stored value says;
 *   - reads through the single safe reader (no arbitrary URL, no path
 *     traversal);
 *   - sends the bytes only if they ARE an image (magic bytes), with the MIME
 *     type taken from the content, `Cache-Control: private, no-store`,
 *     `nosniff` and a sandboxing CSP;
 *   - answers one generic 404 (IMAGE.NOT_FOUND) otherwise, so the SPA shows a
 *     placeholder and a caller cannot probe stored locators.
 */
const logger = new Logger('PersonalImage');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function imageNotFound(): NotFoundException {
  return new NotFoundException({ code: 'IMAGE.NOT_FOUND', message: 'Image not found' });
}

/** MIME type from the image's magic bytes; null when it is not a supported image. */
export function sniffImageMime(buf: Buffer | null | undefined): string | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  const head6 = buf.subarray(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const FLAT_IMAGE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(jpe?g|png|gif|webp)$/i;

/** True when `locator` may be read as a personal image. */
export function personalImageLocatorAllowed(storage: StorageService, locator: string | null | undefined): boolean {
  const value = (locator ?? '').trim();
  if (!value) return false;
  const key = storageKeyOfLocator(value, storage.approvedRemoteBases()) ?? storage.extractKeyFromUrl(value);
  if (!key) return false;
  if (classifyStorageKey(key) === 'personal-image') return true;
  // Historical flat files (`/uploads/<name>.<img>`) written before keys were
  // structured: allowed only as a local reference to an image file name; the
  // content check below still applies.
  return value.startsWith('/uploads/') && FLAT_IMAGE.test(key);
}

export async function sendPersonalImage(
  res: Response, storage: StorageService, locator: string | null | undefined, label: string,
): Promise<void> {
  if (!personalImageLocatorAllowed(storage, locator)) throw imageNotFound();
  let buffer: Buffer;
  try {
    buffer = await storage.readStoredFile(locator, { maxBytes: MAX_IMAGE_BYTES });
  } catch (err) {
    if (err instanceof StoredFileUnavailableError) {
      logger.warn(`${label}: stored image refused (${err.reason})`);
      throw imageNotFound();
    }
    throw err;
  }
  const mimeType = sniffImageMime(buffer);
  if (!mimeType) {
    logger.warn(`${label}: stored object is not an image`);
    throw imageNotFound();
  }
  sendStoredFile(res, { buffer, mimeType, name: 'photo' }, 'inline');
}
