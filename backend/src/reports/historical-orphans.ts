/**
 * Doc 100 F-4 (approved with modification) — historical attendance records
 * whose employee no longer exists (the approved NOT VALID exception on
 * attendance_records.employeeId).
 *
 *  - They are kept unchanged (F-10) and never deleted or reassigned.
 *  - They are EXCLUDED from the normal employee-based rows, counts and
 *    aggregates of the `attendance` report source (preview, run, export, in
 *    the legacy engine and in the tenant-safe runtime). The attendance module
 *    (sheets, timesheets, Excel export) already reads records through live
 *    employees only; no payroll or payable calculation reads attendance.
 *  - Their count and working hours are reported SEPARATELY, as historical
 *    orphan records, with an explanation of why the totals are separate. Only
 *    aggregates are shown — never the orphan rows themselves.
 *  - Tenant isolation: a tenant caller sees only the aggregate of orphans that
 *    carry that tenant's own stamp (the record's own `tenantId`, the only
 *    ownership evidence left once the employee is gone). Orphans without a
 *    stamp have no reliable tenant ownership: they are counted for platform
 *    callers only and never exposed to a tenant user.
 */
export const ORPHAN_EXPLANATION_CODE = 'REPORT.HISTORICAL_ORPHANS_SEPARATE';
export const ORPHAN_EXPLANATION =
  'Historical attendance records whose employee no longer exists are kept unchanged. They are not attributed to any '
  + 'employee, so they are excluded from the employee-based rows and totals above and are never used for payroll; '
  + 'their count and hours are shown here separately.';

interface OrphanSourceRule { table: string; parentTable: string; parentColumn: string; hoursColumn: string }

/** Report sources whose primary table holds an approved orphan exception. */
export const ORPHAN_REPORT_SOURCES: Record<string, OrphanSourceRule> = {
  attendance: { table: 'attendance_records', parentTable: 'employees', parentColumn: 'employeeId', hoursColumn: 'workingHours' },
};

export function orphanRuleFor(source: string): OrphanSourceRule | null {
  return Object.prototype.hasOwnProperty.call(ORPHAN_REPORT_SOURCES, source) ? ORPHAN_REPORT_SOURCES[source] : null;
}

/** SQL term: the row's parent exists (identifiers from the fixed table above, never from input). */
export function parentExistsSql(rule: OrphanSourceRule, alias: string): string {
  return `EXISTS (SELECT 1 FROM "${rule.parentTable}" xo WHERE xo."id" = ${alias}."${rule.parentColumn}")`;
}

export function parentMissingSql(rule: OrphanSourceRule, alias: string): string {
  return `NOT ${parentExistsSql(rule, alias)}`;
}

/** SELECT list for the separate summary (count, hours, how many carry no tenant stamp). */
export function orphanSummarySelect(rule: OrphanSourceRule, alias: string): string {
  return `count(*)::int AS "orphanCount", COALESCE(sum(${alias}."${rule.hoursColumn}"), 0)::float8 AS "orphanHours", `
    + `count(*) FILTER (WHERE ${alias}."tenantId" IS NULL)::int AS "orphanUnstamped"`;
}

export interface HistoricalOrphanSummary {
  count: number;
  workingHours: number;
  /** Platform callers only: orphans with no tenant stamp (no reliable tenant ownership). */
  withoutTenantOwnership?: number;
  explanationCode: string;
  explanation: string;
}

export function orphanSummaryOf(row: any, platform: boolean): HistoricalOrphanSummary {
  const out: HistoricalOrphanSummary = {
    count: Number(row?.orphanCount ?? 0),
    workingHours: Math.round(Number(row?.orphanHours ?? 0) * 100) / 100,
    explanationCode: ORPHAN_EXPLANATION_CODE,
    explanation: ORPHAN_EXPLANATION,
  };
  if (platform) out.withoutTenantOwnership = Number(row?.orphanUnstamped ?? 0);
  return out;
}
