import {
  Controller, Get, Post, Body, Patch, Param, Delete,
  Query, UseGuards, HttpCode, HttpStatus, UseInterceptors, UploadedFile, BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiConsumes } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryUpload, LOGO_IMAGE_MIME } from '../common/storage/multer.config';
import { AgenciesService } from './agencies.service';
import { AgencyListQueryDto } from './dto/agency-list-query.dto';
import { CreateAgencyDto } from './dto/create-agency.dto';
import { UpdateAgencyDto } from './dto/update-agency.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PlatformOnly } from '../auth/tenant-authority';
import { requireMutationTenant } from '../auth/tenant-authority';

@ApiTags('Agencies')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('agencies')
export class AgenciesController {
  constructor(private readonly agenciesService: AgenciesService) {}

  @Get()
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only', 'Agency Manager', 'Agency User')
  @RequirePermission('agencies:read')
  @ApiOperation({ summary: 'Get all agencies (agency users see only their own)' })
  findAll(
    @Query() pagination: AgencyListQueryDto,
    @CurrentUser() user: any,
  ) {
    return this.agenciesService.findAll(
      pagination,
      { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId },
      pagination.tenantId,
    );
  }

  @Get(':id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only', 'Agency Manager', 'Agency User')
  @RequirePermission('agencies:read')
  @ApiOperation({ summary: 'Get agency by ID (agency users can only fetch their own)' })
  @ApiParam({ name: 'id', description: 'Agency UUID' })
  findOne(@Param('id') id: string, @CurrentUser() user: any) {
    return this.agenciesService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  @Get(':id/users')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only', 'Agency Manager', 'Agency User')
  @RequirePermission('agencies:read')
  @ApiOperation({ summary: 'Get users belonging to an agency' })
  @ApiParam({ name: 'id', description: 'Agency UUID' })
  getUsers(@Param('id') id: string, @Query() pagination: PaginationDto, @CurrentUser() user: any) {
    return this.agenciesService.getUsers(id, pagination, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  @Get(':id/employees')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only', 'Agency Manager', 'Agency User')
  @RequirePermission('agencies:read')
  @ApiOperation({ summary: 'Get employees belonging to an agency' })
  @ApiParam({ name: 'id', description: 'Agency UUID' })
  getEmployees(@Param('id') id: string, @Query() pagination: PaginationDto, @CurrentUser() user: any) {
    return this.agenciesService.getEmployees(id, pagination, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  @Get(':id/stats')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only', 'Agency Manager', 'Agency User')
  @RequirePermission('agencies:read')
  @ApiOperation({ summary: 'Get agency statistics' })
  @ApiParam({ name: 'id', description: 'Agency UUID' })
  getStats(@Param('id') id: string, @CurrentUser() user: any) {
    return this.agenciesService.getStats(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  @Post()
  // Phase 7A-RBAC (R-01): agency creation is the company administrator's,
  // within its company (tenant attribution unchanged); HR Manager does not
  // create agencies. Platform operations are unchanged.
  @Roles('System Admin')
  @RequirePermission('agencies:create')
  @ApiOperation({ summary: 'Create a new agency' })
  create(@Body() dto: CreateAgencyDto, @CurrentUser() user: any) {
    // Phase 1.2 (BD-05): the new record belongs to the caller's selected tenant; none selected → 403.
    requireMutationTenant(user);
    return this.agenciesService.create(dto, user?.id, user?.role, user?.tenantId);
  }

  @Patch(':id')
  @Roles('System Admin', 'HR Manager', 'Agency Manager')
  @RequirePermission('agencies:update')
  @ApiOperation({
    summary:
      'Update agency. Agency Managers can only edit their own agency, and the service strips ' +
      'protected fields (name, managerId, status, maxUsersPerAgency) from their payload.',
  })
  update(@Param('id') id: string, @Body() dto: UpdateAgencyDto, @CurrentUser() user: any) {
    return this.agenciesService.update(id, dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  @Post('bulk-assign-unassigned-tenant')
  @Roles('System Admin')
  // Phase 1.2 (BD-01, BD-03): assigns agencies to a tenant — platform SUPER only.
  @PlatformOnly('SUPER')
  @RequirePermission('agencies:update')
  @ApiOperation({
    summary:
      'SUPER-only — stamp every agency with tenantId=null to the given tenantId. ' +
      'Idempotent: agencies that already have a tenant are left untouched.',
  })
  bulkAssignUnassignedTenant(
    @Body() body: { tenantId: string },
    @CurrentUser() user: any,
  ) {
    return this.agenciesService.bulkAssignUnassignedToTenant(body?.tenantId, user?.id);
  }

  // ── Agency-wide permission overrides (admin only) ────────────────────────────

  @Get(':id/permission-overrides')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('agencies:manage-permissions')
  @ApiOperation({ summary: 'List permission overrides applied to every user of this agency' })
  async listPermissionOverrides(@Param('id') id: string, @CurrentUser() user: any) {
    await this.agenciesService.assertAgencyReachable(user, id);
    return this.agenciesService.listPermissionOverrides(id);
  }

  @Post(':id/permission-overrides')
  @Roles('System Admin')
  @RequirePermission('agencies:manage-permissions')
  @ApiOperation({ summary: 'Grant or revoke a permission for every user of this agency. Body: { permission, allow }' })
  async setPermissionOverride(
    @Param('id') id: string,
    @Body() dto: { permission?: unknown; allow?: unknown },
    @CurrentUser() user: any,
  ) {
    await this.agenciesService.assertAgencyReachable(user, id);
    return this.agenciesService.setPermissionOverride(id, dto?.permission, dto?.allow, user?.id, user);
  }

  @Delete(':id/permission-overrides/:permission')
  @Roles('System Admin')
  @RequirePermission('agencies:manage-permissions')
  @ApiOperation({ summary: 'Remove an agency-wide permission override so the agency falls back to role defaults' })
  async removePermissionOverride(
    @Param('id') id: string,
    @Param('permission') permission: string,
    @CurrentUser() user: any,
  ) {
    await this.agenciesService.assertAgencyReachable(user, id);
    return this.agenciesService.removePermissionOverride(id, permission, user?.id, user);
  }

  @Patch(':id/logo')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('agencies:update')
  @ApiOperation({ summary: 'Upload or replace the agency logo' })
  @ApiConsumes('multipart/form-data')
  // SVG is excluded — see common/storage/multer.config.ts.
  @UseInterceptors(FileInterceptor('logo', memoryUpload({
    mimeTypes: LOGO_IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  uploadLogo(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: any) {
    if (!file) throw new BadRequestException('No logo file provided');
    return this.agenciesService.uploadLogo(id, file, user?.id);
  }

  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('agencies:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft delete agency' })
  async remove(@Param('id') id: string, @CurrentUser() user: any) {
    await this.agenciesService.assertAgencyReachable(user, id);
    return this.agenciesService.remove(id, user?.id);
  }

  @Patch(':id/manager')
  @Roles('System Admin')
  @RequirePermission('agencies:update')
  @ApiOperation({ summary: 'Set the manager for an agency' })
  @ApiParam({ name: 'id', description: 'Agency UUID' })
  async setManager(@Param('id') id: string, @Body('userId') userId: string, @CurrentUser() user: any) {
    await this.agenciesService.assertAgencyReachable(user, id);
    return this.agenciesService.setManager(id, userId, user?.id);
  }
}
