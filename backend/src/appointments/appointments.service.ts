import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import { DocumentAccessPolicy, documentPrincipal } from '../documents/document-access.policy';
import { bratislavaLocalToInstant } from '../notifications/delivery-policy';
import { tenantAudience } from '../notifications/notification-audience';
import { APPOINTMENT_EXCLUDED_ROLES, appointmentOwnerModule, responsibleMayAct } from './appointment-reminder-eligibility';
import {
  APPOINTMENT_TYPES, AppointmentDisambiguation, AppointmentOwnerType, CancelAppointmentDto, CloseAppointmentDto,
  CreateAppointmentDto, ListAppointmentsQueryDto, UpdateAppointmentDto,
} from './dto/appointment.dto';

/** An appointment may be scheduled at most this far ahead. */
export const MAX_APPOINTMENT_HORIZON_MS = 3 * 366 * 24 * 60 * 60 * 1000;
/** At most this many users are offered as responsible users. */
const MAX_RESPONSIBLE_OPTIONS = 500;
const TZ = 'Europe/Bratislava';

const err = (status: 'bad' | 'conflict' | 'forbidden' | 'notfound', code: string, message: string, params?: Record<string, unknown>) => {
  const body = { code: `APPOINTMENT.${code}`, message, ...(params ? { params } : {}) };
  if (status === 'bad') return new BadRequestException(body);
  if (status === 'conflict') return new ConflictException(body);
  if (status === 'forbidden') return new ForbiddenException(body);
  return new NotFoundException(body);
};
const notFound = () => err('notfound', 'NOT_FOUND', 'Appointment not found');
const changed = () => err('conflict', 'CHANGED', 'The appointment was changed by someone else; reload and try again');

const userSelect = { select: { id: true, firstName: true, lastName: true } };
const personSelect = { select: { id: true, firstName: true, lastName: true, tenantId: true, deletedAt: true } };
const applicantSelect = { select: { id: true, firstName: true, lastName: true, tenantId: true, deletedAt: true, candidateNumber: true } };

type Action = 'read' | 'update';

/**
 * Phase 6 (TW-020 / BD-35) — appointments of candidates / applicants and
 * employees.
 *
 * Every appointment belongs to ONE person (the existing applicant or
 * employee identity — no separate person record) and to that person's
 * tenant. Authorization is decided on every path, scope first:
 *
 *   1. Tenant scope: the person must exist and belong to the caller's
 *      selected tenant (DocumentAccessPolicy.assertCanAttach — the same
 *      owner check as notes and documents; an employee-sharing grant gives
 *      NO appointment access). An appointment whose tenant is not its
 *      person's tenant is "not found". A scope refusal is a 404, so a
 *      foreign id is never confirmed.
 *   2. Capability: the person module's `:read` to see appointments,
 *      (agency-side roles have none: appointments are internal in v1),
 *      `:update` to create, edit, reschedule, reassign, complete or cancel
 *      them (the tenant "System Admin" role holds every capability inside
 *      its tenant, BD-01).
 *   3. Responsible user: an ACTIVE user who is a CURRENT member of the
 *      appointment's tenant with the person module's `:read` there.
 *   4. Writes run in one transaction: the person row FOR SHARE (the order of
 *      a candidate → employee conversion), the appointment FOR UPDATE, the
 *      scope and capability re-decided on the current rows and the caller's
 *      account / membership re-read (revalidateActorInTx).
 *
 * Lifecycle: SCHEDULED → COMPLETED | CANCELLED (no reopening, no
 * recurrence). Nothing is deleted; every change is an appointment event
 * and an audit-log entry (the audit entry never contains the notes text).
 * A create is idempotent per (tenant, creator, client key), and creates of
 * one person are serialized, so a retried or double-submitted create — or
 * two concurrent submissions of the same appointment — make one
 * appointment.
 *
 * Reminder: one optional explicit Europe/Bratislava date and time for the
 * responsible user, at or before the start. A change of the start, the
 * reminder or the responsible user raises `reminderVersion`, so a pending
 * reminder of the old schedule is never sent (the delivery is keyed and
 * re-validated by version — NotificationsService.checkAppointmentReminders).
 *
 * Visa.appointmentDate is never written or synchronised; the person view
 * shows it read-only, identified as coming from the visa record.
 */
@Injectable()
export class AppointmentsService {
  private readonly policy: DocumentAccessPolicy;

  constructor(private readonly prisma: PrismaService) {
    this.policy = new DocumentAccessPolicy(prisma);
  }

  /** Clock (tests may replace it). */
  now: () => Date = () => new Date();

  // ── time ────────────────────────────────────────────────────────────────

  private resolveLocal(prefix: 'TIME' | 'REMINDER_TIME', date: string, time: string, disambiguation?: AppointmentDisambiguation | null): Date {
    const r: any = bratislavaLocalToInstant(date, time);
    if (r.status === 'INVALID') throw err('bad', `${prefix}_INVALID`, 'The date or time is not valid');
    if (r.status === 'NONEXISTENT') {
      throw err('bad', `${prefix}_NONEXISTENT`, 'This time does not exist on that day in Europe/Bratislava (clocks move forward). Choose another time.', { date, time });
    }
    if (r.status === 'AMBIGUOUS') {
      if (disambiguation !== 'EARLIER' && disambiguation !== 'LATER') {
        throw err('bad', `${prefix}_AMBIGUOUS`, 'This time occurs twice on that day in Europe/Bratislava (clocks move back). Choose the earlier or the later occurrence.', {
          date, time, earlier: r.earlier.toISOString(), later: r.later.toISOString(),
        });
      }
      return disambiguation === 'EARLIER' ? r.earlier : r.later;
    }
    return r.instant;
  }

  private resolveStart(date: string, time: string, disambiguation?: AppointmentDisambiguation | null): Date {
    const at = this.resolveLocal('TIME', date, time, disambiguation);
    const now = this.now().getTime();
    if (at.getTime() <= now) throw err('bad', 'TIME_IN_PAST', 'The appointment must be in the future');
    if (at.getTime() - now > MAX_APPOINTMENT_HORIZON_MS) throw err('bad', 'TIME_TOO_FAR', 'The appointment is too far in the future', { maxYears: 3 });
    return at;
  }

  private resolveReminder(date: string | undefined, time: string | undefined, disambiguation?: AppointmentDisambiguation | null): Date | null {
    if (date === undefined && time === undefined) return null;
    if (!date || !time) throw err('bad', 'REMINDER_TIME_INVALID', 'Give both the reminder date and time');
    const at = this.resolveLocal('REMINDER_TIME', date, time, disambiguation);
    if (at.getTime() <= this.now().getTime()) throw err('bad', 'REMINDER_IN_PAST', 'The reminder time must be in the future');
    return at;
  }

  private static assertReminderBeforeStart(reminderAt: Date | null, startsAt: Date) {
    if (reminderAt && reminderAt.getTime() > startsAt.getTime()) {
      throw err('bad', 'REMINDER_AFTER_START', 'The reminder must be at or before the appointment');
    }
  }

  // ── access ──────────────────────────────────────────────────────────────

  private async permissions(caller: any, db: any = this.prisma): Promise<{ has: (p: string) => boolean }> {
    // Agency-side roles: no appointment capability in this release.
    if (APPOINTMENT_EXCLUDED_ROLES.includes(caller?.role)) return { has: () => false };
    // Phase 7A (BD-07): no role-name shortcut — System Admin needs the permission too.
    const eff = await resolveEffectivePermissions(db, caller);
    return { has: (p: string) => eff.has(p) };
  }

  private async assertCapability(caller: any, ownerType: string, action: Action, db: any = this.prisma): Promise<void> {
    if ((await this.permissions(caller, db)).has(`${appointmentOwnerModule(ownerType)}:${action}`)) return;
    throw err('forbidden', 'NOT_PERMITTED', 'You are not permitted to perform this appointment action', { action });
  }

  /** The person's tenant, in the caller's scope (404 otherwise). `lock`: person row FOR SHARE. */
  private async personTenant(caller: any, ownerType: string, ownerId: string, db: any = this.prisma, lock = false, onMissing = () => err('notfound', 'OWNER_NOT_FOUND', 'Person not found')): Promise<string | null> {
    if (!caller?.id) throw new ForbiddenException('Authentication required');
    try {
      const owner = await this.policy.assertCanAttach(documentPrincipal(caller), ownerType === 'EMPLOYEE' ? 'EMPLOYEE' : 'APPLICANT', ownerId, db, lock);
      return owner.tenantId ?? null;
    } catch {
      throw onMissing();
    }
  }

  private static ownerIdOf(a: { ownerType: string; employeeId?: string | null; applicantId?: string | null }): string {
    return (a.ownerType === 'EMPLOYEE' ? a.employeeId : a.applicantId) ?? '';
  }

  /** The appointment, in scope (404) and allowed for `action` (403). */
  private async authorized(caller: any, a: any, action: Action, db: any = this.prisma, lock = false): Promise<void> {
    const tenant = await this.personTenant(caller, a.ownerType, AppointmentsService.ownerIdOf(a), db, lock, notFound);
    if (!tenant || tenant !== a.tenantId) throw notFound();
    await this.assertCapability(caller, a.ownerType, action, db);
  }

  private async assertResponsible(db: any, ownerType: string, tenantId: string, userId: string): Promise<void> {
    const r = await responsibleMayAct(db, ownerType, tenantId, userId);
    if (r.ok) return;
    if (r.reason === 'RESPONSIBLE_INACTIVE') throw err('bad', 'RESPONSIBLE_INVALID', 'Choose an active user as the responsible user');
    throw err('bad', 'RESPONSIBLE_NOT_AUTHORIZED', 'The chosen user cannot see this person and cannot be responsible for the appointment');
  }

  /** `at`: explicit time, so the entries of one change keep their order. */
  private async record(tx: any, caller: any, a: { id: string; tenantId: string }, action: string, version: number, details: Record<string, unknown>, at: Date = new Date()) {
    await tx.appointmentEvent.create({ data: { appointmentId: a.id, action, actorId: caller.id, version, details: details as any, createdAt: at } });
    await tx.auditLog.create({ // @tenant-reviewed: phase6-appointment-audit (person tenant)
      data: {
        userId: caller.id, userEmail: caller.email ?? null, action: `APPOINTMENT_${action}`,
        entity: 'Appointment', entityId: a.id, changes: { version, ...details } as any, tenantId: a.tenantId, createdAt: at,
      },
    });
  }

  // ── presentation ────────────────────────────────────────────────────────

  private include = { responsible: userSelect, createdBy: userSelect, employee: personSelect, applicant: applicantSelect };

  private present(a: any, canEdit: boolean) {
    const person = a.ownerType === 'EMPLOYEE' ? a.employee : a.applicant;
    const reminder = a.reminderAt
      ? {
          at: a.reminderAt, localDate: a.reminderLocalDate, localTime: a.reminderLocalTime, timeZone: a.timeZone,
          state: a.reminderDispatchedVersion != null && a.reminderDispatchedVersion >= a.reminderVersion
            ? (a.reminderSuppressedAt ? 'SUPPRESSED' : 'SENT')
            : (a.status === 'SCHEDULED' ? 'PENDING' : 'NOT_SENT'),
          deliveredAt: a.reminderDeliveredAt, suppressedReason: a.reminderSuppressedReason,
        }
      : null;
    const open = a.status === 'SCHEDULED';
    return {
      id: a.id, ownerType: a.ownerType, ownerId: AppointmentsService.ownerIdOf(a), applicantId: a.applicantId, employeeId: a.employeeId,
      // isCandidate: an applicant that reached the candidate stage (profile route).
      person: person ? { id: person.id, firstName: person.firstName, lastName: person.lastName, isCandidate: a.ownerType === 'APPLICANT' && !!person.candidateNumber } : null,
      type: a.type, typeDetail: a.typeDetail, startsAt: a.startsAt, localDate: a.localDate, localTime: a.localTime, timeZone: a.timeZone,
      location: a.location, notes: a.notes, responsible: a.responsible ?? null, status: a.status, version: a.version, reminder,
      createdBy: a.createdBy ?? null, createdAt: a.createdAt, updatedAt: a.updatedAt,
      completedAt: a.completedAt, completedById: a.completedById, cancelledAt: a.cancelledAt, cancelledById: a.cancelledById,
      cancelReason: a.cancelReason, convertedAt: a.convertedAt,
      overdue: open && new Date(a.startsAt).getTime() <= this.now().getTime(),
      canEdit: open && canEdit,
    };
  }

  private async one(id: string, caller: any) {
    const a = await (this.prisma as any).appointment.findUnique({ where: { id }, include: this.include });
    const perms = await this.permissions(caller);
    return this.present(a, perms.has(`${appointmentOwnerModule(a.ownerType)}:update`));
  }

  // ── reads ───────────────────────────────────────────────────────────────

  types() {
    return { types: [...APPOINTMENT_TYPES], timeZone: TZ };
  }

  async get(id: string, caller: any) {
    const a = await (this.prisma as any).appointment.findUnique({ where: { id } });
    if (!a) throw notFound();
    await this.authorized(caller, a, 'read');
    return this.one(id, caller);
  }

  async history(id: string, caller: any) {
    const a = await (this.prisma as any).appointment.findUnique({ where: { id } });
    if (!a) throw notFound();
    await this.authorized(caller, a, 'read');
    const events = await (this.prisma as any).appointmentEvent.findMany({ where: { appointmentId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const actorIds = [...new Set(events.map((e: any) => e.actorId).filter(Boolean))] as string[];
    const actors = actorIds.length ? await (this.prisma as any).user.findMany({ where: { id: { in: actorIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const byId = new Map(actors.map((u: any) => [u.id, u]));
    return events.map((e: any) => ({
      id: e.id, action: e.action, version: e.version, createdAt: e.createdAt,
      actor: e.actorId ? (byId.get(e.actorId) ?? { id: e.actorId }) : null,
      details: e.details ?? null,
    }));
  }

  /**
   * Appointments of one person's lifecycle (the applicant / candidate and
   * the employee it became), plus the person's visa appointment dates as
   * read-only entries from the visa record.
   */
  async forPerson(ownerType: AppointmentOwnerType, ownerId: string, caller: any) {
    if (ownerType !== 'EMPLOYEE' && ownerType !== 'APPLICANT') throw err('bad', 'OWNER_TYPE_INVALID', 'Invalid person type');
    if (!ownerId) throw err('bad', 'OWNER_REQUIRED', 'A person is required');
    const tenant = await this.personTenant(caller, ownerType, ownerId);
    await this.assertCapability(caller, ownerType, 'read');
    const perms = await this.permissions(caller);
    if (!tenant) return { appointments: [], visaAppointments: [], canCreate: false };
    const rows = await (this.prisma as any).appointment.findMany({
      where: { tenantId: tenant, ...(ownerType === 'EMPLOYEE' ? { employeeId: ownerId } : { applicantId: ownerId }) },
      include: this.include, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    // A converted appointment belongs to the employee now: shown on the
    // candidate profile only to callers who may read that employee.
    const visible = rows.filter((a: any) => {
      const person = a.ownerType === 'EMPLOYEE' ? a.employee : a.applicant;
      return !!person && person.tenantId === a.tenantId && perms.has(`${appointmentOwnerModule(a.ownerType)}:read`);
    });
    let visaAppointments: any[] = [];
    if (perms.has('workflow:read')) {
      const visas = await (this.prisma as any).visa.findMany({ // @tenant-reviewed: phase6-appointment-visa-readonly (person in scope)
        where: { entityType: ownerType, entityId: ownerId, appointmentDate: { not: null }, OR: [{ tenantId: tenant }, { tenantId: null }] },
        select: { id: true, visaType: true, status: true, appointmentDate: true, embassy: true },
        orderBy: { appointmentDate: 'asc' },
      });
      visaAppointments = visas.map((v: any) => ({ source: 'VISA', visaId: v.id, visaType: v.visaType, visaStatus: v.status, appointmentDate: v.appointmentDate, embassy: v.embassy }));
    }
    return {
      appointments: visible.map((a: any) => this.present(a, perms.has(`${appointmentOwnerModule(a.ownerType)}:update`))),
      visaAppointments,
      canCreate: perms.has(`${appointmentOwnerModule(ownerType)}:update`),
    };
  }

  /**
   * The appointment list. Scope is applied BEFORE any filter and before
   * pagination: the caller's selected tenant only, only person types the
   * caller may read, only appointments whose person currently belongs to
   * that tenant. Filters then narrow that set; `total` counts it.
   */
  async list(q: ListAppointmentsQueryDto, caller: any) {
    if (!caller?.id) throw new ForbiddenException('Authentication required');
    const tenant: string | null = (caller?.tenantId ?? '').toString().trim() || null;
    if (!tenant) throw err('bad', 'TENANT_REQUIRED', 'Select an organisation to see appointments');
    const perms = await this.permissions(caller);
    const readable = (['EMPLOYEE', 'APPLICANT'] as const).filter((t) => perms.has(`${appointmentOwnerModule(t)}:read`));
    if (!readable.length) throw err('forbidden', 'NOT_PERMITTED', 'You are not permitted to see appointments', { action: 'read' });
    const page = Math.max(1, Number(q.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 25)));

    const scope = {
      tenantId: tenant,
      OR: readable.map((t) => t === 'EMPLOYEE'
        ? { ownerType: 'EMPLOYEE', employee: { tenantId: tenant } }
        : { ownerType: 'APPLICANT', applicant: { tenantId: tenant } }),
    };
    const filters: any[] = [];
    if (q.ownerType) filters.push({ ownerType: q.ownerType });
    if (q.ownerId) filters.push({ OR: [{ employeeId: q.ownerId }, { applicantId: q.ownerId }] });
    if (q.from) filters.push({ localDate: { gte: q.from } });
    if (q.to) filters.push({ localDate: { lte: q.to } });
    if (q.type) filters.push({ type: q.type });
    if (q.status) filters.push({ status: q.status });
    if (q.responsibleUserId) filters.push({ responsibleUserId: q.responsibleUserId });
    const words = (q.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
    for (const w of words) {
      const name = { OR: [{ firstName: { contains: w, mode: 'insensitive' } }, { lastName: { contains: w, mode: 'insensitive' } }] };
      filters.push({ OR: [{ ownerType: 'EMPLOYEE', employee: name }, { ownerType: 'APPLICANT', applicant: name }] });
    }
    const where = { AND: [scope, ...filters] };
    const db = this.prisma as any;
    const [rows, total] = await Promise.all([
      db.appointment.findMany({ where, include: this.include, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      db.appointment.count({ where }),
    ]);
    return {
      data: rows.map((a: any) => this.present(a, perms.has(`${appointmentOwnerModule(a.ownerType)}:update`))),
      total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Users who may be responsible: for one person (its tenant, its module),
   * or — without a person — every user of the selected tenant who may read
   * a person type the caller can read (list filter).
   */
  async responsibleOptions(caller: any, ownerType?: string, ownerId?: string) {
    let tenant: string | null;
    let modules: string[];
    if (ownerType && ownerId) {
      tenant = await this.personTenant(caller, ownerType, ownerId);
      await this.assertCapability(caller, ownerType, 'read');
      modules = [appointmentOwnerModule(ownerType)];
    } else {
      tenant = (caller?.tenantId ?? '').toString().trim() || null;
      const perms = await this.permissions(caller);
      modules = (['EMPLOYEE', 'APPLICANT'] as const).filter((t) => perms.has(`${appointmentOwnerModule(t)}:read`)).map(appointmentOwnerModule);
      if (!modules.length) throw err('forbidden', 'NOT_PERMITTED', 'You are not permitted to see appointments', { action: 'read' });
    }
    if (!tenant) return [];
    const ids = new Set<string>();
    for (const m of modules) {
      for (const id of await tenantAudience(this.prisma, tenant, { requiredPermission: `${m}:read`, excludeRoles: APPOINTMENT_EXCLUDED_ROLES })) ids.add(id);
    }
    if (!ids.size) return [];
    return (this.prisma as any).user.findMany({
      where: { id: { in: [...ids].slice(0, MAX_RESPONSIBLE_OPTIONS) }, status: 'ACTIVE', deletedAt: null },
      select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
  }

  // ── writes ──────────────────────────────────────────────────────────────

  private static sameRequest(a: any, dto: CreateAppointmentDto, startsAt: Date): boolean {
    return a.ownerType === dto.ownerType && AppointmentsService.ownerIdOf(a) === dto.ownerId && a.type === dto.type
      && new Date(a.startsAt).getTime() === startsAt.getTime() && a.responsibleUserId === dto.responsibleUserId;
  }

  private async replay(tenant: string, caller: any, dto: CreateAppointmentDto, startsAt: Date, db: any = this.prisma): Promise<any | null> {
    if (!dto.idempotencyKey) return null;
    const prior = await db.appointment.findFirst({ where: { tenantId: tenant, createdById: caller.id, idempotencyKey: dto.idempotencyKey } });
    if (!prior) return null;
    if (!AppointmentsService.sameRequest(prior, dto, startsAt)) {
      throw err('conflict', 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different appointment');
    }
    return prior;
  }

  async create(dto: CreateAppointmentDto, caller: any) {
    const ownerType = dto.ownerType;
    if (ownerType !== 'EMPLOYEE' && ownerType !== 'APPLICANT') throw err('bad', 'OWNER_TYPE_INVALID', 'Invalid person type');
    if (!(APPOINTMENT_TYPES as readonly string[]).includes(dto.type)) throw err('bad', 'TYPE_INVALID', 'Choose an appointment type');
    const tenant = await this.personTenant(caller, ownerType, dto.ownerId);
    await this.assertCapability(caller, ownerType, 'update');
    if (!tenant) throw err('bad', 'TENANT_REQUIRED', 'Appointments need a person that belongs to an organisation');
    const live = await (this.prisma as any)[ownerType === 'EMPLOYEE' ? 'employee' : 'applicant'].findUnique({ where: { id: dto.ownerId }, select: { deletedAt: true } });
    if (!live || live.deletedAt) throw err('notfound', 'OWNER_NOT_FOUND', 'Person not found');
    const startsAt = this.resolveStart(dto.date, dto.time, dto.disambiguation);
    const reminderAt = this.resolveReminder(dto.reminderDate, dto.reminderTime, dto.reminderDisambiguation);
    AppointmentsService.assertReminderBeforeStart(reminderAt, startsAt);
    await this.assertResponsible(this.prisma, ownerType, tenant, dto.responsibleUserId);
    const prior = await this.replay(tenant, caller, dto, startsAt);
    if (prior) return this.one(prior.id, caller);

    const text = (v?: string | null) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    let id: string;
    try {
      id = await (this.prisma as any).$transaction(async (tx: any) => {
        // Person FOR SHARE (a concurrent conversion either committed or waits).
        const t2 = await this.personTenant(caller, ownerType, dto.ownerId, tx, true);
        if (t2 !== tenant) throw err('conflict', 'CHANGED', 'The person was changed by another request; reload and try again');
        const cur = await tx[ownerType === 'EMPLOYEE' ? 'employee' : 'applicant'].findUnique({ where: { id: dto.ownerId }, select: { deletedAt: true } });
        if (!cur || cur.deletedAt) throw err('notfound', 'OWNER_NOT_FOUND', 'Person not found');
        await this.assertCapability(caller, ownerType, 'update', tx);
        await revalidateActorInTx(tx, caller, { recordTenantId: tenant });
        // Creates of one person are serialized: a concurrent duplicate
        // submission sees the first appointment.
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'appointment-person:' + dto.ownerId}))`);
        const again = await this.replay(tenant, caller, dto, startsAt, tx);
        if (again) return again.id;
        const dup = await tx.appointment.findFirst({
          where: {
            tenantId: tenant, ownerType, status: 'SCHEDULED', type: dto.type, startsAt,
            ...(ownerType === 'EMPLOYEE' ? { employeeId: dto.ownerId } : { applicantId: dto.ownerId }),
          },
          select: { id: true },
        });
        if (dup) throw err('conflict', 'DUPLICATE', 'This person already has an appointment of this type at this time', { appointmentId: dup.id });
        await this.assertResponsible(tx, ownerType, tenant, dto.responsibleUserId);
        const a = await tx.appointment.create({
          data: {
            tenantId: tenant, ownerType,
            ...(ownerType === 'EMPLOYEE' ? { employeeId: dto.ownerId } : { applicantId: dto.ownerId }),
            type: dto.type, typeDetail: text(dto.typeDetail), startsAt, localDate: dto.date, localTime: dto.time, timeZone: TZ,
            location: text(dto.location), notes: text(dto.notes), responsibleUserId: dto.responsibleUserId,
            status: 'SCHEDULED', version: 1,
            reminderAt, reminderLocalDate: reminderAt ? dto.reminderDate : null, reminderLocalTime: reminderAt ? dto.reminderTime : null,
            reminderVersion: 1, reminderDispatchedVersion: null,
            idempotencyKey: dto.idempotencyKey ?? null, createdById: caller.id,
          },
        });
        await this.record(tx, caller, a, 'CREATED', 1, {
          ownerType, ownerId: dto.ownerId, type: dto.type, localDate: dto.date, localTime: dto.time, startsAt: startsAt.toISOString(),
          responsibleUserId: dto.responsibleUserId, hasLocation: !!a.location, hasNotes: !!a.notes,
          reminder: reminderAt ? { localDate: dto.reminderDate, localTime: dto.reminderTime, at: reminderAt.toISOString() } : null,
        });
        return a.id;
      }, { maxWait: 10_000, timeout: 30_000 });
    } catch (e: any) {
      // Two concurrent requests with one key: the unique index decides; the loser returns the winner.
      if (e?.code === 'P2002' && dto.idempotencyKey) {
        const winner = await this.replay(tenant, caller, dto, startsAt);
        if (winner) return this.one(winner.id, caller);
      }
      throw e;
    }
    return this.one(id, caller);
  }

  /** Run one change of an existing, still SCHEDULED appointment under the locks (see class comment). */
  private async withAppointment<T>(caller: any, id: string, expectedVersion: number | undefined, fn: (tx: any, a: any) => Promise<T>): Promise<T> {
    const a0 = await (this.prisma as any).appointment.findUnique({ where: { id } });
    if (!a0) throw notFound();
    await this.authorized(caller, a0, 'update');
    return (this.prisma as any).$transaction(async (tx: any) => {
      await this.authorized(caller, a0, 'update', tx, true); // person FOR SHARE
      const locked: any[] = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "appointments" WHERE "id" = ${id} FOR UPDATE`);
      if (!locked.length) throw notFound();
      const a = await tx.appointment.findUnique({ where: { id } });
      if (a.ownerType !== a0.ownerType || AppointmentsService.ownerIdOf(a) !== AppointmentsService.ownerIdOf(a0) || a.tenantId !== a0.tenantId) throw changed();
      if (a.status !== 'SCHEDULED') throw err('conflict', 'ALREADY_CLOSED', 'This appointment is already completed or cancelled', { status: a.status });
      if (expectedVersion != null && a.version !== expectedVersion) throw changed();
      await revalidateActorInTx(tx, caller, { recordTenantId: a.tenantId });
      return fn(tx, a);
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  async update(id: string, dto: UpdateAppointmentDto, caller: any) {
    const timeGiven = dto.date !== undefined || dto.time !== undefined;
    if (timeGiven && (!dto.date || !dto.time)) throw err('bad', 'TIME_INVALID', 'Give both the date and the time');
    const reminderGiven = dto.reminderDate !== undefined || dto.reminderTime !== undefined;
    if (reminderGiven && dto.clearReminder) throw err('bad', 'REMINDER_TIME_INVALID', 'Either set or remove the reminder');
    const newStart = timeGiven ? this.resolveStart(dto.date!, dto.time!, dto.disambiguation) : null;
    const newReminder = reminderGiven ? this.resolveReminder(dto.reminderDate, dto.reminderTime, dto.reminderDisambiguation) : null;
    const norm = (v: string | null | undefined) => (v === undefined ? undefined : (typeof v === 'string' && v.trim() ? v.trim() : null));

    await this.withAppointment(caller, id, dto.version, async (tx, a) => {
      const startsAt = newStart ?? new Date(a.startsAt);
      const rescheduled = !!newStart && (newStart.getTime() !== new Date(a.startsAt).getTime() || dto.date !== a.localDate || dto.time !== a.localTime);
      const reassigned = dto.responsibleUserId !== undefined && dto.responsibleUserId !== a.responsibleUserId;
      const oldReminder: Date | null = a.reminderAt ? new Date(a.reminderAt) : null;
      let reminderAt = oldReminder;
      let reminderLocal = { date: a.reminderLocalDate as string | null, time: a.reminderLocalTime as string | null };
      if (dto.clearReminder) { reminderAt = null; reminderLocal = { date: null, time: null }; }
      if (reminderGiven) { reminderAt = newReminder; reminderLocal = { date: dto.reminderDate!, time: dto.reminderTime! }; }
      const reminderChanged = (oldReminder?.getTime() ?? null) !== (reminderAt?.getTime() ?? null)
        || reminderLocal.date !== a.reminderLocalDate || reminderLocal.time !== a.reminderLocalTime;

      const fields: Record<string, unknown> = {};
      const changedFields: string[] = [];
      if (dto.type !== undefined && dto.type !== a.type) { fields.type = dto.type; changedFields.push('type'); }
      for (const f of ['typeDetail', 'location', 'notes'] as const) {
        const v = norm(dto[f] as any);
        if (v !== undefined && v !== a[f]) { fields[f] = v; changedFields.push(f); }
      }
      if (!rescheduled && !reassigned && !reminderChanged && !changedFields.length) throw err('bad', 'NOTHING_TO_CHANGE', 'Nothing to change');
      AppointmentsService.assertReminderBeforeStart(reminderAt, startsAt);
      if (reassigned) await this.assertResponsible(tx, a.ownerType, a.tenantId, dto.responsibleUserId!);

      // Reminder versioning: the start, the reminder time and the recipient
      // define one delivery. A change makes the old one obsolete.
      const reminderData: Record<string, unknown> = {};
      if (rescheduled || reassigned || reminderChanged) {
        const rv = a.reminderVersion + 1;
        reminderData.reminderVersion = rv;
        const oldDispatched = a.reminderDispatchedVersion != null && a.reminderDispatchedVersion >= a.reminderVersion;
        if (!reminderAt) {
          // No reminder: nothing is pending.
          Object.assign(reminderData, { reminderDispatchedVersion: rv, reminderDeliveredAt: null, reminderSuppressedAt: null, reminderSuppressedReason: null });
        } else if (!reminderChanged && oldDispatched && reminderAt.getTime() <= this.now().getTime()) {
          // The (unchanged) reminder was already sent: it is not sent again.
          reminderData.reminderDispatchedVersion = rv;
        } else {
          Object.assign(reminderData, { reminderDeliveredAt: null, reminderSuppressedAt: null, reminderSuppressedReason: null });
        }
      }
      const version = a.version + 1;
      const n = await tx.appointment.updateMany({
        where: { id, version: a.version, status: 'SCHEDULED' },
        data: {
          version, updatedById: caller.id, updatedAt: new Date(),
          ...fields,
          ...(rescheduled ? { startsAt, localDate: dto.date, localTime: dto.time } : {}),
          ...(reassigned ? { responsibleUserId: dto.responsibleUserId } : {}),
          ...(reminderChanged ? { reminderAt, reminderLocalDate: reminderLocal.date, reminderLocalTime: reminderLocal.time } : {}),
          ...reminderData,
        },
      });
      if (n.count !== 1) throw changed();
      const t0 = Date.now();
      if (rescheduled) {
        await this.record(tx, caller, a, 'RESCHEDULED', version, {
          from: { localDate: a.localDate, localTime: a.localTime, startsAt: new Date(a.startsAt).toISOString() },
          to: { localDate: dto.date, localTime: dto.time, startsAt: startsAt.toISOString() },
        }, new Date(t0));
      }
      if (reassigned) await this.record(tx, caller, a, 'REASSIGNED', version, { from: a.responsibleUserId, to: dto.responsibleUserId }, new Date(t0 + 1));
      if (changedFields.length || reminderChanged) {
        await this.record(tx, caller, a, 'UPDATED', version, {
          // Field names only: the notes / location text is never copied into history.
          fields: changedFields,
          ...(fields.type ? { type: { from: a.type, to: fields.type } } : {}),
          ...(reminderChanged ? {
            reminder: {
              from: oldReminder ? { localDate: a.reminderLocalDate, localTime: a.reminderLocalTime, at: oldReminder.toISOString() } : null,
              to: reminderAt ? { localDate: reminderLocal.date, localTime: reminderLocal.time, at: reminderAt.toISOString() } : null,
            },
          } : {}),
        }, new Date(t0 + 2));
      }
    });
    return this.one(id, caller);
  }

  async complete(id: string, dto: CloseAppointmentDto, caller: any) {
    await this.withAppointment(caller, id, dto?.version, async (tx, a) => {
      const at = this.now();
      const n = await tx.appointment.updateMany({
        where: { id, version: a.version, status: 'SCHEDULED' },
        data: { status: 'COMPLETED', completedAt: at, completedById: caller.id, updatedById: caller.id, version: a.version + 1, updatedAt: new Date() },
      });
      if (n.count !== 1) throw changed();
      await this.record(tx, caller, a, 'COMPLETED', a.version + 1, {});
    });
    return this.one(id, caller);
  }

  async cancel(id: string, dto: CancelAppointmentDto, caller: any) {
    const reason = typeof dto?.reason === 'string' && dto.reason.trim() ? dto.reason.trim() : null;
    if (reason && reason.length > 500) throw err('bad', 'REASON_TOO_LONG', 'The reason can have at most 500 characters', { max: 500 });
    await this.withAppointment(caller, id, dto?.version, async (tx, a) => {
      const at = this.now();
      const n = await tx.appointment.updateMany({
        where: { id, version: a.version, status: 'SCHEDULED' },
        data: { status: 'CANCELLED', cancelledAt: at, cancelledById: caller.id, cancelReason: reason, updatedById: caller.id, version: a.version + 1, updatedAt: new Date() },
      });
      if (n.count !== 1) throw changed();
      // A pending reminder of a cancelled appointment is never sent (the
      // delivery requires SCHEDULED, re-checked before the transport).
      await this.record(tx, caller, a, 'CANCELLED', a.version + 1, reason ? { reason } : {});
    });
    return this.one(id, caller);
  }
}

/**
 * Candidate → employee conversion (called inside the conversion
 * transaction, after the applicant row is locked FOR UPDATE). Every
 * appointment of the applicant moves to the employee with its identity,
 * date, time, type, status, responsible user, notes, reminder state and
 * history; `applicantId` is kept as provenance. An appointment stamped with
 * another tenant refuses the whole conversion (nothing is moved across
 * tenants).
 */
export async function lockConversionAppointments(tx: any, applicantId: string, authTenant: string): Promise<string[]> {
  const rows: Array<{ id: string; tenantId: string }> = await tx.$queryRaw(Prisma.sql`
    SELECT "id", "tenantId" FROM "appointments" WHERE "ownerType" = 'APPLICANT' AND "applicantId" = ${applicantId}
     ORDER BY "id" FOR UPDATE`);
  if (rows.some((r) => r.tenantId !== authTenant)) {
    throw new ConflictException({
      code: 'APPOINTMENT.CONVERSION_TENANT_CONFLICT',
      message: 'An appointment of this candidate belongs to another organisation. The conversion was refused; nothing was changed.',
      params: { applicantId },
    });
  }
  return rows.map((r) => r.id);
}

export async function convertAppointmentsInTx(
  tx: any, ids: string[], applicantId: string, employeeId: string, authTenant: string, actor: { id?: string | null; email?: string | null }, at: Date,
): Promise<number> {
  if (!ids.length) return 0;
  const moved: number = await tx.$executeRaw(Prisma.sql`
    UPDATE "appointments"
       SET "ownerType" = 'EMPLOYEE', "employeeId" = ${employeeId}, "convertedAt" = ${at}, "version" = "version" + 1, "updatedAt" = ${at}
     WHERE "id" = ANY(${ids}::text[]) AND "ownerType" = 'APPLICANT' AND "applicantId" = ${applicantId} AND "tenantId" = ${authTenant}`);
  if (moved !== ids.length) {
    throw new ConflictException({ code: 'APPOINTMENT.CHANGED', message: 'The appointments of this candidate changed during the conversion; retry.', params: { applicantId } });
  }
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "appointment_events" ("id", "appointmentId", "action", "actorId", "version", "details", "createdAt")
    SELECT gen_random_uuid()::text, a."id", 'CONVERTED', ${actor?.id ?? null}, a."version",
           jsonb_build_object('applicantId', ${applicantId}::text, 'employeeId', ${employeeId}::text), ${at}
      FROM "appointments" a WHERE a."id" = ANY(${ids}::text[])`);
  return moved;
}
