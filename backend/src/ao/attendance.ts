import { takeAttendanceKeys, LockMode } from '../attendance/payroll-lock.enforcement';
import { ConflictException } from '@nestjs/common';
import { parent } from './references';
import {
  Injectable,
  Controller,
  HttpCode,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';

import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';

import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';

import { AttendanceService } from '../attendance/attendance.service';
import { UpsertAttendanceDto } from '../attendance/dto/attendance.dto';
import { periodLockedError, lockStateUnavailableError } from '../attendance/payroll-lock.enforcement';
import { AoAdmission } from './admission';

import { actor, Actor, owner, Tx } from './access';

// Reuse the normal attendance
// validation, payroll key order, working-time calculation and audit.
@Injectable()
export class GuardedAttendance extends AttendanceService {
  constructor(
    private readonly aoDb: PrismaService,
    pilot: PilotPrismaAccessor,
    audit: TenantAuditLogService,
    private readonly admission: AoAdmission,
  ) {
    super(aoDb, pilot, audit);
  }
  // The default service takes payroll keys first. The independent AO builds
  // must lock the agency, owner and target rows before authorization and keys.
  protected override async guardedEmployeeWrite<T>(
    id: string,
    tenant: string | null,
    months: Array<{ year: number; month: number }>,
    caller: Actor,
    mode: LockMode,
    work: (tx: any) => Promise<T>,
  ): Promise<T> {
    const ctx = request.getStore();
    if (mode !== 'shared' || !ctx || ctx.user !== caller || months.length !== 1 || !tenant)
      throw new ForbiddenException();
    const { year, month } = months[0];
    return this.aoDb.$transaction(
      async (tx) => {
        await this.admission.guard(tx, true);
        const [isolation] = await tx.$queryRaw<
          any[]
        >`SELECT current_setting('transaction_isolation') AS mode`;
        if (isolation.mode !== 'read committed') throw lockStateUnavailableError();
        const [hint] = await tx.$queryRaw<any[]>`SELECT "agencyId" FROM employees WHERE id=${id}`;
        if (!hint) throw new NotFoundException();
        const agencies = [...new Set([hint.agencyId, caller.agencyId].filter(Boolean))].sort();
        for (const agency of agencies)
          await tx.$queryRaw`SELECT id FROM agencies WHERE id=${agency} FOR SHARE`;
        const current = await owner(tx, 'EMPLOYEE', id, tenant);
        if (current.agencyId !== hint.agencyId) throw new ConflictException();
        const first = new Date(Date.UTC(year, month - 1, 1)),
          next = new Date(Date.UTC(year, month, 1));
        await tx.$queryRaw`SELECT id FROM attendance_records WHERE "employeeId"=${id} AND date>=${first} AND date<${next} ORDER BY id FOR UPDATE`;
        if (ctx.document) await tx.$queryRaw`SELECT id FROM documents WHERE id=${ctx.document} FOR UPDATE`;
        await actor(tx, caller, ctx.permission, writers);
        await takeAttendanceKeys(tx, id, tenant, months, mode);
        const result = await work(tx);
        if (ctx.ticket) throw new ForbiddenException();
        await this.admission.guard(tx, true);
        return result;
      },
      { isolationLevel: 'ReadCommitted', maxWait: 10000, timeout: 30000 },
    );
  }
  protected override async assertEmployeeMonthUnlocked(
    tx: Tx,
    id: string,
    tenant: string,
    year: number,
    month: number,
    caller?: Actor,
  ) {
    await this.admission.guard(tx, true);
    const ctx = request.getStore();
    if (!ctx || (caller && caller.id !== ctx.user.id)) throw new ForbiddenException();
    const user = ctx.user;
    if (!user || tenant !== user.tenantId) throw new NotFoundException();
    const person = await owner(tx, 'EMPLOYEE', id, tenant);
    if (!user.agencyIsSystem && person.agencyId !== user.agencyId) throw new ForbiddenException();
    if (ctx.record) {
      const [record] = await tx.$queryRaw<any[]>`SELECT id FROM attendance_records WHERE id=${ctx.record}
      AND "employeeId"=${id} AND ("tenantId"=${tenant} OR "tenantId" IS NULL)
      AND extract(year FROM date)=${year} AND extract(month FROM date)=${month} FOR UPDATE`;
      if (!record) throw new NotFoundException();
      if (ctx.document) {
        const [doc] = await tx.$queryRaw<
          any[]
        >`SELECT id FROM documents WHERE id=${ctx.document} AND "deletedAt" IS NULL
       AND "entityType"='ATTENDANCE' AND "entityId"=${ctx.record} AND ("tenantId"=${tenant} OR "tenantId" IS NULL) FOR UPDATE`;
        if (!doc) throw new NotFoundException();
      }
    }
    const wrong = await tx.$queryRaw<any[]>`SELECT id FROM attendance_records WHERE "employeeId"=${id}
     AND "tenantId" IS NOT NULL AND "tenantId"<>${tenant}
     AND extract(year FROM date)=${year} AND extract(month FROM date)=${month} LIMIT 1 FOR SHARE`;
    if (wrong.length) throw new ForbiddenException();
    await actor(tx, user, ctx.permission, writers);
    await parent(tx, user, 'attendance_records.employeeId', id);
    await parent(tx, user, 'attendance_records.createdById', user.id);
    await parent(tx, user, 'attendance_records.updatedById', user.id);
    await super.assertEmployeeMonthUnlocked(tx, id, tenant, year, month);
    const locks = await tx.$queryRaw<{ scope: 'TENANT' | 'EMPLOYEE' }[]>`
    SELECT scope FROM attendance_period_locks WHERE year=${year} AND month=${month} AND "releasedAt" IS NULL
     AND (("employeeId"=${id} AND scope='EMPLOYEE') OR ("tenantId"=${tenant} AND scope='TENANT'))
     FOR SHARE`.catch(() => {
      throw lockStateUnavailableError();
    });
    if (locks.length) throw periodLockedError(year, month, locks[0].scope);
    ctx.ticket = { employee: id, year, month };
  }
}

// Bind the permission and target selected by the route. The shared service
// invokes its protected lock hook in each individual write transaction.
import { request } from './fence';
import {
  BulkApplyAttendanceDto,
  BulkUpsertAttendanceDto,
  UpdateAttendanceDto,
} from '../attendance/dto/attendance.dto';

const writers = ['System Admin', 'HR Manager'];

@Controller('attendance')
@Roles(...writers)
export class PayrollRoutes {
  constructor(private readonly service: GuardedAttendance) {}
  @Post()
  @RequirePermission('attendance:create')
  upsert(@CurrentUser() user: Actor, @Body() dto: UpsertAttendanceDto) {
    return request.run({ user, permission: 'attendance:create' }, () =>
      this.service.upsertRecord(dto, user.id, user),
    );
  }
  @Post('bulk')
  @RequirePermission('attendance:create')
  bulk(@CurrentUser() user: Actor, @Body() dto: BulkUpsertAttendanceDto) {
    return request.run({ user, permission: 'attendance:create' }, () =>
      this.service.bulkUpsert(dto, user.id, user),
    );
  }
  @Post('bulk-apply')
  @RequirePermission('attendance:create')
  apply(@CurrentUser() user: Actor, @Body() dto: BulkApplyAttendanceDto) {
    return request.run({ user, permission: 'attendance:create' }, () =>
      this.service.bulkApply(dto, user.id, user),
    );
  }
  @Patch(':id')
  @RequirePermission('attendance:update')
  update(@CurrentUser() user: Actor, @Param('id') id: string, @Body() dto: UpdateAttendanceDto) {
    return request.run({ user, permission: 'attendance:update', record: id }, () =>
      this.service.updateRecord(id, dto, user.id, user),
    );
  }
  @Post(':id/clear')
  @RequirePermission('attendance:update')
  @HttpCode(200)
  clear(@CurrentUser() user: Actor, @Param('id') id: string) {
    return request.run({ user, permission: 'attendance:update', record: id }, () =>
      this.service.deleteRecord(id, user.id, user),
    );
  }
  @Delete(':id')
  @RequirePermission('attendance:delete')
  remove(@CurrentUser() user: Actor, @Param('id') id: string) {
    return request.run({ user, permission: 'attendance:delete', record: id }, () =>
      this.service.deleteRecord(id, user.id, user),
    );
  }
  @Delete(':id/attachments/:documentId')
  @RequirePermission('attendance:update')
  attachment(@CurrentUser() user: Actor, @Param('id') id: string, @Param('documentId') document: string) {
    return request.run({ user, permission: 'attendance:update', record: id, document }, () =>
      this.service.deleteAttachment(id, document, user.id, user),
    );
  }
  @Delete('employees/:id/month/:year/:month')
  @RequirePermission('attendance:delete')
  reset(
    @CurrentUser() user: Actor,
    @Param('id') id: string,
    @Param('year') year: string,
    @Param('month') month: string,
  ) {
    return request.run({ user, permission: 'attendance:delete' }, () =>
      this.service.resetEmployeeMonth(id, Number(year), Number(month), user, user.id),
    );
  }
}
