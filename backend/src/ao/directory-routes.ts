import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  ForbiddenException,
  Param,
  Patch,
  Post,
  HttpException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID, randomBytes } from 'node:crypto';
import { isEmail, validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { hash } from 'bcryptjs';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CreateUserDto } from '../users/dto/create-user.dto';
import { UpdateUserDto } from '../users/dto/update-user.dto';
import { EmailService } from '../email/email.service';
import { resolveNewUserAssignment } from '../users/new-user-assignment';
import {
  lockTenantMembers,
  isActiveTenantAdmin,
  assertTenantsKeepAdministrator,
} from '../tenants/tenant-admin-invariant';
import { Actor, AoAccess, Tx } from './access';
import { directoryCommand } from './fence';
import { admins, exact, Fields, requireOne, str, hr, audit } from './options';
import { namedWrite } from './client';
import { userTarget } from './account-routes';
const creators = ['System Admin', 'Agency Manager'];
async function nextNumber(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('ao-user-number',0))`;
  const rows = await tx.$queryRaw<any[]>`SELECT id,current FROM user_number_sequences ORDER BY id FOR UPDATE`;
  if (rows.length > 1) throw new ConflictException('Ambiguous user numbering');
  const [row] = await tx.$queryRaw<
    any[]
  >`SELECT max(substring("userNumber" from 2)::bigint) AS n FROM users WHERE "userNumber" ~ '^U[0-9]{1,10}$'`;
  const n = Math.max(Number(row.n ?? 0), rows[0]?.current ?? 0) + 1;
  if (n > 2147483647) throw new ConflictException();
  const changed = rows.length
    ? await namedWrite(
        'advance-user-number',
        () => tx.$executeRaw`UPDATE user_number_sequences SET current=${n} WHERE id=${rows[0].id}`,
      )
    : await namedWrite(
        'new-user-number',
        () => tx.$executeRaw`INSERT INTO user_number_sequences(current) VALUES(${n})`,
      );
  if (changed !== 1) throw new ConflictException();
  return 'U' + String(n).padStart(4, '0');
}
async function assignment(tx: Tx, u: Actor, roleId: string, agencyId: string, adding: boolean) {
  const a = await resolveNewUserAssignment(tx, { roleId, agencyId }, u);
  if (!a.agencyId || a.tenantId !== u.tenantId || (!u.agencyIsSystem && a.agencyId !== u.agencyId))
    throw new ForbiddenException();
  const role = requireOne(
    await tx.$queryRaw<any[]>`SELECT name FROM roles WHERE id=${a.roleId} AND "deletedAt" IS NULL FOR SHARE`,
  );
  if (u.role === 'Agency Manager' && (role.name !== 'Agency User' || agencyId !== u.agencyId))
    throw new ForbiddenException();
  const agency = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT "maxUsersPerAgency" AS maximum FROM agencies WHERE id=${a.agencyId} AND "tenantId"=${u.tenantId} AND status='ACTIVE' AND "deletedAt" IS NULL FOR UPDATE`,
  );
  if (
    adding &&
    (await tx.user.count({ where: { agencyId: a.agencyId, deletedAt: null } })) >= (agency.maximum ?? 10)
  )
    throw new ConflictException('Agency user limit reached');
  return { roleId: a.roleId, agencyId: a.agencyId };
}
async function safeUser(tx: Tx, id: string) {
  return tx.user.findFirstOrThrow({
    where: { id, deletedAt: null },
    select: {
      id: true,
      userNumber: true,
      email: true,
      firstName: true,
      middleName: true,
      lastName: true,
      phone: true,
      roleId: true,
      agencyId: true,
      status: true,
      approvalStatus: true,
      role: { select: { id: true, name: true } },
      agency: { select: { id: true, name: true } },
    },
  });
}
function normalized(d: any) {
  const data = { ...d };
  for (const k of ['firstName', 'lastName', 'roleId', 'status']) if (k in data) data[k] = str(data[k], 150);
  if ('email' in data) {
    data.email = str(data.email, 320).toLowerCase();
    if (!isEmail(data.email)) throw new BadRequestException();
  }
  for (const k of ['startDate', 'dateOfBirth']) if (data[k]) data[k] = new Date(data[k]);
  return data;
}
@Controller('users')
export class DirectoryRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private async createOne(u: Actor, d: CreateUserDto, bulk = false) {
    const { password, ...data } = normalized(d);
    const manager = u.role === 'Agency Manager';
    if (
      manager &&
      ((data.agencyId && data.agencyId !== u.agencyId) ||
        password ||
        (data.status && data.status !== 'PENDING'))
    )
      throw new ForbiddenException();
    if (!password && data.status === 'ACTIVE') throw new BadRequestException();
    if (
      password &&
      (Buffer.byteLength(password) > 72 ||
        !/[\p{Lu}\p{Lo}]/u.test(password) ||
        !/[\p{Ll}\p{Lo}]/u.test(password) ||
        !/\p{N}/u.test(password) ||
        !/[^\p{L}\p{N}]/u.test(password))
    )
      throw new BadRequestException('Password strength');
    const id = randomUUID(),
      status = data.status ?? (password ? 'ACTIVE' : 'PENDING');
    const token = !bulk && !password && status === 'PENDING' ? randomBytes(32).toString('hex') : null;
    const result = await this.access.run(
      u,
      true,
      'users:create',
      async (tx) => {
        await lockTenantMembers(tx, [u.tenantId]);
        const resolved = await assignment(tx, u, data.roleId, data.agencyId ?? u.agencyId, true);
        if (
          (await tx.$queryRaw<any[]>`SELECT id FROM users WHERE lower(email)=${data.email} FOR SHARE`).length
        )
          throw new ConflictException();
        await directoryCommand(tx, id, u.id, u.tenantId, 'user', 'create', {
          ...data,
          ...resolved,
          id,
          status,
          createdById: u.id,
          passwordHash: password ? await hash(password, 12) : '',
          userNumber: await nextNumber(tx),
          approvalStatus: manager ? 'PENDING_APPROVAL' : 'APPROVED',
          approvedById: manager ? null : u.id,
          approvedAt: manager ? null : new Date(),
        });
        await directoryCommand(tx, id, u.id, u.tenantId, 'tenantMembership', 'create', {
          userId: id,
          tenantId: u.tenantId,
          status: 'ACTIVE',
          invitedBy: u.id,
          joinedAt: new Date(),
        });
        if (token)
          await directoryCommand(tx, id, u.id, u.tenantId, 'activationToken', 'create', {
            userId: id,
            token,
            expiresAt: new Date(Date.now() + 3600000),
          });
        await audit(tx, u, bulk ? 'IMPORT_USER' : 'CREATE_USER', id);
        return safeUser(tx, id);
      },
      bulk ? hr : creators,
    );
    if (token)
      await this.modules
        .get(EmailService, { strict: false })
        .sendActivationEmail(
          data.email,
          data.firstName + ' ' + data.lastName,
          token,
          process.env.FRONTEND_URL || 'http://localhost:3000',
        )
        .catch(() => undefined);
    return result;
  }
  @Post()
  @Roles(...creators)
  @RequirePermission('users:create')
  create(@CurrentUser() u: Actor, @Body() d: CreateUserDto) {
    return this.createOne(u, d);
  }
  @Post('bulk-import')
  @Roles(...hr)
  @RequirePermission('users:create')
  async bulk(@CurrentUser() u: Actor, @Body() d: Fields) {
    exact(d, 'records');
    if (!Array.isArray(d.records) || !d.records.length || d.records.length > 500)
      throw new BadRequestException();
    const rows = [],
      errors = [];
    for (const [index, entry] of d.records.entries()) {
      const row = index + 1;
      try {
        if (
          !entry ||
          typeof entry !== 'object' ||
          Array.isArray(entry) ||
          entry.password !== undefined ||
          entry.status !== undefined
        )
          throw new BadRequestException();
        const { tenantId, ...rest } = entry;
        if (tenantId != null && tenantId !== u.tenantId) throw new ForbiddenException();
        const dto = plainToInstance(CreateUserDto, rest as object);
        if ((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length)
          throw new BadRequestException();
        const user = await this.createOne(u, dto, true);
        rows.push({ row, ok: true, userId: user.id });
      } catch (e) {
        if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
        rows.push({ row, ok: false, code: 'USER.IMPORT_ROW_FAILED' });
        errors.push('Invalid import row ' + row);
      }
    }
    return { rows, errors, failed: errors.length, success: rows.length - errors.length };
  }
  private change(u: Actor, id: string, d?: UpdateUserDto) {
    if (id === u.id) throw new ForbiddenException();
    return this.access.run(
      u,
      true,
      d ? 'users:update' : 'users:delete',
      async (tx) => {
        await lockTenantMembers(tx, [u.tenantId]);
        const t = await userTarget(tx, u, id);
        const current = await tx.user.findUniqueOrThrow({
          where: { id },
          select: { roleId: true, email: true, allowManagerEdit: true, passwordHash: true },
        });
        if (
          u.role !== 'System Admin' &&
          !u.agencyIsSystem &&
          t.approvalStatus === 'APPROVED' &&
          !current.allowManagerEdit
        )
          throw new ForbiddenException();
        const protectedAdmin = await isActiveTenantAdmin(tx, id, u.tenantId);
        const data = d ? normalized(d) : { deletedAt: new Date(), deletedBy: u.id };
        if (d) {
          if (!Object.keys(data).length || data.agencyId === null) throw new BadRequestException();
          if (data.status === 'ACTIVE' && (!current.passwordHash || t.approvalStatus !== 'APPROVED'))
            throw new ConflictException();
          if (data.roleId !== undefined || data.agencyId !== undefined)
            Object.assign(
              data,
              await assignment(
                tx,
                u,
                data.roleId ?? current.roleId,
                data.agencyId ?? t.agencyId,
                !!data.agencyId && data.agencyId !== t.agencyId,
              ),
            );
          if (
            data.email &&
            data.email !== current.email &&
            (
              await tx.$queryRaw<
                any[]
              >`SELECT id FROM users WHERE lower(email)=${data.email} AND id<>${id} FOR SHARE`
            ).length
          )
            throw new ConflictException();
        }
        if (
          !d ||
          (data.email && data.email !== current.email) ||
          data.status ||
          data.roleId ||
          data.agencyId
        ) {
          data.refreshToken = null;
          await namedWrite(
            'two_factor_challenges',
            () =>
              tx.$executeRaw`UPDATE two_factor_challenges SET "consumedAt"=now() WHERE "userId"=${id} AND "consumedAt" IS NULL`,
          );
          await namedWrite(
            'expire-activation',
            () =>
              tx.$executeRaw`UPDATE activation_tokens SET "usedAt"=now() WHERE "userId"=${id} AND "usedAt" IS NULL`,
          );
          await namedWrite(
            'expire-reset',
            () =>
              tx.$executeRaw`UPDATE password_reset_tokens SET "usedAt"=now() WHERE "userId"=${id} AND "usedAt" IS NULL`,
          );
        }
        await directoryCommand(tx, id, u.id, u.tenantId, 'user', 'update', data);
        if (protectedAdmin) await assertTenantsKeepAdministrator(tx, [u.tenantId]);
        await audit(tx, u, d ? 'UPDATE_USER' : 'DELETE_USER', id);
        return d ? safeUser(tx, id) : { message: 'User deleted' };
      },
      d ? hr : admins,
    );
  }
  @Patch(':id')
  @Roles(...hr)
  @RequirePermission('users:update')
  patch(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateUserDto) {
    return this.change(u, id, d);
  }
  @Delete(':id')
  @Roles(...admins)
  @RequirePermission('users:delete')
  delete(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.change(u, id);
  }
}
