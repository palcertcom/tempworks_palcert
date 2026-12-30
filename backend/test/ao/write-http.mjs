import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import assert from 'node:assert/strict';
async function revokeDuringAssignment(c, http, assign, who, expected) {
  const membership = 'm-' + who;
  await c.query('BEGIN');
  let pending;
  try {
    assert.equal(
      (
        await c.query(`UPDATE tenant_memberships SET status='SUSPENDED' WHERE id=$1 AND status='ACTIVE'`, [
          membership,
        ])
      ).rowCount,
      1,
    );
    pending = http('admin', 'PATCH', assign, expected, { ownerUserId: 'bob' });
    pending.catch(() => {});
    const deadline = Date.now() + 7500;
    let waited = false;
    do {
      const r = await c.query(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
     AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`);
      if (r.rows[0].blocked) {
        waited = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 20));
    } while (Date.now() < deadline);
    assert.ok(waited, 'authorization check did not lock ' + who);
    await c.query('COMMIT');
    await pending;
  } catch (e) {
    await c.query('ROLLBACK');
    await pending?.catch(() => {});
    throw e;
  } finally {
    await c.query(`UPDATE tenant_memberships SET status='ACTIVE' WHERE id=$1`, [membership]);
  }
}
export async function verifyR2Writes(c, http, ids, capture, tokens, mailbox) {
  const path = '/employees/' + ids.A + '/profile-lock',
    manager = '/agencies/agA/manager',
    assign = '/applicants/sample/owner',
    mute = '/documents/doc/notifications/mute';
  const baseline = await capture();
  await http('reader', 'PATCH', path, 403, { locked: true });
  await http('other', 'PATCH', path, 404, { locked: true });
  await http('admin', 'PATCH', path, 400, { locked: 'false' });
  await http('admin', 'PATCH', path, 400, { locked: true, tenantId: 'B' });
  await http('admin', 'PATCH', assign, 404, { ownerUserId: 'other' });
  await http('admin', 'PATCH', assign, 400, { ownerUserId: { not: null } });
  await http('alice', 'PATCH', manager, 403, { userId: 'alice' });
  await http('admin', 'PATCH', manager, 404, { userId: 'remote' });
  await http('admin', 'PATCH', manager, 404, { userId: 'other' });
  await http('admin', 'POST', mute, 400, { reason: '' });
  await http('other', 'POST', mute, 404, { reason: 'test' });
  // No employee edit grant exists yet. The live handler must deny the mutation.
  await http('admin', 'DELETE', '/employees/' + ids.A, 403);
  await http('admin', 'POST', '/recycle-bin/cleanup', 503, {});
  await revokeDuringAssignment(c, http, assign, 'bob', 404);
  await revokeDuringAssignment(c, http, assign, 'admin', 403);
  assert.deepEqual(await capture(), baseline);
  await http('admin', 'PATCH', manager, 200, { userId: 'bob' });
  assert.equal((await c.query('SELECT "managerId" AS id FROM agencies WHERE id=\'agA\'')).rows[0].id, 'bob');
  await http('admin', 'PATCH', assign, 200, { ownerUserId: 'bob' });
  await http('admin', 'PATCH', assign, 200, { ownerUserId: 'bob' });
  assert.equal(
    (await c.query('SELECT "ownerUserId" AS id FROM applicants WHERE id=\'sample\'')).rows[0].id,
    'bob',
  );
  await http('admin', 'PATCH', assign, 200, { ownerUserId: null });
  await http('alice', 'PATCH', path, 403, { locked: true });
  await c.query(
    `INSERT INTO employee_agency_access(id,"employeeId","agencyId","canEdit") VALUES('write-grant',$1,'agA',false)`,
    [ids.A],
  );
  await http('alice', 'PATCH', path, 403, { locked: true });
  await c.query(`UPDATE employee_agency_access SET "canEdit"=true WHERE id='write-grant'`);
  await http('alice', 'PATCH', path, 200, { locked: true });
  await http('alice', 'PATCH', path, 200, { locked: true });
  assert.equal(
    (await c.query('SELECT "profileLockedBy" AS id FROM employees WHERE id=$1', [ids.A])).rows[0].id,
    'alice',
  );
  await http('alice', 'PATCH', path, 200, { locked: false });
  const released = (
    await c.query('SELECT "profileLockedBy" AS id,"profileLockedAt" AS at FROM employees WHERE id=$1', [
      ids.A,
    ])
  ).rows[0];
  assert.deepEqual(released, { id: null, at: null });
  // Synthetic pending rows test tenant and event filtering, not delivery.
  await c.query(`INSERT INTO notification_email_outbox("tenantId","userId",email,"eventType",title,message,"documentId")
 VALUES('A','admin','admin@example.invalid','DOCUMENT_EXPIRED','synthetic','test','doc'),
       ('B','other','other@example.invalid','DOCUMENT_EXPIRED','synthetic','test','doc'),
       ('A','admin','admin@example.invalid','TEST','synthetic','test','doc')`);
  const result = await http('admin', 'POST', mute, 200, { reason: 'synthetic' });
  assert.equal(result.pendingEmailsCancelled, 1);
  await http('admin', 'DELETE', mute, 200);
  const r = (
    await c.query(
      `SELECT "tenantId","eventType",status FROM notification_email_outbox WHERE title='synthetic'`,
    )
  ).rows;
  assert.equal(r.length, 3);
  for (const row of r)
    assert.equal(
      row.status,
      row.tenantId === 'A' && row.eventType === 'DOCUMENT_EXPIRED' ? 'CANCELLED' : 'PENDING',
    );
  const totals = (
    await c.query(
      `SELECT action,count(*)::int AS n FROM audit_logs WHERE action IN ('ASSIGN_OWNER','EMPLOYEE_PROFILE_LOCK') GROUP BY action ORDER BY action`,
    )
  ).rows;
  assert.deepEqual(totals, [
    { action: 'ASSIGN_OWNER', n: 2 },
    { action: 'EMPLOYEE_PROFILE_LOCK', n: 2 },
  ]);
  await http('exitUser', 'POST', '/auth/logout', 200, {});
  await http('exitUser', 'GET', '/auth/me', 401);
  await http('exitUser', 'POST', '/auth/logout', 401, {});
  const employee = {
    firstName: 'Test',
    lastName: 'Worker',
    email: 'test-worker@example.invalid',
    phone: '+12025550123',
    nationality: 'XX',
    dateOfBirth: '1990-01-02',
    addressLine1: 'Example',
    city: 'Example',
    country: 'XX',
    postalCode: '000',
  };
  await http('reader', 'POST', '/employees', 403, employee);
  await http('admin', 'POST', '/employees', 403, { ...employee, tenantId: 'B' });
  await http('admin', 'POST', '/employees', 400, { ...employee, createdById: 'other' });
  const saved = await http('admin', 'POST', '/employees', 201, employee);
  assert.equal(saved.tenantId, 'A');
  assert.equal(saved.createdById, 'admin');
  assert.equal(saved.agencyId, 'agA');
  await http('admin', 'POST', '/employees', 409, employee);
  const employeePath = '/employees/' + saved.id;
  await http('other', 'PATCH', employeePath, 404, { firstName: 'Denied' });
  await http('admin', 'PATCH', employeePath, 403, { agencyId: 'agB' });
  await http('admin', 'PATCH', employeePath, 400, { deletedAt: '2020-01-01' });
  const updated = await http('admin', 'PATCH', employeePath, 200, { firstName: 'Updated' });
  assert.equal(updated.firstName, 'Updated');
  assert.equal(updated.employeeNumber, saved.employeeNumber);
  assert.equal(
    (
      await c.query('SELECT count(*)::int n FROM audit_logs WHERE "entityId"=$1 AND "tenantId"=$2', [
        saved.id,
        'A',
      ])
    ).rows[0].n,
    2,
  );
  await c.query('UPDATE employee_agency_access SET "canEdit"=false WHERE "employeeId"=$1', [saved.id]);
  await http('admin', 'PATCH', employeePath, 403, { lastName: 'Denied' });
  const password = randomBytes(22).toString('hex');
  const login = '/auth/login-v2',
    dto = { company: 'test-a', email: 'exituser@example.invalid', password };
  const fail = () => http(null, 'POST', login, 401, dto);
  await c.query(`UPDATE users SET email=$1,"passwordHash"=$2 WHERE id='exitUser'`, [
    dto.email,
    await bcrypt.hash(password, 10),
  ]);
  await http(null, 'POST', login, 400, { ...dto, tenantId: 'A' });
  await http(null, 'POST', login, 401, { ...dto, company: 'test-b' });
  await c.query(`UPDATE tenant_memberships SET status='SUSPENDED' WHERE id='m-exitUser'`);
  await c.query(`INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId","updatedAt")
 SELECT 'unlinked','unlinked@example.invalid',"passwordHash",'Lab','Unlinked',"roleId","agencyId",now() FROM users WHERE id='exitUser'`);
  await http(null, 'POST', login, 401, { ...dto, email: 'unlinked@example.invalid' });
  assert.equal((await c.query(`SELECT id FROM tenant_memberships WHERE "userId"='unlinked'`)).rowCount, 0);
  await fail();
  await c.query(`UPDATE tenant_memberships SET status='ACTIVE' WHERE id='m-exitUser'`);
  await c.query(`UPDATE users SET "twoFactorEnabled"=true WHERE id='exitUser'`);
  const first = await http(null, 'POST', login, 200, dto);
  assert.equal(first.twoFactorRequired, true);
  assert.equal(first.accessToken, undefined);
  assert.equal(mailbox.length, 1);
  assert.equal(mailbox[0].to, dto.email);
  const verify = (challengeId, code, status) =>
    http(null, 'POST', '/auth/2fa/verify', status, { challengeId, code });
  await verify(first.challengeId, '000000', 401);
  const second = await http(null, 'POST', '/auth/2fa/resend', 200, { challengeId: first.challengeId });
  assert.equal(mailbox.length, 2);
  await verify(first.challengeId, mailbox[0].code, 401);
  assert.equal(
    (await c.query('SELECT attempts FROM two_factor_challenges WHERE challenge=$1', [second.challengeId]))
      .rows[0].attempts,
    1,
  );
  const verified = await verify(second.challengeId, mailbox[1].code, 200);
  assert.ok(verified.accessToken && verified.refreshToken);
  await verify(second.challengeId, mailbox[1].code, 401);
  tokens.factor = verified.accessToken;
  await http('factor', 'POST', '/auth/logout', 200, {});
  delete tokens.factor;
  await c.query(`UPDATE users SET "twoFactorEnabled"=false WHERE id='exitUser'`);
  const state = async () =>
    (
      await c.query(
        `SELECT "failedLoginAttempts" AS n,"lockedAt" IS NOT NULL AS locked,"refreshToken" IS NOT NULL AS signed FROM users WHERE id='exitUser'`,
      )
    ).rows[0];
  assert.deepEqual(await state(), { n: 0, locked: false, signed: false });
  for (let i = 1; i <= 3; i++) {
    await http(null, 'POST', login, 401, { ...dto, password: 'wrong' });
    assert.deepEqual(await state(), { n: i, locked: i === 3, signed: false });
  }
  await fail();
  await c.query(
    `UPDATE users SET "lockedAt"=(clock_timestamp() AT TIME ZONE 'UTC')-interval '2 hours' WHERE id='exitUser'`,
  );
  const session = await http(null, 'POST', login, 200, dto);
  assert.equal(session.user.id, 'exitUser');
  assert.ok(session.accessToken && session.refreshToken);
  assert.deepEqual(await state(), { n: 0, locked: false, signed: true });
  assert.equal(
    (
      await c.query(
        `SELECT COUNT(*)::int n FROM audit_logs WHERE action='LOGIN' AND "userId"='exitUser' AND "tenantId"='A'`,
      )
    ).rows[0].n,
    2,
  );
  tokens.loginUser = session.accessToken;
  assert.equal((await http('loginUser', 'GET', '/auth/me', 200)).id, 'exitUser');
  await http('loginUser', 'POST', '/auth/logout', 200, {});
  await http('loginUser', 'GET', '/auth/me', 401);
  const legacy = { email: dto.email, password };
  await http(null, 'POST', '/auth/login', 400, { ...legacy, tenantId: 'A' });
  await http(null, 'POST', '/auth/login', 401, { ...legacy, agencyId: 'wrong' });
  await http(null, 'POST', '/auth/login', 401, { ...legacy, company: 'test-b' });
  const signed = await http(null, 'POST', '/auth/login', 200, legacy);
  const refresh = (refreshToken, status) => http(null, 'POST', '/auth/refresh', status, { refreshToken });
  await refresh(signed.accessToken, 401);
  const next = await refresh(signed.refreshToken, 200);
  assert.ok(next.refreshToken && next.refreshToken !== signed.refreshToken);
  await refresh(signed.refreshToken, 401);
  await c.query("UPDATE tenant_memberships SET status='SUSPENDED' WHERE id='m-exitUser'");
  await refresh(next.refreshToken, 401);
  await c.query("UPDATE tenant_memberships SET status='ACTIVE' WHERE id='m-exitUser'");
  tokens.loginUser = next.accessToken;
  await http('loginUser', 'POST', '/auth/logout', 200, {});
  await refresh(next.refreshToken, 401);
  delete tokens.loginUser;
  assert.deepEqual(await state(), { n: 0, locked: false, signed: false });
  await verifyCompanyLogin(c, http, tokens, mailbox);
  return {
    companyMembershipLogin: true,
    memberRevocationRaces: 2,
    passwordLogin: true,
    lockout: true,
    secondFactorRequired: true,
    secondFactorReplayRejected: true,
    employeeCreateAndUpdate: true,
    legacyLogin: true,
    rotatedRefresh: true,
    denialsPreserved: true,
    idempotentAudit: true,
    tenantSafeMute: true,
    logoutRevoked: true,
  };
}

// An active secondary membership grants entry, never the primary role.
// All password/OTP values are generated locally and mail is intercepted by the fixture.
async function verifyCompanyLogin(c, http, tokens, mailbox) {
  const password = randomBytes(22).toString('hex');
  const dto = { company: ' TEST-B ', email: 'secondary-login@example.invalid', password };
  const login = (status) => http(null, 'POST', '/auth/login-v2', status, dto);
  const check = async (session, expected) => {
    assert.ok(session.accessToken && session.refreshToken);
    tokens.member = session.accessToken;
    const me = await http('member', 'GET', '/auth/me', 200);
    assert.equal(me.activeTenantId, expected);
    assert.equal(me.primaryTenantId, 'A');
    return me;
  };
  const suspend = (status) =>
    c.query(`UPDATE tenant_memberships SET status=$1 WHERE id='away-member'`, [status]);
  await c.query(
    `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId","updatedAt")
     VALUES ('member',$1,$2,'Test','Member','HR Manager','agA',now())`,
    [dto.email, await bcrypt.hash(password, 10)],
  );
  await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES ('home-member','member','A')`);
  await login(401);
  await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES ('away-member','member','B')`);
  await check(await http(null, 'POST', '/auth/login', 200, { email: dto.email, password }), 'A');
  const away = await login(200);
  assert.equal((await check(away, 'B')).roleSource, 'none');
  await http('member', 'GET', '/employees', 403);
  await check(await http(null, 'POST', '/auth/refresh', 200, { refreshToken: away.refreshToken }), 'B');
  await http('member', 'POST', '/auth/logout', 200, {});
  await http('member', 'GET', '/auth/me', 401);
  await c.query(`UPDATE users SET "twoFactorEnabled"=true WHERE id='member'`);
  const first = await login(200);
  assert.equal(first.twoFactorRequired, true);
  assert.equal(first.accessToken, undefined);
  const resend = (status) => http(null, 'POST', '/auth/2fa/resend', status, { challengeId: first.challengeId });
  const verify = (challengeId, status) =>
    http(null, 'POST', '/auth/2fa/verify', status, { challengeId, code: mailbox.at(-1).code });
  await suspend('SUSPENDED');
  await login(401);
  await verify(first.challengeId, 401);
  await resend(401);
  await suspend('ACTIVE');
  const next = await resend(200);
  await verify(first.challengeId, 401);
  await c.query(`INSERT INTO membership_roles("membershipId","roleId") VALUES ('away-member','Read Only')`);
  const me = await check(await verify(next.challengeId, 200), 'B');
  assert.equal(me.roleSource, 'membership');
  assert.equal(me.role, 'Read Only');
  await http('member', 'GET', '/logs?tenantId=A', 403);
  await http('member', 'GET', '/logs?tenantId=B', 200);
  await verify(next.challengeId, 401);
  await http('member', 'POST', '/auth/logout', 200, {});
  await http('member', 'GET', '/auth/me', 401);
  assert.deepEqual(
    (await c.query(`SELECT "tenantId",count(*)::int n FROM audit_logs WHERE action='LOGIN'
       AND "userId"='member' GROUP BY "tenantId" ORDER BY "tenantId"`)).rows,
    [{ tenantId: 'A', n: 1 }, { tenantId: 'B', n: 2 }],
  );
  delete tokens.member;
}
