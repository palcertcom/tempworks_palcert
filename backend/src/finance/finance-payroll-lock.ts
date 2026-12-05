/**
 * Phase 6 (BD-41-C) — payroll locks for financial mutations.
 *
 * Approved policy: a financial transaction that affects salaries is subject
 * to the employee's lock and to the tenant-wide lock of the employee's
 * company for the financial month concerned. Historical global locks are not
 * reinterpreted and no separate financial lock system exists: this module
 * reuses the SEC-35 / BD-41-B attendance lock rows, keys and lock order
 * (`attendance/payroll-lock.enforcement.ts`).
 *
 * Payroll impact. The finance model has no per-type payroll classification.
 * It defines payroll impact uniformly: an employee's balance is
 * SUM(companyDisbursedAmount) − SUM(deductions) and is recovered through
 * payroll deductions (payrollReference). Every financial record of an
 * EMPLOYEE is therefore treated as payroll-affecting, whatever its type —
 * the conservative reading of the ambiguity (a refusal, never a silent
 * bypass). Exempting any type would be a new classification and remains a
 * pending business decision (doc 64). Records of applicants (no payroll)
 * and agencies are not subject to payroll locks.
 *
 * Financial month. The record's transactionDate (stored as UTC midnight of
 * the entered calendar date, as attendance dates are) for creation,
 * modification and deletion — both the old and the new month when the date
 * changes; the deduction's deductionDate for a deduction (the payroll month
 * in which it is processed).
 *
 * Lock order (deadlock freedom, identical to attendance writes): the
 * tenant-month keys SHARED, months ascending, then the employee-month keys
 * SHARED, employees ascending and months ascending. Lock and unlock
 * operations take exactly one EXCLUSIVE key, so a financial write and a
 * concurrent lock change on the same month are strictly serialised. The
 * lock rows are read after the keys are held; a lookup failure refuses the
 * write (fail closed).
 *
 * Phase 7A (REV-072) — one documented order for every individual financial
 * write, all inside ONE transaction:
 *   1. the financial record row, FOR UPDATE (writes to an existing record:
 *      the record — dates, amounts, status — is RELOADED here, never taken
 *      from a read made before the transaction);
 *   2. the employee row, FOR SHARE (employeeOwners);
 *   3. the tenant-month keys, SHARED, months ascending;
 *   4. the employee-month keys, SHARED;
 *   5. then the data rows (deductions, attachments, the record itself).
 * Lock / unlock take one EXCLUSIVE key and no row of these tables; attendance
 * writes take keys then attendance rows; bulk creation takes employee rows
 * then keys and inserts new rows. No path takes these in the opposite order,
 * so no cycle is possible. Every date that decides a month must be present
 * and valid; a missing or invalid date is refused (FINANCE.DATE_REQUIRED /
 * FINANCE.INVALID_DATE), never silently skipped. A write that moves a date
 * is checked against BOTH the old and the new month.
 */
import { Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { employeeMonthLockKey } from '../attendance/attendance-lock.policy';
import { tenantMonthLockKey } from '../attendance/payroll-lock.enforcement';

const logger = new Logger('FinancePayrollLock');

export interface YearMonth { year: number; month: number }

export function monthOf(d: Date | string): YearMonth {
  const x = d instanceof Date ? d : new Date(d);
  return { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1 };
}

export function distinctYearMonths(list: YearMonth[]): YearMonth[] {
  const seen = new Map<string, YearMonth>();
  for (const m of list) {
    if (!Number.isInteger(m.year) || !Number.isInteger(m.month)) continue;
    seen.set(`${m.year}-${String(m.month).padStart(2, '0')}`, m);
  }
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}

export function financePeriodLockedError(year: number, month: number, scope: 'EMPLOYEE' | 'TENANT', employeeIds?: string[]): BadRequestException {
  return new BadRequestException({
    code: 'FINANCE.PERIOD_LOCKED',
    message: `Payroll period ${year}-${String(month).padStart(2, '0')} is locked; the financial change was not saved`,
    params: { year, month, scope, ...(employeeIds ? { employeeIds } : {}) },
  });
}

export function financeLockStateUnavailableError(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'FINANCE.LOCK_STATE_UNAVAILABLE',
    message: 'The payroll lock state could not be verified; the financial change was not saved. Try again shortly.',
  });
}

export interface EmployeeOwner {
  id: string;
  exists: boolean;
  deleted: boolean;
  /** Authoritative tenant: employees.tenantId, else its agency's tenant. */
  tenantId: string | null;
  /** The employee's own stamp and its agency's tenant disagree. */
  conflict: boolean;
  firstName?: string | null;
  lastName?: string | null;
  status?: string | null;
}

/**
 * Authoritative owners of employees (FOR SHARE of the employee rows when
 * `lock`): a concurrent re-assignment or deletion either commits first and
 * is seen here, or waits for this transaction.
 */
export async function employeeOwners(tx: any, ids: string[], lock: boolean): Promise<Map<string, EmployeeOwner>> {
  const out = new Map<string, EmployeeOwner>();
  if (!ids.length) return out;
  const sorted = [...new Set(ids)].sort();
  const rows: Array<{ id: string; tenantId: string | null; agencyTenantId: string | null; deletedAt: Date | null; firstName: string | null; lastName: string | null; status: string | null }> =
    await tx.$queryRaw(Prisma.sql`
      SELECT e."id", e."tenantId", g."tenantId" AS "agencyTenantId", e."deletedAt", e."firstName", e."lastName", e."status"::text AS "status"
        FROM "employees" e LEFT JOIN "agencies" g ON g."id" = e."agencyId"
       WHERE e."id" IN (${Prisma.join(sorted)})
       ORDER BY e."id"
       ${lock ? Prisma.sql`FOR SHARE OF e` : Prisma.empty}`);
  for (const id of sorted) out.set(id, { id, exists: false, deleted: false, tenantId: null, conflict: false });
  for (const r of rows) {
    const conflict = !!r.tenantId && !!r.agencyTenantId && r.tenantId !== r.agencyTenantId;
    out.set(r.id, {
      id: r.id, exists: true, deleted: !!r.deletedAt, tenantId: r.tenantId ?? r.agencyTenantId ?? null, conflict,
      firstName: r.firstName, lastName: r.lastName, status: r.status,
    });
  }
  return out;
}

async function advisoryShared(tx: any, key: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`);
}

/**
 * Take the shared payroll-lock keys of a financial write covering
 * `employeeIds` (all owned by `tenantId`) in `months`, in the documented
 * order: tenant-month keys, then employee-month keys (employees ascending).
 */
export async function takeFinanceKeys(tx: any, tenantId: string | null, employeeIds: string[], months: YearMonth[]): Promise<void> {
  const list = distinctYearMonths(months);
  if (tenantId) for (const m of list) await advisoryShared(tx, tenantMonthLockKey(tenantId, m.year, m.month));
  for (const e of [...new Set(employeeIds)].sort()) {
    for (const m of list) await advisoryShared(tx, employeeMonthLockKey(e, m.year, m.month));
  }
}

export interface LockFinding { year: number; month: number; scope: 'EMPLOYEE' | 'TENANT'; employeeIds: string[] }

/**
 * The payroll locks that protect (employees, months): an EMPLOYEE lock of
 * the employee (whatever its tenant stamp — BD-41-A), a TENANT lock of the
 * employees' authoritative tenant (BD-41-B). LEGACY_GLOBAL rows are not
 * enforced (BD-41 pending). Fail closed on a lookup error.
 */
export async function findFinanceLocks(db: any, tenantId: string | null, employeeIds: string[], months: YearMonth[]): Promise<LockFinding[]> {
  const list = distinctYearMonths(months);
  if (!list.length || !employeeIds.length) return [];
  const ids = [...new Set(employeeIds)].sort();
  let rows: Array<{ year: number; month: number; employeeId: string | null }>;
  try {
    rows = await db.$queryRaw(Prisma.sql`
      SELECT p."year", p."month", p."employeeId"
        FROM "attendance_locked_periods" p
       WHERE (p."year", p."month") IN (${Prisma.join(list.map((m) => Prisma.sql`(${m.year}::int, ${m.month}::int)`))})
         AND (p."employeeId" IN (${Prisma.join(ids)})
              ${tenantId ? Prisma.sql`OR (p."employeeId" IS NULL AND p."tenantId" = ${tenantId})` : Prisma.empty})`);
  } catch (err: any) {
    logger.error(`payroll lock state lookup failed (${String(err?.code ?? err?.name ?? 'error')}); financial write refused`);
    throw financeLockStateUnavailableError();
  }
  const out: LockFinding[] = [];
  for (const m of list) {
    const here = rows.filter((r) => Number(r.year) === m.year && Number(r.month) === m.month);
    if (here.some((r) => !r.employeeId)) out.push({ year: m.year, month: m.month, scope: 'TENANT', employeeIds: ids });
    const locked = [...new Set(here.filter((r) => r.employeeId).map((r) => r.employeeId as string))].sort();
    if (locked.length) out.push({ year: m.year, month: m.month, scope: 'EMPLOYEE', employeeIds: locked });
  }
  return out;
}

/**
 * Individual financial mutation of ONE employee's record: resolve the
 * employee's authoritative tenant (FOR SHARE), take the keys, refuse when
 * any of `dates`' months is locked. Returns the owner. An employee that no
 * longer exists has no payroll to protect (the caller's own existence /
 * tenant checks decide the request); a conflicting owner is refused.
 */
export async function guardEmployeeFinanceMonths(tx: any, employeeId: string, dates: Array<Date | string | null | undefined>): Promise<EmployeeOwner | null> {
  const months = distinctYearMonths(validFinanceDates(dates).map(monthOf));
  let owners: Map<string, EmployeeOwner>;
  try {
    owners = await employeeOwners(tx, [employeeId], true);
  } catch (err: any) {
    logger.error(`employee owner lookup failed (${String(err?.code ?? err?.name ?? 'error')}); financial write refused`);
    throw financeLockStateUnavailableError();
  }
  const owner = owners.get(employeeId)!;
  if (!owner.exists) return null;
  if (owner.conflict) {
    throw new ConflictException({ code: 'FINANCE.EMPLOYEE_TENANT_CONFLICT', message: 'The employee\'s tenant attribution is conflicting; the financial change was refused' });
  }
  await takeFinanceKeys(tx, owner.tenantId, [employeeId], months);
  const locks = await findFinanceLocks(tx, owner.tenantId, [employeeId], months);
  const emp = locks.find((l) => l.scope === 'EMPLOYEE');
  if (emp) throw financePeriodLockedError(emp.year, emp.month, 'EMPLOYEE');
  const ten = locks.find((l) => l.scope === 'TENANT');
  if (ten) throw financePeriodLockedError(ten.year, ten.month, 'TENANT');
  return owner;
}

/** 404 used when an id is unknown, foreign or deleted (non-revealing). */
export function financeEmployeesNotFound(ids: string[]): NotFoundException {
  return new NotFoundException({
    code: 'FINANCE.BULK_EMPLOYEES_NOT_FOUND',
    message: 'Some selected employees were not found in the selected tenant',
    params: { employeeIds: ids, count: ids.length },
  });
}

/**
 * Phase 7A (REV-072): the dates that decide the payroll months of a write.
 * Absent values (a field the write does not set, a record without a
 * deduction date) are ignored; a PRESENT value that is not a valid date is
 * refused, and at least one valid date is required — a lock check is never
 * skipped because a date is missing or malformed.
 */
/**
 * Phase 7A (REV-072): parse a financial date given as an API string. A
 * calendar date that does not exist (2035-02-31, 2035-13-01) is REFUSED —
 * `new Date()` would silently roll it into another day and month, and so
 * into another payroll period. Accepts YYYY-MM-DD with an optional ISO time
 * part; anything else is refused. null for a refused value.
 */
export function parseFinanceDate(value: string | Date | null | undefined): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const cal = new Date(Date.UTC(y, mo - 1, d));
  if (cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d) return null;
  const x = new Date(value.trim());
  return Number.isNaN(x.getTime()) ? null : x;
}

/** parseFinanceDate, or 400 FINANCE.INVALID_DATE (nothing is saved). */
export function requireFinanceDate(value: string | Date | null | undefined, field: string): Date {
  const x = parseFinanceDate(value);
  if (!x) {
    throw new BadRequestException({ code: 'FINANCE.INVALID_DATE', message: `${field} is not a valid calendar date; nothing was saved`, params: { field } });
  }
  return x;
}

export function validFinanceDates(dates: Array<Date | string | null | undefined>): Date[] {
  const out: Date[] = [];
  for (const d of dates) {
    if (d === null || d === undefined || d === '') continue;
    const x = parseFinanceDate(d);
    if (!x) {
      throw new BadRequestException({ code: 'FINANCE.INVALID_DATE', message: 'A date of the financial change is not a valid date; nothing was saved' });
    }
    out.push(x);
  }
  if (!out.length) {
    throw new BadRequestException({ code: 'FINANCE.DATE_REQUIRED', message: 'The financial change needs a valid date to check the payroll period; nothing was saved' });
  }
  return out;
}

/** The fields of a financial record that the locked write path relies on. */
export interface LockedFinancialRecord {
  id: string;
  entityType: string;
  entityId: string;
  transactionDate: Date;
  deductionDate: Date | null;
  companyDisbursedAmount: string;
  deductionAmount: string | null;
  status: string;
  currency: string;
  payrollReference: string | null;
  deletedAt: Date | null;
}

/** Step 1 of the lock order: reload the record and lock its row (FOR UPDATE). */
export async function lockFinancialRecord(tx: any, id: string): Promise<LockedFinancialRecord | null> {
  const rows: LockedFinancialRecord[] = await tx.$queryRaw(Prisma.sql`
    SELECT r."id", r."entityType", r."entityId", r."transactionDate", r."deductionDate",
           r."companyDisbursedAmount"::text AS "companyDisbursedAmount", r."deductionAmount"::text AS "deductionAmount",
           r."status", r."currency", r."payrollReference", r."deletedAt"
      FROM "financial_records" r
     WHERE r."id" = ${id}
       FOR UPDATE OF r`);
  return rows[0] ?? null;
}

/** Deduction dates of a record (read after its row lock: stable). */
export async function deductionDatesOf(tx: any, recordId: string): Promise<Date[]> {
  const rows: Array<{ deductionDate: Date }> = await tx.$queryRaw(Prisma.sql`
    SELECT d."deductionDate" FROM "financial_record_deductions" d WHERE d."financialRecordId" = ${recordId}`);
  return rows.map((r) => r.deductionDate);
}

/**
 * Phase 7A (REV-072): a recycle-bin restore of soft-deleted EMPLOYEE records
 * puts amounts back into payroll months, so it is a payroll-affecting write:
 * lock the rows, then refuse when a month of a restored record (transaction
 * or deduction date) is locked. Call inside the restore transaction.
 */
export async function guardEmployeeRecordRestore(tx: any, employeeId: string, recordIds: string[] | null): Promise<void> {
  const rows: Array<{ id: string; transactionDate: Date }> = await tx.$queryRaw(Prisma.sql`
    SELECT r."id", r."transactionDate" FROM "financial_records" r
     WHERE r."entityType" = 'EMPLOYEE' AND r."entityId" = ${employeeId} AND r."deletedAt" IS NOT NULL
       ${recordIds ? Prisma.sql`AND r."id" IN (${Prisma.join(recordIds.length ? recordIds : [''])})` : Prisma.empty}
     ORDER BY r."id"
       FOR UPDATE OF r`);
  if (!rows.length) return;
  const dates: Date[] = [];
  for (const r of rows) dates.push(r.transactionDate, ...(await deductionDatesOf(tx, r.id)));
  await guardEmployeeFinanceMonths(tx, employeeId, dates);
}

/** 404 when the record disappeared (deleted) between the check and the write. */
export function financeRecordGone(): NotFoundException {
  return new NotFoundException({ code: 'FINANCE.RECORD_NOT_FOUND', message: 'Financial record not found' });
}
