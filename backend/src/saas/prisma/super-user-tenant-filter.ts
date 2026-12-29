import { BadRequestException } from '@nestjs/common';
import { hasPlatformAuthority, narrowTenantSelection } from '../../auth/tenant-authority';

/**
 * SUPER USER tenant filter for list endpoints (Applicants / Candidates /
 * Employees / Users-style screens).
 *
 * Security contract — the backend is the final authority:
 *   • Only platform admins (caller.agencyIsSystem === true: a PlatformAdmin
 *     row whose level covers the request — Phase 1.2, BD-01) may scope a
 *     list to an arbitrary tenant. For every other caller the authorized
 *     scope is the selected (session) tenant and their existing agency/tenant
 *     scoping stands: a requested tenantId equal to it is a no-op, any OTHER
 *     requested tenantId is REJECTED with 403 TENANT.SELECTION_NOT_AUTHORIZED
 *     (Phase 1.2, BD-05: a selection only narrows, never widens).
 *   • A platform admin with NO tenantId gets the unscoped (all-tenants)
 *     view — that is the "All Tenants" selection.
 *   • A platform admin with a tenantId gets only that tenant's records.
 *
 * Attribution: records are matched by their own `tenantId` column OR by
 * their `agency.tenantId` relation. With the tenant pilot off, a record's
 * own tenantId may be null while its agency still resolves the tenant —
 * so both paths are ORed (the same approach the User Management filter
 * uses via agency.tenantId).
 *
 * Returns a Prisma predicate to push onto `where.AND`, or null when no
 * tenant scoping should be applied (non-platform caller, or platform
 * caller asking for all tenants).
 */
/** True when the caller is allowed to scope a list to an arbitrary
 *  tenant: a PlatformAdmin whose level covers the request
 *  (agencyIsSystem === true, resolved server-side by JwtStrategy).
 *  Phase 1.2 (BD-01, approved 2026-12-04): the "System Admin" role NAME is a
 *  tenant administrator and is no longer platform authority. Centralised so
 *  every helper below agrees on the definition. */
export function isPlatformAuthority(
  caller: { agencyIsSystem?: boolean; role?: string } | undefined,
): boolean {
  return hasPlatformAuthority(caller);
}

type TenantCaller = { agencyIsSystem?: boolean; role?: string; tenantId?: string | null } | undefined;

export function buildSuperUserTenantWhere(
  caller: TenantCaller,
  requestedTenantId: string | undefined | null,
): { OR: Array<Record<string, unknown>> } | null {
  if (!isPlatformAuthority(caller)) {
    narrowTenantSelection(caller, requestedTenantId); // BD-05: rejects a foreign selection
    return null; // non-platform: own scoping stands
  }
  const tenantId = (requestedTenantId ?? '').trim();
  if (!tenantId) return null; // all-tenants view
  return { OR: [{ tenantId }, { agency: { tenantId } }] };
}

/**
 * Direct-only variant for models that DO NOT have an `agency` relation
 * (Document, FinancialRecord, Report, …). Emits just `{ tenantId: ... }`
 * with no agency OR. Same SUPER + non-empty gating as the OR-form.
 *
 * Phase F2 (SPIKE-010). Use this in services where Prisma rejects the
 * OR-form with "Unknown argument `agency`".
 */
export function buildSuperUserTenantWhereDirect(
  caller: TenantCaller,
  requestedTenantId: string | undefined | null,
): { tenantId: string } | null {
  if (!isPlatformAuthority(caller)) {
    narrowTenantSelection(caller, requestedTenantId); // BD-05: rejects a foreign selection
    return null;
  }
  const tenantId = (requestedTenantId ?? '').trim();
  if (!tenantId) return null;
  return { tenantId };
}

/**
 * Validate that a SUPER USER-supplied tenantId refers to a real tenant.
 * For non-platform callers a tenantId other than their selected tenant is
 * rejected (403, BD-05). No-op when no tenantId was supplied. Throws a clear
 * 400 for an unknown tenant otherwise.
 *
 * `tenantDelegate` is `prisma.tenant` (the global, non-pilot client).
 */
export async function assertRequestedTenantExists(
  caller: TenantCaller,
  requestedTenantId: string | undefined | null,
  tenantDelegate: { findUnique: (args: any) => Promise<any> },
): Promise<void> {
  if (!isPlatformAuthority(caller)) {
    narrowTenantSelection(caller, requestedTenantId); // BD-05: 403 for a foreign selection
    return;
  }
  const tenantId = (requestedTenantId ?? '').trim();
  if (!tenantId) return;
  const found = await tenantDelegate.findUnique({ where: { id: tenantId }, select: { id: true } });
  if (!found) {
    throw new BadRequestException({
      code: 'TENANT.NOT_FOUND',
      message: 'Selected tenant does not exist.',
      params: { tenantId },
    });
  }
}
