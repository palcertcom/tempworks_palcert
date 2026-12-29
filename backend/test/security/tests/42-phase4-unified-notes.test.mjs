// Phase 4 Packages B / E — BD-30, BD-32, BD-33 (approved 2026-12-05).
//   * ProfileNote is the unified notes store: a workflow stage note is a
//     profile note of the candidate (sourceType WORKFLOW_STAGE) with its
//     assignment / progress / stage (and stage name) as provenance.
//   * ONE note policy on every note and attachment endpoint: a private note
//     is visible only to its author and System Admins of the owning tenant;
//     editing, soft-deleting and attachment changes need the author or such
//     an administrator; nothing is physically deleted (notes and attachments
//     are soft-deleted).
//   * The workflow board shows the three latest notes each viewer may read
//     (all stages; scope and privacy applied BEFORE the limit) and offers
//     View All. Historical candidate_stage_notes not carried over yet are
//     still shown (once) and protected by the same rule.
// Actors (tenant A): U_A_HR (HR Manager, author), U_MULTI (a second HR
// Manager — same tenant, not the author, not an administrator) and
// U_A_SYSADMIN (tenant "System Admin": administrator of tenant A). All data
// is synthetic (label P4N_*).
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, listOf, payloadOf, containsId } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, applicant, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const OTHER = () => tokenFor('U_MULTI');
const ADMIN = () => tokenFor('U_A_SYSADMIN');
const B = () => tokenFor('U_B_HR');
const pause = (ms = 15) => new Promise((r) => setTimeout(r, ms));

const P = {};
let seeded;
async function candidateOnFreeWorkflow(label) {
  const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Nora', lastName: `Notes${label.slice(-2)}` });
  const r = await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: ids.WF_A_FREE } });
  assertOk(r, `assign ${label}`);
  const p = await one(`SELECT p.id FROM candidate_stage_progress p JOIN candidate_workflow_assignments a ON a.id = p."assignmentId"
                        WHERE a."candidateId" = $1 ORDER BY p."enteredAt" DESC LIMIT 1`, [cand]);
  const a = await one(`SELECT id FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [cand]);
  return { cand, progress: p.id, assignment: a.id };
}
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    P.BOARD = await candidateOnFreeWorkflow('P4N_BOARD');
    P.VIEW = await candidateOnFreeWorkflow('P4N_VIEWALL');
    P.WRITE = await candidateOnFreeWorkflow('P4N_WRITE');
    P.PROFILE = await applicant('P4N_PROFILE', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Nora', lastName: 'Profilova' });
    P.REMOVE = await candidateOnFreeWorkflow('P4N_REMOVE');
    P.LEAD = await applicant('P4N_LEAD', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Nora', lastName: 'Leadova' });
    return P;
  })();
  return seeded;
}
before(seed);

const stageNote = (progress, content, isPrivate, token) =>
  api('POST', `/workflows/progress/${progress}/notes`, { token, body: { content, isPrivate } });
const profileNote = (ownerType, ownerId, text, isPrivate, token) =>
  api('POST', '/profile-notes', { token, body: { ownerType, ownerId, text, isPrivate } });
const legacyNote = async (label, progress, { author = ids.U_A_HR, isPrivate = false, at = new Date(Date.now() - 86400000) } = {}) => {
  const id = p2id(label);
  await q(`INSERT INTO candidate_stage_notes (id, "progressId", content, "isPrivate", "authorId", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $6)`, [id, progress, `p4 synthetic legacy ${label}`, isPrivate, author, at]);
  return id;
};
const boardEntry = (r, cand) => {
  for (const col of payloadOf(r)?.columns ?? []) for (const c of col.candidates ?? []) if (c.candidate?.id === cand) return c;
  return null;
};

// ── Stage notes are written to the unified store ────────────────────────────
secTest('P4-NOTE-STAGE-WRITE-01', { area: 'workflow', sec: ['BD-32', 'BD-30'], title: 'a workflow stage note is stored once in profile_notes with its stage provenance, privacy and the assignment tenant' }, async () => {
  const legacyBefore = (await one(`SELECT count(*)::int n FROM candidate_stage_notes`)).n;
  const r = await stageNote(P.WRITE.progress, 'p4 synthetic stage note (private)', true, await HR());
  assertOk(r, 'add stage note');
  const id = payloadOf(r).id;
  const row = await one(`SELECT "ownerType", "ownerId", "tenantId", "createdById", "isPrivate", "sourceType", "workflowAssignmentId",
                                "workflowProgressId", "workflowStageId", "workflowStageName", "deletedAt"
                           FROM profile_notes WHERE id = $1`, [id]);
  const stage = await one(`SELECT s.id, s.name FROM candidate_stage_progress p JOIN workflow_stages s ON s.id = p."stageId" WHERE p.id = $1`, [P.WRITE.progress]);
  violation('UNIFIED_STORE', !!row, 'the stage note is not in profile_notes');
  violation('PROVENANCE', row.sourceType === 'WORKFLOW_STAGE' && row.workflowProgressId === P.WRITE.progress && row.workflowAssignmentId === P.WRITE.assignment
    && row.workflowStageId === stage.id && row.workflowStageName === stage.name, 'stage provenance missing', { row });
  violation('OWNER_AND_TENANT', row.ownerType === 'CANDIDATE' && row.ownerId === P.WRITE.cand && row.tenantId === ids.T_A && row.createdById === ids.U_A_HR,
    'owner / tenant / author not as expected', { row });
  assert.equal(row.isPrivate, true, 'privacy kept');
  assert.equal((await one(`SELECT count(*)::int n FROM candidate_stage_notes`)).n, legacyBefore, 'no legacy stage note row is written any more');
  const resp = payloadOf(r);
  assert.equal(resp.content, 'p4 synthetic stage note (private)', 'response keeps the stage-note shape (content)');
  assert.equal(resp.progressId, P.WRITE.progress, 'response keeps the stage-note shape (progressId)');
  P.WRITE.privateNote = id;
});

secTest('P4-NOTE-STAGE-DELETE-RULE-01', { area: 'workflow', sec: ['BD-32', 'BD-30'], title: 'stage note delete: a same-tenant non-author is refused (private: not found), the owning-tenant admin may delete, nothing is physically removed' }, async () => {
  need(P.WRITE.privateNote, 'P4-NOTE-STAGE-WRITE-01 did not run');
  const pub = await stageNote(P.WRITE.progress, 'p4 synthetic stage note (shared)', false, await HR());
  assertOk(pub, 'add shared stage note');
  const pubId = payloadOf(pub).id;
  // Private note of another author: not even its existence is confirmed.
  const hidden = await api('DELETE', `/workflows/notes/${P.WRITE.privateNote}`, { token: await OTHER() });
  violation('PRIVATE_NOT_FOUND', hidden.status === 404, `non-author got HTTP ${hidden.status} for a private note`);
  // Shared note of another author: readable, not deletable.
  const refused = await api('DELETE', `/workflows/notes/${pubId}`, { token: await OTHER() });
  violation('AUTHOR_OR_ADMIN', refused.status === 403 && codeOf(refused) === 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', `non-author got HTTP ${refused.status} ${codeOf(refused)}`);
  violation('NOT_DELETED', (await one(`SELECT "deletedAt" FROM profile_notes WHERE id = $1`, [pubId])).deletedAt === null, 'the refused delete changed the note');
  // Tenant B cannot reach either note.
  const cross = await api('DELETE', `/workflows/notes/${pubId}`, { token: await B() });
  violation('CROSS_TENANT', cross.status === 404 || cross.status === 403, `tenant-B caller got HTTP ${cross.status}`);
  // The owning tenant's administrator may delete; it is a soft delete.
  const ok = await api('DELETE', `/workflows/notes/${pubId}`, { token: await ADMIN() });
  assertOk(ok, 'admin deletes a shared stage note');
  const row = await one(`SELECT "deletedAt", "deletedById", text FROM profile_notes WHERE id = $1`, [pubId]);
  violation('SOFT_DELETE', row && row.deletedAt !== null && row.deletedById === ids.U_A_SYSADMIN && row.text === 'p4 synthetic stage note (shared)',
    'the note was not soft-deleted with attribution (or was removed)');
  // The author deletes the private note.
  assertOk(await api('DELETE', `/workflows/notes/${P.WRITE.privateNote}`, { token: await HR() }), 'author deletes own private note');
  const again = await api('DELETE', `/workflows/notes/${P.WRITE.privateNote}`, { token: await HR() });
  violation('DELETE_ONCE', again.status === 404, `second delete got HTTP ${again.status}`);
});

// ── BD-30: board — three latest authorized notes, scope + privacy before the limit ──
secTest('P4-NOTE-BOARD-LATEST3-01', { area: 'workflow', sec: ['BD-30'], title: 'board: each viewer gets the three latest notes THEY may read (privacy applied before the limit) with a total for View All' }, async () => {
  const hr = await HR();
  const made = {};
  for (const k of ['pub1', 'pub2', 'pub3', 'priv1', 'priv2', 'priv3']) {
    const r = await stageNote(P.BOARD.progress, `p4 synthetic board ${k}`, k.startsWith('priv'), hr);
    assertOk(r, `add ${k}`);
    made[k] = payloadOf(r).id;
    await pause();
  }
  const ids3 = (entry) => (entry?.recentNotes ?? []).map((n) => n.id);
  const other = await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: await OTHER() });
  assertOk(other, 'board as same-tenant non-author');
  const eo = boardEntry(other, P.BOARD.cand);
  need(eo, 'candidate missing from the board');
  violation('PRIVACY_BEFORE_LIMIT', JSON.stringify(ids3(eo)) === JSON.stringify([made.pub3, made.pub2, made.pub1]),
    'non-author does not get the three latest shared notes', { got: ids3(eo).length });
  violation('NO_PRIVATE_LEAK', !['priv1', 'priv2', 'priv3'].some((k) => containsId(other.body, made[k])), 'a private note reached a non-author');
  assert.equal(eo.notesTotal, 3, 'total counts only the notes the viewer may read');
  const author = boardEntry(await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: hr }), P.BOARD.cand);
  violation('AUTHOR_SEES_OWN', JSON.stringify(ids3(author)) === JSON.stringify([made.priv3, made.priv2, made.priv1]), 'author does not get the latest three');
  assert.equal(author.notesTotal, 6);
  const admin = boardEntry(await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: await ADMIN() }), P.BOARD.cand);
  violation('ADMIN_SEES_PRIVATE', JSON.stringify(ids3(admin)) === JSON.stringify([made.priv3, made.priv2, made.priv1]), 'owning-tenant admin does not see private notes');
  // The board's notes are chronological and carry their stage.
  assert.ok(author.recentNotes.every((n) => n.stageName && n.sourceType === 'WORKFLOW_STAGE'), 'stage context missing on board notes');
  const cross = await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: await B() });
  violation('CROSS_TENANT_BOARD', cross.status === 404 || cross.status === 403 || !containsId(cross.body, made.pub1), `tenant B got tenant-A notes (HTTP ${cross.status})`);
});

secTest('P4-NOTE-VIEWALL-01', { area: 'workflow', sec: ['BD-30', 'BD-32'], title: 'View All: every readable note of the candidate across stages and sources, historical stage notes once, deleted and foreign notes never' }, async () => {
  const hr = await HR();
  const legacyShared = await legacyNote('P4N_LEG_SHARED', P.VIEW.progress);
  const legacyPrivate = await legacyNote('P4N_LEG_PRIVATE', P.VIEW.progress, { isPrivate: true });
  const legacyAuthorless = await legacyNote('P4N_LEG_NOAUTHOR', P.VIEW.progress, { author: null });
  // A note from an EARLIER stage of the candidate (unified store, written before the current stage).
  const earlier = p2id('P4N_EARLIER');
  await q(`INSERT INTO profile_notes (id, "ownerType", "ownerId", text, "tenantId", "createdById", "createdAt", "updatedAt", "isPrivate", "sourceType",
             "workflowAssignmentId", "workflowProgressId", "workflowStageName")
           VALUES ($1, 'CANDIDATE', $2, 'p4 synthetic earlier stage', $3, $4, now() - interval '3 days', now() - interval '3 days', false, 'WORKFLOW_STAGE', $5, $6, 'P4 Earlier Stage')`,
    [earlier, P.VIEW.cand, ids.T_A, ids.U_A_HR, P.VIEW.assignment, p2id('P4N_EARLIER_PROGRESS')]);
  // A carried-over copy of a legacy note must replace it (shown once).
  const legacyCarried = await legacyNote('P4N_LEG_CARRIED', P.VIEW.progress);
  const copy = p2id('P4N_LEG_CARRIED_COPY');
  await q(`INSERT INTO profile_notes (id, "ownerType", "ownerId", text, "tenantId", "createdById", "createdAt", "updatedAt", "isPrivate", "sourceType",
             "sourceStageNoteId", "workflowProgressId")
           SELECT $1, 'CANDIDATE', $2, content, $3, "authorId", "createdAt", "updatedAt", "isPrivate", 'WORKFLOW_STAGE', id, "progressId"
             FROM candidate_stage_notes WHERE id = $4`, [copy, P.VIEW.cand, ids.T_A, legacyCarried]);
  const prof = await profileNote('CANDIDATE', P.VIEW.cand, 'p4 synthetic profile note', false, hr);
  assertOk(prof, 'profile note');
  const deleted = await stageNote(P.VIEW.progress, 'p4 synthetic deleted', false, hr);
  assertOk(await api('DELETE', `/workflows/notes/${payloadOf(deleted).id}`, { token: hr }), 'delete');
  // A note stamped with ANOTHER tenant on this candidate is never returned (fail closed).
  const foreign = p2id('P4N_FOREIGN');
  await q(`INSERT INTO profile_notes (id, "ownerType", "ownerId", text, "tenantId", "createdById", "updatedAt", "sourceType")
           VALUES ($1, 'CANDIDATE', $2, 'p4 synthetic foreign', $3, $4, now(), 'PROFILE')`, [foreign, P.VIEW.cand, ids.T_B, ids.U_B_HR]);

  const all = await api('GET', `/workflows/candidate/${P.VIEW.cand}/notes`, { token: hr });
  assertOk(all, 'View All as author');
  const notes = payloadOf(all).notes ?? [];
  const has = (id) => notes.some((n) => n.id === id);
  for (const [id, what] of [[legacyShared, 'legacy shared'], [legacyPrivate, 'legacy private (own)'], [legacyAuthorless, 'legacy authorless'],
    [earlier, 'earlier stage'], [copy, 'carried copy'], [payloadOf(prof).id, 'profile note']]) {
    violation('VIEW_ALL_COMPLETE', has(id), `${what} missing from View All`);
  }
  violation('SHOWN_ONCE', !has(legacyCarried), 'a carried-over legacy note is shown twice');
  violation('NO_DELETED', !has(payloadOf(deleted).id), 'a deleted note is listed');
  violation('NO_FOREIGN_TENANT', !has(foreign), 'a note stamped with another tenant is listed');
  assert.ok(notes.find((n) => n.id === earlier)?.stageName === 'P4 Earlier Stage', 'earlier stage context');
  assert.ok(notes.find((n) => n.id === legacyShared)?.legacyStageNote === true, 'historical note flagged');
  const times = notes.map((n) => new Date(n.createdAt).getTime());
  assert.ok(times.every((t, i) => i === 0 || times[i - 1] >= t), 'newest first');
  const other = payloadOf(await api('GET', `/workflows/candidate/${P.VIEW.cand}/notes`, { token: await OTHER() })).notes ?? [];
  violation('PRIVATE_LEGACY_HIDDEN', !other.some((n) => n.id === legacyPrivate), 'a private historical note reached a non-author');
  assert.ok(other.some((n) => n.id === legacyShared), 'shared historical note visible to the tenant (positive control)');
  const cross = await api('GET', `/workflows/candidate/${P.VIEW.cand}/notes`, { token: await B() });
  violation('CROSS_TENANT_VIEW_ALL', cross.status === 404, `tenant B got HTTP ${cross.status}`);
  // Historical notes are protected by the same rule.
  const legacyDel = await api('DELETE', `/workflows/notes/${legacyShared}`, { token: await OTHER() });
  violation('LEGACY_AUTHOR_OR_ADMIN', legacyDel.status === 403 && codeOf(legacyDel) === 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', `non-author got HTTP ${legacyDel.status}`);
  const legacyPrivDel = await api('DELETE', `/workflows/notes/${legacyPrivate}`, { token: await OTHER() });
  violation('LEGACY_PRIVATE_NOT_FOUND', legacyPrivDel.status === 404, `non-author got HTTP ${legacyPrivDel.status} for a private historical note`);
});

// ── One policy on profile notes and their attachments ────────────────────────
secTest('P4-NOTE-PROFILE-PRIVATE-01', { area: 'profile-notes', sec: ['BD-30', 'BD-32'], title: 'profile notes: private notes and their attachments are hidden from non-authors; only the author or the tenant admin may edit or delete' }, async () => {
  const hr = await HR();
  const priv = await profileNote('CANDIDATE', P.PROFILE, 'p4 synthetic private profile note', true, hr);
  const shared = await profileNote('APPLICANT', P.PROFILE, 'p4 synthetic shared profile note', false, hr);
  assertOk(priv, 'create private'); assertOk(shared, 'create shared');
  const privId = payloadOf(priv).id; const sharedId = payloadOf(shared).id;
  const m = multipart({}, { field: 'file', name: 'p4-note.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4\n% p4 synthetic note attachment\n%%EOF\n') });
  const att = await api('POST', `/profile-notes/${privId}/attachments`, { token: hr, raw: m.raw, headers: m.headers });
  assertOk(att, 'attach to private note');
  const attId = payloadOf(att).id;

  const list = async (token) => listOf(await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${P.PROFILE}`, { token }));
  const otherList = await list(await OTHER());
  violation('PRIVATE_HIDDEN', !otherList.some((n) => n.id === privId), 'private note listed for a non-author');
  assert.ok(otherList.some((n) => n.id === sharedId), 'unified view lists APPLICANT and CANDIDATE notes of the person (positive control)');
  assert.equal(otherList.find((n) => n.id === sharedId)?.editable, false, 'editable flag false for a non-author');
  const file = await api('GET', `/profile-notes/attachments/${attId}/file`, { token: await OTHER() });
  violation('PRIVATE_ATTACHMENT_HIDDEN', file.status === 404, `non-author got HTTP ${file.status} for a private note's attachment`);
  const patchPriv = await api('PATCH', `/profile-notes/${privId}`, { token: await OTHER(), body: { text: 'x' } });
  violation('PRIVATE_NOT_FOUND', patchPriv.status === 404, `non-author PATCH private: HTTP ${patchPriv.status}`);
  const patchShared = await api('PATCH', `/profile-notes/${sharedId}`, { token: await OTHER(), body: { text: 'p4 synthetic overwrite' } });
  violation('AUTHOR_OR_ADMIN_EDIT', patchShared.status === 403 && codeOf(patchShared) === 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', `non-author PATCH: HTTP ${patchShared.status} ${codeOf(patchShared)}`);
  const delShared = await api('DELETE', `/profile-notes/${sharedId}`, { token: await OTHER() });
  violation('AUTHOR_OR_ADMIN_DELETE', delShared.status === 403, `non-author DELETE: HTTP ${delShared.status}`);
  assert.equal((await one(`SELECT text FROM profile_notes WHERE id = $1`, [sharedId])).text, 'p4 synthetic shared profile note', 'refused edit changed nothing');
  // The owning tenant's administrator sees and may edit the private note.
  const adminList = await list(await ADMIN());
  violation('ADMIN_SEES_PRIVATE', adminList.some((n) => n.id === privId), 'tenant admin does not see the private note');
  assertOk(await api('PATCH', `/profile-notes/${privId}`, { token: await ADMIN(), body: { priority: 'HIGH' } }), 'admin edits private note');
  // Tenant B's administrator is not an administrator of tenant A.
  const bAdmin = await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${P.PROFILE}`, { token: await tokenFor('U_B_SYSADMIN') });
  violation('NO_CROSS_TENANT_ADMIN', !containsId(bAdmin.body, privId), 'another tenant\'s admin reached the private note');
  // Attachments are soft-deleted (row kept, never listed or served again).
  const rmOther = await api('DELETE', `/profile-notes/attachments/${attId}`, { token: await OTHER() });
  violation('ATTACHMENT_RULE', rmOther.status === 404 || rmOther.status === 403, `non-author removed an attachment: HTTP ${rmOther.status}`);
  assertOk(await api('DELETE', `/profile-notes/attachments/${attId}`, { token: hr }), 'author removes attachment');
  const attRow = await one(`SELECT "deletedAt", "deletedById" FROM profile_note_attachments WHERE id = $1`, [attId]);
  violation('ATTACHMENT_SOFT_DELETE', attRow && attRow.deletedAt !== null && attRow.deletedById === ids.U_A_HR, 'attachment row removed or not attributed');
  const gone = await api('GET', `/profile-notes/attachments/${attId}/file`, { token: hr });
  violation('ATTACHMENT_NOT_SERVED', gone.status === 404, `removed attachment still served: HTTP ${gone.status}`);
  assert.ok(!(await list(hr)).find((n) => n.id === privId)?.attachments?.some((a) => a.id === attId), 'removed attachment still listed');
  // Author soft-deletes; the row stays with attribution.
  assertOk(await api('DELETE', `/profile-notes/${sharedId}`, { token: hr }), 'author deletes');
  const sRow = await one(`SELECT "deletedAt", "deletedById" FROM profile_notes WHERE id = $1`, [sharedId]);
  violation('NOTE_SOFT_DELETE', sRow && sRow.deletedAt !== null && sRow.deletedById === ids.U_A_HR, 'note row removed or not attributed');
});

// ── BD-33: Applicant → Candidate keeps the notes ────────────────────────────
secTest('P4-NOTE-LEAD-TO-CANDIDATE-01', { area: 'applicants', sec: ['BD-33'], title: 'notes written while a lead stay with the person after the lead becomes a candidate (ids, authors, privacy unchanged)' }, async () => {
  const hr = await HR();
  const a = await profileNote('APPLICANT', P.LEAD, 'p4 synthetic lead note', false, hr);
  const b = await profileNote('APPLICANT', P.LEAD, 'p4 synthetic lead private note', true, hr);
  assertOk(a, 'lead note'); assertOk(b, 'lead private note');
  const before = await q(`SELECT id, "ownerType", "ownerId", "createdById", "createdAt", "isPrivate" FROM profile_notes WHERE "ownerId" = $1 ORDER BY id`, [P.LEAD]);
  const conv = await api('POST', `/applicants/${P.LEAD}/convert-to-candidate`, { token: hr, body: {} });
  assertOk(conv, 'lead → candidate');
  const asCandidate = listOf(await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${P.LEAD}`, { token: hr }));
  violation('NOTES_PRESERVED', [payloadOf(a).id, payloadOf(b).id].every((id) => asCandidate.some((n) => n.id === id)), 'lead notes missing on the candidate profile');
  const after = await q(`SELECT id, "ownerType", "ownerId", "createdById", "createdAt", "isPrivate" FROM profile_notes WHERE "ownerId" = $1 ORDER BY id`, [P.LEAD]);
  violation('ROWS_UNCHANGED', JSON.stringify(after) === JSON.stringify(before), 'note rows changed on lead → candidate');
  const other = listOf(await api('GET', `/profile-notes?ownerType=CANDIDATE&ownerId=${P.LEAD}`, { token: await OTHER() }));
  violation('PRIVACY_PRESERVED', !other.some((n) => n.id === payloadOf(b).id), 'private lead note visible to a non-author after the conversion');
});

// ── Removing an assignment never destroys its historical stage notes ────────
secTest('P4-NOTE-ASSIGNMENT-REMOVE-01', { area: 'workflow', sec: ['BD-32'], title: 'removing a workflow assignment carries its historical stage notes into the unified store first; a note that cannot be carried blocks the removal' }, async () => {
  const hr = await HR();
  const authorless = await legacyNote('P4N_REM_NOAUTHOR', P.REMOVE.progress, { author: null });
  const n1 = await legacyNote('P4N_REM_1', P.REMOVE.progress, { isPrivate: true });
  const blocked = await api('DELETE', `/workflows/candidate/${P.REMOVE.cand}/assignments/${P.REMOVE.assignment}`, { token: hr });
  violation('BLOCKED_WHEN_UNCARRIABLE', blocked.status === 409 && codeOf(blocked) === 'WORKFLOW.ASSIGNMENT_HAS_UNMIGRATABLE_NOTES', `got HTTP ${blocked.status} ${codeOf(blocked)}`);
  violation('NOTHING_CHANGED', !!(await one(`SELECT 1 FROM candidate_workflow_assignments WHERE id = $1`, [P.REMOVE.assignment]))
    && !(await one(`SELECT 1 FROM profile_notes WHERE "sourceStageNoteId" = $1`, [n1])), 'the refused removal changed data');
  // No author is ever invented for the authorless note. TEST DATA ONLY: the
  // synthetic authorless row is moved to another synthetic assignment so the
  // carry-over path can be exercised on this one.
  await q(`UPDATE candidate_stage_notes SET "progressId" = $1 WHERE id = $2`, [P.VIEW.progress, authorless]);
  const src = await one(`SELECT content, "authorId", "createdAt", "isPrivate" FROM candidate_stage_notes WHERE id = $1`, [n1]);
  const ok = await api('DELETE', `/workflows/candidate/${P.REMOVE.cand}/assignments/${P.REMOVE.assignment}`, { token: hr });
  assertOk(ok, 'remove assignment');
  const copy = await one(`SELECT "ownerType", "ownerId", text, "createdById", "createdAt", "isPrivate", "tenantId", "workflowAssignmentId", "workflowStageName"
                            FROM profile_notes WHERE "sourceStageNoteId" = $1`, [n1]);
  violation('CARRIED', !!copy && copy.text === src.content && copy.createdById === src.authorId && String(copy.createdAt) === String(src.createdAt)
    && copy.isPrivate === src.isPrivate && copy.tenantId === ids.T_A && copy.workflowAssignmentId === P.REMOVE.assignment && !!copy.workflowStageName,
    'the stage note was not carried with content, author, time, privacy, tenant and stage');
  const all = payloadOf(await api('GET', `/workflows/candidate/${P.REMOVE.cand}/notes`, { token: hr })).notes ?? [];
  assert.ok(all.some((n) => n.text === src.content || n.content === src.content), 'the carried note is still listed for the candidate');
});
