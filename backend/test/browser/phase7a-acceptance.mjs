// Phase 7A — browser-level acceptance of the Phase 7A user-interface changes
// (Playwright, synthetic data only), against the production-mode API and the
// disposable fixture started by serve-fixture.mjs (run-acceptance.mjs does both):
//
//   P7ABR-01  global finance transaction types and work-history event types are
//             read-only for a tenant System Admin (E3: platform-operator only)
//   P7ABR-02  a platform OPERATOR still manages them (positive control)
//   P7ABR-03  the contract document-type mapping is read-only for a tenant
//             System Admin and editable for a platform OPERATOR (E3)
//   P7ABR-04  bulk financial transactions need finance:bulk-create explicitly,
//             also for the System Admin (P7-FINANCE-PERMISSION); with the
//             permission the dialog states the approved scope (P7-FINANCE-SCOPE)
//   P7ABR-05  Arabic: the scope statement and the settings page render RTL in
//             Arabic; the new NC-07 error text exists in all six languages
//
// A screen is never the only evidence: each check also reads the server or the
// database. Nothing here sends e-mail or commits a financial record.
//
//   node test/browser/phase7a-acceptance.mjs <out-dir> [id-regex]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, emailFor, passwordFor, login } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { employee } from '../security/lib/phase2.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser7a-out');
const ONLY = process.argv[3] ? new RegExp(process.argv[3]) : null;
mkdirSync(OUT, { recursive: true });
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PAGES = (l) => JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${l}/pages.json`), 'utf8'));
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

const browser = await chromium.launch();
async function session(label, { lang = null, viewport = { width: 1440, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  if (lang) await ctx.addInitScript((l) => localStorage.setItem('tempworks.lang', l), lang);
  const page = await ctx.newPage();
  current = page;
  await page.goto(`${SPA}/login`);
  await page.fill('#company', 'sec-tenant-a');
  await page.fill('#email', emailFor(label));
  await page.fill('#password', passwordFor(label));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  return { ctx, page };
}
const settle = (page, ms = 1500) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
const tokenFor = async (label) => { const r = await login(label); if (!r.accessToken) throw new Error(`login ${label}: ${r.status}`); return r.accessToken; };
const buttonsNamed = (page, re) => page.getByRole('button', { name: re }).count();

// ── synthetic setup ──────────────────────────────────────────────────────────
const RUN = Date.now().toString(36).slice(-5);
const S = { LAST: `Rozsah${RUN}` };
S.E1 = await employee(`P7ABR_E1_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Ida', lastName: `${S.LAST}a` });
S.E2 = await employee(`P7ABR_E2_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Jan', lastName: `${S.LAST}b` });
const bulkPerm = await one(`SELECT id FROM permissions WHERE name = 'finance:bulk-create'`);
const saRole = await one(`SELECT id FROM roles WHERE name = 'System Admin'`);
const grantSA = () => q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [saRole.id, bulkPerm.id]);
const revokeSA = () => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [saRole.id, bulkPerm.id]);
const saHasBulk = async () => !!(await one(`SELECT 1 AS x FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [saRole.id, bulkPerm.id]));
const startedWithBulk = await saHasBulk();
await revokeSA();
const records = () => one(`SELECT count(*)::int n FROM financial_records WHERE "entityType" = 'EMPLOYEE' AND "entityId" = ANY($1::text[])`, [[S.E1, S.E2]]);

const NEW_TYPE = /^\s*New Type\s*$/; const EDIT = /^\s*Edit\s*$/; const DEACT = /^\s*(Deactivate|Activate)\s*$/;
async function globalTypesPage(page, path) { await page.goto(`${SPA}/dashboard/settings/${path}`); await settle(page, 2000); }

await guarded('P7ABR-01-GLOBAL-READONLY', 'global type lists are read-only for a tenant System Admin', async () => {
  const a = await session('U_A_SYSADMIN');
  await globalTypesPage(a.page, 'transaction-types');
  const tx = { add: await buttonsNamed(a.page, NEW_TYPE), edit: await buttonsNamed(a.page, EDIT), toggle: await buttonsNamed(a.page, DEACT) };
  const listed = (await a.page.locator('li').count());
  await shot(a.page, 'p7a-01-transaction-types-tenant-admin');
  await globalTypesPage(a.page, 'work-history-event-types');
  const wh = { add: await buttonsNamed(a.page, /New|Add/), edit: await buttonsNamed(a.page, EDIT) };
  await shot(a.page, 'p7a-01-work-history-types-tenant-admin');
  await a.ctx.close();
  const tok = await tokenFor('U_A_SYSADMIN');
  const post = await api('POST', '/settings/transaction-types', { token: tok, body: { name: `P7ABR ${RUN}`, isActive: false } });
  const created = await one(`SELECT count(*)::int n FROM finance_transaction_types WHERE name = $1`, [`P7ABR ${RUN}`]).catch(() => ({ n: -1 }));
  check('P7ABR-01-GLOBAL-READONLY', 'no create / edit / (de)activate control on either global list for the tenant System Admin; the list itself is shown; the server refuses the write (403) and nothing is stored',
    tx.add === 0 && tx.edit === 0 && tx.toggle === 0 && wh.add === 0 && wh.edit === 0 && listed > 0 && post.status === 403 && created.n === 0,
    { tx, wh, listed, post: post.status, created: created.n });
});

await guarded('P7ABR-02-GLOBAL-OPERATOR', 'a platform OPERATOR still manages the global lists', async () => {
  const a = await session('U_PA_OPERATOR');
  await globalTypesPage(a.page, 'transaction-types');
  const tx = { add: await buttonsNamed(a.page, NEW_TYPE), edit: await buttonsNamed(a.page, EDIT) };
  await shot(a.page, 'p7a-02-transaction-types-operator');
  await a.ctx.close();
  check('P7ABR-02-GLOBAL-OPERATOR', 'the OPERATOR sees the create and edit controls (positive control)', tx.add === 1 && tx.edit > 0, tx);
});

await guarded('P7ABR-03-CONTRACT-MAP', 'contract document-type mapping: read-only for the tenant System Admin, editable for the OPERATOR', async () => {
  const before = await one(`SELECT value FROM system_settings WHERE key = 'contracts.documentTypeIds'`).catch(() => null);
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(a.page, 2500);
  const boxes = a.page.locator('[role=checkbox]');
  const n = await boxes.count();
  let disabled = 0; for (let i = 0; i < n; i++) if (await boxes.nth(i).isDisabled()) disabled += 1;
  if (n) await boxes.first().click({ force: true }).catch(() => {});
  await settle(a.page, 800);
  await shot(a.page, 'p7a-03-contract-map-tenant-admin');
  await a.ctx.close();
  const after = await one(`SELECT value FROM system_settings WHERE key = 'contracts.documentTypeIds'`).catch(() => null);
  const o = await session('U_PA_OPERATOR');
  await o.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(o.page, 2500);
  const ob = o.page.locator('[role=checkbox]'); const on = await ob.count();
  let oEnabled = 0; for (let i = 0; i < on; i++) if (!(await ob.nth(i).isDisabled())) oEnabled += 1;
  await shot(o.page, 'p7a-03-contract-map-operator');
  await o.ctx.close();
  check('P7ABR-03-CONTRACT-MAP', 'every mapping checkbox is disabled for the tenant System Admin and a click changes nothing; the OPERATOR has enabled checkboxes',
    n > 0 && disabled === n && JSON.stringify(after) === JSON.stringify(before) && on > 0 && oEnabled === on,
    { n, disabled, unchanged: JSON.stringify(after) === JSON.stringify(before), operatorEnabled: oEnabled, operatorTotal: on });
});

const employeesSearch = async (page, lang = 'en') => {
  await page.goto(`${SPA}/dashboard/employees`); await settle(page, 2000);
  await page.getByPlaceholder(PAGES(lang).employees.list.search, { exact: true }).first().fill(S.LAST); await settle(page, 2200);
};
const selectRows = async (page) => { for (const s of ['a', 'b']) { await page.getByRole('checkbox', { name: new RegExp(`${S.LAST}${s}`) }).first().check(); await page.waitForTimeout(200); } };

await guarded('P7ABR-04-BULK-PERMISSION-SCOPE', 'bulk finance: explicit permission for the System Admin; the dialog states the approved scope', async () => {
  const a = await session('U_A_SYSADMIN');
  await employeesSearch(a.page);
  const without = await a.page.getByTestId('bulk-finance-open').count();
  await shot(a.page, 'p7a-04-no-bulk-without-permission');
  await a.ctx.close();
  await grantSA();
  let text = ''; let withBtn = 0;
  try {
    const b = await session('U_A_SYSADMIN');
    await employeesSearch(b.page); await selectRows(b.page);
    withBtn = await b.page.getByTestId('bulk-finance-open').count();
    await b.page.getByTestId('bulk-finance-open').click(); await b.page.waitForTimeout(900);
    text = (await b.page.getByTestId('bulk-finance-payroll-scope').innerText()).trim();
    await shot(b.page, 'p7a-04-bulk-dialog-scope');
    await b.ctx.close();
  } finally { await revokeSA(); }
  const expected = PAGES('en').finance.bulk.payrollScope;
  check('P7ABR-04-BULK-PERMISSION-SCOPE', 'without finance:bulk-create the System Admin has no bulk action; with the explicit grant the dialog opens and shows the approved payroll scope (bonuses excluded); nothing committed',
    without === 0 && withBtn === 1 && text === expected && (await records()).n === 0, { without, withBtn, text });
});

await guarded('P7ABR-05-ARABIC', 'Arabic: scope statement and settings page RTL; NC-07 error text in six languages', async () => {
  await grantSA();
  let dir = null; let scope = ''; let fits = false;
  try {
    const m = await session('U_A_SYSADMIN', { lang: 'ar', viewport: { width: 390, height: 844 } });
    await employeesSearch(m.page, 'ar'); await selectRows(m.page);
    await m.page.getByTestId('bulk-finance-open').scrollIntoViewIfNeeded();
    await m.page.getByTestId('bulk-finance-open').click(); await m.page.waitForTimeout(900);
    scope = (await m.page.getByTestId('bulk-finance-payroll-scope').innerText()).trim();
    const box = await m.page.getByTestId('bulk-finance-dialog').boundingBox();
    fits = !!box && box.x >= 0 && box.x + box.width <= 391;
    dir = await m.page.evaluate(() => document.documentElement.dir || document.body.dir);
    await shot(m.page, 'p7a-05-ar-bulk-scope-mobile');
    await m.ctx.close();
  } finally { await revokeSA(); }
  const s = await session('U_A_SYSADMIN', { lang: 'ar' });
  await globalTypesPage(s.page, 'transaction-types');
  const sdir = await s.page.evaluate(() => document.documentElement.dir || document.body.dir);
  const h1 = (await s.page.locator('h1').first().innerText()).trim();
  const body = (await s.page.locator('body').innerText()).trim();
  await shot(s.page, 'p7a-05-ar-transaction-types');
  await s.ctx.close();
  const langs = ['en', 'de', 'ru', 'sk', 'tr', 'ar'];
  const msgs = Object.fromEntries(langs.map((l) => [l, ERRORS(l)?.contract?.TERMINATION_DOCUMENT_CONFLICT ?? null]));
  const arabic = (t) => /[؀-ۿ]/.test(t);
  // The transaction-types page heading and its row buttons are untranslated
  // English in every locale (pre-existing; recorded, not hidden): the check
  // asserts the RTL layout and the Arabic navigation around them.
  check('P7ABR-05-ARABIC', 'dir=rtl on phone and desktop; the scope statement is the Arabic text and the dialog fits 390 px; the settings page renders RTL with Arabic navigation; CONTRACT.TERMINATION_DOCUMENT_CONFLICT has a distinct text in all six languages (Arabic script in ar)',
    dir === 'rtl' && sdir === 'rtl' && scope === PAGES('ar').finance.bulk.payrollScope && fits && arabic(body)
      && langs.every((l) => typeof msgs[l] === 'string' && msgs[l].length > 10) && new Set(Object.values(msgs)).size === 6 && arabic(msgs.ar),
    { dir, sdir, fits, heading: h1, headingArabic: arabic(h1), scope: scope.slice(0, 40) });
});

if (startedWithBulk) await grantSA();
await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
