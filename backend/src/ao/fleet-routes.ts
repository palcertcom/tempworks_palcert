import { trackedUpload } from './upload-transaction';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
  ConflictException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PlatformOnly, hasPlatformLevel } from '../auth/tenant-authority';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename, DOCUMENT_MIME, memoryUpload } from '../common/storage/multer.config';
import * as D from '../vehicles/dto/vehicles.dto';
import { Actor, AoAccess, Tx, owner } from './access';
import { hr, audit, exact, requireOne, Fields } from './options';
import { agencyLock } from './write-check';
import { fleetCommand } from './fence';

const readers = [...hr, 'Compliance Officer', 'Recruiter', 'Finance'];
type Action = 'create' | 'update' | 'delete';
type Catalog = 'workshop' | 'vehicle' | 'maintenanceType';
const when = new Set(
  'motExpiryDate taxExpiryDate insuranceExpiryDate registrationExpiryDate purchaseDate insuranceStartDate tachographCalibrationExpiry lastPressureTestDate nextPressureTestDate atpCertificateExpiry startDate expiryDate issuedDate scheduledDate completedDate nextServiceDate approvedAt dropOffDateTime pickUpDateTime'.split(
    ' ',
  ),
);
function clean(input: object, u: Actor) {
  const data: any = { ...input };
  if (data.tenantId !== undefined && data.tenantId !== u.tenantId) throw new ForbiddenException();
  delete data.tenantId;
  for (const k of Object.keys(data)) {
    if (data[k] === undefined) {
      delete data[k];
      continue;
    }
    if (typeof data[k] === 'string' && (data[k].includes('\0') || data[k].length > 65536))
      throw new BadRequestException();
    if (when.has(k)) {
      if (data[k] === '' || data[k] === null) {
        data[k] = null;
        continue;
      }
      const d = new Date(data[k]);
      if (
        !Number.isFinite(+d) ||
        !/^\d{4}-\d\d-\d\d(?:T.*)?$/.test(data[k]) ||
        new Date(data[k].slice(0, 10)).toISOString().slice(0, 10) !== data[k].slice(0, 10)
      )
        throw new BadRequestException();
      data[k] = d;
    }
  }
  for (const k of [
    'name',
    'type',
    'registrationNumber',
    'make',
    'model',
    'documentType',
    'startDate',
    'status',
  ])
    if (k in data && (data[k] == null || !String(data[k]).trim())) throw new BadRequestException();
  if (
    data.customAttributes !== undefined &&
    (!data.customAttributes ||
      typeof data.customAttributes !== 'object' ||
      Array.isArray(data.customAttributes) ||
      Object.values(data.customAttributes).some((v) => typeof v !== 'string'))
  )
    throw new BadRequestException();
  return data;
}
async function vehicle(tx: Tx, u: Actor, id: string) {
  const row = requireOne(
    await tx.$queryRaw<
      { agencyId: string | null }[]
    >`SELECT "agencyId" FROM vehicles WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  if (row.agencyId) await agencyLock(tx, u, row.agencyId);
}
async function record(tx: Tx, u: Actor, id: string) {
  const row = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT * FROM maintenance_records WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  await vehicle(tx, u, row.vehicleId);
  return row;
}
async function driver(tx: Tx, u: Actor, id: string) {
  const employee = await owner(tx, 'EMPLOYEE', id, u.tenantId);
  if (!u.agencyIsSystem && employee.agencyId !== u.agencyId) throw new NotFoundException();
}
const removed = (u: Actor) => ({ deletedBy: u.id, deletedAt: new Date() });
@Controller('vehicles')
@Roles(...hr)
export class FleetRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private async run(u: Actor, action: Action, tag: string, fn: (tx: Tx) => Promise<any>) {
    try {
      return await this.access.run(
        u,
        true,
        'vehicles:' + action,
        async (tx) => {
          const row = await fn(tx);
          await audit(tx, u, tag + '_' + action.toUpperCase(), row.id);
          return row;
        },
        hr,
      );
    } catch (e) {
      if (e?.code === 'P2002') throw new ConflictException();
      if (e?.code === 'P2025') throw new NotFoundException();
      if (['P2000', 'P2006', 'P2011', 'P2020'].includes(e?.code)) throw new BadRequestException();
      throw e;
    }
  }
  private save(u: Actor, model: Catalog, action: Action, body: object, id?: string) {
    return this.run(u, action, model, async (tx) => {
      const data = action === 'delete' ? removed(u) : clean(body, u);
      const where: any = { id, deletedAt: null };
      if (model === 'maintenanceType') {
        // This catalog has no tenant column and is shared across all customers.
        if (!hasPlatformLevel(u, 'OPERATOR')) throw new ForbiddenException();
        if (id)
          requireOne(
            await tx.$queryRaw<
              object[]
            >`SELECT id FROM maintenance_types WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`,
          );
        if (data.intervalMode) {
          data.intervalMode = data.intervalMode.toUpperCase();
          if (!['KM', 'DAYS', 'BOTH'].includes(data.intervalMode)) throw new BadRequestException();
        }
      } else {
        where.tenantId = u.tenantId;
        if (!id) data.tenantId = u.tenantId;
        if (model === 'workshop' && id)
          requireOne(
            await tx.$queryRaw<
              object[]
            >`SELECT id FROM workshops WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
          );
        if (model === 'vehicle') {
          if (id) await vehicle(tx, u, id);
          if (data.agencyId != null) await agencyLock(tx, u, data.agencyId);
          if (!id) data.createdById = u.id;
          data.updatedById = u.id;
        }
      }
      return fleetCommand(tx, model, id ? 'update' : 'create', id ? { where, data } : { data });
    });
  }
  @Post(':vehicleId/drivers')
  @RequirePermission('vehicles:create')
  assign(@CurrentUser() u: Actor, @Param('vehicleId') vehicleId: string, @Body() dto: D.AssignDriverDto) {
    return this.run(u, 'create', 'DRIVER', async (tx) => {
      await vehicle(tx, u, vehicleId);
      const data = clean(dto, u);
      await driver(tx, u, dto.employeeId);
      const active = await tx.$queryRaw<
        any[]
      >`SELECT id,"employeeId" FROM vehicle_driver_assignments WHERE "vehicleId"=${vehicleId} AND "isActive" FOR UPDATE`;
      for (const row of active) {
        await driver(tx, u, row.employeeId);
        await fleetCommand(tx, 'vehicleDriverAssignment', 'update', {
          where: { id: row.id, vehicleId, isActive: true },
          data: { isActive: false, endDate: new Date() },
        });
      }
      return fleetCommand(tx, 'vehicleDriverAssignment', 'create', {
        data: { ...data, vehicleId, isActive: true },
        include: {
          employee: {
            select: { id: true, firstName: true, lastName: true, licenseNumber: true, licenseCategory: true },
          },
        },
      });
    });
  }
  @Delete(':vehicleId/drivers/:assignmentId')
  @RequirePermission('vehicles:delete')
  unassign(
    @CurrentUser() u: Actor,
    @Param('vehicleId') vehicleId: string,
    @Param('assignmentId') id: string,
  ) {
    return this.run(u, 'delete', 'DRIVER', async (tx) => {
      await vehicle(tx, u, vehicleId);
      const row = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "employeeId" FROM vehicle_driver_assignments WHERE id=${id} AND "vehicleId"=${vehicleId} AND "isActive" FOR UPDATE`,
      );
      await driver(tx, u, row.employeeId);
      return fleetCommand(tx, 'vehicleDriverAssignment', 'update', {
        where: { id, vehicleId, isActive: true },
        data: { isActive: false, endDate: new Date() },
      });
    });
  }
  private async store(file: Express.Multer.File, keyPrefix: string) {
    if (!file?.size || !file.buffer?.length || !DOCUMENT_MIME.includes(file.mimetype))
      throw new BadRequestException();
    const storage = this.modules.get(StorageService, { strict: false });
    const fileName = decodeUploadFilename(file.originalname);
    const result = await trackedUpload(storage, file.buffer, {
      keyPrefix,
      contentType: file.mimetype,
      originalName: fileName,
      inline: false,
    });
    return { fileName, fileUrl: result.url, fileSize: file.size };
  }
  @Post(':vehicleId/documents')
  @RequirePermission('vehicles:create')
  @UseInterceptors(
    FileInterceptor('file', memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: 20 * 1024 * 1024 })),
  )
  addDocument(
    @CurrentUser() u: Actor,
    @Param('vehicleId') vehicleId: string,
    @Body() dto: D.CreateVehicleDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.run(u, 'create', 'VEHICLE_DOCUMENT', async (tx) => {
      await vehicle(tx, u, vehicleId);
      const data = clean(dto, u);
      if (file) Object.assign(data, await this.store(file, 'vehicles/' + vehicleId + '/documents'));
      return fleetCommand(tx, 'vehicleDocument', 'create', {
        data: { ...data, vehicleId, uploadedById: u.id, tenantId: u.tenantId },
      });
    });
  }
  private editDocument(u: Actor, vehicleId: string, id: string, dto?: D.UpdateVehicleDocumentDto) {
    return this.run(u, dto ? 'update' : 'delete', 'VEHICLE_DOCUMENT', async (tx) => {
      await vehicle(tx, u, vehicleId);
      const doc = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "tenantId" FROM vehicle_documents WHERE id=${id} AND "vehicleId"=${vehicleId} AND "deletedAt" IS NULL AND ("tenantId" IS NULL OR "tenantId"=${u.tenantId}) FOR UPDATE`,
      );
      return fleetCommand(tx, 'vehicleDocument', 'update', {
        where: { id, vehicleId, tenantId: doc.tenantId, deletedAt: null },
        data: dto ? clean(dto, u) : removed(u),
      });
    });
  }
  @Patch(':vehicleId/documents/:docId')
  @RequirePermission('vehicles:update')
  editDoc(
    @CurrentUser() u: Actor,
    @Param('vehicleId') vehicleId: string,
    @Param('docId') id: string,
    @Body() dto: D.UpdateVehicleDocumentDto,
  ) {
    return this.editDocument(u, vehicleId, id, dto);
  }
  @Delete(':vehicleId/documents/:docId')
  @RequirePermission('vehicles:delete')
  removeDoc(@CurrentUser() u: Actor, @Param('vehicleId') vehicleId: string, @Param('docId') id: string) {
    return this.editDocument(u, vehicleId, id);
  }
  private maintain(u: Actor, action: Action, body: object, id?: string) {
    return this.run(u, action, 'MAINTENANCE', async (tx) => {
      const previous = id ? await record(tx, u, id) : null;
      const data = action === 'delete' ? removed(u) : clean(body, u);
      const vehicleId = previous?.vehicleId ?? data.vehicleId;
      if (!id) {
        await vehicle(tx, u, vehicleId);
        data.tenantId = u.tenantId;
        data.createdById = u.id;
      }
      data.updatedById = u.id;
      // A soft delete only depends on the authorized record and vehicle,
      // never on a retired workshop, driver or maintenance type.
      if (action === 'delete')
        return fleetCommand(tx, 'maintenanceRecord', 'update', {
          where: { id, tenantId: u.tenantId, deletedAt: null },
          data,
        });
      const final = { ...previous, ...data };
      if (final.status && !['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(final.status))
        throw new BadRequestException();
      if (final.workshopId && final.workshopId !== previous?.workshopId)
        requireOne(
          await tx.$queryRaw<
            object[]
          >`SELECT id FROM workshops WHERE id=${final.workshopId} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
        );
      if (final.maintenanceTypeId && final.maintenanceTypeId !== previous?.maintenanceTypeId)
        requireOne(
          await tx.$queryRaw<
            object[]
          >`SELECT id FROM maintenance_types WHERE id=${final.maintenanceTypeId} AND "deletedAt" IS NULL FOR SHARE`,
        );
      // Maintenance records reference users. Vehicle driver assignments
      // use employee IDs instead and retain their employee/agency check.
      for (const k of ['driverId', 'dropOffDriverId', 'pickUpDriverId', 'approvedById']) {
        if (!final[k] || final[k] === previous?.[k]) continue;
        requireOne(
          await tx.$queryRaw<object[]>`SELECT m.id FROM tenant_memberships m JOIN users s ON s.id=m."userId"
             JOIN agencies a ON a.id=s."agencyId"
             WHERE m."userId"=${final[k]} AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE'
               AND s."deletedAt" IS NULL AND s.status='ACTIVE' AND a."deletedAt" IS NULL
               AND a."tenantId"=${u.tenantId} AND (${!!u.agencyIsSystem} OR a.id=${u.agencyId})
             FOR SHARE OF m,s,a`,
        );
      }
      const parts = data.spareParts;
      delete data.spareParts;
      if (parts !== undefined) {
        if (!Array.isArray(parts) || parts.length > 250) throw new BadRequestException();
        for (const p of parts) {
          exact(p, 'partName partNumber quantity unitCost supplier');
          if (
            typeof p.partName !== 'string' ||
            !p.partName.trim() ||
            !Number.isSafeInteger(p.quantity ?? 1) ||
            (p.quantity ?? 1) < 1 ||
            (p.unitCost != null && (!Number.isFinite(p.unitCost) || p.unitCost < 0)) ||
            [p.supplier, p.partNumber].some((v) => v != null && typeof v !== 'string')
          )
            throw new BadRequestException();
        }
        if (data.partsCost == null)
          data.partsCost = parts.reduce(
            (total: number, p: any) => total + (p.quantity ?? 1) * (p.unitCost ?? 0),
            0,
          );
      }
      if (data.mileageAtService != null) {
        if (data.mileageAtService < 0) throw new BadRequestException();
        await fleetCommand(tx, 'vehicle', 'update', {
          where: { id: vehicleId, tenantId: u.tenantId, deletedAt: null },
          data: { currentMileage: data.mileageAtService, updatedById: u.id },
        });
      }
      const saved = await fleetCommand(
        tx,
        'maintenanceRecord',
        id ? 'update' : 'create',
        id ? { where: { id, vehicleId, tenantId: u.tenantId, deletedAt: null }, data } : { data },
      );
      if (parts !== undefined) {
        if (id)
          await fleetCommand(tx, 'maintenanceRecordSparePart', 'deleteMany', {
            where: { maintenanceRecordId: id },
          });
        for (const p of parts)
          await fleetCommand(tx, 'maintenanceRecordSparePart', 'create', {
            data: {
              ...p,
              quantity: p.quantity ?? 1,
              totalCost: p.unitCost == null ? null : p.unitCost * (p.quantity ?? 1),
              maintenanceRecordId: saved.id,
            },
          });
      }
      return {
        ...saved,
        spareParts: await tx.maintenanceRecordSparePart.findMany({
          where: { maintenanceRecordId: saved.id },
        }),
      };
    });
  }
  @Post('maintenance/records/:id/attachments')
  @RequirePermission('vehicles:create')
  @UseInterceptors(
    FileInterceptor('file', memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: 10 * 1024 * 1024 })),
  )
  attach(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() body: Fields,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.run(u, 'create', 'MAINTENANCE_ATTACHMENT', async (tx) => {
      await record(tx, u, id);
      exact(body, 'documentType');
      if (body.documentType !== undefined && typeof body.documentType !== 'string')
        throw new BadRequestException();
      const stored = await this.store(file, 'vehicles/maintenance/' + id + '/attachments');
      return fleetCommand(tx, 'maintenanceRecordAttachments', 'create', {
        data: {
          id: randomUUID(),
          maintenanceRecordId: id,
          uploadedById: u.id,
          documentType: body.documentType ?? null,
          mimeType: file.mimetype,
          name: stored.fileName,
          ...stored,
        },
      });
    });
  }
  @Get('maintenance/records/:id/attachments')
  @Roles(...readers)
  @RequirePermission('vehicles:read')
  list(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.access.run(
      u,
      false,
      'vehicles:read',
      async (tx) => {
        await record(tx, u, id);
        return tx.$queryRaw<
          object[]
        >`SELECT id,name,"mimeType","documentType","fileName","fileSize","createdAt"
          FROM maintenance_record_attachments WHERE "maintenanceRecordId"=${id}
          AND "deletedAt" IS NULL ORDER BY "createdAt",id`;
      },
      readers,
    );
  }
  @Delete('maintenance/attachments/:id')
  @RequirePermission('vehicles:delete')
  removeAttachment(@CurrentUser() u: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.run(u, 'delete', 'MAINTENANCE_ATTACHMENT', async (tx) => {
      const row = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "maintenanceRecordId" FROM maintenance_record_attachments WHERE id=${id}::uuid AND "deletedAt" IS NULL FOR UPDATE`,
      );
      await record(tx, u, row.maintenanceRecordId);
      return fleetCommand(tx, 'maintenanceRecordAttachments', 'update', {
        where: { id, deletedAt: null },
        data: { deletedAt: new Date() },
      });
    });
  }
  @Post('workshops')
  @RequirePermission('vehicles:create')
  createWorkshop(@CurrentUser() u: Actor, @Body() dto: D.CreateWorkshopDto) {
    return this.save(u, 'workshop', 'create', dto);
  }
  @Patch('workshops/:id')
  @RequirePermission('vehicles:update')
  updateWorkshop(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.UpdateWorkshopDto) {
    return this.save(u, 'workshop', 'update', dto, id);
  }
  @Delete('workshops/:id')
  @RequirePermission('vehicles:delete')
  deleteWorkshop(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.save(u, 'workshop', 'delete', {}, id);
  }
  @Post('maintenance/types')
  @PlatformOnly('OPERATOR')
  @RequirePermission('vehicles:create')
  createMaintenanceType(@CurrentUser() u: Actor, @Body() dto: D.CreateMaintenanceTypeDto) {
    return this.save(u, 'maintenanceType', 'create', dto);
  }
  @Patch('maintenance/types/:id')
  @PlatformOnly('OPERATOR')
  @RequirePermission('vehicles:update')
  updateMaintenanceType(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() dto: D.UpdateMaintenanceTypeDto,
  ) {
    return this.save(u, 'maintenanceType', 'update', dto, id);
  }
  @Delete('maintenance/types/:id')
  @PlatformOnly('OPERATOR')
  @RequirePermission('vehicles:delete')
  deleteMaintenanceType(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.save(u, 'maintenanceType', 'delete', {}, id);
  }
  @Post('maintenance/records')
  @RequirePermission('vehicles:create')
  createMaintenanceRecord(@CurrentUser() u: Actor, @Body() dto: D.CreateMaintenanceRecordDto) {
    return this.maintain(u, 'create', dto);
  }
  @Patch('maintenance/records/:id')
  @RequirePermission('vehicles:update')
  updateMaintenanceRecord(
    @CurrentUser() u: Actor,
    @Param('id') id: string,
    @Body() dto: D.UpdateMaintenanceRecordDto,
  ) {
    return this.maintain(u, 'update', dto, id);
  }
  @Delete('maintenance/records/:id')
  @RequirePermission('vehicles:delete')
  deleteMaintenanceRecord(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.maintain(u, 'delete', {}, id);
  }
  @Post()
  @RequirePermission('vehicles:create')
  createVehicle(@CurrentUser() u: Actor, @Body() dto: D.CreateVehicleDto) {
    return this.save(u, 'vehicle', 'create', dto);
  }
  @Patch(':id')
  @RequirePermission('vehicles:update')
  updateVehicle(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: D.UpdateVehicleDto) {
    return this.save(u, 'vehicle', 'update', dto, id);
  }
  @Delete(':id')
  @RequirePermission('vehicles:delete')
  deleteVehicle(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.save(u, 'vehicle', 'delete', {}, id);
  }
}
