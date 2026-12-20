// Run from the repository root:
//   backend/node_modules/.bin/ts-node-transpile-only -O '{"module":"commonjs","ignoreDeprecations":"6.0","rootDir":"."}' docs/software2-improvements/evidence/report-paging/compose-order-probe.cts
// Prints, for every READY tenant-safe source, the ORDER BY the safe runtime emits
// when called the way ReportsService.executeReportTenantSafe calls it (no `sort`).
import { TENANT_SAFE_SOURCES } from '../../../../backend/src/saas/reports/runtime/report-sources';
import { composeReportSql } from '../../../../backend/src/saas/reports/runtime/compose-sql';
const ctx = { tenantId: '00000000-0000-4000-8000-000000000001', agencyIds: undefined, platformAdmin: false } as any;
let ready = 0, none = 0;
for (const [k, m] of Object.entries(TENANT_SAFE_SOURCES) as any) {
  if (m.status !== 'READY') { console.log(`${k.padEnd(26)} DISABLED`); continue; }
  ready++;
  const c = composeReportSql({ def: m.def, filters: [], columns: [], page: 2, limit: 100 }, ctx);
  const ob = / ORDER BY (.*?) LIMIT/.exec(c.sql);
  if (!ob) none++;
  const joins = (m.def.tenantAwareJoins ?? []).length;
  console.log(`${k.padEnd(26)} joins=${joins} ORDER BY: ${ob ? ob[1] : '(none)'} | count: ${c.countSql.slice(0, 22)}`);
}
console.log(`READY sources: ${ready}; without ORDER BY: ${none}`);
