import { Injectable, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { AuditLogService } from '../logs/audit-log.service';
import { validateReminderDays, parseStoredReminderDays, GLOBAL_REMINDER_DAYS_KEY, BUILTIN_REMINDER_DAYS } from '../notifications/delivery-policy';
import { BadRequestException as ReminderBadRequest } from '@nestjs/common';

/** Phase 5 (BD-37): a reminder interval list that breaks the rule. */
function reminderDaysInvalid(reason: string) {
  return new ReminderBadRequest({
    code: 'SETTINGS.REMINDER_DAYS_INVALID',
    message: 'Reminder intervals must be 1 to 6 different whole numbers of days between 1 and 365.',
    params: { reason },
  });
}
import { BatchUpdateSettingsDto } from './dto/update-settings.dto';
import { CreateJobTypeDto } from './dto/create-job-type.dto';
import { refNames, refsOfSources, refView, replaceSourceRefs, requestedTypes, type RequirementSourceKindRef, type TypeRow } from '../documents/document-requirement-refs';
import { CreateDocumentTypeDto } from './dto/create-document-type.dto';
import { CreateNotificationRuleDto } from './dto/create-notification-rule.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIF_EVENTS } from '../notifications/notification-events';
import { guardString, guardInt, guardBoolean, guardEnum, guardObject, guardStringArray } from '../common/validation/body-guards';
import { WorkflowCategory } from '@prisma/client';

/** Phase 7A (E3): typed body of a stage TEMPLATE create/update (`any`
 *  bodies; an unknown category or a non-array requirement list was a 500). */
const STAGE_TEMPLATE_CATEGORIES = Object.values(WorkflowCategory) as string[];
function assertStageTemplateBody(dto: any, isCreate: boolean) {
  guardObject(dto ?? {}, '(body)');
  guardString(dto?.name, 'name', { optional: !isCreate, max: 100, nonEmpty: true });
  guardString(dto?.description, 'description', { optional: true, nullable: true, max: 2000 });
  guardString(dto?.color, 'color', { optional: true, nullable: true, max: 32 });
  guardEnum(dto?.category, 'category', STAGE_TEMPLATE_CATEGORIES, { optional: true });
  guardBoolean(dto?.isActive, 'isActive', { optional: true });
  guardInt(dto?.order, 'order', { optional: true, min: 0, max: 100000 });
  for (const f of ['requirementsActions', 'requirementsApprovals', 'requirementsDocuments', 'requirementDocumentTypeIds']) {
    guardStringArray(dto?.[f], f, { optional: true, maxItems: 200, maxLength: 200 });
  }
}

@Injectable()
export class SettingsService {
  constructor(
    private prisma: PrismaService,
    private auditLog: AuditLogService,
    private storage: StorageService,
    private moduleRef: ModuleRef,
  ) {}

  /** Late-bound notifications handle. NotificationsModule isn't imported
   *  here to avoid a circular dependency (NotificationsService pulls in
   *  audit-log → settings). Resolved lazily on first use. */
  private notificationsCache: NotificationsService | null = null;
  private getNotifications(): NotificationsService | null {
    if (this.notificationsCache) return this.notificationsCache;
    try {
      this.notificationsCache = this.moduleRef.get(NotificationsService, { strict: false });
    } catch {
      this.notificationsCache = null;
    }
    return this.notificationsCache;
  }

  async getPublicFormSettings(): Promise<Record<string, any>> {
    const settings = await this.prisma.systemSetting.findMany({
      where: { category: 'form' },
      orderBy: { key: 'asc' },
    });
    const result: Record<string, any> = {};
    for (const s of settings) {
      // Strip category prefix (e.g. "form.visaTypes" → "visaTypes")
      const key = s.key.replace(/^form\./, '');
      try { result[key] = JSON.parse(s.value); } catch { result[key] = s.value; }
    }
    return result;
  }

  // ─── Vehicle Settings (centralised lookup lists) ─────────────────────────────
  // Every vehicle dropdown list (statuses, fuel types, body types, etc.)
  // is stored in system_settings under the `vehicle` category as a
  // JSON-encoded array of strings. The frontend Vehicle Settings page
  // and Vehicle form both read from this single endpoint.
  private readonly VEHICLE_LOOKUP_KEYS = [
    'vehicle.vehicleTypes',
    'vehicle.statuses',
    'vehicle.fuelTypes',
    'vehicle.bodyTypes',
    'vehicle.hitchTypes',
    'vehicle.tankMaterials',
    'vehicle.adrClasses',
    'vehicle.vinSubTypes',
    'vehicle.insuranceGroups',
    'vehicle.insuranceTypes',
    'vehicle.documentTypes',
    'vehicle.euroEmissionClasses',
  ];

  async getVehicleSettings(): Promise<Record<string, string[]>> {
    const settings = await this.prisma.systemSetting.findMany({
      where: { category: 'vehicle' },
    });
    const result: Record<string, string[]> = {};
    for (const key of this.VEHICLE_LOOKUP_KEYS) {
      const found = settings.find((s) => s.key === key);
      const short = key.replace(/^vehicle\./, '');
      if (!found) { result[short] = []; continue; }
      try {
        const parsed = JSON.parse(found.value);
        result[short] = Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
      } catch {
        result[short] = [];
      }
    }
    return result;
  }

  async updateVehicleSetting(shortKey: string, values: string[], userId: string) {
    // Phase 7A (E3): a non-array was a TypeError (500); bounded list of text.
    guardStringArray(values ?? [], 'values', { maxItems: 500, maxLength: 200 });
    const fullKey = `vehicle.${shortKey}`;
    if (!this.VEHICLE_LOOKUP_KEYS.includes(fullKey)) {
      throw new NotFoundException(`Unknown vehicle settings key: ${shortKey}`);
    }
    const cleaned = Array.from(
      new Set(
        (values ?? [])
          .map((v) => (typeof v === 'string' ? v.trim() : ''))
          .filter((v) => v.length > 0),
      ),
    );
    const updated = await this.prisma.systemSetting.upsert({
      where: { key: fullKey },
      update: { value: JSON.stringify(cleaned), updatedById: userId },
      create: {
        key: fullKey,
        value: JSON.stringify(cleaned),
        category: 'vehicle',
        description: `Vehicle Management — ${shortKey} lookup`,
        isPublic: false,
        updatedById: userId,
      },
    });
    await this.auditLog.log({
      userId,
      action: 'UPDATE',
      entity: 'VehicleSetting',
      entityId: fullKey,
      changes: { values: cleaned },
    });
    return { key: shortKey, values: cleaned, updatedAt: updated.updatedAt };
  }

  async findAll(includePrivate = false) {
    const where = includePrivate ? {} : { isPublic: true };
    const settings = await this.prisma.systemSetting.findMany({
      where, orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
    const grouped: Record<string, any[]> = {};
    for (const s of settings) {
      if (!grouped[s.category]) grouped[s.category] = [];
      grouped[s.category].push(s);
    }
    return grouped;
  }

  async batchUpdate(dto: BatchUpdateSettingsDto, userId: string, activeTenantId?: string) {
    // Phase 3.17 — branding.* keys are tenant-scoped when there is an
    // active tenant on the JWT: they land on Tenant.branding so each
    // tenant gets its own logo, name, colour, tagline, etc. without
    // overwriting the others. Non-branding keys still go to the
    // shared system_settings table (legacy behaviour).
    // @tenant-reviewed: phase317-multi-tenant-login
    const tenantBrandingPatch: Record<string, string> = {};
    let tenantDisplayName: string | undefined;

    const results: any[] = [];
    for (const [key, value] of Object.entries(dto.settings ?? {})) {
      const isBranding = key.startsWith('branding.');
      if (activeTenantId && isBranding) {
        const field = key.replace(/^branding\./, '');
        if (field === 'companyName') tenantDisplayName = value;
        else tenantBrandingPatch[field] = value;
        continue;
      }
      const updated = await this.prisma.systemSetting.upsert({
        where: { key },
        update: { value, updatedById: userId },
        create: {
          key, value, updatedById: userId, description: key,
          category: key.split('.')[0] || 'general',
          isPublic: isBranding,
        },
      });
      results.push(updated);
    }

    if (activeTenantId && (Object.keys(tenantBrandingPatch).length || tenantDisplayName !== undefined)) {
      const tenant = await (this.prisma as any).tenant.findUnique({
        where: { id: activeTenantId }, select: { branding: true },
      }).catch(() => null);
      const merged = { ...(tenant?.branding ?? {}), ...tenantBrandingPatch };
      await (this.prisma as any).tenant.update({
        where: { id: activeTenantId },
        data: {
          branding: merged as any,
          ...(tenantDisplayName !== undefined ? { name: tenantDisplayName } : {}),
        },
      });
    }

    await this.auditLog.log({
      userId,
      action: 'UPDATE',
      entity: activeTenantId ? 'Tenant' : 'Settings',
      entityId: activeTenantId ?? 'system',
      changes: dto.settings as any,
    });
    return results;
  }

  // ─── Branding ────────────────────────────────────────────────────────────────
  async getBranding(opts?: { tenantId?: string; tenantHint?: string }): Promise<Record<string, string>> {
    // System defaults from system_settings (legacy single-tenant path).
    const settings = await this.prisma.systemSetting.findMany({
      where: { key: { startsWith: 'branding.' } },
    });
    const result: Record<string, string> = {};
    for (const s of settings) {
      result[s.key.replace('branding.', '')] = s.value;
    }

    // Phase 3.17 — overlay the active tenant's branding so each tenant
    // can show its own logo, primary color, and display name. The
    // Tenant model stores these on the existing `branding Json?` column
    // (see Phase 3.15). Falls back silently when no tenant is resolved
    // so single-tenant deployments keep the old behaviour.
    // @tenant-reviewed: phase317-multi-tenant-login
    let tenant: any = null;
    try {
      if (opts?.tenantId) {
        tenant = await (this.prisma as any).tenant.findUnique({
          where: { id: opts.tenantId },
          select: { id: true, name: true, slug: true, branding: true },
        });
      } else if (opts?.tenantHint) {
        const hint = opts.tenantHint.trim().toLowerCase();
        tenant = await (this.prisma as any).tenant.findFirst({
          where: { OR: [{ slug: hint }, { customDomain: hint }] },
          select: { id: true, name: true, slug: true, branding: true },
        });
      }
    } catch { tenant = null; }

    if (tenant) {
      const b: any = tenant.branding ?? {};
      // companyName: the tenant's display name takes precedence.
      result.companyName = tenant.name || result.companyName;
      // Logo + primary colour come straight from Tenant.branding when set.
      if (typeof b.logoUrl === 'string' && b.logoUrl)        result.logoUrl      = b.logoUrl;
      if (typeof b.primaryColor === 'string' && b.primaryColor) result.primaryColor = b.primaryColor;
      // Optional copy fields — only override when the tenant has set them.
      for (const k of ['tagline', 'heroBadge', 'heroHeadline', 'heroDescription',
                       'address', 'phone1', 'phone2',
                       'emailInfo', 'emailRecruitment', 'emailSupport',
                       'linkedIn', 'facebook', 'footerTagline', 'vatInfo']) {
        if (typeof b[k] === 'string' && b[k]) result[k] = b[k];
      }
      result.tenantId   = tenant.id;
      result.tenantSlug = tenant.slug;
    }

    return result;
  }

  async uploadLogo(file: Express.Multer.File, userId: string, activeTenantId?: string) {
    // Push the file to the storage backend first so we have a stable URL
    // to write into either the tenant branding blob or the system setting.
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: activeTenantId ? `tenants/${activeTenantId}/branding` : 'settings/branding',
      contentType: file.mimetype,
      originalName: file.originalname,
      inline: true,
    });

    // Phase 3.17 — when a tenant context is present, the new logo
    // belongs to that tenant's branding blob so the overlay in
    // getBranding picks it up immediately. The legacy system setting
    // is left untouched so single-tenant deployments keep their
    // existing logo as a fallback.
    // @tenant-reviewed: phase317-multi-tenant-login
    let previousUrl: string | null = null;
    if (activeTenantId) {
      const tenant = await (this.prisma as any).tenant.findUnique({
        where: { id: activeTenantId }, select: { branding: true },
      }).catch(() => null);
      const branding = { ...(tenant?.branding ?? {}) };
      previousUrl = typeof branding.logoUrl === 'string' ? branding.logoUrl : null;
      branding.logoUrl = upload.url;
      await (this.prisma as any).tenant.update({
        where: { id: activeTenantId },
        data: { branding: branding as any },
      });
    } else {
      const previous = await this.prisma.systemSetting.findUnique({ where: { key: 'branding.logoUrl' } });
      previousUrl = previous?.value ?? null;
      await this.prisma.systemSetting.upsert({
        where: { key: 'branding.logoUrl' },
        update: { value: upload.url, updatedById: userId },
        create: { key: 'branding.logoUrl', value: upload.url, category: 'branding', description: 'Company logo URL', isPublic: true, updatedById: userId },
      });
    }

    if (previousUrl && previousUrl !== upload.url) {
      await this.storage.deleteFileByUrlOrKey(previousUrl);
    }

    await this.auditLog.log({
      userId, action: 'UPDATE', entity: activeTenantId ? 'Tenant' : 'Settings',
      entityId: activeTenantId ?? 'branding.logoUrl',
      changes: { logoUrl: upload.url, tenantId: activeTenantId ?? null },
    });
    return { logoUrl: upload.url, tenantId: activeTenantId ?? null };
  }

  // ─── Job Types ──────────────────────────────────────────────────────────────
  async findJobTypes(opts?: { includeInactive?: boolean }) {
    // Phase 3.16 — `deletedAt` rows are out of scope here (they live in
    // the Recycle Bin). The columns are part of the release schema
    // (verified at start-up by the read-only readiness check; Phase 7A L-1).
    const where: any = { deletedAt: null };
    if (!opts?.includeInactive) where.isActive = true;
    const rows = await this.prisma.jobType.findMany({
      where,
      orderBy: { name: 'asc' },
      include: { _count: { select: { applicants: true } } },
    });
    return this.withRequirementRefs('JOB_TYPE', rows, 'requiredDocuments');
  }

  /**
   * Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): attach the stable requirement
   * references of name-based sources. A source with references reports its
   * CURRENT type names in the name field (so a renamed type shows its new
   * name) plus `requiredDocumentTypeIds` and `requiredDocumentRefs`
   * (with the resolution of unresolved reconciled entries).
   */
  private async withRequirementRefs<T extends { id: string }>(kind: RequirementSourceKindRef, rows: T[], nameField: string): Promise<Array<T & { requiredDocumentTypeIds: string[]; requiredDocumentRefs: ReturnType<typeof refView> | null }>> {
    const refs = await refsOfSources(this.prisma, kind, rows.map((r) => r.id));
    return rows.map((r) => {
      const list = refs.get(r.id);
      if (!list) return { ...r, requiredDocumentTypeIds: [], requiredDocumentRefs: null };
      return {
        ...r, [nameField]: refNames(list),
        requiredDocumentTypeIds: list.filter((x) => x.documentTypeId && !x.documentType?.deletedAt).map((x) => x.documentTypeId!),
        requiredDocumentRefs: refView(list),
      };
    });
  }

  /** Phase 6: write a source's requirements BY ID (with its name list kept in step), in one transaction. */
  private async writeWithRequirements(
    kind: RequirementSourceKindRef, nameField: 'requiredDocuments' | 'requirementsDocuments',
    types: TypeRow[] | undefined, actorId: string | undefined,
    write: (tx: any, names: string[] | undefined) => Promise<any>,
  ): Promise<any> {
    return this.prisma.$transaction(async (tx: any) => {
      const names = types?.map((t) => t.name);
      const row = await write(tx, names);
      if (types) await replaceSourceRefs(tx, kind, row.id, types, actorId ?? null);
      return row;
    });
  }

  async createJobType(dto: CreateJobTypeDto, actorId?: string) {
    const { requiredDocumentTypeIds, requiredDocuments, ...rest } = dto as CreateJobTypeDto & { requiredDocumentTypeIds?: string[] };
    const types = (await requestedTypes(this.prisma, requiredDocumentTypeIds, requiredDocuments)) ?? [];
    const jt = await this.writeWithRequirements('JOB_TYPE', 'requiredDocuments', types, actorId,
      (tx, names) => tx.jobType.create({ data: { ...rest, requiredDocuments: names ?? [], isActive: dto.isActive ?? true } }));
    await this.auditLog.log({
      userId: actorId,
      action: 'CREATE',
      entity: 'JobType',
      entityId: jt.id,
      changes: { name: jt.name, requiredDocumentTypeIds: types.map((t) => t.id) },
    });
    return (await this.withRequirementRefs('JOB_TYPE', [jt], 'requiredDocuments'))[0];
  }

  async updateJobType(id: string, dto: Partial<CreateJobTypeDto>, actorId?: string) {
    const jt = await this.prisma.jobType.findUnique({ where: { id } });
    if (!jt) throw new NotFoundException('Job type not found');
    const { requiredDocumentTypeIds, requiredDocuments, ...rest } = dto as Partial<CreateJobTypeDto> & { requiredDocumentTypeIds?: string[] };
    const types = await requestedTypes(this.prisma, requiredDocumentTypeIds, requiredDocuments);
    const updated = await this.writeWithRequirements('JOB_TYPE', 'requiredDocuments', types, actorId,
      (tx, names) => tx.jobType.update({ where: { id }, data: { ...rest, ...(names ? { requiredDocuments: names } : {}) } }));
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'JobType',
      entityId: id,
      changes: { ...rest, ...(types ? { requiredDocumentTypeIds: types.map((t) => t.id) } : {}) } as any,
    });
    return (await this.withRequirementRefs('JOB_TYPE', [updated], 'requiredDocuments'))[0];
  }

  async deleteJobType(id: string, actorId?: string) {
    const jt = await this.prisma.jobType.findUnique({ where: { id } });
    if (!jt) throw new NotFoundException('Job type not found');
    if ((jt as any).deletedAt) {
      return { deleted: true, message: 'Job type is already deleted' };
    }

    // Phase 3.16 — soft-delete via deletedAt. The row drops out of the
    // settings list and surfaces in the Recycle Bin for restore or
    // hard delete. isActive is left untouched so a Restore that does
    // not also flip isActive returns the row to whatever active/
    // deactivated state it was in before deletion.
    const [applicantCount, employeeCount] = await Promise.all([
      this.prisma.applicant.count({ where: { jobTypeId: id } }),
      this.prisma.employee.count({ where: { jobTypeId: id } }),
    ]);

    // Update via raw SQL so the path works even on a runtime whose
    // Prisma client still predates the new columns (the schema in this
    // commit knows about them, but a stale `node_modules/@prisma/client`
    // build will reject the typed update).
    await this.prisma.$executeRawUnsafe(
      `UPDATE "job_types" SET "deletedAt" = NOW(), "deletedBy" = $1 WHERE "id" = $2`,
      actorId ?? null, id,
    );

    await this.auditLog.log({
      userId: actorId,
      action: 'DELETE',
      entity: 'JobType',
      entityId: id,
      changes: { name: jt.name, mode: 'soft', applicantCount, employeeCount },
    });
    return {
      deleted: true,
      applicantCount,
      employeeCount,
      message: 'Job type moved to Deleted Records',
    };
  }

  // ─── Finance Transaction Types ───────────────────────────────────────────────
  // Configurable list that populates the "Transaction Type" dropdown
  // on the financial record form. Historical financial_records rows
  // keep their plain-string transactionType regardless of whether a
  // type is deactivated later.

  async findTransactionTypes(opts?: { includeInactive?: boolean }) {
    return (this.prisma as any).financeTransactionType.findMany({
      where: opts?.includeInactive ? {} : { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async createTransactionType(dto: { name: string; sortOrder?: number; isActive?: boolean }, actorId?: string) {
    // Phase 7A (E3): typed body (a wrong type was a 500).
    guardString(dto?.name, 'name', { max: 120 });
    guardInt(dto.sortOrder, 'sortOrder', { optional: true, min: -100000, max: 100000 });
    guardBoolean(dto.isActive, 'isActive', { optional: true });
    const trimmed = (dto.name ?? '').trim();
    if (!trimmed) throw new NotFoundException('Name is required');
    try {
      const created = await (this.prisma as any).financeTransactionType.create({
        data: {
          name: trimmed,
          sortOrder: dto.sortOrder ?? 100,
          isActive: dto.isActive ?? true,
        },
      });
      await this.auditLog.log({
        userId: actorId, action: 'CREATE', entity: 'FinanceTransactionType',
        entityId: created.id, changes: { name: created.name },
      });
      return created;
    } catch (err: any) {
      // Unique-constraint collision — friendly error.
      if (err?.code === 'P2002') throw new NotFoundException(`Transaction type "${trimmed}" already exists`);
      throw err;
    }
  }

  async updateTransactionType(
    id: string,
    dto: { name?: string; sortOrder?: number; isActive?: boolean },
    actorId?: string,
  ) {
    // Phase 7A (E3): typed body (a wrong type was a 500).
    guardString(dto?.name, 'name', { optional: true, max: 120, nonEmpty: true });
    guardInt(dto?.sortOrder, 'sortOrder', { optional: true, min: -100000, max: 100000 });
    guardBoolean(dto?.isActive, 'isActive', { optional: true });
    const existing = await (this.prisma as any).financeTransactionType.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Transaction type not found');
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    try {
      const updated = await (this.prisma as any).financeTransactionType.update({ where: { id }, data });
      await this.auditLog.log({
        userId: actorId, action: 'UPDATE', entity: 'FinanceTransactionType',
        entityId: id, changes: data, // the applied fields, never the raw body
      });
      return updated;
    } catch (err: any) {
      if (err?.code === 'P2002') throw new NotFoundException(`Transaction type "${data.name}" already exists`);
      throw err;
    }
  }

  // ─── Work History Event Types ───────────────────────────────────────────────
  // Populates the Event Type dropdown inside the Employee profile's
  // Contracts tab. Deactivating a type hides it from the dropdown but
  // keeps existing employee_work_history rows intact (value is a free
  // string on that table).

  async findWorkHistoryEventTypes(opts?: { includeInactive?: boolean }) {
    return (this.prisma as any).workHistoryEventTypeSetting.findMany({
      where: opts?.includeInactive ? {} : { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });
  }

  async createWorkHistoryEventType(
    dto: { value: string; label: string; sortOrder?: number; isActive?: boolean },
    actorId?: string,
  ) {
    // Phase 7A (E3): typed body (a wrong type was a 500).
    guardString(dto?.value, 'value', { max: 64 });
    guardString(dto.label, 'label', { max: 120 });
    guardInt(dto.sortOrder, 'sortOrder', { optional: true, min: -100000, max: 100000 });
    guardBoolean(dto.isActive, 'isActive', { optional: true });
    const value = (dto.value ?? '').trim();
    const label = (dto.label ?? '').trim();
    if (!value) throw new NotFoundException('Value is required');
    if (!label) throw new NotFoundException('Label is required');
    try {
      const created = await (this.prisma as any).workHistoryEventTypeSetting.create({
        data: {
          value,
          label,
          sortOrder: dto.sortOrder ?? 100,
          isActive: dto.isActive ?? true,
        },
      });
      await this.auditLog.log({
        userId: actorId, action: 'CREATE', entity: 'WorkHistoryEventType',
        entityId: created.id, changes: { value, label },
      });
      return created;
    } catch (err: any) {
      if (err?.code === 'P2002') throw new NotFoundException(`Event type "${value}" already exists`);
      throw err;
    }
  }

  async updateWorkHistoryEventType(
    id: string,
    dto: { value?: string; label?: string; sortOrder?: number; isActive?: boolean },
    actorId?: string,
  ) {
    // Phase 7A (E3): typed body (a wrong type was a 500).
    guardString(dto?.value, 'value', { optional: true, max: 64, nonEmpty: true });
    guardString(dto?.label, 'label', { optional: true, max: 120, nonEmpty: true });
    guardInt(dto?.sortOrder, 'sortOrder', { optional: true, min: -100000, max: 100000 });
    guardBoolean(dto?.isActive, 'isActive', { optional: true });
    const existing = await (this.prisma as any).workHistoryEventTypeSetting.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Event type not found');
    const data: any = {};
    if (dto.value !== undefined)     data.value = dto.value.trim();
    if (dto.label !== undefined)     data.label = dto.label.trim();
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined)  data.isActive = dto.isActive;
    try {
      const updated = await (this.prisma as any).workHistoryEventTypeSetting.update({ where: { id }, data });
      await this.auditLog.log({
        userId: actorId, action: 'UPDATE', entity: 'WorkHistoryEventType',
        entityId: id, changes: data, // the applied fields, never the raw body
      });
      return updated;
    } catch (err: any) {
      if (err?.code === 'P2002') throw new NotFoundException(`Event type "${data.value}" already exists`);
      throw err;
    }
  }

  async deleteWorkHistoryEventType(id: string, actorId?: string) {
    const existing = await (this.prisma as any).workHistoryEventTypeSetting.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Event type not found');
    await (this.prisma as any).workHistoryEventTypeSetting.update({
      where: { id }, data: { isActive: false },
    });
    await this.auditLog.log({
      userId: actorId, action: 'DELETE', entity: 'WorkHistoryEventType',
      entityId: id, changes: { value: existing.value, label: existing.label },
    });
    return { message: 'Event type deactivated' };
  }

  async deleteTransactionType(id: string, actorId?: string) {
    const existing = await (this.prisma as any).financeTransactionType.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Transaction type not found');
    // Soft delete — deactivate so existing financial_records keep
    // rendering the label without reintroducing it to the dropdown.
    await (this.prisma as any).financeTransactionType.update({ where: { id }, data: { isActive: false } });
    await this.auditLog.log({
      userId: actorId, action: 'DELETE', entity: 'FinanceTransactionType',
      entityId: id, changes: { name: existing.name },
    });
    return { message: 'Transaction type deactivated' };
  }

  // ─── Document Types ──────────────────────────────────────────────────────────
  async findDocumentTypes() {
    return this.prisma.documentType.findMany({
      where: { isActive: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { documents: true } } },
    });
  }

  async findDocumentType(id: string) {
    const dt = await this.prisma.documentType.findUnique({
      where: { id },
      include: { _count: { select: { documents: true } } },
    });
    if (!dt) throw new NotFoundException('Document type not found');
    return dt;
  }

  /** Phase 5 (BD-37): canonical per-type override ([] = inherit), or a 400 with the reason. */
  private reminderOverride(input: number[] | null | undefined): number[] | undefined {
    if (input === undefined) return undefined;
    if (input === null || (Array.isArray(input) && input.length === 0)) return [];
    const v = validateReminderDays(input);
    if (v.ok !== true) throw reminderDaysInvalid((v as { error: string }).error);
    return v.days;
  }

  async createDocumentType(dto: CreateDocumentTypeDto, actorId?: string) {
    const expiryReminderDays = this.reminderOverride(dto.expiryReminderDays);
    const dt = await this.prisma.documentType.create({ data: { ...dto, expiryReminderDays: expiryReminderDays ?? [], isActive: dto.isActive ?? true } });
    await this.auditLog.log({
      userId: actorId,
      action: 'CREATE',
      entity: 'DocumentType',
      entityId: dt.id,
      changes: { name: dt.name, category: dt.category, expiryReminderDays: dt.expiryReminderDays },
    });
    return dt;
  }

  async updateDocumentType(id: string, dto: Partial<CreateDocumentTypeDto>, actorId?: string) {
    const dt = await this.prisma.documentType.findUnique({ where: { id } });
    if (!dt) throw new NotFoundException('Document type not found');
    const expiryReminderDays = this.reminderOverride(dto.expiryReminderDays);
    const data: any = { ...dto };
    if (expiryReminderDays === undefined) delete data.expiryReminderDays; else data.expiryReminderDays = expiryReminderDays;
    const updated = await this.prisma.documentType.update({ where: { id }, data });
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'DocumentType',
      entityId: id,
      changes: {
        ...(dto as any),
        ...(expiryReminderDays !== undefined ? { expiryReminderDays: { from: dt.expiryReminderDays ?? [], to: expiryReminderDays } } : {}),
      },
    });
    return updated;
  }

  /** Phase 5 (BD-37): the global reminder intervals and where they come from. */
  async getGlobalReminderDays(): Promise<{ days: number[]; source: 'GLOBAL' | 'BUILTIN'; builtin: number[]; storedInvalid: boolean }> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: GLOBAL_REMINDER_DAYS_KEY }, select: { value: true } });
    const parsed = parseStoredReminderDays(row?.value);
    return {
      days: parsed ?? [...BUILTIN_REMINDER_DAYS],
      source: parsed ? 'GLOBAL' : 'BUILTIN',
      builtin: [...BUILTIN_REMINDER_DAYS],
      storedInvalid: !!row && !parsed,
    };
  }

  /** Phase 5 (BD-37/BD-48): set (validated) or reset (null) the global intervals; audited. */
  async setGlobalReminderDays(input: number[] | null, actorId?: string) {
    const before = await this.getGlobalReminderDays();
    if (input === null) {
      await this.prisma.systemSetting.deleteMany({ where: { key: GLOBAL_REMINDER_DAYS_KEY } });
    } else {
      const v = validateReminderDays(input);
      if (v.ok !== true) throw reminderDaysInvalid((v as { error: string }).error);
      const value = JSON.stringify(v.days);
      await this.prisma.systemSetting.upsert({
        where: { key: GLOBAL_REMINDER_DAYS_KEY },
        update: { value, updatedById: actorId ?? null },
        create: { key: GLOBAL_REMINDER_DAYS_KEY, value, description: 'Global document expiry reminder intervals (days before expiry, BD-37).', category: 'notifications', isPublic: false, updatedById: actorId ?? null },
      });
    }
    const after = await this.getGlobalReminderDays();
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'SystemSetting',
      entityId: GLOBAL_REMINDER_DAYS_KEY,
      changes: { expiryReminderDays: { from: before.source === 'GLOBAL' ? before.days : null, to: after.source === 'GLOBAL' ? after.days : null } },
    });
    return after;
  }

  async deleteDocumentType(id: string, actorId?: string) {
    const dt = await this.prisma.documentType.findUnique({ where: { id } });
    if (!dt) throw new NotFoundException('Document type not found');
    await this.prisma.documentType.update({ where: { id }, data: { isActive: false } });
    await this.auditLog.log({
      userId: actorId,
      action: 'DELETE',
      entity: 'DocumentType',
      entityId: id,
      changes: { name: dt.name },
    });
    return { message: 'Document type deactivated' };
  }

  // ─── Workflow Stages ─────────────────────────────────────────────────────────
  async findWorkflowStages() {
    const rows = await this.prisma.stageTemplate.findMany({ orderBy: { order: 'asc' } });
    return this.withRequirementRefs('STAGE_TEMPLATE', rows, 'requirementsDocuments');
  }

  async createWorkflowStage(dto: any, actorId?: string) {
    assertStageTemplateBody(dto, true);
    const maxOrder = await this.prisma.stageTemplate.aggregate({ _max: { order: true } });
    const nextOrder = (maxOrder._max.order ?? 0) + 1;
    const types = (await requestedTypes(this.prisma, dto?.requirementDocumentTypeIds, dto?.requirementsDocuments)) ?? [];
    const stage = await this.writeWithRequirements('STAGE_TEMPLATE', 'requirementsDocuments', types, actorId, (tx, names) => tx.stageTemplate.create({
      data: {
        name: dto.name,
        description: dto.description,
        color: dto.color ?? '#2563EB',
        order: nextOrder,
        category: dto.category ?? 'INITIAL',
        requirementsDocuments: names ?? [],
        requirementsActions: dto.requirementsActions ?? [],
        requirementsApprovals: dto.requirementsApprovals ?? [],
      },
    }));
    await this.auditLog.log({
      userId: actorId,
      action: 'CREATE',
      entity: 'StageTemplate',
      entityId: stage.id,
      changes: { name: stage.name },
    });
    return stage;
  }

  async updateWorkflowStage(id: string, dto: any, actorId?: string) {
    assertStageTemplateBody(dto, false);
    const stage = await this.prisma.stageTemplate.findUnique({ where: { id } });
    if (!stage) throw new NotFoundException('Workflow stage not found');
    // Phase 2 Package E (REV-048 / SEC-21): only the template's editable
    // scalar fields; never its id, timestamps or nested relation writes.
    const data: Record<string, any> = {};
    // Phase 6: required documents are written BY ID (requirementDocumentTypeIds;
    // names from older clients are resolved strictly), the name list kept in step.
    for (const k of ['name', 'description', 'color', 'category', 'isActive', 'order', 'requirementsActions', 'requirementsApprovals']) {
      if (dto && Object.prototype.hasOwnProperty.call(dto, k) && dto[k] !== undefined) data[k] = dto[k];
    }
    const types = await requestedTypes(this.prisma, dto?.requirementDocumentTypeIds, dto?.requirementsDocuments);
    const updated = await this.writeWithRequirements('STAGE_TEMPLATE', 'requirementsDocuments', types, actorId,
      (tx, names) => tx.stageTemplate.update({ where: { id }, data: { ...data, ...(names ? { requirementsDocuments: names } : {}) } }));
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'StageTemplate',
      entityId: id,
      // Phase 7A (E3): the applied fields, never the raw body.
      changes: { ...data, ...(types ? { requirementDocumentTypeIds: types.map((t) => t.id) } : {}) },
    });
    return updated;
  }

  async deleteWorkflowStage(id: string, actorId?: string) {
    const stage = await this.prisma.stageTemplate.findUnique({ where: { id } });
    if (!stage) throw new NotFoundException('Workflow stage not found');
    await this.prisma.stageTemplate.update({ where: { id }, data: { isActive: false } });
    await this.auditLog.log({
      userId: actorId,
      action: 'DELETE',
      entity: 'StageTemplate',
      entityId: id,
      changes: { name: stage.name },
    });
    return { message: 'Workflow stage deleted' };
  }

  async reorderWorkflowStages(orders: { id: string; order: number }[], actorId?: string) {
    // Phase 7A (E3): a non-array was a TypeError (500); a bad entry failed
    // after other rows had been updated (parallel, no transaction). Every
    // entry is checked first and the reorder is one transaction.
    if (!Array.isArray(orders)) {
      throw new ReminderBadRequest({ code: 'VALIDATION.ARRAY_EXPECTED', message: 'orders must be a list', params: { field: 'orders' } });
    }
    if (orders.length > 1000) {
      throw new ReminderBadRequest({ code: 'VALIDATION.MAX_VALUE', message: 'Too many entries', params: { field: 'orders', max: 1000 } });
    }
    for (const o of orders) {
      guardObject(o, 'orders');
      guardString((o as any).id, 'orders.id', { max: 64, nonEmpty: true });
      guardInt((o as any).order, 'orders.order', { min: 0, max: 100000 });
    }
    await this.prisma.$transaction(
      orders.map(({ id, order }) =>
        this.prisma.stageTemplate.update({ where: { id }, data: { order } }),
      ),
    );
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'StageTemplate',
      entityId: 'bulk',
      changes: { reorder: orders.map(({ id, order }) => ({ id, order })) },
    });
    return { message: 'Stages reordered' };
  }

  // ─── System Information ──────────────────────────────────────────────────────
  private readonly SYSTEM_INFO_KEYS = [
    'system.version',
    'system.organizationName',
    'system.contactEmail',
    'system.supportPhone',
    'system.address',
    'system.website',
    'system.lastUpdated',
  ];

  async getSystemInfo(): Promise<Record<string, string>> {
    const settings = await this.prisma.systemSetting.findMany({
      where: { category: 'system' },
    });
    const map: Record<string, string> = {};
    for (const key of this.SYSTEM_INFO_KEYS) {
      const found = settings.find((s) => s.key === key);
      map[key.replace('system.', '')] = found?.value ?? '';
    }
    return map;
  }

  async updateSystemInfo(data: Record<string, string>, userId: string): Promise<Record<string, string>> {
    // Phase 7A (E3): every value of a known key must be text (an object was a
    // 500 after earlier keys had been written); unknown keys stay ignored and
    // are no longer copied into the audit record.
    guardObject(data ?? {}, '(body)');
    const applied: Record<string, string> = {};
    for (const [field, value] of Object.entries(data ?? {})) {
      if (!this.SYSTEM_INFO_KEYS.includes(`system.${field}`)) continue;
      guardString(value, field, { max: 500 });
      applied[field] = value;
    }
    // Snapshot the current version BEFORE the upsert so we can detect a
    // delta and fire SYSTEM_VERSION_UPDATED to every active user. The
    // value lives in the same `system_settings` table the form writes
    // to; an unchanged version is a silent no-op.
    const prevVersionRow = await this.prisma.systemSetting.findUnique({
      where: { key: 'system.version' },
      select: { value: true },
    });
    const previousVersion = prevVersionRow?.value ?? null;

    for (const [field, value] of Object.entries(data)) {
      const key = `system.${field}`;
      if (!this.SYSTEM_INFO_KEYS.includes(key)) continue;
      await this.prisma.systemSetting.upsert({
        where: { key },
        update: { value, updatedById: userId },
        create: { key, value, updatedById: userId, description: field, category: 'system', isPublic: false },
      });
    }
    await this.auditLog.log({
      userId,
      action: 'UPDATE',
      entity: 'SystemInfo',
      entityId: 'system',
      changes: applied as any,
    });

    const nextVersion = typeof data.version === 'string' ? data.version.trim() : null;
    if (nextVersion && nextVersion !== (previousVersion ?? '').trim()) {
      const notifications = this.getNotifications();
      if (notifications) {
        const title = `New version available — v${nextVersion}`;
        const body = previousVersion
          ? `The platform has been upgraded from v${previousVersion} to v${nextVersion}. Refresh your browser to load the latest build.`
          : `The platform is now running v${nextVersion}. Refresh your browser to load the latest build.`;
        notifications.notifyAllUsers(
          undefined,
          NOTIF_EVENTS.SYSTEM_VERSION_UPDATED,
          title,
          body,
          'SYSTEM',
          nextVersion,
          {
            titleKey:   'events.systemVersionUpdated.title',
            messageKey: 'events.systemVersionUpdated.body',
            params:     { previousVersion, currentVersion: nextVersion, actorId: userId },
          },
          'NORMAL',
        ).catch(() => undefined);
      }
    }

    return this.getSystemInfo();
  }

  async getSystemStats(): Promise<Record<string, any>> {
    const [userCount, employeeCount, applicantCount, agencyCount] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.employee.count({ where: { deletedAt: null } }),
      this.prisma.applicant.count({ where: { deletedAt: null } }),
      this.prisma.agency.count({ where: { deletedAt: null } }),
    ]);
    return {
      totalUsers: userCount,
      totalEmployees: employeeCount,
      totalApplicants: applicantCount,
      totalAgencies: agencyCount,
      databaseStatus: 'Connected',
    };
  }

  // ─── Notification Rules ──────────────────────────────────────────────────────
  async findNotificationRules() {
    return this.prisma.notificationRule.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' } });
  }

  async createNotificationRule(dto: CreateNotificationRuleDto, actorId?: string) {
    const rule = await this.prisma.notificationRule.create({ data: { ...dto, isActive: dto.isActive ?? true } });
    await this.auditLog.log({
      userId: actorId,
      action: 'CREATE',
      entity: 'NotificationRule',
      entityId: rule.id,
      changes: { name: rule.name },
    });
    return rule;
  }

  async updateNotificationRule(id: string, dto: Partial<CreateNotificationRuleDto>, actorId?: string) {
    const rule = await this.prisma.notificationRule.findUnique({ where: { id } });
    if (!rule) throw new NotFoundException('Notification rule not found');
    const updated = await this.prisma.notificationRule.update({ where: { id }, data: dto });
    await this.auditLog.log({
      userId: actorId,
      action: 'UPDATE',
      entity: 'NotificationRule',
      entityId: id,
      changes: dto as any,
    });
    return updated;
  }

  async deleteNotificationRule(id: string, actorId?: string) {
    const rule = await this.prisma.notificationRule.findUnique({ where: { id } });
    if (!rule) throw new NotFoundException('Notification rule not found');
    await this.prisma.notificationRule.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.auditLog.log({
      userId: actorId,
      action: 'DELETE',
      entity: 'NotificationRule',
      entityId: id,
      changes: { name: rule.name },
    });
    return { message: 'Notification rule deleted' };
  }
}
