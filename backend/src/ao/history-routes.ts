import { trackedUpload } from './upload-transaction';
import { Get, Res, Query, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { readConfidentialFile } from '../common/storage/confidential-file';
import { sendStoredFile } from '../common/storage/file-response';
import { parent } from './references';
import { event } from './notes';
import {
  Controller,
  Post,
  Patch,
  Delete,
  UploadedFile,
  UseInterceptors,
  Param,
  Body,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, DOCUMENT_MIME, memoryUpload } from '../common/storage/multer.config';
import {
  CreateWorkHistoryDto,
  UpdateWorkHistoryDto,
  CONTRACT_ENDING_EVENT_TYPES,
} from '../employee-work-history/dto/work-history.dto';
import { mayModifyNote, noteAdminTenants } from '../profile-notes/note-access.policy';
import { attributedToSql, profileNoteAttributionValues } from '../profile-notes/note-attribution';
import { Actor, AoAccess, Tx } from './access';
import { audit, requireOne, person } from './options';
import { historyCommand } from './fence';
import { day, mirrorEnd } from './contract-dates';
const roles = ['System Admin', 'HR Manager', 'Recruiter'];
const upload = FileInterceptor(
  'file',
  memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: 10 * 1024 * 1024 }),
);
async function entry(tx: Tx, u: Actor, e: string, id: string) {
  return requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"tenantId" FROM employee_work_history WHERE id=${id} AND "employeeId"=${e} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
}
async function note(tx: Tx, u: Actor, id: string, write = true) {
  const admins = await noteAdminTenants(tx, u.id);
  const [pub] = await tx.$queryRaw<any[]>(
    Prisma.sql`SELECT pn."ownerId",pn."ownerType"::text AS kind,pn."createdById",pn."tenantId" FROM profile_notes pn WHERE pn.id=${id} AND pn."deletedAt" IS NULL AND COALESCE(pn."sourceType",'PROFILE')='PROFILE' AND ${attributedToSql(profileNoteAttributionValues(), u.tenantId)} FOR UPDATE OF pn`,
  );
  const [hidden] = await tx.$queryRaw<
    any[]
  >`SELECT "ownerId","ownerType" AS kind,"authorId","tenantId",visibility FROM private_profile_notes WHERE id=${id} AND "deletedAt" IS NULL AND "sourceType"='PROFILE' FOR UPDATE`;
  if (
    hidden &&
    (pub ||
      hidden.tenantId !== u.tenantId ||
      (hidden.authorId !== u.id &&
        !(admins.includes(u.tenantId) && hidden.visibility === 'AUTHOR_AND_TENANT_ADMINS')))
  )
    throw new NotFoundException();
  const n = hidden ?? pub;
  if (!n) throw new NotFoundException();
  await person(tx, u, n.kind === 'CANDIDATE' ? 'APPLICANT' : n.kind, n.ownerId, write ? 'update' : 'read');
  if (write && !mayModifyNote(n, u.id, admins)) throw new ForbiddenException();
  return { ...n, private: !!hidden };
}
async function attachment(tx: Tx, u: Actor, id: string, write: boolean) {
  const [pub] = await tx.$queryRaw<
    any[]
  >`SELECT "noteId","fileName","fileUrl","mimeType" FROM profile_note_attachments WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`;
  const [hidden] = await tx.$queryRaw<
    any[]
  >`SELECT "noteId","fileName","storageKey","mimeType",size,sha256 FROM private_profile_note_attachments WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (!!pub === !!hidden) throw new NotFoundException();
  const row = hidden ?? pub;
  if ((await note(tx, u, row.noteId, write)).private !== !!hidden) throw new NotFoundException();
  return { ...row, private: !!hidden };
}
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function prefix(u: Actor) {
  if (!/^[a-zA-Z0-9_-]+$/.test(u.tenantId)) throw new ForbiddenException();
  return 'private-notes/' + u.tenantId;
}
function privateRef(u: Actor, key: string) {
  if (
    !key?.startsWith(prefix(u) + '/') ||
    !/^[a-fA-F0-9-]{36}(?:\.[a-zA-Z0-9]+)?$/.test(key.slice(prefix(u).length + 1))
  )
    throw new NotFoundException();
  return key;
}
@Controller()
export class HistoryRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private async store(file: Express.Multer.File, keyPrefix: string) {
    if (!file?.size || !file.buffer?.length || !DOCUMENT_MIME.includes(file.mimetype))
      throw new BadRequestException();
    const name = decodeUploadFilename(file.originalname);
    const stored = await trackedUpload(this.modules.get(StorageService, { strict: false }), file.buffer, {
      keyPrefix,
      originalName: name,
      contentType: file.mimetype,
      inline: false,
    });
    return { name, mimeType: file.mimetype, fileSize: file.size, fileUrl: stored.url };
  }
  private change(u: Actor, e: string, id: string | null, d: UpdateWorkHistoryDto | null) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await person(tx, u, 'EMPLOYEE', e, 'update');
        if (id) await entry(tx, u, e, id);
        if (d?.eventType !== undefined) {
          if (!d.eventType?.trim()) throw new BadRequestException();
          const options = await tx.workHistoryEventTypeSetting.findMany({
            where: { isActive: true },
            select: { value: true },
          });
          if (options.length && !options.some((o) => o.value === d.eventType))
            throw new BadRequestException();
        }
        if (d?.approvedById !== undefined && d.approvedById !== null)
          requireOne(
            await tx.$queryRaw<
              object[]
            >`SELECT x.id FROM users x JOIN tenant_memberships m ON m."userId"=x.id WHERE m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND x.id=${d.approvedById} AND x.status='ACTIVE' AND x."deletedAt" IS NULL FOR SHARE OF x,m`,
          );
        const tenantId = u.tenantId,
          employeeId = e;
        const data = d
          ? {
              date: d.date === undefined ? undefined : day(d.date),
              effectiveDate:
                d.effectiveDate === undefined
                  ? undefined
                  : d.effectiveDate === null
                    ? null
                    : day(d.effectiveDate),
              description: d.description,
              eventType: d.eventType,
              approvedById: d.approvedById,
            }
          : { deletedAt: new Date(), deletedBy: u.id };
        const row = await historyCommand(
          tx,
          'employeeWorkHistory',
          id ? 'update' : 'create',
          id
            ? { where: { id, tenantId, employeeId, deletedAt: null }, data }
            : { data: { ...data, employeeId, tenantId, createdById: u.id } },
        );
        if (d && row.effectiveDate && CONTRACT_ENDING_EVENT_TYPES.includes(row.eventType))
          await mirrorEnd(tx, u, e, row.effectiveDate);
        await audit(tx, u, 'HISTORY_' + (!id ? 'CREATE' : d ? 'UPDATE' : 'DELETE'), row.id);
        return row;
      },
      roles,
    );
  }
  @Post('employees/:employeeId/work-history')
  @Roles(...roles)
  @RequirePermission('employees:update')
  create(@CurrentUser() u: Actor, @Param('employeeId') e: string, @Body() d: CreateWorkHistoryDto) {
    return this.change(u, e, null, d);
  }
  @Patch('employees/:employeeId/work-history/:entryId')
  @Roles(...roles)
  @RequirePermission('employees:update')
  edit(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('entryId') id: string,
    @Body() d: UpdateWorkHistoryDto,
  ) {
    return this.change(u, e, id, d);
  }
  @Delete('employees/:employeeId/work-history/:entryId')
  @Roles(...roles)
  @RequirePermission('employees:update')
  remove(@CurrentUser() u: Actor, @Param('employeeId') e: string, @Param('entryId') id: string) {
    return this.change(u, e, id, null);
  }
  @Post('employees/:employeeId/work-history/:entryId/attachments')
  @Roles(...roles)
  @RequirePermission('employees:update')
  @UseInterceptors(upload)
  addFile(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('entryId') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await person(tx, u, 'EMPLOYEE', e, 'update');
        await entry(tx, u, e, id);
        const data = await this.store(file, 'employees/' + e + '/work-history/' + id + '/attachments');
        const row = await historyCommand(tx, 'employeeWorkHistoryAttachment', 'create', {
          data: { ...data, workHistoryId: id, tenantId: u.tenantId, uploadedById: u.id },
        });
        await audit(tx, u, 'HISTORY_ATTACH', row.id);
        return { id: row.id, name: row.name, fileSize: row.fileSize, mimeType: row.mimeType };
      },
      roles,
    );
  }
  @Delete('employees/:employeeId/work-history/:entryId/attachments/:attachmentId')
  @Roles(...roles)
  @RequirePermission('employees:update')
  removeFile(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('entryId') workHistoryId: string,
    @Param('attachmentId') id: string,
  ) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await person(tx, u, 'EMPLOYEE', e, 'update');
        await entry(tx, u, e, workHistoryId);
        const where = { id, workHistoryId, tenantId: u.tenantId, deletedAt: null };
        requireOne(await tx.employeeWorkHistoryAttachment.findMany({ where, select: { id: true } }));
        await historyCommand(tx, 'employeeWorkHistoryAttachment', 'update', {
          where,
          data: { deletedAt: new Date() },
        });
        await audit(tx, u, 'HISTORY_DETACH', id);
        return { id };
      },
      roles,
    );
  }
  @Post('profile-notes/:id/attachments')
  @UseInterceptors(upload)
  attach(@CurrentUser() u: Actor, @Param('id') noteId: string, @UploadedFile() file: Express.Multer.File) {
    return this.access.run(u, true, null, async (tx) => {
      const n = await note(tx, u, noteId);
      if (n.private) {
        const storage = this.modules.get(StorageService, { strict: false });
        // Never use a local uploads directory served by the rollback application.
        if (storage.getDriver() !== 'spaces')
          throw new ServiceUnavailableException('AO_PRIVATE_STORAGE_REQUIRED');
        if (!file?.size || !file.buffer?.length || !DOCUMENT_MIME.includes(file.mimetype))
          throw new BadRequestException();
        await parent(tx, u, 'private_profile_note_attachments.tenantId', u.tenantId);
        await parent(tx, u, 'private_profile_note_attachments.createdById', u.id);
        const fileName = decodeUploadFilename(file.originalname),
          mimeType = file.mimetype,
          id = randomUUID();
        const saved = await trackedUpload(storage, file.buffer, {
          keyPrefix: prefix(u),
          originalName: fileName,
          contentType: mimeType,
          inline: false,
        });
        await historyCommand(tx, 'privateProfileNoteAttachments', 'create', {
          data: {
            id,
            noteId,
            tenantId: u.tenantId,
            fileName,
            mimeType,
            storageKey: privateRef(u, saved.key),
            size: file.size,
            sha256: hash(file.buffer),
            createdAt: new Date(),
            createdById: u.id,
          },
        });
        await event(tx, noteId, u, 'ATTACHED');
        return { id, noteId, fileName, mimeType, fileSize: file.size };
      }
      const { name, ...data } = await this.store(file, 'profile-notes/' + n.kind + '/' + n.ownerId);
      const row = await historyCommand(tx, 'profileNoteAttachment', 'create', {
        data: { ...data, fileName: name, noteId },
      });
      await audit(tx, u, 'NOTE_ATTACH', row.id);
      return { id: row.id, noteId, fileName: name, fileSize: row.fileSize, mimeType: row.mimeType };
    });
  }
  @Delete('profile-notes/attachments/:attachmentId')
  detach(@CurrentUser() u: Actor, @Param('attachmentId') id: string) {
    return this.access.run(u, true, null, async (tx) => {
      const { noteId, private: priv } = await attachment(tx, u, id, true);
      if (priv) {
        await parent(tx, u, 'private_profile_note_attachments.deletedById', u.id);
        await historyCommand(tx, 'privateProfileNoteAttachments', 'update', {
          where: { id, noteId, tenantId: u.tenantId, deletedAt: null },
          data: { deletedAt: new Date(), deletedById: u.id },
        });
        await event(tx, noteId, u, 'DETACHED');
        return { id };
      }
      await historyCommand(tx, 'profileNoteAttachment', 'update', {
        where: { id, noteId, deletedAt: null },
        data: { deletedAt: new Date(), deletedById: u.id },
      });
      await audit(tx, u, 'NOTE_DETACH', id);
      return { id };
    });
  }
  @Get('profile-notes/attachments/:attachmentId/file')
  async download(
    @CurrentUser() u: Actor,
    @Param('attachmentId') id: string,
    @Query('download') download: string,
    @Res() res: Response,
  ) {
    const storage = this.modules.get(StorageService, { strict: false });
    const result = await this.access.run(u, false, null, async (tx) => {
      const row = await attachment(tx, u, id, false);
      if (row.private && storage.getDriver() !== 'spaces') throw new NotFoundException();
      const ref = row.private ? storage.getPublicUrl(privateRef(u, row.storageKey)) : row.fileUrl;
      const buffer = await readConfidentialFile(storage, ref, 'profile note attachment');
      if (row.private && (buffer.length !== row.size || hash(buffer) !== row.sha256))
        throw new NotFoundException();
      return { buffer, mimeType: row.mimeType, name: row.fileName };
    });
    sendStoredFile(res, result, ['1', 'true'].includes(download) ? 'attachment' : 'inline');
  }
}
