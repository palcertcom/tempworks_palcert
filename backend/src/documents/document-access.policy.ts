/**
 * Phase 1.1-B (SEC-02 / SEC-05 / SEC-07 / SEC-13 / SEC-14) — the ONE
 * document access policy.
 *
 * Every document path (list, search, KPIs, detail, file bytes, bulk ZIP,
 * upload, metadata edit, verify/reject, renew, archive/unarchive, soft
 * delete, recycle-bin restore / permanent delete, employee and candidate
 * document views, contract attachments, compliance views) decides access
 * here. Nothing is authorised because a caller was omitted: every entry
 * point takes a `DocumentCaller`, which is either a request principal
 * built from the authenticated user, or an explicit, named internal
 * principal.
 *
 * Rules (decide()):
 *   1. Lifecycle: live actions need `deletedAt IS NULL`; restore and
 *      permanent delete need a soft-deleted document.
 *   2. Attendance restriction: a caller without general document read
 *      access (only `attendance:read`) may read ATTENDANCE-linked files only.
 *   3. Tenant — the OWNER is authoritative (SEC-13). The effective tenant
 *      is the owning entity's tenant; only when the owner exists but has no
 *      tenant stamped does the document's own `tenantId` column count. A
 *      missing owner is never authorised for a non-platform caller.
 *      The effective tenant must equal the caller's SELECTED (session)
 *      tenant. A client-supplied tenant is never consulted.
 *      Unscoped legacy principals (no selected tenant; BD-45) only reach
 *      documents whose effective tenant is also NULL — never a tenant's data.
 *   4. Platform authority = a PlatformAdmin row (`agencyIsSystem`, resolved
 *      server-side per request). The "System Admin" role NAME is not platform
 *      authority on by-id paths (unchanged; BD-01 remains open for the list
 *      `?tenantId=` override, see listScope()).
 *   5. Explicit grants (EmployeeAgencyAccess) never widen document access
 *      across tenants (BD-10 remains open; current behaviour kept).
 *
 * Denials raise the same 404 a missing document raises, so the existence
 * of another tenant's document is not revealed.
 *
 * TOCTOU (3.6): withLockedDocument() re-reads the document FOR UPDATE and
 * its owner FOR SHARE inside one transaction, re-applies decide(), and
 * only then runs the mutation in the same transaction.
 */
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

export type DocumentAction =
  | 'read' | 'download' | 'update' | 'verify' | 'renew' | 'archive' | 'unarchive'
  | 'delete' | 'restore' | 'hard-delete' | 'link';

const DELETED_ONLY: ReadonlySet<DocumentAction> = new Set(['restore', 'hard-delete']);
const READ_ACTIONS: ReadonlySet<DocumentAction> = new Set(['read', 'download']);

export const OWNER_ENTITY_TYPES = ['EMPLOYEE', 'APPLICANT', 'AGENCY', 'USER', 'ATTENDANCE'] as const;

/** A request principal, derived only from the verified session. */
export interface DocumentPrincipal {
  readonly kind: 'user';
  readonly userId: string;
  readonly role: string;
  readonly agencyId: string | null;
  /** The session's selected tenant (null = unscoped legacy session, BD-45). */
  readonly selectedTenantId: string | null;
  /** PlatformAdmin row (server-resolved). */
  readonly platform: boolean;
  /** The raw request user, for helpers that still take it (list overrides). */
  readonly raw: Readonly<Record<string, any>>;
}

/** An explicit trusted internal caller (jobs, harness setup). Named so audits can see who used it. */
export interface InternalPrincipal {
  readonly kind: 'internal';
  readonly purpose: string;
}

export type DocumentCaller = DocumentPrincipal | InternalPrincipal;

export function documentPrincipal(user: any): DocumentPrincipal {
  const userId = (user?.id ?? '').toString().trim();
  if (!userId) {
    // Never authorise an anonymous or partially built caller.
    throw new UnauthorizedException({ code: 'AUTH.PRINCIPAL_REQUIRED', message: 'Authentication required' });
  }
  const tenant = (user?.tenantId ?? '').toString().trim();
  return Object.freeze({
    kind: 'user' as const,
    userId,
    role: (user?.role ?? '').toString().trim(),
    agencyId: user?.agencyId ?? null,
    selectedTenantId: tenant || null,
    platform: user?.agencyIsSystem === true,
    raw: user,
  });
}

export function internalDocumentPrincipal(purpose: string): InternalPrincipal {
  if (!purpose || !purpose.trim()) throw new Error('internal document principal needs a purpose');
  return Object.freeze({ kind: 'internal' as const, purpose: purpose.trim() });
}

export function actorIdOf(caller: DocumentCaller): string | undefined {
  return caller.kind === 'user' ? caller.userId : undefined;
}

/** Minimal document facts the policy decides on. */
export interface DocumentFacts {
  id: string;
  entityType: string;
  entityId: string;
  tenantId: string | null;
  deletedAt: Date | null;
}

/** Resolved owner of a document (or of an upload target). */
export interface OwnerFacts {
  exists: boolean;
  tenantId: string | null;
}

export type Decision =
  | { allowed: true }
  | { allowed: false; reason: 'not-found' | 'lifecycle' | 'attendance-only' | 'owner-missing' | 'tenant-mismatch' };

/** Owner-authoritative effective tenant (SEC-13). `undefined` = owner missing. */
export function effectiveTenant(doc: Pick<DocumentFacts, 'tenantId'>, owner: OwnerFacts): string | null | undefined {
  if (!owner.exists) return undefined;
  return owner.tenantId ?? doc.tenantId ?? null;
}

/**
 * Pure decision function. `generalRead` says whether the caller holds
 * general document read access (only relevant for read actions).
 */
export function decide(
  caller: DocumentCaller,
  doc: DocumentFacts | null,
  owner: OwnerFacts,
  action: DocumentAction,
  generalRead = true,
): Decision {
  if (!doc) return { allowed: false, reason: 'not-found' };
  const deleted = doc.deletedAt !== null && doc.deletedAt !== undefined;
  if (DELETED_ONLY.has(action) ? !deleted : deleted) return { allowed: false, reason: 'lifecycle' };
  if (caller.kind === 'internal') return { allowed: true };
  if (READ_ACTIONS.has(action) && !generalRead && doc.entityType !== 'ATTENDANCE') {
    return { allowed: false, reason: 'attendance-only' };
  }
  if (caller.platform) return { allowed: true };
  const eff = effectiveTenant(doc, owner);
  if (eff === undefined) return { allowed: false, reason: 'owner-missing' };
  return eff === caller.selectedTenantId ? { allowed: true } : { allowed: false, reason: 'tenant-mismatch' };
}

/** Decision for attaching a NEW document to an owner (upload, contract link target). */
export function decideAttach(caller: DocumentCaller, owner: OwnerFacts): boolean {
  if (!owner.exists) return false;
  if (caller.kind === 'internal' || caller.platform) return true;
  return (owner.tenantId ?? null) === caller.selectedTenantId;
}

const BUILTIN_DOC_ROLES = new Set(['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only']);

type Db = PrismaService | Prisma.TransactionClient;

export class DocumentAccessPolicy {
  constructor(private readonly prisma: PrismaService) {}

  static notFound(id: string): NotFoundException {
    return new NotFoundException({ code: 'DOCUMENT.NOT_FOUND', message: `Document ${id} not found`, params: { id } });
  }

  /** Same rule the read paths always used: built-in document role, or documents:read via role / agency override. */
  async hasGeneralDocumentRead(caller: DocumentCaller): Promise<boolean> {
    if (caller.kind === 'internal') return true;
    if (BUILTIN_DOC_ROLES.has(caller.role)) return true;
    const u = await this.prisma.user.findUnique({
      where: { id: caller.userId },
      select: { role: { select: { permissions: { select: { permission: { select: { name: true } } } } } } },
    });
    let allowed = (u?.role?.permissions ?? []).some((rp: any) => rp.permission?.name === 'documents:read');
    if (caller.agencyId) {
      const overrides = await this.prisma.agencyPermissionOverride.findMany({
        where: { agencyId: caller.agencyId, permission: 'documents:read' },
        select: { allow: true },
      });
      for (const o of overrides) allowed = o.allow;
    }
    return allowed;
  }

  /**
   * Owner lookup. With `lock`, the owner row is held FOR SHARE until the
   * surrounding transaction ends, so a concurrent tenant reassignment of
   * the owner cannot interleave between the decision and the mutation.
   */
  async ownerOf(db: Db, entityType: string, entityId: string, lock = false): Promise<OwnerFacts> {
    const share = lock ? Prisma.sql`FOR SHARE` : Prisma.empty;
    let rows: Array<{ t: string | null; t2?: string | null }> = [];
    switch (entityType) {
      case 'EMPLOYEE':
        rows = await db.$queryRaw(Prisma.sql`SELECT "tenantId" AS t FROM "employees" WHERE "id" = ${entityId} ${share}`);
        break;
      case 'APPLICANT':
        rows = await db.$queryRaw(Prisma.sql`SELECT "tenantId" AS t FROM "applicants" WHERE "id" = ${entityId} ${share}`);
        break;
      case 'AGENCY':
        rows = await db.$queryRaw(Prisma.sql`SELECT "tenantId" AS t FROM "agencies" WHERE "id" = ${entityId} ${share}`);
        break;
      case 'USER':
        rows = await db.$queryRaw(Prisma.sql`SELECT g."tenantId" AS t FROM "users" u LEFT JOIN "agencies" g ON g."id" = u."agencyId"
          WHERE u."id" = ${entityId} ${lock ? Prisma.sql`FOR SHARE OF u` : Prisma.empty}`);
        break;
      case 'ATTENDANCE':
        rows = await db.$queryRaw(Prisma.sql`SELECT r."tenantId" AS t, e."tenantId" AS t2 FROM "attendance_records" r
          LEFT JOIN "employees" e ON e."id" = r."employeeId" WHERE r."id" = ${entityId} ${lock ? Prisma.sql`FOR SHARE OF r` : Prisma.empty}`);
        break;
      default:
        return { exists: false, tenantId: null };
    }
    if (!rows.length) return { exists: false, tenantId: null };
    return { exists: true, tenantId: rows[0].t ?? rows[0].t2 ?? null };
  }

  private async factsOf(db: Db, id: string, lock: boolean): Promise<DocumentFacts | null> {
    const rows: DocumentFacts[] = await db.$queryRaw(Prisma.sql`SELECT "id", "entityType"::text AS "entityType", "entityId",
      "tenantId", "deletedAt" FROM "documents" WHERE "id" = ${id} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
    return rows[0] ?? null;
  }

  private raise(id: string, decision: Decision): never {
    if (decision.allowed) throw new Error('unreachable');
    throw DocumentAccessPolicy.notFound(id);
  }

  /**
   * Authorise `action` on document `id` (non-locking). Read paths use this;
   * mutations use withLockedDocument(). Lifecycle conflicts on restore /
   * permanent delete are reported only AFTER the tenant decision passed.
   */
  async authorize(caller: DocumentCaller, id: string, action: DocumentAction, db: Db = this.prisma): Promise<{ doc: DocumentFacts; owner: OwnerFacts }> {
    const doc = await this.factsOf(db, id, false);
    const owner = await this.check(db, caller, id, doc, action, false);
    return { doc: doc!, owner };
  }

  private async check(db: Db, caller: DocumentCaller, id: string, doc: DocumentFacts | null, action: DocumentAction, lock: boolean): Promise<OwnerFacts> {
    if (!doc) throw DocumentAccessPolicy.notFound(id);
    const owner = await this.ownerOf(db, doc.entityType, doc.entityId, lock);
    const generalRead = READ_ACTIONS.has(action) ? await this.hasGeneralDocumentRead(caller) : true;
    // Decide tenant/permission first with the lifecycle neutralised, so a
    // foreign document never answers with a lifecycle-specific error.
    const neutral = { ...doc, deletedAt: DELETED_ONLY.has(action) ? (doc.deletedAt ?? new Date(0)) : null };
    const access = decide(caller, neutral, owner, action, generalRead);
    if (!access.allowed) this.raise(id, access);
    const full = decide(caller, doc, owner, action, generalRead);
    if (!full.allowed) {
      if (DELETED_ONLY.has(action)) {
        throw new ConflictException({ code: 'DOCUMENT.NOT_DELETED', message: 'Only a soft-deleted document can be restored or permanently deleted', params: { id } });
      }
      this.raise(id, full);
    }
    return owner;
  }

  /**
   * Re-check and mutate atomically: the document row is locked FOR UPDATE,
   * the owner row FOR SHARE, decide() is applied to the locked state, and
   * `fn` runs in the same transaction.
   */
  async withLockedDocument<T>(
    caller: DocumentCaller, id: string, action: DocumentAction,
    fn: (tx: Prisma.TransactionClient, doc: DocumentFacts, owner: OwnerFacts) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const doc = await this.factsOf(tx, id, true);
      const owner = await this.check(tx, caller, id, doc, action, true);
      return fn(tx, doc!, owner);
    });
  }

  /** Upload / link target check (SEC-14). Throws 404 so foreign entities are not revealed. */
  async assertCanAttach(caller: DocumentCaller, entityType: string, entityId: string, db: Db = this.prisma, lock = false): Promise<OwnerFacts> {
    if (!(OWNER_ENTITY_TYPES as readonly string[]).includes(entityType)) {
      throw new BadRequestException({ code: 'DOCUMENT.ENTITY_TYPE_INVALID', message: `Invalid entityType ${entityType}` });
    }
    const owner = await this.ownerOf(db, entityType, entityId, lock);
    if (!decideAttach(caller, owner)) {
      throw new NotFoundException({ code: 'DOCUMENT.ENTITY_NOT_FOUND', message: `Entity ${entityId} not found`, params: { entityType, entityId } });
    }
    return owner;
  }

  /**
   * List scope (list, search, KPIs, expiring, compliance views, recycle bin).
   * Returns a Prisma `where` fragment for the Document model.
   *
   * - Non-platform: the selected tenant's documents only (the NULL-tenant
   *   legacy pool for an unscoped legacy principal), minus documents whose
   *   OWNER is missing or belongs to another tenant (owner-authoritative,
   *   SEC-13), so a list never shows a row the detail endpoint would deny.
   * - Platform: unchanged (session tenant when one is selected, otherwise
   *   all tenants; BD-05 open).
   * The `?tenantId=` list override of DocumentsService.findAll/getKpis is
   * decided BEFORE this by the existing isPlatformAuthority() helper, which
   * still counts the "System Admin" role NAME — unchanged and visible as
   * BD-01 (doc 22).
   */
  async listScope(caller: DocumentCaller): Promise<Record<string, any>> {
    if (caller.kind === 'internal') return {};
    const tenant = caller.selectedTenantId;
    if (caller.platform && !tenant) return {};
    const excluded = await this.foreignOwnedIds(tenant);
    return excluded.length
      ? { AND: [{ tenantId: tenant }, { id: { notIn: excluded } }] }
      : { tenantId: tenant };
  }

  /**
   * Ids of documents stamped with `tenant` (or NULL) whose owner is missing
   * or belongs to another tenant. Read-only; expected to be a small set
   * (data drift, SEC-13 / BD-09), reported by
   * scripts/saas/document-tenant-inconsistency-report.ts.
   */
  async foreignOwnedIds(tenant: string | null): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.prisma.$queryRaw(Prisma.sql`
      SELECT d."id" FROM "documents" d
        LEFT JOIN "employees" e  ON d."entityType" = 'EMPLOYEE'  AND e."id" = d."entityId"
        LEFT JOIN "applicants" a ON d."entityType" = 'APPLICANT' AND a."id" = d."entityId"
        LEFT JOIN "agencies" g   ON d."entityType" = 'AGENCY'    AND g."id" = d."entityId"
        LEFT JOIN "users" u      ON d."entityType" = 'USER'      AND u."id" = d."entityId"
        LEFT JOIN "agencies" ug  ON ug."id" = u."agencyId"
        LEFT JOIN "attendance_records" r ON d."entityType" = 'ATTENDANCE' AND r."id" = d."entityId"
        LEFT JOIN "employees" re ON re."id" = r."employeeId"
      WHERE d."tenantId" IS NOT DISTINCT FROM ${tenant}::text
        AND (
          COALESCE(e."id", a."id", g."id", u."id", r."id") IS NULL
          OR COALESCE(e."tenantId", a."tenantId", g."tenantId", ug."tenantId", r."tenantId", re."tenantId", d."tenantId")
               IS DISTINCT FROM ${tenant}::text
        )`);
    return rows.map((r) => r.id);
  }
}
