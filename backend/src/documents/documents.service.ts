import {
  Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Logger, Optional, Inject, forwardRef, HttpException,
} from '@nestjs/common';
import { guardAttendanceRecordMutation } from '../attendance/payroll-lock.enforcement';
import { expiredWhere, expiringSoonWhere, validWhere } from './document-expiry';
import { resolveRequiredDocuments, subjectKey } from './required-documents.resolver';
import JSZip = require('jszip');
import { PrismaService } from '../prisma/prisma.service';
import { AO_LAB_READER } from '../prisma/prisma.module';
import { StorageService, StoredFileUnavailableError } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIF_EVENTS } from '../notifications/notification-events';
import { DocumentIdService } from './document-id.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { buildSuperUserTenantWhereDirect, assertRequestedTenantExists } from '../saas/prisma/super-user-tenant-filter';
import { CreateDocumentDto } from './dto/create-document.dto';
import { VerifyDocumentDto, VerifyActionEnum } from './dto/verify-document.dto';
import { FilterDocumentsDto } from './dto/filter-documents.dto';
import { RenewDocumentDto } from './dto/renew-document.dto';
import { DocumentCountsQueryDto } from './dto/document-counts-query.dto';
import { EntityDocumentsQueryDto } from './dto/entity-documents-query.dto';
import { PaginatedResponse } from '../common/dto/pagination-response.dto';
import { assertDocumentMetadata } from './document-metadata-rules';
import { ContractsService } from '../contracts/contracts.service';
import { publicApplicationMaxUploads } from '../applicants/public-application-capability';
import { decodeUploadFilename } from '../common/storage/multer.config';
import { contentMatchesDeclared, photoMimeOf } from '../common/storage/content-sniff';
import {
  DocumentAccessPolicy, DocumentCaller, DocumentPrincipal, OWNER_ENTITY_TYPES, actorIdOf, documentPrincipal } from './document-access.policy';
import { DOCUMENT_EDITABLE_FIELDS, UpdateDocumentMetadataDto } from './dto/update-document-metadata.dto';
import {
  normalizeSearchTerm, personSearchWhere, textSearchWhere,
  EMPLOYEE_NAME_FIELDS, APPLICANT_NAME_FIELDS, USER_NAME_FIELDS,
} from '../common/search/name-search';
import { Prisma } from '@prisma/client';
import { documentDownloadName } from './document-download-name';
/**
 * Phase 2 (BD-15): upper bound for the owners one search term may resolve
 * to (per owner kind). A broader term (e.g. one letter in a large tenant) is
 * refused with a localized "refine your search" error instead of building an
 * unbounded id list.
 */
export const OWNER_SEARCH_LIMIT = 5000;
/** Phase 2 (BD-17): upper bound of the candidate-id list used by the Applicant / Candidate filter. */
const TIER_FILTER_LIMIT = 20000;
/** Document fields matched by the main search box (pre-Phase-2 behaviour, kept). */
const DOCUMENT_TEXT_FIELDS = ['name', 'documentNumber', 'docId', 'issuer'] as const;
/** Compliance view → stored statuses (the former client-side page filter, now server-side). */
export const DOCUMENT_COMPLIANCE_STATUSES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  COMPLIANT: ['VERIFIED'],
  AT_RISK: ['EXPIRING_SOON'],
  PENDING: ['PENDING'],
  NON_COMPLIANT: ['REJECTED', 'EXPIRED'],
});

/** Phase 1.2 (REV-034): an application still in its public-submission lifecycle. */
const PUBLIC_UPLOAD_LIFECYCLE = { deletedAt: null, tier: 'LEAD' as any, status: 'NEW' as any };
const publicPhotoAlreadySet = () => new ConflictException({
  code: 'DOCUMENT.PUBLIC_PHOTO_ALREADY_SET',
  message: 'The application photo has already been uploaded',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Roles that receive document notifications
const DOC_NOTIFY_ROLES = ['System Admin', 'HR Manager', 'Compliance Officer'];

/**
 * Phase 2.20 — Documents reads-first pilot.
 *
 * READ paths route through `pilot.client()` and spread
 * `scope.tenantWhere()` when the pilot scope is active. Production
 * default (flag off) is byte-identical to pre-2.20.
 *
 * WRITE / mutation paths (create / update / verify / renew /
 * remove / upsertDocTypePermission / checkAndAutoCompleteStage)
 * and storage-fetch paths (`createBulkDownloadArchive`) explicitly
 * use `legacyPrisma` and remain annotated
 * `phase220-excluded-mutation` / `phase220-excluded-download`
 * until follow-up pilots audit them.
 *
 * `DocumentType` and `DocumentTypePermission` are tenant-less
 * catalogs in the current schema; their reads/writes are
 * `phase220-global`. Per-tenant catalog overrides are a Phase 3
 * product question.
 *
 * Audit-log writes use `legacyPrisma` always (`phase220-audit-log`).
 *
 * The pilot scope is active iff:
 *   - `TENANT_PRISMA_PILOT_ENABLED=true`
 *   - `TENANT_PRISMA_PILOT_MODULES` empty or includes `documents`
 *   - env classifies as SAFE_CLONE / SAFE_STAGING
 *   - a tenant is in the active ALS frame
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly legacyPrisma: PrismaService,
    private readonly documentIdService: DocumentIdService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly pilot: PilotPrismaAccessor,
    private readonly tenantAuditLog: TenantAuditLogService,
    // Optional for standalone harnesses. Resolve the two-way contracts dependency lazily.
    @Optional() @Inject(forwardRef(() => ContractsService)) private readonly contracts?: ContractsService,
    @Optional() @Inject(AO_LAB_READER) readPool?: PrismaService,
  ) {
    // Phase 1.1-B — the central document access policy. Built from the
    // legacy (non-pilot) client so its decisions never depend on the pilot.
    this.access = new DocumentAccessPolicy(legacyPrisma, readPool === legacyPrisma);
  }

  private readonly access: DocumentAccessPolicy;

  /** Pilot-aware Prisma surface used by READ paths only. Mutation
   *  paths use `legacyPrisma` directly. */
  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  private scope(): PilotScope {
    return getPilotScope(this.pilot, 'documents');
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Phase 1.1-B (SEC-02 iii) — read a stored document's bytes through the
   * single safe reader (StorageService.readStoredFile): storage-root and
   * symlink containment for local files, approved storage endpoints only
   * for remote objects (read by key through the S3 client, no URL fetch,
   * no redirects), size limit and timeout. Historical `/uploads/...` rows
   * keep working. Any refusal surfaces as a generic 404; the stored
   * reference is never echoed to the client.
   */
  private async readFile(doc: { id: string; fileUrl: string | null }): Promise<Buffer> {
    try {
      return await this.storage.readStoredFile(doc.fileUrl);
    } catch (err) {
      if (err instanceof StoredFileUnavailableError) {
        this.logger.warn(`document ${doc.id}: stored file refused (${err.reason})`);
        throw new NotFoundException({ code: 'DOCUMENT.FILE_UNAVAILABLE', message: 'Document file is not available', params: { id: doc.id } });
      }
      throw err;
    }
  }

  private sanitize(raw: string): string {
    return raw
      .replace(/[^a-zA-Z0-9\-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
  }

  /** Request principal of a user principal, or a clear error for internal callers on paths that need a person. */
  private requireUser(caller: DocumentCaller): DocumentPrincipal {
    if (caller.kind !== 'user') throw new BadRequestException({ code: 'DOCUMENT.USER_REQUIRED', message: 'This operation requires a signed-in user' });
    return caller;
  }

  /** The raw request user for the existing list-override helpers (undefined for internal callers). */
  private rawUser(caller: DocumentCaller): any {
    return caller.kind === 'user' ? caller.raw : undefined;
  }

  /**
   * Phase 1.1-B — all list-shaped reads (findAll / getKpis) share this:
   * the explicit `?tenantId=` override is a PlatformAdmin-only narrowing
   * (Phase 1.2, BD-01/BD-05 approved: the role name no longer counts; a
   * non-platform caller selecting another tenant gets 403), otherwise the
   * central policy's owner-authoritative list scope applies.
   */
  /**
   * Phase 1.3 (REV-038, BD-05): an aggregate read ("All Tenants" for a
   * non-platform principal) is the union of the per-tenant list scopes, each
   * evaluated with the role the principal holds IN that tenant (general vs
   * attendance-only document read differs per role). Without an aggregate
   * scope this is the selected tenant's scope, unchanged.
   */
  private async aggregateListScope(caller: DocumentCaller, raw: any): Promise<any> {
    const tenants = caller.kind === 'user' && !caller.platform && Array.isArray(raw?.readTenants) ? raw.readTenants : null;
    if (!tenants) return this.access.listScope(caller);
    if (tenants.length === 0) return { id: { in: [] } };
    const parts = await Promise.all(tenants.map((t: any) => this.access.listScope(documentPrincipal({
      ...raw, tenantId: t.tenantId, roleId: t.roleId, role: t.roleName, roleSource: t.source, readTenants: undefined,
    }))));
    return parts.length === 1 ? parts[0] : { OR: parts };
  }

  private async listWhere(filter: FilterDocumentsDto, caller: DocumentCaller, base: any): Promise<any> {
    // REV-028 closed by BD-01: only PlatformAdmin authority overrides; the
    // former DOCUMENT_LIST_OVERRIDE_AUTHORITY switch is removed.
    const raw = this.rawUser(caller);
    await assertRequestedTenantExists(raw, filter.tenantId, this.legacyPrisma.tenant);
    // Document has no `agency` relation — use the direct-only variant.
    const superTenantPredicate = buildSuperUserTenantWhereDirect(raw, filter.tenantId);
    const where: any = { ...base, ...this.scope().tenantWhere() };
    // Phase 2 (BD-15, BD-16): search, owner, verifier and owner-lifecycle
    // predicates are AND-ed — they narrow the authorized scope below and
    // never replace it. Applied before pagination, for list, total and KPIs.
    const searchParts = await this.searchPredicates(filter, caller, raw, (superTenantPredicate as any)?.tenantId ?? null);
    if (searchParts.length) where.AND = [...(where.AND ?? []), ...searchParts];
    if (!superTenantPredicate) {
      where.AND = [...(where.AND ?? []), await this.aggregateListScope(caller, raw)];
      return where;
    }
    // Inherit tenancy from the owning entity for legacy docs whose own
    // tenantId is null or was stamped to the uploader's wrong-tenant
    // session. Pull entity IDs in the requested tenant once and OR them
    // alongside the direct tenantId match.
    const targetTenantId = (superTenantPredicate as any).tenantId as string;
    const [emps, apps, agencies] = await Promise.all([
      this.prisma.employee.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
      this.prisma.applicant.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
      this.prisma.agency.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
    ]);
    const entityOr: any[] = [];
    if (emps.length)     entityOr.push({ entityType: 'EMPLOYEE',  entityId: { in: emps.map(e => e.id) } });
    if (apps.length)     entityOr.push({ entityType: 'APPLICANT', entityId: { in: apps.map(a => a.id) } });
    if (agencies.length) entityOr.push({ entityType: 'AGENCY',    entityId: { in: agencies.map(a => a.id) } });
    where.AND = [...(where.AND ?? []), { OR: [superTenantPredicate, ...entityOr] }];
    return where;
  }

  /**
   * Phase 2 (BD-15) — the tenants an owner-name lookup is bounded to: the
   * platform-selected tenant, the caller's authorized aggregate set, or its
   * session tenant. `null` = no bound (platform principal without a tenant,
   * or a legacy unscoped session). The bound only limits the size of the id
   * list; authorization comes from the document scope that is AND-ed after.
   */
  private ownerTenantBound(caller: DocumentCaller, raw: any, platformTenant: string | null): string[] | null {
    if (caller.kind !== 'user') return null;
    if (platformTenant) return [platformTenant];
    if (!caller.platform && Array.isArray(raw?.readTenants)) return raw.readTenants.map((t: any) => t.tenantId);
    return caller.selectedTenantId ? [caller.selectedTenantId] : null;
  }

  /**
   * Phase 2 (BD-15, BD-16) — document ids-by-owner predicate for a person
   * search: EMPLOYEE and APPLICANT (applicants and candidates) owners that
   * are not soft-deleted and whose name contains every word of the term
   * (optionally also their person number). Returns a Document `where`.
   */
  private async ownerMatch(term: string, withNumbers: boolean, bound: string[] | null): Promise<Record<string, any>> {
    const tenantBound = bound ? { OR: [{ tenantId: { in: bound } }, { tenantId: null, agency: { tenantId: { in: bound } } }] } : null;
    const empSearch = personSearchWhere(term, { nameFields: EMPLOYEE_NAME_FIELDS, identifierFields: withNumbers ? ['employeeNumber'] : [] });
    const appSearch = personSearchWhere(term, { nameFields: APPLICANT_NAME_FIELDS, identifierFields: withNumbers ? ['candidateNumber', 'leadNumber'] : [] });
    const [emps, apps] = await Promise.all([
      this.legacyPrisma.employee.findMany({ // @tenant-reviewed: phase2-search-owner-ids (ids only; the document scope is AND-ed)
        where: { deletedAt: null, AND: [empSearch, ...(tenantBound ? [tenantBound] : [])] } as any,
        select: { id: true }, take: OWNER_SEARCH_LIMIT + 1,
      }),
      this.legacyPrisma.applicant.findMany({ // @tenant-reviewed: phase2-search-owner-ids (ids only; the document scope is AND-ed)
        where: { deletedAt: null, AND: [appSearch, ...(tenantBound ? [tenantBound] : [])] } as any,
        select: { id: true }, take: OWNER_SEARCH_LIMIT + 1,
      }),
    ]);
    if (emps.length > OWNER_SEARCH_LIMIT || apps.length > OWNER_SEARCH_LIMIT) {
      throw new BadRequestException({ code: 'DOCUMENT.SEARCH_TOO_BROAD', message: 'The search matches too many people; please refine it', params: { limit: OWNER_SEARCH_LIMIT } });
    }
    const or: any[] = [];
    if (emps.length) or.push({ entityType: 'EMPLOYEE', entityId: { in: emps.map((e) => e.id) } });
    if (apps.length) or.push({ entityType: 'APPLICANT', entityId: { in: apps.map((a) => a.id) } });
    return or.length ? { OR: or } : { id: { in: [] } };
  }

  /**
   * Phase 2 (BD-15) — ids of live documents whose EMPLOYEE / APPLICANT owner
   * is soft-deleted. Such documents are excluded from Documents & Compliance
   * (list, totals, KPIs). Read-only; the documents themselves are unchanged.
   */
  private async deletedOwnerDocumentIds(): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.legacyPrisma.$queryRaw(Prisma.sql`
      SELECT d."id" FROM "documents" d
        LEFT JOIN "employees"  e ON d."entityType" = 'EMPLOYEE'  AND e."id" = d."entityId"
        LEFT JOIN "applicants" a ON d."entityType" = 'APPLICANT' AND a."id" = d."entityId"
      WHERE d."deletedAt" IS NULL AND (e."deletedAt" IS NOT NULL OR a."deletedAt" IS NOT NULL)`);
    return rows.map((r) => r.id);
  }

  /** Phase 2 (BD-15, BD-16): AND-parts for search, owner search, verifier search and owner lifecycle. */
  private async searchPredicates(filter: FilterDocumentsDto, caller: DocumentCaller, raw: any, platformTenant: string | null): Promise<any[]> {
    const parts: any[] = [];
    const bound = this.ownerTenantBound(caller, raw, platformTenant);
    const search = normalizeSearchTerm(filter.search);
    if (search) {
      // Main search: the document's own fields OR its owner's name.
      parts.push({ OR: [textSearchWhere(search, DOCUMENT_TEXT_FIELDS)!, await this.ownerMatch(search, false, bound)] });
    }
    const ownerSearch = normalizeSearchTerm((filter as any).ownerSearch);
    if (ownerSearch) parts.push(await this.ownerMatch(ownerSearch, true, bound));
    const verifierSearch = normalizeSearchTerm((filter as any).verifierSearch);
    if (verifierSearch) {
      const users = await this.legacyPrisma.user.findMany({ // @tenant-reviewed: phase2-search-verifier-ids (ids only; the document scope is AND-ed)
        where: personSearchWhere(verifierSearch, { nameFields: USER_NAME_FIELDS }) as any,
        select: { id: true }, take: OWNER_SEARCH_LIMIT + 1,
      });
      if (users.length > OWNER_SEARCH_LIMIT) {
        throw new BadRequestException({ code: 'DOCUMENT.SEARCH_TOO_BROAD', message: 'The search matches too many people; please refine it', params: { limit: OWNER_SEARCH_LIMIT } });
      }
      parts.push({ verifiedById: { in: users.map((u) => u.id) } });
    }
    // Phase 2 (BD-17): Applicant (= not a candidate) / Candidate owner filter,
    // read live from Applicant.tier within the caller's tenant bound.
    if (filter.entityType === 'APPLICANT' || filter.entityType === 'CANDIDATE') {
      const tenantBound = bound ? { OR: [{ tenantId: { in: bound } }, { tenantId: null, agency: { tenantId: { in: bound } } }] } : {};
      const candidates = await this.legacyPrisma.applicant.findMany({ // @tenant-reviewed: phase2-tier-filter-ids (ids only; the document scope is AND-ed)
        where: { tier: 'CANDIDATE' as any, ...tenantBound } as any,
        select: { id: true }, take: TIER_FILTER_LIMIT + 1,
      });
      if (candidates.length > TIER_FILTER_LIMIT) {
        throw new BadRequestException({ code: 'DOCUMENT.FILTER_TOO_BROAD', message: 'Too many candidates to filter by; narrow the tenant selection', params: { limit: TIER_FILTER_LIMIT } });
      }
      const candidateIds = candidates.map((a) => a.id);
      parts.push({ entityType: 'APPLICANT' });
      parts.push(filter.entityType === 'CANDIDATE' ? { entityId: { in: candidateIds } } : { entityId: { notIn: candidateIds } });
    }
    const deletedOwnerDocs = await this.deletedOwnerDocumentIds();
    if (deletedOwnerDocs.length) parts.push({ id: { notIn: deletedOwnerDocs } });
    return parts;
  }

  private async resolveEntityName(entityType: string, entityId: string): Promise<string> {
    try {
      switch (entityType) {
        case 'EMPLOYEE': {
          const e = await this.legacyPrisma.employee.findUnique({ where: { id: entityId }, select: { firstName: true, lastName: true } }); // @tenant-reviewed: phase220-excluded-helper
          return e ? `${e.firstName} ${e.lastName}` : '';
        }
        case 'APPLICANT': {
          const a = await this.legacyPrisma.applicant.findUnique({ where: { id: entityId }, select: { firstName: true, lastName: true } }); // @tenant-reviewed: phase220-excluded-helper
          return a ? `${a.firstName} ${a.lastName}` : '';
        }
        case 'AGENCY': {
          const ag = await this.legacyPrisma.agency.findUnique({ where: { id: entityId }, select: { name: true } }); // @tenant-reviewed: phase220-excluded-helper
          return ag ? ag.name : '';
        }
        case 'USER': {
          const u = await this.legacyPrisma.user.findUnique({ where: { id: entityId }, select: { firstName: true, lastName: true } }); // @tenant-reviewed: phase220-excluded-helper
          return u ? `${u.firstName} ${u.lastName}` : '';
        }
        default: return '';
      }
    } catch { return ''; }
  }

  private get docInclude() {
    return {
      documentType: { select: { id: true, name: true, code: true, category: true, trackExpiry: true, renewalPeriodDays: true } },
      uploadedBy:  { select: { id: true, firstName: true, lastName: true } },
      verifiedBy:  { select: { id: true, firstName: true, lastName: true } },
      renewedFrom: { select: { id: true, docId: true, name: true, status: true } },
    };
  }

  // ── Build WHERE clause from FilterDocumentsDto ─────────────────────────────

  private buildWhere(filter: FilterDocumentsDto): any {
    const where: any = { deletedAt: null };

    // Archive view. Default hides archived ("No longer valid") documents
    // so the active list stays clean; 'archived' shows only them (history
    // view); 'all' shows both.
    if (filter.archived === 'archived') where.archivedAt = { not: null };
    else if (filter.archived === 'all') { /* no archive predicate */ }
    else where.archivedAt = null;

    // Phase 2 (BD-15): the text / owner search is built in listWhere
    // (searchPredicates) and AND-ed; it never occupies the top-level OR.
    // Phase 2 (BD-22): computed expiry states use the shared Bratislava rule
    // (document-expiry.ts) — the same predicate as the KPIs and the
    // dashboard counters. AND-ed so no other OR is dissolved.
    if (filter.status === 'EXPIRING_SOON') {
      where.AND = [...(where.AND ?? []), expiringSoonWhere(new Date())];
    } else if (filter.status === 'EXPIRED') {
      where.AND = [...(where.AND ?? []), expiredWhere(new Date())];
    } else if (filter.status) {
      where.status = filter.status;
    }
    if (filter.documentTypeId) where.documentTypeId = filter.documentTypeId;
    // Phase 2 (BD-17): APPLICANT / CANDIDATE need the owner's tier and are
    // resolved in searchPredicates (async, tenant-bounded).
    if (filter.entityType && filter.entityType !== 'APPLICANT' && filter.entityType !== 'CANDIDATE') where.entityType = filter.entityType;
    if (filter.entityId)       where.entityId       = filter.entityId;
    if (filter.uploadedById)   where.uploadedById   = filter.uploadedById;
    if (filter.verifiedById)   where.verifiedById   = filter.verifiedById;

    if (filter.docId)
      where.docId = { contains: filter.docId, mode: 'insensitive' };
    if (filter.documentNumber)
      where.documentNumber = { contains: filter.documentNumber, mode: 'insensitive' };

    // Date range filters
    if (filter.issueDateFrom || filter.issueDateTo) {
      where.issueDate = {};
      if (filter.issueDateFrom) where.issueDate.gte = new Date(filter.issueDateFrom);
      // A date-only upper bound includes that whole day (the former
      // client-side filter compared against 23:59:59 of that day).
      if (filter.issueDateTo)   where.issueDate.lte = /^\d{4}-\d{2}-\d{2}$/.test(filter.issueDateTo) ? new Date(`${filter.issueDateTo}T23:59:59.999Z`) : new Date(filter.issueDateTo);
    }
    if (filter.expiryDateFrom || filter.expiryDateTo) {
      // Phase 2: AND-ed so it combines with the EXPIRING_SOON window instead
      // of replacing it.
      const range: any = {};
      if (filter.expiryDateFrom) range.gte = new Date(filter.expiryDateFrom);
      if (filter.expiryDateTo)   range.lte = new Date(filter.expiryDateTo);
      where.AND = [...(where.AND ?? []), { expiryDate: range }];
    }
    const compliance = (filter as any).compliance as string | undefined;
    if (compliance && DOCUMENT_COMPLIANCE_STATUSES[compliance]) {
      where.AND = [...(where.AND ?? []), { status: { in: DOCUMENT_COMPLIANCE_STATUSES[compliance] as any } }];
    }

    return where;
  }

  // ── CRUD ───────────────────────────────────────────────────────────────────

  async findAll(filter: FilterDocumentsDto, caller: DocumentCaller) {
    const { page = 1, limit = 20, sortBy = 'createdAt', sortOrder = 'desc' } = filter;
    const skip  = (Number(page) - 1) * Number(limit);
    const t = this.scope().tenantWhere();
    const where = await this.listWhere(filter, caller, this.buildWhere(filter));

    // Validate sort field to prevent injection
    const allowedSorts = [
      'createdAt', 'updatedAt', 'name', 'status', 'issueDate',
      'expiryDate', 'documentNumber', 'docId', 'verifiedAt',
    ];
    const orderField = allowedSorts.includes(sortBy) ? sortBy : 'createdAt';

    const [items, total] = await Promise.all([
      this.prisma.document.findMany({
        where, skip, take: Number(limit),
        orderBy: [{ [orderField]: sortOrder }, { id: sortOrder }],
        include: this.docInclude,
      }),
      this.prisma.document.count({ where }),
    ]);

    // Batch-resolve owner names to avoid N+1 queries
    const empIds = [...new Set(items.filter(d => d.entityType === 'EMPLOYEE').map(d => d.entityId))];
    const appIds = [...new Set(items.filter(d => d.entityType === 'APPLICANT').map(d => d.entityId))];
    const [emps, apps] = await Promise.all([
      empIds.length ? this.prisma.employee.findMany({ where: { id: { in: empIds }, ...t }, select: { id: true, firstName: true, lastName: true, employeeNumber: true } }) : [], // @tenant-reviewed: phase220-pilot-scope
      appIds.length ? this.prisma.applicant.findMany({ where: { id: { in: appIds }, ...t }, select: { id: true, firstName: true, lastName: true, candidateNumber: true, leadNumber: true, tier: true } }) : [], // @tenant-reviewed: phase220-pilot-scope
    ]);
    const empMap = Object.fromEntries(emps.map(e => [e.id, e]));
    const appMap = Object.fromEntries(apps.map(a => [a.id, a]));

    const enriched = items.map(doc => {
      if (doc.entityType === 'EMPLOYEE') {
        const e = empMap[doc.entityId];
        return { ...doc, ownerName: e ? `${e.firstName} ${e.lastName}` : null, ownerSystemId: e?.employeeNumber ?? null, ownerTier: null };
      }
      if (doc.entityType === 'APPLICANT') {
        const a = appMap[doc.entityId];
        // Phase 2 (BD-17): the owner's tier lets the UI label Applicant vs Candidate.
        return { ...doc, ownerName: a ? `${a.firstName} ${a.lastName}` : null, ownerSystemId: a?.candidateNumber ?? a?.leadNumber ?? null, ownerTier: (a as any)?.tier ?? null };
      }
      return { ...doc, ownerName: null, ownerSystemId: null, ownerTier: null };
    });

    return PaginatedResponse.create(enriched, total, page, limit);
  }

  /**
   * KPI counters for the list page tiles. Same WHERE construction as
   * findAll (listWhere) but ignores the `status` filter so the four tiles
   * always sum to the visible list when no other status filter is active.
   *
   * `expiringSoon` and `expired` are computed from `expiryDate`
   * (matching the dashboard widget definition), not from the stored
   * status column — which is usually VERIFIED/PENDING even when the
   * doc is past expiry.
   */
  async getKpis(filter: FilterDocumentsDto, caller: DocumentCaller) {
    // Strip status from the filter so each tile can apply its own.
    const baseFilter = { ...filter, status: undefined, compliance: undefined } as FilterDocumentsDto;
    const where = await this.listWhere(filter, caller, this.buildWhere(baseFilter));

    // Phase 2 (BD-22): one clock reading and the shared Bratislava predicates.
    const now = new Date();
    const and = (extra: any) => ({ ...where, AND: [...(where.AND ?? []), extra] });

    const [valid, expiringSoon, expired, pending, total] = await Promise.all([
      // VERIFIED, no expiry or an expiry date after the soon-window
      this.prisma.document.count({ where: and(validWhere(now)) }),
      // expiry date today … today + 60 (Bratislava)
      this.prisma.document.count({ where: and(expiringSoonWhere(now)) }),
      // expiry date before today (Bratislava) OR stored EXPIRED
      this.prisma.document.count({ where: and(expiredWhere(now)) }),
      this.prisma.document.count({ where: and({ status: 'PENDING' as any }) }),
      this.prisma.document.count({ where }),
    ]);

    return { valid, expiringSoon, expired, pending, total };
  }

  /**
   * Phase 2 (TW-007, BD-22) — the expiry figures shown on the dashboard,
   * computed with exactly the list / KPI predicate (same scope, lifecycle,
   * deleted-owner exclusion and Bratislava expiry rule). The dashboard card
   * therefore always equals the Documents & Compliance list it opens.
   * `expiredDocuments` are the first `take` rows of that same expired list.
   */
  async expiryOverview(filter: FilterDocumentsDto, caller: DocumentCaller, take = 5) {
    const k = await this.getKpis(filter, caller);
    const expiredFilter = { ...filter, status: 'EXPIRED', compliance: undefined } as FilterDocumentsDto;
    const where = await this.listWhere(expiredFilter, caller, this.buildWhere(expiredFilter));
    const expiredDocuments = await this.prisma.document.findMany({ // @tenant-reviewed: phase2-expiry-overview (listWhere scope)
      where,
      orderBy: [{ expiryDate: 'desc' }, { id: 'asc' }],
      take,
      include: { documentType: { select: { name: true, code: true } } },
    });
    return { ...k, expiredDocuments };
  }

  /**
   * Phase 3 (TW-007, approved dashboard decision 1.1) — the dashboard's
   * document counters, from a dedicated document endpoint instead of the
   * mixed dashboard. Every figure is the Documents & Compliance list's own
   * (listWhere: the same authorized tenant scope, per-tenant role evaluation
   * for an aggregate read, lifecycle exclusions and the shared Bratislava
   * expiry rule), so a card always equals the list it opens.
   *
   * `scope` names the population the figures were computed for:
   *   ACTIVE          the session tenant;
   *   SELECTED        one explicitly selected tenant (a member's other
   *                   tenant, or a platform principal's selection);
   *   ALL_AUTHORIZED  every tenant in which the caller may read documents
   *                   (BD-05, evaluated per tenant by RolesGuard);
   *   PLATFORM_ALL    a platform principal without a selection (every tenant).
   */
  async dashboardCounters(filter: FilterDocumentsDto, caller: DocumentCaller, opts: { scopeAll: boolean }) {
    const raw = this.rawUser(caller);
    const user = this.requireUser(caller);
    const ov = await this.expiryOverview(filter, caller, 5);
    let mode: 'ACTIVE' | 'SELECTED' | 'ALL_AUTHORIZED' | 'PLATFORM_ALL';
    let tenantIds: string[] = [];
    if (user.platform) {
      const sel = (filter.tenantId ?? '').trim();
      if (sel) { mode = 'SELECTED'; tenantIds = [sel]; } else { mode = 'PLATFORM_ALL'; }
    } else if (Array.isArray(raw?.readTenants)) {
      tenantIds = raw.readTenants.map((t: any) => t.tenantId);
      mode = opts.scopeAll ? 'ALL_AUTHORIZED' : 'SELECTED';
    } else {
      mode = 'ACTIVE';
      tenantIds = user.selectedTenantId ? [user.selectedTenantId] : [];
    }
    const tenants = tenantIds.length
      ? await this.legacyPrisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) // @tenant-reviewed: phase3-dashboard-scope (names of the caller's own authorized tenants)
      : [];
    // Owner display names of the (already authorized) expired rows.
    const docs = ov.expiredDocuments as any[];
    const eIds = docs.filter((d) => d.entityType === 'EMPLOYEE').map((d) => d.entityId);
    const aIds = docs.filter((d) => d.entityType === 'APPLICANT').map((d) => d.entityId);
    const [emps, apps] = await Promise.all([
      eIds.length ? this.legacyPrisma.employee.findMany({ where: { id: { in: eIds } }, select: { id: true, firstName: true, lastName: true } }) : [], // @tenant-reviewed: phase3-dashboard-owner-names (ids of authorized documents)
      aIds.length ? this.legacyPrisma.applicant.findMany({ where: { id: { in: aIds } }, select: { id: true, firstName: true, lastName: true } }) : [], // @tenant-reviewed: phase3-dashboard-owner-names (ids of authorized documents)
    ]);
    const names = new Map<string, string>([...emps, ...apps].map((o: any) => [o.id, `${o.firstName} ${o.lastName}`]));
    return {
      counters: { valid: ov.valid, expiringSoon: ov.expiringSoon, expired: ov.expired, pending: ov.pending, total: ov.total },
      expiredDocuments: docs.map((d) => ({
        id: d.id, docId: d.docId ?? null, name: d.name, expiryDate: d.expiryDate, status: d.status,
        entityType: d.entityType, entityId: d.entityId, ownerName: names.get(d.entityId) ?? null,
        documentType: d.documentType ?? null, tenantId: d.tenantId ?? null,
      })),
      scope: { mode, tenants },
    };
  }

  async findOne(id: string, caller: DocumentCaller) {
    // Phase 1.1-B — the central policy decides (owner-authoritative tenant,
    // attendance-only restriction, lifecycle) before any row is returned.
    await this.access.authorize(caller, id, 'read');
    const t = this.scope().tenantWhere();
    const doc = await this.prisma.document.findFirst({
      where: { id, deletedAt: null, ...t },
      include: {
        ...this.docInclude,
        renewals: { select: { id: true, docId: true, name: true, status: true, createdAt: true } },
      },
    });
    if (!doc) throw DocumentAccessPolicy.notFound(id);

    // Resolve the owning entity (employee/applicant) so the View page can
    // show owner name + system id.
    return { ...doc, ...(await this.ownerFields(doc)) };
  }

  /**
   * Owner display fields of a document (name + system id), as the detail
   * view shows them. Phase 2 (TW-009): also used by the verify / reject /
   * revert responses so the list row keeps its owner after an action.
   */
  private async ownerFields(doc: { entityType: any; entityId: string }): Promise<{ ownerName: string | null; ownerSystemId: string | null; ownerTier: string | null }> {
    const t = this.scope().tenantWhere();
    if (doc.entityType === 'EMPLOYEE') {
      const e = await this.prisma.employee.findFirst({ where: { id: doc.entityId, ...t }, select: { firstName: true, lastName: true, employeeNumber: true } }); // @tenant-reviewed: phase220-pilot-scope
      if (e) return { ownerName: `${e.firstName} ${e.lastName}`, ownerSystemId: e.employeeNumber ?? null, ownerTier: null };
    } else if (doc.entityType === 'APPLICANT') {
      const a = await this.prisma.applicant.findFirst({ where: { id: doc.entityId, ...t }, select: { firstName: true, lastName: true, candidateNumber: true, leadNumber: true, tier: true } }); // @tenant-reviewed: phase220-pilot-scope
      if (a) return { ownerName: `${a.firstName} ${a.lastName}`, ownerSystemId: a.candidateNumber ?? a.leadNumber ?? null, ownerTier: (a as any).tier ?? null };
    }
    return { ownerName: null, ownerSystemId: null, ownerTier: null };
  }

  /** Reads a single document's bytes for the same-origin file proxy (preview / download). */
  async readDocumentBytes(id: string, caller: DocumentCaller): Promise<{ buffer: Buffer; mimeType: string; name: string }> {
    // Phase 1.1-C (REV-032): the decision and the stored locator come from
    // ONE consistent snapshot (AO reader) or shared row locks, so a
    // concurrent ownership / tenant change or file replacement cannot slip
    // between them. Reading the object afterwards cannot be transactional
    // with PostgreSQL: a revocation that commits after this point does not
    // stop this one in-flight read; every later request is re-authorised.
    const t = this.scope().tenantWhere();
    const doc = await this.access.withSharedDocument(caller, id, 'download', (tx) =>
      tx.document.findFirst({
        where: { id, deletedAt: null, ...t },
        select: { id: true, fileUrl: true, mimeType: true },
      }));
    if (!doc) throw DocumentAccessPolicy.notFound(id);
    if (!doc.fileUrl) throw new NotFoundException({ code: 'DOCUMENT.FILE_MISSING', message: 'Document has no file', params: { id } });
    const buffer = await this.readFile(doc);
    return { buffer, mimeType: doc.mimeType ?? 'application/octet-stream', name: documentDownloadName(doc, buffer) };
  }

  /** Same active view as findByEntity, including employees' attendance proofs.
   * Only echo requested IDs. Missing and inaccessible owners both count as zero. */
  async entityCounts({ entityType, ids }: DocumentCountsQueryDto, caller: DocumentCaller) {
    const scope = await this.access.listScope(caller);
    const totals = new Map(ids.map(id => [id, 0]));
    const attendance = new Map<string, string>();
    const owners: Prisma.DocumentWhereInput[] = [{ entityType, entityId: { in: ids } }];
    if (entityType === 'EMPLOYEE') {
      // Match the parent lookup in findByEntity even for missing/legacy owners.
      const employee = caller.kind === 'user' && !caller.platform
        ? { id: { in: ids }, OR: [{ tenantId: caller.selectedTenantId }, { tenantId: null }] }
        : { id: { in: ids } };
      const records = await this.prisma.attendanceRecord.findMany({
        where: { employeeId: { in: ids }, employee: { is: employee } },
        select: { id: true, employeeId: true },
      });
      for (const row of records) attendance.set(row.id, row.employeeId);
      if (attendance.size) owners.push({ entityType: 'ATTENDANCE', entityId: { in: [...attendance.keys()] } });
    }
    const groups = await this.prisma.document.groupBy({
      by: ['entityType', 'entityId'],
      where: { deletedAt: null, archivedAt: null, AND: [scope], OR: owners },
      _count: { _all: true },
    });
    for (const row of groups) {
      const id = row.entityType === 'ATTENDANCE' ? attendance.get(row.entityId) : row.entityId;
      if (id && totals.has(id)) totals.set(id, totals.get(id)! + row._count._all);
    }
    return ids.map(id => ({ id, count: totals.get(id)! }));
  }

  /**
   * Documents of one owner (profile Documents tab, Document Explorer).
   * Owner-authoritative: the owner must exist and belong to the caller's
   * selected tenant (platform: any). A legacy owner without a tenant is
   * decided by the documents' own tenant column — the same rule as the
   * detail endpoint. Explicit agency grants do not widen this (BD-10).
   * A foreign or missing owner yields an empty page (unchanged contract).
   */
  async findByEntity(entityType: string, entityId: string, pagination: EntityDocumentsQueryDto, caller: DocumentCaller) {
    const { page = 1, limit = 50 } = pagination;
    const skip  = (Number(page) - 1) * Number(limit);
    const empty = () => PaginatedResponse.create([], 0, page, limit);
    if (!(OWNER_ENTITY_TYPES as readonly string[]).includes(entityType)) return empty();
    const archivedView = pagination.archived;
    const archivedPredicate: any =
      archivedView === 'archived' ? { archivedAt: { not: null } } :
      archivedView === 'all'      ? {} :
                                    { archivedAt: null };
    const owner = await this.access.ownerOf(this.legacyPrisma, entityType, entityId);
    if (caller.kind === 'user' && !caller.platform) {
      if (!owner.exists || owner.conflict) return empty();
      if (owner.tenantId && owner.tenantId !== caller.selectedTenantId) return empty();
    }
    // Phase 1.1-C (REV-027 / REV-029): the same read scope as list / detail
    // (capability, owner-authoritative tenant, conflicts excluded).
    const columnPredicate: any = { AND: [await this.access.listScope(caller)] };
    // Base filter: documents owned directly by the entity. For EMPLOYEE
    // entities we also include proof files attached to any of the
    // employee's attendance days (entityType=ATTENDANCE).
    let where: any = { entityType: entityType as any, entityId, deletedAt: null, ...archivedPredicate, ...columnPredicate };
    if (entityType === 'EMPLOYEE') {
      const attRecords = await (this.prisma as any).attendanceRecord.findMany({
        where: { employeeId: entityId },
        select: { id: true },
      });
      const attendanceIds = attRecords.map((r: any) => r.id);
      if (attendanceIds.length) {
        where = {
          deletedAt: null,
          ...archivedPredicate,
          ...columnPredicate,
          OR: [
            { entityType: 'EMPLOYEE', entityId },
            { entityType: 'ATTENDANCE' as any, entityId: { in: attendanceIds } },
          ],
        };
      }
    }
    const [items, total] = await Promise.all([
      this.prisma.document.findMany({
        where, skip, take: Number(limit),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: this.docInclude,
      }),
      this.prisma.document.count({ where }),
    ]);
    return PaginatedResponse.create(items, total, page, limit);
  }

  // ── Check document-type permission for a user role ─────────────────────────

  async checkDocTypePermission(
    documentTypeId: string,
    roleId: string,
    action: 'canUpload' | 'canView' | 'canEdit' | 'canDelete' | 'canRenew',
  ): Promise<boolean> {
    const perm = await this.prisma.documentTypePermission.findUnique({ // @tenant-reviewed: phase220-global
      where: { documentTypeId_roleId: { documentTypeId, roleId } },
    });
    // No specific permission row → fall back to allowed (general role check covers it)
    if (!perm) return true;
    return perm[action] === true;
  }

  // ── Public upload (no auth) ────────────────────────────────────────────────

  async publicCreate(
    file: Express.Multer.File,
    entityId: string,
    name: string,
    documentTypeName: string,
    sectionKey?: string,
  ) {
    // Recover UTF-8 names multer decoded as latin1 (the public apply
    // form often sends the raw filename).
    name = decodeUploadFilename(name);
    // Phase 1.1-B — the target applicant must exist (live) BEFORE any
    // storage write, and the id must be a UUID so it can never shape a
    // storage path. The document's tenant is the applicant's tenant
    // (owner-authoritative, SEC-13) — never NULL by default. Binding the
    // upload to the applicant's own application session (SEC-15) is done
    // by the controller (Phase 1.1-C): the request must carry the upload
    // capability issued by the submit response for this applicant id.
    if (!UUID_RE.test(entityId ?? '')) {
      throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: 'Applicant not found', params: { entityId } });
    }
    // Phase 1.2 (REV-034): the capability only covers an application that is
    // still in its public-submission lifecycle (a LEAD in status NEW).
    // Anything else answers like a missing applicant. The document inherits
    // the applicant's tenant exactly (BD-03: never an implicit master
    // tenant). A legacy pilot-off submission without a job ad has no tenant;
    // that existing public-apply behaviour is preserved and recorded as a
    // residual (docs/tempworks-improvements/27).
    const applicantOwner = await this.legacyPrisma.applicant.findFirst({
      where: { id: entityId, ...PUBLIC_UPLOAD_LIFECYCLE }, select: { id: true, tenantId: true },
    });
    if (!applicantOwner) {
      throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: 'Applicant not found', params: { entityId } });
    }
    // Phase 1.2 (REV-034): the bytes must really be the declared file type
    // (magic bytes), checked before any storage write.
    const isPhoto = !!documentTypeName?.toLowerCase().includes('photo');
    const photoMime = isPhoto ? photoMimeOf(file.buffer) : null;
    if (isPhoto ? !photoMime : !contentMatchesDeclared(file.buffer, file.mimetype)) {
      throw new BadRequestException({ code: 'DOCUMENT.CONTENT_TYPE_MISMATCH', message: 'The file content does not match an accepted file type' });
    }
    // Profile photo short-circuit ─────────────────────────────────────────
    // The public /apply form uploads the applicant's profile photo via
    // the same endpoint as supporting documents. It isn't a compliance
    // artefact, so we only persist it to applicant.photoUrl (which the
    // profile header + Step 1 preview read) and skip the Document row.
    // Otherwise, when no "Profile Photo" DocumentType exists, the
    // first-available fallback below mis-classifies the photo as the
    // oldest type (typically Passport), producing a ghost entry in the
    // Documents tab like "Profile Photo · Passport".
    if (isPhoto) {
      // Phase 2.21 — when an ALS tenant IS attached (rare for the
      // public flow), validate the applicant belongs to it before
      // touching storage. When no ALS tenant, the pilot scope is
      // inactive and the lookup matches by id alone (legacy).
      if (this.scope().active) {
        const t = this.scope().tenantWhere();
        const owner = await this.prisma.applicant.findFirst({ where: { id: entityId, ...t }, select: { id: true } }); // @tenant-reviewed: phase221-storage-guard
        if (!owner) throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: `Applicant ${entityId} not found`, params: { entityId } });
      }
      // Phase 1.2 (REV-034): ONE photo per public application. The public
      // form sets the photo once, right after submit; the capability cannot
      // replace it (bounded object creation). Checked before the write and
      // enforced atomically by the conditional update: of two concurrent
      // first uploads exactly one sets the photo; the loser's NEW object is
      // removed. The existing (historical) photo object is never deleted.
      const current = await this.legacyPrisma.applicant.findFirst({ where: { id: entityId }, select: { photoUrl: true } });
      if (current?.photoUrl) throw publicPhotoAlreadySet();
      const upload = await this.storage.uploadFile(file.buffer, {
        keyPrefix: `applicants/${entityId}/photos`,
        contentType: photoMime!,
        originalName: file.originalname,
        inline: true,
      });
      let set = 0;
      try {
        const r = await this.legacyPrisma.applicant.updateMany({ // @tenant-reviewed: phase221-pilot-scope-precheck (storage guard above gates the photo write)
          where: { id: entityId, photoUrl: null, ...PUBLIC_UPLOAD_LIFECYCLE },
          data: { photoUrl: upload.url },
        });
        set = r.count;
      } catch (err) {
        await this.discardNewObject(upload.url);
        throw err;
      }
      if (set !== 1) {
        await this.discardNewObject(upload.url);
        throw publicPhotoAlreadySet();
      }
      return { id: null, hasPhoto: true, name, mimeType: photoMime, fileSize: file.size };
    }

    // Phase 1.1-C (SEC-15): bound the number of documents a public upload
    // capability can attach to one applicant while it is valid.
    const existingDocs = await this.legacyPrisma.document.count({
      where: { entityType: 'APPLICANT', entityId, deletedAt: null },
    });
    if (existingDocs >= publicApplicationMaxUploads()) {
      throw new HttpException({ code: 'DOCUMENT.PUBLIC_UPLOAD_LIMIT', message: 'Upload limit reached for this application' }, 429);
    }

    // Section-key → canonical DocumentType-name hints. The public form
    // upload widgets pass language-agnostic section keys, which we
    // resolve here BEFORE the documentTypeName so a localized label
    // like "رفع جواز السفر" can never get mis-classified as "the first
    // DocumentType in the DB".
    const sectionToTypeName: Record<string, string> = {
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
    };
    const sectionHint = sectionKey?.startsWith('required:')
      ? sectionKey.slice('required:'.length)
      : sectionToTypeName[sectionKey ?? ''];

    const findByName = (n: string) =>
      this.prisma.documentType.findFirst({ where: { name: { equals: n, mode: 'insensitive' } } }); // @tenant-reviewed: phase220-global

    let docType: any = null;

    // Try the section hint first (stable, language-agnostic).
    if (sectionHint) docType = await findByName(sectionHint);

    // Then the explicit documentTypeName (exact → contains → substring).
    if (!docType && documentTypeName) {
      docType = await findByName(documentTypeName);
    }
    if (!docType && documentTypeName) {
      docType = await this.prisma.documentType.findFirst({ // @tenant-reviewed: phase220-global
        where: { name: { contains: documentTypeName, mode: 'insensitive' } },
      });
    }
    if (!docType && documentTypeName) {
      const all = await this.prisma.documentType.findMany(); // @tenant-reviewed: phase220-global
      docType = all.find(t => documentTypeName.toLowerCase().includes(t.name.toLowerCase())) ?? null;
    }
    // Last-resort fallback: only use "Other" (or auto-create it) instead
    // of "first DocumentType in DB" so an unmatched upload never silently
    // gets classified as Passport just because it happens to be the first
    // row created during seeding.
    if (!docType) {
      docType = await findByName('Other');
      if (!docType) {
        try {
          docType = await this.legacyPrisma.documentType.create({ // @tenant-reviewed: phase220-excluded-mutation
            data: { name: 'Other', category: 'OTHER', isActive: true },
          });
        } catch {
          // If create fails (e.g. unique-name race), retry the lookup.
          docType = await findByName('Other');
        }
      }
    }
    if (!docType) throw new BadRequestException({ code: 'DOCUMENT.TYPES_NOT_CONFIGURED', message: 'No document types configured' });

    // Phase 2.21 — STORAGE GUARD for the public flow. Active only
    // when an ALS tenant is attached (rare). When no ALS tenant,
    // pilot scope is inactive and behaviour is byte-identical to
    // pre-2.21 public uploads.
    if (this.scope().active) {
      const t = this.scope().tenantWhere();
      const owner = await this.prisma.applicant.findFirst({ where: { id: entityId, ...t }, select: { id: true } }); // @tenant-reviewed: phase221-storage-guard
      if (!owner) throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: `Applicant ${entityId} not found`, params: { entityId } });
    }

    // Attribute to System Admin
    let systemUser = await this.legacyPrisma.user.findFirst({ // @tenant-reviewed: phase220-excluded-mutation
      where: { role: { name: 'System Admin' }, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    if (!systemUser) systemUser = await this.legacyPrisma.user.findFirst({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' } }); // @tenant-reviewed: phase220-excluded-mutation
    if (!systemUser) throw new BadRequestException({ code: 'DOCUMENT.NO_ATTRIBUTION_USER', message: 'No users found to attribute upload to' });

    const safeDocType = this.sanitize(docType.name) || 'Others';
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `documents/APPLICANT/${entityId}/${safeDocType}`,
      contentType: file.mimetype,
      originalName: file.originalname,
      inline: file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/'),
    });
    const fileUrl = upload.url;

    // Phase 1.2 (REV-034): the per-application document limit is enforced
    // ATOMICALLY. Concurrent uploads for one applicant serialise on a
    // transaction-scoped advisory lock; the lifecycle and the count are
    // re-read under it, so N parallel requests can never exceed the limit.
    // A request that loses (limit reached, lifecycle changed, DB error)
    // removes the object IT just created; existing objects are untouched.
    const tdataPub = { tenantId: applicantOwner.tenantId ?? null };
    let document: any;
    try {
     document = await this.legacyPrisma.$transaction(async (tx) => { // @tenant-reviewed: phase221-pilot-scope (writes tenantId via scope.tenantData when ALS attached; no-op for public flow)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:public-upload:' + entityId}, 0))`;
      const live = await tx.applicant.findFirst({ where: { id: entityId, ...PUBLIC_UPLOAD_LIFECYCLE }, select: { tenantId: true } });
      if (!live || (live.tenantId ?? null) !== (applicantOwner.tenantId ?? null)) {
        throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: 'Applicant not found', params: { entityId } });
      }
      const count = await tx.document.count({ where: { entityType: 'APPLICANT', entityId, deletedAt: null } });
      if (count >= publicApplicationMaxUploads()) {
        throw new HttpException({ code: 'DOCUMENT.PUBLIC_UPLOAD_LIMIT', message: 'Upload limit reached for this application' }, 429);
      }
      const docId = await this.documentIdService.generate(entityId, 'APPLICANT', docType!.id, tx);
      return tx.document.create({
        data: {
          docId,
          name,
          documentTypeId: docType!.id,
          entityType: 'APPLICANT' as any,
          entityId,
          fileUrl,
          mimeType: file.mimetype,
          fileSize: file.size,
          status: 'PENDING',
          uploadedById: systemUser!.id,
          ...tdataPub,
        },
        include: this.docInclude,
      });
     });
    } catch (err) {
      await this.discardNewObject(fileUrl);
      throw err;
    }

    return document;
  }

  /**
   * Phase 1.2 (REV-034): remove an object THIS request created and never
   * referenced (its database write failed or lost a race). Immediate, not
   * deferred — nothing can point at it. Never used for existing objects.
   */
  private async discardNewObject(locator: string): Promise<void> {
    try { await this.storage.deleteNow(locator); } catch { /* best effort; reported by the orphan inventory */ }
  }

  /**
   * Phase 4 (REV-058) — the three steps of an authenticated upload, exposed
   * so a caller that must create the document row inside ITS OWN database
   * transaction (contract termination) uses exactly the same rules as
   * `create`:
   *   1. prepareAuthenticatedUpload — type, per-type metadata, upload
   *      capability and owner attach check, before storage is touched;
   *   2. storeNewUploadObject — writes the new private object;
   *   3. insertUploadedDocumentInTx — owner re-checked FOR SHARE and the row
   *      inserted in the caller's transaction.
   * If the caller's transaction fails, it must call
   * `discardUncommittedUploadObject` for the object of step 2 (nothing can
   * reference it). Existing objects are never deleted.
   */
  async prepareAuthenticatedUpload(dto: CreateDocumentDto, caller: DocumentCaller) {
    this.requireUser(caller);
    const docType = await this.prisma.documentType.findUnique({ where: { id: dto.documentTypeId } }); // @tenant-reviewed: phase220-global
    if (!docType) throw new NotFoundException({ code: 'DOCUMENT.TYPE_NOT_FOUND', message: 'Document type not found' });

    // Per-type required metadata (e.g. Passport needs issue + expiry date).
    // Enforced server-side so a crafted payload can't bypass the form.
    assertDocumentMetadata(docType, {
      issueDate: dto.issueDate,
      expiryDate: dto.expiryDate,
      documentNumber: dto.documentNumber,
    });

    // Phase 1.1-B (SEC-14) — the owner entity must exist and belong to the
    // caller's selected tenant (platform: any) BEFORE object storage is
    // touched, in every mode (was pilot-only). Re-checked under lock below.
    // Phase 1.1-C (REV-027): the caller must hold the upload capability in
    // the service too (indirect paths such as contract-with-document).
    await this.access.assertCapability(caller, 'upload', dto.entityType);
    await this.access.assertCanAttach(caller, dto.entityType, dto.entityId);
    return docType;
  }

  async storeNewUploadObject(dto: CreateDocumentDto, docType: { name: string }, file: Express.Multer.File): Promise<string> {
    const safeDocType = this.sanitize(docType.name) || 'Others';
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `documents/${dto.entityType}/${dto.entityId}/${safeDocType}`,
      contentType: file.mimetype,
      originalName: file.originalname,
      inline: file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/'),
    });
    return upload.url;
  }

  async insertUploadedDocumentInTx(tx: any, dto: CreateDocumentDto, file: Express.Multer.File, fileUrl: string, caller: DocumentCaller) {
    const uploadedById = this.requireUser(caller).userId;
    const owner = await this.access.assertCanAttach(caller, dto.entityType, dto.entityId, tx, true);
    // Phase 4 (BD-41-B, REV-055): uploading a supporting document to an
    // attendance record of a locked payroll month is an attendance change.
    if (dto.entityType === 'ATTENDANCE') await guardAttendanceRecordMutation(tx, dto.entityId);
    const ownerTenantId = owner.tenantId ?? null;
    const docId = await this.documentIdService.generate(dto.entityId, dto.entityType, dto.documentTypeId, tx);
    return tx.document.create({
      data: {
        docId,
        name:           dto.name,
        documentTypeId: dto.documentTypeId,
        entityType:     dto.entityType as any,
        entityId:       dto.entityId,
        fileUrl,
        mimeType:  file.mimetype,
        fileSize:  file.size,
        status:    'PENDING',
        issueDate:      dto.issueDate      ? new Date(dto.issueDate)   : undefined,
        expiryDate:     dto.expiryDate     ? new Date(dto.expiryDate)  : undefined,
        issuer:         dto.issuer,
        issueCountry:   (dto as any).issueCountry,
        documentNumber: dto.documentNumber,
        notes:          dto.notes,
        uploadedById,
        tenantId: ownerTenantId,
      },
      include: this.docInclude,
    });
  }

  /** Phase 4 (REV-058): remove an object created by THIS request whose
   *  database transaction failed. Never used for existing objects. */
  async discardUncommittedUploadObject(locator: string): Promise<void> {
    await this.discardNewObject(locator);
  }

  // ── Authenticated upload ───────────────────────────────────────────────────

  async create(
    dto: CreateDocumentDto,
    file: Express.Multer.File,
    caller: DocumentCaller,
    opts?: { skipContractSync?: boolean },
  ) {
    const uploadedById = this.requireUser(caller).userId;
    const docType = await this.prepareAuthenticatedUpload(dto, caller);
    const entityName = await this.resolveEntityName(dto.entityType, dto.entityId);
    const fileUrl = await this.storeNewUploadObject(dto, docType, file);

    // Documents inherit tenant from their owning entity (Employee, Applicant,
    // etc.) — NOT from whichever tenant the uploader was active on, and
    // never from a caller fallback (SEC-13). The owner is re-checked FOR
    // SHARE inside the transaction so a concurrent owner reassignment
    // cannot slip between the decision and the insert (3.6).
    let doc: any;
    try {
      doc = await this.legacyPrisma.$transaction(async (tx) => this.insertUploadedDocumentInTx(tx, dto, file, fileUrl, caller));
    } catch (e) {
      // Phase 4: the object was created by this request and nothing
      // references it, so it is removed (as in the public upload path).
      await this.discardNewObject(fileUrl);
      throw e;
    }
    const ownerTenantId: string | null = doc.tenantId ?? null;

    // @tenant-reviewed: phase230-audit-log-pilot
    await this.tenantAuditLog.write({
      userId: uploadedById,
      action: 'UPLOAD',
      entity: 'Document',
      entityId: doc.id,
      changes: { docId: doc.docId, name: dto.name, entityType: dto.entityType, entityId: dto.entityId },
    });

    // Phase 3 (#19) — Driving License: propagate the document number
    // to the employee's licenseNumber when that profile field is
    // empty. Failures here must never block document upload.
    try { await this.syncLicenseNumberFromDrivingLicenseDocument(doc.id, uploadedById); }
    catch (e) { this.logger.warn(`license auto-fill (create) failed: ${(e as any)?.message ?? e}`); }

    // Contracts integration — when the uploaded document is a configured
    // contract type (default: "Employment/Work Contract"), auto-create
    // or update the employee's contract record from the document
    // (Issue Date → start, Expiry Date → end). Best-effort; the service
    // itself swallows errors so upload never breaks. Skipped when the
    // caller is the Contracts flow itself (it links the contract
    // explicitly, so auto-sync would double-create).
    if (!opts?.skipContractSync) {
      await this.contracts?.syncFromDocument(doc.id, uploadedById);
    }

    if (dto.expiryDate) {
      const expiry = new Date(dto.expiryDate);
      const daysUntilExpiry = Math.floor((expiry.getTime() - Date.now()) / 86400000);
      // Per-document-type notification lead time. Operators configure
      // DocumentType.renewalPeriodDays (e.g. passport=90, driving licence=60,
      // work permit=30); falls back to 30 days when not set. Without this
      // a passport six months out never fired the 'Expiring Soon' alert
      // even though the operator had wanted a 90-day warning.
      const leadDays = Math.max(1, (docType as any)?.renewalPeriodDays ?? 30);
      if (daysUntilExpiry <= leadDays) {
        await this.legacyPrisma.complianceAlert.create({ // @tenant-reviewed: phase221-pilot-scope (writes tenantId via scope.tenantData when ComplianceAlert.tenantId column lands)
          data: {
            entityType: dto.entityType as any, entityId: dto.entityId, documentId: doc.id,
            alertType: 'DOCUMENT_EXPIRY',
            severity:  daysUntilExpiry <= 7 ? 'CRITICAL' : daysUntilExpiry <= 14 ? 'HIGH' : 'MEDIUM',
            message:   `Document "${dto.name}" (${doc.docId}) expires in ${daysUntilExpiry} days`,
            status:    'OPEN', dueDate: expiry,
            tenantId:  ownerTenantId,
          },
        });
        // Fire expiring-soon or already-expired notification
        const isExpired = daysUntilExpiry <= 0;
        this.notifications.notifyUploaderAndRoles(
          uploadedById,
          DOC_NOTIFY_ROLES,
          isExpired ? NOTIF_EVENTS.DOCUMENT_EXPIRED : NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON,
          isExpired ? 'Document Expired' : 'Document Expiring Soon',
          isExpired
            ? `Document "${dto.name}" for ${entityName} has already expired.`
            : `Document "${dto.name}" for ${entityName} expires in ${daysUntilExpiry} days.`,
          dto.entityType,
          dto.entityId,
          {
            titleKey: isExpired ? 'events.documentExpired.title' : 'events.documentExpiringSoon.title',
            messageKey: isExpired ? 'events.documentExpired.body' : 'events.documentExpiringSoon.body',
            // Full document context so the daily digest renders every
            // column. relatedEntityId is the PERSON id (entityId), so
            // the digest reads document fields from params, not via a
            // doc-id lookup.
            params: {
              documentName: dto.name,
              docId: doc.docId,
              documentId: doc.id,
              documentType: (docType as any)?.name ?? null,
              expiryDate: expiry.toISOString(),
              entityType: dto.entityType,
              entityId: dto.entityId,
              entityName,
              daysUntilExpiry,
            },
          },
        ).catch(e => this.logger.error('Doc expiry notification error:', e));
      }
    }

    // Notify on every upload
    this.notifications.notifyUploaderAndRoles(
      uploadedById,
      DOC_NOTIFY_ROLES,
      NOTIF_EVENTS.DOCUMENT_UPLOADED,
      'New Document Uploaded',
      `A new document "${dto.name}" was uploaded for ${entityName}.`,
      dto.entityType,
      dto.entityId,
      {
        titleKey: 'events.documentUploaded.title',
        messageKey: 'events.documentUploaded.body',
        // documentId + entity context so the email can render clickable
        // "Open document" / "View profile" links.
        params: {
          documentName: dto.name,
          documentId: doc.id,
          docId: (doc as any).docId ?? null,
          entityType: dto.entityType,
          entityId: dto.entityId,
          entityName,
          uploaderName: '',
        },
      },
    ).catch(e => this.logger.error('Doc upload notification error:', e));

    return doc;
  }

  // ── Update metadata ────────────────────────────────────────────────────────

  /**
   * Phase 1.1-B (SEC-02, SEC-05) — metadata edit. Only the allow-listed
   * fields of UpdateDocumentMetadataDto can change (the controller already
   * rejected any other key). Authorisation and the write happen in one
   * transaction with the document locked FOR UPDATE and its owner FOR
   * SHARE; the update is additionally conditional on the document still
   * being live.
   */
  async update(id: string, updateData: UpdateDocumentMetadataDto, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const changes: Record<string, unknown> = {};
    for (const k of DOCUMENT_EDITABLE_FIELDS) if (k in updateData) changes[k] = (updateData as any)[k];

    const doc = await this.access.withLockedDocument(caller, id, 'update', async (tx) => {
      const existing: any = await tx.document.findUnique({ where: { id }, include: { documentType: true } });
      // Resolve the document's effective type after this update (it may be
      // changing documentTypeId) and validate the merged metadata against
      // the per-type rules. Absent keys keep the stored value, so editing
      // an unrelated field on a Passport still requires its dates to be
      // present — and clearing a required date is rejected.
      let effectiveType: { code?: string | null; name?: string | null } | null = existing.documentType ?? null;
      if (changes.documentTypeId && changes.documentTypeId !== existing.documentTypeId) {
        effectiveType = await tx.documentType.findFirst({ where: { id: changes.documentTypeId as string, deletedAt: null } }); // @tenant-reviewed: phase220-global
        if (!effectiveType) throw new NotFoundException({ code: 'DOCUMENT.TYPE_NOT_FOUND', message: 'Document type not found' });
      }
      const pick = (key: string) => (key in changes ? changes[key] : existing[key]);
      assertDocumentMetadata(effectiveType, {
        issueDate: pick('issueDate') as any,
        expiryDate: pick('expiryDate') as any,
        documentNumber: pick('documentNumber') as any,
      });

      const data: Record<string, unknown> = { ...changes };
      // Date fields: a present-but-empty value is an intentional clear
      // (→ null); a present non-empty value converts to a Date. Absent
      // keys are left untouched.
      if ('issueDate' in changes) data.issueDate = changes.issueDate ? new Date(changes.issueDate as string) : null;
      if ('expiryDate' in changes) data.expiryDate = changes.expiryDate ? new Date(changes.expiryDate as string) : null;
      const r = await tx.document.updateMany({ where: { id, deletedAt: null }, data });
      if (r.count !== 1) throw DocumentAccessPolicy.notFound(id);
      return tx.document.findUnique({ where: { id }, include: this.docInclude });
    });

    if (actorId) {
      // @tenant-reviewed: phase230-audit-log-pilot
      await this.tenantAuditLog.write({
        userId: actorId,
        action: 'UPDATE',
        entity: 'Document',
        entityId: id,
        changes: changes as any,
      });
    }

    // Phase 3 (#19) — re-evaluate Driving License auto-fill after
    // metadata edits. Only fills when the employee's licenseNumber
    // is empty, so editing the document number later never
    // overwrites a value the user has already entered.
    // (Both keys are editable, so presence in the validated DTO equals presence in `changes`.)
    if ('documentNumber' in updateData || 'documentTypeId' in updateData) {
      try { await this.syncLicenseNumberFromDrivingLicenseDocument(id, actorId); }
      catch (e) { this.logger.warn(`license auto-fill (update) failed: ${(e as any)?.message ?? e}`); }
    }

    // Keep the linked contract record in sync when the document's
    // effective dates or type change (Issue → start, Expiry → end).
    if ('issueDate' in changes || 'expiryDate' in changes || 'documentTypeId' in changes) {
      await this.contracts?.syncFromDocument(id, actorId);
    }

    return doc;
  }

  /**
   * Phase 3 (#19) — Driving License auto-fill.
   *
   * After a Driving License document is created OR its metadata
   * edited, copy the document's `documentNumber` into the owning
   * Employee's `licenseNumber` field — but only when the profile
   * field is currently empty. We never overwrite a manually-entered
   * license number.
   *
   * Detection is metadata-based (no OCR): we match by the canonical
   * DocumentType name "Driving License" (case-insensitive) so a
   * relabelled localized display string can't mis-classify the doc.
   * The lookup is gated on the document's tenant so we can never
   * mutate a cross-tenant profile in pilot mode.
   *
   * APPLICANT documents are skipped because the Applicant schema
   * stores license details inside the `applicationData` JSON blob
   * rather than a flat column, and the user spec opted out of
   * back-filling JSON shape.
   *
   * Public — re-used by upload/create/update/verify flows. Safe to
   * call multiple times; the empty-only guard makes the operation
   * idempotent.
   */
  async syncLicenseNumberFromDrivingLicenseDocument(
    documentId: string,
    actorUserId?: string,
  ): Promise<{ updated: boolean; reason?: string }> {
    const doc = await this.legacyPrisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        entityType: true,
        entityId: true,
        documentNumber: true,
        tenantId: true,
        documentType: { select: { name: true } },
      },
    });
    if (!doc) return { updated: false, reason: 'document-not-found' };
    const typeName = (doc.documentType?.name ?? '').trim().toLowerCase();
    if (typeName !== 'driving license') return { updated: false, reason: 'not-driving-license' };
    const number = (doc.documentNumber ?? '').trim();
    if (!number) return { updated: false, reason: 'document-number-empty' };

    // Gate lookups on the document's tenant when both sides carry one.
    // The create() path pre-validates this via assertEntityOwnedByActiveTenant;
    // the extra predicate here protects the update() path.
    const tenantPredicate = doc.tenantId ? { tenantId: doc.tenantId } : {};

    if (doc.entityType === 'EMPLOYEE') {
      const employee = await this.legacyPrisma.employee.findFirst({
        where: { id: doc.entityId, ...tenantPredicate },
        select: { id: true, licenseNumber: true, tenantId: true },
      });
      if (!employee) return { updated: false, reason: 'employee-not-in-tenant' };
      const existing = (employee.licenseNumber ?? '').trim();
      if (existing) return { updated: false, reason: 'license-number-already-set' };

      await this.legacyPrisma.employee.update({
        where: { id: employee.id },
        data: { licenseNumber: number },
      });

      if (actorUserId) {
        try {
          await this.tenantAuditLog.write({
            userId: actorUserId,
            action: 'AUTO_FILL_LICENSE_NUMBER',
            entity: 'Employee',
            entityId: employee.id,
            changes: { licenseNumber: number, source: 'document', documentId: doc.id },
          });
        } catch (e) {
          this.logger.warn(`license auto-fill audit log failed: ${(e as any)?.message ?? e}`);
        }
      }
      return { updated: true };
    }

    if (doc.entityType === 'APPLICANT') {
      // Applicant license details live inside applicationData JSON. Read,
      // patch the licenseNumber key only when empty, write back.
      const applicant: any = await this.legacyPrisma.applicant.findFirst({
        where: { id: doc.entityId, ...tenantPredicate },
        select: { id: true, applicationData: true, tenantId: true },
      });
      if (!applicant) return { updated: false, reason: 'applicant-not-in-tenant' };
      const ad = (applicant.applicationData && typeof applicant.applicationData === 'object')
        ? { ...(applicant.applicationData as Record<string, any>) }
        : {};
      const existing = (ad.licenseNumber ?? '').toString().trim();
      if (existing) return { updated: false, reason: 'license-number-already-set' };

      ad.licenseNumber = number;
      await this.legacyPrisma.applicant.update({
        where: { id: applicant.id },
        data: { applicationData: ad },
      });

      if (actorUserId) {
        try {
          await this.tenantAuditLog.write({
            userId: actorUserId,
            action: 'AUTO_FILL_LICENSE_NUMBER',
            entity: 'Applicant',
            entityId: applicant.id,
            changes: { licenseNumber: number, source: 'document', documentId: doc.id },
          });
        } catch (e) {
          this.logger.warn(`license auto-fill audit log failed: ${(e as any)?.message ?? e}`);
        }
      }
      return { updated: true };
    }

    return { updated: false, reason: 'entity-type-not-supported' };
  }

  // ── Verify / reject ────────────────────────────────────────────────────────

  async verify(id: string, dto: VerifyDocumentDto, caller: DocumentCaller) {
    const verifiedById = this.requireUser(caller).userId;
    const isApprove = dto.action === VerifyActionEnum.VERIFY;
    const newStatus = isApprove ? 'VERIFIED' : 'REJECTED';

    // Phase 1.1-B (SEC-05) — authorise, check state and write under one
    // lock; the status change is conditional on the document still being
    // PENDING, so two concurrent decisions cannot both win.
    const { doc, updated, resolvedAlerts } = await this.access.withLockedDocument(caller, id, 'verify', async (tx) => {
      const doc: any = await tx.document.findUnique({ where: { id }, include: this.docInclude });
      if (doc.status !== 'PENDING') {
        throw new BadRequestException({
          code: 'DOCUMENT.ALREADY_VERIFIED',
          message: `Document is already ${doc.status.charAt(0) + doc.status.slice(1).toLowerCase()} and cannot be re-verified`,
          params: { status: doc.status.toLowerCase() },
        });
      }
      const r = await tx.document.updateMany({
        where: { id, status: 'PENDING' as any, deletedAt: null },
        data: {
          status:          newStatus as any,
          verifiedById,
          verifiedAt:      new Date(),
          rejectionReason: isApprove ? null : (dto.reason ?? null),
          notes:           dto.reason
            ? `${doc.notes || ''}\n[${isApprove ? 'Approved' : 'Rejected'}] ${dto.reason}`.trim()
            : doc.notes,
        },
      });
      if (r.count !== 1) throw new ConflictException({ code: 'DOCUMENT.STATE_CHANGED', message: 'The document changed; reload and try again', params: { id } });
      // Approval resolves the document's OPEN alerts (unchanged). Phase 3
      // (REV-051): any new decision (verify or reject) also completes the
      // review asked for by a verification reversal, open or acknowledged.
      const resolved = await tx.complianceAlert.updateMany({ // @tenant-reviewed: phase3-revert-alert (alerts of this authorized document)
        where: {
          documentId: id,
          OR: [
            ...(isApprove ? [{ status: 'OPEN' as any }] : []),
            { alertType: 'DOCUMENT_VERIFICATION_REVERTED', status: { in: ['OPEN', 'ACKNOWLEDGED'] as any } },
          ],
        },
        data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedById: verifiedById },
      });
      const updated = await tx.document.findUnique({ where: { id }, include: this.docInclude });
      return { doc, updated, resolvedAlerts: resolved.count };
    });

    if (isApprove) {
      await this.checkAndAutoCompleteStage(doc.entityType as string, doc.entityId, verifiedById);
    }

    // @tenant-reviewed: phase230-audit-log-pilot
    await this.tenantAuditLog.write({
      userId: verifiedById,
      action: isApprove ? 'VERIFY_DOCUMENT' : 'REJECT_DOCUMENT',
      entity: 'Document',
      entityId: id,
      changes: { status: newStatus, docId: (doc as any).docId, reason: dto.reason, resolvedAlerts },
    });

    // Spec §4.11 — Documents & Compliance: notify the uploader + the
    // standard doc-roles group that the pending document has been
    // approved or rejected. The rejection message carries the reason
    // verbatim so the recipient sees what to fix. Fire-and-forget so
    // a transient notify failure never blocks the verify itself.
    const docName    = (doc as any).name as string;
    const uploaderId = (doc as any).uploadedById as string | undefined;
    if (isApprove) {
      this.notifications.notifyUploaderAndRoles(
        uploaderId ?? '',
        DOC_NOTIFY_ROLES,
        NOTIF_EVENTS.DOCUMENT_APPROVED,
        'Document Approved',
        `Document "${docName}" was approved.`,
        doc.entityType as string,
        doc.entityId,
        {
          titleKey: 'events.documentApproved.title',
          messageKey: 'events.documentApproved.body',
          params: {
            documentName: docName,
            documentId: (doc as any).id ?? id,
            entityType: doc.entityType,
            entityId: doc.entityId,
          },
        },
      ).catch(e => this.logger.error('Doc approval notification error:', e));
    } else {
      this.notifications.notifyUploaderAndRoles(
        uploaderId ?? '',
        DOC_NOTIFY_ROLES,
        NOTIF_EVENTS.DOCUMENT_REJECTED,
        'Document Rejected',
        dto.reason
          ? `Document "${docName}" was rejected: ${dto.reason}`
          : `Document "${docName}" was rejected.`,
        doc.entityType as string,
        doc.entityId,
        {
          titleKey: 'events.documentRejected.title',
          messageKey: 'events.documentRejected.body',
          // Full document context for the daily digest. relatedEntityId
          // is the PERSON id (entityId); the digest reads document
          // fields from params rather than a doc-id lookup.
          params: {
            documentName: docName,
            docId: (doc as any).docId ?? null,
            documentId: (doc as any).id ?? id,
            documentType: (doc as any).documentType?.name ?? null,
            expiryDate: (doc as any).expiryDate ? new Date((doc as any).expiryDate).toISOString() : null,
            entityType: doc.entityType,
            entityId: doc.entityId,
            reason: dto.reason ?? '',
          },
        },
      ).catch(e => this.logger.error('Doc rejection notification error:', e));
    }

    // Phase 2 (TW-009): the same owner fields as the detail / list mapping,
    // so the row the frontend replaces keeps its owner.
    return { ...updated, ...(await this.ownerFields(updated as any)) };
  }

  /**
   * Phase 2 (BD-24, approved 2026-12-04) — return a VERIFIED or REJECTED
   * document to PENDING.
   *   - Own permission (documents:revert-verification), checked by the
   *     central policy under a row lock; tenant / owner scope as for verify.
   *   - Conditional update on the status read under the lock: a concurrent
   *     verify / revert gets 409 DOCUMENT.STATE_CHANGED, never a double write.
   *   - Owner, tenant, file and metadata are not touched; only the decision
   *     fields (status, verifier, verified-at, rejection reason) are cleared.
   *   - A full audit record (actor, tenant, document, previous / new status,
   *     reason, time) is written in the same transaction.
   *   - Compliance figures are derived from the live status, so they are
   *     recalculated by construction; an OPEN compliance alert (the existing
   *     flagging mechanism) asks for review, and says so when a completed
   *     workflow stage required this document type. No workflow is rolled
   *     back automatically.
   */
  async revertVerification(id: string, dto: { reason: string }, caller: DocumentCaller) {
    const actorId = this.requireUser(caller).userId;
    const reason = String(dto?.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException({ code: 'DOCUMENT.REVERT_REASON_REQUIRED', message: 'A reason is required to return a document to pending' });
    }
    const revertedAt = new Date();
    const result = await this.access.withLockedDocument(caller, id, 'revert-verification', async (tx, _facts, owner) => {
      const doc: any = await tx.document.findUnique({ where: { id }, include: { documentType: { select: { name: true } } } });
      if (doc.archivedAt || !['VERIFIED', 'REJECTED'].includes(doc.status)) {
        throw new BadRequestException({
          code: 'DOCUMENT.REVERT_NOT_ALLOWED',
          message: doc.archivedAt
            ? 'An archived document cannot be returned to pending'
            : `Only a verified or rejected document can be returned to pending (current status: ${doc.status})`,
          params: { status: doc.status, archived: !!doc.archivedAt },
        });
      }
      const previousStatus = doc.status as string;
      const r = await tx.document.updateMany({
        where: { id, status: previousStatus as any, deletedAt: null, archivedAt: null },
        data: { status: 'PENDING' as any, verifiedById: null, verifiedAt: null, rejectionReason: null },
      });
      if (r.count !== 1) throw new ConflictException({ code: 'DOCUMENT.STATE_CHANGED', message: 'The document changed; reload and try again', params: { id } });

      // Phase 3 (REV-050): completed workflow stages of the SAME owner (in
      // the owner's tenant) that required this document type — modern
      // workflows and the legacy stage templates. Flag only; nothing is
      // rolled back (BD-24).
      const ownerTenantId: string | null = owner?.tenantId ?? doc.tenantId ?? null;
      const impacted = await this.workflowImpactOf(tx, doc, ownerTenantId);
      const workflowReview = impacted.length > 0;

      // Phase 3 (REV-051): one open review alert per document. A repeated
      // reversal updates the open (or acknowledged) alert instead of adding
      // a duplicate; severity only rises. Attributed to the owner's tenant.
      const alertTypeRevert = 'DOCUMENT_VERIFICATION_REVERTED';
      const message = `Verification of ${doc.docId ? `document ${doc.docId}` : 'a document'} was returned to pending`
        + (workflowReview ? '; review the workflow stages that relied on it' : '');
      const severity = workflowReview ? 'HIGH' : 'MEDIUM';
      const existingAlert: any = await tx.complianceAlert.findFirst({ // @tenant-reviewed: phase3-revert-alert (alerts of this authorized document)
        where: { documentId: id, alertType: alertTypeRevert, status: { in: ['OPEN', 'ACKNOWLEDGED'] as any } },
        orderBy: { createdAt: 'asc' },
      });
      let alertId: string;
      let alertAction: 'CREATED' | 'UPDATED';
      if (existingAlert) {
        const keep = existingAlert.severity === 'CRITICAL' || (existingAlert.severity === 'HIGH' && severity === 'MEDIUM');
        await tx.complianceAlert.update({ // @tenant-reviewed: phase3-revert-alert
          where: { id: existingAlert.id },
          data: {
            severity: (keep ? existingAlert.severity : severity) as any,
            message, status: 'OPEN' as any,
            entityType: doc.entityType, entityId: doc.entityId,
            tenantId: ownerTenantId,
          },
        });
        alertId = existingAlert.id; alertAction = 'UPDATED';
      } else {
        const created = await tx.complianceAlert.create({ // @tenant-reviewed: phase2-revert-flag (owner tenant)
          data: {
            entityType: doc.entityType, entityId: doc.entityId, documentId: id,
            alertType: alertTypeRevert, severity: severity as any, status: 'OPEN' as any,
            message, tenantId: ownerTenantId,
          },
        });
        alertId = created.id; alertAction = 'CREATED';
      }
      await tx.auditLog.create({ // @tenant-reviewed: phase2-revert-audit (document tenant)
        data: {
          userId: actorId,
          action: 'REVERT_DOCUMENT_VERIFICATION',
          entity: 'Document',
          entityId: id,
          changes: {
            tenantId: doc.tenantId ?? null,
            docId: doc.docId ?? null,
            previousStatus,
            newStatus: 'PENDING',
            reason,
            revertedAt: revertedAt.toISOString(),
            previousVerifiedById: doc.verifiedById ?? null,
            previousVerifiedAt: doc.verifiedAt ? new Date(doc.verifiedAt).toISOString() : null,
            workflowReview,
            affectedStages: impacted,
            complianceAlert: { id: alertId, action: alertAction },
          } as any,
          ...(ownerTenantId ? { tenantId: ownerTenantId } : {}),
        },
      });
      const updated = await tx.document.findUnique({ where: { id }, include: this.docInclude });
      return { updated, previousStatus, workflowReview, affectedStageCount: impacted.length };
    });
    return {
      ...result.updated,
      ...(await this.ownerFields(result.updated as any)),
      revert: { previousStatus: result.previousStatus, workflowReview: result.workflowReview, affectedStageCount: result.affectedStageCount },
    };
  }

  /**
   * Phase 3 (REV-050): completed workflow stages that required `doc`'s
   * document type for the same owner, inside the owner's tenant only.
   *   - Candidate workflows (CandidateWorkflowAssignment → COMPLETED
   *     CandidateStageProgress → WorkflowStage.requiredDocs). For an
   *     employee document also the candidate workflows of the applicant
   *     that was converted into this employee.
   *   - Employee workflows (EmployeeWorkflowAssignment → approved stages,
   *     or every stage of a COMPLETED assignment).
   *   - Legacy stage templates (EmployeeStage COMPLETED; an applicant past
   *     the template in its legacy stage order).
   * Withdrawn assignments, other owners, other tenants' workflows and
   * optional (isRequired = false) requirements are ignored.
   */
  private async workflowImpactOf(tx: any, doc: any, ownerTenantId: string | null): Promise<Array<{ source: string; workflowId: string | null; stageId: string }>> {
    const out: Array<{ source: string; workflowId: string | null; stageId: string }> = [];
    const typeId: string | null = doc.documentTypeId ?? null;
    const typeName: string | null = doc.documentType?.name ?? null;
    const inTenant = ownerTenantId
      ? { OR: [{ tenantId: ownerTenantId }, { tenantId: null, workflow: { OR: [{ tenantId: ownerTenantId }, { tenantId: null }] } }] }
      : { tenantId: null, workflow: { tenantId: null } };
    const needsType = typeId ? { requiredDocs: { some: { documentTypeId: typeId, isRequired: true } } } : null;

    let candidateIds: string[] = [];
    if (doc.entityType === 'APPLICANT') candidateIds = [doc.entityId];
    else if (doc.entityType === 'EMPLOYEE') {
      const src = await tx.applicant.findMany({ // @tenant-reviewed: phase3-revert-impact (source applicant of the authorized employee, same tenant)
        where: { convertedToEmployeeId: doc.entityId, ...(ownerTenantId ? { tenantId: ownerTenantId } : { tenantId: null }) },
        select: { id: true },
      });
      candidateIds = src.map((a: any) => a.id);
    }
    if (needsType && candidateIds.length) {
      const rows = await tx.candidateStageProgress.findMany({ // @tenant-reviewed: phase3-revert-impact (owner + tenant filtered)
        where: {
          status: 'COMPLETED',
          stage: needsType,
          assignment: { candidateId: { in: candidateIds }, status: { in: ['ACTIVE', 'COMPLETED'] }, AND: [inTenant] },
        },
        select: { stageId: true, assignment: { select: { workflowId: true } } },
      });
      for (const r of rows) out.push({ source: 'CANDIDATE_WORKFLOW', workflowId: r.assignment.workflowId, stageId: r.stageId });
    }
    if (needsType && doc.entityType === 'EMPLOYEE') {
      const a = await tx.employeeWorkflowAssignment.findFirst({ // @tenant-reviewed: phase3-revert-impact (owner + tenant filtered)
        where: { employeeId: doc.entityId, status: { in: ['ACTIVE', 'COMPLETED'] }, AND: [inTenant] },
        select: { workflowId: true, status: true },
      });
      if (a) {
        const stages = await tx.workflowStage.findMany({ // @tenant-reviewed: phase3-revert-impact (stages of the owner's assignment)
          where: {
            workflowId: a.workflowId, ...needsType,
            ...(a.status === 'COMPLETED' ? {} : { employeeStageApprovals: { some: { employeeId: doc.entityId } } }),
          },
          select: { id: true },
        });
        for (const st of stages) out.push({ source: 'EMPLOYEE_WORKFLOW', workflowId: a.workflowId, stageId: st.id });
      }
    }
    if (typeName || typeId) {
      // Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): a template with stable references
      // requires the type BY ID; a template without references by its name list.
      const refTpl = typeId
        ? await tx.documentRequirementRef.findMany({ where: { sourceKind: 'STAGE_TEMPLATE', documentTypeId: typeId }, select: { sourceId: true } }) // @tenant-reviewed: phase6-document-type-refs (global templates)
        : [];
      const byName = typeName
        ? await tx.stageTemplate.findMany({ where: { requirementsDocuments: { has: typeName }, requirementRefs: { none: {} } }, select: { id: true, order: true } }) // @tenant-reviewed: phase2-revert-flag (global templates)
        : [];
      const byRef = refTpl.length
        ? await tx.stageTemplate.findMany({ where: { id: { in: refTpl.map((r: any) => r.sourceId) } }, select: { id: true, order: true } }) // @tenant-reviewed: phase6-document-type-refs (global templates)
        : [];
      const templates = [...new Map([...byName, ...byRef].map((t: any) => [t.id, t])).values()];
      if (templates.length && doc.entityType === 'EMPLOYEE') {
        const done = await tx.employeeStage.findMany({ // @tenant-reviewed: phase2-revert-flag (owner gated by the policy)
          where: { employeeId: doc.entityId, stageId: { in: templates.map((x: any) => x.id) }, status: 'COMPLETED' },
          select: { stageId: true },
        });
        for (const d of done) out.push({ source: 'LEGACY_STAGE', workflowId: null, stageId: d.stageId });
      } else if (templates.length && doc.entityType === 'APPLICANT') {
        const a = await tx.applicant.findUnique({ where: { id: doc.entityId }, select: { currentWorkflowStage: { select: { order: true } } } }); // @tenant-reviewed: phase2-revert-flag (owner gated by the policy)
        const cur = a?.currentWorkflowStage?.order;
        if (typeof cur === 'number') for (const t of templates) if (t.order < cur) out.push({ source: 'LEGACY_STAGE', workflowId: null, stageId: t.id });
      }
    }
    return out;
  }

  // ── Renew a document ───────────────────────────────────────────────────────
  /**
   * Renewal creates a NEW Document record that:
   *  - shares entityId, entityType, documentTypeId with the original
   *  - sets renewedFromId = originalDoc.id
   *  - receives its own new business docId (next sequence number)
   *  - starts with PENDING status
   * The original document is NOT modified (history is preserved).
   * A file must be re-uploaded via a separate upload call if needed,
   * or pass existingFileUrl to reuse the file temporarily.
   */
  async renew(
    originalId: string,
    dto: RenewDocumentDto,
    file: Express.Multer.File | undefined,
    caller: DocumentCaller,
  ) {
    const renewedById = this.requireUser(caller).userId;
    // Phase 1.1-B (SEC-05) — authorise BEFORE the new file reaches storage;
    // re-authorised under lock in the transaction below.
    await this.access.authorize(caller, originalId, 'renew');

    // Renewal now requires a new file — the whole point is to replace the
    // expiring/expired document with the fresh copy.
    if (!file) {
      throw new BadRequestException({ code: 'DOCUMENT.RENEWAL_FILE_REQUIRED', message: 'A new document file is required to renew.' });
    }

    const pre: any = await this.legacyPrisma.document.findUnique({
      where: { id: originalId }, select: { entityType: true, entityId: true, documentType: { select: { name: true } } },
    });
    const safeDocType = this.sanitize(pre?.documentType?.name) || 'Others';
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `documents/${pre.entityType}/${pre.entityId}/${safeDocType}`,
      contentType: file.mimetype,
      originalName: decodeUploadFilename(file.originalname),
      inline: file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/'),
    });
    const fileUrl  = upload.url;
    const mimeType = file.mimetype;
    const fileSize = file.size;

    let original: any;
    let alreadyArchived = false;
    const renewed = await this.access.withLockedDocument(caller, originalId, 'renew', async (tx, facts, owner) => {
      original = await tx.document.findUnique({ where: { id: originalId } });
      alreadyArchived = !!original.archivedAt;
      const docId = await this.documentIdService.generate(
        original.entityId, original.entityType as string, original.documentTypeId, tx,
      );
      const created = await tx.document.create({
        data: {
          docId,
          name:           dto.name ?? `${original.name} (Renewal)`,
          documentTypeId: original.documentTypeId,
          entityType:     original.entityType,
          entityId:       original.entityId,
          fileUrl, mimeType, fileSize,
          status:         'PENDING',
          issueDate:      dto.issueDate      ? new Date(dto.issueDate)  : undefined,
          expiryDate:     dto.expiryDate     ? new Date(dto.expiryDate) : undefined,
          issuer:         dto.issuer         ?? original.issuer,
          issueCountry:   dto.issueCountry   ?? original.issueCountry,
          documentNumber: dto.documentNumber ?? original.documentNumber,
          notes:          dto.notes,
          renewedFromId:  originalId,
          uploadedById:   renewedById,
          // Owner-authoritative tenant (SEC-13): renewals no longer write NULL.
          tenantId:       owner.tenantId ?? facts.tenantId ?? null,
        },
        include: this.docInclude,
      });
      // Auto-archive the superseded original in the same transaction.
      if (!alreadyArchived) {
        const archivedAt = new Date();
        const ar = await tx.document.updateMany({
          where: { id: originalId, archivedAt: null, deletedAt: null },
          data: { archivedAt, archivedBy: renewedById },
        });
        if (ar.count === 1) await this.closeArchivedDocumentAlerts(tx, originalId, renewedById, archivedAt, 'renewed');
      }
      // Phase 5 (TW-023): a mute ends with the renewal — the new document is
      // never muted, and the original's mute is cleared (audited; the
      // earlier mute stays in the audit history).
      if (original.notificationsMutedAt) {
        await tx.document.update({
          where: { id: originalId },
          data: { notificationsMutedAt: null, notificationsMutedById: null, notificationsMuteReason: null },
        });
        await tx.auditLog.create({ // @tenant-reviewed: phase5-mute-audit (document owner tenant)
          data: {
            userId: renewedById ?? null, action: 'DOCUMENT_NOTIFICATIONS_UNMUTED', entity: 'Document', entityId: originalId,
            changes: { cause: 'RENEWED', renewedBy: created.id, previous: { mutedAt: original.notificationsMutedAt.toISOString(), mutedById: original.notificationsMutedById ?? null, reason: original.notificationsMuteReason ?? null } } as any,
            ...((owner?.tenantId ?? facts.tenantId) ? { tenantId: owner?.tenantId ?? facts.tenantId } : {}),
          },
        });
      }
      return created;
    });

    // @tenant-reviewed: phase230-audit-log-pilot
    await this.tenantAuditLog.write({
      userId: renewedById,
      action: 'RENEW_DOCUMENT',
      entity: 'Document',
      entityId: renewed.id,
      changes: { renewedFromId: originalId, originalDocId: (original as any).docId, newDocId: renewed.docId, archivedOriginal: !alreadyArchived },
    });
    if (!alreadyArchived) {
      await this.tenantAuditLog.write({
        userId: renewedById, action: 'ARCHIVE_DOCUMENT', entity: 'Document', entityId: originalId,
        changes: { reason: 'auto-archived on renewal', supersededBy: renewed.docId },
      }).catch(() => undefined);
    }

    // Spec §4.11 — Documents & Compliance: notify the original
    // uploader + the doc-roles group that a renewal has been filed.
    // Points to the new (renewed) document so the View link in the
    // bell-icon dropdown opens the replacement.
    this.notifications.notifyUploaderAndRoles(
      (original as any).uploadedById ?? '',
      DOC_NOTIFY_ROLES,
      NOTIF_EVENTS.DOCUMENT_RENEWED,
      'Document Renewed',
      `Document "${(original as any).name}" was renewed (new ${renewed.docId}).`,
      original.entityType as string,
      original.entityId,
      {
        titleKey: 'events.documentRenewed.title',
        messageKey: 'events.documentRenewed.body',
        params: {
          documentName: (original as any).name,
          newDocId: renewed.docId,
        },
      },
    ).catch(e => this.logger.error('Doc renewal notification error:', e));

    return renewed;
  }

  // ── Archive / Unarchive (manual "No longer valid") ─────────────────────────
  //
  // Distinct from delete: the document stays fully stored and viewable in
  // history, it just drops out of the active/highlighted set (lists,
  // compliance counts, expiry reminders, digest). Manual by design — an
  // expired-but-not-yet-replaced document (e.g. awaiting a new TRC) stays
  // active until the operator archives it.

  /**
   * Phase 3 (TW-008, BD-23) — archive / restore are a reversible lifecycle
   * state, distinct from soft delete (recycle bin), permanent database
   * deletion and physical storage destruction (none of which happen here:
   * the stored object, id, owner, verification data and metadata are kept).
   * The state change and its audit row are written in ONE transaction
   * under the document's row lock: actor, owner tenant, document id,
   * operation, previous and new state, timestamp.
   */
  /**
   * Phase 5 (BD-38): an archived document raises no notifications. In the
   * archiving transaction its OPEN / ACKNOWLEDGED compliance alerts are
   * RESOLVED with a note (rows kept: history preserved) and its PENDING
   * expiry e-mails are CANCELLED (rows kept). Queued rows of any other kind
   * are re-checked by the e-mail worker before delivery.
   */
  private async closeArchivedDocumentAlerts(
    tx: Prisma.TransactionClient, id: string, actorId: string | undefined | null, at: Date, cause: 'archived' | 'renewed',
  ) {
    await tx.complianceAlert.updateMany({ // @tenant-reviewed: phase5-archive-alerts (alerts of this authorized, locked document)
      where: { documentId: id, status: { in: ['OPEN', 'ACKNOWLEDGED'] as any } },
      data: { status: 'RESOLVED' as any, resolvedAt: at, resolvedById: actorId ?? null, notes: cause === 'renewed' ? 'Document renewed and archived' : 'Document archived' },
    });
    await tx.$executeRawUnsafe(
      `UPDATE "notification_email_outbox" SET "status" = 'CANCELLED', "lastError" = $2
        WHERE "documentId" = $1 AND "status" = 'PENDING' AND ("eventClass" = 'EXPIRY' OR "eventType" IN ('DOCUMENT_EXPIRING_SOON','DOCUMENT_EXPIRED'))`,
      id, `document ${cause}`,
    );
  }

  private async writeArchiveAudit(
    tx: Prisma.TransactionClient, actorId: string | undefined, id: string,
    operation: 'ARCHIVE' | 'UNARCHIVE', doc: any, ownerTenantId: string | null, at: Date,
  ) {
    await tx.auditLog.create({ // @tenant-reviewed: phase3-archive-audit (document owner tenant)
      data: {
        userId: actorId ?? null,
        action: operation === 'ARCHIVE' ? 'ARCHIVE_DOCUMENT' : 'UNARCHIVE_DOCUMENT',
        entity: 'Document',
        entityId: id,
        changes: {
          operation,
          docId: doc.docId ?? null,
          name: doc.name ?? null,
          ownerType: doc.entityType ?? null,
          ownerId: doc.entityId ?? null,
          previousState: { archived: !!doc.archivedAt, archivedAt: doc.archivedAt ? new Date(doc.archivedAt).toISOString() : null, archivedBy: doc.archivedBy ?? null },
          newState: operation === 'ARCHIVE'
            ? { archived: true, archivedAt: at.toISOString(), archivedBy: actorId ?? null }
            : { archived: false, archivedAt: null, archivedBy: null },
          at: at.toISOString(),
        } as any,
        ...(ownerTenantId ? { tenantId: ownerTenantId } : {}),
      },
    });
  }

  async archive(id: string, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const res = await this.access.withLockedDocument(caller, id, 'archive', async (tx, _facts, owner) => {
      const doc: any = await tx.document.findUnique({
        where: { id }, select: { docId: true, name: true, archivedAt: true, archivedBy: true, entityType: true, entityId: true, tenantId: true },
      });
      if (doc.archivedAt) return { doc, changed: false };
      const at = new Date();
      const r = await tx.document.updateMany({
        where: { id, archivedAt: null, deletedAt: null },
        data: { archivedAt: at, archivedBy: actorId ?? null },
      });
      if (r.count !== 1) return { doc, changed: false };
      await this.closeArchivedDocumentAlerts(tx, id, actorId, at, 'archived');
      await this.writeArchiveAudit(tx, actorId, id, 'ARCHIVE', doc, owner?.tenantId ?? doc.tenantId ?? null, at);
      return { doc, changed: true };
    });
    if (!res.changed) return { message: 'Document already archived', id, changed: false };
    return { message: 'Document archived', id, changed: true };
  }

  /**
   * Phase 5 (TW-023, BD-38) — mute the expiry reminders of ONE document.
   * Same capability as editing the document ('update': System Admin / HR
   * Manager / Compliance Officer or documents:update, in the document
   * owner's tenant), decided under the document row lock. A reason
   * (1–500 characters) is mandatory and audited. Archived or deleted
   * documents cannot be muted (they raise no reminders anyway).
   *
   * Effect, in the same transaction:
   *   - expiry reminders (in-app scan, digest row, expiry emails) stop for
   *     this document;
   *   - its PENDING expiry emails in the outbox are CANCELLED (kept);
   *   - notifications already delivered are left untouched;
   *   - the document stays in counters, compliance alerts and compliance
   *     reports (BD-38: muting is not hiding).
   * Unmute restores reminders from the next scan.
   */
  async muteNotifications(id: string, reason: string, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const text = String(reason ?? '').trim();
    if (!text || text.length > 500) {
      throw new BadRequestException({ code: 'DOCUMENT.MUTE_REASON_REQUIRED', message: 'A reason (1 to 500 characters) is required to mute notifications for a document.' });
    }
    return this.access.withLockedDocument(caller, id, 'update', async (tx, _facts, owner) => {
      const doc: any = await tx.document.findUnique({
        where: { id }, select: { docId: true, name: true, archivedAt: true, deletedAt: true, tenantId: true, notificationsMutedAt: true, notificationsMuteReason: true },
      });
      if (doc.archivedAt || doc.deletedAt) {
        throw new ConflictException({ code: 'DOCUMENT.MUTE_NOT_ACTIVE', message: 'Only an active document can be muted; archived and deleted documents raise no reminders.' });
      }
      const at = new Date();
      await tx.document.update({ where: { id }, data: { notificationsMutedAt: at, notificationsMutedById: actorId ?? null, notificationsMuteReason: text } });
      // BD-38: a muted document stays in counters and compliance reports —
      // its compliance alerts are NOT closed (they are compliance records,
      // not notifications); only the reminders stop.
      const openAlerts = await tx.complianceAlert.count({ // @tenant-reviewed: phase5-mute (alerts of this authorized, locked document)
        where: { documentId: id, status: { in: ['OPEN', 'ACKNOWLEDGED'] as any } },
      });
      const outbox = await tx.$executeRawUnsafe(
        `UPDATE "notification_email_outbox" SET "status" = 'CANCELLED', "lastError" = 'document notifications muted'
          WHERE "documentId" = $1 AND "status" = 'PENDING' AND ("eventClass" = 'EXPIRY' OR "eventType" IN ('DOCUMENT_EXPIRING_SOON','DOCUMENT_EXPIRED'))`,
        id,
      );
      const tenantId = owner?.tenantId ?? doc.tenantId ?? null;
      await tx.auditLog.create({ // @tenant-reviewed: phase5-mute-audit (document owner tenant)
        data: {
          userId: actorId ?? null, action: 'DOCUMENT_NOTIFICATIONS_MUTED', entity: 'Document', entityId: id,
          changes: {
            docId: doc.docId ?? null, reason: text, at: at.toISOString(),
            previous: doc.notificationsMutedAt ? { mutedAt: new Date(doc.notificationsMutedAt).toISOString(), reason: doc.notificationsMuteReason ?? null } : null,
            openAlertsKept: openAlerts, pendingEmailsCancelled: outbox,
          } as any,
          ...(tenantId ? { tenantId } : {}),
        },
      });
      return { id, muted: true, mutedAt: at.toISOString(), reason: text, openAlertsKept: openAlerts, pendingEmailsCancelled: outbox };
    });
  }

  /** Phase 5 (TW-023): lift the mute (same capability, audited; reminders resume from the next scan). */
  async unmuteNotifications(id: string, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    return this.access.withLockedDocument(caller, id, 'update', async (tx, _facts, owner) => {
      const doc: any = await tx.document.findUnique({
        where: { id }, select: { docId: true, tenantId: true, notificationsMutedAt: true, notificationsMutedById: true, notificationsMuteReason: true },
      });
      if (!doc.notificationsMutedAt) return { id, muted: false, changed: false };
      await tx.document.update({ where: { id }, data: { notificationsMutedAt: null, notificationsMutedById: null, notificationsMuteReason: null } });
      const tenantId = owner?.tenantId ?? doc.tenantId ?? null;
      await tx.auditLog.create({ // @tenant-reviewed: phase5-mute-audit (document owner tenant)
        data: {
          userId: actorId ?? null, action: 'DOCUMENT_NOTIFICATIONS_UNMUTED', entity: 'Document', entityId: id,
          changes: { cause: 'MANUAL', docId: doc.docId ?? null, previous: { mutedAt: new Date(doc.notificationsMutedAt).toISOString(), mutedById: doc.notificationsMutedById ?? null, reason: doc.notificationsMuteReason ?? null } } as any,
          ...(tenantId ? { tenantId } : {}),
        },
      });
      return { id, muted: false, changed: true };
    });
  }

  async unarchive(id: string, caller: DocumentCaller) {
    const actorId = actorIdOf(caller);
    const res = await this.access.withLockedDocument(caller, id, 'unarchive', async (tx, _facts, owner) => {
      const doc: any = await tx.document.findUnique({
        where: { id }, select: { docId: true, name: true, archivedAt: true, archivedBy: true, entityType: true, entityId: true, tenantId: true, renewedFromId: true },
      });
      if (!doc.archivedAt) return { doc, changed: false };
      // Renewal chain: a document superseded by a live renewal cannot be
      // restored — two active documents of one chain would be ambiguous
      // (which one is current?). The successor is never re-archived or
      // changed here; the operator archives it first if the original is
      // really the valid one again.
      const successor = await tx.document.findFirst({
        where: { renewedFromId: id, deletedAt: null, archivedAt: null }, select: { id: true },
      });
      const predecessor = !successor && doc.renewedFromId
        ? await tx.document.findFirst({ where: { id: doc.renewedFromId, deletedAt: null, archivedAt: null }, select: { id: true } })
        : null;
      if (successor || predecessor) {
        throw new ConflictException({
          code: 'DOCUMENT.RESTORE_SUPERSEDED',
          message: 'Another document of this renewal chain is active; archive it first to restore this document',
          params: { activeChainDocumentId: (successor ?? predecessor)!.id, relation: successor ? 'RENEWAL' : 'ORIGINAL' },
        });
      }
      const at = new Date();
      const r = await tx.document.updateMany({
        where: { id, archivedAt: { not: null }, deletedAt: null },
        data: { archivedAt: null, archivedBy: null },
      });
      if (r.count !== 1) return { doc, changed: false };
      await this.writeArchiveAudit(tx, actorId, id, 'UNARCHIVE', doc, owner?.tenantId ?? doc.tenantId ?? null, at);
      return { doc, changed: true };
    });
    if (!res.changed) return { message: 'Document is not archived', id, changed: false };
    return { message: 'Document restored to active', id, changed: true };
  }

  // ── Delete (soft) ──────────────────────────────────────────────────────────

  async remove(id: string, caller: DocumentCaller) {
    const deletedById = actorIdOf(caller);
    const doc: any = await this.access.withLockedDocument(caller, id, 'delete', async (tx) => {
      const doc = await tx.document.findUnique({ where: { id }, select: { docId: true, name: true } });
      const r = await tx.document.updateMany({
        where: { id, deletedAt: null },
        data: { deletedAt: new Date(), deletedBy: deletedById ?? null },
      });
      if (r.count !== 1) throw DocumentAccessPolicy.notFound(id);
      return doc;
    });
    if (deletedById) {
      // @tenant-reviewed: phase230-audit-log-pilot
      await this.tenantAuditLog.write({
        userId: deletedById,
        action: 'DELETE',
        entity: 'Document',
        entityId: id,
        changes: { docId: doc.docId, name: doc.name },
      });
    }
    return { message: 'Document deleted' };
  }

  // ── Phase 1.1-C (REV-031): bulk ZIP resource limits ─────────────────────
  //
  // The archive is built in memory, so every
  // dimension that drives memory and time is bounded and configurable:
  //   DOCUMENT_BULK_MAX_FILES        files per request       (default 500, = DTO max)
  //   DOCUMENT_BULK_MAX_FILE_BYTES   bytes per file          (default 25 MiB)
  //   DOCUMENT_BULK_MAX_TOTAL_BYTES  uncompressed bytes total (default 100 MiB)
  //   DOCUMENT_BULK_TIMEOUT_MS       wall time per request   (default 120 s)
  //   DOCUMENT_BULK_MAX_CONCURRENT   archives per instance   (default 2)
  //                                  and 1 per user at a time
  // Budget for source buffers, compressed chunks and the final output buffer.
  // Sizes are pre-checked from the stored `fileSize` before any storage read
  // and enforced again on the bytes actually read. A cancelled request
  // (client disconnect) stops between files; nothing is written to disk, so
  // there is nothing to clean up beyond releasing the buffers.
  //
  // Phase 1.2 (REV-036) — known limits, documented rather than changed:
  //   * BUFFERED: the archive is assembled in memory and sent when
  //     complete (no streaming); an in-flight storage read is not aborted
  //     on cancellation, only the next one is prevented.
  //   * PER INSTANCE: the concurrency counters are process-local. With N
  //     API instances the effective cap is N × MAX_CONCURRENT archives and
  //     a user may hold one archive per instance. A cluster-wide limit
  //     needs shared state (not introduced: no new dependency/schema).
  //   * Authorisation is decided twice: for every id before any read, and
  //     again for each document immediately before its bytes are read
  //     (revocation, deletion, owner/tenant moves and replaced files during
  //     the build are honoured). The window left is the single storage
  //     read itself.
  static bulkLimits() {
    const num = (v: string | undefined, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
    return {
      maxFiles: Math.min(num(process.env.DOCUMENT_BULK_MAX_FILES, 500), 500),
      maxFileBytes: num(process.env.DOCUMENT_BULK_MAX_FILE_BYTES, 25 * 1024 * 1024),
      maxTotalBytes: num(process.env.DOCUMENT_BULK_MAX_TOTAL_BYTES, 100 * 1024 * 1024),
      timeoutMs: num(process.env.DOCUMENT_BULK_TIMEOUT_MS, 120_000),
      maxConcurrent: num(process.env.DOCUMENT_BULK_MAX_CONCURRENT, 2),
    };
  }

  private static bulkActive = 0;
  private static bulkActiveUsers = new Set<string>();

  private static bulkError(status: 413 | 429 | 503 | 499, code: string, message: string, params?: Record<string, unknown>): HttpException {
    return new HttpException({ statusCode: status, code, message, ...(params ? { params } : {}) }, status);
  }

  async createBulkDownloadArchive(ids: string[], caller: DocumentCaller, signal?: AbortSignal, onCount?: (count: number) => void): Promise<Buffer> {
    const limits = DocumentsService.bulkLimits();
    const unique = [...new Set(ids)];
    if (unique.length > limits.maxFiles) {
      throw DocumentsService.bulkError(413, 'DOCUMENT.BULK_TOO_MANY_FILES', `At most ${limits.maxFiles} documents per archive`, { max: limits.maxFiles });
    }
    const userKey = caller.kind === 'user' ? caller.userId : `internal:${caller.purpose}`;
    if (DocumentsService.bulkActive >= limits.maxConcurrent || DocumentsService.bulkActiveUsers.has(userKey)) {
      throw DocumentsService.bulkError(429, 'DOCUMENT.BULK_BUSY', 'Another archive is being prepared; try again shortly');
    }
    DocumentsService.bulkActive++;
    DocumentsService.bulkActiveUsers.add(userKey);
    const deadline = Date.now() + limits.timeoutMs;
    const checkpoint = () => {
      if (signal?.aborted) throw DocumentsService.bulkError(499, 'DOCUMENT.BULK_CANCELLED', 'Archive request cancelled');
      if (Date.now() > deadline) throw DocumentsService.bulkError(503, 'DOCUMENT.BULK_TIMEOUT', 'The archive took too long to prepare; select fewer documents');
    };
    try {
      // Phase 1.1-B — every id goes through the same decision as the single
      // file proxy; ids the caller may not read are dropped BEFORE any
      // storage read (same "silently skipped" contract as before).
      const allowed: string[] = [];
      for (const id of unique) {
        checkpoint();
        try { await this.access.authorize(caller, id, 'download'); allowed.push(id); }
        catch (err) { if (!(err instanceof NotFoundException)) throw err; }
      }
      const docs = allowed.length ? await this.legacyPrisma.document.findMany({
        where: { id: { in: allowed }, deletedAt: null },
        include: { documentType: { select: { name: true } } },
      }) : [];
      // Pre-check from stored sizes before reading anything.
      const declared = docs.reduce((n, d) => n + Math.max(0, Number((d as any).fileSize) || 0), 0);
      if (declared > limits.maxTotalBytes) {
        throw DocumentsService.bulkError(413, 'DOCUMENT.BULK_TOO_LARGE', 'The selected documents exceed the archive size limit', { maxBytes: limits.maxTotalBytes });
      }
      if (docs.some((d) => (Number((d as any).fileSize) || 0) > limits.maxFileBytes)) {
        throw DocumentsService.bulkError(413, 'DOCUMENT.BULK_FILE_TOO_LARGE', 'A selected document exceeds the per-file archive limit', { maxBytes: limits.maxFileBytes });
      }
      const entityIds = [...new Set(docs.map(d => d.entityId))];
      const nameMap: Record<string, string> = {};
      await Promise.all(entityIds.map(async (eid) => {
        const d = docs.find(x => x.entityId === eid)!;
        nameMap[eid] = this.sanitize(await this.resolveEntityName(d.entityType as string, eid) || d.entityType);
      }));

      const zip = new JSZip();
      const usedPaths = new Set<string>();
      let total = 0;
      for (const doc of docs) {
        checkpoint();
        // Phase 1.2 (REV-036): re-decide IMMEDIATELY before this document's
        // bytes are read. The archive is built over many seconds; a document
        // deleted, moved to another owner or tenant, or whose caller lost the
        // capability (membership suspended, role changed) since the first
        // pass is skipped — same "silently skipped" contract as the first
        // pass. The locator is re-read with the decision so a replaced file
        // is never served from a stale row.
        let locator: string | null = null;
        try {
          await this.access.authorize(caller, doc.id, 'download');
          const fresh = await this.legacyPrisma.document.findFirst({ // @tenant-reviewed: rev036-revalidated-by-policy
            where: { id: doc.id, deletedAt: null, entityType: doc.entityType, entityId: doc.entityId },
            select: { fileUrl: true },
          });
          locator = fresh?.fileUrl ?? null;
        } catch (err) {
          if (!(err instanceof NotFoundException) && !(err instanceof ForbiddenException)) throw err;
        }
        if (!locator) {
          this.logger.warn(`bulk archive: document ${doc.id} skipped (no longer authorised or available)`);
          continue;
        }
        checkpoint();
        let content: Buffer;
        try {
          content = await this.storage.readStoredFile(locator, {
            maxBytes: limits.maxFileBytes,
            timeoutMs: Math.max(1_000, Math.min(20_000, deadline - Date.now())),
          });
        } catch (err) {
          if (err instanceof StoredFileUnavailableError) {
            if (err.reason === 'too-large') {
              throw DocumentsService.bulkError(413, 'DOCUMENT.BULK_FILE_TOO_LARGE', 'A selected document exceeds the per-file archive limit', { maxBytes: limits.maxFileBytes });
            }
            this.logger.warn(`bulk archive: document ${doc.id} skipped (${err.reason})`);
            continue;
          }
          throw err;
        }
        total += content.length;
        if (total > limits.maxTotalBytes) {
          throw DocumentsService.bulkError(413, 'DOCUMENT.BULK_TOO_LARGE', 'The selected documents exceed the archive size limit', { maxBytes: limits.maxTotalBytes });
        }
        const entityFolder = nameMap[doc.entityId] || 'Unknown';
        const typeFolder   = this.sanitize((doc as any).documentType?.name || 'Documents') || 'Documents';
        const fileName     = documentDownloadName({ id: doc.id, fileUrl: locator, mimeType: doc.mimeType }, content);
        const ext          = fileName.slice(fileName.lastIndexOf('.'));
        const title        = doc.name.toLowerCase().endsWith(ext) ? doc.name.slice(0, -ext.length) : doc.name;
        const baseName     = this.sanitize(doc.docId || title) || 'document';
        let entryPath      = `${entityFolder}/${typeFolder}/${baseName}${ext}`;
        if (usedPaths.has(entryPath)) {
          let counter = 2;
          while (usedPaths.has(`${entityFolder}/${typeFolder}/${baseName}_${counter}${ext}`)) counter++;
          entryPath = `${entityFolder}/${typeFolder}/${baseName}_${counter}${ext}`;
        }
        usedPaths.add(entryPath);
        zip.file(entryPath, content, { createFolders: false });
      }
      checkpoint();
      // Keep the concurrency slot until compression finishes or fails.
      const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      checkpoint();
      onCount?.(usedPaths.size);
      return archive;
    } finally {
      DocumentsService.bulkActive--;
      DocumentsService.bulkActiveUsers.delete(userKey);
    }
  }

  // ── Expiring documents ─────────────────────────────────────────────────────

  async getExpiringDocuments(days: number, caller: DocumentCaller) {
    const n = Math.min(Math.max(Math.trunc(Number(days) || 30), 1), 3650);
    const t = this.scope().tenantWhere();
    // Phase 1.1-B (SEC-07) — was unscoped with the pilot off.
    const scope = await this.access.listScope(caller);
    const deletedOwnerDocs = await this.deletedOwnerDocumentIds();
    return this.prisma.document.findMany({
      where: {
        deletedAt: null, archivedAt: null, status: { notIn: ['REJECTED'] }, ...t,
        // Phase 2 (BD-22): expiry date today … today + n (Bratislava);
        // documents of a deleted owner are excluded, as in the list.
        AND: [scope, expiringSoonWhere(new Date(), n), ...(deletedOwnerDocs.length ? [{ id: { notIn: deletedOwnerDocs } }] : [])],
      },
      include: this.docInclude,
      orderBy: { expiryDate: 'asc' },
    });
  }

  // ── Document-type permission CRUD (for Settings module) ────────────────────

  async getDocTypePermissions(documentTypeId: string) {
    return this.prisma.documentTypePermission.findMany({ // @tenant-reviewed: phase220-global
      where: { documentTypeId },
      include: { role: { select: { id: true, name: true } } },
    });
  }

  async upsertDocTypePermission(
    documentTypeId: string,
    roleId: string,
    perms: Partial<{ canUpload: boolean; canView: boolean; canEdit: boolean; canDelete: boolean; canRenew: boolean }>,
  ) {
    // Phase 1.1-B (SEC-21 document paths): unknown ids answer 404 instead of
    // surfacing a foreign-key error as HTTP 500. Global config: no tenant.
    const [type, role] = await Promise.all([
      this.legacyPrisma.documentType.findFirst({ where: { id: documentTypeId, deletedAt: null }, select: { id: true } }),
      this.legacyPrisma.role.findUnique({ where: { id: roleId }, select: { id: true } }),
    ]);
    if (!type) throw new NotFoundException({ code: 'DOCUMENT.TYPE_NOT_FOUND', message: 'Document type not found', params: { documentTypeId } });
    if (!role) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Role not found', params: { roleId } });
    return this.legacyPrisma.documentTypePermission.upsert({ // @tenant-reviewed: phase220-excluded-mutation
      where: { documentTypeId_roleId: { documentTypeId, roleId } },
      create: { documentTypeId, roleId, ...perms },
      update: perms,
    });
  }

  // ── Private: auto-complete workflow stage ──────────────────────────────────

  private async checkAndAutoCompleteStage(entityType: string, entityId: string, actorId: string) {
    let currentStageId: string | null = null;
    let person: any = null;
    if (entityType === 'EMPLOYEE') {
      const s = await this.legacyPrisma.employeeStage.findFirst({ where: { employeeId: entityId, status: 'IN_PROGRESS' } }); // @tenant-reviewed: phase220-excluded-mutation
      currentStageId = s?.stageId ?? null;
      person = await this.legacyPrisma.employee.findUnique({ where: { id: entityId }, select: { jobTypeId: true, tenantId: true, agency: { select: { tenantId: true } } } }); // @tenant-reviewed: phase4-required-docs (owner of the verified document)
    } else if (entityType === 'APPLICANT') {
      const a = await this.legacyPrisma.applicant.findUnique({ where: { id: entityId, deletedAt: null }, select: { currentWorkflowStageId: true, jobTypeId: true, jobAdId: true, tenantId: true, agency: { select: { tenantId: true } } } }); // @tenant-reviewed: phase220-excluded-mutation
      currentStageId = a?.currentWorkflowStageId ?? null;
      person = a;
    }
    if (!currentStageId || !person) return;

    const stage = await this.legacyPrisma.stageTemplate.findUnique({ where: { id: currentStageId }, select: { id: true, order: true, requirementsDocuments: true, requirementsApprovals: true, requirementsActions: true } }); // @tenant-reviewed: phase220-excluded-mutation
    // Phase 6: a template's requirements may be stable references (by id).
    const refCount = stage ? await this.legacyPrisma.documentRequirementRef.count({ where: { sourceKind: 'STAGE_TEMPLATE', sourceId: stage.id } }) : 0; // @tenant-reviewed: phase6-document-type-refs (global template)
    if (!stage || (stage.requirementsDocuments.length === 0 && refCount === 0)) return;
    // Phase 4 (BD-31): an automatic transition never bypasses a mandatory
    // approval or action. Legacy stage templates have no approval record, so
    // a template that names approvals / actions is never auto-completed.
    if ((stage.requirementsApprovals ?? []).length > 0 || (stage.requirementsActions ?? []).length > 0) return;

    // Phase 4 (BD-20): the canonical resolver decides — template + job type +
    // job ad requirements, VERIFIED, owned, in tenant, not expired / archived
    // / deleted. PENDING or procurement never satisfies.
    const subject = {
      kind: entityType as 'APPLICANT' | 'EMPLOYEE', id: entityId,
      tenantId: person.tenantId ?? person.agency?.tenantId ?? null,
      jobTypeId: person.jobTypeId ?? null, jobAdId: person.jobAdId ?? null, stageTemplateId: stage.id,
    };
    const resolved = (await resolveRequiredDocuments(this.legacyPrisma, [subject])).get(subjectKey(subject));
    if (!resolved || !resolved.complete) return;

    const nextStage = await this.legacyPrisma.stageTemplate.findFirst({ where: { order: { gt: stage.order }, isActive: true }, orderBy: { order: 'asc' } }); // @tenant-reviewed: phase220-excluded-mutation

    if (entityType === 'EMPLOYEE') {
      await this.legacyPrisma.employeeStage.updateMany({ where: { employeeId: entityId, stageId: currentStageId, status: 'IN_PROGRESS' }, data: { status: 'COMPLETED', completedAt: new Date() } }); // @tenant-reviewed: phase220-excluded-mutation
      if (nextStage) {
        await this.legacyPrisma.employeeStage.upsert({ // @tenant-reviewed: phase220-excluded-mutation
          where: { employeeId_stageId: { employeeId: entityId, stageId: nextStage.id } },
          create: { employeeId: entityId, stageId: nextStage.id, status: 'IN_PROGRESS', startedAt: new Date() },
          update: { status: 'IN_PROGRESS', startedAt: new Date(), completedAt: null },
        });
      }
    } else {
      await this.legacyPrisma.applicant.update({ where: { id: entityId }, data: { currentWorkflowStageId: nextStage?.id ?? currentStageId } }); // @tenant-reviewed: phase220-excluded-mutation
    }

    // @tenant-reviewed: phase230-audit-log-pilot
    await this.tenantAuditLog.write({
      userId: actorId,
      action: 'WORKFLOW_STAGE_AUTO_COMPLETE',
      entity: entityType === 'EMPLOYEE' ? 'Employee' : 'Applicant',
      entityId,
      changes: { completedStageId: currentStageId, nextStageId: nextStage?.id ?? null },
    });
  }
}
