import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  ForbiddenException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
  Req,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformOnly, PlatformAction, resolveEffectivePermissions } from '../auth/tenant-authority';
import { CreateRoleDto } from '../roles/dto/create-role.dto';
import { RolesService } from '../roles/roles.service';
import {
  freshPlatformFactor,
  PlatformAdminGuard,
  RequirePlatformAdmin,
} from '../saas/platform-admin/platform-admin.guard';
import {
  GrantPlatformAdminDto,
  RevokePlatformAdminDto,
} from '../saas/platform-admin/dto/grant-platform-admin.dto';
import { Actor, AoAccess, Tx } from './access';
import { roleCommands } from './fence';
import { admins, exact, Fields, requireOne, str, yes, audit } from './options';
import { namedWrite } from './client';
import { userTarget } from './account-routes';
@Controller()
@Roles(...admins)
export class RoleRoutes {
  constructor(private readonly access: AoAccess) {}
  private async role(
    u: Actor,
    id: string,
    op: 'create' | 'update' | 'delete',
    d: Partial<CreateRoleDto> = {},
  ) {
    exact(d as Fields, 'name description permissionIds');
    if (d.name !== undefined) str(d.name, 100);
    if (d.permissionIds !== undefined && (!Array.isArray(d.permissionIds) || d.permissionIds.length > 1000))
      throw new BadRequestException();
    try {
      return await this.access.run(
        u,
        true,
        'roles:' + op,
        async (tx) => {
          if (op === 'delete') {
            const [used] = await tx.$queryRaw<
              any[]
            >`SELECT id FROM users WHERE "roleId"=${id} AND "deletedAt" IS NULL UNION ALL SELECT "membershipId" FROM membership_roles WHERE "roleId"=${id} LIMIT 1`;
            if (used) throw new ConflictException('Role in use');
          }
          if (d.permissionIds) {
            const granted = await resolveEffectivePermissions(tx, u);
            for (const p of new Set(d.permissionIds)) {
              const [permission] = await tx.$queryRaw<
                any[]
              >`SELECT name FROM permissions WHERE id=${str(p, 64)} FOR SHARE`;
              if (!permission) throw new BadRequestException();
              if (
                !granted.has(permission.name) &&
                !(
                  op === 'update' &&
                  (await tx.rolePermission.findFirst({ where: { roleId: id, permissionId: p } }))
                )
              )
                throw new ForbiddenException();
            }
          }
          const view = roleCommands(tx, u.id, id, op === 'create');
          const record = async (e: any) => {
            if (e.userId !== u.id || e.entityId !== id) throw new ForbiddenException();
            await namedWrite(
              'audit_logs',
              () =>
                tx.$executeRaw`INSERT INTO audit_logs(id,"userId",action,entity,"entityId",changes) VALUES(${randomUUID()},${u.id},${e.action},'Role',${id},${JSON.stringify(e.changes)}::jsonb)`,
            );
          };
          const svc = new RolesService(
            view as any,
            { logInTx: async (_: any, e: any) => record(e), log: record } as any,
            { client: () => view } as any,
          );
          return op === 'create'
            ? svc.create(d as CreateRoleDto, u.id, u)
            : op === 'update'
              ? svc.update(id, d, u.id, u)
              : svc.remove(id, u.id, u);
        },
        admins,
      );
    } catch (err) {
      if (err?.code === 'P2002') throw new ConflictException();
      throw err;
    }
  }
  @Post('roles')
  @PlatformOnly('OPERATOR')
  @RequirePermission('roles:create')
  create(@CurrentUser() u: Actor, @Body() dto: CreateRoleDto) {
    return this.role(u, randomUUID(), 'create', dto);
  }
  @Patch('roles/:id')
  @PlatformOnly('OPERATOR')
  @RequirePermission('roles:update')
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: Partial<CreateRoleDto>) {
    return this.role(u, id, 'update', dto);
  }
  @Delete('roles/:id')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  @RequirePermission('roles:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.role(u, id, 'delete');
  }
  private permission(u: Actor, id: string, p: string, v?: boolean) {
    if (id === u.id) throw new ForbiddenException();
    return this.access.run(
      u,
      true,
      v === undefined ? 'users:delete' : 'users:create',
      async (tx) => {
        const t = await userTarget(tx, u, id);
        if (t.role === 'System Admin' || !(await resolveEffectivePermissions(tx, u)).has(p))
          throw new ForbiddenException();
        if (v === undefined) {
          const n = await namedWrite(
            'remove-user-override',
            () =>
              tx.$executeRaw`DELETE FROM agency_user_permissions WHERE "userId"=${id} AND permission=${p}`,
          );
          if (n !== 1) throw new NotFoundException();
          await audit(tx, u, 'PERMISSION_OVERRIDE_REMOVED', id);
          return { message: 'Permission override removed' };
        }
        requireOne(await tx.$queryRaw<any[]>`SELECT id FROM permissions WHERE name=${p} FOR SHARE`);
        await namedWrite(
          'user-override',
          () =>
            tx.$executeRaw`INSERT INTO agency_user_permissions(id,"userId",permission,granted,"grantedById","updatedAt") VALUES(${randomUUID()},${id},${p},${v},${u.id},now()) ON CONFLICT ("userId",permission) DO UPDATE SET granted=excluded.granted,"grantedById"=excluded."grantedById","updatedAt"=now()`,
        );
        await audit(tx, u, v ? 'PERMISSION_GRANTED' : 'PERMISSION_REVOKED', id);
        return requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT * FROM agency_user_permissions WHERE "userId"=${id} AND permission=${p}`,
        );
      },
      admins,
    );
  }
  @Post('users/:id/permissions')
  @RequirePermission('users:create')
  set(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'permission granted');
    return this.permission(u, id, str(d.permission, 100), yes(d.granted));
  }
  @Delete('users/:id/permissions/:permission')
  @RequirePermission('users:delete')
  clear(@CurrentUser() u: Actor, @Param('id') id: string, @Param('permission') p: string) {
    return this.permission(u, id, str(p, 100));
  }
  private platform(u: Actor, id: string, level: string, reason: string, req: any, external = false) {
    if (!['SUPER', 'OPERATOR', 'SUPPORT', 'NONE'].includes(level)) throw new BadRequestException();
    if (external && process.env.PLATFORM_ADMIN_HTTP_ENABLED !== 'true') throw new NotFoundException();
    if (id === u.id) throw new ForbiddenException();
    return this.access.run(
      u,
      true,
      null,
      async (tx) => {
        const [caller] = await tx.$queryRaw<
          any[]
        >`SELECT id FROM platform_admins WHERE "userId"=${u.id} AND level='SUPER' FOR SHARE`;
        if (!caller) throw new ForbiddenException();
        // The user-management UI and grant API modify the same authority.
        // Apply the same step-up policy on both when the API is enabled.
        if (external || process.env.PLATFORM_ADMIN_HTTP_ENABLED === 'true') {
          const [account] = await tx.$queryRaw<
            { enabled: boolean }[]
          >`SELECT "twoFactorEnabled" AS enabled FROM users WHERE id=${u.id} FOR SHARE`;
          if (!account?.enabled || !freshPlatformFactor(req.user?.paMfaAt)) throw new ForbiddenException();
        }
        const [target] = await tx.$queryRaw<
          any[]
        >`SELECT x.status::text,r.name FROM users x JOIN roles r ON r.id=x."roleId" WHERE x.id=${id} AND x."deletedAt" IS NULL AND r."deletedAt" IS NULL FOR UPDATE OF x FOR SHARE OF r`;
        if (level !== 'NONE' && (target?.name !== 'System Admin' || target.status !== 'ACTIVE'))
          throw new ForbiddenException();
        const [prior] = await tx.$queryRaw<
          any[]
        >`SELECT level::text FROM platform_admins WHERE "userId"=${id} FOR UPDATE`;
        let action = 'PLATFORM_ADMIN_GRANT_IDEMPOTENT';
        if (level === 'NONE') {
          if (!prior && external) throw new NotFoundException();
          if (prior)
            await namedWrite(
              'remove-admin',
              () => tx.$executeRaw`DELETE FROM platform_admins WHERE "userId"=${id}`,
            );
          action = prior ? 'PLATFORM_ADMIN_REVOKED' : 'PLATFORM_ADMIN_REVOKE_IDEMPOTENT';
        } else if (prior?.level !== level) {
          await namedWrite(
            'grant-admin',
            () =>
              tx.$executeRaw`INSERT INTO platform_admins(id,"userId",level,"grantedBy") VALUES(${randomUUID()},${id},${level}::"PlatformAdminLevel",${u.id}) ON CONFLICT ("userId") DO UPDATE SET level=excluded.level,"grantedBy"=excluded."grantedBy","grantedAt"=now()`,
          );
          action = prior ? 'PLATFORM_ADMIN_LEVEL_CHANGED' : 'PLATFORM_ADMIN_GRANTED';
        }
        if (prior?.level !== (level === 'NONE' ? undefined : level))
          await namedWrite(
            'users',
            () => tx.$executeRaw`UPDATE users SET "refreshToken"=NULL,"updatedAt"=now() WHERE id=${id}`,
          );
        await namedWrite(
          'audit-platform',
          () =>
            tx.$executeRaw`INSERT INTO platform_audit_logs("actorId",action,reason,target,ip,"userAgent") VALUES(${u.id},${action},${reason},${JSON.stringify({ targetUserId: id, previousLevel: prior?.level ?? null, level })}::jsonb,${req.ip ?? null},${req.headers['user-agent'] ?? null})`,
        );
        return { action, targetUserId: id, level };
      },
      admins,
    );
  }
  @Put('users/:id/platform-admin-level')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  level(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields, @Req() req: any) {
    exact(d, 'level reason');
    return this.platform(u, id, str(d.level), str(d.reason ?? 'admin-ui', 1000), req);
  }
  @Post('_platform/admin/grants')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  @RequirePlatformAdmin('SUPER')
  @UseGuards(PlatformAdminGuard)
  grant(@CurrentUser() u: Actor, @Body() d: GrantPlatformAdminDto, @Req() req: any) {
    return this.platform(u, str(d.userId), d.level, str(d.reason, 1000), req, true);
  }
  @Delete('_platform/admin/grants/:userId')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  @RequirePlatformAdmin('SUPER')
  @UseGuards(PlatformAdminGuard)
  revoke(
    @CurrentUser() u: Actor,
    @Param('userId') id: string,
    @Body() d: RevokePlatformAdminDto,
    @Req() req: any,
  ) {
    return this.platform(u, id, 'NONE', str(d.reason, 1000), req, true);
  }
}
