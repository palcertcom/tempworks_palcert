import { randomUUID } from 'node:crypto';
import { zonedDate, zonedDayStart, zoneOffsetMs } from '../documents/document-expiry';
import { bratislavaDate, weekendDeferralUntil, MAX_REMINDER_DAY } from '../notifications/delivery-policy';
import {
  DIGEST_NOTIFY_ROLES,
  DIGEST_OUTBOX_EVENT,
  MAX_ITEMS_PER_EMAIL,
  type DigestSchedule,
  type DocumentDigestCron,
  type DigestRun,
} from '../notifications/document-digest.cron';
import { tenantAudience } from '../notifications/notification-audience';
import { documentReminderSubject, dueDocumentReminder } from '../notifications/document-reminder-eligibility';
import type { NotificationsService } from '../notifications/notifications.service';
import type { Tx } from './access';
import { namedWrite } from './client';

type Transaction = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
const batch = 25;

// Local time follows the saved schedule. Use the actual scheduled instant
// for the unique Bratislava date, even when a poll is late or clocks change.
export function slot(now: Date, { hour, minute, timezone }: DigestSchedule) {
  const day = zonedDate(now, timezone);
  const wall = Date.parse(day + 'T00:00:00Z') + (hour * 60 + minute) * 60000;
  const at = new Date(wall - zoneOffsetMs(now, timezone));
  const corrected = new Date(wall - zoneOffsetMs(at, timezone));
  const start = +corrected === +at ? at : new Date(Math.max(+corrected, +at));
  return start <= now ? start : null;
}

export class AoDocumentJobs {
  private cursor: string | null = null;
  private nextCheck = 0;
  constructor(
    private run: Transaction,
    private notifications: NotificationsService,
    private cron: DocumentDigestCron,
    private from: Date,
  ) {}

  async check(now: Date) {
    if (+now < this.nextCheck) return;
    this.cursor = await this.run((tx) => this.scan(tx, now, this.cursor));
    if (!this.cursor) this.nextCheck = +now + 6 * 3600000;
  }

  async schedule(now: Date) {
    const at = slot(now, await this.cron.getSchedule());
    if (at && at >= this.from) {
      const key = 'SCHEDULED:' + bratislavaDate(at);
      await this.run((tx) =>
        namedWrite(
          'new-run',
          () => tx.$executeRaw`INSERT INTO notification_digest_runs
    (id,"slotKey","scheduledFor","eligibleAt") VALUES (${randomUUID()},${key},${at},${weekendDeferralUntil(at) ?? at})
    ON CONFLICT ("slotKey") DO NOTHING`,
        ),
      );
    }
    if (weekendDeferralUntil(now)) return;
    // The row lock only lasts one page. A crash rolls back progress together
    // with the ledger and items. No in-memory ownership or transport in a tx.
    for (let page = 0; page < 8; page++) {
      const more = await this.run(async (tx) => {
        const [job] = await tx.$queryRaw<DigestRun[]>`SELECT * FROM notification_digest_runs
      WHERE status='PENDING' AND "scheduledFor">=${this.from} AND "eligibleAt"<=${now}
      ORDER BY "scheduledFor" LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!job) return false;
        if (job.phase === 'SCAN') {
          const cursor = await this.scan(tx, now, job.scanCursor, job.id);
          await namedWrite(
            'next-run',
            () => tx.$executeRaw`UPDATE notification_digest_runs SET
       "startedAt"=COALESCE("startedAt",${now}),"scanCursor"=${cursor},phase=${cursor ? 'SCAN' : 'FLUSH'} WHERE id=${job.id}`,
          );
        } else if (!(await this.queue(tx, job.id))) {
          await namedWrite(
            'next-run',
            () =>
              tx.$executeRaw`UPDATE notification_digest_runs SET phase='DONE',status='COMPLETED',"completedAt"=${now} WHERE id=${job.id}`,
          );
        }
        return true;
      });
      if (!more) break;
    }
  }

  private async scan(tx: Tx, now: Date, cursor: string | null, runId?: string): Promise<string | null> {
    const global = await this.notifications.readGlobalReminderDays();
    // Lock the concrete owner chain before checking scope. A renewal, a
    // reassignment or a mute cannot race the in-app insert for this page.
    const page = await tx.$queryRaw<{ id: string; employee: string | null; applicant: string | null }[]>`
    SELECT id, CASE WHEN "entityType"='EMPLOYEE' THEN "entityId" END AS employee,
      CASE WHEN "entityType"='APPLICANT' THEN "entityId" END AS applicant
    FROM documents WHERE "deletedAt" IS NULL AND "archivedAt" IS NULL AND "notificationsMutedAt" IS NULL
      AND "entityType" IN ('EMPLOYEE','APPLICANT') AND (${cursor}::text IS NULL OR id>${cursor})
      AND (status IN ('REJECTED','EXPIRED') OR "expiryDate"<${zonedDayStart(now, MAX_REMINDER_DAY + 1)})
    ORDER BY id LIMIT ${batch} FOR SHARE`;
    if (!page.length) return null;
    const employees = page.flatMap((x) => (x.employee ? [x.employee] : []));
    const applicants = page.flatMap((x) => (x.applicant ? [x.applicant] : []));
    const chains: { agencyId: string | null }[] = [];
    if (employees.length)
      chains.push(
        ...(await tx.$queryRaw<
          { agencyId: string | null }[]
        >`SELECT "agencyId" FROM employees WHERE id=ANY(${employees}::text[]) ORDER BY id FOR SHARE`),
      );
    if (applicants.length)
      chains.push(
        ...(await tx.$queryRaw<
          { agencyId: string | null }[]
        >`SELECT "agencyId" FROM applicants WHERE id=ANY(${applicants}::text[]) ORDER BY id FOR SHARE`),
      );
    const agencies = chains.flatMap((x) => (x.agencyId ? [x.agencyId] : []));
    if (agencies.length)
      await tx.$queryRaw`SELECT id FROM agencies WHERE id=ANY(${agencies}::text[]) ORDER BY id FOR SHARE`;
    const docs = await tx.document.findMany({
      where: { id: { in: page.map((x) => x.id) } },
      select: {
        id: true,
        docId: true,
        name: true,
        uploadedById: true,
        status: true,
        expiryDate: true,
        tenantId: true,
        entityType: true,
        entityId: true,
        deletedAt: true,
        archivedAt: true,
        notificationsMutedAt: true,
        documentType: { select: { name: true, expiryReminderDays: true } },
      },
      orderBy: { id: 'asc' },
      take: batch,
    });
    if (docs.length !== page.length) throw Error('SCAN_CHANGED');
    const owners = await this.notifications.reminderOwners(tx, docs);
    const cache = new Map<string, string[]>(),
      prefs = new Map<string, boolean>();
    const channel = runId ? 'EMAIL' : 'IN_APP';
    for (const d of docs) {
      const subject = documentReminderSubject(d, owners.get(d.entityType + ':' + d.entityId));
      const due = dueDocumentReminder(d, now, global, { includeRejected: !!runId });
      if (!subject.ok || !due) continue;
      const { tenantId: t } = subject,
        { event, interval, lifecycle, daysLeft } = due;
      if (!cache.has(t)) {
        const [active] = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM tenants WHERE id=${t} AND status='ACTIVE' FOR SHARE`;
        if (!active) continue;
        cache.set(
          t,
          await tenantAudience(tx, t, { roles: DIGEST_NOTIFY_ROLES, requiredPermission: 'documents:read' }),
        );
      }
      const ids = new Set(cache.get(t));
      if (!runId && !ids.has(d.uploadedById))
        for (const u of await tenantAudience(tx, t, {
          userIds: [d.uploadedById],
          requiredPermission: 'documents:read',
        }))
          ids.add(u);
      for (const u of ids) {
        const key = JSON.stringify([u, event]);
        if (!prefs.has(key)) {
          const p = await this.notifications.channelDecision(u, event, runId ? 'email' : 'in_app');
          if (p === 'UNKNOWN') console.warn('TW_REMINDER_PREFERENCE_UNAVAILABLE');
          prefs.set(key, p === 'YES');
        }
        if (!prefs.get(key)) continue;
        const ledger = randomUUID();
        const fresh = await namedWrite(
          'reminder-key',
          () => tx.$executeRaw`INSERT INTO notification_dedup_ledger
    (id,"tenantKey","recipientUserId","documentId","expiryLifecycle","eventType","intervalDays",channel)
    SELECT ${ledger},${t},${u},${d.id},${lifecycle},${event},${interval}::int,${channel}
    WHERE NOT EXISTS (SELECT 1 FROM notification_dedup_ledger WHERE "tenantKey"=${t} AND "recipientUserId"=${u}
    AND "documentId"=${d.id} AND "expiryLifecycle"=${lifecycle} AND "eventType"=${event} AND "intervalDays"<=${interval} AND channel=${channel})
    ON CONFLICT DO NOTHING`,
        );
        if (!fresh) continue;
        if (runId) {
          await namedWrite(
            'new-item',
            () => tx.$executeRaw`INSERT INTO notification_digest_items
      (id,"ledgerId","runId","tenantId","recipientUserId","documentId","eventType","intervalDays","expiryLifecycle")
      VALUES(${randomUUID()},${ledger},${runId},${t},${u},${d.id},${event},${interval},${lifecycle})`,
          );
        } else {
          const expired = event === 'DOCUMENT_EXPIRED',
            label = expired ? 'events.documentExpired' : 'events.documentExpiringSoon';
          const data = JSON.stringify({
            documentName: d.name,
            docId: d.docId,
            documentId: d.id,
            documentType: d.documentType.name,
            expiryDate: d.expiryDate,
            entityType: d.entityType,
            entityId: d.entityId,
            ...(expired ? {} : { tierDays: interval, daysUntilExpiry: daysLeft }),
          });
          await namedWrite(
            'announce',
            () => tx.$executeRaw`INSERT INTO notifications
      (id,"tenantId","userId",title,message,"titleKey","messageKey",params,type,"eventType","relatedEntity","relatedEntityId")
      VALUES(${randomUUID()},${t},${u},${expired ? 'Document Expired' : 'Document Expiring Soon'},${d.name + (expired ? ' has expired.' : ' expires in ' + daysLeft + ' day(s).')},
       ${label + '.title'},${label + '.body'},${data}::jsonb,'DOCUMENT_EXPIRY',${event},${d.entityType},${d.entityId})`,
          );
        }
      }
    }
    return docs.length === batch ? docs[docs.length - 1].id : null;
  }

  private async queue(tx: Tx, runId: string) {
    const [group] = await tx.$queryRaw<
      { tenantId: string; recipientUserId: string }[]
    >`SELECT "tenantId","recipientUserId"
   FROM notification_digest_items WHERE "runId"=${runId} AND status='PENDING' ORDER BY id LIMIT 1`;
    if (!group) return false;
    const { tenantId: t, recipientUserId: u } = group;
    const user = await tx.user.findFirst({
      where: { id: u, status: 'ACTIVE', deletedAt: null },
      select: { email: true, preferredLanguage: true },
    });
    if (!user?.email) {
      await namedWrite(
        'settle-item',
        () => tx.$executeRaw`UPDATE notification_digest_items SET status='CANCELLED',"cancelReason"='RECIPIENT_INACTIVE',"settledAt"=now()
    WHERE "runId"=${runId} AND "recipientUserId"=${u} AND status='PENDING'`,
      );
      return true;
    }
    const id = randomUUID();
    await tx.$executeRaw`INSERT INTO notification_email_outbox(id,"tenantId","userId",email,locale,"eventType","eventClass",title,message,params)
   VALUES(${id}::uuid,${t},${u},${user.email},${user.preferredLanguage},${DIGEST_OUTBOX_EVENT},'SCHEDULED','Document compliance digest','Document reminders',${JSON.stringify({ digestRunId: runId })}::jsonb)`;
    const n = await namedWrite(
      'settle-item',
      () => tx.$executeRaw`UPDATE notification_digest_items SET status='QUEUED',"outboxId"=${id}
   WHERE id IN (SELECT id FROM notification_digest_items WHERE "runId"=${runId} AND "tenantId"=${t}
   AND "recipientUserId"=${u} AND status='PENDING' ORDER BY id LIMIT ${MAX_ITEMS_PER_EMAIL})`,
    );
    if (!n) throw Error('EMPTY_DIGEST');
    return true;
  }
}
