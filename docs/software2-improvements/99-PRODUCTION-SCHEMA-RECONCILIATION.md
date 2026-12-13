# 99 — Production schema drift: guarded reconciliation (R1)

| | |
|---|---|
| Status | **Proposed, for approval.** The correction is implemented and validated locally. It has not been run against any production system and does not run automatically. |
| Release candidate | **`b73df95a30ca579df47f218d8dd901dcfe1adaee`** (revision 2, §6.1: the plan failed on the restored production data with `field name must not be null`; fixed). Revision 1 was `9dc3a29`; the candidate before R1 was `81878e7`. Compared with `81878e7`, the non-docs changes are limited to release tooling (§6). No migration, expected catalog, manifest, Prisma schema or application file changed. |
| Problem | On the restored 2026-12-13 production backup (PostgreSQL 18.3), `release-migrate status` reports two failures. **VERIFY** fails with `PREFLIGHT_BLOCKED` on `saas_p7a_1_startup_schema_consolidation` (29 × `OBJECT_EXISTS_WITH_OTHER_DEFINITION`). **READINESS** fails with 249 findings. |
| Evidence received | `migration-status.json` (sha256 `6f37e8ae…fd2a`) and `production-schema-only.sql`, a pg_dump 18.3 schema-only dump (sha256 `b3f18b66…1e3f`). Neither is stored in the repository. Only definitions derived from the dump are committed. |
| Correction | A committed, reviewed spec (`backend/prisma/release/reconciliation/production-r1.json`, sha256 `60de91212bb94bd85057fe59f44a87643e9480b2d2728cf7d19b87bd8ec9b25b`; revision 1: `882d05f3…4fba`). It is applied by a guarded local-only tool (`backend/scripts/release/reconcile-production-schema.mjs`) in **one transaction**, **before** the unchanged `release-migrate upgrade`. |
| Result (validation) | Restored production schema plus synthetic data, PostgreSQL 18.3: the status before reproduces the report exactly (29 / 249). Then plan → apply → fingerprint **IDENTICAL** → `upgrade`: **14 / 14 `APPLIED_VERIFIED`** → `verify`: **readiness 0 findings**. |

## 1. Answer in short

1. **Not all 249 findings are pre-existing incompatibilities.** The count breaks down as follows:
   - **14** are `MIGRATION_NOT_APPLIED`: the history rows of the pending migrations;
   - **57** are objects that the 14 pending migrations create or correct themselves;
   - **178** are genuine pre-existing incompatibilities. The pending migrations neither create nor fix these.

   The 29 VERIFY blockers are a subset of the 178 (§2).
2. **Root cause.** The release's original-import baseline was **reconstructed by recipe** and was never captured from production. In the recipe, `prisma db push` created every table first, so the start-up DDL found the tables already present and did nothing. Production grew in the opposite order: start-up DDL and hand-written SQL created the tables, and Prisma never touched them. The release migration R1 contains that start-up DDL **verbatim**: `timestamptz`, `now()`, uuid, legacy names. Its expected catalog, however, was captured on the reconstructed baseline, where the same statements were no-ops. The migration text and its expected catalog therefore describe two different histories (§3).
3. **Minimum safe correction.** Reconcile production to the baseline definitions that the release (migrations, preflights, readiness and Prisma client) was built and tested against. Apply nothing else:
   - **172 operations** cover the 211 differences;
   - **32 production-only objects are retained unchanged**;
   - no guard is relaxed;
   - no migration, expected catalog or history row is changed;
   - no row is deleted, and no permission, membership or role row is touched (§4, §5).
4. **Second, independent blocker.** On PostgreSQL 18, every release migration that creates a table failed VERIFY: PG18 records `NOT NULL` as `pg_constraint` rows (`contype 'n'`). The fix excludes those rows from the catalog comparison. Nullability is still compared through each column's definition (§6).
5. **Approval needed for the decisions in §5:** A-1 to A-13.

## 2. Reproduction and classification

Reproduction is in `evidence/phase7a/reconciliation-r1/00-classification.json`. The production schema-only dump was restored into PostgreSQL 18.3 with the 13 historical history rows. Running `release-migrate status` on it gave:
- the **same 29 blockers**, identical kind, object and code;
- **249 readiness findings**, with the first 50 identical to the report.

The 14 `migration.sql` files were then applied without guards, for analysis only, and readiness was run again.

| Readiness code | Before | After the 14 migrations' SQL (analysis only) |
|---|---:|---:|
| MIGRATION_NOT_APPLIED (history) | 14 | 14 |
| TABLE_MISSING | 12 | 0 |
| COLUMN_MISSING | 24 | 0 |
| ENUM_MISSING | 1 | 0 |
| INDEX_MISSING | 33 | 22 |
| CONSTRAINT_MISSING | 69 | 60 |
| CONSTRAINT_INCOMPATIBLE | 28 | 28 |
| COLUMN_INCOMPATIBLE | 65 | 65 |
| ENUM_INCOMPATIBLE | 3 | 3 |
| **Total** | **249** | **192** = 14 + **178 genuine** |

Comparing the production catalog with the committed baseline catalog (`prisma/release/baseline/original-import-catalog.json`) gives **243 differences**. Both have **the same 88 tables and the same columns**; no table or column is missing on either side.

| Difference (path in catalog) | Count | Disposition |
|---|---:|---|
| Column definition differs | 65 | 65 ALTER_COLUMN (A-1 to A-5) |
| Enum labels differ | 3 | 2 ENUM_REORDER, 1 ENUM_ADD_VALUES (A-8) |
| FK with the same name, different action | 28 | REPLACE_FOREIGN_KEY (A-6) |
| Constraint missing in production | 60 | 40 ADD_FOREIGN_KEY (A-7); 11 present under a hand-written name with another action, REPLACE_FOREIGN_KEY (A-6); 9 present under another name, RENAME_CONSTRAINT (A-9) |
| Constraint only in production | 42 | the 11 + 9 old names above (they disappear with the replace/rename), **22 retained** |
| Index missing in production | 22 | 7 RENAME_INDEX, 6 implied by primary-key RENAME_CONSTRAINT, 9 ADD_INDEX (A-10; 3 new, 6 Prisma-named duplicates of legacy indexes that the baseline also has) |
| Index only in production | 20 | the 7 + 6 old names above, **7 retained** |
| Enum only in production | 3 | **retained** |
| **Total** | **243** | 172 operations; **32 retained** (Appendix B) |

All **178 reconciled definitions equal the final `expected-schema.json` definitions**: 178 / 178 were checked. The baseline was therefore the right pre-migration target. After reconciliation, `status` shows what a genuine baseline database shows: VERIFY waits on `saas_twp6_1` (`DEPENDENCY_MISSING`; the dependency is created by the pending `tw021`), and readiness reports 71 findings, 14 history + 57 objects. `notification_email_outbox` already exists in production, which is why this is one fewer than the 72 that a fresh baseline shows.

## 3. Why R1 contains historical DDL that differs from its own expectations

| Fact | Effect |
|---|---|
| The baseline recipe (`build-baseline.mjs`, revision `63527e8`) runs: `prisma db push` → `run-all-migrations.ts` → the 13 folder migrations → `runStartupMigrations` + PrismaService heal. | Every Prisma model exists **before** the start-up DDL runs, so its `CREATE TABLE IF NOT EXISTS …` / `ADD COLUMN IF NOT EXISTS …` do nothing. The baseline therefore has Prisma's definitions: `timestamp(3)`, `CURRENT_TIMESTAMP`, `ON UPDATE CASCADE`, Prisma constraint and index names, and the enum label order of `schema.prisma`. |
| R1 (`saas_p7a_1_startup_schema_consolidation/migration.sql`) was composed verbatim from the captured start-up statements (`compose-consolidation.mjs`). | Its text creates, for example, `application_drafts` and `financial_record_deductions` with `timestamptz` / `now()` and `employment_contracts.id uuid DEFAULT gen_random_uuid()`. |
| R1's expected catalog (`scripts/saas/migrate/expected/…consolidation.json`) and its preflight were captured by applying R1 **on the baseline**. | They expect the Prisma definitions. On production, where those same statements did create the tables, every such object is `OBJECT_EXISTS_WITH_OTHER_DEFINITION`. |
| `prisma db push` was never run on production. | Production lacks 40 Prisma foreign keys and the Prisma-named indexes, and its FKs created by hand-written SQL lack `ON UPDATE CASCADE`. |
| `pipelines` and related tables were renamed to `workflows` with `ALTER TABLE … RENAME`. | Their constraints and indexes kept the `pipeline*` names. |
| Enum labels were added over time with `ALTER TYPE … ADD VALUE`, which appends at the end. | `AttendanceStatus` and `CandidateProgressStatus` have a different order. The 9 `VEHICLE_*` `NotificationType` labels were never added. |

Neither the migrations nor the expected catalogs are wrong for the database they were validated on. The gap lies in the assumption that production equals the reconstructed baseline. The correct fix is to bring production onto that baseline once, explicitly and verifiably. The alternatives were rejected:
- editing applied history, or editing unapplied migrations;
- accepting variances in the preflight or readiness checks, which would weaken them;
- running `db push`.

## 4. Rule and scope

**Rule.** Every object the baseline defines must exist with the baseline definition. Production-only objects are retained unchanged. An object present under another name with the same definition is **renamed**, never recreated. The spec generator, `build-reconciliation-spec.mjs`, supports only the operation kinds listed in Appendix A and stops on anything else.

**The spec is exact.**
- It records every one of the 243 differences:
  - **before**: the observed production definition;
  - **after**: the baseline definition, or "retained".
- The tool refuses to act unless the live catalog differs from the baseline by **exactly** the 243 recorded differences (state `BEFORE`).
- After the transaction, the live catalog must differ by **exactly** the 32 retained objects (state `RECONCILED`). Anything else is `CATALOG_STATE_UNRECOGNISED`, and nothing is changed.

**Not in scope, and not done:**
- no history row is written (`_prisma_migrations` is never touched);
- no data cleanup;
- no backfill;
- no permission, role or membership change;
- no `prisma db push`;
- no change to any migration, expected catalog, manifest, Prisma schema or application code;
- no production connection.

## 5. Decisions that need approval

Every decision below is the release's existing definition, as built from `schema.prisma` and the baseline and tested in every gate. Approving the reconciliation means accepting that production adopts it.

| # | Change | Where | Business / data implication | Safeguard |
|---|---|---|---|---|
| **A-1** | **timestamptz → timestamp(3)**: 37 columns (e.g. `tenants.createdAt`, `tenant_memberships.*At`, `workflows.*`, `application_drafts.*`, `financial_record_deductions.createdAt` / `deductionDate`). **timestamp → timestamp(3)**: 5 columns (`applicants.approvedAt`, `users.approvedAt`, `agency_permission_overrides.createdAt` / `updatedAt`, `employee_agency_access.grantedAt`). | 42 ALTER_COLUMN | **Time zone:** each instant is converted explicitly with `AT TIME ZONE 'UTC'`, independently of the server or session `TimeZone`; the transaction also sets `TimeZone = 'UTC'`. This is how Prisma stores and reads every other `DateTime` (UTC wall clock in `timestamp(3)`), so the API returns the same instant before and after. **Precision:** values are **truncated** (`date_trunc('milliseconds', …)`) to milliseconds, which is all a JavaScript `Date` (and so the app) has ever seen. Truncation never moves a value forward (`23:59:59.9996` stays on its day; rounding would not). | The plan counts the values with sub-millisecond digits per column. Before conversion, the **exact original of every such value is copied** to `tempworks_reconciliation.r1_precision_archive` (row key + original typed value); the apply refuses unless the archive count equals the plan's count. `±infinity` is kept. Unique keys that contain a converted column are checked for collisions after truncation; R1 has none. |
| **A-2** | **Defaults:** `now()` → `CURRENT_TIMESTAMP` (identical value, the transaction start); `DEFAULT CURRENT_TIMESTAMP` / `now()` removed from 19 `updatedAt` columns; `employment_contracts.id` loses `gen_random_uuid()`; `maintenance_record_attachments.id` gains `gen_random_uuid()::text`; `notifications.severity` loses `'MEDIUM'`. | in ALTER_COLUMN | Prisma sets `@updatedAt` and `@default(uuid())` itself, and no application code inserts into these tables with raw SQL (checked). **Behaviour change:** a notification created without a severity (all non-vehicle notifications) now stores `NULL` instead of `'MEDIUM'`. The frontend does not read `notifications.severity`; vehicle notifications always set it. Existing rows are unchanged. `CURRENT_TIMESTAMP` on a `timestamp(3)` column uses the server `TimeZone`: **the production database's `TimeZone` must be UTC**, as it already must be for every existing Prisma column (`SHOW TimeZone`; DigitalOcean default `UTC`). | values of existing rows are untouched (fingerprint, §7) |
| **A-3** | **uuid → text**: `employment_contracts.id`, `maintenance_record_attachments.id`. | 2 ALTER_COLUMN | `USING id::text` keeps the canonical lower-case hyphenated form the app already receives. No foreign key or column references either id (checked in the catalog), so no dependent relationship changes. `notification_email_outbox.id` stays uuid, as expected. | fingerprint: identical canonical values |
| **A-4** | **text → enum**: `employee_workflow_assignments.status` → `"WorkflowAssignmentStatus"`, default `'ACTIVE'`. | 1 | none if every value is a label | check `enum-values` must be 0, otherwise refused (no mapping is invented) |
| **A-5** | **Nullability:** `users.preferredLanguage` and `users.timeZone` become nullable (`String?` in Prisma; defaults kept); `workshops.status` becomes `NOT NULL`. | 3 | Relaxing is lossless. Tightening needs no NULLs. | check `nulls` must be 0, otherwise refused; **no backfill** |
| **A-6** | **FK actions:** 39 foreign keys gain `ON UPDATE CASCADE` (11 of them are also renamed from their hand-written names). `candidate_delete_requests`: `candidateId` and `requestedById` change from `NO ACTION` to `ON DELETE RESTRICT`, and `reviewedById` changes from `NO ACTION` to `ON DELETE SET NULL`. | 39 REPLACE_FOREIGN_KEY | Ids are never updated by the app, so `ON UPDATE CASCADE` has no practical effect. RESTRICT vs NO ACTION: both refuse the delete (the constraints are not deferrable). **Behaviour change:** hard-deleting a user who **reviewed** a delete request now clears `reviewedById` instead of being refused. | orphan check on every replaced FK |
| **A-7** | **40 foreign keys added** (Appendix A): 21 `ON DELETE CASCADE`, 15 `SET NULL`, 4 `RESTRICT`. They include `attendance_records.employeeId` (CASCADE), `employment_contracts.employeeId` (RESTRICT), `tenant_memberships.tenantId`, `membership_roles` / `membership_permission_overrides` / `agency_memberships.membershipId` (CASCADE), and every workflow / candidate-stage table. | 40 ADD_FOREIGN_KEY | Integrity becomes enforced. **Behaviour change for hard deletes** (recycle-bin "delete permanently", System Admin cleanup): permanently deleting an employee now **deletes that employee's attendance records** (previously they were left orphaned) and is **refused** while employment contracts exist (RESTRICT). Soft deletes are unaffected. These are the release's tested semantics. | **orphan check per FK must be 0, otherwise the whole reconciliation is refused**: orphans are reported, never deleted |
| **A-8** | **Enum order:** `AttendanceStatus` becomes `PRESENT, ABSENT, OFF, VACATION, SICK, UNPAID_LEAVE, PAID_LEAVE, LATE, ON_LEAVE, HALF_DAY, HOLIDAY`; `CandidateProgressStatus` becomes `ACTIVE, IN_PROGRESS, COMPLETED, SKIPPED, BLOCKED` (type swap: same labels, new order, every column converted with `::text::`). `NotificationType` gains the 9 `VEHICLE_*` labels at the end. | 3 | Stored values are unchanged. Only `ORDER BY` / `<` / `>` on these columns change. The application never compares them, so only a **user-defined report sorted by an attendance or progress status** shows the new order. The `VEHICLE_*` labels are what the release's vehicle reminders insert; without them those inserts fail. | `enum-values` check; per-label row counts are in the plan |
| **A-9** | **16 renames** (9 constraints including 6 `pipeline*` primary keys and 3 `employee_workflow_stages_*` FKs; 7 indexes) | 16 | Names only. Prisma does not depend on them, except that they appear in error metadata. | exact before / after definitions |
| **A-10** | **9 indexes added**: 3 genuinely new (`applicants_jobAdId_idx`, `audit_logs_tenantId_createdAt_idx`, `idx_documents_created`) and 6 Prisma-named duplicates of existing legacy indexes, which the baseline also has. | 9 | additional write cost only; built inside the transaction | duplicate check for the one unique index |
| **A-11** | **32 production-only objects retained**: unique constraints backing the same unique indexes, 7 extra indexes, the FK `employee_agency_access_grantedById_fkey`, and the unused enums `VehicleStatus`, `VehicleType`, `WorkHistoryEventType`. | — | Readiness allows extra objects, and none blocks a migration. Removing them was not requested and is not needed. | must still be present, unchanged, afterwards |
| **A-12** | **New schema `tempworks_reconciliation`** with `r1_precision_archive` (A-1 originals) and `r1_runs` (spec sha, plan sha, release sha, evidence of the run). | — | Outside `public`: invisible to Prisma, readiness and the release catalog. Kept for audit; it travels with any backup of the database. | created in the same transaction |
| **A-13** | **PostgreSQL 18 catalog comparison:** the guarded executor and `lib/catalog.mjs` ignore `pg_constraint` rows with `contype = 'n'` (NOT NULL), which PostgreSQL 18 creates and PostgreSQL 16 does not. | release tooling (§6) | Without this, `upgrade` on the PostgreSQL 18 copy stops at the first table-creating migration with `VERIFY_FAILED`, although the table is correct. It is not a weakening: nullability remains compared exactly through each column's `is_nullable`, and every other constraint kind is compared as before. PG16 results are unchanged (157 / 157, 34 / 34). | nullability stays part of every column definition compared by preflight, VERIFY, readiness and R1 recognition |

## 6. What changed in the repository (RC `9dc3a29`, corrected in `b73df95`, §6.1)

| File | Change |
|---|---|
| `backend/prisma/release/reconciliation/production-r1.json` | **new**, the reviewed spec: 243 differences, 172 operations (330 statements), 167 data checks, 42 archive inserts (one per converted timestamp column), 32 retained objects. Regenerated deterministically (`build-reconciliation-spec.mjs`, byte-identical). |
| `backend/scripts/release/reconcile-production-schema.mjs` | **new**: `plan`, `apply --approve`, `fingerprint`, `compare` |
| `backend/scripts/release/build-reconciliation-spec.mjs`, `lib/reconciliation.mjs` | **new**: spec derivation from a local restore of a schema-only dump |
| `backend/scripts/release/tests/reconciliation-selftest.mjs`, `reconciliation.test.mjs` | **new**: synthetic validation (§7). Added to the CI `migrations` step. |
| `backend/scripts/saas/migrate/guarded-executor.mjs` | `objectCatalog` excludes `contype 'n'` (PostgreSQL 18 NOT NULL rows). Without this, every table-creating migration fails VERIFY on PG18 (reproduced: `saas_tw005_document_procurement`). The executor's other comparisons are unchanged, and nullability is still verified through `is_nullable`. **Approval: A-13.** |
| `backend/scripts/release/lib/catalog.mjs` | the same exclusion in `readCatalog`. The committed catalogs (captured on PG16) contain no such rows; PG16 output is unchanged. |
| `backend/scripts/release/release-migrate.mjs` | `checkRelease` and `historyState` exported (`export` keyword only) |
| `backend/scripts/ci/release-gate.sh` | runs the reconciliation self-test in `migrations` |

### 6.1 Revision 2 (`b73df95`): NULL in the enum label counts

**Defect (confirmed on the restored production data).** On revision 1, the read-only `plan` stopped with `INTERNAL_ERROR` `field name must not be null`, and no plan hash was produced. Nothing was changed: the plan runs in a read-only transaction.

The cause was the report-only `rows` check of a reordered enum, which counts the rows per label so that the effect of the new sort order is visible. It aggregated with `jsonb_object_agg(value, count)`. `attendance_records.interruptionStatus` is nullable and is NULL in 4,911 of 4,919 production rows, and a JSON key cannot be NULL. The synthetic fixture had a value in every row, which is why it was not caught. The same `rows` query exists for `attendance_records.status` and `candidate_stage_progress.status`. Those columns are NOT NULL, but they used the same query.

**Correction.** All changes are in release tooling; no data, migration, guard or application file is touched.

| Item | Change |
|---|---|
| `rows` checks (3) | Report `{"labels": {label: n, …}, "nulls": n, "total": n}`. NULL is counted separately and is never a label key. An empty table gives `{"labels": {}, "nulls": 0, "total": 0}`. These checks are report-only, as before; NULL values are neither blockers nor replaced. |
| Other aggregations | Reviewed. Every other check is `count(*)` (never NULL). The fingerprint hashes NULL explicitly (`jsonb_build_array`, `coalesce(md5(v), '-')`, `CASE … IS NULL`), and the archive and row counts use `count(*)`. `jsonb_object_agg` was used only in the 3 `rows` checks. |
| Check identifiers | Every check is now `<operation>/<kind>/<subject>`, for example `R1-001/rows/attendance_records.interruptionStatus` and `R1-069/orphans/agencies(managerId)`. Every check also names its `table` and `column` or `columns`, and its `index` where one applies. Revision 1 had 2 duplicate ids: `R1-001/enum-values` and `R1-001/rows`, each used for both `AttendanceStatus` columns. The generator and `loadSpec` now refuse a spec with a duplicate id or a check without a subject (`SPEC_INVALID`). |
| Diagnostics | A check query that fails is refused as **`CHECK_FAILED`**, with check id, kind, operation, table, column(s) and SQLSTATE. Database error messages in every refusal (`CHECK_FAILED`, `STATEMENT_FAILED`, `INTERNAL_ERROR`) have their quoted fragments replaced by `"…"`, because PostgreSQL quotes offending values there. The error DETAIL, which can contain key values, is never included. |
| Spec | Regenerated deterministically from the same schema-only restore (byte-identical twice): sha256 **`60de91212bb94bd85057fe59f44a87643e9480b2d2728cf7d19b87bd8ec9b25b`**. Compared with revision 1, only `checks` changed: the 3 `rows` queries and the ids and subjects of all checks. The 167 checks, 172 operations, 330 statements, archive, retained objects and recognised states are identical. |

The plan's check results and its hash therefore differ from any revision-1 plan, and the plan must be computed and reviewed again (§8.6).

### How the tool keeps the database safe (all fail-closed)

- **Guards:** the same as `release-migrate`:
  - `--local-only`;
  - `NODE_ENV` ≠ production;
  - loopback host **and** loopback server address;
  - a `tw_local_*` / `p<N>_val_*` database name, or `--allow-db`;
  - `--release-sha` equal to the checked-out HEAD, with unmodified release files;
  - a consistent manifest;
  - the **same advisory lock**, so it can never run concurrently with `release-migrate`.
- **History:** the 13 historical migrations must be applied with their approved checksums, and none of the release migrations; otherwise `UNKNOWN_BASE_HISTORY` / `RELEASE_MIGRATIONS_ALREADY_APPLIED`.
- **Plan (read-only, REPEATABLE READ):**
  - recognises the catalog state;
  - runs the 167 data checks (79 orphans, 1 NULL, 4 enum values, 1 duplicates, 42 sub-millisecond, 37 ±infinity, 3 label counts);
  - records the row counts of every table;
  - prints `planSha256`, which binds the spec, the database, the server version, the check results and the row counts.
- **Apply:**
  - requires `--approve=<planSha256>`;
  - takes `ACCESS EXCLUSIVE` locks on the 64 affected tables;
  - **recomputes the plan inside the transaction** and refuses on any difference;
  - archives the originals, then executes the 330 statements;
  - verifies the catalog equals the expected after-state, that **every table's row count is unchanged**, and that the archive is complete;
  - records the run, then commits.
- **Any error rolls everything back.** A partial state cannot be produced, and if one is found it is refused.
- **Repeatable:** on a reconciled database, `apply` and `plan` report `ALREADY_RECONCILED` and change nothing.
- **Fingerprint / compare:** for every table:
  - the row count;
  - per-column and per-row hashes over a canonical projection: timestamps as millisecond UTC text, uuid as text, enum as label, numeric and text exactly;
  - exact timestamp hashes.

  `compare` requires identical canonical hashes. Exact timestamp hashes may differ only where the original value had sub-millisecond digits and **exactly** that many originals are archived. Financial amounts, identifiers, document references, memberships and permissions are covered value by value.

## 7. Validation evidence

Evidence is in `docs/software2-improvements/evidence/phase7a/reconciliation-r1/`.

| Run | Result |
|---|---|
| **Reported failure reproduced** (`00b`) | Revision 1 (`9dc3a29`) on the production schema + synthetic rows with the confirmed `interruptionStatus` distribution (4,919 rows: 4,911 NULL, 8 non-NULL) returns exactly the reported output: `REFUSED`, `INTERNAL_ERROR`, `field name must not be null`, no plan hash. |
| **Production schema-only restore + synthetic rows with that distribution, PostgreSQL 18.3, the real CLI at RC `b73df95`, database `tw_local_cutover`** (files `01` – `12`) | status before: 29 blockers / 249 findings, as reported. Plan: `PLANNED`, 0 blockers, 167 checks with unique ids, 86 sub-millisecond values in 29 columns; `R1-001/rows/attendance_records.interruptionStatus` = `{"labels": {…8 rows}, "nulls": 4911, "total": 4919}`. Apply: `RECONCILED`. Compare: **IDENTICAL** (87 tables, 5,175 rows; 29 truncated columns, each fully archived). Apply again: `ALREADY_RECONCILED`. `upgrade`: OK, **14 / 14 APPLIED_VERIFIED**. `verify`: OK, **readiness 0**. Compare after upgrade: IDENTICAL, except `system_settings` (+12 missing keys inserted by R1; every existing row unchanged). Plan after upgrade: refused `RELEASE_MIGRATIONS_ALREADY_APPLIED`. |
| Self-test, `--source=template:<production schema restore>`, PG 18.3 (`21`) | **48 / 48 PASS** |
| Self-test, `--source=drift`, PG 18.3 (`20`) | **48 / 48 PASS**. The baseline + inverse spec reproduces the production catalog exactly (F-1), and **without reconciliation, the same 29 blockers / 249 findings** appear (F-2) and upgrade refuses (F-3). |
| Self-test, `--source=drift`, PG 16.15 (`22`, CI path) | **48 / 48 PASS** |
| Executor self-test (unchanged test) | PG 16.15: **157 / 157**. PG 18.3: 150 / 157, see the note below. |
| Release checks | `check-canonical` test PASS; `--selftests-only` 181 / 0; static checks 27 / 27 |

**Note on the PostgreSQL 18 executor self-test.** The 7 differences are tests that expect SQLSTATE `23503` when a row referenced by an `ON DELETE RESTRICT` foreign key is deleted. PostgreSQL 18 reports `23001 restrict_violation` instead. The delete is refused in both cases, and the Prisma pg adapter maps `23001` (`RestrictViolation`); no application code matches on either code. This is a test expectation tied to PG16, not a migration defect. It is left unchanged here (out of scope); see §10.

**Self-test scenarios.**
- **Fixture:** F-1 – F-6. F-6 reproduces the confirmed `attendance_records.interruptionStatus` distribution: 4,919 rows, 4,911 NULL, 8 non-NULL.
- **Positive path:** P-1 – P-15, P-1b, P-1c. These cover:
  - plan and apply, with the NULLs of `interruptionStatus` reported separately (P-1b) and every check id unique and attributed (P-1c);
  - the fingerprint identical before and after;
  - archive completeness and exactness;
  - the boundary value;
  - enum order;
  - idempotency;
  - no history write;
  - 14 / 14 migrations, then readiness 0;
  - no data lost;
  - memberships, permissions, identifiers, financial values and document references unchanged;
  - only `system_settings` gaining keys.
- **NULL handling (revision 2):**

  | # | Case | Outcome |
  |---|---|---|
  | Q-1 – Q-5 | each of the 3 `rows` queries on an empty table, all values NULL, mixed NULL and non-NULL, all values non-NULL, and the confirmed production distribution (4,911 NULL + 8 non-NULL) | exact `{labels, nulls, total}` |
  | Q-6 | control | the revision-1 query fails on the production distribution with `field name must not be null` and passes when no value is NULL |
  | Q-7 | all 167 checks on empty tables | PLANNED, no NULL result |
  | Q-8 | all 167 checks with every nullable column NULL (547 columns) | never refused, no NULL result; BLOCKED only by the expected `R1-067/nulls/workshops.status` |
  | Q-9 | a failing check | `CHECK_FAILED` with check id, operation, table, column and SQLSTATE; no row value |
  | Q-10 | an error message containing a value | redacted |
  | Q-11 | a duplicate check id | `SPEC_INVALID` |

- **Negative controls:**

  | # | Case | Outcome |
  |---|---|---|
  | NC-1 | orphan | BLOCKED |
  | NC-2 | NULL | BLOCKED |
  | NC-3 | invalid enum text | BLOCKED |
  | NC-4 / 4b | unexpected index / changed default | `CATALOG_STATE_UNRECOGNISED` |
  | NC-5 | wrong approval | `PLAN_NOT_APPROVED` |
  | NC-6 | data changed after approval | `PLAN_NOT_APPROVED` |
  | NC-7 / 7b | failure injected at statement 200 | full rollback, still `BEFORE`, no archive |
  | NC-8 | lock held | `RELEASE_LOCKED` |
  | NC-9 | missing `--local-only` / non-loopback host / non-local name / `NODE_ENV=production` | refused |
  | NC-10 | historical row missing | `UNKNOWN_BASE_HISTORY` |
  | NC-10b | apply after upgrade | refused |
  | NC-11 | CLI without `--release-sha` | refused |

  In every BLOCKED and refused case, nothing changed.

## 8. Windows procedure (PowerShell, Node.js, PostgreSQL 18; restored local copy only)

Assumptions:
- an existing clone, cloned with `core.autocrlf=false` (doc 98 §6), whose remote for this repository is named `release`. The commands run in its `backend` folder (here `D:\c\tempworks\release-81878e7\backend`);
- the restored backup is the local database `tw_local_cutover` on `127.0.0.1:55432`. The name must start with `tw_local_`;
- `psql.exe` from the PostgreSQL 18 installation is on `PATH`.

Adjust the first block of 8.2 if any of these differ.

Every command only reads or writes that loopback database, plus a local safety copy. **Stop at the first unexpected result** and send the evidence files. They contain counts, hashes, check ids, and table and column names only, never row values.

A plan that was refused, such as the revision-1 `INTERNAL_ERROR`, changed nothing: it runs in a read-only transaction. The restored database can be used as it is.

**8.1 Checkout of the corrected candidate and inputs.**

```powershell
cd D:\c\tempworks\release-81878e7\backend
git fetch release claude/tempworks-software2-improvements
git checkout --detach b73df95a30ca579df47f218d8dd901dcfe1adaee
git rev-parse HEAD
git status --porcelain
(Get-FileHash prisma\release\reconciliation\production-r1.json -Algorithm SHA256).Hash.ToLower()
node --input-type=module -e 'const m = await import(`./scripts/release/release-manifest.mjs`); const d = m.verifyManifest(); console.log(d.length ? JSON.stringify(d) : `MANIFEST OK`)'
```

Expected:
- HEAD is `b73df95a30ca579df47f218d8dd901dcfe1adaee`;
- `git status --porcelain` prints nothing;
- the spec hash is `60de91212bb94bd85057fe59f44a87643e9480b2d2728cf7d19b87bd8ec9b25b`;
- the last command prints `MANIFEST OK`.

`package.json` and `package-lock.json` are unchanged since `81878e7`, so the existing `node_modules` stays valid. Run `npm ci --no-audit --no-fund` only if it is missing.

**8.2 Session variables.** The password is asked once, kept only in this PowerShell session, and never written to a file or the command line.

```powershell
$RC   = 'b73df95a30ca579df47f218d8dd901dcfe1adaee'
$Port = 55432
$Db   = 'tw_local_cutover'
$U    = "postgresql://postgres@127.0.0.1:$Port/$Db"
$Ev   = 'D:\c\tempworks\evidence\r1-rev2'
New-Item -ItemType Directory -Force $Ev | Out-Null
if ($env:NODE_ENV -eq 'production') { throw 'NODE_ENV must not be production' }
$sec = Read-Host 'Local PostgreSQL password (127.0.0.1)' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $sec).Password
psql -h 127.0.0.1 -p $Port -U postgres -d $Db -XAtc "SHOW server_version; SHOW TimeZone"
psql -h 127.0.0.1 -p $Port -U postgres -d $Db -XAtc 'SELECT count(*), count(*) - count("interruptionStatus"), count("interruptionStatus") FROM attendance_records'
```

The last line prints counts only, for example `4919|4911|8`.

**8.3 Synthetic self-test on the same local server.** This step is recommended. It creates and drops only `tw_local_r1st_*` databases.

```powershell
node scripts/release/tests/reconciliation-selftest.mjs --server="postgresql://postgres@127.0.0.1:$Port/postgres" --local-only --evidence="$Ev\00-selftest.json"
```

Expected last line: `{"pass":48,"fail":0}`. The run includes the NULL scenarios Q-1 – Q-11 and the 4,911 / 8 distribution.

**8.4 Local safety copy (rollback point).** Close every other connection to `$Db` first.

```powershell
psql -h 127.0.0.1 -p $Port -U postgres -d postgres -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${Db}_pre_r1 TEMPLATE $Db"
```

**8.5 Before: status and integrity fingerprint.**

```powershell
node scripts/release/release-migrate.mjs status --db=$U --local-only --release-sha=$RC --evidence="$Ev\01-status-before.json"
$s = Get-Content "$Ev\01-status-before.json" -Raw | ConvertFrom-Json
"blockers=" + @(($s.steps | Where-Object step -eq 'VERIFY').refusal.detail.blockers).Count + " readiness=" + ($s.steps | Where-Object step -eq 'READINESS').failureCount
node scripts/release/reconcile-production-schema.mjs fingerprint --db=$U --local-only --out="$Ev\02-fingerprint-before.json"
```

Expected: `blockers=29 readiness=249`, and the fingerprint reports `"outcome": "OK"`.

**8.6 Plan (read-only) and review.**

```powershell
node scripts/release/reconcile-production-schema.mjs plan --db=$U --local-only --release-sha=$RC --out="$Ev\03-plan.json"
$p = Get-Content "$Ev\03-plan.json" -Raw | ConvertFrom-Json
$p.outcome; $p.planSha256; @($p.plan.blockers).Count; @($p.plan.checks).Count
$p.plan.checks | Where-Object { $_.kind -eq 'rows' } | ForEach-Object { $_.id + '  ' + ($_.value | ConvertTo-Json -Compress) }
$p.plan.checks | Where-Object { $_.kind -eq 'sub-millisecond' -and $_.value -gt 0 } | Format-Table id, value
```

Expected:
- `PLANNED`, a 64-hex plan hash, `0` blockers and `167` checks.
- The `rows` lines show the per-label counts of the two reordered enums, with NULL counted separately. For example:

  `R1-001/rows/attendance_records.interruptionStatus  {"nulls":4911,"total":4919,"labels":{…}}`

  These checks are reports, not blockers.
- The last table lists how many timestamp values will be truncated; the originals are archived.

**Stop and send `03-plan.json` (counts and ids only) if:**
- **`BLOCKED`:** `$p.plan.blockers` lists each failing check with its id, table and column(s), for example an orphan count. No data is changed, and a correction for it is a separate, approved decision.
- **`REFUSED` with `CHECK_FAILED`:** `$p.refusal.detail` names the check id, kind, operation, table, column and SQLSTATE.
- **`REFUSED` with `CATALOG_STATE_UNRECOGNISED`:** the restored schema differs from the reviewed dump.

**8.7 Apply the approved plan (one transaction).**

```powershell
node scripts/release/reconcile-production-schema.mjs apply --db=$U --local-only --release-sha=$RC --approve=$($p.planSha256) --evidence="$Ev\04-apply.json"
```

Expected: `"outcome": "RECONCILED"`, with steps `HISTORY, PLAN, LOCK, PLAN_IN_TRANSACTION, EXECUTE, VERIFY, COMMIT, RECHECK` all `ok`.

**8.8 After reconciliation: integrity comparison and repeatability.**

```powershell
node scripts/release/reconcile-production-schema.mjs fingerprint --db=$U --local-only --out="$Ev\05-fingerprint-after-reconcile.json"
node scripts/release/reconcile-production-schema.mjs compare --before="$Ev\02-fingerprint-before.json" --after="$Ev\05-fingerprint-after-reconcile.json" --out="$Ev\06-compare-reconcile.json"
node scripts/release/reconcile-production-schema.mjs apply --db=$U --local-only --release-sha=$RC --approve=$($p.planSha256) --evidence="$Ev\07-apply-again.json"
psql -h 127.0.0.1 -p $Port -U postgres -d $Db -XAc "SELECT table_name, column_name, count(*) FROM tempworks_reconciliation.r1_precision_archive GROUP BY 1,2 ORDER BY 1,2"
psql -h 127.0.0.1 -p $Port -U postgres -d $Db -XAtc 'SELECT count(*), count(*) - count("interruptionStatus"), count("interruptionStatus") FROM attendance_records'
```

Expected:
- compare: `"outcome": "IDENTICAL"`, exit code 0, `"differences": []`, and every `precision` entry `"ok": true`;
- the second apply: `"outcome": "ALREADY_RECONCILED"`;
- the archive counts equal the plan's sub-millisecond counts;
- the attendance counts are unchanged from 8.2: NULLs stay NULL.

**8.9 The 14 release migrations (unchanged tool and guards).**

```powershell
node scripts/release/release-migrate.mjs upgrade --db=$U --local-only --release-sha=$RC --evidence="$Ev\08-upgrade.json"
node scripts/release/release-migrate.mjs verify  --db=$U --local-only --release-sha=$RC --evidence="$Ev\09-verify.json"
(Get-Content "$Ev\08-upgrade.json" -Raw | ConvertFrom-Json).steps | Where-Object step -eq 'APPLY' | ForEach-Object { $_.results } | Format-Table name, outcome
"readiness=" + ((Get-Content "$Ev\09-verify.json" -Raw | ConvertFrom-Json).steps | Where-Object step -eq 'READINESS').failureCount
```

Expected:
- `upgrade`: `"outcome": "OK"`, with 14 rows `APPLIED_VERIFIED`;
- `verify`: `"outcome": "OK"`;
- `readiness=0`.

**8.10 After the migrations: integrity versus the original.**

```powershell
node scripts/release/reconcile-production-schema.mjs fingerprint --db=$U --local-only --out="$Ev\10-fingerprint-after-upgrade.json"
node scripts/release/reconcile-production-schema.mjs compare --before="$Ev\02-fingerprint-before.json" --after="$Ev\10-fingerprint-after-upgrade.json" --allow-changed=system_settings,vehicles,financial_record_deductions,finance_transaction_types,work_history_event_types --out="$Ev\11-compare-upgrade.json"
(Get-Content "$Ev\11-compare-upgrade.json" -Raw | ConvertFrom-Json).differences | Format-Table table, column, code, before, after
Get-FileHash "$Ev\*.json" -Algorithm SHA256 | Format-Table Hash, Path
Remove-Item Env:PGPASSWORD
```

Expected: `"outcome": "IDENTICAL"` (exit 0). Every table not listed in `--allow-changed` is identical: no table, column or row is lost, and memberships, permissions, financial values, identifiers and document references are unchanged.

The listed tables are the ones the consolidation migration may legitimately change. It may:
- insert missing `system_settings` keys;
- seed empty catalogues;
- relabel legacy vehicle codes;
- backfill legacy single deductions.

Review every row the second-to-last command prints. A `ROW_COUNT` that decreases, or any difference outside the allowed list, makes the outcome `DIFFERENT` (exit 1): **stop**.

**Rollback** (local copy only). If anything stops after 8.7, drop the copy and recreate it from the safety copy:

```powershell
psql -h 127.0.0.1 -p $Port -U postgres -d postgres -X -v ON_ERROR_STOP=1 -c "DROP DATABASE $Db" -c "CREATE DATABASE $Db TEMPLATE ${Db}_pre_r1"
```

## 9. Position in the deployment procedure (docs 95 – 97)

R1 is inserted between restoring the production backup into the local copy and the 14 migrations:
- dry run: after D-2, before D-3/D-4 of doc 96;
- cut-over: after C-6, before C-7.

The commands are the same, with `$Db = tw_local_dry` and `tw_local_cutover` respectively. The cut-over copy keeps `tempworks_reconciliation` (A-12) when it is transferred to the new database. Running it against production directly remains out of scope; the deployment stays the separately authorised operation of docs 95 – 97.

## 10. Open points and limits

1. **Data checks on the real rows are only known after 8.6.** The schema is proven; the plan on the restored data decides. Any orphan, NULL or invalid value stops the reconciliation for a separate decision. Nothing is cleaned up.
2. **Production `TimeZone` must be UTC** (A-2): check it with `SHOW TimeZone` during the read-only assessment. If it is not UTC, the existing Prisma `timestamp(3)` defaults are already affected, and this must be decided before deployment.
3. **PostgreSQL 18 executor self-test** (§7 note): adjusting the 7 SQLSTATE expectations to accept `23001` on PG ≥ 18 would be a test-only change. It is proposed, not done.
4. The spec is bound to the reviewed dump (sha `b3f18b66…`). If production's schema changes before the cut-over, the plan refuses (`CATALOG_STATE_UNRECOGNISED`), and the spec must be regenerated from a new schema-only dump and reviewed again.
5. **Plan on the restored production data (8.6): `BLOCKED` by six historical orphan sets** (167 rows, 10 missing parents). The proposed handling is doc 100: six `NOT VALID` foreign keys with a recorded, fingerprinted exception and readiness reporting them as pending validation. Decisions F-1 to F-11 are pending, and nothing is implemented.

---

## Appendix A — operations (generated from the spec)

Generated from `production-r1.json`; the exact SQL of each operation is in its `statements` / `dropStatements`.

| Id | Kind | Table | Object | Before (production) | After (baseline) |
|---|---|---|---|---|---|
| R1-001 | ENUM_REORDER | — | AttendanceStatus | PRESENT, ABSENT, LATE, ON_LEAVE, HALF_DAY, HOLIDAY, OFF, VACATION, SICK, UNPAID_LEAVE, PAID_LEAVE | PRESENT, ABSENT, OFF, VACATION, SICK, UNPAID_LEAVE, PAID_LEAVE, LATE, ON_LEAVE, HALF_DAY, HOLIDAY |
| R1-002 | ENUM_REORDER | — | CandidateProgressStatus | ACTIVE, COMPLETED, SKIPPED, BLOCKED, IN_PROGRESS | ACTIVE, IN_PROGRESS, COMPLETED, SKIPPED, BLOCKED |
| R1-003 | ENUM_ADD_VALUES | — | NotificationType | INFO, WARNING, ERROR, SUCCESS, COMPLIANCE, DOCUMENT_EXPIRY, WORKFLOW, SYSTEM, FINANCIAL | INFO, WARNING, ERROR, SUCCESS, COMPLIANCE, DOCUMENT_EXPIRY, WORKFLOW, SYSTEM, FINANCIAL, VEHICLE_MOT_EXPIRING, VEHICLE_TAX_EXPIRING, VEHICLE_INSURANCE_EXPIRING, VEHICLE_REGISTRATION_EXPIRING, VEHICLE_TACHOGRAPH_EXPIRING, VEHICLE_ATP_EXPIRING, VEHICLE_PRESSURE_TEST_DUE, VEHICLE_SERVICE_DUE, VEHICLE_SERVICE_OVERDUE |
| R1-004 | ALTER_COLUMN | agency_permission_overrides | createdAt | timestamp without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-005 | ALTER_COLUMN | agency_permission_overrides | updatedAt | timestamp without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-006 | ALTER_COLUMN | agency_split_progress | started_at | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-007 | ALTER_COLUMN | agency_user_permissions | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-008 | ALTER_COLUMN | applicants | approvedAt | timestamp without time zone | timestamp(3) without time zone |
| R1-009 | ALTER_COLUMN | application_drafts | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-010 | ALTER_COLUMN | application_drafts | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-011 | ALTER_COLUMN | attendance_locked_periods | lockedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-012 | ALTER_COLUMN | candidate_delete_requests | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-013 | ALTER_COLUMN | candidate_stage_approvals | createdAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-014 | ALTER_COLUMN | candidate_stage_notes | createdAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-015 | ALTER_COLUMN | candidate_stage_progress | createdAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-016 | ALTER_COLUMN | candidate_stage_progress | enteredAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-017 | ALTER_COLUMN | candidate_workflow_assignments | assignedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-018 | ALTER_COLUMN | candidate_workflow_assignments | completedAt | timestamp with time zone | timestamp(3) without time zone |
| R1-019 | ALTER_COLUMN | company_export_profiles | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-020 | ALTER_COLUMN | employee_agency_access | grantedAt | timestamp without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-021 | ALTER_COLUMN | employee_work_history | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-022 | ALTER_COLUMN | employee_work_history | deletedAt | timestamp with time zone | timestamp(3) without time zone |
| R1-023 | ALTER_COLUMN | employee_work_history | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-024 | ALTER_COLUMN | employee_work_history_attachments | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-025 | ALTER_COLUMN | employee_work_history_attachments | deletedAt | timestamp with time zone | timestamp(3) without time zone |
| R1-026 | ALTER_COLUMN | employee_workflow_assignments | assignedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-027 | ALTER_COLUMN | employee_workflow_assignments | completedAt | timestamp with time zone | timestamp(3) without time zone |
| R1-028 | ALTER_COLUMN | employee_workflow_assignments | status | text NOT NULL DEFAULT 'ACTIVE'::text | "WorkflowAssignmentStatus" NOT NULL DEFAULT 'ACTIVE'::"WorkflowAssignmentStatus" |
| R1-029 | ALTER_COLUMN | employment_contracts | createdAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-030 | ALTER_COLUMN | employment_contracts | id | uuid NOT NULL DEFAULT gen_random_uuid() | text NOT NULL |
| R1-031 | ALTER_COLUMN | employment_contracts | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-032 | ALTER_COLUMN | finance_transaction_types | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-033 | ALTER_COLUMN | finance_transaction_types | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-034 | ALTER_COLUMN | financial_record_deductions | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-035 | ALTER_COLUMN | financial_record_deductions | deductionDate | timestamp with time zone NOT NULL | timestamp(3) without time zone NOT NULL |
| R1-036 | ALTER_COLUMN | maintenance_record_attachments | id | uuid NOT NULL | text NOT NULL DEFAULT (gen_random_uuid())::text |
| R1-037 | ALTER_COLUMN | maintenance_records | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-038 | ALTER_COLUMN | maintenance_types | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-039 | ALTER_COLUMN | notification_preferences | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-040 | ALTER_COLUMN | notifications | severity | text DEFAULT 'MEDIUM'::text | text |
| R1-041 | ALTER_COLUMN | platform_admins | grantedAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-042 | ALTER_COLUMN | platform_audit_logs | createdAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-043 | ALTER_COLUMN | saas_phase1_seq_snapshot | computed_at | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-044 | ALTER_COLUMN | saas_reconciliation_queue | createdAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-045 | ALTER_COLUMN | saas_reconciliation_queue | decided_at | timestamp(3) with time zone | timestamp(3) without time zone |
| R1-046 | ALTER_COLUMN | tenant_domains | createdAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-047 | ALTER_COLUMN | tenant_domains | verifiedAt | timestamp(3) with time zone | timestamp(3) without time zone |
| R1-048 | ALTER_COLUMN | tenant_memberships | createdAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-049 | ALTER_COLUMN | tenant_memberships | invitedAt | timestamp(3) with time zone | timestamp(3) without time zone |
| R1-050 | ALTER_COLUMN | tenant_memberships | joinedAt | timestamp(3) with time zone | timestamp(3) without time zone |
| R1-051 | ALTER_COLUMN | tenant_memberships | updatedAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-052 | ALTER_COLUMN | tenants | createdAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-053 | ALTER_COLUMN | tenants | updatedAt | timestamp(3) with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-054 | ALTER_COLUMN | users | approvedAt | timestamp without time zone | timestamp(3) without time zone |
| R1-055 | ALTER_COLUMN | users | preferredLanguage | text NOT NULL DEFAULT 'en'::text | text DEFAULT 'en'::text |
| R1-056 | ALTER_COLUMN | users | timeZone | text NOT NULL DEFAULT 'UTC'::text | text DEFAULT 'UTC'::text |
| R1-057 | ALTER_COLUMN | vehicle_documents | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-058 | ALTER_COLUMN | vehicles | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-059 | ALTER_COLUMN | work_history_event_types | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-060 | ALTER_COLUMN | work_history_event_types | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-061 | ALTER_COLUMN | workflow_access_users | grantedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-062 | ALTER_COLUMN | workflow_stages | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-063 | ALTER_COLUMN | workflow_stages | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-064 | ALTER_COLUMN | workflows | createdAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP |
| R1-065 | ALTER_COLUMN | workflows | deletedAt | timestamp with time zone | timestamp(3) without time zone |
| R1-066 | ALTER_COLUMN | workflows | updatedAt | timestamp with time zone NOT NULL DEFAULT now() | timestamp(3) without time zone NOT NULL |
| R1-067 | ALTER_COLUMN | workshops | status | text DEFAULT 'ACTIVE'::text | text NOT NULL DEFAULT 'ACTIVE'::text |
| R1-068 | ALTER_COLUMN | workshops | updatedAt | timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP | timestamp(3) without time zone NOT NULL |
| R1-069 | ADD_FOREIGN_KEY | agencies | agencies_managerId_fkey | — | FOREIGN KEY ("managerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-070 | ADD_FOREIGN_KEY | agency_memberships | agency_memberships_membershipId_fkey | — | FOREIGN KEY ("membershipId") REFERENCES tenant_memberships(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-071 | ADD_FOREIGN_KEY | applicants | applicants_ownerUserId_fkey | — | FOREIGN KEY ("ownerUserId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-072 | REPLACE_FOREIGN_KEY | application_drafts | application_drafts_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-073 | ADD_FOREIGN_KEY | attendance_records | attendance_records_createdById_fkey | — | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-074 | ADD_FOREIGN_KEY | attendance_records | attendance_records_employeeId_fkey | — | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-075 | ADD_FOREIGN_KEY | attendance_records | attendance_records_updatedById_fkey | — | FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-076 | ADD_FOREIGN_KEY | candidate_stage_approvals | candidate_stage_approvals_approvedById_fkey | — | FOREIGN KEY ("approvedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-077 | ADD_FOREIGN_KEY | candidate_stage_approvals | candidate_stage_approvals_progressId_fkey | — | FOREIGN KEY ("progressId") REFERENCES candidate_stage_progress(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-078 | ADD_FOREIGN_KEY | candidate_stage_notes | candidate_stage_notes_authorId_fkey | — | FOREIGN KEY ("authorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-079 | ADD_FOREIGN_KEY | candidate_stage_notes | candidate_stage_notes_progressId_fkey | — | FOREIGN KEY ("progressId") REFERENCES candidate_stage_progress(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-080 | ADD_FOREIGN_KEY | candidate_stage_progress | candidate_stage_progress_assignmentId_fkey | — | FOREIGN KEY ("assignmentId") REFERENCES candidate_workflow_assignments(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-081 | ADD_FOREIGN_KEY | candidate_stage_progress | candidate_stage_progress_stageId_fkey | — | FOREIGN KEY ("stageId") REFERENCES workflow_stages(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-082 | ADD_FOREIGN_KEY | candidate_workflow_assignments | candidate_workflow_assignments_assignedById_fkey | — | FOREIGN KEY ("assignedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-083 | ADD_FOREIGN_KEY | candidate_workflow_assignments | candidate_workflow_assignments_candidateId_fkey | — | FOREIGN KEY ("candidateId") REFERENCES applicants(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-084 | RENAME_CONSTRAINT | candidate_workflow_assignments | candidate_workflow_assignments_pkey | p:PRIMARY KEY (id) | p:PRIMARY KEY (id) |
| R1-085 | ADD_FOREIGN_KEY | candidate_workflow_assignments | candidate_workflow_assignments_workflowId_fkey | — | FOREIGN KEY ("workflowId") REFERENCES workflows(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-086 | ADD_FOREIGN_KEY | employee_stage_approvals | employee_stage_approvals_approvedById_fkey | — | FOREIGN KEY ("approvedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-087 | ADD_FOREIGN_KEY | employee_stage_approvals | employee_stage_approvals_employeeId_fkey | — | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-088 | ADD_FOREIGN_KEY | employee_stage_approvals | employee_stage_approvals_stageId_fkey | — | FOREIGN KEY ("stageId") REFERENCES workflow_stages(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-089 | RENAME_CONSTRAINT | employee_stages | employee_stages_assignedToId_fkey | f:FOREIGN KEY ("assignedToId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL | f:FOREIGN KEY ("assignedToId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-090 | RENAME_CONSTRAINT | employee_stages | employee_stages_employeeId_fkey | f:FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE | f:FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-091 | RENAME_CONSTRAINT | employee_stages | employee_stages_stageId_fkey | f:FOREIGN KEY ("stageId") REFERENCES stage_templates(id) ON UPDATE CASCADE ON DELETE RESTRICT | f:FOREIGN KEY ("stageId") REFERENCES stage_templates(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-092 | ADD_FOREIGN_KEY | employee_workflow_assignments | employee_workflow_assignments_assignedById_fkey | — | FOREIGN KEY ("assignedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-093 | ADD_FOREIGN_KEY | employee_workflow_assignments | employee_workflow_assignments_currentStageId_fkey | — | FOREIGN KEY ("currentStageId") REFERENCES workflow_stages(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-094 | ADD_FOREIGN_KEY | employee_workflow_assignments | employee_workflow_assignments_employeeId_fkey | — | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-095 | ADD_FOREIGN_KEY | employee_workflow_assignments | employee_workflow_assignments_workflowId_fkey | — | FOREIGN KEY ("workflowId") REFERENCES workflows(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-096 | ADD_FOREIGN_KEY | employees | employees_profileLockedBy_fkey | — | FOREIGN KEY ("profileLockedBy") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-097 | ADD_FOREIGN_KEY | employment_contracts | employment_contracts_documentId_fkey | — | FOREIGN KEY ("documentId") REFERENCES documents(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-098 | ADD_FOREIGN_KEY | employment_contracts | employment_contracts_employeeId_fkey | — | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-099 | ADD_FOREIGN_KEY | financial_record_deductions | financial_record_deductions_createdById_fkey | — | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-100 | REPLACE_FOREIGN_KEY | maintenance_record_spare_parts | maintenance_record_spare_parts_maintenanceRecordId_fkey | FOREIGN KEY ("maintenanceRecordId") REFERENCES maintenance_records(id) ON DELETE CASCADE | FOREIGN KEY ("maintenanceRecordId") REFERENCES maintenance_records(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-101 | REPLACE_FOREIGN_KEY | maintenance_records | maintenance_records_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-102 | REPLACE_FOREIGN_KEY | maintenance_records | maintenance_records_maintenanceTypeId_fkey | FOREIGN KEY ("maintenanceTypeId") REFERENCES maintenance_types(id) ON DELETE SET NULL | FOREIGN KEY ("maintenanceTypeId") REFERENCES maintenance_types(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-103 | REPLACE_FOREIGN_KEY | maintenance_records | maintenance_records_updatedById_fkey | FOREIGN KEY ("updatedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-104 | REPLACE_FOREIGN_KEY | maintenance_records | maintenance_records_vehicleId_fkey | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON DELETE CASCADE | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-105 | REPLACE_FOREIGN_KEY | maintenance_records | maintenance_records_workshopId_fkey | FOREIGN KEY ("workshopId") REFERENCES workshops(id) ON DELETE SET NULL | FOREIGN KEY ("workshopId") REFERENCES workshops(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-106 | ADD_FOREIGN_KEY | membership_permission_overrides | membership_permission_overrides_membershipId_fkey | — | FOREIGN KEY ("membershipId") REFERENCES tenant_memberships(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-107 | ADD_FOREIGN_KEY | membership_roles | membership_roles_membershipId_fkey | — | FOREIGN KEY ("membershipId") REFERENCES tenant_memberships(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-108 | ADD_FOREIGN_KEY | reports | reports_createdById_fkey | — | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-109 | ADD_FOREIGN_KEY | tenant_domains | tenant_domains_tenantId_fkey | — | FOREIGN KEY ("tenantId") REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-110 | ADD_FOREIGN_KEY | tenant_memberships | tenant_memberships_tenantId_fkey | — | FOREIGN KEY ("tenantId") REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-111 | ADD_FOREIGN_KEY | users | users_createdById_fkey | — | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-112 | REPLACE_FOREIGN_KEY | vehicle_documents | vehicle_documents_uploadedById_fkey | FOREIGN KEY ("uploadedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("uploadedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-113 | REPLACE_FOREIGN_KEY | vehicle_documents | vehicle_documents_vehicleId_fkey | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON DELETE CASCADE | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-114 | REPLACE_FOREIGN_KEY | vehicle_driver_assignments | vehicle_driver_assignments_employeeId_fkey | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON DELETE CASCADE | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-115 | REPLACE_FOREIGN_KEY | vehicle_driver_assignments | vehicle_driver_assignments_vehicleId_fkey | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON DELETE CASCADE | FOREIGN KEY ("vehicleId") REFERENCES vehicles(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-116 | RENAME_CONSTRAINT | workflow_access_users | workflow_access_users_pkey | p:PRIMARY KEY ("workflowId", "userId") | p:PRIMARY KEY ("workflowId", "userId") |
| R1-117 | ADD_FOREIGN_KEY | workflow_access_users | workflow_access_users_userId_fkey | — | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-118 | ADD_FOREIGN_KEY | workflow_access_users | workflow_access_users_workflowId_fkey | — | FOREIGN KEY ("workflowId") REFERENCES workflows(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-119 | ADD_FOREIGN_KEY | workflow_stage_required_docs | workflow_stage_required_docs_documentTypeId_fkey | — | FOREIGN KEY ("documentTypeId") REFERENCES document_types(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-120 | RENAME_CONSTRAINT | workflow_stage_required_docs | workflow_stage_required_docs_pkey | p:PRIMARY KEY (id) | p:PRIMARY KEY (id) |
| R1-121 | ADD_FOREIGN_KEY | workflow_stage_required_docs | workflow_stage_required_docs_stageId_fkey | — | FOREIGN KEY ("stageId") REFERENCES workflow_stages(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-122 | RENAME_CONSTRAINT | workflow_stage_users | workflow_stage_users_pkey | p:PRIMARY KEY ("stageId", "userId") | p:PRIMARY KEY ("stageId", "userId") |
| R1-123 | ADD_FOREIGN_KEY | workflow_stage_users | workflow_stage_users_stageId_fkey | — | FOREIGN KEY ("stageId") REFERENCES workflow_stages(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-124 | ADD_FOREIGN_KEY | workflow_stage_users | workflow_stage_users_userId_fkey | — | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-125 | RENAME_CONSTRAINT | workflow_stages | workflow_stages_pkey | p:PRIMARY KEY (id) | p:PRIMARY KEY (id) |
| R1-126 | ADD_FOREIGN_KEY | workflow_stages | workflow_stages_workflowId_fkey | — | FOREIGN KEY ("workflowId") REFERENCES workflows(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-127 | ADD_FOREIGN_KEY | workflows | workflows_createdById_fkey | — | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-128 | RENAME_CONSTRAINT | workflows | workflows_pkey | p:PRIMARY KEY (id) | p:PRIMARY KEY (id) |
| R1-129 | REPLACE_FOREIGN_KEY | activation_tokens | activation_tokens_userId_fkey | FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-130 | REPLACE_FOREIGN_KEY | agency_permission_overrides | agency_permission_overrides_agencyId_fkey | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON DELETE CASCADE | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-131 | REPLACE_FOREIGN_KEY | agency_user_permissions | agency_user_permissions_userId_fkey | FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-132 | REPLACE_FOREIGN_KEY | applicants | applicants_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-133 | REPLACE_FOREIGN_KEY | attendance_locked_periods | attendance_locked_periods_lockedById_fkey | FOREIGN KEY ("lockedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("lockedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-134 | REPLACE_FOREIGN_KEY | candidate_delete_requests | candidate_delete_requests_candidateId_fkey | FOREIGN KEY ("candidateId") REFERENCES applicants(id) | FOREIGN KEY ("candidateId") REFERENCES applicants(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-135 | REPLACE_FOREIGN_KEY | candidate_delete_requests | candidate_delete_requests_requestedById_fkey | FOREIGN KEY ("requestedById") REFERENCES users(id) | FOREIGN KEY ("requestedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-136 | REPLACE_FOREIGN_KEY | candidate_delete_requests | candidate_delete_requests_reviewedById_fkey | FOREIGN KEY ("reviewedById") REFERENCES users(id) | FOREIGN KEY ("reviewedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-137 | REPLACE_FOREIGN_KEY | employee_agency_access | employee_agency_access_agencyId_fkey | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON DELETE CASCADE | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-138 | REPLACE_FOREIGN_KEY | employee_agency_access | employee_agency_access_employeeId_fkey | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON DELETE CASCADE | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-139 | REPLACE_FOREIGN_KEY | employee_work_history | employee_work_history_approvedById_fkey | FOREIGN KEY ("approvedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("approvedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-140 | REPLACE_FOREIGN_KEY | employee_work_history | employee_work_history_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-141 | REPLACE_FOREIGN_KEY | employee_work_history | employee_work_history_employeeId_fkey | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON DELETE CASCADE | FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-142 | REPLACE_FOREIGN_KEY | employee_work_history_attachments | employee_work_history_attachments_uploadedById_fkey | FOREIGN KEY ("uploadedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("uploadedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-143 | REPLACE_FOREIGN_KEY | employee_work_history_attachments | employee_work_history_attachments_workHistoryId_fkey | FOREIGN KEY ("workHistoryId") REFERENCES employee_work_history(id) ON DELETE CASCADE | FOREIGN KEY ("workHistoryId") REFERENCES employee_work_history(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-144 | REPLACE_FOREIGN_KEY | employees | employees_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-145 | REPLACE_FOREIGN_KEY | employees | employees_jobTypeId_fkey | FOREIGN KEY ("jobTypeId") REFERENCES job_types(id) ON DELETE SET NULL | FOREIGN KEY ("jobTypeId") REFERENCES job_types(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-146 | REPLACE_FOREIGN_KEY | financial_record_deductions | financial_record_deductions_financialRecordId_fkey | FOREIGN KEY ("financialRecordId") REFERENCES financial_records(id) ON DELETE CASCADE | FOREIGN KEY ("financialRecordId") REFERENCES financial_records(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-147 | REPLACE_FOREIGN_KEY | notification_preferences | notification_preferences_userId_fkey | FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-148 | REPLACE_FOREIGN_KEY | password_reset_tokens | password_reset_tokens_userId_fkey | FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-149 | REPLACE_FOREIGN_KEY | profile_note_attachments | profile_note_attachments_noteId_fkey | FOREIGN KEY ("noteId") REFERENCES profile_notes(id) ON DELETE CASCADE | FOREIGN KEY ("noteId") REFERENCES profile_notes(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-150 | REPLACE_FOREIGN_KEY | profile_notes | profile_notes_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE RESTRICT | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT |
| R1-151 | REPLACE_FOREIGN_KEY | profile_notes | profile_notes_updatedById_fkey | FOREIGN KEY ("updatedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-152 | REPLACE_FOREIGN_KEY | report_shares | report_shares_reportId_fkey | FOREIGN KEY ("reportId") REFERENCES reports(id) ON DELETE CASCADE | FOREIGN KEY ("reportId") REFERENCES reports(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-153 | REPLACE_FOREIGN_KEY | two_factor_challenges | two_factor_challenges_userId_fkey | FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE | FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE |
| R1-154 | REPLACE_FOREIGN_KEY | vehicles | vehicles_agencyId_fkey | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON DELETE SET NULL | FOREIGN KEY ("agencyId") REFERENCES agencies(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-155 | REPLACE_FOREIGN_KEY | vehicles | vehicles_createdById_fkey | FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-156 | REPLACE_FOREIGN_KEY | vehicles | vehicles_updatedById_fkey | FOREIGN KEY ("updatedById") REFERENCES users(id) ON DELETE SET NULL | FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL |
| R1-157 | ADD_INDEX | agency_permission_overrides | agency_permission_overrides_agencyId_idx | — | CREATE INDEX "agency_permission_overrides_agencyId_idx" ON agency_permission_overrides USING btree ("agencyId") |
| R1-158 | ADD_INDEX | applicants | applicants_jobAdId_idx | — | CREATE INDEX "applicants_jobAdId_idx" ON applicants USING btree ("jobAdId") |
| R1-159 | ADD_INDEX | application_drafts | application_drafts_jobAdId_idx | — | CREATE INDEX "application_drafts_jobAdId_idx" ON application_drafts USING btree ("jobAdId") |
| R1-160 | ADD_INDEX | audit_logs | audit_logs_tenantId_createdAt_idx | — | CREATE INDEX "audit_logs_tenantId_createdAt_idx" ON audit_logs USING btree ("tenantId", "createdAt") |
| R1-161 | RENAME_INDEX | candidate_workflow_assignments | candidate_workflow_assignments_candidateId_idx | CREATE INDEX "candidate_pipeline_assignments_candidateId_idx" ON candidate_workflow_assignments USING btree ("candidateId") | CREATE INDEX "candidate_workflow_assignments_candidateId_idx" ON candidate_workflow_assignments USING btree ("candidateId") |
| R1-162 | RENAME_INDEX | candidate_workflow_assignments | candidate_workflow_assignments_workflowId_idx | CREATE INDEX "candidate_pipeline_assignments_pipelineId_idx" ON candidate_workflow_assignments USING btree ("workflowId") | CREATE INDEX "candidate_workflow_assignments_workflowId_idx" ON candidate_workflow_assignments USING btree ("workflowId") |
| R1-163 | ADD_INDEX | documents | idx_documents_created | — | CREATE INDEX idx_documents_created ON documents USING btree ("createdAt") |
| R1-164 | ADD_INDEX | employee_agency_access | employee_agency_access_agencyId_idx | — | CREATE INDEX "employee_agency_access_agencyId_idx" ON employee_agency_access USING btree ("agencyId") |
| R1-165 | ADD_INDEX | employee_agency_access | employee_agency_access_employeeId_idx | — | CREATE INDEX "employee_agency_access_employeeId_idx" ON employee_agency_access USING btree ("employeeId") |
| R1-166 | ADD_INDEX | financial_records | financial_records_tenantId_transactionDate_idx | — | CREATE INDEX "financial_records_tenantId_transactionDate_idx" ON financial_records USING btree ("tenantId", "transactionDate") |
| R1-167 | RENAME_INDEX | maintenance_record_spare_parts | maintenance_record_spare_parts_maintenanceRecordId_idx | CREATE INDEX "maintenance_record_spare_parts_recordId_idx" ON maintenance_record_spare_parts USING btree ("maintenanceRecordId") | CREATE INDEX "maintenance_record_spare_parts_maintenanceRecordId_idx" ON maintenance_record_spare_parts USING btree ("maintenanceRecordId") |
| R1-168 | ADD_INDEX | saas_phase1_seq_snapshot | saas_phase1_seq_snapshot_tenant_id_prefix_year_month_key | — | CREATE UNIQUE INDEX saas_phase1_seq_snapshot_tenant_id_prefix_year_month_key ON saas_phase1_seq_snapshot USING btree (tenant_id, prefix, year, month) |
| R1-169 | RENAME_INDEX | stage_templates | stage_templates_name_key | CREATE UNIQUE INDEX workflow_stages_name_key ON stage_templates USING btree (name) | CREATE UNIQUE INDEX stage_templates_name_key ON stage_templates USING btree (name) |
| R1-170 | RENAME_INDEX | workflow_stage_required_docs | workflow_stage_required_docs_stageId_documentTypeId_key | CREATE UNIQUE INDEX "pipeline_stage_required_docs_stageId_documentTypeId_key" ON workflow_stage_required_docs USING btree ("stageId", "documentTypeId") | CREATE UNIQUE INDEX "workflow_stage_required_docs_stageId_documentTypeId_key" ON workflow_stage_required_docs USING btree ("stageId", "documentTypeId") |
| R1-171 | RENAME_INDEX | workflow_stages | workflow_stages_workflowId_idx | CREATE INDEX "pipeline_stages_pipelineId_idx" ON workflow_stages USING btree ("workflowId") | CREATE INDEX "workflow_stages_workflowId_idx" ON workflow_stages USING btree ("workflowId") |
| R1-172 | RENAME_INDEX | workflows | workflows_status_idx | CREATE INDEX pipelines_status_idx ON workflows USING btree (status) | CREATE INDEX workflows_status_idx ON workflows USING btree (status) |


## Appendix B — retained production-only objects

| Path | Observed definition (kept) |
|---|---|
| enums.VehicleStatus | ACTIVE, INACTIVE, IN_MAINTENANCE, SCRAPPED |
| enums.VehicleType | TRUCK, CAR, VAN, TANKER, TRAILER, REFRIGERATED_TRAILER, SPECIALTY |
| enums.WorkHistoryEventType | NEW_CONTRACT, PROBATION_START, PROBATION_END, END_OF_CONTRACT, UNPAID_LEAVE_START, UNPAID_LEAVE_END, TERMINATED |
| tables.activation_tokens.constraints.activation_tokens_token_key | u:UNIQUE (token) |
| tables.agency_permission_overrides.constraints.agency_permission_overrides_agencyId_permission_key | u:UNIQUE ("agencyId", permission) |
| tables.agency_user_permissions.constraints.agency_user_permissions_userId_permission_key | u:UNIQUE ("userId", permission) |
| tables.application_drafts.constraints.application_drafts_createdById_key | u:UNIQUE ("createdById") |
| tables.attendance_locked_periods.constraints.attendance_locked_periods_tenant_year_month_key | u:UNIQUE ("tenantId", year, month) |
| tables.attendance_locked_periods.indexes.attendance_locked_periods_year_month_key | CREATE UNIQUE INDEX attendance_locked_periods_year_month_key ON attendance_locked_periods USING btree (year, month) |
| tables.attendance_records.constraints.attendance_records_employeeId_date_key | u:UNIQUE ("employeeId", date) |
| tables.employee_agency_access.constraints.employee_agency_access_employeeId_agencyId_key | u:UNIQUE ("employeeId", "agencyId") |
| tables.employee_agency_access.constraints.employee_agency_access_grantedById_fkey | f:FOREIGN KEY ("grantedById") REFERENCES users(id) ON DELETE SET NULL |
| tables.employee_stage_approvals.constraints.employee_stage_approvals_employeeId_stageId_key | u:UNIQUE ("employeeId", "stageId") |
| tables.employee_workflow_assignments.constraints.employee_workflow_assignments_employeeId_key | u:UNIQUE ("employeeId") |
| tables.employees.indexes.employees_jobTypeId_idx | CREATE INDEX "employees_jobTypeId_idx" ON employees USING btree ("jobTypeId") |
| tables.finance_transaction_types.constraints.finance_transaction_types_name_key | u:UNIQUE (name) |
| tables.identifier_sequences.constraints.identifier_sequences_prefix_year_month_key | u:UNIQUE (prefix, year, month) |
| tables.job_ads.constraints.job_ads_slug_key | u:UNIQUE (slug) |
| tables.maintenance_record_attachments.indexes.maintenance_record_attachments_uploadedById_idx | CREATE INDEX "maintenance_record_attachments_uploadedById_idx" ON maintenance_record_attachments USING btree ("uploadedById") |
| tables.maintenance_records.indexes.maintenance_records_deletedAt_idx | CREATE INDEX "maintenance_records_deletedAt_idx" ON maintenance_records USING btree ("deletedAt") |
| tables.maintenance_types.indexes.maintenance_types_deletedAt_idx | CREATE INDEX "maintenance_types_deletedAt_idx" ON maintenance_types USING btree ("deletedAt") |
| tables.notification_preferences.constraints.notification_preferences_userId_key | u:UNIQUE ("userId") |
| tables.password_reset_tokens.constraints.password_reset_tokens_token_key | u:UNIQUE (token) |
| tables.two_factor_challenges.constraints.two_factor_challenges_challenge_key | u:UNIQUE (challenge) |
| tables.users.constraints.users_userNumber_key | u:UNIQUE ("userNumber") |
| tables.vehicle_documents.indexes.vehicle_documents_deletedAt_idx | CREATE INDEX "vehicle_documents_deletedAt_idx" ON vehicle_documents USING btree ("deletedAt") |
| tables.vehicles.constraints.vehicles_registrationNumber_key | u:UNIQUE ("registrationNumber") |
| tables.vehicles.constraints.vehicles_vin_key | u:UNIQUE (vin) |
| tables.work_history_event_types.constraints.work_history_event_types_value_key | u:UNIQUE (value) |
| tables.workflow_stage_required_docs.constraints.pipeline_stage_required_docs_stageId_documentTypeId_key | u:UNIQUE ("stageId", "documentTypeId") |
| tables.workflow_stages.constraints.workflow_stages_workflowId_order_key | u:UNIQUE ("workflowId", "order") |
| tables.workshops.indexes.workshops_deletedAt_idx | CREATE INDEX "workshops_deletedAt_idx" ON workshops USING btree ("deletedAt") |

