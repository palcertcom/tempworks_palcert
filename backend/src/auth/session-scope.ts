/**
 * Phase 1.1-A (SEC-01, SEC-12, REV-019) — server-side validation of the
 * tenant scope a session is bound to.
 *
 * Used when a session is issued (login, login-v2, 2FA, switch-tenant),
 * when it is refreshed, and on every authenticated request (JwtStrategy).
 * The tenant and membership come from signed claims or from the database,
 * never from request bodies; this function re-checks them against the
 * database every time:
 *   - the tenant exists and is ACTIVE;
 *   - with a membership: it exists, belongs to this user and this tenant,
 *     and is ACTIVE;
 *   - without a membership: only the user's home tenant (agency binding,
 *     server-side data) is allowed, and only if the user has no non-ACTIVE
 *     membership row for it (a REMOVED/SUSPENDED membership wins).
 * There is no fallback to another tenant: an invalid scope is rejected.
 */
import type { PrismaService } from '../prisma/prisma.service';

export type ScopeRejection = 'tenant-not-valid' | 'membership-not-valid';

export interface SessionScope {
  userId: string;
  homeTenantId?: string | null;
  tenantId?: string | null;
  membershipId?: string | null;
}

export async function checkSessionScope(prisma: PrismaService, s: SessionScope): Promise<ScopeRejection | null> {
  const db = prisma as any;
  if (!s.tenantId) return s.membershipId ? 'membership-not-valid' : null;

  if (s.membershipId) {
    const m = await db.tenantMembership.findUnique({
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
