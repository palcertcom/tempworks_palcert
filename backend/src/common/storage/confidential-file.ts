import { Logger, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { StorageService, StoredFileUnavailableError } from './storage.service';
import { DocumentAccessPolicy, documentPrincipal } from '../../documents/document-access.policy';

/**
 * Phase 1.1-C (REV-026 / SEC-16): helpers shared by the authorised
 * attachment file routes (finance, vehicles, work history, profile notes).
 *
 * All of them answer one generic 404 (`FILE.NOT_FOUND`), so a caller cannot
 * tell a foreign attachment from a missing one or from a file whose stored
 * locator was refused by the safe reader. The stored locator is never echoed.
 */
const logger = new Logger('ConfidentialFile');

export function fileNotFound(): NotFoundException {
  return new NotFoundException({ code: 'FILE.NOT_FOUND', message: 'File not found' });
}

/** Read a stored locator through the single safe reader (readStoredFile). */
export async function readConfidentialFile(storage: StorageService, ref: string | null | undefined, label: string): Promise<Buffer> {
  try {
    return await storage.readStoredFile(ref);
  } catch (err) {
    if (err instanceof StoredFileUnavailableError) {
      logger.warn(`${label}: stored file refused (${err.reason})`);
      throw fileNotFound();
    }
    throw err;
  }
}

/**
 * Owner-authoritative tenant gate for an attachment whose owner is an
 * employee or applicant: the owner must exist and belong to the caller's
 * SELECTED tenant (PlatformAdmin: any). Same rule as document access
 * (DocumentAccessPolicy.decideAttach). Throws the generic 404 otherwise.
 */
export async function assertOwnerInCallerScope(
  prisma: PrismaService, user: any, ownerType: 'EMPLOYEE' | 'APPLICANT', ownerId: string,
): Promise<void> {
  const policy = new DocumentAccessPolicy(prisma);
  try {
    await policy.assertCanAttach(documentPrincipal(user), ownerType, ownerId);
  } catch {
    throw fileNotFound();
  }
}
