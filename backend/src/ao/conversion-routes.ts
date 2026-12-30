import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ConflictException,
  Controller,
  Post,
  Param,
  Body,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAction, hasPlatformAuthority, hasPlatformLevel } from '../auth/tenant-authority';
import { BulkActionDto } from '../applicants/dto/bulk-action.dto';
import { ConvertToEmployeeDto } from '../applicants/dto/convert-to-employee.dto';
import { ApplicantStatusEnum } from '../applicants/dto/create-applicant.dto';
import { actor, Actor, AoAccess } from './access';
import { hr, str } from './options';
import { allocate, applicant, patchApplicant, recruiting } from './applicant';
import { dropApplicant } from './applicant-routes';
import { convert } from './conversion';
@Controller('applicants')
export class ConversionRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post(':id/convert')
  @Roles(...hr)
  @RequirePermission('applicants:convert')
  one(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: ConvertToEmployeeDto) {
    return this.access.run(
      u,
      true,
      'applicants:convert',
      async (tx) => convert(tx, u, await applicant(tx, u, id), d),
      hr,
    );
  }
  @PlatformAction('OPERATOR')
  @Post('bulk-action')
  @Roles(...recruiting)
  @RequirePermission('applicants:bulk-action')
  async bulk(@CurrentUser() u: Actor, @Body() d: BulkActionDto) {
    const action = d.action;
    if (!d.ids.length || d.ids.length > 500 || new Set(d.ids).size !== d.ids.length)
      throw new BadRequestException();
    if (
      action === 'STATUS_CHANGE' &&
      !Object.values(ApplicantStatusEnum).includes(d.value as ApplicantStatusEnum)
    )
      throw new BadRequestException();
    if (action === 'TIER_CHANGE' && !['LEAD', 'CANDIDATE'].includes(d.value ?? ''))
      throw new BadRequestException();
    const agencyId = action === 'ASSIGN_AGENCY' ? str(d.agencyId ?? d.value) : d.agencyId;
    if (
      action === 'DELETE' &&
      (!hr.includes(u.role) || (hasPlatformAuthority(u) && !hasPlatformLevel(u, 'SUPER')))
    )
      throw new ForbiddenException();
    if (action === 'CONVERT_TO_EMPLOYEE' && !hr.includes(u.role)) throw new ForbiddenException();
    const results = [];
    for (const id of d.ids.map((v) => str(v))) {
      try {
        const data = await this.access.run(
          u,
          true,
          'applicants:bulk-action',
          async (tx) => {
            const a = await applicant(tx, u, id);
            switch (action) {
              case 'STATUS_CHANGE':
                await actor(tx, u, 'applicants:update', recruiting);
                await patchApplicant(tx, u, a, { status: d.value }, 'BULK_STATUS');
                return {};
              case 'ASSIGN_AGENCY':
                await actor(tx, u, 'applicants:update', recruiting);
                await allocate(tx, u, a, { agencyId }, false);
                return {};
              case 'TIER_CHANGE':
                await actor(tx, u, 'applicants:convert', recruiting);
                if (d.value === 'CANDIDATE')
                  return { candidateNumber: (await allocate(tx, u, a, { agencyId }, true)).candidateNumber };
                if (
                  await tx.candidateWorkflowAssignment.findFirst({
                    where: { candidateId: id, status: 'ACTIVE' },
                  })
                )
                  throw new ConflictException();
                await patchApplicant(tx, u, a, { tier: 'LEAD' }, 'BULK_TIER');
                return {};
              case 'CONVERT_TO_EMPLOYEE': {
                const ad = a.applicationData ?? {};
                const result = await convert(
                  tx,
                  u,
                  a,
                  {
                    licenseNumber: ad.licenseNumber == null ? undefined : str(ad.licenseNumber, 255),
                    licenseCategory:
                      Array.isArray(ad.licenseCategories) && ad.licenseCategories.length
                        ? ad.licenseCategories.map((v: unknown) => str(v)).join(',')
                        : undefined,
                    yearsExperience: Number(ad.euExpYears ?? ad.domesticExpYears ?? 0),
                  },
                  agencyId,
                );
                if (!result.employee?.id) throw new Error('AO_CONVERSION_INCOMPLETE');
                return { employeeId: result.employee?.id, employeeNumber: result.employeeNumber };
              }
              case 'DELETE':
                await actor(tx, u, 'applicants:delete', hr);
                await dropApplicant(tx, u, a);
                return {};
              default:
                throw new BadRequestException();
            }
          },
          recruiting,
        );
        results.push({ id, success: true, ...data });
      } catch (error) {
        if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
        results.push({ id, success: false, error: error.message });
      }
    }
    return { processed: results.length, results };
  }
}
