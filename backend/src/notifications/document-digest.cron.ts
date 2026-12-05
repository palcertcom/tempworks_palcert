/**
 * Daily document-compliance digest cron.
 *
 * Replaces the per-row emails that used to leak out every 60s on the
 * heels of the 6h `checkDocumentExpiry` scan. Each morning this cron:
 *   1. Selects un-digested in-app notifications whose eventType
 *      identifies a document-compliance event (DOCUMENT_EXPIRING_SOON,
 *      DOCUMENT_EXPIRED, DOCUMENT_REJECTED — extend the constant below
 *      to add a new digestable event, e.g. a future
 *      DOCUMENT_MISSING).
 *   2. Groups the rows by recipient `userId`. One email per user.
 *   3. Enriches each row with the underlying document name, document
 *      type, and the linked employee/applicant name.
 *   4. Skips users who opted out of email for the underlying event
 *      via their notification matrix (preserves §4.11.2 channel
 *      toggles).
 *   5. Renders one HTML table per recipient and queues it through
 *      EmailService, then stamps `digestedAt = NOW()` on every row
 *      it included so subsequent passes skip them.
 *
 * Design notes:
 *   - Tenant isolation (Phase 3, REV-053): the digest is a live scan;
 *     each document's tenant is its owner's, and recipients are the
 *     tenant's current authorised members (tenantAudience) — see
 *     runOnce(). The notification-row description above is historical.
 *   - Dedup: by (userId, documentId, eventType). One scan may emit
 *     DOCUMENT_EXPIRING_SOON at tier 30 and later DOCUMENT_EXPIRED;
 *     both are valid table rows. Two rows with the same eventType
 *     for the same doc would only happen on a back-fill bug —
 *     `Map` keyed by `${userId}|${documentId}|${eventType}` drops
 *     the duplicates defensively.
 *   - Empty days: when a user has no un-digested rows, no email goes
 *     out. The cron does not emit an "all clear" empty summary.
 *   - Idempotent: `digestedAt IS NULL` is the gate. If a send fails
 *     halfway through a batch, the surviving rows stay un-digested
 *     and roll into the next pass.
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from './notifications.service';
import { NOTIF_EVENTS } from './notification-events';
import { tenantAudience, platformRecipientIds } from './notification-audience';
import {
  ACTIVE_DOCUMENT_WHERE, EXPIRING_SOON_DAYS, expiredWhere, expiringSoonWhere, isExpiredAt, zonedDate, zonedDayStart,
} from '../documents/document-expiry';
import { type Clock, systemClock, weekendDeferralUntil } from './delivery-policy';

/** Events the digest covers — used only to read each recipient's
 *  per-event email channel preference. The table content itself comes
 *  from a live document scan, not these event rows. */
const DIGEST_EVENT_TYPES: string[] = [
  NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON,
  NOTIF_EVENTS.DOCUMENT_EXPIRED,
  NOTIF_EVENTS.DOCUMENT_REJECTED,
];

/** Roles that receive the scheduled / "Send All" digest. Mirrors the
 *  document-notify group the upload/expiry emitters already fan out to. */
const DIGEST_NOTIFY_ROLES: string[] = ['System Admin', 'HR Manager', 'Compliance Officer'];

// Expiring-soon window: EXPIRING_SOON_DAYS from document-expiry.ts — the
// same window as the Documents & Compliance tile, so email and dashboard agree.

interface DigestRow {
  documentName: string;
  documentType: string;
  personName: string;
  personType: 'Employee' | 'Applicant' | 'Other';
  reason: string;
  expiryDate: string | null;
  tenantLabel?: string | null;
  agencyLabel?: string | null;
  /** Relative SPA paths; EmailService prefixes the frontend origin to
   *  turn the document name / person name into one-click deep links. */
  documentPath?: string | null;
  personPath?: string | null;
}

// Defaults when no admin schedule is saved. 08:00 Europe/Bratislava —
// early enough that morning teams see the digest first thing. The env
// vars seed the very first boot; once a SUPER user saves a schedule
// it lives in `system_settings` and wins.
const DEFAULT_HOUR = (() => {
  const h = Number(process.env.DOCUMENT_DIGEST_HOUR);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 8;
})();
const DEFAULT_MINUTE = (() => {
  const m = Number(process.env.DOCUMENT_DIGEST_MINUTE);
  return Number.isInteger(m) && m >= 0 && m <= 59 ? m : 0;
})();
const DEFAULT_TIMEZONE = process.env.DOCUMENT_DIGEST_TZ?.trim() || 'Europe/Bratislava';

export interface DigestSchedule {
  hour: number;
  minute: number;
  timezone: string;
}
export interface DigestRunResult {
  recipients: number;
  rows: number;
  emailsSent: number;
  skippedNoOptIn: number;
}

@Injectable()
export class DocumentDigestCron implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('DocumentDigestCron');
  private static readonly JOB_NAME = 'document-digest';
  /** system_settings key holding {hour, minute, timezone} as JSON. */
  private static readonly SETTING_KEY = 'system.documentDigestSchedule';

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.reschedule();
    } catch (err: any) {
      this.logger.warn(`[document-digest] initial schedule failed: ${err?.message ?? err}`);
    }
    this.deferredTimer = setInterval(() => {
      this.runDeferredIfDue().catch((e) => this.logger.warn(`[document-digest] deferred run failed: ${(e as Error)?.message}`));
    }, DocumentDigestCron.DEFERRED_CHECK_MS);
    this.deferredTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.deferredTimer) { clearInterval(this.deferredTimer); this.deferredTimer = null; }
  }

  /** Phase 5: the injected clock. */
  clock: Clock = systemClock;
  /** system_settings key holding the pending weekend deferral (ISO instant). */
  static readonly DEFERRED_KEY = 'notifications.documentDigestDeferredUntil';
  /** How often a pending deferral is checked (it fires at the first check at / after its instant). */
  private static readonly DEFERRED_CHECK_MS = 5 * 60_000;
  private deferredTimer: NodeJS.Timeout | null = null;

  /**
   * Phase 5 (BD-36) — the SCHEDULED digest. On a Saturday or Sunday in
   * Europe/Bratislava it is not sent: one deferral to Monday 08:00 is
   * recorded instead (system_settings, durable across restarts; a second
   * weekend tick keeps the same instant). The digest is a live scan, so the
   * deferred run sends the state current at that moment. A weekday run
   * consumes a pending deferral first (one digest per recipient: with the
   * default 08:00 schedule both coincide). "Send Me" / "Send All" are
   * explicit operator actions and are not deferred.
   */
  async scheduledRun(now: Date = this.clock.now()): Promise<DigestRunResult & { deferredUntil?: string }> {
    const until = weekendDeferralUntil(now);
    if (until) {
      await this.prisma.systemSetting.upsert({
        where: { key: DocumentDigestCron.DEFERRED_KEY },
        update: { value: until.toISOString() },
        create: { key: DocumentDigestCron.DEFERRED_KEY, value: until.toISOString(), description: 'Weekend-deferred document digest (BD-36).', category: 'notifications', isPublic: false },
      });
      return { recipients: 0, rows: 0, emailsSent: 0, skippedNoOptIn: 0, deferredUntil: until.toISOString() };
    }
    await this.prisma.systemSetting.deleteMany({ where: { key: DocumentDigestCron.DEFERRED_KEY } });
    return this.runOnce({ now });
  }

  /**
   * Run the weekend-deferred digest once it is due. The pending row is
   * removed atomically (DELETE … RETURNING), so of several instances exactly
   * one runs it. Returns null when nothing was due.
   */
  async runDeferredIfDue(now: Date = this.clock.now()): Promise<DigestRunResult | null> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ value: string }>>(
      `DELETE FROM "system_settings" WHERE "key" = $1 AND "value"::timestamptz <= $2 RETURNING "value"`,
      DocumentDigestCron.DEFERRED_KEY, now,
    );
    if (!rows.length) return null;
    return this.runOnce({ now });
  }

  /** Cron callback. Runs the full (all-recipients) digest. */
  private async tick(): Promise<void> {
    try {
      const result = await this.scheduledRun();
      this.logger.log(
        `[document-digest] users=${result.recipients} rows=${result.rows} sent=${result.emailsSent} skipped=${result.skippedNoOptIn}`,
      );
    } catch (err: any) {
      this.logger.warn(`[document-digest] tick failed: ${err?.message ?? err}`);
    }
  }

  // ── Schedule management ──────────────────────────────────────────────────

  /** Read the saved schedule, falling back to env/defaults. */
  async getSchedule(): Promise<DigestSchedule> {
    try {
      const row = await this.prisma.systemSetting.findUnique({
        where: { key: DocumentDigestCron.SETTING_KEY },
        select: { value: true },
      });
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        const hour = Number(parsed.hour);
        const minute = Number(parsed.minute);
        if (Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
            Number.isInteger(minute) && minute >= 0 && minute <= 59) {
          return { hour, minute, timezone: parsed.timezone || DEFAULT_TIMEZONE };
        }
      }
    } catch (e) {
      this.logger.warn(`[document-digest] getSchedule failed: ${(e as Error)?.message}`);
    }
    return { hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE, timezone: DEFAULT_TIMEZONE };
  }

  /** Persist a new schedule (validated) and re-register the cron job. */
  async setSchedule(input: { hour: number; minute: number; timezone?: string }, actorId?: string): Promise<DigestSchedule> {
    const hour = Number(input.hour);
    const minute = Number(input.minute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new Error('hour must be an integer 0-23');
    }
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
      throw new Error('minute must be an integer 0-59');
    }
    const timezone = (input.timezone && input.timezone.trim()) || DEFAULT_TIMEZONE;
    // Validate the timezone by attempting to format with it — throws
    // RangeError on an unknown zone, surfaced to the caller as 400.
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      throw new Error(`invalid timezone: ${timezone}`);
    }

    const value = JSON.stringify({ hour, minute, timezone });
    await this.prisma.systemSetting.upsert({
      where: { key: DocumentDigestCron.SETTING_KEY },
      update: { value, updatedById: actorId ?? null },
      create: {
        key: DocumentDigestCron.SETTING_KEY,
        value,
        description: 'Daily document digest schedule (hour/minute/timezone).',
        category: 'notifications',
        isPublic: false,
        updatedById: actorId ?? null,
      },
    });

    await this.reschedule();
    return { hour, minute, timezone };
  }

  /** (Re)register the dynamic cron job from the saved schedule. */
  private async reschedule(): Promise<void> {
    const { hour, minute, timezone } = await this.getSchedule();
    const cronExpr = `${minute} ${hour} * * *`;

    // Remove any prior registration so a re-schedule doesn't stack.
    try {
      this.scheduler.deleteCronJob(DocumentDigestCron.JOB_NAME);
    } catch {
      // no existing job — first registration
    }

    const job = CronJob.from({
      cronTime: cronExpr,
      onTick: () => { void this.tick(); },
      timeZone: timezone,
    });
    this.scheduler.addCronJob(DocumentDigestCron.JOB_NAME, job as any);
    job.start();
    this.logger.log(`[document-digest] scheduled at ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${timezone} (cron "${cronExpr}")`);
  }
  /**
   * One digest pass — a LIVE scan of the current document-compliance
   * state (not a replay of notification rows).
   *
   * Phase 3 (REV-053) — the digest follows the same rules as the
   * Documents & Compliance dashboard and the notification fan-out:
   *
   *   Expiry      the shared BD-22 rule (document-expiry.ts): a document
   *               is valid through the end of its expiry day in
   *               Europe/Bratislava (DST-safe); "expiring soon" is the
   *               same 60-day window as the dashboard tile.
   *   Lifecycle   archived and soft-deleted documents are excluded
   *               (ACTIVE_DOCUMENT_WHERE), as are documents whose owner
   *               (employee / applicant) is missing or soft-deleted, and
   *               documents of any other owner kind.
   *   Tenant      the owner's tenant, resolved like resolveSubject(): the
   *               person's own tenantId vs its agency's tenant, and the
   *               document's stamped tenantId vs the owner's tenant. Any
   *               disagreement, or no tenant at all, fails closed — the
   *               document is left out rather than sent to a guessed
   *               tenant.
   *   Recipients  per tenant, tenantAudience(): users who are CURRENT
   *               members of that tenant (ACTIVE membership or home
   *               agency; suspended / removed memberships excluded),
   *               whose role in that tenant is a document-notify role and
   *               who hold documents:read there. A global role or a home
   *               agency alone no longer qualifies a user.
   *               Platform recipients keep the existing semantics (BD-08
   *               is pending): an active PlatformAdmin with no home
   *               tenant and a document-notify role sees every tenant
   *               ("Send Me": the calling platform user, whatever the role).
   *   Preferences unchanged — the per-event email channel preference.
   *
   * @param opts.onlyUserId  Scope the run to a single recipient (the
   *   platform "Send Me" button). As before, the role is not required;
   *   tenant documents still need current membership and documents:read
   *   in that tenant.
   * @param opts.now  Evaluation instant (tests); defaults to the clock.
   */
  async runOnce(opts: { onlyUserId?: string; now?: Date } = {}): Promise<DigestRunResult> {
    const now = opts.now ?? this.clock.now();
    const empty: DigestRunResult = { recipients: 0, rows: 0, emailsSent: 0, skippedNoOptIn: 0 };

    // One global scan of every document in a compliance-alert state,
    // enriched with the owning person and that person's tenant.
    const alerts = await this.scanAndEnrich(now);
    if (!alerts.length) return empty;

    const alertTenants = Array.from(new Set(alerts.map(a => a.tenantId)));
    const { users, tenantsByUser, platformAll } = await this.loadRecipients(alertTenants, opts.onlyUserId);
    if (!users.length) return empty;

    const tenants = await this.prisma.tenant.findMany({ where: { id: { in: alertTenants } }, select: { id: true, name: true } });
    const tenantNameById = new Map(tenants.map(t => [t.id, t.name]));

    let emailsSent = 0;
    let skipped = 0;
    let totalRows = 0;
    let recipientsWithData = 0;

    for (const u of users) {
      const scopeAll = platformAll.has(u.id);
      const scope = tenantsByUser.get(u.id) ?? new Set<string>();
      const visible = scopeAll ? alerts : alerts.filter(a => scope.has(a.tenantId));
      if (!visible.length) continue;
      if (!u.email) { skipped += 1; continue; }
      if (!(await this.recipientWantsDigestEmail(u.id))) { skipped += 1; continue; }

      // Label the tenant / agency on each row when the recipient's
      // digest spans more than one tenant.
      const spans = scopeAll || new Set(visible.map(a => a.tenantId)).size > 1 || scope.size > 1;
      const tableRows: DigestRow[] = visible.map(a => ({
        documentName: a.documentName,
        documentType: a.documentType,
        personName: a.personName,
        personType: a.personType,
        reason: a.reason,
        expiryDate: a.expiryDate,
        documentPath: a.documentPath,
        personPath: a.personPath,
        tenantLabel: spans ? (tenantNameById.get(a.tenantId) ?? null) : null,
        agencyLabel: spans ? a.agencyName : null,
      }));

      const single = !spans ? visible[0].tenantId : null;
      const recipientTenantLabel = single ? (tenantNameById.get(single) ?? null) : null;
      const fullName = `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email;
      recipientsWithData += 1;
      try {
        const accepted = await this.email.sendDocumentDigestEmail(
          u.email,
          fullName,
          tableRows,
          recipientTenantLabel,
          ((u as any).preferredLanguage ?? 'en') as any,
        );
        if (accepted === false) throw new Error('the email transport did not accept the message');
        emailsSent += 1;
        totalRows += tableRows.length;
      } catch (e) {
        this.logger.warn(`[document-digest] send failed for user ${u.id}: ${(e as Error)?.message ?? e}`);
      }
    }

    return { recipients: recipientsWithData, rows: totalRows, emailsSent, skippedNoOptIn: skipped };
  }

  /**
   * Recipients for the tenants that have alerts. For each tenant the
   * existing notification audience decides who is a current, authorised
   * member (see runOnce). Platform recipients: active PlatformAdmin rows
   * with no home tenant and a document-notify role (existing semantics).
   * With onlyUserId, only that user is evaluated, without the role filter.
   */
  private async loadRecipients(alertTenants: string[], onlyUserId?: string) {
    const tenantsByUser = new Map<string, Set<string>>();
    for (const t of alertTenants) {
      // "Send Me" keeps its existing semantics (the caller, whatever their
      // role) but still needs current membership and documents:read.
      const ids = await tenantAudience(this.prisma, t, onlyUserId
        ? { userIds: [onlyUserId], requiredPermission: 'documents:read' }
        : { roles: DIGEST_NOTIFY_ROLES, requiredPermission: 'documents:read' });
      for (const id of ids) {
        if (!tenantsByUser.has(id)) tenantsByUser.set(id, new Set());
        tenantsByUser.get(id)!.add(t);
      }
    }

    // Platform recipients (BD-08 pending — existing semantics only).
    const platformAll = new Set<string>();
    const platformIds = await platformRecipientIds(this.prisma, onlyUserId ? [onlyUserId] : undefined); // @tenant-reviewed: phase12-tenant-authority
    if (platformIds.length) {
      const pu = await this.prisma.user.findMany({
        where: { id: { in: platformIds }, ...(onlyUserId ? {} : { role: { name: { in: DIGEST_NOTIFY_ROLES } } }) },
        select: { id: true, agency: { select: { tenantId: true } } },
      });
      for (const p of pu as any[]) if (!p.agency?.tenantId) platformAll.add(p.id);
    }

    const ids = Array.from(new Set([...tenantsByUser.keys(), ...platformAll]));
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
          select: { id: true, email: true, firstName: true, lastName: true, preferredLanguage: true },
          orderBy: { id: 'asc' },
        })
      : [];
    return { users, tenantsByUser, platformAll };
  }

  /** True if the user has email enabled for at least one digest event. */
  private async recipientWantsDigestEmail(userId: string): Promise<boolean> {
    for (const ev of DIGEST_EVENT_TYPES) {
      // Phase 5: an error is never permission to deliver (fail closed).
      const wants = await this.notifications.wantsChannel(userId, ev, 'email').catch(() => false);
      if (wants) return true;
    }
    return false;
  }

  /**
   * Scan every active document currently in a compliance-alert state
   * (rejected / expired / expiring within the window, by the shared
   * BD-22 rule), then keep only those whose owner exists, is not
   * deleted and has one unambiguous tenant. Returns display-ready rows.
   */
  /** REV-059: cursor batch size of the digest scan (no ceiling on the total). */
  static readonly SCAN_BATCH = 1000;

  private async scanAndEnrich(now: Date): Promise<DigestAlert[]> {
    // Phase 5 (REV-059): every document in an alert state is read, in
    // id-ordered cursor batches — the former 5,000-row ceiling silently
    // dropped the rest. Muted documents (TW-023) are left out.
    const docs: any[] = [];
    let cursor: string | null = null;
    for (;;) {
      const batch: any[] = await this.prisma.document.findMany({
        where: {
          ...ACTIVE_DOCUMENT_WHERE,
          notificationsMutedAt: null,
          entityType: { in: ['EMPLOYEE', 'APPLICANT'] as any },
          OR: [
            { status: 'REJECTED' as any },
            expiredWhere(now),
            expiringSoonWhere(now, EXPIRING_SOON_DAYS),
          ],
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true, name: true, expiryDate: true, status: true,
          entityType: true, entityId: true, tenantId: true,
          documentType: { select: { name: true } },
        },
        orderBy: { id: 'asc' },
        take: DocumentDigestCron.SCAN_BATCH,
      });
      docs.push(...batch);
      if (batch.length < DocumentDigestCron.SCAN_BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
    if (!docs.length) return [];
    // The digest table keeps its former order: expiry date, then id.
    docs.sort((a, b) => (a.expiryDate?.getTime?.() ?? Infinity) - (b.expiryDate?.getTime?.() ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const ownerSelect = { id: true, firstName: true, lastName: true, tenantId: true, deletedAt: true, agency: { select: { name: true, tenantId: true } } };
    const empIds = Array.from(new Set(docs.filter((d: any) => d.entityType === 'EMPLOYEE').map((d: any) => d.entityId)));
    const appIds = Array.from(new Set(docs.filter((d: any) => d.entityType === 'APPLICANT').map((d: any) => d.entityId)));
    // Owners are read in chunks too (bounded bind-parameter lists).
    const chunked = async (ids: string[], read: (part: string[]) => Promise<any[]>) => {
      const all: any[] = [];
      for (let i = 0; i < ids.length; i += DocumentDigestCron.SCAN_BATCH) all.push(...(await read(ids.slice(i, i + DocumentDigestCron.SCAN_BATCH))));
      return all;
    };
    const [emps, apps] = await Promise.all([
      chunked(empIds, (part) => this.prisma.employee.findMany({ where: { id: { in: part } }, select: ownerSelect })),
      chunked(appIds, (part) => this.prisma.applicant.findMany({ where: { id: { in: part } }, select: ownerSelect })),
    ]);
    const empById = new Map(emps.map((e: any) => [e.id, e]));
    const appById = new Map(apps.map((a: any) => [a.id, a]));

    const out: DigestAlert[] = [];
    for (const d of docs as any[]) {
      const isEmp = d.entityType === 'EMPLOYEE';
      const owner: any = isEmp ? empById.get(d.entityId) : appById.get(d.entityId);
      if (!owner || owner.deletedAt) continue; // missing or deleted owner
      const tenantId = DocumentDigestCron.ownerTenant(d.tenantId ?? null, owner);
      if (!tenantId) continue; // conflicting or missing tenant — fail closed
      const personType: DigestRow['personType'] = isEmp ? 'Employee' : 'Applicant';
      out.push({
        documentName: d.name || '—',
        documentType: d.documentType?.name || '—',
        personName: `${owner.firstName ?? ''} ${owner.lastName ?? ''}`.trim() || (isEmp ? 'Employee' : 'Candidate'),
        personType,
        reason: DocumentDigestCron.deriveReason(d, now),
        expiryDate: d.expiryDate ? zonedDate(new Date(d.expiryDate)) : null,
        tenantId,
        agencyName: owner.agency?.name ?? null,
        // Deep-link targets (relative SPA paths; EmailService adds the
        // frontend origin).
        documentPath: `/dashboard/documents/${d.id}`,
        personPath: isEmp ? `/dashboard/employees/${d.entityId}` : `/dashboard/applicants/${d.entityId}`,
      });
    }
    return out;
  }

  /**
   * The owning tenant of a document, by the resolveSubject() rule: the
   * person's own tenantId and its agency's tenant must agree, and the
   * document's stamped tenantId (when set) must agree with the owner's.
   * null = conflicting or absent: the caller leaves the document out.
   */
  static ownerTenant(docTenant: string | null, owner: { tenantId?: string | null; agency?: { tenantId?: string | null } | null }): string | null {
    const stamped = owner.tenantId ?? null;
    const viaAgency = owner.agency?.tenantId ?? null;
    if (stamped && viaAgency && stamped !== viaAgency) return null;
    const ownerTenant = stamped ?? viaAgency;
    if (!ownerTenant) return null;
    if (docTenant && docTenant !== ownerTenant) return null;
    return ownerTenant;
  }

  /** Human reason string from a document's live compliance state (BD-22 rule). */
  static deriveReason(d: { status?: string | null; expiryDate?: Date | string | null }, now: Date): string {
    if (d.status === 'REJECTED') return 'Rejected';
    if (d.status === 'EXPIRED' || isExpiredAt(d.expiryDate ?? null, now)) return 'Expired';
    if (d.expiryDate && new Date(d.expiryDate).getTime() < zonedDayStart(now, EXPIRING_SOON_DAYS + 1).getTime()) return 'Expiring soon';
    return 'Document notification';
  }
}

interface DigestAlert {
  documentName: string;
  documentType: string;
  personName: string;
  personType: DigestRow['personType'];
  reason: string;
  expiryDate: string | null;
  tenantId: string;
  agencyName: string | null;
  documentPath: string;
  personPath: string;
}
