# 44 — SEC-35 Payroll Lock Remediation

**Decision:** BD-41-A (approved 2026-12-05; partial approval of BD-41, see `46` §5).
**Status:** implemented and verified on the branch and on disposable local databases. **Still release-blocking**: the production migration, the production preflight and production verification are not authorized (§11).
**Commits:** `fdf2433` (authorization and fail-closed checks), `8e77e5b` (migration and preflight), `7ed6be2` (serialisation), `c42a7d8` (UI and translations), `bcb4fde` (tests, legacy harness, migration validation).
**Migration validation and recovery:** `47`.

---

## 1. Original defect

Payroll locks (`attendance_locked_periods`) freeze an employee's attendance for a month. At `fe23b08`, the service decided lock scope from the **tenant pilot flag**, not from the caller:

- **Pilot flag off (the production configuration):**
  - `listLockedPeriods`, `lockPeriod` and `unlockPeriod` all worked on rows with `tenantId = NULL`, which every tenant shares. Any tenant's lock-capable user could list them (with the locker's e-mail address), create them, and remove them, including a lock that protected another tenant's employee.
  - `lockPeriod` accepted any `employeeId` without checking that the employee belonged to the caller's tenant. A tenant could freeze another tenant's payroll month.
- **`isPeriodLocked` failed open.** The lookup was `(tenantId from the pilot scope, year, month, employeeId)`, so a lock stamped with another tenant did not protect the employee, and a lookup error read as "not locked".
- **Uniqueness collided across employees and tenants:**
  - `UNIQUE ("tenantId", year, month)` allowed one lock per tenant and month, so a second employee of the same tenant could not be locked.
  - `UNIQUE (year, month) WHERE "tenantId" IS NULL` allowed one NULL-tenant lock per month for all tenants together.
  - The boot DDL recreated `UNIQUE (year, month)` on every start: one lock per month in the whole database. One tenant's lock therefore stopped every other tenant from locking that month.
- **No serialisation.** A write that had already passed the lock check could commit after the lock was created, and two lock requests could race.

## 2. Root cause

Three causes combined:

1. Lock scoping was tied to the tenant-pilot feature flag rather than to the authenticated caller.
2. The original "one global lock per month" model was extended twice without removing its uniqueness: Phase 2.49 added tenants and Phase 2C added employees. The boot DDL kept restoring the oldest shape.
3. The lock check and the write ran in separate statements with no shared lock, and an error in the check read as "unlocked".

## 3. Lock paths investigated (A1)

The investigation covered every lock path:

- **Controller endpoints:**
  - `GET /attendance/locked-periods`
  - `POST /attendance/locked-periods`
  - `DELETE /attendance/locked-periods/:id`
- **Every attendance mutation that must respect a lock:**
  - create, update, delete, reset
  - bulk create
  - bulk apply (`skipped_locked`)
- **Elsewhere:**
  - the attendance sheet UI (badge, banner, lock modal)
  - the boot DDL in `main.ts`
  - the Phase 2.49 migration
  - the legacy harness `phase2/attendance-lock-period-isolation.ts`

Finance transactions do not consult attendance locks; whether they should is pending (BD-41).

## 4. Authorization changes

- **Caller:** every lock operation takes the authenticated caller.
  - Scope is the session tenant.
  - A caller without a tenant is refused (`ATTENDANCE.LOCK_TENANT_REQUIRED`).
  - Platform principals act under per-operation platform authority.
- **Creating a lock:**
  - An employee lock is stamped with the **employee's owner tenant** (own stamp, else agency tenant).
  - An owner that cannot be resolved unambiguously is refused (`ATTENDANCE.LOCK_OWNER_UNRESOLVED`); nothing is guessed.
  - Locking another tenant's employee is refused (404/403, never a row written).
- **Attribution policy** (`attendance-lock.policy.ts`), seen from tenant T:

  | Attribution | Meaning | Visible to T | T may remove | Enforced |
  |---|---|---|---|---|
  | TENANT | stamped T, employee is T's | yes | yes | yes |
  | LEGACY | NULL stamp, employee is T's | yes | yes (not re-stamped) | yes |
  | CONFLICT | stamped with another tenant, employee is T's | yes, without foreign reason or identity | no (platform only) | yes |
  | FOREIGN | anything else | no | no | for its own tenant |

- **Removing a lock:**
  - Removing a lock that is not T's answers 404.
  - A tenant-wide record can be removed only by its own tenant.
  - Legacy global rows (no tenant, no employee) are visible to and removable by platform principals only.
- **Responses:** `lockedBy` no longer carries an e-mail address. Each lock carries `scope`, `attribution` and `manageable`.
- **Audit:** `ATTENDANCE_PERIOD_LOCKED` / `UNLOCKED` entries carry the actor and the lock's tenant.
- **Fail closed:**
  - A lock-state lookup error refuses the write (503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE`), and nothing is written.
  - Any employee lock blocks writes, whatever its tenant stamp.
- **Superseded in Phase 4 (BD-41-B, approved 2026-12-05):** a tenant-wide record now blocks every attendance change for every employee whose authoritative tenant is the lock's tenant. It never affects another tenant. The effective policy, the advisory-lock order and the tests are in `48` §2 (A2). Before Phase 4 a tenant-wide record did not block individual entries (Phase 2C #33). Historical global-lock semantics and attribution, and how finance relates to payroll locks, remain pending (BD-41 remainder).

## 5. Schema changes

The only schema change in Phase 3 is migration `backend/prisma/migrations/saas_sec35_attendance_lock_isolation/`:

- **Indexes:** only indexes of `attendance_locked_periods` change. No column, no row, no tenant stamp and no other table is touched.
- **`schema.prisma`:** `@@unique([tenantId, year, month])` becomes `@@index([tenantId, year, month], map: "attendance_locked_periods_tenant_year_month_idx")`. Prisma cannot express partial unique indexes, so they are documented in a comment.
- **`main.ts`:** the boot no longer recreates `UNIQUE (year, month)`.

## 6. Exact migration SQL

`migration.sql`:

```sql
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
```

Recovery script `migration.down.sql` (not a restore of the old shape; see `47` §6):

```sql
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
```

## 7. Constraints before and after

| | Before (`fe23b08`) | After |
|---|---|---|
| Employee locks | at most one lock per **tenant**-month (`UNIQUE(tenantId, year, month)`); with the boot index, one per month **database-wide** | at most one lock per **employee**-month, whatever the stamp (`employee_month_uq`) |
| Several employees, same tenant-month | impossible | allowed |
| Two tenants, same month | blocked by the boot `UNIQUE(year, month)` | independent |
| Tenant-wide record | collided with employee locks of the same tenant-month | one per tenant-month (`tenant_month_uq`), coexists with employee locks |
| Legacy global row (no tenant, no employee) | one NULL-tenant row per month (shared by all tenants) | one per month (`legacy_global_month_uq`), platform-only |
| Lookup index | the unique itself | non-unique `tenant_year_month_idx` |

## 8. Local migration results

Run on 2026-12-05 on a disposable loopback PostgreSQL 16 cluster, with synthetic rows only:

```
node scripts/saas/sec35/migration-validation.mjs --admin=<disposable loopback cluster>
```

Result: **62/62 PASS**. Upgrades were tested from three historical shapes:

- U1: migration-built
- U2: `db push`-built
- U3: no boot index, cross-tenant months

Also covered: refused duplicates (D1), a wrong index definition (W1), idempotency (I1), recovery (R1) and concurrency (C1). Details and the clean-chain observation (K1) are in `47` §5. The security fixture's postconditions require exactly the three unique indexes on every run of the suite.

## 9. Historical data limitations

- No row is re-stamped, merged, attributed or deleted. NULL-tenant employee locks stay NULL, are enforced, and are managed by the employee's current tenant (LEGACY).
- Rows whose stamp contradicts the employee's tenant (CONFLICT) stay enforced and can be removed by platform principals only.
- Legacy global rows keep their historical meaning, which is pending (BD-41). Since Phase 2C they no longer block per-employee writes.
- **Duplicates refuse the migration.** If production holds duplicate employee-months, tenant-months or legacy months, the migration stops before any change. Resolving them is a data-remediation decision (BD-09 / BD-41), not an automatic step. The read-only preflight (`scripts/saas/sec35/attendance-lock-preflight.sql` / `.mjs`) reports:
  - duplicates
  - attribution classes
  - missing or deleted employees
  - legacy rows
  - the current indexes
- Locks of deleted or missing employees stay as they are.

## 10. Concurrency guarantees

- Every attendance mutation and every lock or unlock for an employee runs in **one transaction**. It first takes a transaction-scoped advisory lock per employee-month: shared for writes, exclusive for lock changes, taken in month order. Consequences:
  - A lock cannot be created while a write that has passed its check is in flight.
  - A write cannot slip past a lock being created.
- The employee row is re-read `FOR SHARE` and its owner tenant re-checked:
  - 409 `ATTENDANCE.EMPLOYEE_CHANGED` on a concurrent reassignment
  - 404 when the employee was deleted
- The caller's membership is re-read `FOR SHARE` inside the transaction. A membership revoked while the request waited refuses the write (`AUTH.TENANT_ACCESS_REVOKED`).
- **Duplicate concurrent lock requests:** exactly one succeeds and the rest get 409 `ATTENDANCE.PERIOD_ALREADY_LOCKED`. The unique index is the backstop.
- **Evidence:**
  - `PAY-LOCK-CONCURRENT-LOCKS-01` (parallel requests)
  - `PAY-LOCK-CONCURRENT-WRITES-01` (writes racing a lock under a held advisory lock)
  - `PAY-LOCK-REVOKED-RACE-01`
  - validation scenario C1 (8 parallel inserts: 1 wins, 7 unique violations)

## 11. Tests

- **HTTP:** `29-phase3-payroll-locks.test.mjs`, 18 tests (`PAY-LOCK-*`), run against the production-mode fixture:
  - cross-tenant lock, list, unlock and block
  - own-employee protection on every write path
  - several employees per tenant-month; independent tenants
  - duplicates through the API and through direct insert
  - concurrency; revoked membership; lookup failure (503, nothing written)
  - tenantless callers; legacy and conflicting stamps
  - platform operations; audit; the Finance role
- **Self-test:** `selftest/attendance-lock.selftest.mjs`.
- **Legacy harness:** `phase2/attendance-lock-period-isolation.ts`, 13/13. It was realigned to the caller-aware API, and each changed expectation is marked.
- **Migration validation:** 62/62.

## 12. Remaining operational steps (not authorized)

1. Run the read-only preflight against production, under a separate authorization.
2. Resolve any blockers under an approved remediation decision (BD-09 / BD-41).
3. Apply the migration in a maintenance window, following `47` §4. Run it without psql's `-1` option; the file is already one transaction (REV-057).
4. Verify after the migration (`47` §4.4).
5. Deploy the application version that contains SEC-35. It must not run against the old index shape for longer than the window.
6. Monitor: 409 `PERIOD_ALREADY_LOCKED`, 503 `LOCK_STATE_UNAVAILABLE`, and any refused migration.

## 13. Safe recovery plan

See `47` §6. In short:

- If the migration refuses, nothing has changed; investigate with the preflight.
- If a problem is found afterwards, first enter maintenance mode: no lock changes, no attendance writes and no other writer of `attendance_locked_periods`. Then run the recovery script. It removes only the new unique indexes and never restores a cross-tenant unique. Run it without psql's `-1` option, because the script has its own transaction. Re-apply the migration and verify it before leaving maintenance mode (Phase 4 correction, REV-057; `47` §6.1).
- The application is **not** rolled back to a pre-SEC-35 version, because that would restore the cross-tenant lock paths.

## 14. Release-blocker status

| Item | Status |
|---|---|
| Code defect (authorization, fail-open, serialisation) | Fixed on the branch, tested |
| Schema defect (uniqueness) | Migration written and locally validated |
| Production preflight | **Not run** (no production access authorized) |
| Production migration | **Not authorized** |
| Production verification | **Pending** |
| Historical NULL-tenant / global semantics, finance and locks | **Pending** (BD-41 remainder) |
| Tenant-wide lock enforcement (BD-41-B, Phase 4) | Implemented and verified: `41-phase4-tenant-payroll-lock` (8), lock self-test, legacy `phase249` 13/13, negative controls NC-06A/B (`49`) |
| Local re-validation at the Phase 4 tree | `sec35/migration-validation.mjs` 62/62 (`49` §6) |
| Financial mutations under the payroll lock (BD-41-C, Phase 6) | Implemented and verified (`64` §8): bulk financial creation and the individual create, update, soft delete, status change with a deduction, add and remove deduction of an employee record take the same advisory keys in the same order and are refused (400 `FINANCE.PERIOD_LOCKED`, fail closed 503 `FINANCE.LOCK_STATE_UNAVAILABLE`) by an employee lock or a tenant-wide lock of the employee's authoritative tenant. No new lock table; `LEGACY_GLOBAL` rows not reinterpreted. Tests `P6-BULK-LOCK-EMPLOYEE-01`, `-LOCK-TENANT-01`, `-LOCK-CONCURRENT-01`, `P6-FIN-LOCK-INDIVIDUAL-01`; NC-28, NC-29; browser P6BR-13 (`61`) |
| Remaining BD-41 decisions | Historical global-lock semantics and attribution; payroll-exempt transaction types (all employee records are treated as payroll-affecting) — **pending** |

**SEC-35 stays a release blocker until the operational migration and its production verification are separately authorized and completed.** A locally successful migration is not authorization to run it against production.
