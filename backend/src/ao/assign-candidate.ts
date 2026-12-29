import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Actor, type Tx, actor } from './access';
import { requireOne } from './options';
import { writeParents, agencyLock } from './write-check';
import { namedWrite } from './client';
import type { AssignCandidateToWorkflowDto } from '../pipeline/dto/create-pipeline.dto';

export const assignmentRoles = ['System Admin', 'HR Manager', 'Recruiter'];
const changed = (n: number) => {
  if (n !== 1) throw new ConflictException();
};
export async function assignCandidate(tx: Tx, u: Actor, d: AssignCandidateToWorkflowDto) {
  const { candidateId, workflowId } = d;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + candidateId},0))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-config:' + workflowId},0))`;
  const candidate = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"firstName","lastName",email,"candidateNumber","agencyId" FROM applicants
 WHERE id=${candidateId} AND "tenantId"=${u.tenantId} AND tier='CANDIDATE' AND "deletedAt" IS NULL AND "convertedToEmployeeId" IS NULL FOR SHARE`,
  );
  if (candidate.agencyId) await agencyLock(tx, u, candidate.agencyId);
  if (!u.agencyIsSystem && u.agencyId !== candidate.agencyId) throw new NotFoundException();
  const workflow = requireOne(
    await tx.$queryRaw<any[]>`SELECT id,name,"isPublic","createdById" FROM workflows
 WHERE id=${workflowId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND status='ACTIVE' FOR SHARE`,
  );
  if (!workflow.isPublic && workflow.createdById !== u.id) {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT "userId" FROM workflow_access_users WHERE "workflowId"=${workflowId} AND "userId"=${u.id} FOR SHARE`,
    );
  }
  const stages = await tx.$queryRaw<
    any[]
  >`SELECT id,name,"order","tenantId","slaHours","requiresApproval","isFinal" FROM workflow_stages
 WHERE "workflowId"=${workflowId} AND "isActive" ORDER BY "order",id FOR SHARE`;
  if (stages.some((s) => s.tenantId != null && s.tenantId !== u.tenantId)) throw new NotFoundException();
  const [stage] = stages;
  const active = await tx.$queryRaw<
    any[]
  >`SELECT id,"workflowId","tenantId" FROM candidate_workflow_assignments WHERE "candidateId"=${candidateId} AND status='ACTIVE' FOR UPDATE`;
  if (active.some((a) => a.tenantId !== u.tenantId)) throw new NotFoundException();
  if (active.length > 1 || active[0]?.workflowId === workflowId)
    throw new ConflictException('WORKFLOW.ALREADY_ASSIGNED');
  const prior = active[0];
  if (prior) {
    if (u.role !== 'System Admin') throw new ForbiddenException('WORKFLOW.REASSIGN_REQUIRES_ADMIN');
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM workflows WHERE id=${prior.workflowId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
    );
  }
  const id = randomUUID(),
    data = { candidateId, workflowId, tenantId: u.tenantId, assignedById: u.id };
  await writeParents(tx, u, 'candidate_workflow_assignments', data, data);
  await actor(tx, u, 'workflow:create', assignmentRoles);
  if (prior)
    changed(
      await tx.$executeRaw`UPDATE candidate_workflow_assignments SET status='WITHDRAWN',"completedAt"=clock_timestamp()
 WHERE id=${prior.id} AND "candidateId"=${candidateId} AND "tenantId"=${u.tenantId} AND status='ACTIVE'`,
    );
  changed(
    await namedWrite(
      'candidate_workflow_assignments',
      () => tx.$executeRaw`INSERT INTO candidate_workflow_assignments
 (id,"candidateId","workflowId","tenantId","assignedById",notes) VALUES (${id},${candidateId},${workflowId},${u.tenantId},${u.id},${d.notes ?? null})`,
    ),
  );
  const stageProgress = [];
  if (stage) {
    const progress = {
      id: randomUUID(),
      assignmentId: id,
      stageId: stage.id,
      status: 'IN_PROGRESS',
      slaDeadline: stage.slaHours ? new Date(Date.now() + stage.slaHours * 3600000) : null,
    };
    await writeParents(tx, u, 'candidate_stage_progress', progress, progress);
    changed(
      await tx.$executeRaw`INSERT INTO candidate_stage_progress(id,"assignmentId","stageId",status,"slaDeadline","updatedAt")
    VALUES (${progress.id},${id},${stage.id},'IN_PROGRESS',${progress.slaDeadline},clock_timestamp())`,
    );
    stageProgress.push({ ...progress, stage });
  }
  for (const [action, entity] of [...(prior ? [['WORKFLOW_REASSIGNED', prior.id]] : []), ['ASSIGN', id]]) {
    changed(
      await namedWrite(
        'audit_logs',
        () => tx.$executeRaw`INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes,"createdAt")
   VALUES(${randomUUID()},${u.id},${u.tenantId},${action},'CandidateWorkflowAssignment',${entity},${JSON.stringify({ candidateId, workflowId, fromWorkflowId: prior?.workflowId })}::jsonb,clock_timestamp())`,
      ),
    );
  }
  return {
    id,
    ...data,
    notes: d.notes,
    status: 'ACTIVE',
    candidate,
    workflow: { id: workflow.id, name: workflow.name },
    stageProgress,
  };
}
