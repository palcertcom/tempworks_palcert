import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { GlobalAdministrationImpact, GlobalAdministrationRefused, guardGlobalAdministration, revokesTenantAdministration } from './tenant-admin-invariant';

/**
 * PD-REV082-01 for permission change sets (prisma/permissions/
 * permission-core.cjs, P5). The change set is applied on ONE `pg` connection
 * inside its own transaction; the last-administrator invariant must be
 * evaluated on THAT connection, inside THAT transaction, with the ONE
 * canonical definition (tenant-admin-invariant.ts) — not a second SQL copy
 * of it and not a separate preview.
 *
 * `prismaOnConnection` binds a Prisma client to the already-open connection:
 * every query Prisma issues goes to `client.query` on that connection, so it
 * sees the transaction's uncommitted changes and holds its locks. Prisma is
 * used for reads only here; a nested transaction (pool.connect) is refused.
 */
class ConnectionBoundPool extends Pool {
  constructor(private readonly bound: { query: (...a: any[]) => any }) {
    super({ max: 1 });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(...args: any[]): any {
    return this.bound.query(...args);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  connect(..._args: any[]): any {
    throw new Error('ADMINISTRATION_GUARD: nested transactions are not allowed on the change-set connection');
  }
}

export function prismaOnConnection(client: { query: (...a: any[]) => any }): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg(new ConnectionBoundPool(client)) });
}

export type ChangeSetEntry = { operation: string; permission: { name: string } };

/**
 * The administration guard permission-core.applyChangeSet requires. It runs
 * the complete change (`mutate`, every entry of the change set) through
 * guardGlobalAdministration on the change set's own connection: the
 * administered companies are read before the first entry and each is
 * re-checked after the LAST entry (the change set's final state). Throws
 * GlobalAdministrationRefused (code TENANT.LAST_ADMINISTRATOR); the caller's
 * transaction then rolls back every entry, history row and audit row.
 * Returns null when the change set does not touch the administrator
 * definition (no revocation of tenants:manage-members).
 */
export async function guardChangeSetAdministration<T>(
  client: { query: (...a: any[]) => any },
  entries: ChangeSetEntry[],
  mutate: () => Promise<T>,
): Promise<{ result: T; impact: GlobalAdministrationImpact | null }> {
  if (!revokesTenantAdministration(entries.map((e) => ({ operation: e.operation, permission: e.permission?.name })))) {
    return { result: await mutate(), impact: null };
  }
  const prisma = prismaOnConnection(client);
  try {
    return await guardGlobalAdministration(prisma, mutate);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

export { GlobalAdministrationRefused };
