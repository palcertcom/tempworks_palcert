/**
 * Phase 7A-RBAC (D-03, approved 2026-12-06) — THE assignment policy of a new
 * user, shared by single creation (POST /users) and bulk import
 * (POST /users/bulk-import). It replaces Phase 7A's assertNewUserAssignable
 * and the "best effort" membership upsert that ran outside the user write.
 *
 * It runs INSIDE the per-user transaction, after the caller was re-validated
 * on the same connection, and returns the one tenant the new user may be
 * attached to:
 *
 *   role    must exist and not be deleted (USER.ROLE_INVALID); the System
 *           Admin role is handed out by a System Admin only
 *           (USER.SYSTEM_ADMIN_ONLY_CREATE).
 *   agency  when given: must exist and not be deleted (AGENCY.NOT_FOUND) and
 *           must belong to a tenant (USER.TARGET_TENANT_UNRESOLVED). A caller
 *           without platform authority may use only an agency of its
 *           selected tenant (AGENCY.CROSS_TENANT).
 *   tenant  = the agency's tenant. The agency is required (users.agencyId is
 *           NOT NULL): a platform caller without one is told to name its
 *           target (USER.TARGET_TENANT_REQUIRED), any other caller gets
 *           USER.AGENCY_REQUIRED. An explicit
 *           tenant attribution in an import row that differs from the
 *           agency's tenant is refused (USER.TENANT_CONFLICT). The tenant
 *           must exist and be ACTIVE (USER.TARGET_TENANT_UNRESOLVED).
 *
 * Exactly one membership is created, in that tenant — never in the caller's
 * other tenants, never implicitly in another company.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RevalidationCaller } from '../auth/actor-revalidation';
import { TenantRoleSource, hasPlatformAuthority } from '../auth/tenant-authority';

export interface NewUserCaller extends RevalidationCaller {
  role?: string | null;
  roleSource?: TenantRoleSource;
}

export interface NewUserAssignmentInput {
  roleId: unknown;
  agencyId: unknown;
  /** Bulk import only: an explicit tenant attribution in the row. */
  tenantId?: unknown;
}

export interface NewUserAssignment {
  roleId: string;
  roleName: string;
  agencyId: string | null;
  tenantId: string;
}

const present = (v: unknown) => v !== undefined && v !== null && v !== '';

export async function resolveNewUserAssignment(
  tx: any,
  input: NewUserAssignmentInput,
  caller: NewUserCaller,
): Promise<NewUserAssignment> {
  // Role.
  if (typeof input.roleId !== 'string' || !input.roleId.trim()) {
    throw new BadRequestException({ code: 'USER.ROLE_INVALID', message: 'A valid role is required', params: { field: 'roleId' } });
  }
  const role = await tx.role.findFirst({ where: { id: input.roleId, deletedAt: null }, select: { id: true, name: true } });
  if (!role) throw new BadRequestException({ code: 'USER.ROLE_INVALID', message: 'A valid role is required', params: { field: 'roleId' } });
  if (role.name === 'System Admin' && caller.role !== 'System Admin') {
    throw new ForbiddenException({ code: 'USER.SYSTEM_ADMIN_ONLY_CREATE', message: 'Only System Admins can create System Admin users' });
  }

  const platform = hasPlatformAuthority(caller);
  let tenantId: string | null = null;
  let agencyId: string | null = null;

  // Agency → tenant.
  if (present(input.agencyId)) {
    if (typeof input.agencyId !== 'string') {
      throw new BadRequestException({ code: 'VALIDATION.STRING_EXPECTED', message: 'agencyId must be text', params: { field: 'agencyId' } });
    }
    const rows: Array<{ id: string; tenantId: string | null }> = await tx.$queryRaw(Prisma.sql`
      SELECT g."id" AS "id", g."tenantId" AS "tenantId" FROM "agencies" g
       WHERE g."id" = ${input.agencyId} AND g."deletedAt" IS NULL FOR SHARE`); // @tenant-reviewed: phase7a-rbac D-03 agency attribution (locked for the creation)
    const agency = rows[0];
    if (!agency) throw new NotFoundException({ code: 'AGENCY.NOT_FOUND', message: 'Agency not found' });
    if (!agency.tenantId) {
      throw new BadRequestException({ code: 'USER.TARGET_TENANT_UNRESOLVED', message: 'The agency is not attached to a company' });
    }
    if (!platform && agency.tenantId !== (caller.tenantId ?? null)) {
      throw new ForbiddenException({ code: 'AGENCY.CROSS_TENANT', message: 'The agency belongs to another tenant' });
    }
    agencyId = agency.id;
    tenantId = agency.tenantId;
  } else if (platform) {
    throw new BadRequestException({ code: 'USER.TARGET_TENANT_REQUIRED', message: 'Choose the agency (and so the company) the new user belongs to', params: { field: 'agencyId' } });
  } else {
    // Every user belongs to an agency (users.agencyId is NOT NULL): without
    // one the row could never be written. Refused with a controlled reason
    // instead of a failed insert.
    throw new BadRequestException({ code: 'USER.AGENCY_REQUIRED', message: 'Choose the agency the new user belongs to', params: { field: 'agencyId' } });
  }
  if (!tenantId) {
    throw new BadRequestException({ code: 'USER.TARGET_TENANT_UNRESOLVED', message: 'The company of the new user could not be determined' });
  }
  if (present(input.tenantId) && input.tenantId !== tenantId) {
    throw new BadRequestException({ code: 'USER.TENANT_CONFLICT', message: 'The company does not match the agency', params: { field: 'tenantId' } });
  }
  const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  if (!t || t.status !== 'ACTIVE') {
    throw new BadRequestException({ code: 'USER.TARGET_TENANT_UNRESOLVED', message: 'The company of the new user is not active' });
  }
  return { roleId: role.id, roleName: role.name, agencyId, tenantId };
}
