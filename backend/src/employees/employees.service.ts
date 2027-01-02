import { personSearchWhere, EMPLOYEE_NAME_FIELDS, EMPLOYEE_IDENTIFIER_FIELDS } from '../common/search/name-search';
import { EmployeeStatus } from '@prisma/client';

/** Stored employee statuses (BD-26: the UI hides INACTIVE; the API keeps every stored value queryable). */
export const EMPLOYEE_STATUSES = Object.values(EmployeeStatus) as readonly string[];

export type EmployeeListQuery = PaginationDto & {
  agencyId?: string; status?: string; nationality?: string; driversOnly?: boolean | string; tenantId?: string;
  createdFrom?: string; createdTo?: string;
  /** Phase 3 (TW-013, BD-28): a JobType id, or NONE for "No Category". */
  jobTypeId?: string;
};

/** Phase 3 (TW-013, BD-28): sentinel for employees without a job category. */
export const NO_JOB_CATEGORY = 'NONE';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Phase 2: validated creation-date range (YYYY-MM-DD, inclusive). Null when absent. */
function createdRange(from?: string, to?: string): { gte?: Date; lte?: Date } | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const parse = (v: string, end: boolean): Date => {
    const d = new Date(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
    if (!day.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
      throw new BadRequestException({ code: 'EMPLOYEE.DATE_INVALID', message: `Invalid date ${String(v).slice(0, 40)}` });
    }
    return d;
  };
  if (!from && !to) return null;
  return { ...(from ? { gte: parse(from, false) } : {}), ...(to ? { lte: parse(to, true) } : {}) };
}
import { Injectable, NotFoundException, ConflictException, ForbiddenException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIF_EVENTS } from '../notifications/notification-events';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { buildSuperUserTenantWhere, assertRequestedTenantExists, isPlatformAuthority } from '../saas/prisma/super-user-tenant-filter';
import { applySuperTenantReassignment } from '../saas/platform-admin/super-tenant-edit';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/dto/pagination-response.dto';
import * as ExcelJS from 'exceljs';
import { tServer, ServerLocale } from '../common/i18n/server-translate';
import { DocumentAccessPolicy, DocumentCaller } from '../documents/document-access.policy';
import { sessionTenantRecordWhere } from '../auth/tenant-authority';
import { guardString, guardBoolean } from '../common/validation/body-guards';

/**
 * Phase 2.33 — Employees reads-first TenantPrisma pilot.
 *
 * READ paths route through `pilot.client()` and spread
 * `scope.tenantWhere()` when the pilot scope is active. Production
 * default (flag off) is byte-identical to pre-2.33.
 *
 * WRITE / mutation / storage paths (`create`, `update`, `remove`,
 * `updateStatus`, `uploadPhoto`, `grant/update/revokeAgencyAccess`)
 * stay on `legacyPrisma` and are tagged `phase234-pilot-scope`,
 * `phase234-pilot-scope-precheck`, `phase234-storage-guard`, or
 * `phase234-agency-gate` (Phase 2.34) — except the intentionally
 * global identifier sequence and email-uniqueness sites which keep
 * `phase233-global`.
 *
 * `Employee.email`, `Employee.employeeNumber` stay globally unique
 * (Phase 3 product). Identifier raw SQL stays global.
 */
// Agency roles (UI finding F-6). Kept equal to AGENCY_READ_ROLES in the
// controller; ui-findings-http.mjs checks both.
const EMPLOYEE_AGENCY_ROLES = ['Agency Manager', 'Agency User'];

/** The agency visibility predicate: own agency OR an explicit canView grant.
 *  With no agency it matches nothing (fail closed), never everything. */
function agencyScopeOr(agencyId: string | undefined | null, grantedIds: string[]): any {
  if (!agencyId) return { id: { in: [] as string[] } };
  return {
    OR: [
      { agencyId },
      ...(grantedIds.length > 0 ? [{ id: { in: grantedIds } }] : []),
    ],
  };
}

@Injectable()
export class EmployeesService {
  constructor(
    private legacyPrisma: PrismaService,
    private storage: StorageService,
    private pilot: PilotPrismaAccessor,
    @Optional() private notifications?: NotificationsService,
  ) {
    this.documentAccess = new DocumentAccessPolicy(legacyPrisma);
  }

  /** Phase 1.1-B (SEC-07) — document sub-resources decide through the central document policy. */
  private readonly documentAccess: DocumentAccessPolicy;

  /**
   * Phase 1.1-B (SEC-07) — gate for /employees/:id/documents|compliance|
   * certifications. The employee's tenant must be the caller's selected
   * tenant (platform: any) — the same owner-authoritative rule as the
   * document endpoints, independent of the inert pilot scope. The existing
   * agency-actor rules of findOne() still apply on top. Returns the extra
   * Document predicate for a legacy owner without a tenant.
   */
  private async documentOwnerScope(id: string, actor: any, caller: DocumentCaller): Promise<Record<string, any>> {
    await this.findOne(id, actor);
    const owner = await this.documentAccess.ownerOf(this.legacyPrisma, 'EMPLOYEE', id);
    if (caller.kind === 'user' && !caller.platform) {
      if (!owner.exists || (owner.tenantId && owner.tenantId !== caller.selectedTenantId)) {
        throw new NotFoundException('Employee not found');
      }
    }
    // Phase 1.1-C (REV-027 / REV-029): exactly the documents the caller may
    // READ through the document endpoints — read capability (employees:read
    // alone grants no document access; attendance:read only ATTENDANCE
    // files), owner-authoritative tenant, conflicting metadata excluded.
    return { AND: [await this.documentAccess.listScope(caller)] };
  }

  /** Same staff group used by the applicants module — HR Manager runs
   *  status transitions; Recruiter wants to know their hires went on
   *  leave / terminated; System Admin is always in. */
  private static readonly EMPLOYEE_NOTIFY_ROLES = ['System Admin', 'HR Manager', 'Recruiter'];

  private readonly logger = new Logger('EmployeesService');

  /** Pilot-aware Prisma surface used by READ paths only. Mutation
   *  paths use `legacyPrisma` directly. */
  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  private scope(): PilotScope {
    return getPilotScope(this.pilot, 'employees');
  }

  /**
   * Phase 2.34 — parent gate. Loads the employee through the pilot
   * client with `tenantWhere()`. Cross-tenant ids raise 404.
   * Legacy mode reduces to plain by-id lookup (`tenantWhere()` ⇒ {}).
   */
  private async findEmployeeOrFail(id: string) {
    const t = this.scope().tenantWhere();
    const e = await this.prisma.employee.findFirst({ where: { id, deletedAt: null, ...t } }); // @tenant-reviewed: phase234-pilot-scope (parent gate)
    if (!e) throw new NotFoundException('Employee not found');
    return e;
  }

  /**
   * Phase 2.34 — agency tenant gate. Loads the agency through the
   * pilot client with `tenantWhere()`. Cross-tenant agency ids
   * raise 404 BEFORE any agency-access mutation.
   */
  private async findAgencyOrFail(id: string) {
    const t = this.scope().tenantWhere();
    const a = await this.prisma.agency.findFirst({ where: { id, deletedAt: null, ...t } }); // @tenant-reviewed: phase234-agency-gate
    if (!a) throw new NotFoundException('Agency not found');
    return a;
  }

  /**
   * External tenant = user attached to any agency that is not the
   * Tempworks root (`isSystem=true`). Such users are scoped to their
   * own agency regardless of their role name, so an HR Manager in an
   * external agency is treated the same as an Agency Manager.
   */
  private isExternalActor(actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean }): boolean {
    if (!actor) return false;
    // UI finding F-6: an agency role is always scoped to its own agency,
    // whatever the agency. It never gets the tenant-wide view, not even from
    // the root agency, and without an agency it sees nothing (agencyScopeOr).
    if (EMPLOYEE_AGENCY_ROLES.includes(String(actor.role ?? ''))) return true;
    return !!actor.agencyId && actor.agencyIsSystem !== true;
  }

  /**
   * Phase 2 (TW-010 / TW-011 / TW-014) — the ONE list predicate shared by
   * the list, its total, the KPI counters and the filter-set export: agency
   * visibility and grants, tenant scope (selected tenant or the authorized
   * aggregate set, BD-05), search, status, agency, nationality, drivers-only
   * and creation-date range. Every part is AND-ed with the scope.
   */
  private async listWhere(
    query: EmployeeListQuery,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null; readTenants?: any[] },
  ): Promise<any> {
    const { search, agencyId, status, nationality, driversOnly } = query;
    // Phase 2 (BD-26): a status outside the stored enum is a validation
    // error (400), not a database error (500). Historical statuses
    // (INACTIVE) remain valid query values; only the UI hides them.
    if (status !== undefined && status !== null && status !== '' && !(EMPLOYEE_STATUSES as readonly string[]).includes(String(status))) {
      throw new BadRequestException({ code: 'EMPLOYEE.STATUS_INVALID', message: `Invalid employee status ${String(status).slice(0, 40)}`, params: { allowed: EMPLOYEE_STATUSES.join(', ') } });
    }
    const created = createdRange(query.createdFrom, query.createdTo);

    const where: any = { deletedAt: null, ...this.scope().tenantWhere() }; // @tenant-reviewed: phase233-pilot-scope

    // External tenants — every role inside a non-system agency — can
    // only see employees granted via EmployeeAgencyAccess with
    // canView=true. Employee.agencyId (origin) is intentionally
    // ignored. Tempworks-root users (isSystem=true) and System Admin
    // keep the global view. The pilot tenant predicate above is
    // additive: `tenantId AND id IN (granted)`.
    if (this.isExternalActor(actor)) {
      // Phase 2B (#35) — an external agency user (e.g. Agency Manager)
      // sees employees they were explicitly granted via
      // EmployeeAgencyAccess, PLUS every employee assigned to their own
      // agency (same-tenant + same-agency = automatic view). Cross-tenant
      // / cross-agency access still requires an explicit grant.
      const grants = !actor!.agencyId ? [] : await this.prisma.employeeAgencyAccess.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck (relation by employeeId; gated parents are tenant-scoped)
        where: { agencyId: actor!.agencyId!, canView: true },
        select: { employeeId: true },
      });
      const allowedIds = grants.map(g => g.employeeId);
      // Phase 1.2 (BD-05, SEC-04): the visibility scope is an AND-ed
      // predicate, so a search or the drivers filter (both OR lists) can
      // only narrow it — never replace it.
      where.AND = [...(where.AND ?? []), agencyScopeOr(actor!.agencyId, allowedIds)];
    }
    // Phase 2 (BD-16, BD-29): normalised full-name search (every word in
    // first or last name) OR employee number / e-mail / licence number.
    // AND-ed: it narrows the agency, tenant and grant predicates, never
    // replaces them.
    const searchWhere = personSearchWhere(search, { nameFields: EMPLOYEE_NAME_FIELDS, identifierFields: EMPLOYEE_IDENTIFIER_FIELDS });
    if (searchWhere) where.AND = [...(where.AND ?? []), searchWhere];
    if (agencyId) where.agencyId = agencyId;
    if (status) where.status = status;
    if (nationality) where.nationality = { contains: nationality, mode: 'insensitive' };

    // SUPER USER tenant filter — platform admins only. Ignored otherwise.
    await assertRequestedTenantExists(actor, query.tenantId, this.legacyPrisma.tenant);
    const tenantPredicate = buildSuperUserTenantWhere(actor, query.tenantId);
    if (tenantPredicate) where.AND = [...(where.AND ?? []), tenantPredicate];
    // Phase 1.2 (BD-05): a non-platform caller sees the tenant it is working
    // in — its home-agency employees and its agency's grants do not follow
    // it into another tenant (multi-membership users).
    const sessionPredicate = sessionTenantRecordWhere(actor);
    if (sessionPredicate) where.AND = [...(where.AND ?? []), sessionPredicate];

    // Phase 2: a query string 'false' no longer counts as true.
    if (driversOnly === true || driversOnly === 'true') {
      // Include employees who have a licence field OR any job type assigned
      // (job type covers cases like "Flatbed Driver" with no licence yet entered).
      // Phase 1.2 (SEC-04): AND-ed with the search, never merged into it
      // (merging made "search OR any driver" match every driver).
      where.AND = [...(where.AND ?? []), {
        OR: [
          { licenseNumber:  { not: null } },
          { licenseCategory: { not: null } },
          { jobTypeId:      { not: null } },
        ],
      }];
    }

    if (created) where.AND = [...(where.AND ?? []), { createdAt: created }];

    // Phase 3 (TW-013, BD-28): job category filter, server-side and before
    // pagination, so the list, its total, the KPI counters and the
    // filter-set export all respect it. NONE = no category assigned. An
    // unknown or deleted category is a validation error, never "match all".
    const jobTypeId = query.jobTypeId;
    if (jobTypeId !== undefined && jobTypeId !== null && jobTypeId !== '') {
      if (jobTypeId === NO_JOB_CATEGORY) {
        where.AND = [...(where.AND ?? []), { jobTypeId: null }];
      } else {
        const valid = typeof jobTypeId === 'string' && UUID_RE.test(jobTypeId)
          && !!(await this.legacyPrisma.jobType.findFirst({ where: { id: jobTypeId, deletedAt: null }, select: { id: true } })); // @tenant-reviewed: phase3-job-category (global catalog, existence only)
        if (!valid) {
          throw new BadRequestException({ code: 'EMPLOYEE.JOB_CATEGORY_INVALID', message: 'Unknown job category', params: { jobTypeId: String(jobTypeId).slice(0, 40) } });
        }
        where.AND = [...(where.AND ?? []), { jobTypeId }];
      }
    }
    return where;
  }

  /** Phase 3 (TW-013, BD-28): a written job category must exist (not deleted). */
  private async assertJobCategory(jobTypeId: unknown): Promise<void> {
    if (jobTypeId === undefined || jobTypeId === null) return;
    const ok = typeof jobTypeId === 'string' && UUID_RE.test(jobTypeId)
      && !!(await this.legacyPrisma.jobType.findFirst({ where: { id: jobTypeId, deletedAt: null }, select: { id: true } })); // @tenant-reviewed: phase3-job-category (global catalog, existence only)
    if (!ok) throw new BadRequestException({ code: 'EMPLOYEE.JOB_CATEGORY_INVALID', message: 'Unknown job category', params: { jobTypeId: String(jobTypeId).slice(0, 40) } });
  }

  async findAll(
    query: EmployeeListQuery,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null; readTenants?: any[] },
  ) {
    const { page = 1, limit = 20, sortBy = 'createdAt', sortOrder = 'desc' } = query;
    const skip = (Number(page) - 1) * Number(limit);
    const where = await this.listWhere(query, actor);
    const allowedSorts = ['createdAt', 'updatedAt', 'firstName', 'lastName', 'email', 'status', 'employeeNumber', 'nationality'];
    const orderField = allowedSorts.includes(String(sortBy)) ? String(sortBy) : 'createdAt';
    const orderDir = sortOrder === 'asc' ? 'asc' : 'desc';

    const [data, total] = await Promise.all([
      this.prisma.employee.findMany({ // @tenant-reviewed: phase233-pilot-scope
        where, skip, take: Number(limit),
        // `id` breaks ties: without a unique last key, rows with equal sort
        // values have no defined order, and OFFSET pages can repeat or skip
        // a row (AGG-PAGINATION-01; doc 100 §18 item 9). Query-only change.
        orderBy: [{ [orderField]: orderDir }, { id: orderDir }],
        include: {
          agency:   { select: { id: true, name: true, tenantId: true } },
          jobType:  { select: { id: true, name: true } },
        },
      }),
      this.prisma.employee.count({ where }), // @tenant-reviewed: phase233-pilot-scope
    ]);

    return PaginatedResponse.create(data, total, page, limit);
  }

  /**
   * Phase 2 (BD-25, TW-010) — Employees page counters for exactly the
   * applied filters (same predicate as the list and its total). `total` is
   * the list total; the status tiles count inside it.
   */
  async kpis(
    query: EmployeeListQuery,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null; readTenants?: any[] },
  ) {
    const where = await this.listWhere(query, actor);
    const and = (extra: any) => ({ ...where, AND: [...(where.AND ?? []), extra] });
    const [total, active, onboarding, pending, onLeave] = await Promise.all([
      this.prisma.employee.count({ where }), // @tenant-reviewed: phase233-pilot-scope
      this.prisma.employee.count({ where: and({ status: 'ACTIVE' }) }), // @tenant-reviewed: phase233-pilot-scope
      this.prisma.employee.count({ where: and({ status: 'ONBOARDING' }) }), // @tenant-reviewed: phase233-pilot-scope
      this.prisma.employee.count({ where: and({ status: 'PENDING' }) }), // @tenant-reviewed: phase233-pilot-scope
      this.prisma.employee.count({ where: and({ status: 'ON_LEAVE' }) }), // @tenant-reviewed: phase233-pilot-scope
    ]);
    return { total, active, onboarding, pending, onLeave };
  }

  async findOne(
    id: string,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean },
    opts?: { require?: 'view' | 'edit' },
  ) {
    const t = this.scope().tenantWhere();
    const employee = await this.prisma.employee.findFirst({ // @tenant-reviewed: phase233-pilot-scope
      where: { id, deletedAt: null, ...t },
      // Cast to any because the `createdBy` relation was added to the
      // Prisma schema in the same change that introduced it; a running
      // tsc --watch won't see the regenerated client until the process
      // is restarted. The relation resolves fine at runtime.
      include: {
        agency:   true,
        jobType:  { select: { id: true, name: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        employeeStages: { include: { stage: true, assignedTo: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { stage: { order: 'asc' } } },
      } as any,
    });
    if (!employee) throw new NotFoundException('Employee not found');

    if (this.isExternalActor(actor)) {
      if (!actor!.agencyId) throw new ForbiddenException('Access to this employee has not been granted to your agency');
      // Phase 2B (#35) — same-agency auto-grant: an external agency
      // user automatically sees employees whose agencyId matches their
      // own (same-tenant via the findFirst tenant predicate above).
      // For view-only we short-circuit; for edit we still require an
      // explicit grant (canEdit) so agencies can't unilaterally mutate
      // shared records without being told they can.
      const isSameAgency = !!actor!.agencyId && (employee as any).agencyId === actor!.agencyId;
      const need = opts?.require ?? 'view';
      if (isSameAgency && need === 'view') {
        return employee;
      }
      const grant = await this.prisma.employeeAgencyAccess.findUnique({ // @tenant-reviewed: phase233-pilot-scope-precheck (parent gated above)
        where: { employeeId_agencyId: { employeeId: id, agencyId: actor!.agencyId! } },
      });
      if (!grant && !isSameAgency) throw new ForbiddenException('Access to this employee has not been granted to your agency');
      if (need === 'view' && grant && !grant.canView) {
        throw new ForbiddenException('View access to this employee has not been granted to your agency');
      }
      // Edit still requires an explicit grant (same-agency does NOT auto-grant edit).
      if (need === 'edit' && !grant?.canEdit) {
        throw new ForbiddenException('Edit access to this employee has not been granted to your agency');
      }
    }

    return employee;
  }

  /**
   * Whether the caller's agency may edit this employee: an explicit grant with
   * canEdit (the same-agency auto-grant covers viewing only). Called after the
   * caller has been allowed to read the employee.
   */
  async agencyCanEdit(employeeId: string, agencyId?: string | null): Promise<boolean> {
    if (!agencyId) return false;
    const grant = await this.prisma.employeeAgencyAccess.findUnique({ // @tenant-reviewed: phase233-pilot-scope-precheck (parent gated by the caller)
      where: { employeeId_agencyId: { employeeId, agencyId } },
      select: { canEdit: true },
    });
    return grant?.canEdit === true;
  }

  // ── Per-employee agency access grants (admin-only) ──────────────────────────

  async listAgencyAccess(employeeId: string) {
    const t = this.scope().tenantWhere();
    const employee = await this.prisma.employee.findFirst({ // @tenant-reviewed: phase233-pilot-scope (parent gate)
      where: { id: employeeId, deletedAt: null, ...t },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    return this.prisma.employeeAgencyAccess.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck
      where: { employeeId },
      include: { agency: { select: { id: true, name: true } } },
      orderBy: { grantedAt: 'desc' },
    });
  }

  async grantAgencyAccess(
    employeeId: string,
    agencyId: string,
    dto: { notes?: string; canView?: boolean; canEdit?: boolean } = {},
    actorId?: string,
  ) {
    // Phase 7A (E3): typed body ("false" or an object agencyId was a 500 at
    // the upsert, after the object had matched as a Prisma filter).
    guardString(agencyId, 'agencyId', { max: 64, nonEmpty: true });
    guardBoolean(dto?.canView, 'canView', { optional: true });
    guardBoolean(dto?.canEdit, 'canEdit', { optional: true });
    guardString(dto?.notes, 'notes', { optional: true, nullable: true, max: 2000 });
    // Phase 2.34 — both target sides are tenant-gated in pilot mode.
    // In legacy mode the gates collapse to plain by-id lookups
    // (`tenantWhere()` → `{}`) — byte-equivalent to pre-2.34 behaviour
    // since the prior code already required `deletedAt: null` on both.
    await this.findEmployeeOrFail(employeeId);
    await this.findAgencyOrFail(agencyId);
    const canView = dto.canView ?? true;
    const canEdit = dto.canEdit ?? true;
    // If the caller sets both flags to false we delete the row instead
    // of persisting a useless "no access" grant — keeps the table tidy
    // and makes revoke from the UI symmetric with delete.
    if (!canView && !canEdit) {
      await this.legacyPrisma.employeeAgencyAccess.deleteMany({ // @tenant-reviewed: phase234-agency-gate (gates above)
        where: { employeeId, agencyId },
      });
      return { employeeId, agencyId, canView: false, canEdit: false, deleted: true };
    }
    const grant = await this.legacyPrisma.employeeAgencyAccess.upsert({ // @tenant-reviewed: phase234-agency-gate (gates above)
      where:  { employeeId_agencyId: { employeeId, agencyId } },
      create: { employeeId, agencyId, notes: dto.notes, grantedById: actorId, canView, canEdit },
      update: { notes: dto.notes, grantedById: actorId, grantedAt: new Date(), canView, canEdit },
    });
    return grant;
  }

  async updateAgencyAccess(
    employeeId: string,
    agencyId: string,
    dto: { canView?: boolean; canEdit?: boolean; notes?: string },
    actorId?: string,
  ) {
    // Phase 7A (E3): typed body (a non-boolean flag was a 500).
    guardBoolean(dto?.canView, 'canView', { optional: true });
    guardBoolean(dto?.canEdit, 'canEdit', { optional: true });
    guardString(dto?.notes, 'notes', { optional: true, nullable: true, max: 2000 });
    // Phase 2.34 — gate both sides BEFORE the access-row lookup so a
    // foreign-tenant employee or agency cannot drive any update.
    await this.findEmployeeOrFail(employeeId);
    await this.findAgencyOrFail(agencyId);
    const existing = await this.legacyPrisma.employeeAgencyAccess.findUnique({ // @tenant-reviewed: phase234-agency-gate (gates above)
      where: { employeeId_agencyId: { employeeId, agencyId } },
    });
    if (!existing) throw new NotFoundException('No grant for that employee/agency pair');
    const canView = dto.canView ?? existing.canView;
    const canEdit = dto.canEdit ?? existing.canEdit;
    if (!canView && !canEdit) {
      await this.legacyPrisma.employeeAgencyAccess.delete({ // @tenant-reviewed: phase234-agency-gate
        where: { employeeId_agencyId: { employeeId, agencyId } },
      });
      return { employeeId, agencyId, canView: false, canEdit: false, deleted: true };
    }
    return this.legacyPrisma.employeeAgencyAccess.update({ // @tenant-reviewed: phase234-agency-gate
      where: { employeeId_agencyId: { employeeId, agencyId } },
      data: {
        canView, canEdit,
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        grantedById: actorId,
      },
    });
  }

  async revokeAgencyAccess(employeeId: string, agencyId: string) {
    // Phase 2.34 — gate both sides BEFORE delete.
    await this.findEmployeeOrFail(employeeId);
    await this.findAgencyOrFail(agencyId);
    try {
      await this.legacyPrisma.employeeAgencyAccess.delete({ // @tenant-reviewed: phase234-agency-gate
        where: { employeeId_agencyId: { employeeId, agencyId } },
      });
    } catch {
      throw new NotFoundException('No grant for that employee/agency pair');
    }
    return { message: 'Access revoked' };
  }

  async create(
    dto: CreateEmployeeDto,
    actorId?: string,
    actor?: { role: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null },
  ) {
    const existing = await this.legacyPrisma.employee.findFirst({ where: { email: dto.email, deletedAt: null } }); // @tenant-reviewed: phase233-global (Employee.email globally unique — Phase 3)
    if (existing) throw new ConflictException('Employee with this email already exists');

    // Get all workflow stages to initialize
    const stages = await this.legacyPrisma.stageTemplate.findMany({ where: { isActive: true }, orderBy: { order: 'asc' } }); // @tenant-reviewed: phase233-global (StageTemplate is a global catalog)

    const employeeNumber = await this.generateEmployeeNumber();
    // Drop agencyId (resolved server-side) and tenantId (never trusted on
    // create — tenant comes from scope().tenantData()).
    const { agencyId: dtoAgencyId, tenantId: _ignoredTenantId, ...rest } = dto as any;

    // Server-authoritative agency assignment.
    //   • External actor (Agency User/Manager): pin to caller's agency,
    //     ignoring any value submitted in the body.
    //   • Internal actor (System Admin / HR Manager / etc.): may pick
    //     any agency, but it MUST belong to the active tenant —
    //     findAgencyOrFail() raises 404 for cross-tenant ids and so
    //     the bad assignment never reaches the database.
    let resolvedAgencyId: string | undefined = dtoAgencyId ?? undefined;
    if (actor && this.isExternalActor(actor) && actor.agencyId) {
      resolvedAgencyId = actor.agencyId;
    } else if (resolvedAgencyId) {
      await this.findAgencyOrFail(resolvedAgencyId);
      // Belt-and-braces tenant guard (findAgencyOrFail only scopes by
      // tenant when the pilot is active): a non-platform caller cannot
      // attach an agency from a different tenant.
      await this.assertAgencyInTenant(resolvedAgencyId, actor);
    }

    await this.assertJobCategory((dto as any).jobTypeId);
    const tdata = this.scope().tenantData();
    const employee = await this.legacyPrisma.employee.create({ // @tenant-reviewed: phase234-pilot-scope (writes tenantId via scope.tenantData)
      data: {
        ...rest,
        employeeNumber,
        dateOfBirth: new Date(dto.dateOfBirth),
        status: (dto.status as any) || 'PENDING',
        ...(resolvedAgencyId ? { agencyId: resolvedAgencyId } : {}),
        // Employees created directly from the dashboard are always
        // staff-initiated — the public /apply flow produces an
        // applicant, not an employee.
        createdById: actorId ?? null,
        source: 'STAFF_CREATED',
        employeeStages: {
          create: stages.map((stage) => ({
            stageId: stage.id,
            status: 'PENDING',
          })),
        },
        ...tdata,
        // Phase 1B (#23) — default the new employee's tenant to the
        // caller's active tenant when the pilot scope didn't supply one
        // (e.g. pilot off). Prevents SUPER-created employees from
        // landing with a NULL tenant and orphaning their attendance /
        // financial / document records.
        ...(!(tdata as any).tenantId && actor?.tenantId ? { tenantId: actor.tenantId } : {}),
      } as any,
      include: { agency: { select: { id: true, name: true } } },
    });

    // Auto-grant the owning agency view + edit access on the new
    // employee. Without this row the agency's users wouldn't see the
    // record they just created (the per-employee Agency Access list
    // would render empty), even though the Employee.agencyId column
    // points at them. Mirrors the convertToEmployee path so the two
    // creation routes behave identically.
    if (resolvedAgencyId) {
      await this.grantAgencyAccess(
        employee.id,
        resolvedAgencyId,
        { canView: true, canEdit: true, notes: 'Auto-granted on employee creation' },
        actorId,
      );
    }

    return employee;
  }

  private async generateEmployeeNumber(): Promise<string> {
    const now = new Date();
    const yyyy = now.getFullYear().toString();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const prefix = `E${yyyy}${mm}`;

    // @tenant-reviewed: phase233-global (Employee.employeeNumber globally unique — Phase 3 product)
    const result: any[] = await this.legacyPrisma.$queryRaw`
      SELECT COALESCE(MAX(
        CAST(SUBSTRING("employeeNumber" FROM 8) AS INTEGER)
      ), 0) + 1 AS next_serial
      FROM employees
      WHERE "employeeNumber" IS NOT NULL
        AND "employeeNumber" LIKE ${prefix + '%'}
    `;

    const serial = result[0]?.next_serial ?? 1;
    return `${prefix}${String(serial).padStart(5, '0')}`;
  }

  async update(
    id: string,
    dto: Partial<CreateEmployeeDto>,
    _actorId?: string,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null },
  ) {
    // Edit path: external tenants need a grant with canEdit=true.
    const existing = await this.findOne(id, actor, { require: 'edit' });
    const data: any = { ...dto };
    if (dto.dateOfBirth) data.dateOfBirth = new Date(dto.dateOfBirth);
    // §4.11 — contract date columns. Capture the pre-update end-date
    // BEFORE the write so the EMPLOYEE_CONTRACT_RENEWED detection below
    // has a clean comparison point.
    if ('contractStartDate' in dto) {
      data.contractStartDate = dto.contractStartDate ? new Date(dto.contractStartDate) : null;
    }
    if ('contractEndDate' in dto) {
      data.contractEndDate = dto.contractEndDate ? new Date(dto.contractEndDate) : null;
    }
    const prevContractEnd: Date | null = (existing as any).contractEndDate ?? null;
    // Tenant guard: a non-platform caller may only assign a recruitment
    // agency that belongs to their own tenant. The picker is already
    // tenant-scoped, but this rejects a spoofed cross-tenant agencyId
    // sent straight to the API. Platform admins bypass (they reassign
    // tenants explicitly via applySuperTenantReassignment).
    await this.assertAgencyInTenant((dto as any).agencyId, actor);
    await this.assertJobCategory((dto as any).jobTypeId);
    // SUPER-only tenant reassignment (strips tenantId for everyone else).
    // On a tenant change, a foreign agency is dropped to stay consistent.
    await applySuperTenantReassignment(this.legacyPrisma, _actorId, data, (existing as any).agencyId);
    const updated = await this.legacyPrisma.employee.update({
      where: { id }, data,
      include: { agency: { select: { id: true, name: true } } },
    }); // @tenant-reviewed: phase234-pilot-scope-precheck

    // §4.11 EMPLOYEE_CONTRACT_RENEWED — fires when the contract end
    // date moves forward (or fills a null end with status=ACTIVE).
    // Same-or-earlier dates are silent (corrections / typo fixes).
    // The expiring + ended events are handled by the cron so a single
    // edit doesn't fire three notifications for the same change.
    const nextContractEnd: Date | null = (updated as any).contractEndDate ?? null;
    const renewed =
      (nextContractEnd && (!prevContractEnd || nextContractEnd.getTime() > prevContractEnd.getTime())) ||
      (nextContractEnd === null && (updated as any).status === 'ACTIVE' && prevContractEnd !== null);
    if (renewed && nextContractEnd) {
      const displayName = [(updated as any).firstName, (updated as any).lastName].filter(Boolean).join(' ');
      this.notifications?.notifyUsersByRoles(
        EmployeesService.EMPLOYEE_NOTIFY_ROLES,
        NOTIF_EVENTS.EMPLOYEE_CONTRACT_RENEWED,
        'Contract renewed',
        `${displayName || 'An employee'} has a new contract end date: ${nextContractEnd.toISOString().slice(0, 10)}.`,
        'EMPLOYEE',
        id,
        {
          titleKey: 'events.employeeContractRenewed.title',
          messageKey: 'events.employeeContractRenewed.body',
          params: {
            fullName: displayName,
            previousEnd: prevContractEnd ? prevContractEnd.toISOString().slice(0, 10) : null,
            newEnd: nextContractEnd.toISOString().slice(0, 10),
          },
        },
      ).catch(e => this.logger.error('Employee contract-renewed notification error:', e));
    }

    return updated;
  }

  // ── Profile lock ────────────────────────────────────────────────────────────
  //
  // §4.11 EMPLOYEE_PROFILE_LOCKED. Admins flip the lock to prevent the
  // employee from editing their own profile. Both the affected
  // employee (when they hold a user account) and HR managers hear the
  // toggle. Idempotent — re-applying the same state is silent.

  async setProfileLock(
    employeeId: string,
    locked: boolean,
    actorId?: string,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean },
  ) {
    const existing = await this.findOne(employeeId, actor, { require: 'edit' });
    const wasLocked = !!(existing as any).profileLocked;
    if (wasLocked === locked) {
      return existing;
    }
    const updated = await this.legacyPrisma.employee.update({
      where: { id: employeeId },
      data: ({
        profileLocked: locked,
        profileLockedAt: locked ? new Date() : null,
        profileLockedBy: locked ? (actorId ?? null) : null,
      } as any),
      include: { agency: { select: { id: true, name: true } } },
    });

    // Notify the affected employee's user account (if any) + HR. Look
    // up the user account by matching email — Employees and Users are
    // linked by email today.
    const employeeUser = (updated as any).email
      ? await this.legacyPrisma.user.findFirst({
          where: { email: (updated as any).email, deletedAt: null },
          select: { id: true },
        })
      : null;
    const displayName = [(updated as any).firstName, (updated as any).lastName].filter(Boolean).join(' ');
    const title = locked ? 'Profile locked' : 'Profile unlocked';
    const message = locked
      ? `${displayName || 'Your profile'} has been locked by an administrator. You cannot edit it until it is unlocked.`
      : `${displayName || 'Your profile'} has been unlocked. You can resume editing.`;

    if (employeeUser?.id) {
      this.notifications?.notifyUsers(
        [employeeUser.id],
        NOTIF_EVENTS.EMPLOYEE_PROFILE_LOCKED,
        title,
        message,
        'EMPLOYEE',
        employeeId,
        {
          titleKey: locked ? 'events.employeeProfileLocked.title' : 'events.employeeProfileUnlocked.title',
          messageKey: locked ? 'events.employeeProfileLocked.body' : 'events.employeeProfileUnlocked.body',
          params: { fullName: displayName, locked },
        },
      ).catch(e => this.logger.error('Employee profile-lock notification (employee) error:', e));
    }

    // HR cohort — same event, different recipient set.
    this.notifications?.notifyUsersByRoles(
      EmployeesService.EMPLOYEE_NOTIFY_ROLES,
      NOTIF_EVENTS.EMPLOYEE_PROFILE_LOCKED,
      title,
      `${displayName || 'An employee'} profile was ${locked ? 'locked' : 'unlocked'}.`,
      'EMPLOYEE',
      employeeId,
      {
        titleKey: locked ? 'events.employeeProfileLocked.title' : 'events.employeeProfileUnlocked.title',
        messageKey: locked ? 'events.employeeProfileLocked.body' : 'events.employeeProfileUnlocked.body',
        params: { fullName: displayName, locked },
      },
    ).catch(e => this.logger.error('Employee profile-lock notification (HR) error:', e));

    return updated;
  }

  /**
   * Reject any attempt by a non-platform caller to attach a recruitment
   * agency that lives in a different tenant. No-op when no agency is
   * being set, for platform authorities, or when the caller's token
   * carries no tenantId (nothing to compare against).
   */
  private async assertAgencyInTenant(
    agencyId: string | undefined | null,
    actor?: { role?: string; agencyIsSystem?: boolean; tenantId?: string | null },
  ): Promise<void> {
    if (!agencyId) return;
    if (isPlatformAuthority(actor)) return;
    const callerTenantId = (actor?.tenantId ?? '').toString().trim();
    if (!callerTenantId) return;
    const agency = await this.legacyPrisma.agency.findFirst({
      where: { id: agencyId, deletedAt: null },
      select: { tenantId: true },
    });
    if (!agency || (agency.tenantId && agency.tenantId !== callerTenantId)) {
      throw new ForbiddenException({
        code: 'AGENCY.CROSS_TENANT',
        message: 'You can only assign a recruitment agency that belongs to your own tenant.',
      });
    }
  }

  async uploadPhoto(id: string, file: Express.Multer.File) {
    // Phase 2.34 — storage guard. Resolve through the pilot-aware
    // tenant gate BEFORE writing bytes to storage. Cross-tenant ids
    // raise 404 BEFORE `storage.uploadFile` is called. Legacy mode
    // collapses `tenantWhere()` to {} ⇒ tenant-agnostic by-id lookup.
    const t = this.scope().tenantWhere();
    const employee = await this.prisma.employee.findFirst({ // @tenant-reviewed: phase234-storage-guard
      where: { id, deletedAt: null, ...t },
      select: { firstName: true, lastName: true, photoUrl: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');

    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `employees/${id}/photos`,
      contentType: file.mimetype,
      originalName: file.originalname,
      inline: true,
    });

    const updated = await this.legacyPrisma.employee.update({ // @tenant-reviewed: phase234-pilot-scope-precheck (storage guard above is tenant-scoped)
      where: { id },
      data: { photoUrl: upload.url },
      include: { agency: { select: { id: true, name: true } } },
    });

    if (employee.photoUrl && employee.photoUrl !== upload.url) {
      await this.storage.deleteFileByUrlOrKey(employee.photoUrl);
    }

    return updated;
  }

  /**
   * Get the banking/salary profile for a converted employee.
   * Looks up the ApplicantFinancialProfile via the employeeId link
   * that is set during Candidate→Employee conversion.
   * Returns null if the employee was not converted from an applicant
   * or if no financial profile was created at the candidate stage.
   */
  async getFinancialProfile(id: string) {
    await this.findOne(id);
    const profile = await (this.prisma as any).applicantFinancialProfile.findUnique({ // @tenant-reviewed: phase233-pilot-scope-precheck (parent gated; employeeId is unique)
      where: { employeeId: id },
    });
    return profile ?? null;
  }

  async remove(id: string, actorId?: string, actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean }) {
    await this.findOne(id, actor, { require: 'edit' });
    // Stamp deletedBy so the Recycle Bin / Deleted Records page can show
    // who removed the row. Without this the column was always "—".
    await this.legacyPrisma.employee.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: actorId ?? null } }); // @tenant-reviewed: phase234-pilot-scope-precheck
    return { message: 'Employee deleted successfully' };
  }

  async updateStatus(id: string, status: string, _actorId?: string, actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean }) {
    const existing = await this.findOne(id, actor, { require: 'edit' });
    const previousStatus = (existing as any).status as string | undefined;
    const updated = await this.legacyPrisma.employee.update({ where: { id }, data: { status: status as any } }); // @tenant-reviewed: phase234-pilot-scope-precheck

    // Spec §4.11 — Employees: emit STATUS_CHANGED on real transitions
    // only (a no-op set to the same status doesn't spam the bell).
    if (previousStatus !== status) {
      const displayName = [(updated as any).firstName, (updated as any).lastName].filter(Boolean).join(' ');
      this.notifications?.notifyUsersByRoles(
        EmployeesService.EMPLOYEE_NOTIFY_ROLES,
        NOTIF_EVENTS.EMPLOYEE_STATUS_CHANGED,
        'Employee status changed',
        `${displayName || 'An employee'} is now ${status}.`,
        'EMPLOYEE',
        id,
        {
          titleKey: 'events.employeeStatusChanged.title',
          messageKey: 'events.employeeStatusChanged.body',
          params: {
            fullName: displayName,
            previousStatus: previousStatus ?? '',
            newStatus: status,
          },
        },
      ).catch(e => this.logger.error('Employee status-change notification error:', e));
    }
    return updated;
  }

  async getDocuments(id: string, archived: string | undefined, actor: any, caller: DocumentCaller) {
    const column = await this.documentOwnerScope(id, actor, caller);
    // Archive view: default hides archived ("No longer valid") docs so
    // the profile Documents tab shows only the active set. 'archived'
    // shows only archived; 'all' shows both.
    const archivedPredicate: any =
      archived === 'archived' ? { archivedAt: { not: null } } :
      archived === 'all'      ? {} :
                                { archivedAt: null };
    // Include documents the employee owns directly (entityType=EMPLOYEE)
    // AND documents uploaded as proof against any of the employee's
    // attendance days (entityType=ATTENDANCE, entityId IN their records),
    // so the Documents tab is the single place where every file linked
    // to the employee is visible.
    const attRecords = await (this.prisma as any).attendanceRecord.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck (parent employee gated above)
      where: { employeeId: id },
      select: { id: true },
    });
    const attendanceIds = attRecords.map((r: any) => r.id);
    return this.prisma.document.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck (parent gated; entityId-keyed)
      where: {
        deletedAt: null,
        ...archivedPredicate,
        ...column,
        OR: [
          { entityType: 'EMPLOYEE', entityId: id },
          ...(attendanceIds.length
            ? [{ entityType: 'ATTENDANCE' as any, entityId: { in: attendanceIds } }]
            : []),
        ],
      },
      include: { documentType: true, uploadedBy: { select: { firstName: true, lastName: true } }, verifiedBy: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getWorkflow(id: string) {
    await this.findOne(id);
    return this.prisma.employeeStage.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck
      where: { employeeId: id },
      include: { stage: true, assignedTo: { select: { id: true, firstName: true, lastName: true } } },
      orderBy: { stage: { order: 'asc' } },
    });
  }

  async getCompliance(id: string, actor: any, caller: DocumentCaller) {
    const column = await this.documentOwnerScope(id, actor, caller);
    const [docs, alerts] = await Promise.all([
      this.prisma.document.findMany({ where: { entityType: 'EMPLOYEE', entityId: id, deletedAt: null, ...column }, include: { documentType: true } }),
      this.prisma.complianceAlert.findMany({ where: { entityType: 'EMPLOYEE', entityId: id }, orderBy: { severity: 'desc' } }),               // @tenant-reviewed: phase233-pilot-scope-precheck
    ]);
    return { documents: docs, alerts };
  }

  async getCertifications(id: string, actor: any, caller: DocumentCaller) {
    const column = await this.documentOwnerScope(id, actor, caller);
    return this.prisma.document.findMany({
      where: { entityType: 'EMPLOYEE', entityId: id, deletedAt: null, ...column, documentType: { category: 'certification' } },
      include: { documentType: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getTraining(id: string) {
    await this.findOne(id);
    const stages = await this.prisma.employeeStage.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck
      where: { employeeId: id, stage: { category: 'TRAINING' } },
      include: { stage: true },
    });
    return stages;
  }

  async getPerformance(id: string) {
    const employee = await this.findOne(id);
    const completedStages = await this.prisma.employeeStage.count({ // @tenant-reviewed: phase233-pilot-scope-precheck
      where: { employeeId: id, status: 'COMPLETED' },
    });
    const totalStages = await this.prisma.employeeStage.count({ where: { employeeId: id } }); // @tenant-reviewed: phase233-pilot-scope-precheck
    const validDocs = await this.prisma.document.count({ where: { entityType: 'EMPLOYEE', entityId: id, status: 'VERIFIED', deletedAt: null } }); // @tenant-reviewed: phase233-pilot-scope-precheck
    const totalDocs = await this.prisma.document.count({ where: { entityType: 'EMPLOYEE', entityId: id, deletedAt: null } });                       // @tenant-reviewed: phase233-pilot-scope-precheck

    return {
      employee: { id: employee.id, firstName: employee.firstName, lastName: employee.lastName },
      workflowCompletion: totalStages > 0 ? Math.round((completedStages / totalStages) * 100) : 0,
      documentCompliance: totalDocs > 0 ? Math.round((validDocs / totalDocs) * 100) : 0,
      completedStages,
      totalStages,
      validDocuments: validDocs,
      totalDocuments: totalDocs,
    };
  }

  // ── XLSX Export ─────────────────────────────────────────────────────────────
  //
  // Same scoping rules as findAll — external tenants only see employees
  // granted via EmployeeAgencyAccess.canView; passing `ids` restricts to
  // those specific rows (for the "Export to Excel" button which always
  // runs on the selected set). Returns a workbook Buffer ready to stream.
  async exportExcel(
    query: EmployeeListQuery,
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null; readTenants?: any[] },
    ids?: string[],
    locale: ServerLocale = 'en',
  ): Promise<Buffer> {
    let items: any[];

    if (ids && ids.length > 0) {
      const where: any = { id: { in: ids }, deletedAt: null, ...this.scope().tenantWhere() }; // @tenant-reviewed: phase233-pilot-scope
      // Phase 1.3 (REV-038, BD-05): a selected-rows export has exactly the
      // visibility of the list — the tenant scope (selected tenant or the
      // authorized aggregate set) AND the agency visibility (own agency or
      // an explicit canView grant). Before, it used grants only and no
      // tenant scope, so it disagreed with the list in both directions.
      const sessionPredicate = sessionTenantRecordWhere(actor);
      if (sessionPredicate) where.AND = [...(where.AND ?? []), sessionPredicate];
      if (this.isExternalActor(actor)) {
        const grants = !actor!.agencyId ? [] : await this.prisma.employeeAgencyAccess.findMany({ // @tenant-reviewed: phase233-pilot-scope-precheck
          where: { agencyId: actor!.agencyId!, canView: true },
          select: { employeeId: true },
        });
        const allowedIds = grants.map(g => g.employeeId);
        where.AND = [...(where.AND ?? []), agencyScopeOr(actor!.agencyId, allowedIds)];
      }
      items = await this.prisma.employee.findMany({ // @tenant-reviewed: phase233-pilot-scope
        where,
        include: {
          agency:  { select: { id: true, name: true } },
          jobType: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
    } else {
      const big = { ...query, limit: 10000, page: 1 } as any;
      const result = await this.findAll(big, actor);
      items = (result as any).data;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TempWorks';
    workbook.created = new Date();

    // Resolve column headers via the export catalog so AR/DE/RU/SK/TR
    // exports match the requester's UI locale. EN fallback is automatic
    // when a translation is missing.
    const col = (key: string) => tServer(`employees.columns.${key}`, {}, locale, 'exports');
    const sheet = workbook.addWorksheet(
      tServer('employees.sheetName', {}, locale, 'exports'),
      { views: [{ state: 'frozen', ySplit: 1 }] },
    );

    sheet.columns = [
      { header: col('employeeNumber'),  key: 'employeeNumber',  width: 18 },
      { header: col('firstName'),       key: 'firstName',       width: 16 },
      { header: col('lastName'),        key: 'lastName',        width: 16 },
      { header: col('email'),           key: 'email',           width: 28 },
      { header: col('phone'),           key: 'phone',           width: 18 },
      { header: col('nationality'),     key: 'nationality',     width: 16 },
      { header: col('licenseNumber'),   key: 'licenseNumber',   width: 20 },
      { header: col('licenseCategory'), key: 'licenseCategory', width: 14 },
      { header: col('yearsExperience'), key: 'yearsExperience', width: 14 },
      { header: col('jobType'),         key: 'jobType',         width: 22 },
      { header: col('agency'),          key: 'agency',          width: 22 },
      { header: col('address'),         key: 'address',         width: 30 },
      { header: col('city'),            key: 'city',            width: 16 },
      { header: col('country'),         key: 'country',         width: 16 },
      { header: col('postalCode'),      key: 'postalCode',      width: 12 },
      { header: col('status'),          key: 'status',          width: 14 },
      { header: col('createdAt'),       key: 'createdAt',       width: 16, style: { numFmt: 'yyyy-mm-dd' } },
    ];

    sheet.getRow(1).eachCell((cell) => {
      cell.font      = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill      = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border    = { bottom: { style: 'thin', color: { argb: 'FF1D4ED8' } } };
    });
    sheet.getRow(1).height = 28;

    for (const e of items) {
      sheet.addRow({
        employeeNumber:  e.employeeNumber ?? '',
        firstName:       e.firstName ?? '',
        lastName:        e.lastName ?? '',
        email:           e.email ?? '',
        phone:           e.phone ?? '',
        nationality:     e.nationality ?? '',
        licenseNumber:   e.licenseNumber ?? '',
        licenseCategory: e.licenseCategory ?? '',
        yearsExperience: e.yearsExperience ?? '',
        jobType:         e.jobType?.name ?? '',
        agency:          e.agency?.name ?? '',
        address:         [e.addressLine1, e.addressLine2].filter(Boolean).join(', '),
        city:            e.city ?? '',
        country:         e.country ?? '',
        postalCode:      e.postalCode ?? '',
        status:          e.status ?? '',
        createdAt:       e.createdAt ? new Date(e.createdAt) : null,
      });
    }

    return Buffer.from(await workbook.xlsx.writeBuffer() as ArrayBuffer);
  }
}
