-- Phase 5 (REV-060) — READ-ONLY conversion integrity report for ONE candidate.
--
--   psql "<loopback database url>" -X -v ON_ERROR_STOP=1 -v applicant_id="'<uuid>'" \
--        -f scripts/saas/rev060/conversion-integrity-report.sql
--
-- Lists why a candidate → employee conversion was refused with
-- APPLICANT.CONVERT_TENANT_CONFLICT / _TENANT_UNRESOLVED / _FOREIGN_RECORDS:
-- the candidate's own attribution and every linked record that is NOT
-- attributed to the candidate's authoritative tenant. Ids and tenant ids
-- only (no personal data, no document locators, no note text). It runs in a
-- READ ONLY transaction and changes nothing; nothing is re-stamped
-- automatically (BD-09 pending).
BEGIN TRANSACTION READ ONLY;

\echo '1. candidate attribution'
SELECT ap."id", ap."tier", ap."approvalStatus", ap."deletedAt" IS NOT NULL AS "deleted", ap."convertedToEmployeeId",
       ap."tenantId" AS "candidateTenant", g."tenantId" AS "agencyTenant",
       CASE WHEN ap."tenantId" IS NOT NULL AND g."tenantId" IS NOT NULL AND ap."tenantId" <> g."tenantId" THEN 'CONFLICT'
            WHEN COALESCE(ap."tenantId", g."tenantId") IS NULL THEN 'UNRESOLVED'
            ELSE 'OK' END AS "attribution"
  FROM "applicants" ap LEFT JOIN "agencies" g ON g."id" = ap."agencyId"
 WHERE ap."id" = :applicant_id;

\echo '2. linked records not attributed to the candidate tenant'
WITH t AS (
  SELECT COALESCE(ap."tenantId", g."tenantId") AS tid FROM "applicants" ap LEFT JOIN "agencies" g ON g."id" = ap."agencyId" WHERE ap."id" = :applicant_id
)
SELECT 'document' AS "kind", d."id", d."tenantId" AS "recordTenant" FROM "documents" d, t
 WHERE d."entityType" = 'APPLICANT' AND d."entityId" = :applicant_id AND d."deletedAt" IS NULL AND d."tenantId" IS NOT NULL AND d."tenantId" IS DISTINCT FROM t.tid
UNION ALL
SELECT 'financialRecord', f."id", f."tenantId" FROM "financial_records" f, t
 WHERE f."entityType" = 'APPLICANT' AND f."entityId" = :applicant_id AND f."deletedAt" IS NULL AND f."tenantId" IS NOT NULL AND f."tenantId" IS DISTINCT FROM t.tid
UNION ALL
SELECT 'profileNote', pn."id", pn."tenantId" FROM "profile_notes" pn, t
 WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND pn."ownerId" = :applicant_id
   AND ((pn."tenantId" IS NOT NULL AND pn."tenantId" IS DISTINCT FROM t.tid)
     OR (pn."workflowAssignmentId" IS NOT NULL AND EXISTS (SELECT 1 FROM "candidate_workflow_assignments" a LEFT JOIN "workflows" w ON w."id" = a."workflowId"
          WHERE a."id" = pn."workflowAssignmentId" AND ((a."tenantId" IS NOT NULL AND a."tenantId" IS DISTINCT FROM t.tid) OR (w."tenantId" IS NOT NULL AND w."tenantId" IS DISTINCT FROM t.tid)))))
UNION ALL
SELECT 'procurement', dp."id", dp."tenantId" FROM "document_procurements" dp, t
 WHERE dp."ownerType" = 'APPLICANT' AND dp."ownerId" = :applicant_id AND dp."tenantId" IS DISTINCT FROM t.tid
UNION ALL
SELECT 'workflowAssignment', a."id", COALESCE(a."tenantId", w."tenantId") FROM "candidate_workflow_assignments" a LEFT JOIN "workflows" w ON w."id" = a."workflowId", t
 WHERE a."candidateId" = :applicant_id
   AND ((a."tenantId" IS NOT NULL AND a."tenantId" IS DISTINCT FROM t.tid) OR (w."tenantId" IS NOT NULL AND w."tenantId" IS DISTINCT FROM t.tid))
ORDER BY 1, 2;

ROLLBACK;
