// Local pilot (TempWorks Software2), §3 "tenant isolation first": an
// independent API isolation matrix over the synthetic fixture.
//
// The expectation does not come from application code. Every table with a
// "tenantId" column is read directly from the fixture database into an
// id -> tenant map. A row whose own stamp is NULL is attributed through its
// owner (employeeId / applicantId / agencyId), the BD-09 read-time rule, and
// is reported in its own bucket, so the BD-09 cases stay visible. Each
// account then calls every list, counter, search and dashboard endpoint, and
// EVERY string anywhere in the JSON response is looked up in the map.
//
//   foreign      an id whose tenant is not the session tenant      -> FAIL
//   unstamped    NULL stamp, owner in the session tenant (BD-09)    -> OBSERVED
//   unattributed NULL stamp, no owner tenant either (BD-09 triage)  -> FAIL for a
//                non-platform caller (fail-closed rule), else OBSERVED
//   global       NULL stamp in a shared-template table (workflows,
//                workflow_stages: BD-06 global templates, read-only)   -> allowed
//   member-ref   a foreign agency id inside a /users row of a user who is
//                an ACTIVE member of the session tenant (home agency)   -> FAIL
//
// `?tenantScope=all` calls allow every tenant in which the caller holds an
// ACTIVE membership. Platform accounts are recorded (OBSERVED), not judged:
// their cross-tenant scope is governed by approved platform grants.
// After the main pass: tenant switch (the old tenant must disappear), and
// logout (the old token must be refused everywhere).
//   node test/browser/pilot-isolation-matrix.mjs <out-dir>
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api, ids, login, switchTenant } from '../security/lib/http.mjs';
import { WORK_DIR } from '../security/lib/paths.mjs';
import { q, closeDb } from '../security/lib/db.mjs';
import { docTypes, document } from '../security/lib/phase2.mjs';

const OUT = resolve(process.argv[2] || '/tmp/tw-pilot-isolation');
mkdirSync(OUT, { recursive: true });

const ENDPOINTS = [
  '/employees?limit=200', '/employees?limit=200&search=Secfixson', '/employees?limit=200&status=ACTIVE', '/employees/kpis',
  '/applicants?limit=200', '/applicants?limit=200&tier=CANDIDATE', '/applicants?limit=200&search=Secfixson',
  '/documents?limit=200', '/documents?limit=200&status=EXPIRED', '/documents?limit=200&archived=true', '/documents?limit=200&search=Secfixson',
  '/documents/counters', '/documents/counters?tenantScope=all', '/documents/kpis', '/documents/expiring',
  '/reports/dashboard', '/reports', '/compliance/dashboard', '/compliance/alerts', '/compliance/expiring-documents',
  '/workflows', '/workflows/unassigned-candidates', '/workflow/overview', '/workflow/stages', '/workflow/work-permits', '/workflow/visas',
  '/profile-notes/reminders', '/appointments', '/appointments/responsible-options',
  '/notifications', '/notifications/unread-count',
  '/attendance/employees', '/attendance/locked-periods',
  '/finance', '/agencies', '/users', '/recycle-bin', '/recycle-bin/counts', '/logs', '/logs/stats',
  '/document-procurements', '/vehicles', '/company-profiles', '/job-ads',
];
// Fixed route contract for profile A. Any unexpected denial, authentication
// error, validation error or missing positive control fails the matrix.
const denials = {
  "READONLY": [
    "/attendance/employees",
    "/attendance/locked-periods",
    "/company-profiles",
    "/finance",
    "/job-ads",
    "/logs",
    "/logs/stats",
    "/recycle-bin",
    "/recycle-bin/counts",
    "/users",
    "/vehicles",
    "/workflows/unassigned-candidates"
  ],
  "AGENCY": [
    "/appointments",
    "/appointments/responsible-options",
    "/attendance/employees",
    "/attendance/locked-periods",
    "/company-profiles",
    "/compliance/alerts",
    "/compliance/dashboard",
    "/compliance/expiring-documents",
    "/document-procurements",
    "/documents",
    "/documents/counters",
    "/documents/expiring",
    "/documents/kpis",
    "/employees",
    "/employees/kpis",
    "/finance",
    "/job-ads",
    "/logs",
    "/logs/stats",
    "/recycle-bin",
    "/recycle-bin/counts",
    "/reports",
    "/reports/dashboard",
    "/vehicles",
    "/workflow/overview",
    "/workflow/stages",
    "/workflow/visas",
    "/workflow/work-permits",
    "/workflows",
    "/workflows/unassigned-candidates"
  ],
  "RECRUITER": [
    "/company-profiles",
    "/finance",
    "/recycle-bin",
    "/recycle-bin/counts",
    "/users",
    "/vehicles"
  ],
  "COMPLIANCE": [
    "/finance",
    "/job-ads",
    "/users",
    "/workflows/unassigned-candidates"
  ],
  "FINANCE": [
    "/job-ads",
    "/attendance/employees",
    "/attendance/locked-periods",
    "/compliance/alerts",
    "/compliance/dashboard",
    "/compliance/expiring-documents",
    "/document-procurements",
    "/documents",
    "/documents/counters",
    "/documents/expiring",
    "/documents/kpis",
    "/recycle-bin",
    "/recycle-bin/counts",
    "/users",
    "/vehicles",
    "/workflow/overview",
    "/workflow/stages",
    "/workflow/visas",
    "/workflow/work-permits",
    "/workflows",
    "/workflows/unassigned-candidates"
  ]
};
const sample = JSON.parse(readFileSync(join(WORK_DIR, 'server', 'pilot-sample.json'), 'utf8'));
const owned = ['/profile-notes/reminders', '/document-procurements'];
function route(ep, tenant) {
  return owned.includes(ep) ? ep+'?ownerType=EMPLOYEE&ownerId='+ids['E_'+tenant+'1'] : ep;
}
const ACCOUNTS = [
  // label, company (login tenant), judged?
  ['U_A_READONLY', 'A', true], ['U_A_HR', 'A', true], ['U_A_RECRUITER', 'A', true], ['U_A_COMPLIANCE', 'A', true],
  ['U_A_FINANCE', 'A', true], ['U_A_AGENCY', 'A', true], ['U_A_SYSADMIN', 'A', true],
  ['U_B_HR', 'B', true], ['U_B_SYSADMIN', 'B', true], ['U_MULTI', 'A', true], ['U_DIFFROLE', 'A', true],
  ['U_PA_OPERATOR', 'A', false], ['U_PLATFORM', 'A', false],
];

// ── independent expectation: id -> tenant, from the database itself ────────
const tenantName = {}; for (const k of ['A', 'B', 'C']) tenantName[ids[`T_${k}`]] = k;
const map = new Map();        // id -> { table, tenant, via }
const conflicts = new Map();  // id -> stamp tenant differs from owner tenant (BD-09 case 3)
const nullRows = [];
async function buildMap() {
  const tables = (await q(`SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.columns i ON i.table_schema = c.table_schema AND i.table_name = c.table_name AND i.column_name = 'id'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND c.table_name <> 'users' ORDER BY 1`)).map((r) => r.table_name);
  const owner = {};
  for (const [t, col] of [['employees', 'employeeId'], ['applicants', 'applicantId'], ['agencies', 'agencyId']]) {
    for (const r of await q(`SELECT id, "tenantId" FROM "${t}"`)) owner[`${col}:${r.id}`] = r.tenantId;
  }
  for (const t of tables) {
    const cols = new Set((await q(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [t])).map((r) => r.column_name));
    const extra = ['employeeId', 'applicantId', 'agencyId', 'entityType', 'entityId'].filter((c) => cols.has(c));
    const rows = await q(`SELECT id::text AS id, "tenantId"${extra.map((c) => `, "${c}"::text AS "${c}"`).join('')} FROM "${t}"`);
    for (const r of rows) {
      let tenant = r.tenantId; let via = 'stamp';
      // Owner by entity reference (documents: entityType + entityId).
      const ent = r.entityType === 'EMPLOYEE' ? owner[`employeeId:${r.entityId}`] : r.entityType === 'APPLICANT' ? owner[`applicantId:${r.entityId}`] : undefined;
      if (tenant && ent && ent !== tenant) conflicts.set(r.id, { table: t, stamp: tenantName[tenant] ?? tenant, owner: tenantName[ent] ?? ent });
      if (!tenant) {
        if (ent) { tenant = ent; via = 'owner:entity'; }
        for (const c of ['employeeId', 'applicantId', 'agencyId'].filter((x) => extra.includes(x))) { if (tenant) break; const o = r[c] && owner[`${c}:${r[c]}`]; if (o) { tenant = o; via = `owner:${c}`; } }
        if (!tenant) via = 'none';
        nullRows.push({ table: t, id: r.id, via, tenant: tenant ? tenantName[tenant] ?? tenant : null });
      }
      map.set(r.id, { table: t, tenant, via });
    }
  }
  return tables;
}

function stringsIn(v, out = new Set()) {
  if (typeof v === 'string') { if (v.length >= 8 && v.length <= 64) out.add(v); }
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { stringsIn(k, out); stringsIn(x, out); }
  return out;
}
async function memberships(userId) {
  return (await q(`SELECT "tenantId" FROM tenant_memberships WHERE "userId"=$1 AND status='ACTIVE'`, [userId]).catch(() => [])).map((r) => r.tenantId);
}

const cells = [];
const GLOBAL_TABLES = new Set(['workflows', 'workflow_stages']);
let memberHomeAgencies = new Set();
async function probe(label, sessionTenant, token, judged, phase) {
  const active = await memberships(ids[label]);
  // Home agencies of the users who are ACTIVE members of the session tenant.
  memberHomeAgencies = new Set((await q(`SELECT DISTINCT u."agencyId" FROM users u JOIN tenant_memberships m ON m."userId" = u.id AND m.status = 'ACTIVE' WHERE m."tenantId" = $1 AND u."agencyId" IS NOT NULL`, [sessionTenant])).map((r) => r.agencyId));
  const tenant = tenantName[sessionTenant];
  const role = label === 'U_DIFFROLE' && tenant === 'B' ? 'READONLY' : label.replace(/^U_[AB]_/, '');
  for (const path of ENDPOINTS) {
    const ep = route(path, tenant);
    const expected = denials[role]?.includes(path.split('?')[0]) ? 403 : 200;
    const allowed = new Set(ep.includes('tenantScope=all') ? active : [sessionTenant]);
    const r = await api('GET', ep, { token });
    const cell = { phase, account: label, session: tenantName[sessionTenant] ?? sessionTenant, endpoint: ep, expected, status: r.status, idsMatched: 0, foreign: [], unstamped: [], unattributed: [] };
    if (r.status >= 200 && r.status < 300) {
      for (const s of stringsIn(r.body)) {
        const m = map.get(s); if (!m) continue;
        cell.idsMatched++;
        if (m.via === 'none' && GLOBAL_TABLES.has(m.table)) { cell.global = (cell.global ?? 0) + 1; continue; }
        if (m.via === 'none') cell.unattributed.push({ table: m.table, id: s });
        else if (!allowed.has(m.tenant) && ep.startsWith('/users') && m.table === 'agencies' && memberHomeAgencies.has(s)) (cell.memberRefs ??= []).push({ table: m.table, id: s, tenant: tenantName[m.tenant] ?? m.tenant });
        else if (!allowed.has(m.tenant)) cell.foreign.push({ table: m.table, id: s, tenant: tenantName[m.tenant] ?? m.tenant, via: m.via });
        else if (m.via !== 'stamp') cell.unstamped.push({ table: m.table, id: s, via: m.via });
        if (conflicts.has(s)) (cell.conflicts ??= []).push({ id: s, ...conflicts.get(s) });
      }
    }
    const anchors = {
      '/employees?limit=200&status=ACTIVE': ids['E_'+tenant+'1'],
      '/employees?limit=200&search=Secfixson': ids['E_'+tenant+'1'],
      '/job-ads': sample.jobs[tenant], '/vehicles': ids['VH_C_'+tenant],
      ...(tenant === 'A' ? { '/profile-notes/reminders':sample.reminder,
        '/document-procurements':sample.procurement, '/documents?limit=200':sample.preview } : {}),
    };
    if (['U_A_HR','U_B_HR'].includes(label) && Object.hasOwn(anchors,path)) {
      cell.anchorFound = !!anchors[path] && stringsIn(r.body).has(anchors[path]);
    }
    if (r.status !== expected || cell.anchorFound === false) {
      cell.outcome = 'FAIL'; cells.push(cell); continue;
    }
    if (judged && !cell.foreign.length && !cell.unattributed.length && cell.memberRefs?.length) { cell.outcome = 'FAIL'; cells.push(cell); continue; }
    cell.outcome = !judged ? 'OBSERVED'
      : (cell.foreign.length || cell.unattributed.length) ? 'FAIL'
      : r.status >= 500 ? 'FAIL'
      : cell.unstamped.length ? 'PASS_BD09_ATTRIBUTED' : 'PASS';
    cells.push(cell);
  }
}

const summary = { startedAt: new Date().toISOString() };
try {
  // The three BD-09 cases, made explicit with synthetic rows (D_NULL is the
  // fixture's own unattributable document):
  //   1 NULL stamp, owner employee in A     -> A only (read-time attribution)
  //   2 NULL stamp, owner without a tenant  -> no tenant user (fail closed)
  //   3 stamp A, owner employee in B        -> recorded per cell (conflict)
  const t = await docTypes();
  summary.bd09 = {
    case1: await document('LP_BD09_NULL_OWNER_A', { tenant: null, ownerId: ids.E_A1, typeId: t.X, status: 'VERIFIED' }),
    case2: ids.D_NULL,
    case3: await document('LP_BD09_CONFLICT_A_B', { tenant: 'A', ownerId: ids.E_B1, typeId: t.X, status: 'VERIFIED' }),
  };
  summary.tables = await buildMap();
  summary.mappedIds = map.size;
  summary.nullStampedRows = nullRows;
  for (const [label, t, judged] of ACCOUNTS) {
    const l = await login(label);
    if (!l.accessToken) { cells.push({ phase: 'main', account: label, endpoint: '(login)', status: l.status, outcome: 'BLOCKED' }); continue; }
    await probe(label, ids[`T_${t}`], l.accessToken, judged, 'main');
  }
  // Tenant switch: after switching A -> B nothing of A may remain.
  for (const label of ['U_MULTI', 'U_DIFFROLE']) {
    const l = await login(label);
    const sw = l.accessToken && await switchTenant(l.accessToken, ids.T_B);
    if (!sw?.accessToken) { cells.push({ phase: 'switch', account: label, endpoint: '(switch)', status: sw?.status, outcome: 'BLOCKED' }); continue; }
    await probe(label, ids.T_B, sw.accessToken, true, 'after-switch-to-B');
  }
  // Intentional invalid requests are negative controls, never read successes.
  for (const tenant of ['A','B']) {
    const account = 'U_'+tenant+'_HR';
    const token = (await login(account)).accessToken;
    for (const endpoint of [...owned, '/employees?limit=200&status=ALL']) {
      const r = await api('GET', endpoint, {token});
      cells.push({phase:'malformed',account,endpoint,status:r.status,expected:400,outcome:r.status===400?'EXPECTED_REJECTION':'FAIL'});
    }
    for (const path of owned) {
      const endpoint = route(path,tenant==='A'?'B':'A');
      const r = await api('GET',endpoint,{token});
      const data = r.body?.data ?? r.body;
      const denied = [403,404].includes(r.status) || (r.status===200 && Array.isArray(data) && !data.length);
      cells.push({phase:'foreign-owner',account,endpoint,status:r.status,expected:'deny or empty list',outcome:denied?'EXPECTED_REJECTION':'FAIL'});
    }
  }
  // Logout: the old token is refused on every endpoint.
  {
    const l = await login('U_A_HR');
    const lo = await api('POST', '/auth/logout', { token: l.accessToken, body: {} });
    for (const path of ENDPOINTS) {
      const ep = route(path,'A');
      const r = await api('GET', ep, { token: l.accessToken });
      cells.push({ phase: 'after-logout', account: 'U_A_HR', endpoint: ep, status: r.status, logoutStatus: lo.status, expected:401, outcome: [200,201,204].includes(lo.status) && r.status === 401 ? 'PASS' : 'FAIL' });
    }
  }
} catch (e) {
  summary.error = e.stack;
} finally {
  await closeDb().catch(() => {});
}
const count = (o) => cells.filter((c) => c.outcome === o).length;
summary.counts = Object.fromEntries(['PASS', 'EXPECTED_REJECTION', 'PASS_BD09_ATTRIBUTED', 'FAIL', 'OBSERVED', 'OBSERVED_MEMBER_HOME_AGENCY', 'BLOCKED'].map((o) => [o, count(o)]));
summary.cells = cells.length;

// BD-09 visibility per account (main pass), from the cells themselves.
summary.bd09Visibility = {};
for (const c of cells.filter((x) => x.phase === 'main' && x.status === 200 && x.endpoint.startsWith('/documents?'))) {
  const v = (summary.bd09Visibility[c.account] ??= { case1: false, case2: false, case3: false });
  const seen = new Set([...(c.unstamped ?? []), ...(c.unattributed ?? []), ...(c.foreign ?? []), ...(c.conflicts ?? [])].map((x) => x.id));
  for (const k of ['case1', 'case2', 'case3']) if (seen.has(summary.bd09?.[k])) v[k] = true;
}
writeFileSync(join(OUT, 'isolation-matrix.json'), JSON.stringify({ ...summary, cells }, null, 2));
console.log('BD-09 visibility (documents lists):', JSON.stringify(summary.bd09Visibility));
for (const c of cells.filter((x) => x.outcome === 'FAIL' || x.outcome === 'BLOCKED')) {
  console.log(`${c.outcome} ${c.phase} ${c.account}@${c.session ?? ''} ${c.endpoint} HTTP ${c.status} foreign=${JSON.stringify(c.foreign?.slice(0, 4) ?? [])} unattributed=${c.unattributed?.length ?? 0}`);
}
console.log('NULL-stamped rows (BD-09):', JSON.stringify(nullRows.map((r) => `${r.table}:${r.via}:${r.tenant}`)));
console.log('SUMMARY', JSON.stringify(summary.counts), 'cells', cells.length, summary.error ? `ERROR ${summary.error.split('\n')[0]}` : '');
process.exitCode = summary.error || count('FAIL') || count('BLOCKED') ? 1 : 0;
