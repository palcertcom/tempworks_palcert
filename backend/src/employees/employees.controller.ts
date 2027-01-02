import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { TenantAggregateRead } from '../auth/tenant-authority';
import { Controller, Get, Post, Body, Patch, Param, Delete, Query, UseGuards, UseInterceptors, UploadedFile, BadRequestException, ForbiddenException, NotFoundException, Res, Headers } from '@nestjs/common';
import { Response } from 'express';
import { resolveAcceptLanguage } from '../common/i18n/server-translate';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryUpload, IMAGE_MIME } from '../common/storage/multer.config';
import { EmployeesService, EmployeeListQuery } from './employees.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

const ALL_ROLES = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only'];
// UI finding F-6 (decision of 1 January 2027): Agency Manager and Agency User
// may read the employees of their own agency, plus those another agency shared
// with theirs (canView). Read only: the list, its counters, the detail and the
// photo. The agency scope is enforced in EmployeesService (an agency role is
// always scoped to its agency, and one with no agency sees nothing). Exports,
// sub-resources and every write keep their own role lists.
export const AGENCY_READ_ROLES = ['Agency Manager', 'Agency User'];
const READ_ROLES = [...ALL_ROLES, ...AGENCY_READ_ROLES];
const WRITE_ROLES = ['System Admin', 'HR Manager'];
const ADMIN_ROLES = ['System Admin', 'HR Manager'];

import { documentPrincipal } from '../documents/document-access.policy';
import { canReachTenantRecord, recordTenantOf, requireMutationTenant, sessionTenantRecordWhere } from '../auth/tenant-authority';
import { StorageService } from '../common/storage/storage.service';
import { imageNotFound, sendPersonalImage } from '../common/storage/personal-image';
import { guardBoolean } from '../common/validation/body-guards';
import { isAgencyEditor } from './employee-agency-edit';
@ApiTags('Employees')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('employees')
export class EmployeesController {
  constructor(
    private employeesService: EmployeesService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Phase 2 (BD-25, TW-010): KPI counters for the applied list filters —
   * the same predicate (tenant scope / authorized aggregate, agency
   * visibility, search, status, date range) as GET /employees.
   */
  @TenantAggregateRead()
  @Get('kpis')
  @Roles(...READ_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Employee KPI counters for the applied list filters' })
  kpis(
    @Query() query: EmployeeListQuery,
    @CurrentUser() user: any,
  ) {
    return this.employeesService.kpis(query, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants });
  }

  @TenantAggregateRead()
  @Get()
  @Roles(...READ_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'List employees with pagination and filters' })
  findAll(
    @Query() query: EmployeeListQuery,
    @CurrentUser() user: any,
  ) {
    return this.employeesService.findAll(query, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants });
  }

  // ── XLSX Export ─────────────────────────────────────────────────────────────
  // Declared above the `:id` route so Nest doesn't treat "export" as an id.
  @TenantAggregateRead()
  @Get('export/xlsx')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Export employees as an Excel (.xlsx) file. Pass ids=a,b,c to export the selected rows only; otherwise the filter set is used. External tenants are scoped to grants with canView=true.' })
  async exportExcel(
    @Query() query: EmployeeListQuery & { ids?: string },
    @CurrentUser() user: any,
    @Res() res: Response,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const rawIds = (query as any).ids;
    const idList: string[] | undefined = Array.isArray(rawIds)
      ? rawIds
      : typeof rawIds === 'string' && rawIds.length > 0
        ? rawIds.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;

    const { ids: _omit, ...cleanQuery } = (query ?? {}) as any;
    const buffer = await this.employeesService.exportExcel(
      cleanQuery,
      // Phase 1.3 (REV-038): the export follows the same tenant scope as the
      // list (selected tenant, or the authorized aggregate set) — it used to
      // receive no tenant at all.
      { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants },
      idList,
      resolveAcceptLanguage(acceptLanguage),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="employees-${Date.now()}.xlsx"`);
    res.send(buffer);
  }

  @Get(':id')
  @Roles(...READ_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee by ID' })
  async findOne(@Param('id') id: string, @CurrentUser() user: any) {
    const emp = await this.readable(id, user);
    // Agency roles edit only where their agency holds a canEdit grant; the
    // screen reads this flag instead of the role's employees:update.
    if (isAgencyEditor(user?.role))
      return { ...emp, viewerCanEdit: await this.employeesService.agencyCanEdit(id, user?.agencyId) };
    return emp;
  }

  /**
   * The employee as the caller may open it: agency access (own agency or a
   * view grant) and, Phase 1.2 (BD-05), the same session-tenant rule as the
   * list — a record of another tenant is indistinguishable from a missing
   * one. Every per-employee read goes through it (UI finding F-1: the
   * workflow, training, performance, financial-profile and agency-access
   * views read the record with no caller).
   */
  private async readable(id: string, user: any): Promise<any> {
    const emp: any = await this.employeesService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
    if (sessionTenantRecordWhere(user) && recordTenantOf(emp) !== (user?.tenantId ?? null)) {
      throw new NotFoundException('Employee not found');
    }
    return emp;
  }

  // Phase 1.2 (BD-46): the employee photo is private. Same authorisation as
  // viewing the employee (employees:read, tenant scope, agency grants), then
  // the image-only safe reader. 404 IMAGE.NOT_FOUND → the SPA placeholder.
  @Get(':id/photo')
  @Roles(...READ_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Employee photo (private image bytes)' })
  async photo(@Param('id') id: string, @CurrentUser() user: any, @Res() res: Response) {
    let emp: any;
    try {
      emp = await this.employeesService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
    } catch {
      throw imageNotFound();
    }
    if (!canReachTenantRecord(user, emp?.tenantId ?? null)) throw imageNotFound();
    await sendPersonalImage(res, this.storage, emp?.photoUrl ?? null, 'employee photo');
  }

  // ── Per-employee agency access grants (admin only) ──────────────────────────

  @Get(':id/agency-access')
  @Roles(...ADMIN_ROLES)
  @RequirePermission('employees:manage-agency-access')
  @ApiOperation({ summary: 'List agencies that have been granted access to this employee' })
  async listAgencyAccess(@Param('id') id: string, @CurrentUser() user: any) {
    const emp = await this.readable(id, user);
    // The grants stay with the employee's own agency, as the grant writes.
    if (user?.agencyIsSystem !== true && emp?.agencyId !== user?.agencyId) {
      throw new ForbiddenException('Access to this employee has not been granted to your agency');
    }
    return this.employeesService.listAgencyAccess(id);
  }

  @Post(':id/agency-access')
  @Roles(...ADMIN_ROLES)
  @RequirePermission('employees:manage-agency-access')
  @ApiOperation({ summary: 'Grant or update an agency\'s access to this employee. Body: { agencyId, notes?, canView?, canEdit? }. Defaults: canView=true, canEdit=true.' })
  grantAgencyAccess(
    @Param('id') id: string,
    @Body() dto: { agencyId: string; notes?: string; canView?: boolean; canEdit?: boolean },
    @CurrentUser('id') actorId: string,
  ) {
    return this.employeesService.grantAgencyAccess(
      id,
      dto.agencyId,
      { notes: dto.notes, canView: dto.canView, canEdit: dto.canEdit },
      actorId,
    );
  }

  @Patch(':id/agency-access/:agencyId')
  @Roles(...ADMIN_ROLES)
  @RequirePermission('employees:manage-agency-access')
  @ApiOperation({ summary: 'Update an existing agency-access grant. Body: { canView?, canEdit?, notes? }. If both flags end up false the grant row is deleted.' })
  updateAgencyAccess(
    @Param('id') id: string,
    @Param('agencyId') agencyId: string,
    @Body() dto: { canView?: boolean; canEdit?: boolean; notes?: string },
    @CurrentUser('id') actorId: string,
  ) {
    return this.employeesService.updateAgencyAccess(id, agencyId, dto, actorId);
  }

  @Delete(':id/agency-access/:agencyId')
  @Roles(...ADMIN_ROLES)
  @RequirePermission('employees:manage-agency-access')
  @ApiOperation({ summary: 'Revoke a specific agency\'s access to this employee (deletes the grant row).' })
  revokeAgencyAccess(
    @Param('id') id: string,
    @Param('agencyId') agencyId: string,
  ) {
    return this.employeesService.revokeAgencyAccess(id, agencyId);
  }

  @Get(':id/documents')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee documents (active by default; ?archived=archived|all for history)' })
  getDocuments(@Param('id') id: string, @Query('archived') archived: string | undefined, @CurrentUser() user: any) {
    return this.employeesService.getDocuments(id, archived, user, documentPrincipal(user));
  }

  @Get(':id/workflow')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee workflow stages' })
  async getWorkflow(@Param('id') id: string, @CurrentUser() user: any) {
    await this.readable(id, user);
    return this.employeesService.getWorkflow(id);
  }

  @Get(':id/compliance')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee compliance status' })
  getCompliance(@Param('id') id: string, @CurrentUser() user: any) {
    return this.employeesService.getCompliance(id, user, documentPrincipal(user));
  }

  @Get(':id/certifications')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee certifications' })
  getCertifications(@Param('id') id: string, @CurrentUser() user: any) {
    return this.employeesService.getCertifications(id, user, documentPrincipal(user));
  }

  @Get(':id/training')
  @Roles(...ALL_ROLES)
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee training history' })
  async getTraining(@Param('id') id: string, @CurrentUser() user: any) {
    await this.readable(id, user);
    return this.employeesService.getTraining(id);
  }

  @Get(':id/performance')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Read Only')
  @RequirePermission('employees:read')
  @ApiOperation({ summary: 'Get employee performance metrics' })
  async getPerformance(@Param('id') id: string, @CurrentUser() user: any) {
    await this.readable(id, user);
    return this.employeesService.getPerformance(id);
  }

  @Get(':id/financial-profile')
  @Roles('System Admin', 'HR Manager', 'Finance', 'Compliance Officer', 'Read Only')
  @RequirePermission('finance:read')
  @ApiOperation({ summary: 'Get the banking/salary profile for an employee (from applicant financial profile via employeeId link)' })
  async getFinancialProfile(@Param('id') id: string, @CurrentUser() user: any) {
    await this.readable(id, user);
    return this.employeesService.getFinancialProfile(id);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  @RequirePermission('employees:create')
  @ApiOperation({ summary: 'Create new employee' })
  create(@Body() dto: CreateEmployeeDto, @CurrentUser() user: any) {
    // Phase 1.2 (BD-05): the new record belongs to the caller's selected tenant; none selected → 403.
    requireMutationTenant(user);
    return this.employeesService.create(dto, user?.id, {
      role: user?.role,
      agencyId: user?.agencyId,
      agencyIsSystem: user?.agencyIsSystem,
      tenantId: user?.tenantId,
    });
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  @RequirePermission('employees:update')
  @ApiOperation({ summary: 'Update employee' })
  // Phase 1.3 (SEC-21): a validated DTO (class) so the global ValidationPipe
  // whitelist applies — only the documented employee fields are writable;
  // id, deletedAt / audit metadata, ownership and server-owned fields are
  // stripped. tenantId stays SUPER-only (applySuperTenantReassignment).
  update(@Param('id') id: string, @Body() dto: UpdateEmployeeDto, @CurrentUser() user: any) {
    return this.employeesService.update(id, dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId });
  }

  @Patch(':id/photo')
  @Roles(...WRITE_ROLES)
  @RequirePermission('employees:update')
  @ApiOperation({ summary: 'Upload or replace employee photo' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', memoryUpload({
    mimeTypes: IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  uploadPhoto(@Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No photo file provided');
    return this.employeesService.uploadPhoto(id, file);
  }

  @Patch(':id/status')
  @Roles(...WRITE_ROLES)
  @RequirePermission('employees:update')
  @ApiOperation({ summary: 'Update employee status' })
  updateStatus(@Param('id') id: string, @Body('status') status: string, @CurrentUser() user: any) {
    return this.employeesService.updateStatus(id, status, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // §4.11 EMPLOYEE_PROFILE_LOCKED trigger. Body: { locked: boolean }.
  // Toggling the lock notifies the affected employee user account + HR.
  @Patch(':id/profile-lock')
  @Roles(...WRITE_ROLES)
  @RequirePermission('employees:update')
  @ApiOperation({ summary: 'Lock or unlock an employee\'s self-edit access' })
  setProfileLock(
    @Param('id') id: string,
    @Body() body: { locked?: unknown },
    @CurrentUser() user: any,
  ) {
    // Phase 7A (E3): a boolean is required — the string "false" used to LOCK
    // the profile (!!"false" === true).
    const locked = guardBoolean(body?.locked, 'locked') as boolean;
    return this.employeesService.setProfileLock(id, locked, user?.id, {
      role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem,
    });
  }

  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('employees:delete')
  @ApiOperation({ summary: 'Delete employee (soft delete)' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.employeesService.remove(id, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }
}
