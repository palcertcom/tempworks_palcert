// Phase 7B operator toolkit — the schema-aware, read-only query pack
// (README §5, QUERIES.md). Supersedes the preliminary pack of doc 89 §5.
//
// Every entry names the checklist items it serves, its purpose, the output it
// expects and its resource limits, and lists in `requires` the tables /
// columns it reads. Each statement runs in its own READ ONLY transaction
// (core.roTx) with the target's bounded statement timeout and a 2 s lock
// timeout, so one timeout or absent object never poisons another statement.
// An absent object is never created: the statement is not sent and the part
// is recorded as ABSENT_OBJECT with the missing names.
//
// `out` is the SANITIZED result (counts, catalog facts, permission names,
// pseudonymous ids); `raw` stays in the operator's raw area.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND, require, roTx, failureOf, sha256, scrub } from './core.mjs';
import { readCatalog, catalogHash, diffCatalogs } from '../../../release/lib/catalog.mjs';
import { readinessModule } from '../../../release/lib/readiness-check.mjs';
import { QUERIES as LEGACY_QUERIES, classifyUsers } from '../../../security/legacy-unlinked-inventory.mjs';
import { parseNameList, typeIndex, classify } from '../../../saas/document-type-refs/reconcile.mjs';
import { adminAvailability } from './admin.mjs';

const RELEASE_DIR = join(BACKEND, 'prisma', 'release');
const manifest = () => require(join(RELEASE_DIR, 'release-manifest.json'));
const baselineCatalog = () => require(join(RELEASE_DIR, 'baseline', 'original-import-catalog.json'));
const permissionCore = () => require(join(BACKEND, 'prisma', 'permissions', 'permission-core.cjs'));
const PRE_RBAC_CATALOG = join(BACKEND, 'prisma', 'permissions', 'permission-catalog.pre-rbac.json');

export const DIGEST_DEFERRAL_KEY = 'notifications.documentDigestDeferredUntil';
export const EXPLICIT_PERMISSIONS = ['finance:bulk-create', 'attendance:lock', 'recycle-bin:restore', 'tenants:manage-members',
  'company-profiles:read', 'company-profiles:create', 'company-profiles:update', 'company-profiles:delete'];

// ── Execution context ───────────────────────────────────────────────────────
/**
 * ctx.rows(name, requires, sql, params) → { status, rows?, missing?, sqlstate? }
 * Each call: requires check, then ONE statement in its own read-only tx.
 */
export function context(c, { schema, timeoutMs, p, target, operatorInput = {} }) {
  const partLog = [];
  const rows = async (name, requires, sql, params = []) => {
    const missing = schema.missing(requires);
    if (missing.length) { const r = { name, status: 'ABSENT_OBJECT', missing }; partLog.push(r); return r; }
    const t0 = Date.now();
    try {
      const res = await roTx(c, async () => (await c.query(sql, params)).rows, { timeoutMs });
      partLog.push({ name, status: 'OK', ms: Date.now() - t0 });
      return { name, status: 'OK', rows: res };
    } catch (e) {
      const f = { name, ...failureOf(e), ms: Date.now() - t0 }; partLog.push(f); return f;
    }
  };
  const count = async (name, requires, sql, params) => {
    const r = await rows(name, requires, `SELECT count(*)::int AS n FROM (${sql}) x`, params);
    return r.status === 'OK' ? { status: 'OK', n: r.rows[0].n } : r;
  };
  const tx = async (name, requires, fn) => {
    const missing = schema.missing(requires);
    if (missing.length) { const r = { name, status: 'ABSENT_OBJECT', missing }; partLog.push(r); return r; }
    const t0 = Date.now();
    try { const v = await roTx(c, fn, { timeoutMs }); partLog.push({ name, status: 'OK', ms: Date.now() - t0 }); return { name, status: 'OK', value: v }; } catch (e) { const f = { name, ...failureOf(e), ms: Date.now() - t0 }; partLog.push(f); return f; }
  };
  return { c, schema, has: schema.has, rows, count, tx, p, target, operatorInput, partLog, timeoutMs };
}

/** Worst status of a set of parts (OK < ABSENT_OBJECT < PERMISSION_DENIED < TIMEOUT < ERROR < REFUSED). */
export function worstStatus(parts) {
  const order = ['OK', 'ABSENT_OBJECT', 'PERMISSION_DENIED', 'TIMEOUT', 'ERROR', 'REFUSED_BY_SERVER_READ_ONLY', 'REFUSED'];
  let w = 'OK';
  for (const s of parts.map((x) => x.status)) if (order.indexOf(s) > order.indexOf(w)) w = s;
  return w;
}
const partSummary = (r) => (r.status === 'OK' ? { status: 'OK' } : { status: r.status, ...(r.missing ? { missing: r.missing } : {}), ...(r.sqlstate ? { sqlstate: r.sqlstate } : {}), ...(r.cause ? { cause: r.cause } : {}) });
const countOf = (r) => (r.status === 'OK' ? r.n : null);

// Effective tenant of a person row: its own stamp, else its agency's (the application's rule).
const PT = (x, g) => `COALESCE(${x}."tenantId", ${g}."tenantId")`;

// ── The pack ────────────────────────────────────────────────────────────────
export const PACK = [
  {
    id: 'Q-02', items: [2], title: 'PostgreSQL server version',
    purpose: 'Server major version, compared with the supported range of doc 69 (13 – 18; release tooling validated on 16 – 18).',
    expected: '{ major, versionNum }', limits: '1 catalog statement', requires: [],
    async run(ctx) {
      const r = await ctx.rows('server_version', [], `SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS v`);
      if (r.status !== 'OK') return { status: r.status, out: { part: partSummary(r) } };
      const num = Number(r.rows[0].num);
      return { out: { versionNum: num, major: Math.floor(num / 10000), version: String(r.rows[0].v).split(' ')[0] }, raw: r.rows[0] };
    },
  },
  {
    id: 'Q-03', items: [3], title: 'Schema catalog and readiness',
    purpose: 'Canonical catalog of schema public (scripts/release/lib/catalog.mjs, SELECT on system catalogs) compared with the original-import baseline (the expected pre-release state) and, with the application\'s own read-only readiness check, with the release\'s expected-schema.json (expected NOT ready before the upgrade).',
    expected: 'catalog hash; baseline difference paths (object names only); readiness failure counts by code', limits: '≈ 4 catalog statements per table, one read-only transaction per step', requires: [],
    async run(ctx) {
      const cat = await ctx.tx('catalog', [], () => readCatalog(ctx.c));
      if (cat.status !== 'OK') return { status: cat.status, out: { part: partSummary(cat) } };
      const live = cat.value; const base = baselineCatalog();
      const { canonicalCheck, checkSchemaReadiness, loadReleaseFiles } = readinessModule();
      const diffs = diffCatalogs(base, live).filter((d) => !(typeof d.a === 'string' && typeof d.b === 'string' && d.a.startsWith('c:') && d.b.startsWith('c:') && canonicalCheck(d.a) === canonicalCheck(d.b)));
      const ready = await ctx.tx('readiness', [], () => { const m = manifest(); return checkSchemaReadiness(ctx.c, m, require(join(RELEASE_DIR, 'expected-schema.json')), loadReleaseFiles(RELEASE_DIR).fkExceptions); });
      const byCode = {};
      if (ready.status === 'OK') for (const f of ready.value.failures) byCode[f.code] = (byCode[f.code] ?? 0) + 1;
      return {
        status: ready.status === 'OK' ? 'OK' : ready.status,
        out: {
          catalogSha256: catalogHash(live), tables: Object.keys(live.tables).length, baselineTables: Object.keys(base.tables).length,
          matchesBaseline: diffs.length === 0, baselineDifferences: diffs.length,
          baselineDifferencePaths: diffs.slice(0, 80).map((d) => ({ path: d.path, kind: d.a === null ? 'ONLY_IN_DATABASE' : d.b === null ? 'MISSING_IN_DATABASE' : 'DIFFERENT' })),
          releaseReadiness: ready.status === 'OK' ? { ready: ready.value.ready, fullyValidated: ready.value.fullyValidated, validationPending: ready.value.validationPending.map((p) => ({ constraint: p.constraint, liveRows: p.liveRows, recordedRows: p.recordedRows })), failuresByCode: byCode, notes: ready.value.notes } : partSummary(ready),
        },
        raw: { catalog: live, diffs, readiness: ready.value ?? null },
      };
    },
  },
  {
    id: 'Q-04', items: [4, 5, 6, 34, 35], title: 'Migration history and checksums',
    purpose: 'Rows of _prisma_migrations compared with the 13 historical + 14 release entries of release-manifest.json (name, finished, rolled back, checksum). Also whether the D-07 history table exists.',
    expected: 'per manifest entry: present / finished / rolled back / checksum match; unknown names; failed rows', limits: '2 statements',
    requires: ['_prisma_migrations.migration_name', '_prisma_migrations.checksum', '_prisma_migrations.finished_at', '_prisma_migrations.rolled_back_at', '_prisma_migrations.started_at'],
    async run(ctx) {
      const m = manifest();
      const d07 = await ctx.rows('d07_table', [], `SELECT to_regclass('public.role_permission_changes') IS NOT NULL AS present`);
      const r = await ctx.rows('history', this.requires, `SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack", started_at AS "startedAt" FROM public."_prisma_migrations" ORDER BY started_at, migration_name`);
      const d07Present = d07.status === 'OK' ? d07.rows[0].present : null;
      if (r.status !== 'OK') return { status: r.status, out: { part: partSummary(r), d07TablePresent: d07Present } };
      const entry = (kind) => (e, i) => {
        const rows = r.rows.filter((x) => x.name === e.name);
        const ok = rows.filter((x) => x.finished && !x.rolledBack);
        return { ref: `${kind}${i + 1}`, name: e.name, present: rows.length > 0, attempts: rows.length, finished: ok.length > 0, failedAttempts: rows.filter((x) => !x.finished && !x.rolledBack).length, rolledBackAttempts: rows.filter((x) => x.rolledBack).length, checksumMatch: ok.length ? ok.some((x) => x.checksum === e.checksum) : null };
      };
      const known = new Set([...m.historical, ...m.release].map((e) => e.name));
      return {
        out: {
          rows: r.rows.length,
          historical: m.historical.map(entry('H')), release: m.release.map(entry('R')),
          unknownMigrations: r.rows.filter((x) => !known.has(x.name)).map((x) => ({ name: String(x.name).slice(0, 120), finished: x.finished, rolledBack: x.rolledBack })),
          unresolvedFailed: r.rows.filter((x) => !x.finished && !x.rolledBack && !r.rows.some((y) => y.name === x.name && y.finished && !y.rolledBack)).map((x) => x.name),
          d07TablePresent: d07Present,
        },
        raw: { rows: r.rows.map((x) => ({ ...x, startedAt: x.startedAt?.toISOString?.() ?? x.startedAt })) },
      };
    },
  },
  {
    id: 'Q-07', items: [7], title: 'Database role capabilities',
    purpose: 'Attributes of the database owner, of every owner of a table in schema public and of the declared application roles (superuser, CREATEROLE, CREATEDB, REPLICATION, BYPASSRLS, write-capable predefined roles), plus what PUBLIC holds on the database and schema public. Role names are pseudonymized (except the provider default flag).',
    expected: 'one row per relevant role (pseudonym), flags only', limits: '2 catalog statements', requires: [],
    async run(ctx) {
      const r = await ctx.rows('roles', [], `
        WITH rel AS (SELECT DISTINCT relowner AS oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')),
             dbo AS (SELECT datdba AS oid FROM pg_database WHERE datname = current_database()),
             app AS (SELECT oid FROM pg_roles WHERE rolname = ANY($1::text[]))
        SELECT r.rolname, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin,
               r.oid IN (SELECT oid FROM dbo) AS "databaseOwner", r.oid IN (SELECT oid FROM rel) AS "ownsTables", r.oid IN (SELECT oid FROM app) AS "declaredApplicationRole",
               ARRAY(SELECT g.rolname::text FROM pg_roles g WHERE g.rolname LIKE 'pg\\_%' AND pg_has_role(r.oid, g.oid, 'MEMBER') ORDER BY 1) AS predefined
          FROM pg_roles r WHERE r.oid IN (SELECT oid FROM rel UNION SELECT oid FROM dbo UNION SELECT oid FROM app) ORDER BY r.rolname`, [ctx.target.applicationRoles]);
      const pub = await ctx.rows('public_privileges', [], `
        SELECT (SELECT array_agg(a.privilege_type ORDER BY 1) FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a WHERE d.datname = current_database() AND a.grantee = 0) AS "database",
               (SELECT array_agg(a.privilege_type ORDER BY 1) FROM pg_namespace n, aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a WHERE n.nspname = 'public' AND a.grantee = 0) AS "schemaPublic"`);
      if (r.status !== 'OK') return { status: r.status, out: { part: partSummary(r) } };
      const WRITE_PREDEFINED = ['pg_write_all_data', 'pg_execute_server_program', 'pg_write_server_files', 'pg_read_server_files', 'pg_signal_backend', 'pg_checkpoint', 'pg_create_subscription', 'pg_maintain', 'pg_use_reserved_connections'];
      const roles = r.rows.map((x) => ({
        role: ctx.p('dbrole', x.rolname), providerDefaultAdmin: x.rolname === 'doadmin', databaseOwner: x.databaseOwner, ownsTables: x.ownsTables, declaredApplicationRole: x.declaredApplicationRole,
        superuser: x.rolsuper, createRole: x.rolcreaterole, createDb: x.rolcreatedb, replication: x.rolreplication, bypassRls: x.rolbypassrls, canLogin: x.rolcanlogin,
        elevatedPredefined: (x.predefined ?? []).filter((g) => WRITE_PREDEFINED.includes(g)),
      }));
      return {
        status: pub.status === 'OK' ? 'OK' : pub.status,
        out: { roles, applicationRolesDeclared: ctx.target.applicationRoles.length, publicPrivileges: pub.status === 'OK' ? { database: pub.rows[0].database ?? [], schemaPublic: pub.rows[0].schemaPublic ?? [] } : partSummary(pub) },
        raw: { roles: r.rows, public: pub.rows ?? null },
      };
    },
  },
  {
    id: 'Q-10', items: [10, 28], title: 'Tenantless (legacy unlinked) accounts and agencies',
    purpose: 'The queries of scripts/security/legacy-unlinked-inventory.mjs (users whose agency is missing or has no tenant; agencies without a tenant), classified with its classifyUsers().',
    expected: 'counts per class and reason; pseudonymous user / agency ids', limits: '2 statements',
    requires: ['users.agencyId', 'users.status', 'users.deletedAt', 'agencies.tenantId', 'agencies.deletedAt', 'tenant_memberships.userId', 'tenant_memberships.status', 'platform_admins.userId', 'employees.agencyId', 'applicants.agencyId'],
    async run(ctx) {
      const u = await ctx.rows('users', this.requires, LEGACY_QUERIES.users);
      const a = await ctx.rows('agencies', this.requires, LEGACY_QUERIES.agencies);
      const status = worstStatus([u, a]);
      if (u.status !== 'OK' && a.status !== 'OK') return { status, out: { users: partSummary(u), agencies: partSummary(a) } };
      const cls = u.status === 'OK' ? classifyUsers(u.rows) : null;
      const sum = (list) => ({ count: list.length, byReason: list.reduce((o, x) => ({ ...o, [x.reason]: (o[x.reason] ?? 0) + 1 }), {}), byStatus: list.reduce((o, x) => ({ ...o, [x.status]: (o[x.status] ?? 0) + 1 }), {}), ids: list.slice(0, 200).map((x) => ctx.p('user', x.id)) });
      return {
        status,
        out: {
          users: cls ? { unlinked: sum(cls.unlinked), membershipOnly: sum(cls.membershipOnly), platformOnly: sum(cls.platformOnly) } : partSummary(u),
          agenciesWithoutTenant: a.status === 'OK' ? { count: a.rows.length, withUsers: a.rows.filter((x) => x.users > 0).length, users: a.rows.reduce((s, x) => s + x.users, 0), employees: a.rows.reduce((s, x) => s + x.employees, 0), applicants: a.rows.reduce((s, x) => s + x.applicants, 0), ids: a.rows.slice(0, 200).map((x) => ctx.p('agency', x.id)) } : partSummary(a),
        },
        raw: { users: u.rows ?? null, agencies: a.rows ?? null },
      };
    },
  },
  {
    id: 'Q-11', items: [11, 23, 24, 25, 26], title: 'Permission catalogue, role grants, custom grants and revocations',
    purpose: 'The read-only P4 reconciliation (prisma/permissions/permission-core.cjs reconcile: one REPEATABLE READ READ ONLY transaction) against (a) the pre-RBAC defaults (what an existing installation is expected to hold today) and (b) the final matrix of the release (permission-catalog.json). Custom (non-catalog) role names are pseudonymized.',
    expected: 'per catalog role: status, holder counts, missing / extra permission names (split recorded / unknown history); custom roles; definition differences; grant-set fingerprint', limits: '≈ 8 statements per comparison, in the P4 transaction (session statement timeout applies)',
    requires: ['roles.name', 'roles.isSystem', 'roles.deletedAt', 'permissions.name', 'role_permissions.roleId', 'role_permissions.permissionId', 'users.roleId', 'membership_roles.roleId'],
    async run(ctx) {
      const missing = ctx.schema.missing(this.requires);
      if (missing.length) return { status: 'ABSENT_OBJECT', out: { missing } };
      const core = permissionCore();
      const results = {};
      // The pre-RBAC catalog is the reviewed repository file of the defaults an existing installation
      // was seeded with; it predates the R-11 Read Only allowlist rule, so it is read without the
      // release-catalog validation (it is only compared with, never applied).
      const pre = JSON.parse(readFileSync(PRE_RBAC_CATALOG, 'utf8'));
      pre.sha256 = core.sha256(core.canonical(pre));
      for (const [k, cat] of [['preRbacDefaults', pre], ['finalMatrix', core.loadCatalog()]]) {
        const t0 = Date.now();
        try { results[k] = await core.reconcile(ctx.c, { catalog: cat }); ctx.partLog.push({ name: `p4_${k}`, status: 'OK', ms: Date.now() - t0 }); } catch (e) { const f = failureOf(e); ctx.partLog.push({ name: `p4_${k}`, ...f }); results[k] = { failed: f }; }
      }
      const sanitize = (r) => {
        if (r.failed) return { status: r.failed.status, ...(r.failed.sqlstate ? { sqlstate: r.failed.sqlstate } : {}) };
        return {
          status: 'OK', catalogMatrix: r.matrix, catalogSha256: r.catalogSha256, historyAvailable: r.historyAvailable,
          roles: r.roles.map((x) => x.status === 'ABSENT' ? { name: x.name, status: 'ABSENT' } : {
            name: x.name, status: x.status, holders: x.holders, grants: x.current.length,
            missingDefaults: { recordedRevocation: x.missingDefaults.recordedRevocation.map((y) => y.permission), unknownHistory: x.missingDefaults.unknownHistory },
            extraGrants: { recordedCustomGrant: x.extraGrants.recordedCustomGrant.map((y) => y.permission), unknownOrigin: x.extraGrants.unknownOrigin },
            explicitOnlyHeld: x.explicitOnlyHeld, grantFingerprint: x.grantFingerprint.slice(0, 16),
          }),
          customRoles: r.customRoles.map((x) => ({ role: ctx.p('role', x.id), isSystem: x.isSystem, deleted: x.deleted, grants: x.grants })),
          definitions: r.definitions, summary: r.summary, grantSetSha256: r.grantSetSha256.slice(0, 16),
        };
      };
      // Holders of custom roles (users / memberships), counted without names.
      let customHolders = null;
      if (!results.preRbacDefaults.failed && results.preRbacDefaults.customRoles.length) {
        const h = await ctx.rows('custom_role_holders', this.requires, `SELECT r.id, (SELECT count(*)::int FROM users u WHERE u."roleId" = r.id AND u."deletedAt" IS NULL) AS users, (SELECT count(*)::int FROM membership_roles mr WHERE mr."roleId" = r.id) AS memberships FROM roles r WHERE r.id = ANY($1::text[])`, [results.preRbacDefaults.customRoles.map((x) => x.id)]);
        customHolders = h.status === 'OK' ? h.rows.map((x) => ({ role: ctx.p('role', x.id), users: x.users, memberships: x.memberships })) : partSummary(h);
      }
      const status = worstStatus(Object.values(results).map((r) => (r.failed ? r.failed : { status: 'OK' })));
      return { status, out: { preRbacDefaults: sanitize(results.preRbacDefaults), finalMatrix: sanitize(results.finalMatrix), customRoleHolders: customHolders }, raw: results };
    },
  },
  {
    id: 'Q-12', items: [12, 30, 31, 32], title: 'Explicit permission holders',
    purpose: 'Holders of the explicit-only and newly introduced permissions (finance:bulk-create, attendance:lock, recycle-bin:restore, tenants:manage-members, company-profiles:*): roles holding them, active user and membership counts through those roles, agency overrides and agency user permissions. No grant is made.',
    expected: 'per permission: registered?, roles (catalog name or pseudonym), holder counts, override counts', limits: '1 statement per permission',
    requires: ['permissions.name', 'role_permissions.roleId', 'roles.name', 'users.roleId', 'membership_roles.roleId'],
    async run(ctx) {
      const out = {}; const raw = {}; const parts = [];
      const catalogRoles = new Set(require(join(BACKEND, 'prisma', 'permissions', 'permission-catalog.json')).roles.map((r) => r.name));
      const hasApo = ctx.has('agency_permission_overrides.permission'); const hasAup = ctx.has('agency_user_permissions.permission');
      for (const perm of EXPLICIT_PERMISSIONS) {
        const r = await ctx.rows(`holders_${perm}`, this.requires, `
          SELECT EXISTS (SELECT 1 FROM permissions WHERE name = $1) AS registered,
                 COALESCE((SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'deleted', r."deletedAt" IS NOT NULL,
                     'activeUsers', (SELECT count(*) FROM users u WHERE u."roleId" = r.id AND u."deletedAt" IS NULL AND u.status::text = 'ACTIVE'),
                     'memberships', (SELECT count(*) FROM membership_roles mr WHERE mr."roleId" = r.id)) ORDER BY r.name)
                   FROM roles r JOIN role_permissions rp ON rp."roleId" = r.id JOIN permissions p ON p.id = rp."permissionId" WHERE p.name = $1), '[]'::json) AS roles,
                 ${hasApo ? `(SELECT count(*) FILTER (WHERE allow)::int FROM agency_permission_overrides WHERE permission = $1)` : 'NULL::int'} AS "agencyAllow",
                 ${hasApo ? `(SELECT count(*) FILTER (WHERE NOT allow)::int FROM agency_permission_overrides WHERE permission = $1)` : 'NULL::int'} AS "agencyDeny",
                 ${hasAup ? `(SELECT count(*) FILTER (WHERE granted)::int FROM agency_user_permissions WHERE permission = $1)` : 'NULL::int'} AS "userGranted",
                 ${hasAup ? `(SELECT count(*) FILTER (WHERE NOT granted)::int FROM agency_user_permissions WHERE permission = $1)` : 'NULL::int'} AS "userDenied"`, [perm]);
        parts.push(r);
        if (r.status !== 'OK') { out[perm] = partSummary(r); continue; }
        const x = r.rows[0]; raw[perm] = x;
        out[perm] = {
          registered: x.registered,
          roles: x.roles.map((y) => ({ role: catalogRoles.has(y.name) ? y.name : ctx.p('role', y.id), deleted: y.deleted, activeUsers: Number(y.activeUsers), memberships: Number(y.memberships) })),
          agencyOverrides: hasApo ? { allow: x.agencyAllow, deny: x.agencyDeny } : 'ABSENT_OBJECT',
          agencyUserPermissions: hasAup ? { granted: x.userGranted, denied: x.userDenied } : 'ABSENT_OBJECT',
        };
      }
      return { status: worstStatus(parts), out, raw };
    },
  },
  {
    id: 'Q-13', items: [13, 14], title: 'Payroll locks (global, duplicate, attribution)',
    purpose: 'scripts/saas/sec35/attendance-lock-preflight.sql S1 – S4 and S7 as counts: lock kinds (EMPLOYEE / TENANT_WIDE / LEGACY_GLOBAL), duplicate groups, and the tenant attribution of employee locks.',
    expected: 'counts per kind, duplicate group counts, attribution class counts', limits: '3 statements',
    requires: ['attendance_locked_periods.employeeId', 'attendance_locked_periods.tenantId', 'attendance_locked_periods.year', 'attendance_locked_periods.month'],
    async run(ctx) {
      const kinds = await ctx.rows('kinds', this.requires, `
        SELECT CASE WHEN "employeeId" IS NOT NULL THEN 'EMPLOYEE' WHEN "tenantId" IS NOT NULL THEN 'TENANT_WIDE' ELSE 'LEGACY_GLOBAL' END AS kind, count(*)::int AS n
          FROM attendance_locked_periods GROUP BY 1 ORDER BY 1`);
      const dups = await ctx.rows('duplicates', this.requires, `
        SELECT (SELECT count(*)::int FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NOT NULL GROUP BY "employeeId", year, month HAVING count(*) > 1) a) AS "employeeMonth",
               (SELECT count(*)::int FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL GROUP BY "tenantId", year, month HAVING count(*) > 1) b) AS "tenantMonth",
               (SELECT count(*)::int FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" IS NULL GROUP BY year, month HAVING count(*) > 1) c) AS "legacyGlobalMonth"`);
      const attr = await ctx.rows('attribution', [...this.requires, 'employees.tenantId', 'employees.agencyId', 'agencies.tenantId'], `
        SELECT CASE WHEN e.id IS NULL THEN 'MISSING_EMPLOYEE'
                    WHEN e."tenantId" IS NOT NULL AND a."tenantId" IS NOT NULL AND e."tenantId" <> a."tenantId" THEN 'EMPLOYEE_OWNER_CONFLICT'
                    WHEN ${PT('e', 'a')} IS NULL THEN 'EMPLOYEE_OWNER_UNKNOWN'
                    WHEN l."tenantId" IS NULL THEN 'LEGACY_NULL_STAMP'
                    WHEN l."tenantId" = ${PT('e', 'a')} THEN 'CONSISTENT' ELSE 'CONFLICTING_STAMP' END AS class, count(*)::int AS n
          FROM attendance_locked_periods l LEFT JOIN employees e ON e.id = l."employeeId" LEFT JOIN agencies a ON a.id = e."agencyId"
         WHERE l."employeeId" IS NOT NULL GROUP BY 1 ORDER BY 1`);
      const obj = (r) => (r.status === 'OK' ? Object.fromEntries(r.rows.map((x) => [x.kind ?? x.class, x.n])) : partSummary(r));
      return { status: worstStatus([kinds, dups, attr]), out: { kinds: obj(kinds), duplicateGroups: dups.status === 'OK' ? dups.rows[0] : partSummary(dups), employeeLockAttribution: obj(attr) } };
    },
  },
  {
    id: 'Q-14', items: [14], title: 'Historical tenant-stamp conflicts',
    purpose: 'Counts of the Phase 1.2 / 1.3 read-only report categories (scripts/saas/document-tenant-inconsistency-report.ts, workflow-tenant-inconsistency-report.ts) and of profile notes whose stamp differs from their owner\'s tenant. Each category is a separate statement; an absent table only affects its own category.',
    expected: 'count per category (ids are not exported)', limits: '1 statement per category', requires: [],
    async run(ctx) {
      const DOC_REQ = ['documents.entityType', 'documents.entityId', 'documents.tenantId', 'employees.tenantId', 'applicants.tenantId', 'agencies.tenantId', 'users.agencyId', 'attendance_records.tenantId', 'attendance_records.employeeId'];
      const O = `SELECT d.id, d."entityType"::text AS et, d."tenantId" AS dt,
          CASE d."entityType"::text WHEN 'EMPLOYEE' THEN (e.id IS NOT NULL) WHEN 'APPLICANT' THEN (a.id IS NOT NULL) WHEN 'AGENCY' THEN (g.id IS NOT NULL) WHEN 'USER' THEN (u.id IS NOT NULL) WHEN 'ATTENDANCE' THEN (r.id IS NOT NULL) ELSE NULL END AS owner_exists,
          CASE d."entityType"::text WHEN 'EMPLOYEE' THEN e."tenantId" WHEN 'APPLICANT' THEN a."tenantId" WHEN 'AGENCY' THEN g."tenantId" WHEN 'USER' THEN ug."tenantId" WHEN 'ATTENDANCE' THEN COALESCE(r."tenantId", re."tenantId") ELSE NULL END AS ot,
          r."tenantId" AS rt, re."tenantId" AS ret
        FROM documents d
        LEFT JOIN employees e ON d."entityType"::text = 'EMPLOYEE' AND e.id = d."entityId"
        LEFT JOIN applicants a ON d."entityType"::text = 'APPLICANT' AND a.id = d."entityId"
        LEFT JOIN agencies g ON d."entityType"::text = 'AGENCY' AND g.id = d."entityId"
        LEFT JOIN users u ON d."entityType"::text = 'USER' AND u.id = d."entityId"
        LEFT JOIN agencies ug ON ug.id = u."agencyId"
        LEFT JOIN attendance_records r ON d."entityType"::text = 'ATTENDANCE' AND r.id = d."entityId"
        LEFT JOIN employees re ON re.id = r."employeeId"`;
      const CAND = `SELECT a.id, a."tenantId" AS at, ${PT('c', 'cg')} AS ct, w."tenantId" AS wt FROM candidate_workflow_assignments a JOIN workflows w ON w.id = a."workflowId" LEFT JOIN applicants c ON c.id = a."candidateId" LEFT JOIN agencies cg ON cg.id = c."agencyId"`;
      const EMP = `SELECT a.id, a."tenantId" AS at, ${PT('e', 'eg')} AS et, w."tenantId" AS wt FROM employee_workflow_assignments a JOIN workflows w ON w.id = a."workflowId" LEFT JOIN employees e ON e.id = a."employeeId" LEFT JOIN agencies eg ON eg.id = e."agencyId"`;
      const CAND_REQ = ['candidate_workflow_assignments.tenantId', 'candidate_workflow_assignments.workflowId', 'candidate_workflow_assignments.candidateId', 'workflows.tenantId', 'applicants.agencyId', 'agencies.tenantId'];
      const EMP_REQ = ['employee_workflow_assignments.tenantId', 'employee_workflow_assignments.workflowId', 'employee_workflow_assignments.employeeId', 'workflows.tenantId', 'employees.agencyId', 'agencies.tenantId'];
      const NOTE_REQ = ['profile_notes.ownerType', 'profile_notes.ownerId', 'profile_notes.tenantId', 'applicants.tenantId', 'applicants.agencyId', 'employees.tenantId', 'employees.agencyId', 'agencies.tenantId'];
      const cats = {
        DOC_OWNER_MISSING: [DOC_REQ, `SELECT id FROM (${O}) o WHERE owner_exists = false`],
        DOC_ENTITY_TYPE_UNKNOWN: [DOC_REQ, `SELECT id FROM (${O}) o WHERE et NOT IN ('EMPLOYEE','APPLICANT','AGENCY','USER','ATTENDANCE')`],
        DOC_TENANT_MISMATCH: [DOC_REQ, `SELECT id FROM (${O}) o WHERE owner_exists AND dt IS NOT NULL AND ot IS NOT NULL AND dt <> ot`],
        DOC_TENANT_NULL: [DOC_REQ, `SELECT id FROM (${O}) o WHERE owner_exists AND dt IS NULL AND ot IS NOT NULL`],
        DOC_OWNER_TENANT_NULL: [DOC_REQ, `SELECT id FROM (${O}) o WHERE owner_exists AND ot IS NULL AND dt IS NOT NULL`],
        DOC_BOTH_TENANT_NULL: [DOC_REQ, `SELECT id FROM (${O}) o WHERE owner_exists AND ot IS NULL AND dt IS NULL`],
        DOC_ATTENDANCE_SPLIT: [DOC_REQ, `SELECT id FROM (${O}) o WHERE et = 'ATTENDANCE' AND rt IS NOT NULL AND ret IS NOT NULL AND rt <> ret`],
        CONTRACT_FOREIGN_DOC: [['employment_contracts.documentId', 'employment_contracts.employeeId', 'documents.entityType', 'documents.tenantId', 'employees.tenantId'], `SELECT c.id FROM employment_contracts c JOIN documents d ON d.id = c."documentId" LEFT JOIN employees e ON e.id = c."employeeId" WHERE d."entityType"::text <> 'EMPLOYEE' OR d."entityId" <> c."employeeId" OR (d."tenantId" IS DISTINCT FROM e."tenantId")`],
        CONTRACT_DOC_DELETED: [['employment_contracts.documentId', 'employment_contracts.deletedAt', 'documents.deletedAt'], `SELECT c.id FROM employment_contracts c JOIN documents d ON d.id = c."documentId" WHERE c."deletedAt" IS NULL AND d."deletedAt" IS NOT NULL`],
        CONTRACT_DOC_MISSING: [['employment_contracts.documentId', 'documents.id'], `SELECT c.id FROM employment_contracts c LEFT JOIN documents d ON d.id = c."documentId" WHERE c."documentId" IS NOT NULL AND d.id IS NULL`],
        ALERT_TENANT_MISMATCH: [['compliance_alerts.documentId', 'compliance_alerts.tenantId', 'documents.tenantId'], `SELECT ca.id FROM compliance_alerts ca JOIN documents d ON d.id = ca."documentId" WHERE ca."tenantId" IS DISTINCT FROM d."tenantId"`],
        CAND_ASG_TENANT_NULL: [CAND_REQ, `SELECT id FROM candidate_workflow_assignments WHERE "tenantId" IS NULL`],
        CAND_ASG_CANDIDATE_MISMATCH: [CAND_REQ, `SELECT id FROM (${CAND}) x WHERE at IS NOT NULL AND ct IS NOT NULL AND at <> ct`],
        CAND_ASG_WORKFLOW_MISMATCH: [CAND_REQ, `SELECT id FROM (${CAND}) x WHERE wt IS NOT NULL AND COALESCE(at, ct) IS NOT NULL AND COALESCE(at, ct) <> wt`],
        EMP_ASG_TENANT_NULL: [EMP_REQ, `SELECT id FROM employee_workflow_assignments WHERE "tenantId" IS NULL`],
        EMP_ASG_EMPLOYEE_MISMATCH: [EMP_REQ, `SELECT id FROM (${EMP}) x WHERE at IS NOT NULL AND et IS NOT NULL AND at <> et`],
        EMP_ASG_WORKFLOW_MISMATCH: [EMP_REQ, `SELECT id FROM (${EMP}) x WHERE wt IS NOT NULL AND COALESCE(at, et) IS NOT NULL AND COALESCE(at, et) <> wt`],
        VISA_TENANT_NULL: [['visas.tenantId'], `SELECT id FROM visas WHERE "tenantId" IS NULL`],
        WORK_PERMIT_TENANT_NULL: [['work_permits.tenantId'], `SELECT id FROM work_permits WHERE "tenantId" IS NULL`],
        PROFILE_NOTE_OWNER_TENANT_MISMATCH: [NOTE_REQ, `
          SELECT n.id FROM profile_notes n
            LEFT JOIN applicants x ON n."ownerType"::text IN ('APPLICANT','CANDIDATE') AND x.id = n."ownerId" LEFT JOIN agencies xg ON xg.id = x."agencyId"
            LEFT JOIN employees e ON n."ownerType"::text = 'EMPLOYEE' AND e.id = n."ownerId" LEFT JOIN agencies eg ON eg.id = e."agencyId"
           WHERE n."tenantId" IS NOT NULL AND COALESCE(${PT('x', 'xg')}, ${PT('e', 'eg')}) IS NOT NULL AND n."tenantId" <> COALESCE(${PT('x', 'xg')}, ${PT('e', 'eg')})`],
      };
      const out = {}; const parts = [];
      for (const [k, [req, sql]] of Object.entries(cats)) { const r = await ctx.count(k, req, sql); parts.push(r); out[k] = r.status === 'OK' ? r.n : partSummary(r); }
      return { status: worstStatus(parts), out: { categories: out } };
    },
  },
  {
    id: 'Q-15', items: [15], title: 'Contract termination relationships',
    purpose: 'scripts/saas/tw006/termination-link-report.sql as counts: termination-document candidates recorded by EMPLOYMENT_CONTRACT_ENDED audit rows, classified. The terminationDocumentId link classes are evaluated only when the column exists (release migration R3); otherwise reported as not applicable.',
    expected: 'candidate pairs; count per classification', limits: '1 statement',
    requires: ['audit_logs.action', 'audit_logs.entity', 'audit_logs.entityId', 'audit_logs.changes', 'audit_logs.createdAt', 'employment_contracts.employeeId', 'employment_contracts.documentId', 'employment_contracts.deletedAt', 'documents.entityType', 'documents.entityId', 'documents.deletedAt', 'documents.tenantId'],
    async run(ctx) {
      const link = ctx.has('employment_contracts.terminationDocumentId');
      const r = await ctx.rows('classification', this.requires, `
        WITH cand AS (
          SELECT DISTINCT a."entityId" AS contract_id, NULLIF(a.changes->>'terminationDocumentId', '') AS document_id
            FROM audit_logs a
           WHERE a.action = 'EMPLOYMENT_CONTRACT_ENDED' AND a.entity = 'EmploymentContract' AND NULLIF(a.changes->>'terminationDocumentId', '') IS NOT NULL)
        SELECT CASE
                 WHEN ec.id IS NULL OR ec."deletedAt" IS NOT NULL THEN 'CONTRACT_MISSING'
                 ${link ? `WHEN ec."terminationDocumentId" = c.document_id THEN 'ALREADY_LINKED'
                 WHEN ec."terminationDocumentId" IS NOT NULL THEN 'CONTRACT_HAS_OTHER_LINK'` : ''}
                 WHEN d.id IS NULL THEN 'DOCUMENT_MISSING'
                 WHEN d."deletedAt" IS NOT NULL THEN 'DOCUMENT_DELETED'
                 ${link ? `WHEN EXISTS (SELECT 1 FROM employment_contracts o WHERE o."terminationDocumentId" = c.document_id AND o.id <> c.contract_id) THEN 'DOCUMENT_LINKED_ELSEWHERE'` : ''}
                 WHEN d."entityType"::text <> 'EMPLOYEE' OR d."entityId" <> ec."employeeId" THEN 'OWNER_MISMATCH'
                 WHEN d."tenantId" IS NOT NULL AND ec."tenantId" IS NOT NULL AND d."tenantId" <> ec."tenantId" THEN 'TENANT_MISMATCH'
                 WHEN ec."documentId" = c.document_id THEN 'SAME_AS_CONTRACT_DOCUMENT'
                 ELSE 'REVIEWABLE' END AS class, count(*)::int AS n
          FROM cand c LEFT JOIN employment_contracts ec ON ec.id = c.contract_id LEFT JOIN documents d ON d.id = c.document_id
         GROUP BY 1 ORDER BY 1`);
      const linked = link ? await ctx.rows('links', this.requires, `
        SELECT count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL)::int AS linked,
               count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND "terminationDocumentId" = "documentId")::int AS "sameAsContractDocument",
               count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = "terminationDocumentId"))::int AS "missingDocument"
          FROM employment_contracts`) : null;
      if (r.status !== 'OK') return { status: r.status, out: { part: partSummary(r) } };
      const classes = Object.fromEntries(r.rows.map((x) => [x.class, x.n]));
      return { status: linked ? worstStatus([r, linked]) : 'OK', out: { linkColumn: link ? 'present' : 'absent (expected before release migration R3)', candidatePairs: r.rows.reduce((s, x) => s + x.n, 0), classes, existingLinks: linked ? (linked.status === 'OK' ? linked.rows[0] : partSummary(linked)) : 'NOT_APPLICABLE' } };
    },
  },
  {
    id: 'Q-16', items: [16], title: 'Workflow notes',
    purpose: 'Counts of legacy workflow stage notes and unified profile notes; stage notes not carried over (only when profile_notes.sourceStageNoteId exists, release migration R4); stage notes without an existing author; stage notes whose workflow / candidate tenant attribution conflicts (scripts/saas/notes/note-attribution-report.sql §2 – §3, counts only). Note text is never read.',
    expected: 'counts', limits: '4 statements',
    requires: ['candidate_stage_notes.progressId'],
    async run(ctx) {
      const NREQ = ['candidate_stage_notes.progressId', 'candidate_stage_notes.authorId', 'candidate_stage_progress.assignmentId', 'candidate_workflow_assignments.tenantId', 'candidate_workflow_assignments.workflowId', 'candidate_workflow_assignments.candidateId', 'workflows.tenantId', 'applicants.tenantId', 'applicants.agencyId', 'agencies.tenantId'];
      const carried = ctx.has('profile_notes.sourceStageNoteId');
      const totals = await ctx.rows('totals', ['candidate_stage_notes.progressId'], `
        SELECT (SELECT count(*)::int FROM candidate_stage_notes) AS "stageNotes",
               ${ctx.has('candidate_stage_notes.isPrivate') ? `(SELECT count(*)::int FROM candidate_stage_notes WHERE "isPrivate")` : 'NULL::int'} AS "privateStageNotes",
               ${ctx.has('candidate_stage_notes.deletedAt') ? `(SELECT count(*)::int FROM candidate_stage_notes WHERE "deletedAt" IS NOT NULL)` : 'NULL::int'} AS "deletedStageNotes",
               ${ctx.has('profile_notes.id') ? `(SELECT count(*)::int FROM profile_notes)` : 'NULL::int'} AS "profileNotes",
               ${carried ? `(SELECT count(*)::int FROM candidate_stage_notes n WHERE NOT EXISTS (SELECT 1 FROM profile_notes c WHERE c."sourceStageNoteId" = n.id))` : 'NULL::int'} AS "stageNotesNotCarried"`);
      const notCarried = carried ? `AND NOT EXISTS (SELECT 1 FROM profile_notes c WHERE c."sourceStageNoteId" = n.id)` : '';
      const authorless = await ctx.count('without_author', [...NREQ, 'users.id'], `
        SELECT n.id FROM candidate_stage_notes n JOIN candidate_stage_progress p ON p.id = n."progressId" JOIN candidate_workflow_assignments a ON a.id = p."assignmentId"
          LEFT JOIN users u ON u.id = n."authorId" WHERE u.id IS NULL ${notCarried}`);
      const conflict = await ctx.count('conflicting_attribution', NREQ, `
        SELECT n.id FROM candidate_stage_notes n JOIN candidate_stage_progress p ON p.id = n."progressId" JOIN candidate_workflow_assignments a ON a.id = p."assignmentId"
         WHERE (SELECT count(DISTINCT t) FROM (VALUES (a."tenantId"), ((SELECT w."tenantId" FROM workflows w WHERE w.id = a."workflowId")),
                 ((SELECT x."tenantId" FROM applicants x WHERE x.id = a."candidateId")),
                 ((SELECT g."tenantId" FROM applicants x JOIN agencies g ON g.id = x."agencyId" WHERE x.id = a."candidateId"))) v(t)) > 1 ${notCarried}`);
      return {
        status: worstStatus([totals, authorless, conflict]),
        out: { carriedOverColumn: carried ? 'present' : 'absent (expected before release migration R4: every stage note is still only in the legacy table)', totals: totals.status === 'OK' ? totals.rows[0] : partSummary(totals), withoutAuthor: authorless.status === 'OK' ? authorless.n : partSummary(authorless), conflictingAttribution: conflict.status === 'OK' ? conflict.n : partSummary(conflict) },
      };
    },
  },
  {
    id: 'Q-17', items: [17], title: 'Required-document references by name',
    purpose: 'The F-1 classification (scripts/saas/document-type-refs/reconcile.mjs parseNameList / typeIndex / classify) of the requiredDocuments lists of job types and job ads and the requirementsDocuments of stage templates against document_types. Only resolution counts and document-type names that do not resolve are reported (type names are configuration, not personal data); entries are never written.',
    expected: 'count per resolution (RESOLVED / TYPE_DELETED / AMBIGUOUS / UNRESOLVED / MALFORMED / DUPLICATE)', limits: '4 statements',
    requires: ['document_types.name', 'document_types.deletedAt'],
    async run(ctx) {
      const types = await ctx.rows('document_types', this.requires, `SELECT id, name, "deletedAt" FROM document_types`);
      if (types.status !== 'OK') return { status: types.status, out: { part: partSummary(types) } };
      const idx = typeIndex(types.rows);
      const srcs = [['JOB_TYPE', 'job_types', 'requiredDocuments'], ['JOB_AD', 'job_ads', 'requiredDocuments'], ['STAGE_TEMPLATE', 'stage_templates', 'requirementsDocuments']];
      const summary = { sources: 0, entries: 0, RESOLVED: 0, TYPE_DELETED: 0, AMBIGUOUS: 0, UNRESOLVED: 0, MALFORMED: 0, DUPLICATE: 0 };
      const bySource = {}; const parts = [types]; const unresolvedNames = new Map();
      for (const [kind, table, col] of srcs) {
        const r = await ctx.rows(kind, [`${table}.${col}`], `SELECT id, "${col}" AS raw FROM ${table}`);
        parts.push(r);
        if (r.status !== 'OK') { bySource[kind] = partSummary(r); continue; }
        const s = { sources: 0, entries: 0, RESOLVED: 0, TYPE_DELETED: 0, AMBIGUOUS: 0, UNRESOLVED: 0, MALFORMED: 0, DUPLICATE: 0 };
        for (const row of r.rows) {
          const list = parseNameList(row.raw);
          if (list !== null && !list.some((x) => String(x).trim())) continue;
          s.sources++;
          if (list === null) { s.entries++; s.MALFORMED++; continue; }
          const seen = new Set();
          for (const e of list) {
            const v = String(e ?? ''); if (!v.trim()) continue;
            s.entries++;
            const c = classify(idx, v);
            const key = c.type ? `id:${c.type.id}` : `n:${v.trim().toLowerCase()}`;
            if (seen.has(key)) { s.DUPLICATE++; continue; }
            seen.add(key); s[c.resolution]++;
            if (c.resolution === 'UNRESOLVED' || c.resolution === 'AMBIGUOUS') unresolvedNames.set(`${c.resolution}:${v.trim().toLowerCase()}`, (unresolvedNames.get(`${c.resolution}:${v.trim().toLowerCase()}`) ?? 0) + 1);
          }
        }
        bySource[kind] = s; for (const k of Object.keys(summary)) summary[k] += s[k];
      }
      const refsTable = ctx.has('document_requirement_refs.sourceKind');
      return {
        status: worstStatus(parts),
        out: { summary, bySource, referenceTable: refsTable ? 'present' : 'absent (expected before release migration R10)',
          // Names only (configuration vocabulary); a name that looks personal is the operator's to redact before sharing (README §8).
          unresolvedOrAmbiguous: [...unresolvedNames.entries()].slice(0, 100).map(([k, n]) => ({ resolution: k.split(':')[0], nameSha256: sha256(k.slice(k.indexOf(':') + 1)).slice(0, 12), occurrences: n })) },
        raw: { unresolvedOrAmbiguous: [...unresolvedNames.entries()] },
      };
    },
  },
  {
    id: 'Q-18', items: [18], title: 'Legacy notification digest deferral',
    purpose: `Whether the system setting ${DIGEST_DEFERRAL_KEY} exists and whether its instant is valid and in the future (pending). The value is classified, not exported.`,
    expected: '{ present, valid, pending }', limits: '1 statement', requires: ['system_settings.key', 'system_settings.value'],
    async run(ctx) {
      const r = await ctx.rows('setting', this.requires, `SELECT value::text AS v, now() AS now FROM system_settings WHERE key = $1`, [DIGEST_DEFERRAL_KEY]);
      if (r.status !== 'OK') return { status: r.status, out: { part: partSummary(r) } };
      if (!r.rows.length) return { out: { present: false, valid: null, pending: false } };
      const raw = String(r.rows[0].v ?? '').replace(/^"|"$/g, '');
      const t = Date.parse(raw);
      return { out: { present: true, rows: r.rows.length, valid: Number.isFinite(t), pending: Number.isFinite(t) && t > new Date(r.rows[0].now).getTime() } };
    },
  },
  {
    id: 'Q-22', items: [22], title: 'Backup metadata (application backup register)',
    purpose: 'The application\'s system_backups register: counts by status / kind and the newest completed backup\'s date, size, checksum presence, verification and off-site status. File names and paths are never read. Nothing is downloaded or restored (restore: DEFERRED_BY_AUTHORIZATION).',
    expected: 'counts; newest completed backup metadata', limits: '2 statements',
    requires: ['system_backups.status', 'system_backups.createdAt'],
    async run(ctx) {
      const col = (c, alt = 'NULL') => (ctx.has(`system_backups.${c}`) ? `"${c}"` : alt);
      const by = await ctx.rows('by_status', this.requires, `SELECT status::text AS status, ${col('kind', "'(none)'")}::text AS kind, count(*)::int AS n FROM system_backups GROUP BY 1, 2 ORDER BY 1, 2`);
      const newest = await ctx.rows('newest', this.requires, `
        SELECT ${col('completedAt')} AS "completedAt", "createdAt", ${col('fileSize')}::text AS "fileSize", (${col('checksum')}) IS NOT NULL AS "checksumPresent",
               ${col('verifiedAt')} AS "verifiedAt", ${col('verifyResult')}::text AS "verifyResult", ${col('offsiteStatus')}::text AS "offsiteStatus",
               ${col('restoreTestedAt')} AS "restoreTestedAt", ${col('fileMissing')} AS "fileMissing", ${col('backupType')}::text AS "backupType",
               ${ctx.has('system_backups.metadata') ? `metadata->>'engine'` : 'NULL'} AS engine, ${ctx.has('system_backups.metadata') ? `metadata->>'recoverability'` : 'NULL'} AS recoverability, now() AS now
          FROM system_backups WHERE status::text = 'COMPLETED' ORDER BY COALESCE(${col('completedAt', '"createdAt"')}, "createdAt") DESC LIMIT 1`);
      const iso = (d) => (d ? new Date(d).toISOString() : null);
      const n = newest.status === 'OK' ? newest.rows[0] : null;
      // Only short status tokens are exported (e.g. VERIFIED / FAILED / UPLOADED); any other text becomes OTHER.
      const token = (v) => (v == null ? null : /^[A-Za-z_-]{1,24}$/.test(String(v).trim()) ? String(v).trim().toUpperCase() : 'OTHER');
      return {
        status: worstStatus([by, newest]),
        out: {
          byStatus: by.status === 'OK' ? by.rows.map((x) => ({ status: token(x.status), kind: token(x.kind), n: x.n })) : partSummary(by),
          newestCompleted: newest.status !== 'OK' ? partSummary(newest) : n ? {
            completedAt: iso(n.completedAt ?? n.createdAt), ageHours: Math.round((new Date(n.now) - new Date(n.completedAt ?? n.createdAt)) / 36e5),
            fileSizeBytes: n.fileSize === null ? null : Number(n.fileSize), checksumPresent: n.checksumPresent, verifiedAt: iso(n.verifiedAt), verifyResult: token(n.verifyResult),
            offsiteStatus: token(n.offsiteStatus), restoreTestedAt: iso(n.restoreTestedAt), fileMissing: n.fileMissing, backupType: token(n.backupType), engine: token(n.engine), recoverability: token(n.recoverability),
          } : null,
          restore: 'DEFERRED_BY_AUTHORIZATION',
        },
      };
    },
  },
  {
    id: 'Q-27', items: [27], title: 'Agency and membership permission overrides',
    purpose: 'Counts and (permission, effect) pairs of agency_permission_overrides, agency_user_permissions and membership_permission_overrides. The membership overrides are counted only: they are inactive (REV-080) and the toolkit never interprets or activates them.',
    expected: 'pairs with counts, no names', limits: '3 statements', requires: [],
    async run(ctx) {
      const a = await ctx.rows('agency_permission_overrides', ['agency_permission_overrides.permission', 'agency_permission_overrides.allow'], `SELECT permission, allow, count(*)::int AS n, count(DISTINCT "agencyId")::int AS agencies FROM agency_permission_overrides GROUP BY 1, 2 ORDER BY 1, 2`);
      const u = await ctx.rows('agency_user_permissions', ['agency_user_permissions.permission', 'agency_user_permissions.granted'], `SELECT permission, granted, count(*)::int AS n, count(DISTINCT "userId")::int AS users FROM agency_user_permissions GROUP BY 1, 2 ORDER BY 1, 2`);
      const m = await ctx.rows('membership_permission_overrides', ['membership_permission_overrides.id'], `SELECT count(*)::int AS n FROM membership_permission_overrides`);
      return {
        status: worstStatus([a, u, m]),
        out: {
          agencyPermissionOverrides: a.status === 'OK' ? a.rows : partSummary(a),
          agencyUserPermissions: u.status === 'OK' ? u.rows : partSummary(u),
          membershipPermissionOverrides: m.status === 'OK' ? { count: m.rows[0].n, interpretation: 'COUNTED_ONLY_INACTIVE_REV080' } : partSummary(m),
        },
      };
    },
  },
  {
    id: 'Q-29', items: [29], title: 'Administrator availability per active tenant',
    purpose: 'Per active tenant: administrators under (1) the CURRENT deployed semantics (baseline revision TenantMembersController.assertCanManage, as an approximation unless the operator confirms the deployed revision) and (2) the PROJECTED release D-01 semantics (System Admin role in that tenant AND tenants:manage-members effective there), at cutover with the observed grants and after the template CS-T1 grant. membership_permission_overrides are not read.',
    expected: 'per tenant (pseudonym): counts per semantics; tenants with 0 / 1', limits: '6 statements', requires: ['tenants.status', 'users.roleId', 'users.agencyId', 'users.status', 'users.deletedAt', 'agencies.tenantId', 'roles.name', 'roles.deletedAt', 'tenant_memberships.tenantId', 'tenant_memberships.userId', 'tenant_memberships.status', 'membership_roles.membershipId', 'membership_roles.roleId', 'role_permissions.roleId', 'permissions.name'],
    async run(ctx) { return adminAvailability(ctx, this.requires); },
  },
];

export const PACK_INDEX = Object.fromEntries(PACK.map((q) => [q.id, q]));

/** Run every pack entry (or the subset `only`); never throws for a query failure. */
export async function runPack(c, opts, { only = null, onProgress = () => {} } = {}) {
  const results = [];
  for (const q of PACK) {
    if (only && !only.includes(q.id)) continue;
    const ctx = context(c, opts);
    const t0 = Date.now();
    onProgress(q.id, 'start');
    let r;
    const missing = opts.schema.missing(q.requires ?? []);
    if (missing.length && !['Q-11'].includes(q.id)) r = { status: 'ABSENT_OBJECT', out: { missing } };
    else {
      try { r = await q.run(ctx); } catch (e) { const f = failureOf(e); r = { status: f.status, out: { failure: { status: f.status, ...(f.sqlstate ? { sqlstate: f.sqlstate } : {}), ...(f.code ? { code: f.code } : {}) } }, raw: { failure: scrub(`${e?.code ?? ''} ${e?.message ?? e}`, opts.secrets ?? []), stack: String(e?.stack ?? '').split('\n').slice(1, 4).join(' | ') } }; }
    }
    const status = r.status ?? 'OK';
    results.push({ id: q.id, items: q.items, title: q.title, status, ms: Date.now() - t0, parts: ctx.partLog.map((x) => ({ name: x.name, status: x.status, ...(x.missing ? { missing: x.missing } : {}), ...(x.sqlstate ? { sqlstate: x.sqlstate } : {}), ...(x.cause ? { cause: x.cause } : {}) })), out: r.out, raw: r.raw ?? null });
    onProgress(q.id, status);
  }
  return results;
}
