import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import { guardStringArray } from '../common/validation/body-guards';
import { mergeWithDefaults, NOTIF_EVENT_META } from '../notifications/notification-events';
import { parseNotificationPreferencesPayload } from '../notifications/notifications.service';
import { Actor, AoAccess, Tx } from './access';
import { namedWrite } from './client';
import { notificationWindow } from './notification-window';
import { audit, exact, Fields, str } from './options';
import { parent } from './references';

type Change = 'read' | 'unread' | 'dismiss';
type Selection = string | string[] | null;
function ids(body: Fields) {
  exact(body, 'ids');
  return [
    ...new Set(guardStringArray(body.ids, 'ids', { maxItems: 1000, maxLength: 64 }).map((id) => str(id, 64))),
  ];
}

// The two inbox stores have different read flags and only one has a deletion timestamp.
// Never remove a vehicle ledger record or free its original deduplication key.
async function mutate(tx: Tx, u: Actor, action: Change, selection: Selection) {
  const single = typeof selection === 'string';
  const wanted = single ? [str(selection, 64)] : selection;
  const closing = action === 'dismiss',
    read = action === 'read';
  const window = notificationWindow(new Date());
  const target = wanted ? Prisma.sql`AND id=ANY(${wanted}::text[])` : Prisma.empty;
  const mine = Prisma.sql`"tenantId"=${u.tenantId} AND "userId"=${u.id} AND "deletedAt" IS NULL ${target} ${window.bell}`;
  const rows = await tx.$queryRaw<any[]>(
    Prisma.sql`SELECT id,"isRead" FROM notifications WHERE ${mine} ORDER BY id FOR UPDATE`,
  );
  const vehicleScope = Prisma.sql`v."tenantId"=${u.tenantId} AND v."recipientUserId"=${u.id} ${target} ${window.vehicle}`;
  const vehicles = (await resolveEffectivePermissions(tx, u)).has('vehicles:read')
    ? await tx.$queryRaw<any[]>(
        Prisma.sql`SELECT id,"vehicleId","readAt" IS NOT NULL AS "isRead" FROM vehicle_notifications v WHERE ${vehicleScope} ORDER BY id FOR UPDATE`,
      )
    : [];
  if (single && !rows.length && !vehicles.length) throw new NotFoundException();
  const seen = new Set(rows.map((row) => row.id));
  if (vehicles.some((row) => seen.has(row.id))) throw new ConflictException();
  for (const vehicle of [...new Set(vehicles.map((r) => r.vehicleId))].sort())
    await parent(tx, u, 'vehicle_notifications.vehicleId', vehicle);
  const changes = rows.filter((row) => closing || row.isRead !== read);
  const vChanges = vehicles.filter((row) => closing || row.isRead !== read);
  if (changes.length) {
    const edit = closing
      ? Prisma.sql`"deletedAt"=now()`
      : Prisma.sql`"isRead"=${read},"readAt"=CASE WHEN ${read} THEN now() ELSE NULL END`;
    const n = await namedWrite('notifications', () =>
      tx.$executeRaw(
        Prisma.sql`UPDATE notifications SET ${edit} WHERE ${mine} AND id=ANY(${changes.map((r) => r.id)}::text[])`,
      ),
    );
    if (n !== changes.length) throw new ConflictException();
  }
  if (closing) {
    for (const row of vChanges) await audit(tx, u, 'DISMISS_VEHICLE_NOTIFICATION', row.id);
  } else if (vChanges.length) {
    const n = await namedWrite('vehicle_notifications', () =>
      tx.$executeRaw(
        Prisma.sql`UPDATE vehicle_notifications v SET "readAt"=CASE WHEN ${read} THEN now() ELSE NULL END WHERE ${vehicleScope} AND v.id=ANY(${vChanges.map((r) => r.id)}::text[])`,
      ),
    );
    if (n !== vChanges.length) throw new ConflictException();
  }
  if (selection === null || (single && closing)) return { success: true };
  if (single) return { id: selection, isRead: read };
  const count = changes.length + vChanges.length;
  return closing ? { deleted: count } : { updated: count };
}

function matrix(raw: unknown) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw))
    throw new ConflictException('Invalid stored preferences');
  return raw as Record<string, Record<string, boolean>>;
}

// Preferences belong to a user, independent of which active membership they used to sign in.
// Keep sparse choices sparse. Reading them does not create a row.
async function preferences(tx: Tx, u: Actor, edit?: ReturnType<typeof parseNotificationPreferencesPayload>) {
  const [role] = await tx.$queryRaw<
    any[]
  >`SELECT r."notificationDefaults" AS defaults FROM users u JOIN roles r ON r.id=u."roleId" WHERE u.id=${u.id} AND r."deletedAt" IS NULL FOR SHARE OF r,u`;
  if (!role) throw new NotFoundException();
  if (edit)
    await namedWrite(
      'init-preferences',
      () =>
        tx.$executeRaw`INSERT INTO notification_preferences (id,"userId","updatedAt") VALUES (${randomUUID()},${u.id},now()) ON CONFLICT ("userId") DO NOTHING`,
    );
  const [saved] = await tx.$queryRaw<any[]>(
    Prisma.sql`SELECT * FROM notification_preferences WHERE "userId"=${u.id} ${edit ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`,
  );
  const { preferences: raw, ...row } = saved ?? {
    userId: u.id,
    complianceDaysBefore: 30,
    serviceKmBefore: 500,
    enableEmailNotifications: true,
    enableInAppNotifications: true,
  };
  const overrides = matrix(raw),
    defaults = matrix(role.defaults);
  const update = edit?.incomingMatrix ?? {};
  const effective = mergeWithDefaults(null);
  for (const { key } of NOTIF_EVENT_META) {
    if (Object.prototype.hasOwnProperty.call(update, key))
      overrides[key] = { ...matrix(overrides[key]), ...update[key], sms: false };
    for (const channel of ['email', 'in_app'] as const) {
      const choice = overrides[key]?.[channel] ?? defaults[key]?.[channel] ?? effective[key][channel];
      if (typeof choice !== 'boolean') throw new ConflictException();
      effective[key][channel] = choice;
    }
  }
  if (edit) {
    const fields = { ...row, ...edit.modelFields };
    const n = await namedWrite(
      'notification_preferences',
      () => tx.$executeRaw`UPDATE notification_preferences SET
    "complianceDaysBefore"=${fields.complianceDaysBefore},"serviceKmBefore"=${fields.serviceKmBefore},
    "enableEmailNotifications"=${fields.enableEmailNotifications},"enableInAppNotifications"=${fields.enableInAppNotifications},
    preferences=${JSON.stringify(overrides)}::jsonb,"updatedAt"=now() WHERE "userId"=${u.id}`,
    );
    if (n !== 1) throw new ConflictException();
    const off = NOTIF_EVENT_META.filter(({ key }) => update[key]?.email === false).map((x) => x.key);
    if (off.length || edit.modelFields.enableEmailNotifications === false) {
      await namedWrite(
        'notification_email_outbox',
        () => tx.$executeRaw`UPDATE notification_email_outbox SET status='CANCELLED',"lastError"='user opted out of email for this event'
      WHERE "userId"=${u.id} AND status='PENDING' AND (${edit.modelFields.enableEmailNotifications === false} OR "eventType"=ANY(${off}::text[]))`,
      );
    }
    return preferences(tx, u);
  }
  return { ...row, ...effective, meta: NOTIF_EVENT_META };
}

@Controller('notifications')
export class InboxRoutes {
  constructor(private readonly access: AoAccess) {}
  private change(u: Actor, action: Change, selection: Selection) {
    return this.access.run(u, true, null, (tx) => mutate(tx, u, action, selection));
  }
  @Patch(':id/read')
  read(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'read', id);
  }
  @Patch(':id/unread')
  unread(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'unread', id);
  }
  @Delete(':id')
  dismiss(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, 'dismiss', id);
  }
  @Patch('read-all')
  all(@CurrentUser() u: Actor) {
    return this.change(u, 'read', null);
  }
  @Post('mark-all-read')
  mark(@CurrentUser() u: Actor) {
    return this.change(u, 'read', null);
  }
  @Post('bulk-mark-read')
  bulkRead(@CurrentUser() u: Actor, @Body() data: Fields) {
    return this.change(u, 'read', ids(data));
  }
  @Post('bulk-mark-unread')
  bulkUnread(@CurrentUser() u: Actor, @Body() data: Fields) {
    return this.change(u, 'unread', ids(data));
  }
  @Post('bulk-delete')
  bulkDismiss(@CurrentUser() u: Actor, @Body() data: Fields) {
    return this.change(u, 'dismiss', ids(data));
  }
  @Get('preferences')
  @Header('Cache-Control', 'private, no-store')
  load(@CurrentUser() u: Actor) {
    return this.access.run(u, false, null, (tx) => preferences(tx, u));
  }
  @Patch('preferences')
  save(@CurrentUser() u: Actor, @Body() data: Fields) {
    if (
      !data ||
      Object.keys(data).some(
        (k) => Object.prototype.hasOwnProperty.call(Object.prototype, k) || k === 'prototype',
      )
    )
      throw new BadRequestException();
    const change = parseNotificationPreferencesPayload(data);
    return this.access.run(u, true, null, (tx) => preferences(tx, u, change));
  }
  @Put('preferences')
  replace(@CurrentUser() u: Actor, @Body() data: Fields) {
    return this.save(u, data);
  }
}
