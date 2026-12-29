import { Body, Controller, ForbiddenException, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AppointmentsService } from '../appointments/appointments.service';
import {
  CreateAppointmentDto,
  UpdateAppointmentDto,
  CloseAppointmentDto,
  CancelAppointmentDto,
} from '../appointments/dto/appointment.dto';
import { ProfileNotesService } from '../profile-notes/profile-notes.service';
import { NoteRemindersService } from '../profile-notes/note-reminders.service';
import {
  CreateNoteReminderDto,
  UpdateNoteReminderDto,
  CloseNoteReminderDto,
  CancelNoteReminderDto,
} from '../profile-notes/dto/note-reminder.dto';
import { StorageService } from '../common/storage/storage.service';
import { AoAccess, Actor, Tx, owner } from './access';
import { writeParents } from './write-check';
import { calendarCommand } from './fence';
import { projectFields } from './legacy-fields';

type Task = 'appointment' | 'profileNoteReminder';
const allowed = (test: unknown) => {
  if (!test) throw new ForbiddenException();
};
const userSelect = { id: true, firstName: true, lastName: true };

// A command uses the normal scheduling service (including validation, policy,
// replay, version checks, history and audit), entirely inside the AO transaction.
// Physical clients lack the legacy synthetic relations. Hydrate the presentation
// fields only after checking the scope of the returned record.
function serviceClient(tx: Tx, u: Actor, task: Task, target?: string) {
  const calendar = task === 'appointment';
  const table = calendar ? 'appointments' : 'profile_note_reminders';
  const event = calendar ? 'appointmentEvent' : 'profileNoteReminderEvent';
  const eventTable = calendar ? 'appointment_events' : 'profile_note_reminder_events';
  const entity = calendar ? 'Appointment' : 'ProfileNoteReminder';
  const model = (tx as any)[task];
  let changedId: string | undefined;
  const person = async (id: string) => {
    const [p] = await tx.$queryRaw<
      any[]
    >`SELECT p.id,p."firstName",p."lastName" FROM users p JOIN tenant_memberships m ON m."userId"=p.id
   WHERE p.id=${id} AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND p."deletedAt" IS NULL FOR SHARE OF p,m`;
    return p ?? null;
  };
  const findUnique = async ({ where, include, select }: any) => {
    const r = await model.findFirst({
      where: { ...where, tenantId: u.tenantId, ...(!calendar ? { privateNoteId: null } : {}) },
      select,
    });
    if (!r || !include) return r;
    const extra: any = { createdBy: await person(r.createdById) };
    if (calendar) {
      await owner(tx, r.ownerType, r.employeeId ?? r.applicantId, u.tenantId);
      extra.responsible = await person(r.responsibleUserId);
      if (r.employeeId)
        extra.employee = await tx.employee.findUnique({ where: { id: r.employeeId }, select: userSelect });
      else
        extra.applicant = await tx.applicant.findUnique({
          where: { id: r.applicantId },
          select: { ...userSelect, candidateNumber: true },
        });
    } else extra.assignee = await person(r.assigneeId);
    return { ...r, ...extra };
  };
  const schedule = {
    findUnique,
    findFirst: (args: any) => model.findFirst({ ...args, where: { ...args.where, tenantId: u.tenantId } }),
    create: async ({ data }: any) => {
      allowed(
        !target &&
          !changedId &&
          data.tenantId === u.tenantId &&
          data.createdById === u.id &&
          data.status === 'SCHEDULED' &&
          data.version === 1,
      );
      await writeParents(tx, u, table, data, data);
      const row = await calendarCommand(tx, task, 'create', { data });
      changedId = row.id;
      return row;
    },
    updateMany: async ({ where, data }: any) => {
      allowed(
        target &&
          !changedId &&
          where.id === target &&
          where.status === 'SCHEDULED' &&
          Number.isInteger(where.version) &&
          data.updatedById === u.id,
      );
      const current = await findUnique({ where });
      if (!current) throw new NotFoundException();
      allowed(
        ![
          'tenantId',
          'createdById',
          'id',
          'ownerType',
          'noteId',
          'employeeId',
          'applicantId',
          'privateNoteId',
        ].some((k) => k in data),
      );
      await writeParents(tx, u, table, { ...current, ...data }, data);
      const result = await calendarCommand(tx, task, 'updateMany', {
        where: { ...where, tenantId: u.tenantId },
        data,
      });
      if (result.count === 1) changedId = target;
      return result;
    },
  };
  const history = {
    create: async ({ data }: any) => {
      allowed(
        changedId && data[calendar ? 'appointmentId' : 'reminderId'] === changedId && data.actorId === u.id,
      );
      await writeParents(tx, u, eventTable, data, data);
      return calendarCommand(tx, event, 'create', { data });
    },
  };
  const audit = {
    create: async ({ data }: any) => {
      allowed(
        changedId &&
          data.entityId === changedId &&
          data.entity === entity &&
          data.userId === u.id &&
          data.tenantId === u.tenantId &&
          data.action.startsWith(calendar ? 'APPOINTMENT_' : 'NOTE_REMINDER_'),
      );
      return calendarCommand(tx, 'auditLog', 'create', { data });
    },
  };
  const client = projectFields(
    new Proxy(
      {},
      {
        get(_, k) {
          if (k === '$transaction') return (fn: any) => fn(client);
          if (k === task) return schedule;
          if (k === event) return history;
          if (k === 'auditLog') return audit;
          const value = (tx as any)[k];
          return typeof value === 'function' ? value.bind(tx) : value;
        },
      },
    ),
  );
  return client;
}

@Controller()
export class CalendarRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private visit(u: Actor, id: string | undefined, work: (svc: AppointmentsService) => Promise<unknown>) {
    return this.access.run(u, true, null, (tx) =>
      work(new AppointmentsService(serviceClient(tx, u, 'appointment', id))),
    );
  }
  private reminder(u: Actor, id: string | undefined, work: (svc: NoteRemindersService) => Promise<unknown>) {
    return this.access.run(u, true, null, (tx) => {
      const db = serviceClient(tx, u, 'profileNoteReminder', id);
      const notes = new ProfileNotesService(db, this.modules.get(StorageService, { strict: false }));
      return work(new NoteRemindersService(db, notes));
    });
  }
  @Post('appointments')
  create(@CurrentUser() u: Actor, @Body() d: CreateAppointmentDto) {
    return this.visit(u, undefined, (s) => s.create(d, u));
  }
  @Patch('appointments/:id')
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateAppointmentDto) {
    return this.visit(u, id, (s) => s.update(id, d, u));
  }
  @Post('appointments/:id/complete')
  complete(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: CloseAppointmentDto) {
    return this.visit(u, id, (s) => s.complete(id, d ?? {}, u));
  }
  @Post('appointments/:id/cancel')
  cancel(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: CancelAppointmentDto) {
    return this.visit(u, id, (s) => s.cancel(id, d ?? {}, u));
  }
  @Post('profile-notes/:noteId/reminders')
  addReminder(@CurrentUser() u: Actor, @Param('noteId') id: string, @Body() d: CreateNoteReminderDto) {
    return this.reminder(u, undefined, (s) => s.create(id, d, u));
  }
  @Patch('profile-notes/reminders/:id')
  editReminder(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateNoteReminderDto) {
    return this.reminder(u, id, (s) => s.update(id, d, u));
  }
  @Post('profile-notes/reminders/:id/complete')
  completeReminder(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: CloseNoteReminderDto) {
    return this.reminder(u, id, (s) => s.complete(id, d ?? {}, u));
  }
  @Post('profile-notes/reminders/:id/cancel')
  cancelReminder(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: CancelNoteReminderDto) {
    return this.reminder(u, id, (s) => s.cancel(id, d ?? {}, u));
  }
}
