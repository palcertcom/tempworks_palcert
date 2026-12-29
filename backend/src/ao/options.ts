import {
  validateReminderDays,
  parseStoredReminderDays,
  effectiveReminderDays,
  GLOBAL_REMINDER_DAYS_KEY,
} from '../notifications/delivery-policy';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, actor, owner, Tx } from './access';
import { parent } from './references';
import { APPOINTMENT_TYPES } from '../appointments/dto/appointment.dto';
import { defaults, nextWindow, validateCalendar } from './scheduling';

export type Fields = Record<string, unknown>;
export function exact(d: Fields, keys: string) {
  if (
    !d ||
    typeof d !== 'object' ||
    Array.isArray(d) ||
    Object.keys(d).some((k) => !keys.split(' ').includes(k))
  )
    throw new BadRequestException('Unknown field');
}
export function str(value: unknown, max = 80) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value))
    throw new BadRequestException('Invalid text');
  return value.trim();
}
export function numberIn(value: unknown, min = 0, max = 100000) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new BadRequestException('Invalid number');
  return value;
}
export function yes(value: unknown) {
  if (typeof value !== 'boolean') throw new BadRequestException('Expected boolean');
  return value;
}
export function dateOf(value: unknown) {
  const s = str(value);
  const date = new Date(s);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) ||
    !Number.isFinite(+date) ||
    date.toISOString().slice(0, 19) !== s.slice(0, 19)
  )
    throw new BadRequestException('Expected UTC time');
  return date;
}
export function requireOne<T>(rows: T[]): T {
  if (rows.length !== 1) throw new NotFoundException();
  return rows[0];
}
export const admins = ['System Admin'];
export const hr = ['System Admin', 'HR Manager'];
export const agency = (u: Actor) => ['Agency User', 'Agency Manager'].includes(u.role);
export async function person(tx: Tx, u: Actor, kind: string, id: string, action = 'read') {
  if (!['EMPLOYEE', 'APPLICANT'].includes(kind)) throw new BadRequestException();
  await actor(tx, u, (kind === 'EMPLOYEE' ? 'employees:' : 'applicants:') + action);
  const row = await owner(tx, kind, id, u.tenantId);
  if ((agency(u) || !u.agencyIsSystem) && (!row.agencyId || row.agencyId !== u.agencyId))
    throw new NotFoundException();
  return row;
}
export async function audit(tx: Tx, u: Actor, op: string, subject: string) {
  await tx.$executeRaw`INSERT INTO ao_events (tenant,id,actor,operation,subject,recorded)
 VALUES(${u.tenantId},${randomUUID()}::uuid,${u.id},${op},${subject},clock_timestamp())`;
}
export async function preference(tx: Tx, u: Actor, kind: string, subject = '*') {
  const [p] = await tx.$queryRaw<{ value: any; revision: number }[]>`SELECT value,revision FROM ao_preferences
 WHERE tenant=${u.tenantId} AND kind=${kind} AND subject=${subject} FOR SHARE`;
  return p ?? { value: null, revision: 0 };
}
export async function savePreference(
  tx: Tx,
  u: Actor,
  kind: string,
  subject: string,
  value: unknown,
  previous: number,
) {
  const encoded = JSON.stringify(value);
  const changed =
    previous === 0
      ? await tx.$executeRaw`INSERT INTO ao_preferences(tenant,kind,subject,value,revision) VALUES(${u.tenantId},${kind},${subject},${encoded}::jsonb,1) ON CONFLICT DO NOTHING`
      : await tx.$executeRaw`UPDATE ao_preferences SET value=${encoded}::jsonb, revision=revision+1 WHERE tenant=${u.tenantId} AND kind=${kind} AND subject=${subject} AND revision=${previous}`;
  if (changed !== 1) throw new ConflictException('Reload settings');
  await audit(tx, u, kind, subject);
  return { revision: previous + 1, value };
}
export async function catalog(tx: Tx, u: Actor) {
  const rows = await tx.$queryRaw<
    { kind: string; label: string; code: string; active: boolean; revision: number }[]
  >`SELECT kind,code,label,active,revision FROM ao_catalog WHERE tenant=${u.tenantId} ORDER BY kind,label FOR SHARE`;
  const builtIn = APPOINTMENT_TYPES.filter(
    (code) => !rows.some((r) => r.kind === 'APPOINTMENT' && r.code === code),
  );
  return [
    ...rows,
    ...builtIn.map((code) => ({ kind: 'APPOINTMENT', code, label: code, active: true, revision: 0 })),
  ];
}
export async function configure(tx: Tx, u: Actor, d: Fields) {
  const kind = str(d.kind),
    rev = numberIn(d.revision);
  if (kind === 'JOB' || kind === 'APPOINTMENT') {
    exact(d, 'kind code label active revision');
    const code = str(d.code, 39),
      label = str(d.label, 120),
      active = yes(d.active);
    if (!/^[A-Z][A-Z_]{1,38}$/.test(code)) throw new BadRequestException('Use an uppercase code');
    if (
      (await catalog(tx, u)).some(
        (x) => x.kind === kind && x.code !== code && x.label.toLowerCase() === label.toLowerCase(),
      )
    )
      throw new ConflictException('Duplicate label');
    const n =
      rev === 0
        ? await tx.$executeRaw`INSERT INTO ao_catalog(tenant,kind,code,label,active,revision) VALUES(${u.tenantId},${kind},${code},${label},${active},1) ON CONFLICT DO NOTHING`
        : await tx.$executeRaw`UPDATE ao_catalog SET label=${label},active=${active},revision=revision+1 WHERE tenant=${u.tenantId} AND kind=${kind} AND code=${code} AND revision=${rev}`;
    if (n !== 1) throw new ConflictException('Reload catalog');
    await audit(tx, u, 'CATALOG_' + kind, code);
    return { code, revision: rev + 1 };
  }
  exact(d, 'kind subject value revision');
  const subject = d.subject === undefined ? '*' : str(d.subject);
  let value: unknown;
  if (kind === 'CALENDAR' && subject === '*') {
    const cal = d.value as typeof defaults;
    exact(cal, 'zone from until holidays');
    value = validateCalendar({
      zone: str(cal.zone),
      from: str(cal.from),
      until: str(cal.until),
      holidays: cal.holidays,
    });
  } else if (kind === 'EXPIRY') {
    if (subject !== '*') await parent(tx, u, 'document_procurements.documentTypeId', subject);
    const parsed = validateReminderDays(d.value);
    if (!parsed.ok) throw new BadRequestException('Invalid intervals');
    value = parsed.days;
  } else if (kind === 'RETENTION') {
    if (subject !== '*') await parent(tx, u, 'document_procurements.documentTypeId', subject);
    value = numberIn(d.value, 1, 36500);
  } else if (kind === 'AGENCY' && subject !== '*') {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM agencies WHERE id=${subject} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
    );
    value = yes(d.value);
  } else throw new BadRequestException();
  return savePreference(tx, u, kind, subject, value, rev);
}
export async function schedulePolicy(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'at documentType channel');
  const category = str(d.channel);
  if (!['EMAIL', 'DIGEST', 'IN_APP', 'URGENT', 'SECURITY'].includes(category))
    throw new BadRequestException();
  const cal = (await preference(tx, u, 'CALENDAR')).value ?? defaults;
  const type = str(d.documentType);
  await parent(tx, u, 'document_procurements.documentTypeId', type);
  return {
    sendAt: nextWindow(dateOf(d.at), cal, category as Parameters<typeof nextWindow>[2]),
    ...(await expiryPolicy(tx, u, type)),
  };
}
export async function expiryPolicy(tx: Tx, u: Actor, type: string) {
  const override =
    (await preference(tx, u, 'EXPIRY', type)).value ?? (await preference(tx, u, 'EXPIRY')).value;
  if (override) return { days: override, source: 'COMPANY' };
  const meta = requireOne(
    await tx.$queryRaw<any[]>`SELECT "expiryReminderDays" FROM document_types WHERE id=${type} FOR SHARE`,
  );
  const [stored] = await tx.$queryRaw<
    any[]
  >`SELECT value FROM system_settings WHERE key=${GLOBAL_REMINDER_DAYS_KEY} FOR SHARE`;
  return {
    days: effectiveReminderDays(meta.expiryReminderDays, parseStoredReminderDays(stored?.value)),
    source: 'SYSTEM',
  };
}

// Same fallback as DocumentsService.checkDocTypePermission. Lock the override
// during changes and respect an explicit denial even on an admin session.
export async function checkDocumentRole(tx: Tx, u: Actor, type: string, edit = false) {
  const [permission] = await tx.$queryRaw<
    any[]
  >`SELECT "canView","canEdit" FROM document_type_permissions WHERE "documentTypeId"=${type} AND "roleId"=${u.roleId} FOR SHARE`;
  if (permission && (!permission.canView || (edit && !permission.canEdit))) throw new ForbiddenException();
}
