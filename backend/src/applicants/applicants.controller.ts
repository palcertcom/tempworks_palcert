import { PlatformAction, TenantAggregateRead } from '../auth/tenant-authority';
import {
  Controller, Get, Post, Body, Patch, Param, Delete,
  Query, UseGuards, HttpCode, HttpStatus, Res, UseInterceptors, UploadedFile, BadRequestException, ForbiddenException, Headers,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam, ApiConsumes } from '@nestjs/swagger';
import { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { resolveAcceptLanguage } from '../common/i18n/server-translate';
import { memoryUpload, IMAGE_MIME } from '../common/storage/multer.config';
import { ApplicantsService } from './applicants.service';
import { CreateApplicantDto } from './dto/create-applicant.dto';
import { UpdateApplicantDto } from './dto/update-applicant.dto';
import { ConvertToEmployeeDto } from './dto/convert-to-employee.dto';
import { FilterApplicantsDto } from './dto/filter-applicants.dto';
import { UpsertFinancialProfileDto } from './dto/financial-profile.dto';
import { BulkActionDto, BulkActionType, AssignAgencyDto, ConvertLeadDto } from './dto/bulk-action.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { canReachTenantRecord, hasPlatformAuthority, platformLevelAtLeast, requireMutationTenant, requirementSatisfied, resolveEffectivePermissions } from '../auth/tenant-authority';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { imageNotFound, sendPersonalImage } from '../common/storage/personal-image';
import { ApplicantTenantInterceptor } from './applicant-tenant.interceptor';

@ApiTags('Applicants')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
// Phase 7A-RBAC (BD-05): every /applicants/:id route is gated by the session tenant.
@UseInterceptors(ApplicantTenantInterceptor)
@Controller('applicants')
export class ApplicantsController {
  constructor(
    private readonly applicantsService: ApplicantsService,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
  ) {}

  // ── List ──────────────────────────────────────────────────────────────────────

  @TenantAggregateRead()
  @Get()
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only')
  @RequirePermission('applicants:read')
  @ApiOperation({ summary: 'Get all applicants (tier/status/agency filters; agency users see only Candidates in their agency)' })
  findAll(@Query() filter: FilterApplicantsDto, @CurrentUser() user: any) {
    return this.applicantsService.findAll(filter, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants });
  }

  // ── Single ────────────────────────────────────────────────────────────────────

  @Get(':id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only')
  @RequirePermission('applicants:read')
  @ApiOperation({ summary: 'Get applicant by ID (includes financialProfile + agencyHistory)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  findOne(@Param('id') id: string, @CurrentUser() user: any) {
    return this.applicantsService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // Phase 1.2 (BD-46): applicant / candidate photo, private. Same
  // authorisation as viewing the applicant, then the image-only reader.
  @Get(':id/photo')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only')
  @RequirePermission('applicants:read')
  @ApiOperation({ summary: 'Applicant / candidate photo (private image bytes)' })
  async photo(@Param('id') id: string, @CurrentUser() user: any, @Res() res: Response) {
    let app: any;
    try {
      app = await this.applicantsService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
    } catch {
      throw imageNotFound();
    }
    if (!canReachTenantRecord(user, app?.tenantId ?? null)) throw imageNotFound();
    await sendPersonalImage(res, this.storage, app?.photoUrl ?? null, 'applicant photo');
  }

  // ── Public Submit ─────────────────────────────────────────────────────────────

  @Public()
  @Post('public/submit')
  @ApiOperation({ summary: 'Public application form: creates LEAD applicant (no auth)' })
  publicSubmit(@Body() dto: any) {
    return this.applicantsService.publicSubmit(dto);
  }

  // ── Create ────────────────────────────────────────────────────────────────────

  @Post()
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Agency Manager', 'Agency User')
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Create a new applicant (defaults tier=LEAD; agency users forced into own agency)' })
  create(@Body() dto: CreateApplicantDto & { tier?: string }, @CurrentUser() user: any) {
    // Phase 1.2 (BD-05): the new record belongs to the caller's selected tenant; none selected → 403.
    requireMutationTenant(user);
    return this.applicantsService.create(dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId });
  }

  // ── Update ────────────────────────────────────────────────────────────────────

  @Patch(':id')
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Agency Manager', 'Agency User')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Update applicant fields (agency users can only edit own-agency candidates)' })
  update(@Param('id') id: string, @Body() dto: UpdateApplicantDto, @CurrentUser() user: any) {
    return this.applicantsService.update(id, dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // ── Photo Upload ──────────────────────────────────────────────────────────────

  @Patch(':id/photo')
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Agency Manager')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Upload or replace applicant photo' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', memoryUpload({
    mimeTypes: IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  uploadPhoto(@Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException({ code: 'GENERIC.FILE_REQUIRED', message: 'No photo file provided' });
    return this.applicantsService.uploadPhoto(id, file);
  }

  // ── Status ────────────────────────────────────────────────────────────────────

  @Patch(':id/status')
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Agency Manager')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Update applicant status' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  updateStatus(@Param('id') id: string, @Body('status') status: string, @CurrentUser() user: any) {
    return this.applicantsService.updateStatus(id, status, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // ── Workflow Stage ────────────────────────────────────────────────────────────

  @Patch(':id/stage')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Set current workflow stage for an applicant' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  setCurrentStage(@Param('id') id: string, @Body('stageId') stageId: string, @CurrentUser() user: any) {
    return this.applicantsService.setCurrentStage(id, stageId || null, user?.id);
  }

  // §4.11 Notifications — APPLICANT_ASSIGNED_TO_ME trigger.
  // Body: { ownerUserId: string | null }. Passing null clears the
  // assignment. The new owner gets the in-app + email notification;
  // clears are silent.
  @Patch(':id/owner')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Assign / clear the owning recruiter for an applicant' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  assignOwner(
    @Param('id') id: string,
    @Body() body: { ownerUserId: string | null },
    @CurrentUser() user: any,
  ) {
    return this.applicantsService.assignOwner(id, body?.ownerUserId ?? null, user?.id);
  }

  // ── Agency-submitted candidate approval ──────────────────────────────────────

  // Phase 1.3 (REV-039): an approval decision is an operational change.
  @PlatformAction('OPERATOR')
  @Post(':id/approve')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:approve')
  @ApiOperation({ summary: 'Approve an agency-submitted candidate so they enter the internal workflow' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  approveApplicant(@Param('id') id: string, @CurrentUser() user: any) {
    return this.applicantsService.approveApplicant(id, user?.id);
  }

  // Phase 1.3 (REV-039): a rejection decision is an operational change.
  @PlatformAction('OPERATOR')
  @Post(':id/reject')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:approve')
  @ApiOperation({ summary: 'Reject an agency-submitted candidate. Optionally supply a reason in the body.' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  rejectApplicant(@Param('id') id: string, @Body('reason') reason: string, @CurrentUser() user: any) {
    return this.applicantsService.rejectApplicant(id, reason, user?.id);
  }

  // ── Convert Lead → Candidate ──────────────────────────────────────────────────

  @Post(':id/convert-to-candidate')
  @Roles('System Admin', 'HR Manager', 'Recruiter')
  @RequirePermission('applicants:convert')
  @ApiOperation({ summary: 'Promote a Lead to a Candidate (optionally assign to holding agency)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  convertLeadToCandidate(@Param('id') id: string, @Body() dto: ConvertLeadDto, @CurrentUser() user: any) {
    return this.applicantsService.convertLeadToCandidate(id, dto, user?.id);
  }

  // ── Reassign Agency ───────────────────────────────────────────────────────────

  @Patch(':id/agency')
  @Roles('System Admin', 'HR Manager', 'Recruiter')
  @RequirePermission('applicants:update')
  @ApiOperation({ summary: 'Reassign applicant to a different agency (records history)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  reassignAgency(@Param('id') id: string, @Body() dto: AssignAgencyDto, @CurrentUser() user: any) {
    return this.applicantsService.reassignAgency(id, dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // ── Financial Profile ─────────────────────────────────────────────────────────

  @Get(':id/financial')
  @Roles('System Admin', 'HR Manager', 'Finance', 'Recruiter')
  @RequirePermission('finance:read')
  @ApiOperation({ summary: 'Get financial profile (Candidates only)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  async getFinancialProfile(@Param('id') id: string, @CurrentUser() user: any) {
    // UI finding F-1: the same access as the applicant detail first.
    await this.applicantsService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
    return this.applicantsService.getFinancialProfile(id);
  }

  @Patch(':id/financial')
  @Roles('System Admin', 'HR Manager', 'Finance')
  @RequirePermission('finance:update')
  @ApiOperation({ summary: 'Create or update financial profile (Candidates only)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  upsertFinancialProfile(
    @Param('id') id: string,
    @Body() dto: UpsertFinancialProfileDto,
    @CurrentUser() user: any,
  ) {
    return this.applicantsService.upsertFinancialProfile(id, dto, user?.id);
  }

  // ── Agency History ────────────────────────────────────────────────────────────

  @Get(':id/agency-history')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter')
  @RequirePermission('applicants:read')
  @ApiOperation({ summary: 'Get agency assignment history for an applicant' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  async getAgencyHistory(@Param('id') id: string, @CurrentUser() user: any) {
    // UI finding F-1: the same access as the applicant detail first.
    await this.applicantsService.findOne(id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
    return this.applicantsService.getAgencyHistory(id);
  }

  // ── Bulk Actions ──────────────────────────────────────────────────────────────

  // Phase 1.3 (REV-039): operational by default; a DELETE action needs SUPER (see below).
  @PlatformAction('OPERATOR')
  @Post('bulk-action')
  @Roles('System Admin', 'HR Manager', 'Recruiter')
  @RequirePermission('applicants:bulk-action')
  @ApiOperation({ summary: 'Perform a bulk action on multiple applicants' })
  async bulkAction(@Body() dto: BulkActionDto, @CurrentUser() user: any) {
    // Phase 1.3 (REV-039, SEC-17): a bulk DELETE is a deletion. It needs what
    // DELETE /applicants/:id needs (System Admin / HR Manager role AND
    // `applicants:delete`, BD-07) and, for cross-tenant (platform) reach, a SUPER
    // PlatformAdmin — the POST method alone would only require OPERATOR.
    let caller = user;
    if (dto?.action === BulkActionType.DELETE) caller = await this.assertBulkDeleteAllowed(user);
    return this.applicantsService.bulkAction(
      dto,
      caller?.id,
      { role: caller?.role, agencyId: caller?.agencyId, agencyIsSystem: caller?.agencyIsSystem, tenantId: caller?.tenantId, membershipId: caller?.membershipId, requiredPlatformLevel: caller?.requiredPlatformLevel },
    );
  }

  private async assertBulkDeleteAllowed(user: any): Promise<any> {
    let caller = user;
    if (hasPlatformAuthority(user) && !platformLevelAtLeast(user?.platformLevel ?? null, 'SUPER')) {
      // Below SUPER: no platform authority for a deletion. In a foreign
      // tenant entered through platform authority there is no tenant role.
      caller = user?.roleSource === 'platform'
        ? { ...user, agencyIsSystem: false, role: '', roleId: null, roleSource: 'none' }
        : { ...user, agencyIsSystem: false };
    }
    const denied = () => new ForbiddenException({ code: 'APPLICANT.BULK_DELETE_NOT_PERMITTED', message: 'You are not permitted to delete applicants' });
    if (!caller?.role) throw denied();
    // Phase 7A (BD-07): the same rule as DELETE /applicants/:id — a listed
    // role AND applicants:delete (no role-name shortcut).
    const ok = await requirementSatisfied(caller.role, { roles: ['System Admin', 'HR Manager'], permissions: ['applicants:delete'] },
      () => resolveEffectivePermissions(this.prisma, caller));
    if (!ok) throw denied();
    return caller;
  }

  // ── CSV Export ────────────────────────────────────────────────────────────────

  @TenantAggregateRead()
  @Get('export/csv')
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Finance', 'Compliance Officer')
  @RequirePermission('applicants:export')
  @ApiOperation({ summary: 'Export applicants as CSV file (honours same filters as list endpoint, or pass ids=a,b,c to export only those rows)' })
  async exportCsv(
    @Query() filter: FilterApplicantsDto & { ids?: string },
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    // Accept `ids` either as 'a,b,c' or as repeated ?ids=a&ids=b. When
    // present, the service scopes the export to just those rows.
    const rawIds = (filter as any).ids;
    const idList: string[] | undefined = Array.isArray(rawIds)
      ? rawIds
      : typeof rawIds === 'string' && rawIds.length > 0
        ? rawIds.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;

    const { ids: _omit, ...cleanFilter } = (filter ?? {}) as any;
    const csv = await this.applicantsService.exportCsv(
      cleanFilter,
      { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants },
      idList,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="applicants-${Date.now()}.csv"`);
    res.send(csv);
  }

  // ── XLSX Export ───────────────────────────────────────────────────────────────

  @TenantAggregateRead()
  @Get('export/xlsx')
  @Roles('System Admin', 'HR Manager', 'Recruiter', 'Finance', 'Compliance Officer')
  @RequirePermission('applicants:export')
  @ApiOperation({ summary: 'Export applicants as an Excel (.xlsx) file. Pass ids=a,b,c to export only the selected rows; otherwise honours the same filters as the list endpoint.' })
  async exportExcel(
    @Query() filter: FilterApplicantsDto & { ids?: string },
    @CurrentUser() user: any,
    @Res() res: Response,
    @Headers('accept-language') acceptLanguage?: string,
  ) {
    const rawIds = (filter as any).ids;
    const idList: string[] | undefined = Array.isArray(rawIds)
      ? rawIds
      : typeof rawIds === 'string' && rawIds.length > 0
        ? rawIds.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;

    const { ids: _omit, ...cleanFilter } = (filter ?? {}) as any;
    const buffer = await this.applicantsService.exportExcel(
      cleanFilter,
      { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, readTenants: user?.readTenants },
      idList,
      resolveAcceptLanguage(acceptLanguage),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="applicants-${Date.now()}.xlsx"`);
    res.send(buffer);
  }

  // ── Convert to Employee ───────────────────────────────────────────────────────

  @Post(':id/convert')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:convert')
  @ApiOperation({ summary: 'Convert Candidate to employee (CANDIDATE tier required)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  convertToEmployee(@Param('id') id: string, @Body() dto: ConvertToEmployeeDto, @CurrentUser() user: any) {
    return this.applicantsService.convertToEmployee(id, dto, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId, membershipId: user?.membershipId, requiredPlatformLevel: user?.requiredPlatformLevel });
  }

  // ── Delete ────────────────────────────────────────────────────────────────────

  @Delete(':id')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft delete applicant' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.applicantsService.remove(id, user?.id, { role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem });
  }

  // ── Candidate Delete Requests ─────────────────────────────────────────────────

  @Post('delete-requests')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:delete')
  @ApiOperation({ summary: 'List all candidate delete requests' })
  getDeleteRequests(@Query() query: any, @CurrentUser() user: any) {
    return this.applicantsService.getDeleteRequests(query, { agencyIsSystem: user?.agencyIsSystem, tenantId: user?.tenantId });
  }

  @Patch('delete-requests/:requestId')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:delete')
  @ApiOperation({ summary: 'Approve or reject a candidate delete request' })
  @ApiParam({ name: 'requestId', description: 'Delete Request UUID' })
  reviewDeleteRequest(
    @Param('requestId') requestId: string,
    @Body() dto: { status: 'APPROVED' | 'REJECTED'; reviewNotes?: string },
    @CurrentUser() user: any,
  ) {
    return this.applicantsService.reviewDeleteRequest(requestId, dto?.status, dto?.reviewNotes, user);
  }

  // Phase 7A-RBAC (R-10): submitting is its own permission. It never implies
  // applicants:delete (direct deletion) or deciding a request.
  @Post(':id/delete-request')
  @Roles('Agency Manager', 'Agency User')
  @RequirePermission('applicants:request-delete')
  @ApiOperation({ summary: 'Submit a delete request for a candidate of the caller\'s own agency (agency users only)' })
  @ApiParam({ name: 'id', description: 'Applicant UUID' })
  requestDelete(
    @Param('id') id: string,
    @Body('reason') reason: string,
    @CurrentUser() user: any,
  ) {
    return this.applicantsService.requestDelete(id, reason, user);
  }
}
