import { ConflictException, Logger } from '@nestjs/common';

/**
 * Doc 100 (F-7): backend freeze of permanent deletion and of the destructive
 * System Admin database cleanup, for the period up to the production cutover
 * (no new orphans while the approved exception set is being re-confirmed on
 * the final backup). Enforced in the services, not only in the UI.
 *
 *   TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS = true | 1   → frozen
 *   unset | '' | false | 0                                → not frozen (default)
 *   any other value                                       → frozen (fail closed)
 *
 * Shipped OFF. Turning it on is an operational step that needs its own
 * instruction (doc 100 §F-7); nothing in the release turns it on.
 * Soft delete, archiving and restore are not affected.
 */
export const FREEZE_ENV = 'TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS';
export const DESTRUCTIVE_OPERATIONS_FROZEN_CODE = 'GENERIC.DESTRUCTIVE_OPERATIONS_FROZEN';

const logger = new Logger('DestructiveOperationsFreeze');

export function destructiveOperationsFrozen(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[FREEZE_ENV];
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  if (v === '' || v === 'false' || v === '0') return false;
  if (v !== 'true' && v !== '1') logger.warn(`${FREEZE_ENV} has an unrecognised value; destructive operations are frozen (fail closed)`);
  return true;
}

/** Throws HTTP 409 (localized code) while the freeze is on. */
export function assertDestructiveOperationsAllowed(operation: 'permanent-delete' | 'database-cleanup', env: NodeJS.ProcessEnv = process.env): void {
  if (!destructiveOperationsFrozen(env)) return;
  throw new ConflictException({
    code: DESTRUCTIVE_OPERATIONS_FROZEN_CODE,
    message: 'Permanent deletion and database cleanup are temporarily disabled for a planned maintenance period. Archive the record instead, or try again after the maintenance period.',
    params: { operation },
  });
}
