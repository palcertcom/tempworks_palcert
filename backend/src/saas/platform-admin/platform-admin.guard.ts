import { CanActivate, ExecutionContext, Injectable, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureFlagsService } from '../feature-flags/feature-flags.service';

export const PLATFORM_ADMIN_LEVEL_KEY = 'PLATFORM_ADMIN_LEVEL';
export type PlatformAdminLevel = 'SUPPORT' | 'OPERATOR' | 'SUPER';
const LEVEL_RANK: Record<PlatformAdminLevel, number> = { SUPPORT: 1, OPERATOR: 2, SUPER: 3 };

/** Require recent, successful 2FA as well as live platform authority. */
export function freshPlatformFactor(at: unknown, now = Date.now()): boolean {
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 &&
    at <= now && now - at <= 30 * 60 * 1000;
}
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly flags: FeatureFlagsService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.flags.platformAdminEnabled()) {
      throw new ForbiddenException('Platform admin surface is disabled');
    }
    const required = this.reflector.get<PlatformAdminLevel>(
      PLATFORM_ADMIN_LEVEL_KEY,
      context.getHandler(),
    ) ?? 'SUPPORT';

    const req = context.switchToHttp().getRequest();
    const claims = req.user as { pa?: boolean; paLevel?: PlatformAdminLevel; paMfaAt?: number } | undefined;

    if (!claims?.pa) throw new ForbiddenException('Platform admin claim missing');
    const haveLevel = claims.paLevel ?? 'SUPPORT';
    if (!Object.prototype.hasOwnProperty.call(LEVEL_RANK, haveLevel) || LEVEL_RANK[haveLevel] < LEVEL_RANK[required]) {
      throw new ForbiddenException(`Requires ${required}; have ${haveLevel}`);
    }

    // Step-up MFA freshness: 30 minutes
    const fresh = freshPlatformFactor(claims.paMfaAt);
    if (!fresh) throw new ForbiddenException('Step-up MFA required');

    return true;
  }
}

/** Decorator usage: `@RequirePlatformAdmin('OPERATOR')`. */
export function RequirePlatformAdmin(level: PlatformAdminLevel = 'SUPPORT') {
  // Avoid coupling to @nestjs/common SetMetadata import path here so the file
  // can be imported by tests without bringing the Nest decorator runtime.
  return (target: any, key?: string, descriptor?: PropertyDescriptor) => {
    const meta = descriptor?.value ?? target;
    Reflect.defineMetadata(PLATFORM_ADMIN_LEVEL_KEY, level, meta);
  };
}
