// Direct, OFF-context tests of the inactive composer on the suite's own fixture.
// No new feature flag, routing override, seeded role or new connection.
import { after } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { BACKEND_DIR, DIST_DIR } from '../lib/paths.mjs';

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

// REV-06 (doc 112 §5): since Phase 2C, REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED
// no longer means "grouping is unsupported" (grouping now works) but "an
// amount would be aggregated without a single-currency scope". This test pins
// that contract (code, status, the six translations) WITHOUT renaming
// anything, shows that supported grouping works and that no sum crosses a
// currency: two temporary records (USD, GBP, fixed amounts) are cloned from
// the suite's tenant-A record and removed afterwards.
const CURRENCY_SCOPE_CODE = 'REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED';
const REV06_ROWS = [
  ['00000000-0000-4000-8000-0000000c0601', 'USD', '1234.56'],
  ['00000000-0000-4000-8000-0000000c0602', 'GBP', '0.07'],
];
secTest('P2C-05-CURRENCY-SCOPE-CONTRACT', { area: 'reports', sec: ['PHASE2C', 'REV-06'], title: 'supported grouping and currency-scoped amount aggregates compose and run; every unscoped amount aggregate (SUM, AVG, MIN, MAX; grouped by another field; IN-list or lower-case currency filter) is refused with 400 REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED, translated in all six languages; grouped sums never mix currencies' }, async ctx => {
  // Supported shapes.
  const supported = [
    ['employees', [group('status'), agg('id')], {}],
    ['finance', [group('currency'), agg('deductionAmount', 'SUM')], {}],
    ['finance', [group('currency'), group('transactionType'), agg('companyDisbursedAmount', 'MAX')], {}],
    ['finance', [agg('deductionAmount', 'SUM')], { filters: [{ field: 'currency', op: '=', value: 'EUR' }] }],
    ['finance', [agg('deductionAmount')], {}],
  ];
  const failedSupported = [];
  for (const [src, cols, opts] of supported) {
    try { await rows(compose(src, cols, opts)); } catch (e) { failedSupported.push(`${src} ${JSON.stringify(cols)}: ${e.getResponse?.()?.code ?? e.message}`); }
  }
  violation('SUPPORTED_GROUPING_WORKS', failedSupported.length === 0, failedSupported.join('; '));
  // Refused shapes: one controlled answer, nothing else.
  const refused = [
    ['finance', [agg('deductionAmount', 'SUM')], {}],
    ['finance', [agg('deductionAmount', 'AVG')], {}],
    ['finance', [agg('companyDisbursedAmount', 'MIN')], {}],
    ['finance', [agg('employeeOrAgencyPaidAmount', 'MAX')], {}],
    ['finance', [group('transactionType'), agg('deductionAmount', 'SUM')], {}],
    ['finance', [agg('deductionAmount', 'SUM')], { filters: [{ field: 'currency', op: 'IN', values: ['EUR'] }] }],
    ['finance', [agg('deductionAmount', 'SUM')], { filters: [{ field: 'currency', op: '=', value: 'eur' }] }],
  ];
  const wrong = [];
  for (const [src, cols, opts] of refused) {
    let error;
    try { compose(src, cols, opts); } catch (e) { error = e; }
    const body = error?.getResponse?.();
    if (!(error?.getStatus?.() === 400 && body?.code === CURRENCY_SCOPE_CODE && body.params === undefined)) wrong.push(`${JSON.stringify(cols)} ${JSON.stringify(opts)}: ${error?.getStatus?.()} ${body?.code ?? error?.message}`);
  }
  violation('UNSCOPED_AMOUNT_REFUSED', wrong.length === 0, wrong.join('; '));
  // The six catalogs translate the code (errors.report.<KEY>) and speak of currency in English.
  const key = CURRENCY_SCOPE_CODE.split('.')[1];
  const texts = Object.fromEntries(['en', 'ar', 'de', 'sk', 'ru', 'tr'].map((l) => [l,
    JSON.parse(readFileSync(join(BACKEND_DIR, '..', 'src', 'i18n', 'locales', l, 'errors.json'), 'utf8')).report?.[key]]));
  violation('TRANSLATED_SIX', Object.values(texts).every((t) => typeof t === 'string' && t.trim().length > 20) && /currency/i.test(texts.en) && /عملة|العملة/.test(texts.ar),
    `translations ${JSON.stringify(Object.fromEntries(Object.entries(texts).map(([l, t]) => [l, typeof t === 'string' ? t.length : t])))}`);
  // No cross-currency sum.
  const tpl = ids.FR_C_A;
  for (const [id, cur, amount] of REV06_ROWS) {
    await q(`INSERT INTO financial_records SELECT * FROM jsonb_populate_record(NULL::financial_records,
        (SELECT to_jsonb(f) || jsonb_build_object('id', $1::text, 'currency', $2::text, 'deductionAmount', $3::numeric, 'payrollReference', $4::text, 'batchId', NULL) FROM financial_records f WHERE f.id = $5))`,
    [id, cur, amount, `P2C-REV06-${cur}`, tpl]);
  }
  try {
    const plain = await rows(compose('finance', ['id', 'currency', 'deductionAmount'], { limit: 10000 }));
    const grouped = await rows(compose('finance', [group('currency'), agg('deductionAmount', 'SUM'), agg('id')], { limit: 10000 }));
    const byCur = new Map(grouped.map((r) => [r.currency, r]));
    const curs = [...new Set(plain.map((r) => r.currency))].sort();
    const usd = byCur.get('USD'); const gbp = byCur.get('GBP');
    // Expected per-currency sums from the plain rows (cent arithmetic, exact for Decimal(10,2)).
    const cents = (v) => (v == null ? 0n : BigInt(String(v).replace('.', '').replace(/^(-?)0+(?=\d)/, '$1')));
    const expSum = (c) => plain.filter((r) => r.currency === c && r.deductionAmount != null).reduce((a, r) => a + cents(Number(r.deductionAmount).toFixed(2)), 0n);
    const gotSum = (r) => (r?.deductionAmount == null ? 0n : cents(Number(r.deductionAmount).toFixed(2)));
    const mixed = grouped.filter((r) => !curs.includes(r.currency));
    violation('NO_CROSS_CURRENCY_SUM', grouped.length === curs.length && mixed.length === 0 && curs.every((c) => gotSum(byCur.get(c)) === expSum(c))
      && gotSum(usd) === cents('1234.56') && gotSum(gbp) === cents('0.07') && Number(usd?.id) === 1 && Number(gbp?.id) === 1,
    `currencies ${curs.join(',')}; groups ${JSON.stringify(grouped)}`);
    const eur = await rows(compose('finance', [agg('deductionAmount', 'SUM')], { filters: [{ field: 'currency', op: '=', value: 'USD' }] }));
    violation('SINGLE_CURRENCY_FILTER_SUM', eur.length === 1 && gotSum(eur[0]) === cents('1234.56'), `USD-only sum ${JSON.stringify(eur)}`);
    ctx.note(`currencies in tenant A: ${curs.join(', ')}; ${supported.length} supported, ${refused.length} refused shapes`);
  } finally {
    await q(`DELETE FROM financial_records WHERE id = ANY($1::text[]) AND "payrollReference" LIKE 'P2C-REV06-%'`, [REV06_ROWS.map(([id]) => id)]);
  }
  const left = await one(`SELECT count(*)::int n FROM financial_records WHERE id = ANY($1::text[])`, [REV06_ROWS.map(([id]) => id)]);
  need(left.n === 0, 'temporary REV-06 rows left behind');
});
