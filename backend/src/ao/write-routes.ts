import { SessionTokensService } from '../auth/session-tokens.service';
import { audit } from './options';
import { Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import { OwnAccount } from '../auth/decorators/own-account.decorator';
import { UpdateProfileDto } from '../users/dto/update-profile.dto';
import { UpdatePreferencesDto } from '../users/dto/update-preferences.dto';
import {
  assertIanaTimeZone,
  normalizeOwnLanguage,
  validateProfileNotificationPrefs,
  OWN_LANGUAGES,
} from '../users/own-account-preferences';
import { assignCandidate, assignmentRoles } from './assign-candidate';
import { AssignCandidateToWorkflowDto } from '../pipeline/dto/create-pipeline.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { UseInterceptors, UploadedFile } from '@nestjs/common';
import { StorageService } from '../common/storage/storage.service';
import { EmailService } from '../email/email.service';
import { DocumentIdService } from '../documents/document-id.service';
import { memoryUpload, DOCUMENT_MIME } from '../common/storage/multer.config';
import { captcha, PublicApplication, submit, upload, type Attachment } from './public-application';
import { saveEmployee } from './employee-write';
import { CreateEmployeeDto } from '../employees/dto/create-employee.dto';
import { UpdateEmployeeDto } from '../employees/dto/update-employee.dto';
import { AGENCY_EDIT_ROLES } from '../employees/employee-agency-edit';
import { Public } from '../common/decorators/public.decorator';
import { ModuleRef } from '@nestjs/core';
import { LoginV2Dto } from '../auth/dto/login-v2.dto';
import { ForbiddenException, UnauthorizedException, Header } from '@nestjs/common';
import { LoginDto } from '../auth/dto/login.dto';
import { RefreshTokenDto } from '../auth/dto/refresh-token.dto';
import { TwoFactorVerifyDto, TwoFactorResendDto } from '../auth/dto/session.dto';
import { ServiceUnavailableException, Logger } from '@nestjs/common';
const recoveryLog = new Logger('R2Recovery');
import { loginUnderLocks, type SessionCommand } from './write-session';
// The lab admits specific operations, never a writable general-purpose client.
import {
  Body,
  Controller,
  Patch,
  Post,
  Delete,
  HttpCode,
  Param,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Recovery, recover } from './recovery';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ForgotPasswordDto } from '../auth/dto/forgot-password.dto';
import { ActivateAccountDto, ResetPasswordDto } from '../auth/dto/reset-password.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import { credentialPrefix } from '../auth/session-tokens.service';
import type { PrismaService } from '../prisma/prisma.service';
import { Actor, Tx, actor, lockOwnSession, owner } from './access';
import { AoAdmission } from './admission';
import { exact, Fields, str, yes, requireOne, checkDocumentRole, hr, admins } from './options';
import { namedWrite } from './client';
import { inAuthorizedWrite } from './fence';
import { agencyLock, writeParents } from './write-check';
import { parent } from './references';

class ChainMoved extends Error {}
type Kind = 'EMPLOYEE' | 'APPLICANT';
const changed = (n: number) => {
  if (n !== 1) throw new ConflictException('AO_STALE_ROW');
};
const own = (u: Actor, agency: string) => {
  if (!u.agencyIsSystem && agency !== u.agencyId) throw new NotFoundException();
};
async function record(tx: Tx, u: Actor, action: string, entity: string, id: string, details: object = {}) {
  changed(
    await namedWrite(
      'audit_logs',
      () => tx.$executeRaw`INSERT INTO audit_logs(id,"userId","tenantId",action,entity,"entityId",changes,"createdAt")
 VALUES(${randomUUID()},${u.id},${u.tenantId},${action},${entity},${id},${JSON.stringify(details)}::jsonb,clock_timestamp())`,
    ),
  );
}
export class R2Writes {
  constructor(
    private readonly db: PrismaService,
    private readonly lease: AoAdmission,
  ) {}
  private async transaction<T>(run: (tx: Tx) => Promise<T>, retrySafe = true): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.db.$transaction(
          async (tx) => {
            await this.lease.guard(tx, true);
            const result = await inAuthorizedWrite(() => run(tx));
            await this.lease.guard(tx, true);
            return result;
          },
          { isolationLevel: 'ReadCommitted', timeout: 12000 },
        );
      } catch (e) {
        const retry =
          e instanceof ChainMoved || e?.code === 'P2034' || ['40001', '40P01'].includes(e?.meta?.code);
        if (!retry || !retrySafe) throw e;
        if (attempt) throw new ConflictException('AO_CONCURRENT_CHANGE');
      }
    }
    throw new ConflictException();
  }
  // A roleless entry membership must still allow its authenticated user to leave.
  switchTenant(u: Actor, d: { tenantId: string }, tokens: SessionTokensService) {
    return this.transaction(async (tx) => {
      if (!u?.sessionId || !u.id) throw new UnauthorizedException();
      const [m] = await tx.$queryRaw<
        any[]
      >`SELECT m.id,x.email,r.name AS role FROM tenant_memberships m JOIN tenants t ON m."tenantId"=t.id JOIN users x ON m."userId"=x.id JOIN roles r ON r.id=x."roleId" WHERE m."userId"=${u.id} AND x.status='ACTIVE' AND x."deletedAt" IS NULL AND starts_with(x."refreshToken",${credentialPrefix(u.sessionId)}) AND t.id=${d.tenantId} AND m.status='ACTIVE' AND t.status='ACTIVE' AND r."deletedAt" IS NULL FOR UPDATE OF x FOR SHARE OF m,t,r`;
      if (!m) throw new UnauthorizedException('AUTH.TENANT_MEMBERSHIP_REQUIRED');
      const subject = {
        userId: u.id,
        tenantId: d.tenantId,
        membershipId: m.id,
        email: m.email,
        role: m.role,
      };
      const session = await tokens.issue(subject);
      const count = await namedWrite(
        'users',
        () =>
          tx.$executeRaw`UPDATE users SET "refreshToken"=${session.storedCredential},"updatedAt"=now() WHERE id=${u.id} AND starts_with("refreshToken",${credentialPrefix(u.sessionId)}) AND status='ACTIVE' AND "deletedAt" IS NULL`,
      );
      if (count !== 1) throw new UnauthorizedException();
      await audit(tx, { ...u, tenantId: d.tenantId }, 'TENANT_SWITCH', u.id);
      return {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        tenantId: d.tenantId,
        membershipId: m.id,
      };
    });
  }
  private async lockPerson(tx: Tx, u: Actor, kind: Kind, id: string, write: boolean) {
    const hint = requireOne(
      kind === 'EMPLOYEE'
        ? await tx.$queryRaw<any[]>`SELECT "agencyId" FROM employees WHERE id=${id}`
        : await tx.$queryRaw<any[]>`SELECT "agencyId" FROM applicants WHERE id=${id}`,
    );
    own(u, hint.agencyId);
    for (const a of [...new Set([u.agencyId, hint.agencyId].filter(Boolean))].sort())
      await agencyLock(tx, u, a);
    if (write) {
      if (kind === 'EMPLOYEE')
        requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id FROM employees WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
        );
      else
        requireOne(
          await tx.$queryRaw<
            any[]
          >`SELECT id FROM applicants WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
        );
    }
    const current = await owner(tx, kind, id, u.tenantId);
    if (hint.agencyId !== current.agencyId) throw new ChainMoved();
    return current;
  }
  manager(u: Actor, id: string, userId: string) {
    return this.transaction(async (tx) => {
      own(u, id);
      const row = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "managerId" FROM agencies WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
      );
      const data = { managerId: userId };
      await writeParents(tx, u, 'agencies', { id, tenantId: u.tenantId, ...data }, data);
      await actor(tx, u, 'agencies:update', admins);
      if (row.managerId !== userId) {
        changed(
          await namedWrite(
            'agencies',
            () =>
              tx.$executeRaw`UPDATE agencies SET "managerId"=${userId},"updatedAt"=clock_timestamp() WHERE id=${id} AND "tenantId"=${u.tenantId}`,
          ),
        );
        await record(tx, u, 'SET_AGENCY_MANAGER', 'Agency', id, data);
      }
      return { id, ...data };
    });
  }
  assign(u: Actor, id: string, ownerUserId: string | null) {
    return this.transaction(async (tx) => {
      const source = await this.lockPerson(tx, u, 'APPLICANT', id, true);
      const data = { ownerUserId };
      await writeParents(tx, u, 'applicants', { ...source, ...data }, data);
      await actor(tx, u, 'applicants:update', hr);
      const current = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "ownerUserId" FROM applicants WHERE id=${id} AND "tenantId"=${u.tenantId}`,
      );
      if (current.ownerUserId !== ownerUserId) {
        changed(
          await namedWrite(
            'applicants',
            () =>
              tx.$executeRaw`UPDATE applicants SET "ownerUserId"=${ownerUserId},"updatedAt"=clock_timestamp() WHERE id=${id} AND "tenantId"=${u.tenantId}`,
          ),
        );
        await record(tx, u, 'ASSIGN_OWNER', 'Applicant', id, {
          previousOwnerId: current.ownerUserId,
          ownerUserId,
        });
      }
      return { id, ...data };
    });
  }
  profile(u: Actor, id: string, locked: boolean) {
    return this.transaction(async (tx) => {
      const source = await this.lockPerson(tx, u, 'EMPLOYEE', id, true);
      // Same-agency access grants visibility only. For an external
      // principal an explicit edit grant must survive to commit.
      {
        const [grant] = await tx.$queryRaw<any[]>`SELECT "canEdit" FROM employee_agency_access
       WHERE "employeeId"=${id} AND "agencyId"=${u.agencyId} FOR SHARE`;
        if (!grant?.canEdit) throw new ForbiddenException();
      }
      const data = { profileLockedBy: locked ? u.id : null };
      await writeParents(tx, u, 'employees', { ...source, ...data }, data);
      await actor(tx, u, 'employees:update', hr);
      const r = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "profileLocked" FROM employees WHERE id=${id} AND "tenantId"=${u.tenantId}`,
      );
      if (r.profileLocked !== locked) {
        changed(
          await namedWrite(
            'employees',
            () => tx.$executeRaw`UPDATE employees SET "profileLocked"=${locked},"profileLockedBy"=${data.profileLockedBy},
     "profileLockedAt"=CASE WHEN ${locked} THEN clock_timestamp() ELSE NULL END,"updatedAt"=clock_timestamp()
     WHERE id=${id} AND "tenantId"=${u.tenantId}`,
          ),
        );
        await record(tx, u, 'EMPLOYEE_PROFILE_LOCK', 'Employee', id, { locked });
      }
      return { id, profileLocked: locked };
    });
  }
  mute(u: Actor, id: string, reason: string | null) {
    return this.transaction(async (tx) => {
      const hint = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "entityType","entityId" FROM documents WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL`,
      );
      if (!['EMPLOYEE', 'APPLICANT'].includes(hint.entityType)) throw new NotFoundException();
      await this.lockPerson(tx, u, hint.entityType, hint.entityId, false);
      const d = requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT "tenantId","entityType","entityId","documentTypeId","notificationsMutedAt","notificationsMutedById","notificationsMuteReason","docId","archivedAt" FROM documents WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
      );
      if (hint.entityType !== d.entityType || hint.entityId !== d.entityId) throw new ChainMoved();
      if (d.archivedAt) throw new ConflictException();
      const data = { notificationsMutedById: reason ? u.id : null };
      await writeParents(tx, u, 'documents', { ...d, ...data }, data);
      await parent(tx, u, 'document_procurements.documentTypeId', d.documentTypeId);
      await actor(tx, u, 'documents:update', hr);
      await actor(tx, u, 'documents:read');
      await actor(tx, u, d.entityType === 'EMPLOYEE' ? 'employees:read' : 'applicants:read');
      await checkDocumentRole(tx, u, d.documentTypeId, true);
      if (!reason && !d.notificationsMutedAt) return { id, muted: false, changed: false };
      const at = reason ? new Date() : null;
      changed(
        await namedWrite(
          'documents',
          () => tx.$executeRaw`UPDATE documents SET "notificationsMutedAt"=${at},
     "notificationsMutedById"=${data.notificationsMutedById},"notificationsMuteReason"=${reason},"updatedAt"=clock_timestamp() WHERE id=${id} AND "tenantId"=${u.tenantId}`,
        ),
      );
      const pending = reason
        ? await namedWrite(
            'notification_email_outbox',
            () => tx.$executeRaw`UPDATE notification_email_outbox SET status='CANCELLED',"lastError"='document notifications muted'
      WHERE "tenantId"=${u.tenantId} AND "documentId"=${id} AND status='PENDING' AND ("eventClass"='EXPIRY' OR "eventType" IN ('DOCUMENT_EXPIRING_SOON','DOCUMENT_EXPIRED'))`,
          )
        : 0;
      const [alerts] = await tx.$queryRaw<
        any[]
      >`SELECT count(*)::int AS n FROM compliance_alerts WHERE "documentId"=${id} AND "tenantId"=${u.tenantId} AND status IN ('OPEN','ACKNOWLEDGED')`;
      await record(
        tx,
        u,
        reason ? 'DOCUMENT_NOTIFICATIONS_MUTED' : 'DOCUMENT_NOTIFICATIONS_UNMUTED',
        'Document',
        id,
        {
          docId: d.docId ?? null,
          previous: d.notificationsMutedAt
            ? {
                mutedAt: d.notificationsMutedAt,
                mutedById: d.notificationsMutedById,
                reason: d.notificationsMuteReason,
              }
            : null,
          ...(reason
            ? { at, pendingEmailsCancelled: pending, openAlertsKept: alerts.n, reason }
            : { cause: 'MANUAL' }),
        },
      );
      return {
        id,
        muted: !!reason,
        changed: true,
        mutedAt: at,
        reason,
        openAlertsKept: alerts.n,
        pendingEmailsCancelled: pending,
      };
    });
  }
  async publicSubmit(dto: PublicApplication, modules: ModuleRef) {
    await this.transaction(async () => undefined);
    await captcha(dto.recaptchaToken);
    const saved = await this.transaction((tx) => submit(tx, dto));
    const email = modules.get(EmailService, { strict: false });
    if (process.env.RESEND_API_KEY)
      void email
        .sendApplicationConfirmation(
          dto.email,
          dto.firstName + ' ' + dto.lastName,
          saved.leadNumber,
          dto.applicationData ?? {},
        )
        .catch(() => undefined);
    return saved;
  }
  publicUpload(file: Express.Multer.File, d: Attachment, modules: ModuleRef) {
    const storage = modules.get(StorageService, { strict: false });
    const ids = modules.get(DocumentIdService, { strict: false });
    return this.transaction((tx) => upload(tx, file, d, storage, ids), false);
  }
  workflow(u: Actor, dto: AssignCandidateToWorkflowDto) {
    return this.transaction((tx) => assignCandidate(tx, u, dto));
  }
  employee(u: Actor, dto: Partial<CreateEmployeeDto>, id?: string) {
    return this.transaction((tx) => saveEmployee(tx, u, dto, id));
  }
  ownAccount(u: Actor, profile: UpdateProfileDto | null, prefs: UpdatePreferencesDto | null) {
    return this.transaction(async (tx) => {
      requireOne(
        await tx.$queryRaw<any[]>`SELECT id FROM users WHERE id=${u.id} AND "deletedAt" IS NULL FOR UPDATE`,
      );
      await actor(tx, u);
      const updates: Prisma.Sql[] = [];
      const fields: string[] = [];
      if (profile) {
        for (const key of [
          'phone',
          'citizenship',
          'addressLine1',
          'addressLine2',
          'city',
          'country',
          'postalCode',
        ] as const) {
          if (profile[key] === undefined) continue;
          updates.push(Prisma.sql`${Prisma.raw('"' + key + '"')}=${profile[key]}`);
          fields.push(key);
        }
        if (profile.dateOfBirth !== undefined) {
          updates.push(
            Prisma.sql`"dateOfBirth"=${profile.dateOfBirth === null ? null : new Date(profile.dateOfBirth)}::timestamp`,
          );
          fields.push('dateOfBirth');
        }
        if (profile.gender !== undefined) {
          updates.push(Prisma.sql`gender=${profile.gender}::"Gender"`);
          fields.push('gender');
        }
      } else if (prefs) {
        if (prefs.preferredLanguage !== undefined) {
          const language = normalizeOwnLanguage(prefs.preferredLanguage);
          if (!OWN_LANGUAGES.includes(language)) throw new BadRequestException();
          updates.push(Prisma.sql`"preferredLanguage"=${language}`);
          fields.push('preferredLanguage');
        }
        if (prefs.timeZone !== undefined) {
          updates.push(Prisma.sql`"timeZone"=${assertIanaTimeZone(prefs.timeZone)}`);
          fields.push('timeZone');
        }
        if (prefs.notificationPrefs !== undefined) {
          updates.push(
            Prisma.sql`"notificationPrefs"=${JSON.stringify(validateProfileNotificationPrefs(prefs.notificationPrefs))}::jsonb`,
          );
          fields.push('notificationPrefs');
        }
      }
      if (!updates.length) throw new BadRequestException();
      changed(
        await namedWrite('users', () =>
          tx.$executeRaw(Prisma.sql`UPDATE users SET ${Prisma.join(updates)},"updatedAt"=now()
       WHERE id=${u.id} AND "deletedAt" IS NULL AND starts_with("refreshToken",${credentialPrefix(u.sessionId)})`),
        ),
      );
      await record(tx, u, profile ? 'UPDATE_PROFILE' : 'UPDATE_PREFERENCES', 'User', u.id, { fields });
      return requireOne(
        await tx.$queryRaw<
          any[]
        >`SELECT id,email,"firstName","middleName","lastName",phone,"dateOfBirth",gender::text,citizenship,
        "addressLine1","addressLine2",city,country,"postalCode","jobTitle",department,"photoUrl","preferredLanguage","timeZone","notificationPrefs","updatedAt"
        FROM users WHERE id=${u.id} AND "deletedAt" IS NULL`,
      );
    });
  }
  async recovery(cmd: Recovery, modules: ModuleRef) {
    const out = await this.transaction((tx) => recover(tx, modules, cmd), false);
    if (!out.deliver || cmd.kind === 'link') return out.result;
    const delivered = this.deliverRecovery(out.deliver, out.record);
    // The public answer never waits for the provider: its latency would tell
    // an existing account from an unknown address.
    if (cmd.kind === 'forgot') return out.result;
    if (!(await delivered)) {
      if (cmd.kind === 'admin')
        throw new ServiceUnavailableException({ code: 'AUTH.RESET_DELIVERY_FAILED', message: 'Password reset email delivery was not confirmed.' });
      if (cmd.kind === 'resend') throw new ServiceUnavailableException('Delivery unavailable');
    }
    return out.result;
  }
  // Sends after commit, then records whether the provider accepted the link
  // (acceptance only: mailbox delivery is not observable here). Never rejects.
  private async deliverRecovery(
    deliver: () => Promise<boolean>,
    r?: { operation: string; actor: string; tenantId: string; subject: string } | null,
  ) {
    const accepted = await deliver().catch(() => false);
    if (r)
      await this.transaction((tx) =>
        audit(
          tx,
          { id: r.actor, tenantId: r.tenantId } as Actor,
          r.operation + (accepted ? '_EMAIL_ACCEPTED' : '_EMAIL_NOT_ACCEPTED'),
          r.subject,
        ),
      ).catch(() => recoveryLog.error('Recovery delivery outcome not recorded'));
    if (!accepted) recoveryLog.warn('Recovery email not accepted by the provider');
    return accepted;
  }
  async login(dto: SessionCommand, modules: ModuleRef) {
    const outcome = await this.transaction((tx) => loginUnderLocks(tx, dto, modules));
    if (!outcome) throw new UnauthorizedException('Invalid credentials');
    // No outbound effect before commit or on a transaction retry.
    if (outcome.deliver)
      try {
        await outcome.deliver();
      } catch {
        throw new ServiceUnavailableException('AO_SECOND_FACTOR_DELIVERY');
      }
    return outcome.result;
  }
  logout(u: Actor) {
    return this.transaction(async (tx) => {
      requireOne(await tx.$queryRaw<any[]>`SELECT id FROM users WHERE id=${u.id} FOR UPDATE`);
      await lockOwnSession(tx, u);
      changed(
        await namedWrite(
          'users',
          () =>
            tx.$executeRaw`UPDATE users SET "refreshToken"=NULL,"updatedAt"=clock_timestamp() WHERE id=${u.id} AND starts_with("refreshToken",${credentialPrefix(u.sessionId)})`,
        ),
      );
      await record(tx, u, 'LOGOUT', 'User', u.id);
      return { message: 'Logged out' };
    });
  }
}

class PublicRecoveryDto extends ForgotPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8192)
  recaptchaToken: string;
}

@Controller()
export class R2WriteRoutes {
  @Public()
  @Post('auth/activate')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  activate(@Body() d: ActivateAccountDto) {
    return this.writes.recovery({ kind: 'activate', token: d.token, password: d.password }, this.modules);
  }
  @Public()
  @Post('auth/reset-password')
  @HttpCode(200)
  reset(@Body() d: ResetPasswordDto) {
    return this.writes.recovery({ kind: 'reset', token: d.token, password: d.newPassword }, this.modules);
  }
  @Public()
  @Post('auth/forgot-password')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async forgot(@Body() d: PublicRecoveryDto) {
    // Check the one-use token before account lookup and outside transaction retries.
    try {
      await captcha(d.recaptchaToken);
    } catch (error) {
      if (error instanceof BadRequestException) throw new BadRequestException('Verification failed');
      throw new ServiceUnavailableException('Verification unavailable');
    }
    if (!process.env.RESEND_API_KEY) throw new ServiceUnavailableException('Delivery unavailable');
    return this.writes.recovery({ kind: 'forgot', email: d.email }, this.modules);
  }
  @Post('auth/admin/reset-password/:userId')
  @Roles(...hr)
  @HttpCode(200)
  adminReset(@CurrentUser() u: Actor, @Param('userId') target: string) {
    return this.writes.recovery({ kind: 'admin', u, target }, this.modules);
  }
  @Post('auth/resend-activation/:userId')
  @Roles(...hr)
  @HttpCode(200)
  resendActivation(@CurrentUser() u: Actor, @Param('userId') target: string) {
    return this.writes.recovery({ kind: 'resend', u, target }, this.modules);
  }

  constructor(
    private readonly writes: R2Writes,
    private readonly modules: ModuleRef,
  ) {}
  @OwnAccount()
  @Patch(['users/profile', 'users/me/profile'])
  @Header('Cache-Control', 'private, no-store')
  account(@CurrentUser() u: Actor, @Body() dto: UpdateProfileDto) {
    return this.writes.ownAccount(u, dto, null);
  }
  @OwnAccount()
  @Patch('users/preferences')
  @Header('Cache-Control', 'private, no-store')
  preferences(@CurrentUser() u: Actor, @Body() dto: UpdatePreferencesDto) {
    return this.writes.ownAccount(u, null, dto);
  }
  @Public()
  @Post('auth/login-v2')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  login(@Body() dto: LoginV2Dto) {
    return this.writes.login({ kind: 'company', dto }, this.modules);
  }
  @Public()
  @Post('auth/login')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  legacy(@Body() dto: LoginDto) {
    return this.writes.login({ kind: 'legacy', dto }, this.modules);
  }
  @Public()
  @Post('auth/refresh')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  refresh(@Body() dto: RefreshTokenDto) {
    return this.writes.login({ kind: 'refresh', refreshToken: dto.refreshToken }, this.modules);
  }
  @Public()
  @Post('auth/2fa/verify')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  verify(@Body() dto: TwoFactorVerifyDto) {
    return this.writes.login({ kind: 'verify', challengeId: dto.challengeId, code: dto.code }, this.modules);
  }
  @Public()
  @Post('auth/2fa/resend')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  resend(@Body() dto: TwoFactorResendDto) {
    return this.writes.login({ kind: 'resend', challengeId: dto.challengeId }, this.modules);
  }
  @Public()
  @Post('applicants/public/submit')
  @Header('Cache-Control', 'no-store')
  submit(@Body() dto: PublicApplication) {
    return this.writes.publicSubmit(dto, this.modules);
  }
  @Public()
  @Post('documents/public/upload')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FileInterceptor(
      'file',
      memoryUpload({ mimeTypes: DOCUMENT_MIME, maxBytes: parseInt(process.env.MAX_FILE_SIZE || '10485760') }),
    ),
  )
  upload(@UploadedFile() file: Express.Multer.File, @Body() d: Attachment) {
    return this.writes.publicUpload(file, d, this.modules);
  }
  @Post('workflows/assign')
  @Roles(...assignmentRoles)
  @RequirePermission('workflow:create')
  workflow(@CurrentUser() u: Actor, @Body() dto: AssignCandidateToWorkflowDto) {
    return this.writes.workflow(u, dto);
  }
  @Post('employees')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('employees:create')
  createEmployee(@CurrentUser() u: Actor, @Body() dto: CreateEmployeeDto) {
    return this.writes.employee(u, dto);
  }
  @Patch('employees/:id')
  @Roles('System Admin', 'HR Manager', ...AGENCY_EDIT_ROLES)
  @RequirePermission('employees:update')
  patchEmployee(@CurrentUser() u: Actor, @Param('id') id: string, @Body() dto: UpdateEmployeeDto) {
    return this.writes.employee(u, dto, str(id));
  }
  @Patch('agencies/:id/manager')
  @Roles('System Admin')
  @RequirePermission('agencies:update')
  manager(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body, 'userId');
    return this.writes.manager(u, str(id), str(body.userId, 64));
  }
  @Patch('applicants/:id/owner')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('applicants:update')
  assign(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body, 'ownerUserId');
    return this.writes.assign(u, str(id), body.ownerUserId === null ? null : str(body.ownerUserId, 64));
  }
  @Patch('employees/:id/profile-lock')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('employees:update')
  profile(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body, 'locked');
    return this.writes.profile(u, str(id), yes(body.locked));
  }
  @Post('documents/:id/notifications/mute')
  @HttpCode(200)
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('documents:update')
  mute(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body, 'reason');
    return this.writes.mute(u, str(id), str(body.reason, 500));
  }
  @Delete('documents/:id/notifications/mute')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('documents:update')
  unmute(@CurrentUser() u: Actor, @Param('id') id: string, @Body() body: Fields) {
    exact(body ?? {}, '');
    return this.writes.mute(u, str(id), null);
  }
  @Post('auth/logout')
  @HttpCode(200)
  logout(@CurrentUser() u: Actor, @Body() body: Fields) {
    exact(body ?? {}, '');
    return this.writes.logout(u);
  }
}
