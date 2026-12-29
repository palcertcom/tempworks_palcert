import { notificationWindow } from './notification-window';
import { checkDocumentRole } from './options';
import { preference } from './options';
import { nextWindow } from './scheduling';
import { parent } from './references';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, NotificationType } from '@prisma/client';
import { actor, Actor, AoAccess, owner } from './access';
import { eventClassOf, emailNotBefore } from '../notifications/delivery-policy';
import { NOTIF_EVENT_META, NOTIF_EVENTS } from '../notifications/notification-events';
import { resolveEffectivePermissions } from '../auth/tenant-authority';

const contractRead = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance'];
const contractWrite = ['System Admin', 'HR Manager', 'Recruiter'];
@Injectable()
export class AoSideTables {
  constructor(private readonly access: AoAccess) {}
  private requireNew() {
    if (this.access.lease.kind !== 'NEW') throw new ForbiddenException();
  }
  async contracts(u: Actor, employee: string) {
    return this.access.run(
      u,
      false,
      'employees:read',
      async (tx) => {
        await owner(tx, 'EMPLOYEE', employee, u.tenantId);
        const links =
          this.access.lease.kind === 'NEW' &&
          (await resolveEffectivePermissions(tx, u)).has('documents:read');
        const fields = links
          ? Prisma.sql`,d.id AS "terminationDocumentId",
        CASE WHEN l.id IS NOT NULL AND d.id IS NULL THEN 'UNAVAILABLE' END AS "terminationDocumentLinkStatus"`
          : Prisma.empty;
        const joins = links
          ? Prisma.sql`LEFT JOIN employment_contract_termination_links l ON l."contractId"=c.id
        AND l."tenantId"=${u.tenantId} AND l."unlinkedAt" IS NULL
      LEFT JOIN documents d ON d.id=l."documentId" AND d."entityId"=c."employeeId" AND d."entityType"='EMPLOYEE'
        AND d."tenantId"=${u.tenantId} AND d."deletedAt" IS NULL AND d.id IS DISTINCT FROM c."documentId" AND NOT EXISTS (SELECT 1 FROM document_type_permissions p WHERE p."roleId"=${u.roleId} AND p."documentTypeId"=d."documentTypeId" AND NOT p."canView")`
          : Prisma.empty;
        return tx.$queryRaw(Prisma.sql`SELECT c.id,c."employeeId",c."startDate",c."endDate",c.status,c."contractType"
       ${fields} FROM employment_contracts c ${joins} WHERE c."employeeId"=${employee}
        AND (c."tenantId" IS NULL OR c."tenantId"=${u.tenantId}) AND c."deletedAt" IS NULL ORDER BY c."startDate",c.id`);
      },
      contractRead,
    );
  }
  // Internal end-of-contract step. Never assign the withdrawn document column.
  async link(u: Actor, employee: string, contract: string, document: string) {
    this.requireNew();
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await actor(tx, u, 'documents:read', contractWrite);
        await owner(tx, 'EMPLOYEE', employee, u.tenantId);
        const [c] = await tx.$queryRaw<
          any[]
        >`SELECT "documentId" FROM employment_contracts WHERE id=${contract}::uuid
       AND "employeeId"=${employee} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL FOR UPDATE`;
        if (!c) throw new NotFoundException();
        if (c.documentId === document) throw new ConflictException();
        const manual = await tx.$queryRaw<
          any[]
        >`SELECT 1 FROM ao_contract_files WHERE document=${document} OR (contract=${contract}::uuid AND kind='TERMINATION') FOR SHARE`;
        if (manual.length) throw new ConflictException();
        const [d] = await tx.$queryRaw<
          any[]
        >`SELECT id,"documentTypeId" FROM documents WHERE id=${document} AND "tenantId"=${u.tenantId}
       AND "entityType"='EMPLOYEE' AND "entityId"=${employee} AND "deletedAt" IS NULL FOR SHARE`;
        if (!d) throw new NotFoundException();
        await checkDocumentRole(tx, u, d.documentTypeId, true);
        await parent(tx, u, 'employment_contract_termination_links.tenantId', u.tenantId);
        await parent(tx, u, 'employment_contract_termination_links.linkedById', u.id);
        await parent(tx, u, 'employment_contract_termination_links.contractId', contract);
        await parent(tx, u, 'employment_contract_termination_links.documentId', document);
        const n = await tx.$executeRaw`INSERT INTO employment_contract_termination_links
        ("contractId","documentId","linkedById","linkedAt","tenantId","documentTypeNameSnapshot","documentCreatedAtSnapshot")
        SELECT ${contract}::uuid,d.id,${u.id},now(),${u.tenantId},t.name,d."createdAt" FROM documents d
        JOIN document_types t ON t.id=d."documentTypeId" WHERE d.id=${document} ON CONFLICT DO NOTHING`;
        if (n !== 1) throw new ConflictException();
      },
      contractWrite,
    );
  }
  async vehicle(u: Actor, id: string, event: string, key: string) {
    this.requireNew();
    if (!Object.values(NotificationType).some((t) => t === event && t.startsWith('VEHICLE_')) || !key)
      throw new BadRequestException();
    return this.access.run(u, true, 'vehicles:read', async (tx) => {
      await parent(tx, u, 'vehicle_notifications.tenantId', u.tenantId);
      await parent(tx, u, 'vehicle_notifications.vehicleId', id);
      await parent(tx, u, 'vehicle_notifications.recipientUserId', u.id);
      return tx.$executeRaw`INSERT INTO vehicle_notifications
       (id,"tenantId","vehicleId","recipientUserId","eventCode",title,message,"dedupeKey","createdAt")
       VALUES (${randomUUID()},${u.tenantId},${id},${u.id},${event},'Vehicle reminder',${event},
          ${JSON.stringify([u.tenantId, u.id, id, event, key])},now()) ON CONFLICT ("dedupeKey") DO NOTHING`;
    });
  }
  async notifications(u: Actor, skip: number, take: number, now = new Date()) {
    if (!Number.isSafeInteger(skip) || skip < 0 || !Number.isSafeInteger(take) || take < 1 || take > 100)
      throw new BadRequestException();
    return this.access.run(u, false, null, async (tx) => {
      const window = notificationWindow(now);
      const vehicles =
        this.access.lease.kind === 'NEW' && (await resolveEffectivePermissions(tx, u)).has('vehicles:read')
          ? Prisma.sql`
     UNION ALL SELECT v.id,v.title,v.message,v."eventCode",v."readAt" IS NOT NULL,v."createdAt" AT TIME ZONE 'UTC'
     FROM vehicle_notifications v WHERE v."tenantId"=${u.tenantId} AND v."recipientUserId"=${u.id} ${window.vehicle}`
          : Prisma.empty;
      return tx.$queryRaw(Prisma.sql`SELECT id,title,message,type::text,"isRead","createdAt" FROM notifications
     WHERE "tenantId"=${u.tenantId} AND "userId"=${u.id} AND "deletedAt" IS NULL
     ${window.bell} ${vehicles} ORDER BY "createdAt" DESC,id DESC LIMIT ${take} OFFSET ${skip}`);
    });
  }
  // Scheduled reminder only. Neither transport nor cron is registered in the lab.
  async defer(u: Actor, now: Date) {
    this.requireNew();
    const key = NOTIF_EVENTS.NOTE_REMINDER_DUE;
    const meta = NOTIF_EVENT_META.find((x) => x.key === key);
    const cls = eventClassOf(key),
      due = emailNotBefore(cls, now);
    if (!due || !meta || meta.digestOnly) throw new BadRequestException();
    return this.access.run(u, true, meta.requiredPermission, async (tx) => {
      await parent(tx, u, 'notification_email_deferrals.tenantId', u.tenantId);
      await parent(tx, u, 'notification_email_deferrals.userId', u.id);
      const calendar = (await preference(tx, u, 'CALENDAR')).value;
      const dueAt = calendar ? nextWindow(due, calendar, 'EMAIL') : due;
      const [r] = await tx.$queryRaw<any[]>`INSERT INTO notification_email_deferrals
      ("tenantId","userId",email,"eventType","eventClass",title,message,"notBefore",reason,"createdAt")
      SELECT ${u.tenantId},id,email,${key},${cls},'Reminder','A note reminder is due',${dueAt},'WEEKEND',${now}
      FROM users WHERE id=${u.id} RETURNING id`;
      return r.id;
    });
  }
  async releaseDue(u: Actor, id: string, now: Date) {
    this.requireNew();
    const key = NOTIF_EVENTS.NOTE_REMINDER_DUE;
    const meta = NOTIF_EVENT_META.find((x) => x.key === key);
    if (!meta || meta.digestOnly || emailNotBefore(eventClassOf(key), now)) return false;
    return this.access.run(u, true, meta.requiredPermission, async (tx) => {
      const calendar = (await preference(tx, u, 'CALENDAR')).value;
      if (calendar && +nextWindow(now, calendar, 'EMAIL') > +now) return false;
      const [r] = await tx.$queryRaw<
        any[]
      >`SELECT f.id FROM notification_email_deferrals f JOIN users u ON u.id=f."userId" AND u.email=f.email
      WHERE f.id=${id}::uuid AND f."tenantId"=${u.tenantId} AND f."userId"=${u.id} AND f."eventType"=${key}
      AND f."notBefore"<=${now} AND f."cancelledAt" IS NULL AND f."releasedAt" IS NULL FOR UPDATE OF f`;
      if (!r) return false;
      const [queued] = await tx.$queryRaw<any[]>`INSERT INTO notification_email_outbox
       ("tenantId","userId",email,"eventType","eventClass",title,message,status)
       SELECT "tenantId","userId",email,"eventType","eventClass",'Reminder','A note reminder is due','PENDING'
       FROM notification_email_deferrals WHERE id=${id}::uuid RETURNING id`;
      await parent(tx, u, 'notification_email_deferrals.outboxId', queued.id);
      await tx.$executeRaw`UPDATE notification_email_deferrals SET "releasedAt"=${now},"outboxId"=${queued.id}::uuid WHERE id=${id}::uuid`;
      return true;
    });
  }
}
