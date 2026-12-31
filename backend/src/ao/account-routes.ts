import { recordAccountAction, superOperator, verifyAccountOperator, type SecurityActor } from './account-security';
import { R2Writes } from './write-routes';
import {
  Body,
  Controller,
  Post,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  HttpCode,
  NotFoundException,
  Param,
  UploadedFile,
  UseInterceptors,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OwnAccount } from '../auth/decorators/own-account.decorator';
import { TenantIndependent } from '../auth/decorators/tenant-independent.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction } from '../auth/tenant-authority';
import { SwitchTenantDto } from '../auth/dto/session.dto';
import { ChangePasswordDto } from '../auth/dto/change-password.dto';
import { EmailService } from '../email/email.service';
import { AuthService } from '../auth/auth.service';
import { SessionTokensService, credentialPrefix } from '../auth/session-tokens.service';
import { Actor, AoAccess, Tx } from './access';
import { audit, requireOne, hr, admins, exact, yes, Fields } from './options';
import { namedWrite } from './client';
import { privatePhoto, storePhoto } from './staff-routes';

async function update(task: () => Promise<number>) {
  if ((await namedWrite('users', task)) !== 1) throw new ConflictException();
}
export async function userTarget(tx: Tx, u: Actor, id: string) {
  const target = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT x.id,x."agencyId",x."approvalStatus",r.name AS role FROM users x JOIN agencies a ON x."agencyId"=a.id JOIN roles r ON x."roleId"=r.id WHERE x.id=${id} AND x."deletedAt" IS NULL AND a."deletedAt" IS NULL AND a."tenantId"=${u.tenantId} AND r."deletedAt" IS NULL FOR UPDATE OF x FOR SHARE OF a,r`,
  );
  if (!u.agencyIsSystem && target.agencyId !== u.agencyId) throw new NotFoundException();
  if (id !== u.id) {
    if (target.role === 'System Admin' && u.role !== 'System Admin') throw new ForbiddenException();
    if ((await tx.$queryRaw<any[]>`SELECT id FROM platform_admins WHERE "userId"=${id} FOR SHARE`).length)
      throw new ForbiddenException();
    if (
      (
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM tenant_memberships WHERE "userId"=${id} AND status='ACTIVE' AND "tenantId"<>${u.tenantId} FOR SHARE`
      ).length
    )
      throw new ForbiddenException();
  }
  return target;
}
@Controller()
export class AccountRoutes {
  constructor(
    private readonly writes: R2Writes,
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private factor(u: Actor, enabled: boolean) {
    return this.access.run(u, true, null, async (tx) => {
      await update(
        () =>
          tx.$executeRaw`UPDATE users SET "twoFactorEnabled"=${enabled},"updatedAt"=now() WHERE id=${u.id} AND status='ACTIVE' AND "deletedAt" IS NULL`,
      );
      await namedWrite(
        'two_factor_challenges',
        () =>
          tx.$executeRaw`UPDATE two_factor_challenges SET "consumedAt"=now() WHERE "userId"=${u.id} AND "consumedAt" IS NULL`,
      );
      await audit(tx, u, enabled ? 'TWO_FACTOR_ENABLED' : 'TWO_FACTOR_DISABLED', u.id);
      return { twoFactorEnabled: enabled };
    });
  }
  @Post('auth/2fa/enable')
  @HttpCode(200)
  @TenantIndependent()
  enable(@CurrentUser() u: Actor) {
    return this.factor(u, true);
  }
  @Post('auth/2fa/disable')
  @HttpCode(200)
  @TenantIndependent()
  disable(@CurrentUser() u: Actor) {
    return this.factor(u, false);
  }
  @Post('auth/switch-tenant')
  @HttpCode(200)
  @TenantIndependent()
  switch(@CurrentUser() u: Actor, @Body() d: SwitchTenantDto) {
    return this.writes.switchTenant(u, d, this.modules.get(SessionTokensService, { strict: false }));
  }
  @Post('auth/change-password')
  @HttpCode(200)
  @TenantIndependent()
  async password(@CurrentUser() u: Actor, @Body() d: ChangePasswordDto) {
    if (Buffer.byteLength(d.newPassword) > 72) throw new BadRequestException('Password too long');
    let deliver: (() => Promise<unknown>) | undefined;
    const result = await this.access.run(u, true, null, async (tx) => {
      const row = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT id,"firstName","lastName",email,"passwordHash" FROM users WHERE id=${u.id} FOR UPDATE`,
      );
      const user = { ...row, role: { name: u.role }, agency: { tenantId: u.tenantId } };
      const client = {
        $transaction: (work: any) => work(client),
        $queryRaw: tx.$queryRaw.bind(tx),
        $aoMemberships: async ({ id }: any) => (tx as any).$aoMemberships({ id }),
        user: {
          findFirst: async () => user,
          updateMany: async ({ where, data }: any) => {
            if (
              where.id !== u.id ||
              where.passwordHash !== row.passwordHash ||
              !data.refreshToken ||
              !data.passwordHash
            )
              throw new ForbiddenException();
            await update(
              () =>
                tx.$executeRaw`UPDATE users SET "passwordHash"=${data.passwordHash},"refreshToken"=${data.refreshToken},"passwordChangedAt"=${data.passwordChangedAt},"passwordExpiresAt"=${data.passwordExpiresAt},"updatedAt"=now() WHERE id=${u.id} AND "passwordHash"=${row.passwordHash} AND starts_with("refreshToken",${credentialPrefix(u.sessionId)}) AND status='ACTIVE' AND "deletedAt" IS NULL`,
            );
            return { count: 1 };
          },
        },
        twoFactorChallenge: {
          updateMany: async () =>
            namedWrite(
              'two_factor_challenges',
              () =>
                tx.$executeRaw`UPDATE two_factor_challenges SET "consumedAt"=now() WHERE "userId"=${u.id} AND "consumedAt" IS NULL`,
            ),
        },
      };
      const service = new AuthService(
        client as any,
        undefined,
        undefined,
        { log: async (e: any) => audit(tx, u, e.action, u.id) } as any,
        {
          sendPasswordChangedConfirmation: async (
            ...args: Parameters<EmailService['sendPasswordChangedConfirmation']>
          ) => {
            deliver = () =>
              this.modules.get(EmailService, { strict: false }).sendPasswordChangedConfirmation(...args);
          },
        } as any,
        undefined,
        this.modules.get(SessionTokensService, { strict: false }),
      );
      try {
        return await service.changePassword(u.id, d.currentPassword, d.newPassword, undefined, {
          tenantId: u.tenantId,
          membershipId: u.membershipId,
        });
      } catch (err) {
        if (
          err instanceof BadRequestException &&
          (err.getResponse() as any)?.code === 'AUTH.CURRENT_PASSWORD_INCORRECT'
        )
          return err;
        throw err;
      }
    });
    if (result instanceof BadRequestException) throw result;
    if (deliver) await deliver().catch(() => undefined);
    return result;
  }
  private photo(u: Actor, id: string, file: Express.Multer.File, own = false) {
    return this.access.run(
      u,
      true,
      own ? null : 'users:create',
      async (tx) => {
        if (!own) await userTarget(tx, u, id);
        if (!/^[\w-]+$/.test(id)) throw new BadRequestException();
        const photoUrl = await storePhoto(this.modules, file, 'users/' + id + '/photos');
        await update(
          () =>
            tx.$executeRaw`UPDATE users SET "photoUrl"=${photoUrl},"updatedAt"=now() WHERE id=${id} AND "deletedAt" IS NULL`,
        );
        await audit(tx, u, 'USER_PHOTO', id);
        return { id, photoUrl };
      },
      own ? undefined : hr,
    );
  }
  @Post('users/me/photo')
  @OwnAccount()
  @UseInterceptors(privatePhoto)
  own(@CurrentUser() u: Actor, @UploadedFile() file: Express.Multer.File) {
    return this.photo(u, u.id, file, true);
  }
  @Post('users/:id/photo')
  @Roles(...hr)
  @RequirePermission('users:create')
  @UseInterceptors(privatePhoto)
  other(@CurrentUser() u: Actor, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.photo(u, id, file);
  }
  @Post('users/:id/unlock')
  @Roles(...hr)
  @RequirePermission('users:create')
  unlock(@CurrentUser() u: SecurityActor, @Param('id') id: string) {
    const elevated = superOperator(u);
    return this.access.run(
      elevated ?? u,
      true,
      'users:create',
      async (tx) => {
        if (u.id === id) throw new ForbiddenException();
        if (elevated) {
          await verifyAccountOperator(tx, elevated, id);
          const target = requireOne(await tx.$queryRaw<{ tenantId: string; lockedAt: Date | null; failedLoginAttempts: number }[]>`
            SELECT a."tenantId", x."lockedAt", x."failedLoginAttempts" FROM users x
            JOIN agencies a ON a.id=x."agencyId" AND a."deletedAt" IS NULL
            JOIN tenants t ON t.id=a."tenantId"
            WHERE x.id=${id} AND x."deletedAt" IS NULL FOR UPDATE OF x FOR SHARE OF a,t`);
          if (target.lockedAt) {
            await update(() => tx.$executeRaw`UPDATE users SET "failedLoginAttempts"=0,"lockedAt"=NULL,"updatedAt"=now()
              WHERE id=${id} AND "deletedAt" IS NULL AND "lockedAt" IS NOT NULL`);
            await recordAccountAction(tx, elevated, id, target.tenantId, 'USER_UNLOCKED');
            await audit(tx, elevated, 'USER_UNLOCKED', id);
          }
          return { id, failedLoginAttempts: target.lockedAt ? 0 : target.failedLoginAttempts, lockedAt: null };
        }
        await userTarget(tx, u, id);
        await update(
          () =>
            tx.$executeRaw`UPDATE users SET "failedLoginAttempts"=0,"lockedAt"=NULL,"updatedAt"=now() WHERE id=${id} AND "deletedAt" IS NULL`,
        );
        await audit(tx, u, 'USER_UNLOCKED', id);
        return { id, failedLoginAttempts: 0, lockedAt: null };
      },
      hr,
    );
  }
  @Post('users/:id/approve')
  @PlatformAction('OPERATOR')
  @Roles(...hr)
  @RequirePermission('users:create')
  approve(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      'users:create',
      async (tx) => {
        const t = await userTarget(tx, u, id);
        if (id === u.id || !['Agency Manager', 'Agency User'].includes(t.role))
          throw new ForbiddenException();
        if (t.approvalStatus !== 'PENDING_APPROVAL') throw new ConflictException();
        await update(
          () =>
            tx.$executeRaw`UPDATE users SET "approvalStatus"='APPROVED',"approvedById"=${u.id},"approvedAt"=now(),"updatedAt"=now() WHERE id=${id} AND "deletedAt" IS NULL AND "approvalStatus"='PENDING_APPROVAL'`,
        );
        await audit(tx, u, 'APPROVE_AGENCY_USER', id);
        return { id, approvalStatus: 'APPROVED' };
      },
      hr,
    );
  }
  @Post('users/:id/manager-override')
  @Roles(...admins)
  @RequirePermission('users:create')
  flags(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'allowManagerView allowManagerEdit allowManagerDelete');
    if (!Object.keys(d).length) throw new BadRequestException();
    for (const v of Object.values(d)) yes(v);
    return this.access.run(
      u,
      true,
      'users:create',
      async (tx) => {
        const t = await userTarget(tx, u, id);
        if (id === u.id || t.role !== 'Agency User') throw new ForbiddenException();
        await update(
          () =>
            tx.$executeRaw`UPDATE users SET "allowManagerView"=coalesce(${d.allowManagerView ?? null}::boolean,"allowManagerView"),"allowManagerEdit"=coalesce(${d.allowManagerEdit ?? null}::boolean,"allowManagerEdit"),"allowManagerDelete"=coalesce(${d.allowManagerDelete ?? null}::boolean,"allowManagerDelete"),"updatedAt"=now() WHERE id=${id} AND "deletedAt" IS NULL`,
        );
        await audit(tx, u, 'SET_MANAGER_OVERRIDE', id);
        return requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id,"allowManagerView","allowManagerEdit","allowManagerDelete" FROM users WHERE id=${id}`,
        );
      },
      admins,
    );
  }
}
