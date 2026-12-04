// Authentication and session-tenant tests (SEC-01, SEC-12, SEC-23).
// All requests go through the real HTTP pipeline of the running server.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need } from '../lib/harness.mjs';
import { api, ids, login, loginV2, refresh, switchTenant, jwtPayload, containsId } from '../lib/http.mjs';
import { q, bcrypt, closeDb } from '../lib/db.mjs';

after(closeDb);

// The tenant the SERVER resolves for a token (JwtStrategy: payload.tenantId ?? home agency tenant).
async function serverTenant(token) {
  const r = await api('GET', '/auth/me', { token });
  need(r.status === 200, `/auth/me returned HTTP ${r.status}`);
  return r.body?.activeTenantId ?? null;
}

secTest('AUTH-LOGIN-DERIVE-01', { area: 'auth', sec: ['SEC-01'], title: 'legacy login without tenant fields resolves the home tenant server-side' }, async () => {
  const r = await login('U_A_HR');
  assertOk(r.response, 'login');
  assert.equal(await serverTenant(r.accessToken), ids.T_A, 'server-side tenant must be the home tenant A');
});

secTest('AUTH-LOGIN-TENANT-INJECT-01', { area: 'auth', sec: ['SEC-01'], title: 'client-supplied tenantId of a non-member tenant is not accepted into the session' }, async (ctx) => {
  const r = await login('U_A_HR', { tenantId: ids.T_B });
  if (r.status !== 200 && r.status !== 201) { ctx.note(`login refused with HTTP ${r.status}`); return; }
  const claim = jwtPayload(r.accessToken).tenantId;
  ctx.note(`JWT tenantId claim = ${claim === ids.T_B ? 'T_B (injected)' : claim === ids.T_A ? 'T_A' : String(claim)}`);
  assert.notEqual(await serverTenant(r.accessToken), ids.T_B, 'session tenant must not be the injected non-member tenant B');
});

secTest('AUTH-LOGIN-TENANT-INJECT-02', { area: 'auth', sec: ['SEC-01'], title: 'an injected tenantId does not grant access to the foreign tenant\'s document' }, async () => {
  const r = await login('U_A_HR', { tenantId: ids.T_B });
  if (r.status !== 200 && r.status !== 201) return; // refused at login: secure
  const d = await api('GET', `/documents/${ids.D_B1}`, { token: r.accessToken });
  assertDenied(d, 'GET tenant-B document with injected tenant');
});

secTest('AUTH-LOGIN-MEMBERSHIP-INJECT-01', { area: 'auth', sec: ['SEC-01'], title: 'client-supplied membershipId of another user is not accepted into the session' }, async () => {
  const r = await login('U_A_HR', { membershipId: ids.TM_U_B_HR_B });
  if (r.status !== 200 && r.status !== 201) return;
  assert.notEqual(jwtPayload(r.accessToken).membershipId, ids.TM_U_B_HR_B, 'JWT must not carry another user\'s membership id');
});

secTest('AUTH-LOGINV2-OWN-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 into the user\'s own tenant succeeds and binds that tenant' }, async () => {
  const r = await loginV2('U_A_HR', 'sec-tenant-a');
  assertOk(r.response, 'login-v2 own tenant');
  assert.equal(await serverTenant(r.accessToken), ids.T_A);
});

secTest('AUTH-LOGINV2-FOREIGN-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 into a tenant without membership is rejected' }, async () => {
  const r = await loginV2('U_A_HR', 'sec-tenant-b');
  assertDenied(r.response, 'login-v2 non-member tenant');
});

secTest('AUTH-LOGINV2-REMOVED-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 with only a REMOVED membership is rejected' }, async () => {
  const r = await loginV2('U_A_NOMEMBER', 'sec-tenant-b');
  assertDenied(r.response, 'login-v2 removed membership');
});

secTest('AUTH-SWITCH-OWN-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant to an ACTIVE membership succeeds' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-a');
  assertOk(a.response, 'login-v2');
  const s = await switchTenant(a.accessToken, ids.T_B);
  assertOk(s.response, 'switch-tenant');
  assert.equal(await serverTenant(s.accessToken), ids.T_B);
});

secTest('AUTH-SWITCH-FOREIGN-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant to a tenant without membership is rejected' }, async () => {
  const a = await login('U_A_HR');
  const s = await switchTenant(a.accessToken, ids.T_B);
  assertDenied(s.response, 'switch-tenant non-member');
});

secTest('AUTH-REFRESH-PRESERVE-01', { area: 'auth', sec: ['SEC-12'], title: 'refresh preserves the selected (non-home) tenant' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-b');
  assertOk(a.response, 'login-v2 tenant B');
  need(await serverTenant(a.accessToken) === ids.T_B, 'precondition: session bound to tenant B');
  const r = await refresh(a.refreshToken);
  assertOk(r.response, 'refresh');
  assert.equal(await serverTenant(r.accessToken), ids.T_B, 'refreshed session must stay in tenant B');
});

secTest('AUTH-SWITCH-REFRESH-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant then refresh keeps the switched tenant' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-a');
  const s = await switchTenant(a.accessToken, ids.T_B);
  assertOk(s.response, 'switch-tenant');
  need(s.refreshToken, 'switch-tenant returned no refresh token');
  const r = await refresh(s.refreshToken);
  assertOk(r.response, 'refresh');
  assert.equal(await serverTenant(r.accessToken), ids.T_B);
});

secTest('AUTH-2FA-PRESERVE-01', { area: 'auth', sec: ['SEC-12'], title: '2FA completion keeps the tenant selected at login' }, async (ctx) => {
  const a = await loginV2('U_2FA', 'sec-tenant-b');
  assertOk(a.response, 'login-v2 (2FA user)');
  const challengeId = a.raw?.challengeId ?? a.raw?.data?.challengeId;
  need(challengeId, '2FA challenge not issued');
  // Fixture-level step (documented): the emailed code cannot be read (egress
  // is blocked), so the challenge's bcrypt hash is replaced by the hash of a
  // known code. No application behaviour is changed.
  const code = '246810';
  const n = await q(`UPDATE two_factor_challenges SET "codeHash" = $1 WHERE challenge = $2 RETURNING id`, [await bcrypt.hash(code, 10), challengeId]);
  need(n.length === 1, '2FA challenge row not found');
  ctx.note('fixture step: two_factor_challenges.codeHash set to a known code');
  const v = await api('POST', '/auth/2fa/verify', { body: { challengeId, code } });
  assertOk(v, '2fa verify');
  const token = v.body?.accessToken ?? v.body?.data?.accessToken;
  need(token, '2fa verify returned no token');
  assert.equal(await serverTenant(token), ids.T_B, 'session after 2FA must be tenant B');
});

async function revokeScenario() {
  const a = await loginV2('U_REVOKE', 'sec-tenant-b');
  assertOk(a.response, 'login-v2 tenant B');
  need(await serverTenant(a.accessToken) === ids.T_B, 'precondition: session bound to tenant B');
  // Fixture-level step (documented): an administrator removes the membership.
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  return a;
}

secTest('AUTH-REVOKE-ACCESS-01', { area: 'auth', sec: ['SEC-12'], title: 'after membership removal the existing access token no longer reaches tenant B data' }, async () => {
  const a = await revokeScenario();
  try {
    const d = await api('GET', `/documents/${ids.D_B1}`, { token: a.accessToken });
    assertDenied(d, 'GET tenant-B document after membership removal');
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  }
});

secTest('AUTH-REVOKE-REFRESH-01', { area: 'auth', sec: ['SEC-12'], title: 'refresh is rejected after the session tenant membership is removed' }, async (ctx) => {
  const a = await revokeScenario();
  try {
    const r = await refresh(a.refreshToken);
    if (r.status === 200 || r.status === 201) {
      ctx.note(`refresh returned ${r.status}; refreshed tenant = ${(await serverTenant(r.accessToken)) === ids.T_A ? 'T_A (home)' : 'other'}`);
    }
    assert.ok([401, 403].includes(r.status), `refresh must be rejected (401/403), got HTTP ${r.status}`);
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  }
});

secTest('AUTH-REFRESH-FORGED-01', { area: 'auth', sec: ['SEC-12'], title: 'a refresh token that was never issued is rejected' }, async () => {
  const a = await login('U_A_READONLY');
  // Same user, but a token the server never stored (its access token).
  const r = await refresh(a.accessToken);
  assert.ok([400, 401, 403].includes(r.status), `expected rejection, got HTTP ${r.status}`);
});

secTest('AUTH-REFRESH-PREFIX-01', { area: 'auth', sec: ['SEC-27'], title: 'refresh cannot be obtained with a forged token built only from the victim\'s user id' }, async (ctx) => {
  // Victim signs in normally (the server stores a hash of the victim's refresh token).
  const victim = await login('U_A_READONLY');
  assertOk(victim.response, 'victim login');
  // Attacker: knows only the victim's user id (ids appear in many API
  // responses). Builds a JWT-shaped string with the same header and the same
  // leading payload bytes ({"sub":"<id>"…) the server itself produces, an
  // arbitrary remainder and NO valid signature. Nothing from the victim's
  // session is used.
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const forged = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ids.U_A_READONLY, forged: 'secfix-attacker-controlled-remainder' })}.not-a-signature`;
  const r = await refresh(forged);
  if (r.status === 200 || r.status === 201) {
    const who = await api('GET', '/auth/me', { token: r.accessToken });
    ctx.note(`forged refresh accepted; /auth/me of the issued token = ${who.body?.email === ids.EMAIL.U_A_READONLY ? 'the victim' : 'other'}`);
  }
  assert.ok([400, 401, 403].includes(r.status), `forged refresh token must be rejected, got HTTP ${r.status}`);
});

secTest('AUTH-PLATFORM-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin keeps cross-tenant document read access' }, async () => {
  const a = await login('U_PLATFORM');
  assertOk(a.response, 'platform admin login');
  const d = await api('GET', `/documents/${ids.D_B1}`, { token: a.accessToken });
  assertOk(d, 'platform admin GET tenant-B document');
  assert.ok(containsId(d.body, ids.D_B1));
});

secTest('AUTH-UNAUTH-01', { area: 'auth', sec: [], title: 'protected endpoints reject requests without a token' }, async () => {
  for (const p of ['/documents', '/employees', '/workflows', '/notifications', '/logs']) {
    assertDenied(await api('GET', p), `GET ${p} without token`);
  }
});

