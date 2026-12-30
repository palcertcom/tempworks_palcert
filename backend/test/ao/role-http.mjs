import assert from 'node:assert/strict';
export async function roleWrites(c, http) {
  const call = (method, p, status, d) => http('admin', method, p, status, d);
  const p = '/users/agent/permissions',
    grant = { permission: 'employees:read', granted: false };
  await call('POST', '/users/other/permissions', 404, grant);
  await call('POST', p, 400, { ...grant, granted: 1 });
  await call('POST', p, 201, grant);
  await call('DELETE', p + '/employees:read', 200);
  const dto = { name: 'Test role', permissionIds: ['employees:read'] };
  await call('POST', '/roles', 403, dto);
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('role-authority','admin','SUPER')`);
  try {
    await call('POST', '/_platform/admin/grants', 403, { userId: 'bob', level: 'SUPPORT', reason: 'Test' });
    await call('DELETE', '/_platform/admin/grants/bob', 403, { reason: 'Test' });
    const path = '/users/bob/platform-admin-level';
    await call('PUT', path, 403, { level: 'SUPER' });
    await call('PUT', '/users/admin/platform-admin-level', 403, { level: 'NONE' });
    await c.query(
      `INSERT INTO users(id,email,"firstName","lastName","passwordHash","roleId","agencyId","updatedAt") VALUES ('admin-test','admin-test@example.invalid','Test','Account','locked','System Admin','agA',now())`,
    );
    for (const level of ['SUPPORT', 'OPERATOR', 'NONE'])
      await call('PUT', '/users/admin-test/platform-admin-level', 200, { level });
    await c.query("DELETE FROM users WHERE id='admin-test'");
    const r = await call('POST', '/roles', 201, dto);
    assert.equal(r.permissions.length, 1);
    await call('PATCH', '/roles/' + r.id, 200, { permissionIds: [], description: 'Test' });
    await call('DELETE', '/roles/' + r.id, 200);
    assert.equal(
      (await c.query('SELECT id FROM role_permission_changes WHERE "roleId"=$1', [r.id])).rowCount,
      2,
    );
  } finally {
    await c.query("DELETE FROM platform_admins WHERE id='role-authority'");
  }
  return { roleActions: 6, disabledPlatformActions: 2 };
}
