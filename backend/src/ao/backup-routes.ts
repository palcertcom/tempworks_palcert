import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  HttpCode,
  Param,
  Post,
  Res,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PlatformOnly, PlatformAction } from '../auth/tenant-authority';
import { BackupDownloadAudit, BackupService } from '../backup/backup.service';
import { BackupController } from '../backup/backup.controller';
import { CreateBackupDto } from '../backup/dto/backup.dto';
import { BACKUP_ADVISORY_LOCK_KEY, PURGE_ADVISORY_LOCK_KEY } from '../backup/backup-lock';
import { StorageService } from '../common/storage/storage.service';
import { assertDestructiveOperationsAllowed } from '../common/destructive-operations-freeze';
import { Actor, AoAccess, Tx } from './access';
import { audit, admins, Fields, exact, numberIn } from './options';
import { namedWrite } from './client';
import { backupCommand, inAuthorizedWrite } from './fence';
import type { PrismaService } from '../prisma/prisma.service';
import type { AoAdmission } from './admission';

// This adapter is registered only by the candidate application. It must
// never import the candidate writer into the shared rollback entry point.
export class BackupCompletion implements BackupDownloadAudit {
  constructor(
    private readonly db: PrismaService,
    private readonly lease: AoAdmission,
  ) {}
  // GET /backup/:id/download: the legacy audit write fails on the read-only
  // reader and was swallowed, so a download left no record. Here the record
  // is written by the writer, for a current SUPER operator, before the file
  // is served; a failure refuses the download.
  async record(actorId: string | undefined, backupId: string, changes: Record<string, unknown>) {
    if (!actorId || !backupId) throw new ForbiddenException();
    await this.db.$transaction(async (tx) => {
      await this.lease.guard(tx, true);
      const [p] = await tx.$queryRaw<
        any[]
      >`SELECT 1 FROM platform_admins a JOIN users x ON x.id=a."userId" WHERE a."userId"=${actorId} AND a.level='SUPER' AND x."deletedAt" IS NULL FOR SHARE OF a,x`;
      if (!p) throw new ForbiddenException();
      const [b] = await tx.$queryRaw<any[]>`SELECT id FROM system_backups WHERE id=${backupId} FOR SHARE`;
      if (!b) throw new NotFoundException();
      await inAuthorizedWrite(() =>
        namedWrite(
          'audit_logs',
          () =>
            tx.$executeRaw`INSERT INTO audit_logs(id,"userId",action,entity,"entityId",changes) VALUES(${randomUUID()},${actorId},'BACKUP_DOWNLOADED','SystemBackup',${backupId},${JSON.stringify(changes)}::jsonb)`,
        ),
      );
      await this.lease.guard(tx, true);
    });
  }
  // Finish an admitted operation even when the initiating browser signs
  // out. There is no caller-supplied callback or general transaction access.
  finishBackup(actorId: string, job: string, data: Record<string, any>) {
    if (!job || !['COMPLETED', 'DEGRADED', 'INCOMPLETE', 'FAILED'].includes(data.status))
      throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      await this.lease.guard(tx, true);
      const [r] = await tx.$queryRaw<
        any[]
      >`SELECT id FROM system_backups WHERE id=${job} AND "createdById"=${actorId} AND status='RUNNING' FOR UPDATE`;
      if (!r) throw new ConflictException('Job no longer running');
      const result = await inAuthorizedWrite(async () => {
        const row = await backupCommand(tx, 'update', { where: { id: job }, data }, actorId);
        const action = data.status === 'COMPLETED' ? 'BACKUP_CREATED' : 'BACKUP_' + data.status;
        const changes = {
          status: data.status,
          fileName: row.fileName,
          kind: row.kind,
          engine: data.metadata?.engine,
          recoverability: data.metadata?.recoverability,
          offsiteStatus: row.offsiteStatus,
        };
        await namedWrite(
          'audit_logs',
          () =>
            tx.$executeRaw`INSERT INTO audit_logs(id,"userId",action,entity,"entityId",changes) VALUES(${randomUUID()},${actorId},${action},'SystemBackup',${job},${JSON.stringify(changes)}::jsonb)`,
        );
        return row;
      });
      await this.lease.guard(tx, true);
      return result;
    });
  }
}

// Every catalog operation, including completion of a background dump, runs
// through the writer lease. The standard backup provider remains read-only.
@Controller('backup')
@Roles(...admins)
@PlatformOnly('SUPER')
@PlatformAction('SUPER')
export class BackupRoutes {
  constructor(
    private readonly access: AoAccess,
    private readonly modules: ModuleRef,
    private readonly completion: BackupCompletion,
  ) {}
  private run<T>(u: Actor, work: (tx: Tx, email: string) => Promise<T>) {
    return this.access.run(
      u,
      true,
      null,
      async (tx) => {
        const [p] = await tx.$queryRaw<
          any[]
        >`SELECT x.email FROM platform_admins a JOIN users x ON x.id=a."userId" WHERE a."userId"=${u.id} AND a.level='SUPER' FOR SHARE OF a,x`;
        if (!p) throw new ForbiddenException();
        return work(tx, p.email);
      },
      admins,
    );
  }
  private async service(u: Actor, action: string) {
    const email = await this.run(u, async (tx, email) => {
      await audit(tx, u, 'REQUEST_BACKUP_' + action, u.id);
      return email;
    });
    let job: string | undefined;
    const write = (op: 'create' | 'update' | 'delete') => async (args: any) => {
      if (action === 'CREATE' && op === 'update' && args.data.status) {
        if (!job || job !== args.where.id) throw new ForbiddenException();
        return this.completion.finishBackup(u.id, job, args.data);
      }
      const result = await this.run(u, (tx) => backupCommand(tx, op, args, u.id));
      if (
        action === 'CREATE' &&
        op === 'create' &&
        result.createdById === u.id &&
        result.status === 'RUNNING'
      )
        job = result.id;
      return result;
    };
    const log = async (d: any) => {
      // The terminal status and its audit row already committed together.
      if (
        job &&
        d.entityId === job &&
        ['BACKUP_CREATED', 'BACKUP_DEGRADED', 'BACKUP_INCOMPLETE', 'BACKUP_FAILED'].includes(d.action)
      )
        return;
      return this.run(u, async (tx, mail) => {
        if (!/^BACKUP_[A-Z_]+$/.test(d.action) || !['DirectBackupExport', 'SystemBackup'].includes(d.entity))
          throw new ForbiddenException();
        await namedWrite(
          'audit_logs',
          () =>
            tx.$executeRaw`INSERT INTO audit_logs(id,"userId","userEmail",action,entity,"entityId",changes) VALUES(${randomUUID()},${u.id},${mail},${d.action},${d.entity},${d.entityId},${JSON.stringify(d.changes ?? null)}::jsonb)`,
        );
      });
    };
    const db = {
      systemBackup: {
        create: write('create'),
        update: write('update'),
        delete: write('delete'),
        findUnique: (args: any) => this.run(u, (tx) => tx.systemBackup.findUnique(args)),
        findFirst: (args: any) => this.run(u, (tx) => tx.systemBackup.findFirst(args)),
        findMany: (args: any) => this.run(u, (tx) => tx.systemBackup.findMany(args)),
      },
      user: {
        findUnique: () =>
          this.run(u, (tx) =>
            tx.user.findUnique({ where: { id: u.id }, select: { firstName: true, lastName: true } }),
          ),
      },
      auditLog: { create: ({ data }: any) => log(data) },
      $queryRaw: () =>
        this.run(u, (tx) => tx.$queryRaw`SELECT current_setting('server_version_num') AS server_version_num`),
    };
    return {
      service: this.modules.get(BackupService, { strict: false }).withCatalog(db as any, { log } as any),
      email,
    };
  }
  @Post()
  async create(@CurrentUser() u: Actor, @Body() d: CreateBackupDto) {
    const { service, email } = await this.service(u, 'CREATE');
    return service.createBackup(d, u.id, email);
  }
  @Post('direct-download')
  @HttpCode(200)
  async direct(@CurrentUser() u: Actor, @Body() d: Fields, @Res() res: Response) {
    exact(d, 'kind');
    const { service, email } = await this.service(u, 'EXPORT');
    return new BackupController(service, undefined, undefined).directDownload(
      d,
      { user: { id: u.id, email } },
      res,
    );
  }
  @Post('legacy-inventory')
  async inventory(@CurrentUser() u: Actor) {
    const { service, email } = await this.service(u, 'INVENTORY');
    return service.legacyInventory(u.id, email);
  }
  @Post('reconcile')
  @HttpCode(200)
  async reconcile(@CurrentUser() u: Actor) {
    const { service, email } = await this.service(u, 'RECONCILE');
    return service.reconcile(u.id, email);
  }
  @Post(':id/verify')
  @HttpCode(200)
  async verify(@CurrentUser() u: Actor, @Param('id') id: string) {
    const { service, email } = await this.service(u, 'VERIFY');
    return service.verifyBackup(id, u.id, email);
  }
  @Delete(':id')
  async remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    assertDestructiveOperationsAllowed('permanent-delete');
    const { service, email } = await this.service(u, 'DELETE');
    return service.deleteBackup(id, u.id, email);
  }
  @Post('storage-purge')
  @HttpCode(200)
  async purge(@CurrentUser() u: Actor, @Body() d: Fields) {
    exact(d, 'graceHours');
    assertDestructiveOperationsAllowed('permanent-delete');
    const graceHours = numberIn(d.graceHours ?? Number(process.env.STORAGE_PURGE_GRACE_HOURS ?? 24), 0, 8760);
    return this.run(u, async (tx) => {
      const result = {
        skippedBecauseBackupRunning: false,
        skippedBecauseOtherInstancePurging: false,
        examined: 0,
        purged: 0,
        stillReferenced: 0,
        failed: 0,
        graceHours,
      };
      const [locks] = await tx.$queryRaw<
        any[]
      >`SELECT pg_try_advisory_xact_lock(${BigInt(PURGE_ADVISORY_LOCK_KEY)}) AS purge,pg_try_advisory_xact_lock_shared(${BigInt(BACKUP_ADVISORY_LOCK_KEY)}) AS backup`;
      if (!locks.purge || !locks.backup)
        return {
          ...result,
          skippedBecauseBackupRunning: !locks.backup,
          skippedBecauseOtherInstancePurging: !locks.purge,
        };
      const rows = await tx.$queryRaw<
        any[]
      >`SELECT id,"objectKey","originalRef",driver FROM storage_purge_queue WHERE "requestedAt"<=now()-make_interval(hours=>${graceHours}::int) ORDER BY attempts,"requestedAt",id LIMIT 20 FOR UPDATE`;
      const storage = this.modules.get(StorageService, { strict: false });
      if (rows.length) {
        const cols = await tx.$queryRaw<
          any[]
        >`SELECT c.table_name AS t,c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables t USING(table_schema,table_name) WHERE c.table_schema='public' AND t.table_type='BASE TABLE' AND c.data_type IN ('text','character varying') AND (c.column_name ILIKE '%url%' OR c.column_name='storageKey')`;
        if (
          !cols.some((x) => x.t === 'documents' && x.c === 'fileUrl') ||
          !cols.some((x) => x.t === 'private_profile_note_attachments' && x.c === 'storageKey')
        )
          throw new ConflictException();
        const ident = (k: string) => {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) throw new ConflictException();
          return Prisma.raw('"' + k + '"');
        };
        for (const row of rows) {
          result.examined++;
          // Rotate blocked entries behind less-attempted work. Keep the
          // original grace timestamp and never log the object URL or errors.
          const retry = (cause: string) =>
            namedWrite(
              'retry-purge',
              () =>
                tx.$executeRaw`UPDATE storage_purge_queue SET attempts=attempts+1,"lastError"=${cause} WHERE id=${row.id} AND "objectKey"=${row.objectKey}`,
            );
          const key: string = row.objectKey,
            ref = row.originalRef || key;
          if (
            !/^[\w-]+(?:\/[\w-]+)+(?:\.[\w-]+)*$/.test(key) ||
            storage.extractKeyFromUrl(ref) !== key ||
            row.driver !==
              (ref.startsWith('/uploads/') ? 'local' : process.env.UPLOAD_STORAGE_DRIVER || 'local')
          ) {
            await retry('Object unavailable');
            result.failed++;
            continue;
          }
          const checks = cols.map(
            ({ t, c }) =>
              Prisma.sql`EXISTS(SELECT 1 FROM ${ident(t)} WHERE ${ident(c)} IN (${key},${ref}) OR right(${ident(c)},${key.length + 1}::int)=${'/' + key})`,
          );
          const [found] = await tx.$queryRaw<any[]>(
            Prisma.sql`SELECT ${Prisma.join(checks, ' OR ')} AS linked`,
          );
          if (found.linked) {
            await retry('Still referenced');
            result.stillReferenced++;
            continue;
          }
          await this.access.lease.guard(tx, true);
          try {
            await storage.deleteNow(ref, true);
          } catch {
            await retry('Object unavailable');
            result.failed++;
            continue;
          }
          await namedWrite(
            'finish-storage-purge',
            () => tx.$executeRaw`DELETE FROM storage_purge_queue WHERE id=${row.id} AND "objectKey"=${key}`,
          );
          result.purged++;
        }
      }
      await audit(tx, u, 'STORAGE_PURGE', String(result.purged));
      return result;
    });
  }
}
