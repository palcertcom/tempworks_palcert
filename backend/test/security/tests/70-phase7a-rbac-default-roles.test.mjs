// Phase 7A-RBAC Package E (approved 2026-12-06) — default-role acceptance on
// the GENUINE default-role fixture (Profile B, lib/profiles.mjs): the built-in
// roles hold exactly the fresh-installation defaults of the final catalog and
// nothing else (verified at build and again below). Runs on Profile B only.
//
//   E1  the profile itself: the persisted built-in grant set equals the
//       approved matrix (by name and by hash); explicit-only operations are
//       refused on the defaults; a deliberately introduced explicit grant is
//       a separately identified test that removes it again.
//   E2  business scenarios per built-in role, positive and negative, through
//       the real HTTP API (a hidden UI control is never evidence).
//   E3  platform levels SUPPORT / OPERATOR / SUPER: authorized operations
//       work, an insufficient level, a missing role or a missing permission is
//       refused, private notes stay private, tenant ownership still applies.
//
// Grants this file introduces or removes are restored in `finally`. Synthetic
// data only.
import { after } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, payloadOf, containsId } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { BACKEND_DIR } from '../lib/paths.mjs';
import { employee, applicant, document, codeOf, p2id } from '../lib/phase2.mjs';
import { workflowWith } from '../lib/phase4.mjs';

after(closeDb);

const T = (label) => tokenFor(label);
const SA = () => T('U_A_SYSADMIN');
const HR = () => T('U_A_HR');
const COMP = () => T('U_A_COMPLIANCE');
const FIN = () => T('U_A_FINANCE');
const REC = () => T('U_A_RECRUITER');
const RO = () => T('U_A_READONLY');
const AGM = () => T('U_A_AGENCY');            // Agency Manager, partner agency AG_A2
const SUPPORT = () => T('U_PA_SUPPORT');
const OPERATOR = () => T('U_PA_OPERATOR');
const SUPER = () => T('U_PLATFORM');

const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status === 403;
const hidden = (r) => r.status === 403 || r.status === 404;
const BUILT_IN = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only'];

const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name])).id;
async function grant(role, perm) {
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [await roleId(role), perm]);
}
async function revoke(role, perm) {
  await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2)`, [await roleId(role), perm]);
}
const holds = async (role, perm) => !!(await one(`SELECT 1 AS x FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId(role), perm]));
async function without(role, perm, fn) {
  const had = await holds(role, perm);
  await revoke(role, perm);
  try { return await fn(); } finally { if (had) await grant(role, perm); }
}
/** Deliberately introduce an explicit grant for one block, then remove it. */
async function withExplicit(role, perm, fn) {
  const had = await holds(role, perm);
  need(!had, `${role} already holds ${perm}: the profile is not the default matrix`);
  await grant(role, perm);
  try { return await fn(); } finally { await revoke(role, perm); }
}
async function asRole(label, roleName, fn) {
  const orig = (await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids[label]])).roleId;
  await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], await roleId(roleName)]);
  try { return await fn(); } finally { await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], orig]); }
}
/** Existing per-employee agency visibility (Phase 3.22) for AG_A1 callers: data visibility, not a role grant. */
const shareWithA1 = (label, empId) => q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit", "grantedById")
  VALUES ($1, $2, $3, true, true, $4) ON CONFLICT DO NOTHING`, [p2id(`${label}_EAA`), empId, ids.AG_A1, ids.U_A_HR]);
const emp = async (label, agency = 'AG_A1') => { const id = await employee(label, { tenant: 'A', agency, firstName: 'Defrole', lastName: label.replace(/[^A-Za-z]/g, '').slice(-12) }); return id; };
const cand = async (label, agency = 'AG_A1') => { await applicant(label, { tenant: 'A', agency, tier: 'CANDIDATE', firstName: 'Defrole', lastName: label.replace(/[^A-Za-z]/g, '').slice(-12) }); return p2id(label); };
const REPORT = (name) => ({ name, dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }, { columnName: 'status', displayName: 'Status' }] });
const finance = (token, entityId, date) => api('POST', '/finance', { token, body: { entityType: 'EMPLOYEE', entityId, transactionDate: date, transactionType: 'Visa Fee', companyDisbursedAmount: 12, currency: 'EUR' } });
const lockApi = (token, body) => api('POST', '/attendance/locked-periods', { token, body });
const bulkPreview = (token, employeeIds) => api('POST', '/finance/bulk/preview', { token, body: { employeeIds, transactionType: 'Cash Advance', transactionDate: '2045-01-15', amount: '10.00', currency: 'EUR' } });
const fail = (r) => `HTTP ${r.status}${codeOf(r) ? ` ${codeOf(r)}` : ''}`;

// ── E1 — the profile ────────────────────────────────────────────────────────

secTest('P7AR-E1-PROFILE-B-01', { area: 'rbac', sec: ['E1', 'D-02', 'D-07'], title: 'Profile B: the persisted built-in grants equal the approved fresh-installation matrix, by name and by hash, with no test-only grant' }, async () => {
  const prof = ids.RBAC_PROFILE;
  need(prof?.profile === 'B', `this file runs on the Profile B fixture only (fixture profile: ${prof?.profile ?? 'unknown'})`);
  const catalogText = readFileSync(join(BACKEND_DIR, 'prisma/permissions/permission-catalog.json'), 'utf8');
  const catalog = JSON.parse(catalogText);
  const expected = catalog.roles.flatMap((r) => r.permissions.map((p) => `${r.name}|${p}`)).sort();
  const live = (await q(`SELECT r.name || '|' || p.name AS k FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" WHERE r."deletedAt" IS NULL`))
    .map((x) => x.k).filter((k) => BUILT_IN.includes(k.split('|')[0])).sort();
  const h = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex');
  violation('CATALOG_UNCHANGED', createHash('sha256').update(catalogText).digest('hex') === prof.catalogSha256, 'the catalog changed after the fixture was built');
  violation('NO_MISSING_DEFAULT', expected.every((k) => live.includes(k)), `missing: ${expected.filter((k) => !live.includes(k)).join(', ')}`);
  violation('NO_EXTRA_GRANT', live.every((k) => expected.includes(k)), `extra (undocumented) grants: ${live.filter((k) => !expected.includes(k)).join(', ')}`);
  violation('HASH_EQUALS_APPROVED', h(live) === prof.approvedDefaultsSha256 && h(expected) === prof.approvedDefaultsSha256, `live ${h(live).slice(0, 16)} / approved ${prof.approvedDefaultsSha256.slice(0, 16)}`);
  violation('NO_EXPLICIT_FIXTURE_GRANT', Object.keys(prof.explicitGrants ?? {}).length === 0, JSON.stringify(prof.explicitGrants));
  for (const p of catalog.explicitOnly) violation('EXPLICIT_ONLY_UNHELD', !live.some((k) => k.endsWith(`|${p}`)), `${p} is held by a built-in role on a fresh installation`);
  const counts = Object.fromEntries(BUILT_IN.map((r) => [r, live.filter((k) => k.startsWith(`${r}|`)).length]));
  violation('MATRIX_COUNTS', counts['System Admin'] === 100 && counts['HR Manager'] === 59 && counts['Compliance Officer'] === 24 && counts.Recruiter === 26
    && counts.Finance === 20 && counts['Agency Manager'] === 14 && counts['Agency User'] === 7 && counts['Read Only'] === 13, JSON.stringify(counts));
});

secTest('P7AR-E1-EXPLICIT-ONLY-REFUSED-01', { area: 'rbac', sec: ['E1', 'R-02', 'D-02'], title: 'on the defaults, the explicit-only operations are refused: payroll lock (attendance:lock) for System Admin, HR and Finance; bulk finance (finance:bulk-create) for Finance and System Admin' }, async () => {
  const e = await emp('P7AR_E1_LOCK_E');
  for (const [who, tok] of [['System Admin', SA], ['HR Manager', HR], ['Finance', FIN]]) {
    const t = await lockApi(await tok(), { year: 2045, month: 1 });
    violation('LOCK_REFUSED', refused(t), `${who} tenant lock → ${fail(t)}`);
    const p = await lockApi(await tok(), { year: 2045, month: 1, employeeId: e });
    violation('LOCK_REFUSED', refused(p), `${who} employee lock → ${fail(p)}`);
  }
  violation('NOTHING_LOCKED', (await one(`SELECT count(*)::int n FROM attendance_locked_periods WHERE year = 2045`)).n === 0, 'a period was locked');
  for (const [who, tok] of [['Finance', FIN], ['System Admin', SA]]) {
    const b = await bulkPreview(await tok(), [e]);
    violation('BULK_REFUSED', refused(b), `${who} bulk finance preview → ${fail(b)}`);
  }
});

secTest('P7AR-E1-EXPLICIT-GRANT-01', { area: 'rbac', sec: ['E1', 'R-02', 'D-07'], title: 'a deliberately introduced explicit grant (HR attendance:lock, Finance finance:bulk-create) opens exactly that operation; its revocation closes it again at once' }, async () => {
  const e = await emp('P7AR_E1_GRANT_E');
  await withExplicit('HR Manager', 'attendance:lock', async () => {
    const l = await lockApi(await HR(), { year: 2045, month: 2, employeeId: e, reason: 'p7ar e1 explicit grant' });
    violation('GRANT_OPENS', ok(l), `HR lock with the explicit grant → ${fail(l)}`);
    const row = await one(`SELECT id FROM attendance_locked_periods WHERE year = 2045 AND month = 2 AND "employeeId" = $1`, [e]);
    need(row, 'lock row missing');
    assertOk(await api('DELETE', `/attendance/locked-periods/${row.id}`, { token: await HR() }), 'HR unlocks with the grant');
  });
  const after1 = await lockApi(await HR(), { year: 2045, month: 3, employeeId: e });
  violation('REVOCATION_CLOSES', refused(after1), `HR lock after revocation → ${fail(after1)}`);
  await withExplicit('Finance', 'finance:bulk-create', async () => {
    await shareWithA1('P7AR_E1_GRANT_E', e);
    const p = await bulkPreview(await FIN(), [e]);
    violation('GRANT_OPENS', ok(p), `Finance bulk preview with the explicit grant → ${fail(p)}`);
  });
  const p2 = await bulkPreview(await FIN(), [e]);
  violation('REVOCATION_CLOSES', refused(p2), `Finance bulk preview after revocation → ${fail(p2)}`);
});

// ── E2 — business scenarios per role ───────────────────────────────────────

secTest('P7AR-E2-HR-01', { area: 'rbac', sec: ['E2', 'R-03', 'D-02'], title: 'HR Manager: applicants, workflow templates and assignment, attendance create and correction, reports create and export, compliance, finance READ, fleet per grants; no finance mutation, no platform settings' }, async () => {
  const hr = await HR();
  const ap = await api('POST', '/applicants', { token: hr, body: { firstName: 'Defrole', lastName: 'Hrcreated', email: 'p7ar.e2.hr@rbac.test', phone: '+421 900 000 701' } });
  violation('APPLICANT_CREATE', ok(ap), `create applicant → ${fail(ap)}`);
  const tpl = await api('POST', '/workflows', { token: hr, body: { name: 'P7AR E2 HR template' } });
  violation('TEMPLATE_CREATE', ok(tpl), `create workflow template → ${fail(tpl)}`);
  const wf = await workflowWith('P7AR_E2_HR_WF', 'A', [{ name: 'Screening' }, { name: 'Offer' }]);
  const c = await cand('P7AR_E2_HR_CAND');
  const as = await api('POST', '/workflows/assign', { token: hr, body: { candidateId: c, workflowId: wf.id } });
  violation('ASSIGN', ok(as), `assign candidate → ${fail(as)}`);
  const e = await emp('P7AR_E2_HR_E');
  const ac = await api('POST', '/attendance', { token: hr, body: { employeeId: e, date: '2045-04-02', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  violation('ATTENDANCE_CREATE', ok(ac), `attendance create → ${fail(ac)}`);
  const rec = await one(`SELECT id FROM attendance_records WHERE "employeeId" = $1 AND date = '2045-04-02'`, [e]);
  need(rec, 'attendance record missing');
  const corr = await api('PATCH', `/attendance/${rec.id}`, { token: hr, body: { status: 'ABSENT' } });
  violation('ATTENDANCE_CORRECT', ok(corr) && (await one(`SELECT status FROM attendance_records WHERE id = $1`, [rec.id])).status === 'ABSENT', `attendance correction → ${fail(corr)}`);
  const rep = await api('POST', '/reports', { token: hr, body: REPORT('P7AR E2 HR report') });
  violation('REPORT_CREATE', ok(rep), `report create → ${fail(rep)}`);
  const repId = payloadOf(rep)?.id;
  need(repId, 'report id missing');
  const ex = await api('POST', `/reports/${repId}/export`, { token: hr, body: { format: 'excel' } });
  violation('REPORT_EXPORT', ok(ex), `report export → ${fail(ex)}`);
  for (const p of ['/compliance/dashboard', '/finance?limit=5', '/vehicles?limit=5', '/employees?limit=5', '/documents?limit=5']) {
    const r = await api('GET', p, { token: hr });
    violation('READ', ok(r), `GET ${p} → ${fail(r)}`);
  }
  const fc = await finance(hr, e, '2045-04-03');
  violation('NO_FINANCE_MUTATION', refused(fc), `HR finance create → ${fail(fc)}`);
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM financial_records WHERE "entityId" = $1`, [e])).n === 0, 'a financial record was written');
  const fx = await api('GET', '/vehicles/export/excel', { token: hr });
  violation('NO_FLEET_EXPORT', refused(fx), `HR fleet export (no vehicles:export) → ${fail(fx)}`);
  for (const [m, p, body] of [['PATCH', '/settings', { companyName: 'p7ar' }], ['POST', '/settings/job-types', { name: 'P7AR HR job type' }], ['POST', '/settings/transaction-types', { name: 'P7AR HR tx type' }]]) {
    const r = await api(m, p, { token: hr, body });
    violation('NO_PLATFORM_SETTINGS', refused(r), `HR ${m} ${p} → ${fail(r)}`);
  }
});

secTest('P7AR-E2-RECRUITER-01', { area: 'rbac', sec: ['E2', 'R-07', 'D-02'], title: 'Recruiter: candidates, pipeline assignment and progression, notes, attendance READ; no attendance write, no finance, no fleet' }, async () => {
  const rec = await REC();
  const ap = await api('POST', '/applicants', { token: rec, body: { firstName: 'Defrole', lastName: 'Reccreated', email: 'p7ar.e2.rec@rbac.test', phone: '+421 900 000 702' } });
  violation('APPLICANT_CREATE', ok(ap), `create candidate → ${fail(ap)}`);
  const wf = await workflowWith('P7AR_E2_REC_WF', 'A', [{ name: 'Screening' }, { name: 'Interview' }]);
  const c = await cand('P7AR_E2_REC_CAND');
  const as = await api('POST', '/workflows/assign', { token: rec, body: { candidateId: c, workflowId: wf.id } });
  violation('ASSIGN', ok(as), `assign to pipeline → ${fail(as)}`);
  const asg = await one(`SELECT id FROM candidate_workflow_assignments WHERE "candidateId" = $1 AND "workflowId" = $2`, [c, wf.id]);
  need(asg, 'assignment row missing');
  const adv = await api('POST', `/workflows/assignments/${asg.id}/advance`, { token: rec, body: { stageId: wf.stages[1] } });
  violation('PROGRESS', ok(adv), `advance in the pipeline → ${fail(adv)}`);
  const note = await api('POST', '/profile-notes', { token: rec, body: { ownerType: 'CANDIDATE', ownerId: c, text: 'p7ar e2 recruiter note' } });
  violation('NOTE', ok(note), `candidate note → ${fail(note)}`);
  const e = await emp('P7AR_E2_REC_E');
  await shareWithA1('P7AR_E2_REC_E', e);
  const rd = await api('GET', `/attendance/employees/${e}?year=2045&month=5`, { token: rec });
  violation('ATTENDANCE_READ', ok(rd), `attendance read → ${fail(rd)}`);
  const w = await api('POST', '/attendance', { token: rec, body: { employeeId: e, date: '2045-05-02', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  violation('NO_ATTENDANCE_WRITE', refused(w), `attendance create → ${fail(w)}`);
  for (const p of ['/finance?limit=5', '/vehicles?limit=5', '/finance/constants']) {
    const r = await api('GET', p, { token: rec });
    violation('NO_FINANCE_FLEET', refused(r), `GET ${p} → ${fail(r)}`);
  }
  const fc = await finance(rec, e, '2045-05-03');
  violation('NO_FINANCE_MUTATION', refused(fc), `finance create → ${fail(fc)}`);
});

secTest('P7AR-E2-COMPLIANCE-01', { area: 'rbac', sec: ['E2', 'R-08', 'D-02'], title: 'Compliance Officer: documents and verification, compliance operations, work permits and visas, agency reads; no finance' }, async () => {
  const co = await COMP();
  const e = await emp('P7AR_E2_CO_E');
  const d = await document('P7AR_E2_CO_DOC', { tenant: 'A', ownerId: e, typeId: ids.DOCTYPE_PASSPORT });
  const v = await api('POST', `/documents/${d}/verify`, { token: co, body: { action: 'VERIFY' } });
  violation('VERIFY', ok(v), `document verification → ${fail(v)}`);
  for (const p of ['/documents?limit=5', '/compliance/dashboard', '/compliance/alerts', '/agencies', '/workflow/work-permits', '/workflow/visas']) {
    const r = await api('GET', p, { token: co });
    violation('READ', ok(r), `GET ${p} → ${fail(r)}`);
  }
  const wp = await api('POST', '/workflow/work-permits', { token: co, body: { employeeId: e, permitType: 'Synthetic permit', applicationDate: '2045-01-10', expiryDate: '2046-01-09' } });
  violation('WORK_PERMIT', ok(wp), `work permit case → ${fail(wp)}`);
  const vi = await api('POST', '/workflow/visas', { token: co, body: { entityType: 'EMPLOYEE', entityId: e, visaType: 'Synthetic visa', applicationDate: '2045-01-10', expiryDate: '2046-01-09' } });
  violation('VISA', ok(vi), `visa case → ${fail(vi)}`);
  for (const p of ['/finance?limit=5', '/finance/constants']) {
    const r = await api('GET', p, { token: co });
    violation('NO_FINANCE', refused(r), `GET ${p} → ${fail(r)}`);
  }
  const fc = await finance(co, e, '2045-06-03');
  violation('NO_FINANCE_MUTATION', refused(fc), `finance create → ${fail(fc)}`);
  const tpl = await api('POST', '/workflows', { token: co, body: { name: 'P7AR E2 CO template' } });
  violation('NO_TEMPLATE_ADMIN', refused(tpl), `workflow template create → ${fail(tpl)}`);
});

secTest('P7AR-E2-FINANCE-01', { area: 'rbac', sec: ['E2', 'R-09', 'R-02', 'D-02'], title: 'Finance: finance operations and finance reports; no documents, no fleet, no bulk finance without finance:bulk-create, no payroll lock without attendance:lock' }, async () => {
  const fin = await FIN();
  const e = await emp('P7AR_E2_FIN_E');
  await shareWithA1('P7AR_E2_FIN_E', e);
  const c = await finance(fin, e, '2045-07-03');
  violation('FINANCE_CREATE', ok(c), `finance create → ${fail(c)}`);
  for (const p of ['/finance?limit=5', '/finance/constants', '/finance/export']) {
    const r = await api('GET', p, { token: fin });
    violation('FINANCE_READ', ok(r), `GET ${p} → ${fail(r)}`);
  }
  const rep = await api('POST', '/reports', { token: fin, body: { name: 'P7AR E2 Finance report', dataSource: 'finance', columns: [{ columnName: 'entityType', displayName: 'Entity type' }] } });
  violation('REPORT_CREATE', ok(rep), `finance report create → ${fail(rep)}`);
  const docRep = await api('POST', '/reports', { token: fin, body: { name: 'P7AR E2 Finance doc report', dataSource: 'employees_documents', columns: [{ columnName: 'docName', displayName: 'Document' }] } });
  violation('NO_DOCUMENT_REPORT', refused(docRep), `finance report over employee documents → ${fail(docRep)}`);
  for (const p of ['/documents?limit=5', '/documents/kpis', '/vehicles?limit=5', '/compliance/alerts']) {
    const r = await api('GET', p, { token: fin });
    violation('NO_DOCUMENTS_FLEET', refused(r), `GET ${p} → ${fail(r)}`);
  }
  const b = await bulkPreview(fin, [e]);
  violation('NO_BULK', refused(b), `bulk finance without finance:bulk-create → ${fail(b)}`);
  const l = await lockApi(fin, { year: 2045, month: 7 });
  violation('NO_LOCK', refused(l), `payroll lock without attendance:lock → ${fail(l)}`);
});

secTest('P7AR-E2-AGENCY-01', { area: 'rbac', sec: ['E2', 'R-10', 'D-02'], title: 'Agency Manager / Agency User: own-agency candidates and the deletion request; no direct deletion, no decision, no internal finance, workflow or documents' }, async () => {
  const own = await cand('P7AR_E2_AG_OWN', 'AG_A2');
  const other = await cand('P7AR_E2_AG_OTHER', 'AG_A1');
  const list = await api('GET', '/applicants?limit=500', { token: await AGM() });
  violation('OWN_AGENCY_LIST', ok(list) && containsId(listOf(list), own) && !containsId(listOf(list), other), `agency list → ${fail(list)}`);
  const ap = await api('POST', '/applicants', { token: await AGM(), body: { firstName: 'Defrole', lastName: 'Agcreated', email: 'p7ar.e2.ag@rbac.test', phone: '+421 900 000 703' } });
  violation('APPLICANT_CREATE', ok(ap), `agency create candidate → ${fail(ap)}`);
  const req = await api('POST', `/applicants/${own}/delete-request`, { token: await AGM(), body: { reason: 'duplicate (synthetic)' } });
  violation('DELETE_REQUEST', ok(req), `deletion request → ${fail(req)}`);
  const del = await api('DELETE', `/applicants/${own}`, { token: await AGM() });
  violation('NO_DIRECT_DELETE', refused(del) && (await one(`SELECT "deletedAt" FROM applicants WHERE id = $1`, [own])).deletedAt === null, `direct delete → ${fail(del)}`);
  const pend = await one(`SELECT id FROM candidate_delete_requests WHERE "candidateId" = $1 AND status = 'PENDING'`, [own]);
  need(pend, 'pending request missing');
  const dec = await api('PATCH', `/applicants/delete-requests/${pend.id}`, { token: await AGM(), body: { status: 'APPROVED' } });
  violation('NO_DECISION', refused(dec), `agency decides its own request → ${fail(dec)}`);
  for (const p of ['/finance?limit=5', '/workflows', '/documents?limit=5', '/workflow/work-permits']) {
    const r = await api('GET', p, { token: await AGM() });
    violation('NO_INTERNAL', refused(r), `GET ${p} → ${fail(r)}`);
  }
  const foreignReq = await api('POST', `/applicants/${other}/delete-request`, { token: await AGM(), body: { reason: 'not ours (synthetic)' } });
  violation('NO_FOREIGN_REQUEST', hidden(foreignReq), `request on another agency's candidate → ${fail(foreignReq)}`);
  await asRole('U_A_AGENCY_RO', 'Agency User', async () => {
    const own2 = await cand('P7AR_E2_AU_OWN', 'AG_A2');
    const t = await T('U_A_AGENCY_RO');
    const r = await api('POST', `/applicants/${own2}/delete-request`, { token: t, body: { reason: 'duplicate (synthetic)' } });
    violation('AGENCY_USER_REQUEST', ok(r), `Agency User deletion request → ${fail(r)}`);
    const d2 = await api('DELETE', `/applicants/${own2}`, { token: t });
    violation('AGENCY_USER_NO_DELETE', refused(d2), `Agency User direct delete → ${fail(d2)}`);
  });
});

secTest('P7AR-E2-READ-ONLY-01', { area: 'rbac', sec: ['E2', 'R-11', 'S-1'], title: 'Read Only: approved business reads and own-account self-service; no mutation; no finance, logs, users, roles or sensitive settings' }, async () => {
  const ro = await RO();
  for (const p of ['/employees?limit=5', '/applicants?limit=5', '/documents?limit=5', '/workflows', '/compliance/dashboard', '/reports', '/agencies', '/workflow/work-permits']) {
    const r = await api('GET', p, { token: ro });
    violation('BUSINESS_READ', ok(r), `GET ${p} → ${fail(r)}`);
  }
  const me = await api('GET', '/users/me', { token: ro });
  violation('OWN_ACCOUNT', ok(me) && payloadOf(me)?.id === ids.U_A_READONLY, `GET /users/me → ${fail(me)}`);
  const pref = await api('PATCH', '/users/preferences', { token: ro, body: { language: 'ar' } });
  violation('OWN_PREFERENCES', ok(pref), `PATCH /users/preferences → ${fail(pref)}`);
  await api('PATCH', '/users/preferences', { token: ro, body: { language: 'en' } });
  for (const p of ['/finance?limit=5', '/logs', '/users', '/roles', '/recycle-bin', '/company-profiles']) {
    const r = await api('GET', p, { token: ro });
    violation('NO_SENSITIVE_READ', refused(r), `GET ${p} → ${fail(r)}`);
  }
  const e = await emp('P7AR_E2_RO_E');
  for (const [m, p, body] of [['POST', '/applicants', { firstName: 'Ro', lastName: 'Nope' }], ['PATCH', `/employees/${e}`, { notes: 'p7ar ro' }], ['POST', '/workflows', { name: 'P7AR RO template' }], ['POST', '/reports', REPORT('P7AR RO report')], ['PATCH', '/settings', { companyName: 'p7ar' }]]) {
    const r = await api(m, p, { token: ro, body });
    violation('NO_MUTATION', refused(r), `${m} ${p} → ${fail(r)}`);
  }
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM workflows WHERE name = 'P7AR RO template'`)).n === 0, 'Read Only created a workflow');
});

secTest('P7AR-E2-SYSTEM-ADMIN-01', { area: 'rbac', sec: ['E2', 'D-01', 'REV-081', 'D-07'], title: 'System Admin: tenant administration works; no implicit platform authority; explicit-only permissions enforced; a revocation is effective at once' }, async () => {
  const sa = await SA();
  for (const p of ['/users', '/roles', `/tenants/${ids.T_A}/memberships`, '/logs', '/recycle-bin', '/company-profiles']) {
    const r = await api('GET', p, { token: sa });
    violation('TENANT_ADMIN', ok(r), `GET ${p} → ${fail(r)}`);
  }
  for (const [m, p, body] of [['PATCH', '/settings', { companyName: 'p7ar' }], ['POST', '/roles', { name: 'P7AR SA role' }], ['DELETE', '/logs', undefined], ['POST', '/settings/job-types', { name: 'P7AR SA job type' }]]) {
    const r = await api(m, p, { token: sa, body });
    violation('NO_IMPLICIT_PLATFORM', refused(r) && codeOf(r) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `${m} ${p} → ${fail(r)}`);
  }
  violation('NO_ROLE_CREATED', (await one(`SELECT count(*)::int n FROM roles WHERE name = 'P7AR SA role'`)).n === 0, 'a global role was created');
  const l = await lockApi(sa, { year: 2045, month: 8 });
  violation('EXPLICIT_ONLY_ENFORCED', refused(l), `payroll lock without attendance:lock → ${fail(l)}`);
  const before = await api('GET', '/employees?limit=5', { token: sa });
  need(ok(before), `GET /employees before revocation → ${fail(before)}`);
  await without('System Admin', 'employees:read', async () => {
    const r = await api('GET', '/employees?limit=5', { token: sa });
    violation('REVOCATION_EFFECTIVE', refused(r), `GET /employees after revoking employees:read → ${fail(r)}`);
  });
  const again = await api('GET', '/employees?limit=5', { token: sa });
  violation('RESTORED', ok(again), `GET /employees after restoring the grant → ${fail(again)}`);
});

// ── E3 — platform levels ────────────────────────────────────────────────────

secTest('P7AR-E3-PLATFORM-LEVELS-01', { area: 'rbac', sec: ['E3', 'REV-081', 'REV-039'], title: 'SUPPORT reads across tenants but changes nothing; OPERATOR performs operator actions but not SUPER ones; SUPER performs SUPER actions' }, async () => {
  const sr = await api('GET', `/documents?limit=500&tenantId=${ids.T_B}`, { token: await SUPPORT() });
  violation('SUPPORT_READ', ok(sr), `SUPPORT cross-tenant read → ${fail(sr)}`);
  const sw = await api('POST', '/settings/job-types', { token: await SUPPORT(), body: { name: 'P7AR SUPPORT job type' } });
  violation('SUPPORT_NO_WRITE', refused(sw) && codeOf(sw) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `SUPPORT operator action → ${fail(sw)}`);
  const ow = await api('POST', '/settings/job-types', { token: await OPERATOR(), body: { name: 'P7AR OPERATOR job type' } });
  violation('OPERATOR_ACTION', ok(ow), `OPERATOR job type → ${fail(ow)}`);
  const os = await api('GET', '/backup/schedule', { token: await OPERATOR() });
  violation('OPERATOR_NOT_SUPER', refused(os) && codeOf(os) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `OPERATOR SUPER action → ${fail(os)}`);
  const ss = await api('GET', '/backup/schedule', { token: await SUPER() });
  violation('SUPER_ACTION', ok(ss), `SUPER backup schedule → ${fail(ss)}`);
});

secTest('P7AR-E3-PLATFORM-NEEDS-ROLE-AND-PERMISSION-01', { area: 'rbac', sec: ['E3', 'REV-081', 'B6'], title: 'a platform level is necessary, never sufficient: OPERATOR without the declared permission, or without a listed role, is refused' }, async () => {
  await without('System Admin', 'settings:create', async () => {
    const r = await api('POST', '/settings/job-types', { token: await OPERATOR(), body: { name: 'P7AR OPERATOR noperm' } });
    violation('PERMISSION_REQUIRED', refused(r), `OPERATOR without settings:create → ${fail(r)}`);
  });
  await asRole('U_PA_OPERATOR', 'Read Only', async () => {
    const r = await api('POST', '/settings/job-types', { token: await OPERATOR(), body: { name: 'P7AR OPERATOR norole' } });
    violation('ROLE_REQUIRED', refused(r), `OPERATOR with an unlisted role → ${fail(r)}`);
  });
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM job_types WHERE name IN ('P7AR OPERATOR noperm', 'P7AR OPERATOR norole')`)).n === 0, 'a job type was created');
});

secTest('P7AR-E3-PLATFORM-CONFIDENTIAL-01', { area: 'rbac', sec: ['E3', 'REV-040', 'BD-30'], title: 'platform administrators do not read another user\'s private profile notes; below the level that covers a method, tenant ownership applies (SUPPORT edits nothing, OPERATOR deletes nothing in another tenant)' }, async () => {
  const c = await cand('P7AR_E3_NOTE_CAND');
  assertOk(await api('POST', '/profile-notes', { token: await HR(), body: { ownerType: 'CANDIDATE', ownerId: c, text: 'p7ar e3 private note', isPrivate: true } }), 'HR private note');
  // BD-32: a private note is readable by its author and by a System Admin
  // IN THE OWNING TENANT — never by platform authority. The platform
  // principals below hold no System Admin membership in tenant A (SUPER is
  // homed elsewhere; the OPERATOR / SUPPORT principals have no tenant), so a
  // platform level alone must not reveal the note, with or without naming
  // the tenant.
  for (const [who, tok] of [['SUPER', SUPER], ['OPERATOR (no tenant)', () => T('U_PA_NOTENANT')], ['SUPPORT (no tenant)', () => T('U_PA_SUPPORT_NT')]]) {
    for (const qs of ['', `&tenantId=${ids.T_A}`]) {
      const r = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${c}${qs}`, { token: await tok() });
      violation('PRIVATE_NOTE_HIDDEN', !JSON.stringify(r.body ?? '').includes('p7ar e3 private note'), `${who} reads the private note (HTTP ${r.status}${qs ? ', tenant named' : ''})`);
    }
  }
  // Controls: the tenant-A company administrator reads it (BD-32 tenant
  // administrator), a tenant-A Recruiter does not.
  const adminRead = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${c}`, { token: await SA() });
  need(ok(adminRead), `tenant-A System Admin note list → ${fail(adminRead)}`);
  violation('TENANT_ADMIN_READS', JSON.stringify(adminRead.body ?? '').includes('p7ar e3 private note'), 'the owning tenant\'s System Admin does not see the private note');
  const recRead = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${c}`, { token: await REC() });
  violation('PRIVATE_NOTE_HIDDEN', !JSON.stringify(recRead.body ?? '').includes('p7ar e3 private note'), `a tenant-A Recruiter reads the private note (HTTP ${recRead.status})`);
  // Tenant ownership below the covering level (REV-039: GET needs SUPPORT,
  // other mutations OPERATOR, DELETE SUPER): SUPPORT cannot change a tenant-B
  // record, OPERATOR cannot delete one; the records stay untouched.
  const before = await one(`SELECT notes FROM employees WHERE id = $1`, [ids.E_B3]);
  const w = await api('PATCH', `/employees/${ids.E_B3}`, { token: await SUPPORT(), body: { notes: 'p7ar e3 cross-tenant' } });
  violation('TENANT_OWNERSHIP', hidden(w) && (await one(`SELECT notes FROM employees WHERE id = $1`, [ids.E_B3])).notes === before.notes, `SUPPORT (session tenant A) edits a tenant-B employee → ${fail(w)}`);
  await applicant('P7AR_E3_B_CAND', { tenant: 'B', agency: 'AG_B1', tier: 'CANDIDATE', firstName: 'Defrole', lastName: 'Foreigncand' });
  const bCand = p2id('P7AR_E3_B_CAND');
  const d = await api('DELETE', `/applicants/${bCand}`, { token: await OPERATOR() });
  violation('TENANT_OWNERSHIP', hidden(d) && (await one(`SELECT "deletedAt" FROM applicants WHERE id = $1`, [bCand])).deletedAt === null, `OPERATOR (session tenant A) deletes a tenant-B candidate → ${fail(d)}`);
});
