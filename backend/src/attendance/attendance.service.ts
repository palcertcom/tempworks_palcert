import { revalidateActorInTx } from '../auth/actor-revalidation';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, ConflictException, ServiceUnavailableException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { buildSuperUserTenantWhereDirect, assertRequestedTenantExists } from '../saas/prisma/super-user-tenant-filter';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { PaginatedResponse } from '../common/dto/pagination-response.dto';
import { tServer, ServerLocale } from '../common/i18n/server-translate';
import * as ExcelJS from 'exceljs';
import {
  FilterAttendanceEmployeesDto,
  GetEmployeeAttendanceDto,
  UpsertAttendanceDto,
  UpdateAttendanceDto,
  ExportAttendanceDto,
  BulkUpsertAttendanceDto,
  BulkApplyAttendanceDto,
  LockPeriodDto,
  ATTENDANCE_STATUSES,
} from './dto/attendance.dto';
import { randomUUID } from 'node:crypto';
import { hasPlatformAuthority, recordTenantOf, sessionTenantRecordWhere, authorizedTenantRoles } from '../auth/tenant-authority';
import { attendanceSheetNames } from './worksheet-name';
import {
  lockAttribution, lockScopeOf, tenantMayManage, employeeMonthLockKey, monthOf, distinctMonths,
  LockAttribution,
} from './attendance-lock.policy';
import {
  assertAttendanceMonthWritable, effectiveMonthLocks, lockStateUnavailableError, takeAttendanceKeys, takeTenantLockKey,
} from './payroll-lock.enforcement';

// ── Calculation rules (Phase 3 #29) ───────────────────────────────────────────

/**
 * Statuses for which the employee was not on the clock. Working hours
 * must be 0 and the time fields (checkIn/Out, breakIn/Out, interruption*)
 * are persisted as NULL so a later edit can't compound stale values.
 *
 * Keep in sync with frontend `NON_WORKING_STATUSES` if reused there.
 */
export const NON_WORKING_STATUSES: readonly string[] = [
  'OFF', 'VACATION', 'SICK', 'ABSENT',
  'HOLIDAY', 'ON_LEAVE', 'UNPAID_LEAVE', 'PAID_LEAVE',
];

export function isNonWorkingStatus(status: string | null | undefined): boolean {
  return !!status && NON_WORKING_STATUSES.includes(String(status));
}

interface RawAttendanceInput {
  status: string;
  checkIn?: string | null;
  checkOut?: string | null;
  breakIn?: string | null;
  breakOut?: string | null;
  interruptionIn?: string | null;
  interruptionOut?: string | null;
  interruptionStatus?: string | null;
}
interface NormalizedAttendance {
  status: string;
  checkIn: string | null;
  checkOut: string | null;
  breakIn: string | null;
  breakOut: string | null;
  interruptionIn: string | null;
  interruptionOut: string | null;
  interruptionStatus: string | null;
  workingHours: number;
}

/**
 * Single source of truth for what gets persisted to an AttendanceRecord
 * row given a raw create/update payload. Applied symmetrically by
 * `upsertRecord` and `updateRecord` so editing the same record N times
 * yields a deterministic result.
 *
 *   • Non-working status (sick/paid leave/vacation/holiday/off/…) →
 *     workingHours = 0 AND every time/interruption column is nulled.
 *     This is the fix for the "kept old interruption/leave values after
 *     status changes" + "deducts hours more than once" report (#29):
 *     stale checkIn/breakIn/interruption values would otherwise get
 *     re-merged on the next edit and re-deduct.
 *   • Working status (PRESENT/LATE/HALF_DAY) → workingHours is
 *     recalculated from the canonical time fields via the injected
 *     `calc` function; clamped to ≥ 0; stored to 2 decimals (the
 *     existing `calcWorkingHours` already rounds).
 *
 * The function is injected with the host's `calcWorkingHours` so the
 * formula stays in one place; we just enforce the surrounding policy
 * here.
 */
export function normalizeAttendancePayload(
  input: RawAttendanceInput,
  calc: (
    checkIn?: string | null,
    checkOut?: string | null,
    breakIn?: string | null,
    breakOut?: string | null,
    interruptionIn?: string | null,
    interruptionOut?: string | null,
  ) => number | null,
): NormalizedAttendance {
  const status = input.status;
  if (isNonWorkingStatus(status)) {
    return {
      status,
      checkIn: null, checkOut: null,
      breakIn: null, breakOut: null,
      interruptionIn: null, interruptionOut: null,
      interruptionStatus: null,
      workingHours: 0,
    };
  }
  const hours = calc(
    input.checkIn ?? null, input.checkOut ?? null,
    input.breakIn ?? null, input.breakOut ?? null,
    input.interruptionIn ?? null, input.interruptionOut ?? null,
  );
  const safeHours = hours == null ? 0 : Math.max(0, hours);
  return {
    status,
    checkIn:            input.checkIn            ?? null,
    checkOut:           input.checkOut           ?? null,
    breakIn:            input.breakIn            ?? null,
    breakOut:           input.breakOut           ?? null,
    interruptionIn:     input.interruptionIn     ?? null,
    interruptionOut:    input.interruptionOut    ?? null,
    interruptionStatus: input.interruptionStatus ?? null,
    workingHours:       safeHours,
  };
}

// ── Status display helpers ────────────────────────────────────────────────────

const STATUS_ABBR: Record<string, string> = {
  PRESENT:  'P',
  ABSENT:   'A',
  OFF:      'O',
  VACATION: 'V',
  SICK:     'S',
  UNPAID_LEAVE: 'NV',
  // Phase 2B (#1) — Paid Leave (Slovak: Platené voľno).
  PAID_LEAVE: 'PV',
  // Legacy values — rendered compactly so existing rows still display
  // until they're edited/replaced.
  LATE:     'L',
  ON_LEAVE: 'OL',
  HALF_DAY: 'HD',
  HOLIDAY:  'H',
};

/** bg ARGB, fg ARGB */
const STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  PRESENT:  { bg: 'FFD1FAE5', fg: 'FF065F46' },
  ABSENT:   { bg: 'FFFEE2E2', fg: 'FF991B1B' },
  OFF:      { bg: 'FFF3F4F6', fg: 'FF374151' },
  VACATION: { bg: 'FFDBEAFE', fg: 'FF1E40AF' },
  SICK:     { bg: 'FFEDE9FE', fg: 'FF5B21B6' },
  UNPAID_LEAVE: { bg: 'FFFEE2E2', fg: 'FF991B1B' },
  // Phase 2B (#1) — Paid Leave colour: soft amber, distinct from SICK/UNPAID.
  PAID_LEAVE: { bg: 'FFFEF3C7', fg: 'FF92400E' },
  LATE:     { bg: 'FFFEF3C7', fg: 'FF92400E' },
  ON_LEAVE: { bg: 'FFDBEAFE', fg: 'FF1E40AF' },
  HALF_DAY: { bg: 'FFEDE9FE', fg: 'FF5B21B6' },
  HOLIDAY:  { bg: 'FFF3F4F6', fg: 'FF374151' },
};

/**
 * Phase 2.47 — Attendance reads-first TenantPrisma pilot.
 *
 * READ paths (`listEmployeesWithStats`, `getEmployeeAttendance`) route
 * through `pilot.client()` and spread `scope.tenantWhere()` into both
 * the parent `Employee` lookup and the child `AttendanceRecord`
 * queries (since `AttendanceRecord.tenantId` is denormalised, Phase
 * 2.3). Production default (flag off) is byte-identical to pre-2.47.
 *
 * WRITE / mutation / bulk / lock / export paths
 * (`upsertRecord`, `bulkUpsert`, `bulkApply`, `updateRecord`,
 * `deleteRecord`, `lockPeriod`, `unlockPeriod`, `exportExcel`) remain
 * on `legacyPrisma` and are explicitly out of scope for Phase 2.47 —
 * they are deferred to a follow-up mutation phase.
 *
 * `AttendanceLockedPeriod` is intentionally global (no `tenantId`
 * column per the schema comment) so `listLockedPeriods` is left
 * unchanged. Audit emission via `legacyPrisma.auditLog.create` stays
 * on the legacy path; routing through `TenantAuditLogService` is
 * deferred to the mutation phase.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private legacyPrisma: PrismaService,
    private pilot: PilotPrismaAccessor,
    private tenantAuditLog: TenantAuditLogService,
  ) {}

  /** Pilot-aware Prisma surface used by READ paths only. Mutation
   *  paths use `legacyPrisma` directly. */
  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  private scope(): PilotScope {
    return getPilotScope(this.pilot, 'attendance');
  }

  /**
   * Phase 3.18 — caller-driven tenant filter. PlatformAdmin bypasses
   * the filter; everyone else sees only their own tenant's employees.
   * Falls back to `{}` when no tenant context is present so legacy
   * single-tenant deployments behave exactly like before.
   *
   * Phase 3.22 — also short-circuit to `{}` when the pilot scope is
   * INACTIVE (MULTI_TENANT_ENABLED=false or the module isn't on the
   * allow-list). Pilot-off employees are created with `tenantId=null`,
   * and applying a strict `{ tenantId: caller.tenantId }` filter would
   * exclude every one of them — making the Attendance Sheets page
   * report "0 employees" while the /employees list (which uses only
   * `scope().tenantWhere()`) shows them all. In pilot-off mode the
   * legacy single-tenant deployment is implicitly tenant-isolated,
   * so this extra filter adds no security and breaks the read.
   * @tenant-reviewed: phase318-tenant-public-jobs
   */
  private callerTenantWhere(caller: any): Record<string, any> {
    if (!caller) return {};
    if (caller.agencyIsSystem) return {};
    if (!this.scope().active) return {};
    const t = caller.tenantId;
    if (!t) return {};
    return { tenantId: t };
  }

  /**
   * Phase 1.3 (SEC-10) — THE attendance mutation gate, checked before every
   * write (create / upsert, bulk upsert, bulk apply, update, delete / clear,
   * attachment delete, month reset):
   *   - a caller is required (no anonymous / internal bypass);
   *   - the employee exists, is not deleted and belongs to the caller's
   *     SESSION tenant (own stamp, else its agency's) — independent of the
   *     tenant pilot; a platform principal whose level covers the operation
   *     is exempt (BD-01: PlatformAdmin row, level respected);
   *   - a non-platform caller may mutate only employees of its own agency
   *     (the pre-existing Phase 2B rule, now applied to EVERY write path,
   *     not only update / delete).
   * A foreign or unknown employee is the same 404 (no existence oracle).
   * Returns the employee with its tenant for the record stamp.
   */
  private async findEmployeeForMutationOrFail(employeeId: string, caller?: any) {
    if (!caller) throw new ForbiddenException({ code: 'ATTENDANCE.CALLER_REQUIRED', message: 'An authenticated caller is required' });
    const platform = hasPlatformAuthority(caller);
    const tenantPredicate = platform ? null : sessionTenantRecordWhere({ tenantId: caller.tenantId, agencyIsSystem: false });
    if (!platform && !tenantPredicate) {
      throw new ForbiddenException({ code: 'TENANT.MUTATION_TENANT_REQUIRED', message: 'Select a tenant before changing attendance' });
    }
    const t = this.scope().tenantWhere();
    const e = await this.legacyPrisma.employee.findFirst({ // @tenant-reviewed: phase13-attendance-mutation-gate (session tenant predicate, pilot-independent)
      where: { id: employeeId, deletedAt: null, ...t, ...(tenantPredicate ? { AND: [tenantPredicate] } : {}) },
      select: { id: true, firstName: true, lastName: true, employeeNumber: true, agencyId: true, tenantId: true, agency: { select: { tenantId: true } } },
    });
    if (!e) throw new NotFoundException({ code: 'EMPLOYEE.NOT_FOUND', message: `Employee ${employeeId} not found`, params: { id: employeeId } });
    if (!platform && caller.agencyId && e.agencyId !== caller.agencyId) {
      throw new ForbiddenException('You can only edit attendance for employees in your own agency');
    }
    const { agency, agencyId, tenantId, ...pub } = e as any;
    return { ...pub, ownerTenantId: recordTenantOf(e as any) } as { id: string; firstName: string; lastName: string; employeeNumber: string | null; ownerTenantId: string | null };
  }

  /** Mutation parent gate for an existing AttendanceRecord by id: the
   *  record exists and its EMPLOYEE passes the mutation gate above. */
  private async findRecordForMutationOrFail(id: string, caller?: any) {
    const t = this.scope().tenantWhere();
    const r = await (this.legacyPrisma as any).attendanceRecord.findFirst({ // @tenant-reviewed: phase13-attendance-mutation-gate (employee gate below)
      where: { id, ...t },
    });
    if (!r) throw new NotFoundException(`Attendance record ${id} not found`);
    let gate: { ownerTenantId: string | null };
    try {
      gate = await this.findEmployeeForMutationOrFail(r.employeeId, caller);
    } catch (err) {
      if (err instanceof NotFoundException) throw new NotFoundException(`Attendance record ${id} not found`);
      throw err;
    }
    return { ...r, ownerTenantId: gate.ownerTenantId } as any;
  }

  // ── Phase 3 Package A (SEC-35, BD-41-A): payroll-lock enforcement ─────────

  private readonly logger = new Logger('AttendanceService');

  private static periodLocked(year: number, month: number): BadRequestException {
    return new BadRequestException({
      code: 'ATTENDANCE.PERIOD_LOCKED',
      message: `Payroll period ${year}-${String(month).padStart(2, '0')} is locked`,
      params: { year, month },
    });
  }

  private static lockStateUnavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE',
      message: 'The payroll lock state could not be verified; the change was not saved. Try again shortly.',
    });
  }

  /**
   * The employee-specific locks of one month, whatever their tenant stamp
   * (own tenant, legacy NULL, or a conflicting foreign stamp): every such
   * row protects that employee's payroll and is enforced. A lookup failure
   * is never read as "unlocked" (SEC-35 A3): the write is refused.
   */
  private async employeeMonthLocks(db: any, employeeId: string, year: number, month: number): Promise<Array<{ id: string }>> {
    try {
      return await db.attendanceLockedPeriod.findMany({ // @tenant-reviewed: sec35-lock-enforcement (every stamp enforced, fail closed)
        where: { employeeId, year, month },
        select: { id: true },
      });
    } catch (err: any) {
      this.logger.error(`payroll lock state lookup failed (${String(err?.code ?? err?.name ?? 'error')}); attendance write refused`);
      throw AttendanceService.lockStateUnavailable();
    }
  }

  /**
   * Phase 4 (BD-41-B, REV-055): the ONE effective lock check of every
   * attendance write — employee lock (any stamp) or a tenant-wide lock of
   * the employee's authoritative tenant. See payroll-lock.enforcement.ts.
   */
  protected async assertEmployeeMonthUnlocked(db: any, employeeId: string, ownerTenantId: string | null, year: number, month: number, _caller?: any): Promise<void> {
    await assertAttendanceMonthWritable(db, employeeId, ownerTenantId, year, month);
  }

  /**
   * One attendance or lock mutation for one employee, serialised against
   * the payroll lock of every month it touches (SEC-35 A7):
   *   - a transaction-scoped advisory lock per employee-month (shared for
   *     attendance writes, exclusive for lock / unlock), taken in month
   *     order, so a lock cannot be created while a write that already
   *     passed its lock check is still in flight, and vice versa;
   *   - the employee row is locked FOR SHARE and its owner tenant re-checked
   *     (a concurrent reassignment cannot slip between the gate and the write);
   *   - the caller's tenant membership is re-read FOR SHARE (a revocation
   *     either commits first and refuses the write, or waits for it).
   * `fn` runs inside the same transaction and must use `tx`.
   */
  protected async guardedEmployeeWrite<T>(
    employeeId: string,
    ownerTenantId: string | null,
    months: Array<{ year: number; month: number }>,
    caller: any,
    mode: 'shared' | 'exclusive',
    fn: (tx: any) => Promise<T>,
  ): Promise<T> {
    return (this.legacyPrisma as any).$transaction(async (tx: any) => {
      // Phase 4 (BD-41-B): tenant-month keys (shared) first, then the
      // employee-month keys — the documented order in payroll-lock.enforcement.
      await takeAttendanceKeys(tx, employeeId, ownerTenantId, months, mode);
      await this.recheckEmployeeOwner(tx, employeeId, ownerTenantId);
      await this.recheckMembership(tx, caller);
      return fn(tx);
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  private async recheckEmployeeOwner(tx: any, employeeId: string, ownerTenantId: string | null): Promise<void> {
    const rows: Array<{ tenantId: string | null; agencyTenantId: string | null; deletedAt: Date | null }> = await tx.$queryRaw`
      SELECT e."tenantId" AS "tenantId", a."tenantId" AS "agencyTenantId", e."deletedAt" AS "deletedAt"
        FROM "employees" e LEFT JOIN "agencies" a ON a."id" = e."agencyId"
       WHERE e."id" = ${employeeId}
       FOR SHARE OF e`;
    const row = rows[0];
    if (!row || row.deletedAt) {
      throw new NotFoundException({ code: 'EMPLOYEE.NOT_FOUND', message: `Employee ${employeeId} not found`, params: { id: employeeId } });
    }
    const owner = row.tenantId ?? row.agencyTenantId ?? null;
    if (owner !== (ownerTenantId ?? null)) {
      throw new ConflictException({ code: 'ATTENDANCE.EMPLOYEE_CHANGED', message: 'The employee was changed by another request; reload and try again' });
    }
  }

  /**
   * Phase 7A-RBAC (R-02): payroll-lock authority is the explicit-only
   * `attendance:lock` (with a lock role), re-checked on the lock change's own
   * connection so a revocation that commits first refuses the change.
   * Attendance create / update / delete never imply it.
   */
  private async recheckLockCapability(tx: any, caller: any): Promise<void> {
    await revalidateActorInTx(tx, caller, { requirement: { roles: ['System Admin', 'Finance', 'HR Manager'], permissions: ['attendance:lock'] } });
  }

  private async recheckMembership(tx: any, caller: any): Promise<void> {
    if (!caller || hasPlatformAuthority(caller) || !caller.membershipId) return;
    const rows: Array<{ status: string; tenantId: string; tenantStatus: string }> = await tx.$queryRaw`
      SELECT m."status"::text AS "status", m."tenantId" AS "tenantId", t."status"::text AS "tenantStatus"
        FROM "tenant_memberships" m JOIN "tenants" t ON t."id" = m."tenantId"
       WHERE m."id" = ${String(caller.membershipId)}
       FOR SHARE OF m`;
    const row = rows[0];
    if (!row || row.status !== 'ACTIVE' || row.tenantStatus !== 'ACTIVE' || (caller.tenantId && row.tenantId !== caller.tenantId)) {
      throw new ForbiddenException({ code: 'AUTH.TENANT_ACCESS_REVOKED', message: 'Tenant access is no longer valid' });
    }
  }

  /** Phase 1.3 (SEC-22): a real calendar date in strict YYYY-MM-DD form
   *  (Feb 30, month 13, day 00 … are refused instead of rolled over). */
  private static strictDate(value: unknown, field = 'date'): Date {
    const s = typeof value === 'string' ? value : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    if (!m || !d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
      throw new BadRequestException({ code: 'ATTENDANCE.DATE_INVALID', message: `${field} must be a valid calendar date (YYYY-MM-DD)`, params: { field, value: s.slice(0, 32) } });
    }
    return d;
  }

  // ── List employees with attendance stats ─────────────────────────────────────

  async listEmployeesWithStats(dto: FilterAttendanceEmployeesDto, caller?: any): Promise<PaginatedResponse<any>> {
    const {
      page = 1,
      limit = 20,
      search,
      dateFrom,
      dateTo,
      month,
      year,
      status,
      driversOnly,
      agencyId,
    } = dto;

    const skip = (Number(page) - 1) * Number(limit);

    // Phase F2 (SPIKE-010 Batch 2) — SUPER USER tenant override.
    await assertRequestedTenantExists(caller, (dto as any).tenantId, this.legacyPrisma.tenant);
    const superTenantPredicate = buildSuperUserTenantWhereDirect(caller, (dto as any).tenantId);

    // Build employee where clause
    const tenantWhere = this.scope().tenantWhere();
    const where: any = { deletedAt: null, ...tenantWhere, ...this.callerTenantWhere(caller) }; // @tenant-reviewed: phase318-tenant-public-jobs
    if (superTenantPredicate) where.AND = [...(where.AND ?? []), superTenantPredicate];

    // Phase 3.22 — a member of a non-platform agency sees the employees of
    // its own agency plus the ones granted to it (EmployeeAgencyAccess,
    // canView), as EmployeesService.findAll. AND-ed: filters only narrow it.
    if (caller && caller.agencyId && caller.agencyIsSystem !== true) {
      const grants = await this.prisma.employeeAgencyAccess.findMany({ // @tenant-reviewed: phase322-attendance-agency-access (relation by employeeId; gated parents are tenant-scoped)
        where: { agencyId: caller.agencyId, canView: true },
        select: { employeeId: true },
      });
      const allowedIds = grants.map((g: any) => g.employeeId);
      where.AND = [...(where.AND ?? []), {
        OR: [{ agencyId: caller.agencyId }, ...(allowedIds.length > 0 ? [{ id: { in: allowedIds } }] : [])],
      }];
    }
    // The session tenant(s) whatever the tenant pilot says, as the export and
    // every attendance write. Platform principals keep the cross-tenant view.
    const listTenant = attendanceReadTenant(caller);
    if (listTenant === false) return PaginatedResponse.create([], 0, page, limit);
    if (listTenant) where.AND = [...(where.AND ?? []), listTenant];

    if (agencyId) where.agencyId = agencyId;

    if (driversOnly) {
      where.OR = [
        { licenseNumber: { not: null } },
        { licenseCategory: { not: null } },
      ];
    }

    if (search) {
      const searchConditions = [
        { firstName:      { contains: search, mode: 'insensitive' } },
        { lastName:       { contains: search, mode: 'insensitive' } },
        { email:          { contains: search, mode: 'insensitive' } },
        { employeeNumber: { contains: search, mode: 'insensitive' } },
        { licenseCategory: { contains: search, mode: 'insensitive' } },
      ];
      if (where.OR) {
        // driversOnly already sets OR — wrap both in AND
        where.AND = [...(where.AND ?? []), { OR: where.OR }, { OR: searchConditions }];
        delete where.OR;
      } else {
        where.OR = searchConditions;
      }
    }

    // Local pilot LP-LEAK-02: the session-tenant predicate of the employees
    // list (own stamp, else the agency's tenant), applied whether or not the
    // tenant pilot is active (callerTenantWhere is empty while it is off).
    // Added last, so the driversOnly/search branch above cannot replace it.
    const sessionPredicate = sessionTenantRecordWhere(caller);
    if (sessionPredicate) where.AND = [...(where.AND ?? []), sessionPredicate];

    const [employees, total] = await Promise.all([
      this.prisma.employee.findMany({ // @tenant-reviewed: phase247-attendance-pilot-scope (parent gate via where = {..., ...tenantWhere})
        where,
        skip,
        take: Number(limit),
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        select: {
          id:              true,
          employeeNumber:  true,
          firstName:       true,
          lastName:        true,
          email:           true,
          photoUrl:        true,
          licenseNumber:   true,
          licenseCategory: true,
          status:          true,
          agencyId:        true,
          // Phase 3.22 — include the agency relation so the frontend
          // can render the agency name. Previously only agencyId (UUID)
          // came back, and the AttendanceList table fell back to
          // rendering "Direct" for every row.
          agency: { select: { id: true, name: true } },
        },
      }),
      this.prisma.employee.count({ where }), // @tenant-reviewed: phase247-attendance-pilot-scope
    ]);

    // Compute date range for stats
    let statsFrom: Date | null = null;
    let statsTo:   Date | null = null;

    if (month && year) {
      const range = this.computeDateRange(Number(month), Number(year));
      statsFrom = range.from;
      statsTo   = range.to;
    } else if (dateFrom || dateTo) {
      if (dateFrom) statsFrom = new Date(dateFrom + 'T00:00:00.000Z');
      if (dateTo)   statsTo   = new Date(dateTo   + 'T00:00:00.000Z');
    }

    const zeroStats = {
      presentCount: 0, absentCount: 0, lateCount: 0,
      onLeaveCount: 0, halfDayCount: 0, holidayCount: 0,
      totalWorkingHours: 0, todayStatus: null as string | null,
    };

    // Enrich each employee with attendance stats — wrapped in try/catch so a
    // missing table or Prisma client mismatch never silently kills the list.
    const today = new Date().toISOString().split('T')[0];

    const enriched = await Promise.all(
      employees.map(async (emp) => {
        try {
          const attWhere: any = { employeeId: emp.id, ...tenantWhere }; // @tenant-reviewed: phase247-attendance-pilot-scope (child table also tenantId-denormed)
          if (statsFrom || statsTo) {
            attWhere.date = {};
            if (statsFrom) attWhere.date.gte = statsFrom;
            if (statsTo)   attWhere.date.lte = statsTo;
          }
          if (status) attWhere.status = status;

          const records = await (this.prisma as any).attendanceRecord.findMany({ // @tenant-reviewed: phase247-attendance-pilot-scope
            where: attWhere,
            select: { status: true, workingHours: true, date: true },
          });

          const counts: Record<string, number> = {
            presentCount: 0, absentCount: 0, lateCount: 0,
            onLeaveCount: 0, halfDayCount: 0, holidayCount: 0,
          };
          let totalWorkingHours = 0;
          let todayStatus: string | null = null;

          for (const r of records) {
            const dateStr = r.date instanceof Date
              ? r.date.toISOString().split('T')[0]
              : String(r.date).slice(0, 10);
            if (dateStr === today) todayStatus = r.status;

            switch (r.status) {
              case 'PRESENT':  counts.presentCount++;  break;
              case 'ABSENT':   counts.absentCount++;   break;
              case 'LATE':     counts.lateCount++;     break;
              case 'ON_LEAVE': counts.onLeaveCount++;  break;
              case 'HALF_DAY': counts.halfDayCount++;  break;
              case 'HOLIDAY':  counts.holidayCount++;  break;
            }
            if (r.workingHours) totalWorkingHours += Number(r.workingHours);
          }

          return { ...emp, ...counts, totalWorkingHours, todayStatus };
        } catch {
          return { ...emp, ...zeroStats };
        }
      }),
    );

    return PaginatedResponse.create(enriched, total, Number(page), Number(limit));
  }

  // ── Get single employee attendance ──────────────────────────────────────────

  async getEmployeeAttendance(employeeId: string, dto: GetEmployeeAttendanceDto, caller?: any) {
    const tenantWhere = this.scope().tenantWhere();
    // Phase 3.22 — as the list above: own agency's employee or one granted for
    // viewing, within the session tenant(s) whatever the tenant pilot says.
    const notFound = () => new NotFoundException({ code: 'EMPLOYEE.NOT_FOUND', message: `Employee ${employeeId} not found`, params: { id: employeeId } });
    const readTenant = attendanceReadTenant(caller);
    if (readTenant === false) throw notFound();
    let visible: Record<string, any> | null = null;
    if (caller && caller.agencyId && caller.agencyIsSystem !== true) {
      const grant = await this.prisma.employeeAgencyAccess.findUnique({ // @tenant-reviewed: phase322-attendance-agency-access
        where: { employeeId_agencyId: { employeeId, agencyId: caller.agencyId } },
        select: { canView: true },
      });
      if (!grant?.canView) visible = { agencyId: caller.agencyId };
    }
    const employee = await this.prisma.employee.findFirst({ // @tenant-reviewed: phase318-tenant-public-jobs
      where: { id: employeeId, deletedAt: null, ...tenantWhere, ...this.callerTenantWhere(caller), AND: [...(readTenant ? [readTenant] : []), ...(visible ? [visible] : [])] },
      select: {
        id:              true,
        employeeNumber:  true,
        firstName:       true,
        lastName:        true,
        email:           true,
        photoUrl:        true,
        licenseNumber:   true,
        licenseCategory: true,
        status:          true,
        agencyId:        true,
      },
    });
    if (!employee) throw new NotFoundException(`Employee ${employeeId} not found`);

    // Resolve date range — default to current month
    let from: Date;
    let to:   Date;

    if (dto.month && dto.year) {
      const range = this.computeDateRange(Number(dto.month), Number(dto.year));
      from = range.from;
      to   = range.to;
    } else if (dto.dateFrom || dto.dateTo) {
      const now = new Date();
      from = dto.dateFrom ? new Date(dto.dateFrom + 'T00:00:00.000Z') : new Date(now.getUTCFullYear(), now.getUTCMonth(), 1);
      to   = dto.dateTo   ? new Date(dto.dateTo   + 'T00:00:00.000Z') : new Date(now.getUTCFullYear(), now.getUTCMonth() + 1, 0);
    } else {
      // Default: current month
      const now = new Date();
      const range = this.computeDateRange(now.getUTCMonth() + 1, now.getUTCFullYear());
      from = range.from;
      to   = range.to;
    }

    const records = await (this.prisma as any).attendanceRecord.findMany({ // @tenant-reviewed: phase247-attendance-pilot-scope
      where: {
        employeeId,
        date: { gte: from, lte: to },
        ...tenantWhere,
      },
      orderBy: { date: 'asc' },
    });

    // Phase 2C #32 — annotate each row with how many supporting
    // documents are attached AND a lightweight {id, name} list so the
    // timesheet grid can show the paperclip + popover from one round-
    // trip. We deliberately do not call /documents/entity from the
    // frontend because that endpoint's role allowlist differs from
    // attendance:read — a role that can read the sheet (e.g. Officer)
    // would otherwise see the count but get 0 attachments back.
    const recordIds = records.map((r: any) => r.id);
    let docsByRecord: Record<string, Array<{ id: string; name: string }>> = {};
    if (recordIds.length) {
      const docs = await (this.prisma as any).document.findMany({ // @tenant-reviewed: phase2c32-attendance-doc-annot (record ids already tenant-scoped above)
        where: { entityType: 'ATTENDANCE', entityId: { in: recordIds }, deletedAt: null },
        select: { id: true, name: true, entityId: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const d of docs) {
        (docsByRecord[d.entityId] ??= []).push({ id: d.id, name: d.name });
      }
    }
    const recordsWithDocs = records.map((r: any) => ({
      ...r,
      attachments:      docsByRecord[r.id] ?? [],
      attachmentCount: (docsByRecord[r.id] ?? []).length,
    }));

    const summary = this.buildSummaryFromRecords(recordsWithDocs);

    // Phase 4 (BD-41-B): the EFFECTIVE payroll-lock state of every month in
    // the range, computed with the same policy as the writes (employee lock,
    // or a tenant-wide lock of the employee's authoritative tenant). Lock
    // ids only — no foreign reason or identity.
    const payrollLocks = await this.effectiveLockStates(employeeId, from, to);

    return {
      employee,
      records: recordsWithDocs,
      summary,
      payrollLocks,
      dateRange: {
        from: from.toISOString().split('T')[0],
        to:   to.toISOString().split('T')[0],
      },
    };
  }

  // ── Upsert single record ─────────────────────────────────────────────────────

  async upsertRecord(dto: UpsertAttendanceDto, actorId?: string, caller?: any) {
    // Phase 1.3 (SEC-10): tenant + agency gate before any write.
    const { ownerTenantId, ...employee } = await this.findEmployeeForMutationOrFail(dto.employeeId, caller);

    // Phase 1.3 (SEC-22): strict calendar date (no Feb-30 roll-over).
    const date = AttendanceService.strictDate(dto.date);

    // Phase 3 (SEC-35): the lock check runs inside the guarded transaction
    // below, serialised against lock creation for this employee-month.
    const { year: lockYear, month: lockMonth } = monthOf(date);

    // Ordering guards — so UI-side errors never slip past.
    if (dto.checkIn && dto.checkOut) {
      const ci = this.toMin(dto.checkIn);
      const co = this.toMin(dto.checkOut);
      // Overnight shifts are legal — only fail if both are same-day
      // and out < in AND the delta is small (< 4h) which almost
      // certainly means operator error rather than overnight.
      if (ci != null && co != null && co < ci && (ci - co) < 4 * 60) {
        throw new BadRequestException('Check-out is earlier than Check-in');
      }
    }
    if (dto.breakIn && dto.breakOut) {
      const bi = this.toMin(dto.breakIn);
      const bo = this.toMin(dto.breakOut);
      if (bi != null && bo != null && bo < bi) {
        throw new BadRequestException('Break-out is earlier than Break-in');
      }
    }

    // Phase 3 (#29) — backend is the source of truth for workingHours.
    // We ALWAYS recompute from the four time fields and never trust a
    // value sent by the client (the frontend may show a preview but a
    // stale preview must not be persisted). For non-working statuses
    // the time fields are nulled to prevent stale check-in/break/
    // interruption rows from compounding hours on the next edit.
    const normalized = normalizeAttendancePayload(
      {
        status:             dto.status,
        checkIn:            dto.checkIn,
        checkOut:           dto.checkOut,
        breakIn:            (dto as any).breakIn,
        breakOut:           (dto as any).breakOut,
        interruptionIn:     (dto as any).interruptionIn,
        interruptionOut:    (dto as any).interruptionOut,
        interruptionStatus: (dto as any).interruptionStatus,
      },
      (ci, co, bi, bo, ii, io) => this.calcWorkingHours(ci, co, bi, bo, ii, io),
    );

    const id = randomUUID();
    // Phase 1.3 (SEC-10): a new record is attributed to its employee's tenant
    // (pilot stamp when active, else the employee's owner tenant).
    const pilotTenantData = this.scope().tenantData(); // @tenant-reviewed: phase248-attendance-mutation-pilot (stamps tenantId on create when pilot active)
    const tenantData = Object.keys(pilotTenantData).length ? pilotTenantData : (ownerTenantId ? { tenantId: ownerTenantId } : {});

    const record = await this.guardedEmployeeWrite(dto.employeeId, ownerTenantId ?? null, [{ year: lockYear, month: lockMonth }], caller, 'shared', async (tx) => {
      await this.assertEmployeeMonthUnlocked(tx, dto.employeeId, ownerTenantId ?? null, lockYear, lockMonth, caller);
      return tx.attendanceRecord.upsert({ // @tenant-reviewed: phase248-attendance-mutation-pilot (tenantData stamped via pilot scope)
      where: {
        employeeId_date: { employeeId: dto.employeeId, date },
      },
      create: {
        id,
        employeeId:   dto.employeeId,
        date,
        status:       normalized.status,
        checkIn:      normalized.checkIn,
        checkOut:     normalized.checkOut,
        breakIn:      normalized.breakIn,
        breakOut:     normalized.breakOut,
        interruptionIn:     normalized.interruptionIn,
        interruptionOut:    normalized.interruptionOut,
        interruptionStatus: normalized.interruptionStatus,
        workingHours: normalized.workingHours,
        notes:        dto.notes        ?? null,
        createdById:  actorId          ?? null,
        updatedById:  null,
        ...tenantData,
      },
      update: {
        status:       normalized.status,
        checkIn:      normalized.checkIn,
        checkOut:     normalized.checkOut,
        breakIn:      normalized.breakIn,
        breakOut:     normalized.breakOut,
        interruptionIn:     normalized.interruptionIn,
        interruptionOut:    normalized.interruptionOut,
        interruptionStatus: normalized.interruptionStatus,
        workingHours: normalized.workingHours,
        notes:        dto.notes        ?? null,
        updatedById:  actorId          ?? null,
        updatedAt:    new Date(),
      },
      });
    });

    await this.auditLog(actorId, 'ATTENDANCE_UPSERTED', record.id, {
      employeeId: dto.employeeId,
      date:       dto.date,
      status:     dto.status,
    });

    return { ...record, employee };
  }

  // ── Bulk upsert ──────────────────────────────────────────────────────────────

  async bulkUpsert(dto: BulkUpsertAttendanceDto, actorId?: string, caller?: any) {
    if (!dto.records || dto.records.length === 0) {
      throw new BadRequestException('records array must not be empty');
    }
    // Phase 1.3 (SEC-10 / SEC-22): validate the WHOLE request before any
    // write — every employee passes the mutation gate and every date is a
    // real calendar date. One foreign employee (a mixed-tenant bulk) or one
    // invalid date refuses the request; nothing is written.
    for (const rec of dto.records) AttendanceService.strictDate(rec?.date);
    for (const employeeId of [...new Set(dto.records.map((r) => r?.employeeId))]) {
      await this.findEmployeeForMutationOrFail(employeeId, caller);
    }

    let created = 0;
    let updated = 0;
    const errors: { index: number; error: string; record?: any }[] = [];

    // Phase 3 (SEC-35): one guarded transaction per record, in order (no
    // burst of parallel transactions competing for the same lock keys).
    for (const [index, rec] of dto.records.entries()) {
        try {
          // Check if record already exists so we can count create vs update
          const date = new Date(rec.date + 'T00:00:00.000Z');
          const existing = await (this.legacyPrisma as any).attendanceRecord.findUnique({ // @tenant-reviewed: phase247-attendance-mutation-scope (bulk mutation precheck on legacy)
            where: { employeeId_date: { employeeId: rec.employeeId, date } },
            select: { id: true },
          });

          await this.upsertRecord(rec, actorId, caller);

          if (existing) {
            updated++;
          } else {
            created++;
          }
        } catch (err: any) {
          errors.push({ index, error: err?.message ?? 'Unknown error', record: rec });
        }
    }

    return {
      created,
      updated,
      errors,
      total: dto.records.length,
      processed: created + updated,
    };
  }

  // ── Update record ────────────────────────────────────────────────────────────

  async updateRecord(id: string, dto: UpdateAttendanceDto, actorId?: string, caller?: any) {
    const existing = await this.findRecordForMutationOrFail(id, caller);

    // Phase 3 (SEC-35): locked-month check inside the guarded transaction below.
    const { year: y, month: m } = monthOf(new Date(existing.date));

    const newCheckIn  = dto.checkIn  !== undefined ? dto.checkIn  : existing.checkIn;
    const newCheckOut = dto.checkOut !== undefined ? dto.checkOut : existing.checkOut;
    const newBreakIn  = (dto as any).breakIn  !== undefined ? (dto as any).breakIn  : existing.breakIn;
    const newBreakOut = (dto as any).breakOut !== undefined ? (dto as any).breakOut : existing.breakOut;
    const newInterruptionIn     = (dto as any).interruptionIn     !== undefined ? (dto as any).interruptionIn     : (existing as any).interruptionIn;
    const newInterruptionOut    = (dto as any).interruptionOut    !== undefined ? (dto as any).interruptionOut    : (existing as any).interruptionOut;
    const newInterruptionStatus = (dto as any).interruptionStatus !== undefined ? (dto as any).interruptionStatus : (existing as any).interruptionStatus;
    const newStatus   = dto.status   !== undefined ? dto.status   : existing.status;

    // Re-validate ordering with the merged values.
    if (newCheckIn && newCheckOut) {
      const ci = this.toMin(newCheckIn), co = this.toMin(newCheckOut);
      if (ci != null && co != null && co < ci && (ci - co) < 4 * 60) {
        throw new BadRequestException('Check-out is earlier than Check-in');
      }
    }
    if (newBreakIn && newBreakOut) {
      const bi = this.toMin(newBreakIn), bo = this.toMin(newBreakOut);
      if (bi != null && bo != null && bo < bi) {
        throw new BadRequestException('Break-out is earlier than Break-in');
      }
    }

    // Phase 3 (#29) — recompute from the MERGED canonical inputs and
    // never trust a client-supplied workingHours value. For non-working
    // statuses (sick/paid leave/vacation/etc.) we also null the time
    // and interruption columns so the next edit can't compound stale
    // values into another deduction.
    const normalized = normalizeAttendancePayload(
      {
        status:             newStatus,
        checkIn:            newCheckIn,
        checkOut:           newCheckOut,
        breakIn:            newBreakIn,
        breakOut:           newBreakOut,
        interruptionIn:     newInterruptionIn,
        interruptionOut:    newInterruptionOut,
        interruptionStatus: newInterruptionStatus,
      },
      (ci, co, bi, bo, ii, io) => this.calcWorkingHours(ci, co, bi, bo, ii, io),
    );

    const data: any = {
      updatedAt: new Date(),
      updatedById: actorId ?? null,
      status:             normalized.status,
      checkIn:            normalized.checkIn,
      checkOut:           normalized.checkOut,
      breakIn:            normalized.breakIn,
      breakOut:           normalized.breakOut,
      interruptionIn:     normalized.interruptionIn,
      interruptionOut:    normalized.interruptionOut,
      interruptionStatus: normalized.interruptionStatus,
      workingHours:       normalized.workingHours,
    };
    if (dto.notes !== undefined) data.notes = dto.notes;

    const updated = await this.guardedEmployeeWrite(existing.employeeId, existing.ownerTenantId ?? null, [{ year: y, month: m }], caller, 'shared', async (tx) => {
      await this.assertEmployeeMonthUnlocked(tx, existing.employeeId, existing.ownerTenantId ?? null, y, m);
      const n = await tx.attendanceRecord.updateMany({ where: { id, employeeId: existing.employeeId, date: existing.date }, data }); // @tenant-reviewed: phase247-attendance-mutation-scope
      if (n.count !== 1) throw new NotFoundException(`Attendance record ${id} not found`);
      return tx.attendanceRecord.findUnique({ where: { id } }); // @tenant-reviewed: phase247-attendance-mutation-scope
    });

    await this.auditLog(actorId, 'ATTENDANCE_UPDATED', id, dto as any);
    return updated;
  }

  // ── Delete record ────────────────────────────────────────────────────────────

  async deleteRecord(id: string, actorId?: string, caller?: any) {
    const existing = await this.findRecordForMutationOrFail(id, caller);

    // Phase 3 (SEC-35): locked-month check and delete in one guarded transaction.
    const { year: y, month: m } = monthOf(new Date(existing.date));
    await this.guardedEmployeeWrite(existing.employeeId, existing.ownerTenantId ?? null, [{ year: y, month: m }], caller, 'shared', async (tx) => {
      await this.assertEmployeeMonthUnlocked(tx, existing.employeeId, existing.ownerTenantId ?? null, y, m);
      const n = await tx.attendanceRecord.deleteMany({ where: { id, employeeId: existing.employeeId } }); // @tenant-reviewed: phase247-attendance-mutation-scope
      if (n.count !== 1) throw new NotFoundException(`Attendance record ${id} not found`);
    });

    await this.auditLog(actorId, 'ATTENDANCE_DELETED', id, {
      employeeId: existing.employeeId,
      date:       existing.date,
      status:     existing.status,
    });

    return { message: 'Attendance record deleted' };
  }

  // ── Delete a single proof attachment ─────────────────────────────────────
  /**
   * Soft-delete one document attached to an attendance record. Tenant /
   * agency gating reuses the same record predicate as the row mutation
   * paths; the document is verified to belong to that attendance row
   * before it is touched.
   */
  async deleteAttachment(
    recordId: string,
    documentId: string,
    actorId?: string,
    caller?: any,
  ) {
    const existing = await this.findRecordForMutationOrFail(recordId, caller);

    const doc = await (this.prisma as any).document.findFirst({
      where: {
        id: documentId,
        entityType: 'ATTENDANCE',
        entityId: recordId,
        deletedAt: null,
      },
      select: { id: true, name: true },
    });
    if (!doc) throw new NotFoundException(`Attachment ${documentId} not found on attendance record ${recordId}`);

    // Phase 3 (SEC-35): a proof attachment is part of the locked month's
    // attendance; removing it follows the same lock policy.
    const { year: ay, month: am } = monthOf(new Date(existing.date));
    await this.guardedEmployeeWrite(existing.employeeId, existing.ownerTenantId ?? null, [{ year: ay, month: am }], caller, 'shared', async (tx) => {
      await this.assertEmployeeMonthUnlocked(tx, existing.employeeId, existing.ownerTenantId ?? null, ay, am);
      await tx.document.update({
        where: { id: documentId },
        data: { deletedAt: new Date(), deletedBy: actorId ?? null },
      });
    });

    await this.auditLog(actorId, 'ATTENDANCE_ATTACHMENT_DELETED', recordId, {
      employeeId: existing.employeeId,
      documentId,
      documentName: doc.name,
    });

    return { message: 'Attendance attachment deleted', documentId };
  }

  // ── Reset month for a single employee ────────────────────────────────────
  /**
   * Hard-delete every attendance record for one employee within one month.
   * Tenant- and agency-scoped: the employee must be visible to the caller
   * via the same predicate the regular employee lookup uses. A locked
   * payroll period blocks the reset. Returns the deleted-row count.
   *
   * Only the specified (employeeId, year, month) tuple is touched —
   * no other employee or month is affected.
   */
  async resetEmployeeMonth(
    employeeId: string,
    year: number,
    month: number,
    caller: any,
    actorId?: string,
  ): Promise<{ message: string; deleted: number }> {
    if (!employeeId) throw new BadRequestException({ code: 'ATTENDANCE.EMPLOYEE_REQUIRED', message: 'employeeId is required' });
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new BadRequestException({ code: 'ATTENDANCE.YEAR_INVALID', message: 'year is invalid' });
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException({ code: 'ATTENDANCE.MONTH_INVALID', message: 'month must be between 1 and 12' });
    }

    // Phase 1.3 (SEC-10): the same mutation gate as every other write.
    const employee = await this.findEmployeeForMutationOrFail(employeeId, caller);

    // Inclusive-exclusive range covering the whole month in UTC, matching
    // how single records are stored (date column is the day in UTC).
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    // Phase 3 (SEC-35): lock check and reset in one guarded transaction.
    const { count } = await this.guardedEmployeeWrite(employeeId, employee.ownerTenantId ?? null, [{ year, month }], caller, 'shared', async (tx) => {
      await this.assertEmployeeMonthUnlocked(tx, employeeId, employee.ownerTenantId ?? null, year, month);
      return tx.attendanceRecord.deleteMany({ // @tenant-reviewed: phase248-attendance-mutation-scope (employee ownership gated above)
        where: { employeeId, date: { gte: start, lt: end } },
      });
    });

    await this.auditLog(actorId, 'ATTENDANCE_MONTH_RESET', employeeId, {
      employeeId,
      employeeNumber: employee.employeeNumber,
      name: `${employee.firstName ?? ''} ${employee.lastName ?? ''}`.trim(),
      year, month, deleted: count,
    });

    return { message: `Reset ${count} attendance record(s)`, deleted: count };
  }

  // ── Excel Export (Zeiterfassung template) ──────────────────────────────────

  /** Builds one Zeiterfassung sheet per employee in the workbook,
   *  matching the structure of the supplied template:
   *    row 1       : title "Zeiterfassung" (merged)
   *    row 2       : Zamestnanec / employee name
   *    row 3       : Mitarbeiter, Monat/Jahr — month + year label
   *    rows 4-5    : bilingual column headers
   *    rows 6..    : one row per day of the month (check-in, out,
   *                  break-in, out, 2nd-session in/out reserved,
   *                  total)
   *    totals rows : Odpracované (working), sviatok (holiday),
   *                  Spolu Odpracovan (working + holiday),
   *                  dovolenka (vacation), absencia (absence),
   *                  choroba (sick), Spolu (grand total all hours)
   */
  private buildZeiterfassungSheet(
    workbook: ExcelJS.Workbook,
    employee: { firstName: string; lastName: string; employeeNumber?: string | null },
    month: number, year: number,
    dayMap: Map<number, any>,
    sheetTitle: (name: string) => string, companyProfile?: any,
  ) {
    const MONTH_SK = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
    const daysInMonth = new Date(year, month, 0).getDate();
    const fullName = [employee.firstName, employee.lastName].filter(Boolean).join(' ');
    const monthLabel = `${MONTH_SK[month - 1]} ${year}`;
    const sheetName = sheetTitle(fullName);

    const sheet = workbook.addWorksheet(sheetName, {
      pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1 },
    });

    sheet.columns = [
      { width: 5 }, { width: 9 }, { width: 9 },
      { width: 11 }, { width: 11 },
      { width: 11 }, { width: 11 },
      { width: 10 },
    ];

    // ── Optional company header (selected Company Export Profile) ──
    let topOffset = 0;
    if (companyProfile) {
      let r = 1;
      sheet.mergeCells(`A${r}:H${r}`);
      const c = sheet.getCell(`A${r}`);
      c.value = companyProfile.legalName || companyProfile.name;
      c.alignment = { horizontal: 'left', vertical: 'middle' };
      c.font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
      sheet.getRow(r).height = 22;
      r++;

      const addrParts: string[] = [];
      if (companyProfile.addressLine1) addrParts.push(companyProfile.addressLine1);
      if (companyProfile.addressLine2) addrParts.push(companyProfile.addressLine2);
      if (companyProfile.postalCode || companyProfile.city) {
        addrParts.push([companyProfile.postalCode, companyProfile.city].filter(Boolean).join(' '));
      }
      if (companyProfile.country) addrParts.push(companyProfile.country);
      if (addrParts.length > 0) {
        sheet.mergeCells(`A${r}:H${r}`);
        sheet.getCell(`A${r}`).value = addrParts.join(' · ');
        sheet.getCell(`A${r}`).font  = { size: 9, color: { argb: 'FF475569' } };
        r++;
      }

      const contactParts: string[] = [];
      if (companyProfile.phone) contactParts.push(`Tel: ${companyProfile.phone}`);
      if (companyProfile.email) contactParts.push(companyProfile.email);
      if (companyProfile.vatNumber) contactParts.push(`VAT: ${companyProfile.vatNumber}`);
      if (companyProfile.registrationNumber) contactParts.push(`Reg: ${companyProfile.registrationNumber}`);
      if (contactParts.length > 0) {
        sheet.mergeCells(`A${r}:H${r}`);
        sheet.getCell(`A${r}`).value = contactParts.join(' · ');
        sheet.getCell(`A${r}`).font  = { size: 9, color: { argb: 'FF475569' } };
        r++;
      }

      r++; // blank line separator
      topOffset = r - 1;
    }

    // Helper: shift any absolute row index by topOffset so the rest of
    // the function keeps using the original 1-based layout while the
    // company header pushes the whole sheet down.
    const R = (n: number) => n + topOffset;

    sheet.mergeCells(`A${R(1)}:H${R(1)}`);
    const title = sheet.getCell(`A${R(1)}`);
    title.value     = 'Zeiterfassung';
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    title.font      = { bold: true, size: 20, color: { argb: 'FF1E3A8A' } };
    sheet.getRow(R(1)).height = 28;

    sheet.getCell(`A${R(2)}`).value = 'Zamestnanec';
    sheet.getCell(`A${R(2)}`).font  = { bold: true, size: 9 };
    sheet.mergeCells(`B${R(2)}:D${R(2)}`);
    sheet.getCell(`B${R(2)}`).value = fullName || '';

    sheet.getCell(`A${R(3)}`).value = 'Mitarbeiter, Monat/Jahr';
    sheet.getCell(`A${R(3)}`).font  = { bold: true, size: 9 };
    sheet.mergeCells(`B${R(3)}:D${R(3)}`);
    sheet.getCell(`B${R(3)}`).value = monthLabel;

    // Rows 4-5 — bilingual headers (Slovak / German stacked).
    // Font sizes and borders match the printable reference template
    // (size 14 with thin borders on every header + grid cell), not the
    // earlier compact size-9 layout — operators reported the old output
    // was too dense to read on paper.
    const GRID_BORDER: ExcelJS.Borders = {
      top:    { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'thin', color: { argb: 'FF000000' } },
      left:   { style: 'thin', color: { argb: 'FF000000' } },
      right:  { style: 'thin', color: { argb: 'FF000000' } },
      diagonal: { style: 'thin' },
    } as any;
    const headerRow1 = ['den', 'zac', 'kon', 'zac pres', 'kon pres', 'zac prer', 'kon prer', 'total'];
    const headerRow2 = ['tag', 'beginn', 'ende', 'beginn pause', 'ende pause', 'beginn untrbr', 'ende untrbr', 'total'];
    headerRow1.forEach((t, i) => {
      const cell = sheet.getCell(R(4), i + 1);
      cell.value = t;
      cell.font  = { bold: true, size: 14, color: { argb: 'FF1E40AF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = GRID_BORDER;
    });
    headerRow2.forEach((t, i) => {
      const cell = sheet.getCell(R(5), i + 1);
      cell.value = t;
      cell.font  = { italic: true, size: 14, color: { argb: 'FF64748B' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = GRID_BORDER;
    });
    sheet.getRow(R(4)).height = 22;
    sheet.getRow(R(5)).height = 22;

    // Rows 6..(5 + daysInMonth) — daily data.
    const dailyStart = R(6);
    const dailyEnd   = dailyStart + daysInMonth - 1;
    const WORK_HOURS_PER_DAY = 8;

    // Per-status totals (in hours).
    let totalPresent      = 0; // Odpracované
    let totalHoliday      = 0; // sviatok
    let totalVacation     = 0; // dovolenka
    let totalUnpaidLeave  = 0; // neplatené voľno
    let totalSick         = 0; // sick leave (lekár)
    let totalPaidLeave    = 0; // Phase 2B (#1) — platené voľno (paid leave)
    let totalAbsent       = 0; // absencia

    const interruptionDurationHrs = (rec: any): number => {
      const i = this.toMin(rec?.interruptionIn);
      const o = this.toMin(rec?.interruptionOut);
      if (i == null || o == null || o <= i) return 0;
      return Math.round(((o - i) / 60) * 100) / 100;
    };

    const bumpStatusTotal = (st: string, hrs: number) => {
      if (hrs <= 0) return;
      switch (st) {
        case 'HOLIDAY':       totalHoliday     += hrs; break;
        case 'VACATION':      totalVacation    += hrs; break;
        case 'UNPAID_LEAVE':  totalUnpaidLeave += hrs; break;
        case 'PAID_LEAVE':    totalPaidLeave   += hrs; break;
        case 'SICK':          totalSick        += hrs; break;
        case 'ABSENT':
        case 'OFF':           totalAbsent      += hrs; break;
      }
    };

    for (let d = 1; d <= daysInMonth; d++) {
      const rec = dayMap.get(d);
      const r   = dailyStart + d - 1;
      sheet.getCell(r, 1).value = d;
      sheet.getCell(r, 1).alignment = { horizontal: 'center', vertical: 'middle' };
      sheet.getCell(r, 1).font = { size: 14 };
      sheet.getCell(r, 1).border = GRID_BORDER;

      if (rec && rec.status === 'PRESENT') {
        // Present day — B/C/D/E are the real times. Interruption (if
        // any) goes into F/G and its duration rolls up into whatever
        // status the user attributed it to. The total in H is the
        // working-hours figure the service already deducted.
        sheet.getCell(r, 2).value = rec.checkIn  ?? '';
        sheet.getCell(r, 3).value = rec.checkOut ?? '';
        sheet.getCell(r, 4).value = rec.breakIn  ?? '';
        sheet.getCell(r, 5).value = rec.breakOut ?? '';
        sheet.getCell(r, 6).value = rec.interruptionIn  ?? '';
        sheet.getCell(r, 7).value = rec.interruptionOut ?? '';

        const hours = Number(rec.workingHours ?? 0);
        sheet.getCell(r, 8).value = this.hoursAsClock(hours);
        totalPresent += hours;

        const interruptHrs = interruptionDurationHrs(rec);
        if (interruptHrs > 0 && rec.interruptionStatus) {
          bumpStatusTotal(rec.interruptionStatus, interruptHrs);
        }
      } else if (rec && ['ABSENT', 'OFF', 'VACATION', 'SICK', 'UNPAID_LEAVE', 'PAID_LEAVE', 'HOLIDAY'].includes(rec.status)) {
        // Full-day leave / absence — actual times stay 0:00 (per the
        // updated reference template's red-line note). Columns F/G are
        // filled with the worked window the leave covered: 08:00–16:00.
        // A non-PRESENT full day has no lunch-break deduction, so the
        // window is a clean 8 hours (08:00–16:00) — unlike a PRESENT day
        // which runs 08:00–16:30 with a 12:00–12:30 break. The row's
        // total in H stays 0; the status total below gets +8h.
        sheet.getCell(r, 2).value = '0:00';
        sheet.getCell(r, 3).value = '0:00';
        sheet.getCell(r, 4).value = '0:00';
        sheet.getCell(r, 5).value = '0:00';
        sheet.getCell(r, 6).value = '08:00';
        sheet.getCell(r, 7).value = '16:00';
        sheet.getCell(r, 8).value = '0:00';
        bumpStatusTotal(rec.status, WORK_HOURS_PER_DAY);
      } else {
        // No record — show 0:00 grid (matches the reference template).
        sheet.getCell(r, 2).value = '0:00';
        sheet.getCell(r, 3).value = '0:00';
        sheet.getCell(r, 4).value = '0:00';
        sheet.getCell(r, 5).value = '0:00';
        sheet.getCell(r, 8).value = '0:00';
      }

      // Formatting — readable font + borders so the printed grid
      // has clean visible cell boundaries (matches the printable
      // reference template).
      for (let c = 2; c <= 8; c++) {
        const cell = sheet.getCell(r, c);
        cell.font      = { size: 14 };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border    = GRID_BORDER;
      }

      // Colorize the whole day line by its status so each status type
      // reads at a glance on the exported/printed sheet — same palette
      // the on-screen Attendance Sheet and the summary grid use. The
      // soft pastel fill keeps the default dark text legible. Days with
      // no record stay white.
      if (rec && STATUS_COLORS[rec.status]) {
        const bg = STATUS_COLORS[rec.status].bg;
        for (let c = 1; c <= 8; c++) {
          sheet.getCell(r, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        }
      }

      sheet.getRow(r).height = 22;
    }

    // Totals block — placed two rows below the daily grid. Layout
    // mirrors the reference template (label in G, value in H).
    const totalsStart = dailyEnd + 4;
    const totalsRows: Array<{ label: string; hours: number; tone?: string; bold?: boolean }> = [
      { label: 'Odpracované',          hours: totalPresent,                              tone: 'FF1E40AF', bold: true  }, // worked (blue)
      { label: 'sviatok',              hours: totalHoliday,                              tone: 'FF7C3AED'              }, // public holiday (purple)
      { label: 'Spolu Odpracované',    hours: totalPresent + totalHoliday,               tone: 'FF1E40AF', bold: true  }, // present + holiday
      { label: 'dovolenka',            hours: totalVacation,                             tone: 'FF0891B2'              }, // vacation (cyan)
      { label: 'neplatené voľno',      hours: totalUnpaidLeave,                          tone: 'FFB91C1C'              }, // unpaid (red)
      { label: 'platené voľno',        hours: totalPaidLeave,                            tone: 'FFD97706'              }, // Phase 2B (#1) — paid leave (amber)
      { label: 'lekár',                hours: totalSick,                                 tone: 'FFC026D3'              }, // sick (magenta) — relabeled from "platené voľno / lekár"
      { label: 'absencia',             hours: totalAbsent,                               tone: 'FFEA580C'              }, // absent (orange)
      { label: 'Spolu',                hours: totalPresent + totalHoliday + totalVacation + totalUnpaidLeave + totalSick + totalAbsent, tone: 'FF0F172A', bold: true }, // monthly grand total
    ];

    // Totals rows. Label + value share the same colour (matches the
    // reference template — a glance picks the colour of, say, the
    // 'neplatené voľno' label and finds the matching hours value in the
    // same hue) and both get thin borders so the bottom block reads as a
    // proper sub-table rather than floating text.
    totalsRows.forEach((t, i) => {
      const row = totalsStart + i;
      const colour = t.tone ? { argb: t.tone } : undefined;
      const labelCell = sheet.getCell(row, 7);
      labelCell.value = t.label;
      labelCell.font  = { bold: !!t.bold, size: 11, color: colour };
      labelCell.border = GRID_BORDER;
      const valueCell = sheet.getCell(row, 8);
      valueCell.value = this.hoursAsClock(t.hours);
      valueCell.alignment = { horizontal: 'right', vertical: 'middle' };
      valueCell.font = { bold: !!t.bold, size: 11, color: colour };
      valueCell.border = GRID_BORDER;
      sheet.getRow(row).height = 20;
    });

    // Signature label at the bottom so the printed sheet looks like
    // the reference template's "podpis / Unterschrift" section.
    const sigRow = totalsStart + totalsRows.length + 2;
    sheet.getCell(sigRow, 2).value = 'podpis';
    sheet.getCell(sigRow, 2).font  = { size: 9, color: { argb: 'FF1E40AF' } };
    sheet.getCell(sigRow + 1, 2).value = 'Unterschrift';
    sheet.getCell(sigRow + 1, 2).font  = { italic: true, size: 8, color: { argb: 'FF64748B' } };

    // Slovak labour-law note + optional company footer (matches the
    // reference template's German legal block at the bottom).
    const lawRow = sigRow + 4;
    const labourNotes = [
      'Bitte beachten Sie die arbeitsrechtlichen Regelungen in der Slowakei:',
      'Die wöchentliche Arbeitszeit ist maximal 40 Stunden. Einschließlich der Überstunden',
      'maximal 48 Stunden wöchentlich, für Führungskräfte maximal 56 Stunden wöchentlich.',
      'Eine Pause ist nach 6 Stunden notwendig, in der Länge von 30 Minuten.',
      'Urlaub ist vorgeschrieben 4 Wochen im Jahr (nach dem Alter 33 Jahren 5 Wochen im Jahr).',
      'Mit der Unterschrift bestätigt der Mitarbeiter, dass die Angaben in der Zeiterfassung vollständig',
      'sind und der Wahrheit entsprechen.',
    ];
    labourNotes.forEach((line, i) => {
      const c = sheet.getCell(lawRow + i, 1);
      c.value = line;
      c.font  = { size: 8, color: { argb: 'FF475569' } };
      sheet.mergeCells(lawRow + i, 1, lawRow + i, 8);
    });

    if (companyProfile?.footer) {
      const fr = lawRow + labourNotes.length + 2;
      const c = sheet.getCell(fr, 1);
      c.value = companyProfile.footer;
      c.font  = { size: 8, italic: true, color: { argb: 'FF64748B' } };
      sheet.mergeCells(fr, 1, fr, 8);
    }
  }

  /** Formats a decimal hours value as "H:MM" (e.g. 8.5 → "8:30"). */
  private hoursAsClock(hours: number): string {
    if (!Number.isFinite(hours) || hours <= 0) return '0:00';
    const totalMin = Math.round(hours * 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h}:${String(m).padStart(2, '0')}`;
  }

  async exportExcel(dto: ExportAttendanceDto, locale: ServerLocale = 'en', caller?: any): Promise<Buffer> {
    const month = Number(dto.month);
    const year  = Number(dto.year);

    if (month < 1 || month > 12) throw new BadRequestException('month must be 1–12');
    if (year < 2000 || year > 2100) throw new BadRequestException('year must be 2000–2100');

    const { from, to } = this.computeDateRange(month, year);
    const daysInMonth  = new Date(year, month, 0).getDate();

    // Build employee filter — explicit ID > selected list > driversOnly > everyone.
    const empWhere: any = { deletedAt: null };
    if (dto.employeeId) {
      empWhere.id = dto.employeeId;
    } else if (dto.employeeIds && dto.employeeIds.length > 0) {
      empWhere.id = { in: dto.employeeIds };
    } else if (dto.driversOnly) {
      empWhere.OR = [
        { licenseNumber:   { not: null } },
        { licenseCategory: { not: null } },
      ];
    }

    // Resolve selected company export profile (renders in the header).
    let companyProfile: any = null;
    if (dto.companyProfileId) {
      companyProfile = await (this.prisma as any).companyExportProfile.findFirst({
        where: { id: dto.companyProfileId, deletedAt: null },
      });
      // Phase 1.3 (SEC-10): a tenant caller may only render its own tenant's
      // profile (the same rule as GET /company-profiles/:id). A foreign or
      // unknown profile is not found; platform principals keep any profile.
      if (companyProfile && !hasPlatformAuthority(caller)) {
        const own = (caller?.tenantId ?? '').toString();
        if (!own || companyProfile.tenantId !== own) companyProfile = null;
      }
      if (!companyProfile) {
        throw new NotFoundException({ code: 'COMPANY_PROFILE.NOT_FOUND', message: 'Company profile not found' });
      }
    }

    const exportTenantWhere = this.scope().tenantWhere(); // @tenant-reviewed: phase248-attendance-export-scope
    const visibility = attendanceExportScope(caller);
    const employees = await this.prisma.employee.findMany({ // @tenant-reviewed: phase318-tenant-public-jobs
      where: { ...empWhere, ...exportTenantWhere, ...visibility.employee },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      select: {
        id:              true,
        employeeNumber:  true,
        firstName:       true,
        lastName:        true,
        licenseCategory: true,
      },
    });

    if (employees.length === 0) {
      throw new BadRequestException('No employees found matching the given criteria');
    }

    // Fetch all attendance records for the month in one query
    const employeeIds = employees.map((e) => e.id);
    const allRecords: any[] = await (this.prisma as any).attendanceRecord.findMany({ // @tenant-reviewed: phase248-attendance-export-scope
      where: {
        employeeId: { in: employeeIds },
        date:       { gte: from, lte: to },
        ...exportTenantWhere, ...visibility.records,
      },
    });

    // Build lookup: employeeId → Map<dayOfMonth, record>
    const recordMap = new Map<string, Map<number, any>>();
    for (const rec of allRecords) {
      if (!recordMap.has(rec.employeeId)) {
        recordMap.set(rec.employeeId, new Map());
      }
      const day = new Date(rec.date).getUTCDate();
      recordMap.get(rec.employeeId)!.set(day, rec);
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TempWorks Attendance Module';
    workbook.created = new Date();
    const sheetTitle = attendanceSheetNames(tServer('attendance.summarySheetName', {}, locale, 'exports'));
    // ── Primary output: one Zeiterfassung sheet per employee,
    //    matching the reference payroll template. For multi-employee
    //    exports we still include the summary sheet below so HR can
    //    see every driver at a glance.
    for (const emp of employees) {
      const dayMap = recordMap.get(emp.id) ?? new Map<number, any>();
      this.buildZeiterfassungSheet(workbook, emp, month, year, dayMap, sheetTitle, companyProfile);
    }

    // ── Secondary summary sheet — only when the caller asked for
    //    a whole-org export. Skipped for single-employee so the
    //    generated file stays clean (it matches the template exactly).
    if (dto.employeeId) {
      const buffer = await workbook.xlsx.writeBuffer();
      return Buffer.from(buffer);
    }

    // Localize fixed UI labels via the shared exports catalog. Day-number
    // headers (1..N) stay numeric — they're language-neutral.
    const col = (key: string) => tServer(`attendance.columns.${key}`, {}, locale, 'exports');
    const summarySheet = workbook.addWorksheet(
      tServer('attendance.summarySheetName', {}, locale, 'exports'),
      { views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }] },
    );

    // Build columns
    const summaryColumns: Partial<ExcelJS.Column>[] = [
      { header: col('driverName'),     key: 'name',            width: 24 },
      { header: col('employeeNumber'), key: 'employeeNumber',  width: 14 },
      { header: col('licenseCategory'), key: 'licenseCategory', width: 16 },
    ];
    for (let d = 1; d <= daysInMonth; d++) {
      summaryColumns.push({ header: String(d), key: `day_${d}`, width: 5 });
    }
    summaryColumns.push(
      { header: col('present'),    key: 'present',      width: 9  },
      { header: col('absent'),     key: 'absent',       width: 9  },
      { header: col('late'),       key: 'late',         width: 7  },
      { header: col('onLeave'),    key: 'onLeave',      width: 9  },
      { header: col('halfDay'),    key: 'halfDay',      width: 9  },
      { header: col('holiday'),    key: 'holiday',      width: 9  },
      { header: col('totalHours'), key: 'totalHours',   width: 10 },
    );
    summarySheet.columns = summaryColumns;

    // Header row styling — blue
    summarySheet.getRow(1).eachCell((cell) => {
      cell.font      = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill      = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: false };
      cell.border    = { bottom: { style: 'thin', color: { argb: 'FF1E40AF' } } };
    });
    summarySheet.getRow(1).height = 28;

    // Data rows
    for (const emp of employees) {
      const dayMap   = recordMap.get(emp.id) ?? new Map<number, any>();
      const rowData: Record<string, any> = {
        name:            `${emp.firstName} ${emp.lastName}`,
        employeeNumber:  emp.employeeNumber ?? '',
        licenseCategory: emp.licenseCategory ?? '',
      };

      let presentCount  = 0;
      let absentCount   = 0;
      let lateCount     = 0;
      let onLeaveCount  = 0;
      let halfDayCount  = 0;
      let holidayCount  = 0;
      let totalHours    = 0;

      for (let d = 1; d <= daysInMonth; d++) {
        const rec = dayMap.get(d);
        rowData[`day_${d}`] = rec ? (STATUS_ABBR[rec.status] ?? rec.status) : '';
        if (rec) {
          switch (rec.status) {
            case 'PRESENT':  presentCount++;  break;
            case 'ABSENT':   absentCount++;   break;
            case 'LATE':     lateCount++;     break;
            case 'ON_LEAVE': onLeaveCount++;  break;
            case 'HALF_DAY': halfDayCount++;  break;
            case 'HOLIDAY':  holidayCount++;  break;
          }
          if (rec.workingHours) totalHours += Number(rec.workingHours);
        }
      }

      rowData.present    = presentCount;
      rowData.absent     = absentCount;
      rowData.late       = lateCount;
      rowData.onLeave    = onLeaveCount;
      rowData.halfDay    = halfDayCount;
      rowData.holiday    = holidayCount;
      rowData.totalHours = Math.round(totalHours * 100) / 100;

      const row = summarySheet.addRow(rowData);

      // Color each day cell by status
      for (let d = 1; d <= daysInMonth; d++) {
        const rec = dayMap.get(d);
        if (rec && STATUS_COLORS[rec.status]) {
          const cell = row.getCell(`day_${d}`);
          const colors = STATUS_COLORS[rec.status];
          cell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.bg } };
          cell.font  = { color: { argb: colors.fg }, bold: true, size: 9 };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }
      }

      // Color summary columns
      this.colorSummaryCell(row.getCell('present'),    STATUS_COLORS['PRESENT']);
      this.colorSummaryCell(row.getCell('absent'),     STATUS_COLORS['ABSENT']);
      this.colorSummaryCell(row.getCell('late'),       STATUS_COLORS['LATE']);
      this.colorSummaryCell(row.getCell('onLeave'),    STATUS_COLORS['ON_LEAVE']);
      this.colorSummaryCell(row.getCell('halfDay'),    STATUS_COLORS['HALF_DAY']);
      this.colorSummaryCell(row.getCell('holiday'),    STATUS_COLORS['HOLIDAY']);

      // Total hours: light blue
      const hoursCell = row.getCell('totalHours');
      hoursCell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
      hoursCell.font  = { bold: true, color: { argb: 'FF1E40AF' } };
      hoursCell.alignment = { horizontal: 'right' };
      hoursCell.numFmt    = '0.00';
    }

    // Auto-filter
    summarySheet.autoFilter = {
      from: { row: 1, column: 1 },
      to:   { row: 1, column: summarySheet.columnCount },
    };

    // ── Sheet 2: Timesheet Detail (single employee only) ─────────────────────

    if (dto.employeeId && employees.length === 1) {
      const emp = employees[0];
      const detailSheet = workbook.addWorksheet(
        tServer('attendance.detailSheetName', {}, locale, 'exports'),
        { views: [{ state: 'frozen', ySplit: 1 }] },
      );

      detailSheet.columns = [
        { header: col('date'),     key: 'date',     width: 14 },
        { header: col('day'),      key: 'day',      width: 12 },
        { header: col('status'),   key: 'status',   width: 12 },
        { header: col('checkIn'),  key: 'checkIn',  width: 10 },
        { header: col('checkOut'), key: 'checkOut', width: 10 },
        { header: col('hours'),    key: 'hours',    width: 10 },
        { header: col('notes'),    key: 'notes',    width: 30 },
      ];

      // Header styling
      detailSheet.getRow(1).eachCell((cell) => {
        cell.font      = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill      = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border    = { bottom: { style: 'thin', color: { argb: 'FF1E40AF' } } };
      });
      detailSheet.getRow(1).height = 28;

      const dayMap = recordMap.get(emp.id) ?? new Map<number, any>();
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

      for (let d = 1; d <= daysInMonth; d++) {
        const dateObj = new Date(Date.UTC(year, month - 1, d));
        const dateStr = dateObj.toISOString().split('T')[0];
        const dayName = dayNames[dateObj.getUTCDay()];
        const rec     = dayMap.get(d);

        const rowData: Record<string, any> = {
          date:    dateStr,
          day:     dayName,
          status:  rec?.status  ?? '',
          checkIn:  rec?.checkIn  ?? '',
          checkOut: rec?.checkOut ?? '',
          hours:    rec?.workingHours != null ? Number(rec.workingHours) : '',
          notes:   rec?.notes   ?? '',
        };

        const row = detailSheet.addRow(rowData);

        // Colorize the whole line by status (soft pastel fill across the
        // row), then emphasise the status cell itself with the matching
        // dark text. Keeps the detail sheet consistent with the
        // per-employee Zeiterfassung sheet and the on-screen view.
        if (rec && STATUS_COLORS[rec.status]) {
          const colors = STATUS_COLORS[rec.status];
          // 7 fixed columns (date, day, status, checkIn, checkOut, hours,
          // notes) — fill each explicitly so empty cells aren't skipped.
          for (let c = 1; c <= 7; c++) {
            row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.bg } };
          }
          const statusCell = row.getCell('status');
          statusCell.font = { color: { argb: colors.fg }, bold: true };
        }

        // Format hours
        if (typeof rowData.hours === 'number') {
          row.getCell('hours').numFmt = '0.00';
          row.getCell('hours').alignment = { horizontal: 'right' };
        }

        // Shade weekends lightly
        if (dateObj.getUTCDay() === 0 || dateObj.getUTCDay() === 6) {
          row.eachCell((cell) => {
            if (!cell.fill || (cell.fill as any).fgColor?.argb === 'FFFFFFFF' || !(cell.fill as ExcelJS.FillPattern).fgColor) {
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDFDFD' } };
            }
          });
        }
      }

      // Totals row
      const dataStart = 2;
      const dataEnd   = daysInMonth + 1;
      detailSheet.addRow({});
      const totalsRow = detailSheet.addRow({
        date:  'TOTALS',
        hours: { formula: `SUM(F${dataStart}:F${dataEnd})` },
      });
      totalsRow.eachCell((cell) => {
        cell.font = { bold: true };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
      });
      totalsRow.getCell('hours').numFmt = '0.00';

      detailSheet.autoFilter = {
        from: { row: 1, column: 1 },
        to:   { row: 1, column: detailSheet.columnCount },
      };
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  private colorSummaryCell(
    cell: ExcelJS.Cell,
    colors: { bg: string; fg: string },
  ): void {
    cell.fill      = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.bg } };
    cell.font      = { color: { argb: colors.fg }, bold: true };
    cell.alignment = { horizontal: 'center' };
  }

  private buildStatsFromGroupBy(grouped: any[]): Record<string, any> {
    const stats: Record<string, number> = {
      presentDays: 0,
      absentDays:  0,
      lateDays:    0,
      onLeaveDays: 0,
      halfDayDays: 0,
      holidayDays: 0,
    };
    let totalWorkingHours = 0;

    for (const g of grouped) {
      const count = g._count?.status ?? 0;
      const hours = Number(g._sum?.workingHours ?? 0);
      totalWorkingHours += hours;

      switch (g.status) {
        case 'PRESENT':  stats.presentDays  += count; break;
        case 'ABSENT':   stats.absentDays   += count; break;
        case 'LATE':     stats.lateDays     += count; break;
        case 'ON_LEAVE': stats.onLeaveDays  += count; break;
        case 'HALF_DAY': stats.halfDayDays  += count; break;
        case 'HOLIDAY':  stats.holidayDays  += count; break;
      }
    }

    const totalRecorded =
      stats.presentDays + stats.absentDays + stats.lateDays +
      stats.onLeaveDays + stats.halfDayDays + stats.holidayDays;

    return { ...stats, totalRecorded, totalWorkingHours: Math.round(totalWorkingHours * 100) / 100 };
  }

  private buildSummaryFromRecords(records: any[]): Record<string, any> {
    // Day counts + per-status hour totals so the UI can show both the
    // raw number of days and the hour figure that rolls into payroll.
    const stats: Record<string, number> = {
      // counts
      presentCount: 0, absentCount: 0, vacationCount: 0, sickCount: 0,
      unpaidLeaveCount: 0, paidLeaveCount: 0, holidayCount: 0,
      // legacy counts kept for any UI still using them
      lateCount: 0, onLeaveCount: 0, halfDayCount: 0,
      // hour totals (after interruption deduction for PRESENT)
      presentHours: 0, absentHours: 0, vacationHours: 0, sickHours: 0,
      unpaidLeaveHours: 0, paidLeaveHours: 0, holidayHours: 0,
      // grand totals
      totalWorkingHours: 0,
      monthlyTotalHours: 0,
    };

    const WORK_HOURS_PER_DAY = 8;
    const toMin = (t?: string | null) => this.toMin(t);

    for (const rec of records) {
      switch (rec.status) {
        case 'PRESENT': {
          stats.presentCount++;
          const hours = Number(rec.workingHours ?? 0);
          stats.presentHours += hours;
          // Interruption: deducted from working hours by the upsert, so
          // we just need to roll the duration into the chosen status.
          const i = toMin(rec.interruptionIn);
          const o = toMin(rec.interruptionOut);
          if (i != null && o != null && o > i && rec.interruptionStatus) {
            const ih = Math.round(((o - i) / 60) * 100) / 100;
            switch (rec.interruptionStatus) {
              case 'VACATION':     stats.vacationHours    += ih; break;
              case 'SICK':         stats.sickHours        += ih; break;
              case 'UNPAID_LEAVE': stats.unpaidLeaveHours += ih; break;
              case 'PAID_LEAVE':   stats.paidLeaveHours   += ih; break;
              case 'HOLIDAY':      stats.holidayHours     += ih; break;
              case 'ABSENT':
              case 'OFF':          stats.absentHours      += ih; break;
            }
          }
          break;
        }
        case 'ABSENT':
        case 'OFF':           stats.absentCount++;      stats.absentHours      += WORK_HOURS_PER_DAY; break;
        case 'VACATION':      stats.vacationCount++;    stats.vacationHours    += WORK_HOURS_PER_DAY; break;
        case 'SICK':          stats.sickCount++;        stats.sickHours        += WORK_HOURS_PER_DAY; break;
        case 'UNPAID_LEAVE':  stats.unpaidLeaveCount++; stats.unpaidLeaveHours += WORK_HOURS_PER_DAY; break;
        case 'PAID_LEAVE':    stats.paidLeaveCount++;   stats.paidLeaveHours   += WORK_HOURS_PER_DAY; break;
        case 'HOLIDAY':       stats.holidayCount++;     stats.holidayHours     += WORK_HOURS_PER_DAY; break;
        // Legacy values still surfaced as counts only.
        case 'LATE':     stats.lateCount++;     break;
        case 'ON_LEAVE': stats.onLeaveCount++;  break;
        case 'HALF_DAY': stats.halfDayCount++;  break;
      }
    }

    // Round all hour figures + compute the monthly grand total.
    for (const k of ['presentHours','absentHours','vacationHours','sickHours','unpaidLeaveHours','paidLeaveHours','holidayHours']) {
      stats[k] = Math.round(stats[k] * 100) / 100;
    }
    stats.totalWorkingHours = stats.presentHours;
    stats.monthlyTotalHours = Math.round(
      (stats.presentHours + stats.absentHours + stats.vacationHours +
       stats.sickHours + stats.unpaidLeaveHours + stats.paidLeaveHours +
       stats.holidayHours) * 100,
    ) / 100;
    return stats;
  }

  private computeDateRange(month: number, year: number): { from: Date; to: Date } {
    const from = new Date(Date.UTC(year, month - 1, 1));
    const to   = new Date(Date.UTC(year, month, 0));       // last day of month at UTC midnight
    return { from, to };
  }

  /**
   * Total Hours = (checkOut - checkIn) - (breakOut - breakIn)
   *
   * Invariants enforced here:
   *  • checkIn / checkOut are both required for any positive total;
   *    missing either returns null (status-only rows like Off / Sick).
   *  • Overnight shifts are supported (checkOut < checkIn wraps
   *    through midnight).
   *  • Partial or invalid break times are silently ignored rather than
   *    throwing — UI validators enforce ordering at entry time.
   *  • Result clamped at 0 so a too-large break never produces
   *    negative hours in reports.
   */
  private toMin(t?: string | null): number | null {
    if (!t) return null;
    const [hStr, mStr] = t.split(':');
    const h = Number(hStr), m = Number(mStr);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  private calcWorkingHours(
    checkIn?: string | null,
    checkOut?: string | null,
    breakIn?: string | null,
    breakOut?: string | null,
    interruptionIn?: string | null,
    interruptionOut?: string | null,
  ): number | null {
    const toMin = (t?: string | null) => this.toMin(t);
    const ci = toMin(checkIn);
    const co = toMin(checkOut);
    if (ci == null || co == null) return null;

    // Overnight shift — wrap through midnight.
    let shiftMin = co >= ci ? co - ci : (24 * 60 - ci) + co;

    const bi = toMin(breakIn);
    const bo = toMin(breakOut);
    if (bi != null && bo != null && bo > bi) {
      shiftMin -= (bo - bi);
    }

    // In-day interruption (Slovak: prerušenie) deducted from the
    // shift on PRESENT days so the difference rolls up into whatever
    // leave status the user attributed the interruption to.
    const ii = toMin(interruptionIn);
    const io = toMin(interruptionOut);
    if (ii != null && io != null && io > ii) {
      shiftMin -= (io - ii);
    }

    if (shiftMin < 0) shiftMin = 0;
    return Math.round((shiftMin / 60) * 100) / 100;
  }

  // ── Lock periods ─────────────────────────────────────────────────────────────

  /**
   * True if attendance of `employeeId` in (year, month) is protected by a
   * payroll lock. Phase 3 (SEC-35): independent of the tenant pilot — an
   * employee lock protects that employee whatever its tenant stamp (own,
   * legacy NULL or conflicting); tenant-wide and legacy-global rows do not
   * block individual employees (Phase 2C #33, unchanged; BD-41 remainder
   * pending). A lookup error is NOT "unlocked": it throws
   * ATTENDANCE.LOCK_STATE_UNAVAILABLE (fail closed).
   */
  async isPeriodLocked(year: number, month: number, employeeId?: string | null, ownerTenantId?: string | null): Promise<boolean> {
    if (!employeeId) return false;
    // Phase 4 (BD-41-B): the employee's authoritative tenant, resolved
    // server-side when the caller does not pass the gate's value.
    let owner = ownerTenantId;
    if (owner === undefined) {
      try {
        owner = (await this.employeeOwners([employeeId])).get(employeeId)?.owner ?? null;
      } catch {
        throw lockStateUnavailableError();
      }
    }
    const n = await effectiveMonthLocks(this.legacyPrisma, employeeId, owner ?? null, year, month);
    return n.employee + n.tenant > 0;
  }

  /**
   * Phase 4 (BD-41-B): effective lock state per month of [from, to] for one
   * employee — `scope` is EMPLOYEE when an employee lock exists (it takes
   * precedence for display), TENANT when only the employee's tenant is
   * locked. Fails closed like the writes.
   */
  private async effectiveLockStates(employeeId: string, from: Date, to: Date) {
    const months: Array<{ year: number; month: number }> = [];
    for (let y = from.getUTCFullYear(), m = from.getUTCMonth() + 1; y * 100 + m <= to.getUTCFullYear() * 100 + to.getUTCMonth() + 1; m === 12 ? (y++, m = 1) : m++) {
      months.push({ year: y, month: m });
      if (months.length > 24) break;
    }
    let owner: string | null;
    try {
      owner = (await this.employeeOwners([employeeId])).get(employeeId)?.owner ?? null;
    } catch {
      throw lockStateUnavailableError();
    }
    const out: Array<{ year: number; month: number; scope: 'EMPLOYEE' | 'TENANT'; lockId: string }> = [];
    for (const m of months) {
      let rows: Array<{ id: string; employeeId: string | null }>;
      try {
        rows = await (this.legacyPrisma as any).attendanceLockedPeriod.findMany({ // @tenant-reviewed: bd41b-lock-enforcement (same predicate as the writes)
          where: { year: m.year, month: m.month, OR: [{ employeeId }, ...(owner ? [{ employeeId: null, tenantId: owner }] : [])] },
          select: { id: true, employeeId: true },
        });
      } catch {
        throw lockStateUnavailableError();
      }
      const emp = rows.find((r) => r.employeeId);
      const ten = rows.find((r) => !r.employeeId);
      if (emp) out.push({ ...m, scope: 'EMPLOYEE', lockId: emp.id });
      else if (ten) out.push({ ...m, scope: 'TENANT', lockId: ten.id });
    }
    return out;
  }

  /** The caller's tenant for lock management; platform principals may have none. */
  private lockTenantOf(caller: any): string | null {
    const t = (caller?.tenantId ?? '').toString().trim();
    return t || null;
  }

  /** Owner tenant and attribution conflict of a set of employees (deleted ones included). */
  private async employeeOwners(ids: string[]): Promise<Map<string, { owner: string | null; conflict: boolean }>> {
    const out = new Map<string, { owner: string | null; conflict: boolean }>();
    if (ids.length === 0) return out;
    const rows = await this.legacyPrisma.employee.findMany({ // @tenant-reviewed: sec35-lock-attribution (owner of each locked employee, resolved server-side)
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, tenantId: true, agency: { select: { tenantId: true } } },
    });
    for (const e of rows as any[]) {
      const own = e.tenantId ?? null;
      const ag = e.agency?.tenantId ?? null;
      out.set(e.id, { owner: own ?? ag, conflict: !!own && !!ag && own !== ag });
    }
    return out;
  }

  /** Is the user who created a lock an authorized member of `tenantId` today? */
  private async lockerVisibleIn(lockerId: string | null, tenantId: string, cache: Map<string, boolean>): Promise<boolean> {
    if (!lockerId) return false;
    const k = `${lockerId}|${tenantId}`;
    if (!cache.has(k)) {
      const roles = await authorizedTenantRoles(this.legacyPrisma, lockerId).catch(() => []);
      cache.set(k, roles.some((r: any) => r.tenantId === tenantId));
    }
    return cache.get(k)!;
  }

  /**
   * Response shape of one lock. A tenant caller never receives another
   * tenant's id, reason or user identity; the locking user is shown only
   * when that user is an authorized member of the caller's tenant.
   */
  private async presentLock(
    row: any,
    view: { platform: boolean; tenantId: string | null; attribution: LockAttribution | 'PLATFORM' },
    cache: Map<string, boolean>,
  ) {
    const foreign = view.attribution === 'CONFLICT';
    const showLocker = view.platform || (!foreign && !!view.tenantId && await this.lockerVisibleIn(row.lockedById ?? null, view.tenantId, cache));
    const u = row.lockedBy;
    return {
      id: row.id,
      year: row.year,
      month: row.month,
      employeeId: row.employeeId ?? null,
      scope: lockScopeOf(row),
      attribution: view.attribution,
      manageable: view.platform || (view.attribution !== 'PLATFORM' && tenantMayManage(view.attribution as LockAttribution)),
      reason: foreign ? null : (row.reason ?? null),
      lockedAt: row.lockedAt,
      lockedBy: showLocker && u ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null,
      ...(view.platform ? { tenantId: row.tenantId ?? null } : {}),
    };
  }

  /**
   * Phase 3 (SEC-35): the locks the caller may see.
   *   tenant principal: tenant-wide locks of its tenant; employee locks of
   *     its tenant's employees (own stamp, legacy NULL stamp, and — flagged
   *     CONFLICT, read-only — foreign-stamped rows on its employees).
   *     Legacy global rows (no tenant, no employee) are never shown.
   *     A principal without a selected tenant is refused.
   *   platform principal: every lock, with its tenant.
   */
  async listLockedPeriods(caller?: any) {
    if (!caller) throw new ForbiddenException({ code: 'ATTENDANCE.CALLER_REQUIRED', message: 'An authenticated caller is required' });
    const platform = hasPlatformAuthority(caller);
    const tenantId = this.lockTenantOf(caller);
    const include = { lockedBy: { select: { id: true, firstName: true, lastName: true } } };
    const order = [{ year: 'desc' }, { month: 'desc' }, { lockedAt: 'desc' }];
    const cache = new Map<string, boolean>();
    const db = this.legacyPrisma as any;

    if (platform) {
      // Platform authority is cross-tenant whatever tenant the session is in
      // (as sessionTenantRecordWhere for every other module).
      const rows = await db.attendanceLockedPeriod.findMany({ orderBy: order, include }); // @tenant-reviewed: sec35-lock-list (platform: every tenant)
      return Promise.all(rows.map((r: any) => this.presentLock(r, { platform: true, tenantId: null, attribution: 'PLATFORM' }, cache)));
    }
    if (!tenantId) {
      throw new ForbiddenException({ code: 'ATTENDANCE.LOCK_TENANT_REQUIRED', message: 'Select a tenant to manage payroll locks' });
    }
    const own = await db.attendanceLockedPeriod.findMany({ where: { tenantId }, orderBy: order, include }); // @tenant-reviewed: sec35-lock-list (own tenant stamp; classified below)
    const others = await db.attendanceLockedPeriod.findMany({ // @tenant-reviewed: sec35-lock-list (filtered below by employee ownership)
      where: { employeeId: { not: null }, OR: [{ tenantId: null }, { tenantId: { not: tenantId } }] },
      orderBy: order, include,
    });
    const rows = [...own, ...others];
    const owners = await this.employeeOwners(rows.filter((r: any) => r.employeeId).map((r: any) => r.employeeId));
    const out: any[] = [];
    for (const r of rows) {
      const o = r.employeeId ? owners.get(r.employeeId) : undefined;
      const attribution = lockAttribution(r, tenantId, o?.owner ?? null, o?.conflict ?? false);
      if (attribution === 'FOREIGN') continue;
      out.push(await this.presentLock(r, { platform, tenantId, attribution }, cache));
    }
    out.sort((x, y) => (y.year - x.year) || (y.month - x.month) || (new Date(y.lockedAt).getTime() - new Date(x.lockedAt).getTime()));
    return out;
  }

  /**
   * Phase 3 (SEC-35): create a payroll lock.
   *   employee lock: the employee passes the attendance mutation gate (own
   *     tenant and agency, or platform authority); the lock is stamped with
   *     the employee's owner tenant resolved server-side. A conflicting or
   *     unresolvable owner is refused (no guessing). A tenant principal
   *     can only reach its own tenant's employees (session-tenant gate).
   *   tenant-wide lock: stamped with the caller's selected tenant; refused
   *     without one.
   * Duplicates (any stamp, same employee and month) are refused (409);
   * creation is serialised against attendance writes of that month.
   */
  async lockPeriod(dto: LockPeriodDto, caller?: any) {
    if (!caller) throw new ForbiddenException({ code: 'ATTENDANCE.CALLER_REQUIRED', message: 'An authenticated caller is required' });
    const platform = hasPlatformAuthority(caller);
    const callerTenant = this.lockTenantOf(caller);
    const employeeId = (dto as any).employeeId || null;
    const actorId: string | undefined = caller.id;
    const include = { lockedBy: { select: { id: true, firstName: true, lastName: true } } };
    const alreadyLocked = () => new ConflictException({
      code: 'ATTENDANCE.PERIOD_ALREADY_LOCKED',
      message: `Payroll period ${dto.year}-${String(dto.month).padStart(2, '0')} is already locked`,
      params: { year: dto.year, month: dto.month },
    });
    const isUniqueViolation = (e: any) => e?.code === 'P2002' || /unique constraint|duplicate key/i.test(String(e?.message ?? ''));

    if (!employeeId) {
      if (!callerTenant) {
        throw new ForbiddenException({ code: 'ATTENDANCE.LOCK_TENANT_REQUIRED', message: 'Select a tenant to manage payroll locks' });
      }
      // Phase 4 (BD-41-B, REV-056): exclusive tenant-month key (serialised
      // against every attendance write of the tenant's employees for that
      // month), membership re-check, insert and audit in ONE transaction.
      const row: any = await (this.legacyPrisma as any).$transaction(async (tx: any) => {
        await takeTenantLockKey(tx, callerTenant, dto.year, dto.month);
        await this.recheckMembership(tx, caller);
        await this.recheckLockCapability(tx, caller);
        const existing = await tx.attendanceLockedPeriod.findFirst({ where: { tenantId: callerTenant, employeeId: null, year: dto.year, month: dto.month }, select: { id: true } }); // @tenant-reviewed: sec35-lock-create (own tenant)
        if (existing) throw alreadyLocked();
        let created: any;
        try {
          created = await tx.attendanceLockedPeriod.create({ // @tenant-reviewed: sec35-lock-create (stamped with the caller's tenant)
            data: { year: dto.year, month: dto.month, reason: dto.reason ?? null, lockedById: actorId ?? null, tenantId: callerTenant },
            include,
          });
        } catch (e: any) {
          if (isUniqueViolation(e)) throw alreadyLocked();
          throw e;
        }
        await this.lockAudit(actorId, 'ATTENDANCE_PERIOD_LOCKED', created.id, callerTenant, { year: dto.year, month: dto.month, scope: 'TENANT' }, tx);
        return created;
      }, { maxWait: 10_000, timeout: 30_000 });
      return this.presentLock(row, { platform, tenantId: callerTenant, attribution: platform ? 'PLATFORM' : 'TENANT' }, new Map());
    }

    const gate = await this.findEmployeeForMutationOrFail(employeeId, caller);
    const owners = await this.employeeOwners([employeeId]);
    const o = owners.get(employeeId);
    if (!o || o.conflict || !o.owner) {
      throw new ConflictException({ code: 'ATTENDANCE.LOCK_OWNER_UNRESOLVED', message: 'The employee\'s tenant cannot be determined unambiguously; the lock was not created' });
    }
    if (o.owner !== gate.ownerTenantId) {
      throw new ConflictException({ code: 'ATTENDANCE.EMPLOYEE_CHANGED', message: 'The employee was changed by another request; reload and try again' });
    }
    const owner = o.owner;
    const row = await this.guardedEmployeeWrite(employeeId, owner, [{ year: dto.year, month: dto.month }], caller, 'exclusive', async (tx) => {
      await this.recheckLockCapability(tx, caller);
      const existing = await this.employeeMonthLocks(tx, employeeId, dto.year, dto.month);
      if (existing.length > 0) throw alreadyLocked();
      let created: any;
      try {
        created = await tx.attendanceLockedPeriod.create({ // @tenant-reviewed: sec35-lock-create (stamped with the employee's owner tenant)
          data: { year: dto.year, month: dto.month, reason: dto.reason ?? null, lockedById: actorId ?? null, tenantId: owner, employeeId },
          include,
        });
      } catch (e: any) {
        if (isUniqueViolation(e)) throw alreadyLocked();
        throw e;
      }
      // Phase 4 (REV-056): the audit row commits with the lock or not at all.
      await this.lockAudit(actorId, 'ATTENDANCE_PERIOD_LOCKED', created.id, owner, { year: dto.year, month: dto.month, scope: 'EMPLOYEE', employeeId }, tx);
      return created;
    });
    return this.presentLock(row, { platform, tenantId: owner, attribution: platform ? 'PLATFORM' : 'TENANT' }, new Map());
  }

  /**
   * Phase 3 (SEC-35): remove a payroll lock. A tenant principal may remove
   * its own tenant's locks and legacy (unstamped) locks of its own
   * employees — after the same employee gate as attendance writes. A
   * foreign, conflicting or legacy-global lock is not found for it (no
   * existence oracle); only a platform principal removes those.
   */
  async unlockPeriod(id: string, caller?: any) {
    if (!caller) throw new ForbiddenException({ code: 'ATTENDANCE.CALLER_REQUIRED', message: 'An authenticated caller is required' });
    const platform = hasPlatformAuthority(caller);
    const callerTenant = this.lockTenantOf(caller);
    const actorId: string | undefined = caller.id;
    const notFound = () => new NotFoundException({ code: 'ATTENDANCE.LOCK_NOT_FOUND', message: 'Locked period not found' });
    if (!platform && !callerTenant) {
      throw new ForbiddenException({ code: 'ATTENDANCE.LOCK_TENANT_REQUIRED', message: 'Select a tenant to manage payroll locks' });
    }
    const db = this.legacyPrisma as any;
    const row = await db.attendanceLockedPeriod.findUnique({ where: { id }, select: { id: true, tenantId: true, employeeId: true, year: true, month: true } }); // @tenant-reviewed: sec35-lock-unlock (authorized below)
    if (!row) throw notFound();

    let auditTenant: string | null = row.tenantId ?? null;
    let employeeOwner: string | null = null;
    if (row.employeeId) {
      const o = (await this.employeeOwners([row.employeeId])).get(row.employeeId);
      employeeOwner = o?.owner ?? null;
      if (!platform) {
        const attribution = lockAttribution(row, callerTenant, employeeOwner, o?.conflict ?? false);
        if (!tenantMayManage(attribution)) throw notFound();
        try {
          await this.findEmployeeForMutationOrFail(row.employeeId, caller);
        } catch (e) {
          if (e instanceof NotFoundException && attribution === 'TENANT') {
            // Own-tenant lock of an employee no longer reachable (deleted or
            // moved): the tenant may still remove its own record.
            employeeOwner = null;
          } else if (e instanceof NotFoundException) {
            throw notFound();
          } else {
            throw e;
          }
        }
        auditTenant = callerTenant;
      }
    } else if (!platform) {
      const attribution = lockAttribution(row, callerTenant, null);
      if (attribution !== 'TENANT') throw notFound();
      auditTenant = callerTenant;
    }

    // Phase 4 (REV-056): removal and its audit row in one transaction.
    const remove = async (tx: any) => {
      await this.recheckLockCapability(tx, caller);
      const n = await tx.attendanceLockedPeriod.deleteMany({ where: { id: row.id } }); // @tenant-reviewed: sec35-lock-unlock (authorized above)
      if (n.count !== 1) throw notFound();
      await this.lockAudit(actorId, 'ATTENDANCE_PERIOD_UNLOCKED', id, auditTenant, {
        year: row.year, month: row.month, scope: lockScopeOf(row), ...(row.employeeId ? { employeeId: row.employeeId } : {}),
      }, tx);
    };
    if (row.employeeId && employeeOwner) {
      await this.guardedEmployeeWrite(row.employeeId, employeeOwner, [{ year: row.year, month: row.month }], caller, 'exclusive', remove);
    } else {
      await (this.legacyPrisma as any).$transaction(async (tx: any) => {
        if (row.employeeId) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${employeeMonthLockKey(row.employeeId, row.year, row.month)}, 0))`;
        // Phase 4 (BD-41-B): a tenant-wide lock is removed under its exclusive tenant-month key.
        else if (row.tenantId) await takeTenantLockKey(tx, row.tenantId, row.year, row.month);
        await this.recheckMembership(tx, caller);
        await remove(tx);
      }, { maxWait: 10_000, timeout: 30_000 });
    }
    return { message: 'Period unlocked' };
  }

  /** Lock audit row with the actor and the lock's tenant stated explicitly. */
  /**
   * Lock audit row with the actor and the lock's tenant stated explicitly.
   * Phase 4 (REV-056): written in the lock change's own transaction (`tx`);
   * a failed audit insert rolls the lock change back.
   */
  private async lockAudit(userId: string | undefined, action: string, entityId: string, tenantId: string | null, changes: Record<string, any>, tx: any): Promise<void> {
    await this.tenantAuditLog.writeInTx(tx, { // @tenant-reviewed: sec35-lock-audit (explicit tenant)
      userId,
      action,
      entity: 'AttendanceLockedPeriod',
      entityId,
      changes: changes as any,
      ...(tenantId ? { tenantId } : {}),
    });
  }

  // ── Bulk apply ──────────────────────────────────────────────────────────────

  /**
   * Applies one status + time template to a date range or explicit
   * date list. Respects the lock table (skips locked dates) and the
   * overwriteExisting flag (skips dates with existing records when
   * false). Returns per-date outcomes so the UI can render a summary.
   */
  async bulkApply(dto: BulkApplyAttendanceDto, actorId?: string, caller?: any) {
    // Phase 1.3 (SEC-10): tenant + agency gate before any write.
    const gate = await this.findEmployeeForMutationOrFail(dto.employeeId, caller);

    // Expand the target date set. Phase 1.3 (SEC-22): every date must be a
    // real calendar date — an invalid one refuses the request (it was
    // silently dropped or rolled over before).
    let dates: string[] = [];
    if (Array.isArray(dto.dates) && dto.dates.length > 0) {
      for (const d of dto.dates) AttendanceService.strictDate(d, 'dates');
      dates = [...new Set(dto.dates)];
    } else if (dto.dateFrom && dto.dateTo) {
      const from = AttendanceService.strictDate(dto.dateFrom, 'dateFrom');
      const to   = AttendanceService.strictDate(dto.dateTo, 'dateTo');
      if (from > to) {
        throw new BadRequestException('Invalid dateFrom / dateTo range');
      }
      for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        if (dto.skipWeekends) {
          const dow = d.getUTCDay();
          if (dow === 0 || dow === 6) continue;
        }
        dates.push(d.toISOString().slice(0, 10));
      }
    } else {
      throw new BadRequestException('Provide either `dates` or both `dateFrom` and `dateTo`');
    }
    if (dates.length === 0) throw new BadRequestException('No dates to process');
    if (dates.length > 366) throw new BadRequestException('Refusing to process more than 366 dates in one call');

    const overwrite = dto.overwriteExisting !== false;
    const results: Array<{ date: string; outcome: 'created' | 'updated' | 'skipped_existing' | 'skipped_locked' | 'error'; error?: string }> = [];

    for (const dateStr of dates) {
      try {
        const y = Number(dateStr.slice(0, 4));
        const m = Number(dateStr.slice(5, 7));
        // Pre-check for the per-date summary; upsertRecord re-checks inside
        // its guarded transaction. A lookup failure is an error outcome for
        // that date (nothing is written), never "unlocked".
        if (await this.isPeriodLocked(y, m, dto.employeeId, gate.ownerTenantId ?? null)) {
          results.push({ date: dateStr, outcome: 'skipped_locked' });
          continue;
        }
        const dateObj = new Date(dateStr + 'T00:00:00.000Z');
        const existing = await (this.legacyPrisma as any).attendanceRecord.findUnique({ // @tenant-reviewed: phase247-attendance-mutation-scope
          where: { employeeId_date: { employeeId: dto.employeeId, date: dateObj } },
          select: { id: true },
        });
        if (existing && !overwrite) {
          results.push({ date: dateStr, outcome: 'skipped_existing' });
          continue;
        }
        await this.upsertRecord({
          employeeId: dto.employeeId,
          date: dateStr,
          status: dto.status,
          checkIn:  dto.checkIn,
          checkOut: dto.checkOut,
          breakIn:  dto.breakIn,
          breakOut: dto.breakOut,
          notes:    dto.notes,
        } as any, actorId, caller);
        results.push({ date: dateStr, outcome: existing ? 'updated' : 'created' });
      } catch (err: any) {
        const code = err?.getResponse?.()?.code;
        if (code === 'ATTENDANCE.PERIOD_LOCKED') results.push({ date: dateStr, outcome: 'skipped_locked' });
        else results.push({ date: dateStr, outcome: 'error', error: err?.message ?? 'Unknown error' });
      }
    }

    const summary = {
      requested: dates.length,
      created:          results.filter(r => r.outcome === 'created').length,
      updated:          results.filter(r => r.outcome === 'updated').length,
      skipped_existing: results.filter(r => r.outcome === 'skipped_existing').length,
      skipped_locked:   results.filter(r => r.outcome === 'skipped_locked').length,
      errors:           results.filter(r => r.outcome === 'error').length,
    };
    await this.auditLog(actorId, 'ATTENDANCE_BULK_APPLY', dto.employeeId, { ...summary, status: dto.status });
    return { summary, results };
  }

  private async auditLog(
    userId: string | undefined,
    action: string,
    entityId: string,
    changes?: Record<string, any>,
  ): Promise<void> {
    // @tenant-reviewed: phase248-attendance-audit-log-pilot
    await this.tenantAuditLog.write({
      userId,
      action,
      entity:   'AttendanceRecord',
      entityId,
      changes:  changes as any,
    });
  }
}


// Match Attendance Sheets even with the tenant pilot off. A requested ID,
// driver filter or an agency grant can narrow the session scope, never widen it.
/**
 * Tenant predicate of an attendance read: null for a platform principal (no
 * restriction), false when a non-platform caller has no session tenant
 * (nothing is visible), else the session tenant record predicate.
 */
function attendanceReadTenant(caller: any): Record<string, any> | null | false {
  if (!caller || hasPlatformAuthority(caller)) return null; // no caller: internal call, as before (HTTP always has one)
  return sessionTenantRecordWhere(caller) ?? false;
}

function attendanceExportScope(caller: any) {
  if (hasPlatformAuthority(caller)) return { employee: {}, records: {} };
  const tenant = sessionTenantRecordWhere(caller);
  if (!tenant || !caller?.agencyId) throw new ForbiddenException();
  const employee = {
    AND: [tenant, { agencyAccessGrants: { some: { agencyId: caller.agencyId, canView: true } } }],
  };
  const allowed = caller.readTenants?.map((t: { tenantId: string }) => t.tenantId) ?? [caller.tenantId];
  const records = { employee, OR: [{ tenantId: null }, { tenantId: { in: allowed } }] };
  return { employee, records };
}
