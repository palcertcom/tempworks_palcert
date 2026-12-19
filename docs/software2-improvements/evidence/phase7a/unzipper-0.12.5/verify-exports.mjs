// Excel export compatibility check for the unzipper 0.12.5 override.
// Runs against the local security fixture (synthetic data, loopback only).
// For each of the six modules that import exceljs it downloads the real
// HTTP export and parses it twice: with Workbook.xlsx.load (JSZip path) and
// with the streaming WorkbookReader, the only exceljs code path that uses
// unzipper. Usage: node verify-exports.mjs <backend dir>
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { join } from 'node:path';

const BACKEND = process.argv[2];
const SEC = join(BACKEND, 'test', 'security', 'lib');
const { api, ids, tokenFor, payloadOf } = await import(join(SEC, 'http.mjs'));
const { startServer, stopAllServers } = await import(join(SEC, 'server.mjs'));
const require = createRequire(join(BACKEND, 'package.json'));
const ExcelJS = require('exceljs');
const exceljsVersion = require('exceljs/package.json').version;
const unzipperVersion = createRequire(require.resolve('exceljs')).call(null, 'unzipper/package.json').version;

const results = [];
let failed = 0;
const XLSX_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function parseBoth(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const loaded = [];
  wb.eachSheet((ws) => loaded.push({ name: ws.name, rows: ws.actualRowCount, header: (ws.getRow(1).values || []).slice(1).map(String).slice(0, 4) }));
  const streamed = [];
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buf), { worksheets: 'emit', sharedStrings: 'cache' });
  for await (const ws of reader) {
    let n = 0;
    for await (const row of ws) { if (row.hasValues) n++; }
    streamed.push({ name: ws.name, rows: n });
  }
  return { loaded, streamed };
}

async function check(module, label, doRequest) {
  const r = await doRequest();
  const ct = String(r.headers?.['content-type'] ?? '');
  const zip = r.buffer?.length > 4 && r.buffer[0] === 0x50 && r.buffer[1] === 0x4b;
  const out = { module, label, status: r.status, bytes: r.buffer?.length ?? 0, contentType: ct.split(';')[0], zip };
  try {
    if (r.status !== 200 && r.status !== 201) throw new Error(`HTTP ${r.status}`);
    if (!zip) throw new Error('response is not a ZIP/XLSX container');
    const p = await parseBoth(r.buffer);
    out.loaded = p.loaded; out.streamed = p.streamed;
    if (!p.loaded.length) throw new Error('no worksheet');
    if (p.loaded.length !== p.streamed.length) throw new Error('sheet count differs between load and streaming reader');
    for (let i = 0; i < p.loaded.length; i++) {
      if (p.loaded[i].rows !== p.streamed[i].rows) throw new Error(`row count differs on sheet ${p.loaded[i].name}: ${p.loaded[i].rows} vs ${p.streamed[i].rows}`);
    }
    if (p.loaded[0].rows < 2) throw new Error('first sheet has no data row below the header');
    out.result = 'PASS';
  } catch (e) { out.result = 'FAIL'; out.error = String(e.message || e); failed++; }
  results.push(out);
  console.log(`${out.result}  ${module.padEnd(11)} ${label.padEnd(44)} HTTP ${out.status} ${out.bytes} B ${out.contentType}` +
    (out.loaded ? `  sheets=${out.loaded.map((s) => `${s.name}:${s.rows}`).join(',')}` : '') + (out.error ? `  — ${out.error}` : ''));
}

// Round trip without HTTP: write with exceljs, read with the streaming reader.
async function roundTrip() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('RoundTrip');
  ws.addRow(['Name', 'Amount', 'Date']);
  for (let i = 1; i <= 500; i++) ws.addRow([`Row ${i} — مرحبا`, i * 1.5, new Date(Date.UTC(2026, 0, 1 + (i % 28)))]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const p = await parseBoth(buf);
  const ok = p.loaded[0].rows === 501 && p.streamed[0].rows === 501;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  round-trip  write → load + WorkbookReader (unzipper)        rows=${p.loaded[0].rows}/${p.streamed[0].rows}`);
  results.push({ module: 'exceljs', label: 'round trip', result: ok ? 'PASS' : 'FAIL', loaded: p.loaded, streamed: p.streamed });
}

console.log(`exceljs ${exceljsVersion}, unzipper resolved from exceljs: ${unzipperVersion}`);
if (exceljsVersion !== '4.4.0' || unzipperVersion !== '0.12.5') { console.log('FAIL  unexpected versions'); process.exit(1); }
await roundTrip();

await startServer({ logName: 'server-xlsx-check.log' });
try {
  const T = () => tokenFor('U_A_SYSADMIN');
  const HR = () => tokenFor('U_A_HR');
  await check('applicants', 'GET /applicants/export/xlsx', async () => api('GET', '/applicants/export/xlsx', { token: await T() }));
  await check('attendance', 'GET /attendance/export/excel (E_A1, 2026-11)', async () => api('GET', `/attendance/export/excel?month=11&year=2026&employeeId=${ids.E_A1}`, { token: await HR() }));
  await check('employees', 'GET /employees/export/xlsx', async () => api('GET', '/employees/export/xlsx', { token: await HR() }));
  await check('finance', 'GET /finance/export', async () => api('GET', '/finance/export', { token: await T() }));
  await check('reports', 'POST /reports/:id/export (excel)', async () => {
    const c = await api('POST', '/reports', { token: await HR(), body: { name: 'XLSX CHECK report', dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }], filters: [] } });
    const id = payloadOf(c)?.id;
    if (!id) return { status: c.status, buffer: Buffer.alloc(0), headers: c.headers };
    return api('POST', `/reports/${id}/export`, { token: await HR(), body: { format: 'excel' } });
  });
  await check('vehicles', 'GET /vehicles/export/excel', async () => api('GET', '/vehicles/export/excel', { token: await T() }));
  await check('vehicles', 'GET /vehicles/maintenance/records/export/excel', async () => api('GET', '/vehicles/maintenance/records/export/excel', { token: await T() }));
} finally {
  await stopAllServers();
}
console.log(`\n${results.filter((r) => r.result === 'PASS').length} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
