import { useState, useEffect, useMemo } from 'react';
import { getCurrentUser, tenantsApi } from '../services/api';

/**
 * SUPER USER tenant filter state for cross-tenant list screens
 * (Applicants / Candidates / Employees). Mirrors the User Management
 * filter pattern.
 *
 * Visibility/authority:
 *   • `isPlatformSuper` is true only for platform admins at SUPER level
 *     (currentUser.platformAdmin.level === 'SUPER'; the System Admin role-name
 *     bypass is removed — Phase 1.2 BD-01/BD-05). Only then is the
 *     filter shown and a tenantId ever sent.
 *   • Defaults to the active tenant (never "All Tenants").
 *   • Empty `tenantFilter` for a SUPER user == "All Tenants".
 *
 * The backend is the final authority — it ignores tenantId from any
 * non-platform caller regardless of what the client sends.
 */
export interface SuperUserTenantFilter {
  isPlatformSuper: boolean;
  /**
   * Phase 1.3 (REV-038, BD-05): a non-platform user with more than one
   * tenant membership may pick "All Tenants" (= the tenants they are
   * authorized for, derived by the server) or one of their tenants — only on
   * views that support the aggregate scope (`{ aggregate: true }`).
   */
  canAggregate: boolean;
  /** Show the tenant filter (platform SUPER, or canAggregate). */
  showTenantFilter: boolean;
  tenantFilter: string;
  setTenantFilter: (id: string) => void;
  tenantOptions: Array<{ id: string; name: string }>;
  tenantNameById: Record<string, string>;
  /** True when a SUPER user has selected "All Tenants" (cleared the filter). */
  showAllTenants: boolean;
  loadError: boolean;
  /** Resolve a record's tenant display name via its agency.tenantId / tenantId. */
  resolveTenantName: (record: any) => string;
  /** Apply the tenant filter to a list-query params object (mutates + returns). */
  applyToParams: <T extends Record<string, any>>(params: T) => T;
}

/**
 * Phase 2 (BD-25): `defaultAll` starts the view on "All authorized tenants"
 * (empty selection) instead of the active tenant. The server derives the
 * authorized set (BD-05); a single-tenant user sees its own tenant either way.
 */
export function useSuperUserTenantFilter(opts: { aggregate?: boolean; defaultAll?: boolean; initialTenantId?: string | null; restoreTenantFilter?: string | null } = {}): SuperUserTenantFilter {
  const currentUser = getCurrentUser();
  // Phase 1.2 (BD-01 / BD-05): the cross-tenant filter is offered only to a
  // PlatformAdmin at SUPER level — the "System Admin" role is a tenant
  // administrator and no longer counts (the role-name bypass is removed). The
  // backend rejects a foreign tenant selection from any non-platform principal
  // (TENANT.SELECTION_NOT_AUTHORIZED) and is the final authority; lower
  // platform levels keep their server-side read scope without this picker.
  const isPlatformSuper = (currentUser as any)?.platformAdmin?.level === 'SUPER';

  const initialTenantId =
    (currentUser as any)?.activeTenantId
    ?? (currentUser as any)?.primaryTenantId
    ?? (currentUser?.memberships?.[0]?.tenantId)
    ?? '';

  const memberships = Array.isArray(currentUser?.memberships) ? currentUser!.memberships! : [];
  const canAggregate = !isPlatformSuper && opts.aggregate === true && memberships.length > 1;
  const showTenantFilter = isPlatformSuper || canAggregate;

  // Phase 2 (TW-007 / TW-003): a deep link may carry the tenant the source
  // view counted (e.g. a dashboard card). Only honoured where the picker is
  // offered; the server still validates the selection (BD-05).
  const linked = (opts.initialTenantId ?? '').trim();
  // Phase 2 (TW-003, BD-18): returning to a list restores the selection the
  // user left ('' = All authorized tenants); the server re-validates it.
  const restored = typeof opts.restoreTenantFilter === 'string' ? opts.restoreTenantFilter : null;
  const [tenantFilter, setTenantFilter] = useState<string>(
    showTenantFilter ? (restored ?? (linked || (!opts.defaultAll ? initialTenantId : ''))) : '',
  );
  const [tenantOptions, setTenantOptions] = useState<Array<{ id: string; name: string }>>(
    Array.isArray(currentUser?.memberships)
      ? currentUser!.memberships!.map(m => ({ id: m.tenantId, name: m.name }))
      : [],
  );
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!isPlatformSuper) return;
    tenantsApi.list({ limit: 500 })
      .then((res: any) => {
        const rows = Array.isArray(res?.data) ? res.data : [];
        setTenantOptions(rows.map((r: any) => ({ id: r.id, name: r.name })));
      })
      .catch(() => setLoadError(true));
  }, [isPlatformSuper]);

  const tenantNameById = useMemo(
    () => Object.fromEntries(tenantOptions.map(o => [o.id, o.name])),
    [tenantOptions],
  );

  const showAllTenants = showTenantFilter && !tenantFilter;

  const resolveTenantName = (record: any): string => {
    const id = record?.agency?.tenantId ?? record?.tenantId ?? '';
    return id ? (tenantNameById[id] ?? id) : '—';
  };

  const applyToParams = <T extends Record<string, any>>(params: T): T => {
    if (isPlatformSuper && tenantFilter) (params as any).tenantId = tenantFilter;
    // Non-platform aggregate view: '' = "All Tenants" (the server derives the
    // authorized set); a tenant id narrows to that tenant. The server rejects
    // any tenant outside the user's authorized scope.
    if (canAggregate) {
      if (tenantFilter) (params as any).tenantId = tenantFilter;
      else (params as any).tenantScope = 'all';
    }
    return params;
  };

  return {
    isPlatformSuper, canAggregate, showTenantFilter, tenantFilter, setTenantFilter, tenantOptions,
    tenantNameById, showAllTenants, loadError, resolveTenantName, applyToParams,
  };
}
