/**
 * Phase 4 (TW-005-SCHEMA / BD-20) — document procurement tracking.
 *
 * What it is: the state of obtaining a required document for one applicant /
 * candidate or employee (REQUESTED, APPLIED, IN_PROGRESS, RECEIVED,
 * CANCELLED). What it is NOT: document verification. Setting any state —
 * RECEIVED included — never creates, verifies or changes a document and
 * never satisfies a mandatory-document requirement (the required-documents
 * resolver ignores procurement when deciding SATISFIED).
 *
 * Authorization reuses the existing document rules (no new policy):
 *   read   documents read capability + the owner in the caller's tenant scope
 *   set    documents `update` capability for the owner type + owner in scope
 * Refusals for owners outside the scope are 404 (no existence oracle).
 *
 * Transition rules and notifications are NOT approved (TW-005-SCHEMA): any
 * approved state may be recorded, no order is enforced and nobody is
 * notified. Every change (with the previous state) is audited in the same
 * transaction. The row's tenant is the owner's authoritative tenant; an
 * owner without a resolvable tenant cannot be tracked (fail closed).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { DocumentAccessPolicy, documentPrincipal } from '../documents/document-access.policy';
import { SetDocumentProcurementDto, PROCUREMENT_OWNER_TYPES } from './dto/set-procurement.dto';
import { resolveRequiredDocuments, subjectKey, RequirementSubject } from '../documents/required-documents.resolver';

@Injectable()
export class DocumentProcurementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TenantAuditLogService,
  ) {}

  private policy() { return new DocumentAccessPolicy(this.prisma); }

  async list(ownerType: string, ownerId: string, caller: any) {
    if (!(PROCUREMENT_OWNER_TYPES as readonly string[]).includes(ownerType)) {
      throw new BadRequestException({ code: 'PROCUREMENT.OWNER_TYPE_INVALID', message: 'ownerType must be APPLICANT or EMPLOYEE' });
    }
    const principal = documentPrincipal(caller);
    await this.policy().assertCapability(principal, 'read', ownerType);
    const owner = await this.policy().assertCanAttach(principal, ownerType, ownerId);
    return (this.prisma as any).documentProcurement.findMany({ // @tenant-reviewed: tw005-procurement (owner authorized above; rows of the owner's tenant only)
      where: { ownerType, ownerId, ...(owner.tenantId ? { tenantId: owner.tenantId } : {}) },
      include: { documentType: { select: { id: true, name: true, category: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * Phase 4 (BD-20): the person's required documents from the canonical
   * resolver — current workflow stage (and legacy stage template) + job type
   * + job ad, with provenance, state and (information only) procurement.
   */
  async requirements(ownerType: string, ownerId: string, caller: any) {
    if (!(PROCUREMENT_OWNER_TYPES as readonly string[]).includes(ownerType)) {
      throw new BadRequestException({ code: 'PROCUREMENT.OWNER_TYPE_INVALID', message: 'ownerType must be APPLICANT or EMPLOYEE' });
    }
    const principal = documentPrincipal(caller);
    await this.policy().assertCapability(principal, 'read', ownerType);
    const owner = await this.policy().assertCanAttach(principal, ownerType, ownerId);
    const db: any = this.prisma;
    let subject: RequirementSubject;
    if (ownerType === 'APPLICANT') {
      const a = await db.applicant.findUnique({ where: { id: ownerId }, select: { jobTypeId: true, jobAdId: true, currentWorkflowStageId: true } }); // @tenant-reviewed: phase4-required-docs (owner authorized above)
      const prog = await db.candidateStageProgress.findFirst({ // @tenant-reviewed: phase4-required-docs (owner authorized above)
        where: { status: { in: ['ACTIVE', 'IN_PROGRESS'] }, assignment: { candidateId: ownerId, status: 'ACTIVE' } },
        orderBy: { enteredAt: 'desc' }, select: { stageId: true },
      });
      subject = { kind: 'APPLICANT', id: ownerId, tenantId: owner.tenantId ?? null, jobTypeId: a?.jobTypeId, jobAdId: a?.jobAdId, stageId: prog?.stageId ?? null, stageTemplateId: a?.currentWorkflowStageId ?? null };
    } else {
      const e = await db.employee.findUnique({ where: { id: ownerId }, select: { jobTypeId: true } }); // @tenant-reviewed: phase4-required-docs (owner authorized above)
      const asg = await db.employeeWorkflowAssignment.findFirst({ where: { employeeId: ownerId, status: 'ACTIVE' }, select: { currentStageId: true } }); // @tenant-reviewed: phase4-required-docs (owner authorized above)
      const legacy = await db.employeeStage.findFirst({ where: { employeeId: ownerId, status: 'IN_PROGRESS' }, select: { stageId: true } }); // @tenant-reviewed: phase4-required-docs (owner authorized above)
      subject = { kind: 'EMPLOYEE', id: ownerId, tenantId: owner.tenantId ?? null, jobTypeId: e?.jobTypeId, stageId: asg?.currentStageId ?? null, stageTemplateId: legacy?.stageId ?? null };
    }
    const r = (await resolveRequiredDocuments(db, [subject])).get(subjectKey(subject))!;
    return r;
  }

  async set(dto: SetDocumentProcurementDto, caller: any) {
    const principal = documentPrincipal(caller);
    await this.policy().assertCapability(principal, 'update', dto.ownerType);
    const type = await (this.prisma as any).documentType.findFirst({ where: { id: dto.documentTypeId, deletedAt: null }, select: { id: true } });
    if (!type) throw new NotFoundException({ code: 'PROCUREMENT.DOCUMENT_TYPE_NOT_FOUND', message: 'Document type not found' });
    return (this.prisma as any).$transaction(async (tx: any) => {
      // Owner in scope, held FOR SHARE so a concurrent tenant reassignment
      // cannot interleave with the write.
      const owner = await this.policy().assertCanAttach(principal, dto.ownerType, dto.ownerId, tx, true);
      if (!owner.tenantId) {
        throw new ConflictException({ code: 'PROCUREMENT.OWNER_TENANT_UNRESOLVED', message: 'The owner has no tenant; procurement cannot be tracked' });
      }
      const where = { ownerType_ownerId_documentTypeId: { ownerType: dto.ownerType, ownerId: dto.ownerId, documentTypeId: dto.documentTypeId } };
      // Row lock (or the unique index for a first insert) serialises concurrent changes.
      await tx.$queryRaw`SELECT "id" FROM "document_procurements"
        WHERE "ownerType" = ${dto.ownerType}::"EntityType" AND "ownerId" = ${dto.ownerId} AND "documentTypeId" = ${dto.documentTypeId} FOR UPDATE`;
      const prev = await tx.documentProcurement.findUnique({ where });
      if (prev && prev.tenantId !== owner.tenantId) {
        // A row stamped with another tenant is never changed (fail closed).
        throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: `Entity ${dto.ownerId} not found` });
      }
      const row = prev
        ? await tx.documentProcurement.update({ where, data: { status: dto.status, note: dto.note ?? null, updatedById: principal.userId } })
        : await tx.documentProcurement.create({
            data: {
              tenantId: owner.tenantId, ownerType: dto.ownerType, ownerId: dto.ownerId, documentTypeId: dto.documentTypeId,
              status: dto.status, note: dto.note ?? null, createdById: principal.userId,
            },
          });
      await this.audit.writeInTx(tx, {
        userId: principal.userId, action: 'DOCUMENT_PROCUREMENT_SET', entity: 'DocumentProcurement', entityId: row.id,
        tenantId: owner.tenantId,
        changes: { ownerType: dto.ownerType, ownerId: dto.ownerId, documentTypeId: dto.documentTypeId, from: prev?.status ?? null, to: dto.status },
      } as any);
      return tx.documentProcurement.findUnique({ where: { id: row.id }, include: { documentType: { select: { id: true, name: true, category: true } } } });
    });
  }
}
