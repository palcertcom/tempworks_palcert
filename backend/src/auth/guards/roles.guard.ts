import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permission.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { TENANT_INDEPENDENT_KEY } from '../decorators/tenant-independent.decorator';
import { OWN_ACCOUNT_KEY } from '../decorators/own-account.decorator';
import {
  PLATFORM_ONLY_KEY, PlatformLevel, TENANT_AGGREGATE_KEY, aggregateNotSupported, authorizedTenantRoles,
  hasPlatformAuthority, hasPlatformLevel, platformOnlyDenied, requirementSatisfied, resolveEffectivePermissions, tenantRoleSatisfies,
  tenantSelectionDenied,
} from '../tenant-authority';

/**
 * Phase 7A (BD-07, approved 2026-12-05): access follows ONE rule,
 * requirementSatisfied() in tenant-authority.ts —
 *   - no @Roles and no @RequirePermission: allowed (public within auth)
 *   - @Roles only: user.role must be listed
 *   - @RequirePermission only: user must hold one of the keys, looked up
 *     live against the role-permission + agency-override merge
 *   - both: the role must be listed AND one of the permissions held
 * The "System Admin" role name is no longer a universal bypass: it satisfies
 * a role condition only where listed and never a permission condition, so a
 * revoked permission is revoked for System Admin holders too.
 *
 * `user.role` is the role held in the SELECTED tenant (JwtStrategy, BD-05),
 * never a role held in another tenant, and permissions are resolved for that
 * tenant role (resolveEffectivePermissions).
 *
 * Phase 1.2 (BD-01): an endpoint marked @PlatformOnly(level) has a
 * platform-wide effect. It requires a PlatformAdmin of at least that level;
 * no role name (including "System Admin") and no permission satisfies it.
 * Phase 7A-RBAC (REV-081, approved 2026-12-06): the level is composed with
 * the route's other declarations by AND — PlatformOnly + @Roles +
 * @RequirePermission requires the level AND a listed role AND a declared
 * permission. The level never bypasses a declared role or permission.
 *
 * Phase 1.3 (REV-038, BD-05): after access is granted, a READ view marked
 * @TenantAggregateRead resolves the principal's aggregate read scope
 * (`?tenantScope=all` / `?tenantId=`): the authorized tenants in which the
 * principal holds THIS endpoint's capability, evaluated per tenant with the
 * role held there. The result is `user.readTenants`. Unmarked views reject
 * `tenantScope=all` (400).
 *
 * Phase 7A (BD-45, approved 2026-12-05): a principal without a selected
 * tenant (a legacy account with no home tenant and no chosen membership) and
 * without platform authority for this request reaches no company function:
 * every authenticated endpoint except those marked @TenantIndependent (own
 * account only) and @Public answers 403 TENANT.ASSOCIATION_REQUIRED. No
 * account is linked, moved or deleted; the legacy inventory is read-only
 * (scripts/security/legacy-unlinked-inventory.mjs).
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
    const { user } = context.switchToHttp().getRequest();
    if (platformOnly) {
      // Phase 7A-RBAC (REV-081): the platform level is NECESSARY, never
      // sufficient. A PlatformOnly route that also declares @Roles and/or
      // @RequirePermission requires all of them (AND): the level here, then
      // the declared role and permission below, resolved for the role the
      // principal holds in this request (resolveTenantRole: the membership
      // role of a selected tenant, else its own role). No route is opened by
      // the level alone.
      if (!user || !hasPlatformLevel(user, platformOnly)) throw platformOnlyDenied(platformOnly);
    } else if (user && !hasPlatformAuthority(user) && !String(user.tenantId ?? '').trim()) {
      const exempt = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]) === true
        || this.reflector.getAllAndOverride<boolean>(TENANT_INDEPENDENT_KEY, [context.getHandler(), context.getClass()]) === true;
      if (!exempt) throw tenantAssociationRequired();
    }

    // Phase 7A-RBAC (S-1): the OwnAccount policy. The principal is
    // authenticated (JwtStrategy) and passed BD-45 above; the target is its
    // own account (handler + service). A route mixing OwnAccount with any
    // other requirement is a misconfiguration and is refused.
    if (this.reflector.getAllAndOverride<boolean>(OWN_ACCOUNT_KEY, [context.getHandler(), context.getClass()]) === true) {
      if (platformOnly || requiredRoles?.length || requiredPermissions?.length) {
        throw new ForbiddenException({ code: 'AUTH.POLICY_MISCONFIGURED', message: 'This operation is not available' });
      }
      return !!user?.id;
    }

    if (
      (!requiredRoles || requiredRoles.length === 0) &&
      (!requiredPermissions || requiredPermissions.length === 0)
    ) {
      return true;
    }

    if (!user) return false;

    return requirementSatisfied(
      user.role,
      { roles: requiredRoles, permissions: requiredPermissions },
      () => resolveEffectivePermissions(this.prisma, user),
    );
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

/** BD-45: no authorized tenant association and no platform authority. */
export function tenantAssociationRequired(): ForbiddenException {
  return new ForbiddenException({
    code: 'TENANT.ASSOCIATION_REQUIRED',
    message: 'Your account is not linked to a company. Ask an administrator to add you to a company.',
  });
}
