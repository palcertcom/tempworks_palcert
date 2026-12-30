import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformAdminAccessService } from '../saas/platform-admin/platform-admin-access.service';
import { AuditLogService } from '../logs/audit-log.service';
import { EmailService } from '../email/email.service';
import { credentialPrefix, IssuedSession, RefreshRejectedError, SessionSubject, SessionTokensService } from './session-tokens.service';
import { checkSessionScope, ScopeRejection } from './session-scope';
import { TenantRoleSource, resolveEffectivePermissions } from './tenant-authority';

// ---------------------------------------------------------------------------
// Date helpers (plain JS — no date-fns dependency required)
// ---------------------------------------------------------------------------
function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

// Phase 1.1-B (REV-023) — two-factor policy. MAX_2FA_ATTEMPTS is the total
// number of code checks per login (it is carried over to a resent code, so
// a resend never grants new guesses). At most MAX_2FA_CHALLENGES_PER_WINDOW
// challenges (logins with 2FA + resends) may be created per account per
// window before resend is refused.
const MAX_2FA_ATTEMPTS = 5;
const TWO_FACTOR_TTL_MINUTES = 10;
const MAX_2FA_CHALLENGES_PER_WINDOW = 5;
const TWO_FACTOR_WINDOW_MINUTES = 15;
const LOCKOUT_MS = 30 * 60 * 1000;

type SessionWriteResult = { ok: boolean; tokens?: IssuedSession; reason?: ScopeRejection | 'conflict' };

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private config: ConfigService,
    private auditLog: AuditLogService,
    private emailService: EmailService,
    // Phase 3.9 — authority now resolved from PlatformAdmin only.
    // @tenant-reviewed: phase390-platform-admin-only-authority
    private platformAdminAccess: PlatformAdminAccessService,
    // Phase 1.1-A (SEC-27): signing, verification and stored digests.
    private sessionTokens: SessionTokensService,
  ) {}

  // ---------------------------------------------------------------------------
  // Validate user (used by local strategy if needed)
  // ---------------------------------------------------------------------------
  async validateUser(email: string, password: string) {
    const user = await this.prisma.user.findFirst({
      where: { email: email.trim().toLowerCase(), deletedAt: null },
      include: { role: true },
    });
    if (!user) return null;
    if (user.status !== 'ACTIVE') return null;
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) return null;
    return user;
  }

  // ---------------------------------------------------------------------------
  // Login
  // ---------------------------------------------------------------------------
  async login(
    loginDto: { agencyId?: string; email: string; password: string },
    ipAddress?: string,
  ) {
    // Phase 1.1-A (SEC-01): the legacy login never takes a tenant or
    // membership from the client; the home tenant is resolved server-side.
    return this.authenticate({ email: loginDto.email, password: loginDto.password, agencyId: loginDto.agencyId }, ipAddress);
  }

  /**
   * Credential check shared by /auth/login and /auth/login-v2.
   * `selectedMembershipId` is set only by loginV2, after it has resolved the
   * tenant and verified an ACTIVE membership server-side.
   */
  private async authenticate(
    loginDto: { agencyId?: string; email: string; password: string },
    ipAddress?: string,
    selectedMembershipId?: string,
  ) {
    const normalizedEmail = loginDto.email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email: normalizedEmail, deletedAt: null },
      include: { role: true, agency: { select: { id: true, name: true } } },
    });

    if (!user) {
      await this.auditLog.log({
        userEmail: normalizedEmail,
        action: 'LOGIN_FAILED',
        entity: 'User',
        entityId: 'unknown',
        changes: { reason: 'User not found' },
        ipAddress,
      });
      throw new UnauthorizedException({ code: 'AUTH.INVALID_CREDENTIALS', message: 'Invalid credentials' });
    }

    // Agency scope check — return generic error to prevent enumeration
    if (loginDto.agencyId && user.agencyId !== loginDto.agencyId) {
      await this.auditLog.log({
        userId: user.id,
        userEmail: user.email,
        action: 'LOGIN_FAILED',
        entity: 'User',
        entityId: user.id,
        changes: { reason: 'Agency mismatch' },
        ipAddress,
      });
      throw new UnauthorizedException({ code: 'AUTH.INVALID_CREDENTIALS', message: 'Invalid credentials' });
    }

    // Check lockout
    if (user.lockedAt) {
      const lockoutDurationMs = LOCKOUT_MS; // 30 minutes
      const unlockTime = new Date(user.lockedAt.getTime() + lockoutDurationMs);
      if (new Date() < unlockTime) {
        throw new UnauthorizedException({
          code: 'AUTH.ACCOUNT_LOCKED',
          message: 'Account is temporarily locked. Please try again later.',
        });
      }
      // Lockout period has passed — clear the lock
      await this.prisma.user.update({
        where: { id: user.id },
        data: { lockedAt: null, failedLoginAttempts: 0 },
      });
    }

    // Validate password
    const isPasswordValid = await bcrypt.compare(loginDto.password, user.passwordHash);

    if (!isPasswordValid) {
      const maxAttempts = await this.getSystemSettingNumber('MAX_LOGIN_ATTEMPTS', 3);
      const newFailedCount = (user.failedLoginAttempts ?? 0) + 1;

      const updateData: any = { failedLoginAttempts: newFailedCount };

      if (newFailedCount >= maxAttempts) {
        updateData.lockedAt = new Date();
        // Fire-and-forget email — never block login flow
        this.emailService
          .sendAccountLockedEmail(user.email, `${user.firstName} ${user.lastName}`, user.preferredLanguage as any)
          .catch(() => undefined);
        await this.auditLog.log({
          userId: user.id,
          userEmail: user.email,
          action: 'ACCOUNT_LOCKED',
          entity: 'User',
          entityId: user.id,
          changes: { failedLoginAttempts: newFailedCount },
          ipAddress,
        });
      }

      await this.prisma.user.update({ where: { id: user.id }, data: updateData });

      await this.auditLog.log({
        userId: user.id,
        userEmail: user.email,
        action: 'LOGIN_FAILED',
        entity: 'User',
        entityId: user.id,
        changes: { reason: 'Invalid password', attempt: newFailedCount },
        ipAddress,
      });

      throw new UnauthorizedException({ code: 'AUTH.INVALID_CREDENTIALS', message: 'Invalid credentials' });
    }

    // Password correct — reset failure counters
    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedAt: null },
    });

    // Status checks (after password validation to avoid status enumeration via timing)
    switch (user.status) {
      case 'PENDING':
        throw new UnauthorizedException({
          code: 'AUTH.ACCOUNT_PENDING',
          message: 'Account not yet activated. Please check your email.',
        });
      case 'INACTIVE':
        throw new UnauthorizedException({
          code: 'AUTH.ACCOUNT_INACTIVE',
          message: 'Account is inactive. Please contact your administrator.',
        });
      case 'SUSPENDED':
        throw new UnauthorizedException({
          code: 'AUTH.ACCOUNT_SUSPENDED',
          message: 'Account is suspended. Please contact your administrator.',
        });
      case 'TERMINATED':
        throw new UnauthorizedException({
          code: 'AUTH.ACCOUNT_TERMINATED',
          message: 'Account has been terminated.',
        });
    }

    // Password expiry check
    let passwordExpired = false;
    if (user.passwordExpiresAt && user.passwordExpiresAt < new Date()) {
      passwordExpired = true;
    }

    // If the user has 2FA enabled, do NOT issue tokens yet — create a
    // short-lived challenge, email the OTP, and return a challenge id.
    if ((user as any).twoFactorEnabled) {
      const { challenge, expiresAt } = await this.createTwoFactorChallenge(user.id, ipAddress, selectedMembershipId);
      this.emailService
        .sendTwoFactorCode(
          user.email,
          `${user.firstName} ${user.lastName}`,
          challenge.code,
          10,
          { ipAddress },
          user.preferredLanguage as any,
        )
        .catch(() => undefined);

      await this.auditLog.log({
        userId: user.id,
        userEmail: user.email,
        action: 'TWO_FACTOR_CHALLENGE_SENT',
        entity: 'User',
        entityId: user.id,
        ipAddress,
      });

      return {
        twoFactorRequired: true,
        challengeId: challenge.id,
        expiresAt,
        // Hint for the UI — the full email is not exposed
        emailHint: this.maskEmail(user.email),
      } as any;
    }

    return this.finalizeLogin(user, passwordExpired, ipAddress, selectedMembershipId, user.passwordHash);
  }

  // ---------------------------------------------------------------------------
  // Phase 3.13 — Tenant-aware login (POST /auth/login-v2)
  //
  // Resolves a tenant from `company` (slug → customDomain), verifies the
  // user belongs to that tenant via `User.agencyId → Agency.tenantId`, and
  // delegates the actual credential check to the existing login() method.
  //
  // Every failure mode (tenant not found, user not found, wrong password,
  // user outside tenant, inactive/deleted, ambiguous match) returns the
  // SAME generic 401 — operators may correlate via the audit log.
  //
  // @tenant-reviewed: phase313-tenant-aware-login
  // ---------------------------------------------------------------------------
  async loginV2(
    dto: { company: string; email: string; password: string },
    ipAddress?: string,
  ) {
    const generic = new UnauthorizedException({
      code: 'AUTH.INVALID_CREDENTIALS',
      message: 'Invalid company, email, or password',
    });
    const company = (dto.company ?? '').trim().toLowerCase();
    const email   = (dto.email ?? '').trim().toLowerCase();
    if (!company || !email || !dto.password) throw generic;

    // Resolve tenant — slug, then customDomain. No fuzzy matching.
    const tenant = await this.prisma.tenant.findFirst({
      where: { OR: [{ slug: company }, { customDomain: company }] },
      select: { id: true },
    });
    if (!tenant) {
      await this.auditLog.log({
        userEmail: email, action: 'LOGIN_FAILED', entity: 'User', entityId: 'unknown',
        changes: { reason: 'login-v2: tenant not resolved', company }, ipAddress,
      }).catch(() => undefined);
      throw generic;
    }

    // Phase 3.17 — resolve user via TenantMembership (many-to-many) so
    // one User row can belong to multiple tenants. Falls back to the
    // legacy `agency.tenantId` join during the transition: if no
    // membership row exists yet but the user's primary agency already
    // belongs to the resolved tenant, create the membership row on
    // the fly so subsequent logins go through the membership path.
    // @tenant-reviewed: phase317-multi-tenant-login
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: { id: true, agencyId: true, agency: { select: { tenantId: true } } },
    });
    if (!user) {
      await this.auditLog.log({
        userEmail: email, action: 'LOGIN_FAILED', entity: 'User', entityId: 'unknown',
        changes: { reason: 'login-v2: user not found' }, ipAddress,
      }).catch(() => undefined);
      throw generic;
    }

    let membership = await (this.prisma as any).tenantMembership.findUnique({
      where: { userId_tenantId: { userId: user.id, tenantId: tenant.id } },
      select: { id: true, status: true },
    }).catch(() => null);

    if (!membership) {
      // Legacy backfill: the user's primary agency may already pin them
      // to this tenant. If so, create the membership row transparently.
      if (user.agency?.tenantId === tenant.id) {
        try {
          membership = await (this.prisma as any).tenantMembership.create({
            data: {
              userId: user.id, tenantId: tenant.id,
              status: 'ACTIVE', joinedAt: new Date(),
            },
            select: { id: true, status: true },
          });
        } catch {
          // Race: another request just created the row.
          membership = await (this.prisma as any).tenantMembership.findUnique({
            where: { userId_tenantId: { userId: user.id, tenantId: tenant.id } },
            select: { id: true, status: true },
          }).catch(() => null);
        }
      }
    }

    if (!membership || membership.status !== 'ACTIVE') {
      await this.auditLog.log({
        userEmail: email, action: 'LOGIN_FAILED', entity: 'User', entityId: user.id,
        changes: { reason: 'login-v2: no active tenant membership', tenantId: tenant.id }, ipAddress,
      }).catch(() => undefined);
      throw generic;
    }

    // Delegate to existing login flow with agencyId pin so the agency-mismatch
    // path also enforces tenant membership defensively. Translate ANY 401 from
    // the legacy flow into the same generic message — no information leakage.
    // The tenant + membership context is stamped onto the issued JWT via
    // `SessionTokensService.issue` (finalizeLogin).
    try {
      const result = await this.authenticate(
        { email, password: dto.password, agencyId: user.agencyId },
        ipAddress,
        membership.id,
      );
      return result;
    } catch (err: any) {
      if (err instanceof UnauthorizedException) throw generic;
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // 2FA: create challenge, verify challenge
  // ---------------------------------------------------------------------------
  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return email;
    const head = local.slice(0, Math.min(2, local.length));
    return `${head}${'*'.repeat(Math.max(1, local.length - head.length))}@${domain}`;
  }

  /**
   * Phase 1.1-A (SEC-12): the tenant selected at login-v2 must survive the
   * 2FA step without a schema change. The selected membership id is bound
   * into the server-generated challenge identifier, which is stored in the
   * database and looked up by exact match: a client that alters it matches
   * no challenge. At verification the membership is re-validated (ACTIVE,
   * same user, tenant ACTIVE) and there is no fallback to another tenant.
   */
  static challengeSelection(challenge: string): { ok: boolean; membershipId?: string } {
    const m = /^[0-9a-f]{48}(?:\.m\.([A-Za-z0-9-]{1,100}))?$/.exec(challenge);
    return m ? { ok: true, membershipId: m[1] } : { ok: false };
  }

  /**
   * Phase 1.1-B (REV-023): creates a challenge and supersedes every older
   * open challenge of the user. The newest challenge always wins, also when
   * two are created concurrently (older = earlier createdAt, ties broken by
   * id), so at most one challenge per user stays usable.
   */
  private async createTwoFactorChallenge(userId: string, ipAddress?: string, selectedMembershipId?: string, carriedAttempts = 0) {
    // Phase 1.1-A (SEC-23): CSPRNG, uniform over 100000..999999.
    const code = String(crypto.randomInt(100000, 1000000)); // 6-digit
    const codeHash = await bcrypt.hash(code, 10);
    const expiresAt = addMinutes(new Date(), TWO_FACTOR_TTL_MINUTES);

    const record = await this.prisma.twoFactorChallenge.create({
      data: {
        userId,
        challenge: crypto.randomBytes(24).toString('hex') + (selectedMembershipId ? `.m.${selectedMembershipId}` : ''),
        codeHash,
        attempts: carriedAttempts,
        expiresAt,
        ipAddress,
      },
    });
    await this.prisma.twoFactorChallenge.updateMany({
      where: {
        userId, consumedAt: null, id: { not: record.id },
        OR: [{ createdAt: { lt: record.createdAt } }, { createdAt: record.createdAt, id: { lt: record.id } }],
      },
      data: { consumedAt: new Date() },
    });

    return { challenge: { id: record.challenge, code }, expiresAt };
  }

  /** Ends every open 2FA challenge of a user (password change or reset). */
  private async endTwoFactorChallenges(userId: string) {
    await this.prisma.twoFactorChallenge.updateMany({
      where: { userId, consumedAt: null },
      data: { consumedAt: new Date() },
    });
  }

  /**
   * Phase 1.1-B (REV-023) — verification order:
   *   1. the challenge exists, is open (not consumed or superseded) and not
   *      expired;
   *   2. one attempt is reserved atomically (attempts < limit), so
   *      concurrent requests can never check more codes than the policy
   *      allows;
   *   3. the code is compared;
   *   4. the challenge is consumed atomically (exactly one request can
   *      consume it);
   *   5. the account (status, deletion, lockout), the password state and the
   *      tenant membership are re-validated, and only then is a session
   *      issued (finalizeLogin, conditional write).
   */
  async verifyTwoFactor(challengeId: string, code: string, ipAddress?: string) {
    const invalid = (message = 'Verification code is invalid or has expired') =>
      new UnauthorizedException({ code: 'AUTH.TWO_FACTOR_INVALID', message });
    const record = await this.prisma.twoFactorChallenge.findUnique({
      where: { challenge: challengeId },
      include: { user: { include: { role: true, agency: true } } },
    });
    const now = new Date();
    if (!record || record.consumedAt || record.expiresAt <= now) throw invalid();               // 1
    const selection = AuthService.challengeSelection(record.challenge);
    if (!selection.ok) throw invalid();

    const reserved = await this.prisma.twoFactorChallenge.updateMany({                         // 2
      where: { id: record.id, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_2FA_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (reserved.count !== 1) {
      const fresh = await this.prisma.twoFactorChallenge.findUnique({ where: { id: record.id }, select: { attempts: true } });
      if ((fresh?.attempts ?? MAX_2FA_ATTEMPTS) >= MAX_2FA_ATTEMPTS) {
        await this.prisma.twoFactorChallenge.updateMany({ where: { id: record.id, consumedAt: null }, data: { consumedAt: new Date() } });
        throw new UnauthorizedException({ code: 'AUTH.TWO_FACTOR_TOO_MANY_ATTEMPTS', message: 'Too many attempts. Please sign in again.' });
      }
      throw invalid();
    }

    const valid = await bcrypt.compare(String(code ?? '').trim(), record.codeHash);           // 3
    if (!valid) {
      await this.auditLog.log({
        userId: record.userId,
        userEmail: record.user.email,
        action: 'TWO_FACTOR_FAILED',
        entity: 'User',
        entityId: record.userId,
        ipAddress,
      });
      throw invalid('Invalid verification code');
    }

    const consumed = await this.prisma.twoFactorChallenge.updateMany({                         // 4
      where: { id: record.id, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw invalid();

    const user = record.user;                                                                   // 5
    const locked = !!user?.lockedAt && Date.now() < user.lockedAt.getTime() + LOCKOUT_MS;
    if (!user || user.deletedAt || user.status !== 'ACTIVE' || locked) {
      throw new UnauthorizedException({ code: 'AUTH.ACCOUNT_INACTIVE', message: 'Account is not active' });
    }

    const passwordExpired = !!user.passwordExpiresAt && user.passwordExpiresAt < new Date();

    await this.auditLog.log({
      userId: user.id,
      userEmail: user.email,
      action: 'TWO_FACTOR_VERIFIED',
      entity: 'User',
      entityId: user.id,
      ipAddress,
    });

    // The password hash read before consumption: a password change or reset
    // after that point makes the session write fail (finalizeLogin).
    return this.finalizeLogin(user as any, passwordExpired, ipAddress, selection.membershipId, user.passwordHash, Date.now());
  }

  /**
   * Phase 1.1-B (REV-023): a resend consumes the presented challenge
   * atomically (so a stale or superseded challenge can never be revived and
   * concurrent resends create one new challenge), carries its attempt count
   * over, and is refused when the account already created
   * MAX_2FA_CHALLENGES_PER_WINDOW challenges in the window.
   */
  async resendTwoFactor(challengeId: string, ipAddress?: string) {
    const expired = () => new UnauthorizedException({ code: 'AUTH.TWO_FACTOR_EXPIRED', message: 'Verification session expired. Please sign in again.' });
    const record = await this.prisma.twoFactorChallenge.findUnique({
      where: { challenge: challengeId },
      include: { user: true },
    });
    const now = new Date();
    if (!record || record.consumedAt || record.expiresAt <= now) throw expired();
    // Keep the tenant selected at login (SEC-12).
    const selection = AuthService.challengeSelection(record.challenge);
    if (!selection.ok) throw expired();
    if (record.user.deletedAt || record.user.status !== 'ACTIVE') throw expired();
    if (record.attempts >= MAX_2FA_ATTEMPTS) {
      await this.prisma.twoFactorChallenge.updateMany({ where: { id: record.id, consumedAt: null }, data: { consumedAt: now } });
      throw new UnauthorizedException({ code: 'AUTH.TWO_FACTOR_TOO_MANY_ATTEMPTS', message: 'Too many attempts. Please sign in again.' });
    }
    const recent = await this.prisma.twoFactorChallenge.count({
      where: { userId: record.userId, createdAt: { gt: addMinutes(now, -TWO_FACTOR_WINDOW_MINUTES) } },
    });
    if (recent >= MAX_2FA_CHALLENGES_PER_WINDOW) {
      throw new HttpException({ code: 'AUTH.TWO_FACTOR_RESEND_LIMIT', message: 'Too many verification codes requested. Please wait and sign in again.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const consumed = await this.prisma.twoFactorChallenge.updateMany({
      where: { id: record.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) throw expired();

    const { challenge, expiresAt } = await this.createTwoFactorChallenge(record.userId, ipAddress, selection.membershipId, record.attempts);
    this.emailService
      .sendTwoFactorCode(
        record.user.email,
        `${record.user.firstName} ${record.user.lastName}`,
        challenge.code,
        TWO_FACTOR_TTL_MINUTES,
        { ipAddress },
        (record.user as any).preferredLanguage,
      )
      .catch(() => undefined);
    return { challengeId: challenge.id, expiresAt };
  }

  private async finalizeLogin(
    user: { id: string; email: string; firstName: string; lastName: string; agencyId: string; role: { name: string }; agency?: any },
    passwordExpired: boolean,
    ipAddress: string | undefined,
    selectedMembershipId: string | undefined,
    verifiedPasswordHash: string,
    secondFactorAt?: number,
  ) {
    // Phase 1.1-A (SEC-01/SEC-12): resolve and validate the session tenant
    // server-side. An invalid selection is rejected, never replaced.
    const scope = await this.resolveLoginScope(user.id, selectedMembershipId);
    const rejectScope = async () => {
      await this.auditLog.log({
        userId: user.id, userEmail: user.email, action: 'LOGIN_FAILED', entity: 'User', entityId: user.id,
        changes: { reason: 'no valid tenant scope' }, ipAddress,
      }).catch(() => undefined);
      return new UnauthorizedException({ code: 'AUTH.TENANT_MEMBERSHIP_REQUIRED', message: 'No active membership for this tenant' });
    };
    if (!scope) throw await rejectScope();

    // Phase 1.1-A (SEC-27): new login session; the stored credential is an
    // HMAC digest of the full refresh token, bound to the new session id.
    // Phase 1.1-B (REV-024): written only if the account is still ACTIVE,
    // not deleted, and its password is still the one that was verified (a
    // concurrent password change/reset, deactivation or deletion wins), with
    // the tenant scope re-checked under row locks in the same transaction.
    const write = await this.commitSession({
      subject: {
        userId: user.id, email: user.email, role: user.role.name,
        tenantId: scope.tenantId, membershipId: scope.membershipId,
        ...(secondFactorAt && !passwordExpired ? { secondFactorAt } : {}),
      },
      homeTenantId: scope.homeTenantId,
      where: { passwordHash: verifiedPasswordHash },
      data: { lastLoginAt: new Date() },
    });
    if (!write.ok) {
      if (write.reason !== 'conflict') throw await rejectScope();
      throw new UnauthorizedException({ code: 'AUTH.INVALID_CREDENTIALS', message: 'Invalid credentials' });
    }

    // Stamp the audit row with the tenant the session was actually opened
    // against so LOGIN entries scope to the right tenant on read.
    const loginTenantId = scope.tenantId ?? null;
    await this.auditLog.log({
      userId: user.id,
      userEmail: user.email,
      action: 'LOGIN',
      entity: 'User',
      entityId: user.id,
      ipAddress,
      tenantId: loginTenantId,
      // Phase 1.1-B: a session without a tenant is only possible for a user
      // whose agency has no tenant; it is recorded so it stays visible.
      ...(loginTenantId ? {} : { changes: { scope: 'unscoped-legacy-agency' } }),
    });

    return {
      accessToken: write.tokens.accessToken,
      refreshToken: write.tokens.refreshToken,
      passwordExpired,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role.name,
        agencyId: user.agencyId,
        agency: user.agency ?? null,
      },
    };
  }

  /**
   * Phase 1.1-B (REV-022/REV-024, membership race) — the single place where
   * a session credential is written. In one transaction:
   *   1. the tenant scope is re-checked with the membership and tenant rows
   *      locked FOR SHARE (a concurrent revocation waits or is seen);
   *   2. the credential is written with a conditional update: the user must
   *      still exist, not be deleted, be ACTIVE and match `where` (e.g. the
   *      previous session, the verified password hash).
   * Returns the tokens only if both succeeded; otherwise nothing is written.
   */
  private async commitSession(p: {
    subject: SessionSubject;
    homeTenantId: string | null | undefined;
    sid?: string;
    where?: Record<string, unknown>;
    data?: Record<string, unknown>;
  }): Promise<SessionWriteResult> {
    const tokens = await this.sessionTokens.issue(p.subject, p.sid);
    return this.prisma.$transaction(async (tx) => {
      const rejected = await checkSessionScope(tx, {
        userId: p.subject.userId, homeTenantId: p.homeTenantId,
        tenantId: p.subject.tenantId, membershipId: p.subject.membershipId,
      }, { lock: true });
      if (rejected) return { ok: false, reason: rejected } as SessionWriteResult;
      const { count } = await tx.user.updateMany({
        where: { id: p.subject.userId, deletedAt: null, status: 'ACTIVE', ...(p.where ?? {}) },
        data: { ...(p.data ?? {}), refreshToken: tokens.storedCredential },
      });
      return (count === 1 ? { ok: true, tokens } : { ok: false, reason: 'conflict' }) as SessionWriteResult;
    });
  }

  /**
   * Phase 1.1-A (SEC-01/SEC-12): the tenant scope of a new session.
   * - with a selected membership (login-v2, 2FA after login-v2): that
   *   membership's tenant, if the membership is ACTIVE, belongs to the user
   *   and its tenant is ACTIVE;
   * - otherwise: the user's home tenant (agency binding, server-side), with
   *   the user's ACTIVE membership in it when one exists;
   * - a user whose agency has no tenant at all gets an unscoped session
   *   (legacy agency, pre-backfill); this is audited and never widened.
   * Returns null when the scope is not valid (caller must reject). The
   * check is repeated under row locks when the session is written
   * (commitSession).
   */
  private async resolveLoginScope(userId: string, selectedMembershipId?: string): Promise<{ tenantId?: string; membershipId?: string; homeTenantId: string | null } | null> {
    const db = this.prisma as any;
    const home: string | null = (await this.prisma.user.findUnique({
      where: { id: userId }, select: { agency: { select: { tenantId: true } } },
    }))?.agency?.tenantId ?? null;
    let scope: { tenantId?: string; membershipId?: string };
    if (selectedMembershipId) {
      const m = await db.tenantMembership.findUnique({ where: { id: selectedMembershipId }, select: { tenantId: true } });
      if (!m) return null;
      scope = { tenantId: m.tenantId, membershipId: selectedMembershipId };
    } else {
      if (!home) return { homeTenantId: null };   // no tenant-bound agency: no tenant scope (legacy)
      const m = await db.tenantMembership.findUnique({
        where: { userId_tenantId: { userId, tenantId: home } }, select: { id: true, status: true },
      });
      scope = { tenantId: home, membershipId: m?.status === 'ACTIVE' ? m.id : undefined };
    }
    const rejected = await checkSessionScope(this.prisma, { userId, homeTenantId: home, ...scope });
    return rejected ? null : { ...scope, homeTenantId: home };
  }

  // ---------------------------------------------------------------------------
  // 2FA: enable / disable for self
  // ---------------------------------------------------------------------------
  async setTwoFactorEnabled(userId: string, enabled: boolean, ipAddress?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException({ code: 'AUTH.USER_NOT_FOUND', message: 'User not found' });
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: enabled },
    });
    await this.auditLog.log({
      userId,
      userEmail: user.email,
      action: enabled ? 'TWO_FACTOR_ENABLED' : 'TWO_FACTOR_DISABLED',
      entity: 'User',
      entityId: userId,
      ipAddress,
    });
    return { twoFactorEnabled: enabled };
  }

  // ---------------------------------------------------------------------------
  // Logout
  // ---------------------------------------------------------------------------
  /**
   * Phase 1.1-B (REV-024): logout ends only the session that sent it. The
   * credential is cleared with a conditional update on that session id, so
   * a delayed logout from an older session can never end a newer login.
   */
  async logout(userId: string, ipAddress?: string, sessionTenantId?: string | null, sessionId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, agency: { select: { tenantId: true } } },
    });
    const { count } = sessionId
      ? await this.prisma.user.updateMany({
        where: { id: userId, refreshToken: { startsWith: credentialPrefix(sessionId) } },
        data: { refreshToken: null },
      })
      : { count: 0 };
    // Tenant for the audit row: the session's active tenant (from the JWT
    // that authorised this logout) wins; fall back to the user's primary
    // agency tenant for legacy callers that don't carry one.
    const logoutTenantId = sessionTenantId ?? (user as any)?.agency?.tenantId ?? null;
    await this.auditLog.log({
      userId,
      userEmail: user?.email,
      action: 'LOGOUT',
      entity: 'User',
      entityId: userId,
      ipAddress,
      tenantId: logoutTenantId,
      ...(count === 1 ? {} : { changes: { sessionAlreadyEnded: true } }),
    });
  }

  // ---------------------------------------------------------------------------
  // Refresh tokens
  // ---------------------------------------------------------------------------
  /**
   * Phase 1.1-A (SEC-27, SEC-12, REV-017, REV-018) — refresh in this order:
   *   1. cryptographic verification (signature, HS256, issuer, refresh
   *      audience, expiry);  2. claim validation (typ, sub, sid, jti, scope);
   *   3. user exists, not deleted, ACTIVE;  4. tenant + membership valid in
   *   the database (no fallback);  5. the stored credential is the current
   *   one for this session (HMAC digest, constant-time);  6. atomic,
   *   conditional replacement (exactly one concurrent caller wins);
   *   7. tokens are returned only after the replacement succeeded.
   * A rejected request never changes the stored credential, so a losing
   * concurrent request cannot end the winner's session.
   */
  async refreshTokens(refreshToken: string, ipAddress?: string) {
    let userId: string | undefined;
    try {
      const claims = await this.sessionTokens.verifyRefreshToken(refreshToken);       // 1 + 2
      const user = await this.prisma.user.findFirst({                                  // 3
        where: { id: claims.sub, deletedAt: null },
        select: {
          id: true, email: true, status: true, refreshToken: true,
          role: { select: { name: true } }, agency: { select: { tenantId: true } },
        },
      });
      if (!user) throw new RefreshRejectedError('user-not-found');
      userId = user.id;
      if (user.status !== 'ACTIVE') throw new RefreshRejectedError('user-not-active', user.id);
      const scope = await checkSessionScope(this.prisma, {                             // 4
        userId: user.id, homeTenantId: user.agency?.tenantId,
        tenantId: claims.tenantId, membershipId: claims.membershipId,
      });
      if (scope) throw new RefreshRejectedError(scope, user.id);
      this.sessionTokens.assertCurrentCredential(user.refreshToken, claims, refreshToken, user.id); // 5

      // 6: same session id (an ordinary refresh does not start a new
      // session), conditional on the credential still being the one that was
      // checked; the scope is re-checked under row locks in the same
      // transaction (Phase 1.1-B, membership-revocation race).
      const write = await this.commitSession({
        subject: {
          userId: user.id, email: user.email, role: user.role.name,
          tenantId: claims.tenantId, membershipId: claims.membershipId,
        },
        homeTenantId: user.agency?.tenantId,
        sid: claims.sid,
        where: { refreshToken: user.refreshToken },
      });
      if (!write.ok) throw new RefreshRejectedError(write.reason === 'conflict' ? 'concurrent-rotation' : write.reason, user.id);
      return { accessToken: write.tokens.accessToken, refreshToken: write.tokens.refreshToken };   // 7
    } catch (err) {
      if (!(err instanceof RefreshRejectedError)) throw err;
      const suspectedReuse = err.reason === 'not-current-credential' || err.reason === 'concurrent-rotation';
      // Audit without any token material. No account-wide revocation on
      // reuse (REV-018: that would let anyone holding an old token log the
      // user out); the current session stays valid.
      await this.auditLog.log({
        userId: err.userId ?? userId,
        action: 'REFRESH_REJECTED',
        entity: 'User',
        entityId: err.userId ?? userId ?? 'unknown',
        changes: { reason: err.reason, ...(suspectedReuse ? { suspectedReuse: true } : {}) },
        ipAddress,
      }).catch(() => undefined);
      throw new UnauthorizedException({ code: 'AUTH.INVALID_REFRESH_TOKEN', message: 'Invalid refresh token' });
    }
  }

  // ---------------------------------------------------------------------------
  // Change password
  // ---------------------------------------------------------------------------
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    ipAddress?: string,
    session?: { tenantId?: string; membershipId?: string },
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: { role: true, agency: { select: { tenantId: true } } },
    });
    if (!user) throw new UnauthorizedException({ code: 'AUTH.USER_NOT_FOUND', message: 'User not found' });

    const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isValid) {
      await this.auditLog.log({
        userId,
        userEmail: user.email,
        action: 'CHANGE_PASSWORD_FAILED',
        entity: 'User',
        entityId: userId,
        changes: { reason: 'Current password incorrect' },
        ipAddress,
      });
      throw new BadRequestException({ code: 'AUTH.CURRENT_PASSWORD_INCORRECT', message: 'Current password is incorrect' });
    }

    this.validatePasswordStrength(newPassword);

    const newHash = await bcrypt.hash(newPassword, 12);
    const now = new Date();
    // Phase 1.1-B (REV-024): one conditional write changes the password,
    // ends every existing session and opens this device's new session
    // (same tenant scope as the caller's session, re-validated under row
    // locks). It applies only if the password is still the one verified
    // above, so of two concurrent changes only one succeeds. If the scope is
    // no longer valid the password is still changed and no session is
    // opened (the caller signs in again).
    const passwordData = {
      passwordHash: newHash,
      passwordChangedAt: now,
      passwordExpiresAt: addDays(now, 30),
    };
    const write = await this.commitSession({
      subject: {
        userId, email: user.email, role: user.role.name,
        tenantId: session?.tenantId, membershipId: session?.membershipId,
      },
      homeTenantId: user.agency?.tenantId,
      where: { passwordHash: user.passwordHash },
      data: passwordData,
    });
    let fresh: { accessToken?: string; refreshToken?: string } = {};
    if (write.ok) {
      fresh = { accessToken: write.tokens.accessToken, refreshToken: write.tokens.refreshToken };
    } else {
      const { count } = write.reason === 'conflict'
        ? { count: 0 }
        : await this.prisma.user.updateMany({
          where: { id: userId, deletedAt: null, passwordHash: user.passwordHash },
          data: { ...passwordData, refreshToken: null },
        });
      if (count !== 1) {
        throw new BadRequestException({ code: 'AUTH.PASSWORD_CHANGE_CONFLICT', message: 'The password was changed by another request. Please sign in again.' });
      }
    }
    await this.endTwoFactorChallenges(userId);

    await this.auditLog.log({
      userId,
      userEmail: user.email,
      action: 'CHANGE_PASSWORD',
      entity: 'User',
      entityId: userId,
      ipAddress,
    });

    this.emailService
      .sendPasswordChangedConfirmation(
        user.email,
        `${user.firstName} ${user.lastName}`,
        { changedAt: now, ipAddress, initiator: 'self' },
      )
      .catch(() => undefined);

    return { message: 'Password changed successfully', ...fresh };
  }

  // ---------------------------------------------------------------------------
  // Get current user profile
  // ---------------------------------------------------------------------------
  async getMe(userId: string, opts?: {
    activeTenantId?: string;
    tenantRole?: { roleId: string | null; roleName: string; roleSource?: TenantRoleSource };
  }) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        agency: true,
      },
    });
    if (!user) throw new UnauthorizedException({ code: 'AUTH.USER_NOT_FOUND', message: 'User not found' });

    // Merge role defaults with any agency-wide permission overrides applied
    // by Tempworks admins. `allow=true` adds a permission; `allow=false`
    // strips one. Run only for users tied to an agency.
    // Phase 1.2 (BD-05): with the session's tenant role (from JwtStrategy)
    // the permissions are those of that tenant role — the same resolution
    // RolesGuard uses. Without it (internal callers) the home role applies.
    const tr = opts?.tenantRole;
    const effectivePermissions = [...await resolveEffectivePermissions(this.prisma, tr
      ? { id: user.id, roleId: tr.roleId, roleSource: tr.roleSource, agencyId: user.agencyId }
      : { id: user.id, roleId: user.roleId, roleSource: 'home', agencyId: user.agencyId })];

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      photoUrl: (user as any).photoUrl ?? null,
      role: tr ? tr.roleName : user.role.name,
      roleId: tr ? tr.roleId : user.roleId,
      roleSource: tr?.roleSource ?? 'home',
      agencyId: user.agencyId,
      // Phase 3.9 — `agency.isSystem` column dropped. `agencyIsSystem` is
      // now derived from PlatformAdmin authority; the legacy nested
      // `agency.isSystem` field is kept in the payload for one release
      // mirroring the derived value for backwards-compatible clients.
      // @tenant-reviewed: phase390-platform-admin-only-authority
      agency: user.agency ? { id: user.agency.id, name: user.agency.name, isSystem: await this.platformAdminAccess.isPlatformAdmin(user.id) } : null,
      agencyIsSystem: await this.platformAdminAccess.isPlatformAdmin(user.id),
      // Phase 3.15 — expose PlatformAdmin level so the frontend can gate
      // the Platform Administration sidebar group and Tenants page.
      // @tenant-reviewed: phase315-tenant-management-module
      platformAdmin: await (async () => {
        const pa = await (this.prisma as any).platformAdmin.findUnique({
          where: { userId: user.id }, select: { level: true },
        }).catch(() => null);
        return { level: pa?.level ?? 'NONE' };
      })(),
      // Phase 3.17 — list every tenant this user can switch into.
      // Used by the topbar tenant picker. Empty for legacy users until
      // they log in once via /auth/login-v2 (the auto-backfill on
      // loginV2 creates the membership row on first login).
      // @tenant-reviewed: phase317-multi-tenant-login
      memberships: await (async () => {
        try {
          const rows = await (this.prisma as any).tenantMembership.findMany({
            where: { userId: user.id, status: 'ACTIVE' },
            select: {
              id: true, tenantId: true, joinedAt: true,
              tenant: { select: { id: true, slug: true, name: true, status: true } },
            },
          });
          return rows.map((r: any) => ({
            membershipId: r.id,
            tenantId:     r.tenantId,
            slug:         r.tenant?.slug,
            name:         r.tenant?.name,
            status:       r.tenant?.status,
            joinedAt:     r.joinedAt,
          }));
        } catch { return []; }
      })(),
      // Phase 3.17 — derived from the user's primary agency.tenantId so
      // the "My Tenant Members" page can route to the right tenant even
      // for accounts that pre-date the TenantMembership backfill.
      // @tenant-reviewed: phase317-multi-tenant-login
      primaryTenantId: (user as any).agency?.tenantId ?? null,
      // Phase 3.17 — the tenant the current JWT is bound to. Falls back
      // to primaryTenantId for legacy tokens issued before 3.17.
      // @tenant-reviewed: phase317-multi-tenant-login
      activeTenantId: opts?.activeTenantId ?? (user as any).agency?.tenantId ?? null,
      permissions: effectivePermissions,
      status: user.status,
      lastLoginAt: user.lastLoginAt,
      twoFactorEnabled: (user as any).twoFactorEnabled ?? false,
      // Session policy — read here so every authenticated client gets the
      // current value without needing admin permissions on /settings.
      sessionIdleTimeoutMinutes: await this.getSystemSettingNumber(
        'SESSION_IDLE_TIMEOUT_MINUTES',
        30,
      ),
    };
  }

  // ---------------------------------------------------------------------------
  // Activate account (from email link)
  // ---------------------------------------------------------------------------
  async activateAccount(
    token: string,
    password: string,
  ): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const invalid = () => new BadRequestException({ code: 'AUTH.ACTIVATION_INVALID', message: 'Activation link is invalid or has expired' });
    if (typeof token !== 'string' || !token || typeof password !== 'string') throw invalid();
    const activationToken = await this.prisma.activationToken.findFirst({
      where: {
        token,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: {
        user: { include: { role: true } },
      },
    });

    if (!activationToken || activationToken.user.deletedAt) throw invalid();

    this.validatePasswordStrength(password);

    const passwordHash = await bcrypt.hash(password, 12);
    const now = new Date();

    // Phase 1.1-B (REV-024): consume the activation token atomically first,
    // so two concurrent activations with the same link cannot both set a
    // password; a suspended/terminated or deleted account is not activated.
    const consumed = await this.prisma.activationToken.updateMany({
      where: { id: activationToken.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) throw invalid();
    const activated = await this.prisma.user.updateMany({
      where: { id: activationToken.userId, deletedAt: null, status: { notIn: ['SUSPENDED', 'TERMINATED'] } },
      data: {
        status: 'ACTIVE',
        passwordHash,
        passwordChangedAt: now,
        passwordExpiresAt: addDays(now, 30),
        refreshToken: null,
      },
    });
    if (activated.count !== 1) throw invalid();

    await this.auditLog.log({
      userId: activationToken.userId,
      userEmail: activationToken.user.email,
      action: 'ACCOUNT_ACTIVATED',
      entity: 'User',
      entityId: activationToken.userId,
    });

    // Send welcome email (fire-and-forget)
    this.emailService
      .sendWelcomeEmail(
        activationToken.user.email,
        `${activationToken.user.firstName} ${activationToken.user.lastName}`,
      )
      .catch(() => undefined);

    const scope = await this.resolveLoginScope(activationToken.userId);
    const membershipRequired = () => new UnauthorizedException({ code: 'AUTH.TENANT_MEMBERSHIP_REQUIRED', message: 'No active membership for this tenant' });
    if (!scope) throw membershipRequired();
    const write = await this.commitSession({
      subject: {
        userId: activationToken.user.id,
        email: activationToken.user.email,
        role: activationToken.user.role.name,
        tenantId: scope.tenantId,
        membershipId: scope.membershipId,
      },
      homeTenantId: scope.homeTenantId,
      where: { passwordHash },
      data: { lastLoginAt: new Date() },
    });
    if (!write.ok) {
      if (write.reason !== 'conflict') throw membershipRequired();
      throw new UnauthorizedException({ code: 'AUTH.SESSION_ENDED', message: 'Please sign in' });
    }

    return {
      accessToken: write.tokens.accessToken,
      refreshToken: write.tokens.refreshToken,
      user: {
        id: activationToken.user.id,
        email: activationToken.user.email,
        firstName: activationToken.user.firstName,
        lastName: activationToken.user.lastName,
        role: activationToken.user.role.name,
        agencyId: activationToken.user.agencyId,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Forgot password (user-initiated)
  // ---------------------------------------------------------------------------
  async forgotPassword(email: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { email: email.trim().toLowerCase(), deletedAt: null },
    });

    if (user && user.status === 'ACTIVE') {
      const frontendUrl = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');

      // Invalidate existing unused USER_INITIATED tokens
      await this.prisma.passwordResetToken.updateMany({
        where: { userId: user.id, type: 'USER_INITIATED', usedAt: null },
        data: { usedAt: new Date() },
      });

      const token = crypto.randomBytes(32).toString('hex');
      await this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          token,
          type: 'USER_INITIATED',
          expiresAt: addMinutes(new Date(), 60),
        },
      });

      this.emailService
        .sendPasswordResetEmail(
          user.email,
          `${user.firstName} ${user.lastName}`,
          token,
          frontendUrl,
          false,
          user.preferredLanguage as any,
        )
        .catch(() => undefined);

      await this.auditLog.log({
        userId: user.id,
        userEmail: user.email,
        action: 'PASSWORD_RESET_REQUESTED',
        entity: 'User',
        entityId: user.id,
      });
    }

    // Always return void — no enumeration
  }

  // ---------------------------------------------------------------------------
  // Admin-initiated password reset
  // ---------------------------------------------------------------------------
  async adminResetPassword(userId: string, actorId: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    const frontendUrl = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');

    // Invalidate existing unused ADMIN_INITIATED tokens
    await this.prisma.passwordResetToken.updateMany({
      where: { userId: user.id, type: 'ADMIN_INITIATED', usedAt: null },
      data: { usedAt: new Date() },
    });

    const token = crypto.randomBytes(32).toString('hex');
    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        token,
        type: 'ADMIN_INITIATED',
        expiresAt: addMinutes(new Date(), 60),
      },
    });

    this.emailService
      .sendPasswordResetEmail(
        user.email,
        `${user.firstName} ${user.lastName}`,
        token,
        frontendUrl,
        true,
        user.preferredLanguage as any,
      )
      .catch(() => undefined);

    await this.auditLog.log({
      userId: actorId,
      userEmail: user.email,
      action: 'PASSWORD_RESET_TRIGGERED_BY_ADMIN',
      entity: 'User',
      entityId: userId,
      changes: { targetUserId: userId },
    });
  }

  // ---------------------------------------------------------------------------
  // Reset password (apply new password from token)
  // ---------------------------------------------------------------------------
  async resetPassword(token: string, newPassword: string, ipAddress?: string): Promise<void> {
    if (typeof token !== 'string' || !token || typeof newPassword !== 'string') {
      throw new BadRequestException({ code: 'AUTH.RESET_INVALID', message: 'Reset link is invalid or has expired' });
    }
    const resetToken = await this.prisma.passwordResetToken.findFirst({
      where: {
        token,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!resetToken) {
      throw new BadRequestException({ code: 'AUTH.RESET_INVALID', message: 'Reset link is invalid or has expired' });
    }

    this.validatePasswordStrength(newPassword);

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const now = new Date();

    // Phase 1.1-B (REV-024): consume the reset token atomically before the
    // password is changed, so one link changes the password at most once
    // (concurrent requests with the same link: one wins). Ends every
    // session (refresh and, through the session id, access tokens) and every
    // open 2FA challenge; a login that verified the old password and has
    // not yet written its session fails its conditional write.
    const consumed = await this.prisma.passwordResetToken.updateMany({
      where: { id: resetToken.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) {
      throw new BadRequestException({ code: 'AUTH.RESET_INVALID', message: 'Reset link is invalid or has expired' });
    }
    const updated = await this.prisma.user.updateMany({
      where: { id: resetToken.userId, deletedAt: null },
      data: {
        passwordHash,
        passwordChangedAt: now,
        passwordExpiresAt: addDays(now, 30),
        refreshToken: null, // invalidate all active sessions
      },
    });
    if (updated.count !== 1) {
      throw new BadRequestException({ code: 'AUTH.RESET_INVALID', message: 'Reset link is invalid or has expired' });
    }
    await this.endTwoFactorChallenges(resetToken.userId);

    // Invalidate any other unused tokens for this user
    await this.prisma.passwordResetToken.updateMany({
      where: { userId: resetToken.userId, usedAt: null },
      data: { usedAt: now },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: resetToken.userId },
      select: { email: true, firstName: true, lastName: true },
    });

    await this.auditLog.log({
      userId: resetToken.userId,
      userEmail: user?.email,
      action: 'PASSWORD_RESET',
      entity: 'User',
      entityId: resetToken.userId,
      ipAddress,
    });

    if (user?.email) {
      this.emailService
        .sendPasswordChangedConfirmation(
          user.email,
          `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email,
          {
            changedAt: now,
            ipAddress,
            initiator: resetToken.type === 'ADMIN_INITIATED' ? 'admin' : 'reset',
          },
        )
        .catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------------------
  // Resend activation email
  // ---------------------------------------------------------------------------
  async resendActivation(userId: string, actorId: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    if (user.status !== 'PENDING' && user.status !== 'INACTIVE') {
      throw new BadRequestException({
        code: 'AUTH.ACCOUNT_STATUS',
        message: 'Activation email can only be resent for PENDING or INACTIVE accounts',
        params: { status: user.status },
      });
    }

    // Invalidate existing unused activation tokens
    await this.prisma.activationToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    const token = await this.generateUserActivationToken(userId);
    const frontendUrl = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');

    this.emailService
      .sendActivationEmail(
        user.email,
        `${user.firstName} ${user.lastName}`,
        token,
        frontendUrl,
      )
      .catch(() => undefined);

    await this.auditLog.log({
      userId: actorId,
      userEmail: user.email,
      action: 'ACTIVATION_EMAIL_RESENT',
      entity: 'User',
      entityId: userId,
      changes: { targetUserId: userId },
    });
  }

  // ---------------------------------------------------------------------------
  // Helper: generate activation token and persist it
  // ---------------------------------------------------------------------------
  async generateUserActivationToken(userId: string): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    await this.prisma.activationToken.create({
      data: {
        userId,
        token,
        expiresAt: addMinutes(new Date(), 60),
      },
    });
    return token;
  }

  // ---------------------------------------------------------------------------
  // Password strength validation
  // ---------------------------------------------------------------------------
  private validatePasswordStrength(password: string): void {
    if (password.length < 8) {
      throw new BadRequestException({ code: 'AUTH.PASSWORD_TOO_SHORT', message: 'Password must be at least 8 characters long', params: { min: 8 } });
    }
    // Unicode-aware checks so passwords written in Arabic, Slovak,
    // German, Cyrillic, CJK, etc. are accepted. `\p{Lo}` covers
    // caseless scripts (Arabic, Hebrew, CJK) and counts toward both
    // the uppercase and lowercase requirements.
    if (!/[\p{Lu}\p{Lo}]/u.test(password)) {
      throw new BadRequestException({ code: 'AUTH.PASSWORD_NEEDS_UPPERCASE', message: 'Password must contain at least one uppercase letter' });
    }
    if (!/[\p{Ll}\p{Lo}]/u.test(password)) {
      throw new BadRequestException({ code: 'AUTH.PASSWORD_NEEDS_LOWERCASE', message: 'Password must contain at least one lowercase letter' });
    }
    if (!/\p{N}/u.test(password)) {
      throw new BadRequestException({ code: 'AUTH.PASSWORD_NEEDS_DIGIT', message: 'Password must contain at least one digit' });
    }
    // Anything that isn't a letter or digit counts as a special
    // character — covers ASCII punctuation as well as Unicode symbols.
    if (!/[^\p{L}\p{N}]/u.test(password)) {
      throw new BadRequestException({
        code: 'AUTH.PASSWORD_NEEDS_SPECIAL',
        message: 'Password must contain at least one special character',
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Helper: read numeric system setting with default
  // ---------------------------------------------------------------------------
  private async getSystemSettingNumber(key: string, defaultValue: number): Promise<number> {
    try {
      const setting = await this.prisma.systemSetting.findUnique({ where: { key } });
      if (setting) {
        const parsed = parseInt(setting.value, 10);
        return isNaN(parsed) ? defaultValue : parsed;
      }
    } catch {
      // fall through to default
    }
    return defaultValue;
  }

  // ---------------------------------------------------------------------------
  // Phase 3.17 — switch the active tenant for an already-authenticated user.
  // Returns a fresh JWT bound to the target tenant + membership. Rejects
  // when the user has no active membership in the requested tenant.
  // @tenant-reviewed: phase317-multi-tenant-login
  // ---------------------------------------------------------------------------
  async switchTenant(userId: string, tenantId: string, ipAddress?: string, sessionId?: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, status: 'ACTIVE' },
      include: { role: true, agency: { select: { tenantId: true } } },
    });
    if (!user) throw new UnauthorizedException({ code: 'AUTH.USER_NOT_FOUND' });

    const membership = await (this.prisma as any).tenantMembership.findUnique({
      where: { userId_tenantId: { userId, tenantId } },
      select: { id: true, status: true },
    }).catch(() => null);
    if (!membership || membership.status !== 'ACTIVE') {
      throw new UnauthorizedException({ code: 'AUTH.TENANT_MEMBERSHIP_REQUIRED' });
    }
    // Phase 1.1-A (SEC-12): same server-side checks as refresh (tenant ACTIVE).
    if (await checkSessionScope(this.prisma, { userId, tenantId, membershipId: membership.id })) {
      throw new UnauthorizedException({ code: 'AUTH.TENANT_MEMBERSHIP_REQUIRED' });
    }

    // Phase 1.1-B (REV-022): a tenant switch starts a NEW session id. The
    // credential is replaced only if the caller's session is still the
    // current one (conditional on its session id), with the target scope
    // re-checked under row locks. Consequences:
    //   - the previous session's access and refresh tokens stop working
    //     (sid and digest no longer match);
    //   - of concurrent switches from one session exactly one succeeds; the
    //     others get 401 AUTH.SESSION_ENDED, so there is never more than one
    //     valid session context;
    //   - a concurrent logout or newer login wins.
    if (!sessionId) throw new UnauthorizedException({ code: 'AUTH.SESSION_ENDED' });
    const write = await this.commitSession({
      subject: { userId: user.id, email: user.email, role: user.role.name, tenantId, membershipId: membership.id },
      homeTenantId: (user as any).agency?.tenantId,
      where: { refreshToken: { startsWith: credentialPrefix(sessionId) } },
    });
    if (!write.ok) {
      throw new UnauthorizedException({ code: write.reason === 'conflict' ? 'AUTH.SESSION_ENDED' : 'AUTH.TENANT_MEMBERSHIP_REQUIRED' });
    }
    const tokens = write.tokens;

    await this.auditLog.log({
      userId, userEmail: user.email, action: 'TENANT_SWITCH', entity: 'User',
      entityId: user.id, changes: { tenantId }, ipAddress,
      // Attribute the switch event to the target tenant the user is
      // moving INTO, matching how LOGIN/LOGOUT stamp the resolved
      // session tenant. Otherwise the row falls back to the ALS frame
      // (the previous tenant), which surprised operators reading the
      // per-tenant filter on the Logs page.
      tenantId,
    }).catch(() => undefined);

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tenantId,
      membershipId: membership.id,
    };
  }
}
