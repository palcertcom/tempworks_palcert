import { ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { hasPlatformLevel, type PlatformLevel } from '../auth/tenant-authority';
import { freshPlatformFactor } from '../saas/platform-admin/platform-admin.guard';
import type { Actor, Tx } from './access';
import { namedWrite } from './client';

export type SecurityActor = Actor & { platformLevel?: PlatformLevel | null; paMfaAt?: number };

// Only these two operations can opt in. The ordinary userTarget policy stays
// in force for edits, permissions, photos, approvals and activation.
export function superOperator(u: SecurityActor) {
  // Pass the elevated requirement into actor() so a downgrade between the
  // JWT check and the transaction cannot satisfy the default POST level.
  return hasPlatformLevel(u, 'SUPER') ? { ...u, requiredPlatformLevel: 'SUPER' as const } : null;
}

export async function verifyAccountOperator(tx: Tx, u: SecurityActor, target: string) {
  if (u.id === target || !hasPlatformLevel(u, 'SUPER')) throw new ForbiddenException();
  const [account] = await tx.$queryRaw<{ enabled: boolean }[]>`
    SELECT "twoFactorEnabled" AS enabled FROM users WHERE id=${u.id} FOR SHARE`;
  if (!account?.enabled || !freshPlatformFactor(u.paMfaAt)) {
    throw new ForbiddenException({
      code: 'AUTH.ACCOUNT_ACTION_MFA',
      message: 'Enable two-factor authentication in your profile and sign in again with a verification code.',
    });
  }
}

// Record the request in the target tenant's System Logs and platform trail.
// No credentials, addresses, codes or links may be stored in either record.
export async function recordAccountAction(
  tx: Tx, u: Actor, id: string, tenantId: string,
  action: 'USER_UNLOCKED' | 'PASSWORD_RESET_TRIGGERED_BY_ADMIN',
) {
  const log = await namedWrite('audit_logs', () => tx.$executeRaw`
    INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes,"createdAt")
    VALUES(${randomUUID()},${u.id},${tenantId},${action},'User',${id},${JSON.stringify({ platform: true })}::jsonb,now())`);
  const platform = await namedWrite('audit-platform', () => tx.$executeRaw`
    INSERT INTO platform_audit_logs("actorId","tenantId",action,reason,target)
    VALUES(${u.id},${tenantId},${action},'verified-account-action',
      ${JSON.stringify({ targetUserId: id, actorTenantId: u.tenantId })}::jsonb)`);
  if (log !== 1 || platform !== 1) throw new ConflictException();
}
