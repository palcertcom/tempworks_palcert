import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permission.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PLATFORM_ONLY_KEY, PlatformLevel, hasPlatformLevel, platformOnlyDenied, resolveEffectivePermissions,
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
}
