import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function directoryWrites(c, http, live) {
  const mail = live.app.get(require('../../dist/src/email/email.service').EmailService);
  const send = mail.sendActivationEmail;
  let count = 0;
  mail.sendActivationEmail = async () => {
    count++;
  };
  try {
    const p = '/users',
      d = {
        email: 'directory@example.invalid',
        firstName: 'Test',
        lastName: 'Record',
        roleId: 'Read Only',
        agencyId: 'agA',
      };
    await http('reader', 'POST', p, 403, d);
    await http('admin', 'POST', p, 403, { ...d, agencyId: 'agB' });
    const a = await http('admin', 'POST', p, 201, d);
    assert.equal(count, 1);
    assert.ok(!('passwordHash' in a));
    assert.equal(a.status, 'PENDING');
    assert.equal(
      (await c.query('SELECT "tenantId" FROM tenant_memberships WHERE "userId"=$1', [a.id])).rows[0].tenantId,
      'A',
    );
    const route = p + '/' + a.id;
    await http('admin', 'POST', p, 409, d);
    await http('other', 'PATCH', route, 404, { firstName: 'No' });
    await http('admin', 'PATCH', route, 403, { agencyId: 'agB' });
    await http('admin', 'PATCH', route, 200, { firstName: 'Changed' });
    await http('admin', 'DELETE', '/users/admin', 403);
    await http('admin', 'DELETE', route, 200);
    await http('admin', 'DELETE', route, 404);
    const imported = await http('admin', 'POST', p + '/bulk-import', 201, {
      records: [
        { ...d, email: 'bulk-directory@example.invalid' },
        { ...d, agencyId: 'agB' },
        { ...d, status: 'ACTIVE' },
      ],
    });
    assert.equal(imported.success, 1);
    assert.equal(imported.failed, 2);
  } finally {
    mail.sendActivationEmail = send;
  }
  return { directoryRoutes: 4 };
}
