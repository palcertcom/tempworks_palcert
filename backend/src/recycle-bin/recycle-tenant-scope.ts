/**
 * Phase 1.2 (BD-01, BD-03, BD-05) — caller-based tenant scope of the
 * recycle bin.
 *
 * Before Phase 1.2 the recycle bin scoped tenant-owned entities only when
 * the tenant read pilot was active (it is not in production), so with the
 * pilot off every role with recycle-bin access listed, restored and — as
 * "System Admin" — permanently deleted records of every tenant. The scope
 * now derives from the authenticated caller, independent of the pilot:
 *
 *   - internal principals and platform principals (PlatformAdmin whose level
 *     covers the request): every tenant (unchanged);
 *   - any other caller: records of its SELECTED tenant only. A record
 *     without a tenant is not reachable (BD-09 / BD-45 pending);
 *   - USER records follow the user's home agency tenant;
 *   - global catalogs (roles, document types, job types, maintenance types,
 *     workshops) are shared by every tenant: listing and restoring are
 *     unchanged, but PERMANENT deletion — which cascades into every tenant's
 *     data — needs platform authority.
 *
 * Documents keep the central DocumentAccessPolicy on top of this.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { NotFoundException } from '@nestjs/common';
import type { DocumentCaller } from '../documents/document-access.policy';
import { platformOnlyDenied } from '../auth/tenant-authority';
import { TENANT_SCOPED_ENTITIES } from './tenant-scope-map';

/** The caller of the current recycle-bin request (set by the service entry points). */
export const recycleCaller = new AsyncLocalStorage<DocumentCaller>();

/** Global catalogs whose permanent deletion affects every tenant. */
export const PLATFORM_ONLY_HARD_DELETE: ReadonlySet<string> = new Set([
  'ROLE', 'DOCUMENT_TYPE', 'JOB_TYPE', 'MAINTENANCE_TYPE', 'WORKSHOP',
]);

const MODEL_OF: Readonly<Record<string, string>> = Object.freeze({
  APPLICANT: 'applicant', EMPLOYEE: 'employee', AGENCY: 'agency',
  DOCUMENT: 'document', FINANCIAL_RECORD: 'financialRecord',
  JOB_AD: 'jobAd', NOTIFICATION: 'notification',
  VEHICLE: 'vehicle', VEHICLE_DOCUMENT: 'vehicleDocument',
  MAINTENANCE_RECORD: 'maintenanceRecord', USER: 'user',
});

function unrestricted(caller: DocumentCaller | undefined): boolean {
  return !caller || caller.kind === 'internal' || caller.platform === true;
}

/**
 * Prisma predicate for `entityType` rows the caller may see. `{}` = no
 * tenant restriction (platform, internal, global catalog). A missing caller
 * means a code path outside a request (none today) and is unrestricted, as
 * before; every HTTP entry point sets the caller.
 */
export function recycleTenantWhere(entityType: string, caller: DocumentCaller | undefined): Record<string, unknown> {
  if (unrestricted(caller)) return {};
  const tenant = (caller as any).selectedTenantId ?? null;
  if (TENANT_SCOPED_ENTITIES.has(entityType)) return { tenantId: tenant };
  if (entityType === 'USER') return tenant ? { agency: { tenantId: tenant } } : { id: { in: [] } };
  return {};
}

/**
 * By-id gate for restore / preview / permanent delete: 404 when the record
 * is outside the caller's scope (indistinguishable from a missing record);
 * 403 for a permanent delete of a global catalog without platform authority.
 */
export async function assertRecycleRecordReachable(
  prisma: any,
  entityType: string,
  id: string,
  caller: DocumentCaller,
  opts: { hardDelete?: boolean } = {},
): Promise<void> {
  if (unrestricted(caller)) return;
  if (opts.hardDelete && PLATFORM_ONLY_HARD_DELETE.has(entityType)) throw platformOnlyDenied('SUPER');
  const model = MODEL_OF[entityType];
  if (!model) return; // global catalog / report: no tenant column
  const probe = await prisma[model].findFirst({
    where: { id, ...recycleTenantWhere(entityType, caller) },
    select: { id: true },
  });
  if (!probe) throw new NotFoundException('Record not found in current tenant');
}
