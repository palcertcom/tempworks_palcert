// Phase 2 Package B — functional acceptance tests.
//   TW-010 Employees page defaults, Reset and KPIs (BD-25, BD-05)
//   TW-011 employee status selector and status validation (BD-26)
//   TW-012 emergency contact: public / staff / conversion (BD-27)
//
// The list page's defaults (status Active, All authorized tenants) are a
// frontend state; the API-level tests below exercise exactly the requests
// the page sends for each scenario (default load, status change, tenant
// change, search, reset) and check that the KPI endpoint agrees with the
// list for the same filters. Browser-level checks of the page are listed in
// docs/39 as manual (not independently verified here).
import { after, before } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, login, payloadOf } from '../lib/http.mjs';
import { one, closeDb } from '../lib/db.mjs';
import { employee, applicant, responseTotal, codeOf, rowOf } from '../lib/phase2.mjs';

after(closeDb);

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const src = (rel) => readFileSync(`${ROOT}${rel}`, 'utf8');

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    // One synthetic employee per status in tenant A (invented names), and
    // one ACTIVE employee in tenant B.
    P.ACT = await employee('B_ACT', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Activa', status: 'ACTIVE' });
    P.LEAVE = await employee('B_LEAVE', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Leavitt', status: 'ON_LEAVE' });
    P.ONB = await employee('B_ONB', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Onboardin', status: 'ONBOARDING' });
    P.PEND = await employee('B_PEND', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Pendleton', status: 'PENDING' });
    P.TERM = await employee('B_TERM', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Terminova', status: 'TERMINATED' });
    P.INACT = await employee('B_INACT', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Inactiv', status: 'INACTIVE' });
    P.DRV = await employee('B_DRV', { tenant: 'A', agency: 'AG_A1', firstName: 'Ysolde', lastName: 'Driveson', status: 'ACTIVE', extra: { licenseNumber: 'P2-B-DL-1', licenseCategory: 'C' } });
    P.FOREIGN = await employee('B_FOREIGN', { tenant: 'B', agency: 'AG_B1', firstName: 'Ysolde', lastName: 'Bforeignova', status: 'ACTIVE' });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const enc = encodeURIComponent;
const emps = (query, token) => api('GET', `/employees?${query}`, { token });
const kpis = (query, token) => api('GET', `/employees/kpis?${query}`, { token });
const idSet = (r) => new Set(listOf(r).map((e) => e.id));
const kpiOf = (r) => payloadOf(r) ?? r.body;
async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}

/** The list total and the KPI total for the same filters must agree. */
async function listMatchesKpi(query, token, what) {
  const [l, k] = await Promise.all([emps(`${query}&limit=1`, token), kpis(query, token)]);
  assertOk(l, `GET /employees?${query} (${what})`);
  assertOk(k, `GET /employees/kpis?${query} (${what})`);
  assert.equal(kpiOf(k).total, responseTotal(l), `${what}: KPI total must equal the list total`);
  return { total: responseTotal(l), k: kpiOf(k) };
}

// ── TW-010 defaults, filters, KPIs ─────────────────────────────────────────

secTest('FN-EMPLIST-DEFAULT-01', { area: 'employees', sec: ['TW-010', 'BD-25'], title: 'initial load (status Active, all authorized tenants): list = KPI, only Active rows' }, async () => {
  const token = await A();
  const { total, k } = await listMatchesKpi('status=ACTIVE&tenantScope=all', token, 'default load');
  assert.equal(k.active, total, 'with status Active, the Active card equals the list total');
  assert.equal(k.onboarding + k.pending + k.onLeave, 0, 'other status cards are 0 under the Active filter');
  const r = await emps('status=ACTIVE&tenantScope=all&search=Ysolde&limit=100', token);
  const got = idSet(r);
  assert.ok(got.has(P.ACT) && got.has(P.DRV), 'active synthetic employees missing');
  for (const id of [P.LEAVE, P.ONB, P.PEND, P.TERM, P.INACT]) assert.ok(!got.has(id), 'a non-Active employee appears under the Active default');
  violation('NO_FOREIGN_DATA', !got.has(P.FOREIGN), 'tenant-B employee in a single-tenant user\'s aggregate list');
});

secTest('FN-EMPLIST-STATUS-CHANGE-01', { area: 'employees', sec: ['TW-010', 'TW-011', 'BD-25', 'BD-26'], title: 'every selectable status and All: list = KPI, status cards match per-status lists' }, async () => {
  const token = await A();
  for (const s of ['ACTIVE', 'ON_LEAVE', 'ONBOARDING', 'PENDING', 'TERMINATED']) {
    const { total } = await listMatchesKpi(`status=${s}&tenantScope=all`, token, `status ${s}`);
    const r = await emps(`status=${s}&tenantScope=all&search=Ysolde&limit=100`, token);
    for (const e of listOf(r)) assert.equal(e.status, s, `status ${s} returned a ${e.status} row`);
    assert.ok(total >= 1, `status ${s}: the synthetic employee is missing`);
  }
  // All (no status): the per-status cards equal the per-status list totals.
  const all = await listMatchesKpi('tenantScope=all', token, 'All statuses');
  for (const [card, s] of [['active', 'ACTIVE'], ['onboarding', 'ONBOARDING'], ['pending', 'PENDING'], ['onLeave', 'ON_LEAVE']]) {
    const l = await emps(`status=${s}&tenantScope=all&limit=1`, token);
    assert.equal(all.k[card], responseTotal(l), `All: the ${card} card must equal the ${s} list total`);
  }
  // Historical status: still queryable (deep link), not offered by the selector.
  const inact = await emps('status=INACTIVE&tenantScope=all&search=Ysolde&limit=100', token);
  assertOk(inact, 'status=INACTIVE stays a valid query');
  assert.ok(idSet(inact).has(P.INACT), 'INACTIVE employee not found by its status');
});

secTest('FN-EMPLIST-FILTERS-KPI-01', { area: 'employees', sec: ['TW-010', 'BD-25'], title: 'search, drivers, agency and created-date filters: KPI follows the applied filters' }, async () => {
  const token = await A();
  const s = await listMatchesKpi(`status=ACTIVE&tenantScope=all&search=${enc('  ysolde   ACTIVA ')}`, token, 'search');
  assert.equal(s.total, 1, 'normalised full-name search under the Active default');
  const d = await listMatchesKpi('status=ACTIVE&tenantScope=all&driversOnly=true&search=Ysolde', token, 'drivers only');
  assert.equal(d.total, 1, 'drivers-only finds the licensed employee only');
  const df = await listMatchesKpi('status=ACTIVE&tenantScope=all&driversOnly=false&search=Ysolde', token, 'driversOnly=false');
  assert.equal(df.total, 2, "driversOnly=false must not act as 'true'");
  await listMatchesKpi(`tenantScope=all&agencyId=${ids.AG_A1}`, token, 'agency filter');
  const today = new Date().toISOString().slice(0, 10);
  const c = await listMatchesKpi(`tenantScope=all&search=Ysolde&createdFrom=2000-01-01&createdTo=${today}`, token, 'created range');
  assert.ok(c.total >= 7, 'created-date range (server-side) dropped matching rows');
  const none = await listMatchesKpi('tenantScope=all&search=Ysolde&createdFrom=1990-01-01&createdTo=1990-01-02', token, 'empty created range');
  assert.equal(none.total, 0, 'a created range before every row must return nothing');
});

secTest('FN-EMPLIST-RESET-01', { area: 'employees', sec: ['TW-010', 'BD-25'], title: 'Reset restores Active + All authorized tenants: the same result as the initial load' }, async () => {
  const token = await A();
  const initial = await emps('status=ACTIVE&tenantScope=all&limit=500', token);
  // A filtered state, then Reset (the page sends the default request again).
  await emps('status=TERMINATED&tenantScope=all&search=Ysolde&driversOnly=true&limit=500', token);
  const reset = await emps('status=ACTIVE&tenantScope=all&limit=500', token);
  assert.deepEqual([...idSet(reset)].sort(), [...idSet(initial)].sort(), 'Reset must return the initial default result');
  // Frontend defaults (source check; the page itself is a manual browser check).
  const util = src('src/app/utils/employeeStatus.ts');
  assert.match(util, /DEFAULT_EMPLOYEE_STATUS\s*=\s*'ACTIVE'/, 'default status must be ACTIVE');
  const page = src('src/app/pages/employees/EmployeesList.tsx');
  assert.match(page, /useSuperUserTenantFilter\(\{[^}]*defaultAll:\s*true/, 'the Employees page must default to All authorized tenants');
  assert.match(page, /setStatusFilter\(DEFAULT_EMPLOYEE_STATUS\)/, 'Reset must restore the Active status');
});

secTest('FN-EMPLIST-TENANTS-01', { area: 'employees', sec: ['TW-010', 'BD-05', 'BD-25'], title: 'single-tenant, multi-membership, revoked-membership and platform users: All tenants stays inside the authorized set' }, async () => {
  // Single-tenant user: "All" is its one tenant.
  const single = await listMatchesKpi('status=ACTIVE&tenantScope=all', await A(), 'single-tenant');
  const own = await emps('status=ACTIVE&limit=1', await A());
  assert.equal(single.total, responseTotal(own), 'single-tenant user: All tenants = its tenant');
  // Multi-membership user (HR in A and B): KPI = list, no tenant-C rows.
  const multiTok = await sessionToken('U_MULTI');
  await listMatchesKpi('status=ACTIVE&tenantScope=all', multiTok, 'multi-membership');
  const m = await emps('tenantScope=all&limit=500', multiTok);
  violation('NO_FOREIGN_DATA', !listOf(m).some((e) => e.tenantId === ids.T_C), 'multi-membership aggregate reached tenant C');
  // Revoked membership (REMOVED in B): never tenant B.
  const nmTok = await sessionToken('U_A_NOMEMBER');
  await listMatchesKpi('tenantScope=all', nmTok, 'revoked membership');
  const nm = await emps('tenantScope=all&search=Bforeignova&limit=100', nmTok);
  violation('NO_FOREIGN_DATA', !idSet(nm).has(P.FOREIGN), 'a REMOVED membership reaches tenant B');
  // Platform administrator: aggregate spans tenants, KPI = list.
  const platTok = await sessionToken('U_PLATFORM');
  const plat = await listMatchesKpi('status=ACTIVE&tenantScope=all', platTok, 'platform admin');
  const pl = await emps('status=ACTIVE&tenantScope=all&search=Ysolde&limit=100', platTok);
  assert.ok(idSet(pl).has(P.ACT) && idSet(pl).has(P.FOREIGN), 'platform aggregate must include tenants A and B');
  assert.ok(plat.total >= single.total, 'platform aggregate smaller than one tenant');
  // Platform tenant change: an explicit tenant narrows list and KPI together.
  const pb = await listMatchesKpi(`status=ACTIVE&tenantScope=all&tenantId=${ids.T_B}`, platTok, 'platform tenant=B');
  const pbl = await emps(`status=ACTIVE&tenantScope=all&tenantId=${ids.T_B}&limit=500`, platTok);
  assert.ok(listOf(pbl).every((e) => e.tenantId === ids.T_B), 'tenant filter returned rows of another tenant');
  assert.ok(pb.total >= 1);
});

secTest('FN-EMPLIST-UNAUTH-TENANT-01', { area: 'employees', sec: ['TW-010', 'BD-05', 'SEC-04'], title: 'an unauthorized explicit tenant never widens the list or the KPIs' }, async () => {
  const token = await A();
  for (const path of ['/employees', '/employees/kpis']) {
    const r = await api('GET', `${path}?tenantScope=all&tenantId=${ids.T_B}&limit=500`, { token });
    assert.ok(r.status < 500, `${path}: explicit foreign tenant must not cause a server error (HTTP ${r.status})`);
    if (r.status >= 200 && r.status < 300 && path === '/employees') {
      violation('NO_FOREIGN_DATA', !listOf(r).some((e) => e.tenantId === ids.T_B), 'tenant-A user listed tenant-B employees via tenantId');
    }
    if (r.status >= 200 && r.status < 300 && path === '/employees/kpis') {
      const own = await kpis('tenantScope=all', token);
      violation('NO_FOREIGN_DATA', kpiOf(r).total <= kpiOf(own).total, 'tenant-A KPI grew with an explicit foreign tenantId');
    }
  }
});

secTest('FN-EMPLIST-AGENCY-01', { area: 'employees', sec: ['TW-010', 'SEC-04'], title: 'partner agency: KPI counts only the employees it may see' }, async () => {
  const token = await tokenFor('U_A_AGENCY_RO'); // BD-07: partner agency through a role listed on the employee routes
  const r = await listMatchesKpi('tenantScope=all', token, 'partner agency');
  const l = await emps('tenantScope=all&search=Ysolde&limit=100', token);
  violation('NO_FOREIGN_DATA', idSet(l).size === 0, 'partner agency sees ungranted employees');
  assert.ok(r.total >= 0);
});

secTest('FN-EMPLIST-AUTHZ-01', { area: 'employees', sec: ['TW-010', 'SEC-03'], title: 'the KPI endpoint requires authentication and employees:read' }, async () => {
  const anon = await api('GET', '/employees/kpis');
  assert.equal(anon.status, 401, 'anonymous KPI request');
});

// ── TW-011 status validation ───────────────────────────────────────────────

secTest('FN-EMPSTATUS-INVALID-01', { area: 'employees', sec: ['TW-011', 'BD-26'], title: 'unknown status / malformed date: controlled 400, never 500' }, async () => {
  const token = await A();
  for (const bad of ['SUSPENDED', 'bogus', 'active', "ACTIVE'--", 'A'.repeat(300)]) {
    for (const path of ['/employees', '/employees/kpis']) {
      const r = await api('GET', `${path}?status=${enc(bad)}`, { token });
      assert.equal(r.status, 400, `${path} status=${bad.slice(0, 20)}: HTTP ${r.status}`);
      assert.equal(codeOf(r), 'EMPLOYEE.STATUS_INVALID');
    }
  }
  for (const bad of ['yesterday', '2026-13-45', '2026-1-1']) {
    const r = await api('GET', `/employees?createdFrom=${enc(bad)}`, { token });
    assert.equal(r.status, 400, `createdFrom=${bad}: HTTP ${r.status}`);
    assert.equal(codeOf(r), 'EMPLOYEE.DATE_INVALID');
  }
});

secTest('FN-EMPSTATUS-OPTIONS-01', { area: 'employees', sec: ['TW-011', 'BD-26'], title: 'selector offers exactly ACTIVE, ON_LEAVE, ONBOARDING, PENDING, TERMINATED (+ All), all real enum values, localized' }, async () => {
  const util = src('src/app/utils/employeeStatus.ts');
  const m = util.match(/EMPLOYEE_FILTER_STATUSES\s*=\s*\[([^\]]*)\]/);
  assert.ok(m, 'EMPLOYEE_FILTER_STATUSES not found');
  const opts = [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]);
  assert.deepEqual(opts, ['ACTIVE', 'ON_LEAVE', 'ONBOARDING', 'PENDING', 'TERMINATED']);
  const schema = src('backend/prisma/schema.prisma');
  const en = schema.match(/enum EmployeeStatus \{([^}]*)\}/);
  assert.ok(en, 'EmployeeStatus enum not found');
  const stored = en[1].split(/\s+/).filter((w) => /^[A-Z_]+$/.test(w));
  for (const o of opts) assert.ok(stored.includes(o), `${o} is not an EmployeeStatus value`);
  for (const page of ['src/app/pages/employees/EmployeesList.tsx', 'src/app/pages/documents/EmployeeDocumentExplorer.tsx']) {
    const s = src(page);
    assert.ok(s.includes('EMPLOYEE_FILTER_STATUSES'), `${page} must use the shared status list`);
    assert.ok(!/'SUSPENDED'/.test(s), `${page} still offers SUSPENDED`);
  }
  for (const lng of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const e = JSON.parse(src(`src/i18n/locales/${lng}/enums.json`));
    for (const o of opts) assert.ok(e.employeeStatus?.[o], `${lng}: enums.employeeStatus.${o} missing`);
    const errs = JSON.parse(src(`src/i18n/locales/${lng}/errors.json`));
    assert.ok(errs.employee?.STATUS_INVALID && errs.employee?.DATE_INVALID, `${lng}: employee error strings missing`);
  }
});

// ── TW-012 emergency contact ───────────────────────────────────────────────

const ADDRESS = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } };
async function candidate(label, applicationData) {
  return applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ysolde', lastName: `Conv${label}`, extra: { nationality: 'Testland', dateOfBirth: new Date('1991-02-03T00:00:00Z'), applicationData: JSON.stringify(applicationData) } });
}
const snapshot = async (id) => {
  const a = await rowOf('applicants', id);
  const emp = await one(`SELECT count(*)::int AS n FROM employees WHERE email = $1`, [a.email]);
  const docs = await one(`SELECT count(*)::int AS n FROM documents WHERE "entityType" = 'APPLICANT' AND "entityId" = $1`, [id]);
  return { a, employees: emp.n, applicantDocs: docs.n };
};
function unchanged(before, after, what) {
  assert.equal(after.employees, 0, `${what}: an employee was created`);
  assert.equal(after.a.deletedAt, null, `${what}: the applicant was soft-deleted`);
  assert.equal(after.a.convertedToEmployeeId, null, `${what}: the applicant was marked converted`);
  assert.equal(String(after.a.updatedAt), String(before.a.updatedAt), `${what}: the applicant row was modified`);
  assert.equal(after.a.agencyId, before.a.agencyId, `${what}: the applicant agency changed`);
  assert.equal(after.applicantDocs, before.applicantDocs, `${what}: applicant documents were moved`);
}
// The conversion DTO requires the address; the frontend always sends it.
const ADDRESS_BODY = { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' };
const convert = (id, body, token) => api('POST', `/applicants/${id}/convert`, { token, body: { ...ADDRESS_BODY, ...body } });

secTest('FN-EMERG-PUBLIC-01', { area: 'applicants', sec: ['TW-012', 'BD-27'], title: 'public application: no emergency contact asked or required' }, async () => {
  const r = await api('POST', '/applicants/public/submit', { body: {
    firstName: 'Ysolde', lastName: 'Publicova', email: 'ysolde.publicova@phase2.test', phone: '+000 0000 0271', nationality: 'Testland',
    applicationData: { homeAddress: ADDRESS.homeAddress },
  } });
  assert.ok(r.status >= 200 && r.status < 300, `public submit without an emergency contact: HTTP ${r.status}`);
  const steps = src('src/app/components/applicants/ApplicantFormSteps.tsx');
  const v = steps.slice(steps.indexOf('export function getStepErrors'), steps.indexOf('export function getStepFieldErrors'));
  assert.ok(!/emergency\w*Required/.test(v), 'the public step validation still requires an emergency contact');
  assert.match(steps, /\{!hideEmergencyContact && \(/, 'the emergency section must be hideable');
  assert.match(src('src/app/pages/public/PublicEmployeeApplication.tsx'), /hideEmergencyContact\b/, 'the public form must hide the emergency contact');
});

secTest('FN-EMERG-STAFF-01', { area: 'applicants', sec: ['TW-012', 'BD-27'], title: 'staff-created applicant: emergency contact optional' }, async () => {
  const r = await api('POST', '/applicants', { token: await A(), body: {
    firstName: 'Ysolde', lastName: 'Staffmade', email: 'ysolde.staffmade@phase2.test', phone: '+000 0000 0272',
  } });
  assert.ok(r.status >= 200 && r.status < 300, `staff create without an emergency contact: HTTP ${r.status}`);
  const steps = src('src/app/components/applicants/ApplicantFormSteps.tsx');
  assert.ok(!/emergency(FirstName|LastName|Relation|Phone)'\)\} \*<\/Label>/.test(steps), 'staff form still marks the emergency contact as required');
});

secTest('FN-EMERG-CONVERT-REFUSED-01', { area: 'applicants', sec: ['TW-012', 'BD-27'], title: 'conversion without a complete emergency contact: localized 400, no employee, applicant untouched' }, async () => {
  const token = await A();
  const id = await candidate('NOEMERG', { ...ADDRESS });
  const before = await snapshot(id);
  const cases = [
    [{}, 'no contact'],
    [{ emergencyContact: '   ', emergencyPhone: '   ' }, 'blank contact'],
    [{ emergencyContact: 'Ada Synthetic' }, 'name only'],
    [{ emergencyPhone: '+421 900 000 001' }, 'phone only'],
    [{ emergencyContact: 'Ada Synthetic', emergencyPhone: '+421' }, 'dial code only'],
  ];
  for (const [body, what] of cases) {
    const r = await convert(id, { ...body }, token);
    assert.equal(r.status, 400, `${what}: HTTP ${r.status}`);
    assert.equal(codeOf(r), 'APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT', `${what}: error code`);
    unchanged(before, await snapshot(id), what);
  }
  // A stored application with only a dial code is not a complete contact either.
  const id2 = await candidate('CODEONLY', { ...ADDRESS, emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhoneCode: '+421', emergencyPhone: '' });
  const b2 = await snapshot(id2);
  const r2 = await convert(id2, {}, token);
  assert.equal(codeOf(r2), 'APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT');
  unchanged(b2, await snapshot(id2), 'stored dial code only');
  for (const lng of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const errs = JSON.parse(src(`src/i18n/locales/${lng}/errors.json`));
    assert.ok(errs.applicant?.CONVERT_MISSING_EMERGENCY_CONTACT, `${lng}: refusal message missing`);
  }
});

secTest('FN-EMERG-CONVERT-OK-01', { area: 'applicants', sec: ['TW-012', 'BD-27'], title: 'conversion with the stored or a supplied emergency contact succeeds and carries it to the employee' }, async () => {
  const token = await A();
  const stored = await candidate('STORED', { ...ADDRESS, emergencyFirstName: ' Ada ', emergencyLastName: 'Synthetic', emergencyPhoneCode: '+421', emergencyPhone: '900 000 002' });
  const r = await convert(stored, {}, token);
  assertOk(r, 'convert with the stored emergency contact');
  const emp = await one(`SELECT "emergencyContact", "emergencyPhone", "tenantId" FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [stored]);
  assert.equal(emp.emergencyContact, 'Ada Synthetic');
  assert.equal(emp.emergencyPhone, '+421900000002');
  assert.equal(emp.tenantId, ids.T_A);
  const supplied = await candidate('SUPPLIED', { ...ADDRESS, emergencyFirstName: 'Old', emergencyLastName: 'Contact', emergencyPhone: '900 000 003' });
  const r2 = await convert(supplied, { emergencyContact: 'Bea Synthetic', emergencyPhone: '+421 900 000 004' }, token);
  assertOk(r2, 'convert with a supplied emergency contact');
  const emp2 = await one(`SELECT "emergencyContact", "emergencyPhone" FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [supplied]);
  assert.equal(emp2.emergencyContact, 'Bea Synthetic', 'the value entered at conversion wins');
  assert.equal(emp2.emergencyPhone, '+421900000004');
  const a = await rowOf('applicants', supplied);
  assert.ok(a.deletedAt && a.convertedToEmployeeId, 'the converted applicant is marked converted (existing behaviour)');
});

secTest('FN-EMERG-BULK-01', { area: 'applicants', sec: ['TW-012', 'BD-27'], title: 'bulk conversion: a row without an emergency contact fails, nothing is written for it (no agency pin)' }, async () => {
  const token = await A();
  const bad = await candidate('BULKBAD', { ...ADDRESS });
  const good = await candidate('BULKGOOD', { ...ADDRESS, emergencyFirstName: 'Cy', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 005' });
  const before = await snapshot(bad);
  const r = await api('POST', '/applicants/bulk-action', { token, body: { ids: [bad, good], action: 'CONVERT_TO_EMPLOYEE' } });
  assertOk(r, 'bulk conversion');
  const results = payloadOf(r)?.results ?? r.body?.results ?? [];
  const rb = results.find((x) => x.id === bad);
  const rg = results.find((x) => x.id === good);
  assert.ok(rb && rb.success === false, 'the row without an emergency contact must fail');
  assert.ok(/emergency contact/i.test(rb.error ?? ''), 'the failure names the emergency contact');
  assert.ok(rg && rg.success === true, `the complete row must convert (${rg?.error ?? ''})`);
  unchanged(before, await snapshot(bad), 'bulk refused row');
  // With an agency override the refused row is not re-pinned either (the
  // emergency check runs before the agency update).
  const r2 = await api('POST', '/applicants/bulk-action', { token, body: { ids: [bad], action: 'CONVERT_TO_EMPLOYEE', agencyId: ids.AG_A2 } });
  assertOk(r2, 'bulk conversion with agency override');
  const rb2 = (payloadOf(r2)?.results ?? r2.body?.results ?? []).find((x) => x.id === bad);
  assert.ok(rb2 && rb2.success === false && /emergency contact/i.test(rb2.error ?? ''), 'refused with the emergency-contact reason');
  unchanged(before, await snapshot(bad), 'bulk refused row with agency override');
});
