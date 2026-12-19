// Direct, OFF-context tests of the inactive composer on the suite's own fixture.
// No new feature flag, routing override, seeded role or new connection.
import { after } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { DIST_DIR } from '../lib/paths.mjs';

const runtime = name => import(pathToFileURL(join(DIST_DIR, 'src/saas/reports/runtime', name + '.js')).href);
const { TENANT_SAFE_SOURCES: sources } = await runtime('report-sources');
const { composeReportSql } = await runtime('compose-sql');
const agg = (columnName, aggregationType = 'COUNT') => ({ columnName, isAggregated: true, aggregationType });
const group = columnName => ({ columnName, isGrouped: true });
const compose = (key, columns, opts = {}) => composeReportSql(
  { def: sources[key].def, columns, ...opts }, { tenantId: ids.T_A, platformAdmin: false });
const rows = c => q(c.sql, c.params);
const count = c => one(c.countSql, c.params);
after(closeDb);

secTest('P2C-01-SOURCES', { area: 'reports', sec: ['PHASE2C'], title: 'each READY source executes all three shapes on the same input, including joined rows and nulls' }, async ctx => {
  const ready = [];
  for (const [key, source] of Object.entries(sources)) {
    if (source.status !== 'READY') {
      violation('ONLY_CATALOG_DISABLED', key === 'document_types' && source.status === 'DISABLED', key);
      continue;
    }
    const field = Object.keys(source.def.fields)[0];
    const plain = compose(key, [field], { limit: 10000 });
    const grouped = compose(key, [group(field)], { limit: 10000 });
    const summary = compose(key, [agg(field)]);
    const raw = await rows(plain);
    const got = await rows(grouped);
    const output = await rows(summary);
    const values = a => [...new Set(a.map(r => JSON.stringify(r[field])))].sort();
    const expected = values(raw);
    violation('SAME_INPUT', plain.fromWhere === grouped.fromWhere && grouped.fromWhere === summary.fromWhere, key);
    violation('PLAIN', (await count(plain)).n === raw.length, key);
    violation('GROUPED', got.length === expected.length && (await count(grouped)).n === expected.length
      && JSON.stringify(values(got)) === JSON.stringify(expected), key);
    violation('SUMMARY', (await count(summary)).n === 1 && output.length === 1
      && Number(output[0][field]) === raw.filter(r => r[field] != null).length, key);
    ready.push(key);
  }
  violation('INVENTORY', ready.length === 24 && sources.document_types.status === 'DISABLED', 'review the source matrix');
  ctx.note(ready.join(','));
});

secTest('P2C-02-PAGES', { area: 'reports', sec: ['PHASE2C'], title: 'multiple group keys break equal counts, explicit offset wins, count includes the last partial page' }, async () => {
  const columns = [group('lastName'), group('firstName'), agg('id')];
  const options = { sorts: [{ field: 'id', direction: 'DESC' }] };
  const full = compose('employees', columns, options);
  violation('GROUP_CLAUSE', full.sql.includes(' GROUP BY "e"."lastName", "e"."firstName" ORDER BY ')
    && full.countSql.includes(' GROUP BY "e"."lastName", "e"."firstName"'), 'data and count need both grouping keys');
  const expected = await q('SELECT "lastName","firstName",count(id) AS id FROM employees WHERE "tenantId"=$1 AND "deletedAt" IS NULL GROUP BY "lastName","firstName" ORDER BY count(id) DESC, "lastName" DESC, "firstName" DESC', [ids.T_A]);
  violation('ORDER', full.sql.includes('ORDER BY COUNT(e."id") DESC, e."lastName" DESC, e."firstName" DESC') && expected.length > 2, 'group key or count sort missing');
  const limit = expected.length - 1;
  for (const offset of [0, limit, expected.length, expected.length + 50]) {
    const c = compose('employees', columns, { ...options, limit, page: 999, offset });
    const totals = await count(c);
    violation('GROUP_COUNT', totals.n === expected.length && !('primaryTotal' in totals), 'wrong full count');
    violation('SLICE', JSON.stringify(await rows(c)) === JSON.stringify(expected.slice(offset, offset + limit)), 'overlap, skip or offset ignored');
  }
});

secTest('P2C-03-EMPTY', { area: 'reports', sec: ['PHASE2C'], title: 'empty input gives zero groups and a single summary with COUNT zero, SUM AVG MIN MAX null' }, async () => {
  const filters = [{ field: 'lastName', op: '=', value: 'PHASE2Cabsent' }];
  const g = compose('employees', [group('lastName')], { filters });
  violation('EMPTY_GROUP', (await rows(g)).length === 0 && (await count(g)).n === 0, 'empty group');
  for (const fn of ['SUM', 'AVG', 'MIN', 'MAX']) {
    const cols = [agg('id'), agg('yearsExperience', fn)];
    const c = compose('employees', cols, { filters });
    const result = await rows(c);
    const later = compose('employees', cols, { filters, page: 2 });
    violation('EMPTY_SUMMARY', !c.sql.includes('ORDER BY') && (await count(c)).n === 1
      && result.length === 1 && String(result[0].id) === '0' && result[0].yearsExperience === null
      && (await rows(later)).length === 0 && (await count(later)).n === 1, fn);
  }
});

secTest('P2C-04-REFUSALS', { area: 'reports', sec: ['PHASE2C'], title: 'reject ambiguous and unsupported shapes and currency mixing before SQL' }, async () => {
  for (const [src, cols, opts, code] of [
    ['employees', [group('toString')], {}, 'COLUMN_UNKNOWN'],
    ['employees', [group('status'), 'lastName'], {}, 'GROUPING_INVALID'],
    ['employees', [group('status')], { sort: { field: 'firstName', direction: 'DESC' } }, 'SORT_NOT_GROUPED'],
    ['employees', [agg('lastName', 'AVG')], {}, 'AGGREGATION_INVALID'],
    ['employees', [agg('id', 'NOT_A_FUNCTION')], {}, 'AGGREGATION_INVALID'],
    ['employees', [group('id'), agg('id')], {}, 'AGGREGATION_INVALID'],
    ['employees', [{ ...agg('id'), isGrouped: true }], {}, 'AGGREGATION_INVALID'],
    ['finance', [agg('deductionAmount','SUM')], { filters: [{ field: 'currency', op: 'IN', values: ['EUR','GBP'] }] }, 'TENANT_SAFE_GROUPING_UNSUPPORTED'],
    ['job_ads', [agg('salaryMin','AVG')], {}, 'TENANT_SAFE_GROUPING_UNSUPPORTED'],
    ['maintenance_records', [agg('cost','MAX')], {}, 'TENANT_SAFE_GROUPING_UNSUPPORTED'],
  ]) {
    let error;
    try { compose(src, cols, opts); } catch (e) { error = e; }
    violation('CONTROLLED_ERROR', error?.getStatus?.() === 400 && error.getResponse().code === 'REPORT.' + code, src + ' ' + code);
  }
  const countMoney = compose('finance', [agg('deductionAmount')]);
  violation('COUNT_FIELD', countMoney.sql.includes('COUNT("fr"."deductionAmount")'), 'count must ignore null amounts');
});
