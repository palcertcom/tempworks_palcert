import { isDeepStrictEqual } from 'node:util';
import type { Tx } from './access';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException } from '@nestjs/common';
import type { Actor } from './access';

// A model delegate is not authority to mutate it. The payroll and finance services
// currently use ORM mutations; the other reviewed writers use parameterized
// SQL inside AoAccess. A payroll ticket is consumed by exactly one operation.
type Action = 'attendance:delete' | 'attendance:update' | 'attendance:create';
type Payroll = {
  user: Actor;
  permission: Action;
  record?: string;
  document?: string;
  ticket?: { employee: string; year: number; month: number };
};
export const request = new AsyncLocalStorage<Payroll>();
const rawScope = new AsyncLocalStorage<boolean>();
export const inAuthorizedWrite = <T>(work: () => Promise<T>) => rawScope.run(true, work);
const reject = (): never => {
  throw new ForbiddenException('AO_WRITE_NOT_ADMITTED');
};
function allowRaw(rawTables: Set<string>, operation: string, args: any) {
  if (!['$queryRaw', '$executeRaw'].includes(operation)) reject();
  const fragment = Array.isArray(args) ? args[0] : args;
  const sql = (typeof fragment === 'string' ? fragment : (fragment?.sql ?? fragment?.text ?? '')).trim();
  if (!sql || sql.includes(';')) reject();
  if (/^SELECT\s/i.test(sql)) return;
  const command = /^(INSERT INTO|DELETE FROM|UPDATE)\s+"?([a-z_]+)"?(?:\s|\()/.exec(sql);
  if (!rawScope.getStore() || !command || !rawTables.has(command[1] + ' ' + command[2])) reject();
}

export const financeScope = new AsyncLocalStorage<{
  actor: string;
  tenant: string;
  ids: string[];
  batch?: string;
}>();
const modelTicket = new AsyncLocalStorage<{ model: string; op: string; args: unknown; used: boolean }>();
export function calendarCommand(
  tx: Tx,
  name: 'appointment' | 'profileNoteReminder' | 'appointmentEvent' | 'profileNoteReminderEvent' | 'auditLog',
  op: 'create' | 'updateMany',
  args: any,
): Promise<any> {
  if (
    !rawScope.getStore() ||
    (op === 'updateMany' && name !== 'appointment' && name !== 'profileNoteReminder')
  )
    reject();
  return modelTicket.run(
    { model: name[0].toUpperCase() + name.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[name][op](args),
  );
}
// The platform settings adapter gives one scalar mutation to a known
// model. NO arbitrary model name, nested writes or unrestricted delete.
export const globalSetting = (key: string) =>
  [
    'MAX_LOGIN_ATTEMPTS',
    'SESSION_IDLE_TIMEOUT_MINUTES',
    'logs.retentionDays',
    'form.skills',
    'form.truckBrands',
    'form.transportTypes',
    'form.trailerTypes',
  ].includes(key);
export const systemKey = (key: string) =>
  /^system\.(version|organizationName|contactEmail|supportPhone|address|website|lastUpdated)$/.test(key);
export function settingCommand(
  tx: Tx,
  name:
    | 'financeTransactionType'
    | 'workHistoryEventTypeSetting'
    | 'documentType'
    | 'notificationRule'
    | 'systemSetting'
    | 'stageTemplate',
  op: 'create' | 'update' | 'upsert' | 'deleteMany',
  args: any,
) {
  if (!rawScope.getStore()) reject();
  const fields = {
    financeTransactionType: ['name', 'sortOrder', 'isActive'],
    workHistoryEventTypeSetting: ['value', 'label', 'sortOrder', 'isActive'],
    documentType: [
      'name',
      'category',
      'description',
      'required',
      'trackExpiry',
      'renewalPeriodDays',
      'isActive',
      'expiryReminderDays',
    ],
    notificationRule: [
      'name',
      'trigger',
      'entityType',
      'daysBeforeExpiry',
      'channels',
      'recipientRoles',
      'isActive',
      'deletedAt',
    ],
    stageTemplate: ['order'],
    systemSetting: ['key', 'value', 'category', 'description', 'isPublic', 'updatedById'],
  };
  if (name === 'systemSetting') {
    const key = args.where?.key;
    if (!key || Object.keys(args.where).length !== 1) reject();
    if (op === 'deleteMany') {
      if (key !== 'notifications.expiryReminderDays') reject();
    } else if (
      op !== 'upsert' ||
      args.create?.key !== key ||
      !(
        key === 'notifications.expiryReminderDays' ||
        key === 'contracts.documentTypeIds' ||
        key === 'system.documentDigestSchedule' ||
        globalSetting(key) ||
        systemKey(key) ||
        /^vehicle\.[a-zA-Z]+$/.test(key)
      ) ||
      'key' in args.update
    )
      reject();
  } else {
    if (op !== 'create' && op !== 'update') reject();
    if (op === 'update' && (!args.where?.id || typeof args.where.id !== 'string')) reject();
    if (name === 'stageTemplate' && op !== 'update') reject();
  }
  for (const data of op === 'upsert' ? [args.create, args.update] : op === 'deleteMany' ? [] : [args.data]) {
    if (!data || Object.keys(data).some((k) => !fields[name].includes(k))) reject();
    for (const value of Object.values(data)) {
      if (
        value != null &&
        typeof value === 'object' &&
        !(value instanceof Date) &&
        !(
          Array.isArray(value) &&
          value.every((v) => (name === 'documentType' ? Number.isInteger(v) : typeof v === 'string'))
        )
      )
        reject();
    }
  }
  return modelTicket.run(
    { model: name[0].toUpperCase() + name.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[name][op](args),
  );
}
// A write ticket binds a single validated source command, or a set of
// references to that same source. No nested relation mutations.
export function requirementCommand(
  tx: Tx,
  target: 'jobType' | 'jobAd' | 'stageTemplate' | 'documentRequirementRef',
  operation: 'create' | 'update' | 'createMany' | 'deleteMany',
  args: any,
) {
  if (!rawScope.getStore()) reject();
  if (target === 'documentRequirementRef') {
    if (operation === 'deleteMany') {
      if (!args.where?.sourceId || !args.where?.sourceKind || Object.keys(args.where).length !== 2) reject();
    } else if (operation !== 'createMany' || !args.data?.length) reject();
  } else {
    if (!['create', 'update'].includes(operation) || (operation === 'update' && !args.where?.id)) reject();
    if (target === 'jobAd' && !(operation === 'create' ? args.data.tenantId : args.where.tenantId)) reject();
    for (const v of Object.values(args.data)) {
      if (
        v !== null &&
        typeof v === 'object' &&
        !(v instanceof Date) &&
        !(Array.isArray(v) && v.every((s) => typeof s === 'string'))
      )
        reject();
    }
  }
  return modelTicket.run(
    {
      model: target[0].toUpperCase() + target.slice(1),
      op: operation,
      args: structuredClone(args),
      used: false,
    },
    async () => await (tx as any)[target][operation](args),
  );
}
export type FleetModel =
  | 'vehicle'
  | 'workshop'
  | 'maintenanceType'
  | 'vehicleDriverAssignment'
  | 'vehicleDocument'
  | 'maintenanceRecord'
  | 'maintenanceRecordSparePart'
  | 'maintenanceRecordAttachments';
export function fleetCommand(tx: Tx, model: FleetModel, op: 'create' | 'update' | 'deleteMany', args: any) {
  if (!rawScope.getStore()) reject();
  if (op === 'deleteMany') {
    if (
      model !== 'maintenanceRecordSparePart' ||
      typeof args.where?.maintenanceRecordId !== 'string' ||
      !args.where.maintenanceRecordId
    )
      reject();
  } else {
    if (op === 'update' && (!args.where?.id || typeof args.where.id !== 'string')) reject();
    if (
      ['vehicle', 'workshop', 'maintenanceRecord', 'vehicleDocument'].includes(model) &&
      !(op === 'create'
        ? args.data.tenantId
        : args.where.tenantId ||
          (model === 'vehicleDocument' && args.where.vehicleId && args.where.tenantId === null))
    )
      reject();
    for (const [k, v] of Object.entries(args.data)) {
      if (v == null || typeof v !== 'object' || v instanceof Date) continue;
      if (
        model === 'vehicle' &&
        k === 'customAttributes' &&
        !Array.isArray(v) &&
        Object.values(v).every((x) => typeof x === 'string')
      )
        continue;
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) continue;
      reject();
    }
  }
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}
function allowModel(model: string, op: string, a: any) {
  if (
    [
      'findMany',
      'findFirst',
      'findFirstOrThrow',
      'findUnique',
      'findUniqueOrThrow',
      'count',
      'aggregate',
      'groupBy',
    ].includes(op)
  )
    return;
  const ticket = modelTicket.getStore();
  if (ticket) {
    if (
      !rawScope.getStore() ||
      ticket.used ||
      ticket.model !== model ||
      ticket.op !== op ||
      !isDeepStrictEqual(ticket.args, a)
    )
      reject();
    ticket.used = true;
    return;
  }
  const finance = financeScope.getStore();
  if (finance && rawScope.getStore()) {
    const rows = Array.isArray(a.data) ? a.data : [a.data];
    if (!rows.length || !rows.every((r) => r?.tenantId === finance.tenant)) reject();
    if (
      model === 'FinancialBatch' &&
      op === 'create' &&
      !finance.batch &&
      a.data.actorId === finance.actor &&
      a.data.employeeCount === finance.ids.length
    ) {
      finance.batch = a.data.id;
      return;
    }
    if (!finance.batch) reject();
    if (
      model === 'FinancialRecord' &&
      op === 'createMany' &&
      rows.length === finance.ids.length &&
      rows.every(
        (r, i) =>
          r.batchId === finance.batch &&
          r.entityType === 'EMPLOYEE' &&
          r.entityId === finance.ids[i] &&
          r.createdById === finance.actor,
      )
    )
      return;
    if (
      model === 'AuditLog' &&
      ['create', 'createMany'].includes(op) &&
      rows.every(
        (r) =>
          r.userId === finance.actor &&
          r.changes?.batchId === finance.batch &&
          ['FINANCIAL_RECORD_CREATED', 'FINANCIAL_BATCH_COMMITTED'].includes(r.action),
      )
    )
      return;
    reject();
  }
  const ctx = request.getStore();
  if (!ctx) reject();
  const user = ctx.user;
  if (
    model === 'AuditLog' &&
    op === 'create' &&
    a.data.userId === user.id &&
    /^ATTENDANCE_/.test(a.data.action)
  ) {
    if (a.data.tenantId && a.data.tenantId !== user.tenantId) reject();
    a.data.tenantId = user.tenantId;
    return;
  }
  const key = ctx.ticket;
  delete ctx.ticket;
  if (!key) reject();
  if (
    model === 'Document' &&
    op === 'update' &&
    ctx.document &&
    a.where.id === ctx.document &&
    ctx.permission === 'attendance:update' &&
    a.data.deletedAt instanceof Date &&
    a.data.deletedBy === user.id &&
    Object.keys(a.data).length === 2
  )
    return;
  if (model !== 'AttendanceRecord') reject();
  const matches = (date: Date) =>
    date instanceof Date && date.getUTCFullYear() === key.year && date.getUTCMonth() + 1 === key.month;
  if (op === 'upsert' && ctx.permission === 'attendance:create') {
    const pair = a.where.employeeId_date;
    if (
      !pair ||
      pair.employeeId !== key.employee ||
      !matches(pair.date) ||
      a.create.employeeId !== key.employee ||
      a.create.date?.getTime() !== pair.date.getTime() ||
      a.create.createdById !== user.id ||
      a.create.tenantId !== user.tenantId ||
      a.update.updatedById !== user.id
    )
      reject();
  } else if (op === 'updateMany' && ctx.permission === 'attendance:update') {
    if (
      !ctx.record ||
      a.where.id !== ctx.record ||
      a.where.employeeId !== key.employee ||
      !matches(a.where.date) ||
      a.data.updatedById !== user.id
    )
      reject();
  } else if (op === 'deleteMany' && ctx.permission !== 'attendance:create') {
    if (a.where.employeeId !== key.employee) reject();
    if (ctx.record) {
      if (a.where.id !== ctx.record) reject();
    } else if (
      ctx.permission !== 'attendance:delete' ||
      a.where.date?.gte?.getTime() !== Date.UTC(key.year, key.month - 1, 1) ||
      a.where.date?.lt?.getTime() !== Date.UTC(key.year, key.month, 1)
    )
      reject();
    return;
  } else reject();
  const allowed = [
    'status',
    'checkIn',
    'checkOut',
    'breakIn',
    'breakOut',
    'interruptionIn',
    'interruptionOut',
    'interruptionStatus',
    'workingHours',
    'notes',
    'updatedAt',
    'updatedById',
  ];
  if (Object.keys(a.update ?? a.data).some((k) => !allowed.includes(k))) reject();
  if (
    a.create &&
    Object.keys(a.create).some(
      (k) => ![...allowed, 'id', 'employeeId', 'date', 'createdById', 'tenantId'].includes(k),
    )
  )
    reject();
}
export function fenced(db: any, rawTables = new Set(['INSERT INTO profile_notes'])) {
  return db.$extends({
    name: 'ao-reviewed-writes',
    query: {
      $allOperations({ model, operation, args, query }: any) {
        if (model) allowModel(model, operation, args);
        else allowRaw(rawTables, operation, args);
        return query(args);
      },
    },
  });
}

// The enclosing route locks the report and checks the requested grant.
// Only scalar report data or children of that exact report can be written.
export function reportCommand(
  tx: Tx,
  id: string,
  tenant: string,
  model: 'report' | 'reportShare' | 'reportColumn' | 'reportFilter' | 'reportSorting',
  op: 'create' | 'update' | 'createMany' | 'deleteMany' | 'upsert',
  args: any,
) {
  if (!rawScope.getStore() || !id || !tenant) reject();
  if (model === 'report') {
    if (
      op === 'create'
        ? args.data.id !== id || args.data.tenantId !== tenant
        : op !== 'update' ||
          args.where.id !== id ||
          args.where.tenantId !== tenant ||
          'tenantId' in args.data ||
          'id' in args.data
    )
      reject();
  } else if (model === 'reportShare') {
    const key = args.where.reportId_userId;
    if (
      op === 'upsert'
        ? key?.reportId !== id ||
          !key.userId ||
          args.create.reportId !== id ||
          args.create.userId !== key.userId ||
          'reportId' in args.update ||
          'userId' in args.update
        : op !== 'deleteMany' || args.where.reportId !== id || !args.where.userId
    )
      reject();
  } else if (
    op === 'createMany'
      ? !args.data.length || args.data.some((d: any) => d.reportId !== id)
      : op !== 'deleteMany' || args.where.reportId !== id
  )
    reject();
  const rows = op === 'upsert' ? [args.create, args.update] : op === 'deleteMany' ? [] : [].concat(args.data);
  for (const row of rows)
    for (const v of Object.values(row))
      if (v != null && typeof v === 'object' && !(v instanceof Date)) reject();
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

export function historyCommand(
  tx: Tx,
  model:
    | 'employeeWorkHistory'
    | 'employeeWorkHistoryAttachment'
    | 'profileNoteAttachment'
    | 'privateProfileNoteAttachments',
  op: 'create' | 'update',
  args: any,
) {
  if (!rawScope.getStore()) reject();
  const parent = {
    employeeWorkHistory: 'employeeId',
    employeeWorkHistoryAttachment: 'workHistoryId',
    profileNoteAttachment: 'noteId',
    privateProfileNoteAttachments: 'noteId',
  }[model];
  const key = op === 'create' ? args.data : args.where;
  if (
    !key?.[parent] ||
    (op === 'update' && (!key.id || key.deletedAt !== null || parent in args.data || 'tenantId' in args.data))
  )
    reject();
  if (model !== 'profileNoteAttachment' && !key.tenantId) reject();
  for (const v of Object.values(args.data))
    if (v != null && typeof v === 'object' && !(v instanceof Date)) reject();
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

// One-shot capabilities for the document lifecycle. Never admit relations,
// nested writes, unscoped mutations, or changes to document ownership.
export function documentCommand(
  tx: Tx,
  tenant: string,
  id: string,
  model: 'document' | 'documentTypePermission' | 'complianceAlert',
  op: 'create' | 'update' | 'updateMany' | 'upsert',
  args: any,
) {
  if (!rawScope.getStore() || !id || !tenant) reject();
  const { data, where } = args;
  if (model === 'documentTypePermission') {
    const k = where?.documentTypeId_roleId;
    if (
      op !== 'upsert' ||
      !k?.roleId ||
      k.documentTypeId !== id ||
      args.create.documentTypeId !== id ||
      args.create.roleId !== k.roleId ||
      Object.keys(args.update).some(
        (s) => !['canView', 'canEdit', 'canUpload', 'canDelete', 'canRenew'].includes(s),
      )
    )
      reject();
  } else if (model === 'document') {
    if (op === 'create') {
      if (
        data.id !== id ||
        data.tenantId !== tenant ||
        !data.entityId ||
        !data.entityType ||
        !data.uploadedById ||
        data.status !== 'PENDING'
      )
        reject();
    } else if (
      op !== 'update' ||
      where.id !== id ||
      (where.tenantId !== tenant && !(where.tenantId === null && where.entityType && where.entityId)) ||
      where.deletedAt !== null ||
      Object.keys(data).some((k) =>
        ['id', 'tenantId', 'entityId', 'entityType', 'fileUrl', 'uploadedById', 'renewedFromId'].includes(k),
      )
    )
      reject();
  } else {
    const key = op === 'create' ? data : where;
    if (
      !['create', 'update', 'updateMany'].includes(op) ||
      key.documentId !== id ||
      (key.tenantId !== tenant && !(key.tenantId === null && (op === 'updateMany' || op === 'update'))) ||
      !key.entityId ||
      !key.entityType
    )
      reject();
  }
  for (const d of op === 'upsert' ? [args.create, args.update] : [data])
    for (const v of Object.values(d))
      if (v != null && typeof v === 'object' && !(v instanceof Date)) reject();
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

export function moneyCommand(
  tx: Tx,
  u: { id: string; tenantId: string },
  record: string,
  model: 'financialRecord' | 'financialRecordDeduction' | 'financialRecordAttachment',
  op: 'create' | 'update' | 'delete',
  args: any,
) {
  if (!rawScope.getStore() || !record || !u.tenantId) reject();
  const key = op === 'create' ? args.data : args.where;
  if (
    (key.tenantId !== u.tenantId &&
      !(op === 'delete' && model === 'financialRecordDeduction' && key.tenantId === null) &&
      !(
        op === 'update' &&
        model === 'financialRecordAttachment' &&
        key.tenantId === null &&
        args.data.deletedAt instanceof Date &&
        args.data.deletedBy === u.id
      )) ||
    !key.id ||
    (model === 'financialRecord' ? key.id !== record : key.financialRecordId !== record)
  )
    reject();
  if (
    op === 'create' &&
    (model === 'financialRecordAttachment' ? key.uploadedById : key.createdById) !== u.id
  )
    reject();
  if (op === 'delete' && model !== 'financialRecordDeduction') reject();
  if (
    op === 'update' &&
    (key.deletedAt !== null ||
      Object.keys(args.data).some((k) =>
        [
          'id',
          'financialRecordId',
          'tenantId',
          'entityId',
          'entityType',
          'applicantId',
          'createdById',
          'stageAtCreation',
        ].includes(k),
      ))
  )
    reject();
  for (const v of Object.values(args.data ?? {}))
    if (v != null && typeof v === 'object' && !(v instanceof Date)) reject();
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

export function permitCommand(
  tx: Tx,
  tenant: string,
  model: 'workPermit' | 'visa',
  op: 'create' | 'update',
  args: any,
) {
  const key = op === 'create' ? args.data : args.where;
  if (
    !rawScope.getStore() ||
    !tenant ||
    !key.id ||
    (key.tenantId !== tenant && !(op === 'update' && key.tenantId === null)) ||
    (model === 'visa'
      ? !key.entityId || !['EMPLOYEE', 'APPLICANT'].includes(key.entityType)
      : !key.employeeId)
  )
    reject();
  for (const [name, v] of Object.entries(args.data)) {
    if (op === 'update' && ['entityType', 'entityId', 'employeeId', 'tenantId', 'id'].includes(name))
      reject();
    if (v != null && typeof v === 'object' && !(v instanceof Date)) reject();
  }
  return modelTicket.run(
    { model: model === 'visa' ? 'Visa' : 'WorkPermit', op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

export function agencyCommand(tx: Tx, tenant: string, op: 'create' | 'update', args: any) {
  if (!rawScope.getStore() || !tenant) reject();
  const fields =
    'name country contactPerson contactFirstName contactMiddleName contactLastName email phone whatsapp website addressLine1 addressLine2 city stateRegion postalCode status notes maxUsersPerAgency logoUrl deletedAt deletedBy'.split(
      ' ',
    );
  if (op === 'create') {
    if (args.data.tenantId !== tenant || !args.data.id) reject();
    fields.push('tenantId', 'id');
  } else if (!args.where.id || args.where.tenantId !== tenant || args.where.deletedAt !== null) reject();
  for (const [k, v] of Object.entries(args.data)) {
    if (!fields.includes(k) || (v != null && typeof v === 'object' && !(v instanceof Date))) reject();
  }
  return modelTicket.run(
    { model: 'Agency', op, args: structuredClone(args), used: false },
    async () => await (tx.agency as any)[op](args),
  );
}

export function applicantCommand(
  tx: Tx,
  u: Actor,
  id: string,
  op: 'create' | 'update' | 'upsert',
  args: any,
) {
  if (!id || !u.tenantId || !rawScope.getStore()) reject();
  const finance = op === 'upsert';
  if (finance) {
    if (
      args.where.applicantId !== id ||
      args.create.applicantId !== id ||
      args.create.employeeId !== undefined
    )
      reject();
    for (const k of Object.keys(args.update))
      if (
        !'bankName accountHolder accountNumber sortCode iban bankAddress taxCode niNumber paymentMethod salaryAgreed currency notes'
          .split(' ')
          .includes(k)
      )
        reject();
  } else if (op === 'create') {
    if (args.data.id !== id || args.data.createdById !== u.id || args.data.tenantId !== u.tenantId) reject();
  } else if (
    args.where.id !== id ||
    args.where.deletedAt !== null ||
    (args.where.tenantId !== u.tenantId && !(args.where.tenantId === null && args.where.agencyId)) ||
    ['tenantId', 'id', 'createdById', 'source', 'leadNumber'].some((k) => k in args.data)
  )
    reject();
  for (const d of finance ? [args.create, args.update] : [args.data])
    for (const [key, v] of Object.entries(d)) {
      if (key !== 'applicationData' && v != null && typeof v === 'object' && !(v instanceof Date)) reject();
    }
  const model = finance ? 'ApplicantFinancialProfile' : 'Applicant';
  return modelTicket.run(
    { model, op, args: structuredClone(args), used: false },
    async () => await (finance ? tx.applicantFinancialProfile : (tx.applicant as any))[op](args),
  );
}

// Expose only the delegates used by the tenant service. Each mutation is
// bound to the locked tenant, subject and exact arguments on this transaction.
export function tenantCommands(tx: Tx, actor: string, tenant: string, target?: string, membership?: string) {
  if (!rawScope.getStore() || !actor || !tenant) reject();
  const allowed = {
    tenant: ['name', 'slug', 'customDomain', 'region', 'status', 'planId', 'branding'],
    tenantMembership: ['userId', 'tenantId', 'status', 'invitedBy', 'joinedAt'],
    membershipRole: ['membershipId', 'roleId'],
    platformAuditLog: ['actorId', 'tenantId', 'action', 'reason', 'target', 'ip', 'userAgent'],
  };
  let audited = false;
  const view = new Proxy(tx as any, {
    get(db, name: string) {
      if (!Object.prototype.hasOwnProperty.call(allowed, name)) {
        const v = db[name];
        return typeof v === 'function' ? v.bind(db) : v;
      }
      return new Proxy(db[name], {
        get(delegate, op: string) {
          if (!['create', 'update', 'deleteMany'].includes(op)) {
            const v = delegate[op];
            return typeof v === 'function' ? v.bind(delegate) : v;
          }
          return async (args: any) => {
            const data = args.data ?? {},
              w = args.where ?? {};
            if (Object.keys(data).some((k) => !allowed[name].includes(k))) reject();
            if (name === 'tenant') {
              if (target || !['create', 'update'].includes(op) || (op === 'update' && w.id !== tenant))
                reject();
              if (op === 'create') args = { ...args, data: { ...data, id: tenant } };
            } else if (name === 'tenantMembership') {
              if (
                !target ||
                (op === 'create'
                  ? membership ||
                    data.userId !== target ||
                    data.tenantId !== tenant ||
                    data.invitedBy !== actor
                  : op !== 'update' ||
                    !membership ||
                    w.id !== membership ||
                    Object.keys(data).some((k) => !['status', 'joinedAt'].includes(k)))
              )
                reject();
            } else if (name === 'membershipRole') {
              if (
                !target ||
                !membership ||
                (op === 'create'
                  ? data.membershipId !== membership
                  : op !== 'deleteMany' || w.membershipId !== membership)
              )
                reject();
            } else if (op !== 'create' || data.actorId !== actor || data.tenantId !== tenant) reject();
            const result = await modelTicket.run(
              { model: name[0].toUpperCase() + name.slice(1), op, args: structuredClone(args), used: false },
              async () => await delegate[op](args),
            );
            if (name === 'platformAuditLog') audited = true;
            return result;
          };
        },
      });
    },
  });
  return {
    client: {
      tenant: view.tenant,
      tenantMembership: view.tenantMembership,
      platformAuditLog: view.platformAuditLog,
      $transaction: (work: any) => work(view),
    },
    audited: () => audited,
  };
}

export function roleCommands(tx: Tx, actor: string, id: string, creating: boolean) {
  if (!rawScope.getStore() || !actor || !id) reject();
  const view = new Proxy(tx as any, {
    get(db, name: string) {
      if (name === '$executeRaw')
        return (query: any, ...args: any[]) => {
          if (query?.length === 1 && query[0] === "SET LOCAL lock_timeout = '15s'" && !args.length)
            return tx.$executeRaw`SELECT set_config('lock_timeout','15s',true)`;
          return db.$executeRaw(query, ...args);
        };
      if (!['role', 'rolePermission', 'rolePermissionChange'].includes(name)) {
        const v = db[name];
        return typeof v === 'function' ? v.bind(db) : v;
      }
      return new Proxy(db[name], {
        get(delegate, op: string) {
          if (!['create', 'update', 'createMany', 'deleteMany'].includes(op)) {
            const v = delegate[op];
            return typeof v === 'function' ? v.bind(delegate) : v;
          }
          return async (args: any) => {
            if (name === 'role') {
              if (creating ? op !== 'create' : op !== 'update' || args.where?.id !== id) reject();
              if (
                Object.keys(args.data).some(
                  (k) => !['name', 'description', 'deletedAt', 'deletedBy'].includes(k),
                )
              )
                reject();
              if (creating) args = { ...args, data: { ...args.data, id } };
            } else if (op === 'deleteMany') {
              if (
                name !== 'rolePermission' ||
                args.where?.roleId !== id ||
                !Array.isArray(args.where.permissionId?.in)
              )
                reject();
            } else if (
              op !== 'createMany' ||
              !Array.isArray(args.data) ||
              args.data.some(
                (r: any) =>
                  r.roleId !== id ||
                  !r.permissionId ||
                  (name === 'rolePermissionChange' && r.actorId !== actor),
              )
            )
              reject();
            return modelTicket.run(
              { model: name[0].toUpperCase() + name.slice(1), op, args: structuredClone(args), used: false },
              async () => await delegate[op](args),
            );
          };
        },
      });
    },
  });
  return { role: view.role, permission: view.permission, $transaction: (work: any) => work(view) };
}

export function recoveryCommands(tx: Tx, id: string, action: string, tokenId?: string) {
  if (!rawScope.getStore() || !id) reject();
  const target = action === 'activate' || action === 'resend' || action === 'link' ? 'activationToken' : 'passwordResetToken';
  const issuing = action === 'resend' || action === 'admin' || action === 'forgot' || action === 'link';
  let consumed = false,
    changed = false;
  const execute = async (name: string, op: string, args: any) =>
    modelTicket.run(
      { model: name[0].toUpperCase() + name.slice(1), op, args: structuredClone(args), used: false },
      async () => await (tx as any)[name][op](args),
    );
  const client: any = {
    $transaction: (work: any) => work(client),
    $queryRaw: tx.$queryRaw.bind(tx),
    $aoMemberships: (args: any) => (tx as any).$aoMemberships(args),
    tenantMembership: tx.tenantMembership,
    user: {
      findFirst: (args: any) => tx.user.findFirst(args),
      findUnique: (args: any) => tx.user.findUnique(args),
      updateMany: async (args: any) => {
        const d = args.data;
        if (issuing || !consumed || args.where.id !== id || args.where.deletedAt !== null) reject();
        if (changed) {
          if (
            action !== 'activate' ||
            !args.where.passwordHash ||
            !d.refreshToken ||
            Object.keys(d).some((k) => !['lastLoginAt', 'refreshToken'].includes(k))
          )
            reject();
        } else if (
          !d.passwordHash ||
          d.refreshToken !== null ||
          !(d.passwordChangedAt instanceof Date) ||
          Object.keys(d).some(
            (k) =>
              !['passwordHash', 'refreshToken', 'passwordChangedAt', 'passwordExpiresAt', 'status'].includes(
                k,
              ),
          ) ||
          (action === 'activate' ? d.status !== 'ACTIVE' : d.status !== undefined)
        )
          reject();
        changed = true;
        return execute('user', 'updateMany', args);
      },
    },
    twoFactorChallenge: {
      updateMany: (args: any) => {
        if (
          !changed ||
          args.where.userId !== id ||
          args.where.consumedAt !== null ||
          !(args.data.consumedAt instanceof Date)
        )
          reject();
        return execute('twoFactorChallenge', 'updateMany', args);
      },
    },
    [target]: {
      findFirst: (args: any) =>
        (tx as any)[target].findFirst({ ...args, where: { ...args.where, id: tokenId, userId: id } }),
      updateMany: async (args: any) => {
        if (
          args.where.usedAt !== null ||
          !(args.data.usedAt instanceof Date) ||
          Object.keys(args.data).length !== 1
        )
          reject();
        if (args.where.id) {
          if (issuing || !tokenId || args.where.id !== tokenId || !args.where.expiresAt?.gt || consumed)
            reject();
          args = { ...args, where: { ...args.where, userId: id } };
        } else if (args.where.userId !== id || (!issuing && !changed)) reject();
        const result = await execute(target, 'updateMany', args);
        if (args.where.id && result.count === 1) consumed = true;
        return result;
      },
      create: (args: any) => {
        if (
          !issuing ||
          args.data.userId !== id ||
          !/^[a-f0-9]{64}$/.test(args.data.token) ||
          Object.keys(args.data).some((k) => !['userId', 'token', 'expiresAt', 'type'].includes(k))
        )
          reject();
        return execute(target, 'create', args);
      },
    },
  };
  return client;
}

export function directoryCommand(
  tx: Tx,
  id: string,
  actor: string,
  tenant: string,
  model: 'user' | 'tenantMembership' | 'activationToken',
  op: 'create' | 'update',
  data: any,
) {
  if (!rawScope.getStore() || !id || !actor || !tenant) reject();
  if (model === 'user') {
    if (
      op === 'create'
        ? data.id !== id || data.createdById !== actor
        : ['id', 'createdById', 'userNumber', 'passwordHash'].some((k) => k in data)
    )
      reject();
    if (data.refreshToken != null) reject();
  } else if (
    op !== 'create' ||
    data.userId !== id ||
    (model === 'tenantMembership' && (data.tenantId !== tenant || data.invitedBy !== actor))
  )
    reject();
  if (Object.values(data).some((v) => v != null && typeof v === 'object' && !(v instanceof Date))) reject();
  const args = op === 'create' ? { data } : { where: { id, deletedAt: null }, data };
  return modelTicket.run(
    { model: model[0].toUpperCase() + model.slice(1), op, args: structuredClone(args), used: false },
    async () => await (tx as any)[model][op](args),
  );
}

export async function backupCommand(tx: Tx, op: 'create' | 'update' | 'delete', args: any, actorId: string) {
  if (!rawScope.getStore()) reject();
  const fields =
    'id fileName filePath fileSize backupType kind status notes errorMessage checksum verifyResult verifiedAt restoreTestedAt offsiteStatus offsiteLocation fileMissing metadata createdAt completedAt createdById'.split(
      ' ',
    );
  if (
    op !== 'create' &&
    (!args.where?.id || typeof args.where.id !== 'string' || Object.keys(args.where).length !== 1)
  )
    reject();
  if (op !== 'delete') {
    const d = args.data;
    if (!d || Object.keys(d).some((k) => !fields.includes(k))) reject();
    if (op === 'update' && ('id' in d || 'createdById' in d)) reject();
    if (op === 'create' && (!d.id || (d.createdById != null && d.createdById !== actorId))) reject();
  }
  if (Object.keys(args).some((k) => !['data', 'where'].includes(k))) reject();
  return modelTicket.run(
    { model: 'SystemBackup', op, args: structuredClone(args), used: false },
    async () => await (tx.systemBackup as any)[op](args),
  );
}
