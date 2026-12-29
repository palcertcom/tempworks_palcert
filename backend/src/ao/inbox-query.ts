import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import { resolveAcceptLanguage, tServer } from '../common/i18n/server-translate';
import { NOTIF_EVENT_META } from '../notifications/notification-events';
import { NotificationsService } from '../notifications/notifications.service';
import { Actor, AoAccess } from './access';
import { notificationWindow } from './notification-window';

export type InboxQuery = Record<string, string>;
function integer(value: string, fallback: number, min: number, max = 2147483647) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw new BadRequestException();
  return n;
}

function filters(q: InboxQuery, u: Actor, permissions: Set<string>) {
  const where = [Prisma.sql`TRUE`];
  if (q.isRead) {
    if (!['0', '1', 'true', 'false'].includes(q.isRead)) throw new BadRequestException();
    where.push(Prisma.sql`"isRead"=${['1', 'true'].includes(q.isRead)}`);
  }
  if (q.type) where.push(Prisma.sql`type=${q.type}`);
  if (q.eventType) where.push(Prisma.sql`"eventType"=${q.eventType}`);
  if (q.channel) where.push(Prisma.sql`channel=${q.channel}`);
  if (q.priority) {
    const priority = NotificationsService.priorityNameToRank(q.priority);
    if (!priority) throw new BadRequestException();
    where.push(Prisma.sql`priority=${priority}`);
  }
  if (q.category) {
    const keys = NOTIF_EVENT_META.filter((m) => m.category === q.category).map((m) => m.key);
    where.push(keys.length ? Prisma.sql`"eventType"=ANY(${keys}::text[])` : Prisma.sql`FALSE`);
  }
  if (q.search?.trim()) {
    const term = q.search.trim();
    where.push(
      Prisma.sql`(strpos(lower(title),lower(${term}))>0 OR strpos(lower(message),lower(${term}))>0)`,
    );
  }
  for (const key of ['dateFrom', 'dateTo']) {
    if (!q[key]) continue;
    const date = new Date(q[key]);
    if (!Number.isFinite(date.getTime())) throw new BadRequestException();
    if (key === 'dateFrom') where.push(Prisma.sql`"createdAt">=${date}::timestamp`);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(q[key]))
      where.push(Prisma.sql`"createdAt"<${date}::timestamp + interval '1 day'`);
    else where.push(Prisma.sql`"createdAt"<=${date}::timestamp`);
  }
  if (q.relatedPerson?.trim()) {
    const term = q.relatedPerson.trim();
    const matches = [Prisma.sql`FALSE`];
    if (permissions.has('employees:read'))
      matches.push(Prisma.sql`(upper(n."relatedEntity")='EMPLOYEE' AND EXISTS
      (SELECT 1 FROM employees p WHERE p.id=n."relatedEntityId" AND p."tenantId"=${u.tenantId} AND p."deletedAt" IS NULL
       AND strpos(lower(concat_ws(' ',p."firstName",p."lastName",p.email,p."employeeNumber")),lower(${term}))>0))`);
    if (permissions.has('applicants:read'))
      matches.push(Prisma.sql`(upper(n."relatedEntity") IN ('APPLICANT','CANDIDATE') AND EXISTS
      (SELECT 1 FROM applicants p WHERE p.id=n."relatedEntityId" AND p."tenantId"=${u.tenantId} AND p."deletedAt" IS NULL
       AND strpos(lower(concat_ws(' ',p."firstName",p."lastName",p.email,p."candidateNumber",p."leadNumber")),lower(${term}))>0))`);
    where.push(Prisma.sql`(${Prisma.join(matches, ' OR ')})`);
  }
  return Prisma.join(where, ' AND ');
}

// Use one visibility predicate for the badge, page and total. Never select the tenant from query parameters.
export function readInbox(
  access: AoAccess,
  u: Actor,
  q: InboxQuery,
  language?: string,
  badge = false,
  now = new Date(),
) {
  if (Object.values(q).some((v) => typeof v !== 'string' || v.length > 1000)) throw new BadRequestException();
  const paged = q.page !== undefined || q.limit !== undefined;
  const take = integer(q.limit ?? q.take, 20, 1, 100);
  const page = integer(q.page, 1, 1);
  const skip = q.page === undefined ? integer(q.skip, 0, 0) : (page - 1) * take;
  if (skip > 2147483647) throw new BadRequestException();
  const direction = q.sortOrder === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const order =
    q.sortBy === 'priority'
      ? Prisma.sql`priority ${direction},"createdAt" DESC`
      : Prisma.sql`"createdAt" ${direction}`;
  const locale = resolveAcceptLanguage(language);
  return access.run(u, false, null, async (tx) => {
    const permissions = await resolveEffectivePermissions(tx, u);
    const window = notificationWindow(now);
    const agency = u.agencyIsSystem
      ? Prisma.empty
      : Prisma.sql`AND (
      "relatedEntity" IS NULL OR upper("relatedEntity") NOT IN ('EMPLOYEE','APPLICANT','CANDIDATE')
      OR (upper("relatedEntity")='EMPLOYEE' AND EXISTS(SELECT 1 FROM employee_agency_access g WHERE g."employeeId"=b."relatedEntityId" AND g."agencyId"=${u.agencyId} AND g."canView"))
      OR (upper("relatedEntity") IN ('APPLICANT','CANDIDATE') AND EXISTS(SELECT 1 FROM applicants a WHERE a.id=b."relatedEntityId" AND a."tenantId"=${u.tenantId} AND a."agencyId"=${u.agencyId} AND a."deletedAt" IS NULL)))`;
    const vehicles =
      access.lease.kind === 'NEW' && permissions.has('vehicles:read')
        ? Prisma.sql`
      UNION ALL SELECT v.id,v.title,v.message,v."eventCode",v."readAt" IS NOT NULL,v."createdAt" AT TIME ZONE 'UTC',
        v."eventCode",'in_app',coalesce(v.priority,3),v."readAt" AT TIME ZONE 'UTC','VEHICLE',v."vehicleId",NULL,NULL,NULL
      FROM vehicle_notifications v WHERE v."tenantId"=${u.tenantId} AND v."recipientUserId"=${u.id} ${window.vehicle}`
        : Prisma.empty;
    const source = Prisma.sql`FROM (
      SELECT id,title,message,type::text,"isRead","createdAt","eventType",channel,priority,"readAt",
        "relatedEntity","relatedEntityId","titleKey","messageKey",params
      FROM notifications b WHERE "tenantId"=${u.tenantId} AND "userId"=${u.id} AND "deletedAt" IS NULL
      ${agency} ${window.bell} ${vehicles}) n WHERE ${filters(q, u, permissions)}`;
    const total = async () =>
      (await tx.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT count(*)::int AS count ${source}`))[0].count;
    if (badge) {
      const count = await total();
      return { count, unreadCount: count };
    }
    const rows = await tx.$queryRaw<any[]>(
      Prisma.sql`SELECT n.* ${source} ORDER BY ${order},id DESC LIMIT ${take} OFFSET ${skip}`,
    );
    // Preserve the raw array contract for non-paged AO clients.
    if (!paged)
      return rows.map(({ id, title, message, type, isRead, createdAt }) => ({
        id,
        title,
        message,
        type,
        isRead,
        createdAt,
      }));
    const data = rows.map(({ titleKey, messageKey, params, ...row }) => {
      function display(key: string, fallback: string) {
        if (!key) return fallback;
        const translated = tServer(key, params ?? {}, locale, 'notifications');
        return translated && translated !== key ? translated : fallback;
      }
      return {
        ...row,
        priority: NotificationsService.priorityRankToName(row.priority),
        title: display(titleKey, row.title),
        message: display(messageKey, row.message),
      };
    });
    return { data, total: await total() };
  });
}
