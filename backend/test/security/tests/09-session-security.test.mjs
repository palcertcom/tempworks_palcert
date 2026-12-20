// Phase 1.1-A acceptance tests: token verification, rotation, revocation and
// tenant scope (SEC-01, SEC-12, SEC-27, REV-017, REV-018, REV-019).
// All requests go through the real HTTP pipeline of the running server.
//
// Some tests sign tokens with the fixture's TEST-ONLY secrets
// (.work/secfix.env, generated per build) to prove that a correctly signed
// token is still rejected when its algorithm, issuer, audience, type or claims
// are wrong, or when it was never issued. No production secret exists here.
import { after, before } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { secTest, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { api, ids, login, loginV2, refresh, switchTenant, jwtPayload, containsId } from '../lib/http.mjs';
import { q, one, bcrypt, closeDb } from '../lib/db.mjs';
import { backendRequire, readEnvFile } from '../lib/paths.mjs';
import { labelOf } from '../lib/checks.mjs';

const jwt = backendRequire('jsonwebtoken');
const creds = readEnvFile();
const ISS = 'tempworks-api';
const AUD_ACCESS = 'tempworks-web';
const AUD_REFRESH = 'tempworks-refresh';
const ok = (s) => s === 200 || s === 201;

// ── Disposable users (copies of an existing fixture user, so no other test
//    is affected when their password, status or session changes) ──────────
const TMP = {};
async function cloneUser(label, from) {
  const id = randomUUID();
  const email = `${label.toLowerCase().replace(/_/g, '.')}@secfix.test`;
  await q(`INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(u) || jsonb_build_object(
             'id', $1::text, 'email', $2::text, 'userNumber', NULL, 'refreshToken', NULL, 'twoFactorEnabled', false))).*
           FROM users u WHERE u.id = $3`, [id, email, ids[from]]);
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt")
           SELECT gen_random_uuid()::text, $1, "tenantId", status, "joinedAt", now(), now()
           FROM tenant_memberships WHERE "userId" = $2`, [id, ids[from]]);
  TMP[label] = { id, email, password: creds.SECFIX_USER_PASSWORD };
}
before(async () => {
  for (const l of ['U_TMP_PW', 'U_TMP_STATUS', 'U_TMP_DELETED', 'U_TMP_LEGACY', 'U_TMP_LOGOUT']) await cloneUser(l, 'U_A_READONLY');
});
after(async () => {
  try { await q(`UPDATE users SET "deletedAt" = now(), "refreshToken" = NULL WHERE id = ANY($1)`, [Object.values(TMP).map((u) => u.id)]); } finally { await closeDb(); }
});

async function tmpLogin(label) {
  const u = TMP[label];
  const r = await api('POST', '/auth/login', { body: { email: u.email, password: u.password } });
  setupOk(r, `login ${label}`);
  return { accessToken: r.body.accessToken, refreshToken: r.body.refreshToken };
}
const me = (token) => api('GET', '/auth/me', { token });
async function serverTenant(token) {
  const r = await me(token);
  need(r.status === 200, `/auth/me returned HTTP ${r.status}`);
  return r.body?.activeTenantId ?? null;
}
function refreshRejected(r, what) {
  violation('REFRESH_REJECTED', r.status === 401, `${what}: refresh must be rejected with 401, got HTTP ${r.status}`, { status: r.status });
}
function signRefresh(claims, opts = {}) {
  const { secret = creds.SECFIX_JWT_REFRESH_SECRET, ...o } = opts;
  return jwt.sign(claims, secret, { algorithm: 'HS256', expiresIn: '5m', ...o });
}

// ── Token verification ───────────────────────────────────────────────────
secTest('AUTH-TOKEN-VALID-01', { area: 'auth', sec: ['SEC-27'], title: 'login and refresh issue correctly typed tokens; the refreshed access token works' }, async () => {
  const a = await login('U_A_READONLY');
  assertOk(a.response, 'login');
  const at = jwtPayload(a.accessToken); const rt = jwtPayload(a.refreshToken);
  assert.equal(at.typ, 'access'); assert.equal(at.aud, AUD_ACCESS); assert.equal(at.iss, ISS);
  assert.equal(rt.typ, 'refresh'); assert.equal(rt.aud, AUD_REFRESH); assert.equal(rt.iss, ISS);
  assert.ok(at.jti && rt.jti && at.jti !== rt.jti, 'distinct jti on access and refresh token');
  assert.equal(at.sid, rt.sid, 'both tokens belong to the same login session');
  const r = await refresh(a.refreshToken);
  assertOk(r.response, 'refresh');
  assert.notEqual(jwtPayload(r.refreshToken).jti, rt.jti, 'rotation issues a new jti');
  assertOk(await me(r.accessToken), '/auth/me with the refreshed access token');
});

secTest('AUTH-TOKEN-BADSIG-01', { area: 'auth', sec: ['SEC-27'], title: 'a refresh token with an altered signature is rejected' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  const [h, p, s] = a.refreshToken.split('.');
  const flipped = `${h}.${p}.${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`;
  refreshRejected(await refresh(flipped), 'altered signature');
  const otherSecret = signRefresh({ typ: 'refresh', sid: randomUUID() }, { secret: randomBytes(32).toString('hex'), issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  refreshRejected(await refresh(otherSecret), 'signed with an unknown secret');
});

secTest('AUTH-TOKEN-EXPIRED-01', { area: 'auth', sec: ['SEC-27'], title: 'an expired refresh token is rejected even with a valid signature' }, async () => {
  const t = jwt.sign({ typ: 'refresh', sid: randomUUID(), iat: Math.floor(Date.now() / 1000) - 3600, exp: Math.floor(Date.now() / 1000) - 60 },
    creds.SECFIX_JWT_REFRESH_SECRET, { algorithm: 'HS256', issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  refreshRejected(await refresh(t), 'expired');
});

secTest('AUTH-TOKEN-ISS-AUD-01', { area: 'auth', sec: ['SEC-27'], title: 'wrong issuer or audience is rejected even with a valid signature' }, async () => {
  const base = { subject: ids.U_A_READONLY, jwtid: randomUUID() };
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { ...base, issuer: 'someone-else', audience: AUD_REFRESH })), 'wrong issuer');
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { ...base, issuer: ISS, audience: AUD_ACCESS })), 'access audience at refresh');
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { ...base, issuer: ISS })), 'no audience');
});

secTest('AUTH-TOKEN-PURPOSE-01', { area: 'auth', sec: ['SEC-27'], title: 'a token of the wrong purpose (typ) is rejected at refresh' }, async () => {
  const t = signRefresh({ typ: 'access', sid: randomUUID() }, { issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  refreshRejected(await refresh(t), 'typ=access');
  const none = signRefresh({ sid: randomUUID() }, { issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  refreshRejected(await refresh(none), 'no typ');
});

secTest('AUTH-TOKEN-ALG-01', { area: 'auth', sec: ['SEC-27'], title: 'unsupported algorithms (none, HS512) are rejected' }, async () => {
  const opts = { issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() };
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { ...opts, algorithm: 'HS512' })), 'HS512');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const algNone = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ typ: 'refresh', sid: randomUUID(), sub: ids.U_A_READONLY, iss: ISS, aud: AUD_REFRESH, jti: randomUUID(), iat: now, exp: now + 300 })}.`;
  refreshRejected(await refresh(algNone), 'alg none');
});

secTest('AUTH-TOKEN-MISSING-CLAIMS-01', { area: 'auth', sec: ['SEC-27'], title: 'validly signed tokens with missing required claims are rejected' }, async () => {
  const sub = ids.U_A_READONLY;
  refreshRejected(await refresh(signRefresh({ typ: 'refresh' }, { issuer: ISS, audience: AUD_REFRESH, subject: sub, jwtid: randomUUID() })), 'no sid');
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { issuer: ISS, audience: AUD_REFRESH, subject: sub })), 'no jti');
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID() }, { issuer: ISS, audience: AUD_REFRESH, jwtid: randomUUID() })), 'no sub');
  refreshRejected(await refresh(signRefresh({ typ: 'refresh', sid: randomUUID(), membershipId: ids.TM_U_A_READONLY_A }, { issuer: ISS, audience: AUD_REFRESH, subject: sub, jwtid: randomUUID() })), 'membership without tenant');
  refreshRejected(await refresh('not-a-jwt'), 'malformed');
});

secTest('AUTH-TOKEN-NEVER-ISSUED-01', { area: 'auth', sec: ['SEC-27'], title: 'a correctly signed refresh token that was never issued is rejected (stored digest check)' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  const sid = jwtPayload(a.refreshToken).sid;   // even the CURRENT session id does not help
  const t = signRefresh({ typ: 'refresh', sid, tenantId: ids.T_A, membershipId: jwtPayload(a.refreshToken).membershipId },
    { issuer: ISS, audience: AUD_REFRESH, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  refreshRejected(await refresh(t), 'never issued');
  assertOk(await refresh(a.refreshToken), 'the genuine session is unaffected');
});

secTest('AUTH-TOKEN-REFRESH-AS-ACCESS-01', { area: 'auth', sec: ['SEC-27'], title: 'a refresh token cannot be used as an access token' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  assertDenied(await me(a.refreshToken), 'refresh token as bearer', 'TOKEN_PURPOSE_ENFORCED');
  // An access-shaped token signed with the REFRESH secret is not accepted either.
  const t = jwt.sign({ typ: 'access', sid: jwtPayload(a.accessToken).sid, email: 'x', role: 'x' }, creds.SECFIX_JWT_REFRESH_SECRET,
    { algorithm: 'HS256', expiresIn: '5m', issuer: ISS, audience: AUD_ACCESS, subject: ids.U_A_READONLY, jwtid: randomUUID() });
  assertDenied(await me(t), 'access claims signed with the refresh secret', 'TOKEN_PURPOSE_ENFORCED');
});

// ── Rotation, replay, concurrency ─────────────────────────────────────────
secTest('AUTH-ROTATE-REPLAY-01', { area: 'auth', sec: ['SEC-27'], title: 'after rotation the old refresh token is rejected and the new one works' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  const r1 = await refresh(a.refreshToken);
  assertOk(r1.response, 'first refresh');
  refreshRejected(await refresh(a.refreshToken), 'replay of the consumed token');
  const r2 = await refresh(r1.refreshToken);
  assertOk(r2.response, 'the current token still works after a replay attempt (no account-wide revocation)');
});

secTest('AUTH-ROTATE-CONCURRENT-01', { area: 'auth', sec: ['SEC-27'], title: 'concurrent refreshes with one token: exactly one succeeds and the loser does not end the session' }, async (ctx) => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  const N = 8;
  const results = await Promise.all(Array.from({ length: N }, () => refresh(a.refreshToken)));
  const winners = results.filter((r) => ok(r.status));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  violation('SINGLE_USE_REFRESH', winners.length === 1, `${winners.length} of ${N} concurrent refreshes succeeded`, { winners: winners.length });
  assert.ok(results.every((r) => ok(r.status) || r.status === 401), 'losers are rejected with 401');
  const w = winners[0];
  assertOk(await me(w.accessToken), 'winner access token still valid after the losers were rejected');
  assertOk((await refresh(w.refreshToken)).response, 'winner refresh token still valid after the losers were rejected');
});

secTest('AUTH-STORED-CREDENTIAL-01', { area: 'auth', sec: ['SEC-27'], title: 'the stored credential is a full-token HMAC digest, not the token or a bcrypt hash' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  const row = await one(`SELECT "refreshToken" AS v FROM users WHERE id = $1`, [ids.U_A_READONLY]);
  need(row?.v, 'stored credential missing');
  assert.match(row.v, /^rt1\$[0-9a-f-]{36}\$[0-9a-f]{64}$/, 'format rt1$<sid>$<hex sha-256>');
  assert.ok(!row.v.includes(a.refreshToken) && !row.v.startsWith('$2'), 'neither the token nor a bcrypt hash is stored');
});

secTest('AUTH-REUSE-AUDIT-01', { area: 'auth', sec: ['SEC-27'], title: 'reuse of a consumed token is audited without token material' }, async () => {
  const a = await login('U_A_READONLY');
  setupOk(a.response, 'login');
  setupOk((await refresh(a.refreshToken)).response, 'rotation');
  const since = new Date(Date.now() - 1000);
  refreshRejected(await refresh(a.refreshToken), 'replay');
  const rows = await q(`SELECT changes::text AS c FROM audit_logs WHERE action = 'REFRESH_REJECTED' AND "userId" = $1 AND "createdAt" >= $2`, [ids.U_A_READONLY, since]);
  assert.ok(rows.some((r) => /suspectedReuse/.test(r.c)), 'reuse audited with suspectedReuse');
  assert.ok(rows.every((r) => !r.c.includes(a.refreshToken.split('.')[2]) && !/eyJ/.test(r.c)), 'no token material in the audit row');
});

// ── Revocation ────────────────────────────────────────────────────────────
secTest('AUTH-LOGOUT-01', { area: 'auth', sec: ['SEC-27'], title: 'logout ends both the refresh token and the access token' }, async () => {
  const a = await tmpLogin('U_TMP_LOGOUT');
  setupOk(await api('POST', '/auth/logout', { token: a.accessToken }), 'logout');
  refreshRejected(await refresh(a.refreshToken), 'after logout');
  assertDenied(await me(a.accessToken), 'access token after logout', 'SESSION_ENDED');
});

secTest('AUTH-PASSWORD-CHANGE-01', { area: 'auth', sec: ['SEC-27'], title: 'password change ends the old session and issues a fresh one to the caller' }, async () => {
  const a = await tmpLogin('U_TMP_PW');
  const newPassword = `Nw1!${randomBytes(9).toString('base64url')}`;
  const c = await api('POST', '/auth/change-password', { token: a.accessToken, body: { currentPassword: TMP.U_TMP_PW.password, newPassword } });
  assertOk(c, 'change-password');
  TMP.U_TMP_PW.password = newPassword;
  refreshRejected(await refresh(a.refreshToken), 'old refresh token after password change');
  assertDenied(await me(a.accessToken), 'old access token after password change', 'SESSION_ENDED');
  need(c.body?.accessToken && c.body?.refreshToken, 'change-password returned no fresh session');
  assertOk(await me(c.body.accessToken), 'fresh access token');
  assertOk((await refresh(c.body.refreshToken)).response, 'fresh refresh token');
});

secTest('AUTH-PASSWORD-RESET-01', { area: 'auth', sec: ['SEC-27'], title: 'password reset ends the session' }, async () => {
  const a = await tmpLogin('U_TMP_PW');
  const token = randomBytes(32).toString('hex');
  // Fixture step: the reset e-mail cannot be read (egress blocked); a reset token row is inserted directly.
  await q(`INSERT INTO password_reset_tokens (id, "userId", token, type, "expiresAt", "createdAt") VALUES (gen_random_uuid()::text, $1, $2, 'USER_INITIATED', now() + interval '30 minutes', now())`, [TMP.U_TMP_PW.id, token]);
  const newPassword = `Rs1!${randomBytes(9).toString('base64url')}`;
  assertOk(await api('POST', '/auth/reset-password', { body: { token, newPassword } }), 'reset-password');
  TMP.U_TMP_PW.password = newPassword;
  refreshRejected(await refresh(a.refreshToken), 'refresh after reset');
  assertDenied(await me(a.accessToken), 'access after reset', 'SESSION_ENDED');
});

secTest('AUTH-USER-DISABLED-01', { area: 'auth', sec: ['SEC-27'], title: 'a suspended user can neither refresh nor use an access token' }, async () => {
  const a = await tmpLogin('U_TMP_STATUS');
  // Fixture step (admin action): status only — the stored credential is deliberately NOT cleared,
  // so the refresh rejection proves the status check itself.
  await q(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [TMP.U_TMP_STATUS.id]);
  try {
    refreshRejected(await refresh(a.refreshToken), 'suspended user');
    assertDenied(await me(a.accessToken), 'suspended user access token');
  } finally {
    await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [TMP.U_TMP_STATUS.id]);
  }
});

secTest('AUTH-USER-DELETED-01', { area: 'auth', sec: ['SEC-27'], title: 'a deleted user can neither refresh nor use an access token' }, async () => {
  const a = await tmpLogin('U_TMP_DELETED');
  await q(`UPDATE users SET "deletedAt" = now() WHERE id = $1`, [TMP.U_TMP_DELETED.id]);
  refreshRejected(await refresh(a.refreshToken), 'deleted user');
  assertDenied(await me(a.accessToken), 'deleted user access token');
});

secTest('AUTH-LEGACY-SESSION-01', { area: 'auth', sec: ['SEC-27'], title: 'pre-upgrade sessions (bcrypt-stored, old token format) are rejected: one-time reauthentication (BD-11)' }, async () => {
  // Synthetic transition test: recreate the PRE-upgrade state for a disposable user.
  const u = TMP.U_TMP_LEGACY;
  const legacyRefresh = jwt.sign({ sub: u.id, email: u.email, role: 'Read Only' }, creds.SECFIX_JWT_REFRESH_SECRET, { expiresIn: '7d' });
  const legacyAccess = jwt.sign({ sub: u.id, email: u.email, role: 'Read Only' }, creds.SECFIX_JWT_SECRET, { expiresIn: '15m' });
  await q(`UPDATE users SET "refreshToken" = $1 WHERE id = $2`, [await bcrypt.hash(legacyRefresh, 10), u.id]);
  refreshRejected(await refresh(legacyRefresh), 'old-format refresh token with a bcrypt-stored credential');
  assertDenied(await me(legacyAccess), 'old-format access token', 'TOKEN_FORMAT_ENFORCED');
  const row = await one(`SELECT "refreshToken" AS v FROM users WHERE id = $1`, [u.id]);
  assert.ok(row.v?.startsWith('$2'), 'a rejected refresh does not modify the stored credential');
  const fresh = await tmpLogin('U_TMP_LEGACY');
  assertOk(await me(fresh.accessToken), 'reauthentication works');
});

// ── Tenant scope ──────────────────────────────────────────────────────────
secTest('AUTH-TENANT-REMOVED-SWITCH-01', { area: 'auth', sec: ['SEC-12'], title: 'switch-tenant into a tenant with only a REMOVED membership is rejected' }, async () => {
  const a = await login('U_A_NOMEMBER');
  setupOk(a.response, 'login');
  assertDenied((await switchTenant(a.accessToken, ids.T_B)).response, 'switch into REMOVED membership');
  assert.equal(await serverTenant(a.accessToken), ids.T_A, 'the session stays in the home tenant');
});

secTest('AUTH-TENANT-SUSPENDED-01', { area: 'auth', sec: ['SEC-12'], title: 'a suspended tenant ends existing sessions bound to it (access and refresh)' }, async () => {
  const a = await loginV2('U_MULTI', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 tenant B');
  await q(`UPDATE tenants SET status = 'SUSPENDED' WHERE id = $1`, [ids.T_B]);
  try {
    assertDenied(await me(a.accessToken), 'access token bound to a suspended tenant', 'TENANT_REVALIDATED_PER_REQUEST');
    refreshRejected(await refresh(a.refreshToken), 'refresh bound to a suspended tenant');
  } finally {
    await q(`UPDATE tenants SET status = 'ACTIVE' WHERE id = $1`, [ids.T_B]);
  }
});

secTest('AUTH-2FA-NO-FALLBACK-01', { area: 'auth', sec: ['SEC-12'], title: '2FA does not fall back to another tenant when the selected membership was removed meanwhile' }, async (ctx) => {
  const a = await loginV2('U_2FA', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 (2FA user)');
  const challengeId = a.raw?.challengeId; need(challengeId, '2FA challenge not issued');
  const code = '135792';
  need((await q(`UPDATE two_factor_challenges SET "codeHash" = $1 WHERE challenge = $2 RETURNING id`, [await bcrypt.hash(code, 10), challengeId])).length === 1, 'challenge row');
  ctx.note('fixture step: two_factor_challenges.codeHash set to a known code; membership B removed before verification');
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [ids.TM_U_2FA_B]);
  try {
    const v = await api('POST', '/auth/2fa/verify', { body: { challengeId, code } });
    const t = ok(v.status) ? labelOf(await serverTenant(v.body?.accessToken)) : null;
    violation('NO_TENANT_FALLBACK', v.status === 401, `2FA verification with a removed membership must be rejected, got HTTP ${v.status}`, { status: v.status, sessionTenant: t });
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_2FA_B]);
  }
});

secTest('AUTH-2FA-RESEND-PRESERVE-01', { area: 'auth', sec: ['SEC-12'], title: '2FA resend keeps the tenant selected at login' }, async () => {
  const a = await loginV2('U_2FA', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 (2FA user)');
  const first = a.raw?.challengeId; need(first, '2FA challenge not issued');
  const rs = await api('POST', '/auth/2fa/resend', { body: { challengeId: first } });
  setupOk(rs, '2fa resend');
  const challengeId = rs.body?.challengeId; need(challengeId && challengeId !== first, 'resend returned no new challenge');
  const code = '864213';
  need((await q(`UPDATE two_factor_challenges SET "codeHash" = $1 WHERE challenge = $2 RETURNING id`, [await bcrypt.hash(code, 10), challengeId])).length === 1, 'challenge row');
  const v = await api('POST', '/auth/2fa/verify', { body: { challengeId, code } });
  assertOk(v, '2fa verify after resend');
  const t = await serverTenant(v.body.accessToken);
  violation('SESSION_TENANT_PRESERVED', t === ids.T_B, `after resend the session moved to ${labelOf(t)}`, { sessionTenant: labelOf(t) });
});

secTest('AUTH-2FA-CHALLENGE-TAMPER-01', { area: 'auth', sec: ['SEC-12'], title: 'altering the tenant binding of a 2FA challenge id does not match any challenge' }, async () => {
  const a = await loginV2('U_2FA', 'sec-tenant-b');
  setupOk(a.response, 'login-v2 (2FA user)');
  const challengeId = a.raw?.challengeId; need(challengeId?.includes('.m.'), 'challenge id carries no tenant binding');
  const code = '975310';
  await q(`UPDATE two_factor_challenges SET "codeHash" = $1 WHERE challenge = $2`, [await bcrypt.hash(code, 10), challengeId]);
  const tampered = `${challengeId.split('.m.')[0]}.m.${ids.TM_U_2FA_A}`;
  const v = await api('POST', '/auth/2fa/verify', { body: { challengeId: tampered, code } });
  violation('CHALLENGE_BINDING_INTEGRITY', v.status === 401, `tampered challenge id accepted (HTTP ${v.status})`, { status: v.status });
});

secTest('AUTH-PLATFORM-REFRESH-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin keeps cross-tenant read access after refresh' }, async () => {
  const a = await login('U_PLATFORM');
  setupOk(a.response, 'platform admin login');
  const r = await refresh(a.refreshToken);
  assertOk(r.response, 'platform admin refresh');
  const d = await api('GET', `/documents/${ids.D_B1}`, { token: r.accessToken });
  assertOk(d, 'platform admin GET tenant-B document after refresh');
  assert.ok(containsId(d.body, ids.D_B1));
});

