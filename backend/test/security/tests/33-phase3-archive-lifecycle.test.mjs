// Phase 3 Package C — TW-008 (BD-23): view and restore archived documents.
//   Archive / restore through the existing lifecycle endpoints, for
//   employee, applicant (lead) and candidate documents; Active / Archived /
//   All views filtered server-side (totals and pagination consistent) on the
//   owner endpoint (profiles, Document Explorer) and in Documents &
//   Compliance; archived files still served to authorized callers only;
//   authorization and tenant isolation of restore; audit rows (actor, owner
//   tenant, document, operation, previous / new state, timestamp); expiry
//   counters exclude archived documents and re-count a restored one;
//   renewal-chain restores that would leave two active documents are
//   refused without touching the other document; concurrent lifecycle
//   operations leave one consistent state; nothing is physically destroyed.
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, containsId, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, docTypes, employee, applicant, document, rowOf, responseTotal, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const DAY = 86_400_000;
const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const t = await docTypes();
    P.TX = t.X;
    P.EA = await employee('P3A_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Arnost', lastName: 'Archivar' });
    P.LEAD = await applicant('P3A_LEAD', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Arnost', lastName: 'Archivlead' });
    P.CAND = await applicant('P3A_CAND', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Arnost', lastName: 'Archivcand' });
    // Every document reuses the stored object of fixture document D_C_NEWKEY
    // (a real private PDF), so preview / download can be exercised.
    const src = await rowOf('documents', ids.D_C_NEWKEY);
    need(src?.fileUrl, 'fixture document D_C_NEWKEY has no stored object');
    const doc = (label, owner, ownerType, extra = {}) => document(label, {
      tenant: 'A', ownerId: owner, ownerType, typeId: P.TX, status: 'VERIFIED',
      extra: { fileUrl: src.fileUrl, mimeType: src.mimeType, fileSize: src.fileSize, ...extra },
    });
    P.D_EMP = await doc('P3A_D_EMP', P.EA, 'EMPLOYEE');
    P.D_EMP2 = await doc('P3A_D_EMP2', P.EA, 'EMPLOYEE');
    P.D_EMP3 = await doc('P3A_D_EMP3', P.EA, 'EMPLOYEE');
    P.D_LEAD = await doc('P3A_D_LEAD', P.LEAD, 'APPLICANT');
    P.D_CAND = await doc('P3A_D_CAND', P.CAND, 'APPLICANT');
    P.D_EXPIRED = await document('P3A_D_EXPIRED', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX, status: 'VERIFIED', expiryDate: new Date(Date.now() - 20 * DAY) });
    P.D_DELETED = await document('P3A_D_DELETED', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX, extra: { deletedAt: new Date(Date.now() - DAY) } });
    // Renewal chain: ORIG (archived by the renewal) → RENEWAL (active).
    P.D_ORIG = await document('P3A_D_ORIG', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX, status: 'VERIFIED', extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.D_RENEWAL = await document('P3A_D_RENEWAL', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX, extra: { renewedFromId: P.D_ORIG } });
    P.D_RACE = await document('P3A_D_RACE', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX });
    P.D_RACE2 = await document('P3A_D_RACE2', { tenant: 'A', ownerId: P.EA, ownerType: 'EMPLOYEE', typeId: P.TX, extra: { archivedAt: new Date(Date.now() - DAY) } });
    return P;
  })();
  return seeded;
}
before(seed);

const HR = () => tokenFor('U_A_HR');
const archive = async (id, tok) => api('POST', `/documents/${id}/archive`, { token: tok ?? await HR() });
const restore = async (id, tok) => api('POST', `/documents/${id}/unarchive`, { token: tok ?? await HR() });
const audits = (id, action) => q(`SELECT "userId", "tenantId", changes, "createdAt" FROM audit_logs WHERE "entityId" = $1 AND action = $2 ORDER BY "createdAt"`, [id, action]);
const snapshot = async (id) => {
  const d = await rowOf('documents', id);
  return { id: d.id, entityType: d.entityType, entityId: d.entityId, tenantId: d.tenantId, fileUrl: d.fileUrl, status: d.status,
    verifiedById: d.verifiedById, verifiedAt: d.verifiedAt?.toISOString() ?? null, documentNumber: d.documentNumber, name: d.name,
    expiryDate: d.expiryDate?.toISOString() ?? null, documentTypeId: d.documentTypeId, renewedFromId: d.renewedFromId, deletedAt: d.deletedAt };
};

secTest('P3-ARCH-OWNERS-01', { area: 'documents', sec: ['TW-008'], title: 'employee, lead and candidate documents can be archived and restored; identity, owner, verification and metadata are preserved' }, async () => {
  for (const id of [P.D_EMP, P.D_LEAD, P.D_CAND]) {
    const before = await snapshot(id);
    assertOk(await archive(id), `archive ${id}`);
    const a = await rowOf('documents', id);
    violation('ARCHIVED', !!a.archivedAt && a.archivedBy === ids.U_A_HR, 'archive state or actor not recorded');
    violation('PRESERVED', JSON.stringify(await snapshot(id)) === JSON.stringify(before), 'archiving changed identity, owner, verification or metadata');
    assertOk(await restore(id), `restore ${id}`);
    const r = await rowOf('documents', id);
    violation('RESTORED', r.archivedAt === null && r.archivedBy === null, 'restore did not clear the archive state');
    violation('PRESERVED', JSON.stringify(await snapshot(id)) === JSON.stringify(before), 'restore changed identity, owner, verification or metadata');
  }
});

secTest('P3-ARCH-VIEWS-01', { area: 'documents', sec: ['TW-008'], title: 'Active / Archived / All views are server-side with consistent totals and pagination (owner endpoint and D&C)' }, async () => {
  const tok = await HR();
  assertOk(await archive(P.D_EMP2), 'archive D_EMP2');
  const ownerView = async (view, extra = '') => api('GET', `/documents/entity/EMPLOYEE/${P.EA}?limit=100${view ? `&archived=${view}` : ''}${extra}`, { token: tok });
  const active = await ownerView(null);
  const archived = await ownerView('archived');
  const all = await ownerView('all');
  const [la, lr, ll] = [listOf(active), listOf(archived), listOf(all)];
  violation('VIEW_ACTIVE', la.every((d) => !d.archivedAt) && containsId(la, P.D_EMP) && !containsId(la, P.D_EMP2), 'active view contains archived documents');
  violation('VIEW_ARCHIVED', lr.length > 0 && lr.every((d) => d.archivedAt) && containsId(lr, P.D_EMP2) && containsId(lr, P.D_ORIG), 'archived view wrong');
  violation('VIEW_ALL', containsId(ll, P.D_EMP) && containsId(ll, P.D_EMP2), 'all view incomplete');
  violation('VIEW_TOTALS', responseTotal(all) === responseTotal(active) + responseTotal(archived) && responseTotal(archived) === lr.length,
    `totals inconsistent: active ${responseTotal(active)}, archived ${responseTotal(archived)}, all ${responseTotal(all)}`);
  violation('NO_DELETED', !containsId(ll, P.D_DELETED), 'a soft-deleted document appears in the all view');
  // Pagination over the archived view: pages partition the filtered set.
  const total = responseTotal(archived);
  const seen = new Set();
  for (let page = 1; page <= total; page++) {
    const r = await api('GET', `/documents/entity/EMPLOYEE/${P.EA}?archived=archived&limit=1&page=${page}`, { token: tok });
    for (const d of listOf(r)) { violation('PAGE_FILTERED', !!d.archivedAt, 'an active document leaked into an archived page'); seen.add(d.id); }
    violation('PAGE_TOTAL', responseTotal(r) === total, 'page total differs from the view total');
  }
  violation('PAGE_PARTITION', seen.size === total, `pages returned ${seen.size} distinct documents for a total of ${total}`);
  // D&C keeps search and the archive view together.
  const dc = (view) => api('GET', `/documents?entityType=EMPLOYEE&entityId=${P.EA}&limit=100${view ? `&archived=${view}` : ''}`, { token: tok });
  const [dA, dR, dL] = [await dc(null), await dc('archived'), await dc('all')];
  violation('DC_VIEWS', !containsId(listOf(dA), P.D_EMP2) && containsId(listOf(dR), P.D_EMP2) && containsId(listOf(dL), P.D_EMP2) && containsId(listOf(dL), P.D_EMP),
    'D&C archive views wrong');
  violation('DC_TOTALS', responseTotal(dL) === responseTotal(dA) + responseTotal(dR), 'D&C totals inconsistent');
  const search = await api('GET', `/documents?search=${encodeURIComponent('P2DOC P3A_D_EMP2')}&archived=archived&limit=20`, { token: tok });
  violation('DC_SEARCH', containsId(listOf(search), P.D_EMP2), 'search within the archived view does not find the archived document');
  const searchActive = await api('GET', `/documents?search=${encodeURIComponent('P2DOC P3A_D_EMP2')}&limit=20`, { token: tok });
  violation('DC_SEARCH', !containsId(listOf(searchActive), P.D_EMP2), 'search in the active view returns an archived document');
});

secTest('P3-ARCH-PREVIEW-01', { area: 'documents', sec: ['TW-008'], title: 'an archived document stays viewable, previewable and downloadable for authorized callers only' }, async () => {
  need((await rowOf('documents', P.D_EMP2)).archivedAt, 'P3-ARCH-VIEWS-01 did not archive D_EMP2');
  const tok = await HR();
  assertOk(await api('GET', `/documents/${P.D_EMP2}`, { token: tok }), 'detail of an archived document');
  const f = await api('GET', `/documents/${P.D_EMP2}/file`, { token: tok });
  assertOk(f, 'preview of an archived document');
  assertOk(await api('GET', `/documents/${P.D_EMP2}/file?download=1`, { token: tok }), 'download of an archived document');
  const foreign = await api('GET', `/documents/${P.D_EMP2}/file`, { token: await tokenFor('U_B_HR') });
  violation('ARCHIVED_FILE_CROSS_TENANT', foreign.status === 403 || foreign.status === 404, `tenant-B caller got HTTP ${foreign.status}`);
  const anon = await api('GET', `/documents/${P.D_EMP2}/file`, {});
  violation('ARCHIVED_FILE_UNAUTHENTICATED', anon.status === 401, `unauthenticated caller got HTTP ${anon.status}`);
});

secTest('P3-ARCH-AUTHZ-01', { area: 'documents', sec: ['TW-008'], title: 'archive and restore require document update authority in the owner tenant' }, async () => {
  need((await rowOf('documents', P.D_EMP2)).archivedAt, 'P3-ARCH-VIEWS-01 did not archive D_EMP2');
  const before = await audits(P.D_EMP2, 'UNARCHIVE_DOCUMENT');
  for (const label of ['U_A_READONLY', 'U_A_EMPREADER', 'U_A_ATTCLERK']) {
    const r = await restore(P.D_EMP2, await tokenFor(label));
    violation('RESTORE_REQUIRES_UPDATE', r.status === 403 || r.status === 404, `${label} restored with HTTP ${r.status}`);
    const a = await archive(P.D_EMP3, await tokenFor(label));
    violation('ARCHIVE_REQUIRES_UPDATE', a.status === 403 || a.status === 404, `${label} archived with HTTP ${a.status}`);
  }
  for (const label of ['U_B_HR', 'U_B_SYSADMIN']) {
    const r = await restore(P.D_EMP2, await tokenFor(label));
    violation('RESTORE_CROSS_TENANT', r.status === 403 || r.status === 404, `${label} restored a tenant-A document with HTTP ${r.status}`);
    const a = await archive(P.D_EMP3, await tokenFor(label));
    violation('ARCHIVE_CROSS_TENANT', a.status === 403 || a.status === 404, `${label} archived a tenant-A document with HTTP ${a.status}`);
  }
  violation('STATE_UNCHANGED', !!(await rowOf('documents', P.D_EMP2)).archivedAt && !(await rowOf('documents', P.D_EMP3)).archivedAt, 'a refused call changed the archive state');
  violation('NO_AUDIT_ON_REFUSAL', (await audits(P.D_EMP2, 'UNARCHIVE_DOCUMENT')).length === before.length, 'a refused restore wrote an audit row');
  // Deleted documents are not archive-managed (recycle bin is separate).
  const del = await archive(P.D_DELETED);
  violation('DELETED_NOT_ARCHIVABLE', del.status === 404, `archiving a deleted document returned HTTP ${del.status}`);
  violation('DELETED_UNCHANGED', !(await rowOf('documents', P.D_DELETED)).archivedAt, 'a deleted document was archived');
  // Compliance Officer (allowed by the existing policy) can restore.
  assertOk(await restore(P.D_EMP2, await tokenFor('U_A_COMPLIANCE')), 'compliance officer restore');
});

secTest('P3-ARCH-AUDIT-01', { area: 'documents', sec: ['TW-008'], title: 'archive and restore are audited with actor, owner tenant, document, operation, previous and new state, timestamp' }, async () => {
  const t0 = Date.now() - 1000;
  assertOk(await archive(P.D_EMP3), 'archive D_EMP3');
  assertOk(await restore(P.D_EMP3, await tokenFor('U_A_COMPLIANCE')), 'restore D_EMP3');
  const [arc] = (await audits(P.D_EMP3, 'ARCHIVE_DOCUMENT')).slice(-1);
  const [res] = (await audits(P.D_EMP3, 'UNARCHIVE_DOCUMENT')).slice(-1);
  for (const [row, op, actor, prevArchived, nextArchived] of [[arc, 'ARCHIVE', ids.U_A_HR, false, true], [res, 'UNARCHIVE', ids.U_A_COMPLIANCE, true, false]]) {
    violation('AUDIT_PRESENT', !!row, `${op} audit row missing`);
    violation('AUDIT_ACTOR', row.userId === actor, `${op} audit actor wrong`);
    violation('AUDIT_TENANT', row.tenantId === ids.T_A, `${op} audit tenant is not the owner tenant`);
    violation('AUDIT_OPERATION', row.changes?.operation === op, `${op} audit operation missing`);
    violation('AUDIT_STATES', row.changes?.previousState?.archived === prevArchived && row.changes?.newState?.archived === nextArchived, `${op} audit states wrong`, row.changes);
    violation('AUDIT_TIME', new Date(row.createdAt).getTime() >= t0 && !!row.changes?.at, `${op} audit timestamp missing`);
  }
  violation('AUDIT_STATES', res.changes.previousState.archivedAt === arc.changes.newState.archivedAt && res.changes.previousState.archivedBy === ids.U_A_HR, 'restore audit does not record the archived state it replaced');
  // A no-op (already active) writes no audit row.
  const n = (await audits(P.D_EMP3, 'UNARCHIVE_DOCUMENT')).length;
  const noop = await restore(P.D_EMP3);
  assertOk(noop, 'restore of an active document');
  violation('NOOP_NOT_AUDITED', (await audits(P.D_EMP3, 'UNARCHIVE_DOCUMENT')).length === n && payloadOf(noop)?.changed === false, 'a no-op restore was audited or reported as a change');
});

secTest('P3-ARCH-EXPIRY-01', { area: 'documents', sec: ['TW-008'], title: 'archived documents are excluded from expiry counters; a restored document is counted again under the shared rule' }, async () => {
  const tok = await HR();
  const counters = async () => payloadOf(await api('GET', '/documents/counters', { token: tok }));
  const kpis = async () => payloadOf(await api('GET', `/documents/kpis?entityType=EMPLOYEE&entityId=${P.EA}`, { token: tok }));
  const expiredOf = (k) => k?.expired ?? k?.counters?.expired ?? k?.data?.expired;
  const c0 = await counters();
  const k0 = await kpis();
  need(typeof expiredOf(k0) === 'number', `kpis response has no expired count: ${JSON.stringify(k0)}`);
  violation('EXPIRED_COUNTED', (c0?.expiredDocuments ?? []).some((d) => d.id === P.D_EXPIRED), 'the active expired document is not in the expiry overview');
  assertOk(await archive(P.D_EXPIRED), 'archive expired');
  const c1 = await counters();
  violation('ARCHIVED_EXCLUDED', c1.counters.expired === c0.counters.expired - 1 && c1.counters.total === c0.counters.total - 1, `expired ${c0.counters.expired}→${c1.counters.expired}, total ${c0.counters.total}→${c1.counters.total}`);
  violation('ARCHIVED_EXCLUDED', !(c1.expiredDocuments ?? []).some((d) => d.id === P.D_EXPIRED), 'archived document still in the expiry overview');
  violation('ARCHIVED_EXCLUDED', expiredOf(await kpis()) === expiredOf(k0) - 1, 'archived document still counted in the owner KPIs');
  assertOk(await restore(P.D_EXPIRED), 'restore expired');
  const c2 = await counters();
  violation('RESTORED_REEVALUATED', c2.counters.expired === c0.counters.expired && (c2.expiredDocuments ?? []).some((d) => d.id === P.D_EXPIRED), 'restored expired document not counted as expired again');
  violation('RESTORED_REEVALUATED', expiredOf(await kpis()) === expiredOf(k0), 'restored document not counted as expired in the owner KPIs');
});

secTest('P3-ARCH-RENEWAL-01', { area: 'documents', sec: ['TW-008'], title: 'an ambiguous renewal-chain restore is refused and the other document is never changed' }, async () => {
  const renewalBefore = await snapshot(P.D_RENEWAL);
  const r = await restore(P.D_ORIG);
  violation('CHAIN_REFUSED', r.status === 409 && codeOf(r) === 'DOCUMENT.RESTORE_SUPERSEDED', `restore of a superseded original returned HTTP ${r.status} ${codeOf(r)}`);
  violation('CHAIN_UNCHANGED', !!(await rowOf('documents', P.D_ORIG)).archivedAt, 'the original was restored');
  violation('SUCCESSOR_UNTOUCHED', JSON.stringify(await snapshot(P.D_RENEWAL)) === JSON.stringify(renewalBefore) && !(await rowOf('documents', P.D_RENEWAL)).archivedAt, 'the renewal was changed');
  violation('NO_AUDIT_ON_REFUSAL', (await audits(P.D_ORIG, 'UNARCHIVE_DOCUMENT')).length === 0, 'refused restore audited');
  // The operator archives the renewal first; then the original can be restored.
  assertOk(await archive(P.D_RENEWAL), 'archive renewal');
  assertOk(await restore(P.D_ORIG), 'restore original once the renewal is archived');
  violation('NO_AUTO_REACTIVATION', !!(await rowOf('documents', P.D_RENEWAL)).archivedAt, 'restoring the original reactivated or changed the renewal');
  // Now the original is active: restoring the renewal would again be ambiguous.
  const back = await restore(P.D_RENEWAL);
  violation('CHAIN_REFUSED', back.status === 409 && codeOf(back) === 'DOCUMENT.RESTORE_SUPERSEDED', `restore of the renewal next to an active original returned HTTP ${back.status}`);
  violation('NO_AUTO_REARCHIVE', !(await rowOf('documents', P.D_ORIG)).archivedAt, 'the original was re-archived automatically');
});

secTest('P3-ARCH-CONCURRENT-01', { area: 'documents', sec: ['TW-008'], title: 'concurrent lifecycle operations leave one consistent state and one audit row per change' }, async () => {
  const tok = await HR();
  const a1 = audits(P.D_RACE, 'ARCHIVE_DOCUMENT');
  const before = (await a1).length;
  const rs = await Promise.all([archive(P.D_RACE, tok), archive(P.D_RACE, tok), archive(P.D_RACE, tok)]);
  violation('RACE_OK', rs.every((r) => r.status === 200), `statuses ${rs.map((r) => r.status)}`);
  violation('RACE_ONE_CHANGE', rs.filter((r) => payloadOf(r)?.changed === true).length === 1, 'not exactly one concurrent archive reported a change');
  violation('RACE_ONE_AUDIT', (await audits(P.D_RACE, 'ARCHIVE_DOCUMENT')).length === before + 1, 'concurrent archives wrote more than one audit row');
  // Restore and soft delete racing: the result is either restored-then-deleted
  // or deleted (restore 404); never a live document with a stale state.
  const admin = await tokenFor('U_A_SYSADMIN');
  const [res, del] = await Promise.all([restore(P.D_RACE2, tok), api('DELETE', `/documents/${P.D_RACE2}`, { token: admin })]);
  assertOk(del, 'soft delete');
  violation('RACE_DELETE', res.status === 200 || res.status === 404, `restore during delete returned HTTP ${res.status}`);
  const row = await rowOf('documents', P.D_RACE2);
  violation('RACE_STATE', !!row.deletedAt, 'the document is not deleted');
  const unarchAudits = (await audits(P.D_RACE2, 'UNARCHIVE_DOCUMENT')).length;
  violation('RACE_AUDIT_MATCHES', (row.archivedAt === null) === (unarchAudits === 1), 'archive state and restore audit disagree');
});

secTest('P3-ARCH-NO-DESTROY-01', { area: 'documents', sec: ['TW-008'], title: 'archive, restore and soft delete never destroy the stored object' }, async () => {
  const tok = await HR();
  for (const id of [P.D_EMP, P.D_LEAD, P.D_CAND, P.D_EMP2]) {
    const d = await rowOf('documents', id);
    violation('ROW_KEPT', !!d && d.fileUrl, `document ${id} lost its stored object reference`);
    const f = await api('GET', `/documents/${id}/file`, { token: tok });
    violation('OBJECT_KEPT', f.status === 200, `stored object of ${id} no longer served (HTTP ${f.status})`);
  }
  // The soft-deleted race document still exists as a row (recycle bin) with its object reference.
  const deleted = await rowOf('documents', P.D_RACE2);
  violation('SOFT_DELETE_KEEPS_ROW', !!deleted?.deletedAt && !!deleted.fileUrl, 'soft delete removed the row or its object reference');
});
