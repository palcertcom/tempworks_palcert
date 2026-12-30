import { notificationWriter } from './notification-writer';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  assertConversionPersonalData,
  extractApplicantAddressForConversion,
  missingAddressFields,
  conversionEmergencyContact,
  missingEmergencyContactError,
  conversionForeignCounts,
} from '../applicants/applicants.service';
import { ConvertToEmployeeDto } from '../applicants/dto/convert-to-employee.dto';
import { lockConversionAppointments } from '../appointments/appointments.service';
import { guardEmployeeFinanceMonths } from '../finance/finance-payroll-lock';
import { Actor, Tx, actor } from './access';
import { hr, audit } from './options';
import { saveEmployee } from './employee-write';
import { patchApplicant } from './applicant';
import { namedWrite } from './client';

export async function convert(tx: Tx, u: Actor, a: any, d: Partial<ConvertToEmployeeDto>, override?: string) {
  await actor(tx, u, 'applicants:convert', hr);
  if (a.tier !== 'CANDIDATE' || a.approvalStatus !== 'APPROVED') throw new ForbiddenException();
  if (a.convertedToEmployeeId) throw new ConflictException();
  if (override && override !== a.agencyId) {
    if (!u.agencyIsSystem) throw new ForbiddenException();
    if (
      !(
        await tx.$queryRaw<
          any[]
        >`SELECT id FROM agencies WHERE id=${override} AND status='ACTIVE' AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`
      ).length
    )
      throw new NotFoundException();
  }
  const id = a.id,
    t = u.tenantId;
  assertConversionPersonalData(a, id);
  const source = extractApplicantAddressForConversion(a.applicationData);
  const address = {
    addressLine1: d.addressLine1?.trim() || source.addressLine1,
    addressLine2: d.addressLine2?.trim() || source.addressLine2,
    city: d.city?.trim() || source.city,
    country: d.country?.trim() || source.country,
    postalCode: d.postalCode?.trim() || source.postalCode,
  };
  if (missingAddressFields(address).length) throw new BadRequestException('Missing address fields');
  const emergency = conversionEmergencyContact(d, a.applicationData);
  if (emergency.missing.length) throw missingEmergencyContactError(emergency.missing, id);
  if (Object.values(await conversionForeignCounts(tx, id, t)).some((x) => x > 0))
    throw new ConflictException('Conflicting records');
  const appointments = await lockConversionAppointments(tx, id, t);
  const finance = await tx.$queryRaw<
    any[]
  >`SELECT id,"applicantId","transactionDate","deductionDate" FROM financial_records WHERE "entityId"=${id} AND "entityType"='APPLICANT' AND "deletedAt" IS NULL FOR UPDATE`;
  if (finance.some((f) => f.applicantId && f.applicantId !== id)) throw new ConflictException();
  const [bad] = await tx.$queryRaw<
    any[]
  >`SELECT id FROM private_profile_notes WHERE "ownerId"=${id} AND "ownerType" IN ('CANDIDATE','APPLICANT') AND "tenantId"<>${t} UNION ALL SELECT id FROM applicant_financial_profiles WHERE "applicantId"=${id} AND "employeeId" IS NOT NULL UNION ALL SELECT id FROM compliance_alerts WHERE "entityType"='APPLICANT' AND "entityId"=${id} AND "tenantId"<>${t} LIMIT 1`;
  if (bad) throw new ConflictException();
  const employee = await saveEmployee(tx, u, {
    ...address,
    firstName: a.firstName,
    lastName: a.lastName,
    email: a.email,
    phone: a.phone,
    nationality: a.nationality.trim(),
    dateOfBirth: a.dateOfBirth.toISOString(),
    agencyId: override ?? a.agencyId ?? undefined,
    jobTypeId: a.jobTypeId ?? undefined,
    licenseNumber: d.licenseNumber,
    licenseCategory: d.licenseCategory,
    yearsExperience: d.yearsExperience ?? 0,
    emergencyContact: emergency.emergencyContact,
    emergencyPhone: emergency.emergencyPhone,
    notes: a.notes ?? undefined,
    status: 'ONBOARDING',
  } as any);
  const e = employee.id,
    at = new Date();
  if (
    (await namedWrite(
      'employees',
      () =>
        tx.$executeRaw`UPDATE employees SET "createdById"=${a.createdById ?? null},"leadNumber"=${a.leadNumber},"candidateNumber"=${a.candidateNumber},"candidateConvertedAt"=${a.candidateConvertedAt},"employeeConvertedAt"=${at},"applicationData"=${a.applicationData == null ? null : JSON.stringify(a.applicationData)}::jsonb,source=${a.source ?? 'STAFF_CREATED'},"photoUrl"=${a.photoUrl} WHERE id=${e} AND "tenantId"=${t}`,
    )) !== 1
  )
    throw new ConflictException();
  if (finance.length) {
    const keys = finance.map((f) => f.id);
    const deductions = await tx.$queryRaw<
      any[]
    >`SELECT "tenantId","deductionDate" FROM financial_record_deductions WHERE "financialRecordId"=ANY(${keys}::text[]) FOR SHARE`;
    const attachments = await tx.$queryRaw<
      any[]
    >`SELECT "tenantId" FROM financial_record_attachments WHERE "financialRecordId"=ANY(${keys}::text[]) FOR SHARE`;
    if ([...deductions, ...attachments].some((r) => r.tenantId && r.tenantId !== t))
      throw new ConflictException();
    const own = await guardEmployeeFinanceMonths(tx, e, [
      ...finance.flatMap((f) => [f.transactionDate, f.deductionDate]),
      ...deductions.map((x) => x.deductionDate),
    ]);
    if (own?.tenantId !== t) throw new ConflictException();
    if (
      (await namedWrite(
        'convert-financial_records',
        () =>
          tx.$executeRaw`UPDATE financial_records SET "entityType"='EMPLOYEE',"entityId"=${e},"applicantId"=${id},"updatedAt"=now() WHERE "entityType"='APPLICANT' AND "entityId"=${id} AND "deletedAt" IS NULL AND ("tenantId"=${t} OR "tenantId" IS NULL)`,
      )) !== finance.length
    )
      throw new ConflictException();
  }
  await namedWrite(
    'convert-applicant_financial_profiles',
    () =>
      tx.$executeRaw`UPDATE applicant_financial_profiles SET "employeeId"=${e},"updatedAt"=now() WHERE "applicantId"=${id} AND "employeeId" IS NULL`,
  );
  await namedWrite(
    'documents',
    () =>
      tx.$executeRaw`UPDATE documents SET "entityType"='EMPLOYEE',"entityId"=${e},"updatedAt"=now() WHERE "entityType"='APPLICANT' AND "entityId"=${id} AND "deletedAt" IS NULL AND ("tenantId"=${t} OR "tenantId" IS NULL)`,
  );
  await namedWrite(
    'edit-alert',
    () =>
      tx.$executeRaw`UPDATE compliance_alerts SET "entityType"='EMPLOYEE',"entityId"=${e} WHERE "entityType"='APPLICANT' AND "entityId"=${id} AND ("tenantId"=${t} OR "tenantId" IS NULL)`,
  );
  await tx.$executeRaw`UPDATE profile_notes SET "originalOwnerType"=coalesce("originalOwnerType","ownerType"),"originalOwnerId"=coalesce("originalOwnerId","ownerId"),"ownerType"='EMPLOYEE',"ownerId"=${e} WHERE "ownerType" IN ('APPLICANT','CANDIDATE') AND "ownerId"=${id} AND ("tenantId"=${t} OR "tenantId" IS NULL)`;
  await tx.$executeRaw`UPDATE private_profile_notes SET "ownerType"='EMPLOYEE',"ownerId"=${e},"updatedAt"=now() WHERE "ownerType" IN ('APPLICANT','CANDIDATE') AND "ownerId"=${id} AND "tenantId"=${t}`;
  await tx.$executeRaw`UPDATE document_procurements SET "ownerType"='EMPLOYEE',"ownerId"=${e},"updatedAt"=now() WHERE "ownerType"='APPLICANT' AND "ownerId"=${id} AND "tenantId"=${t}`;
  for (const key of appointments) {
    if (
      (await namedWrite(
        'convert-appointments',
        () =>
          tx.$executeRaw`UPDATE appointments SET "ownerType"='EMPLOYEE',"employeeId"=${e},"convertedAt"=${at},version=version+1,"updatedAt"=${at} WHERE id=${key} AND "applicantId"=${id} AND "tenantId"=${t} AND "ownerType"='APPLICANT'`,
      )) !== 1
    )
      throw new ConflictException();
    await tx.$executeRaw`INSERT INTO appointment_events(id,"appointmentId",action,"actorId",version,details,"createdAt") SELECT ${randomUUID()},id,'CONVERTED',${u.id},version,${JSON.stringify({ applicantId: id, employeeId: e })}::jsonb,${at} FROM appointments WHERE id=${key} AND "tenantId"=${t}`;
  }
  await patchApplicant(
    tx,
    u,
    a,
    {
      deletedAt: at,
      convertedToEmployeeId: e,
      employeeConvertedAt: at,
      ...(override ? { agencyId: override } : {}),
    },
    'CONVERT_TO_EMPLOYEE',
  );
  await audit(tx, u, 'EMPLOYEE_FROM_CANDIDATE', e);
  const created = await tx.employee.findUniqueOrThrow({ where: { id: e } });
  const fullName = [created.firstName, created.lastName].filter(Boolean).join(' ');
  await notificationWriter(tx, t, 'EMPLOYEE_ONBOARDED').notifyUsersByRoles(
    ['System Admin', 'HR Manager', 'Recruiter'], 'EMPLOYEE_ONBOARDED', 'New employee onboarded',
    (fullName || 'A new employee') + ' was onboarded (' + employee.employeeNumber + ').',
    'EMPLOYEE', e, {
      titleKey: 'events.employeeOnboarded.title', messageKey: 'events.employeeOnboarded.body',
      params: { fullName, employeeNumber: employee.employeeNumber },
    },
  );
  return {
    employee: created,
    employeeNumber: employee.employeeNumber,
    message: 'Applicant successfully converted to employee',
  };
}
