// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC Package C3 — D-03 atomic single and bulk user creation.
//
// POST /users and POST /users/bulk-import share one assignment policy
// (src/users/new-user-assignment.ts) and create each user, its ONE membership
// (the agency's tenant, or the caller's tenant without an agency) and its
// audit entry in one transaction after re-validating the caller. A bulk
// import stays per-row: each row commits or rolls back on its own and
// reports a controlled reason.
// ─────────────────────────────────────────────────────────────────────────────
import { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf, listOf, containsId } from '../lib/http.mjs';
import { q, one, closeDb, bcrypt } from '../lib/db.mjs';
import { codeOf } from '../lib/phase2.mjs';
import { BACKEND_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const tag = () => randomUUID().slice(0, 8);
const email = (k) => `p7ar.d03.${k}.${tag()}@secfix.test`;
const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]))?.id;
const userByEmail = (e) => one(`SELECT id, status::text status, "agencyId", "roleId" FROM users WHERE email = $1`, [e]);
const membershipsOf = (uid) => q(`SELECT "tenantId", status::text status FROM tenant_memberships WHERE "userId" = $1 ORDER BY "tenantId"`, [uid]);
const created = [];

after(async () => {
  try {
    if (created.length) {
      const us = (await q(`SELECT id FROM users WHERE email = ANY($1::text[])`, [created])).map((r) => r.id);
      if (us.length) {
        await q(`DELETE FROM tenant_memberships WHERE "userId" = ANY($1::text[])`, [us]);
        await q(`UPDATE users SET "deletedAt" = now(), status = 'INACTIVE' WHERE id = ANY($1::text[])`, [us]);
      }
    }
  } finally { await closeDb(); }
});

function body(k, extra = {}) {
  const e = email(k);
  created.push(e);
  return { email: e, firstName: 'Dthree', lastName: `Row ${k}`, ...extra };
}

function inventory() {
  const r = spawnSync(process.execPath, [join(BACKEND_DIR, 'scripts', 'security', 'legacy-unlinked-inventory.mjs'), '--json'], {
    cwd: BACKEND_DIR, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, DATABASE_URL: dbUrl(readEnvFile(), APPROVED_DATABASES.main) },
  });
  need(r.status === 0, `inventory failed: ${r.stderr?.slice(0, 300)}`);
  const out = JSON.parse(r.stdout);
  return { unlinked: out.users.unlinked.map((x) => x.id).sort(), platformOnly: out.users.platformOnly.map((x) => x.id).sort() };
}

async function withTrigger(table, condition, fn) {
  const name = `p7ar_d03_fail_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF ${condition} THEN RAISE EXCEPTION 'p7ar injected failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try { return await fn(); } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON ${table}`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}

// ── Valid single and bulk creation; authorized memberships ──────────────────

secTest('P7AR-D03-SINGLE-01', { area: 'users', sec: ['D-03'], title: 'a single creation commits the user, exactly one ACTIVE membership in the agency\'s tenant and one audit entry naming tenant and membership' }, async () => {
  const b = body('single', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 });
  const r = await api('POST', '/users', { token: await tokenFor('U_A_SYSADMIN'), body: b });
  assertOk(r, 'POST /users');
  const u = await userByEmail(b.email);
  need(u, 'user not created');
  const ms = await membershipsOf(u.id);
  violation('ONE_AUTHORIZED_MEMBERSHIP', ms.length === 1 && ms[0].tenantId === ids.T_A && ms[0].status === 'ACTIVE', 'memberships of the new user', { ms });
  const a = await one(`SELECT changes FROM audit_logs WHERE entity = 'User' AND action = 'CREATE' AND "entityId" = $1`, [u.id]);
  violation('AUDITED', a?.changes?.tenantId === ids.T_A && a?.changes?.membershipId && a?.changes?.agencyId === ids.AG_A1, 'creation audit', { a });
});

secTest('P7AR-D03-AGENCY-MANAGER-01', { area: 'users', sec: ['D-03'], title: 'an Agency Manager\'s new user is forced into the manager\'s agency and role and joins that agency\'s tenant only' }, async () => {
  const b = body('am', { roleId: await roleId('System Admin'), agencyId: ids.AG_B1 });
  const r = await api('POST', '/users', { token: await tokenFor('U_A_AGENCY'), body: b });
  assertOk(r, 'POST /users as Agency Manager');
  const u = await userByEmail(b.email);
  const ms = await membershipsOf(u.id);
  violation('FORCED_ASSIGNMENT', u.agencyId === ids.AG_A2 && u.roleId === (await roleId('Agency User')) && ms.length === 1 && ms[0].tenantId === ids.T_A,
    'Agency Manager creation not forced to own agency / Agency User / tenant A', { u, ms });
});

secTest('P7AR-D03-BULK-01', { area: 'users', sec: ['D-03'], title: 'bulk import keeps per-row results: valid rows commit with their membership, a foreign agency, an invalid role, a System Admin role from HR, a duplicate and a tenant conflict are rejected with controlled reasons and leave nothing behind' }, async () => {
  const rec = await roleId('Recruiter');
  const good = body('bulk-ok', { roleId: rec, agencyId: ids.AG_A1 });
  const noAgency = body('bulk-noagency', { roleId: rec });                           // no agency: users.agencyId is NOT NULL → controlled refusal
  const good2 = body('bulk-ok2', { roleId: rec, agencyId: ids.AG_A2 });             // the tenant's partner agency
  const foreign = body('bulk-foreign', { roleId: rec, agencyId: ids.AG_B1 });
  const badRole = body('bulk-role', { roleId: randomUUID(), agencyId: ids.AG_A1 });
  const sa = body('bulk-sa', { roleId: await roleId('System Admin'), agencyId: ids.AG_A1 });
  const dup = { ...good, lastName: 'Duplicate' };
  const conflict = body('bulk-conflict', { roleId: rec, agencyId: ids.AG_A1, tenantId: ids.T_B });
  const r = await api('POST', '/users/bulk-import', { token: await tokenFor('U_A_HR'), body: { records: [good, foreign, badRole, sa, dup, conflict, good2, noAgency] } });
  assertOk(r, 'POST /users/bulk-import');
  const res = payloadOf(r);
  const codes = (res.rows ?? []).map((x) => (x.ok ? 'OK' : x.code));
  violation('PER_ROW_RESULTS', res.success === 2 && res.failed === 6
    && JSON.stringify(codes) === JSON.stringify(['OK', 'AGENCY.CROSS_TENANT', 'USER.ROLE_INVALID', 'USER.SYSTEM_ADMIN_ONLY_CREATE', 'USER.EMAIL_EXISTS', 'USER.TENANT_CONFLICT', 'OK', 'USER.AGENCY_REQUIRED'])
    && res.errors.length === 6, 'per-row outcome', { codes, success: res.success, failed: res.failed });
  for (const x of [good, good2]) {
    const u = await userByEmail(x.email);
    const ms = u ? await membershipsOf(u.id) : [];
    violation('ROW_COMMITTED_WITH_MEMBERSHIP', u && u.status === 'PENDING' && ms.length === 1 && ms[0].tenantId === ids.T_A, `row ${x.email.split('.')[2]}`, { u, ms });
  }
  for (const x of [foreign, badRole, sa, conflict, noAgency]) violation('REJECTED_ROW_ABSENT', !(await userByEmail(x.email)), 'a rejected row left a user');
  violation('NO_TECHNICAL_DETAIL', !JSON.stringify(res.errors).match(/prisma|invocation|constraint|P20\d\d/i), 'row errors leak technical detail', { errors: res.errors });
});

// ── Foreign agency; invalid role; platform target ───────────────────────────

secTest('P7AR-D03-FOREIGN-AGENCY-01', { area: 'users', sec: ['D-03', 'BD-05'], title: 'a company administrator cannot create a user in another company\'s agency' }, async () => {
  const b = body('foreign', { roleId: await roleId('Recruiter'), agencyId: ids.AG_B1 });
  const r = await api('POST', '/users', { token: await tokenFor('U_A_SYSADMIN'), body: b });
  violation('FOREIGN_AGENCY_REFUSED', r.status === 403 && codeOf(r) === 'AGENCY.CROSS_TENANT', `foreign agency → HTTP ${r.status}/${codeOf(r)}`);
  violation('NOTHING_WRITTEN', !(await userByEmail(b.email)), 'user created in a foreign agency');
});

secTest('P7AR-D03-INVALID-ROLE-01', { area: 'users', sec: ['D-03'], title: 'an unknown or deleted role is refused with a controlled 400 and writes nothing' }, async () => {
  const t = await tokenFor('U_A_SYSADMIN');
  const b1 = body('role-unknown', { roleId: randomUUID(), agencyId: ids.AG_A1 });
  const r1 = await api('POST', '/users', { token: t, body: b1 });
  const rid = randomUUID();
  await q(`INSERT INTO roles (id, name, description, "isSystem", "updatedAt", "deletedAt") VALUES ($1, $2, 'p7ar d03 deleted', false, now(), now())`, [rid, `P7AR D03 Deleted ${rid.slice(0, 8)}`]);
  const b2 = body('role-deleted', { roleId: rid, agencyId: ids.AG_A1 });
  const r2 = await api('POST', '/users', { token: t, body: b2 });
  await q(`DELETE FROM roles WHERE id = $1`, [rid]);
  violation('INVALID_ROLE_REFUSED', r1.status === 400 && codeOf(r1) === 'USER.ROLE_INVALID' && r2.status === 400 && codeOf(r2) === 'USER.ROLE_INVALID',
    `unknown role ${r1.status}/${codeOf(r1)}, deleted role ${r2.status}/${codeOf(r2)}`);
  violation('NOTHING_WRITTEN', !(await userByEmail(b1.email)) && !(await userByEmail(b2.email)), 'user created with an invalid role');
});

secTest('P7AR-D03-PLATFORM-TARGET-01', { area: 'users', sec: ['D-03', 'BD-01'], title: 'a platform caller must name the target company through the agency: without one it is refused; with a tenant-B agency the user joins tenant B only' }, async () => {
  const t = await tokenFor('U_PLATFORM');
  const b1 = body('pa-none', { roleId: await roleId('Recruiter') });
  const r1 = await api('POST', '/users', { token: t, body: b1 });
  violation('EXPLICIT_TARGET_REQUIRED', r1.status === 400 && codeOf(r1) === 'USER.TARGET_TENANT_REQUIRED', `platform without agency → HTTP ${r1.status}/${codeOf(r1)}`);
  violation('NOTHING_WRITTEN', !(await userByEmail(b1.email)), 'platform user created without a target');
  const b2 = body('pa-b', { roleId: await roleId('Recruiter'), agencyId: ids.AG_B1 });
  assertOk(await api('POST', '/users', { token: t, body: b2 }), 'platform creation in tenant B');
  const u = await userByEmail(b2.email);
  const ms = await membershipsOf(u.id);
  violation('ONLY_TARGET_MEMBERSHIP', ms.length === 1 && ms[0].tenantId === ids.T_B, 'platform-created user memberships', { ms });
});

// ── Rollback: membership failure, audit failure ─────────────────────────────

secTest('P7AR-D03-MEMBERSHIP-ROLLBACK-01', { area: 'users', sec: ['D-03'], title: 'a failure creating the membership rolls the user back (single creation and bulk row)' }, async () => {
  const b1 = body('ms-fail', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 });
  const b2 = body('ms-fail-bulk', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 });
  const cond = `NEW."userId" IN (SELECT id FROM users WHERE email IN ('${b1.email}', '${b2.email}'))`;
  let r1, r2;
  await withTrigger('tenant_memberships', cond, async () => {
    r1 = await api('POST', '/users', { token: await tokenFor('U_A_SYSADMIN'), body: b1, app5xxCode: 'GENERIC.UNEXPECTED' });
    r2 = await api('POST', '/users/bulk-import', { token: await tokenFor('U_A_HR'), body: { records: [b2] } });
  });
  const rows = payloadOf(r2)?.rows ?? [];
  violation('MEMBERSHIP_IN_TX', r1.status >= 400 && rows.length === 1 && rows[0].ok === false && rows[0].code === 'USER.IMPORT_ROW_FAILED',
    `failing membership: single ${r1.status}, bulk row ${JSON.stringify(rows)}`);
  violation('USER_ROLLED_BACK', !(await userByEmail(b1.email)) && !(await userByEmail(b2.email)), 'a user survived its failed membership');
});

secTest('P7AR-D03-AUDIT-ROLLBACK-01', { area: 'users', sec: ['D-03'], title: 'a failure writing the creation audit entry rolls back the user and its membership' }, async () => {
  const b = body('audit-fail', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 });
  let r;
  await withTrigger('audit_logs', `NEW.entity = 'User' AND NEW.action = 'CREATE' AND NEW.changes->>'email' = '${b.email}'`, async () => {
    r = await api('POST', '/users', { token: await tokenFor('U_A_SYSADMIN'), body: b, app5xxCode: 'GENERIC.UNEXPECTED' });
  });
  violation('AUDIT_IN_TX', r.status >= 400, `failing audit → HTTP ${r.status}`);
  violation('USER_ROLLED_BACK', !(await userByEmail(b.email)), 'the user survived its failed audit');
});

// ── Duplicate submission ────────────────────────────────────────────────────

secTest('P7AR-D03-DUPLICATE-01', { area: 'users', sec: ['D-03'], title: 'two concurrent submissions of the same new user create one user (the other 409 USER.EMAIL_EXISTS); a resubmission is refused the same way' }, async () => {
  const t = await tokenFor('U_A_SYSADMIN');
  const b = body('dup', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 });
  const [a, c] = await Promise.all([api('POST', '/users', { token: t, body: b }), api('POST', '/users', { token: t, body: b })]);
  const oks = [a, c].filter((r) => r.status >= 200 && r.status < 300).length;
  const conflicts = [a, c].filter((r) => r.status === 409 && codeOf(r) === 'USER.EMAIL_EXISTS').length;
  violation('ONE_CREATED', oks === 1 && conflicts === 1, `concurrent duplicates: ${a.status}/${codeOf(a)}, ${c.status}/${codeOf(c)}`);
  const again = await api('POST', '/users', { token: t, body: b });
  violation('RESUBMISSION_REFUSED', again.status === 409 && codeOf(again) === 'USER.EMAIL_EXISTS', `resubmission → HTTP ${again.status}/${codeOf(again)}`);
  const n = (await one(`SELECT count(*)::int n FROM users WHERE email = $1`, [b.email])).n;
  const u = await userByEmail(b.email);
  violation('ONE_USER_ONE_MEMBERSHIP', n === 1 && (await membershipsOf(u.id)).length === 1, `users: ${n}`);
});

// ── Activation conditions; activated user's scope ───────────────────────────

secTest('P7AR-D03-ACTIVATED-SCOPE-01', { area: 'users', sec: ['D-03', 'BD-05'], title: 'an imported user cannot sign in while PENDING; once activated it sees only its authorized tenant\'s records' }, async () => {
  const b = body('activate', { roleId: await roleId('HR Manager'), agencyId: ids.AG_A1 });
  assertOk(await api('POST', '/users/bulk-import', { token: await tokenFor('U_A_SYSADMIN'), body: { records: [b] } }), 'import');
  const u = await userByEmail(b.email);
  need(u && u.status === 'PENDING', 'imported user not PENDING');
  const pw = `P7ar-${tag()}-Aa1!`;
  const pending = await api('POST', '/auth/login', { body: { email: b.email, password: pw } });
  violation('PENDING_NO_LOGIN', pending.status === 401 || pending.status === 403, `PENDING login → HTTP ${pending.status}`);
  // Activation (synthetic: the activation e-mail is never sent in this environment).
  await q(`UPDATE users SET "passwordHash" = $1, status = 'ACTIVE' WHERE id = $2`, [await bcrypt.hash(pw, 10), u.id]);
  const l = await api('POST', '/auth/login', { body: { email: b.email, password: pw } });
  const d = l.body?.data && typeof l.body.data === 'object' ? l.body.data : l.body;
  need(d?.accessToken, `activated login failed: HTTP ${l.status}`);
  const me = await api('GET', '/auth/me', { token: d.accessToken });
  const mems = (me.body?.memberships ?? me.body?.data?.memberships ?? []).map((m) => m.tenantId);
  violation('ONLY_AUTHORIZED_TENANT', JSON.stringify(mems) === JSON.stringify([ids.T_A]), 'memberships of the activated user', { mems });
  const emps = await api('GET', '/employees?limit=500', { token: d.accessToken });
  assertOk(emps, 'GET /employees');
  violation('TENANT_RECORDS_ONLY', containsId(listOf(emps), ids.E_A1) && !containsId(listOf(emps), ids.E_B1), 'activated user sees records outside its tenant');
});

// ── Historical accounts ─────────────────────────────────────────────────────

secTest('P7AR-D03-HISTORICAL-UNCHANGED-01', { area: 'users', sec: ['D-03', 'BD-45'], title: 'creating and importing users neither backfills nor reassigns historical unlinked accounts (read-only inventory unchanged)' }, async () => {
  const before0 = inventory();
  const legacy = await one(`SELECT "agencyId", status::text s FROM users WHERE id = $1`, [ids.U_NOTENANT_ADMIN]);
  assertOk(await api('POST', '/users', { token: await tokenFor('U_A_SYSADMIN'), body: body('hist', { roleId: await roleId('Recruiter'), agencyId: ids.AG_A1 }) }), 'create');
  assertOk(await api('POST', '/users/bulk-import', { token: await tokenFor('U_A_HR'), body: { records: [body('hist-bulk', { roleId: await roleId('Recruiter') })] } }), 'import');
  const after0 = inventory();
  violation('INVENTORY_UNCHANGED', JSON.stringify(before0) === JSON.stringify(after0), 'unlinked / platform-only inventory changed', { before: before0.unlinked.length, after: after0.unlinked.length });
  const legacy2 = await one(`SELECT "agencyId", status::text s FROM users WHERE id = $1`, [ids.U_NOTENANT_ADMIN]);
  const ms = await membershipsOf(ids.U_NOTENANT_ADMIN);
  violation('NO_BACKFILL', JSON.stringify(legacy) === JSON.stringify(legacy2) && ms.length === 0, 'historical account changed', { legacy, legacy2, ms });
});
