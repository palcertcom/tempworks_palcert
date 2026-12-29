// Phase 4 Package B — REV-054 and BD-33 (approved 2026-12-05).
//   Candidate → Employee is ONE database transaction: the employee number,
//   the employee, agency access, documents / financial records / financial
//   profile, every profile note (re-owned by the employee, original owner
//   recorded, author / time / privacy / tenant / stage / attachments
//   unchanged), the historical stage notes (carried over), the applicant's
//   converted mark and the audit row. A failure rolls everything back,
//   including the employee-number counter; a concurrent second conversion is
//   refused; required employee data (nationality, date of birth) is validated
//   before any write, on the single and the bulk path.
// All data is synthetic (label P4C_*).
import { after } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, applicant, document, docTypes, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const OTHER = () => tokenFor('U_MULTI');
const ADDRESS = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } };
const EMERGENCY = { emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 099' };
const BODY = { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' };

async function candidate(label, extra = {}) {
  return applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Konrad', lastName: `Konverzia${label.slice(-3)}`,
    extra: { nationality: 'Testland', dateOfBirth: new Date('1988-04-05T00:00:00Z'), applicationData: JSON.stringify({ ...ADDRESS, ...EMERGENCY }), ...extra } });
}
const seq = () => q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);
const seqTotal = (rows) => rows.reduce((s, r) => s + Number(r.current), 0);
const convert = (id, token, extra = {}) => api('POST', `/applicants/${id}/convert`, { token, body: BODY, ...extra });
const employeeOf = (id) => one(`SELECT e.* FROM employees e JOIN applicants a ON a.email = e.email WHERE a.id = $1`, [id]);
const NOTE_COLS = `id, "ownerType", "ownerId", text, "createdById", "createdAt", "updatedAt", "deletedAt", "isPrivate", "tenantId", "sourceType",
  "workflowProgressId", "workflowStageName", "originalOwnerType", "originalOwnerId"`;

async function notesFixture(cand, label) {
  const hr = await HR();
  const mk = async (ownerType, text, isPrivate) => {
    const r = await api('POST', '/profile-notes', { token: hr, body: { ownerType, ownerId: cand, text, isPrivate } });
    assertOk(r, `note ${text}`);
    return payloadOf(r).id;
  };
  const out = {
    applicantNote: await mk('APPLICANT', `p4 synthetic ${label} applicant note`, false),
    candidatePrivate: await mk('CANDIDATE', `p4 synthetic ${label} candidate private`, true),
    deleted: await mk('CANDIDATE', `p4 synthetic ${label} deleted`, false),
  };
  assertOk(await api('DELETE', `/profile-notes/${out.deleted}`, { token: hr }), 'soft-delete a note');
  const m = multipart({}, { field: 'file', name: `${label}.pdf`, type: 'application/pdf', content: Buffer.from(`%PDF-1.4\n% p4 synthetic ${label}\n%%EOF\n`) });
  const att = await api('POST', `/profile-notes/${out.applicantNote}/attachments`, { token: hr, raw: m.raw, headers: m.headers });
  assertOk(att, 'attachment');
  out.attachment = payloadOf(att).id;
  // A workflow assignment with a unified stage note and two historical ones.
  assertOk(await api('POST', '/workflows/assign', { token: hr, body: { candidateId: cand, workflowId: ids.WF_A_FREE } }), 'assign');
  const prog = await one(`SELECT p.id FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id = p."assignmentId" WHERE a."candidateId" = $1`, [cand]);
  const sn = await api('POST', `/workflows/progress/${prog.id}/notes`, { token: hr, body: { content: `p4 synthetic ${label} stage note`, isPrivate: true } });
  assertOk(sn, 'stage note');
  out.stageNote = payloadOf(sn).id;
  out.legacy = p2id(`${label}_LEGACY`);
  out.legacyAuthorless = p2id(`${label}_LEGACY_NOAUTHOR`);
  await q(`INSERT INTO candidate_stage_notes (id, "progressId", content, "isPrivate", "authorId", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, false, $4, now() - interval '2 days', now() - interval '2 days'),
                  ($5, $2, $6, false, NULL, now() - interval '2 days', now() - interval '2 days')`,
    [out.legacy, prog.id, `p4 synthetic ${label} legacy`, ids.U_A_HR, out.legacyAuthorless, `p4 synthetic ${label} legacy authorless`]);
  out.progress = prog.id;
  return out;
}

secTest('P4-CONVERT-NOTES-01', { area: 'applicants', sec: ['REV-054', 'BD-33', 'BD-32'], title: 'conversion moves every note to the employee with its author, time, privacy, tenant, stage source and attachments; historical stage notes are carried' }, async () => {
  const cand = await candidate('P4C_NOTES');
  const n = await notesFixture(cand, 'P4C_NOTES');
  const before = await q(`SELECT ${NOTE_COLS} FROM profile_notes WHERE "ownerId" = $1 ORDER BY id`, [cand]);
  const attBefore = await one(`SELECT "noteId", "fileName", "deletedAt" FROM profile_note_attachments WHERE id = $1`, [n.attachment]);
  const r = await convert(cand, await HR());
  assertOk(r, 'convert');
  const emp = await employeeOf(cand);
  need(emp, 'employee not created');
  const after = await q(`SELECT ${NOTE_COLS} FROM profile_notes WHERE id = ANY($1::text[]) ORDER BY id`, [before.map((x) => x.id)]);
  violation('ALL_REOWNED', after.length === before.length && after.every((x) => x.ownerType === 'EMPLOYEE' && x.ownerId === emp.id),
    'a note was not re-owned by the employee', { notes: after.length });
  for (const b of before) {
    const a = after.find((x) => x.id === b.id);
    const same = ['text', 'createdById', 'deletedAt', 'isPrivate', 'tenantId', 'sourceType', 'workflowProgressId', 'workflowStageName']
      .every((k) => String(a[k]) === String(b[k])) && String(a.createdAt) === String(b.createdAt);
    violation('NOTE_PRESERVED', same, `note ${b.id === n.candidatePrivate ? '(private)' : ''} changed on conversion`);
    violation('ORIGINAL_OWNER', a.originalOwnerType === b.ownerType && a.originalOwnerId === cand, 'original owner not recorded');
  }
  const attAfter = await one(`SELECT "noteId", "fileName", "deletedAt" FROM profile_note_attachments WHERE id = $1`, [n.attachment]);
  violation('ATTACHMENT_PRESERVED', JSON.stringify(attAfter) === JSON.stringify(attBefore), 'the note attachment changed');
  const carried = await one(`SELECT ${NOTE_COLS} FROM profile_notes WHERE "sourceStageNoteId" = $1`, [n.legacy]);
  violation('STAGE_NOTE_CARRIED', !!carried && carried.ownerType === 'EMPLOYEE' && carried.ownerId === emp.id && carried.originalOwnerType === 'CANDIDATE'
    && carried.originalOwnerId === cand && carried.createdById === ids.U_A_HR && carried.workflowProgressId === n.progress && !!carried.workflowStageName,
    'the historical stage note was not carried to the employee with its provenance');
  violation('AUTHORLESS_KEPT', !(await one(`SELECT 1 FROM profile_notes WHERE "sourceStageNoteId" = $1`, [n.legacyAuthorless]))
    && !!(await one(`SELECT 1 FROM candidate_stage_notes WHERE id = $1 AND "deletedAt" IS NULL`, [n.legacyAuthorless])), 'the authorless stage note was changed or given an author');
  // The employee profile shows the whole lifecycle; privacy is unchanged.
  const hrList = listOf(await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${emp.id}`, { token: await HR() }));
  for (const [id, what] of [[n.applicantNote, 'applicant note'], [n.candidatePrivate, 'own private note'], [n.stageNote, 'stage note'], [carried.id, 'carried stage note'], [n.legacyAuthorless, 'historical authorless note']]) {
    violation('EMPLOYEE_PROFILE_COMPLETE', hrList.some((x) => x.id === id), `${what} missing from the employee profile`);
  }
  violation('NO_DELETED_LISTED', !hrList.some((x) => x.id === n.deleted), 'a deleted note is listed');
  assert.ok(hrList.find((x) => x.id === n.applicantNote)?.attachments?.some((a) => a.id === n.attachment), 'attachment still listed with its note');
  const otherList = listOf(await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${emp.id}`, { token: await OTHER() }));
  violation('PRIVACY_PRESERVED', !otherList.some((x) => x.id === n.candidatePrivate || x.id === n.stageNote), 'a private note became visible to a non-author');
  assert.ok(otherList.some((x) => x.id === n.applicantNote), 'shared note visible to the tenant (positive control)');
  const audit = await one(`SELECT changes FROM audit_logs WHERE action = 'CONVERT_TO_EMPLOYEE' AND "entityId" = $1`, [cand]);
  const ch = typeof audit?.changes === 'string' ? JSON.parse(audit.changes) : audit?.changes;
  violation('AUDITED', ch && ch.employeeId === emp.id && ch.notesReassigned === before.length && ch.stageNotesCarried === 1, 'conversion audit row missing or incomplete');
});

secTest('P4-CONVERT-ROLLBACK-01', { area: 'applicants', sec: ['REV-054', 'BD-33'], title: 'a failure inside the conversion transaction leaves no employee, no consumed number, no moved note or document and an unchanged candidate' }, async () => {
  const cand = await candidate('P4C_RB');
  const n = await notesFixture(cand, 'P4C_RB');
  const doc = await document('P4C_RB_DOC', { tenant: 'A', ownerId: cand, ownerType: 'APPLICANT', typeId: (await docTypes()).X });
  const snap = async () => ({
    applicant: await one(`SELECT tier, "deletedAt", "convertedToEmployeeId", "agencyId", "updatedAt" FROM applicants WHERE id = $1`, [cand]),
    notes: await q(`SELECT ${NOTE_COLS} FROM profile_notes WHERE "ownerId" = $1 OR "originalOwnerId" = $1 ORDER BY id`, [cand]),
    carried: await q(`SELECT id FROM profile_notes WHERE "sourceStageNoteId" = ANY($1::text[])`, [[n.legacy, n.legacyAuthorless]]),
    doc: await one(`SELECT "entityType", "entityId" FROM documents WHERE id = $1`, [doc]),
    seq: await seq(),
  });
  const before = await snap();
  const fn = `p4_conv_fail_${p2id('P4C_FN').replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase()}`;
  await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'CONVERT_TO_EMPLOYEE' AND NEW."entityId" = '${cand}' THEN RAISE EXCEPTION 'p4 injected failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${fn}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  let r;
  try {
    // The injected database failure is the answer under test (declared for this request).
    r = await convert(cand, await HR(), { app5xxCode: 'GENERIC.UNEXPECTED' });
  } finally {
    await q(`DROP TRIGGER IF EXISTS ${fn}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
  violation('FAILURE_REPORTED', r.status >= 500, `injected failure answered HTTP ${r.status}`);
  const afterFail = await snap();
  violation('NO_EMPLOYEE', !(await employeeOf(cand)), 'an employee survived the failed transaction');
  violation('NO_NUMBER_CONSUMED', JSON.stringify(afterFail.seq) === JSON.stringify(before.seq), 'the employee-number counter advanced');
  violation('CANDIDATE_UNCHANGED', JSON.stringify(afterFail.applicant) === JSON.stringify(before.applicant), 'the candidate changed');
  violation('NOTES_UNCHANGED', JSON.stringify(afterFail.notes) === JSON.stringify(before.notes) && afterFail.carried.length === 0, 'notes were moved or carried');
  violation('DOCUMENT_UNCHANGED', JSON.stringify(afterFail.doc) === JSON.stringify(before.doc), 'the applicant document was moved');
  // Nothing left behind blocks the same conversion once the fault is gone.
  const retry = await convert(cand, await HR());
  assertOk(retry, 'conversion after the injected failure');
  const emp = await employeeOf(cand);
  violation('RECOVERS', !!emp && (await one(`SELECT "entityId" FROM documents WHERE id = $1`, [doc])).entityId === emp.id, 'retry did not complete the conversion');
  assert.equal(seqTotal(await seq()), seqTotal(before.seq) + 1, 'exactly one employee number consumed in total');
});

secTest('P4-CONVERT-CONCURRENT-01', { area: 'applicants', sec: ['REV-054'], title: 'parallel conversions of one candidate: exactly one succeeds, one employee and one employee number' }, async (ctx) => {
  const cand = await candidate('P4C_PAR');
  const seqBefore = seqTotal(await seq());
  const tok = await HR();
  const rs = await Promise.all(Array.from({ length: 6 }, () => convert(cand, tok)));
  const ok = rs.filter((r) => r.status >= 200 && r.status < 300).length;
  const refused = rs.filter((r) => [404, 409].includes(r.status));
  ctx.note(`accepted ${ok}; refused ${refused.map((r) => `${r.status} ${codeOf(r)}`).join(', ')}`);
  violation('SINGLE_CONVERSION', ok === 1, `${ok} conversions accepted`);
  assert.equal(refused.length, rs.length - 1, 'every other request is refused (409 already converted / e-mail exists, or 404 no longer a candidate)');
  const emps = await q(`SELECT id FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [cand]);
  violation('SINGLE_EMPLOYEE', emps.length === 1, `${emps.length} employee rows`);
  violation('SINGLE_NUMBER', seqTotal(await seq()) === seqBefore + 1, 'more than one employee number consumed');
});

secTest('P4-CONVERT-DOB-01', { area: 'applicants', sec: ['REV-054'], title: 'a missing date of birth is refused before any write (no placeholder date is invented)' }, async () => {
  const cand = await candidate('P4C_NODOB', { dateOfBirth: null });
  const seqBefore = await seq();
  const r = await convert(cand, await HR());
  violation('VALIDATED_400', r.status === 400 && codeOf(r) === 'APPLICANT.CONVERT_MISSING_DATE_OF_BIRTH', `HTTP ${r.status} ${codeOf(r)}`);
  violation('NO_EMPLOYEE', !(await employeeOf(cand)), 'an employee was created');
  violation('NO_NUMBER_CONSUMED', JSON.stringify(await seq()) === JSON.stringify(seqBefore), 'an employee number was allocated');
});

secTest('P4-CONVERT-BULK-01', { area: 'applicants', sec: ['REV-054'], title: 'bulk conversion: a row without nationality fails before any write (agency override not applied); a complete row converts atomically' }, async () => {
  const bad = await candidate('P4C_BULKBAD', { nationality: null });
  const good = await candidate('P4C_BULKOK');
  const badBefore = await one(`SELECT "agencyId", "updatedAt", "deletedAt" FROM applicants WHERE id = $1`, [bad]);
  const seqBefore = seqTotal(await seq());
  const r = await api('POST', '/applicants/bulk-action', { token: await HR(), body: { ids: [bad, good], action: 'CONVERT_TO_EMPLOYEE', agencyId: ids.AG_A2 } });
  assertOk(r, 'bulk conversion');
  const results = payloadOf(r)?.results ?? r.body?.results ?? [];
  const rb = results.find((x) => x.id === bad);
  const rg = results.find((x) => x.id === good);
  violation('ROW_REFUSED', rb && rb.success === false && /nationality/i.test(rb.error ?? ''), `bad row: ${JSON.stringify(rb ?? null).slice(0, 160)}`);
  violation('ROW_UNCHANGED', JSON.stringify(await one(`SELECT "agencyId", "updatedAt", "deletedAt" FROM applicants WHERE id = $1`, [bad])) === JSON.stringify(badBefore), 'the refused row changed (agency pin?)');
  violation('NO_EMPLOYEE', !(await employeeOf(bad)), 'an employee was created for the refused row');
  assert.ok(rg && rg.success === true, `the complete row must convert (${rg?.error ?? ''})`);
  const emp = await employeeOf(good);
  violation('AGENCY_APPLIED_IN_TX', emp?.agencyId === ids.AG_A2 && (await one(`SELECT "agencyId" FROM applicants WHERE id = $1`, [good])).agencyId === ids.AG_A2,
    'the agency override was not applied with the conversion');
  assert.equal(seqTotal(await seq()), seqBefore + 1, 'exactly one employee number for the one converted row');
});
