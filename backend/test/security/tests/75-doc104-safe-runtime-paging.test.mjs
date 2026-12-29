// Doc 104 step 4 (RP-D5, RP-D6, RP-D7) and RP-D9 (a), approved 2026-12-17:
// the tenant-safe report runtime (`TENANT_SAFE_REPORTS_ENABLED`, off by default).
//
//   RP-D5  the composer orders by the report's saved sort keys (they used to be
//          dropped), else the source's default sort, else the legacy engine's
//          default <primary>."createdAt" DESC; every statement ends with the row
//          key (the primary id, then each joined table's id, in the direction
//          of the first key). The count statement returns `n` (the rows) and
//          `primaryTotal` (the distinct primary rows), as the legacy engine.
//   RP-D6  Phase 2C replaces the blanket refusal with exact grouped output.
//          An invalid grouped definition still fails before the first read.
//   RP-D7  the unwired TenantSafeReportsService builds its statement with the
//          same composer (it used to build its own, with no row key).
//   RP-D9  a stored report filter (fieldName / operator / value / value2 /
//          valueType) is read as the legacy engine reads it, and selects the
//          same rows; a filter it cannot apply is refused with a 400
//          (unknown field, unsupported operator, invalid value), never
//          dropped and never a 500 (finding RP-8).
//
// The security suite's server refuses to start with the safe-runtime flag set
// (lib/server.mjs), so these tests drive the compiled services in-process with
// a flag stub, in a request context of tenant A, against the fixture
// database. The negative-control runner swaps the build through DIST_DIR.
//
// The rows share one createdAt millisecond and one last name, so every sort
// key ties and only the row key orders them. Tenant B and soft-deleted rows
// with the same marker must never appear. Synthetic data only.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { employee, document } from '../lib/phase2.mjs';
import { DIST_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';
import { recordingPrisma, queriesOf } from '../lib/report-recording.mjs';

const MARK = 'Rps104tie';
const TIE = new Date('2043-02-01T00:00:00.004Z');
const N_A = 9;
const S = { emp: [], extra: [], docs: [] };
const M = {};          // compiled modules
let pool, prisma;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);

before(async () => {
  for (let i = 1; i <= N_A; i++) {
    // Filter fixtures (RP-D9): years of experience i, date of birth 1980-01-0i,
    // a license category for E1..E3 only.
    S.emp.push(await employee(`RPS104-E${i}`, { tenant: 'A', agency: 'AG_A1', firstName: `F${i}`, lastName: MARK,
      extra: { createdAt: TIE, yearsExperience: i, dateOfBirth: new Date(`1980-01-0${i}T00:00:00.000Z`), licenseCategory: i <= 3 ? 'Rps104-L' : null } }));
  }
  S.extra.push(await employee('RPS104-EB', { tenant: 'B', agency: 'AG_B1', firstName: 'FB', lastName: MARK, extra: { createdAt: TIE } }));
  S.extra.push(await employee('RPS104-EDEL', { tenant: 'A', agency: 'AG_A1', firstName: 'FD', lastName: MARK, deleted: true, extra: { createdAt: TIE } }));
  const typeId = (await one('SELECT "documentTypeId" AS t FROM documents WHERE id = $1', [ids.D_A1]))?.t;
  need(typeId, 'fixture document D_A1 has a document type');
  for (const [emp, n] of [[1, 3], [2, 3], [3, 1]]) {
    for (let k = 1; k <= n; k++) {
      S.docs.push(await document(`RPS104-D${emp}-${k}`, { tenant: 'A', ownerId: S.emp[emp - 1], typeId, extra: { createdAt: TIE } }));
    }
  }

  ({ ReportsService: M.ReportsService } = await dist('reports/reports.service.js'));
  ({ composeReportSql: M.compose } = await dist('saas/reports/runtime/compose-sql.js'));
  ({ TENANT_SAFE_SOURCES: M.SOURCES } = await dist('saas/reports/runtime/report-sources.js'));
  ({ TenantSafeReportsService: M.TenantSafeReportsService } = await dist('saas/reports/runtime/tenant-safe-reports.service.js'));
  ({ withRequestContext: M.withRequestContext } = await dist('saas/context/als.js'));
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

after(async () => {
  try {
    await q('DELETE FROM documents WHERE id = ANY($1::text[])', [S.docs]);
    await q('DELETE FROM employees WHERE id = ANY($1::text[])', [[...S.emp, ...S.extra]]);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

// ── Harness: the live adapter (ReportsService.executeReport) with the flag on ──

const FLAGS_ON = { tenantSafeReportsEnabled: () => true, tenantContextRequiredForSafeReports: () => true };
const TENANT_A = () => ({ id: ids.T_A, slug: 'tenant-a', name: 'Tenant A', status: 'ACTIVE', region: 'eu' });
const inTenantA = (fn) => M.withRequestContext({ requestId: 'rps104', tenant: TENANT_A() }, fn);

/**
 * A ReportsService whose Prisma client records every raw statement, including
 * those on the client of the RP-D8 snapshot transaction. `calls` holds the
 * queries only (the snapshot's SET TRANSACTION is not a report statement).
 */
function safeService() {
  const { client, calls } = recordingPrisma(prisma);
  // `all` is the live list of every recorded call (a transaction begun counts too).
  return { svc: new M.ReportsService(client, FLAGS_ON), all: calls, get calls() { return queriesOf(calls); } };
}

/** Run a report object on the safe runtime as a tenant-A caller. SQL errors are assertion failures. */
async function runSafe(report, page, limit) {
  const rec = safeService();
  const { svc } = rec;
  let out;
  try {
    out = await inTenantA(() => svc.executeReport(report, { page, limit }, { id: ids.U_A_SYSADMIN, tenantId: ids.T_A }));
  } catch (e) {
    violation('NO_ERROR', false, `page ${page} limit ${limit}: ${e?.response?.code ?? ''} ${String(e?.message ?? e).slice(0, 300)}`);
  }
  const calls = rec.calls;
  violation('SAFE_RUNTIME_USED', calls.some((c) => c.kind === 'unsafe' && c.sql.includes(`"${M.SOURCES[report.dataSource].def.primaryAlias}"."tenantId" = $1`)) && !calls.some((c) => c.kind === 'tagged'),
    `the report did not run on the safe runtime (${calls.map((c) => c.kind).join(',')})`);
  return out;
}

async function walk(report, limit, keyOf) {
  const first = await runSafe(report, 1, limit);
  const keys = first.rows.map(keyOf);
  for (let page = 2; page <= Math.ceil(first.total / limit); page++) keys.push(...(await runSafe(report, page, limit)).rows.map(keyOf));
  return { first, keys };
}
const dupes = (xs) => xs.filter((x, i) => xs.indexOf(x) !== i);
const sameSet = (xs, ys) => xs.length === ys.length && [...xs].sort().join() === [...ys].sort().join();
const sorted = (xs, dir) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0) * (dir === 'DESC' ? -1 : 1));

// Report objects carry filters in the stored format (report_filters / the
// save and preview DTO), as the adapter receives them. The composer and the
// unwired service take the composer's own format (BY_MARK_SAFE).
const BY_MARK = [{ fieldName: 'lastName', operator: 'eq', value: MARK, valueType: 'string' }];
const BY_MARK_SAFE = [{ field: 'lastName', op: '=', value: MARK }];
const EMP = (sorting) => ({ dataSource: 'employees', columns: [{ columnName: 'id' }, { columnName: 'firstName' }, { columnName: 'lastName' }], filters: BY_MARK, sorting });

// ── RP-D5 ────────────────────────────────────────────────────────────────────

secTest('D104-RPD5-SAFE-DEFAULT-ORDER-01', { area: 'reports', sec: ['DOC104-RP-D5'], title: 'safe runtime, no sort (createdAt DESC), every key tied: each page size 1..8 returns every own-tenant row exactly once, ordered by id DESC; total and primaryTotal = 9' }, async () => {
  for (let limit = 1; limit <= 8; limit++) {
    const { first, keys } = await walk(EMP([]), limit, (r) => r.id);
    violation('TOTAL_IS_ROWS', first.total === N_A && first.primaryTotal === N_A, `limit ${limit}: total ${first.total}, primaryTotal ${first.primaryTotal}, expected ${N_A}`);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('NO_SKIP_NO_FOREIGN', sameSet(keys, S.emp), `limit ${limit}: got ${keys.length} rows ${keys.join(',')}`);
    violation('ROW_KEY_DIRECTION', keys.join() === sorted(S.emp, 'DESC').join(), `limit ${limit}: order ${keys.join(',')} is not id DESC`);
  }
});

secTest('D104-RPD5-SAFE-SAVED-SORTS-01', { area: 'reports', sec: ['DOC104-RP-D5'], title: 'safe runtime uses the saved sort keys in order (they used to be dropped): a distinct key decides, a tied first key defers to the second, the row key follows the first direction, an unknown key is skipped' }, async () => {
  const byFirst = (dir) => sorted(S.emp.map((id, i) => ({ id, f: `F${i + 1}` })).map((x) => x.f), dir);
  const cases = [
    ['firstName DESC', [{ columnName: 'firstName', direction: 'DESC' }], (rows) => rows.map((r) => r.firstName).join() === byFirst('DESC').join()],
    ['lastName DESC (tied), firstName ASC', [{ columnName: 'lastName', direction: 'DESC' }, { columnName: 'firstName', direction: 'ASC' }], (rows) => rows.map((r) => r.firstName).join() === byFirst('ASC').join()],
    ['lastName ASC (tied): row key id ASC', [{ columnName: 'lastName', direction: 'ASC' }], (rows) => rows.map((r) => r.id).join() === sorted(S.emp, 'ASC').join()],
    ['unknown key skipped, then firstName DESC', [{ columnName: 'noSuchField', direction: 'ASC' }, { columnName: 'firstName', direction: 'DESC' }], (rows) => rows.map((r) => r.firstName).join() === byFirst('DESC').join()],
  ];
  for (const [what, sorting, ok] of cases) {
    for (const limit of [2, 4, 9]) {
      const { keys } = await walk(EMP(sorting), limit, (r) => r.id);
      const rows = [];
      for (const id of keys) rows.push({ id, firstName: `F${S.emp.indexOf(id) + 1}` });
      violation('NO_REPEAT', dupes(keys).length === 0 && sameSet(keys, S.emp), `${what}, limit ${limit}: ${keys.join(',')}`);
      violation('SAVED_SORT_ORDER', ok(rows), `${what}, limit ${limit}: order ${rows.map((r) => r.firstName).join(',')}`);
    }
  }
});

secTest('D104-RPD5-SAFE-EDIT-BETWEEN-PAGES-01', { area: 'reports', sec: ['DOC104-RP-D5'], title: 'safe runtime, the R4 scenario: an ordinary edit to a row of page 1 between page reads does not make a row repeat or disappear (8 of 9 rows were reached before)' }, async () => {
  const limit = 3;
  for (let round = 1; round <= 3; round++) {
    const first = await runSafe(EMP([]), 1, limit);
    const keys = first.rows.map((r) => r.id);
    // A new row version for a page-1 row, on a column that is not a sort key.
    const n = (await q('UPDATE employees SET "updatedAt" = now() + make_interval(secs => $2) WHERE id = $1 RETURNING id', [keys[round % keys.length], round])).length;
    need(n === 1, `round ${round}: the edit touched ${n} rows`);
    for (let page = 2; page <= Math.ceil(first.total / limit); page++) keys.push(...(await runSafe(EMP([]), page, limit)).rows.map((r) => r.id));
    violation('NO_REPEAT', dupes(keys).length === 0, `round ${round}: repeated ${dupes(keys).join(',')}`);
    violation('NO_SKIP', sameSet(keys, S.emp), `round ${round}: reached ${new Set(keys).size} of ${N_A}`);
  }
});

secTest('D104-RPD5-SAFE-JOIN-TOTAL-01', { area: 'reports', sec: ['DOC104-RP-D5'], title: 'safe runtime, one-to-many source (employees_documents): total = parent/child rows, primaryTotal = parents, every page size 1..5 reaches every pair exactly once' }, async () => {
  const report = { dataSource: 'employees_documents', columns: [{ columnName: 'empId' }, { columnName: 'docName' }], filters: [{ fieldName: 'empLastName', operator: 'eq', value: MARK, valueType: 'string' }], sorting: [] };
  const keyOf = (r) => (r.docName ? r.docName : `${r.empId}/-`);
  const docNames = [];
  for (const [emp, n] of [[1, 3], [2, 3], [3, 1]]) for (let k = 1; k <= n; k++) docNames.push(`P2DOC RPS104-D${emp}-${k}`);
  const want = [...docNames, ...S.emp.slice(3).map((e) => `${e}/-`)];
  for (let limit = 1; limit <= 5; limit++) {
    const { first, keys } = await walk(report, limit, keyOf);
    violation('TOTAL_IS_ROWS', first.total === want.length, `limit ${limit}: total ${first.total}, expected ${want.length}`);
    violation('PRIMARY_TOTAL', first.primaryTotal === N_A, `limit ${limit}: primaryTotal ${first.primaryTotal}, expected ${N_A}`);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('NO_SKIP_NO_FOREIGN', sameSet(keys, want), `limit ${limit}: got ${keys.length} of ${want.length}: ${keys.join(',')}`);
  }
});

secTest('D104-RPD5-COMPOSER-ALL-SOURCES-01', { area: 'reports', sec: ['DOC104-RP-D5'], title: 'every READY safe source: the composed ORDER BY ends with the row key (primary id, then each joined id) in the first key direction, defaults to createdAt DESC (or the source default sort), and both statements run on the fixture schema' }, async () => {
  const ctx = { tenantId: ids.T_A, platformAdmin: false };
  let n = 0;
  for (const [key, m] of Object.entries(M.SOURCES)) {
    if (m.status !== 'READY' || !m.def) continue;
    n += 1;
    const def = m.def;
    const aliases = [def.primaryAlias, ...(def.tenantAwareJoins ?? []).map((j) => j.alias)];
    const rowKey = (dir) => aliases.map((a) => `"${a}"."id" ${dir}`).join(', ');
    const field = Object.keys(def.fields)[0];
    const f = def.fields[field];
    const shapes = [
      ['default', {}, def.defaultSort
        ? `"${def.fields[def.defaultSort.field].alias}"."${def.fields[def.defaultSort.field].dbCol}" ${def.defaultSort.direction}, ${rowKey(def.defaultSort.direction)}`
        : `"${def.primaryAlias}"."createdAt" DESC, ${rowKey('DESC')}`],
      ['one key ASC', { sorts: [{ field, direction: 'ASC' }] }, `"${f.alias}"."${f.dbCol}" ASC, ${rowKey('ASC')}`],
      ['one key DESC', { sorts: [{ field, direction: 'DESC' }] }, `"${f.alias}"."${f.dbCol}" DESC, ${rowKey('DESC')}`],
    ];
    for (const [what, extra, wantOrder] of shapes) {
      const c = M.compose({ def, columns: [], limit: 2, ...extra }, ctx);
      const got = (c.sql.match(/ ORDER BY (.*) LIMIT \d+ OFFSET \d+$/) ?? [])[1];
      violation('ROW_KEY_LAST', got === wantOrder, `${key} ${what}: ORDER BY ${got}, expected ${wantOrder}`);
      try {
        await q(c.sql, c.params);
        const cnt = await one(c.countSql, c.params);
        violation('COUNT_SHAPE', Number.isInteger(cnt?.n) && Number.isInteger(cnt?.primaryTotal) && cnt.primaryTotal <= cnt.n, `${key}: count row ${JSON.stringify(cnt)}`);
      } catch (e) {
        violation('NO_DB_ERROR', false, `${key} ${what}: ${String(e.message).slice(0, 200)}`);
      }
    }
  }
  need(n === 24, `expected the 24 READY safe sources, found ${n}`);
});

// ── RP-D6 ────────────────────────────────────────────────────────────────────

secTest('D104-RPD6-SAFE-GROUPED-01', { area: 'reports', sec: ['DOC104-RP-D6'], title: 'safe runtime returns only the expected tenant group or summary, never the raw population, and refuses invalid shapes before SQL' }, async () => {
  const group = { columnName: 'lastName', isGrouped: true };
  const count = { columnName: 'id', isAggregated: true, aggregationType: 'COUNT' };
  for (const [columns, expected] of [
    [[group, count], { lastName: MARK, id: N_A }],
    [[count], { id: N_A }],
    [[group], { lastName: MARK }],
  ]) {
    const result = await runSafe({ ...EMP([]), columns }, 1, 10);
    violation('ONLY_EXPECTED_GROUP', result.total === 1 && !('primaryTotal' in result)
      && JSON.stringify(result.rows) === JSON.stringify([expected]), 'unexpected group, count or raw rows');
  }
  const license = { ...EMP([]), columns: [{ columnName: 'licenseCategory', isGrouped: true }, count] };
  const first = await runSafe(license, 1, 1);
  const last = await runSafe(license, 2, 1);
  violation('NULL_GROUP', first.total === 2 && first.rows.length === 1 && first.rows[0].licenseCategory === 'Rps104-L'
    && first.rows[0].id === 3 && last.total === 2 && last.rows.length === 1
    && last.rows[0].licenseCategory === null && last.rows[0].id === 6, 'missing license or null group');
  const joined = { dataSource: 'employees_documents', sorting: [], columns: [
    { columnName: 'empId', isGrouped: true }, { ...count, columnName: 'docName' }],
    filters: [{ fieldName: 'empLastName', operator: 'eq', value: MARK, valueType: 'string' }] };
  const result = await runSafe(joined, 1, 20);
  const amounts = new Map(result.rows.map(row => [row.empId, row.docName]));
  violation('JOIN_COUNTS', result.total === N_A && S.emp.every((id, i) => amounts.get(id) === ([3, 3, 1][i] ?? 0)),
    'each visible parent occurs once, and COUNT(child) ignores null rows');
  const rec = safeService();
  let err;
  try {
    await inTenantA(() => rec.svc.executeReportTenantSafe(
      { ...EMP([]), columns: [group, { columnName: 'firstName' }] }, {}, { id: ids.U_A_SYSADMIN, tenantId: ids.T_A }));
  } catch (e) { err = e; }
  violation('REFUSED_400', err?.getStatus?.() === 400 && err?.getResponse?.()?.code === 'REPORT.GROUPING_INVALID', 'incomplete grouping');
  violation('NO_SQL', rec.all.length === 0, 'invalid grouping reached SQL');
  // Positive control: a column flagged as aggregated without a function is a plain column (RP-D3 definition).
  const p = await runSafe({ ...EMP([]), columns: [{ columnName: 'id', isAggregated: true, aggregationType: null }] }, 1, 20);
  violation('PLAIN_RUNS', p.total === N_A && sameSet(p.rows.map((r) => r.id), S.emp), `plain control: total ${p.total}`);
});

// ── RP-D7 ────────────────────────────────────────────────────────────────────

secTest('D104-RPD7-SERVICE-DELEGATES-01', { area: 'reports', sec: ['DOC104-RP-D7'], title: 'TenantSafeReportsService builds exactly the composer\'s statement (saved order + row key, structured joins); paging it by offset reaches every row once' }, async () => {
  const seen = [];
  class Probe extends M.TenantSafeReportsService {
    async executeViaAdapter(sql, countSql, params, _def, columns) {
      seen.push({ sql, countSql, params });
      const rows = (await q(sql, params)).map((r) => Object.fromEntries(columns.map((c) => [c, r[c]])));
      const total = (await one(countSql, params))?.n ?? 0;
      return { rows, total, source: _def.key, columns };
    }
  }
  const svc = new Probe(FLAGS_ON);
  const ctx = { tenantId: ids.T_A, platformAdmin: false };
  const runReport = (req) => inTenantA(() => svc.runReport(req));

  // 1. Default order, paged by offset.
  const keys = [];
  for (let offset = 0; offset < N_A; offset += 4) {
    const r = await runReport({ source: 'employees', columns: ['id', 'firstName'], filters: BY_MARK_SAFE, limit: 4, offset });
    violation('TOTAL', r.total === N_A, `offset ${offset}: total ${r.total}`);
    keys.push(...r.rows.map((x) => x.id));
    const want = M.compose({ def: M.SOURCES.employees.def, columns: ['id', 'firstName'], filters: BY_MARK_SAFE, sorts: [], limit: 4, offset }, ctx);
    violation('ONE_BUILDER', seen.at(-1).sql === want.sql && seen.at(-1).countSql === want.countSql, `offset ${offset}: service SQL differs from the composer\n${seen.at(-1).sql}\n${want.sql}`);
  }
  violation('NO_REPEAT_NO_SKIP', dupes(keys).length === 0 && keys.join() === sorted(S.emp, 'DESC').join(), `offset paging: ${keys.join(',')}`);

  // 2. Caller order, lower case directions as the service accepts them.
  const r2 = await runReport({ source: 'employees', columns: ['id', 'firstName'], filters: BY_MARK_SAFE, orderBy: [{ field: 'firstName', direction: 'desc' }], limit: 20 });
  violation('ORDER_BY_PASSED', r2.rows.map((x) => x.firstName).join() === sorted(r2.rows.map((x) => x.firstName), 'DESC').join() && / ORDER BY "e"."firstName" DESC, "e"."id" DESC LIMIT /.test(seen.at(-1).sql), `orderBy: ${seen.at(-1).sql}`);

  // 3. A two-join source renders the structured joins and the full row key.
  await runReport({ source: 'employees_documents_type', columns: [], filters: [{ field: 'empLastName', op: '=', value: MARK }], limit: 50 });
  const last = seen.at(-1).sql;
  violation('ROW_KEY_ALL_JOINS', /"e"\."id" (ASC|DESC), "d"\."id" \1, "dt"\."id" \1 LIMIT /.test(last), `employees_documents_type: ${last.slice(last.indexOf(' ORDER BY'))}`);
});

// ── RP-D9 ────────────────────────────────────────────────────────────────────

const FLAGS_OFF = { tenantSafeReportsEnabled: () => false, tenantContextRequiredForSafeReports: () => true };
/** The legacy engine, in-process, for the same report object (the reference the safe runtime must match). */
async function runLegacy(report) {
  const { client, calls: all } = recordingPrisma(prisma);
  const out = await new M.ReportsService(client, FLAGS_OFF).executeReport(report, { page: 1, limit: 100 }, { id: ids.U_A_SYSADMIN, tenantId: ids.T_A });
  const calls = queriesOf(all).map((c) => c.kind);
  violation('LEGACY_ENGINE_USED', calls.length > 0 && calls.every((c) => c === 'tagged'), `reference run did not use the legacy engine (${calls.join(',')})`);
  return out;
}
const E = (...ns) => ns.map((n) => S.emp[n - 1]);
const F = (fieldName, operator, value, valueType = 'string', value2) => ({ fieldName, operator, value, valueType, ...(value2 !== undefined ? { value2 } : {}) });

secTest('D104-RPD9-SAFE-STORED-FILTERS-01', { area: 'reports', sec: ['DOC104-RP-D9'], title: 'safe runtime reads stored report filters (a 500 before): every legacy operator over text, number, date and enum fields selects exactly the rows the legacy engine selects for the same report' }, async () => {
  const cases = [
    ['eq', [F('firstName', 'eq', 'F3')], E(3)],
    ['ne', [F('firstName', 'ne', 'F3')], E(1, 2, 4, 5, 6, 7, 8, 9)],
    ['gt', [F('firstName', 'gt', 'F7')], E(8, 9)],
    ['gte', [F('firstName', 'gte', 'F7')], E(7, 8, 9)],
    ['lt', [F('firstName', 'lt', 'F3')], E(1, 2)],
    ['lte', [F('firstName', 'lte', 'F3')], E(1, 2, 3)],
    ['like (substring)', [F('firstName', 'like', '5')], E(5)],
    ['like (case-insensitive)', [F('firstName', 'like', 'f')], E(1, 2, 3, 4, 5, 6, 7, 8, 9)],
    ['in (trimmed list)', [F('firstName', 'in', 'F1, F4 ,F9')], E(1, 4, 9)],
    ['between', [F('firstName', 'between', 'F2', 'string', 'F4')], E(2, 3, 4)],
    ['is_null', [F('licenseCategory', 'is_null', '')], E(4, 5, 6, 7, 8, 9)],
    ['is_not_null', [F('licenseCategory', 'is_not_null', '')], E(1, 2, 3)],
    ['number gt', [F('yearsExperience', 'gt', '5', 'number')], E(6, 7, 8, 9)],
    ['number between', [F('yearsExperience', 'between', '2', 'number', '4')], E(2, 3, 4)],
    ['number in', [F('yearsExperience', 'in', '1,9', 'number')], E(1, 9)],
    ['date gte', [F('dateOfBirth', 'gte', '1980-01-05', 'date')], E(5, 6, 7, 8, 9)],
    ['date between', [F('dateOfBirth', 'between', '1980-01-02', 'date', '1980-01-03')], E(2, 3)],
    ['enum eq', [F('status', 'eq', 'ACTIVE')], E(1, 2, 3, 4, 5, 6, 7, 8, 9)],
    ['two filters (AND)', [F('yearsExperience', 'gte', '3', 'number'), F('licenseCategory', 'is_not_null', '')], E(3)],
  ];
  for (const [what, filters, want] of cases) {
    const report = { dataSource: 'employees', columns: [{ columnName: 'id' }], filters: [...BY_MARK, ...filters], sorting: [] };
    const safe = await runSafe(report, 1, 100);
    const legacy = await runLegacy(report);
    const got = safe.rows.map((r) => r.id); const ref = legacy.rows.map((r) => r.id);
    violation('FILTER_APPLIED', sameSet(got, want) && safe.total === want.length, `${what}: safe runtime returned ${got.length} rows (total ${safe.total}), expected ${want.length}`);
    violation('LEGACY_PARITY', sameSet(got, ref), `${what}: safe ${got.length} rows, legacy ${ref.length} rows`);
  }
});

secTest('D104-RPD9-SAFE-FILTER-REFUSED-01', { area: 'reports', sec: ['DOC104-RP-D9'], title: 'safe runtime: a stored filter it cannot apply (unknown field, unsupported operator, unparseable number or date, between without value2, a value the composer guard refuses) is a localized 400 with no SQL run, never a 500 and never dropped' }, async () => {
  const cases = [
    ['unknown field', F('noSuchField', 'eq', 'x'), 'REPORT.FILTER_FIELD_UNKNOWN', { field: 'noSuchField' }],
    ['unsupported operator', F('firstName', 'regex', 'F.*'), 'REPORT.FILTER_OPERATOR_UNSUPPORTED', { field: 'firstName', operator: 'regex' }],
    ['missing operator', { fieldName: 'firstName', value: 'F1', valueType: 'string' }, 'REPORT.FILTER_OPERATOR_UNSUPPORTED', { field: 'firstName' }],
    ['number that does not parse', F('yearsExperience', 'gt', 'abc', 'number'), 'REPORT.FILTER_VALUE_INVALID', { field: 'yearsExperience' }],
    ['empty number', F('yearsExperience', 'eq', '', 'number'), 'REPORT.FILTER_VALUE_INVALID', { field: 'yearsExperience' }],
    ['date that does not parse', F('dateOfBirth', 'gte', 'not-a-date', 'date'), 'REPORT.FILTER_VALUE_INVALID', { field: 'dateOfBirth' }],
    ['between without value2', F('firstName', 'between', 'F1'), 'REPORT.FILTER_VALUE_INVALID', { field: 'firstName' }],
    ['value refused by the composer guard', F('firstName', 'eq', 'F1 /* x */'), 'REPORT.FILTER_VALUE_INVALID', { field: 'firstName' }],
    ['in-list value refused by the guard', F('firstName', 'in', "F1,x; DROP TABLE employees"), 'REPORT.FILTER_VALUE_INVALID', { field: 'firstName' }],
  ];
  for (const [what, filter, code, params] of cases) {
    const rec = safeService();
    const { svc } = rec;
    let err;
    try { await inTenantA(() => svc.executeReport({ dataSource: 'employees', columns: [{ columnName: 'id' }], filters: [...BY_MARK, filter], sorting: [] }, { page: 1, limit: 10 }, { id: ids.U_A_SYSADMIN, tenantId: ids.T_A })); } catch (e) { err = e; }
    violation('REFUSED_400', err?.getStatus?.() === 400, `${what}: ${err ? `${err.getStatus?.() ? `HTTP ${err.getStatus()}` : 'no HTTP status (a 500)'} ${err.message}` : 'ran without error (the filter was dropped)'}`);
    const body = err?.getResponse?.() ?? {};
    violation('CODE', body.code === code, `${what}: code ${body.code}, expected ${code}`);
    violation('PARAMS', Object.entries(params).every(([k, v]) => body.params?.[k] === v), `${what}: params ${JSON.stringify(body.params)}`);
    violation('NO_SQL', rec.all.length === 0, `${what}: ${rec.all.map((c) => c.kind).join(',')} ran before the refusal`);
  }
});
