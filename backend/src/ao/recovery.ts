import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth/auth.service';
import { SessionTokensService } from '../auth/session-tokens.service';
import { EmailService } from '../email/email.service';
import { Actor, actor, Tx } from './access';
import { recordAccountAction, superOperator, verifyAccountOperator } from './account-security';
import { userTarget } from './account-routes';
import { recoveryCommands } from './fence';
import { hr, audit } from './options';
export type Recovery =
  | { kind: 'activate' | 'reset'; token: string; password: string }
  | { kind: 'forgot'; email: string }
  | { kind: 'admin' | 'resend' | 'link'; u: Actor; target: string };
export async function recover(tx: Tx, modules: ModuleRef, cmd: Recovery) {
  const activation = cmd.kind === 'activate' || cmd.kind === 'resend' || cmd.kind === 'link';
  let id: string, tokenId: string | undefined;
  const neutral = { message: 'If an active account exists, a password reset email has been requested' };
  const elevated = cmd.kind === 'admin' ? superOperator(cmd.u) : null;
  if ('u' in cmd) {
    if (elevated) {
      await actor(tx, elevated, 'users:update', hr);
      await verifyAccountOperator(tx, elevated, cmd.target);
    } else {
      await actor(tx, cmd.u, cmd.kind === 'link' ? 'users:read' : undefined, hr);
      await userTarget(tx, cmd.u, cmd.target);
    }
    id = cmd.target;
  } else if ('email' in cmd) {
    const found = await tx.user.findFirst({
      where: { email: cmd.email.trim().toLowerCase(), status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    if (!found) return { result: neutral };
    id = found.id;
  } else {
    if (Buffer.byteLength(cmd.password) > 72 || !cmd.token) throw new BadRequestException();
    const found = await (activation ? tx.activationToken : (tx.passwordResetToken as any)).findFirst({
      where: { token: cmd.token, usedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, userId: true },
    });
    if (!found) throw new BadRequestException('Invalid or expired token');
    id = found.userId;
    tokenId = found.id;
  }
  // Self-service password recovery (forgot, reset by token) needs one ACTIVE
  // membership in an ACTIVE tenant, home or not: the password belongs to the
  // account, and each tenant still decides at its own login. It changes the
  // password only: never a user, membership or tenant status. Activation and
  // admin-initiated requests keep the home tenant. The record is stamped with
  // the home tenant when its membership is active, else the first active one.
  const anyMembership = cmd.kind === 'forgot' || cmd.kind === 'reset';
  const [target] = await tx.$queryRaw<
    any[]
  >`SELECT x.status::text,x.email,x."twoFactorEnabled",x."approvalStatus"::text,m."tenantId" FROM users x JOIN agencies a ON x."agencyId"=a.id JOIN tenant_memberships m ON m."userId"=x.id AND (${anyMembership} OR m."tenantId"=a."tenantId") JOIN tenants t ON m."tenantId"=t.id JOIN roles r ON r.id=x."roleId" WHERE x.id=${id} AND x."deletedAt" IS NULL AND a."deletedAt" IS NULL AND m.status='ACTIVE' AND t.status='ACTIVE' AND r."deletedAt" IS NULL ORDER BY m."tenantId"=a."tenantId" DESC,m."tenantId" LIMIT 1 FOR UPDATE OF x FOR SHARE OF a,m,t,r`;
  if (
    cmd.kind === 'forgot' &&
    (!target || target.email !== cmd.email.trim().toLowerCase() || target.status !== 'ACTIVE')
  )
    return { result: neutral };
  if (!target || ('u' in cmd && !elevated && target.tenantId !== cmd.u.tenantId)) throw new NotFoundException();
  if (
    activation
      ? !['PENDING', 'INACTIVE'].includes(target.status) ||
        target.approvalStatus !== 'APPROVED' ||
        target.twoFactorEnabled
      : target.status !== 'ACTIVE'
  )
    throw new BadRequestException('Invalid account status');
  const db = recoveryCommands(tx, id, cmd.kind, tokenId);
  const mails: Array<{ link: boolean; send: () => Promise<unknown> }> = [];
  const enqueue =
    (method: string) =>
    async (...args: any[]) => {
      if (args[0] !== target.email) throw new ForbiddenException();
      mails.push({
        link: method === 'sendPasswordResetEmail' || method === 'sendActivationEmail',
        send: () => modules.get(EmailService, { strict: false })[method](...args),
      });
    };
  const mail = {
    sendPasswordResetEmail: enqueue('sendPasswordResetEmail'),
    sendActivationEmail: enqueue('sendActivationEmail'),
    sendPasswordChangedConfirmation: enqueue('sendPasswordChangedConfirmation'),
    sendWelcomeEmail: enqueue('sendWelcomeEmail'),
  };
  const logger = {
    log: (event: any) =>
      audit(tx, { id: 'u' in cmd ? cmd.u.id : id, tenantId: target.tenantId } as Actor, event.action, id),
  };
  const svc = new AuthService(
    db,
    undefined,
    modules.get(ConfigService, { strict: false }),
    logger as any,
    mail as any,
    undefined,
    modules.get(SessionTokensService, { strict: false }),
  );
  let result: any;
  switch (cmd.kind) {
    case 'activate':
      result = await svc.activateAccount(cmd.token, cmd.password);
      break;
    case 'reset':
      await svc.resetPassword(cmd.token, cmd.password);
      result = { message: 'Password reset successfully' };
      break;
    case 'forgot':
      await svc.forgotPassword(cmd.email);
      result = neutral;
      break;
    case 'admin':
      await svc.adminResetPassword(id, cmd.u.id);
      if (mails.length !== 1) throw new ForbiddenException();
      if (elevated) await recordAccountAction(tx, elevated, id, target.tenantId, 'PASSWORD_RESET_TRIGGERED_BY_ADMIN');
      result = { message: 'Password reset email requested' };
      break;
    case 'resend':
      await svc.resendActivation(id, cmd.u.id);
      result = { message: 'Activation email requested' };
      break;
    case 'link': {
      // As UsersService.getActivationLink: retire unused tokens, issue one,
      // hand the link to the operator. Nothing is sent.
      await db.activationToken.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
      const token = await svc.generateUserActivationToken(id);
      await audit(tx, { id: cmd.u.id, tenantId: target.tenantId } as Actor, 'ACTIVATION_LINK_ISSUED', id);
      result = { url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/activate?token=${token}` };
      break;
    }
  }
  // A reset or activation link counts as sent only when the provider
  // accepted it (true). The outcome is recorded by the caller after commit,
  // without address or token: the record names the account id only.
  const link = mails.some((m) => m.link) ? (activation ? 'ACTIVATION' : 'PASSWORD_RESET') : null;
  return {
    result,
    record: link && { operation: link, actor: 'u' in cmd ? cmd.u.id : id, tenantId: target.tenantId, subject: id },
    deliver: async () => {
      let accepted = true;
      for (const m of mails) {
        // The email service resolves when the provider accepted the message
        // and rejects otherwise (EMAIL_DELIVERY_UNAVAILABLE).
        const sent = await m.send().then(
          () => true,
          () => false,
        );
        if (m.link && !sent) accepted = false;
      }
      return accepted;
    },
  };
}
