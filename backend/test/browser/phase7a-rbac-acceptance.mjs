// Phase 7A-RBAC (authorization §5 E4) — browser-level default-role acceptance
// on the RBAC fixture **Profile B** (run-acceptance.mjs builds it with
// SECFIX_RBAC_PROFILE=B: the built-in roles hold exactly the approved fresh-
// installation matrix, hash-verified, no test-only grant). Playwright,
// synthetic data only, production-mode API, English and Arabic / RTL.
//
// Every scenario uses the ACTUAL default role of a fixture principal. A
// screen is never the only evidence: each scenario also calls the forbidden
// operation directly over HTTP (the UI hiding a control is not the control)
// and reads the database. Grants introduced on purpose (scenario 06, the
// explicit payroll-lock grant; scenario 16, the System Admin revocation) are
// named, scoped to that scenario and removed in `finally`.
//
//   P7ARBR-01  own profile and preferences (Read Only: the least privileged role)
//   P7ARBR-02  own private photo (upload own; another user's avatar refused)
//   P7ARBR-03  HR Manager workflow (employees, workflows) and its refusals
//   P7ARBR-04  Recruiter pipeline (candidates, workflow board) and its refusals
//   P7ARBR-05  HR attendance (sheet, no lock control, lock refused)
//   P7ARBR-06  explicit payroll lock (a deliberate, separately identified grant)
//   P7ARBR-07  HR finance is read-only
//   P7ARBR-08  Finance restrictions (no documents, no fleet)
//   P7ARBR-09  Compliance work permits / visas, no template administration
//   P7ARBR-10  agency deletion request (request, never deletion)
//   P7ARBR-11  company-profile permissions (System Admin manages; HR reads)
//   P7ARBR-12  recycle-bin restore (System Admin only)
//   P7ARBR-13  Read Only navigation and forbidden actions
//   P7ARBR-14  membership management (System Admin + tenants:manage-members)
//   P7ARBR-15  bulk-imported user: PENDING, activation, tenant scope
//   P7ARBR-16  System Admin permission revocation takes effect in UI and API
//   P7ARBR-17  PlatformOnly with a missing permission is refused
//   P7ARBR-18  multi-tenant switching (role and records follow the tenant)
//   P7ARBR-19  Arabic / RTL across the default-role screens
//
//   node test/browser/phase7a-rbac-acceptance.mjs <out-dir> [id-regex]
import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, ids, emailFor, passwordFor, login, multipart, listOf, payloadOf, containsId } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { employee, applicant, p2id, codeOf } from '../security/lib/phase2.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser7a-rbac-out');
const ONLY = process.argv[3] ? new RegExp(process.argv[3]) : null;
mkdirSync(OUT, { recursive: true });
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAV = (l) => JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${l}/nav.json`), 'utf8'));
const ERRORS = (l) => JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${l}/errors.json`), 'utf8'));

const results = [];
function check(id, title, ok, observed) {
  results.push({ id, title, outcome: ok ? 'PASS' : 'FAIL', observed });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${title}${observed !== undefined ? ` (${JSON.stringify(observed)})` : ''}`);
}
let current = null;
async function guarded(id, title, fn) {
  if (ONLY && !ONLY.test(id)) return;
  try { await fn(); } catch (e) {
    if (current) await current.screenshot({ path: join(OUT, `FAILED-${id}.png`) }).catch(() => {});
    check(id, title, false, `error: ${e.message.split('\n')[0]}`);
  }
}

// ── the fixture must be Profile B ────────────────────────────────────────────
const PROFILE = ids.RBAC_PROFILE ?? {};
if (PROFILE.profile !== 'B' || PROFILE.equalsApprovedDefaults !== true) {
  console.log(`FAIL P7ARBR-00-PROFILE — the browser default-role acceptance needs RBAC fixture Profile B (got ${PROFILE.profile ?? 'unknown'}, equalsApprovedDefaults=${PROFILE.equalsApprovedDefaults})`);
  await closeDb();
  process.exit(1);
}
check('P7ARBR-00-PROFILE', 'fixture is RBAC Profile B: built-in grants equal the approved defaults by hash; no explicit fixture grant',
  PROFILE.persistedBuiltInSha256 === PROFILE.approvedDefaultsSha256 && Object.keys(PROFILE.explicitGrants ?? {}).length === 0,
  { sha256: String(PROFILE.persistedBuiltInSha256).slice(0, 16), grants: PROFILE.persistedBuiltInGrants });

// ── throttle spreading (harness only; see phase3-acceptance.mjs) ────────────
// The API keeps its global throttle (100 requests / 60 s per client IP). A
// default-role run signs in ~40 times; without spreading, /auth/me is
// throttled late in the run and the SPA falls back to the permission-less
// login payload (fail-closed: an empty navigation), which would make the
// later scenarios measure the throttle, not the role.
const API = `http://127.0.0.1:${process.env.SECFIX_PORT}`;
let rr = 0;
const nextSource = () => { rr = (rr % 253) + 1; return `127.0.0.${rr + 1}`; };
async function forward(route) {
  const req = route.request();
  const headers = { ...req.headers(), 'accept-encoding': 'identity' };
  const body = req.postDataBuffer();
  const res = await new Promise((okp, fail) => {
    const r = http.request(req.url(), { method: req.method(), headers, localAddress: nextSource() }, (m) => {
      const chunks = [];
      m.on('data', (c) => chunks.push(c));
      m.on('end', () => okp({ status: m.statusCode, headers: m.headers, body: Buffer.concat(chunks) }));
      m.on('error', fail);
    });
    r.on('error', fail);
    if (body) r.write(body);
    r.end();
  });
  const h = {};
  for (const [k, v] of Object.entries(res.headers)) if (!['content-length', 'transfer-encoding', 'connection'].includes(k)) h[k] = Array.isArray(v) ? v.join(', ') : String(v);
  await route.fulfill({ status: res.status, headers: h, body: res.body });
}

const browser = await chromium.launch();
async function session(label, { lang = null, company = 'sec-tenant-a', viewport = { width: 1440, height: 900 }, email = null, password = null } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  if (lang) await ctx.addInitScript((l) => localStorage.setItem('tempworks.lang', l), lang);
  await ctx.route(`${API}/**`, (route) => forward(route).catch(() => route.abort()));
  const page = await ctx.newPage();
  current = page;
  await page.goto(`${SPA}/login`);
  await page.fill('#company', company);
  await page.fill('#email', email ?? emailFor(label));
  await page.fill('#password', password ?? passwordFor(label));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  return { ctx, page };
}
const settle = (page, ms = 1500) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
const tokenFor = async (label) => { const r = await login(label); if (!r.accessToken) throw new Error(`login ${label}: ${r.status}`); return r.accessToken; };
const visit = async (page, path, ms = 1800) => { await page.goto(`${SPA}${path}`); await settle(page, ms); return new URL(page.url()).pathname; };
// The dashboard URL and network idle can both precede the sidebar commit.
// Wait for the actual desktop navigation before checking the whole access list.
async function navHrefs(page) {
  const links = page.locator('aside a[href]');
  await links.first().waitFor({ state: 'visible', timeout: 15000 });
  return links.evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')))]);
}
// Expandable groups (Vehicles) render as a button, not a link: matched by their localized label.
const navLabels = async (page) => (await page.locator('aside').allInnerTexts().catch(() => [])).join('\n');
const D = (p) => `/dashboard${p}`;
const refused = (r) => r.status === 403;
const hidden = (r) => r.status === 403 || r.status === 404;
const ok = (r) => r.status >= 200 && r.status < 300;
const st = (r) => `${r.status}${codeOf(r) ? ` ${codeOf(r)}` : ''}`;
const dirOf = (page) => page.evaluate(() => document.documentElement.dir || document.body.dir);
const arabic = (t) => /[؀-ۿ]/.test(String(t));
const buttons = (page, re) => page.getByRole('button', { name: re }).count();

const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name])).id;
const grant = async (role, perm) => q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [await roleId(role), perm]);
const revoke = async (role, perm) => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2)`, [await roleId(role), perm]);
const holds = async (role, perm) => !!(await one(`SELECT 1 AS x FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId(role), perm]));
const userRow = (label) => one(`SELECT city, "timeZone", "preferredLanguage", "roleId", status, "photoUrl" FROM users WHERE id = $1`, [ids[label]]);
const shareWithA1 = (label, empId) => q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit", "grantedById")
  VALUES ($1, $2, $3, true, true, $4) ON CONFLICT DO NOTHING`, [p2id(`${label}_EAA`), empId, ids.AG_A1, ids.U_A_HR]);

// ── synthetic setup ──────────────────────────────────────────────────────────
const RUN = Date.now().toString(36).slice(-5);
const LAST = `Rbacbr${RUN}`;
const S = {};
S.E1 = await employee(`P7ARBR_E1_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Lina', lastName: `${LAST}a` });
S.E_DEL = await employee(`P7ARBR_EDEL_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Omar', lastName: `${LAST}d` });
await shareWithA1(`P7ARBR_E1_${RUN}`, S.E1);
await shareWithA1(`P7ARBR_EDEL_${RUN}`, S.E_DEL);
await applicant(`P7ARBR_CAND_${RUN}`, { tenant: 'A', agency: 'AG_A2', tier: 'CANDIDATE', firstName: 'Sami', lastName: `${LAST}c` });
S.CAND = p2id(`P7ARBR_CAND_${RUN}`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// ── 01 own profile / preferences ─────────────────────────────────────────────
await guarded('P7ARBR-01-OWN-PROFILE', 'own profile and preferences with the least privileged default role', async () => {
  const r0 = await userRow('U_A_READONLY');
  try {
    const a = await session('U_A_READONLY');
    const p1 = await visit(a.page, D('/profile'));
    await shot(a.page, 'rbac-01-own-profile-readonly');
    const p2 = await visit(a.page, D('/preferences'));
    await shot(a.page, 'rbac-01-own-preferences-readonly');
    await a.ctx.close();
    const t = await tokenFor('U_A_READONLY');
    const prof = await api('PATCH', '/users/profile', { token: t, body: { city: `Selfcity${RUN}` } });
    const prefs = await api('PATCH', '/users/preferences', { token: t, body: { timeZone: 'Asia/Amman' } });
    const r1 = await userRow('U_A_READONLY');
    const other = await api('PATCH', `/users/${ids.U_A_HR}`, { token: t, body: { city: 'Notmine' } });
    const asOther = await api('PATCH', '/users/preferences', { token: t, body: { userId: ids.U_A_HR, timeZone: 'Asia/Dubai' } });
    const hr = await userRow('U_A_HR');
    check('P7ARBR-01-OWN-PROFILE', 'Read Only opens its profile and preferences pages; saves its own city and time zone (200); another user\'s record is refused (403) and a body userId never retargets',
      p1 === D('/profile') && p2 === D('/preferences') && ok(prof) && ok(prefs) && r1.city === `Selfcity${RUN}` && r1.timeZone === 'Asia/Amman' && refused(other) && ok(asOther) && hr.timeZone !== 'Asia/Dubai' && hr.city !== 'Notmine',
      { p1, p2, prof: prof.status, prefs: prefs.status, other: st(other), hrTz: hr.timeZone });
  } finally { await q(`UPDATE users SET city = $2, "timeZone" = $3 WHERE id = $1`, [ids.U_A_READONLY, r0.city, r0.timeZone]); }
});

// ── 02 own private photo ─────────────────────────────────────────────────────
await guarded('P7ARBR-02-OWN-PHOTO', 'own private photo', async () => {
  const r0 = await userRow('U_A_READONLY');
  try {
    const t = await tokenFor('U_A_READONLY');
    const m = multipart({}, { field: 'photo', name: 'me.png', type: 'image/png', content: PNG });
    const up = await api('POST', '/users/me/photo', { token: t, raw: m.raw, headers: m.headers });
    const own = await api('GET', `/users/${ids.U_A_READONLY}/avatar`, { token: t });
    const other = await api('POST', `/users/${ids.U_A_HR}/photo`, { token: t, raw: m.raw, headers: m.headers });
    const anon = await api('GET', `/users/${ids.U_A_READONLY}/avatar`);
    const a = await session('U_A_READONLY');
    await visit(a.page, D('/profile'), 2200);
    const blobImgs = await a.page.locator('img[src^="blob:"]').count();
    const publicSrc = await a.page.locator('img[src*="/uploads/"], img[src*="amazonaws"], img[src*="X-Amz"]').count();
    await shot(a.page, 'rbac-02-own-photo-readonly');
    await a.ctx.close();
    check('P7ARBR-02-OWN-PHOTO', 'Read Only uploads its own photo (OwnAccount) and reads it with its session; uploading another user\'s photo is refused; no anonymous read; the page shows it from a private blob: URL, never a storage locator',
      ok(up) && own.status === 200 && refused(other) && hidden({ status: anon.status === 401 ? 403 : anon.status }) && blobImgs > 0 && publicSrc === 0,
      { up: st(up), own: own.status, other: st(other), anon: anon.status, blobImgs, publicSrc });
  } finally { await q(`UPDATE users SET "photoUrl" = $2 WHERE id = $1`, [ids.U_A_READONLY, r0.photoUrl]); }
});

// ── 03 HR workflow ───────────────────────────────────────────────────────────
await guarded('P7ARBR-03-HR-WORKFLOW', 'HR Manager workflow', async () => {
  const a = await session('U_A_HR');
  const nav = await navHrefs(a.page);
  await visit(a.page, D('/employees'));
  await a.page.getByPlaceholder(/Search/).first().fill(LAST).catch(() => {}); await settle(a.page, 1800);
  const listed = await a.page.getByText(`${LAST}a`).count();
  await shot(a.page, 'rbac-03-hr-employees');
  await visit(a.page, D('/workflows'));
  await shot(a.page, 'rbac-03-hr-workflows');
  await a.ctx.close();
  const t = await tokenFor('U_A_HR');
  const edit = await api('PATCH', `/employees/${S.E1}`, { token: t, body: { notes: `hr edit ${RUN}` } });
  const agency = await api('POST', '/agencies', { token: t, body: { name: `P7ARBR HR agency ${RUN}`, country: 'Testland', contactPerson: 'Synthetic', email: `p7arbr.${RUN}@secfix.test`, phone: '+000 0000 0301' } });
  const fin = await api('POST', '/finance', { token: t, body: { entityType: 'EMPLOYEE', entityId: S.E1, transactionDate: '2045-03-01', transactionType: 'Visa Fee', companyDisbursedAmount: 12, currency: 'EUR' } });
  const users = await api('DELETE', `/users/${ids.U_A_RECRUITER}`, { token: t });
  const roleEdit = await api('PATCH', `/roles/${await roleId('Read Only')}`, { token: t, body: { description: `p7arbr hr ${RUN}` } });
  // Approved matrix (doc 81): HR holds roles:read and logs:read (read-only
  // views), no settings:read and no tenants:manage-members.
  const needNav = ['/employees', '/attendance', '/workflows', '/documents-compliance', '/finance', '/agencies', '/roles', '/logs'].map(D);
  const notNav = ['/settings', '/tenant-members'].map(D);
  check('P7ARBR-03-HR-WORKFLOW', 'HR sees its working modules and the read-only roles / logs views, finds its employee and edits it (200); agency creation (R-01), finance writes (R-03), user deletion and role changes are refused; no settings / members navigation',
    needNav.every((h) => nav.includes(h)) && notNav.every((h) => !nav.includes(h)) && listed > 0 && ok(edit) && refused(agency) && refused(fin) && hidden(users) && refused(roleEdit),
    { missing: needNav.filter((h) => !nav.includes(h)), extra: notNav.filter((h) => nav.includes(h)), listed, edit: st(edit), agency: st(agency), fin: st(fin), users: st(users), roleEdit: st(roleEdit) });
});

// ── 04 Recruiter pipeline ────────────────────────────────────────────────────
await guarded('P7ARBR-04-RECRUITER-PIPELINE', 'Recruiter pipeline', async () => {
  const a = await session('U_A_RECRUITER');
  const nav = await navHrefs(a.page);
  await visit(a.page, D('/candidates'));
  await shot(a.page, 'rbac-04-recruiter-candidates');
  await visit(a.page, D('/workflows'));
  await shot(a.page, 'rbac-04-recruiter-workflows');
  await a.ctx.close();
  const t = await tokenFor('U_A_RECRUITER');
  const cands = await api('GET', '/applicants?tier=CANDIDATE&limit=50', { token: t });
  const tpl = await api('POST', '/workflows', { token: t, body: { name: `P7ARBR recruiter template ${RUN}`, type: 'RECRUITMENT' } });
  const att = await api('POST', '/attendance/locked-periods', { token: t, body: { year: 2045, month: 4 } });
  const usr = await api('GET', '/users', { token: t });
  check('P7ARBR-04-RECRUITER-PIPELINE', 'Recruiter reaches candidates and the workflow board; template creation (D2), payroll lock (R-02) and user administration are refused',
    nav.includes(D('/candidates')) && nav.includes(D('/workflows')) && !nav.includes(D('/users')) && ok(cands) && refused(tpl) && refused(att) && refused(usr),
    { cands: cands.status, tpl: st(tpl), att: st(att), users: st(usr) });
});

// ── 05 HR attendance ─────────────────────────────────────────────────────────
const attSheet = async (page) => { const p = await visit(page, D(`/attendance/${S.E1}`), 2500); return { p, lock: await page.getByTestId('attendance-lock-button').count() }; };
await guarded('P7ARBR-05-HR-ATTENDANCE', 'HR attendance', async () => {
  const a = await session('U_A_HR');
  await visit(a.page, D('/attendance'));
  await shot(a.page, 'rbac-05-hr-attendance-list');
  const s = await attSheet(a.page);
  await shot(a.page, 'rbac-05-hr-attendance-sheet-no-lock');
  await a.ctx.close();
  const t = await tokenFor('U_A_HR');
  const read = await api('GET', `/attendance/employees/${S.E1}?year=2045&month=5`, { token: t });
  const lock = await api('POST', '/attendance/locked-periods', { token: t, body: { year: 2045, month: 5, employeeId: S.E1 } });
  const n = await one(`SELECT count(*)::int n FROM attendance_locked_periods WHERE year = 2045 AND month = 5`).catch(() => ({ n: -1 }));
  check('P7ARBR-05-HR-ATTENDANCE', 'HR opens attendance and the employee sheet; the default matrix gives HR no payroll lock: no lock control, the lock API is refused (403) and nothing is stored',
    s.p === D(`/attendance/${S.E1}`) && s.lock === 0 && ok(read) && refused(lock) && n.n === 0, { lockButtons: s.lock, read: read.status, lock: st(lock), stored: n.n });
});

// ── 06 explicit payroll lock ─────────────────────────────────────────────────
await guarded('P7ARBR-06-EXPLICIT-LOCK', 'explicit payroll lock (deliberate grant, this scenario only)', async () => {
  const before = await holds('HR Manager', 'attendance:lock');
  if (before) throw new Error('HR Manager already holds attendance:lock: not the default matrix');
  let withGrant = null; let lockR = null;
  await grant('HR Manager', 'attendance:lock'); // EXPLICIT GRANT — P7ARBR-06 only
  try {
    const a = await session('U_A_HR');
    withGrant = await attSheet(a.page);
    await shot(a.page, 'rbac-06-hr-explicit-lock-granted');
    await a.ctx.close();
    lockR = await api('POST', '/attendance/locked-periods', { token: await tokenFor('U_A_HR'), body: { year: 2045, month: 6, employeeId: S.E1, reason: 'p7arbr explicit grant (synthetic)' } });
  } finally { await revoke('HR Manager', 'attendance:lock'); }
  const after = await session('U_A_HR');
  const revoked = await attSheet(after.page);
  await shot(after.page, 'rbac-06-hr-explicit-lock-revoked');
  await after.ctx.close();
  const again = await api('POST', '/attendance/locked-periods', { token: await tokenFor('U_A_HR'), body: { year: 2045, month: 7, employeeId: S.E1 } });
  check('P7ARBR-06-EXPLICIT-LOCK', 'with the deliberate attendance:lock grant HR sees the lock control and locks (2xx); once revoked the control disappears and the API refuses again; the default matrix is back',
    withGrant.lock > 0 && ok(lockR) && revoked.lock === 0 && refused(again) && !(await holds('HR Manager', 'attendance:lock')),
    { granted: withGrant.lock, lock: st(lockR), revoked: revoked.lock, again: st(again) });
});

// ── 07 HR finance read-only ──────────────────────────────────────────────────
await guarded('P7ARBR-07-HR-FINANCE-RO', 'HR finance is read-only', async () => {
  const a = await session('U_A_HR');
  const p = await visit(a.page, D('/finance'), 2200);
  const create = await buttons(a.page, /^(\+\s*)?(New|Add) (Transaction|Record)/i);
  await shot(a.page, 'rbac-07-hr-finance-readonly');
  await a.ctx.close();
  const t = await tokenFor('U_A_HR');
  const list = await api('GET', '/finance?limit=20', { token: t });
  const post = await api('POST', '/finance', { token: t, body: { entityType: 'EMPLOYEE', entityId: S.E1, transactionDate: '2045-03-02', transactionType: 'Visa Fee', companyDisbursedAmount: 5, currency: 'EUR' } });
  const exp = await api('GET', '/finance/export', { token: t });
  const bulk = await api('POST', '/finance/bulk/preview', { token: t, body: { employeeIds: [S.E1], transactionType: 'Cash Advance', transactionDate: '2045-01-15', amount: '10.00', currency: 'EUR' } });
  const stored = await one(`SELECT count(*)::int n FROM financial_records WHERE "entityId" = $1`, [S.E1]);
  check('P7ARBR-07-HR-FINANCE-RO', 'HR reads finance (page and API 200) with no create control; create, export and bulk are refused (R-03) and nothing is stored',
    p === D('/finance') && create === 0 && ok(list) && refused(post) && hidden(exp) && refused(bulk) && stored.n === 0,
    { create, list: list.status, post: st(post), exp: st(exp), bulk: st(bulk), stored: stored.n });
});

// ── 08 Finance restrictions ──────────────────────────────────────────────────
await guarded('P7ARBR-08-FINANCE', 'Finance restrictions', async () => {
  const a = await session('U_A_FINANCE');
  const nav = await navHrefs(a.page);
  await visit(a.page, D('/finance'));
  await shot(a.page, 'rbac-08-finance-home');
  const dc = await visit(a.page, D('/documents-compliance'));
  await shot(a.page, 'rbac-08-finance-documents-route');
  await a.ctx.close();
  const t = await tokenFor('U_A_FINANCE');
  const docs = await api('GET', '/documents?limit=10', { token: t });
  const doc = await api('GET', `/documents/${ids.D_A1}`, { token: t });
  const zip = await api('POST', '/documents/bulk-download', { token: t, body: { ids: [ids.D_A1] } });
  const veh = await api('GET', '/vehicles', { token: t });
  const src = await api('GET', '/reports/data-sources', { token: t });
  const sources = JSON.stringify(payloadOf(src) ?? '');
  check('P7ARBR-08-FINANCE', 'Finance has finance and no document / fleet navigation; document list, detail, bulk ZIP and fleet are refused (R-09, R-06); report sources exclude document-joined sources',
    nav.includes(D('/finance')) && !nav.includes(D('/documents-compliance')) && !nav.includes(D('/document-explorer')) && !nav.includes(D('/vehicles'))
      && refused(docs) && hidden(doc) && hidden(zip) && refused(veh) && ok(src) && !sources.includes('employees_documents'),
    { docs: st(docs), doc: st(doc), zip: st(zip), veh: st(veh), dcRoute: dc });
});

// ── 09 Compliance work permits / visas ───────────────────────────────────────
await guarded('P7ARBR-09-COMPLIANCE', 'Compliance work permits / visas', async () => {
  const a = await session('U_A_COMPLIANCE');
  const p1 = await visit(a.page, D('/workflow/work-permits'), 2200);
  await shot(a.page, 'rbac-09-compliance-work-permits');
  const p2 = await visit(a.page, D('/workflow/visas'), 2200);
  await shot(a.page, 'rbac-09-compliance-visas');
  await a.ctx.close();
  const t = await tokenFor('U_A_COMPLIANCE');
  const docs = await api('GET', '/documents?limit=5', { token: t });
  const tpl = await api('POST', '/workflows', { token: t, body: { name: `P7ARBR compliance template ${RUN}`, type: 'WORK_PERMIT' } });
  const fin = await api('GET', '/finance', { token: t });
  check('P7ARBR-09-COMPLIANCE', 'Compliance opens the work-permit and visa boards and reads documents; it cannot create a workflow template (R-08 / D2) or read finance',
    p1 === D('/workflow/work-permits') && p2 === D('/workflow/visas') && ok(docs) && refused(tpl) && refused(fin), { docs: docs.status, tpl: st(tpl), fin: st(fin) });
});

// ── 10 agency deletion request ───────────────────────────────────────────────
await guarded('P7ARBR-10-AGENCY-DELETE-REQUEST', 'agency deletion request', async () => {
  const t = await tokenFor('U_A_AGENCY');
  const del = await api('DELETE', `/applicants/${S.CAND}`, { token: t });
  const req = await api('POST', `/applicants/${S.CAND}/delete-request`, { token: t, body: { reason: `p7arbr synthetic ${RUN}` } });
  const row = await one(`SELECT "deletedAt" FROM applicants WHERE id = $1`, [S.CAND]);
  const pending = await one(`SELECT count(*)::int n FROM candidate_delete_requests WHERE "candidateId" = $1 AND status = 'PENDING'`, [S.CAND]).catch(async () => one(`SELECT count(*)::int n FROM applicant_delete_requests WHERE "candidateId" = $1 AND status = 'PENDING'`, [S.CAND]));
  const review = await api('PATCH', `/applicants/delete-requests/${payloadOf(req)?.id ?? 'none'}`, { token: t, body: { status: 'APPROVED' } });
  const ag = await session('U_A_AGENCY');
  await visit(ag.page, D('/candidates'));
  await shot(ag.page, 'rbac-10-agency-candidates');
  await ag.ctx.close();
  const s = await session('U_A_SYSADMIN');
  await visit(s.page, D('/applicants/delete-requests'), 2500);
  const seen = await s.page.getByText(new RegExp(`${LAST}c`)).count();
  await shot(s.page, 'rbac-10-admin-delete-requests');
  await s.ctx.close();
  check('P7ARBR-10-AGENCY-DELETE-REQUEST', 'the Agency Manager cannot delete its candidate (403) but files a deletion request (2xx, PENDING); it cannot decide the request; the candidate stays live; the System Admin sees the request',
    refused(del) && ok(req) && row.deletedAt === null && pending.n === 1 && refused(review) && seen > 0,
    { del: st(del), req: st(req), pending: pending.n, review: st(review), seen });
});

// ── 11 company profiles ──────────────────────────────────────────────────────
await guarded('P7ARBR-11-COMPANY-PROFILES', 'company-profile permissions', async () => {
  const s = await session('U_A_SYSADMIN');
  await visit(s.page, D('/settings/company-profiles'), 2200);
  const saNew = await s.page.getByTestId('company-profile-new').count();
  await shot(s.page, 'rbac-11-company-profiles-admin');
  await s.ctx.close();
  const h = await session('U_A_HR');
  const hp = await visit(h.page, D('/settings/company-profiles'), 2200);
  const hrNew = await h.page.getByTestId('company-profile-new').count();
  await shot(h.page, 'rbac-11-company-profiles-hr');
  await h.ctx.close();
  const hrPost = await api('POST', '/company-profiles', { token: await tokenFor('U_A_HR'), body: { name: `P7ARBR HR profile ${RUN}` } });
  const hrList = await api('GET', '/company-profiles', { token: await tokenFor('U_A_HR') });
  const recList = await api('GET', '/company-profiles', { token: await tokenFor('U_A_RECRUITER') });
  const saPost = await api('POST', '/company-profiles', { token: await tokenFor('U_A_SYSADMIN'), body: { name: `P7ARBR SA profile ${RUN}` } });
  check('P7ARBR-11-COMPANY-PROFILES', 'System Admin sees "new profile" and creates (2xx); HR reads the list without a create control and its create is refused; Recruiter is refused the list (R-04)',
    saNew === 1 && hrNew === 0 && hp === D('/settings/company-profiles') && ok(hrList) && refused(hrPost) && refused(recList) && ok(saPost),
    { saNew, hrNew, hrList: hrList.status, hrPost: st(hrPost), recList: st(recList), saPost: st(saPost) });
});

// ── 12 recycle-bin restore ───────────────────────────────────────────────────
await guarded('P7ARBR-12-RESTORE', 'recycle-bin restore', async () => {
  const sa = await tokenFor('U_A_SYSADMIN');
  const d = await api('DELETE', `/employees/${S.E_DEL}`, { token: sa });
  if (!ok(d)) throw new Error(`setup: System Admin soft-delete → ${st(d)}`);
  const h = await session('U_A_HR');
  await visit(h.page, D('/recycle-bin'), 2500);
  const hrRestore = await buttons(h.page, /^\s*Restore/);
  await shot(h.page, 'rbac-12-recycle-bin-hr');
  await h.ctx.close();
  const hr = await api('POST', `/recycle-bin/EMPLOYEE/${S.E_DEL}/restore`, { token: await tokenFor('U_A_HR'), body: { reason: 'p7arbr synthetic' } });
  const still = (await one(`SELECT "deletedAt" FROM employees WHERE id = $1`, [S.E_DEL])).deletedAt !== null;
  const s = await session('U_A_SYSADMIN');
  await visit(s.page, D('/recycle-bin'), 2500);
  const saRestore = await buttons(s.page, /^\s*Restore/);
  await shot(s.page, 'rbac-12-recycle-bin-admin');
  await s.ctx.close();
  // A fresh token: the System Admin's browser sign-in above ended the earlier API session.
  const r = await api('POST', `/recycle-bin/EMPLOYEE/${S.E_DEL}/restore`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'p7arbr synthetic' } });
  const back = (await one(`SELECT "deletedAt" FROM employees WHERE id = $1`, [S.E_DEL])).deletedAt === null;
  check('P7ARBR-12-RESTORE', 'HR lists deleted records without a restore control and its restore is refused (record stays deleted); System Admin sees restore and restores (R-05)',
    hrRestore === 0 && refused(hr) && still && saRestore > 0 && ok(r) && back, { hrRestore, hr: st(hr), saRestore, restore: st(r) });
});

// ── 13 Read Only navigation ──────────────────────────────────────────────────
await guarded('P7ARBR-13-READ-ONLY', 'Read Only navigation and forbidden actions', async () => {
  const a = await session('U_A_READONLY');
  const nav = await navHrefs(a.page);
  const labels = await navLabels(a.page);
  await shot(a.page, 'rbac-13-readonly-dashboard');
  await visit(a.page, D('/employees'));
  const addEmp = await a.page.locator(`a[href="${D('/employees/add')}"]`).count();
  await shot(a.page, 'rbac-13-readonly-employees');
  await a.ctx.close();
  const t = await tokenFor('U_A_READONLY');
  const calls = {
    createEmployee: await api('POST', '/employees', { token: t, body: { firstName: 'Ro', lastName: 'Forbidden' } }),
    editEmployee: await api('PATCH', `/employees/${S.E1}`, { token: t, body: { notes: 'ro' } }),
    finance: await api('GET', '/finance', { token: t }),
    users: await api('GET', '/users', { token: t }),
    logs: await api('GET', '/logs', { token: t }),
    roles: await api('GET', '/roles', { token: t }),
    recycle: await api('GET', '/recycle-bin', { token: t }),
  };
  const reads = { employees: await api('GET', '/employees?limit=5', { token: t }), documents: await api('GET', '/documents?limit=5', { token: t }) };
  const allowed = ['/employees', '/applicants', '/documents-compliance', '/workflows', '/agencies', '/reports', '/attendance'].map(D);
  const vehiclesGroup = labels.includes(NAV('en').vehicles);
  const forbidden = ['/finance', '/users', '/roles', '/logs', '/recycle-bin', '/settings', '/tenant-members'].map(D);
  check('P7ARBR-13-READ-ONLY', 'Read Only navigation shows the R-11 business modules only; no create control; every write and every excluded module is refused over HTTP; its reads work',
    allowed.every((h) => nav.includes(h)) && vehiclesGroup && forbidden.every((h) => !nav.includes(h)) && addEmp === 0 && Object.values(calls).every(refused) && Object.values(reads).every(ok),
    { missing: allowed.filter((h) => !nav.includes(h)), vehiclesGroup, extra: forbidden.filter((h) => nav.includes(h)), addEmp, reads: Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, v.status])), calls: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, v.status])) });
});

// ── 14 membership management ─────────────────────────────────────────────────
await guarded('P7ARBR-14-MEMBERSHIP', 'membership management', async () => {
  const s = await session('U_A_SYSADMIN');
  const nav = await navHrefs(s.page);
  const p = await visit(s.page, D('/tenant-members'), 2500);
  await shot(s.page, 'rbac-14-tenant-members-admin');
  await s.ctx.close();
  const h = await session('U_A_HR');
  const hnav = await navHrefs(h.page);
  await h.ctx.close();
  const saList = await api('GET', `/tenants/${ids.T_A}/memberships`, { token: await tokenFor('U_A_SYSADMIN') });
  const hrT = await tokenFor('U_A_HR');
  const hrList = await api('GET', `/tenants/${ids.T_A}/memberships`, { token: hrT });
  const before = await one(`SELECT status::text s FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_RECRUITER, ids.T_A]);
  const hrDel = await api('DELETE', `/tenants/${ids.T_A}/memberships/${ids.U_A_RECRUITER}`, { token: hrT });
  const after = await one(`SELECT status::text s FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_RECRUITER, ids.T_A]);
  const foreign = await api('GET', `/tenants/${ids.T_B}/memberships`, { token: await tokenFor('U_A_SYSADMIN') });
  check('P7ARBR-14-MEMBERSHIP', 'System Admin (tenants:manage-members by default) has the members page and lists members; HR has no members navigation and is refused list and removal (nothing changes); another tenant\'s members are refused',
    nav.includes(D('/tenant-members')) && p === D('/tenant-members') && ok(saList) && !hnav.includes(D('/tenant-members')) && refused(hrList) && refused(hrDel) && before.s === after.s && hidden(foreign),
    { saList: saList.status, hrList: st(hrList), hrDel: st(hrDel), foreign: st(foreign) });
});

// ── 15 bulk-imported user ────────────────────────────────────────────────────
await guarded('P7ARBR-15-BULK-ACTIVATION', 'bulk-imported user activation and tenant scope', async () => {
  const bcrypt = createRequire(join(REPO_ROOT, 'backend', 'package.json'))('bcryptjs');
  const email = `p7arbr.import.${RUN}@secfix.test`;
  const imp = await api('POST', '/users/bulk-import', { token: await tokenFor('U_A_SYSADMIN'), body: { records: [{ firstName: 'Imported', lastName: `${LAST}i`, email, roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 }] } });
  const u = await one(`SELECT id, status::text AS status FROM users WHERE email = $1`, [email]);
  const pw = `P7arbr-${RUN}-Aa1!`;
  const pending = await api('POST', '/auth/login', { body: { email, password: pw } });
  // Synthetic activation (the activation e-mail is never sent here).
  await q(`UPDATE users SET "passwordHash" = $1, status = 'ACTIVE' WHERE id = $2`, [await bcrypt.hash(pw, 10), u.id]);
  const a = await session(null, { email, password: pw });
  const nav = await navHrefs(a.page);
  await visit(a.page, D('/employees'));
  await shot(a.page, 'rbac-15-imported-user-employees');
  await a.ctx.close();
  const l = await api('POST', '/auth/login', { body: { email, password: pw } });
  const tok = (l.body?.data ?? l.body)?.accessToken;
  const me = await api('GET', '/auth/me', { token: tok });
  const mems = ((me.body?.data ?? me.body)?.memberships ?? []).map((m) => m.tenantId);
  const emps = await api('GET', '/employees?limit=500', { token: tok });
  const foreign = await api('GET', `/employees/${ids.E_B1}`, { token: tok });
  check('P7ARBR-15-BULK-ACTIVATION', 'the imported user is PENDING with its tenant-A membership and cannot sign in; once activated it signs in with its Recruiter defaults, belongs to tenant A only and sees no tenant-B record',
    ok(imp) && u?.status === 'PENDING' && (pending.status === 401 || pending.status === 403) && JSON.stringify(mems) === JSON.stringify([ids.T_A])
      && ok(emps) && !containsId(listOf(emps), ids.E_B1) && hidden(foreign) && nav.includes(D('/candidates')) && !nav.includes(D('/users')),
    { imp: st(imp), status: u?.status, pending: pending.status, mems: mems.length, emps: emps.status, foreign: st(foreign), candidatesNav: nav.includes(D('/candidates')), usersNav: nav.includes(D('/users')) });
});

// ── 16 System Admin revocation ───────────────────────────────────────────────
await guarded('P7ARBR-16-SA-REVOCATION', 'System Admin permission revocation', async () => {
  const had = await holds('System Admin', 'agencies:create');
  if (!had) throw new Error('System Admin lacks agencies:create: not the default matrix');
  const addButton = async (page) => { await visit(page, D('/agencies'), 2000); return page.locator(`a[href="${D('/agencies/add')}"], button:has-text("Add Agency")`).count(); };
  const s1 = await session('U_A_SYSADMIN');
  const before = await addButton(s1.page);
  await shot(s1.page, 'rbac-16-admin-agencies-default');
  await s1.ctx.close();
  let after = -1; let post = null;
  await revoke('System Admin', 'agencies:create'); // REVOCATION — P7ARBR-16 only
  try {
    const s2 = await session('U_A_SYSADMIN');
    after = await addButton(s2.page);
    await shot(s2.page, 'rbac-16-admin-agencies-revoked');
    await s2.ctx.close();
    post = await api('POST', '/agencies', { token: await tokenFor('U_A_SYSADMIN'), body: { name: `P7ARBR revoked ${RUN}`, country: 'Testland', contactPerson: 'Synthetic', email: `p7arbr.rev.${RUN}@secfix.test`, phone: '+000 0000 1601' } });
  } finally { await grant('System Admin', 'agencies:create'); }
  const created = await one(`SELECT count(*)::int n FROM agencies WHERE name = $1`, [`P7ARBR revoked ${RUN}`]);
  check('P7ARBR-16-SA-REVOCATION', 'with its default grant the System Admin has "add agency"; once agencies:create is revoked the control disappears and the API refuses (no role-name bypass, BD-07); the grant is restored',
    before > 0 && after === 0 && refused(post) && created.n === 0 && (await holds('System Admin', 'agencies:create')), { before, after, post: st(post) });
});

// ── 17 PlatformOnly with a missing permission ────────────────────────────────
await guarded('P7ARBR-17-PLATFORM-ONLY', 'PlatformOnly with a missing permission', async () => {
  const t = await tokenFor('U_PA_OPERATOR');
  const withPerm = await api('GET', '/notifications/admin/role-defaults', { token: t });
  const a = await session('U_PA_OPERATOR');
  await visit(a.page, D('/tenants'), 2200);
  await shot(a.page, 'rbac-17-platform-operator-tenants');
  await a.ctx.close();
  // The OPERATOR's tenant-A role is System Admin; remove the permission the
  // PlatformOnly route declares (roles:update on PATCH /roles/:id).
  const target = await roleId('Read Only');
  const had = await holds('System Admin', 'roles:update');
  let r = null;
  await revoke('System Admin', 'roles:update');
  try { r = await api('PATCH', `/roles/${target}`, { token: await tokenFor('U_PA_OPERATOR'), body: { description: `p7arbr ${RUN}` } }); } finally { if (had) await grant('System Admin', 'roles:update'); }
  const tenantAdmin = await api('PATCH', `/roles/${target}`, { token: await tokenFor('U_A_SYSADMIN'), body: { description: `p7arbr ${RUN}` } });
  check('P7ARBR-17-PLATFORM-ONLY', 'a platform OPERATOR reaches a PlatformOnly route with role + permission; without the declared permission it is refused (REV-081); a tenant System Admin without platform level is refused',
    ok(withPerm) && refused(r) && refused(tenantAdmin), { withPerm: withPerm.status, missingPermission: st(r), tenantAdmin: st(tenantAdmin) });
});

// ── 18 multi-tenant switching ────────────────────────────────────────────────
async function switchTenantViaMenu(page, tenantName) {
  for (const trigger of await page.locator('header button[aria-haspopup="menu"]').all()) {
    await trigger.click(); await page.waitForTimeout(300);
    const item = page.getByRole('menuitem').filter({ hasText: tenantName }).first();
    if (await item.count()) { await item.click(); await settle(page, 2000); return true; }
    await page.keyboard.press('Escape');
  }
  return false;
}
await guarded('P7ARBR-18-MULTI-TENANT', 'multi-tenant switching', async () => {
  const a = await session('U_MULTI');
  await visit(a.page, D('/employees'));
  await shot(a.page, 'rbac-18-multi-tenant-a');
  const switched = await switchTenantViaMenu(a.page, 'Secfix Tenant B');
  await visit(a.page, D('/employees'));
  await shot(a.page, 'rbac-18-multi-tenant-b');
  const tokenB = await a.page.evaluate(() => { for (const s of [localStorage, sessionStorage]) for (const k of Object.keys(s)) { const v = s.getItem(k); if (/access/i.test(k) && v && v.split('.').length === 3) return v; } return null; });
  await a.ctx.close();
  // The switch rotates the session (REV-022): tenant A is read with its own fresh sign-in.
  const sw = await api('POST', '/auth/switch-tenant', { token: await tokenFor('U_MULTI'), body: { tenantId: ids.T_B } });
  const tB = (sw.body?.data ?? sw.body)?.accessToken ?? tokenB;
  // Tenant-scoped records U_MULTI sees as HR Manager in either tenant: the
  // agencies. (Its employee visibility is agency-based and its home agency
  // AG_A1 holds no grant to tenant-B employees — BD-05 / BD-10, by design.)
  // A new sign-in ends the earlier session, so tenant B is read first.
  const meB = await api('GET', '/auth/me', { token: tB });
  const listB = await api('GET', '/agencies?limit=200', { token: tB });
  const aRec = await api('GET', `/employees/${ids.E_A1}`, { token: tB });
  const tokA = await tokenFor('U_MULTI');
  const meA = await api('GET', '/auth/me', { token: tokA });
  const listA = await api('GET', '/agencies?limit=200', { token: tokA });
  const bRec = await api('GET', `/employees/${ids.E_B1}`, { token: tokA });
  const seen = { bInB: containsId(listOf(listB), ids.AG_B1), aInB: containsId(listOf(listB), ids.AG_A1), aInA: containsId(listOf(listA), ids.AG_A1), bInA: containsId(listOf(listA), ids.AG_B1),
    roleB: (meB.body?.data ?? meB.body)?.activeTenantId === ids.T_B, roleA: (meA.body?.data ?? meA.body)?.activeTenantId === ids.T_A };
  check('P7ARBR-18-MULTI-TENANT', 'the multi-tenant HR user switches to tenant B in the menu; in tenant B it sees tenant-B records only and a tenant-A record is hidden; in tenant A the reverse',
    switched && ok(listB) && ok(listA) && seen.roleB && seen.roleA && seen.bInB && !seen.aInB && hidden(aRec) && seen.aInA && !seen.bInA && hidden(bRec),
    { switched, switchApi: sw.status, listB: listB.status, listA: listA.status, ...seen, aRec: st(aRec), bRec: st(bRec) });
});

// ── 19 Arabic / RTL ──────────────────────────────────────────────────────────
await guarded('P7ARBR-19-ARABIC-RTL', 'Arabic / RTL', async () => {
  const out = {};
  for (const [label, path, name] of [
    ['U_A_READONLY', D('/profile'), 'rbac-19-ar-readonly-profile'],
    ['U_A_HR', D('/finance'), 'rbac-19-ar-hr-finance-readonly'],
    ['U_A_FINANCE', D('/finance'), 'rbac-19-ar-finance'],
    ['U_A_SYSADMIN', D('/settings/company-profiles'), 'rbac-19-ar-admin-company-profiles'],
    ['U_A_SYSADMIN', D('/recycle-bin'), 'rbac-19-ar-admin-recycle-bin'],
  ]) {
    const s = await session(label, { lang: 'ar' });
    await visit(s.page, path, 2200);
    const dir = await dirOf(s.page);
    const navText = await navLabels(s.page);
    await shot(s.page, name);
    out[name] = { dir, arabicNav: arabic(navText) };
    await s.ctx.close();
  }
  const m = await session('U_A_READONLY', { lang: 'ar', viewport: { width: 390, height: 844 } });
  await visit(m.page, D('/preferences'), 2000);
  const mdir = await dirOf(m.page);
  await shot(m.page, 'rbac-19-ar-readonly-preferences-mobile');
  await m.ctx.close();
  const codes = ['RECYCLE_BIN.ORIGINAL_RECORD_FORBIDDEN', 'TENANT.LAST_ADMINISTRATOR', 'APPLICANT.DELETE_REQUEST_SELF_REVIEW'];
  const get = (obj, code) => code.split('.').reduce((o, k) => o?.[k] ?? o?.[k.toLowerCase()] ?? o?.[k.replace(/_([A-Z])/g, (x, c) => c)], obj);
  const ar = ERRORS('ar'); const en = ERRORS('en');
  const msgs = Object.fromEntries(codes.map((c) => [c, { ar: get(ar, c) ?? null, en: get(en, c) ?? null }]));
  check('P7ARBR-19-ARABIC-RTL', 'every default-role screen renders RTL with Arabic navigation (desktop and 390 px phone); the new RBAC error codes have Arabic texts distinct from English',
    Object.values(out).every((x) => x.dir === 'rtl' && x.arabicNav) && mdir === 'rtl'
      && Object.values(msgs).every((x) => typeof x.ar === 'string' && arabic(x.ar) && x.ar !== x.en),
    { screens: out, mobileDir: mdir, msgs: Object.fromEntries(Object.entries(msgs).map(([k, v]) => [k, typeof v.ar === 'string' && arabic(v.ar)])) });
});

await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ profile: { profile: PROFILE.profile, sha256: PROFILE.persistedBuiltInSha256, equalsApprovedDefaults: PROFILE.equalsApprovedDefaults }, results }, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
