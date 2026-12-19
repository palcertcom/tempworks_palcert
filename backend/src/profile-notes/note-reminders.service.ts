import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import { bratislavaLocalToInstant } from '../notifications/delivery-policy';
import { tenantAudience } from '../notifications/notification-audience';
import { mayReadNote, noteAdminTenants } from './note-access.policy';
import { assigneeMayReceive, noteOwnerModule } from './note-reminder-eligibility';
import { ProfileNotesService } from './profile-notes.service';
import { NOTE_OWNERS, NoteOwner } from './dto/profile-note.dto';
import {
  CancelNoteReminderDto, CloseNoteReminderDto, CreateNoteReminderDto, ReminderDisambiguation, UpdateNoteReminderDto,
} from './dto/note-reminder.dto';

/** At most this many SCHEDULED reminders per note. */
export const MAX_SCHEDULED_REMINDERS_PER_NOTE = 20;
/** A reminder may be scheduled at most this far ahead. */
export const MAX_REMINDER_HORIZON_MS = 3 * 366 * 24 * 60 * 60 * 1000;
/** At most this many users are offered as assignees. */
const MAX_ASSIGNEE_OPTIONS = 500;

const err = (status: 'bad' | 'conflict' | 'forbidden' | 'notfound', code: string, message: string, params?: Record<string, unknown>) => {
  const body = { code: `NOTE_REMINDER.${code}`, message, ...(params ? { params } : {}) };
  if (status === 'bad') return new BadRequestException(body);
  if (status === 'conflict') return new ConflictException(body);
  if (status === 'forbidden') return new ForbiddenException(body);
  return new NotFoundException(body);
};
const reminderNotFound = () => err('notfound', 'NOT_FOUND', 'Reminder not found');

const userSelect = { select: { id: true, firstName: true, lastName: true } };

type Mode = 'manage' | 'complete';

/**
 * Phase 6 (TW-019 / BD-34) — note reminders.
 *
 * One assignee per reminder, one Europe/Bratislava date and time, no
 * recurrence. A reminder belongs to its note: it is visible exactly to the
 * users who may read the note (canonical note policy: tenant scope, the
 * owner module's `:read`, privacy), and follows the note through a
 * lifecycle conversion (the note keeps its id).
 *
 *   create                 read the note + the owner module's `:update`;
 *   reschedule / reassign  read the note + `:update` + (creator of the
 *   / cancel               reminder, or System Admin of the owning tenant);
 *   complete               read the note + `:read` + (assignee, creator or
 *                          owning-tenant admin);
 *   list / history         read the note.
 * The assignee must be an ACTIVE member of the note's tenant with the owner
 * module's `:read` there and must be able to read the note (a private note:
 * its author or an owning-tenant admin). Every mutation runs in one
 * transaction with the owner row FOR SHARE, the note FOR SHARE and the
 * reminder FOR UPDATE (the conversion's order), re-decides the note access
 * and re-reads the caller's account / membership (REV-061). Nothing is
 * deleted: completion and cancellation are states; every change is recorded
 * in the reminder history and the audit log. Delivery (once per version,
 * preference-aware, suppressed when no longer eligible) is the
 * notification engine's (NotificationsService.checkNoteReminders).
 */
@Injectable()
export class NoteRemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notes: ProfileNotesService,
  ) {}

  /** Clock (tests may replace it). */
  now: () => Date = () => new Date();

  // ── time ────────────────────────────────────────────────────────────────

  resolveTime(date: string, time: string, disambiguation?: ReminderDisambiguation | null): Date {
    const r: any = bratislavaLocalToInstant(date, time);
    if (r.status === 'INVALID') throw err('bad', 'TIME_INVALID', 'The reminder date or time is not valid');
    if (r.status === 'NONEXISTENT') {
      throw err('bad', 'TIME_NONEXISTENT', 'This time does not exist on that day in Europe/Bratislava (clocks move forward). Choose another time.', { date, time });
    }
    let at: Date;
    if (r.status === 'AMBIGUOUS') {
      if (disambiguation !== 'EARLIER' && disambiguation !== 'LATER') {
        throw err('bad', 'TIME_AMBIGUOUS', 'This time occurs twice on that day in Europe/Bratislava (clocks move back). Choose the earlier or the later occurrence.', {
          date, time, earlier: r.earlier.toISOString(), later: r.later.toISOString(),
        });
      }
      at = disambiguation === 'EARLIER' ? r.earlier : r.later;
    } else {
      at = r.instant;
    }
    const now = this.now();
    if (at.getTime() <= now.getTime()) throw err('bad', 'TIME_IN_PAST', 'The reminder time must be in the future');
    if (at.getTime() - now.getTime() > MAX_REMINDER_HORIZON_MS) throw err('bad', 'TIME_TOO_FAR', 'The reminder time is too far in the future', { maxYears: 3 });
    return at;
  }

  // ── access ──────────────────────────────────────────────────────────────

  /** The note, readable by the caller (404 NOTE_REMINDER.NOT_FOUND otherwise, when `asReminder`). */
  private async readableNote(caller: any, noteId: string, db: any = this.prisma, asReminder = false): Promise<any> {
    try {
      return await this.notes.liveNoteFor(caller, noteId, 'read', db);
    } catch (e) {
      if (asReminder && e instanceof NotFoundException) throw reminderNotFound();
      throw e;
    }
  }

  private async assertMayAct(caller: any, r: any, note: any, mode: Mode, db: any): Promise<void> {
    await this.notes.assertCapability(caller, note.ownerType, mode === 'manage' ? 'update' : 'read', db);
    const admin = (await noteAdminTenants(db, caller.id)).includes(r.tenantId);
    const allowed = mode === 'manage'
      ? admin || r.createdById === caller.id
      : admin || r.createdById === caller.id || r.assigneeId === caller.id;
    if (!allowed) {
      throw err('forbidden', 'NOT_PERMITTED', mode === 'manage'
        ? 'Only the creator of this reminder or an administrator of the owning organisation can change it'
        : 'Only the assignee, the creator or an administrator of the owning organisation can complete this reminder');
    }
  }

  private async assertAssignee(db: any, note: any, tenantId: string, assigneeId: string): Promise<void> {
    if (!assigneeId || typeof assigneeId !== 'string') throw err('bad', 'ASSIGNEE_INVALID', 'Choose an active user as the assignee');
    const a = await assigneeMayReceive(db, note, tenantId, assigneeId);
    if (a.ok) return;
    if (a.reason === 'ASSIGNEE_INACTIVE') throw err('bad', 'ASSIGNEE_INVALID', 'Choose an active user as the assignee');
    throw err('bad', 'ASSIGNEE_NOT_AUTHORIZED', 'The chosen user cannot see this note and cannot be assigned the reminder');
  }

  /** Lock owner (FOR SHARE) → note (FOR SHARE), re-check the note on current rows. */
  private async lockNote(tx: any, caller: any, pre: any): Promise<any> {
    const ownerTable = Prisma.raw(pre.ownerType === 'EMPLOYEE' ? '"employees"' : '"applicants"');
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM ${ownerTable} WHERE "id" = ${pre.ownerId} FOR SHARE`);
    const live: any[] = await tx.$queryRaw(Prisma.sql`SELECT "ownerType", "ownerId" FROM "profile_notes" WHERE "id" = ${pre.id} AND "deletedAt" IS NULL FOR SHARE`);
    if (!live.length) throw reminderNotFound();
    if (live[0].ownerType !== pre.ownerType || live[0].ownerId !== pre.ownerId) {
      throw err('conflict', 'CHANGED', 'The note was changed by another request; reload and try again');
    }
    const note = await this.readableNote(caller, pre.id, tx, true);
    if (note.__ownerTenant !== pre.__ownerTenant) throw err('conflict', 'CHANGED', 'The note was changed by another request; reload and try again');
    return note;
  }

  /** `at`: explicit time, so two entries of one change keep their order. */
  private async record(tx: any, caller: any, r: { id: string; tenantId: string }, action: string, version: number, details: Record<string, unknown>, at: Date = new Date()) {
    await tx.profileNoteReminderEvent.create({ data: { reminderId: r.id, action, actorId: caller.id, version, details: details as any, createdAt: at } });
    await tx.auditLog.create({ // @tenant-reviewed: phase6-note-reminder-audit (note owner tenant)
      data: {
        userId: caller.id, userEmail: caller.email ?? null, action: `NOTE_REMINDER_${action}`,
        entity: 'ProfileNoteReminder', entityId: r.id, changes: { version, ...details } as any, tenantId: r.tenantId, createdAt: at,
      },
    });
  }

  // ── presentation ────────────────────────────────────────────────────────

  private present(r: any, caller: any, adminTenants: readonly string[]) {
    const now = this.now();
    const admin = adminTenants.includes(r.tenantId);
    const open = r.status === 'SCHEDULED';
    return {
      id: r.id, noteId: r.noteId, status: r.status, version: r.version,
      remindAt: r.remindAt, localDate: r.localDate, localTime: r.localTime, timeZone: r.timeZone,
      assignee: r.assignee ?? null, createdBy: r.createdBy ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt,
      deliveredAt: r.deliveredAt, suppressedAt: r.suppressedAt, suppressedReason: r.suppressedReason,
      completedAt: r.completedAt, completedById: r.completedById, cancelledAt: r.cancelledAt, cancelledById: r.cancelledById, cancelReason: r.cancelReason,
      overdue: open && new Date(r.remindAt).getTime() <= now.getTime(),
      canManage: open && (admin || r.createdById === caller.id),
      canComplete: open && (admin || r.createdById === caller.id || r.assigneeId === caller.id),
    };
  }

  private include = { assignee: userSelect, createdBy: userSelect };

  // ── reads ───────────────────────────────────────────────────────────────

  async listForNote(noteId: string, caller: any) {
    const note = await this.readableNote(caller, noteId);
    const rows = await (this.prisma as any).profileNoteReminder.findMany({
      where: { noteId, tenantId: note.__ownerTenant ?? '__none__' },
      include: this.include, orderBy: [{ remindAt: 'asc' }, { id: 'asc' }],
    });
    const admin = await noteAdminTenants(this.prisma, caller.id);
    return rows.map((r: any) => this.present(r, caller, admin));
  }

  /** Reminders of every note of one profile the caller may read (unified lifecycle view). */
  async listForOwner(ownerType: NoteOwner, ownerId: string, caller: any) {
    if (!NOTE_OWNERS.includes(ownerType)) throw new BadRequestException('invalid ownerType');
    const visible = (await this.notes.listByOwner(ownerType, ownerId, caller)).filter((n: any) => !n.legacyStageNote);
    if (!visible.length) return [];
    const tenantOf = new Map<string, string | null>(visible.map((n: any) => [n.id, n.tenantId ?? null]));
    const rows = await (this.prisma as any).profileNoteReminder.findMany({
      where: { noteId: { in: [...tenantOf.keys()] } },
      include: this.include, orderBy: [{ remindAt: 'asc' }, { id: 'asc' }],
    });
    const admin = await noteAdminTenants(this.prisma, caller.id);
    return rows.filter((r: any) => tenantOf.get(r.noteId) === r.tenantId).map((r: any) => this.present(r, caller, admin));
  }

  async history(id: string, caller: any) {
    const r = await (this.prisma as any).profileNoteReminder.findUnique({ where: { id } });
    if (!r) throw reminderNotFound();
    const note = await this.readableNote(caller, r.noteId, this.prisma, true);
    if (note.__ownerTenant !== r.tenantId) throw reminderNotFound();
    const events = await (this.prisma as any).profileNoteReminderEvent.findMany({ where: { reminderId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const actorIds = [...new Set(events.map((e: any) => e.actorId).filter(Boolean))] as string[];
    const actors = actorIds.length ? await (this.prisma as any).user.findMany({ where: { id: { in: actorIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const byId = new Map(actors.map((a: any) => [a.id, a]));
    return events.map((e: any) => ({
      id: e.id, action: e.action, version: e.version, createdAt: e.createdAt,
      actor: e.actorId ? (byId.get(e.actorId) ?? { id: e.actorId }) : null,
      details: e.details ?? null,
    }));
  }

  /** Users who may be assigned a reminder on this note (caller: may create one). */
  async assignees(noteId: string, caller: any) {
    const note = await this.readableNote(caller, noteId);
    await this.notes.assertCapability(caller, note.ownerType, 'update');
    const tenantId = note.__ownerTenant;
    if (!tenantId) return [];
    const ids = (await tenantAudience(this.prisma, tenantId, { requiredPermission: `${noteOwnerModule(note.ownerType)}:read` })).slice(0, MAX_ASSIGNEE_OPTIONS);
    if (!ids.length) return [];
    const users = await (this.prisma as any).user.findMany({
      where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
      select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    if (!note.isPrivate) return users;
    const out: any[] = [];
    for (const u of users) if (mayReadNote({ ...note, tenantId }, u.id, await noteAdminTenants(this.prisma, u.id))) out.push(u);
    return out;
  }

  // ── writes ──────────────────────────────────────────────────────────────

  async create(noteId: string, dto: CreateNoteReminderDto, caller: any) {
    const pre = await this.readableNote(caller, noteId);
    await this.notes.assertCapability(caller, pre.ownerType, 'update');
    const tenantId: string | null = pre.__ownerTenant ?? null;
    if (!tenantId) throw err('bad', 'TENANT_REQUIRED', 'Reminders need a profile that belongs to an organisation');
    const remindAt = this.resolveTime(dto.date, dto.time, dto.disambiguation);
    await this.assertAssignee(this.prisma, pre, tenantId, dto.assigneeId);
    const created = await (this.prisma as any).$transaction(async (tx: any) => {
      const note = await this.lockNote(tx, caller, pre);
      await this.notes.assertCapability(caller, note.ownerType, 'update', tx);
      await revalidateActorInTx(tx, caller, { recordTenantId: tenantId });
      const open: any[] = await tx.$queryRaw(Prisma.sql`SELECT count(*)::int AS n FROM "profile_note_reminders" WHERE "noteId" = ${noteId} AND "status" = 'SCHEDULED'`);
      if ((open[0]?.n ?? 0) >= MAX_SCHEDULED_REMINDERS_PER_NOTE) {
        throw err('conflict', 'TOO_MANY', 'This note already has the maximum number of open reminders', { max: MAX_SCHEDULED_REMINDERS_PER_NOTE });
      }
      await this.assertAssignee(tx, note, tenantId, dto.assigneeId);
      const r = await tx.profileNoteReminder.create({
        data: {
          noteId, tenantId, assigneeId: dto.assigneeId, remindAt, localDate: dto.date, localTime: dto.time,
          timeZone: 'Europe/Bratislava', status: 'SCHEDULED', version: 1, createdById: caller.id,
        },
      });
      await this.record(tx, caller, r, 'CREATED', 1, { assigneeId: dto.assigneeId, localDate: dto.date, localTime: dto.time, remindAt: remindAt.toISOString() });
      return r;
    }, { maxWait: 10_000, timeout: 30_000 });
    return this.one(created.id, caller);
  }

  private async one(id: string, caller: any) {
    const r = await (this.prisma as any).profileNoteReminder.findUnique({ where: { id }, include: this.include });
    return this.present(r, caller, await noteAdminTenants(this.prisma, caller.id));
  }

  /** Run one change of an existing, still SCHEDULED reminder under the locks (see class comment). */
  private async withReminder<T>(caller: any, id: string, mode: Mode, expectedVersion: number | undefined, fn: (tx: any, r: any, note: any) => Promise<T>): Promise<T> {
    const r0 = await (this.prisma as any).profileNoteReminder.findUnique({ where: { id } });
    if (!r0) throw reminderNotFound();
    const pre = await this.readableNote(caller, r0.noteId, this.prisma, true);
    if (pre.__ownerTenant !== r0.tenantId) throw reminderNotFound();
    await this.assertMayAct(caller, r0, pre, mode, this.prisma);
    return (this.prisma as any).$transaction(async (tx: any) => {
      const note = await this.lockNote(tx, caller, pre);
      const locked: any[] = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "profile_note_reminders" WHERE "id" = ${id} FOR UPDATE`);
      if (!locked.length) throw reminderNotFound();
      const r = await tx.profileNoteReminder.findUnique({ where: { id } });
      if (r.noteId !== pre.id || r.tenantId !== note.__ownerTenant) throw reminderNotFound();
      if (r.status !== 'SCHEDULED') throw err('conflict', 'ALREADY_CLOSED', 'This reminder is already completed or cancelled', { status: r.status });
      if (expectedVersion != null && r.version !== expectedVersion) throw err('conflict', 'CHANGED', 'The reminder was changed by someone else; reload and try again');
      await this.assertMayAct(caller, r, note, mode, tx);
      await revalidateActorInTx(tx, caller, { recordTenantId: r.tenantId });
      return fn(tx, r, note);
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  async update(id: string, dto: UpdateNoteReminderDto, caller: any) {
    const timeGiven = dto.date !== undefined || dto.time !== undefined;
    if (timeGiven && (!dto.date || !dto.time)) throw err('bad', 'TIME_INVALID', 'Give both the date and the time');
    if (!timeGiven && dto.assigneeId === undefined) throw err('bad', 'NOTHING_TO_CHANGE', 'Nothing to change');
    const remindAt = timeGiven ? this.resolveTime(dto.date!, dto.time!, dto.disambiguation) : null;
    await this.withReminder(caller, id, 'manage', dto.version, async (tx, r, note) => {
      const rescheduled = !!remindAt && (remindAt.getTime() !== new Date(r.remindAt).getTime() || dto.date !== r.localDate || dto.time !== r.localTime);
      const reassigned = dto.assigneeId !== undefined && dto.assigneeId !== r.assigneeId;
      if (!rescheduled && !reassigned) throw err('bad', 'NOTHING_TO_CHANGE', 'Nothing to change');
      if (reassigned) await this.assertAssignee(tx, note, r.tenantId, dto.assigneeId!);
      const version = r.version + 1;
      const n = await tx.profileNoteReminder.updateMany({
        where: { id, version: r.version, status: 'SCHEDULED' },
        data: {
          version, updatedById: caller.id,
          ...(rescheduled ? { remindAt, localDate: dto.date, localTime: dto.time } : {}),
          ...(reassigned ? { assigneeId: dto.assigneeId } : {}),
          // A new version is a new delivery: its outcome is not known yet.
          deliveredAt: null, suppressedAt: null, suppressedReason: null,
        },
      });
      if (n.count !== 1) throw err('conflict', 'CHANGED', 'The reminder was changed by someone else; reload and try again');
      const t0 = Date.now();
      if (rescheduled) {
        await this.record(tx, caller, r, 'RESCHEDULED', version, {
          from: { localDate: r.localDate, localTime: r.localTime, remindAt: new Date(r.remindAt).toISOString() },
          to: { localDate: dto.date, localTime: dto.time, remindAt: remindAt!.toISOString() },
        }, new Date(t0));
      }
      if (reassigned) await this.record(tx, caller, r, 'REASSIGNED', version, { from: r.assigneeId, to: dto.assigneeId }, new Date(t0 + 1));
    });
    return this.one(id, caller);
  }

  async complete(id: string, dto: CloseNoteReminderDto, caller: any) {
    await this.withReminder(caller, id, 'complete', dto?.version, async (tx, r) => {
      const at = this.now();
      const n = await tx.profileNoteReminder.updateMany({
        where: { id, version: r.version, status: 'SCHEDULED' },
        data: { status: 'COMPLETED', completedAt: at, completedById: caller.id, updatedById: caller.id },
      });
      if (n.count !== 1) throw err('conflict', 'CHANGED', 'The reminder was changed by someone else; reload and try again');
      await this.record(tx, caller, r, 'COMPLETED', r.version, {});
    });
    return this.one(id, caller);
  }

  async cancel(id: string, dto: CancelNoteReminderDto, caller: any) {
    const reason = typeof dto?.reason === 'string' && dto.reason.trim() ? dto.reason.trim() : null;
    if (reason && reason.length > 500) throw err('bad', 'REASON_TOO_LONG', 'The reason can have at most 500 characters', { max: 500 });
    await this.withReminder(caller, id, 'manage', dto?.version, async (tx, r) => {
      const at = this.now();
      const n = await tx.profileNoteReminder.updateMany({
        where: { id, version: r.version, status: 'SCHEDULED' },
        data: { status: 'CANCELLED', cancelledAt: at, cancelledById: caller.id, cancelReason: reason, updatedById: caller.id },
      });
      if (n.count !== 1) throw err('conflict', 'CHANGED', 'The reminder was changed by someone else; reload and try again');
      await this.record(tx, caller, r, 'CANCELLED', r.version, reason ? { reason } : {});
    });
    return this.one(id, caller);
  }
}
