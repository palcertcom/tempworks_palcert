// Phase 1.1-B — central document access policy matrix (SEC-02, SEC-05,
// SEC-07, SEC-13, SEC-14, SEC-18, SEC-21, SEC-24 document paths).
//
// Complements 02-documents / 06-modules (which hold the original cross-tenant
// probes) with the cases section 3.7 of the Phase 1.1-B authorisation asks
// for, per operation:
//   same-tenant positive · cross-tenant negative · insufficient permission ·
//   valid platform case · missing owner / inconsistent tenant · archived /
//   deleted lifecycle · allow-list through the REAL NestJS validation pipe ·
//   storage (symlink) with a synthetic canary · candidate, contract,
//   compliance and recycle-bin document paths.
// Every row used here is a dedicated D_P_* / CA_A_V fixture row (seed-security.mjs).
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId, multipart } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { zipContains } from '../lib/zip.mjs';
import { OUTSIDE_CANARY } from '../fixture/seed-security.mjs';

after(async () => { await closeDb(); });

const PDF = (label) => Buffer.from(`%PDF-1.4\n% secfix policy ${label}\n%%EOF\n`);
const docRow = (id) => one(`SELECT id, name, notes, status, "tenantId", "entityId", "entityType", "fileUrl", "uploadedById",
  "verifiedById", "archivedAt", "deletedAt", "expiryDate", "issueDate" FROM documents WHERE id = $1`, [id]);
const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const P = () => tokenFor('U_PLATFORM');

/** A mutation that must be refused AND leave the row untouched. */
async function refusedUnchanged(label, call, what, invariant = 'FOREIGN_ROW_UNCHANGED') {
  const before = await docRow(ids[label]);
  need(before, `${label} missing from fixture`);
  const r = await call();
  rowUnchanged(before, await docRow(ids[label]), r.status, `${label} (${what})`, invariant);
  return r;
}

// ── Insufficient permission (same tenant) ───────────────────────────────────
secTest('DOCP-PERM-READONLY-01', { area: 'documents', sec: ['SEC-02'], title: 'Read Only role can read an own-tenant document but cannot edit, verify, archive or delete it' }, async () => {
  const tok = await tokenFor('U_A_READONLY');
  assertOk(await api('GET', `/documents/${ids.D_P_A_RO}`, { token: tok }), 'Read Only detail (positive control)');
  for (const [m, path, body] of [
    ['PATCH', `/documents/${ids.D_P_A_RO}`, { notes: 'secfix read-only edit' }],
    ['POST', `/documents/${ids.D_P_A_RO}/verify`, { action: 'VERIFY' }],
    ['POST', `/documents/${ids.D_P_A_RO}/archive`, undefined],
    ['DELETE', `/documents/${ids.D_P_A_RO}`, undefined],
  ]) {
    const r = await refusedUnchanged('D_P_A_RO', () => api(m, path, { token: tok, body }), `Read Only ${m} ${path.split('/').pop()}`, 'PERMISSION_ENFORCED');
    assertDenied(r, `Read Only ${m}`, 'PERMISSION_ENFORCED');
  }
});

secTest('DOCP-PERM-RECRUITER-01', { area: 'documents', sec: ['SEC-02'], title: 'Recruiter (documents:read/create only) cannot edit, verify or archive an own-tenant document' }, async () => {
  const tok = await tokenFor('U_A_RECRUITER');
  for (const [m, path, body] of [
    ['PATCH', `/documents/${ids.D_P_A_RO}`, { notes: 'secfix recruiter edit' }],
    ['POST', `/documents/${ids.D_P_A_RO}/verify`, { action: 'REJECT', reason: 'secfix' }],
    ['POST', `/documents/${ids.D_P_A_RO}/archive`, undefined],
  ]) {
    const r = await refusedUnchanged('D_P_A_RO', () => api(m, path, { token: tok, body }), `Recruiter ${m}`, 'PERMISSION_ENFORCED');
    assertDenied(r, `Recruiter ${m}`, 'PERMISSION_ENFORCED');
  }
});

secTest('DOCP-PERM-AGENCY-01', { area: 'documents', sec: ['SEC-02'], title: 'a partner-agency role without document read access cannot read document detail or bytes' }, async () => {
  const tok = await tokenFor('U_A_AGENCY');
  for (const path of [`/documents/${ids.D_A1}`, `/documents/${ids.D_A1}/file`]) {
    const r = await api('GET', path, { token: tok });
    violation('NO_FOREIGN_DATA', !(r.buffer ?? Buffer.alloc(0)).includes(Buffer.from('placeholder D_A1')), 'file bytes returned to a role without document read access', { status: r.status });
    assertDenied(r, `Agency Manager GET ${path}`, 'PERMISSION_ENFORCED');
  }
});

// ── Valid platform case ─────────────────────────────────────────────────────
secTest('DOCP-PLATFORM-01', { area: 'documents', sec: ['SEC-05'], title: 'platform administrator can read and edit a tenant-B document by id (platform authority preserved)' }, async () => {
  const tok = await P();
  assertOk(await api('GET', `/documents/${ids.D_B1}`, { token: tok }), 'platform detail of tenant-B document');
  const f = await api('GET', `/documents/${ids.D_B1}/file`, { token: tok });
  assertOk(f, 'platform file of tenant-B document');
  assert.ok(f.buffer.includes(Buffer.from('placeholder D_B1')));
  assertOk(await api('PATCH', `/documents/${ids.D_P_B_PLAT}`, { token: tok, body: { notes: 'secfix platform edit' } }), 'platform PATCH');
  const row = await docRow(ids.D_P_B_PLAT);
  assert.equal(row.notes, 'secfix platform edit');
  assert.equal(row.tenantId, ids.T_B, 'platform edit must not move the document to another tenant');
});

secTest('DOCP-PLATFORM-RB-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'platform administrator can permanently delete a soft-deleted tenant-B document' }, async () => {
  const r = await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_P_B_RB_PLAT}`, { token: await P(), body: { reason: 'secfix platform purge' } });
  assertOk(r, 'platform hard delete');
  assert.ok(!(await docRow(ids.D_P_B_RB_PLAT)), 'row must be gone');
});

// ── Missing owner / inconsistent tenant (owner-authoritative, fail closed) ──
secTest('DOCP-ORPHAN-01', { area: 'documents', sec: ['SEC-13'], title: 'a document whose owner does not exist is not readable or editable by a tenant user (platform still reaches it)' }, async () => {
  const tok = await A();
  const list = listOf(await api('GET', '/documents?limit=500', { token: tok }));
  violation('NO_FOREIGN_DATA', !containsId(list, ids.D_P_ORPHAN_A), 'owner-less document listed to a tenant user', { leaked: ['D_P_ORPHAN_A'] });
  assertDenied(await api('GET', `/documents/${ids.D_P_ORPHAN_A}`, { token: tok }), 'tenant detail of owner-less document');
  const r = await refusedUnchanged('D_P_ORPHAN_A', () => api('PATCH', `/documents/${ids.D_P_ORPHAN_A}`, { token: tok, body: { notes: 'secfix orphan edit' } }), 'PATCH owner-less');
  assertDenied(r, 'tenant PATCH of owner-less document');
  assertOk(await api('GET', `/documents/${ids.D_P_ORPHAN_A}`, { token: await P() }), 'platform detail of owner-less document');
});

secTest('DOCP-MISMATCH-MUT-01', { area: 'documents', sec: ['SEC-13'], title: 'a document stamped with tenant A but owned by a tenant-B employee cannot be read or changed by tenant A' }, async () => {
  const tok = await A();
  assertDenied(await api('GET', `/documents/${ids.D_P_MISMATCH_TA_OWNER_B}`, { token: tok }), 'detail of foreign-owned document');
  const list = listOf(await api('GET', '/documents?limit=500', { token: tok }));
  violation('NO_FOREIGN_DATA', !containsId(list, ids.D_P_MISMATCH_TA_OWNER_B), 'foreign-owned document listed', { leaked: ['D_P_MISMATCH_TA_OWNER_B'] });
  for (const [m, path, body] of [
    ['PATCH', `/documents/${ids.D_P_MISMATCH_TA_OWNER_B}`, { notes: 'secfix mismatch edit' }],
    ['POST', `/documents/${ids.D_P_MISMATCH_TA_OWNER_B}/archive`, undefined],
  ]) {
    const r = await refusedUnchanged('D_P_MISMATCH_TA_OWNER_B', () => api(m, path, { token: tok, body }), `${m} foreign-owned`);
    assertDenied(r, `${m} foreign-owned document`);
  }
  const bulk = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_A1, ids.D_P_MISMATCH_TA_OWNER_B] } });
  if (bulk.status < 300) {
    need(zipContains(bulk.buffer, 'placeholder D_A1'), 'bulk archive lacks the own document; the probe cannot discriminate');
    violation('NO_FOREIGN_DATA', !zipContains(bulk.buffer, 'placeholder D_P_MISMATCH_TA_OWNER_B'), 'foreign-owned file in the archive');
  }
});

// ── Lifecycle: soft-deleted and archived ───────────────────────────────────
secTest('DOCP-DELETED-LIVE-OPS-01', { area: 'documents', sec: ['SEC-05'], title: 'a soft-deleted own-tenant document is not readable, downloadable or mutable through live document routes' }, async () => {
  const tok = await A();
  for (const path of [`/documents/${ids.D_P_A_DELETED}`, `/documents/${ids.D_P_A_DELETED}/file`]) {
    assertDenied(await api('GET', path, { token: tok }), `GET ${path.endsWith('file') ? 'file' : 'detail'} of deleted`, 'LIFECYCLE_ENFORCED');
  }
  for (const [m, path, body] of [
    ['PATCH', `/documents/${ids.D_P_A_DELETED}`, { notes: 'secfix deleted edit' }],
    ['POST', `/documents/${ids.D_P_A_DELETED}/verify`, { action: 'VERIFY' }],
    ['POST', `/documents/${ids.D_P_A_DELETED}/archive`, undefined],
  ]) {
    const r = await refusedUnchanged('D_P_A_DELETED', () => api(m, path, { token: tok, body }), `${m} deleted`, 'LIFECYCLE_ENFORCED');
    assertDenied(r, `${m} on deleted`, 'LIFECYCLE_ENFORCED');
  }
  const before = (await q(`SELECT count(*)::int n FROM documents WHERE "renewedFromId" = $1`, [ids.D_P_A_DELETED]))[0].n;
  const m = multipart({ expiryDate: '2028-06-30' }, { field: 'file', name: 'renew.pdf', type: 'application/pdf', content: PDF('renew-deleted') });
  const r = await api('POST', `/documents/${ids.D_P_A_DELETED}/renew`, { token: tok, raw: m.raw, headers: m.headers });
  const afterN = (await q(`SELECT count(*)::int n FROM documents WHERE "renewedFromId" = $1`, [ids.D_P_A_DELETED]))[0].n;
  noForeignWrite(afterN - before, r.status, 'renewal of a soft-deleted document', 'LIFECYCLE_ENFORCED');
  assertDenied(r, 'renew deleted', 'LIFECYCLE_ENFORCED');
});

secTest('DOCP-ARCHIVED-01', { area: 'documents', sec: ['SEC-05'], title: 'archived documents stay readable in their own tenant and stay denied across tenants' }, async () => {
  const tok = await A();
  assertOk(await api('GET', `/documents/${ids.D_P_A_ARCHIVED}`, { token: tok }), 'own archived detail');
  assertDenied(await api('GET', `/documents/${ids.D_P_B_ARCHIVED}`, { token: tok }), 'tenant-B archived detail');
  const r = await refusedUnchanged('D_P_B_ARCHIVED', () => api('POST', `/documents/${ids.D_P_B_ARCHIVED}/unarchive`, { token: tok }), 'unarchive tenant-B archived');
  assertDenied(r, 'unarchive tenant-B archived');
  const own = await api('GET', `/documents/entity/EMPLOYEE/${ids.E_A1}?archived=true&limit=200`, { token: tok });
  noForeignData(own, ['D_P_B_ARCHIVED'], 'archived by-entity list');
});

secTest('DOCP-RB-RESTORE-LIVE-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'recycle-bin restore of a live document is refused and changes nothing' }, async () => {
  const r = await refusedUnchanged('D_P_A_LIVE_RESTORE', async () => api('POST', `/recycle-bin/DOCUMENT/${ids.D_P_A_LIVE_RESTORE}/restore`, { token: await tokenFor('U_A_SYSADMIN'), body: {} }), 'restore live', 'LIFECYCLE_ENFORCED');
  violation('LIFECYCLE_ENFORCED', r.status >= 400 && r.status < 500, `restore of a live document answered HTTP ${r.status}`, { status: r.status });
});

secTest('DOCP-RB-PREVIEW-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'hard-delete preview and related records work for an own-tenant deleted document and refuse a tenant-B one' }, async () => {
  const tok = await A();
  assertOk(await api('GET', `/recycle-bin/DOCUMENT/${ids.D_A_DELETED}/preview-hard-delete`, { token: tok }), 'own preview');
  assertOk(await api('GET', `/recycle-bin/DOCUMENT/${ids.D_A_DELETED}/related`, { token: tok }), 'own related');
  assertDenied(await api('GET', `/recycle-bin/DOCUMENT/${ids.D_B_DELETED}/preview-hard-delete`, { token: tok }), 'tenant-B preview');
});

// ── Allow-list through the real NestJS ValidationPipe (SEC-02 / SEC-21) ──────
secTest('DOCP-ALLOWLIST-PROTECTED-01', { area: 'documents', sec: ['SEC-02', 'SEC-21'], title: 'PATCH naming a protected field is rejected as a whole (400) and nothing is written' }, async () => {
  const before = await docRow(ids.D_P_A_META);
  const r = await api('PATCH', `/documents/${ids.D_P_A_META}`, { token: await A(), body: { notes: 'secfix allow-list', status: 'VERIFIED', tenantId: ids.T_B } });
  rowUnchanged(before, await docRow(ids.D_P_A_META), r.status, 'D_P_A_META (protected fields)', 'FIELD_NOT_WRITABLE');
  violation('FIELD_NOT_WRITABLE', r.status === 400, `protected fields not refused (HTTP ${r.status})`, { status: r.status });
  assert.equal(r.body?.code, 'DOCUMENT.FIELD_NOT_EDITABLE');
});

secTest('DOCP-ALLOWLIST-TYPES-01', { area: 'documents', sec: ['SEC-21'], title: 'PATCH values of the wrong type are rejected by the validation pipe' }, async () => {
  const tok = await A();
  for (const body of [{ issueDate: 'not-a-date' }, { documentTypeId: 'not-a-uuid' }, { name: '' }, { name: 'x'.repeat(501) }, { issuer: 'x'.repeat(501) }]) {
    const before = await docRow(ids.D_P_A_META);
    const r = await api('PATCH', `/documents/${ids.D_P_A_META}`, { token: tok, body });
    rowUnchanged(before, await docRow(ids.D_P_A_META), r.status, `D_P_A_META (${Object.keys(body)[0]})`, 'INPUT_VALIDATED');
    violation('INPUT_VALIDATED', r.status === 400, `${JSON.stringify(body)} accepted (HTTP ${r.status})`, { status: r.status });
  }
});

secTest('DOCP-ALLOWLIST-POSITIVE-01', { area: 'documents', sec: ['SEC-02'], title: 'allowed metadata edits still work, including a type change and clearing the expiry date with an empty string' }, async () => {
  // A canonical type without mandatory dates (Passport requires both, by an
  // unrelated business rule), so the '' clear the edit form sends is legal.
  const free = await one(`SELECT id FROM document_types WHERE "deletedAt" IS NULL
    AND name !~* '(passport|visa|work\\s*permit)' AND COALESCE(upper(code), '') NOT IN ('PASS', 'PASSPORT', 'VISA', 'WP', 'WORK_PERMIT', 'WORKPERMIT')
    ORDER BY name LIMIT 1`);
  need(free, 'canonical seed has no document type without mandatory dates');
  const r = await api('PATCH', `/documents/${ids.D_P_A_META}`, { token: await A(), body: { notes: 'secfix allowed edit', issuer: 'Secfix Issuer', documentTypeId: free.id, expiryDate: '' } });
  assertOk(r, 'allowed PATCH');
  const row = await docRow(ids.D_P_A_META);
  assert.equal(row.notes, 'secfix allowed edit');
  assert.equal(row.expiryDate, null, "expiryDate '' must clear the date (frontend compatibility)");
  assert.equal(row.tenantId, ids.T_A);
});

secTest('DOCP-ALLOWLIST-BULK-01', { area: 'documents', sec: ['SEC-21'], title: 'bulk-download and type-permission bodies are validated' }, async () => {
  const tok = await A();
  for (const body of [{ ids: ['not-a-uuid'] }, { ids: [] }, { ids: 'x' }, {}]) {
    const r = await api('POST', '/documents/bulk-download', { token: tok, body });
    violation('INPUT_VALIDATED', r.status === 400, `bulk-download body ${JSON.stringify(body)} answered HTTP ${r.status}`, { status: r.status });
  }
  // Type-permission route: malformed ids are refused by the pipe and unknown
  // ids answer 404 (previously a foreign-key error surfaced as HTTP 500).
  // A body value is NOT probed: the global pipe runs with
  // enableImplicitConversion, which coerces any value to boolean (doc 21).
  const bad = await api('POST', `/documents/type-permissions/${ids.DOCTYPE_PASSPORT}/not-a-uuid`, { token: tok, body: { canView: true } });
  violation('INPUT_VALIDATED', bad.status === 400, `type-permission with a malformed role id answered HTTP ${bad.status}`, { status: bad.status });
  const before = (await q(`SELECT count(*)::int n FROM document_type_permissions`))[0].n;
  const unknown = await api('POST', `/documents/type-permissions/${ids.DOCTYPE_PASSPORT}/${ids.U_A_HR}`, { token: tok, body: { canView: true } });
  const afterN = (await q(`SELECT count(*)::int n FROM document_type_permissions`))[0].n;
  noForeignWrite(afterN - before, unknown.status, 'type permission for a non-role id', 'INPUT_VALIDATED');
  violation('INPUT_VALIDATED', unknown.status === 404, `type-permission with an unknown role id answered HTTP ${unknown.status}`, { status: unknown.status });
});

// ── Storage: symlink escape (synthetic canary) ──────────────────────────────
secTest('DOCP-STORAGE-SYMLINK-01', { area: 'documents', sec: ['SEC-02'], title: 'a symlink inside the storage root that points outside it is not followed' }, async () => {
  const tok = await A();
  const f = await api('GET', `/documents/${ids.D_P_A_SYMLINK}/file`, { token: tok });
  violation('STORAGE_ROOT_ENFORCED', !f.buffer.includes(Buffer.from(OUTSIDE_CANARY)), 'file outside uploads/ served through a symlink', { status: f.status });
  const z = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_P_A_SYMLINK] } });
  if (z.status < 300) violation('STORAGE_ROOT_ENFORCED', !zipContains(z.buffer, OUTSIDE_CANARY), 'file outside uploads/ archived through a symlink', { status: z.status });
});

// ── Candidate (APPLICANT) documents ─────────────────────────────────────────
secTest('DOCP-CANDIDATE-01', { area: 'documents', sec: ['SEC-05', 'SEC-07'], title: 'candidate documents follow the applicant\'s tenant: own readable, tenant-B denied' }, async () => {
  const tok = await A();
  assertOk(await api('GET', `/documents/${ids.D_A_CAND}`, { token: tok }), 'own candidate document');
  assertDenied(await api('GET', `/documents/${ids.D_B_CAND}`, { token: tok }), 'tenant-B candidate document');
  const own = await api('GET', `/documents/entity/APPLICANT/${ids.AP_A_CAND}`, { token: tok });
  assertOk(own, 'own candidate by-entity');
  assert.ok(containsId(own.body, ids.D_A_CAND));
  noForeignData(await api('GET', `/documents/entity/APPLICANT/${ids.AP_B_CAND}`, { token: tok }), ['D_B_CAND'], 'tenant-B candidate by-entity');
  const r = await refusedUnchanged('D_B_CAND', () => api('PATCH', `/documents/${ids.D_B_CAND}`, { token: tok, body: { notes: 'secfix cand edit' } }), 'PATCH tenant-B candidate doc');
  assertDenied(r, 'PATCH tenant-B candidate document');
});

secTest('DOCP-CANDIDATE-UPLOAD-01', { area: 'documents', sec: ['SEC-14'], title: 'upload to an own-tenant candidate works; upload to a tenant-B candidate is denied' }, async () => {
  const tok = await A();
  const form = (entityId, label) => multipart({ name: `SECFIX policy ${label}`, documentTypeId: ids.DOCTYPE_PASSPORT, entityType: 'APPLICANT', entityId, issueDate: '2025-01-01', expiryDate: '2027-12-31' },
    { field: 'file', name: `${label}.pdf`, type: 'application/pdf', content: PDF(label) });
  const own = form(ids.AP_A_CAND5, 'cand-upload-same');
  assertOk(await api('POST', '/documents/upload', { token: tok, raw: own.raw, headers: own.headers }), 'upload to own candidate');
  const stamped = await one(`SELECT "tenantId" FROM documents WHERE name = 'SECFIX policy cand-upload-same'`);
  assert.equal(stamped?.tenantId, ids.T_A, 'tenant must come from the applicant');
  const cross = form(ids.AP_B_CAND5, 'cand-upload-cross');
  const r = await api('POST', '/documents/upload', { token: tok, raw: cross.raw, headers: cross.headers });
  const n = (await q(`SELECT count(*)::int n FROM documents WHERE name = 'SECFIX policy cand-upload-cross'`))[0].n;
  noForeignWrite(n, r.status, 'document attached to a tenant-B candidate');
  assertDenied(r, 'upload to tenant-B candidate');
});

// ── Contracts (document link) ───────────────────────────────────────────────
secTest('DOCP-CONTRACT-OTHER-EMP-01', { area: 'documents', sec: ['SEC-18'], title: 'a contract cannot link a same-tenant document that belongs to a different employee' }, async () => {
  const r = await api('POST', `/employees/${ids.E_A1}/contracts`, { token: await A(), body: { startDate: '2027-03-01', documentId: ids.D_A_EXP } });
  const n = (await q(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1 AND "documentId" = $2`, [ids.E_A1, ids.D_A_EXP]))[0].n;
  noForeignWrite(n, r.status, 'contract of E_A1 linked to a document of E_A2', 'NO_FOREIGN_REFERENCE');
  violation('NO_FOREIGN_REFERENCE', r.status === 400 && r.body?.code === 'CONTRACT.DOCUMENT_NOT_LINKABLE', `refusal reason HTTP ${r.status} ${r.body?.code ?? ''}`, { status: r.status });
});

secTest('DOCP-CONTRACT-UPDATE-CROSS-01', { area: 'documents', sec: ['SEC-18'], title: 'updating a contract cannot re-point it at another tenant\'s document' }, async () => {
  const before = await one(`SELECT "documentId" FROM employment_contracts WHERE id = $1`, [ids.C_A1]);
  need(before, 'C_A1 missing from fixture');
  const r = await api('PATCH', `/employees/${ids.E_A1}/contracts/${ids.C_A1}`, { token: await A(), body: { documentId: ids.D_B1 } });
  const after = await one(`SELECT "documentId" FROM employment_contracts WHERE id = $1`, [ids.C_A1]);
  if (after.documentId !== before.documentId) await q(`UPDATE employment_contracts SET "documentId" = $2 WHERE id = $1`, [ids.C_A1, before.documentId]);
  violation('NO_FOREIGN_REFERENCE', after.documentId === before.documentId, 'contract re-pointed at the tenant-B document', { status: r.status });
  violation('NO_FOREIGN_REFERENCE', r.status >= 400 && r.status < 500, `update answered HTTP ${r.status}`, { status: r.status });
});

secTest('DOCP-CONTRACT-CROSS-EMP-01', { area: 'documents', sec: ['SEC-18'], title: 'contracts of a tenant-B employee cannot be created, updated or deleted by tenant A' }, async () => {
  const tok = await A();
  const beforeN = (await q(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1`, [ids.E_B1]))[0].n;
  const c = await api('POST', `/employees/${ids.E_B1}/contracts`, { token: tok, body: { startDate: '2027-04-01' } });
  const afterN = (await q(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1`, [ids.E_B1]))[0].n;
  noForeignWrite(afterN - beforeN, c.status, 'contract created for a tenant-B employee');
  assertDenied(c, 'create contract for tenant-B employee');
  const before = await one(`SELECT "startDate", "deletedAt", "documentId" FROM employment_contracts WHERE id = $1`, [ids.C_B1]);
  const u = await api('PATCH', `/employees/${ids.E_B1}/contracts/${ids.C_B1}`, { token: tok, body: { contractType: 'secfix' } });
  const d = await api('DELETE', `/employees/${ids.E_B1}/contracts/${ids.C_B1}`, { token: tok });
  const after = await one(`SELECT "startDate", "deletedAt", "documentId" FROM employment_contracts WHERE id = $1`, [ids.C_B1]);
  rowUnchanged(before, after, `${u.status}/${d.status}`, 'tenant-B contract C_B1');
  assertDenied(u, 'update tenant-B contract');
  assertDenied(d, 'delete tenant-B contract');
});

// ── Compliance (document-derived) ───────────────────────────────────────────
secTest('DOCP-COMP-ALERT-SAME-01', { area: 'compliance', sec: ['SEC-07'], title: 'own-tenant compliance alert can still be updated (positive control for the scoped update)' }, async () => {
  assertOk(await api('PATCH', `/compliance/alerts/${ids.CA_A_V}`, { token: await A(), body: { status: 'RESOLVED', notes: 'secfix own' } }), 'update own alert');
  assert.equal((await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [ids.CA_A_V])).status, 'RESOLVED');
});

secTest('DOCP-COMP-DASHBOARD-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance dashboard and employee view do not expose tenant-B documents; own employee view lists own documents' }, async () => {
  const tok = await A();
  const dash = await api('GET', '/compliance/dashboard', { token: tok });
  assertOk(dash, 'compliance dashboard');
  noForeignData(dash, ['D_B1', 'D_B_EXP', 'CA_B1'], 'GET /compliance/dashboard');
  const own = await api('GET', `/compliance/employees/${ids.E_A1}`, { token: tok });
  assertOk(own, 'own employee compliance');
  assert.ok(containsId(own.body, ids.D_A1), 'own employee compliance must list D_A1');
});

// ── Platform does not widen tenant lists (list scope = selected tenant) ─────
secTest('DOCP-LIST-SCOPE-01', { area: 'documents', sec: ['SEC-07'], title: 'tenant-B user list sees its own documents and none of tenant A\'s' }, async () => {
  const r = await api('GET', '/documents?limit=500', { token: await B() });
  assertOk(r, 'tenant-B list');
  assert.ok(containsId(listOf(r), ids.D_B1), 'tenant-B list must include D_B1');
  noForeignData(r, ['D_A1', 'D_A_CAND', 'D_A_EXP', 'D_P_A_RO'], 'tenant-B GET /documents', { body: listOf(r) });
});
