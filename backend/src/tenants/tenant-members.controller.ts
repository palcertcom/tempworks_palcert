import {
  Controller, Get, Post, Put, Delete, Body, Param, Req, UseGuards, ForbiddenException, BadRequestException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction, hasPlatformAuthority } from '../auth/tenant-authority';
import { MembershipCaller, TenantsService } from './tenants.service';
import { guardString } from '../common/validation/body-guards';

/**
 * Tenant membership administration.
 *
 * Phase 7A-RBAC (D-01, approved 2026-12-06) replaces the Phase 3.17 role-name
 * check (PlatformAdmin SUPER, or role name "System Admin" in the session
 * tenant, no permission) with the BD-07 rule used everywhere else:
 *
 *   - the company-administrator role (System Admin) AND the explicit
 *     effective permission `tenants:manage-members`, resolved for the role
 *     the caller holds in the selected tenant (RolesGuard);
 *   - a tenant caller manages ONLY its selected tenant (path tenant = session
 *     tenant, current ACTIVE membership / home tenant — TenantsService);
 *   - a platform caller needs PlatformAdmin level SUPER AND the same role and
 *     permission (REV-081 composition: the level is necessary, never
 *     sufficient on its own);
 *   - every mutation is re-validated, guarded (self-modification, SUPER
 *     hierarchy, role escalation, last active administrator) and audited in
 *     one transaction (TenantsService.inMembershipTx).
 *
 * @tenant-reviewed: phase317-multi-tenant-login
 */
@ApiTags('Tenant Members')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('System Admin')
@RequirePermission('tenants:manage-members')
@PlatformAction('SUPER')
@Controller('tenants/:id/memberships')
export class TenantMembersController {
  constructor(private readonly tenants: TenantsService) {}

  private static callerOf(req: any): MembershipCaller {
    const u = req?.user ?? {};
    return {
      id: u.id ?? null, tenantId: u.tenantId ?? null, membershipId: u.membershipId ?? null,
      agencyId: u.agencyId ?? null, agencyIsSystem: u.agencyIsSystem === true,
      requiredPlatformLevel: u.requiredPlatformLevel ?? null, roleId: u.roleId ?? null, roleSource: u.roleSource,
    };
  }

  /** A tenant caller reads only its selected tenant; a platform caller (SUPER) any tenant. */
  private static assertScope(req: any, tenantId: string): void {
    if (hasPlatformAuthority(req?.user)) return;
    if ((req?.user?.tenantId ?? null) !== tenantId) throw new ForbiddenException({ code: 'TENANT.NOT_A_MEMBER' });
  }

  @Get()
  @ApiOperation({ summary: 'List tenant memberships (System Admin + tenants:manage-members in the tenant, or platform SUPER with both)' })
  async list(@Param('id') id: string, @Req() req: any) {
    TenantMembersController.assertScope(req, id);
    return this.tenants.listMemberships(id);
  }

  @Post()
  @ApiOperation({ summary: 'Grant tenant membership to a user' })
  async grant(@Param('id') id: string, @Body() body: { userId: string }, @Req() req: any) {
    // Phase 7A (E3): an object userId reached findUnique as a filter (500).
    guardString(body?.userId, 'userId', { max: 64, nonEmpty: true });
    return this.tenants.grantMembership(id, body.userId, TenantMembersController.callerOf(req));
  }

  @Delete(':userId')
  @ApiOperation({ summary: 'Revoke tenant membership from a user' })
  async revoke(@Param('id') id: string, @Param('userId') userId: string, @Req() req: any) {
    return this.tenants.revokeMembership(id, userId, TenantMembersController.callerOf(req));
  }

  @Put(':userId/role')
  @ApiOperation({ summary: 'Set the role a member holds in this tenant. Body: { roleId: string | null }' })
  async setRole(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: { roleId?: string | null },
    @Req() req: any,
  ) {
    const roleId = body?.roleId ?? null;
    if (roleId !== null && typeof roleId !== 'string') throw new BadRequestException({ code: 'ROLE.INVALID' });
    return this.tenants.setMembershipRole(id, userId, roleId || null, TenantMembersController.callerOf(req));
  }
}
