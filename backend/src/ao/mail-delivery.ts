// AO-1 has separate deferral rows instead of the legacy worker's notBefore columns.
// Only a live, write-enabled generation may claim, mark or settle a message.
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailService } from '../email/email.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { eventClassOf, emailNotBefore } from '../notifications/delivery-policy';
import { NOTIF_EVENT_META } from '../notifications/notification-events';
import { AoDocumentJobs } from './mail-digest';
import { DIGEST_OUTBOX_EVENT, type DocumentDigestCron } from '../notifications/document-digest.cron';
import type { AoAdmission } from './admission';
import type { Tx } from './access';
import { inAuthorizedWrite } from './fence';
import { namedWrite } from './client';

type Row = Parameters<NotificationsService['revalidateOutboxDelivery']>[0] & {
  id: string;
  title: string;
  message: string;
  name: string | null;
  locale: Parameters<EmailService['sendNotificationEmail']>[5];
  attemptCount: number;
  claimToken: string;
};
const tick = 15_000;
const limit = 10;

export function cutoff(value?: string): Date | undefined {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return;
  const date = new Date(value);
  if (Number.isFinite(+date) && date.toISOString() === value.replace('Z', '.000Z')) return date;
}

export class AoMailDelivery {
  private jobs?: AoDocumentJobs;
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private closed = false;
  constructor(
    private readonly writer: PrismaService,
    private readonly lease: AoAdmission,
    private readonly notifications: NotificationsService,
    private readonly mail: Pick<
      EmailService,
      'configured' | 'sendNotificationEmail' | 'sendDocumentDigestEmail'
    >,
    private readonly from: Date,
    private readonly cron?: DocumentDigestCron,
  ) {
    if (cron) this.jobs = new AoDocumentJobs((work) => this.transaction(work), notifications, cron, from);
  }

  start() {
    if (this.timer || this.closed || !this.lease.releaseEpoch) return;
    this.timer = setInterval(() => {
      if (this.active || this.closed) return;
      this.active = this.pass()
        .catch(() => console.warn('TW_MAIL_PASS_PAUSED'))
        .finally(() => {
          this.active = undefined;
        });
    }, tick);
    this.timer.unref();
  }

  async stop() {
    this.closed = true;
    clearInterval(this.timer);
    await this.active;
  }

  private transaction<T>(work: (tx: Tx) => Promise<T>) {
    return this.writer.$transaction(
      async (tx) => {
        await this.lease.guard(tx, true);
        const result = await inAuthorizedWrite(() => work(tx));
        await this.lease.guard(tx, true);
        return result;
      },
      { isolationLevel: 'ReadCommitted', timeout: 10000 },
    );
  }

  private async releaseDue(tx: Tx) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM notification_email_deferrals
      WHERE "createdAt" >= ${this.from} AND "notBefore" <= now()
        AND "cancelledAt" IS NULL AND "releasedAt" IS NULL
        AND "outboxId" IS NULL AND "eventType" <> ${DIGEST_OUTBOX_EVENT}
      ORDER BY "notBefore", id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
    for (const { id } of rows) {
      const [queued] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO notification_email_outbox
          ("tenantId","userId",email,name,locale,"eventType","eventClass",title,message,
           params,"relatedEntity","relatedEntityId","documentId")
        SELECT "tenantId","userId",email,name,locale,"eventType","eventClass",title,message,
               params,"relatedEntity","relatedEntityId","documentId"
        FROM notification_email_deferrals WHERE id=${id}::uuid RETURNING id`;
      if (
        !queued ||
        (await tx.$executeRaw`UPDATE notification_email_deferrals
        SET "releasedAt"=now(),"outboxId"=${queued.id}::uuid
        WHERE id=${id}::uuid AND "releasedAt" IS NULL`) !== 1
      )
        throw Error('AO_MAIL_DEFER');
    }
  }

  private async claim(tx: Tx, now: Date) {
    // Expired claims are recoverable. After an ambiguous send, never retry
    // outside the provider's 24 h idempotency window, even after a restart.
    const [row] = await tx.$queryRaw<Row[]>`
      SELECT id,"tenantId","userId",email,name,title,message,locale,"eventType","eventClass",
             "relatedEntity","relatedEntityId",params,"documentId","attemptCount"
      FROM notification_email_outbox
      WHERE "createdAt" >= ${this.from} AND "sentAt" IS NULL
        AND ("eventType" <> ${DIGEST_OUTBOX_EVENT} OR (${!!this.cron} AND params->>'digestRunId' IS NOT NULL))
        AND ((status='PENDING' AND ("claimedAt" IS NULL OR "claimedAt" <= ${now}))
          OR (status='SENDING' AND "claimedAt" < ${new Date(+now - 600000)}))
      ORDER BY "createdAt",id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!row) return;
    row.claimToken = randomUUID();
    const updated = await namedWrite(
      'notification_email_outbox',
      () => tx.$executeRaw`
      UPDATE notification_email_outbox SET status='SENDING',"claimToken"=${row.claimToken},"claimedAt"=${now}
      WHERE id=${row.id}::uuid`,
    );
    if (updated !== 1) throw Error('AO_MAIL_LOST');
    return row;
  }

  private settle(row: Row, status: string, reason: string | null, retryAt: Date | null = null) {
    return this.transaction(async (tx) => {
      const n = await namedWrite(
        'notification_email_outbox',
        () => tx.$executeRaw`
        UPDATE notification_email_outbox SET status=${status},"lastError"=${reason},
        "sentAt"=CASE WHEN ${status}='SENT' THEN now() ELSE NULL END,
        "claimToken"=NULL,"claimedAt"=${retryAt}
        WHERE id=${row.id}::uuid AND "claimToken"=${row.claimToken} AND status='SENDING'`,
      );
      if (n !== 1) console.warn('TW_MAIL_CLAIM_LOST');
      else if (row.eventType === DIGEST_OUTBOX_EVENT && status !== 'PENDING') {
        await namedWrite(
          'settle-item',
          () => tx.$executeRaw`UPDATE notification_digest_items SET status=${status},"cancelReason"=${reason},"settledAt"=now()
        WHERE "outboxId"=${row.id} AND status='QUEUED'`,
        );
      }
    });
  }

  private async deliver(row: Row, now: Date) {
    const meta = NOTIF_EVENT_META.find((e) => e.key === row.eventType);
    const digest = row.eventType === DIGEST_OUTBOX_EVENT;
    if (!digest && (!meta || meta.digestOnly))
      return this.settle(row, meta ? 'SKIPPED_DIGEST' : 'CANCELLED', 'NOT_SINGLE_MAIL');
    if (!row.tenantId && (digest || !meta?.key.startsWith('SYSTEM_')))
      return this.settle(row, 'CANCELLED', 'MISSING_TENANT');
    const category = digest ? 'SCHEDULED' : eventClassOf(meta!.key);
    const due = emailNotBefore(category, now);
    if (due) return this.settle(row, 'PENDING', 'WEEKEND', due);
    if (row.tenantId) {
      const active = await this.transaction(
        async (tx) =>
          (
            await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM tenants WHERE id=${row.tenantId} AND status='ACTIVE'`
          ).length === 1,
      );
      if (!active) return this.settle(row, 'CANCELLED', 'INACTIVE_TENANT');
    }
    let send: () => Promise<boolean>;
    const key = 'tempworks/outbox/' + row.id;
    if (digest) {
      if (!this.cron || !row.tenantId) return this.settle(row, 'CANCELLED', 'MISSING_TENANT');
      const result = await this.cron.prepareDigestDelivery(
        { ...row, locale: row.locale ?? 'en' },
        row.claimToken,
        now,
        {
          tenantId: row.tenantId,
          cancel: (items) =>
            this.transaction(async (tx) => {
              for (const [id, reason] of items) {
                const n = await namedWrite(
                  'settle-item',
                  () => tx.$executeRaw`UPDATE notification_digest_items SET status='CANCELLED',"cancelReason"=${reason},"settledAt"=${now}
          WHERE id=${id} AND "outboxId"=${row.id} AND status='QUEUED' AND EXISTS
           (SELECT 1 FROM notification_email_outbox WHERE id=${row.id}::uuid AND "claimToken"=${row.claimToken} AND status='SENDING')`,
                );
                if (n !== 1) throw Error('CLAIM_LOST');
              }
            }),
        },
      );
      if (result.ok === false) return this.settle(row, 'CANCELLED', result.reason);
      send = () =>
        this.mail.sendDocumentDigestEmail(
          row.email,
          result.name,
          result.rows,
          result.tenantLabel,
          row.locale ?? 'en',
          key,
        );
    } else {
      const decision = await this.notifications.revalidateOutboxDelivery({ ...row, eventClass: category });
      if (decision.ok === false) {
        if (decision.reason === 'REVALIDATION_FAILED')
          return this.settle(row, 'PENDING', 'REVALIDATION_FAILED', new Date(+now + 300000));
        return this.settle(row, 'CANCELLED', decision.reason);
      }
      send = () =>
        this.mail.sendNotificationEmail(
          row.email,
          row.name ?? row.email,
          row.title,
          row.message,
          row.eventType,
          row.locale ?? 'en',
          { relatedEntity: row.relatedEntity, relatedEntityId: row.relatedEntityId, params: row.params },
          key,
        );
    }
    if (this.closed) return this.settle(row, 'PENDING', 'STOPPING');
    const marked = await this.transaction((tx) =>
      namedWrite(
        'notification_email_outbox',
        () =>
          tx.$executeRaw`UPDATE notification_email_outbox SET "attemptCount"="attemptCount"+1,
          "lastAttemptAt"=${now}
        WHERE id=${row.id}::uuid AND status='SENDING' AND "claimToken"=${row.claimToken}
          AND "attemptCount"<3 AND ("attemptCount"=0 OR "createdAt" > ${new Date(+now - 23 * 3600000)})`,
      ),
    );
    if (!marked) return this.settle(row, 'FAILED', 'REVIEW_REQUIRED');
    let accepted = false;
    try {
      accepted = (await send()) === true;
    } catch {
      /* Unknown outcome. Only retry under the same key. */
    }
    if (accepted) return this.settle(row, 'SENT', null);
    if (row.attemptCount >= 2) return this.settle(row, 'FAILED', 'PROVIDER_UNCONFIRMED');
    return this.settle(
      row,
      'PENDING',
      'PROVIDER_UNCONFIRMED',
      new Date(+now + (row.attemptCount ? 300000 : 60000)),
    );
  }

  async pass(clock = () => new Date()) {
    if (this.closed || this.lease.kind !== 'NEW' || +clock() < +this.from) return;

    if (this.jobs) {
      try {
        await this.jobs.check(clock());
      } catch {
        console.warn('TW_EXPIRY_PAUSED');
      }
    }
    if (!this.mail.configured || this.closed) return;
    await this.transaction((tx) => this.releaseDue(tx));
    if (this.jobs) {
      try {
        await this.jobs.schedule(clock());
      } catch {
        console.warn('TW_DIGEST_PAUSED');
      }
    }
    for (let i = 0; i < limit && !this.closed; i++) {
      const now = clock();
      const row = await this.transaction((tx) => this.claim(tx, now));
      if (!row) break;
      await this.deliver(row, now);
    }
  }
}
