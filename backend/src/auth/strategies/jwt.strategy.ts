import {
  Inject, Injectable, UnauthorizedException, ForbiddenException, ServiceUnavailableException, Logger,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { PlatformAdminAccessService } from '../../saas/platform-admin/platform-admin-access.service';
import {
  ACCESS_TOKEN_AUDIENCE, ACCESS_TOKEN_TYPE, AUTH_CONFIG, AuthConfig, JWT_ALGORITHM, JWT_ISSUER,
} from '../auth-config';
import { checkTokenClaims, sessionIdOf } from '../session-tokens.service';
import { checkSessionScope } from '../session-scope';
import { allowedWhileExpired, isPasswordExpired } from '../password-expiry';
import {
  PlatformLevel, isPlatformLevel, platformLevelAtLeast, requiredPlatformLevelFor, resolveTenantRole,
} from '../tenant-authority';

/**
 * True when an error is a database *connectivity* failure (server
 * unreachable / connection dropped / connect timeout) rather than a
 * query or data problem. Prisma surfaces these as P1xxx request errors
 * or a PrismaClientInitializationError; the underlying pg error can also
 * leak through. We match defensively on all three so a transient DB
 * outage degrades to a retryable 503 instead of an alarming 500 on every
 * authenticated request.
 */
function isDbUnreachable(err: any): boolean {
  const code = String(err?.code ?? '');
  if (/^P1\d{3}$/.test(code)) return true; // P1001/P1002/P1008/P1017…
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND'].includes(code)) return true;
  const name = String(err?.name ?? '');
  if (name.includes('PrismaClientInitializationError')) return true;
  return /can't reach database server|connection terminated|connection timeout/i.test(String(err?.message ?? ''));
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private prisma: PrismaService,
    // Phase 3.7/3.9 — authority resolver for `agencyIsSystem`. As of
    // Phase 3.9 the legacy `Agency.isSystem` column is removed and the
    // service answers exclusively from `PlatformAdmin`.
    // Tag: phase390-platform-admin-only-authority
    private platformAdminAccess: PlatformAdminAccessService,
    @Inject(AUTH_CONFIG) authConfig: AuthConfig,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Phase 1.1-A (SEC-23/SEC-27): validated secret (no default), pinned
      // algorithm, issuer and access audience. A refresh token (other
      // secret, other audience) or an old-format token is rejected here.
      secretOrKey: authConfig.accessSecret,
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
      // Phase 1.2 (BD-01): the request method decides which PlatformAdmin
      // level platform authority needs for this request.
      passReqToCallback: true,
    });
  }

  private readonly logger = new Logger(JwtStrategy.name);

  async validate(reqOrPayload: any, maybePayload?: any) {
    // Passport passes (req, payload) (passReqToCallback). Offline scripts
    // call validate(payload) directly; they get the read (GET) level.
    const req = maybePayload === undefined ? undefined : reqOrPayload;
    const payload = maybePayload === undefined ? reqOrPayload : maybePayload;
    // Phase 1.1-A (SEC-27): required claims and token type (after the
    // signature, algorithm, issuer, audience and expiry checks above).
    try {
      checkTokenClaims(payload, ACCESS_TOKEN_TYPE);
    } catch {
      throw new UnauthorizedException({ code: 'AUTH.INVALID_TOKEN', message: 'Invalid token' });
    }
    // Use an explicit select instead of SELECT * so a Prisma-generated
    // field that doesn't exist in the database yet (e.g. a column added
    // by a pending migration) can't take every authenticated request
    // down with a 500.
    let user;
    try {
      user = await this.prisma.user.findFirst({
        where: { id: payload.sub, deletedAt: null },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          status: true,
          roleId: true,
          agencyId: true,
          role: { select: { id: true, name: true } },
          // Phase 1.1-A (REV-019): current session id (never returned).
          refreshToken: true,
          // Expired password: the session may only change it (password-expiry.ts).
          passwordExpiresAt: true,
          // Phase 3.18 — pull the user's primary tenantId via their agency
          // so dashboard tenant-scope filters work for legacy tokens that
          // never went through /auth/login-v2.
          // @tenant-reviewed: phase318-tenant-public-jobs
          agency: { select: { tenantId: true } },
          // Phase 3.9 — Agency.isSystem column removed; no longer selected here.
        },
      });
    } catch (err: any) {
      // A transient DB outage must not log a 500 stack on every request,
      // and must NOT surface as 401 (which would log the user out / loop
      // refresh). Map it to a retryable 503 with a clear code.
      if (isDbUnreachable(err)) {
        this.logger.warn(`Auth temporarily unavailable — database unreachable: ${err?.message ?? err}`);
        throw new ServiceUnavailableException({
          code: 'AUTH.DB_UNAVAILABLE',
          message: 'Authentication service is temporarily unavailable. Please try again shortly.',
        });
      }
      throw err;
    }
    if (!user) {
      throw new UnauthorizedException({ code: 'AUTH.USER_NOT_FOUND', message: 'User not found' });
    }
    if (user.status !== 'ACTIVE') {
      // Any non-ACTIVE status (INACTIVE, SUSPENDED, PENDING, TERMINATED)
      // immediately terminates the session — no need to wait for next login.
      throw new UnauthorizedException({
        code: 'AUTH.ACCOUNT_STATUS',
        message: `Account is ${user.status.toLowerCase()}`,
        params: { status: user.status.toLowerCase() },
      });
    }
    // Phase 1.1-A (REV-019): the access token is valid only while its
    // session is the user's current session. Logout, password change or
    // reset, deactivation and a newer login replace or clear it.
    if (sessionIdOf(user.refreshToken) !== payload.sid) {
      throw new UnauthorizedException({ code: 'AUTH.SESSION_ENDED', message: 'Session has ended' });
    }
    if (isPasswordExpired(user.passwordExpiresAt) && !allowedWhileExpired(req)) {
      throw new ForbiddenException({
        code: 'AUTH.PASSWORD_EXPIRED',
        message: 'Your password has expired. Change it to continue.',
      });
    }
    // Phase 1.1-A (REV-019, SEC-12): re-validate the session tenant and
    // membership on every request. A removed/suspended membership or a
    // suspended tenant stops the token immediately; there is no fallback
    // to another tenant. Phase 1.1-B: the session tenant is the signed claim
    // only (no fallback to the home tenant). A session issued without a
    // tenant is accepted only while the user still has no home tenant.
    const sessionTenantId: string | undefined = payload?.tenantId ?? undefined;
    let scopeRejected: string | null;
    try {
      scopeRejected = await checkSessionScope(this.prisma, {
        userId: user.id, homeTenantId: user.agency?.tenantId,
        tenantId: sessionTenantId, membershipId: payload?.membershipId,
      });
    } catch (err: any) {
      if (isDbUnreachable(err)) {
        this.logger.warn(`Auth temporarily unavailable — database unreachable: ${err?.message ?? err}`);
        throw new ServiceUnavailableException({
          code: 'AUTH.DB_UNAVAILABLE',
          message: 'Authentication service is temporarily unavailable. Please try again shortly.',
        });
      }
      throw err;
    }
    if (scopeRejected) {
      throw new UnauthorizedException({ code: 'AUTH.TENANT_ACCESS_REVOKED', message: 'Tenant access is no longer valid' });
    }
    // Phase 1.2 (BD-01, BD-03, BD-05) — platform authority and the tenant
    // role. Platform authority comes ONLY from a PlatformAdmin row, and only
    // when its level covers this request (GET: SUPPORT, DELETE: SUPER, other
    // methods: OPERATOR). `agencyIsSystem` keeps its name for downstream
    // compatibility and now means exactly that. The role is the role held in
    // the SELECTED tenant: a role held in another tenant is never carried in.
    // @tenant-reviewed: phase12-tenant-authority
    let platformLevel: PlatformLevel | null;
    let tenantRole;
    // Phase 1.3 (REV-039): the operation's declared level (@PlatformAction /
    // @PlatformOnly), else the method default.
    const requiredPlatformLevel = requiredPlatformLevelFor(req);
    try {
      platformLevel = await this.platformAdminLevel(user.id);
      tenantRole = await resolveTenantRole(this.prisma, {
        userId: user.id,
        globalRole: user.role ? { id: user.role.id, name: user.role.name } : null,
        homeTenantId: user.agency?.tenantId ?? null,
        sessionTenantId,
        membershipId: payload?.membershipId ?? null,
        platformLevel,
        requiredPlatformLevel,
      });
    } catch (err: any) {
      if (isDbUnreachable(err)) {
        this.logger.warn(`Auth temporarily unavailable — database unreachable: ${err?.message ?? err}`);
        throw new ServiceUnavailableException({
          code: 'AUTH.DB_UNAVAILABLE',
          message: 'Authentication service is temporarily unavailable. Please try again shortly.',
        });
      }
      throw err;
    }
    const agencyIsSystem = platformLevelAtLeast(platformLevel, requiredPlatformLevel);
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      // The role in the selected tenant ('' = none; see tenant-authority.ts).
      role: tenantRole.roleName,
      roleId: tenantRole.roleId,
      roleSource: tenantRole.source,
      agencyId: user.agencyId,
      agencyIsSystem,
      // The PlatformAdmin row's level (null = none), whatever this request needs.
      platformLevel,
      // Phase 6 (REV-071): the level this request was authorized at.
      requiredPlatformLevel,
      // Phase 3.17 — active tenant + membership stamped at login or
      // tenant-switch time. Undefined on legacy tokens issued before
      // 3.17 (single-tenant fallback still works).
      // @tenant-reviewed: phase317-multi-tenant-login
      tenantId:     sessionTenantId,
      membershipId: payload?.membershipId,
      // Phase 1.1-A: login-session id (used by switch-tenant).
      sessionId: payload.sid,
      // Use the signed challenge time, never an authority level from the token.
      ...(platformLevel && Number.isSafeInteger(payload.secondFactorAt)
        ? { pa: true, paLevel: platformLevel, paMfaAt: payload.secondFactorAt } : {}),
    };
  }

  /**
   * Level of the user's PlatformAdmin row. The user was verified ACTIVE and
   * not deleted above, which is what PlatformAdminAccessService also requires.
   */
  private async platformAdminLevel(userId: string): Promise<PlatformLevel | null> {
    const pa = await (this.prisma as any).platformAdmin.findUnique({ // @tenant-reviewed: phase12-tenant-authority
      where: { userId }, select: { level: true },
    });
    return isPlatformLevel(pa?.level) ? pa.level : null;
  }
}
