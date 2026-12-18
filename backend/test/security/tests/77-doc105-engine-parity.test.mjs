// Doc 105, the report engine parity review ("Start parity review",
// 2026-12-17): the legacy engine and the tenant-safe runtime run the same
// stored reports side by side on the synthetic fixture, before the flag
// TENANT_SAFE_REPORTS_ENABLED is enabled anywhere (doc 104 §17.5).
//
// One security test checks what must hold in both engines: every READY source
// runs, and neither engine returns a row of another tenant. A difference whose
// decision is open is recorded by a decision probe (OBSERVED, never pass or
// fail): which behaviour is right is a decision of doc 105 §5. PR-01, PR-04
// and PR-05 were decided ("Fix PR-01 PR-04 PR-05", 2026-12-17, option (a)
// each): their probes became the security tests D105-PR01/PR04/PR05. PR-02
// was decided next ("Fix PR-02 only", 2026-12-18, option (a)): its two probes
// became D105-PR02-NULL-STAMPED-ROW-01 and -JOINED-ROW-01, and
// D105-PR02-NEVER-WIDER-01 checks that the attribution adds no row the legacy
// engine would not return. PR-03 was decided next ("Implement PR-03 (a)",
// 2026-12-18, list parity): its two probes became D105-PR03-AGENCY-SCOPE-01
// (the rule, in-process) and D105-PR03-LIST-PARITY-01 (the report against the
// list endpoints over HTTP, for the same users). PR-06 and PR-07 were decided
// next ("Approve PR-06 option (a)", "Approve PR-07 option (a)", 2026-12-18):
// the PR-06 probe became D105-PR06-COLUMN-TYPES-01, with a decimal precision
// test and an export compatibility test; D105-PR07-DEFAULT-ORDER-01 checks the
// fallback order and explicit sorts. PR-08 is recorded only (doc 105 §11).
//
// The engines run in-process, as in tests 75 and 76: the suite's server
// refuses the safe-runtime flag (lib/server.mjs). Synthetic data only.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids, api, tokenFor, listOf } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';
import { employee, applicant, document, docTypes, cloneRow, p2id } from '../lib/phase2.mjs';
import { DIST_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const MARK = 'Rps105par';
const S = { emp: [], doc: [], agency: [], grant: [], app: [], vehicle: [], fin: [] };
const M = {};
let pool, prisma;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);

before(async () => {
  // Tenant A: one employee of each agency, one whose stored tenantId is NULL
  // (its agency is in tenant A, so the legacy engine attributes it to A), and
  // one of agency A1 that agency A2 may view through a grant.
  S.emp.push(await employee('RPS105-A1', { tenant: 'A', agency: 'AG_A1', firstName: 'PA1', lastName: MARK }));
  S.emp.push(await employee('RPS105-A2', { tenant: 'A', agency: 'AG_A2', firstName: 'PA2', lastName: MARK }));
  S.emp.push(await employee('RPS105-NULL', { tenant: 'A', agency: 'AG_A1', firstName: 'PNULL', lastName: MARK, extra: { tenantId: null } }));
  S.emp.push(await employee('RPS105-GRANTED', { tenant: 'A', agency: 'AG_A1', firstName: 'PGRANT', lastName: MARK }));
  S.emp.push(await employee('RPS105-B1', { tenant: 'B', agency: 'AG_B1', firstName: 'PB1', lastName: MARK }));
  const grantId = p2id('RPS105-GRANT');
  await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, false) ON CONFLICT (id) DO NOTHING`, [grantId, p2id('RPS105-GRANTED'), ids.AG_A2]);
  S.grant.push(grantId);
  // PR-03 (a): a grant with canView = false (PA1 to A2) and a canView grant of a
  // tenant-B employee (PB1 to A2) must not widen a report of agency A2.
  for (const [label, emp, canView] of [['RPS105-GRANT-NOVIEW', 'RPS105-A1', false], ['RPS105-GRANT-B', 'RPS105-B1', true]]) {
    await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, $4, false) ON CONFLICT (id) DO NOTHING`, [p2id(label), p2id(emp), ids.AG_A2, canView]);
    S.grant.push(p2id(label));
  }
  // PR-03 (a): one applicant of each tenant-A agency, and a vehicle of agency A1.
  S.app.push(await applicant('RPS105-QA1', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'QA1', lastName: MARK }));
  S.app.push(await applicant('RPS105-QA2', { tenant: 'A', agency: 'AG_A2', tier: 'CANDIDATE', firstName: 'QA2', lastName: MARK }));
  S.vehicle.push(await cloneRow('vehicles', ids.VH_C_A, { id: p2id('RPS105-VH-A1'), registrationNumber: 'RPS105-VH-A1', vin: null, agencyId: ids.AG_A1, updatedAt: new Date() }));
  // PR-06 (a): finance records of tenant A with amounts at the edge of their
  // precision (DECIMAL(10,2)): the largest value, a cent, and an exact cent sum.
  for (const [label, disbursed, paid, deduction] of [
    ['RPS105-FIN-MAX', '99999999.99', '0.01', '12345678.91'],
    ['RPS105-FIN-CENTS', '0.10', '0.20', null],
  ]) {
    S.fin.push(await cloneRow('financial_records', ids.FR_C_A, {
      id: p2id(label), description: MARK, payrollReference: label, companyDisbursedAmount: disbursed,
      employeeOrAgencyPaidAmount: paid, deductionAmount: deduction, deletedAt: null, updatedAt: new Date(),
    }));
  }
  // A document of employee A1 whose stored tenantId is NULL (owner in tenant A).
  const t = await docTypes();
  S.doc.push(await document('RPS105-DOC-NULL', { tenant: 'A', ownerId: p2id('RPS105-A1'), typeId: t.X, extra: { tenantId: null, name: `${MARK} null-stamped document` } }));
  // PR-02 (a) must not widen the result (doc 105 §9): rows whose stored tenant
  // is NULL but whose owner is in tenant B or missing, and stamped rows whose
  // stamp conflicts with the owner (REV-045). None of them is tenant A's.
  S.emp.push(await employee('RPS105-NULL-B', { tenant: 'A', agency: 'AG_B1', firstName: 'PNULLB', lastName: MARK, extra: { tenantId: null } }));
  S.emp.push(await employee('RPS105-NULL-NOAG', { tenant: 'A', agency: 'AG_A1', firstName: 'PNULLNOAG', lastName: MARK, extra: { tenantId: null, agencyId: null } }));
  S.emp.push(await employee('RPS105-CONFLICT', { tenant: 'A', agency: 'AG_B1', firstName: 'PCONF', lastName: MARK }));
  S.doc.push(await document('RPS105-DOC-NULL-OWNER-B', { tenant: 'B', ownerId: p2id('RPS105-B1'), typeId: t.X, extra: { tenantId: null, name: `${MARK} null-stamped document of tenant B` } }));
  S.doc.push(await document('RPS105-DOC-NULL-NO-OWNER', { tenant: 'A', ownerId: p2id('RPS105-NO-SUCH-OWNER'), typeId: t.X, extra: { tenantId: null, name: `${MARK} null-stamped document without owner` } }));
  S.doc.push(await document('RPS105-DOC-NULL-OF-NULL', { tenant: 'A', ownerId: p2id('RPS105-NULL'), typeId: t.X, extra: { tenantId: null, name: `${MARK} null-stamped document of a null-stamped employee` } }));
  S.doc.push(await document('RPS105-DOC-CONFLICT', { tenant: 'B', ownerId: p2id('RPS105-A1'), typeId: t.X, extra: { name: `${MARK} tenant-B-stamped document of PA1` } }));
  // A soft-deleted agency and a live one in tenant A.
  for (const [label, deleted] of [['RPS105-AG-LIVE', false], ['RPS105-AG-DELETED', true]]) {
    S.agency.push(await cloneRow('agencies', ids.AG_A2, {
      id: p2id(label), name: `${MARK} ${label}`, email: `${label.toLowerCase()}@phase2.test`, isDefault: false,
      deletedAt: deleted ? new Date(Date.now() - 86_400_000) : null, updatedAt: new Date(),
    }));
  }

  ({ ReportsService: M.ReportsService } = await dist('reports/reports.service.js'));
  ({ withRequestContext: M.withRequestContext } = await dist('saas/context/als.js'));
  ({ TENANT_SAFE_SOURCES: M.SOURCES } = await dist('saas/reports/runtime/report-sources.js'));
  ({ composeReportSql: M.composeReportSql } = await dist('saas/reports/runtime/compose-sql.js'));
  ({ consistencyTerms: M.consistencyTerms } = await dist('reports/report-tenant-scope.js'));
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

after(async () => {
  try {
    await q('DELETE FROM employee_agency_access WHERE id = ANY($1::text[])', [S.grant]);
    await q('DELETE FROM documents WHERE id = ANY($1::text[])', [S.doc]);
    await q('DELETE FROM employees WHERE id = ANY($1::text[])', [S.emp]);
    await q('DELETE FROM applicants WHERE id = ANY($1::text[])', [S.app]);
    await q('DELETE FROM vehicles WHERE id = ANY($1::text[])', [S.vehicle]);
    await q('DELETE FROM financial_records WHERE id = ANY($1::text[])', [S.fin]);
    await q('DELETE FROM agencies WHERE id = ANY($1::text[])', [S.agency]);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

const FLAGS = (on) => ({ tenantSafeReportsEnabled: () => on, tenantContextRequiredForSafeReports: () => true });
const TENANT_A = () => ({ id: ids.T_A, slug: 'tenant-a', name: 'Tenant A', status: 'ACTIVE', region: 'eu' });
// The default caller: a tenant-A user without an agency (no agency restriction),
// with the role name JwtStrategy attaches (doc 105 PR-03 (a): a caller without
// one fails closed on the agencies source).
const CALLER = { id: ids.U_A_SYSADMIN, tenantId: ids.T_A, role: 'System Admin' };

/** Run one report in one engine. `user` is the safe runtime's UserContext (none: no agency restriction). */
async function run(report, { safe, user, caller = CALLER, limit = 1000 } = {}) {
  const svc = new M.ReportsService(prisma, FLAGS(!!safe));
  const exec = () => svc.executeReport(report, { page: 1, limit }, caller);
  try {
    const out = safe ? await M.withRequestContext({ requestId: 'rps105', tenant: TENANT_A(), ...(user ? { user } : {}) }, exec) : await exec();
    return { out };
  } catch (e) {
    return { err: { status: e?.getStatus?.() ?? 500, code: e?.getResponse?.()?.code ?? null, message: String(e?.message ?? e).slice(0, 160) } };
  }
}
const byMark = (field) => [{ fieldName: field, operator: 'eq', value: MARK, valueType: 'string' }];
const names = (r, key = 'firstName') => (r.out ? r.out.rows.map((x) => x[key]).sort() : r.err);
const EMPLOYEES = { dataSource: 'employees', columns: [{ columnName: 'id' }, { columnName: 'firstName' }], filters: byMark('lastName'), sorting: [] };

secTest('D105-PARITY-SOURCES-01', { area: 'reports', sec: ['DOC105-PARITY', 'SEC-08'], title: 'every READY source runs in both engines with the columns both registries know, for a tenant-A caller, and neither engine returns a row of tenant B' }, async (ctx) => {
  const ready = Object.entries(M.SOURCES).filter(([, m]) => m.status === 'READY' && m.def);
  need(ready.length >= 20, `READY sources: ${ready.length}`);
  const tenantB = new Set((await q(`SELECT id FROM employees WHERE "tenantId" = $1 UNION ALL SELECT id FROM applicants WHERE "tenantId" = $1
    UNION ALL SELECT id FROM agencies WHERE "tenantId" = $1 UNION ALL SELECT id FROM documents WHERE "tenantId" = $1`, [ids.T_B])).map((r) => r.id));
  need(tenantB.size > 0, 'tenant B has rows');
  const totals = [];
  for (const [key, m] of ready) {
    // Every safe field is a legacy field too (registry-diff: no safe-only field);
    // the legacy engine leaves out a column it does not know, so the column
    // count shows it knew them all.
    const fields = Object.keys(m.def.fields);
    const report = { dataSource: key, columns: fields.map((columnName) => ({ columnName })), filters: [], sorting: [] };
    const legacy = await run(report, { safe: false });
    const safe = await run(report, { safe: true });
    for (const [engine, r] of [['legacy', legacy], ['safe', safe]]) {
      violation('RUNS', !!r.out, `${key} (${engine}): ${JSON.stringify(r.err)}`);
      violation('SAME_COLUMNS', r.out.columns.map((c) => c.key).join(',') === fields.join(','), `${key} (${engine}): columns ${r.out.columns.map((c) => c.key).join(',')}`);
      const leaked = r.out.rows.filter((row) => Object.values(row).some((v) => typeof v === 'string' && tenantB.has(v)));
      violation('NO_CROSS_TENANT_ROW', leaked.length === 0, `${key} (${engine}): ${leaked.length} row(s) carry a tenant-B id`);
    }
    totals.push(`${key} ${legacy.out.total}/${safe.out.total}`);
  }
  for (let i = 0; i < totals.length; i += 6) ctx.note(`totals legacy/safe: ${totals.slice(i, i + 6).join(', ')}`);
});

secTest('D105-PR01-SOFT-DELETED-AGENCY-01', { area: 'reports', sec: ['DOC105-PR-01'], title: 'agencies source: neither engine returns a soft-deleted agency of the tenant; both return the live one (doc 105 PR-01 (a))' }, async () => {
  const report = { dataSource: 'agencies', columns: [{ columnName: 'name' }], filters: [{ fieldName: 'name', operator: 'like', value: MARK, valueType: 'string' }], sorting: [] };
  for (const safe of [false, true]) {
    const got = names(await run(report, { safe }), 'name');
    violation('SOFT_DELETED_EXCLUDED', JSON.stringify(got) === JSON.stringify([`${MARK} RPS105-AG-LIVE`]), `${safe ? 'safe' : 'legacy'}: ${JSON.stringify(got)}`);
  }
});

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const DOCS_OF = (first) => ({ dataSource: 'employees_documents', columns: [{ columnName: 'empFirstName' }, { columnName: 'docName' }], filters: [{ fieldName: 'empFirstName', operator: 'eq', value: first, valueType: 'string' }], sorting: [] });
const docNames = (r) => (r.out ? r.out.rows.map((x) => x.docName ?? null).sort() : r.err);

secTest('D105-PR02-NULL-STAMPED-ROW-01', { area: 'reports', sec: ['DOC105-PR-02', 'BD-09'], title: 'employees source: an employee whose stored tenantId is NULL and whose agency is in the tenant is returned by the safe runtime, as by the legacy engine (doc 105 PR-02 (a))' }, async () => {
  const legacy = names(await run(EMPLOYEES, { safe: false }));
  const safe = names(await run(EMPLOYEES, { safe: true }));
  violation('LEGACY_BASELINE', sameJson(legacy, ['PA1', 'PA2', 'PGRANT', 'PNULL']), `legacy: ${JSON.stringify(legacy)}`);
  violation('NULL_STAMPED_ROW_RETURNED', sameJson(safe, legacy), `safe: ${JSON.stringify(safe)}, legacy: ${JSON.stringify(legacy)}`);
});

secTest('D105-PR02-NULL-STAMPED-JOINED-ROW-01', { area: 'reports', sec: ['DOC105-PR-02', 'BD-09'], title: 'employees_documents source: a document whose stored tenantId is NULL is joined to its employee of the tenant by the safe runtime, as by the legacy engine, also when the employee is NULL-stamped too (doc 105 PR-02 (a))' }, async () => {
  for (const [first, want] of [
    ['PA1', [`${MARK} null-stamped document`]],
    ['PNULL', [`${MARK} null-stamped document of a null-stamped employee`]],
  ]) {
    const legacy = docNames(await run(DOCS_OF(first), { safe: false }));
    const safe = docNames(await run(DOCS_OF(first), { safe: true }));
    violation('LEGACY_BASELINE', sameJson(legacy, want), `${first} legacy: ${JSON.stringify(legacy)}`);
    violation('NULL_STAMPED_DOCUMENT_JOINED', sameJson(safe, legacy), `${first} safe: ${JSON.stringify(safe)}, legacy: ${JSON.stringify(legacy)}`);
  }
});

secTest('D105-PR02-NEVER-WIDER-01', { area: 'reports', sec: ['DOC105-PR-02', 'REV-045', 'SEC-08'], title: 'owner attribution adds no row the legacy engine would not return: a NULL-stamped row whose owner is in tenant B or missing, and a stamped row whose stamp conflicts with its owner, are excluded from tenant A in both engines, primary and joined (doc 105 PR-02 (a))' }, async () => {
  const excludedEmployees = ['PB1', 'PCONF', 'PNULLB', 'PNULLNOAG'];
  for (const safe of [false, true]) {
    const engine = safe ? 'safe' : 'legacy';
    const emp = names(await run(EMPLOYEES, { safe }));
    need(Array.isArray(emp), `${engine} employees: ${JSON.stringify(emp)}`);
    const leakedEmp = emp.filter((n) => excludedEmployees.includes(n));
    violation('NO_FOREIGN_NULL_STAMPED_EMPLOYEE', leakedEmp.length === 0, `${engine}: ${JSON.stringify(leakedEmp)}`);

    const docsReport = { dataSource: 'documents', columns: [{ columnName: 'name' }], filters: [{ fieldName: 'name', operator: 'like', value: MARK, valueType: 'string' }], sorting: [] };
    const docs = names(await run(docsReport, { safe }), 'name');
    need(Array.isArray(docs), `${engine} documents: ${JSON.stringify(docs)}`);
    violation('DOCUMENTS_EXACT', sameJson(docs, [`${MARK} null-stamped document`, `${MARK} null-stamped document of a null-stamped employee`]), `${engine}: ${JSON.stringify(docs)}`);

    const joined = docNames(await run(DOCS_OF('PA1'), { safe }));
    violation('NO_CONFLICTING_DOCUMENT_JOINED', Array.isArray(joined) && !joined.includes(`${MARK} tenant-B-stamped document of PA1`), `${engine}: ${JSON.stringify(joined)}`);
  }
});

secTest('D105-PR02-BUILDER-NEVER-WIDER-01', { area: 'reports', sec: ['DOC105-PR-02', 'SEC-08'], title: 'the composer alone, with the owner term and without the adapter\'s consistency terms, attributes a NULL-stamped row to tenant A only when its owner is in tenant A: owner in tenant B or missing is excluded (doc 105 PR-02 (a))' }, async () => {
  // The adapter's consistency terms would exclude these rows too (defence in
  // depth); this test checks the builder's own term, with none of them.
  const ownerTenantTerm = (table, alias) => M.consistencyTerms([{ table, alias }])[0];
  const exec = async (key, columns) => {
    const c = M.composeReportSql({ def: M.SOURCES[key].def, columns, limit: 5000, engineTerms: [] }, { tenantId: ids.T_A, platformAdmin: false, ownerTenantTerm });
    return q(c.sql, c.params);
  };
  const emp = (await exec('employees', ['firstName', 'lastName'])).filter((r) => r.lastName === MARK).map((r) => r.firstName).sort();
  violation('NULL_STAMPED_OWNED_RETURNED', emp.includes('PNULL'), `employees: ${JSON.stringify(emp)}`);
  const foreign = emp.filter((n) => ['PB1', 'PNULLB', 'PNULLNOAG'].includes(n));
  violation('NO_FOREIGN_NULL_STAMPED_EMPLOYEE', foreign.length === 0, `employees: ${JSON.stringify(foreign)}`);
  const docs = (await exec('documents', ['name'])).map((r) => r.name).filter((n) => typeof n === 'string' && n.startsWith(MARK)).sort();
  violation('DOCUMENTS_EXACT', sameJson(docs, [`${MARK} null-stamped document`, `${MARK} null-stamped document of a null-stamped employee`]), `documents: ${JSON.stringify(docs)}`);
});

// PR-03 (a): the report callers as JwtStrategy builds them (role = the role
// name in the selected tenant; agencyIsSystem = platform authority).
const CALLERS = {
  HR_A1: { id: ids.U_A_HR, tenantId: ids.T_A, agencyId: ids.AG_A1, role: 'HR Manager', agencyIsSystem: false },
  RO_A2: { id: ids.U_A_AGENCY_RO, tenantId: ids.T_A, agencyId: ids.AG_A2, role: 'Read Only', agencyIsSystem: false },
  AM_A2: { id: ids.U_A_AGENCY, tenantId: ids.T_A, agencyId: ids.AG_A2, role: 'Agency Manager', agencyIsSystem: false },
  AM_NOAGENCY: { id: ids.U_A_AGENCY, tenantId: ids.T_A, agencyId: null, role: 'Agency Manager', agencyIsSystem: false },
  NOAGENCY: { id: ids.U_A_SYSADMIN, tenantId: ids.T_A, agencyId: null, role: 'HR Manager', agencyIsSystem: false },
  PLATFORM: { id: ids.U_PLATFORM, tenantId: ids.T_A, agencyId: ids.AG_A1, role: 'System Admin', agencyIsSystem: true },
};
const APPLICANTS = { dataSource: 'applicants', columns: [{ columnName: 'id' }, { columnName: 'firstName' }], filters: byMark('lastName'), sorting: [] };
const ALL = (dataSource) => ({ dataSource, columns: [{ columnName: 'id' }], filters: [], sorting: [] });
const idSet = (r) => (r.out ? r.out.rows.map((x) => x.id).sort() : r.err);

secTest('D105-PR03-AGENCY-SCOPE-01', { area: 'reports', sec: ['DOC105-PR-03', 'BD-05'], title: 'safe runtime agency scope is list parity: employees = own agency + canView grants; applicants = own agency; agencies = tenant-wide for tenant-level roles, own agency for agency-bound roles (none without an agency); vehicles = tenant-wide; platform users and users without an agency are not restricted (doc 105 PR-03 (a))' }, async () => {
  const emp = async (c) => names(await run(EMPLOYEES, { safe: true, caller: c }));
  const legacyEmp = names(await run(EMPLOYEES, { safe: false }));
  need(sameJson(legacyEmp, ['PA1', 'PA2', 'PGRANT', 'PNULL']), `legacy employees: ${JSON.stringify(legacyEmp)}`);
  violation('EMPLOYEES_OWN_AGENCY_A1', sameJson(await emp(CALLERS.HR_A1), ['PA1', 'PGRANT', 'PNULL']), `HR A1: ${JSON.stringify(await emp(CALLERS.HR_A1))}`);
  // A2: own agency plus PGRANT (canView). Not PA1 (canView = false), not PB1 (tenant B).
  violation('EMPLOYEES_OWN_AGENCY_PLUS_GRANTS_A2', sameJson(await emp(CALLERS.RO_A2), ['PA2', 'PGRANT']), `Read Only A2: ${JSON.stringify(await emp(CALLERS.RO_A2))}`);
  for (const k of ['PLATFORM', 'NOAGENCY']) violation('EMPLOYEES_UNRESTRICTED', sameJson(await emp(CALLERS[k]), legacyEmp), `${k}: ${JSON.stringify(await emp(CALLERS[k]))}`);

  // A joined employee source follows its primary table.
  const joined = async (first) => (await run(DOCS_OF(first), { safe: true, caller: CALLERS.RO_A2 })).out?.rows.length ?? -1;
  violation('JOINED_SOURCE_SCOPED', (await joined('PA1')) === 0 && (await joined('PGRANT')) > 0, `employees_documents for A2: PA1 ${await joined('PA1')} rows, PGRANT ${await joined('PGRANT')} rows`);

  const app = async (c) => names(await run(APPLICANTS, { safe: true, caller: c }));
  violation('APPLICANTS_OWN_AGENCY', sameJson(await app(CALLERS.HR_A1), ['QA1']) && sameJson(await app(CALLERS.RO_A2), ['QA2']), `A1: ${JSON.stringify(await app(CALLERS.HR_A1))}, A2: ${JSON.stringify(await app(CALLERS.RO_A2))}`);
  violation('APPLICANTS_UNRESTRICTED', sameJson(await app(CALLERS.PLATFORM), ['QA1', 'QA2']) && sameJson(await app(CALLERS.NOAGENCY), ['QA1', 'QA2']), `platform: ${JSON.stringify(await app(CALLERS.PLATFORM))}`);

  const legacyAgencies = idSet(await run(ALL('agencies'), { safe: false }));
  need(Array.isArray(legacyAgencies) && legacyAgencies.length >= 3, `legacy agencies: ${JSON.stringify(legacyAgencies)}`);
  const ag = async (c) => idSet(await run(ALL('agencies'), { safe: true, caller: c }));
  for (const k of ['HR_A1', 'RO_A2', 'PLATFORM']) violation('AGENCIES_TENANT_WIDE', sameJson(await ag(CALLERS[k]), legacyAgencies), `${k}: ${JSON.stringify(await ag(CALLERS[k]))}`);
  violation('AGENCIES_AGENCY_BOUND_OWN', sameJson(await ag(CALLERS.AM_A2), [ids.AG_A2]), `Agency Manager A2: ${JSON.stringify(await ag(CALLERS.AM_A2))}`);
  violation('AGENCIES_AGENCY_BOUND_NONE', sameJson(await ag(CALLERS.AM_NOAGENCY), []), `Agency Manager without agency: ${JSON.stringify(await ag(CALLERS.AM_NOAGENCY))}`);
  // A caller without a role name (none in the selected tenant, or a path that
  // does not pass it) fails closed to its own agency.
  const noRole = await ag({ ...CALLERS.HR_A1, role: undefined });
  violation('AGENCIES_NO_ROLE_FAILS_CLOSED', sameJson(noRole, [ids.AG_A1]), `HR A1 without role: ${JSON.stringify(noRole)}`);

  const legacyVehicles = idSet(await run(ALL('vehicles'), { safe: false }));
  need(Array.isArray(legacyVehicles) && legacyVehicles.includes(p2id('RPS105-VH-A1')), `legacy vehicles: ${JSON.stringify(legacyVehicles)}`);
  const vh = idSet(await run(ALL('vehicles'), { safe: true, caller: CALLERS.RO_A2 }));
  violation('VEHICLES_TENANT_WIDE', sameJson(vh, legacyVehicles), `Read Only A2: ${JSON.stringify(vh)}, legacy: ${JSON.stringify(legacyVehicles)}`);
});

secTest('D105-PR03-LIST-PARITY-01', { area: 'reports', sec: ['DOC105-PR-03', 'BD-05'], title: 'for the same users, the safe runtime report returns exactly the rows of the employees, applicants, agencies and vehicles list endpoints (restricted to the rows of tenant A the legacy report returns): never a row the list hides, never fewer (doc 105 PR-03 (a))' }, async (ctx) => {
  const LISTS = [
    { key: 'employees', path: (p) => `/employees?search=${MARK}&limit=100${p}`, report: EMPLOYEES },
    { key: 'applicants', path: (p) => `/applicants?search=${MARK}&limit=100${p}`, report: APPLICANTS },
    { key: 'agencies', path: (p) => `/agencies?limit=100${p}`, report: ALL('agencies') },
    { key: 'vehicles', path: (p) => `/vehicles?limit=200${p}`, report: ALL('vehicles') },
  ];
  const USERS = [['U_A_HR', 'HR_A1'], ['U_A_AGENCY_RO', 'RO_A2'], ['U_A_AGENCY', 'AM_A2'], ['U_PLATFORM', 'PLATFORM']];
  let compared = 0;
  const skipped = [];
  for (const l of LISTS) {
    // The rows of tenant A, as the legacy engine attributes them, without
    // an agency restriction. Tenant attribution is PR-02's subject; the
    // comparison here is about the agency restriction only.
    const universe = idSet(await run(l.report, { safe: false }));
    need(Array.isArray(universe), `${l.key} legacy: ${JSON.stringify(universe)}`);
    for (const [label, callerKey] of USERS) {
      // The vehicles list follows the SELECTED tenant, not ?tenantId=, and the
      // fixture platform user has no tenant-A membership to switch to: that
      // pair is a tenant-selection matter, not an agency restriction. The
      // platform user's agency scope is compared on the three other lists.
      if (label === 'U_PLATFORM' && l.key === 'vehicles') { skipped.push('vehicles/U_PLATFORM:selected-tenant'); continue; }
      const token = await tokenFor(label);
      const res = await api('GET', l.path(label === 'U_PLATFORM' ? `&tenantId=${ids.T_A}` : ''), { token });
      if (res.status === 401 || res.status === 403) { skipped.push(`${l.key}/${label}:${res.status}`); continue; }
      need(res.status === 200, `${l.key} list for ${label}: HTTP ${res.status}`);
      const list = listOf(res).map((x) => x.id).filter((id) => universe.includes(id)).sort();
      const report = idSet(await run(l.report, { safe: true, caller: CALLERS[callerKey] }));
      violation('REPORT_EQUALS_LIST', sameJson(report, list), `${l.key} for ${label}: report ${JSON.stringify(report)}, list ${JSON.stringify(list)}`);
      compared += 1;
    }
  }
  need(compared >= 10, `only ${compared} list/report pairs compared (skipped ${skipped.join(', ')})`);
  ctx.note(`compared ${compared} list/report pairs; skipped (403 = the list refuses the user): ${skipped.join(', ') || 'none'}`);
});

secTest('D105-PR04-UNKNOWN-COLUMN-01', { area: 'reports', sec: ['DOC105-PR-04'], title: 'safe runtime: a stored agencies report with contactPerson runs and returns the same values as the legacy engine; a stored column the source does not know is refused with 400 REPORT.COLUMN_UNKNOWN, not a 500 (doc 105 PR-04 (a))' }, async () => {
  const contact = { dataSource: 'agencies', columns: [{ columnName: 'name' }, { columnName: 'contactPerson' }], filters: [{ fieldName: 'name', operator: 'like', value: MARK, valueType: 'string' }], sorting: [{ columnName: 'name', direction: 'ASC' }] };
  const legacy = await run(contact, { safe: false });
  const safe = await run(contact, { safe: true });
  need(legacy.out && legacy.out.rows.length === 1, `legacy contact report: ${JSON.stringify(legacy.err ?? legacy.out?.rows)}`);
  violation('CONTACT_RUNS', !!safe.out, `safe contact report: ${JSON.stringify(safe.err)}`);
  violation('CONTACT_COLUMNS', safe.out.columns.map((c) => c.key).join(',') === 'name,contactPerson', `safe columns ${safe.out.columns.map((c) => c.key).join(',')}`);
  violation('CONTACT_VALUES', JSON.stringify(safe.out.rows) === JSON.stringify(legacy.out.rows), `safe ${JSON.stringify(safe.out.rows)} vs legacy ${JSON.stringify(legacy.out.rows)}`);
  const bogus = { dataSource: 'employees', columns: [{ columnName: 'firstName' }, { columnName: 'noSuchColumn' }], filters: byMark('lastName'), sorting: [] };
  const r = await run(bogus, { safe: true });
  violation('UNKNOWN_COLUMN_400', !r.out && r.err.status === 400 && r.err.code === 'REPORT.COLUMN_UNKNOWN', `safe unknown column: ${JSON.stringify(r.err ?? 'ran')}`);
  // A bare column name (no object) is checked the same way.
  const bare = await run({ ...bogus, columns: ['firstName', 'noSuchColumn'] }, { safe: true });
  violation('UNKNOWN_BARE_COLUMN_400', !bare.out && bare.err.status === 400 && bare.err.code === 'REPORT.COLUMN_UNKNOWN', `safe unknown bare column: ${JSON.stringify(bare.err ?? 'ran')}`);
});

secTest('D105-PR05-COLUMN-HEADINGS-01', { area: 'reports', sec: ['DOC105-PR-05'], title: 'safe runtime: a column heading is the stored displayName when it has one (as in the legacy engine), else the registry label; the Excel export prints that heading (doc 105 PR-05 (a))' }, async () => {
  const report = { dataSource: 'employees', columns: [
    { columnName: 'firstName', displayName: 'Given name (custom)' },
    { columnName: 'lastName' },
    { columnName: 'email', displayName: '   ' },
  ], filters: byMark('lastName'), sorting: [] };
  const legacy = await run(report, { safe: false });
  const safe = await run(report, { safe: true });
  need(legacy.out, `legacy: ${JSON.stringify(legacy.err)}`);
  violation('RUNS', !!safe.out, `safe: ${JSON.stringify(safe.err)}`);
  const labels = safe.out.columns.map((c) => c.label);
  violation('STORED_HEADING', labels[0] === 'Given name (custom)' && labels[0] === legacy.out.columns[0].label, `safe ${JSON.stringify(labels)}, legacy ${JSON.stringify(legacy.out.columns.map((c) => c.label))}`);
  violation('REGISTRY_LABEL_FALLBACK', labels[1] === 'Last Name' && labels[2] === 'Email', `safe ${JSON.stringify(labels)}`);
  // The export path: export() passes executeReport's columns to toExcel.
  const svc = new M.ReportsService(prisma, FLAGS(true));
  const file = await svc.toExcel({ ...report, name: `${MARK} headings` }, safe.out.columns, safe.out.rows, 'en');
  const ExcelJS = backendRequire('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file.buffer);
  const cells = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? '')))));
  violation('EXPORT_HEADING', cells.includes('Given name (custom)') && !cells.includes('First Name'), `Excel cells without the stored heading: ${JSON.stringify(cells.slice(0, 12))}`);
});

// Doc 105 PR-06 (a): the response metadata carries the legacy engine's column
// types; the safe registry keeps 'uuid' and 'decimal' internally.
secTest('D105-PR06-COLUMN-TYPES-01', { area: 'reports', sec: ['DOC105-PR-06'], title: 'safe runtime: every READY source returns the same column keys and types as the legacy engine (an id is string, an amount is number), also for a report without stored columns; the safe registry still declares uuid and decimal internally (doc 105 PR-06 (a))' }, async (ctx) => {
  const ready = Object.entries(M.SOURCES).filter(([, m]) => m.status === 'READY' && m.def);
  need(ready.length >= 20, `READY sources: ${ready.length}`);
  const cols = (r) => r.out.columns.map((c) => `${c.key}:${c.type}`);
  let compared = 0, internal = 0;
  for (const [key, m] of ready) {
    const fields = Object.keys(m.def.fields);
    for (const [shape, columns] of [['all fields', fields.map((columnName) => ({ columnName }))], ['no stored columns', []]]) {
      const report = { dataSource: key, columns, filters: [], sorting: [] };
      const legacy = await run(report, { safe: false });
      const safe = await run(report, { safe: true });
      need(legacy.out, `${key} legacy: ${JSON.stringify(legacy.err)}`);
      violation('RUNS', !!safe.out, `${key} safe: ${JSON.stringify(safe.err)}`);
      const lc = cols(legacy), sc = cols(safe);
      violation('SAME_TYPES', lc.join(',') === sc.join(','), `${key} (${shape}): only legacy ${JSON.stringify(lc.filter((x) => !sc.includes(x)))}, only safe ${JSON.stringify(sc.filter((x) => !lc.includes(x)))}`);
      violation('NO_INTERNAL_TYPE', !safe.out.columns.some((c) => c.type === 'uuid' || c.type === 'decimal'), `${key} (${shape}): ${sc.filter((x) => /:(uuid|decimal)$/.test(x)).join(',')}`);
      compared += 1;
    }
    internal += Object.values(m.def.fields).filter((f) => f.type === 'uuid' || f.type === 'decimal').length;
  }
  // The registry itself is unchanged: the 25 differences of the review are
  // still declared internally (filters, SQL and values use them).
  violation('INTERNAL_TYPES_KEPT', M.SOURCES.finance.def.fields.id.type === 'uuid' && M.SOURCES.finance.def.fields.companyDisbursedAmount.type === 'decimal' && internal >= 25,
    `finance id ${M.SOURCES.finance.def.fields.id.type}, companyDisbursedAmount ${M.SOURCES.finance.def.fields.companyDisbursedAmount.type}, uuid/decimal fields ${internal}`);
  ctx.note(`compared ${compared} source/shape pairs; uuid/decimal fields still declared in the safe registry: ${internal}`);
});

// As stored: every saved column has a displayName (the exporters print it).
const FINANCE = { dataSource: 'finance', columns: [['payrollReference', 'Payroll Reference'], ['id', 'ID'], ['companyDisbursedAmount', 'Company Disbursed'], ['employeeOrAgencyPaidAmount', 'Employee/Agency Paid'], ['deductionAmount', 'Deduction Amount'], ['currency', 'Currency']].map(([columnName, displayName]) => ({ columnName, displayName })),
  filters: byMark('description'), sorting: [{ columnName: 'payrollReference', direction: 'ASC' }], name: `${MARK} finance` };
const AMOUNTS = ['companyDisbursedAmount', 'employeeOrAgencyPaidAmount', 'deductionAmount'];

secTest('D105-PR06-DECIMAL-PRECISION-01', { area: 'reports', sec: ['DOC105-PR-06'], title: 'safe runtime: amounts keep their exact stored value and precision (99999999.99, 0.01, 12345678.91, NULL) and the same JavaScript representation as in the legacy engine; ids stay the stored UUID strings; a sum of the returned amounts is exact (doc 105 PR-06 (a))' }, async (ctx) => {
  const db = await q(`SELECT "payrollReference" ref, id, "companyDisbursedAmount"::text a, "employeeOrAgencyPaidAmount"::text b, "deductionAmount"::text c FROM financial_records WHERE id = ANY($1::text[]) ORDER BY "payrollReference"`, [S.fin]);
  need(db.length === 2, `fixture finance rows: ${db.length}`);
  const legacy = await run(FINANCE, { safe: false });
  const safe = await run(FINANCE, { safe: true });
  need(legacy.out, `legacy: ${JSON.stringify(legacy.err)}`);
  violation('RUNS', !!safe.out, `safe: ${JSON.stringify(safe.err)}`);
  // Exact decimal comparison in whole cents (no floating point): the stored
  // text is '0.10', the returned Decimal prints '0.1'; both are 10 cents.
  const cents = (v) => { if (v === null || v === undefined) return null; const t = String(v); const neg = t.startsWith('-'); const [w, f = ''] = t.replace('-', '').split('.'); const c = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2)); return String(neg ? -c : c) + (f.length > 2 && /[1-9]/.test(f.slice(2)) ? '+frac' : ''); };
  const repr = (v) => (v === null || v === undefined ? null : `${v?.constructor?.name ?? typeof v}:${String(v)}`);
  const text = (v) => (v === null || v === undefined ? null : String(v));
  violation('SAME_ROWS', safe.out.rows.length === 2 && legacy.out.rows.length === 2, `rows legacy ${legacy.out.rows.length}, safe ${safe.out.rows.length}`);
  for (let i = 0; i < 2; i += 1) {
    const l = legacy.out.rows[i], s = safe.out.rows[i], d = db[i];
    violation('EXACT_VALUES', cents(s.companyDisbursedAmount) === cents(d.a) && cents(s.employeeOrAgencyPaidAmount) === cents(d.b) && cents(s.deductionAmount) === cents(d.c),
      `${d.ref}: safe ${text(s.companyDisbursedAmount)}/${text(s.employeeOrAgencyPaidAmount)}/${text(s.deductionAmount)}, stored ${d.a}/${d.b}/${d.c}`);
    for (const k of AMOUNTS) violation('SAME_REPRESENTATION', repr(l[k]) === repr(s[k]), `${d.ref} ${k}: legacy ${repr(l[k])}, safe ${repr(s[k])}`);
    violation('ID_UNCHANGED', s.id === d.id && l.id === d.id && typeof s.id === 'string', `${d.ref}: safe id ${JSON.stringify(s.id)}, stored ${d.id}`);
  }
  // A calculation on the returned values: summing exact cents from their text
  // (as a finance consumer would) gives the stored sum, 0.10 + 0.20 = 0.30.
  ctx.note(`amount representation: legacy ${repr(legacy.out.rows[0]?.companyDisbursedAmount)}, safe ${repr(safe.out.rows[0]?.companyDisbursedAmount)}; id ${typeof safe.out.rows[0]?.id}`);
  const sumSafe = safe.out.rows.reduce((t, r) => t + BigInt(cents(r.companyDisbursedAmount)) + BigInt(cents(r.employeeOrAgencyPaidAmount)), 0n);
  const sumDb = (await q(`SELECT (sum("companyDisbursedAmount") + sum("employeeOrAgencyPaidAmount"))::text s FROM financial_records WHERE id = ANY($1::text[])`, [S.fin]))[0].s;
  violation('EXACT_SUM', `${sumSafe / 100n}.${String(sumSafe % 100n).padStart(2, '0')}` === sumDb, `sum of returned amounts ${sumSafe} cents, stored sum ${sumDb}`);
});

secTest('D105-PR06-EXPORT-COMPAT-01', { area: 'reports', sec: ['DOC105-PR-06', 'DOC104-RP-D4'], title: 'safe runtime: the Excel, PDF and Word exports of a finance report (ids and amounts) are byte-for-byte the files of the legacy engine at the same instant, and the Excel amount cells are numbers equal to the stored amounts with a two-decimal format, NULL blank, ids text (doc 105 PR-06 (a), §12)' }, async (ctx) => {
  // The real export path (executeReport with the format cap, then the
  // exporter). Loading and access checks are stubbed: this test is about the
  // file, the access rules have their own tests.
  const FIXED = Date.UTC(2026, 11, 18, 12, 0, 0);
  const RealDate = globalThis.Date;
  class FixedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(FIXED); }
    static now() { return FIXED; }
  }
  const exportOf = async (safe, format) => {
    const svc = new M.ReportsService(prisma, FLAGS(safe));
    svc.loadReportRaw = async () => FINANCE;
    svc.assertReportAccessOrThrow = async () => {};
    svc.assertSourcePermitted = async () => {};
    const go = () => svc.export('rps105-finance', format, 'en', CALLER);
    globalThis.Date = FixedDate;
    try { return safe ? await M.withRequestContext({ requestId: 'rps105', tenant: TENANT_A() }, go) : await go(); } finally { globalThis.Date = RealDate; }
  };
  const sizes = [];
  for (const format of ['excel', 'pdf', 'word']) {
    const l = await exportOf(false, format);
    const s = await exportOf(true, format);
    violation('SAME_FILE', Buffer.compare(l.buffer, s.buffer) === 0 && l.mimeType === s.mimeType && l.filename === s.filename,
      `${format}: legacy ${l.buffer.length} bytes, safe ${s.buffer.length} bytes, filenames ${l.filename} / ${s.filename}`);
    sizes.push(`${format} ${s.buffer.length} B`);
    if (format === 'excel') {
      // Doc 105 §12 (Phase 1, financial export formatting): the amounts are
      // native numbers shown with two decimals, equal to the stored value;
      // NULL is an empty cell; ids and references stay text; no cell carries
      // JSON quotes. (Before §12 the cells were the quoted text "\"0.1\"".)
      const ExcelJS = backendRequire('exceljs');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(s.buffer);
      const ws = wb.worksheets[0];
      const header = ws.getRow(5).values.slice(2);
      const colOf = (label) => header.indexOf(label) + 2;
      const db = await q(`SELECT "payrollReference" ref, id, "companyDisbursedAmount"::text a, "employeeOrAgencyPaidAmount"::text b, "deductionAmount"::text c FROM financial_records WHERE id = ANY($1::text[]) ORDER BY "payrollReference"`, [S.fin]);
      need(db.length === 2, `fixture finance rows: ${db.length}`);
      const seen = [];
      db.forEach((d, i) => {
        const row = ws.getRow(6 + i);
        violation('TEXT_IDS', row.getCell(colOf('Payroll Reference')).value === d.ref && row.getCell(colOf('ID')).value === d.id, `row ${i + 1}: ${JSON.stringify(row.getCell(colOf('Payroll Reference')).value)} / ${JSON.stringify(row.getCell(colOf('ID')).value)}`);
        for (const [label, stored] of [['Company Disbursed', d.a], ['Employee/Agency Paid', d.b], ['Deduction Amount', d.c]]) {
          const cell = row.getCell(colOf(label));
          seen.push(`${label}=${JSON.stringify(cell.value)}(${cell.numFmt ?? ''})`);
          if (stored === null) { violation('NULL_IS_BLANK', cell.type === ExcelJS.ValueType.Null && cell.value === null, `${d.ref} ${label}: ${JSON.stringify(cell.value)}`); continue; }
          violation('NUMERIC_AMOUNT', cell.type === ExcelJS.ValueType.Number && typeof cell.value === 'number' && cell.numFmt === '0.00', `${d.ref} ${label}: type ${cell.type}, value ${JSON.stringify(cell.value)}, numFmt ${cell.numFmt}`);
          violation('EXACT_AMOUNT', typeof cell.value === 'number' && cell.value.toFixed(2) === stored, `${d.ref} ${label}: ${cell.value} vs stored ${stored}`);
        }
      });
      const quoted = [];
      ws.eachRow((row) => row.eachCell((cell) => { if (typeof cell.value === 'string' && cell.value.includes('"')) quoted.push(cell.value); }));
      violation('NO_QUOTED_CELLS', quoted.length === 0, `quoted cells: ${JSON.stringify(quoted)}`);
      ctx.note(`Excel amount cells: ${seen.join(', ')}`);
    }
  }
  ctx.note(`identical exports: ${sizes.join(', ')}`);
});

// Doc 105 PR-07 (a): no safe-only default sort.
const EMP_DOCS = (sorting) => ({ dataSource: 'employees_documents', columns: [{ columnName: 'empFirstName' }, { columnName: 'docName' }], filters: byMark('empLastName'), sorting });
const seq = (r) => (r.out ? r.out.rows.map((x) => `${x.empFirstName}/${x.docName ?? '-'}`) : r.err);

secTest('D105-PR07-DEFAULT-ORDER-01', { area: 'reports', sec: ['DOC105-PR-07', 'DOC104-RP-D5'], title: 'safe runtime, employees_documents: a stored report without sort keys comes back in the legacy order (createdAt DESC, then the row key); a report\'s own sort keys (one or two, ASC or DESC) are applied as in the legacy engine (doc 105 PR-07 (a))' }, async (ctx) => {
  violation('NO_DEFAULT_SORT', !M.SOURCES.employees_documents.def.defaultSort, `defaultSort ${JSON.stringify(M.SOURCES.employees_documents.def.defaultSort)}`);
  const shapes = [
    ['no sort keys', []],
    ['docName ASC', [{ columnName: 'docName', direction: 'ASC' }]],
    ['empFirstName DESC', [{ columnName: 'empFirstName', direction: 'DESC' }]],
    ['empFirstName ASC, docName DESC', [{ columnName: 'empFirstName', direction: 'ASC' }, { columnName: 'docName', direction: 'DESC' }]],
  ];
  for (const [what, sorting] of shapes) {
    const legacy = await run(EMP_DOCS(sorting), { safe: false });
    const safe = await run(EMP_DOCS(sorting), { safe: true });
    need(legacy.out, `legacy ${what}: ${JSON.stringify(legacy.err)}`);
    violation('RUNS', !!safe.out, `safe ${what}: ${JSON.stringify(safe.err)}`);
    need(legacy.out.rows.length >= 4, `${what}: ${legacy.out.rows.length} rows`);
    violation('SAME_ORDER', JSON.stringify(seq(legacy)) === JSON.stringify(seq(safe)), `${what}: legacy ${JSON.stringify(seq(legacy))}, safe ${JSON.stringify(seq(safe))}`);
    if (what === 'empFirstName DESC') {
      const names = safe.out.rows.map((x) => x.empFirstName);
      violation('EXPLICIT_SORT_APPLIED', names.every((n, i) => i === 0 || names[i - 1] >= n), `safe ${JSON.stringify(names)}`);
    }
  }
  // The fallback is the legacy one, read from the employees' own createdAt.
  const created = await q(`SELECT "firstName" n FROM employees WHERE id = ANY($1::text[]) ORDER BY "createdAt" DESC, id DESC`, [S.emp]);
  const firstSeen = [...new Set(seq(await run(EMP_DOCS([]), { safe: true })).map((x) => x.split('/')[0]))];
  violation('FALLBACK_IS_CREATED_DESC', JSON.stringify(firstSeen) === JSON.stringify(created.map((r) => r.n).filter((n) => firstSeen.includes(n))), `safe employee order ${JSON.stringify(firstSeen)}, createdAt DESC ${JSON.stringify(created.map((r) => r.n))}`);
  ctx.note(`unsorted order: ${JSON.stringify(seq(await run(EMP_DOCS([]), { safe: true })))}`);
});
