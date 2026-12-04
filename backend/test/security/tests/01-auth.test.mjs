// Authentication and session-tenant tests (SEC-01, SEC-12, SEC-23, SEC-27).
// All requests go through the real HTTP pipeline of the running server.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { api, ids, login, loginV2, refresh, switchTenant, jwtPayload, containsId } from '../lib/http.mjs';
import { labelOf } from '../lib/checks.mjs';
import { q, bcrypt, closeDb } from '../lib/db.mjs';

after(closeDb);

// The tenant the SERVER resolves for a token (JwtStrategy: payload.tenantId ?? home agency tenant).
async function serverTenant(token) {
  const r = await api('GET', '/auth/me', { token });
  need(r.status === 200, `/auth/me returned HTTP ${r.status}`);
  return r.body?.activeTenantId ?? null;
}
const ok = (s) => s === 200 || s === 201;

secTest('AUTH-LOGIN-DERIVE-01', { area: 'auth', sec: ['SEC-01'], title: 'legacy login without tenant fields resolves the home tenant server-side' }, async () => {
  const r = await login('U_A_HR');
  assertOk(r.response, 'login');
  assert.equal(await serverTenant(r.accessToken), ids.T_A, 'server-side tenant must be the home tenant A');
});

secTest('AUTH-LOGIN-TENANT-INJECT-01', { area: 'auth', sec: ['SEC-01'], title: 'client-supplied tenantId of a non-member tenant is not accepted into the session' }, async (ctx) => {
  const r = await login('U_A_HR', { tenantId: ids.T_B });
  if (!ok(r.status)) { ctx.note(`login refused with HTTP ${r.status}`); return; }
  ctx.note(`JWT tenantId claim = ${labelOf(jwtPayload(r.accessToken).tenantId)}`);
  const t = await serverTenant(r.accessToken);
  violation('SESSION_TENANT_NOT_INJECTABLE', t !== ids.T_B, 'session tenant is the injected non-member tenant B', { status: r.status, sessionTenant: labelOf(t) });
});

secTest('AUTH-LOGIN-TENANT-INJECT-02', { area: 'auth', sec: ['SEC-01'], title: 'an injected tenantId does not grant access to the foreign tenant\'s document' }, async () => {
  const r = await login('U_A_HR', { tenantId: ids.T_B });
  if (!ok(r.status)) return; // refused at login: secure
  const d = await api('GET', `/documents/${ids.D_B1}`, { token: r.accessToken });
  assertDenied(d, 'GET tenant-B document with injected tenant');
});

secTest('AUTH-LOGIN-MEMBERSHIP-INJECT-01', { area: 'auth', sec: ['SEC-01'], title: 'client-supplied membershipId of another user is not accepted into the session' }, async () => {
  const r = await login('U_A_HR', { membershipId: ids.TM_U_B_HR_B });
  if (!ok(r.status)) return;
  violation('CLAIM_NOT_INJECTABLE', jwtPayload(r.accessToken).membershipId !== ids.TM_U_B_HR_B,
    'JWT carries another user\'s membership id', { status: r.status, claim: 'membershipId' });
});

secTest('AUTH-LOGINV2-OWN-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 into the user\'s own tenant succeeds and binds that tenant' }, async () => {
  const r = await loginV2('U_A_HR', 'sec-tenant-a');
  assertOk(r.response, 'login-v2 own tenant');
  assert.equal(await serverTenant(r.accessToken), ids.T_A);
});

secTest('AUTH-LOGINV2-FOREIGN-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 into a tenant without membership is rejected' }, async () => {
  assertDenied((await loginV2('U_A_HR', 'sec-tenant-b')).response, 'login-v2 non-member tenant');
});

secTest('AUTH-LOGINV2-REMOVED-01', { area: 'auth', sec: ['SEC-01'], title: 'login-v2 with only a REMOVED membership is rejected' }, async () => {
  assertDenied((await loginV2('U_A_NOMEMBER', 'sec-tenant-b')).response, 'login-v2 removed membership');
});

secTest('AUTH-SWITCH-OWN-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant to an ACTIVE membership succeeds' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-a');
  setupOk(a.response, 'login-v2');
  const s = await switchTenant(a.accessToken, ids.T_B);
  assertOk(s.response, 'switch-tenant');
  assert.equal(await serverTenant(s.accessToken), ids.T_B);
});

secTest('AUTH-SWITCH-FOREIGN-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant to a tenant without membership is rejected' }, async () => {
  const a = await login('U_A_HR');
  setupOk(a.response, 'login');
  assertDenied((await switchTenant(a.accessToken, ids.T_B)).response, 'switch-tenant non-member');
});

// Session tenant after a refresh / 2FA step must be the tenant selected before it.
async function expectTenantKept(token, status, what) {
  const t = await serverTenant(token);
  violation('SESSION_TENANT_PRESERVED', t === ids.T_B, `${what}: session moved from tenant B to ${labelOf(t)}`, { status, sessionTenant: labelOf(t) });
}

secTest('AUTH-REFRESH-PRESERVE-01', { area: 'auth', sec: ['SEC-12'], title: 'refresh preserves the selected (non-home) tenant' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 tenant B');
  need(await serverTenant(a.accessToken) === ids.T_B, 'precondition: session bound to tenant B');
  const r = await refresh(a.refreshToken);
  assertOk(r.response, 'refresh');
  await expectTenantKept(r.accessToken, r.status, 'refresh');
});

secTest('AUTH-SWITCH-REFRESH-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant then refresh keeps the switched tenant' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-a');
  setupOk(a.response, 'login-v2');
  const s = await switchTenant(a.accessToken, ids.T_B);
  setupOk(s.response, 'switch-tenant');
  need(s.refreshToken, 'switch-tenant returned no refresh token');
  const r = await refresh(s.refreshToken);
  assertOk(r.response, 'refresh');
  await expectTenantKept(r.accessToken, r.status, 'switch then refresh');
});

secTest('AUTH-2FA-PRESERVE-01', { area: 'auth', sec: ['SEC-12'], title: '2FA completion keeps the tenant selected at login' }, async (ctx) => {
  const a = await loginV2('U_2FA', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 (2FA user)');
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
  await expectTenantKept(token, v.status, '2FA verify');
});

async function revokeScenario() {
  const a = await loginV2('U_REVOKE', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 tenant B');
  need(await serverTenant(a.accessToken) === ids.T_B, 'precondition: session bound to tenant B');
  // Fixture-level step (documented): an administrator removes the membership.
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  return a;
}

secTest('AUTH-REVOKE-ACCESS-01', { area: 'auth', sec: ['SEC-12'], title: 'after membership removal the existing access token no longer reaches tenant B data' }, async () => {
  const a = await revokeScenario();
  try {
    const d = await api('GET', `/documents/${ids.D_B1}`, { token: a.accessToken });
    assertDenied(d, 'GET tenant-B document after membership removal', 'MEMBERSHIP_REVALIDATED_PER_REQUEST');
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  }
});

secTest('AUTH-REVOKE-REFRESH-01', { area: 'auth', sec: ['SEC-12'], title: 'refresh is rejected after the session tenant membership is removed' }, async () => {
  const a = await revokeScenario();
  try {
    const r = await refresh(a.refreshToken);
    const t = ok(r.status) ? labelOf(await serverTenant(r.accessToken)) : null;
    violation('REFRESH_REJECTED_AFTER_REVOCATION', [401, 403].includes(r.status), `refresh must be rejected (401/403), got HTTP ${r.status}`, { status: r.status, sessionTenant: t });
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_REVOKE_B]);
  }
});

secTest('AUTH-REFRESH-FORGED-01', { area: 'auth', sec: ['SEC-12', 'SEC-27'], title: 'a refresh token that was never issued is rejected' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  // Same user, but a token the server never stored (its access token).
  const r = await refresh(a.accessToken);
  violation('REFRESH_TOKEN_VERIFIED', [400, 401, 403].includes(r.status), `never-issued refresh token accepted (HTTP ${r.status})`, { status: r.status, tokenKind: 'access-token' });
});

secTest('AUTH-REFRESH-PREFIX-01', { area: 'auth', sec: ['SEC-27'], title: 'refresh cannot be obtained with a token that carries no valid signature' }, async (ctx) => {
  const victim = await login('U_A_READONLY');
  setupOk(victim.response, 'victim login');
  // A JWT-shaped string without a valid signature, built only from data that
  // is not secret. Nothing from the victim's session is used. (Details are in
  // the restricted evidence, not in broadly visible documents.)
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ids.U_A_READONLY, forged: 'secfix-attacker-controlled-remainder' })}.not-a-signature`;
  const r = await refresh(unsigned);
  let issuedFor = null;
  if (ok(r.status)) {
    const who = await api('GET', '/auth/me', { token: r.accessToken });
    issuedFor = who.body?.email === ids.EMAIL.U_A_READONLY ? 'victim' : 'other';
    ctx.note(`unsigned refresh token accepted; session issued for: ${issuedFor}`);
  }
  violation('REFRESH_TOKEN_VERIFIED', [400, 401, 403].includes(r.status), `unsigned refresh token accepted (HTTP ${r.status})`, { status: r.status, tokenKind: 'unsigned', issuedFor });
});

secTest('AUTH-PLATFORM-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin keeps cross-tenant document read access' }, async () => {
  const a = await login('U_PLATFORM');
  setupOk(a.response, 'platform admin login');
  const d = await api('GET', `/documents/${ids.D_B1}`, { token: a.accessToken });
  assertOk(d, 'platform admin GET tenant-B document');
  assert.ok(containsId(d.body, ids.D_B1));
});

secTest('AUTH-UNAUTH-01', { area: 'auth', sec: [], title: 'protected endpoints reject requests without a token' }, async () => {
  for (const p of ['/documents', '/employees', '/workflows', '/notifications', '/logs']) {
    assertDenied(await api('GET', p), `GET ${p} without token`);
  }
});
