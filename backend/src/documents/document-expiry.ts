/**
 * Phase 2 (BD-22, approved 2026-12-04) — the single document-expiry rule.
 *
 * A document is valid through the END of its expiry date in the business
 * time zone Europe/Bratislava. It becomes expired at 00:00 Bratislava time
 * on the following day, whatever the server clock's zone and whatever the
 * season (CET/CEST; DST changes at 02:00/03:00, never at midnight).
 *
 * The calendar date of a stored `expiryDate` is its date in Europe/Bratislava.
 * Date-only input is stored as UTC midnight (`new Date('YYYY-MM-DD')`), which
 * is 01:00/02:00 the same day in Bratislava, so both storage conventions
 * (UTC midnight or local midnight) map to the intended date.
 *
 * Expressed as instants:
 *   expired        ⇔ expiryDate <  startOfDay(today)
 *   expiring soon  ⇔ startOfDay(today) ≤ expiryDate < startOfDay(today + N + 1)
 *                    (the expiry date is today … today + N, inclusive)
 *
 * Every consumer (Documents & Compliance list and KPIs, the dashboard
 * counters and widget, the compliance dashboard, the expiring endpoint)
 * builds its predicate here, so the numbers agree by construction. The
 * callers add their own scope (tenant, owner, lifecycle) — see
 * ACTIVE_DOCUMENT_WHERE for the lifecycle part shared by list and dashboard.
 *
 * Vehicle documents are a separate model with their own expiry handling and
 * are not affected.
 */

export const EXPIRY_TIME_ZONE = 'Europe/Bratislava';
/** Window of the "expiring soon" state used by the list, KPIs and dashboard. */
export const EXPIRING_SOON_DAYS = 60;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    formatters.set(tz, f);
  }
  return f;
}

function zonedParts(instant: Date, tz: string) {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(tz).formatToParts(instant)) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Offset of `tz` from UTC at `instant`, in milliseconds (e.g. +3_600_000 for CET). */
export function zoneOffsetMs(instant: Date, tz = EXPIRY_TIME_ZONE): number {
  const p = zonedParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (instant.getTime() - instant.getUTCMilliseconds());
}

/** The calendar date (YYYY-MM-DD) of `instant` in `tz`. */
export function zonedDate(instant: Date, tz = EXPIRY_TIME_ZONE): string {
  const p = zonedParts(instant, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * The instant at which the day `addDays` after `instant`'s local date starts
 * (00:00 in `tz`). DST-safe: the offset is taken at the target midnight.
 */
export function zonedDayStart(instant: Date, addDays = 0, tz = EXPIRY_TIME_ZONE): Date {
  const p = zonedParts(instant, tz);
  const localMidnightAsUtc = Date.UTC(p.year, p.month - 1, p.day + addDays);
  let t = localMidnightAsUtc - zoneOffsetMs(new Date(localMidnightAsUtc), tz);
  t = localMidnightAsUtc - zoneOffsetMs(new Date(t), tz);
  return new Date(t);
}

/** Lifecycle shared by the list (default view) and every counter: not deleted, not archived. */
export const ACTIVE_DOCUMENT_WHERE = { deletedAt: null, archivedAt: null } as const;

/** Expired: the expiry date is before today (Bratislava), or the legacy stored EXPIRED status. */
export function expiredWhere(now: Date = new Date()): any {
  return { OR: [{ status: 'EXPIRED' }, { expiryDate: { lt: zonedDayStart(now) } }] };
}

/** Expiring soon: the expiry date is today … today + days (Bratislava), and not stored EXPIRED. */
export function expiringSoonWhere(now: Date = new Date(), days = EXPIRING_SOON_DAYS): any {
  return {
    expiryDate: { not: null, gte: zonedDayStart(now), lt: zonedDayStart(now, days + 1) },
    NOT: { status: 'EXPIRED' },
  };
}

/** Valid (KPI tile): VERIFIED and either no expiry date or an expiry date after the soon-window. */
export function validWhere(now: Date = new Date(), days = EXPIRING_SOON_DAYS): any {
  return { status: 'VERIFIED', OR: [{ expiryDate: null }, { expiryDate: { gte: zonedDayStart(now, days + 1) } }] };
}

/** Is a single expiry date expired at `now`? (Same rule, for in-memory checks.) */
export function isExpiredAt(expiryDate: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!expiryDate) return false;
  return new Date(expiryDate).getTime() < zonedDayStart(now).getTime();
}
