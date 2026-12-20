-- =============================================================================
-- SEC-35 — READ-ONLY preflight report for attendance_locked_periods
-- =============================================================================
-- Run BEFORE migration saas_sec35_attendance_lock_isolation, inside a
-- read-only transaction (the runner attendance-lock-preflight.mjs does
-- `BEGIN READ ONLY`). Every statement is a SELECT; nothing is written,
-- attributed or repaired. Each section returns rows tagged with `section`.
-- Personal data: only ids, counts, months and tenant ids are returned (no
-- names, e-mails or reasons).
-- =============================================================================

-- S1 — totals by lock kind and tenant stamp
SELECT 'S1_kinds' AS section,
       CASE WHEN "employeeId" IS NOT NULL THEN 'EMPLOYEE'
            WHEN "tenantId" IS NOT NULL THEN 'TENANT_WIDE'
            ELSE 'LEGACY_GLOBAL' END AS kind,
       ("tenantId" IS NULL) AS null_tenant,
       count(*) AS locks
  FROM "attendance_locked_periods"
 GROUP BY 2, 3
 ORDER BY 2, 3;

-- S2 — duplicate employee-month groups (block the migration)
SELECT 'S2_duplicate_employee_month' AS section, "employeeId", "year", "month",
       count(*) AS locks, array_agg("id" ORDER BY "lockedAt") AS lock_ids,
       array_agg(coalesce("tenantId", '(null)') ORDER BY "lockedAt") AS tenant_stamps
  FROM "attendance_locked_periods"
 WHERE "employeeId" IS NOT NULL
 GROUP BY "employeeId", "year", "month" HAVING count(*) > 1
 ORDER BY "year", "month", "employeeId";

-- S3 — duplicate tenant-wide groups (block the migration)
SELECT 'S3_duplicate_tenant_month' AS section, "tenantId", "year", "month",
       count(*) AS locks, array_agg("id" ORDER BY "lockedAt") AS lock_ids
  FROM "attendance_locked_periods"
 WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL
 GROUP BY "tenantId", "year", "month" HAVING count(*) > 1;

-- S4 — duplicate legacy global groups (block the migration)
SELECT 'S4_duplicate_legacy_global_month' AS section, "year", "month",
       count(*) AS locks, array_agg("id" ORDER BY "lockedAt") AS lock_ids
  FROM "attendance_locked_periods"
 WHERE "employeeId" IS NULL AND "tenantId" IS NULL
 GROUP BY "year", "month" HAVING count(*) > 1;

-- S5 — employee locks whose employee row does not exist (no FK on employeeId)
SELECT 'S5_missing_employee' AS section, l."id" AS lock_id, l."employeeId", l."tenantId", l."year", l."month"
  FROM "attendance_locked_periods" l
 WHERE l."employeeId" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "employees" e WHERE e."id" = l."employeeId");

-- S6 — employee locks on soft-deleted employees (informational)
SELECT 'S6_deleted_employee' AS section, l."id" AS lock_id, l."employeeId", l."tenantId", l."year", l."month"
  FROM "attendance_locked_periods" l JOIN "employees" e ON e."id" = l."employeeId"
 WHERE e."deletedAt" IS NOT NULL;

-- S7 — attribution of every employee lock against its employee's owner
--       tenant (own stamp, else agency's), as the application sees it.
SELECT 'S7_attribution' AS section,
       CASE
         WHEN e."id" IS NULL THEN 'MISSING_EMPLOYEE'
         WHEN e."tenantId" IS NOT NULL AND a."tenantId" IS NOT NULL AND e."tenantId" <> a."tenantId" THEN 'EMPLOYEE_OWNER_CONFLICT'
         WHEN coalesce(e."tenantId", a."tenantId") IS NULL THEN 'EMPLOYEE_OWNER_UNKNOWN'
         WHEN l."tenantId" IS NULL THEN 'LEGACY_NULL_STAMP'
         WHEN l."tenantId" = coalesce(e."tenantId", a."tenantId") THEN 'CONSISTENT'
         ELSE 'CONFLICTING_STAMP'
       END AS attribution,
       count(*) AS locks
  FROM "attendance_locked_periods" l
  LEFT JOIN "employees" e ON e."id" = l."employeeId"
  LEFT JOIN "agencies" a ON a."id" = e."agencyId"
 WHERE l."employeeId" IS NOT NULL
 GROUP BY 2 ORDER BY 2;

-- S8 — the individual rows behind the non-consistent attribution classes
SELECT 'S8_attribution_rows' AS section, l."id" AS lock_id, l."employeeId", l."tenantId" AS lock_tenant,
       coalesce(e."tenantId", a."tenantId") AS employee_owner_tenant, l."year", l."month",
       CASE
         WHEN e."id" IS NULL THEN 'MISSING_EMPLOYEE'
         WHEN e."tenantId" IS NOT NULL AND a."tenantId" IS NOT NULL AND e."tenantId" <> a."tenantId" THEN 'EMPLOYEE_OWNER_CONFLICT'
         WHEN coalesce(e."tenantId", a."tenantId") IS NULL THEN 'EMPLOYEE_OWNER_UNKNOWN'
         ELSE 'CONFLICTING_STAMP'
       END AS attribution
  FROM "attendance_locked_periods" l
  LEFT JOIN "employees" e ON e."id" = l."employeeId"
  LEFT JOIN "agencies" a ON a."id" = e."agencyId"
 WHERE l."employeeId" IS NOT NULL
   AND (e."id" IS NULL
        OR (e."tenantId" IS NOT NULL AND a."tenantId" IS NOT NULL AND e."tenantId" <> a."tenantId")
        OR coalesce(e."tenantId", a."tenantId") IS NULL
        OR (l."tenantId" IS NOT NULL AND l."tenantId" <> coalesce(e."tenantId", a."tenantId")));

-- S9 — tenant-wide locks whose tenant does not exist
SELECT 'S9_tenant_wide_unknown_tenant' AS section, l."id" AS lock_id, l."tenantId", l."year", l."month"
  FROM "attendance_locked_periods" l
 WHERE l."employeeId" IS NULL AND l."tenantId" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "tenants" t WHERE t."id" = l."tenantId");

-- S10 — legacy global rows (no tenant, no employee): semantics pending (BD-41)
SELECT 'S10_legacy_global' AS section, l."id" AS lock_id, l."year", l."month", l."lockedAt"
  FROM "attendance_locked_periods" l
 WHERE l."employeeId" IS NULL AND l."tenantId" IS NULL
 ORDER BY l."year", l."month";

-- S11 — existing indexes and constraints on the table
SELECT 'S11_indexes' AS section, i.indexname, regexp_replace(i.indexdef, '\s+', ' ', 'g') AS indexdef
  FROM pg_indexes i
 WHERE i.tablename = 'attendance_locked_periods' AND i.schemaname = current_schema()
 ORDER BY i.indexname;

SELECT 'S12_constraints' AS section, c.conname, c.contype::text, pg_get_constraintdef(c.oid) AS definition
  FROM pg_constraint c
 WHERE c.conrelid = '"attendance_locked_periods"'::regclass
 ORDER BY c.conname;
