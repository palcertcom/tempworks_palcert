import { useAuthContext } from '../contexts/AuthContext';
import { getCurrentUser } from '../services/api';

/**
 * Provides permission helpers based on the current user's permissions array.
 * Permissions are stored as "module:action" strings (e.g. "employees:create").
 *
 * Phase 7A (BD-07, approved 2026-12-05): no role-name bypass. A System Admin
 * sees an action only when /auth/me lists the permission — the same rule the
 * server applies (a revoked permission is hidden for System Admin too). The
 * server remains the authority; this only mirrors it.
 * Reads from reactive AuthContext so changes reflect immediately on re-render,
 * with a localStorage fallback while /auth/me is in-flight.
 */
export function usePermissions() {
  const { user: ctxUser } = useAuthContext();
  const user = ctxUser ?? getCurrentUser();
  const permissions = user?.permissions ?? [];

  const can = (module: string, action: string): boolean => {
    if (!user) return false;
    return permissions.includes(`${module}:${action}`);
  };

  return {
    canView: (module: string) => can(module, 'read'),
    canCreate: (module: string) => can(module, 'create'),
    canEdit: (module: string) => can(module, 'update'),
    canDelete: (module: string) => can(module, 'delete'),
    can,
  };
}
