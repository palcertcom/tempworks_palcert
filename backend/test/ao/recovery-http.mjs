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
      return true; // the provider accepted the message
    };
  }
  const network = globalThis.fetch;
  const env = {
    RECAPTCHA_SECRET_KEY: 'test-only',
    FRONTEND_URL: 'https://careers.example.invalid',
    RESEND_API_KEY: 'synthetic-only',
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const email = 'recovery+99@example.invalid',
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
    Object.assign(process.env, env);
    globalThis.fetch = async (url, opts) => {
      if (url === 'https://www.google.com/recaptcha/api/siteverify') {
        assert.equal(opts.body.get('secret'), env.RECAPTCHA_SECRET_KEY);
        const token = opts.body.get('response');
        if (token === 'offline') throw new Error('test-only outage');
        return Response.json({
          hostname: token === 'other-host' ? 'elsewhere.example.invalid' : 'careers.example.invalid',
          success: token !== 'invalid',
        });
      }
      assert.equal(new URL(url).origin, live.origin);
      return network(url, opts);
    };
    const forgot = (status, fields) => call('forgot-password', status, { email, ...fields });
    await forgot(400, {});
    await forgot(400, { recaptchaToken: 'invalid' });
    await forgot(400, { recaptchaToken: 'other-host' });
    await forgot(400, { recaptchaToken: 'unused', tenantId: 'B' });
    await forgot(503, { recaptchaToken: 'offline' });
    delete process.env.RESEND_API_KEY;
    await forgot(503, { recaptchaToken: 'no-config' });
    process.env.RESEND_API_KEY = env.RESEND_API_KEY;
    const blank = await forgot(200, { email: 'recovery@example.invalid', recaptchaToken: 'absent' });
    assert.equal(box.sendPasswordResetEmail, undefined);
    assert.deepEqual(await forgot(200, { recaptchaToken: 'valid' }), blank);
    assert.equal(box.sendPasswordResetEmail[0], email);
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
    globalThis.fetch = network;
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    Object.assign(mail, originals);
  }
  return { accountRecovery: 5 };
}
