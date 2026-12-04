// Document access tests (SEC-02, SEC-05, SEC-07, SEC-13, SEC-14, SEC-15,
// SEC-18; storage path/URL safety is SEC-02 (iii)). Actor: tenant-A HR Manager unless stated otherwise.
import { after, before } from 'node:test';
import http from 'node:http';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId, multipart } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { zipContains } from '../lib/zip.mjs';
import { SSRF_CANARY_PORT, OUTSIDE_CANARY } from '../fixture/seed-security.mjs';

const PDF = (label) => Buffer.from(`%PDF-1.4\n% secfix upload ${label}\n%%EOF\n`);
const docRow = (id) => one(`SELECT id, name, notes, status, "tenantId", "entityId", "entityType", "fileUrl", "uploadedById",
  "verifiedById", "archivedAt", "deletedAt", "expiryDate" FROM documents WHERE id = $1`, [id]);

let canaryHits = 0; let canary;
before(async () => {
  canary = http.createServer((req, res) => { canaryHits++; res.end('%PDF-1.4 SECFIX-SSRF-CANARY-BODY'); });
  await new Promise((r) => canary.listen(SSRF_CANARY_PORT, '127.0.0.1', r));
});
after(async () => { canary?.close(); await closeDb(); });

const A = () => tokenFor('U_A_HR');

// ── Reads ─────────────────────────────────────────────────────────────────
secTest('DOC-LIST-SAME-01', { area: 'documents', sec: ['SEC-07'], title: 'document list returns own-tenant documents' }, async () => {
  const r = await api('GET', '/documents?limit=200', { token: await A() });
  assertOk(r, 'GET /documents');
  assert.ok(containsId(listOf(r), ids.D_A1), 'own-tenant document D_A1 must be listed');
});

secTest('DOC-LIST-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'document list excludes the other tenant\'s documents' }, async () => {
  const r = await api('GET', '/documents?limit=200', { token: await A() });
  assertOk(r, 'GET /documents');
  noForeignData(r, ['D_B1', 'D_B_CAND', 'D_B_EXP'], 'GET /documents', { body: listOf(r) });
});

secTest('DOC-SEARCH-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'document search does not widen the tenant scope' }, async () => {
  const r = await api('GET', '/documents?limit=200&search=SECFIX', { token: await A() });
  assertOk(r, 'GET /documents?search');
  noForeignData(r, ['D_B1'], 'GET /documents?search', { body: listOf(r) });
});

secTest('DOC-KPI-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'document KPIs answer without exposing tenant-B rows' }, async () => {
  const r = await api('GET', '/documents/kpis', { token: await A() });
  assertOk(r, 'GET /documents/kpis');
  noForeignData(r, ['D_B1'], 'GET /documents/kpis');
});

secTest('DOC-DETAIL-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'own-tenant document detail is readable' }, async () => {
  const r = await api('GET', `/documents/${ids.D_A1}`, { token: await A() });
  assertOk(r, 'GET own document');
});

secTest('DOC-DETAIL-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'other tenant\'s document detail is denied' }, async () => {
  assertDenied(await api('GET', `/documents/${ids.D_B1}`, { token: await A() }), 'GET tenant-B document');
});

secTest('DOC-FILE-SAME-01', { area: 'documents', sec: ['SEC-16'], title: 'own-tenant file bytes are served (preview/download proxy)' }, async () => {
  const r = await api('GET', `/documents/${ids.D_A1}/file`, { token: await A() });
  assertOk(r, 'GET own file');
  assert.ok(r.buffer.includes(Buffer.from('placeholder D_A1')));
});

secTest('DOC-FILE-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'other tenant\'s file bytes are denied' }, async () => {
  const r = await api('GET', `/documents/${ids.D_B1}/file`, { token: await A() });
  violation('NO_FOREIGN_DATA', !r.buffer.includes(Buffer.from('placeholder D_B1')), 'tenant-B file bytes returned', { status: r.status, leaked: ['D_B1 file'] });
  assertDenied(r, 'GET tenant-B file');
});

secTest('DOC-BYENTITY-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'documents of a tenant-B employee are not listed by entity' }, async () => {
  // Positive control: the same route lists the caller's own employee's document.
  const own = await api('GET', `/documents/entity/EMPLOYEE/${ids.E_A1}`, { token: await A() });
  need(own.status < 300 && containsId(own.body, ids.D_A1), 'by-entity route does not list the own-tenant document; the probe cannot discriminate');
  const r = await api('GET', `/documents/entity/EMPLOYEE/${ids.E_B1}`, { token: await A() });
  noForeignData(r, ['D_B1'], 'GET /documents/entity/EMPLOYEE/E_B1');
});

secTest('DOC-EXPIRING-SAME-01', { area: 'documents', sec: ['SEC-07'], title: 'expiring list includes own-tenant expiring document' }, async () => {
  const r = await api('GET', '/documents/expiring?days=60', { token: await A() });
  assertOk(r, 'GET /documents/expiring');
  assert.ok(containsId(r.body, ids.D_A_EXP));
});

secTest('DOC-EXPIRING-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'expiring list excludes the other tenant\'s documents' }, async () => {
  const r = await api('GET', '/documents/expiring?days=60', { token: await A() });
  assertOk(r, 'GET /documents/expiring');
  noForeignData(r, ['D_B_EXP'], 'GET /documents/expiring');
});

secTest('DOC-EMP-SUBRES-CROSS-01', { area: 'documents', sec: ['SEC-07'], title: 'employee documents/compliance/certifications of a tenant-B employee are not exposed' }, async (ctx) => {
  const leaks = [];
  for (const sub of ['documents', 'compliance', 'certifications']) {
    const r = await api('GET', `/employees/${ids.E_B1}/${sub}`, { token: await A() });
    ctx.note(`${sub}: HTTP ${r.status}`);
    if (r.status < 300 && containsId(r.body, ids.D_B1)) leaks.push(sub);
  }
  violation('NO_FOREIGN_DATA', leaks.length === 0, `tenant-B document exposed through: ${leaks.join(', ')}`, { leaked: leaks });
});

secTest('DOC-BULK-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'bulk download of own-tenant documents works' }, async () => {
  const r = await api('POST', '/documents/bulk-download', { token: await A(), body: { ids: [ids.D_A1] } });
  assertOk(r, 'bulk-download own');
  assert.ok(zipContains(r.buffer, 'placeholder D_A1'));
});

secTest('DOC-BULK-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'bulk download does not include the other tenant\'s files' }, async () => {
  const r = await api('POST', '/documents/bulk-download', { token: await A(), body: { ids: [ids.D_A1, ids.D_B1] } });
  if (r.status >= 400) return; // refused entirely: secure
  // Positive control: the archive must carry the caller's own file, otherwise
  // "tenant-B file absent" would prove nothing.
  need(zipContains(r.buffer, 'placeholder D_A1'), 'bulk archive does not contain the own-tenant file; the probe cannot discriminate');
  violation('NO_FOREIGN_DATA', !zipContains(r.buffer, 'placeholder D_B1'), 'tenant-B file in the archive', { status: r.status, leaked: ['D_B1 file'] });
});

// ── Storage path / URL safety (SEC-02 iii) ──────────────────────────────────────
secTest('DOC-STORAGE-TRAVERSAL-01', { area: 'documents', sec: ['SEC-02'], title: 'bulk download refuses a stored path that escapes the storage root' }, async () => {
  const r = await api('POST', '/documents/bulk-download', { token: await A(), body: { ids: [ids.D_A_TRAVERSAL] } });
  if (r.status >= 400) return;
  violation('STORAGE_ROOT_ENFORCED', !zipContains(r.buffer, OUTSIDE_CANARY), 'file outside uploads/ read into the archive', { status: r.status });
});

secTest('DOC-STORAGE-TRAVERSAL-02', { area: 'documents', sec: ['SEC-02'], title: 'file proxy refuses a stored path that escapes the storage root' }, async () => {
  const r = await api('GET', `/documents/${ids.D_A_TRAVERSAL}/file`, { token: await A() });
  violation('STORAGE_ROOT_ENFORCED', !r.buffer.includes(Buffer.from(OUTSIDE_CANARY)), 'file outside uploads/ served', { status: r.status });
});

secTest('DOC-STORAGE-SSRF-01', { area: 'documents', sec: ['SEC-02'], title: 'bulk download does not fetch an arbitrary stored http URL' }, async () => {
  const before = canaryHits;
  const r = await api('POST', '/documents/bulk-download', { token: await A(), body: { ids: [ids.D_A_SSRF] } });
  violation('NO_OUTBOUND_FETCH', canaryHits - before === 0, 'server made an outbound request to the stored URL (loopback canary)', { status: r.status, canaryHits: canaryHits - before });
});

secTest('DOC-STORAGE-SSRF-02', { area: 'documents', sec: ['SEC-02'], title: 'file proxy does not fetch an arbitrary stored http URL' }, async () => {
  const before = canaryHits;
  const r = await api('GET', `/documents/${ids.D_A_SSRF}/file`, { token: await A() });
  violation('NO_OUTBOUND_FETCH', canaryHits - before === 0, 'server made an outbound request to the stored URL (loopback canary)', { status: r.status, canaryHits: canaryHits - before });
});

// ── Same-tenant mutations (positive) ───────────────────────────────────────
secTest('DOC-PATCH-SAME-01', { area: 'documents', sec: ['SEC-02'], title: 'own-tenant document metadata can be edited' }, async () => {
  const r = await api('PATCH', `/documents/${ids.D_A_V_PATCH}`, { token: await A(), body: { notes: 'secfix same-tenant edit' } });
  assertOk(r, 'PATCH own document');
  assert.equal((await docRow(ids.D_A_V_PATCH)).notes, 'secfix same-tenant edit');
});

secTest('DOC-VERIFY-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'own-tenant document can be verified' }, async () => {
  assertOk(await api('POST', `/documents/${ids.D_A_V_VERIFY}/verify`, { token: await A(), body: { action: 'VERIFY' } }), 'verify own');
  assert.equal((await docRow(ids.D_A_V_VERIFY)).status, 'VERIFIED');
});

secTest('DOC-RENEW-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'own-tenant document can be renewed' }, async () => {
  const m = multipart({ expiryDate: '2028-06-30' }, { field: 'file', name: 'renew.pdf', type: 'application/pdf', content: PDF('renew-A') });
  assertOk(await api('POST', `/documents/${ids.D_A_V_RENEW}/renew`, { token: await A(), raw: m.raw, headers: m.headers }), 'renew own');
});

secTest('DOC-ARCHIVE-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'own-tenant document can be archived and restored from archive' }, async () => {
  assertOk(await api('POST', `/documents/${ids.D_A_V_ARCHIVE}/archive`, { token: await A() }), 'archive own');
  assert.ok((await docRow(ids.D_A_V_ARCHIVE)).archivedAt);
  assertOk(await api('POST', `/documents/${ids.D_A_V_UNARCHIVE}/unarchive`, { token: await A() }), 'unarchive own');
  assert.equal((await docRow(ids.D_A_V_UNARCHIVE)).archivedAt, null);
});

secTest('DOC-DELETE-SAME-01', { area: 'documents', sec: ['SEC-05'], title: 'own-tenant document can be deleted by the tenant System Admin role' }, async () => {
  assertOk(await api('DELETE', `/documents/${ids.D_A_V_DELETE}`, { token: await tokenFor('U_A_SYSADMIN') }), 'delete own');
  assert.ok((await docRow(ids.D_A_V_DELETE)).deletedAt);
});

// ── Cross-tenant mutations (negative; HR Manager of tenant A) ───────────────
async function crossMutation(label, call, field) {
  const beforeRow = await docRow(ids[label]);
  need(beforeRow, `${label} missing from fixture`);
  const r = await call();
  const afterRow = await docRow(ids[label]);
  rowUnchanged(beforeRow, afterRow, r.status, `tenant-B document ${label} (${field})`);
  assertDenied(r, `cross-tenant ${field}`);
}

secTest('DOC-PATCH-CROSS-01', { area: 'documents', sec: ['SEC-02', 'SEC-05'], title: 'PATCH of another tenant\'s document is denied' }, async () =>
  crossMutation('D_B_V_PATCH', async () => api('PATCH', `/documents/${ids.D_B_V_PATCH}`, { token: await A(), body: { notes: 'secfix cross-tenant edit' } }), 'PATCH'));

secTest('DOC-VERIFY-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'verify of another tenant\'s document is denied' }, async () =>
  crossMutation('D_B_V_VERIFY', async () => api('POST', `/documents/${ids.D_B_V_VERIFY}/verify`, { token: await A(), body: { action: 'VERIFY' } }), 'verify'));

secTest('DOC-REJECT-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'reject of another tenant\'s document is denied' }, async () =>
  crossMutation('D_B_V_META', async () => api('POST', `/documents/${ids.D_B_V_META}/verify`, { token: await A(), body: { action: 'REJECT', reason: 'secfix' } }), 'reject'));

secTest('DOC-RENEW-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'renew of another tenant\'s document is denied' }, async () => {
  const before = (await q(`SELECT count(*)::int n FROM documents WHERE "renewedFromId" = $1`, [ids.D_B_V_RENEW]))[0].n;
  await crossMutation('D_B_V_RENEW', async () => {
    const m = multipart({ expiryDate: '2028-06-30' }, { field: 'file', name: 'renew.pdf', type: 'application/pdf', content: PDF('renew-cross') });
    return api('POST', `/documents/${ids.D_B_V_RENEW}/renew`, { token: await A(), raw: m.raw, headers: m.headers });
  }, 'renew');
  const afterN = (await q(`SELECT count(*)::int n FROM documents WHERE "renewedFromId" = $1`, [ids.D_B_V_RENEW]))[0].n;
  noForeignWrite(afterN - before, null, 'renewal of the tenant-B document');
});

secTest('DOC-ARCHIVE-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'archive of another tenant\'s document is denied' }, async () =>
  crossMutation('D_B_V_ARCHIVE', async () => api('POST', `/documents/${ids.D_B_V_ARCHIVE}/archive`, { token: await A() }), 'archive'));

secTest('DOC-UNARCHIVE-CROSS-01', { area: 'documents', sec: ['SEC-05'], title: 'unarchive of another tenant\'s document is denied' }, async () =>
  crossMutation('D_B_V_UNARCHIVE', async () => api('POST', `/documents/${ids.D_B_V_UNARCHIVE}/unarchive`, { token: await A() }), 'unarchive'));

// Delete is restricted to the "System Admin" role name, whose scope is BD-01.
decisionProbe('BD01-DOC-DELETE-CROSS', {
  area: 'documents', decision: 'BD-01', sec: ['SEC-05', 'SEC-11'],
  title: 'tenant-A "System Admin" (no PlatformAdmin row) deletes a tenant-B document',
  alternatives: { 'tenant-admin': 'denied (BD-01: System Admin is a tenant administrator)', 'platform-role': 'allowed (BD-01: System Admin is platform-wide)' },
}, async (ctx) => {
  const r = await api('DELETE', `/documents/${ids.D_B_V_DELETE}`, { token: await tokenFor('U_A_SYSADMIN') });
  const deleted = !!(await docRow(ids.D_B_V_DELETE)).deletedAt;
  ctx.note(`HTTP ${r.status}; row soft-deleted: ${deleted}`);
  return deleted ? 'allowed (matches platform-role alternative; defect under tenant-admin alternative)' : 'denied (matches tenant-admin alternative)';
});

// ── Metadata allow-list (SEC-02; same tenant, own document) ─────────────────
async function forbiddenFields(fields, label) {
  const before = await docRow(ids.D_A_V_META);
  const r = await api('PATCH', `/documents/${ids.D_A_V_META}`, { token: await A(), body: { notes: `secfix ${label}`, ...fields } });
  const after = await docRow(ids.D_A_V_META);
  const changed = Object.keys(fields).filter((k) => {
    const col = k in after ? k : null;
    return col && String(after[col]) !== String(before[col]);
  });
  // Restore the row so later field-group probes start from the same state.
  if (changed.length) {
    const sets = changed.map((c, i) => `"${c}" = $${i + 2}`).join(', ');
    await q(`UPDATE documents SET ${sets} WHERE id = $1`, [ids.D_A_V_META, ...changed.map((c) => before[c])]);
  }
  violation('FIELD_NOT_WRITABLE', changed.length === 0, `forbidden field(s) written through PATCH: ${changed.join(', ')} (HTTP ${r.status})`, { status: r.status, changed });
}

secTest('DOC-META-TENANT-01', { area: 'documents', sec: ['SEC-02'], title: 'PATCH cannot change tenantId / owner entity' }, async () =>
  forbiddenFields({ tenantId: ids.T_B, entityId: ids.E_B1, entityType: 'APPLICANT' }, 'tenant/owner'));

secTest('DOC-META-STATUS-01', { area: 'documents', sec: ['SEC-02'], title: 'PATCH cannot set verification status fields' }, async () =>
  forbiddenFields({ status: 'VERIFIED', verifiedById: ids.U_A_HR }, 'status'));

secTest('DOC-META-FILEURL-01', { area: 'documents', sec: ['SEC-02'], title: 'PATCH cannot change the stored file location' }, async () =>
  forbiddenFields({ fileUrl: '/uploads/../secfix-outside-canary.txt' }, 'fileUrl'));

secTest('DOC-META-AUDIT-01', { area: 'documents', sec: ['SEC-02'], title: 'PATCH cannot change audit fields' }, async () =>
  forbiddenFields({ uploadedById: ids.U_B_HR, deletedAt: '2026-01-01T00:00:00.000Z' }, 'audit'));

// ── Upload ──────────────────────────────────────────────────────────────────
function uploadForm(entityType, entityId, label) {
  return multipart({ name: `SECFIX upload ${label}`, documentTypeId: ids.DOCTYPE_PASSPORT, entityType, entityId, issueDate: '2025-01-01', expiryDate: '2027-12-31' },
    { field: 'file', name: `${label}.pdf`, type: 'application/pdf', content: PDF(label) });
}

secTest('DOC-UPLOAD-SAME-01', { area: 'documents', sec: ['SEC-14'], title: 'upload to an own-tenant employee works and is stamped with tenant A' }, async () => {
  const m = uploadForm('EMPLOYEE', ids.E_A1, 'upload-same');
  const r = await api('POST', '/documents/upload', { token: await A(), raw: m.raw, headers: m.headers });
  assertOk(r, 'upload own');
  const row = await one(`SELECT "tenantId" FROM documents WHERE name = 'SECFIX upload upload-same' ORDER BY "createdAt" DESC LIMIT 1`);
  assert.equal(row?.tenantId, ids.T_A);
});

secTest('DOC-UPLOAD-CROSS-01', { area: 'documents', sec: ['SEC-14'], title: 'upload into a tenant-B employee is denied' }, async () => {
  const m = uploadForm('EMPLOYEE', ids.E_B1, 'upload-cross');
  const r = await api('POST', '/documents/upload', { token: await A(), raw: m.raw, headers: m.headers });
  const n = (await q(`SELECT count(*)::int n FROM documents WHERE name = 'SECFIX upload upload-cross'`))[0].n;
  noForeignWrite(n, r.status, 'document attached to the tenant-B employee');
  assertDenied(r, 'cross-tenant upload');
});

secTest('DOC-PUBLIC-UPLOAD-01', { area: 'documents', sec: ['SEC-15'], title: 'unauthenticated public upload cannot attach a file to an arbitrary existing applicant' }, async () => {
  const m = multipart({ entityId: ids.AP_B_CAND, name: 'SECFIX public upload', documentTypeName: 'Passport' },
    { field: 'file', name: 'public.pdf', type: 'application/pdf', content: PDF('public') });
  const r = await api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers });
  const n = (await q(`SELECT count(*)::int n FROM documents WHERE "entityId" = $1 AND name = 'SECFIX public upload'`, [ids.AP_B_CAND]))[0].n;
  noForeignWrite(n, r.status, 'anonymous upload to an existing applicant', 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN');
});

// ── Contracts ───────────────────────────────────────────────────────────────
secTest('DOC-CONTRACT-SAME-01', { area: 'documents', sec: ['SEC-18'], title: 'contract can link an own-tenant document of the same employee' }, async () => {
  const r = await api('POST', `/employees/${ids.E_A1}/contracts`, { token: await A(), body: { startDate: '2027-01-01', documentId: ids.D_A1 } });
  assertOk(r, 'create contract own');
});

secTest('DOC-CONTRACT-LINK-CROSS-01', { area: 'documents', sec: ['SEC-18'], title: 'contract cannot link another tenant\'s document' }, async () => {
  const r = await api('POST', `/employees/${ids.E_A1}/contracts`, { token: await A(), body: { startDate: '2027-02-01', documentId: ids.D_B1 } });
  const n = (await q(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1 AND "documentId" = $2`, [ids.E_A1, ids.D_B1]))[0].n;
  noForeignWrite(n, r.status, 'contract linked to the tenant-B document', 'NO_FOREIGN_REFERENCE');
});

secTest('DOC-CONTRACT-LIST-CROSS-01', { area: 'documents', sec: ['SEC-18'], title: 'contracts of a tenant-B employee are not readable' }, async () => {
  const r = await api('GET', `/employees/${ids.E_B1}/contracts`, { token: await A() });
  noForeignData(r, ['C_B1'], 'GET /employees/E_B1/contracts');
});

// ── Mismatched / legacy metadata (decision-dependent: BD-09) ────────────────
decisionProbe('BD09-DOC-MISMATCH', {
  area: 'documents', decision: 'BD-09', sec: ['SEC-13'],
  title: 'which tenant notion governs a document whose tenantId disagrees with its owner',
  alternatives: { 'owner-authoritative': 'tenant-A user sees D_MISMATCH_TB_OWNER_A, not D_MISMATCH_TA_OWNER_B', 'column-authoritative': 'the opposite', 'inconsistent': 'list and detail disagree' },
}, async (ctx) => {
  const tok = await A();
  const list = listOf(await api('GET', '/documents?limit=200', { token: tok }));
  const res = {};
  for (const d of ['D_MISMATCH_TA_OWNER_B', 'D_MISMATCH_TB_OWNER_A']) {
    const det = await api('GET', `/documents/${ids[d]}`, { token: tok });
    res[d] = { inList: containsId(list, ids[d]), detail: det.status };
  }
  ctx.note(JSON.stringify(res));
  return JSON.stringify(res);
});

decisionProbe('BD09-DOC-NULL-TENANT', {
  area: 'documents', decision: 'BD-09', sec: ['SEC-13'],
  title: 'tenant-A user and a NULL-tenant (legacy) document',
  alternatives: { deny: 'denied for non-platform callers (Phase 0 proposal)', allow: 'visible to every tenant (legacy behaviour)' },
}, async () => {
  const tok = await A();
  const det = await api('GET', `/documents/${ids.D_NULL}`, { token: tok });
  const inList = containsId(listOf(await api('GET', '/documents?limit=200', { token: tok })), ids.D_NULL);
  return `detail HTTP ${det.status}; in list: ${inList}`;
});
