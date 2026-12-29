import {
  Body,
  Controller,
  HttpCode,
  Post,
  Put,
  Patch,
  Param,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { BulkFinancialConfirmDto, BulkFinancialPreviewDto } from '../finance/dto/bulk-financial.dto';
import { SetDocumentProcurementDto } from '../document-procurement/dto/set-procurement.dto';
import { UpdateAlertDto } from '../compliance/dto/update-alert.dto';
import { DocumentAccessPolicy, documentPrincipal } from '../documents/document-access.policy';
import type { PrismaService } from '../prisma/prisma.service';
import { Actor, AoAccess, owner } from './access';
import { bulk } from './csv';
import { procurement } from './operations';
import { audit, requireOne, checkDocumentRole, hr } from './options';
import { namedWrite } from './client';
import { parent } from './references';

const alertRoles = [...hr, 'Compliance Officer'];
@Controller()
export class OperationsRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post('finance/bulk/preview')
  @HttpCode(200)
  @RequirePermission('finance:bulk-create')
  preview(@CurrentUser() u: Actor, @Body() dto: BulkFinancialPreviewDto) {
    return this.access.run(
      u,
      false,
      'finance:bulk-create',
      (tx) => bulk(tx, u, dto),
      undefined,
      'ReadCommitted',
    );
  }
  @Post('finance/bulk')
  @RequirePermission('finance:bulk-create')
  async confirm(@CurrentUser() u: Actor, @Body() dto: BulkFinancialConfirmDto) {
    try {
      return await this.access.run(
        u,
        true,
        'finance:bulk-create',
        (tx) => bulk(tx, u, dto, dto),
        undefined,
        'ReadCommitted',
      );
    } catch (e) {
      if (e?.code === 'P2002' || e?.meta?.code === '23505') throw new ConflictException();
      throw e;
    }
  }
  @Put('document-procurements')
  @RequirePermission('documents:update')
  async track(@CurrentUser() u: Actor, @Body() dto: SetDocumentProcurementDto) {
    return this.access.run(u, true, 'documents:update', async (tx) => {
      const policy = new DocumentAccessPolicy(tx as PrismaService),
        caller = documentPrincipal(u);
      await policy.assertCapability(caller, 'update', dto.ownerType);
      const target = await policy.assertCanAttach(caller, dto.ownerType, dto.ownerId, tx, true);
      if (target.tenantId !== u.tenantId) throw new NotFoundException();
      await parent(tx, u, 'document_procurements.tenantId', u.tenantId);
      await parent(tx, u, 'document_procurements.ownerType/ownerId', dto.ownerId, dto.ownerType);
      const result = await procurement(
        tx,
        u,
        { ownerId: dto.ownerId, ownerType: dto.ownerType, type: dto.documentTypeId, status: dto.status },
        { note: dto.note ?? null },
      );
      const row = await tx.documentProcurement.findFirst({ where: { id: result.id, tenantId: u.tenantId } });
      const documentType = await tx.documentType.findFirst({
        where: { id: dto.documentTypeId, deletedAt: null },
        select: { id: true, name: true, category: true },
      });
      if (!row || !documentType) throw new NotFoundException();
      return { ...row, documentType };
    });
  }
  @Patch('compliance/alerts/:id')
  @Roles(...alertRoles)
  @RequirePermission('compliance:update')
  updateAlert(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: UpdateAlertDto) {
    if (
      (dto.status === undefined && dto.notes === undefined) ||
      dto.status === null ||
      (dto.notes != null && (dto.notes.length > 8192 || dto.notes.includes('\0')))
    )
      throw new BadRequestException();
    return this.access.run(
      u,
      true,
      'compliance:update',
      async (tx) => {
        const row = requireOne(
          await tx.$queryRaw<
            { documentId: string | null; entityType: string; entityId: string; tenantId: string | null }[]
          >`SELECT "documentId","entityType","entityId","tenantId" FROM compliance_alerts WHERE id=${id} AND ("tenantId"=${u.tenantId} OR ("tenantId" IS NULL AND "documentId" IS NOT NULL)) FOR UPDATE`,
        );
        const policy = new DocumentAccessPolicy(tx as PrismaService);
        const caller = documentPrincipal(u);
        if (row.documentId !== null) {
          await policy.withSharedDocument(
            caller,
            row.documentId,
            'read',
            async (t, doc, scope) => {
              if (
                (doc.tenantId && doc.tenantId !== u.tenantId) ||
                scope.tenantId !== u.tenantId ||
                row.entityId !== doc.entityId ||
                row.entityType !== doc.entityType
              )
                throw new NotFoundException();
              const info = await t.document.findFirst({
                where: { id: row.documentId, deletedAt: null },
                select: { documentTypeId: true },
              });
              if (!info) throw new NotFoundException();
              if (info.documentTypeId) await checkDocumentRole(t, u, info.documentTypeId);
            },
            tx,
          );
        }
        if (['EMPLOYEE', 'APPLICANT', 'CANDIDATE'].includes(row.entityType)) {
          const person = await owner(tx, row.entityType, row.entityId, u.tenantId);
          if (!u.agencyIsSystem && person.agencyId !== u.agencyId) throw new NotFoundException();
        } else if (!row.documentId) throw new NotFoundException();
        const changed = await namedWrite(
          'edit-alert',
          () => tx.$executeRaw`UPDATE compliance_alerts SET
        status=COALESCE(${dto.status ?? null}::"AlertStatus",status),
        notes=CASE WHEN ${dto.notes !== undefined} THEN ${dto.notes ?? null}::text ELSE notes END,
        "resolvedById"=CASE WHEN ${dto.status === 'RESOLVED'} THEN ${u.id} ELSE "resolvedById" END,
        "resolvedAt"=CASE WHEN ${dto.status === 'RESOLVED'} THEN clock_timestamp() ELSE "resolvedAt" END,
        "updatedAt"=clock_timestamp() WHERE id=${id} AND "tenantId" IS NOT DISTINCT FROM ${row.tenantId} AND "documentId" IS NOT DISTINCT FROM ${row.documentId}`,
        );
        if (changed !== 1) throw new ConflictException();
        await audit(tx, u, 'UPDATE_ALERT', id);
        return tx.complianceAlert.findUniqueOrThrow({ where: { id }, include: { document: true } });
      },
      alertRoles,
    );
  }
}
