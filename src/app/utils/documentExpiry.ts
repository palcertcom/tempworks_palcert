/**
 * Phase 2 (BD-22) — client mirror of backend/src/documents/document-expiry.ts.
 * A document is valid through the end of its expiry date in Europe/Bratislava,
 * whatever the browser's own time zone.
 */
export const EXPIRY_TIME_ZONE = 'Europe/Bratislava';

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: EXPIRY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar date of an instant in Europe/Bratislava, as a UTC-midnight day number. */
function bratislavaDayNumber(instant: Date): number {
  const p: Record<string, number> = {};
  for (const { type, value } of fmt.formatToParts(instant)) if (type !== 'literal') p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
}

/**
 * Whole days from today to the expiry date (Bratislava calendar days):
 * 0 = expires today (still valid), negative = expired that many days ago.
 * Null when there is no (valid) expiry date.
 */
export function daysUntilExpiry(expiryDate: string | Date | null | undefined, now: Date = new Date()): number | null {
  if (!expiryDate) return null;
  const d = new Date(expiryDate);
  if (Number.isNaN(d.getTime())) return null;
  return bratislavaDayNumber(d) - bratislavaDayNumber(now);
}

/** Expired = the expiry date is before today in Europe/Bratislava. */
export function isDocumentExpired(expiryDate: string | Date | null | undefined, now: Date = new Date()): boolean {
  const n = daysUntilExpiry(expiryDate, now);
  return n !== null && n < 0;
}
