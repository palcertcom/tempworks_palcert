/**
 * Tenant-safe SQL composer.
 *
 * Lives inside the runtime/ allow-listed directory so the raw-SQL
 * scanner does not flag the template-literal composition. All
 * identifiers come from the validated registry (`SourceDef`); all
 * values are positional parameters bound by `buildTenantSafeWhere`.
 *
 * Returns { sql, countSql, fromWhere, params, columns }; the integration point
 * in `backend/src/reports/reports.service.ts` runs them through a
 * single `$queryRawUnsafe` call (annotated `@tenant-reviewed`).
 */
import type { ShapeColumn, ReportShape } from '../../../reports/report-shape';
import { reportProjection } from './report-projection';
import { SourceDef } from '../source-def.types';
import { buildTenantSafeWhere, BuildContext, UserFilter } from '../where-builder';
import { colRef, ident } from '../sql-guards';
import { renderJoin } from '../join-builder';

export interface ComposeRequest {
  def: SourceDef;
  filters?: UserFilter[];
  /** Field names from `SourceDef.fields`. Empty = all fields. */
  columns?: (string | ShapeColumn)[];
  /** Page is 1-indexed. */
  page?: number;
  limit?: number;
  /** Optional sort. Field must be in `def.sortFields` if that list is set. */
  sort?: { field: string; direction: 'ASC' | 'DESC' };
  /**
   * Doc 104 RP-D5: the report's saved sort keys, in order. When non-empty
   * they take precedence over `sort`. Each field is validated like `sort`.
   */
  sorts?: { field: string; direction: 'ASC' | 'DESC' }[];
  /**
   * Doc 104 RP-D7: an explicit row offset (used by `TenantSafeReportsService`,
   * whose callers page by offset). When set, `page` does not move the window.
   */
  offset?: number;
  /**
   * Phase 2 Package E (REV-045): additional trusted AND-terms built by the
   * engine itself (stored-tenant / ownership consistency per table). They
   * may reference the tenant parameter `$1`; never user input.
   */
  engineTerms?: string[];
}

export interface ComposedReportSql {
  sql: string;
  shape: ReportShape;
  /**
   * For plain rows only: `SELECT count(*)::int AS n, <primary count>::int AS "primaryTotal" FROM …`.
   * `n` counts the rows the data query returns; `primaryTotal` the distinct
   * primary rows (doc 104 RP-D2 parity with the legacy engine).
   */
  countSql: string;
  /** `<FROM clause> WHERE <where>`, shared by the data and count statements. */
  fromWhere: string;
  params: unknown[];
  columns: { key: string; label: string; type: string }[];
  page: number;
  limit: number;
}

const MAX_LIMIT = 10_000;

export function composeReportSql(req: ComposeRequest, ctx: BuildContext): ComposedReportSql {
  const { def } = req;

  // Filter allow-list (when configured).
  if (def.allowedFilterFields && req.filters?.length) {
    const allowed = new Set(def.allowedFilterFields);
    for (const f of req.filters) {
      if (!allowed.has(f.field)) throw new Error(`filter not allowed for field: ${JSON.stringify(f.field)}`);
    }
  }

  const saved = req.sorts?.length ? req.sorts : (req.sort ? [req.sort] : []);
  const projection = reportProjection(def, req.columns,
    saved.map(s => ({ columnName: s.field, direction: s.direction })), req.filters ?? []);
  const { columns: selectCols, select: selectExpr, groupBy, shape } = projection;

  const built = buildTenantSafeWhere(def, req.filters ?? [], ctx);
  // The tenant term stays first; engine terms follow it, before user filters' effect is evaluated (AND is commutative).
  const where = req.engineTerms?.length
    ? { sql: [built.sql, ...req.engineTerms.map((t) => `(${t})`)].join(' AND '), params: built.params }
    : built;

  // Render joins using the structural builder. Track aliases as we go
  // so each join can only equate tenants with already-introduced ones.
  const knownAliases = new Set<string>([def.primaryAlias]);
  const joinFragments: string[] = [];
  const joinAliases: string[] = [];
  for (const j of def.tenantAwareJoins ?? []) {
    // Doc 105 PR-02 (a): the joins attribute NULL-stamped rows when the
    // context asks for it; the tenant parameter is always $1 (where-builder).
    const r = renderJoin(j, knownAliases, ctx.ownerTenantTerm ? { ownerTenantTerm: ctx.ownerTenantTerm, param: '$1' } : undefined);
    knownAliases.add(r.alias);
    joinAliases.push(r.alias);
    joinFragments.push(r.sql);
  }
  const fromClause = `${ident(def.primaryTable)} ${ident(def.primaryAlias)}`
    + (joinFragments.length ? ' ' + joinFragments.join(' ') : '');

  const orderTerms = shape === 'plain' ? plainOrder(req, def, joinAliases) : projection.order;
  const orderBy = orderTerms.length ? ` ORDER BY ${orderTerms.join(', ')}` : '';

  const page  = Math.max(1, req.page ?? 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, req.limit ?? 100));
  const offset = req.offset !== undefined ? Math.max(0, Math.floor(Number(req.offset) || 0)) : (page - 1) * limit;

  const fromWhere = `${fromClause} WHERE ${where.sql}`;
  const primaryCount = joinAliases.length ? `count(DISTINCT ${colRef(def.primaryAlias, 'id')})` : 'count(*)';
  const sql      = `SELECT ${selectExpr} FROM ${fromWhere}${groupBy}${orderBy} LIMIT ${limit} OFFSET ${offset}`;
  // The grouped count is over the whole filtered population, not the
  // page. The aggregate subquery yields one row even for empty input.
  const countSql = shape !== 'plain'
    ? `SELECT count(*)::int AS n FROM (SELECT ${shape === 'grouped' ? '1' : 'count(*)'} FROM ${fromWhere}${groupBy}) AS report_groups`
    : `SELECT count(*)::int AS n, ${primaryCount}::int AS "primaryTotal" FROM ${fromWhere}`;

  return {
    shape, sql, countSql, fromWhere, params: where.params,
    columns: selectCols.map((c) => ({
      key: c, label: def.fields[c]?.label ?? c, type: def.fields[c]?.type ?? 'string',
    })),
    page, limit,
  };
}


function plainOrder(req: ComposeRequest, def: SourceDef, joinAliases: string[]): string[] {
  // Sort (doc 104 RP-D5). The saved sort keys (`sorts`), else `sort`, else
  // def.defaultSort; every field must be in def.fields, and in def.sortFields
  // when that list exists. Without any of them the order is the legacy
  // engine's default, <primary>."createdAt" DESC.
  const requested = req.sorts?.length ? req.sorts : (req.sort ? [req.sort] : (def.defaultSort ? [def.defaultSort] : []));
  const orderTerms = requested.map((sort) => {
    const f = def.fields[sort.field];
    if (!f) throw new Error(`unknown sort field: ${JSON.stringify(sort.field)}`);
    if (def.sortFields && !def.sortFields.includes(sort.field)) {
      throw new Error(`sort not allowed for field: ${JSON.stringify(sort.field)}`);
    }
    if (sort.direction !== 'ASC' && sort.direction !== 'DESC') {
      throw new Error(`bad sort direction: ${JSON.stringify(sort.direction)}`);
    }
    return `${colRef(f.alias, f.dbCol)} ${sort.direction}`;
  });
  if (!orderTerms.length) orderTerms.push(`${colRef(def.primaryAlias, 'createdAt')} DESC`);
  // Doc 104 RP-D5 (§5.1): the row key makes the order total, so LIMIT/OFFSET
  // pages neither repeat nor skip a row. It is the primary table's id, then
  // the id of each joined table in join order: for these LEFT JOIN chains
  // every output row is one distinct combination of matched ids, or the one
  // NULL-extended row of an unmatched parent. Direction follows the first key.
  const keyDir = requested.length ? requested[0].direction : 'DESC';
  for (const alias of [def.primaryAlias, ...joinAliases]) orderTerms.push(`${colRef(alias, 'id')} ${keyDir}`);
  return orderTerms;
}
