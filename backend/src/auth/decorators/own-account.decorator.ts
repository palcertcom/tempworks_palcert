import { SetMetadata } from '@nestjs/common';

/**
 * Phase 7A-RBAC (S-1, approved 2026-12-06) — the dedicated OwnAccount policy.
 *
 * Marks a self-service route whose target is ALWAYS the authenticated
 * principal's own account (profile read/update, preferences, own photo). It
 * replaces the user-ADMINISTRATION requirements (`users:read|update|create`)
 * these routes used to declare; no `users:*` permission is needed or granted.
 *
 * It is not an authentication-only bypass. RolesGuard applies, for an
 * OwnAccount route:
 *   - an authenticated principal (JwtStrategy: ACTIVE, not deleted, valid
 *     session, current membership of the selected tenant);
 *   - BD-45: a principal without platform authority for this request and
 *     without a selected tenant is refused (TENANT.ASSOCIATION_REQUIRED);
 *   - no role and no permission condition — and the route must not declare
 *     any: OwnAccount together with @Roles/@RequirePermission/@PlatformOnly
 *     is refused (fail closed, misconfiguration).
 * The handler must derive the target from `@CurrentUser('id')` only and the
 * service must apply the field allowlist (UpdateProfileDto /
 * UpdatePreferencesDto). The route inventory reports the composition
 * `own-account`.
 */
export const OWN_ACCOUNT_KEY = 'tw:own-account';
export const OwnAccount = () => SetMetadata(OWN_ACCOUNT_KEY, true);
