// Phase 1.2 Package B7 (REV-035) — profile notes and their attachments.
//
// One rule for notes AND attachments (the attachment rule is never weaker
// than the note rule):
//   * capability: the owner module's `:read` to read, `:update` for every
//     write (create, edit, delete, attachment upload / removal) — the rule
//     the profile pages already apply before offering the note editor;
//   * tenant scope: the owning employee / applicant must be in the caller's
//     selected tenant (a NULL tenant no longer makes a profile reachable);
//   * lifecycle: writes are conditional on the note being live.
// No author or privacy rule is introduced (BD-32 pending). Pilot OFF.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, containsId, multipart } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const HR = () => tokenFor('U_A_HR');
const PARALLEL = 8;
const pdf = (tag) => Buffer.from(`%PDF-1.4\n% secfix ${tag}\n%%EOF\n`);
const upload = (noteId, token, tag) => {
  const m = multipart({}, { field: 'file', name: `secfix-${tag}.pdf`, type: 'application/pdf', content: pdf(tag) });
  return api('POST', `/profile-notes/${noteId}/attachments`, { token, raw: m.raw, headers: m.headers });
};
const idOf = (r) => r.body?.data?.id ?? r.body?.id;
async function newNote(text) {
  const r = await api('POST', '/profile-notes', { token: await HR(), body: { ownerType: 'EMPLOYEE', ownerId: ids.E_A1, text } });
  assertOk(r, 'HR creates an own-tenant note (positive control)');
  const id = idOf(r);
  need(typeof id === 'string' && id.length > 0, 'created note id missing from the response');
  return id;
}

secTest('PN-WRITE-SAME-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'HR Manager creates, edits, attaches, downloads and deletes an own-tenant profile note' }, async () => {
  const tok = await HR();
  const id = await newNote('secfix pn write same');
  const row = await one(`SELECT "tenantId" FROM profile_notes WHERE id = $1`, [id]);
  violation('TENANT_STAMPED', row?.tenantId === ids.T_A, `new note stamped ${row?.tenantId ?? 'NULL'}, expected the owner's tenant`);
  assertOk(await api('PATCH', `/profile-notes/${id}`, { token: tok, body: { text: 'secfix pn write same (edited)' } }), 'HR edits own-tenant note');
  const a = await upload(id, tok, 'pn-write-same');
  assertOk(a, 'HR attaches a file');
  const attId = idOf(a);
  need(typeof attId === 'string', 'attachment id missing');
  assertOk(await api('GET', `/profile-notes/attachments/${attId}/file`, { token: tok }), 'HR downloads the attachment');
  assertOk(await api('DELETE', `/profile-notes/attachments/${attId}`, { token: tok }), 'HR removes the attachment');
  assertOk(await api('DELETE', `/profile-notes/${id}`, { token: tok }), 'HR deletes the note');
  const l = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`, { token: tok });
  assertOk(l, 'list after delete');
  assert.ok(!containsId(l.body, id), 'a deleted note is not listed');
});

secTest('PN-READONLY-ATTACH-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'a "Read Only" user can download but not add or remove note attachments' }, async () => {
  const tok = await tokenFor('U_A_READONLY');
  need(!!(await one(`SELECT id FROM profile_note_attachments WHERE id = $1`, [ids.PNA_C_A])), 'PNA_C_A missing');
  const g = await api('GET', `/profile-notes/attachments/${ids.PNA_C_A}/file`, { token: tok });
  assertOk(g, 'Read Only downloads an own-tenant attachment (positive control)');
  const before = (await q(`SELECT count(*)::int n FROM profile_note_attachments WHERE "noteId" = $1`, [ids.PN_A1]))[0].n;
  const u = await upload(ids.PN_A1, tok, 'pn-readonly');
  const after1 = (await q(`SELECT count(*)::int n FROM profile_note_attachments WHERE "noteId" = $1`, [ids.PN_A1]))[0].n;
  noForeignWrite(after1 - before, u.status, 'Read Only added a note attachment', 'READ_ONLY_NO_WRITE');
  assertDenied(u, 'Read Only POST attachment', 'READ_ONLY_NO_WRITE');
  const d = await api('DELETE', `/profile-notes/attachments/${ids.PNA_C_A}`, { token: tok });
  violation('READ_ONLY_NO_WRITE', !!(await one(`SELECT id FROM profile_note_attachments WHERE id = $1`, [ids.PNA_C_A])), `Read Only removed attachment PNA_C_A (HTTP ${d.status})`);
  assertDenied(d, 'Read Only DELETE attachment', 'READ_ONLY_NO_WRITE');
});

secTest('PN-NULL-OWNER-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'notes of a NULL-tenant employee are not reachable from a tenant session' }, async () => {
  const tok = await HR();
  need(!!(await one(`SELECT id FROM profile_notes WHERE id = $1`, [ids.PN_NULL])), 'PN_NULL missing');
  const l = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_NULL}`, { token: tok });
  assertDenied(l, 'GET notes of the NULL-tenant employee');
  noForeignData(l, ['PN_NULL'], 'GET /profile-notes (NULL-tenant owner)');
  const c = await api('POST', '/profile-notes', { token: tok, body: { ownerType: 'EMPLOYEE', ownerId: ids.E_NULL, text: 'secfix null-owner note' } });
  const n = (await q(`SELECT count(*)::int n FROM profile_notes WHERE text = 'secfix null-owner note'`))[0].n;
  noForeignWrite(n, c.status, 'note created on the NULL-tenant employee');
  const before = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_NULL]);
  const u = await api('PATCH', `/profile-notes/${ids.PN_NULL}`, { token: tok, body: { text: 'secfix null-owner edit' } });
  const d = await api('DELETE', `/profile-notes/${ids.PN_NULL}`, { token: tok });
  rowUnchanged(before, await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_NULL]), `${u.status}/${d.status}`, 'PN_NULL');
});

secTest('PN-DELETED-NOTE-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'a deleted note and its attachments cannot be edited, re-deleted, extended, removed or downloaded' }, async () => {
  const tok = await HR();
  const id = await newNote('secfix pn deleted');
  const a = await upload(id, tok, 'pn-deleted');
  assertOk(a, 'attach before delete');
  const attId = idOf(a);
  need(typeof attId === 'string', 'attachment id missing');
  assertOk(await api('DELETE', `/profile-notes/${id}`, { token: tok }), 'delete the note');
  const before = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [id]);
  const u = await api('PATCH', `/profile-notes/${id}`, { token: tok, body: { text: 'secfix edit after delete' } });
  const d2 = await api('DELETE', `/profile-notes/${id}`, { token: tok });
  rowUnchanged(before, await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [id]), `${u.status}/${d2.status}`, 'deleted note', 'DELETED_NOTE_IMMUTABLE');
  violation('DELETED_NOTE_IMMUTABLE', u.status === 404 && d2.status === 404, `edit / second delete of a deleted note: HTTP ${u.status} / ${d2.status}, expected 404 / 404`);
  const cBefore = (await q(`SELECT count(*)::int n FROM profile_note_attachments WHERE "noteId" = $1`, [id]))[0].n;
  const up = await upload(id, tok, 'pn-deleted-2');
  const cAfter = (await q(`SELECT count(*)::int n FROM profile_note_attachments WHERE "noteId" = $1`, [id]))[0].n;
  violation('DELETED_NOTE_IMMUTABLE', cAfter === cBefore && up.status === 404, `attachment added to a deleted note: HTTP ${up.status}, rows ${cBefore} → ${cAfter}`);
  const ra = await api('DELETE', `/profile-notes/attachments/${attId}`, { token: tok });
  violation('DELETED_NOTE_IMMUTABLE', !!(await one(`SELECT id FROM profile_note_attachments WHERE id = $1`, [attId])) && ra.status === 404, `attachment of a deleted note removed: HTTP ${ra.status}`);
  assertDenied(await api('GET', `/profile-notes/attachments/${attId}/file`, { token: tok }), 'download an attachment of a deleted note');
});

secTest('PN-CONC-DELETE-01', { area: 'profile-notes', sec: ['SEC-19'], title: `${PARALLEL} parallel deletes of one note: exactly one succeeds` }, async () => {
  const tok = await HR();
  const id = await newNote('secfix pn concurrent delete');
  const rs = await Promise.all(Array.from({ length: PARALLEL }, () => api('DELETE', `/profile-notes/${id}`, { token: tok })));
  const ok = rs.filter((r) => r.status >= 200 && r.status < 300).length;
  const nf = rs.filter((r) => r.status === 404).length;
  const row = await one(`SELECT "deletedAt" FROM profile_notes WHERE id = $1`, [id]);
  violation('SINGLE_EFFECT', ok === 1 && nf === PARALLEL - 1 && row?.deletedAt, `parallel deletes: ${ok} accepted, ${nf} × 404, statuses ${rs.map((r) => r.status).join(',')}; deleted: ${!!row?.deletedAt}`);
});
