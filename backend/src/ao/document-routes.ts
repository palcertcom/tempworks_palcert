import { documentNotice } from './notification-writer';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { advanceTemplate } from './verify-stage';
import { trackedUpload } from './upload-transaction';
import { syncDocument } from './document-sync';
import {
  Controller,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Res,
  UploadedFile,
  UseInterceptors,
  HttpCode,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { PlatformOnly, hasPlatformLevel } from '../auth/tenant-authority';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, DOCUMENT_MIME, memoryUpload } from '../common/storage/multer.config';
import { contentMatchesDeclared } from '../common/storage/content-sniff';
import { DocumentIdService } from '../documents/document-id.service';
import { DocumentAction, DOCUMENT_ACTION_RULES } from '../documents/document-access.policy';
import { DocumentsService } from '../documents/documents.service';
import { DocumentsController } from '../documents/documents.controller';
import { CreateDocumentDto } from '../documents/dto/create-document.dto';
import { VerifyDocumentDto, VerifyActionEnum } from '../documents/dto/verify-document.dto';
import { RevertVerificationDto } from '../documents/dto/revert-verification.dto';
import { RenewDocumentDto } from '../documents/dto/renew-document.dto';
import {
  BulkDownloadDto,
  DocTypePermissionDto,
  UpdateDocumentMetadataDto,
} from '../documents/dto/update-document-metadata.dto';
import { Actor, AoAccess, Tx } from './access';
import { audit, requireOne } from './options';
import { documentCommand } from './fence';
import { archiveLock } from './archive';
import {
  authorize,
  docType,
  metadata,
  lockDocument,
  recordDoc,
  updateDoc,
  closeAlerts,
  revert,
} from './document-lifecycle';
const readers = DOCUMENT_ACTION_RULES.download.roles,
  editors = DOCUMENT_ACTION_RULES.update.roles,
  creators = DOCUMENT_ACTION_RULES.upload.roles;
const upload = FileInterceptor(
  'file',
  memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: parseInt(process.env.MAX_FILE_SIZE || '10485760', 10) }),
);
@Controller('documents')
export class DocumentRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private run(u: Actor, action: DocumentAction, id: string, fn: (tx: Tx, d: any) => Promise<any>) {
    const policy = DOCUMENT_ACTION_RULES[action];
    return this.access.run(
      u,
      true,
      policy.permissions[0],
      async (tx) => {
        await archiveLock(tx, u);
        const d = await lockDocument(tx, u, id, action);
        return fn(tx, d);
      },
      [...policy.roles],
    );
  }
  @Post('bulk-download')
  @Roles(...readers)
  @RequirePermission('documents:read')
  @HttpCode(200)
  async bulk(@CurrentUser() u: Actor, @Body() dto: BulkDownloadDto, @Res() res: Response) {
    await this.access.run(
      u,
      false,
      'documents:read',
      async (tx) => {
        for (const id of [...new Set(dto.ids)].sort()) await lockDocument(tx, u, id, 'download');
      },
      [...readers],
    );
    return new DocumentsController(this.modules.get(DocumentsService, { strict: false })).bulkDownload(
      dto,
      res,
      { ...u, agencyIsSystem: false },
    );
  }
  private async insert(
    tx: Tx,
    u: Actor,
    d: CreateDocumentDto | RenewDocumentDto,
    file: Express.Multer.File,
    original?: any,
  ) {
    if (!file?.size || !contentMatchesDeclared(file.buffer, file.mimetype)) throw new BadRequestException();
    const identity = original ?? (d as CreateDocumentDto);
    const { entityType, entityId, documentTypeId } = identity;
    const tenantId = u.tenantId;
    if (!/^[A-Za-z0-9_-]+$/.test(entityId) || !/^[A-Za-z0-9_-]+$/.test(documentTypeId))
      throw new BadRequestException();
    const type = original
      ? original.documentType
      : await authorize(tx, u, { entityType, entityId, tenantId, documentTypeId }, 'upload');
    if (
      original &&
      (await tx.document.findFirst({
        where: { renewedFromId: original.id, deletedAt: null },
        select: { id: true },
      }))
    )
      throw new ConflictException('Document already renewed');
    const values = metadata(
      type,
      original
        ? {
            ...d,
            name: d.name ?? original.name + ' (Renewal)',
            issueCountry: (d as RenewDocumentDto).issueCountry ?? original.issueCountry,
            issuer: d.issuer ?? original.issuer,
            documentNumber: d.documentNumber ?? original.documentNumber,
          }
        : d,
    );
    const id = randomUUID();
    const docId = await this.modules
      .get(DocumentIdService, { strict: false })
      .generate(entityId, entityType, documentTypeId, tx);
    const storage = this.modules.get(StorageService, { strict: false });
    const saved = await trackedUpload(storage, file.buffer, {
      keyPrefix: 'documents/' + entityType + '/' + entityId + '/' + documentTypeId,
      originalName: decodeUploadFilename(file.originalname),
      contentType: file.mimetype,
      inline: false,
    });
    const data = {
      id,
      docId,
      tenantId,
      entityType,
      entityId,
      documentTypeId,
      ...values,
      fileUrl: saved.url,
      fileSize: file.size,
      mimeType: file.mimetype,
      status: 'PENDING',
      uploadedById: u.id,
      renewedFromId: original?.id ?? null,
    };
    const result = await documentCommand(tx, tenantId, id, 'document', 'create', { data });
    await syncDocument(tx, u, result, type, data);
    if (result.expiryDate) {
      const days = Math.floor((result.expiryDate.getTime() - Date.now()) / 86400000);
      if (days <= Math.max(1, type.renewalPeriodDays ?? 30)) {
        await documentCommand(tx, tenantId, id, 'complianceAlert', 'create', {
          data: {
            tenantId,
            documentId: id,
            entityType,
            entityId,
            alertType: 'DOCUMENT_EXPIRY',
            severity: days <= 7 ? 'CRITICAL' : days <= 14 ? 'HIGH' : 'MEDIUM',
            status: 'OPEN',
            dueDate: result.expiryDate,
            message: 'Document ' + result.docId + ' expires in ' + days + ' days',
          },
        });
      }
    }
    if (original) {
      const at = original.archivedAt ?? new Date();
      await updateDoc(tx, u, original, {
        archivedAt: at,
        archivedBy: original.archivedBy ?? u.id,
        notificationsMutedAt: null,
        notificationsMutedById: null,
        notificationsMuteReason: null,
      });
      await closeAlerts(tx, u, original, 'RENEW');
      if (original.notificationsMutedAt)
        await recordDoc(tx, u, original.id, 'DOCUMENT_NOTIFICATIONS_UNMUTED', {
          cause: 'RENEWED',
          previous: { reason: original.notificationsMuteReason },
        });
      if (!original.archivedAt) await recordDoc(tx, u, original.id, 'ARCHIVE_DOCUMENT', { supersededBy: id });
    }
    await recordDoc(tx, u, id, original ? 'RENEW_DOCUMENT' : 'UPLOAD', {
      docId,
      entityId,
      entityType,
      renewedFromId: original?.id ?? null,
    });
    await documentNotice(tx, tenantId, original ? { ...data, uploadedById: original.uploadedById } : data,
      original ? 'RENEWED' : 'UPLOADED', this.modules.get(FeatureFlagsService, { strict: false }));
    result.hasFile = !!result.fileUrl;
    delete result.fileUrl;
    return result;
  }
  @Post('upload')
  @Roles(...creators)
  @RequirePermission('documents:create')
  @UseInterceptors(upload)
  create(@CurrentUser() u: Actor, @Body() d: CreateDocumentDto, @UploadedFile() file: Express.Multer.File) {
    return this.access.run(u, true, 'documents:create', (tx) => this.insert(tx, u, d, file), [...creators]);
  }
  @Post(':id/renew')
  @Roles(...creators)
  @RequirePermission('documents:create')
  @UseInterceptors(upload)
  renew(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() d: RenewDocumentDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.run(u, 'renew', id, (tx, original) => this.insert(tx, u, d, file, original));
  }
  @Post(':id/verify')
  @Roles(...editors)
  @RequirePermission('documents:update')
  verify(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: VerifyDocumentDto) {
    return this.run(u, 'verify', id, async (tx, doc) => {
      if (doc.archivedAt || doc.status !== 'PENDING') throw new BadRequestException();
      const positive = d.action === VerifyActionEnum.VERIFY,
        status = positive ? 'VERIFIED' : 'REJECTED';
      const row = await updateDoc(tx, u, doc, {
        status,
        verifiedById: u.id,
        verifiedAt: new Date(),
        rejectionReason: positive ? null : (d.reason ?? null),
        notes: d.reason
          ? ((doc.notes || '') + '\n[' + (positive ? 'Approved' : 'Rejected') + '] ' + d.reason).trim()
          : doc.notes,
      });
      if (positive) await advanceTemplate(tx, u, doc);
      const resolvedAlerts = await closeAlerts(tx, u, doc, positive ? 'VERIFY' : 'REJECT');
      await recordDoc(tx, u, id, positive ? 'VERIFY_DOCUMENT' : 'REJECT_DOCUMENT', {
        status,
        reason: d.reason,
        resolvedAlerts,
      });
      await documentNotice(tx, u.tenantId, doc, positive ? 'APPROVED' : 'REJECTED',
        this.modules.get(FeatureFlagsService, { strict: false }));
      return row;
    });
  }
  @Post(':id/revert-verification')
  @HttpCode(200)
  @RequirePermission('documents:revert-verification')
  undo(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: RevertVerificationDto) {
    return this.run(u, 'revert-verification', id, (tx, doc) => revert(tx, u, doc, d.reason));
  }
  @Patch(':id')
  @Roles(...editors)
  @RequirePermission('documents:update')
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateDocumentMetadataDto) {
    return this.run(u, 'update', id, async (tx, doc) => {
      if (d.documentTypeId === null) throw new BadRequestException();
      const type =
        d.documentTypeId && d.documentTypeId !== doc.documentTypeId
          ? await docType(tx, u, d.documentTypeId, 'update')
          : doc.documentType;
      const data = metadata(type, d, doc);
      if (d.documentTypeId) data.documentTypeId = d.documentTypeId;
      if (!Object.keys(data).length) throw new BadRequestException();
      const row = await updateDoc(tx, u, doc, data);
      await syncDocument(tx, u, row, type, data);
      await recordDoc(tx, u, id, 'UPDATE_DOCUMENT', { fields: Object.keys(data) });
      return row;
    });
  }
  @Post(':id/archive')
  @Roles(...editors)
  @RequirePermission('documents:update')
  @HttpCode(200)
  archive(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, 'archive', id, async (tx, d) => {
      if (d.archivedAt) return { id, changed: false, message: 'Document already archived' };
      await updateDoc(tx, u, d, { archivedAt: new Date(), archivedBy: u.id });
      await closeAlerts(tx, u, d, 'ARCHIVE');
      await recordDoc(tx, u, id, 'ARCHIVE_DOCUMENT');
      return { id, changed: true, message: 'Document archived' };
    });
  }
  @Post(':id/unarchive')
  @Roles(...editors)
  @RequirePermission('documents:update')
  @HttpCode(200)
  restore(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, 'unarchive', id, async (tx, d) => {
      if (!d.archivedAt) return { id, changed: false, message: 'Document is not archived' };
      const active = await tx.document.findFirst({
        where: {
          OR: [{ renewedFromId: id }, ...(d.renewedFromId ? [{ id: d.renewedFromId }] : [])],
          deletedAt: null,
          archivedAt: null,
        },
        select: { id: true },
      });
      if (active) throw new ConflictException();
      await updateDoc(tx, u, d, { archivedAt: null, archivedBy: null });
      await recordDoc(tx, u, id, 'UNARCHIVE_DOCUMENT');
      return { id, changed: true, message: 'Document restored to active' };
    });
  }
  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('documents:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, 'delete', id, async (tx, d) => {
      await updateDoc(tx, u, d, { deletedAt: new Date(), deletedBy: u.id });
      await closeAlerts(tx, u, d, 'DELETE');
      await recordDoc(tx, u, id, 'DELETE', { docId: d.docId });
      return { message: 'Document deleted' };
    });
  }
  @Post('type-permissions/:documentTypeId/:roleId')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('documents:create')
  @PlatformOnly('OPERATOR')
  permissions(
    @CurrentUser() u: Actor,
    @Param('documentTypeId', ParseUUIDPipe) documentTypeId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Body() dto: DocTypePermissionDto,
  ) {
    if (!hasPlatformLevel(u, 'OPERATOR')) throw new ForbiddenException();
    const data = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    if (!Object.keys(data).length || Object.values(data).some((v) => typeof v !== 'boolean'))
      throw new BadRequestException();
    return this.access.run(
      u,
      true,
      'documents:create',
      async (tx) => {
        const [grant] = await tx.$queryRaw<
          any[]
        >`SELECT level::text FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`;
        if (!grant || !['SUPER', 'OPERATOR'].includes(grant.level)) throw new ForbiddenException();
        requireOne(
          await tx.$queryRaw<
            object[]
          >`SELECT id FROM roles WHERE id=${roleId} AND "deletedAt" IS NULL FOR SHARE`,
        );
        requireOne(
          await tx.$queryRaw<
            object[]
          >`SELECT id FROM document_types WHERE id=${documentTypeId} AND "deletedAt" IS NULL FOR SHARE`,
        );
        const key = { documentTypeId, roleId };
        const result = await documentCommand(
          tx,
          u.tenantId,
          documentTypeId,
          'documentTypePermission',
          'upsert',
          { where: { documentTypeId_roleId: key }, create: { ...key, ...data }, update: data },
        );
        await audit(tx, u, 'DOCUMENT_TYPE_PERMISSION', result.id);
        return result;
      },
      ['System Admin', 'HR Manager'],
    );
  }
}
