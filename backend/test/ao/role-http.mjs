import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

async function platformWrites(c, http, tokens, mailbox, mail) {
  const { freshPlatformFactor } = require('../../dist/src/saas/platform-admin/platform-admin.guard');
  const now = Date.now();
  assert.equal(freshPlatformFactor(now - 1800000, now), true);
  for (const at of [undefined, null, '1', NaN, now + 1, now - 1800001])
    assert.equal(freshPlatformFactor(at, now), false);
  const prior = process.env.PLATFORM_ADMIN_HTTP_ENABLED;
  const email = 'verified-admin@example.invalid',
    password = randomBytes(20).toString('hex');
  const path = '/_platform/admin/grants',
    grant = { userId: 'admin-test', level: 'SUPPORT', reason: 'Synthetic approval' };
  const remove = { reason: 'Synthetic revocation' };
  const login = () => http(null, 'POST', '/auth/login-v2', 200, { email, password, company: 'test-a' });
  await c.query(
    `INSERT INTO users(id,email,"firstName","lastName","passwordHash","roleId","agencyId","updatedAt","twoFactorEnabled") VALUES ('platform-step',$1,'Lab','Operator',$2,'System Admin','agA',now(),true)`,
    [email, await bcrypt.hash(password, 10)],
  );
  await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES ('platform-m','platform-step','A');
 INSERT INTO platform_admins(id,"userId",level) VALUES ('step-authority','platform-step','SUPER')`);
  try {
    const ch = await login();
    assert.equal(ch.twoFactorRequired, true);
    assert.equal(mailbox.at(-1).to, email);
    const proof = { challengeId: ch.challengeId, code: mailbox.at(-1).code };
    const verified = await http(null, 'POST', '/auth/2fa/verify', 200, proof);
    tokens.step = verified.accessToken;
    await http(null, 'POST', '/auth/2fa/verify', 401, proof);
    process.env.PLATFORM_ADMIN_HTTP_ENABLED = 'false';
    await http('step', 'POST', path, 404, grant);
    process.env.PLATFORM_ADMIN_HTTP_ENABLED = 'true';
    await http('admin', 'POST', path, 403, grant);
    await http('admin', 'PUT', '/users/admin-test/platform-admin-level', 403, { level: 'SUPER' });
    await http('step', 'POST', path, 403, { ...grant, userId: 'platform-step' });
    await http('step', 'POST', path, 403, { ...grant, userId: 'bob' });
    await http('step', 'POST', path, 201, grant);
    assert.equal(
      (await c.query(`SELECT level FROM platform_admins WHERE "userId"='admin-test'`)).rows[0].level,
      'SUPPORT',
    );
    await c.query(`UPDATE platform_admins SET level='SUPPORT' WHERE id='step-authority'`);
    await http('step', 'DELETE', path + '/admin-test', 403, remove);
    await c.query(`UPDATE platform_admins SET level='SUPER' WHERE id='step-authority'`);
    await http('step', 'DELETE', path + '/admin-test', 200, remove);
    assert.equal((await c.query(`SELECT 1 FROM platform_admins WHERE "userId"='admin-test'`)).rowCount, 0);
    assert.equal(
      (await c.query(`SELECT 1 FROM platform_audit_logs WHERE "actorId"='platform-step'`)).rowCount,
      2,
    );
    await (await import('./account-security.mjs')).checkAccountSecurity(c, http, mail);
    const rotated = await http(null, 'POST', '/auth/refresh', 200, { refreshToken: verified.refreshToken });
    tokens.step = rotated.accessToken;
    for (const path of ['/users/bob/unlock', '/auth/admin/reset-password/bob'])
      assert.equal((await http('step', 'POST', path, 403, {})).code, 'AUTH.ACCOUNT_ACTION_MFA');
    await http('step', 'POST', path, 403, grant);
  } finally {
    if (prior === undefined) delete process.env.PLATFORM_ADMIN_HTTP_ENABLED;
    else process.env.PLATFORM_ADMIN_HTTP_ENABLED = prior;
    delete tokens.step;
    await c.query(`DELETE FROM platform_admins WHERE id='step-authority';
   UPDATE users SET "refreshToken"=NULL, "deletedAt"=now() WHERE id='platform-step'`);
  }
}
export async function roleWrites(c, http, tokens, mailbox, mail) {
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
    await platformWrites(c, http, tokens, mailbox, mail);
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
  return { roleActions: 6, verifiedPlatformActions: 2 };
}
