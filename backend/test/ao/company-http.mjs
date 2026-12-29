import assert from 'node:assert/strict';
export async function companyWrites(c, http) {
  const root = '/company-profiles';
  const draft = { name: 'Tenant A', footer: 'bank\naddress', isDefault: true };
  await c.query(
    `INSERT INTO company_export_profiles (id,"tenantId",name,"isDefault","updatedAt") VALUES ('foreign-profile','B','B',true,now()),('global-profile',NULL,'Global',true,now())`,
  );
  await http(null, 'POST', root, 401, draft);
  await http('reader', 'POST', root, 403, draft);
  await http('alice', 'POST', root, 403, draft);
  await http('admin', 'POST', root, 403, { ...draft, tenantId: 'B' });
  await http('admin', 'POST', root, 400, { ...draft, isDefault: 'yes' });
  await http('admin', 'POST', root, 400, { ...draft, id: 'injected' });
  const first = await http('admin', 'POST', root, 201, draft);
  assert.equal(first.tenantId, 'A');
  assert.equal(first.footer, draft.footer);
  const second = await http('admin', 'POST', root, 201, { name: 'Second', isDefault: true });
  const path = root + '/' + second.id;
  for (const key of ['foreign-profile', 'global-profile']) {
    await http('admin', 'PATCH', root + '/' + key, 404, draft);
    await http('admin', 'DELETE', root + '/' + key, 404);
  }
  await http('admin', 'PATCH', path, 403, { tenantId: 'B' });
  await http('admin', 'PATCH', path, 400, { name: '  ' });
  await http('admin', 'PATCH', path, 400, { deletedAt: new Date().toISOString() });
  await http('reader', 'PATCH', path, 403, { name: 'Denied' });
  await http('alice', 'DELETE', path, 403);
  const updated = await http('admin', 'PATCH', path, 200, { ...second, city: 'Gaza', footer: null });
  assert.equal(updated.city, 'Gaza');
  assert.equal(updated.name, 'Second');
  await http('admin', 'PATCH', path, 409, { ...second, city: 'Stale' });
  const defaults = await c.query(
    `SELECT id FROM company_export_profiles WHERE "isDefault" AND "deletedAt" IS NULL`,
  );
  assert.deepEqual(
    defaults.rows.map((r) => r.id).sort(),
    ['foreign-profile', 'global-profile', second.id].sort(),
  );
  await http('admin', 'DELETE', path, 200);
  await http('admin', 'DELETE', path, 404);
  await http('admin', 'PATCH', path, 404, draft);
  assert.equal(
    (
      await c.query(
        `SELECT city FROM company_export_profiles WHERE id=$1 AND "deletedAt" IS NOT NULL AND NOT "isDefault"`,
        [second.id],
      )
    ).rows[0].city,
    'Gaza',
  );
  assert.equal(
    (
      await c.query(
        `SELECT count(*) n FROM ao_events WHERE tenant='A' AND actor='admin' AND operation LIKE 'COMPANY_PROFILE_%' AND subject=ANY($1)`,
        [[first.id, second.id]],
      )
    ).rows[0].n,
    '4',
  );
  return { companyProfiles: ['tenant defaults', 'permissions', 'stale edit', 'soft delete', 'audit'] };
}
