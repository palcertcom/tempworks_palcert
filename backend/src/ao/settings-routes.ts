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
import { ModuleRef } from '@nestjs/core';
import { UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { BatchUpdateSettingsDto } from '../settings/dto/update-settings.dto';
import { StorageService } from '../common/storage/storage.service';
import { photoMimeOf } from '../common/storage/content-sniff';
import { LOGO_IMAGE_MIME, memoryUpload } from '../common/storage/multer.config';
import { namedWrite } from './client';
import { trackedUpload } from './upload-transaction';
import { settingCommand, globalSetting, systemKey } from './fence';
import { audit, admins, exact, hr } from './options';

async function applyBrand(tx: Tx, u: Actor, patch: Record<string, string>) {
  const { companyName, ...fields } = patch;
  const n = await namedWrite(
    'brand-tenant',
    () =>
      tx.$executeRaw`UPDATE tenants SET name=coalesce(${companyName?.trim() ?? null},name),branding=coalesce(nullif(branding,'null'::jsonb),'{}'::jsonb)||${JSON.stringify(fields)}::jsonb,"updatedAt"=now() WHERE id=${u.tenantId} AND status='ACTIVE' AND (branding IS NULL OR jsonb_typeof(branding) IN ('null','object'))`,
  );
  if (n !== 1) throw new ConflictException();
  await audit(tx, u, 'UPDATE_BRANDING', u.tenantId);
}
// Keep all validation in the ordinary SettingsService. Give it only the
// selected delegate, backed by the caller's existing serializable transaction.
type Target = Parameters<typeof settingCommand>[1];
function settings(tx: Tx, user: Actor, target: Target) {
  const model = tx[target] as any;
  const delegate = {
    findMany: (args: any) => model.findMany(args),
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
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  @Patch()
  @Roles(...admins)
  @RequirePermission('settings:update')
  batch(@CurrentUser() u: Actor, @Body() dto: BatchUpdateSettingsDto) {
    const branding: Record<string, string> = {};
    const global: Record<string, string> = {};
    for (const [k, v] of Object.entries(dto.settings)) {
      if (typeof v !== 'string' || v.length > 65536 || v.includes('\0')) throw new BadRequestException();
      if (k.startsWith('branding.')) {
        const key = k.slice(9);
        if (
          !'companyName tagline heroBadge heroHeadline heroDescription statPlacements statPartners statCountries address phone1 phone2 emailInfo emailRecruitment emailSupport linkedIn facebook footerTagline vatInfo'
            .split(' ')
            .includes(key) ||
          v.length > 2048
        )
          throw new BadRequestException();
        if (key === 'companyName' && !v.trim()) throw new BadRequestException();
        if (['linkedIn', 'facebook'].includes(key) && v && !/^https?:\/\/[^\s]+$/i.test(v))
          throw new BadRequestException();
        branding[key] = v;
      } else {
        if (!globalSetting(k)) throw new BadRequestException();
        if (k.startsWith('form.')) {
          try {
            const list = JSON.parse(v);
            if (!Array.isArray(list) || !list.every((x: any) => typeof x === 'string' && x.trim()))
              throw new Error();
          } catch {
            throw new BadRequestException();
          }
        } else if (
          !/^[1-9]\d{0,3}$/.test(v) ||
          (k === 'logs.retentionDays'
            ? ![30, 90, 180, 365].includes(+v)
            : +v > (k === 'MAX_LOGIN_ATTEMPTS' ? 20 : 1440))
        )
          throw new BadRequestException();
        global[k] = v;
      }
    }
    return this.run(u, 'settings:update', admins, 'systemSetting', async (s, tx) => {
      if (Object.keys(branding).length) await applyBrand(tx, u, branding);
      return Object.keys(global).length ? s.batchUpdate({ settings: global }, u.id) : [];
    });
  }
  @Patch('system-info')
  @Roles(...admins)
  @RequirePermission('settings:update')
  information(@CurrentUser() u: Actor, @Body() body: Record<string, string>) {
    if (
      !body ||
      !Object.keys(body).length ||
      Object.entries(body).some(
        ([key, v]) => !systemKey('system.' + key) || typeof v !== 'string' || v.length > 4096,
      )
    )
      throw new BadRequestException();
    return this.run(u, 'settings:update', admins, 'systemSetting', (s) => s.updateSystemInfo(body, u.id));
  }
  @Post('branding/logo')
  @Roles(...admins)
  @RequirePermission('settings:create')
  @UseInterceptors(FileInterceptor('logo', memoryUpload({ mimeTypes: LOGO_IMAGE_MIME, maxBytes: 2097152 })))
  logo(@CurrentUser() u: Actor, @UploadedFile() file: Express.Multer.File) {
    if (!file?.size || photoMimeOf(file.buffer) !== file.mimetype || !/^[\w-]+$/.test(u.tenantId))
      throw new BadRequestException();
    return this.run(u, 'settings:create', admins, 'systemSetting', async (s, tx) => {
      const saved = await trackedUpload(this.modules.get(StorageService, { strict: false }), file.buffer, {
        keyPrefix: 'tenants/' + u.tenantId + '/branding',
        contentType: file.mimetype,
        originalName: file.originalname,
        inline: true,
      });
      await applyBrand(tx, u, { logoUrl: saved.url });
      return { logoUrl: saved.url, tenantId: u.tenantId };
    });
  }

  private async run(
    user: Actor,
    permission: string,
    roles: string[],
    target: Target,
    operation: (svc: SettingsService, tx: Tx) => Promise<unknown>,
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
          return operation(settings(tx, user, target), tx);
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
