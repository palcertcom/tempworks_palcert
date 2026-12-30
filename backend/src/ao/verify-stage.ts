import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Actor, Tx } from './access';
import { audit } from './options';
import { namedWrite } from './client';
import { requirementReader } from './move';
import {
  RequirementSubject,
  resolveRequiredDocuments,
  subjectKey,
} from '../documents/required-documents.resolver';

// Only the existing document-driven template transition. Approval and
// action stages remain explicit decisions, as do candidate pipeline steps.
export async function advanceTemplate(tx: Tx, u: Actor, doc: any) {
  const id = doc.entityId,
    kind = doc.entityType;
  if (kind !== 'EMPLOYEE' && kind !== 'APPLICANT') return;
  const rows =
    kind === 'EMPLOYEE'
      ? await tx.$queryRaw<
          any[]
        >`SELECT e."jobTypeId",s."stageId" FROM employees e JOIN employee_stages s ON e.id=s."employeeId" WHERE e.id=${id} AND s.status='IN_PROGRESS' AND e."deletedAt" IS NULL FOR UPDATE OF e,s`
      : await tx.$queryRaw<
          any[]
        >`SELECT "jobTypeId","jobAdId","currentWorkflowStageId" AS "stageId" FROM applicants WHERE id=${id} AND "deletedAt" IS NULL AND "approvalStatus"='APPROVED' FOR UPDATE`;
  if (rows.length !== 1 || !rows[0].stageId) return;
  const { jobTypeId, jobAdId, stageId } = rows[0];
  const [stage] = await tx.$queryRaw<
    any[]
  >`SELECT * FROM stage_templates WHERE id=${stageId} AND "isActive" FOR SHARE`;
  if (!stage || stage.requirementsActions?.length || stage.requirementsApprovals?.length) return;
  if (
    !stage.requirementsDocuments?.length &&
    !(await tx.documentRequirementRef.count({ where: { sourceKind: 'STAGE_TEMPLATE', sourceId: stageId } }))
  )
    return;
  if (
    jobAdId &&
    !(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_ads WHERE id=${jobAdId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`
    ).length
  )
    return;
  const subject: RequirementSubject = {
    id,
    kind,
    tenantId: u.tenantId,
    jobTypeId,
    jobAdId,
    stageTemplateId: stageId,
  };
  const resolved = (await resolveRequiredDocuments(requirementReader(tx) as any, [subject])).get(
    subjectKey(subject),
  );
  if (!resolved?.complete || !resolved.requirements.length) return;
  const [next] = await tx.$queryRaw<
    any[]
  >`SELECT id FROM stage_templates WHERE "order">${stage.order} AND "isActive" ORDER BY "order",id LIMIT 1 FOR SHARE`;
  if (kind === 'EMPLOYEE') {
    if (
      (await namedWrite(
        'stage-change',
        () =>
          tx.$executeRaw`UPDATE employee_stages SET status='COMPLETED',"completedAt"=now(),"updatedAt"=now() WHERE "employeeId"=${id} AND "stageId"=${stageId} AND status='IN_PROGRESS'`,
      )) !== 1
    )
      throw new ConflictException();
    if (next)
      await namedWrite(
        'employee_stages',
        () =>
          tx.$executeRaw`INSERT INTO employee_stages(id,"employeeId","stageId",status,"startedAt","updatedAt") VALUES(${randomUUID()},${id},${next.id},'IN_PROGRESS',now(),now()) ON CONFLICT ("employeeId","stageId") DO UPDATE SET status='IN_PROGRESS',"startedAt"=now(),"completedAt"=NULL,"updatedAt"=now()`,
      );
  } else if (next) {
    if (
      (await namedWrite(
        'applicants',
        () =>
          tx.$executeRaw`UPDATE applicants SET "currentWorkflowStageId"=${next.id},"updatedAt"=now() WHERE id=${id} AND "currentWorkflowStageId"=${stageId} AND "deletedAt" IS NULL AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL)`,
      )) !== 1
    )
      throw new ConflictException();
  }
  await audit(tx, u, 'WORKFLOW_STAGE_AUTO_COMPLETE', id);
}
