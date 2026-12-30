import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function agencyWrites(c, http, ids, live, tokens) {
  const base = '/agencies',
    data = {
      name: 'Agency example',
      country: 'XX',
      contactFirstName: 'Contact',
      contactLastName: 'Example',
      email: 'sample-agency@example.invalid',
      phone: '000',
    };
  // Document Explorer and Agencies request the selected tenant alongside pagination.
  const list = (who, query, status = 200) => http(who, 'GET', base + '?' + query, status);
  const checkList = (response, tenant, expected, limit) => {
    assert.equal(response.meta.limit, limit);
    assert.equal(response.meta.total, response.data.length);
    assert.ok(response.data.every(row => row.tenantId === tenant));
    for (const id of expected) assert.ok(response.data.some(row => row.id === id));
  };
  await list(null, 'limit=200&tenantId=A', 401);
  checkList(await list('admin', 'limit=200&tenantId=A'), 'A', ['agA', 'agC'], 200);
  checkList(await list('other', 'limit=100'), 'B', ['agB'], 100);
  const restricted = await list('agent', 'limit=200&tenantId=A');
  assert.deepEqual(restricted.data.map(row => row.id), ['agA']);
  assert.equal(restricted.meta.total, 1);
  await list('agent', 'tenantId=B', 403);
  await list('admin', 'tenantId=B', 403);
  await list('admin', 'tenantId=A&unexpected=1', 400);
  await list('admin', 'tenantId=A&limit=0', 400);
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('agency-scope','admin','SUPER')`);
  try {
    checkList(await list('admin', 'limit=200&tenantId=B'), 'B', ['agB'], 200);
    checkList(await list('admin', 'limit=100&tenantId=A'), 'A', ['agA', 'agC'], 100);
    await list('admin', 'tenantId=missing', 400);
    await list('admin', 'tenantId=%20', 400);
    await list('admin', 'tenantId=A&tenantId=B', 400);
  } finally {
    await c.query("DELETE FROM platform_admins WHERE id='agency-scope'");
  }
  await list('admin', 'tenantId=B', 403);

  await http('alice', 'POST', base, 403, data);
  await http('admin', 'POST', base, 403, { ...data, tenantId: 'B' });
  const row = await http('admin', 'POST', base, 201, data);
  assert.equal(row.tenantId, 'A');
  assert.equal(row.contactPerson, 'Contact Example');
  const path = base + '/' + row.id;
  await http('other', 'PATCH', path, 404, { phone: '12345' });
  await http('admin', 'PATCH', path, 403, { tenantId: 'B' });
  assert.equal((await http('alice', 'PATCH', path, 200, { phone: '12345' })).phone, '12345');
  const override = path + '/permission-overrides',
    change = { permission: 'employees:read', allow: false };
  await http('admin', 'POST', base + '/agB/permission-overrides', 404, change);
  await http('alice', 'POST', override, 403, change);
  await http('admin', 'POST', override, 400, { ...change, allow: 'false' });
  assert.equal((await http('admin', 'POST', override, 201, change)).allow, false);
  await http('admin', 'DELETE', override + '/employees:read', 200);
  await http('admin', 'DELETE', override + '/employees:read', 404);
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const orig = storage.uploadFile;
  let n = 0;
  storage.uploadFile = async (b, opts) => {
    n++;
    return { url: opts.keyPrefix + '/test.png' };
  };
  try {
    for (const who of ['other', 'admin']) {
      const body = new FormData();
      body.append(
        'logo',
        new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], {
          type: 'image/png',
        }),
        'a.png',
      );
      const res = await fetch(live.origin + '/api/v1' + path + '/logo', {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + tokens[who] },
        body,
      });
      assert.equal(res.status, who === 'admin' ? 200 : 404, await res.text());
      assert.equal(n, who === 'admin' ? 1 : 0);
    }
  } finally {
    storage.uploadFile = orig;
  }
  await http('admin', 'DELETE', base + '/agA', 409);
  await http('admin', 'DELETE', base + '/agB', 404);
  await http('admin', 'DELETE', path, 200);
  await http('admin', 'DELETE', path, 404);
  return { agencyRoutes: 6 };
}
