import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards, Request } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CompanyProfilesService } from './company-profiles.service';

// Phase 7A-RBAC (R-04, approved 2026-12-06): company (employer) profiles have
// their own capabilities, no longer coupled to the global settings:* ones
// (which stay platform configuration under BD-48) nor to attendance:read.
//   read  — the company administrator, HR Manager, Compliance Officer and
//           Finance, with company-profiles:read (list AND detail; the list is
//           also the header picker of the timesheet / invoice exports);
//   manage — the company administrator only, with company-profiles:create /
//           update / delete.
// The rows are tenant-owned (CompanyProfile.tenantId): the service pins every
// non-SUPER caller to its session tenant; a SUPER platform administrator keeps
// its existing cross-tenant handling. The former "Officer" entry (no such
// role) and the Recruiter list access are gone (R-04 names the readers).
const READ_ROLES  = ['System Admin', 'HR Manager', 'Finance', 'Compliance Officer'];
const WRITE_ROLES = ['System Admin'];

@ApiTags('Company Profiles')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('company-profiles')
export class CompanyProfilesController {
  constructor(private readonly svc: CompanyProfilesService) {}

  @Get()
  @Roles(...READ_ROLES)
  @RequirePermission('company-profiles:read')
  @ApiOperation({ summary: 'List company export profiles (tenant-scoped; SUPER may pass ?tenantId=… or omit for all)' })
  list(@Query('tenantId') tenantId: string | undefined, @Request() req: any) {
    return this.svc.list(req.user?.tenantId, tenantId, req.user?.id);
  }

  @Get(':id')
  @Roles(...READ_ROLES)
  @RequirePermission('company-profiles:read')
  get(@Param('id') id: string, @Request() req: any) {
    return this.svc.get(id, req.user?.tenantId, req.user?.id);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  @RequirePermission('company-profiles:create')
  create(@Body() body: any, @Request() req: any) {
    return this.svc.create(body, req.user?.tenantId, req.user?.id);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  @RequirePermission('company-profiles:update')
  update(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.svc.update(id, body, req.user?.id, req.user?.tenantId);
  }

  @Delete(':id')
  @Roles(...WRITE_ROLES)
  @RequirePermission('company-profiles:delete')
  remove(@Param('id') id: string, @Request() req: any) {
    return this.svc.remove(id, req.user?.tenantId, req.user?.id);
  }
}
