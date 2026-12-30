import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ConflictException,
  Controller,
  Post,
  Patch,
  Delete,
  Query,
  Body,
  Param,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { IsOptional, IsIn } from 'class-validator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction } from '../auth/tenant-authority';
import { CreateApplicantDto, ApplicantStatusEnum } from '../applicants/dto/create-applicant.dto';
import { UpdateApplicantDto } from '../applicants/dto/update-applicant.dto';
import { AssignAgencyDto, ConvertLeadDto } from '../applicants/dto/bulk-action.dto';
import { UpsertFinancialProfileDto } from '../applicants/dto/financial-profile.dto';
import { Actor, AoAccess, Tx, owner } from './access';
import { agency, hr, audit, requireOne, exact, Fields, str, numberIn } from './options';
import { applicantCommand } from './fence';
import { storePhoto, privatePhoto } from './staff-routes';
import { namedWrite } from './client';
import {
  allocate,
  applicant,
  patchApplicant,
  saveApplicant,
  editing,
  recruiting,
  agencyUsers,
  pending,
} from './applicant';
const readWrite = [...recruiting, 'Agency Manager'],
  stageRoles = [...recruiting, 'Compliance Officer'],
  finance = [...hr, 'Finance'];
const edit = 'applicants:update',
  approve = 'applicants:approve',
  remove = 'applicants:delete';
class Intake extends CreateApplicantDto {
  @IsOptional() @IsIn(['CANDIDATE', 'LEAD']) tier?: string;
}
export async function dropApplicant(tx: Tx, u: Actor, a: any) {
  if (a.convertedToEmployeeId) throw new ConflictException();
  await patchApplicant(tx, u, a, { deletedAt: new Date(), deletedBy: u.id }, 'APPLICANT_DELETE');
  return { message: 'Applicant deleted' };
}
@Controller('applicants')
@Roles(...hr)
export class ApplicantRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
  ) {}
  private run<T>(u: Actor, id: string, p: string, roles: string[], work: (tx: Tx, a: any) => Promise<T>) {
    return this.access.run(u, true, p, async (tx) => work(tx, await applicant(tx, u, id)), roles);
  }
  @Post()
  @Roles(...editing)
  @RequirePermission('applicants:create')
  create(@CurrentUser() u: Actor, @Body() d: Intake) {
    return this.access.run(u, true, 'applicants:create', (tx) => saveApplicant(tx, u, d), editing);
  }
  @Patch(':id')
  @Roles(...editing)
  @RequirePermission(edit)
  update(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateApplicantDto) {
    return this.access.run(u, true, edit, (tx) => saveApplicant(tx, u, d, id), editing);
  }
  @Patch(':id/photo')
  @Roles(...readWrite)
  @RequirePermission(edit)
  @UseInterceptors(privatePhoto)
  photo(@CurrentUser() u: Actor, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.run(u, id, edit, readWrite, async (tx, a) => {
      const photoUrl = await storePhoto(this.modules, file, 'applicants/' + id + '/photos');
      await patchApplicant(tx, u, a, { photoUrl, ...(agency(u) ? pending : {}) }, 'APPLICANT_PHOTO');
      return { id, photoUrl };
    });
  }
  @Patch(':id/status')
  @Roles(...readWrite)
  @RequirePermission(edit)
  status(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'status');
    if (!Object.values(ApplicantStatusEnum).includes(d.status as ApplicantStatusEnum))
      throw new BadRequestException();
    return this.run(u, id, edit, readWrite, (tx, a) =>
      patchApplicant(tx, u, a, { status: d.status, ...(agency(u) ? pending : {}) }, 'APPLICANT_STATUS'),
    );
  }
  @Patch(':id/stage')
  @Roles(...stageRoles)
  @RequirePermission(edit)
  stage(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'stageId');
    const currentWorkflowStageId = d.stageId === null ? null : str(d.stageId);
    return this.run(u, id, edit, stageRoles, async (tx, a) => {
      if (currentWorkflowStageId && a.approvalStatus === 'PENDING_APPROVAL')
        throw new BadRequestException('Applicant pending approval');
      if (currentWorkflowStageId)
        requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id FROM stage_templates WHERE id=${currentWorkflowStageId} AND "isActive" FOR SHARE`,
        );
      return patchApplicant(tx, u, a, { currentWorkflowStageId }, 'APPLICANT_STAGE');
    });
  }
  private decide(u: Actor, id: string, approved: boolean, reason: string | null) {
    return this.run(u, id, approve, hr, (tx, a) =>
      patchApplicant(
        tx,
        u,
        a,
        {
          approvalStatus: approved ? 'APPROVED' : 'REJECTED',
          approvedById: u.id,
          approvedAt: new Date(),
          rejectionReason: reason,
        },
        approved ? 'APPROVE_CANDIDATE' : 'REJECT_CANDIDATE',
      ),
    );
  }
  @PlatformAction('OPERATOR')
  @Post(':id/approve')
  @RequirePermission(approve)
  approve(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.decide(u, id, true, null);
  }
  @PlatformAction('OPERATOR')
  @Post(':id/reject')
  @RequirePermission(approve)
  reject(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'reason');
    return this.decide(u, id, false, d.reason == null ? null : str(d.reason, 4000));
  }
  @Post(':id/convert-to-candidate')
  @Roles(...recruiting)
  @RequirePermission('applicants:convert')
  promote(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: ConvertLeadDto) {
    return this.run(u, id, 'applicants:convert', recruiting, (tx, a) => allocate(tx, u, a, d, true));
  }
  @Patch(':id/agency')
  @Roles(...recruiting)
  @RequirePermission(edit)
  assign(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: AssignAgencyDto) {
    return this.run(u, id, edit, recruiting, (tx, a) => allocate(tx, u, a, d, false));
  }
  @Patch(':id/financial')
  @Roles(...finance)
  @RequirePermission('finance:update')
  money(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpsertFinancialProfileDto) {
    return this.run(u, id, 'finance:update', finance, async (tx, a) => {
      if (a.tier !== 'CANDIDATE') throw new ForbiddenException();
      if (!Object.keys(d).length || d.currency === null) throw new BadRequestException();
      const [record] = await tx.$queryRaw<
        any[]
      >`SELECT "employeeId" FROM applicant_financial_profiles WHERE "applicantId"=${id} FOR UPDATE`;
      if (record?.employeeId) {
        if (record.employeeId !== a.convertedToEmployeeId) throw new ConflictException();
        await owner(tx, 'EMPLOYEE', record.employeeId, u.tenantId);
      }
      const result = await applicantCommand(tx, u, id, 'upsert', {
        where: { applicantId: id },
        create: { id: randomUUID(), applicantId: id, ...d },
        update: { ...d },
      });
      await audit(tx, u, 'APPLICANT_FINANCIAL_PROFILE', id);
      return result;
    });
  }
  @Delete(':id')
  @RequirePermission(remove)
  delete(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.run(u, id, remove, hr, (tx, a) => dropApplicant(tx, u, a));
  }
  @Post(':id/delete-request')
  @Roles(...agencyUsers)
  @RequirePermission('applicants:request-delete')
  request(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: Fields) {
    exact(d, 'reason');
    const reason = str(d.reason, 2000);
    return this.run(u, id, 'applicants:request-delete', agencyUsers, async (tx, a) => {
      if (a.agencyId !== u.agencyId) throw new NotFoundException();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tempworks:applicant-delete-request:' + id},0))`;
      if (await tx.candidateDeleteRequest.findFirst({ where: { candidateId: id, status: 'PENDING' } }))
        throw new BadRequestException('Request already pending');
      const key = randomUUID();
      await namedWrite(
        'new-delete-request',
        () =>
          tx.$executeRaw`INSERT INTO candidate_delete_requests(id,"candidateId","requestedById",reason,status,"updatedAt") VALUES(${key},${id},${u.id},${reason},'PENDING',now())`,
      );
      await audit(tx, u, 'APPLICANT_DELETE_REQUEST', id);
      return tx.candidateDeleteRequest.findUniqueOrThrow({ where: { id: key } });
    });
  }
  @Post('delete-requests')
  @RequirePermission(remove)
  requests(@CurrentUser() u: Actor, @Query() q: Fields) {
    const page = numberIn(Number(q.page ?? 1), 1),
      limit = numberIn(Number(q.limit ?? 20), 1, 500);
    const status = q.status ? str(q.status) : null;
    return this.access.run(
      u,
      false,
      remove,
      async (tx) => {
        const visible = await tx.$queryRaw<
          any[]
        >`SELECT r.id FROM candidate_delete_requests r JOIN applicants a ON a.id=r."candidateId" LEFT JOIN agencies g ON g.id=a."agencyId" WHERE coalesce(a."tenantId",g."tenantId")=${u.tenantId} AND (a."agencyId" IS NULL OR (g."tenantId"=${u.tenantId} AND g."deletedAt" IS NULL)) AND (${!!u.agencyIsSystem} OR a."agencyId"=${u.agencyId}) AND (${!status} OR r.status=${status}) ORDER BY r."createdAt" DESC,r.id`;
        const total = visible.length;
        const data = await tx.candidateDeleteRequest.findMany({
          where: { id: { in: visible.slice((page - 1) * limit, page * limit).map((r) => r.id) } },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          include: {
            applicant: { select: { id: true, firstName: true, lastName: true, candidateNumber: true } },
          },
        });
        return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
      },
      hr,
    );
  }
  @Patch('delete-requests/:requestId')
  @RequirePermission(remove)
  review(@CurrentUser() u: Actor, @Param('requestId') id: string, @Body() d: Fields) {
    exact(d, 'status reviewNotes');
    const status = str(d.status),
      notes = d.reviewNotes == null ? null : str(d.reviewNotes, 4000);
    if (!['APPROVED', 'REJECTED'].includes(status)) throw new BadRequestException();
    return this.access.run(
      u,
      true,
      remove,
      async (tx) => {
        const r = requireOne(
          await tx.$queryRaw<any[]>`SELECT * FROM candidate_delete_requests WHERE id=${id} FOR UPDATE`,
        );
        const a = await applicant(tx, u, r.candidateId);
        if (r.requestedById === u.id) throw new ForbiddenException();
        if (r.status !== 'PENDING') throw new BadRequestException();
        if (
          (await namedWrite(
            'review-delete-request',
            () =>
              tx.$executeRaw`UPDATE candidate_delete_requests SET status=${status},"reviewNotes"=${notes},"reviewedById"=${u.id},"reviewedAt"=now(),"updatedAt"=now() WHERE id=${id} AND status='PENDING'`,
          )) !== 1
        )
          throw new ConflictException();
        if (status === 'APPROVED') await dropApplicant(tx, u, a);
        await audit(tx, u, 'DELETE_REQUEST_' + status, id);
        return tx.candidateDeleteRequest.findUniqueOrThrow({ where: { id } });
      },
      hr,
    );
  }
}
