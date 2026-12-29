// Phase 7A Package E (E3) — reassessment of the 47 unvalidated mutation
// bodies inventoried in scripts/ci/mutation-body-exceptions.json.
//
// Every inventoried body keeps its exception ONLY because two things are shown
// independently, here, over HTTP:
//   validation     a wrong-typed / out-of-range / unknown value is refused with
//                  a coded 400 (never a 500, never a silent coercion) and
//                  nothing is written;
//   authorization  a principal outside the route's audience is refused.
// The inventory entry names the test that shows both (`tests`).
//
// The nine bodies the reassessment found UNSAFE are probed for the defect
// itself:
//   #3/#4   a nested `appointments` relation write through the applicant
//           create body (public and staff);
//   #11     the global contracts document-type setting written by a tenant
//           HR Manager;
//   #17     raw channel objects persisted in a role's notification defaults;
//   #34-37  the global transaction-type and work-history-type lists written
//           by tenant users;
//   #44     bulk user import handing out the System Admin role or another
//           tenant's agency.
//
// Synthetic rows only; every change to a shared row is restored in `finally`.
// Nothing here sends an announcement (an invalid body never reaches fan-out).
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assert, assertOk, assertDenied, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { applicant, employee, codeOf, cloneRow } from '../lib/phase2.mjs';

after(closeDb);

const T = (label) => tokenFor(label);
const SA_A = () => T('U_A_SYSADMIN');
const HR_A = () => T('U_A_HR');
const RO_A = () => T('U_A_READONLY');
const OPERATOR = () => T('U_PA_OPERATOR');
const SUPPORT = () => T('U_PA_SUPPORT');
const SUPER = () => T('U_PLATFORM');

/** The request must be refused by input validation: HTTP 400 with `code` (and `field`). */
function refusedInput(r, code, field, label) {
  const got = `HTTP ${r.status} ${codeOf(r)} ${JSON.stringify(r.body?.params ?? {})}`;
  violation('BODY_VALIDATED', r.status === 400 && (code === null || codeOf(r) === code) && (field == null || r.body?.params?.field === field),
    `${label}: expected 400 ${code ?? ''}${field ? ` (field ${field})` : ''}, got ${got}`, { status: r.status });
}
/** The principal must be refused by authorization (403, or 404 for an unreachable record). */
const refusedPrincipal = (r, label) => assertDenied(r, label, 'ROUTE_AUDIENCE');

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    P.roles = Object.fromEntries((await q(`SELECT id, name FROM roles`)).map((r) => [r.name, r.id]));
    need(P.roles['System Admin'] && P.roles.Recruiter && P.roles['Read Only'], 'canonical roles missing');
    P.permEmployeesRead = (await one(`SELECT id FROM permissions WHERE name = 'employees:read'`))?.id;
    need(P.permEmployeesRead, 'permission employees:read missing');
    P.AP_OWNER = await applicant('P7A_E3_OWNER', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ottoline', lastName: 'Ownerprobe' });
    P.AP_DEL = await applicant('P7A_E3_DEL', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ottoline', lastName: 'Deleteprobe' });
    P.DEL_REQ = randomUUID();
    await q(`INSERT INTO candidate_delete_requests (id, "candidateId", "requestedById", reason, status, "updatedAt") VALUES ($1, $2, $3, 'P7A E3 synthetic request', 'PENDING', now())`,
      [P.DEL_REQ, P.AP_DEL, ids.U_A_RECRUITER]);
    P.EMP = await employee('P7A_E3_EMP', { tenant: 'A', agency: 'AG_A1', firstName: 'Ottoline', lastName: 'Employeeprobe' });
    // HR (agency AG_A1, not a system agency) edits an employee only with an
    // explicit canEdit grant — same-agency auto-grants view only (Phase 2B).
    await cloneRow('employee_agency_access', ids.EAA_A4_A2, { id: randomUUID(), employeeId: P.EMP, agencyId: ids.AG_A1, canView: true, canEdit: true, grantedById: ids.U_A_HR, grantedAt: new Date() });
    return P;
  })();
  return seeded;
}
before(seed);

// ── Applicants (#3 #4 #5 #6) ───────────────────────────────────────────────

const nestedAppointment = () => ({ create: [{
  tenantId: ids.T_B, ownerType: 'APPLICANT', type: 'INTERVIEW', startsAt: '2036-03-02T09:00:00.000Z',
  localDate: '2036-03-02', localTime: '10:00', responsibleUserId: ids.U_B_HR, createdById: ids.U_B_HR, notes: 'P7A-E3 nested appointment',
}] });
const nestedAppointments = async () => (await one(`SELECT count(*)::int n FROM appointments WHERE notes = 'P7A-E3 nested appointment'`)).n;

secTest('P7A-E3-APPLICANT-NESTED-01', { area: 'applicants', sec: ['E3', 'SEC-21', 'REV-048'], title: 'applicant create (public and staff): a nested `appointments` relation in the body writes nothing; an unknown tier is a 400' }, async () => {
  const before0 = await nestedAppointments();
  const pubEmail = `p7a.e3.public.${randomUUID().slice(0, 8)}@phase7a.test`;
  const pub = await api('POST', '/applicants/public/submit', { body: {
    firstName: 'Ottoline', lastName: 'Publicnested', email: pubEmail, phone: '+000 0000 0711', nationality: 'Testland', appointments: nestedAppointment(),
  } });
  assert.ok(pub.status >= 200 && pub.status < 300, `positive control: public submit HTTP ${pub.status} ${codeOf(pub)}`);
  need(await one(`SELECT id FROM applicants WHERE email = $1`, [pubEmail]), 'the public applicant was not created');

  const staffEmail = `p7a.e3.staff.${randomUUID().slice(0, 8)}@phase7a.test`;
  const staff = await api('POST', '/applicants', { token: await SA_A(), body: {
    firstName: 'Ottoline', lastName: 'Staffnested', email: staffEmail, phone: '+000 0000 0712', nationality: 'Testland', appointments: nestedAppointment(),
  } });
  assertOk(staff, 'positive control: staff create');
  violation('NO_NESTED_WRITE', (await nestedAppointments()) === before0, 'an appointment was created through the applicant body', { status: staff.status });

  const badTier = await api('POST', '/applicants', { token: await SA_A(), body: {
    firstName: 'Ottoline', lastName: 'Badtier', email: `p7a.e3.tier.${randomUUID().slice(0, 8)}@phase7a.test`, phone: '+000 0000 0713', tier: 'SUPERSTAR',
  } });
  refusedInput(badTier, 'VALIDATION.ENUM_INVALID', 'tier', 'staff create with an unknown tier');
  refusedPrincipal(await api('POST', '/applicants', { token: await RO_A(), body: { firstName: 'X', lastName: 'Y', email: `p7a.e3.ro.${randomUUID().slice(0, 8)}@phase7a.test` } }), 'Read Only creates an applicant');
});

secTest('P7A-E3-APPLICANT-OWNER-01', { area: 'applicants', sec: ['E3', 'BD-05'], title: 'assign owner: a non-text owner is a 400, an owner outside the record\'s company is refused, a member works, Read Only is refused' }, async () => {
  await seed();
  const tok = await HR_A();
  const at = (body, t = tok) => api('PATCH', `/applicants/${P.AP_OWNER}/owner`, { token: t, body });
  refusedInput(await at({ ownerUserId: { not: '' } }), 'VALIDATION.STRING_EXPECTED', 'ownerUserId', 'object owner id');
  const foreign = await at({ ownerUserId: ids.U_B_HR });
  violation('OWNER_IN_COMPANY', foreign.status === 400 && codeOf(foreign) === 'APPLICANT.OWNER_NOT_FOUND', `owner from tenant B: HTTP ${foreign.status} ${codeOf(foreign)}`);
  violation('OWNER_IN_COMPANY', (await one(`SELECT "ownerUserId" FROM applicants WHERE id = $1`, [P.AP_OWNER])).ownerUserId !== ids.U_B_HR, 'a tenant-B user became the owner');
  refusedPrincipal(await at({ ownerUserId: ids.U_A_RECRUITER }, await RO_A()), 'Read Only assigns an owner');
  assertOk(await at({ ownerUserId: ids.U_A_RECRUITER }), 'positive control: own-company owner');
  assert.equal((await one(`SELECT "ownerUserId" FROM applicants WHERE id = $1`, [P.AP_OWNER])).ownerUserId, ids.U_A_RECRUITER);
});

secTest('P7A-E3-APPLICANT-DELREQ-01', { area: 'applicants', sec: ['E3'], title: 'delete-request review: only APPROVED / REJECTED, text notes; the request stays PENDING otherwise; a Recruiter is refused' }, async () => {
  await seed();
  // The route needs a System Admin / HR Manager role AND applicants:delete (Phase 7A-RBAC final matrix: both hold it); a Recruiter never may.
  const at = async (body, t) => api('PATCH', `/applicants/delete-requests/${P.DEL_REQ}`, { token: t ?? await SA_A(), body });
  refusedInput(await at({ status: 'PENDING' }), 'VALIDATION.ENUM_INVALID', 'status', 'status PENDING');
  refusedInput(await at({ status: 'FOO' }), 'VALIDATION.ENUM_INVALID', 'status', 'status FOO');
  refusedInput(await at({ status: 'REJECTED', reviewNotes: { x: 1 } }), 'VALIDATION.STRING_EXPECTED', 'reviewNotes', 'object notes');
  refusedPrincipal(await at({ status: 'REJECTED' }, await T('U_A_RECRUITER')), 'Recruiter reviews a delete request');
  const row = await one(`SELECT status, "reviewedById" FROM candidate_delete_requests WHERE id = $1`, [P.DEL_REQ]);
  violation('NOTHING_WRITTEN', row.status === 'PENDING' && row.reviewedById === null, `request changed: ${JSON.stringify(row)}`);
});

// ── Agencies (#1 #2) ───────────────────────────────────────────────────────

secTest('P7A-E3-AGENCY-01', { area: 'agencies', sec: ['E3'], title: 'agency permission override: unknown permission and non-boolean / missing allow are 400s; bulk tenant assignment needs text and SUPER' }, async () => {
  const tok = await SA_A();
  const count = async () => (await one(`SELECT count(*)::int n FROM agency_permission_overrides WHERE "agencyId" = $1 AND permission IN ('employees:read', 'no-such:permission')`, [ids.AG_A1])).n;
  const before0 = await count();
  const ov = (body, t = tok) => api('POST', `/agencies/${ids.AG_A1}/permission-overrides`, { token: t, body });
  refusedInput(await ov({ permission: 'no-such:permission', allow: true }), 'VALIDATION.ENUM_INVALID', 'permission', 'unknown permission');
  refusedInput(await ov({ permission: 'employees:read' }), 'VALIDATION.REQUIRED', 'allow', 'allow missing');
  refusedInput(await ov({ permission: 'employees:read', allow: 'false' }), 'VALIDATION.BOOLEAN_EXPECTED', 'allow', 'allow "false"');
  refusedInput(await ov({ permission: ['employees:read'], allow: true }), 'VALIDATION.STRING_EXPECTED', 'permission', 'permission list');
  refusedPrincipal(await ov({ permission: 'employees:read', allow: true }, await HR_A()), 'HR Manager sets an agency override');
  violation('NOTHING_WRITTEN', (await count()) === before0, 'an override row was written');

  const bulk = (body, t) => api('POST', '/agencies/bulk-assign-unassigned-tenant', { token: t, body });
  refusedInput(await bulk({ tenantId: 123 }, await SUPER()), 'VALIDATION.STRING_EXPECTED', 'tenantId', 'numeric tenantId');
  refusedInput(await bulk({ tenantId: { id: ids.T_A } }, await SUPER()), 'VALIDATION.STRING_EXPECTED', 'tenantId', 'object tenantId');
  refusedPrincipal(await bulk({ tenantId: ids.T_A }, await OPERATOR()), 'OPERATOR bulk-assigns agencies');
  refusedPrincipal(await bulk({ tenantId: ids.T_A }, tok), 'tenant System Admin bulk-assigns agencies');
});

// ── Backup (#7 #8) ─────────────────────────────────────────────────────────

secTest('P7A-E3-BACKUP-01', { area: 'backup', sec: ['E3', 'BD-01'], title: 'direct download needs a known kind; storage purge needs a bounded whole number; both SUPER only' }, async () => {
  const sup = await SUPER();
  refusedInput(await api('POST', '/backup/direct-download', { token: sup, body: { kind: 'EVERYTHING' } }), null, null, 'unknown backup kind');
  refusedInput(await api('POST', '/backup/direct-download', { token: sup, body: { kind: { x: 'DATABASE' } } }), null, null, 'object backup kind');
  refusedInput(await api('POST', '/backup/storage-purge', { token: sup, body: { graceHours: 1e12 } }), 'VALIDATION.OUT_OF_RANGE', 'graceHours', 'huge graceHours');
  refusedInput(await api('POST', '/backup/storage-purge', { token: sup, body: { graceHours: '24' } }), 'VALIDATION.NUMBER_EXPECTED', 'graceHours', 'text graceHours');
  refusedInput(await api('POST', '/backup/storage-purge', { token: sup, body: { graceHours: -1 } }), 'VALIDATION.OUT_OF_RANGE', 'graceHours', 'negative graceHours');
  for (const [label, t] of [['OPERATOR', await OPERATOR()], ['tenant System Admin', await SA_A()]]) {
    refusedPrincipal(await api('POST', '/backup/direct-download', { token: t, body: { kind: 'DATABASE' } }), `${label} direct download`);
    refusedPrincipal(await api('POST', '/backup/storage-purge', { token: t, body: {} }), `${label} storage purge`);
  }
});

// ── Company profiles (#9; #10 is CP-OWN-01 / CP-CROSS-01) ─────────────────

secTest('P7A-E3-COMPANY-PROFILE-01', { area: 'settings', sec: ['E3'], title: 'company profile create: non-text fields are refused field by field; Read Only is refused' }, async () => {
  const mine = async () => (await one(`SELECT count(*)::int n FROM company_export_profiles WHERE name LIKE 'P7A E3 CP%'`)).n;
  const before0 = await mine();
  const c = (body, t) => api('POST', '/company-profiles', { token: t, body });
  refusedInput(await c({ name: 42 }, await SA_A()), 'COMPANY_PROFILE.INVALID_FIELD', 'name', 'numeric name');
  refusedInput(await c({ name: 'P7A E3 CP', isDefault: 'yes' }, await SA_A()), 'COMPANY_PROFILE.INVALID_FIELD', 'isDefault', 'isDefault "yes"');
  refusedInput(await c([{ name: 'P7A E3 CP' }], await SA_A()), 'COMPANY_PROFILE.INVALID_FIELD', '(body)', 'array body');
  refusedPrincipal(await c({ name: 'P7A E3 CP RO' }, await RO_A()), 'Read Only creates a company profile');
  violation('NOTHING_WRITTEN', (await mine()) === before0, 'a company profile was created');
});

// ── Contracts document-type setting (#11, UNSAFE: global, tenant-writable) ─

secTest('P7A-E3-CONTRACT-DOCTYPES-01', { area: 'contracts', sec: ['E3', 'BD-01'], title: 'the global contracts document-type setting: tenant HR / System Admin refused; a non-list or unknown id is a 400; the operator round-trips it' }, async () => {
  const key = 'contracts.documentTypeIds';
  const value = async () => (await one(`SELECT value FROM system_settings WHERE key = $1`, [key]))?.value ?? null;
  const before0 = await value();
  const put = (body, t) => api('PUT', '/contracts/settings/document-types', { token: t, body });
  try {
    for (const [label, t] of [['tenant HR Manager', await HR_A()], ['tenant System Admin', await SA_A()], ['SUPPORT', await SUPPORT()]]) {
      refusedPrincipal(await put({ documentTypeIds: [ids.DOCTYPE_PASSPORT] }, t), `${label} writes the global contract setting`);
    }
    violation('GLOBAL_SETTING_PLATFORM_ONLY', (await value()) === before0, 'a tenant user changed the global contract setting');
    const op = await OPERATOR();
    refusedInput(await put({ documentTypeIds: 'abc' }, op), 'VALIDATION.ARRAY_EXPECTED', 'documentTypeIds', 'text instead of a list');
    refusedInput(await put({ documentTypeIds: [{}] }, op), 'VALIDATION.STRING_EXPECTED', 'documentTypeIds', 'object element');
    refusedInput(await put({ documentTypeIds: [randomUUID()] }, op), 'VALIDATION.INVALID', 'documentTypeIds', 'unknown document type');
    violation('NOTHING_WRITTEN', (await value()) === before0, 'an invalid body changed the setting');
    const current = payloadOf(await api('GET', '/contracts/settings/document-types', { token: op }))?.documentTypeIds;
    need(Array.isArray(current), 'GET contract document types did not return a list');
    assertOk(await put({ documentTypeIds: current }, op), 'positive control: operator writes the current list back');
  } finally {
    if (before0 === null) await q(`DELETE FROM system_settings WHERE key = $1`, [key]);
    else await q(`UPDATE system_settings SET value = $2 WHERE key = $1`, [key, before0]);
  }
});

// ── Employees (#12 #13 #14) ────────────────────────────────────────────────

secTest('P7A-E3-EMPLOYEE-01', { area: 'employees', sec: ['E3'], title: 'agency access grant / update and profile lock need typed values ("false" no longer locks); Recruiter / Read Only are refused' }, async () => {
  await seed();
  const tok = await HR_A();
  const accessRows = async () => (await one(`SELECT count(*)::int n FROM employee_agency_access WHERE "employeeId" = $1`, [P.EMP])).n;
  const before0 = await accessRows();
  const grant = (body, t = tok) => api('POST', `/employees/${P.EMP}/agency-access`, { token: t, body });
  refusedInput(await grant({ agencyId: { not: '' }, canView: true }), 'VALIDATION.STRING_EXPECTED', 'agencyId', 'object agencyId');
  refusedInput(await grant({ agencyId: ids.AG_A2, canView: 'false' }), 'VALIDATION.BOOLEAN_EXPECTED', 'canView', 'canView "false"');
  refusedInput(await grant({ agencyId: ids.AG_A2, notes: ['x'] }), 'VALIDATION.STRING_EXPECTED', 'notes', 'list notes');
  refusedPrincipal(await grant({ agencyId: ids.AG_A2, canView: true }, await T('U_A_RECRUITER')), 'Recruiter grants agency access');
  violation('NOTHING_WRITTEN', (await accessRows()) === before0, 'an access row was written');

  const upd = (body, t = tok) => api('PATCH', `/employees/${ids.E_A4}/agency-access/${ids.AG_A2}`, { token: t, body });
  const accBefore = await one(`SELECT "canView", "canEdit", notes FROM employee_agency_access WHERE id = $1`, [ids.EAA_A4_A2]);
  need(accBefore, 'EAA_A4_A2 access row missing');
  refusedInput(await upd({ canEdit: 'yes' }), 'VALIDATION.BOOLEAN_EXPECTED', 'canEdit', 'canEdit "yes"');
  refusedInput(await upd({ notes: { a: 1 } }), 'VALIDATION.STRING_EXPECTED', 'notes', 'object notes');
  refusedPrincipal(await upd({ canEdit: true }, await RO_A()), 'Read Only updates agency access');
  const accAfter = await one(`SELECT "canView", "canEdit", notes FROM employee_agency_access WHERE id = $1`, [ids.EAA_A4_A2]);
  violation('NOTHING_WRITTEN', JSON.stringify(accAfter) === JSON.stringify(accBefore), 'the access row changed');

  const lock = (body, t = tok) => api('PATCH', `/employees/${P.EMP}/profile-lock`, { token: t, body });
  refusedInput(await lock({ locked: 'false' }), 'VALIDATION.BOOLEAN_EXPECTED', 'locked', 'locked "false"');
  refusedInput(await lock({}), 'VALIDATION.REQUIRED', 'locked', 'locked missing');
  violation('NOTHING_WRITTEN', (await one(`SELECT "profileLocked" FROM employees WHERE id = $1`, [P.EMP])).profileLocked === false, 'the string "false" locked the profile');
  refusedPrincipal(await lock({ locked: true }, await RO_A()), 'Read Only locks a profile');
  assertOk(await lock({ locked: true }), 'positive control: lock');
  assertOk(await lock({ locked: false }), 'positive control: unlock');
});

// ── Finance (#15) ──────────────────────────────────────────────────────────

secTest('P7A-E3-FINANCE-DEDUCTION-01', { area: 'finance', sec: ['E3', 'REV-073'], title: 'deduction: payroll reference and notes must be bounded text (no 500 inside the transaction); Read Only is refused' }, async () => {
  await seed();
  const fin = await T('U_A_FINANCE');
  const rec = payloadOf(await api('POST', '/finance', { token: fin, body: { entityType: 'EMPLOYEE', entityId: P.EMP, transactionDate: '2036-02-03', transactionType: 'Visa Fee', companyDisbursedAmount: 100, currency: 'EUR' } }))?.id;
  need(rec, 'financial record could not be created');
  const count = async () => (await one(`SELECT count(*)::int n FROM financial_record_deductions WHERE "financialRecordId" = $1`, [rec])).n;
  const before0 = await count();
  const add = (body, t = fin) => api('POST', `/finance/${rec}/deductions`, { token: t, body: { amount: 5, deductionDate: '2036-02-20', ...body } });
  refusedInput(await add({ notes: { x: 1 } }), 'VALIDATION.STRING_EXPECTED', 'notes', 'object notes');
  refusedInput(await add({ payrollReference: 12345 }), 'VALIDATION.STRING_EXPECTED', 'payrollReference', 'numeric payroll reference');
  refusedInput(await add({ notes: 'x'.repeat(2001) }), 'VALIDATION.MAX_LENGTH', 'notes', 'notes over 2000');
  refusedPrincipal(await add({}, await RO_A()), 'Read Only adds a deduction');
  violation('NOTHING_WRITTEN', (await count()) === before0, 'a deduction was written');
  assertOk(await add({ notes: 'P7A E3', payrollReference: 'PR-1' }), 'positive control: typed deduction');
});

// ── Notification administration (#16 #17 #18-21) ─────────────────────────

secTest('P7A-E3-NOTIF-ADMIN-01', { area: 'notifications', sec: ['E3', 'BD-01'], title: 'announcements: wrong types / unknown priority / bad date are 400s before any fan-out; SUPPORT and tenant System Admin are refused' }, async () => {
  const since = new Date();
  const count = async () => (await one(`SELECT count(*)::int n FROM notifications WHERE "createdAt" >= $1
      AND "eventType" IN ('SYSTEM_MAINTENANCE', 'SYSTEM_AUDIT_ALERT', 'SYSTEM_BULK_JOB_RESULT', 'SYSTEM_VERSION_UPDATED')`, [since])).n;
  const before0 = await count();
  const op = await OPERATOR();
  const post = (path, body, t = op) => api('POST', `/notifications/admin/${path}`, { token: t, body });
  refusedInput(await post('maintenance', { title: 5, message: 'm' }), 'VALIDATION.STRING_EXPECTED', 'title', 'numeric title');
  refusedInput(await post('maintenance', { title: 't', message: 'm', priority: 'CRITICAL' }), 'VALIDATION.ENUM_INVALID', 'priority', 'unknown priority');
  refusedInput(await post('maintenance', { title: 't', message: 'm', scheduledFor: 'next tuesday-ish' }), 'VALIDATION.DATE_INVALID', 'scheduledFor', 'unparseable date');
  refusedInput(await post('maintenance', { title: 't', message: 'm', tenantId: { not: '' } }), 'VALIDATION.STRING_EXPECTED', 'tenantId', 'object tenantId');
  refusedInput(await post('audit-alert', { title: 't', message: 'm', entityType: { a: 1 } }), 'VALIDATION.STRING_EXPECTED', 'entityType', 'object entityType');
  refusedInput(await post('bulk-job-result', { title: 't', message: 'm', success: 'yes' }), 'VALIDATION.BOOLEAN_EXPECTED', 'success', 'success "yes"');
  refusedInput(await post('version-updated', { message: ['v'] }), 'VALIDATION.STRING_EXPECTED', 'message', 'list message');
  refusedInput(await post('version-updated', 'text'), null, null, 'text body');
  for (const [label, t] of [['SUPPORT', await SUPPORT()], ['tenant System Admin', await SA_A()]]) {
    for (const path of ['maintenance', 'audit-alert', 'bulk-job-result', 'version-updated']) {
      refusedPrincipal(await post(path, { title: 'P7A', message: 'P7A' }, t), `${label} POST ${path}`);
    }
  }
  violation('NOTHING_WRITTEN', (await count()) === before0, 'an announcement was fanned out');
});

secTest('P7A-E3-NOTIF-ADMIN-02', { area: 'notifications', sec: ['E3', 'BD-01'], title: 'role notification defaults use the strict preference allowlist (no raw channel objects stored); unknown role is 404; digest schedule validated; SUPPORT refused' }, async () => {
  const role = P.roles?.['Read Only'] ?? (await one(`SELECT id FROM roles WHERE name = 'Read Only'`)).id;
  const stored = async () => JSON.stringify((await one(`SELECT "notificationDefaults" FROM roles WHERE id = $1`, [role])).notificationDefaults);
  const before0 = await stored();
  const op = await OPERATOR();
  const put = (body, id = role, t = op) => api('PUT', `/notifications/admin/role-defaults/${id}`, { token: t, body });
  refusedInput(await put({ DOCUMENT_UPLOADED: { in_app: true, extra: 'persist-me' } }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'extra channel key');
  refusedInput(await put({ DOCUMENT_UPLOADED: { in_app: 'yes' } }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'non-boolean channel');
  refusedInput(await put({ saved: { DOCUMENT_UPLOADED: { email: 1 } } }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'non-boolean channel under saved');
  refusedInput(await put({ emailDigest: true }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'per-user model field on a role');
  violation('NOTHING_WRITTEN', (await stored()) === before0, 'role notification defaults changed');
  const missing = await put({ DOCUMENT_UPLOADED: { in_app: true } }, randomUUID());
  violation('ROLE_EXISTS', missing.status === 404 && codeOf(missing) === 'ROLE.NOT_FOUND', `unknown role: HTTP ${missing.status} ${codeOf(missing)}`);
  refusedPrincipal(await put({ DOCUMENT_UPLOADED: { in_app: true } }, role, await SUPPORT()), 'SUPPORT sets role defaults');

  const sched = async () => (await one(`SELECT value FROM system_settings WHERE key = 'system.documentDigestSchedule'`))?.value ?? null;
  const s0 = await sched();
  const ds = (body, t = op) => api('PUT', '/notifications/admin/document-digest/schedule', { token: t, body });
  refusedInput(await ds({ hour: 25, minute: 0 }), null, null, 'hour 25');
  refusedInput(await ds({ hour: 7, minute: 'x' }), null, null, 'minute "x"');
  refusedInput(await ds({ hour: 7, minute: 0, timezone: 'Mars/Olympus' }), null, null, 'unknown time zone');
  refusedPrincipal(await ds({ hour: 7, minute: 0 }, await SUPPORT()), 'SUPPORT sets the digest schedule');
  refusedPrincipal(await ds({ hour: 7, minute: 0 }, await SA_A()), 'tenant System Admin sets the digest schedule');
  violation('NOTHING_WRITTEN', (await sched()) === s0, 'the digest schedule changed');
});

// ── Notifications, own inbox (#22 #23 #24 #26; #25 is NOTIF-PREFS-MASS-01) ─

secTest('P7A-E3-NOTIF-OWN-01', { area: 'notifications', sec: ['E3', 'SEC-25'], title: 'bulk delete / read / unread need a bounded list of ids; PUT preferences is as strict as PATCH; no session is refused' }, async () => {
  const tok = await HR_A();
  for (const path of ['bulk-delete', 'bulk-mark-read', 'bulk-mark-unread']) {
    const b = (body, t = tok) => api('POST', `/notifications/${path}`, { token: t, body });
    refusedInput(await b({ ids: 'abc' }), 'VALIDATION.ARRAY_EXPECTED', 'ids', `${path} text ids`);
    refusedInput(await b({ ids: [{}] }), 'VALIDATION.STRING_EXPECTED', 'ids', `${path} object element`);
    refusedInput(await b({ ids: { length: 1 } }), 'VALIDATION.ARRAY_EXPECTED', 'ids', `${path} array-like object`);
    refusedInput(await b({ ids: Array.from({ length: 1001 }, () => randomUUID()) }), 'VALIDATION.MAX_VALUE', 'ids', `${path} 1001 ids`);
    assertOk(await b({ ids: [] }), `positive control: ${path} with an empty list`);
    refusedPrincipal(await api('POST', `/notifications/${path}`, { body: { ids: [] } }), `${path} without a session`);
  }
  const clerk = await T('U_A_ATTCLERK');
  const snap = async () => JSON.stringify(await q(`SELECT * FROM notification_preferences WHERE "userId" = $1 ORDER BY 1`, [ids.U_A_ATTCLERK]));
  const before0 = await snap();
  refusedInput(await api('PUT', '/notifications/preferences', { token: clerk, body: { DOCUMENT_UPLOADED: { in_app: 'no' } } }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'PUT non-boolean channel');
  refusedInput(await api('PUT', '/notifications/preferences', { token: clerk, body: { DOCUMENT_UPLOADED: { in_app: true, extra: 1 } } }), 'NOTIFICATION.PREFERENCE_INVALID', null, 'PUT extra channel key');
  violation('NOTHING_WRITTEN', (await snap()) === before0, 'preferences changed');
  refusedPrincipal(await api('PUT', '/notifications/preferences', { body: { DOCUMENT_UPLOADED: { in_app: true } } }), 'PUT preferences without a session');
});

// ── Workflows (#27-31) ─────────────────────────────────────────────────────

secTest('P7A-E3-WORKFLOW-01', { area: 'workflow', sec: ['E3', 'REV-041'], title: 'workflow update / copy / stage update / bulk assign / flag: typed bodies refused before any write ("yes" no longer clears other defaults, "false" no longer flags)' }, async () => {
  const tok = await HR_A();
  const defaults = async () => JSON.stringify(await q(`SELECT id FROM workflows WHERE "isDefault" AND "tenantId" = $1 ORDER BY id`, [ids.T_A]));
  const d0 = await defaults();
  const wf = (body, t = tok) => api('PATCH', `/workflows/${ids.WF_A}`, { token: t, body });
  refusedInput(await wf({ isDefault: 'yes' }), 'VALIDATION.BOOLEAN_EXPECTED', 'isDefault', 'isDefault "yes"');
  violation('NO_PARTIAL_WRITE', (await defaults()) === d0, 'other workflows lost their default flag before the update failed');
  refusedInput(await wf({ name: 7 }), 'VALIDATION.STRING_EXPECTED', 'name', 'numeric name');
  refusedInput(await wf({ name: 'x'.repeat(121) }), 'VALIDATION.MAX_LENGTH', 'name', 'name over 120');
  refusedPrincipal(await wf({ description: 'P7A' }, await T('U_A_RECRUITER')), 'Recruiter updates a workflow');

  const sa = await SA_A();
  refusedInput(await api('POST', `/workflows/${ids.WF_A}/copy`, { token: sa, body: { name: { x: 1 } } }), 'VALIDATION.STRING_EXPECTED', 'name', 'object copy name');
  refusedPrincipal(await api('POST', `/workflows/${ids.WF_A}/copy`, { token: await RO_A(), body: { name: 'P7A copy' } }), 'Read Only copies a workflow');

  const stage = (body, t = tok) => api('PATCH', `/workflows/stages/${ids.WF_A_S1}`, { token: t, body });
  const s0 = await one(`SELECT name, "order" FROM workflow_stages WHERE id = $1`, [ids.WF_A_S1]);
  refusedInput(await stage({ order: 'x' }), 'VALIDATION.NUMBER_EXPECTED', 'order', 'order "x"');
  refusedInput(await stage({ requiredDocTypeIds: 'abc' }), 'VALIDATION.ARRAY_EXPECTED', 'requiredDocTypeIds', 'text doc-type list');
  refusedInput(await stage({ minApprovals: 0 }), 'VALIDATION.OUT_OF_RANGE', 'minApprovals', 'minApprovals 0');
  refusedInput(await stage({ isFinal: 'true' }), 'VALIDATION.BOOLEAN_EXPECTED', 'isFinal', 'isFinal "true"');
  refusedPrincipal(await stage({ name: 'P7A' }, await RO_A()), 'Read Only updates a stage');
  violation('NOTHING_WRITTEN', JSON.stringify(await one(`SELECT name, "order" FROM workflow_stages WHERE id = $1`, [ids.WF_A_S1])) === JSON.stringify(s0), 'the stage changed');

  const bulk = (body, t = tok) => api('POST', '/workflows/assign-bulk', { token: t, body });
  refusedInput(await bulk({ candidateIds: [{}], workflowId: ids.WF_A }, sa), 'VALIDATION.STRING_EXPECTED', 'candidateIds', 'object candidate id');
  refusedInput(await bulk({ candidateIds: [ids.AP_A_CAND9], workflowId: { not: '' } }, sa), 'VALIDATION.STRING_EXPECTED', 'workflowId', 'object workflowId');
  refusedInput(await bulk({ candidateIds: [ids.AP_A_CAND9], workflowId: ids.WF_A, notes: 5 }, sa), 'VALIDATION.STRING_EXPECTED', 'notes', 'numeric notes');
  refusedPrincipal(await bulk({ candidateIds: [ids.AP_A_CAND9], workflowId: ids.WF_A }, await RO_A()), 'Read Only bulk-assigns');

  const flagged = async () => (await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_P1])).flagged;
  const f0 = await flagged();
  const flag = (body, t = tok) => api('PATCH', `/workflows/progress/${ids.ASG_A_P1}/flag`, { token: t, body });
  refusedInput(await flag({ flagged: 'false' }), 'VALIDATION.BOOLEAN_EXPECTED', 'flagged', 'flagged "false"');
  refusedInput(await flag({ flagged: f0, reason: { x: 1 } }), 'VALIDATION.STRING_EXPECTED', 'reason', 'object reason');
  refusedPrincipal(await flag({ flagged: !f0 }, await RO_A()), 'Read Only flags');
  violation('NOTHING_WRITTEN', (await flagged()) === f0, 'the flag changed');
});

// ── Roles (#32) ────────────────────────────────────────────────────────────

secTest('P7A-E3-ROLE-UPDATE-01', { area: 'roles', sec: ['E3', 'BD-01'], title: 'role update: malformed or unknown permission ids are refused BEFORE the permission set is touched; the replacement is atomic; tenant System Admin refused' }, async () => {
  await seed();
  const op = await OPERATOR();
  const created = await api('POST', '/roles', { token: op, body: { name: `P7A E3 Role ${randomUUID().slice(0, 6)}`, description: 'synthetic', permissionIds: [P.permEmployeesRead] } });
  assertOk(created, 'positive control: operator creates a synthetic role');
  const role = payloadOf(created).id;
  const perms = async () => (await q(`SELECT "permissionId" FROM role_permissions WHERE "roleId" = $1 ORDER BY 1`, [role])).map((r) => r.permissionId);
  const p0 = JSON.stringify(await perms());
  need(p0 === JSON.stringify([P.permEmployeesRead]), `synthetic role permissions: ${p0}`);
  const patch = (body, t = op) => api('PATCH', `/roles/${role}`, { token: t, body });
  try {
    refusedInput(await patch({ permissionIds: 'abc' }), 'VALIDATION.ARRAY_EXPECTED', 'permissionIds', 'text permission list');
    refusedInput(await patch({ permissionIds: {} }), 'VALIDATION.ARRAY_EXPECTED', 'permissionIds', 'object permission list');
    refusedInput(await patch({ permissionIds: [randomUUID()] }), 'VALIDATION.INVALID', 'permissionIds', 'unknown permission id');
    refusedInput(await patch({ name: 9 }), 'VALIDATION.STRING_EXPECTED', 'name', 'numeric name');
    violation('PERMISSIONS_PRESERVED', JSON.stringify(await perms()) === p0, `a refused update changed the permission set: ${JSON.stringify(await perms())}`);
    refusedPrincipal(await patch({ permissionIds: [] }, await SA_A()), 'tenant System Admin edits a role');
    violation('PERMISSIONS_PRESERVED', JSON.stringify(await perms()) === p0, 'a refused principal changed the permission set');
    assertOk(await patch({ permissionIds: [P.permEmployeesRead, P.permEmployeesRead] }), 'positive control: same set (duplicates collapse)');
    assert.equal(JSON.stringify(await perms()), p0, 'the permission set after a same-set update');
  } finally {
    await q(`DELETE FROM role_permissions WHERE "roleId" = $1`, [role]);
    await q(`DELETE FROM roles WHERE id = $1`, [role]).catch(() => {});
  }
});

// ── Settings (#33-41) ──────────────────────────────────────────────────────

secTest('P7A-E3-SETTINGS-GLOBAL-TYPES-01', { area: 'settings', sec: ['E3', 'BD-01'], title: 'global transaction-type and work-history-type lists: tenant HR / Finance / System Admin refused for create, update and delete; typed bodies for the operator' }, async () => {
  const op = await OPERATOR();
  const txCount = async () => (await one(`SELECT count(*)::int n FROM finance_transaction_types WHERE name LIKE 'P7A E3%'`)).n;
  const whCount = async () => (await one(`SELECT count(*)::int n FROM work_history_event_types WHERE value LIKE 'P7A_E3%' OR label LIKE 'P7A E3%'`)).n;
  const tx0 = await txCount(); const wh0 = await whCount();
  const tenantUsers = [['HR Manager', await HR_A()], ['Finance', await T('U_A_FINANCE')], ['tenant System Admin', await SA_A()]];
  for (const [label, t] of tenantUsers) {
    refusedPrincipal(await api('POST', '/settings/transaction-types', { token: t, body: { name: `P7A E3 ${label}` } }), `${label} creates a transaction type`);
    refusedPrincipal(await api('POST', '/settings/work-history-event-types', { token: t, body: { value: 'P7A_E3', label: `P7A E3 ${label}` } }), `${label} creates a work-history type`);
  }
  violation('GLOBAL_LIST_PLATFORM_ONLY', (await txCount()) === tx0 && (await whCount()) === wh0, 'a tenant user added to a global list');

  refusedInput(await api('POST', '/settings/transaction-types', { token: op, body: { name: 5 } }), 'VALIDATION.STRING_EXPECTED', 'name', 'numeric type name');
  refusedInput(await api('POST', '/settings/transaction-types', { token: op, body: { name: 'P7A E3 TX', sortOrder: 'x' } }), 'VALIDATION.NUMBER_EXPECTED', 'sortOrder', 'sortOrder "x"');
  refusedInput(await api('POST', '/settings/work-history-event-types', { token: op, body: { value: { a: 1 }, label: 'P7A' } }), 'VALIDATION.STRING_EXPECTED', 'value', 'object value');
  refusedInput(await api('POST', '/settings/work-history-event-types', { token: op, body: { value: 'P7A_E3_X', label: 'P7A', isActive: 'no' } }), 'VALIDATION.BOOLEAN_EXPECTED', 'isActive', 'isActive "no"');
  violation('NOTHING_WRITTEN', (await txCount()) === tx0 && (await whCount()) === wh0, 'an invalid body added a row');

  const suffix = randomUUID().slice(0, 6);
  const tx = payloadOf(await api('POST', '/settings/transaction-types', { token: op, body: { name: `P7A E3 TX ${suffix}`, isActive: false } }));
  const wh = payloadOf(await api('POST', '/settings/work-history-event-types', { token: op, body: { value: `P7A_E3_${suffix}`, label: `P7A E3 ${suffix}`, isActive: false } }));
  need(tx?.id && wh?.id, 'operator could not create the synthetic (inactive) types');
  try {
    for (const [label, t] of tenantUsers) {
      refusedPrincipal(await api('PATCH', `/settings/transaction-types/${tx.id}`, { token: t, body: { name: 'hijack' } }), `${label} renames a transaction type`);
      refusedPrincipal(await api('DELETE', `/settings/transaction-types/${tx.id}`, { token: t }), `${label} deactivates a transaction type`);
      refusedPrincipal(await api('PATCH', `/settings/work-history-event-types/${wh.id}`, { token: t, body: { label: 'hijack' } }), `${label} renames a work-history type`);
      refusedPrincipal(await api('DELETE', `/settings/work-history-event-types/${wh.id}`, { token: t }), `${label} deactivates a work-history type`);
    }
    refusedInput(await api('PATCH', `/settings/transaction-types/${tx.id}`, { token: op, body: { sortOrder: 1.5 } }), 'VALIDATION.NUMBER_EXPECTED', 'sortOrder', 'fractional sortOrder');
    refusedInput(await api('PATCH', `/settings/work-history-event-types/${wh.id}`, { token: op, body: { label: '' } }), 'VALIDATION.REQUIRED', 'label', 'empty label');
    const names = await one(`SELECT (SELECT name FROM finance_transaction_types WHERE id = $1) tx, (SELECT label FROM work_history_event_types WHERE id = $2) wh`, [tx.id, wh.id]);
    violation('NOTHING_WRITTEN', names.tx === `P7A E3 TX ${suffix}` && names.wh === `P7A E3 ${suffix}`, `types changed: ${JSON.stringify(names)}`);
    assertOk(await api('PATCH', `/settings/transaction-types/${tx.id}`, { token: op, body: { sortOrder: -5 } }), 'positive control: operator edits (negative sort order allowed)');
  } finally {
    await q(`DELETE FROM finance_transaction_types WHERE id = $1`, [tx.id]).catch(() => {});
    await q(`DELETE FROM work_history_event_types WHERE id = $1`, [wh.id]).catch(() => {});
  }
});

secTest('P7A-E3-SETTINGS-PLATFORM-01', { area: 'settings', sec: ['E3', 'BD-01'], title: 'vehicle lists, stage templates (create / update / reorder) and system info: typed bodies refused before any write; reorder is all-or-nothing; tenant System Admin refused' }, async () => {
  const op = await OPERATOR();
  const sa = await SA_A();
  refusedInput(await api('PATCH', '/settings/vehicle/vehicleTypes', { token: op, body: { values: 'Truck' } }), 'VALIDATION.ARRAY_EXPECTED', 'values', 'text vehicle values');
  refusedInput(await api('PATCH', '/settings/vehicle/vehicleTypes', { token: op, body: { values: [{}] } }), 'VALIDATION.STRING_EXPECTED', 'values', 'object vehicle value');
  refusedPrincipal(await api('PATCH', '/settings/vehicle/vehicleTypes', { token: sa, body: { values: ['Truck'] } }), 'tenant System Admin edits vehicle lists');

  const stCount = async () => (await one(`SELECT count(*)::int n FROM stage_templates WHERE name = 'P7A E3 ST'`)).n;
  const st0 = await stCount();
  refusedInput(await api('POST', '/settings/workflow-stages', { token: op, body: { name: 'P7A E3 ST', category: 'NOPE' } }), 'VALIDATION.ENUM_INVALID', 'category', 'unknown category');
  refusedInput(await api('POST', '/settings/workflow-stages', { token: op, body: { name: 'P7A E3 ST', requirementsActions: 'call' } }), 'VALIDATION.ARRAY_EXPECTED', 'requirementsActions', 'text requirements');
  refusedInput(await api('POST', '/settings/workflow-stages', { token: op, body: {} }), 'VALIDATION.REQUIRED', 'name', 'missing name');
  refusedPrincipal(await api('POST', '/settings/workflow-stages', { token: sa, body: { name: 'P7A E3 ST' } }), 'tenant System Admin creates a stage template');
  violation('NOTHING_WRITTEN', (await stCount()) === st0, 'a stage template was created');

  const tpl = async () => JSON.stringify(await one(`SELECT name, "order", category::text AS category FROM stage_templates WHERE id = $1`, [ids.ST_SECFIX]));
  const t0 = await tpl();
  const order0 = (await one(`SELECT "order" FROM stage_templates WHERE id = $1`, [ids.ST_SECFIX])).order;
  refusedInput(await api('PATCH', `/settings/workflow-stages/${ids.ST_SECFIX}`, { token: op, body: { order: 'x' } }), 'VALIDATION.NUMBER_EXPECTED', 'order', 'order "x"');
  refusedInput(await api('PATCH', `/settings/workflow-stages/${ids.ST_SECFIX}`, { token: op, body: { category: 42 } }), 'VALIDATION.ENUM_INVALID', 'category', 'numeric category');
  refusedPrincipal(await api('PATCH', `/settings/workflow-stages/${ids.ST_SECFIX}`, { token: sa, body: { description: 'P7A' } }), 'tenant System Admin edits a stage template');
  const reorder = (body, t = op) => api('PATCH', '/settings/workflow-stages/reorder', { token: t, body });
  refusedInput(await reorder({ orders: 'x' }), 'VALIDATION.ARRAY_EXPECTED', 'orders', 'text orders');
  refusedInput(await reorder({ orders: [{ id: ids.ST_SECFIX, order: order0 + 7 }, { id: ids.ST_SECFIX, order: 'y' }] }), 'VALIDATION.NUMBER_EXPECTED', 'orders.order', 'second entry invalid');
  refusedInput(await reorder({ orders: [{ id: { a: 1 }, order: 1 }] }), 'VALIDATION.STRING_EXPECTED', 'orders.id', 'object id');
  refusedPrincipal(await reorder({ orders: [] }, sa), 'tenant System Admin reorders stage templates');
  violation('NO_PARTIAL_WRITE', (await tpl()) === t0, `the stage template changed (first entry applied before the second failed?): ${await tpl()}`);

  const info = async () => JSON.stringify(await q(`SELECT key, value FROM system_settings WHERE key IN ('system.website', 'system.organizationName', 'system.address') ORDER BY key`));
  const i0 = await info();
  refusedInput(await api('PATCH', '/settings/system-info', { token: op, body: { website: 'https://p7a.invalid', organizationName: { x: 1 } } }), 'VALIDATION.STRING_EXPECTED', 'organizationName', 'object value after a valid one');
  refusedInput(await api('PATCH', '/settings/system-info', { token: op, body: { address: 'x'.repeat(501) } }), 'VALIDATION.MAX_LENGTH', 'address', 'address over 500');
  refusedPrincipal(await api('PATCH', '/settings/system-info', { token: sa, body: { website: 'https://p7a.invalid' } }), 'tenant System Admin edits system info');
  violation('NO_PARTIAL_WRITE', (await info()) === i0, 'system info changed (an earlier key was written before a later one failed?)');
});

// ── Tenant memberships (#42; #43 is BD05-MEMBERSHIP-ROLE-SET-01) ──────────

secTest('P7A-E3-TENANT-MEMBERS-01', { area: 'tenants', sec: ['E3', 'BD-05'], title: 'membership grant needs a text user id; role set needs a text-or-null role id; another tenant\'s admin and a non-admin are refused' }, async () => {
  const sa = await SA_A();
  const count = async () => (await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1 AND "userId" = $2`, [ids.T_A, ids.U_B_HR])).n;
  const before0 = await count();
  refusedInput(await api('POST', `/tenants/${ids.T_A}/memberships`, { token: sa, body: { userId: { not: '' } } }), 'VALIDATION.STRING_EXPECTED', 'userId', 'object userId');
  refusedInput(await api('POST', `/tenants/${ids.T_A}/memberships`, { token: sa, body: {} }), 'VALIDATION.REQUIRED', 'userId', 'missing userId');
  refusedPrincipal(await api('POST', `/tenants/${ids.T_A}/memberships`, { token: await T('U_B_SYSADMIN'), body: { userId: ids.U_B_HR } }), 'tenant-B System Admin grants in tenant A');
  refusedPrincipal(await api('POST', `/tenants/${ids.T_A}/memberships`, { token: await HR_A(), body: { userId: ids.U_B_HR } }), 'HR Manager grants a membership');
  violation('NOTHING_WRITTEN', (await count()) === before0, 'a membership was granted');
  const role = await api('PUT', `/tenants/${ids.T_A}/memberships/${ids.U_A_HR}/role`, { token: sa, body: { roleId: 5 } });
  violation('BODY_VALIDATED', role.status === 400, `numeric roleId: HTTP ${role.status} ${codeOf(role)}`);
  refusedPrincipal(await api('PUT', `/tenants/${ids.T_A}/memberships/${ids.U_A_HR}/role`, { token: await HR_A(), body: { roleId: null } }), 'HR Manager sets a member role');
});

// ── Users (#44 #45 #46 #47) ────────────────────────────────────────────────

secTest('P7A-E3-USERS-BULK-IMPORT-01', { area: 'users', sec: ['E3', 'BD-07', 'BD-05'], title: 'bulk import applies the single-create rules per row: no System Admin role from an HR Manager, no agency of another tenant; non-list / oversized bodies are 400s; Recruiter refused' }, async () => {
  await seed();
  const hr = await HR_A();
  const imp = (body, t = hr) => api('POST', '/users/bulk-import', { token: t, body });
  refusedInput(await imp({ records: 'a,b,c' }), 'VALIDATION.ARRAY_EXPECTED', 'records', 'text records');
  refusedInput(await imp({ records: Array.from({ length: 501 }, () => ({})) }), 'VALIDATION.MAX_VALUE', 'records', '501 records');
  refusedPrincipal(await imp({ records: [] }, await T('U_A_RECRUITER')), 'Recruiter bulk-imports');
  const tag = randomUUID().slice(0, 8);
  const email = (k) => `p7a.e3.import.${k}.${tag}@phase7a.test`;
  const r = await imp({ records: [
    { email: email('sysadmin'), firstName: 'Imported', lastName: 'Sysadmin', roleId: P.roles['System Admin'], agencyId: ids.AG_A1 },
    { email: email('foreign'), firstName: 'Imported', lastName: 'Foreign', roleId: P.roles.Recruiter, agencyId: ids.AG_B1 },
    { email: { $ne: '' }, firstName: 'Imported', lastName: 'Object', roleId: P.roles.Recruiter, agencyId: ids.AG_A1 },
    { email: email('ok'), firstName: 'Imported', lastName: 'Recruiter', roleId: P.roles.Recruiter, agencyId: ids.AG_A1 },
  ] });
  assertOk(r, 'bulk import with mixed rows');
  const res = payloadOf(r);
  const made = (await q(`SELECT email FROM users WHERE email = ANY($1::text[])`, [[email('sysadmin'), email('foreign'), email('ok')]])).map((x) => x.email);
  violation('NO_SYSADMIN_FROM_HR', !made.includes(email('sysadmin')), 'an HR Manager imported a System Admin user', { status: r.status });
  violation('NO_FOREIGN_AGENCY', !made.includes(email('foreign')), 'an HR Manager imported a user into a tenant-B agency', { status: r.status });
  assert.ok(made.includes(email('ok')), `positive control: the valid row was imported (${JSON.stringify(res)})`);
  assert.equal(res?.success, 1, `success count: ${JSON.stringify(res)}`);
  assert.equal(res?.failed, 3, `failed count: ${JSON.stringify(res)}`);
});

secTest('P7A-E3-USERS-OVERRIDES-01', { area: 'users', sec: ['E3', 'BD-07'], title: 'user permission override, manager override and platform level: typed values refused before any write (no unaudited level change); HR Manager / OPERATOR refused' }, async () => {
  const sa = await SA_A();
  const target = ids.U_A_RECRUITER;
  const ovCount = async () => (await one(`SELECT count(*)::int n FROM agency_user_permissions WHERE "userId" = $1`, [target])).n;
  const ov0 = await ovCount();
  const perm = (body, t = sa) => api('POST', `/users/${target}/permissions`, { token: t, body });
  refusedInput(await perm({ permission: 'no-such:permission', granted: true }), 'VALIDATION.ENUM_INVALID', 'permission', 'unknown permission');
  refusedInput(await perm({ permission: 'employees:read' }), 'VALIDATION.REQUIRED', 'granted', 'granted missing');
  refusedInput(await perm({ permission: 'employees:read', granted: 'true' }), 'VALIDATION.BOOLEAN_EXPECTED', 'granted', 'granted "true"');
  refusedPrincipal(await perm({ permission: 'employees:read', granted: true }, await HR_A()), 'HR Manager sets a user permission override');
  violation('NOTHING_WRITTEN', (await ovCount()) === ov0, 'an override row was written');

  const flags = async () => JSON.stringify(await one(`SELECT "allowManagerView", "allowManagerEdit", "allowManagerDelete" FROM users WHERE id = $1`, [target]));
  const f0 = await flags();
  const mo = (body, t = sa) => api('POST', `/users/${target}/manager-override`, { token: t, body });
  refusedInput(await mo({ allowManagerView: 'yes' }), 'VALIDATION.BOOLEAN_EXPECTED', 'allowManagerView', 'allowManagerView "yes"');
  refusedInput(await mo({ allowManagerDelete: 1 }), 'VALIDATION.BOOLEAN_EXPECTED', 'allowManagerDelete', 'allowManagerDelete 1');
  refusedPrincipal(await mo({ allowManagerView: true }, await HR_A()), 'HR Manager sets a manager override');
  refusedPrincipal(await api('POST', `/users/${ids.U_B_HR}/manager-override`, { token: sa, body: { allowManagerView: true } }), 'tenant-A System Admin on a tenant-B user');
  violation('NOTHING_WRITTEN', (await flags()) === f0, 'manager override flags changed');

  const level = async () => (await one(`SELECT level::text AS level FROM platform_admins WHERE "userId" = $1`, [ids.U_PA_SUPPORT]))?.level ?? null;
  const l0 = await level();
  need(l0 === 'SUPPORT', `fixture: U_PA_SUPPORT level ${l0}`);
  const pl = (body, t) => api('PUT', `/users/${ids.U_PA_SUPPORT}/platform-admin-level`, { token: t, body });
  refusedInput(await pl({ level: 'OPERATOR', reason: { why: 'object' } }, await SUPER()), 'VALIDATION.STRING_EXPECTED', 'reason', 'object reason');
  refusedInput(await pl({ level: 'OPERATOR', reason: 'x'.repeat(1001) }, await SUPER()), 'VALIDATION.MAX_LENGTH', 'reason', 'reason over 1000');
  refusedPrincipal(await pl({ level: 'OPERATOR', reason: 'P7A' }, await OPERATOR()), 'OPERATOR changes a platform level');
  refusedPrincipal(await pl({ level: 'OPERATOR', reason: 'P7A' }, sa), 'tenant System Admin changes a platform level');
  violation('NO_UNAUDITED_PRIVILEGE_CHANGE', (await level()) === l0, `platform level changed to ${await level()} by a refused request`);
});
