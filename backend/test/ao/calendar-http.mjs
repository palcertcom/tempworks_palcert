import assert from 'node:assert/strict';
export async function calendarWrites(c, http, ids) {
  const ap = '/appointments',
    when = { date: new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10), time: '13:15' };
  const data = {
    ...when,
    type: 'INTERVIEW',
    ownerType: 'EMPLOYEE',
    ownerId: ids.A,
    responsibleUserId: 'admin',
    idempotencyKey: 'calendar-http-employee-one',
  };
  await http('reader', 'POST', ap, 403, data);
  await http('admin', 'POST', ap, 404, { ...data, ownerId: ids.B });
  await http('admin', 'POST', ap, 400, { ...data, responsibleUserId: 'other' });
  const visit = await http('admin', 'POST', ap, 201, data);
  assert.ok(visit.id);
  assert.equal(visit.responsible.id, 'admin');
  assert.equal((await http('admin', 'POST', ap, 201, data)).id, visit.id);
  const path = ap + '/' + visit.id;
  await http('other', 'PATCH', path, 404, { version: 1, location: 'elsewhere' });
  const edited = await http('admin', 'PATCH', path, 200, { version: 1, location: 'office' });
  assert.equal(edited.version, 2);
  await http('admin', 'POST', path + '/complete', 409, { version: 1 });
  assert.equal((await http('admin', 'POST', path + '/complete', 201, { version: 2 })).status, 'COMPLETED');
  await http('admin', 'POST', path + '/cancel', 409, { version: 3, reason: 'Already done' });
  const second = await http('admin', 'POST', ap, 201, {
    ...data,
    idempotencyKey: 'calendar-http-employee-two',
    time: '16:30',
  });
  assert.equal(
    (await http('admin', 'POST', ap + '/' + second.id + '/cancel', 201, { version: 1, reason: 'Changed' }))
      .status,
    'CANCELLED',
  );
  const subject = (
    await c.query(`SELECT id FROM employees WHERE email='test-worker@example.invalid' AND "tenantId"='A'`)
  ).rows[0].id;
  const note = await http('admin', 'POST', '/profile-notes', 201, {
    ownerType: 'EMPLOYEE',
    ownerId: subject,
    isPrivate: false,
    text: 'schedule fixture',
  });
  const base = '/profile-notes/' + note.id + '/reminders',
    who = { ...when, assigneeId: 'admin' };
  await http('admin', 'POST', base, 400, { ...who, assigneeId: 'other' });
  const reminder = await http('admin', 'POST', base, 201, who);
  assert.equal(reminder.assignee.id, 'admin');
  const reminderPath = '/profile-notes/reminders/' + reminder.id;
  await http('other', 'POST', reminderPath + '/complete', 404, { version: 1 });
  assert.equal(
    (await http('admin', 'PATCH', reminderPath, 200, { version: 1, ...when, time: '15:30' })).version,
    2,
  );
  await http('admin', 'POST', reminderPath + '/cancel', 409, { version: 1 });
  assert.equal(
    (await http('admin', 'POST', reminderPath + '/complete', 201, { version: 2 })).status,
    'COMPLETED',
  );
  const secondReminder = await http('admin', 'POST', base, 201, who);
  assert.equal(
    (
      await http('admin', 'POST', '/profile-notes/reminders/' + secondReminder.id + '/cancel', 201, {
        version: 1,
        reason: 'changed',
      })
    ).status,
    'CANCELLED',
  );
  for (const id of [visit.id, reminder.id]) {
    const r = await c.query(
      `SELECT id FROM audit_logs WHERE "entityId"=$1 AND "userId"='admin' AND "tenantId"='A'`,
      [id],
    );
    assert.equal(r.rowCount, 3);
  }
  return { calendarRoutes: 8 };
}
export async function accountWrites(c, http) {
  const change = (path, data, status = 200) => http('reader', 'PATCH', '/users/' + path, status, data);
  const identity = async () =>
    (
      await c.query(
        `SELECT id,email,"roleId","passwordHash","refreshToken","agencyId" FROM users WHERE id='reader'`,
      )
    ).rows[0];
  const before = await identity();
  await change('profile', { roleId: 'admin' }, 400);
  await change('me/profile', { id: 'other', phone: 'no' }, 400);
  await change('preferences', { notificationPrefs: { emailNotifications: 'on' } }, 400);
  await change('preferences', { preferredLanguage: 'unknown' }, 400);
  await change('preferences', { timeZone: 'Invalid/Zone' }, 400);
  const p = await change('profile', { city: 'Test', phone: '00123', dateOfBirth: '1998-06-12' });
  assert.equal(p.id, 'reader');
  assert.equal(p.phone, '00123');
  assert.equal(p.dateOfBirth.slice(0, 10), '1998-06-12');
  assert.ok(!('passwordHash' in p || 'refreshToken' in p));
  const a = await change('me/profile', { country: 'XX' });
  assert.equal(a.city, 'Test');
  const prefs = await change('preferences', {
    preferredLanguage: 'Arabic',
    timeZone: 'Europe/Berlin',
    notificationPrefs: { emailNotifications: false },
  });
  assert.equal(prefs.preferredLanguage, 'ar');
  assert.equal(prefs.notificationPrefs.emailNotifications, false);
  assert.equal(prefs.timeZone, 'Europe/Berlin');
  assert.ok(JSON.stringify(await identity()) === JSON.stringify(before));
  assert.equal(
    (
      await c.query(
        `SELECT 1 FROM audit_logs WHERE "userId"='reader' AND "tenantId"='A' AND action IN ('UPDATE_PROFILE','UPDATE_PREFERENCES')`,
      )
    ).rowCount,
    3,
  );
  return { selfAccountRoutes: 3 };
}
