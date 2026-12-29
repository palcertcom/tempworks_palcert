'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC Package A — D-07 / REV-078: safe permission management.
//
// The ONLY code that registers permission definitions or initializes or
// changes the grants of global roles outside the Roles UI. Each operation is
// separate and has its own guard (doc 82):
//
//   P1 freshInstall      empty installation → catalog roles + approved
//                        defaults; refuses any installation that already has
//                        roles, grants or grant history.
//   P2 registerDefinitions  permission rows only; grants NOTHING (System
//                        Admin and Read Only included).
//   P3 initNewRoles      creates a catalog role that does not exist yet, with
//                        its approved defaults; never touches an existing role.
//   P4 reconcile         READ-ONLY report (READ ONLY transaction): current vs
//                        approved defaults, missing defaults split into
//                        recorded revocations and unknown history, extra grants
//                        split into recorded custom grants and unknown origin.
//                        It never restores or removes anything, and it does not
//                        treat a missing default as authorization to grant it.
//   P5 applyChangeSet    a reviewed, checksummed change set bound to one
//                        database; every entry names role id + name,
//                        permission, operation, expected previous state and
//                        target; applied in ONE transaction under the
//                        role-permission advisory lock, with history rows and
//                        one audit_logs row; stale or conflicting state, a
//                        repeated change set or an audit failure roll back
//                        everything. PD-REV082-01 (approved 2026-12-07): the
//                        complete change set is refused and rolled back if
//                        its FINAL state would leave a previously
//                        administered active company without an active
//                        administrator — evaluated in the same transaction,
//                        on the same connection, by the canonical invariant
//                        (src/tenants/tenant-admin-pg-guard.ts), which the
//                        caller must supply (administrationGuard).
//   P6                   history (role_permission_changes) written by every
//                        supported path, so a revocation or a custom grant is
//                        known and preserved; absence alone is never read as
//                        intent.
//
// Takes a connected `pg` Client (one connection: the transaction and the
// advisory lock are bound to it). Callers decide WHERE it may run: the CLI
// (scripts/permissions/permission-admin.mjs) is local-only; prisma/seed.ts
// uses P2 + P1/P3 only. There is no production mode.
// ─────────────────────────────────────────────────────────────────────────────
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const CATALOG_PATH = join(__dirname, 'permission-catalog.json');
/** Advisory-lock key shared with RolesService (src/roles/roles.service.ts). */
const ROLE_PERMISSION_LOCK_KEY = 'tempworks:role-permissions';
const CHANGE_SET_KIND = 'tempworks-permission-change-set';
const SOURCES = ['FRESH_INSTALL', 'ROLE_INIT', 'ROLE_CREATE', 'ROLES_UI', 'CHANGE_SET', 'ROLE_HARD_DELETE'];

class PermissionRefusal extends Error {
  constructor(code, detail = {}) { super(`${code}: ${JSON.stringify(detail).slice(0, 500)}`); this.code = code; this.detail = detail; }
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function loadCatalog(path = CATALOG_PATH) {
  const raw = readFileSync(path, 'utf8');
  const c = JSON.parse(raw);
  validateCatalog(c);
  return Object.assign(c, { sha256: sha256(canonical(c)) });
}
function validateCatalog(c) {
  if (c?.kind !== 'tempworks-permission-catalog' || !Array.isArray(c.permissions) || !Array.isArray(c.roles)) throw new PermissionRefusal('CATALOG_INVALID', { reason: 'shape' });
  const names = new Set();
  for (const p of c.permissions) {
    if (!/^[a-z-]+:[a-z-]+$/.test(p.name) || p.name !== `${p.module}:${p.action}`) throw new PermissionRefusal('CATALOG_INVALID', { permission: p.name });
    if (names.has(p.name)) throw new PermissionRefusal('CATALOG_INVALID', { duplicate: p.name });
    names.add(p.name);
  }
  for (const n of c.explicitOnly ?? []) if (!names.has(n)) throw new PermissionRefusal('CATALOG_INVALID', { explicitOnlyUnknown: n });
  const roleNames = new Set();
  for (const r of c.roles) {
    if (!r.name || roleNames.has(r.name)) throw new PermissionRefusal('CATALOG_INVALID', { role: r.name });
    roleNames.add(r.name);
    for (const n of r.permissions) {
      if (!names.has(n)) throw new PermissionRefusal('CATALOG_INVALID', { role: r.name, unknownPermission: n });
      if ((c.explicitOnly ?? []).includes(n)) throw new PermissionRefusal('CATALOG_INVALID', { role: r.name, explicitOnlyInDefaults: n });
    }
    if (new Set(r.permissions).size !== r.permissions.length) throw new PermissionRefusal('CATALOG_INVALID', { role: r.name, duplicateGrant: true });
  }
  // Phase 7A-RBAC (R-11, approved 2026-12-06): Read Only defaults are an
  // explicit, reviewed allowlist of business-module :read permissions — never
  // "every :read". A permission added to the catalog later reaches Read Only
  // only by a reviewed edit of BOTH the allowlist and the role. Finance, audit
  // logs, user / role administration, settings, the recycle bin and tenant
  // administration are never in it.
  const allow = c.readOnlyAllowlist;
  const ro = c.roles.find((r) => r.name === 'Read Only');
  if (ro) {
    if (!Array.isArray(allow)) throw new PermissionRefusal('CATALOG_INVALID', { readOnlyAllowlist: 'missing' });
    for (const n of allow) {
      if (!names.has(n) || !n.endsWith(':read')) throw new PermissionRefusal('CATALOG_INVALID', { readOnlyAllowlist: n });
      if (READ_ONLY_EXCLUDED_MODULES.includes(n.split(':')[0])) throw new PermissionRefusal('CATALOG_INVALID', { readOnlyAllowlistExcluded: n });
    }
    const a = [...allow].sort().join(','), g = [...ro.permissions].sort().join(',');
    if (a !== g) throw new PermissionRefusal('CATALOG_INVALID', { role: 'Read Only', notAllowlist: true });
  }
}
/** R-11: modules whose permissions never become Read Only defaults. */
const READ_ONLY_EXCLUDED_MODULES = ['finance', 'logs', 'users', 'roles', 'settings', 'recycle-bin', 'tenants', 'company-profiles'];

// ── transaction helpers ──────────────────────────────────────────────────────
async function inTx(c, fn, { readOnly = false } = {}) {
  await c.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
  try {
    const r = await fn();
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  }
}
async function lockRolePermissions(c) {
  await c.query(`SET LOCAL lock_timeout = '15s'`);
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [ROLE_PERMISSION_LOCK_KEY]);
}
async function historyTableExists(c) {
  return (await c.query(`SELECT 1 FROM pg_class WHERE relname = 'role_permission_changes' AND relkind = 'r' AND relnamespace = current_schema()::regnamespace`)).rowCount > 0;
}
async function requireHistory(c) {
  if (!(await historyTableExists(c))) throw new PermissionRefusal('HISTORY_TABLE_MISSING', { hint: 'apply release migration saas_p7a_rbac_1_role_permission_history first' });
}
async function targetIdentity(c) {
  const r = (await c.query(`SELECT current_database() AS database, (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS "databaseOid"`)).rows[0];
  return { database: r.database, databaseOid: r.databaseOid };
}
// These timestamp-without-zone columns are read as UTC by Prisma. Use the
// database clock after taking the lock, independent of the CLI session zone.
async function insertHistory(c, rows) {
  for (const h of rows) {
    await c.query(
      `INSERT INTO "role_permission_changes" ("id","roleId","roleName","permissionId","permissionName","operation","previousState","newState","source","actorId","approvalRef","changeSetId","changeSetChecksum","releaseSha","scope","createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'GLOBAL_ROLE',statement_timestamp() AT TIME ZONE 'UTC')`,
      [randomUUID(), h.roleId, h.roleName, h.permissionId, h.permissionName, h.operation,
        h.operation === 'GRANT' ? 'ABSENT' : 'GRANTED', h.operation === 'GRANT' ? 'GRANTED' : 'ABSENT',
        h.source, h.actorId ?? null, h.approvalRef ?? null, h.changeSetId ?? null, h.changeSetChecksum ?? null, h.releaseSha ?? null]);
  }
}
async function insertAudit(c, row, hooks) {
  let a = { id: randomUUID(), userId: null, action: row.action, entity: row.entity, entityId: row.entityId, changes: row.changes };
  if (hooks?.auditRow) a = hooks.auditRow(a); // test-only fault injection (A7 test 11)
  await c.query(`INSERT INTO "audit_logs" ("id","userId","action","entity","entityId","changes","createdAt") VALUES ($1,$2,$3,$4,$5,$6::jsonb,statement_timestamp() AT TIME ZONE 'UTC')`,
    [a.id, a.userId ?? null, a.action, a.entity, a.entityId, JSON.stringify(a.changes)]);
}
async function permissionIds(c) {
  return new Map((await c.query(`SELECT id, name FROM "permissions"`)).rows.map((r) => [r.name, r.id]));
}
async function grantsOf(c, roleIds) {
  const r = await c.query(`SELECT rp."roleId", p.name FROM "role_permissions" rp JOIN "permissions" p ON p.id = rp."permissionId" WHERE rp."roleId" = ANY($1::text[])`, [roleIds]);
  const m = new Map(roleIds.map((id) => [id, new Set()]));
  for (const x of r.rows) m.get(x.roleId).add(x.name);
  return m;
}
/** sha256 over the sorted "roleId␟permission" pairs of the given roles. */
function fingerprintOf(grantMap) {
  const lines = [];
  for (const [roleId, set] of [...grantMap.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) for (const n of [...set].sort()) lines.push(`${roleId}\u001f${n}`);
  return sha256(lines.join('\n'));
}
async function grantSetHash(c) {
  const r = await c.query(`SELECT rp."roleId" || chr(31) || p.name AS k FROM "role_permissions" rp JOIN "permissions" p ON p.id = rp."permissionId" ORDER BY 1`);
  return sha256(r.rows.map((x) => x.k).join('\n'));
}

// ── P2 permission-definition registration ────────────────────────────────────
async function registerInTx(c, catalog) {
  const existing = new Map((await c.query(`SELECT name, module, action FROM "permissions"`)).rows.map((r) => [r.name, r]));
  const registered = []; const mismatched = [];
  for (const p of catalog.permissions) {
    const e = existing.get(p.name);
    if (!e) {
      await c.query(`INSERT INTO "permissions" ("id","name","module","action") VALUES ($1,$2,$3,$4) ON CONFLICT ("name") DO NOTHING`, [randomUUID(), p.name, p.module, p.action]);
      registered.push(p.name);
    } else if (e.module !== p.module || e.action !== p.action) mismatched.push({ name: p.name, found: { module: e.module, action: e.action } });
  }
  const catalogNames = new Set(catalog.permissions.map((p) => p.name));
  return { registered, alreadyRegistered: catalog.permissions.length - registered.length, definitionMismatches: mismatched, definitionsOutsideCatalog: [...existing.keys()].filter((n) => !catalogNames.has(n)).sort() };
}
/** P2: idempotent; creates permission rows only; grants nothing. */
async function registerDefinitions(c, { catalog = loadCatalog() } = {}) {
  return inTx(c, async () => {
    const before = await grantSetHash(c);
    const r = await registerInTx(c, catalog);
    const after = await grantSetHash(c);
    if (before !== after) throw new PermissionRefusal('INVARIANT_GRANTS_CHANGED', { operation: 'P2' });
    return { operation: 'P2_REGISTER_DEFINITIONS', ...r, grantSetSha256: after };
  });
}

// ── P1 fresh installation ────────────────────────────────────────────────────
async function installationState(c) {
  const n = async (sql) => (await c.query(sql)).rows[0].n;
  return {
    roles: await n(`SELECT count(*)::int n FROM "roles"`),
    grants: await n(`SELECT count(*)::int n FROM "role_permissions"`),
    history: (await historyTableExists(c)) ? await n(`SELECT count(*)::int n FROM "role_permission_changes"`) : null,
  };
}
async function createRoleWithDefaults(c, role, pIds, source, ctx) {
  const id = randomUUID();
  await c.query(`INSERT INTO "roles" ("id","name","description","isSystem","updatedAt") VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP)`, [id, role.name, role.description ?? null, !!role.isSystem]);
  const hist = [];
  for (const n of role.permissions) {
    const pid = pIds.get(n);
    if (!pid) throw new PermissionRefusal('PERMISSION_NOT_REGISTERED', { role: role.name, permission: n });
    await c.query(`INSERT INTO "role_permissions" ("roleId","permissionId") VALUES ($1,$2)`, [id, pid]);
    hist.push({ roleId: id, roleName: role.name, permissionId: pid, permissionName: n, operation: 'GRANT', source, actorId: ctx.actorId, releaseSha: ctx.releaseSha });
  }
  await insertHistory(c, hist);
  return { id, name: role.name, granted: role.permissions.length };
}
/** P1: only on an installation with no roles, no grants and no history. */
async function freshInstall(c, { catalog = loadCatalog(), actorId = null, releaseSha = null } = {}) {
  await requireHistory(c);
  return inTx(c, async () => {
    await lockRolePermissions(c);
    const st = await installationState(c);
    if (st.roles || st.grants || st.history) throw new PermissionRefusal('FRESH_INSTALL_REFUSED', { reason: 'existing installation', ...st });
    const reg = await registerInTx(c, catalog);
    const pIds = await permissionIds(c);
    const roles = [];
    for (const r of catalog.roles) roles.push(await createRoleWithDefaults(c, r, pIds, 'FRESH_INSTALL', { actorId, releaseSha }));
    await insertAudit(c, { action: 'PERMISSIONS_FRESH_INSTALL', entity: 'RolePermission', entityId: `catalog:${catalog.sha256.slice(0, 16)}`, changes: { catalogSha256: catalog.sha256, matrix: catalog.matrix, roles: roles.map((r) => ({ name: r.name, granted: r.granted })) } });
    return { operation: 'P1_FRESH_INSTALL', catalogSha256: catalog.sha256, matrix: catalog.matrix, registered: reg.registered.length, definitionsOutsideCatalog: reg.definitionsOutsideCatalog, roles, grantSetSha256: await grantSetHash(c) };
  });
}

// ── P3 new-role initialization ───────────────────────────────────────────────
/** P3: creates absent catalog roles only (by name, soft-deleted rows count as present). */
async function initNewRoles(c, { catalog = loadCatalog(), roles = null, actorId = null, releaseSha = null } = {}) {
  await requireHistory(c);
  return inTx(c, async () => {
    await lockRolePermissions(c);
    const pIds = await permissionIds(c);
    const existing = new Map((await c.query(`SELECT name, id, "deletedAt" IS NOT NULL AS deleted FROM "roles"`)).rows.map((r) => [r.name, r]));
    const created = []; const untouched = [];
    for (const r of catalog.roles) {
      if (roles && !roles.includes(r.name)) continue;
      const e = existing.get(r.name);
      if (e) { untouched.push({ name: r.name, id: e.id, deleted: e.deleted }); continue; }
      created.push(await createRoleWithDefaults(c, r, pIds, 'ROLE_INIT', { actorId, releaseSha }));
    }
    if (created.length) await insertAudit(c, { action: 'PERMISSIONS_ROLE_INIT', entity: 'Role', entityId: `catalog:${catalog.sha256.slice(0, 16)}`, changes: { catalogSha256: catalog.sha256, created: created.map((r) => ({ name: r.name, granted: r.granted })) } });
    return { operation: 'P3_INIT_NEW_ROLES', created, untouched };
  });
}

// ── P4 reconciliation (read-only) ────────────────────────────────────────────
async function reconcile(c, { catalog = loadCatalog() } = {}) {
  return inTx(c, async () => {
    const hasHistory = await historyTableExists(c);
    const roles = (await c.query(`SELECT id, name, "isSystem", "deletedAt" IS NOT NULL AS deleted FROM "roles" ORDER BY name`)).rows;
    const byName = new Map(roles.map((r) => [r.name, r]));
    const grants = await grantsOf(c, roles.map((r) => r.id));
    const latest = new Map();
    if (hasHistory) {
      const h = await c.query(`SELECT DISTINCT ON ("roleId", "permissionName") "roleId", "permissionName", "operation", "source", "approvalRef", "changeSetId", "createdAt" FROM "role_permission_changes" ORDER BY "roleId", "permissionName", "createdAt" DESC, "id" DESC`);
      for (const x of h.rows) latest.set(`${x.roleId}\u001f${x.permissionName}`, x);
    }
    const holders = new Map((await c.query(`SELECT r.id, (SELECT count(*)::int FROM "users" u WHERE u."roleId" = r.id AND u."deletedAt" IS NULL) AS users,
                                                   (SELECT count(*)::int FROM "membership_roles" mr WHERE mr."roleId" = r.id) AS memberships FROM "roles" r`)).rows.map((x) => [x.id, x]));
    const registered = new Set((await c.query(`SELECT name FROM "permissions"`)).rows.map((r) => r.name));
    const out = { operation: 'P4_RECONCILE', readOnly: true, catalogSha256: catalog.sha256, matrix: catalog.matrix, historyAvailable: hasHistory, target: await targetIdentity(c), roles: [], customRoles: [], definitions: {} };
    for (const def of catalog.roles) {
      const r = byName.get(def.name);
      if (!r) { out.roles.push({ name: def.name, status: 'ABSENT', note: 'P3 may create it; nothing else will' }); continue; }
      const cur = grants.get(r.id); const dflt = new Set(def.permissions);
      const missing = def.permissions.filter((n) => !cur.has(n)).sort();
      const extra = [...cur].filter((n) => !dflt.has(n)).sort();
      const why = (n) => latest.get(`${r.id}\u001f${n}`);
      const recordedRevocations = missing.filter((n) => why(n)?.operation === 'REVOKE').map((n) => ({ permission: n, source: why(n).source, changeSetId: why(n).changeSetId ?? undefined, at: why(n).createdAt }));
      const missingUnknown = missing.filter((n) => why(n)?.operation !== 'REVOKE');
      const recordedCustom = extra.filter((n) => why(n)?.operation === 'GRANT').map((n) => ({ permission: n, source: why(n).source, changeSetId: why(n).changeSetId ?? undefined, at: why(n).createdAt }));
      const extraUnknown = extra.filter((n) => why(n)?.operation !== 'GRANT');
      const h = holders.get(r.id);
      out.roles.push({
        name: def.name, id: r.id, status: r.deleted ? 'SOFT_DELETED' : (missing.length || extra.length ? 'DIFFERS' : 'MATCHES'),
        holders: { users: h.users, memberships: h.memberships },
        current: [...cur].sort(), approvedDefaults: [...def.permissions].sort(),
        missingDefaults: { recordedRevocation: recordedRevocations, unknownHistory: missingUnknown },
        extraGrants: { recordedCustomGrant: recordedCustom, unknownOrigin: extraUnknown },
        explicitOnlyHeld: [...cur].filter((n) => (catalog.explicitOnly ?? []).includes(n)).sort(),
        // Candidates only: P4 applies nothing. Each needs an approved change set (P5).
        candidateEntries: [
          ...missingUnknown.map((n) => ({ operation: 'GRANT', permission: n, category: 'MISSING_DEFAULT_UNKNOWN_HISTORY', requiresApproval: true })),
          ...recordedRevocations.map((x) => ({ operation: 'GRANT', permission: x.permission, category: 'MISSING_DEFAULT_RECORDED_REVOCATION', requiresApproval: true, note: 'restoring overrides a recorded revocation' })),
          ...extraUnknown.map((n) => ({ operation: 'REVOKE', permission: n, category: 'EXTRA_GRANT_UNKNOWN_ORIGIN', requiresApproval: true })),
          ...recordedCustom.map((x) => ({ operation: 'REVOKE', permission: x.permission, category: 'EXTRA_GRANT_RECORDED_CUSTOM', requiresApproval: true, note: 'removing overrides a recorded custom grant' })),
        ],
        grantFingerprint: fingerprintOf(new Map([[r.id, cur]])),
      });
    }
    const catalogRoleNames = new Set(catalog.roles.map((r) => r.name));
    for (const r of roles) if (!catalogRoleNames.has(r.name)) out.customRoles.push({ name: r.name, id: r.id, isSystem: r.isSystem, deleted: r.deleted, grants: grants.get(r.id).size, note: 'not in the catalog: reported, never changed' });
    out.definitions = {
      notRegistered: catalog.permissions.map((p) => p.name).filter((n) => !registered.has(n)),
      outsideCatalog: [...registered].filter((n) => !catalog.permissions.some((p) => p.name === n)).sort(),
    };
    out.proposedChanges = 'NONE_AUTOMATIC: reconciliation never grants or revokes; candidateEntries need an approved change set (P5)';
    out.summary = {
      roles: out.roles.length, matching: out.roles.filter((r) => r.status === 'MATCHES').length,
      missingUnknownHistory: out.roles.reduce((s, r) => s + (r.missingDefaults?.unknownHistory.length ?? 0), 0),
      recordedRevocations: out.roles.reduce((s, r) => s + (r.missingDefaults?.recordedRevocation.length ?? 0), 0),
      extraUnknownOrigin: out.roles.reduce((s, r) => s + (r.extraGrants?.unknownOrigin.length ?? 0), 0),
      recordedCustomGrants: out.roles.reduce((s, r) => s + (r.extraGrants?.recordedCustomGrant.length ?? 0), 0),
    };
    out.grantSetSha256 = await grantSetHash(c);
    return out;
  }, { readOnly: true });
}

// ── P5 explicit, approved change sets ────────────────────────────────────────
function changeSetChecksum(cs) {
  const { checksum: _ignored, ...body } = cs;
  return sha256(canonical(body));
}
function validateChangeSet(cs) {
  const bad = (reason, extra = {}) => { throw new PermissionRefusal('CHANGE_SET_INVALID', { reason, ...extra }); };
  if (cs?.kind !== CHANGE_SET_KIND || cs.version !== 1) bad('kind/version');
  if (typeof cs.id !== 'string' || !/^[A-Za-z0-9._-]{3,120}$/.test(cs.id)) bad('id');
  if (typeof cs.approvalRef !== 'string' || !cs.approvalRef.trim() || cs.approvalRef.length > 200) bad('approvalRef');
  if (!/^[0-9a-f]{40}$/.test(cs.releaseSha ?? '')) bad('releaseSha');
  if (!cs.target || typeof cs.target.database !== 'string' || typeof cs.target.databaseOid !== 'string' || !/^[0-9a-f]{64}$/.test(cs.target.grantFingerprint ?? '')) bad('target');
  if (!Array.isArray(cs.entries) || cs.entries.length === 0 || cs.entries.length > 2000) bad('entries');
  const seen = new Set();
  for (const [i, e] of cs.entries.entries()) {
    if (typeof e?.role?.id !== 'string' || typeof e.role.name !== 'string' || typeof e?.permission?.name !== 'string') bad('entry identity', { entry: i });
    if (!['GRANT', 'REVOKE'].includes(e.operation)) bad('entry operation', { entry: i });
    const expPrev = e.operation === 'GRANT' ? 'ABSENT' : 'GRANTED'; const expTgt = e.operation === 'GRANT' ? 'GRANTED' : 'ABSENT';
    if (e.expectedPrevious !== expPrev || e.target !== expTgt) bad('entry states inconsistent with operation', { entry: i });
    const k = `${e.role.id}\u001f${e.permission.name}`;
    if (seen.has(k)) bad('duplicate entry', { entry: i });
    seen.add(k);
  }
}
/**
 * Draft a change set from explicit entries, bound to the CURRENT state of the
 * connected database (identity + fingerprint of the affected roles). Nothing
 * is written to the database.
 */
async function draftChangeSet(c, { id, approvalRef, releaseSha, entries, description = undefined }) {
  return inTx(c, async () => {
    const roles = (await c.query(`SELECT id, name FROM "roles" WHERE "deletedAt" IS NULL`)).rows;
    const byName = new Map(roles.map((r) => [r.name, r]));
    const resolved = entries.map((e) => {
      const r = e.role.id ? roles.find((x) => x.id === e.role.id) : byName.get(e.role.name);
      if (!r) throw new PermissionRefusal('ROLE_NOT_FOUND', { role: e.role });
      return { role: { id: r.id, name: r.name }, permission: { name: e.permission.name }, operation: e.operation, expectedPrevious: e.operation === 'GRANT' ? 'ABSENT' : 'GRANTED', target: e.operation === 'GRANT' ? 'GRANTED' : 'ABSENT' };
    });
    const roleIds = [...new Set(resolved.map((e) => e.role.id))].sort();
    const cs = { kind: CHANGE_SET_KIND, version: 1, id, description, approvalRef, releaseSha, target: { ...(await targetIdentity(c)), roleIds, grantFingerprint: fingerprintOf(await grantsOf(c, roleIds)) }, entries: resolved };
    if (cs.description === undefined) delete cs.description;
    validateChangeSet(cs);
    cs.checksum = changeSetChecksum(cs);
    return cs;
  }, { readOnly: true });
}
/**
 * P5: apply ONE reviewed change set atomically. `checksum` must be the
 * reviewer-confirmed checksum; `releaseSha` the checked-out release.
 */
async function applyChangeSet(c, { changeSet, checksum, releaseSha, actorId = null, testHooks = null, administrationGuard = null }) {
  if (!changeSet) throw new PermissionRefusal('CHANGE_SET_REQUIRED');
  // PD-REV082-01: no change set is applied without the last-administrator
  // guard (fail closed; a valid checksum, approval reference, release SHA or
  // fingerprint does not replace it).
  if (typeof administrationGuard !== 'function') throw new PermissionRefusal('ADMINISTRATION_GUARD_REQUIRED', { decision: 'PD-REV082-01' });
  validateChangeSet(changeSet);
  const sum = changeSetChecksum(changeSet);
  if (!checksum || checksum !== sum || (changeSet.checksum && changeSet.checksum !== sum)) throw new PermissionRefusal('CHANGE_SET_CHECKSUM_MISMATCH', { expected: checksum ?? null, computed: sum });
  if (releaseSha !== changeSet.releaseSha) throw new PermissionRefusal('RELEASE_SHA_MISMATCH', { changeSet: changeSet.releaseSha, release: releaseSha ?? null });
  await requireHistory(c);
  return inTx(c, async () => {
    await lockRolePermissions(c);
    const tgt = await targetIdentity(c);
    if (tgt.database !== changeSet.target.database || tgt.databaseOid !== changeSet.target.databaseOid) throw new PermissionRefusal('TARGET_MISMATCH', { changeSet: { database: changeSet.target.database, databaseOid: changeSet.target.databaseOid }, connected: tgt });
    const prior = await c.query(`SELECT count(*)::int n FROM "role_permission_changes" WHERE "changeSetId" = $1`, [changeSet.id]);
    if (prior.rows[0].n) throw new PermissionRefusal('CHANGE_SET_ALREADY_APPLIED', { id: changeSet.id });
    const roleIds = [...new Set(changeSet.entries.map((e) => e.role.id))].sort();
    if (JSON.stringify(roleIds) !== JSON.stringify([...(changeSet.target.roleIds ?? roleIds)].sort())) throw new PermissionRefusal('CHANGE_SET_INVALID', { reason: 'target.roleIds differ from the entries' });
    const roles = new Map((await c.query(`SELECT id, name, "deletedAt" IS NOT NULL AS deleted FROM "roles" WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`, [roleIds])).rows.map((r) => [r.id, r]));
    for (const e of changeSet.entries) {
      const r = roles.get(e.role.id);
      if (!r) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'role not found', role: e.role });
      if (r.name !== e.role.name) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'role identity differs', role: e.role, found: r.name });
      if (r.deleted) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'role is deleted', role: e.role });
    }
    const before = await grantsOf(c, roleIds);
    const fp = fingerprintOf(before);
    if (fp !== changeSet.target.grantFingerprint) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'the affected roles changed since the change set was reviewed', expected: changeSet.target.grantFingerprint, found: fp });
    const pIds = await permissionIds(c);
    const hist = [];
    const applyEntries = async () => {
      for (const [i, e] of changeSet.entries.entries()) {
        const pid = pIds.get(e.permission.name);
        if (!pid) throw new PermissionRefusal('PERMISSION_NOT_REGISTERED', { entry: i, permission: e.permission.name });
        const held = before.get(e.role.id).has(e.permission.name);
        if ((held ? 'GRANTED' : 'ABSENT') !== e.expectedPrevious) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'expected previous state differs', entry: i });
        if (e.operation === 'GRANT') await c.query(`INSERT INTO "role_permissions" ("roleId","permissionId") VALUES ($1,$2)`, [e.role.id, pid]);
        else {
          const d = await c.query(`DELETE FROM "role_permissions" WHERE "roleId" = $1 AND "permissionId" = $2`, [e.role.id, pid]);
          if (d.rowCount !== 1) throw new PermissionRefusal('STALE_CHANGE_SET', { reason: 'grant vanished', entry: i });
        }
        hist.push({ roleId: e.role.id, roleName: e.role.name, permissionId: pid, permissionName: e.permission.name, operation: e.operation, source: 'CHANGE_SET', actorId, approvalRef: changeSet.approvalRef, changeSetId: changeSet.id, changeSetChecksum: sum, releaseSha });
        if (testHooks?.afterEntry) await testHooks.afterEntry(i, c); // test-only fault injection (A7 test 10)
      }
    };
    // PD-REV082-01: the complete change set runs inside the guard; the
    // invariant is judged on its final state, before history, audit and
    // commit. A refusal rolls back every entry and writes no history (so the
    // change set is not recorded as applied and stays eligible after an
    // approved correction).
    let administrationImpact = null;
    try {
      administrationImpact = (await administrationGuard(c, changeSet.entries, applyEntries)).impact;
    } catch (e) {
      if (e?.code === 'TENANT.LAST_ADMINISTRATOR' && e.impact) {
        throw new PermissionRefusal('TENANT_LAST_ADMINISTRATOR', { decision: 'PD-REV082-01', changeSetId: changeSet.id, tenantsLeftWithoutAdministrator: e.impact.tenantsLeftWithoutAdministrator, existingDeficiency: e.impact.existingDeficiency });
      }
      throw e;
    }
    await insertHistory(c, hist);
    await insertAudit(c, { action: 'PERMISSIONS_CHANGE_SET_APPLIED', entity: 'RolePermission', entityId: changeSet.id, changes: { changeSetId: changeSet.id, checksum: sum, approvalRef: changeSet.approvalRef, releaseSha, entries: changeSet.entries.map((e) => ({ role: e.role.name, permission: e.permission.name, operation: e.operation })), ...(administrationImpact ? { administrationImpact } : {}) } }, testHooks);
    const after = await grantsOf(c, roleIds);
    return { operation: 'P5_APPLY_CHANGE_SET', id: changeSet.id, checksum: sum, applied: hist.length, administrationImpact, before: Object.fromEntries([...before].map(([k, v]) => [k, [...v].sort()])), after: Object.fromEntries([...after].map(([k, v]) => [k, [...v].sort()])), grantSetSha256: await grantSetHash(c) };
  });
}

module.exports = {
  CATALOG_PATH, ROLE_PERMISSION_LOCK_KEY, CHANGE_SET_KIND, SOURCES, PermissionRefusal,
  loadCatalog, validateCatalog, canonical, sha256,
  registerDefinitions, freshInstall, initNewRoles, reconcile, draftChangeSet, applyChangeSet,
  changeSetChecksum, validateChangeSet, grantSetHash, installationState,
};
