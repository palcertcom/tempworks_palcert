import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Doc 104 RP-D8 (approved 2026-12-17): a report's statements read one snapshot.
 *
 * A report page is read by several statements: the count (`total`,
 * `primaryTotal`, or the number of groups), the rows, and for `attendance` the
 * separate historical-orphan summary (doc 100 F-4). Run one after another at
 * READ COMMITTED, each sees the rows committed before it started, so a write
 * in between made `total` disagree with the rows, and an export's truncation
 * marker ("M of N rows") disagree with the file (`104` §5.8, §14).
 *
 * Here they run in one `REPEATABLE READ, READ ONLY` transaction: every
 * statement sees the snapshot taken at the first one.
 *   - No lock beyond what the statements already take. A read-only
 *     REPEATABLE READ transaction cannot fail with a serialization error, so
 *     there is nothing to retry.
 *   - READ ONLY: a report never writes; PostgreSQL refuses any write here.
 *   - The `SET TRANSACTION` must be the transaction's first statement, before
 *     any snapshot is taken.
 *   - One pooled connection for the statements, instead of one per statement.
 *
 * Limits:
 *   - `maxWait` (waiting for a pooled connection) is the pool's own connect
 *     timeout (`PG_POOL_CONNECT_MS`, default 5 s), as for any other query.
 *   - `timeout` is 300 s, Node's default request timeout, so the snapshot adds
 *     no limit the server does not already apply. File generation for an
 *     export runs after the transaction, not inside it.
 */
export const REPORT_SNAPSHOT_TIMEOUT_MS = 300_000;

function poolConnectWaitMs(): number {
  const n = Number(process.env.PG_POOL_CONNECT_MS ?? 5_000);
  return Number.isFinite(n) && n > 0 ? n : 5_000;
}

export type ReportSnapshotDb = Prisma.TransactionClient;

export function inReportSnapshot<T>(prisma: PrismaService, fn: (db: ReportSnapshotDb) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`; // @tenant-reviewed: transaction setting only, reads and writes no table (doc 104 RP-D8)
    return fn(tx);
  }, { maxWait: poolConnectWaitMs(), timeout: REPORT_SNAPSHOT_TIMEOUT_MS });
}
