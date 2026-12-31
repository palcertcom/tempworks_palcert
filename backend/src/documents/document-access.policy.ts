/**
 * Phase 1.1-B / 1.1-C — the ONE document access policy.
 *
 * Every document path (list, search, KPIs, detail, file bytes, bulk ZIP,
 * upload, metadata edit, verify/reject, renew, archive/unarchive, soft
 * delete, recycle-bin restore / permanent delete, employee and candidate
 * document views, contract attachments, compliance views) decides access
 * here. Nothing is authorised because a caller was omitted: every entry
 * point takes a `DocumentCaller`, which is either a request principal
 * built from the authenticated user, or an explicit, PURPOSE-SCOPED
 * internal principal.
 *
 * Rules (decide()):
 *   1. Lifecycle: live actions need `deletedAt IS NULL`; restore and
 *      permanent delete need a soft-deleted document.
 *   2. Capability (Phase 1.1-C, REV-027): the caller must hold the
 *      capability for the ACTION, evaluated in the service for direct AND
 *      indirect paths (employees, contracts, compliance, recycle bin), with
 *      the same role / permission semantics as the document controller's
 *      @Roles + @RequirePermission (DOCUMENT_ACTION_RULES). Same tenant is
 *      never enough on its own. A caller without general document read
 *      may read ATTENDANCE-linked files only, and only with
 *      `attendance:read` (an attendance link alone grants nothing).
 *   3. Tenant: the OWNER is authoritative (SEC-13). The effective tenant
 *      is the owning entity's tenant; only when the owner exists but has no
 *      tenant stamped does the document's own `tenantId` count. A missing
 *      owner is never authorised for a non-platform caller. CONFLICTING
 *      metadata is never trusted (Phase 1.1-C, REV-029): an owner tenant
 *      that differs from the document's tenant, or an attendance record
 *      whose tenant differs from its employee's, denies every non-platform
 *      caller until the data is remediated (BD-09; report:
 *      scripts/saas/document-tenant-inconsistency-report.ts).
 *      The effective tenant must equal the caller's SELECTED (session)
 *      tenant. A client-supplied tenant is never consulted.
 *      Unscoped legacy principals (no selected tenant; BD-45) only reach
 *      documents whose effective tenant is also NULL — never a tenant's data.
 *   4. Platform authority = a PlatformAdmin row whose level covers the request
 *      (`agencyIsSystem`, resolved server-side per request: GET SUPPORT,
 *      DELETE SUPER, other methods OPERATOR). The "System Admin" role NAME is
 *      a tenant administrator and never platform authority — on by-id paths
 *      AND on the list `?tenantId=` override (Phase 1.2, BD-01 approved).
 *   5. Explicit grants (EmployeeAgencyAccess) never widen document access
 *      (Phase 1.2, BD-10 approved: employee sharing does not imply document
 *      sharing; no document-sharing model exists).
 *   6. Internal principals are registered per purpose with an explicit
 *      action list (INTERNAL_PURPOSES); they are not a general bypass.
 *
 * Denials raise the same 404 a missing document raises, so the existence
 * of another tenant's document is not revealed. A caller who may READ the
 * document but lacks the capability for a mutation gets 403
 * `DOCUMENT.ACTION_NOT_PERMITTED`.
 *
 * TOCTOU (3.6): withLockedDocument() re-reads the document FOR UPDATE and
 * its owner FOR SHARE inside one transaction, re-applies decide(), and
 * only then runs the mutation in the same transaction. withSharedDocument()
 * uses shared locks for links and a fixed snapshot for AO file reads.
 * A concurrent reassignment cannot mix two versions in one decision.
 */
import { guardAttendanceRecordMutation } from '../attendance/payroll-lock.enforcement';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantRoleSource, resolveEffectivePermissions } from '../auth/tenant-authority';

export type DocumentAction =
  | 'read' | 'download' | 'upload' | 'update' | 'verify' | 'renew' | 'archive' | 'unarchive'
  | 'delete' | 'restore' | 'hard-delete' | 'preview-deleted' | 'link' | 'revert-verification';

const DELETED_ONLY: ReadonlySet<DocumentAction> = new Set(['restore', 'hard-delete', 'preview-deleted']);
const READ_ACTIONS: ReadonlySet<DocumentAction> = new Set(['read', 'download']);

// Phase 1.1-C (REV-027) — action capabilities. Each rule mirrors the
// @Roles + @RequirePermission pair of the route that performs the action
// directly. Evaluated in the SERVICE, so indirect paths (employee views,
// contracts, compliance, recycle bin) are held to the same document
// capability as the document routes. Reject is an outcome of 'verify'.
// Phase 7A (BD-07, approved 2026-12-05): the RolesGuard rule applies — a
// listed role AND one of the permissions; "System Admin" is no universal
// bypass and needs the permission like any other role.
const R_READ = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only'] as const;
const R_CREATE = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter'] as const;
const R_UPDATE = ['System Admin', 'HR Manager', 'Compliance Officer'] as const;
export const DOCUMENT_ACTION_RULES: Readonly<Record<DocumentAction, { roles: readonly string[]; permissions: readonly string[] }>> = Object.freeze({
  read:          { roles: R_READ,   permissions: ['documents:read'] },
  download:      { roles: R_READ,   permissions: ['documents:read'] },
  upload:        { roles: R_CREATE, permissions: ['documents:create'] },
  renew:         { roles: R_CREATE, permissions: ['documents:create'] },
  verify:        { roles: R_UPDATE, permissions: ['documents:update'] },
  // Phase 2 (BD-24): its own permission and nothing else — no role list
  // (BD-07: an empty role list means the permission alone decides; System
  // Admin holds it through the seed, every other role only by explicit grant).
  'revert-verification': { roles: [], permissions: ['documents:revert-verification'] },
  update:        { roles: R_UPDATE, permissions: ['documents:update'] },
  archive:       { roles: R_UPDATE, permissions: ['documents:update'] },
  unarchive:     { roles: R_UPDATE, permissions: ['documents:update'] },
  delete:        { roles: ['System Admin'], permissions: ['documents:delete'] },
  // Phase 7A-RBAC (R-05): restoring (and previewing the permanent deletion
  // of) a deleted document is the company administrator's, with the explicit
  // recycle-bin:restore — never recycle-bin:create.
  restore:       { roles: ['System Admin'], permissions: ['recycle-bin:restore'] },
  'hard-delete': { roles: ['System Admin'], permissions: ['recycle-bin:delete'] },
  // The read-only recycle-bin preview of a deleted document's permanent
  // deletion (and its related records): the roles and permission of the
  // preview route itself (recycle-bin:read). Formerly evaluated as 'restore';
  // separated when R-05 narrowed restore, so the narrowing does not turn a
  // read-only preview into a restore-level operation. Grants no mutation.
  'preview-deleted': { roles: ['System Admin', 'HR Manager', 'Compliance Officer'], permissions: ['recycle-bin:read'] },
  // Linking a document to a contract (contracts WRITE_ROLES + employees:update)
  // ALSO requires read access to that document (canPerform below).
  link:          { roles: ['System Admin', 'HR Manager', 'Recruiter'], permissions: ['employees:update'] },
});

/** Phase 7A-RBAC (R-07): the attendance write capability (attendance controller WRITE_ROLES). */
const ATTENDANCE_WRITE_ROLES: readonly string[] = ['System Admin', 'HR Manager'];
const ATTENDANCE_WRITE_PERMISSIONS: readonly string[] = ['attendance:create', 'attendance:update'];

/** The caller's role and effective permissions (role grants + agency overrides), resolved server-side. */
export interface CallerCapabilities {
  readonly role: string;
  readonly permissions: ReadonlySet<string>;
}

/** Whether `caps` may perform `action` on a document of `entityType` (capability only; tenant is decided separately). */
export function canPerform(caps: CallerCapabilities, action: DocumentAction, entityType?: string): boolean {
  const rule = DOCUMENT_ACTION_RULES[action];
  // BD-07: role listed AND permission held (requirementSatisfied, synchronous form).
  const granted = (rule.roles.length === 0 || rule.roles.includes(caps.role)) && rule.permissions.some((p) => caps.permissions.has(p));
  // Phase 7A-RBAC (R-07): a supporting document of an attendance record is
  // part of that record — changing it (upload, edit, archive, delete, ...)
  // also needs the attendance write capability of the attendance routes
  // (System Admin / HR Manager with attendance:create or attendance:update).
  // A Recruiter keeps attendance READ only, whatever its document grants.
  if (granted && entityType === 'ATTENDANCE' && !READ_ACTIONS.has(action)) {
    return ATTENDANCE_WRITE_ROLES.includes(caps.role) && ATTENDANCE_WRITE_PERMISSIONS.some((p) => caps.permissions.has(p));
  }
  if (granted) return action === 'link' ? canPerform(caps, 'read', entityType) : true;
  // Attendance proof files: `attendance:read` reads ATTENDANCE-linked files
  // only — still with a listed role (BD-07: the document routes list both
  // permissions with the same roles).
  if (READ_ACTIONS.has(action) && entityType === 'ATTENDANCE' && rule.roles.includes(caps.role) && caps.permissions.has('attendance:read')) return true;
  return false;
}

/** General (non-attendance) document read. */
export function hasGeneralRead(caps: CallerCapabilities): boolean {
  return canPerform(caps, 'read');
}

/**
 * Registered internal purposes and the ONLY actions each may perform.
 * Anything else is refused; an unknown purpose cannot be constructed.
 */
export const INTERNAL_PURPOSES: Readonly<Record<string, readonly DocumentAction[]>> = Object.freeze({
  'compliance-scheduler': ['read'],
});

export const OWNER_ENTITY_TYPES = ['EMPLOYEE', 'APPLICANT', 'AGENCY', 'USER', 'ATTENDANCE'] as const;

/** A request principal, derived only from the verified session. */
export interface DocumentPrincipal {
  readonly kind: 'user';
  readonly userId: string;
  readonly role: string;
  readonly agencyId: string | null;
  /** The session's selected tenant (null = unscoped legacy session, BD-45). */
  readonly selectedTenantId: string | null;
  /** The role's id in the selected tenant (BD-05), null = no role there. */
  readonly roleId: string | null;
  /** Where that role comes from (tenant-authority.ts). */
  readonly roleSource: TenantRoleSource | undefined;
  /** Platform authority: a PlatformAdmin whose level covers this request (BD-01; server-resolved). */
  readonly platform: boolean;
  /** The raw request user, for helpers that still take it (list overrides). */
  readonly raw: Readonly<Record<string, any>>;
}

/** An explicit trusted internal caller (jobs). Named and limited to its registered actions. */
export interface InternalPrincipal {
  readonly kind: 'internal';
  readonly purpose: string;
  readonly actions: readonly DocumentAction[];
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
    roleId: user?.roleId ?? null,
    roleSource: user?.roleSource,
    agencyId: user?.agencyId ?? null,
    selectedTenantId: tenant || null,
    platform: user?.agencyIsSystem === true,
    raw: user,
  });
}

export function internalDocumentPrincipal(purpose: string): InternalPrincipal {
  const p = (purpose ?? '').trim();
  const actions = Object.prototype.hasOwnProperty.call(INTERNAL_PURPOSES, p) ? INTERNAL_PURPOSES[p] : undefined;
  if (!actions) throw new Error(`internal document principal: unregistered purpose "${p}"`);
  return Object.freeze({ kind: 'internal' as const, purpose: p, actions: Object.freeze([...actions]) });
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
  /** Phase 1.1-C (REV-029): the owner's own tenant facts disagree (attendance record vs employee). */
  conflict?: boolean;
}

export type Decision =
  | { allowed: true }
  | { allowed: false; reason: 'not-found' | 'lifecycle' | 'capability' | 'attendance-only' | 'owner-missing' | 'tenant-conflict' | 'tenant-mismatch' | 'internal-purpose' };

/**
 * Owner-authoritative effective tenant (SEC-13). `undefined` = owner
 * missing; `null` from a conflict is never returned — conflicts are
 * reported by tenantConflict() and denied by decide().
 */
export function effectiveTenant(doc: Pick<DocumentFacts, 'tenantId'>, owner: OwnerFacts): string | null | undefined {
  if (!owner.exists) return undefined;
  return owner.tenantId ?? doc.tenantId ?? null;
}

/** REV-029: conflicting tenant metadata (never trusted for a non-platform caller). */
export function tenantConflict(doc: Pick<DocumentFacts, 'tenantId'>, owner: OwnerFacts): boolean {
  if (owner.conflict) return true;
  return !!owner.tenantId && !!doc.tenantId && owner.tenantId !== doc.tenantId;
}

/**
 * Pure decision function. `caps` are the caller's resolved capabilities
 * (required for a user principal; ignored for an internal one).
 */
export function decide(
  caller: DocumentCaller,
  doc: DocumentFacts | null,
  owner: OwnerFacts,
  action: DocumentAction,
  caps?: CallerCapabilities | null,
): Decision {
  if (!doc) return { allowed: false, reason: 'not-found' };
  const deleted = doc.deletedAt !== null && doc.deletedAt !== undefined;
  if (DELETED_ONLY.has(action) ? !deleted : deleted) return { allowed: false, reason: 'lifecycle' };
  if (caller.kind === 'internal') {
    return caller.actions.includes(action) ? { allowed: true } : { allowed: false, reason: 'internal-purpose' };
  }
  if (!caps || !canPerform(caps, action, doc.entityType)) {
    const attendanceOnly = !!caps && READ_ACTIONS.has(action) && caps.permissions.has('attendance:read') && !hasGeneralRead(caps);
    return { allowed: false, reason: attendanceOnly ? 'attendance-only' : 'capability' };
  }
  if (caller.platform) return { allowed: true };
  const eff = effectiveTenant(doc, owner);
  if (eff === undefined) return { allowed: false, reason: 'owner-missing' };
  if (tenantConflict(doc, owner)) return { allowed: false, reason: 'tenant-conflict' };
  return eff === caller.selectedTenantId ? { allowed: true } : { allowed: false, reason: 'tenant-mismatch' };
}

/** Decision for attaching a NEW document to an owner (upload, contract link target) — tenant only. */
export function decideAttach(caller: DocumentCaller, owner: OwnerFacts): boolean {
  if (!owner.exists) return false;
  if (caller.kind === 'internal' || caller.platform) return true;
  if (owner.conflict) return false;
  return (owner.tenantId ?? null) === caller.selectedTenantId;
}

type Db = PrismaService | Prisma.TransactionClient;

export class DocumentAccessPolicy {
  constructor(private readonly prisma: PrismaService, private readonly readOnlyPool = false) {}

  static notFound(id: string): NotFoundException {
    return new NotFoundException({ code: 'DOCUMENT.NOT_FOUND', message: `Document ${id} not found`, params: { id } });
  }

  // Capabilities are resolved once per principal object (one request).
  private static readonly capsCache = new WeakMap<object, Promise<CallerCapabilities>>();

  /**
   * The caller's role and effective permissions, resolved exactly like
   * RolesGuard (resolveEffectivePermissions): the tenant role's grants, then
   * the home agency's overrides (allow adds, deny removes). Live per request.
   */
  async capabilitiesOf(caller: DocumentPrincipal): Promise<CallerCapabilities> {
    const cached = DocumentAccessPolicy.capsCache.get(caller);
    if (cached) return cached;
    const p = this.resolveCapabilities(this.prisma, caller);
    DocumentAccessPolicy.capsCache.set(caller, p);
    return p;
  }

  private async resolveCapabilities(db: Db, caller: DocumentPrincipal): Promise<CallerCapabilities> {
    const permissions = await resolveEffectivePermissions(db, {
      id: caller.userId, roleId: caller.roleId, roleSource: caller.roleSource, agencyId: caller.agencyId,
    });
    return Object.freeze({ role: caller.role, permissions });
  }

  /** General (non-attendance-only) document read access. */
  async hasGeneralDocumentRead(caller: DocumentCaller): Promise<boolean> {
    if (caller.kind === 'internal') return caller.actions.includes('read');
    return hasGeneralRead(await this.capabilitiesOf(caller));
  }

  /**
   * Capability-only check for actions that are not tied to an existing
   * document (upload, the bulk ZIP gate). 403 — the caller is told what it
   * may not do, nothing about any document.
   */
  async assertCapability(caller: DocumentCaller, action: DocumentAction, entityType?: string): Promise<void> {
    const ok = caller.kind === 'internal'
      ? caller.actions.includes(action)
      : canPerform(await this.capabilitiesOf(caller), action, entityType);
    if (!ok) {
      throw new ForbiddenException({ code: 'DOCUMENT.ACTION_NOT_PERMITTED', message: 'You are not permitted to perform this document action', params: { action } });
    }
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
    // REV-029: an attendance record stamped with a different tenant than its
    // employee is conflicting metadata — never trusted.
    const conflict = !!rows[0].t && !!rows[0].t2 && rows[0].t !== rows[0].t2;
    return { exists: true, tenantId: rows[0].t ?? rows[0].t2 ?? null, ...(conflict ? { conflict: true } : {}) };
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

  private static forbidden(action: DocumentAction): ForbiddenException {
    return new ForbiddenException({ code: 'DOCUMENT.ACTION_NOT_PERMITTED', message: 'You are not permitted to perform this document action', params: { action } });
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

  private async check(db: Db, caller: DocumentCaller, id: string, doc: DocumentFacts | null, action: DocumentAction, lock: boolean, snapshot = false): Promise<OwnerFacts> {
    if (!doc) throw DocumentAccessPolicy.notFound(id);
    const owner = await this.ownerOf(db, doc.entityType, doc.entityId, lock);
    const caps = caller.kind === 'user'
      ? await (snapshot ? this.resolveCapabilities(db, caller) : this.capabilitiesOf(caller))
      : null;
    // Decide tenant/permission first with the lifecycle neutralised, so a
    // foreign document never answers with a lifecycle-specific error.
    const neutral = { ...doc, deletedAt: DELETED_ONLY.has(action) ? (doc.deletedAt ?? new Date(0)) : null };
    const access = decide(caller, neutral, owner, action, caps);
    if (!access.allowed) {
      // REV-027: a caller who may READ this document (same tenant, read
      // capability) but lacks the capability for the mutation is told so
      // (403); every other denial is the non-revealing 404.
      if ((access as { reason?: string }).reason === 'capability' && !READ_ACTIONS.has(action)) {
        const readNeutral = { ...doc, deletedAt: null };
        if (decide(caller, readNeutral, owner, 'read', caps).allowed) throw DocumentAccessPolicy.forbidden(action);
      }
      this.raise(id, access);
    }
    const full = decide(caller, doc, owner, action, caps);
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
      // Phase 4 (BD-41-B, REV-055): a supporting document of an attendance
      // record is part of that month's attendance — every mutating action
      // on it follows the effective payroll-lock policy, in this transaction.
      if (doc!.entityType === 'ATTENDANCE' && !READ_ACTIONS.has(action)) {
        await guardAttendanceRecordMutation(tx, doc!.entityId);
      }
      return fn(tx, doc!, owner);
    });
  }

  /**
   * Phase 1.1-C (REV-032): like withLockedDocument but FOR SHARE — for reads
   * and links that must see one consistent document + owner state and must
   * not interleave with a concurrent reassignment, without blocking other
   * readers. `fn` runs in the same transaction (usually: load the row).
   */
  async withSharedDocument<T>(
    caller: DocumentCaller, id: string, action: DocumentAction,
    fn: (tx: Prisma.TransactionClient, doc: DocumentFacts, owner: OwnerFacts) => Promise<T>,
    db?: Prisma.TransactionClient,
  ): Promise<T> {
    // The AO reader rejects SELECT FOR SHARE (SQLSTATE 25006). Only standalone
    // downloads use a read snapshot. Resolve rights, owner and locator through
    // the same transaction, without reusing permissions from another snapshot.
    if (this.readOnlyPool && !db && action === 'download') {
      return this.prisma.$transaction(async (tx) => {
        const doc = await this.factsOf(tx, id, false);
        const owner = await this.check(tx, caller, id, doc, action, false, true);
        return fn(tx, doc!, owner);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }
    const run = async (tx: Prisma.TransactionClient) => {
      const rows: DocumentFacts[] = await tx.$queryRaw(Prisma.sql`SELECT "id", "entityType"::text AS "entityType", "entityId",
        "tenantId", "deletedAt" FROM "documents" WHERE "id" = ${id} FOR SHARE`);
      const doc = rows[0] ?? null;
      const owner = await this.check(tx, caller, id, doc, action, true);
      return fn(tx, doc!, owner);
    };
    return db ? run(db) : this.prisma.$transaction(run);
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
   * List scope (list, search, KPIs, expiring, compliance views, employee
   * document views, recycle bin). Returns a Prisma `where` fragment for the
   * Document model. Phase 1.1-C (REV-029): exactly the documents decide()
   * lets the caller READ, so a list never shows a row the detail endpoint
   * would deny, nor hides one it would allow:
   *
   * - Non-platform, selected tenant T (NULL for an unscoped legacy session):
   *     documents stamped T whose owner exists, is in T (or unstamped) and
   *     is not conflicting, PLUS documents with NO tenant stamp whose owner
   *     is in T (owner-authoritative). Conflicting metadata is excluded.
   * - A caller without general read but with `attendance:read`: the same,
   *   restricted to ATTENDANCE-linked documents. No read capability at all:
   *   nothing.
   * - Platform (PlatformAdmin whose level covers the request): the session
   *   tenant when one is selected, otherwise all tenants.
   * - Internal: only a purpose registered for 'read'.
   * The `?tenantId=` list override of DocumentsService.findAll/getKpis is
   * decided BEFORE this by isPlatformAuthority(), which since Phase 1.2
   * (BD-01) counts the PlatformAdmin row only — list and by-id agree
   * (REV-028). A non-platform selection of another tenant is rejected (BD-05).
   */
  async listScope(caller: DocumentCaller): Promise<Record<string, any>> {
    if (caller.kind === 'internal') {
      if (!caller.actions.includes('read')) throw new Error(`internal purpose "${caller.purpose}" may not list documents`);
      return {};
    }
    const caps = await this.capabilitiesOf(caller);
    const general = hasGeneralRead(caps);
    const attendanceOnly = !general && caps.permissions.has('attendance:read');
    if (!general && !attendanceOnly) return { id: { in: [] } };
    const typeFilter = attendanceOnly ? { entityType: 'ATTENDANCE' } : {};
    const tenant = caller.selectedTenantId;
    if (caller.platform && !tenant) return typeFilter;
    const [excluded, adopted] = await Promise.all([this.foreignOwnedIds(tenant), this.unstampedOwnedIds(tenant)]);
    const stamped = excluded.length ? { AND: [{ tenantId: tenant }, { id: { notIn: excluded } }] } : { tenantId: tenant };
    const scope = adopted.length ? { OR: [stamped, { id: { in: adopted } }] } : stamped;
    return attendanceOnly ? { AND: [scope, typeFilter] } : scope;
  }

  /** Owner join used by the scope queries (owner tenant, existence, conflicts). */
  private static ownerJoin = Prisma.sql`
        LEFT JOIN "employees" e  ON d."entityType" = 'EMPLOYEE'  AND e."id" = d."entityId"
        LEFT JOIN "applicants" a ON d."entityType" = 'APPLICANT' AND a."id" = d."entityId"
        LEFT JOIN "agencies" g   ON d."entityType" = 'AGENCY'    AND g."id" = d."entityId"
        LEFT JOIN "users" u      ON d."entityType" = 'USER'      AND u."id" = d."entityId"
        LEFT JOIN "agencies" ug  ON ug."id" = u."agencyId"
        LEFT JOIN "attendance_records" r ON d."entityType" = 'ATTENDANCE' AND r."id" = d."entityId"
        LEFT JOIN "employees" re ON re."id" = r."employeeId"`;

  /**
   * Ids of documents stamped with `tenant` (or NULL) that decide() denies to
   * a caller of that tenant: owner missing, owner in another tenant, or
   * conflicting attendance metadata. Read-only; expected to be a small set
   * (data drift, SEC-13 / BD-09), reported by
   * scripts/saas/document-tenant-inconsistency-report.ts.
   */
  async foreignOwnedIds(tenant: string | null): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.prisma.$queryRaw(Prisma.sql`
      SELECT d."id" FROM "documents" d ${DocumentAccessPolicy.ownerJoin}
      WHERE d."tenantId" IS NOT DISTINCT FROM ${tenant}::text
        AND (
          COALESCE(e."id", a."id", g."id", u."id", r."id") IS NULL
          OR COALESCE(e."tenantId", a."tenantId", g."tenantId", ug."tenantId", r."tenantId", re."tenantId", d."tenantId")
               IS DISTINCT FROM ${tenant}::text
          OR (r."tenantId" IS NOT NULL AND re."tenantId" IS NOT NULL AND r."tenantId" <> re."tenantId")
        )`);
    return rows.map((r) => r.id);
  }

  /**
   * REV-029: ids of documents WITHOUT a tenant stamp whose owner exists and
   * belongs to `tenant` (owner-authoritative; the detail endpoint allows
   * them, so the lists show them too). Empty for the unscoped legacy pool
   * (its NULL-stamped rows are already matched by `tenantId: null`).
   */
  async unstampedOwnedIds(tenant: string | null): Promise<string[]> {
    if (!tenant) return [];
    const rows: Array<{ id: string }> = await this.prisma.$queryRaw(Prisma.sql`
      SELECT d."id" FROM "documents" d ${DocumentAccessPolicy.ownerJoin}
      WHERE d."tenantId" IS NULL
        AND COALESCE(e."tenantId", a."tenantId", g."tenantId", ug."tenantId", r."tenantId", re."tenantId") = ${tenant}::text
        AND NOT (r."tenantId" IS NOT NULL AND re."tenantId" IS NOT NULL AND r."tenantId" <> re."tenantId")`);
    return rows.map((r) => r.id);
  }
}
