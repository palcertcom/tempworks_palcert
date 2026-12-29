/**
 * Phase 2.49 — AttendanceLockedPeriod tenant scoping isolation harness.
 *
 *   1. pilot off: legacy global lockPeriod produces a NULL-tenant row.
 *   2. pilot A: lockPeriod stamps tenantId = A on the new lock row.
 *   3. pilot B can independently lock the SAME (year, month).
 *   4. tenant A listLockedPeriods returns only tenant A rows.
 *   5. tenant B listLockedPeriods returns only tenant B rows.
 *   6. tenant A unlockPeriod cannot unlock tenant B row (NotFound).
 *   7. tenant B lock does NOT block tenant A mutation (upsert succeeds).
 *   8. tenant A lock blocks tenant A mutation in the locked month.
 *   9. tenant A lock does not block tenant B mutation in the same month.
 *  10. NULL-tenant global lock row does NOT block tenant A pilot mutation.
 *  11. concurrent ALS frames: lock checks remain isolated.
 *  12. unique constraint allows the same year/month across two tenants
 *      (tenant A lock + tenant B lock on same month coexist).
 *  13. unique constraint prevents duplicate (tenantId, year, month)
 *      on the same tenant.
 *
 * Phase 2 Package E (legacy harness): attendance writes (cases 7-10) pass the
 * principal the auth layer produces (SEC-10, BD-05); case 8 uses the
 * per-employee lock model (Phase 2C #33; BD-41 open).
 *
 * Phase 3 Package A (legacy harness, SEC-35 / BD-41-A): lock management
 * (lockPeriod / unlockPeriod / listLockedPeriods) now requires the caller and
 * scopes by the caller's session tenant, not by the pilot flag. Changed
 * expectations: case 1 (a caller-less lock is refused, nothing is written —
 * the NULL-tenant row it used to create was the SEC-35 defect), cases 4/5
 * (tenantId is shown to platform principals only, so membership is checked
 * by id), case 8 (the employee lock now shares month M with tenant A's
 * tenant-wide lock — refused before SEC-35 by UNIQUE(tenantId, year, month)),
 * case 11 (lock checks are per employee). Each change is marked at the case.
 *
 * Phase 7A-RBAC (legacy harness, R-02): payroll-lock management (lock /
 * unlock) now needs a lock role (System Admin, Finance, HR Manager) AND the
 * explicit-only `attendance:lock`, re-checked inside the lock transaction
 * against a real ACTIVE user. Nobody holds `attendance:lock` by default, and
 * the fixture agencies A / B have no user (callerA / callerB are the synthetic
 * agency principals the attendance WRITES use, unchanged). Lock management
 * therefore runs as lockerA / lockerB — real lock-role users of agencies A / B
 * (a synthetic HR Manager is added to the disposable database where the
 * agency has none) — after case 0 has shown that, WITHOUT the grant, such a user is refused
 * (AUTH.CAPABILITY_REVOKED) and nothing is written. The grant is then made
 * explicitly, as a FIXTURE grant on this harness's own disposable database
 * only (tw_local_legacy, reset from its template before every harness, like
 * the security suite's Profile A FIXTURE_EXPLICIT_GRANTS), and removed again
 * before exit. Every isolation assertion is unchanged; cases 6 and 13 now also
 * require the specific refusal (404 ATTENDANCE.LOCK_NOT_FOUND / 409
 * ATTENDANCE.PERIOD_ALREADY_LOCKED) instead of any error.
 *
 * Output: backend/reports/saas/phase2/attendance-lock-period-isolation.{json,md}
 */
/* eslint-disable no-console */
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { autoLoadEnv, formatDatabaseUrlMissingMessage } from './../phase1/reconciliation/lib/env';
import { classifyRuntimeEnv, isStagingClassification } from '../../../src/saas/tenancy/env-safety';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { TenantPrismaService } from '../../../src/saas/prisma/tenant-prisma.service';
import { PilotPrismaAccessor } from '../../../src/saas/prisma/pilot-prisma.accessor';
import { FeatureFlagsService } from '../../../src/saas/feature-flags/feature-flags.service';
import { AttendanceService } from '../../../src/attendance/attendance.service';
import { TenantAuditLogService } from '../../../src/saas/audit/tenant-audit-log.service';
import { TenantContext, withRequestContext, newRequestId } from '../../../src/saas/context/als';
import { setupAttendanceFixture, tenantRequestPrincipal, RequestPrincipal } from './lib/workflow-harness';

autoLoadEnv(__filename);

const OUT_DIR = path.resolve(__dirname, '..', '..', '..', 'reports', 'saas', 'phase2');

interface CaseResult { name: string; ok: boolean; detail: string; }

function getDatabaseUrl(): string {
  const arg = process.argv.find((a) => a.startsWith('--db='))?.slice(5);
  return arg ?? process.env.DATABASE_URL ?? (() => { throw new Error(formatDatabaseUrlMissingMessage()); })();
}

async function withFlags<T>(env: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); } finally { process.env = prev; }
}

function makeService(prisma: PrismaService, pilot: PilotPrismaAccessor, ff: FeatureFlagsService): AttendanceService {
  return new AttendanceService(prisma, pilot, new TenantAuditLogService(prisma, ff));
}

function attach(tid: string, slug: string) {
  TenantContext.attach({ id: tid, slug, name: slug.toUpperCase(), status: 'ACTIVE', region: 'eu' });
}

function pgClient(url: string): Client {
  return new Client({ connectionString: url, ssl: /127\.0\.0\.1|localhost/.test(url) ? false : { rejectUnauthorized: false } });
}

const PILOT = { TENANT_PRISMA_PILOT_ENABLED: 'true', TENANT_PRISMA_PILOT_MODULES: 'attendance' };

// Phase 7A-RBAC (legacy harness, R-02): the lock roles, in the order a lock actor is chosen.
const LOCK_ROLES = ['System Admin', 'HR Manager', 'Finance'];

/**
 * A real ACTIVE lock-role user of `agencyId` in `tenantId` (R-02 re-checks the
 * actor in the lock transaction, so a synthetic principal — no user — cannot
 * lock; an employee lock also needs the employee's own agency, SEC-10). The
 * fixture agencies have no user, so when none exists a synthetic HR Manager
 * of that agency is added to this disposable database (it cannot log in: its
 * password hash is not a hash). It is left in place: the database is reset
 * from its template before the next harness.
 */
async function lockActor(url: string, tenantId: string, agencyId: string): Promise<RequestPrincipal> {
  for (const roleName of LOCK_ROLES) {
    const p = await tenantRequestPrincipal(url, tenantId, { roleName, agencyId });
    if (p.id && p.roleId) return p;
  }
  const c = pgClient(url); await c.connect();
  let id = '';
  try {
    const role = await c.query<{ id: string }>(`SELECT id FROM roles WHERE name = 'HR Manager' AND "deletedAt" IS NULL ORDER BY id LIMIT 1`);
    if (!role.rows[0]) throw new Error('canonical seed role "HR Manager" missing');
    id = randomUUID();
    await c.query(
      `INSERT INTO users (id, email, "passwordHash", "firstName", "lastName", "roleId", "agencyId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, '!r02-fixture-user-cannot-log-in', 'R02', 'Lock Actor', $3, $4, 'ACTIVE', now(), now())`,
      [id, `r02-lock-actor.${agencyId.slice(0, 8)}@harness.invalid`, role.rows[0].id, agencyId]);
  } finally { await c.end(); }
  const p = await tenantRequestPrincipal(url, tenantId, { roleName: 'HR Manager', agencyId });
  if (p.id !== id) throw new Error(`R-02 fixture lock actor for agency ${agencyId} not resolved`);
  return p;
}

/**
 * The R-02 explicit fixture grant: `attendance:lock` for the lock actors'
 * roles, on this disposable harness database only. Returns the rows it
 * inserted (none pre-existing: case 0 proves the roles did not hold it) so
 * exactly those are removed again.
 */
async function grantFixtureLock(url: string, roleIds: string[]): Promise<Array<{ roleId: string; permissionId: string }>> {
  const c = pgClient(url); await c.connect();
  try {
    const r = await c.query<{ roleId: string; permissionId: string }>(
      `INSERT INTO role_permissions ("roleId", "permissionId")
       SELECT r.id, p.id FROM roles r, permissions p WHERE r.id = ANY($1::text[]) AND p.name = 'attendance:lock'
       ON CONFLICT DO NOTHING RETURNING "roleId", "permissionId"`, [roleIds]);
    return r.rows;
  } finally { await c.end(); }
}

let fixtureGrants: Array<{ roleId: string; permissionId: string }> = [];
let fixtureGrantUrl = '';
async function revokeFixtureGrants(): Promise<void> {
  if (!fixtureGrants.length) return;
  const c = pgClient(fixtureGrantUrl); await c.connect();
  try {
    for (const g of fixtureGrants) {
      await c.query(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [g.roleId, g.permissionId]);
    }
    fixtureGrants = [];
  } finally { await c.end(); }
}

async function clearLocks(url: string): Promise<void> {
  const c = pgClient(url);
  await c.connect();
  try {
    await c.query(`DELETE FROM attendance_locked_periods WHERE year = 2099`);
    await c.query(`DELETE FROM attendance_records WHERE date >= DATE '2099-01-01'`);
  } finally { await c.end(); }
}

async function main(): Promise<void> {
  const url = getDatabaseUrl();
  const env = classifyRuntimeEnv();
  if (!isStagingClassification(env.classification)) {
    console.error(`[attendance-lock-period-isolation] refusing on classification=${env.classification}`);
    process.exit(3);
  }
  // Phase 2 Package E (legacy harness): applies the Phase 2.47 fixture and pins tenants A / B and their employees to the fixture rows (fixture error)
  const fx = await setupAttendanceFixture(url);
  await clearLocks(url);
  const { tA, tB, empA, empB } = fx;
  // Phase 2 Package E (legacy harness): attendance writes need the principal JwtStrategy produces for a member of the employee's agency (SEC-10, BD-05)
  const callerA = await tenantRequestPrincipal(url, tA, { agencyId: fx.agencyA });
  const callerB = await tenantRequestPrincipal(url, tB, { agencyId: fx.agencyB });
  const actorA = callerA.id ?? undefined, actorB = callerB.id ?? undefined;
  if (!tA || !tB || !empA || !empB) { console.error('need tenants + employees'); process.exit(3); }
  // Phase 7A-RBAC (legacy harness, R-02): lock management runs as real lock-role users of tenants A / B (see header)
  const lockerA = await lockActor(url, tA, fx.agencyA);
  const lockerB = await lockActor(url, tB, fx.agencyB);

  const out: CaseResult[] = [];
  const Y = 2099, M = 11;        // unique test year/month nobody else uses
  const Y2 = 2099, M2 = 12;      // for case 13 (duplicate detection)

  // 1 — pilot off legacy global lock (NULL tenantId)
  let legacyLockId = '';
  await withFlags({ TENANT_PRISMA_PILOT_ENABLED: 'false' }, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 3 Package A (legacy harness): was "pilot off lockPeriod produces NULL-tenant row" with no caller — that row is the SEC-35 defect (it is attributed to no tenant and, under the old UNIQUE(year, month), blocked every tenant); a caller-less lock is now refused (ATTENDANCE.CALLER_REQUIRED) and nothing is written (SEC-35, BD-41-A)
      let refusal = 'no-error';
      try {
        const r: any = await svc.lockPeriod({ year: Y, month: M, reason: 'legacy' } as any, undefined);
        legacyLockId = r.id;
      } catch (e: any) { refusal = `${e?.status ?? '?'}:${e?.response?.code ?? e?.message ?? ''}`; }
      const c2 = pgClient(url); await c2.connect();
      const row = await c2.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM attendance_locked_periods WHERE year = $1 AND month = $2 AND "tenantId" IS NULL`, [Y, M]);
      await c2.end();
      out.push({ name: '1. caller-less lockPeriod refused; no NULL-tenant row written',
        ok: refusal === '403:ATTENDANCE.CALLER_REQUIRED' && row.rows[0]?.n === '0' && !legacyLockId,
        detail: `refusal=${refusal} nullTenantRows=${row.rows[0]?.n}` });
    } finally { await prisma.$disconnect(); }
  });

  // 0 — Phase 7A-RBAC (legacy harness, R-02): WITHOUT the explicit attendance:lock, a lock-role user's lock is refused and nothing is written
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let refusal = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          return svc.lockPeriod({ year: Y, month: M, reason: 'no-grant' } as any, lockerA);
        });
      } catch (e: any) { refusal = `${e?.status ?? '?'}:${e?.response?.code ?? e?.message ?? ''}`; }
      const c2 = pgClient(url); await c2.connect();
      const row = await c2.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM attendance_locked_periods WHERE year = $1 AND month = $2`, [Y, M]);
      await c2.end();
      out.push({ name: '0. R-02: lock-role user without explicit attendance:lock is refused; nothing written',
        ok: refusal === '403:AUTH.CAPABILITY_REVOKED' && row.rows[0]?.n === '0',
        detail: `role=${lockerA.role} refusal=${refusal} rows=${row.rows[0]?.n}` });
    } finally { await prisma.$disconnect(); }
  });

  // Phase 7A-RBAC (legacy harness, R-02): the explicit fixture grant, on this disposable database only; removed before exit
  fixtureGrantUrl = url;
  fixtureGrants = await grantFixtureLock(url, [...new Set([lockerA.roleId!, lockerB.roleId!])]);
  if (fixtureGrants.length !== new Set([lockerA.roleId, lockerB.roleId]).size) {
    throw new Error(`R-02 fixture grant: expected to insert attendance:lock for ${[lockerA.role, lockerB.role].join(', ')}, inserted ${fixtureGrants.length}`);
  }

  // 2 — pilot A: lock stamps tenantId = A
  let lockAId = '';
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const r: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant A's principal (SEC-35)
        // Phase 7A-RBAC (legacy harness, R-02): was callerA (synthetic agency principal); now tenant A's lock actor
        return svc.lockPeriod({ year: Y, month: M, reason: 'A' } as any, lockerA);
      });
      lockAId = r.id;
      const c2 = pgClient(url); await c2.connect();
      const row = await c2.query<{ tenantId: string | null }>(`SELECT "tenantId" FROM attendance_locked_periods WHERE id = $1`, [r.id]);
      await c2.end();
      out.push({ name: '2. tenant A lockPeriod stamps tenantId = A',
        ok: row.rows[0]?.tenantId === tA,
        detail: `tenantId=${row.rows[0]?.tenantId?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 3 — pilot B independently locks same (year, month)
  let lockBId = '';
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const r: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tB, 'b');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant B's principal (SEC-35)
        // Phase 7A-RBAC (legacy harness, R-02): was callerB; now tenant B's lock actor
        return svc.lockPeriod({ year: Y, month: M, reason: 'B' } as any, lockerB);
      });
      lockBId = r.id;
      out.push({ name: '3. tenant B lockPeriod for SAME (year, month) succeeds',
        ok: !!r.id && r.id !== lockAId,
        detail: `idA=${lockAId.slice(0,8)} idB=${r.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 4 — tenant A listLockedPeriods returns only A rows
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const r: any[] = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant A's principal (SEC-35)
        return svc.listLockedPeriods(callerA);
      });
      // Phase 3 Package A (legacy harness): tenantId is returned to platform principals only (SEC-35: no foreign attribution data); "only A rows" is checked as "B's row absent"
      const onlyA = !r.some((row) => row.id === lockBId) && r.every((row) => row.tenantId === undefined);
      out.push({ name: '4. tenant A listLockedPeriods returns only A rows',
        ok: onlyA && r.some((row) => row.id === lockAId),
        detail: `count=${r.length} hasA=${r.some((row)=>row.id===lockAId)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 5 — tenant B listLockedPeriods returns only B rows
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const r: any[] = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tB, 'b');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant B's principal (SEC-35)
        return svc.listLockedPeriods(callerB);
      });
      // Phase 3 Package A (legacy harness): as case 4 (tenantId is platform-only)
      const onlyB = !r.some((row) => row.id === lockAId) && r.every((row) => row.tenantId === undefined);
      out.push({ name: '5. tenant B listLockedPeriods returns only B rows',
        ok: onlyB && r.some((row) => row.id === lockBId),
        detail: `count=${r.length} hasB=${r.some((row)=>row.id===lockBId)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 6 — tenant A unlockPeriod on tenant B id raises NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let threw = false, refusal = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          // Phase 3 Package A (legacy harness): was caller-less; now tenant A's principal (SEC-35)
          // Phase 7A-RBAC (legacy harness, R-02): was callerA; now tenant A's lock actor, so the refusal is the tenant isolation (404), not a missing capability
          await svc.unlockPeriod(lockBId, lockerA);
        });
      } catch (e: any) { threw = true; refusal = `${e?.status ?? '?'}:${e?.response?.code ?? e?.message ?? ''}`; }
      const c2 = pgClient(url); await c2.connect();
      const r = await c2.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM attendance_locked_periods WHERE id = $1`, [lockBId]);
      await c2.end();
      out.push({ name: '6. tenant A unlock on tenant B row rejected; B row intact',
        ok: threw && refusal === '404:ATTENDANCE.LOCK_NOT_FOUND' && r.rows[0]?.count === '1', detail: `threw=${threw} refusal=${refusal} count=${r.rows[0]?.count}` });
    } finally { await prisma.$disconnect(); }
  });

  // 7 — tenant B lock for an UNRELATED month does NOT block tenant A mutation in that month
  // Lock (tenantB, 2099, 9), then verify tenant A can mutate 2099-09 freely.
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tB, 'b');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant B's principal (SEC-35)
        // Phase 7A-RBAC (legacy harness, R-02): was callerB; now tenant B's lock actor
        return svc.lockPeriod({ year: Y, month: 9 } as any, lockerB);
      });
      const r: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 2 Package E (legacy harness): was caller-less; now tenant A's principal (SEC-10, BD-05)
        return svc.upsertRecord({ employeeId: empA, date: `${Y}-09-15`, status: 'PRESENT' } as any, actorA, callerA);
      });
      out.push({ name: '7. tenant B lock (Y,9) does NOT block tenant A mutation in (Y,9)',
        ok: !!r.id, detail: `id=${r.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 8 — tenant A lock BLOCKS tenant A mutation in same period
  // Phase 2 Package E (legacy harness): was "a tenant-wide (employeeId NULL) lock blocks a write" with no caller — it already failed before SEC-10 (07-BASELINE: 12/13) because locks are per-employee since Phase 2C #33 and a legacy tenant-wide lock no longer blocks single-employee writes; now tenant A's principal is refused by tenant A's employee lock for empA (the lock refusal, not a caller refusal) with nothing written; whether tenant-wide locks should block again is open (BD-41) and only reported in the detail (obsolete expectation; Phase 2C #33, BD-41 open; SEC-10 for the caller)
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 3 Package A (legacy harness): the employee lock now shares month M with tenant A's tenant-wide lock (case 2) — UNIQUE(tenantId, year, month) refused that before SEC-35 (B4 / TW-026); the migration replaced it with partial unique indexes (SEC-35, BD-41-A)
      const ME = M;
      const mm = String(ME).padStart(2, '0');
      await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 3 Package A (legacy harness): the second argument is now the caller principal, not the actor id (SEC-35)
        // Phase 7A-RBAC (legacy harness, R-02): was callerA; now tenant A's lock actor (the WRITE below stays callerA)
        return svc.lockPeriod({ year: Y, month: ME, reason: 'A-emp', employeeId: empA } as any, lockerA);
      });
      let refusal = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          await svc.upsertRecord({ employeeId: empA, date: `${Y}-${mm}-20`, status: 'PRESENT' } as any, actorA, callerA);
        });
      } catch (e: any) { refusal = `${e?.status ?? '?'}:${e?.message ?? ''}`; }
      const c2 = pgClient(url); await c2.connect();
      const n = await c2.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM attendance_records WHERE "employeeId" = $1 AND date = $2::date`, [empA, `${Y}-${mm}-20`]);
      await c2.end();
      const blocked = /^400:.*is locked/.test(refusal) && n.rows[0]?.n === '0';
      const tenantWideBlocks = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        return svc.isPeriodLocked(Y, 9, empB); // tenant B's tenant-wide lock (case 7) vs empB
      });
      out.push({ name: '8. tenant A employee lock (same month as A tenant-wide lock) blocks tenant A mutation', ok: blocked,
        detail: `${blocked ? 'BadRequest (locked)' : 'UNEXPECTED'} refusal=${refusal} written=${n.rows[0]?.n}; tenant B's tenant-wide lock blocks tenant B's employee in (Y, 9) (BD-41-B; the same rule is asserted for (Y, M) in case 11)=${tenantWideBlocks}` });
    } finally { await prisma.$disconnect(); }
  });

  // 9 — tenant A lock at (Y, M) does NOT block tenant B mutation in DIFFERENT month (Y, 10)
  // (where B has no lock). Demonstrates that A's lock doesn't bleed into B.
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const r: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tB, 'b');
        // Phase 2 Package E (legacy harness): was caller-less; now tenant B's principal (SEC-10, BD-05)
        return svc.upsertRecord({ employeeId: empB, date: `${Y}-10-15`, status: 'PRESENT' } as any, actorB, callerB);
      });
      out.push({ name: '9. tenant A lock (Y,M) does NOT block tenant B mutation in (Y,10)',
        ok: !!r.id, detail: `id=${r.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 10 — NULL-tenant global lock should NOT block pilot tenant A mutation
  // (legacyLockId is the NULL-tenant row from case 1; let's pick a different month & try a tenant A upsert)
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Insert a NULL-tenant lock for a DIFFERENT month; tenant A in the same month should NOT be blocked.
      const c2 = pgClient(url); await c2.connect();
      await c2.query(
        `INSERT INTO attendance_locked_periods(id, year, month, "lockedAt", "tenantId") VALUES (gen_random_uuid()::text, 2099, 7, now(), NULL) ON CONFLICT DO NOTHING`);
      await c2.end();
      const r: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 2 Package E (legacy harness): was caller-less; now tenant A's principal (SEC-10, BD-05)
        return svc.upsertRecord({ employeeId: empA, date: '2099-07-15', status: 'PRESENT' } as any, actorA, callerA);
      });
      out.push({ name: '10. NULL-tenant global lock does NOT block tenant A pilot mutation',
        ok: !!r.id, detail: `id=${r.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 11 — concurrent ALS frames: lock checks isolated
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 4 (legacy harness, BD-41-B approved 2026-12-05): a tenant's
      // tenant-wide lock blocks every employee of THAT tenant, never another
      // tenant's. The Phase 3 expectation "empB is not locked in (Y, M)"
      // encoded the pre-BD-41-B rule: tenant B holds its own tenant-wide lock
      // in (Y, M) since case 3, so empB IS locked there now. The case keeps
      // its purpose (concurrent frames stay isolated) and is stricter: four
      // concurrent checks instead of two, including both cross-tenant
      // directions.
      const [a, b, aOtherTenantMonth, bOtherTenantMonth] = await Promise.all([
        withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          // empA: its employee lock (case 8) and tenant A's tenant-wide lock (case 2) in (Y, M)
          return svc.isPeriodLocked(Y, M, empA); // expect true
        }),
        withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tB, 'b');
          // empB: tenant B's own tenant-wide lock in (Y, M) (case 3) — BD-41-B
          return svc.isPeriodLocked(Y, M, empB); // expect true
        }),
        withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          // (Y, 9): only tenant B holds a (tenant-wide) lock (case 7) — must not reach empA
          return svc.isPeriodLocked(Y, 9, empA); // expect false
        }),
        withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tB, 'b');
          // (Y, 10): tenant B holds no lock (case 9); tenant A's locks must not reach empB
          return svc.isPeriodLocked(Y, 10, empB); // expect false
        }),
      ]);
      out.push({ name: '11. concurrent ALS frames: lock checks isolated',
        ok: a === true && b === true && aOtherTenantMonth === false && bOtherTenantMonth === false,
        detail: `A(Y,M)=${a} B(Y,M)=${b} A(Y,9 only B locked)=${aOtherTenantMonth} B(Y,10 only A context)=${bOtherTenantMonth}` });
    } finally { await prisma.$disconnect(); }
  });

  // 12 — unique constraint allows same (year, month) across two tenants (already proved by case 3)
  out.push({ name: '12. unique constraint permits SAME (year, month) across tenants',
    ok: !!lockAId && !!lockBId && lockAId !== lockBId,
    detail: `idA=${lockAId.slice(0,8)} idB=${lockBId.slice(0,8)}` });

  // 13 — unique constraint prevents duplicate (tenantId, year, month) on the same tenant
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // First lock for (tA, Y2, M2)
      await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a');
        // Phase 3 Package A (legacy harness): was caller-less; now tenant A's principal (SEC-35)
        // Phase 7A-RBAC (legacy harness, R-02): was callerA; now tenant A's lock actor
        return svc.lockPeriod({ year: Y2, month: M2 } as any, lockerA);
      });
      let threw = false, refusal = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a');
          await svc.lockPeriod({ year: Y2, month: M2 } as any, lockerA);
        });
      } catch (e: any) { threw = true; refusal = `${e?.status ?? '?'}:${e?.response?.code ?? e?.message ?? ''}`; }
      // Phase 7A-RBAC (legacy harness, R-02): the refusal must be the duplicate lock itself, not any error
      out.push({ name: '13. duplicate (tenantId, year, month) on same tenant rejected',
        ok: threw && refusal === '409:ATTENDANCE.PERIOD_ALREADY_LOCKED', detail: threw ? `refused (${refusal})` : 'UNEXPECTED' });
    } finally { await prisma.$disconnect(); }
  });

  await fs.mkdir(OUT_DIR, { recursive: true });
  const passed = out.filter((c) => c.ok).length;
  const total = out.length;
  await fs.writeFile(path.join(OUT_DIR, 'attendance-lock-period-isolation.json'),
    JSON.stringify({ passed, total, cases: out }, null, 2));
  const md = [
    `# Phase 2.49 — attendance lock-period isolation`, ``,
    `**${passed}/${total} PASS**`, ``,
    ...out.map((c) => `- ${c.ok ? 'PASS' : 'FAIL'} — ${c.name} — ${c.detail}`), ``,
  ].join('\n');
  await fs.writeFile(path.join(OUT_DIR, 'attendance-lock-period-isolation.md'), md);
  console.log(`[attendance-lock-period-isolation] ${passed}/${total} PASS`);
  // Phase 7A-RBAC (legacy harness, R-02): the fixture grant is removed before exit
  await revokeFixtureGrants();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  try { await revokeFixtureGrants(); } catch (e) { console.error('R-02 fixture grant cleanup failed', e); }
  process.exit(2);
});
