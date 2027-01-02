import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { SaveDraftDto } from '../application-drafts/dto/save-draft.dto';
import { SubmitDraftDto } from '../application-drafts/dto/submit-draft.dto';
import { StorageService } from '../common/storage/storage.service';
import { sendPersonalImage } from '../common/storage/personal-image';
import { readConfidentialFile } from '../common/storage/confidential-file';
import { sendStoredFile } from '../common/storage/file-response';
import { memoryUpload, IMAGE_MIME, DOCUMENT_MIME } from '../common/storage/multer.config';
import { contentMatchesDeclared } from '../common/storage/content-sniff';
import { resolveCanonicalDocumentType, validateDocumentMetadata } from '../documents/document-metadata-rules';
import { syncDocument } from './document-sync';
import { DocumentIdService } from '../documents/document-id.service';
import { actor, Actor, AoAccess, Tx } from './access';
import { audit, requireOne, str, exact, Fields } from './options';
import { namedWrite } from './client';
import { editing, saveApplicant } from './applicant';
import { authorize, metadata, recordDoc } from './document-lifecycle';
import { documentCommand } from './fence';
import { trackedUpload } from './upload-transaction';
import { storePhoto } from './staff-routes';

const permission = 'applicants:create';
const hints = new Map(
  Object.entries({
    drivingLicense: 'Driving License',
    passport: 'Passport',
    idCard: 'National ID Card',
    euVisa: 'EU Visa',
    euResidence: 'EU Residence',
    euWorkPermit: 'EU Work Permit',
    workPermit: 'EU Work Permit',
    homeCriminalRecord: 'Criminal Record',
    euCriminalRecord: 'Criminal Record',
    firstAid: 'First Aid Certificate',
  }),
);
async function checkJob(tx: Tx, u: Actor, id: string | null) {
  if (id != null)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_ads WHERE id=${str(id)} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND status='PUBLISHED' FOR SHARE`,
    );
}
// UI report, partial item 2: a document attached from the application form
// takes its dates and number from the form's own fields (passportExpiryDate,
// euVisaExpiryDate, ...). A missing one is reported under that form field, so
// the form can move to its step and highlight it; the generic names
// (expiryDate, ...) match no input there. Same rule, code and message as
// assertDocumentMetadata, which still runs when the document is recorded.
const FORM_SUFFIX = { issueDate: 'IssueDate', expiryDate: 'ExpiryDate', documentNumber: 'Number' } as const;
export function draftMetadataErrors(type: { code?: string | null; name?: string | null } | null | undefined, prefix: string | null, fields: Record<string, unknown>) {
  if (!prefix) return [];
  return validateDocumentMetadata(type, fields).map((f) => ({ ...f, field: prefix + FORM_SUFFIX[f.field] }));
}
function assertDraftMetadata(type: any, prefix: string | null, fields: Record<string, unknown>) {
  const errors = draftMetadataErrors(type, prefix, fields);
  if (errors.length)
    throw new BadRequestException({
      code: 'VALIDATION.FAILED',
      message: errors.map((f) => f.message).join('; '),
      fields: errors,
    });
}
async function attach(
  tx: Tx,
  u: Actor,
  modules: ModuleRef,
  entityId: string,
  d: any,
  form: Record<string, unknown>,
) {
  await actor(tx, u, 'documents:create');
  const hint = d.sectionKey?.startsWith('required:') ? d.sectionKey.slice(9) : hints.get(d.sectionKey);
  let documentTypeId: string | undefined;
  for (const name of [d.typeName, hint].filter(Boolean)) {
    const rows = await tx.$queryRaw<
      any[]
    >`SELECT id FROM document_types WHERE LOWER(name)=LOWER(${name}) AND "isActive" AND "deletedAt" IS NULL FOR SHARE`;
    if (rows.length > 1) throw new ConflictException('Ambiguous document type');
    if (rows.length) {
      documentTypeId = rows[0].id;
      break;
    }
  }
  if (!documentTypeId) throw new ConflictException('Select an active document type');
  const subject = { tenantId: u.tenantId, entityId, entityType: 'APPLICANT' as const, documentTypeId };
  const type = await authorize(tx, u, subject, 'upload');
  const canonical = resolveCanonicalDocumentType(type);
  const prefix =
    canonical === 'PASSPORT'
      ? 'passport'
      : canonical === 'VISA'
        ? 'euVisa'
        : canonical === 'WORK_PERMIT'
          ? 'workPermit'
          : null;
  const fields = prefix
    ? {
        issueDate: form[prefix + 'IssueDate'],
        expiryDate: form[prefix + 'ExpiryDate'],
        documentNumber: form[prefix + 'Number'],
      }
    : {};
  assertDraftMetadata(type, prefix, fields);
  const docId = await modules
    .get(DocumentIdService, { strict: false })
    .generate(entityId, 'APPLICANT', documentTypeId, tx);
  const id = randomUUID();
  const data = {
    ...subject,
    id,
    docId,
    ...metadata(type, { name: d.name, ...fields }),
    fileUrl: d.url,
    fileSize: d.fileSize,
    mimeType: d.mimeType,
    status: 'PENDING',
    uploadedById: u.id,
  };
  const { tenantId, entityType } = subject;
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

  await recordDoc(tx, u, id, 'UPLOAD', { ...subject, docId });
}
@Controller('application-drafts')
@Roles(...editing)
@RequirePermission(permission)
export class DraftRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private get storage() {
    return this.modules.get(StorageService, { strict: false });
  }
  private urls(d: any): string[] {
    const result: string[] = [];
    const check = (url: string, folder: string) => {
      const key = this.storage.extractKeyFromUrl(url) ?? '';
      const prefix = 'application-drafts/' + d.id + '/' + folder + '/';
      if (!key.startsWith(prefix) || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(key.slice(prefix.length)))
        throw new ConflictException('Invalid draft file');
      result.push(url);
    };
    if (d.photoUrl) check(d.photoUrl, 'photo');
    for (const doc of d.documents) check(doc.url, 'docs');
    return result;
  }
  private async load(tx: Tx, u: Actor, create = false) {
    let [d] = await tx.$queryRaw<
      any[]
    >`SELECT * FROM application_drafts WHERE "createdById"=${u.id} FOR UPDATE`;
    if (d) {
      // A creator can switch memberships. Only creation events written in
      // this transaction protocol establish ownership of an unstamped draft.
      const grant = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT actor,tenant FROM ao_events WHERE operation='DRAFT_CREATE' AND subject=${d.id} FOR SHARE`,
      );
      if (grant.actor !== u.id || grant.tenant !== u.tenantId) throw new NotFoundException();
      this.urls(d);
    } else if (create) {
      const id = randomUUID();
      const count = await namedWrite(
        'create-draft',
        () =>
          tx.$executeRaw`INSERT INTO application_drafts(id,"createdById","formData",documents,"updatedAt") VALUES(${id},${u.id},'{}'::jsonb,'[]'::jsonb,now()) ON CONFLICT DO NOTHING`,
      );
      if (count !== 1) throw new ConflictException();
      await audit(tx, u, 'DRAFT_CREATE', id);
      d = { id, createdById: u.id, formData: {}, jobAdId: null, photoUrl: null, documents: [] };
    }
    return d;
  }
  private async edit(u: Actor, create: boolean, fn: (tx: Tx, d: any) => Promise<void>, discard = false) {
    const removed: string[] = [];
    const result = await this.access.run(
      u,
      true,
      permission,
      async (tx) => {
        const d = await this.load(tx, u, create);
        if (!d) {
          if (discard) return { message: 'No draft to discard' };
          throw new NotFoundException();
        }
        const before = this.urls(d);
        await fn(tx, d);
        const after = discard ? [] : this.urls(d);
        removed.push(...before.filter((x) => !after.includes(x)));
        if (discard) {
          await this.clear(tx, u, d.id);
          return { message: 'Draft discarded' };
        }
        const n = await namedWrite(
          'edit-draft',
          () =>
            tx.$executeRaw`UPDATE application_drafts SET "formData"=${JSON.stringify(d.formData)}::jsonb,"jobAdId"=${d.jobAdId},"photoUrl"=${d.photoUrl},documents=${JSON.stringify(d.documents)}::jsonb,"updatedAt"=now() WHERE id=${d.id} AND "createdById"=${u.id}`,
        );
        if (n !== 1) throw new ConflictException();
        await audit(tx, u, 'DRAFT_EDIT', d.id);
        return this.load(tx, u);
      },
      editing,
    );
    await Promise.allSettled(removed.map(async (key) => this.storage.deleteFileByUrlOrKey(key)));
    return result;
  }
  private async clear(tx: Tx, u: Actor, id: string) {
    const n = await namedWrite(
      'remove-draft',
      () => tx.$executeRaw`DELETE FROM application_drafts WHERE id=${id} AND "createdById"=${u.id}`,
    );
    if (n !== 1) throw new ConflictException();
    await audit(tx, u, 'DRAFT_CLEAR', id);
  }
  @Get('mine')
  mine(@CurrentUser() u: Actor) {
    return this.access.run(u, false, permission, async (tx) => (await this.load(tx, u)) ?? null, editing);
  }
  @Get('mine/photo')
  async readPhoto(@CurrentUser() u: Actor, @Res() res: Response) {
    const d = await this.mine(u);
    await sendPersonalImage(res, this.storage, d?.photoUrl ?? null, 'draft photo');
  }
  @Get('mine/documents/:docId/file')
  async readDocument(@CurrentUser() u: Actor, @Param('docId') id: string, @Res() res: Response) {
    const d = await this.mine(u);
    const file = d?.documents.find((x: any) => x.id === id);
    if (!file) throw new NotFoundException();
    const buffer = await readConfidentialFile(this.storage, file.url, 'draft document');
    sendStoredFile(res, { buffer, mimeType: file.mimeType, name: file.name }, 'inline');
  }
  @Put('mine')
  save(@CurrentUser() u: Actor, @Body() body: SaveDraftDto) {
    return this.edit(u, true, async (tx, d) => {
      await checkJob(tx, u, body.jobAdId ?? null);
      d.formData = body.formData;
      d.jobAdId = body.jobAdId ?? null;
    });
  }
  @Delete('mine')
  discard(@CurrentUser() u: Actor) {
    return this.edit(u, false, async () => {}, true);
  }
  @Post('mine/photo')
  @UseInterceptors(FileInterceptor('file', memoryUpload({ mimeTypes: IMAGE_MIME, maxBytes: 5242880 })))
  photo(@CurrentUser() u: Actor, @UploadedFile() file: Express.Multer.File) {
    return this.edit(u, true, async (tx, d) => {
      d.photoUrl = await storePhoto(this.modules, file, 'application-drafts/' + d.id + '/photo');
    });
  }
  @Delete('mine/photo')
  clearPhoto(@CurrentUser() u: Actor) {
    return this.edit(u, false, async (tx, d) => {
      d.photoUrl = null;
    });
  }
  @Post('mine/documents')
  @UseInterceptors(
    FileInterceptor(
      'file',
      memoryUpload({
        mimeTypes: DOCUMENT_MIME,
        maxBytes: parseInt(process.env.MAX_FILE_SIZE || '10485760', 10),
      }),
    ),
  )
  document(@CurrentUser() u: Actor, @UploadedFile() file: Express.Multer.File, @Body() body: Fields) {
    exact(body, 'name documentTypeName sectionKey');
    if (!file?.size || !contentMatchesDeclared(file.buffer, file.mimetype)) throw new BadRequestException();
    const name = str(body.name || file.originalname, 255),
      typeName = str(body.documentTypeName || 'Other', 255),
      sectionKey = body.sectionKey ? str(body.sectionKey, 255) : undefined;
    return this.edit(u, true, async (tx, d) => {
      const item = await trackedUpload(this.storage, file.buffer, {
        keyPrefix: 'application-drafts/' + d.id + '/docs',
        originalName: file.originalname,
        contentType: file.mimetype,
        inline: false,
      });
      if (sectionKey) d.documents = d.documents.filter((x: any) => x.sectionKey !== sectionKey);
      d.documents.push({
        id: randomUUID(),
        name,
        typeName,
        sectionKey,
        url: item.url,
        mimeType: file.mimetype,
        fileSize: file.size,
        uploadedAt: new Date().toISOString(),
      });
    });
  }
  @Delete('mine/documents/:docId')
  remove(@CurrentUser() u: Actor, @Param('docId') id: string) {
    return this.edit(u, false, async (tx, d) => {
      if (!d.documents.some((x: any) => x.id === id)) throw new NotFoundException();
      d.documents = d.documents.filter((x: any) => x.id !== id);
    });
  }
  @Post('mine/submit')
  submit(@CurrentUser() u: Actor, @Body() body: SubmitDraftDto) {
    return this.access.run(
      u,
      true,
      permission,
      async (tx) => {
        if (!body.applicationData) throw new BadRequestException();
        const draft = await this.load(tx, u, true);
        const jobAdId = body.jobAdId === undefined ? draft.jobAdId : body.jobAdId;
        await checkJob(tx, u, jobAdId);
        const a = await saveApplicant(tx, u, { ...body, jobAdId, photoUrl: draft.photoUrl });
        for (const doc of draft.documents) await attach(tx, u, this.modules, a.id, doc, body.applicationData);
        await this.clear(tx, u, draft.id);
        return a;
      },
      editing,
    );
  }
}
