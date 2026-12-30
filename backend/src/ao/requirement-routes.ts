import { Req } from '@nestjs/common';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PlatformOnly, hasPlatformLevel } from '../auth/tenant-authority';
import { SettingsService } from '../settings/settings.service';
import { JobAdsService } from '../job-ads/job-ads.service';
import { JOB_ADS_WRITE_ROLES } from '../job-ads/constants';
import { CreateJobAdDto } from '../job-ads/dto/create-job-ad.dto';
import { UpdateJobAdDto } from '../job-ads/dto/update-job-ad.dto';
import { CreateJobTypeDto, UpdateJobTypeDto } from '../settings/dto/create-job-type.dto';
import { Actor, AoAccess, Tx } from './access';
import { admins, hr, audit, requireOne, exact, Fields } from './options';
import { requirementCommand } from './fence';
import { parent } from './references';

const sources = {
  jobType: ['JOB_TYPE', 'jobTypeId'],
  stageTemplate: ['STAGE_TEMPLATE', 'stageTemplateId'],
  jobAd: ['JOB_AD', 'jobAdId'],
} as const;
type Source = keyof typeof sources;
type Action = 'create' | 'update' | 'delete';

// The AO physical client represents document requirement relationships as
// scalars. Supply only the links of the locked source, hydrate current names
// from the catalog and keep legacy names and references in one transaction.
function adapter(tx: Tx, u: Actor, model: Source, action: Action, key?: string) {
  const [kind, fk] = sources[model];
  const table = tx[model] as any;
  let id = key;
  let written = false;
  const mutate = async (op: 'create' | 'update', args: any) => {
    if (
      written ||
      (action === 'create') !== (op === 'create') ||
      (op === 'update' && (!key || args.where.id !== key))
    )
      throw new ForbiddenException();
    const data = args.data;
    if (model === 'jobAd') {
      if (data.tenantId !== undefined && data.tenantId !== u.tenantId) throw new ForbiddenException();
      if (op === 'create' && data.createdById !== u.id) throw new ForbiddenException();
      if (op === 'update') args.where = { id: key, tenantId: u.tenantId, deletedAt: null };
      if (!data.slug && op === 'create') throw new BadRequestException();
    }
    const row = await requirementCommand(tx, model, op, args);
    written = true;
    id = row.id;
    return row;
  };
  const delegate = {
    create: (a: any) => mutate('create', a),
    update: (a: any) => mutate('update', a),
    aggregate: (a: any) => table.aggregate(a),
    findUnique: ({ where }: any) => {
      if (where.id !== key || !key) throw new NotFoundException();
      return table.findUnique({ where: { id: key } });
    },
    findFirst: ({ where }: any) => {
      // Uniqueness is global; only return a hit, never another tenant's ad.
      if (typeof where.slug === 'string')
        return table.findFirst({
          where: { slug: where.slug, ...(key ? { id: { not: key } } : {}) },
          select: { id: true },
        });
      if (!key || where.id !== key) throw new NotFoundException();
      return table.findFirst({ where: { id: key, tenantId: u.tenantId, deletedAt: null } });
    },
  };
  const refs = {
    findMany: async ({ where, select, orderBy }: any) => {
      if (!id || where.sourceKind !== kind || where.sourceId.in.length !== 1 || where.sourceId.in[0] !== id)
        throw new ForbiddenException();
      const { documentType, ...scalars } = select;
      const rows = await tx.documentRequirementRef.findMany({ where, select: scalars, orderBy });
      const types = await tx.documentType.findMany({
        where: { id: { in: rows.map((r: any) => r.documentTypeId).filter(Boolean) } },
        select: documentType.select,
      });
      return rows.map((r: any) => ({
        ...r,
        documentType: types.find((t: any) => t.id === r.documentTypeId) ?? null,
      }));
    },
    deleteMany: async ({ where }: any) => {
      if (!written || !id || where.sourceKind !== kind || where.sourceId !== id)
        throw new ForbiddenException();
      const previous = await tx.$queryRaw<
        any[]
      >`SELECT "sourceKind","sourceId","jobTypeId","stageTemplateId","jobAdId",resolution FROM document_requirement_refs WHERE "sourceKind"=${kind} AND "sourceId"=${id} FOR UPDATE`;
      if (
        previous.some(
          (r) =>
            r[fk] !== id ||
            r.resolution !== 'RESOLVED' ||
            Object.values(sources).some(([, other]) => other !== fk && r[other] !== null),
        )
      )
        throw new ConflictException('Unresolved document requirements');
      return requirementCommand(tx, 'documentRequirementRef', 'deleteMany', {
        where: { sourceKind: kind, sourceId: id },
      });
    },
    createMany: async ({ data }: any) => {
      if (!written || !id || !data.length) throw new ForbiddenException();
      await parent(tx, u, 'document_requirement_refs.createdById', u.id);
      for (const r of data) {
        if (
          r.sourceKind !== kind ||
          r.sourceId !== id ||
          r[fk] !== id ||
          r.createdById !== u.id ||
          r.resolution !== 'RESOLVED'
        )
          throw new ForbiddenException();
        await parent(tx, u, 'document_requirement_refs.documentTypeId', r.documentTypeId);
      }
      const result = await requirementCommand(tx, 'documentRequirementRef', 'createMany', { data });
      if (result.count !== data.length) throw new ConflictException();
      return result;
    },
  };
  const db: any = {
    [model]: delegate,
    documentRequirementRef: refs,
    documentType: { findMany: (a: any) => tx.documentType.findMany(a) },
    tenant: { findUnique: () => tx.tenant.findUnique({ where: { id: u.tenantId }, select: { id: true } }) },
    $transaction: (fn: any) => fn(db),
    platformAdmin: {
      findUnique: () => tx.platformAdmin.findUnique({ where: { userId: u.id }, select: { level: true } }),
    },
  };
  return db;
}

@Controller()
export class RequirementRoutes {
  constructor(private readonly access: AoAccess) {}
  private async change(u: Actor, model: Source, action: Action, data: any, id?: string) {
    const ad = model === 'jobAd',
      job = model === 'jobType';
    const roles = ad ? JOB_ADS_WRITE_ROLES : job && action !== 'delete' ? hr : admins;
    const level = model === 'stageTemplate' && action === 'delete' ? 'SUPER' : 'OPERATOR';
    const permission = (ad ? 'job-ads:' : 'settings:') + action;
    if (!ad && !hasPlatformLevel(u, level)) throw new ForbiddenException();
    if (ad && data.tenantId !== undefined && data.tenantId !== u.tenantId) throw new ForbiddenException();
    if (model === 'stageTemplate')
      exact(
        data,
        'name description color category isActive order requirementsActions requirementsApprovals requirementDocumentTypeIds requirementsDocuments',
      );
    try {
      return await this.access.run(
        u,
        true,
        permission,
        async (tx) => {
          if (!ad) {
            const [grant] = await tx.$queryRaw<
              any[]
            >`SELECT level::text AS level FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`;
            if (!grant || !(grant.level === 'SUPER' || (level === 'OPERATOR' && grant.level === 'OPERATOR')))
              throw new ForbiddenException();
          }
          if (id) {
            if (ad)
              requireOne(
                await tx.$queryRaw<
                  any[]
                >`SELECT id FROM job_ads WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
              );
            else if (job)
              requireOne(
                await tx.$queryRaw<
                  any[]
                >`SELECT id FROM job_types WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`,
              );
            else
              requireOne(await tx.$queryRaw<any[]>`SELECT id FROM stage_templates WHERE id=${id} FOR UPDATE`);
          }
          const db = adapter(tx, u, model, action, id);
          if (ad) {
            const service = new JobAdsService(db, {
              client: () => db,
              pilotReason: () => ({ active: true, reason: 'selected tenant' }),
            } as any);
            const row =
              action === 'create'
                ? await service.create(data, u.id, u)
                : action === 'update'
                  ? await service.update(id, data, u.id, u)
                  : await service.remove(id, u);
            await audit(tx, u, 'JOB_AD_' + action.toUpperCase(), row.id);
            return row;
          }
          const service = new SettingsService(
            db,
            { log: (e: any) => audit(tx, u, 'PLATFORM_' + e.entity + '_' + e.action, e.entityId) } as any,
            undefined,
            undefined,
          );
          if (job) {
            if (action === 'delete') {
              const applicantCount = await tx.applicant.count({ where: { jobTypeId: id } });
              const employeeCount = await tx.employee.count({ where: { jobTypeId: id } });
              await db.jobType.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: u.id } });
              await audit(tx, u, 'PLATFORM_JobType_DELETE', id);
              return {
                deleted: true,
                applicantCount,
                employeeCount,
                message: 'Job type moved to Deleted Records',
              };
            }
            return action === 'create'
              ? service.createJobType(data, u.id)
              : service.updateJobType(id, data, u.id);
          }
          return action === 'create'
            ? service.createWorkflowStage(data, u.id)
            : action === 'update'
              ? service.updateWorkflowStage(id, data, u.id)
              : service.deleteWorkflowStage(id, u.id);
        },
        roles,
      );
    } catch (e) {
      if (e?.code === 'P2002') throw new ConflictException();
      if (e?.code === 'P2025') throw new NotFoundException();
      throw e;
    }
  }
  @Post('settings/job-types')
  @Roles(...hr)
  @RequirePermission('settings:create')
  @PlatformOnly('OPERATOR')
  createJobType(@CurrentUser() u: Actor, @Body() data: CreateJobTypeDto) {
    return this.change(u, 'jobType', 'create', data);
  }
  @Patch('settings/job-types/:id')
  @Roles(...hr)
  @RequirePermission('settings:update')
  @PlatformOnly('OPERATOR')
  updateJobType(@CurrentUser() u: Actor, @Param('id') id: string, @Body() data: UpdateJobTypeDto) {
    return this.change(u, 'jobType', 'update', data, id);
  }
  @Delete('settings/job-types/:id')
  @Roles(...admins)
  @RequirePermission('settings:delete')
  @PlatformOnly('OPERATOR')
  deleteJobType(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'jobType', 'delete', {}, id);
  }
  @Post('settings/workflow-stages')
  @Roles(...admins)
  @RequirePermission('settings:create')
  @PlatformOnly('OPERATOR')
  createStageTemplate(@CurrentUser() u: Actor, @Body() data: Fields) {
    return this.change(u, 'stageTemplate', 'create', data);
  }
  @Patch('settings/workflow-stages/:id')
  @Roles(...admins)
  @RequirePermission('settings:update')
  @PlatformOnly('OPERATOR')
  updateStageTemplate(@CurrentUser() u: Actor, @Param('id') id: string, @Body() data: Fields) {
    return this.change(u, 'stageTemplate', 'update', data, id);
  }
  @Delete('settings/workflow-stages/:id')
  @Roles(...admins)
  @RequirePermission('settings:delete')
  @PlatformOnly('SUPER')
  deleteStageTemplate(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'stageTemplate', 'delete', {}, id);
  }
  @Post('job-ads')
  @Roles(...JOB_ADS_WRITE_ROLES)
  @RequirePermission('job-ads:create')
  createJobAd(@CurrentUser() u: Actor, @Body() data: CreateJobAdDto) {
    return this.change(u, 'jobAd', 'create', data);
  }
  @Patch('job-ads/:id')
  @Roles(...JOB_ADS_WRITE_ROLES)
  @RequirePermission('job-ads:update')
  updateJobAd(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() data: UpdateJobAdDto,
    @Req() req: { body: Record<string, unknown> },
  ) {
    // PartialType carries the CREATE defaults. Apply only validated fields sent in this patch.
    for (const key of Object.keys(data))
      if (!Object.prototype.hasOwnProperty.call(req.body, key)) delete data[key];
    return this.change(u, 'jobAd', 'update', data, id);
  }
  @Delete('job-ads/:id')
  @Roles(...JOB_ADS_WRITE_ROLES)
  @RequirePermission('job-ads:delete')
  deleteJobAd(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'jobAd', 'delete', {}, id);
  }
}
