import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, Tx, owner } from './access';
import { agencyLock, writeParents } from './write-check';
import { agency, audit, requireOne, str } from './options';
import { namedWrite } from './client';
import { applicantCommand } from './fence';
import { day } from './contract-dates';
export const recruiting = ['System Admin', 'HR Manager', 'Recruiter'];
export const agencyUsers = ['Agency User', 'Agency Manager'];
export const editing = [...recruiting, ...agencyUsers];
export const pending = {
  approvalStatus: 'PENDING_APPROVAL',
  approvedById: null,
  approvedAt: null,
  rejectionReason: null,
};

export async function applicant(tx: Tx, u: Actor, id: string) {
  const a = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM applicants WHERE id=${id} AND "deletedAt" IS NULL AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR UPDATE`,
  );
  await owner(tx, 'APPLICANT', id, u.tenantId);
  if ((agency(u) || !u.agencyIsSystem) && a.agencyId !== u.agencyId) throw new NotFoundException();
  if (a.agencyId) await agencyLock(tx, u, a.agencyId);
  return a;
}
async function number(tx: Tx, prefix: 'A' | 'C') {
  const now = new Date(),
    year = now.getUTCFullYear(),
    month = now.getUTCMonth() + 1;
  const stem = prefix + year + String(month).padStart(2, '0');
  const [serial] = await namedWrite(
    'identifier_sequences',
    () =>
      tx.$queryRaw<
        any[]
      >`INSERT INTO identifier_sequences(id,prefix,year,month,"current") VALUES (${randomUUID()},${prefix},${year},${month},COALESCE((SELECT MAX(substring(code FROM 8)::int) FROM (SELECT CASE WHEN ${prefix}='A' THEN "leadNumber" ELSE "candidateNumber" END AS code FROM applicants) AS codes WHERE code ~ ${'^' + stem + '[0-9]+$'}),0)+1) ON CONFLICT (prefix,year,month) DO UPDATE SET "current"=GREATEST(identifier_sequences."current"+1,excluded."current") RETURNING "current"`,
  );
  return stem + String(serial.current).padStart(5, '0');
}
export async function patchApplicant(tx: Tx, u: Actor, a: any, data: any, action: string) {
  if (!Object.keys(data).length) throw new BadRequestException();
  const key = { id: a.id, tenantId: a.tenantId, agencyId: a.agencyId, deletedAt: null };
  const row = await applicantCommand(tx, u, a.id, 'update', { where: key, data });
  await audit(tx, u, action, a.id);
  return row;
}
export async function saveApplicant(tx: Tx, u: Actor, d: any, id?: string) {
  const old = id ? await applicant(tx, u, id) : null;
  const { tenantId, tier, ...data } = d;
  if (tenantId !== undefined && tenantId !== u.tenantId) throw new ForbiddenException();
  if (old?.convertedToEmployeeId) throw new ConflictException();
  if (!u.agencyIsSystem || agency(u)) {
    if (data.agencyId !== undefined && data.agencyId !== u.agencyId) throw new ForbiddenException();
    if (!id) data.agencyId = u.agencyId;
  }
  if (id && data.agencyId !== undefined && old.agencyId !== data.agencyId)
    throw new BadRequestException('Use agency reassignment');
  if (data.agencyId) await agencyLock(tx, u, data.agencyId);
  if (data.jobTypeId != null)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_types WHERE id=${data.jobTypeId} AND "deletedAt" IS NULL AND "isActive" FOR SHARE`,
    );
  if (data.jobAdId != null)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_ads WHERE id=${data.jobAdId} AND "deletedAt" IS NULL AND "tenantId"=${u.tenantId} FOR SHARE`,
    );
  for (const k of ['firstName', 'lastName', 'email', 'phone']) if (k in data) data[k] = str(data[k], 320);
  for (const k of [
    'status',
    'hasDrivingLicense',
    'hasNationalInsurance',
    'hasWorkAuthorization',
    'willingToRelocate',
  ])
    if (data[k] === null) throw new BadRequestException();
  for (const k of ['dateOfBirth', 'workAuthorizationExpiry', 'preferredStartDate'])
    if (data[k] != null) data[k] = day(data[k]);
  // Repeated applications can share a contact address. Only an edit
  // changing the address is subject to the existing conflict check.
  if (old && data.email && data.email !== old.email) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:applicant-email:' + data.email.toLowerCase()},0))`;
    const [used] = await tx.$queryRaw<
      any[]
    >`SELECT id FROM applicants WHERE email=${data.email} AND id<>${old.id} FOR SHARE`;
    if (used)
      throw new ConflictException({ code: 'APPLICANT.EMAIL_IN_USE', message: 'Email already in use' });
  }
  if (old) {
    if (agency(u)) Object.assign(data, pending);
    return patchApplicant(tx, u, old, data, 'APPLICANT_UPDATE');
  }
  if (tier !== undefined && !['CANDIDATE', 'LEAD'].includes(tier)) throw new BadRequestException();
  const key = randomUUID();
  Object.assign(data, {
    id: key,
    createdById: u.id,
    tenantId: u.tenantId,
    source: 'STAFF_CREATED',
    tier: tier ?? 'LEAD',
    leadNumber: await number(tx, 'A'),
    approvalStatus: agency(u) ? 'PENDING_APPROVAL' : 'APPROVED',
    citizenship: d.citizenship ?? d.nationality ?? null,
    nationality: d.nationality ?? d.citizenship ?? null,
  });
  if (tier === 'CANDIDATE')
    Object.assign(data, { candidateNumber: await number(tx, 'C'), candidateConvertedAt: new Date() });
  await writeParents(tx, u, 'applicants', data, data);
  const row = await applicantCommand(tx, u, key, 'create', { data });
  await audit(tx, u, 'APPLICANT_CREATE', key);
  return row;
}
export async function allocate(
  tx: Tx,
  u: Actor,
  a: any,
  d: { agencyId?: string; notes?: string; reason?: string },
  promote: boolean,
) {
  if (a.convertedToEmployeeId || (promote && (a.tier === 'CANDIDATE' || a.candidateNumber)))
    throw new ConflictException();
  let target = d.agencyId;
  if (promote && !target && !a.agencyId) {
    const [setting] = await tx.$queryRaw<
      any[]
    >`SELECT value FROM system_settings WHERE key='applicants.defaultHoldingAgencyId' FOR SHARE`;
    target = setting?.value;
  }
  if (target && target !== a.agencyId && !u.agencyIsSystem) throw new ForbiddenException();
  const data: any = {};
  if (promote)
    Object.assign(data, {
      tier: 'CANDIDATE',
      candidateNumber: await number(tx, 'C'),
      candidateConvertedAt: new Date(),
    });
  if (target) {
    const agency = requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT name FROM agencies WHERE id=${target} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
    );
    data.agencyId = target;
    if (target !== a.agencyId) {
      await namedWrite(
        'end-agency',
        () =>
          tx.$executeRaw`UPDATE applicant_agency_history SET "removedAt"=now() WHERE "applicantId"=${a.id} AND "removedAt" IS NULL`,
      );
      await namedWrite(
        'assign-agency',
        () =>
          tx.$executeRaw`INSERT INTO applicant_agency_history(id,"applicantId","agencyId","agencyName","assignedById",reason,notes) VALUES(${randomUUID()},${a.id},${target},${agency.name},${u.id},${d.reason ?? (promote ? 'Lead converted to Candidate' : null)},${d.notes ?? null})`,
      );
    }
  }
  return patchApplicant(tx, u, a, data, promote ? 'APPLICANT_PROMOTED' : 'APPLICANT_AGENCY');
}
