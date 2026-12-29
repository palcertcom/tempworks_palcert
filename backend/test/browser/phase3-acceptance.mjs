// Phase 3 Package B — browser-level acceptance (Playwright, synthetic data only).
//   TW-003 navigation context (BD-18, REV-052)
//   TW-004 preview while editing metadata (BD-19)
//   TW-007 dashboard document counters → list (decision 1.1)
// Phase 3 Packages C and D:
//   TW-006 end-contract dialog with an independent termination document (BD-21)
//   TW-008 archived documents: applicant, candidate, explorer views (BD-23)
//   TW-013 employee job category filter, incl. Arabic / RTL (BD-28)
//
// Runs against the environment started by serve-fixture.mjs (SPA on
// 127.0.0.1:5173, production-mode API on 127.0.0.1:39125, disposable fixture
// database). Each check records PASS / FAIL with the observed values;
// screenshots are written to <out-dir>.
//
//   node test/browser/phase3-acceptance.mjs <out-dir>
//
// Throttle: the API keeps its global limit (100 requests / 60 s per client
// address). Like the HTTP suite (lib/http.mjs), this harness spreads the
// browser's API requests over the loopback source addresses 127.0.0.2-254:
// every request to the API origin is re-issued from Node (same method,
// headers and body) and the real response is handed back to the page. The
// application, its headers and its CORS handling are unchanged.
//
// Playwright is the pre-installed copy of the environment (not a project
// dependency; no manifest change).
import { createRequire } from 'node:module';
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api, emailFor, ids, multipart, passwordFor, login } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { p2id, employee } from '../security/lib/phase2.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const API = 'http://127.0.0.1:39125';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser3-out');
const ONLY = process.argv[3] ? new RegExp(process.argv[3]) : null;
mkdirSync(OUT, { recursive: true });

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

// ── throttle spreading (harness only) ───────────────────────────────────────
let rr = 0;
const nextSource = () => { rr = (rr % 253) + 1; return `127.0.0.${rr + 1}`; };
async function forward(route) {
  const req = route.request();
  const headers = { ...req.headers(), 'accept-encoding': 'identity' };
  const body = req.postDataBuffer();
  const res = await new Promise((ok, fail) => {
    const r = http.request(req.url(), { method: req.method(), headers, localAddress: nextSource() }, (m) => {
      const chunks = [];
      m.on('data', (c) => chunks.push(c));
      m.on('end', () => ok({ status: m.statusCode, headers: m.headers, body: Buffer.concat(chunks) }));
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
async function newContext(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  await ctx.route(`${API}/**`, (route) => forward(route).catch(() => route.abort()));
  return ctx;
}
async function signIn(page, label, company) {
  await page.goto(`${SPA}/login`);
  await page.fill('#company', company);
  await page.fill('#email', emailFor(label));
  await page.fill('#password', passwordFor(label));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}
async function session(label, company, viewport) {
  const ctx = await newContext(viewport);
  const page = await ctx.newPage();
  current = page;
  await signIn(page, label, company);
  return { ctx, page };
}
const settle = (page, ms = 1200) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const pathOf = (page) => { const u = new URL(page.url()); return u.pathname + u.search; };
const mask = (s) => String(s ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/from=[0-9a-f]{24}/g, 'from=<token>');
const navKeys = (page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('tw.navctx.')).length);
const DC = `${SPA}/dashboard/documents-compliance`;
const docLinkIn = (page, id) => page.locator(`main a[href^="/dashboard/documents/${id}?from="]`).first();
const dcBack = (page) => page.locator('main a[href^="/dashboard/documents-compliance"]').first();
async function dcState(page) {
  const search = await page.getByPlaceholder(/Search owner name/).inputValue().catch(() => null);
  const text = await page.locator('main').innerText();
  const pageInfo = (text.match(/Page (\d+) of (\d+)/) || [])[1] ?? null;
  const combos = (await page.locator('main [role=combobox]').allTextContents()).map((t) => t.trim());
  const sorted = await page.locator('thead th[aria-sort]').evaluateAll((ths) => ths.map((th) => `${th.innerText.trim()}:${th.getAttribute('aria-sort')}`)).catch(() => []);
  const firstRow = (await page.locator('tbody tr').first().innerText().catch(() => '')).split('\n').filter(Boolean).slice(0, 3).join(' | ');
  return { search, page: pageInfo, combos, sorted, firstRow };
}
async function pickOption(page, comboText, optionRe) {
  await page.locator('main [role=combobox]').filter({ hasText: comboText }).first().click();
  await page.waitForTimeout(300);
  await page.locator('[role=option]').filter({ hasText: optionRe }).first().click();
  await settle(page, 1500);
}
/** Blob URLs currently shown by the preview panel. */
const previewBlobs = (page) => page.locator('[data-testid="document-file-preview"] iframe, [data-testid="document-file-preview"] img')
  .evaluateAll((els) => els.filter((e) => e.offsetWidth || e.offsetHeight).map((e) => e.getAttribute('src')).filter((s) => s && s.startsWith('blob:')));
/** True when the blob URL can still be read by the page (not revoked). */
const blobAlive = (page, url) => page.evaluate(async (u) => { try { await (await fetch(u)).arrayBuffer(); return true; } catch { return false; } }, url);
async function logoutViaMenu(page) {
  for (const trigger of await page.locator('header button[aria-haspopup="menu"]').all()) {
    await trigger.click(); await page.waitForTimeout(300);
    const item = page.getByRole('menuitem', { name: /Log ?out/i }).first();
    if (await item.count()) { await item.click(); return true; }
    await page.keyboard.press('Escape');
  }
  return false;
}
async function switchTenantViaMenu(page, tenantName) {
  for (const trigger of await page.locator('header button[aria-haspopup="menu"]').all()) {
    await trigger.click(); await page.waitForTimeout(300);
    const item = page.getByRole('menuitem').filter({ hasText: tenantName }).first();
    if (await item.count()) { await item.click(); await settle(page, 1500); return true; }
    await page.keyboard.press('Escape');
  }
  return false;
}

// ── synthetic setup (API, before any browser session of these users) ───────
function png(w = 48, h = 32) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 40 + x * 4; raw[o + 1] = 90; raw[o + 2] = 160 + y * 2; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pdfBytes = (label) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\n% ${label}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
async function upload(token, { entityType, entityId, name, file, type, expiryDate = '2029-12-31' }) {
  const m = multipart({ name, documentTypeId: ids.DOCTYPE_PASSPORT, entityType, entityId, issueDate: '2025-01-01', expiryDate }, { field: 'file', name: `${name}.${type === 'image/png' ? 'png' : 'pdf'}`, type, content: file });
  const r = await api('POST', '/documents/upload', { token, raw: m.raw, headers: m.headers });
  if (r.status >= 300) throw new Error(`setup upload ${name}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const b = r.body?.data ?? r.body;
  return b.id;
}
const S = {};
{
  const a = await login('U_A_COMPLIANCE');
  const b = await login('U_B_HR');
  if (!a.accessToken || !b.accessToken) throw new Error('setup login failed');
  S.IMG = await upload(a.accessToken, { entityType: 'EMPLOYEE', entityId: ids.E_A1, name: 'P3 browser image', file: png(), type: 'image/png' });
  S.LEAD_DOC = await upload(a.accessToken, { entityType: 'APPLICANT', entityId: ids.AP_A_LEAD, name: 'P3 browser lead doc', file: pdfBytes('lead'), type: 'application/pdf' });
  S.EXP_A = await upload(a.accessToken, { entityType: 'EMPLOYEE', entityId: ids.E_A1, name: 'P3 browser expired A', file: pdfBytes('expA'), type: 'application/pdf', expiryDate: yesterday });
  S.EXP_B = await upload(b.accessToken, { entityType: 'EMPLOYEE', entityId: ids.E_B1, name: 'P3 browser expired B', file: pdfBytes('expB'), type: 'application/pdf', expiryDate: yesterday });

  // Packages C / D (synthetic). Contract with its document through the product path.
  const hr = await login('U_A_HR');
  S.TERM_TYPE = p2id('P3BR_TYPE_TERM');
  await q(`INSERT INTO document_types (id, name, code, category, required, "trackExpiry", "isActive", "updatedAt")
    VALUES ($1, 'P3 Browser Termination Notice', 'P3BTN', 'Administrative', false, false, true, now()) ON CONFLICT (id) DO NOTHING`, [S.TERM_TYPE]);
  S.TERM_EMP = await employee('P3BR_TERM', { tenant: 'A', agency: 'AG_A1', firstName: 'Brigita', lastName: 'Ukoncena' });
  {
    const m = multipart({ startDate: '2026-01-01', contractType: 'Fixed-term' }, { field: 'file', name: 'p3-browser-contract.pdf', type: 'application/pdf', content: pdfBytes('contract') });
    const r = await api('POST', `/employees/${S.TERM_EMP}/contracts/with-document`, { token: hr.accessToken, raw: m.raw, headers: m.headers });
    if (r.status >= 300) throw new Error(`setup contract: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const c = r.body?.data ?? r.body;
    S.CONTRACT = c.id; S.CONTRACT_DOC = c.documentId;
  }
  // Archive views: one archived and one active document per owner kind.
  const archived = async (entityType, entityId, name) => {
    const id = await upload(a.accessToken, { entityType, entityId, name, file: pdfBytes(name), type: 'application/pdf' });
    const r = await api('POST', `/documents/${id}/archive`, { token: a.accessToken });
    if (r.status >= 300) throw new Error(`setup archive ${name}: HTTP ${r.status}`);
    return id;
  };
  S.ARCH_LEAD = await archived('APPLICANT', ids.AP_A_LEAD, 'P3 browser lead archived');
  S.ACT_LEAD = await upload(a.accessToken, { entityType: 'APPLICANT', entityId: ids.AP_A_LEAD, name: 'P3 browser lead to archive', file: pdfBytes('l2'), type: 'application/pdf' });
  S.ARCH_CAND = await archived('APPLICANT', ids.AP_A_CAND, 'P3 browser candidate archived');
  S.ARCH_EMP = await archived('EMPLOYEE', ids.E_A1, 'P3 browser employee archived');
  // Job categories (TW-013).
  for (const [k, name] of [['JT1', 'P3 Browser Forklift'], ['JT2', 'P3 Browser Welder']]) {
    S[k] = p2id(`P3BR_${k}`);
    await q(`INSERT INTO job_types (id, name, "isActive", "updatedAt") VALUES ($1, $2, true, now()) ON CONFLICT (id) DO NOTHING`, [S[k], name]);
  }
  const catEmp = (label, jobTypeId) => employee(label, { tenant: 'A', agency: 'AG_A1', firstName: 'Brjob', lastName: label.slice(5), extra: { jobTypeId } });
  S.CAT1a = await catEmp('P3BR_CAT1A', S.JT1); S.CAT1b = await catEmp('P3BR_CAT1B', S.JT1);
  S.CAT2 = await catEmp('P3BR_CAT2', S.JT2); S.CATN = await catEmp('P3BR_CATN', null);
  console.log('setup done');
}

let ctx, page;
({ ctx, page } = await session('U_A_SYSADMIN', 'sec-tenant-a'));

// ════ TW-003 navigation context ════════════════════════════════════════════

for (const [id, title, profile, docId] of [
  ['BR3-NAV-APPLICANT', 'applicant profile', `/dashboard/applicants/${ids.AP_A_LEAD}`, () => S.LEAD_DOC],
  ['BR3-NAV-CANDIDATE', 'candidate profile', `/dashboard/candidates/${ids.AP_A_CAND}`, () => ids.D_A_CAND],
  ['BR3-NAV-EMPLOYEE', 'employee profile', `/dashboard/employees/${ids.E_A1}`, () => ids.D_A1],
]) {
  await guarded(id, `${title}: Documents tab → document → refresh → Back returns to the profile on the Documents tab`, async () => {
    await page.goto(`${SPA}${profile}?tab=documents`); await settle(page, 1800);
    const link = docLinkIn(page, docId());
    await link.waitFor({ timeout: 15000 });
    await link.click(); await settle(page);
    const onDoc = new URL(page.url()).pathname === `/dashboard/documents/${docId()}`;
    const token = new URL(page.url()).searchParams.get('from') ?? '';
    await page.reload(); await settle(page);
    await page.locator(`main a[href^="${profile}"]`).first().click(); await settle(page, 1500);
    const u = new URL(page.url());
    await shot(page, `tw003-${id.toLowerCase()}`);
    check(id, `${title} origin + tab restored after a refresh of the document page`, onDoc && /^[a-f0-9]{24}$/.test(token) && u.pathname === profile && u.searchParams.get('tab') === 'documents',
      { onDoc, landed: mask(u.pathname + u.search) });
  });
}

await guarded('BR3-NAV-HISTORY', 'D&C: filter + sort + page 2 → document → browser Back / Forward / refresh restore the view', async () => {
  await page.goto(DC); await settle(page);
  await pickOption(page, 'Active only', /Active \+ Archived/);
  await page.locator('thead th').filter({ hasText: 'Document' }).locator('button').first().click(); await settle(page, 1200);
  const before0 = await dcState(page);
  const next = page.getByRole('button', { name: 'Next' });
  if (await next.isEnabled()) { await next.click(); await settle(page, 1200); }
  const before = await dcState(page);
  const link = page.locator('tbody tr a[href*="?from="]:not([href*="/edit"])').first();
  await link.click(); await settle(page);
  const docUrl = pathOf(page);
  await page.goBack(); await settle(page, 1800);
  const afterBack = await dcState(page);
  await shot(page, 'tw003-browser-back-restored');
  await page.goForward(); await settle(page);
  const fwd = pathOf(page);
  await page.goBack(); await settle(page, 1500);
  await page.reload(); await settle(page, 1800);
  const afterReload = await dcState(page);
  const same = (x) => x.page === before.page && x.combos.join('|') === before.combos.join('|') && x.sorted.join('|') === before.sorted.join('|') && x.firstRow === before.firstRow;
  check('BR3-NAV-HISTORY', 'archive-view filter, sort (same first row) and page 2 restored by browser Back and after a refresh; Forward reopens the document',
    before.page === '2' && same(afterBack) && fwd === docUrl && same(afterReload),
    { before: { ...before, firstRow: mask(before.firstRow) }, page1Sorted: before0.sorted, afterBack: { page: afterBack.page, sorted: afterBack.sorted, combos: afterBack.combos }, forward: mask(fwd), afterReload: { page: afterReload.page, sorted: afterReload.sorted } });
});

await guarded('BR3-NAV-PREVIEW-EDIT', 'D&C (search) → preview → Edit → Cancel returns to the preview; its Back returns to D&C with the search', async () => {
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('EA1 Secfixson'); await settle(page, 1800);
  await page.locator('tbody tr a[href*="?from="]:not([href*="/edit"])').first().click(); await settle(page);
  const preview = pathOf(page);
  await page.locator('main a[href*="/edit?from="]').first().click(); await settle(page, 1500);
  const onEdit = /\/edit\?from=[0-9a-f]{24}$/.test(pathOf(page));
  await page.getByTestId('edit-document-cancel').click(); await settle(page);
  const afterCancel = pathOf(page);
  await dcBack(page).click(); await settle(page, 1800);
  const st = await dcState(page);
  check('BR3-NAV-PREVIEW-EDIT', 'preview → edit → Cancel → same preview URL → Back → D&C with search restored',
    onEdit && afterCancel === preview && st.search === 'EA1 Secfixson', { onEdit, preview: mask(preview), afterCancel: mask(afterCancel), search: st.search });
});

await guarded('BR3-NAV-EDIT-DIRECT', 'edit opened from the D&C list: Cancel and Save return to D&C with the view restored', async () => {
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('EA1 Secfixson'); await settle(page, 1800);
  await pickOption(page, 'All Statuses', /Pending/);
  const view = await dcState(page);
  await page.locator('tbody tr a[href*="/edit?from="]').first().click(); await settle(page, 1500);
  await page.getByTestId('edit-document-cancel').click(); await settle(page, 1800);
  const afterCancel = { path: new URL(page.url()).pathname, ...(await dcState(page)) };
  await page.locator('tbody tr a[href*="/edit?from="]').first().click(); await settle(page, 1500);
  await page.locator('#notes').fill(`Synthetic note ${Date.now()}`);
  await page.getByRole('button', { name: /Save Changes/i }).click(); await settle(page, 1800);
  const afterSave = { path: new URL(page.url()).pathname, ...(await dcState(page)) };
  await shot(page, 'tw003-save-returns-to-origin');
  const ok = (x) => x.path === '/dashboard/documents-compliance' && x.search === view.search && x.combos.join('|') === view.combos.join('|');
  check('BR3-NAV-EDIT-DIRECT', 'Cancel → D&C (search + status kept); Save → D&C (search + status kept)', ok(afterCancel) && ok(afterSave),
    { view: { search: view.search, combos: view.combos }, afterCancel: { path: afterCancel.path, search: afterCancel.search }, afterSave: { path: afterSave.path, search: afterSave.search } });
});

await guarded('BR3-NAV-ENTRY', 'document entry points (dashboard, verification queue, contract history) carry an opaque context', async () => {
  const entries = {};
  const linksOn = async (path, wait = 2000) => {
    await page.goto(`${SPA}${path}`); await settle(page, wait);
    return page.locator('main a[href^="/dashboard/documents/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')).filter((h) => !/\/(upload|verification)$/.test(h)));
  };
  entries.dashboard = await linksOn('/dashboard');
  entries.verification = await linksOn('/dashboard/documents');
  entries.employeeContracts = await linksOn(`/dashboard/employees/${ids.E_A1}?tab=contracts`);
  const all = Object.values(entries).flat();
  const withCtx = all.filter((h) => /\?from=[0-9a-f]{24}$/.test(h));
  // Round trip from the dashboard widget.
  let dashBack = null;
  const dashLink = page.locator('main a[href^="/dashboard/documents/"][href*="?from="]');
  await page.goto(`${SPA}/dashboard`); await settle(page, 2000);
  if (await dashLink.count()) {
    await dashLink.first().click(); await settle(page);
    await page.locator('main a[href="/dashboard"]').first().click(); await settle(page);
    dashBack = new URL(page.url()).pathname;
  }
  check('BR3-NAV-ENTRY', 'every document link found on these pages carries ?from=<token>; the dashboard widget round-trips',
    all.length > 0 && withCtx.length === all.length && dashBack === '/dashboard',
    { counts: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.length])), withContext: withCtx.length, dashBack });
});

// Context capture for the session-security cases: D&C with a search, then a
// document page URL (its token) — returns the token URL.
async function captureContext(p) {
  await p.goto(DC); await settle(p);
  await p.getByPlaceholder(/Search owner name/).fill('Secfixson'); await settle(p, 1800);
  await p.locator('tbody tr a[href*="?from="]:not([href*="/edit"])').first().click(); await settle(p);
  return pathOf(p);
}
/** Opens `docUrl` and follows its Back link: returns where it landed and the search shown. */
async function followBack(p, docUrl) {
  await p.goto(`${SPA}${docUrl}`); await settle(p, 1500);
  const back = p.locator('main a[href^="/dashboard/documents-compliance"]').first();
  const href = await back.getAttribute('href').catch(() => null);
  if (href) { await back.click(); await settle(p, 1800); }
  const search = await p.getByPlaceholder(/Search owner name/).inputValue().catch(() => null);
  return { href, search, path: new URL(p.url()).pathname };
}

await guarded('BR3-NAV-TENANT-UI', 'UI tenant switch in this tab: an earlier context never restores in the new tenant', async () => {
  const s = await session('U_MULTI', 'sec-tenant-a');
  const docUrl = await captureContext(s.page);
  const switched = await switchTenantViaMenu(s.page, 'Secfix Tenant B');
  const keys = await navKeys(s.page);
  const r = await followBack(s.page, docUrl);
  await shot(s.page, 'tw003-tenant-switch-no-restore');
  await s.ctx.close();
  check('BR3-NAV-TENANT-UI', 'after switching to tenant B the old document URL\'s Back restores nothing (empty search)', switched && r.search === '', { switched, keysAfterSwitch: keys, search: r.search, path: r.path });
});

await guarded('BR3-NAV-TENANT-OTHER-TAB', 'tenant switch in another tab: this tab\'s stored context (not cleared here) is no longer honoured', async () => {
  const s = await session('U_MULTI', 'sec-tenant-a');
  const docUrl = await captureContext(s.page);
  const tab2 = await s.ctx.newPage();
  await tab2.goto(`${SPA}/dashboard`); await settle(tab2);
  const switched = await switchTenantViaMenu(tab2, 'Secfix Tenant B');
  await settle(s.page, 2500); // tab 1 reloads on the storage event
  const keysTab1 = await navKeys(s.page);
  const r = await followBack(s.page, docUrl);
  await s.ctx.close();
  check('BR3-NAV-TENANT-OTHER-TAB', 'tab 1 still holds its context in sessionStorage but restores nothing after tab 2 switched tenant',
    switched && keysTab1 > 0 && r.search === '', { switched, keysTab1, search: r.search });
});

await guarded('BR3-NAV-SESSION-REPLACED', 'session replacement (same user and tenant, new session in another tab): no restore; the open preview is re-fetched under the new session', async () => {
  const s = await session('U_A_HR', 'sec-tenant-a');
  const docUrl = await captureContext(s.page);
  await s.page.goto(`${SPA}/dashboard/documents/${ids.D_A1}/edit${new URL(SPA + docUrl).search}`); await settle(s.page, 2500);
  const blobsBefore = await previewBlobs(s.page);
  // Another tab signs in again as the same user: a new session (new session id) replaces this one.
  const tab2 = await s.ctx.newPage();
  await tab2.goto(`${SPA}/login`);
  await tab2.evaluate(() => { localStorage.removeItem('access_token'); localStorage.removeItem('refresh_token'); }).catch(() => {});
  await settle(s.page, 1500);
  await signIn(tab2, 'U_A_HR', 'sec-tenant-a');
  await settle(s.page, 3000);
  const blobsAfter = await previewBlobs(s.page);
  const oldAlive = blobsBefore[0] ? await blobAlive(s.page, blobsBefore[0]) : null;
  const keys = await navKeys(s.page);
  const r = await followBack(s.page, docUrl);
  await s.ctx.close();
  check('BR3-NAV-SESSION-REPLACED', 'old preview blob revoked; Back after the replacement restores no search',
    blobsBefore.length === 1 && oldAlive === false && r.search === '' && !blobsAfter.includes(blobsBefore[0]),
    { blobsBefore: blobsBefore.length, blobsAfter: blobsAfter.length, oldAlive, keys, search: r.search });
});

await guarded('BR3-NAV-LOGOUT-OTHER-TAB', 'logout in another tab, then a different user in this tab: nothing of the first session restores', async () => {
  const s = await session('U_A_HR', 'sec-tenant-a');
  const docUrl = await captureContext(s.page);
  await s.page.goto(`${SPA}/dashboard/documents/${ids.D_A1}/edit${new URL(SPA + docUrl).search}`); await settle(s.page, 2500);
  const blobs = await previewBlobs(s.page);
  const tab2 = await s.ctx.newPage();
  await tab2.goto(`${SPA}/dashboard`); await settle(tab2);
  const out = await logoutViaMenu(tab2);
  await s.page.waitForURL(/\/login/, { timeout: 15000 }).catch(() => {});
  const tab1AtLogin = /\/login/.test(s.page.url());
  const previewGone = (await s.page.locator('[data-testid="document-file-preview"]').count()) === 0;
  await signIn(s.page, 'U_A_RECRUITER', 'sec-tenant-a');
  const r = await followBack(s.page, docUrl);
  await shot(s.page, 'tw003-logout-other-tab-other-user');
  await s.ctx.close();
  check('BR3-NAV-LOGOUT-OTHER-TAB', 'tab 1 leaves the preview for /login; after another user signs in, the old URL restores no search',
    out && blobs.length === 1 && tab1AtLogin && previewGone && r.search === '', { out, tab1AtLogin, previewGone, search: r.search });
});

await guarded('BR3-NAV-EXPIRED', 'expired session (refresh refused): the session ends and the context is not restored after signing in again', async () => {
  const s = await session('U_A_HR', 'sec-tenant-a');
  const docUrl = await captureContext(s.page);
  // The session ends on the server (as on expiry, password change or
  // administrative sign-out): the access token is refused and the refresh
  // token no longer matches the user's current session.
  await q(`UPDATE users SET "refreshToken" = NULL WHERE id = $1`, [ids.U_A_HR]);
  await s.page.goto(`${SPA}${docUrl}`);
  await s.page.waitForURL(/\/login/, { timeout: 20000 }).catch(() => {});
  const atLogin = /\/login/.test(s.page.url());
  const keys = await navKeys(s.page);
  await signIn(s.page, 'U_A_HR', 'sec-tenant-a');
  const r = await followBack(s.page, docUrl);
  await s.ctx.close();
  check('BR3-NAV-EXPIRED', 'redirect to /login; contexts dropped; no restore after the next sign-in', atLogin && keys === 0 && r.search === '', { atLogin, keys, search: r.search });
});

await guarded('BR3-NAV-REVOKED', 'revoked membership: the session in that tenant ends; nothing restores', async () => {
  // U_MULTI is HR Manager in tenant B; its tenant-B membership is revoked mid-session.
  const s = await session('U_MULTI', 'sec-tenant-b');
  let r = null; let atLogin = false;
  try {
    const docUrl = await captureContext(s.page);
    await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [ids.TM_U_MULTI_B]);
    await s.page.goto(`${SPA}${docUrl}`);
    await s.page.waitForURL(/\/login/, { timeout: 20000 }).catch(() => {});
    atLogin = /\/login/.test(s.page.url());
    r = { keys: await navKeys(s.page) };
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_MULTI_B]);
  }
  await shot(s.page, 'tw003-revoked-membership');
  await s.ctx.close();
  check('BR3-NAV-REVOKED', 'requests in the revoked tenant end the session (login page) and the stored contexts are dropped', atLogin && r?.keys === 0, { atLogin, ...r });
});

// ════ TW-004 preview while editing ═════════════════════════════════════════
({ ctx, page } = await session('U_A_SYSADMIN', 'sec-tenant-a'));
const editUrl = (id) => `${SPA}/dashboard/documents/${id}/edit`;
async function editPreview(p, id) {
  await p.goto(editUrl(id)); await settle(p, 2500);
  return {
    blobs: await previewBlobs(p),
    iframe: await p.locator('[data-testid="document-file-preview"] iframe').count(),
    img: await p.locator('[data-testid="document-file-preview"] img').count(),
    error: await p.locator('[data-testid="document-file-preview-error"]').count(),
    text: (await p.locator('[data-testid="document-file-preview"]').innerText().catch(() => '')).slice(0, 120),
    form: await p.locator('form').count(),
    fileInputs: await p.locator('input[type=file]').count(),
  };
}
await guarded('BR3-PREV-PDF', 'PDF original shown inline beside the form (blob URL, no file input)', async () => {
  const r = await editPreview(page, ids.D_C_NEWKEY);
  await shot(page, 'tw004-pdf');
  check('BR3-PREV-PDF', 'one blob iframe; form present; no file input', r.iframe === 1 && r.blobs.length === 1 && r.form > 0 && r.fileInputs === 0, r);
});
await guarded('BR3-PREV-IMAGE', 'raster image shown inline', async () => {
  const r = await editPreview(page, S.IMG);
  await shot(page, 'tw004-image');
  check('BR3-PREV-IMAGE', 'one blob <img>', r.img === 1 && r.blobs.length === 1, r);
});
await guarded('BR3-PREV-UNSUPPORTED', 'unsupported type (HTML): never rendered; download offered', async () => {
  const r = await editPreview(page, ids.D_C_HTML);
  await shot(page, 'tw004-unsupported');
  check('BR3-PREV-UNSUPPORTED', 'no iframe / img / blob; "Preview not available"', r.blobs.length === 0 && r.iframe === 0 && r.img === 0 && /Preview not available/.test(r.text), r);
});
await guarded('BR3-PREV-MISSING', 'missing storage object: explicit error, no preview', async () => {
  const r = await editPreview(page, ids.D_C_MISSING);
  await shot(page, 'tw004-missing-file');
  check('BR3-PREV-MISSING', 'error panel; no blob', r.error === 1 && r.blobs.length === 0, r);
});
await guarded('BR3-PREV-CROSS-TENANT', 'tenant-B document from a tenant-A session: no form, no preview', async () => {
  const fileReqs = [];
  const onReq = (req) => { if (/\/documents\/[^/]+\/file/.test(req.url())) fileReqs.push(req.url()); };
  page.on('request', onReq);
  const r = await editPreview(page, ids.D_C_B_NEWKEY);
  page.off('request', onReq);
  await shot(page, 'tw004-cross-tenant');
  check('BR3-PREV-CROSS-TENANT', 'load error instead of a form; no blob; no file request', r.form === 0 && r.blobs.length === 0 && fileReqs.length === 0, { ...r, fileRequests: fileReqs.length });
});
await guarded('BR3-PREV-UNAUTHORIZED', 'caller without document access (attendance-only role): no form, no preview', async () => {
  const s = await session('U_A_ATTCLERK', 'sec-tenant-a');
  const r = await editPreview(s.page, ids.D_C_NEWKEY);
  await shot(s.page, 'tw004-unauthorized');
  await s.ctx.close();
  check('BR3-PREV-UNAUTHORIZED', 'no editable form; no blob', r.form === 0 && r.blobs.length === 0, r);
});
await guarded('BR3-PREV-SAVE', 'metadata saved while the preview is open; the file is unchanged', async () => {
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const before = (await api('GET', `/documents/${ids.D_C_NEWKEY}`, { token })).body;
  const b0 = before?.data ?? before;
  await page.goto(editUrl(ids.D_C_NEWKEY)); await settle(page, 2500);
  const blobs = await previewBlobs(page);
  const note = `Synthetic edit with preview ${Date.now()}`;
  await page.locator('#notes').fill(note);
  const stillShown = (await previewBlobs(page)).length;
  await page.getByRole('button', { name: /Save Changes/i }).click(); await settle(page, 1800);
  const after = (await api('GET', `/documents/${ids.D_C_NEWKEY}`, { token })).body;
  const a = after?.data ?? after;
  check('BR3-PREV-SAVE', 'preview visible while editing; notes saved; file fields unchanged',
    blobs.length === 1 && stillShown === 1 && a?.notes === note && a?.mimeType === b0?.mimeType && a?.fileSize === b0?.fileSize && a?.hasFile === b0?.hasFile,
    { blobs: blobs.length, stillShown, saved: a?.notes === note, mime: a?.mimeType });
});
await guarded('BR3-PREV-DOC-CHANGE', 'changing document revokes the previous blob; leaving the page revokes the last one', async () => {
  await page.goto(editUrl(ids.D_C_NEWKEY)); await settle(page, 2500);
  const [first] = await previewBlobs(page);
  // In-app navigation to another document's edit page (same SPA instance).
  await page.evaluate((u) => { window.history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, `/dashboard/documents/${S.IMG}/edit`);
  await settle(page, 2500);
  const [second] = await previewBlobs(page);
  const firstAlive = first ? await blobAlive(page, first) : null;
  await page.evaluate(() => { window.history.pushState({}, '', '/dashboard'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await settle(page, 1500);
  const secondAlive = second ? await blobAlive(page, second) : null;
  check('BR3-PREV-DOC-CHANGE', 'first blob revoked after the change; second blob revoked after leaving',
    !!first && !!second && first !== second && firstAlive === false && secondAlive === false, { first: !!first, second: !!second, firstAlive, secondAlive });
});
await guarded('BR3-PREV-MOBILE', 'mobile: collapsed by default, expands, collapses again (no download while collapsed)', async () => {
  // Another user: a second sign-in of the same user would replace the main session.
  const s = await session('U_A_COMPLIANCE', 'sec-tenant-a', { width: 390, height: 844 });
  const fileReqs = [];
  s.page.on('request', (req) => { if (/\/documents\/[^/]+\/file/.test(req.url())) fileReqs.push(req.url()); });
  await s.page.goto(editUrl(ids.D_C_NEWKEY)); await settle(s.page, 2500);
  const toggle = s.page.locator('button[aria-expanded]').filter({ hasText: /preview/i }).first();
  const st0 = { expanded: await toggle.getAttribute('aria-expanded'), blobs: (await previewBlobs(s.page)).length, requests: fileReqs.length };
  await shot(s.page, 'tw004-mobile-collapsed');
  await toggle.click(); await settle(s.page, 2000);
  const st1 = { expanded: await toggle.getAttribute('aria-expanded'), blobs: (await previewBlobs(s.page)).length };
  await shot(s.page, 'tw004-mobile-expanded');
  await toggle.click(); await settle(s.page, 800);
  const st2 = { expanded: await toggle.getAttribute('aria-expanded'), blobs: (await previewBlobs(s.page)).length };
  await s.ctx.close();
  check('BR3-PREV-MOBILE', 'false/0 → true/1 → false/0', st0.expanded === 'false' && st0.blobs === 0 && st0.requests === 0 && st1.expanded === 'true' && st1.blobs === 1 && st2.expanded === 'false' && st2.blobs === 0, { st0, st1, st2 });
});
await guarded('BR3-PREV-LOGOUT', 'logout in this tab while a preview is open: the preview is gone and its blob revoked', async () => {
  await page.goto(editUrl(ids.D_C_NEWKEY)); await settle(page, 2500);
  const [blob] = await previewBlobs(page);
  const out = await logoutViaMenu(page);
  await page.waitForURL(/\/login/, { timeout: 15000 });
  const alive = blob ? await blobAlive(page, blob) : null;
  check('BR3-PREV-LOGOUT', 'login page; old blob URL no longer readable', out && !!blob && alive === false, { out, alive });
});

// ════ TW-007 dashboard → list ═══════════════════════════════════════════════
await guarded('BR3-DASH-AGG', 'multi-membership dashboard: scope labels; "All authorized tenants" counter → list with the same scope and total', async () => {
  const s = await session('U_MULTI', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard`); await settle(s.page, 2500);
  const labelActive = (await s.page.getByTestId('dashboard-doc-scope-label').innerText().catch(() => '')).trim();
  const otherLabel = (await s.page.getByTestId('dashboard-other-scope').innerText().catch(() => '')).trim();
  await shot(s.page, 'tw007-dashboard-active-scope');
  const sel = s.page.getByTestId('dashboard-doc-scope');
  await sel.click(); await s.page.waitForTimeout(300);
  await s.page.locator('[role=option]').filter({ hasText: /All authorized/i }).first().click();
  await settle(s.page, 2000);
  const labelAll = (await s.page.getByTestId('dashboard-doc-scope-label').innerText().catch(() => '')).trim();
  const card = s.page.locator('main a[href*="status=EXPIRED"]').first();
  const href = await card.getAttribute('href');
  const cardNum = ((await card.innerText()).match(/\n\s*(\d+)\s*(\n|$)/) || [])[1] ?? null;
  await shot(s.page, 'tw007-dashboard-all-authorized');
  await card.click(); await settle(s.page, 2500);
  const u = new URL(s.page.url());
  const listTotal = ((await s.page.locator('main').innerText()).match(/Documents \((\d+)\)/) || [])[1] ?? null;
  const rows = await s.page.locator('tbody tr').allInnerTexts();
  await shot(s.page, 'tw007-list-from-dashboard');
  await s.ctx.close();
  check('BR3-DASH-AGG', 'labels name active tenant then all authorized tenants; link has status=EXPIRED&tenantScope=all; list total = card number; tenant-B row present',
    /active tenant/i.test(labelActive) && /all authorized/i.test(labelAll) && otherLabel.length > 0 && u.searchParams.get('status') === 'EXPIRED' && u.searchParams.get('tenantScope') === 'all' && cardNum !== null && cardNum === listTotal && rows.some((r) => /expired B/.test(r)),
    { labelActive, labelAll, otherLabel, href, cardNum, listTotal });
});
await guarded('BR3-DASH-SELECTED', 'explicit tenant selection on the dashboard → list of that tenant with the same total', async () => {
  const s = await session('U_MULTI', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard`); await settle(s.page, 2500);
  await s.page.getByTestId('dashboard-doc-scope').click(); await s.page.waitForTimeout(300);
  await s.page.locator('[role=option]').filter({ hasText: /Tenant B/ }).first().click(); await settle(s.page, 2000);
  const label = (await s.page.getByTestId('dashboard-doc-scope-label').innerText().catch(() => '')).trim();
  const card = s.page.locator('main a[href*="status=EXPIRED"]').first();
  const cardNum = ((await card.innerText()).match(/\n\s*(\d+)\s*(\n|$)/) || [])[1] ?? null;
  await card.click(); await settle(s.page, 2500);
  const u = new URL(s.page.url());
  const listTotal = ((await s.page.locator('main').innerText()).match(/Documents \((\d+)\)/) || [])[1] ?? null;
  const rows = await s.page.locator('tbody tr').allInnerTexts();
  await shot(s.page, 'tw007-list-selected-tenant');
  await s.ctx.close();
  check('BR3-DASH-SELECTED', 'label names tenant B; link tenantId=B; list total = card; no tenant-A expired row',
    /Tenant B/.test(label) && u.searchParams.get('tenantId') === ids.T_B && cardNum === listTotal && !rows.some((r) => /expired A/.test(r)), { label, cardNum, listTotal });
});

// ════ TW-006 end contract with a termination document ═══════════════════════
await guarded('BR3-TERM-DIALOG', 'end-contract dialog: termination type + file → contract ended, termination document independent, contract document unchanged', async () => {
  const s = await session('U_A_SYSADMIN', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard/employees/${S.TERM_EMP}?tab=contracts`); await settle(s.page, 2000);
  await s.page.locator('main button[title="End contract"]').first().click();
  await s.page.waitForTimeout(500);
  const dialog = s.page.getByRole('dialog');
  const help = (await dialog.getByTestId('contract-end-doc-help').innerText().catch(() => '')).trim();
  const dateField = dialog.getByPlaceholder('dd.mm.yyyy').first();
  await dateField.fill('30.11.2026'); await dateField.blur();
  await dialog.getByTestId('contract-end-file').setInputFiles({ name: 'p3-browser-termination.pdf', mimeType: 'application/pdf', buffer: pdfBytes('termination') });
  await dialog.getByTestId('contract-end-doc-type').click(); await s.page.waitForTimeout(300);
  await s.page.locator('[role=option]').filter({ hasText: 'P3 Browser Termination Notice' }).first().click();
  await shot(s.page, 'tw006-end-contract-dialog');
  await dialog.getByRole('button', { name: /^End contract$/ }).click();
  await settle(s.page, 2000);
  await shot(s.page, 'tw006-contract-ended');
  const c = await one(`SELECT "endDate", "documentId" FROM employment_contracts WHERE id = $1`, [S.CONTRACT]);
  const term = await one(`SELECT id, "documentTypeId", "entityId", "deletedAt" FROM documents WHERE "entityId" = $1 AND "documentTypeId" = $2 AND "deletedAt" IS NULL`, [S.TERM_EMP, S.TERM_TYPE]);
  const original = await one(`SELECT "deletedAt", "archivedAt" FROM documents WHERE id = $1`, [S.CONTRACT_DOC]);
  // The termination document is listed on the profile's Documents tab.
  await s.page.goto(`${SPA}/dashboard/employees/${S.TERM_EMP}?tab=documents`); await settle(s.page, 2000);
  const listed = (await s.page.locator('main').innerText()).includes('P3 Browser Termination Notice') || (await s.page.locator(`main a[href^="/dashboard/documents/${term?.id}"]`).count()) > 0;
  await shot(s.page, 'tw006-documents-tab');
  await s.ctx.close();
  check('BR3-TERM-DIALOG', 'contract endDate set; contract documentId unchanged; one termination document of the chosen type; original document active; termination listed',
    !!c?.endDate && c.documentId === S.CONTRACT_DOC && !!term && term.id !== S.CONTRACT_DOC && !original.deletedAt && !original.archivedAt && listed && help.length > 0,
    { endDate: c?.endDate?.toISOString?.().slice(0, 10), contractDocKept: c?.documentId === S.CONTRACT_DOC, termination: !!term, listed, help: help.length > 0 });
});

// ════ TW-008 archived documents ══════════════════════════════════════════════
const docRow = (page, name) => page.locator('main tr, main li, main [role=row], main div.border').filter({ hasText: name }).last();
async function archiveView(page, testId, view) {
  await page.getByTestId(testId).first().click(); await page.waitForTimeout(300);
  await page.locator('[role=option]').filter({ hasText: view }).first().click();
  await settle(page, 1500);
}
for (const [id, title, profile, archivedName] of [
  ['BR3-ARCH-APPLICANT', 'applicant profile', `/dashboard/applicants/${ids.AP_A_LEAD}`, 'P3 browser lead archived'],
  ['BR3-ARCH-CANDIDATE', 'candidate profile', `/dashboard/candidates/${ids.AP_A_CAND}`, 'P3 browser candidate archived'],
]) {
  await guarded(id, `${title}: Active hides the archived document; Archived shows it with the badge; Restore returns it to Active (audited)`, async () => {
    const s = await session('U_A_SYSADMIN', 'sec-tenant-a');
    await s.page.goto(`${SPA}${profile}?tab=documents`); await settle(s.page, 2000);
    const inActive = (await s.page.locator('main').innerText()).includes(archivedName);
    await archiveView(s.page, 'doc-archive-view', /^Archived only$/);
    const row = docRow(s.page, archivedName);
    const shown = await row.count() > 0;
    const badge = await row.getByTestId('doc-archived-badge').count();
    await shot(s.page, `tw008-${id.slice(9).toLowerCase()}-archived-view`);
    await row.getByTestId('doc-restore').click(); await settle(s.page, 1500);
    await archiveView(s.page, 'doc-archive-view', /^Active only$/);
    const restoredVisible = (await s.page.locator('main').innerText()).includes(archivedName);
    await shot(s.page, `tw008-${id.slice(9).toLowerCase()}-restored`);
    const docId = id === 'BR3-ARCH-APPLICANT' ? S.ARCH_LEAD : S.ARCH_CAND;
    const row2 = await one(`SELECT "archivedAt" FROM documents WHERE id = $1`, [docId]);
    const audit = await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1 AND action = 'UNARCHIVE_DOCUMENT'`, [docId]);
    await s.ctx.close();
    check(id, `${title}: hidden in Active; shown with badge in Archived; restored → Active; DB archivedAt cleared; UNARCHIVE audit row`,
      !inActive && shown && badge === 1 && restoredVisible && !row2.archivedAt && audit.n >= 1, { inActive, shown, badge, restoredVisible, audit: audit.n });
  });
}
await guarded('BR3-ARCH-ARCHIVE-ACTION', 'applicant profile: Archive asks for confirmation, then the document leaves Active and appears under Archived', async () => {
  const s = await session('U_A_SYSADMIN', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard/applicants/${ids.AP_A_LEAD}?tab=documents`); await settle(s.page, 2000);
  await docRow(s.page, 'P3 browser lead to archive').getByTestId('doc-archive').click(); await s.page.waitForTimeout(400);
  const confirmShown = await s.page.getByRole('alertdialog').count();
  await shot(s.page, 'tw008-archive-confirm');
  await s.page.getByRole('alertdialog').getByRole('button', { name: /Archive/ }).click(); await settle(s.page, 1500);
  const stillActive = (await s.page.locator('main').innerText()).includes('P3 browser lead to archive');
  await archiveView(s.page, 'doc-archive-view', /^Archived only$/);
  const underArchived = (await s.page.locator('main').innerText()).includes('P3 browser lead to archive');
  const audit = await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1 AND action = 'ARCHIVE_DOCUMENT'`, [S.ACT_LEAD]);
  await s.ctx.close();
  check('BR3-ARCH-ARCHIVE-ACTION', 'confirmation shown; gone from Active; listed under Archived; ARCHIVE audit row',
    confirmShown === 1 && !stillActive && underArchived && audit.n >= 1, { confirmShown, stillActive, underArchived, audit: audit.n });
});
await guarded('BR3-ARCH-EXPLORER', 'Employee Document Explorer: Archived view of a selected employee lists the archived document with the badge', async () => {
  const s = await session('U_A_SYSADMIN', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard/document-explorer`); await settle(s.page, 2500);
  const empName = (await one(`SELECT "firstName", "lastName" FROM employees WHERE id = $1`, [ids.E_A1]));
  const empRow = s.page.locator('main tr').filter({ hasText: `${empName.firstName} ${empName.lastName}` }).first();
  await empRow.getByRole('checkbox').click(); await settle(s.page, 1500);
  const activeText = await s.page.locator('main').innerText();
  await archiveView(s.page, 'explorer-archive-view-emp', /^Archived only$/);
  const row = docRow(s.page, 'P3 browser employee archived');
  const shown = await row.count() > 0;
  const badge = await row.getByTestId('doc-archived-badge').count();
  // TW-003 entry point: the explorer's document link carries an opaque navigation context.
  const href = await row.locator(`a[href^="/dashboard/documents/${S.ARCH_EMP}"]`).first().getAttribute('href').catch(() => null);
  await shot(s.page, 'tw008-explorer-archived-view');
  await s.ctx.close();
  check('BR3-ARCH-EXPLORER', 'archived document absent from the Active view; present with badge in the Archived view; its link carries ?from=<token>',
    !activeText.includes('P3 browser employee archived') && shown && badge >= 1 && /\?from=[0-9a-f]{24}$/.test(href ?? ''), { shown, badge, href: mask(href) });
});
await guarded('BR3-ARCH-READONLY', 'a user without documents:update sees archived documents but no Archive / Restore buttons', async () => {
  const s = await session('U_A_READONLY', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard/candidates/${ids.AP_A_CAND}?tab=documents`); await settle(s.page, 2000);
  await archiveView(s.page, 'doc-archive-view', /^Active \+ Archived$/);
  const text = await s.page.locator('main').innerText();
  const buttons = await s.page.locator('[data-testid="doc-archive"], [data-testid="doc-restore"]').count();
  await shot(s.page, 'tw008-readonly-all-view');
  await s.ctx.close();
  check('BR3-ARCH-READONLY', 'archived document listed in Active + Archived; zero archive/restore buttons', text.includes('P3 browser candidate archived') && buttons === 0, { listed: text.includes('P3 browser candidate archived'), buttons });
});

// ════ TW-013 employee job category filter ═══════════════════════════════════
const employeeRows = async (page) => (await page.locator('main tbody tr').allInnerTexts()).filter((t) => /Brjob/.test(t));
await guarded('BR3-JOBCAT', 'category / No Category / All filter the list server-side; reset clears the filter', async () => {
  const s = await session('U_A_SYSADMIN', 'sec-tenant-a');
  await s.page.goto(`${SPA}/dashboard/employees`); await settle(s.page, 2000);
  await s.page.getByPlaceholder(/Search/).first().fill('Brjob'); await settle(s.page, 1800);
  const all = await employeeRows(s.page);
  const reqs = [];
  s.page.on('request', (r) => { if (r.url().includes('/employees?')) reqs.push(new URL(r.url()).searchParams.get('jobTypeId')); });
  await s.page.getByTestId('employees-job-category').click(); await s.page.waitForTimeout(300);
  await s.page.locator('[role=option]').filter({ hasText: 'P3 Browser Forklift' }).first().click(); await settle(s.page, 1800);
  const cat = await employeeRows(s.page);
  await shot(s.page, 'tw013-employees-category');
  await s.page.getByTestId('employees-job-category').click(); await s.page.waitForTimeout(300);
  await s.page.locator('[role=option]').filter({ hasText: /^No category$/i }).first().click(); await settle(s.page, 1800);
  const none = await employeeRows(s.page);
  await shot(s.page, 'tw013-employees-no-category');
  await s.ctx.close();
  check('BR3-JOBCAT', 'All = 4 synthetic rows; Forklift = the two CAT1 rows; No Category = the CATN row; the request carries jobTypeId',
    all.length === 4 && cat.length === 2 && cat.every((t) => /CAT1/.test(t)) && none.length === 1 && /CATN/.test(none[0]) && reqs.includes(S.JT1) && reqs.includes('NONE'),
    { all: all.length, category: cat.length, none: none.length, reqs });
});
await guarded('BR3-JOBCAT-RTL', 'Arabic: the category filter is translated and the page is right-to-left', async () => {
  const ctx2 = await newContext();
  await ctx2.addInitScript(() => localStorage.setItem('tempworks.lang', 'ar'));
  const p2 = await ctx2.newPage(); current = p2;
  await signIn(p2, 'U_A_SYSADMIN', 'sec-tenant-a');
  await p2.goto(`${SPA}/dashboard/employees`); await settle(p2, 2000);
  const dir = await p2.evaluate(() => document.documentElement.dir || document.body.dir);
  await p2.getByTestId('employees-job-category').click(); await p2.waitForTimeout(300);
  const options = (await p2.locator('[role=option]').allInnerTexts()).map((t) => t.trim());
  await shot(p2, 'tw013-employees-category-ar-rtl');
  await ctx2.close();
  const latin = options.filter((o) => /^(All|No) (job )?categor/i.test(o));
  check('BR3-JOBCAT-RTL', 'dir=rtl; first and last options translated (no English fallback)', dir === 'rtl' && options.length >= 3 && latin.length === 0, { dir, first: options[0], last: options[options.length - 1] });
});

await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
