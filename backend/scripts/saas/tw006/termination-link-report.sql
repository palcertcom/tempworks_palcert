-- Phase 4 (TW-006-SCHEMA) — READ-ONLY report of HISTORICAL termination
-- documents that MAY belong to a contract, for MANUAL review only.
--
--   psql "<url of an authorized, non-production copy>" -v ON_ERROR_STOP=1 \
--        -f scripts/saas/tw006/termination-link-report.sql
--
-- * Runs in a READ ONLY transaction that is rolled back; it never writes.
-- * It NEVER links anything. Historical automatic linking is not authorized
--   (product-owner decision TW-006-SCHEMA). A link may only be made by an
--   authorized person through the application, after review.
-- * Output contains ids, document numbers, names, dates and status only —
--   never a storage locator (fileUrl) or file content.
--
-- Source of candidates: the EMPLOYMENT_CONTRACT_ENDED audit rows written by
-- Phase 3, which recorded `terminationDocumentId` for traceability while the
-- structured column did not exist. Each candidate is classified:
--
--   ALREADY_LINKED          the contract already links this document
--   CONTRACT_HAS_OTHER_LINK the contract links a different termination document
--   DOCUMENT_LINKED_ELSEWHERE the document is the termination document of another contract
--   DOCUMENT_MISSING        no such document row
--   DOCUMENT_DELETED        the document is soft-deleted
--   CONTRACT_MISSING        no such contract, or it is soft-deleted
--   OWNER_MISMATCH          the document is not an EMPLOYEE document of the contract's employee
--   TENANT_MISMATCH         document and contract carry different non-null tenants
--   SAME_AS_CONTRACT_DOCUMENT the document is the contract's own contract document
--   REVIEWABLE              none of the above; a person may decide to link it
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH audit AS (
  SELECT a."id" AS audit_id, a."createdAt" AS audited_at, a."entityId" AS contract_id,
         NULLIF(a."changes"->>'terminationDocumentId', '') AS document_id
  FROM "audit_logs" a
  WHERE a."action" = 'EMPLOYMENT_CONTRACT_ENDED' AND a."entity" = 'EmploymentContract'
    AND a."changes" ? 'terminationDocumentId'
    AND NULLIF(a."changes"->>'terminationDocumentId', '') IS NOT NULL
), cand AS (
  SELECT DISTINCT ON (au.contract_id, au.document_id) au.*
  FROM audit au ORDER BY au.contract_id, au.document_id, au.audited_at
)
SELECT
  c.audit_id, c.audited_at, c.contract_id, c.document_id,
  ec."employeeId" AS contract_employee_id, ec."tenantId" AS contract_tenant_id,
  ec."startDate" AS contract_start, ec."endDate" AS contract_end,
  d."docId" AS document_number, d."name" AS document_name, d."status" AS document_status,
  d."entityType" AS document_owner_type, d."entityId" AS document_owner_id, d."tenantId" AS document_tenant_id,
  CASE
    WHEN ec."id" IS NULL OR ec."deletedAt" IS NOT NULL THEN 'CONTRACT_MISSING'
    WHEN ec."terminationDocumentId" = c.document_id THEN 'ALREADY_LINKED'
    WHEN ec."terminationDocumentId" IS NOT NULL THEN 'CONTRACT_HAS_OTHER_LINK'
    WHEN d."id" IS NULL THEN 'DOCUMENT_MISSING'
    WHEN d."deletedAt" IS NOT NULL THEN 'DOCUMENT_DELETED'
    WHEN EXISTS (SELECT 1 FROM "employment_contracts" o WHERE o."terminationDocumentId" = c.document_id AND o."id" <> c.contract_id) THEN 'DOCUMENT_LINKED_ELSEWHERE'
    WHEN d."entityType"::text <> 'EMPLOYEE' OR d."entityId" <> ec."employeeId" THEN 'OWNER_MISMATCH'
    WHEN d."tenantId" IS NOT NULL AND ec."tenantId" IS NOT NULL AND d."tenantId" <> ec."tenantId" THEN 'TENANT_MISMATCH'
    WHEN ec."documentId" = c.document_id THEN 'SAME_AS_CONTRACT_DOCUMENT'
    ELSE 'REVIEWABLE'
  END AS classification
FROM cand c
LEFT JOIN "employment_contracts" ec ON ec."id" = c.contract_id
LEFT JOIN "documents" d ON d."id" = c.document_id
ORDER BY classification, c.audited_at;

-- Summary by classification.
WITH audit AS (
  SELECT DISTINCT a."entityId" AS contract_id, NULLIF(a."changes"->>'terminationDocumentId', '') AS document_id
  FROM "audit_logs" a
  WHERE a."action" = 'EMPLOYMENT_CONTRACT_ENDED' AND a."entity" = 'EmploymentContract'
    AND NULLIF(a."changes"->>'terminationDocumentId', '') IS NOT NULL
)
SELECT COUNT(*) AS candidate_pairs,
       COUNT(*) FILTER (WHERE ec."terminationDocumentId" IS NULL) AS contracts_without_link
FROM audit au LEFT JOIN "employment_contracts" ec ON ec."id" = au.contract_id;

ROLLBACK;
