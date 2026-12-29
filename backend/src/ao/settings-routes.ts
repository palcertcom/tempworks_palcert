import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Param,
  Patch,
  Post,
  Put,
  ForbiddenException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PlatformOnly, hasPlatformLevel } from '../auth/tenant-authority';
import { SettingsService } from '../settings/settings.service';
import {
  CreateDocumentTypeDto,
  UpdateDocumentTypeDto,
  SetReminderDaysDto,
} from '../settings/dto/create-document-type.dto';
import {
  CreateNotificationRuleDto,
  UpdateNotificationRuleDto,
} from '../settings/dto/create-notification-rule.dto';
import { Actor, AoAccess, Tx } from './access';
import { settingCommand } from './fence';
import { audit, admins, exact, hr } from './options';

// Keep all validation in the ordinary SettingsService. Give it only the
// selected delegate, backed by the caller's existing serializable transaction.
type Target = Parameters<typeof settingCommand>[1];
function settings(tx: Tx, user: Actor, target: Target) {
  const model = tx[target] as any;
  const delegate = {
    findUnique: (args: any) => model.findUnique(args),
    create: (args: any) => settingCommand(tx, target, 'create', args),
    update: (args: any) => settingCommand(tx, target, 'update', args),
    upsert: (args: any) => settingCommand(tx, target, 'upsert', args),
    deleteMany: (args: any) => settingCommand(tx, target, 'deleteMany', args),
  };
  const client = { [target]: delegate, $transaction: (items: Promise<unknown>[]) => Promise.all(items) };
  const logger = {
    log: (event: any) => {
      if (event.userId !== user.id) throw new ForbiddenException();
      return audit(tx, user, 'PLATFORM_' + event.entity + '_' + event.action, event.entityId);
    },
  };
  return new SettingsService(client as any, logger as any, undefined, undefined);
}
const finance = [...hr, 'Finance'];
const deleteFinance = [...admins, 'Finance'];

@Controller('settings')
@PlatformOnly('OPERATOR')
export class SettingsRoutes {
  constructor(private readonly access: AoAccess) {}
  private async run(
    user: Actor,
    permission: string,
    roles: string[],
    target: Target,
    operation: (svc: SettingsService) => Promise<unknown>,
    id?: string,
  ) {
    if (!hasPlatformLevel(user, 'OPERATOR')) throw new ForbiddenException();
    try {
      return await this.access.run(
        user,
        true,
        permission,
        async (tx) => {
          const [grant] = await tx.$queryRaw<
            any[]
          >`SELECT level::text AS level FROM platform_admins WHERE "userId"=${user.id} FOR SHARE`;
          if (!grant || !['SUPER', 'OPERATOR'].includes(grant.level)) throw new ForbiddenException();
          if (
            target === 'notificationRule' &&
            id &&
            !(await tx.notificationRule.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))
          )
            throw new NotFoundException();
          if (
            target === 'documentType' &&
            id &&
            !(await tx.documentType.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))
          )
            throw new NotFoundException();
          return operation(settings(tx, user, target));
        },
        roles,
      );
    } catch (e) {
      if (e?.code === 'P2025') throw new NotFoundException();
      if (e?.code === 'P2002') throw new ConflictException();
      throw e;
    }
  }
  @Post('document-types')
  @Roles(...hr)
  @RequirePermission('settings:create')
  createDocumentType(@CurrentUser() u: Actor, @Body() data: CreateDocumentTypeDto) {
    if (!data.name.trim() || !data.category.trim()) throw new BadRequestException();
    return this.run(u, 'settings:create', hr, 'documentType', (s) => s.createDocumentType(data, u.id));
  }
  @Patch('document-types/:id')
  @Roles(...hr)
  @RequirePermission('settings:update')
  updateDocumentType(@CurrentUser() u: Actor, @Param('id') id: string, @Body() data: UpdateDocumentTypeDto) {
    if (
      !Object.keys(data).length ||
      (data.name !== undefined && !data.name?.trim()) ||
      (data.category !== undefined && !data.category?.trim())
    )
      throw new BadRequestException();
    return this.run(
      u,
      'settings:update',
      hr,
      'documentType',
      (s) => s.updateDocumentType(id, data, u.id),
      id,
    );
  }
  @Delete('document-types/:id')
  @Roles(...admins)
  @RequirePermission('settings:delete')
  deleteDocumentType(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, 'settings:delete', admins, 'documentType', (s) => s.deleteDocumentType(id, u.id), id);
  }
  @Patch('vehicle/:key')
  @Roles(...admins)
  @RequirePermission('settings:update')
  vehicle(@CurrentUser() u: Actor, @Param('key') key: string, @Body() data: { values: string[] }) {
    exact(data, 'values');
    if (!Array.isArray(data.values)) throw new BadRequestException();
    return this.run(u, 'settings:update', admins, 'systemSetting', (s) =>
      s.updateVehicleSetting(key, data.values, u.id),
    );
  }
  @Put('notifications/expiry-reminder-days')
  @Roles(...admins)
  @RequirePermission('settings:update')
  days(@CurrentUser() u: Actor, @Body() body: SetReminderDaysDto) {
    if (body.days === undefined) throw new BadRequestException();
    return this.run(u, 'settings:update', admins, 'systemSetting', (s) =>
      s.setGlobalReminderDays(body.days, u.id),
    );
  }
  @Patch('workflow-stages/reorder')
  @Roles(...admins)
  @RequirePermission('settings:update')
  reorder(@CurrentUser() u: Actor, @Body() data: { orders: { id: string; order: number }[] }) {
    exact(data, 'orders');
    if (
      !Array.isArray(data.orders) ||
      !data.orders.length ||
      data.orders.length > 1000 ||
      new Set(data.orders.map((o) => o?.id)).size !== data.orders.length
    )
      throw new BadRequestException();
    return this.run(u, 'settings:update', admins, 'stageTemplate', (s) =>
      s.reorderWorkflowStages(data.orders, u.id),
    );
  }
  @Post('transaction-types')
  @Roles(...finance)
  @RequirePermission('settings:create')
  createTransactionType(
    @CurrentUser() u: Actor,
    @Body() data: Parameters<SettingsService['createTransactionType']>[0],
  ) {
    exact(data, 'name sortOrder isActive');
    return this.run(u, 'settings:create', finance, 'financeTransactionType', (s) =>
      s.createTransactionType(data, u.id),
    );
  }
  @Patch('transaction-types/:id')
  @Roles(...finance)
  @RequirePermission('settings:update')
  updateTransactionType(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() data: Parameters<SettingsService['updateTransactionType']>[1],
  ) {
    exact(data, 'name sortOrder isActive');
    if (!Object.keys(data).length) throw new BadRequestException();
    return this.run(
      u,
      'settings:update',
      finance,
      'financeTransactionType',
      (s) => s.updateTransactionType(id, data, u.id),
      id,
    );
  }
  @Delete('transaction-types/:id')
  @Roles(...deleteFinance)
  @RequirePermission('settings:delete')
  deleteTransactionType(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(
      u,
      'settings:delete',
      deleteFinance,
      'financeTransactionType',
      (s) => s.deleteTransactionType(id, u.id),
      id,
    );
  }
  @Post('work-history-event-types')
  @Roles(...hr)
  @RequirePermission('settings:create')
  createWorkHistoryEventType(
    @CurrentUser() u: Actor,
    @Body() data: Parameters<SettingsService['createWorkHistoryEventType']>[0],
  ) {
    exact(data, 'value label sortOrder isActive');
    return this.run(u, 'settings:create', hr, 'workHistoryEventTypeSetting', (s) =>
      s.createWorkHistoryEventType(data, u.id),
    );
  }
  @Patch('work-history-event-types/:id')
  @Roles(...hr)
  @RequirePermission('settings:update')
  updateWorkHistoryEventType(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() data: Parameters<SettingsService['updateWorkHistoryEventType']>[1],
  ) {
    exact(data, 'value label sortOrder isActive');
    if (!Object.keys(data).length) throw new BadRequestException();
    return this.run(
      u,
      'settings:update',
      hr,
      'workHistoryEventTypeSetting',
      (s) => s.updateWorkHistoryEventType(id, data, u.id),
      id,
    );
  }
  @Delete('work-history-event-types/:id')
  @Roles(...admins)
  @RequirePermission('settings:delete')
  deleteWorkHistoryEventType(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(
      u,
      'settings:delete',
      admins,
      'workHistoryEventTypeSetting',
      (s) => s.deleteWorkHistoryEventType(id, u.id),
      id,
    );
  }
  @Post('notification-rules')
  @Roles(...hr)
  @RequirePermission('settings:create')
  createNotificationRule(@CurrentUser() u: Actor, @Body() data: CreateNotificationRuleDto) {
    for (const [k, v] of Object.entries(data))
      if (
        (v === null && k !== 'daysBeforeExpiry') ||
        (typeof v === 'string' && (!v.trim() || v.length > 500)) ||
        (Array.isArray(v) && v.length > 200)
      )
        throw new BadRequestException();
    return this.run(u, 'settings:create', hr, 'notificationRule', (s) =>
      s.createNotificationRule(data, u.id),
    );
  }
  @Patch('notification-rules/:id')
  @Roles(...hr)
  @RequirePermission('settings:update')
  updateNotificationRule(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() data: UpdateNotificationRuleDto,
  ) {
    if (!Object.keys(data).length) throw new BadRequestException();
    for (const [k, v] of Object.entries(data))
      if (
        (v === null && k !== 'daysBeforeExpiry') ||
        (typeof v === 'string' && (!v.trim() || v.length > 500)) ||
        (Array.isArray(v) && v.length > 200)
      )
        throw new BadRequestException();
    return this.run(
      u,
      'settings:update',
      hr,
      'notificationRule',
      (s) => s.updateNotificationRule(id, data, u.id),
      id,
    );
  }
  @Delete('notification-rules/:id')
  @Roles(...admins)
  @RequirePermission('settings:delete')
  deleteNotificationRule(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(
      u,
      'settings:delete',
      admins,
      'notificationRule',
      (s) => s.deleteNotificationRule(id, u.id),
      id,
    );
  }
}
