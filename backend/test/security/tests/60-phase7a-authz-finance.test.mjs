// Phase 7A Package B — approved decisions of 2026-12-05.
//
//   BD-07   a role condition and a permission condition must BOTH hold;
//           revoking a permission is effective; the "System Admin" role name
//           bypasses no permission.
//   BD-45   a principal without platform authority and without an authorized
//           tenant association reaches no company function
//           (TENANT.ASSOCIATION_REQUIRED); own-account endpoints still work.
//   REV-072 payroll locks on every employee financial mutation (status
//           change, deletion with deduction months, recycle-bin restore),
//           the record reloaded under its row lock.
//   REV-073 deductions: exact decimals, serialised on the record row,
//           audit inside the transaction.
//   REV-074 finance:bulk-create required explicitly — System Admin included.
//   REV-075 HMAC-signed preview token bound to actor, session, membership,
//           request and facts, with an expiry; disabled types never return
//           through the default list.
//   REV-077 the actor's role is re-resolved on the transaction connection: a
//           role change committed while the confirmation waits refuses it.
//
// Synthetic employees and months (2035) that no other file uses. Every
// fixture-level grant / revoke below is restored in `finally`.
import { after, before } from 'node:test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf, login, jwtPayload } from '../lib/http.mjs';
import { q, one, closeDb, txClient } from '../lib/db.mjs';
import { employee, codeOf } from '../lib/phase2.mjs';
import { readEnvFile } from '../lib/paths.mjs';

const FIN = () => tokenFor('U_A_FINANCE');
const HR = () => tokenFor('U_A_HR');
const ADMIN = () => tokenFor('U_A_SYSADMIN');

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, lastName) => employee(`P7A_${label}`, { tenant: 'A', agency: 'AG_A1', firstName: 'Phaseseven', lastName });
    for (const [k, n] of [['E1', 'Ashgrove'], ['E2', 'Brackenly'], ['E3', 'Coldharbour'], ['E4', 'Dewmarsh'], ['E5', 'Eskdale'], ['E6', 'Foxholme']]) P[k] = await mk(k, n);
    P.bulkPerm = await one(`SELECT id FROM permissions WHERE name = 'finance:bulk-create'`);
    P.financeRole = await one(`SELECT id FROM roles WHERE name = 'Finance'`);
    P.adminRole = await one(`SELECT id FROM roles WHERE name = 'System Admin'`);
    P.readOnlyRole = await one(`SELECT id FROM roles WHERE name = 'Read Only'`);
    need(P.bulkPerm && P.financeRole && P.adminRole && P.readOnlyRole, 'fixture roles / permission missing');
    return P;
  })();
  return seeded;
}
const grantPerm = (roleId, permName) => q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [roleId, permName]);
const revokePerm = (roleId, permName) => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2) RETURNING "roleId"`, [roleId, permName]);
const holds = async (roleId, permName) => (await one(`SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [roleId, permName])).n === 1;

/** Run `fn` with `permName` removed from / added to a role, restoring the exact prior state. */
async function withPerm(roleId, permName, present, fn) {
  const before0 = await holds(roleId, permName);
  if (present) await grantPerm(roleId, permName); else await revokePerm(roleId, permName);
  try { return await fn(); } finally {
    if (before0) await grantPerm(roleId, permName); else await revokePerm(roleId, permName);
  }
}

before(async () => { await seed(); });
after(async () => { await closeDb(); });

const body = (o = {}) => ({ employeeIds: [P.E1, P.E2], transactionType: 'Cash Advance', transactionDate: '2035-01-15', amount: '10.00', currency: 'EUR', ...o });
const preview = (token, b) => api('POST', '/finance/bulk/preview', { token, body: b });
const confirm = (token, b, previewToken, key = `p7a-${randomUUID()}`) => api('POST', '/finance/bulk', { token, body: { ...b, previewToken, idempotencyKey: key } });
const recordsOf = (employeeIds, date) => q(`SELECT id FROM financial_records WHERE "entityId" = ANY($1::text[]) AND "transactionDate" = $2::date AND "deletedAt" IS NULL`, [employeeIds, date]);
const lockApi = (token, b) => api('POST', '/attendance/locked-periods', { token, body: b });
const unlockApi = (token, id) => api('DELETE', `/attendance/locked-periods/${id}`, { token });
const locked = (r) => r.status === 400 && codeOf(r) === 'FINANCE.PERIOD_LOCKED';
const createRec = (token, entityId, date, amount = 100) => api('POST', '/finance', { token, body: { entityType: 'EMPLOYEE', entityId, transactionDate: date, transactionType: 'Visa Fee', companyDisbursedAmount: amount, currency: 'EUR' } });

// ── BD-07 ──────────────────────────────────────────────────────────────────
secTest('P7A-BD07-SYSADMIN-NO-BYPASS-01', { area: 'rbac', sec: ['BD-07', 'SEC-17'], title: 'the System Admin role name bypasses no permission: revoking logs:read from System Admin refuses GET /logs at once, restoring it allows it again' }, async () => {
  await seed();
  const t = await ADMIN();
  assertOk(await api('GET', '/logs?limit=1', { token: t }), 'positive control: System Admin with logs:read');
  await withPerm(P.adminRole.id, 'logs:read', false, async () => {
    const r = await api('GET', '/logs?limit=1', { token: t });
    violation('NO_ROLE_NAME_BYPASS', r.status === 403, `System Admin without logs:read: GET /logs → ${r.status}`);
  });
  assertOk(await api('GET', '/logs?limit=1', { token: t }), 'restored grant');
});

secTest('P7A-BD07-PERMISSION-WITHOUT-ROLE-01', { area: 'rbac', sec: ['BD-07'], title: 'a permission held by a role NOT listed in @Roles does not open the endpoint (role AND permission)' }, async () => {
  await seed();
  // POST /finance lists finance roles; Read Only is not one of them. Grant it
  // finance:create for this probe only.
  await withPerm(P.readOnlyRole.id, 'finance:create', true, async () => {
    const r = await createRec(await tokenFor('U_A_READONLY'), P.E6, '2035-02-02');
    violation('ROLE_AND_PERMISSION', r.status === 403, `Read Only + finance:create, role not listed: POST /finance → ${r.status}`);
  });
  violation('NOTHING_WRITTEN', (await recordsOf([P.E6], '2035-02-02')).length === 0, 'a record was created');
});

// ── BD-45 ──────────────────────────────────────────────────────────────────
secTest('P7A-BD45-TENANTLESS-01', { area: 'tenancy', sec: ['BD-45'], title: 'a tenantless non-platform principal gets 403 TENANT.ASSOCIATION_REQUIRED on company functions (also endpoints without a role/permission requirement) but keeps its own-account endpoints' }, async (ctx) => {
  const l = await login('U_NOTENANT_ADMIN');
  if (!l.accessToken) { ctx.note(`login refused: HTTP ${l.status} (fail closed)`); return; }
  const tok = l.accessToken;
  need(!jwtPayload(tok).tenantId, 'fixture error: U_NOTENANT_ADMIN must have no selected tenant');
  assertOk(await api('GET', '/auth/me', { token: tok }), 'own account (/auth/me) remains available');
  for (const path of ['/employees', '/finance', '/logs?limit=1', '/notifications', '/settings', '/appointments', '/profile-notes', '/tenants']) {
    const r = await api('GET', path, { token: tok });
    violation('ASSOCIATION_REQUIRED', r.status === 403 && codeOf(r) === 'TENANT.ASSOCIATION_REQUIRED', `GET ${path} → ${r.status} ${codeOf(r)}`);
  }
  const w = await createRec(tok, P.E6, '2035-02-03');
  violation('ASSOCIATION_REQUIRED', w.status === 403 && codeOf(w) === 'TENANT.ASSOCIATION_REQUIRED', `POST /finance → ${w.status} ${codeOf(w)}`);
  // Platform authority is unaffected (PlatformAdmin without a tenant).
  const pa = await api('GET', '/employees?limit=1', { token: await tokenFor('U_PA_NOTENANT') });
  violation('PLATFORM_UNAFFECTED', pa.status !== 403 || codeOf(pa) !== 'TENANT.ASSOCIATION_REQUIRED', `PlatformAdmin without tenant: GET /employees → ${pa.status} ${codeOf(pa)}`);
  // Tenant-bound principals are unaffected.
  assertOk(await api('GET', '/employees?limit=1', { token: await HR() }), 'a tenant-bound principal');
});

// ── REV-074 ────────────────────────────────────────────────────────────────
// UI finding F-6 (decision of 1 January 2027): Agency Manager and Agency User
// are now listed on the employee READ routes (list, counters, detail, photo),
// always scoped to their own agency plus canView grants. A role that is not
// listed (the custom SECFIX Employee Reader) is still refused outright, and
// the agency roles stay off every other employee route.
secTest('P7A-BD07-UNLISTED-ROLE-01', { area: 'rbac', sec: ['BD-07', 'F-6'], title: 'a role that holds employees:read but is not listed on the employee routes is refused; the agency roles read their own agency and its grants only' }, async () => {
  const hasPerm = async (label, perm) => (await one(`SELECT count(*)::int n FROM users u JOIN role_permissions rp ON rp."roleId" = u."roleId" JOIN permissions p ON p.id = rp."permissionId" WHERE u.id = $1 AND p.name = $2`, [ids[label], perm])).n === 1;
  need(await hasPerm('U_A_AGENCY', 'employees:read'), 'fixture: Agency Manager lacks employees:read');
  need(await hasPerm('U_A_EMPREADER', 'employees:read'), 'fixture: SECFIX Employee Reader lacks employees:read');
  const t = await tokenFor('U_A_EMPREADER');
  const l = await api('GET', '/employees?limit=5', { token: t });
  violation('ROLE_AND_PERMISSION', l.status === 403, `U_A_EMPREADER (permission held, role not listed): GET /employees → ${l.status}`);
  const d = await api('GET', `/employees/${ids.E_A4}`, { token: t });
  violation('ROLE_AND_PERMISSION', d.status === 403, `U_A_EMPREADER (permission held, role not listed): GET /employees/:id → ${d.status}`);
  // Agency Manager of the partner agency AG_A2: own agency + canView grants only.
  const am = await tokenFor('U_A_AGENCY');
  const list = await api('GET', '/employees?limit=100', { token: am });
  assertOk(list, 'Agency Manager: GET /employees');
  const p = payloadOf(list);
  const rows = Array.isArray(p) ? p : (p?.data ?? []);
  const seen = new Set(rows.map((e) => e.id));
  violation('AGENCY_SCOPE', seen.has(ids.E_A3) && seen.has(ids.E_A4), 'Agency Manager does not see its own (E_A3) and granted (E_A4) employees');
  const leaked = ['E_A1', 'E_A5', 'E_B1'].filter((e) => seen.has(ids[e]));
  violation('AGENCY_SCOPE', leaked.length === 0, `Agency Manager sees employees outside its agency and grants: ${leaked.join(', ')}`, { leaked });
  assertOk(await api('GET', `/employees/${ids.E_A4}`, { token: am }), 'Agency Manager: shared employee detail');
  const other = await api('GET', `/employees/${ids.E_A1}`, { token: am });
  violation('AGENCY_SCOPE', other.status === 403, `Agency Manager: unshared employee detail → ${other.status}`);
  const ex = await api('GET', '/employees/export/xlsx', { token: am });
  violation('READ_ONLY', ex.status === 403, `Agency Manager: employee export → ${ex.status}`);
  const w = await api('PATCH', `/employees/${ids.E_A3}`, { token: am, body: { notes: 'p7a agency' } });
  violation('READ_ONLY', w.status === 403, `Agency Manager: employee update → ${w.status}`);
  // Positive control: same partner agency, listed role.
  assertOk(await api('GET', `/employees/${ids.E_A4}`, { token: await tokenFor('U_A_AGENCY_RO') }), 'listed role of the partner agency, shared employee');
});

secTest('P7A-REV074-SYSADMIN-BULK-01', { area: 'finance', sec: ['REV-074', 'BD-07'], title: 'System Admin needs the explicit finance:bulk-create grant for preview and confirmation; the seed grants it to nobody' }, async () => {
  await seed();
  violation('NO_AUTOMATIC_GRANT', !(await holds(P.adminRole.id, 'finance:bulk-create')), 'the fixture seed granted finance:bulk-create to System Admin');
  const t = await ADMIN();
  const r = await preview(t, body({ transactionDate: '2035-01-03' }));
  // Refused by the RolesGuard (permission-only route, GENERIC.FORBIDDEN) or by
  // the service re-check (FINANCE.BULK_NOT_PERMITTED); either is a 403.
  violation('EXPLICIT_PERMISSION', r.status === 403 && ['GENERIC.FORBIDDEN', 'FINANCE.BULK_NOT_PERMITTED'].includes(codeOf(r)), `System Admin without grant: preview → ${r.status} ${codeOf(r)}`);
  await withPerm(P.adminRole.id, 'finance:bulk-create', true, async () => {
    const p = await preview(t, body({ transactionDate: '2035-01-03' }));
    assertOk(p, 'System Admin with the explicit grant');
  });
  const c = await confirm(t, body({ transactionDate: '2035-01-03' }), 'p2.9999999999.' + '0'.repeat(64) + '.' + 'A'.repeat(43));
  violation('EXPLICIT_PERMISSION', c.status === 403, `System Admin without grant: confirm → ${c.status}`);
  violation('NOTHING_WRITTEN', (await recordsOf([P.E1, P.E2], '2035-01-03')).length === 0, 'records were written');
});

// ── REV-075 ────────────────────────────────────────────────────────────────
function requestHash(actorId, tenantId, b) {
  return createHash('sha256').update(JSON.stringify({
    v: 1, actorId, tenantId, employeeIds: [...b.employeeIds].sort(), transactionType: b.transactionType,
    transactionDate: b.transactionDate, amount: Number(b.amount).toFixed(2), currency: b.currency, description: b.description?.trim() || null,
  })).digest('hex');
}
function signToken(jwt, reqHash, factsHash, exp) {
  const p = jwtPayload(jwt);
  const binding = ['p2', p.sub ?? p.id ?? p.userId, p.tenantId, p.sid, p.membershipId ?? '', reqHash, factsHash, String(exp)].join('|');
  const sig = createHmac('sha256', readEnvFile().SECFIX_FINANCE_PREVIEW_SECRET).update(binding).digest('base64url');
  return `p2.${exp}.${factsHash}.${sig}`;
}

secTest('P7A-REV075-TOKEN-01', { area: 'finance', sec: ['REV-075'], title: 'forged, tampered, expired, cross-request and cross-actor preview tokens are refused at confirmation and write nothing; a valid token commits' }, async () => {
  await seed();
  await withPerm(P.financeRole.id, 'finance:bulk-create', true, async () => {
    await withPerm(P.adminRole.id, 'finance:bulk-create', true, async () => {
      const t = await FIN();
      const b = body({ transactionDate: '2035-03-04' });
      const p = payloadOf(await preview(t, b));
      need(p?.previewToken, 'no preview token');
      const [, exp, facts, sig] = p.previewToken.split('.');
      const flip = sig[0] === 'A' ? 'B' : 'A';
      const cases = {
        tampered_signature: [t, b, `p2.${exp}.${facts}.${flip}${sig.slice(1)}`, 'FINANCE.BULK_PREVIEW_INVALID'],
        tampered_facts: [t, b, `p2.${exp}.${'f'.repeat(64)}.${sig}`, 'FINANCE.BULK_PREVIEW_INVALID'],
        extended_expiry: [t, b, `p2.${Number(exp) + 3600_000}.${facts}.${sig}`, 'FINANCE.BULK_PREVIEW_INVALID'],
        cross_request: [t, { ...b, amount: '10.01' }, p.previewToken, 'FINANCE.BULK_PREVIEW_INVALID'],
        cross_actor: [await ADMIN(), b, p.previewToken, 'FINANCE.BULK_PREVIEW_INVALID'],
      };
      for (const [k, [tok, bb, pt, code]] of Object.entries(cases)) {
        const r = await confirm(tok, bb, pt);
        violation('TOKEN_BOUND', r.status === 409 && codeOf(r) === code, `${k}: HTTP ${r.status} ${codeOf(r)}`);
      }
      const forgedFormat = await confirm(t, b, 'a'.repeat(64));
      violation('TOKEN_BOUND', forgedFormat.status === 400, `a Phase-6-style unsigned token: HTTP ${forgedFormat.status}`);
      // A correctly signed token whose expiry has passed (signed with the test-only secret).
      const reqHash = requestHash(ids.U_A_FINANCE, ids.T_A, b);
      const expired = signToken(t, reqHash, facts, Date.now() - 1000);
      const e = await confirm(t, b, expired);
      violation('TOKEN_EXPIRES', e.status === 409 && codeOf(e) === 'FINANCE.BULK_PREVIEW_EXPIRED', `expired token: HTTP ${e.status} ${codeOf(e)}`);
      violation('NOTHING_WRITTEN', (await recordsOf([P.E1, P.E2], '2035-03-04')).length === 0, 'a refused confirmation wrote records');
      // The test's own token construction matches the server (positive control for the expiry case).
      const fresh = signToken(t, reqHash, facts, Date.now() + 60_000);
      assertOk(await confirm(t, b, fresh), 'a correctly bound, unexpired token commits');
      violation('COMMITTED', (await recordsOf([P.E1, P.E2], '2035-03-04')).length === 2, 'the valid confirmation did not write both records');
    });
  });
});

secTest('P7A-REV075-DISABLED-TYPE-01', { area: 'finance', sec: ['REV-075'], title: 'a disabled configured transaction type is refused and never returns through the built-in default list, even when every type is disabled' }, async () => {
  await seed();
  const types = await q(`SELECT id, name, "isActive" FROM finance_transaction_types ORDER BY name`);
  need(types.length > 0, 'fixture: the transaction type catalog is empty');
  await withPerm(P.financeRole.id, 'finance:bulk-create', true, async () => {
    const t = await FIN();
    try {
      await q(`UPDATE finance_transaction_types SET "isActive" = false WHERE name = 'Cash Advance'`);
      const one1 = await preview(t, body({ transactionDate: '2035-03-05' }));
      violation('DISABLED_TYPE_REFUSED', one1.status === 400 && codeOf(one1) === 'FINANCE.BULK_TYPE_INVALID', `one disabled type: HTTP ${one1.status} ${codeOf(one1)}`);
      await q(`UPDATE finance_transaction_types SET "isActive" = false`);
      const all = await preview(t, body({ transactionDate: '2035-03-05' }));
      violation('NO_DEFAULT_FALLBACK', all.status === 400 && codeOf(all) === 'FINANCE.BULK_TYPE_INVALID', `every type disabled: HTTP ${all.status} ${codeOf(all)}`);
      const consts = payloadOf(await api('GET', '/finance/constants', { token: t }));
      const offered = consts?.transactionTypes ?? consts?.TRANSACTION_TYPES ?? [];
      violation('NO_DEFAULT_FALLBACK', Array.isArray(offered) && !offered.map((x) => x?.name ?? x).includes('Cash Advance'), 'GET /finance/constants offers a disabled type', { offered });
    } finally {
      for (const ty of types) await q(`UPDATE finance_transaction_types SET "isActive" = $2 WHERE id = $1`, [ty.id, ty.isActive]);
    }
  });
});

// ── REV-077 ────────────────────────────────────────────────────────────────
secTest('P7A-REV077-ROLE-CHANGE-01', { area: 'finance', sec: ['REV-077', 'BD-07'], title: 'a role change committed while the bulk confirmation waits inside its transaction refuses it (AUTH.CAPABILITY_REVOKED) and writes nothing' }, async () => {
  await seed();
  await withPerm(P.financeRole.id, 'finance:bulk-create', true, async () => {
    const t = await FIN();
    const b = body({ transactionDate: '2035-03-06' });
    const p = payloadOf(await preview(t, b));
    need(p?.previewToken, 'no preview token');
    const orig = await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids.U_A_FINANCE]);
    const hold = await txClient();
    let pending;
    try {
      await hold.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [ids.U_A_FINANCE]);
      pending = confirm(t, b, p.previewToken);
      need(await hold.waitForWaiter(), 'the confirmation never waited on the user row');
      await hold.query(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids.U_A_FINANCE, P.readOnlyRole.id]);
      await hold.commit();
      const r = await pending;
      violation('ROLE_REVALIDATED_IN_TX', r.status === 403 && codeOf(r) === 'AUTH.CAPABILITY_REVOKED', `confirmation after a role change: HTTP ${r.status} ${codeOf(r)}`);
      violation('NOTHING_WRITTEN', (await recordsOf([P.E1, P.E2], '2035-03-06')).length === 0, 'records were written by a revoked role');
    } finally {
      await hold.rollback();
      if (pending) await pending.catch(() => {});
      await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids.U_A_FINANCE, orig.roleId]);
    }
  });
});

// ── REV-072 ────────────────────────────────────────────────────────────────
secTest('P7A-REV072-LOCKS-01', { area: 'finance', sec: ['REV-072', 'BD-41-C'], title: 'a status change without a deduction date, deleting a record whose deduction month is locked, and a recycle-bin restore into a locked month are refused; open months still work' }, async () => {
  await seed();
  const admin = await ADMIN();
  const t = await FIN();
  // r1 in 2035-05 (to be locked); r2 in 2035-04 with a deduction in 2035-05; r3 deleted, in 2035-05.
  const r1 = payloadOf(await createRec(t, P.E3, '2035-05-03')).id;
  const r2 = payloadOf(await createRec(t, P.E3, '2035-04-03')).id;
  assertOk(await api('POST', `/finance/${r2}/deductions`, { token: t, body: { amount: 10, deductionDate: '2035-05-20' } }), 'deduction in 2035-05 (open)');
  const r3 = payloadOf(await createRec(t, P.E3, '2035-05-04')).id;
  assertOk(await api('DELETE', `/finance/${r3}`, { token: t }), 'soft-delete r3 while open');
  need(r1 && r2 && r3, 'records not created');
  const lk = await lockApi(admin, { year: 2035, month: 5, employeeId: P.E3 });
  assertOk(lk, 'employee lock 2035-05');
  const lockId = payloadOf(lk)?.id;
  try {
    const status = await api('PATCH', `/finance/${r1}/status`, { token: t, body: { status: 'PARTIAL' } });
    violation('STATUS_LOCKED', locked(status), `status change of a locked-month record without a deduction date: HTTP ${status.status} ${codeOf(status)}`);
    const del = await api('DELETE', `/finance/${r2}`, { token: t });
    violation('DELETE_CHECKS_DEDUCTION_MONTHS', locked(del), `delete of an open-month record with a locked-month deduction: HTTP ${del.status} ${codeOf(del)}`);
    const restore = await api('POST', `/recycle-bin/FINANCIAL_RECORD/${r3}/restore`, { token: admin, body: {} });
    violation('RESTORE_LOCKED', locked(restore), `recycle-bin restore into a locked month: HTTP ${restore.status} ${codeOf(restore)}`);
    const rows = await q(`SELECT id, status, "deletedAt" FROM financial_records WHERE id = ANY($1::text[])`, [[r1, r2, r3]]);
    const by = Object.fromEntries(rows.map((x) => [x.id, x]));
    violation('NOTHING_WRITTEN', by[r1].status === 'PENDING' && !by[r2].deletedAt && !!by[r3].deletedAt, 'a refused change was saved', { rows });
    const bad = await api('PATCH', `/finance/${r2}`, { token: t, body: { transactionDate: '2035-02-31' } });
    violation('INVALID_DATE_REFUSED', bad.status === 400, `an impossible date: HTTP ${bad.status}`);
    assertOk(await api('PATCH', `/finance/${r2}`, { token: t, body: { notes: 'P7A open month' } }), 'positive control: editing r2 without moving its date checks only its own open month (2035-04)');
  } finally {
    if (lockId) await unlockApi(admin, lockId);
  }
  assertOk(await api('POST', `/recycle-bin/FINANCIAL_RECORD/${r3}/restore`, { token: admin, body: {} }), 'restore once unlocked');
});

// ── REV-073 ────────────────────────────────────────────────────────────────
secTest('P7A-REV073-DEDUCTION-CONCURRENT-01', { area: 'finance', sec: ['REV-073'], title: 'concurrent deductions are serialised: the sum never exceeds the disbursed amount and the aggregates match the rows exactly' }, async () => {
  await seed();
  const t = await FIN();
  const rec = payloadOf(await createRec(t, P.E4, '2035-06-03', 100)).id;
  need(rec, 'record not created');
  const rs = await Promise.all(Array.from({ length: 6 }, () => api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: 30, deductionDate: '2035-06-20' } })));
  const ok = rs.filter((r) => r.status === 200 || r.status === 201).length;
  const refused = rs.filter((r) => r.status === 400 && codeOf(r) === 'FINANCE.DEDUCTION_EXCEEDS_DISBURSED').length;
  const agg = await one(`SELECT r."deductionAmount"::text a, r.status, (SELECT COALESCE(SUM(d.amount), 0)::text FROM financial_record_deductions d WHERE d."financialRecordId" = r.id) s,
                                (SELECT count(*)::int FROM financial_record_deductions d WHERE d."financialRecordId" = r.id) n FROM financial_records r WHERE r.id = $1`, [rec]);
  violation('NO_OVER_DEDUCTION', ok === 3 && refused === 3 && agg.n === 3 && agg.s === '90.00', `6 × 30 against 100: ${ok} accepted, ${refused} refused`, { agg, statuses: rs.map((r) => `${r.status} ${codeOf(r)}`) });
  violation('AGGREGATE_CONSISTENT', agg.a === agg.s && agg.status === 'PARTIAL', 'aggregate fields differ from the rows', { agg });
  // Exact decimals: 90.00 + 9.99 + 0.01 = 100.00 → DEDUCTED; a third decimal is refused.
  const third = await api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: '0.001', deductionDate: '2035-06-21' } });
  violation('EXACT_DECIMALS', third.status === 400 && codeOf(third) === 'FINANCE.DEDUCTION_AMOUNT_INVALID', `0.001: HTTP ${third.status} ${codeOf(third)}`);
  assertOk(await api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: 9.99, deductionDate: '2035-06-21' } }), '9.99');
  const last = await api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: 0.01, deductionDate: '2035-06-22' } });
  assertOk(last, '0.01');
  const fin = await one(`SELECT "deductionAmount"::text a, status FROM financial_records WHERE id = $1`, [rec]);
  violation('EXACT_DECIMALS', fin.a === '100.00' && fin.status === 'DEDUCTED', 'the exact full amount did not close the record', { fin });
  // Removing a deduction recomputes exactly from the remaining rows.
  const d = await one(`SELECT id FROM financial_record_deductions WHERE "financialRecordId" = $1 AND amount = 0.01`, [rec]);
  assertOk(await api('DELETE', `/finance/deductions/${d.id}`, { token: t }), 'remove 0.01');
  const after1 = await one(`SELECT "deductionAmount"::text a, status FROM financial_records WHERE id = $1`, [rec]);
  violation('AGGREGATE_CONSISTENT', after1.a === '99.99' && after1.status === 'PARTIAL', 'remove did not recompute exactly', { after1 });
  const audits = (await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1 AND action IN ('FINANCIAL_RECORD_DEDUCTION_ADDED', 'FINANCIAL_RECORD_DEDUCTION_REMOVED')`, [rec])).n;
  violation('AUDITED', audits === 6, `audit entries for 5 additions + 1 removal: ${audits}`);
});

secTest('P7A-REV073-AUDIT-IN-TX-01', { area: 'finance', sec: ['REV-073'], title: 'a failure writing the deduction audit entry rolls the deduction back (audit inside the transaction)' }, async () => {
  await seed();
  const t = await FIN();
  const rec = payloadOf(await createRec(t, P.E5, '2035-07-03', 50)).id;
  need(rec, 'record not created');
  const name = `p7a_fail_audit_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'FINANCIAL_RECORD_DEDUCTION_ADDED' AND NEW."entityId" = '${rec}' THEN RAISE EXCEPTION 'p7a injected audit failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try {
    const r = await api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: 5, deductionDate: '2035-07-20' }, app5xxCode: 'GENERIC.UNEXPECTED' });
    violation('AUDIT_IN_TX', r.status >= 400, `deduction with a failing audit: HTTP ${r.status}`);
  } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
  const n = (await one(`SELECT count(*)::int n FROM financial_record_deductions WHERE "financialRecordId" = $1`, [rec])).n;
  const st = await one(`SELECT "deductionAmount", status FROM financial_records WHERE id = $1`, [rec]);
  violation('AUDIT_IN_TX', n === 0 && st.deductionAmount === null && st.status === 'PENDING', 'the deduction survived its failed audit', { n, st });
});

secTest('P7A-BD45-INVENTORY-01', { area: 'tenancy', sec: ['BD-45'], title: 'the legacy unlinked-account inventory is read-only, lists the tenantless non-platform account as unlinked and the tenantless PlatformAdmin as platform-only, without personal data' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const { join } = await import('node:path');
  const { BACKEND_DIR, dbUrl } = await import('../lib/paths.mjs');
  const { APPROVED_DATABASES } = await import('../lib/safety.mjs');
  const before0 = await one(`SELECT (SELECT count(*) FROM users)::int u, (SELECT count(*) FROM agencies)::int a, (SELECT count(*) FROM tenant_memberships)::int m,
                                    (SELECT max("updatedAt") FROM users)::text uu, (SELECT max("updatedAt") FROM agencies)::text au`);
  const r = spawnSync(process.execPath, [join(BACKEND_DIR, 'scripts', 'security', 'legacy-unlinked-inventory.mjs'), '--json'], {
    cwd: BACKEND_DIR, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, DATABASE_URL: dbUrl(readEnvFile(), APPROVED_DATABASES.main) },
  });
  need(r.status === 0, `inventory failed: ${r.stderr?.slice(0, 300)}`);
  const out = JSON.parse(r.stdout);
  const unlinked = out.users.unlinked.map((x) => x.id);
  const platform = out.users.platformOnly.map((x) => x.id);
  violation('INVENTORY_CLASSES', out.readOnly === true && unlinked.includes(ids.U_NOTENANT_ADMIN) && platform.includes(ids.U_PA_NOTENANT) && !unlinked.includes(ids.U_PA_NOTENANT),
    'inventory classification', { summary: out.summary });
  violation('NO_PERSONAL_DATA', !r.stdout.includes('@') && !/"(email|firstName|lastName|name)"/.test(r.stdout), 'the inventory printed personal data');
  const after0 = await one(`SELECT (SELECT count(*) FROM users)::int u, (SELECT count(*) FROM agencies)::int a, (SELECT count(*) FROM tenant_memberships)::int m,
                                   (SELECT max("updatedAt") FROM users)::text uu, (SELECT max("updatedAt") FROM agencies)::text au`);
  violation('READ_ONLY', JSON.stringify(before0) === JSON.stringify(after0), 'the inventory changed data', { before0, after0 });
});
