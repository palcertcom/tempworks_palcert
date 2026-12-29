import { visibleAlarm } from '../notifications/delivery-policy';
import { pilotLayout } from './pilot-layout';
import { checkDocumentRole } from './options';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { Actor, Tx, actor } from './access';
import {
  agency,
  audit,
  catalog,
  dateOf,
  exact,
  Fields,
  numberIn,
  person,
  preference,
  requireOne,
  str,
} from './options';
import { nextOccurrence } from './scheduling';
import { parent } from './references';
const zone = 'Europe/Bratislava';
export async function enqueue(
  tx: Tx,
  u: Actor,
  kind: string,
  subject: string,
  due: Date,
  days: number | null = null,
  monthly = false,
  end: Date | null = null,
) {
  const id = randomUUID(),
    anchor = DateTime.fromJSDate(due, { zone }).day;
  if (!anchor || (end && end < due)) throw new BadRequestException();
  if (
    (await tx.$executeRaw`INSERT INTO ao_agenda(tenant,id,kind,subject,recipient,due_at,interval_days,monthly,ends_at,anchor_day,active)
 VALUES(${u.tenantId},${id}::uuid,${kind},${subject},${u.id},${due},${days}::int,${monthly},${end},${anchor},true) ON CONFLICT DO NOTHING`) !==
    1
  )
    throw new ConflictException('Existing schedule');
  return { id, due };
}
async function visibleNote(tx: Tx, u: Actor, id: string) {
  if (pilotLayout(tx)) {
    const note = requireOne(await tx.$queryRaw<any[]>`SELECT "ownerType"::text AS kind, "ownerId" AS owner FROM profile_notes
      WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND coalesce("sourceType",'PROFILE')='PROFILE'
      AND ("isPrivate"=false OR "createdById"=${u.id}) FOR SHARE`);
    await person(tx,u,note.kind==='CANDIDATE'?'APPLICANT':note.kind,note.owner);
    return;
  }
  const row = requireOne(
    await tx.$queryRaw<any[]>`SELECT "ownerType"::text AS kind,"ownerId" AS owner FROM profile_notes
 WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND coalesce("sourceType",'PROFILE')='PROFILE'
 UNION ALL SELECT "ownerType","ownerId" FROM private_profile_notes WHERE id=${id} AND "tenantId"=${u.tenantId} AND "authorId"=${u.id} AND "deletedAt" IS NULL AND "sourceType"='PROFILE'`,
  );
  const kind = row.kind === 'CANDIDATE' ? 'APPLICANT' : row.kind;
  await person(tx, u, kind, row.owner);
  const present = await tx.$queryRaw<
    any[]
  >`SELECT id FROM profile_notes WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`;
  if (!present.length)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM private_profile_notes WHERE id=${id} AND "tenantId"=${u.tenantId} AND "authorId"=${u.id} AND "deletedAt" IS NULL FOR SHARE`,
    );
}
export async function reminder(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'note due repeat days end previous previousDue');
  const id = str(d.note),
    due = dateOf(d.due),
    repeat = str(d.repeat);
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'].includes(repeat)) throw new BadRequestException();
  await visibleNote(tx, u, id);
  if (d.previous !== undefined || d.previousDue !== undefined) {
    const previous = str(d.previous),
      old = dateOf(d.previousDue);
    const changed =
      await tx.$executeRaw`UPDATE ao_agenda SET active=false WHERE tenant=${u.tenantId} AND recipient=${u.id} AND kind='NOTE' AND subject=${id} AND id::text=${previous} AND due_at=${old} AND active`;
    if (changed !== 1) throw new ConflictException('Stale occurrence');
    await audit(tx, u, 'RESCHEDULE_NOTE', previous);
  }
  const days =
    repeat === 'CUSTOM' ? numberIn(d.days, 1, 365) : repeat === 'DAILY' ? 1 : repeat === 'WEEKLY' ? 7 : null;
  const result = await enqueue(
    tx,
    u,
    'NOTE',
    id,
    due,
    days,
    repeat === 'MONTHLY',
    d.end ? dateOf(d.end) : null,
  );
  await audit(tx, u, 'SCHEDULE_NOTE', result.id);
  return result;
}
async function eligible(tx: Tx, u: Actor, item: any) {
  if (item.kind === 'NOTE') return visibleNote(tx, u, item.subject);
  if (item.kind === 'APPOINTMENT') {
    const a = requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT "applicantId" FROM appointments WHERE id=${item.subject} AND "tenantId"=${u.tenantId} AND "responsibleUserId"=${u.id} AND status='SCHEDULED' AND "ownerType"='APPLICANT' FOR SHARE`,
    );
    await person(tx, u, 'APPLICANT', a.applicantId);
    return;
  }
  await actor(tx, u, 'documents:read');
  const doc = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT "ownerType","ownerId","documentTypeId" FROM document_procurements WHERE id=${item.subject} AND "tenantId"=${u.tenantId} AND status NOT IN ('RECEIVED','CANCELLED') FOR SHARE`,
  );
  await person(tx, u, doc.ownerType, doc.ownerId);
  await checkDocumentRole(tx, u, doc.documentTypeId);
}
export async function inbox(tx: Tx, u: Actor) {
  const rows = await tx.$queryRaw<
    any[]
  >`SELECT id,subject,kind,due_at,interval_days,monthly,ends_at FROM ao_agenda WHERE tenant=${u.tenantId} AND recipient=${u.id} AND active ORDER BY due_at,id LIMIT 200`;
  const items = [];
  for (const row of rows) {
    try {
      await eligible(tx, u, row);
      items.push({ ...row, due: visibleAlarm(row.due_at, new Date()) });
    } catch (e) {
      if (!(e instanceof ForbiddenException || e instanceof NotFoundException)) throw e;
    }
  }
  return items;
}
export async function handleReminder(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'id due action');
  const action = str(d.action);
  const r = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM ao_agenda WHERE tenant=${u.tenantId} AND id::text=${str(d.id)} AND recipient=${u.id} AND active FOR UPDATE`,
  );
  if (+r.due_at !== +dateOf(d.due)) throw new ConflictException('Stale occurrence');
  if (!['STOP', 'DONE'].includes(action)) throw new BadRequestException();
  let next: Date | null = null;
  if (action === 'DONE') {
    await eligible(tx, u, r);
    if (!visibleAlarm(r.due_at, new Date())) throw new ConflictException('Not due');
    next = nextOccurrence(r.due_at, r.interval_days, r.monthly, r.anchor_day, zone);
    if (next && r.ends_at && next > r.ends_at) next = null;
  }
  await tx.$executeRaw`UPDATE ao_agenda SET active=${!!next},due_at=${next ?? r.due_at} WHERE tenant=${u.tenantId} AND id=${r.id}::uuid`;
  await audit(tx, u, action, r.id);
  return { next };
}
export async function appointments(tx: Tx, u: Actor, applicant: string) {
  if (agency(u)) {
    if (!u.agencyId || (await preference(tx, u, 'AGENCY', u.agencyId)).value !== true)
      throw new ForbiddenException();
  }
  await person(tx, u, 'APPLICANT', applicant);
  return tx.$queryRaw`SELECT id,type,"startsAt",status FROM appointments WHERE "tenantId"=${u.tenantId} AND "ownerType"='APPLICANT' AND "applicantId"=${applicant} ORDER BY "startsAt" DESC`;
}
export async function appointment(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'applicant type at key');
  const applicant = str(d.applicant),
    type = str(d.type),
    key = str(d.key, 100),
    date = dateOf(d.at);
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(key) || +date <= Date.now()) throw new BadRequestException();
  await person(tx, u, 'APPLICANT', applicant, 'update');
  await actor(tx, u, 'applicants:read');
  await parent(tx, u, 'appointments.responsibleUserId', u.id);
  if (!(await catalog(tx, u)).some((t) => t.kind === 'APPOINTMENT' && t.active && t.code === type))
    throw new NotFoundException();
  const id = randomUUID(),
    at = DateTime.fromJSDate(date, { zone }),
    notice = at.minus({ hours: 24 });
  if (
    (await tx.$executeRaw`INSERT INTO appointments(id,"tenantId","ownerType","applicantId",type,"startsAt","localDate","localTime","responsibleUserId","createdById","idempotencyKey","updatedAt","reminderAt","reminderLocalDate","reminderLocalTime")
 VALUES(${id},${u.tenantId},'APPLICANT',${applicant},${type},${date},${at.toISODate()},${at.toFormat('HH:mm')},${u.id},${u.id},${key},now(),${notice.toJSDate()},${notice.toISODate()},${notice.toFormat('HH:mm')}) ON CONFLICT DO NOTHING`) !==
    1
  )
    throw new ConflictException();
  await tx.$executeRaw`INSERT INTO appointment_events(id,"appointmentId",action,"actorId",version) VALUES(${randomUUID()},${id},'CREATED',${u.id},1)`;
  await enqueue(tx, u, 'APPOINTMENT', id, notice.toJSDate());
  await audit(tx, u, 'APPOINTMENT', id);
  return { id, reminderAt: notice.toJSDate() };
}
