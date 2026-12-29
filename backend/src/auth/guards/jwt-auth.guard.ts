import { Injectable, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { PLATFORM_ACTION_KEY } from '../tenant-authority';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    // Phase 1.3 (REV-039): the platform level this OPERATION needs (declared
    // with @PlatformAction / @PlatformOnly), read by JwtStrategy instead of
    // the HTTP-method default. Set server-side only, before authentication.
    const req = context.switchToHttp().getRequest();
    if (req) {
      req.twPlatformActionLevel = this.reflector.getAllAndOverride<string>(PLATFORM_ACTION_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
    }
    return super.canActivate(context);
  }
}
