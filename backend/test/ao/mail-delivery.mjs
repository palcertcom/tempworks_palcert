import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import https from 'node:https';
const require = createRequire(import.meta.url);
const { EmailService } = require('../../dist/src/email/email.service');
const { NotificationsService } = require('../../dist/src/notifications/notifications.service');
const { R2Writes } = require('../../dist/src/ao/write-routes');
const { AoMailDelivery, cutoff } = require('../../dist/src/ao/mail-delivery');

export async function mailDelivery(c, live, writes, ids) {
  assert.equal(cutoff('2026-02-31T12:00:00Z'), undefined);
  assert.equal(cutoff(''), undefined);
  const { db, lease } = live.app.get(R2Writes);
  const notifications = live.app.get(NotificationsService);
  const start = cutoff('2026-01-01T00:00:00Z');
  const current = new Date('2026-12-30T10:00:00Z');
  const now = () => current;
  const sent = [];
  const mail = {
    configured: true,
    async sendNotificationEmail(...args) {
      sent.push(args.at(-1));
      return args[2] !== 'reject';
    },
  };
  const worker = () => new AoMailDelivery(db, lease, notifications, mail, start);
  const tag = randomUUID();
  const insert = async (title, who = 'reader', tenant = 'A', time = current, event = 'SYSTEM_MAINTENANCE') =>
    (
      await c.query(
        `INSERT INTO notification_email_outbox
      ("tenantId","userId",email,"eventType",title,message,"createdAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [tenant, who, who + '@example.invalid', event, title, tag, time],
      )
    ).rows[0].id;
  const state = async (id) =>
    (await c.query('SELECT status,"attemptCount" n FROM notification_email_outbox WHERE id=$1', [id]))
      .rows[0];
  try {
    const old = await insert('old', 'reader', 'A', new Date('2025-12-31T20:00:00Z'));
    const valid = await insert('valid'),
      foreign = await insert('foreign', 'other');
    const off = await insert('off', 'reader', 'A', current, 'SYSTEM_VERSION_UPDATED');
    const fail = await insert('reject');
    await writes('one', false);
    try {
      await assert.rejects(worker().pass(now), /AO_CLOSED/);
    } finally {
      await writes('one', true);
    }
    assert.equal(sent.length, 0);
    await Promise.all([worker().pass(now), worker().pass(now)]);
    assert.deepEqual(await state(valid), { status: 'SENT', n: 1 });
    for (const id of [off, foreign]) assert.deepEqual(await state(id), { status: 'CANCELLED', n: 0 });
    assert.deepEqual(await state(old), { status: 'PENDING', n: 0 });
    assert.deepEqual(await state(fail), { status: 'PENDING', n: 1 });
    assert.equal(sent.length, 2);
    await worker().pass(now);
    assert.equal(sent.length, 2);
    for (const min of [2, 9]) await worker().pass(() => new Date(+current + min * 60000));
    assert.deepEqual(await state(fail), { status: 'FAILED', n: 3 });
    assert.equal(sent.filter((k) => k === 'tempworks/outbox/' + fail).length, 3);
    const deferred = await c.query(
      `INSERT INTO notification_email_deferrals
      ("tenantId","userId",email,"eventType","eventClass",title,message,"notBefore",reason,"createdAt")
      VALUES ('A','reader','reader@example.invalid','SYSTEM_MAINTENANCE','INFORMATIONAL','delayed',$1,now()-interval '1 hour','WEEKEND',$2) RETURNING id`,
      [tag, current],
    );
    await worker().pass(now);
    const { rows } = await c.query('SELECT "outboxId" FROM notification_email_deferrals WHERE id=$1', [
      deferred.rows[0].id,
    ]);
    assert.deepEqual(await state(rows[0].outboxId), { status: 'SENT', n: 1 });
    assert.equal(sent.length, 5);
    const weekend = await insert('weekend');
    await worker().pass(() => new Date('2027-01-02T12:00:00Z'));
    assert.deepEqual(await state(weekend), { status: 'PENDING', n: 0 });
    await worker().pass(() => new Date('2027-01-04T10:00:00Z'));
    assert.deepEqual(await state(weekend), { status: 'SENT', n: 1 });
    const stale = await insert('stale');
    await c.query(
      `UPDATE notification_email_outbox SET status='SENDING',"attemptCount"=1,
      "claimToken"='lost',"claimedAt"=$2 WHERE id=$1`,
      [stale, current],
    );
    await worker().pass(() => new Date('2027-01-04T10:01:00Z'));
    assert.deepEqual(await state(stale), { status: 'FAILED', n: 1 });
    assert.equal(sent.length, 6);
  } finally {
    await c.query('DELETE FROM notification_email_deferrals WHERE message=$1', [tag]);
    await c.query('DELETE FROM notification_email_outbox WHERE message=$1', [tag]);
  }
  const original = https.request;
  const keys = [];
  const replies = [503, 200, 403];
  try {
    https.request = (opts, receive) => {
      const req = new EventEmitter();
      req.end = () =>
        queueMicrotask(() => {
          keys.push(opts.headers['Idempotency-Key']);
          const res = new EventEmitter();
          res.statusCode = replies.shift();
          res.resume = () => res.emit('end');
          receive(res);
        });
      return req;
    };
    const provider = new EmailService({
      get: (name, def) => (name === 'RESEND_API_KEY' ? 'synthetic' : def),
    });
    const reset = () => provider.sendPasswordResetEmail('test@example.invalid', 'Test', 'synthetic');
    await reset();
    await assert.rejects(reset(), /EMAIL_DELIVERY_UNAVAILABLE/);
    assert.equal(keys.length, 3);
    assert.ok(keys[0] && keys[0] === keys[1] && keys[0] !== keys[2]);
  } finally {
    https.request = original;
  }
  await (await import('./mail-digest.mjs')).digestChecks(c, live, db, lease, notifications, ids);
  return { mailDelivery: 'PASS', digestChecks: 'PASS' };
}
