import { suite, test, expect, expectThrows, run } from './runner';
import {
  TenantSafeReportSourceRegistry,
  buildTenantSafeWhere,
  ALLOWED_OPS,
  joinHasTenantEquality,
  looksLikeUnsafeSql,
} from '../reports';
import type { SourceDef } from '../reports';
import { attributedTenantSql } from '../reports';
import { renderJoin } from '../reports/join-builder';
import { TENANT_SAFE_SOURCES } from '../reports/runtime/report-sources';
import { responseColumnType } from '../../reports/report-column-type';
import { MONETARY_REPORT_COLUMNS, EXCEL_EXACT_DIGITS, fitFontSize, formatMoneyCell, moneyColumnOf, moneyText, significantDigits } from '../../reports/report-money-format';
import { Prisma } from '@prisma/client';
import { readFileSync } from 'fs';
import { join } from 'path';

suite('reports-scaffolding');

const VALID_TID_A = '11111111-1111-4111-8111-111111111111';
const VALID_TID_B = '22222222-2222-4222-8222-222222222222';

const sampleSource: SourceDef = {
  key: 'employees',
  label: 'Employees',
  group: 'single',
  tables: ['employees'],
  primaryTable: 'employees',
  primaryAlias: 'e',
  softDelete: true,
  tenantColumn: 'tenantId',
  agencyColumn: 'agencyId',
  tenantAwareJoins: [],
  fields: {
    id:        { alias: 'e', dbCol: 'id',        type: 'uuid',   label: 'ID' },
    email:     { alias: 'e', dbCol: 'email',     type: 'string', label: 'Email' },
    status:    { alias: 'e', dbCol: 'status',    type: 'enum',   label: 'Status' },
    createdAt: { alias: 'e', dbCol: 'createdAt', type: 'date',   label: 'Created' },
  },
};

test('registry rejects source missing tenantColumn', () => {
  const r = new TenantSafeReportSourceRegistry();
  // agencyColumn null avoids the secondary "agencyColumn-without-tenantColumn" rule;
  // we want to assert the primary rule fires.
  r.register({ ...sampleSource, key: 'bad', tenantColumn: '' as any, agencyColumn: null });
  const errs = r.validateAll();
  expect(errs.length).toBe(1);
  expect(errs[0].rule).toBe('missing-tenantColumn');
});

test('registry accepts a valid source', () => {
  const r = new TenantSafeReportSourceRegistry();
  r.register(sampleSource);
  expect(r.validateAll().length).toBe(0);
});

test('registry rejects join without tenant_id equality', () => {
  const r = new TenantSafeReportSourceRegistry();
  r.register({
    ...sampleSource,
    key: 'employees_documents',
    tenantAwareJoins: [
      { joinType: 'LEFT', table: 'documents', alias: 'd', on: 'd.entityId = e.id' },
    ],
  });
  const errs = r.validateAll();
  expect(errs.some((e) => e.rule === 'join-missing-tenant-equality')).toBe(true);
});

test('registry accepts join WITH tenant_id equality', () => {
  const r = new TenantSafeReportSourceRegistry();
  r.register({
    ...sampleSource,
    key: 'employees_documents',
    tenantAwareJoins: [
      { joinType: 'LEFT', table: 'documents', alias: 'd',
        on: 'd.entityId = e.id AND d.tenant_id = e.tenant_id' },
    ],
  });
  expect(r.validateAll().length).toBe(0);
});

test('joinHasTenantEquality accepts camelCase column too', () => {
  expect(joinHasTenantEquality('a.tenantId = b.tenantId AND a.x = b.y')).toBe(true);
  expect(joinHasTenantEquality('a."tenant_id" = b."tenant_id"')).toBe(true);
  expect(joinHasTenantEquality('a.id = b.id')).toBe(false);
});

test('assertAllValid throws aggregated message', async () => {
  const r = new TenantSafeReportSourceRegistry();
  r.register({ ...sampleSource, key: 'bad1', tenantColumn: '' as any });
  r.register({ ...sampleSource, key: 'bad2', tenantColumn: 'has spaces' });
  const e = await expectThrows(() => r.assertAllValid());
  expect(e.message.includes('bad1')).toBe(true);
  expect(e.message.includes('bad2')).toBe(true);
});

test('whereBuilder forces tenantId as $1', () => {
  const w = buildTenantSafeWhere(sampleSource, [], {
    tenantId: VALID_TID_A, platformAdmin: false,
  });
  expect(w.params[0]).toBe(VALID_TID_A);
  expect(w.sql.startsWith('"e"."tenantId" = $1')).toBe(true);
});

test('whereBuilder rejects invalid tenantId', async () => {
  const e = await expectThrows(() => buildTenantSafeWhere(sampleSource, [], {
    tenantId: 'not-a-uuid', platformAdmin: false,
  }));
  expect(e.message.includes('Invalid UUID')).toBe(true);
});

test('whereBuilder applies agency scope when agencyIds provided', () => {
  const w = buildTenantSafeWhere(sampleSource, [], {
    tenantId: VALID_TID_A,
    agencyIds: ['33333333-3333-4333-8333-333333333333'],
    platformAdmin: false,
  });
  expect(w.sql.includes('"e"."agencyId" IN ($2)')).toBe(true);
  expect(w.params.length).toBe(2);
});

test('whereBuilder includes deletedAt filter for soft-delete sources', () => {
  const w = buildTenantSafeWhere(sampleSource, [], {
    tenantId: VALID_TID_A, platformAdmin: false,
  });
  expect(w.sql.includes('"e"."deletedAt" IS NULL')).toBe(true);
});

test('whereBuilder rejects unknown field', async () => {
  const e = await expectThrows(() => buildTenantSafeWhere(sampleSource, [
    { field: 'tenantId', op: '=', value: VALID_TID_B } as any,  // attempting cross-tenant
  ], { tenantId: VALID_TID_A, platformAdmin: false }));
  expect(e.message.includes('unknown field')).toBe(true);
});

test('whereBuilder rejects forbidden op', async () => {
  const e = await expectThrows(() => buildTenantSafeWhere(sampleSource, [
    { field: 'email', op: 'OR 1=1' as any, value: 'x' },
  ], { tenantId: VALID_TID_A, platformAdmin: false }));
  expect(e.message.includes('forbidden op')).toBe(true);
});

test('whereBuilder rejects adversarial string values', async () => {
  // Defense in depth: even though the value would be parameterised, we
  // refuse strings that match SQL-injection heuristics so the operator
  // sees an explicit failure rather than a silent execution.
  const e = await expectThrows(() => buildTenantSafeWhere(sampleSource, [
    { field: 'email', op: '=', value: "x'; DROP TABLE--" },
  ], { tenantId: VALID_TID_A, platformAdmin: false }));
  expect(e.message.includes('refusing unsafe value')).toBe(true);
});

test('whereBuilder safely parameterises ordinary special characters', () => {
  // Apostrophes / brackets in legitimate names must NOT be rejected.
  const w = buildTenantSafeWhere(sampleSource, [
    { field: 'email', op: '=', value: "o'reilly@example.com" },
  ], { tenantId: VALID_TID_A, platformAdmin: false });
  expect(w.params.includes("o'reilly@example.com")).toBe(true);
  expect(w.sql.includes('"e"."email" = $2')).toBe(true);
});

test('looksLikeUnsafeSql catches comments and unions', () => {
  expect(looksLikeUnsafeSql('foo OR 1=1')).toBe(true);
  expect(looksLikeUnsafeSql('foo; DROP TABLE x')).toBe(true);
  expect(looksLikeUnsafeSql('foo UNION SELECT *')).toBe(true);
  expect(looksLikeUnsafeSql('Acme & Sons')).toBe(false);
});

test('platformAdminOnly source rejected for tenant member', async () => {
  const e = await expectThrows(() => buildTenantSafeWhere(
    { ...sampleSource, platformAdminOnly: true },
    [],
    { tenantId: VALID_TID_A, platformAdmin: false },
  ));
  expect(e.message.includes('platform-admin only')).toBe(true);
});

// Doc 105 PR-02 (a): owner attribution of NULL-stamped rows.
const OWNER = (table: string, alias: string) => `(owner_of_${table}("${alias}")) = $1`;

test('whereBuilder without ownerTenantTerm keeps the stamp-only tenant term', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false });
  expect(w.sql.includes('IS NULL AND')).toBe(false);
});

test('whereBuilder with ownerTenantTerm attributes a NULL stamp to the owner', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, ownerTenantTerm: OWNER });
  expect(w.sql.startsWith('("e"."tenantId" = $1 OR ("e"."tenantId" IS NULL AND ((owner_of_employees("e")) = $1)))')).toBe(true);
  expect(w.params[0]).toBe(VALID_TID_A);
});

test('attributedTenantSql refuses an owner term that does not compare with the parameter', async () => {
  for (const bad of [() => 'TRUE', () => '(x) = $10', () => '(x) = $1; DROP TABLE y', () => undefined as any]) {
    const e = await expectThrows(() => attributedTenantSql('"e"."tenantId"', bad, 'employees', 'e', '$1'));
    expect(e.message.includes('must compare with $1')).toBe(true);
  }
  const e = await expectThrows(() => attributedTenantSql('"e"."tenantId"', OWNER, 'employees', 'e', '1 OR TRUE'));
  expect(e.message.includes('must compare with')).toBe(true);
});

const docJoin = {
  joinType: 'LEFT' as const, table: 'documents', alias: 'd',
  structuredOn: {
    fk: { leftAlias: 'd', leftCol: 'entityId', rightAlias: 'e', rightCol: 'id' },
    tenant: { leftAlias: 'd', leftCol: 'tenantId', rightAlias: 'e', rightCol: 'tenantId' },
  },
};

test('renderJoin without attribution keeps the stored-column equality', () => {
  const j = renderJoin(docJoin as any, new Set(['e']));
  expect(j.sql.includes('"d"."tenantId" = "e"."tenantId"')).toBe(true);
});

test('renderJoin with attribution compares the joined row with the tenant parameter', () => {
  const j = renderJoin(docJoin as any, new Set(['e']), { ownerTenantTerm: OWNER, param: '$1' });
  expect(j.sql.includes('("d"."tenantId" = $1 OR ("d"."tenantId" IS NULL AND ((owner_of_documents("d")) = $1)))')).toBe(true);
  expect(j.sql.includes('"e"."tenantId"')).toBe(false);
});

test('renderJoin refuses attribution on a free-form join', async () => {
  const e = await expectThrows(() => renderJoin({ joinType: 'LEFT', table: 'documents', alias: 'd', on: 'd.entityId = e.id AND d.tenantId = e.tenantId' } as any, new Set(['e']), { ownerTenantTerm: OWNER, param: '$1' }));
  expect(e.message.includes('needs a structured join')).toBe(true);
});

// Doc 105 PR-03 (a): the list-parity agency scope.
const AG = '33333333-3333-4333-8333-333333333333';

test('agencyScope none adds no agency term, even with agencyIds', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyIds: [AG], agencyScope: { kind: 'none' } });
  expect(w.sql.includes('agencyId')).toBe(false);
  expect(w.params.length).toBe(1);
});

test('agencyScope deny adds FALSE', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'deny' } });
  expect(w.sql.includes(' AND FALSE')).toBe(true);
});

test('agencyScope agency adds the own-agency term as a parameter', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'agency', agencyId: AG } });
  expect(w.sql.includes('"e"."agencyId" = $2')).toBe(true);
  expect(w.params[1]).toBe(AG);
});

test('agencyScope with employee view grants adds the canView subquery', () => {
  const w = buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'agency', agencyId: AG, employeeViewGrants: true } });
  expect(w.sql.includes('("e"."agencyId" = $2 OR "e"."id" IN (SELECT "g"."employeeId" FROM "employee_agency_access" "g" WHERE "g"."agencyId" = $2 AND "g"."canView" = true))')).toBe(true);
});

test('agencyScope refuses a bad agency id, a source without agency column, and grants off the employees table', async () => {
  const e1 = await expectThrows(() => buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'agency', agencyId: "x' OR '1'='1" } }));
  expect(e1.message.includes('Invalid UUID')).toBe(true);
  const e2 = await expectThrows(() => buildTenantSafeWhere({ ...sampleSource, agencyColumn: null }, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'agency', agencyId: AG } }));
  expect(e2.message.includes('no agencyColumn')).toBe(true);
  const e3 = await expectThrows(() => buildTenantSafeWhere({ ...sampleSource, primaryTable: 'applicants' }, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'agency', agencyId: AG, employeeViewGrants: true } }));
  expect(e3.message.includes('employees table only')).toBe(true);
  const e4 = await expectThrows(() => buildTenantSafeWhere(sampleSource, [], { tenantId: VALID_TID_A, platformAdmin: false, agencyScope: { kind: 'other' } as any }));
  expect(e4.message.includes('unknown agency scope')).toBe(true);
});

// Doc 105 PR-06 (a): response metadata types are the legacy ones.
test('responseColumnType: the legacy registry type wins', () => {
  expect(responseColumnType('uuid', 'string')).toBe('string');
  expect(responseColumnType('decimal', 'number')).toBe('number');
  expect(responseColumnType('date', 'date')).toBe('date');
});

test('responseColumnType: without a legacy type, uuid is string and decimal is number; other types unchanged', () => {
  expect(responseColumnType('uuid')).toBe('string');
  expect(responseColumnType('decimal', null)).toBe('number');
  expect(responseColumnType('enum')).toBe('enum');
  expect(responseColumnType(undefined)).toBe('string');
});

// Doc 105 PR-07 (a): no safe-only default sort; the registry keeps its internal types.
test('employees_documents has no default sort; finance keeps uuid and decimal internally', () => {
  const docs = TENANT_SAFE_SOURCES.employees_documents.def as SourceDef;
  expect(docs.defaultSort).toBe(undefined);
  const fin = TENANT_SAFE_SOURCES.finance.def as SourceDef;
  expect(fin.fields.id.type).toBe('uuid');
  expect(fin.fields.companyDisbursedAmount.type).toBe('decimal');
});

// Doc 105 §12: financial amount export formatting.
const MONEY2 = MONETARY_REPORT_COLUMNS.finance.companyDisbursedAmount;
const dec = (v: string) => new Prisma.Decimal(v);

test('money format: required values keep two decimals, exact numbers, negatives and zero', () => {
  const cases: [string, string][] = [
    ['0', '0.00'], ['0.00', '0.00'], ['0.01', '0.01'], ['0.10', '0.10'], ['0.20', '0.20'], ['0.30', '0.30'],
    ['1.05', '1.05'], ['10.50', '10.50'], ['100.00', '100.00'], ['1250.50', '1250.50'], ['12345678.91', '12345678.91'],
    ['99999999.99', '99999999.99'], ['-0.01', '-0.01'], ['-1250.50', '-1250.50'], ['-0.00', '0.00'],
  ];
  for (const [input, text] of cases) {
    const c = formatMoneyCell(dec(input), MONEY2);
    expect(c.kind).toBe('number');
    if (c.kind !== 'number') return;
    expect(c.text).toBe(text);
    expect(c.numFmt).toBe('0.00');
    expect(dec(String(c.value)).equals(dec(input))).toBe(true);
    expect(c.text.includes('"')).toBe(false);
  }
});

test('money format: NULL is blank (never zero); non-money values are left to the caller', () => {
  expect(formatMoneyCell(null, MONEY2).kind).toBe('blank');
  expect(formatMoneyCell(undefined, MONEY2).kind).toBe('blank');
  expect(moneyText(formatMoneyCell(null, MONEY2))).toBe('');
  expect(formatMoneyCell('ABC-001', MONEY2).kind).toBe('other');
  expect(formatMoneyCell({ a: 1 }, MONEY2).kind).toBe('other');
});

test('money format: numbers, numeric strings and bigint become exact amounts', () => {
  expect(moneyText(formatMoneyCell(1250.5, MONEY2))).toBe('1250.50');
  expect(moneyText(formatMoneyCell('0.1', MONEY2))).toBe('0.10');
  expect(moneyText(formatMoneyCell(BigInt(7), MONEY2))).toBe('7.00');
});

test('money format: precision boundary — 15 significant digits are a number, 16 stay exact text', () => {
  const at = formatMoneyCell(dec('1234567890123.45'), MONEY2);
  expect(significantDigits('1234567890123.45')).toBe(EXCEL_EXACT_DIGITS);
  expect(at.kind).toBe('number');
  const over = formatMoneyCell(dec('12345678901234.56'), MONEY2);
  expect(over.kind).toBe('text');
  if (over.kind === 'text') { expect(over.text).toBe('12345678901234.56'); expect(over.reason).toBe('precision'); }
  const big = formatMoneyCell(dec('99999999999999999.99'), MONEY2);
  expect(big.kind).toBe('text');
  expect(moneyText(big)).toBe('99999999999999999.99');
});

test('money format: more decimals than the scale are shown, never rounded (AVG, float storage)', () => {
  const avg = formatMoneyCell(dec('0.016666666666666667'), MONEY2);
  expect(avg.kind).toBe('text');
  expect(moneyText(avg)).toBe('0.016666666666666667');
  const three = formatMoneyCell(dec('1.005'), MONEY2);
  expect(three.kind).toBe('number');
  if (three.kind === 'number') { expect(three.text).toBe('1.005'); expect(three.numFmt).toBe('0.000'); }
  const fl = formatMoneyCell(0.1 + 0.2, MONETARY_REPORT_COLUMNS.maintenance_records.cost);
  expect(moneyText(fl)).toBe('0.30000000000000004');
  expect(moneyText(formatMoneyCell(Number.NaN, MONETARY_REPORT_COLUMNS.maintenance_records.cost))).toBe('NaN');
});

test('money format: the exported numbers sum to the exact decimal total', () => {
  const values = ['0.10', '0.20', '0.30', '1.05', '10.50', '1250.50', '12345678.91', '-0.01', '-1250.50'];
  let exact = dec('0');
  let cents = 0n;
  for (const v of values) {
    exact = exact.plus(dec(v));
    const c = formatMoneyCell(dec(v), MONEY2);
    if (c.kind !== 'number') throw new Error(`not a number: ${v}`);
    cents += BigInt(c.text.replace('.', ''));
  }
  expect(dec(cents.toString()).dividedBy(100).equals(exact)).toBe(true);
});

test('fitFontSize: keeps the base size when the amount fits, shrinks in half points, never below the minimum', () => {
  expect(fitFontSize('0.10', 44, 9, 6)).toBe(9);
  const s = fitFontSize('99999999.99', 44, 9, 6);
  expect(s < 9 && s >= 6 && s * 2 === Math.floor(s * 2)).toBe(true);
  expect(s * (10 * 0.6 + 0.3) <= 44).toBe(true);
  expect(fitFontSize('-123456789012345678901234.12', 20, 9, 6)).toBe(6);
});

test('money columns: only registry money columns; COUNT of an amount is a counter', () => {
  expect(moneyColumnOf('finance', 'companyDisbursedAmount', null)).toBe(MONEY2);
  expect(moneyColumnOf('finance', 'payrollReference', null)).toBe(null);
  expect(moneyColumnOf('attendance', 'workingHours', null)).toBe(null);
  expect(moneyColumnOf('maintenance_records', 'mileageAtService', null)).toBe(null);
  expect(moneyColumnOf('finance', 'companyDisbursedAmount', [{ columnName: 'companyDisbursedAmount', isAggregated: true, aggregationType: 'count' }])).toBe(null);
  expect(moneyColumnOf('finance', 'companyDisbursedAmount', [{ columnName: 'companyDisbursedAmount', isAggregated: true, aggregationType: 'SUM' }])).toBe(MONEY2);
  expect(moneyColumnOf(undefined, 'companyDisbursedAmount', null)).toBe(null);
});

test('money inventory: every safe-registry decimal field is listed, and every listed column exists in the registry', () => {
  for (const [source, meta] of Object.entries(TENANT_SAFE_SOURCES)) {
    const fields = (meta.def as SourceDef | null)?.fields ?? {};
    for (const [key, f] of Object.entries(fields)) {
      if ((f as any).type === 'decimal' && !MONETARY_REPORT_COLUMNS[source]?.[key]) throw new Error(`decimal field ${source}.${key} is not in MONETARY_REPORT_COLUMNS`);
    }
  }
  for (const [source, cols] of Object.entries(MONETARY_REPORT_COLUMNS)) {
    const fields = (TENANT_SAFE_SOURCES[source]?.def as SourceDef | null)?.fields ?? {};
    for (const [key, spec] of Object.entries(cols)) {
      const f = fields[key] as any;
      if (!f) throw new Error(`${source}.${key} is not a field of the safe registry`);
      expect(f.dbCol).toBe(spec.field);
      expect(f.type).toBe(spec.storage === 'decimal' ? 'decimal' : 'number');
    }
  }
});

test('money inventory: storage and scale match schema.prisma (read-only)', () => {
  const schema = readFileSync(join(__dirname, '..', '..', '..', 'prisma', 'schema.prisma'), 'utf8');
  for (const [source, cols] of Object.entries(MONETARY_REPORT_COLUMNS)) {
    for (const [key, spec] of Object.entries(cols)) {
      const model = schema.match(new RegExp(`\\nmodel ${spec.model} \\{([\\s\\S]*?)\\n\\}`));
      if (!model) throw new Error(`model ${spec.model} not found`);
      const line = model[1].split('\n').find((l) => new RegExp(`^\\s*${spec.field}\\s`).test(l));
      if (!line) throw new Error(`${spec.model}.${spec.field} not found (${source}.${key})`);
      if (spec.storage === 'decimal') {
        const m = line.match(/@db\.Decimal\((\d+),\s*(\d+)\)/);
        if (!m) throw new Error(`${spec.model}.${spec.field} is not a Decimal column`);
        expect(Number(m[2])).toBe(spec.scale);
      } else {
        expect(/^\s*\w+\s+Float\??\s/.test(line + ' ')).toBe(true);
      }
    }
  }
});

test('ALLOWED_OPS does NOT contain OR', () => {
  expect(ALLOWED_OPS.has('OR')).toBe(false);
  expect(ALLOWED_OPS.has('=')).toBe(true);
});

run();
