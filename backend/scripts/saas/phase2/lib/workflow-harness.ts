/**
 * Phase 1.3 REV-043 — principal frames and fixture setup for the legacy workflow / pipeline
 * DB harnesses.
 *
 * Since Phase 1.2 (Package B, `28` §2) the workflow services take their scope
 * from the WorkflowAccessPolicy: the active pilot scope, else the request
 * principal captured by `WorkflowPrincipalInterceptor`. A call with no
 * principal fails closed (BD-05). The harnesses therefore run the "pilot off"
 * paths inside the SAME interceptor the HTTP controllers use, with the
 * principal the auth layer would produce:
 *
 *   - a tenant principal: the session tenant is server-authoritative (BD-05);
 *   - a platform principal: authority ONLY from a `platform_admins` row
 *     (BD-01) — never from a role name.
 *
 * Nothing here changes product code; it only builds the request frame.
 */
import { Client } from 'pg';
import { defer, lastValueFrom } from 'rxjs';
import { WorkflowPrincipalInterceptor } from '../../../../src/pipeline/workflow-access.policy';

export interface HarnessPrincipal {
  id: string | null;
  tenantId: string | null;
  agencyIsSystem: boolean;
  platformLevel?: string | null;
}

function pg(url: string): Client {
  return new Client({ connectionString: url, ssl: /127\.0\.0\.1|localhost/.test(url) ? false : { rejectUnauthorized: false } });
}

/** Runs `fn` inside the principal frame `WorkflowPrincipalInterceptor` gives a workflow route handler. */
export function asWorkflowPrincipal<T>(user: HarnessPrincipal, fn: () => Promise<T>): Promise<T> {
  const ctx: any = { switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  const next: any = { handle: () => defer(fn) };
  return lastValueFrom(new WorkflowPrincipalInterceptor().intercept(ctx, next)) as Promise<T>;
}

/**
 * A non-platform principal working in `tenantId` (BD-05: the session tenant).
 * Uses a real user of the tenant when one exists (home agency in the tenant
 * and no PlatformAdmin row); the policy reads only the session tenant.
 */
export async function tenantPrincipal(url: string, tenantId: string): Promise<HarnessPrincipal> {
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN agencies a ON a.id = u."agencyId"
        WHERE a."tenantId" = $1 AND u."deletedAt" IS NULL
          AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p."userId" = u.id)
        ORDER BY u.email LIMIT 1`, [tenantId]);
    return { id: r.rows[0]?.id ?? null, tenantId, agencyIsSystem: false };
  } finally { await c.end(); }
}

/**
 * A platform principal (BD-01): platform authority comes only from a
 * `platform_admins` row (the highest level available), no session tenant
 * ("All Tenants", BD-05). Throws when the fixture has no PlatformAdmin row.
 */
export async function platformPrincipal(url: string): Promise<HarnessPrincipal> {
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ userId: string; level: string }>(
      `SELECT p."userId", p.level::text AS level FROM platform_admins p
         JOIN users u ON u.id = p."userId" AND u."deletedAt" IS NULL
        ORDER BY CASE p.level::text WHEN 'SUPER' THEN 0 WHEN 'OPERATOR' THEN 1 ELSE 2 END LIMIT 1`);
    if (!r.rows[0]) throw new Error('fixture has no platform_admins row (needed for a BD-01 platform principal)');
    return { id: r.rows[0].userId, tenantId: null, agencyIsSystem: true, platformLevel: r.rows[0].level };
  } finally { await c.end(); }
}

/**
 * The effective tenant of candidate assignments as the policy attributes it
 * (`28` §2): the assignment's own stamp, else its candidate's (own stamp, else
 * agency), else its workflow's. Returns id → { stamp, effective }.
 */
export async function candidateAssignmentTenants(url: string, ids: string[]): Promise<Map<string, { stamp: string | null; effective: string | null }>> {
  const out = new Map<string, { stamp: string | null; effective: string | null }>();
  if (!ids.length) return out;
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ id: string; stamp: string | null; effective: string | null }>(
      `SELECT a.id, a."tenantId" AS stamp,
              COALESCE(a."tenantId", ap."tenantId", ag."tenantId", w."tenantId") AS effective
         FROM candidate_workflow_assignments a
         JOIN applicants ap ON ap.id = a."candidateId"
         LEFT JOIN agencies ag ON ag.id = ap."agencyId"
         JOIN workflows w ON w.id = a."workflowId"
        WHERE a.id = ANY($1::text[])`, [ids]);
    for (const row of r.rows) out.set(row.id, { stamp: row.stamp, effective: row.effective });
    return out;
  } finally { await c.end(); }
}

// ── Legacy `/workflow` module harnesses (Phase 2.26 / 2.27) ────────────────

/** The two fixture tenants the Phase 2.26 / 2.27 harnesses hard-code (employees, permits, visas). */
export const LEGACY_WF_TENANT_A = '11111111-1111-1111-1111-111111111111';
export const LEGACY_WF_TENANT_B = '22222222-2222-2222-2222-222222222222';

const LEGACY_WF_FIXTURES = [
  'phase2171-finance-seed.sql',   // tenants A/B, agencies, employees eeeeeeea / eeeeeeeb
  'phase220-documents-seed.sql',  // system user 00000000-…-us01 (the harnesses' actor)
  'phase226-workflow-seed.sql',   // stage templates st01-st03, employee stages, permits, visas
];

/**
 * Phase 1.3 REV-043 (fixture error): the Phase 2.26 / 2.27 harnesses
 * hard-code the ids of the Phase 2.17.1 / 2.20 / 2.26 fixture extensions but
 * never applied them, so on a freshly seeded database they aborted in setup
 * (WORKFLOW.STAGE_NOT_FOUND / EMPLOYEE.NOT_FOUND — the same as the Phase 1.0
 * baseline). This applies those extensions (idempotent: ON CONFLICT DO
 * NOTHING) and returns the fixture tenants the hard-coded ids belong to,
 * instead of "the first two tenants by name", which on a seeded database are
 * unrelated tenants. Nothing that is asserted changes.
 */
export async function setupLegacyWorkflowFixture(url: string): Promise<{ tA: string; tB: string }> {
  const { promises: fsp } = await import('fs');
  const path = await import('path');
  const c = pg(url); await c.connect();
  try {
    for (const f of LEGACY_WF_FIXTURES) {
      await c.query(await fsp.readFile(path.resolve(__dirname, '..', '__fixture__', f), 'utf8'));
    }
    const r = await c.query<{ id: string }>(
      `SELECT t.id FROM tenants t WHERE t.id = ANY($1::text[])
          AND EXISTS (SELECT 1 FROM employees e WHERE e."tenantId" = t.id::text) ORDER BY t.id`,
      [[LEGACY_WF_TENANT_A, LEGACY_WF_TENANT_B]]);
    if (r.rows.length !== 2) throw new Error('legacy workflow fixture tenants A/B with employees not found after setup');
    return { tA: LEGACY_WF_TENANT_A, tB: LEGACY_WF_TENANT_B };
  } finally { await c.end(); }
}

// ── Phase 2 Package E (legacy harness): request principals for the attendance,
//    audit-log and notifications DB harnesses ─────────────────────────────────
//
// The attendance mutation gate (SEC-10), the audit-log reads (SEC-30) and the
// tenant audit HTTP controller take the request principal JwtStrategy
// produces, not an ALS frame alone. These helpers build that principal from
// the fixture, with the same rules as `tenantPrincipal` / `platformPrincipal`
// above:
//   - tenant principal: a non-platform user whose session tenant is its home
//     tenant (BD-05); `role` is the role held there; `agencyIsSystem` false;
//   - platform principal: authority ONLY from a `platform_admins` row (BD-01);
//     `agencyIsSystem` true; no selected tenant unless one is passed.
// Nothing here changes product code.

/** The request principal shape JwtStrategy.validate() returns (fields the services read). */
export interface RequestPrincipal extends HarnessPrincipal {
  email: string | null;
  role: string;
  roleId: string | null;
  roleSource: 'home' | 'platform' | 'unscoped';
  agencyId: string | null;
  platformLevel: string | null;
  /** True when no real user matched and the principal was synthesised (see tenantRequestPrincipal). */
  synthetic?: boolean;
}

/**
 * A non-platform principal of `tenantId` (session tenant = home tenant, BD-05).
 * Picks a real ACTIVE user of the tenant (optionally with `roleName` and / or in
 * `agencyId`), ordered by email so the choice is deterministic. When the
 * fixture has no such user (e.g. an agency without users) and `agencyId` is
 * given, it returns the principal the auth layer would produce for a member
 * of that agency (`id: null`, `synthetic: true`), like `tenantPrincipal`.
 */
export async function tenantRequestPrincipal(
  url: string,
  tenantId: string,
  opts: { roleName?: string; agencyId?: string } = {},
): Promise<RequestPrincipal> {
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ id: string; email: string; agencyId: string; roleId: string | null; roleName: string | null }>(
      `SELECT u.id, u.email, u."agencyId", r.id AS "roleId", r.name AS "roleName"
         FROM users u JOIN agencies a ON a.id = u."agencyId" LEFT JOIN roles r ON r.id = u."roleId"
        WHERE a."tenantId" = $1 AND u."deletedAt" IS NULL AND u.status = 'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p."userId" = u.id)
          AND ($2::text IS NULL OR r.name = $2::text)
          AND ($3::text IS NULL OR u."agencyId" = $3::text)
        ORDER BY u.email LIMIT 1`, [tenantId, opts.roleName ?? null, opts.agencyId ?? null]);
    const u = r.rows[0];
    if (u) {
      return { id: u.id, email: u.email, role: u.roleName ?? '', roleId: u.roleId, roleSource: 'home',
        agencyId: u.agencyId, agencyIsSystem: false, platformLevel: null, tenantId };
    }
    if (!opts.agencyId) throw new Error(`fixture has no ACTIVE non-platform user in tenant ${tenantId}${opts.roleName ? ` with role ${opts.roleName}` : ''}`);
    return { id: null, email: null, role: opts.roleName ?? '', roleId: null, roleSource: 'home',
      agencyId: opts.agencyId, agencyIsSystem: false, platformLevel: null, tenantId, synthetic: true };
  } finally { await c.end(); }
}

/**
 * A platform principal (BD-01: a `platform_admins` row, highest level first,
 * then by email), with no selected tenant ("All Tenants") unless `tenantId`
 * is given. `role` is the user's own role, as JwtStrategy reports it for an
 * unscoped / platform session.
 */
export async function platformRequestPrincipal(url: string, tenantId: string | null = null): Promise<RequestPrincipal> {
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ id: string; email: string; agencyId: string | null; level: string; roleId: string | null; roleName: string | null }>(
      `SELECT u.id, u.email, u."agencyId", p.level::text AS level, r.id AS "roleId", r.name AS "roleName"
         FROM platform_admins p JOIN users u ON u.id = p."userId" AND u."deletedAt" IS NULL AND u.status = 'ACTIVE'
         LEFT JOIN roles r ON r.id = u."roleId"
        ORDER BY CASE p.level::text WHEN 'SUPER' THEN 0 WHEN 'OPERATOR' THEN 1 ELSE 2 END, u.email LIMIT 1`);
    const u = r.rows[0];
    if (!u) throw new Error('fixture has no platform_admins row (needed for a BD-01 platform principal)');
    return { id: u.id, email: u.email, role: u.roleName ?? '', roleId: u.roleId, roleSource: tenantId ? 'platform' : 'unscoped',
      agencyId: u.agencyId, agencyIsSystem: true, platformLevel: u.level, tenantId };
  } finally { await c.end(); }
}

/** The LogsService `CallerScope` exactly as LogsController / TenantAuditController build it from req.user. */
export function auditCallerScope(p: RequestPrincipal): {
  role: string; userId: string; agencyId?: string; agencyIsSystem?: boolean; sessionTenantId?: string | null;
} {
  return { role: p.role, userId: p.id ?? '', agencyId: p.agencyId ?? undefined, agencyIsSystem: p.agencyIsSystem, sessionTenantId: p.tenantId ?? null };
}

/** Applies Phase 2 fixture SQL files from `__fixture__` (each is idempotent). */
export async function applyPhase2Fixtures(url: string, files: string[]): Promise<void> {
  const { promises: fsp } = await import('fs');
  const path = await import('path');
  const c = pg(url); await c.connect();
  try {
    for (const f of files) await c.query(await fsp.readFile(path.resolve(__dirname, '..', '__fixture__', f), 'utf8'));
  } finally { await c.end(); }
}

/**
 * Phase 2 Package E (legacy harness, fixture): applies the Phase 2.47
 * attendance fixture and returns the tenants / employees its rows were written
 * for (the Jan-2025 rows), instead of re-deriving them with an unordered
 * `LIMIT 1` that need not pick the fixture's employee.
 */
export async function setupAttendanceFixture(url: string): Promise<{ tA: string; tB: string; empA: string; empB: string; agencyA: string; agencyB: string }> {
  await applyPhase2Fixtures(url, ['phase247-attendance-extension.sql']);
  const c = pg(url); await c.connect();
  try {
    const r = await c.query<{ tenantId: string; employeeId: string; agencyId: string }>(
      `SELECT ar."tenantId", ar."employeeId", e."agencyId"
         FROM attendance_records ar JOIN employees e ON e.id = ar."employeeId" JOIN tenants t ON t.id::text = ar."tenantId"
        WHERE ar.date = DATE '2025-01-06' AND ar."tenantId" IS NOT NULL
        ORDER BY t.name`);
    if (r.rows.length < 2) throw new Error('attendance fixture rows for tenants A/B not found after setup');
    const [a, b] = r.rows;
    return { tA: a.tenantId, tB: b.tenantId, empA: a.employeeId, empB: b.employeeId, agencyA: a.agencyId, agencyB: b.agencyId };
  } finally { await c.end(); }
}

/**
 * Phase 2 Package E (legacy harness, fixture error): the Phase 2.10
 * notifications fixture (`phase210-notifications-extension.sql`) was written
 * for the narrow staging table (a `kind` column, uuid user ids) and aborts on
 * the current Prisma schema, so the notification harnesses ran against an
 * empty table. This seeds the SAME rows (same ids, tenants A / B = the first
 * two tenants by name that have users, one user each, ordered by email) with
 * the current columns. Idempotent: the rows are reset to their fixture state
 * (unread / read, not deleted, fresh `createdAt` for the 24 h high-balance
 * probe) on every run, so back-to-back runs see the same data.
 */
export async function seedNotificationFixture(url: string): Promise<{ tA: string; tB: string; userA: string; userB: string }> {
  const c = pg(url); await c.connect();
  try {
    const ts = await c.query<{ id: string }>(
      `SELECT t.id FROM tenants t
        WHERE EXISTS (SELECT 1 FROM users u WHERE u."agencyId" IN (SELECT id FROM agencies WHERE "tenantId" = t.id::text))
        ORDER BY t.name LIMIT 2`);
    const [tA, tB] = ts.rows.map((r) => r.id);
    if (!tA || !tB) throw new Error('notification fixture needs two tenants with users');
    const userOf = async (t: string) => (await c.query<{ id: string }>(
      `SELECT u.id FROM users u WHERE u."agencyId" IN (SELECT id FROM agencies WHERE "tenantId" = $1::text)
          AND u."deletedAt" IS NULL ORDER BY u.email LIMIT 1`, [t])).rows[0]?.id;
    const userA = await userOf(tA); const userB = await userOf(tB);
    if (!userA || !userB) throw new Error('notification fixture needs one user per tenant');
    const rows: Array<[string, string, string | null, string, string, string, boolean, string | null, string]> = [
      // id, userId, tenantId, title, message, type, isRead, relatedEntityId, age
      ['00000000-0000-0000-0000-000000c00001', userA, tA, 'A: hello', 'tenant A msg 1', 'INFO', false, null, '0'],
      ['00000000-0000-0000-0000-000000c00002', userA, tA, 'A: warning', 'tenant A msg 2', 'WARNING', false, null, '0'],
      ['00000000-0000-0000-0000-000000c00003', userA, tA, 'A: another', 'tenant A msg 3', 'INFO', false, null, '0'],
      ['00000000-0000-0000-0000-000000c00004', userA, tA, 'A: read msg', 'tenant A msg 4', 'INFO', true, null, '0'],
      ['00000000-0000-0000-0000-000000c00101', userB, tB, 'B: hello', 'tenant B msg 1', 'INFO', false, null, '0'],
      ['00000000-0000-0000-0000-000000c00102', userB, tB, 'B: warning', 'tenant B msg 2', 'WARNING', false, null, '0'],
      ['00000000-0000-0000-0000-000000c00103', userB, tB, 'B: read msg', 'tenant B msg 3', 'INFO', true, null, '0'],
      ['00000000-0000-0000-0000-000000c00999', userA, null, 'legacy', 'pre-Phase-2.10 row', 'INFO', false, null, '7 days'],
      ['00000000-0000-0000-0000-000000c00501', userA, tA, 'A: high balance', 'recent', 'WARNING', false, '00000000-0000-0000-0000-deadbeef0001', '0'],
      ['00000000-0000-0000-0000-000000c00502', userB, tB, 'B: high balance', 'recent', 'WARNING', false, '00000000-0000-0000-0000-deadbeef0001', '0'],
    ];
    for (const [id, userId, tenantId, title, message, type, isRead, rel, age] of rows) {
      await c.query(
        `INSERT INTO notifications (id, "userId", "tenantId", title, message, type, "isRead", "readAt", "relatedEntityId", channel, "createdAt")
         VALUES ($1, $2, $3, $4, $5, $6::"NotificationType", $7, CASE WHEN $7 THEN now() END, $8, 'in_app', now() - $9::interval)
         ON CONFLICT (id) DO UPDATE SET "userId" = EXCLUDED."userId", "tenantId" = EXCLUDED."tenantId", title = EXCLUDED.title,
           message = EXCLUDED.message, type = EXCLUDED.type, "isRead" = EXCLUDED."isRead", "readAt" = EXCLUDED."readAt",
           "relatedEntityId" = EXCLUDED."relatedEntityId", "createdAt" = EXCLUDED."createdAt", "deletedAt" = NULL`,
        [id, userId, tenantId, title, message, type, isRead, rel, age]);
    }
    return { tA, tB, userA, userB };
  } finally { await c.end(); }
}
