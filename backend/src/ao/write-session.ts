import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { Tx } from './access';
import { AuthService } from '../auth/auth.service';
import { LoginV2Dto } from '../auth/dto/login-v2.dto';
import { SessionTokensService } from '../auth/session-tokens.service';
import { PlatformAdminAccessService } from '../saas/platform-admin/platform-admin-access.service';
import type { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import type { AuditLogService } from '../logs/audit-log.service';
import { namedWrite } from './client';

function allow(ok: unknown): asserts ok {
  if (!ok) throw new ForbiddenException('AO_LOGIN_SCOPE');
}

import { challengeCommands } from './session-challenge';
import type { LoginDto } from '../auth/dto/login.dto';
import { RefreshRejectedError } from '../auth/session-tokens.service';
export type SessionCommand =
  | { kind: 'legacy'; dto: LoginDto }
  | { kind: 'company'; dto: LoginV2Dto }
  | { kind: 'refresh'; refreshToken: string }
  | { kind: 'verify'; challengeId: string; code: string }
  | { kind: 'resend'; challengeId: string };

// An expired password, once verified, opens a session restricted to changing
// it (JwtStrategy, password-expiry.ts); the expiry itself is never moved here.
// Company login locks the membership of the uniquely resolved tenant. Only
// company-less login uses the home agency. Refresh and 2FA pin the membership
// from verified claims or the stored challenge. Never provision a membership.
export async function loginUnderLocks(tx: Tx, cmd: SessionCommand, modules: ModuleRef) {
  let expectedUser: string | null = null,
    expectedMembership: string | null = null,
    expectedTenant: string | null = null,
    email: string | null = null;
  const verifying = cmd.kind === 'verify' || cmd.kind === 'resend';
  const tokens = modules.get(SessionTokensService, { strict: false });
  if (cmd.kind === 'refresh') {
    try {
      const claims = await tokens.verifyRefreshToken(cmd.refreshToken);
      if (!claims.tenantId || !claims.membershipId) return null;
      expectedUser = claims.sub;
      expectedMembership = claims.membershipId;
      expectedTenant = claims.tenantId;
    } catch (e) {
      if (e instanceof RefreshRejectedError) return null;
      throw e;
    }
  } else if (verifying) {
    const challenge = await tx.twoFactorChallenge.findUnique({
      where: { challenge: cmd.challengeId },
      select: { userId: true, challenge: true },
    });
    if (!challenge) return null;
    const selection = AuthService.challengeSelection(challenge.challenge);
    if (!selection.ok) return null;
    expectedUser = challenge.userId;
    expectedMembership = selection.membershipId ?? null;
  } else {
    email = cmd.dto.email.trim().toLowerCase();
    if (cmd.kind === 'company' || process.env.TENANT_LOGIN_REQUIRED === 'true' || cmd.dto.company != null) {
      const company = cmd.dto.company?.trim().toLowerCase();
      if (!company) return null;
      const tenants = await tx.$queryRaw<
        any[]
      >`SELECT id FROM tenants WHERE slug=${company} OR "customDomain"=${company} FOR SHARE`;
      if (tenants.length !== 1) return null;
      expectedTenant = tenants[0].id;
    }
  }
  const rows = await tx.$queryRaw<
    any[]
  >`SELECT u.id,u.email,u."twoFactorEnabled" AS second,u."agencyId" AS agency,m.id AS membership,t.id AS tenant
 FROM users u JOIN agencies a ON a.id=u."agencyId"
 JOIN tenant_memberships m ON m."userId"=u.id
 AND ((${expectedMembership}::text IS NULL AND m."tenantId"=COALESCE(${expectedTenant}::text,a."tenantId"))
      OR (m.id=${expectedMembership} AND (${expectedTenant}::text IS NULL OR m."tenantId"=${expectedTenant})))
 JOIN tenants t ON t.id=m."tenantId" JOIN roles r ON r.id=u."roleId"
 WHERE (u.email=${email} OR u.id=${expectedUser}) AND u."deletedAt" IS NULL AND a."deletedAt" IS NULL
 AND u.status='ACTIVE' AND m.status='ACTIVE' AND t.status='ACTIVE'
 FOR SHARE OF a,m,t,r FOR UPDATE OF u`;
  if (rows.length !== 1) return null;
  const { id, membership, tenant, agency, second } = rows[0];
  if (
    (expectedTenant && tenant !== expectedTenant) ||
    (expectedMembership && membership !== expectedMembership) ||
    (cmd.kind === 'legacy' && cmd.dto.agencyId && cmd.dto.agencyId !== agency) ||
    (verifying && !second)
  )
    return null;
  email = rows[0].email;
  let deliver: (() => Promise<void>) | undefined;
  let issued = false,
    logged = false;
  const view = {
    twoFactorChallenge: challengeCommands(tx, id, membership, verifying ? cmd.challengeId : undefined),
    tenant: { findFirst: (args: any) => tx.tenant.findFirst(args) },
    tenantMembership: {
      findUnique: async (args: any) => {
        const key = args.where.userId_tenantId;
        allow(key ? key.userId === id && key.tenantId === tenant : args.where.id === membership);
        return tx.tenantMembership.findUnique(args);
      },
    },
    systemSetting: { findUnique: (args: any) => tx.systemSetting.findUnique(args) },
    user: {
      findFirst: async (args: any) => {
        allow(cmd.kind === 'refresh' ? args.where.id === id : args.where.email === email);
        const user = await tx.user.findFirst(args);
        allow(user?.id === id);
        return user;
      },
      findUnique: (args: any) => {
        allow(args.where.id === id);
        return tx.user.findUnique(args);
      },
      update: async ({ where, data }: any) => {
        const n = data.failedLoginAttempts;
        allow(
          !issued &&
            where.id === id &&
            Number.isSafeInteger(n) &&
            n >= 0 &&
            Object.keys(data).every((k) => ['failedLoginAttempts', 'lockedAt'].includes(k)),
        );
        allow(data.lockedAt == null || data.lockedAt instanceof Date);
        const count = await namedWrite(
          'users',
          () => tx.$executeRaw`UPDATE users SET "failedLoginAttempts"=${n},
       "lockedAt"=${data.lockedAt ?? null},"updatedAt"=clock_timestamp() WHERE id=${id} AND "deletedAt" IS NULL AND status='ACTIVE'`,
        );
        allow(count === 1);
        return { id };
      },
      updateMany: async ({ where, data }: any) => {
        if (cmd.kind === 'refresh') {
          allow(
            !issued &&
              where.id === id &&
              where.status === 'ACTIVE' &&
              where.deletedAt === null &&
              Object.keys(where).length === 4 &&
              typeof where.refreshToken === 'string' &&
              Object.keys(data).length === 1 &&
              typeof data.refreshToken === 'string',
          );
          const count = await namedWrite(
            'users',
            () => tx.$executeRaw`UPDATE users SET "refreshToken"=${data.refreshToken},"updatedAt"=clock_timestamp()
             WHERE id=${id} AND "refreshToken"=${where.refreshToken} AND "deletedAt" IS NULL AND status='ACTIVE'`,
          );
          issued = count === 1;
          return { count };
        }
        allow(second ? cmd.kind === 'verify' : cmd.kind === 'legacy' || cmd.kind === 'company');
        allow(
          !issued &&
            where.id === id &&
            where.status === 'ACTIVE' &&
            where.deletedAt === null &&
            typeof where.passwordHash === 'string' &&
            Object.keys(where).length === 4 &&
            Object.keys(data).length === 2 &&
            data.lastLoginAt instanceof Date &&
            typeof data.refreshToken === 'string',
        );
        const count = await namedWrite(
          'users',
          () => tx.$executeRaw`UPDATE users SET "lastLoginAt"=${data.lastLoginAt},
       "refreshToken"=${data.refreshToken},"updatedAt"=clock_timestamp()
       WHERE id=${id} AND "passwordHash"=${where.passwordHash} AND "deletedAt" IS NULL AND status='ACTIVE' AND "twoFactorEnabled"=${cmd.kind === 'verify'}`,
        );
        issued = count === 1;
        return { count };
      },
    },
    $aoMemberships: (k: { id: string }) => {
      allow(k.id === membership);
      return (tx as any).$aoMemberships(k);
    },
    $queryRaw: (sql: any) => tx.$queryRaw(sql),
    $transaction: (work: any) => work(view),
  };
  const audit = {
    log: async (event: any) => {
      allow(
        event.entityId === id &&
          [
            'LOGIN_FAILED',
            'LOGIN',
            'ACCOUNT_LOCKED',
            'REFRESH_REJECTED',
            'TWO_FACTOR_FAILED',
            'TWO_FACTOR_VERIFIED',
            'TWO_FACTOR_CHALLENGE_SENT',
          ].includes(event.action),
      );
      if (event.action === 'LOGIN') allow(issued && event.tenantId === tenant);
      const count = await namedWrite(
        'audit_logs',
        () => tx.$executeRaw`INSERT INTO audit_logs
   (id,"userId","tenantId",action,entity,"entityId",changes,"createdAt")
   VALUES(gen_random_uuid()::text,${id},${tenant},${event.action},'User',${id},${JSON.stringify(event.changes ?? {})}::jsonb,clock_timestamp())`,
      );
      allow(count === 1);
      if (event.action === 'LOGIN') logged = true;
    },
  };
  const mail = {
    sendAccountLockedEmail: async () => undefined,
    sendTwoFactorCode: async (...args: Parameters<EmailService['sendTwoFactorCode']>) => {
      allow(second && !deliver && args[0] === email);
      deliver = () => modules.get(EmailService, { strict: false }).sendTwoFactorCode(...args);
    },
  };
  const service = new AuthService(
    view as unknown as PrismaService,
    modules.get(JwtService, { strict: false }),
    modules.get(ConfigService, { strict: false }),
    audit as unknown as AuditLogService,
    mail as unknown as EmailService,
    modules.get(PlatformAdminAccessService, { strict: false }),
    modules.get(SessionTokensService, { strict: false }),
  );
  try {
    const result =
      cmd.kind === 'refresh'
        ? await service.refreshTokens(cmd.refreshToken)
        : cmd.kind === 'verify'
          ? await service.verifyTwoFactor(cmd.challengeId, cmd.code)
          : cmd.kind === 'resend'
            ? await service.resendTwoFactor(cmd.challengeId)
            : cmd.kind === 'company'
              ? await service.loginV2(cmd.dto)
              : expectedTenant
                ? await service.loginV2({ ...cmd.dto, company: cmd.dto.company! })
                : await service.login(cmd.dto);
    if ('challengeId' in result) allow(second && deliver && !issued && !('accessToken' in result));
    else
      allow(
        issued &&
          !deliver &&
          (logged || cmd.kind === 'refresh') &&
          'accessToken' in result,
      );
    return { result, deliver };
  } catch (e) {
    // A failed password must commit its counter and audit, never a session.
    if (!issued && e instanceof UnauthorizedException) return null;
    throw e;
  }
}
