// Phase 2A (synthetic report compatibility and historical data preservation,
// doc 106): a deterministic, fictional fixture that reproduces the AGGREGATE
// shape of the read-only inventory supplied with the Phase 2A authorization
// (2026-12-13 snapshot, doc 106 §4) — never its records. Every name, id,
// company, person and amount here is invented.
//
// Two fictional tenants are added to the disposable secfix database:
//   R  "Redwater Staffing (fictional)"   — the tenant of the stored reports
//   O  "Oakmoor Labour (fictional)"      — the second tenant of both
//                                         conflict pairs
// The inventory's two directed conflict pairs become P1 = stored R / owner O
// (105 documents and the 14 financial records) and P2 = stored O / owner R
// (6 applicant documents). Which real tenants they were is not known and not
// needed (doc 106 §6).
//
// Rows are inserted set-based from a template row of the same table with
// explicit overrides (as lib/phase2.mjs cloneRow does), so every NOT NULL
// column keeps a valid value. Orphan rows (a parent that does not exist) are
// inserted on the disposable instance's administrative connection with
// `session_replication_role = replica` for that one transaction: no
// constraint is dropped, altered or re-created, and no DDL runs. The fixture
// is created and removed OUTSIDE the data-preservation measurement window.
import { createHash } from 'node:crypto';
import { q, one } from './db.mjs';
import { ids } from './http.mjs';
import { readEnvFile } from './paths.mjs';
import { APPROVED_DATABASES } from './safety.mjs';
import { adminConnect } from './pg-instance.mjs';

export const P2A_MARK = 'P2A synthetic';
export const pid = (label) => {
  const h = createHash('sha256').update(`tw-phase2a:${label}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-b${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const DAY = 86_400_000;
const BASE = Date.UTC(2041, 0, 1, 9, 0, 0);
const iso = (ms) => new Date(ms).toISOString();

// ── generic set-based clone ────────────────────────────────────────────────
const colCache = new Map();
async function columnsOf(table, exec) {
  if (!colCache.has(table)) {
    const r = await exec(`SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '' ORDER BY attnum`, [`"${table}"`]);
    colCache.set(table, r.map((x) => x.attname));
  }
  return colCache.get(table);
}
/** Insert one row per patch, copied from row `srcId` of `table` with the patch applied. */
export async function cloneMany(table, srcId, patches, exec = q) {
  if (!patches.length) return [];
  const cols = await columnsOf(table, exec);
  for (const p of patches) {
    const unknown = Object.keys(p).filter((k) => !cols.includes(k));
    if (unknown.length) throw new Error(`cloneMany(${table}): unknown column(s) ${unknown.join(', ')}`);
    if (!p.id) throw new Error(`cloneMany(${table}): every patch needs an id`);
  }
  const list = cols.map((c) => `"${c}"`).join(', ');
  for (let i = 0; i < patches.length; i += 400) {
    const chunk = patches.slice(i, i + 400);
    const n = await exec(`WITH src AS (SELECT to_jsonb(s) AS j FROM "${table}" s WHERE s.id = $1)
      INSERT INTO "${table}" (${list})
      SELECT ${list} FROM jsonb_populate_recordset(NULL::"${table}", (SELECT jsonb_agg(src.j || p) FROM src, jsonb_array_elements($2::jsonb) p))
      ON CONFLICT (id) DO NOTHING RETURNING id`, [srcId, JSON.stringify(chunk)]);
    if (n.length !== chunk.length) throw new Error(`cloneMany(${table}): inserted ${n.length} of ${chunk.length} (template ${srcId} missing or id collision)`);
  }
  return patches.map((p) => p.id);
}

// ── the fixture model (pure: no database access) ───────────────────────────
// Everything a test needs to know about the synthetic rows is decided here,
// so expected results are derived from the model, not from the engines.
export function phase2aModel() {
  const M = { emp: {}, app: {}, docs: [], fin: [], att: [], orphan: {}, users: {}, reports: {} };
  M.T = { R: pid('T-R'), O: pid('T-O') };
  M.AG = { R: pid('AG-R'), R2: pid('AG-R2'), O: pid('AG-O') };
  const agTenant = { [M.AG.R]: 'R', [M.AG.R2]: 'R', [M.AG.O]: 'O' };

  // Employees (70). owner tenant: stamp, else agency tenant, else unknown.
  const E = [];
  const addE = (key, { stamp, agency, deleted = false, group }) => {
    const e = { key, id: pid(`E-${key}`), stamp, agency: agency ? M.AG[agency] : null, deleted, group };
    e.owner = stamp ?? (e.agency ? agTenant[e.agency] : null);
    E.push(e); M.emp[key] = e; return e;
  };
  for (let i = 0; i < 15; i++) addE(`OC${i}`, { stamp: 'O', agency: 'O', group: 'O-conflict-live' });
  for (let i = 0; i < 4; i++) addE(`OD${i}`, { stamp: 'O', agency: 'O', deleted: true, group: 'O-conflict-deleted' });
  addE('RDEL', { stamp: 'R', agency: 'R', deleted: true, group: 'R-deleted' });
  for (let i = 0; i < 4; i++) addE(`RU${i}`, { stamp: null, agency: 'R', group: 'R-unstamped-via-agency' });
  addE('XU', { stamp: null, agency: null, group: 'unresolved' });
  for (let i = 0; i < 45; i++) addE(`R${i}`, { stamp: 'R', agency: i >= 40 ? 'R2' : 'R', group: i >= 40 ? 'R-partner-agency' : 'R' });
  M.employees = E;

  // Applicants (133).
  const A = [];
  const addA = (key, { stamp, agency, deleted = false }) => {
    const a = { key, id: pid(`A-${key}`), stamp, agency: agency ? M.AG[agency] : null, deleted };
    a.owner = stamp ?? (a.agency ? agTenant[a.agency] : null);
    A.push(a); M.app[key] = a; return a;
  };
  for (let i = 0; i < 4; i++) addA(`X${i}`, { stamp: null, agency: null, deleted: i === 1 || i === 2 });
  for (let i = 0; i < 72; i++) addA(`RU${i}`, { stamp: null, agency: i < 60 ? 'R' : 'O' });
  for (let i = 0; i < 48; i++) addA(`R${i}`, { stamp: 'R', agency: 'R' });
  for (let i = 0; i < 9; i++) addA(`O${i}`, { stamp: 'O', agency: 'O' });
  M.applicants = A;

  // Documents (913).
  let dn = 0;
  const doc = (ownerType, owner, stamp, { deleted = false, cat }) => {
    const n = ++dn;
    const d = { n, id: pid(`D-${n}`), number: `P2A-D-${String(n).padStart(4, '0')}`, ownerType, ownerId: owner.id, ownerKey: owner.key, stamp, deleted, cat };
    M.docs.push(d); return d;
  };
  const e = (k) => M.emp[k]; const a = (k) => M.app[k];
  // Employee documents, non-deleted: conflict 100 (stamped R, owner O).
  const ocCounts = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 5, 5, 5, 5]; // 86; OC0..OC4 all-conflicting
  ocCounts.forEach((c, i) => { for (let j = 0; j < c; j++) doc('EMPLOYEE', e(`OC${i}`), 'R', { cat: 'emp-conflict' }); });
  [4, 4, 3, 3].forEach((c, i) => { for (let j = 0; j < c; j++) doc('EMPLOYEE', e(`OD${i}`), 'R', { cat: 'emp-conflict' }); });
  // agrees 314
  for (let i = 5; i < 15; i++) doc('EMPLOYEE', e(`OC${i}`), 'O', { cat: 'emp-agree' });
  doc('EMPLOYEE', e('OD3'), 'O', { cat: 'emp-agree' });
  for (let i = 0; i < 39; i++) for (let j = 0; j < 7; j++) doc('EMPLOYEE', e(`R${i}`), 'R', { cat: 'emp-agree' });
  for (let i = 40; i < 45; i++) for (let j = 0; j < 4; j++) doc('EMPLOYEE', e(`R${i}`), 'R', { cat: 'emp-agree' });
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) doc('EMPLOYEE', e(`RU${i}`), 'R', { cat: 'emp-agree' });
  for (let j = 0; j < 2; j++) doc('EMPLOYEE', e('RDEL'), 'R', { cat: 'emp-agree' });
  // via parent 72 (unstamped)
  for (let i = 0; i < 4; i++) for (let j = 0; j < 6; j++) doc('EMPLOYEE', e(`RU${i}`), null, { cat: 'emp-via-parent' });
  for (let i = 0; i < 24; i++) for (let j = 0; j < 2; j++) doc('EMPLOYEE', e(`R${i}`), null, { cat: 'emp-via-parent' });
  // Applicant documents, non-deleted: conflict 7, agrees 164, via parent 191, undeterminable 10.
  doc('APPLICANT', a('O0'), 'R', { cat: 'app-conflict' });                     // P1
  [2, 2, 1, 1].forEach((c, i) => { for (let j = 0; j < c; j++) doc('APPLICANT', a(`R${i}`), 'O', { cat: 'app-conflict' }); }); // P2 (6)
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) doc('APPLICANT', a(`R${i}`), 'R', { cat: 'app-agree' });   // 8
  doc('APPLICANT', a('O0'), 'O', { cat: 'app-agree' });                         // 1
  let agreeLeft = 164 - 9;                                                       // 155
  const agreeOwners = [...Array.from({ length: 40 }, (_, i) => a(`R${i + 4}`)), ...Array.from({ length: 8 }, (_, i) => a(`O${i + 1}`))];
  for (let k = 0; agreeLeft > 0; k++, agreeLeft--) { const o = agreeOwners[k % agreeOwners.length]; doc('APPLICANT', o, o.owner, { cat: 'app-agree' }); }
  for (let i = 0; i < 72; i++) for (let j = 0; j < 2; j++) doc('APPLICANT', a(`RU${i}`), null, { cat: 'app-via-parent' }); // 144
  for (let k = 0; k < 47; k++) doc('APPLICANT', a(`R${4 + (k % 43)}`), null, { cat: 'app-via-parent' });             // 47
  for (let j = 0; j < 3; j++) doc('APPLICANT', a('X0'), null, { cat: 'app-unresolved' });
  for (let j = 0; j < 4; j++) doc('APPLICANT', a('X1'), null, { cat: 'app-unresolved' });
  for (let j = 0; j < 3; j++) doc('APPLICANT', a('X2'), null, { cat: 'app-unresolved' });
  // Deleted documents (45): 4 conflicts, 11 unstamped via owner, 30 stamped agreeing.
  for (let i = 0; i < 4; i++) doc('EMPLOYEE', e(`OC${i}`), 'R', { deleted: true, cat: 'deleted-conflict' });
  for (let i = 0; i < 11; i++) doc('EMPLOYEE', e(`R${i}`), null, { deleted: true, cat: 'deleted-via-parent' });
  for (let i = 0; i < 20; i++) doc('EMPLOYEE', e(`R${11 + i}`), 'R', { deleted: true, cat: 'deleted-agree' });
  for (let i = 0; i < 10; i++) doc('APPLICANT', a(`R${4 + i}`), 'R', { deleted: true, cat: 'deleted-agree' });

  // Attendance (4919): all unstamped; 4767 of existing employees, 152 of 3 missing employees.
  M.MISSING = { E: [1, 2, 3, 4, 5].map((i) => pid(`MISSING-EMPLOYEE-${i}`)), C: [1, 2, 3, 4].map((i) => pid(`MISSING-CANDIDATE-${i}`)), D: pid('MISSING-DOCUMENT-1') };
  let an = 0;
  const att = (employeeId, owner, day, hours, orphan = false) => {
    const n = ++an; const r = { n, id: pid(`AT-${n}`), employeeId, owner, date: iso(BASE + day * DAY).slice(0, 10), hours, orphan };
    M.att.push(r); return r;
  };
  const hoursOf = (k) => [8, 7.5, 6.25, null, 8, 4.5][k % 6];
  for (let i = 0; i < 30; i++) for (let d = 0; d < 150; d++) att(e(`R${i}`).id, 'R', d, hoursOf(i + d));      // 4500
  for (let i = 0; i < 3; i++) for (let d = 0; d < 89; d++) att(e(`OC${i}`).id, 'O', d, hoursOf(i + d));     // 267
  [60, 50, 42].forEach((c, i) => { for (let d = 0; d < c; d++) att(M.MISSING.E[i], null, d, hoursOf(i + d), true); }); // 152
  // Attendance documents (10): 8 on live records (stamped R), 2 on orphan records (stamped R, owner unknown).
  const liveR = M.att.filter((r) => r.owner === 'R');
  for (let i = 0; i < 8; i++) doc('ATTENDANCE', { id: liveR[i * 7].id, key: `AT${liveR[i * 7].n}` }, 'R', { cat: 'att-agree' });
  const orph = M.att.filter((r) => r.orphan);
  for (let i = 0; i < 2; i++) doc('ATTENDANCE', { id: orph[i].id, key: `AT${orph[i].n}` }, 'R', { cat: 'att-stored-only' });

  // Financial records (69). Amounts are fictional; every value of the
  // approval's list occurs, in three currencies.
  const AMOUNTS = ['0.00', '1250.50', '-0.01', '0.01', '0.10', '0.20', '12345678.91', '99999999.99', '-1250.50', '10.50', '0.30', '1500.00'];
  const DEDUCT = [null, '0.20', '-12.30', null, '99999999.99', '0.01', null, '12345678.91', '0.10', null, '-0.01', '0.00'];
  const CUR = ['EUR', 'USD', 'ILS'];
  let fn = 0;
  const fin = (owner, stamp, { deleted = false, cat }) => {
    const n = fn++;
    const r = { n, id: pid(`FR-${n}`), ref: `P2A-PR-${String(n + 1).padStart(3, '0')}`, ownerId: owner.id, ownerKey: owner.key, stamp, deleted, cat,
      currency: CUR[n % 3], a: AMOUNTS[n % AMOUNTS.length], b: AMOUNTS[(n + 5) % AMOUNTS.length], c: DEDUCT[n % DEDUCT.length] };
    M.fin.push(r); return r;
  };
  fin(e('RDEL'), 'R', { cat: 'agree-deleted-parent' });
  for (let k = 0; k < 51; k++) fin(e(`R${k % 30}`), 'R', { cat: 'agree' });
  [3, 3, 2, 2, 2, 2].forEach((c, i) => { for (let j = 0; j < c; j++) fin(e(`OC${i}`), 'R', { cat: 'conflict' }); });
  fin(e('OC6'), null, { cat: 'via-parent-other-tenant' });
  fin(e('OC7'), null, { cat: 'via-parent-other-tenant' });
  fin(e('R0'), 'R', { deleted: true, cat: 'deleted' });

  // Other historical orphans (doc 106 §12: representative, inventory 3.6).
  M.orphan = {
    cwa: M.MISSING.C.map((c, i) => ({ id: pid(`CWA-${i}`), candidateId: c })),
    esa: [[0, 0], [0, 1], [1, 0], [2, 0], [3, 0], [4, 0]].map(([m, s], i) => ({ id: pid(`ESA-${i}`), employeeId: M.MISSING.E[m], stage: s })),
    ewa: [0, 1, 3].map((m, i) => ({ id: pid(`EWA-${i}`), employeeId: M.MISSING.E[m] })),
    contractDoc: { id: pid('EC-MISSING-DOC'), employeeId: M.emp.R2.id, documentId: M.MISSING.D },
    contractEmp: { id: pid('EC-MISSING-EMP'), employeeId: M.MISSING.E[4], documentId: null },
  };
  M.alerts = Array.from({ length: 18 }, (_, i) => ({ id: pid(`CA-${i}`), entityId: M.emp[`R${i}`].id }));

  // Personas (fictional users). Role names are the built-in roles; platform
  // authority comes only from a platform_admins row (BD-01).
  const U = (key, role, agency, tenants, pa = null) => { M.users[key] = { key, id: pid(`U-${key}`), email: `p2a.${key.toLowerCase()}@phase2a.test`, role, agency, tenants, pa }; };
  U('CREATOR', 'System Admin', 'R', ['R'], 'OPERATOR');
  U('SUPPORT', 'System Admin', 'R', ['R'], 'SUPPORT');
  U('SUPER', 'System Admin', 'R', ['R'], 'SUPER');
  U('PA_REC', 'Recruiter', 'R', ['R'], 'OPERATOR');
  U('SYSADMIN', 'System Admin', 'R', ['R']);
  U('TADMIN', 'System Admin', 'R', ['R']);
  U('HR', 'HR Manager', 'R', ['R']);
  U('SHARED', 'HR Manager', 'R', ['R']);
  U('FIN', 'Finance', 'R', ['R']);
  U('REC', 'Recruiter', 'R', ['R']);
  U('RO', 'Read Only', 'R', ['R']);
  U('AGHR', 'HR Manager', 'R2', ['R']);
  U('O_HR', 'HR Manager', 'O', ['O']);
  U('MULTI', 'HR Manager', 'R', ['R', 'O:HR Manager']);
  U('MULTI2', 'HR Manager', 'R', ['R', 'O:HR Manager']);   // same memberships; its session is switched to O
  U('NOTENANT', 'System Admin', null, []);

  // Stored reports: the six inventory patterns (3.1) and one test-only
  // finance report of the Finance user (R7, for run/export parity of a
  // tenant-scoped caller). Columns, sorting and filter values are
  // representative assumptions (doc 106 §6); the inventory gives no actual ones.
  const R = (key, o) => { M.reports[key] = { key, id: pid(`RP-${key}`), ...o }; };
  R('R1', { name: 'P2A applicants documents', dataSource: 'applicants_documents', creator: 'CREATOR', tenant: null, visibility: 'PRIVATE',
    columns: ['apId', 'apFirstName', 'apLastName', 'docName', 'docNumber', 'docStatus'], filters: [], sorting: [] });
  R('R2', { name: 'P2A documents with type', dataSource: 'documents_with_type', creator: 'SYSADMIN', tenant: null, visibility: 'PRIVATE',
    columns: ['docName', 'docEntityType', 'docNumber', 'docStatus', 'dtTypeName'], filters: [{ fieldName: 'docEntityType', operator: 'eq', value: 'EMPLOYEE', valueType: 'string' }], sorting: [] });
  R('R3', { name: 'P2A employees (private)', dataSource: 'employees', creator: 'CREATOR', tenant: null, visibility: 'PRIVATE',
    columns: ['id', 'employeeNumber', 'firstName', 'lastName', 'status'], filters: [], sorting: [{ columnName: 'lastName', direction: 'ASC' }] });
  R('R4', { name: 'P2A employees documents', dataSource: 'employees_documents', creator: 'SYSADMIN', tenant: null, visibility: 'PRIVATE',
    columns: ['empId', 'empFirstName', 'empLastName', 'docName', 'docNumber', 'docStatus'], filters: [], sorting: [] });
  R('R5', { name: 'P2A employees (shared)', dataSource: 'employees', creator: 'SYSADMIN', tenant: 'R', visibility: 'SHARED',
    columns: ['id', 'employeeNumber', 'firstName', 'lastName'], filters: [], sorting: [], shares: [['SHARED', 'RUN'], ['O_HR', 'RUN'], ['MULTI', 'RUN'], ['MULTI2', 'RUN']] });
  const FIN_COLS = ['id', 'payrollReference', 'transactionDate', 'currency', 'companyDisbursedAmount', 'employeeOrAgencyPaidAmount', 'deductionAmount', 'entityId'];
  R('R6', { name: 'P2A finance', dataSource: 'finance', creator: 'CREATOR', tenant: 'R', visibility: 'PRIVATE', columns: FIN_COLS, filters: [], sorting: [] });
  R('R7', { name: 'P2A finance (test-only, Finance user)', dataSource: 'finance', creator: 'FIN', tenant: 'R', visibility: 'PRIVATE', columns: FIN_COLS, filters: [], sorting: [], testOnly: true });
  return M;
}

// ── build and remove ───────────────────────────────────────────────────────
export async function buildPhase2aFixture(M) {
  const t0 = Date.now();
  const roleIds = {};
  for (const [label, name] of [['U_A_HR', 'HR Manager'], ['U_A_SYSADMIN', 'System Admin'], ['U_A_FINANCE', 'Finance'], ['U_A_RECRUITER', 'Recruiter'], ['U_A_READONLY', 'Read Only']]) {
    roleIds[name] = (await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids[label]])).roleId;
  }
  const tA = await one(`SELECT slug FROM tenants WHERE id = $1`, [ids.T_A]);
  if (!tA) throw new Error('fixture tenant A missing');
  // Tenants and agencies.
  await cloneMany('tenants', ids.T_A, [
    { id: M.T.R, slug: 'p2a-redwater', name: 'Redwater Staffing (fictional)', customDomain: null, updatedAt: iso(BASE) },
    { id: M.T.O, slug: 'p2a-oakmoor', name: 'Oakmoor Labour (fictional)', customDomain: null, updatedAt: iso(BASE) },
  ]);
  await cloneMany('agencies', ids.AG_A1, [
    { id: M.AG.R, tenantId: M.T.R, name: 'Redwater Main Agency (fictional)', email: 'main@redwater.phase2a.test', managerId: null, parentId: null, isDefault: false, deletedAt: null },
    { id: M.AG.R2, tenantId: M.T.R, name: 'Redwater Partner Agency (fictional)', email: 'partner@redwater.phase2a.test', managerId: null, parentId: null, isDefault: false, deletedAt: null },
    { id: M.AG.O, tenantId: M.T.O, name: 'Oakmoor Agency (fictional)', email: 'main@oakmoor.phase2a.test', managerId: null, parentId: null, isDefault: false, deletedAt: null },
  ]);
  // Users, memberships, tenant roles, platform rows.
  const userPatches = Object.values(M.users).map((u) => ({
    id: u.id, email: u.email, userNumber: null, firstName: 'Fictional', lastName: `P2A ${u.key}`, roleId: roleIds[u.role],
    agencyId: u.agency ? M.AG[u.agency] : ids.AG_NONE, status: 'ACTIVE', updatedAt: iso(BASE),
  }));
  await cloneMany('users', ids.U_A_HR, userPatches);
  const tmPatches = []; const mrRows = []; const paRows = [];
  for (const u of Object.values(M.users)) {
    for (const t of u.tenants) {
      const [tk, roleName] = t.split(':');
      const mid = pid(`TM-${u.key}-${tk}`);
      tmPatches.push({ id: mid, userId: u.id, tenantId: M.T[tk], status: 'ACTIVE' });
      if (roleName) mrRows.push([mid, roleIds[roleName]]);
    }
    if (u.pa) paRows.push([pid(`PA-${u.key}`), u.id, u.pa]);
  }
  await cloneMany('tenant_memberships', ids.TM_U_B_HR_B, tmPatches);
  for (const [mid, rid] of mrRows) await q(`INSERT INTO membership_roles ("membershipId", "roleId") VALUES ($1, $2)`, [mid, rid]);
  for (const [id, uid, level] of paRows) await q(`INSERT INTO platform_admins (id, "userId", level, "grantedBy") VALUES ($1, $2, $3, 'phase2a-fixture')`, [id, uid, level]);

  // Employees and applicants (createdAt distinct, so every order is deterministic).
  await cloneMany('employees', ids.E_A1, M.employees.map((e, i) => ({
    id: e.id, firstName: `Emp${e.key}`, lastName: `P2A-${String(i).padStart(3, '0')}`, email: `p2a.e.${e.key.toLowerCase()}@phase2a.test`,
    employeeNumber: `P2A-E-${e.key}`, leadNumber: null, candidateNumber: null, status: 'ACTIVE', tenantId: e.stamp ? M.T[e.stamp] : null, agencyId: e.agency,
    deletedAt: e.deleted ? iso(BASE - DAY) : null, deletedBy: null, createdAt: iso(BASE - i * 60_000), updatedAt: iso(BASE),
  })));
  await cloneMany('applicants', ids.AP_A_CAND, M.applicants.map((a, i) => ({
    id: a.id, tier: 'CANDIDATE', firstName: `App${a.key}`, lastName: `P2A-${String(i).padStart(3, '0')}`, middleName: null,
    email: `p2a.a.${a.key.toLowerCase()}@phase2a.test`, leadNumber: `P2A-L-${a.key}`, candidateNumber: `P2A-C-${a.key}`,
    convertedToEmployeeId: null, employeeConvertedAt: null, currentWorkflowStageId: null, tenantId: a.stamp ? M.T[a.stamp] : null, agencyId: a.agency,
    deletedAt: a.deleted ? iso(BASE - DAY) : null, deletedBy: null, createdAt: iso(BASE - i * 60_000), updatedAt: iso(BASE),
  })));
  // PR-03 grants of the partner agency: R0 canView, R1 canView = false.
  await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, false), ($4, $5, $3, false, false)`,
    [pid('EAA-R0-R2'), M.emp.R0.id, M.AG.R2, pid('EAA-R1-R2'), M.emp.R1.id]);
  // Attendance: existing employees on the fixture role, orphans on the admin connection (replica mode, one transaction).
  const attPatch = (r) => ({ id: r.id, employeeId: r.employeeId, date: r.date, workingHours: r.hours, tenantId: null, createdAt: iso(BASE + r.n * 1000), updatedAt: iso(BASE) });
  await cloneMany('attendance_records', ids.AT_A1, M.att.filter((r) => !r.orphan).map(attPatch));
  const stages = await q(`SELECT id FROM workflow_stages ORDER BY id LIMIT 2`);
  if (stages.length < 2) throw new Error('fixture has fewer than two workflow stages');
  const approver = M.users.SYSADMIN.id;
  const admin = await adminConnect(readEnvFile().SECFIX_PG_ADMIN_PASSWORD, { database: APPROVED_DATABASES.main });
  try {
    const exec = async (sql, params) => (await admin.query(sql, params)).rows;
    await admin.query('BEGIN');
    await admin.query('SET LOCAL session_replication_role = replica');
    await cloneMany('attendance_records', ids.AT_A1, M.att.filter((r) => r.orphan).map(attPatch), exec);
    await cloneMany('candidate_workflow_assignments', ids.ASG_A_FREE, M.orphan.cwa.map((o) => ({ id: o.id, candidateId: o.candidateId, status: 'ACTIVE', completedAt: null, tenantId: M.T.R })), exec);
    for (const o of M.orphan.esa) await exec(`INSERT INTO employee_stage_approvals (id, "employeeId", "stageId", "approvedById", "approvedAt") VALUES ($1, $2, $3, $4, $5)`, [o.id, o.employeeId, stages[o.stage].id, approver, iso(BASE)]);
    for (const o of M.orphan.ewa) await exec(`INSERT INTO employee_workflow_assignments (id, "employeeId", "workflowId", "currentStageId", status, "tenantId") VALUES ($1, $2, $3, $4, 'ACTIVE', $5)`, [o.id, o.employeeId, ids.WF_A, ids.WF_A_S1, M.T.R]);
    await cloneMany('employment_contracts', ids.C_A1, [M.orphan.contractDoc, M.orphan.contractEmp].map((o) => ({ id: o.id, employeeId: o.employeeId, documentId: o.documentId, terminationDocumentId: null, tenantId: M.T.R, deletedAt: null, updatedAt: iso(BASE) })), exec);
    await admin.query('COMMIT');
  } catch (err) {
    await admin.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { await admin.end(); }

  // Documents.
  const types = await q(`SELECT id FROM document_types WHERE "deletedAt" IS NULL ORDER BY "createdAt", id LIMIT 2`);
  const docPatch = (d) => ({
    id: d.id, name: `P2A ${d.cat} ${d.n}`, docId: null, documentNumber: d.number, entityType: d.ownerType, entityId: d.ownerId,
    documentTypeId: types[d.n % types.length].id, status: 'PENDING', tenantId: d.stamp ? M.T[d.stamp] : null, renewedFromId: null,
    deletedAt: d.deleted ? iso(BASE - DAY) : null, deletedBy: null, archivedAt: null, archivedBy: null, verifiedById: null, verifiedAt: null,
    createdAt: iso(BASE - d.n * 60_000), updatedAt: iso(BASE),
  });
  await cloneMany('documents', ids.D_A1, M.docs.filter((d) => d.ownerType !== 'ATTENDANCE').map(docPatch));
  await cloneMany('documents', ids.D_C_ATT_A, M.docs.filter((d) => d.ownerType === 'ATTENDANCE').map(docPatch));
  // Financial records.
  await cloneMany('financial_records', ids.FR_C_A, M.fin.map((r) => ({
    id: r.id, entityType: 'EMPLOYEE', entityId: r.ownerId, applicantId: null, currency: r.currency, payrollReference: r.ref, description: P2A_MARK,
    companyDisbursedAmount: r.a, employeeOrAgencyPaidAmount: r.b, deductionAmount: r.c, tenantId: r.stamp ? M.T[r.stamp] : null, batchId: null,
    deletedAt: r.deleted ? iso(BASE - DAY) : null, deletedBy: null, deletionReason: null,
    transactionDate: iso(BASE + r.n * DAY), createdAt: iso(BASE - r.n * 60_000), updatedAt: iso(BASE),
  })));
  // Compliance alerts (unstamped, owner via employee), one vehicle (stamped R) with one unstamped maintenance record.
  const sev = (await one(`SELECT enumlabel FROM pg_enum WHERE enumtypid = '"AlertSeverity"'::regtype ORDER BY enumsortorder LIMIT 1`)).enumlabel;
  const st = (await one(`SELECT enumlabel FROM pg_enum WHERE enumtypid = '"AlertStatus"'::regtype ORDER BY enumsortorder LIMIT 1`)).enumlabel;
  for (const c of M.alerts) {
    await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "alertType", severity, message, status, "tenantId", "createdAt", "updatedAt")
      VALUES ($1, 'EMPLOYEE', $2, 'DOCUMENT_EXPIRY', $3, 'P2A synthetic alert', $4, NULL, $5, $5)`, [c.id, c.entityId, sev, st, iso(BASE)]);
  }
  M.vehicle = pid('VH-R'); M.maintenance = pid('MR-R');
  await cloneMany('vehicles', ids.VH_C_A, [{ id: M.vehicle, registrationNumber: 'P2A-VH-1', vin: null, tenantId: M.T.R, updatedAt: iso(BASE) }]);
  await q(`INSERT INTO maintenance_records (id, "vehicleId", status, cost, description, "tenantId", "createdAt", "updatedAt") VALUES ($1, $2, 'SCHEDULED', 125.5, 'P2A synthetic maintenance', NULL, $3, $3)`, [M.maintenance, M.vehicle, iso(BASE)]);

  // Stored reports.
  for (const [i, r] of Object.values(M.reports).entries()) {
    await q(`INSERT INTO reports (id, name, description, "dataSource", "createdById", "tenantId", visibility, "createdAt", "updatedAt")
      VALUES ($1, $2, 'Phase 2A synthetic stored report', $3, $4, $5, $6, $7, $7)`,
      [r.id, r.name, r.dataSource, M.users[r.creator].id, r.tenant ? M.T[r.tenant] : null, r.visibility, iso(BASE - (10 - i) * DAY)]);
    for (const [p, c] of r.columns.entries()) {
      await q(`INSERT INTO report_columns (id, "reportId", "columnName", "displayName", position) VALUES ($1, $2, $3, $4, $5)`, [pid(`RC-${r.key}-${p}`), r.id, c, c, p]);
    }
    for (const [p, f] of r.filters.entries()) {
      await q(`INSERT INTO report_filters (id, "reportId", "fieldName", operator, value, "valueType") VALUES ($1, $2, $3, $4, $5, $6)`, [pid(`RF-${r.key}-${p}`), r.id, f.fieldName, f.operator, f.value, f.valueType]);
    }
    for (const [p, s] of r.sorting.entries()) {
      await q(`INSERT INTO report_sorting (id, "reportId", "columnName", direction, position) VALUES ($1, $2, $3, $4, $5)`, [pid(`RS-${r.key}-${p}`), r.id, s.columnName, s.direction, p]);
    }
    for (const [u, perm] of r.shares ?? []) {
      await q(`INSERT INTO report_shares ("reportId", "userId", permission, "grantedById") VALUES ($1, $2, $3, $4)`, [r.id, M.users[u].id, perm, M.users[r.creator].id]);
    }
  }
  return { ms: Date.now() - t0 };
}

/** Remove every Phase 2A row (after the measurement window). Children first. */
export async function removePhase2aFixture(M) {
  const userIds = Object.values(M.users).map((u) => u.id);
  const reportIds = Object.values(M.reports).map((r) => r.id);
  await q(`DELETE FROM report_shares WHERE "reportId" = ANY($1::text[])`, [reportIds]);
  await q(`DELETE FROM report_sorting WHERE "reportId" = ANY($1::text[])`, [reportIds]);
  await q(`DELETE FROM report_filters WHERE "reportId" = ANY($1::text[])`, [reportIds]);
  await q(`DELETE FROM report_columns WHERE "reportId" = ANY($1::text[])`, [reportIds]);
  await q(`DELETE FROM reports WHERE id = ANY($1::text[])`, [reportIds]);
  await q(`DELETE FROM maintenance_records WHERE id = $1`, [M.maintenance]);
  await q(`DELETE FROM vehicles WHERE id = $1`, [M.vehicle]);
  await q(`DELETE FROM compliance_alerts WHERE id = ANY($1::text[])`, [M.alerts.map((c) => c.id)]);
  await q(`DELETE FROM financial_records WHERE id = ANY($1::text[])`, [M.fin.map((r) => r.id)]);
  await q(`DELETE FROM documents WHERE id = ANY($1::text[])`, [M.docs.map((d) => d.id)]);
  await q(`DELETE FROM employment_contracts WHERE id = ANY($1::text[])`, [[M.orphan.contractDoc.id, M.orphan.contractEmp.id]]);
  await q(`DELETE FROM employee_workflow_assignments WHERE id = ANY($1::text[])`, [M.orphan.ewa.map((o) => o.id)]);
  await q(`DELETE FROM employee_stage_approvals WHERE id = ANY($1::text[])`, [M.orphan.esa.map((o) => o.id)]);
  await q(`DELETE FROM candidate_workflow_assignments WHERE id = ANY($1::text[])`, [M.orphan.cwa.map((o) => o.id)]);
  await q(`DELETE FROM attendance_records WHERE id = ANY($1::text[])`, [M.att.map((r) => r.id)]);
  await q(`DELETE FROM employee_agency_access WHERE id = ANY($1::text[])`, [[pid('EAA-R0-R2'), pid('EAA-R1-R2')]]);
  await q(`DELETE FROM applicants WHERE id = ANY($1::text[])`, [M.applicants.map((a) => a.id)]);
  await q(`DELETE FROM employees WHERE id = ANY($1::text[])`, [M.employees.map((e) => e.id)]);
  // Sessions and audit rows written by the logins of the fictional users.
  for (const t of await q(`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND array_length(c.conkey, 1) = 1`)) {
    if (['users'].includes(t.tbl.replace(/"/g, ''))) continue;
    await q(`DELETE FROM ${t.tbl} WHERE "${t.col}" = ANY($1::text[])`, [userIds]).catch(() => {});
  }
  await q(`DELETE FROM platform_admins WHERE "userId" = ANY($1::text[])`, [userIds]);
  await q(`DELETE FROM membership_roles WHERE "membershipId" IN (SELECT id FROM tenant_memberships WHERE "userId" = ANY($1::text[]))`, [userIds]);
  await q(`DELETE FROM tenant_memberships WHERE "userId" = ANY($1::text[])`, [userIds]);
  await q(`DELETE FROM users WHERE id = ANY($1::text[])`, [userIds]);
  await q(`DELETE FROM agencies WHERE id = ANY($1::text[])`, [Object.values(M.AG)]);
  await q(`DELETE FROM tenants WHERE id = ANY($1::text[])`, [Object.values(M.T)]);
}
