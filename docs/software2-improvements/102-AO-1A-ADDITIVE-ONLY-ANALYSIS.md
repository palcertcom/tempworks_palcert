# 102 — Phase AO-1A: additive-only release path, analysis and design

| | |
|---|---|
| Status | **Analysis and design only (phase AO-1A), revision 2. For review.** Nothing has been implemented. No application code, migration, Prisma schema, release tool or test was changed by this revision. Phases AO-1B and later are **not authorized**. |
| Revision 2 (2026-12-16) | Applies the product owner's decisions on AO-D1 … AO-D18 (final status §13.2) after the independent review of revision 1 (`7ba6f53`). Main changes: **AO-D13 rejected** (no trigger, rule, policy or other interception mechanism on any pre-existing table; the payroll write fence F1 is now a rejected historical alternative, §9.9); **no database FK touching a pre-existing table** (an FK installs internal triggers on both tables, §0.8, rule R-FK-1, §4.3); the **protected compatibility rollback build (CRB)** is the rollback architecture (§16); **extension payroll locks stay disabled** until their activation preconditions hold (§9.7, §16.8); corrected payroll concurrency protocol (§9.8); tenant concurrency and write-point authorization (§17); complete object and relationship inventory (`102A` E, F); legacy start-up safety (§11.8); updated gate and 66 negative controls (§11.5); revised phases (§14). Every change is listed in the **revision 2 correction matrix, §18**. The revision 1 matrix (§15) is kept as history. |
| Revision 1 (2026-12-16) | Corrected the original AO-1A report (commit `6cf2ef6`); correction matrix §15. |
| Policy | `101` (DB-01 … DB-07), binding since 2026-12-16, unchanged. Revision 2 adds the policy clarifications of `101` §3.1 (no trigger exception; FK rule). |
| Replaces | R1 (`99`) as the release path. **R1 is NOT APPROVED.** A-1 … A-13 are **NOT APPROVED** as a migration package. The 14 pending `saas_*` migrations are **not** an approved AO-1 package. R1's implementation, spec and evidence stay in the repository for traceability only. |
| Baseline reviewed | RC `ff368fc3991983db1a12d9faf2803ce1fb677dd3`; AO-1A original `6cf2ef6`, revision 1 `7ba6f53`; branch `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged). Legacy behaviour is read from the running production revision **`1a0280f`** (`git show`, read-only). |
| Generated tables | `102A`: the 65 column changes, every affected constraint and index, all new structures, all 295 statements of the 14 pending migrations; revision 2 adds **E** (complete proposed object inventory) and **F** (final relationship inventory with the reconciliation against the migration SQL). |
| Evidence | `evidence/ao-1a/`: analysis tools, catalogs, the per-statement execution record, the Prisma diff; `evidence/ao-1a/rev2/`: the revision-2 PostgreSQL experiments (§0.8). |
| Summary report | `103` (revision 2 report, 19 items). |

**Not done, by instruction.**
- No connection to production. No production credential was requested or used, and no production data was accessed.
- The restored production copy was not read or modified.
- R1 was not executed.
- None of the 14 migrations was executed against the restored production copy. They were executed **only** on a synthetic, production-shaped throwaway database (§0.2).
- No deployment. PR #1 was not merged.
- No historical migration file was changed. No application source, Prisma schema, migration or release tool was changed.
- Revision 2 changed documentation only, plus the `102A` generator (`evidence/ao-1a/tools/generate_appendix.py`) and its data module (`ao_rev2_inventory.py`), and added the experiment records in `evidence/ao-1a/rev2/`. The experiments ran on throwaway local PostgreSQL 18.3 and 16.15 clusters with synthetic tables only. The compatibility rollback build was **not** implemented. The only code-related change of the same review round is the separately committed dependency fix (`semver`, Task A, `103` §17).

## Contents

0. Method and evidence (0.6 legacy facts at `1a0280f`, 0.7 evidence tiers, 0.8 revision 2 facts)
1. Old-versus-new comparison
2. The 65 existing column changes
3. Existing constraints and indexes affected
4. Genuinely new columns and tables (4.3 rule R-FK-1, 4.4 relationships, 4.5 private notes and stage notes, 4.6 termination link, 4.7 e-mail deferral, 4.8 object inventory)
5. Classification of the 14 pending migrations
6. Alternatives for every prohibited modification
7. Prisma compatibility strategy
8. Historical orphans: handling strategy and FK-dependent guarantees
9. Attendance payroll-lock redesign, activation gating and the corrected concurrency protocol (9.9 rejected alternative F1)
10. Exact data preservation strategy
11. Compatibility gate design (11.5 negative controls, 11.8 legacy start-up safety, 11.11 test status)
12. Features that need application changes
13. Risks, limitations and decisions (AO-D1 … AO-D18 final status; open decisions AO-D19 … AO-D24)
14. Phases and test plan (revised)
15. Correction matrix (revision 1, historical)
16. Protected compatibility rollback build (CRB) and deployment protection
17. Tenant ownership concurrency and write-point authorization
18. Correction matrix (revision 2)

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

### 0.8 Revision 2 facts (tier S experiments and read-only research)

**0.8.1 A foreign key installs triggers on both tables.** `evidence/ao-1a/rev2/fk-internal-triggers.sql`, run on PostgreSQL 18.3 and 16.15 (`fk-internal-triggers-result.txt`): adding `appointments.tenantId → tenants` and `financial_records.batchId → financial_batches` creates internal (`tgisinternal`) triggers

| FK | On the referenced (parent) table | On the referencing (child) table |
|---|---|---|
| `appointments.tenantId → tenants` | `RI_FKey_restrict_del`, `RI_FKey_restrict_upd` on **`tenants`** (pre-existing) | `RI_FKey_check_ins`, `RI_FKey_check_upd` on `appointments` (new) |
| `financial_records.batchId → financial_batches` | `RI_FKey_restrict_del`, `RI_FKey_restrict_upd` on `financial_batches` (new) | `RI_FKey_check_ins`, `RI_FKey_check_upd` on **`financial_records`** (pre-existing; one of the tables AO-D13 names) |

Consequences:
- Every FK whose parent **or** child is a pre-existing table adds triggers to that pre-existing table. They intercept its `DELETE`/`UPDATE` (parent side) or `INSERT`/`UPDATE` (child side) and can refuse a statement that succeeds today.
- AO-D13 rejects "triggers, rules, policies or other database interception mechanisms on existing tables". Revision 2 therefore allows **no** foreign key that touches a pre-existing table: rule **R-FK-1** (§4.3). This removes the 4 FKs revision 1 kept, the FK `financial_records.batchId` that revision 1 wrongly counted as new → new, and the 3 FKs revision 1 designed to existing tables (`102A` F.2). Whether AO-D13 was meant to cover FK internal triggers is recorded as open decision AO-D19 (§13.3); the design takes the stricter reading.
- The gate compares the complete `pg_trigger` set of every pre-existing table, **internal triggers included** (§11.4).

**0.8.2 Session visibility and an advisory-lock liveness probe.** `evidence/ao-1a/rev2/session-visibility-and-epoch-probe-result.txt` (PostgreSQL 18.3 and 16.15; non-superuser roles):
- A non-superuser sees the `usename` and `application_name` of **every** session in `pg_stat_activity`; `state`, `query` and client details only for sessions of its own role.
- While one session holds `pg_advisory_lock_shared(hashtextextended('tw:release-epoch:<e>', 0))`, `pg_try_advisory_lock(<same key>)` from another session returns **false**; once the holder's session ends it returns **true**. A session-level advisory lock therefore proves that at least one live process of epoch `<e>` exists, without any table write. This is the basis of the instance-liveness check in §16.5.

**0.8.3 Hosting (read-only research; the provider was not contacted).** From the repository's deployment documents (`docs/APP_PLATFORM_DEPLOYMENT.md`, `95`, `96`, `97`, `deploy/app-platform/testdata/`):

| # | Fact | Consequence |
|---|---|---|
| H-1 | DigitalOcean App Platform. The backend is one service component (`instance_count: 2`), built **from GitHub source** (Dockerfile), historically `deploy_on_push` from `main`; the RC procedure deploys a branch with `deploy_on_push: false`. No registry image (DOCR) and no image-digest pinning; only the base image is pinned by digest (`backend/Dockerfile:18`). | "Immutable approved image with exact digest" is **not** how the app is deployed today. It needs a change of the deployment model (AO-1F operations; §16.6). |
| H-2 | Deployments are triggered by the operator (control panel, often from a phone, or `doctl`). There is no CI deployment. The platform's one-click rollback was observed as "unavailable" (`95` F-95-08). No health/version endpoint is published. | Who can deploy what is governed by DigitalOcean team permissions and GitHub branch permissions: **operational**, not enforceable by the application. |
| H-3 | All background work runs **in-process on every instance**: notification scheduler (6 h) and note-reminder tick (60 s), e-mail worker (60 s, `SKIP LOCKED` + lease), document digest cron and due-run check, compliance cron (off by default), contract-status sweep (also at boot), birthday cron, storage purge (every 10 min), backup schedule (off unless `BACKUP_SCHEDULE_CRON`), backup staleness, backup stale reconcile (120 s). There are no worker components. | "Old workers stopped" = "old instances stopped". A stray instance brings all of its jobs. |
| H-4 | No read-only or maintenance switch in the application. `TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS` blocks permanent deletion and cleanup only. App Platform maintenance mode keeps instances and jobs running; archiving the app stops everything. | A "write-closed" state must be built into the approved builds (§16.4). |
| H-5 | Managed PostgreSQL 18, database `defaultdb`, direct connection (port 25060), **no PgBouncer**; application pool max 5; connection limit 22. The application role is not known (only `doadmin` was visible in the read-only assessment). | Session-level advisory locks work (no transaction pooling). The role question stays UNVERIFIED (AO-D1). |
| H-6 | Spaces bucket `tempworks-uploads`, objects `public-read` at `1a0280f`. | Private attachments need a separate, private location (§4.5). |

**0.8.4 Legacy facts added in revision 2 (`1a0280f`, read-only).**

| # | Fact | Where (`backend/`) |
|---|---|---|
| L-15 | `docker-entrypoint.sh:14-30` runs `prisma migrate deploy` before start. The image contains 13 migration directories (= the 13 production rows) and 28 loose `.sql` files that Prisma ignores. On the production database this is a no-op; AO-1 never writes `_prisma_migrations` (AO-D2 (b)), so it stays a no-op. | `docker-entrypoint.sh` |
| L-16 | Candidate stage notes are read by `GET /workflows/candidate/:candidateId/assignments` (`getCandidateAssignments`, no `isPrivate` filter, no tenant scope), `GET /workflows/:id/board` (filters `isPrivate: false`) and `GET /workflows/stages/:stageId/details` (no `isPrivate` and no `deletedAt` filter). `addNote` writes them; `deleteNote` deletes without an author check. The legacy conversion does not copy stage notes. | `src/pipeline/pipeline.service.ts:993-1027`, `:1251`, `:1651-1696`, `:1538`, `:1547` |
| L-17 | Attendance: upsert cannot move a record; the PATCH DTO has no employee or date; delete is hard; `resetEmployeeMonth` is a `deleteMany`. `PATCH /documents/:id` can rewrite `entityType`, `entityId`, `tenantId`, `deletedAt` of any document (SEC-02), including attendance supporting documents. Finance `PATCH` can change `transactionDate` (cross-month); `updateStatus` changes `deductionDate`. Conversion re-points financial records with `updateMany` (APPLICANT → EMPLOYEE; `tenantId` unchanged). An employee hard delete cascades `attendance_records`. | `src/attendance/*`, `src/documents/*`, `src/finance/*`, `src/applicants/applicants.service.ts:1660` |
| L-18 | `src/version-watcher.service.ts:27-58` notifies **all users** and upserts a `system_settings` row when it sees a new version at start. | start-up write |
| L-19 | Open security defects of the legacy application (`04`): SEC-01 (login tenant injection, Critical), SEC-02 (document PATCH mass assignment, Critical), SEC-03 … SEC-11 (High), SEC-16 (public storage), SEC-19 (notes without permission), SEC-22 (attendance overflow-date lock bypass), and others. The RC closes or reduces them. | `04` §3 |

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
- **Result (revision 2, AO-D15 (b) approved):** **20 new nullable columns without defaults on 6 existing tables** (`102A` E.2). Every one is NULL for every pre-existing row after the migration. The gate asserts this (§11.4). None of them carries a database FK (R-FK-1).

### 4.3 New constraints, indexes and foreign keys that touch existing tables (revision 2)

**Rule (revision 1, kept):** a constraint or index on an existing table may reference **new columns only**. It must evaluate to TRUE or NULL when every new column is NULL, so every write of the old application (which never sets the new columns) is accepted unchanged. An index or constraint that also references a pre-existing column is a **mixed** object and is refused; none is proposed. The two R1 indexes on pre-existing columns (`financial_records_tenantId_transactionDate_idx`, `idx_documents_created`) are rejected R1 items (`102A` B.3), not AO objects.

**Foreign-key rules (revision 2).** A foreign key adds internal triggers to both tables (§0.8.1); AO-D13 allows no interception mechanism on a pre-existing table.
- **R-FK-1.** A database FK is allowed **only between two new tables**, with `ON DELETE RESTRICT ON UPDATE RESTRICT`. No FK has a pre-existing table as parent or child: no FK from a new table to an existing table, and no FK on a new column of an existing table.
- **R-FK-2.** Every other reference is application-enforced (**O3**, §4.4.3 and §17), listed with its tenant source, concurrency protection and tests in `102A` F.
- **R-FK-3.** Pre-existing foreign keys stay exactly as in production (`102A` B.1/B.2); none is added, removed or changed.

| Constraint / index / FK | Columns involved | Verdict (revision 2) |
|---|---|---|
| `documents_notification_mute_chk` | new columns only | permitted; NULL-tolerant (legacy inserts pass) |
| `document_types_expiry_reminder_days_chk` | new column only | permitted; NULL-tolerant |
| `notification_email_outbox_deferral_chk` | new columns `notBefore`, `deferredReason` | **not created** (AO-D15 (b), columns withdrawn) |
| `profile_notes_original_owner_chk`, `profile_notes_stage_source_chk`, `profile_notes_source_type_chk` | new columns only | permitted, with the NULL-tolerant rewrite of §4.2; any `isPrivate` reference removed |
| `employment_contracts_termination_not_contract_doc_chk` | new `terminationDocumentId` **and existing `documentId`** | **withdrawn** (mixed constraint; §4.6) |
| UNIQUE `employment_contracts_terminationDocumentId_key` | new column | **withdrawn** with the column (§4.6) |
| UNIQUE `profile_notes_sourceStageNoteId_key` | new column only | permitted (all NULL historically; NULLs are distinct) |
| FK `employment_contracts.terminationDocumentId → documents` | new column → existing table | **withdrawn** (§4.6) |
| FK `financial_records.batchId → financial_batches` | new column of an **existing** table → new table | **not created (revision 2)**. Revision 1 permitted it as "new → new"; that was wrong: the child table `financial_records` is pre-existing and would receive `RI_FKey_check_ins`/`_upd` triggers (§0.8.1). O3 (`102A` F). |
| indexes on new columns of existing tables (`documents`, `profile_notes` ×3, `financial_records`) | new columns only | permitted. `CREATE INDEX CONCURRENTLY` with the recovery procedure of §11.9 (AO-D11). |
| index `notification_email_outbox (status, "notBefore")` | existing `status` + new `notBefore` | **mixed index → refused**; not needed under AO-D15 (b) |

The complete list of new constraints and indexes on existing tables, generated from `expected-schema.json` against the production-shaped catalog, is `102A` E.3: 16 objects, of which **10 are allowed** (5 CHECKs and 5 indexes, all on new columns only) and 6 are not created (2 FKs, 2 mixed objects, 2 withdrawn with their columns).

### 4.4 References from new structures to existing tables (revision 2: all O3)

**Revision 2.** Under R-FK-1 none of the 16 relationships keeps a database FK: the 4 FKs revision 1 kept would install `RI_FKey_restrict_del`/`_upd` triggers on `tenants` and `profile_notes` (§0.8.1). They become O3 like the other 12, with the same protections (§4.4.3, §17). The revision-1 assessment below is kept because its finding still holds for the O3 relationships: a database FK would either refuse a permitted legacy operation or remove history. AO-D5 (O3 preferred, O2 rejected, no blanket FK approval) is satisfied: **no** FK to an existing table is proposed. The final per-relationship matrix with all 17 required attributes, for all 94 references of the revision-2 design, is `102A` F.

**The O2 proposal of the original report is withdrawn** (not approved). Revision 1 assessed each of the 16 foreign keys individually against two questions:
1. Does the old application (`1a0280f`), or the RC, ever hard-delete the parent row? (L-10, `102A` B.1)
2. If so, does the FK either **refuse** a previously permitted legacy operation (RESTRICT) or **remove or modify** history (CASCADE, SET NULL)?

Revision 1 kept an FK only if its action is RESTRICT and neither revision ever hard-deletes the parent. Revision 2 removes even those (R-FK-1): the column "Decision" below shows revision 1 → revision 2.

#### 4.4.1 The 16 relationships

| # | FK (new → existing) | Null? | Dev ON DELETE | Parent hard-deleted at `1a0280f`? | At RC? | What a DB FK would do to the old app | Decision |
|---|---|---|---|---|---|---|---|
| 1 | `appointments.tenantId → tenants` | NOT NULL | RESTRICT | **never** (no tenant delete path; the cleanup keeps tenants) | never | nothing to the old app; but internal triggers on the existing parent (§0.8.1) | keep FK → **O3** (R-FK-1) |
| 2 | `appointments.employeeId → employees` | NULL | RESTRICT | yes: recycle-bin hard delete (`hard-delete.service.ts:160`), database cleanup (`:158`) | yes | refuses the employee hard delete (HTTP 500 in the old app) | **O3** |
| 3 | `appointments.applicantId → applicants` | NULL | RESTRICT | yes (`:117`, cleanup `:167`) | yes | refuses the applicant hard delete | **O3** |
| 4 | `appointments.createdById → users` | NOT NULL | RESTRICT | yes (`:193`, cleanup `:179`) | yes | refuses the user hard delete | **O3** |
| 5 | `appointments.responsibleUserId → users` | NOT NULL | RESTRICT | yes | yes | same | **O3** |
| 6 | `profile_note_reminders.tenantId → tenants` | NOT NULL | RESTRICT | never | never | nothing to the old app; but internal triggers on the existing parent (§0.8.1) | keep FK → **O3** (R-FK-1) |
| 7 | `profile_note_reminders.noteId → profile_notes` | NOT NULL → **NULL** (rev. 1: XOR with `privateNoteId`, §4.5) | RESTRICT | **never** (soft delete only, L-2; the cleanup does not touch notes) | never | nothing to the old app; but internal triggers on the existing parent (§0.8.1) | keep FK → **O3** (R-FK-1) |
| 8 | `profile_note_reminders.assigneeId → users` | NOT NULL | RESTRICT | yes | yes | refuses the user hard delete | **O3** |
| 9 | `profile_note_reminders.createdById → users` | NOT NULL | RESTRICT | yes | yes | same | **O3** |
| 10 | `financial_batches.tenantId → tenants` | NOT NULL | RESTRICT | never | never | nothing to the old app; but internal triggers on the existing parent (§0.8.1) | keep FK → **O3** (R-FK-1) |
| 11 | `financial_batches.actorId → users` | NOT NULL | RESTRICT | yes | yes | refuses the user hard delete | **O3** |
| 12 | `document_procurements.documentTypeId → document_types` | NOT NULL | RESTRICT | yes (`:263`, after deleting the type's documents) | yes | refuses the document-type hard delete | **O3** |
| 13 | `document_requirement_refs.documentTypeId → document_types` | NULL | RESTRICT | yes | yes | same | **O3** (resolution `TYPE_DELETED` already exists in the model) |
| 14 | `document_requirement_refs.jobAdId → job_ads` | NULL | CASCADE | yes (`:279`, cleanup `:170`) | yes | **deletes** new configuration rows as a side effect of a legacy delete | **O3** |
| 15 | `document_requirement_refs.jobTypeId → job_types` | NULL | CASCADE | yes (`:305`) | yes | same | **O3** |
| 16 | `document_requirement_refs.stageTemplateId → stage_templates` | NULL | CASCADE | never | never | nothing today, but CASCADE removes rows if any later version deletes a template | **O3** (CASCADE can lose history; rule above) |

Result (revision 2): **0 FKs to existing tables; all 16 relationships under O3.** Revision 1 kept 4 (three to `tenants`, one to `profile_notes`); `102A` C.2 still shows the revision-1 disposition for history, `102A` F the final one.

**FKs between new tables** (R-FK-1, `ON DELETE RESTRICT ON UPDATE RESTRICT`), exactly 10 (`102A` F.4): `appointment_events.appointmentId → appointments`; `profile_note_reminder_events.reminderId → profile_note_reminders`; `notification_digest_items.ledgerId → notification_dedup_ledger` and `.runId → notification_digest_runs` (revision 1 named the ledger parent wrongly as `notification_subject_ledger`; the migration SQL references `notification_dedup_ledger`); `profile_note_reminders.privateNoteId → private_profile_notes`; `private_profile_note_attachments.noteId` and `private_profile_note_events.noteId → private_profile_notes`; `attendance_period_lock_events.lockId → attendance_period_locks`; `release_control_events.epoch` and `application_instances.epoch → release_compatibility_epochs`. No application hard-deletes a parent of these (`0` delete call sites at the RC; the old application and the CRB have no model for them). AO-1D adds a static check that keeps this true. `financial_records.batchId → financial_batches`, listed here by revision 1, is **not** new → new (§4.3).

#### 4.4.2 The dependency chain employees/applicants → appointments → appointment_events

The original O2 proposal made `appointments.employeeId` / `applicantId` `ON DELETE CASCADE`, while `appointment_events.appointmentId → appointments` is `ON DELETE RESTRICT`. On the old application's hard delete of an employee or applicant (System Admin recycle-bin delete or database cleanup):

| Design | What happens | Verdict |
|---|---|---|
| O1 (RESTRICT on `employeeId`) | The employee delete is refused whenever the person has an appointment. The old app answers HTTP 500. | breaks a previously permitted legacy operation |
| O2 (CASCADE on `employeeId`, RESTRICT on events) | The cascade reaches `appointments`, whose rows are referenced by `appointment_events` with RESTRICT. Every appointment has at least its creation event, so **the whole delete transaction fails**. | breaks the legacy operation, silently from the operator's view (500) |
| O2 with CASCADE on events | The delete succeeds but **erases the appointments and their entire event history**. | loses historical information |
| **O3** (no FK from `appointments` to `employees`/`applicants`) | The legacy delete succeeds exactly as before. `appointments` and `appointment_events` are untouched; the appointment keeps its immutable `employeeId`/`applicantId` and its subject snapshot. The new application shows "person deleted" with the snapshot. | **no history lost, no legacy operation broken** |

`appointment_events → appointments` keeps RESTRICT (both tables new): with O3 nothing cascades into `appointments`, and no application hard-deletes appointments.

#### 4.4.3 O3 design: application-level integrity

For each O3 relationship (all references to existing tables; `102A` F lists 84):

| Concern | Design |
|---|---|
| **Existence and ownership at write (G1, revised in revision 2)** | In the writing transaction, by the protocol of §17: lock the parent **and its ownership chain** (`FOR SHARE`, not `FOR KEY SHARE`), take the tenant authorization key, then **re-read** the authoritative owner tenant and the caller's authorization and compare. A missing parent, a changed owner or a revoked permission refuses the write (404/409/403). One helper per relationship class. A static check fails the build if any Prisma write path of the child skips it (pattern of the existing `@tenant-reviewed` lint). |
| **Tenant authorization** | The new row carries its own `tenantId NOT NULL` (O3 to `tenants`, no FK). At write, the parent's authoritative tenant at the **write point** (§17.2) must equal the row's `tenantId`, and the caller must be authorized for that tenant at that point. At read, authorization uses the **row's own** `tenantId`, never the possibly deleted parent. Tenant isolation therefore does not depend on the parent's existence. Parent existence alone never authorizes anything. |
| **Concurrency (revised)** | `FOR KEY SHARE` only blocks a `DELETE` or a key change of the parent; it does **not** block a concurrent non-key update such as a tenant or agency reassignment, an employee transfer or a soft delete. Revision 2 locks `FOR SHARE` and revalidates (§17.3). A delete or reassignment that commits first makes the revalidation fail; one that comes later waits for the write's commit. |
| **Immutable historical reference** | The reference column is written once at creation and never updated. AO-1D adds a static check: no update DTO or Prisma `update` data contains these fields. No trigger is used, not even on new tables (AO-D13 forbids interception mechanisms on existing tables; revision 2 also proposes none on new tables). |
| **Snapshot (AO-D16, revision 2)** | Only the fields justified in §4.4.4, stored in new columns of the new table at creation. No names of persons, no e-mail addresses, no actor snapshots. |
| **Parent deleted later** | A permitted hard delete of the parent (old application, or a new-application path that allows it) leaves the reference **dangling by design**. Reads use LEFT JOIN, render "deleted" plus the snapshot, and never dereference a missing parent (the F-6 deref check covers the new tables). Nothing is cascaded or cleared. |
| **New application's own parent deletes** | The RC's F-2 protections refuse hard deletes of persons with history (409). For users, document types and job ads, the new application keeps dependants as they are (dangling plus snapshot) instead of cascading. |
| **Detection** | The read-only integrity report (§8.5) counts dangling references per relationship. Nothing is auto-fixed (DB-05). |

#### 4.4.4 Snapshot fields (AO-D16: minimum, field by field)

| Snapshot column | Table | Content | Why it is needed | Why it is the minimum | PII | Authorization to read | Retention |
|---|---|---|---|---|---|---|---|
| `subjectRefSnapshot` | `appointments` | the person's business reference number (employee number or applicant reference) at creation; **no name** | an appointment of a person who was later hard-deleted by the legacy app must still be identifiable for the audit of the appointment history | a reference number identifies the record in archives without duplicating the name, date of birth or contact data | indirect identifier only | same as the appointment (row `tenantId`, appointments permission) | as the appointment; removed with it by a future erasure process (new table, never history of an existing table) |
| `documentTypeNameSnapshot` | `document_procurements`, `document_requirement_refs`, `employment_contract_termination_links` | the document type's name at creation | the legacy app hard-deletes document types (L-10); without the name a requirement or procurement becomes "unknown type" | a type name is configuration, not personal data | none | as the row | as the row |
| `documentSha256Snapshot`, `documentCreatedAtSnapshot` | `employment_contract_termination_links` | hash and creation time of the termination document at linking; **no file name** (it can contain a person's name) | proves which document terminated the contract after a legacy hard delete of the document | a hash and a timestamp prove identity without content | none | as the link (contracts permission, tenant) | as the link |

Not snapshotted (decided): person names, e-mail addresses, actor or assignee names (`createdById`, `assigneeId`, `actorId` keep the id only; a deleted user shows as "deleted user"), stage names other than the existing `workflowStageName` of the RC design.

**Documented limitations of O3.**
- The database does not stop direct SQL from inserting an orphan reference (§8.5).
- A snapshot is a copy taken at creation; later renames are not reflected.
- Dangling references are expected after legal legacy deletes and are not an error.

### 4.5 Private profile notes and stage notes: rollback confidentiality (revisions 1 and 2)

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
| P4 technically prevent rollback | Not enforceable against the unmodified old image (§16.7). P2 makes it unnecessary for notes. | not needed |

#### 4.5.3 P2 design

New tables, all with constraints on themselves only:

```
private_profile_notes (NEW)
  id            text PK                       -- uuid
  tenantId      text NOT NULL                 -- O3 (rev. 2: no FK to tenants, R-FK-1); immutable
  ownerType     text NOT NULL CHECK (ownerType IN ('EMPLOYEE','APPLICANT','CANDIDATE'))
  ownerId       text NOT NULL                 -- O3, immutable (no snapshot, §4.4.4)
  authorId      text NOT NULL                 -- O3-actor, immutable
  visibility    text NOT NULL CHECK (visibility IN ('AUTHOR','AUTHOR_AND_TENANT_ADMINS'))
  text          text NOT NULL
  category, priority, status   text NULL       -- same value sets as profile notes, validated in the app
  sourceType    text NOT NULL CHECK (sourceType IN ('PROFILE','WORKFLOW_STAGE'))
  workflowProgressId, workflowStageId, workflowStageName, sourceStageNoteId  text NULL
  createdAt, updatedAt  timestamptz(6) NOT NULL
  deletedAt     timestamptz(6) NULL;  deletedById text NULL
  UNIQUE (id, tenantId)                       -- target of the composite FKs below
private_profile_note_attachments (NEW)
  id, noteId, tenantId, storageKey (never a URL), fileName, mimeType, size, sha256,
  createdAt, createdById, deletedAt, deletedById
  FOREIGN KEY (noteId, tenantId) → private_profile_notes (id, tenantId)  RESTRICT/RESTRICT (new → new)
private_profile_note_events (NEW, append-only; ids, action, actor, time — never text)
  id, noteId, tenantId, action, actorId, at, publishedProfileNoteId
  FOREIGN KEY (noteId, tenantId) → private_profile_notes (id, tenantId)  RESTRICT/RESTRICT (new → new)
```

`ownerType` is `text` with a CHECK on the new table, not the existing `ProfileNoteOwner` ENUM, so a later owner kind never requires an ENUM change (`CANDIDATE` and `APPLICANT` both reference `applicants`, as in the RC). Visibility reproduces the RC's note-access policy (author, plus tenant administrators where the policy allows). The composite foreign keys make a child row's tenant equal to its note's tenant **in the database** (both tables new, R-FK-1), so a cross-tenant attachment or event cannot be stored even by a faulty write path.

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
| Conversion (candidate → employee) | **Revision 2:** no migration-time or automatic copy. Historical stage notes are never modified, moved or duplicated by AO-1. Whether the user-initiated conversion copies them (private → `private_profile_notes`, public → `profile_notes`) or the new application shows them **by reference** from `candidate_stage_notes` is open decision AO-D21 (§13.3; recommended: by reference). New private stage notes are written to `private_profile_notes`, never to `candidate_stage_notes`. | Sees only public rows. |
| Browser caches and download links | Every response carrying private note content or an attachment is sent with `Cache-Control: no-store` and `Pragma: no-cache`; attachments are streamed after the check, or served through a presigned URL valid ≤ 60 s that is issued per request and never stored; `Content-Disposition: attachment`. The frontend keeps private notes in memory only (no `localStorage`, no service-worker cache) and drops them on logout and tenant switch. | No link to a private object exists anywhere it reads. |

**Existing notes (AO-D14, approved with conditions).** Privacy is fixed at creation. A pre-existing note cannot become private: that would require moving or modifying a historical row. Historical notes stay exactly as they are.

**Publication (AO-D14).** Publishing is an explicit operation, never implicit:
- allowed to the note's author, and to a tenant administrator where the note-access policy allows, after a confirmation dialog that shows exactly what becomes visible;
- in one transaction, under the §17 protocol for the owner: insert a **new** `profile_notes` row (the public record, `sourceType` set, `originalOwner*` NULL) and a `PUBLISH` event with `publishedProfileNoteId`; the private note itself is not changed or deleted;
- attachments are **not** published unless the user selects them; a selected attachment is copied into the regular note-attachment storage of the new application (private ACL, authorized streaming), never into a public location;
- no job, import, conversion or bulk path publishes; an attempt from any other path is refused (static check, T-13).

**Profile note reminders.** `profile_note_reminders` (new table) gets `privateNoteId`, with the composite FK `("privateNoteId", "tenantId") → private_profile_notes (id, "tenantId")` (RESTRICT/RESTRICT, new → new), and `noteId` becomes nullable (O3 to `profile_notes`, revision 2), with `CHECK (num_nonnulls("noteId", "privateNoteId") = 1)`.

**Historical private stage notes (`candidate_stage_notes.isPrivate = true`, revision 2).** The legacy application discloses them: `getCandidateAssignments` and the stage-details endpoint return every stage note, private ones included, without tenant scope; `deleteNote` has no author check (L-16). The rows stay exactly as they are (no rewrite, no move). Protection is in the readers:

| Reader | New application | CRB (§16.3, patch P-7) | Plain `1a0280f` |
|---|---|---|---|
| candidate assignments (`GET /workflows/candidate/:id/assignments`) | private notes only to their author (and admins per policy); tenant-scoped | same filter backported; tenant scope added | **discloses** (pre-existing defect) |
| stage details (`GET /workflows/stages/:id/details`) | same; `deletedAt IS NULL` | same | **discloses** |
| board (`GET /workflows/:id/board`) | `isPrivate = false` | unchanged (already filtered) | filtered |
| note delete | author (or admin per policy) | author check backported | any caller |
| search, reports, exports, notifications, e-mail, audit | never include stage-note text | none read stage notes | none read stage notes |

This is one more reason why the plain `1a0280f` image is not an approved rollback target (§16.1).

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
  contractId        uuid NOT NULL                 -- O3 (rev. 2: no FK, R-FK-1; uuid ↔ employment_contracts.id uuid)
  documentId        text NOT NULL                 -- O3: documents are hard-deleted by the old app
  tenantId          text NOT NULL                 -- O3 (rev. 2: no FK)
  linkedById        text NOT NULL                 -- O3-actor, immutable
  linkedAt          timestamptz(6) NOT NULL
  unlinkedAt        timestamptz(6) NULL; unlinkedById text NULL
  documentTypeNameSnapshot text NULL; documentSha256Snapshot text NULL; documentCreatedAtSnapshot timestamptz(6) NULL   -- §4.4.4
  UNIQUE (contractId) WHERE unlinkedAt IS NULL    -- one active termination document per contract
  UNIQUE (documentId) WHERE unlinkedAt IS NULL    -- a document terminates at most one contract
```

- The column types match the existing keys exactly: `contractId uuid` ↔ `employment_contracts.id uuid`; `documentId text` ↔ `documents.id text`. The link derives the employee from the contract (`employeeId text`); no employee column is duplicated.
- The rule "termination document ≠ contract document, same employee, same tenant" is enforced in the end-contract transaction:
  1. `SELECT … FROM employment_contracts … FOR UPDATE`;
  2. `SELECT … FROM documents … FOR SHARE` (revision 2, §17), and revalidation of the document's owner and tenant;
  3. compare `documentId`, the document's `entityType = 'EMPLOYEE'` and `entityId` = the contract's `employeeId`, and the tenant;
  4. insert the link.

  This replaces the CHECK and the unique index.
- **Revision 2:** revision 1 kept an FK `contractId → employment_contracts` and `tenantId → tenants`; both would add RI triggers to pre-existing tables (§0.8.1) and are removed. `contractId` is O3 under the §17 protocol: the end-contract transaction locks the contract `FOR UPDATE` (it changes its status anyway) and the employee `FOR SHARE`, then revalidates the tenant.
- **A legacy document delete** leaves the link row intact. The link shows "document deleted" with its type-name, hash and creation-time snapshot (no file name, §4.4.4). The termination fact is never lost, and no contract row is modified.
- **A later legacy update** of `employment_contracts.documentId` to the termination document's id is not refused (as before AO-1). The new application reports the inconsistency on read and never auto-fixes it.
- Relinking appends a new row; the old one is closed with `unlinkedAt` (append-only history).
- Removed from the plan: the new column, its UNIQUE index, the FK, and the CHECK on `employment_contracts`. **AO-D8 approved**: nothing is added to or modified in `employment_contracts`; `id uuid` and `employeeId text` are preserved. The RC's atomic end-contract (REV-058) is adapted in AO-1D.

### 4.7 `notification_email_outbox`: explicit review (revision 1)

**Production (tier S):**
- The table was created by the old application's start-up code.
- Indexes: `pkey (id)`, `notification_email_outbox_status_createdAt_idx (status, "createdAt")`, `notification_email_outbox_tenantId_idx ("tenantId")`.
- The old worker (L-12) claims `PENDING` rows by `createdAt` and ignores every other column.

**The RC adds** 6 columns (`claimToken`, `claimedAt`, `deferredReason`, `documentId`, `eventClass`, `notBefore`), the CHECK `notification_email_outbox_deferral_chk`, and the index `(status, "notBefore")`.

| Issue | Finding | Corrected design |
|---|---|---|
| Index `(status, "notBefore")` | Mixed index: existing `status` + new `notBefore`. | Refused (§4.3). |
| Weekend deferral (BD-36, TW-021) under rollback or mixed-version overlap | The old worker ignores `notBefore` and sends deferred rows **immediately**, which violates the business rule silently. | **AO-D15 option (b), approved:** deferred e-mails wait in a new table `notification_email_deferrals` (the payload of an outbox row plus `notBefore timestamptz(6)`, `reason`, `releasedAt`, `outboxId`). The new worker inserts a normal `PENDING` outbox row only when the row is due (a regular application write, in one transaction with `releasedAt`). The old worker never sees a deferred row early. After a rollback, staged rows wait; the runbook lists them read-only. This needs no `notBefore` / `deferredReason` column, no CHECK and no index on the outbox. **Option (a):** keep `notBefore` with the new-column-only partial index `("notBefore") WHERE "notBefore" IS NOT NULL`, and accept early sending after a rollback. |
| Release of deferred rows (revision 2) | A deferred row must never reach the outbox early, whichever build runs. | Only the new application's deferral releaser moves a row to the outbox, in one transaction: `SELECT … FROM notification_email_deferrals WHERE "releasedAt" IS NULL AND "cancelledAt" IS NULL AND "notBefore" <= now() FOR UPDATE SKIP LOCKED`, recipient and document authorization revalidated (§17), outbox `INSERT`, `releasedAt`/`outboxId` set. The CRB has **no** releaser and no model for the table, so deferred rows wait during a rollback (§16.3 P-6); the plain `1a0280f` image also never reads the table. After a roll-forward the releaser sends rows whose `notBefore` has passed, still in the recipient's next permitted delivery window. Premature delivery is a gate negative control (AO-NC-57). |
| `claimToken` / `claimedAt` | The old worker ignores them. Both workers transition `PENDING → SENDING` atomically under `FOR UPDATE SKIP LOCKED`, so a row is claimed by one worker only. Rows left in `SENDING` by the new worker at the moment of a switch: whether the old worker recovers them is **to be verified** in AO-1B. | Keep as nullable columns. Mixed-version test T-17. |
| `documentId`, `eventClass` | Ignored by the old worker. | Keep as nullable columns. |
| Event keys | The old worker dispatches unknown event keys individually ("over-send"). Digest-only events of the new application must therefore never be written to the outbox as single rows; they live in `notification_digest_*`. | AO-1B static check: the set of `eventType` values the new application writes to the outbox ⊆ the old registry's keys ∪ a reviewed allowlist. |
| Content | The old worker sends `title`/`message` verbatim. | No private content in outbox rows (§4.5). |

### 4.8 Complete proposed object inventory (revision 2)

Generated, with every column and definition, in `102A` E (tables, columns, constraints, indexes) and F (relationships). Exact counts:

| Kind | Count | Objects |
|---|---|---|
| **New tables** | **24** | 12 re-issued from the 14 pending migrations (`appointments`, `appointment_events`, `document_procurements`, `document_requirement_refs`, `financial_batches`, `notification_dedup_ledger`, `notification_digest_items`, `notification_digest_runs`, `notification_subject_ledger`, `profile_note_reminders`, `profile_note_reminder_events`, `role_permission_changes`); 9 designed in revision 1 (`private_profile_notes`, `private_profile_note_attachments`, `private_profile_note_events`, `employment_contract_termination_links`, `notification_email_deferrals`, `vehicle_notifications`, `attendance_period_locks`, `attendance_period_lock_events`, `release_migration_history`); 3 designed in revision 2 for release control (`release_compatibility_epochs`, `release_control_events`, `application_instances`, §16.5). |
| **New columns on existing tables** | **20 on 6 tables** | all nullable, no default (`102A` E.2): `documents` 3, `document_types` 1, `financial_records` 1, `notification_email_outbox` 4, `profile_note_attachments` 2, `profile_notes` 9. Withdrawn: 4 (`profile_notes.isPrivate`, `employment_contracts.terminationDocumentId`, `notification_email_outbox.notBefore`, `.deferredReason`). |
| New constraints on existing tables | 5 | CHECKs on new columns only, NULL-tolerant (`102A` E.3) |
| New indexes on existing tables | 5 | on new columns only; `CONCURRENTLY` (AO-D11) |
| New columns added to the re-issued tables | 4 | `appointments.subjectRefSnapshot`, `document_procurements.documentTypeNameSnapshot`, `document_requirement_refs.documentTypeNameSnapshot` (AO-D16), `profile_note_reminders.privateNoteId` |
| New independent ENUM | 1 | `DocumentProcurementStatus` |
| Database FKs | **10, all new → new** | `102A` F.4 |
| Application-enforced references (O3) | **84** | 51 O3, 5 O3-poly, 28 O3-actor (`102A` F.1) |
| Triggers, rules, policies, functions, views, sequences, roles, grants, owner changes | **0** | AO-D13 rejected; the fence of revision 1 is not part of the design (§9.9) |
| Rows written by the release | new tables only | `release_migration_history` (one per applied AO migration), `release_compatibility_epochs` (one per release), `release_control_events` (release operations). Never a pre-existing table. |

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
| `saas_sec35_attendance_lock_isolation` | 12 | 3 | | 1 | 5 | | | 3 | **Excluded entirely**; replaced by the lock-extension tables, disabled until activation (§9; the fence was rejected, AO-D13) |
| `saas_tw006_contract_termination_document` | 5 | 1 | 1 | 3 | | | | | **Replaced** by the new table `employment_contract_termination_links` (§4.6); nothing is added to `employment_contracts` |
| `saas_bd32_unified_profile_notes` | 17 | 1 | 10 | 4 | | | | 2 | re-issued without `isPrivate`; `sourceType` nullable (§4.2); private notes in new tables (§4.5) |
| `saas_tw005_document_procurement` | 6 | 1 | 4 | 1 | | | | | re-issued; `documentTypeId` under O3 (§4.4) |
| `saas_tw023_document_notification_mute` | 6 | 1 | 3 | 2 | | | | | re-issued unchanged in substance |
| `saas_tw022_expiry_reminder_intervals` | 3 | 1 | 1 | 1 | | | | | re-issued unchanged in substance |
| `saas_tw021_notification_delivery_controls` | 16 | 4 | 10 | 2 | | | | | re-issued without the `(status, "notBefore")` index; deferral per AO-D15 (§4.7) |
| `saas_twp6_1_notification_reliability` | 14 | 1 | 13 | | | | | | re-issued unchanged in substance |
| `saas_twp6_2_document_requirement_refs` | 6 | 1 | 4 | 1 | | | | | re-issued; all 4 FKs to existing tables under O3 (§4.4); `documentTypeNameSnapshot` added |
| `saas_twp6_3_note_reminders` | 9 | 1 | 7 | 1 | | | | | re-issued; all 4 FKs to existing tables under O3 (rev. 2), `reminderId` FK kept (new → new), `privateNoteId` added (§4.4, §4.5) |
| `saas_twp6_4_appointments` | 11 | 1 | 9 | 1 | | | | | re-issued; all 5 FKs to existing tables under O3 (rev. 2), `appointmentId` FK of events kept (new → new), `subjectRefSnapshot` added (§4.4) |
| `saas_twp6_5_financial_batches` | 7 | 1 | 4 | 2 | | | | | re-issued; all 3 FKs (`tenantId`, `actorId`, and `financial_records.batchId` on an existing table) under O3 (rev. 2, §4.3) |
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
| Attendance-lock uniqueness removal + new uniqueness | `saas_sec35` | additive lock-extension tables (§9), disabled until activation; enforcement of both sources in the new application and the CRB (§9.7, §16) | SEC-35 stays unresolved in production until activation (R-3) |
| `NOT NULL DEFAULT` on `profile_notes` | `saas_bd32` | `sourceType` nullable + read default; `isPrivate` withdrawn, private notes isolated (§4.5) | filters must treat NULL as the default |
| FK `SET NULL` + CHECK on `employment_contracts` | `saas_tw006` | new link table (§4.6) | none for the old app |
| Mixed outbox index, deferral columns | `saas_tw021` | staging table (§4.7, AO-D15) | deferred e-mails wait during a rollback |
| FKs touching existing tables (refuse, cascade, or install internal triggers) | `saas_twp6_*`, `saas_tw005`, `saas_tw006` | O3 (§4.3, §4.4, R-FK-1) | dangling references after legal legacy deletes, with minimal snapshots |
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
| F-3 (FK refusal → 409) | **Kept** for the FKs that exist (production's own, and the 10 new → new FKs) and for application-level refusals. |
| F-4 (orphan attendance excluded from payable totals, shown separately) | **Kept** (`reports/historical-orphans.ts`) |
| F-5 (payroll lock fail-closed on orphan attendance) | **Kept**. Applies to the legacy lock table now and to extension locks once activated (§9). |
| F-6 (orphan workflow records platform-only, no unsafe dereference) | **Kept** (`pipeline/workflow-orphan.ts`, `scripts/nullable-parent-deref-check.mjs`); extended to the O3 relationships |
| F-7 (destructive-operation freeze) | **Kept**, prepared, activated only by operational instruction |
| F-8 (exception record: constraint comment + audit row) | **Redesigned (AO-D6 approved).** There is no constraint to annotate. It becomes a **read-only orphan inventory** in the protected release evidence (no database table): per relationship, the exact set of (child primary key, missing parent id) pairs, their counts and a SHA-256 fingerprint (§11.2). The gate checks that the set is **identical** before and after. No correction, deletion, reconstruction, reassignment or backfill. |
| F-9 (`OK_PENDING_VALIDATION`) | **Redesigned.** Readiness recognizes "relationship application-enforced, no DB FK, historical orphans = inventory" as the expected production state. Outcome `OK`. No pending-validation state, no validation step. |
| F-10 (long-term handling after go-live) | unchanged (post-production decision) |
| F-11 (backup / DR preserve everything) | **Kept**: every record, the inventory and the new structures. The NOT VALID state no longer exists. |

### 8.3 Integrity guarantees that depended on a database FK

These relationships rely on the application instead of a database FK:
- the 40 absent FKs of §3.1, including the six orphan relationships (all listed in `102A` §B.1);
- the **84 O3 references** of the revision-2 design (`102A` F: every reference from a new table, or a new column, to an existing table), with the O3 rules of §4.4.3 (row-owned tenant, immutable reference, minimal snapshot, dangling-by-design) and the write-point protocol of §17.

Each relationship needs up to four guarantees:

| # | Guarantee the FK gives | Application replacement (concurrency-safe) |
|---|---|---|
| G1 | **No new orphan on insert/update:** the referenced parent exists. | In the writing transaction: lock the parent (and, where ownership is derived, its owner chain) `FOR SHARE`, then re-read and compare ownership and authorization (§17). `FOR KEY SHARE` (revision 1) only blocks deletes and key updates; it is replaced because it does not block a concurrent ownership change. Implemented in one helper per relationship class used by every create/update path. A static check lists every Prisma write to the child and fails if the helper is not on the path. |
| G2 | **CASCADE:** children are removed with the parent. | The **new** application's parent-delete service deletes or soft-deletes dependants **in the same transaction**, after `SELECT … FOR UPDATE` of the parent. For history-bearing parents (employees, applicants with workflow history) F-2 refuses the permanent delete (409). For O3 relationships, dependants are **retained** (dangling plus snapshot), never cascaded. |
| G3 | **SET NULL:** the reference is cleared when the parent is removed. | The new application's parent-delete transaction clears the references explicitly (`UPDATE child SET col = NULL WHERE col = $1`). This is **normal authorized application behaviour after deployment**, not a migration-time data change. Reads are null-safe. Not used for O3 relationships (immutable references). |
| G4 | **RESTRICT:** the parent cannot be removed while referenced. | The new application's parent-delete transaction takes `FOR UPDATE` on the parent, then checks for references, and refuses with 409 (F-3 message) if any exist. |

The old application does not run G2–G4. Its permitted hard deletes (L-10) leave dangling references, as they did before AO-1 (§8.1).

**Concurrency proof obligation (AO-1B tests).**
- G1 versus a concurrent delete **or ownership change**: `FOR SHARE` (writer) conflicts with the `DELETE` and with any `UPDATE` of the parent row (new app, CRB, or plain `1a0280f`). One waits. The other side then sees the new child (G2 / G4), or the writer's revalidation sees the parent gone or moved (refusal).
- Tests run two real transactions with an injected pause, for each relationship class (CASCADE / SET NULL / RESTRICT / O3), on PostgreSQL 18.3 and 16. The O3 test uses the **old application's** delete statements as the concurrent deleter (T-18).

**Uniqueness that development enforced by index** (the unique `ADD_INDEX` entries of §3.3):
- `pg_advisory_xact_lock(hashtextextended('<table>:<key>', 0))`, then `SELECT … WHERE key = $1`, then insert, all in one transaction.
- This is the same pattern as the existing payroll-lock keys. It protects only writers that take the key (the new application and the CRB); the plain `1a0280f` image does not (§16.1).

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

## 9. Attendance payroll locks: additive redesign, activation gating and the corrected concurrency protocol (replaces `saas_sec35`)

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
  tenantId      text NOT NULL           -- owner tenant (authoritative, from the employee for EMPLOYEE scope); O3
  employeeId    text NULL               -- set iff scope = 'EMPLOYEE'; O3
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2100)
  month         integer NOT NULL CHECK (month BETWEEN 1 AND 12)
  lockedById    text NULL               -- O3-actor
  lockedAt      timestamptz(6) NOT NULL
  reason        text NULL
  releasedAt    timestamptz(6) NULL     -- revision 2: a lock is released, never deleted
  releasedById  text NULL               -- O3-actor
  createdAt     timestamptz(6) NOT NULL
  CHECK ((scope = 'EMPLOYEE') = (employeeId IS NOT NULL))
  UNIQUE (tenantId, year, month)    WHERE scope = 'TENANT'   AND releasedAt IS NULL
  UNIQUE (employeeId, year, month)  WHERE scope = 'EMPLOYEE' AND releasedAt IS NULL
  INDEX  (year, month) WHERE releasedAt IS NULL
attendance_period_lock_events (NEW, append-only)
  id, lockId (FK → attendance_period_locks, RESTRICT/RESTRICT, new → new), action CHECK IN ('LOCK','RELEASE'), actorId, at, reason
```

- Only new structures and constraints on them. **No FK to existing tables** (R-FK-1); deleting a user or employee is never blocked by a lock.
- **Revision 2 correction:** revision 1 deleted a new lock on unlock while its events referenced it with `RESTRICT`, so the unlock would have failed. A lock is now **released** (`releasedAt`, `releasedById`, plus a `RELEASE` event); its row and history stay. Re-locking the month inserts a new row (the partial unique indexes allow it).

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

**Fail closed.** If either lock source cannot be read (legacy table, extension table, or the activation state, §9.7), the write is refused (`lockStateUnavailableError`). This is today's behaviour of the RC, extended to two sources.

**Management.**
- A legacy global row (`tenantId IS NULL AND employeeId IS NULL`) is attributed to no tenant (`lockAttribution` → `FOREIGN`). Only a **platform principal** sees or removes it.
- Tenants manage their own tenant locks and the employee locks attributed to them (`TENANT` / `LEGACY`); `CONFLICT` and `FOREIGN` rows are platform-only (`attendance-lock.policy.ts`).
- The same attribution rules apply to the new table.

**Concurrency.** The existing advisory keys are reused unchanged (`tw:attendance-tenant-lock:<tenantId>:<YYYY-MM>`, `tw:attendance-lock:<employeeId>:<YYYY-MM>`). Revision 2 replaces the revision-1 description with the complete protocol of §9.8.

### 9.4 Creating and releasing locks

- **Legacy locks** (`attendance_locked_periods`) are never rewritten, re-stamped, mirrored or migrated by AO-1. The new application and the CRB keep today's authorized operations on them (create, and unlock by deleting the row), with today's attribution rules, under the §9.8 protocol. Their global `UNIQUE (year, month)` keeps today's limit of one legacy lock row per month (the SEC-35 defect); it is not changed.
- **Extension locks** (`attendance_period_locks`) are created and released only by the new application, and **only after activation** (§9.7). Until then the create endpoint answers 409 with a localized "extension payroll locks are not enabled" message and the table stays empty.
- Release appends a `RELEASE` event and sets `releasedAt`; nothing is deleted.

### 9.5 Preserved guarantees

- Historical locks: unchanged and enforced with the approved BD-41-B semantics (rules 1–3; AO-D9).
- Payroll-lock enforcement is never weaker than today's in the new application or the CRB: both read the legacy table with the BD-41-B rules and fail closed; the plain `1a0280f` image keeps its own behaviour (L-6).
- Tenant isolation: tenant users see and manage only locks attributed to their tenant; legacy global rows and rows of unknown ownership are platform-only and fail closed.
- The finance payroll lock (`finance-payroll-lock.ts`) reads the same effective set.

### 9.6 The rollback problem (revision 2)

- The plain `1a0280f` image reads only `attendance_locked_periods`, partially and failing open (L-6), checks no lock for finance (L-8), and has further writers (L-9, L-11, L-14, L-17).
- Any extension lock that exists while such an image writes is bypassed. That includes a rolling deployment that overlaps old and new instances.
- AO-D13 rejects the database write fence (F1, §9.9). Without it, **nothing inside PostgreSQL can stop the plain image** without changing existing objects, grants or roles (all prohibited).
- AO-D10 requires a redesign around a **protected compatibility rollback build** (CRB, §16). The CRB enforces both lock sources and fails closed (§16.3 P-1). What remains is whether the plain image can be kept off the database **technically** (§16.6, §16.7).

### 9.7 Options and decision: activation gating

| Option | Mechanism | Covers the plain `1a0280f` image? | Status |
|---|---|---|---|
| F1 database write fence | new function and refuse-only triggers on 5 existing tables | yes | **rejected by the product owner (AO-D13)**; historical record §9.9 |
| F2 → **CRB** (primary) | rollback only to the protected compatibility rollback build, which enforces both lock sources and fails closed (§16) | **no**: it protects only when the CRB, not the plain image, is what runs | **adopted** as the rollback architecture |
| F3 mirror new locks into the legacy table | insert legacy rows | no (global unique per month; old finance checks nothing) | excluded |
| F4 operational freeze | runbook | no | insufficient (product owner) |
| F5 privileges / RLS / role change | deny writes | partly | excluded (modifies grants, roles or policies of existing objects) |
| F6 forward-only | declare rollback unsupported | no | not a control |
| **F7 activation gating** (revision 2) | extension locks stay **disabled** until the activation preconditions of §16.8 are proven and separately approved | yes, trivially: with no extension lock nothing can be bypassed | **adopted** |

**Decision applied by this design.** §16.7 shows that preventing the deployment of the plain `1a0280f` image depends on DigitalOcean and GitHub permissions and on operations, not on anything the application or the database can enforce under the additive-only policy. As the product owner requires, the plain image is therefore **not** declared a safe rollback target, and **extension payroll-lock functionality remains disabled** in the AO-1 release until a safe alternative, or the activation evidence of §16.8, is approved (open decision AO-D20, §13.3).

Consequences while disabled:
- Payroll protection is exactly today's legacy lock model, enforced by the new application and the CRB with BD-41-B semantics and fail-closed reads; nothing is weakened.
- SEC-35 (one legacy lock row per month across all tenants) stays unresolved in production, as it is today. This is recorded as risk R-3 (§13.1).
- The new application still takes the §9.8 keys and rechecks both tables on every payroll write, so enabling extension locks later needs no change to write paths.

The activation state is read from `release_control_events` (the latest `EXTENSION_LOCKS_ACTIVATED` / `EXTENSION_LOCKS_DEACTIVATED` event for the current epoch, §16.5). It is read **inside** the lock-creation transaction after the exclusive key (§9.8 step C3); an unreadable state is treated as "disabled" for creation and as "fail closed" for writes.

### 9.8 Corrected concurrency protocol (revision 2)

**Defect of revision 1.** Its fence and its writers used a fast path: "no extension lock for month M → allow" was decided **before** any key was taken. A writer could pass the check, a concurrent transaction could then create and commit the **first** lock of month M, and the writer would still commit its change into the now-locked month. Revision 2 removes every fast path.

**Scope.** Every payroll-relevant write of the new application and of the CRB:

| Write | Payroll tuples (employee `E`, month `M`), OLD and NEW | Rows locked before the keys |
|---|---|---|
| attendance create / upsert / bulk / bulk-apply / clear / delete / month reset | the record's `employeeId` and the UTC month of `date` (validated date; overflow dates refused, SEC-22) | employee `FOR SHARE`; existing record `FOR UPDATE` |
| attendance update | OLD and NEW employee and month (a move covers both) | same |
| attendance supporting document (`documents.entityType = 'ATTENDANCE'`) create / update / delete / restore | the referenced attendance record's employee and month; for a change of `entityId`, `entityType` or `tenantId`: OLD and NEW (the new application and the CRB refuse such changes on attendance documents; SEC-02) | attendance record `FOR SHARE`; document `FOR UPDATE` |
| financial record (employee) create / update / status / delete / restore | `entityId` and the month of `transactionDate`; OLD and NEW on update (cross-month change of `transactionDate`) | employee `FOR SHARE`; record `FOR UPDATE` |
| deduction add / update / delete; `updateStatus` changing `deductionDate` | the parent record's employee; the months of `transactionDate` and of `deductionDate`, OLD and NEW | parent record `FOR SHARE` (or `FOR UPDATE` when it changes); deduction `FOR UPDATE` |
| financial attachment add / delete | the parent record's employee and the month of `transactionDate` | parent `FOR SHARE` |
| applicant → employee conversion (re-points financial records) | NEW: the new employee and the month of every re-pointed record | applicant and records `FOR UPDATE` |
| employee hard delete (cascades `attendance_records`) | every (E, M) of the employee's attendance and finance rows; F-2 refuses it anyway when history exists | employee `FOR UPDATE` |
| employee transfer (tenant or agency change) | not a payroll write by itself: records keep their own stamp `S`, which rule 2/5 still matches; the transfer conflicts with writers through the employee row lock (§17) | employee `FOR UPDATE` |
| bulk finance (`financial_batches`), bulk attendance | union of the tuples of all items | all rows, in the global order |
| in-app restore (all modes), System Admin database cleanup | **disabled** in the new application and the CRB (DR restores into a fresh database, RR-01) | — |
| background jobs, start-up | none writes payroll rows in the new application or the CRB (the CRB removes the start-up deduction back-fill, §11.8) | — |

**Keys.** For each tuple `(E, M)`: the tenant keys `K_T(t, M)` for every known `t ∈ {T(E) old, T(E) new, S old, S new}` and the employee key `K_E(E, M)`; `K = pg_advisory_xact_lock[_shared](hashtextextended('<key string>', 0))` with the existing key strings.

**Global lock order** (every transaction, writers and lock management alike): (1) agencies `FOR SHARE`, ascending id; (2) employees, ascending id; (3) target rows, ascending primary key per table, in a fixed table order (attendance_records, documents, financial_records, financial_record_deductions, financial_record_attachments); (4) tenant keys ascending by key string; (5) employee keys ascending by key string. Row locks always precede advisory keys; no transaction takes a row lock after a key. Deadlock cycles are therefore impossible between transactions that follow the protocol; PostgreSQL's detector remains the backstop.

**Write protocol (READ COMMITTED):**
1. **W1** read the target rows without locks and compute the candidate tuple set `P0` (OLD ∪ NEW).
2. **W2** take the row locks of the table above, in the global order.
3. **W3** re-read the locked rows and the parents' ownership; compute `P1`. If `P1 ≠ P0` (a concurrent move or ownership change), roll back and retry from W1 (at most 3 attempts, then 409 "the record changed, try again").
4. **W4** take the **shared** keys for `P1`, tenant keys then employee keys, ascending. Never skipped, also when no lock exists anywhere.
5. **W5 (recheck)** with fresh statements after W4 returned: read the legacy lock rows and the active extension lock rows for every tuple of `P1`, and the caller's authorization at the write point (§17). Any read error → refuse (fail closed). Any applicable lock → refuse with the localized lock message (409).
6. **W6** perform the write.
7. **W7** commit.

**Lock creation and release (READ COMMITTED):**
1. **C1** authorize at the write point (§17); for an EMPLOYEE lock lock the employee `FOR SHARE` and re-read `T(E)`.
2. **C2** take the **exclusive** key: `K_T(t, M)` for a TENANT lock, `K_E(E, M)` for an EMPLOYEE lock (legacy-table operations take the same keys as today).
3. **C3** recheck with fresh statements: the activation state (extension locks only), the absence of an active duplicate, the attribution.
4. **C4** insert the lock and its `LOCK` event (or set `releasedAt` and append `RELEASE`).
5. **C5** commit.

**Linearization points.**
- A **successful write** takes effect at its commit (W7), which happens while it still holds its shared keys and row locks.
- A **lock activation or release** takes effect at its commit (C5), which happens while it holds the exclusive key.
- The shared key of a write and the exclusive key of a lock change on the same `(tenant or employee, month)` conflict. Either the write holds the shared key first, then the lock transaction waits at C2 until the write committed: the write is ordered **before** the lock and was legal. Or the lock transaction holds the exclusive key first, then the write waits at W4 until the lock committed; W5 runs as a new statement with a snapshot taken after that commit, so it **sees** the lock and refuses. No interleaving lets a write commit into a period whose lock committed before the write's check.
- **Isolation assumption.** READ COMMITTED: each statement takes a new snapshot. The helper asserts `current_setting('transaction_isolation') = 'read committed'` and refuses otherwise; under REPEATABLE READ the snapshot would be taken at the first statement and W5 could read a stale state. (If a path must run under REPEATABLE READ, W4 must be its first statement; none does today.)
- **Who is covered.** Only transactions that follow the protocol: the new application and the CRB. The plain `1a0280f` image does not take keys; that is why extension locks stay disabled while it can run (§9.7).

**Deterministic two-transaction tests (T-15, designed; pending implementation in AO-1D).** Each test drives two real connections; the pause is an advisory "barrier" key held by the test driver, and the test asserts the waiting state in `pg_locks` before releasing (no sleeps):

| # | Case | Interleaving | Expected |
|---|---|---|---|
| 1 | first lock of a month vs a write | W paused after W4; C runs to C2 | C waits on the key; W commits; C commits; the write is before the lock |
| 2 | same, other order | C paused after C2; W runs to W4 | W waits; C commits; W5 sees the lock; W refused, nothing written |
| 3 | lock release vs a write | release paused after C2; W waits | after the release commits, W5 sees no lock; W commits |
| 4 | two concurrent edits of one record | both at W2 | the second waits for the row lock, then W3 sees the change and retries or refuses |
| 5 | move of a record to a locked month | W with OLD unlocked, NEW locked | refused; OLD unchanged |
| 6 | move out of a locked month | OLD locked | refused |
| 7 | cross-month `transactionDate` change while the target month's first lock is created | as 1 and 2 | as 1 and 2 |
| 8 | employee transfer vs a write | transfer holds the employee `FOR UPDATE` | W waits at W2, then W3 recomputes `T(E)` and keys; result consistent with the committed owner |
| 9 | deduction date change across months | OLD and NEW months keyed | refused if either is locked |
| 10 | attendance document re-attached to another record | refused by the API; direct attempt via a test-only path takes OLD and NEW keys | refused if either is locked |
| 11 | conversion while the employee's month is being locked | as 1 and 2 | consistent |
| 12 | bulk write of 100 employees vs one lock creation | one tuple collides | whole batch ordered before or refused, per the bulk policy |
| 13 | lock-state read failure (revoked `SELECT` on the extension table in the test cluster) | — | write refused (fail closed) |
| 14 | deadlock freedom | 1,000 randomized interleavings of writes, moves and lock changes | no deadlock, no lost refusal |

### 9.9 Rejected historical alternative F1: the database write fence (revision 1)

Revision 1 proposed new refuse-only `BEFORE` triggers (`tw_payroll_fence_*`) and a read-only function `tw_payroll_write_fence()` on `attendance_records`, `documents` (`ATTENDANCE` rows), `financial_records`, `financial_record_deductions` and `financial_record_attachments`, which would have refused any write into an extension-locked period whatever the writer, subject to a policy exception (AO-D13).

**Status: rejected by the product owner (AO-D13).** No trigger, rule, policy or other database interception mechanism is introduced on any existing table, and none is used as a substitute. The fence is not part of the recommended architecture, not part of `ao-spec.json`, and the gate refuses it (AO-NC-24, AO-NC-47). The design text of revision 1 remains in the history of this file (commit `7ba6f53`, §9.8). Its fast path also contained the first-lock race corrected in §9.8.

---

## 10. Exact data preservation strategy

1. **No data statement in AO-1 migrations.** AO-1 migrations may contain only:
   - `CREATE TABLE`, `CREATE TYPE`, `CREATE INDEX` (on new columns or new tables);
   - `ALTER TABLE … ADD COLUMN <nullable, no default>`;
   - `ALTER TABLE <new table> ADD CONSTRAINT` (FKs only between new tables, R-FK-1), and CHECK constraints on existing tables that reference new columns only (§4.3);
   - read-only guard / verification blocks;
   - one `INSERT` into the **new** `release_migration_history` per applied migration (§5.1), and the release's own rows in `release_compatibility_epochs` / `release_control_events` written by the release tool (§16.5).

   No trigger, rule, policy, function or view of any kind (AO-D13).

   No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `COPY` or `EXECUTE` on pre-existing tables. Enforced statically by the gate (§11.3).
2. **No start-up DDL or DML in the new application or the CRB.** The new application performs no schema change and no data repair at start-up (already true since Phase 7A L-1). Readiness is read-only and a failure prevents start-up. The CRB removes every start-up write of `1a0280f` (§11.8, §16.3). The plain `1a0280f` image is assessed in §11.8.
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
| `prisma/release/compatibility/ao-spec.json` (new) | The approved additive specification: every object each AO migration may add (kind, table, name, exact definition), a sha256 per migration file, and the **relationship inventory** of `102A` F (mechanism, parent, tenant source, required helper and tests). There is **no** exception class: no mixed index, no trigger, no FK touching a pre-existing table. | — |
| `prisma/release/compatibility/release-compatibility.json` (new, §16.5) | Per release: schema release id, epoch, the approved build revisions and kinds (NEW, CRB), their image digests once the deployment model allows it (§16.6), and the sha256 of `ao-spec.json`. | — |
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
| Constraints | any constraint added to a pre-existing table that references a **pre-existing column** (mixed or existing-only); any constraint that is not NULL-tolerant for the new columns; **any FK whose child or parent is a pre-existing table** (R-FK-1); any FK between new tables that is not in the approved list (`102A` F.4) or not `RESTRICT`/`RESTRICT` |
| Indexes | any index on a pre-existing table whose key, `INCLUDE` or predicate references a pre-existing column (**mixed or existing-only index**), unless `ao-spec.json` holds an individual approval entry for it (none proposed); any unique index on a pre-existing column |
| Privileges | `GRANT`, `REVOKE`, `ALTER … OWNER`, `ALTER DEFAULT PRIVILEGES`, `CREATE ROLE` / `ALTER ROLE`, `SECURITY LABEL` |
| Code objects | `CREATE OR REPLACE` of an existing function, view or rule; **any** `CREATE TRIGGER`, `CREATE RULE`, `CREATE POLICY`, `CREATE FUNCTION`, `CREATE VIEW`, `CREATE EVENT TRIGGER`, `ENABLE ROW LEVEL SECURITY` (no exception: AO-D13) |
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
- no private-note text written to `notifications`, `notification_email_outbox` or `audit_logs` (§4.5);
- the payroll write protocol (§9.8) on every payroll write path, with no fast path; the write-point authorization helper (§17) on every O3 write path;
- every relationship in the code is in the inventory and vice versa (AO-NC-59), each write path uses its helper (AO-NC-60); snapshot columns only as approved (§4.4.4, AO-NC-61);
- no write in any start-up path (constructors, `onModuleInit`, `onApplicationBootstrap`, `bootstrap()`), the readiness check is read-only (AO-NC-62);
- in-app restore and database cleanup disabled (AO-NC-63).

### 11.4 Execution checks (synthetic production-shaped database, PostgreSQL 18.3 and 16)

1. Build the production-shaped database from `production-baseline.json` plus synthetic data. The data includes orphans, sub-millisecond values, NULL-heavy rows and every ENUM label.
2. Snapshot the catalog and data (§11.2).
3. Apply the AO migrations **statement by statement**, re-snapshotting after each (as §0.3).
4. **Fail** if any pre-existing catalog path is removed or modified. This includes constraint and index definitions, names and validity flags; owner and ACL compared relatively.
5. **Fail** on any data assertion of §11.2 (historical values, microseconds, no automatic population, orphan identity, migration history).
6. **Fail** if any added path is not in `ao-spec.json`, or its definition differs from it.
7. **Fail** if any `INVALID` index exists after the run (§11.9).
8. **Fail** if the Prisma diff (`migrate diff` production-baseline + AO → `schema.prisma`) contains any statement on a pre-existing object.
9. **Start-up replay** (§11.8): start the **CRB** against the migrated database with synthetic new-application data in every new table; re-snapshot; **fail** on any change at all (the CRB performs no start-up write). The plain `1a0280f` image is replayed too, as evidence of what it would do; its writes are reported, never accepted as safe.
10. **Notification outbox review:** assert the absence of `(status, "notBefore")` or any other mixed index on `notification_email_outbox`, and that the outbox gained no deferral column (AO-D15 (b)).
11. Readiness (`schema-readiness.ts`) must report `OK` against **production-baseline + ao-spec**, not against the development baseline.
12. **Rollback and confidentiality smoke:** a reduced T-13 (private notes and private stage notes invisible through the CRB) and T-14 (CRB refuses a write into a locked month from either lock source). The full suites run in AO-1E.
13. **Trigger and FK identity (revision 2):** the complete `pg_trigger` set of every pre-existing table, **internal triggers included**, and the complete set of FKs whose child or parent is a pre-existing table, are identical before and after (AO-NC-47, AO-NC-58).
14. **Relationship inventory:** the FKs present between new tables equal the approved list exactly (`102A` F.4); the inventory reconciles with the AO migration SQL (the `102A` generator's F.2/F.3 checks, rerun on the AO files) (AO-NC-59).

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
| AO-NC-24 | any trigger created on a pre-existing table, including a refuse-only fence (revision 2: no exception) | static; trigger identity (§11.4 step 13) |
| AO-NC-25 | any new function, rule, policy or event trigger (revision 2: replaces "fence function altered") | static; catalog |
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
| AO-NC-46 | FK from a new table to `employees` (O3 relationship) | static (R-FK-1); FK identity |
| AO-NC-47 | FK from a new table to `tenants` (installs `RI_FKey_*` triggers on `tenants`) | static (R-FK-1); trigger identity on `tenants` |
| AO-NC-48 | the plain `1a0280f` image (or any build not in `release-compatibility.json`) is listed as a deployment or rollback target | release metadata check (§16.6) |
| AO-NC-49 | CRB variant with a payroll write path that skips the extension-lock read, or reads only one lock source | CRB static check; T-14 |
| AO-NC-50 | an instance of another epoch is alive (session advisory key held) while an approved build starts | start-up handshake refuses (T-26) |
| AO-NC-51 | start-up historical data **deletion** (the `1a0280f` phantom-photo DELETE reinstated in the CRB) | CRB static check; start-up replay (§11.4 step 9) |
| AO-NC-52 | start-up **insertion** (deduction back-fill, settings or seed insert, version-watcher notification) in the CRB or the new application | static; start-up replay |
| AO-NC-53 | first-lock race: the revision-1 fast path (decide before the keys) reintroduced | static (protocol helper); T-15 case 2 |
| AO-NC-54 | unauthorized tenant ownership change of an employee, document or record through an API (e.g. `PATCH /documents/:id` with `tenantId`) | API tests; T-22 |
| AO-NC-55 | cross-tenant relationship: a new row referencing a parent of another tenant (O3 helper bypassed) | T-23 |
| AO-NC-56 | private stage note returned by the CRB's candidate-assignments or stage-details endpoint to a non-author | T-24 |
| AO-NC-57 | deferred e-mail delivered before `notBefore` (outbox row inserted early, or the CRB given a deferral reader) | T-17 |
| AO-NC-58 | unexpected FK addition on a pre-existing table (as child), e.g. `financial_records.batchId` | static; FK identity |
| AO-NC-59 | relationship inventory mismatch: an FK or reference in the SQL or code that is not in `102A` F, or an inventory row without its O3 helper | inventory reconciliation |
| AO-NC-60 | a Prisma write path of an O3 child without the write-point helper | application static check |
| AO-NC-61 | an unapproved snapshot field (e.g. a person's name) added to a new table | static (ao-spec column list) |
| AO-NC-62 | an application start-up write (any `INSERT`/`UPDATE`/`DELETE`/DDL before readiness passed, or in readiness) | static; start-up replay |
| AO-NC-63 | unsafe restore: in-app FULL / DATA_ONLY / CLEAN restore or database cleanup reachable in the new application or the CRB | static; API test (404/403) |
| AO-NC-64 | writes enabled before the activation event (`WRITES_ENABLED`) of the epoch | T-26 |
| AO-NC-65 | extension lock created while extension locks are not activated | API test; T-14 |
| AO-NC-66 | compatibility check bypass flag or environment override introduced | static (no bypass) |

Total: **66** negative controls (AO-NC-01 … AO-NC-66). Revision 2 revised AO-NC-24 and AO-NC-25 (they depended on the F1 exception) and AO-NC-46, and added AO-NC-47 … AO-NC-66. All are **designed**; none is implemented or executed yet (status taxonomy §11.11). The negative controls run in CI on every change to the gate, AO migrations, `schema.prisma`, the CRB or the release metadata. A negative control that does not fail is itself a gate failure.

### 11.6 Integration

- New gate step `additive-compat` in `backend/scripts/ci/release-gate.sh`, run in the `release-gate.yml` CI workflow with synthetic data only (no production credential in CI).
- `release-migrate.mjs` refuses `upgrade` unless the gate evidence for the exact release sha and `ao-spec.json` sha is present and passing.
- No bypass flag. A failing gate means the release is changed, never the gate.
- Kept from revision 1: SHA-256 fingerprints, microsecond assertions, orphan identity, no auto-population, immutable migration records and definitions, no production credentials in CI, synthetic databases only, fail-closed.

### 11.7 Making R1 non-executable in the normal path (AO-1B, design)

- `release-migrate.mjs` drops R1 from its procedure. The current `upgrade` already refuses on the production shape (`PREFLIGHT_BLOCKED`), so nothing runs by accident today.
- `reconcile-production-schema.mjs` `plan` / `apply` refuse with `R1_NOT_APPROVED` (policy `101`) unless the self-test token is present.
  - The self-test token is used only by the synthetic self-tests, which stay as historical regression evidence.
  - The spec moves to `prisma/release/reconciliation/rejected/` with its sha256 unchanged.
- The 14 existing migration directories stay listed in the manifest for development databases. `release-migrate` refuses to apply them to a database whose catalog matches the production baseline (`PRODUCTION_SHAPE_REQUIRES_AO_PATH`). It never runs `prisma migrate deploy` there (AO-D2 (b)).
- Runbooks `95`–`99` mark every R1 step **NOT APPROVED – DO NOT RUN** (done in AO-1A, documentation only).
- None of these is a silent bypass: each incompatible check is **replaced** by an explicit AO check (§11.4) that is at least as strict.

### 11.8 Legacy start-up safety assessment (revision 2)

The plain `1a0280f` image writes on **every** start, before it serves requests: after a rollback, on every restart, and on every old instance during an overlap (L-14, L-15, L-18). Revision 1 accepted this as "no-ops if AO-1 avoids reserved names and the new application avoids two data patterns". Revision 2 does not: AO-D17 rejects restricting document names, and AO-D10 requires that the rollback build itself performs no automatic schema modification and no historical data mutation.

**Rule.** The CRB (§16) and the new application perform **no** start-up write of any kind. Start-up readiness is read-only (`SET TRANSACTION READ ONLY`, application name `tw:<build>:<epoch>:readiness`), and a failed readiness check stops the process (exit 1) before any listener, job or worker starts. Legitimate documents named like "profile photo" are preserved: there is no naming restriction.

| # | Start-up action at `1a0280f` | Kind | Plain image on an AO-1 database | CRB | Test |
|---|---|---|---|---|---|
| S-0 | `docker-entrypoint.sh` → `prisma migrate deploy` (L-15) | DDL + `_prisma_migrations` | no-op (13 directories = 13 rows) | **removed**; the entrypoint starts the readiness check, then the app | T-16 |
| S-1 | drop every unique constraint and index on `applicants.email` | DDL | no-op today (none exists) | **removed** | T-16 |
| S-2 | about 70 `CREATE … IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, guarded `ADD CONSTRAINT` (`main.ts`, `healAdditiveDrift`): tables, columns (`tenantId` on 27 tables, 39 `vehicles` columns, translation columns), `NOT NULL DEFAULT` columns | DDL ("schema healing") | no-op while every object exists; would silently create or alter objects otherwise | **removed** | T-16, AO-NC-62 |
| S-3 | `ALTER TYPE … ADD VALUE IF NOT EXISTS` (`AttendanceStatus` OFF/VACATION/SICK/UNPAID_LEAVE/PAID_LEAVE, `CandidateProgressStatus` IN_PROGRESS, `EntityType` ATTENDANCE) | ENUM modification | no-op while the labels exist | **removed** | T-16 |
| S-4 | drop `reports_name_key`, `reports_name_owner_unique`; drop the polymorphic FKs `document_employee_fk` … (`dropPolymorphicFkConstraints`) | constraint / index removal | no-op today (absent) | **removed** | T-16 |
| S-5 | re-create the global `UNIQUE attendance_locked_periods_year_month_key` if missing | index creation | no-op (present) | **removed** | T-16 |
| S-6 | `vehicles` and `employee_work_history.eventType` ENUM → text, plus `UPDATE vehicles SET type = …` without `WHERE` (guarded by the column type) | DDL + DML | no-op (already text) | **removed** | T-16 |
| S-7 | back-fill `financial_record_deductions` from `financial_records."deductionAmount"` (`main.ts:153-162`) | DML INSERT | **inserts** rows for every record with `deductionAmount > 0` and no deduction row, including records the new application wrote, ignoring every payroll lock | **removed** | T-16, AO-NC-52 |
| S-8 | seed `finance_transaction_types`, `work_history_event_types` when empty | DML INSERT | no-op unless emptied | **removed**; read fallback to built-in defaults (§12) | T-16 |
| S-9 | insert 12 `system_settings` `vehicle.*` keys when missing (no `ON CONFLICT`) | DML INSERT | inserts if a key is missing | **removed**; read fallback | T-16 |
| S-10 | **delete "phantom profile-photo" documents**: applicant `documents` whose `fileUrl` equals the applicant's `photoUrl`, or whose `name ILIKE '%profile%photo%'` (`main.ts:570-579`; hard delete, no guard) | DML **DELETE** of historical and new rows | **deletes** every matching document, including legitimate documents a user named "profile photo" | **removed**; no naming restriction anywhere (AO-D17) | T-16 positive control (the plain image deletes a synthetic match; the CRB does not), AO-NC-51 |
| S-11 | `system_backups` stale-run `UPDATE` at boot | DML UPDATE | marks runs failed | moved behind write activation (§16.4); never at boot | T-26 |
| S-12 | contract-status sweep at boot (`employees.status = 'TERMINATED'` + audit rows) | DML UPDATE + INSERT | runs at every start | runs only as the scheduled job **after** write activation, on one instance (job lease) | T-26 |
| S-13 | notification scheduler run at boot; e-mail worker drain at boot | DML (notifications, outbox) | runs at every start | start only after write activation; the CRB has no deferral reader (§4.7) | T-17, T-26 |
| S-14 | `version-watcher.service.ts:27-58`: notify **all users** of the new version and upsert a `system_settings` row | DML INSERT + UPSERT | runs when the version changes (a rollback is a version change) | **removed** (no start-up notification, no settings write) | T-16, AO-NC-52 |
| S-15 | any failure is caught and logged; the app still starts | — | partial runs possible | readiness failure stops the process | T-16 |

Conclusion:
- The **CRB** performs no start-up DDL and no start-up DML (T-16: catalog and data fingerprints byte-identical across a CRB start, with synthetic data in every table).
- The **plain `1a0280f` image is unsafe** on an AO-1 database independently of payroll locks: S-7 and S-10 change historical and new data on every start, and S-14 notifies every user. This is one of the reasons it is never an approved target (§16.1). The reserved-name list (`legacy-reserved-names.json`) is kept so that AO-1 objects never collide with what the plain image would create or drop.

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

### 11.11 Test and control status (revision 2)

Every test and negative control in this document carries one of these states. A state is never claimed without its evidence.

| State | Meaning | Evidence required |
|---|---|---|
| **designed** | specified in this document (inputs, interleaving, expected result) | this document |
| **implemented** | code exists in the repository | commit sha, file path |
| **executed** | ran in an isolated synthetic environment | runner log with the build sha, PostgreSQL version, date |
| **passing** | executed and met its expected result (for a negative control: the gate failed as expected) | the log's result line |
| **pending** | not yet executed (designed or implemented) | — |

Status at revision 2: **every** AO-1 test (T-1 … T-26) and every negative control AO-NC-01 … AO-NC-66 is **designed and pending**. None is implemented or executed. The only executions of this round are the revision-2 experiments of §0.8 (tier S, recorded in `evidence/ao-1a/rev2/`) and the existing release-gate suites run for the dependency fix (`103` §17, §18), which test the RC, not AO-1.

---

## 12. Features that need application changes

| Feature (`§8` of the decision) | Status under AO-1 | Application change (AO-1B/C/D) |
|---|---|---|
| Multi-tenant isolation, tenant-aware authz, agency permissions | kept | none to the model. Readiness checks production names. O3 rows authorize by their own `tenantId` (§4.4.3). |
| Employee, candidate, workflow / pipeline | kept | G1–G4 helpers on the 40 FK-less relationships (§8.3); `employee_workflow_assignments.status` as `String` + validation |
| Attendance / payroll protection | kept; **extension locks deferred** | §9: legacy locks enforced with BD-41-B semantics and the §9.8 protocol on every payroll write; extension tables created but **disabled** until activation (§9.7, AO-D20); UI shows the legacy locks and, after activation, both |
| Employment contracts; termination docs (TW-006) | kept | `employment_contracts.id` is **uuid** (`String @db.Uuid`) and `employment_contracts."employeeId"` is **text** (`String`), both kept exactly as in production. Termination link in the new table `employment_contract_termination_links` (§4.6); the end-contract transaction is adapted (REV-058). |
| Unified profile notes (BD-32) | kept | `sourceType` nullable + read default (§4.2); **private notes in `private_profile_notes`** with isolated attachments, generic notifications and text-free audit (§4.5) |
| Document procurement (TW-005), document requirement refs (P6-2) | kept | O3 for document types, job ads, job types and stage templates (§4.4); `TYPE_DELETED` resolution on a missing type |
| Document notification muting (TW-023), configurable expiry reminders (TW-022) | kept | none |
| Notification delivery controls (TW-021), reliability / dedup (P6-1) | kept | `notification_email_outbox` modelled in Prisma (currently raw SQL); deferral per AO-D15 (§4.7); outbox event-key rule |
| Vehicle notifications (`VEHICLE_*`) | **cannot be stored in production today** (L-13) | new table `vehicle_notifications` (AO-D4 (b) approved; columns in `102A` E.1: `id`, `tenantId`, `vehicleId` (O3), `recipientUserId` (O3), `eventCode text` (one of the 9 `VEHICLE_*` codes, validated by the application), `title`, `message`, `priority`, `dedupeKey UNIQUE`, `readAt`, `createdAt timestamptz(6)`). The new notification centre merges `notifications` and `vehicle_notifications` (keyset pagination on `(createdAt, id)`). Vehicle events are **never** written to `notifications` and never as `COMPLIANCE`; no ENUM is changed. The old application and the CRB never see them, as today. |
| Note reminders (P6-3), appointments (P6-4), financial batches (P6-5) | kept | FK dispositions of §4.4; snapshot columns for O3 relationships; `privateNoteId` on reminders |
| Role / permission change history | kept | none |
| Protected file access; backup / DR | kept | the backup/restore drill covers old and new structures, plus the orphan inventory; private-note attachments under their own prefix and local root (§4.5) |
| Security improvements; all languages | kept | new 409 messages (G4, AO-D7: refused permanent deletion that would break review history), the "extension payroll locks not enabled" and "write-closed during release" messages, in every language |
| Settings and reference defaults (vehicle lookups, finance transaction types, work-history event types) | kept | read fallback to built-in defaults when a key or table is empty. **No insert at migration or start-up.** An administrator may save values through the normal settings UI. |
| Sorting by `AttendanceStatus` / `CandidateProgressStatus` | kept | explicit ordering where relied on |
| User deletion with `candidate_delete_requests.reviewedById` | changed behaviour | AO-D7 |
| Release history | new | `release_migration_history` written by the release tool only (AO-D2 (b)) |

**No feature is dropped; one is deferred.**
- **Deferred:** extension payroll locks (tenant-correct locks that fix SEC-35). Their tables ship, but creation stays disabled until the activation preconditions of §16.8 are met and approved (AO-D20). Until then production keeps today's lock behaviour.
- Decided by the product owner: FK dispositions (AO-D5: O3), private-note lifecycle (AO-D14), e-mail deferral (AO-D15 (b)), snapshot content (AO-D16, §4.4.4), user deletion with review history (AO-D7: refuse with 409).
- Vehicle notification storage (AO-D4) is a gain: today it fails.

**Why vehicle events are not stored as `COMPLIANCE` (AO-D4 option (a), rejected).** The old application, and every existing consumer of `notifications.type`, would treat them as compliance events: filters, unread counters, preferences by type, digests and the old e-mail worker's event handling. Their meaning and audience would change silently. No backward compatibility can be shown, so option (b) isolates them.

---

## 13. Risks, limitations and decisions (revision 2)

### 13.1 Risks and limitations

| # | Risk / limitation | Mitigation (revision 2) |
|---|---|---|
| R-1 | Ownership, privileges, role memberships and default privileges in production are **UNVERIFIED** (backups use `--no-owner --no-privileges`, §0.2). The application's database role is unknown (H-5). | AO-D1 approved with conditions: tier-R capture by the operator in a later authorized phase; U items reported as UNVERIFIED; the gate compares owner/ACL relatively and refuses privilege statements. |
| R-2 | All 84 references from new structures to existing tables, and the 40 FK-less production relationships, are application-enforced. Direct SQL and the plain `1a0280f` image can create dangling references. | O3 helpers with the §17 protocol, static coverage check, inventory reconciliation, read-only integrity report (§8.5). AO-D3 conditions: complete write-path coverage, concurrency, tenant isolation, transactions, documented limits. |
| R-3 | **SEC-35 stays unresolved in production** while extension payroll locks are disabled (one legacy lock row per month across all tenants). | Activation gating (§9.7); activation only after §16.8 and a separate approval (AO-D20). No existing protection is weakened. |
| R-4 | Writing back a millisecond-rounded timestamp would change a sub-millisecond value. | Only changed fields are written; test per update DTO (§10.4); gate microsecond assertion. |
| R-5 | Prisma schema drift reappears. | Gate step 8 (§11.4); `prisma migrate dev` only on local throwaway databases. |
| R-6 | Index builds lock writes; a failed concurrent build leaves an `INVALID` index. | `CONCURRENTLY`, the §11.9 recovery (ownership verification, retry, INVALID detection); pre-existing indexes never touched (AO-D11). |
| R-7 | Development and staging databases built from the dev baseline differ from production. | Rebuild test environments from the production baseline (AO-1C). |
| R-8 | Mixed `timestamp` / `timestamptz` columns in raw SQL reports. | Raw-SQL audit with explicit `AT TIME ZONE`. |
| R-9 | The orphan figures (§8.1) come from the PO. | Identity fingerprint captured by the operator (AO-D1, AO-D6); the gate verifies identity, not counts. |
| R-10 | **The plain `1a0280f` image is destructive on start-up** (S-7 back-fill, S-10 photo DELETE, S-14 all-user notification) and discloses private stage notes (L-16). | Never an approved target (§16.1); the CRB removes all of it (§11.8); deployment protection (§16.6). Preventing a person with platform permissions from deploying it remains operational (§16.7). |
| R-11 | The plain old e-mail worker sends any `PENDING` row immediately and verbatim. | Deferral table (AO-D15 (b)): deferred e-mails are never in the outbox early; generic text for private items. |
| R-12 | **Deployment of an incompatible image cannot be prevented technically by the application or the database** (H-1, H-2). Approved builds detect it (unknown sessions, epoch probe) but cannot stop it. | Approved builds go write-closed and stop jobs when they detect an unknown writer (§16.4); deployment permissions (§16.6); extension locks disabled (§9.7). |
| R-13 | Snapshots retain limited data after a parent delete. | Minimum snapshot, no names (§4.4.4). |
| R-14 | Overlap of versions during a deployment. | AO-D18: no overlap; technically enforced **between approved builds** by the epoch handshake (§16.5); the plain image is not covered (R-12). |
| R-15 | The CRB is a second code line built from `1a0280f` that must be maintained, tested and kept compatible with every later additive release. | Small, enumerated patch set (§16.3); CRB suite in the gate; scope decision AO-D22. |
| R-16 | Advisory-lock-based liveness needs session-level connections. | Direct connections today (H-5); a future connection pooler in transaction mode would break it: the release metadata check refuses such a configuration (§16.5). |
| R-17 | The payroll protocol assumes READ COMMITTED. | Runtime assertion in the helper (§9.8). |

### 13.2 Decisions AO-D1 … AO-D18: final status

| Id | Product-owner decision | How revision 2 applies it | Where |
|---|---|---|---|
| **AO-D1** | APPROVED WITH CONDITIONS | Read-only baseline from the **restored local backup**, captured by the operator in a later authorized phase (AO-1B2). Production ownership, ACLs, grants, roles and unavailable metadata stay UNVERIFIED. No production connection. | §0.7, §11.1, §14 |
| **AO-D2** | APPROVED OPTION B | Independent `release_migration_history`. `_prisma_migrations` rows, checksums and files preserved exactly; unexecuted migrations never marked applied. | §5.1, §11.2, T-20 |
| **AO-D3** | CONDITIONALLY APPROVED | Application-level integrity with complete write-path coverage (static check + inventory reconciliation), concurrency protection (§9.8, §17), tenant isolation (row-owned tenant, write-point authorization), transaction safety, documented residual limits (§8.5, R-2). | §4.4.3, §8.3, §17 |
| **AO-D4** | APPROVED OPTION B | `vehicle_notifications`; no ENUM change; never stored as `COMPLIANCE`. | §12 |
| **AO-D5** | CONDITIONALLY APPROVED | O3 for every reference to an existing table; O2 rejected. The original 4 retained FKs are assessed in the comprehensive inventory and **not** created (R-FK-1). No blanket FK approval: the 10 FKs between new tables are listed individually. | §4.3, §4.4, `102A` F |
| **AO-D6** | APPROVED | Orphan inventory in protected release evidence; exact identities; no correction, deletion, reconstruction, reassignment or backfill. | §8.2, §11.2 |
| **AO-D7** | APPROVED | Review history preserved; unsafe permanent deletion refused with 409 and a localized message. | §12 |
| **AO-D8** | APPROVED | `employment_contract_termination_links`; nothing added to or modified in `employment_contracts`; types preserved. | §4.6 |
| **AO-D9** | APPROVED | BD-41-B preserved: legacy global locks apply to historical orphans only; platform-only management; unknown ownership fails closed. | §9.3 |
| **AO-D10** | REQUIRES REDESIGN | Redesigned as the protected compatibility rollback architecture (CRB + deployment protection + activation gating). | §9.6, §9.7, §16 |
| **AO-D11** | APPROVED WITH CONDITIONS | `CONCURRENTLY` for reviewed large tables; only approved additive indexes; failure recovery, ownership verification, retry controls, INVALID detection; no pre-existing index modified or removed. | §4.3, §11.9 |
| **AO-D12** | APPROVED | Production-only objects modelled accurately in Prisma (native types, precision, defaults, nullability, physical names); limits of Prisma documented. | §7.3 |
| **AO-D13** | EXPLICITLY REJECTED | No trigger, rule, policy or interception mechanism on existing tables, including the five payroll tables; F1 removed from the architecture and kept only as a rejected historical alternative; no substitute that silently changes existing database behaviour. Revision 2 also applies this to FK internal triggers (R-FK-1; confirmation AO-D19). | §0.8.1, §4.3, §9.9, §11.3 |
| **AO-D14** | APPROVED WITH CONDITIONS | Physically separate private-note tables; isolated private storage; privacy at creation; historical notes unchanged; explicit publication creating a separate public record; no implicit publication. | §4.5 |
| **AO-D15** | APPROVED OPTION B | `notification_email_deferrals`; no early delivery during a CRB rollback (the CRB has no deferral reader); outbox definitions and behaviour preserved. | §4.7 |
| **AO-D16** | CONDITIONALLY APPROVED | Minimum snapshot with field-by-field justification, no PII duplication, authorization, retention and privacy defined. | §4.4.4 |
| **AO-D17** | REJECTED AS PROPOSED | No document-name restriction. The CRB eliminates the legacy photo deletion and every destructive start-up operation. | §11.8 |
| **AO-D18** | APPROVED | No overlap of incompatible versions during deployment or rollback; technical enforcement between approved builds (epoch handshake, write activation) and verification of stopped instances. | §16.4, §16.5 |

### 13.3 Open decisions (new in revision 2)

| Id | Question | Options | Recommendation |
|---|---|---|---|
| **AO-D19** | Does AO-D13 cover the internal triggers that a foreign key installs on an existing table? | (a) yes: no FK touches an existing table (R-FK-1, the design); (b) allow RESTRICT FKs whose parent is an existing table that no application ever deletes (`tenants`), accepting the internal triggers on it | **(a)** |
| **AO-D20** | Extension payroll locks (SEC-35 fix) | (a) stay disabled in the AO-1 release; revisit later; (b) activate after the evidence package of §16.8, accepting that keeping the plain image off production rests on platform permissions and operations (§16.7); (c) defer the feature entirely and close SEC-35 by another approved design | **(a)** now; (b) only with explicit acceptance of §16.7 |
| **AO-D21** | Candidate → employee conversion and historical stage notes | (a) **by reference**: the new application shows the candidate's historical stage notes on the employee through the existing conversion link, without copying; (b) copy inside the user-initiated conversion (private → `private_profile_notes`, public → `profile_notes`), originals untouched | **(a)** (no duplication, no PII copy). (b) only if a stable link from employee to former applicant does not exist (to be verified in AO-1D2) |
| **AO-D22** | Security scope of the CRB | (a) compatibility patches plus the security fixes the CRB needs to keep its own guarantees (§16.3 P-8: SEC-01, SEC-02, SEC-10, SEC-19, SEC-22, the stage-note and workflow read paths of SEC-09); (b) backport every open Critical/High item of `04` (approaches the RC; large); (c) no legacy-based CRB: use an approved AO-1 build in a compatibility mode as the rollback target (contradicts "based on the legacy application"; listed for completeness) | **(a)** |
| **AO-D23** | Deployment model for immutable, digest-pinned images | (a) CI builds the backend image, pushes it to a registry (DOCR, cost) and App Platform deploys **by digest**; `deploy_on_push` off; deployment rights limited to named people; (b) keep source builds and record the commit only | **(a)** for AO-1F; (b) does not meet "immutable approved images and exact digests" |
| **AO-D24** | Confirmation of UNVERIFIED production facts before AO-1F | read-only confirmation of the application role, object ownership of the tables AO-1 touches, and that no connection pooler in transaction mode is used, under a separate DB-07 authorization | request before AO-1F |

---

## 14. Phases and test plan (revision 2)

### 14.1 Phases (each needs its own, separate authorization)

Revision 1's AO-1B mixed tooling, an operator capture and the Prisma model, and could not finish before the operator acted. Revision 2 splits it, so that every phase can be completed by itself, and adds the CRB and the deployment protection as their own phases. Order of dependencies: AO-1B1 → (AO-1B2 ∥ AO-1B3) → AO-1C → (AO-1D1 ∥ AO-1D2) → AO-1E1 → AO-1E2 → AO-1F → (later) AO-1G.

| Phase | Scope | Depends on / inputs | Deliverables | Allowed file changes | Prohibited | Required validation | Completion criteria | Rollback implications |
|---|---|---|---|---|---|---|---|---|
| **AO-1A** (this, rev. 2) | analysis and design | review of rev. 1 | `101`, `102`, `102A`, `103`, `08`, `PROGRESS`, evidence | docs, `evidence/ao-1a/**` | everything else | generator determinism and reconciliation | PO review | none |
| **AO-1B1** gate foundation | catalog/data readers (SHA-256, µs, orphan identity), static SQL reviewer (§11.3), trigger/FK identity, relationship-inventory reconciliation, all 66 NCs, `additive-compat` CI step, R1 made non-executable (§11.7); run on the **synthetic** production-shaped fixture (tier S) with an **empty** AO spec | AO-1A approved | gate code + tests; operator capture script for AO-1B2 (read-only, not run) | `backend/scripts/release/**`, `backend/scripts/ci/**`, `.github/workflows/release-gate.yml` (add a step only), tests, docs | schema, migrations, app code; any database other than throwaway | all NCs fail as expected; gate green on the RC with empty spec (tier S) | NCs **passing**; CI green | none (tooling only) |
| **AO-1B2** tier-R baseline (operator) | the operator runs the AO-1B1 capture script on the **restored local backup** (AO-D1) and returns `production-baseline.json` + orphan inventory (hashes only) | AO-1B1; operator; restored backup | committed baseline + sha256; `unverified.json` | `backend/prisma/release/compatibility/*.json` | production connection; any write to the restored database; raw ids or personal data in the repository | baseline loads; gate rerun on tier R green | baseline committed and reviewed | none |
| **AO-1B3** Prisma mapping | `schema.prisma` mapped to production (AO-D12, §7.3); readiness re-based on baseline + spec | AO-1B1 (gate step 8); AO-1B2 or tier S until it exists | schema + readiness changes; Prisma diff evidence | `backend/prisma/schema.prisma`, `backend/src/**/schema-readiness*`, tests | migrations; `db push` / `migrate dev` on non-throwaway databases | Prisma diff empty against the baseline; full RC suites | diff empty; suites green | none (no DDL) |
| **AO-1C** additive migrations | AO migrations under `backend/prisma/release/ao/` for the 24 tables, 20 columns, 10 constraints/indexes on new columns, 10 new → new FKs (`102A` E/F); `ao-spec.json`; `release_migration_history` writer in the release tool; fresh-install path | AO-1B1 … B3 | migrations, spec, tool changes | `backend/prisma/release/ao/**`, release tool, spec, tests | editing `prisma/migrations/**`; any object outside the spec; triggers; FKs touching existing tables | gate green with the spec on 18.3 and 16 (tier S, then R) | gate green; T-2, T-20, T-21 passing | additive only: never reverted; the CRB must tolerate it (AO-1D2) |
| **AO-1D1** new-application adapters | O3 helpers + §17 protocol; payroll protocol §9.8 (extension locks disabled); private notes and stage-note readers; publication; deferral releaser; vehicle notifications; write-closed mode, epoch handshake, application names (§16.4–§16.5); start-up without writes | AO-1C | application code + tests | `backend/src/**`, `frontend/**`, tests | DB changes; start-up writes; bypass flags | unit, integration, concurrency (T-11, T-15, T-22, T-23), security and browser suites | suites passing; NCs passing | new app not yet deployable (needs E1) |
| **AO-1D2** CRB | the protected compatibility rollback build from `1a0280f` with the patch set of §16.3 (scope per AO-D22) | AO-1C (schema to tolerate); AO-D22 decided | CRB branch/tag, build recipe, CRB test suite | a separate CRB branch; CRB tests | any change to the database; start-up writes; reintroducing the plain image's start-up code | CRB suite; T-13, T-14, T-16, T-17, T-24 against the CRB | suites passing; CRB builds reproducibly | the CRB becomes the only approved rollback target |
| **AO-1E1** deployment protection | `release-compatibility.json`, release-control tool (`approve-epoch`, `verify-stopped`, `enable-writes`, `recover`), image pipeline per AO-D23, runbooks rewritten (§16.6) | AO-1D1, AO-1D2; AO-D23 decided | tooling, pipeline, runbooks | release tooling, CI workflow (build/push only, no deploy), docs | deploying; production credentials in CI | T-26 on synthetic two-instance drills | passing | defines how rollback is executed |
| **AO-1E2** full validation | T-1 … T-26 on 18.3 and 16; operator's Windows gate run | all above | evidence, go/no-go | evidence, docs | production | every test **passing** with evidence | release candidate | — |
| **AO-1F** production execution | migrations + deployment per the runbook | AO-1E2; **separate DB-07 authorization**; AO-D24 confirmed | release record | none | anything outside the runbook | gate on tier R immediately before; verify-stopped; enable-writes | release recorded | rollback = CRB only, schema never reverted |
| **AO-1G** (later) extension-lock activation | `EXTENSION_LOCKS_ACTIVATED` event after the §16.8 evidence | AO-1F; AO-D20 approved | activation record | none (operation) | activation without the evidence | §16.8 checklist | activation recorded | deactivation = an event; locks are released, never deleted |

### 14.2 Backward-compatibility test plan (synthetic, isolated PostgreSQL fixtures only; 18.3 and 16)

All tests are **designed and pending** (§11.11).

| # | Requirement | Test | Status |
|---|---|---|---|
| T-1 | Old app works before AO-1 | build `1a0280f` against the production-shaped fixture; smoke + CRUD suite (reference behaviour) | designed, pending |
| T-2 | AO-1 adds only approved structures | gate §11.4 (catalog, data, static, trigger and FK identity, inventory, Prisma diff) | designed, pending |
| T-3 | CRB works after AO-1 | T-1 suite against the AO-1 database **with the CRB**, including every legacy hard delete of L-10 (they succeed as before; O3) | designed, pending |
| T-4 | New app works after AO-1 | full security suite, Profile A/B acceptance, browser suite | designed, pending |
| T-5 | Rollback needs no schema revert | new app writes data in every new table → controlled switch to the CRB (§16.4) → T-3 suite; new structures and rows untouched (row hashes) | designed, pending |
| T-6 | Historical data readable by both versions | seeded historical rows (sub-millisecond, NULL-heavy, orphans, every ENUM label) read via the new app and the CRB; compared field by field | designed, pending |
| T-7 | CRUD behaviour kept | per-entity matrix, CRB vs new; differences only where a decision allows (AO-D7) | designed, pending |
| T-8 | Tenant isolation and authorization | existing tenant NCs on the AO-1 database, for the new app and the CRB, including lock, private-note and O3 tables | designed, pending |
| T-9 | Backup / restore preserves old and new structures | dump custom + plain → restore into a fresh cluster → catalog + data identical, orphan identity identical; owner/ACL not compared (tier U) | designed, pending |
| T-10 | No production service contacted | egress-denied runner, synthetic SMTP/storage stubs | designed, pending |
| T-11 | Concurrency of G1–G4 | two-transaction interleavings per relationship class, with the plain image's and the CRB's deletes as the concurrent deleter | designed, pending |
| T-12 | Gate negative controls | AO-NC-01 … AO-NC-66 each fail the gate | designed, pending |
| T-13 | Private notes under rollback | as revision 1 (list, attachments, notifications, audit, reports, outbox) against the **CRB** and the plain image (evidence only); publication only explicit; cache headers; mixed-version run between approved builds refused by the handshake | designed, pending |
| T-14 | CRB payroll enforcement | every CRB payroll write path: refused in a month locked by either source; allowed otherwise; fail closed when either source is unreadable; extension-lock creation refused while not activated (AO-NC-65) | designed, pending |
| T-15 | Payroll concurrency | the 14 deterministic cases of §9.8, new app and CRB, both directions | designed, pending |
| T-16 | Start-up safety | CRB start: catalog + data fingerprints identical (no write); plain image start: its writes recorded (positive control for S-7, S-10, S-14) | designed, pending |
| T-17 | Outbox and deferrals | old and new workers on one outbox (approved builds); deferred rows never in the outbox before `notBefore`; nothing released by the CRB; event keys ⊆ registry ∪ allowlist | designed, pending |
| T-18 | O3 relationships | every legacy hard delete of a parent with dependent new rows succeeds; references and snapshots unchanged; new app renders "deleted" | designed, pending |
| T-19 | Termination link | link created; legacy document delete leaves link + snapshot; no `employment_contracts` row changes; types unchanged | designed, pending |
| T-20 | Migration history | `_prisma_migrations` byte-identical; `release_migration_history` exact; historical files unchanged | designed, pending |
| T-21 | Failed concurrent index | forced failure → recovery drops only that index, retries; pre-existing indexes untouched | designed, pending |
| T-22 | **Tenant and authorization concurrency** (§17) | deterministic interleavings: write vs tenant reassignment, agency reassignment, employee transfer, document owner change, parent soft delete, parent hard delete, permission revocation, membership removal | designed, pending |
| T-23 | **Cross-tenant relationship negatives** | for every O3 relationship: a parent of another tenant is refused, also when the parent is moved between the optimistic read and the lock | designed, pending |
| T-24 | **Stage notes and conversion** | CRB and new app never return private stage notes to a non-author (candidate assignments, stage details, board); conversion per AO-D21 without modifying `candidate_stage_notes` | designed, pending |
| T-25 | **Vehicle notifications** | stored in `vehicle_notifications`; never in `notifications`; merged pagination; invisible to the CRB | designed, pending |
| T-26 | **Release control** | epoch handshake refuses overlap between approved builds; unknown session → write-closed; `verify-stopped` detects a live old instance; writes enabled only after `WRITES_ENABLED`; recovery after a partially failed deployment (§16.9) | designed, pending |

---

## 15. Correction matrix (revision 1, historical)

Kept as the record of revision 1. Rows C-2 (F1 fence), C-3 (4 FKs kept) and C-13 (start-up "no-ops") are superseded by §18 (C2-1, C2-2, C2-15).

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

---

## 16. Protected compatibility rollback build (CRB) and deployment protection (revision 2)

AO-D10 requires the rollback design to be rebuilt around a protected compatibility rollback build, based on the legacy application. This section defines it, the deployment protection around it, and states plainly what can and cannot be enforced on the current hosting.

### 16.1 Why the plain `1a0280f` image is not an approved rollback target

Once AO-1 has written anything, running the unmodified `1a0280f` image against the database:
- bypasses extension payroll locks (L-6, L-8) and has non-API payroll writers (L-9, L-17);
- discloses historical private stage notes (L-16);
- **deletes** documents matching the phantom-photo predicate and **inserts** deduction rows on every start (S-7, S-10), notifies every user (S-14);
- reopens the legacy security defects (L-19).

It is therefore **never** an approved deployment or rollback target, whatever a runbook says (AO-NC-48). The only approved targets are the builds listed in `release-compatibility.json` for the current epoch: the new application and its CRB.

### 16.2 Definition

The CRB is `1a0280f` plus a small, enumerated patch set (§16.3), built reproducibly from a protected branch (`crb/<release>`), with build kind `CRB` embedded at build time. It adds **no** schema object, performs **no** start-up write, and tolerates every additive structure: it does not know the new tables, writes NULL into no new column (it never names them), and its inserts satisfy the NULL-tolerant CHECKs on new columns.

### 16.3 Patch set

| # | Requirement (AO-D10) | CRB change | Test |
|---|---|---|---|
| P-1 | extension payroll-lock awareness; combined enforcement; fail closed | every payroll write path of §9.8 runs the §9.8 protocol and reads **both** lock sources with the BD-41-B rules; an unreadable source refuses the write; extension locks are read-only in the CRB (created and released only by the new application); payroll writes outside the protocol removed (start-up back-fill S-7) | T-14, T-15, AO-NC-49 |
| P-2 | tenant isolation and authorization | write-point authorization (§17) on every O3-relevant and payroll path; security backports per AO-D22 (P-8) | T-8, T-22, T-23 |
| P-3 | private-note confidentiality and protected private attachments | the CRB has no model for `private_profile_*`; its storage layer refuses keys under the private prefix; private objects live in a private location outside the CRB's static root (§4.5); `/profile-notes` requires the notes permission (SEC-19) | T-13 |
| P-4 | historical orphan protection | F-5 (payroll fail-closed for unstamped orphan records) and F-6 (orphan workflow records platform-only, no unsafe dereference) backported; no orphan is modified | T-14, T-6 |
| P-5 | no destructive start-up DDL/DML, back-fills, phantom-photo deletion, settings or seed insertion | `docker-entrypoint` migrate deploy, `runStartupMigrations`, `dropPolymorphicFkConstraints`, `healAdditiveDrift` and the version-watcher writes removed; read-only readiness, exit 1 on failure; read fallbacks for missing settings and seeds | T-16, AO-NC-51, AO-NC-52, AO-NC-62 |
| P-6 | safe handling of deferred notifications | no reader of `notification_email_deferrals`: deferred e-mails wait until the new application runs again; the outbox worker otherwise unchanged; reminder notifications for private notes are generic | T-17, AO-NC-57 |
| P-7 | private stage notes | candidate-assignments and stage-details endpoints filter private stage notes to their author (and admins per policy) and filter `deletedAt`; `deleteNote` checks the author (§4.5) | T-24, AO-NC-56 |
| P-8 | security backports (scope AO-D22; recommended (a)) | SEC-01 (login tenant), SEC-02 (document PATCH allow-list; attendance documents cannot be re-pointed), SEC-10 (attendance tenant checks), SEC-19 (notes permission), SEC-22 (overflow dates), the workflow read paths of SEC-09 that return stage notes | existing security suites ported to the CRB |
| P-9 | safe background workers and scheduled jobs | every job starts only in `WRITE_OPEN` (§16.4) and holds a job lease; boot-time runs removed (S-11 … S-13); in-app restore and database cleanup disabled (AO-NC-63) | T-26 |
| P-10 | release control | the same epoch handshake, application names, write-closed mode and unknown-session watchdog as the new application (§16.4, §16.5) | T-26, AO-NC-50, AO-NC-64 |
| P-11 | compatibility with all additive structures | CRB suite on a database containing every new table and column with data; legacy hard deletes leave O3 references dangling by design | T-3, T-5, T-18 |

### 16.4 Runtime states of an approved build (new application and CRB)

| State | Entered when | Serves | Jobs |
|---|---|---|---|
| `STARTING` | process start | nothing | none |
| `READINESS` | read-only schema and metadata check (`SET TRANSACTION READ ONLY`); failure → exit 1 | nothing | none |
| `HANDSHAKE` | epoch check (§16.5); failure → exit 1 | nothing | none |
| `WRITE_CLOSED` | handshake passed; also on any watchdog alarm | reads; every write answered 503 with a localized "maintenance" message | none |
| `WRITE_OPEN` | the latest control event for its epoch is `WRITES_ENABLED`, no other epoch is alive, and no unknown session of the application role exists | everything | started, each with a lease |
| `DRAINING` | shutdown signal | in-flight requests only | stopped first |

A watchdog repeats the epoch and session checks every 30 s and on every database reconnect. On an alarm the instance returns to `WRITE_CLOSED` and stops its jobs. Limitation: a write admitted just before the alarm completes (bounded by the request timeout); payroll writes are still protected by the §9.8 protocol between approved builds.

### 16.5 Release compatibility metadata and the epoch protocol

- **Epoch.** One epoch identifies exactly **one** approved build (revision + kind) for one schema release. Compatibility between two epochs is never assumed, so two epochs never overlap (AO-D18).
- **`release_compatibility_epochs`** (new table): `epoch`, `schemaReleaseId`, `approvedBuildRevisions`, `buildKinds`, `manifestSha256`, `approvedAt`, `approvedBy`. Written only by the release tool (`approve-epoch`), an operator action under DB-07.
- **`release_control_events`** (new, append-only): `APPROVED`, `WRITES_ENABLED`, `WRITES_DISABLED`, `VERIFY_STOPPED_PASSED`, `EXTENSION_LOCKS_ACTIVATED`, `EXTENSION_LOCKS_DEACTIVATED`, `RECOVERY`; each with actor, time and evidence hash.
- **`application_instances`** (new): observations recorded by the release tool from `pg_stat_activity` during `verify-stopped`; the application itself writes nothing at start-up.
- **Handshake** of an approved build:
  1. read the newest epoch; its own revision and kind must be listed, else exit 1 (fail-closed start-up for incompatible versions);
  2. open one dedicated session connection with `application_name = 'tw:<revision>:<epoch>:lease'` and hold `pg_advisory_lock_shared(hashtextextended('tw:release-epoch:<epoch>', 0))` for the process lifetime;
  3. for every other epoch in the table: `pg_try_advisory_lock(<its key>)`; `false` means a live process of that epoch exists → exit 1; `true` → unlock at once (§0.8.2);
  4. list `pg_stat_activity` rows of the same role whose `application_name` does not start with `tw:` → unknown writer → stay `WRITE_CLOSED` and alert (§0.8.2: names of all sessions are visible to a non-superuser).
- **All application connections** carry `application_name = 'tw:<revision>:<epoch>:<pool>'`.
- **Enabling writes**: `release-control enable-writes --epoch <e>` succeeds only after `verify-stopped` proved, read-only, that no session of another epoch and no unknown session of the application role exists, and the operator recorded the platform's deployment state (only the approved deployment active).
- **Constraint:** session-level advisory locks need direct (session) connections; a connection pooler in transaction mode is refused by readiness (pooler detection via `application_name` round-trip and `pg_backend_pid` stability), R-16.

### 16.6 Deployment protection: requirements and feasibility on the current hosting

| Requirement | Design | Enforced technically by approved builds / database | Depends on platform permissions or operations | Feasible on App Platform as deployed today (H-1 … H-6) |
|---|---|---|---|---|
| immutable approved images, exact digests | CI builds the image, records its digest in `release-compatibility.json`; App Platform deploys by digest (AO-D23) | the build verifies its own embedded revision at start-up | who may deploy, and from which source | **not today** (source builds, no registry); needs AO-D23 |
| release compatibility metadata | `release-compatibility.json` + `release_compatibility_epochs` | yes (handshake) | approving an epoch is an operator action | yes |
| deployment target allowlist | only revisions listed for the current epoch start | yes, **for approved builds** (they exit) | listing is an operator action | yes for approved builds |
| prevention of deploying incompatible legacy images | — | **no**: the plain image does not run the handshake; nothing in the database may refuse it (AO-D13, no grant changes) | DigitalOcean team roles, GitHub branch protection, `deploy_on_push` off, registry permissions | **only operationally** (§16.7) |
| verification that old instances, workers and jobs stopped | `verify-stopped`: epoch probe + `pg_stat_activity` (all jobs are in-process, H-3) | yes (detection) | platform state recorded by the operator | yes |
| explicit compatibility check before enabling writes | `enable-writes` after `verify-stopped`; `WRITE_CLOSED` until then | yes | the command is an operator action | yes |
| fail-closed start-up for incompatible versions | readiness + handshake, exit 1 | yes, for approved builds | — | yes |
| controlled activation of extension payroll locks | `EXTENSION_LOCKS_ACTIVATED` event, read inside lock creation (§9.7) | yes | the activation is an operator action after §16.8 | yes, once AO-D20 allows it |
| safe rollback without reverting the schema | rollback = new epoch for the CRB; schema untouched (additive) | yes | executing the runbook | yes |
| recovery after a partially failed deployment | §16.9 | partly (write-closed by default) | operator | yes |

### 16.7 Feasibility verdict

- **Technically enforceable:** everything that concerns **approved builds**: they refuse to start when incompatible, never overlap with another epoch, stay write-closed until writes are explicitly enabled, detect unknown writers and old instances, and enforce both lock sources with the §9.8 protocol.
- **Not technically enforceable under the policy:** keeping the **plain `1a0280f` image** (or any other unapproved build) from being deployed and connecting. It would need either a database mechanism (triggers, policies, grant or role changes: prohibited) or platform controls (permissions: operational). The approved builds detect it within one watchdog period and close themselves, but the plain image still writes during its life.
- **Therefore**, as the product owner required: the plain image is not declared a safe target, and **extension payroll locks remain disabled** (§9.7). Every other AO-1 capability is safe against the plain image's payroll behaviour because none of them creates locks the plain image would bypass; the plain image's start-up DML and stage-note disclosure (R-10) are prevented only by not deploying it, which is the operational control of AO-D23.

### 16.8 Activation preconditions for extension payroll locks (evidence package for AO-D20 (b))

1. AO-D23 (a) in place: image deployed by digest; `deploy_on_push` off; deployment rights limited to named people; the evidence is a read-only export of the app spec and team roles.
2. The platform's one-click rollback cannot reach a pre-AO deployment, or it is restricted to the same named people (evidence recorded).
3. The CRB of the current release is built, deployed once in a rehearsal, and T-3, T-14, T-15, T-16, T-24, T-26 are **passing** for it.
4. `verify-stopped` passing on production immediately before activation; the watchdog alarm wired to an operator notification.
5. The product owner explicitly accepts, in writing, the residual risk of §16.7 (a person with deployment rights could still deploy an unapproved image).
6. Activation is a `release_control_events` row; deactivation another; locks are then released, never deleted.

### 16.9 Cut-over, rollback and recovery procedures (design)

**First AO-1 cut-over** (production runs the plain `1a0280f` today):
1. Backup (both formats, `95`/`96`); DB-07 authorization.
2. Stop the application completely (archive the app, or scale it so that no instance runs); `verify-stopped` read-only: no application-role session left.
3. Run the AO migrations (additive; recorded in `release_migration_history`); gate on the result.
4. `approve-epoch` for the new build; deploy it by digest; instances start in `WRITE_CLOSED`.
5. `verify-stopped`; `enable-writes`.

**Rollback** (any time after cut-over): `disable-writes` → stop the new build → `verify-stopped` → `approve-epoch` for the CRB → deploy the CRB → `verify-stopped` → `enable-writes`. The schema is never reverted; nothing is deleted.

**Recovery after a partially failed deployment:**

| Situation | State left | Recovery |
|---|---|---|
| migration failed part-way | `release_migration_history` `FAILED`; every applied statement additive | no application is write-open; fix forward (re-run the remaining AO migrations after review) or deploy the CRB of the **previous** epoch (it tolerates the partly added structures); never drop the added objects (DB-05); the plain image stays unapproved |
| `CREATE INDEX CONCURRENTLY` failed | `INVALID` index of this release | §11.9 |
| some new instances started, others failed | started instances are `WRITE_CLOSED` | stop all, `verify-stopped`, redeploy, or roll back to the CRB |
| an instance of the wrong epoch started | it exits at the handshake | none |
| an unknown session appeared after `enable-writes` | approved instances return to `WRITE_CLOSED` | find and stop the source; `verify-stopped`; `enable-writes` again |

---

## 17. Tenant ownership concurrency and write-point authorization (revision 2)

### 17.1 Problem

Revision 1 used `SELECT … FOR KEY SHARE` on the parent. That lock conflicts only with a `DELETE` or a key update of the parent. It does **not** block concurrent non-key updates, so between the check and the commit of a write:
- the parent's tenant can be reassigned (`tenantId`), its agency changed (agency → tenant), an employee transferred, a document re-owned (`entityType`, `entityId`, `tenantId`; SEC-02 at `1a0280f`);
- the parent can be soft-deleted (`deletedAt`) or hard-deleted;
- the caller's permission can be revoked, a role changed, a membership removed or a user deactivated.

Parent existence alone never establishes authorization.

### 17.2 Authoritative ownership at the write point

- **Owner tenant** of a parent: its own `tenantId` when set, else its agency's tenant (the RC's attribution helpers); unknown → refused (fail closed), except for platform principals where the RC already allows it.
- **Write point**: the moment after the locks of §17.3 are held and before the write statement. Ownership and authorization are decided from values **re-read at that point**, never from values read earlier in the request.

### 17.3 Protocol (every O3 write, in the new application and the CRB)

1. **A1** optimistic read of the parent chain (no locks).
2. **A2** row locks in the global order of §9.8: agencies → parents (employees, applicants, documents, …) ascending, `FOR SHARE`; the target row `FOR UPDATE`.
3. **A3** tenant authorization key, **shared**: `pg_advisory_xact_lock_shared(hashtextextended('tw:tenant-authz:<tenantId>', 0))` for the row's tenant (and the parent's, if different), ascending, after all row locks and before the payroll keys.
4. **A4** re-read, with fresh statements: the parent chain (exists, not soft-deleted unless the operation allows it, owner tenant), the caller's membership in that tenant, role and permissions. Every value must match the request and the row's `tenantId`; otherwise refuse (403/404/409). If the chain changed since A1, retry once from A1.
5. **A5** write; **A6** commit (linearization point of the write).

**Changes that must serialize against writers:**

| Change | What it takes | Effect |
|---|---|---|
| tenant or agency reassignment of an employee or applicant; employee transfer | the parent row `FOR UPDATE` (plus both agencies `FOR SHARE`) | conflicts with A2 `FOR SHARE`: either the write commits first (legal under the old owner), or the write waits and A4 sees the new owner and refuses (or proceeds only if authorized for it) |
| document owner change | the document `FOR UPDATE`; the new application and the CRB refuse owner changes of attendance documents | as above |
| parent soft delete / hard delete | the parent `FOR UPDATE` / `DELETE` | as above; a later delete leaves the new row's reference retained (§17.5) |
| permission revocation, role change, membership removal, user deactivation | their own rows `FOR UPDATE`, then the **exclusive** tenant authorization key of each affected tenant | conflicts with A3: either the write commits first (it was authorized at its write point), or it waits and A4 sees the revocation |

The plain `1a0280f` image does not take these locks or keys: its own writes are not covered (R-2, R-12).

### 17.4 Actor references

`O3-actor` columns (`createdById`, `actorId`, …) are always the authenticated caller. At the write point (A4) the caller's membership in the row's tenant is active; no request may name another user as actor.

### 17.5 Invalid new orphans versus retained historical references

| Case | Treatment |
|---|---|
| a write that would reference a missing, soft-deleted (where not allowed), or other-tenant parent | **refused** (G1, A4); never stored |
| a parent deleted **later** by an authorized operation (new application within F-2, the CRB, or the plain image) | the reference is **retained** as historical, dangling by design; read as "deleted" with the approved snapshot (§4.4.4); never cleared, re-pointed or cascaded |
| historical orphans of §8.1 | untouched; inventoried by identity (AO-D6) |
| an orphan created by direct SQL | detected by the read-only integrity report; never auto-fixed |

### 17.6 Deterministic cross-tenant negative tests (T-22, T-23; designed, pending)

Each with two real connections, an advisory barrier held by the driver, and an assertion of the waiting state in `pg_locks`:
1. appointment for employee E (tenant A) while E is reassigned to tenant B: refused or committed before the reassignment; never a tenant-A appointment for a tenant-B employee created after the reassignment committed;
2. same for agency reassignment (owner via agency);
3. procurement for an applicant while the applicant is soft-deleted;
4. termination link while the document is re-owned (refused by the API) and while it is hard-deleted by the CRB;
5. reminder creation while the assignee's membership is removed;
6. financial batch while the actor's permission is revoked;
7. private note for an owner of another tenant (direct id): refused;
8. note attachment whose `tenantId` differs from the note's: refused by the composite FK (database) and by the API;
9. every O3 relationship of `102A` F with a parent id of another tenant: refused.

### 17.7 Limits

Row locks `FOR SHARE` on parents are short (one transaction) but block concurrent updates of those parents for that time; lock waits are bounded by `lock_timeout` and answered with a retryable 409. Direct SQL and the plain image are outside the protocol.

---

## 18. Correction matrix (revision 2)

| # | Revision 1 | Problem found in the review | Revision 2 | Where | Tests / NCs |
|---|---|---|---|---|---|
| C2-1 | F1 database write fence recommended, subject to AO-D13 | AO-D13 rejected | F1 removed from the architecture; kept only as a rejected historical alternative; no substitute mechanism | §9.9 | AO-NC-24, AO-NC-25 |
| C2-2 | 4 FKs to existing tables kept; `financial_records.batchId` FK counted as new → new; 3 FKs to existing tables added by design | an FK installs internal triggers on both tables (§0.8.1), on existing tables such as `tenants` and `financial_records` | R-FK-1: FKs only between new tables (10); all 84 references to existing tables are O3 | §0.8.1, §4.3, §4.4, `102A` F | AO-NC-46, AO-NC-47, AO-NC-58 |
| C2-3 | `notification_digest_items` ledger FK target "`notification_subject_ledger`" | wrong; the SQL references `notification_dedup_ledger` | corrected; checked against the migration SQL by the generator | §4.4.1, `102A` F.2 | AO-NC-59 |
| C2-4 | the four original FKs and the additional revision-1 FKs not distinguished | review: correct the distinction | `102A` F records the revision-1 disposition per row ("original 4", "rev. 1 addition") and F.2 states it | `102A` F | — |
| C2-5 | relationship list limited to the 16 FKs of the migrations | incomplete | full inventory: 94 references of all 24 new tables and 20 new columns, 17 attributes each, reconciled with the migration SQL (32 FK clauses) and a completeness check | `102A` F | AO-NC-59, AO-NC-60 |
| C2-6 | F2 compatibility build "supplementary only" | AO-D10 requires redesign | CRB as the primary rollback architecture, with its patch set, runtime states, epochs, deployment protection, feasibility verdict and recovery | §16 | T-26, AO-NC-48 … AO-NC-50, AO-NC-64 |
| C2-7 | the plain image tolerated as a fallback | an incompatible image must never be a safe target merely because a runbook forbids it | the plain image is never approved; extension locks stay disabled because its exclusion is only operational | §9.7, §16.1, §16.7 | AO-NC-48, AO-NC-65 |
| C2-8 | fast path "no extension lock → allow" before keys | first-lock race | keys first, recheck after keys, deterministic order, OLD and NEW tuples, linearization points, isolation assumption, 14 deterministic tests | §9.8 | T-15, AO-NC-53 |
| C2-9 | unlock deleted a new lock whose events reference it with RESTRICT | the delete would fail; history lost | locks are released (`releasedAt`), never deleted | §9.2 | T-14 |
| C2-10 | `FOR KEY SHARE` existence check | does not block non-key updates; existence is not authorization | `FOR SHARE` + tenant authorization key + revalidation at the write point | §4.4.3, §8.3, §17 | T-22, T-23, AO-NC-54, AO-NC-55 |
| C2-11 | historical private stage notes "pre-existing, not made worse" | the legacy endpoints disclose them; the CRB must not | CRB filters (P-7); new app filters; plain image never approved | §4.5, §16.3 | T-24, AO-NC-56 |
| C2-12 | conversion copies stage notes into note tables | a migration-free but automatic duplication | no automatic copy; by reference (recommended) or copy only inside the user-initiated conversion (AO-D21) | §4.5 | T-24 |
| C2-13 | publication "creates a new public row" (one sentence) | AO-D14 conditions | explicit, authorized, confirmed operation; attachments only if selected; no implicit path | §4.5 | T-13 |
| C2-14 | browser caches, download links not covered | review item 6 | `no-store`, short-lived per-request links, in-memory frontend state | §4.5 | T-13 |
| C2-15 | start-up: "no-ops if reserved names are respected"; AO-D17 naming restriction | AO-D17 rejected; review item 7 | complete start-up inventory (S-0 … S-15); CRB removes every write; read-only readiness; no naming restriction | §11.8, §16.3 P-5 | T-16, AO-NC-51, AO-NC-52, AO-NC-62 |
| C2-16 | deferred rows released by "the new worker" | release path under rollback unspecified | releaser only in the new application; CRB has none; premature delivery is an NC | §4.7 | T-17, AO-NC-57 |
| C2-17 | snapshots: "name, reference number, actor name, type name" | AO-D16 conditions | minimum, field-by-field table; no names, no actor snapshots | §4.4.4 | AO-NC-61 |
| C2-18 | gate: 46 NCs, F1-dependent AO-NC-24/25 | review item 8 | 66 NCs; AO-NC-24/25/46 revised; trigger and FK identity checks; inventory reconciliation | §11.3 – §11.5 | T-12 |
| C2-19 | tests listed without status | review item 8 | status taxonomy; every AO-1 test and NC designed and pending | §11.11, §14.2 | — |
| C2-20 | AO-1B mixed tooling, operator capture and Prisma model | not independently achievable | AO-1B1/B2/B3, D1/D2, E1/E2, G, each with scope, inputs, allowed changes, prohibitions, validation, completion and rollback implications | §14.1 | — |
| C2-21 | private-note `tenantId` FK to `tenants`; children FK on `noteId` only | R-FK-1; tenant consistency of children | `tenantId` O3; composite FKs `(noteId, tenantId)` between new tables | §4.5 | T-13, T-23 |
| C2-22 | termination link `contractId`/`tenantId` FKs; `documentNameSnapshot` | R-FK-1; file names can contain personal data | O3 under §17; type-name, hash and creation-time snapshots | §4.6 | T-19 |
| C2-23 | vehicle notification columns described differently from the inventory | inconsistency | §12 aligned with `102A` E.1 | §12 | T-25 |
| C2-24 | `102A` E.3 missing objects | generator treated the cast `::text` as the column `text`; mixed objects not listed | extraction fixed; 16 objects listed (10 allowed, 6 not created) | `102A` E.3 | — |
