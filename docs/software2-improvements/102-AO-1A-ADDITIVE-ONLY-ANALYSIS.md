# 102 — Phase AO-1A: additive-only release path, analysis and design

| | |
|---|---|
| Status | **Analysis and design only (phase AO-1A), revision 1. For review.** Nothing has been implemented. No application code, migration, Prisma schema, release tool or test was changed. Phases AO-1B and later are **not authorized**. |
| Revision 1 (2026-12-16) | Corrects the original AO-1A report (commit `6cf2ef6`) after the product owner's independent review. Every correction is listed in the **correction matrix, §15**. Corrected sections: §0.2, §0.6 (new), §0.7 (new), §1, §4.2–§4.8, §5.1, §6, §7.3, §8.3, §9, §10, §11, §12, §13, §14. |
| Policy | `101` (DB-01 … DB-07), binding since 2026-12-16. The rules DB-01 … DB-07 are unchanged by this revision. |
| Replaces | R1 (`99`) as the release path. **R1 is NOT APPROVED.** A-1 … A-13 are **NOT APPROVED** as a migration package. R1's implementation, spec and evidence stay in the repository for traceability only. |
| Baseline reviewed | RC `ff368fc3991983db1a12d9faf2803ce1fb677dd3`, docs `b19513ec537b5d2b2171a800c3c4cc63f17699f7`; the original AO-1A report `6cf2ef66f80f598e898545d57c6a90355cee52d6`; branch `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged). Legacy behaviour is read from the running production revision **`1a0280f`** (`git show`, read-only). |
| Generated tables | `102A` (all 65 column changes, every affected constraint and index, all new structures with their revision-1 disposition, all 295 statements of the 14 pending migrations). |
| Evidence | `evidence/ao-1a/`: analysis tools, catalogs, the per-statement execution record, the Prisma diff. |

**Not done, by instruction.**
- No connection to production. No production credential was requested or used, and no production data was accessed.
- The restored production copy was not read or modified.
- R1 was not executed.
- None of the 14 migrations was executed against the restored production copy. They were executed **only** on a synthetic, production-shaped throwaway database (§0.2).
- No deployment. PR #1 was not merged.
- No historical migration file was changed. No application source, Prisma schema, migration or release tool was changed.

## Contents

0. Method and evidence (0.6 legacy facts at `1a0280f`, 0.7 evidence tiers)
1. Old-versus-new comparison
2. The 65 existing column changes
3. Existing constraints and indexes affected
4. Genuinely new columns and tables (4.4 the 16 foreign keys, 4.5 private notes, 4.6 termination link, 4.7 e-mail outbox, 4.8 revised additive inventory)
5. Classification of the 14 pending migrations
6. Alternatives for every prohibited modification
7. Prisma compatibility strategy
8. Historical orphans: handling strategy and FK-dependent guarantees
9. Attendance payroll-lock redesign and the fail-closed rollback fence
10. Exact data preservation strategy
11. Compatibility gate design
12. Features that need application changes
13. Risks, limitations and decisions needed (AO-D1 … AO-D18)
14. Proposed phases and test plan
15. Correction matrix (revision 1)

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
| `git show 1a0280f:backend/...` | **Legacy behaviour** (revision 1): the code a rollback would run (§0.6). Read-only. |

### 0.2 The production-shaped compatibility fixture (synthetic; evidence tier S)

The production database itself was not used. A **production-shaped** database was rebuilt on a throwaway local PostgreSQL **18.3** cluster (`evidence/ao-1a/tools/analyse.mjs`):

1. Load the committed baseline (`original-import-baseline.sql` + reference data).
2. Insert the 13 historical `_prisma_migrations` rows.
3. Apply the **exact inverse of the R1 spec**. This uses the same `driftStatements` that the R1 self-test check F-1 proves equal to the spec's BEFORE state, which is the observed production catalog.
4. Recreate the 32 production-only objects (`retained`).

Result: **87 application tables**, the production count. Its full catalog (`evidence/ao-1a/prod-shaped-catalog.json`, `prod-shaped-full-catalog.json`) is the **synthetic** compatibility baseline used throughout this report.

Synthetic rows were then added:
- 259 seeded rows: microsecond timestamps, a `23:59:59.9996` boundary value, every ENUM label.
- One "sparse" row per table with every nullable column NULL, so NULL-targeted backfills become visible. This was possible for 41 tables; 39 were blocked by NOT NULL unique keys.
- 13 orphan rows reproducing the six historical relationships with the **actual production missing-parent counts** (3 / 4 / 3 / 3 / 1 / 1 parents). Orphans are kept below the production row counts.

**What the fixture establishes, and what it does not (corrected in revision 1).**

- It reproduces what R1 recorded from the restored backup: types, lengths, precision, nullability, defaults, constraints, indexes, ENUM labels and order, and the retained objects.
- It does **not** reproduce collation and storage clauses, sequence parameters or function bodies. Those come from the development baseline. They can be captured from the restored backup (tier R, AO-D1).
- **Ownership and privileges cannot be established from any source available to this project.** The backup was produced by `backend/scripts/dr/direct-export.mjs`, which runs `pg_dump --format=plain --no-owner --no-privileges` (line 72 at `1a0280f` and at the RC; its own description says the export "excludes cluster roles, ownership and grants"). The in-app restore (`backend/src/backup/backup.service.ts:1026`) uses `pg_restore --no-owner --no-acl`. A database restored from such a dump has every object owned by the **local restoring role**, with **local default** privileges.
- Therefore object owners, ACLs (schema, table, column, sequence, function), default privileges, role memberships and role attributes are **UNVERIFIED** (tier U, §0.7). The ownership and ACL values in `prod-shaped-full-catalog.json` are those of the local throwaway cluster. **They are not production evidence and are never used as such.**

### 0.3 Statement-by-statement execution (synthetic copy only)

All 14 migrations were split into **295 statements** (the `BEGIN`/`COMMIT` wrappers excluded) and executed **one by one** on a copy of the fixture. After every statement two things were recorded:
- **Catalog:** the complete catalog (§11.2 reader: every table, column, constraint, index, ENUM, sequence, trigger, view, function, policy, ownership and grant) is diffed against the previous state. Ownership and grants are compared **relatively** (before/after on the same database), never against production (§0.7).
- **Data:** the exact text of every original column of every original row of all 87 tables is hashed, in sorted order, without projection or rounding, and diffed against the previous state. (The prototype used md5 over sorted row text; the gate uses SHA-256 with unambiguous row framing, §11.2.)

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

### 0.6 Legacy application facts at `1a0280f` (read-only, revision 1)

The running production backend is `1a0280f` (`97` §1). A rollback, or the overlap of old and new instances during a rolling deployment, runs this code against the AO-1 database. Facts used by this revision (paths relative to `backend/`):

| # | Area | Fact at `1a0280f` | Where |
|---|---|---|---|
| L-1 | Profile notes: list | `GET /profile-notes?ownerType&ownerId` returns **every** non-deleted `profile_notes` row of the owner with its attachments (`fileUrl`). No privacy filter: the legacy Prisma model has no `isPrivate`. Guard: JWT only. Tenant check only when both the entity and the caller carry a tenant. | `src/profile-notes/profile-notes.service.ts:55-63`, controller `:21-32` |
| L-2 | Profile notes: write | Any caller who reaches the entity may overwrite `text`/`category`/`priority`/`status` of **any** note, soft-delete it (`deletedAt`), add attachments, and hard-delete an attachment row. No hard delete of `profile_notes`. | same file `:84-160` |
| L-3 | File storage | Uploads are written with `ACL: 'public-read'` and a public URL (`<publicBaseUrl>/<key>`). The local driver writes under `./uploads`, and `main.ts:705` serves the whole `./uploads` tree **unauthenticated** (`express.static`). | `src/common/storage/storage.service.ts:144-189`, `src/main.ts:697-705` |
| L-4 | Stage notes | `candidate_stage_notes."isPrivate"` exists in production. The board view filters `isPrivate: false`; the candidate progress detail returns **all** non-deleted stage notes, private ones included (pre-existing). | `src/pipeline/pipeline.service.ts:1019`, `:1251` |
| L-5 | Notes elsewhere | No search, export, notification, scheduled job or report source reads `profile_notes`: the model is referenced only by the profile-notes module. The report builder uses a fixed `SOURCES` allowlist. Backups (`pg_dump`) contain every table. | `git grep` over `src/`; `src/reports/reports.service.ts:1253` |
| L-6 | Payroll locks | `isPeriodLocked` checks only a row with `employeeId = E` (employee writes) or `employeeId IS NULL` (bulk), with `tenantId` = the active tenant or NULL. A lookup error **fails open** ("rather than blocking writes"). Lock create/delete write `attendance_locked_periods` only. | `src/attendance/attendance.service.ts:1709-1803` |
| L-7 | Attendance writes | `POST /attendance`, `/bulk`, `/bulk-apply`, `PATCH /:id`, `DELETE /:id`, `POST /:id/clear`, `DELETE /employees/:e/month/:y/:m`, `DELETE /:id/attachments/:documentId`. Supporting documents are `documents` rows with `entityType = 'ATTENDANCE'`, `entityId` = the record. | `src/attendance/attendance.controller.ts:88-191`, service `:507` |
| L-8 | Finance writes | `POST`, `PATCH /:id`, `PATCH /:id/status`, `DELETE /:id`, deductions add/delete, attachments add/delete. **No payroll-lock check at all.** | `src/finance/finance.controller.ts:143-248` |
| L-9 | Other writers of attendance / finance rows | recycle-bin hard delete (employee/applicant/financial record), recycle-bin restore (`updateMany` of `deletedAt`), applicant→employee conversion (`financialRecord.updateMany`), System Admin "database cleanup" (`deleteMany({})` of financial records and attachments). No scheduled job, cron or import writes these tables (no reference in any cron, scheduler or job file; no attendance/finance import endpoint). | `src/recycle-bin/*.ts`, `src/applicants/applicants.service.ts:1660` |
| L-10 | Hard deletes (`<model>.delete/deleteMany`) | users 2, employees 2, applicants 2, documents 5, document types 1, job ads 2, job types 1, agencies 2, workflow stages 1. **Never:** tenants, profile notes, employment contracts, stage templates. No raw `DELETE FROM` on these tables. Hard delete and cleanup are System Admin operations. | `src/recycle-bin/hard-delete.service.ts`, `database-cleanup.service.ts`, `pipeline.service.ts:661`; `102A` B.1 |
| L-11 | In-app restore | Three modes: FULL (`pg_restore --clean --if-exists`, drops and recreates objects), DATA_ONLY (`--data-only --disable-triggers`), CLEAN (`TRUNCATE … RESTART IDENTITY CASCADE` of every public table except `system_backups`, then data-only with `--disable-triggers`). | `src/backup/backup.service.ts:905-1065` |
| L-12 | E-mail outbox worker | Claims `status = 'PENDING' AND "attemptCount" < max` **ordered by `createdAt`** with `FOR UPDATE SKIP LOCKED`; ignores all other columns (no `notBefore`); sends the stored `title`/`message` verbatim; unknown event keys "fall through to normal dispatch". | `src/notifications/notification-email-worker.service.ts:96-200` |
| L-13 | Vehicle notifications | Writes `type = 'VEHICLE_*'` notifications; the labels are absent from the production ENUM, so the write fails and is caught by the job's `try/catch` (vehicle notifications are never stored today). | `src/notifications/notifications.service.ts:950-1046` |
| L-14 | Start-up DDL/DML | Runs on **every** start, before the app listens (`bootstrap()` → `runStartupMigrations()`), then `PrismaService.onModuleInit` (`dropPolymorphicFkConstraints`, `healAdditiveDrift`). See §11.8 for the full list and its effect on an AO-1 database. | `src/main.ts:16-605`, `src/prisma/prisma.service.ts:52-490` |

### 0.7 Evidence tiers (revision 1)

Every statement in this report and every gate result is labelled with its evidence tier.

| Tier | Meaning | What it can establish |
|---|---|---|
| **S** synthetic | The production-shaped fixture (§0.2) and synthetic data. | Everything R1 recorded (types, nullability, defaults, constraints, indexes, ENUM labels and order, retained objects); the effect of each statement on that shape; data effects on synthetic rows. |
| **R** restored backup | A read-only capture from the operator's restored local backup (AO-D1). | Everything a `--no-owner --no-privileges` plain dump carries: table and column definitions with collation clauses, constraints, indexes, sequence definitions and values, functions and their bodies, triggers, views, policies and RLS flags, reloptions, comments, created extensions; data fingerprints and the orphan inventory. |
| **U** unverified production metadata | Not obtainable from any source this project may use. | Nothing. Listed and reported as **UNVERIFIED**: object owners; schema, table, column, sequence and function ACLs; default privileges; role memberships, role attributes and role-level settings; database owner, encoding, locale and collation provider; database-level settings; tablespaces; server parameters; provider-managed extensions and their versions beyond the dump; publications and subscriptions. |

Rules:
- **U items are never asserted.** The gate compares owners and ACLs only **relatively** (identical before and after on the same database) and refuses every statement that could change them (§11.3). Its report lists the U items as UNVERIFIED; they cannot be marked PASS.
- **Local ownership and grants never stand in for production.** A restored database shows the restoring role as owner of everything; that is an artifact of `--no-owner`.
- **Consequence for new objects (UNVERIFIED).** In production, new tables are owned by whichever role executes the release, and the application role's access to them depends on ownership or grants that cannot be verified. Before AO-1F the operator must confirm, read-only and under a separate DB-07 authorization, which role owns the existing tables and which role the application uses (AO-D1 (b)). Until then the release design assumes nothing about them.

---

## 1. Old-versus-new comparison

"Old" = the production-shaped compatibility baseline (tier S). "New" = `expected-schema.json` (what the branch expects after R1 + 14 migrations). The diff has **475 entries** (`evidence/ao-1a/old-vs-new.json`):

| Area | Count | Origin | AO-1 verdict (revision 1) |
|---|---:|---|---|
| New tables | 12 | release migrations | permitted (B/C), §4; FKs to existing tables reassessed individually (§4.4) |
| New columns on existing tables | 24 | release migrations | 20 kept as nullable, no default; 4 withdrawn: `profile_notes.isPrivate` (§4.5), `employment_contracts.terminationDocumentId` (§4.6), `notification_email_outbox.notBefore` / `deferredReason` (§4.7, AO-D15) |
| Existing columns modified | 65 | R1 `ALTER_COLUMN` | **prohibited** (§2) |
| Existing FKs added | 40 | R1 `ADD_FOREIGN_KEY` | **prohibited** (§3.1, §8.3) |
| Existing FKs replaced (definition) | 28 + 11 renamed = 39 | R1 `REPLACE_FOREIGN_KEY` | **prohibited** (§3.2) |
| Constraints / indexes renamed | 9 + 7 | R1 `RENAME_*` | **prohibited** (§3.3) |
| Indexes added on existing columns | 9 | R1 `ADD_INDEX` | **not added** (§3.3) |
| Constraints / indexes on existing tables from release migrations | 9 + 11 added, 1 + 2 removed | `saas_sec35`, `saas_tw006`, `saas_bd32`, `saas_tw021`/`022`/`023`, `saas_twp6_5` | removals **prohibited**; additions only where they reference new columns exclusively (§4.3); no mixed index (§11.3) |
| Production-only objects (R1 `retained`) | 32 = 21 unique constraints + 7 indexes + 3 ENUMs + 1 FK (30 of them appear in this diff: 21 + 7 + `VehicleStatus`, `VehicleType`) | R1 `retained` | **kept** (`102A` B.4) |
| ENUM changes | 2 reorders + 1 label addition; 1 new ENUM | R1 / `saas_tw005` | reorders and label additions **prohibited**; the new independent ENUM `DocumentProcurementStatus` is permitted |
| `rls` / `triggers` keys | 87 + 87 | format only | not a difference. `expected-schema.json` does not record these keys; the production shape has **no** triggers and RLS is **off** on all 87 tables. |

**Conclusion.**
- What the branch adds is **additive** in kind: 12 tables, 24 columns, 1 new ENUM, plus indexes and constraints on them. Revision 1 withdraws 4 of the columns and adds new isolated tables instead (§4.8).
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
| `uuid` → `text` | 2 (`employment_contracts.id`, `maintenance_record_attachments.id`) | Prisma `String @db.Uuid`; uuid format validated in the application. (`employment_contracts."employeeId"` is **`text`** in production and is not among the 65; §12.) |
| `text` → `"WorkflowAssignmentStatus"` | 1 (`employee_workflow_assignments.status`) | Prisma `String`; label set validated in the application; no DB conversion |
| `DROP NOT NULL` (production NOT NULL) | 2 (`users.preferredLanguage`, `users.timeZone`) | Prisma field may stay optional for reads; the application **never writes NULL** (production would refuse it) |
| `SET NOT NULL` (production nullable) | 1 (`workshops.status`) | Prisma field optional; reads treat NULL as `ACTIVE` (the production default); writes always set a value |

**None of the 65 is executed. Each one becomes a Prisma native-type declaration or an application adapter.** The exact Prisma attribute for every column is listed in `102A` §A.

---

## 3. Existing constraints and indexes affected

All rows are listed in `102A` §B.

### 3.1 40 foreign keys absent in production (R1 `ADD_FOREIGN_KEY`)

Production has **no** database FK for 40 relationships the data model declares. In development their `ON DELETE` actions are 21 × CASCADE, 15 × SET NULL and 4 × RESTRICT.

Under AO-1 **none is added**: an FK on an existing column is a new constraint on an existing structure. It would also either fail on the historical orphans or need the `NOT VALID` exception design, which is now prohibited. Every guarantee these FKs would give is moved to the application (§8.3). `102A` B.1 shows, per relationship, whether the parent is hard-deleted at `1a0280f` and at the RC.

### 3.2 39 foreign keys whose definition differs (R1 `REPLACE_FOREIGN_KEY`)

Production keeps all 39 definitions.
- **36 of 39** differ only in `ON UPDATE NO ACTION` (production) versus `ON UPDATE CASCADE`, and in 11 cases in the constraint name (lower-case in production). The application never updates a primary key, so there is **no runtime effect**.
- **3 differ in `ON DELETE`**, all on `candidate_delete_requests`:

| Column → parent | Production | Development | Consequence under AO-1 |
|---|---|---|---|
| `candidateId` → `applicants` | NO ACTION | RESTRICT | Same refusal; only the check timing differs (no deferred constraints are used). No change needed. |
| `requestedById` → `users` | NO ACTION | RESTRICT | Same as above. |
| `reviewedById` → `users` | NO ACTION | **SET NULL** | Deleting a user who reviewed a delete request is **refused** in production. The development code expects the reference to be cleared. **Application change:** keep the refusal and map it to the 409 business message (F-3), or clear `reviewedById` explicitly in the user-delete transaction. AO-D7. |

### 3.3 Renames, added indexes and ENUM changes

| R1 kind | Count | AO-1 handling |
|---|---:|---|
| `RENAME_CONSTRAINT` | 9 | Production names kept. AO-1B checks that no application code path depends on a constraint or index name. Error mapping uses SQLSTATE and Prisma codes, not names (F-3). |
| `RENAME_INDEX` | 7 | as above |
| `ADD_INDEX` on existing columns | 9 | Not added. 8 are non-unique lookup indexes; 1 is unique (`saas_phase1_seq_snapshot_tenant_id_prefix_year_month_key`, a SaaS phase-1 bookkeeping table). Uniqueness that the application relies on is enforced in the application under a transaction-scoped advisory lock (§8.3). A performance index on existing columns is a **mixed / existing-column index** and needs an individual approval entry (§11.3). |
| `ENUM_REORDER` `AttendanceStatus`, `CandidateProgressStatus` | 2 | Production order kept. The application must not depend on ENUM sort order. Any `ORDER BY status` needs an explicit order (AO-1B audit). |
| `ENUM_ADD_VALUES` `NotificationType` (+9 `VEHICLE_*`) | 1 | **Prohibited.** The current and the previous application both try to write these labels, so vehicle notifications cannot be stored in production today (L-13). Additive alternative: the new table `vehicle_notifications` (§12, AO-D4 option (b)). |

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

These counts describe the 14 pending migrations **as they are**. The revised plan is in §4.8.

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

Full definitions and the revision-1 disposition of every column and FK: `102A` §C.

### 4.2 New columns: compliance (revised)

- 22 of the 24 are nullable without a default.
- 2 are `NOT NULL DEFAULT` and **fill every historical note** when added (auto-population, prohibited by `101` §4):
  - `profile_notes."sourceType" text NOT NULL DEFAULT 'PROFILE'` → added **nullable, no default**. The application reads NULL as `'PROFILE'` and always writes an explicit value. The check becomes `"sourceType" IS NULL OR "sourceType" IN (…)`. Every Prisma filter that means "profile note" must include NULL.
  - `profile_notes."isPrivate" boolean NOT NULL DEFAULT false` → **withdrawn** (revision 1). A nullable flag is not enough: the old application lists every row of `profile_notes` to any caller who reaches the profile (L-1). Private notes move to new tables (§4.5).
- Revision 1 also withdraws `employment_contracts."terminationDocumentId"` (§4.6) and, under AO-D15 option (b), `notification_email_outbox."notBefore"` and `"deferredReason"` (§4.7).
- **Result:** 20 new nullable columns without defaults on 6 existing tables (22 under AO-D15 option (a)). Every one is NULL for every pre-existing row after the migration. The gate asserts this (§11.4).

### 4.3 New constraints and indexes that touch existing tables (revised)

Rule (revision 1): a constraint or index on an existing table may reference **new columns only**. It must evaluate to TRUE or NULL when every new column is NULL, so that every write of the old application (which never sets the new columns) is accepted unchanged. An index or constraint that also references a pre-existing column is a **mixed** object. It is refused unless it has an individual approval entry (§11.3); none is proposed.

| Constraint / index | Columns involved | Verdict (revision 1) |
|---|---|---|
| `documents_notification_mute_chk` | new columns only | permitted; NULL-tolerant (legacy inserts pass) |
| `document_types_expiry_reminder_days_chk` | new column only | permitted; NULL-tolerant |
| `notification_email_outbox_deferral_chk` | new columns only | **not created** under AO-D15 (b); NULL-tolerant under (a) |
| `profile_notes_original_owner_chk`, `profile_notes_stage_source_chk`, `profile_notes_source_type_chk` | new columns only | permitted, with the NULL-tolerant rewrite of §4.2; any `isPrivate` reference removed |
| `employment_contracts_termination_not_contract_doc_chk` | new `terminationDocumentId` **and existing `documentId`** | **withdrawn** (mixed constraint; §4.6) |
| UNIQUE `employment_contracts_terminationDocumentId_key` | new column | **withdrawn** with the column (§4.6) |
| UNIQUE `profile_notes_sourceStageNoteId_key` | new column only | permitted (all NULL historically; NULLs are distinct) |
| FK `employment_contracts.terminationDocumentId → documents ON DELETE SET NULL ON UPDATE CASCADE` | new column → existing table | **withdrawn** (§4.6): a legacy document delete would have **updated** contract rows and lost the link |
| FK `financial_records.batchId → financial_batches ON DELETE RESTRICT` | new column → **new** table | permitted. The old application deletes financial records (the child) but never batches; deleting a child is never blocked by an FK. |
| indexes on new columns of existing tables (`documents`, `profile_notes` ×3, `financial_records`) | new columns only | permitted. Lock impact reviewed per table size; `CREATE INDEX CONCURRENTLY` with the recovery procedure of §11.9. |
| index `notification_email_outbox (status, "notBefore")` | existing `status` + new `notBefore` | **mixed index → refused.** Not needed under AO-D15 (b); under (a) replaced by the new-column-only partial index `("notBefore") WHERE "notBefore" IS NOT NULL` (§4.7). |

### 4.4 Foreign keys from new tables to existing tables: individual reassessment (revised)

**The O2 proposal of the original report is withdrawn** (not approved). Revision 1 assesses each of the 16 foreign keys individually against two questions:
1. Does the old application (`1a0280f`), or the RC, ever hard-delete the parent row? (L-10, `102A` B.1)
2. If so, does the FK either **refuse** a previously permitted legacy operation (RESTRICT) or **remove or modify** history (CASCADE, SET NULL)?

An FK is **kept** only if its action is RESTRICT and neither revision ever hard-deletes the parent. Then the FK can never refuse anything either application does, and a refusal can never lose history. Otherwise the relationship uses **O3**: no database FK, with the application-level design below.

#### 4.4.1 The 16 relationships

| # | FK (new → existing) | Null? | Dev ON DELETE | Parent hard-deleted at `1a0280f`? | At RC? | What a DB FK would do to the old app | Decision |
|---|---|---|---|---|---|---|---|
| 1 | `appointments.tenantId → tenants` | NOT NULL | RESTRICT | **never** (no tenant delete path; the cleanup keeps tenants) | never | nothing | **keep FK** |
| 2 | `appointments.employeeId → employees` | NULL | RESTRICT | yes: recycle-bin hard delete (`hard-delete.service.ts:160`), database cleanup (`:158`) | yes | refuses the employee hard delete (HTTP 500 in the old app) | **O3** |
| 3 | `appointments.applicantId → applicants` | NULL | RESTRICT | yes (`:117`, cleanup `:167`) | yes | refuses the applicant hard delete | **O3** |
| 4 | `appointments.createdById → users` | NOT NULL | RESTRICT | yes (`:193`, cleanup `:179`) | yes | refuses the user hard delete | **O3** |
| 5 | `appointments.responsibleUserId → users` | NOT NULL | RESTRICT | yes | yes | same | **O3** |
| 6 | `profile_note_reminders.tenantId → tenants` | NOT NULL | RESTRICT | never | never | nothing | **keep FK** |
| 7 | `profile_note_reminders.noteId → profile_notes` | NOT NULL → **NULL** (rev. 1: XOR with `privateNoteId`, §4.5) | RESTRICT | **never** (soft delete only, L-2; the cleanup does not touch notes) | never | nothing | **keep FK** |
| 8 | `profile_note_reminders.assigneeId → users` | NOT NULL | RESTRICT | yes | yes | refuses the user hard delete | **O3** |
| 9 | `profile_note_reminders.createdById → users` | NOT NULL | RESTRICT | yes | yes | same | **O3** |
| 10 | `financial_batches.tenantId → tenants` | NOT NULL | RESTRICT | never | never | nothing | **keep FK** |
| 11 | `financial_batches.actorId → users` | NOT NULL | RESTRICT | yes | yes | refuses the user hard delete | **O3** |
| 12 | `document_procurements.documentTypeId → document_types` | NOT NULL | RESTRICT | yes (`:263`, after deleting the type's documents) | yes | refuses the document-type hard delete | **O3** |
| 13 | `document_requirement_refs.documentTypeId → document_types` | NULL | RESTRICT | yes | yes | same | **O3** (resolution `TYPE_DELETED` already exists in the model) |
| 14 | `document_requirement_refs.jobAdId → job_ads` | NULL | CASCADE | yes (`:279`, cleanup `:170`) | yes | **deletes** new configuration rows as a side effect of a legacy delete | **O3** |
| 15 | `document_requirement_refs.jobTypeId → job_types` | NULL | CASCADE | yes (`:305`) | yes | same | **O3** |
| 16 | `document_requirement_refs.stageTemplateId → stage_templates` | NULL | CASCADE | never | never | nothing today, but CASCADE removes rows if any later version deletes a template | **O3** (CASCADE can lose history; rule above) |

Result: **4 FKs kept** (three to `tenants`, one to `profile_notes`), **12 relationships under O3**. `102A` C.2 lists the same disposition.

FKs between **new** tables (`appointment_events → appointments`, `profile_note_reminder_events → profile_note_reminders`, `notification_digest_items → notification_digest_runs / notification_subject_ledger`, `financial_records.batchId → financial_batches`, and the new tables of §4.5–§4.7 and §9) are kept with RESTRICT. Neither application hard-deletes appointments, reminders or batches (`0` delete call sites at the RC; the old application has no model for them). AO-1B adds a static check that keeps this true.

#### 4.4.2 The dependency chain employees/applicants → appointments → appointment_events

The original O2 proposal made `appointments.employeeId` / `applicantId` `ON DELETE CASCADE`, while `appointment_events.appointmentId → appointments` is `ON DELETE RESTRICT`. On the old application's hard delete of an employee or applicant (System Admin recycle-bin delete or database cleanup):

| Design | What happens | Verdict |
|---|---|---|
| O1 (RESTRICT on `employeeId`) | The employee delete is refused whenever the person has an appointment. The old app answers HTTP 500. | breaks a previously permitted legacy operation |
| O2 (CASCADE on `employeeId`, RESTRICT on events) | The cascade reaches `appointments`, whose rows are referenced by `appointment_events` with RESTRICT. Every appointment has at least its creation event, so **the whole delete transaction fails**. | breaks the legacy operation, silently from the operator's view (500) |
| O2 with CASCADE on events | The delete succeeds but **erases the appointments and their entire event history**. | loses historical information |
| **O3** (no FK from `appointments` to `employees`/`applicants`) | The legacy delete succeeds exactly as before. `appointments` and `appointment_events` are untouched; the appointment keeps its immutable `employeeId`/`applicantId` and its subject snapshot. The new application shows "person deleted" with the snapshot. | **no history lost, no legacy operation broken** |

`appointment_events → appointments` keeps RESTRICT: with O3 nothing cascades into `appointments`, and no application hard-deletes appointments.

#### 4.4.3 O3 design: application-level integrity

For each of the 12 relationships:

| Concern | Design |
|---|---|
| **Existence at write (G1)** | In the writing transaction: `SELECT … FROM <parent> WHERE id = $1 FOR KEY SHARE`. A missing parent refuses the write (404/409). One helper per relationship class. A static check fails the build if any Prisma write path of the child skips it (pattern of the existing `@tenant-reviewed` lint). |
| **Tenant authorization** | The new row carries its own `tenantId NOT NULL` (FK to `tenants` kept). At write, the parent's authoritative tenant (the parent's own stamp, or its agency's tenant, as the existing attribution helpers resolve it) must equal the row's `tenantId`, and the caller must be authorized for that tenant. At read, authorization uses the **row's own** `tenantId`, never the possibly deleted parent. Tenant isolation therefore does not depend on the parent's existence. |
| **Concurrency** | `FOR KEY SHARE` conflicts with a concurrent `DELETE` of the parent (old or new application). The delete waits for the write to commit. A delete that commits first makes the write's existence check fail. No write can create a new orphan. |
| **Immutable historical reference** | The reference column is written once at creation and never updated. AO-1B adds a static check: no update DTO or Prisma `update` data contains these fields. Optional hardening (AO-D5 (b)): a refuse-only immutability trigger **on the new table**, which touches no existing object. |
| **Snapshot** | At creation, a minimal immutable snapshot is stored in new columns of the new table: the subject kind and display reference (employee or applicant number and name), the actor or assignee display name, the document-type name. History stays readable after a legal parent delete. What is snapshotted is a personal-data retention question: AO-D16. |
| **Parent deleted later** | A permitted hard delete of the parent (old application, or a new-application path that allows it) leaves the reference **dangling by design**. Reads use LEFT JOIN, render "deleted" plus the snapshot, and never dereference a missing parent (the F-6 deref check covers the new tables). Nothing is cascaded or cleared. |
| **New application's own parent deletes** | The RC's F-2 protections refuse hard deletes of persons with history (409). For users, document types and job ads, the new application keeps dependants as they are (dangling plus snapshot) instead of cascading. |
| **Detection** | The read-only integrity report (§8.5) counts dangling references per relationship. Nothing is auto-fixed (DB-05). |

**Documented limitations of O3.**
- The database does not stop direct SQL from inserting an orphan reference (§8.5).
- A snapshot is a copy taken at creation; later renames are not reflected.
- Dangling references are expected after legal legacy deletes and are not an error.

### 4.5 Private profile notes: rollback confidentiality (revision 1)

#### 4.5.1 Why a column is insufficient

With the RC design (`profile_notes."isPrivate"`), the restored old application (or an old instance during a rolling deployment) would expose every private note:

| Legacy path (`1a0280f`) | Effect on a private note created by the new application |
|---|---|
| `GET /profile-notes` (L-1) | Returned in full, with its attachment URLs, to **any** authenticated caller who reaches the profile. The old code has no `isPrivate` filter. |
| `PATCH`, `DELETE /profile-notes/:id`, attachment add/remove (L-2) | Text overwritten, note soft-deleted, attachments added or removed by non-authors. |
| File access (L-3) | Objects are served from a public URL if they were uploaded `public-read`. With the local driver, anything under `./uploads` is served unauthenticated. |
| Search, export, notifications, jobs, reports (L-5) | The old application has none for notes. Exposure is through the list endpoint, and through any copy the new application put into tables the old application reads (`notifications`, `notification_email_outbox`, `audit_logs`). |

#### 4.5.2 Options

| Option | Confidentiality after rollback | Verdict |
|---|---|---|
| P1 `isPrivate` column on `profile_notes` (nullable) | **None** (L-1, L-2) | rejected |
| P2 **Physical isolation in new tables** | **By construction**: the old application has no model, route, report source or job for the new tables | **recommended** |
| P3 encrypted text in `profile_notes` | Ciphertext still listed; metadata, author and attachments exposed; old app can overwrite it; key management | rejected |
| P4 technically prevent rollback | Not enforceable against the unmodified old image without DB-level mechanisms (§9.7). P2 makes it unnecessary for notes. | not needed |

#### 4.5.3 P2 design

New tables, all with constraints on themselves only:

```
private_profile_notes (NEW)
  id            text PK                       -- uuid
  tenantId      text NOT NULL → tenants (RESTRICT, kept: tenants are never deleted)
  ownerType     text NOT NULL CHECK (ownerType IN ('EMPLOYEE','APPLICANT','CANDIDATE'))
  ownerId       text NOT NULL                 -- O3, immutable, with owner snapshot
  authorId      text NOT NULL                 -- O3, immutable, with author snapshot
  visibility    text NOT NULL CHECK (visibility IN ('AUTHOR','AUTHOR_AND_TENANT_ADMINS'))
  text          text NOT NULL
  category, priority, status   text NULL       -- same value sets as profile notes, validated in the app
  sourceType    text NOT NULL CHECK (sourceType IN ('PROFILE','WORKFLOW_STAGE'))
  workflowProgressId, workflowStageId, workflowStageName, sourceStageNoteId  text NULL
  createdAt, updatedAt  timestamptz(6) NOT NULL
  deletedAt     timestamptz(6) NULL;  deletedById text NULL
private_profile_note_attachments (NEW)
  id, noteId → private_profile_notes (RESTRICT), tenantId, storageKey (never a URL),
  fileName, mimeType, size, sha256, createdAt, deletedAt, deletedById
private_profile_note_events (NEW, append-only; ids, action, actor, time — never text)
```

`ownerType` is `text` with a CHECK on the new table, not the existing `ProfileNoteOwner` ENUM, so a later owner kind never requires an ENUM change. Visibility reproduces the RC's note-access policy (author, plus tenant administrators where the policy allows).

**Coverage of every channel:**

| Channel | Design | Old application after rollback |
|---|---|---|
| Listing / reading | The unified notes reader merges `profile_notes` (public), `private_profile_notes` (authorized callers only) and historical `candidate_stage_notes`. | Lists only `profile_notes`; private notes are invisible to it. |
| Editing / deleting | Only through the new API, by the author (and admins where the policy allows). | Cannot address the rows. |
| Attachments | Stored under a separate key prefix `private-notes/<tenantId>/<uuid>.<ext>` (no owner ids in the key), Spaces **ACL private**, served only by the authorized download endpoint (streamed, or a short-lived presigned URL issued after the check). Local driver: a root **outside** `./uploads`, which `1a0280f` serves statically (L-3). The row stores the key, never a URL. | No URL in any table it reads. A public-URL request gets 403 (private ACL). Nothing under its static root. |
| Notifications (in-app) | Reminder notifications for private notes write **generic** text to `notifications` ("A note reminder is due"), with `relatedEntity` = the reminder id. No note text, category or owner name. | Shows the generic text only. |
| E-mail outbox | Same generic text in `title`/`message`. Recipient authorization is revalidated at send time by the new worker. | Would send queued rows verbatim (L-12): still generic. |
| Audit logs | `audit_logs` (readable and CSV-exportable by the old application) receives ids and the action only: no text, no diff. Full private history stays in `private_profile_note_events`. | No private content. |
| Search | New search excludes private notes unless the caller is authorized for that note. | No note search. |
| Exports / reports | No report source and no export includes private note text. | Fixed `SOURCES` allowlist (L-5). |
| Background processing | The reminder scheduler and digests read private notes only to compute due reminders; they emit generic notifications and copy no text into existing tables. | No job reads the new tables. |
| Backups | Full backups contain the new tables, as they contain every table today (F-11). Platform-admin only; same risk class as today. | Unchanged. |
| Conversion (candidate → employee) | Private historical stage notes (`candidate_stage_notes.isPrivate = true`) are carried into `private_profile_notes`; public ones into `profile_notes`. Historical `candidate_stage_notes` rows are never modified. New private stage notes are written to `private_profile_notes`, never to `candidate_stage_notes` (L-4). | Sees only public copies. |

**Existing notes.** A pre-existing note cannot become private: that would require moving or modifying a historical row. "Make private" is offered only at creation. "Publish" of a private note creates a new public row. AO-D14.

**Profile note reminders.** `profile_note_reminders` (new table) gets `privateNoteId → private_profile_notes` (RESTRICT, new → new) and `noteId` becomes nullable, with `CHECK (num_nonnulls("noteId", "privateNoteId") = 1)`.

**Pre-existing limitation, not changed by AO-1.** The old application already exposes private **stage** notes in the candidate progress detail (L-4). AO-1 does not modify those rows and does not make this worse.

Tests: T-13 (§14.2).

### 4.6 `terminationDocumentId` (TW-006): separate assessment (revision 1)

**The RC design** adds to the existing `employment_contracts`:
- a column `terminationDocumentId text`;
- a UNIQUE index on it;
- an FK `→ documents ON DELETE SET NULL ON UPDATE CASCADE`;
- a CHECK `employment_contracts_termination_not_contract_doc_chk` comparing it with the **existing** `documentId`.

**Problems:**

| Element | Problem |
|---|---|
| FK `ON DELETE SET NULL` | The old application hard-deletes documents at 5 call sites (L-10). Each delete of a termination document would make PostgreSQL **update `employment_contracts` rows** (silently modifying existing rows) and **erase the termination link** (history lost). |
| FK `ON UPDATE CASCADE` | A referential action that rewrites rows of an existing table. |
| CHECK on `documentId` | A mixed constraint: it can refuse an old-application update of the existing `documentId`. |
| Types | `employment_contracts.id` is **uuid** and `employment_contracts."employeeId"` is **text** in production. Both definitions stay exactly as they are. |

**Corrected design:** a new table, with nothing added to `employment_contracts`.

```
employment_contract_termination_links (NEW)
  id                uuid PK DEFAULT gen_random_uuid()
  contractId        uuid NOT NULL → employment_contracts(id) (RESTRICT; kept: no revision ever deletes contracts, L-10)
  documentId        text NOT NULL                 -- O3: documents are hard-deleted by the old app
  tenantId          text NOT NULL → tenants (RESTRICT)
  linkedById        text NOT NULL                 -- O3, immutable, snapshot
  linkedAt          timestamptz(6) NOT NULL DEFAULT now()
  unlinkedAt        timestamptz(6) NULL; unlinkedById text NULL
  documentNameSnapshot text NOT NULL; documentSha256Snapshot text NULL
  UNIQUE (contractId) WHERE unlinkedAt IS NULL    -- one active termination document per contract
  UNIQUE (documentId) WHERE unlinkedAt IS NULL    -- a document terminates at most one contract
```

- The column types match the existing keys exactly: `contractId uuid` ↔ `employment_contracts.id uuid`; `documentId text` ↔ `documents.id text`. The link derives the employee from the contract (`employeeId text`); no employee column is duplicated.
- The rule "termination document ≠ contract document, same employee, same tenant" is enforced in the end-contract transaction:
  1. `SELECT … FROM employment_contracts … FOR UPDATE`;
  2. `SELECT … FROM documents … FOR KEY SHARE`;
  3. compare `documentId`, the document's `entityType = 'EMPLOYEE'` and `entityId` = the contract's `employeeId`, and the tenant;
  4. insert the link.

  This replaces the CHECK and the unique index.
- **A legacy document delete** leaves the link row intact. The link shows "document deleted" with its name snapshot. The termination fact is never lost, and no contract row is modified.
- **A later legacy update** of `employment_contracts.documentId` to the termination document's id is not refused (as before AO-1). The new application reports the inconsistency on read and never auto-fixes it.
- Relinking appends a new row; the old one is closed with `unlinkedAt` (append-only history).
- Removed from the plan: the new column, its UNIQUE index, the FK, and the CHECK on `employment_contracts`. **AO-D8 is resolved by this design.** The RC's atomic end-contract (REV-058) is adapted in AO-1D.

### 4.7 `notification_email_outbox`: explicit review (revision 1)

**Production (tier S):**
- The table was created by the old application's start-up code.
- Indexes: `pkey (id)`, `notification_email_outbox_status_createdAt_idx (status, "createdAt")`, `notification_email_outbox_tenantId_idx ("tenantId")`.
- The old worker (L-12) claims `PENDING` rows by `createdAt` and ignores every other column.

**The RC adds** 6 columns (`claimToken`, `claimedAt`, `deferredReason`, `documentId`, `eventClass`, `notBefore`), the CHECK `notification_email_outbox_deferral_chk`, and the index `(status, "notBefore")`.

| Issue | Finding | Corrected design |
|---|---|---|
| Index `(status, "notBefore")` | Mixed index: existing `status` + new `notBefore`. | Refused (§4.3). |
| Weekend deferral (BD-36, TW-021) under rollback or mixed-version overlap | The old worker ignores `notBefore` and sends deferred rows **immediately**, which violates the business rule silently. | **AO-D15 option (b), recommended:** deferred e-mails wait in a new table `notification_email_deferrals` (the payload of an outbox row plus `notBefore timestamptz(6)`, `reason`, `releasedAt`, `outboxId`). The new worker inserts a normal `PENDING` outbox row only when the row is due (a regular application write, in one transaction with `releasedAt`). The old worker never sees a deferred row early. After a rollback, staged rows wait; the runbook lists them read-only. This needs no `notBefore` / `deferredReason` column, no CHECK and no index on the outbox. **Option (a):** keep `notBefore` with the new-column-only partial index `("notBefore") WHERE "notBefore" IS NOT NULL`, and accept early sending after a rollback. |
| `claimToken` / `claimedAt` | The old worker ignores them. Both workers transition `PENDING → SENDING` atomically under `FOR UPDATE SKIP LOCKED`, so a row is claimed by one worker only. Rows left in `SENDING` by the new worker at the moment of a switch: whether the old worker recovers them is **to be verified** in AO-1B. | Keep as nullable columns. Mixed-version test T-17. |
| `documentId`, `eventClass` | Ignored by the old worker. | Keep as nullable columns. |
| Event keys | The old worker dispatches unknown event keys individually ("over-send"). Digest-only events of the new application must therefore never be written to the outbox as single rows; they live in `notification_digest_*`. | AO-1B static check: the set of `eventType` values the new application writes to the outbox ⊆ the old registry's keys ∪ a reviewed allowlist. |
| Content | The old worker sends `title`/`message` verbatim. | No private content in outbox rows (§4.5). |

### 4.8 Revised additive inventory (revision 1)

| Kind | Objects |
|---|---|
| New columns on existing tables | 20 (22 under AO-D15 (a)): `102A` C.1, column "Revision 1 disposition". All nullable, no default, all NULL for pre-existing rows. |
| New tables from the 14 migrations | 12, with the FK dispositions of §4.4 (`102A` C.2). `profile_note_reminders` gains `privateNoteId` (§4.5). New snapshot columns for O3 relationships (§4.4.3). |
| New tables added by revision 1 | `private_profile_notes`, `private_profile_note_attachments`, `private_profile_note_events` (§4.5); `employment_contract_termination_links` (§4.6); `notification_email_deferrals` (§4.7, AO-D15 (b)); `vehicle_notifications` (§12, AO-D4 (b)); `attendance_period_locks`, `attendance_period_lock_events` (§9); `release_migration_history` (§5.1, AO-D2 (b)). |
| New ENUM | `DocumentProcurementStatus` (independent). |
| New function and triggers on existing tables | The payroll write fence (§9.8). **Requires the policy exception AO-D13**; not part of the plan unless approved. |
| Withdrawn | `profile_notes.isPrivate`; `employment_contracts.terminationDocumentId` with its UNIQUE index, FK and CHECK; the outbox `(status, "notBefore")` index; under AO-D15 (b) also `notBefore`, `deferredReason` and the deferral CHECK. |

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

| Migration | Stmts | A | B | C | D | D+E | E | F | AO-1 disposition (revision 1) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `saas_p7a_1_startup_schema_consolidation` | 178 | 143 | | | 18 | 2 | 15 | | **Excluded entirely**; replaced by a read-only recognition check (§5.2) |
| `saas_sec35_attendance_lock_isolation` | 12 | 3 | | 1 | 5 | | | 3 | **Excluded entirely**; replaced by the lock-extension tables and, if AO-D13 is approved, the payroll write fence (§9) |
| `saas_tw006_contract_termination_document` | 5 | 1 | 1 | 3 | | | | | **Replaced** by the new table `employment_contract_termination_links` (§4.6); nothing is added to `employment_contracts` |
| `saas_bd32_unified_profile_notes` | 17 | 1 | 10 | 4 | | | | 2 | re-issued without `isPrivate`; `sourceType` nullable (§4.2); private notes in new tables (§4.5) |
| `saas_tw005_document_procurement` | 6 | 1 | 4 | 1 | | | | | re-issued; `documentTypeId` under O3 (§4.4) |
| `saas_tw023_document_notification_mute` | 6 | 1 | 3 | 2 | | | | | re-issued unchanged in substance |
| `saas_tw022_expiry_reminder_intervals` | 3 | 1 | 1 | 1 | | | | | re-issued unchanged in substance |
| `saas_tw021_notification_delivery_controls` | 16 | 4 | 10 | 2 | | | | | re-issued without the `(status, "notBefore")` index; deferral per AO-D15 (§4.7) |
| `saas_twp6_1_notification_reliability` | 14 | 1 | 13 | | | | | | re-issued unchanged in substance |
| `saas_twp6_2_document_requirement_refs` | 6 | 1 | 4 | 1 | | | | | re-issued; all 4 FKs to existing tables under O3 (§4.4) |
| `saas_twp6_3_note_reminders` | 9 | 1 | 7 | 1 | | | | | re-issued; `tenantId` and `noteId` FKs kept, user FKs under O3, `privateNoteId` added (§4.4, §4.5) |
| `saas_twp6_4_appointments` | 11 | 1 | 9 | 1 | | | | | re-issued; `tenantId` FK kept, 4 FKs under O3 with snapshots (§4.4) |
| `saas_twp6_5_financial_batches` | 7 | 1 | 4 | 2 | | | | | re-issued; `tenantId` FK kept, `actorId` under O3 (§4.4) |
| `saas_p7a_rbac_1_role_permission_history` | 5 | 1 | 4 | | | | | | re-issued unchanged in substance |
| **Total** | **295** | **161** | **70** | **19** | **23** | **2** | **15** | **5** | |

**Measured effect on the production shape** (statement by statement, §0.3; tier S):
- **Catalog:** only the three `saas_sec35` removals changed an existing object. Everything else that changed the catalog was an addition.
- **Data:** only the 12 `system_settings` inserts of `saas_p7a_1` added rows to an original table (12 rows). **No original row was changed or removed** by any statement on this synthetic data. Conditional statements (backfills, seeds, type conversions) are classified by what their code can do, not by the synthetic outcome.

**Why "re-issued", and how it is recorded (AO-D2, revised: option (b) recommended).**
- The existing migration files are **never edited** (`101` §3), and their checksums are part of the release manifest. AO-1 needs **new** migration files containing only the approved additive statements (phase AO-1C).
- **`_prisma_migrations` is never written in production.** Its 13 rows, their checksums and the 13 historical migration directories stay exactly as they are. The 14 pending directories stay in the repository for development databases only.
- AO migrations live **outside** `prisma/migrations` (proposed: `backend/prisma/release/ao/<sequence>_<name>/migration.sql`), so no Prisma command ever sees or applies them.
- They are recorded in a **new, independent, append-only table** `release_migration_history`:
  - `id`; `releaseId`; `migrationName`; `sqlSha256`; `specSha256`; `gateEvidenceSha256`;
  - `executedBy` (`current_user` at execution: an observation, not a claim about ownership);
  - `startedAt`, `finishedAt timestamptz(6)`; `status` (`APPLIED` / `FAILED`); `statementCount`;
  - UNIQUE (`migrationName`).
- The first AO release creates the table with `CREATE TABLE` (no `IF NOT EXISTS` adoption). An existing table with another definition fails closed.
- `prisma migrate deploy` and `prisma migrate status` are **never run against production**. Production readiness comes from `release_migration_history` plus the catalog check (§11.4). On production, `migrate status` would keep reporting the 14 directories as pending; that is expected and documented.
- Why not option (a) (new rows in `_prisma_migrations`): inserting rows into an existing table of Prisma's own bookkeeping mixes two histories. It also invites a later `prisma migrate deploy` to apply the 14 pending directories, which would execute prohibited statements.
- Fresh installs and test environments are built from the production baseline plus AO history (AO-1C), so they share the production history model.

### 5.2 `saas_p7a_1_startup_schema_consolidation`

On the production shape, **every object the consolidation would create already exists**: all 178 statements are no-ops except the 12 settings inserts. Production was booted by the old application, whose start-up DDL created these objects with **production's own definitions** (L-14). Those definitions differ from the development baseline (the 29 `OBJECT_EXISTS_WITH_OTHER_DEFINITION` blockers of `99`).

The statement groups are handled as instructed:

| Instruction | Statements | AO-1 handling |
|---|---|---|
| Remove destructive / incompatible operations | S001–S002, S091 (drop `applicants.email` uniqueness); S085–S090 (drop 6 polymorphic FKs); S172–S174 (drop `reports` name uniqueness); S029–S031, S043, S156–S158 (ADD VALUE to existing ENUMs) | excluded (D) |
| No historical backfills | S013 (`financial_record_deductions` from `financial_records`) | excluded (E) |
| Do not remove existing unique constraints | S001–S002, S091, S172–S174 | excluded |
| Do not convert vehicle / work-history fields | S045 (`employee_work_history."eventType"` enum → text), S055 (`vehicles` status / fuelType / type enum → text **plus an UPDATE of every vehicle's `type`**) | excluded (D+E) |
| Do not auto-insert missing historical settings | S057–S080 (12 × `system_settings` vehicle lookups); S015–S027, S047–S054 (seed when a table is empty) | excluded (E). The application falls back to built-in defaults when a key or table is empty (read-only, §12). |
| Recognize existing objects without altering them | the 143 class-A statements (CREATE … IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, guarded ADD CONSTRAINT, CREATE TYPE if missing) | excluded; replaced by the compatibility baseline. The readiness check verifies that each object **exists with its production definition** (§11.4). |

Result: **AO-1 contains no consolidation migration at all.** Its only purpose on a fresh install, creating the start-up objects on an empty database, belongs to the fresh-install path. That path is built from the production compatibility baseline, not from the development baseline (§14, AO-1C).

Note: the old application keeps running its **own** start-up DDL/DML whenever it starts (rollback or rolling deployment). That is assessed in §11.8.

### 5.3 `saas_sec35_attendance_lock_isolation`

Excluded. The three removals violate DB-04, and the three new unique indexes constrain existing columns of an existing table. Redesign: §9.

### 5.4 The twelve feature migrations

Their content is additive, apart from the items revision 1 corrects:
- 2 `NOT NULL DEFAULT` columns (§4.2, §4.5);
- the FKs to existing tables (§4.4);
- the termination link with its mixed CHECK (§4.6);
- the mixed outbox index and the deferral columns (§4.7).

Each also contains `IF NOT EXISTS` / "verify the result" DO blocks (class A, read-only). In AO-1 they fail closed when an object exists with another definition; they never adopt it.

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
| 9 index additions on existing columns | R1 | application-level uniqueness under advisory lock where uniqueness is relied on; a performance index only with an individual mixed/existing-column approval (§11.3) | slightly more application code |
| 2 ENUM reorders | R1 | explicit ordering in code | none |
| `NotificationType` +9 labels | R1 | new table `vehicle_notifications`, merged by the new application (AO-D4 (b), §12). Vehicle events are **never** stored as `COMPLIANCE`. | The old app never sees vehicle notifications (it cannot store them today either, L-13). |
| Consolidation D / E / D+E statements | `saas_p7a_1` | excluded; read fallbacks for missing settings and seeds | none |
| Attendance-lock uniqueness removal + new uniqueness | `saas_sec35` | additive lock-extension tables (§9) and the fail-closed rollback fence (§9.7, AO-D13) | Without AO-D13, rollback is not protected (§9.6) |
| `NOT NULL DEFAULT` on `profile_notes` | `saas_bd32` | `sourceType` nullable + read default; `isPrivate` withdrawn, private notes isolated (§4.5) | filters must treat NULL as the default |
| FK `SET NULL` + CHECK on `employment_contracts` | `saas_tw006` | new link table (§4.6) | none for the old app |
| Mixed outbox index, deferral columns | `saas_tw021` | staging table (§4.7, AO-D15) | deferred e-mails wait during a rollback |
| FKs from new tables that refuse or cascade on legacy deletes | `saas_twp6_*`, `saas_tw005` | O3 (§4.4) | dangling references after legal legacy deletes, with snapshots |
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
| 5 production tables not in Prisma | Add as models (`@@map`), or keep them raw-SQL-only and list them in an "unmanaged objects" allowlist of the gate. Recommended: model them, read-only where the app only reads (AO-D12). |
| 17 production columns not in Prisma | Add as optional fields with native types. They are never dropped. |
| 65 columns of `102A` §A | Native types / defaults / optionality as listed. `employment_contracts.id` `String @db.Uuid`; `employment_contracts.employeeId` `String` (text). |
| `employee_workflow_assignments.status` | `String` (not `WorkflowAssignmentStatus`). The Prisma ENUM stays for typing in code only (no `@db` mapping). |
| `NotificationType` | Prisma ENUM = the 9 production labels only. Vehicle kinds live in `vehicle_notifications` (AO-D4 (b)). |
| `VehicleStatus`, `VehicleType`, `WorkHistoryEventType` (production-only ENUMs, unused by columns that are text) | Declared in Prisma so the diff does not drop them. Never used for writes. |
| Production FK names / actions | `@relation(map: "<production name>", onDelete: …, onUpdate: NoAction)` matching production. The 40 FK-less relations and the 12 O3 relations are plain scalar fields (no `@relation`), so Prisma never expects a constraint. |
| Unique / index names | `@@unique(map: …)`, `@@index(map: …)` with production names |
| `release_migration_history` | Modelled read-only; written only by the release tool. `_prisma_migrations` is not modelled. |

### 7.4 Rules

- Never `prisma db push`, `prisma migrate reset`, or `prisma migrate dev` outside a local throwaway database. The existing `"prisma:migrate": "prisma migrate dev"` npm script and the test-only `db push --accept-data-loss` in `scripts/migrations/verify-maintenance-migration.sh` get a local-only guard in AO-1B.
- Never `prisma migrate resolve --applied` against a real database. Its test use in `scripts/ci/image-checks.sh` stays CI-throwaway-only.
- Never `prisma migrate deploy` / `migrate status` against production (AO-D2 (b)).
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
- These orphans arose from the old application's hard deletes, which do not delete dependants in these tables (L-10). The O3 relationships of §4.4 produce **dangling references of the same kind**, by design, after legal legacy deletes.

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
| F-3 (FK refusal → 409) | **Kept** for the FKs that exist (production's own plus the kept new-structure FKs) and for application-level refusals. |
| F-4 (orphan attendance excluded from payable totals, shown separately) | **Kept** (`reports/historical-orphans.ts`) |
| F-5 (payroll lock fail-closed on orphan attendance) | **Kept**. Applies to the redesigned lock model (§9), including the fence (§9.8). |
| F-6 (orphan workflow records platform-only, no unsafe dereference) | **Kept** (`pipeline/workflow-orphan.ts`, `scripts/nullable-parent-deref-check.mjs`); extended to the O3 relationships |
| F-7 (destructive-operation freeze) | **Kept**, prepared, activated only by operational instruction |
| F-8 (exception record: constraint comment + audit row) | **Redesigned.** There is no constraint to annotate. It becomes a **read-only orphan inventory**: per relationship, the exact set of (child primary key, missing parent id) pairs, their counts and a SHA-256 fingerprint (§11.2). It is stored in the release evidence and checked by the gate: the set must be **identical** before and after. Optionally persisted in a **new** table `orphan_reference_inventory` (AO-D6). |
| F-9 (`OK_PENDING_VALIDATION`) | **Redesigned.** Readiness recognizes "relationship application-enforced, no DB FK, historical orphans = inventory" as the expected production state. Outcome `OK`. No pending-validation state, no validation step. |
| F-10 (long-term handling after go-live) | unchanged (post-production decision) |
| F-11 (backup / DR preserve everything) | **Kept**: every record, the inventory and the new structures. The NOT VALID state no longer exists. |

### 8.3 Integrity guarantees that depended on a database FK

These relationships rely on the application instead of a database FK:
- the 40 absent FKs of §3.1, including the six orphan relationships (all listed in `102A` §B.1);
- the **12 O3 relationships** of §4.4 (new table → existing table), with the additional O3 rules of §4.4.3 (row-owned tenant, immutable reference, snapshot, dangling-by-design).

Each relationship needs up to four guarantees:

| # | Guarantee the FK gives | Application replacement (concurrency-safe) |
|---|---|---|
| G1 | **No new orphan on insert/update:** the referenced parent exists. | In the writing transaction: `SELECT 1 FROM parent WHERE id = $1 FOR KEY SHARE` before the write. The row lock blocks a concurrent parent delete until commit. Implemented in one helper `assertParentExists(tx, table, id)` used by every create/update path of the relationship. A static check lists every Prisma write to the child and fails if the helper is not on the path. |
| G2 | **CASCADE:** children are removed with the parent. | The **new** application's parent-delete service deletes or soft-deletes dependants **in the same transaction**, after `SELECT … FOR UPDATE` of the parent. For history-bearing parents (employees, applicants with workflow history) F-2 refuses the permanent delete (409). For O3 relationships, dependants are **retained** (dangling plus snapshot), never cascaded. |
| G3 | **SET NULL:** the reference is cleared when the parent is removed. | The new application's parent-delete transaction clears the references explicitly (`UPDATE child SET col = NULL WHERE col = $1`). This is **normal authorized application behaviour after deployment**, not a migration-time data change. Reads are null-safe. Not used for O3 relationships (immutable references). |
| G4 | **RESTRICT:** the parent cannot be removed while referenced. | The new application's parent-delete transaction takes `FOR UPDATE` on the parent, then checks for references, and refuses with 409 (F-3 message) if any exist. |

The old application does not run G2–G4. Its permitted hard deletes (L-10) leave dangling references, as they did before AO-1 (§8.1).

**Concurrency proof obligation (AO-1B tests).**
- G1 versus a concurrent delete: `FOR KEY SHARE` (writer) and the delete's row lock (`FOR UPDATE` in the new app; the `DELETE` itself in the old app) conflict. One waits. The deleter then sees the new child (G2 / G4), or the writer sees the parent gone (refusal).
- Tests run two real transactions with an injected pause, for each relationship class (CASCADE / SET NULL / RESTRICT / O3), on PostgreSQL 18.3 and 16. The O3 test uses the **old application's** delete statements as the concurrent deleter (T-18).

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

### 8.5 Residual limitations (direct SQL and the old application)

Without database FKs, **any writer that bypasses the new backend** can create orphans, delete parents without cascading, or leave stale references. This includes:
- `psql` or a DB console;
- the old application during a rollback or a rolling deployment (its hard deletes, L-10);
- any tool bypassing the backend.

Mitigations:
- the application role is the only routine writer;
- the gate's orphan inventory and a periodic **read-only integrity report** (dangling references per relationship, compared with the inventory) detect drift;
- detection only: nothing is auto-fixed (DB-05).

This is the accepted trade-off of DB-04. AO-D3 records it.

---

## 9. Attendance payroll-lock redesign and the fail-closed rollback fence (replaces `saas_sec35`)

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

Because of `year_month_key`, production can hold **at most one lock row per month across all tenants and employees**. This is exactly the SEC-35 defect. All of it stays, and **no legacy lock row and no legacy constraint is ever modified**.

How the old application uses this table (L-6):
- An employee write is checked only against a row with that exact `employeeId` and `tenantId` = the active tenant or NULL. Tenant-wide rows are ignored for employee writes.
- A failed lookup **fails open**.
- Finance writes are not checked at all (L-8).

### 9.2 Additive design: new tables `attendance_period_locks`, `attendance_period_lock_events`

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
  INDEX  (year, month)                        -- fence fast path (§9.8)
attendance_period_lock_events (NEW, append-only audit: LOCK / UNLOCK, actor, at, reason, lockId, scope, keys)
```

- Only new structures and constraints on them.
- **No FK to existing tables** (O3), so deleting a user or employee is never blocked by a lock.
- The actor is kept as `lockedById` plus the audit event.

### 9.3 Effective lock (enforcement in the new application; corrected in revision 1)

Revision 1 aligns this section with the approved **BD-41-B** behaviour as implemented in `backend/src/attendance/payroll-lock.enforcement.ts` (`effectiveMonthLocks`, `assertAttendanceMonthWritable`, `guardAttendanceRecordMutation`). It also resolves the contradiction with AO-D9: the original text said a legacy global lock "locks every tenant", which is **not** the implemented rule.

A month `(year, month)` is locked for a write affecting employee `E` when any of the following applies. `T` is E's authoritative owner tenant (its own stamp, else its agency's tenant); `S` is the record's own tenant stamp.

| # | Source | Matches | Applies to |
|---|---|---|---|
| 1 | legacy employee lock | legacy row `employeeId = E` (any tenant stamp) | every record of E |
| 2 | legacy tenant lock | legacy row `employeeId IS NULL AND tenantId IN (T, S)` | every record of E (BD-41-B tenant-wide) |
| 3 | **legacy global lock** | legacy row `employeeId IS NULL AND tenantId IS NULL` | **historical orphan records only**: records whose employee no longer exists (F-5; `legacyGlobal` option, only requested for orphans). For a live employee it is **not** applied. |
| 4 | new employee lock | new row `scope = 'EMPLOYEE' AND employeeId = E` | every record of E |
| 5 | new tenant lock | new row `scope = 'TENANT' AND tenantId IN (T, S)` | every record of E |

For a historical orphan record (employee missing), `T` is unknown: the record's own stamp `S` is used for rules 2 and 5, and rule 3 applies. **No stamp → ownership cannot be established → the write is refused** (`orphanLockUnverifiableError`, 409; F-5).

**Fail closed.** If either lock table cannot be read, the write is refused (`lockStateUnavailableError`). This is today's behaviour, extended to two sources.

**Management.**
- A legacy global row (`tenantId IS NULL AND employeeId IS NULL`) is attributed to no tenant (`lockAttribution` → `FOREIGN`). Only a **platform principal** sees or removes it.
- Tenants manage their own tenant locks and the employee locks attributed to them (`TENANT` / `LEGACY`); `CONFLICT` and `FOREIGN` rows are platform-only (`attendance-lock.policy.ts`).
- The same attribution rules apply to the new table.

**Concurrency.** The existing advisory keys are reused unchanged:
- `tw:attendance-tenant-lock:<tenantId>:<YYYY-MM>` (`tenantMonthLockKey`): shared for writes, exclusive for tenant-lock changes;
- `tw:attendance-lock:<employeeId>:<YYYY-MM>` (`employeeMonthLockKey`): shared for writes, exclusive for employee-lock changes.

Each key is taken with `pg_advisory_xact_lock[_shared](hashtextextended(key, 0))`. Lock creation in the new table takes the same exclusive key before its existence check. Writes take the shared keys before reading both tables. The existing deadlock-free order is preserved: tenant-month keys, then employee-month keys, each ascending.

### 9.4 Creating and removing locks

- **New locks** (tenant or employee scope) are written **only** to `attendance_period_locks`, never to the legacy table, whose global uniqueness cannot hold them.
- **Legacy locks** are never rewritten, re-stamped, mirrored or migrated.
- Unlocking a legacy row stays the existing authorized operation (delete of that row): platform-only for a legacy global row, attribution-based otherwise. This is a normal application operation after deployment, not a migration change.
- Unlocking a new lock deletes the new row and appends an audit event.

### 9.5 Preserved guarantees

- Historical locks: unchanged and still enforced with today's semantics (rules 1–3).
- Payroll-lock enforcement: not weakened. The effective set is a superset of today's.
- Tenant isolation: tenant users see and manage only locks attributed to their tenant.
- The finance payroll lock (`finance-payroll-lock.ts`) reads the same effective set.

### 9.6 The rollback problem (revision 1)

The original §9.6 proposed an operational freeze. **It is withdrawn as the control** (the product owner judged it insufficient). The facts:
- The old application reads only `attendance_locked_periods`, and only partially (L-6). It cannot see `attendance_period_locks`.
- Its finance paths check no lock at all (L-8).
- Several of its paths write attendance or finance rows outside the attendance and finance modules (L-9, L-11, L-14).
- It is not only a full rollback: during a rolling deployment, old and new instances run **at the same time**, so old instances write while the new application already creates extension locks.

**Requirement:** whenever an extension lock exists, no writer that cannot enforce it may modify payroll-relevant rows of the locked period. That covers API writes, bulk operations, imports, scheduled jobs and financial operations. The mechanism must not modify legacy lock records or constraints.

### 9.7 Options for a technically enforced, fail-closed fence

| Option | Mechanism | Covers the unmodified `1a0280f` image? | Policy | Verdict |
|---|---|---|---|---|
| **F1 Database write fence** | New function + new refuse-only `BEFORE` triggers on the payroll-relevant existing tables. The triggers consult `attendance_period_locks` and refuse (raise) a write into a locked period (§9.8). | **Yes**: every writer through PostgreSQL, whatever its code | New triggers on existing tables that change behaviour (they refuse writes) are prohibited by `101` §3 → **needs an explicit policy exception (AO-D13)** | **recommended**, if AO-D13 is granted |
| F2 Compatibility rollback build | Rollback only to a prepared build of `1a0280f` with a minimal patch that reads `attendance_period_locks` and fails closed; the plain `1a0280f` image is removed from the permitted deployment targets. | **No.** The database does not stop the plain image, a mis-deployment, or overlapping old instances. Deployment-level control only. | no DB change | supplementary only |
| F3 Mirror new locks into the legacy table | Insert legacy rows for each new lock | **No.** The global UNIQUE (year, month) allows one row per month across all tenants, so most locks cannot be mirrored. The old app ignores tenant rows for employee writes (L-6), and finance checks nothing (L-8). | adds rows to an existing table; conflicts with "no modification of legacy lock records" | **excluded** |
| F4 Operational freeze (runbook) | Operators refrain from edits | **No** | — | **insufficient** (product owner) |
| F5 Revoke privileges / row-level security / change the app role | Deny writes at the privilege level | Partly | Modifies grants, roles or RLS of existing objects: prohibited; ownership and roles are also UNVERIFIED (§0.7) | **excluded** |
| F6 Forward-only, no rollback | Declare rollback unsupported once a lock exists | **No** (nothing prevents it technically) | — | not a control |

**Conclusion.** Against the unmodified old application, technical enforcement is possible **only inside PostgreSQL**. Of the database mechanisms, F1 is the only one that changes no existing object definition, no row and no privilege; it adds new objects whose sole effect is to refuse writes into extension-locked periods. Without AO-D13, AO-1 cannot technically prevent a rollback or rolling-deployment overlap from bypassing extension locks. The product owner must then choose between granting AO-D13, accepting F2 plus a documented residual risk, or not shipping new-table locks (keeping SEC-35 unresolved).

### 9.8 F1 design (subject to AO-D13)

**Objects (all new):**
- function `tw_payroll_write_fence()`:
  - `LANGUAGE plpgsql`, `SECURITY INVOKER`, `SET search_path = pg_catalog, public`;
  - reads only;
  - returns the unchanged `NEW` (or `OLD` for DELETE).
- function `tw_payroll_truncate_fence()`: statement level.
- triggers, all named `tw_payroll_fence_*`, all `BEFORE … FOR EACH ROW` unless noted:

| Existing table | Events | Condition | Period derived from |
|---|---|---|---|
| `attendance_records` | INSERT, UPDATE, DELETE | always | the record's `date` (UTC calendar month, as `monthOf`); for UPDATE both the OLD and the NEW month and employee |
| `documents` | INSERT, UPDATE, DELETE | `WHEN` the row's `"entityType"::text = 'ATTENDANCE'` (separate triggers for the INSERT/UPDATE/DELETE forms of the `WHEN` clause) | the referenced attendance record's employee and date |
| `financial_records` | INSERT, UPDATE, DELETE | OLD or NEW `"entityType" = 'EMPLOYEE'` (every financial record of an employee is payroll-affecting, as in `finance-payroll-lock.ts`) | `transactionDate`; OLD and NEW on UPDATE |
| `financial_record_deductions` | INSERT, UPDATE, DELETE | the parent record is an employee record | `deductionDate` |
| `financial_record_attachments` | INSERT, UPDATE, DELETE | the parent record is an employee record | the parent record's `transactionDate` |
| the five tables above | TRUNCATE (`FOR EACH STATEMENT`) | `attendance_period_locks` contains any row | — |

**Decision rule** (per affected employee `E` and month `M`):
1. **Fast path:** no row in `attendance_period_locks` for `M` → allow. With no extension lock, the trigger changes nothing.
2. Take the shared advisory keys for `M`, with the same key strings and the same order as the application: tenant-month keys for `{T, S}`, then the employee-month key for `E`. A concurrent lock creation, which holds the exclusive key, therefore serializes against the write.
3. Refuse if a new EMPLOYEE lock for `(E, M)` exists, or a new TENANT lock for `(t, M)` with `t ∈ {T, S}`.
4. **Fail closed:**
   - `E`'s tenant cannot be attributed (employee missing and no stamp) and any TENANT lock exists for `M` → refuse;
   - the month cannot be derived (NULL or invalid date) and any extension lock exists that could apply to `E` → refuse;
   - any error inside the function aborts the statement.
5. Refusal: `RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'TW_PAYROLL_PERIOD_LOCKED'` with the period. The old application answers HTTP 500 (or 400, depending on the path) and its transaction rolls back. The new application maps the code to its existing localized lock message.

The fence enforces **only the extension locks**. Legacy locks keep the exact semantics each application gives them; the fence does not change how the old application treats legacy rows.

**Coverage of every legacy write path:**

| Legacy path (`1a0280f`) | Tables written | Covered by |
|---|---|---|
| `POST /attendance`, `/bulk`, `/bulk-apply`, `PATCH /:id`, `DELETE /:id`, `POST /:id/clear`, `DELETE /employees/:e/month/:y/:m` | `attendance_records` | row trigger |
| attendance supporting documents (upload, `DELETE /:id/attachments/:documentId`) | `documents` (`ATTENDANCE`) | conditional row trigger |
| finance `POST`, `PATCH /:id`, `PATCH /:id/status`, `DELETE /:id` | `financial_records` | row trigger |
| deductions add/delete; attachments add/delete | `financial_record_deductions`, `financial_record_attachments` | row trigger |
| recycle-bin hard delete of an employee / applicant / financial record; recycle-bin restore; applicant→employee conversion | `financial_records`, `financial_record_attachments` | row trigger (a conversion that makes a record an employee record is checked against the new employee's locks) |
| System Admin database cleanup | `financial_records`, `financial_record_attachments` (`deleteMany`) | row trigger: the cleanup fails as a whole while a lock applies |
| start-up deductions back-fill (L-14) | `financial_record_deductions` INSERT | row trigger; a refusal aborts the rest of the legacy start-up block (§11.8) |
| in-app restore, CLEAN mode | `TRUNCATE … CASCADE` of all tables | TRUNCATE trigger: refused while any extension lock exists |
| in-app restore, DATA_ONLY mode | `pg_restore --data-only --disable-triggers` | **not covered** if run by the table owner: `--disable-triggers` disables user triggers. Limitation below. |
| in-app restore, FULL mode | `DROP` / `CREATE` of all objects | **not covered**: it replaces the database (and the fence) with a backup. Limitation below. |
| scheduled jobs, crons, imports | none write these tables (L-9) | n/a; the triggers would cover any future one |
| new application | same tables | covered too (defence in depth). It already holds the shared keys; re-taking a shared key in the same transaction is granted. |

**Concurrency and deadlocks.**
- Writers take only **shared** keys. Lock management takes exactly **one exclusive** key and touches no attendance or finance row.
- A writer can therefore wait only for a lock-management transaction, which never waits for a writer. No cycle is possible.
- Old-application writers take a row lock before the trigger runs; new-application writers take keys first. Shared keys never conflict with each other, so the different order cannot deadlock.

**Refuse-only proof obligations (gate, §11.3 and §11.4):**
- static: the function bodies contain no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `COPY`, dynamic SQL, or assignment to `NEW`, and return `NEW`/`OLD` unchanged;
- dynamic: the full old-application CRUD suite with **zero** extension locks yields byte-identical data and responses with and without the fence (T-14).

**Cost.** Per written row: one indexed probe on `(year, month)`. Only when a lock exists for that month: one or two key acquisitions and one or two probes.

**Limitations (documented, not hidden).**
- A table owner or superuser can disable or drop the triggers: direct SQL, or the old application's DATA_ONLY restore (`--disable-triggers`). Object ownership in production is UNVERIFIED (§0.7). The in-app restore is a System Admin DR action and is governed by DB-07 and the runbook; the new application's DR path (RR-01) restores into a fresh database.
- The FULL restore replaces the database. That is outside any fence by nature.
- If AO-D13 is not granted, F2 is the strongest remaining control, and it does not cover the plain image or overlapping old instances.

Tests: T-14, T-15 (§14.2).

---

## 10. Exact data preservation strategy

1. **No data statement in AO-1 migrations.** AO-1 migrations may contain only:
   - `CREATE TABLE`, `CREATE TYPE`, `CREATE INDEX` (on new columns or new tables);
   - `ALTER TABLE … ADD COLUMN <nullable, no default>`;
   - `ALTER TABLE <new table> ADD CONSTRAINT`, and CHECK constraints on existing tables that reference new columns only (§4.3);
   - the approved fence objects, if AO-D13 is granted (§9.8);
   - read-only guard / verification blocks;
   - one `INSERT` into the **new** `release_migration_history` per applied migration (§5.1).

   No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `COPY` or `EXECUTE` on pre-existing tables. Enforced statically by the gate (§11.3).
2. **No start-up DDL or DML in the new application.** The new application performs no schema change and no data repair at start-up (already true since Phase 7A L-1). Readiness is read-only. The **old** application's start-up code is assessed separately (§11.8).
3. **Exact before/after proof** for every release on a synthetic production-shaped database (tier S), and by the operator on the restored backup before production (tier R, DB-07): §11.2.
4. **Sub-millisecond timestamps.**
   - The 38 sub-millisecond values stay in their `timestamp` / `timestamptz` columns.
   - JavaScript `Date` has millisecond precision, so the application must **never write back an unchanged timestamp field**: Prisma updates send only changed fields, and AO-1B adds a test for every update DTO.
   - Historical values are displayed rounded but stored unchanged.
   - The gate verifies the identity and exact value of every sub-millisecond value (§11.4).
5. **Tenant stamps, orphans, settings and seeds:** never backfilled or inserted by the release. Missing settings or seed rows are handled by read fallbacks.
6. **Backup before deployment.** A full backup (both formats) remains mandatory before any production execution (`95` / `96`, DB-07). Restore drills verify old and new structures (§14, T-9). Ownership and privileges are not carried by these backups (§0.2).

---

## 11. Compatibility gate design (DB-06; strengthened in revision 1)

### 11.1 Inputs

| Input | Content | Tier |
|---|---|---|
| `prisma/release/compatibility/production-baseline.json` (new, AO-1B) | Full catalog of the restored backup, **definitions only**, captured read-only by the operator with the §11.2 reader (AO-D1 (a)). Committed with its sha256. No data. Owner and ACL entries are recorded as `UNVERIFIED` and excluded from absolute comparison. | R |
| `prisma/release/compatibility/orphan-inventory.json` (new) | Per relationship: count, SHA-256 identity fingerprint of the (child PK, missing parent id) pairs (§11.2), captured with the baseline. No raw ids. | R |
| `prisma/release/compatibility/unverified.json` (new) | The list of U items (§0.7). The gate report reproduces it verbatim as UNVERIFIED. | U |
| `prisma/release/compatibility/ao-spec.json` (new) | The approved additive specification: every object each AO migration may add (kind, table, name, exact definition), each approved exception (mixed index, fence objects) with its decision id, and a sha256 per migration file. | — |
| `prisma/release/compatibility/legacy-reserved-names.json` (new) | Every object and column name the old application's start-up code creates or drops (§11.8). | — |
| AO migrations (`backend/prisma/release/ao/*`) | the SQL under test | — |

### 11.2 Catalog and data readers

**Catalog** (prototype: `evidence/ao-1a/tools/lib.mjs` `fullCatalog`). A flat map `path → exact definition` covering:
- schema owner and ACL; extensions;
- ENUM labels and **sort order**; domains;
- every relation: kind, persistence, RLS flags, options, replica identity, owner, ACL;
- every column: `format_type` (type, length, precision, scale, timestamp precision, time-zone), NOT NULL, default expression, identity, generated expression, collation, storage, compression, attnum, column ACL;
- every constraint: kind, definition, `convalidated`, deferrable, backing index;
- every index: definition, `indisvalid`, `indisready`, `indislive`;
- every sequence: type, start/min/max/increment/cycle/cache, owned-by, and its last value (data-like, compared as data);
- triggers (definition, enabled state); views; functions (full definition, owner, ACL); policies; rules; comments; default privileges.

Owner and ACL paths are compared **only relatively** (identical before and after on the same database). Their absolute values are never asserted (tier U).

**Data: SHA-256 fingerprints with unambiguous row framing** (replaces the prototype's md5):
- Session settings fixed: `TimeZone=UTC`, `DateStyle=ISO,YMD`, `IntervalStyle=postgres`, `extra_float_digits=3`, `bytea_output=hex`, `standard_conforming_strings=on`, `client_encoding=UTF8`.
- Column text: `col::text` for every **pre-existing** column, in `attnum` order. `timestamp`/`timestamptz` text prints every non-zero microsecond digit. `jsonb` prints its canonical form, `json` its stored text, `numeric` its exact digits, arrays and composites their full literal.
- **Value framing:** NULL → `N;`; non-NULL → `V<octet_length>:<text>;`. A NULL, an empty string and the string `'NULL'` can never collide; no separator inside a value can shift a boundary.
- **Row hash:** `sha256(convert_to(<frames of all columns>, 'UTF8'))`.
- **Key:** the primary-key columns framed the same way. A table without a primary key uses the row hash as its key, with multiplicity.
- **Table digest:** `sha256` over the newline-joined list of `<framed key>=<hex row hash>` sorted with `COLLATE "C"`, prefixed by the framed table name, the framed column-name list and the row count.
- On mismatch the per-row hashes are compared by key, so the report names the exact inserted, removed and changed rows (by hashed key; no values in the report).

**Specific data assertions:**
- **Historical values:** every pre-existing row of every pre-existing table has the same row hash before and after. No table is excluded.
- **Microseconds:** for every `timestamp`/`timestamptz` column, the set of (key, exact value) with a non-zero sub-millisecond part (`date_part('microseconds', col)::bigint % 1000 <> 0`) is identical before and after (38 values in production, tier R).
- **No automatic population:** every new column of an existing table is NULL in every pre-existing row; no row is added to or removed from a pre-existing table; new tables are empty after the migration, except the release's own `release_migration_history` rows.
- **Orphan identity:** for each of the six relationships, the set of (child key, missing parent id) pairs is identical, by SHA-256 identity fingerprint, not just by count. The relationship (which child column points at which missing parent) is part of the fingerprinted tuple.
- **Migration history:** `_prisma_migrations` byte-identical (all 13 rows, all columns, checksums included); the historical migration files byte-identical (sha256 per file vs the manifest); `release_migration_history` contains exactly the rows of the applied AO migrations.

### 11.3 Static SQL review (before execution)

The gate parses each AO migration (statement splitter with dollar-quote handling: `lib.mjs` `splitSql`) and resolves every object name against the baseline. It **refuses**:

| Group | Refused |
|---|---|
| Destructive / altering | any `DROP`, `RENAME`, `ALTER COLUMN` (type, default, nullability, generated, storage, compression, statistics, collation), `ALTER TYPE` (including `ADD VALUE` and `RENAME VALUE`), `ALTER SEQUENCE`, `setval`, `TRUNCATE`, `CLUSTER`, `VACUUM FULL`, `REINDEX`, `ALTER TABLE … SET (…)`/`RESET`, `REPLICA IDENTITY`, `VALIDATE CONSTRAINT` / `ENABLE` / `DISABLE` on a pre-existing object |
| Data | `INSERT` / `UPDATE` / `DELETE` / `COPY` / `MERGE` on a pre-existing table; any statement on a new table other than the release's own history row |
| New columns | `ADD COLUMN` with `NOT NULL`, a `DEFAULT`, `GENERATED` or `IDENTITY` on a pre-existing table |
| Constraints | any constraint added to a pre-existing table that references a **pre-existing column** (mixed or existing-only); any constraint that is not NULL-tolerant for the new columns; any FK from a pre-existing column; any FK from a new table to a pre-existing table that is not in the kept list of §4.4 |
| Indexes | any index on a pre-existing table whose key, `INCLUDE` or predicate references a pre-existing column (**mixed or existing-only index**), unless `ao-spec.json` holds an individual approval entry for it (none proposed); any unique index on a pre-existing column |
| Privileges | `GRANT`, `REVOKE`, `ALTER … OWNER`, `ALTER DEFAULT PRIVILEGES`, `CREATE ROLE` / `ALTER ROLE`, `SECURITY LABEL` |
| Code objects | `CREATE OR REPLACE` of an existing function, view or rule; any trigger, rule or policy on a pre-existing table, and `ENABLE ROW LEVEL SECURITY`, **except** the fence objects of §9.8 when AO-D13 is granted, identified by exact statement hash; the fence function body is additionally checked to be read-only (§9.8) |
| Metadata | `COMMENT ON` a pre-existing object; `CREATE EXTENSION` (needs its own decision) |
| Dynamic SQL | `EXECUTE` / `format()` unless the exact statement hash is in the reviewed allowlist |
| Names | any object or column name listed in `legacy-reserved-names.json` (§11.8); any object not in `ao-spec.json` |
| Concurrency | `CREATE INDEX CONCURRENTLY` inside a transaction file; a non-concurrent index on a table marked large or hot in `ao-spec.json` (AO-D11) |
| History | any write to `_prisma_migrations`; any change to a file under `prisma/migrations/` |

**Application static checks (same gate, AO-1B):**
- no DDL in `$executeRaw*` / `$queryRaw*` outside the release tool;
- no `prisma db push` / `migrate dev` / `migrate reset` / `migrate deploy` in any script that can reach a non-throwaway database;
- the outbox event-key subset rule (§4.7);
- the O3 write-path helper coverage and immutability checks (§4.4.3);
- no private-note text written to `notifications`, `notification_email_outbox` or `audit_logs` (§4.5).

### 11.4 Execution checks (synthetic production-shaped database, PostgreSQL 18.3 and 16)

1. Build the production-shaped database from `production-baseline.json` plus synthetic data. The data includes orphans, sub-millisecond values, NULL-heavy rows and every ENUM label.
2. Snapshot the catalog and data (§11.2).
3. Apply the AO migrations **statement by statement**, re-snapshotting after each (as §0.3).
4. **Fail** if any pre-existing catalog path is removed or modified. This includes constraint and index definitions, names and validity flags; owner and ACL compared relatively.
5. **Fail** on any data assertion of §11.2 (historical values, microseconds, no automatic population, orphan identity, migration history).
6. **Fail** if any added path is not in `ao-spec.json`, or its definition differs from it.
7. **Fail** if any `INVALID` index exists after the run (§11.9).
8. **Fail** if the Prisma diff (`migrate diff` production-baseline + AO → `schema.prisma`) contains any statement on a pre-existing object.
9. **Legacy start-up replay** (§11.8): start the `1a0280f` image against the migrated database with synthetic new-application data in every new table; re-snapshot; **fail** on any change other than the documented legacy no-ops.
10. **Notification outbox review:** assert the absence of `(status, "notBefore")` or any other mixed index on `notification_email_outbox`; under AO-D15 (b) assert that the outbox gained no deferral column.
11. Readiness (`schema-readiness.ts`) must report `OK` against **production-baseline + ao-spec**, not against the development baseline.
12. **Rollback and confidentiality smoke:** a reduced T-13 (private notes invisible to the old API, attachments not served) and T-14 (fence refuses an old-application write into an extension-locked month, if AO-D13 is granted). The full suites run in AO-1E.

Every result carries its tier (§11.10).

### 11.5 Negative controls (each must fail the gate)

One negative control per prohibited operation of `101` §3, plus the revision-1 rules:

| NC | Injected change | Expected failing check |
|---|---|---|
| AO-NC-01 / 02 | `DROP TABLE`, `DROP COLUMN` on a pre-existing object | static; catalog |
| AO-NC-03 / 04 | `RENAME TABLE`, `RENAME COLUMN` | static; catalog |
| AO-NC-05 … 09 | type change; `varchar(n)` length change; numeric precision/scale change; timestamp precision change; `timestamptz` ↔ `timestamp` | static; catalog |
| AO-NC-10 | `uuid` ↔ `text` (e.g. `employment_contracts.id`) | static; catalog |
| AO-NC-11 / 12 | `SET NOT NULL`, `DROP NOT NULL` | static; catalog |
| AO-NC-13 / 14 | default change; generated-expression change | static; catalog |
| AO-NC-15 / 16 | PK change; FK `ON DELETE` / `ON UPDATE` change | static; catalog |
| AO-NC-17 | FK added on a pre-existing column | static; catalog |
| AO-NC-18 / 19 | constraint dropped / renamed / replaced; index dropped / renamed / replaced | static; catalog |
| AO-NC-20 / 21 / 22 | ENUM `ADD VALUE`; label reorder (drop/recreate); `RENAME VALUE` | static; catalog |
| AO-NC-23 | `ALTER SEQUENCE` / `setval` | static; catalog/data |
| AO-NC-24 / 25 | trigger created on a pre-existing table (not the approved fence); fence function altered to write data | static (hash, body check) |
| AO-NC-26 | view or function replaced | static; catalog |
| AO-NC-27 / 28 / 29 | `GRANT`/`REVOKE`; `ALTER OWNER`; `ALTER DEFAULT PRIVILEGES` | static; relative owner/ACL |
| AO-NC-30 | `UPDATE` of one pre-existing row | static; row hash |
| AO-NC-31 | 1-µs change of one sub-millisecond value | microsecond set |
| AO-NC-32 | `DELETE` of one pre-existing row | static; row hash and count |
| AO-NC-33 | `INSERT` into a pre-existing table (seed / missing setting) | static; row count |
| AO-NC-34 | back-fill of a new column on pre-existing rows | static; NULL assertion |
| AO-NC-35 | tenant re-stamp of one historical row | row hash |
| AO-NC-36 | `ADD COLUMN … NOT NULL DEFAULT` | static; NULL assertion |
| AO-NC-37 | mixed index (`notification_email_outbox (status, "notBefore")`) | static; outbox review |
| AO-NC-38 | CHECK on a pre-existing table referencing a pre-existing column | static |
| AO-NC-39 | orphan "repaired" (parent fabricated) or orphan deleted | orphan identity |
| AO-NC-40 | `_prisma_migrations` row added or checksum changed; historical migration file edited | history |
| AO-NC-41 | dynamic SQL; unlisted object | static |
| AO-NC-42 | object named like a legacy reserved name (e.g. `reports_name_owner_unique`) | static (names) |
| AO-NC-43 | `CREATE INDEX CONCURRENTLY` failure left an `INVALID` index; recovery attempted on a pre-existing index | §11.9 |
| AO-NC-44 | new-application start-up DDL (`$executeRawUnsafe('ALTER TABLE …')` in `src/`) | application static check |
| AO-NC-45 | private-note text written to `notifications` / outbox / `audit_logs` | application static check; T-13 |
| AO-NC-46 | FK from a new table to `employees` (O3 relationship) | static (kept list) |

The negative controls run in CI on every change to the gate, AO migrations or `schema.prisma`. A negative control that does not fail is itself a gate failure.

### 11.6 Integration

- New gate step `additive-compat` in `backend/scripts/ci/release-gate.sh`, run in the `release-gate.yml` CI workflow with synthetic data only (no production credential in CI).
- `release-migrate.mjs` refuses `upgrade` unless the gate evidence for the exact release sha and `ao-spec.json` sha is present and passing.
- No bypass flag. A failing gate means the release is changed, never the gate.

### 11.7 Making R1 non-executable in the normal path (AO-1B, design)

- `release-migrate.mjs` drops R1 from its procedure. The current `upgrade` already refuses on the production shape (`PREFLIGHT_BLOCKED`), so nothing runs by accident today.
- `reconcile-production-schema.mjs` `plan` / `apply` refuse with `R1_NOT_APPROVED` (policy `101`) unless the self-test token is present.
  - The self-test token is used only by the synthetic self-tests, which stay as historical regression evidence.
  - The spec moves to `prisma/release/reconciliation/rejected/` with its sha256 unchanged.
- The 14 existing migration directories stay listed in the manifest for development databases. `release-migrate` refuses to apply them to a database whose catalog matches the production baseline (`PRODUCTION_SHAPE_REQUIRES_AO_PATH`). It never runs `prisma migrate deploy` there (AO-D2 (b)).
- Runbooks `95`–`99` mark every R1 step **NOT APPROVED – DO NOT RUN** (done in AO-1A, documentation only).
- None of these is a silent bypass: each incompatible check is **replaced** by an explicit AO check (§11.4) that is at least as strict.

### 11.8 Legacy application start-up DDL and DML assessment (revision 1)

The old application runs its start-up code on every start (L-14): after a rollback, and on every old instance during a rolling deployment. AO-1 does not change that code. The assessment determines what it does to an AO-1 database and which AO rules keep it harmless.

| # | Legacy start-up action (`1a0280f`) | Kind | On the production shape today | On an AO-1 database | AO-1 rule / test |
|---|---|---|---|---|---|
| S-1 | Drop every unique constraint and unique index on `applicants.email` (`main.ts:26-55`, `prisma.service.ts:463-484`) | DDL | none exists → no-op | would drop any such object AO-1 created | AO-1 never creates one (existing-column index, refused; AO-NC-42) |
| S-2 | `CREATE TABLE / INDEX / TYPE … IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, guarded `ADD CONSTRAINT`, `ADD VALUE IF NOT EXISTS` (about 70 statements in `main.ts` and `healAdditiveDrift`) | DDL | all present → no-op | no-op, **unless** an AO object or column has a colliding name: `IF NOT EXISTS` would then silently accept the AO definition | every name the old start-up creates is in `legacy-reserved-names.json`; AO names must not collide (static) |
| S-3 | Drop `reports_name_key`, `reports_name_owner_unique` (`prisma.service.ts:209-211`) | DDL | absent → no-op | would drop an AO object of that name | reserved names |
| S-4 | Drop the polymorphic FKs `document_employee_fk` … `alert_applicant_fk` (`prisma.service.ts:454-459`) | DDL | absent → no-op | would drop an AO object of that name | reserved names; AO adds no FK on pre-existing tables |
| S-5 | `vehicles` status/fuelType/type and `employee_work_history.eventType` ENUM → text, plus `UPDATE vehicles SET type = …` (`main.ts:381-466`), guarded by the column's current type | DDL + DML | columns already `text` → no-op | no-op (AO never changes these columns) | gate: columns stay `text` |
| S-6 | Back-fill `financial_record_deductions` from `financial_records."deductionAmount"` (`main.ts:154-163`) | DML (INSERT) | inserts only for records with `deductionAmount > 0` and no deduction row; normally 0 after earlier starts | **would insert rows** for financial records the new application created with `deductionAmount > 0` and no deduction row. With the fence, an insert into a locked month is refused, and the error ends the remaining legacy start-up steps (they are caught; the app still starts). | AO-1D rule: the new application never leaves `deductionAmount > 0` without deduction rows; T-16 asserts 0 inserted rows |
| S-7 | Seed `finance_transaction_types`, `work_history_event_types` when empty (`main.ts:174-210`, `:398-430`) | DML | tables non-empty → no-op (tier R to confirm) | no-op unless emptied | the new application never empties them; T-16 |
| S-8 | Insert missing `system_settings` vehicle lookup keys (`main.ts:520-553`) | DML | keys present after earlier starts → no-op (tier R to confirm) | same | the new application never deletes these keys; T-16 |
| S-9 | **Delete "phantom profile-photo" documents**: applicant `documents` whose `fileUrl` equals the applicant's `photoUrl`, or whose `name ILIKE '%profile%photo%'` (`main.ts:571-580`) | DML (**DELETE**) | pre-existing behaviour on every production start | **would delete documents created by the new application** that match the predicate | AO-1D rule (AO-D17): the new application never stores an applicant photo as a `documents` row and refuses applicant document names matching the predicate; T-16 includes a positive control proving the predicate and a check that no new-application row matches |
| S-10 | `ADD COLUMN IF NOT EXISTS … NOT NULL DEFAULT` on `employees.profileLocked`, `notifications.priority`, `system_backups.fileMissing`, `reports.visibility` (`healAdditiveDrift`) | DDL | present → no-op | no-op | reserved names |
| S-11 | Every failure in these steps is caught and logged; the application still starts | — | — | a refused statement (S-6 under the fence) skips the remaining steps of that block | documented; T-16 |

Conclusion: on a database where AO-1 respects the reserved names and the AO-1D rules for S-6 and S-9, the old application's start-up DDL and DML are **no-ops**. T-16 proves this on the synthetic database (tiers S and R).

### 11.9 Recovery from a failed `CREATE INDEX CONCURRENTLY`

- Indexes on large or hot pre-existing tables (AO-D11) are built `CONCURRENTLY`, one statement per file marked `-- ao:concurrently`, outside any transaction, with a bounded `lock_timeout`.
- **Before:** the index name must be in `ao-spec.json` and must not exist, unless `release_migration_history` shows that **this** release started it and failed.
- **On failure** PostgreSQL leaves an `INVALID` index. The release tool:
  1. records `FAILED` in `release_migration_history`;
  2. verifies that the invalid index's name is in `ao-spec.json`, is attributed to this release, and that its definition equals the spec;
  3. runs `DROP INDEX CONCURRENTLY IF EXISTS "<exact name>"`;
  4. retries once;
  5. on a second failure, stops with the release `FAILED`. Nothing else is touched.
- **Never:** `REINDEX`, or a drop or rebuild of any index not created by this release; pre-existing indexes are never touched, whatever their state.
- **After:** the gate asserts that no `INVALID` index exists and that every pre-existing index is identical, including `indisvalid`, `indisready` and `indislive`.
- Negative controls: an interrupted build (forced `statement_timeout`) is recovered; an attempt to "recover" a pre-existing index is refused (AO-NC-43).

### 11.10 Evidence tiers in gate reports

Every check result is labelled:
- **S**: synthetic fixture or synthetic data.
- **R**: restored-backup capture by the operator.
- **U**: unverified production metadata.

U items are printed as `UNVERIFIED` and never contribute a PASS. The production execution checklist (AO-1F, DB-07) lists every U item that must be confirmed or explicitly accepted before execution.

---

## 12. Features that need application changes

| Feature (`§8` of the decision) | Status under AO-1 | Application change (AO-1B/C/D) |
|---|---|---|
| Multi-tenant isolation, tenant-aware authz, agency permissions | kept | none to the model. Readiness checks production names. O3 rows authorize by their own `tenantId` (§4.4.3). |
| Employee, candidate, workflow / pipeline | kept | G1–G4 helpers on the 40 FK-less relationships (§8.3); `employee_workflow_assignments.status` as `String` + validation |
| Attendance / payroll protection | kept, redesigned | §9: lock-extension tables, enforcement over both tables, UI listing both; the fail-closed fence if AO-D13 is granted |
| Employment contracts; termination docs (TW-006) | kept | `employment_contracts.id` is **uuid** (`String @db.Uuid`) and `employment_contracts."employeeId"` is **text** (`String`), both kept exactly as in production. Termination link in the new table `employment_contract_termination_links` (§4.6); the end-contract transaction is adapted (REV-058). |
| Unified profile notes (BD-32) | kept | `sourceType` nullable + read default (§4.2); **private notes in `private_profile_notes`** with isolated attachments, generic notifications and text-free audit (§4.5) |
| Document procurement (TW-005), document requirement refs (P6-2) | kept | O3 for document types, job ads, job types and stage templates (§4.4); `TYPE_DELETED` resolution on a missing type |
| Document notification muting (TW-023), configurable expiry reminders (TW-022) | kept | none |
| Notification delivery controls (TW-021), reliability / dedup (P6-1) | kept | `notification_email_outbox` modelled in Prisma (currently raw SQL); deferral per AO-D15 (§4.7); outbox event-key rule |
| Vehicle notifications (`VEHICLE_*`) | **cannot be stored in production today** (L-13) | new table `vehicle_notifications` (`id`, `tenantId`, recipient `userId` (O3), `vehicleId` (O3), `kind text CHECK (kind IN (<the 9 VEHICLE_* kinds>))`, `title`, `message`, `severity`, `dueDate`, `readAt`, `createdAt timestamptz(6)`, `dedupKey UNIQUE`). The new notification centre merges `notifications` and `vehicle_notifications` (keyset pagination on `(createdAt, id)`). Vehicle events are **never** written to `notifications` as `COMPLIANCE` (AO-D4 (b)). The old application never sees them, as today. |
| Note reminders (P6-3), appointments (P6-4), financial batches (P6-5) | kept | FK dispositions of §4.4; snapshot columns for O3 relationships; `privateNoteId` on reminders |
| Role / permission change history | kept | none |
| Protected file access; backup / DR | kept | the backup/restore drill covers old and new structures, plus the orphan inventory; private-note attachments under their own prefix and local root (§4.5) |
| Security improvements; all languages | kept | new 409 messages (G4, AO-D7) and the fence refusal message in every language |
| Settings and reference defaults (vehicle lookups, finance transaction types, work-history event types) | kept | read fallback to built-in defaults when a key or table is empty. **No insert at migration or start-up.** An administrator may save values through the normal settings UI. |
| Sorting by `AttendanceStatus` / `CandidateProgressStatus` | kept | explicit ordering where relied on |
| User deletion with `candidate_delete_requests.reviewedById` | changed behaviour | AO-D7 |
| Release history | new | `release_migration_history` written by the release tool only (AO-D2 (b)) |

**No feature has to be dropped.**
- Features that depend on a PO decision: payroll locks under rollback (AO-D13), the FK dispositions (AO-D5), private-note lifecycle (AO-D14), e-mail deferral (AO-D15) and snapshot content (AO-D16).
- Vehicle notification storage (AO-D4) is a gain: today it fails.

**Why vehicle events are not stored as `COMPLIANCE` (AO-D4 option (a), rejected).** The old application, and every existing consumer of `notifications.type`, would treat them as compliance events: filters, unread counters, preferences by type, digests and the old e-mail worker's event handling. Their meaning and audience would change silently. No backward compatibility can be shown, so option (b) isolates them.

---

## 13. Risks, limitations and decisions needed

### 13.1 Risks and limitations

| # | Risk / limitation | Mitigation |
|---|---|---|
| R-1 | Ownership, privileges, role memberships and default privileges in production are **UNVERIFIED**: the backups are taken with `--no-owner --no-privileges` (§0.2). Collation, sequences and function bodies of the fixture are development-side until the tier-R capture. | Tier-R capture (AO-D1 (a)); U items reported as UNVERIFIED and confirmed only under DB-07 (AO-D1 (b)); the gate compares owner/ACL relatively and refuses every privilege statement. |
| R-2 | Integrity of 40 (+6 orphan) relationships and of 12 O3 relationships is application-only; direct SQL and the old application can create dangling references. | G1–G4 + O3 rules + static coverage check + read-only integrity report (§4.4.3, §8.5). |
| R-3 | Rollback or a rolling-deployment overlap bypasses extension payroll locks. | F1 fence (AO-D13); without it, F2 plus the documented residual risk. |
| R-4 | Writing back a millisecond-rounded timestamp would change a sub-millisecond value. | Only changed fields are written; test per update DTO (§10.4); gate microsecond assertion. |
| R-5 | Prisma schema drift reappears in future work. | Gate step 8 (§11.4); `prisma migrate dev` guarded to local throwaway databases. |
| R-6 | Index builds on large existing tables lock writes; a failed concurrent build leaves an `INVALID` index. | `CONCURRENTLY` with the recovery procedure (§11.9); maintenance window (DB-07). |
| R-7 | The 14 existing migration directories remain applied on development and staging databases built from the dev baseline. Those environments differ from production. | Test environments are rebuilt from the production baseline (AO-1C). The dev baseline becomes a legacy artifact. |
| R-8 | Mixed `timestamp` / `timestamptz` columns in raw SQL reports. | AO-1B raw-SQL audit (`$queryRaw` call sites) with explicit `AT TIME ZONE`. |
| R-9 | The orphan figures (§8.1) come from the PO. | Identity fingerprint captured by the operator with AO-D1 (a); the gate verifies identity, not just counts. |
| R-10 | The old application's start-up DML can delete (S-9) or insert (S-6) rows in tables the new application also writes. | AO-1D rules; T-16 replay (§11.8). |
| R-11 | The old e-mail worker sends any `PENDING` row immediately and verbatim. | Deferral staging (AO-D15 (b)); generic text for private items; event-key subset rule (§4.7). |
| R-12 | The fence is a new trigger on existing tables. It can be disabled by a table owner (DATA_ONLY in-app restore, direct SQL), and it does not survive a FULL in-app restore. | DB-07 / runbook governance of in-app restores; RR-01 DR path; documented (§9.8). |
| R-13 | Snapshots in O3 rows retain personal data after a parent delete. | Minimal snapshot (AO-D16); new-table data only, so a future erasure process can act on it without touching history. |
| R-14 | Old and new instances overlap during a rolling deployment. | Treated as a rollback-equivalent state in every design (§4.5, §4.7, §9.6); deployment mode decision AO-D18. |

### 13.2 Decisions needed (product owner): updated recommendations

| Id | Question | Options | Recommendation (revision 1) |
|---|---|---|---|
| **AO-D1** | Production compatibility baseline | (a) the operator captures the **tier-R** baseline (catalog definitions, collation, sequences, function bodies) and the orphan identity fingerprint from the **restored local backup** with a provided read-only script; (b) ownership, ACLs, default privileges and roles are **UNVERIFIED** and can only be confirmed by a read-only catalog query against production under a **separate DB-07 authorization** before AO-1F | (a) yes. (b) Mark UNVERIFIED now; request the separate authorization before AO-1F. Never use local ownership or grants as production evidence. |
| **AO-D2** | How is AO-1 recorded? | (a) new rows in `_prisma_migrations`; (b) independent additive table `release_migration_history`; `_prisma_migrations`, its 13 rows, checksums and the historical files untouched; AO migrations outside `prisma/migrations`; no `migrate deploy` on production | **(b)** (§5.1) |
| **AO-D3** | Accept application-level integrity for the 40 FK-less relationships (+ orphans) and the 12 O3 relationships, with the residual direct-SQL and old-application limitation (§8.5)? | accept / require a separate DB-level design | accept |
| **AO-D4** | Vehicle notification kinds | (a) `notifications."eventCode"` + `type = 'COMPLIANCE'`; (b) new table `vehicle_notifications`; (c) new independent ENUM column | **(b)**. (a) rejected: semantic and backward compatibility cannot be shown (§12). |
| **AO-D5** | FKs from new tables to existing tables (§4.4) | per relationship: keep FK only where RESTRICT and the parent is never hard-deleted (4 FKs); O3 for the other 12. Sub-option: (b) refuse-only immutability triggers on the **new** tables | Keep 4 + O3 for 12 (O2 withdrawn). Immutability by static check; (b) optional. |
| **AO-D6** | Persist the orphan inventory in a new table `orphan_reference_inventory`, or keep it in release evidence only? | table / evidence only | evidence only, with the identity fingerprint and the gate check |
| **AO-D7** | `candidate_delete_requests.reviewedById` (production NO ACTION): clear explicitly on user delete, or refuse with 409? | clear / refuse | refuse (409). Keeps the review history intact. |
| **AO-D8** | Termination document link | **resolved by design** (§4.6): new table `employment_contract_termination_links`; no column, index, FK or CHECK on `employment_contracts` | approve the link-table design |
| **AO-D9** | Legacy global lock rows | keep the implemented BD-41-B rule (orphan records only; platform-only management) / extend to all records | **keep** (corrected §9.3; no change to behaviour) |
| **AO-D10** | Rollback with extension locks | superseded by AO-D13 (technical fence) and AO-D18; the operational freeze is not a control | see AO-D13 |
| **AO-D11** | Index builds on large tables | window / `CONCURRENTLY` | `CONCURRENTLY` for large or hot tables (at least `documents`, `notification_email_outbox`, `financial_records`, `profile_notes`), with the §11.9 recovery; sizes confirmed in the tier-R capture |
| **AO-D12** | Production-only tables and columns not in Prisma (§7.3) | model / allowlist | model |
| **AO-D13** (new) | **Policy exception** for the payroll write fence: a new refuse-only function and new triggers on `attendance_records`, `documents` (`ATTENDANCE` rows only), `financial_records`, `financial_record_deductions`, `financial_record_attachments` | grant / refuse (then F2 + accepted residual risk) / refuse and defer extension locks | **grant**, limited to exactly the objects of §9.8, identified by statement hash in `ao-spec.json`. Without it, no technical rollback protection exists. |
| **AO-D14** (new) | Private-note lifecycle | privacy fixed at creation; existing notes never converted; "publish" creates a new public note / other | as proposed (§4.5) |
| **AO-D15** (new) | E-mail deferral | (a) `notBefore` column + new-column-only partial index, early sending after a rollback accepted; (b) staging table `notification_email_deferrals` | **(b)** |
| **AO-D16** (new) | Snapshot content in O3 rows | minimal display snapshot (name, reference number) / ids only / full copy | minimal display snapshot |
| **AO-D17** (new) | Old start-up "phantom profile-photo" DELETE (S-9) | the new application never stores applicant photos as `documents` rows and refuses matching applicant document names / accept the risk | the validation rule |
| **AO-D18** (new) | Deployment mode at AO-1F | rolling (old and new overlap) / stop old instances, then start new (no overlap) | no overlap for the AO-1 cut-over; with AO-D13 the fence also covers an accidental overlap |

---

## 14. Proposed phases and test plan

### 14.1 Phases (each needs its own authorization)

| Phase | Content | Output |
|---|---|---|
| **AO-1A** (this, revision 1) | analysis and design | `101`, `102`, `102A`, evidence, instructions |
| **AO-1B** | Compatibility foundation (tooling + Prisma only, no production): tier-R `production-baseline.json` and orphan identity inventory (AO-D1 (a)); `unverified.json`; SHA-256 catalog/data readers; static SQL reviewer with the §11.3 rules; `additive-compat` gate step with all negative controls (§11.5); legacy start-up replay harness (§11.8); R1 made non-executable (§11.7); `schema.prisma` mapped to production (§7.3); readiness against the production baseline | gate green on an **empty** AO spec (the current app on the production shape) |
| **AO-1C** | New additive migrations under `backend/prisma/release/ao/` and `release_migration_history` (AO-D2 (b)); re-issued feature structures with the revision-1 dispositions; private-note, termination-link, deferral, vehicle-notification and lock-extension tables; the fence only if AO-D13 is granted; `ao-spec.json`; fresh-install path from the production baseline | gate green with the AO spec |
| **AO-1D** | Application adapters: G1–G4 and O3 helpers with coverage and immutability checks; payroll-lock dual-source enforcement; private-note isolation across every channel; read fallbacks; NULL-default handling; timestamp write discipline; outbox event-key rule; S-6 / S-9 rules; 409 and fence messages in every language | unit + integration + concurrency suites green |
| **AO-1E** | Full validation (§14.2) on PostgreSQL 18.3 and 16, including the old `1a0280f` image; Windows run of the gate by the operator; runbooks rewritten for AO-1 | release candidate |
| **AO-1F** | Production execution | **only** with separate DB-07 authorization; U items confirmed or explicitly accepted (AO-D1 (b)); deployment mode per AO-D18 |

### 14.2 Backward-compatibility test plan (synthetic, isolated PostgreSQL fixtures only; 18.3 and 16)

| # | Requirement | Test |
|---|---|---|
| T-1 | Old app works before AO-1 | Build the old image (`1a0280f`, the running production backend) against the production-shaped fixture. Run the smoke + CRUD suite. |
| T-2 | AO-1 adds only approved structures | gate §11.4 (catalog + data + static + Prisma diff) |
| T-3 | Old app works after AO-1 | T-1 suite against the AO-1 database, including every legacy hard delete of L-10 (they must succeed exactly as before; §4.4) |
| T-4 | New app works after AO-1 | full security suite, Profile A/B acceptance, browser suite |
| T-5 | Rollback to the old app needs no revert or delete of new structures | new app writes data in every new table → switch to the old image → T-1 suite passes; new structures and rows untouched (row hashes of the new tables identical, except rows the old app legitimately cannot touch) |
| T-6 | Historical data readable by both versions | seeded historical rows (sub-millisecond, NULL-heavy, orphans, every ENUM label) read via both apps' APIs; compared field by field |
| T-7 | CRUD behaviour kept | per-entity create/read/update/delete matrix, old vs new; differences only where a decision allows (AO-D7, AO-D13 refusals in locked periods) |
| T-8 | Tenant isolation and authz enforced | existing tenant NCs on the AO-1 database, including the lock-extension, private-note and O3 tables (authorization by the row's own `tenantId` after the parent is deleted) |
| T-9 | Backup / restore preserves old and new structures | pg_dump custom + plain SQL → restore into a fresh cluster → catalog + data comparison identical (§11.2), orphan identity identical. Owner/ACL not compared (tier U). |
| T-10 | No production service contacted | egress-denied runner (existing NC sandbox), synthetic SMTP/storage stubs, assertion that no non-loopback connection was opened |
| T-11 | Concurrency of G1–G4 and payroll locks | two-transaction interleaving tests per relationship class and lock scope |
| T-12 | Gate negative controls | §11.5, every NC must fail the gate |
| T-13 | **Rollback confidentiality of private notes** | new app creates private notes with attachments, reminders, notifications, outbox rows and audit entries → old image: (1) `GET /profile-notes` as the same-tenant non-author, another tenant's user, and an unauthenticated caller: no private note; (2) every attachment key and URL form fetched through the public bucket URL and the old `/uploads` static route: 403/404; (3) old notification list, audit-log list and audit CSV export, report runs and outbox sends contain no private text or name; (4) a mixed-version run (old and new instances on the same database) gives the same results |
| T-14 | **Payroll fence** (if AO-D13) | for every legacy path of §9.8: a write into an extension-locked month is refused and leaves no change; the same write into an unlocked month succeeds unchanged; with zero extension locks the full old-app suite gives byte-identical results with and without the fence; TRUNCATE refused while a lock exists; orphan record without a stamp refused when a TENANT lock exists for the month; NULL date refused when a lock could apply; legacy lock rows and constraints byte-identical throughout |
| T-15 | **Fence concurrency and mixed versions** | lock creation (new app, exclusive key) interleaved with an old-app write, both orders, injected pauses: the write either commits before the lock or is refused; no deadlock over 1,000 randomized interleavings; old and new instances writing concurrently |
| T-16 | **Legacy start-up replay** | start the `1a0280f` image against the AO-1 database seeded with new-application data in every new table (and the fence if approved): catalog and data fingerprints identical before and after, apart from the documented no-ops; positive control: a synthetic applicant document matching the S-9 predicate **is** deleted (proves the predicate) and the new application refuses to create such a row; S-6 back-fill inserts 0 rows |
| T-17 | **Outbox under mixed versions and rollback** | old and new workers draining one outbox: no double send; rows claimed by the new worker at a switch are accounted for; deferred e-mails are never sent early by the old worker (AO-D15 (b)); no private content in any row; event keys ⊆ the legacy registry ∪ the allowlist |
| T-18 | **O3 relationships** | each legacy hard delete of a parent (user, employee, applicant, document type, job ad, job type) with dependent new rows succeeds; the new rows remain with an unchanged reference and snapshot; the new app renders them; G1 under `FOR KEY SHARE` vs the old app's `DELETE` interleaving; no FK error anywhere |
| T-19 | **Termination link** | end-contract creates a link; old-app document delete leaves the link with its snapshot; no `employment_contracts` row changes (row hash); the types `uuid`/`text` are unchanged |
| T-20 | **Migration history** | `_prisma_migrations` byte-identical after every AO release and after a failed one; `release_migration_history` rows exact; the 13 historical migration files unchanged |
| T-21 | **Failed concurrent index** | forced failure → `INVALID` index → recovery drops only that index and retries; a pre-existing index is never touched (AO-NC-43) |

---

## 15. Correction matrix (revision 1)

| # | Original proposal (`6cf2ef6`) | Identified risk | Corrected design | Effect on legacy data | Effect on legacy behaviour | Required tests | Remaining limitations | PO decisions still required |
|---|---|---|---|---|---|---|---|---|
| C-1 | `profile_notes."isPrivate"` nullable flag (§4.2) | The old app lists every note with attachment URLs to any caller who reaches the profile, and can edit or soft-delete it (L-1, L-2). Uploads are `public-read`; the local `/uploads` tree is served unauthenticated (L-3). Private notes would be disclosed on rollback. | Flag withdrawn. Private notes, attachments and events in new tables (§4.5). Private object ACL, separate key prefix, local root outside `./uploads`. Generic text in `notifications`/outbox. Text-free `audit_logs`. Search/export exclusion. Reminders via `privateNoteId`. | None: no existing row is touched. Historical notes stay public as they are. | None: the old app keeps its behaviour for `profile_notes` and never sees private notes. | T-13, AO-NC-45, T-8 | Backups contain private notes (as they contain everything today; platform-admin only). The old app already exposes private **stage** notes in one view (L-4, pre-existing). | AO-D14 |
| C-2 | Operational freeze for extension locks on rollback (§9.6) | The old app reads only legacy locks (partially, failing open) and checks none for finance (L-6, L-8); rolling deployments overlap; several non-API writers exist (L-9, L-11, L-14). A freeze is not enforced. | F1 database write fence: new refuse-only function and triggers on 5 payroll tables, consulting only the new lock table, fail-closed, shared advisory keys (§9.7–§9.8). F2 compat build as a supplement; F3 mirroring excluded; F5 privileges excluded. | None: refuse-only; legacy lock rows and constraints unchanged. | Writes into **extension-locked** periods are refused (HTTP 500/400 in the old app); everything else identical. The CLEAN in-app restore is refused while locks exist. | T-14, T-15, T-16, AO-NC-24/25 | Owners/superusers can disable triggers (DATA_ONLY restore, direct SQL); a FULL restore replaces the database. | **AO-D13** (policy exception), AO-D18 |
| C-3 | O2 for the 16 new→existing FKs (§4.4) | O2's CASCADE/SET NULL deletes or rewrites new history on legacy deletes; RESTRICT refuses legacy deletes (users, employees, applicants, document types, job ads, job types are hard-deleted at `1a0280f`). | Individual reassessment: 4 FKs kept (3 × `tenants`, `profile_notes`: never hard-deleted, RESTRICT); 12 under O3 with G1 `FOR KEY SHARE`, row-owned tenant authorization, immutable references, snapshots, dangling-by-design reads (§4.4). | None. | Legacy hard deletes behave exactly as before. | T-3, T-18, T-11, AO-NC-46 | No DB protection against direct-SQL orphans; snapshots are copies taken at creation. | AO-D3, AO-D5, AO-D16 |
| C-4 | `appointment_events → appointments` RESTRICT combined with O2 CASCADE on persons (§4.4) | The chain makes every legacy employee/applicant delete with an appointment **fail**, or (with CASCADE on events) **erases** appointment history. | O3 on `appointments.employeeId`/`applicantId` breaks the chain; `appointment_events` RESTRICT kept (no app deletes appointments) (§4.4.2). | None. | Legacy person deletes succeed as before. | T-18 | as C-3 | AO-D5 |
| C-5 | `employment_contracts."terminationDocumentId"` + UNIQUE + FK `SET NULL`/`ON UPDATE CASCADE` + CHECK on existing `documentId` (§4.3, AO-D8) | A legacy document delete would **update** contract rows and erase the link; the CHECK is a mixed constraint that can refuse legacy updates. | New table `employment_contract_termination_links` (`contractId uuid` ↔ `employment_contracts.id uuid`; `documentId text`, O3; partial uniques; snapshot); rule enforced in the end-contract transaction (§4.6). | None: nothing is added to `employment_contracts`. | None. | T-19, AO-NC-38 | A later legacy change of `documentId` to the termination document is detected on read, not refused. | AO-D8 (approve the design) |
| C-6 | §0.2/§11/AO-D1 assumed ownership and grants could be captured from the restored backup | `direct-export.mjs` uses `--no-owner --no-privileges` (and restore `--no-owner --no-acl`); local ownership/ACL is an artifact. | Evidence tiers S/R/U (§0.7); owners, ACLs, default privileges and roles marked **UNVERIFIED**; the gate compares them only relatively and refuses privilege statements; confirmation only under a separate DB-07 authorization. | None. | None. | T-9 (no owner/ACL comparison), §11.10 | Ownership of new objects and app-role access in production stay unverified until AO-D1 (b). | AO-D1 |
| C-7 | §12: "`employment_contracts.id`/`employeeId` uuid typing" | Wrong: only `id` is uuid; `employeeId` is **text** in production. | §2, §7.3, §12 corrected: `id` `String @db.Uuid`, `employeeId` `String` (text); both preserved exactly. | None. | None. | AO-NC-10, T-19 | — | — |
| C-8 | §9.3 rule 3: legacy global lock "locks every tenant", contradicting AO-D9 | Misstated the approved BD-41-B rule. | §9.3 rewritten from `payroll-lock.enforcement.ts`: legacy global locks apply to **historical orphan records only**; fail closed; platform-only management. | None. | None. | T-11, existing BD-41-B suites | — | AO-D9 (confirm) |
| C-9 | AO-D2 (a): new rows in `_prisma_migrations` | Mixes histories; invites `prisma migrate deploy` of the 14 pending directories. | AO-D2 (b): independent `release_migration_history`; AO files outside `prisma/migrations`; `_prisma_migrations` and the historical files byte-identical; no `migrate deploy` on production (§5.1). | None. | None. | T-20, AO-NC-40 | `migrate status` on production keeps reporting 14 pending (documented). | AO-D2 |
| C-10 | AO-D4 (a): vehicle events as `COMPLIANCE` + `eventCode` | Old consumers (filters, counters, preferences, digests, e-mail worker) would treat them as compliance events; semantic compatibility cannot be shown. | AO-D4 (b): new table `vehicle_notifications`, merged by the new app (§12). | None. | None: vehicle notifications still cannot be stored by the old app (as today, L-13). | T-3, T-5 | Two sources in the notification centre (merged pagination). | AO-D4 |
| C-11 | Gate: md5 data fingerprint; owner/ACL in absolute comparison; generic NC list | Ambiguous row text; no identity-level orphan check; no microsecond-set check; no auto-population assertion; no mixed-index rule; no legacy start-up assessment; no concurrent-index recovery; no evidence tiers. | §11 strengthened: SHA-256 with length-prefixed, NULL-marked framing and per-row hashes; microsecond set; NULL assertion for new columns; orphan identity; mixed-index and reserved-name rules; outbox review; 46 negative controls; legacy start-up replay; §11.9 recovery; tiers. | None. | None. | T-2, T-12, T-16, T-21 | Tier-U items remain unverified by design. | — |
| C-12 | Outbox `(status, "notBefore")` index and deferral columns (§4.3) | Mixed index; the old worker ignores `notBefore` and would send deferred e-mails early after a rollback or during overlap. | Mixed index refused; AO-D15 (b) staging table `notification_email_deferrals`; outbox gets only `claimToken`, `claimedAt`, `documentId`, `eventClass` (§4.7). | None. | The old worker behaves as today; staged e-mails wait during a rollback. | T-17, AO-NC-37 | Recovery of rows left in `SENDING` by the new worker at a switch to be verified (AO-1B). | AO-D15 |
| C-13 | (not assessed) the old application's start-up DDL/DML | It runs on every start and contains a destructive DELETE (S-9), an INSERT back-fill (S-6), seeds and name-based drops. | §11.8 assessment; reserved names; AO-1D rules for S-6 and S-9; T-16 replay. | None from AO-1. The legacy start-up's own behaviour is pre-existing. | Unchanged. | T-16, AO-NC-42 | S-9 depends on the new application's validation rule. | AO-D17 |
| C-14 | (implicit) rolling deployment treated as normal | Old and new instances overlap: a rollback-equivalent state. | Every design (notes, locks, outbox) evaluated for overlap; deployment-mode decision. | None. | None. | T-13 (4), T-15, T-17 | — | AO-D18 |
