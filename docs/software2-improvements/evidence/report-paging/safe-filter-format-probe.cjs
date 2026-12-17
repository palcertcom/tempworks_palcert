// Doc 104 §16 finding RP-8: does the tenant-safe adapter read a stored report
// filter (report_filters: fieldName / operator / value)? No database: the
// Prisma client is a stub that records statements and returns nothing.
// Run from backend/ after `npm run build`:  node ../docs/software2-improvements/evidence/report-paging/safe-filter-format-probe.cjs
const path = require('path');
const dist = path.resolve('dist/src');
const { ReportsService } = require(path.join(dist, 'reports/reports.service.js'));
const { withRequestContext } = require(path.join(dist, 'saas/context/als.js'));
const T = '00000000-0000-4000-a000-00000000000a';
const flags = { tenantSafeReportsEnabled: () => true, tenantContextRequiredForSafeReports: () => true };
const cases = [
  ['stored format (fieldName/operator eq)', [{ fieldName: 'lastName', operator: 'eq', value: 'X', valueType: 'string' }]],
  ['stored format (fieldName/operator like)', [{ fieldName: 'lastName', operator: 'like', value: 'X', valueType: 'string' }]],
  ['composer format (field/op =)', [{ field: 'lastName', op: '=', value: 'X' }]],
  ['no filter', []],
];
(async () => {
  for (const [what, filters] of cases) {
    const sql = [];
    const prisma = { $queryRawUnsafe: async (s) => { sql.push(s); return s.startsWith('SELECT count') ? [{ n: 0, primaryTotal: 0 }] : []; }, $queryRaw: async () => { sql.push('tagged'); return []; } };
    const svc = new ReportsService(prisma, flags);
    const report = { dataSource: 'employees', columns: [{ columnName: 'id' }], filters, sorting: [] };
    try {
      await withRequestContext({ requestId: 'probe', tenant: { id: T } }, () => svc.executeReport(report, { page: 1, limit: 5 }, { id: 'u', tenantId: T }));
      const term = (sql[0] || '').match(/"e"\."lastName" (\S+) \$\d+/);
      console.log(`${what}: ran; ${sql.length} statement(s); lastName filter in WHERE: ${term ? term[0] : 'none'}`);
    } catch (e) {
      console.log(`${what}: ${e.constructor.name}${e.getStatus ? ` HTTP ${e.getStatus()}` : ' (no HTTP status: surfaces as 500)'}: ${e.message}`);
    }
  }
})();
