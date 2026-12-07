import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../logs/audit-log.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { CreateRoleDto } from './dto/create-role.dto';
import { guardString, guardStringArray, guardObject } from '../common/validation/body-guards';
import { RevalidationCaller, revalidateActorInTx } from '../auth/actor-revalidation';
import { PlatformLevel } from '../auth/tenant-authority';
import {
  ADMINISTRATION_LOCK_KEY, GlobalAdministrationImpact, GlobalAdministrationRefused, guardGlobalAdministration, lastAdministrator,
  revokesTenantAdministration,
} from '../tenants/tenant-admin-invariant';

/**
 * Shared with prisma/permissions/permission-core.cjs (ROLE_PERMISSION_LOCK_KEY)
 * and the tenant-local administration changes, which take it SHARED
 * (tenant-admin-invariant.ts, PD-REV082-01). Taken here EXCLUSIVELY.
 */
export const ROLE_PERMISSION_LOCK_KEY = ADMINISTRATION_LOCK_KEY;

/**
 * Phase 2.6 — first TenantPrisma pilot module.
 *
 * Role / Permission / RolePermission are classified GLOBAL in
 * `tenant-scoped-models.ts`. The pilot proves the access pattern works
 * end-to-end: when `TENANT_PRISMA_PILOT_ENABLED=true` and the env is
 * SAFE_CLONE / SAFE_STAGING, Prisma calls go through
 * `TenantPrismaService.client`, which is a pass-through for global
 * tables. With the flag OFF (production default), behaviour is byte-
 * for-byte identical to before — we keep using `PrismaService`.
 *
 * `legacyPrisma` is kept around so callers / tests can still reach the
 * raw client when needed; the rehearsal harness uses it to compare
 * legacy vs pilot output.
 */
@Injectable()
export class RolesService {
  constructor(
    private legacyPrisma: PrismaService,
    private auditLog: AuditLogService,
    private pilot: PilotPrismaAccessor,
  ) {}

  /** Prisma surface chosen by the pilot accessor. Use everywhere below. */
  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  async findAll(callerRole?: string) {
    const isAdmin = callerRole === 'System Admin';
    const roleFilter = callerRole === 'Agency Manager'
      ? { name: 'Agency User' }
      : isAdmin ? {} : { NOT: { name: 'System Admin' } };
    const where = { ...roleFilter, deletedAt: null };

    return this.prisma.role.findMany({ // @tenant-reviewed: phase26-pilot-accessor (Role is GLOBAL)
      where,
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(id: string) {
    const role = await this.prisma.role.findFirst({ // @tenant-reviewed: phase26-pilot-accessor
      where: { id, deletedAt: null },
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
    });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  /**
   * Phase 7A-RBAC (D-07 / P6, A4): every grant change of a global role takes
   * the role-permission advisory lock shared with the permission tools
   * (prisma/permissions/permission-core.cjs), changes only the difference
   * (never delete-and-reinsert, so no request observes an empty role), and
   * writes its history rows and its audit entry in the SAME transaction: an
   * audit or history failure rolls the change back.
   */
  private async lockRolePermissions(tx: any): Promise<void> {
    await tx.$executeRaw`SET LOCAL lock_timeout = '15s'`; // @tenant-reviewed: phase7a-rbac global role-permission lock (no tenant data)
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ROLE_PERMISSION_LOCK_KEY}, 0))`; // @tenant-reviewed: phase7a-rbac global role-permission lock (no tenant data)
  }

  /**
   * Phase 7A-RBAC (B4): the request's authorization (PlatformOnly level AND
   * System Admin role AND the roles:* permission, REV-081) re-checked inside
   * the transaction, after the role-permission lock, on the transaction's own
   * connection. A caller downgraded or revoked meanwhile is refused (403) and
   * nothing is written. Programmatic callers without a request principal
   * (tests driving the service directly) pass no caller.
   */
  private async revalidate(tx: any, caller: RevalidationCaller | undefined, permission: string, level: PlatformLevel): Promise<void> {
    if (!caller) return;
    await revalidateActorInTx(tx, caller, { requirement: { roles: ['System Admin'], permissions: [permission] }, platformLevel: level });
  }

  private async assertKnownPermissions(ids: string[] | undefined) {
    if (!ids?.length) return;
    const known = await this.prisma.permission.count({ where: { id: { in: ids } } }); // @tenant-reviewed: phase26-pilot-accessor
    if (known !== ids.length) {
      throw new BadRequestException({ code: 'VALIDATION.INVALID', message: 'Unknown permission id', params: { field: 'permissionIds' } });
    }
  }

  async create(dto: CreateRoleDto, actorId?: string, caller?: RevalidationCaller) {
    const permissionIds = guardStringArray((dto as any)?.permissionIds, 'permissionIds', { optional: true, maxItems: 1000, maxLength: 64 });
    const uniquePermissionIds = permissionIds ? Array.from(new Set(permissionIds)) : [];
    await this.assertKnownPermissions(uniquePermissionIds);
    const existing = await this.prisma.role.findUnique({ where: { name: dto.name } }); // @tenant-reviewed: phase26-pilot-accessor
    if (existing) throw new ConflictException('Role with this name already exists');

    return this.prisma.$transaction(async (tx) => {
      await this.lockRolePermissions(tx);
      await this.revalidate(tx, caller, 'roles:create', 'OPERATOR');
      const role = await tx.role.create({ // @tenant-reviewed: phase26-pilot-accessor
        data: { name: dto.name, description: dto.description },
      });
      if (uniquePermissionIds.length) {
        await tx.rolePermission.createMany({ data: uniquePermissionIds.map((pid) => ({ roleId: role.id, permissionId: pid })) }); // @tenant-reviewed: phase26-pilot-accessor
        const perms = await tx.permission.findMany({ where: { id: { in: uniquePermissionIds } }, select: { id: true, name: true } }); // @tenant-reviewed: phase26-pilot-accessor
        await tx.rolePermissionChange.createMany({ // @tenant-reviewed: phase7a-rbac global role-permission history
          data: perms.map((p) => ({ roleId: role.id, roleName: role.name, permissionId: p.id, permissionName: p.name, operation: 'GRANT', previousState: 'ABSENT', newState: 'GRANTED', source: 'ROLE_CREATE', actorId: actorId ?? null })),
        });
      }
      await this.auditLog.logInTx(tx, {
        userId: actorId,
        action: 'CREATE',
        entity: 'Role',
        entityId: role.id,
        changes: { name: role.name, permissionCount: uniquePermissionIds.length },
      });
      return tx.role.findUniqueOrThrow({ where: { id: role.id }, include: { permissions: { include: { permission: true } } } }); // @tenant-reviewed: phase26-pilot-accessor
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  async update(id: string, dto: Partial<CreateRoleDto>, actorId?: string, caller?: RevalidationCaller) {
    // Phase 7A (E3): Partial<CreateRoleDto> is not validated by the pipe:
    // types and ids are checked first. Phase 7A-RBAC (D-07): the permission
    // list is applied as a DIFFERENCE (grant what is new, revoke what was
    // removed) with history and audit in the same transaction.
    guardObject(dto ?? {}, '(body)');
    guardString(dto?.name, 'name', { optional: true, max: 100, nonEmpty: true });
    guardString(dto?.description, 'description', { optional: true, nullable: true, max: 2000 });
    const permissionIds = guardStringArray((dto as any)?.permissionIds, 'permissionIds', { optional: true, maxItems: 1000, maxLength: 64 });
    const role = await this.findOne(id);
    if (role.isSystem && dto.name && dto.name !== role.name) throw new BadRequestException('Cannot rename system roles');

    const uniquePermissionIds = permissionIds ? Array.from(new Set(permissionIds)) : undefined;
    await this.assertKnownPermissions(uniquePermissionIds);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockRolePermissions(tx);
        await this.revalidate(tx, caller, 'roles:update', 'OPERATOR');
        const locked = await tx.$queryRaw<{ id: string; name: string; deletedAt: Date | null }[]>`SELECT id, name, "deletedAt" FROM roles WHERE id = ${id} FOR UPDATE`; // @tenant-reviewed: phase7a-rbac global role row lock
        if (!locked.length || locked[0].deletedAt) throw new NotFoundException('Role not found');
        const roleName = dto.name ?? locked[0].name;
        let granted: { id: string; name: string }[] = [];
        let revoked: { id: string; name: string }[] = [];
        let administrationImpact: GlobalAdministrationImpact | undefined;
        if (uniquePermissionIds !== undefined) {
          const current = await tx.rolePermission.findMany({ where: { roleId: id }, select: { permissionId: true, permission: { select: { name: true } } } }); // @tenant-reviewed: phase26-pilot-accessor
          const held = new Set(current.map((c) => c.permissionId));
          const target = new Set(uniquePermissionIds);
          revoked = current.filter((c) => !target.has(c.permissionId)).map((c) => ({ id: c.permissionId, name: c.permission.name }));
          const toGrant = uniquePermissionIds.filter((pid) => !held.has(pid));
          const applyGrants = async () => {
            if (revoked.length) {
              await tx.rolePermission.deleteMany({ where: { roleId: id, permissionId: { in: revoked.map((r) => r.id) } } }); // @tenant-reviewed: phase26-pilot-accessor
            }
            if (toGrant.length) {
              await tx.rolePermission.createMany({ data: toGrant.map((pid) => ({ roleId: id, permissionId: pid })) }); // @tenant-reviewed: phase26-pilot-accessor
              granted = await tx.permission.findMany({ where: { id: { in: toGrant } }, select: { id: true, name: true } }); // @tenant-reviewed: phase26-pilot-accessor
            }
          };
          // PD-REV082-01 (approved 2026-12-07): a global revocation that would
          // leave a previously administered active company without an active
          // administrator is REFUSED in this transaction, under the exclusive
          // administration lock, against the state after the complete change
          // (tenant-admin-invariant.ts). Nothing is restored or remediated.
          if (revokesTenantAdministration(revoked.map((r) => ({ operation: 'REVOKE', permission: r.name })))) {
            administrationImpact = (await guardGlobalAdministration(tx, applyGrants)).impact;
          } else {
            await applyGrants();
          }
          const history = [
            ...granted.map((p) => ({ permissionId: p.id, permissionName: p.name, operation: 'GRANT', previousState: 'ABSENT', newState: 'GRANTED' })),
            ...revoked.map((p) => ({ permissionId: p.id, permissionName: p.name, operation: 'REVOKE', previousState: 'GRANTED', newState: 'ABSENT' })),
          ];
          if (history.length) {
            await tx.rolePermissionChange.createMany({ // @tenant-reviewed: phase7a-rbac global role-permission history
              data: history.map((h) => ({ ...h, roleId: id, roleName, source: 'ROLES_UI', actorId: actorId ?? null })),
            });
          }
        }
        const updated = await tx.role.update({ // @tenant-reviewed: phase26-pilot-accessor
          where: { id },
          data: { name: dto.name, description: dto.description },
          include: { permissions: { include: { permission: true } } },
        });
        await this.auditLog.logInTx(tx, {
          userId: actorId,
          action: 'UPDATE',
          entity: 'Role',
          entityId: id,
          changes: {
            name: dto.name,
            permissionsUpdated: uniquePermissionIds !== undefined,
            granted: granted.map((p) => p.name).sort(),
            revoked: revoked.map((p) => p.name).sort(),
            ...(administrationImpact ? { administrationImpact } : {}),
          },
        });
        return updated;
      }, { maxWait: 10_000, timeout: 30_000 });
    } catch (err) {
      if (!(err instanceof GlobalAdministrationRefused)) throw err;
      // Everything above rolled back: no grant change, no history, no UPDATE
      // audit. The refusal is recorded separately as a platform-level row
      // (tenantId null: never in a company's audit view) — the companies'
      // identifiers stay out of the HTTP response.
      await this.auditLog.log({
        userId: actorId,
        tenantId: null,
        action: 'ROLE_PERMISSIONS_REFUSED',
        entity: 'Role',
        entityId: id,
        changes: { reason: 'TENANT.LAST_ADMINISTRATOR', decision: 'PD-REV082-01', administrationImpact: err.impact },
      });
      throw lastAdministrator();
    }
  }

  async remove(id: string, actorId?: string, caller?: RevalidationCaller) {
    const role = await this.findOne(id);
    if (role.isSystem) throw new BadRequestException('Cannot delete system roles');
    // Phase 7A-RBAC (B4): the soft delete, the caller's revalidation and the
    // audit row share one transaction under the role-permission lock.
    await this.prisma.$transaction(async (tx) => {
      await this.lockRolePermissions(tx);
      await this.revalidate(tx, caller, 'roles:delete', 'SUPER');
      const locked = await tx.$queryRaw<{ id: string; deletedAt: Date | null }[]>`SELECT id, "deletedAt" FROM roles WHERE id = ${id} FOR UPDATE`; // @tenant-reviewed: phase7a-rbac global role row lock
      if (!locked.length || locked[0].deletedAt) throw new NotFoundException('Role not found');
      await tx.role.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: actorId ?? null } }); // @tenant-reviewed: phase26-pilot-accessor
      await this.auditLog.logInTx(tx, {
        userId: actorId,
        action: 'DELETE',
        entity: 'Role',
        entityId: id,
        changes: { name: role.name },
      });
    }, { maxWait: 10_000, timeout: 30_000 });

    return { message: 'Role deleted successfully' };
  }

  async getPermissions() {
    return this.prisma.permission.findMany({ orderBy: [{ module: 'asc' }, { action: 'asc' }] }); // @tenant-reviewed: phase26-pilot-accessor
  }

  async getPermissionsMatrix() {
    const [roles, permissions] = await Promise.all([
      this.prisma.role.findMany({ include: { permissions: true } }),       // @tenant-reviewed: phase26-pilot-accessor
      this.prisma.permission.findMany({ orderBy: [{ module: 'asc' }, { action: 'asc' }] }), // @tenant-reviewed: phase26-pilot-accessor
    ]);

    const matrix = roles.map((role) => ({
      role: { id: role.id, name: role.name },
      permissions: permissions.map((perm) => ({
        id: perm.id,
        name: perm.name,
        module: perm.module,
        action: perm.action,
        granted: role.permissions.some((rp) => rp.permissionId === perm.id),
      })),
    }));

    return { roles: roles.map((r) => ({ id: r.id, name: r.name })), permissions, matrix };
  }
}
