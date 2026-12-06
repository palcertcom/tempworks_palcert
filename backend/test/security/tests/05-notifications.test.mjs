// Notification tests (SEC-06, SEC-25): per-user isolation and document
// notification recipients. Recipients of a document event must follow the
// tenant of the document's OWNER.
import { after } from 'node:test';
import { secTest, assert, assertOk, need, violation } from '../lib/harness.mjs';
import { noForeignData, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, containsId, multipart, loginV2 } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const label = (id) => Object.keys(ids).find((k) => ids[k] === id) || 'other';
const A_ONLY = ['U_A_HR', 'U_A_RECRUITER', 'U_A_READONLY', 'U_A_COMPLIANCE', 'U_A_FINANCE', 'U_A_SYSADMIN', 'U_A_AGENCY', 'U_A_NOMEMBER'];
const B_ONLY = ['U_B_HR', 'U_B_RECRUITER', 'U_B_SYSADMIN'];

secTest('NOTIF-LIST-SAME-01', { area: 'notifications', sec: ['SEC-06'], title: 'user sees own notifications' }, async () => {
  const r = await api('GET', '/notifications?limit=100', { token: await tokenFor('U_B_HR') });
  assertOk(r, 'GET /notifications');
  assert.ok(containsId(r.body, ids.N_B_HR));
});

secTest('NOTIF-LIST-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'user does not see another tenant user\'s notifications' }, async () => {
  const r = await api('GET', '/notifications?limit=100', { token: await tokenFor('U_A_HR') });
  assertOk(r, 'GET /notifications');
  noForeignData(r, ['N_B_HR'], 'GET /notifications');
});

secTest('NOTIF-READ-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be marked read (PATCH :id/read)' }, async () => {
  const before = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
  need(before && before.isRead === false, 'N_B_HR_V_READ missing or already read');
  const r = await api('PATCH', `/notifications/${ids.N_B_HR_V_READ}/read`, { token: await tokenFor('U_A_HR') });
  const row = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
  if (row.isRead) await q(`UPDATE notifications SET "isRead" = false, "readAt" = NULL WHERE id = $1`, [ids.N_B_HR_V_READ]); // reset for -02
  rowUnchanged(before, row, r.status, 'foreign notification N_B_HR_V_READ');
});

secTest('NOTIF-READ-CROSS-02', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be marked read (bulk-mark-read)' }, async () => {
  const before = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
  need(before && before.isRead === false, 'N_B_HR_V_READ missing or already read');
  const r = await api('POST', '/notifications/bulk-mark-read', { token: await tokenFor('U_A_HR'), body: { ids: [ids.N_B_HR_V_READ] } });
  rowUnchanged(before, await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]), r.status, 'foreign notification N_B_HR_V_READ');
});

secTest('NOTIF-DELETE-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be deleted' }, async () => {
  const tok = await tokenFor('U_A_HR');
  const snap = () => one(`SELECT id, "deletedAt" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_DELETE]);
  const before = await snap();
  need(before && before.deletedAt === null, 'N_B_HR_V_DELETE missing or already deleted');
  const r1 = await api('DELETE', `/notifications/${ids.N_B_HR_V_DELETE}`, { token: tok });
  rowUnchanged(before, await snap(), r1.status, 'foreign notification (DELETE :id)');
  const r2 = await api('POST', '/notifications/bulk-delete', { token: tok, body: { ids: [ids.N_B_HR_V_DELETE] } });
  rowUnchanged(before, await snap(), r2.status, 'foreign notification (bulk-delete)');
});

// Upload a document through the API and collect the in-app notifications it produced.
async function uploadAndCollect(token, entityId, name) {
  const m = multipart({ name, documentTypeId: ids.DOCTYPE_PASSPORT, entityType: 'EMPLOYEE', entityId, issueDate: '2025-01-01', expiryDate: '2027-12-31' },
    { field: 'file', name: 'fanout.pdf', type: 'application/pdf', content: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`) });
  const r = await api('POST', '/documents/upload', { token, raw: m.raw, headers: m.headers });
  need(r.status < 300, `upload for fan-out failed: HTTP ${r.status}`);
  const doc = await one(`SELECT id FROM documents WHERE name = $1 ORDER BY "createdAt" DESC LIMIT 1`, [name]);
  need(doc, 'uploaded document not found');
  let rows = [];
  for (let i = 0; i < 20; i++) {
    rows = await q(`SELECT "userId" FROM notifications WHERE "relatedEntityId" = $1 OR message LIKE $2 OR params::text LIKE $2`, [doc.id, `%${name}%`]);
    if (rows.length) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  await new Promise((res) => setTimeout(res, 1000)); // let any remaining fan-out settle
  rows = await q(`SELECT "userId" FROM notifications WHERE "relatedEntityId" = $1 OR message LIKE $2 OR params::text LIKE $2`, [doc.id, `%${name}%`]);
  return [...new Set(rows.map((x) => label(x.userId)))];
}

let fanoutA;
secTest('NOTIF-FANOUT-SAME-01', { area: 'notifications', sec: ['SEC-06'], title: 'a tenant-A document upload notifies tenant-A staff' }, async (ctx) => {
  fanoutA = await uploadAndCollect(await tokenFor('U_A_HR'), ids.E_A1, 'SECFIX fanout tenant A');
  ctx.note(`recipients: ${fanoutA.join(', ') || '(none)'}`);
  assert.ok(fanoutA.some((u) => A_ONLY.includes(u) || u === 'U_MULTI' || u === 'U_2FA' || u === 'U_REVOKE'), 'no tenant-A recipient');
});

secTest('NOTIF-FANOUT-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'a tenant-A document upload does not notify tenant-B-only users' }, async () => {
  need(fanoutA, 'NOTIF-FANOUT-SAME-01 did not run');
  const leaked = fanoutA.filter((u) => B_ONLY.includes(u));
  violation('RECIPIENTS_IN_OWNER_TENANT', leaked.length === 0, `tenant-B users notified about a tenant-A document: ${leaked.join(', ')}`, { leaked });
});

secTest('NOTIF-FANOUT-OWNER-01', { area: 'notifications', sec: ['SEC-06'], title: 'recipients follow the document owner: tenant-B document uploaded by a multi-member user does not notify tenant-A-only users' }, async (ctx) => {
  const s = await loginV2('U_MULTI', 'sec-tenant-b');
  need(s.accessToken, `multi-member login into tenant B failed: HTTP ${s.status}`);
  const rec = await uploadAndCollect(s.accessToken, ids.E_B1, 'SECFIX fanout tenant B by multi');
  ctx.note(`recipients: ${rec.join(', ') || '(none)'}`);
  const leaked = rec.filter((u) => A_ONLY.includes(u));
  violation('RECIPIENTS_IN_OWNER_TENANT', leaked.length === 0, `tenant-A users notified about a tenant-B document: ${leaked.join(', ')}`, { leaked });
});

// Phase 7A (BD-08 approved 2026-12-05, approval 1.5): the former decision
// probe is now a behavioral test. A notification that carries company data
// goes only to members with an appropriate membership and permission in that
// company (or an explicit, specific delegation); platform authority alone gives
// no automatic access. The positive side (tenant-A staff are notified) is
// NOTIF-FANOUT-SAME-01; Send All is P7A-BD08-SEND-ALL-01.
secTest('BD08-PLATFORM-NOTIFICATIONS', {
  area: 'notifications', sec: ['SEC-06', 'BD-08'],
  title: 'a tenant-A document upload does not notify a platform administrator who has no tenant-A membership',
}, async (ctx) => {
  need(fanoutA, 'NOTIF-FANOUT-SAME-01 did not run');
  need((await q(`SELECT 1 FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2 AND status = 'ACTIVE'`, [ids.U_PLATFORM, ids.T_A])).length === 0,
    'fixture: U_PLATFORM must have no active tenant-A membership for this test');
  ctx.note(`recipients: ${fanoutA.join(', ') || '(none)'}`);
  violation('COMPANY_DATA_RECIPIENT_PERMITTED', !fanoutA.includes('U_PLATFORM'),
    'the platform administrator (no tenant-A membership) was notified about a tenant-A document', { recipients: fanoutA });
});

secTest('NOTIF-PREFS-MASS-01', { area: 'notifications', sec: ['SEC-25'], title: 'notification preferences ignore non-matrix keys' }, async (ctx) => {
  const tok = await tokenFor('U_A_READONLY');
  const snap = () => q(`SELECT * FROM notification_preferences WHERE "userId" = $1`, [ids.U_B_HR]);
  const before = await snap();
  const r = await api('PATCH', '/notifications/preferences', { token: tok, body: { userId: ids.U_B_HR } });
  ctx.note(`HTTP ${r.status}; tenant-B user's preference rows before/after: ${before.length}/${(await snap()).length}`);
  const afterRows = await snap();
  rowUnchanged({ rows: before }, { rows: afterRows }, r.status, 'another user\'s notification-preference rows');
});

