import {
  Controller,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  HttpException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction } from '../auth/tenant-authority';
import {
  CreateStageApprovalDto,
  CreateStageNoteDto,
  UpdateWorkflowStageProgressDto,
} from '../pipeline/dto/create-pipeline.dto';
import { noteAdminTenants } from '../profile-notes/note-access.policy';
import { Actor, AoAccess, Tx, owner } from './access';
import { assignmentRoles, assignCandidate } from './assign-candidate';
import { Fields, audit, requireOne, exact, yes, str } from './options';
import { assignment, active, changeProgress } from './move';
import { namedWrite } from './client';
import { flow, steps } from './pipeline-steps';
import { event } from './notes';
const add = 'workflow:create',
  edit = 'workflow:update',
  remove = 'workflow:delete';
const noteText = (s: unknown) => (s == null ? null : str(s, 4000));
@Controller('workflows')
@Roles(...assignmentRoles)
export class MoveRoutes {
  constructor(private readonly access: AoAccess) {}
  private run<T>(u: Actor, action: string, f: (tx: Tx) => Promise<T>) {
    return this.access.run(u, true, action, f, assignmentRoles);
  }
  @Post('assign-bulk')
  @RequirePermission(add)
  async bulk(@CurrentUser() u: Actor, @Body() d: Fields) {
    exact(d, 'workflowId candidateIds notes');
    const workflowId = str(d.workflowId),
      notes = noteText(d.notes) ?? undefined;
    if (!Array.isArray(d.candidateIds) || !d.candidateIds.length || d.candidateIds.length > 500)
      throw new BadRequestException();
    const ids = [...new Set(d.candidateIds.map((x) => str(x)))];
    const results = [];
    for (const candidateId of ids) {
      try {
        results.push(
          await this.run(u, add, async (tx) => {
            const existing = await tx.candidateWorkflowAssignment.count({
              where: { candidateId, status: 'ACTIVE', tenantId: u.tenantId },
            });
            const result = await assignCandidate(tx, u, { candidateId, workflowId, notes });
            return { candidateId, assignmentId: result.id, outcome: existing ? 'reassigned' : 'assigned' };
          }),
        );
      } catch (error) {
        if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
        const outcome =
          error.message === 'WORKFLOW.ALREADY_ASSIGNED'
            ? 'skipped_same_workflow'
            : error instanceof ForbiddenException
              ? 'forbidden'
              : 'error';
        results.push({ candidateId, outcome, error: error.message });
      }
    }
    const count = (o: string) => results.filter((x) => x.outcome === o).length;
    return {
      summary: {
        total: ids.length,
        assigned: count('assigned'),
        reassigned: count('reassigned'),
        skipped_same_workflow: count('skipped_same_workflow'),
        forbidden: count('forbidden'),
        errors: count('error'),
      },
      results,
    };
  }
  @Delete('candidate/:candidateId/assignments/:assignmentId')
  @RequirePermission(remove)
  withdraw(@CurrentUser() u: Actor, @Param('candidateId') cand: string, @Param('assignmentId') id: string) {
    return this.run(u, remove, async (tx) => {
      const { a } = await assignment(tx, u, id);
      if (a.candidateId !== cand || a.status === 'WITHDRAWN') throw new NotFoundException();
      // Retain the assignment and all of its historical decisions and notes.
      if (
        (await tx.$executeRaw`UPDATE candidate_workflow_assignments SET status='WITHDRAWN',"completedAt"=coalesce("completedAt",now()) WHERE id=${a.id} AND "candidateId"=${cand} AND "workflowId"=${a.workflowId}`) !==
        1
      )
        throw new ConflictException();
      await audit(tx, u, 'WORKFLOW_WITHDRAW', id);
      return { message: 'Assignment withdrawn', status: 'WITHDRAWN' };
    });
  }
  @Post('assignments/:assignmentId/advance')
  @RequirePermission(add)
  advance(@CurrentUser() u: Actor, @Param('assignmentId') id: string, @Body() d: Fields) {
    exact(d, 'stageId');
    return this.run(u, add, async (tx) =>
      changeProgress(tx, u, await assignment(tx, u, id), {}, str(d.stageId)),
    );
  }
  @Patch('progress/:progressId')
  @RequirePermission(edit)
  update(
    @CurrentUser() u: Actor,
    @Param('progressId') id: string,
    @Body() d: UpdateWorkflowStageProgressDto,
  ) {
    return this.run(u, edit, async (tx) => changeProgress(tx, u, await assignment(tx, u, id, true), d));
  }
  @Post('progress/:progressId/complete')
  @RequirePermission(edit)
  complete(@CurrentUser() u: Actor, @Param('progressId') id: string) {
    return this.run(u, edit, async (tx) => {
      const state = await assignment(tx, u, id, true);
      active(state);
      const next = state.stage.isFinal
        ? null
        : state.list.find((x) => x.isActive && x.order > state.stage.order);
      return {
        action: next ? 'ADVANCED' : 'COMPLETED',
        progress: await changeProgress(tx, u, state, { status: 'COMPLETED' }, next?.id),
      };
    });
  }
  @Patch('progress/:progressId/flag')
  @RequirePermission(edit)
  flag(@CurrentUser() u: Actor, @Param('progressId') id: string, @Body() d: Fields) {
    exact(d, 'flagged reason');
    return this.run(u, edit, async (tx) =>
      changeProgress(tx, u, await assignment(tx, u, id, true), {
        flagged: yes(d.flagged),
        flagReason: noteText(d.reason),
      }),
    );
  }
  @PlatformAction('OPERATOR')
  @Post('progress/:progressId/approve')
  @RequirePermission(add)
  approve(@CurrentUser() u: Actor, @Param('progressId') id: string, @Body() d: CreateStageApprovalDto) {
    if (!['APPROVED', 'REJECTED'].includes(d.decision)) throw new BadRequestException();
    return this.run(u, add, async (tx) => {
      const state = await assignment(tx, u, id, true);
      active(state);
      if (!state.stage.requiresApproval) throw new BadRequestException();
      if (
        !state.stage.assignedUsers.some(
          (x: any) => x.userId === u.id && ['APPROVER', 'REVIEWER'].includes(x.role),
        )
      )
        throw new ForbiddenException();
      const [old] = await tx.$queryRaw<
        any[]
      >`SELECT id FROM candidate_stage_approvals WHERE "progressId"=${id} AND "approvedById"=${u.id} ORDER BY "decidedAt" DESC NULLS LAST,"createdAt" DESC,id FOR UPDATE`;
      const key = old?.id ?? randomUUID();
      const n = old
        ? await namedWrite(
            'revise-decision',
            () =>
              tx.$executeRaw`UPDATE candidate_stage_approvals SET decision=${d.decision}::"ApprovalDecision",notes=${d.notes ?? null},"decidedAt"=clock_timestamp() WHERE id=${key} AND "progressId"=${id} AND "approvedById"=${u.id}`,
          )
        : await namedWrite(
            'decision',
            () =>
              tx.$executeRaw`INSERT INTO candidate_stage_approvals(id,"progressId","approvedById",notes,decision,"decidedAt") VALUES(${key},${id},${u.id},${d.notes ?? null},${d.decision}::"ApprovalDecision",clock_timestamp())`,
          );
      if (n !== 1) throw new ConflictException();
      await audit(tx, u, 'STAGE_' + d.decision, id);
      return tx.candidateStageApproval.findUniqueOrThrow({ where: { id: key } });
    });
  }
  @Post('progress/:progressId/notes')
  @RequirePermission(add)
  note(@CurrentUser() u: Actor, @Param('progressId') p: string, @Body() d: CreateStageNoteDto) {
    if (!d.content.trim() || d.content.length > 10000 || d.isPrivate === null)
      throw new BadRequestException();
    return this.run(u, add, async (tx) => {
      const { a, stage: s } = await assignment(tx, u, p, true),
        id = randomUUID();
      if (d.isPrivate) {
        await tx.$executeRaw`INSERT INTO private_profile_notes(id,"ownerType","ownerId","tenantId","authorId",text,visibility,category,priority,status,"sourceType","createdAt","updatedAt","workflowProgressId","workflowStageId","workflowStageName") VALUES(${id},'CANDIDATE',${a.candidateId},${u.tenantId},${u.id},${d.content},'AUTHOR_AND_TENANT_ADMINS','GENERAL','MEDIUM','OPEN','WORKFLOW_STAGE',now(),now(),${p},${s.id},${s.name})`;
        await event(tx, id, u, 'CREATED');
      } else
        await tx.$executeRaw`INSERT INTO profile_notes(id,"ownerType","ownerId","tenantId","createdById",text,"sourceType","updatedAt","workflowAssignmentId","workflowProgressId","workflowStageId","workflowStageName") VALUES(${id},'CANDIDATE',${a.candidateId},${u.tenantId},${u.id},${d.content},'WORKFLOW_STAGE',now(),${a.id},${p},${s.id},${s.name})`;
      await audit(tx, u, 'WORKFLOW_NOTE', id);
      return {
        id,
        content: d.content,
        authorId: u.id,
        progressId: p,
        stageId: s.id,
        stageName: s.name,
        isPrivate: !!d.isPrivate,
        sourceType: 'WORKFLOW_STAGE',
        editable: true,
      };
    });
  }
  @Delete('notes/:noteId')
  @RequirePermission(remove)
  deleteNote(@CurrentUser() u: Actor, @Param('noteId') id: string) {
    return this.run(u, remove, async (tx) => {
      const admin = (await noteAdminTenants(tx, u.id)).includes(u.tenantId);
      const row = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "workflowProgressId" AS p,"createdById" AS author,"ownerId",false AS private FROM profile_notes WHERE id=${id} AND "tenantId"=${u.tenantId} AND "sourceType"='WORKFLOW_STAGE' AND "deletedAt" IS NULL UNION ALL SELECT "workflowProgressId","authorId","ownerId",true FROM private_profile_notes WHERE id=${id} AND "tenantId"=${u.tenantId} AND "sourceType"='WORKFLOW_STAGE' AND "deletedAt" IS NULL AND ("authorId"=${u.id} OR (${admin} AND visibility='AUTHOR_AND_TENANT_ADMINS'))`,
      );
      const { a } = await assignment(tx, u, row.p, true);
      if (a.candidateId !== row.ownerId) throw new NotFoundException();
      if (row.author !== u.id && !admin) throw new ForbiddenException();
      const n = row.private
        ? await tx.$executeRaw`UPDATE private_profile_notes SET "deletedById"=${u.id},"deletedAt"=now(),"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "workflowProgressId"=${row.p} AND "deletedAt" IS NULL`
        : await tx.$executeRaw`UPDATE profile_notes SET "deletedById"=${u.id},"deletedAt"=now(),"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "workflowProgressId"=${row.p} AND "deletedAt" IS NULL`;
      if (n !== 1) throw new ConflictException();
      if (row.private) await event(tx, id, u, 'DELETED');
      await audit(tx, u, 'WORKFLOW_NOTE_DELETE', id);
      return { message: 'Note deleted' };
    });
  }
  private async employee(tx: Tx, u: Actor, e: string) {
    const person = await owner(tx, 'EMPLOYEE', e, u.tenantId);
    if (!u.agencyIsSystem && person.agencyId !== u.agencyId) throw new NotFoundException();
    const row = requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT * FROM employee_workflow_assignments WHERE "employeeId"=${e} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR UPDATE`,
    );
    const w = await flow(tx, u, row.workflowId);
    return { row, w };
  }
  @PlatformAction('OPERATOR')
  @Post('employee/:employeeId/stages/:stageId/approve')
  @RequirePermission(add)
  sign(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('stageId') s: string,
    @Body() d: Fields,
  ) {
    exact(d, 'notes');
    return this.run(u, add, async (tx) => {
      const { row, w } = await this.employee(tx, u, e);
      const stage = requireOne((await steps(tx, u, w)).filter((x) => x.id === s));
      if (!stage.isActive || row.status !== 'ACTIVE' || (row.currentStageId && row.currentStageId !== s))
        throw new ConflictException();
      const assigned = await tx.$queryRaw<
        any[]
      >`SELECT "userId" FROM workflow_stage_users WHERE "stageId"=${s} AND role IN ('APPROVER','REVIEWER') FOR SHARE`;
      if (!assigned.some((x) => x.userId === u.id)) throw new ForbiddenException();
      const notes = noteText(d.notes);
      await namedWrite(
        'employee-decision',
        () =>
          tx.$executeRaw`INSERT INTO employee_stage_approvals(id,"employeeId","stageId","approvedById",notes) VALUES(${randomUUID()},${e},${s},${u.id},${notes}) ON CONFLICT ("employeeId","stageId") DO UPDATE SET "approvedById"=excluded."approvedById",notes=excluded.notes,"approvedAt"=now()`,
      );
      await audit(tx, u, 'EMPLOYEE_STAGE_APPROVE', e + ':' + s);
      return tx.employeeStageApproval.findFirstOrThrow({ where: { employeeId: e, stageId: s } });
    });
  }
  @Delete('employee/:employeeId/assignments/:workflowId')
  @RequirePermission(remove)
  detach(@CurrentUser() u: Actor, @Param('employeeId') e: string, @Param('workflowId') id: string) {
    return this.run(u, remove, async (tx) => {
      const { row, w } = await this.employee(tx, u, e);
      if (w.id !== id) throw new NotFoundException();
      if (
        (await namedWrite(
          'end-employee-assignment',
          () =>
            tx.$executeRaw`DELETE FROM employee_workflow_assignments WHERE id=${row.id} AND "employeeId"=${e} AND "workflowId"=${id}`,
        )) !== 1
      )
        throw new ConflictException();
      await audit(tx, u, 'EMPLOYEE_WORKFLOW_REMOVE', row.id);
      return { message: 'Workflow removed' };
    });
  }
}
