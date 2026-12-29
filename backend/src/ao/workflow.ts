import { applyDependentAction } from './dependants';
import { Controller, Delete, Param, ConflictException, NotFoundException } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { AoAccess, Actor, actor, owner } from './access';
import { parent } from './references';

// Only a mutable tenant workflow may be changed. This uses the same workflow
// configuration lock as PipelineService. New historical references survive.
@Controller('workflows')
export class StageRoutes {
  constructor(private readonly access: AoAccess) {}
  @Delete('stages/:stageId')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('workflow:delete')
  remove(@CurrentUser() user: Actor, @Param('stageId') stage: string) {
    const roles = ['System Admin', 'HR Manager'];
    return this.access.run(
      user,
      true,
      'workflow:delete',
      async (tx) => {
        const [initial] = await tx.$queryRaw<
          { workflowId: string }[]
        >`SELECT "workflowId" FROM workflow_stages WHERE id=${stage}`;
        if (!initial) throw new NotFoundException();
        const workflow = initial.workflowId;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-config:' + workflow},0))`;
        const [row] = await tx.$queryRaw<
          any[]
        >`SELECT s.id FROM workflow_stages s JOIN workflows w ON w.id=s."workflowId"
      WHERE s.id=${stage} AND w.id=${workflow} AND w."tenantId"=${user.tenantId} AND w."deletedAt" IS NULL
      AND (s."tenantId" IS NULL OR s."tenantId"=w."tenantId") FOR UPDATE OF s FOR SHARE OF w`;
        if (!row) throw new NotFoundException();
        const apply = (key: string, count: number) =>
          applyDependentAction(tx, key, 'workflow_stages', stage, count);
        await apply('candidate_stage_progress.stageId', 0);
        // An inconsistent dependant must never be modified across tenants.
        const assigned = await tx.$queryRaw<
          any[]
        >`SELECT "employeeId","tenantId","workflowId" FROM employee_workflow_assignments
      WHERE "currentStageId"=${stage} ORDER BY id FOR UPDATE`;
        for (const a of assigned) {
          if (a.workflowId !== workflow || (a.tenantId && a.tenantId !== user.tenantId))
            throw new ConflictException();
          await owner(tx, 'EMPLOYEE', a.employeeId, user.tenantId);
        }
        const approvals = await tx.$queryRaw<
          any[]
        >`SELECT "employeeId" FROM employee_stage_approvals WHERE "stageId"=${stage} ORDER BY id FOR UPDATE`;
        for (const a of approvals) await owner(tx, 'EMPLOYEE', a.employeeId, user.tenantId);
        const members = await tx.$queryRaw<
          any[]
        >`SELECT "userId" FROM workflow_stage_users WHERE "stageId"=${stage} ORDER BY "userId" FOR UPDATE`;
        for (const m of members) await parent(tx, user, 'workflow_stage_users.userId', m.userId);
        const docs = await tx.$queryRaw<
          any[]
        >`SELECT "documentTypeId" FROM workflow_stage_required_docs WHERE "stageId"=${stage} ORDER BY id FOR UPDATE`;
        for (const d of docs)
          await parent(tx, user, 'workflow_stage_required_docs.documentTypeId', d.documentTypeId);
        await actor(tx, user, 'workflow:delete', roles);
        await apply('employee_workflow_assignments.currentStageId', assigned.length);
        await apply('employee_stage_approvals.stageId', approvals.length);
        await apply('workflow_stage_users.stageId', members.length);
        await apply('workflow_stage_required_docs.stageId', docs.length);
        if (
          (await tx.$executeRaw`DELETE FROM workflow_stages WHERE id=${stage} AND "workflowId"=${workflow}`) !==
          1
        )
          throw new ConflictException();
        return { message: 'Stage deleted' };
      },
      roles,
      // A parent lock can wait behind a new reference. Read the children
      // from a fresh snapshot after acquiring it, even when no parent field
      // was changed by the writer. All child writers must hold FOR SHARE.
      'ReadCommitted',
    );
  }
}
