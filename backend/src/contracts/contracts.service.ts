import { Prisma } from '@prisma/client';
import { Injectable, NotFoundException, BadRequestException, ConflictException, Logger, Inject, Optional, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { guardStringArray } from '../common/validation/body-guards';
import { isTerminationDocumentCheckViolation, terminationDocumentConflict } from './contract-constraints';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { CreateContractDto, UpdateContractDto, EndContractDto } from './dto/contract.dto';
import { DocumentsService } from '../documents/documents.service';
import { decodeUploadFilename } from '../common/storage/multer.config';
import { DocumentAccessPolicy, DocumentCaller, actorIdOf } from '../documents/document-access.policy';

/**
 * Employment Contracts — first-class contract records for an employee.
 *
 * Each row has an effective `startDate` and an optional `endDate`
 * (NULL = open-ended). Multiple rows chain into a chronological
 * employment timeline (initial contract → renewal → …). This is
 * distinct from EmployeeWorkHistory, which records discrete post-hire
 * events (probation, termination).
 *
 * Integration: `syncFromDocument()` is called by DocumentsService after
 * an "Employment/Work Contract" document is uploaded, so the contract
 * record is auto-created/updated from the document (Issue Date → start,
 * Expiry Date → end) — no double data entry.
 *
 * Tenant scoping mirrors the EmployeeWorkHistory pilot: reads/writes go
 * through `PilotPrismaAccessor` and apply `scope.tenantWhere()` /
 * `scope.tenantData()` when the pilot is active; production default is
 * legacy behaviour.
 */
@Injectable()
export class ContractsService {
  private readonly logger = new Logger('ContractsService');

  /** system_settings key holding the JSON array of DocumentType ids that
   *  map to contracts. Empty/unset → fall back to name matching. */
  private static readonly SETTING_KEY = 'contracts.documentTypeIds';
  /** Default document-type name matches when no ids are configured. */
  private static readonly DEFAULT_TYPE_NAMES = ['employment contract', 'work contract'];
  /** Phase 3 (TW-006, BD-21) — default names that identify a termination
   *  document type when the caller does not choose one (six languages). */
  private static readonly TERMINATION_TYPE_NAMES = [
    'termination', 'kündigung', 'kuendigung', 'výpoveď', 'vypoved', 'ukončenie',
    'увольнение', 'расторжение', 'fesih', 'işten çıkış', 'إنهاء',
  ];

  constructor(
    private legacyPrisma: PrismaService,
    private pilot: PilotPrismaAccessor,
    // forwardRef + Optional: DocumentsModule imports ContractsModule
    // (for auto-sync), so this is a two-way link resolved lazily.
    // Optional keeps harness scripts that build ContractsService
    // directly working.
    @Optional() @Inject(forwardRef(() => DocumentsService)) private documents?: DocumentsService,
  ) {
    this.access = new DocumentAccessPolicy(legacyPrisma);
  }

  /** Phase 1.1-B — the central document access policy (employee owner gate, document links). */
  private readonly access: DocumentAccessPolicy;

  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  private scope(): PilotScope {
    return getPilotScope(this.pilot, 'contracts');
  }

  private get include() {
    // `createdById` is a plain column, not a relation — so it is NOT
    // includable. Only the document relation is joined here.
    // Phase 1.1-C (REV-030): no storage locator (`fileUrl`) is selected;
    // the facts needed to revalidate the link are selected and stripped by
    // presentContracts() before anything is returned.
    return {
      document: { select: { id: true, docId: true, name: true, documentTypeId: true, entityType: true, entityId: true, deletedAt: true } },
      // Phase 4 (TW-006-SCHEMA): the independent termination document.
      terminationDocument: { select: { id: true, docId: true, name: true, documentTypeId: true, status: true, entityType: true, entityId: true, deletedAt: true } },
    };
  }

  /**
   * Phase 1.1-C (REV-030) — revalidate every document link when contracts
   * are RETURNED (not only when a link is submitted). A link is shown only
   * when the document exists, is live, belongs to THIS contract's employee
   * and the caller may read it under the central policy (capability +
   * owner-authoritative tenant + no conflicting metadata). Otherwise the
   * contract itself is still returned, with `documentId` / `document`
   * withheld and `documentLinkStatus: 'UNAVAILABLE'` — no metadata or
   * storage reference of the foreign or stale document is exposed. The
   * stored link is NOT modified (report: CONTRACT_* categories of
   * scripts/saas/document-tenant-inconsistency-report.ts).
   */
  private async presentContracts(rows: any[], caller: DocumentCaller): Promise<any[]> {
    const verdict = new Map<string, boolean>();
    // Phase 4 (TW-006-SCHEMA): the termination-document link is revalidated
    // exactly like the contract-document link (live, same employee, readable
    // by the caller); otherwise it is withheld as UNAVAILABLE.
    const check = async (id: string | null | undefined, d: any, employeeId: string) => {
      if (!id || verdict.has(id)) return;
      let ok = !!d && !d.deletedAt && d.entityType === 'EMPLOYEE' && d.entityId === employeeId;
      if (ok) {
        try { await this.access.authorize(caller, id, 'read'); } catch { ok = false; }
      }
      verdict.set(id, ok);
    };
    for (const r of rows) {
      if (!r) continue;
      await check(r.documentId, r.document, r.employeeId);
      await check(r.terminationDocumentId, r.terminationDocument, r.employeeId);
    }
    return rows.map((r) => {
      if (!r) return r;
      let out: any = { ...r };
      if (!r.documentId) out = { ...out, document: null };
      else if (!verdict.get(r.documentId)) out = { ...out, documentId: null, document: null, documentLinkStatus: 'UNAVAILABLE' };
      else {
        const { id, docId, name, documentTypeId } = r.document;
        out = { ...out, document: { id, docId, name, documentTypeId }, documentLinkStatus: 'OK' };
      }
      if (!r.terminationDocumentId) out = { ...out, terminationDocumentId: null, terminationDocument: null };
      else if (!verdict.get(r.terminationDocumentId)) {
        out = { ...out, terminationDocumentId: null, terminationDocument: null, terminationDocumentLinkStatus: 'UNAVAILABLE' };
      } else {
        const { id, docId, name, documentTypeId, status } = r.terminationDocument;
        out = { ...out, terminationDocument: { id, docId, name, documentTypeId, status }, terminationDocumentLinkStatus: 'OK' };
      }
      return out;
    });
  }

  private async presentContract(row: any, caller: DocumentCaller): Promise<any> {
    return (await this.presentContracts([row], caller))[0];
  }

  /** Derive the display status from the effective dates. */
  private static deriveStatus(start: Date, end: Date | null): string {
    const now = Date.now();
    if (start.getTime() > now) return 'UPCOMING';
    if (end && end.getTime() < now) return 'ENDED';
    return 'ACTIVE';
  }

  /**
   * Phase 1.1-B (SEC-18, SEC-31 — contract attachments) — the employee must
   * exist, be live and belong to the caller's selected tenant (platform:
   * any), decided by the central document policy in every mode (the pilot
   * predicate alone is inert in production).
   */
  private async assertEmployeeAccess(employeeId: string, scope: PilotScope, caller: DocumentCaller): Promise<void> {
    const emp = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null, ...scope.tenantWhere() },
      select: { id: true },
    });
    if (!emp) throw new NotFoundException(`Employee ${employeeId} not found`);
    try {
      await this.access.assertCanAttach(caller, 'EMPLOYEE', employeeId);
    } catch {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }
  }

  /** REV-032: the same owner gate inside a transaction, employee row held FOR SHARE. */
  private async assertEmployeeAccessTx(employeeId: string, caller: DocumentCaller, tx: Prisma.TransactionClient): Promise<void> {
    const live: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "employees" WHERE "id" = ${employeeId} AND "deletedAt" IS NULL FOR SHARE`);
    if (!live.length) throw new NotFoundException(`Employee ${employeeId} not found`);
    try {
      await this.access.assertCanAttach(caller, 'EMPLOYEE', employeeId, tx, true);
    } catch {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }
  }

  /**
   * SEC-18 — a contract may only link a live document that the caller may
   * read AND that belongs to the same employee. Anything else is refused;
   * a foreign document is reported as not found.
   */
  private async assertLinkableDocument(
    caller: DocumentCaller, employeeId: string, documentId: string | null | undefined, tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!documentId) return;
    // Phase 1.1-C (REV-032): inside the write transaction the document and
    // its owner are held FOR SHARE until the contract row is written.
    const doc = tx
      ? await this.access.withSharedDocument(caller, documentId, 'link', async (_t, facts) => facts, tx)
      : (await this.access.authorize(caller, documentId, 'link')).doc;
    if (doc.entityType !== 'EMPLOYEE' || doc.entityId !== employeeId) {
      throw new BadRequestException({
        code: 'CONTRACT.DOCUMENT_NOT_LINKABLE',
        message: 'The document does not belong to this employee',
        params: { documentId },
      });
    }
  }

  /** Chronological timeline — oldest contract first so the sequence
   *  reads top-to-bottom as the employment history unfolds. */
  async list(employeeId: string, caller: DocumentCaller) {
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    const rows = await (this.prisma as any).employmentContract.findMany({ // @tenant-reviewed: contracts-pilot-scope
      where: { employeeId, deletedAt: null, ...scope.tenantWhere() },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
      include: this.include,
    });
    // Recompute status on read so an ACTIVE contract that just passed
    // its end date shows as ENDED without a background job.
    const presented = await this.presentContracts(rows, caller);
    return presented.map((r: any) => ({
      ...r,
      status: ContractsService.deriveStatus(new Date(r.startDate), r.endDate ? new Date(r.endDate) : null),
    }));
  }

  async create(employeeId: string, dto: CreateContractDto, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    const start = new Date(dto.startDate);
    const end = dto.endDate ? new Date(dto.endDate) : null;
    // Phase 1.1-C (REV-032): employee gate, link check and insert in ONE
    // transaction; the employee and linked document are held FOR SHARE so a
    // concurrent reassignment cannot interleave between check and write.
    const created = await this.legacyPrisma.$transaction(async (tx) => {
      await this.assertEmployeeAccessTx(employeeId, caller, tx);
      await this.assertLinkableDocument(caller, employeeId, dto.documentId, tx);
      return (tx as any).employmentContract.create({ // @tenant-reviewed: contracts-pilot-scope (employee tenant gate above, same transaction)
      data: {
        employeeId,
        startDate: start,
        endDate: end,
        contractType: dto.contractType?.trim() || 'Full-time',
        status: ContractsService.deriveStatus(start, end),
        documentId: dto.documentId ?? null,
        notes: dto.notes ?? null,
        source: 'MANUAL',
        createdById: actorId ?? null,
        ...scope.tenantData(),
      },
      include: this.include,
    });
    });
    const entry = await this.presentContract(created, caller);
    await this.refreshEmployeeContractDates(employeeId, actorId);
    await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_CREATED', entry.id, {
      employeeId, startDate: dto.startDate, endDate: dto.endDate ?? null,
    });
    return entry;
  }

  // ── Create / update WITH an uploaded contract document ──────────────────────

  /** Resolve the DocumentType id to file a contract document under:
   *  the first configured contract type, else a type matching the
   *  default names. Throws when none is available so the caller can
   *  ask the admin to configure one. */
  private async resolveContractDocumentTypeId(): Promise<string> {
    const configured = await this.getConfiguredDocumentTypeIds();
    if (configured.length > 0) return configured[0];
    const types = await this.legacyPrisma.documentType.findMany({
      where: { deletedAt: null, isActive: true },
      select: { id: true, name: true },
    });
    const match = types.find(t =>
      ContractsService.DEFAULT_TYPE_NAMES.some(n => (t.name ?? '').trim().toLowerCase().includes(n)));
    if (!match) {
      throw new BadRequestException(
        'No contract document type is configured. Set one in Settings → Document Types (contract mapping), or create an "Employment Contract" type.',
      );
    }
    return match.id;
  }

  /** Upload the file as a contract Document (auto-sync suppressed) and
   *  return the created document id. */
  private async uploadContractDocument(
    employeeId: string, file: Express.Multer.File,
    startDate: string, endDate: string | null | undefined, caller: DocumentCaller,
  ): Promise<string> {
    if (!this.documents) {
      throw new BadRequestException('Document upload is not available in this context.');
    }
    const documentTypeId = await this.resolveContractDocumentTypeId();
    const doc = await this.documents.create(
      {
        name: decodeUploadFilename(file.originalname),
        documentTypeId,
        entityType: 'EMPLOYEE' as any,
        entityId: employeeId,
        issueDate: startDate,
        expiryDate: endDate || undefined,
      } as any,
      file,
      caller,
      { skipContractSync: true }, // we link the contract explicitly below
    );
    return (doc as any).id as string;
  }

  /** Add a contract AND attach its uploaded document in one step. */
  async createWithDocument(
    employeeId: string, dto: CreateContractDto, file: Express.Multer.File, caller: DocumentCaller,
  ) {
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    const documentId = await this.uploadContractDocument(employeeId, file, dto.startDate, dto.endDate, caller);
    return this.create(employeeId, { ...dto, documentId }, caller);
  }

  /** Update a contract; when a file is provided, upload it and relink. */
  async updateWithDocument(
    employeeId: string, contractId: string, dto: UpdateContractDto, file: Express.Multer.File, caller: DocumentCaller,
  ) {
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    const existing = await (this.prisma as any).employmentContract.findFirst({ // @tenant-reviewed: contracts-pilot-scope
      where: { id: contractId, employeeId, deletedAt: null, ...scope.tenantWhere() },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Contract not found');
    const startForDoc = dto.startDate ?? (await (this.prisma as any).employmentContract.findUnique({
      where: { id: contractId }, select: { startDate: true },
    }))?.startDate?.toISOString?.() ?? new Date().toISOString();
    const documentId = await this.uploadContractDocument(employeeId, file, startForDoc, dto.endDate, caller);
    return this.update(employeeId, contractId, { ...dto, documentId }, caller);
  }

  /**
   * Phase 3 (TW-006, BD-21) — resolve the document type a termination
   * document is filed under. A contract type is refused: a contract-type
   * document is auto-synced into a contract record, which would turn the
   * termination document into a contract.
   */
  private async resolveTerminationDocumentTypeId(requested?: string): Promise<string> {
    const contractTypes = new Set(await this.getConfiguredDocumentTypeIds());
    const isContractType = async (id: string) => contractTypes.has(id) || (await this.isContractDocumentType(id));
    if (requested) {
      const t = await this.legacyPrisma.documentType.findFirst({
        where: { id: requested, deletedAt: null, isActive: true }, select: { id: true },
      });
      if (!t || (await isContractType(t.id))) {
        throw new BadRequestException({
          code: 'CONTRACT.TERMINATION_TYPE_INVALID',
          message: 'The termination document type must be an active document type that is not a contract type',
          params: { documentTypeId: requested },
        });
      }
      return t.id;
    }
    const types = await this.legacyPrisma.documentType.findMany({
      where: { deletedAt: null, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
    for (const t of types) {
      const name = (t.name ?? '').trim().toLowerCase();
      if (ContractsService.TERMINATION_TYPE_NAMES.some(n => name.includes(n)) && !(await isContractType(t.id))) return t.id;
    }
    throw new BadRequestException({
      code: 'CONTRACT.TERMINATION_TYPE_REQUIRED',
      message: 'Choose the document type for the termination document (no termination document type is configured)',
    });
  }

  /**
   * Phase 4 (TW-006-SCHEMA, REV-058, BD-21) — end a contract and,
   * optionally, file the termination document, atomically.
   *
   * The termination document is an independent Document of the employee
   * (own id, file, PENDING verification, normal approval policy). The
   * contract keeps its original contract document: `documentId` is never
   * touched here. The new structured link `terminationDocumentId` is set
   * in the SAME database transaction that inserts the document row,
   * writes the end date and records the audit rows, so either all of it
   * is committed or none of it is.
   *
   * Order:
   *   1. validation before any write (access, contract, dates, termination
   *      type, upload capability / metadata / owner attach);
   *   2. the new private storage object is written (storage is not
   *      transactional);
   *   3. one transaction: employee FOR SHARE, contract FOR UPDATE, re-check,
   *      refuse a second termination document (409, retry / concurrency
   *      safe), insert the document, set end date + status + link, audit;
   *   4. if step 3 fails, the object from step 2 — created by this request
   *      and referenced by nothing — is removed. Existing objects and
   *      documents are never removed.
   */
  async endContract(
    employeeId: string, contractId: string, dto: EndContractDto,
    file: Express.Multer.File | undefined, caller: DocumentCaller,
  ) {
    const actorId = actorIdOf(caller);
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    const pre = await (this.prisma as any).employmentContract.findFirst({ // @tenant-reviewed: contracts-pilot-scope
      where: { id: contractId, employeeId, deletedAt: null, ...scope.tenantWhere() },
      select: { id: true, startDate: true, terminationDocumentId: true },
    });
    if (!pre) throw new NotFoundException('Contract not found');
    const endDate = new Date(dto.endDate);
    if (endDate.getTime() < new Date(pre.startDate).getTime()) {
      throw new BadRequestException({
        code: 'CONTRACT.END_BEFORE_START',
        message: 'The end date cannot be before the contract start date',
      });
    }

    let upload: { dto: any; file: Express.Multer.File; locator: string } | null = null;
    if (file) {
      if (!this.documents) throw new BadRequestException('Document upload is not available in this context.');
      if (pre.terminationDocumentId) throw ContractsService.alreadyRecorded(pre.terminationDocumentId);
      const documentTypeId = await this.resolveTerminationDocumentTypeId(dto.documentTypeId);
      const docDto: any = {
        name: decodeUploadFilename(file.originalname),
        documentTypeId,
        entityType: 'EMPLOYEE',
        entityId: employeeId,
        issueDate: dto.endDate,
      };
      const docType = await this.documents.prepareAuthenticatedUpload(docDto, caller);
      const locator = await this.documents.storeNewUploadObject(docDto, docType, file);
      upload = { dto: docDto, file, locator };
    }

    let result: { contract: any; terminationDocument: any; contractDocumentId: string | null };
    try {
      result = await this.legacyPrisma.$transaction(async (tx) => {
        await this.assertEmployeeAccessTx(employeeId, caller, tx);
        const locked: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "employment_contracts"
          WHERE "id" = ${contractId} AND "employeeId" = ${employeeId} AND "deletedAt" IS NULL FOR UPDATE`);
        const existing = locked.length ? await (tx as any).employmentContract.findFirst({ // @tenant-reviewed: contracts-pilot-scope (employee tenant gate above, same transaction)
          where: { id: contractId, employeeId, deletedAt: null, ...scope.tenantWhere() },
        }) : null;
        if (!existing) throw new NotFoundException('Contract not found');
        if (endDate.getTime() < new Date(existing.startDate).getTime()) {
          throw new BadRequestException({ code: 'CONTRACT.END_BEFORE_START', message: 'The end date cannot be before the contract start date' });
        }
        // Retry / concurrency: the row is locked, so a second request that
        // waited here sees the link written by the first one and stops.
        if (upload && existing.terminationDocumentId) throw ContractsService.alreadyRecorded(existing.terminationDocumentId);

        let doc: any = null;
        if (upload) {
          doc = await this.documents!.insertUploadedDocumentInTx(tx, upload.dto, upload.file, upload.locator, caller);
        }
        const data: any = {
          endDate,
          status: ContractsService.deriveStatus(new Date(existing.startDate), endDate),
        };
        if (doc) data.terminationDocumentId = doc.id;
        const contract = await (tx as any).employmentContract.update({ // @tenant-reviewed: contracts-pilot-scope (row locked above)
          where: { id: contractId }, data, include: this.include,
        });
        if (doc) {
          await (tx as any).auditLog.create({ data: {
            userId: actorId, action: 'UPLOAD', entity: 'Document', entityId: doc.id,
            changes: { docId: doc.docId, name: upload!.dto.name, entityType: 'EMPLOYEE', entityId: employeeId, terminationOfContractId: contractId } as any,
            ...(doc.tenantId ? { tenantId: doc.tenantId } : {}),
          } });
        }
        await (tx as any).auditLog.create({ data: {
          userId: actorId, action: 'EMPLOYMENT_CONTRACT_ENDED', entity: 'EmploymentContract', entityId: contractId,
          changes: {
            employeeId,
            endDate: dto.endDate,
            previousEndDate: existing.endDate ?? null,
            contractDocumentId: existing.documentId ?? null,
            terminationDocumentId: doc?.id ?? existing.terminationDocumentId ?? null,
          } as any,
          ...(existing.tenantId ? { tenantId: existing.tenantId } : {}),
        } });
        return { contract, terminationDocument: doc, contractDocumentId: existing.documentId ?? null };
      });
    } catch (e) {
      if (upload) await this.documents!.discardUncommittedUploadObject(upload.locator);
      // Phase 7A (NC-07): the database CHECK (termination document <> contract
      // document) is the second line of defence; its rejection rolled the
      // transaction back (contract document kept) and is answered with a
      // controlled 409, never an unexplained 500.
      if (isTerminationDocumentCheckViolation(e)) throw terminationDocumentConflict();
      throw e;
    }

    await this.refreshEmployeeContractDates(employeeId, actorId);
    const contract = await this.presentContract(result.contract, caller);
    const d = result.terminationDocument;
    return {
      contract,
      terminationDocument: d ? { id: d.id, docId: d.docId, name: d.name, status: d.status, documentTypeId: d.documentTypeId } : null,
      terminationLink: d ? 'LINKED' : null,
    };
  }

  private static alreadyRecorded(terminationDocumentId: string) {
    return new ConflictException({
      code: 'CONTRACT.TERMINATION_ALREADY_RECORDED',
      message: 'A termination document is already recorded for this contract',
      params: { terminationDocumentId },
    });
  }

  async update(employeeId: string, contractId: string, dto: UpdateContractDto, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    // Phase 1.1-C (REV-032): gate, link check, read-modify-write in ONE
    // transaction (employee + document FOR SHARE, contract FOR UPDATE).
    const updated = await this.legacyPrisma.$transaction(async (tx) => {
    await this.assertEmployeeAccessTx(employeeId, caller, tx);
    if (dto.documentId) await this.assertLinkableDocument(caller, employeeId, dto.documentId, tx);
    const locked: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "employment_contracts"
      WHERE "id" = ${contractId} AND "employeeId" = ${employeeId} AND "deletedAt" IS NULL FOR UPDATE`);
    const existing = locked.length ? await (tx as any).employmentContract.findFirst({ // @tenant-reviewed: contracts-pilot-scope (employee tenant gate above, same transaction)
      where: { id: contractId, employeeId, deletedAt: null, ...scope.tenantWhere() },
    }) : null;
    if (!existing) throw new NotFoundException('Contract not found');
    // Phase 4 (TW-006-SCHEMA): the contract document and the termination
    // document are distinct records (also enforced by a CHECK constraint).
    if (dto.documentId && existing.terminationDocumentId && dto.documentId === existing.terminationDocumentId) {
      throw new BadRequestException({
        code: 'CONTRACT.DOCUMENT_IS_TERMINATION',
        message: 'The termination document cannot be linked as the contract document',
      });
    }

    const data: any = {};
    if (dto.startDate !== undefined) data.startDate = new Date(dto.startDate);
    if (dto.endDate !== undefined)   data.endDate = dto.endDate ? new Date(dto.endDate) : null;
    if (dto.contractType !== undefined) data.contractType = dto.contractType?.trim() || 'Full-time';
    if (dto.notes !== undefined)     data.notes = dto.notes;
    if (dto.documentId !== undefined) data.documentId = dto.documentId ?? null;

    const nextStart = data.startDate ?? existing.startDate;
    const nextEnd = 'endDate' in data ? data.endDate : existing.endDate;
    data.status = ContractsService.deriveStatus(new Date(nextStart), nextEnd ? new Date(nextEnd) : null);

    return (tx as any).employmentContract.update({ // @tenant-reviewed: contracts-pilot-scope (row locked above)
      where: { id: contractId }, data, include: this.include,
    });
    }).catch((e: unknown) => {
      // Phase 7A (NC-07): a concurrent termination link that slipped past the
      // pre-check above is refused by the CHECK constraint — controlled 409.
      if (isTerminationDocumentCheckViolation(e)) throw terminationDocumentConflict();
      throw e;
    });
    await this.refreshEmployeeContractDates(employeeId, actorId);
    await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_UPDATED', contractId, { employeeId, ...dto });
    return this.presentContract(updated, caller);
  }

  async remove(employeeId: string, contractId: string, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const scope = this.scope();
    await this.assertEmployeeAccess(employeeId, scope, caller);
    // Phase 1.1-C (REV-032): one conditional write (still live, same
    // employee, in scope) instead of check-then-update.
    const res = await (this.prisma as any).employmentContract.updateMany({ // @tenant-reviewed: contracts-pilot-scope
      where: { id: contractId, employeeId, deletedAt: null, ...scope.tenantWhere() },
      data: { deletedAt: new Date(), deletedBy: actorId ?? null },
    });
    if (!res || res.count !== 1) throw new NotFoundException('Contract not found');
    await this.refreshEmployeeContractDates(employeeId, actorId);
    await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_DELETED', contractId, { employeeId });
    return { message: 'Contract deleted' };
  }

  /**
   * Close the employee's current contract with an effective end date —
   * used when a termination / end-of-contract is recorded (from the
   * Work History mirror, or the Contract Timeline "End" action routes
   * through the normal update). Picks the latest contract that is still
   * open-ended or ends on/after the given date, and sets its endDate.
   * No-op when there's no such contract.
   */
  async closeCurrentContract(employeeId: string, endDate: Date, actorId?: string): Promise<{ closed: boolean; contractId?: string }> {
    const contract = await this.legacyPrisma.employmentContract.findFirst({
      where: {
        employeeId, deletedAt: null,
        OR: [{ endDate: null }, { endDate: { gte: endDate } }],
      },
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
      select: { id: true, startDate: true, endDate: true },
    });
    if (!contract) return { closed: false };
    // Don't churn if it's already closed on that exact date.
    if (contract.endDate && ContractsService.calNum(new Date(contract.endDate)) === ContractsService.calNum(endDate)) {
      return { closed: true, contractId: contract.id };
    }
    await this.legacyPrisma.employmentContract.update({
      where: { id: contract.id },
      data: {
        endDate,
        status: ContractsService.deriveStatus(new Date(contract.startDate), endDate),
      },
    });
    await this.refreshEmployeeContractDates(employeeId, actorId);
    await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_CLOSED', contract.id, { employeeId, endDate });
    return { closed: true, contractId: contract.id };
  }

  // ── Documents integration ──────────────────────────────────────────────────

  /**
   * Auto-create/update a contract record from a just-uploaded contract
   * document. Best-effort: never throws into the upload path.
   *
   * Mapping: Document.issueDate → contract start; Document.expiryDate →
   * contract end (nullable). The row is keyed by `documentId` so a
   * re-upload / metadata edit updates the same contract instead of
   * creating duplicates.
   */
  async syncFromDocument(documentId: string, actorId?: string): Promise<void> {
    try {
      const doc = await this.legacyPrisma.document.findUnique({
        where: { id: documentId },
        select: {
          id: true, documentTypeId: true, entityType: true, entityId: true,
          issueDate: true, expiryDate: true, tenantId: true, deletedAt: true,
        },
      });
      if (!doc || doc.deletedAt) return;
      // Contracts are an employee concept only.
      if (doc.entityType !== 'EMPLOYEE') return;
      if (!(await this.isContractDocumentType(doc.documentTypeId))) return;

      const employeeId = doc.entityId;
      const start = doc.issueDate ? new Date(doc.issueDate) : new Date();
      const end = doc.expiryDate ? new Date(doc.expiryDate) : null;
      const status = ContractsService.deriveStatus(start, end);

      const existing = await this.legacyPrisma.employmentContract.findFirst({
        where: { documentId, deletedAt: null },
        select: { id: true },
      });

      if (existing) {
        await this.legacyPrisma.employmentContract.update({
          where: { id: existing.id },
          data: { startDate: start, endDate: end, status },
        });
        await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_SYNCED_FROM_DOCUMENT', existing.id, {
          employeeId, documentId, updated: true,
        });
      } else {
        const created = await this.legacyPrisma.employmentContract.create({
          data: {
            employeeId,
            startDate: start,
            endDate: end,
            contractType: 'Full-time',
            status,
            documentId,
            source: 'DOCUMENT',
            createdById: actorId ?? null,
            ...(doc.tenantId ? { tenantId: doc.tenantId } : {}),
          },
          select: { id: true },
        });
        await this.auditLog(actorId, 'EMPLOYMENT_CONTRACT_SYNCED_FROM_DOCUMENT', created.id, {
          employeeId, documentId, created: true,
        });
      }

      await this.refreshEmployeeContractDates(employeeId, actorId);
    } catch (e) {
      this.logger.warn(`syncFromDocument(${documentId}) failed: ${(e as Error)?.message ?? e}`);
    }
  }

  /** Whether a document type maps to contracts — configured id list
   *  first, else the default name match. */
  async isContractDocumentType(documentTypeId: string | null | undefined): Promise<boolean> {
    if (!documentTypeId) return false;
    const configured = await this.getConfiguredDocumentTypeIds();
    if (configured.length > 0) return configured.includes(documentTypeId);
    const dt = await this.legacyPrisma.documentType.findUnique({
      where: { id: documentTypeId }, select: { name: true },
    });
    const name = (dt?.name ?? '').trim().toLowerCase();
    return ContractsService.DEFAULT_TYPE_NAMES.some(n => name.includes(n));
  }

  /** Keep Employee.contractStartDate/EndDate synced to the most recent
   *  (latest-starting) contract so the existing contract-expiry cron and
   *  RENEWED detection keep working off a single source of truth. */
  private async refreshEmployeeContractDates(employeeId: string, actorId?: string): Promise<void> {
    try {
      const latest = await this.legacyPrisma.employmentContract.findFirst({
        where: { employeeId, deletedAt: null },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        select: { startDate: true, endDate: true },
      });
      await this.legacyPrisma.employee.update({
        where: { id: employeeId },
        data: {
          contractStartDate: latest?.startDate ?? null,
          contractEndDate: latest?.endDate ?? null,
        },
      });
    } catch (e) {
      this.logger.warn(`refreshEmployeeContractDates(${employeeId}) failed: ${(e as Error)?.message ?? e}`);
    }
    // After the dates are synced, re-evaluate the employment status so a
    // back-dated end terminates immediately; a future end does nothing
    // until the day passes (handled by the daily cron).
    await this.evaluateEmployeeStatusFromContracts(employeeId, actorId);
  }

  // ── Automatic status from the contract end date ─────────────────────────────
  //
  // Business rule: the employee stays ACTIVE through the whole of their
  // last contract's end day; only AFTER 00:00 the following day does the
  // status auto-change to TERMINATED. This lets HR enter a termination
  // in advance (e.g. sign on 02.06 with an agreed end of 30.06) without
  // the status flipping early. We never auto-reactivate — a manual
  // TERMINATED set by an admin is respected.

  private static readonly STATUS_TZ = process.env.CONTRACT_STATUS_TZ?.trim() || 'Europe/Bratislava';

  /** Calendar-date key (YYYYMMDD) from a Date's UTC components — contract
   *  dates are stored at UTC midnight representing a calendar day. */
  private static calNum(d: Date): number {
    return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  }

  /** Today's calendar-date key in the configured timezone, so "after
   *  00:00 the following day" matches local expectations. */
  private todayNum(): number {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: ContractsService.STATUS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = (t: string) => Number(parts.find(p => p.type === t)?.value ?? '0');
    return get('year') * 10000 + get('month') * 100 + get('day');
  }

  /**
   * Re-evaluate an employee's status from their latest contract.
   * Auto-terminates once the last contract's end day has fully passed.
   * No-op when the employee has no contracts (status is then manual).
   */
  async evaluateEmployeeStatusFromContracts(employeeId: string, actorId?: string): Promise<'terminated' | 'unchanged'> {
    try {
      const latest = await this.legacyPrisma.employmentContract.findFirst({
        where: { employeeId, deletedAt: null },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        select: { endDate: true },
      });
      if (!latest) return 'unchanged'; // no contract → don't manage status
      const ended = !!latest.endDate && ContractsService.calNum(new Date(latest.endDate)) < this.todayNum();
      if (!ended) return 'unchanged';

      const emp = await this.legacyPrisma.employee.findUnique({
        where: { id: employeeId }, select: { status: true },
      });
      if (!emp || (emp.status as string) === 'TERMINATED') return 'unchanged';

      await this.legacyPrisma.employee.update({
        where: { id: employeeId }, data: { status: 'TERMINATED' as any },
      });
      await this.auditLog(actorId, 'EMPLOYEE_AUTO_TERMINATED_CONTRACT_ENDED', employeeId, {
        endDate: latest.endDate, previousStatus: emp.status,
      });
      return 'terminated';
    } catch (e) {
      this.logger.warn(`evaluateEmployeeStatusFromContracts(${employeeId}) failed: ${(e as Error)?.message ?? e}`);
      return 'unchanged';
    }
  }

  /**
   * Daily sweep: terminate every employee whose last contract's end day
   * has passed. Called by ContractStatusCron. Broad candidate query
   * (contractEndDate already elapsed) then the precise per-employee
   * calendar check inside evaluate.
   */
  async runStatusSweep(): Promise<{ scanned: number; terminated: number }> {
    const candidates = await this.legacyPrisma.employee.findMany({
      where: {
        deletedAt: null,
        status: { not: 'TERMINATED' as any },
        contractEndDate: { not: null, lt: new Date() },
      },
      select: { id: true },
      take: 10000,
    });
    let terminated = 0;
    for (const c of candidates) {
      const r = await this.evaluateEmployeeStatusFromContracts(c.id);
      if (r === 'terminated') terminated += 1;
    }
    return { scanned: candidates.length, terminated };
  }

  // ── Settings — which document types map to contracts ────────────────────────

  async getConfiguredDocumentTypeIds(): Promise<string[]> {
    try {
      const row = await this.legacyPrisma.systemSetting.findUnique({
        where: { key: ContractsService.SETTING_KEY },
        select: { value: true },
      });
      if (!row?.value) return [];
      const parsed = JSON.parse(row.value);
      return Array.isArray(parsed) ? parsed.filter((x: any) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Admin settings view: the configured ids + the full document-type
   *  list to choose from. */
  async getSettings(): Promise<{ documentTypeIds: string[]; available: Array<{ id: string; name: string; category: string }> }> {
    const [documentTypeIds, available] = await Promise.all([
      this.getConfiguredDocumentTypeIds(),
      this.legacyPrisma.documentType.findMany({
        where: { deletedAt: null, isActive: true },
        select: { id: true, name: true, category: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    return { documentTypeIds, available };
  }

  async setDocumentTypeIds(ids: unknown, actorId?: string): Promise<{ documentTypeIds: string[] }> {
    // Phase 7A (E3): a non-array body was a TypeError (500); unknown ids were
    // stored silently. Every id must name an existing document type.
    const list = guardStringArray(ids ?? [], 'documentTypeIds', { maxItems: 200, maxLength: 64 }) ?? [];
    const clean = Array.from(new Set(list.map(x => x.trim()).filter(Boolean)));
    if (clean.length) {
      const found = await this.legacyPrisma.documentType.findMany({ where: { id: { in: clean } }, select: { id: true } });
      if (found.length !== clean.length) {
        throw new BadRequestException({ code: 'VALIDATION.INVALID', message: 'Unknown document type id', params: { field: 'documentTypeIds' } });
      }
    }
    const value = JSON.stringify(clean);
    await this.legacyPrisma.systemSetting.upsert({
      where: { key: ContractsService.SETTING_KEY },
      update: { value, updatedById: actorId ?? null },
      create: {
        key: ContractsService.SETTING_KEY,
        value,
        description: 'Document type ids that auto-create/update employment contracts on upload.',
        category: 'contracts',
        isPublic: false,
        updatedById: actorId ?? null,
      },
    });
    return { documentTypeIds: clean };
  }

  private async auditLog(userId: string | undefined, action: string, entityId: string, changes?: any) {
    try {
      await this.legacyPrisma.auditLog.create({
        data: { userId, action, entity: 'EmploymentContract', entityId, changes: changes as any },
      });
    } catch { /* audit must never crash main flow */ }
  }
}
