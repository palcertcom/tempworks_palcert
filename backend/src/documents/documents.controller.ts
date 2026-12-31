import { PlatformAction } from '../auth/tenant-authority';
import { TenantAggregateRead } from '../auth/tenant-authority';
import {
  Controller, Get, Post, Body, Patch, Param, Delete,
  Query, UseGuards, HttpCode, HttpStatus, UseInterceptors,
  UploadedFile, BadRequestException, ForbiddenException, Res, Req, ParseUUIDPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryUpload, DOCUMENT_MIME } from '../common/storage/multer.config';
import {
  ApiTags, ApiOperation, ApiResponse, ApiBearerAuth,
  ApiParam, ApiConsumes, ApiBody,
} from '@nestjs/swagger';
import { applyPrivateFileHeaders, sendStoredFile } from '../common/storage/file-response';
import { DocumentsService } from './documents.service';
import { CreateDocumentDto } from './dto/create-document.dto';
import { VerifyDocumentDto } from './dto/verify-document.dto';
import { RevertVerificationDto } from './dto/revert-verification.dto';
import { FilterDocumentsDto } from './dto/filter-documents.dto';
import { RenewDocumentDto } from './dto/renew-document.dto';
import { MuteDocumentNotificationsDto } from './dto/mute-document-notifications.dto';
import { DocumentCountsQueryDto } from './dto/document-counts-query.dto';
import { EntityDocumentsQueryDto } from './dto/entity-documents-query.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { documentPrincipal } from './document-access.policy';
import { verifyPublicUploadToken } from '../applicants/public-application-capability';
import {
  BulkDownloadDto, DOCUMENT_EDITABLE_FIELDS, DocTypePermissionDto, UpdateDocumentMetadataDto,
} from './dto/update-document-metadata.dto';

/**
 * Phase 1.1-B (SEC-02) — PATCH /documents/:id accepts ONLY the allow-listed
 * metadata fields. The global ValidationPipe strips unknown keys silently;
 * for this route an attempt to set a protected field (owner, tenant,
 * status, verification, file, archive, deletion or audit fields) is
 * rejected explicitly so it can never look like it succeeded.
 */
function rejectProtectedDocumentFields(rawBody: unknown): void {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) return;
  const allowed = new Set<string>(DOCUMENT_EDITABLE_FIELDS);
  const refused = Object.keys(rawBody as Record<string, unknown>).filter((k) => !allowed.has(k));
  if (refused.length) {
    throw new BadRequestException({
      code: 'DOCUMENT.FIELD_NOT_EDITABLE',
      message: `These fields cannot be changed here: ${refused.join(', ')}`,
      params: { fields: refused.join(', ') },
    });
  }
}

const fileInterceptor = (_optional = false) =>
  FileInterceptor('file', memoryUpload({
    mimeTypes: DOCUMENT_MIME,
    maxBytes: parseInt(process.env.MAX_FILE_SIZE || '10485760'),
  }));

@ApiTags('Documents')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  // ── List ───────────────────────────────────────────────────────────────────

  @TenantAggregateRead()
  @Get()
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Get all documents (filterable, sortable, paginated)' })
  findAll(@Query() filter: FilterDocumentsDto, @CurrentUser() user: any) {
    return this.documentsService.findAll(filter, documentPrincipal(user));
  }

  @Get('expiring')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Get documents expiring within N days' })
  getExpiring(@Query('days') days: number | undefined, @CurrentUser() user: any) {
    return this.documentsService.getExpiringDocuments(days || 30, documentPrincipal(user));
  }

  @TenantAggregateRead()
  @Get('kpis')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'KPI counters (valid / expiringSoon / expired / pending) for the same scope as findAll' })
  getKpis(@Query() filter: FilterDocumentsDto, @CurrentUser() user: any) {
    return this.documentsService.getKpis(filter, documentPrincipal(user));
  }

  // Phase 3 (TW-007, approved decision 1.1): the dashboard's document
  // counters. Same roles / permission and the same aggregate read scope as
  // the list and KPIs (RolesGuard evaluates documents:read per tenant for
  // ?tenantScope=all), so the dashboard permission alone grants nothing here.
  @TenantAggregateRead()
  @Get('counters')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Dashboard document counters with their tenant scope (same scope and rules as the list)' })
  getCounters(@Query() filter: FilterDocumentsDto, @Query('tenantScope') tenantScope: string | undefined, @CurrentUser() user: any) {
    return this.documentsService.dashboardCounters(filter, documentPrincipal(user), { scopeAll: String(tenantScope ?? '').trim().toLowerCase() === 'all' });
  }

  @Get('entity-counts')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Count visible active documents for a batch of employees or applicants' })
  entityCounts(@Query() query: DocumentCountsQueryDto, @CurrentUser() user: any) {
    return this.documentsService.entityCounts(query, documentPrincipal(user));
  }

  @Get('entity/:entityType/:entityId')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Get all documents for a specific entity (Candidate / Employee)' })
  @ApiParam({ name: 'entityType', description: 'EMPLOYEE | APPLICANT | AGENCY | USER' })
  @ApiParam({ name: 'entityId', description: 'Entity UUID' })
  findByEntity(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query() pagination: EntityDocumentsQueryDto,
    @CurrentUser() user: any,
  ) {
    return this.documentsService.findByEntity(entityType, entityId, pagination, documentPrincipal(user));
  }

  @Get(':id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  // attendance:read lets an attendance manager open a day's proof file;
  // the service restricts such callers to ATTENDANCE-linked documents.
  @RequirePermission('documents:read', 'attendance:read')
  @ApiOperation({ summary: 'Get document by internal UUID' })
  findOne(@Param('id') id: string, @CurrentUser() user: any) {
    return this.documentsService.findOne(id, documentPrincipal(user));
  }

  // ── File proxy ─────────────────────────────────────────────────────────────
  // Streams the document bytes from storage (Spaces / disk) through the API
  // origin. The browser cannot fetch Spaces URLs directly because the bucket
  // has no CORS headers; this same-origin proxy unblocks the front-end PDF
  // bundler and any other client that needs to read raw bytes.

  @Get(':id/file')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  // attendance:read lets an attendance manager stream a day's proof
  // file; the service restricts such callers to ATTENDANCE-linked docs.
  @RequirePermission('documents:read', 'attendance:read')
  @ApiOperation({ summary: 'Stream the document file bytes (CORS-safe proxy)' })
  async streamFile(
    @Param('id') id: string,
    @Query('download') download: string | undefined,
    @Res() res: Response,
    @CurrentUser() user: any,
  ) {
    // Phase 1.1-C (REV-026): the only read path for a confidential document's
    // bytes. Authorised per request by the central policy; private,
    // non-cacheable response (common/storage/file-response.ts).
    const file = await this.documentsService.readDocumentBytes(id, documentPrincipal(user));
    sendStoredFile(res, file, download === '1' || download === 'true' ? 'attachment' : 'inline');
  }

  // ── Bulk download ──────────────────────────────────────────────────────────

  // Phase 1.3 (REV-039): a bulk download only reads, although it is a POST; every document is still authorised individually.
  @PlatformAction('SUPPORT')
  @Post('bulk-download')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  // Phase 7A-RBAC (D-02 class 4): a read-only ZIP of documents the caller may
  // read — documents:read, not documents:create. Every document is still
  // authorised individually (tenant, private storage, BD-10, limits); Finance
  // holds no default documents:read (R-09).
  @RequirePermission('documents:read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Download multiple documents as a structured ZIP archive' })
  async bulkDownload(@Body() dto: BulkDownloadDto, @Res() res: Response, @CurrentUser() user: any) {
    return this.sendArchive(dto, res, user);
  }

  async sendArchive(dto: BulkDownloadDto, res: Response, user: any, revalidate?: () => Promise<void>) {
    // Phase 1.1-C (REV-031): a client that disconnects cancels the build
    // between files (bounded limits: DocumentsService.bulkLimits()).
    const ac = new AbortController();
    // `res` 'close' before end() = the client went away (req 'close' also
    // fires once the body has been read, so it is not used).
    const onClose = () => { if (!res.writableEnded) ac.abort(); };
    res.on('close', onClose);
    try {
      let included = 0;
      const buffer = await this.documentsService.createBulkDownloadArchive(
        dto.ids, documentPrincipal(user), ac.signal, count => { included = count; },
      );
      if (ac.signal.aborted) return;
      await revalidate?.();
      if (ac.signal.aborted) return;
      applyPrivateFileHeaders(res);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="documents_${Date.now()}.zip"; count=${included}`);
      res.setHeader('Content-Length', buffer.length);
      res.end(buffer);
    } finally {
      res.off('close', onClose);
    }
  }

  // ── Public upload (no auth) ────────────────────────────────────────────────
  // SECURITY: This endpoint is unauthenticated by design — it backs the public
  // /apply form. The shared `fileInterceptor` enforces the document MIME
  // allow-list and the MAX_FILE_SIZE cap, but the route is still abusable as
  // a free file host. TODO(security): rate-limit per IP, add a short-lived
  // upload token issued by /apply form load, or front it behind a CAPTCHA.

  @Public()
  @Post('public/upload')
  @UseInterceptors(fileInterceptor())
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Public document upload for applicant form submissions (no auth)' })
  @ApiBody({
    schema: {
      type: 'object', required: ['file', 'entityId', 'name'],
      properties: {
        file:             { type: 'string', format: 'binary' },
        entityId:         { type: 'string' },
        name:             { type: 'string' },
        documentTypeName: { type: 'string' },
        uploadToken:      { type: 'string', description: 'Returned by POST /applicants/public/submit; bound to entityId' },
      },
    },
  })
  async publicUpload(
    @UploadedFile() file: Express.Multer.File,
    @Body('entityId') entityId: string,
    @Body('name') name: string,
    @Body('documentTypeName') documentTypeName: string,
    @Body('sectionKey') sectionKey: string | undefined,
    @Body('uploadToken') uploadToken: string | undefined,
  ) {
    if (!file)     throw new BadRequestException({ code: 'GENERIC.FILE_REQUIRED', message: 'File is required' });
    if (!entityId) throw new BadRequestException({ code: 'DOCUMENT.ENTITY_ID_REQUIRED', message: 'entityId is required' });
    // Phase 1.1-C (SEC-15): the upload must carry the capability the submit
    // response issued for THIS applicant. Checked before any database or
    // storage work; one generic 403 for missing, malformed, expired or
    // foreign tokens.
    if (!verifyPublicUploadToken(uploadToken, entityId)) {
      throw new ForbiddenException({ code: 'DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED', message: 'Upload not authorized for this application' });
    }
    return this.documentsService.publicCreate(file, entityId, name || file.originalname, documentTypeName || 'Other', sectionKey);
  }

  // ── Authenticated upload ───────────────────────────────────────────────────

  @Post('upload')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter')
  @RequirePermission('documents:create')
  @UseInterceptors(fileInterceptor())
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a document with file (authenticated)' })
  @ApiBody({
    schema: {
      type: 'object', required: ['file', 'name', 'documentTypeId', 'entityType', 'entityId'],
      properties: {
        file:           { type: 'string', format: 'binary' },
        name:           { type: 'string' },
        documentTypeId: { type: 'string' },
        entityType:     { type: 'string' },
        entityId:       { type: 'string' },
        issueDate:      { type: 'string', format: 'date' },
        expiryDate:     { type: 'string', format: 'date' },
        issueCountry:   { type: 'string' },
        issuer:         { type: 'string' },
        documentNumber: { type: 'string' },
        notes:          { type: 'string' },
      },
    },
  })
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateDocumentDto,
    @CurrentUser() user: any,
  ) {
    if (!file) throw new BadRequestException({ code: 'GENERIC.FILE_REQUIRED', message: 'File is required' });
    return this.documentsService.create(dto, file, documentPrincipal(user));
  }

  // ── Renew ──────────────────────────────────────────────────────────────────

  @Post(':id/renew')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter')
  @RequirePermission('documents:create')
  @UseInterceptors(fileInterceptor(true))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Renew a document — upload the new file; the original is auto-archived',
    description: 'A new document file is REQUIRED. Creates a new PENDING document linked to the original, then archives the original (kept in history, removed from the active set).',
  })
  async renew(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: RenewDocumentDto,
    @CurrentUser() user: any,
  ) {
    return this.documentsService.renew(id, dto, file, documentPrincipal(user));
  }

  // ── Verify / reject ────────────────────────────────────────────────────────

  @Post(':id/verify')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  // Approve/reject changes the document's status — an edit action — so
  // it is governed by documents:update, which is the "Documents → Edit"
  // toggle in the Roles UI (the UI exposes only View/Create/Edit/Delete;
  // there is no Verify column). The on-screen buttons gate on the same
  // key, so visibility == capability and admins control who can approve
  // via Documents → Edit. OR-semantics with @Roles keep built-in roles.
  @RequirePermission('documents:update')
  @ApiOperation({ summary: 'Verify (approve) or reject a document' })
  verify(@Param('id') id: string, @Body() dto: VerifyDocumentDto, @CurrentUser() user: any) {
    return this.documentsService.verify(id, dto, documentPrincipal(user));
  }

  // Phase 2 (BD-24): withdraw a verification decision (VERIFIED / REJECTED →
  // PENDING) with a mandatory reason. Its own permission; metadata updates
  // can never change the verification status.
  // Phase 7A (BD-07 with BD-24): BD-24 defines this capability by its own
  // permission alone ("authorized users"); under BD-07 a role list would make
  // an explicit grant to any other role ineffective, so the route is
  // permission-only — System Admin needs the grant like everyone else.
  @Post(':id/revert-verification')
  @RequirePermission('documents:revert-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Return a verified or rejected document to pending (reason required)' })
  revertVerification(@Param('id') id: string, @Body() dto: RevertVerificationDto, @CurrentUser() user: any) {
    return this.documentsService.revertVerification(id, dto, documentPrincipal(user));
  }

  // ── Update metadata ────────────────────────────────────────────────────────

  @Patch(':id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('documents:update')
  @ApiOperation({ summary: 'Update document metadata' })
  update(@Param('id') id: string, @Body() dto: UpdateDocumentMetadataDto, @Req() req: any, @CurrentUser() user: any) {
    rejectProtectedDocumentFields(req?.body);
    return this.documentsService.update(id, dto, documentPrincipal(user));
  }

  // ── Archive (manual "No longer valid") ─────────────────────────────────────

  @Post(':id/archive')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('documents:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive a document ("No longer valid") — keeps it in history, hides it from active views' })
  archive(@Param('id') id: string, @CurrentUser() user: any) {
    return this.documentsService.archive(id, documentPrincipal(user));
  }

  // ── Phase 5 (TW-023): per-document notification mute ──────────────────────

  @Post(':id/notifications/mute')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('documents:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mute the expiry reminders of one document (reason required, audited)' })
  muteNotifications(@Param('id') id: string, @Body() dto: MuteDocumentNotificationsDto, @CurrentUser() user: any) {
    return this.documentsService.muteNotifications(id, dto.reason, documentPrincipal(user));
  }

  @Delete(':id/notifications/mute')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('documents:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift the notification mute of one document (audited)' })
  unmuteNotifications(@Param('id') id: string, @CurrentUser() user: any) {
    return this.documentsService.unmuteNotifications(id, documentPrincipal(user));
  }

  @Post(':id/unarchive')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('documents:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore an archived document to the active set' })
  unarchive(@Param('id') id: string, @CurrentUser() user: any) {
    return this.documentsService.unarchive(id, documentPrincipal(user));
  }

  // ── Delete ─────────────────────────────────────────────────────────────────

  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('documents:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete a document (System Admin only)' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.documentsService.remove(id, documentPrincipal(user));
  }

  // ── Document-type permission matrix ───────────────────────────────────────

  @Get('type-permissions/:documentTypeId')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Get per-role permissions for a document type' })
  getDocTypePermissions(@Param('documentTypeId') documentTypeId: string) {
    return this.documentsService.getDocTypePermissions(documentTypeId);
  }

  @Post('type-permissions/:documentTypeId/:roleId')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('documents:create')
  @ApiOperation({ summary: 'Set permissions for a role on a specific document type' })
  upsertDocTypePermission(
    @Param('documentTypeId', new ParseUUIDPipe()) documentTypeId: string,
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() body: DocTypePermissionDto,
  ) {
    return this.documentsService.upsertDocTypePermission(documentTypeId, roleId, body);
  }
}
