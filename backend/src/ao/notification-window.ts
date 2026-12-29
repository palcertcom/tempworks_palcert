import { Prisma } from '@prisma/client';
import { weekendEmbargo } from '../notifications/delivery-policy';
import { NOTIF_EVENTS } from '../notifications/notification-events';

// Both AO layouts expose UTC wall times for the historical notification rows.
// Vehicle rows are timestamptz. Filter before UNION pagination in either layout.
export function notificationWindow(now: Date) {
  const period = weekendEmbargo(now);
  const visible = Prisma.sql`AND NOT EXISTS (SELECT 1 FROM ao_events e WHERE e.tenant=v."tenantId"
    AND e.actor=v."recipientUserId" AND e.operation='DISMISS_VEHICLE_NOTIFICATION' AND e.subject=v.id)`;
  if (!period) return { bell: Prisma.empty, vehicle: visible };
  const { start, end } = period;
  return {
    bell: Prisma.sql`AND ("eventType"=${NOTIF_EVENTS.SYSTEM_AUDIT_ALERT}
      OR "createdAt"<${start}::timestamp OR "createdAt" BETWEEN ${end}::timestamp AND ${now}::timestamp)`,
    vehicle: Prisma.sql`${visible} AND (v."createdAt"<${start}::timestamptz
      OR v."createdAt" BETWEEN ${end}::timestamptz AND ${now}::timestamptz)`,
  };
}
