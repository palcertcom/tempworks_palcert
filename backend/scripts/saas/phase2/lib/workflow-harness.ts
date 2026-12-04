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
