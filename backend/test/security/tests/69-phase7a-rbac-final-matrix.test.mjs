// Phase 7A-RBAC Package D (approved 2026-12-06) — the final authorization
// matrix (D-02) and the R-01..R-11 decisions, at the HTTP level, on the
// Profile A fixture (catalog defaults = the final matrix, plus the explicit
// attendance:lock grants of seed-security).
//
//   R-01  agency creation: System Admin + agencies:create; HR is refused.
//   R-04  company profiles: read by System Admin / HR / Compliance / Finance
//         (company-profiles:read); create / update / delete by the company
//         System Admin only; Recruiter and Read Only refused.
//   R-05  recycle-bin restore: System Admin + recycle-bin:restore + the
//         original record's permission; global catalogs need platform
//         authority; HR / Compliance refused.
//   R-07  Recruiter attendance is read-only, attachments included.
//   R-08  Compliance creates work-permit / visa cases, never workflow
//         templates (D2: no template administration, no approval bypass).
//   R-09  Finance has no blanket document access (list, detail, bulk ZIP,
//         compliance dashboard, profiles).
//   R-10  applicants:request-delete — own agency only, never deletion or
//         decision; review stays System Admin / HR with applicants:delete;
//         no self-review; one decision under concurrency; revocation applies
//         in the transaction.
//   R-11  Read Only: business modules only — users, logs, roles, finance
//         refused.
//   Class 4: bulk download is documents:read; report export is reports:export.
//
// Every grant this file removes is restored in `finally`. Synthetic data only.
import { after } from 'node:test';
import { secTest, assertOk, assertDenied, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf, listOf, multipart } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { employee, applicant, codeOf, p2id } from '../lib/phase2.mjs';
import { docType, workflowWith } from '../lib/phase4.mjs';

after(closeDb);

const T = (label) => tokenFor(label);
const SA = () => T('U_A_SYSADMIN');
const HR = () => T('U_A_HR');
const COMP = () => T('U_A_COMPLIANCE');
const FIN = () => T('U_A_FINANCE');
const REC = () => T('U_A_RECRUITER');
const RO = () => T('U_A_READONLY');
const AGM = () => T('U_A_AGENCY');            // Agency Manager, partner agency AG_A2 (tenant A)

const ok = (r) => r.status >= 200 && r.status < 300;
const refused = (r) => r.status === 403;

const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name])).id;
async function grant(role, perm) {
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [await roleId(role), perm]);
}
async function revoke(role, perm) {
  await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2)`, [await roleId(role), perm]);
}
const holds = async (role, perm) => !!(await one(`SELECT 1 AS x FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId(role), perm]));
/** Run fn without role|perm, then put the grant back exactly as it was. */
async function without(role, perm, fn) {
  const had = await holds(role, perm);
  await revoke(role, perm);
  try { return await fn(); } finally { if (had) await grant(role, perm); }
}
/** Run fn with the user temporarily holding another role (role resolved per request). */
async function asRole(label, roleName, fn) {
  const orig = (await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids[label]])).roleId;
  await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], await roleId(roleName)]);
  try { return await fn(); } finally { await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], orig]); }
}

const candidate = (label, agency, tenant = 'A', extra = {}) =>
  applicant(`P7AR_D_${label}`, { tenant, agency, tier: 'CANDIDATE', firstName: 'Delreq', lastName: `Matrix${label}`, ...extra }).then(() => p2id(`P7AR_D_${label}`));
const requestsOf = (candidateId) => q(`SELECT id, status, "requestedById", "reviewedById" FROM candidate_delete_requests WHERE "candidateId" = $1 ORDER BY "createdAt"`, [candidateId]);
const applicantRow = (id) => one(`SELECT id, "deletedAt" FROM applicants WHERE id = $1`, [id]);
const submit = (token, id, reason = 'duplicate candidate (synthetic)') => api('POST', `/applicants/${id}/delete-request`, { token, body: { reason } });
const review = (token, requestId, status, reviewNotes) => api('PATCH', `/applicants/delete-requests/${requestId}`, { token, body: { status, ...(reviewNotes ? { reviewNotes } : {}) } });
async function pendingRequest(candidateId, requestedByLabel) {
  const id = p2id(`P7AR_D_REQ_${candidateId.slice(-8)}_${requestedByLabel}`);
  await q(`INSERT INTO candidate_delete_requests (id, "candidateId", "requestedById", reason, status, "createdAt", "updatedAt")
           VALUES ($1, $2, $3, 'synthetic', 'PENDING', now(), now()) ON CONFLICT (id) DO NOTHING`, [id, candidateId, ids[requestedByLabel]]);
  return id;
}

// ── R-10 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R10-SUBMIT-01', { area: 'applicants', sec: ['R-10', 'D-02'], title: 'an Agency Manager submits a deletion request for its own agency\'s candidate; the candidate stays live; a second pending request is refused; submitting never deletes or decides' }, async () => {
  const id = await candidate('OWN', 'AG_A2');
  const r = await submit(await AGM(), id);
  violation('SUBMIT_OWN_AGENCY', ok(r), `Agency Manager submit → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  const rows = await requestsOf(id);
  violation('ONE_PENDING_REQUEST', rows.length === 1 && rows[0].status === 'PENDING' && rows[0].requestedById === ids.U_A_AGENCY, `requests: ${JSON.stringify(rows)}`);
  violation('NOT_DELETED', (await applicantRow(id)).deletedAt === null, 'the candidate was deleted by the request');
  const audit = await one(`SELECT 1 AS x FROM audit_logs WHERE action = 'DELETE_REQUEST_SUBMITTED' AND "entityId" = $1`, [id]);
  violation('AUDITED', !!audit, 'no DELETE_REQUEST_SUBMITTED audit row');
  const again = await submit(await AGM(), id);
  violation('NO_DUPLICATE', again.status === 400 && codeOf(again) === 'APPLICANT.DELETE_REQUEST_PENDING' && (await requestsOf(id)).length === 1, `second submit → HTTP ${again.status} ${codeOf(again) ?? ''}`);
  // The request permission implies neither deletion nor a decision.
  const del = await api('DELETE', `/applicants/${id}`, { token: await AGM() });
  violation('NO_DELETE_IMPLIED', refused(del) && (await applicantRow(id)).deletedAt === null, `Agency Manager DELETE /applicants/:id → HTTP ${del.status}`);
  const dec = await review(await AGM(), rows[0].id, 'APPROVED');
  violation('NO_DECISION_IMPLIED', refused(dec) && (await requestsOf(id))[0].status === 'PENDING', `Agency Manager decides → HTTP ${dec.status}`);
});

secTest('P7AR-R10-AGENCY-USER-01', { area: 'applicants', sec: ['R-10'], title: 'an Agency User submits for its own agency\'s candidate with applicants:request-delete and without applicants:delete' }, async () => {
  need(!(await holds('Agency User', 'applicants:delete')), 'Agency User should not hold applicants:delete');
  need(await holds('Agency User', 'applicants:request-delete'), 'Agency User should hold applicants:request-delete');
  const id = await candidate('AU', 'AG_A2');
  const r = await asRole('U_A_AGENCY_RO', 'Agency User', async () => submit(await T('U_A_AGENCY_RO'), id));
  violation('SUBMIT_OWN_AGENCY', ok(r) && (await requestsOf(id)).length === 1, `Agency User submit → HTTP ${r.status} ${codeOf(r) ?? ''}`);
});

secTest('P7AR-R10-FOREIGN-01', { area: 'applicants', sec: ['R-10', 'SEC-30'], title: 'a deletion request for another agency\'s or another tenant\'s candidate is refused as not found and writes nothing' }, async () => {
  const otherAgency = await candidate('OTHER_AG', 'AG_A1');
  const otherTenant = await candidate('OTHER_T', 'AG_B1', 'B');
  for (const [label, id] of [['other agency', otherAgency], ['other tenant', otherTenant]]) {
    const r = await submit(await AGM(), id);
    violation('OWN_AGENCY_ONLY', r.status === 404 && (await requestsOf(id)).length === 0, `${label}: HTTP ${r.status} ${codeOf(r) ?? ''}`);
  }
});

secTest('P7AR-R10-ROLE-AND-PERMISSION-01', { area: 'applicants', sec: ['R-10', 'BD-07'], title: 'submitting needs an agency role AND applicants:request-delete: HR (with applicants:delete) and an Agency Manager without the permission are refused' }, async () => {
  const id = await candidate('ROLEPERM', 'AG_A2');
  const hr = await submit(await HR(), id);
  violation('AGENCY_ROLE_REQUIRED', refused(hr), `HR submit → HTTP ${hr.status}`);
  const r = await without('Agency Manager', 'applicants:request-delete', async () => submit(await AGM(), id));
  violation('PERMISSION_REQUIRED', refused(r), `Agency Manager without applicants:request-delete → HTTP ${r.status}`);
  violation('NOTHING_WRITTEN', (await requestsOf(id)).length === 0, 'a request was written');
});

secTest('P7AR-R10-REVOCATION-01', { area: 'applicants', sec: ['R-10', 'REV-080'], title: 'a revocation of applicants:request-delete that commits while a submission waits refuses it inside the transaction' }, async () => {
  const id = await candidate('REVOKE', 'AG_A2');
  const tok = await AGM();
  const hold = await holdAdvisoryLock(`tempworks:applicant-delete-request:${id}`);
  let r;
  try {
    const pending = submit(tok, id);
    await new Promise((res) => setTimeout(res, 600));
    await revoke('Agency Manager', 'applicants:request-delete');
    await hold.release();
    r = await pending;
  } finally {
    await hold.release();
    await grant('Agency Manager', 'applicants:request-delete');
  }
  violation('REVALIDATED_IN_TX', r.status === 403 && codeOf(r) === 'AUTH.CAPABILITY_REVOKED' && (await requestsOf(id)).length === 0, `in-flight submit after revocation → HTTP ${r.status} ${codeOf(r) ?? ''}`);
});

secTest('P7AR-R10-REVIEW-01', { area: 'applicants', sec: ['R-10'], title: 'System Admin approves: the candidate is soft-deleted (never physically), the decision is audited, a second decision is refused; a tenant-B administrator cannot decide' }, async () => {
  const id = await candidate('APPROVE', 'AG_A2');
  assertOk(await submit(await AGM(), id), 'submit');
  const [req] = await requestsOf(id);
  const foreign = await review(await T('U_B_SYSADMIN'), req.id, 'APPROVED');
  violation('NO_CROSS_TENANT_DECISION', foreign.status === 404 && (await requestsOf(id))[0].status === 'PENDING', `tenant-B System Admin decides → HTTP ${foreign.status}`);
  const r = await review(await SA(), req.id, 'APPROVED', 'confirmed duplicate');
  assertOk(r, 'approve');
  const row = await applicantRow(id);
  violation('SOFT_DELETED', row && row.deletedAt !== null, 'candidate not soft-deleted, or physically removed');
  const after1 = (await requestsOf(id))[0];
  violation('DECIDED', after1.status === 'APPROVED' && after1.reviewedById === ids.U_A_SYSADMIN, JSON.stringify(after1));
  violation('AUDITED', !!(await one(`SELECT 1 AS x FROM audit_logs WHERE action = 'DELETE_REQUEST_APPROVED' AND "entityId" = $1`, [id])), 'no approval audit row');
  const again = await review(await HR(), req.id, 'REJECTED');
  violation('ONE_DECISION', again.status === 400 && codeOf(again) === 'APPLICANT.DELETE_REQUEST_REVIEWED', `second decision → HTTP ${again.status} ${codeOf(again) ?? ''}`);
});

secTest('P7AR-R10-QUEUE-TENANT-01', { area: 'applicants', sec: ['R-10', 'BD-05'], title: 'the deletion-request review queue holds only the session tenant\'s requests (stamped or agency-derived tenant): another tenant\'s candidate names and requesters are never listed' }, async () => {
  const mine = await candidate('QUEUE_A', 'AG_A2');
  const theirs = await candidate('QUEUE_B', 'AG_B1', 'B');
  const theirsUnstamped = await candidate('QUEUE_B_UNSTAMPED', 'AG_B1', 'B', { tenantId: null });
  const reqMine = await pendingRequest(mine, 'U_A_AGENCY');
  const reqTheirs = await pendingRequest(theirs, 'U_B_SYSADMIN');
  const reqUnstamped = await pendingRequest(theirsUnstamped, 'U_B_SYSADMIN');
  const listed = async (token) => { const r = await api('POST', '/applicants/delete-requests?limit=500', { token }); assertOk(r, 'list'); return listOf(r).map((x) => x.id); };
  for (const [label, tok] of [['tenant-A System Admin', await SA()], ['tenant-A HR Manager', await HR()]]) {
    const a = await listed(tok);
    violation('OWN_TENANT_LISTED', a.includes(reqMine), `${label}: its own tenant's request is missing`);
    violation('NO_FOREIGN_REQUEST', !a.includes(reqTheirs) && !a.includes(reqUnstamped), `${label} lists a tenant-B request: ${JSON.stringify(a.filter((x) => x === reqTheirs || x === reqUnstamped))}`);
  }
  const b = await listed(await T('U_B_SYSADMIN'));
  violation('TENANT_B_SEES_ITS_OWN', b.includes(reqTheirs) && b.includes(reqUnstamped) && !b.includes(reqMine), `tenant-B System Admin list: ${JSON.stringify({ theirs: b.includes(reqTheirs), unstamped: b.includes(reqUnstamped), mine: b.includes(reqMine) })}`);
});

secTest('P7AR-R10-SELF-REVIEW-01',{ area: 'applicants', sec: ['R-10'], title: 'nobody decides a deletion request they submitted' }, async () => {
  const id = await candidate('SELF', 'AG_A1');
  const reqId = await pendingRequest(id, 'U_A_HR');
  const r = await review(await HR(), reqId, 'APPROVED');
  violation('NO_SELF_REVIEW', r.status === 403 && codeOf(r) === 'APPLICANT.DELETE_REQUEST_SELF_REVIEW', `self review → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  violation('UNCHANGED', (await requestsOf(id))[0].status === 'PENDING' && (await applicantRow(id)).deletedAt === null, 'request or candidate changed');
});

secTest('P7AR-R10-CONCURRENT-REVIEW-01', { area: 'applicants', sec: ['R-10', 'REV-080'], title: 'two concurrent decisions on one request: exactly one wins and the stored state is the winner\'s' }, async () => {
  const id = await candidate('RACE', 'AG_A2');
  assertOk(await submit(await AGM(), id), 'submit');
  const [req] = await requestsOf(id);
  const [a, b] = await Promise.all([review(await SA(), req.id, 'APPROVED'), review(await HR(), req.id, 'REJECTED')]);
  const winners = [a, b].filter(ok);
  violation('EXACTLY_ONE_DECISION', winners.length === 1, `approve ${a.status}, reject ${b.status}`);
  const row = (await requestsOf(id))[0];
  const deleted = (await applicantRow(id)).deletedAt !== null;
  if (ok(a)) violation('STATE_MATCHES_WINNER', row.status === 'APPROVED' && deleted, JSON.stringify(row));
  if (ok(b)) violation('STATE_MATCHES_WINNER', row.status === 'REJECTED' && !deleted, JSON.stringify(row));
});

// ── R-04 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R04-COMPANY-PROFILES-01', { area: 'company-profiles', sec: ['R-04', 'D-02'], title: 'company profiles: System Admin manages; HR, Compliance and Finance read; none of them writes; Recruiter and Read Only are refused' }, async () => {
  const c = await api('POST', '/company-profiles', { token: await SA(), body: { name: 'P7AR R04 profile' } });
  assertOk(c, 'System Admin creates');
  const id = payloadOf(c)?.id;
  need(id, 'created profile has no id');
  const row = () => one(`SELECT name, city, "deletedAt" FROM company_export_profiles WHERE id = $1`, [id]);
  for (const [label, tok] of [['HR', HR], ['Compliance', COMP], ['Finance', FIN]]) {
    const list = await api('GET', '/company-profiles', { token: await tok() });
    const det = await api('GET', `/company-profiles/${id}`, { token: await tok() });
    violation('READERS_READ', ok(list) && ok(det), `${label}: list ${list.status}, detail ${det.status}`);
    const before = await row();
    const w = [
      await api('POST', '/company-profiles', { token: await tok(), body: { name: `P7AR R04 by ${label}` } }),
      await api('PATCH', `/company-profiles/${id}`, { token: await tok(), body: { city: `Writecity ${label}` } }),
      await api('DELETE', `/company-profiles/${id}`, { token: await tok() }),
    ];
    violation('MANAGE_IS_SYSTEM_ADMIN', w.every(refused), `${label} writes: ${w.map((x) => x.status).join('/')}`);
    violation('NOTHING_WRITTEN', JSON.stringify(await row()) === JSON.stringify(before), `${label} changed the profile`);
  }
  violation('NOTHING_CREATED', !(await one(`SELECT 1 AS x FROM company_export_profiles WHERE name LIKE 'P7AR R04 by %'`)), 'a non-administrator created a profile');
  for (const [label, tok] of [['Recruiter', REC], ['Read Only', RO]]) {
    const list = await api('GET', '/company-profiles', { token: await tok() });
    violation('NOT_A_READER', refused(list), `${label} list → HTTP ${list.status}`);
  }
  assertOk(await api('PATCH', `/company-profiles/${id}`, { token: await SA(), body: { city: 'Adminville' } }), 'System Admin updates');
  assertOk(await api('DELETE', `/company-profiles/${id}`, { token: await SA() }), 'System Admin deletes');
  // Without the capability the administrator is refused too (BD-07).
  const r = await without('System Admin', 'company-profiles:create', async () => api('POST', '/company-profiles', { token: await SA(), body: { name: 'P7AR R04 no perm' } }));
  violation('PERMISSION_REQUIRED', refused(r), `System Admin without company-profiles:create → HTTP ${r.status}`);
});

// ── R-05 ────────────────────────────────────────────────────────────────────

const restore = (token, type, id) => api('POST', `/recycle-bin/${type}/${id}/restore`, { token, body: { reason: 'p7ar r05 synthetic' } });

secTest('P7AR-R05-RESTORE-ROLES-01', { area: 'recycle-bin', sec: ['R-05', 'D-02'], title: 'restore is the company System Admin\'s: HR and Compliance are refused; System Admin restores' }, async () => {
  const id = await candidate('RB1', 'AG_A1', 'A', { deleted: true });
  for (const [label, tok] of [['HR', HR], ['Compliance', COMP]]) {
    const r = await restore(await tok(), 'APPLICANT', id);
    violation('RESTORE_IS_SYSTEM_ADMIN', refused(r) && (await applicantRow(id)).deletedAt !== null, `${label} restore → HTTP ${r.status}`);
  }
  assertOk(await restore(await SA(), 'APPLICANT', id), 'System Admin restores');
  violation('RESTORED', (await applicantRow(id)).deletedAt === null, 'not restored');
});

secTest('P7AR-R05-RESTORE-PERMISSIONS-01', { area: 'recycle-bin', sec: ['R-05', 'BD-07'], title: 'restore needs recycle-bin:restore AND the original record\'s permission (applicants:delete for a candidate)' }, async () => {
  const id = await candidate('RB2', 'AG_A1', 'A', { deleted: true });
  const r1 = await without('System Admin', 'recycle-bin:restore', async () => restore(await SA(), 'APPLICANT', id));
  violation('RESTORE_PERMISSION', refused(r1), `without recycle-bin:restore → HTTP ${r1.status}`);
  const r2 = await without('System Admin', 'applicants:delete', async () => restore(await SA(), 'APPLICANT', id));
  violation('ORIGINAL_RECORD_PERMISSION', r2.status === 403 && codeOf(r2) === 'RECYCLE_BIN.ORIGINAL_RECORD_FORBIDDEN', `without applicants:delete → HTTP ${r2.status} ${codeOf(r2) ?? ''}`);
  violation('STILL_DELETED', (await applicantRow(id)).deletedAt !== null, 'restored without the capability');
});

secTest('P7AR-R05-GLOBAL-CATALOG-01', { area: 'recycle-bin', sec: ['R-05', 'BD-01'], title: 'a tenant System Admin cannot restore a global catalog entry (document type): platform authority is required' }, async () => {
  const dt = await docType('P7AR_R05_DT', 'P7AR R05 deleted type');
  await q(`UPDATE document_types SET "deletedAt" = now(), "isActive" = false WHERE id = $1`, [dt.id]);
  const r = await restore(await SA(), 'DOCUMENT_TYPE', dt.id);
  violation('PLATFORM_ONLY', r.status === 403 && codeOf(r) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `tenant System Admin restores a document type → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  violation('STILL_DELETED', (await one(`SELECT "deletedAt" FROM document_types WHERE id = $1`, [dt.id])).deletedAt !== null, 'global catalog entry restored');
});

// ── R-07 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R07-RECRUITER-ATTENDANCE-01', { area: 'attendance', sec: ['R-07', 'D-02'], title: 'a Recruiter reads attendance but cannot create, update, delete or attach files to it' }, async () => {
  const empId = await employee('P7AR_R07_E', { tenant: 'A', agency: 'AG_A1', firstName: 'Readonly', lastName: 'Attendee' });
  // The existing per-employee agency visibility rule (Phase 3.22) applies to
  // every caller of a non-system agency, whatever its role: the employee is
  // shared with the Recruiter's agency as fixture employees are (data
  // visibility, not a role permission).
  await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit", "grantedById")
           VALUES ($1, $2, $3, true, false, $4) ON CONFLICT DO NOTHING`, [p2id('P7AR_R07_EAA'), empId, ids.AG_A1, ids.U_A_HR]);
  const read =await api('GET', `/attendance/employees/${empId}?year=2041&month=3`, { token: await REC() });
  violation('READ_KEPT', ok(read), `Recruiter read → HTTP ${read.status}`);
  const c = await api('POST', '/attendance', { token: await REC(), body: { employeeId: empId, date: '2041-03-02', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  violation('NO_CREATE', refused(c), `Recruiter create → HTTP ${c.status}`);
  assertOk(await api('POST', '/attendance', { token: await HR(), body: { employeeId: empId, date: '2041-03-03', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } }), 'HR creates (positive control)');
  const rec = await one(`SELECT id, status FROM attendance_records WHERE "employeeId" = $1 AND date = '2041-03-03'`, [empId]);
  need(rec, 'attendance record missing');
  const u = await api('PATCH', `/attendance/${rec.id}`, { token: await REC(), body: { status: 'ABSENT' } });
  const d = await api('DELETE', `/attendance/${rec.id}`, { token: await REC() });
  violation('NO_UPDATE_DELETE', refused(u) && refused(d), `Recruiter update ${u.status}, delete ${d.status}`);
  // A synthetic proof type without mandatory dates (Passport needs both, by
  // an unrelated rule), so the identical upload is valid input: HR (attendance
  // write) succeeds — the positive control — and the Recruiter is refused.
  const proofType = await docType('P7AR_R07_PROOF', 'P7AR Synthetic attendance proof');
  const upload = (token, name) => {
    const m = multipart({ entityType: 'ATTENDANCE', entityId: rec.id, name, documentTypeId: proofType.id }, { field: 'file', name: 'proof.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4\n% p7ar r07\n%%EOF\n') });
    return api('POST', '/documents/upload', { token, raw: m.raw, headers: m.headers });
  };
  const up = await upload(await REC(), 'P7AR R07 proof by recruiter');
  violation('NO_ATTACHMENT', refused(up) || up.status === 404, `Recruiter attachment upload → HTTP ${up.status} ${codeOf(up) ?? ''}`);
  assertOk(await upload(await HR(), 'P7AR R07 proof by HR'), 'HR attaches the same proof (positive control)');
  const att = await one(`SELECT count(*)::int n FROM documents WHERE "entityType" = 'ATTENDANCE' AND "entityId" = $1 AND name = 'P7AR R07 proof by recruiter'`, [rec.id]);
  violation('NOTHING_WRITTEN', att.n === 0 && (await one(`SELECT status FROM attendance_records WHERE id = $1`, [rec.id])).status === rec.status, 'the attendance record changed');
});

// ── R-08 / D2 ───────────────────────────────────────────────────────────────

secTest('P7AR-R08-COMPLIANCE-CASES-01', { area: 'workflow', sec: ['R-08', 'D-02'], title: 'Compliance creates work-permit and visa cases; it cannot create, copy or delete workflow templates; a Recruiter cannot administer templates either' }, async () => {
  const empId = await employee('P7AR_R08_E', { tenant: 'A', agency: 'AG_A1', firstName: 'Permit', lastName: 'Holder' });
  const wp = await api('POST', '/workflow/work-permits', { token: await COMP(), body: { employeeId: empId, permitType: 'Synthetic permit', applicationDate: '2041-01-10', expiryDate: '2042-01-09' } });
  violation('WORK_PERMIT_CASE', ok(wp), `Compliance work permit → HTTP ${wp.status} ${codeOf(wp) ?? ''}`);
  const vi = await api('POST', '/workflow/visas', { token: await COMP(), body: { entityType: 'EMPLOYEE', entityId: empId, visaType: 'Synthetic visa', applicationDate: '2041-01-10', expiryDate: '2042-01-09' } });
  violation('VISA_CASE', ok(vi), `Compliance visa → HTTP ${vi.status} ${codeOf(vi) ?? ''}`);
  const wf = await workflowWith('P7AR_R08_WF', 'A', [{ name: 'Stage one' }]);
  const snapshot = async () => JSON.stringify(await q(`SELECT * FROM workflows WHERE id = $1 OR name LIKE 'P7AR template by %' ORDER BY id`, [wf.id]));
  const before = await snapshot();
  const count0 = (await one(`SELECT count(*)::int n FROM workflows`)).n;
  for (const [label, tok] of [['Compliance', COMP], ['Recruiter', REC]]) {
    const r = [
      await api('POST', '/workflows', { token: await tok(), body: { name: `P7AR template by ${label}` } }),
      await api('POST', `/workflows/${wf.id}/copy`, { token: await tok() }),
      await api('PATCH', `/workflows/${wf.id}/archive`, { token: await tok() }),
      await api('DELETE', `/workflows/${wf.id}`, { token: await tok() }),
    ];
    violation('NO_TEMPLATE_ADMINISTRATION', r.every(refused), `${label} template actions: ${r.map((x) => x.status).join('/')}`);
  }
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM workflows`)).n === count0 && (await snapshot()) === before, 'a template changed or was created');
});

// ── R-09 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R09-FINANCE-DOCUMENTS-01', { area: 'documents', sec: ['R-09', 'D-02'], title: 'Finance has no blanket document access: list, detail, file, bulk ZIP and the compliance dashboard are refused; the employee profile carries no document of the employee' }, async () => {
  const tok = await FIN();
  const r = {
    list: await api('GET', '/documents?limit=5', { token: tok }),
    detail: await api('GET', `/documents/${ids.D_A1}`, { token: tok }),
    file: await api('GET', `/documents/${ids.D_A1}/file`, { token: tok }),
    zip: await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_A1] } }),
    compliance: await api('GET', '/compliance/dashboard', { token: tok }),
  };
  violation('NO_BLANKET_DOCUMENT_ACCESS', Object.values(r).every((x) => x.status === 403 || x.status === 404), Object.entries(r).map(([k, v]) => `${k} ${v.status}`).join(', '));
  const prof = await api('GET', `/employees/${ids.E_A1}`, { token: tok });
  if (ok(prof)) violation('NO_INDIRECT_DOCUMENTS', !JSON.stringify(prof.body).includes(ids.D_A1), 'the employee profile exposed a document to Finance');
});

secTest('P7AR-R09-REPORT-SOURCES-01', { area: 'reports', sec: ['R-09', 'D-02'], title: 'Finance cannot reach document or compliance data through combined report sources (Employees + Documents, work permits, visas, compliance); finance and employee-only sources stay available; HR keeps the combined sources' }, async () => {
  const mk = (token, dataSource, columnName, name) => api('POST', '/reports', { token, body: { name, dataSource, columns: [{ columnName, displayName: columnName }] } });
  const prev = (token, dataSource, columnName) => api('POST', '/reports/preview', { token, body: { dataSource, columns: [{ columnName, displayName: columnName }] } });
  for (const [src, col] of [['employees_documents', 'docName'], ['employees_documents_type', 'docName'], ['applicants_documents', 'docName'], ['employees_work_permits', 'empId'], ['employees_visas', 'empId'], ['employees_compliance', 'empId']]) {
    const c = await mk(await FIN(), src, col, `P7AR R09 ${src}`);
    violation('NO_DOCUMENT_SOURCE', refused(c) && codeOf(c) === 'REPORT.SOURCE_FORBIDDEN', `Finance builds ${src} → HTTP ${c.status} ${codeOf(c) ?? ''}`);
    const p = await prev(await FIN(), src, col);
    violation('NO_DOCUMENT_PREVIEW', refused(p), `Finance previews ${src} → HTTP ${p.status} ${codeOf(p) ?? ''}`);
  }
  violation('NOTHING_SAVED', (await one(`SELECT count(*)::int n FROM reports WHERE name LIKE 'P7AR R09 %'`)).n === 0, 'a Finance report over document data was saved');
  const sources = await api('GET', '/reports/data-sources', { token: await FIN() });
  const keys = (listOf(sources).length ? listOf(sources) : (payloadOf(sources) ?? [])).map((x) => x.key);
  violation('SOURCES_LISTED', ok(sources) && keys.includes('finance') && keys.includes('employees') && !keys.includes('employees_documents') && !keys.includes('documents'), `Finance data sources: ${keys.join(', ')}`);
  assertOk(await mk(await FIN(), 'finance', 'entityType', 'P7AR R09 finance ok'), 'Finance builds a finance report');
  assertOk(await mk(await HR(), 'employees_documents', 'docName', 'P7AR R09 HR combined'), 'HR builds Employees + Documents');
});

// ── E3 finding: applicant by-id routes follow the session tenant (BD-05) ──

secTest('P7AR-APPLICANT-TENANT-01', { area: 'applicants', sec: ['SEC-07', 'SEC-11'], title: 'every /applicants/:id route hides a record of another tenant from a tenant caller (read, update, status, financial, delete), stamped or by agency; owning tenant and SUPER keep access' }, async () => {
  await applicant('P7AR_APT_B', { tenant: 'B', agency: 'AG_B1', tier: 'CANDIDATE', firstName: 'Tenantgate', lastName: 'Foreignone' });
  await applicant('P7AR_APT_B_UNSTAMPED', { tenant: 'B', agency: 'AG_B1', tier: 'LEAD', firstName: 'Tenantgate', lastName: 'Agencyonly', extra: { tenantId: null } });
  const b = p2id('P7AR_APT_B');
  const bu = p2id('P7AR_APT_B_UNSTAMPED');
  const row = async (id) => one(`SELECT "firstName", status, "deletedAt" FROM applicants WHERE id = $1`, [id]);
  const before = await row(b);
  need(before && before.deletedAt === null, 'tenant-B applicant fixture missing');
  const notFound = (r) => r.status === 404;
  const sa = await SA();
  for (const [method, path, body] of [
    ['GET', `/applicants/${b}`],
    ['GET', `/applicants/${bu}`],
    ['GET', `/applicants/${b}/financial`],
    ['GET', `/applicants/${b}/agency-history`],
    ['PATCH', `/applicants/${b}`, { firstName: 'Crosstenant' }],
    ['PATCH', `/applicants/${b}/status`, { status: 'SCREENING' }],
    ['DELETE', `/applicants/${b}`],
    ['DELETE', `/applicants/${bu}`],
  ]) {
    const r = await api(method, path, { token: sa, ...(body ? { body } : {}) });
    violation('TENANT_OWNERSHIP', notFound(r), `tenant-A System Admin ${method} ${path.replace(b, 'B').replace(bu, 'B-unstamped')} → HTTP ${r.status}`);
  }
  const after_ = await row(b);
  violation('NO_FOREIGN_WRITE', after_.firstName === before.firstName && after_.status === before.status && after_.deletedAt === null, 'the tenant-B applicant changed');
  violation('NO_FOREIGN_WRITE', (await row(bu)).deletedAt === null, 'the unstamped tenant-B applicant was deleted');
  // Controls: the owning tenant and the SUPER platform administrator read it.
  assertOk(await api('GET', `/applicants/${b}`, { token: await T('U_B_SYSADMIN') }), 'tenant-B System Admin reads its own applicant');
  assertOk(await api('GET', `/applicants/${bu}`, { token: await T('U_B_SYSADMIN') }), 'tenant-B System Admin reads its unstamped applicant');
  assertOk(await api('GET', `/applicants/${b}`, { token: await T('U_PLATFORM') }), 'SUPER platform read across tenants');
  assertOk(await api('GET', `/applicants/${ids.AP_A_CAND}`, { token: sa }), 'tenant-A System Admin reads a tenant-A applicant');
});

// ── R-11 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R11-READ-ONLY-01', { area: 'rbac', sec: ['R-11', 'D-02'], title: 'Read Only reads business modules but not users, audit logs, roles or finance' }, async () => {
  const tok = await RO();
  for (const path of ['/employees?limit=1', '/applicants?limit=1']) assertOk(await api('GET', path, { token: tok }), `Read Only ${path}`);
  const r = {
    users: await api('GET', '/users?limit=1', { token: tok }),
    logs: await api('GET', '/logs?limit=1', { token: tok }),
    roles: await api('GET', '/roles', { token: tok }),
    finance: await api('GET', '/finance?limit=1', { token: tok }),
  };
  violation('SENSITIVE_MODULES_EXCLUDED', Object.values(r).every(refused), Object.entries(r).map(([k, v]) => `${k} ${v.status}`).join(', '));
});

// ── R-01 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R01-AGENCY-CREATE-01', { area: 'agencies', sec: ['R-01', 'D-02'], title: 'creating an agency is System Admin + agencies:create; HR is refused' }, async () => {
  const body = (n) => ({ name: `P7AR R01 agency ${n}`, country: 'Testland', contactPerson: 'Synthetic', email: `p7ar.r01.${n}@secfix.test`, phone: '+000 0000 0101' });
  const hr = await api('POST', '/agencies', { token: await HR(), body: body('hr') });
  violation('CREATE_IS_SYSTEM_ADMIN', refused(hr) && !(await one(`SELECT 1 AS x FROM agencies WHERE name = 'P7AR R01 agency hr'`)), `HR create → HTTP ${hr.status}`);
  const sa = await api('POST', '/agencies', { token: await SA(), body: body('sa') });
  violation('SYSTEM_ADMIN_CREATES', ok(sa), `System Admin create → HTTP ${sa.status} ${codeOf(sa) ?? ''}`);
});

// ── Class 4 corrections ─────────────────────────────────────────────────────

secTest('P7AR-C4-BULK-DOWNLOAD-01', { area: 'documents', sec: ['D-02', 'BD-07'], title: 'bulk download is a read: Read Only (documents:read, no documents:create) downloads; without documents:read it is refused' }, async () => {
  need(!(await holds('Read Only', 'documents:create')), 'Read Only should not hold documents:create');
  const z = await api('POST', '/documents/bulk-download', { token: await RO(), body: { ids: [ids.D_A1] } });
  violation('READ_PERMISSION', ok(z), `Read Only bulk download → HTTP ${z.status} ${codeOf(z) ?? ''}`);
  const r = await without('Read Only', 'documents:read', async () => api('POST', '/documents/bulk-download', { token: await RO(), body: { ids: [ids.D_A1] } }));
  violation('READ_REQUIRED', refused(r), `without documents:read → HTTP ${r.status}`);
});

secTest('P7AR-C4-REPORT-EXPORT-01', { area: 'reports', sec: ['D-02', 'BD-07'], title: 'report export is reports:export: HR exports with it and is refused without it even while holding reports:create' }, async () => {
  const c = await api('POST', '/reports', { token: await HR(), body: { name: 'P7AR C4 export', dataSource: 'employees', columns: [{ columnName: 'firstName', displayName: 'First name' }], filters: [] } });
  assertOk(c, 'HR creates a report');
  const id = payloadOf(c)?.id;
  need(id, 'report has no id');
  assertOk(await api('POST', `/reports/${id}/export`, { token: await HR(), body: { format: 'excel' } }), 'HR exports with reports:export');
  need(await holds('HR Manager', 'reports:create'), 'HR should hold reports:create');
  const r = await without('HR Manager', 'reports:export', async () => api('POST', `/reports/${id}/export`, { token: await HR(), body: { format: 'excel' } }));
  violation('EXPORT_PERMISSION', refused(r), `HR without reports:export (with reports:create) → HTTP ${r.status}`);
});

// ── R-06 ────────────────────────────────────────────────────────────────────

secTest('P7AR-R06-FLEET-EXPORT-01', { area: 'vehicles', sec: ['R-06', 'D-02'], title: 'fleet export is the action-specific vehicles:export: Compliance (vehicles:read only) is refused; HR exports only with an explicit grant; Finance has no automatic fleet access' }, async () => {
  const paths = ['/vehicles/export/excel', '/vehicles/maintenance/records/export/excel'];
  need(await holds('Compliance Officer', 'vehicles:read') && !(await holds('Compliance Officer', 'vehicles:export')), 'Compliance should hold vehicles:read and not vehicles:export');
  for (const p of paths) {
    const c = await api('GET', p, { token: await COMP() });
    violation('READ_IS_NOT_EXPORT', refused(c), `Compliance ${p} → HTTP ${c.status}`);
  }
  need(!(await holds('Finance', 'vehicles:read')), 'Finance should hold no fleet permission by default');
  const f = await api('GET', '/vehicles', { token: await FIN() });
  violation('NO_AUTOMATIC_FINANCE_FLEET', refused(f), `Finance GET /vehicles → HTTP ${f.status}`);
  need(!(await holds('HR Manager', 'vehicles:export')), 'HR should not hold vehicles:export by default');
  const before = await api('GET', paths[0], { token: await HR() });
  violation('EXPLICIT_GRANT_REQUIRED', refused(before), `HR without vehicles:export → HTTP ${before.status}`);
  await grant('HR Manager', 'vehicles:export');
  try {
    const r = await api('GET', paths[0], { token: await HR() });
    violation('EXPLICIT_GRANT_OPENS', ok(r), `HR with an explicit vehicles:export → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  } finally { await revoke('HR Manager', 'vehicles:export'); }
});
