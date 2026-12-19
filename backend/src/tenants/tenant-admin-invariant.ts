import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { authorizedTenantRoles, tenantRoleSatisfies } from '../auth/tenant-authority';

/**
 * Phase 7A-RBAC (D-01) / REV-082 — the ONE last-active-tenant-administrator
 * policy. Every operation that can directly take administration away from a
 * user in a company uses this module:
 *
 *   - tenant membership role change / revocation (TenantsService);
 *   - user suspension / deactivation, soft deletion, global role change and
 *     agency reassignment through /users/:id (UsersService).
 *
 * "Active tenant administrator" of tenant T (approved D-01 definition,
 * unchanged): an ACTIVE, non-deleted user whose effective role IN T — as
 * authorizedTenantRoles resolves it (an ACTIVE membership in an ACTIVE
 * tenant, its membership role or else the home role in the home tenant) —
 * is System Admin AND who holds `tenants:manage-members` there, resolved by
 * the existing effective-permission resolver (role grants; agency overrides
 * for the home role only). Membership permission overrides are NOT read
 * (not activated). There is no platform recovery exception: a platform
 * caller is bound by the same invariant.
 *
 * Concurrency (one protocol, doc 88 §4): every change that can remove an
 * administrator from a tenant runs in one transaction that takes, in this
 * order and before any row lock:
 *   1. the ADMINISTRATION lock — the global role-permission advisory lock
 *      'tempworks:role-permissions': SHARED for a tenant-local change
 *      (lockTenantMembers), EXCLUSIVE for a global role-permission change
 *      (RolesService, permission change sets, role hard delete);
 *   2. the per-tenant D-01 lock 'tempworks:tenant-members:<T>' of every
 *      affected tenant, ascending (tenant-local changes only);
 *   3. row locks (user rows in id order, the actor re-validation's FOR
 *      SHARE locks, a role row FOR UPDATE).
 * Tenant-local changes therefore run concurrently with each other (shared
 * mode; the tenant locks order them per tenant) but never interleave with a
 * global grant change, which sees and changes a stable administrator
 * population (PD-REV082-01). Changes that can only ADD an administrator
 * need no lock: run concurrently with a guarded change they are equivalent
 * to running after it. The invariant is evaluated after the mutation,
 * inside that transaction; a pre-transaction count is never trusted.
 */

export const TENANT_ADMIN_REQUIREMENT = { roles: ['System Admin'], permissions: ['tenants:manage-members'] } as const;

export const tenantMembersLockKey = (tenantId: string): string => `tempworks:tenant-members:${tenantId}`;

/**
 * The administration lock: the global role-permission advisory lock, shared
 * with RolesService and prisma/permissions/permission-core.cjs
 * (ROLE_PERMISSION_LOCK_KEY). Exclusive for global grant changes.
 */
export const ADMINISTRATION_LOCK_KEY = 'tempworks:role-permissions';

export function lastAdministrator(): ConflictException {
  return new ConflictException({
    code: 'TENANT.LAST_ADMINISTRATOR',
    message: 'The last active administrator of this company cannot be removed or demoted',
  });
}

/** Distinct tenant ids in the deterministic lock order (ascending). */
export function lockOrder(tenantIds: Iterable<string | null | undefined>): string[] {
  return [...new Set([...tenantIds].filter((t): t is string => typeof t === 'string' && t.length > 0))].sort();
}

/**
 * Take the administration lock in SHARED mode, then the D-01 membership lock
 * of every tenant, in ascending id order. Returns the locked tenant ids.
 * Must be the first lock of the transaction (protocol above).
 */
export async function lockTenantMembers(tx: any, tenantIds: Iterable<string | null | undefined>): Promise<string[]> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${ADMINISTRATION_LOCK_KEY}, 0))`; // @tenant-reviewed: phase7a-rbac PD-REV082-01 administration lock, shared (no tenant data)
  const ordered = lockOrder(tenantIds);
  for (const tenantId of ordered) {
    const lockKey = tenantMembersLockKey(tenantId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`; // @tenant-reviewed: phase7a-rbac D-01 per-tenant membership lock (REV-082 canonical)
  }
  return ordered;
}

/** The role a user holds in `tenantId` right now (same rules as a session there), or null. */
export async function tenantRoleOf(tx: any, userId: string, tenantId: string) {
  const roles = await authorizedTenantRoles(tx, userId);
  return roles.find((r) => r.tenantId === tenantId) ?? null;
}

export async function isActiveTenantAdmin(tx: any, userId: string, tenantId: string): Promise<boolean> {
  const role = await tenantRoleOf(tx, userId, tenantId);
  if (!role) return false;
  const u = await tx.user.findFirst({ where: { id: userId, deletedAt: null, status: 'ACTIVE' }, select: { agencyId: true } });
  if (!u) return false;
  return tenantRoleSatisfies(tx, role, u.agencyId ?? null, TENANT_ADMIN_REQUIREMENT);
}

/** Every tenant in which the user is an active tenant administrator right now (ascending ids). */
export async function adminTenantsOf(tx: any, userId: string): Promise<string[]> {
  const u = await tx.user.findFirst({ where: { id: userId, deletedAt: null, status: 'ACTIVE' }, select: { agencyId: true } });
  if (!u) return [];
  const out: string[] = [];
  for (const role of await authorizedTenantRoles(tx, userId)) {
    if (await tenantRoleSatisfies(tx, role, u.agencyId ?? null, TENANT_ADMIN_REQUIREMENT)) out.push(role.tenantId);
  }
  return lockOrder(out);
}

/**
 * Every tenant in which a change to this user's account could alter its
 * administration: its home tenant (the tenant of its agency) and every
 * tenant it has a membership row in, whatever the row's status. A superset
 * of adminTenantsOf; it is the lock set of a user-account change.
 */
export async function relatedTenantsOf(db: any, userId: string): Promise<string[]> {
  const rows: Array<{ tenantId: string | null }> = await db.$queryRaw(Prisma.sql`
    SELECT g."tenantId" AS "tenantId" FROM "users" u JOIN "agencies" g ON g."id" = u."agencyId" WHERE u."id" = ${userId}
    UNION
    SELECT m."tenantId" AS "tenantId" FROM "tenant_memberships" m WHERE m."userId" = ${userId}`); // @tenant-reviewed: phase7a-rbac REV-082 tenants related to one user (lock set)
  return lockOrder(rows.map((r) => r.tenantId));
}

/** Number of active tenant administrators of `tenantId` as this transaction sees it. */
export async function countActiveTenantAdmins(tx: any, tenantId: string): Promise<number> {
  // Candidates: active users of the tenant (ACTIVE membership, or the home
  // tenant without a membership row) whose tenant or own role is named
  // System Admin; each is then confirmed with the authoritative resolver.
  const rows: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`
    SELECT DISTINCT u."id" AS "id"
      FROM "users" u
      LEFT JOIN "agencies" g ON g."id" = u."agencyId"
      LEFT JOIN "tenant_memberships" m ON m."userId" = u."id" AND m."tenantId" = ${tenantId}
     WHERE u."deletedAt" IS NULL AND u."status"::text = 'ACTIVE'
       AND (m."status"::text = 'ACTIVE' OR (m."id" IS NULL AND g."tenantId" = ${tenantId}))
       AND EXISTS (
         SELECT 1 FROM "roles" r
          WHERE r."deletedAt" IS NULL AND r."name" = 'System Admin'
            AND (r."id" = u."roleId" OR r."id" IN (SELECT mr."roleId" FROM "membership_roles" mr WHERE mr."membershipId" = m."id"))
       )`); // @tenant-reviewed: phase7a-rbac D-01 last-administrator count (one tenant)
  let n = 0;
  for (const r of rows) if (await isActiveTenantAdmin(tx, r.id, tenantId)) n++;
  return n;
}

/** Refuse (TENANT.LAST_ADMINISTRATOR) if any of these tenants has no active administrator left. */
export async function assertTenantsKeepAdministrator(tx: any, tenantIds: Iterable<string>): Promise<void> {
  for (const tenantId of lockOrder(tenantIds)) {
    if ((await countActiveTenantAdmins(tx, tenantId)) === 0) throw lastAdministrator();
  }
}

/**
 * After a mutation of `userId`: every tenant the user administered before
 * (`adminBefore`, read inside the same transaction under the locks) and no
 * longer administers must still have an active administrator.
 */
export async function assertAdministrationKept(tx: any, userId: string, adminBefore: string[]): Promise<string[]> {
  const after = new Set(await adminTenantsOf(tx, userId));
  const lost = adminBefore.filter((t) => !after.has(t));
  await assertTenantsKeepAdministrator(tx, lost);
  return lost;
}

/** The capability whose loss (with the System Admin role) ends a user's tenant administration. */
export const TENANT_ADMIN_CAPABILITY = 'tenants:manage-members';

/**
 * A tenant-scoped change that is not about one user (an agency permission
 * override of `tenants:manage-members`): the tenants that had an active
 * administrator before `mutate` must still have one after it. The caller
 * holds the D-01 locks of `tenantIds` (lockTenantMembers). A tenant that
 * already had none is not made worse and is not "recovered" here.
 */
export async function keepTenantAdministrators<T>(tx: any, tenantIds: Iterable<string>, mutate: () => Promise<T>): Promise<T> {
  const guarded: string[] = [];
  for (const tenantId of lockOrder(tenantIds)) {
    if ((await countActiveTenantAdmins(tx, tenantId)) > 0) guarded.push(tenantId);
  }
  const result = await mutate();
  await assertTenantsKeepAdministrator(tx, guarded);
  return result;
}

/**
 * REV-082 §4 impact report: the ACTIVE tenants that have NO active
 * administrator as this transaction sees it (ascending ids). Read before and
 * after a global role-permission change in the same transaction, the
 * difference names the tenants that change leaves without an administrator.
 */
export async function activeTenantsWithoutAdministrator(tx: any): Promise<string[]> {
  const tenants: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`
    SELECT t."id" AS "id" FROM "tenants" t WHERE t."status"::text = 'ACTIVE' ORDER BY t."id"`); // @tenant-reviewed: phase7a-rbac REV-082 administration impact (every tenant, read only)
  const out: string[] = [];
  for (const t of tenants) if ((await countActiveTenantAdmins(tx, t.id)) === 0) out.push(t.id);
  return out;
}

/** Every ACTIVE tenant split by whether it has an active administrator now (ascending ids). */
export async function administrationOfActiveTenants(tx: any): Promise<{ administered: string[]; withoutAdministrator: string[] }> {
  const tenants: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`
    SELECT t."id" AS "id" FROM "tenants" t WHERE t."status"::text = 'ACTIVE' ORDER BY t."id"`); // @tenant-reviewed: phase7a-rbac PD-REV082-01 administration of every active tenant (read only)
  const administered: string[] = [];
  const withoutAdministrator: string[] = [];
  for (const t of tenants) ((await countActiveTenantAdmins(tx, t.id)) > 0 ? administered : withoutAdministrator).push(t.id);
  return { administered, withoutAdministrator };
}

/** The evaluated administrative impact of a global grant change (recorded with it). */
export interface GlobalAdministrationImpact {
  evaluated: true;
  /** Active tenants with an administrator before the change. */
  administeredBefore: number;
  /** PRE-EXISTING deficiency: active tenants that already had none (reported, never remediated). */
  existingDeficiency: string[];
  /** New deficiency the change would cause — always empty for a committed change. */
  tenantsLeftWithoutAdministrator: string[];
}

/** Does a set of global role-permission changes touch the administrator definition? */
export function revokesTenantAdministration(changes: Iterable<{ operation: string; permission: string }>): boolean {
  for (const c of changes) if (c.operation === 'REVOKE' && c.permission === TENANT_ADMIN_CAPABILITY) return true;
  return false;
}

/** A global grant change refused by PD-REV082-01 (carries the impact for the caller's diagnostic). */
export class GlobalAdministrationRefused extends Error {
  readonly code = 'TENANT.LAST_ADMINISTRATOR';
  constructor(readonly impact: GlobalAdministrationImpact) { super('TENANT.LAST_ADMINISTRATOR'); }
}

/**
 * PD-REV082-01 (approved 2026-12-07): a global role-permission change (the
 * Roles UI, a permission change set) must not leave a previously
 * administered ACTIVE tenant without an active administrator. The caller
 * holds the administration lock EXCLUSIVELY (no tenant-local change can
 * interleave). Evaluated in the caller's transaction: the administered
 * tenants before `mutate`, then — after the COMPLETE change, so an atomic
 * change set is judged by its final state — each must still have one;
 * otherwise GlobalAdministrationRefused is thrown and the caller's
 * transaction rolls everything back. Nothing is restored or remediated: a
 * tenant that already had no administrator is reported as an existing
 * deficiency and is not "recovered" (recovery is pending).
 */
export async function guardGlobalAdministration<T>(tx: any, mutate: () => Promise<T>): Promise<{ result: T; impact: GlobalAdministrationImpact }> {
  const before = await administrationOfActiveTenants(tx);
  const result = await mutate();
  const lost: string[] = [];
  for (const tenantId of before.administered) if ((await countActiveTenantAdmins(tx, tenantId)) === 0) lost.push(tenantId);
  const impact: GlobalAdministrationImpact = {
    evaluated: true,
    administeredBefore: before.administered.length,
    existingDeficiency: before.withoutAdministrator,
    tenantsLeftWithoutAdministrator: lost,
  };
  if (lost.length) throw new GlobalAdministrationRefused(impact);
  return { result, impact };
}

