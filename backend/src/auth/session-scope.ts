/**
 * Phase 1.1-A (SEC-01, SEC-12, REV-019) — server-side validation of the
 * tenant scope a session is bound to.
 *
 * Used when a session is issued (login, login-v2, 2FA, switch-tenant,
 * activation, password change), when it is refreshed, and on every
 * authenticated request (JwtStrategy). The tenant and membership come from
 * signed claims or from the database, never from request bodies; this
 * function re-checks them against the database every time:
 *   - the tenant exists and is ACTIVE;
 *   - with a membership: it exists, belongs to this user and this tenant,
 *     and is ACTIVE;
 *   - without a membership: only the user's home tenant (agency binding,
 *     server-side data) is allowed, and only if the user has no non-ACTIVE
 *     membership row for it (a REMOVED/SUSPENDED membership wins).
 *   - without a tenant (an "unscoped" session): allowed only while the user
 *     has no home tenant at all (a legacy agency that was never assigned to
 *     a tenant). Phase 1.1-B: once the user has a home tenant, an unscoped
 *     session is rejected instead of being widened or silently re-scoped.
 * There is no fallback to another tenant: an invalid scope is rejected.
 *
 * Phase 1.1-B (membership-revocation race): with `lock: true` the rows the
 * decision depends on (the membership and the tenant) are read with
 * `FOR SHARE` inside the caller's transaction. A concurrent revocation or
 * suspension (an UPDATE/DELETE of those rows) then waits until the session
 * write has committed, or the session write sees the revoked state. Either
 * way the session is issued only against a membership that was valid at the
 * moment of the write; a later revocation is enforced on the next request
 * by JwtStrategy, which calls this function for every request.
 */
import { Prisma } from '@prisma/client';

export type ScopeRejection = 'tenant-not-valid' | 'membership-not-valid';

export interface SessionScope {
  userId: string;
  homeTenantId?: string | null;
  tenantId?: string | null;
  membershipId?: string | null;
}

/** PrismaService or an interactive-transaction client (`$transaction(async tx => …)`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export async function checkSessionScope(
  prisma: Db,
  s: SessionScope,
  opts: { lock?: boolean } = {},
): Promise<ScopeRejection | null> {
  const db = prisma as any;
  if (!s.tenantId) {
    if (s.membershipId) return 'membership-not-valid';
    return s.homeTenantId ? 'tenant-not-valid' : null;
  }

  if (opts.lock) {
    if (s.membershipId) {
      await db.$queryRaw(Prisma.sql`SELECT 1 FROM "tenant_memberships" WHERE "id" = ${s.membershipId} FOR SHARE`);
    } else {
      await db.$queryRaw(Prisma.sql`SELECT 1 FROM "tenant_memberships" WHERE "userId" = ${s.userId} AND "tenantId" = ${s.tenantId} FOR SHARE`);
    }
    await db.$queryRaw(Prisma.sql`SELECT 1 FROM "tenants" WHERE "id" = ${s.tenantId} FOR SHARE`);
  }

  if (s.membershipId) {
    const m = typeof db.$aoMemberships === 'function'
      ? (await db.$aoMemberships({ id: s.membershipId }))[0]
      : await db.tenantMembership.findUnique({
          where: { id: s.membershipId },
          select: { userId: true, tenantId: true, status: true, tenant: { select: { status: true } } },
        });
    if (!m || m.userId !== s.userId || m.tenantId !== s.tenantId || m.status !== 'ACTIVE') return 'membership-not-valid';
    if (m.tenant?.status !== 'ACTIVE') return 'tenant-not-valid';
    return null;
  }

  if (s.tenantId !== s.homeTenantId) return 'membership-not-valid';
  const [tenant, m] = await Promise.all([
    db.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true } }),
    db.tenantMembership.findUnique({ where: { userId_tenantId: { userId: s.userId, tenantId: s.tenantId } }, select: { status: true } }),
  ]);
  if (!tenant || tenant.status !== 'ACTIVE') return 'tenant-not-valid';
  if (m && m.status !== 'ACTIVE') return 'membership-not-valid';
  return null;
}
