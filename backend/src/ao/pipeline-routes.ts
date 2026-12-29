import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  Controller,
  Post,
  Patch,
  Delete,
  Param,
  Body,
} from '@nestjs/common';
import { PartialType } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CreateWorkflowDto, CreateWorkflowStageDto } from '../pipeline/dto/create-pipeline.dto';
import { Actor, AoAccess, Tx } from './access';
import { audit, requireOne, Fields, exact, str } from './options';
import { namedWrite } from './client';
import { flow, member, steps, orderSteps, detailed, saveStep } from './pipeline-steps';
class EditFlow extends PartialType(CreateWorkflowDto) {}
class EditStep extends PartialType(CreateWorkflowStageDto) {}
const roles = ['System Admin', 'HR Manager'];
const create = 'workflow:create',
  edit = 'workflow:update',
  remove = 'workflow:delete';
async function view(tx: Tx, u: Actor, w: any) {
  const result = [];
  for (const s of await steps(tx, u, w)) result.push(await detailed(tx, s));
  return { ...w, stages: result };
}
async function put(tx: Tx, u: Actor, d: EditFlow, old?: any) {
  const v = { description: null, color: '#2563EB', isDefault: false, isPublic: true, ...old, ...d };
  const id = old?.id ?? randomUUID(),
    name = str(v.name, 120),
    color = str(v.color, 32);
  if (
    typeof v.isPublic !== 'boolean' ||
    typeof v.isDefault !== 'boolean' ||
    (v.description?.length ?? 0) > 2000
  )
    throw new BadRequestException();
  if (v.isDefault && !old?.isDefault) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-default:' + u.tenantId},0))`;
    await namedWrite(
      'change-flow',
      () =>
        tx.$executeRaw`UPDATE workflows SET "isDefault"=false,"updatedAt"=now() WHERE "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND "isDefault"`,
    );
  }
  const changed = old
    ? await namedWrite(
        'change-flow',
        () =>
          tx.$executeRaw`UPDATE workflows SET name=${name},color=${color},description=${v.description},"isDefault"=${v.isDefault},"isPublic"=${v.isPublic},"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
      )
    : await namedWrite(
        'new-flow',
        () =>
          tx.$executeRaw`INSERT INTO workflows(id,name,color,description,"isDefault","isPublic","tenantId","createdById","updatedAt") VALUES(${id},${name},${color},${v.description},${v.isDefault},${v.isPublic},${u.tenantId},${u.id},now())`,
      );
  if (changed !== 1) throw new ConflictException();
  await audit(tx, u, old ? 'WORKFLOW_UPDATE' : 'WORKFLOW_CREATE', id);
  return tx.workflow.findUniqueOrThrow({ where: { id } });
}
async function accessChange(tx: Tx, u: Actor, id: string, userId: string, grant: boolean) {
  const user = grant ? await member(tx, u, userId) : null;
  if (grant && !user) throw new NotFoundException();
  const n = grant
    ? await namedWrite(
        'new-member',
        () =>
          tx.$executeRaw`INSERT INTO workflow_access_users("workflowId","userId") VALUES(${id},${userId}) ON CONFLICT DO NOTHING`,
      )
    : await namedWrite(
        'change-member',
        () =>
          tx.$executeRaw`DELETE FROM workflow_access_users WHERE "workflowId"=${id} AND "userId"=${userId}`,
      );
  if (n !== 1) throw grant ? new ConflictException() : new NotFoundException();
  await audit(tx, u, grant ? 'WORKFLOW_ACCESS_GRANTED' : 'WORKFLOW_ACCESS_REVOKED', id + ':' + userId);
  return grant ? { workflowId: id, userId, user } : { message: 'Access removed' };
}
@Controller('workflows')
@Roles(...roles)
export class PipelineRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post()
  @RequirePermission(create)
  create(@CurrentUser() u: Actor, @Body() d: CreateWorkflowDto) {
    return this.access.run(u, true, create, async (tx) => view(tx, u, await put(tx, u, d)), roles);
  }
  @Patch(':id')
  @RequirePermission(edit)
  update(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: EditFlow) {
    return this.access.run(
      u,
      true,
      edit,
      async (tx) => view(tx, u, await put(tx, u, d, await flow(tx, u, id))),
      roles,
    );
  }
  @Patch(':id/archive')
  @RequirePermission(edit)
  archive(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      edit,
      async (tx) => {
        await flow(tx, u, id);
        if (
          (await namedWrite(
            'change-flow',
            () =>
              tx.$executeRaw`UPDATE workflows SET status='ARCHIVED',"isDefault"=false,"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
          )) !== 1
        )
          throw new ConflictException();
        await audit(tx, u, 'WORKFLOW_ARCHIVE', id);
        return tx.workflow.findUniqueOrThrow({ where: { id } });
      },
      roles,
    );
  }
  @Post(':id/copy')
  @RequirePermission(create)
  copy(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'name');
    return this.access.run(
      u,
      true,
      create,
      async (tx) => {
        const source = await flow(tx, u, id, true);
        let name = d.name ? str(d.name, 120) : source.name.slice(0, 100) + ' (Copy)';
        if (!d.name) {
          let i = 2;
          while (
            await tx.workflow.findFirst({
              where: { name, tenantId: u.tenantId, deletedAt: null },
              select: { id: true },
            })
          )
            name = source.name.slice(0, 100) + ' (Copy ' + i++ + ')';
        }
        const w = await put(tx, u, {
          name,
          description: source.description,
          isPublic: source.isPublic,
          color: source.color,
        });
        for (const s of await steps(tx, u, source))
          await saveStep(tx, u, w, {}, undefined, await detailed(tx, s));
        const users = await tx.$queryRaw<
          any[]
        >`SELECT "userId" FROM workflow_access_users WHERE "workflowId"=${id} FOR SHARE`;
        for (const x of users)
          if (await member(tx, u, x.userId)) await accessChange(tx, u, w.id, x.userId, true);
        await audit(tx, u, 'WORKFLOW_COPY', w.id);
        return view(tx, u, w);
      },
      roles,
    );
  }
  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission(remove)
  delete(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      remove,
      async (tx) => {
        await flow(tx, u, id);
        if (
          (await namedWrite(
            'change-flow',
            () =>
              tx.$executeRaw`UPDATE workflows SET "deletedAt"=now(),"updatedAt"=now(),"deletedBy"=${u.id},"isDefault"=false WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
          )) !== 1
        )
          throw new ConflictException();
        await audit(tx, u, 'WORKFLOW_DELETE', id);
        return { message: 'Workflow deleted' };
      },
      ['System Admin'],
    );
  }
  @Post(':id/access-users/:userId')
  @RequirePermission(create)
  grant(@CurrentUser() u: Actor, @Param('id') id: string, @Param('userId') user: string) {
    return this.access.run(
      u,
      true,
      create,
      async (tx) => {
        await flow(tx, u, id);
        return accessChange(tx, u, id, user, true);
      },
      roles,
    );
  }
  @Delete(':id/access-users/:userId')
  @RequirePermission(remove)
  revoke(@CurrentUser() u: Actor, @Param('id') id: string, @Param('userId') user: string) {
    return this.access.run(
      u,
      true,
      remove,
      async (tx) => {
        await flow(tx, u, id);
        return accessChange(tx, u, id, user, false);
      },
      roles,
    );
  }
  @Post(':id/stages')
  @RequirePermission(create)
  add(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: CreateWorkflowStageDto) {
    return this.access.run(u, true, create, async (tx) => saveStep(tx, u, await flow(tx, u, id), d), roles);
  }
  @Patch(':id/stages/reorder')
  @RequirePermission(edit)
  order(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'orderedIds');
    return this.access.run(
      u,
      true,
      edit,
      async (tx) => {
        const w = await flow(tx, u, id);
        await orderSteps(tx, id, await steps(tx, u, w), d.orderedIds as string[]);
        await audit(tx, u, 'WORKFLOW_STAGES_REORDERED', id);
        return view(tx, u, w);
      },
      roles,
    );
  }
  @Patch('stages/:stageId')
  @RequirePermission(edit)
  stage(@CurrentUser() u: Actor, @Param('stageId') s: string, @Body() d: EditStep) {
    return this.access.run(
      u,
      true,
      edit,
      async (tx) => {
        const row = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT "workflowId" FROM workflow_stages WHERE id=${s} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL)`,
        );
        return saveStep(tx, u, await flow(tx, u, row.workflowId), d, s);
      },
      roles,
    );
  }
}
