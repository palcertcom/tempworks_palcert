import assert from 'node:assert/strict';

// 'step' has just completed the real login-v2 + 2FA flow, with a mock inbox.
// 'admin' is also SUPER but has no signed second-factor timestamp.
export async function checkAccountSecurity(c, http, mail) {
  const unlock = '/users/protected-b/unlock';
  const reset = '/auth/admin/reset-password/protected-b';
  const recipient = 'protected-b@example.invalid';
  const sent = [];
  const original = mail.sendPasswordResetEmail;
  const current = async () => (await c.query(`SELECT status,"lockedAt","failedLoginAttempts","passwordHash",
    "roleId","agencyId","twoFactorEnabled","refreshToken" FROM users WHERE id='protected-b'`)).rows[0];
  const post = (path, status, who = 'step', body = {}) => http(who, 'POST', path, status, body);
  await c.query(`INSERT INTO users(id,email,"firstName","lastName","passwordHash","roleId","agencyId",
    "updatedAt","lockedAt","failedLoginAttempts","twoFactorEnabled")
    VALUES ('protected-b',$1,'Test','B','fixture','System Admin','agB',now(),now(),3,true)`, [recipient]);
  await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId")
      VALUES ('protected-secondary','protected-b','A'),('protected-home','protected-b','B');
    INSERT INTO platform_admins(id,"userId",level) VALUES ('protected-super','protected-b','SUPER')`);
  mail.sendPasswordResetEmail = async (...args) => { sent.push(args); };
  try {
    const before = await current();
    for (const path of [unlock, reset]) {
      assert.equal((await post(path, 403, 'admin', { paMfaAt: Date.now() })).code, 'AUTH.ACCOUNT_ACTION_MFA');
      await post(path, 404, 'alice');
      await post(path.replace('protected-b', 'platform-step'), 403);
    }
    await post('/auth/resend-activation/protected-b', 404);
    await c.query("UPDATE platform_admins SET level='OPERATOR' WHERE id='step-authority'");
    for (const path of [unlock, reset]) await post(path, 404);
    await c.query("UPDATE platform_admins SET level='SUPER' WHERE id='step-authority'");
    await c.query(`UPDATE users SET "twoFactorEnabled"=false WHERE id='platform-step'`);
    for (const path of [unlock, reset]) await post(path, 403);
    await c.query(`UPDATE users SET "twoFactorEnabled"=true WHERE id='platform-step'`);
    for (const [path, permission] of [[unlock, 'users:create'], [reset, 'users:update']]) {
      const grant = await c.query(`DELETE FROM role_permissions WHERE "roleId"='System Admin'
        AND "permissionId"=(SELECT id FROM permissions WHERE name=$1) RETURNING "permissionId"`, [permission]);
      assert.equal(grant.rowCount, 1);
      try {
        await post(path, 403);
      } finally {
        await c.query(`INSERT INTO role_permissions("roleId","permissionId") VALUES ('System Admin',$1)`,
          [grant.rows[0].permissionId]);
      }
    }
    assert.deepEqual(await current(), before);
    assert.equal(sent.length, 0);
    await post(unlock, 201);
    await post(unlock, 201);
    const clear = { ...before, failedLoginAttempts: 0, lockedAt: null };
    assert.deepEqual(await current(), clear);
    const response = await post(reset, 200, 'step', { email: 'wrong@example.invalid', tenantId: 'A' });
    assert.deepEqual(Object.keys(response), ['message']);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], recipient);
    assert.equal(sent[0][4], true);
    assert.equal((await c.query(`SELECT 1 FROM password_reset_tokens WHERE "userId"='protected-b'
      AND type='ADMIN_INITIATED' AND "usedAt" IS NULL AND token=$1`, [sent[0][2]])).rowCount, 1);
    assert.deepEqual(await current(), clear);
    const actions = ['PASSWORD_RESET_TRIGGERED_BY_ADMIN', 'USER_UNLOCKED'];
    const tenantLogs = (await c.query(`SELECT action FROM audit_logs WHERE "userId"='platform-step'
      AND "tenantId"='B' AND "entityId"='protected-b' ORDER BY action`)).rows;
    const platformLogs = (await c.query(`SELECT action,target FROM platform_audit_logs WHERE "actorId"='platform-step'
      AND "tenantId"='B' AND target->>'targetUserId'='protected-b' ORDER BY action`)).rows;
    for (const rows of [tenantLogs, platformLogs]) assert.deepEqual(rows.map(r => r.action), actions);
    for (const row of platformLogs) assert.deepEqual(row.target, { targetUserId: 'protected-b', actorTenantId: 'A' });
    mail.sendPasswordResetEmail = async () => { throw new Error('mock rejection'); };
    assert.equal((await post(reset, 503)).code, 'AUTH.RESET_DELIVERY_FAILED');
    // A non-platform user in B remains eligible without granting a membership in A.
    await c.query(`DELETE FROM platform_admins WHERE id='protected-super';
      DELETE FROM tenant_memberships WHERE id='protected-secondary';
      UPDATE users SET "lockedAt"=now(),"roleId"='HR Manager',status='SUSPENDED' WHERE id='protected-b'`);
    await post(unlock, 201);
    assert.equal((await current()).status, 'SUSPENDED');
    await post(reset, 400);
    await c.query(`UPDATE users SET "deletedAt"=now() WHERE id='protected-b'`);
    for (const path of [unlock, reset]) await post(path, 404);
  } finally {
    mail.sendPasswordResetEmail = original;
    await c.query(`DELETE FROM password_reset_tokens WHERE "userId"='protected-b';
      DELETE FROM platform_admins WHERE id='protected-super';
      DELETE FROM tenant_memberships WHERE "userId"='protected-b';
      DELETE FROM users WHERE id='protected-b'`);
  }
}
