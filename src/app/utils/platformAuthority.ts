/**
 * Phase 1.2 (BD-01) — client-side view of platform (cross-tenant) authority.
 *
 * "System Admin" is a tenant administrator. Operations whose effect is not
 * limited to one tenant (global settings, global roles, database backup and
 * cleanup, clearing every tenant's logs, global sweeps) need a PlatformAdmin
 * of a sufficient level; the backend enforces this (AUTH.PLATFORM_ADMIN_REQUIRED).
 * These helpers only hide controls the backend would reject — they are never
 * the enforcement.
 *
 * Levels (as /auth/me reports them in `platformAdmin.level`):
 *   SUPPORT  — read across tenants
 *   OPERATOR — change platform-wide configuration
 *   SUPER    — destructive platform-wide operations
 */
export type PlatformLevel = 'SUPPORT' | 'OPERATOR' | 'SUPER';

const RANK: Record<string, number> = { NONE: 0, SUPPORT: 1, OPERATOR: 2, SUPER: 3 };

export function platformLevelOf(user: unknown): PlatformLevel | null {
  const level = (user as any)?.platformAdmin?.level;
  return level === 'SUPPORT' || level === 'OPERATOR' || level === 'SUPER' ? level : null;
}

/** True when the user's PlatformAdmin level is at least `level`. The role name is never consulted. */
export function hasPlatformLevel(user: unknown, level: PlatformLevel): boolean {
  const have = platformLevelOf(user);
  return !!have && RANK[have] >= RANK[level];
}
