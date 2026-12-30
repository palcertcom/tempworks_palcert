import {withUploads} from './upload-transaction';
import { inAuthorizedWrite } from './fence';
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

// This validates only the signed session, not authority over business data.
// A member without a role can still revoke their own session.
export async function lockOwnSession(tx: Tx, user: Actor) {
  if (!user?.id || !user.tenantId || !user.membershipId || !user.sessionId)
    throw new ForbiddenException();
  const [u] = await tx.$queryRaw<any[]>`SELECT u."refreshToken",u."agencyId" FROM users u
 JOIN agencies a ON a.id=u."agencyId" AND a."deletedAt" IS NULL
 JOIN tenant_memberships m ON m."userId"=u.id JOIN tenants t ON t.id=m."tenantId"
 WHERE u.id=${user.id} AND u."deletedAt" IS NULL AND u.status='ACTIVE'
 AND m.id=${user.membershipId} AND m.status='ACTIVE' AND t.id=${user.tenantId} AND t.status='ACTIVE'
 FOR SHARE OF u,a,m,t`;
  if (!u || sessionIdOf(u.refreshToken) !== user.sessionId || u.agencyId !== user.agencyId)
    throw new ForbiddenException();
  return u;
}

// Business operations always require an effective tenant role.
export async function actor(tx: Tx, user: Actor, permission?: string, roles?: string[]) {
  if (!user?.roleId) throw new ForbiddenException();
  const u = await lockOwnSession(tx, user);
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
    @Inject(AoAdmission) readonly lease: Pick<AoAdmission, "kind" | "guard">,
  ) {}
  run<T>(
    user: Actor,
    write: boolean,
    permission: string | null,
    work: (tx: Tx) => Promise<T>,
    roles?: string[],
    isolationLevel: 'ReadCommitted' | 'Serializable' = 'Serializable',
  ) {
    return withUploads<T>(ready=>this.db
      .$transaction(
        async (tx) => {
          await this.lease.guard(tx, write);
          await actor(tx, user, permission, roles);
          const result = write ? await inAuthorizedWrite(() => work(tx)) : await work(tx);
          if (write) await this.lease.guard(tx, true);
          ready();
          return result;
        },
        { isolationLevel, timeout: 10000 },
      ))
      .catch((err) => {
        if (err?.code === 'P2034' || ['40001', '40P01'].includes(err?.meta?.code))
          throw new ConflictException('Concurrent change');
        throw err;
      });
  }
}
