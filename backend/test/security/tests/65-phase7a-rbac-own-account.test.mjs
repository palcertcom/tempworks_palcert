// Phase 7A-RBAC Package C1 — S-1, the dedicated OwnAccount policy
// (approved 2026-12-06).
//
//   GET /users/me, PATCH /users/profile, PATCH /users/preferences,
//   PATCH /users/me/profile (legacy alias) and POST /users/me/photo no longer
//   require user-ADMINISTRATION permissions (users:read|update|create). They
//   follow @OwnAccount(): authenticated, identity-bound (the target is the
//   session user), BD-45 preserved, strict field allowlist, validated
//   language / IANA time zone / notification toggles, image content checked,
//   private storage. User administration is unchanged.
//
// Every row changed here is restored in `finally`.
import { after } from 'node:test';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, login, payloadOf, multipart } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { codeOf } from '../lib/phase2.mjs';

after(async () => { await closeDb(); });

const COLS = `phone, city, "preferredLanguage", "timeZone", "notificationPrefs", "photoUrl", "roleId", status::text AS status, email, "agencyId", "twoFactorEnabled", "failedLoginAttempts", "passwordHash"`;
const rowOf = (label) => one(`SELECT ${COLS} FROM users WHERE id = $1`, [ids[label]]);
async function withRestoredUser(label, fn) {
  const r0 = await rowOf(label);
  try { return await fn(r0); } finally {
    await q(`UPDATE users SET phone = $2, city = $3, "preferredLanguage" = $4, "timeZone" = $5, "notificationPrefs" = $6, "photoUrl" = $7 WHERE id = $1`,
      [ids[label], r0.phone, r0.city, r0.preferredLanguage, r0.timeZone, r0.notificationPrefs, r0.photoUrl]);
  }
}
async function withUserRole(label, roleName, fn) {
  const orig = (await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids[label]])).roleId;
  const role = (await one(`SELECT id FROM roles WHERE name = $1`, [roleName]))?.id;
  need(role, `role ${roleName} missing`);
  await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], role]);
  try { return await fn(); } finally { await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], orig]); }
}
// 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const photo = (token, content = PNG, type = 'image/png', name = 'me.png') => {
  const m = multipart({}, { field: 'photo', name, type, content });
  return api('POST', '/users/me/photo', { token, raw: m.raw, headers: m.headers });
};

// The eight standard roles, each through a fixture principal holding it with
// its seeded default grants (Agency User through a temporary role change).
const ROLE_PRINCIPALS = [
  ['System Admin', 'U_A_SYSADMIN'], ['HR Manager', 'U_A_HR'], ['Compliance Officer', 'U_A_COMPLIANCE'], ['Recruiter', 'U_A_RECRUITER'],
  ['Agency Manager', 'U_A_AGENCY'], ['Agency User', 'U_A_AGENCY_RO'], ['Finance', 'U_A_FINANCE'], ['Read Only', 'U_A_READONLY'],
];

secTest('P7AR-S1-ROLES-01', { area: 'own-account', sec: ['S-1', 'BD-07', 'BD-46'], title: 'each of the eight standard roles reads and updates its own profile and preferences, uploads its own private photo and retrieves it — without any users:* permission' }, async () => {
  for (const [roleName, label] of ROLE_PRINCIPALS) {
    const run = async () => withRestoredUser(label, async () => {
      const t = await tokenFor(label);
      const me = await api('GET', '/users/me', { token: t });
      violation('OWN_PROFILE_READ', me.status === 200 && payloadOf(me)?.id === ids[label], `${roleName}: GET /users/me → ${me.status}`);
      const up = await api('PATCH', '/users/profile', { token: t, body: { city: `Owncity ${roleName}`, phone: '+100200300' } });
      const r1 = await rowOf(label);
      violation('OWN_PROFILE_UPDATE', up.status === 200 && r1.city === `Owncity ${roleName}`, `${roleName}: PATCH /users/profile → ${up.status}, city ${r1.city}`);
      const legacy = await api('PATCH', '/users/me/profile', { token: t, body: { postalCode: '10115' } });
      violation('LEGACY_ALIAS', legacy.status === 200, `${roleName}: PATCH /users/me/profile → ${legacy.status}`);
      const pr = await api('PATCH', '/users/preferences', { token: t, body: { preferredLanguage: 'German', timeZone: 'Europe/Berlin', notificationPrefs: { emailNotifications: false, taskReminders: true } } });
      const r2 = await rowOf(label);
      violation('OWN_PREFERENCES', pr.status === 200 && r2.preferredLanguage === 'de' && r2.timeZone === 'Europe/Berlin' && r2.notificationPrefs?.emailNotifications === false,
        `${roleName}: PATCH /users/preferences → ${pr.status}, ${r2.preferredLanguage}/${r2.timeZone}`);
      const ph = await photo(t);
      const r3 = await rowOf(label);
      violation('OWN_PHOTO_UPLOAD', ph.status === 201 || ph.status === 200, `${roleName}: POST /users/me/photo → ${ph.status} ${codeOf(ph)}`);
      violation('PHOTO_PRIVATE', !!r3.photoUrl && !/^https?:\/\//i.test(r3.photoUrl), `${roleName}: stored photo locator is public: ${String(r3.photoUrl).slice(0, 12)}…`);
      const av = await api('GET', `/users/${ids[label]}/avatar`, { token: t });
      violation('OWN_PHOTO_RETRIEVAL', av.status === 200 && String(av.headers['content-type']).startsWith('image/png'), `${roleName}: own avatar → ${av.status} ${av.headers['content-type']}`);
    });
    if (label === 'U_A_AGENCY_RO') await withUserRole(label, roleName, run); else await run();
  }
});

secTest('P7AR-S1-IDENTITY-01', { area: 'own-account', sec: ['S-1'], title: 'own-account routes are identity-bound: a user id in the body or query never selects another account' }, async () => {
  await withRestoredUser('U_A_HR', async () => withRestoredUser('U_A_RECRUITER', async () => {
    const t = await tokenFor('U_A_RECRUITER');
    const victim0 = await rowOf('U_A_HR');
    const r = await api('PATCH', `/users/profile?userId=${ids.U_A_HR}&id=${ids.U_A_HR}`, { token: t, body: { id: ids.U_A_HR, userId: ids.U_A_HR, city: 'Identitycity' } });
    const victim1 = await rowOf('U_A_HR');
    const self = await rowOf('U_A_RECRUITER');
    violation('OTHER_ACCOUNT_UNTOUCHED', victim1.city === victim0.city, 'another user\'s profile was changed through the self-service route');
    violation('SELF_TARGETED', r.status === 200 && self.city === 'Identitycity', `own account not the target: ${r.status}`);
    const me = await api('GET', `/users/me?userId=${ids.U_A_HR}&id=${ids.U_A_HR}`, { token: t });
    violation('ME_IS_SELF', payloadOf(me)?.id === ids.U_A_RECRUITER, 'GET /users/me returned another account');
    const pr = await api('PATCH', '/users/preferences', { token: t, body: { userId: ids.U_A_HR, timeZone: 'Asia/Dubai' } });
    violation('PREFS_SELF_ONLY', pr.status === 200 && (await rowOf('U_A_HR')).timeZone === victim0.timeZone, 'another user\'s preferences were changed');
  }));
});

secTest('P7AR-S1-RESTRICTED-FIELDS-01', { area: 'own-account', sec: ['S-1'], title: 'role, status, tenant, agency, e-mail, platform level, permissions, memberships, password hash and session-security state cannot be written through own-account routes' }, async () => {
  await withRestoredUser('U_A_READONLY', async (r0) => {
    const t = await tokenFor('U_A_READONLY');
    const admin = (await one(`SELECT id FROM roles WHERE name = 'System Admin'`)).id;
    const inject = {
      role: 'System Admin', roleId: admin, status: 'SUSPENDED', tenantId: ids.T_B, agencyId: ids.AG_B1, email: 'injected@secfix.test',
      platformLevel: 'SUPER', platformAdmin: { level: 'SUPER' }, permissions: ['users:delete'], memberships: [{ tenantId: ids.T_B }],
      passwordHash: 'x', password: 'Injected-Password-1', twoFactorEnabled: false, failedLoginAttempts: 0, refreshToken: 'x', city: 'Fieldcity',
    };
    for (const path of ['/users/profile', '/users/me/profile', '/users/preferences']) await api('PATCH', path, { token: t, body: inject });
    const r1 = await rowOf('U_A_READONLY');
    for (const k of ['roleId', 'status', 'email', 'agencyId', 'twoFactorEnabled', 'passwordHash']) violation('RESTRICTED_FIELD_UNCHANGED', String(r1[k]) === String(r0[k]), `${k} changed through an own-account route`);
    const pa = await one(`SELECT count(*)::int n FROM platform_admins WHERE "userId" = $1`, [ids.U_A_READONLY]);
    const ms = await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_READONLY, ids.T_B]);
    violation('NO_PLATFORM_OR_MEMBERSHIP', pa.n === 0 && ms.n === 0, `platform rows ${pa.n}, tenant-B memberships ${ms.n}`);
    violation('ALLOWED_FIELD_STILL_WORKS', r1.city === 'Fieldcity', 'the allowlisted field in the same request was not stored');
  });
});

secTest('P7AR-S1-PREFS-VALIDATION-01', { area: 'own-account', sec: ['S-1', 'SEC-25'], title: 'invalid language, invalid time zone and invalid notification preference payloads are refused (400) and nothing is stored' }, async () => {
  await withRestoredUser('U_A_HR', async (r0) => {
    const t = await tokenFor('U_A_HR');
    const bad = [
      { preferredLanguage: 'fr' }, { preferredLanguage: 'Polish' }, { preferredLanguage: 7 },
      { timeZone: 'Mars/Olympus' }, { timeZone: 'Europe/Berlin; DROP' }, { timeZone: '' },
      { notificationPrefs: { unknownEvent: true } }, { notificationPrefs: { emailNotifications: 'yes' } }, { notificationPrefs: [true] }, { notificationPrefs: 'on' },
    ];
    for (const b of bad) {
      const r = await api('PATCH', '/users/preferences', { token: t, body: b });
      violation('INVALID_PREFERENCE_REFUSED', r.status === 400, `${JSON.stringify(b)} → ${r.status} ${codeOf(r)}`);
    }
    const r1 = await rowOf('U_A_HR');
    violation('NOTHING_STORED', r1.preferredLanguage === r0.preferredLanguage && r1.timeZone === r0.timeZone && JSON.stringify(r1.notificationPrefs) === JSON.stringify(r0.notificationPrefs), 'an invalid preference was stored');
    for (const lang of ['en', 'ar', 'de', 'sk', 'ru', 'tr', 'Arabic']) assertOk(await api('PATCH', '/users/preferences', { token: t, body: { preferredLanguage: lang } }), `supported language ${lang}`);
    violation('NAME_STORED_AS_CODE', (await rowOf('U_A_HR')).preferredLanguage === 'ar', 'a language name was not normalised to its code');
  });
});

secTest('P7AR-S1-PHOTO-VALIDATION-01', { area: 'own-account', sec: ['S-1', 'BD-46'], title: 'own photo: non-image bytes declared as an image and non-image types are refused; another tenant cannot retrieve the photo' }, async () => {
  await withRestoredUser('U_A_COMPLIANCE', async (r0) => {
    const t = await tokenFor('U_A_COMPLIANCE');
    const fake = await photo(t, Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 'x.png');
    violation('CONTENT_CHECKED', fake.status === 400, `HTML declared as PNG → ${fake.status} ${codeOf(fake)}`);
    const txt = await photo(t, Buffer.from('plain'), 'text/plain', 'x.txt');
    violation('TYPE_CHECKED', txt.status === 400, `text/plain → ${txt.status}`);
    violation('NOTHING_STORED', (await rowOf('U_A_COMPLIANCE')).photoUrl === r0.photoUrl, 'a refused upload changed the photo');
    assertOk(await photo(t), 'valid PNG');
    const foreign = await api('GET', `/users/${ids.U_A_COMPLIANCE}/avatar`, { token: await tokenFor('U_B_HR') });
    violation('FOREIGN_TENANT_NO_PHOTO', foreign.status === 403 || foreign.status === 404, `tenant-B user → ${foreign.status}`);
  });
});

secTest('P7AR-S1-ELIGIBILITY-01', { area: 'own-account', sec: ['S-1', 'BD-45', 'SEC-01'], title: 'own-account routes keep account and tenant eligibility: revoked membership, disabled account and a tenantless non-platform principal are refused' }, async () => {
  const t = await tokenFor('U_A_RECRUITER');
  assertOk(await api('GET', '/users/me', { token: t }), 'control');
  const m0 = await one(`SELECT status::text AS status FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_RECRUITER, ids.T_A]);
  try {
    await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_RECRUITER, ids.T_A]);
    const r = await api('PATCH', '/users/profile', { token: t, body: { city: 'Revokedcity' } });
    violation('REVOKED_MEMBERSHIP_REFUSED', r.status === 401 || r.status === 403, `after membership removal → ${r.status} ${codeOf(r)}`);
  } finally { await q(`UPDATE tenant_memberships SET status = $3::"MembershipStatus" WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_A_RECRUITER, ids.T_A, m0.status]); }
  const u0 = await one(`SELECT status::text AS status FROM users WHERE id = $1`, [ids.U_A_RECRUITER]);
  try {
    await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [ids.U_A_RECRUITER]);
    const r = await api('GET', '/users/me', { token: t });
    violation('DISABLED_USER_REFUSED', r.status === 401 || r.status === 403, `disabled account → ${r.status} ${codeOf(r)}`);
  } finally { await q(`UPDATE users SET status = $2::"UserStatus" WHERE id = $1`, [ids.U_A_RECRUITER, u0.status]); }
  violation('CITY_NOT_WRITTEN', (await rowOf('U_A_RECRUITER')).city !== 'Revokedcity', 'a refused principal changed its profile');
  const l = await login('U_NOTENANT_ADMIN');
  if (l.accessToken) {
    for (const [m, p, b] of [['GET', '/users/me'], ['PATCH', '/users/profile', { city: 'x' }], ['PATCH', '/users/preferences', { timeZone: 'UTC' }]]) {
      const r = await api(m, p, { token: l.accessToken, body: b });
      violation('TENANTLESS_REFUSED', r.status === 403 && codeOf(r) === 'TENANT.ASSOCIATION_REQUIRED', `${m} ${p} tenantless → ${r.status} ${codeOf(r)}`);
    }
  }
});

secTest('P7AR-S1-NO-ADMIN-01', { area: 'own-account', sec: ['S-1', 'BD-07'], title: 'own-account access opens no user administration: roles without users:* still cannot list, read, edit, create or upload for other users' }, async () => {
  for (const label of ['U_A_RECRUITER', 'U_A_COMPLIANCE', 'U_A_FINANCE']) {
    const t = await tokenFor(label);
    for (const [m, p, b] of [
      ['GET', '/users'], ['GET', `/users/${ids.U_A_HR}`], ['PATCH', `/users/${ids.U_A_HR}`, { city: 'x' }],
      ['POST', '/users', { email: 'noadmin@secfix.test', firstName: 'N', lastName: 'A' }], ['GET', `/users/${ids.U_A_HR}/permissions`],
    ]) {
      const r = await api(m, p, { token: t, body: b });
      violation('NO_USER_ADMINISTRATION', r.status === 403, `${label}: ${m} ${p} → ${r.status}`);
    }
  }
});
