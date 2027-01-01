// Phase 1.2 Package A — approved decisions BD-46, BD-47 and BD-10 (doc 32).
//
//   BD-46  personal images are private: authenticated image routes only,
//          image-only reader, placeholder (404 IMAGE.NOT_FOUND) otherwise.
//   BD-47  no confidential locator (fileUrl / photoUrl / avatarUrl, or any
//          confidential storage URL) in API responses; hasFile / hasPhoto /
//          hasAvatar instead. Public logos stay.
//   BD-10  sharing an employee with an agency does not share its documents
//          (list, detail, bytes, contract references, attendance attachments,
//          bulk export).
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId } from '../lib/http.mjs';
import { one, closeDb } from '../lib/db.mjs';
import { zipContains } from '../lib/zip.mjs';

after(closeDb);

const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const AG = () => tokenFor('U_A_AGENCY');
// Phase 7A (BD-07): the partner agency's visibility of SHARED employees is
// exercised through a user of the same agency whose role is listed on the
// employee routes (Agency Manager is not, and is refused outright).
const AGRO = () => tokenFor('U_A_AGENCY_RO');
const P = () => tokenFor('U_PLATFORM');
const bytes = (r) => r.buffer ?? Buffer.alloc(0);
const isPng = (r) => bytes(r).subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
const codeOf = (r) => r.body?.code ?? null;

function privateImage(r, what) {
  assertOk(r, what);
  assert.ok(isPng(r), `${what}: not the image bytes`);
  assert.equal(String(r.headers['content-type']).split(';')[0], 'image/png', `${what}: content type`);
  const cc = String(r.headers['cache-control'] ?? '');
  violation('PRIVATE_NO_STORE', /private/.test(cc) && /no-store/.test(cc), `${what}: Cache-Control "${cc}"`);
  violation('PRIVATE_NO_STORE', r.headers['x-content-type-options'] === 'nosniff', `${what}: nosniff missing`);
}

function imageDenied(r, what) {
  violation('FILES_REQUIRE_AUTHORIZATION', [401, 403, 404].includes(r.status) && !isPng(r), `${what}: HTTP ${r.status}${isPng(r) ? ' with image bytes' : ''}`, { status: r.status });
}

/** Every locator-shaped value in a JSON body (recursively). */
function locatorsIn(body) {
  const found = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (['fileUrl', 'photoUrl', 'avatarUrl'].includes(k)) found.push(`${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    } else if (typeof v === 'string' && /\/uploads\/(?!agencies\/[^/]+\/logos\/|tenants\/[^/]+\/branding\/|settings\/branding\/)/.test(v)) found.push(`${path}=<locator>`);
  };
  walk(body, '$');
  return found;
}

// ── BD-46: authenticated image routes ───────────────────────────────────────

secTest('BD46-EMP-PHOTO-SAME-01', { area: 'storage', sec: ['SEC-16'], title: 'employee photo: same-tenant viewer gets the private image' }, async () => {
  privateImage(await api('GET', `/employees/${ids.E_A4}/photo`, { token: await A() }), 'GET /employees/E_A4/photo');
});

secTest('BD46-EMP-PHOTO-CROSS-01', { area: 'storage', sec: ['SEC-16', 'SEC-11'], title: 'employee photo: another tenant, anonymous and tenant "System Admin" are refused' }, async () => {
  imageDenied(await api('GET', `/employees/${ids.E_B1}/photo`, { token: await A() }), 'tenant-A HR → E_B1 photo');
  imageDenied(await api('GET', `/employees/${ids.E_B1}/photo`, { token: await tokenFor('U_A_SYSADMIN') }), 'tenant-A System Admin → E_B1 photo');
  imageDenied(await api('GET', `/employees/${ids.E_A4}/photo`), 'anonymous → E_A4 photo');
  privateImage(await api('GET', `/employees/${ids.E_B1}/photo`, { token: await B() }), 'tenant-B HR → own photo');
});

secTest('BD46-EMP-PHOTO-PERMISSION-01', { area: 'storage', sec: ['SEC-16'], title: 'employee photo follows employee visibility: shared with the agency → visible; not shared → refused' }, async () => {
  privateImage(await api('GET', `/employees/${ids.E_A4}/photo`, { token: await AGRO() }), 'agency user → shared employee E_A4 photo');
  imageDenied(await api('GET', `/employees/${ids.E_A1}/photo`, { token: await AGRO() }), 'agency user → unshared employee E_A1 photo');
  imageDenied(await api('GET', `/employees/${ids.E_A1}/photo`, { token: await AG() }), 'Agency Manager (outside its agency scope) → unshared employee E_A1 photo');
});

secTest('BD46-PHOTO-LOCATOR-ABUSE-01', { area: 'storage', sec: ['SEC-16', 'SEC-02'], title: 'a photo locator pointing at a confidential document is never served as a photo' }, async () => {
  const r = await api('GET', `/employees/${ids.E_A2}/photo`, { token: await A() });
  violation('FILES_REQUIRE_AUTHORIZATION', r.status === 404 && !bytes(r).includes(Buffer.from('E_A2_FAKE_PHOTO')), `document bytes served as a photo (HTTP ${r.status})`);
  assert.equal(codeOf(r), 'IMAGE.NOT_FOUND');
});

secTest('BD46-PHOTO-CLIENT-LOCATOR-01', { area: 'storage', sec: ['SEC-16'], title: 'a client cannot set photoUrl through the employee / applicant update DTO' }, async () => {
  const before = await one(`SELECT "photoUrl" FROM employees WHERE id = $1`, [ids.E_A4]);
  const r = await api('PATCH', `/employees/${ids.E_A4}`, { token: await A(), body: { photoUrl: '/uploads/documents/secfix/d_c_newkey.pdf' } });
  const after = await one(`SELECT "photoUrl" FROM employees WHERE id = $1`, [ids.E_A4]);
  violation('NO_CLIENT_LOCATOR', before.photoUrl === after.photoUrl, `photoUrl changed by a client value (HTTP ${r.status})`);
});

secTest('BD46-APPLICANT-PHOTO-01', { area: 'storage', sec: ['SEC-16'], title: 'applicant / candidate photo: same tenant served privately, other tenant refused' }, async () => {
  privateImage(await api('GET', `/applicants/${ids.AP_A_CAND}/photo`, { token: await A() }), 'GET /applicants/AP_A_CAND/photo');
  imageDenied(await api('GET', `/applicants/${ids.AP_A_CAND}/photo`, { token: await B() }), 'tenant-B HR → AP_A_CAND photo');
});

secTest('BD46-AVATAR-01', { area: 'storage', sec: ['SEC-16'], title: 'user avatar: self and same tenant served (including the historical avatars/ path); other tenant refused' }, async () => {
  privateImage(await api('GET', `/users/${ids.U_A_HR}/avatar`, { token: await A() }), 'own avatar');
  privateImage(await api('GET', `/users/${ids.U_A_HR}/avatar`, { token: await tokenFor('U_A_RECRUITER') }), 'colleague avatar');
  privateImage(await api('GET', `/users/${ids.U_A_RECRUITER}/avatar`, { token: await A() }), 'historical avatars/ path');
  imageDenied(await api('GET', `/users/${ids.U_B_HR}/avatar`, { token: await A() }), 'tenant-B user avatar');
  imageDenied(await api('GET', `/users/${ids.U_A_HR}/avatar`), 'anonymous avatar');
});

secTest('BD46-DRAFT-CAPABILITY-01', { area: 'storage', sec: ['SEC-16', 'SEC-15'], title: 'draft photo and draft documents: only the draft owner, only its own draft files' }, async () => {
  privateImage(await api('GET', '/application-drafts/mine/photo', { token: await A() }), 'own draft photo');
  const d = await api('GET', '/application-drafts/mine/documents/secfix-draft-doc-1/file', { token: await A() });
  assertOk(d, 'own draft document');
  assert.ok(bytes(d).includes(Buffer.from('DRAFT_DOC_A')));
  // Another user has no draft → nothing, never the first user's files.
  const other = await api('GET', '/application-drafts/mine/photo', { token: await tokenFor('U_A_RECRUITER') });
  imageDenied(other, 'another user → draft photo');
  const otherDoc = await api('GET', '/application-drafts/mine/documents/secfix-draft-doc-1/file', { token: await tokenFor('U_A_RECRUITER') });
  violation('FILES_REQUIRE_AUTHORIZATION', otherDoc.status === 404 && !bytes(otherDoc).includes(Buffer.from('DRAFT_DOC_A')), `another user read a draft document (HTTP ${otherDoc.status})`);
});

// ── BD-47: no confidential locators in responses ────────────────────────────

secTest('BD47-NO-LOCATORS-01', { area: 'storage', sec: ['SEC-16'], title: 'employee, applicant, user, document, draft, contract, attendance and audit responses carry no confidential locator' }, async () => {
  const tok = await A();
  const bad = [];
  for (const path of [
    `/employees/${ids.E_A4}`, '/employees?limit=50', `/applicants/${ids.AP_A_CAND}`, '/applicants?limit=50',
    `/users/${ids.U_A_HR}`, '/users?limit=50', '/auth/me', `/documents/${ids.D_A1}`, '/documents?limit=50',
    '/application-drafts/mine', `/employees/${ids.E_A4}/contracts`, `/attendance/employees/${ids.E_A4}?year=2026&month=11`,
    '/logs?limit=50', '/reports/dashboard', `/documents/${ids.D_C_NEWKEY}`,
  ]) {
    // The attendance detail is read as the platform principal: its existing
    // agency-grant rule (attendance security, out of Phase 1.2 scope) hides
    // own-agency employees from tenant HR, so the tenant HR token would only
    // see a 404 and prove nothing about the response shape.
    const r = await api('GET', path, { token: path.startsWith('/attendance/') ? await P() : tok });
    if (r.status >= 300) { bad.push(`${path} → HTTP ${r.status}`); continue; }
    const found = locatorsIn(r.body);
    if (found.length) bad.push(`${path}: ${found.slice(0, 3).join(', ')}`);
  }
  violation('NO_CONFIDENTIAL_LOCATOR', bad.length === 0, `locators exposed: ${bad.join(' | ')}`, { bad });
});

secTest('BD47-FLAGS-01', { area: 'storage', sec: ['SEC-16'], title: 'hasPhoto / hasFile / hasAvatar replace the locators (frontend compatibility)' }, async () => {
  const tok = await A();
  const e = await api('GET', `/employees/${ids.E_A4}`, { token: tok });
  assertOk(e, 'employee');
  const emp = e.body?.data ?? e.body;
  assert.equal(emp.hasPhoto, true, 'employee.hasPhoto');
  const d = await api('GET', `/documents/${ids.D_A1}`, { token: tok });
  assertOk(d, 'document');
  assert.equal((d.body?.data ?? d.body).hasFile, true, 'document.hasFile');
  const me = await api('GET', '/auth/me', { token: tok });
  assertOk(me, '/auth/me');
  assert.equal(me.body?.hasPhoto, true, '/auth/me hasPhoto');
});

secTest('BD47-PUBLIC-LOGO-KEPT-01', { area: 'storage', sec: ['SEC-16'], title: 'approved public logos keep their URL (positive control)' }, async () => {
  const r = await api('GET', `/agencies/${ids.AG_A1}`, { token: await A() });
  assertOk(r, 'agency');
  assert.equal((r.body?.data ?? r.body).logoUrl, ids.FILE_PUBLIC_LOGO, 'agency logoUrl changed');
});

secTest('BD47-ERROR-NO-LOCATOR-01', { area: 'storage', sec: ['SEC-16'], title: 'an error body does not echo a stored locator' }, async () => {
  const r = await api('GET', `/documents/${ids.D_C_MISSING}/file`, { token: await A() });
  need(r.status >= 400, `missing-file document unexpectedly served (HTTP ${r.status})`);
  violation('NO_CONFIDENTIAL_LOCATOR', !JSON.stringify(r.body ?? '').includes('/uploads/documents/'), 'error body contains the stored locator');
});

// ── BD-10: employee sharing does not imply document sharing ────────────────

secTest('BD10-EMPLOYEE-SHARED-01', { area: 'documents', sec: ['SEC-03', 'SEC-05'], title: 'shared employee is visible to the agency (positive control)' }, async () => {
  const r = await api('GET', `/employees/${ids.E_A4}`, { token: await AGRO() });
  assertOk(r, 'agency → shared employee');
});

secTest('BD10-DOCS-NOT-SHARED-01', { area: 'documents', sec: ['SEC-03', 'SEC-05'], title: 'shared employee: its documents are not listed, readable or downloadable by the agency' }, async () => {
  const tok = await AG();
  const l = await api('GET', `/documents?limit=200&entityType=EMPLOYEE&entityId=${ids.E_A4}`, { token: tok });
  noForeignData(l, ['D_A4_SHARED'], 'document list of the shared employee');
  const byEmp = await api('GET', `/employees/${ids.E_A4}/documents`, { token: tok });
  noForeignData(byEmp, ['D_A4_SHARED'], 'employee documents sub-resource');
  assertDenied(await api('GET', `/documents/${ids.D_A4_SHARED}`, { token: tok }), 'document detail');
  const f = await api('GET', `/documents/${ids.D_A4_SHARED}/file`, { token: tok });
  violation('FILES_REQUIRE_AUTHORIZATION', f.status >= 400 && !bytes(f).includes(Buffer.from('D_A4_SHARED')), `document bytes served to the agency (HTTP ${f.status})`);
  const z = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_A4_SHARED, ids.D_A4_ATT] } });
  violation('FILES_REQUIRE_AUTHORIZATION', !(z.status < 300 && (zipContains(z.buffer, 'placeholder D_A4_SHARED') || zipContains(z.buffer, 'placeholder D_A4_ATT'))), 'shared employee documents in the agency\'s bulk export');
});

secTest('BD10-ATTENDANCE-ATTACHMENT-01', { area: 'documents', sec: ['SEC-03', 'SEC-10'], title: 'shared employee: attendance attachments are not readable by the agency' }, async () => {
  const tok = await AG();
  const f = await api('GET', `/documents/${ids.D_A4_ATT}/file`, { token: tok });
  violation('FILES_REQUIRE_AUTHORIZATION', f.status >= 400 && !bytes(f).includes(Buffer.from('D_A4_ATT')), `attendance attachment served to the agency (HTTP ${f.status})`);
  const a = await api('GET', `/attendance/employees/${ids.E_A4}?year=2026&month=11`, { token: tok });
  noForeignData(a, ['D_A4_ATT'], 'attendance of the shared employee');
});

secTest('BD10-CONTRACT-REFERENCE-01', { area: 'documents', sec: ['SEC-03'], title: 'employee shared to an agency without document access: no contract document reference' }, async () => {
  // The agency user sees E_A4 through the sharing grant (BD10-EMPLOYEE-
  // SHARED-01) but holds no document capability (BD-10: sharing an employee
  // does not share its documents). Finance is NOT used here: its role is a
  // document reader in DOCUMENT_ACTION_RULES (unchanged role semantics).
  const r = await api('GET', `/employees/${ids.E_A4}/contracts`, { token: await AG() });
  if (r.status >= 400) {
    // The contracts sub-resource itself refused: no reference can leak.
    assertDenied(r, 'contracts of the shared employee as the agency');
    noForeignData(r, ['D_A4_SHARED'], 'contracts denial body');
  } else {
    const rows = listOf(r).length ? listOf(r) : (Array.isArray(r.body) ? r.body : []);
    const row = rows.find((c) => c.id === ids.C_A4_SHARED);
    if (row) {
      violation('NO_DOCUMENT_REFERENCE', !row.documentId && !row.document, `document reference returned without document access: ${JSON.stringify(row.document ?? row.documentId)}`);
    }
    noForeignData(r, ['D_A4_SHARED'], 'contracts of the shared employee');
  }
  // HR (documents:read) sees the link (positive control).
  const h = await api('GET', `/employees/${ids.E_A4}/contracts`, { token: await A() });
  assertOk(h, 'contracts of E_A4 as HR');
  const hr = (listOf(h).length ? listOf(h) : h.body).find((c) => c.id === ids.C_A4_SHARED);
  assert.equal(hr?.documentId, ids.D_A4_SHARED, 'HR lost the contract document link');
});

secTest('BD10-DOCS-HR-POSITIVE-01', { area: 'documents', sec: ['SEC-03'], title: 'tenant HR still reads the shared employee\'s documents (positive control)' }, async () => {
  const f = await api('GET', `/documents/${ids.D_A4_SHARED}/file`, { token: await A() });
  assertOk(f, 'HR document file');
  assert.ok(bytes(f).includes(Buffer.from('D_A4_SHARED')));
});
