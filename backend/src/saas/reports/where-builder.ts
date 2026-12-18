/**
 * Tenant-safe WHERE composer.
 *
 * Generates a clause of the shape:
 *   <primary>.<tenantColumn> = $1
 *   [ AND <primary>.<agencyColumn> IN ($2, ...) ]
 *   [ AND <primary>."deletedAt" IS NULL ]
 *   [ AND <user filters AND-only, parameterised> ]
 *
 * The tenant term is ALWAYS first. User filters can never displace it.
 *
 * Doc 105 PR-02 (a): with `ctx.ownerTenantTerm` set, the tenant term is
 *   (<primary>.<tenantColumn> = $1 OR (<primary>.<tenantColumn> IS NULL AND <owner term>))
 * so a row whose stored tenant is NULL counts when its OWNER is in the tenant,
 * as in the legacy engine. The owner term is part of the same term: the
 * stored-column comparison is never relaxed without it.
 *
 * Doc 105 PR-03 (a): with `ctx.agencyScope` set, the agency term follows that
 * scope (list parity, decided by the report engine per source and caller)
 * instead of `agencyIds`; see `AgencyScope`.
 * Identifiers are quoted via `colRef`. Values are positional parameters.
 * Operators are an allow-listed enum.
 */
import { SourceDef, FieldDef } from './source-def.types';
import { ALLOWED_OPS, assertOp, assertUuid, colRef, looksLikeUnsafeSql } from './sql-guards';

export interface UserFilter {
  /** A field name from `SourceDef.fields`. */
  field: string;
  op:
    | '=' | '!=' | '<' | '<=' | '>' | '>='
    | 'ILIKE' | 'IN' | 'BETWEEN' | 'IS NULL' | 'IS NOT NULL';
  /** Value(s) — type-checked against field.type by the caller. */
  value?: unknown;
  /** For BETWEEN / IN. */
  values?: unknown[];
}

export interface BuildContext {
  /** Active tenant id from `TenantContext.current()`. */
  tenantId: string;
  /** Optional set of agencies the caller is scoped to. Empty array = full tenant. */
  agencyIds?: ReadonlyArray<string>;
  /** Whether the caller has platform-admin privileges. */
  platformAdmin: boolean;
  /**
   * Doc 105 PR-02 (a): owner attribution of rows whose stored tenant is NULL.
   * Returns a SQL term that compares the owner-attributed tenant of `table`
   * aliased `alias` with the tenant parameter `$1` (the report engine passes
   * `consistencyTerms`, the legacy engine's rule). Used for the primary table
   * here and for every tenant-aware join (`renderJoin`). Unset: the stored
   * column alone decides, as before.
   */
  ownerTenantTerm?: (table: string, alias: string) => string;
  /**
   * Doc 105 PR-03 (a): the agency restriction of this source for this caller,
   * as the list pages apply it. When set, it replaces `agencyIds`.
   */
  agencyScope?: AgencyScope;
}

/**
 * Doc 105 PR-03 (a): the agency restriction of one report.
 *   - `none`: no agency term (the tenant term still applies).
 *   - `deny`: no row (e.g. an agency-bound role without an agency).
 *   - `agency`: `<primary>.<agencyColumn> = <agencyId>`; with
 *     `employeeViewGrants`, also the employees granted to that agency with
 *     `canView` (`employee_agency_access`), as the employees list does.
 * A scope on a source without an agency column is refused (fail closed),
 * except `none`.
 */
export type AgencyScope =
  | { kind: 'none' }
  | { kind: 'deny' }
  | { kind: 'agency'; agencyId: string; employeeViewGrants?: boolean };

/**
 * Doc 105 PR-02 (a): `<stamp> = <param>`, or, for a row whose stored tenant
 * is NULL, the owner term. Fails closed on an owner term that does not compare
 * with the tenant parameter.
 */
export function attributedTenantSql(
  stampRef: string,
  ownerTenantTerm: (table: string, alias: string) => string,
  table: string,
  alias: string,
  param: string,
): string {
  const owner = ownerTenantTerm(table, alias);
  if (!/^\$\d+$/.test(param) || typeof owner !== 'string' || !owner.endsWith(`= ${param}`) || owner.includes(';')) {
    throw new Error(`owner tenant term for "${table}" must compare with ${param}`);
  }
  return `(${stampRef} = ${param} OR (${stampRef} IS NULL AND (${owner})))`;
}

export interface BuiltWhere {
  sql: string;
  params: unknown[];
}

export function buildTenantSafeWhere(
  src: SourceDef,
  filters: ReadonlyArray<UserFilter>,
  ctx: BuildContext,
): BuiltWhere {
  if (src.platformAdminOnly && !ctx.platformAdmin) {
    throw new Error(`Source "${src.key}" is platform-admin only`);
  }
  if (!src.tenantColumn) {
    throw new Error(`Source "${src.key}" missing tenantColumn`);
  }

  const params: unknown[] = [];
  const parts: string[] = [];

  // 1. Tenant filter — ALWAYS the first AND-term.
  params.push(assertUuid(ctx.tenantId, 'BuildContext.tenantId'));
  const tenantRef = colRef(src.primaryAlias, src.tenantColumn);
  parts.push(ctx.ownerTenantTerm
    ? attributedTenantSql(tenantRef, ctx.ownerTenantTerm, src.primaryTable, src.primaryAlias, `$${params.length}`)
    : `${tenantRef} = $${params.length}`);

  // 2. Agency-scope filter.
  if (ctx.agencyScope) {
    const scope = ctx.agencyScope;
    if (scope.kind === 'deny') {
      parts.push('FALSE');
    } else if (scope.kind === 'agency') {
      if (!src.agencyColumn) throw new Error(`Source "${src.key}" has no agencyColumn for an agency scope`);
      if (scope.employeeViewGrants && src.primaryTable !== 'employees') {
        throw new Error(`Source "${src.key}": employee view grants apply to the employees table only`);
      }
      params.push(assertUuid(scope.agencyId, 'BuildContext.agencyScope.agencyId'));
      const p = `$${params.length}`;
      const own = `${colRef(src.primaryAlias, src.agencyColumn)} = ${p}`;
      parts.push(scope.employeeViewGrants
        ? `(${own} OR ${colRef(src.primaryAlias, 'id')} IN (SELECT "g"."employeeId" FROM "employee_agency_access" "g" WHERE "g"."agencyId" = ${p} AND "g"."canView" = true))`
        : own);
    } else if (scope.kind !== 'none') {
      throw new Error('unknown agency scope');
    }
  } else if (src.agencyColumn && ctx.agencyIds && ctx.agencyIds.length > 0) {
    const placeholders: string[] = [];
    for (const a of ctx.agencyIds) {
      params.push(assertUuid(a, 'BuildContext.agencyIds[]'));
      placeholders.push(`$${params.length}`);
    }
    parts.push(`${colRef(src.primaryAlias, src.agencyColumn)} IN (${placeholders.join(', ')})`);
  }

  // 3. Soft-delete filter.
  if (src.softDelete) {
    parts.push(`${colRef(src.primaryAlias, 'deletedAt')} IS NULL`);
  }

  // 4. User filters — AND-only, allow-listed operators, whitelisted fields.
  for (const f of filters) {
    const def: FieldDef | undefined = src.fields[f.field];
    if (!def) throw new Error(`unknown field: ${JSON.stringify(f.field)}`);
    assertOp(f.op);
    const lhs = colRef(def.alias, def.dbCol);

    if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') {
      parts.push(`${lhs} ${f.op}`);
    } else if (f.op === 'IN') {
      const arr = f.values ?? (Array.isArray(f.value) ? (f.value as unknown[]) : []);
      if (arr.length === 0) throw new Error(`IN requires non-empty array for field ${f.field}`);
      const placeholders: string[] = [];
      for (const v of arr) {
        if (typeof v === 'string' && looksLikeUnsafeSql(v)) {
          throw new Error(`refusing unsafe value for ${f.field}`);
        }
        params.push(v);
        placeholders.push(`$${params.length}`);
      }
      parts.push(`${lhs} IN (${placeholders.join(', ')})`);
    } else if (f.op === 'BETWEEN') {
      const [a, b] = f.values ?? [];
      if (a === undefined || b === undefined) throw new Error(`BETWEEN requires [from, to]`);
      params.push(a, b);
      parts.push(`${lhs} BETWEEN $${params.length - 1} AND $${params.length}`);
    } else {
      if (typeof f.value === 'string' && looksLikeUnsafeSql(f.value)) {
        throw new Error(`refusing unsafe value for ${f.field}`);
      }
      params.push(f.value);
      parts.push(`${lhs} ${f.op} $${params.length}`);
    }
  }

  return { sql: parts.join(' AND '), params };
}

/**
 * For consumers that prefer a Prisma `Sql` payload — small adapter.
 * Phase 3 will wire this through `TenantPrismaService.withTenant(...)`.
 *
 * Stays as a string + params here to keep the dormant module dependency-
 * free. Adapter lives in the wiring step.
 */
export function buildTenantSafeWhereDebug(
  src: SourceDef,
  filters: ReadonlyArray<UserFilter>,
  ctx: BuildContext,
): { sql: string; params: unknown[] } {
  return buildTenantSafeWhere(src, filters, ctx);
}
