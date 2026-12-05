// Phase 2 Package D — functional acceptance tests.
//   TW-002 Candidate owner filter on Documents & Compliance (BD-17):
//          Applicant = applicants not classified as candidates (tier LEAD),
//          Candidate = tier CANDIDATE; server-side, consistent across list,
//          search, pagination, KPI, archive view and tenant scope.
//   TW-003 navigation context (BD-18): return to the origin page / profile /
//          tab with its search, filters and page; validated internal routes.
//   TW-004 preview while editing (BD-19): the original file next to the edit
//          form, through the authorised file route only.
//
// The navigation helper itself (validation, storage, expiry, bounds) is
// covered by selftest/navigation-context.selftest.mjs. The React wiring of
// TW-003/TW-004 is checked statically here; no browser runs in this suite.
import { after, before } from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, login, payloadOf } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';
import { docTypes, employee, applicant, document, responseTotal } from '../lib/phase2.mjs';

after(closeDb);

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const src = (f) => readFileSync(join(ROOT, f), 'utf8');
const DAY = 86_400_000;

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const t = await docTypes();
    P.TX = t.X;
    P.LEAD = await applicant('D_LEAD', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Quillonia', lastName: 'Leadwell' });
    P.LEAD2 = await applicant('D_LEAD2', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Quillonia', lastName: 'Promotable' });
    P.CAND = await applicant('D_CAND', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Quillonia', lastName: 'Candora' });
    P.CAND_DEL = await applicant('D_CAND_DEL', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Quillonia', lastName: 'Gonecand', deleted: true });
    P.CAND_B = await applicant('D_CAND_B', { tenant: 'B', agency: 'AG_B1', tier: 'CANDIDATE', firstName: 'Quillonia', lastName: 'Candorab' });
    P.EMP = await employee('D_EMP', { tenant: 'A', agency: 'AG_A1', firstName: 'Quillonia', lastName: 'Employa' });
    const a = (label, ownerId, extra = {}) => document(label, { tenant: 'A', ownerId, ownerType: 'APPLICANT', typeId: P.TX, ...extra });
    P.D_LEAD = await a('D_D_LEAD', P.LEAD, { status: 'PENDING' });
    P.D_LEAD2 = await a('D_D_LEAD2', P.LEAD2, { status: 'PENDING' });
    P.D_CAND_V = await a('D_D_CAND_V', P.CAND, { status: 'VERIFIED' });
    P.D_CAND_P = await a('D_D_CAND_P', P.CAND, { status: 'PENDING' });
    P.D_CAND_ARCH = await a('D_D_CAND_ARCH', P.CAND, { status: 'VERIFIED', extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.D_CAND_DEL = await a('D_D_CAND_DEL', P.CAND_DEL, { status: 'PENDING' });
    P.D_EMP = await document('D_D_EMP', { tenant: 'A', ownerId: P.EMP, typeId: P.TX, status: 'PENDING' });
    P.D_CAND_B = await document('D_D_CAND_B', { tenant: 'B', ownerId: P.CAND_B, ownerType: 'APPLICANT', typeId: P.TX, status: 'PENDING' });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const docs = (query, token) => api('GET', `/documents?${query}`, { token });
const kpis = (query, token) => api('GET', `/documents/kpis?${query}`, { token });
const idSet = (r) => new Set(listOf(r).map((x) => x.id));
const SEARCH = 'search=Quillonia';
async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
function sameSet(got, want, what) {
  const g = [...got].filter((x) => Object.values(P).includes(x)).sort();
  assert.deepEqual(g, [...want].sort(), what);
}

// ── TW-002 ────────────────────────────────────────────────────────────────

secTest('FN-CAND-FILTER-01', { area: 'documents', sec: ['TW-002', 'BD-17'], title: 'the Candidate filter returns exactly the documents of tier-CANDIDATE applicants' }, async () => {
  const r = await docs(`entityType=CANDIDATE&${SEARCH}&limit=100`, await A());
  assertOk(r, 'candidate filter');
  sameSet(idSet(r), [P.D_CAND_V, P.D_CAND_P], 'Candidate = active documents of candidates only (no lead, employee, archived, deleted-owner or foreign-tenant document)');
  for (const row of listOf(r)) {
    assert.equal(row.entityType, 'APPLICANT', 'no new entity type');
    assert.equal(row.ownerTier, 'CANDIDATE', 'each row reports its owner tier');
  }
});

secTest('FN-CAND-FILTER-02', { area: 'documents', sec: ['TW-002', 'BD-17'], title: 'the Applicant filter excludes candidates (applicants not classified as candidates)' }, async () => {
  const r = await docs(`entityType=APPLICANT&${SEARCH}&limit=100`, await A());
  assertOk(r, 'applicant filter');
  sameSet(idSet(r), [P.D_LEAD, P.D_LEAD2], 'Applicant = lead documents only');
  for (const row of listOf(r)) assert.notEqual(row.ownerTier, 'CANDIDATE', 'a candidate document listed under Applicant');
  const e = await docs(`entityType=EMPLOYEE&${SEARCH}&limit=100`, await A());
  sameSet(idSet(e), [P.D_EMP], 'Employee filter unchanged');
  const all = await docs(`${SEARCH}&limit=100`, await A());
  sameSet(idSet(all), [P.D_LEAD, P.D_LEAD2, P.D_CAND_V, P.D_CAND_P, P.D_EMP], 'no owner filter = all owner kinds');
});

secTest('FN-CAND-FILTER-03', { area: 'documents', sec: ['TW-002', 'TW-001'], title: 'the Candidate filter combines with search, status and document type' }, async () => {
  const tok = await A();
  sameSet(idSet(await docs(`entityType=CANDIDATE&${SEARCH}&status=PENDING&limit=100`, tok)), [P.D_CAND_P], 'candidate + pending');
  sameSet(idSet(await docs(`entityType=CANDIDATE&search=Candora&limit=100`, tok)), [P.D_CAND_V, P.D_CAND_P], 'candidate + owner surname search');
  sameSet(idSet(await docs(`entityType=CANDIDATE&search=Leadwell&limit=100`, tok)), [], 'a lead\'s name never matches under Candidate');
  sameSet(idSet(await docs(`entityType=CANDIDATE&${SEARCH}&documentTypeId=${P.TX}&limit=100`, tok)), [P.D_CAND_V, P.D_CAND_P], 'candidate + type');
});

secTest('FN-CAND-FILTER-04', { area: 'documents', sec: ['TW-002'], title: 'pagination of the Candidate filter is server-side and consistent' }, async () => {
  const tok = await A();
  const p1 = await docs(`entityType=CANDIDATE&${SEARCH}&limit=1&page=1&sortBy=createdAt&sortOrder=desc`, tok);
  const p2 = await docs(`entityType=CANDIDATE&${SEARCH}&limit=1&page=2&sortBy=createdAt&sortOrder=desc`, tok);
  const p3 = await docs(`entityType=CANDIDATE&${SEARCH}&limit=1&page=3&sortBy=createdAt&sortOrder=desc`, tok);
  assert.equal(responseTotal(p1), 2, 'total counts the whole filtered set');
  assert.equal(listOf(p1).length, 1);
  assert.equal(listOf(p2).length, 1);
  assert.equal(listOf(p3).length, 0);
  sameSet(new Set([...idSet(p1), ...idSet(p2)]), [P.D_CAND_V, P.D_CAND_P], 'pages 1+2 = the whole set, no duplicates');
});

secTest('FN-CAND-FILTER-05', { area: 'documents', sec: ['TW-002'], title: 'KPI tiles follow the Candidate / Applicant filter (KPI total = list total)' }, async () => {
  const tok = await A();
  for (const et of ['CANDIDATE', 'APPLICANT']) {
    const k = payloadOf(await kpis(`entityType=${et}&${SEARCH}`, tok)) ?? {};
    const l = await docs(`entityType=${et}&${SEARCH}&limit=1`, tok);
    assert.equal(k.total, responseTotal(l), `${et}: KPI total = list total`);
    const lp = await docs(`entityType=${et}&${SEARCH}&status=PENDING&limit=1`, tok);
    assert.equal(k.pending, responseTotal(lp), `${et}: KPI pending = pending list`);
  }
});

secTest('FN-CAND-FILTER-06', { area: 'documents', sec: ['TW-002'], title: 'the Candidate filter applies to the archive views' }, async () => {
  const tok = await A();
  sameSet(idSet(await docs(`entityType=CANDIDATE&${SEARCH}&archived=archived&limit=100`, tok)), [P.D_CAND_ARCH], 'archived view');
  sameSet(idSet(await docs(`entityType=CANDIDATE&${SEARCH}&archived=all&limit=100`, tok)), [P.D_CAND_V, P.D_CAND_P, P.D_CAND_ARCH], 'all view');
  sameSet(idSet(await docs(`entityType=APPLICANT&${SEARCH}&archived=archived&limit=100`, tok)), [], 'no archived lead documents');
});

secTest('FN-CAND-FILTER-07', { area: 'documents', sec: ['TW-002', 'BD-05'], title: 'the Candidate filter respects the tenant scope and the authorized aggregation' }, async () => {
  const a = await docs(`entityType=CANDIDATE&${SEARCH}&limit=100`, await A());
  violation('NO_FOREIGN_DATA', !idSet(a).has(P.D_CAND_B), 'a tenant-A user sees a tenant-B candidate document');
  const multi = await sessionToken('U_MULTI');
  const agg = await docs(`entityType=CANDIDATE&${SEARCH}&tenantScope=all&limit=100`, multi);
  assertOk(agg, 'aggregated candidate filter');
  assert.ok(idSet(agg).has(P.D_CAND_B) && idSet(agg).has(P.D_CAND_V), 'aggregation covers both authorized tenants');
  const aggK = payloadOf(await kpis(`entityType=CANDIDATE&${SEARCH}&tenantScope=all`, multi)) ?? {};
  assert.equal(aggK.total, responseTotal(agg), 'aggregated KPI = aggregated list');
  const own = await docs(`entityType=CANDIDATE&${SEARCH}&limit=100`, multi);
  violation('NO_FOREIGN_DATA', !idSet(own).has(P.D_CAND_B), 'the active-tenant view leaks the other tenant');
  const nm = await sessionToken('U_A_NOMEMBER');
  const nmr = await docs(`entityType=CANDIDATE&${SEARCH}&tenantScope=all&limit=100`, nm);
  violation('NO_FOREIGN_DATA', !idSet(nmr).has(P.D_CAND_B), 'a removed membership still yields tenant-B candidate documents');
});

secTest('FN-CAND-FILTER-08', { area: 'documents', sec: ['TW-002'], title: 'the tier is read live; an unknown owner filter is refused' }, async () => {
  const tok = await A();
  const before = await docs(`entityType=CANDIDATE&search=Promotable&limit=100`, tok);
  sameSet(idSet(before), [], 'a lead is not a candidate');
  await q(`UPDATE applicants SET tier = 'CANDIDATE', "candidateNumber" = 'P2C-D_LEAD2' WHERE id = $1`, [P.LEAD2]);
  const afterPromo = await docs(`entityType=CANDIDATE&search=Promotable&limit=100`, tok);
  sameSet(idSet(afterPromo), [P.D_LEAD2], 'promotion to candidate is reflected without any document change');
  sameSet(idSet(await docs(`entityType=APPLICANT&search=Promotable&limit=100`, tok)), [], 'and it leaves the Applicant filter');
  for (const bad of ['CANDIDATES', 'LEAD', 'candidate', 'VEHICLE']) {
    const r = await docs(`entityType=${bad}&limit=1`, tok);
    assert.equal(r.status, 400, `entityType=${bad} must be refused`);
  }
});

secTest('FN-CAND-FILTER-09', { area: 'documents', sec: ['TW-002', 'TW-009'], title: 'the detail view reports the owner tier (Candidate vs Applicant label)' }, async () => {
  const tok = await A();
  assert.equal(payloadOf(await api('GET', `/documents/${P.D_CAND_V}`, { token: tok }))?.ownerTier, 'CANDIDATE');
  assert.equal(payloadOf(await api('GET', `/documents/${P.D_LEAD}`, { token: tok }))?.ownerTier, 'LEAD');
  assert.equal(payloadOf(await api('GET', `/documents/${P.D_EMP}`, { token: tok }))?.ownerTier ?? null, null);
});

secTest('FN-CAND-UI-01', { area: 'documents', sec: ['TW-002', 'BD-17'], title: 'the list offers Applicant / Candidate / Employee with localized labels in all six languages' }, async () => {
  const dc = src('src/app/pages/documents/DocumentsCompliance.tsx');
  assert.match(dc, /<SelectItem value="CANDIDATE">\{tEnums\('entityType\.CANDIDATE'\)\}/);
  assert.match(dc, /function ownerKind\(/);
  assert.ok(!/'Applicant' : 'Employee'/.test(dc), 'hard-coded English owner label remains');
  assert.match(dc, /setEntityTypeF\(ownerKind\(doc\)\)/);
  for (const lang of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const e = JSON.parse(src(`src/i18n/locales/${lang}/enums.json`));
    assert.ok(e.entityType?.CANDIDATE && e.entityType?.APPLICANT, `${lang}: entityType.CANDIDATE / APPLICANT`);
    const er = JSON.parse(src(`src/i18n/locales/${lang}/errors.json`));
    assert.ok(er.document?.FILTER_TOO_BROAD, `${lang}: errors.document.FILTER_TOO_BROAD`);
  }
});

// ── TW-003 ────────────────────────────────────────────────────────────────

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else if (/\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

secTest('FN-NAV-01', { area: 'documents', sec: ['TW-003', 'BD-18'], title: 'document pages return through the validated context; no hard-coded return to the global list' }, async () => {
  const pv = src('src/app/pages/documents/DocumentPreview.tsx');
  assert.match(pv, /useReturnContext\('\/dashboard\/documents-compliance'\)/);
  assert.ok(!pv.includes('to="/dashboard/documents-compliance"'), 'hard-coded back link remains');
  assert.ok(!pv.includes("navigate('/dashboard/documents-compliance')"), 'hard-coded post-delete route remains');
  assert.match(pv, /navigate\(nav\.returnTo, \{ state: nav\.returnState \}\)/);
  assert.match(pv, /\/edit\$\{nav\.suffix\}/, 'Edit keeps the context');
  const ed = src('src/app/pages/documents/EditDocument.tsx');
  assert.match(ed, /useReturnContext\(/);
  assert.match(ed, /const previewPath = `\/dashboard\/documents\/\$\{id\}\$\{nav\.suffix\}`/);
  // Phase 3 (TW-004): Save and Cancel leave through one exit that keeps the
  // context — back to the preview it came from, else to the validated origin
  // with its state, else to the preview with the context suffix.
  assert.match(ed, /const leave = \(\) => \{[\s\S]*?navigate\(nav\.returnTo, \{ state: nav\.returnState, replace: true \}\)[\s\S]*?navigate\(previewPath, \{ replace: true \}\)/, 'Save/Cancel exit drops the context');
  assert.match(ed, /documentsApi\.update\(id!, payload\);\s*toast\.success\([^;]*\);\s*leave\(\);/, 'Save does not use the context-keeping exit');
  assert.match(ed, /onClick=\{leave\}/, 'Cancel does not use the context-keeping exit');
  assert.ok(!ed.includes('to={`/dashboard/documents/${id}`}'), 'Back/Cancel drop the context');
});

secTest('FN-NAV-02', { area: 'documents', sec: ['TW-003', 'BD-18'], title: 'every link that opens a document carries the return context' }, async () => {
  const offenders = [];
  for (const f of walk(join(ROOT, 'src', 'app'))) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/`\/dashboard\/documents\/\$\{([^}]+)\}(\/edit)?([^`]*)`/g)) {
      if (!/\$\{(docNav|nav)\.suffix\}/.test(m[3])) offenders.push(`${f.slice(ROOT.length)}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], 'document links without return context');
});

secTest('FN-NAV-03', { area: 'documents', sec: ['TW-003', 'BD-18'], title: 'profiles reopen the tab; the list restores search, filters, sort, page and tenant' }, async () => {
  for (const [f, list] of [
    ['src/app/pages/applicants/CandidateProfile.tsx', 'CANDIDATE_URL_TABS'],
    ['src/app/pages/applicants/ApplicantProfile.tsx', 'APPLICANT_URL_TABS'],
    ['src/app/pages/employees/EmployeeProfile.tsx', 'EMPLOYEE_URL_TABS'],
  ]) {
    const s = src(f);
    assert.match(s, new RegExp(`useUrlTab\\(${list}, 'overview'\\)`), `${f}: URL tab`);
    assert.match(s, new RegExp(`const ${list} = \\[[^\\]]*'documents'`), `${f}: documents tab restorable`);
    assert.match(s, /const docNav = useNavigationOrigin\(\)/, `${f}: origin context`);
  }
  const dc = src('src/app/pages/documents/DocumentsCompliance.tsx');
  assert.match(dc, /useRestoredView<DocumentsListView>\(\)/);
  for (const k of ['search', 'status', 'documentTypeId', 'entityType', 'ownerSearch', 'verifierSearch', 'compliance', 'archived', 'sortBy', 'sortOrder', 'page', 'tenantFilter']) {
    assert.match(dc, new RegExp(`\\b${k}\\b[^\\n]*`), `view key ${k}`);
  }
  assert.match(dc, /const docNav = useNavigationOrigin\(docView\)/);
  assert.match(dc, /restoreTenantFilter:/);
  const util = src('src/app/utils/navigationContext.ts');
  assert.match(util, /sessionStorage/, 'view state lives in session storage');
  assert.ok(!/localStorage/.test(util), 'no persistent storage of search terms');
  assert.match(util, /export const NAV_CONTEXT_PARAM = 'from'/);
});

// ── TW-004 ────────────────────────────────────────────────────────────────

secTest('FN-PREVIEW-01', { area: 'documents', sec: ['TW-004', 'BD-19'], title: 'the edit page shows the original file side by side (collapsible on small screens) without a file-replacement control' }, async () => {
  const ed = src('src/app/pages/documents/EditDocument.tsx');
  assert.match(ed, /<DocumentFilePreview doc=\{previewDoc\} enabled=\{isDesktop \|\| mobilePreviewOpen\}/);
  assert.match(ed, /lg:grid-cols-2/, 'side by side on desktop');
  assert.match(ed, /className="lg:hidden w-full"[\s\S]*aria-expanded=\{mobilePreviewOpen\}/, 'collapsible toggle on mobile');
  assert.ok(!/type="file"|type=\{?'file'/.test(ed), 'the edit page must not replace the file (Renew only)');
  assert.ok(!/fileUrl\b(?!\s*\))/.test(ed.replace(/doc\.hasFile \?\? !!doc\.fileUrl/, '')), 'no storage locator use on the edit page');
  const pv = src('src/app/pages/documents/DocumentPreview.tsx');
  assert.match(pv, /<DocumentFilePreview doc=/, 'the preview page uses the same component');
  const c = src('src/app/components/documents/DocumentFilePreview.tsx');
  assert.match(c, /useProtectedFileUrl\(previewable \? \{ kind: 'document', id: doc\.id \} : null\)/, 'authorised file route');
  assert.ok(!/src=\{[^}]*fileUrl/.test(c), 'never renders a storage locator');
  assert.match(c, /application\/pdf/);
  assert.match(c, /downloadToView/, 'unsupported types offer a download');
  const pf = src('src/app/services/protectedFiles.ts');
  assert.match(pf, /if \(created\) URL\.revokeObjectURL\(created\)/, 'blob URL revoked on change / unmount');
  for (const lang of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const p = JSON.parse(src(`src/i18n/locales/${lang}/pages.json`));
    for (const k of ['previewTitle', 'showPreview', 'hidePreview']) assert.ok(p.documents?.edit?.[k], `${lang}: documents.edit.${k}`);
    assert.ok(p.documents?.preview?.noFile, `${lang}: documents.preview.noFile`);
  }
});

secTest('FN-PREVIEW-02', { area: 'documents', sec: ['TW-004', 'BD-19', 'REV-026'], title: 'the preview bytes come from the authorised route: own tenant readable, foreign tenant refused, no locator in metadata' }, async () => {
  const tok = await A();
  const meta = await api('GET', `/documents/${ids.D_A1}`, { token: tok });
  assertOk(meta, 'metadata');
  const body = payloadOf(meta) ?? {};
  violation('NO_CONFIDENTIAL_LOCATOR', body.fileUrl === undefined || body.fileUrl === null, 'the metadata response exposes a storage locator', { keys: Object.keys(body) });
  assert.equal(typeof body.hasFile, 'boolean', 'the client learns only whether a file exists');
  const f = await api('GET', `/documents/${ids.D_A1}/file`, { token: tok });
  assertOk(f, 'own-tenant file');
  assert.ok(f.buffer.includes(Buffer.from('placeholder D_A1')));
  for (const path of [`/documents/${ids.D_B1}`, `/documents/${ids.D_B1}/file`]) {
    const r = await api('GET', path, { token: tok });
    violation('NO_FOREIGN_DATA', r.status === 404 || r.status === 403, `cross-tenant ${path} answered ${r.status}`);
    violation('NO_FOREIGN_DATA', !(r.buffer ?? Buffer.alloc(0)).includes(Buffer.from('placeholder D_B1')), 'cross-tenant bytes returned');
  }
});
