import {
  Controller,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Res,
  Headers,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PlatformAction } from '../auth/tenant-authority';
import { ReportsService } from '../reports/reports.service';
import { ReportsController } from '../reports/reports.controller';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import * as D from '../reports/dto/report.dto';
import { Actor, AoAccess, Tx } from './access';
import { audit, requireOne } from './options';
import { reportCommand } from './fence';

const editors = ['System Admin', 'HR Manager', 'Finance'];
const readers = [...editors, 'Compliance Officer', 'Recruiter', 'Read Only'];
const exporters = [...editors, 'Compliance Officer'];
async function lock(tx: Tx, u: Actor, id: string) {
  return requireOne(
    await tx.$queryRaw<
      object[]
    >`SELECT id FROM reports WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
  );
}
// Reuse ReportsService source permissions, access levels and definition validation.
// The AO writer has no createdBy or user.agency relation for these references.
// Adapt only those reads and decompose the validated definition into scalar commands.
function adapter(tx: Tx, u: Actor, id: string, flags: FeatureFlagsService) {
  const load = async () => {
    const row = await tx.report.findFirst({
      where: { id, tenantId: u.tenantId, deletedAt: null },
      include: {
        filters: true,
        columns: { orderBy: { position: 'asc' } },
        sorting: { orderBy: { position: 'asc' } },
        shares: true,
      },
    });
    if (!row) return null;
    const createdBy = row.createdById
      ? await tx.$queryRaw<
          object[]
        >`SELECT u.id,u."firstName",u."lastName",u.email FROM users u JOIN tenant_memberships m ON m."userId"=u.id WHERE u.id=${row.createdById} AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND u."deletedAt" IS NULL`
      : [];
    return { ...row, createdBy: createdBy[0] ?? null };
  };
  const cmd = reportCommand.bind(null, tx, id, u.tenantId);
  const children = { columns: 'reportColumn', sorting: 'reportSorting', filters: 'reportFilter' } as const;
  const save = async (create: boolean, { data }: any) => {
    const { columns, sorting, filters, ...fields } = data;
    if (create) await cmd('report', 'create', { data: { ...fields, id } });
    else
      await cmd('report', 'update', { where: { id, tenantId: u.tenantId, deletedAt: null }, data: fields });
    for (const [k, model] of Object.entries(children)) {
      if (!data[k]) continue;
      if (!create) await cmd(model, 'deleteMany', { where: { reportId: id } });
      const rows = data[k].create.map((v: any) => ({ ...v, reportId: id }));
      if (rows.length) await cmd(model, 'createMany', { data: rows });
    }
    return create ? load() : undefined;
  };
  // The legacy service builds an array transaction for full replacement.
  // Schedule the deletes inside save, before inserting the new children.
  const replacement = {
    deleteMany: ({ where }: any) => {
      if (where.reportId !== id) throw new NotFoundException();
      return id;
    },
  };
  const db = {
    role: tx.role,
    agencyPermissionOverride: tx.agencyPermissionOverride,
    report: { findFirst: load, create: save.bind(null, true), update: save.bind(null, false) },
    reportColumn: replacement,
    reportSorting: replacement,
    reportFilter: replacement,
    $transaction: async (ops: any[]) => {
      await Promise.all(ops);
    },
    reportShare: {
      findUnique: tx.reportShare.findUnique.bind(tx.reportShare),
      upsert: (args: any) => cmd('reportShare', 'upsert', args),
      deleteMany: (args: any) => cmd('reportShare', 'deleteMany', args),
    },
    user: {
      findUnique: async ({ where }: any) => {
        const row = requireOne(
          await tx.$queryRaw<
            { id: string }[]
          >`SELECT x.id FROM users x JOIN agencies a ON a.id=x."agencyId" JOIN tenant_memberships m ON m."userId"=x.id AND m."tenantId"=a."tenantId" WHERE x.id=${where.id} AND a."tenantId"=${u.tenantId} AND x."deletedAt" IS NULL AND x.status='ACTIVE' AND a."deletedAt" IS NULL AND m.status='ACTIVE' FOR SHARE OF x,a,m`,
        );
        return { ...row, agency: { tenantId: u.tenantId } };
      },
    },
  };
  return new ReportsService(db as any, flags);
}
@Controller('reports')
@Roles(...readers)
@RequirePermission('reports:read')
export class ReportRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
    private readonly flags: FeatureFlagsService,
  ) {}
  private change(
    u: Actor,
    id: string | null,
    action: string,
    permission: string,
    work: (svc: ReportsService) => Promise<any>,
  ) {
    return this.access.run(
      u,
      true,
      'reports:' + permission,
      async (tx) => {
        if (id !== null) await lock(tx, u, id);
        const key = id ?? randomUUID();
        const result = await work(adapter(tx, u, key, this.flags));
        await audit(tx, u, 'REPORT_' + action, key);
        return result;
      },
      permission === 'read' ? readers : editors,
    );
  }
  @Post()
  @Roles(...editors)
  @RequirePermission('reports:create')
  create(@CurrentUser() u: Actor, @Body() dto: D.CreateReportDto) {
    if (!dto.name?.trim()) throw new BadRequestException();
    return this.change(u, null, 'CREATE', 'create', (svc) => svc.create(dto, u.id, u));
  }
  @Put(':id')
  @Roles(...editors)
  @RequirePermission('reports:create')
  update(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.UpdateReportDto) {
    if (!dto.name?.trim()) throw new BadRequestException();
    return this.change(u, id, 'UPDATE', 'create', (svc) => svc.update(id, dto, u));
  }
  @Delete(':id')
  @Roles(...editors)
  @RequirePermission('reports:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, id, 'DELETE', 'delete', (svc) => svc.remove(id, u));
  }
  @Patch(':id/visibility')
  @RequirePermission('reports:read')
  visibility(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.SetReportVisibilityDto) {
    return this.change(u, id, 'VISIBILITY', 'read', (svc) => svc.setVisibility(id, dto.visibility, u));
  }
  @Post(':id/share')
  @RequirePermission('reports:read')
  share(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.ShareReportDto) {
    return this.change(u, id, 'SHARE', 'read', (svc) => svc.shareWithUser(id, dto, u));
  }
  @Delete(':id/share/:userId')
  @RequirePermission('reports:read')
  revoke(@CurrentUser() u: Actor, @Param('id') id: string, @Param('userId') userId: string) {
    return this.change(u, id, 'REVOKE', 'read', (svc) => svc.revokeShare(id, userId, u));
  }
  // Keep the query engine, its source checks, export formatting and
  // REPEATABLE READ snapshot on the ordinary read-only pool.
  private async read(u: Actor, id?: string, download = false) {
    await this.access.run(
      u,
      false,
      download ? 'reports:export' : 'reports:read',
      async (tx) => {
        if (id) await lock(tx, u, id);
      },
      download ? exporters : readers,
    );
    return new ReportsController(this.modules.get(ReportsService, { strict: false }));
  }
  @Post('preview')
  @PlatformAction('SUPPORT')
  @RequirePermission('reports:read')
  async preview(@CurrentUser() u: Actor, @Body() dto: D.PreviewReportDto) {
    return (await this.read(u)).preview(dto, u);
  }
  @Post(':id/run')
  @PlatformAction('SUPPORT')
  @RequirePermission('reports:read')
  async run(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.RunReportDto) {
    return (await this.read(u, id)).run(id, dto, u);
  }
  @Post(':id/export')
  @PlatformAction('SUPPORT')
  @Roles(...exporters)
  @RequirePermission('reports:export')
  async exportReport(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() dto: D.ExportReportDto,
    @Res() res: Response,
    @Headers('accept-language') lang?: string,
  ) {
    return (await this.read(u, id, true)).exportReport(id, dto, res, lang);
  }
}
