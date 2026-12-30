import { trackedUpload } from './upload-transaction';
import {
  Controller,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UploadedFile,
  UseInterceptors,
  Req,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, DOCUMENT_MIME, memoryUpload } from '../common/storage/multer.config';
import { contentMatchesDeclared } from '../common/storage/content-sniff';
import { CreateFinancialRecordDto } from '../finance/dto/create-financial-record.dto';
import { UpdateFinancialRecordDto } from '../finance/dto/update-financial-record.dto';
import { UpdateStatusDto } from '../finance/dto/update-status.dto';
import { FINANCE_WRITE_ROLES as writers, FINANCE_STATUS_ROLES as statuses } from '../finance/constants';
import { guardEmployeeFinanceMonths, requireFinanceDate } from '../finance/finance-payroll-lock';
import { Actor, AoAccess, Tx, owner } from './access';
import { moneyCommand } from './fence';
import { namedWrite } from './client';
import { audit, requireOne, exact } from './options';
import { agencyLock } from './write-check';

function money(value: unknown) {
  if (!['string', 'number'].includes(typeof value) || !/^\d{1,8}(?:\.\d{1,2})?$/.test(String(value)))
    throw new BadRequestException('Invalid amount');
  return new Prisma.Decimal(String(value));
}
async function checkedOwner(tx: Tx, u: Actor, kind: string, id: string) {
  if (kind === 'AGENCY') {
    await agencyLock(tx, u, id);
    return;
  }
  if (!['EMPLOYEE', 'APPLICANT'].includes(kind)) throw new BadRequestException();
  const p = await owner(tx, kind, id, u.tenantId);
  if (!u.agencyIsSystem && p.agencyId !== u.agencyId) throw new NotFoundException();
}
async function months(tx: Tx, u: Actor, r: any, extra: (Date | string)[] = []) {
  if (r.entityType !== 'EMPLOYEE') return;
  const own = await guardEmployeeFinanceMonths(tx, r.entityId, [
    r.transactionDate,
    r.deductionDate,
    ...extra,
  ]);
  if (!own || own.tenantId !== u.tenantId) throw new NotFoundException();
}
export async function locked(tx: Tx, u: Actor, id: string, deleted = false) {
  const row = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM financial_records WHERE id=${id} AND "tenantId"=${u.tenantId} AND ("deletedAt" IS NOT NULL)=${deleted} FOR UPDATE`,
  );
  await checkedOwner(tx, u, row.entityType, row.entityId);
  if (row.applicantId && row.entityType === 'EMPLOYEE') {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT a.id FROM applicants a LEFT JOIN agencies g ON g.id=a."agencyId" WHERE a.id=${row.applicantId} AND a."convertedToEmployeeId"=${row.entityId} AND coalesce(a."tenantId",g."tenantId")=${u.tenantId} AND (g."tenantId" IS NULL OR g."tenantId"=${u.tenantId}) FOR SHARE OF a`,
    );
  } else if (row.applicantId) await owner(tx, 'APPLICANT', row.applicantId, u.tenantId);
  const children = await tx.$queryRaw<
    any[]
  >`SELECT id,"tenantId",amount,"deductionDate","payrollReference" FROM financial_record_deductions WHERE "financialRecordId"=${id} ORDER BY "deductionDate" DESC,"createdAt" DESC,id FOR UPDATE`;
  if (children.some((d) => d.tenantId !== null && d.tenantId !== u.tenantId)) throw new ConflictException();
  return { ...row, children };
}
async function log(tx: Tx, u: Actor, id: string, action: string, changes: object) {
  await audit(tx, u, action, id);
  const count = await namedWrite(
    'audit_logs',
    () =>
      tx.$executeRaw`INSERT INTO audit_logs(id,"userId",action,entity,"entityId",changes,"tenantId") VALUES(${randomUUID()},${u.id},${action},'FinancialRecord',${id},${JSON.stringify(changes)}::jsonb,${u.tenantId})`,
  );
  if (count !== 1) throw new ConflictException();
}
async function fields(tx: Tx, u: Actor, body: UpdateFinancialRecordDto) {
  const data: any = {};
  for (const k of [
    'currency',
    'transactionType',
    'transactionDate',
    'description',
    'paymentMethod',
    'paidByName',
    'paidById',
    'companyDisbursedAmount',
    'employeeOrAgencyPaidAmount',
    'notes',
  ]) {
    const v = body[k];
    if (v === undefined) continue;
    if (k === 'companyDisbursedAmount' || k === 'employeeOrAgencyPaidAmount') data[k] = money(v).toFixed(2);
    else if (k === 'transactionDate') data[k] = requireFinanceDate(v, 'transactionDate');
    else {
      if (
        (v !== null && (typeof v !== 'string' || v.includes('\0') || v.length > 8192)) ||
        (['currency', 'transactionType'].includes(k) && !v?.trim())
      )
        throw new BadRequestException();
      data[k] = v;
    }
  }
  if (data.paidById !== undefined && data.paidById !== null)
    requireOne(
      await tx.$queryRaw<
        object[]
      >`SELECT x.id FROM users x JOIN tenant_memberships m ON m."userId"=x.id JOIN agencies a ON a.id=x."agencyId" WHERE x.id=${data.paidById} AND x."deletedAt" IS NULL AND x.status='ACTIVE' AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND a."tenantId"=${u.tenantId} AND a."deletedAt" IS NULL FOR SHARE OF x,m,a`,
    );
  if (data.transactionType) {
    const active = await tx.financeTransactionType.findMany({
      where: { isActive: true },
      select: { name: true },
    });
    if (active.length && !active.some((t) => t.name === data.transactionType))
      throw new BadRequestException();
  }
  if (!Object.keys(data).length) throw new BadRequestException();
  return data;
}
const sum = (items: any[]) =>
  items.reduce((s: Prisma.Decimal, d) => s.plus(String(d.amount)), new Prisma.Decimal(0));
async function present(tx: Tx, u: Actor, id: string) {
  const r = await tx.financialRecord.findFirstOrThrow({
    where: { id, tenantId: u.tenantId, deletedAt: null },
    include: {
      deductions: {
        where: { OR: [{ tenantId: u.tenantId }, { tenantId: null }] },
        orderBy: { deductionDate: 'asc' },
      },
      attachments: {
        where: { deletedAt: null, OR: [{ tenantId: u.tenantId }, { tenantId: null }] },
        select: { id: true, name: true, mimeType: true, fileSize: true, createdAt: true },
      },
    },
  });
  return r;
}
async function write(tx: Tx, u: Actor, id: string, action: string, data: any, changes: object = data) {
  await moneyCommand(tx, u, id, 'financialRecord', 'update', {
    where: { id, tenantId: u.tenantId, deletedAt: null },
    data,
  });
  await log(tx, u, id, 'FINANCIAL_RECORD_' + action, changes);
  return data.deletedAt ? { message: 'Financial record deleted' } : present(tx, u, id);
}
@Controller('finance')
export class MoneyRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private run(u: Actor, op: string, fn: (tx: Tx) => Promise<any>) {
    return this.access.run(u, true, 'finance:' + op, fn, op === 'status' ? [...statuses] : [...writers]);
  }
  @Post()
  @Roles(...writers)
  @RequirePermission('finance:create')
  create(@CurrentUser() u: Actor, @Body() dto: CreateFinancialRecordDto) {
    return this.run(u, 'create', async (tx) => {
      const { entityType, entityId } = dto;
      await checkedOwner(tx, u, entityType, entityId);
      const data = await fields(tx, u, dto),
        id = randomUUID();
      await months(tx, u, { entityType, entityId, ...data });
      let applicantId: string | null = null,
        stageAtCreation = entityType;
      if (entityType === 'APPLICANT') {
        const p = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT tier FROM applicants WHERE id=${entityId} AND "convertedToEmployeeId" IS NULL FOR SHARE`,
        );
        applicantId = entityId;
        stageAtCreation = p.tier === 'LEAD' ? 'LEAD' : 'CANDIDATE';
      } else if (entityType === 'EMPLOYEE') {
        // Conversion archives the source applicant. Lock its identity and
        // attribution without treating it as a live applicant or rewriting it.
        const origins = await tx.$queryRaw<
          any[]
        >`SELECT id,"tenantId","agencyId" FROM applicants WHERE "convertedToEmployeeId"=${entityId} ORDER BY id LIMIT 2 FOR SHARE`;
        if (origins.length > 1) throw new ConflictException('Ambiguous employee origin');
        const p = origins[0];
        if (p) {
          if (p.tenantId && p.tenantId !== u.tenantId) throw new NotFoundException();
          if (p.agencyId) {
            const a = requireOne(
              await tx.$queryRaw<any[]>`SELECT "tenantId" FROM agencies WHERE id=${p.agencyId} FOR SHARE`,
            );
            if (
              (a.tenantId && a.tenantId !== u.tenantId) ||
              (p.tenantId ?? a.tenantId) !== u.tenantId ||
              (!u.agencyIsSystem && u.agencyId !== p.agencyId)
            )
              throw new NotFoundException();
          } else if (p.tenantId !== u.tenantId || !u.agencyIsSystem) throw new NotFoundException();
          applicantId = p.id;
        }
      }
      const values = {
        ...data,
        id,
        tenantId: u.tenantId,
        createdById: u.id,
        entityType,
        entityId,
        stageAtCreation,
        applicantId,
        status: 'PENDING',
      };
      await moneyCommand(tx, u, id, 'financialRecord', 'create', { data: values });
      await log(tx, u, id, 'FINANCIAL_RECORD_CREATED', values);
      return present(tx, u, id);
    });
  }
  @Patch(':id')
  @Roles(...writers)
  @RequirePermission('finance:update')
  edit(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() dto: UpdateFinancialRecordDto,
    @Req() req: any,
  ) {
    return this.run(u, 'update', async (tx) => {
      const r = await locked(tx, u, id);
      const data = await fields(
        tx,
        u,
        Object.fromEntries(
          Object.entries(dto).filter(([k]) => Object.prototype.hasOwnProperty.call(req.body, k)),
        ),
      );
      await months(tx, u, r, [data.transactionDate, ...r.children.map((x) => x.deductionDate)]);
      if (data.companyDisbursedAmount !== undefined) {
        const amount = money(data.companyDisbursedAmount);
        if (
          amount.lt(String(r.deductionAmount ?? 0)) ||
          amount.lt(sum(r.children)) ||
          (r.status === 'DEDUCTED' && !amount.eq(String(r.companyDisbursedAmount)))
        )
          throw new ConflictException();
      }
      if (data.currency && data.currency !== r.currency && (r.children.length || r.deductionAmount != null))
        throw new ConflictException();
      return write(tx, u, id, 'UPDATED', data);
    });
  }
  @Patch(':id/status')
  @Roles(...statuses)
  @RequirePermission('finance:status')
  status(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateStatusDto) {
    return this.run(u, 'status', async (tx) => {
      const r = await locked(tx, u, id);
      const date =
        d.deductionDate === undefined
          ? r.deductionDate
          : requireFinanceDate(d.deductionDate, 'deductionDate');
      await months(tx, u, r, [date, ...r.children.map((x) => x.deductionDate)]);
      const amt =
        d.deductionAmount !== undefined ? money(d.deductionAmount) : money(String(r.deductionAmount ?? 0));
      if (amt.gt(String(r.companyDisbursedAmount)) || (d.status !== 'PENDING' && amt.lte(0)))
        throw new BadRequestException();
      if (r.children.length) throw new ConflictException('Change individual deductions');
      return write(tx, u, id, 'STATUS_CHANGED', {
        status: d.status,
        deductionDate: date,
        deductionAmount: amt.toFixed(2),
        payrollReference: d.payrollReference,
      });
    });
  }
  @Delete(':id')
  @Roles(...writers)
  @RequirePermission('finance:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, 'delete', async (tx) => {
      const r = await locked(tx, u, id);
      await months(
        tx,
        u,
        r,
        r.children.map((x) => x.deductionDate),
      );
      return write(tx, u, id, 'DELETED', { deletedAt: new Date(), deletedBy: u.id });
    });
  }
  @Post(':id/deductions')
  @Roles(...statuses)
  @RequirePermission('finance:status')
  add(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Record<string, unknown>) {
    exact(d, 'amount deductionDate payrollReference notes');
    if (
      typeof d.deductionDate !== 'string' ||
      [d.payrollReference, d.notes].some(
        (v) => v != null && (typeof v !== 'string' || v.length > 4096 || v.includes('\0')),
      )
    )
      throw new BadRequestException();
    const amount = money(d.amount),
      deductionDate = requireFinanceDate(d.deductionDate, 'deductionDate');
    if (amount.lte(0)) throw new BadRequestException();
    return this.run(u, 'status', async (tx) => {
      const r = await locked(tx, u, id);
      await months(tx, u, r, [deductionDate]);
      const previous = sum(r.children),
        total = previous.plus(amount);
      if (!previous.eq(String(r.deductionAmount ?? 0)))
        throw new ConflictException('Existing manual deduction');
      if (total.gt(String(r.companyDisbursedAmount)))
        throw new BadRequestException('Deduction exceeds remaining balance');
      const deductionId = randomUUID();
      await moneyCommand(tx, u, id, 'financialRecordDeduction', 'create', {
        data: {
          id: deductionId,
          financialRecordId: id,
          tenantId: u.tenantId,
          createdById: u.id,
          amount: amount.toFixed(2),
          deductionDate,
          notes: d.notes ?? null,
          payrollReference: d.payrollReference ?? null,
        },
      });
      return write(
        tx,
        u,
        id,
        'DEDUCTION_ADDED',
        {
          deductionAmount: total.toFixed(2),
          deductionDate,
          status: total.eq(String(r.companyDisbursedAmount)) ? 'DEDUCTED' : 'PARTIAL',
          payrollReference: d.payrollReference ?? r.payrollReference,
        },
        { deductionId, amount: amount.toFixed(2), deductionDate, total: total.toFixed(2) },
      );
    });
  }
  @Delete('deductions/:deductionId')
  @Roles(...statuses)
  @RequirePermission('finance:status')
  undo(@CurrentUser() u: Actor, @Param('deductionId') deductionId: string) {
    return this.run(u, 'status', async (tx) => {
      const { financialRecordId: id } = requireOne(
        await tx.financialRecordDeduction.findMany({
          where: { id: deductionId, OR: [{ tenantId: u.tenantId }, { tenantId: null }] },
          select: { financialRecordId: true },
        }),
      );
      const r = await locked(tx, u, id);
      const old = requireOne<any>(r.children.filter((x) => x.id === deductionId));
      await months(tx, u, r, [old.deductionDate]);
      if (!sum(r.children).eq(String(r.deductionAmount ?? 0))) throw new ConflictException();
      const remaining = r.children.filter((x) => x.id !== deductionId),
        total = sum(remaining);
      await moneyCommand(tx, u, id, 'financialRecordDeduction', 'delete', {
        where: { id: deductionId, financialRecordId: id, tenantId: old.tenantId },
      });
      const latest = remaining[0];
      return write(
        tx,
        u,
        id,
        'DEDUCTION_REMOVED',
        {
          deductionAmount: total.isZero() ? null : total.toFixed(2),
          deductionDate: latest?.deductionDate ?? null,
          payrollReference: latest?.payrollReference ?? null,
          status: total.isZero()
            ? 'PENDING'
            : total.eq(String(r.companyDisbursedAmount))
              ? 'DEDUCTED'
              : 'PARTIAL',
        },
        {
          deductionId,
          amount: String(old.amount),
          deductionDate: old.deductionDate,
          total: total.toFixed(2),
        },
      );
    });
  }
  @Post(':id/attachments')
  @Roles(...writers)
  @RequirePermission('finance:update')
  @UseInterceptors(
    FileInterceptor('file', memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: 10 * 1024 * 1024 })),
  )
  attach(@CurrentUser() u: Actor, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file?.size || !contentMatchesDeclared(file.buffer, file.mimetype)) throw new BadRequestException();
    return this.run(u, 'update', async (tx) => {
      const r = await locked(tx, u, id);
      await months(tx, u, r);
      const name = decodeUploadFilename(file.originalname),
        attachmentId = randomUUID();
      const obj = await trackedUpload(this.modules.get(StorageService, { strict: false }), file.buffer, {
        originalName: name,
        keyPrefix: 'finance/' + id + '/attachments',
        contentType: file.mimetype,
        inline: false,
      });
      const row = await moneyCommand(tx, u, id, 'financialRecordAttachment', 'create', {
        data: {
          id: attachmentId,
          tenantId: u.tenantId,
          financialRecordId: id,
          fileUrl: obj.url,
          fileSize: file.size,
          mimeType: file.mimetype,
          name,
          uploadedById: u.id,
        },
      });
      await log(tx, u, id, 'FINANCIAL_ATTACHMENT_ADDED', { attachmentId, name });
      delete row.fileUrl;
      return row;
    });
  }
  @Delete(':id/attachments/:attachmentId')
  @Roles(...writers)
  @RequirePermission('finance:update')
  detach(@CurrentUser() u: Actor, @Param('id') id: string, @Param('attachmentId') attachmentId: string) {
    return this.run(u, 'update', async (tx) => {
      const r = await locked(tx, u, id);
      await months(tx, u, r);
      const attachment = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "tenantId" FROM financial_record_attachments WHERE id=${attachmentId} AND "financialRecordId"=${id} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL FOR UPDATE`,
      );
      const where = {
        id: attachmentId,
        tenantId: attachment.tenantId,
        financialRecordId: id,
        deletedAt: null,
      };
      await moneyCommand(tx, u, id, 'financialRecordAttachment', 'update', {
        where,
        data: { deletedAt: new Date(), deletedBy: u.id },
      });
      await log(tx, u, id, 'FINANCIAL_ATTACHMENT_REMOVED', { attachmentId });
      return { message: 'Attachment removed' };
    });
  }
}
