# 102 — Phase AO-1A: additive-only release path, analysis and design

| | |
|---|---|
| Status | **Analysis and design only (phase AO-1A). For review.** Nothing has been implemented. No application code, migration, Prisma schema, release tool or test was changed. Phases AO-1B and later are **not authorized** until this report is reviewed. |
| Policy | `101` (DB-01 … DB-07), binding since 2026-12-16. |
| Replaces | R1 (`99`) as the release path. **R1 is NOT APPROVED.** A-1 … A-13 are **NOT APPROVED** as a migration package. R1's implementation, spec and evidence stay in the repository for traceability only. |
| Baseline reviewed | RC `ff368fc3991983db1a12d9faf2803ce1fb677dd3`, docs `b19513ec537b5d2b2171a800c3c4cc63f17699f7`, branch `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged). |
| Generated tables | `102A` (all 65 column changes, every affected constraint and index, all new structures, all 295 statements of the 14 pending migrations). |
| Evidence | `evidence/ao-1a/`: analysis tools, catalogs, the per-statement execution record, the Prisma diff. |

**Not done, by instruction.**
- No connection to production. No production credential was requested or used, and no production data was accessed.
- The restored production copy was not read or modified.
- R1 was not executed.
- None of the 14 migrations was executed against the restored production copy. They were executed **only** on a synthetic, production-shaped throwaway database (§0.2).
- No deployment. PR #1 was not merged.
- No historical migration file was changed. No application source was changed.

## Contents

0. Method and evidence
1. Old-versus-new comparison
2. The 65 existing column changes
3. Existing constraints and indexes affected
4. Genuinely new columns and tables
5. Classification of the 14 pending migrations
6. Alternatives for every prohibited modification
7. Prisma compatibility strategy
8. Historical orphans: handling strategy and FK-dependent guarantees
9. Attendance payroll-lock redesign
10. Exact data preservation strategy
11. Compatibility gate design
12. Features that need application changes
13. Risks, limitations and decisions needed (AO-D1 … AO-D12)
14. Proposed phases and test plan

---

## 0. Method and evidence

### 0.1 Sources

| Source | Use |
|---|---|
| `backend/prisma/release/reconciliation/production-r1.json` (sha256 `25fe3779…81d2`) | **Traceability only.** Its `before` values and `retained` objects record the production catalog observed on the restored 2026-12-13 backup. Its operations are the rejected R1 changes. The historical plan sha256 `f6b3482213ca18dfec3f19640d7ff1393aeebec2734dbfa9aa8d1cc63680efb0` is likewise traceability only, **not** an authorization to execute. |
| `backend/prisma/release/expected-schema.json` | The post-release catalog the current branch expects. This is the "new" side. |
| `backend/prisma/release/baseline/*` | The committed original-import baseline (development side). |
| `backend/prisma/migrations/<14 release migrations>/migration.sql` | Statements under review. |
| `backend/prisma/schema.prisma` | Prisma model under review. |

### 0.2 The production-shaped compatibility fixture (synthetic)

The production database itself was not used. A **production-shaped** database was rebuilt on a throwaway local PostgreSQL **18.3** cluster (`evidence/ao-1a/tools/analyse.mjs`):

1. Load the committed baseline (`original-import-baseline.sql` + reference data).
2. Insert the 13 historical `_prisma_migrations` rows.
3. Apply the **exact inverse of the R1 spec**. This uses the same `driftStatements` that the R1 self-test check F-1 proves equal to the spec's BEFORE state, which is the observed production catalog.
4. Recreate the 32 production-only objects (`retained`).

Result: **87 application tables**, the production count. The full catalog of this database is the **AO-1 compatibility baseline** used throughout this report (`evidence/ao-1a/prod-shaped-catalog.json`, `prod-shaped-full-catalog.json`).

Synthetic rows were then added:
- 259 seeded rows: microsecond timestamps, a `23:59:59.9996` boundary value, every ENUM label.
- One "sparse" row per table with every nullable column NULL, so NULL-targeted backfills become visible. This was possible for 41 tables; 39 were blocked by NOT NULL unique keys.
- 13 orphan rows reproducing the six historical relationships with the **actual production missing-parent counts** (3 / 4 / 3 / 3 / 1 / 1 parents). Orphans are kept below the production row counts.

**Limitation (important).** The fixture reproduces everything R1 compared: types, nullability, defaults, constraints, indexes, ENUMs and retained objects. It does **not** reproduce what R1 did not record:
- ownership and grants;
- column collation and storage;
- sequence parameters;
- function bodies.

Those come from the development baseline. AO-1B must therefore capture a **full production compatibility baseline** from the restored backup: definitions only, read-only, run by the operator. See AO-D1.

### 0.3 Statement-by-statement execution (synthetic copy only)

All 14 migrations were split into **295 statements** (the `BEGIN`/`COMMIT` wrappers excluded) and executed **one by one** on a copy of the fixture. After every statement two things were recorded:
- **Catalog:** the complete catalog (§11.2 reader: every table, column, constraint, index, ENUM, sequence, trigger, view, function, policy, ownership and grant) is diffed against the previous state.
- **Data:** the exact text of every original column of every original row of all 87 tables is hashed, in sorted order, without projection or rounding, and diffed against the previous state.

Output: `evidence/ao-1a/statements-classified.json` (per statement: SQL, observed catalog changes, observed data changes, class).

One statement (`LOCK TABLE`) can only run inside the migration transaction; it changes nothing.

### 0.4 Prisma diff (read-only introspection)

`prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` was run against the production-shaped fixture (`evidence/ao-1a/prisma-diff-prod-to-schema.{sql,txt}`).

### 0.5 Facts taken from the product owner (not re-verified here)

The following come from the restored production backup tested on PostgreSQL 18.3:
- 87 application tables; 107,552 records;
- 13 applied historical migrations; 14 pending;
- 167 orphan references to 10 distinct missing parents;
- 38 sub-millisecond timestamp values;
- 70/70 self-tests on Windows.

This session has no access to production data. Only the table count (87) and the catalog shape are reproduced independently.

---

## 1. Old-versus-new comparison

"Old" = the production-shaped compatibility baseline. "New" = `expected-schema.json` (what the branch expects after R1 + 14 migrations). The diff has **475 entries** (`evidence/ao-1a/old-vs-new.json`):

| Area | Count | Origin | AO-1 verdict |
|---|---:|---|---|
| New tables | 12 | release migrations | permitted (B/C), §4 |
| New columns on existing tables | 24 | release migrations | permitted if nullable without default; 2 need redesign (§4.2) |
| Existing columns modified | 65 | R1 `ALTER_COLUMN` | **prohibited** (§2) |
| Existing FKs added | 40 | R1 `ADD_FOREIGN_KEY` | **prohibited** (§3.1, §8.3) |
| Existing FKs replaced (definition) | 28 + 11 renamed = 39 | R1 `REPLACE_FOREIGN_KEY` | **prohibited** (§3.2) |
| Constraints / indexes renamed | 9 + 7 | R1 `RENAME_*` | **prohibited** (§3.3) |
| Indexes added on existing columns | 9 | R1 `ADD_INDEX` | **not added** (§3.3) |
| Constraints / indexes on existing tables from release migrations | 9 + 11 added, 1 + 2 removed | `saas_sec35`, `saas_tw006`, `saas_bd32`, `saas_tw021`/`022`/`023`, `saas_twp6_5` | removals **prohibited**; additions reviewed in §4, §5 |
| Production-only objects (R1 `retained`) | 32 = 21 unique constraints + 7 indexes + 3 ENUMs + 1 FK (30 of them appear in this diff: 21 + 7 + `VehicleStatus`, `VehicleType`) | R1 `retained` | **kept** (`102A` B.4) |
| ENUM changes | 2 reorders + 1 label addition; 1 new ENUM | R1 / `saas_tw005` | reorders and label additions **prohibited**; the new independent ENUM `DocumentProcurementStatus` is permitted |
| `rls` / `triggers` keys | 87 + 87 | format only | not a difference. `expected-schema.json` does not record these keys; production has **no** triggers and RLS is **off** on all 87 tables, as on the development side. |

**Conclusion.**
- What the branch adds is **additive**: 12 tables, 24 columns, 1 new ENUM, plus indexes and constraints on them.
- What it **changes** is almost entirely R1, which is now rejected.
- Two release migrations also change existing objects:
  - `saas_sec35`: removes attendance-lock uniqueness (§9);
  - `saas_p7a_1`: conditional destructive statements, all **no-ops** on the production shape (§5.2).

---

## 2. The 65 existing column changes

All 65 are listed individually in **`102A` §A**: original (production) definition, R1 proposal, change, AO-1 handling. Summary:

| Change (production → R1) | Columns | AO-1 handling |
|---|---:|---|
| `timestamptz` / `timestamptz(3)` → `timestamp(3)` (with or without a default change) | 37 | Prisma `DateTime @db.Timestamptz(6)` or `@db.Timestamptz(3)` (§7) |
| `timestamp` (microseconds) → `timestamp(3)` | 5 | Prisma `DateTime @db.Timestamp(6)`; sub-millisecond values are never rewritten (§10.4) |
| default only (removed / changed, e.g. `now()` → `CURRENT_TIMESTAMP`, none → `@updatedAt`) | 17 | Prisma `@default(dbgenerated("<production default>"))`, or the application sets the value explicitly |
| `uuid` → `text` | 2 (`employment_contracts.id`, `maintenance_record_attachments.id`) | Prisma `String @db.Uuid`; uuid format validated in the application |
| `text` → `"WorkflowAssignmentStatus"` | 1 (`employee_workflow_assignments.status`) | Prisma `String`; label set validated in the application; no DB conversion |
| `DROP NOT NULL` (production NOT NULL) | 2 (`users.preferredLanguage`, `users.timeZone`) | Prisma field may stay optional for reads; the application **never writes NULL** (production would refuse it) |
| `SET NOT NULL` (production nullable) | 1 (`workshops.status`) | Prisma field optional; reads treat NULL as `ACTIVE` (the production default); writes always set a value |

**None of the 65 is executed. Each one becomes a Prisma native-type declaration or an application adapter.** The exact Prisma attribute for every column is listed in `102A` §A.

---

## 3. Existing constraints and indexes affected

All rows are listed in `102A` §B.

### 3.1 40 foreign keys absent in production (R1 `ADD_FOREIGN_KEY`)

Production has **no** database FK for 40 relationships the data model declares. In development their `ON DELETE` actions are 21 × CASCADE, 15 × SET NULL and 4 × RESTRICT.

Under AO-1 **none is added**: an FK on an existing column is a new constraint on an existing structure. It would also either fail on the historical orphans or need the `NOT VALID` exception design, which is now prohibited. Every guarantee these FKs would give is moved to the application (§8.3).

### 3.2 39 foreign keys whose definition differs (R1 `REPLACE_FOREIGN_KEY`)

Production keeps all 39 definitions.
- **36 of 39** differ only in `ON UPDATE NO ACTION` (production) versus `ON UPDATE CASCADE`, and in 11 cases in the constraint name (lower-case in production). The application never updates a primary key, so there is **no runtime effect**.
- **3 differ in `ON DELETE`**, all on `candidate_delete_requests`:

| Column → parent | Production | Development | Consequence under AO-1 |
|---|---|---|---|
| `candidateId` → `applicants` | NO ACTION | RESTRICT | Same refusal; only the check timing differs (no deferred constraints are used). No change needed. |
| `requestedById` → `users` | NO ACTION | RESTRICT | Same as above. |
| `reviewedById` → `users` | NO ACTION | **SET NULL** | Deleting a user who reviewed a delete request is **refused** in production. The development code expects the reference to be cleared. **Application change:** clear `reviewedById` explicitly in the user-delete transaction, or keep the refusal and map it to the 409 business message (F-3). AO-D7. |

### 3.3 Renames, added indexes and ENUM changes

| R1 kind | Count | AO-1 handling |
|---|---:|---|
| `RENAME_CONSTRAINT` | 9 | Production names kept. AO-1B checks that no application code path depends on a constraint or index name. Error mapping uses SQLSTATE and Prisma codes, not names (F-3). |
| `RENAME_INDEX` | 7 | as above |
| `ADD_INDEX` on existing columns | 9 | Not added. 8 are non-unique lookup indexes; 1 is unique (`saas_phase1_seq_snapshot_tenant_id_prefix_year_month_key`, a SaaS phase-1 bookkeeping table). Uniqueness that the application relies on is enforced in the application under a transaction-scoped advisory lock (§8.3). A performance index may later be proposed as a separately reviewed additive index (§4 of `101`). |
| `ENUM_REORDER` `AttendanceStatus`, `CandidateProgressStatus` | 2 | Production order kept. The application must not depend on ENUM sort order. Any `ORDER BY status` needs an explicit order (AO-1B audit). |
| `ENUM_ADD_VALUES` `NotificationType` (+9 `VEHICLE_*`) | 1 | **Prohibited.** The current and the previous application both try to write these labels, so vehicle notifications cannot be stored in production today. Additive alternative in §12 / AO-D4. |

### 3.4 Changes to existing constraints and indexes made by the 14 migrations themselves

| Migration | Object | Effect | Verdict |
|---|---|---|---|
| `saas_sec35` | constraint `attendance_locked_periods_tenant_year_month_key` (UNIQUE tenantId, year, month) | dropped | **D**, prohibited → §9 |
| `saas_sec35` | index `attendance_locked_periods_year_month_key` (UNIQUE year, month) | dropped | **D**, prohibited → §9 |
| `saas_sec35` | index `attendance_locked_periods_global_year_month_uq` (UNIQUE year, month WHERE tenantId IS NULL) | dropped | **D**, prohibited → §9 |
| `saas_p7a_1` | `applicants.email` uniqueness, 6 polymorphic FKs, `reports_name_key`, `reports_name_owner_unique` | dropped **if present**. Not present in production, so a no-op. | **D** (conditional code), excluded (§5.2) |

---

## 4. Genuinely new columns and tables

### 4.1 Independent verification of the review's counts

| Claim (independent review) | Verified on the production-shaped baseline vs `expected-schema.json` |
|---|---|
| 24 new columns across 7 existing tables | **Confirmed: 24 columns, 7 tables** |
| 12 new functional tables | **Confirmed: 12** |
| 177 fields in them | **Confirmed: 177** |
| (65 existing column changes) | **Confirmed: 65 columns across 39 tables** |

New columns per table:
- `profile_notes` 10;
- `notification_email_outbox` 6;
- `documents` 3;
- `profile_note_attachments` 2;
- `document_types` 1;
- `employment_contracts` 1;
- `financial_records` 1.

New tables (fields):
- `appointments` (35);
- `profile_note_reminders` (23);
- `notification_digest_runs` (17);
- `role_permission_changes` (16);
- `notification_digest_items` (14);
- `document_requirement_refs` (14);
- `financial_batches` (13);
- `document_procurements` (11);
- `notification_subject_ledger` (11);
- `notification_dedup_ledger` (9);
- `appointment_events` (7);
- `profile_note_reminder_events` (7).

Full definitions: `102A` §C.

### 4.2 New columns: compliance

- **22 of 24** are nullable without a default. They are safe additive (**B**) and need no historical value.
- **2 of 24 need redesign (F).** `profile_notes."isPrivate" boolean NOT NULL DEFAULT false` and `profile_notes."sourceType" text NOT NULL DEFAULT 'PROFILE'` **fill every historical note** when added. That is auto-population, which `101` §4 prohibits.
  - Replacement: add both as **nullable, no default**.
  - The application treats `NULL` as `false` / `'PROFILE'` on read and always writes an explicit value.
  - The check `profile_notes_source_type_chk` becomes `"sourceType" IS NULL OR "sourceType" IN (…)`.
  - Every Prisma filter on these fields must include `NULL` where the default is meant (AO-1B audit list: `isPrivate: false` → `OR: [{isPrivate: false}, {isPrivate: null}]`).

### 4.3 New constraints that touch existing tables

| Constraint | Columns involved | Verdict |
|---|---|---|
| `documents_notification_mute_chk` | new columns only | C, permitted (historical rows: all NULL, pass) |
| `document_types_expiry_reminder_days_chk` | new column only | C, permitted |
| `notification_email_outbox_deferral_chk` | new columns only | C, permitted |
| `profile_notes_original_owner_chk`, `profile_notes_stage_source_chk`, `profile_notes_source_type_chk` | new columns only | C, permitted, with the NULL-tolerant rewrite of §4.2 |
| `employment_contracts_termination_not_contract_doc_chk` | new `terminationDocumentId` **and existing `documentId`** | **C, needs a decision.** It can refuse an update of the existing `documentId` by the old application, but only on rows where the new column is set. Alternative: application-level validation only (AO-D8). |
| UNIQUE `employment_contracts_terminationDocumentId_key`, UNIQUE `profile_notes_sourceStageNoteId_key` | new columns only | C, permitted (all NULL historically; NULLs are distinct) |
| FK `employment_contracts.terminationDocumentId → documents ON DELETE SET NULL` | new column → existing table | C, permitted. A document delete clears only the new column, never historical data. |
| FK `financial_records.batchId → financial_batches ON DELETE RESTRICT` | new column → new table | C, permitted |
| indexes on new columns of existing tables (`documents`, `profile_notes` ×3, `employment_contracts`, `financial_records`) and `notification_email_outbox (status, "notBefore")` | — | C, permitted. Lock impact reviewed per table size. `CREATE INDEX CONCURRENTLY` is proposed when a table is large (AO-1B). |

### 4.4 Foreign keys from new tables to existing tables: compatibility assessment

There are **16 foreign keys** from the 12 new tables to existing tables:
- 11 × `ON DELETE RESTRICT`;
- 3 × `CASCADE` (deleting only new-table rows);
- 2 × `RESTRICT` on `document_types`.

The previous application **hard-deletes** `users`, `employees`, `applicants`, `document_types`, `job_ads`, `job_types` and `documents` (`git grep` on the original-import revision `63527e8`; the same call sites exist on the RC; the running production image is `1a0280f`, `97` §1).

| New table → existing | ON DELETE | Old app deletes parent? | Effect after AO-1 | Assessment |
|---|---|---|---|---|
| `appointments.employeeId` → `employees`, `.applicantId` → `applicants` | RESTRICT | yes | Deleting a person **with an appointment** is refused. The old app gets an FK error (HTTP 500). | **Violates `101` §4** (silently prevents a permitted deletion). |
| `appointments.createdById`, `.responsibleUserId` → `users` | RESTRICT | yes | Deleting a user who created or owns an appointment is refused. | Same |
| `profile_note_reminders.assigneeId`, `.createdById` → `users` | RESTRICT | yes | Same for reminders. | Same. Note: production's existing `profile_notes.createdById → users ON DELETE RESTRICT` already refuses deleting note authors. |
| `profile_note_reminders.noteId` → `profile_notes` | RESTRICT | no direct delete | Refuses a note delete with reminders. | Compatible |
| `financial_batches.actorId` → `users` | RESTRICT | yes | Refuses deleting a user who ran a batch. | **Violates** |
| `document_procurements.documentTypeId`, `document_requirement_refs.documentTypeId` → `document_types` | RESTRICT | yes | Refuses deleting a document type in use by new features. | **Violates** |
| `document_requirement_refs.jobAdId` / `.jobTypeId` / `.stageTemplateId` | CASCADE | yes / yes / no | Parent delete also deletes the new requirement-ref rows. No history is affected. | Compatible |
| `appointments.tenantId`, `profile_note_reminders.tenantId`, `financial_batches.tenantId` → `tenants` | RESTRICT | no tenant delete | none | Compatible |

The violation appears **only after** the new features create rows, and only for those parents. It is still a behavioural change for the old application, so a decision is needed (**AO-D5**). Options:

| Option | Integrity | Old app compatibility | Recommendation |
|---|---|---|---|
| **O1** Keep RESTRICT. Document the refusal as a known rollback-time limitation. The new app already refuses these deletes with 409 (F-2/F-3). | strongest | old app returns 500 on such deletes | not compliant without a PO waiver |
| **O2** Actor columns (`createdById`, `responsibleUserId`, `assigneeId`, `actorId`) nullable with `ON DELETE SET NULL`, plus an immutable actor snapshot column (name, email hash). Subject columns (`employeeId`, `applicantId`) `ON DELETE CASCADE` (deletes only new appointments of a deleted person). `documentTypeId` `ON DELETE SET NULL` / CASCADE. | strong; audit actor survives as a snapshot | full | **recommended** |
| **O3** No DB FKs to existing tables. Application existence checks under `FOR KEY SHARE`, consistent with the 40 existing app-enforced relationships (§8.3). | application-level only | full | acceptable fallback |

---

## 5. Classification of the 14 pending migrations

Every statement is listed individually in **`102A` §D**, with its line, captured statement ids, class, observed effect on the production shape and assessment.

### 5.1 Summary

Classes:
- **A** existing object, no change
- **B** safe additive
- **C** conditional additive
- **D** prohibited modification of an existing object
- **E** historical data modification
- **F** requires an alternative implementation

| Migration | Stmts | A | B | C | D | D+E | E | F | AO-1 disposition |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `saas_p7a_1_startup_schema_consolidation` | 178 | 143 | | | 18 | 2 | 15 | | **Excluded entirely**; replaced by a read-only recognition check (§5.2) |
| `saas_sec35_attendance_lock_isolation` | 12 | 3 | | 1 | 5 | | | 3 | **Excluded entirely**; replaced by the lock-extension table (§9) |
| `saas_tw006_contract_termination_document` | 5 | 1 | 1 | 3 | | | | | re-issued as AO-1 additive SQL (AO-D8) |
| `saas_bd32_unified_profile_notes` | 17 | 1 | 10 | 4 | | | | 2 | re-issued, 2 columns nullable (§4.2) |
| `saas_tw005_document_procurement` | 6 | 1 | 4 | 1 | | | | | re-issued (FK per AO-D5) |
| `saas_tw023_document_notification_mute` | 6 | 1 | 3 | 2 | | | | | re-issued unchanged in substance |
| `saas_tw022_expiry_reminder_intervals` | 3 | 1 | 1 | 1 | | | | | re-issued unchanged in substance |
| `saas_tw021_notification_delivery_controls` | 16 | 4 | 10 | 2 | | | | | re-issued unchanged in substance |
| `saas_twp6_1_notification_reliability` | 14 | 1 | 13 | | | | | | re-issued unchanged in substance |
| `saas_twp6_2_document_requirement_refs` | 6 | 1 | 4 | 1 | | | | | re-issued (FK per AO-D5) |
| `saas_twp6_3_note_reminders` | 9 | 1 | 7 | 1 | | | | | re-issued (FK per AO-D5) |
| `saas_twp6_4_appointments` | 11 | 1 | 9 | 1 | | | | | re-issued (FK per AO-D5) |
| `saas_twp6_5_financial_batches` | 7 | 1 | 4 | 2 | | | | | re-issued (FK per AO-D5) |
| `saas_p7a_rbac_1_role_permission_history` | 5 | 1 | 4 | | | | | | re-issued unchanged in substance |
| **Total** | **295** | **161** | **70** | **19** | **23** | **2** | **15** | **5** | |

**Measured effect on the production shape** (statement by statement, §0.3):
- **Catalog:** only the three `saas_sec35` removals changed an existing object. Everything else that changed the catalog was an addition.
- **Data:** only the 12 `system_settings` inserts of `saas_p7a_1` added rows to an original table (12 rows). **No original row was changed or removed** by any statement on this synthetic data. Conditional statements (backfills, seeds, type conversions) are classified by what their code can do, not by the synthetic outcome.

**Why "re-issued".** The existing migration files are **never edited** (`101` §3), and their checksums are part of the release manifest. AO-1 therefore needs **new** migration directories containing only the approved additive statements (phase AO-1C). The 14 existing directories stay in the repository and in the 13+14 history of development databases. On production they are **never applied**. How production history is recorded without falsifying it: AO-D2.

### 5.2 `saas_p7a_1_startup_schema_consolidation`

On the production shape, **every object the consolidation would create already exists**: all 178 statements are no-ops except the 12 settings inserts. Production was booted by the old application, whose start-up DDL created these objects with **production's own definitions**, and those definitions differ from the development baseline (the 29 `OBJECT_EXISTS_WITH_OTHER_DEFINITION` blockers of `99`).

The statement groups are handled as instructed:

| Instruction | Statements | AO-1 handling |
|---|---|---|
| Remove destructive / incompatible operations | S001–S002, S091 (drop `applicants.email` uniqueness); S085–S090 (drop 6 polymorphic FKs); S172–S174 (drop `reports` name uniqueness); S029–S031, S043, S156–S158 (ADD VALUE to existing ENUMs) | excluded (D) |
| No historical backfills | S013 (`financial_record_deductions` from `financial_records`) | excluded (E) |
| Do not remove existing unique constraints | S001–S002, S091, S172–S174 | excluded |
| Do not convert vehicle / work-history fields | S045 (`employee_work_history."eventType"` enum → text), S055 (`vehicles` status / fuelType / type enum → text **plus an UPDATE of every vehicle's `type`**) | excluded (D+E) |
| Do not auto-insert missing historical settings | S057–S080 (12 × `system_settings` vehicle lookups); S015–S027, S047–S054 (seed when a table is empty) | excluded (E). The application falls back to built-in defaults when a key or table is empty (read-only, §12). |
| Recognize existing objects without altering them | the 143 class-A statements (CREATE … IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, guarded ADD CONSTRAINT, CREATE TYPE if missing) | excluded; replaced by the compatibility baseline. The readiness check verifies each object **exists with its production definition** (§11.4). |

Result: **AO-1 contains no consolidation migration at all.** The single purpose it had on a fresh install, creating the start-up objects on an empty database, belongs to the fresh-install path. That path is built from the production compatibility baseline, not from the development baseline (§14, AO-1C).

### 5.3 `saas_sec35_attendance_lock_isolation`

Excluded. The three removals violate DB-04, and the three new unique indexes constrain existing columns of an existing table. Redesign: §9.

### 5.4 The twelve feature migrations

Their content is additive, apart from:
- 2 F columns (§4.2);
- the FKs to existing tables (§4.4);
- one CHECK involving an existing column (§4.3).

Each also contains `IF NOT EXISTS` / "verify the result" DO blocks (class A, read-only). In AO-1 they will fail closed when an object exists with another definition. They will not adopt it.

---

## 6. Alternatives for every prohibited modification

| Prohibited modification | Where | Alternative (additive or application) | Implications |
|---|---|---|---|
| 37 + 5 timestamp type/precision changes | R1 | Prisma `@db.Timestamptz(p)` / `@db.Timestamp(6)`; instants handled in UTC; no rounding on write; DTO serialization ISO-8601 | Mixed column types stay. Reports must not compare `timestamptz` with `timestamp` without explicit `AT TIME ZONE 'UTC'` (AO-1B audit of raw SQL). |
| 17 default changes | R1 | `@default(dbgenerated("<production expr>"))`, or explicit values in code (`updatedAt` set by `@updatedAt`, which Prisma sends from the client) | None for the new app. The old app is unaffected. |
| 2 `uuid` → `text` | R1 | `String @db.Uuid`; reject non-uuid input with 400 | None |
| `text` → ENUM (`employee_workflow_assignments.status`) | R1 | `String` + a TypeScript union/const validated in DTOs and on every write; a read adapter maps unknown historical values to "unknown" and keeps them unchanged | Unknown historical labels stay as they are (shown read-only) |
| `users.preferredLanguage`, `users.timeZone` DROP NOT NULL | R1 | the application always writes a value | none |
| `workshops.status` SET NOT NULL | R1 | read adapter `?? 'ACTIVE'`; writes always set a value | none |
| 40 missing FKs | R1 | application-enforced relationships (§8.3) | integrity depends on the application; direct SQL is unprotected (§8.5) |
| 39 FK definition replacements | R1 | keep production; handle `reviewedById` (AO-D7) | none at runtime except AO-D7 |
| 9 constraint + 7 index renames | R1 | keep production names | none |
| 9 index additions on existing columns | R1 | application-level uniqueness under advisory lock where uniqueness is relied on; optional separately reviewed performance index | slightly more application code |
| 2 ENUM reorders | R1 | explicit ordering in code | none |
| `NotificationType` +9 labels | R1 | additive `notifications."eventCode" text NULL` (or a new table), with `type` = an existing label (AO-D4) | Old app ignores the new column. Vehicle notifications become storable for the first time. |
| Consolidation D / E / D+E statements | `saas_p7a_1` | excluded; read fallbacks for missing settings and seeds | none |
| Attendance-lock uniqueness removal + new uniqueness | `saas_sec35` | additive lock-extension table (§9) | Rollback-time limitation (§9.6) |
| `NOT NULL DEFAULT` on `profile_notes` | `saas_bd32` | nullable + read default | filters must treat NULL as the default |
| `NOT VALID` FK exceptions (F-1) | `100` | removed; app-level protection (§8) | — |

---

## 7. Prisma compatibility strategy

### 7.1 Principle

`schema.prisma` must describe **production exactly**:
- physical names via `@map` / `@@map`;
- native types (`@db.Timestamptz(6)`, `@db.Timestamp(6)`, `@db.Timestamptz(3)`, `@db.Uuid`, `@db.VarChar(n)`, `@db.Decimal(p,s)`);
- nullability and defaults (`dbgenerated`).

Where production stores a value differently from what the domain wants (TEXT vs ENUM, nullable vs required), the **application adapts**:
- DTO validation;
- read adapters for NULL and unknown values;
- explicit writes.

### 7.2 What the Prisma diff shows today

Against the production shape, `prisma migrate diff` of the current schema produces **354 statements**, including:
- **5 `DROP TABLE`**: `backup_schedule_claims`, `maintenance_record_attachments`, `maintenance_type`, `notification_email_outbox`, `storage_purge_queue`. These exist in production, are created by start-up/raw SQL, and are not modelled in Prisma.
- **17 `DROP COLUMN`**:
  - `maintenance_records` × 11;
  - `notification_preferences.preferences`, `notifications.digestedAt`, `roles.notificationDefaults`;
  - `saas_phase1_seq_snapshot.tenantId`, `workflow_stages.tenantId`;
  - `employee_workflow_assignments.status` (drop and re-add as an ENUM).
- **41 `SET DATA TYPE`**, **9 `ADD VALUE`**, **3 `DROP TYPE`**, **47 `DROP CONSTRAINT`**, **25 `DROP INDEX`**, **13 index and 9 constraint renames**.

`evidence/ao-1a/prisma-diff-prod-to-schema.{sql,txt}`.

**Consequence.** Any `prisma db push`, `migrate reset` or `migrate dev` against a production-shaped database **would destroy production data**. This is already prohibited (`101` §3). AO-1B adds a gate check that fails if this diff, restricted to pre-existing objects, is not empty. The target is a schema whose diff against production contains **only** the approved additive statements.

### 7.3 Changes to `schema.prisma` (phase AO-1B, design only here)

| Item | Change |
|---|---|
| 5 production tables not in Prisma | Add as models (`@@map`), or keep them raw-SQL-only and list them in an "unmanaged objects" allowlist of the gate. Recommended: model them, read-only where the app only reads. |
| 17 production columns not in Prisma | Add as optional fields with native types. They are never dropped. |
| 65 columns of `102A` §A | Native types / defaults / optionality as listed |
| `employee_workflow_assignments.status` | `String` (not `WorkflowAssignmentStatus`). The Prisma ENUM stays for typing in code only (no `@db` mapping). |
| `NotificationType` | Prisma ENUM = the 9 production labels only. `VEHICLE_*` moves to the additive field (AO-D4). |
| `VehicleStatus`, `VehicleType`, `WorkHistoryEventType` (production-only ENUMs, unused by columns that are text) | Declared in Prisma so the diff does not drop them. Never used for writes. |
| Production FK names / actions | `@relation(map: "<production name>", onDelete: …, onUpdate: NoAction)` matching production. The 40 FK-less relations use `relationMode`-free plain scalar fields (no `@relation`) or `@relation` with an exclusion note (Prisma only creates FKs through migrations, which are hand-written here). |
| Unique / index names | `@@unique(map: …)`, `@@index(map: …)` with production names |

### 7.4 Rules

- Never `prisma db push`, `prisma migrate reset`, or `prisma migrate dev` outside a local throwaway database. The existing `"prisma:migrate": "prisma migrate dev"` npm script and the test-only `db push --accept-data-loss` in `scripts/migrations/verify-maintenance-migration.sh` get a local-only guard in AO-1B.
- Never `prisma migrate resolve --applied` against a real database. Its test use in `scripts/ci/image-checks.sh` stays CI-throwaway-only.
- Never rewrite historical migration checksums or contents.
- `prisma generate` is the only Prisma command the build uses.

---

## 8. Historical orphans: handling strategy and FK-dependent guarantees

### 8.1 Facts

From the restored production backup (§0.5):

| Relationship | References | Missing parents |
|---|---:|---:|
| `attendance_records.employeeId` | 152 | 3 |
| `candidate_workflow_assignments.candidateId` | 4 | 4 |
| `employee_stage_approvals.employeeId` | 6 | 3 |
| `employee_workflow_assignments.employeeId` | 3 | 3 |
| `employment_contracts.documentId` | 1 | 1 |
| `employment_contracts.employeeId` | 1 | 1 |
| **Total** | **167** | **10 distinct** (15 per-relationship) |

- The missing-parent counts are lower than the maxima in `100` (5, 4, 5, 3, 1, 1). AO-1 records the **actual** counts.
- All 167 lack a direct tenant stamp, or are in a table without a direct tenant column.

### 8.2 Strategy

**Every record is preserved exactly.** AO-1 does **not**:
- delete orphans;
- restore employees;
- fabricate parents;
- assign tenants;
- change FK values;
- add `NOT VALID` FKs to existing fields.

The six relationships stay as they are in production: **without** database FKs.

**F-decisions under AO-1:**

| F | Under AO-1 |
|---|---|
| F-1 (six NOT VALID FKs) | **Withdrawn from the release path.** No FK on existing fields. |
| F-2 (no permanent deletion of an employee with history) | **Kept**, application-enforced (`employee-history-protection.ts`). Now also covers dependants that the absent FKs would have cascaded (§8.3). |
| F-3 (FK refusal → 409) | **Kept** for the FKs that exist (production's own plus new-structure FKs) and for application-level refusals. |
| F-4 (orphan attendance excluded from payable totals, shown separately) | **Kept** (`reports/historical-orphans.ts`) |
| F-5 (payroll lock fail-closed on orphan attendance) | **Kept**. Applies to the redesigned lock model (§9). |
| F-6 (orphan workflow records platform-only, no unsafe dereference) | **Kept** (`pipeline/workflow-orphan.ts`, `scripts/nullable-parent-deref-check.mjs`) |
| F-7 (destructive-operation freeze) | **Kept**, prepared, activated only by operational instruction |
| F-8 (exception record: constraint comment + audit row) | **Redesigned.** There is no constraint to annotate. It becomes a **read-only orphan inventory**: the 6 relationships, the counts and a fingerprint of hashed row ids. It is stored in the release evidence and checked by the gate's data comparison: the orphan set must be identical before and after. Optionally it is persisted in a **new** table `orphan_reference_inventory` (additive; AO-D6). |
| F-9 (`OK_PENDING_VALIDATION`) | **Redesigned.** Readiness recognizes "relationship application-enforced, no DB FK, historical orphans = inventory" as the expected production state. Outcome `OK`. No pending-validation state, no validation step. |
| F-10 (long-term handling after go-live) | unchanged (post-production decision) |
| F-11 (backup / DR preserve everything) | **Kept**: every record, the inventory and the new structures. The NOT VALID state no longer exists. |

### 8.3 Integrity guarantees that depended on a database FK

These are the relationships whose guarantee would have come from a database FK:
- the 40 absent FKs of §3.1, including the six orphan relationships (all listed in `102A` §B.1);
- if option O3 is chosen, also the 16 new-table FKs of §4.4.

Each relationship needs up to four guarantees:

| # | Guarantee the FK gives | Application replacement (concurrency-safe) |
|---|---|---|
| G1 | **No new orphan on insert/update:** the referenced parent exists. | In the writing transaction: `SELECT 1 FROM parent WHERE id = $1 FOR KEY SHARE` before the write. The row lock blocks a concurrent parent delete until commit. Implemented in one helper `assertParentExists(tx, table, id)` used by every create/update path of the relationship. A static check lists every Prisma write to the child and fails if the helper is not on the path (same pattern as the existing `@tenant-reviewed` lint). |
| G2 | **CASCADE:** children are removed with the parent. | The parent-delete service deletes or soft-deletes dependants **in the same transaction**, after `SELECT … FOR UPDATE` of the parent. For history-bearing parents (employees, applicants with workflow history) F-2 refuses the permanent delete (409). Soft delete stays available. |
| G3 | **SET NULL:** the reference is cleared when the parent is removed. | The parent-delete transaction clears the references explicitly (`UPDATE child SET col = NULL WHERE col = $1`). This is **normal authorized application behaviour after deployment**, not a migration-time data change. Reads are null-safe. |
| G4 | **RESTRICT:** the parent cannot be removed while referenced. | The parent-delete transaction takes `FOR UPDATE` on the parent, then checks for references, and refuses with 409 (F-3 message) if any exist. |

**Concurrency proof obligation (AO-1B tests).**
- G1 versus a concurrent delete: `FOR KEY SHARE` (writer) and `FOR UPDATE` (deleter) on the same parent row conflict. One waits. The deleter then sees the new child (G2 / G4), or the writer sees the parent gone (refusal).
- Tests run two real transactions with an injected pause, for each relationship class (CASCADE / SET NULL / RESTRICT), on PostgreSQL 18.3 and 16.

**Uniqueness that development enforced by index** (the unique `ADD_INDEX` entries of §3.3):
- `pg_advisory_xact_lock(hashtextextended('<table>:<key>', 0))`, then `SELECT … WHERE key = $1`, then insert, all in one transaction.
- This is the same pattern as the existing payroll-lock keys.

### 8.4 Existing application protections kept

All application protections listed in the decision are kept:
- historical attendance excluded from payable totals, with separate historical reporting (F-4);
- restricted, platform-only visibility of unowned records (F-6);
- payroll locks fail closed (F-5, §9);
- no permanent deletion of an employee with history (F-2);
- no broken workflow links and no unsafe dereferencing (F-6 + deref check);
- no new orphans through the application (G1);
- concurrency-safe enforcement (§8.3).

### 8.5 Residual limitations (direct SQL)

Without database FKs, **direct SQL** can create orphans, delete parents without cascading, or leave stale references. This includes:
- `psql`;
- a DB console;
- an old application instance during rollback;
- any tool bypassing the backend.

Mitigations:
- the application role is the only writer;
- the gate's orphan inventory and a periodic **read-only integrity report** (counts per relationship, compared with the inventory) detect drift;
- detection only: nothing is auto-fixed (DB-05).

This is the accepted trade-off of DB-04. AO-D3 records it.

---

## 9. Attendance payroll-lock redesign (replaces `saas_sec35`)

### 9.1 Production state (kept unchanged)

`attendance_locked_periods`:
- columns `id, year, month, lockedById, lockedAt timestamptz, reason, tenantId, employeeId`;
- PK `id`;
- FK `lockedById → users ON DELETE SET NULL`.

| Existing object | Rule |
|---|---|
| UNIQUE constraint `attendance_locked_periods_tenant_year_month_key` (tenantId, year, month) | one lock per tenant and month |
| UNIQUE index `attendance_locked_periods_year_month_key` (year, month) | **one lock row per month in the whole database** |
| UNIQUE index `attendance_locked_periods_global_year_month_uq` (year, month) WHERE tenantId IS NULL | one NULL-tenant row per month |
| indexes on employeeId, tenantId, (year, month) | lookup |

Because of `year_month_key`, production can hold **at most one lock row per month across all tenants and employees**. This is exactly the SEC-35 defect. All of it stays.

### 9.2 Additive design: new table `attendance_period_locks`

```
attendance_period_locks (NEW)
  id            text PRIMARY KEY
  scope         text NOT NULL CHECK (scope IN ('TENANT','EMPLOYEE'))
  tenantId      text NOT NULL           -- owner tenant (authoritative, from the employee for EMPLOYEE scope)
  employeeId    text NULL               -- set iff scope = 'EMPLOYEE'
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2100)
  month         integer NOT NULL CHECK (month BETWEEN 1 AND 12)
  lockedById    text NULL
  lockedAt      timestamptz(6) NOT NULL DEFAULT now()
  reason        text NULL
  createdAt     timestamptz(6) NOT NULL DEFAULT now()
  CHECK ((scope = 'EMPLOYEE') = (employeeId IS NOT NULL))
  UNIQUE (tenantId, year, month)              WHERE scope = 'TENANT'
  UNIQUE (employeeId, year, month)            WHERE scope = 'EMPLOYEE'
  INDEX  (tenantId, year, month)
attendance_period_lock_events (NEW, append-only audit: LOCK / UNLOCK, actor, at, reason, lockId, scope, keys)
```

- Only new structures and constraints on them.
- **No FK to existing tables** (O3 style, consistent with §4.4), so deleting a user or employee is never blocked by a lock.
- The actor is kept as `lockedById` plus the audit event.

### 9.3 Effective lock (enforcement)

A month `(year, month)` is locked for an attendance record of employee `E` with owner tenant `T` (and the record's own stamp `S` for orphans, F-5) if **any** of the following holds:

1. **legacy employee lock**: a legacy row `employeeId = E`;
2. **legacy tenant lock**: a legacy row `employeeId IS NULL AND tenantId IN (T, S)`;
3. **legacy global lock**: a legacy row `employeeId IS NULL AND tenantId IS NULL`.
   - This keeps the **legacy global semantics**: it locks every tenant.
   - `100`/BD-41-B applied it to orphan records only. AO-1 keeps the exact rule implemented today. A change is AO-D9.
4. **new employee lock**: a new row `scope = 'EMPLOYEE' AND employeeId = E`;
5. **new tenant lock**: a new row `scope = 'TENANT' AND tenantId IN (T, S)`.

**Fail closed.** If either table cannot be read, or ownership cannot be established, the write is refused (`lockStateUnavailableError`, `orphanLockUnverifiableError`). This is the current behaviour, extended to two sources.

**Concurrency.** The existing advisory keys are reused unchanged (`payroll-lock.enforcement.ts`):
- tenant-month: shared for writes, exclusive for tenant-lock changes;
- employee-month.

Lock creation in the new table takes the same exclusive key before its existence check. Attendance writes take the shared key before reading both tables. The existing deadlock-free ordering is preserved.

### 9.4 Creating and removing locks

- **New locks** (tenant or employee scope) are written **only** to `attendance_period_locks`. Never to the legacy table, whose global uniqueness cannot hold them.
- **Legacy locks** are never rewritten, re-stamped or migrated.
- Unlocking a legacy row stays the existing authorized operation (delete of that row, same authority as today). This is a normal application operation after deployment, not a migration change. Whether tenants may still remove a legacy global row is AO-D9.
- Unlocking a new lock deletes the new row and appends an audit event.

### 9.5 Preserved guarantees

- Historical locks: unchanged and still enforced.
- Legacy global lock semantics: unchanged.
- Payroll-lock enforcement: not weakened. The effective set is a superset of today's.
- Tenant isolation: tenant users see and manage only locks of their tenant (existing `attendance-lock.policy.ts` attribution rules, applied to both tables).
- Finance payroll lock (`finance-payroll-lock.ts`) reads the same effective set.

### 9.6 Rollback limitation

The old application reads only the legacy table. **After a rollback, locks created in the new table are not enforced by the old application.** Mitigations:
- the rollback runbook lists the new-table locks (read-only report);
- payroll-relevant edits for those months are frozen operationally until re-locked in the old model where possible;
- a PO decision is needed (AO-D10).

---

## 10. Exact data preservation strategy

1. **No data statement in AO-1 migrations.** AO-1 migrations may contain only:
   - `CREATE TABLE`, `CREATE TYPE`, `CREATE INDEX`;
   - `ALTER TABLE … ADD COLUMN <nullable, no default>`;
   - `ALTER TABLE <new table> ADD CONSTRAINT`;
   - read-only guard / verification blocks.
   
   No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `COPY` or `EXECUTE` on pre-existing tables. Enforced statically by the gate (§11.3).
2. **No start-up DDL or DML.** The application performs no schema change and no data repair at start-up (already true since Phase 7A L-1). Readiness is read-only.
3. **Exact before/after proof** for every release on a synthetic production-shaped database, and for the operator on the restored backup before production (DB-07): §11.2.
4. **Sub-millisecond timestamps.**
   - The 38 sub-millisecond values stay in their `timestamp` / `timestamptz` columns.
   - JavaScript `Date` has millisecond precision, so the application must **never write back an unchanged timestamp field**: Prisma updates send only changed fields, and AO-1B adds a test for every update DTO.
   - Historical values are displayed rounded but stored unchanged.
5. **Tenant stamps, orphans, settings and seeds:** never backfilled or inserted by the release. Missing settings or seed rows are handled by read fallbacks.
6. **Backup before deployment.** A full backup (both formats) remains mandatory before any production execution (`95` / `96`, DB-07). Restore drills verify old and new structures (§14, T-9).

---

## 11. Compatibility gate design (DB-06)

### 11.1 Inputs

| Input | Content |
|---|---|
| `prisma/release/compatibility/production-baseline.json` (new, AO-1B) | Full catalog of the production database, definitions only, captured with the §11.2 reader from the restored backup by the operator (AO-D1). Committed with its sha256. No data. |
| `prisma/release/compatibility/ao-spec.json` (new) | The approved additive specification: every object each AO migration may add (kind, table, name, exact definition), with a sha256 per migration file. |
| Release migrations (`ao_*` directories) | the SQL under test |

### 11.2 Catalog and data readers

**Catalog** (prototype: `evidence/ao-1a/tools/lib.mjs` `fullCatalog`). A flat map `path → exact definition` covering:
- schema owner and ACL; extensions;
- ENUM labels and **sort order**; domains;
- every relation: kind, persistence, RLS flags, options, replica identity, owner, ACL;
- every column: `format_type` (type, length, precision, scale, timestamp precision, time-zone), NOT NULL, default expression, identity, generated, collation, storage, attnum, column ACL;
- every constraint: kind, definition, validated, deferrable, backing index;
- every index: definition, valid/ready;
- every sequence: type, start/min/max/increment/cycle/cache, owned-by;
- triggers (definition, enabled); views; functions (full definition, owner, ACL); policies; rules; default privileges.

**Data.** For every original table, using only its **original** columns:

`SELECT count(*), md5(string_agg(ROW(<cols>)::text, E'\n' ORDER BY ROW(<cols>)::text COLLATE "C"))`

- Session settings are fixed: `TimeZone=UTC`, `DateStyle=ISO,YMD`, `IntervalStyle=postgres`, `extra_float_digits=3`, `bytea_output=hex`.
- No millisecond truncation, no projection, no excluded table.
- On a mismatch, the full sorted row lists are compared to report inserted, removed and changed rows.
- `_prisma_migrations` is compared separately: original rows unchanged; new rows only for the approved AO migrations, with matching checksums.

### 11.3 Static SQL review (before execution)

The gate parses each AO migration (statement splitter with dollar-quote handling: `lib.mjs` `splitSql`). It **refuses**:
- any `DROP`, `RENAME`, `ALTER COLUMN`, `ALTER TYPE`, `TRUNCATE`;
- `UPDATE` / `DELETE` / `INSERT` / `COPY` on a non-new table;
- `GRANT` / `REVOKE` / `OWNER`;
- `CREATE OR REPLACE` of an existing function or view;
- a trigger on an existing table;
- `EXECUTE` / `format()` (dynamic SQL) unless the exact statement hash is in the reviewed allowlist;
- any object not in `ao-spec.json`.

### 11.4 Execution checks (synthetic production-shaped database, PostgreSQL 18.3 and 16)

1. Build the production-shaped database from `production-baseline.json` plus synthetic data. The data includes orphans, sub-millisecond values, NULL-heavy rows and every ENUM label.
2. Snapshot the catalog and data.
3. Apply the AO migrations **statement by statement**, re-snapshotting after each (as §0.3).
4. **Fail** if any pre-existing path is removed or modified, or if any original row changes.
5. **Fail** if any added path is not in `ao-spec.json`, or its definition differs from it.
6. **Fail** if the Prisma diff (`migrate diff` production-baseline+AO → `schema.prisma`) contains any statement on a pre-existing object.
7. Readiness (`schema-readiness.ts`) must report `OK` against **production-baseline + ao-spec**, not against the development baseline.

**Negative controls**, each of which must fail the gate:
- a type change; a dropped index; an ENUM label addition; a NOT NULL DEFAULT column;
- an `UPDATE` of an original row; a 1-µs timestamp change;
- a grant change; a renamed constraint;
- dynamic SQL; an unlisted object.

### 11.5 Integration

- New gate step `additive-compat` in `backend/scripts/ci/release-gate.sh`, run in the `release-gate.yml` CI workflow with synthetic data only (no production credential in CI).
- `release-migrate.mjs` refuses `upgrade` unless the gate evidence for the exact release sha and `ao-spec.json` sha is present and passing.
- No bypass flag. A failing gate means the release is changed, never the gate.

### 11.6 Making R1 non-executable in the normal path (AO-1B, design)

- `release-migrate.mjs` drops R1 from its procedure. The current `upgrade` already refuses on the production shape (`PREFLIGHT_BLOCKED`), so nothing runs by accident today.
- `reconcile-production-schema.mjs` `plan` / `apply` refuse with `R1_NOT_APPROVED` (policy `101`) unless the self-test token is present.
  - The self-test token is used only by the synthetic self-tests, which stay as historical regression evidence.
  - The spec moves to `prisma/release/reconciliation/rejected/` with its sha256 unchanged.
- The 14 existing migration directories stay listed in the manifest for development databases. `release-migrate` refuses to apply them to a database whose catalog matches the production baseline (`PRODUCTION_SHAPE_REQUIRES_AO_PATH`).
- Runbooks `95`–`99` mark every R1 step **NOT APPROVED – DO NOT RUN** (done in this phase, documentation only).
- None of these is a silent bypass: each incompatible check is **replaced** by an explicit AO check (§11.4) that is at least as strict.

---

## 12. Features that need application changes

| Feature (`§8` of the decision) | Status under AO-1 | Application change (AO-1B/C) |
|---|---|---|
| Multi-tenant isolation, tenant-aware authz, agency permissions | kept | none to the model. Readiness checks production names. |
| Employee, candidate, workflow / pipeline | kept | G1–G4 helpers on the 40 FK-less relationships (§8.3); `employee_workflow_assignments.status` as `String` + validation |
| Attendance / payroll protection | kept, redesigned | §9: lock-extension table, enforcement over both tables, UI listing both |
| Employment contracts; termination docs (TW-006) | kept | `employment_contracts.id`/`employeeId` uuid typing; termination check per AO-D8 |
| Unified profile notes (BD-32) | kept | `isPrivate` / `sourceType` nullable + read defaults (§4.2) |
| Document procurement (TW-005), document requirement refs (P6-2) | kept | FK option per AO-D5 |
| Document notification muting (TW-023), configurable expiry reminders (TW-022) | kept | none |
| Notification delivery controls (TW-021), reliability / dedup (P6-1) | kept | `notification_email_outbox` modelled in Prisma (currently raw SQL) |
| Vehicle notifications (`VEHICLE_*`) | **cannot be stored in production today** (labels absent) | additive `notifications."eventCode"` + existing `type` label (AO-D4) |
| Note reminders (P6-3), appointments (P6-4), financial batches (P6-5) | kept | FK option per AO-D5 (actor snapshot columns if O2) |
| Role / permission change history | kept | none |
| Protected file access; backup / DR | kept | backup/restore drill covers old and new structures, plus the orphan inventory |
| Security improvements; all languages | kept | new 409 messages (G4, AO-D7) in every language |
| Settings and reference defaults (vehicle lookups, finance transaction types, work-history event types) | kept | read fallback to built-in defaults when a key or table is empty. **No insert at migration or start-up.** An administrator may save values through the normal settings UI. |
| Sorting by `AttendanceStatus` / `CandidateProgressStatus` | kept | explicit ordering where relied on |
| User deletion with `candidate_delete_requests.reviewedById` | changed behaviour | AO-D7 |

**No feature has to be dropped.**
- The features that need a PO decision are payroll locks under rollback (AO-D10) and the FK options (AO-D5).
- The vehicle notification storage (AO-D4) is a gain: today it fails.

---

## 13. Risks, limitations and decisions needed

### 13.1 Risks and limitations

| # | Risk / limitation | Mitigation |
|---|---|---|
| R-1 | The fixture's ownership, grants, collation, sequences and function bodies are development-side (§0.2). | Capture the full production baseline (AO-D1) before AO-1B gate work. |
| R-2 | Integrity of 40 (+6) relationships is application-only; direct SQL can break it. | G1–G4 + static coverage check + read-only integrity report (§8.5). |
| R-3 | Rollback to the old app ignores new-table payroll locks. | Runbook report + operational freeze; AO-D10. |
| R-4 | Writing back a millisecond-rounded timestamp would change a sub-millisecond value. | Only changed fields are written; test per update DTO (§10.4). |
| R-5 | Prisma schema drift reappears in future work. | Gate step 6 (§11.4); `prisma migrate dev` guarded to local throwaway databases. |
| R-6 | Index builds on large existing tables lock writes. | Size review; `CONCURRENTLY` outside the migration transaction where needed; maintenance window (DB-07). |
| R-7 | The 14 existing migration directories remain applied on development and staging databases built from the dev baseline. Those environments differ from production. | Test environments are rebuilt from the production baseline (AO-1C). The dev baseline becomes a legacy artifact. |
| R-8 | Mixed `timestamp` / `timestamptz` columns in raw SQL reports. | AO-1B raw-SQL audit (`$queryRaw` call sites) with explicit `AT TIME ZONE`. |
| R-9 | The orphan figures (§8.1) come from the PO. The gate verifies only that the set does not change. | Inventory fingerprint captured by the operator together with AO-D1. |

### 13.2 Decisions needed (product owner)

| Id | Question | Options | Recommendation |
|---|---|---|---|
| **AO-D1** | May the operator capture the **full production compatibility baseline** (catalog definitions only, read-only) and the orphan-inventory fingerprint (hashed ids, counts) from the **restored local backup** with a provided read-only script? | yes / no | yes. Without it, ownership, grants and sequences are not verified against production. |
| **AO-D2** | How is AO-1 recorded in production's `_prisma_migrations`? | (a) new `ao_*` migration rows only, the 14 old names never recorded; (b) no Prisma history, a separate `tempworks_release` history table (new) | (a). It is truthful: only what was applied is recorded. |
| **AO-D3** | Accept application-level integrity for the 40 FK-less relationships (+ orphans) with the residual direct-SQL limitation (§8.5)? | accept / require a separate DB-level design | accept |
| **AO-D4** | Vehicle notification kinds | (a) `notifications."eventCode" text NULL` + `type = 'COMPLIANCE'`; (b) new table `vehicle_notification_details`; (c) new independent ENUM column | (a) |
| **AO-D5** | FKs from new tables to existing tables (§4.4) | O1 RESTRICT (waiver needed) / O2 SET NULL + snapshot + CASCADE / O3 no FK | O2 |
| **AO-D6** | Persist the orphan inventory in a new table `orphan_reference_inventory`, or keep it in release evidence only? | table / evidence only | evidence only, plus the gate check |
| **AO-D7** | `candidate_delete_requests.reviewedById` (production NO ACTION): clear explicitly on user delete, or refuse with 409? | clear / refuse | refuse (409). Keeps the review history intact. |
| **AO-D8** | `employment_contracts_termination_not_contract_doc_chk` touches the existing `documentId` | keep the CHECK / application-only validation | application-only |
| **AO-D9** | Legacy global lock rows: keep today's rule (applies to orphan records only per BD-41-B) and who may remove them | keep / extend to all records | keep; removal platform-only |
| **AO-D10** | Rollback with new-table locks (§9.6) | accept with runbook freeze / require dual-write (not possible with the legacy uniqueness) | accept with the runbook freeze |
| **AO-D11** | Index builds on large tables: maintenance window or `CONCURRENTLY` | window / concurrently | concurrently where the table exceeds the reviewed size threshold |
| **AO-D12** | Production-only tables and columns not in Prisma (§7.3): model them, or allowlist them as unmanaged | model / allowlist | model |

---

## 14. Proposed phases and test plan

### 14.1 Phases (each needs its own authorization)

| Phase | Content | Output |
|---|---|---|
| **AO-1A** (this) | analysis and design | `101`, `102`, `102A`, evidence, instructions |
| **AO-1B** | Compatibility foundation (tooling + Prisma only, no production): `production-baseline.json` (AO-D1); full catalog/data readers; static SQL reviewer; `additive-compat` gate step with negative controls; R1 made non-executable (§11.6); `schema.prisma` mapped to production (§7.3); readiness against the production baseline | gate green on an **empty** AO spec (the current app on the production shape) |
| **AO-1C** | New additive migrations `ao_*` (re-issued feature structures, lock-extension table, AO-D4/D5 choices); `ao-spec.json`; fresh-install path from the production baseline | gate green with the AO spec |
| **AO-1D** | Application adapters: G1–G4 helpers and coverage check; payroll-lock dual-source enforcement; read fallbacks; NULL-default handling; timestamp write discipline; 409 messages in every language | unit + integration + concurrency suites green |
| **AO-1E** | Full validation (§14.2) on PostgreSQL 18.3 and 16; Windows run of the gate by the operator; runbooks rewritten for AO-1 | release candidate |
| **AO-1F** | Production execution | **only** with separate DB-07 authorization |

### 14.2 Backward-compatibility test plan (synthetic, isolated PostgreSQL fixtures only; 18.3 and 16)

| # | Requirement | Test |
|---|---|---|
| T-1 | Old app works before AO-1 | Build the old image (revision of the running production backend, `1a0280f`) against the production-shaped fixture. Run the smoke + CRUD suite. |
| T-2 | AO-1 adds only approved structures | gate §11.4 (catalog + data + static + Prisma diff) |
| T-3 | Old app works after AO-1 | T-1 suite against the AO-1 database; FK behaviour per AO-D5 |
| T-4 | New app works after AO-1 | full security suite, Profile A/B acceptance, browser suite |
| T-5 | Rollback to the old app needs no revert or delete of new structures | new app writes data in every new table → switch to the old image → T-1 suite passes; new structures and rows untouched |
| T-6 | Historical data readable by both versions | seeded historical rows (sub-millisecond, NULL-heavy, orphans, every ENUM label) read via both apps' APIs; compared field by field |
| T-7 | CRUD behaviour kept | per-entity create/read/update/delete matrix, old vs new; differences only where a decision allows (AO-D5, AO-D7) |
| T-8 | Tenant isolation and authz enforced | existing tenant NCs on the AO-1 database, including lock-extension and new tables |
| T-9 | Backup / restore preserves old and new structures | pg_dump custom + plain SQL → restore into a fresh cluster → catalog + data comparison identical (§11.2), orphan inventory identical |
| T-10 | No production service contacted | egress-denied runner (existing NC sandbox), synthetic SMTP/storage stubs, assertion that no non-loopback connection was opened |
| T-11 | Concurrency of G1–G4 and payroll locks | two-transaction interleaving tests per relationship class and lock scope |
| T-12 | Gate negative controls | §11.4 list; each must fail |
