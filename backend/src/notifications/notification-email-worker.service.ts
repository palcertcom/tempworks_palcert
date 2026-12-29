import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from './notifications.service';
import { DocumentDigestCron, DIGEST_OUTBOX_EVENT } from './document-digest.cron';
import { metaFor, type NotifEventKey } from './notification-events';
import { randomUUID } from 'node:crypto';
import {
  type Clock, type EventClass, systemClock, EVENT_CLASSES, eventClassOf, isWeekendDeferrable, weekendDeferralUntil,
} from './delivery-policy';

/**
 * Stage 6 — Notification email worker.
 *
 * Drains the `notification_email_outbox` table on a fixed interval and
 * dispatches each PENDING row through the existing EmailService. The
 * outbox is created by the release migration
 * saas_p7a_1_startup_schema_consolidation (formerly the start-up heal).
 *
 * Design choices:
 *   - Tick interval: 60s. Email is async by spec; we don't try to be
 *     real-time. A row queued mid-tick waits up to one cycle.
 *   - Batch cap per tick: 50 rows. Bounds the worst-case Resend round
 *     trips per cycle; the worker re-fires on the next tick to drain
 *     the rest.
 *   - Retry policy: up to 3 attempts; after the 3rd failure the row
 *     moves to FAILED status. Status transitions are atomic via a
 *     single UPDATE per row.
 *   - Dedup: the outbox itself is the dedup gate — every send is at
 *     least once per row, and rows are inserted only when the user has
 *     `email: true` on the matrix. Multi-tier expiry already dedups
 *     upstream so we don't get duplicate inserts there either.
 *   - Concurrency safety: each tick claims rows with a row-level
 *     UPDATE that flips them to SENDING with the current pid before
 *     loading them, so multiple worker instances (vertical scaling)
 *     don't race on the same row. SKIP LOCKED keeps the claim cheap.
 *   - Errors never propagate: a malformed row, a missing email, or
 *     a Resend outage logs warn and moves on.
 */
@Injectable()
export class NotificationEmailWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('NotificationEmailWorker');
  private interval: NodeJS.Timeout | null = null;
  private running = false;

  /** Per-tick batch ceiling — bounds Resend round-trips per cycle. */
  private static readonly BATCH_SIZE = 50;
  /** Hard ceiling on per-row attempts before we mark FAILED. */
  private static readonly MAX_ATTEMPTS = 3;
  /** Tick interval in ms. */
  private static readonly TICK_MS = 60_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private digestCache: DocumentDigestCron | null = null;
  private getDigest(): DocumentDigestCron | null {
    if (this.digestCache) return this.digestCache;
    try { this.digestCache = this.moduleRef.get(DocumentDigestCron, { strict: false }); } catch { this.digestCache = null; }
    return this.digestCache;
  }

  /** Late-bound to avoid a constructor cycle (NotificationsService is
   *  in the same module). Resolved once and cached. */
  private notificationsCache: NotificationsService | null = null;
  private getNotifications(): NotificationsService | null {
    if (this.notificationsCache) return this.notificationsCache;
    try {
      this.notificationsCache = this.moduleRef.get(NotificationsService, { strict: false });
    } catch {
      this.notificationsCache = null;
    }
    return this.notificationsCache;
  }

  onModuleInit(): void {
    // First drain right after boot so a row queued by something
    // running during start-up doesn't sit until the first tick.
    this.runOnce().catch((e) => this.logger.warn(`initial drain failed: ${(e as Error)?.message}`));
    this.interval = setInterval(() => {
      this.runOnce().catch((e) => this.logger.warn(`tick drain failed: ${(e as Error)?.message}`));
    }, NotificationEmailWorker.TICK_MS);
    this.logger.log(`Notification email worker started (every ${NotificationEmailWorker.TICK_MS / 1000}s)`);
  }

  onModuleDestroy(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      this.logger.log('Notification email worker stopped');
    }
  }

  /** Phase 5: the injected clock (tests replace it; no real timer is needed). */
  clock: Clock = systemClock;
  /** Phase 6 (R-4): back-off before a scheduled-digest message is retried. */
  static readonly DIGEST_RETRY_MS = 15 * 60_000;
  /** A SENDING row whose claim is older than this is recovered (the worker that claimed it died). */
  static readonly CLAIM_LEASE_MS = 10 * 60_000;

  /**
   * One drain pass. Public so tests + harnesses can step the worker
   * deterministically. No-op when a previous pass is still running.
   *
   * Phase 5 (TW-021) — claim, attempt and state are separate:
   *   claim    a due PENDING row (notBefore unset or reached) is claimed
   *            with a fresh claimToken + claimedAt (SKIP LOCKED); every
   *            later state change is conditional on that token, so a
   *            worker whose claim was recovered cannot overwrite the row;
   *   recover  a SENDING row whose claim is older than the lease goes back
   *            to PENDING (or FAILED once attempts are exhausted). The send
   *            may already have happened: delivery is AT LEAST ONCE — no
   *            exactly-once guarantee exists with the provider;
   *   revalidate  before the transport, every admission condition is
   *            checked again (NotificationsService.revalidateOutboxDelivery);
   *            a failed check CANCELS the row with its reason; a
   *            revalidation ERROR is retried, never treated as permission;
   *   weekend  a deferrable email (SCHEDULED / EXPIRY / INFORMATIONAL) that
   *            becomes due on a Saturday or Sunday in Europe/Bratislava is
   *            re-deferred to Monday 08:00 (not an attempt);
   *   attempt  attemptCount / lastAttemptAt count only real transport
   *            calls; SENT is recorded only when the transport ACCEPTED the
   *            message (provider 2xx or the log-only fallback).
   */
  async runOnce(opts: { now?: Date } = {}): Promise<{ sent: number; failed: number; cancelled: number; deferred: number; recovered: number }> {
    const zero = { sent: 0, failed: 0, cancelled: 0, deferred: 0, recovered: 0 };
    if (this.running) return zero;
    this.running = true;
    const out = { ...zero };
    const now = opts.now ?? this.clock.now();
    try {
      out.recovered = await this.recoverExpiredClaims(now);
      await this.reconcileDigestItems(now);
      const token = randomUUID();
      const rows = await this.prisma.$queryRawUnsafe<Array<{
        id: string; tenantId: string | null; userId: string; email: string; name: string | null;
        eventType: string; title: string; message: string; locale: string | null;
        relatedEntity: string | null; relatedEntityId: string | null; params: any;
        attemptCount: number; eventClass: string | null; documentId: string | null;
      }>>(
        `WITH claimed AS (
           SELECT id FROM "notification_email_outbox"
            WHERE "status" = 'PENDING'
              AND "attemptCount" < $2
              AND ("notBefore" IS NULL OR "notBefore" <= $3)
            ORDER BY "createdAt" ASC, id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         )
         UPDATE "notification_email_outbox" o
            SET "status" = 'SENDING', "claimedAt" = $3, "claimToken" = $4
          FROM claimed
          WHERE o.id = claimed.id
          RETURNING o.id, o."tenantId", o."userId", o.email, o.name, o."eventType",
                    o.title, o.message, o.locale,
                    o."relatedEntity", o."relatedEntityId", o.params,
                    o."attemptCount", o."eventClass", o."documentId"`,
        NotificationEmailWorker.BATCH_SIZE,
        NotificationEmailWorker.MAX_ATTEMPTS,
        now,
        token,
      );

      const notifications = this.getNotifications();
      // Conditional on our claim: false when the claim was recovered meanwhile.
      // Phase 6 (R-4): a scheduled-digest row settles its reminder items in
      // the SAME transaction (SENT only with the transport's acceptance).
      const settle = async (id: string, set: string, params: unknown[], items?: { status: 'SENT' | 'CANCELLED' | 'FAILED' | 'KEEP'; reason?: string | null }) => {
        const n = await this.prisma.$transaction(async (tx: any) => {
          const m = await tx.$executeRawUnsafe(
            `UPDATE "notification_email_outbox" SET ${set}, "claimedAt" = NULL, "claimToken" = NULL
              WHERE id = $1 AND "claimToken" = $2 AND "status" = 'SENDING'`,
            id, token, ...params,
          );
          if (m && items && items.status !== 'KEEP') {
            await tx.$executeRawUnsafe(
              `UPDATE "notification_digest_items" SET "status" = $2, "settledAt" = $3,
                      "cancelReason" = CASE WHEN $2 = 'CANCELLED' THEN $4 ELSE "cancelReason" END
                WHERE "outboxId" = $1 AND "status" = 'QUEUED'`,
              String(id), items.status, now, items.reason ?? 'CANCELLED');
          }
          return m;
        });
        if (!n) this.logger.warn(`outbox row ${id}: claim lost before settling`);
        return n > 0;
      };

      for (const row of rows ?? []) {
        try {
          // Digest-only guard (unchanged): these events are rolled into the
          // daily DocumentDigestCron and never sent per row.
          let isDigestOnly = false;
          try { isDigestOnly = !!metaFor(row.eventType as NotifEventKey).digestOnly; } catch { /* unknown → not digest-only */ }
          if (isDigestOnly) {
            await settle(row.id, `"status" = 'SKIPPED_DIGEST', "lastError" = 'event rolled into daily document digest; per-row email suppressed'`, []);
            continue;
          }
          const cls: EventClass = (EVENT_CLASSES as readonly string[]).includes(row.eventClass ?? '') ? (row.eventClass as EventClass) : eventClassOf(row.eventType);
          // BD-36 at delivery time: a deferrable email never goes out on a weekend.
          // An old or inconsistent outbox class cannot exempt a business event.
          const until = isWeekendDeferrable(eventClassOf(row.eventType)) ? weekendDeferralUntil(opts.now ?? this.clock.now()) : null;
          if (until) {
            if (await settle(row.id, `"status" = 'PENDING', "notBefore" = $3, "deferredReason" = 'WEEKEND'`, [until])) out.deferred += 1;
            continue;
          }
          // Phase 6 (R-4): a scheduled digest message — its items are revalidated one by one.
          if (row.eventType === DIGEST_OUTBOX_EVENT) {
            const digest = this.getDigest();
            if (!digest) throw new Error('digest service unavailable for revalidation');
            const prep = await digest.prepareDigestDelivery(row, token, now);
            if (prep.ok !== true) {
              const reason = (prep as { reason: string }).reason;
              if (await settle(row.id, `"status" = 'CANCELLED', "lastError" = $3`, [`not delivered: ${reason}`], { status: 'CANCELLED', reason })) out.cancelled += 1;
              continue;
            }
            const marked = await this.prisma.$executeRawUnsafe(
              `UPDATE "notification_email_outbox" SET "attemptCount" = "attemptCount" + 1, "lastAttemptAt" = $3
                WHERE id = $1 AND "claimToken" = $2 AND "status" = 'SENDING'`,
              row.id, token, now,
            );
            if (!marked) continue; // claim lost
            row.attemptCount += 1;
            const accepted = await digest.sendPreparedDigest(row.email, prep);
            if (accepted === false) throw new Error('the email transport did not accept the message');
            if (await settle(row.id, `"status" = 'SENT', "sentAt" = $3, "lastError" = NULL`, [now], { status: 'SENT' })) out.sent += 1;
            continue;
          }
          // Revalidation before delivery — an error is never permission.
          if (!notifications) throw new Error('notification service unavailable for revalidation');
          const v = await notifications.revalidateOutboxDelivery({ ...row, eventClass: cls });
          if (v.ok !== true) {
            const reason = (v as { reason: string }).reason;
            if (reason === 'REVALIDATION_FAILED') throw new Error('revalidation failed');
            if (await settle(row.id, `"status" = 'CANCELLED', "lastError" = $3`, [`not delivered: ${reason}`])) out.cancelled += 1;
            continue;
          }
          // The attempt is recorded BEFORE the transport call, under our claim.
          const marked = await this.prisma.$executeRawUnsafe(
            `UPDATE "notification_email_outbox" SET "attemptCount" = "attemptCount" + 1, "lastAttemptAt" = $3
              WHERE id = $1 AND "claimToken" = $2 AND "status" = 'SENDING'`,
            row.id, token, now,
          );
          if (!marked) continue; // claim lost
          row.attemptCount += 1;
          const accepted = await this.email.sendNotificationEmail(
            row.email,
            row.name ?? row.email,
            row.title,
            row.message,
            row.eventType,
            (row.locale ?? 'en') as any,
            {
              relatedEntity: row.relatedEntity,
              relatedEntityId: row.relatedEntityId,
              params: typeof row.params === 'string'
                ? (() => { try { return JSON.parse(row.params); } catch { return null; } })()
                : row.params,
            },
          );
          if (accepted === false) throw new Error('the email transport did not accept the message');
          if (await settle(row.id, `"status" = 'SENT', "sentAt" = $3, "lastError" = NULL`, [now])) out.sent += 1;
        } catch (e) {
          const reachedMax = row.attemptCount >= NotificationEmailWorker.MAX_ATTEMPTS;
          // Phase 6 (R-4): a scheduled-digest message is retried after a
          // back-off (it carries many reminders; a provider outage or an
          // unreadable preference is not retried in a tight loop).
          const backoff = row.eventType === DIGEST_OUTBOX_EVENT && !reachedMax ? new Date(now.getTime() + NotificationEmailWorker.DIGEST_RETRY_MS) : null;
          await settle(row.id, `"status" = $3, "lastError" = $4, "notBefore" = COALESCE($5::timestamp, "notBefore")`,
            [reachedMax ? 'FAILED' : 'PENDING', String((e as Error)?.message ?? e).slice(0, 1000), backoff],
            { status: reachedMax ? 'FAILED' : 'KEEP' });
          out.failed += 1;
        }
      }
    } catch (e) {
      // A failure of the claim query itself: log and move on; the next
      // tick will retry.
      this.logger.warn(`drain claim failed: ${(e as Error)?.message}`);
    } finally {
      this.running = false;
    }
    if (out.sent + out.failed + out.cancelled + out.deferred + out.recovered > 0) {
      this.logger.log(`drain pass: ${JSON.stringify(out)}`);
    }
    return out;
  }

  /**
   * Phase 6 (R-4) — reconciliation: a digest item still QUEUED on an outbox
   * row that is already terminal (settled by an older build, or recovered
   * to FAILED) takes that row's outcome. Idempotent.
   */
  async reconcileDigestItems(now: Date): Promise<number> {
    try {
      return await this.prisma.$executeRawUnsafe(
        `UPDATE "notification_digest_items" i
            SET "status" = CASE o."status" WHEN 'SENT' THEN 'SENT' WHEN 'FAILED' THEN 'FAILED' ELSE 'CANCELLED' END,
                "cancelReason" = CASE WHEN o."status" IN ('SENT', 'FAILED') THEN i."cancelReason" ELSE COALESCE(o."lastError", 'OUTBOX_' || o."status") END,
                "settledAt" = $1
           FROM "notification_email_outbox" o
          WHERE i."status" = 'QUEUED' AND o.id::text = i."outboxId"
            AND o."status" IN ('SENT', 'FAILED', 'CANCELLED', 'SKIPPED_DIGEST')`,
        now,
      );
    } catch (e) {
      this.logger.warn(`digest item reconciliation failed: ${(e as Error)?.message}`);
      return 0;
    }
  }

  /** Recover SENDING rows whose claim lease expired (crashed worker). */
  private async recoverExpiredClaims(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - NotificationEmailWorker.CLAIM_LEASE_MS);
    return this.prisma.$executeRawUnsafe(
      `UPDATE "notification_email_outbox"
          SET "status" = CASE WHEN "attemptCount" >= $2 THEN 'FAILED' ELSE 'PENDING' END,
              "lastError" = 'claim lease expired; recovered (the earlier attempt may have been delivered)',
              "claimedAt" = NULL, "claimToken" = NULL
        WHERE "status" = 'SENDING' AND ("claimedAt" IS NULL OR "claimedAt" < $1)`,
      cutoff, NotificationEmailWorker.MAX_ATTEMPTS,
    );
  }
}
