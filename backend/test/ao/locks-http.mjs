import assert from 'node:assert/strict';
export async function lockWrites(c, http, ids) {
  const path = '/attendance/locked-periods',
    payload = { year: 2038, month: 7 },
    employeeId = ids.A;
  await http('reader', 'POST', path, 403, payload);
  await http('admin', 'POST', path, 404, { ...payload, employeeId: ids.B });
  for (const d of [{ ...payload, employeeId }, payload]) {
    const r = await http('alice', 'POST', path, 201, d);
    assert.equal(r.scope, d.employeeId ? 'EMPLOYEE' : 'TENANT');
    await http('alice', 'POST', path, 409, d);
    await http('other', 'DELETE', path + '/' + r.id, 404);
    await http('alice', 'POST', '/attendance', 400, {
      employeeId,
      date: '2038-07-08',
      status: 'PRESENT',
      checkIn: '08:00',
      checkOut: '16:00',
    });
    await http('admin', 'DELETE', path + '/' + r.id, 200);
    await http('admin', 'DELETE', path + '/' + r.id, 404);
  }
  await c.query(
    `INSERT INTO audit_logs(id,"tenantId",action,entity,"entityId") VALUES ('log-a','A','UPDATE','AOLab','a'),('log-b','B','UPDATE','AOLab','b'),('log-c','A','UPDATE','AOLab','c')`,
  );
  await http('admin', 'DELETE', '/logs/log-b', 404);
  await http('admin', 'DELETE', '/logs/log-a', 200);
  await http('admin', 'DELETE', '/logs', 403);
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('lock-admin','admin','SUPER')`);
  try {
    await http('admin', 'DELETE', '/logs?fromDate=oops', 400);
    assert.equal((await http('admin', 'DELETE', '/logs?entity=AOLab', 200)).deleted, 1);
    assert.deepEqual(
      (await c.query(`SELECT id FROM audit_logs WHERE entity='AOLab' AND "deletedAt" IS NULL`)).rows,
      [{ id: 'log-b' }],
    );
  } finally {
    await c.query(
      `DELETE FROM platform_admins WHERE id='lock-admin';DELETE FROM audit_logs WHERE entity='AOLab'`,
    );
  }
  return { locksAndLogs: 4 };
}
