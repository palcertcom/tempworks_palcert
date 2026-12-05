// Phase 2 Package C — functional acceptance tests.
//   TW-007 expired-document counter (BD-22, BD-05): one Europe/Bratislava
//          expiry rule; dashboard counter = Documents & Compliance list = KPI
//   TW-009 verification: owner kept after verify / reject; controlled
//          "return to pending" (BD-24)
//
// The pure clock / DST cases of the expiry rule run with fixed clocks in
// selftest/document-expiry.selftest.mjs. Here the server runs on the real
// clock, so the dated documents are placed relative to today's date in
// Europe/Bratislava (computed by the test, independent of the process TZ).
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, login, payloadOf, multipart } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, docTypes, employee, applicant, document, responseTotal, codeOf, rowOf, cloneRow } from '../lib/phase2.mjs';

after(closeDb);

const DAY = 86_400_000;
function bratislavaToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day);
}
/** A date-only expiry `offset` days from today (Bratislava), stored as UTC midnight like the API does. */
const day = (offset) => new Date(bratislavaToday() + offset * DAY);

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    P.TODAY0 = bratislavaToday();
    const t = await docTypes();
    P.TX = t.X;
    P.TYPE_NAME = (await one('SELECT name FROM document_types WHERE id = $1', [P.TX])).name;
    P.E = await employee('C_E', { tenant: 'A', agency: 'AG_A1', firstName: 'Zephyrine', lastName: 'Expiro' });
    P.E_DEL = await employee('C_E_DEL', { tenant: 'A', agency: 'AG_A1', firstName: 'Zephyrine', lastName: 'Expirogone', deleted: true });
    P.EB = await employee('C_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Zephyrine', lastName: 'Expirob' });
    const d = (label, extra) => document(label, { tenant: 'A', ownerId: P.E, typeId: P.TX, status: 'VERIFIED', ...extra });
    P.TODAY = await d('C_TODAY', { expiryDate: day(0) });
    P.YEST = await d('C_YEST', { expiryDate: day(-1) });
    P.FUT = await d('C_FUT', { expiryDate: day(10) });
    P.FAR = await d('C_FAR', { expiryDate: day(400) });
    P.NONE = await d('C_NONE', { expiryDate: null });
    P.ARCH = await d('C_ARCH', { expiryDate: day(-3), extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.DELETED = await d('C_DELETED', { expiryDate: day(-3), extra: { deletedAt: new Date(Date.now() - DAY) } });
    P.OLD = await d('C_OLD', { expiryDate: day(-20), extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.NEW = await d('C_NEW', { expiryDate: day(30), status: 'PENDING', extra: { renewedFromId: P.OLD } });
    P.DELOWNER = await document('C_DELOWNER', { tenant: 'A', ownerId: P.E_DEL, typeId: P.TX, status: 'VERIFIED', expiryDate: day(-2) });
    P.B_YEST = await document('C_B_YEST', { tenant: 'B', ownerId: P.EB, typeId: P.TX, status: 'VERIFIED', expiryDate: day(-1) });
    // TW-009 documents
    P.V_PEND = await d('C_V_PEND', { status: 'PENDING' });
    P.V_PEND2 = await d('C_V_PEND2', { status: 'PENDING' });
    P.R_VER = await d('C_R_VER', { status: 'VERIFIED' });
    P.R_REJ = await d('C_R_REJ', { status: 'REJECTED', extra: { rejectionReason: 'synthetic rejection' } });
    P.R_RACE = await d('C_R_RACE', { status: 'VERIFIED' });
    P.R_PEND = await d('C_R_PEND', { status: 'PENDING' });
    P.R_ARCH = await d('C_R_ARCH', { status: 'VERIFIED', extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.R_WF = await d('C_R_WF', { status: 'VERIFIED' });
    P.R_B = await document('C_R_B', { tenant: 'B', ownerId: P.EB, typeId: P.TX, status: 'VERIFIED' });
    // TW-009A: applicant- and candidate-owned documents
    P.AP = await applicant('C_AP', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Quillon', lastName: 'Verifap' });
    P.CA = await applicant('C_CA', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Quillon', lastName: 'Verifcand' });
    P.V_AP = await document('C_V_AP', { tenant: 'A', ownerId: P.AP, ownerType: 'APPLICANT', typeId: P.TX, status: 'PENDING' });
    P.V_CA = await document('C_V_CA', { tenant: 'A', ownerId: P.CA, ownerType: 'APPLICANT', typeId: P.TX, status: 'PENDING' });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const ADMIN = () => tokenFor('U_A_SYSADMIN');
const enc = encodeURIComponent;
const docs = (query, token) => api('GET', `/documents?${query}`, { token });
const kpis = (query, token) => api('GET', `/documents/kpis?${query}`, { token });
const idSet = (r) => new Set(listOf(r).map((x) => x.id));
const kpiOf = (r) => payloadOf(r) ?? r.body;
async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
function sameSet(got, want, what) {
  const missing = [...want].filter((x) => !got.has(x));
  const extra = [...got].filter((x) => !want.has(x));
  assert.ok(missing.length === 0 && extra.length === 0, `${what}: missing ${missing.length}, unexpected ${extra.length}`);
}
function sameDayGuard() {
  need(bratislavaToday() === P.TODAY0, 'the Bratislava date changed during the run (midnight) — rerun');
}

// ── TW-007 ─────────────────────────────────────────────────────────────────

secTest('FN-EXPIRY-LIST-01', { area: 'documents', sec: ['TW-007', 'BD-22'], title: 'expired list: yesterday yes; today, future and missing no; archived, deleted, deleted-owner and renewed predecessor excluded' }, async () => {
  sameDayGuard();
  const r = await docs(`status=EXPIRED&search=Zephyrine&limit=100`, await A());
  assertOk(r, 'expired list');
  sameSet(idSet(r), new Set([P.YEST]), 'expired set for the synthetic owner');
  assert.equal(responseTotal(r), 1);
  // The archived view still shows archived expired documents (history).
  const arch = await docs(`status=EXPIRED&search=Zephyrine&archived=archived&limit=100`, await A());
  sameSet(idSet(arch), new Set([P.ARCH, P.OLD]), 'archived expired documents (history view)');
});

secTest('FN-EXPIRY-SOON-01', { area: 'documents', sec: ['TW-007', 'BD-22'], title: 'expiring soon: today (still valid), +10, renewal +30; not +400, not expired, not missing' }, async () => {
  sameDayGuard();
  const r = await docs(`status=EXPIRING_SOON&search=Zephyrine&limit=100`, await A());
  assertOk(r, 'expiring-soon list');
  const got = idSet(r);
  for (const id of [P.TODAY, P.FUT, P.NEW]) assert.ok(got.has(id), 'an expiring-soon document is missing');
  for (const id of [P.YEST, P.FAR, P.NONE, P.ARCH, P.OLD, P.DELOWNER]) assert.ok(!got.has(id), 'a document outside the window is listed');
});

secTest('FN-EXPIRY-KPI-01', { area: 'documents', sec: ['TW-007', 'BD-22'], title: 'KPI tiles use the same rule as the list (filtered by owner search)' }, async () => {
  sameDayGuard();
  const token = await A();
  const k = kpiOf(await kpis('search=Zephyrine', token));
  const ex = await docs('status=EXPIRED&search=Zephyrine&limit=1', token);
  const so = await docs('status=EXPIRING_SOON&search=Zephyrine&limit=1', token);
  assert.equal(k.expired, responseTotal(ex), 'KPI expired = list');
  assert.equal(k.expiringSoon, responseTotal(so), 'KPI expiring soon = list');
});

secTest('FN-EXPIRY-DASHBOARD-01', { area: 'reports', sec: ['TW-007', 'BD-22'], title: 'dashboard counters = D&C list = KPI for the same caller; widget rows come from that list' }, async () => {
  sameDayGuard();
  for (const label of ['U_A_HR', 'U_A_COMPLIANCE', 'U_A_READONLY']) {
    const token = await tokenFor(label);
    const dash = await api('GET', '/reports/dashboard', { token });
    assertOk(dash, `${label} dashboard`);
    const body = payloadOf(dash) ?? dash.body;
    const ex = await docs('status=EXPIRED&limit=100', token);
    const so = await docs('status=EXPIRING_SOON&limit=1', token);
    assertOk(ex, `${label} expired list`);
    assert.equal(body.documents.expiredUnrenewedCount, responseTotal(ex), `${label}: dashboard expired = list total`);
    assert.equal(body.documents.expiringSoon, responseTotal(so), `${label}: dashboard expiring soon = list total`);
    const k = kpiOf(await kpis('', token));
    assert.equal(k.expired, responseTotal(ex), `${label}: D&C KPI expired = list total`);
    const listIds = idSet(ex);
    assert.equal(body.expiredDocuments.length, Math.min(5, responseTotal(ex)));
    for (const w of body.expiredDocuments) assert.ok(listIds.has(w.id), `${label}: widget row not in the expired list`);
    violation('NO_FOREIGN_DATA', !body.expiredDocuments.some((w) => w.id === P.B_YEST), 'tenant-B document on a tenant-A dashboard');
  }
});

secTest('FN-EXPIRY-EXCLUSIONS-01', { area: 'reports', sec: ['TW-007', 'BD-22'], title: 'archived, deleted, deleted-owner, renewed predecessor and vehicle documents never reach the counter' }, async () => {
  sameDayGuard();
  const token = await A();
  const before = (payloadOf(await api('GET', '/reports/dashboard', { token })) ?? {}).documents?.expiredUnrenewedCount;
  need(typeof before === 'number', 'dashboard counter missing');
  // Vehicle documents are separate: an expired vehicle document changes nothing.
  await cloneRow('vehicle_documents', ids.VD_C_A, { id: p2id('C_VD_EXPIRED'), name: 'P2 vehicle expired', expiryDate: day(-5), updatedAt: new Date() });
  // A new archived / deleted / deleted-owner expired document changes nothing either.
  await document('C_X_ARCH2', { tenant: 'A', ownerId: P.E, typeId: P.TX, expiryDate: day(-4), extra: { archivedAt: new Date() } });
  await document('C_X_DEL2', { tenant: 'A', ownerId: P.E, typeId: P.TX, expiryDate: day(-4), extra: { deletedAt: new Date() } });
  await document('C_X_DELOWN2', { tenant: 'A', ownerId: P.E_DEL, typeId: P.TX, expiryDate: day(-4) });
  const after1 = (payloadOf(await api('GET', '/reports/dashboard', { token })) ?? {}).documents?.expiredUnrenewedCount;
  assert.equal(after1, before, 'an excluded document changed the dashboard counter');
  // Positive control: a live expired document increments it by one.
  await document('C_X_LIVE', { tenant: 'A', ownerId: P.E, typeId: P.TX, expiryDate: day(-4) });
  const after2 = (payloadOf(await api('GET', '/reports/dashboard', { token })) ?? {}).documents?.expiredUnrenewedCount;
  assert.equal(after2, before + 1, 'a live expired document must be counted');
  // Renewal: archiving the expired original (what renew does) decrements it.
  await q(`UPDATE documents SET "archivedAt" = now() WHERE id = $1`, [p2id('C_X_LIVE')]);
  const after3 = (payloadOf(await api('GET', '/reports/dashboard', { token })) ?? {}).documents?.expiredUnrenewedCount;
  assert.equal(after3, before, 'the archived (renewed) original must leave the counter');
});

secTest('FN-EXPIRY-TENANTS-01', { area: 'reports', sec: ['TW-007', 'BD-05'], title: 'single tenant, platform tenant selection and multi-tenant aggregation: counter = list' }, async () => {
  sameDayGuard();
  // Platform administrator selecting tenant B on the dashboard.
  const plat = await sessionToken('U_PLATFORM');
  const dash = await api('GET', `/reports/dashboard?tenantId=${ids.T_B}`, { token: plat });
  assertOk(dash, 'platform dashboard for tenant B');
  const body = payloadOf(dash) ?? dash.body;
  assert.equal(body.documents.tenantId, ids.T_B, 'the counters report the tenant they were computed for (card link)');
  const lb = await docs(`status=EXPIRED&tenantId=${ids.T_B}&limit=500`, plat);
  assert.equal(body.documents.expiredUnrenewedCount, responseTotal(lb), 'platform: dashboard (tenant B) = list (tenant B)');
  assert.ok(idSet(lb).has(P.B_YEST), 'tenant-B expired document missing');
  // Multi-tenant user: the D&C counter aggregated over the authorized tenants = the aggregated list.
  const multi = await sessionToken('U_MULTI');
  const agg = kpiOf(await kpis('tenantScope=all', multi));
  const aggList = await docs('status=EXPIRED&tenantScope=all&limit=1', multi);
  assertOk(aggList, 'multi-tenant aggregated expired list');
  assert.equal(agg.expired, responseTotal(aggList), 'aggregated KPI expired = aggregated list');
  const own = kpiOf(await kpis('', multi));
  assert.ok(agg.expired >= own.expired, 'the aggregate cannot be smaller than the active tenant');
  // The dashboard itself follows the active tenant and equals that list.
  const md = payloadOf(await api('GET', '/reports/dashboard', { token: multi }));
  const ml = await docs('status=EXPIRED&limit=1', multi);
  assert.equal(md.documents.expiredUnrenewedCount, responseTotal(ml), 'multi-tenant user: dashboard = list in the active tenant');
  // Revoked membership never adds tenant B.
  const nm = await sessionToken('U_A_NOMEMBER');
  const nmList = await docs('status=EXPIRED&tenantScope=all&limit=500', nm);
  violation('NO_FOREIGN_DATA', !idSet(nmList).has(P.B_YEST), 'a REMOVED membership counts tenant-B documents');
});

secTest('FN-EXPIRY-UI-01', { area: 'documents', sec: ['TW-007', 'BD-22'], title: 'dashboard cards link to the list with the counted status/tenant; the list honours ?tenantId; badges use Bratislava days' }, async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const dash = readFileSync(`${root}src/app/pages/Dashboard.tsx`, 'utf8');
  assert.match(dash, /docListLink\('EXPIRED'\)/);
  assert.match(dash, /docListLink\('EXPIRING_SOON'\)/);
  // Phase 3 (TW-007, decision 1.1): the card link carries exactly the scope
  // parameters the counters were fetched with (tenantId or tenantScope=all).
  // Behaviour is covered by P3-DASH-SCOPES-01 (HTTP) and the browser run.
  assert.match(dash, /documentsApi\.counters\(docParams\(\)\)/);
  assert.match(dash, /for \(const \[k, v\] of Object\.entries\(docParams\(\)\)\) if \(v\) q\.set\(k, String\(v\)\)/);
  const dc = readFileSync(`${root}src/app/pages/documents/DocumentsCompliance.tsx`, 'utf8');
  assert.match(dc, /initialTenantId:\s*searchParams\.get\('tenantId'\)/);
  for (const f of ['src/app/pages/documents/DocumentsCompliance.tsx', 'src/app/pages/employees/EmployeeProfile.tsx', 'src/app/pages/applicants/CandidateProfile.tsx']) {
    const s = readFileSync(`${root}${f}`, 'utf8');
    assert.ok(s.includes('daysUntilExpiry(doc.expiryDate)'), `${f}: expiry badge must use the shared Bratislava rule`);
  }
  assert.match(readFileSync(`${root}src/app/utils/documentExpiry.ts`, 'utf8'), /Europe\/Bratislava/);
});

// ── TW-009A owner kept after verify / reject ──────────────────────────────

secTest('FN-VERIFY-OWNER-01', { area: 'documents', sec: ['TW-009'], title: 'verify and reject responses carry the same owner fields as the detail view' }, async () => {
  const token = await A();
  const detail = payloadOf(await api('GET', `/documents/${P.V_PEND}`, { token }));
  need(detail?.ownerName, 'detail view has no owner name');
  const v = await api('POST', `/documents/${P.V_PEND}/verify`, { token, body: { action: 'VERIFY' } });
  assertOk(v, 'verify');
  const vb = payloadOf(v);
  assert.equal(vb.status, 'VERIFIED');
  assert.equal(vb.ownerName, detail.ownerName, 'owner name lost after verify');
  assert.equal(vb.ownerSystemId, detail.ownerSystemId, 'owner id lost after verify');
  const rj = await api('POST', `/documents/${P.V_PEND2}/verify`, { token, body: { action: 'REJECT', reason: 'synthetic reason' } });
  assertOk(rj, 'reject');
  const rb = payloadOf(rj);
  assert.equal(rb.status, 'REJECTED');
  assert.equal(rb.ownerName, 'Zephyrine Expiro', 'owner name lost after reject');
  assert.equal(rb.ownerSystemId, 'P2-C_E');
});

secTest('FN-VERIFY-OWNER-02', { area: 'documents', sec: ['TW-009'], title: 'applicant- and candidate-owned documents keep owner, id and tier after verify / reject and on reload' }, async () => {
  const token = await A();
  const cases = [
    { id: P.V_AP, action: { action: 'VERIFY' }, status: 'VERIFIED', name: 'Quillon Verifap', sysId: 'P2L-C_AP', tier: 'LEAD' },
    { id: P.V_CA, action: { action: 'REJECT', reason: 'synthetic reason' }, status: 'REJECTED', name: 'Quillon Verifcand', sysId: 'P2C-C_CA', tier: 'CANDIDATE' },
  ];
  for (const c of cases) {
    const detail = payloadOf(await api('GET', `/documents/${c.id}`, { token }));
    assert.equal(detail?.ownerName, c.name, `${c.tier}: detail owner before the decision`);
    const r = await api('POST', `/documents/${c.id}/verify`, { token, body: c.action });
    assertOk(r, `${c.tier} ${c.status}`);
    const b = payloadOf(r);
    assert.equal(b.status, c.status);
    assert.equal(b.entityType, 'APPLICANT', `${c.tier}: entity type kept`);
    assert.equal(b.entityId, c.id === P.V_AP ? P.AP : P.CA, `${c.tier}: owner reference kept`);
    assert.equal(b.ownerName, c.name, `${c.tier}: owner name lost after the decision`);
    assert.equal(b.ownerSystemId, c.sysId, `${c.tier}: owner id lost after the decision`);
    assert.equal(b.ownerTier, c.tier, `${c.tier}: owner tier lost after the decision`);
    // Reload (page refresh / navigating back re-reads the detail view).
    const again = payloadOf(await api('GET', `/documents/${c.id}`, { token }));
    assert.equal(again.status, c.status, `${c.tier}: status after reload`);
    assert.equal(again.ownerName, c.name, `${c.tier}: owner name after reload`);
    assert.equal(again.ownerTier, c.tier, `${c.tier}: owner tier after reload`);
  }
});

// ── TW-009B return to pending ──────────────────────────────────────────────

const revert = (id, body, token) => api('POST', `/documents/${id}/revert-verification`, { token, body });

secTest('FN-REVERT-PERMISSION-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'the permission is registered, held by System Admin only, and enforced' }, async () => {
  const perm = await one(`SELECT id FROM permissions WHERE name = 'documents:revert-verification'`);
  assert.ok(perm, 'permission not registered by the permission sync');
  const holders = await q(`SELECT r.name FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" WHERE rp."permissionId" = $1 ORDER BY r.name`, [perm.id]);
  assert.deepEqual(holders.map((x) => x.name), ['System Admin'], 'only System Admin may hold it by default');
  const before = await rowOf('documents', P.R_VER);
  for (const label of ['U_A_HR', 'U_A_COMPLIANCE', 'U_A_RECRUITER', 'U_A_READONLY', 'U_A_FINANCE', 'U_A_AGENCY']) {
    const r = await revert(P.R_VER, { reason: 'synthetic' }, await tokenFor(label));
    assert.ok(r.status === 403 || r.status === 404, `${label}: HTTP ${r.status} (expected 403/404)`);
  }
  const anon = await revert(P.R_VER, { reason: 'synthetic' });
  assert.equal(anon.status, 401);
  const after = await rowOf('documents', P.R_VER);
  assert.equal(after.status, before.status, 'an unauthorized caller changed the status');
});

secTest('FN-REVERT-VERIFIED-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'VERIFIED → PENDING: decision fields cleared, owner/tenant/file kept, audit + alert written, owner in response' }, async () => {
  const before = await rowOf('documents', P.R_VER);
  const r = await revert(P.R_VER, { reason: '  synthetic re-check  ' }, await ADMIN());
  assertOk(r, 'revert VERIFIED');
  const b = payloadOf(r);
  assert.equal(b.status, 'PENDING');
  assert.equal(b.ownerName, 'Zephyrine Expiro', 'owner name in the revert response');
  assert.equal(b.revert?.previousStatus, 'VERIFIED');
  const after = await rowOf('documents', P.R_VER);
  assert.equal(after.status, 'PENDING');
  assert.equal(after.verifiedById, null);
  assert.equal(after.verifiedAt, null);
  for (const k of ['entityType', 'entityId', 'tenantId', 'fileUrl', 'fileName', 'documentTypeId', 'expiryDate', 'name', 'documentNumber', 'notes']) {
    assert.equal(String(after[k]), String(before[k]), `${k} changed`);
  }
  const audit = await one(`SELECT "userId", "tenantId", changes FROM audit_logs WHERE action = 'REVERT_DOCUMENT_VERIFICATION' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [P.R_VER]);
  assert.ok(audit, 'no audit record');
  assert.equal(audit.userId, ids.U_A_SYSADMIN);
  assert.equal(audit.tenantId, ids.T_A);
  assert.equal(audit.changes.previousStatus, 'VERIFIED');
  assert.equal(audit.changes.newStatus, 'PENDING');
  assert.equal(audit.changes.reason, 'synthetic re-check', 'reason stored (trimmed)');
  assert.ok(audit.changes.revertedAt && audit.changes.tenantId === ids.T_A && 'docId' in audit.changes);
  assert.ok(!/https?:|\/uploads\/|s3:|\.pdf/i.test(JSON.stringify(audit.changes)), 'audit record carries a file locator');
  const alert = await one(`SELECT status, "tenantId", message FROM compliance_alerts WHERE "documentId" = $1 AND "alertType" = 'DOCUMENT_VERIFICATION_REVERTED'`, [P.R_VER]);
  assert.ok(alert && alert.status === 'OPEN' && alert.tenantId === ids.T_A, 'review flag (compliance alert) missing');
  assert.ok(!/https?:|\/uploads\//i.test(alert.message), 'alert message carries a locator');
  // Compliance figures follow the live status: the document is pending now.
  const pend = await docs(`status=PENDING&search=${enc('P2DOC C_R_VER')}&limit=10`, await A());
  assert.ok(idSet(pend).has(P.R_VER), 'reverted document not in the pending list');
});

secTest('FN-REVERT-REJECTED-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'REJECTED → PENDING clears the rejection reason' }, async () => {
  const r = await revert(P.R_REJ, { reason: 'synthetic: rejected by mistake' }, await ADMIN());
  assertOk(r, 'revert REJECTED');
  const after = await rowOf('documents', P.R_REJ);
  assert.equal(after.status, 'PENDING');
  assert.equal(after.rejectionReason, null);
  const audit = await one(`SELECT changes FROM audit_logs WHERE action = 'REVERT_DOCUMENT_VERIFICATION' AND "entityId" = $1`, [P.R_REJ]);
  assert.equal(audit.changes.previousStatus, 'REJECTED');
  // The pending document can be decided again through the normal path.
  const v = await api('POST', `/documents/${P.R_REJ}/verify`, { token: await A(), body: { action: 'VERIFY' } });
  assertOk(v, 're-verify after revert');
});

secTest('FN-REVERT-INVALID-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'reason required; pending / archived / foreign-tenant / unknown documents refused without changes' }, async () => {
  const token = await ADMIN();
  // (A number is converted to a string by the global pipe's implicit conversion, so it is a valid reason.)
  for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: '\n\t' }, { reason: 'x'.repeat(1001) }, { reason: null }]) {
    const r = await revert(P.R_RACE, body, token);
    assert.equal(r.status, 400, `reason ${JSON.stringify(body).slice(0, 30)}: HTTP ${r.status}`);
  }
  assert.equal((await rowOf('documents', P.R_RACE)).status, 'VERIFIED', 'an invalid reason changed the document');
  const p = await revert(P.R_PEND, { reason: 'synthetic' }, token);
  assert.equal(p.status, 400);
  assert.equal(codeOf(p), 'DOCUMENT.REVERT_NOT_ALLOWED');
  const a = await revert(P.R_ARCH, { reason: 'synthetic' }, token);
  assert.ok(a.status === 400 || a.status === 404, `archived: HTTP ${a.status}`);
  assert.equal((await rowOf('documents', P.R_ARCH)).status, 'VERIFIED');
  const f = await revert(P.R_B, { reason: 'synthetic' }, token);
  violation('NO_FOREIGN_DATA', f.status === 404 || f.status === 403, `tenant-A admin reverted a tenant-B document (HTTP ${f.status})`);
  assert.equal((await rowOf('documents', P.R_B)).status, 'VERIFIED');
  const u = await revert(p2id('C_NO_SUCH_DOC'), { reason: 'synthetic' }, token);
  assert.equal(u.status, 404);
  // Metadata updates still cannot change the verification status.
  const m = await api('PATCH', `/documents/${P.R_RACE}`, { token, body: { status: 'PENDING' } });
  assert.ok(m.status < 500, `metadata update: HTTP ${m.status}`);
  assert.equal((await rowOf('documents', P.R_RACE)).status, 'VERIFIED', 'a metadata update changed the verification status');
});

secTest('FN-REVERT-CONCURRENT-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'two concurrent reverts: exactly one succeeds, one audit record' }, async () => {
  const token = await ADMIN();
  const rs = await Promise.all([1, 2, 3].map((i) => revert(P.R_RACE, { reason: `synthetic race ${i}` }, token)));
  const ok = rs.filter((r) => r.status >= 200 && r.status < 300);
  assert.equal(ok.length, 1, `successes: ${rs.map((r) => r.status).join(',')}`);
  for (const r of rs.filter((x) => !(x.status >= 200 && x.status < 300))) {
    assert.ok([400, 409].includes(r.status), `loser HTTP ${r.status}`);
    assert.ok(['DOCUMENT.REVERT_NOT_ALLOWED', 'DOCUMENT.STATE_CHANGED'].includes(codeOf(r)), `loser code ${codeOf(r)}`);
  }
  const n = await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'REVERT_DOCUMENT_VERIFICATION' AND "entityId" = $1`, [P.R_RACE]);
  assert.equal(n.n, 1, 'exactly one audit record');
});

secTest('FN-REVERT-CONCURRENT-02', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'revert racing archive, delete, renewal or a new decision: no lost update, state and audit agree' }, async () => {
  const token = await ADMIN();
  const ok = (r) => r.status >= 200 && r.status < 300;
  const audits = async (id) => (await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'REVERT_DOCUMENT_VERIFICATION' AND "entityId" = $1`, [id])).n;
  const rivals = {
    archive: (id) => api('POST', `/documents/${id}/archive`, { token }),
    delete: (id) => api('DELETE', `/documents/${id}`, { token }),
    decide: (id) => api('POST', `/documents/${id}/verify`, { token, body: { action: 'REJECT', reason: 'synthetic race' } }),
    renew: (id) => {
      const m = multipart({ expiryDate: '2030-06-30' }, { field: 'file', name: 'renew.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4\n% synthetic renewal\n%%EOF\n') });
      return api('POST', `/documents/${id}/renew`, { token, raw: m.raw, headers: m.headers });
    },
  };
  for (const [name, rival] of Object.entries(rivals)) {
    for (let round = 0; round < 3; round++) {
      const id = await document(`C_RACE_${name}_${round}`, { tenant: 'A', ownerId: P.E, typeId: P.TX, status: 'VERIFIED' });
      const [rv, other] = await Promise.all([revert(id, { reason: `synthetic race ${name}` }, token), rival(id)]);
      for (const r of [rv, other]) assert.ok(r.status < 500, `${name}#${round}: HTTP ${r.status}`);
      const row = await rowOf('documents', id);
      const n = await audits(id);
      assert.equal(n, ok(rv) ? 1 : 0, `${name}#${round}: one audit record per successful revert`);
      assert.equal(row.entityId, P.E, `${name}#${round}: owner unchanged`);
      if (name === 'archive') {
        assert.ok(ok(other) ? row.archivedAt : true, `${name}#${round}: archive lost`);
        assert.equal(row.status, ok(rv) ? 'PENDING' : 'VERIFIED', `${name}#${round}: status ${row.status} vs revert ${rv.status}`);
      } else if (name === 'delete') {
        assert.ok(ok(other) ? row.deletedAt : true, `${name}#${round}: delete lost`);
        assert.equal(row.status, ok(rv) ? 'PENDING' : 'VERIFIED', `${name}#${round}: status ${row.status} vs revert ${rv.status}`);
      } else if (name === 'renew') {
        const renewed = (await one(`SELECT count(*)::int AS n FROM documents WHERE "renewedFromId" = $1`, [id])).n;
        assert.equal(renewed, ok(other) ? 1 : 0, `${name}#${round}: one successor per successful renewal`);
        assert.ok(ok(other) ? row.archivedAt : true, `${name}#${round}: renewed original not archived`);
        assert.equal(row.status, ok(rv) ? 'PENDING' : 'VERIFIED', `${name}#${round}: status ${row.status} vs revert ${rv.status}`);
      } else {
        // A decision on a VERIFIED document is only valid after the revert:
        // either revert alone (PENDING) or revert then decision (REJECTED).
        if (!ok(rv)) assert.equal(row.status, 'VERIFIED', `${name}#${round}: refused revert changed the status`);
        else assert.ok(['PENDING', 'REJECTED'].includes(row.status), `${name}#${round}: status ${row.status}`);
        if (row.status === 'REJECTED') assert.ok(ok(rv) && ok(other), `${name}#${round}: rejection without the revert`);
      }
    }
  }
});

secTest('FN-REVERT-WORKFLOW-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'a completed workflow stage that required the type is flagged, not rolled back' }, async () => {
  const stageId = p2id('C_STAGE');
  await q(`INSERT INTO stage_templates (id, name, "order", "isActive", "requirementsDocuments", "updatedAt")
           VALUES ($1, 'P2 synthetic revert stage', 9901, false, ARRAY[$2]::text[], now()) ON CONFLICT (id) DO NOTHING`, [stageId, P.TYPE_NAME]);
  const esId = p2id('C_EMP_STAGE');
  await q(`INSERT INTO employee_stages (id, "employeeId", "stageId", status, "completedAt", "updatedAt")
           VALUES ($1, $2, $3, 'COMPLETED', now(), now()) ON CONFLICT (id) DO NOTHING`, [esId, P.E, stageId]);
  const r = await revert(P.R_WF, { reason: 'synthetic workflow check' }, await ADMIN());
  assertOk(r, 'revert with a dependent completed stage');
  assert.equal(payloadOf(r).revert?.workflowReview, true, 'workflow review flag');
  const stage = await rowOf('employee_stages', esId);
  assert.equal(stage.status, 'COMPLETED', 'the completed stage was rolled back automatically');
  const alert = await one(`SELECT severity, message FROM compliance_alerts WHERE "documentId" = $1 AND "alertType" = 'DOCUMENT_VERIFICATION_REVERTED'`, [P.R_WF]);
  assert.equal(alert.severity, 'HIGH');
  assert.match(alert.message, /review the workflow stages/);
});

secTest('FN-REVERT-UI-01', { area: 'documents', sec: ['TW-009', 'BD-24'], title: 'Return-to-pending UI: permission-gated action, confirmation with mandatory reason, 6 languages' }, async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const dc = readFileSync(`${root}src/app/pages/documents/DocumentsCompliance.tsx`, 'utf8');
  assert.match(dc, /can\('documents', 'revert-verification'\)/);
  assert.match(dc, /disabled=\{!!verifying \|\| !revertReason\.trim\(\)\}/);
  for (const lng of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const pages = JSON.parse(readFileSync(`${root}src/i18n/locales/${lng}/pages.json`, 'utf8'));
    const rv = pages.documents?.compliance?.revert ?? {};
    for (const k of ['action', 'title', 'body', 'reasonLabel', 'reasonPh', 'confirm', 'reverting', 'reasonRequired', 'done']) assert.ok(rv[k], `${lng}: revert.${k}`);
    const errs = JSON.parse(readFileSync(`${root}src/i18n/locales/${lng}/errors.json`, 'utf8'));
    assert.ok(errs.document?.REVERT_NOT_ALLOWED && errs.document?.REVERT_REASON_REQUIRED, `${lng}: revert errors`);
  }
});
