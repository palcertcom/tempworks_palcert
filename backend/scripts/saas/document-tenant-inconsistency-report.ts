/**
 * Phase 1.1-B (SEC-13 / BD-09) — document ↔ owner tenant inconsistency report.
 *
 * STRICTLY READ-ONLY. This script has no repair mode and never will: the
 * remediation of what it finds is a reviewed, human decision (see
 * docs/software2-improvements/20-PHASE1-1-B-DOCUMENT-SECURITY-IMPLEMENTATION.md,
 * "Inconsistency report and remediation plan"). Every statement runs inside
 * `BEGIN TRANSACTION READ ONLY` with `default_transaction_read_only = on`,
 * and the transaction is always rolled back.
 *
 * Since Phase 1.1-B the document's OWNER (employee / applicant / agency /
 * user's agency / attendance record) decides the document's tenant. A
 * document whose stored `tenantId` disagrees with its owner, or whose owner
 * is missing, is therefore no longer visible to tenant users (fail-closed).
 * This report counts those rows so the product owner can decide BD-09 and
 * plan a reviewed correction. It reports, per category, a count and (with
 * --ids) the document ids only — never names, file paths or contents.
 *
 * Categories
 *   OWNER_MISSING          owner row does not exist (any entityType)
 *   ENTITY_TYPE_UNKNOWN    entityType outside the owner types the policy knows
 *   TENANT_MISMATCH        document.tenantId and owner tenant both set, different
 *   DOC_TENANT_NULL        document.tenantId NULL, owner tenant set
 *   OWNER_TENANT_NULL      owner tenant NULL, document.tenantId set
 *   BOTH_TENANT_NULL       both NULL (legacy pool; only unscoped sessions see it)
 *   ATTENDANCE_SPLIT       attendance record tenant ≠ its employee's tenant
 *   CONTRACT_FOREIGN_DOC   contract.documentId points at a document of another
 *                          owner (not the contract's employee) or another tenant
 *   ALERT_TENANT_MISMATCH  compliance alert tenantId ≠ its document's tenant
 *
 * Safety
 *   • Loopback databases only, unless --allow-remote is passed. Remote TLS
 *     is verified (no certificate bypass). Do NOT point it at production
 *     without the product owner's explicit authorisation; Phase 1.1-B ran it
 *     only against the local synthetic security fixture.
 *   • Output goes to stdout (JSON). Nothing is written to disk.
 *
 * Usage
 *   DATABASE_URL=postgres://…@127.0.0.1:…/db npx ts-node scripts/saas/document-tenant-inconsistency-report.ts [--ids]
 */
/* eslint-disable no-console */
import { Client } from 'pg';

const OWNER_TYPES = ['EMPLOYEE', 'APPLICANT', 'AGENCY', 'USER', 'ATTENDANCE'];

/** Owner tenant per document, mirroring DocumentAccessPolicy.ownerOf(). */
const OWNER_CTE = `
  WITH o AS (
    SELECT d."id", d."entityType"::text AS et, d."tenantId" AS dt,
      CASE d."entityType"::text
        WHEN 'EMPLOYEE'   THEN (e."id" IS NOT NULL)
        WHEN 'APPLICANT'  THEN (a."id" IS NOT NULL)
        WHEN 'AGENCY'     THEN (g."id" IS NOT NULL)
        WHEN 'USER'       THEN (u."id" IS NOT NULL)
        WHEN 'ATTENDANCE' THEN (r."id" IS NOT NULL)
        ELSE NULL END AS owner_exists,
      CASE d."entityType"::text
        WHEN 'EMPLOYEE'   THEN e."tenantId"
        WHEN 'APPLICANT'  THEN a."tenantId"
        WHEN 'AGENCY'     THEN g."tenantId"
        WHEN 'USER'       THEN ug."tenantId"
        WHEN 'ATTENDANCE' THEN COALESCE(r."tenantId", re."tenantId")
        ELSE NULL END AS ot,
      r."tenantId" AS rt, re."tenantId" AS ret
    FROM "documents" d
      LEFT JOIN "employees"  e  ON d."entityType"::text = 'EMPLOYEE'   AND e."id" = d."entityId"
      LEFT JOIN "applicants" a  ON d."entityType"::text = 'APPLICANT'  AND a."id" = d."entityId"
      LEFT JOIN "agencies"   g  ON d."entityType"::text = 'AGENCY'     AND g."id" = d."entityId"
      LEFT JOIN "users"      u  ON d."entityType"::text = 'USER'       AND u."id" = d."entityId"
      LEFT JOIN "agencies"   ug ON ug."id" = u."agencyId"
      LEFT JOIN "attendance_records" r ON d."entityType"::text = 'ATTENDANCE' AND r."id" = d."entityId"
      LEFT JOIN "employees"  re ON re."id" = r."employeeId"
  )`;

const CATEGORIES: Record<string, string> = {
  OWNER_MISSING: `${OWNER_CTE} SELECT "id" FROM o WHERE owner_exists = false`,
  ENTITY_TYPE_UNKNOWN: `${OWNER_CTE} SELECT "id" FROM o WHERE et <> ALL($1::text[])`,
  TENANT_MISMATCH: `${OWNER_CTE} SELECT "id" FROM o WHERE owner_exists AND dt IS NOT NULL AND ot IS NOT NULL AND dt <> ot`,
  DOC_TENANT_NULL: `${OWNER_CTE} SELECT "id" FROM o WHERE owner_exists AND dt IS NULL AND ot IS NOT NULL`,
  OWNER_TENANT_NULL: `${OWNER_CTE} SELECT "id" FROM o WHERE owner_exists AND ot IS NULL AND dt IS NOT NULL`,
  BOTH_TENANT_NULL: `${OWNER_CTE} SELECT "id" FROM o WHERE owner_exists AND ot IS NULL AND dt IS NULL`,
  ATTENDANCE_SPLIT: `${OWNER_CTE} SELECT "id" FROM o WHERE et = 'ATTENDANCE' AND rt IS NOT NULL AND ret IS NOT NULL AND rt <> ret`,
  CONTRACT_FOREIGN_DOC: `
    SELECT c."id" FROM "employment_contracts" c JOIN "documents" d ON d."id" = c."documentId"
      LEFT JOIN "employees" e ON e."id" = c."employeeId"
     WHERE d."entityType"::text <> 'EMPLOYEE' OR d."entityId" <> c."employeeId"
        OR (d."tenantId" IS DISTINCT FROM e."tenantId")`,
  // Phase 1.1-C (REV-029 / REV-030) additions — report only; nothing is changed.
  OWNER_SOFT_DELETED: `
    SELECT d."id" FROM "documents" d
      LEFT JOIN "employees"  e ON d."entityType"::text = 'EMPLOYEE'  AND e."id" = d."entityId"
      LEFT JOIN "applicants" a ON d."entityType"::text = 'APPLICANT' AND a."id" = d."entityId"
     WHERE d."deletedAt" IS NULL AND (e."deletedAt" IS NOT NULL OR a."deletedAt" IS NOT NULL)`,
  ATTENDANCE_EMPLOYEE_MISSING: `
    SELECT d."id" FROM "documents" d JOIN "attendance_records" r ON r."id" = d."entityId"
      LEFT JOIN "employees" e ON e."id" = r."employeeId"
     WHERE d."entityType"::text = 'ATTENDANCE' AND e."id" IS NULL`,
  CONTRACT_DOC_DELETED: `
    SELECT c."id" FROM "employment_contracts" c JOIN "documents" d ON d."id" = c."documentId"
     WHERE c."deletedAt" IS NULL AND d."deletedAt" IS NOT NULL`,
  CONTRACT_DOC_MISSING: `
    SELECT c."id" FROM "employment_contracts" c LEFT JOIN "documents" d ON d."id" = c."documentId"
     WHERE c."documentId" IS NOT NULL AND d."id" IS NULL`,
  ALERT_TENANT_MISMATCH: `
    SELECT ca."id" FROM "compliance_alerts" ca JOIN "documents" d ON d."id" = ca."documentId"
     WHERE ca."tenantId" IS DISTINCT FROM d."tenantId"`,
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
    const hasContracts = await tableExists(client, 'employment_contracts');
    const hasAlerts = await tableExists(client, 'compliance_alerts');
    for (const [name, sql] of Object.entries(CATEGORIES)) {
      if (name.startsWith('CONTRACT_') && !hasContracts) { out[name] = { count: 0, skipped: 'table absent' }; continue; }
      if (name === 'ALERT_TENANT_MISMATCH' && !hasAlerts) { out[name] = { count: 0, skipped: 'table absent' }; continue; }
      const r = await client.query(sql, sql.includes('$1') ? [OWNER_TYPES] : []);
      out[name] = { count: r.rowCount ?? r.rows.length, ...(withIds ? { ids: r.rows.map((x: { id: string }) => x.id) } : {}) };
    }
    const total = await client.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE "deletedAt" IS NULL)::int AS live FROM "documents"`);
    console.log(JSON.stringify({
      report: 'document-tenant-inconsistency',
      readOnly: true,
      generatedAt: new Date().toISOString(),
      documents: total.rows[0],
      categories: out,
    }, null, 2));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((e) => {
  console.error(`document-tenant-inconsistency-report: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
