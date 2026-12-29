// Phase 4 — browser-level acceptance (Playwright, synthetic data only).
//
// The 19 checks of the Phase 4 authorization (§13), each observed in a real
// browser against the production-mode API and the disposable fixture
// database started by serve-fixture.mjs, plus Arabic / RTL of the new
// screens. Each check records PASS / FAIL with the observed values;
// screenshots are written to <out-dir>. Database reads confirm what the
// screen shows (never instead of it).
//
//   node test/browser/phase4-acceptance.mjs <out-dir> [id-regex]
//
// Throttle spreading and session helpers as in phase3-acceptance.mjs (the
// application, its headers and its CORS handling are unchanged). Playwright
// is the pre-installed copy of the environment (no manifest change).
import { createRequire } from 'node:module';
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api, emailFor, ids, multipart, passwordFor, login, payloadOf } from '../security/lib/http.mjs';
import { q, one, closeDb } from '../security/lib/db.mjs';
import { p2id, applicant, employee, document } from '../security/lib/phase2.mjs';
import { docType, workflowWith } from '../security/lib/phase4.mjs';

process.env.SECFIX_PORT = process.env.SECFIX_PORT || '39125';
const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const API = 'http://127.0.0.1:39125';
const OUT = resolve(process.argv[2] || '/tmp/tw-browser4-out');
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
const pdfBytes = (label) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\n% ${label}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);

function png(w = 48, h = 32) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 40 + x * 4; raw[o + 1] = 90; raw[o + 2] = 160 + y * 2; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ── synthetic setup (API + fixture database) ────────────────────────────────
// Each run uses its own synthetic labels so the script can be re-run on the same fixture.
const RUN = Date.now().toString(36).slice(-5);
const S = {};
const hr = await login('U_A_HR');
const HR = hr.accessToken;
if (!HR) throw new Error('setup login failed');
const must = (r, what) => { if (r.status >= 300) throw new Error(`setup ${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); return payloadOf(r); };
async function cand(label, firstName, lastName, extra = {}) {
  return applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName, lastName, extra: { nationality: 'Slovak', ...extra } });
}
async function assign(candId, wf) {
  must(await api('POST', '/workflows/assign', { token: HR, body: { candidateId: candId, workflowId: wf.id } }), `assign ${candId}`);
  return (await one(`SELECT id FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [candId])).id;
}
const openProgress = async (asg) => one(`SELECT id, "stageId" FROM candidate_stage_progress WHERE "assignmentId" = $1 AND status IN ('ACTIVE','IN_PROGRESS')`, [asg]);
const stageOf = async (candId) => (await one(`SELECT s.name FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id = p."assignmentId" JOIN workflow_stages s ON s.id = p."stageId"
                                               WHERE a."candidateId" = $1 AND p.status IN ('ACTIVE','IN_PROGRESS')`, [candId]))?.name ?? null;
{
  S.D1 = await docType(`P4BR_D1_${RUN}`, `P4 Browser Passport ${RUN}`);
  S.D2 = await docType(`P4BR_D2_${RUN}`, `P4 Browser Medical ${RUN}`);
  S.WF = await workflowWith(`P4BR_WF_${RUN}`, 'A', [
    { name: 'P4B Documents', requiredDocs: [S.D1.id, S.D2.id] },
    { name: 'P4B Interview' },
    { name: 'P4B Approval', requiresApproval: true },   // no approvers configured: improperly configured (BD-31)
    { name: 'P4B Placement', isFinal: true },
  ]);
  // 1–5: one candidate per document state.
  S.C_MISS = await cand(`P4BR_MISS_${RUN}`, 'Mira', 'Chyba');
  S.C_APPL = await cand(`P4BR_APPL_${RUN}`, 'Adam', 'Ziadost');
  S.C_PEND = await cand(`P4BR_PEND_${RUN}`, 'Petra', 'Kontrola');
  S.C_VER = await cand(`P4BR_VER_${RUN}`, 'Viktor', 'Overeny');
  S.C_APR = await cand(`P4BR_APR_${RUN}`, 'Alena', 'Schvalenie');
  S.C_NOTES = await cand(`P4BR_NOTES_${RUN}`, 'Nora', 'Poznamky');
  for (const k of ['C_MISS', 'C_APPL', 'C_PEND', 'C_VER', 'C_APR', 'C_NOTES']) S[`ASG_${k}`] = await assign(S[k], S.WF);
  must(await api('PUT', '/document-procurements', { token: HR, body: { ownerType: 'APPLICANT', ownerId: S.C_APPL, documentTypeId: S.D1.id, status: 'APPLIED' } }), 'procurement APPLIED');
  for (const [k, st] of [['C_PEND', 'PENDING'], ['C_VER', 'VERIFIED'], ['C_APR', 'VERIFIED'], ['C_NOTES', 'VERIFIED']]) {
    for (const d of ['D1', 'D2']) await document(`P4BR_${k}_${d}_${RUN}`, { tenant: 'A', ownerType: 'APPLICANT', ownerId: S[k], typeId: S[d].id, status: st });
  }
  // C_APR: Documents → Interview → Approval (through the API, by the rules).
  for (const st of [1, 2]) must(await api('POST', `/workflows/assignments/${S.ASG_C_APR}/advance`, { token: HR, body: { stageId: S.WF.stages[st] } }), `advance C_APR to ${st}`);
  // C_NOTES: notes on an EARLIER stage, then on the current one (5 shared + 1 private of the author).
  const p1 = await openProgress(S.ASG_C_NOTES);
  S.NOTE_EARLY = must(await api('POST', `/workflows/progress/${p1.id}/notes`, { token: HR, body: { content: 'P4B note 1 (earlier stage)', isPrivate: false } }), 'note 1').id;
  must(await api('POST', `/workflows/assignments/${S.ASG_C_NOTES}/advance`, { token: HR, body: { stageId: S.WF.stages[1] } }), 'advance C_NOTES');
  const p2 = await openProgress(S.ASG_C_NOTES);
  S.NOTES = [S.NOTE_EARLY];
  for (const n of [2, 3, 4, 5]) {
    await new Promise((r) => setTimeout(r, 30));
    S.NOTES.push(must(await api('POST', `/workflows/progress/${p2.id}/notes`, { token: HR, body: { content: `P4B note ${n}`, isPrivate: false } }), `note ${n}`).id);
  }
  await new Promise((r) => setTimeout(r, 30));
  S.NOTE_PRIVATE = must(await api('POST', `/workflows/progress/${p2.id}/notes`, { token: HR, body: { content: 'P4B private note 6', isPrivate: true } }), 'note 6').id;

  // 12: a lead with a profile note (promoted to candidate in the browser).
  S.LEAD = await applicant(`P4BR_LEAD_${RUN}`, { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Lea', lastName: 'Zaujemca', extra: { nationality: 'Slovak' } });
  must(await api('POST', '/profile-notes', { token: HR, body: { ownerType: 'APPLICANT', ownerId: S.LEAD, text: 'P4B lead note (must survive promotion)' } }), 'lead note');
  // 13 / 15 / 11: a candidate with a note + attachment (converted in the browser).
  S.CONV = await cand(`P4BR_CONV_${RUN}`, 'Karol', 'Prevod', { dateOfBirth: new Date('1990-04-04') });
  S.CONV_NOTE = must(await api('POST', '/profile-notes', { token: HR, body: { ownerType: 'CANDIDATE', ownerId: S.CONV, text: 'P4B candidate note with attachment' } }), 'conv note').id;
  {
    const m = multipart({}, { field: 'file', name: 'p4b-note-attachment.png', type: 'image/png', content: png() });
    must(await api('POST', `/profile-notes/${S.CONV_NOTE}/attachments`, { token: HR, raw: m.raw, headers: m.headers }), 'attachment');
  }
  S.CONV_PRIVATE = must(await api('POST', '/profile-notes', { token: HR, body: { ownerType: 'CANDIDATE', ownerId: S.CONV, text: 'P4B private candidate note', isPrivate: true } }), 'conv private').id;
  // 14: a candidate without nationality.
  S.NONAT = await cand(`P4BR_NONAT_${RUN}`, 'Nikola', 'Bezstatna', { nationality: null, dateOfBirth: new Date('1991-05-05') });
  // 16: an employee with a contract (document) — ended in the browser with a termination document.
  S.TERM_TYPE = p2id(`P4BR_TYPE_TERM_${RUN}`);
  await q(`INSERT INTO document_types (id, name, code, category, required, "trackExpiry", "isActive", "updatedAt")
    VALUES ($1, $2, $3, 'Administrative', false, false, true, now()) ON CONFLICT (id) DO NOTHING`, [S.TERM_TYPE, `P4 Browser Termination ${RUN}`, `P4T${RUN}`.toUpperCase().slice(0, 8)]);
  S.TERM_EMP = await employee(`P4BR_TERM_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Tomas', lastName: 'Ukonceny' });
  {
    const m = multipart({ startDate: '2026-01-01', contractType: 'Fixed-term' }, { field: 'file', name: 'p4-browser-contract.pdf', type: 'application/pdf', content: pdfBytes('contract') });
    const c = must(await api('POST', `/employees/${S.TERM_EMP}/contracts/with-document`, { token: HR, raw: m.raw, headers: m.headers }), 'contract');
    S.CONTRACT = c.id; S.CONTRACT_DOC = c.documentId;
  }
  // 17 / 18: attendance (tenant A employee + tenant B employee), locks, a supporting document.
  S.ATT_A = await employee(`P4BR_ATT_A_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Anna', lastName: 'Dochadzka' });
  S.ATT_A2 = await employee(`P4BR_ATT_A2_${RUN}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Boris', lastName: 'Dochadzka' });
  S.ATT_B = await employee(`P4BR_ATT_B_${RUN}`, { tenant: 'B', agency: 'AG_B1', firstName: 'Cyril', lastName: 'Inyklient' });
  // Attendance readers of a non-system agency need an employee-agency grant (Phase 3.22 rule).
  for (const [emp, user] of [[S.ATT_A, 'U_A_SYSADMIN'], [S.ATT_A2, 'U_A_SYSADMIN'], [S.ATT_B, 'U_B_HR']]) {
    const ag = (await one(`SELECT "agencyId" FROM users WHERE id = $1`, [ids[user]])).agencyId;
    if (ag) await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, true) ON CONFLICT DO NOTHING`, [p2id(`P4BR_EAA_${emp}`), emp, ag]);
  }
  const admin = await login('U_A_SYSADMIN');
  S.ADMIN = admin.accessToken;
  // The tenant-wide lock may exist from an earlier run on the same fixture (409 duplicate).
  { const r = await api('POST', '/attendance/locked-periods', { token: S.ADMIN, body: { year: 2031, month: 3 } }); if (r.status >= 300 && r.status !== 409) must(r, 'tenant-wide lock 2031-03'); }
  must(await api('POST', '/attendance/locked-periods', { token: S.ADMIN, body: { year: 2031, month: 4, employeeId: S.ATT_A2 } }), 'employee lock 2031-04');
  // Supporting document on an attendance record of an unlocked month.
  const rec = must(await api('POST', '/attendance', { token: S.ADMIN, body: { employeeId: S.ATT_A, date: '2031-05-12', status: 'SICK' } }), 'attendance record');
  S.ATT_REC = rec.id ?? rec.record?.id;
  {
    const m = multipart({ name: 'P4B sick note', documentTypeId: ids.DOCTYPE_PASSPORT, entityType: 'ATTENDANCE', entityId: S.ATT_REC, issueDate: '2031-05-12', expiryDate: '2032-12-31' }, { field: 'file', name: 'p4b-sick-note.pdf', type: 'application/pdf', content: pdfBytes('sick') });
    S.ATT_DOC = must(await api('POST', '/documents/upload', { token: S.ADMIN, raw: m.raw, headers: m.headers }), 'supporting document').id;
  }
  console.log('setup done');
}

const board = (page) => page.goto(`${SPA}/dashboard/workflows/${S.WF.id}`).then(() => settle(page, 2000));
const row = (page, candId) => page.locator(`[data-testid="board-candidate-row"][data-candidate-id="${candId}"]`);
async function stageRequirements(page, candId, name) {
  await page.goto(`${SPA}/dashboard/workflows/stage/${S.WF.stages[0]}`); await settle(page, 2000);
  await page.locator('main').getByText(name, { exact: false }).first().click(); await settle(page, 1500);
  return page.getByTestId('requirements-list').first();
}
const reqStates = (list) => list.getByTestId('requirement-row').evaluateAll((els) => els.map((e) => ({ state: e.getAttribute('data-state'), text: e.innerText.replace(/\s+/g, ' ').trim() })));

// ════ 1–4 Required documents (BD-20) ═══════════════════════════════════════
let s = await session('U_A_HR');
await guarded('P4BR-01-MISSING', 'missing mandatory documents: red badge on the board, both requirements MISSING on the stage page, Complete disabled', async () => {
  await board(s.page);
  const r = row(s.page, S.C_MISS);
  const tone = await r.getByTestId('required-docs-badge').getAttribute('data-tone');
  const disabled = await r.getByTestId('board-complete-stage').isDisabled();
  await r.scrollIntoViewIfNeeded(); await shot(s.page, 'p4-01-board-missing');
  const list = await stageRequirements(s.page, S.C_MISS, 'Mira');
  const st = await reqStates(list);
  await shot(s.page, 'p4-01-stage-missing');
  check('P4BR-01-MISSING', 'badge red; Complete disabled; 2 requirements, both MISSING (Not provided)',
    tone === 'red' && disabled && st.length === 2 && st.every((x) => x.state === 'MISSING'), { tone, disabled, st });
});
await guarded('P4BR-02-APPLIED', 'procurement APPLIED is shown but never satisfies: requirement stays MISSING (red), procurement select shows Applied', async () => {
  await board(s.page);
  const tone = await row(s.page, S.C_APPL).getByTestId('required-docs-badge').getAttribute('data-tone');
  const list = await stageRequirements(s.page, S.C_APPL, 'Adam');
  const rows = list.getByTestId('requirement-row');
  const passport = rows.filter({ hasText: 'P4 Browser Passport' });
  const state = await passport.getAttribute('data-state');
  const proc = await passport.getByTestId('procurement-select').inputValue();
  await shot(s.page, 'p4-02-stage-applied');
  check('P4BR-02-APPLIED', 'badge red; passport requirement MISSING with procurement APPLIED', tone === 'red' && state === 'MISSING' && proc === 'APPLIED', { tone, state, proc });
});
await guarded('P4BR-03-PENDING', 'PENDING documents are "in review": amber badge, requirements IN_REVIEW, Complete disabled', async () => {
  await board(s.page);
  const r = row(s.page, S.C_PEND);
  const tone = await r.getByTestId('required-docs-badge').getAttribute('data-tone');
  const disabled = await r.getByTestId('board-complete-stage').isDisabled();
  const list = await stageRequirements(s.page, S.C_PEND, 'Petra');
  const st = await reqStates(list);
  await shot(s.page, 'p4-03-stage-pending');
  check('P4BR-03-PENDING', 'badge amber; Complete disabled; both IN_REVIEW', tone === 'amber' && disabled && st.length === 2 && st.every((x) => x.state === 'IN_REVIEW'), { tone, disabled, st });
});
await guarded('P4BR-04-VERIFIED', 'VERIFIED documents satisfy: green badge, requirements SATISFIED, Complete enabled', async () => {
  await board(s.page);
  const r = row(s.page, S.C_VER);
  const tone = await r.getByTestId('required-docs-badge').getAttribute('data-tone');
  const enabled = await r.getByTestId('board-complete-stage').isEnabled();
  await r.scrollIntoViewIfNeeded(); await shot(s.page, 'p4-04-board-verified');
  const list = await stageRequirements(s.page, S.C_VER, 'Viktor');
  const st = await reqStates(list);
  await shot(s.page, 'p4-04-stage-verified');
  check('P4BR-04-VERIFIED', 'badge green; Complete enabled; both SATISFIED', tone === 'green' && enabled && st.every((x) => x.state === 'SATISFIED') && st.length === 2, { tone, enabled, st });
});

// ════ 5–6 Stage completion (BD-31) ═════════════════════════════════════════
await guarded('P4BR-05-COMPLETE', 'board "Complete stage" (no approval, documents satisfied) moves the candidate to the next stage; the missing-documents row stays', async () => {
  await board(s.page);
  const beforeMiss = await stageOf(S.C_MISS);
  await row(s.page, S.C_VER).getByTestId('board-complete-stage').click();
  await settle(s.page, 2000);
  const after = await stageOf(S.C_VER);
  const shown = (await row(s.page, S.C_VER).innerText()).includes('P4B Interview');
  // Negative control in the same browser: forcing a click on the disabled control does nothing.
  await row(s.page, S.C_MISS).getByTestId('board-complete-stage').click({ force: true }).catch(() => {});
  await settle(s.page, 800);
  const afterMiss = await stageOf(S.C_MISS);
  await shot(s.page, 'p4-05-board-completed');
  check('P4BR-05-COMPLETE', 'Viktor now in P4B Interview (DB + row); Mira still in P4B Documents', after === 'P4B Interview' && shown && beforeMiss === 'P4B Documents' && afterMiss === 'P4B Documents', { after, shown, afterMiss });
});
await guarded('P4BR-06-NO-APPROVERS', 'approval-required stage without eligible approvers: no Complete on the board; moving on from the profile is refused with the localized reason; nothing changes', async () => {
  await board(s.page);
  const r = row(s.page, S.C_APR);
  const hasComplete = await r.getByTestId('board-complete-stage').count();
  const approvalLink = await r.getByRole('link').filter({ hasText: /stage page/i }).count();
  await r.scrollIntoViewIfNeeded(); await shot(s.page, 'p4-06-board-approval-row');
  await s.page.goto(`${SPA}/dashboard/candidates/${S.C_APR}?tab=workflow`); await settle(s.page, 2000);
  const tab = s.page.getByRole('tab', { name: /Workflow/i }).first();
  if (await tab.count()) { await tab.click(); await settle(s.page, 1200); }
  const stageRow = s.page.locator('main').getByText('P4B Placement', { exact: true }).first();
  await stageRow.scrollIntoViewIfNeeded();
  const container = stageRow.locator('xpath=ancestor::div[contains(@class,"rounded") or contains(@class,"border")][1]');
  const set = container.getByRole('button', { name: /Set Current/i });
  await set.click(); await s.page.waitForTimeout(1200);
  const toast = await toastText(s.page);
  await shot(s.page, 'p4-06-profile-refused');
  const st = await stageOf(S.C_APR);
  check('P4BR-06-NO-APPROVERS', 'board row: no Complete button, link to the stage page; profile move refused with "no eligible approvers" message; candidate still in P4B Approval',
    hasComplete === 0 && approvalLink === 1 && /approver/i.test(toast) && st === 'P4B Approval', { hasComplete, approvalLink, toast: toast.slice(0, 160), st });
});

// ════ 7–10 Notes (BD-30, BD-32) ═══════════════════════════════════════════
await guarded('P4BR-07-LATEST3', 'board row shows the three latest notes the viewer may see', async () => {
  await board(s.page);
  const r = row(s.page, S.C_NOTES);
  const notes = (await r.getByTestId('board-latest-notes').getByTestId('candidate-note').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  await r.scrollIntoViewIfNeeded(); await shot(s.page, 'p4-07-board-latest3');
  check('P4BR-07-LATEST3', 'author sees 3 notes: private 6, 5, 4 (newest first)', notes.length === 3 && /private note 6/.test(notes[0]) && /note 5/.test(notes[1]) && /note 4/.test(notes[2]), { notes });
});
await guarded('P4BR-08-VIEWALL', 'View All lists every visible note including the earlier stage', async () => {
  await board(s.page);
  const r = row(s.page, S.C_NOTES);
  const label = await r.getByTestId('notes-view-all-button').innerText();
  await r.getByTestId('notes-view-all-button').click(); await settle(s.page, 1200);
  const dlg = s.page.getByTestId('notes-view-all');
  const all = (await dlg.getByTestId('candidate-note').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  await shot(s.page, 'p4-08-view-all');
  await s.page.keyboard.press('Escape');
  check('P4BR-08-VIEWALL', '6 notes for the author, incl. "note 1 (earlier stage)" with its stage name', all.length === 6 && all.some((t) => /earlier stage/.test(t) && /P4B Documents/.test(t)), { label, count: all.length });
});
await s.ctx.close();
await guarded('P4BR-09-PRIVATE', 'private note: visible to the author and the tenant admin, never to another member', async () => {
  const o = await session('U_MULTI');
  await board(o.page);
  const r = row(o.page, S.C_NOTES);
  const other = (await r.getByTestId('board-latest-notes').innerText()).replace(/\s+/g, ' ');
  await r.getByTestId('notes-view-all-button').click(); await settle(o.page, 1200);
  const otherAll = (await o.page.getByTestId('notes-view-all').innerText()).replace(/\s+/g, ' ');
  await shot(o.page, 'p4-09-other-member-view-all');
  await o.ctx.close();
  const a = await session('U_A_SYSADMIN');
  await board(a.page);
  const adminRow = (await row(a.page, S.C_NOTES).getByTestId('board-latest-notes').innerText()).replace(/\s+/g, ' ');
  const badge = await row(a.page, S.C_NOTES).getByTestId('note-private').count();
  await row(a.page, S.C_NOTES).scrollIntoViewIfNeeded(); await shot(a.page, 'p4-09-admin-sees-private');
  await a.ctx.close();
  check('P4BR-09-PRIVATE', 'other member: no private note in the row or View All (row = notes 5, 4, 3); admin: private note shown with the Private badge',
    !/private note 6/.test(other) && !/private note 6/.test(otherAll) && /note 3/.test(other) && /private note 6/.test(adminRow) && badge >= 1, { otherHasPrivate: /private/.test(otherAll), adminHasPrivate: /private note 6/.test(adminRow), badge });
});
await guarded('P4BR-10-CREATE-EDIT', 'note created from the board and edited on the profile by its author (same unified note)', async () => {
  const h = await session('U_A_HR');
  await board(h.page);
  const r = row(h.page, S.C_NOTES);
  await r.getByRole('button', { name: /Add note/i }).click(); await h.page.waitForTimeout(400);
  await h.page.locator('textarea').last().fill('P4B browser note created');
  await shot(h.page, 'p4-10-add-note');
  await h.page.getByRole('button', { name: /^Add note$/i }).last().click(); await settle(h.page, 1500);
  const created = await one(`SELECT id, "sourceType", "isPrivate" FROM profile_notes WHERE text = 'P4B browser note created' AND "deletedAt" IS NULL`);
  const inRow = (await row(h.page, S.C_NOTES).getByTestId('board-latest-notes').innerText()).includes('P4B browser note created');
  await h.page.goto(`${SPA}/dashboard/candidates/${S.C_NOTES}?tab=notes`); await settle(h.page, 2000);
  const tab = h.page.getByRole('tab', { name: /Notes/i }).first();
  if (await tab.count()) { await tab.click(); await settle(h.page, 1200); }
  const card = h.page.locator('main').locator('div').filter({ hasText: 'P4B browser note created' }).filter({ has: h.page.getByRole('button', { name: /Edit/i }) }).last();
  await card.getByRole('button', { name: /Edit/i }).first().click(); await h.page.waitForTimeout(500);
  const dialog = h.page.getByRole('dialog');
  await dialog.locator('textarea').first().fill('P4B browser note edited');
  await dialog.getByRole('button', { name: /Save|Update/i }).last().click(); await settle(h.page, 1500);
  const edited = await one(`SELECT text, "updatedById" FROM profile_notes WHERE id = $1`, [created?.id]);
  await shot(h.page, 'p4-10-profile-edited');
  await h.ctx.close();
  check('P4BR-10-CREATE-EDIT', 'created as a WORKFLOW_STAGE note (row shows it); edited on the profile; one row, new text', !!created && created.sourceType === 'WORKFLOW_STAGE' && inRow && edited?.text === 'P4B browser note edited',
    { created: !!created, inRow, edited: edited?.text });
});

// ════ 12–15, 11 Lifecycle (BD-33, REV-054) ═════════════════════════════════
await guarded('P4BR-12-LEAD-TO-CANDIDATE', 'applicant → candidate promotion in the browser keeps the note', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/applicants/${S.LEAD}`); await settle(a.page, 2000);
  await a.page.getByRole('button', { name: /Promote to Candidate/i }).first().click(); await a.page.waitForTimeout(500);
  await a.page.getByRole('button', { name: /Confirm Promotion/i }).click(); await settle(a.page, 1500);
  await shot(a.page, 'p4-12-promoted');
  await a.page.getByRole('button', { name: /^Done$/ }).click().catch(() => {});
  await a.page.goto(`${SPA}/dashboard/candidates/${S.LEAD}?tab=notes`); await settle(a.page, 2000);
  const tab = a.page.getByRole('tab', { name: /Notes/i }).first();
  if (await tab.count()) { await tab.click(); await settle(a.page, 1200); }
  const text = await a.page.locator('main').innerText();
  await shot(a.page, 'p4-12-candidate-notes');
  const tier = (await one(`SELECT tier FROM applicants WHERE id = $1`, [S.LEAD])).tier;
  await a.ctx.close();
  check('P4BR-12-LEAD-TO-CANDIDATE', 'tier CANDIDATE; the lead note is listed on the candidate profile', tier === 'CANDIDATE' && text.includes('P4B lead note (must survive promotion)'), { tier });
});
await guarded('P4BR-14-NO-NATIONALITY', 'conversion without nationality is refused with the localized reason; nothing is created', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/applicants/${S.NONAT}`); await settle(a.page, 2000);
  await a.page.getByRole('button', { name: /Convert to Employee/i }).first().click(); await a.page.waitForTimeout(600);
  for (const [sel, v] of [['#cv-addr1', 'Synthetic street 1'], ['#cv-city', 'Testville'], ['#cv-country', 'Slovakia'], ['#cv-post', '81101'], ['#cv-ec', 'Synthetic Contact']]) await a.page.fill(sel, v);
  await a.page.locator('#cv-ep').fill('+421900000001').catch(async () => { await a.page.locator('#cv-ep input').last().fill('900000001'); });
  await a.page.getByRole('button', { name: /Confirm Conversion/i }).click(); await a.page.waitForTimeout(1500);
  const toast = await toastText(a.page);
  await shot(a.page, 'p4-14-nationality-required');
  const ap = await one(`SELECT "convertedToEmployeeId" FROM applicants WHERE id = $1`, [S.NONAT]);
  const emp = await one(`SELECT count(*)::int n FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [S.NONAT]);
  await a.ctx.close();
  check('P4BR-14-NO-NATIONALITY', 'toast names the missing nationality; applicant not converted; no employee row', /nationality/i.test(toast) && !ap.convertedToEmployeeId && emp.n === 0, { toast: toast.slice(0, 160), converted: !!ap.convertedToEmployeeId, employees: emp.n });
});
await guarded('P4BR-13-CONVERT', 'candidate → employee conversion in the browser', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/applicants/${S.CONV}`); await settle(a.page, 2000);
  await a.page.getByRole('button', { name: /Convert to Employee/i }).first().click(); await a.page.waitForTimeout(600);
  for (const [sel, v] of [['#cv-addr1', 'Synthetic street 2'], ['#cv-city', 'Testville'], ['#cv-country', 'Slovakia'], ['#cv-post', '81102'], ['#cv-ec', 'Synthetic Contact']]) await a.page.fill(sel, v);
  await a.page.locator('#cv-ep').fill('+421900000002').catch(async () => { await a.page.locator('#cv-ep input').last().fill('900000002'); });
  await shot(a.page, 'p4-13-convert-dialog');
  await a.page.getByRole('button', { name: /Confirm Conversion/i }).click();
  await a.page.waitForURL(/\/dashboard\/employees\/[0-9a-f-]{36}/, { timeout: 20000 });
  await settle(a.page, 1500);
  S.CONV_EMP = new URL(a.page.url()).pathname.split('/').pop();
  await shot(a.page, 'p4-13-employee-profile');
  await a.ctx.close();
  const ap = await one(`SELECT "convertedToEmployeeId" FROM applicants WHERE id = $1`, [S.CONV]);
  check('P4BR-13-CONVERT', 'redirected to the new employee; applicant linked to it', !!S.CONV_EMP && ap.convertedToEmployeeId === S.CONV_EMP, { linked: ap.convertedToEmployeeId === S.CONV_EMP });
});
await guarded('P4BR-15-NOTES-KEPT', 'converted employee keeps the candidate notes (origin shown) and the attachment; the private note stays private', async () => {
  const h = await session('U_A_HR');
  await h.page.goto(`${SPA}/dashboard/employees/${S.CONV_EMP}?tab=notes`); await settle(h.page, 2000);
  const tab = h.page.getByRole('tab', { name: /Notes/i }).first();
  if (await tab.count()) { await tab.click(); await settle(h.page, 1200); }
  const text = await h.page.locator('main').innerText();
  const origin = await h.page.getByTestId('note-origin-badge').count();
  await shot(h.page, 'p4-15-employee-notes');
  await h.ctx.close();
  const o = await session('U_MULTI');
  await o.page.goto(`${SPA}/dashboard/employees/${S.CONV_EMP}?tab=notes`); await settle(o.page, 2000);
  const tab2 = o.page.getByRole('tab', { name: /Notes/i }).first();
  if (await tab2.count()) { await tab2.click(); await settle(o.page, 1200); }
  const otherText = await o.page.locator('main').innerText();
  await shot(o.page, 'p4-15-other-member-notes');
  await o.ctx.close();
  const rows = await q(`SELECT "ownerType", "originalOwnerType", "originalOwnerId" FROM profile_notes WHERE id = ANY($1)`, [[S.CONV_NOTE, S.CONV_PRIVATE]]);
  check('P4BR-15-NOTES-KEPT', 'author: both notes + attachment name + origin badge; other member: shared note only; DB: EMPLOYEE owner, original CANDIDATE',
    text.includes('P4B candidate note with attachment') && text.includes('P4B private candidate note') && /p4b-note-attachment\.png/.test(text) && origin >= 1
      && otherText.includes('P4B candidate note with attachment') && !otherText.includes('P4B private candidate note')
      && rows.every((r) => r.ownerType === 'EMPLOYEE' && r.originalOwnerType === 'CANDIDATE' && r.originalOwnerId === S.CONV),
    { origin, otherSeesPrivate: otherText.includes('P4B private candidate note'), rows: rows.length });
});
await guarded('P4BR-11-ATTACHMENT-PREVIEW', 'note attachment opens through the authenticated file route (blob, no storage locator)', async () => {
  const h = await session('U_A_HR');
  await h.page.goto(`${SPA}/dashboard/employees/${S.CONV_EMP}?tab=notes`); await settle(h.page, 2000);
  const tab = h.page.getByRole('tab', { name: /Notes/i }).first();
  if (await tab.count()) { await tab.click(); await settle(h.page, 1200); }
  const card = h.page.locator('main').locator('div').filter({ hasText: 'P4B candidate note with attachment' }).last();
  const toggle = card.getByRole('button').filter({ hasText: /attachment|Attachments|📎|\d/ }).first();
  if (await toggle.count()) { await toggle.click().catch(() => {}); await h.page.waitForTimeout(400); }
  const fileReqs = [];
  h.page.on('request', (r) => { if (/\/profile-notes\/attachments\/[^/]+\/file/.test(r.url())) fileReqs.push(r.url()); });
  const popupP = h.ctx.waitForEvent('page', { timeout: 15000 });
  await h.page.getByText('p4b-note-attachment.png').first().click();
  const popup = await popupP;
  await popup.waitForURL(/^blob:/, { timeout: 15000 }).catch(() => {});
  const url = popup.url();
  await popup.waitForTimeout(800);
  await shot(h.page, 'p4-11-attachment-opened');
  await h.ctx.close();
  check('P4BR-11-ATTACHMENT-PREVIEW', 'opened as a blob: URL via /profile-notes/attachments/:id/file', url.startsWith('blob:') && fileReqs.length >= 1, { scheme: url.split(':')[0], fileRequests: fileReqs.length });
});

// ════ 16 Contract + termination document (TW-006) ══════════════════════════
await guarded('P4BR-16-CONTRACT-TERMINATION', 'ended contract shows its original contract document and its termination document together', async () => {
  const a = await session('U_A_SYSADMIN');
  await a.page.goto(`${SPA}/dashboard/employees/${S.TERM_EMP}?tab=contracts`); await settle(a.page, 2000);
  await a.page.locator('main button[title="End contract"]').first().click(); await a.page.waitForTimeout(500);
  const dialog = a.page.getByRole('dialog');
  const dateField = dialog.getByPlaceholder('dd.mm.yyyy').first();
  await dateField.fill('30.11.2026'); await dateField.blur();
  await dialog.getByTestId('contract-end-file').setInputFiles({ name: 'p4-browser-termination.pdf', mimeType: 'application/pdf', buffer: pdfBytes('termination') });
  await dialog.getByTestId('contract-end-doc-type').click(); await a.page.waitForTimeout(300);
  await a.page.locator('[role=option]').filter({ hasText: 'P4 Browser Termination' }).first().click();
  await dialog.getByRole('button', { name: /^End contract$/ }).click(); await settle(a.page, 2000);
  await a.page.reload(); await settle(a.page, 2000);
  const docs = a.page.getByTestId('contract-documents').first();
  const contractLink = await docs.getByTestId('contract-document').locator(`a[href^="/dashboard/documents/${S.CONTRACT_DOC}"]`).count();
  const term = await one(`SELECT "terminationDocumentId", "documentId", "endDate" FROM employment_contracts WHERE id = $1`, [S.CONTRACT]);
  const termLink = await docs.getByTestId('termination-document').locator(`a[href^="/dashboard/documents/${term?.terminationDocumentId}"]`).count();
  await docs.scrollIntoViewIfNeeded(); await shot(a.page, 'p4-16-contract-and-termination');
  await a.ctx.close();
  check('P4BR-16-CONTRACT-TERMINATION', 'both links on the contract; DB: terminationDocumentId set and different from the unchanged documentId',
    contractLink === 1 && termLink === 1 && !!term?.terminationDocumentId && term.documentId === S.CONTRACT_DOC && term.terminationDocumentId !== S.CONTRACT_DOC,
    { contractLink, termLink, linked: !!term?.terminationDocumentId });
});

// ════ 17–18 Attendance (BD-41-B, TW-003) ═══════════════════════════════════
await guarded('P4BR-17-PAYROLL-LOCKS', 'tenant-wide and employee locks: badges per scope; tenant B employee unaffected; locked months read-only', async () => {
  const a = await session('U_A_SYSADMIN');
  const badge = async (emp, month) => {
    await a.page.goto(`${SPA}/dashboard/attendance/${emp}?month=${month}&year=2031`); await settle(a.page, 2000);
    const txt = await a.page.locator('main').innerText();
    return (txt.match(/Locked \((whole organisation|this employee|read-only)\)/) || [])[1] ?? null;
  };
  const tw = await badge(S.ATT_A, 3); await shot(a.page, 'p4-17-tenant-wide-lock');
  const twOther = await badge(S.ATT_A2, 3);
  const emp = await badge(S.ATT_A2, 4); await shot(a.page, 'p4-17-employee-lock');
  const free = await badge(S.ATT_A, 4);
  await a.ctx.close();
  const b = await session('U_B_HR', { company: 'sec-tenant-b' });
  await b.page.goto(`${SPA}/dashboard/attendance/${S.ATT_B}?month=3&year=2031`); await settle(b.page, 2000);
  const bTxt = await b.page.locator('main').innerText();
  await shot(b.page, 'p4-17-tenant-b-unlocked');
  await b.ctx.close();
  const write = await api('POST', '/attendance', { token: (await login('U_A_SYSADMIN')).accessToken, body: { employeeId: S.ATT_A, date: '2031-03-10', status: 'PRESENT' } });
  check('P4BR-17-PAYROLL-LOCKS', 'A/03: whole organisation (both employees); A2/04: this employee; A/04: unlocked; B/03: unlocked; write into A/03 refused (PERIOD_LOCKED, scope TENANT)',
    tw === 'whole organisation' && twOther === 'whole organisation' && emp === 'this employee' && free === null && !/Locked \(/.test(bTxt) && write.status === 400 && write.body?.code === 'ATTENDANCE.PERIOD_LOCKED' && write.body?.params?.scope === 'TENANT',
    { tw, twOther, emp, free, tenantB: /Locked \(/.test(bTxt), write: `${write.status} ${write.body?.code} ${write.body?.params?.scope}` });
});
await guarded('P4BR-18-ATTENDANCE-DOC-NAV', 'attendance supporting document: sheet → document → Back returns to the same employee sheet and month (also after a refresh)', async () => {
  const a = await session('U_A_SYSADMIN');
  const sheet = `/dashboard/attendance/${S.ATT_A}`;
  await a.page.goto(`${SPA}${sheet}?month=5&year=2031`); await settle(a.page, 2200);
  await a.page.locator('main button[aria-label*="attached file"]').first().click(); await a.page.waitForTimeout(500);
  await shot(a.page, 'p4-18-attachment-popover');
  await a.page.locator(`a[href^="/dashboard/documents/${S.ATT_DOC}?from="]`).first().click(); await settle(a.page, 1500);
  const onDoc = new URL(a.page.url()).pathname === `/dashboard/documents/${S.ATT_DOC}`;
  const token = new URL(a.page.url()).searchParams.get('from') ?? '';
  await a.page.reload(); await settle(a.page, 1500);
  await shot(a.page, 'p4-18-document-page');
  await a.page.locator(`main a[href^="${sheet}"]`).first().click(); await settle(a.page, 2000);
  const u = new URL(a.page.url());
  const monthShown = /May|05\/2031|2031-05|Máj|Mai/i.test(await a.page.locator('main').innerText());
  await shot(a.page, 'p4-18-back-on-sheet');
  await a.ctx.close();
  check('P4BR-18-ATTENDANCE-DOC-NAV', 'document opened with an opaque context; Back after refresh lands on the same sheet with month=5 year=2031',
    onDoc && /^[a-f0-9]{24}$/.test(token) && u.pathname === sheet && u.searchParams.get('month') === '5' && u.searchParams.get('year') === '2031' && monthShown,
    { onDoc, landed: u.pathname === sheet ? `${sheet.replace(S.ATT_A, '<id>')}${u.search}` : u.pathname, monthShown });
});

// ════ 19 Arabic / RTL of the new screens ═══════════════════════════════════
await guarded('P4BR-19-RTL', 'Arabic: board rows, badges, notes dialog and requirements list are translated and right-to-left', async () => {
  const a = await session('U_A_HR', { lang: 'ar' });
  await board(a.page);
  const dir = await a.page.evaluate(() => document.documentElement.dir || document.body.dir);
  const head = (await a.page.getByTestId('board-candidate-rows').locator('thead').innerText()).trim();
  await a.page.getByTestId('board-candidate-rows').scrollIntoViewIfNeeded();
  await shot(a.page, 'p4-19-ar-board');
  await row(a.page, S.C_NOTES).getByTestId('notes-view-all-button').click(); await settle(a.page, 1000);
  const dlg = (await a.page.getByTestId('notes-view-all').innerText()).trim();
  await shot(a.page, 'p4-19-ar-view-all');
  await a.page.keyboard.press('Escape');
  const list = await stageRequirements(a.page, S.C_MISS, 'Mira');
  const reqText = (await list.innerText()).trim();
  await shot(a.page, 'p4-19-ar-requirements');
  await a.ctx.close();
  const arabic = (t) => /[؀-ۿ]/.test(t);
  const english = /\b(Candidate|Documents|Latest notes|Actions|Not provided|Missing|View all|Procurement)\b/;
  check('P4BR-19-RTL', 'dir=rtl; table header, View All dialog and requirements list in Arabic with no English UI strings', dir === 'rtl' && arabic(head) && !english.test(head) && arabic(dlg) && arabic(reqText) && !english.test(reqText.replace(/P4 Browser \w+|P4B \w+/g, '')),
    { dir, head: head.slice(0, 80), englishInRequirements: english.test(reqText.replace(/P4 Browser \w+|P4B \w+/g, '')) });
});

await browser.close();
await closeDb();
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.outcome !== 'PASS').length;
console.log(`\n${results.length - failed} / ${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
