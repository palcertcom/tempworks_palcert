import { Controller, Patch, Post, Param, Body, BadRequestException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { UpdateWorkflowStageDto } from '../workflow/dto/update-workflow-stage.dto';
import { CreateWorkPermitDto, UpdateWorkPermitDto } from '../workflow/dto/create-work-permit.dto';
import { CreateVisaDto, UpdateVisaDto } from '../workflow/dto/create-visa.dto';
import { Actor, Tx, AoAccess, owner } from './access';
import { audit, requireOne, exact, Fields, str } from './options';
import { namedWrite } from './client';
import { permitCommand } from './fence';
const write = ['System Admin', 'HR Manager', 'Compliance Officer'];
const move = [...write, 'Recruiter'];
async function subject(tx: Tx, u: Actor, kind: string, id: string) {
  if (!['EMPLOYEE', 'APPLICANT'].includes(kind)) throw new BadRequestException();
  const row = await owner(tx, kind, id, u.tenantId);
  if (!u.agencyIsSystem && row.agencyId !== u.agencyId) throw new NotFoundException();
}

@Controller('workflow')
@Roles(...write)
export class PermitRoutes {
  constructor(private readonly access: AoAccess) {}
  private change(
    u: Actor,
    model: 'workPermit' | 'visa',
    dto: UpdateVisaDto | UpdateWorkPermitDto,
    id?: string,
  ) {
    return this.access.run(
      u,
      true,
      id ? 'workflow:update' : 'workflow:create',
      async (tx) => {
        const visa = model === 'visa';
        const old = id
          ? requireOne(
              visa
                ? await tx.$queryRaw<
                    any[]
                  >`SELECT * FROM visas WHERE id=${id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR UPDATE`
                : await tx.$queryRaw<
                    any[]
                  >`SELECT * FROM work_permits WHERE id=${id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) FOR UPDATE`,
            )
          : null;
        const data: any = { ...dto };
        if (!Object.keys(data).length) throw new BadRequestException();
        const merged = { ...old, ...data };
        const kind = visa ? merged.entityType : 'EMPLOYEE',
          person = visa ? merged.entityId : merged.employeeId;
        await subject(tx, u, kind, person);
        for (const key of ['applicationDate', 'approvalDate', 'appointmentDate', 'expiryDate']) {
          if (data[key] != null) {
            const date = new Date(data[key]);
            if (
              !Number.isFinite(+date) ||
              (date.toISOString().slice(0, 10) !== data[key].slice(0, 10) && !data[key].includes('T'))
            )
              throw new BadRequestException();
            data[key] = date;
            merged[key] = date;
          }
        }
        if (
          !merged.applicationDate ||
          (!visa && !merged.expiryDate) ||
          !merged[visa ? 'visaType' : 'permitType']?.trim() ||
          merged.status === null ||
          (merged.expiryDate &&
            (merged.expiryDate < merged.applicationDate ||
              (merged.approvalDate && merged.expiryDate < merged.approvalDate)))
        )
          throw new BadRequestException();
        const parent = visa ? { entityId: person, entityType: kind } : { employeeId: person };
        const result = await permitCommand(
          tx,
          u.tenantId,
          model,
          id ? 'update' : 'create',
          id
            ? { where: { id, tenantId: old.tenantId, ...parent }, data }
            : { data: { id: randomUUID(), tenantId: u.tenantId, ...data } },
        );
        await audit(tx, u, (visa ? 'VISA' : 'WORK_PERMIT') + (id ? '_UPDATED' : '_CREATED'), result.id);
        return result;
      },
      write,
    );
  }
  @Post('visas')
  @RequirePermission('workflow:create')
  visa(@CurrentUser() u: Actor, @Body() d: CreateVisaDto) {
    return this.change(u, 'visa', d);
  }
  @Patch('visas/:id')
  @RequirePermission('workflow:update')
  editVisa(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateVisaDto) {
    return this.change(u, 'visa', d, id);
  }
  @Post('work-permits')
  @RequirePermission('workflow:create')
  permit(@CurrentUser() u: Actor, @Body() d: CreateWorkPermitDto) {
    return this.change(u, 'workPermit', d);
  }
  @Patch('work-permits/:id')
  @RequirePermission('workflow:update')
  editPermit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateWorkPermitDto) {
    return this.change(u, 'workPermit', d, id);
  }

  private stage(u: Actor, e: string, s: string, d?: UpdateWorkflowStageDto) {
    return this.access.run(
      u,
      true,
      'workflow:update',
      async (tx) => {
        await subject(tx, u, 'EMPLOYEE', e);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:legacy-stage:' + e},0))`;
        requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id FROM stage_templates WHERE id=${s} AND ("isActive" OR ${!!d}) FOR SHARE`,
        );
        if (d?.assignedToId != null) {
          requireOne(
            await tx.$queryRaw<
              any[]
            >`SELECT x.id FROM users x JOIN tenant_memberships m ON m."userId"=x.id WHERE x.id=${d.assignedToId} AND x."deletedAt" IS NULL AND x.status='ACTIVE' AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE' FOR SHARE OF x,m`,
          );
        }
        const status = d?.status ?? 'IN_PROGRESS';
        if (status === 'IN_PROGRESS')
          await namedWrite(
            'stage-change',
            () =>
              tx.$executeRaw`UPDATE employee_stages SET status='COMPLETED',"completedAt"=now(),"updatedAt"=now() WHERE "employeeId"=${e} AND "stageId"<>${s} AND status='IN_PROGRESS'`,
          );
        if (!d)
          await namedWrite(
            'employee_stages',
            () =>
              tx.$executeRaw`INSERT INTO employee_stages(id,"employeeId","stageId",status,"startedAt","updatedAt") VALUES(${randomUUID()},${e},${s},'IN_PROGRESS',now(),now()) ON CONFLICT ("employeeId","stageId") DO UPDATE SET status='IN_PROGRESS',"startedAt"=now(),"completedAt"=NULL,"updatedAt"=now()`,
          );
        else {
          const changed = await namedWrite(
            'stage-change',
            () =>
              tx.$executeRaw`UPDATE employee_stages SET status=${status}::"WorkflowStageStatus","startedAt"=CASE WHEN ${status === 'IN_PROGRESS'} THEN coalesce("startedAt",now()) ELSE "startedAt" END,"completedAt"=CASE WHEN ${status === 'COMPLETED'} THEN now() ELSE NULL END,notes=CASE WHEN ${d.notes !== undefined} THEN ${d.notes ?? null} ELSE notes END,"assignedToId"=CASE WHEN ${d.assignedToId !== undefined} THEN ${d.assignedToId ?? null} ELSE "assignedToId" END,"updatedAt"=now() WHERE "employeeId"=${e} AND "stageId"=${s}`,
          );
          if (changed !== 1) throw new NotFoundException();
        }
        await audit(tx, u, 'WORKFLOW_STAGE_UPDATE', e + ':' + s);
        return tx.employeeStage.findUniqueOrThrow({
          where: { employeeId_stageId: { employeeId: e, stageId: s } },
          include: { stage: true },
        });
      },
      d ? write : move,
    );
  }
  @Patch('employees/:id/current-stage')
  @Roles(...move)
  @RequirePermission('workflow:update')
  current(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'stageId');
    return this.stage(u, id, str(d.stageId));
  }
  @Patch('employees/:id/workflow-stage/:stageId')
  @RequirePermission('workflow:update')
  progress(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Param('stageId') s: string,
    @Body() d: UpdateWorkflowStageDto,
  ) {
    return this.stage(u, id, s, d);
  }
}
