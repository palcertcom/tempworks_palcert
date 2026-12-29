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
import type { EmailService } from '../email/email.service';
import type { AuditLogService } from '../logs/audit-log.service';
import { namedWrite } from './client';

function allow(ok: unknown): asserts ok {
  if (!ok) throw new ForbiddenException('AO_LOGIN_SCOPE');
}

// The real AuthService owns password verification, lockout, scope revalidation
// and conditional session issuance. The adapter cannot backfill memberships,
// deliver mail, or create a session for a user requiring a second factor.
export async function loginUnderLocks(tx: Tx, dto: LoginV2Dto, modules: ModuleRef) {
  const company = dto.company.trim().toLowerCase(),
    email = dto.email.trim().toLowerCase();
  const tenants = await tx.$queryRaw<any[]>`SELECT id FROM tenants
 WHERE slug=${company} OR "customDomain"=${company} FOR SHARE`;
  if (tenants.length !== 1) return null;
  const tenant = tenants[0].id;
  const rows = await tx.$queryRaw<any[]>`SELECT u.id, m.id AS membership
 FROM users u JOIN agencies a ON a.id=u."agencyId"
 JOIN tenant_memberships m ON m."userId"=u.id AND m."tenantId"=a."tenantId"
 JOIN tenants t ON t.id=m."tenantId" JOIN roles r ON r.id=u."roleId"
 WHERE u.email=${email} AND u."deletedAt" IS NULL AND a."deletedAt" IS NULL AND t.id=${tenant}
 AND u.status='ACTIVE' AND m.status='ACTIVE' AND t.status='ACTIVE'
 AND u."twoFactorEnabled" IS FALSE AND (u."passwordExpiresAt" IS NULL OR u."passwordExpiresAt">clock_timestamp())
 FOR SHARE OF a,m,t,r FOR UPDATE OF u`;
  if (rows.length !== 1) return null;
  const { id, membership } = rows[0];
  let issued = false,
    logged = false;
  const view = {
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
        allow(args.where.email === email);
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
       WHERE id=${id} AND "passwordHash"=${where.passwordHash} AND "deletedAt" IS NULL AND status='ACTIVE' AND "twoFactorEnabled" IS FALSE`,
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
      allow(event.entityId === id && ['LOGIN_FAILED', 'LOGIN', 'ACCOUNT_LOCKED'].includes(event.action));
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
  const noDelivery = { sendAccountLockedEmail: async () => undefined };
  const service = new AuthService(
    view as unknown as PrismaService,
    modules.get(JwtService, { strict: false }),
    modules.get(ConfigService, { strict: false }),
    audit as unknown as AuditLogService,
    noDelivery as unknown as EmailService,
    modules.get(PlatformAdminAccessService, { strict: false }),
    modules.get(SessionTokensService, { strict: false }),
  );
  try {
    const result = await service.loginV2(dto);
    allow(issued && logged && 'accessToken' in result && !result.passwordExpired);
    return result;
  } catch (e) {
    // A failed password must commit its counter and audit, never a session.
    if (!issued && e instanceof UnauthorizedException) return null;
    throw e;
  }
}
