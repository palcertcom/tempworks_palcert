import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { DocumentDigestCron } = require('../../dist/src/notifications/document-digest.cron');
const { slot } = require('../../dist/src/ao/mail-digest');
const { AoMailDelivery } = require('../../dist/src/ao/mail-delivery');

export async function digestChecks(c, live, db, lease, notifications, ids) {
  const cron = live.app.get(DocumentDigestCron);
  const plan = { hour: 8, minute: 0, timezone: 'Europe/Bratislava' };
  assert.equal(slot(new Date('2026-07-01T05:59Z'), plan), null);
  assert.equal(slot(new Date('2026-07-01T06:01Z'), plan).toISOString(), '2026-07-01T06:00:00.000Z');
  const sent = [];
  const mock = {
    configured: true,
    async sendDocumentDigestEmail(...args) {
      sent.push(args);
      return true;
    },
  };
  const make = () => new AoMailDelivery(db, lease, notifications, mock, new Date('2020-01-01T00:00Z'), cron);
  const type = randomUUID(),
    names = ['expired', 'soon', 'renewed', 'muted', 'archive', 'foreign', 'future', 'rejected'];
  const at = new Date('2027-01-06T11:00:00Z');
  const before = new Date('2027-01-06T05:00:00Z');
  try {
    await c.query(
      'INSERT INTO document_types(id,name,category,"updatedAt","expiryReminderDays") VALUES($1,\'Check\',\'test\',now(),ARRAY[7])',
      [type],
    );
    for (const name of names) {
      await c.query(
        `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId","expiryDate","notificationsMutedAt","archivedAt",status,"notificationsMutedById","notificationsMuteReason")
 VALUES($1,$2,$3,'EMPLOYEE',$4,'test','text/plain',1,'admin',now(),'A',$5,$6,$7,$8,CASE WHEN $6::timestamp IS NULL THEN NULL ELSE 'admin' END,CASE WHEN $6::timestamp IS NULL THEN NULL ELSE 'test' END)`,
        [
          type + name,
          name,
          type,
          name === 'foreign' ? ids.B : ids.A,
          new Date(+at + 86400000 * (name === 'future' ? 8 : name === 'expired' ? -1 : 5)),
          name === 'muted' ? at : null,
          name === 'archive' ? at : null,
          name === 'rejected' ? 'REJECTED' : 'PENDING',
        ],
      );
    }
    const w = make();
    const offline = new AoMailDelivery(
      db,
      lease,
      notifications,
      { configured: false },
      new Date('2020-01-01T00:00Z'),
      cron,
    );
    await offline.pass(() => before);
    await w.jobs.check(before);
    await w.jobs.schedule(before);
    assert.equal(
      (await c.query('SELECT * FROM notification_digest_runs WHERE "slotKey"=$1', ['SCHEDULED:2027-01-06']))
        .rowCount,
      0,
    );
    await w.jobs.schedule(at);
    const group = async () =>
      (
        await c.query(
          `SELECT "userId",status FROM notification_email_outbox WHERE "eventType"='DOCUMENT_DIGEST' AND params->>'digestRunId' IN (SELECT id FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-01-06','SCHEDULED:2027-01-09','SCHEDULED:2027-01-11'))`,
        )
      ).rows;
    const queued = await group();
    assert.ok(queued.some((x) => x.userId === 'admin'));
    assert.ok(!queued.some((x) => x.userId === 'other'));
    await c.query('UPDATE documents SET "expiryDate"=NULL WHERE id=$1', [type + 'renewed']);
    await c.query("UPDATE tenant_memberships SET status='SUSPENDED' WHERE \"userId\"='alice'");
    await make().pass(() => at);
    await make().pass(() => at);
    const recipients = sent.map((x) => x[0]);
    assert.ok(recipients.includes('admin@example.invalid'));
    assert.ok(!recipients.includes('alice@example.invalid'));
    assert.equal(new Set(recipients).size, sent.length);
    for (const args of sent) {
      assert.deepEqual(args[2].map((r) => r.documentName).sort(), ['expired', 'rejected', 'soon']);
      assert.ok(args[2].every((r) => r.documentPath && r.personPath));
      assert.match(args[5], /^tempworks\/outbox\//);
    }
    const states = await group();
    assert.equal(states.length, queued.length);
    assert.ok(states.every((r) => r.status === (r.userId === 'alice' ? 'CANCELLED' : 'SENT')));
    const bell = await c.query(
      `SELECT params->>'documentName' AS name FROM notifications WHERE "userId"='admin' AND params->>'documentId' LIKE $1`,
      [type + '%'],
    );
    assert.deepEqual(bell.rows.map((r) => r.name).sort(), ['expired', 'renewed', 'soon']);
    const saturday = new Date('2027-01-09T12:00Z');
    await w.jobs.schedule(saturday);
    const weekend = async () =>
      (
        await c.query(
          `SELECT status,"eligibleAt" FROM notification_digest_runs WHERE "slotKey"='SCHEDULED:2027-01-09'`,
        )
      ).rows[0];
    assert.equal((await weekend()).eligibleAt.toISOString(), '2027-01-11T07:00:00.000Z');
    await w.jobs.schedule(new Date('2027-01-11T06:59Z'));
    assert.equal((await weekend()).status, 'PENDING');
    await w.jobs.schedule(new Date('2027-01-11T07:01Z'));
    assert.equal((await weekend()).status, 'COMPLETED');
  } finally {
    await c.query("UPDATE tenant_memberships SET status='ACTIVE' WHERE \"userId\"='alice'");
    await c.query(`DELETE FROM notifications WHERE params->>'documentId' LIKE $1`, [type + '%']);
    await c.query(
      `DELETE FROM notification_email_outbox WHERE params->>'digestRunId' IN (SELECT id FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-01-06','SCHEDULED:2027-01-09','SCHEDULED:2027-01-11'))`,
    );
    await c.query('DELETE FROM notification_digest_items WHERE "documentId" LIKE $1', [type + '%']);
    await c.query('DELETE FROM notification_dedup_ledger WHERE "documentId" LIKE $1', [type + '%']);
    await c.query(
      `DELETE FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-01-06','SCHEDULED:2027-01-09','SCHEDULED:2027-01-11')`,
    );
    await c.query('DELETE FROM documents WHERE "documentTypeId"=$1', [type]);
    await c.query('DELETE FROM document_types WHERE id=$1', [type]);
  }
}
