import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { actor, type Actor, type Tx } from './access';
import { agencyLock, writeParents } from './write-check';
import { hr, requireOne } from './options';
import { namedWrite } from './client';
import { Prisma } from '@prisma/client';
import type { CreateEmployeeDto } from '../employees/dto/create-employee.dto';
import { AGENCY_EDIT_ROLES, assertAgencyEditable, isAgencyEditor } from '../employees/employee-agency-edit';

// Never turn arbitrary DTO keys into SQL identifiers. Each scalar has an explicit
// binding. The only physical enum here is the existing EmployeeStatus.
const fields = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'nationality',
  'dateOfBirth',
  'licenseNumber',
  'licenseCategory',
  'yearsExperience',
  'jobTypeId',
  'agencyId',
  'addressLine1',
  'addressLine2',
  'city',
  'country',
  'postalCode',
  'emergencyContact',
  'emergencyPhone',
  'notes',
  'status',
  'contractStartDate',
  'contractEndDate',
] as const;
const required = new Set([
  'firstName',
  'lastName',
  'email',
  'phone',
  'nationality',
  'dateOfBirth',
  'yearsExperience',
  'addressLine1',
  'city',
  'country',
  'postalCode',
  'status',
]);
const identifier = (name: string) => Prisma.raw('"' + name + '"');
function scalars(dto: Partial<CreateEmployeeDto>) {
  const entries: Record<string, unknown> = {};
  if (dto.tenantId !== undefined) throw new ForbiddenException();
  for (const key of fields) {
    const v = dto[key];
    if (v === undefined) continue;
    if (required.has(key) && (v === null || (typeof v === 'string' && !v.trim())))
      throw new BadRequestException();
    if (v !== null && typeof v !== 'string' && typeof v !== 'number') throw new BadRequestException();
    entries[key] =
      v && ['dateOfBirth', 'contractStartDate', 'contractEndDate'].includes(key) ? new Date(v) : v;
  }
  if (!Object.keys(entries).length) throw new BadRequestException();
  return entries;
}
function bind(k: string, v: unknown) {
  return k === 'status' ? Prisma.sql`${v}::"EmployeeStatus"` : Prisma.sql`${v}`;
}
function one(n: number) {
  if (n !== 1) throw new ConflictException('AO_STALE_ROW');
}

export async function saveEmployee(tx: Tx, u: Actor, dto: Partial<CreateEmployeeDto>, existingId?: string) {
  // Agency roles only update, only the personal and contact fields, and stay
  // scoped to their own agency's canEdit grant even with platform authority.
  const agencyEditor = isAgencyEditor(u.role);
  if (agencyEditor && !existingId) throw new ForbiddenException();
  assertAgencyEditable(u.role, dto);
  const scoped = !u.agencyIsSystem || agencyEditor;
  const data = scalars(dto);
  const id = existingId ?? randomUUID();
  // The JWT strategy derives agencyIsSystem from PlatformAdmin authority.
  // actor() revalidates that authority under locks before any mutation.
  if (scoped) await agencyLock(tx, u, u.agencyId);
  const existing = existingId
    ? requireOne(
        await tx.$queryRaw<any[]>`SELECT "agencyId","tenantId","contractEndDate" FROM employees
 WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
      )
    : null;
  if (existing?.agencyId) await agencyLock(tx, u, existing.agencyId);
  if (scoped) {
    if (existing) {
      const grant = await tx.$queryRaw<any[]>`SELECT id FROM employee_agency_access
       WHERE "agencyId"=${u.agencyId} AND "employeeId"=${id} AND "canEdit" FOR SHARE`;
      if (grant.length !== 1 || ('agencyId' in data && data.agencyId !== existing.agencyId))
        throw new ForbiddenException();
    } else {
      if (data.agencyId !== undefined && data.agencyId !== u.agencyId) throw new ForbiddenException();
      data.agencyId = u.agencyId;
    }
  }
  if (data.agencyId !== undefined && data.agencyId !== null) await agencyLock(tx, u, String(data.agencyId));
  if (data.jobTypeId != null)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_types WHERE id=${data.jobTypeId} AND "deletedAt" IS NULL FOR SHARE`,
    );
  if (data.email) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:employee-email:' + String(data.email).toLowerCase()},0))`;
    if (
      (
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM employees WHERE lower(email)=lower(${data.email}) AND id<>${id} AND "deletedAt" IS NULL LIMIT 1`
      ).length
    )
      throw new ConflictException('EMPLOYEE.EMAIL_UNAVAILABLE');
  }
  await writeParents(tx, u, 'employees', { ...existing, ...data, tenantId: u.tenantId }, data);
  await actor(tx, u, existing ? 'employees:update' : 'employees:create', existing ? [...hr, ...AGENCY_EDIT_ROLES] : hr);
  if (existing) {
    const assignments = Object.entries(data).map(([k, v]) => Prisma.sql`${identifier(k)}=${bind(k, v)}`);
    one(
      await namedWrite('employees', () =>
        tx.$executeRaw(Prisma.sql`UPDATE employees SET ${Prisma.join(assignments)},"updatedAt"=clock_timestamp()
     WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`),
      ),
    );
  } else {
    const prefix = 'E' + new Date().toISOString().slice(0, 7).replace('-', '');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:employee-number:' + prefix},0))`;
    const [serial] = await tx.$queryRaw<
      any[]
    >`SELECT COALESCE(MAX(substring("employeeNumber" FROM 8)::numeric),0)+1 AS n FROM employees
      WHERE "employeeNumber" ~ ${'^' + prefix + '[0-9]+$'}`;
    const row = {
      ...data,
      id,
      employeeNumber: prefix + String(serial.n).padStart(5, '0'),
      tenantId: u.tenantId,
      createdById: u.id,
      source: 'STAFF_CREATED',
      updatedAt: new Date(),
    };
    const keys = Object.keys(row).map(identifier),
      values = Object.entries(row).map(([k, v]) => bind(k, v));
    one(
      await namedWrite('create-employee', () =>
        tx.$executeRaw(
          Prisma.sql`INSERT INTO employees (${Prisma.join(keys)}) VALUES (${Prisma.join(values)})`,
        ),
      ),
    );
    const stages = await tx.$queryRaw<
      any[]
    >`SELECT id FROM stage_templates WHERE "isActive" ORDER BY "order",id FOR SHARE`;
    for (const s of stages)
      one(
        await namedWrite(
          'employee_stages',
          () => tx.$executeRaw`INSERT INTO employee_stages(id,"employeeId","stageId",status,"updatedAt")
      VALUES(${randomUUID()},${id},${s.id},'PENDING',clock_timestamp())`,
        ),
      );
    if (data.agencyId)
      one(
        await namedWrite(
          'employee_agency_access',
          () => tx.$executeRaw`INSERT INTO employee_agency_access
     (id,"employeeId","agencyId","grantedById","canView","canEdit",notes)
     VALUES(${randomUUID()},${id},${data.agencyId},${u.id},true,true,'Auto-granted on employee creation')`,
        ),
      );
  }
  one(
    await namedWrite(
      'audit_logs',
      () => tx.$executeRaw`INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes,"createdAt")
 VALUES(${randomUUID()},${u.id},${u.tenantId},${existing ? 'EMPLOYEE_UPDATED' : 'EMPLOYEE_CREATED'},'Employee',${id},${JSON.stringify({ fields: Object.keys(data) })}::jsonb,clock_timestamp())`,
    ),
  );
  return tx.employee.findFirstOrThrow({
    where: { id, tenantId: u.tenantId, deletedAt: null },
    include: { agency: { select: { id: true, name: true } } },
  });
}
