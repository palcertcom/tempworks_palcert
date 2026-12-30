import { trackedUpload } from './upload-transaction';
import {
  Controller,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  UploadedFile,
  UseInterceptors,
  HttpCode,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PlatformOnly, hasPlatformLevel } from '../auth/tenant-authority';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, DOCUMENT_MIME, memoryUpload } from '../common/storage/multer.config';
import { contentMatchesDeclared } from '../common/storage/content-sniff';
import { DocumentIdService } from '../documents/document-id.service';
import { CreateContractDto, UpdateContractDto, EndContractDto } from '../contracts/dto/contract.dto';
import { actor, Actor, AoAccess, Tx } from './access';
import { docType } from './document-lifecycle';
import { audit, requireOne, person, checkDocumentRole, exact } from './options';
import { settingCommand } from './fence';
import { parent } from './references';
import { writeParents } from './write-check';
import { namedWrite } from './client';
import { day, contractStatus, contractScope, contractToday, refreshContract } from './contract-dates';
const roles = ['System Admin', 'HR Manager', 'Recruiter'];
const upload = FileInterceptor(
  'file',
  memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: 10 * 1024 * 1024 }),
);
const setting = 'contracts.documentTypeIds';
async function operator(tx: Tx, u: Actor) {
  if (!hasPlatformLevel(u, 'OPERATOR')) throw new ForbiddenException();
  const [row] = await tx.$queryRaw<
    any[]
  >`SELECT level::text AS level FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`;
  if (!row || !['OPERATOR', 'SUPER'].includes(row.level)) throw new ForbiddenException();
}
async function contractType(tx: Tx, end: boolean, requested?: string) {
  const [config] = await tx.$queryRaw<
    any[]
  >`SELECT value FROM system_settings WHERE key=${setting} FOR SHARE`;
  let ids: string[] = [];
  if (config) {
    try {
      ids = JSON.parse(config.value);
    } catch {
      throw new ConflictException();
    }
    if (!Array.isArray(ids) || ids.some((s) => typeof s !== 'string')) throw new ConflictException();
  }
  const types = await tx.$queryRaw<
    { id: string; name: string }[]
  >`SELECT id,name FROM document_types WHERE "isActive" AND "deletedAt" IS NULL ORDER BY name,id FOR SHARE`;
  const standard = (t: (typeof types)[number]) =>
    ['employment contract', 'work contract'].includes(t.name.trim().toLowerCase());
  const match = end
    ? types.find(
        (t) =>
          !ids.includes(t.id) &&
          !standard(t) &&
          (requested
            ? t.id === requested
            : /termination|kündigung|kuendigung|výpoveď|vypoved|ukončenie|увольнение|расторжение|fesih|işten çıkış|إنهاء/i.test(
                t.name,
              )),
      )
    : ids.length
      ? ids.map((id) => types.find((t) => t.id === id)).find(Boolean)
      : types.find(standard);
  if (!match) throw new BadRequestException('Contract document type required');
  return match;
}
async function saveFile(
  tx: Tx,
  u: Actor,
  e: string,
  file: Express.Multer.File,
  modules: ModuleRef,
  start: Date,
  end: Date | null,
  termination: boolean,
  requested?: string,
) {
  await actor(tx, u, 'documents:create', roles);
  await actor(tx, u, 'documents:read');
  if (!file?.size || !contentMatchesDeclared(file.buffer, file.mimetype)) throw new BadRequestException();
  const type = await contractType(tx, termination, requested);
  await docType(tx, u, type.id, 'upload');
  const fields = {
    tenantId: u.tenantId,
    entityType: 'EMPLOYEE',
    entityId: e,
    documentTypeId: type.id,
    uploadedById: u.id,
  };
  await writeParents(tx, u, 'documents', fields, fields);
  const id = randomUUID(),
    name = decodeUploadFilename(file.originalname);
  const docId = await modules.get(DocumentIdService, { strict: false }).generate(e, 'EMPLOYEE', type.id, tx);
  const saved = await trackedUpload(modules.get(StorageService, { strict: false }), file.buffer, {
    keyPrefix: 'documents/EMPLOYEE/' + e + '/' + type.id,
    originalName: name,
    contentType: file.mimetype,
    inline: false,
  });
  const n = await namedWrite(
    'create-document',
    () =>
      tx.$executeRaw`INSERT INTO documents (id,"docId",name,"documentTypeId","entityType","entityId","tenantId","fileUrl","mimeType","fileSize",status,"uploadedById","updatedAt","issueDate","expiryDate") VALUES (${id},${docId},${name},${type.id},'EMPLOYEE',${e},${u.tenantId},${saved.url},${file.mimetype},${file.size},'PENDING',${u.id},clock_timestamp(),${termination ? end : start},${termination ? null : end})`,
  );
  if (n !== 1) throw new ConflictException();
  await audit(tx, u, 'CONTRACT_FILE', id);
  return id;
}
async function linkEnd(tx: Tx, u: Actor, id: string, doc: string) {
  for (const [col, value] of [
    ['tenantId', u.tenantId],
    ['linkedById', u.id],
    ['contractId', id],
    ['documentId', doc],
  ])
    await parent(tx, u, 'employment_contract_termination_links.' + col, value);
  if (
    (await tx.$executeRaw`INSERT INTO employment_contract_termination_links("contractId","documentId","linkedById","linkedAt","tenantId","documentTypeNameSnapshot","documentCreatedAtSnapshot") SELECT ${id}::uuid,d.id,${u.id},now(),${u.tenantId},t.name,d."createdAt" FROM documents d JOIN document_types t ON t.id=d."documentTypeId" WHERE d.id=${doc} AND d."tenantId"=${u.tenantId} ON CONFLICT DO NOTHING`) !==
    1
  )
    throw new ConflictException();
}
@Controller()
@Roles(...roles)
@RequirePermission('employees:update')
export class ContractRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private change(
    u: Actor,
    e: string,
    id: string | null,
    d: UpdateContractDto | null,
    file?: Express.Multer.File,
    terminate = false,
    requested?: string,
  ) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await person(tx, u, 'EMPLOYEE', e, 'update');
        const rows = await contractScope(tx, u, e),
          old = rows.find((r) => r.id === id);
        if (id && !old) throw new NotFoundException();
        if (!d) {
          const n = await namedWrite(
            'history-contract',
            () =>
              tx.$executeRaw`UPDATE employment_contracts SET "deletedAt"=now(),"deletedBy"=${u.id},"updatedAt"=now() WHERE id=${id}::uuid AND "employeeId"=${e} AND "deletedAt" IS NULL AND ("tenantId" IS NULL OR "tenantId"=${u.tenantId})`,
          );
          if (n !== 1) throw new ConflictException();
          await refreshContract(tx, u, e);
          await audit(tx, u, 'CONTRACT_DELETE', id!);
          return { id, message: 'Contract deleted' };
        }
        const start = d.startDate === undefined && old ? old.startDate : day(d.startDate!);
        const end = d.endDate === undefined ? (old?.endDate ?? null) : d.endDate ? day(d.endDate) : null;
        if (end && end < start) throw new BadRequestException();
        const key = id ?? randomUUID(),
          ctype = d.contractType?.trim();
        if (d.contractType !== undefined && !ctype) throw new BadRequestException();
        if (file && d.documentId) throw new BadRequestException();
        const [links] = await tx.$queryRaw<
          any[]
        >`SELECT EXISTS(SELECT 1 FROM employment_contract_termination_links WHERE "contractId"=${key}::uuid AND "unlinkedAt" IS NULL) OR EXISTS(SELECT 1 FROM ao_contract_files WHERE contract=${key}::uuid AND kind='TERMINATION') AS ended,EXISTS(SELECT 1 FROM ao_contract_files WHERE contract=${key}::uuid AND kind='CONTRACT') AS extra`;
        if (
          (links.ended && (!end || (terminate && file))) ||
          (links.extra && ((file && !terminate) || d.documentId !== undefined))
        )
          throw new ConflictException();
        let doc = d.documentId === undefined ? (old?.documentId ?? null) : d.documentId;
        if (d.documentId) {
          await actor(tx, u, 'documents:read');
          const row = requireOne(
            await tx.$queryRaw<
              any[]
            >`SELECT "documentTypeId" FROM documents WHERE id=${d.documentId} AND "tenantId"=${u.tenantId} AND "entityType"='EMPLOYEE' AND "entityId"=${e} AND "deletedAt" IS NULL AND "archivedAt" IS NULL FOR SHARE`,
          );
          await checkDocumentRole(tx, u, row.documentTypeId);
          if (
            (
              await tx.$queryRaw<
                any[]
              >`SELECT 1 FROM employment_contract_termination_links WHERE "documentId"=${doc} AND "unlinkedAt" IS NULL UNION ALL SELECT 1 FROM ao_contract_files WHERE document=${doc} UNION ALL SELECT 1 FROM employment_contracts WHERE "documentId"=${doc} AND id<>${key}::uuid AND "deletedAt" IS NULL`
            ).length
          )
            throw new ConflictException();
        }
        const uploaded = file
          ? await saveFile(tx, u, e, file, this.modules, start, end, terminate, requested)
          : null;
        if (!terminate && uploaded) doc = uploaded;
        const data = {
          employeeId: e,
          tenantId: u.tenantId,
          documentId: doc,
          ...(old ? {} : { createdById: u.id }),
        };
        await writeParents(tx, u, 'employment_contracts', data, data);
        const status = contractStatus(start, end);
        const changed = id
          ? await namedWrite(
              'history-contract',
              () =>
                tx.$executeRaw`UPDATE employment_contracts SET "startDate"=${start},"endDate"=${end},status=${status},"contractType"=COALESCE(${ctype ?? null},"contractType"),notes=CASE WHEN ${d.notes !== undefined} THEN ${d.notes ?? null} ELSE notes END,"documentId"=${doc},"updatedAt"=now() WHERE id=${key}::uuid AND "employeeId"=${e} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL`,
            )
          : await namedWrite(
              'contract-create',
              () =>
                tx.$executeRaw`INSERT INTO employment_contracts(id,"employeeId","startDate","endDate","contractType",status,"documentId",notes,source,"createdById","tenantId") VALUES(${key}::uuid,${e},${start},${end},${ctype ?? 'Full-time'},${status},${doc},${d.notes ?? null},'MANUAL',${u.id},${u.tenantId})`,
            );
        if (changed !== 1) throw new ConflictException();
        if (terminate && uploaded) await linkEnd(tx, u, key, uploaded);
        await refreshContract(tx, u, e);
        await audit(tx, u, terminate ? 'CONTRACT_END' : id ? 'CONTRACT_UPDATE' : 'CONTRACT_CREATE', key);
        const row = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id,"employeeId","startDate","endDate","contractType",status,notes,source,"tenantId" FROM employment_contracts WHERE id=${key}::uuid`,
        );
        return {
          ...row,
          ...(d.documentId || (uploaded && !terminate) ? { documentId: doc } : {}),
          ...(terminate && uploaded ? { terminationDocumentId: uploaded } : {}),
        };
      },
      roles,
    );
  }
  @Post('employees/:employeeId/contracts')
  @RequirePermission('employees:update')
  create(@CurrentUser() u: Actor, @Param('employeeId') e: string, @Body() d: CreateContractDto) {
    return this.change(u, e, null, d);
  }
  @Post('employees/:employeeId/contracts/with-document')
  @RequirePermission('employees:update')
  @UseInterceptors(upload)
  createFile(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Body() d: CreateContractDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException();
    return this.change(u, e, null, d, file);
  }
  @Patch('employees/:employeeId/contracts/:contractId')
  @RequirePermission('employees:update')
  edit(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('contractId') id: string,
    @Body() d: UpdateContractDto,
  ) {
    return this.change(u, e, id, d);
  }
  @Patch('employees/:employeeId/contracts/:contractId/with-document')
  @RequirePermission('employees:update')
  @UseInterceptors(upload)
  editFile(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('contractId') id: string,
    @Body() d: UpdateContractDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException();
    return this.change(u, e, id, d, file);
  }
  @Post('employees/:employeeId/contracts/:contractId/end')
  @HttpCode(200)
  @RequirePermission('employees:update')
  @UseInterceptors(upload)
  end(
    @CurrentUser() u: Actor,
    @Param('employeeId') e: string,
    @Param('contractId') id: string,
    @Body() d: EndContractDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.change(u, e, id, { endDate: d.endDate }, file, true, d.documentTypeId);
  }
  @Delete('employees/:employeeId/contracts/:contractId')
  @RequirePermission('employees:update')
  remove(@CurrentUser() u: Actor, @Param('employeeId') e: string, @Param('contractId') id: string) {
    return this.change(u, e, id, null);
  }
  @Put('contracts/settings/document-types')
  @Roles('System Admin', 'HR Manager')
  @PlatformOnly('OPERATOR')
  @RequirePermission('settings:update')
  types(@CurrentUser() u: Actor, @Body() body: Record<string, unknown>) {
    exact(body, 'documentTypeIds');
    const ids = body.documentTypeIds;
    if (
      !Array.isArray(ids) ||
      ids.length > 200 ||
      ids.some((i) => typeof i !== 'string' || !i.trim() || i.length > 64)
    )
      throw new BadRequestException();
    const documentTypeIds = [...new Set<string>(ids.map((i) => i.trim()))];
    return this.access.run(
      u,
      true,
      'settings:update',
      async (tx) => {
        await operator(tx, u);
        if (documentTypeIds.length) {
          const found = await tx.$queryRaw<any[]>(
            Prisma.sql`SELECT id FROM document_types WHERE id IN (${Prisma.join(documentTypeIds)}) AND "deletedAt" IS NULL AND "isActive" FOR SHARE`,
          );
          if (found.length !== documentTypeIds.length) throw new BadRequestException();
        }
        const update = { value: JSON.stringify(documentTypeIds), updatedById: u.id };
        await settingCommand(tx, 'systemSetting', 'upsert', {
          where: { key: setting },
          update,
          create: {
            key: setting,
            ...update,
            category: 'contracts',
            isPublic: false,
            description: 'Document type ids for employment contracts',
          },
        });
        await audit(tx, u, 'CONTRACT_TYPES', setting);
        return { documentTypeIds };
      },
      ['System Admin', 'HR Manager'],
    );
  }
  @Post('contracts/settings/run-status-sweep')
  @Roles('System Admin')
  @PlatformOnly('OPERATOR')
  @RequirePermission('employees:update')
  sweep(@CurrentUser() u: Actor) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await operator(tx, u);
        // Resolve the latest contract again, including any extension. A session
        // never changes other tenants, even when it holds platform authority.
        const today = contractToday();
        const rows = await tx.$queryRaw<
          { id: string }[]
        >`SELECT e.id FROM employees e JOIN agencies a ON a.id=e."agencyId" WHERE (e."tenantId"=${u.tenantId} OR e."tenantId" IS NULL) AND a."tenantId"=${u.tenantId} AND a."deletedAt" IS NULL AND e."deletedAt" IS NULL AND e.status<>'TERMINATED' AND e."contractEndDate"<${today} ORDER BY e.id LIMIT 10000 FOR UPDATE OF e FOR SHARE OF a`;
        let terminated = 0;
        for (const r of rows) {
          const [latest] = await contractScope(tx, u, r.id);
          if (latest?.endDate && latest.endDate < today) {
            await refreshContract(tx, u, r.id);
            terminated++;
          }
        }
        await audit(tx, u, 'CONTRACT_SWEEP', u.tenantId);
        return { scanned: rows.length, terminated, tenantId: u.tenantId };
      },
      ['System Admin'],
    );
  }
}
