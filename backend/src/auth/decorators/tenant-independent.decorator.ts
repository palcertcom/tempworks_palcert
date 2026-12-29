import { SetMetadata } from '@nestjs/common';

/**
 * Phase 7A (BD-45, approved 2026-12-05) — an authenticated endpoint that a
 * principal WITHOUT a selected tenant may still use, because it touches only
 * the caller's own account (who am I, log out, change password, 2FA, choose
 * a tenant). Every other authenticated endpoint is refused to a
 * non-platform principal that has no authorized tenant association
 * (RolesGuard, TENANT.ASSOCIATION_REQUIRED). Do not mark an endpoint that
 * reads or changes company data.
 */
export const TENANT_INDEPENDENT_KEY = 'tw:tenant-independent';
export const TenantIndependent = () => SetMetadata(TENANT_INDEPENDENT_KEY, true);
