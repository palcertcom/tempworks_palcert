// Phase 2 Package E — isolation hardening.
//   REV-045 reports: a row whose stored tenant conflicts with the tenant of
//           what owns it is excluded (primary and joined tables, default
//           engine; the tenant-safe runtime is checked at SQL level).
//   REV-047 HTTP isolation for finance, fleet / vehicles, workshops,
//           maintenance and job ads: own-tenant positive controls, foreign
//           rows invisible and immutable, and a tenantless (non-platform)
//           session never gets access through an empty predicate. The public
//           job board keeps working.
// REV-046 (notification subject resolution) is a component test in
// selftest/notification-subject.selftest.mjs.
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { secTest, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { api, ids, tokenFor, login, payloadOf } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { BACKEND_DIR } from '../lib/paths.mjs';

after(closeDb);
const raw = (r) => JSON.stringify(r.body ?? '');
const A = () => tokenFor('U_A_SYSADMIN');
const B = () => tokenFor('U_B_SYSADMIN');
async function noTenant() {
  const l = await login('U_NOTENANT_ADMIN');
  return l.accessToken ?? null; // a refused login is itself fail-closed
}

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    for (const t of ['A', 'B']) {
      const tenantId = ids[`T_${t}`];
      const ws = randomUUID();
      await q(`INSERT INTO workshops (id, name, "tenantId", "updatedAt") VALUES ($1, $2, $3, now())`, [ws, `P2E WORKSHOP ${t}`, tenantId]);
      P[`WS_${t}`] = ws;
      const mr = randomUUID();
      await q(`INSERT INTO maintenance_records (id, "vehicleId", "tenantId", "updatedAt", description) VALUES ($1, $2, $3, now(), $4)`,
        [mr, ids[`VH_C_${t}`], tenantId, `P2E MAINT ${t}`]).catch(async () =>
        q(`INSERT INTO maintenance_records (id, "vehicleId", "tenantId", "updatedAt") VALUES ($1, $2, $3, now())`, [mr, ids[`VH_C_${t}`], tenantId]));
      P[`MR_${t}`] = mr;
      const ja = randomUUID();
      await q(`INSERT INTO job_ads (id, title, slug, category, description, city, country, status, "publishedAt", "tenantId", "updatedAt")
               VALUES ($1, $2, $3, 'Logistics', 'Synthetic posting', 'Testville', 'Testland', 'PUBLISHED', now(), $4, now())`,
        [ja, `P2E JOB ${t}`, `p2e-job-${t.toLowerCase()}-${ja.slice(0, 8)}`, tenantId]);
      P[`JA_${t}`] = ja;
      P[`JA_SLUG_${t}`] = (await one(`SELECT slug FROM job_ads WHERE id = $1`, [ja])).slug;
    }
    // REV-045 mismatch rows (synthetic): stored tenant A, owner in tenant B.
    P.DOC_CONFLICT = (await one(`INSERT INTO documents (id, name, "documentTypeId", "entityType", "entityId", "fileUrl", "mimeType", "fileSize", "uploadedById", "tenantId", "updatedAt")
      SELECT gen_random_uuid()::text, 'P2E CONFLICT DOC', "documentTypeId", 'EMPLOYEE', $1, "fileUrl", "mimeType", "fileSize", "uploadedById", $2, now() FROM documents WHERE id = $3 RETURNING id`,
    [ids.E_B1, ids.T_A, ids.D_A1])).id;
    // Unstamped legacy document of a tenant-A employee: still attributed through its owner.
    P.DOC_LEGACY = (await one(`INSERT INTO documents (id, name, "documentTypeId", "entityType", "entityId", "fileUrl", "mimeType", "fileSize", "uploadedById", "tenantId", "updatedAt")
      SELECT gen_random_uuid()::text, 'P2E LEGACY DOC', "documentTypeId", 'EMPLOYEE', $1, "fileUrl", "mimeType", "fileSize", "uploadedById", NULL, now() FROM documents WHERE id = $2 RETURNING id`,
    [ids.E_A1, ids.D_A1])).id;
    // An employee stamped tenant A whose agency belongs to tenant B.
    const src = await one(`SELECT * FROM employees WHERE id = $1`, [ids.E_A1]);
    const id = randomUUID();
    const cols = Object.keys(src);
    const vals = cols.map((c) => ({ id, email: `p2e.conflict.${id.slice(0, 8)}@phase2.test`, employeeNumber: `P2E-CONF-${id.slice(0, 6)}`,
      firstName: 'Conflicta', lastName: 'Stamped', tenantId: ids.T_A, agencyId: ids.AG_B1, updatedAt: new Date() }[c] ?? src[c]));
    await q(`INSERT INTO employees (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
    P.EMP_CONFLICT = id;
    return P;
  })();
  return seeded;
}
before(seed);

// ── REV-045 reports ────────────────────────────────────────────────────────

const preview = (token, body) => api('POST', '/reports/preview', { token, body });
const DOCS_BY_NAME = (names) => ({ dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }],
  filters: [{ fieldName: 'name', operator: 'in', value: names.join(','), valueType: 'string' }] });

secTest('REP-TENANT-CONFLICT-01', { area: 'reports', sec: ['REV-045', 'SEC-08'], title: 'a document stamped tenant A but owned by a tenant-B employee is in neither tenant\'s report' }, async () => {
  const names = ['P2E CONFLICT DOC', 'P2E LEGACY DOC', 'SECFIX D_A1'];
  const a = await preview(await tokenFor('U_A_HR'), DOCS_BY_NAME(names));
  assertOk(a, 'tenant-A documents report');
  assert.ok(raw(a).includes('SECFIX D_A1'), 'positive control: own stamped document');
  assert.ok(raw(a).includes('P2E LEGACY DOC'), 'positive control: unstamped document attributed through its tenant-A owner');
  violation('NO_FOREIGN_DATA', !raw(a).includes('P2E CONFLICT DOC'), 'a conflicting row (stamp A, owner B) is reported to tenant A');
  const b = await preview(await tokenFor('U_B_HR'), DOCS_BY_NAME(names));
  assertOk(b, 'tenant-B documents report');
  violation('NO_FOREIGN_DATA', !raw(b).includes('P2E CONFLICT DOC') && !raw(b).includes('SECFIX D_A1'), 'tenant B sees a tenant-A-stamped row');
});

secTest('REP-TENANT-CONFLICT-02', { area: 'reports', sec: ['REV-045', 'SEC-08'], title: 'an employee stamped tenant A with a tenant-B agency is excluded as a primary and as a joined row' }, async () => {
  const body = { dataSource: 'employees', columns: [{ columnName: 'id', displayName: 'Id' }],
    filters: [{ fieldName: 'id', operator: 'in', value: `${P.EMP_CONFLICT},${ids.E_A1}`, valueType: 'string' }] };
  const a = await preview(await tokenFor('U_A_HR'), body);
  assertOk(a, 'tenant-A employees report');
  assert.ok(raw(a).includes(ids.E_A1), 'positive control: own employee');
  violation('NO_FOREIGN_DATA', !raw(a).includes(P.EMP_CONFLICT), 'a conflicting employee is reported to tenant A');
  const b = await preview(await tokenFor('U_B_HR'), body);
  violation('NO_FOREIGN_DATA', !raw(b).includes(P.EMP_CONFLICT), 'a conflicting employee is reported to tenant B');
  // Joined: the conflicting document is a child of tenant-B employee E_B1; a
  // tenant-A join on employees+documents never shows it.
  const join = { dataSource: 'employees_documents',
    columns: [{ columnName: 'empId', displayName: 'Employee' }, { columnName: 'docName', displayName: 'Document' }],
    filters: [{ fieldName: 'empId', operator: 'in', value: `${ids.E_A1},${ids.E_B1}`, valueType: 'string' }] };
  const ja = await preview(await tokenFor('U_A_HR'), join);
  assertOk(ja, 'tenant-A joined report');
  assert.ok(raw(ja).includes('SECFIX D_A1'), 'positive control: own joined child');
  violation('NO_FOREIGN_DATA', !raw(ja).includes('P2E CONFLICT DOC'), 'a conflicting joined child row is reported');
});

secTest('REP-TENANT-CONFLICT-03', { area: 'reports', sec: ['REV-045'], title: 'tenant-safe runtime: the stored-tenant / ownership terms exclude the conflicting row at SQL level' }, async () => {
  const req = createRequire(join(BACKEND_DIR, 'package.json'));
  const { composeReportSql } = req(join(BACKEND_DIR, 'dist', 'src', 'saas', 'reports', 'runtime', 'compose-sql.js'));
  const { TENANT_SAFE_SOURCES } = req(join(BACKEND_DIR, 'dist', 'src', 'saas', 'reports', 'runtime', 'report-sources.js'));
  const { consistencyTerms } = req(join(BACKEND_DIR, 'dist', 'src', 'reports', 'report-tenant-scope.js'));
  const m = TENANT_SAFE_SOURCES.documents;
  need(m?.status === 'READY', 'tenant-safe documents source not available');
  const run = async (engineTerms) => {
    const c = composeReportSql({ def: m.def, columns: ['name'], limit: 500, engineTerms }, { tenantId: ids.T_A, platformAdmin: false });
    return (await q(c.sql, c.params)).map((r) => r.name);
  };
  const without = await run([]);
  assert.ok(without.includes('P2E CONFLICT DOC'), 'probe: the stamp-only predicate alone admits the conflicting row');
  const withTerms = await run(consistencyTerms([{ table: m.def.primaryTable, alias: m.def.primaryAlias }]));
  assert.ok(withTerms.includes('SECFIX D_A1'), 'positive control: own document');
  violation('NO_FOREIGN_DATA', !withTerms.includes('P2E CONFLICT DOC'), 'the consistency term does not exclude the conflicting row');
});

// ── REV-047 module isolation ───────────────────────────────────────────────

const MOD = {}; for (const m of [
  { key: 'finance', list: '/finance?limit=200', item: (t) => `/finance/${ids[`FR_C_${t}`]}`, own: () => ids.FR_C_A, foreign: () => ids.FR_C_B,
    patch: (t) => ({ path: `/finance/${ids[`FR_C_${t}`]}`, body: { notes: 'P2E cross-tenant write' } }), table: 'financial_records', col: 'notes' },
  { key: 'vehicles', list: '/vehicles?limit=200', item: (t) => `/vehicles/${ids[`VH_C_${t}`]}`, own: () => ids.VH_C_A, foreign: () => ids.VH_C_B,
    patch: (t) => ({ path: `/vehicles/${ids[`VH_C_${t}`]}`, body: { model: 'P2E cross-tenant write' } }), table: 'vehicles', col: 'model' },
  { key: 'workshops', list: '/vehicles/workshops?limit=200', item: (t) => `/vehicles/workshops/${P[`WS_${t}`]}`, own: () => P.WS_A, foreign: () => P.WS_B,
    patch: (t) => ({ path: `/vehicles/workshops/${P[`WS_${t}`]}`, body: { name: 'P2E cross-tenant write' } }), table: 'workshops', col: 'name' },
  { key: 'maintenance', list: '/vehicles/maintenance/records?limit=200', item: (t) => `/vehicles/maintenance/records/${P[`MR_${t}`]}`, own: () => P.MR_A, foreign: () => P.MR_B,
    patch: (t) => ({ path: `/vehicles/maintenance/records/${P[`MR_${t}`]}`, body: { notes: 'P2E cross-tenant write' } }), table: 'maintenance_records', col: 'notes' },
  { key: 'job-ads', list: '/job-ads?limit=200', item: (t) => `/job-ads/${P[`JA_${t}`]}`, own: () => P.JA_A, foreign: () => P.JA_B,
    patch: (t) => ({ path: `/job-ads/${P[`JA_${t}`]}`, body: { title: 'P2E cross-tenant write' } }), table: 'job_ads', col: 'title' },
]) MOD[m.key] = m;


/** Own rows listed and readable; foreign rows invisible, unreadable and immutable. */
const isolates = (key) => async () => {
  const m = MOD[key];
  const tok = await A();
  const l = await api('GET', m.list, { token: tok });
  assertOk(l, `${m.key} list`);
  assert.ok(raw(l).includes(m.own()), `positive control: own ${m.key} row listed`);
  violation('NO_FOREIGN_DATA', !raw(l).includes(m.foreign()), `tenant-B ${m.key} row listed for tenant A`);
  assertOk(await api('GET', m.item('A'), { token: tok }), `own ${m.key} detail`);
  const fr = await api('GET', m.item('B'), { token: tok });
  assertDenied(fr, `foreign ${m.key} detail`, 'NO_FOREIGN_DATA');
  const before = await one(`SELECT "${m.col}" AS v FROM ${m.table} WHERE id = $1`, [m.foreign()]);
  const { path, body } = m.patch('B');
  const w = await api('PATCH', path, { token: tok, body });
  const after2 = await one(`SELECT "${m.col}" AS v FROM ${m.table} WHERE id = $1`, [m.foreign()]);
  violation('NO_FOREIGN_WRITE', [400, 403, 404].includes(w.status) && String(after2?.v) === String(before?.v), `foreign ${m.key} PATCH answered ${w.status}`, { status: w.status });
};

/** A session without a tenant (not a platform principal) gets no rows through an empty predicate. */
const tenantlessGetsNothing = (key) => async () => {
  const m = MOD[key];
  const tok = await noTenant();
  if (!tok) return; // the login itself is refused: fail closed
  const l = await api('GET', m.list, { token: tok });
  violation('NO_FOREIGN_DATA', !raw(l).includes(m.own()) && !raw(l).includes(m.foreign()), `tenantless ${m.key} list returned tenant rows (HTTP ${l.status})`, { status: l.status });
  for (const t of ['A', 'B']) {
    const r = await api('GET', m.item(t), { token: tok });
    violation('NO_FOREIGN_DATA', [401, 403, 404].includes(r.status), `tenantless ${m.key} detail of tenant ${t} answered ${r.status}`, { status: r.status });
  }
};

secTest('ISO-FINANCE-01', { area: 'finance', sec: ['REV-047'], title: 'finance: own rows listed and readable; foreign rows invisible, unreadable and immutable' }, isolates('finance'));
secTest('ISO-FINANCE-NOTENANT-01', { area: 'finance', sec: ['REV-047', 'BD-05'], title: 'finance: a session without a tenant gets no rows through an empty predicate' }, tenantlessGetsNothing('finance'));
secTest('ISO-VEHICLES-01', { area: 'vehicles', sec: ['REV-047'], title: 'vehicles: own rows listed and readable; foreign rows invisible, unreadable and immutable' }, isolates('vehicles'));
secTest('ISO-VEHICLES-NOTENANT-01', { area: 'vehicles', sec: ['REV-047', 'BD-05'], title: 'vehicles: a session without a tenant gets no rows through an empty predicate' }, tenantlessGetsNothing('vehicles'));
secTest('ISO-WORKSHOPS-01', { area: 'workshops', sec: ['REV-047'], title: 'workshops: own rows listed and readable; foreign rows invisible, unreadable and immutable' }, isolates('workshops'));
secTest('ISO-WORKSHOPS-NOTENANT-01', { area: 'workshops', sec: ['REV-047', 'BD-05'], title: 'workshops: a session without a tenant gets no rows through an empty predicate' }, tenantlessGetsNothing('workshops'));
secTest('ISO-MAINTENANCE-01', { area: 'maintenance', sec: ['REV-047'], title: 'maintenance: own rows listed and readable; foreign rows invisible, unreadable and immutable' }, isolates('maintenance'));
secTest('ISO-MAINTENANCE-NOTENANT-01', { area: 'maintenance', sec: ['REV-047', 'BD-05'], title: 'maintenance: a session without a tenant gets no rows through an empty predicate' }, tenantlessGetsNothing('maintenance'));
secTest('ISO-JOB-ADS-01', { area: 'job-ads', sec: ['REV-047'], title: 'job ads: own rows listed and readable; foreign rows invisible, unreadable and immutable' }, isolates('job-ads'));
secTest('ISO-JOB-ADS-NOTENANT-01', { area: 'job-ads', sec: ['REV-047', 'BD-05'], title: 'job ads: a session without a tenant gets no rows through an empty predicate' }, tenantlessGetsNothing('job-ads'));

secTest('ISO-NOTENANT-SESSION-01', { area: 'auth', sec: ['REV-047'], title: 'the tenantless principal is a real, non-platform session (the tenantless probes discriminate)' }, async (ctx) => {
  const l = await login('U_NOTENANT_ADMIN');
  ctx.note(`login HTTP ${l.status}`);
  if (!l.accessToken) { assert.ok([401, 403].includes(l.status), `unexpected login status ${l.status}`); return; }
  const me = await api('GET', '/auth/me', { token: l.accessToken });
  const body = payloadOf(me) ?? me.body ?? {};
  assertOk(me, '/auth/me of the tenantless principal');
  assert.ok(body.agencyIsSystem !== true && (body.platformAdmin?.level ?? 'NONE') === 'NONE',
    'fixture error: the tenantless principal must not be a platform admin');
});

secTest('ISO-JOBBOARD-PUBLIC-01', { area: 'job-ads', sec: ['REV-047'], title: 'the public job board still lists and opens published ads without a session' }, async () => {
  const l = await api('GET', '/public/jobs?limit=200');
  assertOk(l, 'public job list');
  assert.ok(raw(l).includes(P.JA_SLUG_A) || raw(l).includes('P2E JOB A'), 'published tenant-A ad on the public board');
  const d = await api('GET', `/public/jobs/${P.JA_SLUG_A}`);
  assertOk(d, 'public job detail');
  const tl = await api('GET', `/public/tenants/${ids.T_A}/jobs?limit=200`);
  if (tl.status < 300) violation('NO_FOREIGN_DATA', !raw(tl).includes('P2E JOB B'), 'a tenant board lists another tenant\'s ad');
});

// ── REV-048 unsafe mutation bodies found by the guard (SEC-21) ─────────────
// The guard (scripts/ci/mutation-body-guard.mjs) inventories every
// unvalidated body; the three that spread the raw body into a database write
// were fixed and are probed here. The other inventoried bodies read named
// fields only (see the inventory).

const SERVER_OWNED_PROBE = () => ({
  id: randomUUID(), ownerUserId: ids.U_A_HR, createdById: ids.U_A_HR, deletedAt: '2026-01-01T00:00:00.000Z',
  deletedBy: ids.U_A_HR, approvalStatus: 'REJECTED', convertedToEmployeeId: ids.E_A1, candidateNumber: 'P2E-FORGED',
  photoUrl: '/uploads/forged.png', tenantId: ids.T_B,
});

async function applicantByEmail(email) {
  return one(`SELECT id, "firstName", "ownerUserId", "createdById", "deletedAt", "deletedBy", "approvalStatus"::text AS "approvalStatus",
      "convertedToEmployeeId", "candidateNumber", "photoUrl", "tenantId", source FROM applicants WHERE email = $1`, [email]);
}

secTest('MASS-PUBLIC-APPLICANT-01', { area: 'applicants', sec: ['REV-048', 'SEC-21'], title: 'public application: server-owned applicant fields in the body are ignored' }, async () => {
  const email = `p2e.public.${randomUUID().slice(0, 8)}@phase2.test`;
  const forged = SERVER_OWNED_PROBE();
  const r = await api('POST', '/applicants/public/submit', { body: {
    firstName: 'Ottilie', lastName: 'Publicform', email, phone: '+000 0000 0481', nationality: 'Testland', ...forged,
  } });
  assert.ok(r.status >= 200 && r.status < 300, `positive control: public submit HTTP ${r.status}`);
  const row = await applicantByEmail(email);
  assert.equal(row?.firstName, 'Ottilie', 'positive control: the applicant was created from the body');
  const written = ['ownerUserId', 'createdById', 'deletedAt', 'deletedBy', 'convertedToEmployeeId', 'photoUrl'].filter((k) => row[k] !== null);
  if (row.id === forged.id) written.push('id');
  if (row.approvalStatus === 'REJECTED') written.push('approvalStatus');
  if (row.candidateNumber === 'P2E-FORGED') written.push('candidateNumber');
  if (row.tenantId === ids.T_B) written.push('tenantId');
  assert.equal(row.source, 'SELF_APPLIED');
  violation('FIELD_NOT_WRITABLE', written.length === 0, `public body wrote server-owned fields: ${written.join(', ')}`, { status: r.status, changed: written });
});

secTest('MASS-STAFF-APPLICANT-01', { area: 'applicants', sec: ['REV-048', 'SEC-21'], title: 'staff applicant create: server-owned applicant fields in the body are ignored' }, async () => {
  const email = `p2e.staff.${randomUUID().slice(0, 8)}@phase2.test`;
  const forged = SERVER_OWNED_PROBE();
  const r = await api('POST', '/applicants', { token: await A(), body: {
    firstName: 'Ottilie', lastName: 'Staffform', email, phone: '+000 0000 0482', nationality: 'Testland', ...forged,
  } });
  assertOk(r, 'positive control: staff create');
  const row = await applicantByEmail(email);
  assert.equal(row?.firstName, 'Ottilie', 'positive control: the applicant was created from the body');
  assert.equal(row.createdById, ids.U_A_SYSADMIN, 'creator is the caller');
  assert.equal(row.tenantId, ids.T_A, 'tenant is the caller\'s');
  const written = ['ownerUserId', 'deletedAt', 'deletedBy', 'convertedToEmployeeId', 'photoUrl'].filter((k) => row[k] !== null);
  if (row.id === forged.id) written.push('id');
  if (row.approvalStatus === 'REJECTED') written.push('approvalStatus');
  if (row.candidateNumber === 'P2E-FORGED') written.push('candidateNumber');
  violation('FIELD_NOT_WRITABLE', written.length === 0, `staff body wrote server-owned fields: ${written.join(', ')}`, { status: r.status, changed: written });
});

secTest('MASS-STAGE-TEMPLATE-01', { area: 'settings', sec: ['REV-048', 'SEC-21'], title: 'workflow stage template PATCH writes only its editable fields' }, async () => {
  const before = await one(`SELECT id, "createdAt" FROM stage_templates WHERE id = $1`, [ids.ST_SECFIX]);
  need(before, 'ST_SECFIX stage template missing');
  const r = await api('PATCH', `/settings/workflow-stages/${ids.ST_SECFIX}`, { token: await tokenFor('U_PLATFORM'), body: {
    description: 'P2E stage edit', createdAt: '2001-01-01T00:00:00.000Z', applicantsCurrent: { connect: [{ id: randomUUID() }] },
  } });
  const after = await one(`SELECT description, "createdAt" FROM stage_templates WHERE id = $1`, [ids.ST_SECFIX]);
  assertOk(r, 'positive control: platform operator edits a stage template');
  assert.equal(after.description, 'P2E stage edit', 'positive control: editable field written');
  violation('FIELD_NOT_WRITABLE', String(after.createdAt) === String(before.createdAt), 'createdAt written through PATCH', { status: r.status, changed: ['createdAt'] });
});
