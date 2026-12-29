import type { Client } from 'pg';
import { isConfidentialLocator } from '../common/storage/confidential-locators';
// Operator-only synthetic evidence. No HTTP registration, identifiers or file
// locations in the result. A locator is not evidence of provider permissions.
export async function attribution(c: Client) {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const target = (
      await c.query("SELECT current_database() db,inet_server_addr()=inet '127.0.0.1' AS local")
    ).rows[0];
    if (!target.local || !/^ao_lab_(16|18)$/.test(target.db)) throw Error('LAB_REQUIRED');
    const [workflow] = (
      await c.query(`SELECT
 count(*) FILTER(WHERE a."tenantId" IS NULL OR p."tenantId" IS NULL OR w.id IS NULL OR p.id IS NULL)::int unresolved,
 count(*) FILTER(WHERE a."tenantId"<>p."tenantId" OR w."tenantId"<>a."tenantId" OR g."tenantId"<>a."tenantId")::int conflict
 FROM candidate_workflow_assignments a LEFT JOIN applicants p ON p.id=a."candidateId"
 LEFT JOIN workflows w ON w.id=a."workflowId" LEFT JOIN agencies g ON g.id=p."agencyId"`)
    ).rows;
    const [documents] = (
      await c.query(`WITH people AS (
 SELECT id,'EMPLOYEE' kind,"tenantId","agencyId" FROM employees UNION ALL SELECT id,'APPLICANT',"tenantId","agencyId" FROM applicants)
 SELECT count(*) FILTER(WHERE d."tenantId" IS NULL OR p."tenantId" IS NULL OR p.id IS NULL)::int unresolved,
 count(*) FILTER(WHERE p."tenantId"<>d."tenantId" OR g."tenantId"<>d."tenantId")::int conflict
 FROM documents d LEFT JOIN people p ON p.kind=d."entityType"::text AND p.id=d."entityId"
 LEFT JOIN agencies g ON p."agencyId"=g.id WHERE d."entityType" IN ('EMPLOYEE','APPLICANT')`)
    ).rows;
    const locators = (await c.query('SELECT "fileUrl" FROM documents')).rows;
    return {
      workflow,
      documents,
      absoluteUrls: locators.filter((r) => /^https?:/i.test(r.fileUrl)).length,
      confidentialLocators: locators.filter((r) => isConfidentialLocator(r.fileUrl, [])).length,
      provider: 'UNVERIFIED',
      scope: 'synthetic only',
    };
  } finally {
    await c.query('ROLLBACK');
  }
}
