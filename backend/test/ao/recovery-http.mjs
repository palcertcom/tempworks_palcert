import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function recoveryWrites(c, http, live) {
  const mail = live.app.get(require('../../dist/src/email/email.service').EmailService);
  const originals = {},
    box = {};
  for (const method of [
    'sendActivationEmail',
    'sendWelcomeEmail',
    'sendPasswordResetEmail',
    'sendPasswordChangedConfirmation',
  ]) {
    originals[method] = mail[method];
    mail[method] = async (...args) => {
      box[method] = args;
    };
  }
  const email = 'recovery@example.invalid',
    password = 'Test9@account';
  const call = (path, status, d, who = null) => http(who, 'POST', '/auth/' + path, status, d);
  try {
    await c.query(
      `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId",status,"updatedAt") VALUES('recover',$1,'locked','Test','Recovery','Read Only','agA','PENDING',now())`,
      [email],
    );
    await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES('m-recover','recover','A')`);
    await call('resend-activation/recover', 404, {}, 'other');
    await call('resend-activation/recover', 200, {}, 'admin');
    const token = box.sendActivationEmail[2];
    await call('activate', 400, { token, password: 'weak' });
    const result = await call('activate', 200, { token, password });
    assert.ok(result.accessToken);
    await call('activate', 400, { token, password });
    const blank = await call('forgot-password', 200, { email: 'absent@example.invalid' });
    assert.deepEqual(await call('forgot-password', 200, { email }), blank);
    const first = box.sendPasswordResetEmail[2];
    await call('admin/reset-password/recover', 403, {}, 'reader');
    await call('admin/reset-password/recover', 404, {}, 'other');
    await call('admin/reset-password/recover', 200, {}, 'admin');
    const second = box.sendPasswordResetEmail[2],
      newPassword = 'Change@9new';
    assert.notEqual(first, second);
    await call('reset-password', 200, { token: second, newPassword });
    for (const value of [first, second]) await call('reset-password', 400, { token: value, newPassword });
    assert.equal(
      (await c.query(`SELECT "refreshToken" FROM users WHERE id='recover'`)).rows[0].refreshToken,
      null,
    );
  } finally {
    Object.assign(mail, originals);
  }
  return { accountRecovery: 5 };
}
