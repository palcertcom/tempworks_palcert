/**
 * Phase 1.1-A (SEC-23) — explicit TEST-ONLY auth configuration for the
 * DB harness scripts in this folder, which construct JwtStrategy directly.
 * Three independent random secrets are generated per process and validated
 * by the same rules as production (loadAuthConfig). Never use outside tests.
 *
 * Phase 1.1-B — harnessSessionPayload(): the harnesses used to call
 * `JwtStrategy.validate({ sub })` with a bare payload. Since Phase 1.1-A a
 * payload is accepted only if it carries the required claims, belongs to
 * the user's CURRENT session and to a valid tenant scope. This helper opens
 * a real synthetic session for a harness-created user through the supported
 * issuance path (SessionTokensService: same claims, stored credential and
 * tenant-scope rules as a login) and returns the verified access-token
 * payload, exactly what passport hands to validate(). No check is bypassed.
 */
import { randomBytes } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import {
  ACCESS_TOKEN_AUDIENCE, AuthConfig, JWT_ALGORITHM, JWT_ISSUER, loadAuthConfig,
} from '../../../src/auth/auth-config';
import { SessionTokensService } from '../../../src/auth/session-tokens.service';

let cfg: AuthConfig | undefined;
export function harnessAuthConfig(): AuthConfig {
  if (!cfg) {
    const r = () => randomBytes(48).toString('base64url');
    cfg = loadAuthConfig({ JWT_SECRET: r(), JWT_REFRESH_SECRET: r(), JWT_REFRESH_DIGEST_SECRET: r(), FINANCE_PREVIEW_SECRET: r() });
  }
  return cfg;
}

/** Opens a synthetic session (home tenant, as the legacy login does) and returns the verified access payload. */
export async function harnessSessionPayload(prisma: any, userId: string): Promise<any> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, role: { select: { name: true } }, agency: { select: { tenantId: true } } },
  });
  if (!user) throw new Error(`harness user ${userId} not found`);
  const tenantId: string | undefined = user.agency?.tenantId ?? undefined;
  let membershipId: string | undefined;
  if (tenantId) {
    const m = await prisma.tenantMembership.findUnique({
      where: { userId_tenantId: { userId, tenantId } }, select: { id: true, status: true },
    }).catch(() => null);
    if (m?.status === 'ACTIVE') membershipId = m.id;
  }
  const jwt = new JwtService({});
  const tokens = await new SessionTokensService(jwt, harnessAuthConfig()).issue({
    userId, email: user.email, role: user.role?.name ?? '', tenantId, membershipId,
  });
  await prisma.user.update({ where: { id: userId }, data: { refreshToken: tokens.storedCredential } });
  return jwt.verifyAsync(tokens.accessToken, {
    secret: harnessAuthConfig().accessSecret, algorithms: [JWT_ALGORITHM], issuer: JWT_ISSUER, audience: ACCESS_TOKEN_AUDIENCE,
  });
}
