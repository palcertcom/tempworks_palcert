import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Actor, AoAccess } from './access';
import { namedWrite } from './client';
import { admins, audit, exact, Fields, requireOne, yes } from './options';

const fields = [
  'name',
  'legalName',
  'addressLine1',
  'addressLine2',
  'city',
  'postalCode',
  'country',
  'phone',
  'email',
  'vatNumber',
  'registrationNumber',
  'logoUrl',
  'footer',
  'isDefault',
];
// The edit dialog sends the complete GET result. Never copy identifiers,
// ownership or server-managed timestamps from it into a mutation.
function values(body: Fields, tenant: string, id?: string) {
  exact(body, fields.join(' ') + ' tenantId' + (id ? ' id createdAt updatedAt deletedAt' : ''));
  if ('tenantId' in body && body.tenantId !== tenant) throw new ForbiddenException();
  if ((body.id !== undefined && body.id !== id) || body.deletedAt != null) throw new BadRequestException();
  if ((!id || 'name' in body) && (typeof body.name !== 'string' || !body.name.trim()))
    throw new BadRequestException();
  const selected = fields.filter((k) => Object.prototype.hasOwnProperty.call(body, k));
  if (!selected.length) throw new BadRequestException();
  return selected.map((k) => {
    const value = body[k];
    if (k === 'isDefault') yes(value);
    else if (value !== null && (typeof value !== 'string' || value.includes('\0') || value.length > 16384))
      throw new BadRequestException();
    // k comes exclusively from the constant field list.
    return { column: Prisma.raw('"' + k + '"'), value };
  });
}

@Controller('company-profiles')
@Roles(...admins)
export class CompanyRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post()
  @RequirePermission('company-profiles:create')
  create(@CurrentUser() user: Actor, @Body() body: Fields) {
    return this.save(user, 'create', body);
  }
  @Patch(':id')
  @RequirePermission('company-profiles:update')
  update(@CurrentUser() user: Actor, @Param('id') id: string, @Body() body: Fields) {
    return this.save(user, 'update', body, id);
  }
  @Delete(':id')
  @RequirePermission('company-profiles:delete')
  remove(@CurrentUser() user: Actor, @Param('id') id: string) {
    return this.save(user, 'delete', {}, id);
  }
  private save(user: Actor, action: 'create' | 'update' | 'delete', body: Fields, id?: string) {
    return this.access.run(
      user,
      true,
      'company-profiles:' + action,
      async (tx) => {
        const tenant = user.tenantId,
          key = id ?? randomUUID();
        const changes = action === 'delete' ? [] : values(body, tenant, id);
        if (id) {
          const current = requireOne(
            await tx.$queryRaw<
              { updatedAt: Date }[]
            >`SELECT "updatedAt" FROM company_export_profiles WHERE id=${id} AND "tenantId"=${tenant} AND "deletedAt" IS NULL FOR UPDATE`,
          );
          if (body.updatedAt !== undefined && body.updatedAt !== current.updatedAt.toISOString())
            throw new ConflictException('Reload profile');
        }
        if (body.isDefault === true) {
          await namedWrite(
            'edit-profile',
            () =>
              tx.$executeRaw`UPDATE company_export_profiles SET "isDefault"=false,"updatedAt"=clock_timestamp() WHERE "tenantId"=${tenant} AND "isDefault" AND "deletedAt" IS NULL AND id<>${key}`,
          );
        }
        const rows =
          action === 'create'
            ? await namedWrite('new-profile', () =>
                tx.$queryRaw<object[]>(
                  Prisma.sql`INSERT INTO company_export_profiles (id,"tenantId","updatedAt",${Prisma.join(changes.map((c) => c.column))}) VALUES (${key},${tenant},clock_timestamp(),${Prisma.join(changes.map((c) => Prisma.sql`${c.value}`))}) RETURNING *`,
                ),
              )
            : await namedWrite('edit-profile', () =>
                tx.$queryRaw<object[]>(
                  Prisma.sql`UPDATE company_export_profiles SET "updatedAt"=clock_timestamp(),${action === 'delete' ? Prisma.sql`"deletedAt"=clock_timestamp(),"isDefault"=false` : Prisma.join(changes.map((c) => Prisma.sql`${c.column}=${c.value}`))} WHERE id=${key} AND "tenantId"=${tenant} AND "deletedAt" IS NULL RETURNING *`,
                ),
              );
        const result = requireOne(rows);
        await audit(tx, user, 'COMPANY_PROFILE_' + action.toUpperCase(), key);
        return result;
      },
      admins,
    );
  }
}
