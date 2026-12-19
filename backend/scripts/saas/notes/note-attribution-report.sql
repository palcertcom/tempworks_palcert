-- Phase 5 (REV-061 / REV-062) — READ-ONLY note attribution reconciliation report.
--
--   psql "<loopback database url>" -X -v ON_ERROR_STOP=1 -f scripts/saas/notes/note-attribution-report.sql
--
-- Runs in a READ ONLY transaction and is rolled back. It changes nothing,
-- re-stamps nothing and prints ids and tenant attributions only (never note
-- text). Remediation of what it lists is BD-09 (pending): no automatic fix.
--
-- The attribution rule is the application's (src/profile-notes/
-- note-attribution.ts): a note is consistent when every non-null tenant
-- attribution names one tenant.
BEGIN TRANSACTION READ ONLY;

\echo '1. profile_notes with conflicting tenant attribution (hidden by every reader and direct endpoint)'
SELECT pn."id", pn."ownerType", pn."ownerId", pn."sourceType", pn."isPrivate", pn."deletedAt" IS NOT NULL AS "deleted",
       pn."tenantId" AS "noteTenant",
       (SELECT x."tenantId" FROM "applicants" x WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."ownerId") AS "applicantOwnerTenant",
       (SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."ownerId") AS "applicantOwnerAgencyTenant",
       (SELECT e."tenantId" FROM "employees" e WHERE pn."ownerType" = 'EMPLOYEE' AND e."id" = pn."ownerId") AS "employeeOwnerTenant",
       (SELECT g."tenantId" FROM "employees" e JOIN "agencies" g ON g."id" = e."agencyId" WHERE pn."ownerType" = 'EMPLOYEE' AND e."id" = pn."ownerId") AS "employeeOwnerAgencyTenant",
       (SELECT x."tenantId" FROM "applicants" x WHERE pn."originalOwnerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."originalOwnerId") AS "originalOwnerTenant",
       (SELECT a."tenantId" FROM "candidate_workflow_assignments" a WHERE a."id" = pn."workflowAssignmentId") AS "assignmentTenant",
       (SELECT w."tenantId" FROM "candidate_workflow_assignments" a JOIN "workflows" w ON w."id" = a."workflowId" WHERE a."id" = pn."workflowAssignmentId") AS "workflowTenant"
  FROM "profile_notes" pn
 WHERE (SELECT count(DISTINCT attr.t) FROM (VALUES
      (pn."tenantId"),
      ((SELECT x."tenantId" FROM "applicants" x WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."ownerId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."ownerId")),
      ((SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE pn."ownerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."ownerId")),
      ((SELECT e."tenantId" FROM "employees" e WHERE pn."ownerType" = 'EMPLOYEE' AND e."id" = pn."ownerId")),
      ((SELECT g."tenantId" FROM "employees" e JOIN "agencies" g ON g."id" = e."agencyId" WHERE pn."ownerType" = 'EMPLOYEE' AND e."id" = pn."ownerId")),
      ((SELECT x."tenantId" FROM "applicants" x WHERE pn."originalOwnerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."originalOwnerId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE pn."originalOwnerType" IN ('APPLICANT','CANDIDATE') AND x."id" = pn."originalOwnerId")),
      ((SELECT e."tenantId" FROM "employees" e WHERE pn."originalOwnerType" = 'EMPLOYEE' AND e."id" = pn."originalOwnerId")),
      ((SELECT a."tenantId" FROM "candidate_workflow_assignments" a WHERE a."id" = pn."workflowAssignmentId")),
      ((SELECT w."tenantId" FROM "candidate_workflow_assignments" a JOIN "workflows" w ON w."id" = a."workflowId" WHERE a."id" = pn."workflowAssignmentId"))
    ) AS attr(t)) > 1
 ORDER BY pn."createdAt", pn."id";

\echo '2. candidate_stage_notes (not carried over) with conflicting tenant attribution (never carried; hidden)'
SELECT n."id", a."id" AS "assignmentId", a."candidateId", n."isPrivate", n."deletedAt" IS NOT NULL AS "deleted",
       a."tenantId" AS "assignmentTenant",
       (SELECT w."tenantId" FROM "workflows" w WHERE w."id" = a."workflowId") AS "workflowTenant",
       (SELECT x."tenantId" FROM "applicants" x WHERE x."id" = a."candidateId") AS "candidateTenant",
       (SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE x."id" = a."candidateId") AS "candidateAgencyTenant",
       (SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE x."id" = a."candidateId") AS "convertedEmployeeTenant"
  FROM "candidate_stage_notes" n
  JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
  JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
 WHERE NOT EXISTS (SELECT 1 FROM "profile_notes" c WHERE c."sourceStageNoteId" = n."id")
   AND (SELECT count(DISTINCT attr.t) FROM (VALUES
      (a."tenantId"),
      ((SELECT w."tenantId" FROM "workflows" w WHERE w."id" = a."workflowId")),
      ((SELECT x."tenantId" FROM "applicants" x WHERE x."id" = a."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE x."id" = a."candidateId")),
      ((SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE x."id" = a."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" JOIN "agencies" g ON g."id" = e."agencyId" WHERE x."id" = a."candidateId"))
    ) AS attr(t)) > 1
 ORDER BY n."createdAt", n."id";

\echo '3. candidate_stage_notes without an existing author (not carried; still shown by the readers)'
SELECT n."id", a."id" AS "assignmentId", a."candidateId", n."authorId"
  FROM "candidate_stage_notes" n
  JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
  JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
  LEFT JOIN "users" u ON u."id" = n."authorId"
 WHERE u."id" IS NULL AND NOT EXISTS (SELECT 1 FROM "profile_notes" c WHERE c."sourceStageNoteId" = n."id")
 ORDER BY n."createdAt", n."id";

\echo '4. summary'
SELECT
  (SELECT count(*) FROM "profile_notes")::int AS "profileNotes",
  (SELECT count(*) FROM "candidate_stage_notes")::int AS "stageNotes",
  (SELECT count(*) FROM "candidate_stage_notes" n WHERE NOT EXISTS (SELECT 1 FROM "profile_notes" c WHERE c."sourceStageNoteId" = n."id"))::int AS "stageNotesNotCarried";

ROLLBACK;
