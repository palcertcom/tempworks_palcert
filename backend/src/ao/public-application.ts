import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OmitType } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { CreateApplicantDto } from '../applicants/dto/create-applicant.dto';
import {
  issuePublicUploadToken,
  verifyPublicUploadToken,
  publicApplicationMaxUploads,
} from '../applicants/public-application-capability';
import { TenantContext } from '../saas/context/als';
import type { Tx } from './access';
import { namedWrite } from './client';
import { requireOne } from './options';
import { StorageService } from '../common/storage/storage.service';
import { DocumentIdService } from '../documents/document-id.service';
import { decodeUploadFilename } from '../common/storage/multer.config';
import { contentMatchesDeclared, photoMimeOf } from '../common/storage/content-sniff';

export class PublicApplication extends OmitType(CreateApplicantDto, ['status', 'tenantId'] as const) {
  @IsString() @MaxLength(8192) recaptchaToken: string;
  @IsOptional() @IsString() applicationNotes?: string;
}
export async function captcha(token: string) {
  const secret = process.env.RECAPTCHA_SECRET_KEY;
  if (!secret) throw new ServiceUnavailableException('AO_CAPTCHA_CONFIG');
  if (!token) throw new BadRequestException('APPLICANT.CAPTCHA_REQUIRED');
  const response = await fetch('https://www.google.com/recaptcha/api/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret, response: token }),
    signal: AbortSignal.timeout(5000),
  });
  const verdict = (await response.json()) as { success?: boolean; hostname?: string };
  if (
    !response.ok ||
    verdict.success !== true ||
    !process.env.FRONTEND_URL ||
    verdict.hostname !== new URL(process.env.FRONTEND_URL).hostname
  )
    throw new BadRequestException('APPLICANT.CAPTCHA_FAILED');
}
const date = (v?: string) => {
  if (!v) return null;
  const value = new Date(v);
  if (!Number.isFinite(value.getTime())) throw new BadRequestException();
  return value;
};
const one = (n: number) => {
  if (n !== 1) throw new ConflictException();
};
export async function submit(tx: Tx, d: PublicApplication) {
  const hostTenant = TenantContext.optional()?.id;
  const job = d.jobAdId
    ? requireOne(
        await tx.$queryRaw<
          { tenantId: string }[]
        >`SELECT "tenantId" FROM job_ads WHERE id=${d.jobAdId} AND "deletedAt" IS NULL AND status='PUBLISHED' AND "tenantId" IS NOT NULL FOR SHARE`,
      )
    : null;
  const agency = d.agencyId
    ? requireOne(
        await tx.$queryRaw<
          { tenantId: string }[]
        >`SELECT "tenantId" FROM agencies WHERE id=${d.agencyId} AND "deletedAt" IS NULL AND "tenantId" IS NOT NULL FOR SHARE`,
      )
    : null;
  const tenant = hostTenant || job?.tenantId || agency?.tenantId;
  if ([job, agency].some((row) => row && row.tenantId !== tenant)) throw new ForbiddenException();
  // The unbranded form must resolve to an explicit server-side destination.
  const slug = process.env.AO1_PUBLIC_TENANT_SLUG;
  if (!tenant && !slug) throw new ServiceUnavailableException('AO_PUBLIC_DESTINATION');
  const { id: tenantId } = requireOne(
    tenant
      ? await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM tenants WHERE id=${tenant} AND status='ACTIVE' FOR SHARE`
      : await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM tenants WHERE slug=${slug} AND status='ACTIVE' FOR SHARE`,
  );
  if (d.jobTypeId)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM job_types WHERE id=${d.jobTypeId} AND "deletedAt" IS NULL AND "isActive" FOR SHARE`,
    );
  const now = new Date(),
    year = now.getUTCFullYear(),
    month = now.getUTCMonth() + 1;
  const stem = 'A' + year + String(month).padStart(2, '0');
  const serial = requireOne(
    await namedWrite(
      'identifier_sequences',
      () => tx.$queryRaw<
        { current: number }[]
      >`INSERT INTO identifier_sequences (id,prefix,year,month,"current")
 VALUES (${randomUUID()},'A',${year},${month},COALESCE((SELECT MAX(substring("leadNumber" FROM 8)::int) FROM applicants WHERE "leadNumber" ~ ${'^' + stem + '[0-9]+$'}),0)+1)
 ON CONFLICT (prefix,year,month) DO UPDATE SET "current"=GREATEST(identifier_sequences."current"+1,excluded."current") RETURNING "current"`,
    ),
  );
  const leadNumber = stem + String(serial.current).padStart(5, '0'),
    id = randomUUID(),
    app = d.applicationData ?? {};
  const residency =
    d.residencyStatus ||
    (app.workPermit?.hasWorkPermit === 'yes'
      ? 'Work Permit'
      : app.euResidence?.hasResidence === 'yes'
        ? 'EU Residence'
        : app.euVisa?.hasVisa === 'yes'
          ? 'EU Visa'
          : 'Other');
  const start = d.preferredStartDate || app.additionalInfo?.earliestStartDate;
  const citizenship = d.citizenship || d.nationality || app.personal?.citizenship || null;
  if ([citizenship, start].some((v) => v != null && typeof v !== 'string')) throw new BadRequestException();
  one(
    await namedWrite(
      'create-applicant',
      () => tx.$executeRaw`INSERT INTO applicants
 (id,"tenantId","jobAdId","agencyId","jobTypeId","leadNumber",tier,status,source,"firstName","middleName","lastName",email,phone,nationality,citizenship,gender,
 "dateOfBirth","countryOfBirth","cityOfBirth","hasDrivingLicense","residencyStatus","hasNationalInsurance","nationalInsuranceNumber","hasWorkAuthorization",
 "workAuthorizationType","workAuthorizationExpiry","preferredStartDate",availability,"willingToRelocate","preferredLocations","salaryExpectation",notes,"applicationData","updatedAt")
 VALUES (${id},${tenantId},${d.jobAdId || null},${d.agencyId ?? null},${d.jobTypeId ?? null},${leadNumber},'LEAD','NEW','SELF_APPLIED',
 ${d.firstName},${d.middleName ?? null},${d.lastName},${d.email},${d.phone},${d.nationality || citizenship},${citizenship},${d.gender ?? null}::"Gender",
 ${date(d.dateOfBirth)},${d.countryOfBirth ?? null},${d.cityOfBirth ?? null},${d.hasDrivingLicense ?? app.drivingLicense?.hasDrivingLicense === 'yes'},${residency},
 ${d.hasNationalInsurance ?? false},${d.nationalInsuranceNumber ?? null},${d.hasWorkAuthorization ?? false},${d.workAuthorizationType ?? null},${date(d.workAuthorizationExpiry)},
 ${date(start)},${d.availability || start || 'Immediate'},${d.willingToRelocate ?? false},${d.preferredLocations ?? null},${d.salaryExpectation ?? null},
 ${d.notes || (d.applicationNotes ? '[Submitted] ' + d.applicationNotes : null)},${JSON.stringify(app)}::jsonb,clock_timestamp())`,
    ),
  );
  return { id, leadNumber, ...issuePublicUploadToken(id) };
}
export type Attachment = {
  entityId: string;
  uploadToken: string;
  documentTypeName?: string;
  name?: string;
  sectionKey?: string;
};
const types: Record<string, string> = {
  drivingLicense: 'Driving License',
  passport: 'Passport',
  idCard: 'National ID Card',
  euVisa: 'EU Visa',
  euResidence: 'EU Residence',
  euWorkPermit: 'EU Work Permit',
  workPermit: 'EU Work Permit',
  homeCriminalRecord: 'Criminal Record',
  euCriminalRecord: 'Criminal Record',
  firstAid: 'First Aid Certificate',
};
export async function upload(
  tx: Tx,
  file: Express.Multer.File,
  d: Attachment,
  storage: StorageService,
  ids: DocumentIdService,
) {
  const id = d.entityId;
  if (
    !file ||
    typeof id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(id) ||
    Object.values(d).some((x) => typeof x !== 'string')
  )
    throw new BadRequestException();
  if (!verifyPublicUploadToken(d.uploadToken, id)) throw new ForbiddenException();
  const photo = d.documentTypeName?.toLowerCase().includes('photo');
  const mime = photo ? photoMimeOf(file.buffer) : file.mimetype;
  if (!mime || (!photo && !contentMatchesDeclared(file.buffer, mime)))
    throw new BadRequestException('DOCUMENT.CONTENT_TYPE_MISMATCH');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:public-upload:' + id},0))`;
  const a = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT a."tenantId",a."photoUrl",a."agencyId" FROM applicants a JOIN tenants t ON t.id=a."tenantId"
 WHERE a.id=${id} AND a."deletedAt" IS NULL AND a.tier='LEAD' AND a.status='NEW' AND a.source='SELF_APPLIED' AND t.status='ACTIVE' FOR UPDATE OF a FOR SHARE OF t`,
  );
  if (a.agencyId)
    requireOne(
      await tx.$queryRaw<
        any[]
      >`SELECT id FROM agencies WHERE id=${a.agencyId} AND "tenantId"=${a.tenantId} AND "deletedAt" IS NULL FOR SHARE`,
    );
  if (TenantContext.optional()?.id && TenantContext.optional()?.id !== a.tenantId)
    throw new NotFoundException();
  if (!verifyPublicUploadToken(d.uploadToken, id)) throw new ForbiddenException();
  const name = decodeUploadFilename(d.name || file.originalname);
  if (photo) {
    if (a.photoUrl !== null) throw new ConflictException('DOCUMENT.PHOTO_EXISTS');
    const item = await storage.uploadFile(file.buffer, {
      keyPrefix: 'applicants/' + id + '/photos',
      originalName: file.originalname,
      contentType: mime,
      inline: true,
    });
    one(
      await namedWrite(
        'applicants',
        () => tx.$executeRaw`UPDATE applicants SET "photoUrl"=${item.url},"updatedAt"=clock_timestamp()
      WHERE id=${id} AND "photoUrl" IS NULL AND "tenantId"=${a.tenantId}`,
      ),
    );
    return { id: null, hasPhoto: true, name };
  }
  if (
    (await tx.document.count({ where: { entityType: 'APPLICANT', entityId: id, deletedAt: null } })) >=
    publicApplicationMaxUploads()
  )
    throw new HttpException('DOCUMENT.PUBLIC_UPLOAD_LIMIT', 429);
  const section = d.sectionKey ?? '';
  const hint = section.startsWith('required:')
    ? section.slice(9)
    : Object.prototype.hasOwnProperty.call(types, section)
      ? types[section]
      : '';
  const typeName = d.documentTypeName || 'Other';
  const typ = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id FROM document_types WHERE "deletedAt" IS NULL AND "isActive" AND lower(name) IN (lower(${hint}),lower(${typeName}),'other')
 ORDER BY CASE WHEN lower(name)=lower(${hint}) THEN 1 WHEN lower(name)=lower(${typeName}) THEN 2 ELSE 3 END,id LIMIT 1 FOR SHARE`,
  );
  const uploader = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT u.id FROM users u JOIN agencies g ON g.id=u."agencyId" JOIN roles r ON r.id=u."roleId"
 JOIN tenant_memberships m ON m."userId"=u.id AND m."tenantId"=g."tenantId"
 WHERE g."tenantId"=${a.tenantId} AND g."deletedAt" IS NULL AND u.status='ACTIVE' AND m.status='ACTIVE' AND u."deletedAt" IS NULL AND r.name='System Admin'
 ORDER BY u."createdAt",u.id LIMIT 1 FOR SHARE OF u,g,m,r`,
  );
  const docId = await ids.generate(id, 'APPLICANT', typ.id, tx),
    doc = randomUUID();
  const item = await storage.uploadFile(file.buffer, {
    keyPrefix: 'documents/APPLICANT/' + id + '/' + typ.id,
    originalName: file.originalname,
    contentType: mime,
    inline: false,
  });
  one(
    await namedWrite(
      'create-document',
      () => tx.$executeRaw`INSERT INTO documents
 (id,"docId",name,"documentTypeId","entityType","entityId","tenantId","fileUrl","mimeType","fileSize",status,"uploadedById","updatedAt")
 VALUES(${doc},${docId},${name},${typ.id},'APPLICANT',${id},${a.tenantId},${item.url},${mime},${file.size},'PENDING',${uploader.id},clock_timestamp())`,
    ),
  );
  return { id: doc, docId, name };
}
