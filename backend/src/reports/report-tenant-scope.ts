/**
 * Phase 1.3 (SEC-08) — mandatory tenant predicate of the report engine.
 *
 * Every table a report reads (the primary table AND every joined table) is
 * restricted to the caller's SESSION tenant by an expression that resolves
 * the row's OWNER tenant the same way the record policies do:
 *   - the row's own tenantId when stamped;
 *   - otherwise its owner's tenant (person → own stamp, else agency;
 *     entity-typed rows → the EMPLOYEE / APPLICANT they belong to;
 *     vehicle-scoped rows → the vehicle).
 * A row whose tenant cannot be resolved is EXCLUDED (fail closed; BD-09
 * decides whether NULL-stamped data is corrected). The predicate is added by
 * the engine itself, independently of the report's own filters, of the
 * TENANT_SAFE_REPORTS_ENABLED flag and of the tenant pilot.
 *
 * A table without a mapping here cannot be scoped safely: a report on it is
 * REFUSED for tenant callers (`REPORT.SOURCE_NOT_TENANT_SCOPED`). Global
 * reference tables (document_types) carry no tenant and need no predicate.
 *
 * Platform principals (PlatformAdmin row, level covering the request) keep
 * the cross-tenant engine (platform reporting is a platform capability).
 */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasPlatformAuthority } from '../auth/tenant-authority';

/**
 * Phase 2 Package E (REV-045) — stored tenant vs ownership.
 *
 * A row is attributed to a tenant only when its stored `tenantId` and the
 * tenant of what owns it AGREE. When both are known and differ, the row is
 * in conflict and is excluded for every tenant caller: the expression yields
 * CONFLICT, a value no tenant id can equal. When only one side is known, it
 * decides (legacy unstamped rows keep working through their owner); when
 * neither is known the row is excluded (fail closed, as before).
 *
 * The rule applies to the primary table and to every joined table, in the
 * default engine and in the tenant-safe runtime (`consistencyTerms`).
 */
const CONFLICT = `'!tenant-conflict'`;
const consistent = (stamp: string, owner: string) =>
  `(CASE WHEN (${stamp}) IS NOT NULL AND (${owner}) IS NOT NULL AND (${stamp}) <> (${owner}) THEN ${CONFLICT} ` +
  `ELSE COALESCE(${stamp}, ${owner}) END)`;
/** Tenant of a person (employee / applicant): its own stamp vs its agency's tenant. */
const personTenant = (table: 'employees' | 'applicants', idExpr: string) =>
  `(SELECT ${consistent('x."tenantId"', 'xa."tenantId"')} FROM "${table}" x LEFT JOIN "agencies" xa ON xa.id = x."agencyId" WHERE x.id = ${idExpr})`;
const entityOwnerTenant = (a: string) =>
  `(CASE ${a}."entityType"::text WHEN 'EMPLOYEE' THEN ${personTenant('employees', `${a}."entityId"`)} ` +
  `WHEN 'APPLICANT' THEN ${personTenant('applicants', `${a}."entityId"`)} ` +
  `WHEN 'AGENCY' THEN (SELECT xg."tenantId" FROM "agencies" xg WHERE xg.id = ${a}."entityId") ` +
  `WHEN 'ATTENDANCE' THEN (SELECT ${consistent('xr."tenantId"', personTenant('employees', 'xr."employeeId"'))} FROM "attendance_records" xr WHERE xr.id = ${a}."entityId") ` +
  `ELSE NULL END)`;
const vehicleTenant = (idExpr: string) =>
  `(SELECT ${consistent('xv."tenantId"', 'xva."tenantId"')} FROM "vehicles" xv LEFT JOIN "agencies" xva ON xva.id = xv."agencyId" WHERE xv.id = ${idExpr})`;
const agencyTenant = (a: string) => `(SELECT xa."tenantId" FROM "agencies" xa WHERE xa.id = ${a}."agencyId")`;

/**
 * Phase 2B (PHASE2A-PD-1, doc 107 §5): the ownership derivation of a financial
 * record, exposed as its two halves for the independent platform financial
 * review — the STORED tenant and the DERIVED owner tenant, the very
 * expressions `consistent()` compares for `financial_records` below. The review
 * shows both separately and classifies the pair; it never writes either back.
 * `OWNER_TENANT_CONFLICT` is the value the owner expression yields when the
 * owner itself is inconsistent (a person whose stamp and agency disagree).
 */
export const OWNER_TENANT_CONFLICT = '!tenant-conflict';
export function financialRecordOwnershipSql(alias: string): { stored: string; owner: string } {
  const a = `"${alias.replace(/"/g, '')}"`;
  return { stored: `${a}."tenantId"`, owner: entityOwnerTenant(a) };
}

/** table → owner-tenant SQL expression for alias `a` (null = global reference data). */
const TENANT_EXPR: Record<string, ((a: string) => string) | null> = {
  employees:           (a) => consistent(`${a}."tenantId"`, agencyTenant(a)),
  applicants:          (a) => consistent(`${a}."tenantId"`, agencyTenant(a)),
  agencies:            (a) => `${a}."tenantId"`,
  documents:           (a) => consistent(`${a}."tenantId"`, entityOwnerTenant(a)),
  compliance_alerts:   (a) => consistent(`${a}."tenantId"`, entityOwnerTenant(a)),
  visas:               (a) => consistent(`${a}."tenantId"`, entityOwnerTenant(a)),
  financial_records:   (a) => consistent(`${a}."tenantId"`, entityOwnerTenant(a)),
  work_permits:        (a) => consistent(`${a}."tenantId"`, personTenant('employees', `${a}."employeeId"`)),
  attendance_records:  (a) => consistent(`${a}."tenantId"`, personTenant('employees', `${a}."employeeId"`)),
  vehicles:            (a) => consistent(`${a}."tenantId"`, agencyTenant(a)),
  workshops:           (a) => `${a}."tenantId"`,
  maintenance_records: (a) => consistent(`${a}."tenantId"`, vehicleTenant(`${a}."vehicleId"`)),
  workflows:           (a) => `${a}."tenantId"`,
  job_ads:             (a) => `${a}."tenantId"`,
  document_types:      null, // global reference data
};

export interface ReportCaller {
  id?: string;
  agencyId?: string | null;
  tenantId?: string | null;
  agencyIsSystem?: boolean;
  /** Phase 7A-RBAC (B6): the role held in the selected tenant (JwtStrategy). */
  roleId?: string | null;
  roleSource?: string;
  /** Doc 105 PR-03 (a): the role name in the selected tenant (JwtStrategy `role`), for the agency scope of the safe runtime. */
  role?: string | null;
}

/** The tenant a report runs for: null = platform (unscoped); throws when a tenant caller has none. */
export function reportTenantOf(caller: ReportCaller | undefined): string | null {
  if (hasPlatformAuthority(caller as any)) return null;
  const own = (caller?.tenantId ?? '').toString().trim();
  if (!own) {
    throw new ForbiddenException({ code: 'REPORT.TENANT_REQUIRED', message: 'Select a tenant before running reports' });
  }
  return own;
}

/** Predicate for one table (primary or joined); null = no predicate needed. */
export function tableTenantPredicate(table: string, alias: string, tenantId: string): Prisma.Sql | null {
  if (!(table in TENANT_EXPR)) {
    throw new BadRequestException({
      code: 'REPORT.SOURCE_NOT_TENANT_SCOPED',
      message: 'This data source cannot be restricted to your tenant and is not available',
      params: { table },
    });
  }
  const expr = TENANT_EXPR[table];
  if (!expr) return null;
  return Prisma.sql`(${Prisma.raw(expr(alias))}) = ${tenantId}`;
}

/** Every table name the engine knows how to scope (used by the source list). */
export function isTenantScopable(table: string): boolean {
  return table in TENANT_EXPR;
}

/**
 * Phase 2 Package E (REV-045): the same stored-tenant / ownership rule for
 * the tenant-safe runtime, as raw SQL terms comparing against the runtime's
 * tenant parameter (`$1`). One term per mapped table (primary and joined);
 * an unmapped table is refused like in the default engine.
 */
export function consistencyTerms(tables: ReadonlyArray<{ table: string; alias: string }>, tenantParam = '$1'): string[] {
  const out: string[] = [];
  for (const { table, alias } of tables) {
    if (!(table in TENANT_EXPR)) {
      throw new BadRequestException({
        code: 'REPORT.SOURCE_NOT_TENANT_SCOPED',
        message: 'This data source cannot be restricted to your tenant and is not available',
        params: { table },
      });
    }
    const expr = TENANT_EXPR[table];
    if (expr) out.push(`(${expr(`"${alias.replace(/"/g, '')}"`)}) = ${tenantParam}`);
  }
  return out;
}
