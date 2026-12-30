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
