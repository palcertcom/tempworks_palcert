import { withUploads } from './upload-transaction';
import { namedWrite } from './client';
import { randomUUID } from 'node:crypto';
import { backupCommand, inAuthorizedWrite } from './fence';
import { ConflictException, ForbiddenException, NotFoundException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { revalidateActorInTx, RevalidationCaller } from '../auth/actor-revalidation';
import { sessionIdOf } from '../auth/session-tokens.service';
import { AoAdmission } from './admission';

export type Tx = Prisma.TransactionClient;
export interface Actor extends RevalidationCaller {
  id: string;
  tenantId: string;
  sessionId: string;
  role: string;
  roleSource?: 'home' | 'membership';
}

// Re-read session, membership and capability under locks. The tenant must
// come from the signed session even for a user with platform privileges.
export async function actor(tx: Tx, user: Actor, permission?: string, roles?: string[]) {
  if (!user?.tenantId || !user.roleId || !user.membershipId || !user.sessionId)
    throw new ForbiddenException();
  const [u] = await tx.$queryRaw<any[]>`SELECT u."refreshToken",u."agencyId" FROM users u
 JOIN agencies a ON a.id=u."agencyId" AND a."deletedAt" IS NULL
 JOIN tenant_memberships m ON m."userId"=u.id JOIN tenants t ON t.id=m."tenantId"
 WHERE u.id=${user.id} AND u."deletedAt" IS NULL AND u.status='ACTIVE'
 AND m.id=${user.membershipId} AND m.status='ACTIVE' AND t.id=${user.tenantId} AND t.status='ACTIVE'
 FOR SHARE OF u,a,m,t`;
  if (!u || sessionIdOf(u.refreshToken) !== user.sessionId || u.agencyId !== user.agencyId)
    throw new ForbiddenException();
  await tx.$queryRaw`SELECT "roleId" FROM membership_roles WHERE "membershipId"=${user.membershipId} FOR SHARE`;
  await tx.$queryRaw`SELECT "roleId" FROM role_permissions WHERE "roleId"=${user.roleId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM agency_permission_overrides WHERE "agencyId"=${u.agencyId} FOR SHARE`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'tw:tenant-authz:' + user.tenantId},0))`;
  await revalidateActorInTx(tx, user, {
    recordTenantId: user.tenantId,
    requirement: { permissions: permission ? [permission] : [], roles: roles ?? [] },
  });
}

export async function owner(tx: Tx, type: string, id: string, tenant: string) {
  if (!['EMPLOYEE', 'APPLICANT', 'CANDIDATE'].includes(type) || !id) throw new NotFoundException();
  const table = type === 'EMPLOYEE' ? Prisma.sql`employees` : Prisma.sql`applicants`;
  const [r] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT "tenantId","agencyId" FROM ${table}
 WHERE id=${id} AND "deletedAt" IS NULL FOR SHARE`);
  if (!r) throw new NotFoundException();
  let agency = null;
  if (r.agencyId) {
    [agency] = await tx.$queryRaw<
      any[]
    >`SELECT "tenantId" FROM agencies WHERE id=${r.agencyId} AND "deletedAt" IS NULL FOR SHARE`;
    if (!agency || (agency.tenantId && agency.tenantId !== tenant)) throw new NotFoundException();
  }
  if ((r.tenantId ?? agency?.tenantId) !== tenant) throw new NotFoundException();
  if (type !== 'EMPLOYEE') {
    const [a] = await tx.$queryRaw<
      any[]
    >`SELECT "convertedToEmployeeId" AS converted FROM applicants WHERE id=${id}`;
    if (a?.converted) await owner(tx, 'EMPLOYEE', a.converted, tenant);
  }
  return r;
}

@Injectable()
export class AoAccess {
  constructor(
    private readonly db: PrismaService,
    @Inject(AoAdmission) readonly lease: Pick<AoAdmission, 'kind' | 'guard'>,
  ) {}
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
  run<T>(
    user: Actor,
    write: boolean,
    permission: string | null,
    work: (tx: Tx) => Promise<T>,
    roles?: string[],
    isolationLevel: 'ReadCommitted' | 'Serializable' = 'Serializable',
  ) {
    return withUploads<T>((ready) =>
      this.db.$transaction(
        async (tx) => {
          await this.lease.guard(tx, write);
          await actor(tx, user, permission, roles);
          const result = write ? await inAuthorizedWrite(() => work(tx)) : await work(tx);
          if (write) await this.lease.guard(tx, true);
          ready();
          return result;
        },
        { isolationLevel, timeout: 10000 },
      ),
    ).catch((err) => {
      if (err?.code === 'P2034' || ['40001', '40P01'].includes(err?.meta?.code))
        throw new ConflictException('Concurrent change');
      throw err;
    });
  }
}
