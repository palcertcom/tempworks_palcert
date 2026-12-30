import {
  Controller,
  Post,
  Delete,
  Body,
  Query,
  Param,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PlatformOnly, PlatformAction } from '../auth/tenant-authority';
import { LockPeriodDto } from '../attendance/dto/attendance.dto';
import { takeAttendanceKeys, takeTenantLockKey } from '../attendance/payroll-lock.enforcement';
import { lockAttribution, tenantMayManage } from '../attendance/attendance-lock.policy';
import { Actor, AoAccess, Tx, owner } from './access';
import { audit, admins, exact, Fields, str, requireOne } from './options';
import { namedWrite } from './client';

const lockers = ['System Admin', 'Finance', 'HR Manager'];
type Period = { year: number; month: number; employeeId?: string | null; tenantId?: string | null };
async function hold(tx: Tx, u: Actor, row: Period) {
  const { year, month, employeeId } = row;
  if (employeeId) {
    const emp = await owner(tx, 'EMPLOYEE', employeeId, u.tenantId);
    if (!u.agencyIsSystem && emp.agencyId !== u.agencyId) throw new NotFoundException();
    await takeAttendanceKeys(tx, employeeId, u.tenantId, [{ year, month }], 'exclusive');
  } else await takeTenantLockKey(tx, u.tenantId, year, month);
}
async function record(tx: Tx, u: Actor, id: string, p: Period, action: string) {
  const changes = {
    year: p.year,
    month: p.month,
    employeeId: p.employeeId ?? null,
    scope: p.employeeId ? 'EMPLOYEE' : 'TENANT',
  };
  await namedWrite(
    'audit_logs',
    () =>
      tx.$executeRaw`INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes,"createdAt") VALUES(${randomUUID()},${u.id},${u.tenantId},${action},'AttendanceLockedPeriod',${id},${JSON.stringify(changes)}::jsonb,now())`,
  );
}
function boundary(value: unknown) {
  if (value == null) return null;
  const raw = str(value, 32);
  const date = new Date(raw);
  if (
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{3})?Z)?$/.test(raw) ||
    !Number.isFinite(+date) ||
    date.toISOString().slice(0, 10) !== raw.slice(0, 10)
  )
    throw new BadRequestException();
  return date;
}
@Controller()
export class LocksRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post('attendance/locked-periods')
  @Roles(...lockers)
  @RequirePermission('attendance:lock')
  lock(@CurrentUser() u: Actor, @Body() d: LockPeriodDto) {
    return this.access.run(
      u,
      true,
      'attendance:lock',
      async (tx) => {
        await hold(tx, u, d);
        const id = randomUUID();
        const count = await namedWrite(
          'insert-legacy-lock',
          () =>
            tx.$executeRaw`INSERT INTO attendance_locked_periods(id,"tenantId","employeeId",year,month,"lockedById",reason) VALUES(${id},${u.tenantId},${d.employeeId ?? null},${d.year},${d.month},${u.id},${d.reason ?? null}) ON CONFLICT DO NOTHING`,
        );
        if (count !== 1)
          throw new ConflictException({
            code: 'ATTENDANCE.PERIOD_ALREADY_LOCKED',
            message: 'Period already locked',
          });
        await record(tx, u, id, d, 'ATTENDANCE_PERIOD_LOCKED');
        const row = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT l.id,l.year,l.month,l."employeeId",l.reason,l."lockedAt",json_build_object('id',a.id,'firstName',a."firstName",'lastName',a."lastName") AS "lockedBy" FROM attendance_locked_periods l JOIN users a ON a.id=l."lockedById" WHERE l.id=${id} AND l."tenantId"=${u.tenantId}`,
        );
        return {
          ...row,
          manageable: true,
          scope: d.employeeId ? 'EMPLOYEE' : 'TENANT',
          attribution: 'TENANT',
        };
      },
      lockers,
      'ReadCommitted',
    );
  }
  @Delete('attendance/locked-periods/:id')
  @Roles(...lockers)
  @RequirePermission('attendance:lock')
  unlock(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      'attendance:lock',
      async (tx) => {
        const p = requireOne(
          await tx.$queryRaw<
            Period[]
          >`SELECT year,month,"employeeId","tenantId" FROM attendance_locked_periods WHERE id=${id} AND ("tenantId"=${u.tenantId} OR ("tenantId" IS NULL AND "employeeId" IS NOT NULL))`,
        );
        await hold(tx, u, p);
        const row = requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT year,month,"employeeId","tenantId" FROM attendance_locked_periods WHERE id=${id} FOR UPDATE`,
        );
        if (
          row.year !== p.year ||
          row.month !== p.month ||
          p.employeeId !== row.employeeId ||
          p.tenantId !== row.tenantId ||
          !tenantMayManage(lockAttribution(row, u.tenantId, row.employeeId ? u.tenantId : null, false))
        )
          throw new NotFoundException();
        const n = await namedWrite(
          'delete-legacy-lock',
          () =>
            tx.$executeRaw`DELETE FROM attendance_locked_periods WHERE id=${id} AND "tenantId" IS NOT DISTINCT FROM ${p.tenantId} AND "employeeId" IS NOT DISTINCT FROM ${p.employeeId}`,
        );
        if (n !== 1) throw new ConflictException();
        await record(tx, u, id, row, 'ATTENDANCE_PERIOD_UNLOCKED');
        return { message: 'Period unlocked' };
      },
      lockers,
      'ReadCommitted',
    );
  }
  @Delete('logs/:id')
  @Roles(...admins)
  @RequirePermission('logs:delete')
  one(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      'logs:delete',
      async (tx) => {
        const n = await namedWrite(
          'archive-log',
          () =>
            tx.$executeRaw`UPDATE audit_logs SET "deletedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
        );
        if (n !== 1) throw new NotFoundException();
        await audit(tx, u, 'ARCHIVE_LOG', id);
        return { message: 'Log entry deleted' };
      },
      admins,
    );
  }
  @Delete('logs')
  @Roles(...admins)
  @PlatformOnly('SUPER')
  @PlatformAction('SUPER')
  @RequirePermission('logs:delete')
  clear(@CurrentUser() u: Actor, @Query() d: Fields) {
    exact(d, 'fromDate toDate entity');
    const from = boundary(d.fromDate),
      to = boundary(d.toDate),
      entity = d.entity == null ? null : str(d.entity);
    if (from && to && from > to) throw new BadRequestException();
    return this.access.run(
      u,
      true,
      'logs:delete',
      async (tx) => {
        const [superuser] = await tx.$queryRaw<
          any[]
        >`SELECT id FROM platform_admins WHERE "userId"=${u.id} AND level='SUPER' FOR SHARE`;
        if (!superuser) throw new ForbiddenException();
        const deleted = await namedWrite(
          'archive-log',
          () =>
            tx.$executeRaw`UPDATE audit_logs SET "deletedAt"=now() WHERE "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND (${entity}::text IS NULL OR entity=${entity}) AND (${from}::timestamp IS NULL OR "createdAt">=${from}) AND (${to}::timestamp IS NULL OR "createdAt"<=${to})`,
        );
        await audit(tx, u, 'ARCHIVE_LOGS', String(deleted));
        return { deleted, message: `${deleted} log entries deleted` };
      },
      admins,
    );
  }
}
