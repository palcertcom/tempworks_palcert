/**
 * Phase 1.2 (Package A) — tenant and platform authority, in one place.
 *
 * Approved product-owner decisions (2026-12-04, doc 31):
 *   BD-01  "System Admin" is a TENANT administrator. The role name never
 *          grants platform (cross-tenant) authority. Platform authority comes
 *          only from a verified PlatformAdmin row, and its LEVEL is respected.
 *   BD-03  No implicit master tenant. No company name, slug, agency or
 *          presumed parent relationship grants authority over another tenant.
 *   BD-05  The tenant scope is derived server-side. A tenant selection can only
 *          narrow it. A multi-membership user does not carry a role held in one
 *          tenant into another tenant.
 *
 * Everything that decides "may this principal act outside its selected
 * tenant" or "which role does this principal hold in its selected tenant"
 * must use the helpers below; nothing may compare a role name to decide
 * platform authority.
 */
import { ForbiddenException, SetMetadata } from '@nestjs/common';

export type PlatformLevel = 'SUPPORT' | 'OPERATOR' | 'SUPER';

export const PLATFORM_LEVEL_RANK: Readonly<Record<PlatformLevel, number>> = Object.freeze({
  SUPPORT: 1,
  OPERATOR: 2,
  SUPER: 3,
});

export function isPlatformLevel(v: unknown): v is PlatformLevel {
  return v === 'SUPPORT' || v === 'OPERATOR' || v === 'SUPER';
}

export function platformLevelAtLeast(have: PlatformLevel | null | undefined, need: PlatformLevel): boolean {
  return !!have && isPlatformLevel(have) && PLATFORM_LEVEL_RANK[have] >= PLATFORM_LEVEL_RANK[need];
}

/**
 * The PlatformAdmin level a request needs before platform (cross-tenant)
 * authority applies to it. This is the level model the Tenant Management
 * surface already uses (tenants.controller): SUPPORT reads, OPERATOR
 * operates, SUPER performs destructive changes.
 *   GET / HEAD / OPTIONS → SUPPORT
 *   DELETE               → SUPER
 *   any other method     → OPERATOR
 * A platform admin whose level is too low for the request is treated, for
 * that request, as an ordinary member of its selected tenant.
 */
export function platformLevelForMethod(method?: string | null): PlatformLevel {
  const m = (method ?? 'GET').toString().toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return 'SUPPORT';
  if (m === 'DELETE') return 'SUPER';
  return 'OPERATOR';
}

/**
 * Where the principal's role in its selected tenant comes from.
 *   home       — the selected tenant is the user's home tenant (agency.tenantId):
 *                the user's own role applies there.
 *   membership — a tenant-specific role assigned to the membership
 *                (MembershipRole) for the selected tenant.
 *   platform   — a foreign tenant without a tenant-specific role, entered by
 *                a PlatformAdmin whose level covers this request.
 *   unscoped   — a legacy session without a tenant (user without a home
 *                tenant, BD-45 pending): the user's own role, no tenant data.
 *   none       — a foreign tenant without a tenant-specific role: the
 *                membership grants entry only, no role and no permissions.
 */
export type TenantRoleSource = 'home' | 'membership' | 'platform' | 'unscoped' | 'none';

export interface TenantRole {
  roleId: string | null;
  roleName: string;
  source: TenantRoleSource;
}

export interface TenantRoleInput {
  userId: string;
  globalRole: { id: string; name: string } | null;
  homeTenantId: string | null | undefined;
  sessionTenantId: string | null | undefined;
  membershipId: string | null | undefined;
  /** Level of the user's PlatformAdmin row (null = none). */
  platformLevel: PlatformLevel | null;
  /** The level this request needs for platform authority (platformLevelForMethod). */
  requiredPlatformLevel: PlatformLevel;
}

type Db = any;

/**
 * The role the principal holds in its SELECTED tenant (BD-05).
 *
 * A tenant-specific role (MembershipRole) always wins. Otherwise the user's
 * own role applies only in the user's home tenant. In any other tenant the
 * membership grants entry but no role — except for a PlatformAdmin whose
 * level covers the request (BD-01: platform authority from PlatformAdmin
 * only, level respected). More than one tenant-specific role for one
 * membership has no approved semantics yet: it fails closed (no role).
 */
export async function resolveTenantRole(db: Db, input: TenantRoleInput): Promise<TenantRole> {
  const none: TenantRole = { roleId: null, roleName: '', source: 'none' };
  const sessionTenantId = input.sessionTenantId || null;
  if (!sessionTenantId) {
    return input.globalRole
      ? { roleId: input.globalRole.id, roleName: input.globalRole.name, source: 'unscoped' }
      : none;
  }

  if (input.membershipId) {
    const rows: Array<{ roleId: string }> = await db.membershipRole.findMany({
      where: { membershipId: input.membershipId },
      select: { roleId: true },
    });
    if (rows.length > 1) return none;
    if (rows.length === 1) {
      const role = await db.role.findFirst({
        where: { id: rows[0].roleId, deletedAt: null },
        select: { id: true, name: true },
      });
      return role ? { roleId: role.id, roleName: role.name, source: 'membership' } : none;
    }
  }

  if (!input.globalRole) return none;
  if (input.homeTenantId && sessionTenantId === input.homeTenantId) {
    return { roleId: input.globalRole.id, roleName: input.globalRole.name, source: 'home' };
  }
  if (platformLevelAtLeast(input.platformLevel, input.requiredPlatformLevel)) {
    return { roleId: input.globalRole.id, roleName: input.globalRole.name, source: 'platform' };
  }
  return none;
}

/** Minimal principal shape the permission resolver needs. */
export interface PermissionPrincipal {
  id?: string;
  roleId?: string | null;
  roleSource?: TenantRoleSource;
  agencyId?: string | null;
}

/**
 * Effective permissions of the principal IN ITS SELECTED TENANT: the
 * permissions of its tenant role, then the agency overrides of its home
 * agency — only where the role is the home role (an agency override is a
 * setting of the home tenant and never travels into another tenant).
 * Resolved live per request (grants made in the Roles UI apply at once).
 */
export async function resolveEffectivePermissions(db: Db, p: PermissionPrincipal): Promise<Set<string>> {
  const effective = new Set<string>();
  if (!p?.roleId || p.roleSource === 'none') return effective;
  const role = await db.role.findFirst({
    where: { id: p.roleId, deletedAt: null },
    select: { permissions: { select: { permission: { select: { name: true } } } } },
  });
  for (const rp of role?.permissions ?? []) {
    const n = rp?.permission?.name;
    if (n) effective.add(n);
  }
  const homeRole = p.roleSource === undefined || p.roleSource === 'home' || p.roleSource === 'unscoped';
  if (homeRole && p.agencyId) {
    const overrides = await db.agencyPermissionOverride.findMany({
      where: { agencyId: p.agencyId },
      select: { permission: true, allow: true },
    });
    for (const o of overrides) {
      if (o.allow) effective.add(o.permission);
      else effective.delete(o.permission);
    }
  }
  return effective;
}

/**
 * Platform (cross-tenant) authority of a request principal. True only for a
 * PlatformAdmin whose level covers the request (JwtStrategy sets
 * `agencyIsSystem` accordingly). The role name is never consulted (BD-01).
 */
export function hasPlatformAuthority(caller: { agencyIsSystem?: boolean } | null | undefined): boolean {
  return caller?.agencyIsSystem === true;
}

/** Platform authority of at least `level` (independent of the request method). */
export function hasPlatformLevel(
  caller: { agencyIsSystem?: boolean; platformLevel?: PlatformLevel | null } | null | undefined,
  level: PlatformLevel,
): boolean {
  return hasPlatformAuthority(caller) && platformLevelAtLeast(caller?.platformLevel ?? null, level);
}

// ── Endpoints whose effect is platform-wide ─────────────────────────────────

export const PLATFORM_ONLY_KEY = 'tw:platform-only-level';

/**
 * Marks an endpoint whose effect is not limited to one tenant (global
 * configuration, global roles, database backup/restore, global sweeps).
 * RolesGuard then requires a PlatformAdmin of at least `level`; the role
 * name (including "System Admin") is not sufficient (BD-01).
 */
export const PlatformOnly = (level: PlatformLevel) => SetMetadata(PLATFORM_ONLY_KEY, level);

export function platformOnlyDenied(level: PlatformLevel): ForbiddenException {
  return new ForbiddenException({
    code: 'AUTH.PLATFORM_ADMIN_REQUIRED',
    message: 'This operation affects every tenant and requires platform administrator authority',
    params: { level },
  });
}

// ── BD-05: tenant selection ─────────────────────────────────────────────────

export function tenantSelectionDenied(): ForbiddenException {
  return new ForbiddenException({
    code: 'TENANT.SELECTION_NOT_AUTHORIZED',
    message: 'The selected tenant is outside your authorized tenant scope',
  });
}

/**
 * BD-05 — a client-supplied tenant selection for a READ view.
 *   platform principal: any existing tenant (validated by the caller), or
 *       all tenants when none is selected;
 *   any other principal: its authorized scope is its selected (session)
 *       tenant. "All Tenants" (no selection) and a selection of that same
 *       tenant both mean that tenant; any other selection is rejected (403).
 * Returns the narrowed tenant id, or null for the platform all-tenants view.
 */
export function narrowTenantSelection(
  caller: { agencyIsSystem?: boolean; tenantId?: string | null } | null | undefined,
  requestedTenantId: string | null | undefined,
): string | null {
  const requested = (requestedTenantId ?? '').toString().trim();
  if (hasPlatformAuthority(caller)) return requested || null;
  const own = (caller?.tenantId ?? '').toString().trim();
  if (requested && requested !== own) throw tenantSelectionDenied();
  return own || null;
}


/**
 * By-id rule for a record that belongs to one tenant: a platform principal
 * (level covering the request) reaches any tenant; any other principal only
 * records of its selected tenant. A record without a tenant is never
 * reachable by a tenant-scoped principal (BD-45 / BD-09 pending).
 */
export function canReachTenantRecord(
  caller: { agencyIsSystem?: boolean; tenantId?: string | null } | null | undefined,
  recordTenantId: string | null | undefined,
): boolean {
  if (hasPlatformAuthority(caller)) return true;
  const own = (caller?.tenantId ?? '').toString().trim();
  return !!own && (recordTenantId ?? null) === own;
}

/**
 * BD-05 — the session-tenant predicate for agency-owned records (models
 * with `tenantId` and an `agency` relation: Employee, Applicant). A
 * non-platform caller sees only records of the tenant it is working in —
 * its home-agency visibility and its agency's sharing grants do not follow
 * it into another tenant ("a role held in one tenant does not grant
 * permissions in another"). A record with no tenantId belongs to its
 * agency's tenant. Platform authority and callers without a selected tenant
 * (unscoped legacy users, BD-45 pending) are returned null: their existing
 * scoping is unchanged. Matches the pilot tenant predicate (pilot on), so
 * the pilot-off and pilot-on views agree.
 */
export function sessionTenantRecordWhere(
  caller: { agencyIsSystem?: boolean; tenantId?: string | null } | null | undefined,
): { OR: Array<Record<string, unknown>> } | null {
  if (hasPlatformAuthority(caller)) return null;
  const own = (caller?.tenantId ?? '').toString().trim();
  if (!own) return null;
  return { OR: [{ tenantId: own }, { tenantId: null, agency: { tenantId: own } }] };
}

/** The tenant a tenant-owned record belongs to (own stamp, else its agency's). */
export function recordTenantOf(rec: { tenantId?: string | null; agency?: { tenantId?: string | null } | null } | null | undefined): string | null {
  return rec?.tenantId ?? rec?.agency?.tenantId ?? null;
}

/**
 * BD-05 — a mutation that creates a tenant-owned record must have an
 * explicit, unambiguous tenant: the caller's selected (session) tenant. A
 * request body never supplies it, and a principal without a selected tenant
 * (a platform principal that has not entered a tenant, or a legacy user
 * without a home tenant) cannot create one — the record would otherwise be
 * written without a tenant. Returns the tenant id.
 */
export function requireMutationTenant(caller: { tenantId?: string | null } | null | undefined): string {
  const own = (caller?.tenantId ?? '').toString().trim();
  if (!own) {
    throw new ForbiddenException({
      code: 'TENANT.MUTATION_TENANT_REQUIRED',
      message: 'Select a tenant before creating records',
    });
  }
  return own;
}
