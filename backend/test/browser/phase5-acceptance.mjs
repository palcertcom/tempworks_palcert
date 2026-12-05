// Phase 5 — browser-level acceptance (Playwright, synthetic data only).
//
// Fourteen checks of the Phase 5 user interface, each observed in a real
// browser against the production-mode API and the disposable fixture
// database started by serve-fixture.mjs: per-document mute (TW-023 / BD-38),
// read-only global configuration for tenant administrators and editing by
// the PlatformAdmin (BD-48), reminder intervals (TW-022 / BD-37), the
// date-of-birth rule at conversion (P4-DOB), and Arabic / RTL on a phone-sized
// screen. Database reads confirm what the screen shows (never instead of it).
//
// The interval editors only edit configuration: a label on a screen is NOT
// evidence that e-mail is scheduled correctly. Scheduling, deferral,
// deduplication and delivery are verified by the backend tests (test 47).
//
//   node test/browser/phase5-acceptance.mjs <out-dir> [id-regex]
import { createRequire } from 'node:module';
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api, emailFor, ids, multipart, passwordFor, login, payloadOf } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { p2id, applicant, employee, document } from '../security/lib/phase2.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const API = 'http://127.0.0.1:39125';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser5-out');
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

// ── throttle spreading (harness only; see phase3-acceptance.mjs) ────────────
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
async function newContext({ viewport = { width: 1440, height: 900 }, lang = null } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  if (lang) await ctx.addInitScript((l) => localStorage.setItem('tempworks.lang', l), lang);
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
async function session(label, { company = 'sec-tenant-a', ...opts } = {}) {
  const ctx = await newContext(opts);
  const page = await ctx.newPage();
  current = page;
  await signIn(page, label, company);
  return { ctx, page };
}
const settle = (page, ms = 1200) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
const toastText = async (page) => (await page.locator('[data-sonner-toast]').allInnerTexts().catch(() => [])).join(' | ');

// ── synthetic setup (fixture database; each run uses its own labels) ────────
const RUN = Date.now().toString(36).slice(-5);
const S = {};
const soon = new Date(Date.now() + 20 * 86_400_000);
S.LAST = `Tichy${RUN}`;
S.EMP = await employee(`P5BR_EMP_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Mila', lastName: S.LAST });
const anyType = (await one(`SELECT id FROM document_types WHERE "deletedAt" IS NULL ORDER BY name LIMIT 1`)).id;
S.DOC = await document(`P5BR_DOC_${RUN}`, { tenant: 'A', ownerId: S.EMP, typeId: anyType, status: 'VERIFIED', expiryDate: soon });
S.DOC_AR = await document(`P5BR_DOC_AR_${RUN}`, { tenant: 'A', ownerId: S.EMP, typeId: anyType, status: 'VERIFIED', expiryDate: soon });
S.ALERT = p2id(`P5BR_ALERT_${RUN}`);
await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "documentId", "alertType", message, status, "tenantId", "updatedAt") VALUES ($1, 'EMPLOYEE', $2, $3, 'DOCUMENT_EXPIRY', 'P5BR synthetic alert', 'OPEN', $4, now())`, [S.ALERT, S.EMP, S.DOC, ids.T_A]);
S.TYPE = (await one(`INSERT INTO document_types (id, name, category, "updatedAt") VALUES ($1, $2, 'Synthetic', now()) RETURNING id`, [p2id(`P5BR_TYPE_${RUN}`), `P5BR Type ${RUN}`])).id;
S.JT = (await one(`INSERT INTO job_types (id, name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [p2id(`P5BR_JT_${RUN}`), `P5BR Job ${RUN}`])).id;
S.NODOB = await applicant(`P5BR_NODOB_${RUN}`, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Dana', lastName: `Bezdatumu${RUN}`, extra: { nationality: 'Slovak', dateOfBirth: null } });
await q(`DELETE FROM system_settings WHERE key = 'notifications.expiryReminderDays'`);

const docsPage = (page, search = S.LAST) => page.goto(`${SPA}/dashboard/documents-compliance?search=${encodeURIComponent(search)}`).then(() => settle(page, 2200));
const docRow = (page, docId) => page.locator('tr', { has: page.locator(`a[href*="/dashboard/documents/${docId}"]`) }).first();
const muteState = (id) => one(`SELECT "notificationsMutedAt", "notificationsMutedById", "notificationsMuteReason" FROM documents WHERE id = $1`, [id]);

// ════ 01–05 per-document mute (TW-023 / BD-38) ═════════════════════════════
await guarded('P5BR-01-MUTE-REASON-REQUIRED', 'mute dialog: the confirm button stays disabled until a reason is entered; nothing is muted', async () => {
  const a = await session('U_A_HR');
  await docsPage(a.page);
  await docRow(a.page, S.DOC).getByTestId('doc-mute').click(); await a.page.waitForTimeout(600);
  const dialog = a.page.getByRole('dialog');
  const title = (await dialog.getByRole('heading').first().innerText()).trim();
  const confirm = dialog.getByRole('button', { name: /^Mute$/ });
  const disabledEmpty = await confirm.isDisabled();
  await a.page.fill('#mute-reason', '   ');
  const disabledBlank = await confirm.isDisabled();
  await shot(a.page, 'p5-01-mute-reason-required');
  await a.page.keyboard.press('Escape');
  await a.ctx.close();
  const s = await muteState(S.DOC);
  check('P5BR-01-MUTE-REASON-REQUIRED', 'dialog shown; Mute disabled for an empty and a blank reason; document not muted', /Mute notifications/.test(title) && disabledEmpty && disabledBlank && !s.notificationsMutedAt, { title, disabledEmpty, disabledBlank, muted: !!s.notificationsMutedAt });
});

await guarded('P5BR-02-MUTE-APPLIED', 'muting with a reason: success toast, "Notifications muted" badge with the reason; stored, audited; the compliance alert stays open', async () => {
  const a = await session('U_A_HR');
  await docsPage(a.page);
  await docRow(a.page, S.DOC).getByTestId('doc-mute').click(); await a.page.waitForTimeout(500);
  await a.page.fill('#mute-reason', 'P5BR synthetic: employee leaving, no renewal');
  await a.page.getByRole('dialog').getByRole('button', { name: /^Mute$/ }).click(); await a.page.waitForTimeout(1500);
  const toast = await toastText(a.page);
  await settle(a.page, 800);
  const badge = docRow(a.page, S.DOC).getByTestId('doc-muted-badge');
  const badgeText = (await badge.innerText().catch(() => '')).trim();
  const tooltip = await badge.getAttribute('title').catch(() => null);
  await shot(a.page, 'p5-02-muted-badge');
  await a.ctx.close();
  const s = await muteState(S.DOC);
  const audit = await one(`SELECT changes FROM audit_logs WHERE action = 'DOCUMENT_NOTIFICATIONS_MUTED' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [S.DOC]);
  const alert = await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [S.ALERT]);
  check('P5BR-02-MUTE-APPLIED', 'toast; badge + tooltip reason; DB muted by HR with the reason; audit row; alert OPEN',
    /muted/i.test(toast) && badgeText === 'Notifications muted' && tooltip === 'P5BR synthetic: employee leaving, no renewal'
      && s.notificationsMutedById === ids.U_A_HR && s.notificationsMuteReason === 'P5BR synthetic: employee leaving, no renewal' && audit?.changes?.reason === s.notificationsMuteReason && alert?.status === 'OPEN',
    { toast: toast.slice(0, 80), badgeText, tooltip, alert: alert?.status });
});

await guarded('P5BR-03-MUTED-STILL-VISIBLE', 'a muted document is not hidden: it stays in the documents list and its alert stays on the compliance alerts list', async () => {
  const a = await session('U_A_COMPLIANCE');
  await docsPage(a.page);
  const listed = await docRow(a.page, S.DOC).count();
  const badge = await docRow(a.page, S.DOC).getByTestId('doc-muted-badge').count();
  await shot(a.page, 'p5-03-muted-still-listed');
  await a.ctx.close();
  const alerts = await api('GET', '/compliance/alerts?status=OPEN&limit=1000', { token: (await login('U_A_COMPLIANCE')).accessToken });
  check('P5BR-03-MUTED-STILL-VISIBLE', 'row present with the badge (Compliance Officer); open alert returned by the compliance API',
    listed === 1 && badge === 1 && JSON.stringify(alerts.body).includes(S.ALERT), { listed, badge, alertListed: JSON.stringify(alerts.body).includes(S.ALERT) });
});

await guarded('P5BR-04-UNMUTE', 'resume notifications: confirmation, badge removed, mute cleared and audited', async () => {
  const a = await session('U_A_HR');
  await docsPage(a.page);
  await docRow(a.page, S.DOC).getByTestId('doc-unmute').click(); await a.page.waitForTimeout(600);
  await shot(a.page, 'p5-04-unmute-confirm');
  await a.page.getByRole('alertdialog').getByRole('button', { name: /Resume notifications/ }).click()
    .catch(() => a.page.getByRole('dialog').getByRole('button', { name: /Resume notifications/ }).click());
  await a.page.waitForTimeout(1500); await settle(a.page, 800);
  const badge = await docRow(a.page, S.DOC).getByTestId('doc-muted-badge').count();
  const muteBtn = await docRow(a.page, S.DOC).getByTestId('doc-mute').count();
  await shot(a.page, 'p5-04-unmuted');
  await a.ctx.close();
  const s = await muteState(S.DOC);
  const audit = await one(`SELECT 1 x FROM audit_logs WHERE action = 'DOCUMENT_NOTIFICATIONS_UNMUTED' AND "entityId" = $1`, [S.DOC]);
  check('P5BR-04-UNMUTE', 'badge gone, mute button back; DB cleared; UNMUTED audit row', badge === 0 && muteBtn === 1 && !s.notificationsMutedAt && !!audit, { badge, muteBtn, muted: !!s.notificationsMutedAt });
});

await guarded('P5BR-05-MUTE-READONLY', 'a read-only user sees the document but no mute control', async () => {
  const a = await session('U_A_READONLY');
  await docsPage(a.page);
  const listed = await docRow(a.page, S.DOC).count();
  const controls = await docRow(a.page, S.DOC).locator('[data-testid="doc-mute"], [data-testid="doc-unmute"]').count();
  await shot(a.page, 'p5-05-readonly-no-mute');
  await a.ctx.close();
  check('P5BR-05-MUTE-READONLY', 'row visible; no mute / unmute control', listed === 1 && controls === 0, { listed, controls });
});

// ════ 06–08 BD-48: tenant administrators see global configuration read-only ═
await guarded('P5BR-06-TENANT-ADMIN-DOCTYPES-READONLY', 'tenant System Admin: document types list has no add / edit / delete; reminder card is read-only with the built-in intervals', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(a.page, 2000);
  const add = await a.page.getByRole('link', { name: /Add Document Type/i }).count();
  const editLinks = await a.page.locator('a[href$="/edit"]').count();
  const current = (await a.page.getByTestId('reminder-days-current').innerText().catch(() => '')).trim();
  const readonly = await a.page.getByTestId('reminder-days-readonly').count();
  const input = await a.page.locator('#reminder-days-global').count();
  await a.page.getByTestId('reminder-days-card').scrollIntoViewIfNeeded();
  await shot(a.page, 'p5-06-tenant-admin-doctypes');
  await a.ctx.close();
  check('P5BR-06-TENANT-ADMIN-DOCTYPES-READONLY', 'no Add, no edit links; card shows 60, 30, 14, 7 (built-in) read-only, no input',
    add === 0 && editLinks === 0 && /60, 30, 14, 7/.test(current) && /built-in/.test(current) && readonly === 1 && input === 0, { add, editLinks, current, readonly, input });
});

await guarded('P5BR-07-TENANT-ADMIN-JOBTYPES-READONLY', 'tenant System Admin: job categories are listed without create / edit / activate / delete controls', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/settings/job-types`); await settle(a.page, 2000);
  const text = await a.page.locator('main').innerText();
  const buttons = await a.page.locator('main').getByRole('button', { name: /^(Add Job Type|Edit|Delete|Activate|Deactivate)$/i }).count();
  await shot(a.page, 'p5-07-tenant-admin-jobtypes');
  await a.ctx.close();
  check('P5BR-07-TENANT-ADMIN-JOBTYPES-READONLY', 'synthetic job type listed; zero management buttons', text.includes(`P5BR Job ${RUN}`) && buttons === 0, { listed: text.includes(`P5BR Job ${RUN}`), buttons });
});

await guarded('P5BR-08-TENANT-ADMIN-DOCTYPE-VIEW', 'tenant System Admin: a document type opens read-only; a direct edit attempt is refused by the server and nothing changes', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/settings/document-types/${S.TYPE}`); await settle(a.page, 2000);
  const edit = await a.page.locator('main').getByRole('link', { name: /^Edit/i }).count();
  const deactivate = await a.page.locator('main').getByRole('button', { name: /Deactivate|Delete/i }).count();
  await shot(a.page, 'p5-08-tenant-admin-doctype-view');
  await a.page.goto(`${SPA}/dashboard/settings/document-types/${S.TYPE}/edit`); await settle(a.page, 2000);
  await a.page.fill('#reminder-days-type', '5');
  await a.page.locator('main').getByRole('button', { name: /^Save/i }).first().click(); await a.page.waitForTimeout(1500);
  const toast = await toastText(a.page);
  await shot(a.page, 'p5-08-tenant-admin-edit-refused');
  await a.ctx.close();
  const row = await one(`SELECT "expiryReminderDays" d FROM document_types WHERE id = $1`, [S.TYPE]);
  check('P5BR-08-TENANT-ADMIN-DOCTYPE-VIEW', 'no Edit / Deactivate on the view; forced save shows the platform-admin refusal; override unchanged (empty)',
    edit === 0 && deactivate === 0 && /platform administrator/i.test(toast) && JSON.stringify(row.d ?? []) === '[]', { edit, deactivate, toast: toast.slice(0, 120), stored: row.d });
});

// ════ 09–12 BD-48 / BD-37: the PlatformAdmin edits intervals ════════════════
await guarded('P5BR-09-GLOBAL-INVALID', 'PlatformAdmin: an invalid global list (duplicate, out of range) shows the rule and cannot be saved', async () => {
  const a = await session('U_PA_OPERATOR');
  await a.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(a.page, 2000);
  const card = a.page.getByTestId('reminder-days-card');
  await card.scrollIntoViewIfNeeded();
  await a.page.fill('#reminder-days-global', '30, 30');
  const dupMsg = (await card.getByRole('alert').innerText().catch(() => '')).trim();
  const dupDisabled = await card.getByRole('button', { name: /^Save$/ }).isDisabled();
  await shot(a.page, 'p5-09-global-duplicate');
  await a.page.fill('#reminder-days-global', '400');
  const rangeMsg = (await card.getByRole('alert').innerText().catch(() => '')).trim();
  await a.ctx.close();
  const stored = await q(`SELECT 1 FROM system_settings WHERE key = 'notifications.expiryReminderDays'`);
  check('P5BR-09-GLOBAL-INVALID', 'duplicate and out-of-range messages; Save disabled; nothing stored', /only once/i.test(dupMsg) && dupDisabled && /365/.test(rangeMsg) && stored.length === 0, { dupMsg, dupDisabled, rangeMsg });
});

await guarded('P5BR-10-GLOBAL-SAVE-RESET', 'PlatformAdmin: saving 7, 90, 30 stores 90, 30, 7 (global, audited); reset returns to the built-in list', async () => {
  const a = await session('U_PA_OPERATOR');
  await a.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(a.page, 2000);
  const card = a.page.getByTestId('reminder-days-card');
  await card.scrollIntoViewIfNeeded();
  await a.page.fill('#reminder-days-global', '7, 90, 30');
  await card.getByRole('button', { name: /^Save$/ }).click(); await a.page.waitForTimeout(1500);
  const afterSave = (await a.page.getByTestId('reminder-days-current').innerText()).trim();
  const stored = (await one(`SELECT value FROM system_settings WHERE key = 'notifications.expiryReminderDays'`))?.value;
  await shot(a.page, 'p5-10-global-saved');
  await card.getByRole('button', { name: /Reset to built-in/ }).click(); await a.page.waitForTimeout(1500);
  const afterReset = (await a.page.getByTestId('reminder-days-current').innerText()).trim();
  await shot(a.page, 'p5-10-global-reset');
  await a.ctx.close();
  const gone = (await q(`SELECT 1 FROM system_settings WHERE key = 'notifications.expiryReminderDays'`)).length === 0;
  const audits = await q(`SELECT changes FROM audit_logs WHERE entity = 'SystemSetting' AND "entityId" = 'notifications.expiryReminderDays' ORDER BY "createdAt" DESC LIMIT 2`);
  check('P5BR-10-GLOBAL-SAVE-RESET', 'card shows 90, 30, 7 (platform) then 60, 30, 14, 7 (built-in); DB [90,30,7] then removed; two audit rows',
    /90, 30, 7/.test(afterSave) && /platform administrator/.test(afterSave) && stored === '[90,30,7]' && /60, 30, 14, 7/.test(afterReset) && gone && audits.length === 2,
    { afterSave, stored, afterReset, audits: audits.length });
});

await guarded('P5BR-11-TYPE-OVERRIDE-INVALID', 'PlatformAdmin: seven intervals on a document type show "At most 6 intervals." and are not saved', async () => {
  const a = await session('U_PA_OPERATOR');
  await a.page.goto(`${SPA}/dashboard/settings/document-types/${S.TYPE}/edit`); await settle(a.page, 2000);
  await a.page.fill('#reminder-days-type', '1, 2, 3, 4, 5, 6, 7');
  const msg = (await a.page.locator('main').getByRole('alert').first().innerText().catch(() => '')).trim();
  await a.page.locator('main').getByRole('button', { name: /^Save/i }).first().click(); await a.page.waitForTimeout(1200);
  const stayed = /\/edit$/.test(new URL(a.page.url()).pathname);
  await shot(a.page, 'p5-11-type-override-invalid');
  await a.ctx.close();
  const row = await one(`SELECT "expiryReminderDays" d FROM document_types WHERE id = $1`, [S.TYPE]);
  check('P5BR-11-TYPE-OVERRIDE-INVALID', 'rule shown; still on the edit page; override unchanged', /At most 6/.test(msg) && stayed && JSON.stringify(row.d ?? []) === '[]', { msg, stayed, stored: row.d });
});

await guarded('P5BR-12-TYPE-OVERRIDE-SAVE', 'PlatformAdmin: "10, 45" on a document type is stored as [45, 10], audited from [] to [45, 10]', async () => {
  const a = await session('U_PA_OPERATOR');
  await a.page.goto(`${SPA}/dashboard/settings/document-types/${S.TYPE}/edit`); await settle(a.page, 2000);
  await a.page.fill('#reminder-days-type', '10, 45');
  await shot(a.page, 'p5-12-type-override-entered');
  await a.page.locator('main').getByRole('button', { name: /^Save/i }).first().click();
  await a.page.waitForURL(new RegExp(`/settings/document-types/${S.TYPE}$`), { timeout: 15000 });
  await settle(a.page, 1000);
  await shot(a.page, 'p5-12-type-override-saved');
  await a.ctx.close();
  const row = await one(`SELECT "expiryReminderDays" d FROM document_types WHERE id = $1`, [S.TYPE]);
  const audit = await one(`SELECT changes FROM audit_logs WHERE entity = 'DocumentType' AND "entityId" = $1 AND action = 'UPDATE' ORDER BY "createdAt" DESC LIMIT 1`, [S.TYPE]);
  check('P5BR-12-TYPE-OVERRIDE-SAVE', 'DB [45,10]; audit from [] to [45,10]', JSON.stringify(row.d) === '[45,10]' && JSON.stringify(audit?.changes?.expiryReminderDays?.from) === '[]' && JSON.stringify(audit?.changes?.expiryReminderDays?.to) === '[45,10]', { stored: row.d, audit: audit?.changes?.expiryReminderDays });
});

// ════ 13 P4-DOB (Package A) ══════════════════════════════════════════════════
await guarded('P5BR-13-DOB-REQUIRED', 'conversion of a candidate without a date of birth is refused with a reason naming the field; nothing is created. The toast is the server\'s English message: apiFetch drops the error code, so errors.json is not consulted (pre-existing, 55 §4 F-1)', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/applicants/${S.NODOB}`); await settle(a.page, 2000);
  await a.page.getByRole('button', { name: /Convert to Employee/i }).first().click(); await a.page.waitForTimeout(600);
  for (const [sel, v] of [['#cv-addr1', 'Synthetic street 5'], ['#cv-city', 'Testville'], ['#cv-country', 'Slovakia'], ['#cv-post', '81105'], ['#cv-ec', 'Synthetic Contact']]) await a.page.fill(sel, v);
  await a.page.locator('#cv-ep').fill('+421900000005').catch(async () => { await a.page.locator('#cv-ep input').last().fill('900000005'); });
  await a.page.getByRole('button', { name: /Confirm Conversion/i }).click(); await a.page.waitForTimeout(1500);
  const toast = await toastText(a.page);
  await shot(a.page, 'p5-13-dob-required');
  await a.ctx.close();
  const ap = await one(`SELECT "convertedToEmployeeId", "dateOfBirth" FROM applicants WHERE id = $1`, [S.NODOB]);
  const emp = await one(`SELECT count(*)::int n FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [S.NODOB]);
  check('P5BR-13-DOB-REQUIRED', 'toast names the date of birth; not converted; no placeholder date written; no employee', /date of birth|dateOfBirth/i.test(toast) && !ap.convertedToEmployeeId && ap.dateOfBirth === null && emp.n === 0,
    { toast: toast.slice(0, 160), converted: !!ap.convertedToEmployeeId, dob: ap.dateOfBirth, employees: emp.n });
});

// ════ 14 Arabic / RTL and a phone-sized screen ═══════════════════════════════
await guarded('P5BR-14-RTL-MOBILE', 'Arabic on a phone-sized screen: mute dialog and reminder card are translated and right-to-left; the dialog fits the screen', async () => {
  const a = await session('U_A_HR', { lang: 'ar', viewport: { width: 390, height: 844 } });
  await docsPage(a.page);
  const btn = docRow(a.page, S.DOC_AR).getByTestId('doc-mute');
  await btn.scrollIntoViewIfNeeded();
  await btn.click(); await a.page.waitForTimeout(700);
  const dir = await a.page.evaluate(() => document.documentElement.dir || document.body.dir);
  const dialog = a.page.getByRole('dialog');
  const dlgText = (await dialog.innerText()).trim();
  const box = await dialog.boundingBox();
  await shot(a.page, 'p5-14-ar-mute-dialog-mobile');
  await a.page.keyboard.press('Escape');
  await a.page.goto(`${SPA}/dashboard/settings/document-types`); await settle(a.page, 2000);
  const card = a.page.getByTestId('reminder-days-card');
  await card.scrollIntoViewIfNeeded();
  const cardText = (await card.innerText()).trim();
  await shot(a.page, 'p5-14-ar-reminder-card-mobile');
  await a.ctx.close();
  const arabic = (t) => /[؀-ۿ]/.test(t);
  const english = /\b(Mute|Reason|Cancel|Expiry reminder|Current|built-in|platform administrator|days)\b/;
  const fits = !!box && box.x >= 0 && box.x + box.width <= 390 + 1;
  check('P5BR-14-RTL-MOBILE', 'dir=rtl; dialog and card in Arabic with no English UI words; dialog inside the 390 px viewport',
    dir === 'rtl' && arabic(dlgText) && !english.test(dlgText.replace(/P2DOC \S+|P5BR\S*/g, '')) && arabic(cardText) && !english.test(cardText) && fits,
    { dir, dialogWidth: box?.width, dialogX: box?.x, englishInDialog: english.test(dlgText.replace(/P2DOC \S+|P5BR\S*/g, '')), englishInCard: english.test(cardText) });
});

await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
