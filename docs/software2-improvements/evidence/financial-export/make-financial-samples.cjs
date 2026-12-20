// Financial export formatting (Phase 1): sample exports from synthetic rows.
//
// Run from backend/ after `npm run build`:
//   node ../docs/software2-improvements/evidence/financial-export/make-financial-samples.cjs <out-dir>
//
// No database, no network: the rows below are synthetic and hold the amounts
// as the database driver returns them (Prisma Decimal objects; NULL as null).
// The report's real exporters (ReportsService toExcel / toPdf / toWord, the
// same ones both report engines use) write the files. The clock is fixed so
// the files are reproducible.
'use strict';
const fs = require('fs');
const path = require('path');

const out = path.resolve(process.argv[2] || 'financial-samples');
fs.mkdirSync(out, { recursive: true });

const { Prisma } = require(path.resolve('node_modules/@prisma/client'));
const { ReportsService } = require(path.resolve('dist/src/reports/reports.service.js'));
const D = (v) => (v === null ? null : new Prisma.Decimal(v));

// Synthetic finance rows. companyDisbursedAmount carries the approved list of
// values; the other two amount columns add a second amount, a NULL and a few
// negative and large values. payrollReference is a text identifier with
// leading zeros; it must stay text.
const VALUES = ['0', '0.00', '0.01', '0.10', '0.20', '0.30', '1.05', '10.50', '100.00', '1250.50', '12345678.91', '99999999.99', '-0.01', '-1250.50'];
const rows = VALUES.map((v, i) => ({
  payrollReference: `000${String(101 + i)}`,
  transactionDate: new Date(Date.UTC(2026, 11, 1 + i)),
  transactionType: i % 2 ? 'DEDUCTION' : 'ADVANCE',
  currency: 'EUR',
  companyDisbursedAmount: D(v),
  employeeOrAgencyPaidAmount: D(i % 3 === 0 ? '0.00' : (i % 3 === 1 ? '25.00' : '1500.00')),
  deductionAmount: i % 4 === 0 ? null : D(i % 4 === 1 ? '0.20' : (i % 4 === 2 ? '-12.30' : '99999999.99')),
}));
// The NULL row the brief asks for in companyDisbursedAmount's place: that
// column is NOT NULL in the schema, so NULL is shown in deductionAmount.
const columns = [
  ['payrollReference', 'Payroll Reference'],
  ['transactionDate', 'Transaction Date'],
  ['transactionType', 'Transaction Type'],
  ['currency', 'Currency'],
  ['companyDisbursedAmount', 'Company Disbursed'],
  ['employeeOrAgencyPaidAmount', 'Employee/Agency Paid'],
  ['deductionAmount', 'Deduction Amount'],
].map(([key, label]) => ({ key, label, type: 'string' }));
const report = {
  name: 'Financial Report Sample',
  description: 'Synthetic finance records (no real data)',
  dataSource: 'finance',
  columns: columns.map((c) => ({ columnName: c.key, displayName: c.label })),
};

const FIXED = Date.UTC(2026, 11, 18, 12, 0, 0);
const RealDate = global.Date;
class FixedDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(FIXED); }
  static now() { return FIXED; }
  // A date made before the clock was fixed is still a Date for the exporter.
  static [Symbol.hasInstance](x) { return x instanceof RealDate; }
}

(async () => {
  const svc = new ReportsService({}, { tenantSafeReportsEnabled: () => false, tenantContextRequiredForSafeReports: () => true });
  global.Date = FixedDate;
  try {
    for (const [fn, ext] of [['toExcel', 'xlsx'], ['toPdf', 'pdf'], ['toWord', 'docx']]) {
      const file = await svc[fn](report, columns, rows, 'en');
      const target = path.join(out, `Financial-Report-Sample.${ext}`);
      fs.writeFileSync(target, file.buffer);
      console.log(`${target} ${file.buffer.length} bytes`);
    }
  } finally {
    global.Date = RealDate;
  }
})().catch((e) => { console.error(e); process.exit(1); });
