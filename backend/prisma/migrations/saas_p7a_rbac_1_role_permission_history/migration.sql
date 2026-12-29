-- Phase 7A-RBAC Package A — D-07 / REV-078: durable grant and revocation
-- history for global role permissions (approval 1.1: "minimal additive schema
-- changes for D-07 grant and revocation history").
--
-- role_permission_changes — one row per EFFECTIVE change of one
-- (role, permission) grant: a grant that did not exist before, or the removal
-- of a grant that existed. A no-op (granting a held permission) writes no row.
-- The row is written in the SAME database transaction as the grant change and
-- its audit_logs entry, so the history is exactly the committed changes.
--
--   roleId / roleName              the global role (name kept for reports after
--                                  a role is hard-deleted);
--   permissionId / permissionName  the permission definition;
--   operation                      GRANT | REVOKE;
--   previousState / newState       GRANTED | ABSENT (consistent with operation);
--   source                         the supported path that made the change:
--     FRESH_INSTALL     P1, empty installation, approved defaults
--     ROLE_INIT         P3, a role that did not exist, approved defaults
--     ROLE_CREATE       POST /roles (platform operator)
--     ROLES_UI          PATCH /roles/:id (platform operator)
--     CHANGE_SET        P5, a reviewed, approved change set
--     ROLE_HARD_DELETE  recycle-bin hard delete / cleanup of a deleted role
--   actorId                        the user who made it (NULL for a tool run);
--   approvalRef / changeSetId / changeSetChecksum / releaseSha
--                                  required for CHANGE_SET (CHECK);
--   scope                          always GLOBAL_ROLE: roles are platform-wide.
--                                  This table is NOT a tenant-specific grant
--                                  model and is never read by effective-
--                                  permission resolution; it does not touch
--                                  membership_permission_overrides.
--
-- No foreign keys on purpose: the history must survive the hard delete of a
-- role or a permission definition. Never updated or deleted by the
-- application. No history is invented for grants that existed before this
-- migration: their origin stays UNKNOWN in reconciliation reports.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never run
-- at start-up. No data is written.
BEGIN;

CREATE TABLE IF NOT EXISTS "role_permission_changes" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "permissionName" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "previousState" TEXT NOT NULL,
    "newState" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actorId" TEXT,
    "approvalRef" TEXT,
    "changeSetId" TEXT,
    "changeSetChecksum" TEXT,
    "releaseSha" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL_ROLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permission_changes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "role_permission_changes_role_permission_idx" ON "role_permission_changes"("roleId", "permissionId", "createdAt");
CREATE INDEX IF NOT EXISTS "role_permission_changes_changeSetId_idx" ON "role_permission_changes"("changeSetId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'role_permission_changes_chk') THEN
    ALTER TABLE "role_permission_changes" ADD CONSTRAINT "role_permission_changes_chk" CHECK (
      (("operation" = 'GRANT' AND "previousState" = 'ABSENT' AND "newState" = 'GRANTED')
        OR ("operation" = 'REVOKE' AND "previousState" = 'GRANTED' AND "newState" = 'ABSENT'))
      AND "source" IN ('FRESH_INSTALL', 'ROLE_INIT', 'ROLE_CREATE', 'ROLES_UI', 'CHANGE_SET', 'ROLE_HARD_DELETE')
      AND "scope" = 'GLOBAL_ROLE'
      AND length("roleName") BETWEEN 1 AND 200
      AND length("permissionName") BETWEEN 1 AND 200
      AND ("source" <> 'CHANGE_SET' OR ("approvalRef" IS NOT NULL AND "changeSetId" IS NOT NULL
           AND "changeSetChecksum" ~ '^[0-9a-f]{64}$' AND "releaseSha" ~ '^[0-9a-f]{40}$'))
      AND ("approvalRef" IS NULL OR length("approvalRef") BETWEEN 1 AND 200)
      AND ("changeSetId" IS NULL OR length("changeSetId") BETWEEN 1 AND 200));
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname = 'role_permission_changes_chk';
  IF n <> 1 THEN RAISE EXCEPTION 'P7A-RBAC-1: expected 1 check constraint, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'role_permission_changes_pkey', 'role_permission_changes_role_permission_idx', 'role_permission_changes_changeSetId_idx');
  IF n <> 3 THEN RAISE EXCEPTION 'P7A-RBAC-1: expected 3 indexes, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND conrelid = '"role_permission_changes"'::regclass;
  IF n <> 0 THEN RAISE EXCEPTION 'P7A-RBAC-1: role_permission_changes must carry no foreign key, found %', n; END IF;
END $$;

COMMIT;
