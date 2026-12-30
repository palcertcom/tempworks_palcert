import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  ForbiddenException,
  Param,
  Put,
  Post,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PlatformOnly, PlatformAction } from '../auth/tenant-authority';
import { NotificationsService, parseRoleDefaultsPayload } from '../notifications/notifications.service';
import { NotificationsAdminController } from '../notifications/notifications-admin.controller';
import { DocumentDigestCron } from '../notifications/document-digest.cron';
import { VersionWatcherService } from '../notifications/version-watcher.service';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { mergeWithDefaults, NOTIF_EVENT_META } from '../notifications/notification-events';
import { Actor, AoAccess, Tx } from './access';
import { admins, exact, Fields, requireOne, str, numberIn, audit } from './options';
import { namedWrite } from './client';
import { settingCommand } from './fence';

const events = [
  'SYSTEM_MAINTENANCE',
  'SYSTEM_AUDIT_ALERT',
  'SYSTEM_BULK_JOB_RESULT',
  'SYSTEM_VERSION_UPDATED',
];
// Preserve the canonical audience, preference, delivery and dedup policy.
// Translate the service's fixed SQL statements to bound commands only.
function fanout(tx: Tx, scope: string | null, event: string, flags: FeatureFlagsService) {
  const db = new Proxy(tx as any, {
    get(client, key: string) {
      if (key === 'notification')
        return {
          findFirst: (args: any) => tx.notification.findFirst(args),
          create: async ({ data: d }: any) => {
            if ((d.tenantId ?? null) !== scope || !events.includes(event) || !d.userId)
              throw new ForbiddenException();
            const n = await namedWrite(
              'announce',
              () =>
                tx.$executeRaw`INSERT INTO notifications(id,"tenantId","userId",title,message,"titleKey","messageKey",params,type,"eventType","relatedEntity","relatedEntityId",priority) VALUES(${randomUUID()},${scope},${d.userId},${d.title},${d.message},${d.titleKey ?? null},${d.messageKey ?? null},${JSON.stringify(d.params ?? null)}::jsonb,${d.type}::"NotificationType",${event},${d.relatedEntity ?? null},${d.relatedEntityId ?? null},${d.priority ?? 3})`,
            );
            if (n !== 1) throw new ConflictException();
          },
        };
      if (key === '$queryRawUnsafe')
        return async (sql: string, id: string) => {
          if (sql.includes('FROM "notification_preferences"'))
            return tx.$queryRaw`SELECT preferences FROM notification_preferences WHERE "userId"=${id} FOR SHARE`;
          if (sql.includes('r."notificationDefaults" AS defaults'))
            return tx.$queryRaw`SELECT r."notificationDefaults" AS defaults FROM users x JOIN roles r ON x."roleId"=r.id WHERE x.id=${id} FOR SHARE OF x,r`;
          throw new ForbiddenException();
        };
      if (key === '$executeRawUnsafe')
        return async (sql: string, ...v: any[]) => {
          if (
            !sql.startsWith('INSERT INTO "notification_email_outbox"') ||
            v.length !== 15 ||
            v[0] !== scope ||
            !events.includes(v[4])
          )
            throw new ForbiddenException();
          requireOne(
            await tx.$queryRaw<
              any[]
            >`SELECT id FROM users WHERE id=${v[1]} AND email=${v[2]} AND status='ACTIVE' AND "deletedAt" IS NULL FOR SHARE`,
          );
          if (v[12])
            return tx.$executeRaw`INSERT INTO notification_email_deferrals("tenantId","userId",email,name,"eventType",title,message,locale,"relatedEntity","relatedEntityId",params,"eventClass","notBefore",reason,"documentId","createdAt") VALUES(${v[0]},${v[1]},${v[2]},${v[3]},${v[4]},${v[5]},${v[6]},${v[7]},${v[8]},${v[9]},${v[10]}::jsonb,${v[11]},${v[12]},${v[13]},${v[14]},now())`;
          return tx.$executeRaw`INSERT INTO notification_email_outbox("tenantId","userId",email,name,"eventType",title,message,locale,"relatedEntity","relatedEntityId",params,status,"eventClass","documentId") VALUES(${v[0]},${v[1]},${v[2]},${v[3]},${v[4]},${v[5]},${v[6]},${v[7]},${v[8]},${v[9]},${v[10]}::jsonb,'PENDING',${v[11]},${v[14]})`;
        };
      const v = client[key];
      return typeof v === 'function' ? v.bind(client) : v;
    },
  });
  const notifications = new NotificationsService(db, { client: () => db } as any, flags);
  return new NotificationsAdminController(
    notifications,
    db,
    new VersionWatcherService(db, notifications),
    undefined,
  );
}
@Controller('notifications/admin')
@Roles(...admins)
@PlatformOnly('OPERATOR')
export class BroadcastRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private run<T>(u: Actor, work: (tx: Tx) => Promise<T>, superOnly = false) {
    return this.access.run(
      u,
      true,
      null,
      async (tx) => {
        const [p] = await tx.$queryRaw<
          any[]
        >`SELECT level::text AS level FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`;
        if (!p || (p.level !== 'SUPER' && (superOnly || p.level !== 'OPERATOR')))
          throw new ForbiddenException();
        return work(tx);
      },
      admins,
    );
  }
  @Put('role-defaults/:roleId')
  defaults(@CurrentUser() u: Actor, @Param('roleId') roleId: string, @Body() d: Fields) {
    const saved = mergeWithDefaults(parseRoleDefaultsPayload(d));
    return this.run(u, async (tx) => {
      requireOne(
        await tx.$queryRaw<any[]>`SELECT id FROM roles WHERE id=${roleId} AND "deletedAt" IS NULL FOR UPDATE`,
      );
      await namedWrite(
        'role-defaults',
        () =>
          tx.$executeRaw`UPDATE roles SET "notificationDefaults"=${JSON.stringify(saved)}::jsonb,"updatedAt"=now() WHERE id=${roleId} AND "deletedAt" IS NULL`,
      );
      await audit(tx, u, 'ROLE_NOTIFICATION_DEFAULTS', roleId);
      return { roleId, saved, effective: saved, meta: NOTIF_EVENT_META };
    });
  }
  @Put('document-digest/schedule')
  schedule(@CurrentUser() u: Actor, @Body() d: Fields) {
    exact(d, 'hour minute timezone');
    const result = {
      hour: numberIn(d.hour, 0, 23),
      minute: numberIn(d.minute, 0, 59),
      timezone: str(d.timezone ?? (process.env.DOCUMENT_DIGEST_TZ || 'Europe/Bratislava')),
    };
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: result.timezone });
    } catch {
      throw new BadRequestException();
    }
    return this.run(u, async (tx) => {
      const key = 'system.documentDigestSchedule',
        data = { value: JSON.stringify(result), updatedById: u.id };
      await settingCommand(tx, 'systemSetting', 'upsert', {
        where: { key },
        create: {
          key,
          ...data,
          isPublic: false,
          category: 'notifications',
          description: 'Daily document digest schedule',
        },
        update: data,
      });
      await audit(tx, u, 'DIGEST_SCHEDULE', key);
      return result;
    });
  }
  private announce(u: Actor, d: Fields, index: number) {
    const scope = d?.tenantId == null ? null : str(d.tenantId, 64);
    return this.run(u, async (tx) => {
      if (scope)
        requireOne(
          await tx.$queryRaw<any[]>`SELECT id FROM tenants WHERE id=${scope} AND status='ACTIVE' FOR SHARE`,
        );
      const controller = fanout(
          tx,
          scope,
          events[index],
          this.modules.get(FeatureFlagsService, { strict: false }),
        ),
        req = { user: u };
      await audit(tx, u, events[index], scope ?? '*');
      switch (index) {
        case 0:
          return controller.announceMaintenance(req, d as any);
        case 1:
          return controller.announceAuditAlert(req, d as any);
        case 2:
          return controller.announceBulkJobResult(req, d as any);
        default:
          await controller.announceVersionUpdate(d as any);
          return { message: 'Version update processed' };
      }
    });
  }
  @Post('maintenance')
  maintenance(@CurrentUser() u: Actor, @Body() d: Fields) {
    return this.announce(u, d, 0);
  }
  @Post('audit-alert')
  alert(@CurrentUser() u: Actor, @Body() d: Fields) {
    return this.announce(u, d, 1);
  }
  @Post('bulk-job-result')
  bulk(@CurrentUser() u: Actor, @Body() d: Fields) {
    return this.announce(u, d, 2);
  }
  @Post('version-updated')
  version(@CurrentUser() u: Actor, @Body() d: Fields) {
    return this.announce(u, d, 3);
  }
  @Post('document-digest/send-me')
  async mine(@CurrentUser() u: Actor) {
    await this.run(u, (tx) => audit(tx, u, 'REQUEST_DIGEST', u.id));
    return {
      scope: 'me',
      ...(await this.modules.get(DocumentDigestCron, { strict: false }).runOnce({ onlyUserId: u.id })),
    };
  }
  @Post('document-digest/send-all')
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  async all(@CurrentUser() u: Actor) {
    const key = DocumentDigestCron.SEND_ALL_LOCK_KEY,
      holder = randomUUID();
    await this.run(
      u,
      async (tx) => {
        const value = JSON.stringify({
          holder,
          until: new Date(Date.now() + DocumentDigestCron.SEND_ALL_LOCK_MS).toISOString(),
        });
        const n = await namedWrite(
          'lock-digest',
          () =>
            tx.$executeRaw`INSERT INTO system_settings(id,key,value,category,"isPublic","updatedAt") VALUES(${randomUUID()},${key},${value},'notifications',false,now()) ON CONFLICT(key) DO UPDATE SET value=excluded.value,"updatedAt"=now() WHERE (system_settings.value::jsonb->>'until')::timestamptz<=now()`,
        );
        if (n !== 1) throw new ConflictException('Send All already running');
        await audit(tx, u, 'REQUEST_DIGEST_ALL', holder);
      },
      true,
    );
    let result: any;
    try {
      result = await this.modules.get(DocumentDigestCron, { strict: false }).runOnce();
      return { scope: 'all', ...result };
    } finally {
      await this.run(
        u,
        async (tx) => {
          await namedWrite(
            'release-digest',
            () =>
              tx.$executeRaw`DELETE FROM system_settings WHERE key=${key} AND value::jsonb->>'holder'=${holder}`,
          );
          await namedWrite(
            'audit-platform',
            () =>
              tx.$executeRaw`INSERT INTO platform_audit_logs("actorId",action,reason,target) VALUES(${u.id},'NOTIFICATIONS_DIGEST_SEND_ALL','Manual digest',${JSON.stringify(result ?? { failed: true })}::jsonb)`,
          );
        },
        true,
      );
    }
  }
}
