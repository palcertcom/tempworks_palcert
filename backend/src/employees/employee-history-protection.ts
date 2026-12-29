import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Doc 100 (F-2, approved with modification): an employee whose historical
 * employment records exist — attendance records (every status, absences and
 * leave included), employment contracts, financial records and transactions
 * (soft-deleted ones included) — is never permanently deleted. Soft delete and
 * archiving stay available; the records are kept.
 *
 * Concurrency: the check runs in the caller's transaction AFTER the employee
 * row is locked FOR UPDATE, and the delete follows in the same transaction.
 * A concurrent dependent cannot slip in between:
 *  - attendance_records / employment_contracts carry foreign keys to
 *    employees: their insert takes FOR KEY SHARE on the employee row, which
 *    conflicts with FOR UPDATE — it waits, then fails with a foreign-key
 *    error once the employee is gone, or is seen by this check if it
 *    committed first;
 *  - financial records have no foreign key (polymorphic entityId); every
 *    creation path locks the employee row FOR SHARE in its own transaction
 *    (finance-payroll-lock employeeOwners) and refuses a missing employee.
 */
export const EMPLOYEE_HISTORY_PROTECTED_CODE = 'EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY';

export interface EmployeeHistoryCounts { attendance: number; contracts: number; financial: number }

export function employeeHistoryProtectedError(counts: EmployeeHistoryCounts): ConflictException {
  return new ConflictException({
    code: EMPLOYEE_HISTORY_PROTECTED_CODE,
    message: 'This employee has historical employment records (attendance, contracts or financial records) and cannot be permanently deleted. Archive the employee instead; the records are kept.',
    params: { attendance: counts.attendance, contracts: counts.contracts, financial: counts.financial },
  });
}

const hasAny = (c: EmployeeHistoryCounts) => c.attendance > 0 || c.contracts > 0 || c.financial > 0;

/** Read-only counts (no lock) — for previews and reports only, never as the guard of a delete. */
export async function employeeHistoryCounts(db: any, employeeId: string): Promise<EmployeeHistoryCounts> {
  const rows: Array<{ attendance: number; contracts: number; financial: number }> = await db.$queryRaw(Prisma.sql`
    SELECT (SELECT count(*)::int FROM "attendance_records" WHERE "employeeId" = ${employeeId}) AS "attendance",
           (SELECT count(*)::int FROM "employment_contracts" WHERE "employeeId" = ${employeeId}) AS "contracts",
           (SELECT count(*)::int FROM "financial_records" WHERE "entityType" = 'EMPLOYEE' AND "entityId" = ${employeeId}) AS "financial"`);
  const r = rows[0];
  return { attendance: Number(r.attendance), contracts: Number(r.contracts), financial: Number(r.financial) };
}

export function hasProtectedHistory(c: EmployeeHistoryCounts): boolean { return hasAny(c); }

/**
 * Locks the employee row FOR UPDATE in `tx` and refuses (HTTP 409, localized
 * code) when protected history exists. Returns false when the employee does
 * not exist. Must be called inside the transaction that deletes the employee.
 */
export async function lockEmployeeForPermanentDelete(tx: any, employeeId: string): Promise<boolean> {
  const locked: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "employees" WHERE "id" = ${employeeId} FOR UPDATE`);
  if (!locked.length) return false;
  const counts = await employeeHistoryCounts(tx, employeeId);
  if (hasAny(counts)) throw employeeHistoryProtectedError(counts);
  return true;
}

/**
 * System Admin database cleanup: locks the tables whose rows hold protected
 * employee history (no concurrent insert, update or delete until the cleanup
 * transaction ends) and refuses when any employee would lose history. The
 * cleanup's deletes run in the same transaction.
 */
export async function lockAndAssertNoEmployeeHistory(tx: any): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SET LOCAL lock_timeout = '15s'`);
  await tx.$executeRaw(Prisma.sql`LOCK TABLE "employees", "attendance_records", "employment_contracts", "financial_records" IN SHARE ROW EXCLUSIVE MODE`);
  const rows: Array<{ attendance: number; contracts: number; financial: number }> = await tx.$queryRaw(Prisma.sql`
    SELECT (SELECT count(*)::int FROM "attendance_records" a WHERE EXISTS (SELECT 1 FROM "employees" e WHERE e."id" = a."employeeId")) AS "attendance",
           (SELECT count(*)::int FROM "employment_contracts" c WHERE EXISTS (SELECT 1 FROM "employees" e WHERE e."id" = c."employeeId")) AS "contracts",
           (SELECT count(*)::int FROM "financial_records" WHERE "entityType" = 'EMPLOYEE') AS "financial"`);
  const counts = { attendance: Number(rows[0].attendance), contracts: Number(rows[0].contracts), financial: Number(rows[0].financial) };
  if (hasAny(counts)) {
    throw new ConflictException({
      code: 'RECYCLE_BIN.CLEANUP_PROTECTED_HISTORY',
      message: 'The database cleanup was refused: employees have historical employment records (attendance, contracts or financial records), which are never deleted. Nothing was removed.',
      params: counts,
    });
  }
}
