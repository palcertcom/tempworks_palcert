import { ConflictException } from '@nestjs/common';

/**
 * Doc 100 (F-3): a refused change because of a foreign key is a business
 * conflict (HTTP 409 with a localized code), never an HTTP 500 and never
 * the database message (constraint names, SQL, values).
 *
 * Recognised, and only these:
 *  - Prisma P2003 (foreign key constraint failed, model API);
 *  - Prisma P2010 (raw query) or a driver-adapter error whose original
 *    SQLSTATE is 23503 (foreign_key_violation) or 23001 (restrict_violation —
 *    PostgreSQL raises it for ON DELETE RESTRICT);
 *  - a node-postgres DatabaseError with one of those SQLSTATEs.
 * Every other database failure is left as it is (not a 409).
 */
const FK_SQLSTATES = new Set(['23503', '23001']);

export const REFERENCED_RECORDS_CODE = 'GENERIC.REFERENCED_RECORDS';

export function foreignKeyViolationOf(err: unknown): 'P2003' | '23503' | '23001' | null {
  const e = err as any;
  if (!e || typeof e !== 'object') return null;
  if (e.code === 'P2003') return 'P2003';
  const adapter = e.meta?.driverAdapterError ?? (e.name === 'DriverAdapterError' ? e : null);
  const original = adapter?.cause?.originalCode;
  if (adapter && FK_SQLSTATES.has(String(original))) return String(original) as '23503' | '23001';
  // node-postgres DatabaseError (raw pg clients): SQLSTATE in `code`, with a `severity`.
  if (typeof e.code === 'string' && FK_SQLSTATES.has(e.code) && typeof e.severity === 'string') return e.code as '23503' | '23001';
  return null;
}

export function referencedRecordsConflict(): ConflictException {
  return new ConflictException({
    code: REFERENCED_RECORDS_CODE,
    message: 'This change conflicts with related records: other records still depend on this one, or a record it refers to no longer exists. Nothing was changed.',
  });
}
