import {
  Controller,
  Post,
  Delete,
  Body,
  Param,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction } from '../auth/tenant-authority';
import { RestoreDto } from '../recycle-bin/dto/restore.dto';
import { HardDeleteDto } from '../recycle-bin/dto/hard-delete.dto';
import { ENTITY_POLICIES } from '../recycle-bin/recycle-bin.service';
import { RESTORE_ORIGINAL_PERMISSION } from '../recycle-bin/restore.service';
import { PLATFORM_ONLY_HARD_DELETE } from '../recycle-bin/recycle-tenant-scope';
import { assertDestructiveOperationsAllowed } from '../common/destructive-operations-freeze';
import { guardEmployeeRecordRestore } from '../finance/finance-payroll-lock';
import { Actor, actor, AoAccess, Tx, owner } from './access';
import { requireOne, admins, str } from './options';
import { namedWrite } from './client';
import { references, otherParentKinds } from './references';
import { authorize } from './document-lifecycle';
import { locked } from './money-routes';
import { agencyLock } from './write-check';

const tables = {
  APPLICANT: 'applicants',
  EMPLOYEE: 'employees',
  DOCUMENT: 'documents',
  USER: 'users',
  AGENCY: 'agencies',
  JOB_AD: 'job_ads',
  REPORT: 'reports',
  NOTIFICATION: 'notifications',
  ROLE: 'roles',
  JOB_TYPE: 'job_types',
  DOCUMENT_TYPE: 'document_types',
  FINANCIAL_RECORD: 'financial_records',
  VEHICLE: 'vehicles',
  VEHICLE_DOCUMENT: 'vehicle_documents',
  MAINTENANCE_TYPE: 'maintenance_types',
  MAINTENANCE_RECORD: 'maintenance_records',
  WORKSHOP: 'workshops',
} as const;
type Kind = keyof typeof tables;
const globals = new Set(['ROLE', 'JOB_TYPE', 'DOCUMENT_TYPE', 'MAINTENANCE_TYPE']);
const simple = new Set(['VEHICLE', 'VEHICLE_DOCUMENT', 'MAINTENANCE_RECORD', 'MAINTENANCE_TYPE', 'WORKSHOP']);
const column = (key: string) => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new ConflictException();
  return Prisma.raw('"' + key + '"');
};
// Refuse implicit cascades, set-null side effects and application-only dependants.
async function leaf(tx: Tx, table: string, id: string) {
  const dependants = await tx.$queryRaw<
    { child: string; col: string; parents?: string[] }[]
  >`SELECT t.relname AS child,a.attname AS col
FROM pg_constraint f JOIN pg_class t ON t.oid=f.conrelid JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=ANY(f.conkey)
WHERE f.contype='f' AND f.confrelid=to_regclass(${table})`;
  for (const r of references()) if (r.parents.includes(table)) dependants.push(r);
  if (['employees', 'applicants', 'agencies', 'users'].includes(table))
    for (const child of ['financial_records', 'documents', 'visas', 'compliance_alerts', 'profile_notes'])
      dependants.push({ child, col: child === 'profile_notes' ? 'ownerId' : 'entityId' });
  if (table === 'employees') dependants.push({ child: 'attendance_locked_periods', col: 'employeeId' });
  for (const { child, col, parents } of dependants) {
    let field = col;
    let condition = Prisma.empty;
    if (parents && col.includes('/')) {
      const pair = col.split('/');
      if (pair.length !== 2) throw new ConflictException();
      const kind = column(pair[0]);
      field = pair[1];
      const other = otherParentKinds(table, parents);
      if (other.length)
        condition = Prisma.sql`AND (${kind} IS NULL OR ${kind}::text NOT IN (${Prisma.join(other)}))`;
    }
    const r = await tx.$queryRaw<any[]>(
      Prisma.sql`SELECT 1 FROM ${column(child)} WHERE ${column(field)}::text=${id} ${condition} LIMIT 1 FOR SHARE`,
    );
    if (r.length) throw new ConflictException('Related records must be retained');
  }
}
async function scope(tx: Tx, u: Actor, k: Kind, id: string, hard: boolean) {
  await actor(tx, u, RESTORE_ORIGINAL_PERMISSION[k], admins);
  const global = globals.has(k);
  if (global || (hard && PLATFORM_ONLY_HARD_DELETE.has(k))) {
    const [admin] = await tx.$queryRaw<
      any[]
    >`SELECT level FROM platform_admins WHERE "userId"=${u.id} FOR SHARE`;
    if (!admin || !(admin.level === 'SUPER' || (!hard && admin.level === 'OPERATOR')))
      throw new ForbiddenException();
  }
  const table = Prisma.raw(tables[k]);
  const tenant =
    global || k === 'USER'
      ? Prisma.empty
      : k === 'DOCUMENT' && !hard
        ? Prisma.sql`AND ("tenantId"=${u.tenantId} OR ("tenantId" IS NULL AND "deletedAt" IS NOT NULL))`
        : Prisma.sql`AND "tenantId"=${u.tenantId}`;
  const r = requireOne(
    await tx.$queryRaw<any[]>(Prisma.sql`SELECT * FROM ${table} WHERE id=${id} ${tenant} FOR UPDATE`),
  );
  if (!r.deletedAt) throw new ConflictException('Record is active');
  if (k === 'EMPLOYEE' || k === 'APPLICANT' || k === 'USER') {
    if (r.agencyId) await agencyLock(tx, u, r.agencyId);
    else if (k === 'USER' || !u.agencyIsSystem) throw new NotFoundException();
    if (!u.agencyIsSystem && r.agencyId !== u.agencyId) throw new NotFoundException();
    if (k === 'APPLICANT' && r.convertedToEmployeeId) throw new ConflictException('Converted candidate');
    if (k === 'USER') {
      requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM roles WHERE id=${r.roleId} AND "deletedAt" IS NULL FOR SHARE`,
      );
      const admin = await tx.$queryRaw<any[]>`SELECT id FROM platform_admins WHERE "userId"=${id} FOR SHARE`;
      if (admin.length || id === u.id) throw new ForbiddenException();
      const remote = await tx.$queryRaw<
        any[]
      >`SELECT id FROM tenant_memberships WHERE "userId"=${id} AND "tenantId"<>${u.tenantId} FOR SHARE`;
      if (remote.length) throw new ConflictException('Shared account');
    }
    if (
      !hard &&
      r.email &&
      (
        await tx.$queryRaw<any[]>(
          Prisma.sql`SELECT id FROM ${table} WHERE lower(email)=lower(${r.email}) AND "deletedAt" IS NULL LIMIT 1 FOR SHARE`,
        )
      ).length
    )
      throw new ConflictException();
  }
  if (k === 'AGENCY') {
    if (!u.agencyIsSystem || r.isDefault) throw new ForbiddenException();
    if (r.parentId) await agencyLock(tx, u, r.parentId);
  }
  if (k === 'ROLE' && r.isSystem) throw new ForbiddenException();
  if (
    !hard &&
    global &&
    (
      await tx.$queryRaw<any[]>(
        Prisma.sql`SELECT id FROM ${table} WHERE name=${r.name} AND "deletedAt" IS NULL LIMIT 1 FOR SHARE`,
      )
    ).length
  )
    throw new ConflictException();
  if (k === 'DOCUMENT') {
    await authorize(tx, u, r, hard ? 'hard-delete' : 'restore');
    if (hard && (r.archivedAt || r.fileUrl))
      throw new ConflictException('Use the retention-controlled archive for stored documents');
  }
  if (k === 'FINANCIAL_RECORD') {
    await locked(tx, u, id, true);
    if (r.entityType === 'EMPLOYEE') await guardEmployeeRecordRestore(tx, r.entityId, [id]);
  }
  if (k === 'VEHICLE_DOCUMENT' || k === 'MAINTENANCE_RECORD') {
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM vehicles WHERE id=${r.vehicleId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
    );
    if (r.workshopId)
      requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM workshops WHERE id=${r.workshopId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
      );
    if (hard && r.fileUrl) throw new ConflictException('Stored file retained');
  }
  if (k === 'NOTIFICATION' && r.userId !== u.id) throw new NotFoundException();
  if (k === 'REPORT' && r.createdById !== u.id) throw new NotFoundException();
  return r;
}
async function change(tx: Tx, u: Actor, k: Kind, id: string, hard: boolean) {
  const row = await scope(tx, u, k, id, hard),
    table = tables[k],
    target = Prisma.raw(table);
  if (hard) {
    assertDestructiveOperationsAllowed('permanent-delete');
    await leaf(tx, table, id);
  } else if (k === 'EMPLOYEE' && row.agencyId) await agencyLock(tx, u, row.agencyId);
  const extra =
    k === 'JOB_AD'
      ? Prisma.sql`,status='DRAFT'`
      : k === 'USER'
        ? Prisma.sql`,"refreshToken"=NULL`
        : Prisma.empty;
  const command = hard
    ? Prisma.sql`DELETE FROM ${target} WHERE id=${id} AND "deletedAt" IS NOT NULL`
    : Prisma.sql`UPDATE ${target} SET "deletedAt"=NULL,"deletedBy"=NULL ${simple.has(k) ? Prisma.empty : Prisma.sql`,"deletionReason"=NULL`} ${extra} WHERE id=${id} AND "deletedAt" IS NOT NULL`;
  const n = await namedWrite(hard ? `destroy-${table}` : `restore-${table}`, () => tx.$executeRaw(command));
  if (n !== 1) throw new ConflictException();
}
async function children(tx: Tx, u: Actor, k: Kind, id: string, counts: Record<string, number>) {
  const apply = async (child: Kind, rows: any[]) => {
    for (const r of rows) await change(tx, u, child, r.id, false);
    counts[tables[child]] = rows.length;
  };
  if (k === 'VEHICLE') {
    await apply(
      'VEHICLE_DOCUMENT',
      await tx.$queryRaw`SELECT id FROM vehicle_documents WHERE "vehicleId"=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NOT NULL ORDER BY id FOR UPDATE`,
    );
    await apply(
      'MAINTENANCE_RECORD',
      await tx.$queryRaw`SELECT id FROM maintenance_records WHERE "vehicleId"=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NOT NULL ORDER BY id FOR UPDATE`,
    );
  }
  if (k === 'EMPLOYEE' || k === 'APPLICANT') {
    await apply(
      'DOCUMENT',
      await tx.$queryRaw`SELECT id FROM documents WHERE "entityId"=${id} AND "entityType"::text=${k} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NOT NULL ORDER BY id FOR UPDATE`,
    );
    await apply(
      'FINANCIAL_RECORD',
      await tx.$queryRaw`SELECT id FROM financial_records WHERE "entityId"=${id} AND "entityType"::text=${k} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NOT NULL ORDER BY id FOR UPDATE`,
    );
  }
  if (['FINANCIAL_RECORD', 'EMPLOYEE', 'APPLICANT'].includes(k)) {
    const rows = await tx.$queryRaw<
      any[]
    >`SELECT a.id,a."financialRecordId" AS parent FROM financial_record_attachments a JOIN financial_records r ON r.id=a."financialRecordId" WHERE a."tenantId"=${u.tenantId} AND r."tenantId"=${u.tenantId} AND a."deletedAt" IS NOT NULL AND r."deletedAt" IS NULL AND ((${k}='FINANCIAL_RECORD' AND r.id=${id}) OR (r."entityId"=${id} AND r."entityType"::text=${k})) ORDER BY r.id,a.id FOR UPDATE OF r,a`;
    for (const r of rows) {
      await actor(tx, u, 'finance:delete', admins);
      const parent = await locked(tx, u, r.parent);
      if (parent.entityType === 'EMPLOYEE') await guardEmployeeRecordRestore(tx, parent.entityId, [r.parent]);
      await namedWrite(
        'restore-financial_record_attachments',
        () =>
          tx.$executeRaw`UPDATE financial_record_attachments SET "deletedAt"=NULL,"deletedBy"=NULL,"deletionReason"=NULL WHERE id=${r.id} AND "tenantId"=${u.tenantId} AND "financialRecordId"=${r.parent}`,
      );
    }
    counts.attachments = rows.length;
  }
}
@Controller('recycle-bin')
@Roles(...admins)
export class RecycleRoutes {
  constructor(private readonly access: AoAccess) {}
  private execute(u: Actor, type: string, id: string, d: RestoreDto, hard: boolean) {
    const k = type.toUpperCase() as Kind;
    if (
      !Object.prototype.hasOwnProperty.call(tables, k) ||
      !(hard ? ENTITY_POLICIES[k]?.canHardDelete : ENTITY_POLICIES[k]?.canRestore)
    )
      throw new ForbiddenException();
    const reason = d.reason ? str(d.reason, 500) : null;
    if (d.withRelated && !ENTITY_POLICIES[k].canRestoreWithRelated) throw new BadRequestException();
    return this.access.run(
      u,
      true,
      hard ? 'recycle-bin:delete' : 'recycle-bin:restore',
      async (tx) => {
        const counts: Record<string, number> = { [tables[k]]: 1 };
        await change(tx, u, k, id, hard);
        if (!hard && d.withRelated) await children(tx, u, k, id, counts);
        await namedWrite(
          'audit_logs',
          () =>
            tx.$executeRaw`INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes) VALUES(${randomUUID()},${u.id},${u.tenantId},${hard ? 'HARD_DELETE' : 'RESTORE'},${k},${id},${JSON.stringify({ reason, counts })}::jsonb)`,
        );
        return {
          success: true,
          entityType: k,
          id,
          ...(hard ? { deleted: counts } : { restored: counts, skipped: {} }),
          warnings: [],
        };
      },
      admins,
      'ReadCommitted',
    );
  }
  @Post(':entityType/:id/restore')
  @PlatformAction('OPERATOR')
  @RequirePermission('recycle-bin:restore')
  restore(
    @CurrentUser() u: Actor,
    @Param('entityType') type: string,
    @Param('id') id: string,
    @Body() d: RestoreDto,
  ) {
    return this.execute(u, type, id, d, false);
  }
  @Delete(':entityType/:id')
  @PlatformAction('SUPER')
  @RequirePermission('recycle-bin:delete')
  remove(
    @CurrentUser() u: Actor,
    @Param('entityType') type: string,
    @Param('id') id: string,
    @Body() d: HardDeleteDto,
  ) {
    return this.execute(u, type, id, d, true);
  }
}
