// Phase 1.3 Package B1/B2 — notification recipient isolation (SEC-06) and
// notification authorization (SEC-25, SEC-29).
//
// Recipients of an event follow the tenant of its SUBJECT (document owner,
// candidate, employee …): current members of that tenant whose role IN THAT
// TENANT is in the event's audience and who hold the event's permission
// there. A role held in another tenant, or a REMOVED membership, never makes
// a user a recipient. Checked on the stored notification rows (recipient and
// tenant attribution) and on the email outbox (the actual delivery list).
// Platform recipients for tenant events are BD-08 (pending) — not asserted.
import { after } from 'node:test';
import { secTest, assert, assertOk, need, violation } from '../lib/harness.mjs';
import { rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, multipart, loginV2 } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const label = (id) => Object.keys(ids).find((k) => ids[k] === id) || 'other';
const A_ONLY = ['U_A_HR', 'U_A_RECRUITER', 'U_A_READONLY', 'U_A_COMPLIANCE', 'U_A_FINANCE', 'U_A_SYSADMIN', 'U_A_AGENCY', 'U_A_NOMEMBER'];
const B_ONLY = ['U_B_HR', 'U_B_RECRUITER', 'U_B_SYSADMIN'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settle(sql, params) {
  let rows = [];
  for (let i = 0; i < 20; i++) { rows = await q(sql, params); if (rows.length) break; await sleep(500); }
  await sleep(1000); // let the remaining fire-and-forget fan-out finish
  return q(sql, params);
}

async function upload(token, entityId, name) {
  const m = multipart({ name, documentTypeId: ids.DOCTYPE_PASSPORT, entityType: 'EMPLOYEE', entityId, issueDate: '2025-01-01', expiryDate: '2027-12-31' },
    { field: 'file', name: 'notif.pdf', type: 'application/pdf', content: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`) });
  const r = await api('POST', '/documents/upload', { token, raw: m.raw, headers: m.headers });
  need(r.status < 300, `upload failed: HTTP ${r.status}`);
  const doc = await one(`SELECT id FROM documents WHERE name = $1 ORDER BY "createdAt" DESC LIMIT 1`, [name]);
  need(doc, 'uploaded document not found');
  const rows = await settle(`SELECT "userId", "tenantId" FROM notifications WHERE params::text LIKE $1 OR message LIKE $1`, [`%${name}%`]);
  const outbox = await q(`SELECT "userId", "tenantId" FROM notification_email_outbox WHERE message LIKE $1 OR params::text LIKE $1`, [`%${name}%`]);
  return { rows, outbox, recipients: [...new Set(rows.map((x) => label(x.userId)))], delivered: [...new Set(outbox.map((x) => label(x.userId)))] };
}

secTest('NOTIF-ATTRIBUTION-01', { area: 'notifications', sec: ['SEC-06'], title: 'document notifications and their email deliveries stay in, and are attributed to, the owner tenant' }, async (ctx) => {
  const r = await upload(await tokenFor('U_A_HR'), ids.E_A1, 'SECFIX notif attribution A');
  ctx.note(`in-app: ${r.recipients.join(', ')}; email: ${r.delivered.join(', ') || '(none)'}`);
  need(r.rows.length > 0, 'no notification rows; the probe cannot discriminate');
  const leaked = [...r.recipients, ...r.delivered].filter((u) => B_ONLY.includes(u));
  violation('RECIPIENTS_IN_OWNER_TENANT', leaked.length === 0, `tenant-B users notified / emailed: ${leaked.join(', ')}`, { leaked });
  const wrong = [...r.rows, ...r.outbox].filter((x) => x.tenantId !== ids.T_A);
  violation('NOTIFICATION_TENANT_ATTRIBUTED', wrong.length === 0, `${wrong.length} notification / outbox rows not attributed to the owner tenant`);
});

secTest('NOTIF-THIRD-TENANT-01', { area: 'notifications', sec: ['SEC-06'], title: 'a tenant-C document notifies only tenant-C members (multi-membership uploader)' }, async (ctx) => {
  const s = await loginV2('U_TRI_REV', 'sec-tenant-c');
  need(s.accessToken, `login into tenant C failed: HTTP ${s.status}`);
  const r = await upload(s.accessToken, ids.E_C1, 'SECFIX notif tenant C');
  ctx.note(`in-app: ${r.recipients.join(', ')}`);
  need(r.recipients.includes('U_TRI_REV'), 'the uploader (tenant-C HR Manager) received nothing; the probe cannot discriminate');
  const leaked = r.recipients.filter((u) => A_ONLY.includes(u) || B_ONLY.includes(u));
  violation('RECIPIENTS_IN_OWNER_TENANT', leaked.length === 0, `users without tenant-C membership notified: ${leaked.join(', ')}`, { leaked });
});

secTest('NOTIF-TENANT-ROLE-01', { area: 'notifications', sec: ['SEC-06'], title: 'the role held IN the subject tenant decides; a removed membership never receives' }, async (ctx) => {
  const r = await upload(await tokenFor('U_B_HR'), ids.E_B1, 'SECFIX notif tenant B roles');
  ctx.note(`in-app: ${r.recipients.join(', ')}`);
  need(r.recipients.includes('U_B_HR'), 'tenant-B HR Manager received nothing; the probe cannot discriminate');
  // U_TRI_REV: global HR Manager, tenant-B membership REMOVED.
  // U_TRI: global HR Manager, tenant-B membership role "Read Only" (not a document-notify role).
  const wrong = r.recipients.filter((u) => u === 'U_TRI_REV' || u === 'U_TRI' || A_ONLY.includes(u));
  violation('RECIPIENTS_IN_OWNER_TENANT', wrong.length === 0, `notified without a matching role in tenant B: ${wrong.join(', ')}`, { leaked: wrong });
});

secTest('NOTIF-WORKFLOW-MEMBERS-01', { area: 'notifications', sec: ['SEC-06'], title: 'a stage notification skips a configured user who is not a member of the candidate\'s tenant' }, async (ctx) => {
  const adv = await api('POST', `/workflows/assignments/${ids.ASG_B_NOTIF}/advance`, { token: await tokenFor('U_B_HR'), body: { stageId: ids.WF_B_NOTIF_S2 } });
  assertOk(adv, 'advance ASG_B_NOTIF');
  const rows = await settle(`SELECT "userId" FROM notifications WHERE "relatedEntityId" = $1`, [ids.AP_B_CAND8]);
  const rec = [...new Set(rows.map((x) => label(x.userId)))];
  ctx.note(`recipients: ${rec.join(', ') || '(none)'}`);
  need(rec.includes('U_B_HR'), 'the tenant-B responsible user received nothing; the probe cannot discriminate');
  violation('RECIPIENTS_IN_OWNER_TENANT', !rec.includes('U_A_HR'), 'a tenant-A user configured on a tenant-B stage was notified', { leaked: ['U_A_HR'] });
});

secTest('NOTIF-UNREAD-CROSS-01', { area: 'notifications', sec: ['SEC-29'], title: 'another user\'s notification cannot be marked unread' }, async () => {
  await q(`UPDATE notifications SET "isRead" = true, "readAt" = now() WHERE id = $1`, [ids.N_B_HR_V_READ]);
  try {
    const before = await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]);
    const r = await api('PATCH', `/notifications/${ids.N_B_HR_V_READ}/unread`, { token: await tokenFor('U_A_HR') });
    rowUnchanged(before, await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [ids.N_B_HR_V_READ]), r.status, 'foreign notification (unread)');
    assert.equal(r.status, 404);
  } finally {
    await q(`UPDATE notifications SET "isRead" = false, "readAt" = NULL WHERE id = $1`, [ids.N_B_HR_V_READ]);
  }
});

secTest('NOTIF-OWN-MANAGE-01', { area: 'notifications', sec: ['SEC-29'], title: 'own notifications are managed individually and in bulk; foreign ids in a bulk request are skipped' }, async () => {
  const tok = await tokenFor('U_A_HR');
  const st = async (id) => (await one(`SELECT "isRead" FROM notifications WHERE id = $1`, [id])).isRead;
  need((await st(ids.N_A_HR)) === false && (await st(ids.N_B_HR)) === false, 'N_A_HR / N_B_HR must start unread');
  try {
    const one1 = await api('PATCH', `/notifications/${ids.N_A_HR}/read`, { token: tok });
    assertOk(one1, 'mark own notification read');
    assert.equal(await st(ids.N_A_HR), true, 'own notification not marked read');
    const un = await api('PATCH', `/notifications/${ids.N_A_HR}/unread`, { token: tok });
    assertOk(un, 'mark own notification unread');
    const bulk = await api('POST', '/notifications/bulk-mark-read', { token: tok, body: { ids: [ids.N_A_HR, ids.N_B_HR] } });
    assertOk(bulk, 'bulk mark read');
    assert.equal(bulk.body?.updated, 1, 'bulk count must include only the caller\'s own row');
    violation('FOREIGN_ROW_UNCHANGED', (await st(ids.N_B_HR)) === false, 'foreign notification changed by a mixed bulk request', { changed: ['isRead'] });
  } finally {
    await q(`UPDATE notifications SET "isRead" = false, "readAt" = NULL WHERE id = ANY($1)`, [[ids.N_A_HR, ids.N_B_HR]]);
  }
});

secTest('NOTIF-PREFS-VALIDATION-01', { area: 'notifications', sec: ['SEC-25'], title: 'preference updates: allowlisted fields persist; unknown keys and invalid values are refused' }, async () => {
  const tok = await tokenFor('U_A_READONLY');
  const own = () => one(`SELECT "complianceDaysBefore", "enableEmailNotifications" FROM notification_preferences WHERE "userId" = $1`, [ids.U_A_READONLY]);
  const ok = await api('PATCH', '/notifications/preferences', { token: tok, body: { complianceDaysBefore: 45 } });
  assertOk(ok, 'valid preference update');
  assert.equal((await own()).complianceDaysBefore, 45, 'valid field not persisted');
  const before = await own();
  for (const body of [{ complianceDaysBefore: 'x' }, { tenantId: ids.T_B }, { createdById: ids.U_B_HR, complianceDaysBefore: 5 }, { preferences: { NOT_AN_EVENT: { in_app: true } } }, { preferences: { DOCUMENT_UPLOADED: { in_app: 'yes' } } }]) {
    const r = await api('PATCH', '/notifications/preferences', { token: tok, body });
    violation('FIELD_NOT_WRITABLE', r.status === 400, `invalid preference payload accepted (HTTP ${r.status}): ${Object.keys(body).join(',')}`);
  }
  rowUnchanged(before, await own(), 400, 'own preferences after refused payloads');
  // The GET response echoed back (round trip of the settings page) is accepted.
  const g = await api('GET', '/notifications/preferences', { token: tok });
  assertOk(g, 'GET preferences');
  assertOk(await api('PUT', '/notifications/preferences', { token: tok, body: g.body }), 'round-trip of the GET response');
});
