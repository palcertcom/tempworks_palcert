import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function accountWrites(c, http, live, tokens) {
  const mail = live.app.get(require('../../dist/src/email/email.service').EmailService),
    send = mail.sendPasswordChangedConfirmation;
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService),
    upload = storage.uploadFile;
  let count = 0;
  mail.sendPasswordChangedConfirmation = async () => {
    count++;
  };
  storage.uploadFile = async (b, o) => ({ url: o.keyPrefix + '/mock.png' });
  async function photo(path, who, code) {
    const body = new FormData();
    body.append(
      'photo',
      new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], {
        type: 'image/png',
      }),
      'a.png',
    );
    const r = await fetch(live.origin + '/api/v1/users/' + path + '/photo', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens[who] },
      body,
    });
    assert.equal(r.status, code, await r.text());
  }
  try {
    await photo('me', 'bob', 201);
    await photo('other', 'admin', 404);
    await photo('bob', 'admin', 201);
    await http('reader', 'POST', '/users/bob/unlock', 403, {});
    await http('admin', 'POST', '/users/other/unlock', 404, {});
    await http('admin', 'POST', '/users/bob/unlock', 201, {});
    await c.query("UPDATE users SET \"approvalStatus\"='PENDING_APPROVAL' WHERE id='agent'");
    await http('admin', 'POST', '/users/agent/approve', 201, {});
    await http('admin', 'POST', '/users/agent/approve', 409, {});
    await http('admin', 'POST', '/users/agent/manager-override', 400, { allowManagerEdit: 'false' });
    await http('admin', 'POST', '/users/agent/manager-override', 201, { allowManagerEdit: false });
    for (const k of ['enable', 'disable'])
      assert.equal((await http('bob', 'POST', '/auth/2fa/' + k, 200, {})).twoFactorEnabled, k === 'enable');
    await http('bob', 'POST', '/auth/switch-tenant', 401, { tenantId: 'B' });
    await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES ('bob-away','bob','B')`);
    const away = await http('bob', 'POST', '/auth/switch-tenant', 200, { tenantId: 'B' });
    const refreshed = await http(null, 'POST', '/auth/refresh', 200, { refreshToken: away.refreshToken });
    await http(null, 'POST', '/auth/refresh', 401, { refreshToken: away.refreshToken });
    tokens.bob = refreshed.accessToken;
    const next = await http('bob', 'POST', '/auth/switch-tenant', 200, { tenantId: 'A' });
    await http('bob', 'POST', '/auth/2fa/enable', 401, {});
    tokens.bob = next.accessToken;
    await c.query(`DELETE FROM tenant_memberships WHERE id='bob-away'`);
    const currentPassword = 'OldExample!52',
      newPassword = 'NewExample!62';
    await c.query('UPDATE users SET "passwordHash"=$1 WHERE id=$2', [
      await require('bcryptjs').hash(currentPassword, 4),
      'bob',
    ]);
    await http('bob', 'POST', '/auth/change-password', 400, { currentPassword: 'wrong', newPassword });
    const changed = await http('bob', 'POST', '/auth/change-password', 200, { currentPassword, newPassword });
    assert.equal(count, 1);
    await http('bob', 'POST', '/auth/2fa/disable', 401, {});
    tokens.bob = changed.accessToken;
    await http('bob', 'POST', '/auth/2fa/disable', 200, {});
  } finally {
    mail.sendPasswordChangedConfirmation = send;
    storage.uploadFile = upload;
  }
  return { accountRoutes: 9 };
}
