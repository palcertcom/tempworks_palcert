// Phase 6 — browser-level acceptance (Playwright, synthetic data only).
//
// Seventeen checks of the Phase 6 user interface (authorization §12), each
// observed in a real browser against the production-mode API and the
// disposable fixture database started by serve-fixture.mjs: note reminders
// (TW-019 / BD-34), appointments and their conversion (TW-020 / BD-35), bulk
// financial transactions (TW-026 / BD-39..42), controlled localized API errors
// (F-1), a stable document-type reference after a rename, and Arabic / RTL.
// Database reads confirm what the screen shows (never instead of it).
//
// A screen is not evidence of scheduling, deduplication, delivery or financial
// atomicity: those are verified by the HTTP, database and captured-delivery
// tests 48–52. Two checks rewrite one request in flight (an assignee the
// picker never offers) to show the server's refusal and its message.
//
//   node test/browser/phase6-acceptance.mjs <out-dir> [id-regex]
//   node test/browser/phase5-acceptance.mjs <out-dir> [id-regex]
import { createRequire } from 'node:module';
import http from 'node:http';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, emailFor, ids, passwordFor, payloadOf, login, listOf } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { p2id, applicant, employee, codeOf } from '../security/lib/phase2.mjs';

// Prisma writes UTC into timestamp-without-time-zone columns. The test
// reader must interpret those values as UTC on every host, including DST.
process.env.TZ = "UTC";
process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const API = 'http://127.0.0.1:39125';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser6-out');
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
async function forward(route, override = null) {
  const req = route.request();
  const headers = { ...req.headers(), 'accept-encoding': 'identity' };
  const body = override ?? req.postDataBuffer();
  if (override) headers['content-length'] = String(override.length);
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

/** A fresh access token per setup call: a token cached at the start of a long browser run expires. */
async function tokenFor(label) {
  const r = await login(label);
  if (!r.accessToken) throw new Error(`setup login for ${label} failed: ${r.status}`);
  return r.accessToken;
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
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RUN = Date.now().toString(36).slice(-5);
const S = {};
const EN = JSON.parse(readFileSync(resolve(REPO_ROOT, 'src/i18n/locales/en/pages.json'), 'utf8'));
const ERR = (lang) => JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${lang}/errors.json`), 'utf8'));
const nameOf = async (id) => { const u = await one(`SELECT "firstName", "lastName" FROM users WHERE id = $1`, [id]); return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim(); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HR_NAME = await nameOf(ids.U_A_HR);
const ADMIN_NAME = await nameOf(ids.U_A_SYSADMIN);
const MULTI_NAME = await nameOf(ids.U_MULTI);

S.LAST = `Pripomienka${RUN}`;
S.EMP = await employee(`P6BR_EMP_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Mira', lastName: S.LAST });
const ADDRESS = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } };
const EMERGENCY = { emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 099' };
S.CAND_LAST = `Kandidat${RUN}`;
S.CAND = await applicant(`P6BR_CAND_${RUN}`, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Tomas', lastName: S.CAND_LAST,
  extra: { nationality: 'Testland', dateOfBirth: new Date('1989-05-06T00:00:00Z'), applicationData: JSON.stringify({ ...ADDRESS, ...EMERGENCY }) } });
S.BULK_LAST = `Hromadny${RUN}`;
S.B1 = await employee(`P6BR_B1_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Ala', lastName: `${S.BULK_LAST}a` });
S.B2 = await employee(`P6BR_B2_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Ben', lastName: `${S.BULK_LAST}b` });
S.B3 = await employee(`P6BR_B3_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Cyril', lastName: `${S.BULK_LAST}c` });
S.BULK_IDS = [S.B1, S.B2, S.B3];
const perm = await one(`SELECT id FROM permissions WHERE name = 'finance:bulk-create'`);
const financeRole = await one(`SELECT id FROM roles WHERE name = 'Finance'`);
const grantBulk = () => q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [financeRole.id, perm.id]);
const revokeBulk = () => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [financeRole.id, perm.id]);
await revokeBulk();

const NOTE_TEXT = `P6BR note ${RUN}: synthetic follow-up (first)`;
const NOTE2_TEXT = `P6BR note ${RUN}: synthetic follow-up (second)`;
const PRIVATE_TEXT = `P6BR private note ${RUN}: synthetic, confidential`;
const mkNote = async (ownerType, ownerId, text, isPrivate = false) => {
  const r = await api('POST', '/profile-notes', { token: await tokenFor('U_A_HR'), body: { ownerType, ownerId, text, isPrivate } });
  if (r.status >= 300) throw new Error(`note setup ${r.status}`);
  return payloadOf(r).id;
};
S.NOTE1 = await mkNote('EMPLOYEE', S.EMP, NOTE_TEXT);
S.NOTE2 = await mkNote('EMPLOYEE', S.EMP, NOTE2_TEXT);
S.PRIV = await mkNote('EMPLOYEE', S.EMP, PRIVATE_TEXT, true);
S.CNOTE = await mkNote('APPLICANT', S.CAND, `P6BR candidate note ${RUN}`);

const reminders = (noteId) => q(`SELECT * FROM profile_note_reminders WHERE "noteId" = $1 ORDER BY "createdAt"`, [noteId]);
const remEvents = (id) => q(`SELECT action, "actorId", version, details FROM profile_note_reminder_events WHERE "reminderId" = $1 ORDER BY "createdAt", id`, [id]);
const appts = (col, id) => q(`SELECT * FROM appointments WHERE "${col}" = $1 ORDER BY "createdAt"`, [id]);
const aptEvents = (id) => q(`SELECT action, "actorId", version FROM appointment_events WHERE "appointmentId" = $1 ORDER BY "createdAt", id`, [id]);

const notesTab = async (page, url) => {
  await page.goto(url); await settle(page, 1800);
  await page.locator('[role=tab][id$="-trigger-notes"]').click(); await settle(page, 1200);
};
const aptTab = async (page, url) => {
  await page.goto(url); await settle(page, 1800);
  await page.getByTestId('tab-appointments').click(); await settle(page, 1200);
};
const noteItem = (page, text) => page.locator('li', { hasText: text }).first();
const pick = async (page, triggerTestId, optionName, scope = page) => {
  await scope.getByTestId(triggerTestId).click(); await page.waitForTimeout(300);
  await page.getByRole('option', { name: optionName }).first().click(); await page.waitForTimeout(250);
};
const EMP_URL = `${SPA}/dashboard/employees/${S.EMP}`;
const CAND_URL = `${SPA}/dashboard/applicants/${S.CAND}`;

// ════ 01–04 note reminders (TW-019 / BD-34) ══════════════════════════════════
await guarded('P6BR-01-REMINDER-CREATE', 'create a note reminder in the browser: one assignee, Europe/Bratislava date and time', async () => {
  const a = await session('U_A_HR');
  await notesTab(a.page, EMP_URL);
  const li = noteItem(a.page, NOTE_TEXT);
  await li.getByTestId('note-reminder-add').click(); await a.page.waitForTimeout(800);
  const dlg = a.page.getByRole('dialog');
  await pick(a.page, 'note-reminder-assignee', new RegExp(`^${esc(HR_NAME)}$`), dlg);
  await dlg.getByTestId('note-reminder-date').fill('06.03.2027');
  await dlg.getByTestId('note-reminder-time').fill('09:00');
  const zone = (await dlg.getByTestId('note-reminder-zone').innerText()).trim();
  await shot(a.page, 'p6-01-reminder-create-dialog');
  await dlg.getByTestId('note-reminder-save').click(); await a.page.waitForTimeout(1500);
  const toast = await toastText(a.page);
  await settle(a.page, 800);
  const rowText = (await noteItem(a.page, NOTE_TEXT).getByTestId('note-reminder-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-01-reminder-created');
  await a.ctx.close();
  const rs = await reminders(S.NOTE1);
  const ev = rs[0] ? await remEvents(rs[0].id) : [];
  S.REM1 = rs[0]?.id;
  check('P6BR-01-REMINDER-CREATE', 'one SCHEDULED reminder, 06.03.2027 09:00 Europe/Bratislava = 08:00Z, assignee and creator the HR user, CREATED event; the row shows it',
    rs.length === 1 && rs[0].status === 'SCHEDULED' && rs[0].remindAt.toISOString() === '2027-03-06T08:00:00.000Z' && rs[0].localDate === '2027-03-06' && rs[0].localTime === '09:00'
      && rs[0].assigneeId === ids.U_A_HR && rs[0].createdById === ids.U_A_HR && ev.length === 1 && ev[0].action === 'CREATED' && /Europe\/Bratislava/.test(zone)
      && /2027-03-06/.test(rowText) && rowText.includes(HR_NAME) && /Scheduled/.test(rowText),
    { n: rs.length, remindAt: rs[0]?.remindAt, assignee: rs[0]?.assigneeId === ids.U_A_HR, events: ev.map((e) => e.action), zone, rowText: rowText.slice(0, 160), toast: toast.slice(0, 80) });
});

await guarded('P6BR-02-REMINDER-ASSIGN', 'assign the reminder to another authorized user (the tenant administrator) from the picker', async () => {
  const a = await session('U_A_HR');
  await notesTab(a.page, EMP_URL);
  const li = noteItem(a.page, NOTE_TEXT);
  await li.getByTestId('note-reminder-edit').first().click(); await a.page.waitForTimeout(800);
  const dlg = a.page.getByRole('dialog');
  await dlg.getByTestId('note-reminder-assignee').click(); await a.page.waitForTimeout(400);
  const options = (await a.page.getByRole('option').allInnerTexts()).map((s) => s.trim());
  await a.page.getByRole('option', { name: new RegExp(`^${esc(ADMIN_NAME)}$`) }).first().click(); await a.page.waitForTimeout(250);
  await dlg.getByTestId('note-reminder-save').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const rowText = (await noteItem(a.page, NOTE_TEXT).getByTestId('note-reminder-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-02-reminder-assigned');
  await a.ctx.close();
  const r = await one(`SELECT * FROM profile_note_reminders WHERE id = $1`, [S.REM1]);
  const ev = await remEvents(S.REM1);
  check('P6BR-02-REMINDER-ASSIGN', 'the picker lists the administrator; the reminder is assigned to it (version 2, REASSIGNED event by the HR user), time unchanged; the row shows the new assignee',
    options.includes(ADMIN_NAME) && r.assigneeId === ids.U_A_SYSADMIN && r.version === 2 && r.remindAt.toISOString() === '2027-03-06T08:00:00.000Z'
      && ev.at(-1)?.action === 'REASSIGNED' && ev.at(-1)?.actorId === ids.U_A_HR && rowText.includes(ADMIN_NAME),
    { options, assignee: r.assigneeId === ids.U_A_SYSADMIN, version: r.version, events: ev.map((e) => e.action), rowText: rowText.slice(0, 160) });
});

/** Submit the private-note reminder form with an assignee the picker never offers (request rewritten in flight). */
async function forgedPrivateAssignee(lang) {
  const a = await session('U_A_HR', lang ? { lang } : {});
  await a.page.route(`${API}/api/v1/profile-notes/${S.PRIV}/reminders`, async (route) => {
    if (route.request().method() !== 'POST') return forward(route);
    const body = JSON.parse(route.request().postData() || '{}');
    body.assigneeId = ids.U_MULTI;
    return forward(route, Buffer.from(JSON.stringify(body)));
  });
  await notesTab(a.page, EMP_URL);
  const li = noteItem(a.page, PRIVATE_TEXT);
  await li.getByTestId('note-reminder-add').click(); await a.page.waitForTimeout(900);
  const dlg = a.page.getByRole('dialog');
  await dlg.getByTestId('note-reminder-assignee').click(); await a.page.waitForTimeout(400);
  const options = (await a.page.getByRole('option').allInnerTexts()).map((s) => s.trim());
  await a.page.getByRole('option', { name: new RegExp(`^${esc(HR_NAME)}$`) }).first().click(); await a.page.waitForTimeout(250);
  await dlg.getByTestId('note-reminder-date').fill('08.03.2027');
  await dlg.getByTestId('note-reminder-time').fill('10:00');
  const resp = a.page.waitForResponse((r) => r.url().includes(`/profile-notes/${S.PRIV}/reminders`) && r.request().method() === 'POST', { timeout: 15000 });
  await dlg.getByTestId('note-reminder-save').click();
  const res = await resp;
  const body = await res.json().catch(() => ({}));
  await a.page.waitForTimeout(900);
  const toast = await toastText(a.page);
  const dir = await a.page.evaluate(() => document.documentElement.dir || document.body.dir);
  return { a, options, status: res.status(), code: body?.code, toast, dir };
}

await guarded('P6BR-03-PRIVATE-ASSIGNEE-REFUSED', 'a private note: the picker offers only users who may read it; a forged assignee who cannot read it is refused by the server and nothing is written', async () => {
  const r = await forgedPrivateAssignee(null);
  await shot(r.a.page, 'p6-03-private-assignee-refused');
  await r.a.ctx.close();
  const rs = await reminders(S.PRIV);
  const expected = ERR('en').note_reminder.ASSIGNEE_NOT_AUTHORIZED;
  check('P6BR-03-PRIVATE-ASSIGNEE-REFUSED', 'picker: author and administrator, never the non-author HR Manager; forged request → 400 NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED; the toast is the controlled message; no reminder stored',
    r.options.includes(HR_NAME) && !r.options.includes(MULTI_NAME) && r.status === 400 && r.code === 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED' && r.toast.includes(expected) && rs.length === 0,
    { options: r.options, status: r.status, code: r.code, toast: r.toast.slice(0, 160), stored: rs.length });
});

await guarded('P6BR-04-REMINDER-COMPLETE-CANCEL', 'complete one reminder and cancel another (with a reason) in the browser', async () => {
  const hr = await tokenFor('U_A_HR');
  for (const [t, label] of [['11:00', 'complete'], ['12:00', 'cancel']]) {
    const r = await api('POST', `/profile-notes/${S.NOTE2}/reminders`, { token: hr, body: { assigneeId: ids.U_A_HR, date: '2027-03-09', time: t } });
    if (r.status >= 300) throw new Error(`reminder setup ${label}: ${r.status}`);
    S[`REM_${label}`] = payloadOf(r).id;
  }
  const a = await session('U_A_HR');
  await notesTab(a.page, EMP_URL);
  const li = () => noteItem(a.page, NOTE2_TEXT);
  const rowAt = (time) => li().getByTestId('note-reminder-row').filter({ hasText: `2027-03-09 ${time}` }).first();
  await rowAt('11:00').getByTestId('note-reminder-complete').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  await rowAt('12:00').getByTestId('note-reminder-cancel').click(); await a.page.waitForTimeout(600);
  await a.page.fill('#note-reminder-cancel-reason', 'P6BR synthetic: follow-up no longer needed');
  await a.page.getByTestId('note-reminder-cancel-confirm').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const s1 = (await rowAt('11:00').getByTestId('note-reminder-status').innerText().catch(() => '')).trim();
  const s2 = (await rowAt('12:00').getByTestId('note-reminder-status').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-04-reminder-complete-cancel');
  await rowAt('12:00').getByTestId('note-reminder-history').click(); await a.page.waitForTimeout(1200);
  const hist = (await a.page.getByTestId('note-reminder-history-list').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-04-reminder-history');
  await a.ctx.close();
  const c = await one(`SELECT * FROM profile_note_reminders WHERE id = $1`, [S.REM_complete]);
  const x = await one(`SELECT * FROM profile_note_reminders WHERE id = $1`, [S.REM_cancel]);
  const ec = await remEvents(S.REM_complete); const ex = await remEvents(S.REM_cancel);
  check('P6BR-04-REMINDER-COMPLETE-CANCEL', 'COMPLETED (completedBy HR) and CANCELLED (reason stored); events COMPLETED / CANCELLED; badges and history show it; nothing deleted',
    c.status === 'COMPLETED' && c.completedById === ids.U_A_HR && x.status === 'CANCELLED' && x.cancelledById === ids.U_A_HR && /no longer needed/.test(x.cancelReason ?? '')
      && ec.at(-1)?.action === 'COMPLETED' && ex.at(-1)?.action === 'CANCELLED' && /Completed/.test(s1) && /Cancelled/.test(s2) && /no longer needed/.test(hist),
    { complete: c.status, cancel: x.status, reason: x.cancelReason, badges: [s1, s2], history: hist.slice(0, 200) });
});

// ════ 05–09 appointments (TW-020 / BD-35) ════════════════════════════════════
const fillAppointment = async (page, { type, date, time, location, notes, responsible, reminder }) => {
  const dlg = page.getByRole('dialog');
  if (type) await pick(page, 'appointment-type', new RegExp(`^${esc(EN.appointments.types[type])}$`), dlg);
  if (date) await dlg.getByTestId('appointment-date').fill(date);
  if (time) await dlg.getByTestId('appointment-time').fill(time);
  if (location !== undefined) await dlg.getByTestId('appointment-location').fill(location);
  if (notes !== undefined) await dlg.getByTestId('appointment-notes').fill(notes);
  if (responsible) await pick(page, 'appointment-responsible', new RegExp(`^${esc(responsible)}$`), dlg);
  if (reminder) {
    await dlg.getByTestId('appointment-reminder-on').click(); await page.waitForTimeout(300);
    await dlg.getByTestId('appointment-reminder-date').fill(reminder.date);
    await dlg.getByTestId('appointment-reminder-time').fill(reminder.time);
  }
  return dlg;
};

await guarded('P6BR-05-APPT-CANDIDATE', 'create a candidate appointment with a reminder from the candidate profile', async () => {
  const a = await session('U_A_HR');
  await aptTab(a.page, CAND_URL);
  await a.page.getByTestId('appointment-add').click(); await a.page.waitForTimeout(800);
  const dlg = await fillAppointment(a.page, { type: 'MEDICAL_EXAMINATION', date: '15.04.2027', time: '10:30', location: 'P6BR Synthetic Clinic', notes: 'P6BR synthetic: bring passport', responsible: HR_NAME, reminder: { date: '14.04.2027', time: '09:00' } });
  await shot(a.page, 'p6-05-candidate-appointment-form');
  await dlg.getByTestId('appointment-save').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const rowText = (await a.page.getByTestId('appointment-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-05-candidate-appointment');
  await a.ctx.close();
  const rows = await appts('applicantId', S.CAND);
  S.APT_C = rows[0]?.id;
  const ev = S.APT_C ? await aptEvents(S.APT_C) : [];
  check('P6BR-05-APPT-CANDIDATE', 'one SCHEDULED APPLICANT appointment: 15.04.2027 10:30 Bratislava (08:30Z), reminder 14.04.2027 09:00 (07:00Z), responsible HR, CREATED event; shown on the profile',
    rows.length === 1 && rows[0].ownerType === 'APPLICANT' && rows[0].tenantId === ids.T_A && rows[0].type === 'MEDICAL_EXAMINATION' && rows[0].startsAt.toISOString() === '2027-04-15T08:30:00.000Z'
      && rows[0].reminderAt?.toISOString() === '2027-04-14T07:00:00.000Z' && rows[0].responsibleUserId === ids.U_A_HR && rows[0].status === 'SCHEDULED' && ev[0]?.action === 'CREATED'
      && /Medical examination/.test(rowText) && /2027-04-15 10:30/.test(rowText),
    { n: rows.length, startsAt: rows[0]?.startsAt, reminderAt: rows[0]?.reminderAt, events: ev.map((e) => e.action), rowText: rowText.slice(0, 160) });
});

await guarded('P6BR-06-APPT-EMPLOYEE', 'create an employee appointment from the employee profile', async () => {
  const a = await session('U_A_HR');
  await aptTab(a.page, EMP_URL);
  await a.page.getByTestId('appointment-add').click(); await a.page.waitForTimeout(800);
  const dlg = await fillAppointment(a.page, { type: 'POLICE_REGISTRATION', date: '20.04.2027', time: '13:00', location: 'P6BR Synthetic Office', responsible: ADMIN_NAME });
  await dlg.getByTestId('appointment-save').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const rowText = (await a.page.getByTestId('appointment-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-06-employee-appointment');
  await a.ctx.close();
  const rows = await appts('employeeId', S.EMP);
  S.APT_E = rows[0]?.id;
  check('P6BR-06-APPT-EMPLOYEE', 'one SCHEDULED EMPLOYEE appointment 20.04.2027 13:00 (11:00Z), responsible the administrator, no reminder; shown on the profile',
    rows.length === 1 && rows[0].ownerType === 'EMPLOYEE' && rows[0].applicantId === null && rows[0].startsAt.toISOString() === '2027-04-20T11:00:00.000Z'
      && rows[0].responsibleUserId === ids.U_A_SYSADMIN && rows[0].reminderAt === null && /Police/.test(rowText) && rowText.includes(ADMIN_NAME),
    { n: rows.length, startsAt: rows[0]?.startsAt, rowText: rowText.slice(0, 160) });
});

await guarded('P6BR-07-APPT-EDIT-CANCEL', 'edit (reschedule, new location) and then cancel the employee appointment', async () => {
  const a = await session('U_A_HR');
  await aptTab(a.page, EMP_URL);
  await a.page.getByTestId('appointment-edit').first().click(); await a.page.waitForTimeout(800);
  const dlg = await fillAppointment(a.page, { date: '21.04.2027', time: '14:15', location: 'P6BR Synthetic Office, room 2' });
  await dlg.getByTestId('appointment-save').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const afterEdit = (await a.page.getByTestId('appointment-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-07-appointment-edited');
  const edited = await one(`SELECT * FROM appointments WHERE id = $1`, [S.APT_E]);
  await a.page.getByTestId('appointment-cancel').first().click(); await a.page.waitForTimeout(600);
  await a.page.fill('#appointment-cancel-reason', 'P6BR synthetic: office closed');
  await a.page.getByTestId('appointment-cancel-confirm').click(); await a.page.waitForTimeout(1500);
  await settle(a.page, 800);
  const status = (await a.page.getByTestId('appointment-status').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-07-appointment-cancelled');
  await a.ctx.close();
  const x = await one(`SELECT * FROM appointments WHERE id = $1`, [S.APT_E]);
  const ev = await aptEvents(S.APT_E);
  check('P6BR-07-APPT-EDIT-CANCEL', 'rescheduled to 21.04.2027 14:15 (12:15Z) with the new location (version 2), then CANCELLED with the reason (version 3); events kept; row not deleted',
    edited.startsAt.toISOString() === '2027-04-21T12:15:00.000Z' && edited.location === 'P6BR Synthetic Office, room 2' && edited.version === 2
      && x.status === 'CANCELLED' && x.cancelReason === 'P6BR synthetic: office closed' && x.cancelledById === ids.U_A_HR && x.version === 3
      && ev.map((e) => e.action).join(',').startsWith('CREATED') && ev.at(-1)?.action === 'CANCELLED' && /2027-04-21 14:15/.test(afterEdit) && /Cancelled/.test(status),
    { startsAt: edited.startsAt, location: edited.location, versions: [edited.version, x.version], status: x.status, events: ev.map((e) => e.action), badge: status });
});

await guarded('P6BR-08-APPT-LIST-FILTER', 'the appointment list: search by person, filter by status and person type', async () => {
  const a = await session('U_A_HR');
  await a.page.goto(`${SPA}/dashboard/appointments`); await settle(a.page, 2000);
  await a.page.getByTestId('appointments-search').fill(S.LAST); await settle(a.page, 1500);
  const byDefault = await a.page.getByTestId('appointments-row').count();
  await pick(a.page, 'appointments-filter-status', new RegExp(`^${esc(EN.appointments.filters.all)}$`)); await settle(a.page, 1500);
  const all = await a.page.getByTestId('appointments-row').count();
  await pick(a.page, 'appointments-filter-status', new RegExp(`^${esc(EN.appointments.status.CANCELLED)}$`)); await settle(a.page, 1500);
  const cancelled = await a.page.getByTestId('appointments-row').count();
  const cancelledText = (await a.page.getByTestId('appointments-rows').innerText()).trim();
  await shot(a.page, 'p6-08-appointments-filtered-cancelled');
  await pick(a.page, 'appointments-filter-status', new RegExp(`^${esc(EN.appointments.status.SCHEDULED)}$`)); await settle(a.page, 1500);
  const scheduled = await a.page.getByTestId('appointments-row').count();
  await a.page.getByTestId('appointments-clear').click(); await settle(a.page, 1200);
  await a.page.getByTestId('appointments-search').fill(S.CAND_LAST); await settle(a.page, 1200);
  await pick(a.page, 'appointments-filter-owner-type', new RegExp(`^${esc(EN.appointments.ownerType.APPLICANT)}$`)); await settle(a.page, 1500);
  const cand = await a.page.getByTestId('appointments-row').count();
  await pick(a.page, 'appointments-filter-owner-type', new RegExp(`^${esc(EN.appointments.ownerType.EMPLOYEE)}$`)); await settle(a.page, 1500);
  const candAsEmp = await a.page.getByTestId('appointments-row').count();
  await shot(a.page, 'p6-08-appointments-person-type');
  await a.ctx.close();
  check('P6BR-08-APPT-LIST-FILTER', 'employee search: 0 rows under the default status Scheduled (its only appointment is cancelled), 1 under All; status Cancelled: 1 (the cancelled one); status Scheduled: 0; candidate search + person type Candidate: 1, + Employee: 0',
    byDefault === 0 && all === 1 && cancelled === 1 && /Cancelled/.test(cancelledText) && scheduled === 0 && cand === 1 && candAsEmp === 0,
    { byDefault, all, cancelled, scheduled, cand, candAsEmp });
});

await guarded('P6BR-09-CONVERSION-PRESERVES', 'converting the candidate keeps its appointment (identity, schedule, reminder) and its note reminder; both are shown on the new employee profile', async () => {
  const hr = await tokenFor('U_A_HR');
  const nr = await api('POST', `/profile-notes/${S.CNOTE}/reminders`, { token: hr, body: { assigneeId: ids.U_A_HR, date: '2027-04-10', time: '08:30' } });
  if (nr.status >= 300) throw new Error(`candidate note reminder setup ${nr.status}`);
  S.CREM = payloadOf(nr).id;
  const aptBefore = await one(`SELECT id, "startsAt", "reminderAt", "responsibleUserId", type, status, version, notes, location FROM appointments WHERE id = $1`, [S.APT_C]);
  const remBefore = await one(`SELECT id, "noteId", "remindAt", "assigneeId", status, version FROM profile_note_reminders WHERE id = $1`, [S.CREM]);
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(CAND_URL); await settle(a.page, 2000);
  await a.page.getByRole('button', { name: /Convert to Employee/i }).first().click(); await a.page.waitForTimeout(700);
  for (const [sel, v] of [['#cv-addr1', '1 Synthetic Lane'], ['#cv-city', 'Testville'], ['#cv-country', 'Testland'], ['#cv-post', '00001'], ['#cv-ec', 'Ada Synthetic']]) {
    const el = a.page.locator(sel); if (await el.count()) { const cur = await el.inputValue().catch(() => ''); if (!cur) await el.fill(v); }
  }
  const ep = a.page.locator('#cv-ep');
  if (await ep.count() && !(await ep.inputValue().catch(() => ''))) await ep.fill('+421900000099').catch(async () => { await a.page.locator('#cv-ep input').last().fill('900000099'); });
  await a.page.getByRole('button', { name: /Confirm Conversion/i }).click(); await a.page.waitForTimeout(2500);
  const toast = await toastText(a.page);
  const emp = (await one(`SELECT "convertedToEmployeeId" id FROM applicants WHERE id = $1`, [S.CAND])).id;
  if (!emp) { await shot(a.page, 'p6-09-conversion-failed'); await a.ctx.close(); throw new Error(`not converted: ${toast.slice(0, 200)}`); }
  await aptTab(a.page, `${SPA}/dashboard/employees/${emp}`);
  const aptRow = (await a.page.getByTestId('appointment-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-09-converted-employee-appointments');
  await a.page.locator('[role=tab][id$="-trigger-notes"]').click(); await settle(a.page, 1500);
  const remRow = (await a.page.getByTestId('note-reminder-row').first().innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-09-converted-employee-note-reminder');
  await a.ctx.close();
  const apt = await one(`SELECT id, "startsAt", "reminderAt", "responsibleUserId", type, status, version, notes, location, "ownerType", "employeeId", "applicantId", "convertedAt" FROM appointments WHERE id = $1`, [S.APT_C]);
  const rem = await one(`SELECT id, "noteId", "remindAt", "assigneeId", status, version FROM profile_note_reminders WHERE id = $1`, [S.CREM]);
  const ev = await aptEvents(S.APT_C);
  const same = (x, y, keys) => keys.every((k) => String(x[k]) === String(y[k]));
  check('P6BR-09-CONVERSION-PRESERVES', 'same appointment id, schedule, reminder, responsible user, notes and status, version + 1 (an edit based on the candidate-stage version is stale, as P6-APT-CONVERSION-01), now EMPLOYEE-owned with the applicant kept as provenance and a CONVERTED event; the note reminder is unchanged; both visible on the employee profile',
    same(apt, aptBefore, ['id', 'startsAt', 'reminderAt', 'responsibleUserId', 'type', 'status', 'notes', 'location']) && apt.version === aptBefore.version + 1 && apt.ownerType === 'EMPLOYEE' && apt.employeeId === emp
      && apt.applicantId === S.CAND && !!apt.convertedAt && ev.at(-1)?.action === 'CONVERTED' && same(rem, remBefore, ['id', 'noteId', 'remindAt', 'assigneeId', 'status', 'version'])
      && /2027-04-15 10:30/.test(aptRow) && /2027-04-10 08:30/.test(remRow),
    { emp: !!emp, versions: [aptBefore.version, apt.version], owner: apt.ownerType, provenance: apt.applicantId === S.CAND, events: ev.map((e) => e.action), aptRow: aptRow.slice(0, 120), remRow: remRow.slice(0, 120) });
});

// ════ 10–14 bulk financial transactions (TW-026 / BD-39..42) ═════════════════
const recordsFor = (date) => q(`SELECT id, "entityId" "employeeId", "companyDisbursedAmount"::text amount, currency, "transactionType", "batchId", "tenantId" FROM financial_records WHERE "entityType" = 'EMPLOYEE' AND "entityId" = ANY($1::text[]) AND "transactionDate" = $2::date`, [S.BULK_IDS, date]);
const employeesPage = async (page, lang = 'en') => {
  const placeholder = JSON.parse(readFileSync(resolve(REPO_ROOT, `src/i18n/locales/${lang}/pages.json`), 'utf8')).employees.list.search;
  await page.goto(`${SPA}/dashboard/employees`); await settle(page, 2000);
  await page.getByPlaceholder(placeholder, { exact: true }).first().fill(S.BULK_LAST); await settle(page, 2200);
};
const selectBulkRows = async (page) => {
  for (const suffix of ['a', 'b', 'c']) {
    await page.getByRole('checkbox', { name: new RegExp(`${esc(S.BULK_LAST)}${suffix}`) }).first().check(); await page.waitForTimeout(200);
  }
};
const openBulk = async (page) => { await page.getByTestId('bulk-finance-open').click(); await page.waitForTimeout(900); return page.getByTestId('bulk-finance-dialog'); };
// Phase 7A (approval 1.7, P7-FINANCE-PERMISSION): finance:bulk-create is
// never implied by a role — not even the tenant administrator's. P6BR-10..13
// therefore grant it EXPLICITLY to the 'System Admin' role for their duration
// and revoke it afterwards; P6BR-14 keeps proving that without the grant the
// bulk action is absent and a revoked grant refuses the confirmation.
const adminRole = await one(`SELECT id FROM roles WHERE name = 'System Admin'`);
const grantAdminBulk = () => q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [adminRole.id, perm.id]);
const revokeAdminBulk = () => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [adminRole.id, perm.id]);
await grantAdminBulk();
const fillBulk = async (page, dlg, { date, amount }) => {
  await pick(page, 'bulk-finance-type', /^Cash Advance$/, dlg);
  await dlg.getByTestId('bulk-finance-date').fill(date);
  await dlg.getByTestId('bulk-finance-amount').fill(amount);
  await dlg.getByTestId('bulk-finance-description').fill(`P6BR synthetic bulk ${RUN}`);
};

await guarded('P6BR-10-BULK-SELECT', 'select employees on the employee list and open the bulk transaction dialog (tenant administrator)', async () => {
  const a = await session('U_A_SYSADMIN');
  await employeesPage(a.page);
  const before = (await a.page.getByTestId('bulk-finance-open').innerText()).trim();
  const disabledBefore = await a.page.getByTestId('bulk-finance-open').isDisabled();
  await selectBulkRows(a.page);
  const after = (await a.page.getByTestId('bulk-finance-open').innerText()).trim();
  await shot(a.page, 'p6-10-bulk-selection');
  const dlg = await openBulk(a.page);
  const visible = await dlg.isVisible();
  await shot(a.page, 'p6-10-bulk-dialog');
  await a.ctx.close();
  check('P6BR-10-BULK-SELECT', 'the bulk button is disabled with no selection and counts the 3 selected employees; the dialog opens', disabledBefore && /\(0\)/.test(before) && /\(3\)/.test(after) && visible,
    { before, after, disabledBefore, visible });
});

await guarded('P6BR-11-BULK-PREVIEW', 'the server-calculated preview: tenant, employees, amount, exact total; nothing written', async () => {
  const a = await session('U_A_SYSADMIN');
  await employeesPage(a.page); await selectBulkRows(a.page);
  const dlg = await openBulk(a.page);
  await fillBulk(a.page, dlg, { date: '12.05.2027', amount: '12.34' });
  const resp = a.page.waitForResponse((r) => r.url().endsWith('/finance/bulk/preview') && r.request().method() === 'POST');
  await dlg.getByTestId('bulk-finance-preview-btn').click();
  const server = await (await resp).json();
  await a.page.waitForTimeout(800);
  const total = (await dlg.getByTestId('bulk-finance-total').innerText()).trim();
  const previewText = (await dlg.getByTestId('bulk-finance-preview').innerText()).trim();
  const confirmEnabled = !(await dlg.getByTestId('bulk-finance-confirm-btn').isDisabled());
  await shot(a.page, 'p6-11-bulk-preview');
  await a.ctx.close();
  const p = server?.data ?? server;
  const recs = await recordsFor('2027-05-12');
  check('P6BR-11-BULK-PREVIEW', 'the screen shows the server total 37.02 EUR (3 × 12.34) and 3 of 3 eligible; confirm enabled; no financial record written by the preview',
    p.totalAmount === '37.02' && p.employeeCount === 3 && p.eligibleCount === 3 && total === '37.02 EUR' && /3/.test(previewText) && confirmEnabled && recs.length === 0,
    { serverTotal: p.totalAmount, shown: total, eligible: p.eligibleCount, confirmEnabled, written: recs.length });
});

await guarded('P6BR-12-BULK-CONFIRM', 'confirm a valid bulk transaction: one batch, one record per employee, in one transaction', async () => {
  const a = await session('U_A_SYSADMIN');
  await employeesPage(a.page); await selectBulkRows(a.page);
  const dlg = await openBulk(a.page);
  await fillBulk(a.page, dlg, { date: '13.05.2027', amount: '12.34' });
  await dlg.getByTestId('bulk-finance-preview-btn').click(); await a.page.waitForTimeout(1500);
  await dlg.getByTestId('bulk-finance-confirm-btn').click(); await a.page.waitForTimeout(2000);
  const result = (await dlg.getByTestId('bulk-finance-result').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-12-bulk-committed');
  await a.ctx.close();
  const recs = await recordsFor('2027-05-13');
  const batchId = recs[0]?.batchId;
  const batch = batchId ? await one(`SELECT * FROM financial_batches WHERE id = $1`, [batchId]) : null;
  const agg = batchId ? await one(`SELECT count(*)::int n FROM audit_logs WHERE action = 'FINANCIAL_BATCH_COMMITTED' AND "entityId" = $1`, [batchId]) : { n: 0 };
  check('P6BR-12-BULK-CONFIRM', '3 records of 12.34 EUR in tenant A sharing one batch; batch total 37.02, 3 employees, actor the administrator; one aggregate audit row; the dialog shows the result',
    recs.length === 3 && recs.every((r) => r.batchId === batchId && r.amount === '12.34' && r.currency === 'EUR' && r.tenantId === ids.T_A) && batch && String(batch.totalAmount) === '37.02'
      && batch.employeeCount === 3 && batch.actorId === ids.U_A_SYSADMIN && agg.n === 1 && result.includes(batchId ?? '#'),
    { records: recs.length, batch: batch && { total: String(batch.totalAmount), n: batch.employeeCount }, audit: agg.n, result: result.slice(0, 160) });
});

await guarded('P6BR-13-BULK-LOCKED', 'a locked payroll period: the preview names the lock, confirmation is impossible and nothing is written', async () => {
  const lockId = p2id(`P6BR_LOCK_${RUN}`);
  await q(`INSERT INTO attendance_locked_periods (id, year, month, "tenantId", "employeeId", "lockedAt") VALUES ($1, 2027, 6, $2, $3, now())`, [lockId, ids.T_A, S.B2]);
  try {
    const a = await session('U_A_SYSADMIN');
    await employeesPage(a.page); await selectBulkRows(a.page);
    const dlg = await openBulk(a.page);
    await fillBulk(a.page, dlg, { date: '10.06.2027', amount: '5.00' });
    await dlg.getByTestId('bulk-finance-preview-btn').click(); await a.page.waitForTimeout(1500);
    const issues = (await dlg.getByTestId('bulk-finance-issues').innerText().catch(() => '')).trim();
    const confirmDisabled = await dlg.getByTestId('bulk-finance-confirm-btn').isDisabled();
    await shot(a.page, 'p6-13-bulk-locked');
    await a.ctx.close();
    // The server refuses a confirmation of the locked selection as well (API, same session data).
    const t = await tokenFor('U_A_SYSADMIN');
    const body = { employeeIds: S.BULK_IDS, transactionType: 'Cash Advance', transactionDate: '2027-06-10', amount: '5.00', currency: 'EUR' };
    const pv = payloadOf(await api('POST', '/finance/bulk/preview', { token: t, body }));
    const cf = await api('POST', '/finance/bulk', { token: t, body: { ...body, previewToken: pv.previewToken, idempotencyKey: `p6br-${RUN}-locked` } });
    const recs = await recordsFor('2027-06-10');
    check('P6BR-13-BULK-LOCKED', 'the dialog lists the 06.2027 lock of one employee and keeps Confirm disabled; a confirmation is refused 400 FINANCE.PERIOD_LOCKED; no record written',
      /06\.2027/.test(issues) && confirmDisabled && cf.status === 400 && codeOf(cf) === 'FINANCE.PERIOD_LOCKED' && recs.length === 0,
      { issues: issues.slice(0, 200), confirmDisabled, confirm: `${cf.status} ${codeOf(cf)}`, written: recs.length });
  } finally {
    await q(`DELETE FROM attendance_locked_periods WHERE id = $1`, [lockId]);
  }
});

await revokeAdminBulk();

await guarded('P6BR-14-BULK-UNAUTHORIZED', 'an unauthorized financial batch: no bulk action without the permission; a permission revoked after the preview refuses the confirmation and nothing is written', async () => {
  const f0 = await session('U_A_FINANCE');
  await employeesPage(f0.page);
  const buttonsWithout = await f0.page.getByTestId('bulk-finance-open').count();
  await shot(f0.page, 'p6-14-finance-without-permission');
  await f0.ctx.close();
  await grantBulk();
  let errText = ''; let status = 0; let code = '';
  try {
    const f = await session('U_A_FINANCE');
    await employeesPage(f.page); await selectBulkRows(f.page);
    const dlg = await openBulk(f.page);
    await fillBulk(f.page, dlg, { date: '14.05.2027', amount: '7.50' });
    await dlg.getByTestId('bulk-finance-preview-btn').click(); await f.page.waitForTimeout(1500);
    await revokeBulk();
    const resp = f.page.waitForResponse((r) => r.url().endsWith('/finance/bulk') && r.request().method() === 'POST');
    await dlg.getByTestId('bulk-finance-confirm-btn').click();
    const res = await resp; status = res.status(); code = (await res.json().catch(() => ({})))?.code;
    await f.page.waitForTimeout(800);
    errText = (await dlg.getByTestId('bulk-finance-error').innerText().catch(() => '')).trim();
    await shot(f.page, 'p6-14-bulk-unauthorized-refused');
    await f.ctx.close();
  } finally { await revokeBulk(); }
  const recs = await recordsFor('2027-05-14');
  // The route's permission guard refuses first (GENERIC.FORBIDDEN); the service's own check answers FINANCE.BULK_NOT_PERMITTED. Either is a permission refusal; the screen must show its localized message, never the framework text.
  const errorsEn = ERR('en');
  const expected = code === 'FINANCE.BULK_NOT_PERMITTED' ? errorsEn.finance.BULK_NOT_PERMITTED : errorsEn.generic.FORBIDDEN;
  check('P6BR-14-BULK-UNAUTHORIZED', 'without finance:bulk-create the button is absent; after revocation the confirmation is refused 403 (GENERIC.FORBIDDEN from the permission guard or FINANCE.BULK_NOT_PERMITTED), shown as the localized message of that code and not the framework text "Forbidden resource"; no record written',
    buttonsWithout === 0 && status === 403 && ['GENERIC.FORBIDDEN', 'FINANCE.BULK_NOT_PERMITTED'].includes(code) && errText.includes(expected) && !/Forbidden resource/i.test(errText) && recs.length === 0,
    { buttonsWithout, status, code, errText: errText.slice(0, 160), written: recs.length });
});

// ════ 15 controlled localized API errors (F-1) ═══════════════════════════════
await guarded('P6BR-15-LOCALIZED-ERRORS', 'a controlled API error is shown in the user\'s language (German, Arabic) from its stable code; no raw code or server text', async () => {
  const out = {};
  for (const lang of ['de', 'ar']) {
    const r = await forgedPrivateAssignee(lang);
    await shot(r.a.page, `p6-15-localized-error-${lang}`);
    await r.a.ctx.close();
    out[lang] = { status: r.status, code: r.code, toast: r.toast, dir: r.dir, expected: ERR(lang).note_reminder.ASSIGNEE_NOT_AUTHORIZED };
  }
  const en = ERR('en').note_reminder.ASSIGNEE_NOT_AUTHORIZED;
  const rs = await reminders(S.PRIV);
  const ok = (l) => out[l].status === 400 && out[l].code === 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED' && out[l].toast.includes(out[l].expected) && !out[l].toast.includes(en) && !/NOTE_REMINDER\./.test(out[l].toast);
  check('P6BR-15-LOCALIZED-ERRORS', 'German and Arabic toasts equal errors.json for NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED (no English, no code); Arabic page dir=rtl; nothing stored',
    ok('de') && ok('ar') && out.ar.dir === 'rtl' && rs.length === 0,
    { de: out.de.toast.slice(0, 140), ar: out.ar.toast.slice(0, 140), dirAr: out.ar.dir, stored: rs.length });
});

// ════ 16 stable document-type reference after a rename (P6-DOCUMENT-TYPE-SCHEMA) ═
await guarded('P6BR-16-DOCTYPE-RENAME', 'a job type requiring a document type by id keeps the requirement after the type is renamed in the browser; the configuration view shows the current name', async () => {
  const typeId = (await one(`INSERT INTO document_types (id, name, category, "updatedAt") VALUES ($1, $2, 'Synthetic', now()) RETURNING id`, [p2id(`P6BR_TYPE_${RUN}`), `P6BR Fitness ${RUN}`])).id;
  const op = await tokenFor('U_PA_OPERATOR');
  const jt = await api('POST', '/settings/job-types', { token: op, body: { name: `P6BR Job ${RUN}`, requiredDocumentTypeIds: [typeId] } });
  if (jt.status >= 300) throw new Error(`job type setup ${jt.status} ${codeOf(jt)}`);
  const jtId = payloadOf(jt).id;
  const refBefore = await q(`SELECT id, "documentTypeId", resolution FROM document_requirement_refs WHERE "jobTypeId" = $1`, [jtId]);
  const a = await session('U_PA_OPERATOR');
  const pageText = async () => (await a.page.locator('main').first().innerText().catch(async () => a.page.locator('body').innerText())).trim();
  await a.page.goto(`${SPA}/dashboard/settings/job-types`); await settle(a.page, 2000);
  const beforeText = await pageText();
  await a.page.goto(`${SPA}/dashboard/settings/document-types/${typeId}/edit`); await settle(a.page, 2000);
  await a.page.fill('#name', `P6BR Medical Fitness ${RUN} (renamed)`);
  await a.page.locator('button[type=submit]').first().click(); await a.page.waitForTimeout(2000);
  await a.page.goto(`${SPA}/dashboard/settings/job-types`); await settle(a.page, 2000);
  await a.page.getByText(`P6BR Job ${RUN}`).first().scrollIntoViewIfNeeded().catch(() => {});
  const afterText = await pageText();
  await shot(a.page, 'p6-16-doctype-renamed-job-type');
  await a.ctx.close();
  const typeRow = await one(`SELECT name FROM document_types WHERE id = $1`, [typeId]);
  const refAfter = await q(`SELECT id, "documentTypeId", resolution FROM document_requirement_refs WHERE "jobTypeId" = $1`, [jtId]);
  const cand = await applicant(`P6BR_DTCAND_${RUN}`, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ida', lastName: `Ref${RUN}`, extra: { jobTypeId: jtId } });
  const req = await api('GET', `/document-procurements/requirements?ownerType=APPLICANT&ownerId=${cand}`, { token: await tokenFor('U_A_HR') });
  const reqRow = (payloadOf(req)?.requirements ?? []).find((x) => x.documentTypeId === typeId);
  check('P6BR-16-DOCTYPE-RENAME', 'renamed in the browser; the job type shows the new name (was the old); the stored reference is the same row and id, RESOLVED; a candidate of the job type still requires the type',
    typeRow.name === `P6BR Medical Fitness ${RUN} (renamed)` && beforeText.includes(`P6BR Fitness ${RUN}`) && afterText.includes(`P6BR Medical Fitness ${RUN} (renamed)`) && !afterText.includes(`P6BR Fitness ${RUN}`)
      && JSON.stringify(refAfter) === JSON.stringify(refBefore) && refAfter.length === 1 && refAfter[0].documentTypeId === typeId && refAfter[0].resolution === 'RESOLVED' && !!reqRow,
    { name: typeRow.name, before: beforeText.includes(`P6BR Fitness ${RUN}`), after: afterText.includes(`P6BR Medical Fitness ${RUN} (renamed)`), refSame: JSON.stringify(refAfter) === JSON.stringify(refBefore), requirement: reqRow && { state: reqRow.state, name: reqRow.documentTypeName }, reqStatus: req.status });
});

// ════ 17 Arabic / RTL ════════════════════════════════════════════════════════
await guarded('P6BR-17-RTL', 'Arabic: reminders, appointments, the appointment list and the bulk dialog are translated and right-to-left; dialogs fit a phone-sized screen', async () => {
  const arabic = (t) => /[؀-ۿ]/.test(t);
  const englishUi = /\b(Reminder|Reminders|Scheduled|Cancelled|Completed|Appointments?|Responsible|Preview|Confirm|Amount|Currency|Transaction)\b/;
  const strip = (t) => t.replace(/P6BR[^\n]*|Pripomienka\S*|Hromadny\S*|Kandidat\S*|Europe\/Bratislava|EUR|Cash Advance/g, '');
  const a = await session('U_A_HR', { lang: 'ar' });
  await notesTab(a.page, EMP_URL);
  const dir = await a.page.evaluate(() => document.documentElement.dir || document.body.dir);
  const rem = (await noteItem(a.page, NOTE_TEXT).getByTestId('note-reminders').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-17-ar-note-reminders');
  await a.page.getByTestId('tab-appointments').click(); await settle(a.page, 1500);
  const apt = (await a.page.getByTestId('profile-appointments').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-17-ar-profile-appointments');
  await a.page.goto(`${SPA}/dashboard/appointments`); await settle(a.page, 2000);
  const list = (await a.page.getByTestId('appointments-page').innerText().catch(() => '')).trim();
  await shot(a.page, 'p6-17-ar-appointments-list');
  await a.ctx.close();
  // The bulk dialog needs finance:bulk-create (approval 1.7): the same explicit, temporary role grant as P6BR-10..13.
  await grantAdminBulk();
  const m = await session('U_A_SYSADMIN', { lang: 'ar', viewport: { width: 390, height: 844 } });
  await employeesPage(m.page, 'ar'); await selectBulkRows(m.page);
  await m.page.getByTestId('bulk-finance-open').scrollIntoViewIfNeeded();
  const dlg = await openBulk(m.page);
  await fillBulk(m.page, dlg, { date: '17.05.2027', amount: '1.00' });
  await dlg.getByTestId('bulk-finance-preview-btn').click(); await m.page.waitForTimeout(1500);
  const bulk = (await dlg.innerText()).trim();
  const box = await dlg.boundingBox();
  const mdir = await m.page.evaluate(() => document.documentElement.dir || document.body.dir);
  await shot(m.page, 'p6-17-ar-bulk-preview-mobile');
  await m.ctx.close();
  await revokeAdminBulk();
  const fits = !!box && box.x >= 0 && box.x + box.width <= 391;
  const texts = { rem, apt, list, bulk };
  const bad = Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, (strip(v).match(englishUi) ?? [null])[0]]));
  check('P6BR-17-RTL', 'dir=rtl on desktop and phone; reminder row, appointment card, list and bulk preview in Arabic with no English UI words; the bulk dialog fits the 390 px screen; nothing committed',
    dir === 'rtl' && mdir === 'rtl' && Object.values(texts).every(arabic) && Object.values(bad).every((x) => x === null) && fits && (await recordsFor('2027-05-17')).length === 0,
    { dir, mdir, english: bad, fits, dialogX: box?.x, dialogW: box?.width });
});

await revokeBulk();
await revokeAdminBulk();
await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
