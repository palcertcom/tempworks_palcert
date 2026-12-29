// Phase 6 Package E — TW-026 bulk non-attendance financial transactions
// (BD-39, BD-40, BD-41-C, BD-42) and the payroll-lock policy on individual
// financial mutations (BD-41-C).
//
//   - Independent permission finance:bulk-create (finance:create never
//     implies it), re-resolved per request and inside the transaction.
//   - Server preview with exact decimals; confirmation revalidates every
//     material fact (stale preview refused), runs in ONE transaction (batch,
//     records, per-record audit, aggregate audit), is idempotent per
//     (actor, key) and bound to the request hash.
//   - Employee and tenant payroll locks (the employee's authoritative
//     tenant) refuse bulk and individual financial writes of a locked month;
//     a foreign tenant's lock never does.
//
// Synthetic employees and months (2034) that no other file uses. Synthetic
// amounts only.
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, txClient } from '../lib/db.mjs';
import { p2id, employee, applicant, codeOf } from '../lib/phase2.mjs';

const FIN = () => tokenFor('U_A_FINANCE');     // Finance role: finance:create, NOT finance:bulk-create (granted below for the file)
const HR = () => tokenFor('U_A_HR');           // HR Manager: individual finance writes through its role, no bulk authority
const ADMIN = () => tokenFor('U_A_SYSADMIN');  // tenant administrator of tenant A (BD-01)
const BADMIN = () => tokenFor('U_B_SYSADMIN');

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, tenant, lastName, extra = {}) => employee(`P6F_${label}`, { tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Bulkfin', lastName, ...extra });
    for (const [k, t, n] of [
      ['A1', 'A', 'Alderbank'], ['A2', 'A', 'Birchmoor'], ['A3', 'A', 'Copperfold'], ['A4', 'A', 'Dunmere'], ['A5', 'A', 'Elmstead'],
      ['A6', 'A', 'Fernwick'], ['A7', 'A', 'Gorseby'], ['A8', 'A', 'Hollinsby'], ['B1', 'B', 'Ivydale'],
    ]) P[k] = await mk(k, t, n);
    P.ADEL = await mk('ADEL', 'A', 'Juniperlow', { deleted: true });
    P.APP = await applicant('P6F_APP', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Bulkfin', lastName: 'Kestrelby' });
    P.perm = await one(`SELECT id FROM permissions WHERE name = 'finance:bulk-create'`);
    P.financeRole = await one(`SELECT id FROM roles WHERE name = 'Finance'`);
    return P;
  })();
  return seeded;
}
const grant = () => q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [P.financeRole.id, P.perm.id]);
const revoke = () => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [P.financeRole.id, P.perm.id]);
before(async () => { await seed(); await grant(); });
after(async () => { if (P.perm) await revoke(); await closeDb(); });

const body = (o = {}) => ({ employeeIds: [P.A1, P.A2, P.A3], transactionType: 'Cash Advance', transactionDate: '2034-01-15', amount: '33.33', currency: 'EUR', ...o });
const preview = (token, b) => api('POST', '/finance/bulk/preview', { token, body: b });
const confirm = (token, b, previewToken, key = `p6f-${randomUUID()}`, extra = {}) =>
  api('POST', '/finance/bulk', { token, body: { ...b, previewToken, idempotencyKey: key }, ...extra });
async function previewOk(token, b) {
  const r = await preview(token, b);
  assertOk(r, 'bulk preview');
  return payloadOf(r);
}
const recordsOf = (employeeIds, date) => q(`SELECT id, "entityId", "companyDisbursedAmount"::text a, currency, "transactionType", "batchId", "tenantId", status, "createdById"
  FROM financial_records WHERE "entityId" = ANY($1::text[]) AND "transactionDate" = $2::date AND "deletedAt" IS NULL ORDER BY "entityId"`, [employeeIds, date]);
const batchesOfKey = (key) => q(`SELECT * FROM financial_batches WHERE "idempotencyKey" = $1`, [key]);
const lockApi = (token, b) => api('POST', '/attendance/locked-periods', { token, body: b });
const unlockApi = (token, id) => api('DELETE', `/attendance/locked-periods/${id}`, { token });
const locked = (r, scope) => r.status === 400 && codeOf(r) === 'FINANCE.PERIOD_LOCKED' && (!scope || r.body?.params?.scope === scope);

// ── preview and decimal arithmetic ─────────────────────────────────────────
secTest('P6-BULK-PREVIEW-01', { area: 'finance', sec: ['TW-026', 'BD-40'], title: 'the server preview shows tenant, employees, type, date, amount, currency, eligible count and an exact decimal total, and writes nothing' }, async () => {
  const p = await previewOk(await FIN(), body());
  violation('PREVIEW_FACTS', p.tenant?.id === ids.T_A && p.employeeCount === 3 && p.eligibleCount === 3 && p.canConfirm === true
    && p.transactionType === 'Cash Advance' && p.transactionDate === '2034-01-15' && p.currency === 'EUR' && p.amount === '33.33'
    && p.employees.map((e) => e.id).sort().join() === [P.A1, P.A2, P.A3].sort().join() && /^p2\.\d{10,16}\.[0-9a-f]{64}\.[A-Za-z0-9_-]{43}$/.test(p.previewToken),
  'preview facts', { p: { ...p, employees: p.employees?.length } });
  violation('EXACT_DECIMAL_TOTAL', p.totalAmount === '99.99', `3 × 33.33 = ${p.totalAmount}`);
  const dime = await previewOk(await FIN(), body({ amount: '0.10' }));
  violation('EXACT_DECIMAL_TOTAL', dime.totalAmount === '0.30', `3 × 0.10 = ${dime.totalAmount} (floating point would give 0.30000000000000004)`);
  const big = await previewOk(await FIN(), body({ amount: '99999999.99' }));
  violation('EXACT_DECIMAL_TOTAL', big.totalAmount === '299999999.97', `3 × 99999999.99 = ${big.totalAmount}`);
  violation('PREVIEW_WRITES_NOTHING', (await recordsOf([P.A1, P.A2, P.A3], '2034-01-15')).length === 0, 'a preview wrote financial records');
  const clientTotal = await preview(await FIN(), { ...body(), totalAmount: '1.00' });
  violation('CLIENT_TOTAL_IGNORED', clientTotal.status === 400 || payloadOf(clientTotal)?.totalAmount === '99.99', `a client total is never trusted (HTTP ${clientTotal.status})`);
});

// ── successful batch, traceability, audit, no notification fan-out ─────────
secTest('P6-BULK-COMMIT-01', { area: 'finance', sec: ['TW-026', 'BD-40', 'BD-42'], title: 'a confirmed batch commits one record per employee with the batch identity, per-record and aggregate audit, and no per-employee notification' }, async () => {
  const t = await FIN();
  const b = body({ transactionDate: '2034-01-16', amount: '12.34', description: 'P6F synthetic advance' });
  const p = await previewOk(t, b);
  const notif0 = (await one(`SELECT count(*)::int n FROM notifications WHERE "relatedEntityId" = ANY($1::text[])`, [[P.A1, P.A2, P.A3]])).n;
  const key = `p6f-commit-${randomUUID()}`;
  const r = await confirm(t, b, p.previewToken, key);
  assertOk(r, 'confirm');
  const res = payloadOf(r);
  const recs = await recordsOf([P.A1, P.A2, P.A3], '2034-01-16');
  const [batch] = await batchesOfKey(key);
  need(batch, 'no batch row');
  violation('ONE_RECORD_PER_EMPLOYEE', recs.length === 3 && recs.every((x) => x.batchId === batch.id && x.a === '12.34' && x.currency === 'EUR' && x.transactionType === 'Cash Advance'
    && x.tenantId === ids.T_A && x.status === 'PENDING' && x.createdById === ids.U_A_FINANCE), 'records', { recs });
  violation('BATCH_IDENTITY', batch.tenantId === ids.T_A && batch.actorId === ids.U_A_FINANCE && batch.employeeCount === 3 && String(batch.totalAmount) === '37.02'
    && String(batch.amountPerEmployee) === '12.34' && batch.currency === 'EUR' && /^[0-9a-f]{64}$/.test(batch.requestHash), 'batch row', { batch });
  violation('RESULT_VISIBLE', res?.replayed === false && res?.batch?.id === batch.id && res?.batch?.totalAmount === '37.02' && res?.records?.length === 3, 'confirm result', { res });
  const recAudit = await q(`SELECT "entityId", changes, "tenantId", "userId" FROM audit_logs WHERE action = 'FINANCIAL_RECORD_CREATED' AND "entityId" = ANY($1::text[])`, [recs.map((x) => x.id)]);
  violation('PER_RECORD_AUDIT', recAudit.length === 3 && recAudit.every((a) => a.changes?.batchId === batch.id && a.tenantId === ids.T_A && a.userId === ids.U_A_FINANCE), 'per-record audit', { recAudit });
  const agg = await one(`SELECT changes, "tenantId", "userId" FROM audit_logs WHERE action = 'FINANCIAL_BATCH_COMMITTED' AND "entityId" = $1`, [batch.id]);
  const c = agg?.changes ?? {};
  violation('AGGREGATE_AUDIT', agg && agg.tenantId === ids.T_A && agg.userId === ids.U_A_FINANCE && c.batchId === batch.id && c.actorId === ids.U_A_FINANCE && c.tenantId === ids.T_A
    && c.transactionType === 'Cash Advance' && c.transactionDate === '2034-01-16' && c.currency === 'EUR' && c.amountPerEmployee === '12.34'
    && c.employeeCount === 3 && c.totalAmount === '37.02' && c.outcome === 'COMMITTED' && c.committedAt && [...c.employeeIds].sort().join() === [P.A1, P.A2, P.A3].sort().join(),
  'aggregate audit', { c });
  // Individually traceable: each record answers its own detail and history, and the batch view lists it.
  const one1 = await api('GET', `/finance/${recs[0].id}`, { token: t });
  violation('RECORD_TRACEABLE', one1.status === 200 && payloadOf(one1)?.batchId === batch.id, `GET /finance/:id → ${one1.status}`);
  const hist = await api('GET', `/finance/${recs[0].id}/history`, { token: t });
  violation('RECORD_TRACEABLE', hist.status === 200 && JSON.stringify(payloadOf(hist)).includes(batch.id), 'the record history names the batch');
  const view = await api('GET', `/finance/bulk/${batch.id}`, { token: t });
  violation('RECORD_TRACEABLE', view.status === 200 && payloadOf(view)?.records?.length === 3, `GET /finance/bulk/:id → ${view.status}`);
  const foreignView = await api('GET', `/finance/bulk/${batch.id}`, { token: await BADMIN() });
  violation('NO_FOREIGN_DATA', foreignView.status === 404, `another tenant reads the batch: ${foreignView.status}`);
  const foreignAudit = await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = ANY($1::text[]) AND "tenantId" IS DISTINCT FROM $2`, [[batch.id, ...recs.map((x) => x.id)], ids.T_A]);
  violation('AUDIT_TENANT_SCOPED', foreignAudit.n === 0, 'a batch audit row is stamped with another tenant (or none)');
  await new Promise((res) => setTimeout(res, 800)); // a fire-and-forget fan-out would have landed by now
  const notif1 = (await one(`SELECT count(*)::int n FROM notifications WHERE "relatedEntityId" = ANY($1::text[])`, [[P.A1, P.A2, P.A3]])).n;
  violation('NO_PER_EMPLOYEE_NOTIFICATIONS', notif1 === notif0, `the bulk batch created ${notif1 - notif0} notification(s) about the employees`);
});

// ── permission ─────────────────────────────────────────────────────────────
secTest('P6-BULK-PERMISSION-01', { area: 'finance', sec: ['TW-026', 'BD-42', 'E2'], title: 'finance:bulk-create is independent: finance:create does not imply it; an explicit grant allows it; its removal refuses preview and confirmation at once' }, async () => {
  const hr = await HR();
  // Phase 7A (BD-07, approved 2026-12-05): POST /finance lists HR Manager in
  // @Roles AND requires finance:create; the built-in HR Manager set does not
  // hold finance:create, so this file grants it explicitly (fixture step,
  // restored below) to keep the positive control: finance:create held, no
  // bulk permission → individual create allowed, bulk refused.
  const hrRole = await one(`SELECT id FROM roles WHERE name = 'HR Manager'`);
  const hadCreate = (await one(`SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = 'finance:create'`, [hrRole.id])).n === 1;
  if (!hadCreate) await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = 'finance:create' ON CONFLICT DO NOTHING`, [hrRole.id]);
  try {
    const indiv = await api('POST', '/finance', { token: hr, body: { entityType: 'EMPLOYEE', entityId: P.A4, transactionDate: '2034-02-03', transactionType: 'Cash Advance', companyDisbursedAmount: 5, currency: 'EUR' } });
    assertOk(indiv, 'positive control: the HR Manager with finance:create creates an individual record');
    const hrPrev = await preview(hr, body({ transactionDate: '2034-02-04' }));
    violation('BULK_REQUIRES_OWN_PERMISSION', hrPrev.status === 403, `HR Manager (finance:create, no bulk permission): preview HTTP ${hrPrev.status}`);
    const hrConf = await confirm(hr, body({ transactionDate: '2034-02-04' }), 'p2.9999999999.' + '0'.repeat(64) + '.' + 'A'.repeat(43));
    violation('BULK_REQUIRES_OWN_PERMISSION', hrConf.status === 403, `HR Manager confirm HTTP ${hrConf.status}`);
  } finally {
    if (!hadCreate) await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = 'finance:create')`, [hrRole.id]);
  }

  const t = await FIN();
  const b = body({ transactionDate: '2034-02-05' });
  const p = await previewOk(t, b); // granted to the Finance role for this file
  await revoke();
  try {
    const p2 = await preview(t, b);
    violation('REVOCATION_IMMEDIATE', p2.status === 403 && codeOf(p2) !== null, `preview after removal: HTTP ${p2.status} ${codeOf(p2)}`);
    const c2 = await confirm(t, b, p.previewToken);
    violation('REVOCATION_IMMEDIATE', c2.status === 403, `confirm of an earlier preview after removal: HTTP ${c2.status}`);
    const own = await api('POST', '/finance', { token: t, body: { entityType: 'EMPLOYEE', entityId: P.A4, transactionDate: '2034-02-06', transactionType: 'Cash Advance', companyDisbursedAmount: 5, currency: 'EUR' } });
    assertOk(own, 'the Finance user keeps its individual finance:create');
  } finally {
    await grant();
  }
  violation('NOTHING_WRITTEN', (await recordsOf([P.A1, P.A2, P.A3], '2034-02-04')).length === 0 && (await recordsOf([P.A1, P.A2, P.A3], '2034-02-05')).length === 0, 'a refused bulk wrote records');
  const again = await confirm(t, b, (await previewOk(t, b)).previewToken);
  assertOk(again, 'the same user once the permission is granted again');
});

// ── selection, tenant, input validation ───────────────────────────────────
secTest('P6-BULK-SELECTION-01', { area: 'finance', sec: ['TW-026', 'E3'], title: 'foreign, mixed-tenant, deleted, unknown and duplicate employees and an ambiguous target tenant are refused before any write' }, async () => {
  const t = await FIN();
  const cases = {
    foreign: [body({ employeeIds: [P.B1] }), 404, 'FINANCE.BULK_EMPLOYEES_NOT_FOUND'],
    mixed_tenant: [body({ employeeIds: [P.A1, P.B1] }), 404, 'FINANCE.BULK_EMPLOYEES_NOT_FOUND'],
    deleted: [body({ employeeIds: [P.A1, P.ADEL] }), 404, 'FINANCE.BULK_EMPLOYEES_NOT_FOUND'],
    unknown: [body({ employeeIds: [P.A1, randomUUID()] }), 404, 'FINANCE.BULK_EMPLOYEES_NOT_FOUND'],
    applicant_id: [body({ employeeIds: [P.APP] }), 404, 'FINANCE.BULK_EMPLOYEES_NOT_FOUND'],
    duplicate: [body({ employeeIds: [P.A1, P.A2, P.A1] }), 400, 'FINANCE.BULK_DUPLICATE_EMPLOYEES'],
    // A body tenantId is never authority: a tenant the caller may not select
    // is refused by the BD-05 selection check (403), as on every finance route.
    other_tenant_named: [body({ tenantId: ids.T_B }), 403, 'TENANT.SELECTION_NOT_AUTHORIZED'],
    unknown_tenant_named: [body({ tenantId: randomUUID() }), 403, 'TENANT.SELECTION_NOT_AUTHORIZED'],
  };
  for (const [k, [b, status, code]] of Object.entries(cases)) {
    const r = await preview(t, { ...b, transactionDate: '2034-02-10' });
    violation('SELECTION_VALIDATED', r.status === status && codeOf(r) === code, `${k} preview: HTTP ${r.status} ${codeOf(r)}`);
    const c = await confirm(t, { ...b, transactionDate: '2034-02-10' }, 'b'.repeat(64));
    violation('SELECTION_VALIDATED', c.status >= 400 && c.status < 500, `${k} confirm: HTTP ${c.status} ${codeOf(c)}`);
  }
  // A platform operator may select any existing tenant, but a bulk mutation
  // still runs in the session tenant only: another tenant named in the body is
  // a mismatch, an unknown one is not found; neither reaches a write.
  const pt = await tokenFor('U_PLATFORM');
  // Phase 7A (REV-074, P7-FINANCE-PERMISSION approved 2026-12-05): the
  // platform operator needs the explicit finance:bulk-create grant like every
  // other actor — without it the preview is refused outright; with it (granted
  // to its role for this check only) the tenant selection is validated.
  const noGrant = await preview(pt, body({ tenantId: ids.T_B, transactionDate: '2034-02-10' }));
  violation('SELECTION_VALIDATED', noGrant.status === 403, `platform operator without finance:bulk-create: HTTP ${noGrant.status} ${codeOf(noGrant)}`);
  const ptRole = await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids.U_PLATFORM]);
  const had = await one(`SELECT count(*)::int n FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [ptRole.roleId, P.perm.id]);
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ptRole.roleId, P.perm.id]);
  try {
    for (const [k, tid, status, code] of [['platform_other_tenant', ids.T_B, 400, 'FINANCE.BULK_TENANT_MISMATCH'], ['platform_unknown_tenant', randomUUID(), 400, 'TENANT.NOT_FOUND']]) {
      const r = await preview(pt, body({ tenantId: tid, transactionDate: '2034-02-10' }));
      violation('SELECTION_VALIDATED', r.status === status && codeOf(r) === code, `${k} preview: HTTP ${r.status} ${codeOf(r)}`);
    }
  } finally {
    if (!had.n) await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [ptRole.roleId, P.perm.id]);
  }
  // The mutation runs in the selected tenant only: an aggregate / foreign selection is refused.
  const agg = await api('POST', '/finance/bulk/preview?tenantScope=all', { token: t, body: body() });
  violation('NO_AGGREGATE_MUTATION', agg.status === 400, `?tenantScope=all on a bulk mutation: HTTP ${agg.status}`);
  const sel = await api('POST', `/finance/bulk/preview?tenantId=${ids.T_B}`, { token: t, body: body() });
  violation('NO_AGGREGATE_MUTATION', sel.status === 400 || sel.status === 403, `?tenantId=<other> on a bulk mutation: HTTP ${sel.status}`);
  const rows = await one(`SELECT count(*)::int n FROM financial_records WHERE "transactionDate" = '2034-02-10'::date`);
  violation('NOTHING_WRITTEN', rows.n === 0, 'a refused selection wrote records');
});

secTest('P6-BULK-VALIDATION-01', { area: 'finance', sec: ['TW-026', 'E4', 'E11'], title: 'invalid transaction type, amount, currency, date and an oversized or empty selection are refused safely before any write' }, async () => {
  const t = await FIN();
  const D = '2034-02-11';
  const cases = {
    type_unknown: [body({ transactionType: 'Bonus (not configured)' }), 'FINANCE.BULK_TYPE_INVALID'],
    amount_zero: [body({ amount: '0' }), 'FINANCE.BULK_AMOUNT_INVALID'],
    amount_zero_decimals: [body({ amount: '0.00' }), 'FINANCE.BULK_AMOUNT_INVALID'],
    amount_negative: [body({ amount: '-5' }), null],
    amount_three_decimals: [body({ amount: '1.234' }), null],
    amount_exponent: [body({ amount: '1e3' }), null],
    amount_number: [body({ amount: 12.5 }), null],
    amount_number_three_decimals: [body({ amount: 12.345 }), null],
    amount_number_exponent: [body({ amount: 1e21 }), null],
    amount_too_large: [body({ amount: '100000000.00' }), null],
    currency_unsupported: [body({ currency: 'XYZ' }), 'FINANCE.BULK_CURRENCY_UNSUPPORTED'],
    currency_lowercase: [body({ currency: 'eur' }), null],
    currency_list: [body({ currency: ['EUR', 'USD'] }), null],
    date_impossible: [body({ transactionDate: '2034-02-30' }), 'FINANCE.BULK_DATE_INVALID'],
    date_malformed: [body({ transactionDate: '11.02.2034' }), null],
    empty: [body({ employeeIds: [] }), null],
    oversized: [body({ employeeIds: Array.from({ length: 201 }, () => randomUUID()) }), 'FINANCE.BULK_TOO_LARGE'],
  };
  for (const [k, [b, code]] of Object.entries(cases)) {
    const bb = { ...b, transactionDate: b.transactionDate === '2034-01-15' ? D : b.transactionDate };
    const r = await preview(t, bb);
    violation('INPUT_VALIDATED', r.status === 400 && (!code || codeOf(r) === code), `${k}: HTTP ${r.status} ${codeOf(r)}`);
    const c = await confirm(t, bb, 'c'.repeat(64));
    violation('INPUT_VALIDATED', c.status === 400, `${k} confirm: HTTP ${c.status} ${codeOf(c)}`);
  }
  const rows = await one(`SELECT count(*)::int n FROM financial_records WHERE "transactionDate" = $1::date`, [D]);
  violation('NOTHING_WRITTEN', rows.n === 0, 'an invalid request wrote records');
});

// ── stale preview ──────────────────────────────────────────────────────────
secTest('P6-BULK-STALE-01', { area: 'finance', sec: ['TW-026', 'E5'], title: 'a confirmation whose amount, employees, type, date or underlying facts changed since the preview is refused (stale) and writes nothing' }, async () => {
  const t = await FIN();
  const D = '2034-02-12';
  const b = body({ employeeIds: [P.A4, P.A5], transactionDate: D, amount: '10.00' });
  const p = await previewOk(t, b);
  const variants = {
    amount: { ...b, amount: '10.01' },
    employees_added: { ...b, employeeIds: [P.A4, P.A5, P.A6] },
    employees_removed: { ...b, employeeIds: [P.A4] },
    type: { ...b, transactionType: 'Visa Fee' },
    date: { ...b, transactionDate: '2034-02-13' },
    currency: { ...b, currency: 'USD' },
    description: { ...b, description: 'changed' },
  };
  // Phase 7A (REV-075, approved 2026-12-05): the preview token is an HMAC bound
  // to the exact request, so a changed request no longer matches its token —
  // FINANCE.BULK_PREVIEW_INVALID (409); a change of the underlying facts with
  // the unchanged request stays FINANCE.BULK_PREVIEW_STALE (409, below). A
  // token that is not a signed preview token at all fails validation (400).
  for (const [k, v] of Object.entries(variants)) {
    const r = await confirm(t, v, p.previewToken);
    violation('STALE_REFUSED', r.status === 409 && codeOf(r) === 'FINANCE.BULK_PREVIEW_INVALID', `${k}: HTTP ${r.status} ${codeOf(r)}`);
  }
  const forged = await confirm(t, b, 'd'.repeat(64));
  violation('STALE_REFUSED', forged.status === 400 || (forged.status === 409 && codeOf(forged) === 'FINANCE.BULK_PREVIEW_INVALID'), `an unrelated token: HTTP ${forged.status} ${codeOf(forged)}`);
  // A fact changes after the preview: one employee is deleted.
  await q(`UPDATE employees SET "deletedAt" = now() WHERE id = $1`, [P.A5]);
  try {
    const r = await confirm(t, b, p.previewToken);
    violation('STALE_REFUSED', r.status === 409 && codeOf(r) === 'FINANCE.BULK_PREVIEW_STALE', `employee deleted after preview: HTTP ${r.status} ${codeOf(r)}`);
  } finally {
    await q(`UPDATE employees SET "deletedAt" = NULL WHERE id = $1`, [P.A5]);
  }
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM financial_records WHERE "transactionDate" IN ('2034-02-12'::date, '2034-02-13'::date)`)).n === 0, 'a stale confirmation wrote records');
  assertOk(await confirm(t, b, p.previewToken), 'the unchanged request with its own preview commits');
});

// ── payroll locks (BD-41-C) ────────────────────────────────────────────────
secTest('P6-BULK-LOCK-EMPLOYEE-01', { area: 'finance', sec: ['TW-026', 'BD-41-C'], title: 'an employee payroll lock of the month: the preview reports it, the confirmation is refused for the whole batch; other months are unaffected' }, async () => {
  const admin = await ADMIN();
  const t = await FIN();
  const lk = await lockApi(admin, { year: 2034, month: 3, employeeId: P.A2 });
  assertOk(lk, 'employee lock 2034-03 for A2');
  const lockId = payloadOf(lk)?.id;
  try {
    const b = body({ employeeIds: [P.A1, P.A2, P.A3], transactionDate: '2034-03-10' });
    const p = await previewOk(t, b);
    const a2 = p.employees.find((e) => e.id === P.A2);
    violation('PREVIEW_SHOWS_LOCK', p.canConfirm === false && p.eligibleCount === 2 && a2?.lock?.scope === 'EMPLOYEE' && p.issues.some((i) => i.code === 'FINANCE.PERIOD_LOCKED' && i.scope === 'EMPLOYEE'),
      'the preview reports the employee lock', { p: { canConfirm: p.canConfirm, eligibleCount: p.eligibleCount, issues: p.issues } });
    const r = await confirm(t, b, p.previewToken);
    violation('EMPLOYEE_LOCK_ENFORCED', locked(r, 'EMPLOYEE'), `confirm: HTTP ${r.status} ${codeOf(r)}`);
    violation('ALL_OR_NOTHING', (await recordsOf([P.A1, P.A2, P.A3], '2034-03-10')).length === 0, 'no record for any employee of a refused batch');
    const other = body({ employeeIds: [P.A1, P.A2, P.A3], transactionDate: '2034-04-10' });
    assertOk(await confirm(t, other, (await previewOk(t, other)).previewToken), 'the next month is writable (positive control)');
  } finally {
    if (lockId) await unlockApi(admin, lockId);
  }
});

secTest('P6-BULK-LOCK-TENANT-01', { area: 'finance', sec: ['TW-026', 'BD-41-C', 'BD-41-B'], title: 'a tenant-wide payroll lock of the employees\' tenant refuses the batch; another tenant\'s lock of the same month does not' }, async () => {
  const admin = await ADMIN();
  const t = await FIN();
  const bl = await lockApi(await BADMIN(), { year: 2034, month: 5 });
  assertOk(bl, 'tenant-B tenant-wide lock 2034-05');
  const bLockId = payloadOf(bl)?.id;
  let aLockId;
  try {
    const b = body({ employeeIds: [P.A4, P.A6], transactionDate: '2034-05-20' });
    const p = await previewOk(t, b);
    violation('FOREIGN_LOCK_IGNORED', p.canConfirm === true && p.issues.length === 0, 'tenant B\'s lock does not affect tenant A\'s employees', { issues: p.issues });
    const al = await lockApi(admin, { year: 2034, month: 5 });
    assertOk(al, 'tenant-A tenant-wide lock 2034-05');
    aLockId = payloadOf(al)?.id;
    const stale = await confirm(t, b, p.previewToken);
    violation('TENANT_LOCK_ENFORCED', stale.status === 409 || locked(stale, 'TENANT'), `confirm of a preview taken before the lock: HTTP ${stale.status} ${codeOf(stale)}`);
    const p2 = await previewOk(t, b);
    violation('PREVIEW_SHOWS_LOCK', p2.canConfirm === false && p2.eligibleCount === 0 && p2.issues.some((i) => i.scope === 'TENANT'), 'the refreshed preview reports the tenant lock', { issues: p2.issues });
    const r = await confirm(t, b, p2.previewToken);
    violation('TENANT_LOCK_ENFORCED', locked(r, 'TENANT'), `confirm: HTTP ${r.status} ${codeOf(r)}`);
    violation('NOTHING_WRITTEN', (await recordsOf([P.A4, P.A6], '2034-05-20')).length === 0, 'a record was written in the locked month');
  } finally {
    if (aLockId) await unlockApi(admin, aLockId);
    if (bLockId) await unlockApi(await BADMIN(), bLockId);
  }
  const b = body({ employeeIds: [P.A4, P.A6], transactionDate: '2034-05-20' });
  assertOk(await confirm(t, b, (await previewOk(t, b)).previewToken), 'after the unlock the batch commits (positive control)');
});

secTest('P6-BULK-LOCK-CONCURRENT-01', { area: 'finance', sec: ['TW-026', 'BD-41-C'], title: 'a payroll lock taken while a batch is confirming is serialised with it: the batch waits for the lock change and is then refused (nothing written)' }, async () => {
  const t = await FIN();
  const b = body({ employeeIds: [P.A7, P.A8], transactionDate: '2034-06-11' });
  const p = await previewOk(t, b);
  // A concurrent employee-lock change: it holds the EXCLUSIVE employee-month key
  // (exactly as AttendanceService.lockPeriod does) and inserts its lock row.
  const c = await txClient();
  let pending;
  try {
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`tw:attendance-lock:${P.A8}:2034-06`]);
    await c.query(`INSERT INTO attendance_locked_periods (id, year, month, "tenantId", "employeeId", "lockedAt") VALUES ($1, 2034, 6, $2, $3, now())`, [p2id('P6F_CONC_LOCK'), ids.T_A, P.A8]);
    pending = confirm(t, b, p.previewToken);
    need(await c.waitForWaiter(), 'the batch did not wait for the payroll-lock key');
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  }
  const r = await pending;
  try {
    violation('SERIALISED_WITH_LOCK', r.status === 409 || locked(r, 'EMPLOYEE'), `the batch after the concurrent lock: HTTP ${r.status} ${codeOf(r)}`);
    violation('NOTHING_WRITTEN', (await recordsOf([P.A7, P.A8], '2034-06-11')).length === 0, 'a record was written into the month locked concurrently');
    const r2 = await confirm(t, b, (await previewOk(t, b)).previewToken);
    violation('EMPLOYEE_LOCK_ENFORCED', locked(r2, 'EMPLOYEE'), `refreshed preview + confirm: HTTP ${r2.status} ${codeOf(r2)}`);
  } finally {
    await q(`DELETE FROM attendance_locked_periods WHERE id = $1`, [p2id('P6F_CONC_LOCK')]);
  }
});

secTest('P6-FIN-LOCK-INDIVIDUAL-01', { area: 'finance', sec: ['BD-41-C', 'E8'], title: 'individual financial create, update (incl. moving the date into a locked month), delete and deductions of an employee are refused in a locked payroll month; applicant records are not payroll-locked' }, async () => {
  const admin = await ADMIN();
  const t = await FIN();
  const create = (entityType, entityId, date) => api('POST', '/finance', { token: t, body: { entityType, entityId, transactionDate: date, transactionType: 'Visa Fee', companyDisbursedAmount: 40, currency: 'EUR' } });
  const inOpen = await create('EMPLOYEE', P.A5, '2034-07-03');
  assertOk(inOpen, 'record in an open month');
  const recOpen = payloadOf(inOpen).id;
  const inLater = await create('EMPLOYEE', P.A5, '2034-08-03');
  assertOk(inLater, 'record in the month that will be locked');
  const recLocked = payloadOf(inLater).id;
  const lk = await lockApi(admin, { year: 2034, month: 8, employeeId: P.A5 });
  assertOk(lk, 'employee lock 2034-08');
  const lockId = payloadOf(lk)?.id;
  let tlockId;
  try {
    const results = {
      create_in_locked: await create('EMPLOYEE', P.A5, '2034-08-20'),
      update_locked_record: await api('PATCH', `/finance/${recLocked}`, { token: t, body: { notes: 'P6F change' } }),
      move_into_locked: await api('PATCH', `/finance/${recOpen}`, { token: t, body: { transactionDate: '2034-08-15' } }),
      move_out_of_locked: await api('PATCH', `/finance/${recLocked}`, { token: t, body: { transactionDate: '2034-07-15' } }),
      delete_locked_record: await api('DELETE', `/finance/${recLocked}`, { token: t }),
      deduction_in_locked: await api('POST', `/finance/${recOpen}/deductions`, { token: t, body: { amount: 5, deductionDate: '2034-08-28' } }),
    };
    for (const [k, r] of Object.entries(results)) violation('EMPLOYEE_LOCK_ENFORCED', locked(r, 'EMPLOYEE'), `${k}: HTTP ${r.status} ${codeOf(r)}`);
    const rows = await q(`SELECT id, "transactionDate"::date::text d, notes, "deletedAt" FROM financial_records WHERE id = ANY($1::text[]) ORDER BY id`, [[recOpen, recLocked]]);
    violation('NOTHING_WRITTEN', rows.every((x) => !x.deletedAt && x.notes !== 'P6F change') && rows.find((x) => x.id === recOpen).d === '2034-07-03' && rows.find((x) => x.id === recLocked).d === '2034-08-03',
      'a locked-month record changed', { rows });
    violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM financial_records WHERE "entityId" = $1 AND "transactionDate" = '2034-08-20'::date`, [P.A5])).n === 0
      && (await one(`SELECT count(*)::int n FROM financial_record_deductions WHERE "financialRecordId" = $1`, [recOpen])).n === 0, 'a locked-month record or deduction was created');
    assertOk(await api('POST', `/finance/${recOpen}/deductions`, { token: t, body: { amount: 5, deductionDate: '2034-07-28' } }), 'a deduction in an open month (positive control)');
    assertOk(await create('APPLICANT', P.APP, '2034-08-20'), 'an applicant record in the same month (no payroll) is not payroll-locked');
    assertOk(await create('EMPLOYEE', P.A6, '2034-08-20'), 'another employee of the tenant is not locked');
    // Tenant-wide lock of the same tenant, another month.
    const tl = await lockApi(admin, { year: 2034, month: 9 });
    assertOk(tl, 'tenant-A lock 2034-09');
    tlockId = payloadOf(tl)?.id;
    const tr = await create('EMPLOYEE', P.A6, '2034-09-02');
    violation('TENANT_LOCK_ENFORCED', locked(tr, 'TENANT'), `create under the tenant lock: HTTP ${tr.status} ${codeOf(tr)}`);
    const foreign = await api('POST', '/finance', { token: await BADMIN(), body: { entityType: 'EMPLOYEE', entityId: P.B1, transactionDate: '2034-09-02', transactionType: 'Visa Fee', companyDisbursedAmount: 40, currency: 'EUR' } });
    assertOk(foreign, 'tenant A\'s lock does not affect a tenant-B employee');
  } finally {
    if (tlockId) await unlockApi(admin, tlockId);
    if (lockId) await unlockApi(admin, lockId);
  }
  assertOk(await api('PATCH', `/finance/${recLocked}`, { token: t, body: { notes: 'P6F after unlock' } }), 'after the unlock the record can be changed');
});

// ── atomicity ──────────────────────────────────────────────────────────────
const auditCount = async (emps, date) => (await one(`SELECT count(*)::int n FROM audit_logs
  WHERE (action = 'FINANCIAL_RECORD_CREATED' AND changes->>'entityId' = ANY($1::text[]))
     OR (action = 'FINANCIAL_BATCH_COMMITTED' AND changes->>'transactionDate' = $2)`, [emps, date])).n;

async function withFailingTrigger(table, condition, fn) {
  const name = `p6f_fail_${table.replace(/[^a-z]/g, '')}_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF ${condition} THEN RAISE EXCEPTION 'p6f injected failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try { return await fn(); } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON ${table}`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}

secTest('P6-BULK-ROLLBACK-01', { area: 'finance', sec: ['TW-026', 'BD-40', 'E6'], title: 'a failure on one record rolls the whole batch back (no batch, no record, no audit), and the same key can then be retried' }, async () => {
  const t = await FIN();
  const D = '2034-10-07';
  const b = body({ employeeIds: [P.A1, P.A2, P.A3], transactionDate: D, amount: '7.00' });
  const p = await previewOk(t, b);
  const key = `p6f-rollback-${randomUUID()}`;
  const audit0 = await auditCount([P.A1, P.A2, P.A3], D);
  const r = await withFailingTrigger('financial_records', `NEW."entityId" = '${P.A3}' AND NEW."transactionDate" = '${D}'::date`,
    () => confirm(t, b, p.previewToken, key, { app5xxCode: 'GENERIC.UNEXPECTED' }));
  violation('FAILURE_REPORTED', r.status >= 500, `injected failure: HTTP ${r.status}`);
  violation('COMPLETE_ROLLBACK', (await recordsOf([P.A1, P.A2, P.A3], D)).length === 0 && (await batchesOfKey(key)).length === 0
    && (await auditCount([P.A1, P.A2, P.A3], D)) === audit0,
  'records, batch identity and audit entries all rolled back');
  const retry = await confirm(t, b, p.previewToken, key);
  assertOk(retry, 'the rolled-back key is retried successfully');
  violation('RETRY_NOT_CONSUMED', payloadOf(retry)?.replayed === false && (await recordsOf([P.A1, P.A2, P.A3], D)).length === 3, 'the retry committed the batch');
});

secTest('P6-BULK-AUDIT-FAIL-01', { area: 'finance', sec: ['TW-026', 'BD-42', 'E9'], title: 'a failure writing the aggregate batch audit rolls the whole batch back: no records and no successful-operation audit entry' }, async () => {
  const t = await FIN();
  const D = '2034-10-08';
  const b = body({ employeeIds: [P.A4, P.A5], transactionDate: D, amount: '8.00' });
  const p = await previewOk(t, b);
  const key = `p6f-auditfail-${randomUUID()}`;
  const audit0 = await auditCount([P.A4, P.A5], D);
  const r = await withFailingTrigger('audit_logs', `NEW.action = 'FINANCIAL_BATCH_COMMITTED'`, () => confirm(t, b, p.previewToken, key, { app5xxCode: 'GENERIC.UNEXPECTED' }));
  violation('FAILURE_REPORTED', r.status >= 500, `audit failure: HTTP ${r.status}`);
  violation('AUDIT_FAILURE_ROLLS_BACK', (await recordsOf([P.A4, P.A5], D)).length === 0 && (await batchesOfKey(key)).length === 0
    && (await auditCount([P.A4, P.A5], D)) === audit0,
  'no record, no batch, no per-record or batch audit entry');
});

// ── idempotency ────────────────────────────────────────────────────────────
secTest('P6-BULK-IDEMPOTENCY-01', { area: 'finance', sec: ['TW-026', 'E7'], title: 'a retried submission returns the committed batch without new records; the same key with a different payload is refused' }, async () => {
  const t = await FIN();
  const D = '2034-11-04';
  const b = body({ employeeIds: [P.A6, P.A7], transactionDate: D, amount: '15.50' });
  const p = await previewOk(t, b);
  const key = `p6f-idem-${randomUUID()}`;
  const first = await confirm(t, b, p.previewToken, key);
  assertOk(first, 'first submission');
  const second = await confirm(t, b, p.previewToken, key);
  assertOk(second, 'retried submission');
  violation('NO_DUPLICATE_BATCH', payloadOf(second)?.replayed === true && payloadOf(second)?.batch?.id === payloadOf(first)?.batch?.id
    && (await recordsOf([P.A6, P.A7], D)).length === 2 && (await batchesOfKey(key)).length === 1, 'the retry returns the same batch and writes nothing');
  const other = body({ employeeIds: [P.A6, P.A7], transactionDate: D, amount: '15.51' });
  const reused = await confirm(t, other, (await previewOk(t, other)).previewToken, key);
  violation('KEY_BOUND_TO_PAYLOAD', reused.status === 409 && codeOf(reused) === 'FINANCE.IDEMPOTENCY_KEY_REUSED', `same key, other amount: HTTP ${reused.status} ${codeOf(reused)}`);
  const otherSet = body({ employeeIds: [P.A6], transactionDate: D, amount: '15.50' });
  const reused2 = await confirm(t, otherSet, (await previewOk(t, otherSet)).previewToken, key);
  violation('KEY_BOUND_TO_PAYLOAD', reused2.status === 409 && codeOf(reused2) === 'FINANCE.IDEMPOTENCY_KEY_REUSED', `same key, other employees: HTTP ${reused2.status}`);
  violation('NO_DUPLICATE_BATCH', (await recordsOf([P.A6, P.A7], D)).length === 2, 'a refused reuse wrote records');
});

secTest('P6-BULK-IDEMPOTENCY-CONCURRENT-01', { area: 'finance', sec: ['TW-026', 'E7'], title: 'concurrent identical submissions commit at most one batch; every response names that batch' }, async () => {
  const t = await FIN();
  const D = '2034-11-05';
  const b = body({ employeeIds: [P.A1, P.A8], transactionDate: D, amount: '3.03' });
  const p = await previewOk(t, b);
  const key = `p6f-conc-${randomUUID()}`;
  const rs = await Promise.all(Array.from({ length: 6 }, () => confirm(t, b, p.previewToken, key)));
  for (const r of rs) assertOk(r, 'concurrent submission');
  const batchIds = new Set(rs.map((r) => payloadOf(r)?.batch?.id));
  violation('ONE_BATCH', batchIds.size === 1 && (await batchesOfKey(key)).length === 1 && (await recordsOf([P.A1, P.A8], D)).length === 2
    && rs.filter((r) => payloadOf(r)?.replayed === false).length === 1, 'exactly one committed batch', { replayed: rs.map((r) => payloadOf(r)?.replayed) });
});
