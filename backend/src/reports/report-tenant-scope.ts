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

const personTenant = (table: 'employees' | 'applicants', idExpr: string) =>
  `(SELECT COALESCE(x."tenantId", xa."tenantId") FROM "${table}" x LEFT JOIN "agencies" xa ON xa.id = x."agencyId" WHERE x.id = ${idExpr})`;
const entityOwnerTenant = (a: string) =>
  `(CASE ${a}."entityType"::text WHEN 'EMPLOYEE' THEN ${personTenant('employees', `${a}."entityId"`)} ` +
  `WHEN 'APPLICANT' THEN ${personTenant('applicants', `${a}."entityId"`)} ` +
  `WHEN 'AGENCY' THEN (SELECT xg."tenantId" FROM "agencies" xg WHERE xg.id = ${a}."entityId") ` +
  `WHEN 'ATTENDANCE' THEN (SELECT COALESCE(xr."tenantId", ${personTenant('employees', 'xr."employeeId"')}) FROM "attendance_records" xr WHERE xr.id = ${a}."entityId") ` +
  `ELSE NULL END)`;
const vehicleTenant = (idExpr: string) =>
  `(SELECT COALESCE(xv."tenantId", xva."tenantId") FROM "vehicles" xv LEFT JOIN "agencies" xva ON xva.id = xv."agencyId" WHERE xv.id = ${idExpr})`;

/** table → owner-tenant SQL expression for alias `a` (null = global reference data). */
const TENANT_EXPR: Record<string, ((a: string) => string) | null> = {
  employees:           (a) => `COALESCE(${a}."tenantId", (SELECT xa."tenantId" FROM "agencies" xa WHERE xa.id = ${a}."agencyId"))`,
  applicants:          (a) => `COALESCE(${a}."tenantId", (SELECT xa."tenantId" FROM "agencies" xa WHERE xa.id = ${a}."agencyId"))`,
  agencies:            (a) => `${a}."tenantId"`,
  documents:           (a) => `COALESCE(${a}."tenantId", ${entityOwnerTenant(a)})`,
  compliance_alerts:   (a) => `COALESCE(${a}."tenantId", ${entityOwnerTenant(a)})`,
  visas:               (a) => `COALESCE(${a}."tenantId", ${entityOwnerTenant(a)})`,
  financial_records:   (a) => `COALESCE(${a}."tenantId", ${entityOwnerTenant(a)})`,
  work_permits:        (a) => `COALESCE(${a}."tenantId", ${personTenant('employees', `${a}."employeeId"`)})`,
  attendance_records:  (a) => `COALESCE(${a}."tenantId", ${personTenant('employees', `${a}."employeeId"`)})`,
  vehicles:            (a) => `COALESCE(${a}."tenantId", (SELECT xa."tenantId" FROM "agencies" xa WHERE xa.id = ${a}."agencyId"))`,
  workshops:           (a) => `${a}."tenantId"`,
  maintenance_records: (a) => `COALESCE(${a}."tenantId", ${vehicleTenant(`${a}."vehicleId"`)})`,
  workflows:           (a) => `${a}."tenantId"`,
  job_ads:             (a) => `${a}."tenantId"`,
  document_types:      null, // global reference data
};

export interface ReportCaller {
  id?: string;
  agencyId?: string | null;
  tenantId?: string | null;
  agencyIsSystem?: boolean;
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
