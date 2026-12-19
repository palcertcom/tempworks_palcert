// Phase 2A — synthetic report compatibility and historical data preservation
// testing (doc 106; authorization "Phase 2A … ONLY", 2026-12-18). Test-only:
// no application source, schema, migration, configuration or flag changes.
//
// A deterministic fictional fixture (lib/phase2a-fixture.mjs) reproduces the
// aggregate shape of the supplied read-only inventory (doc 106 §4) in the
// disposable secfix database. Three behaviours are compared on it:
//
//   A  the historical engine at 1a0280f (lib/historical-engine.mjs: its own
//      SQL and access checks, loaded from git history, in-process);
//   B  the candidate default engine at the Phase 1 baseline with
//      TENANT_SAFE_REPORTS_ENABLED OFF — over HTTP (the real server of the
//      suite, which refuses that flag) and in-process;
//   C  the candidate tenant-safe runtime, by direct test-only invocation of
//      its implementation (ReportsService.executeReportTenantSafe inside a
//      request context), with the service's flag stub OFF: the flag is never
//      activated and no configuration is changed.
//
// Security and tenant isolation take precedence over historical parity: no
// test expects a broader result to reach parity. Where the engines differ for
// a reason that is a product decision, a decision probe records it
// (OBSERVED, never pass or fail). Group G proves that nothing of the data the
// tests read changed: the fixture is built and removed outside that window.
import { pdfTable } from '../lib/pdf-table.mjs';
import { after, before } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids, api, payloadOf, listOf, switchTenant } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { DIST_DIR, WORK_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';
import { P2A_MARK, phase2aModel, buildPhase2aFixture, removePhase2aFixture } from '../lib/phase2a-fixture.mjs';
import { loadHistoricalReportsService } from '../lib/historical-engine.mjs';

const M = phase2aModel();
const X = {};            // loaded modules
const TOK = {};          // HTTP tokens per persona (MULTI_O: switched to tenant O)
const EVID = { counts: {}, http: {}, safe: {}, diffs: {}, preservation: {}, fixture: {} };
let pool, prisma, D, ExcelJS, S0;

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);
const FLAGS_OFF = { tenantSafeReportsEnabled: () => false, tenantContextRequiredForSafeReports: () => true };

// ── Data preservation (group G) ────────────────────────────────────────────
const PRESERVED_TABLES = ['tenants', 'agencies', 'employees', 'applicants', 'documents', 'financial_records', 'attendance_records', 'compliance_alerts',
  'vehicles', 'maintenance_records', 'reports', 'report_columns', 'report_filters', 'report_sorting', 'report_shares', 'employee_agency_access',
  'tenant_memberships', 'membership_roles', 'platform_admins', 'candidate_workflow_assignments', 'employee_stage_approvals',
  'employee_workflow_assignments', 'employment_contracts', 'roles', 'role_permissions', 'permissions', 'document_types'];
async function snapshot() {
  const tables = {};
  for (const t of PRESERVED_TABLES) {
    // Whole rows as JSON (timestamps keep their full stored precision), in a
    // total order independent of physical order; SHA-256 over all of them.
    tables[t] = await one(`SELECT count(*)::int AS n, encode(sha256(convert_to(coalesce(string_agg(x.j, E'\\n' ORDER BY x.j), ''), 'UTF8')), 'hex') AS sha
      FROM (SELECT to_jsonb(t)::text AS j FROM "${t}" t) x`);
  }
  const schema = await one(`SELECT encode(sha256(convert_to(string_agg(x.s, E'\\n' ORDER BY x.s), 'UTF8')), 'hex') AS sha, count(*)::int AS n FROM (
      SELECT 'col ' || c.table_name || '.' || c.column_name || ' ' || c.data_type || ' ' || coalesce(c.character_maximum_length::text, '') || ' ' || coalesce(c.numeric_precision::text, '') || ',' || coalesce(c.numeric_scale::text, '') || ' ' || c.is_nullable || ' ' || coalesce(c.column_default, '') || ' ' || coalesce(c.generation_expression, '') AS s
        FROM information_schema.columns c WHERE c.table_schema = 'public'
      UNION ALL SELECT 'con ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) || ' validated=' || convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace
      UNION ALL SELECT 'idx ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL SELECT 'trg ' || tgrelid::regclass::text || ' ' || tgname || ' ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
      UNION ALL SELECT 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY t.typname
      UNION ALL SELECT 'seq ' || sequencename || ' ' || data_type || ' ' || increment_by FROM pg_sequences WHERE schemaname = 'public'
    ) x`);
  // P2A-specific detail: every tenant stamp, amount, orphan reference, report definition and deletedAt.
  const detail = {
    stamps: await one(`SELECT encode(sha256(convert_to(string_agg(k, E'\\n' ORDER BY k), 'UTF8')), 'hex') AS sha FROM (
        SELECT 'e ' || id || ' ' || coalesce("tenantId", '-') || ' ' || coalesce("deletedAt"::text, '-') AS k FROM employees WHERE id = ANY($1::text[])
        UNION ALL SELECT 'a ' || id || ' ' || coalesce("tenantId", '-') || ' ' || coalesce("deletedAt"::text, '-') FROM applicants WHERE id = ANY($2::text[])
        UNION ALL SELECT 'd ' || id || ' ' || coalesce("tenantId", '-') || ' ' || coalesce("deletedAt"::text, '-') FROM documents WHERE id = ANY($3::text[])
        UNION ALL SELECT 'f ' || id || ' ' || coalesce("tenantId", '-') || ' ' || coalesce("deletedAt"::text, '-') || ' ' || "companyDisbursedAmount"::text || ' ' || "employeeOrAgencyPaidAmount"::text || ' ' || coalesce("deductionAmount"::text, '-') FROM financial_records WHERE id = ANY($4::text[])
        UNION ALL SELECT 't ' || id || ' ' || "employeeId" || ' ' || coalesce("tenantId", '-') || ' ' || coalesce("workingHours"::text, '-') FROM attendance_records WHERE id = ANY($5::text[])
      ) z`, [M.employees.map((e) => e.id), M.applicants.map((a) => a.id), M.docs.map((d) => d.id), M.fin.map((f) => f.id), M.att.map((r) => r.id)]),
  };
  return { tables, schema, detail };
}

// ── callers (as JwtStrategy builds them for POST run / preview / export) ───
function caller(key, tenantKey) {
  const u = M.users[key];
  const t = tenantKey === undefined ? (u.tenants[0]?.split(':')[0] ?? null) : tenantKey;
  // agencyIsSystem: platform authority (a platform_admins row whose level
  // covers the request; run, preview and export are @PlatformAction('SUPPORT')).
  return { id: u.id, email: u.email, role: u.role, agencyId: u.agency ? M.AG[u.agency] : ids.AG_NONE, agencyIsSystem: !!u.pa, platformLevel: u.pa, tenantId: t ? M.T[t] : null };
}
const tenantSnap = (tid) => ({ id: tid, slug: tid === M.T.R ? 'p2a-redwater' : 'p2a-oakmoor', name: 'fictional', status: 'ACTIVE', region: 'eu' });
const errOf = (e) => ({ status: e?.getStatus?.() ?? 500, code: e?.getResponse?.()?.code ?? null, message: String(e?.message ?? e).slice(0, 200) });

/** One page of a report in one engine: hist (1a0280f), def (default, flag OFF), safe (direct invocation). */
async function page(engine, report, c, { pageNo = 1, limit = 1000, cap } = {}) {
  try {
    if (engine === 'hist') return { out: await new X.HistRS(prisma, FLAGS_OFF).executeReport(report, { page: pageNo, limit }) };
    const svc = new X.RS(prisma, FLAGS_OFF);
    if (engine === 'def') return { out: await svc.executeReport(report, { page: pageNo, limit }, c, cap ?? limit) };
    const user = { id: c.id, email: c.email, permissions: [], agencyIds: c.agencyId ? [c.agencyId] : [], platformAdmin: !!c.agencyIsSystem };
    const ctx = { requestId: 'p2a', user, ...(c.tenantId ? { tenant: tenantSnap(c.tenantId) } : {}) };
    return { out: await X.withRequestContext(ctx, () => svc.executeReportTenantSafe(report, { page: pageNo, limit }, c, cap ?? limit)) };
  } catch (e) { return { err: errOf(e) }; }
}
/** Every row, page by page (1,000 a page: the run cap of every engine). */
async function all(engine, report, c) {
  const rows = []; let first; let pages = 0;
  for (let p = 1; p <= 40; p++) {
    const r = await page(engine, report, c, { pageNo: p, limit: 1000 });
    if (r.err) return r;
    if (!first) first = r.out;
    pages++; rows.push(...r.out.rows);
    if (r.out.rows.length < 1000) break;
  }
  return { out: { ...first, rows, pages } };
}
const loadReport = (key) => new X.RS(prisma, FLAGS_OFF).loadReportRaw(M.reports[key].id);
const asDefinition = (report, patch = {}) => ({ ...report, id: '__p2a__', ...patch });
const col = (columnName, extra = {}) => ({ columnName, displayName: columnName, isGrouped: false, isAggregated: false, aggregationType: null, ...extra });

// ── model-derived expectations ─────────────────────────────────────────────
const set = (xs) => new Set(xs);
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const diffOf = (a, b) => ({ missing: [...b].filter((x) => !a.has(x)).length, extra: [...a].filter((x) => !b.has(x)).length });
const FIN = {
  all68: set(M.fin.filter((f) => !f.deleted).map((f) => f.id)),
  r52: set(M.fin.filter((f) => !f.deleted && f.stamp === 'R' && f.cat !== 'conflict').map((f) => f.id)),
  o2: set(M.fin.filter((f) => f.cat === 'via-parent-other-tenant').map((f) => f.id)),
  conflict14: set(M.fin.filter((f) => f.cat === 'conflict').map((f) => f.id)),
  deleted: M.fin.find((f) => f.deleted).id,
  deletedParent: M.fin.find((f) => f.cat === 'agree-deleted-parent').id,
};
const finById = new Map(M.fin.map((f) => [f.id, f]));
const P2A_EMP = new Map(M.employees.map((e) => [e.id, e]));
const P2A_APP = new Map(M.applicants.map((a) => [a.id, a]));
const docTenant = (d) => {
  const owner = d.ownerType === 'EMPLOYEE' ? P2A_EMP.get(d.ownerId)?.owner : d.ownerType === 'APPLICANT' ? P2A_APP.get(d.ownerId)?.owner : null;
  if (d.stamp && owner && d.stamp !== owner) return '!conflict';
  return d.stamp ?? owner ?? null;
};
const grantsR2 = new Set([M.emp.R0.id]); // canView grant to the partner agency (R1's grant has canView = false)
/** Expected parent → document numbers of a person+documents report (null: the parent without any joined document). */
function expectedJoin(ownerType, scope, { agencyScope = null } = {}) {
  const people = ownerType === 'EMPLOYEE' ? M.employees : M.applicants;
  const out = new Map();
  for (const p of people) {
    if (p.deleted) continue;
    if (scope !== 'ALL' && p.owner !== scope) continue;
    if (agencyScope && !(p.agency === agencyScope || (ownerType === 'EMPLOYEE' && grantsR2.has(p.id) && agencyScope === M.AG.R2))) continue;
    const docs = M.docs.filter((d) => d.ownerType === ownerType && d.ownerId === p.id && !d.deleted && (scope === 'ALL' || docTenant(d) === scope)).map((d) => d.number);
    out.set(p.id, docs.length ? new Set(docs) : new Set([null]));
  }
  return out;
}
function observedJoin(rows, idKey, people) {
  const out = new Map();
  for (const r of rows) {
    if (!people.has(r[idKey])) continue;
    if (!out.has(r[idKey])) out.set(r[idKey], new Set());
    out.get(r[idKey]).add(r.docNumber ?? null);
  }
  return out;
}
function joinDiff(obs, exp) {
  const parentsMissing = [...exp.keys()].filter((k) => !obs.has(k));
  const parentsExtra = [...obs.keys()].filter((k) => !exp.has(k));
  let docsMissing = 0; let docsExtra = 0;
  for (const [k, e] of exp) { const o = obs.get(k); if (!o) continue; for (const d of e) if (!o.has(d)) docsMissing++; for (const d of o) if (!e.has(d)) docsExtra++; }
  return { parentsMissing: parentsMissing.length, parentsExtra: parentsExtra.length, docsMissing, docsExtra, equal: !parentsMissing.length && !parentsExtra.length && !docsMissing && !docsExtra };
}
const exact = (a, b) => { if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null); try { return new D(String(a)).equals(new D(String(b))); } catch { return false; } };

// ── HTTP helpers ───────────────────────────────────────────────────────────
async function loginAs(key) {
  const r = await api('POST', '/auth/login', { body: { email: M.users[key].email, password: readEnvFile().SECFIX_USER_PASSWORD } });
  const b = payloadOf(r) ?? {};
  need(r.status < 300 && (b.accessToken || b.access_token), `fixture login for ${key}: HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 160)}`);
  return b.accessToken || b.access_token;
}
const runHttp = (who, key, body = { page: 1, limit: 1000 }) => api('POST', `/reports/${M.reports[key].id}/run`, { token: TOK[who], body });
const exportHttp = (who, key, format) => api('POST', `/reports/${M.reports[key].id}/export`, { token: TOK[who], body: { format } });
const previewHttp = (who, report) => api('POST', '/reports/preview', { token: TOK[who], body: {
  dataSource: report.dataSource,
  columns: report.columns.map((c) => ({ columnName: c.columnName, displayName: c.displayName ?? c.columnName })),
  filters: (report.filters ?? []).map((f) => ({ fieldName: f.fieldName, operator: f.operator, value: f.value, valueType: f.valueType })),
  sorting: (report.sorting ?? []).map((s) => ({ columnName: s.columnName, direction: s.direction })),
} });
const ok2 = (r) => r.status >= 200 && r.status < 300;
const codeOf = (r) => r.body?.code ?? r.body?.error?.code ?? r.body?.message?.code ?? null;
const noLeak = (r) => { const s = JSON.stringify(r.body ?? ''); return !s.includes('P2A') && !Object.values(M.T).some((t) => s.includes(t)) && !M.fin.some((f) => s.includes(f.id)); };

async function readXlsxRows(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  let headerRow = 0;
  for (let r = 1; r <= 12 && !headerRow; r++) if ((ws.getRow(r).values ?? []).some((v) => v === 'id' || v === 'empId' || v === 'docNumber')) headerRow = r;
  need(headerRow, 'export header row not found');
  const header = ws.getRow(headerRow).values;
  const rows = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const o = {}; let any = false;
    header.forEach((h, c) => { if (typeof h === 'string') { const cell = row.getCell(c); o[h] = cell; if (cell.value !== null && cell.value !== undefined && cell.value !== '') any = true; } });
    if (any) rows.push(o);
  }
  return { rows, header, lines: ws.rowCount };
}
async function wordRows(buf) {
  const zip = await backendRequire('jszip').loadAsync(buf);
  const xml = await zip.file('word/document.xml').async('string');
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((tr) => [...tr[0].matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)].map((tc) => ({
    text: [...tc[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENT[e])).join(''),
    right: /<w:jc w:val="right"\/>/.test(tc[0]),
  })));
}

// ── setup ──────────────────────────────────────────────────────────────────
before(async () => {
  EVID.fixture.build = await buildPhase2aFixture(M);
  ({ ReportsService: X.RS } = await dist('reports/reports.service.js'));
  ({ withRequestContext: X.withRequestContext } = await dist('saas/context/als.js'));
  const hist = loadHistoricalReportsService();
  X.HistRS = hist.ReportsService;
  EVID.historical = hist.provenance;
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient, Prisma } = backendRequire('@prisma/client');
  D = Prisma.Decimal;
  ExcelJS = backendRequire('exceljs');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  // Logins (they write sessions and audit rows) happen before the window opens.
  // One session per user: MULTI stays in its home tenant R; MULTI2 (the same
  // memberships and share) is switched to tenant O (selected ≠ home tenant).
  for (const key of Object.keys(M.users)) TOK[key] = await loginAs(key);
  const sw = await switchTenant(TOK.MULTI2, M.T.O);
  need(sw.status < 300 && sw.accessToken, `switch-tenant MULTI2 → O: HTTP ${sw.status}`);
  TOK.MULTI_O = sw.accessToken;
  EVID.fixture.seedFinanceNonDeleted = (await one(`SELECT count(*)::int n FROM financial_records WHERE "deletedAt" IS NULL AND NOT (id = ANY($1::text[]))`, [M.fin.map((f) => f.id)])).n;
  EVID.fixture.seedOrphanAttendance = (await one(`SELECT count(*)::int n, count(*) FILTER (WHERE "tenantId" IS NULL)::int u FROM attendance_records a WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = a."employeeId") AND NOT (a.id = ANY($1::text[]))`, [M.att.map((r) => r.id)]));
  S0 = await snapshot();
  EVID.preservation.before = S0;
});

after(async () => {
  try {
    const dir = join(WORK_DIR, 'evidence');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'phase2a-results.json'), JSON.stringify(EVID, null, 2));
    EVID.fixture.cleanup = 'started';
    await removePhase2aFixture(M);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

// ═══ Inventory reproduction (doc 106 §5) ═══════════════════════════════════
secTest('P2A-INVENTORY-01', { area: 'reports', sec: ['PHASE2A-3.2', 'PHASE2A-3.3', 'PHASE2A-3.4', 'PHASE2A-3.6'], title: 'the synthetic fixture reproduces the supplied aggregate inventory: ownership categories of 10 tables, document and financial conflict breakdowns, attendance and other orphan counts (computed from the database, not from the model)' }, async (ctx) => {
  const T = [M.T.R, M.T.O];
  const empOwner = `(SELECT coalesce(e."tenantId", ag."tenantId") FROM employees e LEFT JOIN agencies ag ON ag.id = e."agencyId" WHERE e.id = %s)`;
  const appOwner = `(SELECT coalesce(a."tenantId", ag."tenantId") FROM applicants a LEFT JOIN agencies ag ON ag.id = a."agencyId" WHERE a.id = %s)`;
  const attOwner = `(SELECT coalesce(t."tenantId", ${empOwner.replace('%s', 't."employeeId"')}) FROM attendance_records t WHERE t.id = %s)`;
  const docOwner = `CASE d."entityType" WHEN 'EMPLOYEE' THEN ${empOwner.replace('%s', 'd."entityId"')} WHEN 'APPLICANT' THEN ${appOwner.replace('%s', 'd."entityId"')} WHEN 'ATTENDANCE' THEN ${attOwner.replace('%s', 'd."entityId"')} END`;
  const cat = (stamp, owner) => `count(*)::int AS total, count(*) FILTER (WHERE ${stamp} IS NULL)::int AS unstamped, count(*) FILTER (WHERE ${stamp} IS NULL AND ${owner} IS NOT NULL)::int AS via, count(*) FILTER (WHERE ${stamp} IS NULL AND ${owner} IS NULL)::int AS unresolved, count(*) FILTER (WHERE ${stamp} IS NOT NULL AND ${owner} IS NOT NULL AND ${stamp} <> ${owner})::int AS conflict`;
  const inv = {
    applicants: await one(`SELECT ${cat('a."tenantId"', 'ag."tenantId"')} FROM applicants a LEFT JOIN agencies ag ON ag.id = a."agencyId" WHERE a.id = ANY($1::text[])`, [M.applicants.map((x) => x.id)]),
    attendance_records: await one(`SELECT ${cat('t."tenantId"', empOwner.replace('%s', 't."employeeId"'))} FROM attendance_records t WHERE t.id = ANY($1::text[])`, [M.att.map((x) => x.id)]),
    compliance_alerts: await one(`SELECT ${cat('c."tenantId"', empOwner.replace('%s', 'c."entityId"'))} FROM compliance_alerts c WHERE c.id = ANY($1::text[])`, [M.alerts.map((x) => x.id)]),
    documents: await one(`SELECT ${cat('d."tenantId"', docOwner)} FROM documents d WHERE d.id = ANY($1::text[])`, [M.docs.map((x) => x.id)]),
    employees: await one(`SELECT ${cat('e."tenantId"', 'ag."tenantId"')} FROM employees e LEFT JOIN agencies ag ON ag.id = e."agencyId" WHERE e.id = ANY($1::text[])`, [M.employees.map((x) => x.id)]),
    financial_records: await one(`SELECT ${cat('f."tenantId"', empOwner.replace('%s', 'f."entityId"'))} FROM financial_records f WHERE f.id = ANY($1::text[])`, [M.fin.map((x) => x.id)]),
    maintenance_records: await one(`SELECT ${cat('m."tenantId"', 'v."tenantId"')} FROM maintenance_records m JOIN vehicles v ON v.id = m."vehicleId" WHERE m.id = $1`, [M.maintenance]),
    vehicles: await one(`SELECT ${cat('v."tenantId"', 'v."tenantId"')} FROM vehicles v WHERE v.id = $1`, [M.vehicle]),
  };
  const want = {
    applicants: [133, 76, 72, 4, 0], attendance_records: [4919, 4919, 4767, 152, 0], compliance_alerts: [18, 18, 18, 0, 0], documents: [913, 284, 274, 10, 111],
    employees: [70, 5, 4, 1, 0], financial_records: [69, 2, 2, 0, 14], maintenance_records: [1, 1, 1, 0, 0], vehicles: [1, 0, 0, 0, 0],
  };
  for (const [t, w] of Object.entries(want)) {
    const g = inv[t]; const got = [g.total, g.unstamped, g.via, g.unresolved, g.conflict];
    violation('INVENTORY_3_2', JSON.stringify(got) === JSON.stringify(w), `${t}: got ${JSON.stringify(got)}, want ${JSON.stringify(w)}`);
  }
  // 3.3 / 3.4 breakdowns (non-deleted).
  const docs = await q(`SELECT d."entityType" AS t, (d."deletedAt" IS NOT NULL) AS del, CASE WHEN d."tenantId" IS NULL AND (${docOwner}) IS NULL THEN 'undeterminable'
      WHEN d."tenantId" IS NULL THEN 'via-parent' WHEN (${docOwner}) IS NULL THEN 'stored-only' WHEN d."tenantId" = (${docOwner}) THEN 'agrees' ELSE 'conflict' END AS k, count(*)::int AS n
    FROM documents d WHERE d.id = ANY($1::text[]) GROUP BY 1, 2, 3`, [M.docs.map((x) => x.id)]);
  const n = (t, del, k) => docs.filter((r) => (t === '*' || r.t === t) && r.del === del && (k === '*' || r.k === k)).reduce((s, r) => s + r.n, 0);
  const got33 = { nonDeleted: n('*', false, '*'), deleted: n('*', true, '*'), conflictNonDeleted: n('*', false, 'conflict'), conflictDeleted: n('*', true, 'conflict'),
    empAgree: n('EMPLOYEE', false, 'agrees'), empConflict: n('EMPLOYEE', false, 'conflict'), empVia: n('EMPLOYEE', false, 'via-parent'),
    appAgree: n('APPLICANT', false, 'agrees'), appConflict: n('APPLICANT', false, 'conflict'), appVia: n('APPLICANT', false, 'via-parent'), appUndeterminable: n('APPLICANT', false, 'undeterminable'),
    attAgree: n('ATTENDANCE', false, 'agrees'), attStoredOnly: n('ATTENDANCE', false, 'stored-only') };
  const want33 = { nonDeleted: 868, deleted: 45, conflictNonDeleted: 107, conflictDeleted: 4, empAgree: 314, empConflict: 100, empVia: 72, appAgree: 164, appConflict: 7, appVia: 191, appUndeterminable: 10, attAgree: 8, attStoredOnly: 2 };
  violation('INVENTORY_3_3', JSON.stringify(got33) === JSON.stringify(want33), `documents: ${JSON.stringify(got33)}`);
  const perOwner = await q(`SELECT d."entityId" AS id, d."entityType" AS t, count(*) FILTER (WHERE d."tenantId" IS NOT NULL AND d."tenantId" <> (${docOwner}))::int AS c, count(*)::int AS n,
      bool_or(coalesce(e."deletedAt", a."deletedAt") IS NOT NULL) AS parent_deleted
    FROM documents d LEFT JOIN employees e ON e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' LEFT JOIN applicants a ON a.id = d."entityId" AND d."entityType" = 'APPLICANT'
    WHERE d.id = ANY($1::text[]) AND d."deletedAt" IS NULL AND d."entityType" IN ('EMPLOYEE', 'APPLICANT') GROUP BY 1, 2`, [M.docs.map((x) => x.id)]);
  const grp = (t, del) => perOwner.filter((r) => r.t === t && r.parent_deleted === del && r.c > 0);
  const got33b = { liveEmp: grp('EMPLOYEE', false).length, liveEmpDocs: grp('EMPLOYEE', false).reduce((s, r) => s + r.c, 0), liveEmpAll: grp('EMPLOYEE', false).filter((r) => r.c === r.n).length,
    delEmp: grp('EMPLOYEE', true).length, delEmpDocs: grp('EMPLOYEE', true).reduce((s, r) => s + r.c, 0), delEmpAll: grp('EMPLOYEE', true).filter((r) => r.c === r.n).length,
    liveApp: grp('APPLICANT', false).length, liveAppDocs: grp('APPLICANT', false).reduce((s, r) => s + r.c, 0), liveAppAll: grp('APPLICANT', false).filter((r) => r.c === r.n).length };
  violation('INVENTORY_3_3_OWNERS', JSON.stringify(got33b) === JSON.stringify({ liveEmp: 15, liveEmpDocs: 86, liveEmpAll: 5, delEmp: 4, delEmpDocs: 14, delEmpAll: 3, liveApp: 5, liveAppDocs: 7, liveAppAll: 0 }), `conflict owners: ${JSON.stringify(got33b)}`);
  const unres = await q(`SELECT a.id, a."deletedAt" IS NOT NULL AS del, count(*)::int AS n FROM documents d JOIN applicants a ON a.id = d."entityId" LEFT JOIN agencies ag ON ag.id = a."agencyId"
    WHERE d.id = ANY($1::text[]) AND d."deletedAt" IS NULL AND d."tenantId" IS NULL AND coalesce(a."tenantId", ag."tenantId") IS NULL GROUP BY 1, 2`, [M.docs.map((x) => x.id)]);
  violation('INVENTORY_3_3_UNRESOLVED', unres.filter((r) => !r.del).length === 1 && unres.filter((r) => r.del).length === 2 && unres.filter((r) => r.del).reduce((s, r) => s + r.n, 0) === 7, `unresolved: ${JSON.stringify(unres.map((r) => [r.del, r.n]))}`);
  const fin = await one(`SELECT count(*) FILTER (WHERE f."deletedAt" IS NULL)::int AS live, count(*) FILTER (WHERE f."deletedAt" IS NOT NULL)::int AS del,
      count(*) FILTER (WHERE f."deletedAt" IS NULL AND f."tenantId" = ${empOwner.replace('%s', 'f."entityId"')})::int AS agrees,
      count(*) FILTER (WHERE f."deletedAt" IS NULL AND f."tenantId" <> ${empOwner.replace('%s', 'f."entityId"')})::int AS conflicts,
      count(*) FILTER (WHERE f."deletedAt" IS NULL AND f."tenantId" IS NULL)::int AS via,
      count(DISTINCT f."entityId") FILTER (WHERE f."tenantId" <> ${empOwner.replace('%s', 'f."entityId"')})::int AS conflict_emps,
      count(*) FILTER (WHERE f."deletedAt" IS NULL AND f."tenantId" = ${empOwner.replace('%s', 'f."entityId"')} AND EXISTS (SELECT 1 FROM employees e WHERE e.id = f."entityId" AND e."deletedAt" IS NOT NULL))::int AS deleted_parent
    FROM financial_records f WHERE f.id = ANY($1::text[])`, [M.fin.map((x) => x.id)]);
  violation('INVENTORY_3_4', JSON.stringify(fin) === JSON.stringify({ live: 68, del: 1, agrees: 52, conflicts: 14, via: 2, conflict_emps: 6, deleted_parent: 1 }), `finance: ${JSON.stringify(fin)}`);
  const pairs = await q(`SELECT k, count(*)::int n FROM (
      SELECT 'doc ' || d."tenantId" || '>' || (${docOwner}) AS k FROM documents d WHERE d.id = ANY($1::text[]) AND d."tenantId" <> (${docOwner})
      UNION ALL SELECT 'fin ' || f."tenantId" || '>' || ${empOwner.replace('%s', 'f."entityId"')} FROM financial_records f WHERE f.id = ANY($2::text[]) AND f."tenantId" <> ${empOwner.replace('%s', 'f."entityId"')}) z GROUP BY k ORDER BY k`, [M.docs.map((x) => x.id), M.fin.map((x) => x.id)]);
  const P1 = `${M.T.R}>${M.T.O}`; const P2 = `${M.T.O}>${M.T.R}`;
  violation('INVENTORY_3_5', JSON.stringify(pairs.map((p) => [p.k, p.n]).sort()) === JSON.stringify([[`doc ${P1}`, 105], [`doc ${P2}`, 6], [`fin ${P1}`, 14]].sort()), `pairs: ${JSON.stringify(pairs.map((p) => [p.k.replace(M.T.R, 'R').replace(M.T.O, 'O').replace(M.T.R, 'R').replace(M.T.O, 'O'), p.n]))}`);
  const orph = await one(`SELECT
      (SELECT count(*)::int FROM attendance_records t WHERE t.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = t."employeeId")) AS att,
      (SELECT count(DISTINCT t."employeeId")::int FROM attendance_records t WHERE t.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = t."employeeId")) AS att_parents,
      (SELECT count(*)::int FROM candidate_workflow_assignments c WHERE c.id = ANY($2::text[]) AND NOT EXISTS (SELECT 1 FROM applicants a WHERE a.id = c."candidateId")) AS cwa,
      (SELECT count(*)::int FROM employee_stage_approvals s WHERE s.id = ANY($3::text[]) AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = s."employeeId")) AS esa,
      (SELECT count(*)::int FROM employee_workflow_assignments w WHERE w.id = ANY($4::text[]) AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = w."employeeId")) AS ewa,
      (SELECT count(*)::int FROM employment_contracts c WHERE c.id = ANY($5::text[]) AND c."documentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = c."documentId")) AS ec_doc,
      (SELECT count(*)::int FROM employment_contracts c WHERE c.id = ANY($5::text[]) AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = c."employeeId")) AS ec_emp`,
    [M.att.map((x) => x.id), M.orphan.cwa.map((o) => o.id), M.orphan.esa.map((o) => o.id), M.orphan.ewa.map((o) => o.id), [M.orphan.contractDoc.id, M.orphan.contractEmp.id]]);
  violation('INVENTORY_3_6', JSON.stringify(orph) === JSON.stringify({ att: 152, att_parents: 3, cwa: 4, esa: 6, ewa: 3, ec_doc: 1, ec_emp: 1 }), `orphans: ${JSON.stringify(orph)}`);
  const total = orph.att + orph.cwa + orph.esa + orph.ewa + orph.ec_doc + orph.ec_emp;
  violation('INVENTORY_3_6_TOTAL', total === 167 && new Set([...M.orphan.esa.map((o) => o.employeeId), ...M.orphan.ewa.map((o) => o.employeeId), M.orphan.contractEmp.employeeId, ...M.att.filter((r) => r.orphan).map((r) => r.employeeId)]).size === 5, `total ${total}`);
  EVID.counts.inventory = { ...Object.fromEntries(Object.entries(inv).map(([k, v]) => [k, [v.total, v.unstamped, v.via, v.unresolved, v.conflict]])), documents33: got33, owners33: got33b, finance34: fin, orphans36: orph, orphanTotal: total };
  ctx.note(`fixture built in ${EVID.fixture.build.ms} ms; seed finance rows ${EVID.fixture.seedFinanceNonDeleted}; seed orphan attendance ${JSON.stringify(EVID.fixture.seedOrphanAttendance)}`);
});

secTest('P2A-INVENTORY-REPORTS-01', { area: 'reports', sec: ['PHASE2A-3.1'], title: 'the six stored-report patterns of the inventory: 6 active, 4 without tenantId (all private, unshared, no filters except one documents_with_type filter), one shared employees report with additional sharing, one private finance report without shares, filters, grouping or aggregation' }, async () => {
  const keys = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'];
  const rows = await q(`SELECT r.id, r."dataSource" ds, r."tenantId" IS NULL AS untenanted, r.visibility::text vis, r."deletedAt" IS NULL AS active,
      (SELECT count(*)::int FROM report_shares s WHERE s."reportId" = r.id) shares, (SELECT count(*)::int FROM report_filters f WHERE f."reportId" = r.id) filters,
      (SELECT count(*)::int FROM report_columns c WHERE c."reportId" = r.id AND (c."isGrouped" OR c."isAggregated")) grouped
    FROM reports r WHERE r.id = ANY($1::text[])`, [keys.map((k) => M.reports[k].id)]);
  const by = Object.fromEntries(rows.map((r) => [keys.find((k) => M.reports[k].id === r.id), r]));
  violation('SIX_ACTIVE', rows.length === 6 && rows.every((r) => r.active), `active: ${rows.length}`);
  violation('FOUR_UNTENANTED_PRIVATE', ['R1', 'R2', 'R3', 'R4'].every((k) => by[k].untenanted && by[k].vis === 'PRIVATE' && by[k].shares === 0) && rows.filter((r) => r.untenanted).length === 4, JSON.stringify(by));
  violation('DISTRIBUTION', JSON.stringify(rows.map((r) => r.ds).sort()) === JSON.stringify(['applicants_documents', 'documents_with_type', 'employees', 'employees', 'employees_documents', 'finance'].sort()), 'data sources');
  violation('FILTERS', by.R2.filters > 0 && ['R1', 'R3', 'R4', 'R5', 'R6'].every((k) => by[k].filters === 0), 'filters');
  violation('SHARED_EMPLOYEES', by.R5.ds === 'employees' && by.R5.vis === 'SHARED' && !by.R5.untenanted && by.R5.shares > 0, 'R5');
  violation('PRIVATE_FINANCE', by.R6.ds === 'finance' && by.R6.vis === 'PRIVATE' && !by.R6.untenanted && by.R6.shares === 0 && by.R6.filters === 0 && by.R6.grouped === 0, 'R6');
  const creator = await one(`SELECT u.status::text s, (SELECT level::text FROM platform_admins p WHERE p."userId" = u.id) pa, EXISTS (SELECT 1 FROM tenant_memberships m WHERE m."userId" = u.id AND m."tenantId" = $2 AND m.status = 'ACTIVE') member,
      (SELECT ag."tenantId" FROM agencies ag WHERE ag.id = u."agencyId") = $2 AS agency_tenant FROM users u WHERE u.id = $1`, [M.users.CREATOR.id, M.T.R]);
  violation('FINANCE_CREATOR_3_8', creator.s === 'ACTIVE' && !!creator.pa && creator.member && creator.agency_tenant, JSON.stringify(creator));
});

// ═══ Group A — historical financial compatibility ═══════════════════════════
const p2aFinIds = (rows) => set(rows.map((r) => r.id).filter((id) => finById.has(id)));

secTest('P2A-A01-HISTORICAL-68', { area: 'reports', sec: ['PHASE2A-A1'], title: 'historical engine (1a0280f): the stored finance report returns the 68 non-deleted synthetic records (plus the seed rows of other tenants, as it has no tenant predicate); run access works for its creator' }, async (ctx) => {
  const report = await loadReport('R6');
  const h = await all('hist', report, caller('CREATOR'));
  need(h.out, `historical engine: ${JSON.stringify(h.err)}`);
  const got = p2aFinIds(h.out.rows);
  violation('HISTORICAL_68', sameSet(got, FIN.all68), `historical: ${got.size} synthetic rows ${JSON.stringify(diffOf(got, FIN.all68))}`);
  violation('HISTORICAL_TOTAL', h.out.total === 68 + EVID.fixture.seedFinanceNonDeleted, `total ${h.out.total}, seed ${EVID.fixture.seedFinanceNonDeleted}`);
  const run = await new X.HistRS(prisma, FLAGS_OFF).run(M.reports.R6.id, { limit: 1000 }, { id: M.users.CREATOR.id, agencyId: M.AG.R, tenantId: M.T.R }).catch((e) => ({ err: errOf(e) }));
  violation('HISTORICAL_RUN_BY_CREATOR', !run.err && run.total === h.out.total, `run: ${JSON.stringify(run.err ?? run.total)}`);
  EVID.counts.A01 = { historicalSynthetic: got.size, historicalTotal: h.out.total, seed: EVID.fixture.seedFinanceNonDeleted };
  ctx.note(`historical: 68 synthetic of total ${h.out.total}`);
});

secTest('P2A-A02-DEFAULT-PLATFORM-68', { area: 'reports', sec: ['PHASE2A-A2', 'BD-01'], title: 'default engine, flag OFF: the platform creator (PlatformAdmin, member of the report tenant) runs the stored finance report and receives the 68 synthetic records — over HTTP and in-process; the deleted record is excluded; the record of a soft-deleted employee is included' }, async (ctx) => {
  const r = await runHttp('CREATOR', 'R6');
  violation('RUN_OK', ok2(r), `HTTP ${r.status} ${codeOf(r)}`);
  const body = payloadOf(r);
  const got = p2aFinIds(body.rows);
  violation('DEFAULT_PLATFORM_68', sameSet(got, FIN.all68), `HTTP: ${got.size} ${JSON.stringify(diffOf(got, FIN.all68))}`);
  violation('DEFAULT_TOTAL_EQUALS_HISTORICAL', body.total === 68 + EVID.fixture.seedFinanceNonDeleted, `total ${body.total}`);
  const inproc = await all('def', await loadReport('R6'), caller('CREATOR'));
  violation('INPROCESS_68', inproc.out && sameSet(p2aFinIds(inproc.out.rows), FIN.all68), JSON.stringify(inproc.err ?? diffOf(p2aFinIds(inproc.out.rows), FIN.all68)));
  violation('DELETED_EXCLUDED', !got.has(FIN.deleted), 'deleted record returned');
  violation('DELETED_PARENT_INCLUDED', got.has(FIN.deletedParent), 'record of a soft-deleted employee missing');
  EVID.counts.A02 = { http: got.size, total: body.total };
  ctx.note(`default platform creator: ${got.size} synthetic, total ${body.total}`);
});

secTest('P2A-A03-DEFAULT-TENANT-52', { area: 'reports', sec: ['PHASE2A-A3', 'REV-045', 'SEC-08'], title: 'default engine, flag OFF: authorized tenant-scoped callers of the report tenant (Finance owner of a finance report, tenant System Admin and HR in preview) receive exactly the 52 consistent records of the tenant' }, async (ctx) => {
  const r = await runHttp('FIN', 'R7');
  violation('RUN_OK', ok2(r), `FIN run R7: HTTP ${r.status} ${codeOf(r)}`);
  const body = payloadOf(r);
  violation('TENANT_52', sameSet(set(body.rows.map((x) => x.id)), FIN.r52) && body.total === 52, `FIN: ${body.rows.length} rows, total ${body.total} ${JSON.stringify(diffOf(set(body.rows.map((x) => x.id)), FIN.r52))}`);
  const def = await loadReport('R6');
  for (const who of ['TADMIN', 'HR', 'FIN', 'AGHR']) {
    const p = await previewHttp(who, def);
    violation('PREVIEW_OK', ok2(p), `${who} preview: HTTP ${p.status} ${codeOf(p)}`);
    const pb = payloadOf(p);
    violation('PREVIEW_TOTAL_52', pb.total === 52 && pb.rows.every((x) => FIN.r52.has(x.id)), `${who}: total ${pb.total}`);
    const ip = await all('def', def, caller(who));
    violation('INPROCESS_52', ip.out && sameSet(set(ip.out.rows.map((x) => x.id)), FIN.r52), `${who} in-process: ${JSON.stringify(ip.err ?? ip.out.rows.length)}`);
  }
  EVID.counts.A03 = { fin: body.total };
  ctx.note('FIN, TADMIN, HR, AGHR: 52');
});

secTest('P2A-A04-CONFLICTS-EXCLUDED', { area: 'reports', sec: ['PHASE2A-A4', 'REV-045'], title: 'the 14 conflict records (stored with the report tenant, owned by employees of the other tenant) reach no tenant-scoped caller of either tenant, in the default engine and the safe runtime; only the unscoped platform view and the historical engine return them' }, async () => {
  const def = await loadReport('R6');
  for (const [who, t] of [['FIN', 'R'], ['HR', 'R'], ['O_HR', 'O'], ['MULTI', 'O']]) {
    for (const engine of ['def', 'safe']) {
      const r = await all(engine, def, caller(who, t));
      need(r.out, `${engine} ${who}@${t}: ${JSON.stringify(r.err)}`);
      const leaked = r.out.rows.filter((x) => FIN.conflict14.has(x.id)).length;
      violation('NO_CONFLICT_ROW', leaked === 0, `${engine} ${who}@${t}: ${leaked} conflict rows`);
    }
  }
});

secTest('P2A-A05-OTHER-TENANT-EXCLUDED', { area: 'reports', sec: ['PHASE2A-A5', 'BD-09', 'SEC-08'], title: 'the 2 unstamped records owned by employees of the other tenant are excluded from the report tenant and attributed to their owner tenant (exactly 2 for a tenant-O caller, also after a tenant switch over HTTP)' }, async () => {
  const def = await loadReport('R6');
  for (const engine of ['def', 'safe']) {
    const r = await all(engine, def, caller('FIN'));
    violation('NOT_IN_R', r.out && r.out.rows.every((x) => !FIN.o2.has(x.id)), `${engine} R: ${JSON.stringify(r.err ?? '')}`);
    const o = await all(engine, def, caller('O_HR'));
    violation('EXACTLY_O2', o.out && sameSet(set(o.out.rows.map((x) => x.id)), FIN.o2), `${engine} O: ${JSON.stringify(o.err ?? o.out.rows.map((x) => x.id).length)}`);
  }
  for (const who of ['O_HR', 'MULTI_O']) {
    const p = await previewHttp(who, def);
    violation('HTTP_O2', ok2(p) && payloadOf(p).total === 2, `${who}: HTTP ${p.status} total ${payloadOf(p)?.total}`);
  }
});

secTest('P2A-A06-DELETED-PARENT', { area: 'reports', sec: ['PHASE2A-A6', 'DOC100-F-10'], title: 'a financial record whose employee is soft-deleted stays in every engine and scope (no parent-based exclusion exists for finance, historically or now); the soft-deleted financial record itself is excluded everywhere' }, async () => {
  const def = await loadReport('R6');
  for (const [engine, who] of [['hist', 'CREATOR'], ['def', 'CREATOR'], ['def', 'FIN'], ['safe', 'CREATOR'], ['safe', 'FIN']]) {
    const r = await all(engine, def, caller(who));
    need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
    const got = set(r.out.rows.map((x) => x.id));
    violation('DELETED_PARENT_KEPT', got.has(FIN.deletedParent), `${engine} ${who}: missing`);
    violation('DELETED_RECORD_EXCLUDED', !got.has(FIN.deleted), `${engine} ${who}: deleted record returned`);
  }
});

secTest('P2A-A07-ROLE-NAME-NOT-PLATFORM', { area: 'reports', sec: ['PHASE2A-A7', 'BD-01'], title: 'a System Admin role name without a platform_admins row is tenant-scoped (52, not 68) and cannot run the platform creator\'s private finance report; an in-process caller with the role name and no platform authority is scoped too' }, async () => {
  const def = await loadReport('R6');
  const p = await previewHttp('SYSADMIN', def);
  violation('SYSADMIN_SCOPED', ok2(p) && payloadOf(p).total === 52, `SYSADMIN preview: HTTP ${p.status} total ${payloadOf(p)?.total}`);
  const r = await runHttp('SYSADMIN', 'R6');
  violation('SYSADMIN_NO_PRIVATE', r.status === 404 && noLeak(r), `SYSADMIN run R6: HTTP ${r.status}`);
  const c = { ...caller('SYSADMIN'), role: 'System Admin', agencyIsSystem: false };
  const ip = await all('def', def, c);
  violation('INPROCESS_SCOPED', ip.out && ip.out.rows.length === 52, `in-process: ${JSON.stringify(ip.err ?? ip.out.rows.length)}`);
});

secTest('P2A-A08-PLATFORM-KEEPS-SOURCE-GATE', { area: 'reports', sec: ['PHASE2A-A8', 'SEC-08', 'R-09'], title: 'platform authority does not bypass source permissions: a PlatformAdmin whose tenant role lacks finance:read is refused the finance source (403 REPORT.SOURCE_FORBIDDEN), while the same principal\'s permitted employees source is unscoped' }, async () => {
  const def = await loadReport('R6');
  const p = await previewHttp('PA_REC', def);
  violation('SOURCE_FORBIDDEN', p.status === 403 && codeOf(p) === 'REPORT.SOURCE_FORBIDDEN' && noLeak(p), `PA_REC finance preview: HTTP ${p.status} ${codeOf(p)}`);
  const e = await previewHttp('PA_REC', await loadReport('R3'));
  violation('PERMITTED_SOURCE_UNSCOPED', ok2(e) && payloadOf(e).total > 65, `PA_REC employees preview: HTTP ${e.status} total ${payloadOf(e)?.total}`);
});

secTest('P2A-A09-PRIVATE-FINANCE', { area: 'reports', sec: ['PHASE2A-A9', 'PHASE2A-D'], title: 'the private finance report is reachable by its creator only: tenant users with finance:read, a System Admin without platform authority, platform SUPPORT and SUPER users and another tenant get 404 on read, run and export, and it is not listed for them' }, async () => {
  for (const who of ['HR', 'FIN', 'TADMIN', 'SYSADMIN', 'SUPPORT', 'SUPER', 'O_HR', 'MULTI_O']) {
    const g = await api('GET', `/reports/${M.reports.R6.id}`, { token: TOK[who] });
    const r = await runHttp(who, 'R6');
    const x = await exportHttp(who, 'R6', 'excel');
    for (const [label, res] of [['get', g], ['run', r], ['export', x]]) {
      violation('PRIVATE_DENIED', [403, 404].includes(res.status) && noLeak(res), `${who} ${label}: HTTP ${res.status}`);
    }
    const list = await api('GET', '/reports', { token: TOK[who] });
    violation('NOT_LISTED', ok2(list) && !JSON.stringify(list.body).includes(M.reports.R6.id), `${who} list: HTTP ${list.status}`);
  }
  const own = await api('GET', '/reports', { token: TOK.CREATOR });
  violation('LISTED_FOR_CREATOR', JSON.stringify(own.body).includes(M.reports.R6.id), 'creator list');
});

secTest('P2A-A10-RUN-EXPORT-PARITY', { area: 'reports', sec: ['PHASE2A-A10', 'RP-D4'], title: 'run and export return the same records: the creator\'s Excel export of the stored finance report holds the 68 synthetic records (same set as run, no duplicate), and the Finance owner\'s Excel export of its tenant report holds exactly the 52 records of its run' }, async () => {
  for (const [who, key, want] of [['CREATOR', 'R6', FIN.all68], ['FIN', 'R7', FIN.r52]]) {
    const run = payloadOf(await runHttp(who, key));
    const x = await exportHttp(who, key, 'excel');
    violation('EXPORT_OK', ok2(x), `${who} export ${key}: HTTP ${x.status} ${codeOf(x)}`);
    const { rows } = await readXlsxRows(x.buffer);
    const exp = rows.map((r) => String(r.id?.value ?? '')).filter((v) => /^[0-9a-f-]{36}$/.test(v));
    const p2a = exp.filter((id) => finById.has(id));
    violation('EXPORT_SET', sameSet(set(p2a), want) && p2a.length === want.size, `${who} ${key}: ${p2a.length} synthetic rows ${JSON.stringify(diffOf(set(p2a), want))}`);
    violation('EXPORT_EQUALS_RUN', exp.length === run.total && sameSet(set(exp), set(run.rows.map((r) => r.id))), `${who} ${key}: export ${exp.length}, run ${run.total}`);
    violation('NO_DUPLICATE', new Set(exp).size === exp.length, `${who} ${key}: duplicates`);
    EVID.counts[`A10_${key}`] = { export: exp.length, run: run.total, synthetic: p2a.length };
  }
});

secTest('P2A-A11-SAFE-ENGINE-FINANCE', { area: 'reports', sec: ['PHASE2A-A11', 'DOC105'], title: 'safe runtime (direct invocation, flag OFF): per caller it returns only records consistent with the selected tenant — 52 for every caller selected into the report tenant (platform creator included), 2 for tenant O — never a conflict, deleted or other-tenant record; no-tenant callers are refused' }, async (ctx) => {
  const def = await loadReport('R6');
  const res = {};
  for (const [who, t, want] of [['CREATOR', 'R', FIN.r52], ['SUPPORT', 'R', FIN.r52], ['SUPER', 'R', FIN.r52], ['TADMIN', 'R', FIN.r52], ['FIN', 'R', FIN.r52], ['AGHR', 'R', FIN.r52], ['O_HR', 'O', FIN.o2], ['MULTI', 'O', FIN.o2]]) {
    const r = await all('safe', def, caller(who, t));
    need(r.out, `safe ${who}: ${JSON.stringify(r.err)}`);
    const got = set(r.out.rows.map((x) => x.id));
    res[`${who}@${t}`] = got.size;
    violation('SAFE_SCOPED', sameSet(got, want), `safe ${who}@${t}: ${got.size} ${JSON.stringify(diffOf(got, want))}`);
  }
  const nt = await page('safe', def, caller('NOTENANT', null));
  violation('SAFE_NO_TENANT_REFUSED', !!nt.err, `no-tenant: ${JSON.stringify(nt.out?.total)}`);
  const ntd = await page('def', def, caller('NOTENANT', null));
  violation('DEFAULT_NO_TENANT_REFUSED', !!ntd.err && ntd.err.code === 'REPORT.TENANT_REQUIRED', `default no-tenant: ${JSON.stringify(ntd.err ?? ntd.out?.total)}`);
  EVID.safe.finance = res;
  ctx.note(`safe finance: ${JSON.stringify(res)}; no-tenant safe ${JSON.stringify(nt.err)}`);
});

// Phase 2B (PHASE2A-PD-1 = A, approved 2026-12-19; doc 107 §8): the Phase 2A
// decision probe is now a binding assertion. Before: OBSERVED, safe 52 = (a).
// After: the safe runtime MUST scope every caller, platform included, to the
// selected tenant (52), while the legacy platform path (flag OFF) keeps the
// historical 68 — the two expectations are asserted separately and neither is
// widened. Global platform financial visibility moves to the independent review
// (test 80), not to the safe runtime.
secTest('P2A-A11-SAFE-VS-HISTORICAL-PLATFORM', { area: 'reports', sec: ['PHASE2A-PD-1', 'PHASE2A-A11', 'SEC-08'], title: 'PD-1 = A: for the platform creator of the stored finance report the historical engine and the default engine (flag OFF) keep the unscoped 68, the safe runtime returns exactly the 52 records of the selected tenant (no conflict, no other-tenant record), and the safe runtime refuses a call without tenant context instead of falling back to the default engine' }, async () => {
  const def = await loadReport('R6');
  const h = await all('hist', def, caller('CREATOR'));
  const d = await all('def', def, caller('CREATOR'));
  const s = await all('safe', def, caller('CREATOR'));
  need(h.out && d.out, `historical/default: ${JSON.stringify(h.err ?? d.err)}`);
  violation('LEGACY_HISTORICAL_68', sameSet(p2aFinIds(h.out.rows), FIN.all68), `historical ${p2aFinIds(h.out.rows).size}`);
  violation('LEGACY_DEFAULT_68', sameSet(p2aFinIds(d.out.rows), FIN.all68), `default ${p2aFinIds(d.out.rows).size}`);
  violation('SAFE_SELECTED_TENANT_52', !!s.out && sameSet(p2aFinIds(s.out.rows), FIN.r52), `safe ${s.out ? p2aFinIds(s.out.rows).size : JSON.stringify(s.err)}`);
  violation('SAFE_NO_CONFLICT', !!s.out && [...FIN.conflict14].every((id) => !p2aFinIds(s.out.rows).has(id)), 'safe returned a conflict record');
  const nt = await all('safe', def, caller('CREATOR', null));
  violation('SAFE_NO_CONTEXT_REFUSED', !!nt.err && !nt.out && nt.err.status === 400 && nt.err.code === 'REPORT.TENANT_CONTEXT_REQUIRED',
    `safe without tenant context: ${JSON.stringify(nt.err ?? nt.out?.total)}`);
  EVID.diffs.financePlatform = { historical: p2aFinIds(h.out.rows).size, default: p2aFinIds(d.out.rows).size, safe: s.out ? p2aFinIds(s.out.rows).size : s.err, decision: 'PD-1 = A' };
});

// ═══ Group B — financial precision ══════════════════════════════════════════
const AMT = [['companyDisbursedAmount', 'a'], ['employeeOrAgencyPaidAmount', 'b'], ['deductionAmount', 'c']];

secTest('P2A-B01-EXACT-DECIMALS', { area: 'reports', sec: ['PHASE2A-B', 'DOC105-PR-06'], title: 'every amount (0, positive, negative, NULL, 0.01, 0.10, 0.20, 12345678.91, 99999999.99; three currencies) comes back exactly as stored in all three engines and over HTTP — no floating-point loss, NULL stays NULL' }, async () => {
  const def = await loadReport('R6');
  const sources = [['hist', await all('hist', def, caller('CREATOR'))], ['def', await all('def', def, caller('CREATOR'))], ['safe', await all('safe', def, caller('FIN'))],
    ['http', { out: payloadOf(await runHttp('FIN', 'R7')) }]];
  for (const [engine, r] of sources) {
    need(r.out, `${engine}: ${JSON.stringify(r.err)}`);
    let checked = 0;
    for (const row of r.out.rows) {
      const f = finById.get(row.id); if (!f) continue;
      for (const [k, m] of AMT) {
        violation('EXACT_AMOUNT', exact(row[k], f[m]), `${engine} ${f.ref} ${k}: got ${JSON.stringify(row[k])}, stored ${f[m]}`);
        violation('NO_FLOAT_VALUE', typeof row[k] !== 'number' || Number.isInteger(row[k] * 100) && String(row[k]) === String(Number(f[m])), `${engine} ${f.ref} ${k}: float ${row[k]}`);
      }
      violation('CURRENCY', row.currency === f.currency, `${engine} ${f.ref} currency`);
      checked++;
    }
    violation('ROWS_CHECKED', checked >= 52, `${engine}: ${checked} rows checked`);
  }
});

secTest('P2A-B02-TOTALS-BY-CURRENCY', { area: 'reports', sec: ['PHASE2A-B', 'RP-D3'], title: 'grouped totals by currency are exact sums of the visible records per currency (never across currencies): 52 records for the tenant-scoped caller in the default engine, 68 in the historical engine and for the platform creator; direct safe totals use only the selected tenant (Phase 2C)' }, async (ctx) => {
  const grouped = asDefinition(await loadReport('R6'), {
    columns: [col('currency', { isGrouped: true }), col('companyDisbursedAmount', { isAggregated: true, aggregationType: 'SUM' }), col('deductionAmount', { isAggregated: true, aggregationType: 'SUM' })],
    filters: [{ fieldName: 'description', operator: 'eq', value: P2A_MARK, valueType: 'string' }], sorting: [{ columnName: 'currency', direction: 'ASC' }],
  });
  // At 1a0280f a grouped report WITHOUT an explicit sort fails (its fallback
  // ORDER BY createdAt is not grouped: SQL error, HTTP 500); recorded, not
  // asserted — the comparison below uses an explicit sort on the group key.
  const noSort = await page('hist', { ...grouped, sorting: [] }, caller('CREATOR'));
  EVID.diffs.historicalGroupedWithoutSort = noSort.err ? { status: noSort.err.status, sqlstate: /Code: `(\w+)`/.exec(noSort.err.message)?.[1] ?? null } : { rows: noSort.out.rows.length };
  const noSortDef = await page('def', { ...grouped, sorting: [] }, caller('FIN'));
  EVID.diffs.defaultGroupedWithoutSort = noSortDef.err ? noSortDef.err : { rows: noSortDef.out.rows.length };
  const expect = (idsSet) => {
    const by = {};
    for (const id of idsSet) { const f = finById.get(id); by[f.currency] ??= { a: new D(0), c: null }; by[f.currency].a = by[f.currency].a.plus(f.a); if (f.c !== null) by[f.currency].c = (by[f.currency].c ?? new D(0)).plus(f.c); }
    return by;
  };
  const shapes = [];
  for (const [engine, who, idsSet] of [['def', 'FIN', FIN.r52], ['def', 'CREATOR', FIN.all68], ['hist', 'CREATOR', FIN.all68], ['safe', 'FIN', FIN.r52], ['safe', 'O_HR', FIN.o2]]) {
    const r = await page(engine, grouped, caller(who));
    need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
    const want = expect(idsSet);
    if (engine === 'safe') {
      violation('FULL_COUNT_AND_ORDER', r.out.total === Object.keys(want).length && !('primaryTotal' in r.out)
        && JSON.stringify(r.out.rows.map(x => x.currency)) === JSON.stringify(Object.keys(want).sort()), who);
    }
    const keyA = Object.keys(r.out.rows[0] ?? {}).find((k) => /companyDisbursed/i.test(k));
    const keyC = Object.keys(r.out.rows[0] ?? {}).find((k) => /deduction/i.test(k));
    shapes.push(`${engine}/${who}: ${JSON.stringify(Object.keys(r.out.rows[0] ?? {}))}`);
    violation('ONE_ROW_PER_CURRENCY', r.out.rows.length === Object.keys(want).length && new Set(r.out.rows.map((x) => x.currency)).size === r.out.rows.length, `${engine} ${who}: ${r.out.rows.length} rows`);
    for (const row of r.out.rows) {
      const w = want[row.currency];
      violation('NO_CROSS_CURRENCY', !!w, `${engine} ${who}: unexpected currency ${row.currency}`);
      violation('EXACT_SUM', exact(row[keyA], w.a.toFixed(2)), `${engine} ${who} ${row.currency}: SUM ${row[keyA]} != ${w.a.toFixed(2)}`);
      violation('EXACT_SUM_NULLABLE', exact(row[keyC], w.c === null ? null : w.c.toFixed(2)), `${engine} ${who} ${row.currency}: SUM deduction ${row[keyC]} != ${w.c?.toFixed(2)}`);
    }
  }
  // Invoke the existing writers on a safe result directly. No HTTP flag
  // or rerouting is involved. The default HTTP exports are checked in B03.
  const direct = await page('safe', grouped, caller('FIN'));
  const writer = new X.RS(prisma, FLAGS_OFF);
  const args = [grouped, direct.out.columns, direct.out.rows, 'en'];
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await writer.toExcel(...args)).buffer);
  const sheet = book.worksheets[0];
  const header = sheet.getColumn(2).values.indexOf('currency');
  const word = await wordRows((await writer.toWord(...args)).buffer);
  const pdf = await writer.toPdf(...args);
  const table = pdfTable(pdf.buffer, grouped.columns.map(c => c.displayName));
  violation('DIRECT_PDF_LAYOUT', table.rows.length === direct.out.rows.length && !table.overflow.length,
    'missing headings, lost rows or clipped PDF amount');
  violation('DIRECT_FORMATS', header === 5 && sheet.getRow(header).getCell(3).value === 'companyDisbursedAmount'
    && word[0][1].text === 'currency' && word[0][2].text === 'companyDisbursedAmount'
    && pdf.buffer.subarray(0, 5).toString() === '%PDF-', 'summary export header or PDF signature');
  for (const [i, row] of direct.out.rows.entries()) {
    const line = sheet.getRow(header + i + 1);
    const amount = expect(FIN.r52)[row.currency].a.toFixed(2);
    violation('DIRECT_EXCEL', line.getCell(2).value === row.currency && line.getCell(3).numFmt === '0.00'
      && typeof line.getCell(3).value === 'number' && line.getCell(3).value.toFixed(2) === amount, row.currency);
    violation('DIRECT_PDF_VALUES', table.rows[i]?.cells[0] === row.currency && table.rows[i]?.cells[1] === amount
      && table.rows[i]?.cells[2] === (expect(FIN.r52)[row.currency].c?.toFixed(2) ?? ''), row.currency);
    violation('DIRECT_WORD', word[i + 1][1].text === row.currency && word[i + 1][2].text === amount && word[i + 1][2].right, row.currency);
  }
  const amounts = grouped.columns.slice(1);
  const mixed = await page('safe', { ...grouped, columns: amounts, sorting: [] }, caller('FIN'));
  violation('NO_MIXED_TOTAL', mixed.err?.status === 400 && mixed.err?.code === 'REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED', 'mixed-currency sum');
  for (const [currency, w] of Object.entries(expect(FIN.r52))) {
    const summary = await page('safe', { ...grouped, columns: amounts, sorting: [],
      filters: [...grouped.filters, { fieldName: 'currency', operator: 'eq', value: currency }] }, caller('FIN'));
    violation('ONE_CURRENCY', summary.out?.total === 1 && summary.out.rows.length === 1
      && exact(summary.out.rows[0].companyDisbursedAmount, w.a.toFixed(2)), currency);
  }
  ctx.note(`${shapes.join(' | ')}; historical grouped without sort: ${JSON.stringify(EVID.diffs.historicalGroupedWithoutSort)}; default: ${JSON.stringify(EVID.diffs.defaultGroupedWithoutSort)}`);
});

secTest('P2A-B03-EXPORT-FORMAT', { area: 'reports', sec: ['PHASE2A-B', 'DOC105-12'], title: 'Phase 1 export formatting is unchanged on the synthetic finance data: Excel money cells are native numbers with format 0.00 and the exact stored value (NULL empty); Word amount cells hold the exact two-decimal text right-aligned; PDF is produced for the same records' }, async () => {
  const x = await exportHttp('FIN', 'R7', 'excel');
  violation('EXCEL_OK', ok2(x), `excel: HTTP ${x.status}`);
  const { rows } = await readXlsxRows(x.buffer);
  for (const r of rows) {
    const f = finById.get(String(r.id?.value)); if (!f) continue;
    for (const [k, m] of AMT) {
      const cell = r[k];
      if (f[m] === null) { violation('NULL_EMPTY', cell.value === null || cell.value === undefined || cell.value === '', `${f.ref} ${k}: ${JSON.stringify(cell.value)}`); continue; }
      violation('NUMERIC_CELL', typeof cell.value === 'number', `${f.ref} ${k}: ${typeof cell.value} ${JSON.stringify(cell.value)}`);
      violation('EXACT_VALUE', exact(cell.value.toFixed(2), f[m]), `${f.ref} ${k}: ${cell.value} vs ${f[m]}`);
      violation('NUMFMT', cell.numFmt === '0.00', `${f.ref} ${k}: numFmt ${cell.numFmt}`);
    }
  }
  const w = await exportHttp('FIN', 'R7', 'word');
  violation('WORD_OK', ok2(w), `word: HTTP ${w.status}`);
  const table = await wordRows(w.buffer);
  const header = table[0].map((c) => c.text);
  let checked = 0;
  for (const tr of table.slice(1)) {
    const id = tr[header.indexOf('id')]?.text; const f = finById.get(id); if (!f) continue;
    for (const [k, m] of AMT) {
      const c = tr[header.indexOf(k)];
      violation('WORD_TEXT', c && c.text === (f[m] === null ? '' : new D(f[m]).toFixed(2)), `${f.ref} ${k}: ${JSON.stringify(c?.text)} vs ${f[m]}`);
      if (f[m] !== null) violation('WORD_RIGHT', c.right, `${f.ref} ${k}: not right-aligned`);
    }
    checked++;
  }
  violation('WORD_ROWS', checked === 52, `word rows ${checked}`);
  const p = await exportHttp('FIN', 'R7', 'pdf');
  violation('PDF_OK', ok2(p) && p.buffer.subarray(0, 5).toString() === '%PDF-', `pdf: HTTP ${p.status}`);
});

secTest('P2A-B04-PAGINATION-TOTALS', { area: 'reports', sec: ['PHASE2A-B', 'RP-D1'], title: 'paging does not change totals: the tenant finance report in pages of 7 returns 52 distinct records with a constant total, and the per-currency sums over the pages equal the sums over the whole result' }, async () => {
  const seen = []; const totals = new Set();
  for (let p = 1; p <= 8; p++) {
    const r = await runHttp('FIN', 'R7', { page: p, limit: 7 });
    violation('PAGE_OK', ok2(r), `page ${p}: HTTP ${r.status}`);
    const b = payloadOf(r);
    totals.add(b.total); seen.push(...b.rows.map((x) => x.id));
  }
  violation('CONSTANT_TOTAL', totals.size === 1 && totals.has(52), `totals ${[...totals]}`);
  violation('NO_DUPLICATE_ACROSS_PAGES', new Set(seen).size === seen.length && sameSet(set(seen), FIN.r52), `${seen.length} rows, ${new Set(seen).size} distinct`);
  const sum = (xs) => xs.reduce((acc, id) => { const f = finById.get(id); acc[f.currency] = (acc[f.currency] ?? new D(0)).plus(f.a); return acc; }, {});
  const a = sum(seen); const b = sum([...FIN.r52]);
  violation('SUMS_EQUAL', Object.keys(b).every((k) => a[k]?.equals(b[k])), JSON.stringify(a));
});

// ═══ Group C — document ownership ══════════════════════════════════════════
const EMP_IDS = new Map(M.employees.map((e) => [e.id, e]));
const APP_IDS = new Map(M.applicants.map((a) => [a.id, a]));
const allConflictLive = ['OC0', 'OC1', 'OC2', 'OC3', 'OC4'].map((k) => M.emp[k].id);

secTest('P2A-C01-EMPLOYEE-DOCUMENTS', { area: 'reports', sec: ['PHASE2A-C', 'REV-045', 'DOC105-PR-02'], title: 'employees_documents: historical and default-platform views keep every live employee with all its live documents; a tenant view keeps its employees (unstamped via agency included; Phase 2B PD-4: within the agency scope of the caller in both engines) with their consistent documents only; conflict documents are never joined to a tenant view; no parent row disappears when all its documents are excluded (the 5 all-conflict employees stay, with empty document columns)' }, async (ctx) => {
  const def = await loadReport('R4');
  const H = await all('hist', def, caller('CREATOR'));
  const DP = await all('def', def, caller('CREATOR'));
  for (const [label, r] of [['historical', H], ['default-platform', DP]]) {
    need(r.out, `${label}: ${JSON.stringify(r.err)}`);
    const d = joinDiff(observedJoin(r.out.rows, 'empId', EMP_IDS), expectedJoin('EMPLOYEE', 'ALL'));
    violation('UNSCOPED_ALL', d.equal, `${label}: ${JSON.stringify(d)}`);
  }
  const res = {};
  for (const [who, t] of [['SYSADMIN', 'R'], ['O_HR', 'O']]) {
    for (const engine of ['def', 'safe']) {
      const r = await all(engine, def, caller(who, t));
      need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
      const obs = observedJoin(r.out.rows, 'empId', EMP_IDS);
      // Phase 2B (PHASE2A-PD-4 = B, approved 2026-12-19; doc 107 §8): the PR-03 (a)
      // agency scope applies in BOTH engines. Before (Phase 2A, archived evidence):
      // the default engine had no agency term — SYSADMIN@R saw 49 parents, the safe
      // runtime 44. After: both 44 (own agency + canView grants). Only this
      // expectation changes; every other assertion of C01 is unchanged.
      const agencyScope = caller(who, t).agencyId;
      const d = joinDiff(obs, expectedJoin('EMPLOYEE', t, { agencyScope }));
      res[`${engine} ${who}@${t}`] = { parents: obs.size, ...d };
      violation('TENANT_VIEW_EXACT', d.equal, `${engine} ${who}@${t}: ${JSON.stringify(d)}`);
      const conflictDocs = new Set(M.docs.filter((x) => docTenant(x) === '!conflict').map((x) => x.number));
      violation('NO_CONFLICT_DOC_JOINED', r.out.rows.every((x) => !conflictDocs.has(x.docNumber)), `${engine} ${who}`);
      if (t === 'O') {
        for (const id of allConflictLive) {
          violation('ALL_CONFLICT_PARENT_KEPT', obs.has(id) && obs.get(id).size === 1 && obs.get(id).has(null), `${engine}: all-conflict employee ${EMP_IDS.get(id).key} ${JSON.stringify(obs.has(id) ? [...obs.get(id)] : 'missing')}`);
        }
      }
    }
  }
  EVID.counts.C01 = res;
  ctx.note(JSON.stringify(res).slice(0, 380));
});

secTest('P2A-C02-APPLICANT-DOCUMENTS', { area: 'reports', sec: ['PHASE2A-C', 'REV-045'], title: 'applicants_documents: unscoped views keep every live applicant with all live documents (unresolved owners included); tenant views keep their applicants with consistent documents; the P1/P2 conflict documents and the unresolved applicants never reach a tenant view; partially conflicting applicants keep their parent row and agreeing documents' }, async (ctx) => {
  const def = await loadReport('R1');
  for (const [label, r] of [['historical', await all('hist', def, caller('CREATOR'))], ['default-platform', await all('def', def, caller('CREATOR'))]]) {
    need(r.out, `${label}: ${JSON.stringify(r.err)}`);
    const d = joinDiff(observedJoin(r.out.rows, 'apId', APP_IDS), expectedJoin('APPLICANT', 'ALL'));
    violation('UNSCOPED_ALL', d.equal, `${label}: ${JSON.stringify(d)}`);
  }
  const res = {};
  for (const [who, t] of [['HR', 'R'], ['O_HR', 'O']]) {
    for (const engine of ['def', 'safe']) {
      const r = await all(engine, def, caller(who, t));
      need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
      const obs = observedJoin(r.out.rows, 'apId', APP_IDS);
      // Phase 2B (PD-4 = B): the agency scope applies in both engines (before: safe only).
      const d = joinDiff(obs, expectedJoin('APPLICANT', t, { agencyScope: caller(who, t).agencyId }));
      res[`${engine} ${who}@${t}`] = { parents: obs.size, ...d };
      violation('TENANT_VIEW_EXACT', d.equal, `${engine} ${who}@${t}: ${JSON.stringify(d)}`);
      violation('NO_UNRESOLVED_APPLICANT', ['X0', 'X3'].every((k) => !obs.has(M.app[k].id)), `${engine} ${who}`);
    }
  }
  EVID.counts.C02 = res;
  ctx.note(JSON.stringify(res).slice(0, 380));
});

secTest('P2A-C03-DOCUMENTS-WITH-TYPE', { area: 'reports', sec: ['PHASE2A-C', 'REV-045'], title: 'documents_with_type (stored filter docEntityType = EMPLOYEE): unscoped views return all 486 live employee documents; a tenant view returns exactly its consistent documents (375 for R, 11 for O); the 100 conflict documents stored with R are excluded from R (REV-045), in both candidate engines' }, async (ctx) => {
  const def = await loadReport('R2');
  const docsOf = (r) => set(r.out.rows.map((x) => x.docNumber).filter((n) => typeof n === 'string' && n.startsWith('P2A-D-')));
  const empDocs = M.docs.filter((d) => d.ownerType === 'EMPLOYEE' && !d.deleted);
  for (const [label, r] of [['historical', await all('hist', def, caller('CREATOR'))], ['default-platform', await all('def', def, caller('CREATOR'))]]) {
    need(r.out, `${label}: ${JSON.stringify(r.err)}`);
    violation('UNSCOPED_486', sameSet(docsOf(r), set(empDocs.map((d) => d.number))), `${label}: ${docsOf(r).size}`);
  }
  const res = {};
  for (const [who, t] of [['SYSADMIN', 'R'], ['O_HR', 'O']]) {
    const want = set(empDocs.filter((d) => docTenant(d) === t).map((d) => d.number));
    for (const engine of ['def', 'safe']) {
      const r = await all(engine, def, caller(who, t));
      need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
      res[`${engine} ${who}@${t}`] = docsOf(r).size;
      violation('TENANT_DOCS_EXACT', sameSet(docsOf(r), want), `${engine} ${who}@${t}: ${docsOf(r).size} vs ${want.size} ${JSON.stringify(diffOf(docsOf(r), want))}`);
    }
  }
  EVID.counts.C03 = res;
  ctx.note(JSON.stringify(res));
});

secTest('P2A-C04-JOINED-FILTER-PARITY', { area: 'reports', sec: ['PHASE2A-C'], title: 'with a joined-document filter present, every engine applies it to the joined rows the same way (a parent without a matching document is not returned, historically and now); without it the parent stays — for unscoped and tenant views' }, async (ctx) => {
  const base = await loadReport('R4');
  const filtered = asDefinition(base, { filters: [{ fieldName: 'docName', operator: 'like', value: 'emp-via-parent', valueType: 'string' }] });
  const res = {};
  const parents = (r) => set(r.out.rows.filter((x) => EMP_IDS.has(x.empId)).map((x) => x.empId));
  const h = await all('hist', filtered, caller('CREATOR'));
  const d = await all('def', filtered, caller('CREATOR'));
  need(h.out && d.out, `filtered: ${JSON.stringify(h.err ?? d.err)}`);
  const wantAll = set(M.docs.filter((x) => x.cat === 'emp-via-parent').map((x) => x.ownerId).filter((id) => !EMP_IDS.get(id).deleted));
  violation('FILTER_PARITY_UNSCOPED', sameSet(parents(h), wantAll) && sameSet(parents(d), wantAll), `historical ${parents(h).size}, default ${parents(d).size}, want ${wantAll.size}`);
  for (const engine of ['def', 'safe']) {
    const r = await all(engine, filtered, caller('SYSADMIN'));
    need(r.out, `${engine}: ${JSON.stringify(r.err)}`);
    const want = engine === 'safe' ? set([...wantAll].filter((id) => EMP_IDS.get(id).agency === M.AG.R)) : wantAll;
    res[engine] = parents(r).size;
    violation('FILTER_TENANT', sameSet(parents(r), want), `${engine}: ${parents(r).size} vs ${want.size}`);
  }
  ctx.note(`filtered parents: historical ${parents(h).size}, default-platform ${parents(d).size}, tenant ${JSON.stringify(res)}`);
});

secTest('P2A-C05-BD10-SHARING', { area: 'reports', sec: ['PHASE2A-C', 'BD-10', 'DOC105-PR-03'], title: 'BD-10 is preserved: an employee grant widens no document access through reports — the safe runtime shows a partner-agency HR user its own agency plus the canView-granted employee (canView = false opens nothing), and the documents it joins for the granted employee are a subset of what the documents list already shows the same user; agency-bound roles hold neither reports:read nor documents:read' }, async (ctx) => {
  const empDef = asDefinition(await loadReport('R3'), { sorting: [] });
  const s = await all('safe', empDef, caller('AGHR'));
  need(s.out, `safe employees: ${JSON.stringify(s.err)}`);
  const got = set(s.out.rows.map((x) => x.id).filter((id) => EMP_IDS.has(id)));
  const want = set(M.employees.filter((e) => !e.deleted && e.owner === 'R' && (e.agency === M.AG.R2 || e.id === M.emp.R0.id)).map((e) => e.id));
  violation('GRANTED_EMPLOYEE_VISIBLE', sameSet(got, want), `safe AGHR employees: ${got.size} vs ${want.size}`);
  violation('NO_VIEW_FALSE_GRANT', !got.has(M.emp.R1.id), 'canView = false grant opened R1');
  const list = await api('GET', `/documents?entityType=EMPLOYEE&entityId=${M.emp.R0.id}`, { token: TOK.AGHR });
  need(ok2(list), `documents list: HTTP ${list.status}`);
  const listed = new Set(listOf(list).filter((d) => d.entityId === M.emp.R0.id).map((d) => d.documentNumber));
  // Phase 2B PD-4: the default engine applies the same agency policy, so BD-10
  // is asserted for both engines (before: safe runtime only).
  let joined = [];
  for (const engine of ['safe', 'def']) {
    const docs = await all(engine, await loadReport('R4'), caller('AGHR'));
    need(docs.out, `${engine} employees_documents: ${JSON.stringify(docs.err)}`);
    const j = docs.out.rows.filter((x) => x.empId === M.emp.R0.id && x.docNumber).map((x) => x.docNumber);
    if (engine === 'safe') joined = j;
    violation('REPORT_NOT_WIDER_THAN_DOCUMENT_LIST', j.every((n) => listed.has(n)), `${engine}: joined ${j.length}, listed ${listed.size}`);
    const r1 = docs.out.rows.filter((x) => x.empId === M.emp.R1.id);
    violation('NO_DOCS_VIA_VIEW_FALSE_GRANT', r1.length === 0, `${engine}: R1 rows ${r1.length}`);
  }
  const roles = await q(`SELECT r.name, bool_or(p.name = 'reports:read') rr, bool_or(p.name = 'documents:read') dr FROM roles r JOIN role_permissions rp ON rp."roleId" = r.id JOIN permissions p ON p.id = rp."permissionId"
    WHERE r.name IN ('Agency Manager', 'Agency User') AND r."deletedAt" IS NULL GROUP BY r.name`);
  violation('AGENCY_ROLES_NO_REPORTS', roles.length > 0 && roles.every((r) => !r.rr && !r.dr), JSON.stringify(roles));
  const grouped = await page('safe', { dataSource: 'employees_documents', sorting: [], filters: [],
    columns: [col('empId', { isGrouped: true }), col('docNumber', { isAggregated: true, aggregationType: 'COUNT' })] }, caller('AGHR'));
  const groups = grouped.out?.rows.filter(row => EMP_IDS.has(row.empId)) ?? [];
  violation('AGENCY_GROUPS', groups.length === 6 && sameSet(set(groups.map(row => row.empId)), want), 'expected five agency employees and one grant');
  violation('BD10_GROUPS', groups.find(row => row.empId === M.emp.R0.id)?.docNumber === joined.length, 'grouped count of visible documents for grant');
  EVID.counts.C05 = { safeEmployees: got.size, grantedEmployeeJoinedDocs: joined.length, documentsListed: listed.size };
  ctx.note(JSON.stringify(EVID.counts.C05));
});

// ═══ Group D — stored reports ══════════════════════════════════════════════
secTest('P2A-D01-UNSTAMPED-PRIVATE', { area: 'reports', sec: ['PHASE2A-D', 'SEC-08'], title: 'the 4 private reports without tenantId stay runnable by their creators and by nobody else (same-tenant users, another tenant, platform users who are not the creator: 404); they are listed only for their creators; no stamping happens' }, async () => {
  for (const key of ['R1', 'R2', 'R3', 'R4']) {
    const owner = M.reports[key].creator;
    const r = await runHttp(owner, key, { page: 1, limit: 5 });
    violation('CREATOR_RUNS', ok2(r), `${owner} run ${key}: HTTP ${r.status} ${codeOf(r)}`);
    for (const who of ['HR', 'TADMIN', 'O_HR', 'MULTI_O', owner === 'CREATOR' ? 'SYSADMIN' : 'CREATOR', 'SUPPORT', 'SUPER']) {
      if (who === owner) continue;
      const x = await runHttp(who, key, { page: 1, limit: 5 });
      violation('OTHERS_DENIED', [403, 404].includes(x.status) && noLeak(x), `${who} run ${key}: HTTP ${x.status}`);
      const list = await api('GET', '/reports', { token: TOK[who] });
      violation('NOT_LISTED', !JSON.stringify(list.body ?? '').includes(M.reports[key].id), `${who} lists ${key}`);
    }
  }
  const stamps = await q(`SELECT count(*)::int n FROM reports WHERE id = ANY($1::text[]) AND "tenantId" IS NULL`, [['R1', 'R2', 'R3', 'R4'].map((k) => M.reports[k].id)]);
  violation('STILL_UNSTAMPED', stamps[0].n === 4, `unstamped ${stamps[0].n}`);
});

secTest('P2A-D02-SHARED-REPORT', { area: 'reports', sec: ['PHASE2A-D', 'SEC-08'], title: 'the shared employees report: the explicit same-tenant reader runs it (rows of its tenant only), a multi-membership reader runs it in the report tenant but not after switching to the other tenant, a pre-existing cross-tenant share row grants nothing, and unshared same-tenant users get 404' }, async () => {
  for (const who of ['SYSADMIN', 'SHARED', 'MULTI']) {
    const r = await runHttp(who, 'R5');
    violation('READER_RUNS', ok2(r), `${who}: HTTP ${r.status} ${codeOf(r)}`);
    const rows = payloadOf(r).rows.filter((x) => EMP_IDS.has(x.id));
    violation('TENANT_ROWS_ONLY', rows.every((x) => EMP_IDS.get(x.id).owner === 'R'), `${who}: foreign rows`);
  }
  for (const who of ['MULTI_O', 'O_HR', 'HR', 'FIN']) {
    const r = await runHttp(who, 'R5');
    violation('NON_READER_DENIED', [403, 404].includes(r.status) && noLeak(r), `${who}: HTTP ${r.status}`);
  }
});

// Exercise all access ranks without changing any stored share or role.
// The real HTTP list and run checks above and below cover the persisted fence.
secTest('P2C-05-SHARE-LEVELS', { area: 'reports', sec: ['PHASE2C'], title: 'the same-tenant rank, revocation and public fallback respect the tenant fence' }, async () => {
  const report = await loadReport('R5');
  const levels = ['VIEW', 'RUN', 'EDIT', 'SHARE'];
  let permission = null;
  const svc = new X.RS({ reportShare: { findUnique: async () => permission && { permission } } }, FLAGS_OFF);
  const check = async (who, rank, def = report) => {
    for (const [i, level] of levels.entries()) {
      let status = 200;
      try { await svc.assertReportAccessOrThrow(def, caller(who), level); }
      catch (e) { status = e.getStatus?.(); }
      violation('SHARE_BOUNDARY', status === (i < rank ? 200 : 404), who + ' ' + level + ' ' + status);
    }
  };
  for (const [i, level] of levels.entries()) {
    permission = level;
    await check('SHARED', i + 1);
    await check('O_HR', 0);
  }
  permission = null;
  await check('SHARED', 0);
  await check('SYSADMIN', 4);
  const visible = { ...report, visibility: 'PUBLIC_IN_TENANT' };
  svc.resolveCallerPermissions = async () => new Set(['reports:read']);
  await check('SHARED', 2, visible);
  await check('O_HR', 0, visible);
  svc.resolveCallerPermissions = async () => new Set();
  await check('SHARED', 0, visible);
});

// Phase 2B (PHASE2A-PD-2 = B, approved 2026-12-19; doc 107 §8): binding.
// Before: OBSERVED (a) — the tenant-O user saw the tenant-R report in its list.
// After: the list applies the run fence; the historical share row is kept.
secTest('P2A-D02-CROSS-TENANT-SHARE-LISTING', { area: 'reports', sec: ['PHASE2A-PD-2', 'SEC-08', 'BD-05'], title: 'PD-2 = B: GET /reports for a tenant-O user holding a pre-existing share row of the tenant-R report does not list it (no definition disclosed), run stays 404, and the historical share row is still present, unchanged' }, async () => {
  const shareBefore = await q(`SELECT to_jsonb(s)::text j FROM report_shares s WHERE "reportId" = $1 ORDER BY "userId"`, [M.reports.R5.id]);
  const list = await api('GET', '/reports', { token: TOK.O_HR });
  violation('LIST_OK', ok2(list), `list HTTP ${list.status}`);
  const listed = JSON.stringify(list.body ?? '').includes(M.reports.R5.id);
  violation('FOREIGN_SHARE_NOT_LISTED', !listed, 'tenant-O user lists the tenant-R report');
  const run = await runHttp('O_HR', 'R5');
  violation('FOREIGN_SHARE_RUN_404', run.status === 404 && noLeak(run), `run HTTP ${run.status}`);
  const shareAfter = await q(`SELECT to_jsonb(s)::text j FROM report_shares s WHERE "reportId" = $1 ORDER BY "userId"`, [M.reports.R5.id]);
  violation('SHARE_ROWS_KEPT', shareBefore.length > 0 && JSON.stringify(shareBefore) === JSON.stringify(shareAfter), `share rows ${shareBefore.length} → ${shareAfter.length}`);
  EVID.diffs.crossTenantShareListing = { status: list.status, listed, decision: 'PD-2 = B' };
});

secTest('P2A-D03-DEFINITIONS-AND-ORDER', { area: 'reports', sec: ['PHASE2A-D', 'DOC105-PR-07'], title: 'stored definitions are read, never rewritten (columns, filters, sorting, shares unchanged after every run and export); the user sort of a stored report is applied identically by the historical and the default engine; the default order of the finance report is the historical one (createdAt DESC)' }, async () => {
  const fp = async () => (await q(`SELECT encode(sha256(convert_to(string_agg(j, E'\\n' ORDER BY j), 'UTF8')), 'hex') sha FROM (
      SELECT to_jsonb(r)::text j FROM reports r WHERE id = ANY($1::text[]) UNION ALL SELECT to_jsonb(c)::text FROM report_columns c WHERE "reportId" = ANY($1::text[])
      UNION ALL SELECT to_jsonb(f)::text FROM report_filters f WHERE "reportId" = ANY($1::text[]) UNION ALL SELECT to_jsonb(s)::text FROM report_sorting s WHERE "reportId" = ANY($1::text[])
      UNION ALL SELECT to_jsonb(s)::text FROM report_shares s WHERE "reportId" = ANY($1::text[])) z`, [Object.values(M.reports).map((r) => r.id)]))[0].sha;
  const before = await fp();
  const r3 = await loadReport('R3');
  const h = await all('hist', r3, caller('CREATOR'));
  const d = payloadOf(await runHttp('CREATOR', 'R3'));
  const ordH = h.out.rows.filter((x) => EMP_IDS.has(x.id)).map((x) => x.id);
  const ordD = d.rows.filter((x) => EMP_IDS.has(x.id)).map((x) => x.id);
  violation('USER_SORT_PRESERVED', JSON.stringify(ordH) === JSON.stringify(ordD), `historical vs default order differ (${ordH.length}/${ordD.length})`);
  const lastNames = d.rows.filter((x) => EMP_IDS.has(x.id)).map((x) => x.lastName);
  violation('SORTED_BY_LASTNAME', lastNames.every((v, i) => i === 0 || lastNames[i - 1] < v), 'synthetic rows not sorted by lastName');
  const r6 = await loadReport('R6');
  const hf = (await all('hist', r6, caller('CREATOR'))).out.rows.filter((x) => finById.has(x.id)).map((x) => x.id);
  const df = payloadOf(await runHttp('CREATOR', 'R6')).rows.filter((x) => finById.has(x.id)).map((x) => x.id);
  const byCreated = [...FIN.all68].sort((a, b) => finById.get(a).n - finById.get(b).n); // createdAt = BASE - n minutes: n ascending = createdAt DESC
  violation('DEFAULT_ORDER_HISTORICAL', JSON.stringify(hf) === JSON.stringify(byCreated) && JSON.stringify(df) === JSON.stringify(byCreated), 'finance default order differs');
  await exportHttp('CREATOR', 'R6', 'excel');
  violation('DEFINITIONS_UNCHANGED', (await fp()) === before, 'a stored definition changed during run/export');
});

// ═══ Group E — attendance and orphans ══════════════════════════════════════
const ATT_IDS = new Set(M.att.map((r) => r.id));
const attWant = { all: set(M.att.map((r) => r.id)), live: set(M.att.filter((r) => !r.orphan).map((r) => r.id)), R: set(M.att.filter((r) => r.owner === 'R').map((r) => r.id)), O: set(M.att.filter((r) => r.owner === 'O').map((r) => r.id)) };
const ATT_REPORT = () => ({ id: '__p2a_att__', dataSource: 'attendance', columns: [col('id'), col('employeeId'), col('date'), col('workingHours')], filters: [], sorting: [] });

secTest('P2A-E01-ATTENDANCE-ORPHANS', { area: 'reports', sec: ['PHASE2A-E', 'DOC100-F-4'], title: 'attendance (doc 100 F-4): the historical engine returns all 4,919 records (orphans included); the default engine and the safe runtime exclude the 152 orphan records from rows and totals for every caller and report them separately — platform: count 152, all without tenant ownership; tenant callers: 0 (unstamped orphans are never attributed); tenant R gets its 4,500 records, tenant O its 267' }, async (ctx) => {
  const rep = ATT_REPORT();
  const h = await all('hist', rep, caller('CREATOR'));
  need(h.out, `historical: ${JSON.stringify(h.err)}`);
  const hg = set(h.out.rows.map((x) => x.id).filter((id) => ATT_IDS.has(id)));
  violation('HISTORICAL_ALL', sameSet(hg, attWant.all), `historical: ${hg.size}`);
  const seed = EVID.fixture.seedOrphanAttendance;
  const res = { historical: hg.size };
  for (const [engine, who, t, want] of [['def', 'CREATOR', 'R', attWant.live], ['def', 'HR', 'R', attWant.R], ['def', 'O_HR', 'O', attWant.O], ['safe', 'CREATOR', 'R', attWant.R], ['safe', 'HR', 'R', attWant.R], ['safe', 'O_HR', 'O', attWant.O]]) {
    const r = await all(engine, rep, caller(who, t));
    need(r.out, `${engine} ${who}: ${JSON.stringify(r.err)}`);
    const got = set(r.out.rows.map((x) => x.id).filter((id) => ATT_IDS.has(id)));
    const h2 = r.out.historicalOrphans;
    res[`${engine} ${who}@${t}`] = { rows: got.size, orphans: h2 };
    violation('ROWS_EXACT', sameSet(got, want), `${engine} ${who}@${t}: ${got.size} vs ${want.size}`);
    violation('NO_ORPHAN_ROW', [...got].every((id) => !M.att.find((x) => x.id === id)?.orphan), `${engine} ${who}`);
    const platform = engine === 'def' && caller(who, t).agencyIsSystem;
    if (platform) {
      violation('PLATFORM_ORPHAN_SUMMARY', h2 && h2.count === 152 + seed.n && h2.withoutTenantOwnership === 152 + seed.u, `${engine} ${who}: ${JSON.stringify(h2)}`);
    } else {
      violation('TENANT_ORPHANS_NOT_ATTRIBUTED', !h2 || (h2.count === 0 && h2.withoutTenantOwnership === undefined), `${engine} ${who}@${t}: ${JSON.stringify(h2)}`);
    }
  }
  const historical = await page('def', { ...rep, columns: [col('id', { isAggregated: true, aggregationType: 'COUNT' })],
    filters: [{ fieldName: 'id', operator: 'in', value: [...ATT_IDS].join(',') }] }, caller('CREATOR', 'R'));
  violation('HISTORICAL_HOURS', historical.out?.historicalOrphans?.count === 152
    && historical.out.historicalOrphans.workingHours === 870 && historical.out.rows[0].id === attWant.live.size,
    JSON.stringify(historical.out?.historicalOrphans ?? historical.err));
  for (const [who, t, ids] of [['HR', 'R', attWant.R], ['O_HR', 'O', attWant.O]]) {
    const result = await page('safe', { ...rep, columns: [col('id', { isAggregated: true, aggregationType: 'COUNT' })],
      filters: [{ fieldName: 'id', operator: 'in', value: [...ATT_IDS].join(',') }] }, caller(who, t));
    violation('SUMMARY_NO_ORPHANS', result.out?.rows[0]?.id === ids.size && !result.out.historicalOrphans?.count, who);
  }
  EVID.counts.E01 = res;
  ctx.note(JSON.stringify(res).slice(0, 380));
});

secTest('P2A-E02-ORPHAN-EXPORT-AND-HTTP', { area: 'reports', sec: ['PHASE2A-E', 'DOC100-F-4'], title: 'over HTTP the same separation holds: a tenant preview of attendance counts 4,500 records and no orphan; the orphan identities are never shown as rows; no replacement parent was created for a missing employee' }, async () => {
  const p = await previewHttp('HR', ATT_REPORT());
  violation('PREVIEW_OK', ok2(p), `HTTP ${p.status} ${codeOf(p)}`);
  const b = payloadOf(p);
  violation('TENANT_TOTAL', b.total === 4500, `total ${b.total}`);
  violation('TENANT_NO_ORPHAN_COUNT', !b.historicalOrphans || b.historicalOrphans.count === 0, JSON.stringify(b.historicalOrphans));
  const missing = M.MISSING.E;
  violation('NO_ORPHAN_IDENTITY_IN_ROWS', !JSON.stringify(b.rows).includes(missing[0]) && !JSON.stringify(b.rows).includes(missing[1]), 'orphan employee id in rows');
  const parents = await one(`SELECT count(*)::int n FROM employees WHERE id = ANY($1::text[])`, [missing]);
  violation('NO_REPLACEMENT_PARENT', parents.n === 0, `${parents.n} parents created`);
});

// ═══ Group F — authorization and tenant isolation ══════════════════════════
secTest('P2A-F01-PERSONA-MATRIX', { area: 'reports', sec: ['PHASE2A-F', 'SEC-08', 'BD-01', 'BD-05', 'R-09'], title: 'persona matrix over HTTP (preview, run, export): platform SUPPORT/OPERATOR/SUPER unscoped; System Admin role without platform authority, tenant admin, HR, Finance, agency-bound HR and the multi-membership user scoped to their selected tenant; users without finance:read, documents:read or reports:export refused; the no-tenant user refused; error responses disclose nothing' }, async (ctx) => {
  const fin = await loadReport('R6'); const ed = await loadReport('R4'); const dwt = await loadReport('R2');
  const all68 = 68 + EVID.fixture.seedFinanceNonDeleted;
  const cases = [
    ['CREATOR', fin, all68], ['SUPPORT', fin, all68], ['SUPER', fin, all68],
    ['SYSADMIN', fin, 52], ['TADMIN', fin, 52], ['HR', fin, 52], ['FIN', fin, 52], ['AGHR', fin, 52], ['MULTI', fin, 52], ['MULTI_O', fin, 2], ['O_HR', fin, 2],
    ['REC', fin, 'deny'], ['RO', fin, 'deny'], ['PA_REC', fin, 'deny'], ['NOTENANT', fin, 'deny'],
    ['FIN', ed, 'deny'], ['FIN', dwt, 'deny'], ['REC', ed, 'ok'], ['RO', dwt, 'ok'],
  ];
  const out = [];
  for (const [who, rep, want] of cases) {
    const r = await previewHttp(who, rep);
    const b = payloadOf(r);
    out.push(`${who}/${rep.dataSource}:${r.status}${ok2(r) ? `/${b.total}` : `/${codeOf(r)}`}`);
    if (want === 'deny') violation('DENIED', [401, 403, 404].includes(r.status) && noLeak(r), `${who} ${rep.dataSource}: HTTP ${r.status}`);
    else if (want === 'ok') violation('ALLOWED', ok2(r), `${who} ${rep.dataSource}: HTTP ${r.status}`);
    else violation('SCOPED_TOTAL', ok2(r) && b.total === want, `${who} ${rep.dataSource}: HTTP ${r.status} total ${b?.total} want ${want}`);
  }
  for (const who of ['RO', 'REC']) {
    const x = await exportHttp(who, 'R7', 'excel');
    out.push(`${who}/export:${x.status}`);
    violation('EXPORT_PERMISSION_REQUIRED', [403, 404].includes(x.status) && noLeak(x), `${who} export: HTTP ${x.status}`);
  }
  EVID.http.personaMatrix = out;
  for (let i = 0; i < out.length; i += 8) ctx.note(out.slice(i, i + 8).join(' '));
});

secTest('P2A-F02-SORT-FILTER-PAGE-ISOLATION', { area: 'reports', sec: ['PHASE2A-F', 'SEC-08'], title: 'sorting, filtering and paging never widen a tenant view: a tenant-O caller filtering or sorting the employees report by values of tenant R, or paging past its rows, receives only tenant-O rows; totals match the rows it may see' }, async () => {
  const emp = await loadReport('R3');
  for (const [label, patch] of [
    ['filter R name', { filters: [{ fieldName: 'firstName', operator: 'like', value: 'EmpR', valueType: 'string' }] }],
    ['filter lastName', { filters: [{ fieldName: 'lastName', operator: 'like', value: 'P2A-', valueType: 'string' }] }],
    ['sort desc', { sorting: [{ columnName: 'firstName', direction: 'DESC' }] }],
  ]) {
    const rep = asDefinition(emp, patch);
    for (const engine of ['def', 'safe']) {
      for (let p = 1; p <= 3; p++) {
        const r = await page(engine, rep, caller('O_HR'), { pageNo: p, limit: 10 });
        need(r.out, `${engine} ${label}: ${JSON.stringify(r.err)}`);
        const foreign = r.out.rows.filter((x) => EMP_IDS.has(x.id) && EMP_IDS.get(x.id).owner !== 'O');
        violation('NO_FOREIGN_ROW', foreign.length === 0 && r.out.rows.every((x) => !x.id || EMP_IDS.has(x.id) || false), `${engine} ${label} p${p}: ${foreign.length} foreign, ${r.out.rows.length} rows`);
        violation('TOTAL_IN_SCOPE', r.out.total <= 15, `${engine} ${label}: total ${r.out.total}`);
      }
    }
  }
});

secTest('P2A-F03-PR03-LIST-PARITY', { area: 'reports', sec: ['PHASE2A-F', 'DOC105-PR-03'], title: 'PR-03 list parity is preserved for the partner-agency HR user: the safe runtime\'s employees report equals the employee list endpoint for the same user (own agency + canView grant)' }, async () => {
  const s = await all('safe', asDefinition(await loadReport('R3'), { sorting: [] }), caller('AGHR'));
  need(s.out, JSON.stringify(s.err));
  const rep = set(s.out.rows.map((x) => x.id).filter((id) => EMP_IDS.has(id)));
  const listed = new Set();
  for (let p = 1; p <= 5; p++) {
    const l = await api('GET', `/employees?page=${p}&limit=100`, { token: TOK.AGHR });
    need(ok2(l), `employees list: HTTP ${l.status}`);
    const xs = listOf(l); xs.forEach((x) => { if (EMP_IDS.has(x.id)) listed.add(x.id); });
    if (xs.length < 100) break;
  }
  violation('LIST_PARITY', sameSet(rep, listed), `report ${rep.size}, list ${listed.size} ${JSON.stringify(diffOf(rep, listed))}`);
});

// Phase 2B (PHASE2A-PD-4 = B, approved 2026-12-19; doc 107 §8): binding.
// Before: OBSERVED (a) — default 49, safe 6 for the partner-agency HR user.
// After: both engines apply the PR-03 (a) agency scope: 6 (5 own + 1 canView grant).
secTest('P2A-F04-DEFAULT-AGENCY-SCOPE', { area: 'reports', sec: ['PHASE2A-PD-4', 'DOC105-PR-03', 'BD-10'], title: 'PD-4 = B: the employees report for the partner-agency HR user returns the same 6 employees (own agency 5 + the canView grant; the canView = false grant opens nothing) in the default engine and the safe runtime, equal to the employee list' }, async () => {
  const rep = asDefinition(await loadReport('R3'), { sorting: [] });
  const d = await all('def', rep, caller('AGHR')); const s = await all('safe', rep, caller('AGHR'));
  need(d.out && s.out, `default/safe: ${JSON.stringify(d.err ?? s.err)}`);
  const ids = (r) => set(r.out.rows.map((x) => x.id).filter((id) => EMP_IDS.has(id)));
  const want = set(M.employees.filter((e) => !e.deleted && e.owner === 'R' && (e.agency === M.AG.R2 || e.id === M.emp.R0.id)).map((e) => e.id));
  violation('DEFAULT_AGENCY_SCOPED', sameSet(ids(d), want), `default ${ids(d).size} vs ${want.size} ${JSON.stringify(diffOf(ids(d), want))}`);
  violation('SAFE_AGENCY_SCOPED', sameSet(ids(s), want), `safe ${ids(s).size} vs ${want.size}`);
  violation('ENGINES_EQUAL', sameSet(ids(d), ids(s)), 'default and safe differ');
  violation('NO_VIEW_FALSE_GRANT', !ids(d).has(M.emp.R1.id), 'canView = false grant opened R1 in the default engine');
  EVID.diffs.agencyScope = { default: ids(d).size, safe: ids(s).size, expected: want.size, decision: 'PD-4 = B' };
});

// ═══ Group G — data preservation (last) ════════════════════════════════════
secTest('P2A-G01-NO-DATA-OR-SCHEMA-CHANGE', { area: 'reports', sec: ['PHASE2A-G', 'DB-01', 'DB-02', 'DB-05'], title: 'nothing changed while every test above ran: schema metadata (columns, types, nullability, defaults, constraints incl. validation state, indexes, triggers, enums, sequences), full-row SHA-256 fingerprints and counts of 27 tables, tenant stamps, amounts, orphan references, report definitions and deletedAt of every synthetic row are identical before and after' }, async (ctx) => {
  const S1 = await snapshot();
  EVID.preservation.after = S1;
  violation('SCHEMA_UNCHANGED', S1.schema.sha === S0.schema.sha && S1.schema.n === S0.schema.n, `schema ${S0.schema.sha.slice(0, 12)} → ${S1.schema.sha.slice(0, 12)}`);
  const changed = PRESERVED_TABLES.filter((t) => S1.tables[t].sha !== S0.tables[t].sha || S1.tables[t].n !== S0.tables[t].n);
  violation('ROWS_UNCHANGED', changed.length === 0, `changed: ${changed.map((t) => `${t} ${S0.tables[t].n}→${S1.tables[t].n}`).join(', ')}`);
  violation('DETAIL_UNCHANGED', S1.detail.stamps.sha === S0.detail.stamps.sha, 'tenant stamps / amounts / orphan references changed');
  ctx.note(`schema items ${S1.schema.n}, sha ${S1.schema.sha.slice(0, 16)}; rows ${PRESERVED_TABLES.reduce((s, t) => s + S1.tables[t].n, 0)} in ${PRESERVED_TABLES.length} tables`);
});
