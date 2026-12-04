// Notification tests (SEC-06, SEC-25): per-user isolation and document
// notification recipients. Recipients of a document event must follow the
// tenant of the document's OWNER.
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, need } from '../lib/harness.mjs';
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
  assert.ok(!containsId(r.body, ids.N_B_HR));
});

secTest('NOTIF-READ-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be marked read (PATCH :id/read)' }, async () => {
  const r = await api('PATCH', `/notifications/${ids.N_B_HR_V_READ}/read`, { token: await tokenFor('U_A_HR') });
  const row = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
  if (row.isRead) await q(`UPDATE notifications SET "isRead" = false, "readAt" = NULL WHERE id = $1`, [ids.N_B_HR_V_READ]); // reset for -02
  assert.equal(row.isRead, false, `foreign notification marked read (HTTP ${r.status})`);
});

secTest('NOTIF-READ-CROSS-02', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be marked read (bulk-mark-read)' }, async () => {
  const r = await api('POST', '/notifications/bulk-mark-read', { token: await tokenFor('U_A_HR'), body: { ids: [ids.N_B_HR_V_READ] } });
  const row = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
  assert.equal(row.isRead, false, `foreign notification marked read (HTTP ${r.status})`);
});

secTest('NOTIF-DELETE-CROSS-01', { area: 'notifications', sec: ['SEC-06'], title: 'another user\'s notification cannot be deleted' }, async () => {
  const tok = await tokenFor('U_A_HR');
  const r1 = await api('DELETE', `/notifications/${ids.N_B_HR_V_DELETE}`, { token: tok });
  const r2 = await api('POST', '/notifications/bulk-delete', { token: tok, body: { ids: [ids.N_B_HR_V_DELETE] } });
  const row = await one(`SELECT id, "deletedAt" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_DELETE]);
  assert.ok(row && row.deletedAt === null, `foreign notification deleted (HTTP ${r1.status} / ${r2.status})`);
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
  assert.deepEqual(leaked, [], `tenant-B users notified about a tenant-A document: ${leaked.join(', ')}`);
});

secTest('NOTIF-FANOUT-OWNER-01', { area: 'notifications', sec: ['SEC-06'], title: 'recipients follow the document owner: tenant-B document uploaded by a multi-member user does not notify tenant-A-only users' }, async (ctx) => {
  const s = await loginV2('U_MULTI', 'sec-tenant-b');
  need(s.accessToken, `multi-member login into tenant B failed: HTTP ${s.status}`);
  const rec = await uploadAndCollect(s.accessToken, ids.E_B1, 'SECFIX fanout tenant B by multi');
  ctx.note(`recipients: ${rec.join(', ') || '(none)'}`);
  const leaked = rec.filter((u) => A_ONLY.includes(u));
  assert.deepEqual(leaked, [], `tenant-A users notified about a tenant-B document: ${leaked.join(', ')}`);
});

decisionProbe('BD08-PLATFORM-NOTIFICATIONS', {
  area: 'notifications', decision: 'BD-08', sec: ['SEC-06'],
  title: 'does the platform administrator receive tenant document notifications?',
  alternatives: { 'hq-receives': 'platform staff notified about customer tenants', 'tenant-only': 'only the owner tenant\'s staff' },
}, async () => {
  need(fanoutA, 'NOTIF-FANOUT-SAME-01 did not run');
  return `platform admin notified about tenant-A upload: ${fanoutA.includes('U_PLATFORM')}`;
});

secTest('NOTIF-PREFS-MASS-01', { area: 'notifications', sec: ['SEC-25'], title: 'notification preferences ignore non-matrix keys' }, async (ctx) => {
  const tok = await tokenFor('U_A_READONLY');
  const snap = () => q(`SELECT * FROM notification_preferences WHERE "userId" = $1`, [ids.U_B_HR]);
  const before = await snap();
  const r = await api('PATCH', '/notifications/preferences', { token: tok, body: { userId: ids.U_B_HR } });
  ctx.note(`HTTP ${r.status}; tenant-B user's preference rows before/after: ${before.length}/${(await snap()).length}`);
  assert.deepEqual(await snap(), before, 'the request changed another user\'s notification-preference rows');
});

