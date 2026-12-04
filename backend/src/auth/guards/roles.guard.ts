import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permission.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PLATFORM_ONLY_KEY, PlatformLevel, TENANT_AGGREGATE_KEY, aggregateNotSupported, authorizedTenantRoles,
  hasPlatformAuthority, hasPlatformLevel, platformOnlyDenied, resolveEffectivePermissions, tenantRoleSatisfies,
  tenantSelectionDenied,
} from '../tenant-authority';

/**
 * Access is granted when any of the following is true:
 *   - the endpoint declares no @Roles and no @RequirePermission (public within auth)
 *   - user.role matches one of @Roles(...)
 *   - user.role is 'System Admin' (TENANT administrator: every capability
 *     inside the selected tenant — Phase 1.2, BD-01)
 *   - user holds one of @RequirePermission(...) keys, looked up live
 *     against the role-permission + agency-override merge
 *
 * `user.role` is the role held in the SELECTED tenant (JwtStrategy, BD-05),
 * never a role held in another tenant, and permissions are resolved for that
 * tenant role (resolveEffectivePermissions).
 *
 * Phase 1.2 (BD-01): an endpoint marked @PlatformOnly(level) has a
 * platform-wide effect. It requires a PlatformAdmin of at least that level;
 * no role name (including "System Admin") and no permission satisfies it.
 *
 * Phase 1.3 (REV-038, BD-05): after access is granted, a READ view marked
 * @TenantAggregateRead resolves the principal's aggregate read scope
 * (`?tenantScope=all` / `?tenantId=`): the authorized tenants in which the
 * principal holds THIS endpoint's capability, evaluated per tenant with the
 * role held there. The result is `user.readTenants`. Unmarked views reject
 * `tenantScope=all` (400).
 *
 * Permissions are resolved per-request so grants made via the Roles UI
 * take effect without forcing users to log out and back in.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowed = await this.decide(context);
    if (allowed) await this.resolveReadScope(context);
    return allowed;
  }

  private async decide(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const platformOnly = this.reflector.getAllAndOverride<PlatformLevel>(PLATFORM_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (platformOnly) {
      const { user } = context.switchToHttp().getRequest();
      if (!user || !hasPlatformLevel(user, platformOnly)) throw platformOnlyDenied(platformOnly);
      return true;
    }

    if (
      (!requiredRoles || requiredRoles.length === 0) &&
      (!requiredPermissions || requiredPermissions.length === 0)
    ) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();
    if (!user) return false;

    if (user.role === 'System Admin') return true;

    if (requiredRoles?.some((role) => user.role === role)) return true;

    if (requiredPermissions && requiredPermissions.length > 0) {
      const effective = await resolveEffectivePermissions(this.prisma, user);
      if (requiredPermissions.some((p) => effective.has(p))) return true;
    }

    return false;
  }

  /** Phase 1.3 (REV-038): the BD-05 aggregate read scope of this request. */
  private async resolveReadScope(context: ExecutionContext): Promise<void> {
    const req = context.switchToHttp().getRequest();
    const user = req?.user;
    if (!req || !user) return;
    const query = req.query ?? {};
    const scopeAll = String(query.tenantScope ?? '').trim().toLowerCase() === 'all';
    const selected = String(query.tenantId ?? '').trim();
    const aggregate = this.reflector.getAllAndOverride<boolean>(TENANT_AGGREGATE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]) === true;
    const method = String(req.method ?? 'GET').toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD';

    if (hasPlatformAuthority(user)) return; // platform: no selection = every tenant; a selection is validated downstream
    if (!isRead) {
      // BD-05: a mutation runs in the selected tenant only. A request that
      // names another tenant, or all tenants, is ambiguous and is refused.
      if (scopeAll) throw aggregateNotSupported();
      if (selected && selected !== (user.tenantId ?? '')) throw tenantSelectionDenied();
      return;
    }
    if (!aggregate) {
      if (scopeAll) throw aggregateNotSupported();
      return; // session tenant; a foreign ?tenantId= is rejected downstream (narrowTenantSelection)
    }
    if (!scopeAll && (!selected || selected === (user.tenantId ?? ''))) return; // the selected tenant

    const requirement = {
      roles: this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [context.getHandler(), context.getClass()]) ?? [],
      permissions: this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]) ?? [],
    };
    const authorized = await authorizedTenantRoles(this.prisma, user.id);
    const capable = [];
    for (const t of authorized) {
      if (await tenantRoleSatisfies(this.prisma, t, user.agencyId, requirement)) capable.push(t);
    }
    if (selected) {
      const one = capable.find((t) => t.tenantId === selected);
      if (!one) throw tenantSelectionDenied();
      user.readTenants = [one];
      return;
    }
    user.readTenants = capable;
  }
}
