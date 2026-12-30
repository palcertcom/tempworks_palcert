/**
 * Phase 1.1-A (SEC-27, REV-018) — issuing, verifying and storing session tokens.
 *
 * Token format
 *   access  : HS256, iss=tempworks-api, aud=tempworks-web,     typ=access,
 *             sub, jti, sid, email, role, tenantId?, membershipId?
 *   refresh : HS256, iss=tempworks-api, aud=tempworks-refresh, typ=refresh,
 *             sub, jti, sid, tenantId?, membershipId?
 * Access and refresh tokens are signed with different secrets, carry
 * different audiences and types, and each verification pins the algorithm,
 * so neither can be used in place of the other.
 *
 * Stored credential (Option A, BD-43: one per user, `users.refreshToken`,
 * no schema change)
 *   "rt1$<sid>$<HMAC-SHA-256(JWT_REFRESH_DIGEST_SECRET, full refresh token)>"
 * The digest covers the whole token (no 72-byte truncation as with bcrypt)
 * and is compared in constant time. `sid` identifies the session; it is
 * kept across an ordinary refresh and replaced by a login, a tenant switch
 * (Phase 1.1-B, REV-022) and a password change. Access tokens are accepted
 * only while their `sid` is the user's current session (so logout, password
 * change/reset, deactivation, a newer login and a tenant switch end the
 * earlier access tokens too).
 * Any other stored value (e.g. a legacy bcrypt hash) is never accepted.
 */
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import {
  ACCESS_TOKEN_AUDIENCE, ACCESS_TOKEN_TYPE, AUTH_CONFIG, AuthConfig, JWT_ALGORITHM, JWT_ISSUER,
  REFRESH_TOKEN_AUDIENCE, REFRESH_TOKEN_TYPE,
} from './auth-config';

export const STORED_CREDENTIAL_PREFIX = 'rt1';

export interface SessionSubject {
  userId: string;
  email: string;
  role: string;
  tenantId?: string;
  membershipId?: string;
  // Set exclusively by successful challenge consumption. Never copied to
  // refresh tokens, password-only logins, tenant switches or renewals.
  secondFactorAt?: number;
}

export interface RefreshClaims {
  sub: string;
  sid: string;
  jti: string;
  tenantId?: string;
  membershipId?: string;
  exp: number;
  iat: number;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  /** Value to store in users.refreshToken. Never returned to clients. */
  storedCredential: string;
  sid: string;
}

/** Reason codes for audit rows; never contain token material. */
export type RefreshRejection =
  | 'malformed' | 'signature-or-claims' | 'expired' | 'missing-claims'
  | 'user-not-found' | 'user-not-active' | 'tenant-not-valid' | 'membership-not-valid'
  | 'no-current-session' | 'legacy-credential' | 'not-current-credential' | 'concurrent-rotation';

export class RefreshRejectedError extends Error {
  constructor(readonly reason: RefreshRejection, readonly userId?: string) {
    super(`refresh rejected: ${reason}`);
  }
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Claim checks after signature verification, shared by the refresh path and
 * access-token validation (JwtStrategy). Throws RefreshRejectedError('missing-claims').
 */
export function checkTokenClaims(p: any, typ: string): RefreshClaims {
  if (!p || typeof p !== 'object' || p.typ !== typ
    || !nonEmpty(p.sub) || !nonEmpty(p.sid) || !nonEmpty(p.jti)
    || typeof p.exp !== 'number' || typeof p.iat !== 'number'
    || (p.tenantId !== undefined && !nonEmpty(p.tenantId))
    || (p.membershipId !== undefined && !nonEmpty(p.membershipId))
    || (p.membershipId !== undefined && p.tenantId === undefined)) {
    throw new RefreshRejectedError('missing-claims');
  }
  return p;
}

/** Prefix shared by every stored credential of one session (for conditional updates). */
export function credentialPrefix(sid: string): string {
  return `${STORED_CREDENTIAL_PREFIX}$${sid}$`;
}

/** The session id recorded in a stored credential, or null if none / legacy format. */
export function sessionIdOf(stored: string | null | undefined): string | null {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  return parts.length === 3 && parts[0] === STORED_CREDENTIAL_PREFIX && parts[1] ? parts[1] : null;
}

@Injectable()
export class SessionTokensService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  /** New login session (new sid) or continuation of an existing one (sid given). */
  async issue(subject: SessionSubject, sid: string = randomUUID()): Promise<IssuedSession> {
    const scope: Record<string, string> = {};
    if (subject.tenantId) scope.tenantId = subject.tenantId;
    if (subject.membershipId) scope.membershipId = subject.membershipId;

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(
        {
          typ: ACCESS_TOKEN_TYPE, sid, email: subject.email, role: subject.role, ...scope,
          ...(subject.secondFactorAt ? { secondFactorAt: subject.secondFactorAt } : {}),
        },
        {
          secret: this.config.accessSecret, algorithm: JWT_ALGORITHM, expiresIn: this.config.accessExpiresIn,
          issuer: JWT_ISSUER, audience: ACCESS_TOKEN_AUDIENCE, subject: subject.userId, jwtid: randomUUID(),
        },
      ),
      this.jwt.signAsync(
        { typ: REFRESH_TOKEN_TYPE, sid, ...scope },
        {
          secret: this.config.refreshSecret, algorithm: JWT_ALGORITHM, expiresIn: this.config.refreshExpiresIn,
          issuer: JWT_ISSUER, audience: REFRESH_TOKEN_AUDIENCE, subject: subject.userId, jwtid: randomUUID(),
        },
      ),
    ]);
    return { accessToken, refreshToken, storedCredential: this.storedCredential(sid, refreshToken), sid };
  }

  /**
   * Step 1+2 of the refresh order (REV-017): cryptographic verification
   * (signature, algorithm, issuer, audience, expiry) and then claim checks.
   * Nothing from the token is trusted before this returns.
   */
  async verifyRefreshToken(token: unknown): Promise<RefreshClaims> {
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096 || token.split('.').length !== 3) {
      throw new RefreshRejectedError('malformed');
    }
    let p: any;
    try {
      p = await this.jwt.verifyAsync(token, {
        secret: this.config.refreshSecret,
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: REFRESH_TOKEN_AUDIENCE,
      });
    } catch (e: any) {
      throw new RefreshRejectedError(e?.name === 'TokenExpiredError' ? 'expired' : 'signature-or-claims');
    }
    return checkTokenClaims(p, REFRESH_TOKEN_TYPE);
  }

  storedCredential(sid: string, refreshToken: string): string {
    return `${STORED_CREDENTIAL_PREFIX}$${sid}$${this.digest(refreshToken)}`;
  }

  /**
   * Step 5 (session eligibility + digest). Returns normally only if the
   * stored credential is in the current format, belongs to the token's
   * session, and its digest equals the digest of the presented token.
   */
  assertCurrentCredential(stored: string | null | undefined, claims: RefreshClaims, token: string, userId: string): void {
    if (!stored) throw new RefreshRejectedError('no-current-session', userId);
    const sid = sessionIdOf(stored);
    if (!sid) throw new RefreshRejectedError('legacy-credential', userId);
    const expected = Buffer.from(this.storedCredential(claims.sid, token), 'utf8');
    const actual = Buffer.from(stored, 'utf8');
    const same = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!same) throw new RefreshRejectedError('not-current-credential', userId);
  }

  private digest(token: string): string {
    return createHmac('sha256', this.config.refreshDigestSecret).update(token, 'utf8').digest('hex');
  }
}
