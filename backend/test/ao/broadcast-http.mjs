import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function broadcastWrites(c, http, live) {
  const mail = live.app.get(require('../../dist/src/email/email.service').EmailService),
    send = mail.sendDocumentDigestEmail;
  mail.sendDocumentDigestEmail = async () => true;
  const p = '/notifications/admin/',
    call = (method, path, status, d) => http('admin', method, p + path, status, d);
  const schedule = 'document-digest/schedule',
    all = 'document-digest/send-all';
  await call('PUT', schedule, 403, { hour: 9, minute: 5 });
  await c.query(
    `INSERT INTO platform_admins(id,"userId",level) VALUES ('announce-admin','admin','OPERATOR')`,
  );
  try {
    await call('PUT', schedule, 400, { hour: 24, minute: 1 });
    await call('PUT', schedule, 200, { hour: 10, minute: 45 });
    await call('PUT', 'role-defaults/Read%20Only', 400, { SYSTEM_AUDIT_ALERT: { in_app: 'false' } });
    await call('PUT', 'role-defaults/Read%20Only', 200, { SYSTEM_AUDIT_ALERT: { in_app: false } });
    await call('POST', all, 403, {});
    await call('POST', 'document-digest/send-me', 201, {});
    await c.query(`UPDATE platform_admins SET level='SUPER' WHERE id='announce-admin'`);
    await call('POST', all, 201, {});
    await call('POST', 'audit-alert', 400, { message: 1 });
    for (const kind of ['maintenance', 'audit-alert', 'bulk-job-result', 'version-updated']) {
      await call('POST', kind, 201, { title: 'Test', message: 'Example', tenantId: 'A' });
    }
    const result = await c.query(
      `SELECT "tenantId","userId" FROM notifications WHERE "eventType" LIKE 'SYSTEM_%'`,
    );
    const sent = await c.query(
      `SELECT "tenantId","userId" FROM notification_email_outbox WHERE "eventType" LIKE 'SYSTEM_%' UNION ALL SELECT "tenantId","userId" FROM notification_email_deferrals WHERE "eventType" LIKE 'SYSTEM_%'`,
    );
    assert.ok(sent.rows.length && sent.rows.every((r) => r.tenantId === 'A' && r.userId !== 'other'));
    assert.ok(result.rows.length);
    assert.ok(result.rows.every((r) => r.tenantId === 'A' && r.userId !== 'other'));
  } finally {
    mail.sendDocumentDigestEmail = send;
    await c.query(
      `DELETE FROM platform_admins WHERE id='announce-admin';DELETE FROM notifications WHERE "eventType" LIKE 'SYSTEM_%';DELETE FROM notification_email_deferrals WHERE "eventType" LIKE 'SYSTEM_%';DELETE FROM notification_email_outbox WHERE "eventType" LIKE 'SYSTEM_%';UPDATE roles SET "notificationDefaults"=NULL WHERE name='Read Only'`,
    );
  }
  return { announcementActions: 8 };
}
