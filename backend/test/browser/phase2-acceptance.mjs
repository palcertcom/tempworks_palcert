// Phase 2 — browser-level acceptance checks (Playwright, synthetic data only).
//
// Runs against the environment started by serve-fixture.mjs (SPA on
// 127.0.0.1:5173, production-mode API on 127.0.0.1:39125, disposable
// fixture database). Each check records PASS / FAIL with the observed value;
// screenshots of the changed screens are written to <out-dir>.
//
//   node test/browser/phase2-acceptance.mjs <out-dir>
//
// Playwright is the pre-installed copy of the environment (not a project
// dependency; no manifest change).
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api, emailFor, ids, passwordFor } from '../security/lib/http.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser-out');
mkdirSync(OUT, { recursive: true });

const results = [];
function check(id, title, ok, observed) {
  results.push({ id, title, outcome: ok ? 'PASS' : 'FAIL', observed });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${title}${observed !== undefined ? ` (${JSON.stringify(observed)})` : ''}`);
}
let current = null;
async function guarded(id, title, fn) {
  try { await fn(); } catch (e) {
    if (current) await current.screenshot({ path: join(OUT, `FAILED-${id}.png`) }).catch(() => {});
    check(id, title, false, `error: ${e.message.split('\n')[0]}`);
  }
}

const browser = await chromium.launch();
async function session(label, company, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`${SPA}/login`);
  await page.fill('#company', company);
  await page.fill('#email', emailFor(label));
  await page.fill('#password', passwordFor(label));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  return { ctx, page };
}
/** Number shown on the KPI card labelled `label` (card text "Label  N"). */
async function kpi(page, label) {
  const text = await page.locator('main').innerText();
  const m = text.match(new RegExp(`(^|\\n)${label}\\s*\\n+\\s*(\\d+)`));
  return m ? m[2] : null;
}
const docRow = (page, name) => page.locator('tbody tr').filter({ has: page.locator(`[title="${name}"]`) }).first();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const settle = (page, ms = 1200) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));

let { page } = await session('U_A_SYSADMIN', 'sec-tenant-a');
current = page;
/** The API keeps its global throttle (100 requests / 60 s per client IP);
 *  a browser cannot spread its source address like the HTTP suite does, so
 *  the later sections start in a fresh throttle window. */
const throttleWindow = async () => {
  await page.waitForTimeout(61_000);
  ({ page } = await session('U_A_SYSADMIN', 'sec-tenant-a'));
  current = page;
};

// ── TW-010 / TW-011 / TW-014: Employees ─────────────────────────────────────
await guarded('BR-EMP-01', 'Employees: default status filter is Active; options per BD-26', async () => {
  await page.goto(`${SPA}/dashboard/employees`); await settle(page);
  const status = page.locator('[role=combobox]').first();
  const initial = (await status.textContent()).trim();
  await status.click(); await page.waitForTimeout(400);
  const options = (await page.locator('[role=option]').allTextContents()).map((t) => t.trim());
  await shot(page, 'tw011-employee-status-options');
  await page.keyboard.press('Escape');
  const want = ['Active', 'On Leave', 'Onboarding', 'Pending', 'Terminated'];
  const lower = options.map((o) => o.toLowerCase());
  const ok = initial === 'Active' && want.every((w) => lower.includes(w.toLowerCase()))
    && lower.some((o) => o.startsWith('all')) && !lower.includes('inactive') && !lower.includes('suspended');
  check('BR-EMP-01', 'default Active; ACTIVE/ON_LEAVE/ONBOARDING/PENDING/TERMINATED/All shown, INACTIVE/SUSPENDED hidden', ok, { initial, options });
});

await guarded('BR-EMP-02', 'Employees: full-name search with extra whitespace; KPI follows the filter', async () => {
  await page.goto(`${SPA}/dashboard/employees`); await settle(page);
  const search = page.getByPlaceholder(/Search by name/);
  await search.fill('  ea1    SECFIXSON ');
  await settle(page, 1500);
  const rows = await page.locator('tbody tr').allTextContents();
  const total = await kpi(page, 'Total');
  await shot(page, 'tw014-employee-fullname-search');
  check('BR-EMP-02', 'search "  ea1    SECFIXSON " finds EA1 Secfixson only; Total KPI = 1', rows.length === 1 && /EA1 Secfixson/.test(rows[0]) && total === '1', { rows: rows.length, total, first: rows[0]?.slice(0, 40) });
});

await guarded('BR-EMP-03', 'Employees: Reset restores Active', async () => {
  await page.goto(`${SPA}/dashboard/employees`); await settle(page);
  const status = page.locator('[role=combobox]').first();
  await status.click(); await page.locator('[role=option]').filter({ hasText: /^All/ }).first().click(); await settle(page);
  const changed = (await status.textContent()).trim();
  const reset = page.getByRole('button', { name: /Reset|Clear/i }).first();
  const hasReset = await reset.count();
  if (hasReset) { await reset.click(); await settle(page); }
  const after = (await status.textContent()).trim();
  check('BR-EMP-03', 'status All → Reset/Clear → Active', hasReset > 0 && changed !== 'Active' && after === 'Active', { changed, after, hasReset });
});

// ── TW-001 / TW-002: Documents & Compliance ────────────────────────────────
const DC = `${SPA}/dashboard/documents-compliance`;
await guarded('BR-DOC-01', 'D&C: owner full-name search (server-side)', async () => {
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('  ea1   secfixson ');
  await settle(page, 1800);
  const rows = await page.locator('tbody tr').allTextContents();
  await shot(page, 'tw001-documents-owner-search');
  const allOwned = rows.length > 0 && rows.every((r) => /EA1 Secfixson/i.test(r));
  check('BR-DOC-01', 'every row belongs to EA1 Secfixson; at least one row', allOwned && rows.some((r) => /SECFIX D_A1/.test(r)), { rows: rows.length });
});

await guarded('BR-DOC-02', 'D&C: Candidate entity filter (BD-17)', async () => {
  await page.goto(DC); await settle(page);
  const entity = page.locator('[role=combobox]').filter({ hasText: /All Entities/ }).first();
  await entity.click(); await page.waitForTimeout(300);
  const options = (await page.locator('[role=option]').allTextContents()).map((t) => t.trim());
  await shot(page, 'tw002-entity-filter-options');
  await page.locator('[role=option]').filter({ hasText: /^Candidate$/ }).first().click();
  await settle(page, 1800);
  const rows = await page.locator('tbody tr').allTextContents();
  await shot(page, 'tw002-candidate-filter');
  const noEmployees = rows.every((r) => !/Secfixson/.test(r) || !/\bE[AB]\d|ECA|EAV/.test(r.split('Secfixson')[0].slice(-12)));
  check('BR-DOC-02', 'options contain Applicant and Candidate; candidate filter lists only candidate-owned documents', options.includes('Candidate') && options.includes('Applicant') && noEmployees, { options, rows: rows.length });
});

// ── TW-003 / TW-004: navigation context and preview while editing ──────────
let docHref = null;
await guarded('BR-NAV-01', 'D&C → preview carries an opaque context; back restores search after refresh', async () => {
  // Phase 3 (REV-052): reloading D&C restores its own view (search, filters,
  // page). A goto to the URL already shown is a reload, so start from a new
  // history entry to get the default view the assertions below expect.
  await page.goto(`${SPA}/dashboard`); await settle(page);
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('EA1 Secfixson');
  await settle(page, 1800);
  const link = docRow(page, 'SECFIX D_A1').locator('a[href*="?from="]:not([href*="/edit"])').first();
  docHref = await link.getAttribute('href');
  await link.click(); await settle(page);
  const url = new URL(page.url());
  const token = url.searchParams.get('from') ?? '';
  await page.reload(); await settle(page);
  await shot(page, 'tw003-preview-with-context');
  // The page's own Back control (icon link in the header), not the sidebar entry.
  const back = page.locator('main a[href^="/dashboard/documents-compliance"]').first();
  await back.click(); await settle(page, 1800);
  const restored = await page.getByPlaceholder(/Search owner name/).inputValue();
  check('BR-NAV-01', 'URL holds only ?from=<24 hex>; after refresh Back returns to D&C with the search restored',
    /^[a-f0-9]{24}$/.test(token) && !/secfixson/i.test(page.url() + url.search) && new URL(page.url()).pathname === '/dashboard/documents-compliance' && restored === 'EA1 Secfixson',
    { token: token.replace(/./g, 'x').length, restored, back: new URL(page.url()).pathname });
});

await guarded('BR-NAV-02', 'tampered return context falls back to the default route (no open redirect)', async () => {
  const id = (docHref ?? '').split('/').pop()?.split('?')[0];
  await page.goto(`${SPA}/dashboard/documents/${id}?from=https%3A%2F%2Fevil.invalid`); await settle(page);
  const hrefs = await page.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href') || ''));
  check('BR-NAV-02', 'no link points outside the application', id && !hrefs.some((h) => /evil\.invalid|^\/\/|^https?:/.test(h)), { links: hrefs.length });
});

await guarded('BR-EDIT-01', 'Edit page: side-by-side preview on desktop; no file input', async () => {
  const id = (docHref ?? '').split('/').pop()?.split('?')[0];
  await page.goto(`${SPA}/dashboard/documents/${id}/edit`); await settle(page, 2500);
  const frames = await page.locator('iframe, img[src^="blob:"], object, embed').count();
  const fileInputs = await page.locator('input[type=file]').count();
  const grid = await page.locator('.lg\\:grid-cols-2').count();
  await shot(page, 'tw004-edit-desktop');
  check('BR-EDIT-01', 'two-column layout with an inline blob preview and no file input', grid > 0 && frames > 0 && fileInputs === 0, { grid, frames, fileInputs });
});

await guarded('BR-EDIT-02', 'Edit page: collapsible preview on mobile', async () => {
  const id = (docHref ?? '').split('/').pop()?.split('?')[0];
  // Own login: sharing the desktop session's refresh token would trip the
  // refresh-token reuse detection (SEC-27) and end both sessions.
  const { ctx, page: m } = await session('U_A_SYSADMIN', 'sec-tenant-a', { width: 390, height: 844 });
  await m.goto(`${SPA}/dashboard/documents/${id}/edit`); await settle(m, 2500);
  const toggle = m.locator('button[aria-expanded]').filter({ hasText: /preview/i }).first();
  const before = await toggle.getAttribute('aria-expanded');
  const framesBefore = await m.locator('iframe:visible, img[src^="blob:"]:visible, object:visible, embed:visible').count();
  await shot(m, 'tw004-edit-mobile-collapsed');
  await toggle.click(); await settle(m, 2000);
  const after = await toggle.getAttribute('aria-expanded');
  const framesAfter = await m.locator('iframe:visible, img[src^="blob:"]:visible, object:visible, embed:visible').count();
  await shot(m, 'tw004-edit-mobile-expanded');
  await ctx.close();
  check('BR-EDIT-02', 'collapsed by default (no preview loaded); expands on tap', before === 'false' && after === 'true' && framesBefore === 0 && framesAfter > 0, { before, after, framesBefore, framesAfter });
});

// ── TW-009: owner kept after verification; return to pending ───────────────
await throttleWindow();
await guarded('BR-VERIFY-01', 'verify keeps the owner; Return to pending with a reason', async () => {
  // The browser session's own token: a second API login of the same user
  // would end the browser session (one active session per user and client).
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const id = ids.D_A1;
  const cur = (await api('GET', `/documents/${id}`, { token })).body;
  const curDoc = cur?.data ?? cur;
  // Re-runs on the same environment: the document may already be verified.
  const v = curDoc?.status === 'VERIFIED' ? { status: 200, already: true } : await api('POST', `/documents/${id}/verify`, { token, body: {} });
  await page.goto(`${SPA}/dashboard/documents/${id}`); await settle(page, 1500);
  const ownerShown = await page.getByText(/EA1 Secfixson/).count();
  await shot(page, 'tw009-verified-owner');
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('EA1 Secfixson'); await settle(page, 1800);
  const row = docRow(page, 'SECFIX D_A1');
  await row.getByRole('button', { name: 'Return to pending' }).waitFor({ timeout: 15000 }).catch(() => {});
  const btn = row.getByRole('button', { name: 'Return to pending' });
  let dialogShown = false; let after = null;
  if (await btn.count()) {
    await btn.first().click();
    await page.locator('#revert-reason').waitFor({ timeout: 15000 });
    dialogShown = await page.getByRole('dialog').count() > 0;
    await page.locator('#revert-reason').fill('Synthetic acceptance check: documents re-check');
    await shot(page, 'tw009-return-to-pending-dialog');
    await page.getByRole('dialog').getByRole('button', { name: 'Return to pending' }).click();
    await settle(page, 1800);
    after = (await api('GET', `/documents/${id}`, { token })).body;
  }
  const doc = after?.data ?? after;
  check('BR-VERIFY-01', 'verify response 2xx, owner shown; dialog requires a reason; document back to PENDING with the same owner',
    v.status < 300 && ownerShown > 0 && dialogShown && doc?.status === 'PENDING' && doc?.entityId === ids.E_A1,
    { verify: v.status, ownerShown, dialogShown, status: doc?.status });
});

// ── TW-012: public form and conversion ─────────────────────────────────────
await throttleWindow();
await guarded('BR-EMERG-01', 'public application shows no emergency contact section', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(`${SPA}/apply`); await settle(p, 1500);
  const html = await p.content();
  await shot(p, 'tw012-public-apply');
  await ctx.close();
  check('BR-EMERG-01', 'no "Emergency" text on the public form', !/emergency/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), {});
});

await guarded('BR-EMERG-02', 'conversion dialog asks for the emergency contact as required', async () => {
  await page.goto(`${SPA}/dashboard/candidates/${ids.AP_A_CAND9 ?? ids.AP_A_CAND}`); await settle(page, 1500);
  await shot(page, 'tw012-candidate-profile');
  const convert = page.getByRole('button', { name: 'Convert to Employee' }).first();
  await convert.waitFor({ timeout: 20000 });
  await convert.click();
  // The conversion modal is a plain overlay (no dialog role; pre-existing).
  const confirmBtn = page.getByRole('button', { name: /Confirm Conversion/i });
  await confirmBtn.waitFor({ timeout: 10000 });
  const dlg = confirmBtn.locator('xpath=ancestor::div[contains(@class,"fixed")][1]');
  const text = await dlg.textContent();
  await shot(page, 'tw012-conversion-dialog');
  const disabled = await confirmBtn.isDisabled();
  check('BR-EMERG-02', 'dialog marks the emergency contact as required, explains what is missing and blocks confirmation',
    /Emergency Contact/.test(text ?? '') && /emergency contact is required/i.test(text ?? '') && disabled, { disabled });
  await page.keyboard.press('Escape');
});

// ── TW-003: profile origin and session end ─────────────────────────────────
await throttleWindow();
await guarded('BR-NAV-03', 'employee profile Documents tab → document → Back returns to the profile on the same tab', async () => {
  const profile = `/dashboard/employees/${ids.E_A1}`;
  await page.goto(`${SPA}${profile}?tab=documents`); await settle(page, 1800);
  const link = page.locator(`main a[href^="/dashboard/documents/${ids.D_A1}?from="]`).first();
  await link.waitFor({ timeout: 15000 });
  await link.click(); await settle(page);
  const onDoc = new URL(page.url()).pathname === `/dashboard/documents/${ids.D_A1}`;
  const back = page.locator(`main a[href^="${profile}"]`).first();
  const backHref = await back.getAttribute('href');
  await back.click(); await settle(page, 1500);
  const u = new URL(page.url());
  await shot(page, 'tw003-back-to-profile-tab');
  check('BR-NAV-03', 'the document opened from the profile; Back lands on the profile with ?tab=documents',
    onDoc && u.pathname === profile && u.searchParams.get('tab') === 'documents', { onDoc, backHref: backHref?.replace(/[0-9a-f-]{36}/g, '<id>'), landed: u.pathname.replace(/[0-9a-f-]{36}/g, '<id>') + u.search });
});

await guarded('BR-NAV-04', 'logout drops the stored contexts; an old context token restores nothing after a new login', async () => {
  await page.goto(DC); await settle(page);
  await page.getByPlaceholder(/Search owner name/).fill('EA1 Secfixson');
  await settle(page, 1800);
  const link = docRow(page, 'SECFIX D_A1').locator('a[href*="?from="]:not([href*="/edit"])').first();
  const href = await link.getAttribute('href');
  const stored = () => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('tw.navctx.')).length);
  const before = await stored();
  // Log out through the topbar user menu.
  let loggedOut = false;
  for (const trigger of await page.locator('header button[aria-haspopup="menu"]').all()) {
    await trigger.click(); await page.waitForTimeout(300);
    const item = page.getByRole('menuitem', { name: /Log ?out/i }).first();
    if (await item.count()) { await item.click(); loggedOut = true; break; }
    await page.keyboard.press('Escape');
  }
  await page.waitForURL(/\/login/, { timeout: 15000 });
  const afterLogout = await stored();
  // Same tab, new login.
  await page.fill('#company', 'sec-tenant-a');
  await page.fill('#email', emailFor('U_A_SYSADMIN'));
  await page.fill('#password', passwordFor('U_A_SYSADMIN'));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 }); await settle(page);
  await page.goto(`${SPA}${href}`); await settle(page);
  const back = page.locator('main a[href^="/dashboard/documents-compliance"]').first();
  await back.click(); await settle(page, 1800);
  const restored = await page.getByPlaceholder(/Search owner name/).inputValue();
  check('BR-NAV-04', 'contexts stored before logout are gone after it; the old token falls back to the default list with no restored search',
    loggedOut && before > 0 && afterLogout === 0 && restored === '' && new URL(page.url()).pathname === '/dashboard/documents-compliance',
    { loggedOut, before, afterLogout, restored });
});

await browser.close();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
