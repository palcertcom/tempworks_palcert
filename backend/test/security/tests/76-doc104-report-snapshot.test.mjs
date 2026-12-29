// Doc 104 RP-D8, approved 2026-12-17 ("Start RP-D8"): a report page's
// statements (the count, the rows, and for `attendance` the historical-orphan
// summary of doc 100 F-4) read one snapshot. Both engines run them in one
// `REPEATABLE READ, READ ONLY` transaction (`inReportSnapshot`), so `total`
// and the rows agree even when another request writes between them. Before,
// each statement ran on its own at READ COMMITTED, so a write in between made
// `total` (and an export's truncation marker) disagree with the rows.
//
// These tests drive the compiled ReportsService in-process against the fixture
// database, as test 75 does: the suite's server refuses the safe-runtime flag
// (lib/server.mjs), and a write must be placed exactly between two statements
// of one report, which only an in-process client wrapper can do. The
// negative-control runner swaps the build through DIST_DIR.
//
// The concurrent write commits on a different connection (the suite's own
// pool, autocommit) after the report's first statement returns. Synthetic
// data only.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { employee } from '../lib/phase2.mjs';
import { DIST_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';
import { recordingPrisma, queriesOf } from '../lib/report-recording.mjs';

const MARK = 'Rps104snap';
const TIE = new Date('2043-03-01T00:00:00.007Z');
const N0 = 6;
const S = { emp: [] };
const M = {};
let pool, prisma, seq = 0;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);

before(async () => {
  for (let i = 1; i <= N0; i++) {
    S.emp.push(await employee(`RPS104S-E${i}`, { tenant: 'A', agency: 'AG_A1', firstName: `G${i}`, lastName: MARK, extra: { createdAt: TIE } }));
  }
  ({ ReportsService: M.ReportsService } = await dist('reports/reports.service.js'));
  ({ withRequestContext: M.withRequestContext } = await dist('saas/context/als.js'));
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

after(async () => {
  try {
    await q('DELETE FROM employees WHERE id = ANY($1::text[])', [S.emp]);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

const FLAGS = (on) => ({ tenantSafeReportsEnabled: () => on, tenantContextRequiredForSafeReports: () => true });
const TENANT_A = () => ({ id: ids.T_A, slug: 'tenant-a', name: 'Tenant A', status: 'ACTIVE', region: 'eu' });
const CALLER = { id: ids.U_A_SYSADMIN, tenantId: ids.T_A };
const BY_MARK = [{ fieldName: 'lastName', operator: 'eq', value: MARK, valueType: 'string' }];
const PLAIN = { dataSource: 'employees', columns: [{ columnName: 'id' }, { columnName: 'firstName' }], filters: BY_MARK, sorting: [] };
const GROUPED = { dataSource: 'employees', columns: [{ columnName: 'firstName', isGrouped: true }, { columnName: 'id', isAggregated: true, aggregationType: 'COUNT' }], filters: BY_MARK, sorting: [] };
const AGG_ONLY = { dataSource: 'employees', columns: [{ columnName: 'id', isAggregated: true, aggregationType: 'COUNT' }], filters: BY_MARK, sorting: [] };
const ATTENDANCE = { dataSource: 'attendance', columns: [{ columnName: 'id' }, { columnName: 'date' }, { columnName: 'status' }], filters: [], sorting: [] };

/**
 * Run a report with a recording client. `between` (optional) runs once, after
 * the report's first query returns and before its next one.
 */
async function run(report, { safe, between } = {}) {
  let fired = false;
  const probes = [];
  const { client, calls } = recordingPrisma(prisma, {
    onStatement: async (rec, db) => {
      if (rec.kind !== 'tagged' && rec.kind !== 'unsafe') return;
      if (rec.tx !== null && probes.length === 0) {
        // Not recorded: read the transaction's own settings on its client.
        const [s] = await db.$queryRawUnsafe(`SELECT current_setting('transaction_isolation') AS iso, current_setting('transaction_read_only') AS ro`); // @tenant-reviewed: test probe, reads no table
        probes.push(s);
      }
      if (between && !fired) { fired = true; await between(); }
    },
  });
  const direct = safe && (report === GROUPED || report === AGG_ONLY);
  const svc = new M.ReportsService(client, FLAGS(!!safe && !direct));
  const exec = () => direct ? svc.executeReportTenantSafe(report, { page: 1, limit: 100 }, CALLER)
    : svc.executeReport(report, { page: 1, limit: 100 }, CALLER);
  let out, err;
  try { out = safe ? await M.withRequestContext({ requestId: 'rps104s', tenant: TENANT_A() }, exec) : await exec(); } catch (e) { err = e; }
  return { out, err, calls, probes, fired };
}

const marked = async () => Number((await one(`SELECT count(*)::int AS n FROM employees WHERE "lastName" = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL`, [MARK, ids.T_A])).n);
const markedNames = async () => Number((await one(`SELECT count(DISTINCT "firstName")::int AS n FROM employees WHERE "lastName" = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL`, [MARK, ids.T_A])).n);

/** Insert one more matching employee, committed on another connection. */
const insertOne = async () => { seq += 1; S.emp.push(await employee(`RPS104S-N${seq}`, { tenant: 'A', agency: 'AG_A1', firstName: `GN${seq}`, lastName: MARK, extra: { createdAt: TIE } })); };
/** Soft-delete one matching employee, committed on another connection. */
const softDeleteOne = async () => {
  const r = await q(`UPDATE employees SET "deletedAt" = now() WHERE id = (SELECT id FROM employees WHERE "lastName" = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL ORDER BY id LIMIT 1) RETURNING id`, [MARK, ids.T_A]);
  need(r.length === 1, 'one marked employee soft-deleted');
};

secTest('D104-RPD8-ONE-SNAPSHOT-01', { area: 'reports', sec: ['DOC104-RP-D8'], title: 'both report engines run every statement of a report page (count, rows, orphan summary) in one REPEATABLE READ, READ ONLY transaction whose first statement sets that mode; nothing runs outside it' }, async () => {
  const cases = [
    ['legacy plain', PLAIN, false, 2],
    ['legacy grouped', GROUPED, false, 2],
    ['legacy aggregate-only', AGG_ONLY, false, 1],
    ['legacy attendance (orphan summary)', ATTENDANCE, false, 3],
    ['safe plain', PLAIN, true, 2],
    ['direct grouped', GROUPED, true, 2],
    ['direct aggregate-only', AGG_ONLY, true, 2],
    ['safe attendance (orphan summary)', ATTENDANCE, true, 3],
  ];
  for (const [what, report, safe, nQueries] of cases) {
    const { out, err, calls, probes } = await run(report, { safe });
    violation('NO_ERROR', !err, `${what}: ${err?.getResponse?.()?.code ?? ''} ${String(err?.message ?? err).slice(0, 300)}`);
    need(out, `${what}: a result`);
    const begins = calls.filter((c) => c.kind === 'begin');
    violation('ONE_TRANSACTION', begins.length === 1, `${what}: ${begins.length} transaction(s) begun`);
    const tx = begins[0]?.tx;
    violation('TX_TIMEOUT', begins[0]?.opts?.timeout === 300_000 && begins[0]?.opts?.maxWait > 0, `${what}: transaction options ${JSON.stringify(begins[0]?.opts)}`);
    // As PostgreSQL reports it, inside the transaction after its first report statement.
    violation('REPEATABLE_READ', probes[0]?.iso === 'repeatable read', `${what}: transaction_isolation ${probes[0]?.iso}`);
    violation('READ_ONLY', probes[0]?.ro === 'on', `${what}: transaction_read_only ${probes[0]?.ro}`);
    const inTx = calls.filter((c) => c.kind !== 'begin' && c.tx === tx);
    violation('SET_FIRST', inTx[0]?.kind === 'executeRaw' && /^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY$/.test(String(inTx[0]?.sql).trim()),
      `${what}: first statement in the transaction: ${inTx[0]?.kind} ${String(inTx[0]?.sql).slice(0, 120)}`);
    const queries = queriesOf(calls);
    const outside = queries.filter((c) => c.tx !== tx);
    violation('ALL_IN_SNAPSHOT', outside.length === 0, `${what}: ${outside.length} statement(s) outside the snapshot: ${outside.map((c) => String(c.sql).replace(/\s+/g, ' ').slice(0, 80)).join(' | ')}`);
    violation('STATEMENT_COUNT', queries.length === nQueries, `${what}: ${queries.length} report statement(s), expected ${nQueries}`);
    violation('ENGINE', queries.every((c) => c.kind === (safe ? 'unsafe' : 'tagged')), `${what}: statement kinds ${queries.map((c) => c.kind).join(',')}`);
  }
});

secTest('D104-RPD8-WRITE-BETWEEN-STATEMENTS-01', { area: 'reports', sec: ['DOC104-RP-D8'], title: 'a row inserted or soft-deleted (and committed) by another connection between a report\'s count and its rows changes neither: total, primaryTotal and the rows all reflect the snapshot of the first statement, in both engines and for grouped reports' }, async () => {
  const cases = [
    ['legacy plain, insert', PLAIN, false, insertOne, 'rows'],
    ['legacy plain, soft delete', PLAIN, false, softDeleteOne, 'rows'],
    ['legacy grouped, insert (a new group)', GROUPED, false, insertOne, 'groups'],
    ['direct grouped, insert', GROUPED, true, insertOne, 'groups'],
    ['direct grouped, soft delete', GROUPED, true, softDeleteOne, 'groups'],
    ['safe plain, insert', PLAIN, true, insertOne, 'rows'],
    ['safe plain, soft delete', PLAIN, true, softDeleteOne, 'rows'],
  ];
  for (const [what, report, safe, write, unit] of cases) {
    const before = unit === 'groups' ? await markedNames() : await marked();
    const { out, err, fired } = await run(report, { safe, between: write });
    violation('NO_ERROR', !err, `${what}: ${err?.getResponse?.()?.code ?? ''} ${String(err?.message ?? err).slice(0, 300)}`);
    need(out && fired, `${what}: the report ran and the write happened between its statements`);
    const afterN = unit === 'groups' ? await markedNames() : await marked();
    need(afterN !== before, `${what}: the concurrent write committed (${before} -> ${afterN})`);
    violation('TOTAL_MATCHES_ROWS', out.total === out.rows.length, `${what}: total ${out.total}, rows ${out.rows.length} (before the write ${before}, after ${afterN})`);
    violation('SNAPSHOT_OF_FIRST_STATEMENT', out.total === before && out.rows.length === before, `${what}: total ${out.total}, rows ${out.rows.length}, expected ${before} (the state when the report began; ${afterN} after the write)`);
    if (unit === 'rows') violation('PRIMARY_TOTAL', out.primaryTotal === before, `${what}: primaryTotal ${out.primaryTotal}, expected ${before}`);
  }
});
