# 47 — SEC-35 Migration Validation and Recovery

**Migration:** `backend/prisma/migrations/saas_sec35_attendance_lock_isolation/` (`migration.sql`, `migration.down.sql`). Full SQL and rationale: `44` §6.
**Authorization:** BD-41-A authorizes this schema change and its **local** validation on isolated synthetic databases. It does **not** authorize running it against production or any shared database. This document is the runbook for a future, separately authorized operation.

> A locally successful SEC-35 migration is not authorization to execute it against production.

---

## 1. Tools

| Tool | Purpose | Writes? |
|---|---|---|
| `scripts/saas/sec35/attendance-lock-preflight.sql` | Read-only report: S1 kinds; S2–S4 duplicate groups (blockers); attribution classes; missing or deleted employees; tenant-wide records of unknown tenants; legacy global rows; current indexes. Returns ids, counts, months and tenant ids only (no names, e-mails or reasons). | No (SELECT only) |
| `scripts/saas/sec35/attendance-lock-preflight.mjs --db=<url> [--out=<file>]` | Runs the report inside `BEGIN READ ONLY … ROLLBACK`, prints a summary and optionally writes JSON. | No (PostgreSQL rejects writes in the transaction) |
| `migration.sql` | One transaction: `LOCK TABLE … SHARE ROW EXCLUSIVE`, guard, drop the old uniques, create the new indexes, catalog verification. | Indexes only |
| `migration.down.sql` | Recovery: drops the three new unique indexes only (§6). | Indexes only |
| `scripts/saas/sec35/migration-validation.mjs --admin=<loopback cluster>` | Local validation on throw-away `sec35_val_*` databases (§5). It refuses non-loopback hosts and any other database name. | Only the databases it creates (dropped at the end) |

## 2. Guarantees of `migration.sql`

1. **Atomic.** Everything runs in one transaction; any error rolls everything back.
2. **Guard before DDL.** If any employee-month, tenant-month or legacy-global month is duplicated, it raises `unique_violation` with the counts **before** any index is dropped. Nothing changes.
3. **Rows untouched.** No `UPDATE`, `DELETE` or `INSERT`; no tenant stamp is attributed or rewritten.
4. **Verified result.** The final block compares each new unique index's definition with the catalog (`pg_indexes`). It fails, and rolls back, if a same-named index has another definition or if any other unique index (except the primary key) remains on the table.
5. **Idempotent.** A second run on a migrated database changes nothing and passes verification.
6. **Concurrency.** `SHARE ROW EXCLUSIVE` blocks concurrent writers to the table for the duration; reads continue. The table is small (a few rows per tenant-month), so the window is short.

## 3. Pre-conditions for a future production run (none met; not authorized)

- [ ] Separate written authorization for the operation (environment, window, operator).
- [ ] Verified backup and tested restore of the production database.
- [ ] Preflight run against production under that authorization; report archived.
- [ ] Every preflight blocker (S2–S4) resolved under an approved remediation decision (BD-09 / BD-41). **Never** by automatic deletion or merging.
- [ ] Application release containing SEC-35 ready to deploy right after the migration.
- [ ] Rollback owner named; this document reviewed.

## 4. Operational sequence (for the future, authorized operation)

1. **Preflight (read-only):** `node scripts/saas/sec35/attendance-lock-preflight.mjs --db=<url> --out=preflight-before.json`. Any blocker → stop.
2. **Maintenance window:** stop attendance writes, or accept that they wait on the table lock.
3. **Apply:** run `migration.sql` as one script **without** psql's `-1` / `--single-transaction` option, for example `psql -v ON_ERROR_STOP=1 -f migration.sql`, or `prisma migrate deploy` where the migration chain is in use. The file has its own `BEGIN` … `COMMIT`, so it is already one transaction. (Corrected in Phase 4, REV-057: the earlier example used `-1`. psql would then wrap the file in an outer transaction, the file's own `COMMIT` would end it early, and psql's final `COMMIT` would only warn. The example did not give the single transaction it suggested.) If it reports `SEC-35 migration refused before any change`, nothing changed: go back to step 1.
4. **Verify:**
   - `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'attendance_locked_periods'` shows exactly the three `*_uq` partial unique indexes, the primary key and the non-unique indexes.
   - The row count and a content hash equal the preflight values.
   - Rerun the preflight: zero blockers, attribution classes unchanged (`preflight-after.json`).
5. **Deploy** the SEC-35 application release. The old release's boot DDL recreated `UNIQUE (year, month)`; the new one does not. Do not run the old release against the migrated database.
6. **Smoke test** with a synthetic tenant: lock two employees in one month, then unlock one.
7. **Monitor:** 409 `ATTENDANCE.PERIOD_ALREADY_LOCKED`, 503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE`, refused writes in locked months.

## 5. Local validation results

Run on **2026-12-05** by `migration-validation.mjs` against a disposable loopback PostgreSQL 16 cluster, synthetic rows only, previous schema built from `fe23b08`: **62/62 PASS**.

| Scenario | What it shows | Result |
|---|---|---|
| U1 — upgrade, migration-built shape (phase 2.49 constraint + NULL-tenant partial + boot `UNIQUE(year, month)`) | The old uniques are present before. No blockers. Migration applies. Exactly the three new uniques remain; no old constraint survives. Rows unchanged (count + SHA-256). Attribution classes unchanged. Several employees per tenant-month allowed. Tenant-wide record coexists with employee locks. Other tenant independent. Duplicates refused (same stamp, NULL vs own stamp, foreign stamp, tenant-wide, legacy global). | 15/15 |
| U2 — upgrade, `db push`-built shape (index form of the tenant unique) | Same checks | 15/15 |
| U3 — upgrade without the boot index, same month in two tenants | Same checks | 15/15 |
| D1 — duplicates present | Preflight reports the three duplicate groups as blockers. Migration refused with `23505` before any change. Catalog and rows unchanged. Preflight wrote nothing. | 5/5 |
| W1 — an index with the expected name but another definition | Migration refused (`P0001`) and rolled back; the old uniques are still in place. | 2/2 |
| I1 — re-run on a migrated database | Succeeds; changes nothing | 1/1 |
| R1 — recovery script | Runs. Drops only the three SEC-35 uniques. Never restores a cross-tenant unique. Rows unchanged. Migration re-applies afterwards. | 5/5 |
| C1 — concurrency after the migration | 8 parallel inserts of one employee-month: 1 wins, 7 unique violations. 6 parallel locks of different employees of one tenant-month all succeed. Parallel tenant-wide locks: one per tenant. | 3/3 |
| K1 — clean chain (`prisma migrate deploy` on an empty database) | **Recorded, not a gate.** The pre-existing chain fails at its first folder migration, `profile_notes` (`relation "users" does not exist`), long before SEC-35. This is the known baseline limitation of the repository's migration chain. It is not caused or repaired by Phase 3 ("do not silently repair unrelated production migrations"). | recorded |

Further evidence:

- The security fixture applies the folder migrations including SEC-35. Its postconditions require the three unique indexes and no other unique index on the table, on every suite run.
- `prisma db push` was **not** used as evidence that the migration works. The fixture's `db push` diff is a diagnostic only.

## 6. Recovery

| Situation | Action |
|---|---|
| Migration refused (guard, `23505`) | Nothing changed. Run the preflight, decide remediation (BD-09 / BD-41), retry later. |
| Migration failed in verification (`P0001`) | Rolled back; nothing changed. Inspect the named index (a pre-existing object with that name) and fix it under the operation's authorization. |
| A problem with a new unique index after commit | **First put the system into maintenance mode:** no lock or unlock requests, no attendance writes, and no other application instance or job that writes `attendance_locked_periods` (Phase 4 correction, REV-057). Only then run `migration.down.sql` (drops only the three new unique indexes; it has its own `BEGIN` … `COMMIT`; run it with `psql -v ON_ERROR_STOP=1 -f migration.down.sql`, **without** `-1`). While the indexes are absent, uniqueness rests only on the current application's advisory locks. Any other writer, such as an older release, a script or a direct insert, could create duplicate rows unchecked. Enforcement itself is unaffected: any matching lock blocks writes. Re-apply `migration.sql` (R1 shows that it re-applies), run the preflight (zero blockers), and **only then** leave maintenance mode. |
| Application problem after deploy | Fix forward. **Do not** roll back to a pre-SEC-35 application release: it would restore the cross-tenant lock paths (`44` §1). **Do not** recreate any pre-SEC-35 unique (`UNIQUE(tenantId, year, month)`, the NULL-tenant `UNIQUE(year, month)`, `UNIQUE(year, month)`). Each of them lets one tenant or employee block another. |
| Data loss suspected | Restore from the pre-operation backup (pre-condition §3). The migration itself changes no rows (U1–U3 hashes). |

### 6.1 Phase 4 corrections (REV-057)

- §4 step 3 and §6: psql's `-1` option is no longer recommended for `migration.sql` or `migration.down.sql`. Each file has its own transaction.
- §6: maintenance mode is required **before** the unique indexes are removed, and lasts until they are back and verified.
- Phase 4 adds three further, independent migrations: `saas_tw006_contract_termination_document`, `saas_bd32_unified_profile_notes` and `saas_tw005_document_procurement` (`52`). The same rules apply: no `-1`, a read-only preflight first, and maintenance mode before any recovery script that removes a constraint.
- The SQL files of this migration are unchanged. Only the guidance was corrected.

## 7. Status

- Local migration: validated (62/62).
- Production preflight, migration and verification: **not performed, not authorized**. SEC-35 stays a release blocker (`36`).
- Historical NULL-tenant / global lock semantics and remediation: **pending** (BD-41 remainder, BD-09).
- Phase 4 re-validation at the final tree: 62/62 PASS (`49` §6). BD-41-B (tenant-wide lock enforcement) needed no schema change and uses this migration's partial unique indexes.
- Phase 6: BD-41-C reuses the lock rows and advisory keys for financial mutations and adds **no** schema change to `attendance_locked_periods`. The SEC-35 migration is still the first of the twelve pending migrations in the required order (`67` §8.1); its preflight, recovery and status above are unchanged. The Phase 6 fixture built with all folder migrations, including SEC-35, and reported `qualified` (`61` §1). Phase 6 migration recovery is in `65`.
