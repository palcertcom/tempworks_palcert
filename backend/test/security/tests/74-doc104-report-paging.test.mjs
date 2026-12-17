// Doc 104 step 1 (RP-D1, RP-D2, approved 2026-12-17) — report-engine paging.
//
//   RP-D1  a plain report (no grouped, no aggregated column) is ordered by its
//          sort keys (or createdAt DESC) and then by the row key: the primary
//          id, then each joined table's id, in the direction of the first key.
//          Walking every page returns every row exactly once.
//   RP-D2  `total` counts the rows the data query returns (one row per
//          parent/child pair for a one-to-many source); the former distinct
//          parent count is the additive `primaryTotal`.
//   Grouped reports keep their current SQL until RP-D3 is decided.
//
// The rows share one createdAt millisecond and one last name, so every sort
// key ties and only the row key orders them. Tenant B and soft-deleted rows
// with the same marker must never appear. Synthetic data only.
import { after, before } from 'node:test';
import { secTest, violation, need, assertOk } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { employee, document, p2id } from '../lib/phase2.mjs';

const A = () => tokenFor('U_A_SYSADMIN');
const MARK = 'Rpg104tie';
const TIE = new Date('2043-01-01T00:00:00.003Z');
const N_A = 9;                       // live tenant-A employees, all tied
const S = { emp: [], extra: [], docs: [], reports: [] };

before(async () => {
  for (let i = 1; i <= N_A; i++) {
    S.emp.push(await employee(`RPG104-E${i}`, { tenant: 'A', agency: 'AG_A1', firstName: `F${i}`, lastName: MARK, extra: { createdAt: TIE } }));
  }
  // Same marker, never reportable for tenant A: another tenant, and soft-deleted.
  S.extra.push(await employee('RPG104-EB', { tenant: 'B', agency: 'AG_B1', firstName: 'FB', lastName: MARK, extra: { createdAt: TIE } }));
  S.extra.push(await employee('RPG104-EDEL', { tenant: 'A', agency: 'AG_A1', firstName: 'FD', lastName: MARK, deleted: true, extra: { createdAt: TIE } }));
  // One-to-many: E1 and E2 three documents each, E3 one, the rest none.
  const typeId = (await one('SELECT "documentTypeId" AS t FROM documents WHERE id = $1', [ids.D_A1]))?.t;
  need(typeId, 'fixture document D_A1 has a document type');
  for (const [emp, n] of [[1, 3], [2, 3], [3, 1]]) {
    for (let k = 1; k <= n; k++) {
      S.docs.push(await document(`RPG104-D${emp}-${k}`, { tenant: 'A', ownerId: S.emp[emp - 1], typeId, extra: { createdAt: TIE } }));
    }
  }
});

after(async () => {
  try {
    for (const id of S.reports) await api('DELETE', `/reports/${id}`, { token: await A() });
    await q('DELETE FROM documents WHERE id = ANY($1::text[])', [S.docs]);
    await q('DELETE FROM employees WHERE id = ANY($1::text[])', [[...S.emp, ...S.extra]]);
  } finally { await closeDb(); }
});

async function saveReport(name, body) {
  const r = await api('POST', '/reports', { token: await A(), body: { name, ...body } });
  assertOk(r, `save report ${name}`);
  const id = payloadOf(r)?.id;
  need(id, `report id for ${name}`);
  S.reports.push(id);
  return id;
}
const run = async (id, page, limit) => {
  const r = await api('POST', `/reports/${id}/run`, { token: await A(), body: { page, limit } });
  assertOk(r, `run report page ${page} limit ${limit}`);
  return payloadOf(r);
};

/** Read every page up to `total` with the given page size; return the keys in order and the first page's payload. */
async function walk(id, limit, keyOf) {
  const first = await run(id, 1, limit);
  const keys = first.rows.map(keyOf);
  for (let page = 2; page <= Math.ceil(first.total / limit); page++) keys.push(...(await run(id, page, limit)).rows.map(keyOf));
  return { first, keys };
}
const dupes = (xs) => xs.filter((x, i) => xs.indexOf(x) !== i);
const sameSet = (xs, ys) => xs.length === ys.length && [...xs].sort().join() === [...ys].sort().join();
const sorted = (xs, dir) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0) * (dir === 'DESC' ? -1 : 1));

const EMP_COLS = [{ columnName: 'id', displayName: 'ID' }, { columnName: 'lastName', displayName: 'Last' }];
const BY_MARK = [{ fieldName: 'lastName', operator: 'eq', value: MARK, valueType: 'string' }];

secTest('D104-RPD1-PAGES-DEFAULT-01', { area: 'reports', sec: ['DOC104-RP-D1'], title: 'plain report, no sort (createdAt DESC), every key tied: each page size 1..8 returns every own-tenant row exactly once, ordered by id DESC' }, async () => {
  const id = await saveReport('D104 default order', { dataSource: 'employees', columns: EMP_COLS, filters: BY_MARK, sorting: [] });
  for (let limit = 1; limit <= 8; limit++) {
    const { first, keys } = await walk(id, limit, (r) => r.id);
    violation('TOTAL_IS_ROWS', first.total === N_A, `limit ${limit}: total ${first.total}, expected ${N_A}`);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('NO_SKIP_NO_FOREIGN', sameSet(keys, S.emp), `limit ${limit}: got ${keys.length} rows ${keys.join(',')}`);
    violation('ROW_KEY_DIRECTION', keys.join() === sorted(S.emp, 'DESC').join(), `limit ${limit}: order ${keys.join(',')} is not id DESC`);
  }
});

secTest('D104-RPD1-PAGES-SORTED-01', { area: 'reports', sec: ['DOC104-RP-D1'], title: 'plain report sorted by a tied column ASC: the row key follows the first sort direction (id ASC) and pages neither repeat nor skip' }, async () => {
  const id = await saveReport('D104 sorted asc', { dataSource: 'employees', columns: EMP_COLS, filters: BY_MARK, sorting: [{ columnName: 'lastName', direction: 'ASC' }] });
  for (let limit = 1; limit <= 8; limit++) {
    const { keys } = await walk(id, limit, (r) => r.id);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('ROW_KEY_DIRECTION', keys.join() === sorted(S.emp, 'ASC').join(), `limit ${limit}: order ${keys.join(',')} is not id ASC`);
  }
});

secTest('D104-RPD2-JOIN-TOTAL-01', { area: 'reports', sec: ['DOC104-RP-D2', 'DOC104-RP-D1'], title: 'one-to-many source (employees_documents): total = parent/child rows, primaryTotal = parents; paging by total reaches every pair exactly once' }, async () => {
  const id = await saveReport('D104 employees + documents', {
    dataSource: 'employees_documents',
    columns: [{ columnName: 'empId', displayName: 'Emp' }, { columnName: 'docName', displayName: 'Doc' }],
    filters: [{ fieldName: 'empLastName', operator: 'eq', value: MARK, valueType: 'string' }], sorting: [],
  });
  // 3 + 3 + 1 document rows, plus one NULL-extended row for each of the 6 employees without a document.
  const keyOf = (r) => (r.docName ? r.docName : `${r.empId}/-`);
  const docNames = [];
  for (const [emp, n] of [[1, 3], [2, 3], [3, 1]]) for (let k = 1; k <= n; k++) docNames.push(`P2DOC RPG104-D${emp}-${k}`);
  const want = [...docNames, ...S.emp.slice(3).map((e) => `${e}/-`)];
  for (let limit = 1; limit <= 5; limit++) {
    const { first, keys } = await walk(id, limit, keyOf);
    violation('TOTAL_IS_ROWS', first.total === want.length, `limit ${limit}: total ${first.total}, expected ${want.length}`);
    violation('PRIMARY_TOTAL', first.primaryTotal === N_A, `limit ${limit}: primaryTotal ${first.primaryTotal}, expected ${N_A}`);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('NO_SKIP_NO_FOREIGN', sameSet(keys, want), `limit ${limit}: got ${keys.length} of ${want.length}: ${keys.join(',')}`);
  }
});

secTest('D104-RPD1-GROUPED-UNCHANGED-01', { area: 'reports', sec: ['DOC104-RP-D1'], title: 'grouped report sorted on its grouped column is unchanged by step 1: it runs, one row per group, total = rows on the page, no primaryTotal' }, async () => {
  const id = await saveReport('D104 grouped', {
    dataSource: 'employees',
    columns: [{ columnName: 'lastName', displayName: 'Last', isGrouped: true }, { columnName: 'id', displayName: 'Count', isAggregated: true, aggregationType: 'COUNT' }],
    filters: BY_MARK, sorting: [{ columnName: 'lastName', direction: 'ASC' }],
  });
  const p = await run(id, 1, 100);
  violation('GROUPED_RUNS', p.rows.length === 1 && Number(p.rows[0].id) === N_A && p.rows[0].lastName === MARK, `rows ${JSON.stringify(p.rows)}`);
  violation('GROUPED_TOTAL_UNCHANGED', p.total === p.rows.length && p.primaryTotal === undefined, `total ${p.total}, primaryTotal ${p.primaryTotal}`);
});
