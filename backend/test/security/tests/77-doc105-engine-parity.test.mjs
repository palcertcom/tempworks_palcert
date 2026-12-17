// Doc 105, the report engine parity review ("Start parity review",
// 2026-12-17): the legacy engine and the tenant-safe runtime run the same
// stored reports side by side on the synthetic fixture, before the flag
// TENANT_SAFE_REPORTS_ENABLED is enabled anywhere (doc 104 §17.5).
//
// One security test checks what must hold in both engines: every READY source
// runs, and neither engine returns a row of another tenant. Every difference
// the review found is recorded by a decision probe (OBSERVED, never pass or
// fail): which behaviour is right is a decision of doc 105 §5, not of this
// file. No engine behaviour is changed here.
//
// The engines run in-process, as in tests 75 and 76: the suite's server
// refuses the safe-runtime flag (lib/server.mjs). Synthetic data only.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, decisionProbe, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';
import { employee, document, docTypes, cloneRow, p2id } from '../lib/phase2.mjs';
import { DIST_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const MARK = 'Rps105par';
const S = { emp: [], doc: [], agency: [], grant: [] };
const M = {};
let pool, prisma;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);

before(async () => {
  // Tenant A: one employee of each agency, one whose stored tenantId is NULL
  // (its agency is in tenant A, so the legacy engine attributes it to A), and
  // one of agency A1 that agency A2 may view through a grant.
  S.emp.push(await employee('RPS105-A1', { tenant: 'A', agency: 'AG_A1', firstName: 'PA1', lastName: MARK }));
  S.emp.push(await employee('RPS105-A2', { tenant: 'A', agency: 'AG_A2', firstName: 'PA2', lastName: MARK }));
  S.emp.push(await employee('RPS105-NULL', { tenant: 'A', agency: 'AG_A1', firstName: 'PNULL', lastName: MARK, extra: { tenantId: null } }));
  S.emp.push(await employee('RPS105-GRANTED', { tenant: 'A', agency: 'AG_A1', firstName: 'PGRANT', lastName: MARK }));
  S.emp.push(await employee('RPS105-B1', { tenant: 'B', agency: 'AG_B1', firstName: 'PB1', lastName: MARK }));
  const grantId = p2id('RPS105-GRANT');
  await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, false) ON CONFLICT (id) DO NOTHING`, [grantId, p2id('RPS105-GRANTED'), ids.AG_A2]);
  S.grant.push(grantId);
  // A document of employee A1 whose stored tenantId is NULL (owner in tenant A).
  const t = await docTypes();
  S.doc.push(await document('RPS105-DOC-NULL', { tenant: 'A', ownerId: p2id('RPS105-A1'), typeId: t.X, extra: { tenantId: null, name: `${MARK} null-stamped document` } }));
  // A soft-deleted agency and a live one in tenant A.
  for (const [label, deleted] of [['RPS105-AG-LIVE', false], ['RPS105-AG-DELETED', true]]) {
    S.agency.push(await cloneRow('agencies', ids.AG_A2, {
      id: p2id(label), name: `${MARK} ${label}`, email: `${label.toLowerCase()}@phase2.test`, isDefault: false,
      deletedAt: deleted ? new Date(Date.now() - 86_400_000) : null, updatedAt: new Date(),
    }));
  }

  ({ ReportsService: M.ReportsService } = await dist('reports/reports.service.js'));
  ({ withRequestContext: M.withRequestContext } = await dist('saas/context/als.js'));
  ({ TENANT_SAFE_SOURCES: M.SOURCES } = await dist('saas/reports/runtime/report-sources.js'));
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

after(async () => {
  try {
    await q('DELETE FROM employee_agency_access WHERE id = ANY($1::text[])', [S.grant]);
    await q('DELETE FROM documents WHERE id = ANY($1::text[])', [S.doc]);
    await q('DELETE FROM employees WHERE id = ANY($1::text[])', [S.emp]);
    await q('DELETE FROM agencies WHERE id = ANY($1::text[])', [S.agency]);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

const FLAGS = (on) => ({ tenantSafeReportsEnabled: () => on, tenantContextRequiredForSafeReports: () => true });
const TENANT_A = () => ({ id: ids.T_A, slug: 'tenant-a', name: 'Tenant A', status: 'ACTIVE', region: 'eu' });
const CALLER = { id: ids.U_A_SYSADMIN, tenantId: ids.T_A };
/** The UserContext the auth bridge attaches (auth-bridge.interceptor.ts): agencyIds = [the user's agency]. */
const userOf = (id, agencyId) => ({ id, email: '', membershipId: undefined, permissions: [], agencyIds: agencyId ? [agencyId] : [], platformAdmin: false });

/** Run one report in one engine. `user` is the safe runtime's UserContext (none: no agency restriction). */
async function run(report, { safe, user, caller = CALLER, limit = 1000 } = {}) {
  const svc = new M.ReportsService(prisma, FLAGS(!!safe));
  const exec = () => svc.executeReport(report, { page: 1, limit }, caller);
  try {
    const out = safe ? await M.withRequestContext({ requestId: 'rps105', tenant: TENANT_A(), ...(user ? { user } : {}) }, exec) : await exec();
    return { out };
  } catch (e) {
    return { err: { status: e?.getStatus?.() ?? 500, code: e?.getResponse?.()?.code ?? null, message: String(e?.message ?? e).slice(0, 160) } };
  }
}
const byMark = (field) => [{ fieldName: field, operator: 'eq', value: MARK, valueType: 'string' }];
const names = (r, key = 'firstName') => (r.out ? r.out.rows.map((x) => x[key]).sort() : r.err);
const EMPLOYEES = { dataSource: 'employees', columns: [{ columnName: 'id' }, { columnName: 'firstName' }], filters: byMark('lastName'), sorting: [] };

secTest('D105-PARITY-SOURCES-01', { area: 'reports', sec: ['DOC105-PARITY', 'SEC-08'], title: 'every READY source runs in both engines with the columns both registries know, for a tenant-A caller, and neither engine returns a row of tenant B' }, async (ctx) => {
  const ready = Object.entries(M.SOURCES).filter(([, m]) => m.status === 'READY' && m.def);
  need(ready.length >= 20, `READY sources: ${ready.length}`);
  const tenantB = new Set((await q(`SELECT id FROM employees WHERE "tenantId" = $1 UNION ALL SELECT id FROM applicants WHERE "tenantId" = $1
    UNION ALL SELECT id FROM agencies WHERE "tenantId" = $1 UNION ALL SELECT id FROM documents WHERE "tenantId" = $1`, [ids.T_B])).map((r) => r.id));
  need(tenantB.size > 0, 'tenant B has rows');
  const totals = [];
  for (const [key, m] of ready) {
    // Every safe field is a legacy field too (registry-diff: no safe-only field);
    // the legacy engine leaves out a column it does not know, so the column
    // count shows it knew them all.
    const fields = Object.keys(m.def.fields);
    const report = { dataSource: key, columns: fields.map((columnName) => ({ columnName })), filters: [], sorting: [] };
    const legacy = await run(report, { safe: false });
    const safe = await run(report, { safe: true });
    for (const [engine, r] of [['legacy', legacy], ['safe', safe]]) {
      violation('RUNS', !!r.out, `${key} (${engine}): ${JSON.stringify(r.err)}`);
      violation('SAME_COLUMNS', r.out.columns.map((c) => c.key).join(',') === fields.join(','), `${key} (${engine}): columns ${r.out.columns.map((c) => c.key).join(',')}`);
      const leaked = r.out.rows.filter((row) => Object.values(row).some((v) => typeof v === 'string' && tenantB.has(v)));
      violation('NO_CROSS_TENANT_ROW', leaked.length === 0, `${key} (${engine}): ${leaked.length} row(s) carry a tenant-B id`);
    }
    totals.push(`${key} ${legacy.out.total}/${safe.out.total}`);
  }
  for (let i = 0; i < totals.length; i += 6) ctx.note(`totals legacy/safe: ${totals.slice(i, i + 6).join(', ')}`);
});

decisionProbe('D105-PARITY-SOFT-DELETED-AGENCY', {
  area: 'reports', decision: 'DOC105-PR-01', sec: ['DOC105-PARITY'],
  title: 'agencies source: a soft-deleted agency of the tenant',
  alternatives: { 'both-exclude': 'neither engine returns it (the safe registry sets softDelete)', 'safe-includes': 'legacy excludes it, safe returns it (today: the safe registry has softDelete false)' },
}, async () => {
  const report = { dataSource: 'agencies', columns: [{ columnName: 'name' }], filters: [{ fieldName: 'name', operator: 'like', value: MARK, valueType: 'string' }], sorting: [] };
  return { legacy: names(await run(report, { safe: false }), 'name'), safe: names(await run(report, { safe: true }), 'name') };
});

decisionProbe('D105-PARITY-NULL-STAMPED-ROW', {
  area: 'reports', decision: 'DOC105-PR-02 (BD-09)', sec: ['DOC105-PARITY', 'BD-09'],
  title: 'employees source: an employee whose stored tenantId is NULL and whose agency is in the tenant',
  alternatives: { 'owner-attributed': 'returned (legacy: COALESCE(stamp, owner tenant))', 'stamp-only': 'not returned (safe: <primary>.tenantId = $1)' },
}, async () => ({ legacy: names(await run(EMPLOYEES, { safe: false })), safe: names(await run(EMPLOYEES, { safe: true })) }));

decisionProbe('D105-PARITY-NULL-STAMPED-JOINED-ROW', {
  area: 'reports', decision: 'DOC105-PR-02 (BD-09)', sec: ['DOC105-PARITY', 'BD-09'],
  title: 'employees_documents source: a document whose stored tenantId is NULL, of an employee of the tenant',
  alternatives: { 'owner-attributed': 'the document is joined (legacy)', 'stamp-only': 'the employee row comes without it (safe: the join requires d.tenantId = e.tenantId)' },
}, async () => {
  const report = { dataSource: 'employees_documents', columns: [{ columnName: 'empFirstName' }, { columnName: 'docName' }], filters: [{ fieldName: 'empFirstName', operator: 'eq', value: 'PA1', valueType: 'string' }], sorting: [] };
  const pick = (r) => (r.out ? r.out.rows.map((x) => x.docName ?? null) : r.err);
  return { legacy: pick(await run(report, { safe: false })), safe: pick(await run(report, { safe: true })) };
});

decisionProbe('D105-PARITY-AGENCY-SCOPE', {
  area: 'reports', decision: 'DOC105-PR-03', sec: ['DOC105-PARITY', 'BD-05'],
  title: 'employees source for a user of agency A2 (the auth bridge sets agencyIds = [A2]); A1 employee PGRANT is granted to A2 with canView',
  alternatives: {
    'tenant-wide': 'every employee of the tenant (legacy reports: no agency restriction)',
    'own-agency': 'only employees of agency A2 (safe runtime: agencyColumn IN agencyIds)',
    'list-parity': 'agency A2 plus the canView grants, as the employees list (employees.service listWhere)',
  },
}, async () => ({
  legacy: names(await run(EMPLOYEES, { safe: false })),
  safeWithAgencyA2: names(await run(EMPLOYEES, { safe: true, user: userOf(ids.U_A_AGENCY_RO, ids.AG_A2) })),
  safeWithAgencyA1: names(await run(EMPLOYEES, { safe: true, user: userOf(ids.U_A_HR, ids.AG_A1) })),
  safeWithoutUserContext: names(await run(EMPLOYEES, { safe: true })),
}));

decisionProbe('D105-PARITY-AGENCIES-SOURCE-AGENCY-SCOPE', {
  area: 'reports', decision: 'DOC105-PR-03', sec: ['DOC105-PARITY', 'BD-05'],
  title: 'agencies source for a user of agency A1 (agencyColumn ag.id)',
  alternatives: { 'tenant-wide': 'every live agency of the tenant (legacy; the agencies list for tenant-level roles)', 'own-agency': 'agency A1 only (safe)' },
}, async () => {
  const report = { dataSource: 'agencies', columns: [{ columnName: 'name' }], filters: [], sorting: [] };
  const n = (r) => (r.out ? r.out.total : r.err);
  return { legacy: n(await run(report, { safe: false })), safeWithAgencyA1: n(await run(report, { safe: true, user: userOf(ids.U_A_HR, ids.AG_A1) })) };
});

decisionProbe('D105-PARITY-COLUMN-UNKNOWN-TO-SAFE', {
  area: 'reports', decision: 'DOC105-PR-04', sec: ['DOC105-PARITY'],
  title: 'a stored report column the safe registry does not know: agencies.contactPerson (legacy knows it), and a column neither knows',
  alternatives: { 'skip': 'the column is left out, the report runs (legacy)', 'refuse-400': 'a 400 with a code', 'error-500': 'a plain Error, HTTP 500 (safe today)' },
}, async () => {
  const contact = { dataSource: 'agencies', columns: [{ columnName: 'name' }, { columnName: 'contactPerson' }], filters: byMark('name'), sorting: [] };
  const bogus = { dataSource: 'employees', columns: [{ columnName: 'firstName' }, { columnName: 'noSuchColumn' }], filters: byMark('lastName'), sorting: [] };
  const shape = (r) => (r.out ? { columns: r.out.columns.map((c) => c.key) } : r.err);
  return {
    contactPerson: { legacy: shape(await run(contact, { safe: false })), safe: shape(await run(contact, { safe: true })) },
    unknownToBoth: { legacy: shape(await run(bogus, { safe: false })), safe: shape(await run(bogus, { safe: true })) },
  };
});

decisionProbe('D105-PARITY-COLUMN-LABELS', {
  area: 'reports', decision: 'DOC105-PR-05', sec: ['DOC105-PARITY'],
  title: 'the column heading of a stored report column whose displayName the user changed (shown on screen and in every export)',
  alternatives: { 'report-heading': 'the stored displayName (legacy)', 'registry-label': 'the registry label (safe today)' },
}, async () => {
  const report = { dataSource: 'employees', columns: [{ columnName: 'firstName', displayName: 'Given name (custom)' }], filters: byMark('lastName'), sorting: [] };
  const labels = (r) => (r.out ? r.out.columns.map((c) => c.label) : r.err);
  return { legacy: labels(await run(report, { safe: false })), safe: labels(await run(report, { safe: true })) };
});

decisionProbe('D105-PARITY-EMPTY-COLUMNS', {
  area: 'reports', decision: 'DOC105-PR-06', sec: ['DOC105-PARITY'],
  title: 'a stored report with no columns: which columns come back, and their types',
  alternatives: { 'same': 'the same keys and types', 'differ': 'the keys or types differ (types: string/uuid and number/decimal)' },
}, async () => {
  const report = { dataSource: 'employees', columns: [], filters: byMark('lastName'), sorting: [] };
  const l = await run(report, { safe: false });
  const s = await run(report, { safe: true });
  const cols = (r) => (r.out ? r.out.columns.map((c) => `${c.key}:${c.type}`) : r.err);
  const lc = cols(l), sc = cols(s);
  return {
    legacyCount: Array.isArray(lc) ? lc.length : lc, safeCount: Array.isArray(sc) ? sc.length : sc,
    onlyLegacy: Array.isArray(lc) && Array.isArray(sc) ? lc.filter((x) => !sc.includes(x)) : null,
    onlySafe: Array.isArray(lc) && Array.isArray(sc) ? sc.filter((x) => !lc.includes(x)) : null,
  };
});
