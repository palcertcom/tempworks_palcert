// Phase 1.1-B Package A acceptance tests (independent review corrections):
//   REV-022 tenant switch starts a new session; concurrent switches
//   REV-023 atomic 2FA challenge consumption, attempt budget, resend
//   REV-024 session-scoped logout; races in login, password change/reset,
//           activation
//   membership-revocation race; unscoped sessions (no silent tenant widening)
// All requests go through the real HTTP pipeline of the running server.
// Every test uses disposable copies of fixture users, so no other test is
// affected by the sessions, passwords or statuses changed here.
import { after, before } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { secTest, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { api, ids, refresh, switchTenant, jwtPayload } from '../lib/http.mjs';
import { q, one, bcrypt, closeDb } from '../lib/db.mjs';
import { backendRequire, readEnvFile } from '../lib/paths.mjs';

const jwt = backendRequire('jsonwebtoken');
const creds = readEnvFile();
const ok = (s) => s === 200 || s === 201;
const TMP = {};
const TMP_AGENCIES = [];

async function cloneUser(label, from, { twoFactor = false, status = 'ACTIVE', agencyId, memberships = true } = {}) {
  const id = randomUUID();
  const email = `${label.toLowerCase().replace(/_/g, '.')}.${id.slice(0, 8)}@secfix.test`;
  const extra = { id, email, userNumber: null, refreshToken: null, twoFactorEnabled: twoFactor, status, failedLoginAttempts: 0, lockedAt: null };
  if (agencyId) extra.agencyId = agencyId;
  await q(`INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(u) || $1::jsonb)).* FROM users u WHERE u.id = $2`,
    [JSON.stringify(extra), ids[from]]);
  if (memberships) {
    await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt")
             SELECT gen_random_uuid()::text, $1, "tenantId", status, "joinedAt", now(), now()
             FROM tenant_memberships WHERE "userId" = $2`, [id, ids[from]]);
  }
  TMP[label] = { id, email, password: creds.SECFIX_USER_PASSWORD };
  return TMP[label];
}
before(async () => {
  for (const l of ['U_TMP_SW1', 'U_TMP_SW2']) await cloneUser(l, 'U_MULTI');
  for (const l of ['U_TMP_LO1', 'U_TMP_LO2', 'U_TMP_PWC', 'U_TMP_RST', 'U_TMP_SCOPE', 'U_TMP_RACE']) await cloneUser(l, l === 'U_TMP_RACE' ? 'U_MULTI' : 'U_A_READONLY');
  for (const l of ['U_TMP_2FA1', 'U_TMP_2FA2', 'U_TMP_2FA3', 'U_TMP_2FA4', 'U_TMP_2FA5', 'U_TMP_2FA6']) await cloneUser(l, 'U_2FA', { twoFactor: true });
  for (const l of ['U_TMP_ACT1']) await cloneUser(l, 'U_A_READONLY', { status: 'PENDING' });
  for (const l of ['U_TMP_ACT2']) await cloneUser(l, 'U_A_READONLY', { status: 'SUSPENDED' });
});
after(async () => {
  try {
    await q(`UPDATE users SET "deletedAt" = now(), "refreshToken" = NULL WHERE id = ANY($1)`, [Object.values(TMP).map((u) => u.id)]);
    if (TMP_AGENCIES.length) await q(`UPDATE agencies SET "deletedAt" = now() WHERE id = ANY($1)`, [TMP_AGENCIES]);
  } finally { await closeDb(); }
});

// ── helpers ───────────────────────────────────────────────────────────────
const me = (token) => api('GET', '/auth/me', { token });
const tokens = (r) => ({ accessToken: r.body?.accessToken, refreshToken: r.body?.refreshToken, challengeId: r.body?.challengeId, status: r.status, response: r });
async function loginAs(label, company) {
  const u = TMP[label];
  const r = company
    ? await api('POST', '/auth/login-v2', { body: { company, email: u.email, password: u.password } })
    : await api('POST', '/auth/login', { body: { email: u.email, password: u.password } });
  return tokens(r);
}
async function mustLogin(label, company) {
  const s = await loginAs(label, company);
  setupOk(s.response, `login ${label}`);
  need(s.accessToken && s.refreshToken, `login ${label} returned no session`);
  return s;
}
async function challengeFor(label, company) {
  const s = await loginAs(label, company);
  setupOk(s.response, `login ${label} (2FA)`);
  need(s.challengeId, `${label}: no 2FA challenge issued`);
  return s.challengeId;
}
// Fixture step: the e-mailed code cannot be read (egress is blocked), so the
// challenge's bcrypt hash is replaced by the hash of a known code.
async function setCode(challengeId, code) {
  const n = await q(`UPDATE two_factor_challenges SET "codeHash" = $1 WHERE challenge = $2 RETURNING id`, [await bcrypt.hash(code, 4), challengeId]);
  need(n.length === 1, 'challenge row not found');
}
const verify = (challengeId, code) => api('POST', '/auth/2fa/verify', { body: { challengeId, code } });
const resend = (challengeId) => api('POST', '/auth/2fa/resend', { body: { challengeId }, app429Code: 'AUTH.TWO_FACTOR_RESEND_LIMIT' });
function refreshRejected(r, what) {
  violation('REFRESH_REJECTED', r.status === 401, `${what}: refresh must be rejected with 401, got HTTP ${r.status}`, { status: r.status });
}
const exactlyOne = (invariant, results, what) => {
  const winners = results.filter((r) => ok(r.status));
  violation(invariant, winners.length === 1, `${what}: ${winners.length} of ${results.length} concurrent requests succeeded (statuses ${results.map((r) => r.status).join(',')})`, { winners: winners.length });
  return winners[0];
};
const newPassword = (p) => `${p}1!${randomBytes(9).toString('base64url')}`;

// ── REV-022: tenant switch ────────────────────────────────────────────────
secTest('AUTH-SWITCH-NEWSID-01', { area: 'auth', sec: ['SEC-12', 'SEC-27'], title: 'a tenant switch starts a new session and ends the previous tenant session (access and refresh)' }, async () => {
  const a = await mustLogin('U_TMP_SW1', 'sec-tenant-a');
  const s = await switchTenant(a.accessToken, ids.T_B);
  assertOk(s.response, 'switch-tenant');
  violation('SWITCH_NEW_SESSION', jwtPayload(s.accessToken).sid !== jwtPayload(a.accessToken).sid, 'switch-tenant kept the previous session id');
  assertDenied(await me(a.accessToken), 'previous tenant-session access token after switch', 'SWITCH_ENDS_PREVIOUS_SESSION');
  refreshRejected(await refresh(a.refreshToken), 'previous tenant-session refresh token after switch');
  const m = await me(s.accessToken);
  assertOk(m, 'new session /auth/me');
  assert.equal(m.body?.activeTenantId, ids.T_B, 'the new session is bound to the target tenant');
  const r = await refresh(s.refreshToken);
  assertOk(r.response, 'refresh of the switched session');
  assert.equal(jwtPayload(r.accessToken).sid, jwtPayload(s.accessToken).sid, 'an ordinary refresh does not change the session id');
});

secTest('AUTH-SWITCH-CONCURRENT-01', { area: 'auth', sec: ['SEC-12', 'SEC-27'], title: 'concurrent tenant switches from one session: exactly one succeeds and only its session is valid' }, async (ctx) => {
  const a = await mustLogin('U_TMP_SW2', 'sec-tenant-a');
  const targets = [ids.T_B, ids.T_A, ids.T_B, ids.T_A, ids.T_B, ids.T_B];
  const results = await Promise.all(targets.map((t) => switchTenant(a.accessToken, t)));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  const w = exactlyOne('SINGLE_SESSION_CONTEXT', results, 'concurrent switch-tenant');
  assert.ok(results.every((r) => ok(r.status) || r.status === 401), 'losers are rejected with 401');
  assertOk(await me(w.accessToken), 'winner access token');
  const stored = await one(`SELECT "refreshToken" AS v FROM users WHERE id = $1`, [TMP.U_TMP_SW2.id]);
  violation('SINGLE_SESSION_CONTEXT', stored?.v?.startsWith(`rt1$${jwtPayload(w.accessToken).sid}$`), 'the stored session is not the winner\'s');
  assertOk((await refresh(w.refreshToken)).response, 'winner refresh token');
});

// ── REV-024: session-scoped logout ───────────────────────────────────────
secTest('AUTH-LOGOUT-STALE-01', { area: 'auth', sec: ['SEC-27'], title: 'a logout from an older session does not end a newer login' }, async () => {
  const s1 = await mustLogin('U_TMP_LO1');
  const s2 = await mustLogin('U_TMP_LO1');
  const lo = await api('POST', '/auth/logout', { token: s1.accessToken });
  assertDenied(lo, 'logout with the replaced session');
  violation('LOGOUT_SESSION_SCOPED', (await me(s2.accessToken)).status === 200, 'the newer session was ended by the older session\'s logout');
  assertOk((await refresh(s2.refreshToken)).response, 'newer session refresh');
});

secTest('AUTH-LOGOUT-CONCURRENT-LOGIN-01', { area: 'auth', sec: ['SEC-27'], title: 'logout racing a new login never ends the new login (repeated)' }, async (ctx) => {
  const lost = [];
  for (let i = 0; i < 8; i++) {
    const s1 = await mustLogin('U_TMP_LO2');
    const [lo, s2] = await Promise.all([api('POST', '/auth/logout', { token: s1.accessToken }), loginAs('U_TMP_LO2')]);
    setupOk(s2.response, `login ${i}`);
    need([200, 201, 401].includes(lo.status), `logout ${i}: unexpected HTTP ${lo.status}`);
    const m = await me(s2.accessToken);
    if (m.status !== 200) lost.push({ i, logout: lo.status, me: m.status });
  }
  ctx.note(`iterations: 8, new sessions ended by a racing logout: ${lost.length}`);
  violation('LOGOUT_SESSION_SCOPED', lost.length === 0, `${lost.length} new login(s) ended by a racing logout`, { lost: lost.length });
});

// ── REV-023: two-factor challenge ─────────────────────────────────────────
secTest('AUTH-2FA-LOGIN-POSITIVE-01', { area: 'auth', sec: ['SEC-12'], title: 'positive control: legacy login with 2FA completes, binds the home tenant and can refresh' }, async () => {
  const c = await challengeFor('U_TMP_2FA1');
  await setCode(c, '314159');
  const v = await verify(c, '314159');
  assertOk(v, '2fa verify');
  const m = await me(v.body.accessToken);
  assertOk(m, '/auth/me');
  assert.equal(m.body?.activeTenantId, ids.T_A, 'home tenant');
  assertOk((await refresh(v.body.refreshToken)).response, 'refresh after 2FA');
});

secTest('AUTH-2FA-CONCURRENT-VERIFY-01', { area: 'auth', sec: ['SEC-27'], title: 'a valid 2FA challenge is consumed exactly once under concurrent verification' }, async (ctx) => {
  const c = await challengeFor('U_TMP_2FA2', 'sec-tenant-b');
  await setCode(c, '271828');
  const results = await Promise.all(Array.from({ length: 8 }, () => verify(c, '271828')));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  const w = exactlyOne('TWO_FACTOR_SINGLE_USE', results, 'concurrent 2FA verification');
  assert.ok(results.every((r) => ok(r.status) || r.status === 401), 'losers are rejected with 401');
  const m = await me(w.body.accessToken);
  assertOk(m, 'winner session');
  assert.equal(m.body?.activeTenantId, ids.T_B, 'the tenant selected at login is kept');
  violation('TWO_FACTOR_SINGLE_USE', ok((await verify(c, '271828')).status) === false, 'the consumed challenge was accepted again');
});

secTest('AUTH-2FA-ATTEMPTS-CONCURRENT-01', { area: 'auth', sec: ['SEC-27'], title: 'concurrent wrong codes cannot exceed the attempt limit; the challenge is then closed' }, async (ctx) => {
  const c = await challengeFor('U_TMP_2FA3');
  await setCode(c, '161803');
  const since = new Date(Date.now() - 1000);
  const results = await Promise.all(Array.from({ length: 12 }, () => verify(c, '999999')));
  assert.ok(results.every((r) => r.status === 401), 'every wrong code is rejected');
  const row = await one(`SELECT attempts FROM two_factor_challenges WHERE challenge = $1`, [c]);
  const failed = await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'TWO_FACTOR_FAILED' AND "userId" = $1 AND "createdAt" >= $2`, [TMP.U_TMP_2FA3.id, since]);
  ctx.note(`attempts recorded: ${row?.attempts}, codes checked (TWO_FACTOR_FAILED): ${failed?.n}`);
  violation('TWO_FACTOR_ATTEMPT_LIMIT', row.attempts <= 5 && failed.n <= 5, `${failed.n} codes were checked for one challenge (limit 5)`, { checked: failed.n });
  const v = await verify(c, '161803');
  violation('TWO_FACTOR_ATTEMPT_LIMIT', v.status === 401, `the correct code was accepted after the attempt limit (HTTP ${v.status})`, { status: v.status });
});

secTest('AUTH-2FA-RESEND-STALE-01', { area: 'auth', sec: ['SEC-27'], title: 'resend consumes the old challenge, cannot revive it, and carries the attempt count over' }, async () => {
  const c1 = await challengeFor('U_TMP_2FA4');
  await setCode(c1, '141421');
  for (let i = 0; i < 2; i++) need((await verify(c1, '000001')).status === 401, 'wrong code rejected');
  const rs = await resend(c1);
  setupOk(rs, 'resend');
  const c2 = rs.body?.challengeId; need(c2 && c2 !== c1, 'resend returned no new challenge');
  const carried = await one(`SELECT attempts FROM two_factor_challenges WHERE challenge = $1`, [c2]);
  violation('TWO_FACTOR_ATTEMPT_LIMIT', carried.attempts === 2, `resend reset the attempt budget (attempts=${carried.attempts})`, { attempts: carried.attempts });
  violation('TWO_FACTOR_STALE_REJECTED', (await verify(c1, '141421')).status === 401, 'the replaced challenge still verifies');
  violation('TWO_FACTOR_STALE_REJECTED', (await resend(c1)).status === 401, 'the replaced challenge can be resent again');
  await setCode(c2, '173205');
  assertOk(await verify(c2, '173205'), 'the new challenge verifies');
});

secTest('AUTH-2FA-SUPERSEDED-01', { area: 'auth', sec: ['SEC-27'], title: 'a newer login supersedes the older open challenge' }, async () => {
  const c1 = await challengeFor('U_TMP_2FA5');
  const c2 = await challengeFor('U_TMP_2FA5');
  await setCode(c1, '223606'); await setCode(c2, '264575');
  violation('TWO_FACTOR_STALE_REJECTED', (await verify(c1, '223606')).status === 401, 'the superseded challenge still verifies');
  assertOk(await verify(c2, '264575'), 'the newest challenge verifies');
});

secTest('AUTH-2FA-REVALIDATE-01', { area: 'auth', sec: ['SEC-27'], title: '2FA re-validates account status, password state and deletion before issuing a session' }, async () => {
  const u = TMP.U_TMP_2FA6;
  // suspended between login and verification
  let c = await challengeFor('U_TMP_2FA6');
  await setCode(c, '300000');
  await q(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [u.id]);
  let v;
  try { v = await verify(c, '300000'); } finally { await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [u.id]); }
  violation('TWO_FACTOR_ACCOUNT_REVALIDATED', v.status === 401, `suspended account completed 2FA (HTTP ${v.status})`, { status: v.status });
  // password reset between login and verification
  c = await challengeFor('U_TMP_2FA6');
  await setCode(c, '300001');
  const token = randomBytes(32).toString('hex');
  await q(`INSERT INTO password_reset_tokens (id, "userId", token, type, "expiresAt", "createdAt") VALUES (gen_random_uuid()::text, $1, $2, 'USER_INITIATED', now() + interval '30 minutes', now())`, [u.id, token]);
  const pw = newPassword('Rv');
  setupOk(await api('POST', '/auth/reset-password', { body: { token, newPassword: pw } }), 'reset-password');
  u.password = pw;
  v = await verify(c, '300001');
  violation('TWO_FACTOR_ACCOUNT_REVALIDATED', v.status === 401, `2FA after a password reset completed with the old password's challenge (HTTP ${v.status})`, { status: v.status });
  // deleted between login and verification
  c = await challengeFor('U_TMP_2FA6');
  await setCode(c, '300002');
  await q(`UPDATE users SET "deletedAt" = now() WHERE id = $1`, [u.id]);
  v = await verify(c, '300002');
  violation('TWO_FACTOR_ACCOUNT_REVALIDATED', v.status === 401, `deleted account completed 2FA (HTTP ${v.status})`, { status: v.status });
});

secTest('AUTH-2FA-RESEND-LIMIT-01', { area: 'auth', sec: ['SEC-27'], title: 'resend is limited per account (no unbounded code generation)' }, async (ctx) => {
  let c = await challengeFor('U_TMP_2FA1');
  const statuses = [];
  let limited = false;
  for (let i = 0; i < 8 && !limited; i++) {
    const r = await resend(c);
    statuses.push(r.status);
    if (r.status === 429) { limited = r.body?.code === 'AUTH.TWO_FACTOR_RESEND_LIMIT'; break; }
    setupOk(r, `resend ${i}`);
    c = r.body.challengeId;
  }
  ctx.note(`resend statuses: ${statuses.join(',')}`);
  violation('TWO_FACTOR_RESEND_LIMITED', limited, `no resend limit within ${statuses.length} resends`, { resends: statuses.length });
});

// ── REV-024: password change, reset, activation races ─────────────────────
secTest('AUTH-PWCHANGE-CONCURRENT-01', { area: 'auth', sec: ['SEC-27'], title: 'concurrent password changes: exactly one wins and only its session survives' }, async (ctx) => {
  const u = TMP.U_TMP_PWC;
  const s = await mustLogin('U_TMP_PWC');
  const pws = [newPassword('Pa'), newPassword('Pb'), newPassword('Pc')];
  const results = await Promise.all(pws.map((p) => api('POST', '/auth/change-password', { token: s.accessToken, body: { currentPassword: u.password, newPassword: p } })));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  const w = exactlyOne('PASSWORD_CHANGE_ATOMIC', results, 'concurrent change-password');
  assert.ok(results.every((r) => ok(r.status) || r.status === 400 || r.status === 401), 'losers are rejected');
  u.password = pws[results.indexOf(w)];
  assertOk(await me(w.body.accessToken), 'winner session');
  for (const [i, p] of pws.entries()) {
    const l = await api('POST', '/auth/login', { body: { email: u.email, password: p } });
    if (p === u.password) assertOk(l, 'login with the winning password');
    else violation('PASSWORD_CHANGE_ATOMIC', l.status === 401, `a losing password (${i}) also works`, { status: l.status });
  }
});

secTest('AUTH-RESET-CONCURRENT-01', { area: 'auth', sec: ['SEC-27'], title: 'one reset link changes the password at most once under concurrent use' }, async (ctx) => {
  const u = TMP.U_TMP_RST;
  const token = randomBytes(32).toString('hex');
  await q(`INSERT INTO password_reset_tokens (id, "userId", token, type, "expiresAt", "createdAt") VALUES (gen_random_uuid()::text, $1, $2, 'USER_INITIATED', now() + interval '30 minutes', now())`, [u.id, token]);
  const pws = [newPassword('Ra'), newPassword('Rb'), newPassword('Rc'), newPassword('Rd')];
  const results = await Promise.all(pws.map((p) => api('POST', '/auth/reset-password', { body: { token, newPassword: p } })));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  const w = exactlyOne('RESET_TOKEN_SINGLE_USE', results, 'concurrent reset-password');
  u.password = pws[results.indexOf(w)];
  assertOk(await api('POST', '/auth/login', { body: { email: u.email, password: u.password } }), 'login with the winning password');
});

secTest('AUTH-ACTIVATE-CONCURRENT-01', { area: 'auth', sec: ['SEC-27'], title: 'one activation link activates at most once under concurrent use' }, async (ctx) => {
  const u = TMP.U_TMP_ACT1;
  const token = randomBytes(32).toString('hex');
  await q(`INSERT INTO activation_tokens (id, "userId", token, "expiresAt", "createdAt") VALUES (gen_random_uuid()::text, $1, $2, now() + interval '30 minutes', now())`, [u.id, token]);
  const pws = [newPassword('Aa'), newPassword('Ab'), newPassword('Ac'), newPassword('Ad')];
  const results = await Promise.all(pws.map((p) => api('POST', '/auth/activate', { body: { token, password: p } })));
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  const w = exactlyOne('ACTIVATION_SINGLE_USE', results, 'concurrent activation');
  u.password = pws[results.indexOf(w)];
  assertOk(await me(w.body.accessToken), 'activation session');
  for (const p of pws.filter((x) => x !== u.password)) {
    violation('ACTIVATION_SINGLE_USE', (await api('POST', '/auth/login', { body: { email: u.email, password: p } })).status === 401, 'a losing activation password also works');
  }
});

secTest('AUTH-ACTIVATE-SUSPENDED-01', { area: 'auth', sec: ['SEC-27'], title: 'an activation link does not re-activate a suspended account' }, async () => {
  const u = TMP.U_TMP_ACT2;
  const token = randomBytes(32).toString('hex');
  await q(`INSERT INTO activation_tokens (id, "userId", token, "expiresAt", "createdAt") VALUES (gen_random_uuid()::text, $1, $2, now() + interval '30 minutes', now())`, [u.id, token]);
  const r = await api('POST', '/auth/activate', { body: { token, password: newPassword('As') } });
  violation('ACCOUNT_STATUS_REVALIDATED', r.status === 400, `activation of a suspended account returned HTTP ${r.status}`, { status: r.status });
  const row = await one(`SELECT status FROM users WHERE id = $1`, [u.id]);
  assert.equal(row.status, 'SUSPENDED', 'status unchanged');
});

// ── Unscoped sessions and tenant fallback ─────────────────────────────────
secTest('AUTH-UNSCOPED-REJECTED-01', { area: 'auth', sec: ['SEC-01', 'SEC-12'], title: 'a session without a tenant is rejected for a user who has a home tenant (no fallback)' }, async () => {
  const s = await mustLogin('U_TMP_SCOPE');
  const sid = jwtPayload(s.accessToken).sid;
  // Correctly signed (test-only secret), current session id, but no tenant claim.
  const t = jwt.sign({ typ: 'access', sid, email: TMP.U_TMP_SCOPE.email, role: 'Read Only' }, creds.SECFIX_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m', issuer: 'tempworks-api', audience: 'tempworks-web', subject: TMP.U_TMP_SCOPE.id, jwtid: randomUUID() });
  assertDenied(await me(t), 'unscoped access token for a user with a home tenant', 'NO_TENANT_FALLBACK');
  assertOk(await me(s.accessToken), 'the genuine scoped session is unaffected');
});

secTest('AUTH-UNSCOPED-LEGACY-01', { area: 'auth', sec: ['SEC-01', 'SEC-12'], title: 'a user of an agency without a tenant gets an audited unscoped session that is not re-scoped later' }, async () => {
  const agencyId = randomUUID();
  await q(`INSERT INTO agencies SELECT (jsonb_populate_record(NULL::agencies, to_jsonb(a) || jsonb_build_object(
             'id', $1::text, 'name', 'Secfix legacy agency (no tenant)', 'email', $2::text, 'tenantId', NULL, 'isDefault', false))).*
           FROM agencies a WHERE a.id = $3`, [agencyId, `legacy.${agencyId.slice(0, 8)}@secfix.test`, ids.AG_A1]);
  TMP_AGENCIES.push(agencyId);
  await cloneUser('U_TMP_LEGACY_AG', 'U_A_READONLY', { agencyId, memberships: false });
  const since = new Date(Date.now() - 1000);
  const s = await mustLogin('U_TMP_LEGACY_AG');
  assert.equal(jwtPayload(s.accessToken).tenantId, undefined, 'no tenant claim');
  const m = await me(s.accessToken);
  assertOk(m, 'unscoped legacy session works');
  assert.equal(m.body?.activeTenantId ?? null, null, 'no active tenant reported');
  const audit = await q(`SELECT changes::text AS c FROM audit_logs WHERE action = 'LOGIN' AND "userId" = $1 AND "createdAt" >= $2`, [TMP.U_TMP_LEGACY_AG.id, since]);
  violation('UNSCOPED_SESSION_AUDITED', audit.some((r) => /unscoped-legacy-agency/.test(r.c ?? '')), 'unscoped login not recorded in the audit log');
  // The agency is later assigned to a tenant: the unscoped session is not silently re-scoped.
  await q(`UPDATE agencies SET "tenantId" = $1 WHERE id = $2`, [ids.T_A, agencyId]);
  assertDenied(await me(s.accessToken), 'unscoped session after the agency got a tenant', 'NO_TENANT_FALLBACK');
  refreshRejected(await refresh(s.refreshToken), 'unscoped refresh after the agency got a tenant');
});

// ── Membership-revocation race ───────────────────────────────────────────
secTest('AUTH-MEMBERSHIP-RACE-01', { area: 'auth', sec: ['SEC-12'], title: 'refresh racing a membership revocation: no token authorizes requests after the revocation (repeated)' }, async (ctx) => {
  const u = TMP.U_TMP_RACE;
  const m = await one(`SELECT id FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [u.id, ids.T_B]);
  need(m, 'membership B');
  const leaks = [];
  try {
    for (let i = 0; i < 6; i++) {
      await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [m.id]);
      const s = await mustLogin('U_TMP_RACE', 'sec-tenant-b');
      const [r] = await Promise.all([refresh(s.refreshToken), q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [m.id])]);
      for (const t of [s, r].filter((x) => x.accessToken)) {
        const st = (await me(t.accessToken)).status;
        if (st !== 401) leaks.push({ i, kind: 'access', status: st });
        const rr = await refresh(t.refreshToken);
        if (rr.status !== 401) leaks.push({ i, kind: 'refresh', status: rr.status });
      }
    }
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [m.id]);
  }
  ctx.note(`iterations: 6, tokens usable after revocation: ${leaks.length}`);
  violation('TENANT_REVALIDATED_PER_REQUEST', leaks.length === 0, `${leaks.length} token use(s) authorized after the membership was revoked`, { leaks: leaks.length });
});
