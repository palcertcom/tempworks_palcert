import assert from 'node:assert/strict';
export async function inboxWrites(c, http) {
  const call = (verb, path, status, body, user = 'admin') =>
    http(user, verb, '/notifications/' + path, status, body);
  await c.query(`INSERT INTO notifications(id,"tenantId","userId",title,message,"createdAt") VALUES
 ('mine','A','admin','test','test','2020-01-01'),('another','A','admin','test','test','2020-01-01'),
 ('sibling','A','reader','test','test','2020-01-01'),('foreign','B','admin','test','test','2020-01-01')`);
  await c.query(`INSERT INTO vehicle_notifications (id,"tenantId","vehicleId","recipientUserId","eventCode",title,message,"dedupeKey","createdAt")
 VALUES ('v-mine','A','car','admin','VEHICLE_MOT_EXPIRING','test','test','inbox-test','2020-01-01T00:00:00Z')`);
  const list = (params = '', who = 'admin') =>
    http(who, 'GET', '/notifications?page=1&limit=8' + params, 200);
  const badge = () => call('GET', 'unread-count', 200);
  await http(null, 'GET', '/notifications?page=1&limit=8', 401);
  await http(null, 'GET', '/notifications/unread-count', 401);
  await http('admin', 'GET', '/notifications?page=0&limit=8', 400);
  await http('admin', 'GET', '/notifications?page=1&limit=101', 400);
  const bell = await list();
  assert.equal(bell.total, 3);
  assert.deepEqual(bell.data.map((n) => n.id).sort(), ['another', 'mine', 'v-mine']);
  assert.equal(bell.data.find((n) => n.id === 'v-mine').eventType, 'VEHICLE_MOT_EXPIRING');
  assert.deepEqual(await badge(), { count: 3, unreadCount: 3 });
  assert.deepEqual((await list('&tenantId=B')).data, bell.data);
  assert.deepEqual(
    (await list('', 'reader')).data.map((n) => n.id),
    ['sibling'],
  );
  assert.equal((await list('&isRead=true')).total, 0);
  assert.equal((await list('&search=not-present')).total, 0);
  assert.equal((await list('&eventType=VEHICLE_MOT_EXPIRING&sortBy=priority')).total, 1);
  assert.equal((await list('&dateFrom=2020-01-01&dateTo=2020-01-01&channel=in_app')).total, 3);
  assert.equal((await list('&relatedPerson=no-match')).total, 0);
  const second = await http('admin', 'GET', '/notifications?page=2&limit=1', 200);
  assert.equal(second.total, 3);
  assert.deepEqual(second.data, bell.data.slice(1, 2));
  assert.deepEqual(await http('admin', 'GET', '/notifications?page=5&limit=1', 200), { data: [], total: 3 });
  const raw = await http('admin', 'GET', '/notifications?skip=1&take=1', 200);
  assert.equal(raw.length, 1);
  assert.equal(raw[0].id, second.data[0].id);
  await call('PATCH', 'mine/read', 401, undefined, null);
  await call('PATCH', 'mine/read', 404, undefined, 'reader');
  await call('PATCH', 'foreign/read', 404);
  await call('DELETE', 'sibling', 404);
  await call('POST', 'bulk-delete', 400, { ids: [{}] });
  await call('POST', 'bulk-mark-unread', 400, { ids: ['mine'], tenantId: 'B' });
  await call('POST', 'bulk-mark-read', 400, { ids: Array(1001).fill('mine') });
  assert.equal((await call('PATCH', 'mine/read', 200)).isRead, true);
  assert.equal((await badge()).count, 2);
  assert.equal((await list('&isRead=false')).total, 2);
  assert.equal((await call('PATCH', 'mine/unread', 200)).isRead, false);
  const ids = ['mine', 'mine', 'another', 'foreign', 'sibling', 'unknown', 'v-mine'];
  assert.equal((await call('POST', 'bulk-mark-read', 201, { ids })).updated, 3);
  assert.equal((await call('POST', 'bulk-mark-read', 201, { ids })).updated, 0);
  assert.equal((await call('POST', 'bulk-mark-unread', 201, { ids })).updated, 3);
  assert.ok((await call('POST', 'mark-all-read', 201)).success);
  assert.equal((await badge()).count, 0);
  await call('PATCH', 'v-mine/unread', 200);
  assert.equal((await badge()).count, 1);
  await call('PATCH', 'read-all', 200);
  assert.ok((await c.query(`SELECT "readAt" FROM vehicle_notifications WHERE id='v-mine'`)).rows[0].readAt);
  await call('DELETE', 'mine', 200);
  await call('PATCH', 'mine/unread', 404);
  assert.equal((await call('POST', 'bulk-delete', 201, { ids })).deleted, 2);
  assert.equal((await call('POST', 'bulk-delete', 201, { ids })).deleted, 0);
  await call('PATCH', 'v-mine/read', 404);
  assert.deepEqual(await list(), { data: [], total: 0 });
  assert.equal((await badge()).count, 0);
  assert.equal(
    (
      await c.query(
        `SELECT id FROM notifications WHERE id IN ('sibling','foreign') AND "deletedAt" IS NULL AND NOT "isRead"`,
      )
    ).rowCount,
    2,
  );
  assert.equal(
    (
      await c.query(
        "SELECT id FROM notifications WHERE id IN ('mine','another') AND \"deletedAt\" IS NOT NULL",
      )
    ).rowCount,
    2,
  );
  await call('GET', 'preferences', 200);
  await call('PUT', 'preferences', 400, { enableEmailNotifications: 'yes' });
  await call('PATCH', 'preferences', 400, { preferences: { UNKNOWN: { email: true } } });
  assert.equal((await c.query(`SELECT 1 FROM notification_preferences WHERE "userId"='admin'`)).rowCount, 0);
  const a = await call('PUT', 'preferences', 200, {
    userId: 'reader',
    preferences: { DOCUMENT_EXPIRED: { in_app: false } },
    serviceKmBefore: 150,
  });
  assert.equal(a.userId, 'admin');
  assert.equal(a.serviceKmBefore, 150);
  await c.query(`INSERT INTO notification_email_outbox("tenantId","userId",email,"eventType",title,message) VALUES
 ('A','admin','admin@example.invalid','DOCUMENT_EXPIRED','inbox-test','test'),
 ('A','reader','reader@example.invalid','DOCUMENT_EXPIRED','inbox-test','test')`);
  await call('PATCH', 'preferences', 200, { preferences: { DOCUMENT_EXPIRED: { email: false } } });
  const b = await call('GET', 'preferences', 200);
  assert.equal(b.DOCUMENT_EXPIRED.in_app, false);
  assert.equal(b.DOCUMENT_EXPIRED.email, false);
  assert.equal(b.serviceKmBefore, 150);
  assert.deepEqual(
    (
      await c.query(`SELECT status FROM notification_email_outbox WHERE title='inbox-test' ORDER BY "userId"`)
    ).rows.map((r) => r.status),
    ['CANCELLED', 'PENDING'],
  );
  return { inboxRoutes: 10 };
}
