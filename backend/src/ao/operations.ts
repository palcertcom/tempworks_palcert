import { PROCUREMENT_STATUSES } from '../document-procurement/dto/set-procurement.dto';
import { archiveState } from './archive';
import { pilotLayout, terminations, contractKey } from './pilot-layout';
import { checkDocumentRole } from './options';
import { dueDocumentReminder } from '../notifications/document-reminder-eligibility';
import { expiryPolicy } from './options';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, actor, Tx } from './access';
import { parent } from './references';
import {
  Fields,
  exact,
  yes,
  numberIn,
  requireOne,
  person,
  preference,
  savePreference,
  catalog,
  audit,
  str,
  dateOf,
  hr,
} from './options';
import { checkTransition } from './scheduling';
import { enqueue } from './agenda';

export async function procurement(tx: Tx, u: Actor, d: Fields, details?: { note: string | null }) {
  exact(d, 'ownerType ownerId type status deadline');
  const type = str(d.type),
    id = str(d.ownerId),
    kind = str(d.ownerType),
    next = str(d.status);
  await person(tx, u, kind, id, 'update');
  await parent(tx, u, 'document_procurements.documentTypeId', type);
  await actor(tx, u, 'documents:read');
  await checkDocumentRole(tx, u, type, true);
  const [row] = await tx.$queryRaw<
    any[]
  >`SELECT id,status,"tenantId" FROM document_procurements WHERE "ownerType"=${kind}::"EntityType" AND "ownerId"=${id} AND "documentTypeId"=${type} FOR UPDATE`;
  if (row && row.tenantId !== u.tenantId) throw new NotFoundException();
  // The direct PUT allows corrections and same-status notes. Only the
  // guided company-tools command requires the next sequential state.
  if (!details) checkTransition(row?.status, next);
  else if (!PROCUREMENT_STATUSES.some((s) => s === next)) throw new BadRequestException();
  await parent(tx,u,row ? 'document_procurements.updatedById' : 'document_procurements.createdById',u.id);
  const key = row?.id ?? randomUUID();
  if (!row)
    await tx.$executeRaw`INSERT INTO document_procurements(id,"ownerType","ownerId","documentTypeId","tenantId",status,"createdById","updatedAt")
 VALUES (${key},${kind}::"EntityType",${id},${type},${u.tenantId},${next}::"DocumentProcurementStatus",${u.id},now())`;
  else
    await tx.$executeRaw`UPDATE document_procurements SET status=${next}::"DocumentProcurementStatus","updatedById"=${u.id},"updatedAt"=now() WHERE id=${key} AND "tenantId"=${u.tenantId}`;
  if (['RECEIVED', 'CANCELLED'].includes(next) || d.deadline) {
    await tx.$executeRaw`UPDATE ao_agenda SET active=false WHERE tenant=${u.tenantId} AND kind='PROCUREMENT' AND subject=${key} AND active`;
    if (d.deadline && !['RECEIVED', 'CANCELLED'].includes(next))
      await enqueue(tx, u, 'PROCUREMENT', key, dateOf(d.deadline));
  }
  if (details) {
    const changed=await tx.$executeRaw`UPDATE document_procurements SET note=${details.note} WHERE id=${key} AND "tenantId"=${u.tenantId}`;
    if(changed!==1) throw new ConflictException();
  }
  await audit(tx, u, 'PROCUREMENT_' + next, key);
  return { id: key, status: next };
}
async function documentRow(tx: Tx, u: Actor, id: string, edit = false) {
  const doc = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"entityId","entityType","documentTypeId","fileUrl","renewedFromId","updatedAt","archivedAt","notificationsMutedAt","expiryDate",status FROM documents
 WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
  );
  await person(tx, u, doc.entityType, doc.entityId);
  await checkDocumentRole(tx, u, doc.documentTypeId, edit);
  return doc;
}
export async function expiry(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'document at');
  const doc = await documentRow(tx, u, str(d.document)),
    at = dateOf(d.at);
  await parent(tx, u, 'document_procurements.documentTypeId', doc.documentTypeId);
  const policy = await expiryPolicy(tx, u, doc.documentTypeId);
  return {
    ...policy,
    due:
      doc.archivedAt || doc.notificationsMutedAt
        ? null
        : dueDocumentReminder(doc, at, policy.days, { includeRejected: true }),
  };
}
export async function retention(tx: Tx, u: Actor, d: Fields, write: boolean) {
  exact(d, write ? 'document active revision' : 'document');
  const id = str(d.document),
    doc = await documentRow(tx, u, id, write);
  if (write) return savePreference(tx, u, 'HOLD', id, yes(d.active), numberIn(d.revision));
  return archiveState(tx,u,doc);
}
export async function contracts(tx: Tx, u: Actor, employee: string) {
  await person(tx, u, 'EMPLOYEE', employee);
  return tx.$queryRaw`SELECT c.id,c."startDate",c.status,
 (c."documentId" IS NULL AND regular.document IS NULL) AS "needsContract",
 (c."endDate" IS NOT NULL AND terminating.document IS NULL AND orig."contractId" IS NULL) AS "needsTermination",
 doc.id AS "contractDocumentId",td.id AS "terminationDocumentId",
 ((coalesce(c."documentId",regular.document) IS NOT NULL AND doc.id IS NULL) OR (coalesce(orig."documentId",terminating.document) IS NOT NULL AND td.id IS NULL)) AS "linkUnavailable"
 FROM employment_contracts c LEFT JOIN ao_contract_files regular ON regular.tenant=c."tenantId" AND regular.contract::text=c.id::text AND regular.kind='CONTRACT'
 LEFT JOIN documents doc ON doc.id=coalesce(c."documentId",regular.document) AND doc.status='VERIFIED' AND doc."archivedAt" IS NULL AND doc."tenantId"=c."tenantId" AND doc."entityType"='EMPLOYEE' AND doc."entityId"=c."employeeId" AND doc."deletedAt" IS NULL AND NOT EXISTS(SELECT 1 FROM document_type_permissions p WHERE p."documentTypeId"=doc."documentTypeId" AND p."roleId"=${u.roleId} AND NOT p."canView")
 LEFT JOIN ao_contract_files terminating ON terminating.tenant=c."tenantId" AND terminating.contract::text=c.id::text AND terminating.kind='TERMINATION'
 LEFT JOIN ${terminations(tx)} orig ON orig."contractId"=c.id AND orig."tenantId"=c."tenantId" AND orig."unlinkedAt" IS NULL
 LEFT JOIN documents td ON td.id=coalesce(orig."documentId",terminating.document) AND td.status='VERIFIED' AND td."archivedAt" IS NULL AND td."tenantId"=c."tenantId" AND td."entityType"='EMPLOYEE' AND td."entityId"=c."employeeId" AND td."deletedAt" IS NULL AND NOT EXISTS(SELECT 1 FROM document_type_permissions p WHERE p."documentTypeId"=td."documentTypeId" AND p."roleId"=${u.roleId} AND NOT p."canView")
 WHERE c."tenantId"=${u.tenantId} AND c."employeeId"=${employee} AND c."deletedAt" IS NULL ORDER BY c.id`;
}
export async function linkFile(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'contract document kind confirmed');
  const id = str(d.contract),
    doc = str(d.document),
    kind = str(d.kind);
  if (
    !yes(d.confirmed) ||
    !['CONTRACT', 'TERMINATION'].includes(kind) ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
  )
    throw new BadRequestException();
  const file = await documentRow(tx, u, doc, true);
  if (file.entityType !== 'EMPLOYEE' || file.archivedAt || file.status !== 'VERIFIED')
    throw new ConflictException('Select a verified current document');
  await person(tx, u, 'EMPLOYEE', file.entityId, 'update');
  if (pilotLayout(tx)) {
    const [type] = await tx.$queryRaw<{name:string}[]>`SELECT lower(name) AS name FROM document_types WHERE id=${file.documentTypeId} AND "deletedAt" IS NULL AND "isActive" FOR SHARE`;
    const names = kind === 'CONTRACT' ? ['employment contract','work contract'] : ['contract termination','termination letter'];
    if (!type || !names.includes(type.name)) throw new ConflictException('Document type does not match contract');
  }
  const contract = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"documentId","endDate" FROM employment_contracts WHERE id=${contractKey(tx,id)} AND "employeeId"=${file.entityId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  const used = await tx.$queryRaw<
    any[]
  >`SELECT 1 FROM ${terminations(tx)} WHERE ("documentId"=${doc} OR ("contractId"=${contractKey(tx,id)} AND ${kind}='TERMINATION')) AND "unlinkedAt" IS NULL`;
  const existing = await tx.$queryRaw<
    any[]
  >`SELECT id FROM employment_contracts WHERE "documentId"=${doc} LIMIT 1 FOR SHARE`;
  if (existing.length || used.length || (kind === 'CONTRACT' ? contract.documentId : !contract.endDate))
    throw new ConflictException();
  if (
    (await tx.$executeRaw`INSERT INTO ao_contract_files(tenant,contract,document,kind) VALUES(${u.tenantId},${id}::uuid,${doc},${kind}) ON CONFLICT DO NOTHING`) !==
    1
  )
    throw new ConflictException();
  await audit(tx, u, 'LINK_' + kind, id);
  return { linked: true };
}
export async function setCategory(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'employee code revision');
  const id = str(d.employee),
    code = str(d.code);
  await person(tx, u, 'EMPLOYEE', id, 'update');
  if (!(await catalog(tx, u)).some((x) => x.kind === 'JOB' && x.code === code && x.active))
    throw new NotFoundException();
  return savePreference(tx, u, 'CATEGORY', id, code, numberIn(d.revision));
}
// Re-entry is a new cycle. Never reuse old approval rows or erase prior progress.
export async function reopen(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'assignment target reason previous');
  const assignment = str(d.assignment),
    target = str(d.target),
    reason = str(d.reason, 500);
  if (reason.length < 5) throw new BadRequestException();
  const initial = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT "workflowId" FROM candidate_workflow_assignments WHERE id=${assignment} AND "tenantId"=${u.tenantId}`,
  );
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-config:' + initial.workflowId},0))`;
  const a = requireOne(
    await tx.$queryRaw<any[]>`SELECT a.id,a."candidateId",a."workflowId",a.status
 FROM candidate_workflow_assignments a JOIN workflows w ON w.id=a."workflowId" AND w."tenantId"=a."tenantId" AND w."deletedAt" IS NULL
 WHERE a.id=${assignment} AND a."workflowId"=${initial.workflowId} AND a."tenantId"=${u.tenantId} AND a.status IN ('ACTIVE','COMPLETED') FOR UPDATE OF a FOR SHARE OF w`,
  );
  await person(tx, u, 'APPLICANT', a.candidateId, 'update');
  requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id FROM applicants WHERE id=${a.candidateId} AND "convertedToEmployeeId" IS NULL FOR SHARE`,
  );
  const stages = await tx.$queryRaw<
    any[]
  >`SELECT p.id,p.status,p."stageId",s."order",s."isActive",s."requiresApproval",s."tenantId",s."workflowId"
 FROM candidate_stage_progress p JOIN workflow_stages s ON s.id=p."stageId" WHERE p."assignmentId"=${assignment} ORDER BY p."enteredAt" DESC,p.id FOR UPDATE OF p FOR SHARE OF s`;
  if (stages.some((s) => (s.tenantId !== u.tenantId && !(pilotLayout(tx) && s.tenantId === null)) || s.workflowId !== a.workflowId))
    throw new ConflictException('Ambiguous stage ownership');
  const active = stages.filter((s) => ['ACTIVE', 'IN_PROGRESS'].includes(s.status));
  const now = a.status === 'ACTIVE' ? requireOne(active) : stages[0];
  const to = stages.find((s) => s.stageId === target && s.status === 'COMPLETED' && s.isActive);
  if (
    !now ||
    now.id !== str(d.previous) ||
    !to ||
    to.order > now.order ||
    (a.status === 'ACTIVE' && to.order === now.order) ||
    (a.status === 'COMPLETED' && (active.length || now.status !== 'COMPLETED'))
  )
    throw new ConflictException('Stale or invalid stage');
  const missing = await tx.$queryRaw<
    any[]
  >`SELECT r.id FROM workflow_stage_required_docs r WHERE r."stageId"=${target} AND r."isRequired" AND NOT EXISTS
 (SELECT 1 FROM documents x WHERE x."documentTypeId"=r."documentTypeId" AND x."tenantId"=${u.tenantId} AND x."entityType"='APPLICANT' AND x."entityId"=${a.candidateId} AND x.status='VERIFIED' AND x."deletedAt" IS NULL AND x."archivedAt" IS NULL AND (x."expiryDate" IS NULL OR x."expiryDate">=CURRENT_DATE))`;
  if (missing.length) throw new ConflictException('Required documents missing');
  await actor(tx, u, 'workflow:update', hr);
  if (active.length)
    await tx.$executeRaw`UPDATE candidate_stage_progress SET status='BLOCKED',"updatedAt"=now() WHERE id=${now.id}`;
  else
    await tx.$executeRaw`UPDATE candidate_workflow_assignments SET status='ACTIVE',"completedAt"=NULL WHERE id=${assignment} AND "tenantId"=${u.tenantId}`;
  const resumed = randomUUID();
  await tx.$executeRaw`INSERT INTO candidate_stage_progress(id,"assignmentId","stageId","updatedAt") VALUES(${resumed},${assignment},${target},now())`;
  await tx.$executeRaw`INSERT INTO ao_reopenings(tenant,assignment,previous,resumed,reason) VALUES(${u.tenantId},${assignment},${now.id},${resumed},${reason})`;
  await audit(tx, u, 'REOPEN', assignment);
  return { resumed, requiresFreshApproval: to.requiresApproval };
}
