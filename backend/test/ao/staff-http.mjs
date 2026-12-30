import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function staffWrites(c, http, ids, live, tokens) {
  const employee = {
    firstName: 'Example',
    lastName: 'Staff',
    email: 'staff-test@example.invalid',
    phone: '+12025550128',
    nationality: 'XX',
    dateOfBirth: '1990-01-02',
    addressLine1: 'Example',
    city: 'Example',
    country: 'XX',
    postalCode: '000',
  };
  const { id } = await http('admin', 'POST', '/employees', 201, employee);
  const p = '/employees/' + id,
    a = p + '/agency-access';
  await http('reader', 'POST', a, 403, { agencyId: 'agC' });
  await http('admin', 'POST', a, 404, { agencyId: 'agB' });
  const grant = await http('admin', 'POST', a, 201, { agencyId: 'agC', canEdit: false });
  assert.equal(grant.canEdit, false);
  const edit = await http('admin', 'PATCH', a + '/agC', 200, { canEdit: true });
  assert.equal(edit.canEdit, true);
  await http('admin', 'DELETE', a + '/agC', 200);
  await http('admin', 'PATCH', a + '/agC', 404, { canEdit: true });
  await http('other', 'PATCH', p + '/status', 404, { status: 'ACTIVE' });
  await http('admin', 'PATCH', p + '/status', 400, { status: 'fake' });
  assert.equal((await http('admin', 'PATCH', p + '/status', 200, { status: 'ACTIVE' })).status, 'ACTIVE');
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const orig = storage.uploadFile;
  let n = 0;
  storage.uploadFile = async (buffer, opts) => {
    n++;
    return { url: opts.keyPrefix + '/private.png' };
  };
  try {
    for (const who of ['other', 'admin']) {
      const body = new FormData();
      body.append(
        'photo',
        new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], {
          type: 'image/png',
        }),
        'a.png',
      );
      const res = await fetch(live.origin + '/api/v1' + p + '/photo', {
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
  await http('alice', 'DELETE', p, 403);
  await http('admin', 'DELETE', p, 200);
  await http('admin', 'DELETE', p, 404);
  assert.equal(
    (await c.query('SELECT "deletedBy" FROM employees WHERE id=$1 AND "deletedAt" IS NOT NULL', [id])).rows[0]
      .deletedBy,
    'admin',
  );
  return { employeeRoutes: 6 };
}
