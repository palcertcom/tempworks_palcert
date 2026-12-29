import assert from 'node:assert/strict';
export async function settingsWrites(c, http) {
  const call = (method, path, status, body, who = 'admin') =>
    http(who, method, '/settings/' + path, status, body);
  const finance = { name: 'AO expense', sortOrder: 10 };
  await call('POST', 'transaction-types', 403, finance);
  await c.query(
    `INSERT INTO platform_admins(id,"userId",level) VALUES ('platform-A','admin','SUPPORT'),('platform-R','reader','OPERATOR')`,
  );
  try {
    await call('POST', 'transaction-types', 403, finance);
    await call('POST', 'transaction-types', 403, finance, 'reader');
    await c.query(`UPDATE platform_admins SET level='OPERATOR' WHERE id='platform-A'`);
    const records = [
      [
        'document-types',
        { name: 'Test document AO', category: 'test', expiryReminderDays: [14, 7] },
        { description: 'Updated type' },
      ],
      ['transaction-types', finance, { name: 'AO expense changed' }],
      ['work-history-event-types', { value: 'AO_EVENT', label: 'AO event' }, { label: 'Changed' }],
      [
        'notification-rules',
        {
          name: 'Expiry',
          trigger: 'TEST',
          entityType: 'DOCUMENT',
          channels: ['IN_APP'],
          recipientRoles: ['HR Manager'],
        },
        { name: 'Changed' },
      ],
    ];
    for (const [path, body, change] of records) {
      await call('POST', path, 403, body, 'other');
      await call('POST', path, 400, { ...body, id: 'unsafe' });
      const added = await call('POST', path, 201, body);
      assert.ok(added.id);
      const resource = path + '/' + added.id;
      await call('PATCH', resource, 403, change, 'reader');
      const edited = await call('PATCH', resource, 200, change);
      for (const [key, value] of Object.entries(change)) assert.equal(edited[key], value);
      await call('DELETE', resource, 403, undefined, 'other');
      await call('DELETE', resource, 200);
      const table = {
        'notification-rules': 'notification_rules',
        'document-types': 'document_types',
        'work-history-event-types': 'work_history_event_types',
        'transaction-types': 'finance_transaction_types',
      }[path];
      const row = (await c.query('SELECT * FROM ' + table + ' WHERE id=$1', [added.id])).rows[0];
      if (path === 'notification-rules') assert.ok(row.deletedAt);
      else assert.equal(row.isActive, false);
    }
    const vehicle = 'vehicle/statuses',
      days = 'notifications/expiry-reminder-days';
    await call('PATCH', vehicle, 400, { values: [true] });
    await call('PATCH', vehicle, 403, { values: ['Ready'] }, 'alice');
    assert.deepEqual((await call('PATCH', vehicle, 200, { values: [' Ready ', 'Ready', 'Full'] })).values, [
      'Ready',
      'Full',
    ]);
    await call('PATCH', 'vehicle/unknown', 404, { values: ['No'] });
    await call('PUT', days, 400, { days: [-2] });
    await call('PUT', days, 403, { days: [7] }, 'other');
    assert.equal((await call('PUT', days, 200, { days: [21, 7] })).source, 'GLOBAL');
    assert.equal((await call('PUT', days, 200, { days: null })).source, 'BUILTIN');
    await c.query(
      `INSERT INTO stage_templates (id,name,"order","updatedAt") VALUES ('s-one','One',1,now()),('s-two','Two',2,now())`,
    );
    const orders = [
      { id: 's-one', order: 2 },
      { id: 's-two', order: 1 },
    ];
    const sort = 'workflow-stages/reorder';
    await call('PATCH', sort, 403, { orders }, 'reader');
    await call('PATCH', sort, 400, { orders: [orders[0], orders[0]] });
    await call('PATCH', sort, 404, { orders: [orders[0], { id: 'missing', order: 1 }] });
    assert.equal((await c.query(`SELECT "order" FROM stage_templates WHERE id='s-one'`)).rows[0].order, 1);
    await call('PATCH', sort, 200, { orders });
    assert.equal((await c.query(`SELECT "order" FROM stage_templates WHERE id='s-one'`)).rows[0].order, 2);
    await c.query(`UPDATE platform_admins SET level='SUPPORT' WHERE id='platform-A'`);
    await call('PATCH', sort, 403, { orders });
  } finally {
    await c.query(`DELETE FROM platform_admins WHERE id IN ('platform-A','platform-R')`);
  }
  return { platformSettings: 15 };
}
