import { terminations } from './pilot-layout';
import {
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, actor, Tx } from './access';
import { audit, person } from './options';
import { contractStatus, contractToday, contractScope, refreshContract } from './contract-dates';
import { writeParents } from './write-check';
import { namedWrite } from './client';

// Same transaction and owner lock as the document mutation. Never let
// document permissions alone confer write access to an employee or contract.
export async function syncDocument(tx: Tx, u: Actor, row: any, type: any, fields: any) {
  const e = row.entityId,
    kind = row.entityType;
  const name = type.name.trim().toLowerCase();
  if (
    name === 'driving license' &&
    fields.documentNumber?.trim() &&
    ['EMPLOYEE', 'APPLICANT'].includes(kind)
  ) {
    let allowed = true;
    try {
      await person(tx, u, kind, e, 'update');
    } catch (error) {
      if (!(error instanceof ForbiddenException || error instanceof NotFoundException)) throw error;
      allowed = false;
    }
    if (allowed) {
      const number = fields.documentNumber.trim();
      const n =
        kind === 'EMPLOYEE'
          ? await namedWrite(
              'employees',
              () =>
                tx.$executeRaw`UPDATE employees SET "licenseNumber"=${number},"updatedAt"=now() WHERE id=${e} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND coalesce(trim("licenseNumber"),'')=''`,
            )
          : await namedWrite(
              'applicants',
              () =>
                tx.$executeRaw`UPDATE applicants SET "applicationData"=jsonb_set(coalesce("applicationData",'{}'::jsonb),'{licenseNumber}',to_jsonb(${number}::text)),"updatedAt"=now() WHERE id=${e} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND (jsonb_typeof("applicationData")='object' OR "applicationData" IS NULL) AND coalesce(trim("applicationData"->>'licenseNumber'),'')=''`,
            );
      if (n) await audit(tx, u, 'AUTO_FILL_LICENSE_NUMBER', e);
    }
  }
  if (kind !== 'EMPLOYEE' || !['issueDate', 'expiryDate', 'documentTypeId'].some((k) => k in fields)) return;
  const [setting] = await tx.$queryRaw<
    any[]
  >`SELECT value FROM system_settings WHERE key='contracts.documentTypeIds' FOR SHARE`;
  let ids: string[] = [];
  if (setting) {
    try {
      ids = JSON.parse(setting.value);
    } catch {
      throw new ConflictException();
    }
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new ConflictException();
  }
  const configured = ids.length
    ? ids.includes(type.id)
    : ['employment contract', 'work contract'].some((label) => name.includes(label));
  const extension = await tx.$queryRaw<
    any[]
  >`SELECT contract::text AS id,tenant,kind FROM ao_contract_files WHERE document=${row.id} FOR SHARE`;
  if (extension.length > 1 || extension.some((x) => x.tenant !== u.tenantId)) throw new ConflictException();
  const link = extension[0];
  const links = await tx.$queryRaw<
    any[]
  >`SELECT id,"employeeId" FROM employment_contracts WHERE "documentId"=${row.id} AND "deletedAt" IS NULL FOR UPDATE`;
  const ending = await tx.$queryRaw<
    { tenant: string | null; employee: string; owner: string | null }[]
  >`SELECT l."tenantId" AS tenant, c."employeeId" AS employee,c."tenantId" AS owner
    FROM ${terminations(tx)} l JOIN employment_contracts c ON c.id=l."contractId"
    WHERE l."documentId"=${row.id} AND l."unlinkedAt" IS NULL FOR SHARE OF l,c`;
  if (ending.length) {
    const [end] = ending;
    if (
      ending.length !== 1 ||
      link ||
      links.length ||
      end.employee !== e ||
      (end.tenant !== null && end.tenant !== u.tenantId) ||
      (end.owner !== null && end.owner !== u.tenantId)
    )
      throw new ConflictException('Ambiguous termination document');
    return;
  }
  if (link && links.length) throw new ConflictException('Ambiguous contract document');
  if (link?.kind === 'TERMINATION') return;
  if (!configured && !links.length && !link) return;
  if (links.length > 1 || links.some((x) => x.employeeId !== e)) throw new ConflictException();
  await actor(tx, u, 'employees:update', ['System Admin', 'HR Manager', 'Recruiter']);
  await person(tx, u, 'EMPLOYEE', e, 'update');
  const contracts = await contractScope(tx, u, e);
  const old = contracts.find((x) => (link ? x.id === link.id : x.documentId === row.id));
  if (link && (!old || old.documentId || old.tenantId !== u.tenantId)) throw new ConflictException();
  if (links.length && !old) throw new ConflictException();
  const id = old?.id ?? randomUUID(),
    start = row.issueDate ?? old?.startDate ?? contractToday(),
    end = row.expiryDate ?? null;
  if (end && start > end) throw new BadRequestException();
  const status = contractStatus(start, end);
  if (!old)
    await writeParents(
      tx,
      u,
      'employment_contracts',
      { employeeId: e, documentId: row.id, createdById: u.id, tenantId: u.tenantId },
      { employeeId: e, documentId: row.id, createdById: u.id, tenantId: u.tenantId },
    );
  const n = old
    ? await namedWrite(
        'history-contract',
        () =>
          tx.$executeRaw`UPDATE employment_contracts SET "startDate"=${start},"endDate"=${end},status=${status},"updatedAt"=now() WHERE id=${id}::uuid AND "employeeId"=${e} AND ("documentId"=${row.id} OR ("documentId" IS NULL AND EXISTS(SELECT 1 FROM ao_contract_files WHERE tenant=${u.tenantId} AND contract=${id}::uuid AND kind='CONTRACT' AND document=${row.id}))) AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL`,
      )
    : await namedWrite(
        'contract-create',
        () =>
          tx.$executeRaw`INSERT INTO employment_contracts(id,"employeeId","startDate","endDate","contractType",status,"documentId",source,"createdById","tenantId") VALUES(${id}::uuid,${e},${start},${end},'Full-time',${status},${row.id},'DOCUMENT',${u.id},${u.tenantId})`,
      );
  if (n !== 1) throw new ConflictException();
  await refreshContract(tx, u, e);
  await audit(tx, u, 'EMPLOYMENT_CONTRACT_SYNCED_FROM_DOCUMENT', id);
}
