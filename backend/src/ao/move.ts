import { isExpiredAt } from '../documents/document-expiry';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  resolveRequiredDocuments,
  subjectKey,
  RequirementSubject,
} from '../documents/required-documents.resolver';
import { Actor, Tx, owner } from './access';
import { audit, requireOne } from './options';
import { flow, steps, member, detailed } from './pipeline-steps';
import { writeParents } from './write-check';

export const open = (p: any) => ['ACTIVE', 'IN_PROGRESS', 'BLOCKED'].includes(p.status);
export async function assignment(tx: Tx, u: Actor, id: string, progress = false) {
  const start = requireOne(
    progress
      ? await tx.$queryRaw<
          any[]
        >`SELECT a.* FROM candidate_workflow_assignments a JOIN candidate_stage_progress p ON p."assignmentId"=a.id WHERE p.id=${id}`
      : await tx.$queryRaw<any[]>`SELECT * FROM candidate_workflow_assignments WHERE id=${id}`,
  );
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + start.candidateId},0))`;
  const w = await flow(tx, u, start.workflowId);
  const a = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM candidate_workflow_assignments WHERE id=${start.id} AND "candidateId"=${start.candidateId} AND "workflowId"=${w.id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR UPDATE`,
  );
  const candidate = await owner(tx, 'APPLICANT', a.candidateId, u.tenantId);
  if (!u.agencyIsSystem && candidate.agencyId !== u.agencyId) throw new NotFoundException();
  const list = await steps(tx, u, w),
    history = await tx.$queryRaw<
      any[]
    >`SELECT p.* FROM candidate_stage_progress p WHERE p."assignmentId"=${a.id}
    AND NOT EXISTS (SELECT 1 FROM ao_reopenings r WHERE r.tenant=${u.tenantId} AND r.assignment=p."assignmentId" AND r.previous=p.id)
    ORDER BY p."enteredAt" DESC,p.id FOR UPDATE OF p`;
  if (history.some((p) => !list.some((s) => s.id === p.stageId)) || history.filter(open).length > 1)
    throw new ConflictException();
  const current = progress
    ? requireOne(history.filter((p) => p.id === id))
    : (history.find(open) ?? history.find((p) => p.status === 'COMPLETED'));
  const stage = current
    ? await detailed(
        tx,
        list.find((s) => s.id === current.stageId),
      )
    : null;
  return { w, a, list, history, current, stage };
}
export type State = Awaited<ReturnType<typeof assignment>>;
export function active(state: State) {
  if (state.w.status !== 'ACTIVE' || state.a.status !== 'ACTIVE' || !state.current || !open(state.current))
    throw new ConflictException('Stage closed');
}
async function documents(tx: Tx, u: Actor, a: any, s: any) {
  const candidate = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT "jobTypeId","jobAdId" FROM applicants WHERE id=${a.candidateId} AND "deletedAt" IS NULL FOR SHARE`,
  );
  if (candidate.jobTypeId)
    requireOne(await tx.$queryRaw<any[]>`SELECT id FROM job_types WHERE id=${candidate.jobTypeId} FOR SHARE`);
  if (candidate.jobAdId)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_ads WHERE id=${candidate.jobAdId} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR SHARE`,
    );
  const subject: RequirementSubject = {
    kind: 'APPLICANT',
    id: a.candidateId,
    tenantId: u.tenantId,
    stageId: s.id,
    ...candidate,
  };
  // AO has scalar stage references. Adapt only those two relation reads to the locked rows.
  const required = await tx.$queryRaw<
    any[]
  >`SELECT r."stageId",r."documentTypeId",t.name,t.category,t."deletedAt" FROM workflow_stage_required_docs r JOIN document_types t ON t.id=r."documentTypeId" WHERE r."stageId"=${s.id} AND r."isRequired" FOR SHARE OF r,t`;
  if (required.length !== s.requiredDocs.filter((r: any) => r.isRequired).length)
    throw new ConflictException();
  const db = {
    ...requirementReader(tx),
    workflowStage: { findMany: async () => [{ id: s.id, name: s.name, workflow: { tenantId: u.tenantId } }] },
    workflowStageRequiredDoc: {
      findMany: async () => required.map((r) => ({ ...r, documentType: { ...r, id: r.documentTypeId } })),
    },
  };
  const summary = (await resolveRequiredDocuments(db as any, [subject])).get(subjectKey(subject));
  if (!summary?.complete) throw new ConflictException('Required documents missing or invalid');
  for (const r of summary.requirements) {
    if (!r.documentId || !r.documentTypeId) throw new ConflictException();
    const [locked] = await tx.$queryRaw<
      any[]
    >`SELECT d.id,d."expiryDate" FROM documents d JOIN document_types t ON t.id=d."documentTypeId" WHERE d.id=${r.documentId} AND t.id=${r.documentTypeId} AND t."deletedAt" IS NULL AND d."entityType"='APPLICANT' AND d."entityId"=${a.candidateId} AND (d."tenantId"=${u.tenantId} OR d."tenantId" IS NULL) AND d.status='VERIFIED' AND d."archivedAt" IS NULL AND d."deletedAt" IS NULL FOR SHARE OF d,t`;
    if (!locked || isExpiredAt(locked.expiryDate)) throw new ConflictException();
  }
}
async function leave(tx: Tx, u: Actor, state: State, forward: boolean) {
  const { a, current: p, stage: s } = state;
  const approvers = s.assignedUsers.filter((x: any) => ['APPROVER', 'REVIEWER'].includes(x.role));
  if (s.requiresApproval && !approvers.length) throw new ConflictException('No eligible approvers');
  if (approvers.length) {
    const votes = await tx.$queryRaw<
      any[]
    >`SELECT "approvedById",decision FROM candidate_stage_approvals WHERE "progressId"=${p.id} ORDER BY "decidedAt" DESC NULLS LAST,"createdAt" DESC,id FOR SHARE`;
    let ok = 0;
    for (const x of approvers)
      if (
        votes.find((v) => v.approvedById === x.userId)?.decision === 'APPROVED' &&
        (await member(tx, u, x.userId))
      )
        ok++;
    if (ok < (s.approvalMode === 'ALL' ? approvers.length : Math.max(1, s.minApprovals)))
      throw new ForbiddenException('Approval pending');
  }
  if (
    !s.requiresApproval &&
    !s.responsibleAny &&
    !s.assignedUsers.some((x: any) => x.role === 'RESPONSIBLE' && x.userId === u.id)
  )
    throw new ForbiddenException();
  if (forward) await documents(tx, u, a, s);
}
export async function changeProgress(
  tx: Tx,
  u: Actor,
  state: State,
  d: { status?: string; flagged?: boolean; flagReason?: string | null },
  target?: string,
) {
  const resumed =
    target &&
    !state.history.some(open) &&
    state.current?.status === 'COMPLETED' &&
    !state.stage?.isFinal &&
    state.a.status === 'ACTIVE' &&
    state.w.status === 'ACTIVE';
  if (!resumed) active(state);
  const { a, current: p, stage: s, history, list } = state;
  const next = target ? requireOne(list.filter((x) => x.id === target && x.isActive)) : null;
  if (next?.id === s.id) throw new ConflictException();
  const status = target ? 'COMPLETED' : (d.status?.toUpperCase() ?? p.status);
  if (!['ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED'].includes(status) || d.flagged === null)
    throw new BadRequestException();
  if (
    next &&
    next.order > s.order &&
    list.some(
      (x) =>
        x.isActive &&
        x.id !== s.id &&
        x.order < next.order &&
        !history.some((row) => row.stageId === x.id && ['COMPLETED', 'SKIPPED'].includes(row.status)),
    )
  )
    throw new ConflictException('Cannot skip stages');
  if (status === 'COMPLETED') await leave(tx, u, state, !next || next.order > s.order);
  if (
    !resumed &&
    (await tx.$executeRaw`UPDATE candidate_stage_progress SET status=${status}::"CandidateProgressStatus","completedAt"=CASE WHEN ${status === 'COMPLETED'} THEN now() ELSE NULL END, flagged=${d.flagged ?? p.flagged},"flagReason"=${d.flagged === false ? null : d.flagReason === undefined ? p.flagReason : d.flagReason},"updatedAt"=now() WHERE id=${p.id} AND "assignmentId"=${a.id} AND "stageId"=${s.id}`) !==
      1
  )
    throw new ConflictException();
  let id = p.id;
  if (next) {
    id = randomUUID();
    const sla = next.slaHours ? new Date(Date.now() + next.slaHours * 3600000) : null;
    const data = { id, stageId: next.id, assignmentId: a.id };
    await writeParents(tx, u, 'candidate_stage_progress', data, data);
    await tx.$executeRaw`INSERT INTO candidate_stage_progress(id,"assignmentId","stageId",status,"slaDeadline","updatedAt") VALUES(${id},${a.id},${next.id},'IN_PROGRESS',${sla},now())`;
  } else if (status === 'COMPLETED' && s.isFinal) {
    if (
      (await tx.$executeRaw`UPDATE candidate_workflow_assignments SET status='COMPLETED',"completedAt"=now() WHERE id=${a.id} AND "workflowId"=${a.workflowId} AND status='ACTIVE'`) !==
      1
    )
      throw new ConflictException();
  }
  await audit(tx, u, next ? 'WORKFLOW_ADVANCE' : 'WORKFLOW_PROGRESS', id);
  return {
    ...(await tx.candidateStageProgress.findUniqueOrThrow({ where: { id } })),
    stage: next ?? s,
    assignment: await tx.candidateWorkflowAssignment.findUniqueOrThrow({ where: { id: a.id } }),
  };
}

export function requirementReader(tx: Tx) {
  return {
    documentRequirementRef: {
      findMany: async ({ where, select, orderBy }: any) => {
        const { documentType, ...scalars } = select;
        const refs = await tx.documentRequirementRef.findMany({ where, select: scalars, orderBy });
        const types = await tx.documentType.findMany({
          where: { id: { in: refs.map((r: any) => r.documentTypeId).filter(Boolean) } },
          select: documentType.select,
        });
        return refs.map((r: any) => ({
          ...r,
          documentType: types.find((t: any) => t.id === r.documentTypeId) ?? null,
        }));
      },
    },
    jobType: tx.jobType,
    jobAd: tx.jobAd,
    documentType: tx.documentType,
    stageTemplate: tx.stageTemplate,
    document: tx.document,
    documentProcurement: tx.documentProcurement,
  };
}
