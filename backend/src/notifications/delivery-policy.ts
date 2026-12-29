/**
 * Phase 5 — notification delivery policy (pure functions, no I/O).
 *
 *   Clock         an injectable clock: every scheduling decision is made
 *                 against `clock.now()`, so tests step time deterministically
 *                 (no real timers, no sleeping).
 *   Calendar      reminder arithmetic counts CALENDAR days in
 *                 Europe/Bratislava (the BD-22 zone): a document is valid
 *                 through the end of its expiry day there.
 *   Intervals     BD-37 — a global default plus per-document-type overrides;
 *                 1–6 distinct integers between 1 and 365, kept strictly
 *                 descending. The closest reached interval is the only one
 *                 emitted (no burst of every missed tier).
 *   TW-021        defer weekend business mail and bell notifications to
 *                 Monday 08:00 Europe/Bratislava. Only critical audit
 *                 alerts bypass the restriction.
 */
import { EXPIRY_TIME_ZONE, zonedDate, zoneOffsetMs } from '../documents/document-expiry';
import { NOTIF_EVENTS, type NotifEventKey } from './notification-events';

// ── Clock ────────────────────────────────────────────────────────────────────

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };
export const fixedClock = (at: Date | string): Clock => ({ now: () => new Date(at) });

// ── Calendar (Europe/Bratislava) ─────────────────────────────────────────────

export const DELIVERY_TIME_ZONE = EXPIRY_TIME_ZONE;
export const DEFERRAL_HOUR = 8;

const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

/** Calendar date (YYYY-MM-DD) of an instant in Europe/Bratislava. */
export const bratislavaDate = (instant: Date): string => zonedDate(instant, DELIVERY_TIME_ZONE);

/**
 * Calendar days from `now` to the expiry DATE, both in Europe/Bratislava:
 * 0 = expires today (still valid today), negative = expired.
 */
export function calendarDaysUntil(expiry: Date, now: Date): number {
  return dayNumber(bratislavaDate(expiry)) - dayNumber(bratislavaDate(now));
}

/** ISO weekday (1 = Monday … 7 = Sunday) of `instant` in Europe/Bratislava. */
export function bratislavaWeekday(instant: Date): number {
  const wd = new Date(dayNumber(bratislavaDate(instant)) * 86_400_000).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** The instant of hh:00 on the local date `ymd` in Europe/Bratislava (DST-safe). */
export function bratislavaInstant(ymd: string, hour: number): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hour);
  let t = asUtc - zoneOffsetMs(new Date(asUtc), DELIVERY_TIME_ZONE);
  t = asUtc - zoneOffsetMs(new Date(t), DELIVERY_TIME_ZONE);
  return new Date(t);
}

/**
 * Phase 6 (TW-019 / TW-020) — a wall-clock date and time entered in
 * Europe/Bratislava, resolved to an unambiguous instant without guessing:
 *   OK           exactly one instant has that local date and time;
 *   NONEXISTENT  the local time is skipped by the spring DST change
 *                (e.g. 02:30 on the last Sunday of March) — refuse;
 *   AMBIGUOUS    the local time occurs twice at the autumn DST change
 *                (e.g. 02:30 on the last Sunday of October): `earlier` is the
 *                first occurrence (summer time, UTC+2), `later` the second
 *                (UTC+1); the caller must choose one explicitly;
 *   INVALID      not a real calendar date / time.
 */
export type LocalTimeResolution =
  | { status: 'OK'; instant: Date }
  | { status: 'NONEXISTENT' }
  | { status: 'AMBIGUOUS'; earlier: Date; later: Date }
  | { status: 'INVALID' };

export function bratislavaLocalToInstant(date: string, time: string): LocalTimeResolution {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(time ?? ''));
  if (!dm || !tm) return { status: 'INVALID' };
  const [y, mo, d, h, mi] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || y < 1970 || y > 9999) return { status: 'INVALID' };
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return { status: 'INVALID' };
  // Europe/Bratislava is UTC+1 (CET) or UTC+2 (CEST): try both offsets and keep
  // those whose local rendering is exactly the entered wall-clock time.
  const hits: Date[] = [];
  for (const offsetHours of [2, 1]) {
    const candidate = new Date(wall - offsetHours * 3_600_000);
    if (candidate.getTime() + zoneOffsetMs(candidate, DELIVERY_TIME_ZONE) === wall) hits.push(candidate);
  }
  if (hits.length === 0) return { status: 'NONEXISTENT' };
  if (hits.length === 1) return { status: 'OK', instant: hits[0] };
  hits.sort((a, b) => a.getTime() - b.getTime());
  return { status: 'AMBIGUOUS', earlier: hits[0], later: hits[1] };
}

/**
 * BD-36 — when `now` falls on a Saturday or Sunday in Europe/Bratislava,
 * the instant of the following Monday 08:00 there; otherwise null.
 */
export function weekendDeferralUntil(now: Date): Date | null {
  const wd = bratislavaWeekday(now);
  if (wd < 6) return null;
  const monday = new Date((dayNumber(bratislavaDate(now)) + (8 - wd)) * 86_400_000).toISOString().slice(0, 10);
  return bratislavaInstant(monday, DEFERRAL_HOUR);
}

// ── Event classes (BD-36) ────────────────────────────────────────────────────

export type EventClass = 'SECURITY' | 'TRANSACTIONAL' | 'SCHEDULED' | 'EXPIRY' | 'INFORMATIONAL';
export const EVENT_CLASSES: readonly EventClass[] = ['SECURITY', 'TRANSACTIONAL', 'SCHEDULED', 'EXPIRY', 'INFORMATIONAL'];

/**
 * Classification of every notification event. Authentication / security
 * email (password reset, 2FA, invitations) does not go through the
 * notification outbox at all and is never deferred; it is listed as
 * SECURITY here for completeness of the rule. An event missing from this
 * table is classified TRANSACTIONAL (deferred on weekends) — the conservative
 * default is to wait.
 */
export const EVENT_CLASS: Readonly<Record<NotifEventKey, EventClass>> = {
  [NOTIF_EVENTS.DOCUMENT_UPLOADED]: 'INFORMATIONAL',
  [NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON]: 'EXPIRY',
  [NOTIF_EVENTS.DOCUMENT_EXPIRED]: 'EXPIRY',
  [NOTIF_EVENTS.DOCUMENT_APPROVED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.DOCUMENT_REJECTED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.DOCUMENT_RENEWED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_RECORD_CREATED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_RECORD_UPDATED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_RECORD_DELETED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_RECORD_DEDUCTED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_DEDUCTION_PROCESSED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.FINANCIAL_HIGH_BALANCE]: 'SCHEDULED',
  [NOTIF_EVENTS.APPLICANT_NEW_LEAD]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.APPLICANT_AGENCY_PENDING]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.APPLICANT_APPROVAL_DECISION]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.APPLICANT_LEAD_CONVERTED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.APPLICANT_ASSIGNED_TO_ME]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.APPLICANT_PROFILE_COMPLETED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_ONBOARDED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_CONTRACT_EXPIRING]: 'EXPIRY',
  [NOTIF_EVENTS.EMPLOYEE_CONTRACT_ENDED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_CONTRACT_RENEWED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_STATUS_CHANGED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_PROFILE_LOCKED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.EMPLOYEE_BIRTHDAY_REMINDER]: 'SCHEDULED',
  [NOTIF_EVENTS.PIPELINE_STAGE_ENTERED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.PIPELINE_AWAITING_APPROVAL]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.PIPELINE_STAGE_ADVANCED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.PIPELINE_STAGE_REJECTED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.PIPELINE_DEADLINE_NEAR]: 'SCHEDULED',
  [NOTIF_EVENTS.PIPELINE_FLAGGED]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.PIPELINE_ACCESS_CHANGED]: 'TRANSACTIONAL',
  // Phase 6 (TW-019): a user-scheduled reminder — weekend email deferred (BD-36), in-app deferred.
  [NOTIF_EVENTS.NOTE_REMINDER_DUE]: 'SCHEDULED',
  [NOTIF_EVENTS.APPOINTMENT_REMINDER_DUE]: 'SCHEDULED',
  [NOTIF_EVENTS.SYSTEM_MAINTENANCE]: 'INFORMATIONAL',
  [NOTIF_EVENTS.SYSTEM_BULK_JOB_RESULT]: 'TRANSACTIONAL',
  [NOTIF_EVENTS.SYSTEM_AUDIT_ALERT]: 'SECURITY',
  [NOTIF_EVENTS.SYSTEM_VERSION_UPDATED]: 'INFORMATIONAL',
};

export function eventClassOf(event: string): EventClass {
  return (EVENT_CLASS as Record<string, EventClass>)[event] ?? 'TRANSACTIONAL';
}

// TW-021. Keep old messages visible. The original row is the durable pending
// item, so delivery needs no inserts, backfills or changes to the read flag.
// Compute the two midnights separately across the DST boundary.
export function weekendEmbargo(now: Date) {
  const wd = bratislavaWeekday(now);
  if (wd > 1 && wd < 6) return null;
  const today = dayNumber(bratislavaDate(now));
  const monday = today + (wd === 1 ? 0 : 8 - wd);
  const ymd = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10);
  if (now >= bratislavaInstant(ymd(monday), DEFERRAL_HOUR)) return null;
  return { start: bratislavaInstant(ymd(monday - 2), 0), end: bratislavaInstant(ymd(monday), 0) };
}

export function visibleInApp(now: Date) {
  const period = weekendEmbargo(now);
  if (!period) return {};
  return { OR: [
    { eventType: NOTIF_EVENTS.SYSTEM_AUDIT_ALERT },
    { createdAt: { lt: period.start } },
    { createdAt: { gte: period.end, lte: now } },
  ] };
}

export function visibleAlarm(due: Date, now: Date) {
  const release = weekendDeferralUntil(due);
  return due <= now && (!release || release <= now) && !weekendDeferralUntil(now);
}

export function isWeekendDeferrable(cls: EventClass): boolean {
  return cls !== 'SECURITY';
}

/** The `notBefore` an email of `cls` created at `now` must carry (null = deliver now). */
export function emailNotBefore(cls: EventClass, now: Date): Date | null {
  return isWeekendDeferrable(cls) ? weekendDeferralUntil(now) : null;
}

// ── Reminder intervals (BD-37) ───────────────────────────────────────────────

export const BUILTIN_REMINDER_DAYS: readonly number[] = [60, 30, 14, 7];
export const GLOBAL_REMINDER_DAYS_KEY = 'notifications.expiryReminderDays';
export const MAX_REMINDER_INTERVALS = 6;
export const MIN_REMINDER_DAY = 1;
export const MAX_REMINDER_DAY = 365;

export type ReminderDaysError =
  | 'NOT_A_LIST' | 'EMPTY' | 'TOO_MANY' | 'NOT_AN_INTEGER' | 'OUT_OF_RANGE' | 'DUPLICATE';

/**
 * Validate a reminder-interval list. Returns the canonical form (distinct,
 * strictly descending) or the first error. Nothing is guessed: a value
 * that is not an integer is an error, never rounded.
 */
export function validateReminderDays(input: unknown): { ok: true; days: number[] } | { ok: false; error: ReminderDaysError } {
  if (!Array.isArray(input)) return { ok: false, error: 'NOT_A_LIST' };
  if (input.length === 0) return { ok: false, error: 'EMPTY' };
  if (input.length > MAX_REMINDER_INTERVALS) return { ok: false, error: 'TOO_MANY' };
  for (const v of input) {
    if (typeof v !== 'number' || !Number.isInteger(v)) return { ok: false, error: 'NOT_AN_INTEGER' };
    if (v < MIN_REMINDER_DAY || v > MAX_REMINDER_DAY) return { ok: false, error: 'OUT_OF_RANGE' };
  }
  if (new Set(input).size !== input.length) return { ok: false, error: 'DUPLICATE' };
  return { ok: true, days: [...(input as number[])].sort((a, b) => b - a) };
}

/** Parse the stored global default; an invalid stored value is reported (null), never repaired. */
export function parseStoredReminderDays(raw: string | null | undefined): number[] | null {
  if (raw == null) return null;
  try {
    const v = validateReminderDays(JSON.parse(raw));
    return v.ok ? v.days : null;
  } catch { return null; }
}

/**
 * Precedence: a non-empty per-type override wins; otherwise the global
 * default; otherwise the built-in [60, 30, 14, 7].
 */
export function effectiveReminderDays(typeOverride: number[] | null | undefined, globalDefault: number[] | null | undefined): number[] {
  if (typeOverride && typeOverride.length) return [...typeOverride].sort((a, b) => b - a);
  if (globalDefault && globalDefault.length) return [...globalDefault].sort((a, b) => b - a);
  return [...BUILTIN_REMINDER_DAYS];
}

/**
 * The single reminder due for a document `daysLeft` calendar days before
 * expiry: the CLOSEST reached interval (the smallest T with daysLeft <= T).
 * A document that entered the window late gets only that one reminder, not
 * a burst of every missed interval. null = no interval reached yet, or
 * already expired (daysLeft < 0 is the EXPIRED notice, interval 0).
 */
export function dueInterval(daysLeft: number, days: number[]): number | null {
  if (daysLeft < 0) return null;
  const reached = days.filter((t) => daysLeft <= t);
  return reached.length ? Math.min(...reached) : null;
}
