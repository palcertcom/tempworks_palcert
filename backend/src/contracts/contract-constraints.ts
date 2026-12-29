import { ConflictException } from '@nestjs/common';

/**
 * Phase 7A (NC-07) — the database's second line of defence for TW-006.
 *
 * Migration `saas_tw006_contract_termination_document` adds
 *   CHECK ("terminationDocumentId" IS NULL OR "documentId" IS NULL
 *          OR "terminationDocumentId" <> "documentId")
 * so a contract can never name the same document as its contract document and
 * its termination document. The application refuses that state itself
 * (CONTRACT.DOCUMENT_IS_TERMINATION, and `endContract` never writes
 * `documentId`); if a regression ever let such a write reach the database,
 * the CHECK rejects it. That rejection must surface as a controlled,
 * localized 409 — not as an unexplained HTTP 500 — and the transaction it
 * belongs to is rolled back, so the original contract document is kept.
 */
export const TERMINATION_NOT_CONTRACT_DOC_CHECK = 'employment_contracts_termination_not_contract_doc_chk';

/** True when `e` is the CHECK violation above (Prisma known/unknown error or a raw pg error). */
export function isTerminationDocumentCheckViolation(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as any;
  const parts: string[] = [String(err.message ?? '')];
  for (const v of [err.meta, err.cause, err.meta?.driverAdapterError, err.meta?.driverAdapterError?.cause]) {
    if (v === undefined || v === null) continue;
    try { parts.push(typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* circular: ignore */ }
    if (typeof v === 'object' && typeof (v as any).constraint === 'string') parts.push((v as any).constraint);
  }
  if (typeof err.constraint === 'string') parts.push(err.constraint);
  return parts.some((p) => p.includes(TERMINATION_NOT_CONTRACT_DOC_CHECK));
}

export function terminationDocumentConflict(): ConflictException {
  return new ConflictException({
    code: 'CONTRACT.TERMINATION_DOCUMENT_CONFLICT',
    message: 'The contract document and the termination document must be different documents',
  });
}
