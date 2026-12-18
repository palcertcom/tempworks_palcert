// Doc 105 §12, Phase 1 ("I approve Phase 1 ONLY — Financial Amount Export
// Formatting Fix", 2026-12-18): report exports (Excel, PDF, Word) write money
// columns as exact amounts with their declared scale — native numbers with a
// two-decimal format in Excel, exact right-aligned text in PDF and Word — and
// NULL as an empty cell. Before §12 an amount went through JSON.stringify and
// came out as quoted text without trailing zeros ("\"0.1\"" for 0.10).
//
// Each check reads the produced file itself: ExcelJS for the workbook (cell
// types, values, number formats), the PDF content streams with text positions
// (cell, row and right edge of every amount), and the Word document table
// (cell texts and paragraph alignment). Amounts are compared as exact decimals
// (Prisma.Decimal), never through floating point.
//
// The engines run in-process, as in tests 75 to 77: the suite's server refuses
// the safe-runtime flag (lib/server.mjs). The HTTP test uses the server
// (legacy engine), the endpoint of the application. Synthetic data only.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { secTest, violation, need, assertOk } from '../lib/harness.mjs';
import { ids, api, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';
import { cloneRow, p2id } from '../lib/phase2.mjs';
import { DIST_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const MARK = 'Rps78fin';
const S = { fin: [], ja: [], mr: [], vehicle: [], reports: [] };
const M = {};
let pool, prisma, D, ExcelJS;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);

// Finance rows of tenant A: every amount the approval lists, as company
// disbursed amount (NOT NULL), with paid and deduction amounts around them
// (deduction is nullable: five NULLs). The payroll references keep leading zeros.
const FIN_ROWS = [
  ['0', '0.00', null], ['0.00', '25.00', '0.20'], ['0.01', '1500.00', '-12.30'], ['0.10', '0.30', null],
  ['0.20', '1.05', '99999999.99'], ['0.30', '10.50', '-0.01'], ['1.05', '100.00', null], ['10.50', '1250.50', '0.10'],
  ['100.00', '0.01', '-1250.50'], ['1250.50', '0.20', null], ['12345678.91', '12345678.91', '1500.00'],
  ['99999999.99', '99999999.99', '0.00'], ['-0.01', '-0.01', null], ['-1250.50', '-1250.50', '12345678.91'],
];
const REF = (i) => `00078${String(i + 1).padStart(2, '0')}`;

before(async () => {
  for (const [i, [a, b, c]] of FIN_ROWS.entries()) {
    S.fin.push(await cloneRow('financial_records', ids.FR_C_A, {
      id: p2id(`RPS78-FIN-${i}`), description: MARK, payrollReference: REF(i), currency: 'EUR',
      companyDisbursedAmount: a, employeeOrAgencyPaidAmount: b, deductionAmount: c, deletedAt: null, updatedAt: new Date(),
    }));
  }
  // A tenant-B row with the same marker: never in a tenant-A export.
  S.fin.push(await cloneRow('financial_records', ids.FR_C_B, {
    id: p2id('RPS78-FIN-B'), description: MARK, payrollReference: '0007899', currency: 'EUR',
    companyDisbursedAmount: '777.77', employeeOrAgencyPaidAmount: '0.00', deductionAmount: null, deletedAt: null, updatedAt: new Date(),
  }));
  // Job ads (Decimal(10,2) salaries) and maintenance records (Float costs) of tenant A.
  for (const [i, [min, max]] of [['0.10', '1500.00'], [null, '-0.01'], ['12345678.91', null]].entries()) {
    const id = p2id(`RPS78-JA-${i}`);
    await q(`INSERT INTO job_ads (id, title, slug, category, description, city, country, "salaryMin", "salaryMax", currency, status, "tenantId", "createdAt", "updatedAt")
      VALUES ($1, $2, $3, 'Fixture', 'Synthetic job ad', 'Testcity', 'Testland', $4, $5, 'EUR', 'DRAFT', $6, now() - ($7::int * interval '1 minute'), now())`,
      [id, `${MARK} job ${i}`, `rps78-job-${i}-${id.slice(0, 8)}`, min, max, ids.T_A, i]);
    S.ja.push(id);
  }
  S.vehicle.push(await cloneRow('vehicles', ids.VH_C_A, { id: p2id('RPS78-VH'), registrationNumber: 'RPS78-VH', vin: null, updatedAt: new Date() }));
  for (const [i, [cost, labor, parts]] of [[1250.5, 0.1, null], [0, -12.3, 10.125], [null, 99999999.99, 0.30000000000000004]].entries()) {
    const id = p2id(`RPS78-MR-${i}`);
    await q(`INSERT INTO maintenance_records (id, "vehicleId", status, cost, "laborCost", "partsCost", description, "tenantId", "createdAt", "updatedAt")
      VALUES ($1, $2, 'SCHEDULED', $3, $4, $5, $6, $7, now() - ($8::int * interval '1 minute'), now())`,
      [id, p2id('RPS78-VH'), cost, labor, parts, `${MARK} maintenance ${i}`, ids.T_A, i]);
    S.mr.push(id);
  }

  ({ ReportsService: M.ReportsService } = await dist('reports/reports.service.js'));
  ({ withRequestContext: M.withRequestContext } = await dist('saas/context/als.js'));
  ({ formatDisplayDate: M.formatDisplayDate } = await dist('common/i18n/date-format.js'));
  ({ TENANT_SAFE_SOURCES: M.SOURCES } = await dist('saas/reports/runtime/report-sources.js'));
  ({ MONETARY_REPORT_COLUMNS: M.MONEY } = await dist('reports/report-money-format.js'));
  ({ sanitizeExportRows: M.sanitizeExportRows } = await dist('common/storage/confidential-locators.js'));
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient, Prisma } = backendRequire('@prisma/client');
  D = Prisma.Decimal;
  ExcelJS = backendRequire('exceljs');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

after(async () => {
  try {
    for (const id of S.reports) await api('DELETE', `/reports/${id}`, { token: await tokenFor('U_A_SYSADMIN') });
    await q('DELETE FROM financial_records WHERE id = ANY($1::text[])', [S.fin]);
    await q('DELETE FROM job_ads WHERE id = ANY($1::text[])', [S.ja]);
    await q('DELETE FROM maintenance_records WHERE id = ANY($1::text[])', [S.mr]);
    await q('DELETE FROM vehicles WHERE id = ANY($1::text[])', [S.vehicle]);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

const FLAGS = (on) => ({ tenantSafeReportsEnabled: () => on, tenantContextRequiredForSafeReports: () => true });
const TENANT_A = () => ({ id: ids.T_A, slug: 'tenant-a', name: 'Tenant A', status: 'ACTIVE', region: 'eu' });
const CALLER = { id: ids.U_A_SYSADMIN, tenantId: ids.T_A, role: 'System Admin' };
const cols = (pairs) => pairs.map(([columnName, displayName, extra]) => ({ columnName, displayName, ...(extra ?? {}) }));
const FIN_COLS = [['payrollReference', 'Payroll Reference'], ['transactionDate', 'Transaction Date'], ['currency', 'Currency'],
  ['companyDisbursedAmount', 'Company Disbursed'], ['employeeOrAgencyPaidAmount', 'Employee/Agency Paid'], ['deductionAmount', 'Deduction Amount'], ['id', 'ID']];
const FINANCE = { name: `${MARK} finance`, description: 'Synthetic finance records', dataSource: 'finance', columns: cols(FIN_COLS),
  filters: [{ fieldName: 'description', operator: 'eq', value: MARK, valueType: 'string' }], sorting: [{ columnName: 'payrollReference', direction: 'ASC' }] };
const AMOUNT_COLS = [['Company Disbursed', 'a'], ['Employee/Agency Paid', 'b'], ['Deduction Amount', 'c']];

/** The real export path (executeReport with the format cap, then the exporter) at a fixed instant. */
const FIXED = Date.UTC(2026, 11, 18, 12, 0, 0);
async function exportOf(report, format, { safe = false, caller = CALLER, sourceGate = true } = {}) {
  const RealDate = globalThis.Date;
  class FixedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(FIXED); }
    static now() { return FIXED; }
    static [Symbol.hasInstance](x) { return x instanceof RealDate; }
  }
  const svc = new M.ReportsService(prisma, FLAGS(safe));
  svc.loadReportRaw = async () => report;
  svc.assertReportAccessOrThrow = async () => {};
  if (!sourceGate) svc.assertSourcePermitted = async () => {};
  const go = () => svc.export('rps78', format, 'en', caller);
  globalThis.Date = FixedDate;
  try {
    const file = safe ? await M.withRequestContext({ requestId: 'rps78', tenant: TENANT_A() }, go) : await go();
    return { file };
  } catch (e) {
    return { err: { status: e?.getStatus?.() ?? 500, code: e?.getResponse?.()?.code ?? null, message: String(e?.message ?? e).slice(0, 200) } };
  } finally { globalThis.Date = RealDate; }
}
const mustExport = async (report, format, opts) => {
  const r = await exportOf(report, format, opts);
  need(r.file, `${opts?.safe ? 'safe' : 'legacy'} ${format} export: ${JSON.stringify(r.err)}`);
  return r.file.buffer;
};

/** The stored fixture rows, in export order, with exact amount texts. */
const storedFinance = () => q(`SELECT "payrollReference" ref, id, "transactionDate" td, currency, "companyDisbursedAmount"::text a, "employeeOrAgencyPaidAmount"::text b, "deductionAmount"::text c
  FROM financial_records WHERE description = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL ORDER BY "payrollReference"`, [MARK, ids.T_A]);

// ── Readers ────────────────────────────────────────────────────────────────

async function readXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const header = ws.getRow(5).values.slice(2);
  return { ws, colOf: (label) => header.indexOf(label) + 2, header };
}

const HELVETICA = { '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556, '.': 278, '-': 333 };
/** Text items of every PDF content stream: position, font size, text, and the width of a numeric text. */
function pdfItems(buf) {
  const s = buf.toString('latin1');
  const pages = [];
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    let data;
    try { data = inflateSync(Buffer.from(s.slice(start, s.indexOf('endstream', start)), 'latin1')).toString('latin1'); } catch { continue; }
    const items = [];
    for (const bt of data.matchAll(/BT\s([\s\S]*?)\sET/g)) {
      const tm = bt[1].match(/([-\d.]+)\s+([-\d.]+)\s+Tm/);
      const tf = bt[1].match(/\/F\d+\s+([\d.]+)\s+Tf/);
      const tj = bt[1].match(/\[([^\]]*)\]\s*TJ/);
      if (!tm || !tf || !tj) continue;
      const parts = [...tj[1].matchAll(/<([0-9a-fA-F]*)>|(-?[\d.]+)/g)];
      const text = parts.filter((p) => p[1] !== undefined).map((p) => Buffer.from(p[1], 'hex').toString('latin1')).join('');
      const kern = parts.filter((p) => p[2] !== undefined).reduce((t, p) => t + Number(p[2]), 0);
      const size = Number(tf[1]);
      const numeric = /^[-0-9.]+$/.test(text);
      const width = numeric ? ([...text].reduce((t, c) => t + HELVETICA[c], 0) - kern) * size / 1000 : null;
      items.push({ x: Number(tm[1]), y: Number(tm[2]), size, text, width });
    }
    if (items.length) pages.push(items);
  }
  return pages;
}

/**
 * The table of a PDF export: the header label positions, then one row per
 * serial number with the text of each column (several pieces joined, in
 * reading order). A piece belongs to a column when it starts inside it; its
 * right edge must stay inside it too (`overflow` lists the ones that do not).
 */
function pdfTable(buf, labels) {
  const rows = [];
  const overflow = [];
  for (const items of pdfItems(buf)) {
    const hx = labels.map((l) => items.find((it) => it.text === l)?.x);
    const sn = items.find((it) => it.text === '#');
    if (!sn || hx.some((x) => x === undefined)) continue;
    const colW = hx[1] - hx[0];
    const cell = (i) => ({ left: hx[i] - 0.05, right: hx[i] + colW - 6 + 0.05 });
    const anchors = items.filter((it) => Math.abs(it.x - sn.x) < 0.01 && /^\d+$/.test(it.text) && it.y < sn.y - 1);
    for (const a of anchors) {
      const row = { sn: Number(a.text), cells: labels.map(() => ''), pieces: labels.map(() => []) };
      for (const it of items) {
        if (it === a || Math.abs(it.y - a.y) > 7.5) continue;
        const i = labels.findIndex((_, k) => it.x >= cell(k).left && it.x < cell(k).right);
        if (i < 0) continue;
        row.pieces[i].push(it);
        if (it.width !== null && it.x + it.width > cell(i).right) overflow.push(`${it.text} (${labels[i]}): right edge ${(it.x + it.width).toFixed(2)} > ${cell(i).right.toFixed(2)}`);
      }
      row.pieces.forEach((p, i) => { row.cells[i] = p.sort((u, v) => v.y - u.y || u.x - v.x).map((it) => it.text).join(''); });
      row.rightEdge = row.pieces.map((p, i) => (p.length === 1 && p[0].width !== null ? { edge: p[0].x + p[0].width, want: cell(i).right - 0.05, size: p[0].size } : null));
      rows.push(row);
    }
  }
  rows.sort((u, v) => u.sn - v.sn);
  return { rows, overflow };
}

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
async function wordTable(buf) {
  const zip = await backendRequire('jszip').loadAsync(buf);
  const xml = await zip.file('word/document.xml').async('string');
  return [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((tr) => [...tr[0].matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)].map((tc) => ({
    text: [...tc[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => XML_ENT[e])).join(''),
    right: /<w:jc w:val="right"\/>/.test(tc[0]),
    size: Number(tc[0].match(/<w:sz w:val="(\d+)"\/>/)?.[1] ?? NaN) / 2,
  })));
}

const exact = (a, b) => { try { return new D(String(a)).equals(new D(String(b))); } catch { return false; } };

// ── Excel ──────────────────────────────────────────────────────────────────

/** Every check of an Excel finance export against the stored rows; returns notes. */
async function checkFinanceXlsx(buf, db, engine) {
  const { ws, colOf } = await readXlsx(buf);
  const notes = [];
  const totals = { a: new D(0), b: new D(0), c: new D(0) };
  violation('ROW_COUNT', !ws.getRow(6 + db.length).getCell(1).value || typeof ws.getRow(6 + db.length).getCell(1).value !== 'number', `${engine}: more data rows than the ${db.length} tenant-A rows`);
  db.forEach((d, i) => {
    const row = ws.getRow(6 + i);
    const ref = row.getCell(colOf('Payroll Reference'));
    violation('TEXT_IDENTIFIER', ref.type === ExcelJS.ValueType.String && ref.value === d.ref, `${engine} row ${i + 1}: payroll reference ${JSON.stringify(ref.value)} (type ${ref.type}), stored ${d.ref}`);
    const id = row.getCell(colOf('ID'));
    violation('TEXT_IDENTIFIER', id.type === ExcelJS.ValueType.String && id.value === d.id, `${engine} row ${i + 1}: id ${JSON.stringify(id.value)}`);
    const date = row.getCell(colOf('Transaction Date'));
    violation('DATE_UNCHANGED', date.value === M.formatDisplayDate(d.td) && !date.numFmt, `${engine} row ${i + 1}: date ${JSON.stringify(date.value)}, want ${M.formatDisplayDate(d.td)}`);
    violation('TEXT_UNCHANGED', row.getCell(colOf('Currency')).value === d.currency, `${engine} row ${i + 1}: currency ${JSON.stringify(row.getCell(colOf('Currency')).value)}`);
    for (const [label, k] of AMOUNT_COLS) {
      const cell = row.getCell(colOf(label));
      if (d[k] === null) {
        violation('NULL_IS_BLANK', cell.type === ExcelJS.ValueType.Null && cell.value === null, `${engine} ${d.ref} ${label}: NULL exported as ${JSON.stringify(cell.value)} (type ${cell.type})`);
        continue;
      }
      violation('NUMERIC_CELL', cell.type === ExcelJS.ValueType.Number && typeof cell.value === 'number', `${engine} ${d.ref} ${label}: type ${cell.type}, value ${JSON.stringify(cell.value)} (stored ${d[k]})`);
      violation('TWO_DECIMAL_FORMAT', cell.numFmt === '0.00', `${engine} ${d.ref} ${label}: numFmt ${JSON.stringify(cell.numFmt)}`);
      violation('EXACT_VALUE', typeof cell.value === 'number' && exact(cell.value, d[k]) && new D(String(cell.value)).toFixed(2) === d[k], `${engine} ${d.ref} ${label}: cell ${cell.value}, stored ${d[k]}`);
      violation('SIGN_KEPT', typeof cell.value === 'number' && (cell.value < 0) === d[k].startsWith('-'), `${engine} ${d.ref} ${label}: cell ${cell.value}, stored ${d[k]}`);
      if (typeof cell.value === 'number') totals[k] = totals[k].plus(new D(String(cell.value)));
    }
  });
  const quoted = [];
  ws.eachRow((row) => row.eachCell((cell) => { if (typeof cell.value === 'string' && cell.value.includes('"')) quoted.push(cell.value); }));
  violation('NO_QUOTES', quoted.length === 0, `${engine}: quoted cells ${JSON.stringify(quoted.slice(0, 5))}`);
  const sums = (await q(`SELECT sum("companyDisbursedAmount")::text a, sum("employeeOrAgencyPaidAmount")::text b, coalesce(sum("deductionAmount"), 0)::text c
    FROM financial_records WHERE description = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL`, [MARK, ids.T_A]))[0];
  for (const [, k] of AMOUNT_COLS) violation('EXACT_TOTAL', totals[k].equals(new D(sums[k])), `${engine} ${k}: sum of the numeric cells ${totals[k].toFixed(2)}, stored sum ${sums[k]}`);
  notes.push(`${engine} totals: ${AMOUNT_COLS.map(([, k]) => `${k}=${totals[k].toFixed(2)}`).join(', ')} (stored ${sums.a}, ${sums.b}, ${sums.c})`);
  return notes;
}

secTest('FINEXP-EXCEL-NUMERIC-01', { area: 'reports', sec: ['DOC105-12', 'DOC105-PR-06'], title: 'Excel export of a finance report, both engines: every amount is a numeric cell equal to the stored decimal with the format 0.00 (0, 0.01, 0.10, 0.20, 0.30, 1.05, 10.50, 100.00, 1250.50, 12345678.91, 99999999.99, -0.01, -1250.50); NULL is an empty cell; negative signs kept; payroll references with leading zeros, ids, dates and currency unchanged; no quotes; the numeric cells sum to the stored totals; no tenant-B row' }, async (ctx) => {
  const db = await storedFinance();
  need(db.length === FIN_ROWS.length, `tenant-A fixture rows: ${db.length}`);
  for (const safe of [false, true]) {
    const buf = await mustExport(FINANCE, 'excel', { safe });
    const { ws } = await readXlsx(buf);
    const refs = [];
    ws.eachRow((row) => row.eachCell((c) => { if (c.value === '0007899') refs.push(c.address); }));
    violation('NO_CROSS_TENANT_ROW', refs.length === 0, `${safe ? 'safe' : 'legacy'}: tenant-B reference at ${refs.join(', ')}`);
    for (const n of await checkFinanceXlsx(buf, db, safe ? 'safe' : 'legacy')) ctx.note(n);
  }
  const { ws, colOf } = await readXlsx(await mustExport(FINANCE, 'excel'));
  ctx.note(`legacy cells (Company Disbursed): ${db.map((_, i) => `${ws.getRow(6 + i).getCell(colOf('Company Disbursed')).value}`).join(', ')}`);
});

// ── Aggregates and the precision fallback ─────────────────────────────────

const GROUPED = {
  name: `${MARK} grouped`, dataSource: 'finance',
  columns: cols([['currency', 'Currency', { isGrouped: true }], ['transactionType', 'Type', { isGrouped: true }], ['entityType', 'Entity', { isGrouped: true }],
    ['status', 'Status', { isGrouped: true }], ['paymentMethod', 'Method', { isGrouped: true }], ['stageAtCreation', 'Stage', { isGrouped: true }], ['description', 'Marker', { isGrouped: true }],
    ['companyDisbursedAmount', 'Sum Disbursed', { isAggregated: true, aggregationType: 'SUM' }],
    ['employeeOrAgencyPaidAmount', 'Avg Paid', { isAggregated: true, aggregationType: 'AVG' }],
    ['deductionAmount', 'Count Deductions', { isAggregated: true, aggregationType: 'COUNT' }]]),
  filters: FINANCE.filters, sorting: [],
};

secTest('FINEXP-PRECISION-FALLBACK-01', { area: 'reports', sec: ['DOC105-12'], title: 'grouped finance report (legacy engine): SUM of an amount is an exact numeric cell; an AVG with more significant digits than Excel keeps is the exact decimal as text (no quotes, nothing rounded) in Excel, PDF and Word; COUNT of an amount column is a counter, not money; a PDF amount wider than its column is shrunk, not cut off' }, async (ctx) => {
  const agg = (await q(`SELECT sum("companyDisbursedAmount")::text s, avg("employeeOrAgencyPaidAmount")::text a, count("deductionAmount")::int n
    FROM financial_records WHERE description = $1 AND "tenantId" = $2 AND "deletedAt" IS NULL`, [MARK, ids.T_A]))[0];
  const avg = new D(agg.a);
  const avgText = avg.toFixed(Math.max(2, avg.decimalPlaces()));
  const sig = avgText.replace('-', '').replace('.', '').replace(/^0+/, '').length;
  need(sig > 15, `the fixture AVG must exceed Excel's 15 digits: ${agg.a} (${sig} digits)`);
  ctx.note(`stored aggregates: SUM ${agg.s}, AVG ${agg.a} (${sig} significant digits), COUNT ${agg.n}`);

  const { ws, colOf } = await readXlsx(await mustExport(GROUPED, 'excel'));
  const row = ws.getRow(6);
  const sum = row.getCell(colOf('Sum Disbursed'));
  violation('SUM_NUMERIC_EXACT', sum.type === ExcelJS.ValueType.Number && exact(sum.value, agg.s) && sum.numFmt === '0.00', `SUM cell ${JSON.stringify(sum.value)} (${sum.numFmt}), stored ${agg.s}`);
  const a = row.getCell(colOf('Avg Paid'));
  violation('PRECISION_FALLBACK_TEXT', a.type === ExcelJS.ValueType.String && a.value === avgText, `AVG cell ${JSON.stringify(a.value)} (type ${a.type}), exact ${avgText}`);
  violation('NO_PRECISION_LOSS', typeof a.value === 'string' ? new D(a.value).equals(avg) : false, `AVG cell ${JSON.stringify(a.value)} is not the stored ${agg.a}`);
  const n = row.getCell(colOf('Count Deductions'));
  violation('COUNT_IS_COUNTER', n.value === agg.n && n.numFmt !== '0.00', `COUNT cell ${JSON.stringify(n.value)} (${n.numFmt}), want ${agg.n} without the money format`);
  ctx.note(`Excel: SUM ${sum.value} (${sum.numFmt}), AVG ${JSON.stringify(a.value)} (text), COUNT ${n.value} (${n.numFmt ?? 'General'})`);

  const labels = GROUPED.columns.map((c) => c.displayName);
  const pdf = pdfTable(await mustExport(GROUPED, 'pdf'), labels);
  need(pdf.rows.length === 1, `PDF rows: ${pdf.rows.length}`);
  const pr = pdf.rows[0];
  violation('PDF_EXACT', pr.cells[labels.indexOf('Avg Paid')] === avgText && pr.cells[labels.indexOf('Sum Disbursed')] === new D(agg.s).toFixed(2) && pr.cells[labels.indexOf('Count Deductions')] === String(agg.n),
    `PDF cells: ${JSON.stringify(pr.cells.slice(-3))}, want ${new D(agg.s).toFixed(2)}, ${avgText}, ${agg.n}`);
  violation('PDF_NOT_CLIPPED', pdf.overflow.length === 0, pdf.overflow.join('; '));
  const avgEdge = pr.rightEdge[labels.indexOf('Avg Paid')];
  ctx.note(`PDF: AVG drawn at ${avgEdge?.size}pt, right edge ${avgEdge?.edge.toFixed(2)} (cell ${avgEdge?.want.toFixed(2)})`);
  const word = await wordTable(await mustExport(GROUPED, 'word'));
  const wr = word[1];
  violation('WORD_EXACT', wr?.[labels.indexOf('Avg Paid') + 1]?.text === avgText && wr?.[labels.indexOf('Sum Disbursed') + 1]?.text === new D(agg.s).toFixed(2), `Word cells: ${JSON.stringify(wr?.slice(-3))}`);

  // An amount too wide even for the smallest font wraps inside its cell: its
  // pieces, read in order, are the exact text and none leaves the cell.
  const svc = new M.ReportsService(prisma, FLAGS(false));
  const many = Array.from({ length: 16 }, (_, i) => ({ key: i === 0 ? 'companyDisbursedAmount' : `c${i}`, label: `Col ${i}`, type: 'string' }));
  const huge = '-123456789012345678901234.123456';
  const out = await svc.toPdf({ name: 'wide', dataSource: 'finance', columns: [] }, many, [{ companyDisbursedAmount: new D(huge) }], 'en');
  const wide = pdfTable(out.buffer, many.map((c) => c.label));
  violation('PDF_WRAPS_EXACT', wide.rows[0]?.cells[0] === huge && wide.overflow.length === 0, `wide cell ${JSON.stringify(wide.rows[0]?.cells[0])}, overflow ${wide.overflow.join('; ')}`);
});

// ── PDF ────────────────────────────────────────────────────────────────────

secTest('FINEXP-PDF-CONTENT-01', { area: 'reports', sec: ['DOC105-12'], title: 'PDF export of a finance report, both engines: each row shows its payroll reference and the exact stored amounts with two decimals (trailing zeros and negative signs kept, NULL empty, no quotes), right-aligned to the cell edge and inside the cell' }, async (ctx) => {
  const db = await storedFinance();
  const labels = FIN_COLS.map(([, l]) => l);
  for (const safe of [false, true]) {
    const engine = safe ? 'safe' : 'legacy';
    const { rows, overflow } = pdfTable(await mustExport(FINANCE, 'pdf', { safe }), labels);
    violation('PDF_ROWS', rows.length === db.length, `${engine}: ${rows.length} PDF rows, ${db.length} stored`);
    db.forEach((d, i) => {
      const r = rows[i];
      if (!r) return;
      violation('PDF_TEXT_IDENTIFIER', r.cells[0] === d.ref, `${engine} row ${i + 1}: reference ${JSON.stringify(r.cells[0])}, stored ${d.ref}`);
      for (const [label, k] of AMOUNT_COLS) {
        const c = labels.indexOf(label);
        violation('PDF_EXACT_AMOUNT', r.cells[c] === (d[k] ?? ''), `${engine} ${d.ref} ${label}: PDF ${JSON.stringify(r.cells[c])}, stored ${d[k]}`);
        const e = r.rightEdge[c];
        if (d[k] !== null) violation('PDF_RIGHT_ALIGNED', !!e && Math.abs(e.edge - e.want) < 0.05, `${engine} ${d.ref} ${label}: right edge ${e?.edge.toFixed(2)}, cell edge ${e?.want.toFixed(2)}`);
      }
      violation('PDF_NO_QUOTES', r.cells.every((c) => !c.includes('"')), `${engine} row ${i + 1}: ${JSON.stringify(r.cells)}`);
    });
    violation('PDF_NOT_CLIPPED', overflow.length === 0, `${engine}: ${overflow.join('; ')}`);
    ctx.note(`${engine} PDF row 14: ${JSON.stringify(rows[13]?.cells.slice(0, 6))}`);
  }
});

// ── Word ───────────────────────────────────────────────────────────────────

secTest('FINEXP-WORD-CONTENT-01', { area: 'reports', sec: ['DOC105-12'], title: 'Word export of a finance report, both engines: the table keeps its header and one row per record; amount cells hold the exact stored amount with two decimals (trailing zeros and negative signs kept, NULL empty, no quotes) in a right-aligned paragraph whose font size keeps the amount on one line in its cell; references, dates and ids unchanged and not right-aligned' }, async (ctx) => {
  const db = await storedFinance();
  const labels = FIN_COLS.map(([, l]) => l);
  for (const safe of [false, true]) {
    const engine = safe ? 'safe' : 'legacy';
    const table = await wordTable(await mustExport(FINANCE, 'word', { safe }));
    violation('WORD_HEADER', JSON.stringify(table[0]?.map((c) => c.text)) === JSON.stringify(['#', ...labels]), `${engine} header ${JSON.stringify(table[0]?.map((c) => c.text))}`);
    violation('WORD_ROWS', table.length === db.length + 1, `${engine}: ${table.length - 1} rows, ${db.length} stored`);
    db.forEach((d, i) => {
      const r = table[i + 1];
      if (!r) return;
      const cell = (label) => r[labels.indexOf(label) + 1];
      violation('WORD_TEXT_IDENTIFIER', cell('Payroll Reference').text === d.ref && cell('ID').text === d.id && !cell('Payroll Reference').right, `${engine} row ${i + 1}: ${JSON.stringify(cell('Payroll Reference'))}`);
      violation('WORD_DATE_UNCHANGED', cell('Transaction Date').text === M.formatDisplayDate(d.td), `${engine} row ${i + 1}: ${cell('Transaction Date').text}`);
      for (const [label, k] of AMOUNT_COLS) {
        violation('WORD_EXACT_AMOUNT', cell(label).text === (d[k] ?? ''), `${engine} ${d.ref} ${label}: Word ${JSON.stringify(cell(label).text)}, stored ${d[k]}`);
        violation('WORD_RIGHT_ALIGNED', cell(label).right, `${engine} ${d.ref} ${label}: not right-aligned`);
        // One line: the amount, at its font size, fits its share of the A4
        // text width (widths estimated on the wide side: digit 0.6 em).
        const em = [...(d[k] ?? '')].reduce((t, ch) => t + (ch === '.' ? 0.3 : ch === '-' ? 0.4 : 0.6), 0);
        const room = (11906 - 2880) / (labels.length + 1) / 20 - 12;
        if (d[k] !== null) violation('WORD_ONE_LINE', em * cell(label).size <= room + 1e-9 && cell(label).size >= 6, `${engine} ${d.ref} ${label}: ${d[k]} at ${cell(label).size}pt needs ${(em * cell(label).size).toFixed(1)}pt, cell ${room.toFixed(1)}pt`);
      }
      violation('WORD_NO_QUOTES', r.every((c) => !c.text.includes('"')), `${engine} row ${i + 1}: ${JSON.stringify(r.map((c) => c.text))}`);
    });
    ctx.note(`${engine} Word row 14: ${JSON.stringify(table[14]?.map((c) => c.text).slice(1, 7))}; amount font sizes ${JSON.stringify([...new Set(table.slice(1).flatMap((r) => AMOUNT_COLS.map(([l]) => r[labels.indexOf(l) + 1]?.size)).filter((x) => x === x))])}pt`);
  }
});

// ── Engine parity, other money sources, non-money columns ─────────────────

const JOB_ADS = { name: `${MARK} jobs`, dataSource: 'job_ads', columns: cols([['title', 'Title'], ['salaryMin', 'Salary Min'], ['salaryMax', 'Salary Max']]),
  filters: [{ fieldName: 'title', operator: 'like', value: MARK, valueType: 'string' }], sorting: [{ columnName: 'title', direction: 'ASC' }] };
const MAINT = { name: `${MARK} maintenance`, dataSource: 'maintenance_records', columns: cols([['description', 'Description'], ['cost', 'Cost'], ['laborCost', 'Labour Cost'], ['partsCost', 'Parts Cost'], ['mileageAtService', 'Mileage']]),
  filters: [{ fieldName: 'description', operator: 'like', value: MARK, valueType: 'string' }], sorting: [{ columnName: 'description', direction: 'ASC' }] };

secTest('FINEXP-ENGINE-PARITY-01', { area: 'reports', sec: ['DOC105-12', 'DOC105-PR-06'], title: 'the legacy engine and the safe runtime produce byte-identical Excel, PDF and Word files for finance, job_ads and maintenance_records reports at the same instant: the money formatting is the same in both' }, async (ctx) => {
  const sizes = [];
  for (const report of [FINANCE, JOB_ADS, MAINT]) {
    for (const format of ['excel', 'pdf', 'word']) {
      const l = await mustExport(report, format, { safe: false });
      const s = await mustExport(report, format, { safe: true });
      violation('SAME_FILE', Buffer.compare(l, s) === 0, `${report.dataSource} ${format}: legacy ${l.length} B, safe ${s.length} B`);
      sizes.push(`${report.dataSource}/${format} ${s.length} B`);
    }
  }
  ctx.note(`identical: ${sizes.join(', ')}`);
});

secTest('FINEXP-OTHER-SOURCES-01', { area: 'reports', sec: ['DOC105-12'], title: 'job_ads salaries (Decimal(10,2)) and maintenance costs (Float) are money in every export: exact amounts, two decimals or every stored decimal (never rounded), NULL empty; the maintenance mileage (an integer counter) stays a plain number' }, async (ctx) => {
  const ja = await q(`SELECT title, "salaryMin"::text mn, "salaryMax"::text mx FROM job_ads WHERE id = ANY($1::text[]) ORDER BY title`, [S.ja]);
  const { ws: jws, colOf: jcol } = await readXlsx(await mustExport(JOB_ADS, 'excel'));
  ja.forEach((d, i) => {
    for (const [label, v] of [['Salary Min', d.mn], ['Salary Max', d.mx]]) {
      const c = jws.getRow(6 + i).getCell(jcol(label));
      if (v === null) violation('NULL_IS_BLANK', c.type === ExcelJS.ValueType.Null, `${d.title} ${label}: ${JSON.stringify(c.value)}`);
      else violation('JOB_AD_AMOUNT', c.type === ExcelJS.ValueType.Number && exact(c.value, v) && c.numFmt === '0.00', `${d.title} ${label}: ${JSON.stringify(c.value)} (${c.numFmt}), stored ${v}`);
    }
  });
  const jw = await wordTable(await mustExport(JOB_ADS, 'word'));
  violation('JOB_AD_WORD', ja.every((d, i) => jw[i + 1]?.[2]?.text === (d.mn ?? '') && jw[i + 1]?.[3]?.text === (d.mx ?? '')), `Word: ${JSON.stringify(jw.slice(1).map((r) => r.map((c) => c.text)))}`);

  // Float costs: the stored double's shortest decimal, shown with two decimals
  // at least (10.125 keeps three; 0.30000000000000004 is kept exactly, as text).
  const want = [
    { cost: ['1250.50', 'number', '0.00'], laborCost: ['0.10', 'number', '0.00'], partsCost: [null] },
    { cost: ['0.00', 'number', '0.00'], laborCost: ['-12.30', 'number', '0.00'], partsCost: ['10.125', 'number', '0.000'] },
    { cost: [null], laborCost: ['99999999.99', 'number', '0.00'], partsCost: ['0.30000000000000004', 'text'] },
  ];
  const { ws, colOf } = await readXlsx(await mustExport(MAINT, 'excel'));
  const labelOf = { cost: 'Cost', laborCost: 'Labour Cost', partsCost: 'Parts Cost' };
  want.forEach((w, i) => {
    for (const [k, [text, kind, fmt]] of Object.entries(w)) {
      const c = ws.getRow(6 + i).getCell(colOf(labelOf[k]));
      if (text === null) { violation('NULL_IS_BLANK', c.type === ExcelJS.ValueType.Null, `maintenance ${i} ${k}: ${JSON.stringify(c.value)}`); continue; }
      if (kind === 'number') violation('FLOAT_AMOUNT', c.type === ExcelJS.ValueType.Number && exact(c.value, text) && c.numFmt === fmt, `maintenance ${i} ${k}: ${JSON.stringify(c.value)} (${c.numFmt}), want ${text} (${fmt})`);
      else violation('FLOAT_FALLBACK_TEXT', c.value === text, `maintenance ${i} ${k}: ${JSON.stringify(c.value)}, want ${text}`);
    }
    const mileage = ws.getRow(6 + i).getCell(colOf('Mileage'));
    violation('COUNTER_UNCHANGED', mileage.numFmt !== '0.00', `maintenance ${i} mileage numFmt ${mileage.numFmt}`);
  });
  const mw = await wordTable(await mustExport(MAINT, 'word'));
  violation('FLOAT_WORD', want.every((w, i) => ['cost', 'laborCost', 'partsCost'].every((k, j) => mw[i + 1]?.[j + 2]?.text === (w[k][0] ?? ''))), `Word: ${JSON.stringify(mw.slice(1).map((r) => r.map((c) => c.text)))}`);
  ctx.note(`maintenance Excel: ${want.map((_, i) => ['Cost', 'Labour Cost', 'Parts Cost'].map((l) => JSON.stringify(ws.getRow(6 + i).getCell(colOf(l)).value)).join('/')).join(', ')}`);
});

secTest('FINEXP-NON-MONEY-UNCHANGED-01', { area: 'reports', sec: ['DOC105-12'], title: 'every READY report source with all its columns (legacy engine): only the registry money columns change; every other Excel cell is exactly the former formatting (identifiers, UUIDs, phone numbers, dates, booleans, text, counters, JSON) — a text value stays text, no cell gets the money format' }, async (ctx) => {
  const svc = new M.ReportsService(prisma, FLAGS(false));
  const ready = Object.entries(M.SOURCES).filter(([, m]) => m.status === 'READY' && m.def);
  need(ready.length >= 20, `READY sources: ${ready.length}`);
  let cells = 0, money = 0;
  for (const [key, m] of ready) {
    const fields = Object.keys(m.def.fields);
    const report = { name: `${MARK} ${key}`, dataSource: key, columns: fields.map((columnName) => ({ columnName, displayName: columnName })), filters: [], sorting: [] };
    const run = await svc.executeReport(report, { page: 1, limit: 50 }, CALLER);
    const { ws, colOf } = await readXlsx(await mustExport(report, 'excel', { sourceGate: false }));
    M.sanitizeExportRows(run.rows).forEach((row, i) => {
      for (const f of fields) {
        const cell = ws.getRow(6 + i).getCell(colOf(f));
        if (M.MONEY[key]?.[f]) { money += 1; continue; }
        cells += 1;
        const before = svc.formatValue(row[f]);
        const same = (cell.value ?? '') === before || (before === '' && cell.value === null);
        violation('NON_MONEY_UNCHANGED', same && cell.numFmt !== '0.00', `${key}.${f} row ${i + 1}: ${JSON.stringify(cell.value)} (${cell.numFmt ?? ''}), former ${JSON.stringify(before)}`);
        if (typeof row[f] === 'string') violation('TEXT_STAYS_TEXT', typeof cell.value === 'string', `${key}.${f} row ${i + 1}: ${JSON.stringify(row[f])} became ${JSON.stringify(cell.value)}`);
      }
    });
  }
  ctx.note(`${ready.length} sources: ${cells} non-money cells unchanged, ${money} money cells`);
});

// ── Stored values, the HTTP endpoint and access ───────────────────────────

// The fixture rows of this file (both tenants), plus the seeded finance records.
const financeSnapshot = async () => JSON.stringify(await q(`SELECT id, "companyDisbursedAmount"::text a, "employeeOrAgencyPaidAmount"::text b, "deductionAmount"::text c, "updatedAt"
  FROM financial_records WHERE description = $1 OR id = ANY($2::text[]) ORDER BY id`, [MARK, [ids.FR_C_A, ids.FR_C_B]]));

// The amounts as the fixture inserted them (FIN_ROWS and the tenant-B row): an
// export earlier in this file that wrote a value would leave the before/after
// snapshots of a later test equal, so every check also compares the database
// with the inserted values, exactly (Decimal equality, never floats).
const insertedValueDiffs = async () => {
  const rows = await q(`SELECT id, "companyDisbursedAmount"::text a, "employeeOrAgencyPaidAmount"::text b, "deductionAmount"::text c
    FROM financial_records WHERE id = ANY($1::text[])`, [S.fin]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const expected = [...FIN_ROWS.map((v, i) => [p2id(`RPS78-FIN-${i}`), v]), [p2id('RPS78-FIN-B'), ['777.77', '0.00', null]]];
  const diffs = [];
  for (const [id, vals] of expected) {
    const row = byId.get(id);
    if (!row) { diffs.push(`${id}: missing`); continue; }
    ['a', 'b', 'c'].forEach((k, j) => {
      const want = vals[j];
      const got = row[k];
      const same = want === null ? got === null : got !== null && new D(want).equals(new D(got));
      if (!same) diffs.push(`${id}.${k}: stored ${got}, inserted ${want}`);
    });
  }
  return diffs;
};

secTest('FINEXP-STORED-VALUES-01', { area: 'reports', sec: ['DOC105-12', 'DB-02'], title: 'exporting (Excel, PDF and Word, both engines, plain and grouped) changes no stored financial value: every financial record keeps its amounts and updatedAt' }, async (ctx) => {
  const before = await financeSnapshot();
  let n = 0;
  for (const safe of [false, true]) for (const format of ['excel', 'pdf', 'word']) { await mustExport(FINANCE, format, { safe }); n += 1; }
  for (const format of ['excel', 'pdf', 'word']) { await mustExport(GROUPED, format); n += 1; }
  const afterSnap = await financeSnapshot();
  violation('STORED_VALUES_UNCHANGED', afterSnap === before, 'a financial record changed during the exports');
  const diffs = await insertedValueDiffs();
  violation('STORED_VALUES_AS_INSERTED', diffs.length === 0, `stored amounts differ from the inserted fixture: ${diffs.slice(0, 5).join('; ')}`);
  ctx.note(`${n} exports; ${JSON.parse(before).length} financial records unchanged`);
});

const reportSnapshot = async (id) => JSON.stringify(await Promise.all([
  q('SELECT name, description, "dataSource", visibility, "tenantId", "createdById", "updatedAt", "deletedAt" FROM reports WHERE id = $1', [id]),
  q('SELECT "columnName", "displayName", "dataType", "isGrouped", "isAggregated", "aggregationType", position FROM report_columns WHERE "reportId" = $1 ORDER BY position, "columnName"', [id]),
  q('SELECT * FROM report_filters WHERE "reportId" = $1 ORDER BY id', [id]),
  q('SELECT * FROM report_sorting WHERE "reportId" = $1 ORDER BY id', [id]),
]));

secTest('FINEXP-HTTP-EXPORT-01', { area: 'reports', sec: ['DOC105-12', 'SEC-08'], title: 'POST /reports/:id/export of a stored finance report (the application endpoint): the Excel file has exact numeric amounts, NULL blank and text references; PDF and Word export too; the stored report and the financial records are unchanged; a user without access to the report gets no file' }, async (ctx) => {
  const A = await tokenFor('U_A_SYSADMIN');
  const created = await api('POST', '/reports', { token: A, body: { name: FINANCE.name, description: FINANCE.description, dataSource: 'finance', columns: FINANCE.columns, filters: FINANCE.filters, sorting: FINANCE.sorting } });
  assertOk(created, 'save finance report');
  const id = payloadOf(created)?.id;
  need(id, 'report id');
  S.reports.push(id);
  const rep0 = await reportSnapshot(id);
  const fin0 = await financeSnapshot();
  const db = await storedFinance();
  const sizes = [];
  for (const format of ['excel', 'pdf', 'word']) {
    const r = await api('POST', `/reports/${id}/export`, { token: A, body: { format } });
    assertOk(r, `export ${format}`);
    sizes.push(`${format} ${r.buffer.length} B`);
    if (format === 'excel') for (const n of await checkFinanceXlsx(r.buffer, db, 'http')) ctx.note(n);
  }
  violation('STORED_REPORT_UNCHANGED', (await reportSnapshot(id)) === rep0, 'the stored report definition changed during export');
  violation('STORED_VALUES_UNCHANGED', (await financeSnapshot()) === fin0, 'a financial record changed during export');
  const diffs = await insertedValueDiffs();
  violation('STORED_VALUES_AS_INSERTED', diffs.length === 0, `stored amounts differ from the inserted fixture: ${diffs.slice(0, 5).join('; ')}`);
  for (const user of ['U_A_RECRUITER', 'U_B_HR']) {
    const r = await api('POST', `/reports/${id}/export`, { token: await tokenFor(user), body: { format: 'excel' } });
    violation('NO_FILE_WITHOUT_ACCESS', r.status === 403 || r.status === 404, `${user}: HTTP ${r.status}`);
  }
  ctx.note(`exports: ${sizes.join(', ')}`);
});

secTest('FINEXP-SOURCE-VISIBILITY-01', { area: 'reports', sec: ['DOC105-12', 'SEC-08'], title: 'the export keeps the finance source gate in both engines: a tenant-A user without finance:read gets REPORT.SOURCE_FORBIDDEN and no file in every format; a user with it gets the file' }, async (ctx) => {
  const svc = new M.ReportsService(prisma, FLAGS(false));
  const recruiter = { id: ids.U_A_RECRUITER, tenantId: ids.T_A, role: 'Recruiter' };
  const finance = { id: ids.U_A_FINANCE, tenantId: ids.T_A, role: 'Finance' };
  need(!(await svc.resolveCallerPermissions(recruiter)).has('finance:read'), 'the recruiter fixture must lack finance:read');
  need((await svc.resolveCallerPermissions(finance)).has('finance:read'), 'the finance fixture must hold finance:read');
  for (const safe of [false, true]) {
    for (const format of ['excel', 'pdf', 'word']) {
      const refused = await exportOf(FINANCE, format, { safe, caller: recruiter });
      violation('SOURCE_GATE', !refused.file && refused.err?.status === 403 && refused.err?.code === 'REPORT.SOURCE_FORBIDDEN', `${safe ? 'safe' : 'legacy'} ${format} without finance:read: ${refused.file ? `file of ${refused.file.buffer.length} B` : JSON.stringify(refused.err)}`);
      const allowed = await exportOf(FINANCE, format, { safe, caller: finance });
      violation('ALLOWED_WITH_PERMISSION', !!allowed.file, `${safe ? 'safe' : 'legacy'} ${format} with finance:read: ${JSON.stringify(allowed.err)}`);
    }
  }
  ctx.note('recruiter refused (403 REPORT.SOURCE_FORBIDDEN), finance user served, in 3 formats x 2 engines');
});
