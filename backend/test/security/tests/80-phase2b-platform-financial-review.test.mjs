// Phase 2B — report access decisions and the independent platform financial
// review (doc 107; Product Owner approval 2026-12-19: PHASE2A-PD-1 = A plus
// independent financial review, PD-2 = B, PD-4 = B, PD-3 withdrawn).
//
// Runs on the Phase 2A synthetic fixture (lib/phase2a-fixture.mjs) in the
// disposable secfix database only. Expected results come from the fixture
// MODEL (never from the system under test). Groups:
//   A  access matrix of GET /platform/financial-review (personas, anonymous,
//      platform authority without finance:read, revocation of authority and
//      of the permission between two requests);
//   B  population, classification, conflicts-only view, tenant filter,
//      exact per-currency totals over the whole filtered set, pagination;
//   C  audit: one append-only platform_audit_logs entry per request with
//      minimal metadata (no amounts, references, names, raw filter values),
//      existing entries byte-identical, every new entry accounted for;
//      fail-closed when the entry cannot be recorded (review, and unscoped
//      platform finance report run / preview / export);
//   D  PD-2 selected-tenant override validation over HTTP;
//   G  nothing but the accounted audit entries changed (schema + 28 tables).
//
// Temporary disposable-only manipulations (each restored byte-identically and
// proven by group G): removal of one platform_admins row (revocation), of one
// role_permissions row (permission loss), and one synthetic
// platform_audit_logs row that occupies the next sequence value (audit
// failure injection).
import { after, before } from 'node:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, violation, need } from '../lib/harness.mjs';
import { api, payloadOf, switchTenant } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { pathToFileURL } from 'node:url';
import { DIST_DIR, WORK_DIR, backendRequire, readEnvFile, dbUrl } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';
import { startServer } from '../lib/server.mjs';
import { phase2aModel, buildPhase2aFixture, removePhase2aFixture } from '../lib/phase2a-fixture.mjs';

const M = phase2aModel();
const TOK = {};
const ME = {};
const EVID = { access: {}, review: {}, audit: {}, preservation: {}, fixture: {} };
let D, S0, AUDIT0, pool, prisma;
const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);
const FLAGS_OFF = { tenantSafeReportsEnabled: () => false, tenantContextRequiredForSafeReports: () => true };
const AUDIT_CODE = 'FINANCE.PLATFORM_AUDIT_UNAVAILABLE';
const REASON = 'phase2b-platform-financial-read';
const ROW_FIELDS = ['id', 'reference', 'entityType', 'transactionDate', 'transactionType', 'status', 'currency', 'companyDisbursedAmount', 'employeeOrAgencyPaidAmount',
  'deductionAmount', 'storedTenantId', 'storedTenantName', 'derivedTenantId', 'derivedTenantName', 'ownerInconsistent', 'classification', 'attributedTenantId', 'parentState'].sort();
const TARGET_KEYS = new Set(['outcome', 'requestId', 'scope', 'classFilter', 'page', 'pageSize', 'total', 'returnedRows', 'matching', 'inferred', 'conflict', 'unresolved',
  'currencies', 'reason', 'source', 'filterCount']);

// ── model-derived expectations ─────────────────────────────────────────────
const set = (xs) => new Set(xs);
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const FIN = {
  all68: set(M.fin.filter((f) => !f.deleted).map((f) => f.id)),
  r52: set(M.fin.filter((f) => !f.deleted && f.stamp === 'R' && f.cat !== 'conflict').map((f) => f.id)),
  o2: set(M.fin.filter((f) => f.cat === 'via-parent-other-tenant').map((f) => f.id)),
  conflict14: set(M.fin.filter((f) => f.cat === 'conflict').map((f) => f.id)),
  deleted: M.fin.find((f) => f.deleted).id,
  deletedParent: M.fin.find((f) => f.cat === 'agree-deleted-parent').id,
};
const finById = new Map(M.fin.map((f) => [f.id, f]));
const expectedClass = (f) => (f.cat === 'conflict' ? 'CONFLICT' : f.cat === 'via-parent-other-tenant' ? 'INFERRED' : 'MATCHING');
const expectedDerived = (f) => (f.cat === 'conflict' || f.cat === 'via-parent-other-tenant' ? M.T.O : M.T.R);
/** Independent model of a non-fixture record: owner tenant and class (REV-045). */
const OWNER_CONFLICT = Symbol('owner-conflict');
function modelBackground(r) {
  const consistent = (stamp, owner) => (stamp != null && owner != null && stamp !== owner ? OWNER_CONFLICT : (stamp ?? owner));
  const person = (id, t, at) => (id == null ? null : consistent(t ?? null, at ?? null));
  let owner = null;
  if (r.et === 'EMPLOYEE') owner = person(r.e_id, r.e_t, r.e_at);
  else if (r.et === 'APPLICANT') owner = person(r.ap_id, r.ap_t, r.ap_at);
  else if (r.et === 'AGENCY') owner = r.ag_id == null ? null : r.ag_t;
  else if (r.et === 'ATTENDANCE') owner = r.ar_id == null ? null : consistent(r.ar_t ?? null, person(r.re_id, r.re_t, r.re_at));
  const cls = owner === OWNER_CONFLICT ? 'CONFLICT'
    : (r.stored != null && owner != null && r.stored !== owner) ? 'CONFLICT'
      : owner == null ? 'UNRESOLVED' : r.stored == null ? 'INFERRED' : 'MATCHING';
  return { stored: r.stored, owner: owner === OWNER_CONFLICT ? null : owner, cls };
}
const BG = () => EVID.fixture.background;
const bgCount = (cls) => BG().filter((r) => r.cls === cls).length;
const AMT = [['companyDisbursed', 'a'], ['employeeOrAgencyPaid', 'b'], ['deducted', 'c']];
/** Exact per-currency sums of the model rows (null deduction counts as 0, as SUM ignores NULL). */
function modelTotals(rows) {
  const out = {};
  for (const f of rows) {
    const t = out[f.currency] ??= { count: 0, companyDisbursed: new D(0), employeeOrAgencyPaid: new D(0), deducted: new D(0) };
    t.count++;
    for (const [k, m] of AMT) if (f[m] !== null) t[k] = t[k].plus(new D(f[m]));
  }
  return out;
}
const decEq = (a, b) => { try { return new D(String(a)).equals(new D(String(b))); } catch { return false; } };
function bucketMatches(bucket, exp) {
  if (!exp) return bucket.count === 0 && AMT.every(([k]) => decEq(bucket[k], 0));
  return bucket.count === exp.count && AMT.every(([k]) => decEq(bucket[k], exp[k]));
}

// ── independent date / order reference (REV-04, doc 112 §3) ────────────────
// Synthetic records: the fixed date the Phase 2A fixture writes,
// 2041-01-01T09:00:00.000Z + n days (lib/phase2a-fixture.mjs), restated here.
const FIXTURE_DATE_BASE_MS = Date.UTC(2041, 0, 1, 9, 0, 0);
const fixtureIso = (f) => new Date(FIXTURE_DATE_BASE_MS + f.n * 86_400_000).toISOString();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** PostgreSQL's text form of a stored timestamp WITHOUT time zone: no session time zone applies. */
async function storedIsoText(idList) {
  const col = await one(`SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'financial_records' AND column_name = 'transactionDate'`);
  need(col?.data_type === 'timestamp without time zone', `financial_records."transactionDate" is ${col?.data_type}; the text reference assumes timestamp without time zone`);
  const rows = await q(`SELECT id, to_char("transactionDate", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso FROM financial_records WHERE id = ANY($1::text[])`, [idList]);
  return new Map(rows.map((r) => [r.id, r.iso]));
}
/**
 * Expected order of the given records: date DESC, id ASC, from the fixed
 * fixture dates (synthetic) or the stored text (others). ISO strings of one
 * fixed width compare like the instants they denote; lower-case UUIDs compare
 * the same in JavaScript and under the database collation (asserted).
 */
async function independentOrder(idRows, extra = new Map()) {
  const idList = idRows.map((r) => r.id);
  need(idList.every((id) => UUID_RE.test(id)), 'a record id is not a lower-case UUID: the id order reference would not be collation-independent');
  const text = await storedIsoText(idList);
  const exp = idList.map((id) => ({ id, iso: extra.get(id) ?? (finById.has(id) ? fixtureIso(finById.get(id)) : text.get(id)) }));
  // The fixture must have stored exactly the fixed dates (a fixture problem, not a finding, otherwise).
  const drift = idList.filter((id) => (finById.has(id) || extra.has(id)) && text.get(id) !== exp.find((e) => e.id === id).iso);
  need(drift.length === 0, `stored dates differ from the fixed fixture dates for ${drift.length} records`);
  need(exp.every((e) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(e.iso)), 'a reference date is not a fixed-width ISO string');
  return exp.sort((a, b) => (a.iso === b.iso ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : (a.iso > b.iso ? -1 : 1)));
}

// ── HTTP helpers ───────────────────────────────────────────────────────────
async function loginAs(key) {
  const r = await api('POST', '/auth/login', { body: { email: M.users[key].email, password: readEnvFile().SECFIX_USER_PASSWORD } });
  const b = payloadOf(r) ?? {};
  need(r.status < 300 && (b.accessToken || b.access_token), `fixture login for ${key}: HTTP ${r.status}`);
  return b.accessToken || b.access_token;
}
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const review = (who, query = {}, opts = {}) => api('GET', `/platform/financial-review${Object.keys(query).length ? '?' + qs(query) : ''}`, { token: who ? TOK[who] : undefined, ...opts });
const ok2 = (r) => r.status >= 200 && r.status < 300;
const codeOf = (r) => r.body?.code ?? r.body?.error?.code ?? r.body?.message?.code ?? null;
const bodyText = (r) => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? ''));
const noFinanceLeak = (r) => { const s = bodyText(r); return !s.includes('P2A-PR-') && !M.fin.some((f) => s.includes(f.id)) && !s.includes('12345678.91') && !s.includes('99999999.99'); };
/** Every row of a review query, page by page (100 a page), plus the first page's envelope. */
async function reviewAll(who, query = {}) {
  const rows = []; let first; const pages = [];
  for (let p = 1; p <= 200; p++) {
    const r = await review(who, { ...query, page: p, pageSize: 100 });
    need(ok2(r), `review page ${p}: HTTP ${r.status} ${codeOf(r)}`);
    const b = payloadOf(r);
    first ??= b; pages.push(b.rows.length);
    rows.push(...b.rows);
    if (p >= b.meta.totalPages) break;
  }
  return { first, rows, pages };
}

// ── audit ledger ───────────────────────────────────────────────────────────
// Every request this file makes that must write a platform-finance audit
// entry is recorded here; group C compares the ledger with the new rows.
const LEDGER = [];
const expectAudit = (who, action, outcome, tenantId = null) => LEDGER.push({ actorId: M.users[who].id, action, outcome, tenantId });
const p2aActorIds = () => Object.values(M.users).map((u) => u.id);
async function auditState() {
  const r = await one(`SELECT coalesce(max(id), 0)::text AS max, count(*)::int AS n,
      encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E'\\n' ORDER BY t.id), ''), 'UTF8')), 'hex') AS sha FROM platform_audit_logs t`);
  return r;
}
async function auditPrefixSha(maxId) {
  return (await one(`SELECT count(*)::int AS n, encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text, E'\\n' ORDER BY t.id), ''), 'UTF8')), 'hex') AS sha
    FROM platform_audit_logs t WHERE t.id <= $1::bigint`, [maxId]));
}
const newFinanceAudits = (sinceId) => q(`SELECT id::text AS sid, "actorId", "tenantId", action, reason, target, ip, "userAgent" FROM platform_audit_logs
  WHERE id > $1::bigint AND (action LIKE 'PLATFORM_FINANCIAL_REVIEW_%' OR action LIKE 'PLATFORM_FINANCE_REPORT_%') ORDER BY id`, [sinceId]);
const maxAuditId = async () => (await one(`SELECT coalesce(max(id), 0)::text AS m FROM platform_audit_logs`)).m;

/**
 * Audit failure injection (disposable database only): one synthetic row takes
 * the id the sequence hands out next, so the application's next insert fails
 * with a unique violation. Removed right after; group G proves the table's
 * pre-existing rows are untouched.
 */
async function withAuditFailure(fn) {
  const s = await one(`SELECT last_value::text AS v, is_called FROM platform_audit_logs_id_seq`);
  const next = s.is_called ? (BigInt(s.v) + 1n).toString() : s.v;
  await q(`INSERT INTO platform_audit_logs (id, "actorId", "tenantId", action, reason, target, "createdAt")
    VALUES ($1::bigint, $2, NULL, 'P2B_TEST_SEQUENCE_BLOCKER', 'phase2b-test-audit-failure-injection', NULL, now())`, [next, M.users.CREATOR.id]);
  try { return await fn(); } finally { await q(`DELETE FROM platform_audit_logs WHERE id = $1::bigint AND action = 'P2B_TEST_SEQUENCE_BLOCKER'`, [next]); }
}

// ── data preservation (group G) ────────────────────────────────────────────
const PRESERVED_TABLES = ['tenants', 'agencies', 'employees', 'applicants', 'documents', 'financial_records', 'attendance_records', 'compliance_alerts',
  'vehicles', 'maintenance_records', 'reports', 'report_columns', 'report_filters', 'report_sorting', 'report_shares', 'employee_agency_access',
  'tenant_memberships', 'membership_roles', 'platform_admins', 'roles', 'role_permissions', 'permissions', 'agency_permission_overrides', 'users',
  'document_types', 'employment_contracts', 'candidate_workflow_assignments', 'employee_workflow_assignments'];
async function snapshot() {
  const tables = {};
  for (const t of PRESERVED_TABLES) {
    // users: refresh-token / last-login bookkeeping is not business data; the
    // fingerprint covers the identity and authority columns only.
    const sel = t === 'users' ? `SELECT jsonb_build_object('id', id, 'email', email, 'roleId', "roleId", 'agencyId', "agencyId", 'deletedAt', "deletedAt")::text AS j FROM users` : `SELECT to_jsonb(t)::text AS j FROM "${t}" t`;
    tables[t] = await one(`SELECT count(*)::int AS n, encode(sha256(convert_to(coalesce(string_agg(x.j, E'\\n' ORDER BY x.j), ''), 'UTF8')), 'hex') AS sha FROM (${sel}) x`);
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
  return { tables, schema };
}
/** Remove one row and put the identical row back (all columns), even when `fn` throws. */
async function withoutRow(table, where, params, fn) {
  const rows = await q(`SELECT to_jsonb(t) AS j FROM "${table}" t WHERE ${where}`, params);
  need(rows.length === 1, `${table}: expected exactly one row to remove temporarily, found ${rows.length}`);
  await q(`DELETE FROM "${table}" t WHERE ${where}`, params);
  try { return await fn(); } finally {
    await q(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}", $1::jsonb)`, [JSON.stringify(rows[0].j)]);
  }
}

// ── setup ──────────────────────────────────────────────────────────────────
before(async () => {
  EVID.fixture.build = await buildPhase2aFixture(M);
  D = backendRequire('@prisma/client').Prisma.Decimal;
  {
    const { Pool } = backendRequire('pg');
    const { PrismaPg } = backendRequire('@prisma/adapter-pg');
    const { PrismaClient } = backendRequire('@prisma/client');
    pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 2 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  for (const key of Object.keys(M.users)) TOK[key] = await loginAs(key);
  const sw = await switchTenant(TOK.MULTI2, M.T.O);
  need(sw.status < 300 && sw.accessToken, `switch-tenant MULTI2 → O: HTTP ${sw.status}`);
  TOK.MULTI_O = sw.accessToken;
  for (const key of Object.keys(TOK)) {
    const r = await api('GET', '/auth/me', { token: TOK[key] });
    const b = payloadOf(r) ?? {};
    ME[key] = { status: r.status, roleId: b.roleId ?? null, perms: new Set(b.permissions ?? b.effectivePermissions ?? []), level: b.platformAdmin?.level ?? 'NONE' };
  }
  // Fixture facts the expectations rely on (checked, not assumed).
  need(ME.CREATOR.perms.has('finance:read') && ME.CREATOR.level === 'OPERATOR', 'CREATOR: OPERATOR + finance:read');
  need(ME.SUPER.perms.has('finance:read') && ME.SUPER.level === 'SUPER', 'SUPER: SUPER + finance:read');
  need(ME.SUPPORT.perms.has('finance:read') && ME.SUPPORT.level === 'SUPPORT', 'SUPPORT: SUPPORT level with finance:read (denial must come from the level)');
  need(ME.SYSADMIN.perms.has('finance:read') && ME.SYSADMIN.level === 'NONE', 'SYSADMIN: tenant System Admin with finance:read, no platform authority');
  need(ME.FIN.perms.has('finance:read') && ME.FIN.level === 'NONE', 'FIN: Finance with finance:read, no platform authority');
  // Non-fixture ("background") financial records: the seed and whatever earlier
  // test files of the same suite run left behind. Their class is derived here
  // independently, in JS, from the raw tenant facts (REV-045 rule), never read
  // back from the service.
  const bg = await q(`SELECT fr.id, fr.currency, fr."companyDisbursedAmount"::text a, fr."employeeOrAgencyPaidAmount"::text b, fr."deductionAmount"::text c,
      fr."entityType"::text et, fr."tenantId" stored,
      e.id e_id, e."tenantId" e_t, ea."tenantId" e_at,
      ap.id ap_id, ap."tenantId" ap_t, apa."tenantId" ap_at,
      ag.id ag_id, ag."tenantId" ag_t,
      ar.id ar_id, ar."tenantId" ar_t, re.id re_id, re."tenantId" re_t, rea."tenantId" re_at
    FROM financial_records fr
    LEFT JOIN employees e ON fr."entityType"::text = 'EMPLOYEE' AND e.id = fr."entityId" LEFT JOIN agencies ea ON ea.id = e."agencyId"
    LEFT JOIN applicants ap ON fr."entityType"::text = 'APPLICANT' AND ap.id = fr."entityId" LEFT JOIN agencies apa ON apa.id = ap."agencyId"
    LEFT JOIN agencies ag ON fr."entityType"::text = 'AGENCY' AND ag.id = fr."entityId"
    LEFT JOIN attendance_records ar ON fr."entityType"::text = 'ATTENDANCE' AND ar.id = fr."entityId"
    LEFT JOIN employees re ON re.id = ar."employeeId" LEFT JOIN agencies rea ON rea.id = re."agencyId"
    WHERE fr."deletedAt" IS NULL AND NOT (fr.id = ANY($1::text[]))`, [M.fin.map((f) => f.id)]);
  EVID.fixture.background = bg.map((r) => { const m = modelBackground(r); return { id: r.id, currency: r.currency, a: r.a, b: r.b, c: r.c, ...m }; });
  // Fixture fact (checked, not assumed): no background record touches the synthetic tenants.
  const touching = EVID.fixture.background.filter((r) => [M.T.R, M.T.O].includes(r.stored) || [M.T.R, M.T.O].includes(r.owner));
  need(touching.length === 0, `${touching.length} non-fixture financial records reference the synthetic tenants`);
  S0 = await snapshot();
  AUDIT0 = await auditState();
  EVID.preservation.before = { S0, audit: AUDIT0 };
});

after(async () => {
  try {
    const dir = join(WORK_DIR, 'evidence');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'phase2b-results.json'), JSON.stringify(EVID, null, 2));
    await removePhase2aFixture(M);
  } finally {
    await prisma?.$disconnect().catch(() => {});
    await pool?.end().catch(() => {});
    await closeDb();
  }
});

// ═══ Group A — access matrix ════════════════════════════════════════════════
const ALLOWED = ['CREATOR', 'SUPER'];
const DENIED = ['SUPPORT', 'PA_REC', 'SYSADMIN', 'TADMIN', 'HR', 'SHARED', 'FIN', 'REC', 'RO', 'AGHR', 'O_HR', 'MULTI', 'MULTI_O', 'NOTENANT'];

secTest('P2B-A01-REVIEW-ACCESS-MATRIX', { area: 'finance', sec: ['PHASE2A-PD-1', 'PHASE2B-5', 'BD-01', 'REV-081'], title: 'GET /platform/financial-review is served only to OPERATOR or SUPER platform administrators holding finance:read; SUPPORT, platform authority without finance:read, tenant System Admin, Finance, HR, partner-agency HR, restricted roles, other-tenant and switched multi-tenant users, a user without membership and anonymous callers are refused without data' }, async (ctx) => {
  const matrix = {};
  for (const who of ALLOWED) {
    const r = await review(who);
    expectAudit(who, 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
    matrix[who] = r.status;
    violation('ALLOWED_PERSONA_SERVED', ok2(r) && Array.isArray(payloadOf(r)?.rows), `${who}: HTTP ${r.status} ${codeOf(r)}`);
  }
  for (const who of DENIED) {
    const r = await review(who);
    matrix[who] = `${r.status} ${codeOf(r) ?? ''}`.trim();
    violation('DENIED_PERSONA_REFUSED', r.status === 403, `${who}: HTTP ${r.status} ${codeOf(r)}`);
    violation('DENIED_NO_DATA', noFinanceLeak(r) && !payloadOf(r)?.rows, `${who}: financial data in a refusal`);
  }
  // The platform user without finance:read (Recruiter + OPERATOR): refused by the permission, not by the level.
  need(ME.PA_REC.level === 'OPERATOR' && !ME.PA_REC.perms.has('finance:read'), 'PA_REC: OPERATOR without finance:read');
  violation('PLATFORM_WITHOUT_FINANCE_READ', /^403/.test(matrix.PA_REC), `PA_REC ${matrix.PA_REC}`);
  violation('SUPPORT_LEVEL_EXCLUDED', /AUTH\.PLATFORM_ADMIN_REQUIRED/.test(matrix.SUPPORT), `SUPPORT ${matrix.SUPPORT}`);
  const anon = await review(null);
  matrix.anonymous = anon.status;
  violation('ANONYMOUS_401', anon.status === 401 && noFinanceLeak(anon), `anonymous: HTTP ${anon.status}`);
  EVID.access.matrix = matrix;
  ctx.note(JSON.stringify(matrix));
});

secTest('P2B-A02-REVOCATION-BETWEEN-REQUESTS', { area: 'finance', sec: ['PHASE2B-5', 'BD-01'], title: 'authority and permission are evaluated live on every request: removing the platform_admins row, or finance:read from the caller role, refuses the very next request with the same token; restoring them serves it again' }, async () => {
  const first = await review('CREATOR');
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  need(ok2(first), `CREATOR baseline: HTTP ${first.status}`);
  await withoutRow('platform_admins', 't."userId" = $1', [M.users.CREATOR.id], async () => {
    const r = await review('CREATOR');
    violation('PLATFORM_REVOKED_REFUSED', r.status === 403 && noFinanceLeak(r), `after platform revocation: HTTP ${r.status} ${codeOf(r)}`);
  });
  const roleId = ME.CREATOR.roleId;
  need(roleId, 'CREATOR roleId from /auth/me');
  await withoutRow('role_permissions', 't."roleId" = $1 AND t."permissionId" = (SELECT id FROM permissions WHERE name = \'finance:read\')', [roleId], async () => {
    const r = await review('CREATOR');
    violation('PERMISSION_REVOKED_REFUSED', r.status === 403 && noFinanceLeak(r), `after finance:read removal: HTTP ${r.status} ${codeOf(r)}`);
  });
  const again = await review('CREATOR');
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  violation('RESTORED_SERVED', ok2(again), `after restore: HTTP ${again.status}`);
});

secTest('P2B-A03-INVALID-PARAMETERS', { area: 'finance', sec: ['PHASE2B-5'], title: 'invalid page, page size and classification are refused with 400 VALIDATION.INVALID before any financial read; a malformed or unknown tenant is refused with the non-disclosing TENANT.SELECTION_NOT_AUTHORIZED (audited as DENIED); no all-tenants switch exists (an unknown parameter does not widen anything)' }, async () => {
  for (const query of [{ page: 0 }, { page: 'x' }, { pageSize: 101 }, { pageSize: 0 }, { pageSize: '-5' }, { classification: 'EVERYTHING' }]) {
    const r = await review('CREATOR', query);
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'DENIED');
    violation('INVALID_400', r.status === 400 && codeOf(r) === 'VALIDATION.INVALID' && noFinanceLeak(r), `${JSON.stringify(query)}: HTTP ${r.status} ${codeOf(r)}`);
  }
  for (const tenantId of ['00000000-0000-4000-8000-00000000dead', "x' OR '1'='1", 'a'.repeat(65)]) {
    const r = await review('CREATOR', { tenantId });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'DENIED');
    violation('UNKNOWN_TENANT_403', r.status === 403 && codeOf(r) === 'TENANT.SELECTION_NOT_AUTHORIZED' && noFinanceLeak(r), `${tenantId.slice(0, 12)}: HTTP ${r.status} ${codeOf(r)}`);
  }
  const r = await review('CREATOR', { allTenants: 'true', bypass: '1', pageSize: 100 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  violation('NO_STORE', /private/.test(r.headers['cache-control']) && /no-store/.test(r.headers['cache-control']), 'review must not be cached');
  violation('NO_SWITCH', ok2(r) && payloadOf(r).scope.kind === 'platform', `extra parameters: HTTP ${r.status}`);
});

// ═══ Group B — population, classes, totals, paging ═════════════════════════
secTest('P2B-B01-POPULATION-AND-CLASSES', { area: 'finance', sec: ['PHASE2A-PD-1', 'PHASE2B-4', 'PHASE2B-5'], title: 'the platform view lists every one of the 68 active synthetic records exactly once (the deleted record never; the record of a soft-deleted parent kept, marked), each in the class the model predicts: 52 MATCHING, 2 INFERRED (stored empty, derived O), exactly 14 CONFLICT (stored R, derived O); stored and derived tenant shown separately; only the approved fields' }, async (ctx) => {
  const { first, rows, pages } = await reviewAll('CREATOR');
  for (let i = 0; i < pages.length; i++) expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  const bgN = BG().length;
  violation('TOTAL_COUNT', first.counts.total === 68 + bgN && rows.length === first.counts.total, `total ${first.counts.total}, rows ${rows.length}, expected ${68 + bgN}`);
  const ids = rows.map((r) => r.id);
  violation('NO_DUPLICATES', new Set(ids).size === ids.length, 'duplicate rows across pages');
  const p2a = rows.filter((r) => finById.has(r.id));
  violation('ALL_68', sameSet(set(p2a.map((r) => r.id)), FIN.all68), `synthetic rows ${p2a.length}`);
  violation('DELETED_EXCLUDED', !ids.includes(FIN.deleted), 'deleted record listed');
  const dp = rows.find((r) => r.id === FIN.deletedParent);
  violation('SOFT_DELETED_PARENT_KEPT', dp?.parentState === 'SOFT_DELETED' && dp.classification === 'MATCHING', `parent state ${dp?.parentState}`);
  let wrong = 0;
  for (const r of p2a) {
    const f = finById.get(r.id);
    const ok = r.classification === expectedClass(f) && r.storedTenantId === (f.stamp ? M.T[f.stamp] : null) && r.derivedTenantId === expectedDerived(f)
      && r.reference === f.ref && r.currency === f.currency && r.ownerInconsistent === false
      && r.attributedTenantId === (expectedClass(f) === 'CONFLICT' ? null : expectedDerived(f))
      && decEq(r.companyDisbursedAmount, f.a) && decEq(r.employeeOrAgencyPaidAmount, f.b) && (f.c === null ? r.deductionAmount === null : decEq(r.deductionAmount, f.c))
      && typeof r.companyDisbursedAmount === 'string';
    if (!ok) wrong++;
  }
  violation('CLASS_PER_ROW', wrong === 0, `${wrong} synthetic rows differ from the model`);
  const bgById = new Map(BG().map((r) => [r.id, r]));
  const bgRows = rows.filter((r) => !finById.has(r.id));
  violation('BACKGROUND_CLASS_PER_ROW', bgRows.length === bgN && bgRows.every((r) => bgById.get(r.id)?.cls === r.classification
    && r.storedTenantId === bgById.get(r.id).stored && r.derivedTenantId === bgById.get(r.id).owner), 'a non-fixture record differs from the independent model');
  violation('COUNTS', first.counts.MATCHING === 52 + bgCount('MATCHING') && first.counts.INFERRED === 2 + bgCount('INFERRED')
    && first.counts.CONFLICT === 14 + bgCount('CONFLICT') && first.counts.UNRESOLVED === bgCount('UNRESOLVED'),
    `counts ${JSON.stringify(first.counts)}`);
  // JSON aggregation must preserve the previous UTC millisecond timestamp,
  // including the secondary ID ordering for tied dates across page boundaries.
  // REV-04 (doc 112 §3): the reference is independent of the production
  // conversion (EXTRACT(EPOCH)*1000 → new Date): the synthetic records carry
  // the fixture's fixed dates, computed here; every other active record is
  // referenced by PostgreSQL's own text form of the stored value, and the
  // order (date DESC, id ASC) is computed here from those strings.
  const expected = await independentOrder(await q(`SELECT id FROM financial_records WHERE "deletedAt" IS NULL`));
  const firstDiff = rows.findIndex((r, i) => expected[i]?.id !== r.id || expected[i]?.iso !== r.transactionDate);
  violation('ORDER_AND_UTC', expected.length === rows.length && firstDiff === -1,
    `date or page order changed: ${expected.length} expected / ${rows.length} rows; first difference at ${firstDiff}: got ${JSON.stringify(rows[firstDiff] && { id: rows[firstDiff].id, date: rows[firstDiff].transactionDate })}, expected ${JSON.stringify(expected[firstDiff])}`);
  const fieldsOk = rows.every((r) => JSON.stringify(Object.keys(r).sort()) === JSON.stringify(ROW_FIELDS));
  violation('APPROVED_FIELDS_ONLY', fieldsOk, `row keys ${Object.keys(rows[0] ?? {}).sort().join(',')}`);
  const names = M.employees.flatMap((e) => [e.firstName, e.lastName]).filter((x) => x && x.length > 3);
  violation('NO_PERSON_NAMES', !names.some((n) => JSON.stringify(rows).includes(n)), 'a person name is in the review response');
  violation('PLATFORM_SCOPE_LABEL', first.scope.kind === 'platform' && first.scope.tenantId === null, `scope ${JSON.stringify(first.scope)}`);
  EVID.review.platform = { counts: first.counts, background: { MATCHING: bgCount('MATCHING'), INFERRED: bgCount('INFERRED'), CONFLICT: bgCount('CONFLICT'), UNRESOLVED: bgCount('UNRESOLVED') }, pages: pages.length, examples: ['MATCHING', 'INFERRED', 'CONFLICT'].map((c) => {
    const r = p2a.find((x) => x.classification === c); return r && { reference: r.reference, classification: c, stored: r.storedTenantId === M.T.R ? 'R' : r.storedTenantId ? 'O' : null, derived: r.derivedTenantId === M.T.R ? 'R' : 'O' };
  }) };
  ctx.note(`counts ${JSON.stringify(first.counts)}; ${pages.length} pages`);
});

secTest('P2B-B02-CONFLICTS-ONLY', { area: 'finance', sec: ['PHASE2A-PD-1', 'PHASE2B-5'], title: 'the conflicts-only view returns exactly the 14 conflict records (and nothing else, also platform-wide), its totals hold only the conflict bucket, and the scope counts still show every class' }, async () => {
  // Platform-wide: exactly the 14 synthetic conflicts plus the background
  // records the independent model classifies CONFLICT (none in a fresh fixture).
  const r = await review('CREATOR', { classification: 'CONFLICT', pageSize: 100 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  need(ok2(r), `HTTP ${r.status}`);
  const b = payloadOf(r);
  const bgConflicts = BG().filter((x) => x.cls === 'CONFLICT');
  const expIds = set([...FIN.conflict14, ...bgConflicts.map((x) => x.id)]);
  violation('EXACTLY_14', b.counts.total === 14 + bgConflicts.length && b.rows.length === b.counts.total && sameSet(set(b.rows.map((x) => x.id)), expIds)
    && sameSet(set(b.rows.filter((x) => finById.has(x.id)).map((x) => x.id)), FIN.conflict14), `total ${b.counts.total}, rows ${b.rows.length}, background conflicts ${bgConflicts.length}`);
  violation('ONLY_CONFLICT', b.rows.every((x) => x.classification === 'CONFLICT' && x.attributedTenantId === null), 'a non-conflict row in the conflicts-only view');
  const exp = modelTotals([...M.fin.filter((f) => f.cat === 'conflict'), ...bgConflicts]);
  const okTotals = b.totals.every((t) => bucketMatches(t.conflict, exp[t.currency]) && bucketMatches(t.attributed, null) && bucketMatches(t.unresolved, null))
    && Object.keys(exp).every((c) => b.totals.some((t) => t.currency === c));
  violation('CONFLICT_TOTALS_EXACT', okTotals, `totals ${JSON.stringify(b.totals)}`);
  violation('SCOPE_COUNTS_KEPT', b.counts.scopeTotal === 68 + BG().length && b.counts.CONFLICT === 14 + bgConflicts.length, `scope ${b.counts.scopeTotal}`);
  violation('NO_ATTRIBUTION_OF_CONFLICTS', b.byTenant.length === 0, `byTenant ${b.byTenant.length}`);
  // Within the synthetic tenant: exactly those 14, nothing else.
  const rt = await review('CREATOR', { classification: 'CONFLICT', tenantId: M.T.R, pageSize: 100 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
  const bt = payloadOf(rt);
  violation('EXACTLY_14_IN_TENANT', ok2(rt) && bt.counts.total === 14 && bt.rows.length === 14 && sameSet(set(bt.rows.map((x) => x.id)), FIN.conflict14), `tenant R conflicts ${bt?.counts?.total}`);
  const exp14 = modelTotals(M.fin.filter((f) => f.cat === 'conflict'));
  violation('CONFLICT_TOTALS_EXACT_IN_TENANT', bt.totals.every((t) => bucketMatches(t.conflict, exp14[t.currency]) && bucketMatches(t.attributed, null) && bucketMatches(t.unresolved, null))
    && Object.keys(exp14).every((c) => bt.totals.some((t) => t.currency === c)), `tenant R totals ${JSON.stringify(bt.totals)}`);
  EVID.review.conflictsOnly = { total: b.counts.total, tenantR: bt.counts.total, totals: bt.totals };
});

secTest('P2B-B03-TENANT-FILTER-AND-EXACT-TOTALS', { area: 'finance', sec: ['PHASE2A-PD-1', 'PHASE2B-5', 'PHASE2A-B'], title: 'tenant filter T = rows whose stored OR derived tenant is T: R → 52 MATCHING + 14 CONFLICT, O → 2 INFERRED + the same 14 CONFLICT; per-currency totals are exact decimal sums over the whole filtered set (not the page), attributed and conflict separated, and conflict amounts never enter any tenant attribution' }, async (ctx) => {
  const cases = [
    ['R', M.fin.filter((f) => !f.deleted && f.cat !== 'conflict' && f.cat !== 'via-parent-other-tenant'), 52, { MATCHING: 52, INFERRED: 0 }],
    ['O', M.fin.filter((f) => f.cat === 'via-parent-other-tenant'), 2, { MATCHING: 0, INFERRED: 2 }],
  ];
  const conflictExp = modelTotals(M.fin.filter((f) => f.cat === 'conflict'));
  for (const [tk, attributedRows, nAttr, cls] of cases) {
    // A small page: totals must still cover the whole filtered set.
    const r = await review('CREATOR', { tenantId: M.T[tk], pageSize: 5 });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T[tk]);
    need(ok2(r), `tenant ${tk}: HTTP ${r.status}`);
    const b = payloadOf(r);
    violation('TENANT_SCOPE', b.scope.kind === 'tenant' && b.scope.tenantId === M.T[tk], `${tk} scope ${JSON.stringify(b.scope)}`);
    violation('TENANT_COUNTS', b.counts.total === nAttr + 14 && b.counts.CONFLICT === 14 && b.counts.MATCHING === cls.MATCHING && b.counts.INFERRED === cls.INFERRED && b.rows.length === 5,
      `${tk} counts ${JSON.stringify(b.counts)} rows ${b.rows.length}`);
    const attrExp = modelTotals(attributedRows);
    const totalsOk = Object.keys({ ...attrExp, ...conflictExp }).every((cur) => {
      const t = b.totals.find((x) => x.currency === cur);
      return t && bucketMatches(t.attributed, attrExp[cur]) && bucketMatches(t.conflict, conflictExp[cur]) && bucketMatches(t.unresolved, null);
    }) && b.totals.length === Object.keys({ ...attrExp, ...conflictExp }).length;
    violation('TOTALS_EXACT_WHOLE_SET', totalsOk, `${tk} totals ${JSON.stringify(b.totals)}`);
    const byT = b.byTenant;
    const byTOk = byT.every((x) => x.tenantId === M.T[tk]) && Object.keys(attrExp).every((cur) => {
      const x = byT.find((y) => y.currency === cur);
      return x && x.count === attrExp[cur].count && AMT.every(([k]) => decEq(x[k], attrExp[cur][k]));
    });
    violation('TENANT_ATTRIBUTION_EXCLUDES_CONFLICTS', byTOk, `${tk} byTenant ${JSON.stringify(byT)}`);
    EVID.review[`tenant${tk}`] = { counts: b.counts, totals: b.totals };
  }
  // Unfiltered: attributed = synthetic MATCHING + INFERRED + background MATCHING/INFERRED;
  // conflict = the 14 + background CONFLICT; unresolved = background UNRESOLVED.
  const all = await review('SUPER', { pageSize: 1 });
  expectAudit('SUPER', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  const b = payloadOf(all);
  const attrAll = modelTotals([...M.fin.filter((f) => !f.deleted && f.cat !== 'conflict'), ...BG().filter((x) => x.cls === 'MATCHING' || x.cls === 'INFERRED')]);
  const confAll = modelTotals([...M.fin.filter((f) => f.cat === 'conflict'), ...BG().filter((x) => x.cls === 'CONFLICT')]);
  const unresAll = modelTotals(BG().filter((x) => x.cls === 'UNRESOLVED'));
  const curs = Object.keys({ ...attrAll, ...confAll, ...unresAll });
  const okAll = b.totals.length === curs.length && curs.every((cur) => { const t = b.totals.find((x) => x.currency === cur);
    return t && bucketMatches(t.attributed, attrAll[cur]) && bucketMatches(t.conflict, confAll[cur]) && bucketMatches(t.unresolved, unresAll[cur]); });
  violation('PLATFORM_TOTALS_EXACT', ok2(all) && okAll, `platform totals ${JSON.stringify(b?.totals)}`);
  ctx.note(`R/O filters and platform totals exact in ${Object.keys(attrAll).length} currencies`);
});

secTest('P2B-B04-PAGING-STABLE', { area: 'finance', sec: ['PHASE2B-5', 'AGG-PAGINATION-01'], title: 'server pagination: stable total order (transactionDate DESC, id ASC), repeated pages identical, consecutive pages disjoint and complete; the class filter and a way back to all records (no filter) work across pages' }, async () => {
  const a = await reviewAll('CREATOR', { tenantId: M.T.R });
  for (let i = 0; i < a.pages.length; i++) expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
  const small = [];
  for (let p = 1; p <= 14; p++) {
    const r = await review('CREATOR', { tenantId: M.T.R, page: p, pageSize: 5 });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
    small.push(...payloadOf(r).rows.map((x) => x.id));
  }
  violation('PAGES_COMPLETE_DISJOINT', small.length === 66 && new Set(small).size === 66 && small.join() === a.rows.map((x) => x.id).join(), `small-page walk ${small.length}`);
  const sorted = [...a.rows].sort((x, y) => (x.transactionDate === y.transactionDate ? (x.id < y.id ? -1 : 1) : (x.transactionDate > y.transactionDate ? -1 : 1)));
  violation('STABLE_ORDER', sorted.map((x) => x.id).join() === a.rows.map((x) => x.id).join(), 'order is not transactionDate DESC, id ASC');
  const p3a = await review('CREATOR', { tenantId: M.T.R, page: 3, pageSize: 5 });
  const p3b = await review('CREATOR', { tenantId: M.T.R, page: 3, pageSize: 5 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
  violation('REPEATABLE_PAGE', JSON.stringify(payloadOf(p3a).rows) === JSON.stringify(payloadOf(p3b).rows), 'page 3 differs between two reads');
  const beyond = await review('CREATOR', { tenantId: M.T.R, page: 99, pageSize: 5 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
  violation('BEYOND_LAST_EMPTY', ok2(beyond) && payloadOf(beyond).rows.length === 0 && payloadOf(beyond).counts.total === 66, `beyond: ${payloadOf(beyond)?.rows?.length}`);
  const back = await review('CREATOR', { pageSize: 1 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  violation('BACK_TO_ALL', payloadOf(back).scope.kind === 'platform' && payloadOf(back).counts.total === 68 + BG().length, 'no way back to all records');
});

secTest('P2B-B05-UNRESOLVED-NEVER-GUESSED', { area: 'finance', sec: ['PHASE2A-PD-1', 'PHASE2B-5', 'REV-045'], title: 'a record whose owner cannot be determined (parent missing) is UNRESOLVED: shown with its stored tenant and no derived tenant, never attributed, totalled only in the unresolved group, listed under the tenant filter of its stored tenant and by the UNRESOLVED class filter; the (temporary, disposable) record is removed afterwards' }, async (ctx) => {
  // A fictional orphan: a copy of a synthetic conflict record (stored R) whose
  // EMPLOYEE parent does not exist. financial_records.entityId has no FK.
  const tpl = M.fin.find((f) => f.cat === 'conflict');
  const id = '00000000-0000-4000-8000-00000000b205';
  await q(`INSERT INTO financial_records SELECT * FROM jsonb_populate_record(NULL::financial_records,
      (SELECT to_jsonb(f) || jsonb_build_object('id', $1::text, 'entityId', '00000000-0000-4000-8000-0000000b2050'::text, 'payrollReference', 'P2B-UNRESOLVED-01'::text, 'batchId', NULL)
         FROM financial_records f WHERE f.id = $2))`, [id, tpl.id]);
  try {
    const exp = modelTotals([{ ...tpl }]);
    const u = await review('CREATOR', { classification: 'UNRESOLVED', pageSize: 100 });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
    need(ok2(u), `HTTP ${u.status}`);
    const b = payloadOf(u);
    const row = b.rows.find((x) => x.id === id);
    violation('CLASSIFIED_UNRESOLVED', b.counts.UNRESOLVED === 1 + bgCount('UNRESOLVED') && row?.classification === 'UNRESOLVED', `UNRESOLVED ${b.counts.UNRESOLVED}, row ${row?.classification}`);
    violation('NOT_GUESSED', row?.storedTenantId === M.T.R && row?.derivedTenantId === null && row?.attributedTenantId === null && row?.parentState === null,
      `stored ${row?.storedTenantId === M.T.R}, derived ${row?.derivedTenantId}, attributed ${row?.attributedTenantId}, parent ${row?.parentState}`);
    const t = await review('CREATOR', { tenantId: M.T.R, pageSize: 5 });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', M.T.R);
    const bt = payloadOf(t);
    violation('UNDER_STORED_TENANT', ok2(t) && bt.counts.total === 67 && bt.counts.UNRESOLVED === 1 && bt.counts.MATCHING === 52 && bt.counts.CONFLICT === 14, `tenant R counts ${JSON.stringify(bt?.counts)}`);
    const attrR = modelTotals(M.fin.filter((f) => !f.deleted && f.cat !== 'conflict' && f.cat !== 'via-parent-other-tenant'));
    const okBuckets = bt.totals.every((x) => bucketMatches(x.unresolved, exp[x.currency]) && bucketMatches(x.attributed, attrR[x.currency]));
    violation('UNRESOLVED_TOTALS_SEPARATE', okBuckets, `tenant R totals ${JSON.stringify(bt.totals)}`);
    violation('NOT_IN_ATTRIBUTION', bt.byTenant.every((x) => x.tenantId === M.T.R) && Object.keys(attrR).every((cur) => {
      const x = bt.byTenant.find((y) => y.currency === cur); return x && x.count === attrR[cur].count;
    }), `byTenant ${JSON.stringify(bt.byTenant)}`);
    ctx.note(`orphan record UNRESOLVED; tenant R ${JSON.stringify(bt.counts)}`);
  } finally {
    await q(`DELETE FROM financial_records WHERE id = $1 AND "payrollReference" = 'P2B-UNRESOLVED-01'`, [id]);
  }
  const gone = await one(`SELECT count(*)::int n FROM financial_records WHERE id = $1`, [id]);
  need(gone.n === 0, 'temporary orphan record not removed');
});

// REV-04 (doc 112 §3): fixed dates with milliseconds, equal timestamps and
// their id order at page boundaries, against an independent reference; then
// the same walk on a second server whose process time zone and database
// session time zone are not UTC. Temporary disposable records (removed
// afterwards, like B05's) and a temporary database-level time zone setting
// (reset afterwards, verified on a new connection).
const B06_ROWS = [
  // id, fixed UTC date — inserted in this (non-id) order
  ['00000000-0000-4000-8000-00000000b601', '2041-06-02T00:00:00.000Z'],
  ['00000000-0000-4000-8000-00000000b602', '2041-06-01T23:59:59.999Z'],
  ['00000000-0000-4000-8000-00000000b603', '2041-06-01T10:20:30.124Z'],
  ['00000000-0000-4000-8000-00000000b606', '2041-06-01T10:20:30.123Z'],
  ['00000000-0000-4000-8000-00000000b604', '2041-06-01T10:20:30.123Z'],
  ['00000000-0000-4000-8000-00000000b605', '2041-06-01T10:20:30.123Z'],
  ['00000000-0000-4000-8000-00000000b607', '2041-06-01T10:20:30.122Z'],
  ['00000000-0000-4000-8000-00000000b608', '2041-01-01T09:00:00.000Z'], // equal to the first synthetic record's fixed date
  ['00000000-0000-4000-8000-00000000b609', '2040-12-31T23:59:59.999Z'],
];
const B06_TZ = { process: 'America/St_Johns', session: 'Pacific/Chatham' };
const B06_PORT = Number(process.env.SECFIX_PORT_P2B_TZ || 39152);
/** Walk a review scope page by page on the current base URL; every page is audited. */
async function walkPages(query, pageSize, auditTenant) {
  const out = []; const sizes = [];
  for (let p = 1; p <= 500; p++) {
    const r = await review('CREATOR', { ...query, page: p, pageSize });
    expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED', auditTenant);
    need(ok2(r), `page ${p} (size ${pageSize}): HTTP ${r.status} ${codeOf(r)}`);
    const b = payloadOf(r);
    out.push(...b.rows.map((x) => ({ id: x.id, iso: x.transactionDate }))); sizes.push(b.rows.length);
    if (p >= b.meta.totalPages) break;
  }
  return { rows: out, sizes };
}
const firstMismatch = (got, exp) => {
  const i = got.findIndex((g, k) => exp[k]?.id !== g.id || exp[k]?.iso !== g.iso);
  return i === -1 && got.length === exp.length ? null : { index: i, got: got[i] ?? null, expected: exp[i] ?? null, gotLength: got.length, expectedLength: exp.length };
};
async function newSessionTimeZone() {
  const { Client } = backendRequire('pg');
  const c = new Client({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main) });
  await c.connect();
  try { return (await c.query(`SELECT current_setting('TimeZone') AS tz`)).rows[0].tz; } finally { await c.end(); }
}

secTest('P2B-B06-ORDER-UTC-INDEPENDENT', { area: 'finance', sec: ['PHASE2B-5', 'AGG-PAGINATION-01', 'REV-04'], title: 'review dates and order against an independent reference: millisecond neighbours, three equal timestamps and a timestamp equal to a synthetic record keep (date DESC, id ASC) and their exact UTC instant across page boundaries (page sizes 2, 3, 4, 7, 100; tenant and platform scope), also on a server whose process and database session time zones are not UTC' }, async (ctx) => {
  const tpl = M.fin.find((f) => f.cat === 'agree' && f.stamp === 'R' && !f.deleted);
  const ids = B06_ROWS.map(([id]) => id);
  const extra = new Map(B06_ROWS.map(([id, iso]) => [id, iso]));
  const tzBefore = await newSessionTimeZone();
  let srv2 = null; let tzSet = false;
  try {
    for (const [id, iso] of B06_ROWS) {
      // A naive timestamp literal (no zone): the column is timestamp without time zone.
      await q(`INSERT INTO financial_records SELECT * FROM jsonb_populate_record(NULL::financial_records,
          (SELECT to_jsonb(f) || jsonb_build_object('id', $1::text, 'payrollReference', $2::text, 'transactionDate', $3::text, 'batchId', NULL) FROM financial_records f WHERE f.id = $4))`,
      [id, `P2B-B06-${id.slice(-3)}`, iso.replace('T', ' ').replace('Z', ''), tpl.id]);
    }
    const tenantIds = [...FIN.r52, ...FIN.conflict14, ...ids].map((id) => ({ id }));
    const expR = await independentOrder(tenantIds, extra);
    const expAll = await independentOrder([...await q(`SELECT id FROM financial_records WHERE "deletedAt" IS NULL`)], extra);
    // The design puts the tie group across page boundaries; prove it for this data.
    const tiePos = expR.map((e, i) => (e.iso === '2041-06-01T10:20:30.123Z' ? i : -1)).filter((i) => i >= 0);
    const crosses = (size) => tiePos.some((i) => tiePos.includes(i + 1) && (i + 1) % size === 0);
    need(tiePos.length === 3 && crosses(2) && crosses(4), `tie group positions ${tiePos.join(',')} do not straddle the size-2 and size-4 page boundaries`);
    const fixtureTie = expR.findIndex((e) => e.id === ids[7]);
    need(fixtureTie >= 0 && expR[fixtureTie + 1]?.iso === '2041-01-01T09:00:00.000Z' && finById.has(expR[fixtureTie + 1].id), 'the temporary record does not tie with the first synthetic record');

    const fails = [];
    for (const size of [2, 3, 4, 7, 100]) {
      const w = await walkPages({ tenantId: M.T.R }, size, M.T.R);
      const m = firstMismatch(w.rows, expR);
      if (m) fails.push({ scope: 'tenant R', size, ...m });
    }
    const wAll = await walkPages({}, 7, null);
    const mAll = firstMismatch(wAll.rows, expAll);
    if (mAll) fails.push({ scope: 'platform', size: 7, ...mAll });
    violation('ORDER_AND_UTC_BOUNDARIES', fails.length === 0, `independent reference differs: ${JSON.stringify(fails.slice(0, 3))}`, { fails });

    // Non-UTC run: database session time zone for NEW connections, then a
    // server process started with a non-UTC TZ (both temporary).
    need((await one(`SELECT current_database() AS d`)).d === APPROVED_DATABASES.main && APPROVED_DATABASES.main === 'tw_secfix_main', 'not the disposable fixture database');
    await q(`ALTER DATABASE tw_secfix_main SET timezone TO '${B06_TZ.session}'`); tzSet = true;
    const tzNew = await newSessionTimeZone();
    need(tzNew === B06_TZ.session, `new sessions use time zone ${tzNew}, expected ${B06_TZ.session}`);
    // The build under test: DIST_DIR honours SECFIX_DIST_DIR, so a negative
    // control's mutated copy is what this non-UTC server runs (NC-168).
    srv2 = await startServer({ port: B06_PORT, logName: 'server-p2b-non-utc.log', mainPath: join(DIST_DIR, 'src', 'main.js'), extra: { TZ: B06_TZ.process } });
    const envTz = readFileSync(`/proc/${srv2.child.pid}/environ`, 'utf8').split('\0').find((l) => l.startsWith('TZ='));
    need(envTz === `TZ=${B06_TZ.process}`, `second server environment has ${envTz}`);
    const prevBase = process.env.SECFIX_BASE;
    process.env.SECFIX_BASE = srv2.base;
    const tzFails = [];
    try {
      for (const size of [4, 100]) {
        const w = await walkPages({ tenantId: M.T.R }, size, M.T.R);
        const m = firstMismatch(w.rows, expR);
        if (m) tzFails.push({ scope: 'tenant R', size, ...m });
      }
      const w = await walkPages({}, 100, null);
      const m = firstMismatch(w.rows, expAll);
      if (m) tzFails.push({ scope: 'platform', size: 100, ...m });
    } finally {
      if (prevBase === undefined) delete process.env.SECFIX_BASE; else process.env.SECFIX_BASE = prevBase;
    }
    violation('ORDER_AND_UTC_NON_UTC_ZONES', tzFails.length === 0, `with TZ=${B06_TZ.process} and session time zone ${B06_TZ.session}: ${JSON.stringify(tzFails.slice(0, 3))}`, { tzFails });
    ctx.note(`tenant R ${expR.length} rows over 5 page sizes, platform ${expAll.length} rows; non-UTC server (${B06_TZ.process}, session ${B06_TZ.session}) identical`);
  } finally {
    if (srv2) await srv2.stop();
    if (tzSet) await q(`ALTER DATABASE tw_secfix_main RESET timezone`);
    await q(`DELETE FROM financial_records WHERE id = ANY($1::text[]) AND "payrollReference" LIKE 'P2B-B06-%'`, [ids]);
  }
  const gone = await one(`SELECT count(*)::int n FROM financial_records WHERE id = ANY($1::text[])`, [ids]);
  need(gone.n === 0, 'temporary B06 records not removed');
  const tzAfter = await newSessionTimeZone();
  need(tzAfter === tzBefore, `database time zone not restored: ${tzAfter} (before ${tzBefore})`);
});

// ═══ Group C — audit ═══════════════════════════════════════════════════════
secTest('P2B-C01-AUDIT-FAIL-CLOSED-REVIEW', { area: 'finance', sec: ['PHASE2B-5', 'PHASE2B-3.4'], title: 'when the audit entry cannot be recorded the review fails closed: 503 FINANCE.PLATFORM_AUDIT_UNAVAILABLE, no rows, counts, totals or tenant data in the response' }, async () => {
  for (const [query, status] of [[{ page: 0 }, 400], [{ tenantId: 'bad id' }, 403]]) {
    const denied = await withAuditFailure(() => review('CREATOR', query));
    violation('ORIGINAL_DENIAL', denied.status === status && noFinanceLeak(denied), 'audit outage masked a refused request');
  }
  const r = await withAuditFailure(() => review('CREATOR', { pageSize: 100 }, { app5xxCode: AUDIT_CODE }));
  violation('FAIL_CLOSED_503', r.status === 503 && codeOf(r) === AUDIT_CODE, `HTTP ${r.status} ${codeOf(r)}`);
  violation('NO_DATA_RELEASED', noFinanceLeak(r) && !payloadOf(r)?.rows && !payloadOf(r)?.totals && !bodyText(r).includes(M.T.R), 'data in the fail-closed response');
  const after = await review('CREATOR', { pageSize: 1 });
  expectAudit('CREATOR', 'PLATFORM_FINANCIAL_REVIEW_READ', 'ALLOWED');
  violation('RECOVERS', ok2(after), `after the injection: HTTP ${after.status}`);
});

const reportId = (k) => M.reports[k].id;
secTest('P2B-C02-UNSCOPED-PLATFORM-FINANCE-REPORT-AUDITED', { area: 'reports', sec: ['PHASE2A-PD-1', 'PHASE2B-5', 'SEC-08'], title: 'the legacy unscoped platform finance path (default engine, flag OFF, platform caller) stays as historically (disclosed) but every preview, run and export is audited before release and fails closed (also the streamed export) when the entry cannot be recorded; a tenant-scoped Finance user writes no platform audit entry' }, async () => {
  const run = await api('POST', `/reports/${reportId('R6')}/run`, { token: TOK.CREATOR, body: { page: 1, limit: 100 } });
  expectAudit('CREATOR', 'PLATFORM_FINANCE_REPORT_RUN', 'ALLOWED');
  violation('RUN_SERVED', ok2(run), `run HTTP ${run.status}`);
  const exp = await api('POST', `/reports/${reportId('R6')}/export`, { token: TOK.CREATOR, body: { format: 'excel' } });
  expectAudit('CREATOR', 'PLATFORM_FINANCE_REPORT_EXPORT', 'ALLOWED');
  violation('EXPORT_SERVED', ok2(exp), `export HTTP ${exp.status}`);
  const pv = await api('POST', '/reports/preview', { token: TOK.CREATOR, body: { dataSource: 'finance', columns: [{ columnName: 'id', displayName: 'id' }, { columnName: 'currency', displayName: 'currency' }], filters: [], sorting: [] } });
  expectAudit('CREATOR', 'PLATFORM_FINANCE_REPORT_PREVIEW', 'ALLOWED');
  violation('PREVIEW_SERVED', ok2(pv), `preview HTTP ${pv.status}`);
  const fin = await api('POST', `/reports/${reportId('R7')}/run`, { token: TOK.FIN, body: { page: 1, limit: 100 } });
  violation('TENANT_RUN_SERVED', ok2(fin), `FIN run HTTP ${fin.status}`);
  for (const [label, call] of [
    ['run', () => api('POST', `/reports/${reportId('R6')}/run`, { token: TOK.CREATOR, body: { page: 1, limit: 100 }, app5xxCode: AUDIT_CODE })],
    ['export', () => api('POST', `/reports/${reportId('R6')}/export`, { token: TOK.CREATOR, body: { format: 'excel' }, app5xxCode: AUDIT_CODE })],
    ['preview', () => api('POST', '/reports/preview', { token: TOK.CREATOR, app5xxCode: AUDIT_CODE, body: { dataSource: 'finance', columns: [{ columnName: 'id', displayName: 'id' }], filters: [], sorting: [] } })],
  ]) {
    const r = await withAuditFailure(call);
    violation('REPORT_FAIL_CLOSED', r.status === 503 && codeOf(r) === AUDIT_CODE && noFinanceLeak(r), `${label}: HTTP ${r.status} ${codeOf(r)}`);
  }
});

secTest('P2B-C03-AUDIT-ACCOUNTING', { area: 'finance', sec: ['PHASE2B-5', 'PHASE2B-8.5', 'SEC-30'], title: 'audit is append-only and minimal: every pre-existing platform_audit_logs entry is byte-identical; every new platform-finance entry corresponds to exactly one audited request above (actor, action, outcome, tenant scope, in order) and none to a refused or failed request; entries carry the fixed reason, a correlation id and only whitelisted metadata — no amounts, references, names, tenant names or raw filter values' }, async (ctx) => {
  const prefix = await auditPrefixSha(AUDIT0.max);
  violation('EXISTING_ENTRIES_BYTE_IDENTICAL', prefix.sha === AUDIT0.sha && prefix.n === AUDIT0.n, `existing entries ${AUDIT0.n} → ${prefix.n}`);
  const rows = await newFinanceAudits(AUDIT0.max);
  const actors = new Set(p2aActorIds());
  const mine = rows.filter((r) => actors.has(r.actorId));
  // The in-process default-engine calls of other files do not run here; any
  // extra entry is an unaccounted write.
  violation('ENTRY_PER_AUDITED_REQUEST', mine.length === LEDGER.length, `new entries ${mine.length}, audited requests ${LEDGER.length}`);
  let mismatch = 0;
  mine.forEach((r, i) => { const e = LEDGER[i]; if (!e || r.actorId !== e.actorId || r.action !== e.action || r.target?.outcome !== e.outcome || (r.tenantId ?? null) !== e.tenantId) mismatch++; });
  const firstBad = mine.findIndex((r, i) => { const e = LEDGER[i]; return !e || r.actorId !== e.actorId || r.action !== e.action || r.target?.outcome !== e.outcome || (r.tenantId ?? null) !== e.tenantId; });
  violation('ENTRIES_MATCH_LEDGER', mismatch === 0, `${mismatch} entries differ from the ledger; first at ${firstBad}: got ${firstBad < 0 ? '' : JSON.stringify({ a: mine[firstBad].action, o: mine[firstBad].target?.outcome, t: mine[firstBad].tenantId ? 'set' : null, who: Object.keys(M.users).find((k) => M.users[k].id === mine[firstBad].actorId) })} expected ${firstBad < 0 ? '' : JSON.stringify({ a: LEDGER[firstBad].action, o: LEDGER[firstBad].outcome, t: LEDGER[firstBad].tenantId ? 'set' : null, who: Object.keys(M.users).find((k) => M.users[k].id === LEDGER[firstBad].actorId) })}`);
  const leaks = mine.filter((r) => {
    const s = JSON.stringify(r.target ?? {});
    return r.reason !== REASON || !r.target?.requestId || Object.keys(r.target ?? {}).some((k) => !TARGET_KEYS.has(k))
      || s.includes('P2A-PR-') || M.fin.some((f) => s.includes(f.id)) || /\d+\.\d{2}/.test(s) || s.includes('fictional') || s.includes("'");
  });
  violation('MINIMAL_METADATA', leaks.length === 0, `${leaks.length} entries with non-whitelisted or sensitive content`);
  violation('NO_FOREIGN_ENTRIES', rows.length === mine.length, `${rows.length - mine.length} platform-finance entries by other actors`);
  EVID.audit = { existing: AUDIT0.n, newEntries: mine.length, byAction: mine.reduce((o, r) => ({ ...o, [`${r.action}/${r.target.outcome}`]: (o[`${r.action}/${r.target.outcome}`] ?? 0) + 1 }), {}),
    example: mine[0] && { action: mine[0].action, reason: mine[0].reason, targetKeys: Object.keys(mine[0].target) } };
  ctx.note(`existing ${AUDIT0.n} unchanged; new ${mine.length}: ${JSON.stringify(EVID.audit.byAction)}`);
});

// ═══ Group D — PD-2 selected-tenant override ═══════════════════════════════
secTest('P2B-D01-TENANT-OVERRIDE-VALIDATED', { area: 'reports', sec: ['PHASE2A-PD-2', 'SEC-08'], title: 'PD-2: the report list tenant override is validated against server context: a platform caller naming a non-existent tenant is refused (403), a tenant caller cannot use the override at all (it is ignored), and the creator still sees own reports' }, async () => {
  const bad = await api('GET', '/reports?tenantId=00000000-0000-4000-8000-00000000beef', { token: TOK.CREATOR });
  violation('PLATFORM_UNKNOWN_TENANT_REFUSED', bad.status === 403 && codeOf(bad) === 'TENANT.SELECTION_NOT_AUTHORIZED', `HTTP ${bad.status} ${codeOf(bad)}`);
  const plain = await api('GET', `/reports?tenantId=${M.T.O}`, { token: TOK.HR });
  const plainIds = JSON.stringify(payloadOf(plain) ?? '');
  violation('TENANT_CALLER_OVERRIDE_IGNORED', ok2(plain) && !plainIds.includes(reportId('R6')), `HTTP ${plain.status}`);
  const own = await api('GET', '/reports?limit=100', { token: TOK.CREATOR });
  violation('CREATOR_SEES_OWN', ok2(own) && JSON.stringify(payloadOf(own)).includes(reportId('R6')), `HTTP ${own.status}`);
});

secTest('P2B-D02-NO-TENANT-NEVER-VALIDATES-SHARE', { area: 'reports', sec: ['PHASE2A-PD-2', 'SEC-08'], title: 'PD-2: a session without a selected tenant never gains a report through a share — with a (temporary, disposable) share row of the tenant-R report for the user without membership, the report is neither listed nor runnable (non-disclosing refusal); the share row itself is untouched by the request' }, async (ctx) => {
  const rid = reportId('R5');
  await q(`INSERT INTO report_shares SELECT * FROM jsonb_populate_record(NULL::report_shares,
      (SELECT to_jsonb(s) || jsonb_build_object('userId', $1::text) FROM report_shares s WHERE s."reportId" = $2 ORDER BY s."userId" LIMIT 1))`, [M.users.NOTENANT.id, rid]);
  try {
    const list = await api('GET', '/reports?limit=100', { token: TOK.NOTENANT });
    violation('NOT_LISTED_WITHOUT_TENANT', !JSON.stringify(payloadOf(list) ?? '').includes(rid), `list HTTP ${list.status}`);
    const run = await api('POST', `/reports/${rid}/run`, { token: TOK.NOTENANT, body: { page: 1, limit: 10 } });
    violation('NOT_RUNNABLE_WITHOUT_TENANT', !ok2(run) && [403, 404].includes(run.status) && !JSON.stringify(run.body ?? '').includes('P2A'), `run HTTP ${run.status} ${codeOf(run)}`);
    // The HTTP layer already refuses a session without a tenant before the
    // report service runs; the service's own access predicate must refuse it
    // too (defence in depth): asserted in-process.
    const { ReportsService } = await dist('reports/reports.service.js');
    const svc = new ReportsService(prisma, FLAGS_OFF);
    const where = await svc.accessibleReportsWhere({ id: M.users.NOTENANT.id, tenantId: null, roleId: ME.NOTENANT.roleId, roleSource: 'home' });
    const visible = await prisma.report.count({ where: { AND: [where, { id: rid }] } });
    violation('SERVICE_PREDICATE_REFUSES_NO_TENANT', visible === 0, `service access predicate admits the shared report without a tenant (${visible})`);
    const control = await svc.accessibleReportsWhere({ id: M.users.SHARED.id, tenantId: M.T.R, roleId: ME.SHARED.roleId, roleSource: 'home' });
    need((await prisma.report.count({ where: { AND: [control, { id: rid }] } })) === 1, 'control: the in-tenant share must admit the report');
    const still = await one(`SELECT count(*)::int n FROM report_shares WHERE "reportId" = $1 AND "userId" = $2`, [rid, M.users.NOTENANT.id]);
    violation('SHARE_ROW_KEPT', still.n === 1, `share rows ${still.n}`);
    ctx.note(`list ${list.status}, run ${run.status}, service predicate ${visible}`);
  } finally {
    await q(`DELETE FROM report_shares WHERE "reportId" = $1 AND "userId" = $2`, [rid, M.users.NOTENANT.id]);
  }
});

// ═══ Group G — preservation ═════════════════════════════════════════════════
secTest('P2B-G01-NO-DATA-OR-SCHEMA-CHANGE', { area: 'finance', sec: ['PHASE2B-3', 'DB-01', 'DB-02', 'DB-05'], title: 'read-only: schema metadata and full-row fingerprints of 28 business, identity and authority tables are identical before and after every test above (including the temporarily removed and restored authority rows); the only new rows anywhere in platform_audit_logs are the accounted audit entries' }, async (ctx) => {
  const S1 = await snapshot();
  EVID.preservation.after = S1;
  violation('SCHEMA_UNCHANGED', S1.schema.sha === S0.schema.sha && S1.schema.n === S0.schema.n, `schema ${S0.schema.sha.slice(0, 12)} → ${S1.schema.sha.slice(0, 12)}`);
  const changed = PRESERVED_TABLES.filter((t) => S1.tables[t].sha !== S0.tables[t].sha || S1.tables[t].n !== S0.tables[t].n);
  violation('ROWS_UNCHANGED', changed.length === 0, `changed: ${changed.map((t) => `${t} ${S0.tables[t].n}→${S1.tables[t].n}`).join(', ')}`);
  const blockers = await one(`SELECT count(*)::int n FROM platform_audit_logs WHERE action = 'P2B_TEST_SEQUENCE_BLOCKER'`);
  violation('INJECTION_REMOVED', blockers.n === 0, `${blockers.n} injection rows left`);
  ctx.note(`schema items ${S1.schema.n}; ${PRESERVED_TABLES.length} tables unchanged`);
});
