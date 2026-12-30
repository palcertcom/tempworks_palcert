import { ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';
import type { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import type { Tx } from './access';
import { requireOne } from './options';
import { namedWrite } from './client';

const allowed = new Set([
  'SYSTEM_MAINTENANCE',
  'SYSTEM_AUDIT_ALERT',
  'SYSTEM_BULK_JOB_RESULT',
  'SYSTEM_VERSION_UPDATED',
  'DOCUMENT_UPLOADED',
  'DOCUMENT_APPROVED',
  'DOCUMENT_REJECTED',
  'DOCUMENT_RENEWED',
  'EMPLOYEE_ONBOARDED',
]);
// Preserve the canonical audience, preference, delivery and dedup policy.
// Translate the service's fixed SQL statements to bound commands only.
export function notificationContext(
  tx: Tx,
  scope: string | null,
  event: string,
  flags?: FeatureFlagsService,
) {
  const db = new Proxy(tx as any, {
    get(client, key: string) {
      if (key === 'notification')
        return {
          findFirst: (args: any) => tx.notification.findFirst(args),
          create: async ({ data: d }: any) => {
            if ((d.tenantId ?? null) !== scope || !allowed.has(event) || !d.userId)
              throw new ForbiddenException();
            const n = await namedWrite(
              'announce',
              () =>
                tx.$executeRaw`INSERT INTO notifications(id,"tenantId","userId",title,message,"titleKey","messageKey",params,type,"eventType","relatedEntity","relatedEntityId",priority) VALUES(${randomUUID()},${scope},${d.userId},${d.title},${d.message},${d.titleKey ?? null},${d.messageKey ?? null},${JSON.stringify(d.params ?? null)}::jsonb,${d.type}::"NotificationType",${event},${d.relatedEntity ?? null},${d.relatedEntityId ?? null},${d.priority ?? 3})`,
            );
            if (n !== 1) throw new ConflictException();
          },
        };
      if (key === '$queryRawUnsafe')
        return async (sql: string, id: string) => {
          if (sql.includes('FROM "notification_preferences"'))
            return tx.$queryRaw`SELECT preferences FROM notification_preferences WHERE "userId"=${id} FOR SHARE`;
          if (sql.includes('r."notificationDefaults" AS defaults'))
            return tx.$queryRaw`SELECT r."notificationDefaults" AS defaults FROM users x JOIN roles r ON x."roleId"=r.id WHERE x.id=${id} FOR SHARE OF x,r`;
          throw new ForbiddenException();
        };
      if (key === '$executeRawUnsafe')
        return async (sql: string, ...v: any[]) => {
          if (
            !sql.startsWith('INSERT INTO "notification_email_outbox"') ||
            v.length !== 15 ||
            v[0] !== scope ||
            v[4] !== event ||
            !allowed.has(event)
          )
            throw new ForbiddenException();
          requireOne(
            await tx.$queryRaw<
              any[]
            >`SELECT id FROM users WHERE id=${v[1]} AND email=${v[2]} AND status='ACTIVE' AND "deletedAt" IS NULL FOR SHARE`,
          );
          if (v[12])
            return tx.$executeRaw`INSERT INTO notification_email_deferrals("tenantId","userId",email,name,"eventType",title,message,locale,"relatedEntity","relatedEntityId",params,"eventClass","notBefore",reason,"documentId","createdAt") VALUES(${v[0]},${v[1]},${v[2]},${v[3]},${v[4]},${v[5]},${v[6]},${v[7]},${v[8]},${v[9]},${v[10]}::jsonb,${v[11]},${v[12]},${v[13]},${v[14]},now())`;
          return tx.$executeRaw`INSERT INTO notification_email_outbox("tenantId","userId",email,name,"eventType",title,message,locale,"relatedEntity","relatedEntityId",params,status,"eventClass","documentId") VALUES(${v[0]},${v[1]},${v[2]},${v[3]},${v[4]},${v[5]},${v[6]},${v[7]},${v[8]},${v[9]},${v[10]}::jsonb,'PENDING',${v[11]},${v[14]})`;
        };
      const v = client[key];
      return typeof v === 'function' ? v.bind(client) : v;
    },
  });
  return { db, notifications: new NotificationsService(db, { client: () => db } as any, flags) };
}

export function notificationWriter(tx: Tx, scope: string, event: string, flags?: FeatureFlagsService) {
  return notificationContext(tx, scope, event, flags).notifications;
}

export async function documentNotice(
  tx: Tx,
  scope: string,
  doc: any,
  change: 'UPLOADED' | 'APPROVED' | 'REJECTED' | 'RENEWED',
  flags: FeatureFlagsService,
) {
  if (!scope || !doc.id || !doc.entityId || !doc.entityType || (doc.tenantId && doc.tenantId !== scope))
    throw new ForbiddenException();
  const event = ('DOCUMENT_' + change) as
    'DOCUMENT_UPLOADED' | 'DOCUMENT_APPROVED' | 'DOCUMENT_REJECTED' | 'DOCUMENT_RENEWED';
  const verb = change[0] + change.slice(1).toLowerCase();
  const key = 'events.document' + verb;
  const details = {
    documentId: doc.id,
    docId: doc.docId,
    documentName: doc.name,
    entityType: doc.entityType,
    entityId: doc.entityId,
  };
  await notificationWriter(tx, scope, event, flags).notifyUploaderAndRoles(
    doc.uploadedById ?? '',
    ['System Admin', 'HR Manager', 'Compliance Officer'],
    event,
    change === 'UPLOADED' ? 'New Document Uploaded' : 'Document ' + verb,
    'Document "' + doc.name + '" was ' + change.toLowerCase() + '.',
    doc.entityType,
    doc.entityId,
    { titleKey: key + '.title', messageKey: key + '.body', params: details },
  );
}
