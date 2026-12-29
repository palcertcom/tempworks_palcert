import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationType } from '@prisma/client';
import {
  EVENT_TO_TYPE, NotifEventKey,
  NOTIF_EVENT_META, NOTIF_EVENTS,
  metaFor, mergeWithDefaults, getDefaultPrefs,
  type UserNotifPrefs,
} from './notification-events';
import { tServer, ServerLocale } from '../common/i18n/server-translate';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { activeTenantWhere } from '../saas/prisma/active-tenant-where';
import { buildSuperUserTenantWhereDirect, assertRequestedTenantExists } from '../saas/prisma/super-user-tenant-filter';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import {
  TenantJobFanoutPlanner,
  runForTenantBatch,
} from '../saas/jobs';
import { TenantContext, MissingTenantContextError } from '../saas/context/als';
import { classifyRuntimeEnv, isStagingClassification } from '../saas/tenancy/env-safety';
import { platformRecipientIds, resolveSubject, tenantAudience } from './notification-audience';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import {
  type Clock, systemClock, bratislavaDate, calendarDaysUntil, dueInterval, effectiveReminderDays,
  parseStoredReminderDays, GLOBAL_REMINDER_DAYS_KEY, MAX_REMINDER_DAY, eventClassOf, emailNotBefore, visibleInApp,
} from './delivery-policy';
import { zonedDayStart } from '../documents/document-expiry';
import { documentReminderSubject, dueDocumentReminder, lifecycleOf } from './document-reminder-eligibility';
import {
  NOTE_REMINDER_SUBJECT, lifecycleOfVersion, noteReminderEligibility, versionOfLifecycle,
} from '../profile-notes/note-reminder-eligibility';
import { APPOINTMENT_REMINDER_SUBJECT, appointmentReminderEligibility } from '../appointments/appointment-reminder-eligibility';

/**
 * Phase 2.10 — fourth tenant-scoped TenantPrisma pilot.
 *
 * IN SCOPE for tenant-safe routing:
 *   - getUserNotifications, getUnreadCount, markAsRead, markAllAsRead
 *   - wasHighBalanceAlertRecentlySent (read probe)
 *
 * EXPLICITLY OUT OF SCOPE (continue to use `legacyPrisma`; these will
 * be revisited in a later phase that introduces a job-context for
 * background workers):
 *   - checkExpiringCompliance / checkServiceDue / checkOverdue /
 *     checkScheduledMaintenance / runAllChecks
 *   - notifyUploaderAndRoles / notifyUsersByRoles
 *   - getOrCreatePreferences / updatePreferences (NotificationPreference
 *     has NO `tenantId` — it is a per-user global record)
 *
 * The pilot scope is active iff:
 *   - `TENANT_PRISMA_PILOT_ENABLED=true`, AND
 *   - `TENANT_PRISMA_PILOT_MODULES` empty or includes `notifications`, AND
 *   - env classifies as SAFE_CLONE / SAFE_STAGING, AND
 *   - a tenant is in the active ALS frame.
 *
 * With the flag OFF (production default) the spreads return `{}` and
 * every read path is byte-identical to before this PR.
 */
/** A stored preference matrix that is present but not a JSON object (or not parseable). */
class MalformedPreferencesError extends Error {}
const MALFORMED = Symbol('malformed-preferences');
function parseStoredMatrix(raw: any): any {
  let v: any = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return MALFORMED; }
  }
  return v === null || typeof v !== 'object' || Array.isArray(v) ? MALFORMED : v;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('NotificationsService');

  constructor(
    private readonly legacyPrisma: PrismaService,
    private readonly pilot: PilotPrismaAccessor,
    /** Optional: when undefined, the tenant-aware paths default to
     *  legacy behaviour (flags treated as off). The harness can pass
     *  a configured FeatureFlagsService to drive the new path. */
    private readonly flags?: FeatureFlagsService,
  ) {}

  /** Phase 5: the injected clock every scheduling decision is made against (tests replace it). */
  clock: Clock = systemClock;

  /** True iff Phase 2.14's tenant-aware scheduler path is engaged. */
  private tenantAwareSchedulerActive(): boolean {
    if (!this.flags) return false;
    if (!this.flags.tenantAwareJobsEnabled()) return false;
    if (!this.flags.tenantJobFanoutEnabled()) return false;
    const env = classifyRuntimeEnv();
    return isStagingClassification(env.classification);
  }

  /**
   * Phase 2.14.1 — per-method tenant narrowing helper.
   *
   * Returns the active tenant id when:
   *   - the tenant-aware scheduler path is engaged, AND
   *   - a tenant is in the active ALS frame.
   *
   * Returns `null` in every other case — including:
   *   - any flag off,
   *   - production / unsafe env,
   *   - inside `runAllChecks` (legacy path; never wrapped in
   *     `runForTenant`),
   *   - direct test calls without an ALS frame.
   *
   * Each `check*` method consults this once at the top of its body
   * and spreads the result into its `where` / `data`. When `null`,
   * the spread is `{}` and the method runs byte-identically to its
   * pre-Phase-2.14.1 form.
   */
  private narrowingTenantId(): string | null {
    if (!this.tenantAwareSchedulerActive()) return null;
    return TenantContext.optional()?.id ?? null;
  }

  /** Prisma surface for in-scope read paths. Background workers keep
   *  using `this.legacyPrisma` directly — see scope-split doc. */
  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  private scope(): PilotScope {
    return getPilotScope(this.pilot, 'notifications');
  }

  /**
   * Translate a stored notification row into the active locale.
   *
   * Lookup order per field:
   *   1. `tServer(<key>, params, locale)` when `titleKey`/`messageKey`
   *      is set AND the catalog has a matching entry
   *   2. the stored English `title`/`message` (always populated)
   *
   * `tServer()` already falls back through (locale → en → verbatim key),
   * so a brand-new producer key with no catalog entry yet shows the key
   * string in dev — making missing translations easy to spot — without
   * losing the legacy English message that the reader returns alongside.
   */
  private translateRow<T extends { title: string; message: string; titleKey: string | null; messageKey: string | null; params: any }>(
    row: T,
    locale: ServerLocale,
  ): T {
    const params = (row.params && typeof row.params === 'object' ? row.params : {}) as Record<string, unknown>;
    const translatedTitle = row.titleKey
      ? tServer(row.titleKey, params, locale, 'notifications')
      : null;
    const translatedMessage = row.messageKey
      ? tServer(row.messageKey, params, locale, 'notifications')
      : null;
    // Translate the priority rank back to its display name so the UI
    // never has to know about the integer encoding. NULL/undefined
    // (legacy rows on a host that hasn't backfilled yet) renders as
    // NORMAL — the same default the column uses.
    const priorityRank = (row as any).priority;
    const priorityName = NotificationsService.priorityRankToName(priorityRank);
    return {
      ...row,
      priority: priorityName,
      // Replace the field with the translated value when available.
      // Crucially we never overwrite when the key is null — legacy rows
      // (where titleKey is null) keep the original English text intact.
      title: translatedTitle && translatedTitle !== row.titleKey ? translatedTitle : row.title,
      message: translatedMessage && translatedMessage !== row.messageKey ? translatedMessage : row.message,
    };
  }

  /** Priority encoding (§4.11.4). Stored as INT so natural numeric
   *  sort = priority order; exposed to clients as the display name. */
  static readonly PRIORITY_NAMES = ['URGENT', 'HIGH', 'NORMAL', 'LOW'] as const;
  static priorityNameToRank(name: string | null | undefined): number | null {
    if (!name) return null;
    const idx = NotificationsService.PRIORITY_NAMES.indexOf(name.toUpperCase() as any);
    return idx < 0 ? null : idx + 1;
  }
  static priorityRankToName(rank: number | null | undefined): string {
    if (typeof rank !== 'number') return 'NORMAL';
    const i = rank - 1;
    return NotificationsService.PRIORITY_NAMES[i] ?? 'NORMAL';
  }

  /// Get notifications for a user with pagination.
  /// `locale` is the resolved `Accept-Language` value; defaults to 'en'.
  /// `caller` is passed through so external actors (Agency User/Manager
  /// + custom roles tied to a non-system agency) only see notifications
  /// about entities they can actually access — see callerEntityFilter().
  async getUserNotifications(
    userId: string,
    skip = 0,
    take = 20,
    locale: ServerLocale = 'en',
    caller?: { agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null },
    tenantIdQuery?: string,
    filters?: {
      isRead?: boolean;
      type?: string;
      eventType?: string;
      category?: string;
      channel?: string;
      priority?: string;
      relatedPerson?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      sortBy?: 'createdAt' | 'priority' | 'category';
      sortOrder?: 'asc' | 'desc';
    },
  ) {
    const t = this.scope().tenantWhere();
    const entityFilter = await this.callerEntityFilter(caller);
    // Phase F2 (SPIKE-010 Batch 2) — SUPER USER tenant override.
    await assertRequestedTenantExists(caller, tenantIdQuery, this.legacyPrisma.tenant);
    const superTenantPredicate = buildSuperUserTenantWhereDirect(caller, tenantIdQuery);
    // Phase 2 (#5) — also enforce the caller's active tenant.
    // SUPER's explicit per-page tenant override wins over the session's
    // active tenant. When SUPER hasn't supplied an override, also skip
    // the active-tenant predicate so they see every notification
    // addressed to their userId across tenants — otherwise a SUPER
    // viewing s.r.o would miss notifications stamped to Europe (e.g.
    // birthday reminders cross-tenant) even though the notification is
    // addressed directly to them.
    // Phase 1.2 (BD-01): PlatformAdmin only; the role name is not platform authority.
    const isSuper = caller?.agencyIsSystem === true;
    // Non-SUPER tenant scope: match the active tenant OR rows with no
    // tenant stamped. Legacy notifications (the vast majority for any
    // tenant that pre-dates Phase 2) carry tenantId=NULL — without the
    // null-pass-through every user lost access to their own historical
    // notifications the moment tenant scoping shipped.
    const tenantScope: any = superTenantPredicate || isSuper
      ? {}
      : (() => {
          const aw = activeTenantWhere(caller);
          if (!(aw as any).tenantId) return {};
          return { OR: [aw, { tenantId: null }] };
        })();
    const where: any = {
      userId, deletedAt: null, ...t,
      ...tenantScope,
      ...entityFilter,
    };
    where.AND = [...(where.AND ?? []), visibleInApp(this.clock.now())];
    if (superTenantPredicate) where.AND = [...(where.AND ?? []), superTenantPredicate];

    // Spec §4.11.4 — server-side filters / search. All optional;
    // omitted filters fall through to the legacy behaviour.
    if (filters?.isRead !== undefined) where.isRead = filters.isRead;
    if (filters?.type) where.type = filters.type as NotificationType;
    if (filters?.eventType) where.eventType = filters.eventType;
    // Channel filter. The row is written with channel='in_app'; an
    // 'email' value reflects rows that were also dispatched via the
    // outbox (today, every row created by a fanout also queues an
    // email when the user opts in, so this filter is mostly useful
    // when the operator wants to look at rows whose email actually
    // sent vs. only stayed in the in-app inbox).
    if (filters?.channel) where.channel = filters.channel;
    if (filters?.priority) {
      const rank = NotificationsService.priorityNameToRank(filters.priority);
      if (rank != null) (where as any).priority = rank;
    }

    // Related-person filter (§4.11.4). The string can be a name part,
    // an email, or a business id (E2026…, C2026…, A2026…). We resolve
    // it server-side to a set of matching APPLICANT/EMPLOYEE ids and
    // filter notifications whose relatedEntityId is in that set.
    // Cheap because the matchset is small per user and is bounded by
    // the existing per-entity tenant scopes.
    if (filters?.relatedPerson) {
      const q = filters.relatedPerson.trim();
      if (q) {
        const [emps, apps] = await Promise.all([
          this.legacyPrisma.employee.findMany({
            where: {
              deletedAt: null,
              OR: [
                { firstName:      { contains: q, mode: 'insensitive' } },
                { lastName:       { contains: q, mode: 'insensitive' } },
                { email:          { contains: q, mode: 'insensitive' } },
                { employeeNumber: { contains: q, mode: 'insensitive' } },
              ],
            },
            select: { id: true },
            take: 200,
          }),
          this.legacyPrisma.applicant.findMany({
            where: {
              deletedAt: null,
              OR: [
                { firstName:       { contains: q, mode: 'insensitive' } },
                { lastName:        { contains: q, mode: 'insensitive' } },
                { email:           { contains: q, mode: 'insensitive' } },
                { candidateNumber: { contains: q, mode: 'insensitive' } },
                { leadNumber:      { contains: q, mode: 'insensitive' } },
              ],
            },
            select: { id: true },
            take: 200,
          }),
        ]);
        const ids = [...emps.map(e => e.id), ...apps.map(a => a.id)];
        // Empty match-set should still produce an empty result, not
        // disable the filter — so we send an impossible id.
        where.relatedEntityId = { in: ids.length ? ids : ['__none__'] };
      }
    }
    if (filters?.category) {
      // Translate the high-level matrix category (Documents / Pipeline /
      // …) into the set of event keys that belong to it, so a single
      // filter pill covers every event in the bucket.
      const eventKeys = NOTIF_EVENT_META
        .filter(m => m.category === filters.category)
        .map(m => m.key);
      if (eventKeys.length) where.eventType = { in: eventKeys };
    }
    if (filters?.dateFrom || filters?.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
      if (filters.dateTo)   where.createdAt.lte = new Date(filters.dateTo);
    }
    if (filters?.search) {
      // Search title + message; the i18n keyed strings (titleKey /
      // messageKey) aren't searchable without the locale bundle, so
      // we accept the limitation and search the English fallback.
      const q = filters.search.trim();
      if (q) {
        where.AND = [
          ...(where.AND ?? []),
          { OR: [
            { title:   { contains: q, mode: 'insensitive' } },
            { message: { contains: q, mode: 'insensitive' } },
          ] },
        ];
      }
    }

    const sortOrder = filters?.sortOrder === 'asc' ? 'asc' : 'desc';
    // Sort by createdAt (default), priority, or category. The priority
    // column stores numeric ranks (1=URGENT through 4=LOW), so asc
    // puts URGENT first and desc puts LOW first. "category" is a
    // proxy sort on `eventType` — every event key is prefixed with
    // its category (DOCUMENT_*, FINANCIAL_*, APPLICANT_*, EMPLOYEE_*,
    // PIPELINE_*, SYSTEM_*), so alphabetical eventType ordering also
    // groups by category. A secondary createdAt desc keeps order
    // stable within a tier.
    const orderBy: any =
      filters?.sortBy === 'priority'
        ? [{ priority: sortOrder }, { createdAt: 'desc' }, { id: 'desc' }]
        : filters?.sortBy === 'category'
          ? [{ eventType: sortOrder }, { createdAt: 'desc' }, { id: 'desc' }]
          : [{ createdAt: sortOrder }, { id: sortOrder }];

    const [notifications, total] = await Promise.all([
      this.prisma.notification.findMany({ // @tenant-reviewed: phase210-pilot-scope
        where,
        orderBy,
        skip,
        take,
      }),
      this.prisma.notification.count({ // @tenant-reviewed: phase210-pilot-scope
        where,
      }),
    ]);
    return { data: notifications.map(n => this.translateRow(n as any, locale)), total };
  }

  /// Get unread notification count for a user
  async getUnreadCount(
    userId: string,
    caller?: { agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null },
  ): Promise<number> {
    const t = this.scope().tenantWhere();
    const entityFilter = await this.callerEntityFilter(caller);
    // Phase 3 (#1 R-2) — also enforce the caller's active tenant so the
    // bell badge matches the list. Without this, SUPER + pilot-off
    // returns a global unread count even though getUserNotifications
    // (which renders the list) is correctly tenant-scoped.
    // SUPER bypasses the active-tenant predicate so the badge counts
    // every unread the user holds across tenants — matches the list.
    // Non-SUPER also OR-includes tenantId=null rows so legacy unstamped
    // notifications stay counted (same justification as the list path).
    // Phase 1.2 (BD-01): PlatformAdmin only; the role name is not platform authority.
    const isSuper = caller?.agencyIsSystem === true;
    const tenantScope: any = isSuper
      ? {}
      : (() => {
          const aw = activeTenantWhere(caller);
          if (!(aw as any).tenantId) return {};
          return { OR: [aw, { tenantId: null }] };
        })();
    return this.prisma.notification.count({ // @tenant-reviewed: phase210-pilot-scope
      where: {
        userId, isRead: false, deletedAt: null, ...t,
        ...tenantScope,
        AND: [entityFilter, visibleInApp(this.clock.now())],
      },
    });
  }

  /**
   * Phase 3.22 — restrict notifications about Employees/Applicants to
   * the entities the caller can actually view. Without this filter an
   * Officer (or any custom external role) sees notifications about
   * every employee in the tenant simply because finance/document
   * fan-out broadcast their notification to every user with the
   * relevant role at creation time. Returns `{}` for PlatformAdmin
   * and System Admin so they keep the global view.
   *
   * Filter shape:
   *   • Notifications with no relatedEntity              → pass
   *   • Notifications about anything except Employee /
   *     Applicant (Vehicle, MaintenanceRecord, Document,
   *     etc.)                                            → pass
   *   • Notifications about Employee / Applicant         → only if
   *     relatedEntityId is one the caller has access to
   *
   * The Employee accessible set comes from
   * EmployeeAgencyAccess(canView=true), the same source
   * EmployeesService.findAll uses. The Applicant set comes from
   * agencyId == caller.agencyId (mirrors ApplicantsService.findAll).
   * Entity type strings cover both `'Employee'` (vehicle/scan side)
   * and `'EMPLOYEE'` (finance side) since the codebase doesn't
   * normalise them.
   */
  private async callerEntityFilter(
    caller?: { agencyId?: string; agencyIsSystem?: boolean },
  ): Promise<Record<string, any>> {
    if (!caller || !caller.agencyId || caller.agencyIsSystem === true) return {};
    const t = this.scope().tenantWhere();
    const [empGrants, applicants] = await Promise.all([
      this.prisma.employeeAgencyAccess.findMany({ // @tenant-reviewed: phase322-notifications-entity-scope
        where: { agencyId: caller.agencyId, canView: true },
        select: { employeeId: true },
      }),
      this.prisma.applicant.findMany({ // @tenant-reviewed: phase322-notifications-entity-scope
        where: { agencyId: caller.agencyId, deletedAt: null, ...t },
        select: { id: true },
      }),
    ]);
    const accessibleIds = [
      ...empGrants.map((g: any) => g.employeeId),
      ...applicants.map((a: any) => a.id),
    ];
    const RESTRICTED = ['Employee', 'EMPLOYEE', 'Applicant', 'APPLICANT'];
    return {
      OR: [
        { relatedEntity: null },
        { relatedEntity: { notIn: RESTRICTED } },
        {
          AND: [
            { relatedEntity: { in: RESTRICTED } },
            // Sentinel '__none__' keeps the IN clause non-empty when
            // the user has zero accessible entities — Prisma would
            // otherwise translate `in: []` to a no-op match.
            { relatedEntityId: { in: accessibleIds.length > 0 ? accessibleIds : ['__none__'] } },
          ],
        },
      ],
    };
  }

  /// Mark a notification as read.
  ///
  /// Pilot mode adds a tenant-scoped pre-check so a foreign-tenant
  /// notification id presents as 404 instead of mutating across
  /// tenants. Legacy mode keeps the original `update(by id)` behaviour
  /// — Prisma's P2025 path remains the contract for missing ids.
  async markAsRead(notificationId: string, userId: string) {
    // Phase 1.3 (SEC-29): only the RECIPIENT may change a notification's
    // read state. A foreign, deleted or unknown id is the same 404 (no
    // existence oracle). The tenant spread still applies with the pilot on.
    const existing = await this.prisma.notification.findFirst({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId, userId, deletedAt: null, ...this.scope().tenantWhere(), AND: [visibleInApp(this.clock.now())] },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Notification not found');
    return this.prisma.notification.update({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  /// Mark all notifications as read for a user
  async markAllAsRead(userId: string) {
    const t = this.scope().tenantWhere();
    return this.prisma.notification.updateMany({ // @tenant-reviewed: phase210-pilot-scope
      where: { userId, isRead: false, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
      data: { isRead: true, readAt: new Date() },
    });
  }

  /// Mark a single notification as UN-read (toggle back).
  async markAsUnread(notificationId: string, userId: string) {
    const t = this.scope().tenantWhere();
    // Phase 1.3 (SEC-29): recipient-only, like markAsRead / softDelete.
    const existing = await this.prisma.notification.findFirst({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId, userId, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
    });
    if (!existing) throw new NotFoundException('Notification not found');
    return this.prisma.notification.update({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId },
      data: { isRead: false, readAt: null },
    });
  }

  /// Soft-delete a single notification.
  ///
  /// Spec §4.11.3/4: users may dismiss individual notifications from
  /// their inbox. The row stays in the table with `deletedAt` set so
  /// audit can still see it; every read path already filters by
  /// `deletedAt: null`.
  async softDelete(notificationId: string, userId: string) {
    const t = this.scope().tenantWhere();
    // Ownership gate so user A can't dismiss user B's notification by
    // guessing an id. Tenant scope is applied by the spread.
    const existing = await this.prisma.notification.findFirst({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId, userId, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
    });
    if (!existing) throw new NotFoundException('Notification not found');
    await this.prisma.notification.update({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: notificationId },
      data: { deletedAt: new Date() },
    });
    return { success: true };
  }

  /// Mark a list of user-owned notifications as read in one call.
  /// Skips rows owned by another user, already read, soft-deleted, or
  /// in a different tenant. Returns the actual updated count so the
  /// UI can report "marked N as read".
  async bulkMarkAsRead(notificationIds: string[], userId: string) {
    if (!notificationIds?.length) return { updated: 0 };
    const t = this.scope().tenantWhere();
    const res = await this.prisma.notification.updateMany({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: { in: notificationIds }, userId, isRead: false, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
      data: { isRead: true, readAt: new Date() },
    });
    return { updated: res.count };
  }

  /// Mark a list of notifications as unread.
  ///
  /// Mirror of `bulkMarkAsRead` — restricted to rows the caller owns
  /// and only updates ones currently read so the count reflects real
  /// transitions.
  async bulkMarkAsUnread(notificationIds: string[], userId: string) {
    if (!notificationIds?.length) return { updated: 0 };
    const t = this.scope().tenantWhere();
    const res = await this.prisma.notification.updateMany({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: { in: notificationIds }, userId, isRead: true, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
      data: { isRead: false, readAt: null },
    });
    return { updated: res.count };
  }

  /// Soft-delete a list of notifications owned by the user. Returns
  /// the count actually deleted (rows owned by another user, already
  /// deleted, or in a different tenant are silently skipped).
  async bulkSoftDelete(notificationIds: string[], userId: string) {
    if (!notificationIds?.length) return { deleted: 0 };
    const t = this.scope().tenantWhere();
    const res = await this.prisma.notification.updateMany({ // @tenant-reviewed: phase210-pilot-scope
      where: { id: { in: notificationIds }, userId, deletedAt: null, ...t, AND: [visibleInApp(this.clock.now())] },
      data: { deletedAt: new Date() },
    });
    return { deleted: res.count };
  }

  /// Get or create notification preferences for a user.
  ///
  /// `NotificationPreference` has NO `tenantId` — it is a per-user
  /// global record. Phase 2.10 does NOT route this through the pilot
  /// accessor; preferences are reached via `legacyPrisma` directly.
  async getOrCreatePreferences(userId: string) {
    const row = await this.legacyPrisma.notificationPreference.upsert({ // @tenant-reviewed: phase210-global (NotificationPreference is per-user global)
      where: { userId },
      update: {},
      create: { userId },
    });
    // Effective matrix: user-saved → role-default → global-default,
    // merged at the per-channel cell level. Stage 10 introduced the
    // role tier; before that the matrix was a 2-tier user→global
    // merge. The settings UI renders this as the user's "current"
    // matrix — gaps inherit from role/global so the operator sees
    // what they'll actually receive.
    const matrix = await this.resolveEffectiveMatrix(userId);
    return {
      ...row,
      ...matrix,
      meta: NOTIF_EVENT_META,
    };
  }

  /// Update notification preferences (per-user global record).
  ///
  /// Accepts either:
  ///   - the legacy shape (top-level model fields like
  ///     `complianceDaysBefore`, `enableEmailNotifications`, …), OR
  ///   - the new matrix shape `{ preferences: { [eventKey]: { in_app,
  ///     email, sms } } }`, OR
  ///   - both, in the same payload.
  async updatePreferences(userId: string, data: any) {
    // Phase 1.3 (SEC-25): validated allowlist. The target row is ALWAYS the
    // caller's own (userId comes from the session, never from the body).
    //   - model fields: only the four user-editable settings, type-checked;
    //   - matrix entries: only known event keys, boolean channel values;
    //   - read-only fields echoed back from GET (id, userId, timestamps,
    //     meta) are ignored; any other key is refused with 400.
    const { incomingMatrix, modelFields } = parseNotificationPreferencesPayload(data);

    // Ensure the parent row exists (matrix lives there via raw SQL).
    await this.legacyPrisma.notificationPreference.upsert({ // @tenant-reviewed: phase210-global
      where: { userId },
      update: {},
      create: { userId },
    });

    if (Object.keys(modelFields).length) {
      await this.legacyPrisma.notificationPreference.update({ // @tenant-reviewed: phase210-global
        where: { userId },
        data: modelFields,
      });
    }

    if (Object.keys(incomingMatrix).length) {
      // Merge with previously-saved matrix so a partial save (e.g. one
      // toggle flipped) doesn't blank out events that weren't sent.
      const previous = mergeWithDefaults(await this.readMatrix(userId));
      const merged = mergeWithDefaults({ ...previous, ...incomingMatrix });
      await this.writeMatrix(userId, merged);

      // Cancel any PENDING outbox rows for events whose effective
      // email channel ended up false. Without this, a row queued
      // moments before the toggle would still drain on the next
      // 60s worker tick. CANCELLED is a terminal status; the worker
      // skips it and the claim query excludes non-PENDING rows.
      const emailOffEvents: string[] = [];
      for (const meta of NOTIF_EVENT_META) {
        if (merged[meta.key]?.email !== true) emailOffEvents.push(meta.key);
      }
      if (emailOffEvents.length > 0) {
        try {
          await this.legacyPrisma.$executeRawUnsafe(
            `UPDATE "notification_email_outbox"
                SET "status" = 'CANCELLED',
                    "lastError" = 'user opted out of email for this event'
              WHERE "userId" = $1
                AND "status"  = 'PENDING'
                AND "eventType" = ANY($2::text[])`,
            userId,
            emailOffEvents,
          );
        } catch (e) {
          this.logger.warn(`outbox cancel for ${userId} failed: ${(e as Error)?.message}`);
        }
      }
    }

    return this.getOrCreatePreferences(userId);
  }

  /** Raw-SQL read of the per-event preferences JSON. Returns null when
   *  the user has never saved a matrix, so callers fall back to
   *  defaults via `mergeWithDefaults`. */
  private async readMatrix(userId: string, strict = false): Promise<Partial<UserNotifPrefs> | null> {
    try {
      const rows = await this.legacyPrisma.$queryRawUnsafe<{ preferences: any }[]>(
        `SELECT "preferences" FROM "notification_preferences" WHERE "userId" = $1 LIMIT 1`,
        userId,
      );
      const raw = rows?.[0]?.preferences;
      if (!raw) return null;
      // pg's JSONB driver returns the parsed value directly; string
      // form only appears in older deployments using TEXT columns.
      const v = parseStoredMatrix(raw);
      if (strict && v === MALFORMED) throw new MalformedPreferencesError('preferences are not an object');
      return v === MALFORMED ? null : v;
    } catch (e) {
      this.logger.warn(`readMatrix failed for user ${userId}: ${(e as Error)?.message}`);
      // Phase 5: for a DELIVERY decision an unreadable preference is never permission.
      if (strict) throw e;
      return null;
    }
  }

  private async writeMatrix(userId: string, matrix: UserNotifPrefs): Promise<void> {
    await this.legacyPrisma.$executeRawUnsafe(
      `UPDATE "notification_preferences" SET "preferences" = $2::jsonb, "updatedAt" = NOW() WHERE "userId" = $1`,
      userId,
      JSON.stringify(matrix),
    );
  }

  /** Decide whether a specific user wants a specific channel for a
   *  specific event. Used by the fanout helpers to skip in-app writes
   *  for users who opted out, without each emitter having to know
   *  about the matrix. Resolution order is user-saved →
   *  role-default → global-default, merged at the per-channel cell
   *  level by resolveEffectiveMatrix. */
  private async userWantsChannel(
    userId: string,
    event: NotifEventKey,
    channel: 'in_app' | 'email' | 'sms',
  ): Promise<boolean> {
    // Phase 5: per-event preference, FAIL CLOSED — a read error or a
    // malformed stored matrix means "do not deliver" (logged), never a
    // fall-back to the defaults.
    try {
      const matrix = await this.resolveEffectiveMatrix(userId, true);
      const slot = matrix[event];
      if (!slot) return getDefaultPrefs()[event]?.[channel] === true;
      return slot[channel] === true;
    } catch (e) {
      this.logger.warn(`preference unavailable for ${userId}/${event}/${channel}; not delivering: ${(e as Error)?.message}`);
      return false;
    }
  }

  /** Public wrapper for callers outside this service (e.g. the email
   *  worker, which re-checks the preference at dispatch time so rows
   *  queued before a user opted out are dropped instead of sent). */
  async wantsChannel(
    userId: string,
    event: string,
    channel: 'in_app' | 'email' | 'sms',
  ): Promise<boolean> {
    return this.userWantsChannel(userId, event as NotifEventKey, channel);
  }

  /**
   * Phase 6 (REV-066) — the per-event channel preference as a decision that
   * distinguishes an explicit opt-out from an unreadable preference:
   *   YES      the effective matrix enables the channel for this event;
   *   NO       it is explicitly (or by default) disabled — a permanent
   *            decision for this delivery;
   *   UNKNOWN  the preference could not be read (database error, malformed
   *            stored matrix). Never permission to deliver, and never a
   *            reason to consume a reminder: the caller retries later.
   */
  async channelDecision(userId: string, event: string, channel: 'in_app' | 'email'): Promise<'YES' | 'NO' | 'UNKNOWN'> {
    try {
      const matrix = await this.resolveEffectiveMatrix(userId, true);
      const slot = (matrix as any)[event] ?? (getDefaultPrefs() as any)[event];
      if (!slot) return 'NO';
      return slot[channel] === true ? 'YES' : 'NO';
    } catch (e) {
      // A stored matrix that is present but malformed is a persistent state, not a temporary
      // failure: it is never permission to deliver, and retrying cannot change it (Phase 5
      // fail-closed rule, P5-OUTBOX-REVALIDATE-01). Only a failed read is UNKNOWN (retried).
      if (e instanceof MalformedPreferencesError) {
        this.logger.warn(`preference malformed for ${userId}/${event}/${channel}: treated as off`);
        return 'NO';
      }
      this.logger.warn(`preference unreadable for ${userId}/${event}/${channel}: ${(e as Error)?.message}`);
      return 'UNKNOWN';
    }
  }

  /**
   * Three-tier matrix resolver. Each cell (event-key, channel) reads
   * the first non-undefined value out of:
   *   1. user-saved matrix      (Partial<UserNotifPrefs>)
   *   2. role-default matrix    (Partial<UserNotifPrefs>)
   *   3. global default         (always defined; from registry)
   *
   * Per-cell precedence is critical: if a role default sets
   * `{in_app:false, email:true}` and the user saved `{in_app:true}`,
   * the user keeps in_app=true AND inherits email=true from the role.
   * A pure event-level spread would lose the role's email value.
   *
   * SMS is force-false regardless of any saved value (no provider).
   */
  private async resolveEffectiveMatrix(userId: string, strict = false): Promise<UserNotifPrefs> {
    const [userSaved, roleDefaults] = await Promise.all([
      this.readMatrix(userId, strict),
      this.readRoleDefaultsForUser(userId, strict),
    ]);
    const globalDefaults = getDefaultPrefs();
    const out = {} as UserNotifPrefs;
    for (const meta of NOTIF_EVENT_META) {
      const k = meta.key;
      const u = userSaved?.[k];
      const r = roleDefaults?.[k];
      const g = globalDefaults[k];
      out[k] = {
        in_app: u?.in_app ?? r?.in_app ?? g.in_app,
        email:  u?.email  ?? r?.email  ?? g.email,
        sms: false,
      };
    }
    return out;
  }

  /** Per-role default matrix (Stage 10). Raw SQL because the JSONB
   *  column comes from the release migrations (formerly the start-up
   *  heal) and isn't in the Prisma
   *  schema. Returns null when no defaults are stored, so the
   *  resolver falls through to the global registry defaults. */
  private async readRoleDefaultsForUser(userId: string, strict = false): Promise<Partial<UserNotifPrefs> | null> {
    try {
      const rows = await this.legacyPrisma.$queryRawUnsafe<{ defaults: any }[]>(
        `SELECT r."notificationDefaults" AS defaults
           FROM "users" u
           JOIN "roles" r ON r.id = u."roleId"
          WHERE u.id = $1 LIMIT 1`,
        userId,
      );
      const raw = rows?.[0]?.defaults;
      if (!raw) return null;
      const v = parseStoredMatrix(raw);
      if (strict && v === MALFORMED) throw new MalformedPreferencesError('role defaults are not an object');
      return v === MALFORMED ? null : v;
    } catch (e) {
      this.logger.warn(`readRoleDefaultsForUser failed for ${userId}: ${(e as Error)?.message}`);
      if (strict) throw e;
      return null;
    }
  }

  /** Public read for the admin UI. Returns the saved role defaults
   *  (or null) and the merged "effective" matrix the role currently
   *  produces — handy for the admin to see what a new user with this
   *  role would actually receive. */
  async getRoleDefaults(roleId: string): Promise<{
    roleId: string;
    saved: Partial<UserNotifPrefs> | null;
    effective: UserNotifPrefs;
    meta: typeof NOTIF_EVENT_META;
  }> {
    let saved: Partial<UserNotifPrefs> | null = null;
    try {
      const rows = await this.legacyPrisma.$queryRawUnsafe<{ defaults: any }[]>(
        `SELECT "notificationDefaults" AS defaults FROM "roles" WHERE id = $1 LIMIT 1`,
        roleId,
      );
      const raw = rows?.[0]?.defaults;
      if (raw) saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      this.logger.warn(`getRoleDefaults failed for ${roleId}: ${(e as Error)?.message}`);
    }
    // Effective view = role-default merged onto global, per cell.
    const globalDefaults = getDefaultPrefs();
    const effective = {} as UserNotifPrefs;
    for (const meta of NOTIF_EVENT_META) {
      const r = saved?.[meta.key];
      const g = globalDefaults[meta.key];
      effective[meta.key] = {
        in_app: r?.in_app ?? g.in_app,
        email:  r?.email  ?? g.email,
        sms: false,
      };
    }
    return { roleId, saved, effective, meta: NOTIF_EVENT_META };
  }

  /** Persist a role's notification defaults. Accepts either the flat
   *  shape ({ EVENT_KEY: ChannelPrefs, … }) or the nested shape
   *  ({ preferences: { … } }) so the admin UI can send either. */
  async setRoleDefaults(roleId: string, data: any): Promise<{
    roleId: string;
    saved: Partial<UserNotifPrefs>;
    effective: UserNotifPrefs;
    meta: typeof NOTIF_EVENT_META;
  }> {
    // Phase 7A (E3): the lenient coerceMatrixPayload kept the client's raw
    // channel objects, and mergeWithDefaults spreads them into the stored
    // JSON — extra keys and non-boolean values were persisted. The role
    // matrix now goes through the same strict allowlist as a user's own
    // preferences (event keys, in_app/email/sms, booleans only; 400 else).
    const incoming = parseRoleDefaultsPayload(data);
    // Round-trip through mergeWithDefaults so SMS is force-false.
    const sanitised = mergeWithDefaults(incoming);
    const role = await this.legacyPrisma.role.findUnique({ where: { id: typeof roleId === 'string' ? roleId : '' }, select: { id: true } });
    if (!role) throw new NotFoundException({ code: 'ROLE.NOT_FOUND', message: 'Role not found' });
    await this.legacyPrisma.$executeRawUnsafe(
      `UPDATE "roles" SET "notificationDefaults" = $2::jsonb, "updatedAt" = NOW() WHERE id = $1`,
      roleId,
      JSON.stringify(sanitised),
    );
    return this.getRoleDefaults(roleId).then(r => ({ ...r, saved: sanitised }));
  }


  /**
   * Stage 6 — enqueue an email for a single user when they want the
   * email channel for this event. The row lands in the
   * notification_email_outbox table (release migrations; formerly the start-up heal); a
   * background worker (NotificationEmailWorker) drains the table on a
   * 60s tick and dispatches through EmailService. Failures retry with
   * a backoff; after 3 attempts the row moves to FAILED status.
   *
   * Callers must already have:
   *   - confirmed the recipient passes the event's permission gate,
   *   - decided that an in-app row is being created (the email is the
   *     parallel channel, not a substitute — both can fire).
   *
   * No throws on enqueue failure; an unreachable DB is logged and we
   * fall through. Email is best-effort: missing a row is a worse
   * outcome than missing the in-app emission but not worth aborting
   * the underlying mutation.
   */
  private async enqueueEmail(
    userId: string,
    event: NotifEventKey,
    title: string,
    message: string,
    relatedEntity: string | undefined,
    relatedEntityId: string | undefined,
    tenantId: string | null,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
  ): Promise<void> {
    if (!(await this.userWantsChannel(userId, event, 'email'))) return;
    // Digest-only events do not emit per-row emails. The in-app
    // notification already fired from the calling fanout helper; the
    // DocumentDigestCron picks the row up the next morning and rolls
    // it into one consolidated table per recipient. Closes the
    // "emails every 2-3 hours" report — see §4.11 daily digest spec.
    try {
      const meta = metaFor(event);
      if (meta.digestOnly) return;
    } catch {
      // Unknown event keys fall through to legacy behaviour rather
      // than swallowing the email — better to over-send than to drop
      // a critical notification because of a registry mismatch.
    }
    // Phase 5 (BD-36): the event class decides whether a weekend email is
    // deferred to Monday 08:00 Europe/Bratislava (weekend in-app rows follow the same release time).
    const eventClass = eventClassOf(event);
    const notBefore = emailNotBefore(eventClass, this.clock.now());
    const documentId = typeof i18n?.params?.documentId === 'string' ? (i18n.params.documentId as string) : null;
    try {
      const u = await this.legacyPrisma.user.findUnique({
        where: { id: userId },
        select: { email: true, firstName: true, lastName: true, preferredLanguage: true },
      });
      if (!u?.email) return; // no email on file; nothing to send.
      const name = `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email;
      const locale = (u as any).preferredLanguage ?? 'en';
      const params = i18n?.params ? JSON.stringify({
        // Pass the i18n keys + params down so the worker can choose
        // between rendering an English fallback (existing helper) or
        // a translated body once the email-i18n catalogue covers the
        // new event keys.
        titleKey: i18n.titleKey ?? null,
        messageKey: i18n.messageKey ?? null,
        ...(i18n.params ?? {}),
      }) : null;
      await this.legacyPrisma.$executeRawUnsafe(
        `INSERT INTO "notification_email_outbox"
            ("tenantId","userId","email","name","eventType","title","message",
             "locale","relatedEntity","relatedEntityId","params","status",
            "eventClass","notBefore","deferredReason","documentId")
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,'PENDING',$12,$13,$14,$15)`,
        tenantId,
        userId,
        u.email,
        name,
        event,
        title,
        message,
        locale,
        relatedEntity ?? null,
        relatedEntityId ?? null,
        params,
        eventClass,
        notBefore,
        notBefore ? 'WEEKEND' : null,
        documentId,
      );
    } catch (e) {
      this.logger.warn(`enqueueEmail failed for ${userId}/${event}: ${(e as Error)?.message}`);
    }
  }

  /**
   * Phase 1.3 (SEC-06) — the audience of one fan-out and its tenant
   * attribution. The tenant is the related entity's OWNER tenant (falling
   * back to the active job tenant); recipients are current members of that
   * tenant with the requested role / the event permission IN that tenant
   * (notification-audience.ts). With no resolvable tenant the event is a
   * platform event: a role fan-out reaches only explicitly authorised
   * platform recipients (BD-08 pending — never every tenant's role holders);
   * explicit recipients chosen by the caller keep the legacy permission gate.
   */
  private async resolveAudience(opts: {
    roles?: string[];
    userIds?: string[];
    uploaderId?: string;
    eventKey: NotifEventKey;
    relatedEntity?: string;
    relatedEntityId?: string;
    fallbackTenantId?: string | null;
  }): Promise<{ recipients: string[]; tenantId: string | null }> {
    const db = this.legacyPrisma;
    // Phase 2 Package E (REV-046): a subject that is missing, tenant-less,
    // in conflict, unsupported or whose lookup failed notifies nobody — the
    // job / scope tenant is borrowed only for genuine platform events.
    const subject = await resolveSubject(db, opts.relatedEntity, opts.relatedEntityId);
    if (subject.status !== 'PLATFORM' && subject.status !== 'RESOLVED') {
      this.logger.warn(`notification ${opts.eventKey} not delivered: subject ${subject.kind} ${subject.status}`);
      return { recipients: [], tenantId: null };
    }
    const tenantId = subject.status === 'RESOLVED'
      ? subject.tenantId
      : (opts.fallbackTenantId ?? this.narrowingTenantId());
    const requiredPermission = metaFor(opts.eventKey).requiredPermission ?? null;
    const out = new Set<string>();
    if (tenantId) {
      if (opts.roles?.length) for (const u of await tenantAudience(db, tenantId, { roles: opts.roles, requiredPermission })) out.add(u);
      const explicit = [...(opts.userIds ?? []), ...(opts.uploaderId ? [opts.uploaderId] : [])];
      if (explicit.length) for (const u of await tenantAudience(db, tenantId, { userIds: explicit, requiredPermission })) out.add(u);
      return { recipients: [...out], tenantId };
    }
    const candidates = new Set<string>([...(opts.userIds ?? []), ...(opts.uploaderId ? [opts.uploaderId] : [])]);
    if (opts.roles?.length) for (const u of await platformRecipientIds(db)) candidates.add(u);
    for (const u of await this.filterByEventPermission([...candidates], opts.eventKey)) out.add(u);
    return { recipients: [...out], tenantId: null };
  }

  /**
   * Phase 5 (TW-021) — revalidation immediately before an outbox email is
   * handed to the transport. Every condition that admitted the row at
   * enqueue time is checked again against the CURRENT data; any failure
   * (or error) means "do not deliver" with a reason:
   *   RECIPIENT_INACTIVE   the user is gone, inactive, or its address changed;
   *   SUBJECT_CHANGED      the subject no longer resolves to the row's tenant;
   *   RECIPIENT_REVOKED    not a current member with the event permission;
   *   PREFERENCE_OFF       the per-event email preference is off (an
   *                        unreadable preference is REVALIDATION_FAILED: retried);
   *   DOCUMENT_INELIGIBLE  the document is deleted, or — for an expiry email —
   *                        archived or muted (TW-023).
   */
  async revalidateOutboxDelivery(row: {
    userId: string; email: string; tenantId: string | null; eventType: string;
    relatedEntity: string | null; relatedEntityId: string | null; documentId: string | null; eventClass: string | null;
    params?: any;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    const db = this.legacyPrisma;
    try {
      const u = await db.user.findUnique({ where: { id: row.userId }, select: { status: true, deletedAt: true, email: true } });
      if (!u || u.deletedAt || u.status !== 'ACTIVE' || !u.email || u.email.toLowerCase() !== String(row.email ?? '').toLowerCase()) {
        return { ok: false, reason: 'RECIPIENT_INACTIVE' };
      }
      const subject = await resolveSubject(db, row.relatedEntity, row.relatedEntityId);
      if (subject.status === 'RESOLVED') {
        if (subject.tenantId !== row.tenantId) return { ok: false, reason: 'SUBJECT_CHANGED' };
      } else if (subject.status !== 'PLATFORM') {
        return { ok: false, reason: 'SUBJECT_CHANGED' };
      }
      let requiredPermission: string | null = null;
      try { requiredPermission = metaFor(row.eventType as NotifEventKey).requiredPermission ?? null; } catch { requiredPermission = null; }
      const still = row.tenantId
        ? (await tenantAudience(db, row.tenantId, { userIds: [row.userId], requiredPermission })).includes(row.userId)
        : (await this.filterByEventPermission([row.userId], row.eventType as NotifEventKey)).includes(row.userId);
      if (!still) return { ok: false, reason: 'RECIPIENT_REVOKED' };
      // Phase 6 (REV-066): an explicit opt-out cancels; an UNREADABLE
      // preference is neither permission nor an opt-out — the row is retried.
      const pref = await this.channelDecision(row.userId, row.eventType, 'email');
      if (pref === 'UNKNOWN') return { ok: false, reason: 'REVALIDATION_FAILED' };
      if (pref !== 'YES') return { ok: false, reason: 'PREFERENCE_OFF' };
      if (row.documentId) {
        const d = await db.document.findUnique({ where: { id: row.documentId }, select: { deletedAt: true, archivedAt: true, notificationsMutedAt: true } });
        if (!d || d.deletedAt) return { ok: false, reason: 'DOCUMENT_INELIGIBLE' };
        if (row.eventClass === 'EXPIRY' && (d.archivedAt || d.notificationsMutedAt)) return { ok: false, reason: 'DOCUMENT_INELIGIBLE' };
        // Phase 6 (REV-070): the document must still belong to the row's tenant.
        const full = await db.document.findUnique({ where: { id: row.documentId }, select: { id: true, tenantId: true, entityType: true, entityId: true, deletedAt: true } });
        const owners = full ? await this.reminderOwners(db, [full]) : new Map();
        const subj = full ? documentReminderSubject({ ...full, archivedAt: null, notificationsMutedAt: null } as any, owners.get(`${full.entityType}:${full.entityId}`)) : null;
        if (!subj || !subj.ok || subj.tenantId !== row.tenantId) return { ok: false, reason: 'DOCUMENT_INELIGIBLE' };
      }
      // Phase 6 (R-3): a subject reminder must still be about a live, unchanged subject for this recipient.
      const p = typeof row.params === 'string' ? JSON.parse(row.params) : row.params;
      if (p && typeof p.subjectType === 'string') {
        const ok = await this.subjectStillValid(db, { subjectType: p.subjectType, subjectId: String(p.subjectId ?? ''), lifecycle: String(p.lifecycle ?? ''), event: row.eventType, userId: row.userId });
        if (!ok) return { ok: false, reason: 'SUBJECT_INELIGIBLE' };
      }
      return { ok: true };
    } catch (e) {
      this.logger.warn(`outbox revalidation failed for ${row.userId}/${row.eventType}: ${(e as Error)?.message}`);
      return { ok: false, reason: 'REVALIDATION_FAILED' };
    }
  }

  /**
   * Filter a candidate recipient set (platform events: no tenant subject) to
   * those who hold the event's required permission. No-op when the event has
   * no permission requirement (e.g. SYSTEM_MAINTENANCE). Phase 7A (BD-07,
   * approved 2026-12-05): the permission is resolved from the recipient's own
   * role plus its agency overrides (resolveEffectivePermissions); the
   * "System Admin" role name no longer bypasses it.
   */
  private async filterByEventPermission(
    userIds: string[],
    event: NotifEventKey,
  ): Promise<string[]> {
    if (!userIds.length) return userIds;
    const required = metaFor(event).requiredPermission;
    if (!required) return userIds;
    const rows = await this.legacyPrisma.user.findMany({
      where: { id: { in: userIds }, deletedAt: null },
      select: { id: true, roleId: true, agencyId: true },
    });
    const out: string[] = [];
    for (const r of rows) {
      const perms = await resolveEffectivePermissions(this.legacyPrisma, { id: r.id, roleId: r.roleId, roleSource: 'home', agencyId: r.agencyId } as any);
      if (perms.has(required)) out.push(r.id);
    }
    return out;
  }

  /// Check for vehicles with expiring compliance dates
  async checkExpiringCompliance(): Promise<void> {
    const tid = this.narrowingTenantId();
    try {
      const fleetManagers = await this.legacyPrisma.user.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via agency.tenantId when tid)
        where: {
          role: { name: { contains: 'Fleet Manager' } },
          status: 'ACTIVE',
          notificationPreference: { isNot: null },
          ...(tid ? { agency: { tenantId: tid } } : {}),
        },
        include: { notificationPreference: true, agency: true },
      });

      for (const manager of fleetManagers) {
      if (!manager.notificationPreference) continue;

      const daysBefore = manager.notificationPreference.complianceDaysBefore;
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() + daysBefore);

      const complianceChecks = [
        { field: 'motExpiryDate', type: 'VEHICLE_MOT_EXPIRING', label: 'MOT' },
        { field: 'taxExpiryDate', type: 'VEHICLE_TAX_EXPIRING', label: 'Tax' },
        { field: 'insuranceExpiryDate', type: 'VEHICLE_INSURANCE_EXPIRING', label: 'Insurance' },
        { field: 'registrationExpiryDate', type: 'VEHICLE_REGISTRATION_EXPIRING', label: 'Registration' },
        { field: 'tachographCalibrationExpiry', type: 'VEHICLE_TACHOGRAPH_EXPIRING', label: 'Tachograph' },
        { field: 'atpCertificateExpiry', type: 'VEHICLE_ATP_EXPIRING', label: 'ATP Certificate' },
      ] as const;

      for (const check of complianceChecks) {
        // Build the where clause dynamically
        const whereClause: any = {
          agencyId: manager.agencyId,
          deletedAt: null,
          ...(tid ? { tenantId: tid } : {}),
        };
        whereClause[check.field] = { lte: cutoffDate, gt: new Date() };

        const vehicles = await this.legacyPrisma.vehicle.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via tenantId when tid)
          where: whereClause,
          select: { id: true, registrationNumber: true, motExpiryDate: true, taxExpiryDate: true, insuranceExpiryDate: true, registrationExpiryDate: true, tachographCalibrationExpiry: true, atpCertificateExpiry: true },
        });

        for (const vehicle of vehicles) {
          let expiryDate: Date | null = null;
          if (check.field === 'motExpiryDate') expiryDate = vehicle.motExpiryDate;
          else if (check.field === 'taxExpiryDate') expiryDate = vehicle.taxExpiryDate;
          else if (check.field === 'insuranceExpiryDate') expiryDate = vehicle.insuranceExpiryDate;
          else if (check.field === 'registrationExpiryDate') expiryDate = vehicle.registrationExpiryDate;
          else if (check.field === 'tachographCalibrationExpiry') expiryDate = vehicle.tachographCalibrationExpiry;
          else if (check.field === 'atpCertificateExpiry') expiryDate = vehicle.atpCertificateExpiry;

          if (!expiryDate) continue;

          const daysUntil = Math.ceil((expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
          const severity = daysUntil <= 7 ? 'HIGH' : daysUntil <= 14 ? 'MEDIUM' : 'LOW';

          const existing = await this.legacyPrisma.notification.findFirst({ // @tenant-reviewed: phase214-pilot-scope (dedupe scoped by tenantId when tid; see DEDUPE_KEY_REVIEW)
            where: {
              userId: manager.id,
              relatedEntityId: vehicle.id,
              type: check.type as NotificationType,
              isRead: false,
              createdAt: { gte: new Date(Date.now() - 86400000) },
              ...(tid ? { tenantId: tid } : {}),
            },
          });

          if (!existing) {
            await this.createInAppWithDedup({ // @tenant-reviewed: phase246-notifications-internal-scan-dedup (routes scan creates through dedup helper)
              userId: manager.id,
              // Pre-rendered English (legacy fallback for old clients).
              title: `${vehicle.registrationNumber}: ${check.label} Expiring Soon`,
              message: `${check.label} expires in ${daysUntil} days`,
              // i18n metadata: reader resolves these against the active
              // locale and falls back to `title`/`message` when missing.
              titleKey: 'events.vehicleCheckExpiring.title',
              messageKey: 'events.vehicleCheckExpiring.body',
              params: {
                registrationNumber: vehicle.registrationNumber,
                checkLabel: check.label,
                daysUntilDue: daysUntil,
              },
              type: check.type as NotificationType,
              channel: 'in_app',
              relatedEntity: 'Vehicle',
              relatedEntityId: vehicle.id,
              daysUntilDue: daysUntil,
              severity,
              ...(tid ? { tenantId: tid } : {}),
            }, tid);
          }
        }
      }
      }
    } catch (error: any) {
      // Gracefully handle missing notification_preferences table
      if (error?.code === 'P2021' || error?.message?.includes('does not exist')) {
        // Silently skip - migration not yet applied
      } else {
        throw error;
      }
    }
  }

  /// Check for vehicles needing service based on mileage
  async checkServiceDue(): Promise<void> {
    const tid = this.narrowingTenantId();
    try {
      const fleetManagers = await this.legacyPrisma.user.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via agency.tenantId when tid)
        where: {
          role: { name: { contains: 'Fleet Manager' } },
          status: 'ACTIVE',
          notificationPreference: { isNot: null },
          ...(tid ? { agency: { tenantId: tid } } : {}),
        },
        include: { notificationPreference: true, agency: true },
    });

    for (const manager of fleetManagers) {
      if (!manager.notificationPreference) continue;
      const kmBefore = manager.notificationPreference.serviceKmBefore;

      const vehicles = await this.legacyPrisma.vehicle.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via tenantId when tid)
        where: {
          agencyId: manager.agencyId,
          deletedAt: null,
          ...(tid ? { tenantId: tid } : {}),
          maintenanceRecords: {
            some: { nextServiceMileage: { not: null }, deletedAt: null },
          },
        },
        include: {
          maintenanceRecords: {
            where: { deletedAt: null, nextServiceMileage: { not: null } },
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: { maintenanceType: true },
          },
        },
      });

      for (const vehicle of vehicles) {
        if (!vehicle.maintenanceRecords.length || !vehicle.currentMileage) continue;

        const lastService = vehicle.maintenanceRecords[0];
        const kmRemaining = lastService.nextServiceMileage! - vehicle.currentMileage;

        if (kmRemaining > 0 && kmRemaining <= kmBefore) {
          const severity = kmRemaining <= 100 ? 'HIGH' : kmRemaining <= 250 ? 'MEDIUM' : 'LOW';

          const existing = await this.legacyPrisma.notification.findFirst({ // @tenant-reviewed: phase214-pilot-scope (dedupe scoped by tenantId when tid)
            where: {
              userId: manager.id,
              relatedEntityId: vehicle.id,
              type: 'VEHICLE_SERVICE_DUE',
              isRead: false,
              createdAt: { gte: new Date(Date.now() - 86400000) },
              ...(tid ? { tenantId: tid } : {}),
            },
          });

          if (!existing) {
            await this.createInAppWithDedup({ // @tenant-reviewed: phase246-notifications-internal-scan-dedup (routes scan creates through dedup helper)
              userId: manager.id,
              title: `${vehicle.registrationNumber}: Service Due Soon`,
              message: `Service due in ${kmRemaining} km`,
              titleKey: 'events.vehicleServiceDueKm.title',
              messageKey: 'events.vehicleServiceDueKm.body',
              params: {
                registrationNumber: vehicle.registrationNumber,
                kmRemaining,
              },
              type: 'VEHICLE_SERVICE_DUE',
              channel: 'in_app',
              relatedEntity: 'Vehicle',
              relatedEntityId: vehicle.id,
              kmUntilDue: kmRemaining,
              severity,
              ...(tid ? { tenantId: tid } : {}),
            }, tid);
          }
        }
      }
      }
    } catch (error: any) {
      // Gracefully handle missing notification_preferences table
      if (error?.code === 'P2021' || error?.message?.includes('does not exist')) {
        // Silently skip - migration not yet applied
      } else {
        throw error;
      }
    }
  }

  /// Check for overdue compliance
  async checkOverdue(): Promise<void> {
    const tid = this.narrowingTenantId();
    try {
      const fleetManagers = await this.legacyPrisma.user.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via agency.tenantId when tid)
        where: {
          role: { name: { contains: 'Fleet Manager' } },
          status: 'ACTIVE',
          ...(tid ? { agency: { tenantId: tid } } : {}),
        },
        include: { agency: true },
    });

    for (const manager of fleetManagers) {
      const overduedVehicles = await this.legacyPrisma.vehicle.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via tenantId when tid)
        where: {
          agencyId: manager.agencyId,
          deletedAt: null,
          ...(tid ? { tenantId: tid } : {}),
          OR: [
            { motExpiryDate: { lt: new Date() } },
            { taxExpiryDate: { lt: new Date() } },
            { insuranceExpiryDate: { lt: new Date() } },
            { registrationExpiryDate: { lt: new Date() } },
          ],
        },
        select: { id: true, registrationNumber: true },
      });

      for (const vehicle of overduedVehicles) {
        const existing = await this.legacyPrisma.notification.findFirst({ // @tenant-reviewed: phase214-pilot-scope (dedupe scoped by tenantId when tid)
          where: {
            userId: manager.id,
            relatedEntityId: vehicle.id,
            severity: 'HIGH',
            isRead: false,
            ...(tid ? { tenantId: tid } : {}),
          },
        });

        if (!existing) {
          await this.createInAppWithDedup({ // @tenant-reviewed: phase246-notifications-internal-scan-dedup (routes scan creates through dedup helper)
            userId: manager.id,
            title: `🚨 ${vehicle.registrationNumber}: Compliance Overdue`,
            message: 'Vehicle has expired compliance. Service immediately.',
            titleKey: 'events.vehicleComplianceOverdue.title',
            messageKey: 'events.vehicleComplianceOverdue.body',
            params: {
              registrationNumber: vehicle.registrationNumber,
            },
            type: 'VEHICLE_SERVICE_OVERDUE',
            channel: 'in_app',
            relatedEntity: 'Vehicle',
            relatedEntityId: vehicle.id,
            severity: 'HIGH',
            ...(tid ? { tenantId: tid } : {}),
          }, tid);
        }
      }
      }
    } catch (error: any) {
      // Gracefully handle missing notification_preferences table
      if (error?.code === 'P2021' || error?.message?.includes('does not exist')) {
        // Silently skip - migration not yet applied
      } else {
        throw error;
      }
    }
  }

  /// Check for scheduled maintenance records coming up
  async checkScheduledMaintenance(): Promise<void> {
    const tid = this.narrowingTenantId();
    try {
      const fleetManagers = await this.legacyPrisma.user.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via agency.tenantId when tid)
        where: {
          role: { name: { contains: 'Fleet Manager' } },
          status: 'ACTIVE',
          notificationPreference: { isNot: null },
          ...(tid ? { agency: { tenantId: tid } } : {}),
        },
        include: { notificationPreference: true, agency: true },
      });

      for (const manager of fleetManagers) {
        if (!manager.notificationPreference) continue;
        const maintenanceAlertDays = manager.notificationPreference.complianceDaysBefore ?? 7;

        const upcomingDate = new Date();
        upcomingDate.setDate(upcomingDate.getDate() + maintenanceAlertDays);

        const scheduledRecords = await this.legacyPrisma.maintenanceRecord.findMany({ // @tenant-reviewed: phase214-pilot-scope (narrowed via tenantId when tid)
          where: {
            vehicle: { agencyId: manager.agencyId, deletedAt: null },
            status: 'SCHEDULED',
            scheduledDate: { lte: upcomingDate, gte: new Date() },
            deletedAt: null,
            ...(tid ? { tenantId: tid } : {}),
          },
          include: { vehicle: true, maintenanceType: true, workshop: true },
        });

        for (const record of scheduledRecords) {
          const existing = await this.legacyPrisma.notification.findFirst({ // @tenant-reviewed: phase214-pilot-scope (dedupe scoped by tenantId when tid)
            where: {
              userId: manager.id,
              relatedEntityId: record.id,
              type: 'VEHICLE_SERVICE_DUE',
              isRead: false,
              createdAt: { gte: new Date(Date.now() - 86400000) },
              ...(tid ? { tenantId: tid } : {}),
            },
          });

          if (!existing) {
            const daysUntil = Math.ceil((record.scheduledDate!.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
            const severity = daysUntil <= 3 ? 'HIGH' : daysUntil <= 7 ? 'MEDIUM' : 'LOW';

            await this.createInAppWithDedup({ // @tenant-reviewed: phase246-notifications-internal-scan-dedup (routes scan creates through dedup helper)
              userId: manager.id,
              title: `${record.vehicle.registrationNumber}: Scheduled Maintenance`,
              message: `${record.maintenanceType?.name ?? 'Maintenance'} scheduled in ${daysUntil} days at ${record.workshop?.name ?? 'workshop'}`,
              titleKey: 'events.vehicleScheduledMaintenance.title',
              messageKey: 'events.vehicleScheduledMaintenance.body',
              params: {
                registrationNumber: record.vehicle.registrationNumber,
                maintenanceTypeName: record.maintenanceType?.name ?? 'Maintenance',
                daysUntil,
                workshopName: record.workshop?.name ?? 'workshop',
              },
              type: 'VEHICLE_SERVICE_DUE',
              channel: 'in_app',
              relatedEntity: 'MaintenanceRecord',
              relatedEntityId: record.id,
              daysUntilDue: daysUntil,
              severity,
              ...(tid ? { tenantId: tid } : {}),
            }, tid);
          }
        }
      }
    } catch (error: any) {
      if (error?.code === 'P2021' || error?.message?.includes('does not exist')) {
        // Silently skip - migration not yet applied
      } else {
        throw error;
      }
    }
  }

  /// Run all checks (LEGACY: cross-tenant iteration, unchanged behaviour).
  ///
  /// Phase 2.14 keeps this method untouched so the scheduler can fall
  /// back to it when the tenant-aware flags are off. Production
  /// continues to run THIS method.
  async runAllChecks(): Promise<void> {
    // Each check is isolated so a transient pg-pool timeout in one of
    // them (the Notifications batch fans out a lot of small queries and
    // can race the pool under load) doesn't skip the others. Failures
    // log at warn — the cron re-fires on the next tick, so transient
    // pool exhaustion is self-healing.
    const checks: Array<[string, () => Promise<void>]> = [
      ['expiringCompliance',  () => this.checkExpiringCompliance()],
      ['serviceDue',          () => this.checkServiceDue()],
      ['scheduledMaintenance',() => this.checkScheduledMaintenance()],
      ['overdue',             () => this.checkOverdue()],
      ['documentExpiry',      async () => { await this.checkDocumentExpiry(); }],
      ['pipelineDeadlines',   () => this.checkPipelineDeadlines()],
      ['employeeContracts',   () => this.checkEmployeeContracts()],
      ['noteReminders',       async () => { await this.checkNoteReminders(); }],
      ['appointmentReminders',async () => { await this.checkAppointmentReminders(); }],
    ];
    for (const [name, run] of checks) {
      try {
        await run();
      } catch (error: any) {
        // eslint-disable-next-line no-console
        console.warn(
          `Notification check '${name}' failed (will retry on next tick): ${
            error?.message ?? error
          }`,
        );
      }
    }
  }

  /**
   * Phase 2.14 — tenant-aware runAllChecks.
   *
   * REQUIRES:
   *   - `TENANT_AWARE_JOBS_ENABLED=true`
   *   - `TENANT_JOB_FANOUT_ENABLED=true`
   *   - env classifies as SAFE_CLONE / SAFE_STAGING
   *   - FeatureFlagsService injected
   *
   * Discovers ACTIVE tenants, plans per-tenant fanout via
   * `TenantJobFanoutPlanner`, then executes each tenant's
   * `runAllChecksForTenant(tenantId)` inside a `runForTenant` ALS frame.
   *
   * Failures of one tenant do NOT abort other tenants. Per-tenant
   * results (ok/duration/error) are logged.
   */
  async runAllChecksTenantAware(): Promise<{
    plannedTenants: number;
    executedTenants: number;
    failedTenants: number;
    skipped: number;
  }> {
    if (!this.tenantAwareSchedulerActive()) {
      // Defensive: the scheduler should never call this when flags are
      // off, but if a test/harness invokes it directly, fall back to
      // legacy and report zero plan.
      this.logger.warn('[tenant-aware] flags not set — falling back to legacy runAllChecks');
      await this.runAllChecks();
      return { plannedTenants: 0, executedTenants: 0, failedTenants: 0, skipped: 0 };
    }

    // Tenant discovery. Uses `legacyPrisma` because tenant lookup is a
    // platform-global read; the per-tenant work routes through the
    // pilot accessor inside `runAllChecksForTenant`.
    const tenants = await this.legacyPrisma.tenant.findMany({ // @tenant-reviewed: phase214-pilot-scope (tenant catalog discovery)
      select: { id: true, slug: true, status: true },
    }) as Array<{ id: string; slug: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' }>;

    const planner = new TenantJobFanoutPlanner();
    const plan = planner.plan(
      'notifications.runAllChecks',
      tenants,
      () => ({}),
      { activeOnly: true, excludeSystem: true },
    );

    this.logger.log(
      `[tenant-aware] plan: ${plan.tenants.length} tenants, ${plan.skipped.length} skipped`,
    );

    const outcome = await runForTenantBatch(
      plan.tenants.map((p) => p.tenantId),
      (tid) => this.runAllChecksForTenant(tid),
      { concurrency: 4, perTenantTimeoutMs: 60_000 },
    );

    const failed = outcome.results.filter((r) => !r.ok);
    if (failed.length > 0) {
      for (const f of failed) {
        this.logger.error(
          `[tenant-aware] tenant ${f.tenantId} failed: ${f.error?.name}: ${f.error?.message}`,
        );
      }
    }

    return {
      plannedTenants: plan.tenants.length,
      executedTenants: outcome.results.length,
      failedTenants: failed.length,
      skipped: plan.skipped.length + outcome.skipped.length,
    };
  }

  /**
   * Phase 6 (TW-019 / TW-020) — the short-interval reminder checks (time-
   * of-day reminders cannot wait for the 6-hour run). Same two paths as the
   * full run: legacy (all tenants, one scan) or, when the tenant-aware
   * scheduler is engaged, one scan per ACTIVE tenant in its ALS frame.
   */
  async runReminderChecks(): Promise<void> {
    const run = async () => {
      try { await this.checkNoteReminders(); } catch (error: any) {
        console.warn(`Notification check 'noteReminders' failed (will retry on next tick): ${error?.message ?? error}`);
      }
      try { await this.checkAppointmentReminders(); } catch (error: any) {
        console.warn(`Notification check 'appointmentReminders' failed (will retry on next tick): ${error?.message ?? error}`);
      }
    };
    if (!this.tenantAwareSchedulerActive()) { await run(); return; }
    const tenants = await this.legacyPrisma.tenant.findMany({ // @tenant-reviewed: phase6-reminder-tick (tenant catalog discovery)
      select: { id: true, slug: true, status: true },
    }) as Array<{ id: string; slug: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' }>;
    const plan = new TenantJobFanoutPlanner().plan('notifications.reminders', tenants, () => ({}), { activeOnly: true, excludeSystem: true });
    await runForTenantBatch(plan.tenants.map((p) => p.tenantId), async () => { await run(); }, { concurrency: 4, perTenantTimeoutMs: 60_000 });
  }

  /**
   * Per-tenant entry point used by the fanout runner. The tenant id
   * is in ALS by the time this runs; the existing `check*` methods
   * read it via `TenantContext.optional()` if they need it.
   *
   * Phase 2.14 keeps the existing `check*` bodies on `legacyPrisma`
   * (they iterate `User` across all tenants today). They will be
   * narrowed to the active tenant in a follow-up pass — for now,
   * the tenant boundary is enforced by the surrounding ALS frame +
   * the read-path pilot scope on `notification.findFirst` /
   * `notification.create` calls.
   */
  async runAllChecksForTenant(_tenantId: string): Promise<void> {
    // The four legacy `check*` methods are not yet narrowed by tenant
    // (Phase 2.14 ships the framework + adapter; the per-check tenant
    // narrowing is the Phase 2.14.1 follow-up). Calling them inside a
    // tenant ALS frame is still safe because:
    //   - they only READ User/Vehicle (no pilot-scoped writes here),
    //   - their `notification.create` calls land tenantId via the
    //     existing pilot scope when the pilot module flag is on.
    // See SAAS_PHASE2_NOTIFICATIONS_SCHEDULER_PILOT_RESULTS.md §6 for
    // the migration plan to a fully tenant-narrowed check loop.
    try {
      await this.checkExpiringCompliance();
      await this.checkServiceDue();
      await this.checkScheduledMaintenance();
      await this.checkOverdue();
      await this.checkDocumentExpiry();
      await this.checkPipelineDeadlines();
      await this.checkEmployeeContracts();
      await this.checkNoteReminders();
      await this.checkAppointmentReminders();
    } catch (error) {
      // Re-throw so the batch runner records the failure per tenant.
      throw error;
    }
  }

  /// Phase 2.14 fanout-writer contract.
  ///
  /// When the tenant-aware scheduler path is active
  /// (`TENANT_AWARE_JOBS_ENABLED && TENANT_JOB_FANOUT_ENABLED &&
  ///  staging`), the fanout writers REQUIRE a tenant in ALS. Calling
  /// them without context raises `MissingTenantContextError`. This
  /// closes the cross-tenant fanout hole described in Phase 2.10's
  /// scope-split doc.
  ///
  /// When the tenant-aware path is OFF (production default), the
  /// writers preserve their pre-Phase-2.14 behaviour byte-identically.
  private assertTenantForFanout(method: string): void {
    if (!this.tenantAwareSchedulerActive()) return;
    if (!TenantContext.optional()) {
      throw new MissingTenantContextError(`notifications.${method}`);
    }
  }

  // ── Phase 2.45 — per-recipient notification dedup ────────────────────────
  //
  // Default: disabled (NOTIFICATION_DEDUP_ENABLED=false). When the flag is
  // off, callers fall through to a plain `notification.create` and the path
  // is byte-identical to pre-2.45.
  //
  // When the flag is on, we look up an existing in-app notification for the
  // SAME tenant + recipient + type + relatedEntity + relatedEntityId within
  // the configured window (default 360 minutes). If one is found, we
  // SUPPRESS the create and report a `deduped` count. Tenant scoping is
  // mandatory — the dedup query always carries the active tenantId so it
  // CANNOT match cross-tenant rows. Missing tenant context is handled by
  // refusing the dedup probe and falling through to legacy behaviour
  // (caller's `assertTenantForFanout` already gates this earlier).
  //
  // Identity: (tenantId, userId, type, relatedEntity, relatedEntityId,
  //            createdAt >= now - window).
  // Limitations:
  //   - relatedEntityId is required to dedup; without it the lookup falls
  //     back to type-only matching, which is too coarse for general use,
  //     so we explicitly do NOT dedup when relatedEntityId is absent.
  //
  // @tenant-reviewed: phase245-notifications-dedup
  private dedupWindowMinutes(): number {
    const raw = process.env.NOTIFICATION_DEDUP_WINDOW_MINUTES;
    const n = raw ? Number(raw) : 360;
    return Number.isFinite(n) && n > 0 ? n : 360;
  }

  private async createInAppWithDedup(data: any, tid: string | null): Promise<{ created: number; deduped: number }> {
    const dedupOn = !!this.flags?.notificationDedupEnabled();
    // Dedup requires both: flag on, an explicit tenantId, AND a
    // (relatedEntity, relatedEntityId) pair. If any are missing we fall
    // through to a plain create.
    if (dedupOn && tid && data.relatedEntity && data.relatedEntityId) {
      const since = new Date(Date.now() - this.dedupWindowMinutes() * 60 * 1000);
      // @tenant-reviewed: phase245-notifications-dedup (tenantId always present in lookup)
      const existing = await this.legacyPrisma.notification.findFirst({
        where: {
          tenantId: tid,
          userId: data.userId,
          type: data.type,
          relatedEntity: data.relatedEntity,
          relatedEntityId: data.relatedEntityId,
          createdAt: { gte: since },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (existing) {
        return { created: 0, deduped: 1 };
      }
    }
    await this.legacyPrisma.notification.create({ data });
    return { created: 1, deduped: 0 };
  }

  /// Notify uploader and users with specific roles.
  ///
  /// `i18n` is optional — pass `{ titleKey, messageKey?, params? }` to
  /// have the reader render translations against the requester's locale.
  /// When omitted, the existing English `title`/`message` flow is used
  /// unchanged (backward compatible with all current callers).
  ///
  /// Phase 2.14: refuses without a tenant in ALS when the tenant-aware
  /// scheduler path is active.
  async notifyUploaderAndRoles(
    uploaderId: string,
    roles: string[],
    eventKey: NotifEventKey,
    title: string,
    message: string,
    relatedEntity?: string,
    relatedEntityId?: string,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
  ): Promise<{ created: number; deduped: number }> {
    this.assertTenantForFanout('notifyUploaderAndRoles');
    // Phase 1.3 (SEC-06): audience derived from the subject's tenant.
    const { recipients, tenantId: tid } = await this.resolveAudience({
      roles, uploaderId, eventKey, relatedEntity: relatedEntity || 'Document', relatedEntityId,
    });
    const gatedIds = new Set(recipients);
    const type = (EVENT_TO_TYPE[eventKey] || 'INFO') as NotificationType;

    let created = 0, deduped = 0;
    for (const userId of gatedIds) {
      // Spec 4.11.2 — per-user, per-event channel toggles. In-app and
      // email are independent: a user who turned in-app off but kept
      // email on still gets a row in the outbox.
      if (await this.userWantsChannel(userId, eventKey, 'in_app')) {
        // @tenant-reviewed: phase215-pilot-scope (writes tenantId when tid)
        const r = await this.createInAppWithDedup({
          userId,
          title,
          message,
          titleKey:   i18n?.titleKey   ?? null,
          messageKey: i18n?.messageKey ?? null,
          params:     (i18n?.params ?? null) as any,
          type,
          channel: 'in_app',
          relatedEntity: relatedEntity || 'Document',
          relatedEntityId,
          ...(tid ? { tenantId: tid } : {}),
        }, tid);
        created += r.created;
        deduped += r.deduped;
      }
      await this.enqueueEmail(userId, eventKey, title, message, relatedEntity, relatedEntityId, tid, i18n);
    }
    return { created, deduped };
  }

  /// Notify users with specific roles.
  ///
  /// Same `i18n` opt-in as `notifyUploaderAndRoles` — see that doc for
  /// fallback semantics.
  ///
  /// Phase 2.14: refuses without a tenant in ALS when the tenant-aware
  /// scheduler path is active.
  async notifyUsersByRoles(
    roles: string[],
    eventKey: NotifEventKey,
    title: string,
    message: string,
    relatedEntity?: string,
    relatedEntityId?: string,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
  ): Promise<{ created: number; deduped: number }> {
    this.assertTenantForFanout('notifyUsersByRoles');
    // Phase 1.3 (SEC-06): audience derived from the subject's tenant.
    const { recipients, tenantId: tid } = await this.resolveAudience({ roles, eventKey, relatedEntity, relatedEntityId });
    const gatedIds = new Set(recipients);
    const type = (EVENT_TO_TYPE[eventKey] || 'INFO') as NotificationType;

    let created = 0, deduped = 0;
    for (const userId of gatedIds) {
      if (await this.userWantsChannel(userId, eventKey, 'in_app')) {
        // @tenant-reviewed: phase215-pilot-scope (writes tenantId when tid)
        const r = await this.createInAppWithDedup({
          userId,
          title,
          message,
          titleKey:   i18n?.titleKey   ?? null,
          messageKey: i18n?.messageKey ?? null,
          params:     (i18n?.params ?? null) as any,
          type,
          channel: 'in_app',
          relatedEntity,
          relatedEntityId,
          ...(tid ? { tenantId: tid } : {}),
        }, tid);
        created += r.created;
        deduped += r.deduped;
      }
      await this.enqueueEmail(userId, eventKey, title, message, relatedEntity, relatedEntityId, tid, i18n);
    }
    return { created, deduped };
  }

  /**
   * Notify a specific list of user ids. Used by emitters that already
   * know the exact recipients (e.g. pipeline stage assignees, workflow
   * access grants). Applies the same permission gate + per-event matrix
   * check that notifyUsersByRoles uses, so a recipient who lacks the
   * event's requiredPermission or opted out of in-app for the event
   * still gets nothing.
   */
  async notifyUsers(
    userIds: string[],
    eventKey: NotifEventKey,
    title: string,
    message: string,
    relatedEntity?: string,
    relatedEntityId?: string,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
    /** Optional priority name (URGENT | HIGH | NORMAL | LOW). Mostly
     *  used by SYSTEM admin endpoints — routine fanouts let the DB
     *  default (3 = NORMAL) handle it without a row-level write. */
    priority?: string,
    /** Phase 1.3 (SEC-06): the audience tenant when the subject has none (tenant broadcasts). */
    scope?: { tenantId?: string | null },
  ): Promise<{ created: number; deduped: number }> {
    this.assertTenantForFanout('notifyUsers');
    const deduped0 = Array.from(new Set(userIds.filter(Boolean)));
    if (!deduped0.length) return { created: 0, deduped: 0 };
    // Phase 1.3 (SEC-06): explicit recipients are restricted to current
    // members of the subject's tenant (and its event permission there).
    const { recipients, tenantId: tid } = await this.resolveAudience({ userIds: deduped0, eventKey, relatedEntity, relatedEntityId, fallbackTenantId: scope?.tenantId ?? null });
    const gatedIds = new Set(recipients);
    const type = (EVENT_TO_TYPE[eventKey] || 'INFO') as NotificationType;
    const priorityRank = NotificationsService.priorityNameToRank(priority);

    let created = 0, deduped = 0;
    for (const userId of gatedIds) {
      if (await this.userWantsChannel(userId, eventKey, 'in_app')) {
        const r = await this.createInAppWithDedup({
          userId,
          title,
          message,
          titleKey:   i18n?.titleKey   ?? null,
          messageKey: i18n?.messageKey ?? null,
          params:     (i18n?.params ?? null) as any,
          ...(priorityRank != null ? { priority: priorityRank } : {}),
          type,
          channel: 'in_app',
          relatedEntity,
          relatedEntityId,
          ...(tid ? { tenantId: tid } : {}),
        }, tid);
        created += r.created;
        deduped += r.deduped;
      }
      await this.enqueueEmail(userId, eventKey, title, message, relatedEntity, relatedEntityId, tid, i18n);
    }
    return { created, deduped };
  }

  /**
   * Broadcast a notification to every active user in a scope. Used by
   * the SYSTEM_* events (maintenance announcements, bulk-job results,
   * audit alerts) where the audience isn't a single role list.
   *
   * Scope rules:
   *   - `scopeTenantId === undefined`: fan out to every active user
   *     across every tenant. Reserved for SUPER USERs.
   *   - `scopeTenantId === <id>`: fan out to active users whose
   *     primary agency belongs to that tenant. Same predicate the
   *     two role-based fanouts already use.
   *
   * Permission gate + per-event preferences matrix run as usual
   * inside notifyUsers, so a user who lacks the event's
   * requiredPermission (or muted in-app for the event) still hears
   * nothing. SYSTEM_MAINTENANCE has no permission gate by design —
   * every user sees it.
   */
  async notifyAllUsers(
    scopeTenantId: string | undefined,
    eventKey: NotifEventKey,
    title: string,
    message: string,
    relatedEntity?: string,
    relatedEntityId?: string,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
    priority?: string,
  ): Promise<{ created: number; deduped: number; recipients: number }> {
    // Phase 1.3 (SEC-06): a tenant broadcast reaches the tenant's CURRENT
    // members (home agency or ACTIVE membership) and is attributed to it.
    // `undefined` stays the explicit platform-wide broadcast (platform
    // operator endpoints, version announcements).
    const userIds = scopeTenantId
      ? await tenantAudience(this.legacyPrisma, scopeTenantId, { requiredPermission: null })
      : (await this.legacyPrisma.user.findMany({ where: { status: 'ACTIVE', deletedAt: null }, select: { id: true } })).map(u => u.id);
    if (!userIds.length) return { created: 0, deduped: 0, recipients: 0 };
    const r = await this.notifyUsers(
      userIds,
      eventKey,
      title,
      message,
      relatedEntity,
      relatedEntityId,
      i18n,
      priority,
      { tenantId: scopeTenantId ?? null },
    );
    return { ...r, recipients: userIds.length };
  }

  /**
   * Phase 1.3 (SEC-06 / BD-08 pending) — a platform event with no tenant
   * subject: delivered only to explicitly authorised platform recipients
   * (active PlatformAdmin rows), never broadcast to every tenant's users.
   */
  async notifyPlatformRecipients(
    eventKey: NotifEventKey,
    title: string,
    message: string,
    relatedEntity?: string,
    relatedEntityId?: string,
    i18n?: { titleKey?: string; messageKey?: string; params?: Record<string, unknown> },
    priority?: string,
  ): Promise<{ created: number; deduped: number; recipients: number }> {
    const ids = await platformRecipientIds(this.legacyPrisma);
    if (!ids.length) return { created: 0, deduped: 0, recipients: 0 };
    const r = await this.notifyUsers(ids, eventKey, title, message, relatedEntity, relatedEntityId, i18n, priority);
    return { ...r, recipients: ids.length };
  }

  /// Check if high balance alert was recently sent
  async wasHighBalanceAlertRecentlySent(entityId: string): Promise<boolean> {
    const t = this.scope().tenantWhere();
    const recent = await this.prisma.notification.findFirst({ // @tenant-reviewed: phase210-pilot-scope
      where: {
        relatedEntityId: entityId,
        type: 'WARNING',
        createdAt: { gte: new Date(Date.now() - 86400000) },
        ...t,
      },
    });
    return !!recent;
  }

  // ── Document expiry tiers ────────────────────────────────────────────────
  //
  // Spec §4.11.2 — Documents & Compliance: notify "60/30/14/7 days
  // before expiry". The upload-time emission already fires when a doc
  // is uploaded already-expiring, but multi-tier reminders need a
  // scan. This method runs from the notifications cron (legacy +
  // tenant-aware paths) every 6 hours and emits one notification per
  // (document, tier) pair the first time it crosses the threshold.

  private static readonly DOC_NOTIFY_ROLES_FOR_SCAN =
    ['System Admin', 'HR Manager', 'Compliance Officer'];
  /** REV-059: documents are read in id-ordered cursor batches of this size — no ceiling. */
  static readonly DOC_SCAN_BATCH = 500;

  /** BD-37: the stored global default, or null when unset / invalid (then the built-in applies). */
  async readGlobalReminderDays(): Promise<number[] | null> {
    const row = await this.legacyPrisma.systemSetting.findUnique({ where: { key: GLOBAL_REMINDER_DAYS_KEY }, select: { value: true } });
    if (!row) return null;
    const v = parseStoredReminderDays(row.value);
    if (!v) this.logger.warn(`[document-expiry] stored ${GLOBAL_REMINDER_DAYS_KEY} is invalid; the built-in default applies`);
    return v;
  }

  /**
   * Phase 5 — durable dedup. Claims one (tenant, recipient, document,
   * expiry lifecycle, event, interval, channel) key in
   * notification_dedup_ledger and, only when the claim is new, runs
   * `effect` in the SAME transaction: the in-app row and its ledger key
   * commit or roll back together, so a retry after a crash neither loses
   * nor duplicates the notification.
   */
  private async withLedgerClaim(
    key: { tenantId: string | null; userId: string; documentId: string; lifecycle: string; event: string; intervalDays: number; channel: 'IN_APP' | 'EMAIL' },
    effect: (tx: any) => Promise<void>,
  ): Promise<boolean> {
    return this.legacyPrisma.$transaction(async (tx: any) => {
      const claimed = await tx.$queryRawUnsafe(
        `INSERT INTO "notification_dedup_ledger"
            ("id","tenantKey","recipientUserId","documentId","expiryLifecycle","eventType","intervalDays","channel")
          VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT ("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", "channel") DO NOTHING
          RETURNING "id"`,
        key.tenantId ?? 'PLATFORM', key.userId, key.documentId, key.lifecycle, key.event, key.intervalDays, key.channel,
      ) as Array<{ id: string }>;
      if (!claimed.length) return false;
      await effect(tx);
      return true;
    });
  }

  /**
   * Phase 5 (TW-021/022/023, REV-059) — the document expiry reminder scan.
   *
   *   Batching   every eligible document is visited, in id-ordered cursor
   *              batches (no 5,000 ceiling); one tenant per scheduler pass
   *              on the tenant-aware path, every tenant on the legacy path.
   *   Eligible   not deleted, not archived, not REJECTED, not muted
   *              (TW-023), with an expiry date.
   *   Calendar   calendar days in Europe/Bratislava; a document is valid
   *              through its expiry day (BD-22), expired from the next day.
   *   Intervals  the type's override, else the global default, else
   *              [60,30,14,7] (BD-37); only the CLOSEST reached interval is
   *              emitted (no burst).
   *   Audience   unchanged: uploader + document-notify roles, current
   *              members of the document owner's tenant with the event's
   *              permission (resolveAudience); per-event in-app preference,
   *              fail closed.
   *   Dedup      the durable ledger: one reminder per document lifecycle
   *              (its expiry date), event, interval, recipient and channel.
   *              EXPIRED is interval 0. A renewed document is a new
   *              document; a changed expiry date is a new lifecycle.
   *   Email      these events are digest-only: their email is the daily
   *              digest, never a per-row email.
   */
  async checkDocumentExpiry(opts: { now?: Date } = {}): Promise<{ scanned: number; emitted: number; batches: number; ineligible: number }> {
    const tid = this.narrowingTenantId();
    const now = opts.now ?? this.clock.now();
    const globalDays = await this.readGlobalReminderDays();
    const maxHorizon = MAX_REMINDER_DAY;
    // Upper bound for the read: the longest any interval can reach (filtered exactly per type below).
    const horizon = zonedDayStart(now, maxHorizon + 1);

    let cursor: string | null = null;
    let scanned = 0, emitted = 0, batches = 0, ineligible = 0;
    for (;;) {
      const docs: any[] = await this.legacyPrisma.document.findMany({
        where: {
          deletedAt: null,
          archivedAt: null,
          notificationsMutedAt: null,
          expiryDate: { not: null, lt: horizon },
          status: { not: 'REJECTED' as any },
          ...(tid ? { tenantId: tid } : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true, docId: true, name: true, expiryDate: true, status: true,
          uploadedById: true, entityType: true, entityId: true, tenantId: true,
          deletedAt: true, archivedAt: true, notificationsMutedAt: true,
          documentType: { select: { name: true, expiryReminderDays: true } },
        },
        orderBy: { id: 'asc' },
        take: NotificationsService.DOC_SCAN_BATCH,
      });
      if (!docs.length) break;
      batches += 1;
      cursor = docs[docs.length - 1].id;
      // Phase 6 (REV-070): the owners of the batch, read once (bounded).
      const owners = await this.reminderOwners(this.legacyPrisma, docs);
      for (const doc of docs) {
        scanned += 1;
        try {
          const subject = documentReminderSubject(doc, owners.get(`${doc.entityType}:${doc.entityId}`));
          if (!subject.ok) { ineligible += 1; continue; }
          emitted += await this.emitDocumentExpiry(doc, subject.tenantId, now, globalDays);
        } catch (e) {
          this.logger.warn(`document-expiry emit failed (${doc.id}): ${(e as Error)?.message}`);
        }
      }
      if (docs.length < NotificationsService.DOC_SCAN_BATCH) break;
    }
    if (emitted > 0) this.logger.log(`[document-expiry] emitted ${emitted} notification(s) over ${scanned} document(s)`);
    return { scanned, emitted, batches, ineligible };
  }

  /** Owners (employee / applicant) of a batch of documents, keyed `${entityType}:${entityId}`. */
  async reminderOwners(db: any, docs: Array<{ entityType?: string | null; entityId?: string | null }>): Promise<Map<string, any>> {
    const sel = { id: true, firstName: true, lastName: true, tenantId: true, deletedAt: true, agency: { select: { name: true, tenantId: true } } };
    const ids = (kind: string) => Array.from(new Set(docs.filter((d) => d.entityType === kind && d.entityId).map((d) => String(d.entityId))));
    const [emps, apps] = await Promise.all([
      ids('EMPLOYEE').length ? db.employee.findMany({ where: { id: { in: ids('EMPLOYEE') } }, select: sel }) : [],
      ids('APPLICANT').length ? db.applicant.findMany({ where: { id: { in: ids('APPLICANT') } }, select: sel }) : [],
    ]);
    const out = new Map<string, any>();
    for (const e of emps as any[]) out.set(`EMPLOYEE:${e.id}`, e);
    for (const a of apps as any[]) out.set(`APPLICANT:${a.id}`, a);
    return out;
  }

  /**
   * Phase 6 (REV-070) — re-read a document and its owner INSIDE a
   * transaction (FOR SHARE on the document) and decide whether it is still
   * the same reminder subject: same authoritative tenant, same expiry
   * lifecycle, not deleted / archived / muted.
   */
  async documentStillReminderSubject(tx: any, documentId: string, expect: { tenantId: string; lifecycle: string }): Promise<boolean> {
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT id, status::text AS status, "expiryDate", "tenantId", "entityType"::text AS "entityType", "entityId",
              "deletedAt", "archivedAt", "notificationsMutedAt"
         FROM "documents" WHERE id = $1 FOR SHARE`, documentId);
    const doc = rows[0];
    if (!doc) return false;
    const owners = await this.reminderOwners(tx, [doc]);
    const subject = documentReminderSubject(doc, owners.get(`${doc.entityType}:${doc.entityId}`));
    return subject.ok && subject.tenantId === expect.tenantId && lifecycleOf(doc.expiryDate) === expect.lifecycle;
  }

  /** One document: decide the due notice, resolve the audience, emit once per recipient. */
  private async emitDocumentExpiry(doc: any, subjectTenant: string, now: Date, globalDays: number[] | null): Promise<number> {
    const due = dueDocumentReminder(doc, now, globalDays, { includeRejected: false });
    if (!due) return 0;
    const { event, interval, lifecycle, daysLeft } = due as { event: NotifEventKey; interval: number; lifecycle: string; daysLeft: number };
    const expired = event === NOTIF_EVENTS.DOCUMENT_EXPIRED;
    const relatedEntity = doc.entityType as string;
    const { recipients, tenantId } = await this.resolveAudience({
      roles: NotificationsService.DOC_NOTIFY_ROLES_FOR_SCAN, uploaderId: doc.uploadedById || undefined,
      eventKey: event, relatedEntity, relatedEntityId: doc.entityId,
    });
    // REV-070: the audience tenant must be the document's authoritative tenant.
    if (!tenantId || tenantId !== subjectTenant) return 0;
    const params: Record<string, unknown> = {
      documentName: doc.name, docId: doc.docId, documentId: doc.id,
      documentType: doc.documentType?.name ?? null,
      expiryDate: doc.expiryDate ? doc.expiryDate.toISOString() : null,
      entityType: doc.entityType, entityId: doc.entityId,
      ...(expired ? {} : { tierDays: interval, daysUntilExpiry: daysLeft }),
    };
    const title = expired ? 'Document Expired' : 'Document Expiring Soon';
    const message = expired
      ? `Document "${doc.name}" (${doc.docId}) is past its expiry date.`
      : `Document "${doc.name}" (${doc.docId}) expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}.`;
    const titleKey = expired ? 'events.documentExpired.title' : 'events.documentExpiringSoon.title';
    const messageKey = expired ? 'events.documentExpired.body' : 'events.documentExpiringSoon.body';
    const type = (EVENT_TO_TYPE[event] || 'INFO') as NotificationType;
    let n = 0;
    for (const userId of recipients) {
      // REV-066: an unreadable preference is not consumed — retried at the next scan.
      if ((await this.channelDecision(userId, event, 'in_app')) !== 'YES') continue;
      const created = await this.withLedgerClaim(
        { tenantId, userId, documentId: doc.id, lifecycle, event, intervalDays: interval, channel: 'IN_APP' },
        async (tx) => {
          // REV-070: eligibility re-checked in the creating transaction.
          if (!(await this.documentStillReminderSubject(tx, doc.id, { tenantId, lifecycle }))) throw new ReminderIneligible('document no longer eligible');
          await tx.notification.create({ data: {
            userId, title, message, titleKey, messageKey, params: params as any, type, channel: 'in_app', eventType: event,
            relatedEntity, relatedEntityId: doc.entityId, ...(tenantId ? { tenantId } : {}),
          } });
        },
      );
      if (created) n += 1;
    }
    return n;
  }

  // ── Subject reminders on the durable ledger (Phase 6, R-3) ───────────────
  //
  // Contract expiry and workflow deadline reminders used to look for an
  // earlier notification row (`params->>'tierDays'` …) before emitting —
  // a probe that never matched the rows the fan-out actually wrote (they
  // carry no eventType), so every scan could repeat them. They now use
  // notification_subject_ledger exactly like document reminders use
  // notification_dedup_ledger: one row per (tenant, recipient, subject,
  // lifecycle, event, interval, channel), claimed in the transaction that
  // creates the in-app row or queues the e-mail; a rollback (error,
  // ineligible subject) releases the claim so it is retried.

  private static readonly SUBJECT_SCAN_BATCH = 500;

  /**
   * Claim one subject-ledger key and, only when the claim is new, run
   * `effect` in the same transaction. false = already claimed, or the
   * effect refused (ReminderIneligible) and the claim was rolled back.
   */
  async withSubjectLedgerClaim(
    key: { tenantId: string | null; userId: string; subjectType: string; subjectId: string; lifecycle: string; event: string; interval: number; channel: 'IN_APP' | 'EMAIL' },
    effect: (tx: any, ledgerId: string) => Promise<void>,
  ): Promise<boolean> {
    try {
      return await this.legacyPrisma.$transaction(async (tx: any) => {
        const claimed = await tx.$queryRawUnsafe(
          `INSERT INTO "notification_subject_ledger"
              ("id","tenantKey","recipientUserId","subjectType","subjectId","lifecycle","eventType","interval","channel")
            VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT ("tenantKey", "recipientUserId", "subjectType", "subjectId", "lifecycle", "eventType", "interval", "channel") DO NOTHING
            RETURNING "id"`,
          key.tenantId ?? 'PLATFORM', key.userId, key.subjectType, key.subjectId, key.lifecycle, key.event, key.interval, key.channel,
        ) as Array<{ id: string }>;
        if (!claimed.length) return false;
        await effect(tx, claimed[0].id);
        return true;
      });
    } catch (e) {
      if (e instanceof ReminderIneligible) return false;
      throw e;
    }
  }

  /** Insert one outbox row inside `tx` (the caller holds the ledger claim). Returns its id. */
  async insertOutboxInTx(tx: any, row: {
    tenantId: string | null; userId: string; event: string; title: string; message: string;
    relatedEntity?: string | null; relatedEntityId?: string | null; params?: Record<string, unknown> | null;
  }): Promise<string> {
    const u = await tx.user.findUnique({ where: { id: row.userId }, select: { email: true, firstName: true, lastName: true, preferredLanguage: true } });
    if (!u?.email) throw new ReminderIneligible('recipient has no e-mail address');
    const eventClass = eventClassOf(row.event);
    const at = this.clock.now();
    const deferral = emailNotBefore(eventClass, at);
    const notBefore = deferral ?? at; // due from the moment it was queued
    const r = await tx.$queryRawUnsafe(
      `INSERT INTO "notification_email_outbox"
          ("tenantId","userId","email","name","eventType","title","message","locale","relatedEntity","relatedEntityId","params","status","eventClass","notBefore","deferredReason")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,'PENDING',$12,$13,$14) RETURNING id::text AS id`,
      row.tenantId, row.userId, u.email, `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email, row.event, row.title, row.message,
      (u as any).preferredLanguage ?? 'en', row.relatedEntity ?? null, row.relatedEntityId ?? null,
      row.params ? JSON.stringify(row.params) : null, eventClass, notBefore, deferral ? 'WEEKEND' : null,
    ) as Array<{ id: string }>;
    return r[0].id;
  }

  /**
   * Phase 6 — subject validators: is this reminder still about a live,
   * unchanged subject, for this recipient? Used in the claiming transaction
   * and again by the outbox worker immediately before delivery.
   * Registered per subject type (TW-019 / TW-020 add theirs).
   */
  private readonly subjectValidators = new Map<string, (db: any, s: { subjectId: string; lifecycle: string; event: string; userId: string }) => Promise<boolean>>([
    ['CONTRACT', async (db, s) => {
      const r: any[] = await db.$queryRawUnsafe(`SELECT "deletedAt", "contractEndDate", status::text AS status FROM "employees" WHERE id = $1`, s.subjectId);
      const e = r[0];
      if (!e || e.deletedAt || !e.contractEndDate) return false;
      if (new Date(e.contractEndDate).toISOString() !== s.lifecycle) return false;
      if (s.event === NOTIF_EVENTS.EMPLOYEE_CONTRACT_ENDED && e.status === 'TERMINATED') return false;
      return true;
    }],
    ['WORKFLOW_PROGRESS', async (db, s) => {
      const r: any[] = await db.$queryRawUnsafe(
        `SELECT p.status::text AS status, p."slaDeadline", p."stageId", a.status::text AS "assignmentStatus",
                EXISTS (SELECT 1 FROM "workflow_stage_users" su WHERE su."stageId" = p."stageId" AND su."userId" = $2 AND su."role" = 'RESPONSIBLE') AS responsible
           FROM "candidate_stage_progress" p JOIN "candidate_workflow_assignments" a ON a.id = p."assignmentId" WHERE p.id = $1`, s.subjectId, s.userId);
      const p = r[0];
      if (!p || !['IN_PROGRESS', 'ACTIVE'].includes(p.status) || p.assignmentStatus !== 'ACTIVE' || !p.slaDeadline) return false;
      return new Date(p.slaDeadline).toISOString() === s.lifecycle && p.responsible === true;
    }],
    // Phase 6 (TW-019): a note reminder — still SCHEDULED at this version,
    // its note live and attributed to the reminder's tenant, and the
    // recipient still its assignee with access to the note.
    [NOTE_REMINDER_SUBJECT, async (db, s) => {
      const version = versionOfLifecycle(s.lifecycle);
      if (version == null) return false;
      const e = await noteReminderEligibility(db, s.subjectId, version);
      return e.ok && e.reminder.assigneeId === s.userId;
    }],
    // Phase 6 (TW-020): an appointment reminder — the appointment still
    // SCHEDULED with this reminder version, its person in the appointment's
    // tenant, and the recipient still its responsible user with access.
    [APPOINTMENT_REMINDER_SUBJECT, async (db, s) => {
      const version = versionOfLifecycle(s.lifecycle);
      if (version == null) return false;
      const e = await appointmentReminderEligibility(db, s.subjectId, version);
      return e.ok && e.appointment.responsibleUserId === s.userId;
    }],
  ]);

  registerSubjectValidator(subjectType: string, fn: (db: any, s: { subjectId: string; lifecycle: string; event: string; userId: string }) => Promise<boolean>): void {
    this.subjectValidators.set(subjectType, fn);
  }

  async subjectStillValid(db: any, s: { subjectType: string; subjectId: string; lifecycle: string; event: string; userId: string }): Promise<boolean> {
    const fn = this.subjectValidators.get(s.subjectType);
    return fn ? fn(db, s) : false;
  }

  /**
   * Emit one subject reminder to its audience: per recipient and channel,
   * one ledger claim; the in-app row / the outbox row is written in the
   * claiming transaction after the subject was re-validated there. An
   * unreadable preference consumes nothing (retried at the next scan).
   * `legacy` (cut-over only): a recipient who already holds an equivalent
   * pre-ledger notification is recorded as satisfied, not notified again.
   */
  async emitSubjectReminder(o: {
    subjectType: string; subjectId: string; lifecycle: string; event: NotifEventKey; interval: number;
    roles?: string[]; userIds?: string[]; relatedEntity: string; relatedEntityId: string;
    title: string; message: string; i18n: { titleKey: string; messageKey: string; params: Record<string, unknown> };
    legacy?: (tx: any, userId: string) => Promise<boolean>;
  }): Promise<{ inApp: number; email: number }> {
    this.assertTenantForFanout('emitSubjectReminder');
    const { recipients, tenantId } = await this.resolveAudience({
      roles: o.roles, userIds: o.userIds, eventKey: o.event, relatedEntity: o.relatedEntity, relatedEntityId: o.relatedEntityId,
    });
    const out = { inApp: 0, email: 0 };
    let digestOnly = false;
    try { digestOnly = !!metaFor(o.event).digestOnly; } catch { digestOnly = false; }
    const type = (EVENT_TO_TYPE[o.event] || 'INFO') as NotificationType;
    const params = { ...o.i18n.params, subjectType: o.subjectType, subjectId: o.subjectId, lifecycle: o.lifecycle };
    for (const userId of recipients) {
      const key = { tenantId, userId, subjectType: o.subjectType, subjectId: o.subjectId, lifecycle: o.lifecycle, event: o.event, interval: o.interval };
      const still = (tx: any) => this.subjectStillValid(tx, { subjectType: o.subjectType, subjectId: o.subjectId, lifecycle: o.lifecycle, event: o.event, userId });
      if ((await this.channelDecision(userId, o.event, 'in_app')) === 'YES') {
        const ok = await this.withSubjectLedgerClaim({ ...key, channel: 'IN_APP' }, async (tx) => {
          if (!(await still(tx))) throw new ReminderIneligible('subject changed');
          if (o.legacy && (await o.legacy(tx, userId))) return; // already notified before the ledger existed
          await tx.notification.create({ data: {
            userId, title: o.title, message: o.message, titleKey: o.i18n.titleKey, messageKey: o.i18n.messageKey,
            params: params as any, type, channel: 'in_app', eventType: o.event,
            relatedEntity: o.relatedEntity, relatedEntityId: o.relatedEntityId, ...(tenantId ? { tenantId } : {}),
          } });
        });
        if (ok) out.inApp += 1;
      }
      if (!digestOnly && (await this.channelDecision(userId, o.event, 'email')) === 'YES') {
        const ok = await this.withSubjectLedgerClaim({ ...key, channel: 'EMAIL' }, async (tx, ledgerId) => {
          if (!(await still(tx))) throw new ReminderIneligible('subject changed');
          if (o.legacy && (await o.legacy(tx, userId))) return;
          const outboxId = await this.insertOutboxInTx(tx, {
            tenantId, userId, event: o.event, title: o.title, message: o.message,
            relatedEntity: o.relatedEntity, relatedEntityId: o.relatedEntityId,
            params: { titleKey: o.i18n.titleKey, messageKey: o.i18n.messageKey, ...params },
          });
          await tx.$executeRawUnsafe(`UPDATE "notification_subject_ledger" SET "outboxId" = $2 WHERE id = $1`, ledgerId, outboxId);
        });
        if (ok) out.email += 1;
      }
    }
    return out;
  }

  // ── Pipeline stage SLA tiers ─────────────────────────────────────────────
  //
  // Spec §4.11.2 — Workflow Pipeline: "Stage deadline approaching". Each
  // stage may carry an slaHours value; the per-candidate progress row stamps
  // slaDeadline. Tiers are unchanged (24 h and 4 h before the deadline);
  // the CLOSEST reached tier is the one due (as for documents — no burst of
  // missed tiers). Phase 6 (R-3): subject WORKFLOW_PROGRESS on the durable
  // ledger; the lifecycle is the deadline instant (a rescheduled deadline is
  // a new lifecycle); the recipients are the stage's RESPONSIBLE users, still
  // re-checked at claim and at delivery.

  private static readonly PIPELINE_SLA_TIERS_HOURS = [24, 4] as const;

  async checkPipelineDeadlines(opts: { now?: Date } = {}): Promise<void> {
    const tid = this.narrowingTenantId();
    const now = opts.now ?? this.clock.now();
    const widestMs = Math.max(...NotificationsService.PIPELINE_SLA_TIERS_HOURS) * 3600 * 1000;
    const horizon = new Date(now.getTime() + widestMs);

    type ProgressRow = {
      id: string; stageId: string; slaDeadline: Date | null; stageName: string; tenantId: string | null;
      candidateId: string; candidateFirst: string | null; candidateLast: string | null;
    };
    let cursor = '';
    let emitted = 0;
    for (;;) {
      const progresses = await this.legacyPrisma.$queryRawUnsafe<ProgressRow[]>(
        `SELECT p.id, p."stageId", p."slaDeadline", s.name AS "stageName", a."tenantId" AS "tenantId",
                a."candidateId" AS "candidateId", c."firstName" AS "candidateFirst", c."lastName" AS "candidateLast"
           FROM "candidate_stage_progress" p
           JOIN "workflow_stages" s ON s.id = p."stageId"
           JOIN "candidate_workflow_assignments" a ON a.id = p."assignmentId"
           LEFT JOIN "applicants" c ON c.id = a."candidateId"
          WHERE p.status IN ('IN_PROGRESS','ACTIVE') AND a.status = 'ACTIVE'
            AND p."slaDeadline" IS NOT NULL AND p."slaDeadline" > $1 AND p."slaDeadline" <= $2
            AND ($3::text IS NULL OR a."tenantId" = $3::text)
            AND p.id > $4
          ORDER BY p.id ASC LIMIT ${NotificationsService.SUBJECT_SCAN_BATCH}`,
        now, horizon, tid, cursor,
      );
      if (!progresses.length) break;
      cursor = progresses[progresses.length - 1].id;
      for (const p of progresses) {
        if (!p.slaDeadline) continue;
        const hoursLeft = Math.ceil((p.slaDeadline.getTime() - now.getTime()) / (3600 * 1000));
        const tier = dueInterval(hoursLeft, [...NotificationsService.PIPELINE_SLA_TIERS_HOURS]);
        if (tier == null) continue;
        const responsibleRows = await this.legacyPrisma.$queryRawUnsafe<{ userId: string }[]>(
          `SELECT "userId" FROM "workflow_stage_users" WHERE "stageId" = $1 AND "role" = 'RESPONSIBLE'`, p.stageId);
        const responsibleIds = responsibleRows.map((r) => r.userId);
        if (!responsibleIds.length) continue; // nobody to notify: nothing is claimed, a later assignment is picked up
        const candidateName = `${p.candidateFirst ?? ''} ${p.candidateLast ?? ''}`.trim();
        try {
          const r = await this.emitSubjectReminder({
            subjectType: 'WORKFLOW_PROGRESS', subjectId: p.id, lifecycle: p.slaDeadline.toISOString(),
            event: NOTIF_EVENTS.PIPELINE_DEADLINE_NEAR, interval: tier, userIds: responsibleIds,
            relatedEntity: 'APPLICANT', relatedEntityId: p.candidateId,
            title: 'Stage deadline approaching',
            message: `${candidateName || 'A candidate'} at "${p.stageName}" has ${hoursLeft} hour${hoursLeft === 1 ? '' : 's'} until the SLA deadline.`,
            i18n: {
              titleKey: 'events.pipelineDeadlineNear.title', messageKey: 'events.pipelineDeadlineNear.body',
              params: { candidateName, stageName: p.stageName, hoursLeft, tierHours: tier, progressId: p.id },
            },
            legacy: (tx, userId) => this.legacyNotificationExists(tx, userId, p.candidateId, 'events.pipelineDeadlineNear.title', { progressId: p.id, tierHours: String(tier) }),
          });
          emitted += r.inApp + r.email;
        } catch (e) {
          this.logger.warn(`pipeline-deadline tier${tier} emit failed (${p.id}): ${(e as Error)?.message}`);
        }
      }
      if (progresses.length < NotificationsService.SUBJECT_SCAN_BATCH) break;
    }
    if (emitted > 0) this.logger.log(`[pipeline-deadlines] emitted ${emitted} notification(s)`);
  }

  /**
   * Cut-over guard (R-3): an equivalent in-app notification written by the
   * pre-ledger code (no eventType; identified by its title key, subject and
   * params) for this recipient. Deleted rows count — they were delivered.
   */
  private async legacyNotificationExists(tx: any, userId: string, relatedEntityId: string, titleKey: string, params: Record<string, string>): Promise<boolean> {
    const keys = Object.keys(params);
    const r: any[] = await tx.$queryRawUnsafe(
      `SELECT 1 FROM "notifications"
        WHERE "userId" = $1 AND "relatedEntityId" = $2 AND "titleKey" = $3 AND "eventType" IS NULL
          ${keys.map((k, i) => `AND ("params"->>'${k.replace(/[^A-Za-z]/g, '')}') = $${4 + i}`).join(' ')}
        LIMIT 1`,
      userId, relatedEntityId, titleKey, ...keys.map((k) => params[k]));
    return r.length > 0;
  }

  // ── Employee contract lifecycle ─────────────────────────────────────────
  //
  // §4.11.2 — "Contract expiring soon" (tiers 30 / 14 / 7 days, unchanged)
  // and "Contract ended" (once the end date has passed, unless TERMINATED).
  // Phase 6 (R-3): subject CONTRACT on the durable ledger; the lifecycle is
  // the contract end date (a changed end date is a new lifecycle); the
  // closest reached tier is due. Employees are read in id-ordered batches
  // (no 5,000 ceiling).

  private static readonly EMPLOYEE_CONTRACT_TIERS = [30, 14, 7] as const;
  private static readonly EMPLOYEE_NOTIFY_ROLES_FOR_SCAN =
    ['System Admin', 'HR Manager', 'Recruiter'];

  async checkEmployeeContracts(opts: { now?: Date } = {}): Promise<void> {
    const tid = this.narrowingTenantId();
    const now = opts.now ?? this.clock.now();
    const horizonDays = Math.max(...NotificationsService.EMPLOYEE_CONTRACT_TIERS);
    const horizon = new Date(now.getTime() + horizonDays * 24 * 60 * 60 * 1000);
    type Row = { id: string; firstName: string | null; lastName: string | null; employeeNumber: string | null; contractEndDate: Date; tenantId: string | null; status: string };
    const msPerDay = 24 * 60 * 60 * 1000;
    let cursor = '';
    let emitted = 0;
    for (;;) {
      const rows = await this.legacyPrisma.$queryRawUnsafe<Row[]>(
        `SELECT id, "firstName", "lastName", "employeeNumber", "contractEndDate", "tenantId", status::text AS status
           FROM "employees"
          WHERE "deletedAt" IS NULL AND "contractEndDate" IS NOT NULL AND "contractEndDate" <= $1
            AND ($2::text IS NULL OR "tenantId" = $2::text) AND id > $3
          ORDER BY id ASC LIMIT ${NotificationsService.SUBJECT_SCAN_BATCH}`,
        horizon, tid, cursor,
      );
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      for (const e of rows) {
        const daysLeft = Math.ceil((e.contractEndDate.getTime() - now.getTime()) / msPerDay);
        const displayName = [e.firstName, e.lastName].filter(Boolean).join(' ');
        const endDate = e.contractEndDate.toISOString().slice(0, 10);
        const lifecycle = e.contractEndDate.toISOString();
        try {
          if (daysLeft <= 0) {
            // A TERMINATED employee's contract ended because the employment was closed.
            if (e.status === 'TERMINATED') continue;
            const r = await this.emitSubjectReminder({
              subjectType: 'CONTRACT', subjectId: e.id, lifecycle, event: NOTIF_EVENTS.EMPLOYEE_CONTRACT_ENDED, interval: 0,
              roles: NotificationsService.EMPLOYEE_NOTIFY_ROLES_FOR_SCAN, relatedEntity: 'EMPLOYEE', relatedEntityId: e.id,
              title: 'Contract ended',
              message: `${displayName || 'An employee'} (${e.employeeNumber ?? e.id.slice(0, 8)}) — contract end date has passed (${endDate}).`,
              i18n: { titleKey: 'events.employeeContractEnded.title', messageKey: 'events.employeeContractEnded.body', params: { fullName: displayName, employeeNumber: e.employeeNumber, contractEndDate: endDate } },
              legacy: (tx, userId) => this.legacyNotificationExists(tx, userId, e.id, 'events.employeeContractEnded.title', { contractEndDate: endDate }),
            });
            emitted += r.inApp + r.email;
            continue;
          }
          const tier = dueInterval(daysLeft, [...NotificationsService.EMPLOYEE_CONTRACT_TIERS]);
          if (tier == null) continue;
          const r = await this.emitSubjectReminder({
            subjectType: 'CONTRACT', subjectId: e.id, lifecycle, event: NOTIF_EVENTS.EMPLOYEE_CONTRACT_EXPIRING, interval: tier,
            roles: NotificationsService.EMPLOYEE_NOTIFY_ROLES_FOR_SCAN, relatedEntity: 'EMPLOYEE', relatedEntityId: e.id,
            title: 'Contract expiring soon',
            message: `${displayName || 'An employee'} (${e.employeeNumber ?? e.id.slice(0, 8)}) — contract expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'} (${endDate}).`,
            i18n: { titleKey: 'events.employeeContractExpiring.title', messageKey: 'events.employeeContractExpiring.body', params: { fullName: displayName, employeeNumber: e.employeeNumber, tierDays: tier, daysUntilEnd: daysLeft, contractEndDate: endDate } },
            legacy: (tx, userId) => this.legacyNotificationExists(tx, userId, e.id, 'events.employeeContractExpiring.title', { tierDays: String(tier), contractEndDate: endDate }),
          });
          emitted += r.inApp + r.email;
        } catch (err) {
          this.logger.warn(`contract reminder emit failed (${e.id}): ${(err as Error)?.message}`);
        }
      }
      if (rows.length < NotificationsService.SUBJECT_SCAN_BATCH) break;
    }
    if (emitted > 0) this.logger.log(`[employee-contracts] emitted ${emitted} notification(s)`);
  }

  // ── Note reminders (Phase 6, TW-019 / BD-34) ─────────────────────────────
  //
  // One assignee, one Europe/Bratislava date and time, no recurrence. A
  // reminder is due once `remindAt` has passed; it is delivered ONCE per
  // version (subject NOTE_REMINDER, lifecycle `v<version>`): a reschedule or
  // reassignment raises the version, so the new schedule is a new delivery
  // and the old one can no longer be sent (the outbox worker re-validates).
  // Per channel the recipient's preference decides; an unreadable preference
  // claims nothing and the reminder stays due (retried at the next scan).
  // An ineligible reminder (note deleted, privacy / access / membership
  // changed, assignee inactive, tenant conflict) is SUPPRESSED with its
  // reason — never re-assigned. The note text and the person's name are
  // never part of the notification; it links to the profile.

  static readonly NOTE_REMINDER_SCAN_LIMIT = 500;
  /** Reasons that mean "changed meanwhile": not suppressed, re-read at the next scan. */
  private static readonly NOTE_REMINDER_TRANSIENT = new Set(['REMINDER_MISSING', 'REMINDER_NOT_SCHEDULED', 'REMINDER_CHANGED', 'CHECK_FAILED']);

  async checkNoteReminders(opts: { now?: Date } = {}): Promise<{ scanned: number; delivered: number; suppressed: number; pending: number }> {
    const tid = this.narrowingTenantId();
    const now = opts.now ?? this.clock.now();
    const db = this.legacyPrisma;
    const out = { scanned: 0, delivered: 0, suppressed: 0, pending: 0 };
    const rows: Array<{ id: string; version: number }> = await db.$queryRawUnsafe(
      `SELECT id, version FROM "profile_note_reminders"
        WHERE status = 'SCHEDULED' AND "remindAt" <= $1
          AND ("dispatchedVersion" IS NULL OR "dispatchedVersion" < version)
          AND ($2::text IS NULL OR "tenantId" = $2::text)
        ORDER BY "remindAt" ASC, id ASC LIMIT ${NotificationsService.NOTE_REMINDER_SCAN_LIMIT}`,
      now, tid,
    );
    for (const row of rows) {
      out.scanned += 1;
      try {
        const r = await this.deliverNoteReminder(row.id, row.version, now);
        if (r === 'DELIVERED') out.delivered += 1;
        else if (r === 'SUPPRESSED') out.suppressed += 1;
        else out.pending += 1;
      } catch (err) {
        out.pending += 1;
        this.logger.warn(`note reminder delivery failed (${row.id}): ${(err as Error)?.message}`);
      }
    }
    if (out.delivered || out.suppressed) this.logger.log(`[note-reminders] delivered ${out.delivered}, suppressed ${out.suppressed}`);
    return out;
  }

  private async deliverNoteReminder(id: string, version: number, now: Date): Promise<'DELIVERED' | 'SUPPRESSED' | 'PENDING'> {
    const decide = async (db: any) => {
      const e = await noteReminderEligibility(db, id, version);
      return e.ok
        ? { ok: true, tenantId: e.reminder.tenantId, recipientId: e.reminder.assigneeId, relatedEntity: e.ownerType, relatedEntityId: e.ownerId,
            dueLocal: `${e.reminder.localDate} ${e.reminder.localTime}` }
        : { ok: false, reason: e.reason };
    };
    return this.deliverDueReminder({
      id, version, now, subjectType: NOTE_REMINDER_SUBJECT, event: NOTIF_EVENTS.NOTE_REMINDER_DUE,
      titleKey: 'events.noteReminderDue.title', messageKey: 'events.noteReminderDue.body', idParam: 'reminderId',
      table: 'profile_note_reminders', transient: NotificationsService.NOTE_REMINDER_TRANSIENT, decide,
      settle: (outcome) => this.settleNoteReminder(id, version, now, outcome),
    });
  }

  /**
   * One due reminder version (note reminders, appointment reminders): the
   * eligibility decision, per channel the recipient's preference, one
   * ledger claim per channel (subject `subjectType`, lifecycle
   * `v<version>`, so a version is delivered at most once per channel), the
   * whole decision repeated inside each claim with the reminder row locked
   * FOR SHARE, and the outcome settled only when still deliverable. An
   * unreadable preference claims nothing and leaves the reminder pending;
   * an ineligible reminder is suppressed with its reason, a transient one
   * ("changed meanwhile") is left for the next scan.
   */
  private async deliverDueReminder(spec: {
    id: string; version: number; now: Date; subjectType: string; event: string; titleKey: string; messageKey: string; idParam: string;
    table: string; transient: Set<string>;
    decide: (db: any) => Promise<{ ok: boolean; reason?: string; tenantId?: string; recipientId?: string; relatedEntity?: string; relatedEntityId?: string; dueLocal?: string }>;
    settle: (outcome: { suppressed: string } | { delivered: { decisions: Record<string, string>; claimed: Record<string, boolean> } }) => Promise<boolean>;
  }): Promise<'DELIVERED' | 'SUPPRESSED' | 'PENDING'> {
    const db = this.legacyPrisma;
    const { id, version, event, titleKey, messageKey } = spec;
    const e = await spec.decide(db);
    if (!e.ok) {
      if (spec.transient.has(e.reason!)) return 'PENDING';
      return (await spec.settle({ suppressed: e.reason! })) ? 'SUPPRESSED' : 'PENDING';
    }
    const recipient = e.recipientId!;
    const tenantId = e.tenantId!;
    const lifecycle = lifecycleOfVersion(version);
    const params = { dueLocal: e.dueLocal, timeZone: 'Europe/Bratislava', [spec.idParam]: id, subjectType: spec.subjectType, subjectId: id, lifecycle };
    const key = { tenantId, userId: recipient, subjectType: spec.subjectType, subjectId: id, lifecycle, event, interval: 0 };
    const still = async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT 1 FROM "${spec.table}" WHERE id = $1 FOR SHARE`, id);
      const again = await spec.decide(tx);
      if (!again.ok || again.recipientId !== recipient) throw new ReminderIneligible(`${spec.subjectType} changed`);
    };
    const decisions: Record<string, string> = {};
    const claimed: Record<string, boolean> = {};
    decisions.in_app = await this.channelDecision(recipient, event, 'in_app');
    if (decisions.in_app === 'YES') {
      claimed.in_app = await this.withSubjectLedgerClaim({ ...key, channel: 'IN_APP' }, async (tx) => {
        await still(tx);
        await tx.notification.create({ data: {
          userId: recipient, title: tServer(titleKey, params, 'en'), message: tServer(messageKey, params, 'en'),
          titleKey, messageKey, params: params as any, type: 'INFO', channel: 'in_app', eventType: event,
          relatedEntity: e.relatedEntity, relatedEntityId: e.relatedEntityId, tenantId,
        } });
      });
    }
    decisions.email = await this.channelDecision(recipient, event, 'email');
    if (decisions.email === 'YES') {
      const u = await db.user.findUnique({ where: { id: recipient }, select: { preferredLanguage: true } as any }) as any;
      const locale = (u?.preferredLanguage ?? 'en') as ServerLocale;
      claimed.email = await this.withSubjectLedgerClaim({ ...key, channel: 'EMAIL' }, async (tx, ledgerId) => {
        await still(tx);
        const outboxId = await this.insertOutboxInTx(tx, {
          tenantId, userId: recipient, event,
          title: tServer(titleKey, params, locale), message: tServer(messageKey, params, locale),
          relatedEntity: e.relatedEntity, relatedEntityId: e.relatedEntityId, params: { titleKey, messageKey, ...params },
        });
        await tx.$executeRawUnsafe(`UPDATE "notification_subject_ledger" SET "outboxId" = $2 WHERE id = $1`, ledgerId, outboxId);
      });
    }
    if (Object.values(decisions).includes('UNKNOWN')) return 'PENDING';
    // The history records the version's delivery per channel, not this
    // worker's share of it: when two scans race, the one that claimed
    // nothing (the other already had the keys) may settle first. A channel
    // counts as claimed when its ledger key for this version exists.
    for (const ch of ['in_app', 'email'] as const) {
      if (decisions[ch] !== 'YES' || claimed[ch]) continue;
      const k = await db.$queryRawUnsafe(
        `SELECT 1 FROM "notification_subject_ledger"
          WHERE "tenantKey" = $1 AND "recipientUserId" = $2 AND "subjectType" = $3 AND "subjectId" = $4
            AND "lifecycle" = $5 AND "eventType" = $6 AND "interval" = $7 AND "channel" = $8 LIMIT 1`,
        key.tenantId ?? 'PLATFORM', key.userId, key.subjectType, key.subjectId, key.lifecycle, key.event, key.interval, ch === 'in_app' ? 'IN_APP' : 'EMAIL',
      ) as unknown[];
      claimed[ch] = k.length > 0;
    }
    // Settled only when the reminder is STILL deliverable: a change that
    // raced the claims is decided by the next scan (or suppresses now).
    const after = await spec.decide(db);
    if (!after.ok) {
      if (spec.transient.has(after.reason!)) return 'PENDING';
      return (await spec.settle({ suppressed: after.reason! })) ? 'SUPPRESSED' : 'PENDING';
    }
    return (await spec.settle({ delivered: { decisions, claimed } })) ? 'DELIVERED' : 'PENDING';
  }

  /** Record the outcome of one version (conditional: exactly once per version) and its history event. */
  private async settleNoteReminder(
    id: string, version: number, now: Date,
    outcome: { suppressed: string } | { delivered: { decisions: Record<string, string>; claimed: Record<string, boolean> } },
  ): Promise<boolean> {
    return this.legacyPrisma.$transaction(async (tx: any) => {
      const suppressed = 'suppressed' in outcome;
      const n = await tx.$executeRawUnsafe(
        `UPDATE "profile_note_reminders"
            SET "dispatchedVersion" = $2,
                "deliveredAt"      = ${suppressed ? 'NULL' : '$3'},
                "suppressedAt"     = ${suppressed ? '$3' : 'NULL'},
                "suppressedReason" = ${suppressed ? '$4' : 'NULL'}
          WHERE id = $1 AND version = $2 AND status = 'SCHEDULED'
            AND ("dispatchedVersion" IS NULL OR "dispatchedVersion" < $2)`,
        id, version, now, ...(suppressed ? [(outcome as any).suppressed] : []),
      );
      if (n !== 1) return false;
      await tx.$executeRawUnsafe(
        `INSERT INTO "profile_note_reminder_events" (id, "reminderId", action, "actorId", version, details, "createdAt")
           VALUES (gen_random_uuid()::text, $1, $2, NULL, $3, $4::jsonb, $5)`,
        id, suppressed ? 'SUPPRESSED' : 'DISPATCHED', version,
        JSON.stringify(suppressed ? { reason: (outcome as any).suppressed } : (outcome as any).delivered), now,
      );
      return true;
    });
  }

  // ── Appointment reminders (Phase 6, TW-020 / BD-35) ──────────────────────
  //
  // One optional explicit reminder per appointment, for its responsible
  // user. Delivered ONCE per reminder version (subject APPOINTMENT_REMINDER,
  // lifecycle `v<reminderVersion>`): rescheduling, a new reminder time or a
  // new responsible user raises the version, so the obsolete delivery can
  // no longer be sent; a completed or cancelled appointment is never
  // reminded. Same engine as note reminders (preferences, weekend e-mail
  // deferral of the SCHEDULED class, ledger dedup, outbox retry and
  // pre-transport re-validation). Only the date and time are included.

  static readonly APPOINTMENT_REMINDER_SCAN_LIMIT = 500;
  private static readonly APPOINTMENT_REMINDER_TRANSIENT = new Set(['APPOINTMENT_MISSING', 'APPOINTMENT_NOT_SCHEDULED', 'REMINDER_CHANGED', 'CHECK_FAILED']);

  async checkAppointmentReminders(opts: { now?: Date } = {}): Promise<{ scanned: number; delivered: number; suppressed: number; pending: number }> {
    const tid = this.narrowingTenantId();
    const now = opts.now ?? this.clock.now();
    const out = { scanned: 0, delivered: 0, suppressed: 0, pending: 0 };
    const rows: Array<{ id: string; reminderVersion: number }> = await this.legacyPrisma.$queryRawUnsafe(
      `SELECT id, "reminderVersion" FROM "appointments"
        WHERE status = 'SCHEDULED' AND "reminderAt" IS NOT NULL AND "reminderAt" <= $1
          AND ("reminderDispatchedVersion" IS NULL OR "reminderDispatchedVersion" < "reminderVersion")
          AND ($2::text IS NULL OR "tenantId" = $2::text)
        ORDER BY "reminderAt" ASC, id ASC LIMIT ${NotificationsService.APPOINTMENT_REMINDER_SCAN_LIMIT}`,
      now, tid,
    );
    for (const row of rows) {
      out.scanned += 1;
      try {
        const r = await this.deliverAppointmentReminder(row.id, row.reminderVersion, now);
        if (r === 'DELIVERED') out.delivered += 1;
        else if (r === 'SUPPRESSED') out.suppressed += 1;
        else out.pending += 1;
      } catch (err) {
        out.pending += 1;
        this.logger.warn(`appointment reminder delivery failed (${row.id}): ${(err as Error)?.message}`);
      }
    }
    if (out.delivered || out.suppressed) this.logger.log(`[appointment-reminders] delivered ${out.delivered}, suppressed ${out.suppressed}`);
    return out;
  }

  private async deliverAppointmentReminder(id: string, version: number, now: Date): Promise<'DELIVERED' | 'SUPPRESSED' | 'PENDING'> {
    const decide = async (db: any) => {
      const e = await appointmentReminderEligibility(db, id, version);
      return e.ok
        ? { ok: true, tenantId: e.appointment.tenantId, recipientId: e.appointment.responsibleUserId, relatedEntity: e.appointment.ownerType,
            relatedEntityId: e.appointment.ownerId, dueLocal: `${e.appointment.localDate} ${e.appointment.localTime}` }
        : { ok: false, reason: e.reason };
    };
    return this.deliverDueReminder({
      id, version, now, subjectType: APPOINTMENT_REMINDER_SUBJECT, event: NOTIF_EVENTS.APPOINTMENT_REMINDER_DUE,
      titleKey: 'events.appointmentReminderDue.title', messageKey: 'events.appointmentReminderDue.body', idParam: 'appointmentId',
      table: 'appointments', transient: NotificationsService.APPOINTMENT_REMINDER_TRANSIENT, decide,
      settle: (outcome) => this.settleAppointmentReminder(id, version, now, outcome),
    });
  }

  /** Record the outcome of one reminder version (exactly once) and its appointment history event. */
  private async settleAppointmentReminder(
    id: string, version: number, now: Date,
    outcome: { suppressed: string } | { delivered: { decisions: Record<string, string>; claimed: Record<string, boolean> } },
  ): Promise<boolean> {
    return this.legacyPrisma.$transaction(async (tx: any) => {
      const suppressed = 'suppressed' in outcome;
      const rows: Array<{ version: number }> = await tx.$queryRawUnsafe(
        `UPDATE "appointments"
            SET "reminderDispatchedVersion" = $2,
                "reminderDeliveredAt"      = ${suppressed ? 'NULL' : '$3'},
                "reminderSuppressedAt"     = ${suppressed ? '$3' : 'NULL'},
                "reminderSuppressedReason" = ${suppressed ? '$4' : 'NULL'}
          WHERE id = $1 AND "reminderVersion" = $2 AND status = 'SCHEDULED' AND "reminderAt" IS NOT NULL
            AND ("reminderDispatchedVersion" IS NULL OR "reminderDispatchedVersion" < $2)
        RETURNING version`,
        id, version, now, ...(suppressed ? [(outcome as any).suppressed] : []),
      );
      if (rows.length !== 1) return false;
      await tx.$executeRawUnsafe(
        `INSERT INTO "appointment_events" (id, "appointmentId", action, "actorId", version, details, "createdAt")
           VALUES (gen_random_uuid()::text, $1, $2, NULL, $3, $4::jsonb, $5)`,
        id, suppressed ? 'REMINDER_SUPPRESSED' : 'REMINDER_DISPATCHED', rows[0].version,
        JSON.stringify({ reminderVersion: version, ...(suppressed ? { reason: (outcome as any).suppressed } : (outcome as any).delivered) }), now,
      );
      return true;
    });
  }
}

/** Thrown inside a claiming transaction when the subject is no longer eligible: the claim is rolled back. */
export class ReminderIneligible extends Error {}

/**
 * Phase 1.3 (SEC-25) — notification-preference payload validation.
 * Accepts the legacy flat shape, the matrix shape `{ preferences: {...} }`
 * and both together (and the GET response echoed back). Throws 400
 * NOTIFICATION.PREFERENCE_INVALID on any key or value outside the allowlist.
 */
const PREF_MODEL_FIELDS: Record<string, (v: unknown) => boolean> = {
  complianceDaysBefore:     (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3650,
  serviceKmBefore:          (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000,
  enableEmailNotifications: (v) => typeof v === 'boolean',
  enableInAppNotifications: (v) => typeof v === 'boolean',
};
const PREF_READ_ONLY_ECHO = new Set(['id', 'userId', 'createdAt', 'updatedAt', 'meta']);
const PREF_CHANNELS = new Set(['in_app', 'email', 'sms']);

/** Phase 7A (E3): strict parser for a ROLE's notification defaults. Same
 *  allowlist as parseNotificationPreferencesPayload for the event matrix;
 *  the echo keys the admin UI sends back (`meta`, `effective`, `roleId`,
 *  `saved`) are ignored; per-user model fields do not apply to a role. */
export function parseRoleDefaultsPayload(data: any): Partial<UserNotifPrefs> {
  if (data === undefined || data === null) return {};
  const invalid = (field: string) => new BadRequestException({
    code: 'NOTIFICATION.PREFERENCE_INVALID',
    message: 'Invalid notification preference field',
    params: { field },
  });
  if (typeof data !== 'object' || Array.isArray(data)) throw invalid('(body)');
  const { meta: _m, effective: _e, roleId: _r, saved, preferences, ...flat } = data as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...flat };
  for (const [name, block] of [['saved', saved], ['preferences', preferences]] as const) {
    if (block === undefined) continue;
    if (!block || typeof block !== 'object' || Array.isArray(block)) throw invalid(name);
    Object.assign(merged, block);
  }
  const { incomingMatrix, modelFields } = parseNotificationPreferencesPayload(merged);
  const modelKeys = Object.keys(modelFields);
  if (modelKeys.length) throw invalid(modelKeys[0]);
  return incomingMatrix;
}

export function parseNotificationPreferencesPayload(data: any): {
  incomingMatrix: Partial<UserNotifPrefs>;
  modelFields: Record<string, unknown>;
} {
  const invalid = (field: string) => new BadRequestException({
    code: 'NOTIFICATION.PREFERENCE_INVALID',
    message: 'Invalid notification preference field',
    params: { field },
  });
  if (data === undefined || data === null) return { incomingMatrix: {}, modelFields: {} };
  if (typeof data !== 'object' || Array.isArray(data)) throw invalid('(body)');
  const eventKeys = new Set(NOTIF_EVENT_META.map((m) => m.key as string));
  const incomingMatrix: Partial<UserNotifPrefs> = {};
  const modelFields: Record<string, unknown> = {};
  const takeEntry = (k: string, v: any) => {
    if (!eventKeys.has(k) || !v || typeof v !== 'object' || Array.isArray(v)) throw invalid(k);
    const entry: Record<string, boolean> = {};
    for (const [ch, b] of Object.entries(v)) {
      if (!PREF_CHANNELS.has(ch) || typeof b !== 'boolean') throw invalid(`${k}.${ch}`);
      entry[ch] = b;
    }
    (incomingMatrix as any)[k] = entry;
  };
  for (const [k, v] of Object.entries(data)) {
    if (PREF_READ_ONLY_ECHO.has(k)) continue;
    if (k === 'preferences') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid(k);
      for (const [ek, ev] of Object.entries(v as object)) takeEntry(ek, ev);
      continue;
    }
    if (eventKeys.has(k)) { takeEntry(k, v); continue; }
    const check = PREF_MODEL_FIELDS[k];
    if (!check || !check(v)) throw invalid(k);
    modelFields[k] = v;
  }
  return { incomingMatrix, modelFields };
}
