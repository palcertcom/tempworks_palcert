import { Prisma } from '@prisma/client';
import { weekendEmbargo } from '../notifications/delivery-policy';
import { NOTIF_EVENTS } from '../notifications/notification-events';

// Both AO layouts expose UTC wall times for the historical notification rows.
// Vehicle rows are timestamptz. Filter before UNION pagination in either layout.
export function notificationWindow(now: Date) {
  const period = weekendEmbargo(now);
  if (!period) return { bell: Prisma.empty, vehicle: Prisma.empty };
  const { start, end } = period;
  return {
    bell: Prisma.sql`AND ("eventType"=${NOTIF_EVENTS.SYSTEM_AUDIT_ALERT}
      OR "createdAt"<${start}::timestamp OR "createdAt" BETWEEN ${end}::timestamp AND ${now}::timestamp)`,
    vehicle: Prisma.sql`AND (v."createdAt"<${start}::timestamptz
      OR v."createdAt" BETWEEN ${end}::timestamptz AND ${now}::timestamptz)`,
  };
}
