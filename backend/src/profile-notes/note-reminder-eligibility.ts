/**
 * Phase 6 (TW-019 / BD-34) — is one note reminder still deliverable to its
 * assignee? ONE decision, used
 *   - by the reminder scan before anything is claimed,
 *   - inside the claiming transaction (subject validator NOTE_REMINDER),
 *   - by the outbox worker immediately before an e-mail is handed to the
 *     transport (revalidateOutboxDelivery → subjectStillValid).
 *
 * A reminder is deliverable only when ALL of these hold on CURRENT data:
 *   1. the reminder is SCHEDULED and still at the version being delivered
 *      (a reschedule / reassignment / completion / cancellation ends the
 *      old delivery: REMINDER_CHANGED / REMINDER_NOT_SCHEDULED);
 *   2. the note is live (not soft-deleted: NOTE_DELETED);
 *   3. the note's owner (employee / applicant) exists, is not deleted and
 *      resolves to the reminder's tenant, and every tenant attribution of
 *      the note names that tenant (REV-061: NOTE_TENANT_CONFLICT /
 *      OWNER_UNAVAILABLE);
 *   4. the assignee is an ACTIVE, non-deleted user (ASSIGNEE_INACTIVE);
 *   5. the assignee is a CURRENT member of the reminder's tenant holding the
 *      owner module's `:read` permission there (ASSIGNEE_NOT_AUTHORIZED);
 *   6. the assignee may read the note under the canonical note policy — a
 *      private note only its author or a System Admin of the owning tenant
 *      (ASSIGNEE_NO_NOTE_ACCESS).
 * A reminder is never re-assigned automatically: an ineligible reminder is
 * suppressed (recorded with its reason), the note text is never exposed.
 */
import { resolveSubject, tenantAudience } from '../notifications/notification-audience';
import { mayReadNote, noteAdminTenants } from './note-access.policy';
import { profileNoteAttribution } from './note-attribution';

export const NOTE_REMINDER_SUBJECT = 'NOTE_REMINDER';

export type NoteReminderIneligibility =
  | 'REMINDER_MISSING'
  | 'REMINDER_NOT_SCHEDULED'
  | 'REMINDER_CHANGED'
  | 'NOTE_DELETED'
  | 'OWNER_UNAVAILABLE'
  | 'NOTE_TENANT_CONFLICT'
  | 'ASSIGNEE_INACTIVE'
  | 'ASSIGNEE_NOT_AUTHORIZED'
  | 'ASSIGNEE_NO_NOTE_ACCESS'
  | 'CHECK_FAILED';

export interface NoteReminderFacts {
  id: string;
  noteId: string;
  tenantId: string;
  assigneeId: string;
  version: number;
  status: string;
  remindAt: Date;
  localDate: string;
  localTime: string;
}

/** ok: the reminder, its owner; not ok: the reason (no strict narrowing in this project). */
export interface NoteReminderEligibility {
  ok: boolean;
  reason?: NoteReminderIneligibility;
  reminder?: NoteReminderFacts;
  ownerType?: 'EMPLOYEE' | 'APPLICANT';
  ownerId?: string;
}

/** The profile module a note owner belongs to (CANDIDATE is an applicant). */
export function noteOwnerModule(ownerType: string): 'employees' | 'applicants' {
  return ownerType === 'EMPLOYEE' ? 'employees' : 'applicants';
}

export const lifecycleOfVersion = (version: number) => `v${version}`;

export function versionOfLifecycle(lifecycle: string): number | null {
  const m = /^v([1-9][0-9]{0,8})$/.exec(String(lifecycle ?? ''));
  return m ? Number(m[1]) : null;
}

/**
 * Can `userId` be assigned a reminder on this note (rules 4–6)? Used when a
 * reminder is created or reassigned, and by the assignee picker.
 */
export async function assigneeMayReceive(
  db: any,
  note: { ownerType: string; isPrivate?: boolean | null; createdById?: string | null; tenantId?: string | null },
  tenantId: string,
  userId: string,
): Promise<{ ok: boolean; reason?: 'ASSIGNEE_INACTIVE' | 'ASSIGNEE_NOT_AUTHORIZED' | 'ASSIGNEE_NO_NOTE_ACCESS' }> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, status: true, deletedAt: true } });
  if (!u || u.deletedAt || u.status !== 'ACTIVE') return { ok: false, reason: 'ASSIGNEE_INACTIVE' };
  const permission = `${noteOwnerModule(note.ownerType)}:read`;
  const members = await tenantAudience(db, tenantId, { userIds: [userId], requiredPermission: permission });
  if (!members.includes(userId)) return { ok: false, reason: 'ASSIGNEE_NOT_AUTHORIZED' };
  const admin = await noteAdminTenants(db, userId);
  if (!mayReadNote({ ...note, tenantId }, userId, admin)) return { ok: false, reason: 'ASSIGNEE_NO_NOTE_ACCESS' };
  return { ok: true };
}

/**
 * The full decision (rules 1–6) for one reminder at `version` (omit to take
 * the current version). Any error fails closed (CHECK_FAILED).
 */
export async function noteReminderEligibility(db: any, reminderId: string, version?: number | null): Promise<NoteReminderEligibility> {
  try {
    const rows: any[] = await db.$queryRawUnsafe(
      `SELECT id, "noteId", "tenantId", "assigneeId", version, status, "remindAt", "localDate", "localTime"
         FROM "profile_note_reminders" WHERE id = $1`, reminderId);
    const r = rows[0] as NoteReminderFacts | undefined;
    if (!r) return { ok: false, reason: 'REMINDER_MISSING' };
    if (r.status !== 'SCHEDULED') return { ok: false, reason: 'REMINDER_NOT_SCHEDULED' };
    if (version != null && r.version !== version) return { ok: false, reason: 'REMINDER_CHANGED' };

    const note = await db.profileNote.findUnique({
      where: { id: r.noteId },
      select: { id: true, ownerType: true, ownerId: true, deletedAt: true, isPrivate: true, createdById: true, tenantId: true },
    });
    if (!note || note.deletedAt) return { ok: false, reason: 'NOTE_DELETED' };

    const ownerKind = note.ownerType === 'EMPLOYEE' ? 'EMPLOYEE' : 'APPLICANT';
    const ownerRows: any[] = await db.$queryRawUnsafe(
      `SELECT "deletedAt" FROM ${ownerKind === 'EMPLOYEE' ? '"employees"' : '"applicants"'} WHERE id = $1`, note.ownerId);
    if (!ownerRows.length || ownerRows[0].deletedAt) return { ok: false, reason: 'OWNER_UNAVAILABLE' };
    const subject = await resolveSubject(db, ownerKind, note.ownerId);
    if (subject.status !== 'RESOLVED') return { ok: false, reason: subject.status === 'CONFLICT' ? 'NOTE_TENANT_CONFLICT' : 'OWNER_UNAVAILABLE' };
    if (subject.tenantId !== r.tenantId) return { ok: false, reason: 'NOTE_TENANT_CONFLICT' };
    const attr = await profileNoteAttribution(db, note.id);
    if (!attr || !attr.consistent || attr.tenantId !== r.tenantId) return { ok: false, reason: 'NOTE_TENANT_CONFLICT' };

    const a = await assigneeMayReceive(db, note, r.tenantId, r.assigneeId);
    if (!a.ok) return { ok: false, reason: a.reason };
    return { ok: true, reminder: r, ownerType: ownerKind, ownerId: note.ownerId };
  } catch {
    return { ok: false, reason: 'CHECK_FAILED' };
  }
}
