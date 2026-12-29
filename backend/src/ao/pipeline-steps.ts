import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, Tx } from './access';
import { audit, requireOne, numberIn, str } from './options';
import { namedWrite } from './client';
import { CreateWorkflowStageDto } from '../pipeline/dto/create-pipeline.dto';

export async function member(tx: Tx, u: Actor, id: string) {
  const [m] = await tx.$queryRaw<
    any[]
  >`SELECT x.id,x."firstName",x."lastName",x.email FROM users x JOIN tenant_memberships m ON m."userId"=x.id WHERE m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND x.id=${id} AND x.status='ACTIVE' AND x."deletedAt" IS NULL FOR SHARE OF x,m`;
  return m;
}
export async function flow(tx: Tx, u: Actor, id: string, copy = false) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-config:' + id},0))`;
  const w = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM workflows WHERE id=${id} AND ("tenantId"=${u.tenantId} OR (${copy} AND "tenantId" IS NULL AND "isPublic")) AND "deletedAt" IS NULL FOR UPDATE`,
  );
  if (!w.isPublic && w.createdById !== u.id)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT "userId" FROM workflow_access_users WHERE "workflowId"=${id} AND "userId"=${u.id} FOR SHARE`,
    );
  return w;
}
export async function steps(tx: Tx, u: Actor, w: any) {
  const all = await tx.$queryRaw<
    any[]
  >`SELECT * FROM workflow_stages WHERE "workflowId"=${w.id} ORDER BY "order",id FOR UPDATE`;
  if (all.some((s) => s.tenantId !== null && s.tenantId !== w.tenantId)) throw new ConflictException();
  return all;
}
export async function detailed(tx: Tx, s: any) {
  const users = await tx.$queryRaw<
    any[]
  >`SELECT "stageId","userId",role FROM workflow_stage_users WHERE "stageId"=${s.id} FOR SHARE`;
  const docs = await tx.$queryRaw<
    any[]
  >`SELECT * FROM workflow_stage_required_docs WHERE "stageId"=${s.id} FOR SHARE`;
  return { ...s, assignedUsers: users, requiredDocs: docs };
}
export async function orderSteps(tx: Tx, w: string, rows: any[], order: string[]) {
  const ids = new Set(rows.map((r) => r.id));
  if (
    !Array.isArray(order) ||
    order.length !== ids.size ||
    new Set(order).size !== ids.size ||
    order.some((id) => !ids.has(id))
  )
    throw new BadRequestException();
  // Disjoint temporary positions avoid transient unique-key collisions even for imported negative positions.
  const used = new Set<number>(rows.map((r) => r.order));
  let slot = -1;
  for (const final of [false, true])
    for (const [idx, id] of order.entries()) {
      while (used.has(slot)) slot--;
      const position = final ? idx + 1 : slot--;
      if (
        (await namedWrite(
          'change-step',
          () =>
            tx.$executeRaw`UPDATE workflow_stages SET "order"=${position},"updatedAt"=now() WHERE id=${id} AND "workflowId"=${w}`,
        )) !== 1
      )
        throw new ConflictException();
    }
}
export async function saveStep(
  tx: Tx,
  u: Actor,
  w: any,
  d: Partial<CreateWorkflowStageDto>,
  id?: string,
  source?: any,
) {
  const all = await steps(tx, u, w),
    old = id ? await detailed(tx, requireOne(all.filter((x) => x.id === id))) : undefined;
  const key = id ?? randomUUID();
  const previous = source ?? old;
  const v = {
    name: '',
    description: null,
    color: '#6366F1',
    slaHours: null,
    requiresApproval: false,
    responsibleAny: true,
    isFinal: false,
    isActive: true,
    minApprovals: 1,
    approvalMode: 'ANY',
    ...previous,
    ...d,
  };
  const name = str(v.name, 100),
    color = str(v.color, 32);
  for (const flag of ['isActive', 'isFinal', 'requiresApproval', 'responsibleAny'])
    if (typeof v[flag] !== 'boolean') throw new BadRequestException();
  if (v.slaHours != null) numberIn(v.slaHours, 0, 100000);
  if (!['ANY', 'ALL'].includes(v.approvalMode)) throw new BadRequestException();
  const position =
    d.order === undefined
      ? old
        ? all.findIndex((x) => x.id === key) + 1
        : all.length + 1
      : numberIn(d.order, 1, all.length + (id ? 0 : 1));
  const oldUsers: any[] = previous?.assignedUsers ?? [];
  const approvers: string[] =
    d.approverUserIds ??
    d.assignedUserIds ??
    oldUsers.filter((a) => a.role === 'APPROVER').map((a) => a.userId);
  const responsible: string[] =
    d.responsibleUserIds ?? oldUsers.filter((a) => a.role === 'RESPONSIBLE').map((a) => a.userId);
  const users = new Map<string, string>(
    oldUsers.filter((a) => a.role === 'REVIEWER').map((a) => [a.userId, a.role]),
  );
  for (const user of responsible) users.set(user, 'RESPONSIBLE');
  for (const user of approvers) users.set(user, 'APPROVER');
  const replace =
    !old || [d.assignedUserIds, d.approverUserIds, d.responsibleUserIds].some((x) => x !== undefined);
  if (replace)
    for (const user of users.keys()) {
      if (!(await member(tx, u, user))) {
        if (source) {
          users.delete(user);
          continue;
        }
        throw new NotFoundException();
      }
    }
  const min = numberIn(v.minApprovals, 1, 10000);
  if (
    v.requiresApproval &&
    (d.minApprovals !== undefined || replace) &&
    min > [...users.values()].filter((x) => x === 'APPROVER' || x === 'REVIEWER').length
  )
    throw new BadRequestException('Insufficient approvers');
  if (!v.responsibleAny && ![...users.values()].includes('RESPONSIBLE'))
    throw new BadRequestException('Responsible users required');
  const reqs: any[] =
    d.requiredDocTypeIds?.map((documentTypeId) => ({ documentTypeId, isRequired: true })) ??
    previous?.requiredDocs ??
    [];
  if (new Set(reqs.map((r) => r.documentTypeId)).size !== reqs.length) throw new BadRequestException();
  const docsChanged = !old || d.requiredDocTypeIds !== undefined;
  if (docsChanged)
    for (const r of reqs)
      requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM document_types WHERE id=${r.documentTypeId} AND "deletedAt" IS NULL AND "isActive" FOR SHARE`,
      );
  const insertOrder = Math.max(0, ...all.map((x) => x.order)) + 1;
  const n = old
    ? await namedWrite(
        'change-step',
        () =>
          tx.$executeRaw`UPDATE workflow_stages SET name=${name},description=${v.description},color=${color},"slaHours"=${v.slaHours},"requiresApproval"=${v.requiresApproval},"responsibleAny"=${v.responsibleAny},"minApprovals"=${min},"approvalMode"=${v.approvalMode},"isFinal"=${v.isFinal},"isActive"=${v.isActive},"updatedAt"=now() WHERE id=${key} AND "workflowId"=${w.id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL)`,
      )
    : await namedWrite(
        'new-step',
        () =>
          tx.$executeRaw`INSERT INTO workflow_stages(id,"workflowId","tenantId",name,description,"order",color,"slaHours","requiresApproval","responsibleAny","minApprovals","approvalMode","isFinal","isActive","updatedAt") VALUES(${key},${w.id},${u.tenantId},${name},${v.description},${insertOrder},${color},${v.slaHours},${v.requiresApproval},${v.responsibleAny},${min},${v.approvalMode},${v.isFinal},${v.isActive},now())`,
      );
  if (n !== 1) throw new ConflictException();
  if (replace) {
    if (old)
      await namedWrite(
        'change-assignee',
        () => tx.$executeRaw`DELETE FROM workflow_stage_users WHERE "stageId"=${key}`,
      );
    for (const [user, role] of users)
      await namedWrite(
        'new-assignee',
        () =>
          tx.$executeRaw`INSERT INTO workflow_stage_users("stageId","userId",role) VALUES(${key},${user},${role})`,
      );
  }
  if (docsChanged) {
    if (old)
      await namedWrite(
        'change-requirement',
        () => tx.$executeRaw`DELETE FROM workflow_stage_required_docs WHERE "stageId"=${key}`,
      );
    for (const r of reqs)
      await namedWrite(
        'new-requirement',
        () =>
          tx.$executeRaw`INSERT INTO workflow_stage_required_docs(id,"stageId","documentTypeId","isRequired") VALUES(${randomUUID()},${key},${r.documentTypeId},${r.isRequired})`,
      );
  }
  if (d.order !== undefined) {
    const ordered = all.filter((x) => x.id !== key).map((x) => x.id);
    ordered.splice(position - 1, 0, key);
    await orderSteps(tx, w.id, await steps(tx, u, w), ordered);
  }
  await audit(tx, u, old ? 'WORKFLOW_STAGE_CHANGED' : 'WORKFLOW_STAGE_CREATED', key);
  return detailed(tx, await tx.workflowStage.findUniqueOrThrow({ where: { id: key } }));
}
