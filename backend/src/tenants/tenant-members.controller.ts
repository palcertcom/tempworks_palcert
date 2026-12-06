import {
  Controller, Get, Post, Put, Delete, Body, Param, Req, UseGuards, ForbiddenException, BadRequestException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { TenantsService } from './tenants.service';
import { guardString } from '../common/validation/body-guards';

/**
 * Phase 3.17 — Tenant membership management with a relaxed RBAC model.
 *
 * Membership endpoints are now reachable by either:
 *   - a PlatformAdmin SUPER (manage any tenant), or
 *   - the tenant's own System Admin (manage only their own tenant).
 *
 * The TenantsController still owns the rest of the tenant surface and
 * keeps its PlatformAdmin-only gate; only the three membership routes
 * are split out here so a tenant manager can grant/revoke access to
 * their own tenant without needing PlatformAdmin.
 *
 * @tenant-reviewed: phase317-multi-tenant-login
 */
@ApiTags('Tenant Members')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('tenants/:id/memberships')
export class TenantMembersController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Authorize the caller for membership operations on tenant `tenantId`.
   * Either PlatformAdmin SUPER OR a tenant System Admin who already has
   * an ACTIVE membership in the target tenant.
   */
  private async assertCanManage(req: any, tenantId: string): Promise<'SUPER' | 'TENANT_ADMIN'> {
    const callerId: string | undefined = req?.user?.id ?? req?.user?.sub;
    if (!callerId) throw new ForbiddenException({ code: 'TENANT.MISSING_ACTOR' });

    // SUPER PlatformAdmin: green light for every tenant.
    const pa = await (this.prisma as any).platformAdmin.findUnique({
      where: { userId: callerId }, select: { level: true },
    }).catch(() => null);
    if (pa?.level === 'SUPER') return 'SUPER';

    // Tenant System Admin path (Phase 1.2, BD-01/BD-05): the caller must
    // hold the "System Admin" role IN the target tenant — i.e. the session
    // is bound to that tenant (the role on req.user is the role of the
    // selected tenant, never one held in another tenant). JwtStrategy has
    // already re-validated that session's tenant and membership.
    const callerRole = req?.user?.role;
    if (callerRole !== 'System Admin') {
      throw new ForbiddenException({ code: 'TENANT.NOT_PLATFORM_ADMIN_OR_TENANT_ADMIN' });
    }
    if ((req?.user?.tenantId ?? null) !== tenantId) {
      throw new ForbiddenException({ code: 'TENANT.NOT_A_MEMBER' });
    }
    return 'TENANT_ADMIN';
  }

  @Get()
  @ApiOperation({ summary: 'List tenant memberships (SUPER or in-tenant System Admin)' })
  async list(@Param('id') id: string, @Req() req: any) {
    await this.assertCanManage(req, id);
    return this.tenants.listMemberships(id);
  }

  @Post()
  @ApiOperation({ summary: 'Grant tenant membership to a user (SUPER or in-tenant System Admin)' })
  async grant(
    @Param('id') id: string,
    @Body() body: { userId: string },
    @CurrentUser('id') actorId: string,
    @Req() req: any,
  ) {
    await this.assertCanManage(req, id);
    // Phase 7A (E3): an object userId reached findUnique as a filter (500).
    guardString(body?.userId, 'userId', { max: 64, nonEmpty: true });
    return this.tenants.grantMembership(id, body.userId, actorId);
  }

  @Delete(':userId')
  @ApiOperation({ summary: 'Revoke tenant membership from a user (SUPER or in-tenant System Admin)' })
  async revoke(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @CurrentUser('id') actorId: string,
    @Req() req: any,
  ) {
    await this.assertCanManage(req, id);
    return this.tenants.revokeMembership(id, userId, actorId);
  }

  @Put(':userId/role')
  @ApiOperation({ summary: 'Set the role a member holds in this tenant (SUPER or in-tenant System Admin). Body: { roleId: string | null }' })
  async setRole(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: { roleId?: string | null },
    @CurrentUser('id') actorId: string,
    @Req() req: any,
  ) {
    await this.assertCanManage(req, id);
    const roleId = body?.roleId ?? null;
    if (roleId !== null && typeof roleId !== 'string') throw new BadRequestException({ code: 'ROLE.INVALID' });
    return this.tenants.setMembershipRole(id, userId, roleId || null, actorId);
  }
}
