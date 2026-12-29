// Phase 5 Package A — REV-060 (conversion tenant integrity), P4-DOB,
// REV-061 / REV-062 (one note attribution policy on every path), REV-063
// (required documents fail closed) and the bulk-conversion capability.
//
// Concurrency is made DETERMINISTIC with database row locks held by the test
// (lib/db.mjs txClient): the request is parked on the lock, the test changes
// the state the request was authorized on, commits, and the request must
// decide on the CURRENT state.
// All data is synthetic (label P5A_*).
import { after } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, txClient } from '../lib/db.mjs';
import { p2id, applicant, document, docTypes, codeOf } from '../lib/phase2.mjs';
import { docType, jobType, jobAd, workflowWith } from '../lib/phase4.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const ADDRESS = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } };
const EMERGENCY = { emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 099' };
const BODY = { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' };

async function candidate(label, extra = {}) {
  return applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Petra', lastName: `Piata${label.slice(-3)}`,
    extra: { nationality: 'Testland', dateOfBirth: new Date('1990-02-03T00:00:00Z'), applicationData: JSON.stringify({ ...ADDRESS, ...EMERGENCY }), ...extra } });
}
const seqRows = () => q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);
const convert = (id, token, extra = {}) => api('POST', `/applicants/${id}/convert`, { token, body: BODY, ...extra });
const employeeOf = (id) => one(`SELECT e.* FROM employees e JOIN applicants a ON a.email = e.email WHERE a.id = $1`, [id]);
const appRow = (id) => one(`SELECT tier, "tenantId", "agencyId", "deletedAt", "convertedToEmployeeId", "updatedAt" FROM applicants WHERE id = $1`, [id]);
async function unchanged(cand, before, seqBefore) {
  violation('NO_EMPLOYEE', !(await employeeOf(cand)), 'an employee was created');
  violation('NO_NUMBER_CONSUMED', JSON.stringify(await seqRows()) === JSON.stringify(seqBefore), 'an employee number was consumed');
  violation('CANDIDATE_UNCHANGED', JSON.stringify(await appRow(cand)) === JSON.stringify(before), 'the candidate changed');
}

// ── REV-060 ─────────────────────────────────────────────────────────────────
secTest('P5-CONVERT-TENANT-CONFLICT-01', { area: 'applicants', sec: ['REV-060'], title: 'a candidate whose stamp and agency name different tenants is refused: at the record check (403) when it already exists, and under the row lock (409 CONVERT_TENANT_CONFLICT) when it arises while the conversion waits; nothing changes' }, async () => {
  const cand = await candidate('P5A_TCONF');
  await q(`UPDATE applicants SET "agencyId" = $2 WHERE id = $1`, [cand, ids.AG_B1]);
  const before = await appRow(cand); const seqBefore = await seqRows();
  // The agency-scoped HR Manager already fails the record check (the agency is not theirs).
  const r1 = await convert(cand, await HR());
  violation('REFUSED_AT_RECORD_CHECK', r1.status === 403 && codeOf(r1) === 'AUTH.ACCESS_DENIED', `HTTP ${r1.status} ${codeOf(r1)}`);
  await unchanged(cand, before, seqBefore);
  // The conflict arises while the conversion waits on the row lock (the agency is
  // moved to tenant B, the stamp still names A): decided on the locked row, 409.
  const cand2 = await candidate('P5A_TCONF_RACE');
  const seq2 = await seqRows();
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand2]);
    pending = convert(cand2, await HR());
    need(await tx.waitForWaiter(), 'the conversion request did not park on the row lock');
    await tx.query(`UPDATE applicants SET "agencyId" = $2 WHERE id = $1`, [cand2, ids.AG_B1]);
    await tx.commit();
  } finally { await tx.rollback(); }
  const r2 = await pending;
  violation('REFUSED_409', r2.status === 409 && codeOf(r2) === 'APPLICANT.CONVERT_TENANT_CONFLICT', `HTTP ${r2.status} ${codeOf(r2)}`);
  violation('NO_EMPLOYEE_2', !(await employeeOf(cand2)), 'an employee was created');
  violation('NO_NUMBER_CONSUMED_2', JSON.stringify(await seqRows()) === JSON.stringify(seq2), 'a number was consumed');
});

secTest('P5-CONVERT-FOREIGN-RECORDS-01', { area: 'applicants', sec: ['REV-060', 'REV-061'], title: 'a foreign-stamped document or a note with conflicting attribution blocks the conversion (409 CONVERT_FOREIGN_RECORDS, counts only); nothing is moved or re-stamped' }, async () => {
  const cand = await candidate('P5A_FOREIGN');
  const doc = await document('P5A_FOREIGN_DOC', { tenant: 'B', ownerId: cand, ownerType: 'APPLICANT', typeId: (await docTypes()).X });
  const before = await appRow(cand); const seqBefore = await seqRows();
  let r = await convert(cand, await HR());
  violation('REFUSED_409', r.status === 409 && codeOf(r) === 'APPLICANT.CONVERT_FOREIGN_RECORDS', `HTTP ${r.status} ${codeOf(r)}`);
  const counts = r.body?.params?.counts ?? r.body?.error?.params?.counts ?? null;
  violation('COUNTS_ONLY', counts && counts.documents === 1 && !JSON.stringify(r.body).includes(doc), `counts ${JSON.stringify(counts)}; foreign id leaked: ${JSON.stringify(r.body).includes(doc)}`);
  violation('DOCUMENT_NOT_MOVED', (await one(`SELECT "entityType", "entityId", "tenantId" FROM documents WHERE id = $1`, [doc])).tenantId === ids.T_B, 'the foreign document was re-stamped or moved');
  await unchanged(cand, before, seqBefore);
  // A note with conflicting attribution (stamped B on an A candidate) blocks it too.
  await q(`UPDATE documents SET "deletedAt" = now() WHERE id = $1`, [doc]);
  const nid = p2id('P5A_FOREIGN_NOTE');
  await q(`INSERT INTO profile_notes (id, "ownerType", "ownerId", text, "createdById", "tenantId", "createdAt", "updatedAt") VALUES ($1, 'CANDIDATE', $2, 'p5 synthetic conflicting note', $3, $4, now(), now())`,
    [nid, cand, ids.U_A_HR, ids.T_B]);
  r = await convert(cand, await HR());
  const c2 = r.body?.params?.counts ?? r.body?.error?.params?.counts ?? null;
  violation('NOTE_CONFLICT_BLOCKS', r.status === 409 && codeOf(r) === 'APPLICANT.CONVERT_FOREIGN_RECORDS' && c2?.profileNotes === 1, `HTTP ${r.status} ${codeOf(r)} ${JSON.stringify(c2)}`);
  violation('NOTE_UNCHANGED', (await one(`SELECT "ownerType", "ownerId", "tenantId" FROM profile_notes WHERE id = $1`, [nid])).ownerId === cand, 'the conflicting note was moved');
  await unchanged(cand, before, seqBefore);
});

secTest('P5-CONVERT-STATE-CHANGED-01', { area: 'applicants', sec: ['REV-060'], title: 'the candidate moved to another tenant while the conversion waited on its row lock: the decision is re-made under the lock (409 CONVERT_STATE_CHANGED); nothing changes' }, async () => {
  const cand = await candidate('P5A_RACE_T');
  const seqBefore = await seqRows();
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand]);
    pending = convert(cand, await HR());
    need(await tx.waitForWaiter(), 'the conversion request did not park on the row lock');
    await tx.query(`UPDATE applicants SET "tenantId" = $2, "agencyId" = $3 WHERE id = $1`, [cand, ids.T_B, ids.AG_B1]);
    await tx.commit();
  } finally { await tx.rollback(); }
  const r = await pending;
  violation('DECIDED_ON_CURRENT_ROW', r.status === 409 && codeOf(r) === 'APPLICANT.CONVERT_STATE_CHANGED', `HTTP ${r.status} ${codeOf(r)}`);
  violation('NO_EMPLOYEE', !(await employeeOf(cand)), 'an employee was created in the old tenant');
  violation('NO_NUMBER_CONSUMED', JSON.stringify(await seqRows()) === JSON.stringify(seqBefore), 'a number was consumed');
});

secTest('P5-CONVERT-TIER-CHANGED-01', { area: 'applicants', sec: ['REV-060'], title: 'the candidate was demoted to a lead while the conversion waited: refused (CONVERT_REQUIRES_CANDIDATE); nothing changes' }, async () => {
  const cand = await candidate('P5A_RACE_TIER');
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand]);
    pending = convert(cand, await HR());
    need(await tx.waitForWaiter(), 'the conversion request did not park on the row lock');
    await tx.query(`UPDATE applicants SET tier = 'LEAD' WHERE id = $1`, [cand]);
    await tx.commit();
  } finally { await tx.rollback(); }
  const r = await pending;
  violation('DECIDED_ON_CURRENT_ROW', r.status === 403 && codeOf(r) === 'APPLICANT.CONVERT_REQUIRES_CANDIDATE', `HTTP ${r.status} ${codeOf(r)}`);
  violation('NO_EMPLOYEE', !(await employeeOf(cand)), 'an employee was created from a lead');
});

secTest('P5-CONVERT-ACTOR-REVOKED-01', { area: 'applicants', sec: ['REV-060'], title: "the actor's membership was suspended while the conversion waited: refused (403 AUTH.TENANT_ACCESS_REVOKED); nothing changes" }, async () => {
  const cand = await candidate('P5A_RACE_ACTOR');
  const token = await tokenFor('U_REVOKE');
  const tm = ids.TM_U_REVOKE_A;
  need(tm, 'fixture membership TM_U_REVOKE_A missing');
  const before = await appRow(cand); const seqBefore = await seqRows();
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand]);
    pending = convert(cand, token);
    need(await tx.waitForWaiter(), 'the conversion request did not park on the row lock');
    await q(`UPDATE tenant_memberships SET status = 'SUSPENDED' WHERE id = $1`, [tm]);
    await tx.commit();
    const r = await pending;
    violation('ACTOR_REVALIDATED', r.status === 403 && ['AUTH.TENANT_ACCESS_REVOKED', 'AUTH.CAPABILITY_REVOKED'].includes(codeOf(r)), `HTTP ${r.status} ${codeOf(r)}`);
  } finally {
    await tx.rollback();
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [tm]);
  }
  await unchanged(cand, before, seqBefore);
});

// ── P4-DOB ──────────────────────────────────────────────────────────────────
secTest('P5-CONVERT-DOB-INVALID-01', { area: 'applicants', sec: ['P4-DOB'], title: 'nationality and date of birth are required and valid at conversion (single path): missing nationality, a future and an implausible date of birth are refused with stable codes before any write' }, async () => {
  const cases = [
    ['P5A_DOB_NONAT', { nationality: null }, 400, 'APPLICANT.CONVERT_MISSING_NATIONALITY'],
    ['P5A_DOB_BLANKNAT', { nationality: '   ' }, 400, 'APPLICANT.CONVERT_MISSING_NATIONALITY'],
    ['P5A_DOB_FUTURE', { dateOfBirth: new Date(Date.now() + 5 * 86400000) }, 400, 'APPLICANT.CONVERT_INVALID_DATE_OF_BIRTH'],
    ['P5A_DOB_ANCIENT', { dateOfBirth: new Date('1850-01-01T00:00:00Z') }, 400, 'APPLICANT.CONVERT_INVALID_DATE_OF_BIRTH'],
  ];
  for (const [label, extra, status, code] of cases) {
    const cand = await candidate(label, extra);
    const before = await appRow(cand); const seqBefore = await seqRows();
    const r = await convert(cand, await HR());
    violation('VALIDATED', r.status === status && codeOf(r) === code, `${label}: HTTP ${r.status} ${codeOf(r)}`);
    await unchanged(cand, before, seqBefore);
  }
});

secTest('P5-CONVERT-DOB-BULK-01', { area: 'applicants', sec: ['P4-DOB'], title: 'bulk conversion applies the same rule per row and reports the stable code and params (localizable); valid rows still convert' }, async () => {
  const bad = await candidate('P5A_BULK_DOB', { dateOfBirth: new Date(Date.now() + 86400000) });
  const good = await candidate('P5A_BULK_OK');
  const r = await api('POST', '/applicants/bulk-action', { token: await HR(), body: { ids: [bad, good], action: 'CONVERT_TO_EMPLOYEE' } });
  assertOk(r, 'bulk conversion');
  const results = payloadOf(r)?.results ?? r.body?.results ?? [];
  const rb = results.find((x) => x.id === bad);
  violation('ROW_CODE', rb && rb.success === false && rb.code === 'APPLICANT.CONVERT_INVALID_DATE_OF_BIRTH' && rb.params?.applicantId === bad, `bad row: ${JSON.stringify(rb ?? null).slice(0, 200)}`);
  violation('NO_EMPLOYEE', !(await employeeOf(bad)), 'an employee was created for the refused row');
  assert.ok(results.find((x) => x.id === good)?.success === true, 'the valid row must convert');
});

secTest('P5-DOB-NOT-AT-APPLICATION-01', { area: 'applicants', sec: ['P4-DOB'], title: 'P4-DOB does not make nationality / date of birth mandatory for a new application (staff create without them succeeds)' }, async () => {
  const r = await api('POST', '/applicants', { token: await HR(), body: { firstName: 'Nova', lastName: 'Bezdatumu', email: 'p5a.nodob@phase5.test', phone: '+421 900 000 123' } });
  violation('CREATE_WITHOUT_DOB', r.status >= 200 && r.status < 300, `HTTP ${r.status} ${codeOf(r)}`);
});

secTest('P5-BULK-CONVERT-CAPABILITY-01', { area: 'applicants', sec: ['REV-060'], title: 'bulk conversion needs the conversion capability itself: with applicants:convert withdrawn from the Recruiter role (bulk-action kept) the row is refused and nothing changes; restored, it converts' }, async () => {
  const cand = await candidate('P5A_BULK_CAP');
  const before = await appRow(cand); const seqBefore = await seqRows();
  const role = await one(`SELECT r.id FROM users u JOIN roles r ON r.id = u."roleId" WHERE u.id = $1`, [ids.U_A_RECRUITER]);
  const perm = await one(`SELECT id FROM permissions WHERE name = 'applicants:convert'`);
  need(role && perm && (await one(`SELECT 1 x FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id])), 'fixture: the Recruiter role does not hold applicants:convert');
  await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id]);
  let r;
  try {
    r = await api('POST', '/applicants/bulk-action', { token: await tokenFor('U_A_RECRUITER'), body: { ids: [cand], action: 'CONVERT_TO_EMPLOYEE' } });
  } finally {
    await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [role.id, perm.id]);
  }
  const row = (payloadOf(r)?.results ?? r.body?.results ?? []).find((x) => x.id === cand);
  violation('REFUSED', (r.status === 403) || (row && row.success === false && ['AUTH.CAPABILITY_REVOKED', 'APPLICANT.AGENCY_CONVERT_FORBIDDEN'].includes(row.code)),
    `HTTP ${r.status} row ${JSON.stringify(row ?? null).slice(0, 200)}`);
  await unchanged(cand, before, seqBefore);
});

// ── REV-061 / REV-062 ───────────────────────────────────────────────────────
secTest('P5-NOTE-CONFLICT-HIDDEN-01', { area: 'notes', sec: ['REV-061', 'REV-062'], title: 'a profile note whose attributions name different tenants is foreign on every path: not listed, not changeable or deletable, its attachment is not served; nothing is re-stamped' }, async () => {
  const cand = await candidate('P5A_NOTE_CONF');
  const hr = await HR();
  const mk = await api('POST', '/profile-notes', { token: hr, body: { ownerType: 'CANDIDATE', ownerId: cand, text: 'p5 synthetic note to be made conflicting' } });
  assertOk(mk, 'create note');
  const nid = payloadOf(mk).id;
  const m = multipart({}, { field: 'file', name: 'p5a.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4\n% p5 synthetic\n%%EOF\n') });
  const att = await api('POST', `/profile-notes/${nid}/attachments`, { token: hr, raw: m.raw, headers: m.headers });
  assertOk(att, 'attachment');
  const aid = payloadOf(att).id;
  // The stamp now names tenant B while the owner is in tenant A.
  await q(`UPDATE profile_notes SET "tenantId" = $2 WHERE id = $1`, [nid, ids.T_B]);
  const snap = () => one(`SELECT text, "tenantId", "deletedAt", "updatedAt" FROM profile_notes WHERE id = $1`, [nid]);
  const before = await snap();
  const list = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${cand}`, { token: hr });
  assertOk(list, 'list');
  violation('NOT_LISTED', !listOf(list).some((n) => n.id === nid), 'the conflicting note was listed');
  const patch = await api('PATCH', `/profile-notes/${nid}`, { token: hr, body: { text: 'changed' } });
  violation('NOT_CHANGEABLE', patch.status === 404, `PATCH HTTP ${patch.status}`);
  const del = await api('DELETE', `/profile-notes/${nid}`, { token: hr });
  violation('NOT_DELETABLE', del.status === 404, `DELETE HTTP ${del.status}`);
  const file = await api('GET', `/profile-notes/attachments/${aid}/file`, { token: hr });
  violation('ATTACHMENT_NOT_SERVED', file.status === 404, `attachment HTTP ${file.status}`);
  const del2 = await api('DELETE', `/profile-notes/attachments/${aid}`, { token: hr });
  violation('ATTACHMENT_NOT_DELETABLE', del2.status === 404, `attachment DELETE HTTP ${del2.status}`);
  const b = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${cand}`, { token: await tokenFor('U_B_HR') });
  violation('NOT_VISIBLE_TO_OTHER_TENANT', !listOf(b).some((n) => n.id === nid), 'tenant B sees the note through its stamp');
  violation('UNCHANGED', JSON.stringify(await snap()) === JSON.stringify(before), 'the note changed');
});

secTest('P5-NOTE-MUTATION-REVALIDATED-01', { area: 'notes', sec: ['REV-061'], title: "a note edit parked on the owner's row lock is re-authorized in the transaction: the author's membership suspended meanwhile → 403, note unchanged" }, async () => {
  const cand = await candidate('P5A_NOTE_TX');
  const token = await tokenFor('U_REVOKE');
  const mk = await api('POST', '/profile-notes', { token, body: { ownerType: 'CANDIDATE', ownerId: cand, text: 'p5 synthetic note under revalidation' } });
  assertOk(mk, 'create note');
  const nid = payloadOf(mk).id;
  const before = await one(`SELECT text, "updatedAt" FROM profile_notes WHERE id = $1`, [nid]);
  const tm = ids.TM_U_REVOKE_A;
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand]);
    pending = api('PATCH', `/profile-notes/${nid}`, { token, body: { text: 'p5 synthetic edited after revocation' } });
    need(await tx.waitForWaiter(), 'the note edit did not park on the owner row lock');
    await q(`UPDATE tenant_memberships SET status = 'SUSPENDED' WHERE id = $1`, [tm]);
    await tx.commit();
    const r = await pending;
    violation('REVALIDATED_IN_TX', r.status === 403, `HTTP ${r.status} ${codeOf(r)}`);
  } finally {
    await tx.rollback();
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [tm]);
  }
  violation('NOTE_UNCHANGED', JSON.stringify(await one(`SELECT text, "updatedAt" FROM profile_notes WHERE id = $1`, [nid])) === JSON.stringify(before), 'the note was changed');
});

secTest('P5-STAGE-NOTE-CONFLICT-01', { area: 'workflow', sec: ['REV-062'], title: 'a historical stage note whose assignment names another tenant is hidden from the candidate notes and blocks removing the assignment (409); nothing is deleted' }, async () => {
  const cand = await candidate('P5A_SN_CONF');
  const hr = await HR();
  assertOk(await api('POST', '/workflows/assign', { token: hr, body: { candidateId: cand, workflowId: ids.WF_A_FREE } }), 'assign');
  const a = await one(`SELECT a.id, p.id AS "progressId" FROM candidate_workflow_assignments a JOIN candidate_stage_progress p ON p."assignmentId" = a.id WHERE a."candidateId" = $1`, [cand]);
  const sn = p2id('P5A_SN_CONF_NOTE');
  await q(`INSERT INTO candidate_stage_notes (id, "progressId", content, "isPrivate", "authorId", "createdAt", "updatedAt") VALUES ($1, $2, 'p5 synthetic conflicting stage note', false, $3, now(), now())`,
    [sn, a.progressId, ids.U_A_HR]);
  const cnt = async () => (await one(`SELECT (SELECT count(*)::int FROM candidate_stage_notes WHERE id = $1) n, (SELECT count(*)::int FROM candidate_workflow_assignments WHERE id = $2) a`, [sn, a.id]));
  // Visible while consistent …
  let r = await api('GET', `/workflows/candidate/${cand}/notes`, { token: hr });
  assertOk(r, 'candidate notes');
  need((payloadOf(r)?.notes ?? []).some((n) => n.id === sn || n.sourceStageNoteId === sn), 'the consistent stage note must be visible first');
  // … hidden once the assignment names tenant B.
  await q(`UPDATE candidate_workflow_assignments SET "tenantId" = $2 WHERE id = $1`, [a.id, ids.T_B]);
  r = await api('GET', `/workflows/candidate/${cand}/notes`, { token: hr });
  violation('HIDDEN', r.status === 404 || !(payloadOf(r)?.notes ?? []).some((n) => n.id === sn), 'the conflicting stage note is still listed');
  // While the attribution conflicts, removing the assignment (which would
  // delete its stage notes) is refused.
  const before = await cnt();
  const del = await api('DELETE', `/workflows/candidate/${cand}/assignments/${a.id}`, { token: hr });
  violation('REMOVAL_REFUSED', [404, 409].includes(del.status), `HTTP ${del.status} ${codeOf(del)}`);
  violation('NOTHING_DELETED', JSON.stringify(await cnt()) === JSON.stringify(before), 'the assignment or the stage note was deleted');
  await q(`UPDATE candidate_workflow_assignments SET "tenantId" = $2 WHERE id = $1`, [a.id, ids.T_A]);
});

// ── REV-063 / P4-DOCUMENT-TYPE-ID ───────────────────────────────────────────
const requirements = async (ownerType, ownerId) => api('GET', `/document-procurements/requirements?ownerType=${ownerType}&ownerId=${ownerId}`, { token: await HR() });

secTest('P5-RD-FAIL-CLOSED-01', { area: 'documents', sec: ['REV-063'], title: 'invalid required-document configuration fails closed: a deleted type, an unparsable job-ad list are reported as invalid, the summary is never complete and the stage cannot be completed (409 REQUIRED_DOCUMENTS_CONFIG_INVALID)' }, async () => {
  const del = await docType('P5A_RD_DEL', 'P5 Synthetic Deleted Type');
  await q(`UPDATE document_types SET "deletedAt" = now() WHERE id = $1`, [del.id]);
  const wf = await workflowWith('P5A_RD_WF', 'A', [{ name: 'Docs', requiredDocs: [del.id] }, { name: 'Done', isFinal: true }]);
  const ad = await jobAd('P5A_RD_AD', 'A', []);
  await q(`UPDATE job_ads SET "requiredDocuments" = $2 WHERE id = $1`, [ad, '{not json']);
  const cand = await candidate('P5A_RD_CAND', { jobAdId: ad });
  assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: wf.id } }), 'assign');
  const r = await requirements('APPLICANT', cand);
  assertOk(r, 'requirements');
  const s = payloadOf(r);
  const reasons = s.requirements.map((x) => x.reason).sort();
  violation('REPORTED', reasons.includes('TYPE_DELETED') && reasons.includes('INVALID_CONFIGURATION'), `reasons ${JSON.stringify(reasons)}`);
  violation('NEVER_COMPLETE', s.complete === false && s.invalid >= 2, `complete ${s.complete} invalid ${s.invalid}`);
  const prog = await one(`SELECT p.id, p.status FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id = p."assignmentId" WHERE a."candidateId" = $1`, [cand]);
  const c = await api('POST', `/workflows/progress/${prog.id}/complete`, { token: await HR() });
  violation('TRANSITION_REFUSED', c.status === 409 && ['WORKFLOW.REQUIRED_DOCUMENTS_CONFIG_INVALID', 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING'].includes(codeOf(c)), `HTTP ${c.status} ${codeOf(c)}`);
  violation('PROGRESS_UNCHANGED', (await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [prog.id])).status === prog.status, 'the stage moved');
});

secTest('P5-RD-ID-REFERENCE-01', { area: 'documents', sec: ['P4-DOCUMENT-TYPE-ID', 'REV-063'], title: 'a job-type entry that is a document-type id resolves by id and survives a rename; a name entry stays compatible' }, async () => {
  const t = await docType('P5A_RD_ID', 'P5 Synthetic Id Ref');
  const n = await docType('P5A_RD_NAME', 'P5 Synthetic Name Ref');
  const jt = await jobType('P5A_RD_JT', [t.id, 'p5 synthetic name ref']);
  const cand = await candidate('P5A_RD_IDC', { jobTypeId: jt });
  let r = await requirements('APPLICANT', cand);
  assertOk(r, 'requirements');
  const has = (res, id) => payloadOf(res).requirements.some((x) => x.documentTypeId === id && x.reason !== 'UNRESOLVED');
  violation('ID_RESOLVES', has(r, t.id), 'the id entry was not resolved');
  violation('NAME_COMPATIBLE', has(r, n.id), 'the historical name entry no longer resolves');
  await q(`UPDATE document_types SET name = 'P5 Synthetic Id Ref Renamed' WHERE id = $1`, [t.id]);
  r = await requirements('APPLICANT', cand);
  violation('RENAME_SAFE', has(r, t.id) && payloadOf(r).invalid === 0, 'renaming the type broke the id reference');
});

secTest('P5-RD-RECHECK-UNDER-LOCK-01', { area: 'workflow', sec: ['REV-063'], title: 'the mandatory documents are re-checked inside the transition transaction: a document rejected while the completion waited on the candidate lock → refused, stage unchanged' }, async () => {
  const t = await docType('P5A_RD_LOCK', 'P5 Synthetic Locked Check');
  const wf = await workflowWith('P5A_RD_LWF', 'A', [{ name: 'Docs', requiredDocs: [t.id] }, { name: 'Done', isFinal: true }]);
  const cand = await candidate('P5A_RD_LCAND');
  assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: wf.id } }), 'assign');
  const doc = await document('P5A_RD_LDOC', { tenant: 'A', ownerId: cand, ownerType: 'APPLICANT', typeId: t.id, status: 'VERIFIED' });
  const prog = await one(`SELECT p.id, p.status, p."stageId" FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id = p."assignmentId" WHERE a."candidateId" = $1`, [cand]);
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`tw:wf-assign:${cand}`]);
    pending = api('POST', `/workflows/progress/${prog.id}/complete`, { token: await HR() });
    need(await tx.waitForWaiter(), 'the completion did not park on the candidate lock');
    await tx.query(`UPDATE documents SET status = 'REJECTED' WHERE id = $1`, [doc]);
    await tx.commit();
  } finally { await tx.rollback(); }
  const r = await pending;
  violation('RECHECKED', r.status === 409 && codeOf(r) === 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING', `HTTP ${r.status} ${codeOf(r)}`);
  const after = await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [prog.id]);
  violation('STAGE_UNCHANGED', after.status === prog.status, `progress ${prog.status} → ${after.status}`);
});
