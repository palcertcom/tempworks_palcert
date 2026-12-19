/**
 * Doc 105 PR-03 (a), "list parity" (product-owner decision 2026-12-18):
 * the tenant-safe report runtime restricts a report to the agencies the
 * same user sees in the corresponding list page, and no further.
 *
 *   source primary table | non-platform user of agency X sees
 *   ---------------------+------------------------------------------------
 *   employees            | agency X plus employees granted to X with canView
 *                        |   (employees.service listWhere)
 *   applicants           | agency X (applicants.service findAll)
 *   agencies             | agency X for the agency-bound roles (Agency
 *                        |   Manager, Agency User; none without an agency);
 *                        |   every agency of the tenant for other roles
 *                        |   (agencies.service findAll)
 *   vehicles             | no agency restriction (vehicles list)
 *
 * Platform users (platform authority, `agencyIsSystem === true`) and users
 * without an agency get no agency restriction, as in the lists. The tenant
 * term always applies: this decides the agency term only.
 *
 * The rules are written out here, not imported, because the list services
 * keep theirs private. Test 77 (D105-PR03-LIST-PARITY-01) compares the
 * report with the list endpoints for the same users, so a change on either
 * side that breaks parity fails the suite.
 *
 * A source with an agency column whose primary table is not listed above
 * keeps the narrowest scope, own agency only (fail closed). Likewise for the
 * agencies source when the caller carries no role name: the list would treat
 * it as a tenant-level role; the report treats it as agency-bound, so a caller
 * built without its role (e.g. a new controller path) sees less, never more.
 * Every real report user has a role: `reports:read` comes from one.
 */
import { Prisma } from '@prisma/client';
import type { AgencyScope } from '../saas/reports/where-builder';
import { hasPlatformAuthority } from '../auth/tenant-authority';

export interface AgencyScopeCaller {
  agencyId?: string | null;
  agencyIsSystem?: boolean;
  tenantId?: string | null;
  /** The role name in the selected tenant (JwtStrategy `role`). */
  role?: string | null;
}

interface AgencyScopedSource {
  primaryTable: string;
  agencyColumn: string | null;
}

/** agencies.service `isAgencyBoundRole`: roles bound to one recruitment agency. */
export function isAgencyBoundRole(role: string | null | undefined): boolean {
  const r = (role ?? '').toString().trim().toLowerCase();
  return r === 'agency manager' || r === 'agency user';
}

export function reportAgencyScope(def: AgencyScopedSource, caller: AgencyScopeCaller | undefined): AgencyScope {
  if (!def.agencyColumn) return { kind: 'none' };
  if (hasPlatformAuthority(caller)) return { kind: 'none' };
  const agencyId = (caller?.agencyId ?? '').toString().trim();

  switch (def.primaryTable) {
    case 'vehicles':
      return { kind: 'none' };
    case 'agencies':
      if (!(caller?.role ?? '').toString().trim() || isAgencyBoundRole(caller?.role)) {
        return agencyId ? { kind: 'agency', agencyId } : { kind: 'deny' };
      }
      if ((caller?.tenantId ?? '').toString().trim()) return { kind: 'none' };
      // No tenant on the token: own agency only, as the agencies list does.
      return agencyId ? { kind: 'agency', agencyId } : { kind: 'none' };
    case 'employees':
      return agencyId ? { kind: 'agency', agencyId, employeeViewGrants: true } : { kind: 'none' };
    case 'applicants':
      return agencyId ? { kind: 'agency', agencyId } : { kind: 'none' };
    default:
      return agencyId ? { kind: 'agency', agencyId } : { kind: 'none' };
  }
}

/**
 * Phase 2B (PHASE2A-PD-4 = B, approved 2026-12-19; doc 107): the default
 * report engine applies the SAME agency scope. The decision is always
 * `reportAgencyScope` above (one policy, no copy); this only renders the
 * decided scope as a parameterized `Prisma.Sql` term on the primary table, with
 * the semantics of `buildTenantSafeWhere` (where-builder.ts): `deny` → FALSE;
 * `agency` → own agency, or for employees own agency OR a canView grant to it.
 * The term goes into WHERE, so it applies before filtering, grouping,
 * aggregation, sorting, paging, counting and export.
 */
export const AGENCY_SCOPED_TABLES: ReadonlySet<string> = new Set(['employees', 'applicants', 'agencies', 'vehicles']);

export function agencyScopeSql(
  scope: AgencyScope,
  def: { primaryTable: string; primaryAlias: string; agencyColumn: string | null },
): Prisma.Sql | null {
  if (scope.kind === 'none') return null;
  if (scope.kind === 'deny') return Prisma.sql`FALSE`;
  if (scope.kind !== 'agency') throw new Error('unknown agency scope');
  if (!def.agencyColumn) throw new Error(`table "${def.primaryTable}" has no agency column for an agency scope`);
  if (scope.employeeViewGrants && def.primaryTable !== 'employees') {
    throw new Error(`table "${def.primaryTable}": employee view grants apply to the employees table only`);
  }
  const alias = def.primaryAlias.replace(/"/g, '');
  const column = def.agencyColumn.replace(/"/g, '');
  const own = Prisma.sql`${Prisma.raw(`"${alias}"."${column}"`)} = ${scope.agencyId}`;
  if (!scope.employeeViewGrants) return own;
  return Prisma.sql`(${own} OR ${Prisma.raw(`"${alias}"."id"`)} IN (SELECT "g"."employeeId" FROM "employee_agency_access" "g" WHERE "g"."agencyId" = ${scope.agencyId} AND "g"."canView" = true))`;
}
