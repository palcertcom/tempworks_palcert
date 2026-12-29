-- =============================================================================
-- SEC-35 (Phase 3 Package A, BD-41-A) — tenant-isolated payroll locks
-- =============================================================================
-- The ONLY schema change authorized in Phase 3. Index changes on
-- "attendance_locked_periods"; no column, row, tenant stamp or other table is
-- changed. Historical rows (including NULL-tenant rows) are kept exactly as
-- they are: nothing is attributed, re-stamped, merged or deleted.
--
-- Before (phase 2.49 + boot DDL):
--   attendance_locked_periods_tenant_year_month_key  UNIQUE ("tenantId", year, month)
--       -> one lock per tenant and month: a second employee of the same
--          tenant cannot be locked in that month.
--   attendance_locked_periods_global_year_month_uq   UNIQUE (year, month) WHERE "tenantId" IS NULL
--       -> one NULL-tenant lock per month across ALL tenants and employees.
--   attendance_locked_periods_year_month_key         UNIQUE (year, month)  (recreated by the old boot DDL)
--       -> one lock per month in the whole database.
--
-- After:
--   attendance_locked_periods_employee_month_uq      UNIQUE ("employeeId", year, month) WHERE "employeeId" IS NOT NULL
--       -> at most one lock per employee and month, whatever its tenant stamp
--          (NULLS in "tenantId" cannot create duplicates: the key has no
--          nullable column inside the predicate).
--   attendance_locked_periods_tenant_month_uq        UNIQUE ("tenantId", year, month) WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL
--       -> at most one tenant-wide record per tenant and month.
--   attendance_locked_periods_legacy_global_month_uq UNIQUE (year, month) WHERE "employeeId" IS NULL AND "tenantId" IS NULL
--       -> the historical invariant "one legacy global row per month" is kept
--          for legacy global rows only (no longer for employee locks).
--   attendance_locked_periods_tenant_year_month_idx  ("tenantId", year, month)  (non-unique lookup index)
--
-- Safety:
--   * One transaction. The table is locked against concurrent writers for
--     the duration (SHARE ROW EXCLUSIVE: reads continue).
--   * A guard runs BEFORE any DDL: if existing rows violate the new
--     uniqueness, the migration raises an exception and changes nothing.
--     Resolve with the read-only preflight report
--     (scripts/saas/sec35/attendance-lock-preflight.sql) and the operator
--     alternatives in doc 47 — never automatically.
--   * Idempotent: re-running it on a migrated database is a no-op, and the
--     final check verifies the exact definition of every index it relies on.
--   * Not executed against production by this change (separately authorized
--     operation; doc 47).
-- =============================================================================

BEGIN;

LOCK TABLE "attendance_locked_periods" IN SHARE ROW EXCLUSIVE MODE;

-- 1) Guard: refuse before any change when the data cannot satisfy the new uniqueness.
DO $$
DECLARE
  dup_employee int;
  dup_tenant   int;
  dup_global   int;
BEGIN
  SELECT count(*) INTO dup_employee FROM (
    SELECT 1 FROM "attendance_locked_periods"
     WHERE "employeeId" IS NOT NULL
     GROUP BY "employeeId", "year", "month" HAVING count(*) > 1) d;
  SELECT count(*) INTO dup_tenant FROM (
    SELECT 1 FROM "attendance_locked_periods"
     WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL
     GROUP BY "tenantId", "year", "month" HAVING count(*) > 1) d;
  SELECT count(*) INTO dup_global FROM (
    SELECT 1 FROM "attendance_locked_periods"
     WHERE "employeeId" IS NULL AND "tenantId" IS NULL
     GROUP BY "year", "month" HAVING count(*) > 1) d;
  IF dup_employee + dup_tenant + dup_global > 0 THEN
    RAISE EXCEPTION 'SEC-35 migration refused before any change: % duplicate employee-month group(s), % duplicate tenant-month group(s), % duplicate legacy-global month group(s). Run the read-only preflight report (scripts/saas/sec35/attendance-lock-preflight.sql) and resolve them as described in doc 47. Nothing was changed.',
      dup_employee, dup_tenant, dup_global
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;

-- 2) Remove the uniqueness that made locks of different employees / tenants collide.
ALTER TABLE "attendance_locked_periods" DROP CONSTRAINT IF EXISTS "attendance_locked_periods_tenant_year_month_key";
DROP INDEX IF EXISTS "attendance_locked_periods_tenant_year_month_key";
ALTER TABLE "attendance_locked_periods" DROP CONSTRAINT IF EXISTS "attendance_locked_periods_year_month_key";
DROP INDEX IF EXISTS "attendance_locked_periods_year_month_key";
DROP INDEX IF EXISTS "attendance_locked_periods_global_year_month_uq";

-- 3) The corrected uniqueness model.
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_locked_periods_employee_month_uq"
  ON "attendance_locked_periods" ("employeeId", "year", "month")
  WHERE "employeeId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_locked_periods_tenant_month_uq"
  ON "attendance_locked_periods" ("tenantId", "year", "month")
  WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_locked_periods_legacy_global_month_uq"
  ON "attendance_locked_periods" ("year", "month")
  WHERE "employeeId" IS NULL AND "tenantId" IS NULL;

CREATE INDEX IF NOT EXISTS "attendance_locked_periods_tenant_year_month_idx"
  ON "attendance_locked_periods" ("tenantId", "year", "month");

-- 4) Verify the resulting definitions from the catalog (an index of the same
--    name with another definition, or a surviving old unique index, fails the
--    migration and rolls everything back).
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(name, ', ') INTO bad FROM (VALUES
    ('attendance_locked_periods_employee_month_uq',      'CREATE UNIQUE INDEX attendance_locked_periods_employee_month_uq ON attendance_locked_periods USING btree ("employeeId", year, month) WHERE ("employeeId" IS NOT NULL)'),
    ('attendance_locked_periods_tenant_month_uq',        'CREATE UNIQUE INDEX attendance_locked_periods_tenant_month_uq ON attendance_locked_periods USING btree ("tenantId", year, month) WHERE (("employeeId" IS NULL) AND ("tenantId" IS NOT NULL))'),
    ('attendance_locked_periods_legacy_global_month_uq', 'CREATE UNIQUE INDEX attendance_locked_periods_legacy_global_month_uq ON attendance_locked_periods USING btree (year, month) WHERE (("employeeId" IS NULL) AND ("tenantId" IS NULL))')
  ) AS expected(name, def)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_indexes i
     WHERE i.tablename = 'attendance_locked_periods' AND i.schemaname = current_schema() AND i.indexname = expected.name
       AND regexp_replace(regexp_replace(i.indexdef, '\s+', ' ', 'g'), ' ON \S+\.attendance_locked_periods ', ' ON attendance_locked_periods ') = expected.def);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'SEC-35 migration: unexpected definition for %', bad;
  END IF;

  SELECT string_agg(c.relname, ', ') INTO bad
    FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid
   WHERE x.indrelid = '"attendance_locked_periods"'::regclass AND x.indisunique AND NOT x.indisprimary
     AND c.relname NOT IN ('attendance_locked_periods_employee_month_uq',
                           'attendance_locked_periods_tenant_month_uq',
                           'attendance_locked_periods_legacy_global_month_uq');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'SEC-35 migration: unexpected unique index(es) remain on attendance_locked_periods: %', bad;
  END IF;
END $$;

COMMIT;
