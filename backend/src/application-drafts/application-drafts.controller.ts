import {
  BadRequestException, Body, Controller, Delete, Get, Param, Post, Put,
  Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryUpload, IMAGE_MIME, DOCUMENT_MIME } from '../common/storage/multer.config';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApplicationDraftsService } from './application-drafts.service';
import { SaveDraftDto } from './dto/save-draft.dto';
import { SubmitDraftDto } from './dto/submit-draft.dto';
import type { Response } from 'express';
import { StorageService } from '../common/storage/storage.service';
import { sendPersonalImage } from '../common/storage/personal-image';
import { fileNotFound, readConfidentialFile } from '../common/storage/confidential-file';
import { sendStoredFile } from '../common/storage/file-response';

const ROLES_THAT_CREATE_APPLICANTS = [
  'System Admin', 'HR Manager', 'Recruiter', 'Agency Manager', 'Agency User',
];

@ApiTags('Application Drafts')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('application-drafts')
export class ApplicationDraftsController {
  constructor(
    private readonly service: ApplicationDraftsService,
    private readonly storage: StorageService,
  ) {}

  @Get('mine')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Get the caller\'s open applicant draft, or null.' })
  getMine(@CurrentUser('id') userId: string) {
    return this.service.getMine(userId);
  }

  @Put('mine')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Upsert the caller\'s open draft. Body: { formData, jobAdId? }.' })
  saveMine(
    @CurrentUser('id') userId: string,
    @Body() dto: SaveDraftDto,
  ) {
    return this.service.saveMine(userId, dto);
  }

  @Delete('mine')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Discard the caller\'s open draft (idempotent).' })
  deleteMine(@CurrentUser('id') userId: string) {
    return this.service.deleteMine(userId);
  }

  @Post('mine/submit')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({
    summary:
      'Finalise the caller\'s draft: create the Applicant (Lead) via the shared ' +
      'applicants service and delete the draft on success. Body: CreateApplicantDto ' +
      'shape with applicationData blob, same as POST /applicants.',
  })
  submitMine(@CurrentUser() user: any, @Body() dto: SubmitDraftDto) {
    return this.service.submitMine(
      { id: user?.id, role: user?.role, agencyId: user?.agencyId, agencyIsSystem: user?.agencyIsSystem },
      dto,
    );
  }

  // ── Photo ──────────────────────────────────────────────────────────────
  @Post('mine/photo')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Attach / replace the draft\'s profile photo.' })
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', memoryUpload({
    mimeTypes: IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  uploadPhoto(@CurrentUser('id') userId: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No photo file provided');
    return this.service.uploadPhoto(userId, file);
  }

  // Phase 1.2 (BD-46 / BD-47): the draft photo and draft documents are read
  // through these routes only. The capability is narrow: the draft of the
  // AUTHENTICATED caller (createdById), nobody else's, and only while the
  // draft exists. No locator is returned by any draft response.
  @Get('mine/photo')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'The caller\'s draft photo (image bytes, private).' })
  async readPhoto(@CurrentUser('id') userId: string, @Res() res: Response) {
    const draft = await this.service.getMine(userId);
    await sendPersonalImage(res, this.storage, draft?.photoUrl ?? null, 'draft photo');
  }

  @Get('mine/documents/:docId/file')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'A supporting document of the caller\'s draft (private bytes).' })
  async readDocument(@CurrentUser('id') userId: string, @Param('docId') docId: string, @Res() res: Response) {
    const draft = await this.service.getMine(userId);
    const docs: any[] = Array.isArray(draft?.documents) ? draft.documents : [];
    const entry = docs.find((d) => d && d.id === docId);
    if (!entry || typeof entry.url !== 'string') throw fileNotFound();
    // Only a locator under this draft's own document prefix is read.
    const key = this.storage.extractKeyFromUrl(entry.url) ?? '';
    if (!key.startsWith(`application-drafts/${draft.id}/docs/`)) throw fileNotFound();
    const buffer = await readConfidentialFile(this.storage, entry.url, 'draft document');
    sendStoredFile(res, { buffer, mimeType: entry.mimeType, name: entry.name }, 'inline');
  }

  @Delete('mine/photo')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Remove the draft\'s profile photo.' })
  deletePhoto(@CurrentUser('id') userId: string) {
    return this.service.deletePhoto(userId);
  }

  // ── Supporting documents ───────────────────────────────────────────────
  @Post('mine/documents')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a supporting document to the draft. Body: file + name + documentTypeName.' })
  @ApiBody({
    schema: {
      type: 'object', required: ['file'],
      properties: {
        file:             { type: 'string', format: 'binary' },
        name:             { type: 'string' },
        documentTypeName: { type: 'string' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', memoryUpload({
    mimeTypes: DOCUMENT_MIME,
    maxBytes: parseInt(process.env.MAX_FILE_SIZE || '10485760'),
  })))
  uploadDocument(
    @CurrentUser('id') userId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('name') name: string,
    @Body('documentTypeName') documentTypeName: string,
    @Body('sectionKey') sectionKey: string,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    return this.service.uploadDocument(
      userId,
      file,
      name || file.originalname,
      documentTypeName || 'Other',
      sectionKey || undefined,
    );
  }

  @Delete('mine/documents/:docId')
  @Roles(...ROLES_THAT_CREATE_APPLICANTS)
  @RequirePermission('applicants:create')
  @ApiOperation({ summary: 'Remove a previously-uploaded supporting document from the draft.' })
  deleteDocument(
    @CurrentUser('id') userId: string,
    @Param('docId') docId: string,
  ) {
    return this.service.deleteDocument(userId, docId);
  }
}
