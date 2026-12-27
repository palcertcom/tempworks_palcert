// Phase 2B (doc 107 §8.2) — browser acceptance of the independent platform
// financial review. Playwright, the real SPA against the production-mode API
// of serve-fixture.mjs, the Phase 2A synthetic fixture (built and removed by
// this suite in the disposable secfix database), English and Arabic / RTL.
//
// A screen is never the only evidence: denials are also checked directly over
// HTTP, and the audit-failure scenario reads the audit table.
//
//   P2BBR-01  navigation: shown only to OPERATOR / SUPER with finance:read
//   P2BBR-02  direct URL access is denied (no rows, no successful request)
//   P2BBR-03  platform-wide view: label, scope, counts, per-currency totals
//   P2BBR-04  conflicts-only filter and the way back to all records
//   P2BBR-05  tenant filter (stored OR derived) with its explicit semantics
//   P2BBR-06  server paging (disjoint pages, previous / next)
//   P2BBR-07  Arabic / RTL (amounts stay LTR), every locale has the texts
//   P2BBR-08  permission revocation while the page is open
//   P2BBR-09  audit failure: localized error, no financial data
//   P2BBR-10  sign-out / identity change drops the data
//   P2BBR-11  tenant switch re-evaluates authority and drops the data
//
//   node test/browser/phase2b-acceptance.mjs <out-dir> [id-regex]
import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, payloadOf } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { readEnvFile } from '../security/lib/paths.mjs';
import { phase2aModel, buildPhase2aFixture, removePhase2aFixture } from '../security/lib/phase2a-fixture.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const API = `http://127.0.0.1:${process.env.SECFIX_PORT}`;
const OUT = resolve(process.argv[2] || '/tmp/tw-browser2b-out');
const ONLY = process.argv[3] ? new RegExp(process.argv[3]) : null;
mkdirSync(OUT, { recursive: true });
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LOCALES = ['en', 'ar', 'de', 'sk', 'ru', 'tr'];
const JSONOF = (l, ns) => JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${l}/${ns}.json`), 'utf8'));
const PASSWORD = readEnvFile().SECFIX_USER_PASSWORD;
const PATH = '/dashboard/platform/financial-review';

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

// ── throttle spreading (harness only; see phase3-acceptance.mjs) ────────────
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

// ── fixture ──────────────────────────────────────────────────────────────────
const M = phase2aModel();
await buildPhase2aFixture(M);
const SEED = (await one(`SELECT count(*)::int n FROM financial_records WHERE "deletedAt" IS NULL AND NOT (id = ANY($1::text[]))`, [M.fin.map((f) => f.id)])).n;
const CONFLICTS = new Set(M.fin.filter((f) => f.cat === 'conflict').map((f) => f.id));

const browser = await chromium.launch();
/** Review responses seen by a page: [status, url]. */
function watchReview(page) {
  const seen = [];
  page.on('response', (r) => { if (r.url().startsWith(`${API}/api/v1/platform/financial-review`)) seen.push(r.status()); });
  return seen;
}
async function signIn(page, key, company = 'p2a-redwater') {
  await page.goto(`${SPA}/login`);
  await page.fill('#company', company);
  await page.fill('#email', M.users[key].email);
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}
async function session(key, { lang = null, viewport = { width: 1440, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  if (lang) await ctx.addInitScript((l) => localStorage.setItem('tempworks.lang', l), lang);
  await ctx.route(`${API}/**`, (route) => forward(route).catch(() => route.abort()));
  const page = await ctx.newPage();
  current = page;
  const reviewStatuses = watchReview(page);
  await signIn(page, key);
  return { ctx, page, reviewStatuses };
}
const settle = (page, ms = 1500) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
const visit = async (page, path, ms = 2000) => { await page.goto(`${SPA}${path}`); await settle(page, ms); return new URL(page.url()).pathname; };
const navHrefs = (page) => page.$$eval('aside a[href]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
const tid = (page, id) => page.locator(`[data-testid="${id}"]`);
const rowIds = (page) => page.$$eval('[data-testid="pfr-row"]', (rs) => rs.map((r) => [r.getAttribute('data-record'), r.getAttribute('data-class')]));
const countBadge = async (page, c) => Number(((await tid(page, `pfr-count-${c}`).innerText().catch(() => '')).match(/(\d+)\s*$/) ?? [])[1] ?? NaN);
const dirOf = (page) => page.evaluate(() => document.documentElement.dir || document.body.dir);
const arabic = (t) => /[؀-ۿ]/.test(String(t));
async function pick(page, triggerId, optionText) {
  await tid(page, triggerId).click();
  await page.getByRole('option', { name: optionText }).first().click();
  await settle(page, 1200);
}
async function tokenOf(key) {
  const r = await api('POST', '/auth/login', { body: { email: M.users[key].email, password: PASSWORD } });
  const b = payloadOf(r) ?? {};
  return b.accessToken || b.access_token;
}
async function menuItem(page, re) {
  for (const trigger of await page.locator('header button[aria-haspopup="menu"]').all()) {
    await trigger.click(); await page.waitForTimeout(300);
    const item = page.getByRole('menuitem').filter({ hasText: re }).first();
    if (await item.count()) { await item.click(); await settle(page, 2000); return true; }
    await page.keyboard.press('Escape');
  }
  return false;
}
const EN = JSONOF('en', 'pages').platformFinancialReview;
const AR = JSONOF('ar', 'pages').platformFinancialReview;
const roleIdOf = async (key) => (await one(`SELECT "roleId" FROM users WHERE id = $1`, [M.users[key].id])).roleId;
const FINANCE_READ = `(SELECT id FROM permissions WHERE name = 'finance:read')`;

try {
  // ── 01 navigation ──────────────────────────────────────────────────────────
  await guarded('P2BBR-01-NAVIGATION', 'navigation entry only for OPERATOR / SUPER with finance:read', async () => {
    const out = {};
    for (const key of ['CREATOR', 'SUPER', 'SUPPORT', 'PA_REC', 'SYSADMIN', 'FIN', 'AGHR']) {
      const s = await session(key);
      await settle(s.page, 1200);
      out[key] = (await navHrefs(s.page)).includes(PATH);
      if (key === 'CREATOR') await shot(s.page, 'p2b-01-nav-operator-en');
      if (key === 'SUPPORT') await shot(s.page, 'p2b-01-nav-support-en');
      await s.ctx.close();
    }
    check('P2BBR-01-NAVIGATION', 'the Financial Review entry is shown to the OPERATOR and SUPER administrators with finance:read and hidden from SUPPORT, OPERATOR without finance:read, tenant System Admin, Finance and partner-agency HR',
      out.CREATOR && out.SUPER && !out.SUPPORT && !out.PA_REC && !out.SYSADMIN && !out.FIN && !out.AGHR, out);
  });

  // ── 02 direct access ───────────────────────────────────────────────────────
  await guarded('P2BBR-02-DIRECT-ACCESS-DENIED', 'direct URL access is denied', async () => {
    const out = {};
    for (const key of ['SUPPORT', 'PA_REC', 'SYSADMIN', 'FIN']) {
      const s = await session(key);
      await visit(s.page, PATH, 2500);
      const http = await api('GET', '/platform/financial-review', { token: await tokenOf(key) });
      out[key] = { denied: await tid(s.page, 'pfr-denied').count(), rows: (await rowIds(s.page)).length, ok200: s.reviewStatuses.filter((x) => x === 200).length, http: http.status };
      if (key === 'FIN') await shot(s.page, 'p2b-02-direct-access-finance-denied-en');
      await s.ctx.close();
    }
    check('P2BBR-02-DIRECT-ACCESS-DENIED', 'typing the URL shows the localized denied state with no rows and no successful review response; the API refuses the same users (403)',
      Object.values(out).every((x) => x.denied === 1 && x.rows === 0 && x.ok200 === 0 && x.http === 403), out);
  });

  // ── 03 platform view ───────────────────────────────────────────────────────
  let firstPage = [];
  await guarded('P2BBR-03-PLATFORM-VIEW', 'platform-wide view', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    const badge = await tid(s.page, 'pfr-platform-badge').innerText();
    const counts = { MATCHING: await countBadge(s.page, 'MATCHING'), INFERRED: await countBadge(s.page, 'INFERRED'), CONFLICT: await countBadge(s.page, 'CONFLICT'), UNRESOLVED: await countBadge(s.page, 'UNRESOLVED') };
    const totals = await s.page.locator('[data-testid^="pfr-total-"]').count();
    const conflictTotals = await s.page.locator('[data-testid$="-conflict"]').count();
    firstPage = await rowIds(s.page);
    const scope = await tid(s.page, 'pfr-scope').innerText();
    await shot(s.page, 'p2b-03-platform-view-en');
    await s.page.locator('[data-testid="pfr-rows"]').scrollIntoViewIfNeeded().catch(() => {});
    await shot(s.page, 'p2b-03-platform-rows-en');
    await s.ctx.close();
    check('P2BBR-03-PLATFORM-VIEW', 'the page is labelled platform-wide and read-only, shows the scope, the class counts (52 + seed matching, 2 inferred, 14 conflict, 0 unresolved), per-currency totals with a separate conflict group, and a first page of 25 rows; no edit, export or delete control',
      badge === EN.platformWide && scope.includes(EN.scope.platform) && counts.MATCHING === 52 + SEED && counts.INFERRED === 2 && counts.CONFLICT === 14 && counts.UNRESOLVED === 0
        && totals >= 3 && conflictTotals >= 3 && firstPage.length === 25,
      { badge, counts, totals, conflictTotals, rows: firstPage.length });
    const s2 = await session('CREATOR');
    await visit(s2.page, PATH, 2500);
    const mut = await s2.page.getByRole('button', { name: /export|delete|edit|save|download/i }).count();
    await s2.ctx.close();
    check('P2BBR-03b-READ-ONLY', 'no export, edit, delete, save or download control on the page', mut === 0, { mutatingButtons: mut });
  });

  // ── 04 conflicts only ──────────────────────────────────────────────────────
  await guarded('P2BBR-04-CONFLICTS-ONLY', 'conflicts-only filter and back', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    await pick(s.page, 'pfr-class-filter', EN.classes.CONFLICT);
    const rows = await rowIds(s.page);
    await shot(s.page, 'p2b-04-conflicts-only-en');
    const attributed = await s.page.locator('[data-testid$="-attributed"]').allInnerTexts();
    await tid(s.page, 'pfr-reset').click();
    await settle(s.page, 1500);
    const back = await rowIds(s.page);
    await s.ctx.close();
    check('P2BBR-04-CONFLICTS-ONLY', 'the conflicts-only view lists exactly the 14 conflict records (all marked conflict), its attributed totals are zero, and the reset control returns to all 25-row pages',
      rows.length === 14 && rows.every(([id, c]) => CONFLICTS.has(id) && c === 'CONFLICT') && attributed.every((t) => /(^|\s)0(\.00)?(\s|$)/.test(t) || /\b0\b/.test(t)) && back.length === 25,
      { rows: rows.length, back: back.length });
  });

  // ── 05 tenant filter ───────────────────────────────────────────────────────
  await guarded('P2BBR-05-TENANT-FILTER', 'tenant filter semantics', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    const note = await s.page.getByText(EN.filters.tenantSemantics).count();
    await pick(s.page, 'pfr-tenant-filter', 'Oakmoor Labour (fictional)');
    const rows = await rowIds(s.page);
    const counts = { INFERRED: await countBadge(s.page, 'INFERRED'), CONFLICT: await countBadge(s.page, 'CONFLICT'), MATCHING: await countBadge(s.page, 'MATCHING') };
    const scope = await tid(s.page, 'pfr-scope').innerText();
    await shot(s.page, 'p2b-05-tenant-filter-oakmoor-en');
    await s.ctx.close();
    check('P2BBR-05-TENANT-FILTER', 'the tenant filter explains its semantics; Oakmoor shows its 2 inferred records and the 14 conflicts (stored Redwater, derived Oakmoor), no matching record, and the scope names the tenant',
      note === 1 && rows.length === 16 && counts.INFERRED === 2 && counts.CONFLICT === 14 && counts.MATCHING === 0 && scope.includes('Oakmoor'),
      { note, rows: rows.length, counts });
  });

  // ── 06 paging ──────────────────────────────────────────────────────────────
  await guarded('P2BBR-06-PAGING', 'server paging', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    const p1 = (await rowIds(s.page)).map((x) => x[0]);
    await tid(s.page, 'pfr-next').click(); await settle(s.page, 1500);
    const p2 = (await rowIds(s.page)).map((x) => x[0]);
    const summary = await tid(s.page, 'pfr-pager').innerText();
    await shot(s.page, 'p2b-06-page-2-en');
    await tid(s.page, 'pfr-prev').click(); await settle(s.page, 1500);
    const p1b = (await rowIds(s.page)).map((x) => x[0]);
    await s.ctx.close();
    check('P2BBR-06-PAGING', 'next shows a disjoint second page of 25, previous returns the identical first page; the pager states page and total',
      p1.length === 25 && p2.length === 25 && p2.every((x) => !p1.includes(x)) && p1b.join() === p1.join() && summary.includes(String(68 + SEED)),
      { p1: p1.length, p2: p2.length, summary });
  });

  // ── 07 Arabic / RTL ────────────────────────────────────────────────────────
  await guarded('P2BBR-07-ARABIC-RTL', 'Arabic RTL', async () => {
    const s = await session('CREATOR', { lang: 'ar' });
    await visit(s.page, PATH, 2500);
    const dir = await dirOf(s.page);
    const title = await s.page.locator('[data-testid="pfr-page"] h1').first().innerText();
    const navText = (await s.page.locator('aside').allInnerTexts()).join('\n');
    const amountDirs = await s.page.$$eval('[data-testid="pfr-rows"] span[dir]', (xs) => [...new Set(xs.map((x) => x.getAttribute('dir')))]);
    await shot(s.page, 'p2b-07-platform-view-ar');
    await pick(s.page, 'pfr-class-filter', AR.classes.CONFLICT);
    await shot(s.page, 'p2b-07-conflicts-only-ar');
    await s.ctx.close();
    const m = await session('CREATOR', { lang: 'ar', viewport: { width: 390, height: 844 } });
    await visit(m.page, PATH, 2500);
    const mdir = await dirOf(m.page);
    await shot(m.page, 'p2b-07-platform-view-ar-mobile');
    await m.ctx.close();
    // Plural forms differ per language (i18next: ar has six, sk/ru four): compare the base keys.
    const keys = (o, p = '') => [...new Set(Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k.replace(/_(zero|one|two|few|many|other)$/, '')}`])))];
    const enKeys = keys(EN).sort().join();
    const locales = Object.fromEntries(LOCALES.map((l) => {
      const p = JSONOF(l, 'pages').platformFinancialReview ?? {};
      const err = JSONOF(l, 'errors').finance?.PLATFORM_AUDIT_UNAVAILABLE;
      const nav = JSONOF(l, 'nav').platformFinancialReview;
      return [l, keys(p).sort().join() === enKeys && typeof err === 'string' && typeof nav === 'string'];
    }));
    check('P2BBR-07-ARABIC-RTL', 'Arabic renders RTL (desktop and 390 px) with an Arabic title and navigation entry; amounts stay LTR; all six locales carry the page, navigation and error texts',
      dir === 'rtl' && mdir === 'rtl' && arabic(title) && navText.includes(JSONOF('ar', 'nav').platformFinancialReview) && amountDirs.join() === 'ltr' && Object.values(locales).every(Boolean),
      { dir, mdir, title: arabic(title), amountDirs, locales });
  });

  // ── 08 revocation ──────────────────────────────────────────────────────────
  await guarded('P2BBR-08-REVOCATION', 'permission revocation while open', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    const before = (await rowIds(s.page)).length;
    const roleId = await roleIdOf('CREATOR');
    const saved = await q(`SELECT to_jsonb(t) j FROM role_permissions t WHERE "roleId" = $1 AND "permissionId" = ${FINANCE_READ}`, [roleId]);
    let after; let denied;
    await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = ${FINANCE_READ}`, [roleId]);
    try {
      await tid(s.page, 'pfr-next').click(); await settle(s.page, 2000);
      after = (await rowIds(s.page)).length;
      denied = await tid(s.page, 'pfr-denied').count();
      await shot(s.page, 'p2b-08-revoked-en');
    } finally {
      for (const r of saved) await q(`INSERT INTO role_permissions SELECT * FROM jsonb_populate_record(NULL::role_permissions, $1::jsonb)`, [JSON.stringify(r.j)]);
    }
    await s.ctx.close();
    check('P2BBR-08-REVOCATION', 'after finance:read is removed from the role, the next page request is refused and the page drops every row and shows the denied state',
      before === 25 && after === 0 && denied === 1 && saved.length === 1, { before, after, denied });
  });

  // ── 09 audit failure ───────────────────────────────────────────────────────
  await guarded('P2BBR-09-AUDIT-FAILURE', 'audit failure', async () => {
    const out = {};
    for (const lang of ['en', 'ar']) {
      const s = await session('CREATOR', { lang });
      const seqRow = await one(`SELECT last_value::text AS v, is_called FROM platform_audit_logs_id_seq`);
      const next = seqRow.is_called ? (BigInt(seqRow.v) + 1n).toString() : seqRow.v;
      await q(`INSERT INTO platform_audit_logs (id, "actorId", "tenantId", action, reason, target, "createdAt") VALUES ($1::bigint, $2, NULL, 'P2B_TEST_SEQUENCE_BLOCKER', 'phase2b-test-audit-failure-injection', NULL, now())`, [next, M.users.CREATOR.id]);
      try {
        await visit(s.page, PATH, 3000);
        const body = await s.page.locator('main').innerText().catch(async () => s.page.locator('body').innerText());
        const msg = JSONOF(lang, 'errors').finance.PLATFORM_AUDIT_UNAVAILABLE;
        out[lang] = { message: body.includes(msg), rows: (await rowIds(s.page)).length, statuses: [...new Set(s.reviewStatuses)], noAmounts: !/12345678\.91|99999999\.99/.test(body) };
        await shot(s.page, `p2b-09-audit-failure-${lang}`);
      } finally {
        await q(`DELETE FROM platform_audit_logs WHERE id = $1::bigint AND action = 'P2B_TEST_SEQUENCE_BLOCKER'`, [next]);
      }
      await s.ctx.close();
    }
    check('P2BBR-09-AUDIT-FAILURE', 'when the audit entry cannot be recorded the API answers 503 and the page shows the localized error (English and Arabic) with no rows, counts or amounts',
      Object.values(out).every((x) => x.message && x.rows === 0 && x.statuses.includes(503) && !x.statuses.includes(200) && x.noAmounts), out);
  });

  // ── 10 sign-out / identity change ─────────────────────────────────────────
  await guarded('P2BBR-10-SIGN-OUT', 'sign-out drops the data', async () => {
    const s = await session('CREATOR');
    await visit(s.page, PATH, 2500);
    const before = (await rowIds(s.page)).length;
    const loggedOut = await menuItem(s.page, /Log out/);
    await s.page.waitForURL(/\/login/, { timeout: 15000 }).catch(() => {});
    await signIn(s.page, 'FIN');
    await visit(s.page, PATH, 2500);
    const after = (await rowIds(s.page)).length;
    const denied = await tid(s.page, 'pfr-denied').count();
    const cached = await s.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    await shot(s.page, 'p2b-10-after-sign-out-finance-en');
    await s.ctx.close();
    check('P2BBR-10-SIGN-OUT', 'after sign-out and sign-in as another user (Finance, no platform authority) in the same browser, the page is denied with no rows; no review data is kept in browser storage',
      before === 25 && loggedOut && after === 0 && denied === 1 && !cached.includes('P2A-PR-') && !cached.includes('companyDisbursed'), { before, loggedOut, after, denied });
  });

  // ── 11 tenant switch ───────────────────────────────────────────────────────
  await guarded('P2BBR-11-TENANT-SWITCH', 'tenant switch re-evaluates authority', async () => {
    // Temporary (disposable, removed below): SUPER becomes a member of Oakmoor
    // with the role MULTI holds there; the switch makes that role current.
    const src = await one(`SELECT to_jsonb(m) j, m.id FROM tenant_memberships m WHERE m."userId" = $1 AND m."tenantId" = $2`, [M.users.MULTI.id, M.T.O]);
    const mr = await q(`SELECT "roleId" FROM membership_roles WHERE "membershipId" = $1`, [src.id]);
    const newId = `p2b-tm-super-o-${Date.now().toString(36)}`;
    await q(`INSERT INTO tenant_memberships SELECT * FROM jsonb_populate_record(NULL::tenant_memberships, $1::jsonb)`, [JSON.stringify({ ...src.j, id: newId, userId: M.users.SUPER.id })]);
    for (const r of mr) await q(`INSERT INTO membership_roles ("membershipId", "roleId") VALUES ($1, $2)`, [newId, r.roleId]);
    const oRoleHasFinance = !!(await one(`SELECT 1 AS x FROM membership_roles mr JOIN role_permissions rp ON rp."roleId" = mr."roleId" WHERE mr."membershipId" = $1 AND rp."permissionId" = ${FINANCE_READ}`, [newId]));
    try {
      const s = await session('SUPER');
      await visit(s.page, PATH, 2500);
      const before = (await rowIds(s.page)).length;
      const switched = await menuItem(s.page, /Oakmoor/);
      await visit(s.page, PATH, 2500);
      const after = await rowIds(s.page);
      const denied = await tid(s.page, 'pfr-denied').count();
      const navShown = (await navHrefs(s.page)).includes(PATH);
      await shot(s.page, 'p2b-11-after-tenant-switch-en');
      await s.ctx.close();
      const consistent = oRoleHasFinance ? (after.length === 25 && denied === 0 && navShown) : (after.length === 0 && denied === 1 && !navShown);
      check('P2BBR-11-TENANT-SWITCH', 'switching the selected tenant re-evaluates finance:read with the role of the new tenant: without it the entry disappears and the page is denied with no rows; with it the data is fetched afresh',
        before === 25 && switched && consistent, { before, switched, oRoleHasFinance, after: after.length, denied, navShown });
    } finally {
      await q(`DELETE FROM membership_roles WHERE "membershipId" = $1`, [newId]);
      await q(`DELETE FROM tenant_memberships WHERE id = $1`, [newId]);
    }
  });
  await guarded('P2CBR-01-EMPTY-RESET', 'empty filter and reset on mobile', async () => {
    const s = await session('CREATOR', { lang: 'en', viewport: { width: 390, height: 844 } });
    try {
      await visit(s.page, PATH);
      const initial = await rowIds(s.page);
      await pick(s.page, 'pfr-class-filter', EN.classes.UNRESOLVED);
      const empty = await tid(s.page, 'pfr-empty').isVisible() && !(await rowIds(s.page)).length;
      await shot(s.page, 'p2c-empty-en-mobile');
      await tid(s.page, 'pfr-reset').click();
      await settle(s.page);
      const same = JSON.stringify(initial) === JSON.stringify(await rowIds(s.page));
      check('P2CBR-01-EMPTY-RESET', 'unresolved filter is empty, reset restores first page',
        empty && same && initial.length === 25 && await dirOf(s.page) !== 'rtl', { empty, same });
    } finally { await s.ctx.close(); }
  });

  await guarded('P2CBR-02-STALE', 'out-of-order review responses', async () => {
    const s = await session('CREATOR', { lang: 'ar' });
    let resume;
    const pending = new Promise(resolve => { resume = resolve; });
    let seen = false;
    try {
      await visit(s.page, PATH);
      // Delay transport only. Both requests go to the real OFF-mode server.
      await s.page.route('**/platform/financial-review*', async route => {
        if (new URL(route.request().url()).searchParams.get('classification') === 'CONFLICT') {
          seen = true;
          await pending;
        }
        await route.fallback();
      });
      await pick(s.page, 'pfr-class-filter', AR.classes.CONFLICT);
      const loading = await tid(s.page, 'pfr-loading').isVisible() && !(await rowIds(s.page)).length;
      await tid(s.page, 'pfr-reset').click();
      await tid(s.page, 'pfr-rows').waitFor();
      const currentRows = await rowIds(s.page);
      const response = s.page.waitForResponse(r => r.url().includes('classification=CONFLICT') && r.status() === 200);
      resume();
      await response;
      await settle(s.page);
      const unchanged = JSON.stringify(currentRows) === JSON.stringify(await rowIds(s.page));
      await shot(s.page, 'p2c-stale-ar');
      check('P2CBR-02-STALE', 'late conflict response cannot overwrite the reset view',
        seen && loading && currentRows.length === 25 && unchanged, { seen, loading, unchanged });
    } finally { resume(); await s.ctx.close(); }
  });

  // REV-05 (doc 112 §4): the same race with the delay on each side of the
  // server, and across an identity change. The page's only protection is its
  // request sequence number (`seq`, PlatformFinancialReview.tsx); there is no
  // AbortController, so a superseded request is NOT cancelled: it still
  // reaches the server, is processed and audited, and its late answer is
  // discarded by the page. Browser request events and synthetic audit rows
  // are counted per class filter; nothing is deleted.
  await guarded('P2CBR-03-STALE-DELAY-SIDES', 'stale responses: delay before / after the server, identity change', async () => {
    const out = {};
    const auditSince = async (maxId) => (await q(`SELECT "actorId", action, target FROM platform_audit_logs WHERE id > $1::bigint AND action = 'PLATFORM_FINANCIAL_REVIEW_READ' ORDER BY id`, [maxId]))
      .map((r) => ({ actor: r.actorId, ...(typeof r.target === 'string' ? JSON.parse(r.target) : r.target ?? {}) }));
    const maxId = async () => (await one(`SELECT coalesce(max(id), 0)::text AS m FROM platform_audit_logs`)).m;
    const byClass = (rows, actor) => rows.filter((r) => r.actor === actor).reduce((a, r) => { const k = `${r.outcome}:${String(r.classFilter ?? 'all').toUpperCase()}`; a[k] = (a[k] || 0) + 1; return a; }, {});
    const isReview = (u) => u.startsWith(`${API}/api/v1/platform/financial-review`);
    const classOf = (u) => new URL(u).searchParams.get('classification') ?? 'ALL';
    function countRequests(page) {
      const c = { started: {}, finished: {}, failed: {} };
      const inc = (k, u) => { const x = classOf(u); c[k][x] = (c[k][x] || 0) + 1; };
      page.on('request', (r) => { if (isReview(r.url())) inc('started', r.url()); });
      page.on('requestfinished', (r) => { if (isReview(r.url())) inc('finished', r.url()); });
      page.on('requestfailed', (r) => { if (isReview(r.url())) inc('failed', r.url()); });
      return c;
    }
    const viewOf = async (page) => ({ rows: await rowIds(page), counts: await tid(page, 'pfr-counts').innerText().catch(() => null), totals: await tid(page, 'pfr-totals').innerText().catch(() => null) });
    const sameView = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const within = (p, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out waiting for ${what}`)), 30000))]);

    for (const side of ['before-server', 'after-server']) {
      const s = await session('CREATOR', { lang: side === 'before-server' ? 'ar' : 'en' });
      const reqs = countRequests(s.page);
      let release; const gate = new Promise((r) => { release = r; });
      let fetchedDone; const fetched = new Promise((r) => { fetchedDone = r; });
      let held = false;
      try {
        await visit(s.page, PATH);
        const initial = await viewOf(s.page);
        const m0 = await maxId();
        await s.page.route('**/platform/financial-review*', async (route) => {
          if (classOf(route.request().url()) !== 'CONFLICT') return route.fallback();
          held = true;
          if (side === 'before-server') { await gate; return route.fallback(); }   // not yet sent to the server
          const res = await route.fetch();                                          // processed (and audited) by the server
          fetchedDone();
          await gate;
          return route.fulfill({ response: res });
        });
        await pick(s.page, 'pfr-class-filter', (side === 'before-server' ? AR : EN).classes.CONFLICT);
        await tid(s.page, 'pfr-reset').click();
        await tid(s.page, 'pfr-rows').waitFor();
        await settle(s.page, 800);
        if (side === 'after-server') await within(fetched, 'the held request to reach the server');                                 // the server answered; the audit row is committed
        const beforeArrival = await viewOf(s.page);
        const auditWhileHeld = byClass(await auditSince(m0), M.users.CREATOR.id);
        const arrival = s.page.waitForResponse((r) => r.url().includes('classification=CONFLICT'));
        release();
        const late = await arrival;
        await settle(s.page);
        const afterArrival = await viewOf(s.page);
        const auditAfter = byClass(await auditSince(m0), M.users.CREATOR.id);
        const conflictRows = afterArrival.rows.filter(([, c]) => c === 'CONFLICT').length;
        out[side] = {
          held, lateStatus: late.status(), auditWhileHeld, auditAfter, requests: JSON.parse(JSON.stringify(reqs)),
          resetEqualsInitial: sameView(beforeArrival, initial), unchangedAfterArrival: sameView(afterArrival, beforeArrival),
          rows: afterArrival.rows.length, conflictRows,
        };
      } finally { release(); await s.ctx.close(); }
    }
    // Identity change while a processed answer is held: sign out, sign in as
    // Finance (no platform authority), then deliver the old answer.
    {
      const s = await session('CREATOR');
      const reqs = countRequests(s.page);
      let release; const gate = new Promise((r) => { release = r; });
      let fulfilError = null; let held = false;
      let fetchedDone; const fetched = new Promise((r) => { fetchedDone = r; });
      try {
        await visit(s.page, PATH);
        const m0 = await maxId();
        let delivered;
        await s.page.route('**/platform/financial-review*', async (route) => {
          if (classOf(route.request().url()) !== 'CONFLICT') return route.fallback();
          held = true;
          const res = await route.fetch();
          fetchedDone();
          await gate;
          delivered = route.fulfill({ response: res }).catch((e) => { fulfilError = e.message.split('\n')[0]; });
          await delivered;
        });
        await pick(s.page, 'pfr-class-filter', EN.classes.CONFLICT);
        await within(fetched, 'the held request to reach the server');
        const auditWhileHeld = byClass(await auditSince(m0), M.users.CREATOR.id);
        const loggedOut = await menuItem(s.page, /Log out/);
        await s.page.waitForURL(/\/login/, { timeout: 15000 }).catch(() => {});
        await signIn(s.page, 'FIN');
        await visit(s.page, PATH, 2500);
        release();
        await s.page.waitForTimeout(500);
        await settle(s.page);
        const body = await s.page.locator('body').innerText();
        out.identity = {
          held, loggedOut, auditWhileHeld, fulfilError, requests: JSON.parse(JSON.stringify(reqs)),
          denied: await tid(s.page, 'pfr-denied').count(), rows: (await rowIds(s.page)).length,
          noStaleData: !body.includes('P2A-PR-') && !/12345678\.91|99999999\.99/.test(body),
          storage: (await s.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).includes('P2A-PR-'),
        };
        await shot(s.page, 'p2c-stale-identity-en');
      } finally { release(); await s.ctx.close(); }
    }
    const b = out['before-server']; const a = out['after-server']; const id = out.identity;
    const settled = (r) => Object.keys(r.started).every((k) => r.started[k] === (r.finished[k] || 0) + (r.failed[k] || 0));
    check('P2CBR-03-STALE-DELAY-SIDES', 'a late conflict-only answer never replaces the reset view (rows, counts and per-currency totals unchanged after it arrives), whether the delay is before the server (no audit entry until released) or after it (already processed and audited while held); every started request settles, none is cancelled by the page; after an identity change the held answer shows nothing to the new user',
      b.held && a.held && b.lateStatus === 200 && a.lateStatus === 200
        && b.resetEqualsInitial && a.resetEqualsInitial && b.unchangedAfterArrival && a.unchangedAfterArrival && b.rows === 25 && a.rows === 25 && b.conflictRows < 25
        && !b.auditWhileHeld['ALLOWED:CONFLICT'] && b.auditAfter['ALLOWED:CONFLICT'] === 1
        && a.auditWhileHeld['ALLOWED:CONFLICT'] === 1 && a.auditAfter['ALLOWED:CONFLICT'] === 1
        && settled(b.requests) && settled(a.requests) && !b.requests.failed.CONFLICT && !a.requests.failed.CONFLICT
        && (b.requests.finished.CONFLICT ?? 0) === 1 && (a.requests.finished.CONFLICT ?? 0) === 1
        && (b.auditAfter['ALLOWED:ALL'] ?? 0) === (b.requests.finished.ALL ?? 0) - 1 && (a.auditAfter['ALLOWED:ALL'] ?? 0) === (a.requests.finished.ALL ?? 0) - 1
        && id.held && id.loggedOut && id.auditWhileHeld['ALLOWED:CONFLICT'] === 1 && id.denied === 1 && id.rows === 0 && id.noStaleData && !id.storage,
      out);
  });

} finally {
  await browser.close().catch(() => {});
  await removePhase2aFixture(M).catch((e) => console.log(`fixture cleanup: ${e.message}`));
  await closeDb();
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ results }, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
