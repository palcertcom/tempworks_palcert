/**
 * Phase 3 Package A (SEC-35, BD-41-A) — tenant-isolated payroll locks.
 *
 * Pure helpers shared by AttendanceService and its component tests. They
 * decide nothing about the database; the service supplies the rows.
 *
 * Lock kinds (attendance_locked_periods):
 *   EMPLOYEE   employeeId set — protects that employee's attendance for the
 *              month. At most one per (employeeId, year, month), whatever the
 *              tenant stamp (unique index, migration saas_sec35_…).
 *   TENANT     employeeId NULL, tenantId set — a tenant-wide monthly record.
 *              At most one per (tenantId, year, month). Its enforcement
 *              semantics are unchanged (Phase 2C #33: attendance writes are
 *              checked against employee locks only); what such a lock should
 *              block is part of BD-41 that is still pending.
 *   LEGACY_GLOBAL  employeeId NULL and tenantId NULL — historical rows that
 *              belong to no tenant. Never attributed to a tenant here; only a
 *              platform principal sees or removes them.
 *
 * Attribution of an EMPLOYEE lock, seen from tenant T (the caller's session
 * tenant), given the employee's owner tenant (own stamp, else its agency's):
 *   TENANT       row.tenantId = T and the employee is T's (or no longer
 *                exists / is unresolved)                  → T manages it
 *   LEGACY       row.tenantId NULL and the employee is T's → T manages it
 *                (the row protects T's employee; it is not re-stamped)
 *   CONFLICT     row.tenantId is another tenant and the employee is T's →
 *                still enforced (fail closed); only a platform principal
 *                may remove it; T sees no foreign reason or identity
 *   FOREIGN      anything else → invisible to T (including a row stamped T
 *                whose employee now belongs to another tenant, and any lock
 *                of an employee whose own stamp and agency tenant disagree)
 */

export type LockScope = 'EMPLOYEE' | 'TENANT' | 'LEGACY_GLOBAL';
export type LockAttribution = 'TENANT' | 'LEGACY' | 'CONFLICT' | 'FOREIGN';

export interface LockRowLike {
  tenantId: string | null;
  employeeId: string | null;
}

export function lockScopeOf(row: LockRowLike): LockScope {
  if (row.employeeId) return 'EMPLOYEE';
  return row.tenantId ? 'TENANT' : 'LEGACY_GLOBAL';
}

/**
 * How tenant `callerTenantId` relates to a lock row. `employeeOwnerTenantId`
 * is the owner tenant of the row's employee (null when unknown / no
 * employee); `employeeConflict` is true when the employee's own stamp and
 * its agency's tenant disagree (REV-045 conflicting attribution).
 */
export function lockAttribution(
  row: LockRowLike,
  callerTenantId: string | null | undefined,
  employeeOwnerTenantId: string | null | undefined,
  employeeConflict = false,
): LockAttribution {
  const t = (callerTenantId ?? '').trim();
  if (!t) return 'FOREIGN';
  const scope = lockScopeOf(row);
  if (scope === 'LEGACY_GLOBAL') return 'FOREIGN';
  if (scope === 'TENANT') return row.tenantId === t ? 'TENANT' : 'FOREIGN';
  // An employee whose own stamp and agency disagree has no unambiguous
  // owner: no tenant manages its locks (platform only).
  if (employeeConflict) return 'FOREIGN';
  const owner = employeeOwnerTenantId ?? null;
  if (row.tenantId === t) {
    // Stamped with T but the employee now belongs to another tenant: T must
    // not affect (or inspect) that tenant's payroll; the owner sees CONFLICT.
    if (owner !== null && owner !== t) return 'FOREIGN';
    return 'TENANT';
  }
  if (owner !== t) return 'FOREIGN';
  return row.tenantId === null ? 'LEGACY' : 'CONFLICT';
}

/** May tenant T remove the row (platform principals are decided elsewhere)? */
export function tenantMayManage(attribution: LockAttribution): boolean {
  return attribution === 'TENANT' || attribution === 'LEGACY';
}

/** Advisory-lock key serialising lock changes against attendance writes for one employee-month. */
export function employeeMonthLockKey(employeeId: string, year: number, month: number): string {
  return `tw:attendance-lock:${employeeId}:${year}-${String(month).padStart(2, '0')}`;
}

/** (year, month) of a stored attendance date (UTC day). */
export function monthOf(date: Date | string): { year: number; month: number } {
  const d = typeof date === 'string' ? new Date(date) : date;
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

/** Distinct months, sorted, so advisory locks are always taken in one order (no deadlock). */
export function distinctMonths(months: Array<{ year: number; month: number }>): Array<{ year: number; month: number }> {
  const seen = new Map<number, { year: number; month: number }>();
  for (const m of months) seen.set(m.year * 100 + m.month, { year: m.year, month: m.month });
  return [...seen.keys()].sort((a, b) => a - b).map((k) => seen.get(k)!);
}
