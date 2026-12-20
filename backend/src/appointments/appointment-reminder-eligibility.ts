/**
 * Phase 6 (TW-020 / BD-35) — is the reminder of one appointment still
 * deliverable to the appointment's responsible user? ONE decision, used
 *   - by the reminder scan before anything is claimed,
 *   - inside the claiming transaction (subject validator APPOINTMENT_REMINDER),
 *   - by the outbox worker immediately before an e-mail is handed to the
 *     transport (revalidateOutboxDelivery → subjectStillValid).
 *
 * A reminder is deliverable only when ALL of these hold on CURRENT data:
 *   1. the appointment exists, is SCHEDULED, has a reminder, and its
 *      reminder is still at the version being delivered — a reschedule, a
 *      new reminder time, a new responsible user, a completion or a
 *      cancellation ends the old delivery (APPOINTMENT_MISSING /
 *      APPOINTMENT_NOT_SCHEDULED / REMINDER_CHANGED);
 *   2. the appointment's person (employee / applicant, by its CURRENT owner
 *      type) exists, is not deleted and resolves to the appointment's
 *      tenant (OWNER_UNAVAILABLE / TENANT_CONFLICT);
 *   3. the responsible user is an ACTIVE, non-deleted user
 *      (RESPONSIBLE_INACTIVE) and a CURRENT member of the appointment's
 *      tenant holding the person module's `:read` permission there, in a
 *      role that is not agency-side (RESPONSIBLE_NOT_AUTHORIZED).
 * A reminder is never re-assigned automatically: an ineligible reminder is
 * suppressed (recorded with its reason). The notification carries the
 * date and time only — never the type, the location, the notes or the
 * person's name; it links to the profile.
 */
import { resolveSubject, tenantAudience } from '../notifications/notification-audience';

export const APPOINTMENT_REMINDER_SUBJECT = 'APPOINTMENT_REMINDER';

export type AppointmentReminderIneligibility =
  | 'APPOINTMENT_MISSING'
  | 'APPOINTMENT_NOT_SCHEDULED'
  | 'REMINDER_CHANGED'
  | 'OWNER_UNAVAILABLE'
  | 'TENANT_CONFLICT'
  | 'RESPONSIBLE_INACTIVE'
  | 'RESPONSIBLE_NOT_AUTHORIZED'
  | 'CHECK_FAILED';

export interface AppointmentReminderFacts {
  id: string;
  tenantId: string;
  ownerType: 'EMPLOYEE' | 'APPLICANT';
  ownerId: string;
  responsibleUserId: string;
  status: string;
  startsAt: Date;
  localDate: string;
  localTime: string;
  reminderAt: Date | null;
  reminderVersion: number;
}

/** ok: the facts; not ok: the reason (no strict narrowing in this project). */
export interface AppointmentReminderEligibility {
  ok: boolean;
  reason?: AppointmentReminderIneligibility;
  appointment?: AppointmentReminderFacts;
}

/**
 * Agency-side roles see applicants only within their agency (record-level
 * rules of the applicant module). Appointments are internal in this
 * release: these roles neither see nor own appointments.
 */
export const APPOINTMENT_EXCLUDED_ROLES: readonly string[] = ['Agency User', 'Agency Manager'];

/** The profile module a person belongs to. */
export function appointmentOwnerModule(ownerType: string): 'employees' | 'applicants' {
  return ownerType === 'EMPLOYEE' ? 'employees' : 'applicants';
}

/**
 * Can `userId` be the responsible user of an appointment of this person
 * type in `tenantId` (rule 3)? Used on create / reassignment and by the
 * responsible-user picker.
 */
export async function responsibleMayAct(
  db: any, ownerType: string, tenantId: string, userId: string,
): Promise<{ ok: boolean; reason?: 'RESPONSIBLE_INACTIVE' | 'RESPONSIBLE_NOT_AUTHORIZED' }> {
  if (!userId || typeof userId !== 'string') return { ok: false, reason: 'RESPONSIBLE_INACTIVE' };
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, status: true, deletedAt: true } });
  if (!u || u.deletedAt || u.status !== 'ACTIVE') return { ok: false, reason: 'RESPONSIBLE_INACTIVE' };
  const members = await tenantAudience(db, tenantId, {
    userIds: [userId], requiredPermission: `${appointmentOwnerModule(ownerType)}:read`, excludeRoles: APPOINTMENT_EXCLUDED_ROLES,
  });
  if (!members.includes(userId)) return { ok: false, reason: 'RESPONSIBLE_NOT_AUTHORIZED' };
  return { ok: true };
}

/**
 * The full decision (rules 1–3) for the appointment's reminder at
 * `reminderVersion` (omit to take the current one). Any error fails closed
 * (CHECK_FAILED).
 */
export async function appointmentReminderEligibility(db: any, appointmentId: string, reminderVersion?: number | null): Promise<AppointmentReminderEligibility> {
  try {
    const rows: any[] = await db.$queryRawUnsafe(
      `SELECT id, "tenantId", "ownerType", "applicantId", "employeeId", "responsibleUserId", status, "startsAt",
              "localDate", "localTime", "reminderAt", "reminderVersion"
         FROM "appointments" WHERE id = $1`, appointmentId);
    const a = rows[0];
    if (!a) return { ok: false, reason: 'APPOINTMENT_MISSING' };
    if (a.status !== 'SCHEDULED' || !a.reminderAt) return { ok: false, reason: 'APPOINTMENT_NOT_SCHEDULED' };
    if (reminderVersion != null && a.reminderVersion !== reminderVersion) return { ok: false, reason: 'REMINDER_CHANGED' };

    const ownerType: 'EMPLOYEE' | 'APPLICANT' = a.ownerType === 'EMPLOYEE' ? 'EMPLOYEE' : 'APPLICANT';
    const ownerId: string | null = ownerType === 'EMPLOYEE' ? a.employeeId : a.applicantId;
    if (!ownerId) return { ok: false, reason: 'OWNER_UNAVAILABLE' };
    const ownerRows: any[] = await db.$queryRawUnsafe(
      `SELECT "deletedAt" FROM ${ownerType === 'EMPLOYEE' ? '"employees"' : '"applicants"'} WHERE id = $1`, ownerId);
    if (!ownerRows.length || ownerRows[0].deletedAt) return { ok: false, reason: 'OWNER_UNAVAILABLE' };
    const subject = await resolveSubject(db, ownerType, ownerId);
    if (subject.status !== 'RESOLVED') return { ok: false, reason: subject.status === 'CONFLICT' ? 'TENANT_CONFLICT' : 'OWNER_UNAVAILABLE' };
    if (subject.tenantId !== a.tenantId) return { ok: false, reason: 'TENANT_CONFLICT' };

    const r = await responsibleMayAct(db, ownerType, a.tenantId, a.responsibleUserId);
    if (!r.ok) return { ok: false, reason: r.reason };
    return {
      ok: true,
      appointment: {
        id: a.id, tenantId: a.tenantId, ownerType, ownerId, responsibleUserId: a.responsibleUserId, status: a.status,
        startsAt: a.startsAt, localDate: a.localDate, localTime: a.localTime, reminderAt: a.reminderAt, reminderVersion: a.reminderVersion,
      },
    };
  } catch {
    return { ok: false, reason: 'CHECK_FAILED' };
  }
}
