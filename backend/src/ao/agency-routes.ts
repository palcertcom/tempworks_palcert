import {
  Controller,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseInterceptors,
  UploadedFile,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { LOGO_IMAGE_MIME, memoryUpload } from '../common/storage/multer.config';
import { CreateAgencyDto } from '../agencies/dto/create-agency.dto';
import { UpdateAgencyDto } from '../agencies/dto/update-agency.dto';
import {
  TENANT_ADMIN_CAPABILITY,
  keepTenantAdministrators,
  lockTenantMembers,
} from '../tenants/tenant-admin-invariant';
import { actor, Actor, AoAccess, Tx } from './access';
import { agencyCommand } from './fence';
import { storePhoto } from './staff-routes';
import { namedWrite } from './client';
import { audit, exact, Fields, requireOne, str, yes } from './options';
const admin = ['System Admin'],
  hr = [...admin, 'HR Manager'],
  editors = [...hr, 'Agency Manager'];
const manage = 'agencies:manage-permissions';
async function lock(tx: Tx, u: Actor, id: string) {
  const a = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"isDefault" FROM agencies WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  if (u.role === 'Agency Manager' && id !== u.agencyId) throw new ForbiddenException();
  return a;
}
function fields(u: Actor, d: UpdateAgencyDto, creating = false) {
  const { tenantId, logoUrl, ...out } = d;
  if (tenantId !== undefined && tenantId !== u.tenantId) throw new ForbiddenException();
  if (logoUrl != null) throw new BadRequestException('Use logo upload');
  if (
    u.role === 'Agency Manager' &&
    ['name', 'country', 'status', 'maxUsersPerAgency'].some((k) =>
      Object.prototype.hasOwnProperty.call(out, k),
    )
  )
    throw new ForbiddenException();
  for (const k of ['name', 'country', 'email', 'phone', 'status', 'maxUsersPerAgency']) {
    if (k in out && (out[k] == null || String(out[k]).trim() === '')) throw new BadRequestException();
  }
  const name =
    d.contactPerson?.trim() ||
    [d.contactFirstName, d.contactMiddleName, d.contactLastName]
      .map((x) => x?.trim())
      .filter(Boolean)
      .join(' ');
  if (name) out.contactPerson = name;
  else if (creating || 'contactPerson' in d) throw new BadRequestException();
  if (!Object.keys(out).length) throw new BadRequestException();
  return out;
}
async function update(tx: Tx, u: Actor, id: string, data: object, action: string) {
  const row = await agencyCommand(tx, u.tenantId, 'update', {
    where: { id, tenantId: u.tenantId, deletedAt: null },
    data,
  });
  await audit(tx, u, action, id);
  return row;
}
@Controller('agencies')
@Roles(...admin)
export class AgencyRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  @Post()
  @RequirePermission('agencies:create')
  create(@CurrentUser() u: Actor, @Body() d: CreateAgencyDto) {
    return this.access.run(
      u,
      true,
      'agencies:create',
      async (tx) => {
        const id = randomUUID();
        const row = await agencyCommand(tx, u.tenantId, 'create', {
          data: { ...fields(u, d, true), id, tenantId: u.tenantId },
        });
        await audit(tx, u, 'AGENCY_CREATED', id);
        return row;
      },
      admin,
    );
  }
  @Patch(':id')
  @Roles(...editors)
  @RequirePermission('agencies:update')
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateAgencyDto) {
    return this.access.run(
      u,
      true,
      'agencies:update',
      async (tx) => {
        const a = await lock(tx, u, id);
        if (a.isDefault && d.status && d.status !== 'ACTIVE') throw new ConflictException();
        return update(tx, u, id, fields(u, d), 'AGENCY_UPDATED');
      },
      editors,
    );
  }
  @Patch(':id/logo')
  @Roles(...hr)
  @RequirePermission('agencies:update')
  @UseInterceptors(
    FileInterceptor('logo', memoryUpload({ mimeTypes: LOGO_IMAGE_MIME, maxBytes: 5 * 1024 * 1024 })),
  )
  logo(@CurrentUser() u: Actor, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.access.run(
      u,
      true,
      'agencies:update',
      async (tx) => {
        await lock(tx, u, id);
        const logoUrl = await storePhoto(this.modules, file, 'agencies/' + id + '/logos');
        return update(tx, u, id, { logoUrl }, 'AGENCY_LOGO');
      },
      hr,
    );
  }
  @Delete(':id')
  @RequirePermission('agencies:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      'agencies:delete',
      async (tx) => {
        const a = await lock(tx, u, id);
        if (a.isDefault || id === u.agencyId) throw new ConflictException();
        const rows = await tx.$queryRaw<
          any[]
        >`SELECT id FROM users WHERE "agencyId"=${id} AND "deletedAt" IS NULL UNION ALL SELECT id FROM employees WHERE "agencyId"=${id} AND "deletedAt" IS NULL UNION ALL SELECT id FROM applicants WHERE "agencyId"=${id} AND "deletedAt" IS NULL UNION ALL SELECT id FROM vehicles WHERE "agencyId"=${id} AND "deletedAt" IS NULL LIMIT 1`;
        if (rows.length) throw new ConflictException('Agency still in use');
        await update(tx, u, id, { deletedAt: new Date(), deletedBy: u.id }, 'AGENCY_DELETED');
        return { message: 'Agency deleted' };
      },
      admin,
    );
  }
  private override(u: Actor, id: string, permission: string, allow?: boolean) {
    return this.access.run(
      u,
      true,
      manage,
      async (tx) => {
        await lock(tx, u, id);
        requireOne(await tx.$queryRaw<any[]>`SELECT id FROM permissions WHERE name=${permission} FOR SHARE`);
        const tenants = [u.tenantId];
        if (allow === true) await actor(tx, u, permission, admin);
        if (permission === TENANT_ADMIN_CAPABILITY) {
          const affected = await tx.$queryRaw<
            any[]
          >`SELECT DISTINCT m."tenantId" FROM tenant_memberships m JOIN users x ON x.id=m."userId" WHERE x."agencyId"=${id} AND m.status='ACTIVE' AND x."deletedAt" IS NULL`;
          if (affected.some((x) => x.tenantId !== u.tenantId)) throw new ConflictException();
          await lockTenantMembers(tx, tenants);
          await actor(tx, u, manage, admin);
        }
        const change = async () => {
          const count =
            allow === undefined
              ? await namedWrite(
                  'agency-remove-override',
                  () =>
                    tx.$executeRaw`DELETE FROM agency_permission_overrides WHERE "agencyId"=${id} AND permission=${permission}`,
                )
              : await namedWrite(
                  'agency-override',
                  () =>
                    tx.$executeRaw`INSERT INTO agency_permission_overrides(id,"agencyId",permission,allow,"updatedAt") VALUES(${randomUUID()},${id},${permission},${allow},now()) ON CONFLICT ("agencyId",permission) DO UPDATE SET allow=excluded.allow,"updatedAt"=now()`,
                );
          if (count !== 1) requireOne([]);
          await audit(
            tx,
            u,
            allow === undefined
              ? 'AGENCY_OVERRIDE_REMOVED'
              : allow
                ? 'AGENCY_PERMISSION_GRANT'
                : 'AGENCY_PERMISSION_REVOKE',
            id + ':' + permission,
          );
          return allow === undefined
            ? { message: 'Permission override removed' }
            : tx.agencyPermissionOverride.findFirstOrThrow({ where: { agencyId: id, permission } });
        };
        return permission === TENANT_ADMIN_CAPABILITY
          ? keepTenantAdministrators(tx, tenants, change)
          : change();
      },
      admin,
    );
  }
  @Post(':id/permission-overrides')
  @RequirePermission(manage)
  grant(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'permission allow');
    return this.override(u, id, str(d.permission, 150), yes(d.allow));
  }
  @Delete(':id/permission-overrides/:permission')
  @RequirePermission(manage)
  clear(@CurrentUser() u: Actor, @Param('id') id: string, @Param('permission') permission: string) {
    return this.override(u, id, str(permission, 150));
  }
}
