// Phase 2 Package A — functional acceptance tests.
//   TW-001 document search (BD-15, BD-16)
//   TW-014 full-name employee / applicant search (BD-16, BD-29)
//
// Synthetic people with invented names are added to the fixture tenants
// (lib/phase2.mjs). Every search test checks the positive result AND that
// the search never widens the authorized scope (foreign tenant, deleted
// owner, agency visibility, revoked membership).
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { noForeignData } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, login } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';
import { p2id, docTypes, employee, applicant, document, responseTotal, codeOf, cloneRow } from '../lib/phase2.mjs';

after(closeDb);

const P = {}; // ids of the synthetic rows
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const t = await docTypes();
    P.TX = t.X; P.TY = t.Y;
    // Tenant A people (distinctive invented surnames)
    P.E1 = await employee('S_E1', { tenant: 'A', agency: 'AG_A1', firstName: 'Quinlan', lastName: 'Vermeer', status: 'ACTIVE' });
    P.E2 = await employee('S_E2', { tenant: 'A', agency: 'AG_A1', firstName: 'Quinlan', lastName: 'Ostrava', status: 'ON_LEAVE' });
    P.E3 = await employee('S_E3', { tenant: 'A', agency: 'AG_A1', firstName: 'Quinlan', lastName: 'Lorrimer', status: 'ACTIVE', extra: { licenseNumber: 'P2-DL-0003', licenseCategory: 'C' } });
    P.E_DEL = await employee('S_E_DEL', { tenant: 'A', agency: 'AG_A1', firstName: 'Quinlan', lastName: 'Deleteson', deleted: true });
    P.LEAD = await applicant('S_LEAD', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Quinlan', lastName: 'Applebridge' });
    P.CAND = await applicant('S_CAND', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Quinlan', middleName: 'Maris', lastName: 'Candlewood' });
    // Tenant B
    P.EB = await employee('S_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Quinlan', lastName: 'Bforeign' });
    // Documents: 35 of type X + 1 of type Y for E1 (spans two pages of 30);
    // 5 of the type-X documents are VERIFIED.
    P.E1_DOCS = [];
    for (let i = 1; i <= 35; i++) {
      P.E1_DOCS.push(await document(`S_D_E1_${i}`, { tenant: 'A', ownerId: P.E1, typeId: P.TX, status: i <= 5 ? 'VERIFIED' : 'PENDING' }));
    }
    P.E1_DOC_Y = await document('S_D_E1_Y', { tenant: 'A', ownerId: P.E1, typeId: P.TY });
    P.LEAD_DOC = await document('S_D_LEAD', { tenant: 'A', ownerId: P.LEAD, ownerType: 'APPLICANT', typeId: P.TX });
    P.CAND_DOC = await document('S_D_CAND', { tenant: 'A', ownerId: P.CAND, ownerType: 'APPLICANT', typeId: P.TX });
    P.DEL_DOC = await document('S_D_DEL', { tenant: 'A', ownerId: P.E_DEL, typeId: P.TX });
    P.EB_DOC = await document('S_D_EB', { tenant: 'B', ownerId: P.EB, typeId: P.TX });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const docs = (query, token) => api('GET', `/documents?${query}`, { token });
const kpis = (query, token) => api('GET', `/documents/kpis?${query}`, { token });
const idSet = (r) => new Set(listOf(r).map((d) => d.id));
const enc = encodeURIComponent;
async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
const E1_ALL = () => new Set([...P.E1_DOCS, P.E1_DOC_Y]);
function sameSet(got, want, what) {
  const missing = [...want].filter((x) => !got.has(x));
  const extra = [...got].filter((x) => !want.has(x));
  assert.ok(missing.length === 0 && extra.length === 0, `${what}: missing ${missing.length}, unexpected ${extra.length}`);
}

// ── TW-001 document search ─────────────────────────────────────────────────

secTest('FN-DOCSRCH-FIRSTNAME-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'document search by owner first name finds employee, applicant and candidate documents' }, async () => {
  const r = await docs(`search=Quinlan&limit=100`, await A());
  assertOk(r, 'GET /documents?search=Quinlan');
  const got = idSet(r);
  for (const id of [...E1_ALL(), P.LEAD_DOC, P.CAND_DOC]) assert.ok(got.has(id), 'a matching owner document is missing');
  assert.equal(responseTotal(r), 38, 'total = 36 (employee) + lead + candidate');
});

secTest('FN-DOCSRCH-SURNAME-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'document search by owner surname' }, async () => {
  const r = await docs(`search=Vermeer&limit=100`, await A());
  assertOk(r, 'GET /documents?search=Vermeer');
  sameSet(idSet(r), E1_ALL(), 'surname search');
  assert.equal(responseTotal(r), 36);
});

secTest('FN-DOCSRCH-FULLNAME-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'document search by owner full name, in either word order' }, async () => {
  for (const term of ['Quinlan Vermeer', 'Vermeer Quinlan', 'quin verm']) {
    const r = await docs(`search=${enc(term)}&limit=100`, await A());
    assertOk(r, `GET /documents?search=${term}`);
    sameSet(idSet(r), E1_ALL(), `full-name search "${term}"`);
  }
});

secTest('FN-DOCSRCH-CANDIDATE-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'document search by candidate full name (incl. middle name)' }, async () => {
  for (const term of ['Quinlan Candlewood', 'Quinlan Maris Candlewood']) {
    const r = await docs(`search=${enc(term)}&limit=100`, await A());
    assertOk(r, `GET /documents?search=${term}`);
    sameSet(idSet(r), new Set([P.CAND_DOC]), `candidate search "${term}"`);
  }
});

secTest('FN-DOCSRCH-APPLICANT-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'document search by applicant full name' }, async () => {
  const r = await docs(`search=${enc('Quinlan Applebridge')}&limit=100`, await A());
  assertOk(r, 'GET /documents?search=Quinlan Applebridge');
  sameSet(idSet(r), new Set([P.LEAD_DOC]), 'applicant search');
});

secTest('FN-DOCSRCH-CASE-01', { area: 'documents', sec: ['TW-001', 'BD-16'], title: 'document search is case-insensitive' }, async () => {
  const r = await docs(`search=${enc('qUINLAN vERMEER')}&limit=100`, await A());
  assertOk(r, 'GET /documents (mixed case)');
  sameSet(idSet(r), E1_ALL(), 'mixed-case search');
});

secTest('FN-DOCSRCH-WHITESPACE-01', { area: 'documents', sec: ['TW-001', 'BD-16'], title: 'leading, trailing and repeated whitespace is normalised' }, async () => {
  const r = await docs(`search=${enc('   Quinlan     Vermeer  ')}&limit=100`, await A());
  assertOk(r, 'GET /documents (whitespace)');
  sameSet(idSet(r), E1_ALL(), 'whitespace search');
  const blank = await docs(`search=${enc('    ')}&limit=1`, await A());
  assertOk(blank, 'GET /documents (blank search)');
  const all = await docs('limit=1', await A());
  assert.equal(responseTotal(blank), responseTotal(all), 'a whitespace-only search must behave as no search');
});

secTest('FN-DOCSRCH-TYPE-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'owner-name search keeps working with a document type selected' }, async () => {
  const x = await docs(`search=Vermeer&documentTypeId=${P.TX}&limit=100`, await A());
  assertOk(x, 'search + type X');
  sameSet(idSet(x), new Set(P.E1_DOCS), 'search + type X');
  const y = await docs(`search=Vermeer&documentTypeId=${P.TY}&limit=100`, await A());
  assertOk(y, 'search + type Y');
  sameSet(idSet(y), new Set([P.E1_DOC_Y]), 'search + type Y');
});

secTest('FN-DOCSRCH-COMBINED-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'search AND entity type AND status AND compliance' }, async () => {
  const v = await docs(`search=Quinlan&entityType=EMPLOYEE&status=VERIFIED&limit=100`, await A());
  assertOk(v, 'search + EMPLOYEE + VERIFIED');
  sameSet(idSet(v), new Set(P.E1_DOCS.slice(0, 5)), 'search + entity + status');
  // Phase 2 Package D (BD-17): Applicant = applicants not classified as
  // candidates; Candidate = tier CANDIDATE. Together they cover the same
  // owners the former APPLICANT filter covered.
  const app = await docs(`search=Quinlan&entityType=APPLICANT&limit=100`, await A());
  assertOk(app, 'search + APPLICANT');
  sameSet(idSet(app), new Set([P.LEAD_DOC]), 'search + APPLICANT (leads only, BD-17)');
  const cand = await docs(`search=Quinlan&entityType=CANDIDATE&limit=100`, await A());
  assertOk(cand, 'search + CANDIDATE');
  sameSet(idSet(cand), new Set([P.CAND_DOC]), 'search + CANDIDATE (BD-17)');
  const comp = await docs(`search=Vermeer&compliance=COMPLIANT&limit=100`, await A());
  assertOk(comp, 'search + compliance (server-side)');
  sameSet(idSet(comp), new Set(P.E1_DOCS.slice(0, 5)), 'search + compliance');
  const bad = await docs('entityType=NOT_A_TYPE', await A());
  assert.equal(bad.status, 400, `invalid entityType must be a validation error, got ${bad.status}`);
});

secTest('FN-DOCSRCH-PAGES-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'search results span pages; filtering happens before pagination' }, async () => {
  const p1 = await docs(`search=Vermeer&limit=30&page=1`, await A());
  const p2 = await docs(`search=Vermeer&limit=30&page=2`, await A());
  assertOk(p1, 'page 1'); assertOk(p2, 'page 2');
  assert.equal(listOf(p1).length, 30); assert.equal(listOf(p2).length, 6);
  assert.equal(responseTotal(p1), 36); assert.equal(responseTotal(p2), 36);
  const union = new Set([...idSet(p1), ...idSet(p2)]);
  sameSet(union, E1_ALL(), 'pages 1 + 2');
  // Owner search (separate input, now server-side) also spans pages and matches the person number.
  const o = await docs(`ownerSearch=${enc('P2-S_E1')}&limit=30&page=2`, await A());
  assertOk(o, 'ownerSearch by person number, page 2');
  assert.equal(responseTotal(o), 36, 'owner search by employee number spans all pages');
});

secTest('FN-DOCSRCH-DELETED-OWNER-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'documents of a soft-deleted owner are excluded (search, owner search, list)' }, async () => {
  for (const query of ['search=Deleteson', `search=${enc('Quinlan Deleteson')}`, 'ownerSearch=Deleteson']) {
    const r = await docs(`${query}&limit=100`, await A());
    assertOk(r, `GET /documents?${query}`);
    assert.ok(!idSet(r).has(P.DEL_DOC), `${query}: document of a deleted owner returned`);
  }
  const byName = await docs(`search=${enc('P2DOC S_D_DEL')}&limit=100`, await A());
  assertOk(byName, 'search by the document name of a deleted owner');
  assert.ok(!idSet(byName).has(P.DEL_DOC), 'document of a deleted owner returned via its own name');
});

secTest('FN-DOCSRCH-CROSS-01', { area: 'documents', sec: ['TW-001', 'SEC-03'], title: 'a name search never returns foreign-tenant documents; the owner tenant sees them' }, async () => {
  const a = await docs('search=Bforeign&limit=100', await A());
  assertOk(a, 'tenant A searches a tenant-B name');
  violation('NO_FOREIGN_DATA', !idSet(a).has(P.EB_DOC) && responseTotal(a) === 0, 'tenant-B document matched by a tenant-A name search');
  const all = await docs('search=Quinlan&limit=200', await A());
  violation('NO_FOREIGN_DATA', !idSet(all).has(P.EB_DOC), 'tenant-B document in a tenant-A search');
  noForeignData(all, ['D_B1'], 'search=Quinlan as tenant A');
  const b = await docs('search=Bforeign&limit=100', await tokenFor('U_B_HR'));
  assertOk(b, 'tenant B searches its own employee (positive control)');
  assert.ok(idSet(b).has(P.EB_DOC), 'tenant B cannot find its own document');
});

secTest('FN-DOCSRCH-ALLTENANTS-01', { area: 'documents', sec: ['TW-001', 'BD-05'], title: '"All authorized tenants" search spans exactly the authorized tenants' }, async () => {
  const multi = await docs('search=Quinlan&limit=200&tenantScope=all', await sessionToken('U_MULTI'));
  assertOk(multi, 'U_MULTI aggregate search');
  const got = idSet(multi);
  assert.ok(got.has(P.EB_DOC) && got.has(P.E1_DOCS[0]), 'aggregate search must include tenant A and tenant B matches');
  violation('NO_FOREIGN_DATA', !got.has(P.DEL_DOC), 'deleted-owner document in the aggregate search');
  const single = await docs('search=Quinlan&limit=200&tenantScope=all', await A());
  assertOk(single, 'single-tenant user aggregate search');
  violation('NO_FOREIGN_DATA', !idSet(single).has(P.EB_DOC), '"All tenants" widened a single-tenant user to tenant B');
});

secTest('FN-DOCSRCH-KPI-01', { area: 'documents', sec: ['TW-001', 'BD-15'], title: 'list total and KPI total agree for the same search and filters' }, async () => {
  for (const query of ['search=Vermeer', `search=Vermeer&documentTypeId=${P.TX}`, 'search=Quinlan&entityType=APPLICANT', 'ownerSearch=Vermeer']) {
    const [l, k] = await Promise.all([docs(`${query}&limit=1`, await A()), kpis(query, await A())]);
    assertOk(l, `list ${query}`); assertOk(k, `kpis ${query}`);
    const kt = (k.body?.data ?? k.body)?.total;
    assert.equal(kt, responseTotal(l), `${query}: KPI total ${kt} vs list total ${responseTotal(l)}`);
  }
  const k = await kpis('search=Vermeer', await A());
  const body = k.body?.data ?? k.body;
  assert.equal(body.pending, 31, 'pending tile follows the search');
});

// ── TW-014 employee / applicant search ─────────────────────────────────────

const emps = (query, token) => api('GET', `/employees?${query}`, { token });

secTest('FN-EMPSRCH-FIELDS-01', { area: 'employees', sec: ['TW-014', 'BD-29'], title: 'employee search: first name, surname, full name (any order), partial, number, e-mail, licence' }, async () => {
  const cases = [
    ['Quinlan', [P.E1, P.E2, P.E3]], ['Vermeer', [P.E1]], ['Quinlan Vermeer', [P.E1]], ['vermeer quinlan', [P.E1]],
    ['quin verm', [P.E1]], ['  Quinlan   Ostrava ', [P.E2]], ['P2-S_E3', [P.E3]], ['s.e1@phase2', [P.E1]], ['P2-DL-0003', [P.E3]],
  ];
  for (const [term, want] of cases) {
    const r = await emps(`search=${enc(term)}&limit=100`, await A());
    assertOk(r, `GET /employees?search=${term}`);
    sameSet(idSet(r), new Set(want), `employee search "${term}"`);
  }
  const legacy = await emps(`search=${enc('SECFIX-DL-A2')}&limit=100`, await A());
  assertOk(legacy, 'pre-existing licence-number search');
  assert.ok(idSet(legacy).has(ids.E_A2), 'pre-existing search field (licence number) must keep working');
});

secTest('FN-EMPSRCH-COMBINED-01', { area: 'employees', sec: ['TW-014', 'BD-29'], title: 'employee search AND status, drivers-only and pagination' }, async () => {
  const active = await emps('search=Quinlan&status=ACTIVE&limit=100', await A());
  assertOk(active, 'search + ACTIVE');
  sameSet(idSet(active), new Set([P.E1, P.E3]), 'search + ACTIVE');
  const leave = await emps('search=Quinlan&status=ON_LEAVE&limit=100', await A());
  sameSet(idSet(leave), new Set([P.E2]), 'search + ON_LEAVE');
  const drivers = await emps('search=Quinlan&driversOnly=true&limit=100', await A());
  assertOk(drivers, 'search + driversOnly');
  sameSet(idSet(drivers), new Set([P.E3]), 'search + driversOnly');
  const p1 = await emps('search=Quinlan&limit=2&page=1&sortBy=lastName&sortOrder=asc', await A());
  const p2 = await emps('search=Quinlan&limit=2&page=2&sortBy=lastName&sortOrder=asc', await A());
  assert.equal(responseTotal(p1), 3); assert.equal(listOf(p2).length, 1);
  sameSet(new Set([...idSet(p1), ...idSet(p2)]), new Set([P.E1, P.E2, P.E3]), 'employee search pages');
});

secTest('FN-EMPSRCH-SCOPE-01', { area: 'employees', sec: ['TW-014', 'SEC-04'], title: 'employee search never widens tenant, deleted, agency-grant or membership scope' }, async () => {
  const a = await emps('search=Quinlan&limit=100', await A());
  violation('NO_FOREIGN_DATA', !idSet(a).has(P.EB) && !idSet(a).has(P.E_DEL), 'search returned a tenant-B or deleted employee');
  const bName = await emps('search=Bforeign&limit=100', await A());
  assertOk(bName, 'tenant A searches a tenant-B name');
  violation('NO_FOREIGN_DATA', responseTotal(bName) === 0, 'tenant-B employee found by name from tenant A');
  const b = await emps('search=Bforeign&limit=100', await tokenFor('U_B_HR'));
  assert.ok(idSet(b).has(P.EB), 'tenant B cannot find its own employee (positive control)');
  // Partner agency (external actor): only its own agency's employees and explicit grants.
  const ag = await emps('search=Quinlan&limit=100', await tokenFor('U_A_AGENCY_RO')); // BD-07: partner agency through a listed role
  assertOk(ag, 'partner agency search');
  violation('NO_FOREIGN_DATA', idSet(ag).size === 0, 'partner agency found ungranted employees by searching');
  await cloneRow('employee_agency_access', ids.EAA_A4_A2, { id: p2id('S_EAA_E2'), employeeId: P.E2, agencyId: ids.AG_A2, canView: true, canEdit: false });
  const ag2 = await emps('search=Quinlan&limit=100', await tokenFor('U_A_AGENCY_RO'));
  sameSet(idSet(ag2), new Set([P.E2]), 'partner agency search after an explicit view grant');
  // Removed membership in B: a search cannot reach tenant B.
  const nm = await emps('search=Bforeign&limit=100&tenantScope=all', await sessionToken('U_A_NOMEMBER'));
  assertOk(nm, 'U_A_NOMEMBER aggregate search');
  violation('NO_FOREIGN_DATA', !idSet(nm).has(P.EB), 'a REMOVED membership still reaches tenant B through search');
});

secTest('FN-EMPSRCH-MULTI-01', { area: 'employees', sec: ['TW-014', 'BD-05'], title: 'multi-tenant user: search spans the authorized tenants with the role held there' }, async () => {
  const m = await emps('search=Quinlan&limit=100&tenantScope=all', await sessionToken('U_MULTI'));
  assertOk(m, 'U_MULTI aggregate employee search');
  assert.ok(idSet(m).has(P.E1), 'tenant A match missing');
  // U_MULTI's home agency AG_A1 has no grant to tenant-B employees: the agency visibility still applies per tenant.
  noForeignData(m, ['E_C1'], 'U_MULTI aggregate search');
  const d = await emps('search=Quinlan&limit=100&tenantScope=all', await sessionToken('U_DIFFROLE'));
  assertOk(d, 'U_DIFFROLE (HR in A, Read Only in B) aggregate search');
  assert.ok(idSet(d).has(P.E1), 'tenant A match missing for U_DIFFROLE');
  violation('NO_FOREIGN_DATA', !idSet(d).has(P.E_DEL), 'deleted employee in aggregate search');
});

secTest('FN-APPSRCH-FULLNAME-01', { area: 'applicants', sec: ['TW-014', 'BD-16'], title: 'applicant / candidate search: full name with middle name, whitespace, identifiers; tier kept' }, async () => {
  const cand = await api('GET', `/applicants?tier=CANDIDATE&search=${enc('  quinlan   CANDLEWOOD ')}&limit=100`, { token: await A() });
  assertOk(cand, 'candidate full-name search');
  sameSet(idSet(cand), new Set([P.CAND]), 'candidate search');
  const mid = await api('GET', `/applicants?tier=CANDIDATE&search=${enc('Maris Candlewood')}&limit=100`, { token: await A() });
  sameSet(idSet(mid), new Set([P.CAND]), 'middle-name search');
  const lead = await api('GET', `/applicants?tier=LEAD&search=${enc('Quinlan Applebridge')}&limit=100`, { token: await A() });
  sameSet(idSet(lead), new Set([P.LEAD]), 'lead search');
  const wrongTier = await api('GET', `/applicants?tier=LEAD&search=${enc('Quinlan Candlewood')}&limit=100`, { token: await A() });
  assert.equal(responseTotal(wrongTier), 0, 'search must not override the tier filter');
  const num = await api('GET', `/applicants?search=${enc('P2C-S_CAND')}&limit=100`, { token: await A() });
  assert.ok(idSet(num).has(P.CAND), 'candidate number search');
});
