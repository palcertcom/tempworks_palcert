import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { DocumentAccessPolicy, documentPrincipal, DocumentAction } from '../documents/document-access.policy';
import { assertDocumentMetadata } from '../documents/document-metadata-rules';
import { guardAttendanceRecordMutation } from '../attendance/payroll-lock.enforcement';
import { Actor, Tx, owner } from './access';
import { audit, requireOne } from './options';
import { documentCommand } from './fence';
import { namedWrite } from './client';
import { day } from './contract-dates';

export async function docType(tx: Tx, u: Actor, id: string, action: DocumentAction, historical = false) {
  const t = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,name,code,"renewalPeriodDays" FROM document_types WHERE id=${id} AND "deletedAt" IS NULL AND ("isActive" OR ${historical}) FOR SHARE`,
  );
  const [rule] = await tx.$queryRaw<
    any[]
  >`SELECT * FROM document_type_permissions WHERE "documentTypeId"=${id} AND "roleId"=${u.roleId} FOR SHARE`;
  const flag =
    action === 'upload'
      ? 'canUpload'
      : action === 'renew'
        ? 'canRenew'
        : action === 'delete'
          ? 'canDelete'
          : action === 'download'
            ? 'canView'
            : 'canEdit';
  if (rule && (!rule.canView || !rule[flag])) throw new ForbiddenException();
  return t;
}
export async function authorize(tx: Tx, u: Actor, doc: any, action: DocumentAction) {
  const policy = new DocumentAccessPolicy(tx as any),
    caller = documentPrincipal(u);
  await policy.assertCapability(caller, action, doc.entityType);
  const who = await policy.assertCanAttach(caller, doc.entityType, doc.entityId, tx, true);
  if (
    !who.exists ||
    who.conflict ||
    who.tenantId !== u.tenantId ||
    (doc.tenantId !== null && doc.tenantId !== u.tenantId)
  )
    throw new NotFoundException();
  if (['EMPLOYEE', 'APPLICANT'].includes(doc.entityType)) {
    const row = await owner(tx, doc.entityType, doc.entityId, u.tenantId);
    if (!u.agencyIsSystem && row.agencyId !== u.agencyId) throw new NotFoundException();
  } else if (doc.entityType === 'ATTENDANCE') {
    const r = requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT "employeeId" FROM attendance_records WHERE id=${doc.entityId} FOR SHARE`,
    );
    const e = await owner(tx, 'EMPLOYEE', r.employeeId, u.tenantId);
    if (!u.agencyIsSystem && e.agencyId !== u.agencyId) throw new NotFoundException();
    if (action !== 'download') await guardAttendanceRecordMutation(tx, doc.entityId);
  } else if (doc.entityType === 'AGENCY') {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM agencies WHERE id=${doc.entityId} AND "deletedAt" IS NULL AND "tenantId"=${u.tenantId} FOR SHARE`,
    );
  } else if (doc.entityType === 'USER') {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT x.id FROM users x JOIN agencies a ON x."agencyId"=a.id WHERE x.id=${doc.entityId} AND x."deletedAt" IS NULL AND a."tenantId"=${u.tenantId} AND a."deletedAt" IS NULL FOR SHARE OF x,a`,
    );
  } else throw new NotFoundException();
  return docType(tx, u, doc.documentTypeId, action, action !== 'upload' && action !== 'renew');
}
export async function lockDocument(tx: Tx, u: Actor, id: string, action: DocumentAction) {
  const d = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM documents WHERE id=${id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL FOR UPDATE`,
  );
  const type = await authorize(tx, u, d, action);
  return { ...d, documentType: type };
}
export function metadata(t: any, d: any, base: any = {}) {
  const data: any = {};
  for (const k of ['name', 'issueCountry', 'issuer', 'documentNumber', 'notes', 'issueDate', 'expiryDate']) {
    if (d[k] === undefined) continue;
    if (d[k] !== null && (typeof d[k] !== 'string' || d[k].includes('\0'))) throw new BadRequestException();
    data[k] = ['issueDate', 'expiryDate'].includes(k) ? (d[k] ? day(d[k]) : null) : d[k];
  }
  const merged = { ...base, ...data };
  if (!merged.name?.trim() || (merged.issueDate && merged.expiryDate && merged.issueDate > merged.expiryDate))
    throw new BadRequestException();
  assertDocumentMetadata(t, merged);
  return data;
}
export async function updateDoc(tx: Tx, u: Actor, d: any, data: object) {
  const row = await documentCommand(tx, u.tenantId, d.id, 'document', 'update', {
    where: {
      id: d.id,
      tenantId: d.tenantId,
      deletedAt: null,
      entityType: d.entityType,
      entityId: d.entityId,
    },
    data,
  });
  row.hasFile = !!row.fileUrl;
  delete row.fileUrl;
  return row;
}
export async function recordDoc(tx: Tx, u: Actor, id: string, action: string, changes: object = {}) {
  await audit(tx, u, action, id);
  const key = randomUUID();
  const n = await namedWrite(
    'audit_logs',
    () =>
      tx.$executeRaw`INSERT INTO audit_logs(id,"userId",action,entity,"entityId",changes,"tenantId") VALUES(${key},${u.id},${action},'Document',${id},${JSON.stringify(changes)}::jsonb,${u.tenantId})`,
  );
  if (n !== 1) throw new ConflictException();
}
const target = (u: Actor, d: any) => ({
  documentId: d.id,
  tenantId: u.tenantId,
  entityId: d.entityId,
  entityType: d.entityType,
});
export async function closeAlerts(
  tx: Tx,
  u: Actor,
  d: any,
  mode: 'VERIFY' | 'REJECT' | 'ARCHIVE' | 'DELETE' | 'RENEW',
) {
  const archive = !['VERIFY', 'REJECT'].includes(mode);
  const where = archive
    ? { status: { in: ['OPEN', 'ACKNOWLEDGED'] } }
    : {
        OR: [
          ...(mode === 'VERIFY' ? [{ status: 'OPEN' }] : []),
          { alertType: 'DOCUMENT_VERIFICATION_REVERTED', status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        ],
      };
  let count = 0;
  for (const tenantId of [u.tenantId, null]) {
    const changed = await documentCommand(tx, u.tenantId, d.id, 'complianceAlert', 'updateMany', {
      where: { ...target(u, d), tenantId, ...where },
      data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedById: u.id },
    });
    count += changed.count;
  }
  if (archive)
    await namedWrite(
      'notification_email_outbox',
      () =>
        tx.$executeRaw`UPDATE notification_email_outbox SET status='CANCELLED',"lastError"=${'document ' + mode} WHERE "tenantId"=${u.tenantId} AND "documentId"=${d.id} AND status='PENDING' AND ("eventClass"='EXPIRY' OR "eventType" IN ('DOCUMENT_EXPIRING_SOON','DOCUMENT_EXPIRED'))`,
    );
  return count;
}
// The physical client has scalar stage references. Trace only this owner's
// approvals and completed stages within the same workflow and tenant.
async function affected(tx: Tx, u: Actor, d: any) {
  const rows = await tx.$queryRaw<any[]>(Prisma.sql`
 SELECT DISTINCT 'CANDIDATE_WORKFLOW' AS source,a."workflowId",s.id AS "stageId"
 FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id=p."assignmentId"
 JOIN applicants c ON c.id=a."candidateId" JOIN workflows w ON w.id=a."workflowId"
 JOIN workflow_stages s ON s.id=p."stageId" AND s."workflowId"=w.id
 JOIN workflow_stage_required_docs r ON r."stageId"=s.id AND r."isRequired" AND r."documentTypeId"=${d.documentTypeId}
 WHERE c."tenantId"=${u.tenantId} AND w."tenantId"=${u.tenantId} AND (a."tenantId" IS NULL OR a."tenantId"=${u.tenantId})
 AND a.status IN ('ACTIVE','COMPLETED') AND p.status='COMPLETED' AND
 ((${d.entityType}='APPLICANT' AND c.id=${d.entityId}) OR (${d.entityType}='EMPLOYEE' AND c."convertedToEmployeeId"=${d.entityId}))
 UNION SELECT 'EMPLOYEE_WORKFLOW',a."workflowId",s.id
 FROM employee_workflow_assignments a JOIN workflows w ON w.id=a."workflowId" JOIN workflow_stages s ON s."workflowId"=w.id
 JOIN workflow_stage_required_docs r ON r."stageId"=s.id AND r."isRequired" AND r."documentTypeId"=${d.documentTypeId}
 WHERE ${d.entityType}='EMPLOYEE' AND a."employeeId"=${d.entityId} AND w."tenantId"=${u.tenantId} AND (a."tenantId" IS NULL OR a."tenantId"=${u.tenantId})
 AND (a.status='COMPLETED' OR (a.status='ACTIVE' AND EXISTS(SELECT 1 FROM employee_stage_approvals x WHERE x."employeeId"=a."employeeId" AND x."stageId"=s.id)))
 UNION SELECT 'LEGACY_STAGE',NULL,t.id FROM stage_templates t
 WHERE (EXISTS(SELECT 1 FROM document_requirement_refs r WHERE r."sourceKind"='STAGE_TEMPLATE' AND r."sourceId"=t.id AND r."documentTypeId"=${d.documentTypeId})
 OR (${d.documentType.name}=ANY(t."requirementsDocuments") AND NOT EXISTS(SELECT 1 FROM document_requirement_refs r WHERE r."sourceKind"='STAGE_TEMPLATE' AND r."sourceId"=t.id)))
 AND ((${d.entityType}='EMPLOYEE' AND EXISTS(SELECT 1 FROM employee_stages es WHERE es."employeeId"=${d.entityId} AND es."stageId"=t.id AND es.status='COMPLETED'))
 OR (${d.entityType}='APPLICANT' AND EXISTS(SELECT 1 FROM applicants x JOIN stage_templates cur ON cur.id=x."currentWorkflowStageId" WHERE x.id=${d.entityId} AND cur."order">t."order")))`);
  return rows;
}
export async function revert(tx: Tx, u: Actor, d: any, reason: string) {
  if (!reason?.trim() || d.archivedAt || !['VERIFIED', 'REJECTED'].includes(d.status))
    throw new BadRequestException();
  const affectedStages = await affected(tx, u, d),
    workflowReview = affectedStages.length > 0;
  const result = await updateDoc(tx, u, d, {
    status: 'PENDING',
    verifiedById: null,
    verifiedAt: null,
    rejectionReason: null,
  });
  const scope = { ...target(u, d), alertType: 'DOCUMENT_VERIFICATION_REVERTED' };
  const existing = await tx.complianceAlert.findFirst({
    where: { OR: [scope, { ...scope, tenantId: null }], status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    orderBy: { createdAt: 'desc' },
  });
  const data = {
    severity:
      existing && ['HIGH', 'CRITICAL'].includes(existing.severity)
        ? existing.severity
        : workflowReview
          ? 'HIGH'
          : 'MEDIUM',
    message:
      'Verification returned to pending' + (workflowReview ? ' - review dependent workflow stages' : ''),
    status: 'OPEN',
  };
  const alert = await documentCommand(
    tx,
    u.tenantId,
    d.id,
    'complianceAlert',
    existing ? 'update' : 'create',
    existing
      ? { where: { ...scope, id: existing.id, tenantId: existing.tenantId }, data }
      : { data: { ...data, ...scope } },
  );
  const info = { previousStatus: d.status, workflowReview, affectedStageCount: affectedStages.length };
  await recordDoc(tx, u, d.id, 'REVERT_DOCUMENT_VERIFICATION', {
    ...info,
    reason,
    previousVerifiedById: d.verifiedById,
    previousVerifiedAt: d.verifiedAt,
    affectedStages,
    alertId: alert.id,
  });
  return { ...result, revert: info };
}
