import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import {
  hasPlatformAuthority,
  PlatformOnly,
  PlatformAction,
  hasPlatformLevel,
} from '../auth/tenant-authority';
import { CreateTenantDto } from '../tenants/dto/create-tenant.dto';
import { UpdateTenantDto } from '../tenants/dto/update-tenant.dto';
import { TenantsService } from '../tenants/tenants.service';
import { lockTenantMembers } from '../tenants/tenant-admin-invariant';
import { Actor, AoAccess } from './access';
import { tenantCommands } from './fence';
import { admins, exact, Fields, requireOne, str } from './options';
const members = 'tenants:manage-members';
@Controller('tenants')
export class TenantRoutes {
  constructor(private readonly access: AoAccess) {}
  private async manage(u: Actor, id: string, action: string, d: UpdateTenantDto = {}, force = false) {
    const need = ['create', 'delete', 'restore'].includes(action) ? 'SUPER' : 'OPERATOR';
    if (!hasPlatformLevel(u, need)) throw new ForbiddenException();
    if (
      (d.name !== undefined && str(d.name).length < 2) ||
      d.status === null ||
      d.region === null ||
      d.slug === null
    )
      throw new BadRequestException();
    if (d.featureFlags != null && Object.values(d.featureFlags).some((v) => typeof v !== 'boolean'))
      throw new BadRequestException();
    try {
      return await this.access.run(u, true, null, async (tx) => {
        const grant = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT level::text AS level FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`,
        );
        if (grant.level !== need && grant.level !== 'SUPER') throw new ForbiddenException();
        await lockTenantMembers(tx, [id]);
        const t =
          action === 'create'
            ? null
            : requireOne(
                await tx.$queryRaw<
                  any[]
                >`SELECT id,branding,status::text FROM tenants WHERE id=${id} FOR UPDATE`,
              );
        if (t?.branding?.deletedAt && action !== 'restore')
          throw new ConflictException('Restore the tenant first');
        if (action === 'restore' && !t?.branding?.deletedAt) throw new ConflictException();
        if (
          id === u.tenantId &&
          (action === 'archive' || action === 'delete' || (d.status && d.status !== 'ACTIVE'))
        )
          throw new ConflictException('Cannot disable current tenant');
        if (d.logoUrl && d.logoUrl !== t?.branding?.logoUrl)
          throw new BadRequestException('Use branding upload');
        if (
          action === 'delete' &&
          !force &&
          (
            await tx.$queryRaw<
              any[]
            >`SELECT id FROM tenant_memberships WHERE "tenantId"=${id} AND status='ACTIVE' LIMIT 1 FOR SHARE`
          ).length
        )
          throw new ConflictException();
        const view = tenantCommands(tx, u.id, id),
          svc = new TenantsService(view.client as any);
        let result;
        switch (action) {
          case 'create':
            result = await svc.create(d as CreateTenantDto, u.id);
            break;
          case 'update':
            result = await svc.update(id, d, u.id, grant.level);
            break;
          case 'archive':
            result = await svc.archive(id, u.id);
            break;
          case 'activate':
            result = await svc.activate(id, u.id);
            break;
          case 'delete':
            result = await svc.softDelete(id, u.id, { force });
            break;
          case 'restore':
            result = await svc.restore(id, u.id);
            break;
          default:
            throw new BadRequestException();
        }
        if (!view.audited()) throw new ConflictException('Missing platform audit');
        return result;
      });
    } catch (err) {
      if (err?.code === 'P2002') throw new ConflictException();
      throw err;
    }
  }
  @Post()
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  create(@CurrentUser() u: Actor, @Body() d: CreateTenantDto) {
    return this.manage(u, randomUUID(), 'create', d);
  }
  @Patch(':id')
  @PlatformOnly('OPERATOR')
  patch(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateTenantDto) {
    return this.manage(u, id, 'update', d);
  }
  @Post(':id/archive')
  @PlatformOnly('OPERATOR')
  archive(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.manage(u, id, 'archive');
  }
  @Post(':id/activate')
  @PlatformOnly('OPERATOR')
  activate(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.manage(u, id, 'activate');
  }
  @Delete(':id')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  drop(@CurrentUser() u: Actor, @Param('id') id: string, @Query('force') force: string) {
    return this.manage(u, id, 'delete', {}, force === 'true' || force === '1');
  }
  @Post(':id/restore')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  restore(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.manage(u, id, 'restore');
  }
  private member(u: Actor, id: string, user: string, action: string, role?: string | null) {
    if ((hasPlatformAuthority(u) ? !hasPlatformLevel(u, 'SUPER') : u.tenantId !== id) || user === u.id)
      throw new ForbiddenException();
    return this.access.run(
      u,
      true,
      members,
      async (tx) => {
        await lockTenantMembers(tx, [id]);
        requireOne(
          await tx.$queryRaw<any[]>`SELECT id FROM tenants WHERE id=${id} AND status='ACTIVE' FOR SHARE`,
        );
        requireOne(
          await tx.$queryRaw<any[]>`SELECT id FROM users WHERE id=${user} AND "deletedAt" IS NULL FOR SHARE`,
        );
        if (role)
          requireOne(
            await tx.$queryRaw<
              any[]
            >`SELECT id FROM roles WHERE id=${role} AND "deletedAt" IS NULL FOR SHARE`,
          );
        const [m] = await tx.$queryRaw<
          any[]
        >`SELECT id FROM tenant_memberships WHERE "tenantId"=${id} AND "userId"=${user} FOR UPDATE`;
        const view = tenantCommands(tx, u.id, id, user, m?.id),
          svc = new TenantsService(view.client as any);
        const result =
          action === 'grant'
            ? await svc.grantMembership(id, user, u)
            : action === 'role'
              ? await svc.setMembershipRole(id, user, role, u)
              : await svc.revokeMembership(id, user, u);
        if (!view.audited()) throw new ConflictException('Missing membership audit');
        return result;
      },
      admins,
    );
  }
  @Post(':id/memberships')
  @PlatformAction('SUPER')
  @Roles(...admins)
  @RequirePermission(members)
  grant(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body, 'userId');
    return this.member(u, id, str(body.userId, 64), 'grant');
  }
  @Delete(':id/memberships/:userId')
  @PlatformAction('SUPER')
  @Roles(...admins)
  @RequirePermission(members)
  revoke(@CurrentUser() u: Actor, @Param('id') id: string, @Param('userId') user: string) {
    return this.member(u, id, user, 'revoke');
  }
  @Put(':id/memberships/:userId/role')
  @PlatformAction('SUPER')
  @Roles(...admins)
  @RequirePermission(members)
  role(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Param('userId') user: string,
    @Body() body: Fields,
  ) {
    exact(body, 'roleId');
    return this.member(u, id, user, 'role', body.roleId === null ? null : str(body.roleId, 64));
  }
}
