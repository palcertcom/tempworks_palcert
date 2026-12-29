-- =============================================================================
-- SEC-35 — recovery script (NOT a restore of the previous index shape)
-- =============================================================================
-- Use ONLY when one of the new partial unique indexes itself must be taken
-- out (for example a definition problem found after the migration), as
-- described in doc 47 §6. It removes the three SEC-35 unique indexes and
-- leaves the table WITHOUT lock uniqueness; it deliberately does NOT
-- recreate any of the pre-SEC-35 indexes:
--   * UNIQUE ("tenantId", year, month)               — one lock per tenant-month
--   * UNIQUE (year, month) WHERE "tenantId" IS NULL  — one NULL-tenant lock per month for ALL tenants
--   * UNIQUE (year, month)                           — one lock per month in the whole database
-- because each of them lets one tenant's lock prevent another tenant (or
-- another employee) from being locked. Without uniqueness a duplicate lock is
-- harmless for enforcement (any matching employee lock blocks the write); the
-- application refuses duplicates itself under its advisory lock.
--
-- The application must NOT be rolled back to a version before SEC-35 together
-- with this script: that would restore the cross-tenant lock management paths.
-- Rows are never changed.
-- =============================================================================

BEGIN;
DROP INDEX IF EXISTS "attendance_locked_periods_employee_month_uq";
DROP INDEX IF EXISTS "attendance_locked_periods_tenant_month_uq";
DROP INDEX IF EXISTS "attendance_locked_periods_legacy_global_month_uq";
COMMIT;
