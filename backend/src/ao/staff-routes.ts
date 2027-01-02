import { trackedUpload } from './upload-transaction';
import {
  Controller,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { EmployeeStatus } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, IMAGE_MIME, memoryUpload } from '../common/storage/multer.config';
import { photoMimeOf } from '../common/storage/content-sniff';
import { Actor, AoAccess, Tx } from './access';
import { namedWrite } from './client';
import { hr, exact, requireOne, audit, Fields } from './options';
import { agencyLock } from './write-check';
import { saveEmployee } from './employee-write';
import { AGENCY_EDIT_ROLES, isAgencyEditor } from '../employees/employee-agency-edit';

const manage = 'employees:manage-agency-access';
async function locked(tx: Tx, u: Actor, id: string, manageGrants = false) {
  const row = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT "agencyId" FROM employees WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  if (row.agencyId) await agencyLock(tx, u, row.agencyId);
  // An agency role stays on its own agency's grant even with platform authority.
  if (!u.agencyIsSystem || isAgencyEditor(u.role)) {
    await agencyLock(tx, u, u.agencyId);
    if (manageGrants && row.agencyId !== u.agencyId) throw new ForbiddenException();
    const [grant] = await tx.$queryRaw<
      any[]
    >`SELECT id FROM employee_agency_access WHERE "employeeId"=${id} AND "agencyId"=${u.agencyId} AND "canEdit" FOR SHARE`;
    if (!grant) throw new ForbiddenException();
  }
}
export const privatePhoto = FileInterceptor(
  'photo',
  memoryUpload({ mimeTypes: IMAGE_MIME, maxBytes: 5 * 1024 * 1024 }),
);
export async function storePhoto(modules: ModuleRef, file: Express.Multer.File, prefix: string) {
  const mime = photoMimeOf(file?.buffer);
  if (!mime || mime !== file.mimetype || !file?.size) throw new BadRequestException();
  const result = await trackedUpload(modules.get(StorageService, { strict: false }), file.buffer, {
    keyPrefix: prefix,
    originalName: decodeUploadFilename(file.originalname),
    contentType: mime,
    inline: false,
  });
  return result.url;
}
@Controller('employees')
@Roles(...hr)
export class StaffRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private change(u: Actor, id: string, agency: string, op: 'GRANT' | 'CHANGE' | 'REVOKE', d: Fields) {
    exact(d, op === 'GRANT' ? 'agencyId canEdit canView notes' : 'canEdit canView notes');
    if (
      typeof agency !== 'string' ||
      !agency.trim() ||
      agency.length > 64 ||
      [d.canEdit, d.canView].some((v) => v !== undefined && typeof v !== 'boolean') ||
      (d.notes != null && (typeof d.notes !== 'string' || d.notes.length > 2000 || d.notes.includes('\0')))
    )
      throw new BadRequestException();
    return this.access.run(
      u,
      true,
      manage,
      async (tx) => {
        await locked(tx, u, id, true);
        await agencyLock(tx, u, agency);
        const [existing] = await tx.$queryRaw<
          any[]
        >`SELECT * FROM employee_agency_access WHERE "employeeId"=${id} AND "agencyId"=${agency} FOR UPDATE`;
        if (!existing && op === 'CHANGE') throw new NotFoundException();
        const canView = d.canView ?? (op === 'CHANGE' ? existing.canView : true);
        const canEdit = d.canEdit ?? (op === 'CHANGE' ? existing.canEdit : true);
        const notes = d.notes === undefined ? (existing?.notes ?? null) : d.notes;
        if (op === 'REVOKE' || (!canView && !canEdit)) {
          if (existing) {
            const count = await namedWrite(
              'employee-agency-revoke',
              () =>
                tx.$executeRaw`DELETE FROM employee_agency_access WHERE id=${existing.id} AND "employeeId"=${id} AND "agencyId"=${agency}`,
            );
            if (count !== 1) throw new ConflictException();
            await audit(tx, u, 'EMPLOYEE_AGENCY_REVOKE', existing.id);
          }
          return { employeeId: id, agencyId: agency, canView: false, canEdit: false, deleted: true };
        }
        const key = existing?.id ?? randomUUID();
        const n = existing
          ? await namedWrite(
              'employee-agency-change',
              () =>
                tx.$executeRaw`UPDATE employee_agency_access SET "canView"=${canView},"canEdit"=${canEdit},notes=${notes},"grantedById"=${u.id},"grantedAt"=now() WHERE id=${key} AND "employeeId"=${id} AND "agencyId"=${agency}`,
            )
          : await namedWrite(
              'employee_agency_access',
              () =>
                tx.$executeRaw`INSERT INTO employee_agency_access(id,"employeeId","agencyId","grantedById",notes,"canView","canEdit") VALUES(${key},${id},${agency},${u.id},${notes},${canView},${canEdit})`,
            );
        if (n !== 1) throw new ConflictException();
        await audit(tx, u, 'EMPLOYEE_AGENCY_' + op, key);
        return tx.employeeAgencyAccess.findUniqueOrThrow({ where: { id: key } });
      },
      hr,
    );
  }
  @Post(':id/agency-access')
  @RequirePermission(manage)
  grant(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    return this.change(u, id, d?.agencyId as string, 'GRANT', d);
  }
  @Patch(':id/agency-access/:agencyId')
  @RequirePermission(manage)
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Param('agencyId') a: string, @Body() d: Fields) {
    return this.change(u, id, a, 'CHANGE', d);
  }
  @Delete(':id/agency-access/:agencyId')
  @RequirePermission(manage)
  revoke(@CurrentUser() u: Actor, @Param('id') id: string, @Param('agencyId') a: string) {
    return this.change(u, id, a, 'REVOKE', {});
  }
  @Patch(':id/status')
  @RequirePermission('employees:update')
  status(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'status');
    if (!Object.values(EmployeeStatus).includes(d.status as EmployeeStatus)) throw new BadRequestException();
    return this.access.run(
      u,
      true,
      'employees:update',
      (tx) => saveEmployee(tx, u, { status: d.status } as any, id),
      hr,
    );
  }
  @Patch(':id/photo')
  @Roles(...hr, ...AGENCY_EDIT_ROLES)
  @RequirePermission('employees:update')
  @UseInterceptors(privatePhoto)
  photo(@CurrentUser() u: Actor, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.access.run(
      u,
      true,
      'employees:update',
      async (tx) => {
        await locked(tx, u, id);
        const ref = await storePhoto(this.modules, file, 'employees/' + id + '/photos');
        const n = await namedWrite(
          'employees',
          () =>
            tx.$executeRaw`UPDATE employees SET "photoUrl"=${ref},"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
        );
        if (n !== 1) throw new ConflictException();
        await audit(tx, u, 'EMPLOYEE_PHOTO', id);
        return { id, photoUrl: ref };
      },
      [...hr, ...AGENCY_EDIT_ROLES],
    );
  }
  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('employees:delete')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      true,
      'employees:delete',
      async (tx) => {
        await locked(tx, u, id);
        const n = await namedWrite(
          'employees',
          () =>
            tx.$executeRaw`UPDATE employees SET "deletedAt"=now(),"deletedBy"=${u.id},"updatedAt"=now() WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
        );
        if (n !== 1) throw new ConflictException();
        await audit(tx, u, 'EMPLOYEE_DELETE', id);
        return { message: 'Employee deleted successfully' };
      },
      ['System Admin'],
    );
  }
}
