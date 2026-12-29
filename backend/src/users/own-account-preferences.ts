import { BadRequestException } from '@nestjs/common';

/**
 * Phase 7A-RBAC (S-1, approved 2026-12-06) — validation of the own
 * preferences written through PATCH /users/preferences (OwnAccount).
 *
 *   - preferredLanguage: one of the six supported languages (the server and
 *     frontend locales en, ar, de, sk, ru, tr). The English language names
 *     used by the profile page ("English", "Arabic", …) are accepted and
 *     stored as the code. Anything else → 400.
 *   - timeZone: a valid IANA zone (Intl.DateTimeFormat accepts it, "UTC"
 *     included). Anything else → 400.
 *   - notificationPrefs: the profile page's toggle object, stored on
 *     users.notificationPrefs. Only the known keys, only boolean values;
 *     any other key or value → 400. This JSON is a profile display setting:
 *     notification DELIVERY never reads it. Per-event delivery preferences
 *     are written ONLY through /notifications/preferences, whose canonical
 *     validator (parseNotificationPreferencesPayload) is not bypassed here.
 */
export const OWN_LANGUAGES = ['en', 'ar', 'de', 'sk', 'ru', 'tr'] as const;
const LANGUAGE_NAMES: Readonly<Record<string, (typeof OWN_LANGUAGES)[number]>> = Object.freeze({
  english: 'en', arabic: 'ar', german: 'de', slovak: 'sk', russian: 'ru', turkish: 'tr',
});
export const PROFILE_NOTIFICATION_KEYS = [
  'emailNotifications', 'inAppNotifications', 'documentExpiryAlerts', 'complianceAlerts',
  'taskReminders', 'workflowUpdates', 'systemUpdates',
] as const;

function bad(field: string, code = 'VALIDATION.INVALID', params: Record<string, unknown> = {}): BadRequestException {
  return new BadRequestException({ code, message: `Invalid ${field}`, params: { field, ...params } });
}

export function normalizeOwnLanguage(v: unknown): (typeof OWN_LANGUAGES)[number] {
  if (typeof v !== 'string') throw bad('preferredLanguage');
  const s = v.trim().toLowerCase();
  if ((OWN_LANGUAGES as readonly string[]).includes(s)) return s as (typeof OWN_LANGUAGES)[number];
  if (s in LANGUAGE_NAMES) return LANGUAGE_NAMES[s];
  throw bad('preferredLanguage', 'VALIDATION.ENUM_INVALID', { allowed: OWN_LANGUAGES });
}

export function assertIanaTimeZone(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(v)) throw bad('timeZone');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
  } catch {
    throw bad('timeZone');
  }
  return v;
}

export function validateProfileNotificationPrefs(v: unknown): Record<string, boolean> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('notificationPrefs');
  const out: Record<string, boolean> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!(PROFILE_NOTIFICATION_KEYS as readonly string[]).includes(k)) throw bad('notificationPrefs', 'VALIDATION.UNKNOWN_FIELD', { key: k.slice(0, 64) });
    if (typeof val !== 'boolean') throw bad('notificationPrefs', 'VALIDATION.TYPE_INVALID', { key: k });
    out[k] = val;
  }
  return out;
}
