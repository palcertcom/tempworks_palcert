/**
 * Phase 5 (REV-060 / REV-061) — re-check, INSIDE the caller's transaction,
 * the facts an authorization decision was made on before a sensitive write.
 *
 * The request guard (JwtStrategy + RolesGuard) decided on the state at the
 * start of the request. A long-running mutation (conversion, note changes)
 * re-reads, with row locks, the rows that decision depends on:
 *   - the user row (FOR SHARE): not deleted, ACTIVE;
 *   - platform principals: still a platform principal (their agency is
 *     unchanged) AND their PlatformAdmin row (FOR SHARE) still exists at the
 *     level the operation was authorized at (Phase 6, REV-071);
 *   - tenant principals: the session tenant's membership row and the tenant
 *     row (FOR SHARE): both ACTIVE; a concurrent revocation or suspension
 *     therefore either commits first and refuses the write, or waits until
 *     the write has committed;
 *   - optionally the capability: the role held IN `tenantId` (resolved like
 *     RolesGuard) still satisfies the endpoint's roles / permissions;
 *   - optionally the record tenant: a tenant principal may only write a
 *     record of its own session tenant;
 *   - Phase 7A (REV-077): the ROLE the request was authorized with. The role
 *     held in the session tenant is re-resolved on the transaction's own
 *     connection; when the caller carries a roleId and the role now held
 *     there differs (changed or removed), the write is refused. Every
 *     consumer that then checks a permission with `caller.roleId` on `tx`
 *     therefore checks the CURRENT role, not the one the request began with.
 *   - Phase 7A-RBAC (B4, approved 2026-12-06): platform principals get the
 *     same role/permission re-check (the PlatformAdmin level is necessary,
 *     never sufficient), and the role row is locked FOR SHARE before its
 *     grants are read, so a concurrent downgrade or revocation is ordered.
 * Any failure is 403 AUTH.TENANT_ACCESS_REVOKED (or AUTH.CAPABILITY_REVOKED /
 * AUTH.PLATFORM_AUTHORITY_REVOKED).
 */
import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CapabilityRequirement, PlatformLevel, authorizedTenantRoles, hasPlatformAuthority, isPlatformLevel, platformLevelAtLeast,
  requirementSatisfied, resolveEffectivePermissions, resolveTenantRole, tenantRoleSatisfies,
} from './tenant-authority';

export interface RevalidationCaller {
  id?: string | null;
  tenantId?: string | null;
  membershipId?: string | null;
  agencyId?: string | null;
  agencyIsSystem?: boolean;
  /** Phase 6 (REV-071): the platform level the request was authorized at. */
  requiredPlatformLevel?: PlatformLevel | null;
  /** Phase 7A (REV-077): the role the request was authorized with (session tenant). */
  roleId?: string | null;
}

function capabilityRevoked(): ForbiddenException {
  return new ForbiddenException({ code: 'AUTH.CAPABILITY_REVOKED', message: 'You are no longer permitted to perform this action' });
}

/**
 * Phase 7A-RBAC (B4): lock the role row FOR SHARE before its grants are read.
 * RolesService.update/remove lock the same row FOR UPDATE inside their
 * transaction, so a concurrent grant/revocation either commits before this
 * read (and is seen) or waits until this transaction has committed.
 */
async function lockRoleRow(tx: any, roleId: string): Promise<void> {
  await tx.$queryRaw(Prisma.sql`SELECT r."id" FROM "roles" r WHERE r."id" = ${roleId} FOR SHARE`);
}

function revoked(): ForbiddenException {
  return new ForbiddenException({ code: 'AUTH.TENANT_ACCESS_REVOKED', message: 'Tenant access is no longer valid' });
}

export async function revalidateActorInTx(
  tx: any,
  caller: RevalidationCaller | null | undefined,
  opts: { recordTenantId?: string | null; requirement?: CapabilityRequirement; platformLevel?: PlatformLevel } = {},
): Promise<void> {
  if (!caller?.id) throw revoked();
  const users: Array<{ status: string; deletedAt: Date | null; agencyId: string | null; roleId: string | null }> = await tx.$queryRaw(Prisma.sql`
    SELECT u."status"::text AS "status", u."deletedAt" AS "deletedAt", u."agencyId" AS "agencyId", u."roleId" AS "roleId"
      FROM "users" u WHERE u."id" = ${String(caller.id)} FOR SHARE`);
  const u = users[0];
  if (!u || u.deletedAt || u.status !== 'ACTIVE') throw revoked();

  if (hasPlatformAuthority(caller)) {
    // Platform authority is bound to the user's (platform) agency; it must be unchanged.
    if ((u.agencyId ?? null) !== (caller.agencyId ?? null)) throw revoked();
    // Phase 6 (REV-071): the PlatformAdmin row itself is re-read and locked
    // (FOR SHARE): a concurrent removal or downgrade below the level this
    // operation was authorized at either commits first and refuses the
    // write, or waits until the write has committed.
    const need: PlatformLevel = opts.platformLevel
      ?? (isPlatformLevel(caller.requiredPlatformLevel) ? caller.requiredPlatformLevel : 'OPERATOR');
    const pa: Array<{ level: string }> = await tx.$queryRaw(Prisma.sql`
      SELECT p."level"::text AS "level" FROM "platform_admins" p WHERE p."userId" = ${String(caller.id)} FOR SHARE`);
    if (!pa[0] || !platformLevelAtLeast(pa[0].level as PlatformLevel, need)) {
      throw new ForbiddenException({ code: 'AUTH.PLATFORM_AUTHORITY_REVOKED', message: 'Platform authority is no longer valid' });
    }
    // Phase 7A-RBAC (B4 / REV-081): the platform level is necessary, not
    // sufficient. The role the request was authorized with and the declared
    // requirement are re-checked on THIS connection exactly as for a tenant
    // principal: same role still held (users row / membership role), role
    // row locked FOR SHARE (a concurrent Roles-UI change, which locks it FOR
    // UPDATE, commits first or waits), requirement satisfied by the CURRENT
    // grants.
    if (opts.requirement || caller.roleId) {
      const globalRole = u.roleId ? await tx.role.findFirst({ where: { id: u.roleId, deletedAt: null }, select: { id: true, name: true } }) : null;
      const home: Array<{ tenantId: string | null }> = u.agencyId
        ? await tx.$queryRaw(Prisma.sql`SELECT g."tenantId" AS "tenantId" FROM "agencies" g WHERE g."id" = ${u.agencyId}`)
        : [];
      const role = await resolveTenantRole(tx, {
        userId: String(caller.id), globalRole, homeTenantId: home[0]?.tenantId ?? null,
        sessionTenantId: caller.tenantId ?? null, membershipId: caller.membershipId ?? null,
        platformLevel: pa[0].level as PlatformLevel, requiredPlatformLevel: need,
      });
      if (!role.roleId || role.source === 'none') throw capabilityRevoked();
      if (caller.roleId && role.roleId !== caller.roleId) throw capabilityRevoked();
      await lockRoleRow(tx, role.roleId);
      if (opts.requirement && !(await requirementSatisfied(role.roleName, opts.requirement,
        () => resolveEffectivePermissions(tx, { roleId: role.roleId, roleSource: role.source, agencyId: caller.agencyId ?? null })))) {
        throw capabilityRevoked();
      }
    }
    return;
  }

  const tenantId = caller.tenantId ?? null;
  if (!tenantId) throw revoked();
  if (opts.recordTenantId !== undefined && opts.recordTenantId !== tenantId) throw revoked();

  const ms: Array<{ status: string; tenantStatus: string }> = caller.membershipId
    ? await tx.$queryRaw(Prisma.sql`
        SELECT m."status"::text AS "status", t."status"::text AS "tenantStatus"
          FROM "tenant_memberships" m JOIN "tenants" t ON t."id" = m."tenantId"
         WHERE m."id" = ${String(caller.membershipId)} AND m."userId" = ${String(caller.id)} AND m."tenantId" = ${tenantId}
         FOR SHARE OF m, t`)
    : await tx.$queryRaw(Prisma.sql`
        SELECT COALESCE(m."status"::text, 'ACTIVE') AS "status", t."status"::text AS "tenantStatus"
          FROM "tenants" t LEFT JOIN "tenant_memberships" m ON m."tenantId" = t."id" AND m."userId" = ${String(caller.id)}
         WHERE t."id" = ${tenantId}
         FOR SHARE OF t`);
  const m = ms[0];
  if (!m || m.status !== 'ACTIVE' || m.tenantStatus !== 'ACTIVE') throw revoked();
  if (!caller.membershipId) {
    // No membership: only the user's home tenant (its agency's tenant), as in checkSessionScope.
    const home: Array<{ tenantId: string | null }> = u.agencyId
      ? await tx.$queryRaw(Prisma.sql`SELECT g."tenantId" AS "tenantId" FROM "agencies" g WHERE g."id" = ${u.agencyId} FOR SHARE`)
      : [];
    if ((home[0]?.tenantId ?? null) !== tenantId) throw revoked();
  }

  const callerRoleId = caller.roleId ?? null;
  if (opts.requirement || callerRoleId) {
    // Re-resolved on THIS transaction's connection (REV-077).
    const roles = await authorizedTenantRoles(tx, String(caller.id));
    const role = roles.find((r) => r.tenantId === tenantId);
    if (!role) throw capabilityRevoked();
    if (callerRoleId && role.roleId !== callerRoleId) throw capabilityRevoked();
    if (role.roleId) await lockRoleRow(tx, role.roleId);
    if (opts.requirement && !(await tenantRoleSatisfies(tx, role, caller.agencyId ?? null, opts.requirement))) throw capabilityRevoked();
  }
}
