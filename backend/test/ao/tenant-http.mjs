import assert from 'node:assert/strict';
export async function tenantWrites(c, http) {
  const root = '/tenants',
    dto = { slug: 'ao-unit', name: 'Tenant fixture' };
  const call = (method, path, status, data) => http('admin', method, path, status, data);
  await call('POST', root, 403, dto);
  await call('POST', root + '/B/memberships', 403, { userId: 'alice' });
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('t-authority','admin','OPERATOR')`);
  try {
    await call('POST', root, 403, dto);
    await call('PATCH', root + '/B', 403, { slug: 'not-allowed' });
    await c.query(`UPDATE platform_admins SET level='SUPER' WHERE id='t-authority'`);
    const row = await call('POST', root, 201, dto);
    const p = root + '/' + row.id,
      m = p + '/memberships';
    await call('POST', root, 409, dto);
    assert.equal((await call('PATCH', p, 200, { name: 'Changed' })).name, 'Changed');
    await call('POST', m, 403, { userId: 'admin' });
    await call('POST', m, 201, { userId: 'bob' });
    await call('DELETE', p, 409);
    await call('PUT', m + '/bob/role', 404, { roleId: 'missing' });
    await call('PUT', m + '/bob/role', 200, { roleId: 'Read Only' });
    await call('DELETE', m + '/bob', 200);
    assert.equal((await call('POST', p + '/archive', 201, {})).status, 'SUSPENDED');
    await call('POST', p + '/activate', 201, {});
    assert.equal((await call('DELETE', p, 200)).status, 'INACTIVE');
    await call('POST', p + '/activate', 409, {});
    await call('POST', p + '/restore', 201, {});
    assert.ok(
      (await c.query('SELECT id FROM platform_audit_logs WHERE "tenantId"=$1', [row.id])).rowCount >= 9,
    );
  } finally {
    await c.query("DELETE FROM platform_admins WHERE id='t-authority'");
  }
  return { tenantActions: 9 };
}
