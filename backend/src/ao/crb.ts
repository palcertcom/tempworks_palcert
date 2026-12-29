import { notificationWindow } from './notification-window';
import { fenced } from './fence';

import {
  Controller,
  Module,
  DynamicModule,
  Get,
  Post,
  Body,
  Param,
  Query,
  Header,
  ForbiddenException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';
import { AUTH_CONFIG, AuthConfig } from '../auth/auth-config';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAdminAccessService } from '../saas/platform-admin/platform-admin-access.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { TenantPrismaService } from '../saas/prisma/tenant-prisma.service';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { CreateProfileNoteDto, NoteOwner } from '../profile-notes/dto/profile-note.dto';

import { AoAdmission } from './admission';

import { Actor, AoAccess, owner } from './access';

import { GuardedAttendance, PayrollRoutes } from './attendance';

import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, BadRequestException } from '@nestjs/common';
import { noteAdminTenants } from '../profile-notes/note-access.policy';
import { stageNoteAttributionValues, attributedToSql } from '../profile-notes/note-attribution';
import { randomUUID } from 'node:crypto';

// Dedicated recovery entry point. Historical DTO and Prisma schema are
// resolved by the builder, never by a runtime feature switch.
@Controller()
class RecoveryRoutes {
  constructor(private readonly access: AoAccess) {}
  @Get('profile-notes')
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() u: Actor, @Query('ownerType') type: NoteOwner, @Query('ownerId') id: string) {
    if (!['EMPLOYEE', 'APPLICANT', 'CANDIDATE'].includes(type) || !id) throw new BadRequestException();
    return this.access.run(
      u,
      false,
      type === 'EMPLOYEE' ? 'employees:read' : 'applicants:read',
      async (tx) => {
        await owner(tx, type, id, u.tenantId);
        const admin = (await noteAdminTenants(tx, u.id)).includes(u.tenantId);
        const historical =
          type === 'EMPLOYEE'
            ? Prisma.empty
            : Prisma.sql`
      UNION ALL SELECT sn.id,sn.content,sn."authorId",sn."isPrivate",sn."createdAt",'WORKFLOW_STAGE','GENERAL','MEDIUM','OPEN'
      FROM candidate_stage_notes sn JOIN candidate_stage_progress p ON p.id=sn."progressId"
      JOIN candidate_workflow_assignments a ON a.id=p."assignmentId"
      WHERE a."candidateId"=${id} AND sn."deletedAt" IS NULL AND ${attributedToSql(stageNoteAttributionValues(), u.tenantId)}
      AND (sn."isPrivate"=false OR sn."authorId"=${u.id} OR ${admin})`;
        // This read projection never exposes file handles or enables edits.
        const rows = await tx.$queryRaw<
          Record<string, unknown>[]
        >(Prisma.sql`SELECT id,text,"createdById",false AS "isPrivate","createdAt",
     COALESCE("sourceType",'PROFILE') AS "sourceType",category::text,priority::text,status::text
     FROM profile_notes WHERE "tenantId"=${u.tenantId} AND "ownerType"::text=${type} AND "ownerId"=${id}
     AND "deletedAt" IS NULL ${historical} ORDER BY "createdAt" DESC,id DESC`);
        return rows.map((row) => ({
          ...row,
          legacyStageNote: row.sourceType === 'WORKFLOW_STAGE',
          attachments: [],
          attachmentsAvailable: false,
          editable: false,
        }));
      },
    );
  }
  @Post('profile-notes')
  add(@CurrentUser() u: Actor, @Body() d: CreateProfileNoteDto) {
    if (d.isPrivate !== false) throw new ForbiddenException();
    if (!d.text.trim()) throw new BadRequestException();
    return this.access.run(
      u,
      true,
      d.ownerType === 'EMPLOYEE' ? 'employees:update' : 'applicants:update',
      async (tx) => {
        await owner(tx, d.ownerType, d.ownerId, u.tenantId);
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO profile_notes(id,"tenantId","ownerType","ownerId",text,category,priority,status,"createdById","updatedAt")
    VALUES(${id},${u.tenantId},${d.ownerType}::"ProfileNoteOwner",${d.ownerId},${d.text},${d.category ?? 'GENERAL'}::"ProfileNoteCategory",
     ${d.priority ?? 'MEDIUM'}::"ProfileNotePriority",${d.status ?? 'OPEN'}::"ProfileNoteStatus",${u.id},now())`;
        return { id };
      },
    );
  }
  @Get('notifications')
  @Header('Cache-Control', 'private, no-store')
  notifications(@CurrentUser() u: Actor) {
    return this.access.run(
      u,
      false,
      null,
      (tx) => tx.$queryRaw`SELECT id,title,message,type::text,"isRead","createdAt" FROM notifications
  WHERE "tenantId"=${u.tenantId} AND "userId"=${u.id} AND "deletedAt" IS NULL ${notificationWindow(new Date()).bell} ORDER BY "createdAt" DESC,id DESC LIMIT 20`,
    );
  }
  @Get('employees/:employeeId/contracts')
  @RequirePermission('employees:read')
  contracts(@CurrentUser() u: Actor, @Param('employeeId') id: string) {
    return this.access.run(
      u,
      false,
      'employees:read',
      async (tx) => {
        await owner(tx, 'EMPLOYEE', id, u.tenantId);
        return tx.$queryRaw`SELECT id,"employeeId","startDate","endDate",status,"contractType" FROM employment_contracts
    WHERE "employeeId"=${id} AND ("tenantId" IS NULL OR "tenantId"=${u.tenantId}) AND "deletedAt" IS NULL ORDER BY "startDate",id`;
      },
      ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance'],
    );
  }
}

@Module({})
export class RecoveryModule {
  static async admit(lease: AoAdmission, db: PrismaService, config: AuthConfig): Promise<DynamicModule> {
    await lease.start();
    return {
      module: RecoveryModule,
      imports: [PassportModule, ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [PayrollRoutes, RecoveryRoutes],
      providers: [
        { provide: AoAdmission, useValue: lease },
        { provide: PrismaService, useValue: db },
        { provide: AUTH_CONFIG, useValue: config },
        FeatureFlagsService,
        TenantPrismaService,
        PilotPrismaAccessor,
        TenantAuditLogService,
        PlatformAdminAccessService,
        JwtStrategy,
        AoAccess,

        GuardedAttendance,
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    };
  }
}

const kind = 'CRB';
async function main({ url, epoch, config }: { url: string; epoch: string; config: AuthConfig }) {
  const target = new URL(url);
  if (
    !/^postgres(ql)?:$/.test(target.protocol) ||
    target.hostname !== '127.0.0.1' ||
    !/^\/ao_lab_(16|18)$/.test(target.pathname) ||
    !target.port ||
    target.search !== '?sslmode=disable' ||
    !/^[a-z0-9-]+$/.test(epoch)
  )
    throw Error('CRB_TARGET');
  const base = { connectionString: url, application_name: 'tw:' + epoch + ':' };
  const conn = new Client({ ...base, application_name: base.application_name + 'lease' });
  await conn.connect();
  const lease = new AoAdmission(
    conn,
    kind,
    require('node:crypto')
      .createHash('sha256')
      .update(require('node:fs').readFileSync(__filename))
      .digest('hex'),
  );
  const db = new PrismaClient({
    adapter: new PrismaPg({ ...base, application_name: base.application_name + 'pool' }),
  });
  const mod = await RecoveryModule.admit(lease, fenced(db) as PrismaService, config);
  const app = await NestFactory.create(mod, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await app.close();
    await db.$disconnect();
    await lease.stop();
    process.exit(0);
  }
  process.once('disconnect', stop);
  process.once('message', stop);
  process.once('SIGTERM', stop);
  process.send!({ origin: await app.getUrl(), kind, pid: process.pid });
}
if (!process.send) throw Error('CRB_IPC_REQUIRED');
process.once('message', (m) =>
  main(m as any).catch((e) => {
    process.send!({ failed: String(e?.message).slice(0, 120) });
    process.exitCode = 1;
    setImmediate(() => process.exit(1));
  }),
);
