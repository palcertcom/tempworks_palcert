// Doc 104 §5.5 / RP-D4: measure the cost of one report export at a given row
// count, using the export writers of the BUILT backend (backend/dist) on
// synthetic rows. No database, no network, no server.
//
//   node export-cost-probe.cjs <excel|pdf|word> <rows> <columns>
//
// Prints one JSON line: wall time, the longest event-loop stall, peak resident
// memory of this process (process.resourceUsage().maxRSS), the heap after the
// export and the file size. Run each measurement in its own process so the
// peak memory belongs to that one export.
'use strict';
const path = require('path');
const { monitorEventLoopDelay, performance } = require('perf_hooks');

const [format, rowsArg, colsArg] = process.argv.slice(2);
const nRows = Number(rowsArg);
const nCols = Number(colsArg);
if (!['excel', 'pdf', 'word'].includes(format) || !(nRows > 0) || !(nCols > 0)) {
  console.error('usage: node export-cost-probe.cjs <excel|pdf|word> <rows> <columns>');
  process.exit(2);
}

const dist = path.resolve(__dirname, '../../../../backend/dist/src/reports/reports.service.js');
const { ReportsService } = require(dist);
// The writers use no injected dependency: an instance without the constructor is enough.
const svc = Object.create(ReportsService.prototype);

// Synthetic, deterministic rows: a mix of text, numbers and dates, as a report
// over employees with joined columns would return.
const kinds = ['text', 'text', 'date', 'number', 'text'];
const columns = Array.from({ length: nCols }, (_, i) => ({ key: `c${i}`, label: `Column ${i + 1}`, type: kinds[i % kinds.length] }));
const rows = Array.from({ length: nRows }, (_, r) => {
  const o = {};
  columns.forEach((c, i) => {
    o[c.key] = c.type === 'date' ? new Date(Date.UTC(2020, r % 12, 1 + (r % 28)))
      : c.type === 'number' ? (r * 7 + i) % 100000
      : `Value ${r}-${i} Synthetic text cell`;
  });
  return o;
});
const report = { name: 'Export cost probe', description: 'Synthetic rows' };

const writer = { excel: 'toExcel', pdf: 'toPdf', word: 'toWord' }[format];
const h = monitorEventLoopDelay({ resolution: 5 });
if (global.gc) global.gc();
const rssBefore = process.memoryUsage().rss;
h.enable();
const t0 = performance.now();
Promise.resolve(svc[writer](report, columns, rows, 'en', undefined)).then((out) => {
  const ms = performance.now() - t0;
  // Let the monitor record the last stall.
  setTimeout(() => {
    h.disable();
    console.log(JSON.stringify({
      format, rows: nRows, columns: nCols,
      ms: Math.round(ms),
      maxEventLoopStallMs: Math.round(h.max / 1e6),
      rssBeforeMB: Math.round(rssBefore / 1048576),
      peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
      heapUsedAfterMB: Math.round(process.memoryUsage().heapUsed / 1048576),
      fileKB: Math.round(out.buffer.length / 1024),
      node: process.version,
    }));
  }, 20);
}, (e) => { console.error(e); process.exit(1); });
