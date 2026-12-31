/**
 * Daily document-compliance digest.
 *
 * Phase 6 (REV-066 .. REV-070, R-4) — the SCHEDULED digest is a durable,
 * resumable run over the shared reminder rule; the manual "Send Me" /
 * "Send All" actions stay a live snapshot of the dashboard state.
 *
 * Scheduled digest (P6-DIGEST-POLICY)
 *   run       one notification_digest_runs row per Bratislava date
 *             (slotKey UNIQUE: two instances whose cron fires together
 *             create one run). scheduledFor = the evaluation instant;
 *             eligibleAt = Monday 08:00 for a Saturday / Sunday run (BD-36),
 *             else the schedule itself. The deferral is the run row — it
 *             survives restarts and is never a system_settings flag.
 *   claim     the earliest eligible PENDING run (by scheduledFor) is claimed
 *             with a token and a lease; at most one run is RUNNING (partial
 *             UNIQUE index). Every write of the run — cursor, counters,
 *             items, outbox rows — is conditional on the token, so a worker
 *             whose lease expired and was recovered cannot write anymore.
 *             An expired lease returns the run to PENDING (FAILED after
 *             MAX_RUN_ATTEMPTS); it resumes at its persisted cursor.
 *   SCAN      documents in id-ordered cursor batches (bounded memory). The
 *             reminder due is decided at scheduledFor by the shared rule
 *             (document-reminder-eligibility.ts: BD-22 calendar, BD-37
 *             closest reached interval, REJECTED / EXPIRED interval 0);
 *             ownership / lifecycle by the current data. Recipients: the
 *             owner tenant's current members with a digest role and
 *             documents:read (Phase 7A, BD-08 approved 2026-12-05: a
 *             platform principal receives a tenant's items only as such a
 *             member — no automatic cross-tenant digest). Per (recipient, event): the email preference —
 *             NO skips, an unreadable preference skips WITHOUT consuming
 *             the reminder (retried at the next run). Each logical reminder
 *             is one EMAIL key of notification_dedup_ledger plus one
 *             notification_digest_items row, written in the batch's
 *             transaction: it is never repeated by a second run, a retry or
 *             another instance.
 *   delegate  when another eligible run is still PENDING (the Saturday run
 *             executed on Monday, followed by Sunday's and Monday's), the
 *             earlier run completes after its scan and leaves its items to
 *             the last one: one e-mail per recipient on Monday, and the
 *             intervals reached on Saturday / Sunday are kept.
 *   FLUSH     per recipient (keyset), PENDING items are packed into outbox
 *             messages of at most MAX_ITEMS_PER_EMAIL rows (eventType
 *             DOCUMENT_DIGEST, class SCHEDULED) and become QUEUED.
 *   deliver   NotificationEmailWorker → prepareDigestDelivery(): the
 *             recipient, its tenant authority, the per-event preference
 *             and every document are revalidated; items that no longer
 *             qualify are CANCELLED with their reason; an unreadable
 *             preference / a lookup error is retried. Items become SENT
 *             only in the transaction that records the transport's
 *             acceptance; FAILED with the message.
 *
 * Delivery is AT LEAST ONCE: a worker that dies after the provider accepted
 * a message and before it recorded SENT is recovered and the message may be
 * sent again. No exactly-once guarantee exists with the provider.
 *
 * Manual digest (Send Me / Send All)
 *   A live snapshot (the dashboard's 60-day window), not a reminder: it
 *   consumes no ledger key. Each row is included only when the recipient
 *   wants e-mail for THAT row's event (REV-066). Bounded: documents are read
 *   in batches and every recipient's rows are sent in segments of
 *   MAX_ITEMS_PER_EMAIL. "Send All" is platform SUPER only, holds a durable
 *   lock while it runs and is audited (controller).
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from './notifications.service';
import { NOTIF_EVENTS } from './notification-events';
import { tenantAudience } from './notification-audience';
import {
  ACTIVE_DOCUMENT_WHERE, EXPIRING_SOON_DAYS, expiredWhere, expiringSoonWhere, isExpiredAt, zonedDate, zonedDayStart,
} from '../documents/document-expiry';
import { type Clock, systemClock, weekendDeferralUntil, bratislavaDate, emailNotBefore, MAX_REMINDER_DAY } from './delivery-policy';
import {
  documentOwnerTenant, documentReminderSubject, dueDocumentReminder, reasonLabel, reminderStillCurrent,
} from './document-reminder-eligibility';

/** Events the digest covers. */
const DIGEST_EVENT_TYPES: string[] = [
  NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON,
  NOTIF_EVENTS.DOCUMENT_EXPIRED,
  NOTIF_EVENTS.DOCUMENT_REJECTED,
];

/** Roles that receive the scheduled / "Send All" digest. Mirrors the
 *  document-notify group the upload/expiry emitters already fan out to. */
export const DIGEST_NOTIFY_ROLES: string[] = ['System Admin', 'HR Manager', 'Compliance Officer'];

/** The outbox eventType of a scheduled digest message. */
export const DIGEST_OUTBOX_EVENT = 'DOCUMENT_DIGEST';

/** R-4: rows per digest e-mail (DOCUMENT_DIGEST_MAX_ITEMS, bounded 50..500; default 200). */
export const MAX_ITEMS_PER_EMAIL = (() => {
  const n = Number(process.env.DOCUMENT_DIGEST_MAX_ITEMS);
  return Number.isInteger(n) && n >= 50 && n <= 500 ? n : 200;
})();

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
export interface DigestRun {
  id: string; slotKey: string; scheduledFor: Date; eligibleAt: Date; status: string; phase: string;
  scanCursor: string | null; flushCursor: string | null; claimToken: string | null; attemptCount: number; counters: Record<string, number>;
}
export type RunCounters = { scanned: number; eligible: number; queued: number; deferred: number; skippedPreference: number; unknownPreference: number; messages: number };

/** Thrown when a run's claim was lost (recovered by another worker): the step is abandoned. */
export class DigestClaimLost extends Error {}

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
    // Due runs (a weekend deferral reaching Monday 08:00, a run whose
    // worker died) are picked up by this periodic check on any instance.
    this.dueTimer = setInterval(() => {
      this.executeDueRuns().catch((e) => this.logger.warn(`[document-digest] due-run check failed: ${(e as Error)?.message}`));
    }, DocumentDigestCron.DUE_CHECK_MS);
    this.dueTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.dueTimer) { clearInterval(this.dueTimer); this.dueTimer = null; }
  }

  /** The injected clock (tests replace it). */
  clock: Clock = systemClock;
  private static readonly DUE_CHECK_MS = 5 * 60_000;
  private dueTimer: NodeJS.Timeout | null = null;

  /** Lease of a claimed run; renewed at every batch. */
  static readonly RUN_LEASE_MS = 10 * 60_000;
  /** Claims of one run before it is FAILED (each expired lease counts). */
  static readonly MAX_RUN_ATTEMPTS = 5;
  /** Documents per SCAN batch / recipients per FLUSH batch. */
  static SCAN_BATCH = 500;
  static FLUSH_BATCH = 100;

  // ── Scheduled digest: durable runs ───────────────────────────────────────

  /**
   * The cron callback: record today's run (idempotent) and execute every
   * run that is due. On a Saturday / Sunday the run is recorded with
   * eligibleAt = Monday 08:00 and nothing is sent now.
   */
  async scheduledRun(now: Date = this.clock.now()): Promise<{ runId: string | null; deferredUntil?: string; executed: number }> {
    const run = await this.ensureRun(now);
    const executed = await this.executeDueRuns(now);
    const deferred = run && run.eligibleAt.getTime() > now.getTime() ? run.eligibleAt.toISOString() : undefined;
    return { runId: run?.id ?? null, ...(deferred ? { deferredUntil: deferred } : {}), executed };
  }

  /** Insert the run of `now`'s Bratislava date (ON CONFLICT DO NOTHING) and return it. */
  async ensureRun(now: Date): Promise<DigestRun | null> {
    const slotKey = `SCHEDULED:${bratislavaDate(now)}`;
    const eligibleAt = weekendDeferralUntil(now) ?? now;
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO "notification_digest_runs" ("id","slotKey","scheduledFor","eligibleAt","status","phase")
         VALUES ($1, $2, $3, $4, 'PENDING', 'SCAN') ON CONFLICT ("slotKey") DO NOTHING`,
      randomUUID(), slotKey, now, eligibleAt,
    );
    const rows = await this.prisma.$queryRawUnsafe<DigestRun[]>(`SELECT * FROM "notification_digest_runs" WHERE "slotKey" = $1`, slotKey);
    return rows[0] ?? null;
  }

  /**
   * Phase 7A (C3) — compatibility with the Phase 5 weekend deferral. Phase 5
   * stored a pending weekend digest as the system_settings key
   * `notifications.documentDigestDeferredUntil` (an ISO instant, Monday
   * 08:00 Europe/Bratislava) and ran the digest once that instant passed. A
   * key left in a database at cut-over is ADOPTED here, once, as a durable
   * run evaluated at that instant: the key is removed and the run inserted
   * in ONE transaction (DELETE … RETURNING: of several instances exactly one
   * adopts it; a failure leaves the key in place). The dedup ledger keeps a
   * reminder from being sent twice by this run and the Monday scheduled run.
   * The run takes the slot of the instant's Bratislava date
   * (`SCHEDULED:YYYY-MM-DD`, the only slot form the
   * notification_digest_runs_state_chk constraint admits) with
   * scheduledFor = eligibleAt = the instant; ON CONFLICT DO NOTHING: when
   * that day's regular run already exists it covers the deferred digest
   * (the scan evaluates current document state), and the regular cron of
   * that day reuses the adopted run. A value that is not a valid instant is
   * left untouched and reported — it is never guessed. Called from the
   * periodic due-run check, not at start-up (no start-up writes).
   */
  static readonly LEGACY_DEFERRED_KEY = 'notifications.documentDigestDeferredUntil';
  async adoptLegacyDeferral(): Promise<{ adopted: string | null; slotKey?: string; invalid?: string }> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT "value" FROM "system_settings" WHERE "key" = $1`, DocumentDigestCron.LEGACY_DEFERRED_KEY);
    if (!rows.length) return { adopted: null };
    const until = new Date(String(rows[0].value ?? '').trim());
    if (Number.isNaN(until.getTime())) {
      this.logger.warn(`[document-digest] legacy deferral key has an invalid value; left in place for an operator`);
      return { adopted: null, invalid: 'INVALID_INSTANT' };
    }
    const adopted = await this.prisma.$transaction(async (tx: any) => {
      const del = await tx.$queryRawUnsafe(
        `DELETE FROM "system_settings" WHERE "key" = $1 RETURNING "value"`, DocumentDigestCron.LEGACY_DEFERRED_KEY) as Array<{ value: string }>;
      if (!del.length) return null; // another instance adopted it
      await tx.$executeRawUnsafe(
        `INSERT INTO "notification_digest_runs" ("id","slotKey","scheduledFor","eligibleAt","status","phase")
           VALUES ($1, $2, $3, $3, 'PENDING', 'SCAN') ON CONFLICT ("slotKey") DO NOTHING`,
        randomUUID(), `SCHEDULED:${bratislavaDate(until)}`, until,
      );
      return until.toISOString();
    });
    if (adopted) this.logger.log(`[document-digest] adopted the Phase 5 weekend deferral (${adopted}) as a durable run`);
    return adopted ? { adopted, slotKey: `SCHEDULED:${bratislavaDate(until)}` } : { adopted };
  }

  /** Recover expired leases, then claim and process due runs until none is left. */
  async executeDueRuns(now: Date = this.clock.now(), opts: { maxRuns?: number } = {}): Promise<number> {
    try { await this.adoptLegacyDeferral(); } catch (e) { this.logger.warn(`[document-digest] legacy deferral adoption failed: ${(e as Error)?.message}`); }
    await this.recoverExpiredRuns(now);
    let n = 0;
    for (;;) {
      if (opts.maxRuns != null && n >= opts.maxRuns) break;
      const run = await this.claimNextRun(now);
      if (!run) break;
      n += 1;
      try {
        await this.processRun(run, now);
      } catch (e) {
        if (e instanceof DigestClaimLost) { this.logger.warn(`[document-digest] run ${run.id}: claim lost`); break; }
        await this.releaseRun(run, String((e as Error)?.message ?? e));
        this.logger.warn(`[document-digest] run ${run.id} failed: ${(e as Error)?.message}`);
        break;
      }
    }
    return n;
  }

  /** A RUNNING run whose lease expired goes back to PENDING (FAILED after MAX_RUN_ATTEMPTS). */
  async recoverExpiredRuns(now: Date): Promise<number> {
    return this.prisma.$executeRawUnsafe(
      `UPDATE "notification_digest_runs"
          SET "status" = CASE WHEN "attemptCount" >= $2 THEN 'FAILED' ELSE 'PENDING' END,
              "claimToken" = NULL, "claimedAt" = NULL, "leaseUntil" = NULL,
              "lastError" = 'lease expired; recovered (resumes at its persisted cursor)'
        WHERE "status" = 'RUNNING' AND "leaseUntil" < $1`,
      now, DocumentDigestCron.MAX_RUN_ATTEMPTS,
    );
  }

  /**
   * Claim the earliest eligible PENDING run. null when none is due or
   * another run is RUNNING (the partial UNIQUE index refuses a second one).
   */
  async claimNextRun(now: Date): Promise<DigestRun | null> {
    const token = randomUUID();
    try {
      const rows = await this.prisma.$queryRawUnsafe<DigestRun[]>(
        `WITH next AS (
           SELECT id FROM "notification_digest_runs"
            WHERE "status" = 'PENDING' AND "eligibleAt" <= $1
            ORDER BY "scheduledFor" ASC, id ASC LIMIT 1
            FOR UPDATE SKIP LOCKED)
         UPDATE "notification_digest_runs" r
            SET "status" = 'RUNNING', "claimToken" = $2, "claimedAt" = $1, "leaseUntil" = $3,
                "attemptCount" = r."attemptCount" + 1, "startedAt" = COALESCE(r."startedAt", $1)
           FROM next WHERE r.id = next.id
         RETURNING r.*`,
        now, token, new Date(now.getTime() + DocumentDigestCron.RUN_LEASE_MS),
      );
      return rows[0] ?? null;
    } catch (e: any) {
      if (String(e?.code ?? e?.meta?.code ?? '').includes('23505') || /one_running|unique/i.test(String(e?.message))) return null;
      throw e;
    }
  }

  /** Give a run back after an error in this worker (retried at the next check). */
  private async releaseRun(run: DigestRun, error: string): Promise<void> {
    await this.prisma.$executeRawUnsafe(
      `UPDATE "notification_digest_runs"
          SET "status" = CASE WHEN "attemptCount" >= $3 THEN 'FAILED' ELSE 'PENDING' END,
              "claimToken" = NULL, "claimedAt" = NULL, "leaseUntil" = NULL, "lastError" = $4
        WHERE id = $1 AND "claimToken" = $2 AND "status" = 'RUNNING'`,
      run.id, run.claimToken, DocumentDigestCron.MAX_RUN_ATTEMPTS, error.slice(0, 1000),
    );
  }

  /** Lock the claimed run inside `tx`; throws DigestClaimLost when the token is no longer ours. */
  private async lockRun(tx: any, run: DigestRun): Promise<void> {
    const r = await tx.$queryRawUnsafe(
      `SELECT id FROM "notification_digest_runs" WHERE id = $1 AND "claimToken" = $2 AND "status" = 'RUNNING' FOR UPDATE`,
      run.id, run.claimToken,
    ) as unknown[];
    if (!r.length) throw new DigestClaimLost(run.id);
  }

  /**
   * Process a claimed run: SCAN batches, then (unless delegated) FLUSH
   * batches, then complete. `maxSteps` stops after that many batches
   * (tests interleave workers); the run stays RUNNING under its lease.
   */
  async processRun(run: DigestRun, now: Date, opts: { maxSteps?: number } = {}): Promise<'DONE' | 'PAUSED'> {
    let steps = 0;
    const counters: RunCounters = { scanned: 0, eligible: 0, queued: 0, deferred: 0, skippedPreference: 0, unknownPreference: 0, messages: 0, ...(run.counters as any) };
    run.counters = counters as any; // the same object: a later step continues from the persisted totals
    const globalDays = await this.notifications.readGlobalReminderDays();
    while (run.phase === 'SCAN') {
      if (opts.maxSteps != null && steps >= opts.maxSteps) return 'PAUSED';
      steps += 1;
      const done = await this.scanBatch(run, now, counters, globalDays);
      if (done) {
        const later = await this.prisma.$queryRawUnsafe<unknown[]>(
          `SELECT 1 FROM "notification_digest_runs" WHERE "status" = 'PENDING' AND "eligibleAt" <= $1 AND id <> $2 LIMIT 1`, now, run.id);
        if (later.length) {
          // Delegated: a later eligible run flushes these items with its own.
          await this.completeRun(run, now, counters, 'DELEGATED');
          return 'DONE';
        }
        await this.setPhase(run, 'FLUSH', now);
      }
    }
    while (run.phase === 'FLUSH') {
      if (opts.maxSteps != null && steps >= opts.maxSteps) return 'PAUSED';
      steps += 1;
      const done = await this.flushBatch(run, now, counters);
      if (done) { await this.completeRun(run, now, counters, null); return 'DONE'; }
    }
    return 'DONE';
  }

  private async setPhase(run: DigestRun, phase: 'FLUSH', now: Date): Promise<void> {
    const n = await this.prisma.$executeRawUnsafe(
      `UPDATE "notification_digest_runs" SET "phase" = $3, "leaseUntil" = $4 WHERE id = $1 AND "claimToken" = $2 AND "status" = 'RUNNING'`,
      run.id, run.claimToken, phase, new Date(now.getTime() + DocumentDigestCron.RUN_LEASE_MS));
    if (!n) throw new DigestClaimLost(run.id);
    run.phase = phase;
  }

  private async completeRun(run: DigestRun, now: Date, counters: RunCounters, note: string | null): Promise<void> {
    const n = await this.prisma.$executeRawUnsafe(
      `UPDATE "notification_digest_runs"
          SET "status" = 'COMPLETED', "phase" = 'DONE', "completedAt" = $3, "counters" = $4::jsonb,
              "claimToken" = NULL, "claimedAt" = NULL, "leaseUntil" = NULL, "lastError" = $5
        WHERE id = $1 AND "claimToken" = $2 AND "status" = 'RUNNING'`,
      run.id, run.claimToken, now, JSON.stringify(counters), note);
    if (!n) throw new DigestClaimLost(run.id);
    run.status = 'COMPLETED'; run.phase = 'DONE';
  }

  /** One SCAN batch. true = the scan is complete. */
  private async scanBatch(run: DigestRun, now: Date, counters: RunCounters, globalDays: number[] | null): Promise<boolean> {
    const at = new Date(run.scheduledFor);
    const docs: any[] = await this.prisma.document.findMany({
      where: {
        ...ACTIVE_DOCUMENT_WHERE,
        notificationsMutedAt: null,
        entityType: { in: ['EMPLOYEE', 'APPLICANT'] as any },
        OR: [{ status: 'REJECTED' as any }, { status: 'EXPIRED' as any }, { expiryDate: { not: null, lt: zonedDayStart(at, MAX_REMINDER_DAY + 1) } }],
        ...(run.scanCursor ? { id: { gt: run.scanCursor } } : {}),
      },
      select: {
        id: true, status: true, expiryDate: true, tenantId: true, entityType: true, entityId: true,
        deletedAt: true, archivedAt: true, notificationsMutedAt: true,
        documentType: { select: { expiryReminderDays: true } },
      },
      orderBy: { id: 'asc' },
      take: DocumentDigestCron.SCAN_BATCH,
    });
    const owners = await this.notifications.reminderOwners(this.prisma, docs);
    const audienceCache = new Map<string, string[]>();
    const prefCache = new Map<string, 'YES' | 'NO' | 'UNKNOWN'>();
    type Cand = { tenantId: string; userId: string; documentId: string; event: string; interval: number; lifecycle: string };
    const cands: Cand[] = [];
    for (const d of docs) {
      counters.scanned += 1;
      const subject = documentReminderSubject(d, owners.get(`${d.entityType}:${d.entityId}`));
      if (!subject.ok) continue;
      const due = dueDocumentReminder(d, at, globalDays, { includeRejected: true });
      if (!due) continue;
      counters.eligible += 1;
      let aud = audienceCache.get(subject.tenantId);
      if (!aud) {
        aud = await tenantAudience(this.prisma, subject.tenantId, { roles: DIGEST_NOTIFY_ROLES, requiredPermission: 'documents:read' });
        audienceCache.set(subject.tenantId, aud);
      }
      for (const userId of new Set(aud)) {
        const pk = `${userId}|${due.event}`;
        let pref = prefCache.get(pk);
        if (!pref) { pref = await this.notifications.channelDecision(userId, due.event, 'email'); prefCache.set(pk, pref); }
        if (pref === 'NO') { counters.skippedPreference += 1; continue; }
        if (pref === 'UNKNOWN') { counters.unknownPreference += 1; continue; } // not consumed: retried next run
        cands.push({ tenantId: subject.tenantId, userId, documentId: d.id, event: due.event, interval: due.interval, lifecycle: due.lifecycle });
      }
    }
    const done = docs.length < DocumentDigestCron.SCAN_BATCH;
    const cursor = docs.length ? docs[docs.length - 1].id : run.scanCursor;
    await this.prisma.$transaction(async (tx: any) => {
      await this.lockRun(tx, run);
      // One set-based statement per batch: claim the EMAIL ledger keys that
      // are new and not superseded (a more urgent interval of the same
      // lifecycle / event already recorded for the recipient — no
      // retrospective reminder), and create their delivery items.
      if (cands.length) {
        const ins = await tx.$queryRawUnsafe(
          `WITH c AS (
             SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[])
               AS t(tenant, recipient, doc, lifecycle, event, ivl)),
           fresh AS (
             SELECT c.* FROM c
              WHERE NOT EXISTS (
                SELECT 1 FROM "notification_dedup_ledger" l
                 WHERE l."channel" = 'EMAIL' AND l."tenantKey" = c.tenant AND l."recipientUserId" = c.recipient
                   AND l."documentId" = c.doc AND l."expiryLifecycle" = c.lifecycle AND l."eventType" = c.event
                   AND l."intervalDays" < c.ivl)),
           led AS (
             INSERT INTO "notification_dedup_ledger"
                 ("id","tenantKey","recipientUserId","documentId","expiryLifecycle","eventType","intervalDays","channel")
               SELECT gen_random_uuid()::text, tenant, recipient, doc, lifecycle, event, ivl, 'EMAIL' FROM fresh
               ON CONFLICT ("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", "channel") DO NOTHING
               RETURNING "id", "tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays")
           INSERT INTO "notification_digest_items"
               ("id","ledgerId","runId","tenantId","recipientUserId","documentId","eventType","intervalDays","expiryLifecycle","status")
             SELECT gen_random_uuid()::text, led."id", $7, led."tenantKey", led."recipientUserId", led."documentId",
                    led."eventType", led."intervalDays", led."expiryLifecycle", 'PENDING' FROM led
           RETURNING 1 AS x`,
          cands.map((c) => c.tenantId), cands.map((c) => c.userId), cands.map((c) => c.documentId),
          cands.map((c) => c.lifecycle), cands.map((c) => c.event), cands.map((c) => c.interval), run.id,
        ) as unknown[];
        counters.queued += ins.length;
      }
      await tx.$executeRawUnsafe(
        `UPDATE "notification_digest_runs" SET "scanCursor" = $2, "counters" = $3::jsonb, "leaseUntil" = $4 WHERE id = $1`,
        run.id, cursor, JSON.stringify(counters), new Date(now.getTime() + DocumentDigestCron.RUN_LEASE_MS),
      );
    }, { timeout: 120_000 });
    run.scanCursor = cursor;
    return done;
  }

  /**
   * One FLUSH batch: up to FLUSH_BATCH recipients with PENDING items. Each
   * recipient's items are packed MAX_ITEMS_PER_EMAIL at a time — never more
   * than one segment in memory; each segment is its own transaction, so a
   * crash resumes with the items still PENDING. true = nothing left.
   */
  private async flushBatch(run: DigestRun, now: Date, counters: RunCounters): Promise<boolean> {
    const recipients = await this.prisma.$queryRawUnsafe<Array<{ recipientUserId: string }>>(
      `SELECT DISTINCT "recipientUserId" FROM "notification_digest_items"
        WHERE "status" = 'PENDING' AND ($1::text IS NULL OR "recipientUserId" > $1::text)
        ORDER BY "recipientUserId" ASC LIMIT ${DocumentDigestCron.FLUSH_BATCH}`,
      run.flushCursor,
    );
    if (!recipients.length) return true;
    for (const { recipientUserId } of recipients) {
      const u = await this.prisma.user.findUnique({ where: { id: recipientUserId }, select: { email: true, firstName: true, lastName: true, preferredLanguage: true, status: true, deletedAt: true } });
      const tenants = await this.prisma.$queryRawUnsafe<Array<{ tenantId: string }>>(
        `SELECT DISTINCT "tenantId" FROM "notification_digest_items" WHERE "recipientUserId" = $1 AND "status" = 'PENDING' LIMIT 2`, recipientUserId);
      const single = tenants.length === 1 ? tenants[0].tenantId : null;
      // notBefore is always set (the flush instant, or Monday 08:00 on a
      // weekend): a message is due from the moment the run queued it.
      const deferral = emailNotBefore('SCHEDULED', now);
      const notBefore = deferral ?? now;
      for (let segment = 1; ; segment += 1) {
        const done = await this.prisma.$transaction(async (tx: any) => {
          await this.lockRun(tx, run);
          if (!u || u.deletedAt || u.status !== 'ACTIVE' || !u.email) {
            await tx.$executeRawUnsafe(
              `UPDATE "notification_digest_items" SET "status" = 'CANCELLED', "cancelReason" = 'RECIPIENT_INACTIVE', "settledAt" = $2
                WHERE "recipientUserId" = $1 AND "status" = 'PENDING'`, recipientUserId, now);
            return true;
          }
          const ids = (await tx.$queryRawUnsafe(
            `SELECT id FROM "notification_digest_items" WHERE "recipientUserId" = $1 AND "status" = 'PENDING'
              ORDER BY "createdAt" ASC, id ASC LIMIT ${MAX_ITEMS_PER_EMAIL} FOR UPDATE SKIP LOCKED`, recipientUserId) as Array<{ id: string }>).map((r) => r.id);
          if (!ids.length) return true;
          const ob = await tx.$queryRawUnsafe(
            `INSERT INTO "notification_email_outbox"
                ("tenantId","userId","email","name","eventType","title","message","locale","params","status","eventClass","notBefore","deferredReason")
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'PENDING','SCHEDULED',$10,$11) RETURNING id::text AS id`,
            single, recipientUserId, u.email, `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email, DIGEST_OUTBOX_EVENT,
            'Document compliance digest', `${ids.length} document reminder(s)`, (u as any).preferredLanguage ?? 'en',
            JSON.stringify({ digestRunId: run.id, segment }), notBefore, deferral ? 'WEEKEND' : null,
          ) as Array<{ id: string }>;
          await tx.$executeRawUnsafe(
            `UPDATE "notification_digest_items" SET "status" = 'QUEUED', "outboxId" = $2 WHERE id = ANY($1::text[]) AND "status" = 'PENDING'`,
            ids, ob[0].id);
          counters.messages += 1;
          await tx.$executeRawUnsafe(
            `UPDATE "notification_digest_runs" SET "counters" = $2::jsonb, "leaseUntil" = $3 WHERE id = $1`,
            run.id, JSON.stringify(counters), new Date(now.getTime() + DocumentDigestCron.RUN_LEASE_MS));
          return ids.length < MAX_ITEMS_PER_EMAIL;
        }, { timeout: 60_000 });
        if (done) break;
      }
      const n = await this.prisma.$executeRawUnsafe(
        `UPDATE "notification_digest_runs" SET "flushCursor" = $3, "leaseUntil" = $4 WHERE id = $1 AND "claimToken" = $2 AND "status" = 'RUNNING'`,
        run.id, run.claimToken, recipientUserId, new Date(now.getTime() + DocumentDigestCron.RUN_LEASE_MS));
      if (!n) throw new DigestClaimLost(run.id);
      run.flushCursor = recipientUserId;
    }
    return recipients.length < DocumentDigestCron.FLUSH_BATCH;
  }

  /**
   * Observable state of a run (REV-069): the persisted counters (scanned,
   * eligible, queued, preference skips, messages) and its reminders by
   * delivery state — delivered (SENT), cancelled, failed, remaining
   * (PENDING / QUEUED).
   */
  async runReport(runId: string): Promise<Record<string, unknown> | null> {
    const r = await this.prisma.$queryRawUnsafe<any[]>(`SELECT id, "slotKey", "scheduledFor", "eligibleAt", status, phase, "attemptCount", counters, "lastError", "startedAt", "completedAt" FROM "notification_digest_runs" WHERE id = $1`, runId);
    if (!r[0]) return null;
    const by = await this.prisma.$queryRawUnsafe<Array<{ status: string; n: number }>>(
      `SELECT status, count(*)::int AS n FROM "notification_digest_items" WHERE "runId" = $1 GROUP BY status`, runId);
    const c = Object.fromEntries(by.map((x) => [x.status, x.n]));
    return {
      ...r[0],
      delivered: c.SENT ?? 0, cancelled: c.CANCELLED ?? 0, failed: c.FAILED ?? 0,
      remaining: (c.PENDING ?? 0) + (c.QUEUED ?? 0),
      deferred: r[0].status === 'PENDING' && new Date(r[0].eligibleAt).getTime() > new Date(r[0].scheduledFor).getTime(),
    };
  }

  /** The most recent runs with their report (platform operators). */
  async recentRuns(limit = 14): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM "notification_digest_runs" ORDER BY "scheduledFor" DESC LIMIT $1`, Math.max(1, Math.min(60, limit)));
    const out: Array<Record<string, unknown>> = [];
    for (const r of rows) { const rep = await this.runReport(r.id); if (rep) out.push(rep); }
    return out;
  }

  // Phase 7A (BD-08, approved 2026-12-05): the former "platform digest
  // recipients" (an active PlatformAdmin without a home tenant received every
  // tenant's document digest automatically) are removed. A document digest
  // carries company data: it reaches only current members of the document's
  // tenant who hold a digest role and documents:read THERE. A specific,
  // explicit delegation model does not exist; none is assumed.

  // ── Scheduled digest: delivery (called by NotificationEmailWorker) ──────

  /**
   * Revalidate a claimed DOCUMENT_DIGEST outbox row immediately before the
   * transport. Items that no longer qualify are CANCELLED with their reason
   * (conditional on the worker's claim of the row). Throws on a transient
   * condition (unreadable preference, lookup error): the row is retried.
   */
  async prepareDigestDelivery(row: { id: string; userId: string; email: string; locale: string | null }, claimToken: string, now: Date,
    scoped?: { tenantId: string; cancel: (items: Map<string, string>) => Promise<void> }):
    Promise<{ ok: true; rows: DigestRow[]; tenantLabel: string | null; name: string; locale: string } | { ok: false; reason: string }> {
    const db = this.prisma;
    const u = await db.user.findUnique({ where: { id: row.userId }, select: { status: true, deletedAt: true, email: true, firstName: true, lastName: true } });
    const items = await db.$queryRawUnsafe<Array<{ id: string; tenantId: string; recipientUserId: string; documentId: string; eventType: string; intervalDays: number; expiryLifecycle: string }>>(
      `SELECT id, "tenantId", "recipientUserId", "documentId", "eventType", "intervalDays", "expiryLifecycle" FROM "notification_digest_items"
        WHERE "outboxId" = $1 AND "status" = 'QUEUED' ORDER BY id`, row.id);
    if (scoped && items.some(i => i.tenantId !== scoped.tenantId || i.recipientUserId !== row.userId)) {
      return { ok: false, reason: 'DIGEST_SCOPE_MISMATCH' };
    }
    if (!u || u.deletedAt || u.status !== 'ACTIVE' || !u.email || u.email.toLowerCase() !== String(row.email ?? '').toLowerCase()) {
      return { ok: false, reason: 'RECIPIENT_INACTIVE' };
    }
    const cancel = new Map<string, string>();
    // Authority per tenant (BD-08): current member with a digest role and documents:read there.
    const authorized = new Map<string, boolean>();
    for (const t of new Set(items.map((i) => i.tenantId))) {
      authorized.set(t, (await tenantAudience(db, t, { userIds: [row.userId], roles: DIGEST_NOTIFY_ROLES, requiredPermission: 'documents:read' })).includes(row.userId));
    }
    const prefs = new Map<string, 'YES' | 'NO' | 'UNKNOWN'>();
    for (const ev of new Set(items.map((i) => i.eventType))) {
      const p = await this.notifications.channelDecision(row.userId, ev, 'email');
      if (p === 'UNKNOWN') throw new Error('preference unreadable; retried');
      prefs.set(ev, p);
    }
    const docs: any[] = items.length ? await db.document.findMany({
      where: { id: { in: [...new Set(items.map((i) => i.documentId))] } },
      select: {
        id: true, name: true, status: true, expiryDate: true, tenantId: true, entityType: true, entityId: true,
        deletedAt: true, archivedAt: true, notificationsMutedAt: true, documentType: { select: { name: true, expiryReminderDays: true } },
      },
    }) : [];
    const docById = new Map(docs.map((d) => [d.id, d]));
    // Phase 7A (REV-076): the reminder configuration as it is NOW.
    const globalDays = items.length ? await this.notifications.readGlobalReminderDays() : null;
    const owners = await this.notifications.reminderOwners(db, docs);
    const keep: typeof items = [];
    for (const it of items) {
      if (!authorized.get(it.tenantId)) { cancel.set(it.id, 'RECIPIENT_REVOKED'); continue; }
      if (prefs.get(it.eventType) !== 'YES') { cancel.set(it.id, 'PREFERENCE_OFF'); continue; }
      const d = docById.get(it.documentId);
      const s = d ? documentReminderSubject(d, owners.get(`${d.entityType}:${d.entityId}`)) : { ok: false as const, reason: 'DOCUMENT_DELETED' as const };
      if (!s.ok) { cancel.set(it.id, (s as { reason: string }).reason); continue; }
      if (s.tenantId !== it.tenantId) { cancel.set(it.id, 'TENANT_CHANGED'); continue; }
      const cur = reminderStillCurrent(d, it, now, { globalDays });
      if (!cur.ok) { cancel.set(it.id, (cur as { reason: string }).reason); continue; }
      keep.push(it);
    }
    if (cancel.size && scoped) await scoped.cancel(cancel);
    else if (cancel.size) {
      await db.$transaction(async (tx: any) => {
        for (const [id, reason] of cancel) {
          await tx.$executeRawUnsafe(
            `UPDATE "notification_digest_items" i SET "status" = 'CANCELLED', "cancelReason" = $3, "settledAt" = $4
              WHERE i.id = $1 AND i."status" = 'QUEUED'
                AND EXISTS (SELECT 1 FROM "notification_email_outbox" o WHERE o.id::text = $2 AND o."claimToken" = $5 AND o."status" = 'SENDING')`,
            id, row.id, reason, now, claimToken);
        }
      });
    }
    if (!keep.length) return { ok: false, reason: 'NO_ELIGIBLE_ITEMS' };
    // One table row per (document, event): the most urgent interval (a weekend run may carry two).
    const best = new Map<string, (typeof keep)[number]>();
    for (const it of keep) {
      const k = `${it.documentId}|${it.eventType}`;
      const b = best.get(k);
      if (!b || it.intervalDays < b.intervalDays) best.set(k, it);
    }
    const tenantIds = [...new Set(keep.map((i) => i.tenantId))];
    const tenants = await db.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } });
    const tenantName = new Map(tenants.map((t: any) => [t.id, t.name]));
    const spans = tenantIds.length > 1;
    const rows = [...best.values()]
      .map((it) => {
        const d = docById.get(it.documentId);
        const owner = owners.get(`${d.entityType}:${d.entityId}`);
        const isEmp = d.entityType === 'EMPLOYEE';
        return {
          sortKey: d.expiryDate ? new Date(d.expiryDate).getTime() : Infinity, id: d.id,
          row: {
            documentName: d.name || '—', documentType: d.documentType?.name || '—',
            personName: `${owner?.firstName ?? ''} ${owner?.lastName ?? ''}`.trim() || (isEmp ? 'Employee' : 'Candidate'),
            personType: (isEmp ? 'Employee' : 'Applicant') as DigestRow['personType'],
            reason: reasonLabel(it.eventType), expiryDate: d.expiryDate ? zonedDate(new Date(d.expiryDate)) : null,
            documentPath: `/dashboard/documents/${d.id}`,
            personPath: isEmp ? `/dashboard/employees/${d.entityId}` : `/dashboard/applicants/${d.entityId}`,
            tenantLabel: spans ? (tenantName.get(it.tenantId) ?? null) : null,
            agencyLabel: spans ? (owner?.agency?.name ?? null) : null,
          } as DigestRow,
        };
      })
      .sort((a, b) => a.sortKey - b.sortKey || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((x) => x.row);
    return {
      ok: true, rows,
      tenantLabel: spans ? null : (tenantName.get(tenantIds[0]) ?? null),
      name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email,
      locale: row.locale ?? 'en',
    };
  }

  /** Send the prepared digest (the worker records the outcome). */
  async sendPreparedDigest(to: string, p: { rows: DigestRow[]; tenantLabel: string | null; name: string; locale: string }): Promise<boolean> {
    return this.email.sendDocumentDigestEmail(to, p.name, p.rows, p.tenantLabel, p.locale as any);
  }

  /** Cron callback. */
  private async tick(): Promise<void> {
    try {
      const r = await this.scheduledRun();
      this.logger.log(`[document-digest] run=${r.runId} executed=${r.executed}${r.deferredUntil ? ` deferredUntil=${r.deferredUntil}` : ''}`);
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
  // ── Manual digest: live snapshot (Send Me / Send All) ────────────────────

  /** system_settings key of the "Send All" lock ({holder, until}). */
  static readonly SEND_ALL_LOCK_KEY = 'notifications.digestSendAllLock';
  static readonly SEND_ALL_LOCK_MS = 30 * 60_000;

  /**
   * "Send All" under a durable lock: a second request while one is running
   * (on any instance) is refused (null). The lock expires after
   * SEND_ALL_LOCK_MS so a crashed instance cannot block it forever.
   */
  async runSendAllLocked(now: Date = this.clock.now()): Promise<DigestRunResult | null> {
    const holder = randomUUID();
    const until = new Date(now.getTime() + DocumentDigestCron.SEND_ALL_LOCK_MS);
    const value = JSON.stringify({ holder, until: until.toISOString() });
    const got = await this.prisma.$queryRawUnsafe<unknown[]>(
      `INSERT INTO "system_settings" ("id","key","value","description","category","isPublic","updatedAt")
         VALUES (gen_random_uuid()::text, $1, $2, 'Document digest Send All in progress (lock).', 'notifications', false, $3)
       ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"
         WHERE ("system_settings"."value"::jsonb->>'until')::timestamptz <= $3
       RETURNING "key"`,
      DocumentDigestCron.SEND_ALL_LOCK_KEY, value, now,
    );
    if (!got.length) return null;
    try {
      return await this.runOnce({ now });
    } finally {
      await this.prisma.$executeRawUnsafe(
        `DELETE FROM "system_settings" WHERE "key" = $1 AND ("value"::jsonb->>'holder') = $2`,
        DocumentDigestCron.SEND_ALL_LOCK_KEY, holder,
      );
    }
  }

  /**
   * One manual digest pass — a LIVE snapshot of the current
   * document-compliance state, by the dashboard's rules:
   *
   *   Expiry      the shared BD-22 rule; "expiring soon" is the dashboard's
   *               60-day window.
   *   Lifecycle   archived / soft-deleted / muted documents and documents
   *               whose owner is missing, deleted or of another kind are
   *               left out (document-reminder-eligibility.ts).
   *   Tenant      the owner's tenant (fail closed on a conflict).
   *   Recipients  per tenant, current members with a digest role and
   *               documents:read (BD-08 approved: no platform blanket
   *               recipient). "Send Me": the caller only,
   *               whatever the role, still with documents:read per tenant.
   *   Preferences per ROW (REV-066): a row is included only when the
   *               recipient wants e-mail for that row's event; an
   *               unreadable preference excludes (fail closed).
   *   Bounded     documents are read in batches; each recipient's rows are
   *               sent in segments of MAX_ITEMS_PER_EMAIL (sorted by expiry
   *               date within a segment).
   *
   * A snapshot is not a reminder: it consumes no ledger key and does not
   * affect the scheduled digest.
   */
  async runOnce(opts: { onlyUserId?: string; now?: Date } = {}): Promise<DigestRunResult> {
    const now = opts.now ?? this.clock.now();
    const audienceCache = new Map<string, string[]>();
    type U = { id: string; email: string | null; name: string; locale: string; wanted: Set<string>; multi: boolean };
    const userCache = new Map<string, U | null>();
    const tenantName = new Map<string, string | null>();
    const buffers = new Map<string, Array<{ tenantId: string; agencyName: string | null; alert: Omit<DigestRow, 'tenantLabel' | 'agencyLabel'>; sortKey: number; id: string }>>();
    const stats = { recipients: new Set<string>(), rows: 0, emailsSent: 0, skipped: new Set<string>() };

    const loadUser = async (id: string): Promise<U | null> => {
      if (userCache.has(id)) return userCache.get(id)!;
      const u = await this.prisma.user.findFirst({
        where: { id, status: 'ACTIVE', deletedAt: null },
        select: { id: true, email: true, firstName: true, lastName: true, preferredLanguage: true, agency: { select: { tenantId: true } } },
      });
      let out: U | null = null;
      if (u) {
        const wanted = new Set<string>();
        for (const ev of DIGEST_EVENT_TYPES) if ((await this.notifications.channelDecision(u.id, ev, 'email')) === 'YES') wanted.add(ev);
        const ms = await this.prisma.tenantMembership.findMany({ where: { userId: u.id, status: 'ACTIVE' }, select: { tenantId: true } });
        const tenants = new Set<string>([...(u.agency?.tenantId ? [u.agency.tenantId] : []), ...ms.map((m: any) => m.tenantId)]);
        out = {
          id: u.id, email: u.email, name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email,
          locale: (u as any).preferredLanguage ?? 'en', wanted, multi: tenants.size > 1,
        };
      }
      userCache.set(id, out);
      return out;
    };
    const labelOf = async (tenantId: string) => {
      if (!tenantName.has(tenantId)) {
        const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
        tenantName.set(tenantId, t?.name ?? null);
      }
      return tenantName.get(tenantId) ?? null;
    };
    const flush = async (userId: string) => {
      const buf = buffers.get(userId);
      if (!buf?.length) return;
      buffers.set(userId, []);
      const u = userCache.get(userId)!;
      buf.sort((a, b) => a.sortKey - b.sortKey || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const rows: DigestRow[] = [];
      for (const b of buf) rows.push({ ...b.alert, tenantLabel: u.multi ? await labelOf(b.tenantId) : null, agencyLabel: u.multi ? b.agencyName : null });
      const recipientTenantLabel = u.multi ? null : await labelOf(buf[0].tenantId);
      try {
        const accepted = await this.email.sendDocumentDigestEmail(u.email!, u.name, rows, recipientTenantLabel, u.locale as any);
        if (accepted === false) throw new Error('the email transport did not accept the message');
        stats.emailsSent += 1;
        stats.rows += rows.length;
        stats.recipients.add(userId);
      } catch (e) {
        this.logger.warn(`[document-digest] send failed for user ${userId}: ${(e as Error)?.message ?? e}`);
      }
    };

    let cursor: string | null = null;
    for (;;) {
      const docs: any[] = await this.prisma.document.findMany({
        where: {
          ...ACTIVE_DOCUMENT_WHERE,
          notificationsMutedAt: null,
          entityType: { in: ['EMPLOYEE', 'APPLICANT'] as any },
          OR: [{ status: 'REJECTED' as any }, expiredWhere(now), expiringSoonWhere(now, EXPIRING_SOON_DAYS)],
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true, name: true, expiryDate: true, status: true, entityType: true, entityId: true, tenantId: true,
          deletedAt: true, archivedAt: true, notificationsMutedAt: true, documentType: { select: { name: true } },
        },
        orderBy: { id: 'asc' },
        take: DocumentDigestCron.SCAN_BATCH,
      });
      if (!docs.length) break;
      cursor = docs[docs.length - 1].id;
      const owners = await this.notifications.reminderOwners(this.prisma, docs);
      for (const d of docs) {
        const owner = owners.get(`${d.entityType}:${d.entityId}`);
        const subject = documentReminderSubject(d, owner);
        if (!subject.ok) continue;
        const event = d.status === 'REJECTED' ? NOTIF_EVENTS.DOCUMENT_REJECTED
          : (d.status === 'EXPIRED' || isExpiredAt(d.expiryDate ?? null, now)) ? NOTIF_EVENTS.DOCUMENT_EXPIRED
          : NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON;
        let aud = audienceCache.get(subject.tenantId);
        if (!aud) {
          aud = await tenantAudience(this.prisma, subject.tenantId, opts.onlyUserId
            ? { userIds: [opts.onlyUserId], requiredPermission: 'documents:read' }
            : { roles: DIGEST_NOTIFY_ROLES, requiredPermission: 'documents:read' });
          audienceCache.set(subject.tenantId, aud);
        }
        const isEmp = d.entityType === 'EMPLOYEE';
        const alert = {
          documentName: d.name || '—', documentType: d.documentType?.name || '—',
          personName: `${owner?.firstName ?? ''} ${owner?.lastName ?? ''}`.trim() || (isEmp ? 'Employee' : 'Candidate'),
          personType: (isEmp ? 'Employee' : 'Applicant') as DigestRow['personType'],
          reason: DocumentDigestCron.deriveReason(d, now),
          expiryDate: d.expiryDate ? zonedDate(new Date(d.expiryDate)) : null,
          documentPath: `/dashboard/documents/${d.id}`,
          personPath: isEmp ? `/dashboard/employees/${d.entityId}` : `/dashboard/applicants/${d.entityId}`,
        };
        for (const userId of new Set(aud)) {
          const u = await loadUser(userId);
          if (!u) continue;
          if (!u.email || !u.wanted.has(event)) { stats.skipped.add(userId); continue; }
          let buf = buffers.get(userId);
          if (!buf) { buf = []; buffers.set(userId, buf); }
          buf.push({ tenantId: subject.tenantId, agencyName: owner?.agency?.name ?? null, alert, sortKey: d.expiryDate ? new Date(d.expiryDate).getTime() : Infinity, id: d.id });
          if (buf.length >= MAX_ITEMS_PER_EMAIL) await flush(userId);
        }
      }
      if (docs.length < DocumentDigestCron.SCAN_BATCH) break;
    }
    for (const userId of [...buffers.keys()].sort()) await flush(userId);
    // A recipient counts as skipped only when none of its rows was wanted.
    const skippedNoOptIn = [...stats.skipped].filter((id) => !stats.recipients.has(id)).length;
    return { recipients: stats.recipients.size, rows: stats.rows, emailsSent: stats.emailsSent, skippedNoOptIn };
  }

  /** The owning tenant of a document (kept for callers; see documentOwnerTenant). */
  static ownerTenant(docTenant: string | null, owner: { tenantId?: string | null; agency?: { tenantId?: string | null } | null }): string | null {
    return documentOwnerTenant(docTenant, owner);
  }

  /** Human reason string from a document's live compliance state (BD-22 rule). */
  static deriveReason(d: { status?: string | null; expiryDate?: Date | string | null }, now: Date): string {
    if (d.status === 'REJECTED') return 'Rejected';
    if (d.status === 'EXPIRED' || isExpiredAt(d.expiryDate ?? null, now)) return 'Expired';
    if (d.expiryDate && new Date(d.expiryDate).getTime() < zonedDayStart(now, EXPIRING_SOON_DAYS + 1).getTime()) return 'Expiring soon';
    return 'Document notification';
  }
}

