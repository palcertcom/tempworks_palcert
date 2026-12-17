// Doc 104 steps 1 to 3 (RP-D1, RP-D2, RP-D3, RP-D4, approved 2026-12-17) — report-engine paging.
//
//   RP-D1  a plain report (no grouped, no aggregated column) is ordered by its
//          sort keys (or createdAt DESC) and then by the row key: the primary
//          id, then each joined table's id, in the direction of the first key.
//          Walking every page returns every row exactly once.
//   RP-D2  `total` counts the rows the data query returns (one row per
//          parent/child pair for a one-to-many source); the former distinct
//          parent count is the additive `primaryTotal`.
//   RP-D3  a grouped report is ordered by its sort keys (a grouped column by
//          its reference, an aggregated column by its aggregate expression)
//          and then by every grouped column; `total` is the number of groups.
//          An aggregate-only report has no ORDER BY and `total` 1. A grouped
//          or aggregate-only definition with a column or sort key that is
//          neither grouped nor aggregated, or with an aggregation outside the
//          allow-list, is refused with a 400 at save, preview, run and export;
//          a stored invalid report is not rewritten.
//   RP-D4  an export that leaves rows out says so: a line in the file
//          (Excel, PDF, Word: "Only the first N of M rows …") and the
//          response header X-Report-Truncated: N/M. The rows it holds are the
//          first rows of the report's total order, so the cut-off is
//          repeatable. A complete export carries neither.
//   RP-D4b an export holds at most the cap of its format: Excel and PDF
//          10,000 rows, Word 1,000. Run stays capped at 1,000 rows.
//
// The rows share one createdAt millisecond and one last name, so every sort
// key ties and only the row key orders them. The license categories make 7 groups whose
// counts tie (2, 2 and five times 1), so only the group key orders them.
// Tenant B and soft-deleted rows with the same marker must never appear.
// Synthetic data only.
import { after, before } from 'node:test';
import { secTest, violation, need, assertOk } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { employee, document, p2id, codeOf } from '../lib/phase2.mjs';
import { backendRequire } from '../lib/paths.mjs';
import { inflateSync } from 'node:zlib';

const A = () => tokenFor('U_A_SYSADMIN');
const MARK = 'Rpg104tie';
const TIE = new Date('2043-01-01T00:00:00.003Z');
const N_A = 9;                       // live tenant-A employees, all tied
const S = { emp: [], extra: [], docs: [], reports: [], capSeeded: false };
// License category of E1..E9: groups C1 (2 rows), C2..C6 (1 row each) and NULL (2 rows).
const C = (n) => `Rpg104-C${n}`;
const CAT = [C(1), C(1), C(2), C(3), C(4), C(5), C(6), null, null];

before(async () => {
  for (let i = 1; i <= N_A; i++) {
    S.emp.push(await employee(`RPG104-E${i}`, { tenant: 'A', agency: 'AG_A1', firstName: `F${i}`, lastName: MARK, extra: { createdAt: TIE, licenseCategory: CAT[i - 1] } }));
  }
  // Same marker, never reportable for tenant A: another tenant, and soft-deleted.
  S.extra.push(await employee('RPG104-EB', { tenant: 'B', agency: 'AG_B1', firstName: 'FB', lastName: MARK, extra: { createdAt: TIE, licenseCategory: C(1) } }));
  S.extra.push(await employee('RPG104-EDEL', { tenant: 'A', agency: 'AG_A1', firstName: 'FD', lastName: MARK, deleted: true, extra: { createdAt: TIE, licenseCategory: C(1) } }));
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
    if (S.capSeeded) await q('DELETE FROM employees WHERE "lastName" = $1', [CAP_MARK]);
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
// A report the engine cannot run used to fail in the database (HTTP 500,
// GENERIC.UNEXPECTED). That answer is the defect under test, not an
// infrastructure fault, so it is reported as an assertion failure (the same
// convention as tests 40 and 41).
const DB_ERROR = { app5xxCode: 'GENERIC.UNEXPECTED' };
const run = async (id, page, limit) => {
  const r = await api('POST', `/reports/${id}/run`, { token: await A(), body: { page, limit }, ...DB_ERROR });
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

// ── RP-D3: grouped and aggregate-only reports ────────────────────────────────

const GROUP_COLS = [{ columnName: 'licenseCategory', displayName: 'Category', isGrouped: true }, { columnName: 'id', displayName: 'Count', isAggregated: true, aggregationType: 'COUNT' }];
const groupKey = (r) => `${r.licenseCategory ?? '-'}:${Number(r.id)}`;
const NULLS = '-';

secTest('D104-RPD3-GROUPED-SORTED-AGG-01', { area: 'reports', sec: ['DOC104-RP-D3'], title: 'grouped report sorted on its aggregated column (a database error before step 2): it runs, total = number of groups, and every page size 1..6 returns each group exactly once in a fixed order (count DESC, then the group key DESC)' }, async () => {
  const id = await saveReport('D104 grouped by count', { dataSource: 'employees', columns: GROUP_COLS, filters: BY_MARK, sorting: [{ columnName: 'id', direction: 'DESC' }] });
  const want = [`${NULLS}:2`, `${C(1)}:2`, `${C(6)}:1`, `${C(5)}:1`, `${C(4)}:1`, `${C(3)}:1`, `${C(2)}:1`];
  for (let limit = 1; limit <= 6; limit++) {
    const { first, keys } = await walk(id, limit, groupKey);
    violation('GROUP_TOTAL', first.total === want.length, `limit ${limit}: total ${first.total}, expected ${want.length} groups`);
    violation('NO_PRIMARY_TOTAL', first.primaryTotal === undefined, `limit ${limit}: primaryTotal ${first.primaryTotal}`);
    violation('NO_REPEAT', dupes(keys).length === 0, `limit ${limit}: repeated ${dupes(keys).join(',')}`);
    violation('GROUP_ORDER', keys.join() === want.join(), `limit ${limit}: got ${keys.join(',')}, expected ${want.join(',')}`);
  }
});

secTest('D104-RPD3-GROUPED-DEFAULT-01', { area: 'reports', sec: ['DOC104-RP-D3'], title: 'grouped report without a sort (a database error before step 2): it runs ordered by the group key ASC (NULL group last), total = number of groups, pages neither repeat nor skip' }, async () => {
  const id = await saveReport('D104 grouped default', { dataSource: 'employees', columns: GROUP_COLS, filters: BY_MARK, sorting: [] });
  const want = [`${C(1)}:2`, `${C(2)}:1`, `${C(3)}:1`, `${C(4)}:1`, `${C(5)}:1`, `${C(6)}:1`, `${NULLS}:2`];
  for (let limit = 1; limit <= 6; limit++) {
    const { first, keys } = await walk(id, limit, groupKey);
    violation('GROUP_TOTAL', first.total === want.length, `limit ${limit}: total ${first.total}, expected ${want.length}`);
    violation('GROUP_ORDER', keys.join() === want.join(), `limit ${limit}: got ${keys.join(',')}, expected ${want.join(',')}`);
  }
});

secTest('D104-RPD3-AGGREGATE-ONLY-01', { area: 'reports', sec: ['DOC104-RP-D3'], title: 'aggregate-only report (a database error before step 2): one row with the own-tenant count, total 1, with or without a sort on the aggregated column' }, async () => {
  const cols = [{ columnName: 'id', displayName: 'Count', isAggregated: true, aggregationType: 'COUNT' }];
  for (const sorting of [[], [{ columnName: 'id', direction: 'DESC' }]]) {
    const id = await saveReport(`D104 aggregate only ${sorting.length}`, { dataSource: 'employees', columns: cols, filters: BY_MARK, sorting });
    const p = await run(id, 1, 100);
    violation('ONE_ROW', p.rows.length === 1 && Number(p.rows[0].id) === N_A, `sorts ${sorting.length}: rows ${JSON.stringify(p.rows)}`);
    violation('TOTAL_ONE', p.total === 1 && p.primaryTotal === undefined, `sorts ${sorting.length}: total ${p.total}, primaryTotal ${p.primaryTotal}`);
  }
});

const expect400 = (r, code, column, what) => {
  violation('STATUS_400', r.status === 400, `${what}: status ${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
  violation('CODE', codeOf(r) === code, `${what}: code ${codeOf(r)}, expected ${code}`);
  if (column !== undefined) violation('PARAM_COLUMN', r.body?.params?.column === column, `${what}: params ${JSON.stringify(r.body?.params)}`);
};

secTest('D104-RPD3-INVALID-DEFINITION-01', { area: 'reports', sec: ['DOC104-RP-D3'], title: 'a grouped or aggregate-only definition with a plain column, or sorted on a column that is neither grouped nor aggregated, is refused with a localized 400 at save and preview, and nothing is saved' }, async () => {
  const n0 = Number((await one('SELECT count(*) AS n FROM reports WHERE name LIKE $1', ['D104 invalid%']))?.n);
  const cases = [
    ['grouped + plain column', { columns: [GROUP_COLS[0], { columnName: 'firstName', displayName: 'First' }], sorting: [] }, 'REPORT.GROUPING_INVALID', 'First'],
    ['aggregate-only + plain column', { columns: [GROUP_COLS[1], { columnName: 'firstName', displayName: 'First' }], sorting: [] }, 'REPORT.GROUPING_INVALID', 'First'],
    ['grouped, sort on an unselected column', { columns: GROUP_COLS, sorting: [{ columnName: 'lastName', direction: 'ASC' }] }, 'REPORT.SORT_NOT_GROUPED', 'lastName'],
    ['aggregate-only, sort on createdAt (the former fallback)', { columns: [GROUP_COLS[1]], sorting: [{ columnName: 'createdAt', direction: 'DESC' }] }, 'REPORT.SORT_NOT_GROUPED', 'createdAt'],
  ];
  for (const [what, def, code, column] of cases) {
    const body = { dataSource: 'employees', filters: BY_MARK, ...def };
    expect400(await api('POST', '/reports', { token: await A(), body: { name: `D104 invalid ${what}`, ...body }, ...DB_ERROR }), code, column, `save ${what}`);
    expect400(await api('POST', '/reports/preview', { token: await A(), body, ...DB_ERROR }), code, column, `preview ${what}`);
  }
  const n1 = Number((await one('SELECT count(*) AS n FROM reports WHERE name LIKE $1', ['D104 invalid%']))?.n);
  violation('NOTHING_SAVED', n1 === n0, `reports named "D104 invalid…": ${n0} before, ${n1} after`);
});

secTest('D104-RPD3-STORED-INVALID-01', { area: 'reports', sec: ['DOC104-RP-D3'], title: 'a stored report that is invalid under RP-D3 (a plain column, or an aggregation outside the allow-list) is refused with a 400 at run and export instead of a server error, and its stored rows are not rewritten; a stored lower-case aggregation still runs' }, async () => {
  const id = await saveReport('D104 stored', { dataSource: 'employees', columns: GROUP_COLS, filters: BY_MARK, sorting: [] });
  const snapshot = async () => JSON.stringify(await q('SELECT "columnName", "isGrouped", "isAggregated", "aggregationType", position FROM report_columns WHERE "reportId" = $1 ORDER BY "columnName"', [id]).then((r) => r.rows ?? r));
  const exportOf = async () => api('POST', `/reports/${id}/export`, { token: await A(), body: { format: 'excel' }, ...DB_ERROR });

  // A stored definition the builder no longer accepts: the category column ungrouped (aggregate-only + plain column).
  await q('UPDATE report_columns SET "isGrouped" = false WHERE "reportId" = $1 AND "columnName" = $2', [id, 'licenseCategory']);
  let s0 = await snapshot();
  expect400(await api('POST', `/reports/${id}/run`, { token: await A(), body: { page: 1, limit: 10 }, ...DB_ERROR }), 'REPORT.GROUPING_INVALID', 'Category', 'run, plain column');
  expect400(await exportOf(), 'REPORT.GROUPING_INVALID', 'Category', 'export, plain column');
  violation('NOT_REWRITTEN', (await snapshot()) === s0, 'stored columns changed by a refused run');

  // Aggregations outside the allow-list are refused, never interpolated.
  await q('UPDATE report_columns SET "isGrouped" = true WHERE "reportId" = $1 AND "columnName" = $2', [id, 'licenseCategory']);
  for (const bad of ['MEDIAN', 'COUNT(*) FROM employees --']) {
    await q('UPDATE report_columns SET "aggregationType" = $2 WHERE "reportId" = $1 AND "columnName" = $3', [id, bad, 'id']);
    s0 = await snapshot();
    expect400(await api('POST', `/reports/${id}/run`, { token: await A(), body: { page: 1, limit: 10 }, ...DB_ERROR }), 'REPORT.AGGREGATION_INVALID', 'Count', `run, aggregation ${bad}`);
    violation('NOT_REWRITTEN', (await snapshot()) === s0, `stored columns changed by a refused run (${bad})`);
  }

  // A stored lower-case function, valid SQL before step 2, keeps working.
  await q('UPDATE report_columns SET "aggregationType" = $2 WHERE "reportId" = $1 AND "columnName" = $3', [id, 'count', 'id']);
  const p = await run(id, 1, 100);
  violation('LOWER_CASE_RUNS', p.total === 7 && p.rows.length === 7, `total ${p.total}, rows ${p.rows.length}`);
});

// ── RP-D4 (marker part): exports that leave rows out say so ──────────────────

const CAP_MARK = 'Rpg104cap';
const RUN_CAP = 1000;                                    // run and preview, unchanged
const EXPORT_CAP = { excel: 10000, pdf: 10000, word: 1000 }; // RP-D4b
const N_CAP = 10003;                                     // tenant-A rows of the capped report
const FORMATS = ['excel', 'pdf', 'word'];
const marker = (returned, total) => new RegExp(`Only the first ${returned} of ${total} rows are included`);
const ANY_MARKER = /rows are included\. Narrow the report/;

// 10,003 tied tenant-A employees, cloned from the fixture employee in one
// statement (the same column overrides as phase2 employee()).
async function seedCap() {
  if (S.capSeeded) return;
  const res = await q(`SELECT attname AS name, format_type(atttypid, atttypmod) AS type
    FROM pg_attribute WHERE attrelid = '"employees"'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`);
  const cols = res.rows ?? res;
  const over = {
    id: `md5('rpg104cap:' || g)::uuid`, email: `'rpg104cap.' || g || '@phase2.test'`, employeeNumber: `'P2-RPG104CAP-' || g`,
    firstName: `'FC'`, lastName: '$2', status: `'ACTIVE'`, tenantId: '$3', agencyId: '$4',
    deletedAt: 'NULL', createdAt: '$5', updatedAt: 'now()',
  };
  const list = cols.map((c) => `"${c.name}"`).join(', ');
  const select = cols.map((c) => (over[c.name] ? `(${over[c.name]})::${c.type}` : `e."${c.name}"`)).join(', ');
  S.capSeeded = true;
  await q(`INSERT INTO employees (${list}) SELECT ${select} FROM employees e CROSS JOIN generate_series(1, $6::int) g WHERE e.id = $1`,
    [ids.E_A1, CAP_MARK, ids.T_A, ids.AG_A1, TIE, N_CAP]);
  const n = Number((await one('SELECT count(*) AS n FROM employees WHERE "lastName" = $1 AND "deletedAt" IS NULL AND "tenantId" = $2', [CAP_MARK, ids.T_A]))?.n);
  need(n === N_CAP, `capped-report seed: ${n} rows, expected ${N_CAP}`);
}

const exportFile = async (id, format) => {
  const r = await api('POST', `/reports/${id}/export`, { token: await A(), body: { format }, ...DB_ERROR });
  assertOk(r, `export ${format}`);
  violation('EXPORT_BODY', r.buffer?.length > 0, `export ${format}: empty body`);
  return r;
};
// The text of an export file, for the marker check.
async function textOf(format, buf) {
  if (format === 'excel') {
    const wb = new (backendRequire('exceljs').Workbook)();
    await wb.xlsx.load(buf);
    const out = [];
    wb.worksheets[0].eachRow((row) => row.eachCell((cell) => out.push(String(cell.value ?? ''))));
    return out.join('\n');
  }
  if (format === 'word') {
    const zip = await backendRequire('jszip').loadAsync(buf);
    return (await zip.file('word/document.xml').async('string')).replace(/<[^>]+>/g, '');
  }
  // PDF: inflate each content stream and decode its text-showing operators.
  const s = buf.toString('latin1');
  let out = '';
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    let data;
    try { data = inflateSync(Buffer.from(s.slice(start, s.indexOf('endstream', start)), 'latin1')).toString('latin1'); } catch { continue; }
    for (const t of data.matchAll(/\[([^\]]*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj/g)) {
      const hex = t[1] ? [...t[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]) : [t[2]];
      out += `${hex.map((h) => Buffer.from(h, 'hex').toString('latin1')).join('')}\n`;
    }
  }
  return out;
}
// Data rows of a Word export (table rows minus the header row).
async function wordRows(buf) {
  const xml = await (await backendRequire('jszip').loadAsync(buf)).file('word/document.xml').async('string');
  return (xml.match(/<w:tr[ >]/g) ?? []).length - 1;
}
// The ID column of an Excel export, in file order (data starts on row 6, column 2).
async function excelIds(buf) {
  const wb = new (backendRequire('exceljs').Workbook)();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const ids = [];
  for (let r = 6; r <= ws.rowCount; r++) {
    const v = ws.getRow(r).getCell(2).value;
    if (typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v)) ids.push(v);
  }
  return ids;
}

secTest('D104-RPD4-EXPORT-TRUNCATED-01', { area: 'reports', sec: ['DOC104-RP-D4', 'DOC104-RP-D4B'], title: 'a report with more rows than the export cap of its format (10,003 rows; Excel and PDF 10,000, Word 1,000): each export says so (a marker line in the file and X-Report-Truncated: <cap>/10003) and holds exactly the first <cap> rows of the run order; run stays capped at 1,000' }, async () => {
  await seedCap();
  const id = await saveReport('D104 export cap', { dataSource: 'employees', columns: EMP_COLS, filters: [{ fieldName: 'lastName', operator: 'eq', value: CAP_MARK, valueType: 'string' }], sorting: [] });
  const big = await run(id, 1, 10000);
  violation('RUN_CAP_UNCHANGED', big.total === N_CAP && big.rows.length === RUN_CAP && big.limit === RUN_CAP, `run limit 10000: total ${big.total}, rows ${big.rows.length}, limit ${big.limit}`);
  const order = [];
  for (let page = 1; page <= EXPORT_CAP.excel / RUN_CAP; page++) order.push(...(await run(id, page, RUN_CAP)).rows.map((x) => x.id));
  for (const format of FORMATS) {
    const cap = EXPORT_CAP[format];
    const r = await exportFile(id, format);
    violation('HEADER', r.headers['x-report-truncated'] === `${cap}/${N_CAP}`, `${format}: X-Report-Truncated ${JSON.stringify(r.headers['x-report-truncated'])}, expected ${cap}/${N_CAP}`);
    const text = await textOf(format, r.buffer);
    violation('MARKER', marker(cap, N_CAP).test(text), `${format}: no "first ${cap} of ${N_CAP}" marker in the file`);
    if (format === 'excel') {
      const got = await excelIds(r.buffer);
      violation('FIRST_ROWS_OF_RUN_ORDER', got.join() === order.slice(0, cap).join(), `excel: ${got.length} ids, not the first ${cap} rows of the run in order`);
    }
    if (format === 'pdf') {
      const lines = new Set(text.split('\n'));
      violation('ROW_COUNT', lines.has(String(cap)) && !lines.has(String(cap + 1)), `pdf: row numbers do not end at ${cap}`);
    }
    if (format === 'word') {
      const n = await wordRows(r.buffer);
      violation('ROW_COUNT', n === cap, `word: ${n} data rows, expected ${cap}`);
    }
  }
});

secTest('D104-RPD4-EXPORT-COMPLETE-01', { area: 'reports', sec: ['DOC104-RP-D4'], title: 'an export that holds every row of the report (9 rows) carries no truncation marker and no X-Report-Truncated header, in every format' }, async () => {
  const id = await saveReport('D104 export complete', { dataSource: 'employees', columns: EMP_COLS, filters: BY_MARK, sorting: [] });
  for (const format of FORMATS) {
    const r = await exportFile(id, format);
    violation('NO_HEADER', r.headers['x-report-truncated'] === undefined, `${format}: X-Report-Truncated ${JSON.stringify(r.headers['x-report-truncated'])}`);
    const text = await textOf(format, r.buffer);
    violation('NO_MARKER', !ANY_MARKER.test(text), `${format}: truncation marker in a complete export`);
    if (format === 'excel') {
      const got = await excelIds(r.buffer);
      violation('EVERY_ROW', sameSet(got, S.emp), `excel: ${got.length} ids, expected the ${N_A} own-tenant rows`);
    }
  }
});
