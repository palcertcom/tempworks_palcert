/**
 * Phase 4 Package A2 — BD-41-B (tenant-wide payroll lock enforcement),
 * REV-055. The ONE effective payroll-lock policy for attendance writes.
 *
 * Effective rule. Attendance of employee E for month M may not be modified
 * when ANY of these rows exists in attendance_locked_periods:
 *   EMPLOYEE lock  employeeId = E, (year, month) = M, whatever its tenant
 *                  stamp (own, legacy NULL, or conflicting) — BD-41-A.
 *   TENANT lock    employeeId NULL, tenantId = owner(E), (year, month) = M
 *                  — BD-41-B. owner(E) is the employee's AUTHORITATIVE
 *                  tenant, resolved server-side from the database
 *                  (employees."tenantId", else its agency's tenant), never
 *                  from the caller's session tenant.
 * A TENANT lock of tenant T never affects an employee whose owner is not T.
 * LEGACY_GLOBAL rows (employeeId NULL, tenantId NULL) are NOT enforced:
 * their historical semantics and attribution remain pending (BD-41).
 * A lookup failure is never "unlocked": the write is refused (503
 * ATTENDANCE.LOCK_STATE_UNAVAILABLE).
 *
 * Covered mutations: create / upsert, update, delete, clear, bulk apply,
 * bulk upsert, month reset (AttendanceService), and every mutating action
 * on a document owned by an attendance record — upload, metadata update,
 * renew, archive, unarchive, delete, restore, permanent delete, verify and
 * revert-verification (DocumentsService / DocumentAccessPolicy).
 *
 * Advisory-lock order (deadlock freedom). Transaction-scoped advisory locks:
 *   1. tenant-month keys  `tw:attendance-tenant-lock:<tenant>:<yyyy-mm>`,
 *      months ascending — SHARED for every attendance write and for
 *      employee-lock changes, EXCLUSIVE only for tenant-lock changes;
 *   2. employee-month keys `tw:attendance-lock:<employee>:<yyyy-mm>`,
 *      months ascending — SHARED for attendance writes, EXCLUSIVE for
 *      employee-lock changes.
 * A transaction holding an EXCLUSIVE key holds exactly one key and never
 * waits for an attendance or document row lock, so no wait cycle can form:
 * a tenant-lock change and an attendance write on the same tenant-month are
 * strictly serialised (whichever takes the key first completes first), and
 * the lock check of a write always runs after its keys are held.
 */
import { Prisma } from '@prisma/client';
import { BadRequestException, ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { distinctMonths, employeeMonthLockKey } from './attendance-lock.policy';

const logger = new Logger('PayrollLock');

export type LockMode = 'shared' | 'exclusive';

export function tenantMonthLockKey(tenantId: string, year: number, month: number): string {
  return `tw:attendance-tenant-lock:${tenantId}:${year}-${String(month).padStart(2, '0')}`;
}

export function periodLockedError(year: number, month: number, scope: 'EMPLOYEE' | 'TENANT' | 'LEGACY_GLOBAL'): BadRequestException {
  return new BadRequestException({
    code: 'ATTENDANCE.PERIOD_LOCKED',
    message: `Payroll period ${year}-${String(month).padStart(2, '0')} is locked`,
    params: { year, month, scope },
  });
}

export function lockStateUnavailableError(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE',
    message: 'The payroll lock state could not be verified; the change was not saved. Try again shortly.',
  });
}

async function advisory(tx: any, key: string, mode: LockMode): Promise<void> {
  if (mode === 'shared') await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`);
  else await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Take the advisory keys of an attendance write (or an employee-lock change)
 * in the documented order: tenant-month keys SHARED, then employee-month
 * keys in `employeeMode`.
 */
export async function takeAttendanceKeys(
  tx: any, employeeId: string, ownerTenantId: string | null,
  months: Array<{ year: number; month: number }>, employeeMode: LockMode,
): Promise<void> {
  const list = distinctMonths(months);
  if (ownerTenantId) {
    for (const m of list) await advisory(tx, tenantMonthLockKey(ownerTenantId, m.year, m.month), 'shared');
  }
  for (const m of list) await advisory(tx, employeeMonthLockKey(employeeId, m.year, m.month), employeeMode);
}

/** Exclusive key of a tenant-lock change (the only key such a transaction takes). */
export async function takeTenantLockKey(tx: any, tenantId: string, year: number, month: number): Promise<void> {
  await advisory(tx, tenantMonthLockKey(tenantId, year, month), 'exclusive');
}

/**
 * The lock rows that protect (employee, month), by kind. Fail closed.
 * `extraTenantIds`: further tenants whose tenant-wide lock applies (doc 100
 * F-5: the record's own tenant stamp). `legacyGlobal`: also count
 * LEGACY_GLOBAL rows (employeeId NULL, tenantId NULL) — enforced only for
 * historical orphan records, whose ownership cannot be confirmed.
 */
export async function effectiveMonthLocks(
  db: any, employeeId: string, ownerTenantId: string | null, year: number, month: number,
  opts: { extraTenantIds?: string[]; legacyGlobal?: boolean } = {},
): Promise<{ employee: number; tenant: number; legacyGlobal: number }> {
  const tenants = [...new Set([ownerTenantId, ...(opts.extraTenantIds ?? [])].filter((t): t is string => !!t))];
  try {
    const rows: Array<{ employeeId: string | null; tenantId: string | null }> = await db.attendanceLockedPeriod.findMany({ // @tenant-reviewed: bd41b-lock-enforcement (employee lock any stamp; tenant lock of the employee's authoritative tenant / the record's own stamp; legacy global only for orphan records)
      where: {
        year, month,
        OR: [
          { employeeId },
          ...tenants.map((t) => ({ employeeId: null, tenantId: t })),
          ...(opts.legacyGlobal ? [{ employeeId: null, tenantId: null }] : []),
        ],
      },
      select: { employeeId: true, tenantId: true },
    });
    // A row without an employee is a tenant-wide lock (as before); it is a
    // legacy global lock only when that lookup was asked for (orphan records).
    const isLegacy = (r: { employeeId: string | null; tenantId: string | null }) => !r.employeeId && !!opts.legacyGlobal && r.tenantId == null;
    return {
      employee: rows.filter((r) => r.employeeId).length,
      tenant: rows.filter((r) => !r.employeeId && !isLegacy(r)).length,
      legacyGlobal: rows.filter(isLegacy).length,
    };
  } catch (err: any) {
    logger.error(`payroll lock state lookup failed (${String(err?.code ?? err?.name ?? 'error')}); attendance write refused`);
    throw lockStateUnavailableError();
  }
}

export async function assertAttendanceMonthWritable(
  db: any, employeeId: string, ownerTenantId: string | null, year: number, month: number,
): Promise<void> {
  const n = await effectiveMonthLocks(db, employeeId, ownerTenantId, year, month);
  if (n.employee > 0) throw periodLockedError(year, month, 'EMPLOYEE');
  if (n.tenant > 0) throw periodLockedError(year, month, 'TENANT');
}

/** Doc 100 (F-5): a historical orphan record whose payroll period cannot be attributed is never changed. */
export function orphanLockUnverifiableError(): ConflictException {
  return new ConflictException({
    code: 'ATTENDANCE.HISTORICAL_RECORD_LOCK_UNVERIFIABLE',
    message: 'This attendance record belongs to an employee who no longer exists and has no tenant assignment, so its payroll period cannot be verified; the change was refused. The record is kept unchanged.',
  });
}

/**
 * Supporting documents of an attendance record: resolve the record's
 * employee, month and owner inside `tx`, take the advisory keys (shared,
 * documented order) and refuse the mutation when the month is locked. A
 * failed lookup refuses; a record that no longer exists has no month to
 * protect.
 *
 * Doc 100 (F-5): the record's employee may be missing (an approved
 * historical orphan). The lookup no longer inner-joins employees — an orphan
 * record is evaluated by its OWN tenant stamp and date:
 *   - employee lock: rows for its employeeId (any stamp), as always;
 *   - tenant lock: of the record's own tenant stamp;
 *   - legacy global lock: enforced for orphan records (ownership unknown);
 *   - no tenant stamp → ownership cannot be established → refused (409).
 * For a live employee the record's own stamp is evaluated in addition to the
 * employee's authoritative tenant (a conflicting stamp can only add locks).
 */
export async function guardAttendanceRecordMutation(tx: any, attendanceRecordId: string): Promise<void> {
  let rows: Array<{ employeeId: string; date: Date; recordTenantId: string | null; employeeExists: boolean; tenantId: string | null; agencyTenantId: string | null }>;
  try {
    rows = await tx.$queryRaw(Prisma.sql`
      SELECT r."employeeId" AS "employeeId", r."date" AS "date", r."tenantId" AS "recordTenantId",
             (e."id" IS NOT NULL) AS "employeeExists", e."tenantId" AS "tenantId", a."tenantId" AS "agencyTenantId"
        FROM "attendance_records" r
        LEFT JOIN "employees" e ON e."id" = r."employeeId"
        LEFT JOIN "agencies" a ON a."id" = e."agencyId"
       WHERE r."id" = ${attendanceRecordId}`);
  } catch (err: any) {
    logger.error(`attendance record lookup for payroll lock failed (${String(err?.code ?? err?.name ?? 'error')})`);
    throw lockStateUnavailableError();
  }
  const r = rows[0];
  // No record (it was removed): no attendance month remains to protect. The
  // document's own access decision has already been made by the caller.
  // A lookup ERROR is different and refused above (fail closed).
  if (!r) return;
  const d = new Date(r.date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  if (!r.employeeExists) {
    if (!r.recordTenantId) throw orphanLockUnverifiableError();
    await takeAttendanceKeys(tx, r.employeeId, r.recordTenantId, [{ year, month }], 'shared');
    const n = await effectiveMonthLocks(tx, r.employeeId, r.recordTenantId, year, month, { legacyGlobal: true });
    if (n.employee > 0) throw periodLockedError(year, month, 'EMPLOYEE');
    if (n.tenant > 0) throw periodLockedError(year, month, 'TENANT');
    if (n.legacyGlobal > 0) throw periodLockedError(year, month, 'LEGACY_GLOBAL');
    return;
  }
  const owner = r.tenantId ?? r.agencyTenantId ?? null;
  const extra = r.recordTenantId && r.recordTenantId !== owner ? [r.recordTenantId] : [];
  // Documented order: tenant-month keys first (tenant ids ascending), then the employee-month key.
  for (const t of [...new Set([owner, ...extra].filter((x): x is string => !!x))].sort()) await advisory(tx, tenantMonthLockKey(t, year, month), 'shared');
  await advisory(tx, employeeMonthLockKey(r.employeeId, year, month), 'shared');
  const n = await effectiveMonthLocks(tx, r.employeeId, owner, year, month, { extraTenantIds: extra });
  if (n.employee > 0) throw periodLockedError(year, month, 'EMPLOYEE');
  if (n.tenant > 0) throw periodLockedError(year, month, 'TENANT');
}
