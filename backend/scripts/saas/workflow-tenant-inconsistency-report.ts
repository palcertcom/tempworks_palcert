/**
 * Phase 1.2 (B4, SEC-09 / SEC-28 / SEC-34) — workflow tenant inconsistency report.
 *
 * STRICTLY READ-ONLY. No repair mode, no backfill: Phase 1.2 stamps NEW
 * assignments with their candidate's tenant and refuses new cross-tenant
 * links, but rows written before that are only COUNTED here so that a
 * reviewed, separately authorised correction can be planned. Every statement
 * runs inside `BEGIN TRANSACTION READ ONLY` with
 * `default_transaction_read_only = on`; the transaction is always rolled back.
 *
 * How the policy reads these rows today (WorkflowAccessPolicy):
 *   * an assignment belongs to its own tenantId, else (NULL) to its
 *     candidate's / employee's tenant (own stamp, else the agency's);
 *   * a NULL-tenant workflow is a global template (BD-06 pending);
 *   * an approval counts only if its author is a CURRENT member of the
 *     assignment's tenant.
 * So a mismatch below does not leak across tenants any more — it is reported
 * because the row's meaning is ambiguous (BD-09 pending) or a gate may now be
 * unsatisfiable (a foreign approver in an "ALL" stage).
 *
 * Categories (ids only with --ids — never names, notes or contents)
 *   CAND_ASG_TENANT_NULL          candidate assignment without a tenant stamp
 *   CAND_ASG_CANDIDATE_MISMATCH   assignment stamp ≠ candidate's tenant
 *   CAND_ASG_WORKFLOW_MISMATCH    tenant workflow ≠ assignment's effective tenant
 *   CAND_MULTIPLE_ACTIVE          candidate ids with more than one ACTIVE assignment
 *   ASG_MULTIPLE_OPEN_STAGES      assignment ids with more than one open stage progress
 *   PROGRESS_STAGE_FOREIGN        progress whose stage belongs to another workflow
 *   EMP_ASG_TENANT_NULL           legacy employee assignment without a tenant stamp
 *   EMP_ASG_EMPLOYEE_MISMATCH     legacy employee assignment stamp ≠ employee's tenant
 *   EMP_ASG_WORKFLOW_MISMATCH     tenant workflow ≠ employee assignment's effective tenant
 *   STAGE_USER_NOT_MEMBER         stage responsible / approver not a member of the workflow's tenant
 *   ACCESS_USER_NOT_MEMBER        private-workflow access user not a member of the workflow's tenant
 *   APPROVAL_BY_NON_MEMBER        APPROVED decision by a non-member of the assignment's tenant
 *   LEGACY_MULTIPLE_IN_PROGRESS   employee ids with more than one IN_PROGRESS legacy stage
 *   VISA_TENANT_NULL              visa without a tenant stamp (legacy /workflow module)
 *   WORK_PERMIT_TENANT_NULL       work permit without a tenant stamp
 *
 * Safety
 *   • Loopback databases only, unless --allow-remote is passed. Remote TLS is
 *     verified. Do NOT point it at production without the product owner's
 *     explicit authorisation; Phase 1.2 ran it only against the local
 *     synthetic security fixture.
 *   • Output goes to stdout (JSON). Nothing is written to disk.
 *
 * Usage
 *   DATABASE_URL=postgres://…@127.0.0.1:…/db npx ts-node scripts/saas/workflow-tenant-inconsistency-report.ts [--ids]
 */
/* eslint-disable no-console */
import { Client } from 'pg';

/** Effective tenant of a person row: its stamp, else its agency's. */
const PERSON_TENANT = (alias: string, agencyAlias: string) => `COALESCE(${alias}."tenantId", ${agencyAlias}."tenantId")`;

/** Membership of user u in tenant t, mirroring tenantMemberIds() (workflow-access.policy.ts). */
const IS_MEMBER = (userCol: string, tenantExpr: string) => `EXISTS (
  SELECT 1 FROM "users" mu LEFT JOIN "agencies" mg ON mg."id" = mu."agencyId"
   WHERE mu."id" = ${userCol} AND mu."deletedAt" IS NULL AND mu."status"::text = 'ACTIVE'
     AND (
       EXISTS (SELECT 1 FROM "tenant_memberships" m WHERE m."userId" = mu."id" AND m."tenantId" = ${tenantExpr} AND m."status"::text = 'ACTIVE')
       OR (NOT EXISTS (SELECT 1 FROM "tenant_memberships" m WHERE m."userId" = mu."id" AND m."tenantId" = ${tenantExpr})
           AND mg."tenantId" = ${tenantExpr})
     ))`;

const CAND_ASG = `
  SELECT a."id", a."tenantId" AS at, ${PERSON_TENANT('c', 'cg')} AS ct, w."tenantId" AS wt,
         COALESCE(a."tenantId", ${PERSON_TENANT('c', 'cg')}, w."tenantId") AS eff
    FROM "candidate_workflow_assignments" a
    JOIN "workflows" w ON w."id" = a."workflowId"
    LEFT JOIN "applicants" c ON c."id" = a."candidateId"
    LEFT JOIN "agencies" cg ON cg."id" = c."agencyId"`;

const EMP_ASG = `
  SELECT a."id", a."tenantId" AS at, ${PERSON_TENANT('e', 'eg')} AS et, w."tenantId" AS wt,
         COALESCE(a."tenantId", ${PERSON_TENANT('e', 'eg')}, w."tenantId") AS eff
    FROM "employee_workflow_assignments" a
    JOIN "workflows" w ON w."id" = a."workflowId"
    LEFT JOIN "employees" e ON e."id" = a."employeeId"
    LEFT JOIN "agencies" eg ON eg."id" = e."agencyId"`;

const CATEGORIES: Record<string, string> = {
  CAND_ASG_TENANT_NULL: `SELECT "id" FROM "candidate_workflow_assignments" WHERE "tenantId" IS NULL`,
  CAND_ASG_CANDIDATE_MISMATCH: `SELECT "id" FROM (${CAND_ASG}) x WHERE at IS NOT NULL AND ct IS NOT NULL AND at <> ct`,
  CAND_ASG_WORKFLOW_MISMATCH: `SELECT "id" FROM (${CAND_ASG}) x WHERE wt IS NOT NULL AND COALESCE(at, ct) IS NOT NULL AND COALESCE(at, ct) <> wt`,
  CAND_MULTIPLE_ACTIVE: `SELECT "candidateId" AS "id" FROM "candidate_workflow_assignments" WHERE "status"::text = 'ACTIVE' GROUP BY "candidateId" HAVING count(*) > 1`,
  ASG_MULTIPLE_OPEN_STAGES: `SELECT "assignmentId" AS "id" FROM "candidate_stage_progress" WHERE "status"::text IN ('ACTIVE','IN_PROGRESS','BLOCKED') GROUP BY "assignmentId" HAVING count(*) > 1`,
  PROGRESS_STAGE_FOREIGN: `
    SELECT p."id" FROM "candidate_stage_progress" p
      JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
      JOIN "workflow_stages" s ON s."id" = p."stageId"
     WHERE s."workflowId" <> a."workflowId"`,
  EMP_ASG_TENANT_NULL: `SELECT "id" FROM "employee_workflow_assignments" WHERE "tenantId" IS NULL`,
  EMP_ASG_EMPLOYEE_MISMATCH: `SELECT "id" FROM (${EMP_ASG}) x WHERE at IS NOT NULL AND et IS NOT NULL AND at <> et`,
  EMP_ASG_WORKFLOW_MISMATCH: `SELECT "id" FROM (${EMP_ASG}) x WHERE wt IS NOT NULL AND COALESCE(at, et) IS NOT NULL AND COALESCE(at, et) <> wt`,
  STAGE_USER_NOT_MEMBER: `
    SELECT su."stageId" || ':' || su."userId" AS "id" FROM "workflow_stage_users" su
      JOIN "workflow_stages" s ON s."id" = su."stageId"
      JOIN "workflows" w ON w."id" = s."workflowId"
     WHERE w."tenantId" IS NOT NULL AND NOT ${IS_MEMBER('su."userId"', 'w."tenantId"')}`,
  ACCESS_USER_NOT_MEMBER: `
    SELECT au."workflowId" || ':' || au."userId" AS "id" FROM "workflow_access_users" au
      JOIN "workflows" w ON w."id" = au."workflowId"
     WHERE w."tenantId" IS NOT NULL AND NOT ${IS_MEMBER('au."userId"', 'w."tenantId"')}`,
  APPROVAL_BY_NON_MEMBER: `
    SELECT ap."id" FROM "candidate_stage_approvals" ap
      JOIN "candidate_stage_progress" p ON p."id" = ap."progressId"
      JOIN (${CAND_ASG}) x ON x."id" = p."assignmentId"
     WHERE ap."decision"::text = 'APPROVED' AND ap."approvedById" IS NOT NULL AND x.eff IS NOT NULL
       AND NOT ${IS_MEMBER('ap."approvedById"', 'x.eff')}`,
  LEGACY_MULTIPLE_IN_PROGRESS: `SELECT "employeeId" AS "id" FROM "employee_stages" WHERE "status"::text = 'IN_PROGRESS' GROUP BY "employeeId" HAVING count(*) > 1`,
  VISA_TENANT_NULL: `SELECT "id" FROM "visas" WHERE "tenantId" IS NULL`,
  WORK_PERMIT_TENANT_NULL: `SELECT "id" FROM "work_permits" WHERE "tenantId" IS NULL`,
};

function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

async function tableExists(client: Client, name: string): Promise<boolean> {
  const r = await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public."${name}"`]);
  return r.rows[0]?.ok === true;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const allowRemote = process.argv.includes('--allow-remote');
  const withIds = process.argv.includes('--ids');
  const local = isLoopback(url);
  if (!local && !allowRemote) {
    throw new Error('Refusing a non-loopback database without --allow-remote (read-only report; production needs explicit product-owner authorisation).');
  }
  const client = new Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: true } });
  await client.connect();
  const out: Record<string, { count: number; ids?: string[]; skipped?: string }> = {};
  try {
    await client.query('SET default_transaction_read_only = on');
    await client.query('BEGIN TRANSACTION READ ONLY');
    const optional: Record<string, string> = { VISA_TENANT_NULL: 'visas', WORK_PERMIT_TENANT_NULL: 'work_permits', LEGACY_MULTIPLE_IN_PROGRESS: 'employee_stages' };
    for (const [name, sql] of Object.entries(CATEGORIES)) {
      if (optional[name] && !(await tableExists(client, optional[name]))) { out[name] = { count: 0, skipped: 'table absent' }; continue; }
      const r = await client.query(sql);
      out[name] = { count: r.rowCount ?? r.rows.length, ...(withIds ? { ids: r.rows.map((x: { id: string }) => x.id) } : {}) };
    }
    const totals = await client.query(`SELECT
      (SELECT count(*)::int FROM "workflows") AS workflows,
      (SELECT count(*)::int FROM "candidate_workflow_assignments") AS "candidateAssignments",
      (SELECT count(*)::int FROM "employee_workflow_assignments") AS "employeeAssignments"`);
    console.log(JSON.stringify({
      report: 'workflow-tenant-inconsistency',
      readOnly: true,
      generatedAt: new Date().toISOString(),
      totals: totals.rows[0],
      categories: out,
    }, null, 2));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((e) => {
  console.error(`workflow-tenant-inconsistency-report: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
