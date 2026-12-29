import { BadRequestException } from '@nestjs/common';
import { DateTime, IANAZone } from 'luxon';
export type Calendar = { zone: string; from: string; until: string; holidays: string[] };
export const defaults: Calendar = { zone: 'Europe/Bratislava', from: '08:00', until: '18:00', holidays: [] };
export function validateCalendar(p: Calendar) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (
    !IANAZone.isValidZone(p.zone) ||
    !time.test(p.from) ||
    !time.test(p.until) ||
    p.from >= p.until ||
    !Array.isArray(p.holidays) ||
    p.holidays.length > 365 ||
    p.holidays.some(
      (d) =>
        typeof d !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
        !DateTime.fromISO(d, { zone: p.zone }).isValid,
    )
  )
    throw new BadRequestException('Invalid calendar');
  return { ...p, holidays: [...new Set(p.holidays)].sort() };
}
// Security and transactional messages are not passed to the deferred queue.
export function nextWindow(
  time: Date,
  p: Calendar,
  kind: 'SECURITY' | 'URGENT' | 'EMAIL' | 'DIGEST' | 'IN_APP',
) {
  if (!['EMAIL', 'DIGEST'].includes(kind)) return time;
  let d = DateTime.fromJSDate(time, { zone: p.zone });
  const open = { hour: +p.from.slice(0, 2), minute: +p.from.slice(3), second: 0, millisecond: 0 };
  for (let step = 0; step < 740; step++) {
    if (d.toFormat('HH:mm') < p.from) d = d.set(open);
    if (
      d.weekday < 6 &&
      !p.holidays.includes(d.toISODate()!) &&
      d.toFormat('HH:mm') >= p.from &&
      d.toFormat('HH:mm') < p.until
    )
      return d.toJSDate();
    d = d.plus({ days: 1 }).set(open);
  }
  throw new BadRequestException('No delivery window');
}
export function nextOccurrence(t: Date, days: number | null, monthly: boolean, anchor: number, zone: string) {
  const local = DateTime.fromJSDate(t, { zone });
  if (!monthly && !days) return null;
  let next = monthly ? local.plus({ months: 1 }) : local.plus({ days: days! });
  if (monthly) next = next.set({ day: Math.min(anchor, next.daysInMonth!) });
  if (
    !next.isValid ||
    next.toFormat('HH:mm') !== local.toFormat('HH:mm') ||
    next.getPossibleOffsets().length > 1
  )
    throw new BadRequestException('Ambiguous or skipped local time');
  return next.toJSDate();
}
export function checkTransition(previous: string | undefined, next: string) {
  const allowed: Record<string, string[]> = {
    START: ['REQUESTED'],
    REQUESTED: ['APPLIED', 'CANCELLED'],
    APPLIED: ['IN_PROGRESS', 'RECEIVED', 'CANCELLED'],
    IN_PROGRESS: ['RECEIVED', 'CANCELLED'],
    CANCELLED: ['REQUESTED'],
    RECEIVED: ['REQUESTED'],
  };
  if (!allowed[previous ?? 'START']?.includes(next))
    throw new BadRequestException('Invalid procurement transition');
}
