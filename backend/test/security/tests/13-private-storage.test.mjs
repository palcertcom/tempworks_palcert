// Phase 1.1-C — private storage and document security completion.
//
//   REV-026 / SEC-16  static exposure, authorised file routes (documents and
//                     attachments), historical locators, public branding,
//                     response headers, read-only storage inventory
//   REV-027           action capabilities (attendance-only and
//                     employees:read-only principals, direct and indirect)
//   REV-028           tenant-scope compatibility matrix (OBSERVED, BD-01)
//   REV-029           owner-authoritative consistency (attendance split,
//                     owner moved to another tenant), read-only report
//   REV-030           existing inconsistent contract links
//   REV-031           bulk archive limits (suite server: 20 files,
//                     100 000 B per file, 200 000 B in total)
//   REV-032           restore vs permanent delete race
//   SEC-15            public application upload capability
//
// Every row used here is a dedicated *_C_* fixture row (seed-security.mjs);
// every file is synthetic.
import { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, payloadOf, containsId, multipart } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { zipContains } from '../lib/zip.mjs';
import { BACKEND_DIR, SERVER_CWD, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

after(async () => { await closeDb(); });

const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const P = () => tokenFor('U_PLATFORM');
const bytes = (r) => r.buffer ?? Buffer.alloc(0);
const has = (r, label) => bytes(r).includes(Buffer.from(`placeholder ${label}`));
const docRow = (id) => one(`SELECT id, notes, status, "tenantId", "entityId", "archivedAt", "deletedAt", "verifiedById" FROM documents WHERE id = $1`, [id]);
const PDF = (label) => Buffer.from(`%PDF-1.4\n% secfix public ${label}\n%%EOF\n`);

/** The private-file response contract (file-response.ts). */
function privateHeaders(r, what) {
  const cc = String(r.headers['cache-control'] ?? '');
  violation('PRIVATE_NO_STORE', /no-store/.test(cc) && /private/.test(cc), `${what}: Cache-Control is "${cc}"`, { status: r.status });
  violation('PRIVATE_NO_STORE', r.headers['x-content-type-options'] === 'nosniff', `${what}: nosniff missing`);
  violation('PRIVATE_NO_STORE', /sandbox/.test(String(r.headers['content-security-policy'] ?? '')), `${what}: sandboxing CSP missing`);
}

// ── REV-026 / SEC-16: the static /uploads route ─────────────────────────────
secTest('DOCC-STATIC-CONF-01', { area: 'storage', sec: ['SEC-16'], title: 'confidential files (new and historical locations) are not served by the anonymous static route' }, async () => {
  for (const [path, label] of [
    ['/uploads/documents/secfix/d_c_newkey.pdf', 'D_C_NEWKEY'],
    ['/uploads/secfix/d_a1.pdf', 'D_A1'],
    ['/uploads/finance/secfix/fra_c_a.pdf', 'FRA_C_A'],
    ['/uploads/vehicles/secfix/vd_c_a.pdf', 'VD_C_A'],
    ['/uploads/profile-notes/secfix/pna_c_a.pdf', 'PNA_C_A'],
    [`/uploads/employees/${ids.E_C_A}/work-history/wha_c_a.pdf`, 'WHA_C_A'],
  ]) {
    for (const m of ['GET', 'HEAD']) {
      const r = await api(m, path, { noPrefix: true });
      violation('FILES_REQUIRE_AUTHORIZATION', !has(r, label) && r.status === 404, `${m} ${path.split('/').slice(0, 3).join('/')}…: HTTP ${r.status}`, { status: r.status });
    }
  }
});

secTest('DOCC-STATIC-TRAVERSAL-01', { area: 'storage', sec: ['SEC-16'], title: 'encoded traversal through a public prefix cannot reach a confidential file' }, async () => {
  const pub = `/uploads/agencies/${ids.AG_A1}/logos`;
  for (const path of [
    `${pub}/%2e%2e/%2e%2e/%2e%2e/documents/secfix/d_c_newkey.pdf`,
    `${pub}/..%2f..%2f..%2fdocuments%2fsecfix%2fd_c_newkey.pdf`,
    `${pub}/%252e%252e/%252e%252e/%252e%252e/documents/secfix/d_c_newkey.pdf`,
    '/uploads/documents%2fsecfix%2fd_c_newkey.pdf',
  ]) {
    const r = await api('GET', path, { noPrefix: true });
    violation('FILES_REQUIRE_AUTHORIZATION', !has(r, 'D_C_NEWKEY') && r.status >= 400, `traversal probe served HTTP ${r.status}`, { status: r.status });
  }
});

secTest('DOCC-STATIC-PUBLIC-01', { area: 'storage', sec: ['SEC-16'], title: 'public branding (agency logo) stays publicly reachable through the static route' }, async () => {
  need(typeof ids.FILE_PUBLIC_LOGO === 'string', 'fixture logo path missing');
  const r = await api('GET', ids.FILE_PUBLIC_LOGO, { noPrefix: true });
  assertOk(r, 'anonymous GET of the agency logo');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.ok(bytes(r).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'logo bytes');
  const post = await api('POST', ids.FILE_PUBLIC_LOGO, { noPrefix: true, body: {} });
  assert.ok(post.status === 404, `POST to the static route must be refused, got ${post.status}`);
});

// BD-46 (approved 2026-12-04): personal images are private — the anonymous
// static route does not serve them (was decision probe BD46-PERSONAL-IMAGE-STATIC).
secTest('BD46-PERSONAL-IMAGE-STATIC-01', { area: 'storage', sec: ['SEC-16'], title: 'profile photos and avatars (new and historical paths) are not served by the anonymous static route' }, async () => {
  for (const path of [ids.FILE_PERSONAL_PHOTO, ids.FILE_EMP_PHOTO_A4, ids.FILE_AVATAR_A_HR, ids.FILE_AVATAR_LEGACY, ids.FILE_DRAFT_PHOTO]) {
    need(path, 'personal image fixture path missing');
    for (const m of ['GET', 'HEAD']) {
      const r = await api(m, path, { noPrefix: true });
      violation('FILES_REQUIRE_AUTHORIZATION', r.status === 404 && bytes(r).subarray(0, 4).toString('hex') !== '89504e47', `${m} ${path.split('/').slice(0, 3).join('/')}…: HTTP ${r.status}`, { status: r.status });
    }
  }
});

// ── REV-026: authorised document file route ─────────────────────────────────
secTest('DOCC-FILE-SAME-01', { area: 'storage', sec: ['SEC-16', 'SEC-02'], title: 'same-tenant authorised read of a private document: bytes, no-store, inline PDF; ?download=1 forces attachment' }, async () => {
  const tok = await A();
  const r = await api('GET', `/documents/${ids.D_C_NEWKEY}/file`, { token: tok });
  assertOk(r, 'GET /documents/D_C_NEWKEY/file');
  assert.ok(has(r, 'D_C_NEWKEY'), 'file bytes');
  privateHeaders(r, 'document file');
  assert.match(String(r.headers['content-disposition']), /^inline;/);
  const d = await api('GET', `/documents/${ids.D_C_NEWKEY}/file?download=1`, { token: tok });
  assertOk(d, 'download=1');
  assert.match(String(d.headers['content-disposition']), /^attachment;/);
  violation('NO_LOCATOR_DISCLOSURE', !/uploads|documents\/secfix/.test(String(d.headers['content-disposition'])), 'stored locator in Content-Disposition');
});

secTest('DOCC-FILE-HIST-01', { area: 'storage', sec: ['SEC-16'], title: 'historical locators (/uploads/<path> and bare key) stay readable through the authorised route' }, async () => {
  const tok = await A();
  for (const label of ['D_A1', 'D_C_BAREKEY']) {
    const r = await api('GET', `/documents/${ids[label]}/file`, { token: tok });
    assertOk(r, `historical ${label}`);
    assert.ok(has(r, label), `${label} bytes`);
  }
});

secTest('DOCC-FILE-ACTIVE-01', { area: 'storage', sec: ['SEC-16'], title: 'an HTML document is never served as active content' }, async () => {
  const r = await api('GET', `/documents/${ids.D_C_HTML}/file`, { token: await A() });
  assertOk(r, 'GET active-content document');
  violation('NO_ACTIVE_CONTENT', !/html|svg|xml|javascript/i.test(String(r.headers['content-type'])), `served as ${r.headers['content-type']}`);
  violation('NO_ACTIVE_CONTENT', /^attachment;/.test(String(r.headers['content-disposition'])), 'active content not forced to attachment');
  privateHeaders(r, 'active-content document');
});

secTest('DOCC-FILE-CROSS-01', { area: 'storage', sec: ['SEC-16', 'SEC-02'], title: 'cross-tenant and anonymous reads of a private document are refused' }, async () => {
  const x = await api('GET', `/documents/${ids.D_C_B_NEWKEY}/file`, { token: await A() });
  violation('NO_FOREIGN_DATA', !has(x, 'D_C_B_NEWKEY'), 'tenant-B file bytes returned to tenant A', { status: x.status });
  assertDenied(x, 'cross-tenant file');
  const anon = await api('GET', `/documents/${ids.D_C_NEWKEY}/file`);
  violation('FILES_REQUIRE_AUTHORIZATION', !has(anon, 'D_C_NEWKEY'), 'file bytes without a session', { status: anon.status });
  assertDenied(anon, 'anonymous file');
  assertOk(await api('GET', `/documents/${ids.D_C_B_NEWKEY}/file`, { token: await B() }), 'tenant B reads its own file (positive control)');
});

secTest('DOCC-FILE-MISSING-01', { area: 'storage', sec: ['SEC-16'], title: 'a missing stored file is a generic 404 that does not echo the locator' }, async () => {
  const r = await api('GET', `/documents/${ids.D_C_MISSING}/file`, { token: await A() });
  assert.equal(r.status, 404);
  violation('NO_LOCATOR_DISCLOSURE', !/d_c_does_not_exist|uploads/.test(r.text()), 'stored locator echoed in the error');
});

// ── REV-026: attachment file routes ─────────────────────────────────────────
const ATTACHMENTS = (t) => [
  ['finance', 'U_A_FINANCE', 'U_B_HR', `/finance/${ids[`FR_C_${t}`]}/attachments/${ids[`FRA_C_${t}`]}/file`, `FRA_C_${t}`],
  ['vehicle', 'U_A_HR', 'U_B_HR', `/vehicles/${ids[`VH_C_${t}`]}/documents/${ids[`VD_C_${t}`]}/file`, `VD_C_${t}`],
  ['work-history', 'U_A_HR', 'U_B_HR', `/employees/${ids[t === 'A' ? 'E_C_A' : 'E_B1']}/work-history/${ids[`WH_C_${t}`]}/attachments/${ids[`WHA_C_${t}`]}/file`, `WHA_C_${t}`],
  ['profile-note', 'U_A_HR', 'U_B_HR', `/profile-notes/attachments/${ids[`PNA_C_${t}`]}/file`, `PNA_C_${t}`],
];

secTest('DOCC-ATT-SAME-01', { area: 'storage', sec: ['SEC-16'], title: 'same-tenant authorised reads of finance, vehicle, work-history and profile-note attachments' }, async () => {
  for (const [kind, userA, , path, label] of ATTACHMENTS('A')) {
    const r = await api('GET', path, { token: await tokenFor(userA) });
    assertOk(r, `${kind} attachment (same tenant)`);
    assert.ok(has(r, label), `${kind} bytes`);
    privateHeaders(r, `${kind} attachment`);
  }
});

secTest('DOCC-ATT-CROSS-01', { area: 'storage', sec: ['SEC-16'], title: 'tenant-B attachments are not readable by tenant A; anonymous reads are refused' }, async () => {
  for (const [kind, userA, , path, label] of ATTACHMENTS('B')) {
    const r = await api('GET', path, { token: await tokenFor(userA) });
    violation('NO_FOREIGN_DATA', !has(r, label), `tenant-B ${kind} attachment bytes returned to tenant A`, { status: r.status });
    assertDenied(r, `cross-tenant ${kind}`);
  }
  for (const [kind, , , path, label] of ATTACHMENTS('A')) {
    const r = await api('GET', path);
    violation('FILES_REQUIRE_AUTHORIZATION', !has(r, label), `${kind} bytes without a session`, { status: r.status });
    assertDenied(r, `anonymous ${kind}`);
  }
});

secTest('DOCC-ATT-PATH-01', { area: 'storage', sec: ['SEC-16'], title: 'an attachment cannot be fetched through another parent (own employee + foreign entry)' }, async () => {
  const r = await api('GET', `/employees/${ids.E_C_A}/work-history/${ids.WH_C_B}/attachments/${ids.WHA_C_B}/file`, { token: await A() });
  violation('NO_FOREIGN_DATA', !has(r, 'WHA_C_B'), 'foreign work-history attachment via own employee path', { status: r.status });
  assertDenied(r, 'mismatched parent');
  const v = await api('GET', `/vehicles/${ids.VH_C_A}/documents/${ids.VD_C_B}/file`, { token: await A() });
  violation('NO_FOREIGN_DATA', !has(v, 'VD_C_B'), 'foreign vehicle document via own vehicle path', { status: v.status });
  assertDenied(v, 'mismatched vehicle parent');
});

// ── REV-027: action capabilities ────────────────────────────────────────────

// Phase 7A (BD-07): run fn while ONE permission is removed from ONE built-in
// role in the disposable database, then restore it exactly.
async function withoutRolePermission(roleName, permName, fn) {
  const removed = await q(`DELETE FROM role_permissions rp USING roles r, permissions p
      WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.name = $1 AND p.name = $2
      RETURNING rp."roleId", rp."permissionId"`, [roleName, permName]);
  need(removed.length === 1, `fixture: expected exactly one ${roleName}/${permName} grant, found ${removed.length}`);
  try { return await fn(); } finally {
    await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [removed[0].roleId, removed[0].permissionId]);
  }
}

// Phase 7A (BD-07, approved 2026-12-05): the purpose-limited CUSTOM roles
// (SECFIX Attendance Clerk / Employee Reader) are listed on no route, so under
// "role AND permission" they are refused outright — asserted below. The
// capability separation itself (attendance:read without documents:read;
// employees:read without documents:read) is exercised through the built-in,
// LISTED role Read Only with documents:read removed for the duration of the
// check (U_A_READONLY).
secTest('DOCC-CAP-ATTENDANCE-01', { area: 'documents', sec: ['SEC-02', 'BD-07'], title: 'attendance-only principal: reads own-tenant attendance documents only (custom role unlisted → refused; listed role without documents:read → attendance files only)' }, async () => {
  const clerk = await tokenFor('U_A_ATTCLERK');
  const c = await api('GET', `/documents/${ids.D_C_ATT_A}/file`, { token: clerk });
  violation('PERMISSION_ENFORCED', c.status === 403 && !has(c, 'D_C_ATT_A'), `custom role listed on no route (BD-07) read an attendance document: HTTP ${c.status}`);
  const checkAttendanceOnly = async (tok, who) => {
    const ok = await api('GET', `/documents/${ids.D_C_ATT_A}/file`, { token: tok });
    assertOk(ok, `attendance document (positive control, ${who})`);
    assert.ok(has(ok, 'D_C_ATT_A'));
    for (const label of ['D_C_NEWKEY', 'D_A_CAND', 'D_C_ATT_B']) {
      for (const suffix of ['', '/file']) {
        const r = await api('GET', `/documents/${ids[label]}${suffix}`, { token: tok });
        violation('PERMISSION_ENFORCED', !has(r, label) && !(r.status < 300 && containsId(r.body, ids[label])), `attendance-only principal (${who}) read ${label}${suffix}`, { status: r.status });
        assertDenied(r, `attendance-only ${who} ${label}${suffix}`, 'PERMISSION_ENFORCED');
      }
    }
    assertDenied(await api('GET', '/documents?limit=50', { token: tok }), `attendance-only general list (${who})`, 'PERMISSION_ENFORCED');
    const bulk = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_C_NEWKEY] } });
    violation('PERMISSION_ENFORCED', !(bulk.status < 300 && zipContains(bulk.buffer, 'placeholder D_C_NEWKEY')), `general document in an attendance-only archive (${who})`, { status: bulk.status });
  };
  await withoutRolePermission('Read Only', 'documents:read', async () => checkAttendanceOnly(await tokenFor('U_A_READONLY'), 'Read Only without documents:read'));
});

secTest('DOCC-CAP-ATTENDANCE-MUT-01', { area: 'documents', sec: ['SEC-02'], title: 'attendance-only principal cannot modify an attendance document of its own tenant' }, async () => {
  const tok = await tokenFor('U_A_ATTCLERK');
  for (const [m, path, body] of [
    ['PATCH', `/documents/${ids.D_C_ATT_A}`, { notes: 'secfix attendance clerk edit' }],
    ['POST', `/documents/${ids.D_C_ATT_A}/verify`, { action: 'VERIFY' }],
    ['POST', `/documents/${ids.D_C_ATT_A}/archive`, undefined],
    ['DELETE', `/documents/${ids.D_C_ATT_A}`, undefined],
  ]) {
    const before = await docRow(ids.D_C_ATT_A);
    const r = await api(m, path, { token: tok, body });
    rowUnchanged(before, await docRow(ids.D_C_ATT_A), r.status, `attendance clerk ${m}`, 'PERMISSION_ENFORCED');
    assertDenied(r, `attendance clerk ${m}`, 'PERMISSION_ENFORCED');
  }
  const m = multipart({ entityType: 'ATTENDANCE', entityId: ids.AT_A1, name: 'SECFIX attclerk upload', documentTypeId: ids.DOCTYPE_PASSPORT },
    { field: 'file', name: 'att.pdf', type: 'application/pdf', content: PDF('attclerk') });
  const up = await api('POST', '/documents/upload', { token: tok, raw: m.raw, headers: m.headers });
  const n = (await q(`SELECT count(*)::int n FROM documents WHERE name = 'SECFIX attclerk upload'`))[0].n;
  noForeignWrite(n, up.status, 'upload by an attendance-only principal', 'PERMISSION_ENFORCED');
});

secTest('DOCC-CAP-EMPREADER-01', { area: 'documents', sec: ['SEC-02', 'BD-07'], title: 'employees:read without documents:read gives no document access, directly or through the employee view (custom role unlisted → refused; listed role without documents:read → no documents)' }, async () => {
  const custom = await api('GET', `/employees/${ids.E_C_A}`, { token: await tokenFor('U_A_EMPREADER') });
  violation('PERMISSION_ENFORCED', custom.status === 403 && !containsId(custom.body, ids.D_C_NEWKEY), `custom role listed on no route (BD-07): GET /employees/:id → HTTP ${custom.status}`);
  await withoutRolePermission('Read Only', 'documents:read', async () => {
  const tok = await tokenFor('U_A_READONLY');
  const emp = await api('GET', `/employees/${ids.E_C_A}`, { token: tok });
  assertOk(emp, 'employee detail (positive control, Read Only without documents:read)');
  violation('PERMISSION_ENFORCED', !containsId(emp.body, ids.D_C_NEWKEY), 'document embedded in the employee detail', { status: emp.status });
  const docs = await api('GET', `/employees/${ids.E_C_A}/documents`, { token: tok });
  violation('PERMISSION_ENFORCED', !containsId(docs.body, ids.D_C_NEWKEY), 'documents listed through the employee view', { status: docs.status });
  const f = await api('GET', `/documents/${ids.D_C_NEWKEY}/file`, { token: tok });
  violation('PERMISSION_ENFORCED', !has(f, 'D_C_NEWKEY'), 'document bytes to an employees:read-only principal', { status: f.status });
  assertDenied(f, 'employees:read-only file', 'PERMISSION_ENFORCED');
  });
});

// ── REV-029: owner-authoritative consistency ────────────────────────────────
secTest('DOCC-OWNER-ATT-SPLIT-01', { area: 'documents', sec: ['SEC-13'], title: 'a document of an attendance record whose tenant disagrees with its employee is not authorised for either tenant' }, async () => {
  for (const [who, tok] of [['tenant A', await A()], ['tenant B', await B()]]) {
    const list = listOf(await api('GET', '/documents?limit=500&search=D_C_ATT_SPLIT', { token: tok }));
    violation('NO_FOREIGN_DATA', !containsId(list, ids.D_C_ATT_SPLIT), `conflicting attendance document listed to ${who}`);
    const r = await api('GET', `/documents/${ids.D_C_ATT_SPLIT}/file`, { token: tok });
    violation('NO_FOREIGN_DATA', !has(r, 'D_C_ATT_SPLIT'), `conflicting attendance document bytes to ${who}`, { status: r.status });
    assertDenied(r, `${who} file of conflicting attendance document`);
  }
  assertOk(await api('GET', `/documents/${ids.D_C_ATT_SPLIT}/file`, { token: await P() }), 'platform reaches it (review path)');
});

secTest('DOCC-OWNER-MOVE-01', { area: 'documents', sec: ['SEC-13'], title: 'after the owner moves to another tenant, the old tenant loses list, detail, file and employee-view access' }, async () => {
  const tok = await A();
  assertOk(await api('GET', `/documents/${ids.D_C_MOVE}/file`, { token: tok }), 'before the move (positive control)');
  // Documented fixture-level step: the owner is reassigned to tenant B
  // directly (no tenant-transfer API exists); the document row is untouched.
  await q(`UPDATE employees SET "tenantId" = $1, "agencyId" = $2 WHERE id = $3`, [ids.T_B, ids.AG_B1, ids.E_C_MOVE]);
  const f = await api('GET', `/documents/${ids.D_C_MOVE}/file`, { token: tok });
  violation('NO_FOREIGN_DATA', !has(f, 'D_C_MOVE'), 'file of a moved owner still served to the old tenant', { status: f.status });
  assertDenied(f, 'file after move');
  assertDenied(await api('GET', `/documents/${ids.D_C_MOVE}`, { token: tok }), 'detail after move');
  const list = listOf(await api('GET', '/documents?limit=500&search=D_C_MOVE', { token: tok }));
  violation('NO_FOREIGN_DATA', !containsId(list, ids.D_C_MOVE), 'moved-owner document still listed');
  // The new tenant does not gain it either while the row's tenant conflicts.
  const fb = await api('GET', `/documents/${ids.D_C_MOVE}/file`, { token: await B() });
  violation('NO_FOREIGN_DATA', !has(fb, 'D_C_MOVE'), 'conflicting document served to the new owner tenant', { status: fb.status });
});

function runCompiledScript(rel, args = [], env = {}) {
  const creds = readEnvFile();
  const url = dbUrl(creds, APPROVED_DATABASES.main);
  try {
    const out = execFileSync(process.execPath, [join(BACKEND_DIR, 'dist', rel), ...args], {
      cwd: SERVER_CWD, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url, ...env },
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') };
  }
}

const snapshot = () => q(`SELECT md5(string_agg(t, '|' ORDER BY t)) h FROM (
  SELECT d.id || coalesce(d."fileUrl",'') || coalesce(d."tenantId",'') || coalesce(d."deletedAt"::text,'') AS t FROM documents d
  UNION ALL SELECT c.id || coalesce(c."documentId",'') FROM employment_contracts c
  UNION ALL SELECT a.id || coalesce(a."logoUrl",'') FROM agencies a) s`).then((r) => r[0].h);

secTest('DOCC-OWNER-REPORT-01', { area: 'documents', sec: ['SEC-13'], title: 'the inconsistency report finds the synthetic conflicts and changes nothing' }, async () => {
  const before = await snapshot();
  const r = runCompiledScript('scripts/saas/document-tenant-inconsistency-report.js', ['--ids']);
  need(r.code === 0, `report failed: ${(r.err || '').slice(0, 200)}`);
  const rep = JSON.parse(r.out);
  assert.ok(rep.categories.ATTENDANCE_SPLIT.ids.includes(ids.D_C_ATT_SPLIT), 'ATTENDANCE_SPLIT');
  assert.ok(rep.categories.CONTRACT_FOREIGN_DOC.ids.includes(ids.C_C_FOREIGN), 'CONTRACT_FOREIGN_DOC (other tenant)');
  assert.ok(rep.categories.CONTRACT_FOREIGN_DOC.ids.includes(ids.C_C_OTHER_EMP), 'CONTRACT_FOREIGN_DOC (other employee)');
  assert.ok(rep.categories.CONTRACT_DOC_DELETED.ids.includes(ids.C_C_DELETED), 'CONTRACT_DOC_DELETED');
  violation('READ_ONLY_TOOL', (await snapshot()) === before, 'the report changed data');
});

// ── REV-026: read-only storage inventory ────────────────────────────────────
secTest('DOCC-INVENTORY-01', { area: 'storage', sec: ['SEC-16'], title: 'storage inventory classifies the synthetic objects and changes nothing' }, async () => {
  const before = await snapshot();
  const r = runCompiledScript('scripts/saas/storage-asset-inventory.js', ['--ids', '--local-root', join(SERVER_CWD, 'uploads')]);
  need(r.code === 0, `inventory failed: ${(r.err || '').slice(0, 200)}`);
  const rep = JSON.parse(r.out);
  assert.equal(rep.readOnly, true);
  const f = rep.findings;
  const ref = (label) => `documents.fileUrl:${ids[label]}`;
  assert.ok(f.MISSING_LOCAL.ids.includes(ref('D_C_MISSING')), 'MISSING_LOCAL');
  assert.ok(f.SYMLINK_LOCAL.ids.includes(ref('D_P_A_SYMLINK')), 'SYMLINK_LOCAL');
  assert.ok(f.UNRECOGNIZED.ids.includes(ref('D_A_SSRF')) && f.UNRECOGNIZED.ids.includes(ref('D_A_TRAVERSAL')), 'UNRECOGNIZED');
  assert.ok(f.MULTI_REFERENCED.ids.some((g) => g.includes(ids.D_C_DUP) && g.includes(ids.D_C_NEWKEY)), 'MULTI_REFERENCED');
  assert.ok(rep.sources['agencies.logoUrl'].byClass['public-asset'].ids.includes(`agencies.logoUrl:${ids.AG_A1}`), 'logo is a public asset');
  assert.ok(rep.sources['applicants.photoUrl'].byClass['personal-image'].count >= 1, 'photo is a personal image');
  assert.ok(rep.sources['documents.fileUrl'].byFormat.UPLOADS_PATH.count > 0 && rep.sources['documents.fileUrl'].byFormat.BARE_KEY.count >= 1, 'historical formats');
  for (const s of ['financial_record_attachments.fileUrl', 'vehicle_documents.fileUrl', 'employee_work_history_attachments.fileUrl', 'profile_note_attachments.fileUrl']) {
    assert.ok(rep.sources[s].byClass.confidential.count >= 2, `${s} confidential`);
  }
  violation('NO_LOCATOR_DISCLOSURE', !/d_c_newkey|secfix-logo|\/uploads\//.test(r.out), 'inventory output contains file names or locators');
  violation('READ_ONLY_TOOL', (await snapshot()) === before, 'the inventory changed data');
  const remote = runCompiledScript('scripts/saas/storage-asset-inventory.js', [], { DATABASE_URL: 'postgresql://secfix@db.example.invalid:5432/secfix' });
  violation('READ_ONLY_TOOL', remote.code !== 0 && /Refusing a non-loopback/.test(remote.err), 'inventory accepted a non-loopback database without --allow-remote');
  const acl = runCompiledScript('scripts/saas/storage-asset-inventory.js', ['--remote-check']);
  violation('READ_ONLY_TOOL', acl.code !== 0 && /confirm-non-production/.test(acl.err), 'remote ACL probe ran without --confirm-non-production');
});

// ── REV-030: existing contract links ────────────────────────────────────────
secTest('DOCC-CONTRACT-LINKS-01', { area: 'documents', sec: ['SEC-18'], title: 'contracts revalidate existing links: foreign, other-employee and deleted documents are withheld, not rewritten' }, async () => {
  const tok = await A();
  const before = await q(`SELECT id, "documentId" FROM employment_contracts WHERE id = ANY($1) ORDER BY id`, [[ids.C_C_OK, ids.C_C_OTHER_EMP, ids.C_C_FOREIGN, ids.C_C_DELETED]]);
  const byId = {};
  for (const emp of ['E_C_A', 'E_C_A2', 'E_A1']) {
    const r = await api('GET', `/employees/${ids[emp]}/contracts`, { token: tok });
    assertOk(r, `contracts of ${emp}`);
    for (const c of listOf(r)) byId[c.id] = c;
    violation('NO_LOCATOR_DISCLOSURE', !/fileUrl|\/uploads\//.test(JSON.stringify(r.body)), `storage locator in contracts of ${emp}`);
  }
  const ok = byId[ids.C_C_OK];
  need(ok, 'C_C_OK not returned');
  assert.equal(ok.documentLinkStatus, 'OK');
  assert.equal(ok.document?.id, ids.D_C_NEWKEY);
  for (const [label, doc] of [['C_C_OTHER_EMP', 'D_C_NEWKEY'], ['C_C_FOREIGN', 'D_C_B_NEWKEY'], ['C_C_DELETED', 'D_A_DELETED']]) {
    const c = byId[ids[label]];
    need(c, `${label} not returned`);
    violation('NO_FOREIGN_REFERENCE', c.documentLinkStatus === 'UNAVAILABLE' && c.documentId === null && c.document === null,
      `${label}: link to ${doc} exposed (${c.documentLinkStatus})`, { leaked: [doc] });
    if (label !== 'C_C_OTHER_EMP') violation('NO_FOREIGN_REFERENCE', !containsId(c, ids[doc]), `${label}: ${doc} id present`);
  }
  const afterRows = await q(`SELECT id, "documentId" FROM employment_contracts WHERE id = ANY($1) ORDER BY id`, [[ids.C_C_OK, ids.C_C_OTHER_EMP, ids.C_C_FOREIGN, ids.C_C_DELETED]]);
  violation('READ_ONLY_TOOL', JSON.stringify(afterRows) === JSON.stringify(before), 'stored contract links were rewritten on read');
});

// ── REV-031: bulk archive limits ────────────────────────────────────────────
secTest('DOCC-BULK-LIMITS-01', { area: 'documents', sec: ['SEC-02'], title: 'bulk archives enforce file-count, per-file and aggregate limits (stored and actual sizes) and recover afterwards' }, async () => {
  const tok = await A();
  const tooMany = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const cases = [
    ['count', tooMany, 'DOCUMENT.BULK_TOO_MANY_FILES'],
    ['aggregate (stored sizes)', [ids.D_C_BULK_BIG1, ids.D_C_BULK_BIG2], 'DOCUMENT.BULK_TOO_LARGE'],
    ['per-file (stored size)', [ids.D_C_BULK_HUGEFILE], 'DOCUMENT.BULK_FILE_TOO_LARGE'],
    ['per-file (actual bytes)', [ids.D_C_BULK_LIAR], 'DOCUMENT.BULK_FILE_TOO_LARGE'],
  ];
  for (const [what, list, code] of cases) {
    const r = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: list } });
    violation('RESOURCE_LIMIT', r.status === 413 && r.body?.code === code, `${what}: expected 413 ${code}, got HTTP ${r.status} ${r.body?.code ?? ''}`, { status: r.status });
  }
  const ok = await api('POST', '/documents/bulk-download', { token: tok, body: { ids: [ids.D_C_NEWKEY, ids.D_C_BAREKEY] } });
  assertOk(ok, 'archive within limits after refused requests (counters released)');
  assert.ok(zipContains(ok.buffer, 'placeholder D_C_NEWKEY') && zipContains(ok.buffer, 'placeholder D_C_BAREKEY'), 'archive content');
  privateHeaders(ok, 'bulk archive');
});

// ── REV-032: races ──────────────────────────────────────────────────────────
secTest('DOCC-RACE-RESTORE-PURGE-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'concurrent restore and permanent delete of one document: exactly one wins, state is consistent' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  need(await docRow(ids.D_C_RACE_RB).then((r) => r?.deletedAt), 'D_C_RACE_RB is not soft-deleted');
  const [restore, purge] = await Promise.all([
    api('POST', `/recycle-bin/DOCUMENT/${ids.D_C_RACE_RB}/restore`, { token: tok, body: { reason: 'secfix race restore' } }),
    api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_C_RACE_RB}`, { token: tok, body: { reason: 'secfix race purge' } }),
  ]);
  const ok = (r) => r.status >= 200 && r.status < 300;
  const row = await docRow(ids.D_C_RACE_RB);
  const purged = ok(purge) && (payloadOf(purge)?.deleted?.document ?? 0) === 1;
  violation('ATOMIC_LIFECYCLE', !(ok(restore) && purged), `both restore (${restore.status}) and purge (${purge.status}) reported success`);
  violation('ATOMIC_LIFECYCLE', ok(restore) || purged, `neither operation succeeded (restore ${restore.status}, purge ${purge.status})`);
  if (ok(restore)) violation('ATOMIC_LIFECYCLE', row && row.deletedAt === null, 'restore reported success but the row is not live');
  if (purged) violation('ATOMIC_LIFECYCLE', !row, 'purge reported success but the row still exists');
});

// ── SEC-15: public application upload capability ────────────────────────────
async function submitApplication(tag) {
  const r = await api('POST', '/applicants/public/submit', { body: {
    firstName: 'Secfix', lastName: `Applicant ${tag}`, email: `secfix-public-${tag}@secfix.test`, phone: '+000 0000 0009', nationality: 'Testland',
  } });
  setupOkStatus(r, 'public submit');
  return payloadOf(r);
}
function setupOkStatus(r, what) { need(r.status >= 200 && r.status < 300, `setup: ${what} failed with HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 160)}`); }
const uploadForm = (fields, label) => multipart({ name: `SECFIX public ${label}`, documentTypeName: 'Passport', ...fields },
  { field: 'file', name: `${label}.pdf`, type: 'application/pdf', content: PDF(label) });
const countByName = async (label) => (await q(`SELECT count(*)::int n FROM documents WHERE name = $1`, [`SECFIX public ${label}`]))[0].n;

secTest('DOCC-PUBLIC-UPLOAD-01', { area: 'documents', sec: ['SEC-15'], title: 'public upload needs the capability issued for that application: none, foreign, tampered and expired tokens are refused' }, async () => {
  const mine = await submitApplication('cap1');
  need(mine?.id && typeof mine.uploadToken === 'string', 'submit response carries no upload capability');
  const [v, exp, sig] = mine.uploadToken.split('.');
  const tampered = `${v}.${exp}.${sig.slice(0, -2)}${sig.endsWith('AA') ? 'BB' : 'AA'}`;
  const expired = `${v}.${Math.floor(Date.now() / 1000) - 60}.${sig}`;
  for (const [what, fields, label] of [
    ['no token, existing applicant', { entityId: ids.AP_B_CAND }, 'cap-none'],
    ['own token, other applicant', { entityId: ids.AP_B_CAND, uploadToken: mine.uploadToken }, 'cap-foreign'],
    ['tampered token', { entityId: mine.id, uploadToken: tampered }, 'cap-tampered'],
    ['expired token', { entityId: mine.id, uploadToken: expired }, 'cap-expired'],
    ['malformed token', { entityId: mine.id, uploadToken: 'v1.x.y' }, 'cap-malformed'],
  ]) {
    const m = uploadForm(fields, label);
    const r = await api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers });
    noForeignWrite(await countByName(label), r.status, `public upload (${what})`, 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN');
    violation('PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN', r.status === 403, `${what}: expected 403, got HTTP ${r.status}`, { status: r.status });
  }
});

secTest('DOCC-PUBLIC-UPLOAD-OK-01', { area: 'documents', sec: ['SEC-15'], title: 'the application\'s own capability uploads a document to that application (public apply flow preserved)' }, async () => {
  const mine = await submitApplication('cap2');
  need(mine?.id && mine.uploadToken, 'submit response carries no upload capability');
  const m = uploadForm({ entityId: mine.id, uploadToken: mine.uploadToken }, 'cap-ok');
  const r = await api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers });
  assertOk(r, 'public upload with the issued capability');
  const row = await one(`SELECT "entityId", "entityType"::text et FROM documents WHERE name = 'SECFIX public cap-ok'`);
  assert.equal(row?.entityId, mine.id);
  assert.equal(row?.et, 'APPLICANT');
});

secTest('DOCC-PUBLIC-PHOTO-01', { area: 'documents', sec: ['SEC-15'], title: 'the public photo path cannot replace another applicant\'s photo' }, async () => {
  const mine = await submitApplication('cap3');
  need(mine?.uploadToken, 'submit response carries no upload capability');
  const before = await one(`SELECT "photoUrl" FROM applicants WHERE id = $1`, [ids.AP_A_CAND]);
  for (const fields of [{ entityId: ids.AP_A_CAND }, { entityId: ids.AP_A_CAND, uploadToken: mine.uploadToken }]) {
    const m = multipart({ name: 'Profile Photo', documentTypeName: 'Profile Photo', ...fields },
      { field: 'file', name: 'photo.png', type: 'image/png', content: Buffer.from('89504e470d0a1a0a', 'hex') });
    const r = await api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers });
    rowUnchanged(before, await one(`SELECT "photoUrl" FROM applicants WHERE id = $1`, [ids.AP_A_CAND]), r.status, 'photo of another applicant replaced', 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN');
    assertDenied(r, 'foreign photo replacement', 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN');
  }
});

// ── REV-028: tenant-scope compatibility matrix (BD-01 / BD-05 approved) ─────
// Was decision probe BD01-DOC-SCOPE-MATRIX. With BD-01 and BD-05 decided the
// list and by-id paths must agree for every principal: platform authority
// only from PlatformAdmin, a selection only narrows, a foreign selection is
// rejected (403) and never silently replaced.
secTest('BD01-DOC-SCOPE-MATRIX-01', { area: 'documents', sec: ['SEC-11', 'SEC-05'], title: 'document list and by-id scope agree for platform, tenant System Admin, multi-membership, explicit filter and All Tenants' }, async (ctx) => {
  const listed = async (tok, path, label) => { const r = await api('GET', path, { token: tok }); return { r, has: containsId(listOf(r), ids[label]) }; };
  const p = await P(); const sa = await tokenFor('U_A_SYSADMIN'); const multi = await tokenFor('U_MULTI'); const a = await A();
  const bad = [];
  const check = (cond, what) => { ctx.note(`${cond ? 'ok ' : 'BAD'} ${what}`); if (!cond) bad.push(what); };
  const pf = await listed(p, `/documents?limit=500&search=D_B1&tenantId=${ids.T_B}`, 'D_B1');
  check(pf.r.status === 200 && pf.has, 'platform, tenant B selected: D_B1 listed');
  check((await api('GET', `/documents/${ids.D_B1}`, { token: p })).status === 200, 'platform by-id D_B1 allowed');
  const saf = await listed(sa, `/documents?limit=500&search=D_B1&tenantId=${ids.T_B}`, 'D_B1');
  check(saf.r.status === 403 && !saf.has, 'tenant System Admin, tenant B selected: 403, nothing listed');
  check([403, 404].includes((await api('GET', `/documents/${ids.D_B1}`, { token: sa })).status), 'tenant System Admin by-id D_B1 denied');
  const m = await listed(multi, '/documents?limit=500&search=D_B1', 'D_B1');
  check(m.r.status === 200 && !m.has, 'multi-membership (tenant A selected): D_B1 not listed');
  const hf = await listed(a, `/documents?limit=500&search=D_B1&tenantId=${ids.T_B}`, 'D_B1');
  check(hf.r.status === 403 && !hf.has, 'tenant HR, tenant B selected: 403, nothing listed');
  check([403, 404].includes((await api('GET', `/documents/${ids.D_B1}`, { token: a })).status), 'tenant HR by-id D_B1 denied');
  const own = await listed(a, '/documents?limit=500&search=D_A1', 'D_A1');
  check(own.r.status === 200 && own.has, 'tenant HR All Tenants: own document listed');
  violation('LIST_BYID_SCOPE_AGREE', bad.length === 0, `scope matrix disagreements: ${bad.join('; ')}`, { bad });
});
