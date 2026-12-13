# 100 — Historical orphan records: proposal for six `NOT VALID` foreign keys

**Status: PROPOSAL, awaiting approval. Nothing has been implemented.** No repository code, spec, migration or readiness rule was changed for this document. No production system was touched. A-1 to A-13 (doc 99 §5) remain pending. The new decisions are **F-1 to F-11** (§10).

Release candidate examined: `b73df95a30ca579df47f218d8dd901dcfe1adaee`. The R1 spec is unchanged at sha256 `60de91212bb94bd85057fe59f44a87643e9480b2d2728cf7d19b87bd8ec9b25b`.

All evidence below comes from synthetic databases on a local PostgreSQL 18.3 instance, with client tools 18.7. No production data, dump or credential was used.

## 1. Short answer

1. **`NOT VALID` is suitable, but only with an exception mechanism.** On its own it is not enough, because the release would still refuse to run.
   - What works already:
     - PostgreSQL enforces a `NOT VALID` foreign key on every new insert and update.
     - The 14 release migrations apply and verify with these keys in place.
     - Prisma reads the historical rows without errors.
     - `pg_dump` / `pg_restore` preserve both the rows and the unvalidated state.
   - What blocks: readiness (the release tool and the application's own startup gate) rejects every unvalidated constraint with `CONSTRAINT_NOT_VALIDATED`. The server would not start.
2. **Proposed mechanism.** An approved list of exactly six constraints in the repository, plus a record per constraint in the database: a count and a non-identifying fingerprint of exactly the rows that are allowed to violate it.
   - R1, `release-migrate verify`/`upgrade` and the application startup check compare the live violations to that record. They report the six as **`VALIDATION_PENDING`**, never as validated.
   - Any new or different violating row is a failure. Everything else in readiness stays exactly as strict as today.
3. **The historical rows cause no API errors (HTTP 500) today**, but they do affect reports and access. This is already true in production now; the proposal does not create or change it. §4 covers:
   - inconsistent attendance totals;
   - a payroll-lock gap for attachments on orphan attendance rows;
   - platform administrators seeing orphan workflow rows.

   No path lets one tenant's users see another tenant's orphan rows.
4. **Adding the keys, validated or not, changes three hard-delete behaviours.** These are A-7, already pending:
   - permanently deleting an employee deletes their attendance;
   - it is refused while the employee has a contract, and that refusal currently surfaces as HTTP 500;
   - deleting a document clears the contract's link to it.
5. **Path to full validation:** resolve each of the 10 missing parents by a separate business decision (§8), then run `VALIDATE CONSTRAINT`. The exception record disappears with it.

## 2. Reproduction and what `NOT VALID` does

### 2.1 The blocker, reproduced on a production-shaped copy

`tw_local_orph_plan` is the production schema only (as in doc 99), with no foreign keys on these columns, as in production. The fixture is `evidence/orphan-fk-proposal/synthetic-production-shape-orphans.sql`. It adds synthetic rows whose parent ids exist nowhere: 5 employees, 4 candidates, 1 document. Their parents (workflow, stages, approver) are synthetic and exist.

`reconcile-production-schema.mjs plan` at the current head (code identical to `b73df95`) gives **`BLOCKED`**, 167 checks, and exactly the reported six blockers (file `00-plan-production-shape-six-orphan-sets.json`):

| Check | Rows | Missing parents |
|---|---:|---:|
| `R1-074/orphans/attendance_records(employeeId)` | 152 | 5 |
| `R1-083/orphans/candidate_workflow_assignments(candidateId)` | 4 | 4 |
| `R1-087/orphans/employee_stage_approvals(employeeId)` | 6 | 5 |
| `R1-094/orphans/employee_workflow_assignments(employeeId)` | 3 | 3 |
| `R1-097/orphans/employment_contracts(documentId)` | 1 | 1 |
| `R1-098/orphans/employment_contracts(employeeId)` | 1 | 1 |

The employee keys overlap across tables (5 distinct employees in total), so the total is 167 rows and 10 distinct missing entities, as reported.

### 2.2 Behaviour of a `NOT VALID` foreign key (PostgreSQL 18.3, measured)

Measured on `tw_local_nv` and `tw_local_nvfull`:

| Action | Result |
|---|---|
| `ALTER TABLE … ADD CONSTRAINT … NOT VALID` with orphans present | succeeds; existing rows are not checked; `convalidated = false`; `pg_get_constraintdef` ends in `NOT VALID` |
| New row with a missing parent | **refused** (23503) |
| Update of a non-key column on an orphan row | allowed |
| Update of an orphan's key to another missing id | **refused** |
| Update of an orphan's key to an existing parent | allowed (only possible through an application edit; no API path does it, §4) |
| `ALTER TABLE … VALIDATE CONSTRAINT` while orphans remain | fails, changes nothing |
| `COMMENT ON CONSTRAINT` | works |
| Session with `session_replication_role = replica` | **bypasses the check** (inserted an orphan). This needs superuser or replication privileges. It is the reason readiness must also compare row sets (§5.5). |
| `pg_dump -Fc` → `pg_restore --exit-on-error --single-transaction` (the `scripts/dr` options) | exit 0. `convalidated = false` and the comment are preserved. Attendance has 4,923 rows with 4 orphans, and the md5 of the table is identical before and after (`e6c1ed9c…`). FK totals are 143 / 1 unvalidated on both sides. The dump writes `ADD CONSTRAINT … NOT VALID`, so the restore never tries to validate. |

### 2.3 The full release path with the six keys `NOT VALID` (feasibility run)

Run on `tw_local_nvfull`, a seeded synthetic copy. The evidence files are numbered 01 to 05.

1. **R1 plan** gives `PLANNED`, and **apply** gives `RECONCILED` (file 01; the data has no orphans at this point).
2. **`synthetic-orphan-fixture.sql`:**
   - inserts the six orphan distributions (152/5, 4/4, 6/5, 3/3, 1/1, 1/1);
   - re-creates the six keys `NOT VALID`.

   This is the state the proposal would leave after R1.
3. **`release-migrate upgrade`:** all **14 migrations `APPLIED_VERIFIED`** (file 02).
   - The guarded executor is unaffected: none of the six constraints appears in any per-migration expected catalog.
   - Neither migration that touches these tables changes the foreign-key columns: the consolidation adds columns and indexes, and `tw006` adds `terminationDocumentId`.
4. The tool still refuses: **`NOT_READY_AFTER_MIGRATION`**, with exactly six findings, all `CONSTRAINT_NOT_VALIDATED`. `verify` gives the same result (file 03).
5. **Fingerprint compare** before and after the upgrade: `IDENTICAL` across 87 tables, except the allowed `system_settings` key inserts (file 04). Orphan counts are unchanged.
6. The **exception-fingerprint prototype** (`exception-fingerprint-prototype.sql`, files 00b and 05) computes, per constraint, the rows, the missing keys, the rows with no `tenantId` and a set digest. It takes 6.7 ms on the 4,919-row attendance table.

## 3. Compatibility (requirement 2)

| Component | Effect of six `NOT VALID` keys | Change needed |
|---|---|---|
| **PostgreSQL** | Enforces new writes and on-delete actions exactly like a validated key. The only difference is that existing rows were not checked. | none |
| **Prisma 7.10.1** (runtime) | Prisma does not read `convalidated` and never validates constraints. Measured on the orphans:<br>• `findMany` / `count` / `groupBy` return or count the rows.<br>• `include` / `select` of the required parent returns **`null`** without throwing, although the TypeScript type says non-null.<br>• The relation filter `employee: { is: {} }` excludes the orphans.<br>• Updating a non-key column works.<br>• `create` with a missing parent fails with `P2003`. | none for the database. Application notes are in §4. |
| **Prisma CLI** | The release uses no `prisma migrate` and no `db push` (doc 99). | none |
| **Release migrations (14)** | All APPLIED_VERIFIED (§2.3). | none |
| **Guarded executor** | Not affected (§2.3). Its preflight still reports `NOT VALID` exactly as before for any table it does check. | none |
| **R1 reconciliation** | The plan blocks on every orphan check. Apply adds every key as validated. Recognition, which decides whether the database is in the BEFORE, RECONCILED or UNRECOGNISED state, compares exact definitions. | yes (§5.2 – §5.4) |
| **Readiness** (`src/schema/schema-readiness.ts`, used by the startup gate in `src/main.ts` and by `scripts/release/lib/readiness-check.mjs`) | `CONSTRAINT_NOT_VALIDATED`, so the release tool refuses and the server exits 1. | yes (§5.5) |
| **`lib/catalog.mjs` and the readiness catalog** | Both append `' NOT VALID'` to a definition that already ends in `NOT VALID`, giving the doubled suffix `… NOT VALID NOT VALID`. Harmless today because only `endsWith` is tested, but exact comparisons in §5 must normalise it. | yes (normalisation) |
| **Reports** (`reports.service.ts`, `report-sources.ts`, `report-tenant-scope.ts`) | Single-table attendance reports already count orphans whose `tenantId` stamp is set (§4.2). The key changes nothing here. | decision F-4 |
| **Backup/restore** (`scripts/dr`) | Preserved (§2.2). | none |
| **DR drill** (`scripts/dr/tests/secure-restore-drill.mjs`, check C1) | It asserts `recFk.endsWith('/0')`, i.e. no unvalidated foreign key. Its own synthetic database has none, so it is unaffected. A drill on a reconciled production copy would have to report the six as pending instead. | yes, small (F-11) |

## 4. Historical orphans in the application (requirement 3)

This is a read-only inventory of every code path on the five tables (file:line references are to the current head). **Every behaviour in this section exists in production today**, where these keys are absent. The `NOT VALID` keys neither cause nor fix it, except where §4.4 says so.

### 4.1 API failures

- **No path returns HTTP 500 on the historical rows today.** Prisma returns `null` for the missing parent (§3). Every read of a parent field on a reachable path is null-guarded, for example `candidate?.` in `pipeline.service.ts` (lines 1724, 1736, 1754 and 1912-1916).
- **Attendance:** list, sheet, Excel/payroll export and mutations all start from a checked, existing employee. An orphan attendance row is never returned. `PATCH`/`DELETE /attendance/:id` gives 404 for it, even for a platform administrator. The rows therefore cannot be edited or deleted through the API.
- **Contracts:** every `/employees/:employeeId/contracts` route first checks that the employee exists (`contracts.service.ts:153-162`), so a contract with a missing employee cannot be reached. A contract whose document is missing is shown with `documentLinkStatus: 'UNAVAILABLE'` (`:103`).
- **Risk for future code:** the generated types claim these parents are never null. New code that reads `record.employee.x` without `?.` would throw a `TypeError` on an orphan. Mitigation is in F-6.

### 4.2 Incorrect or inconsistent reports

- **Attendance reports:** attendance rows whose `tenantId` stamp is set are counted and summed (`workingHours`) in report runs, previews and exports, for that tenant (`report-tenant-scope.ts:41-43,67`). Rows without a stamp are counted for platform reports only.
  - The attendance sheet and the payroll/Excel export **exclude** them, because they start from existing employees. **Totals therefore disagree** between reports and the payroll export.
  - The fingerprint (§5.3) records how many orphan rows have no stamp (`rows_null_tenant`). The cut-over plan will show the real split.
- **Workflow board, stage details and stats** (`pipeline.service.ts:1684-1739, 2379-2521, 2584-2592`):
  - For platform administrators, orphan assignments are counted and shown as unnamed persons, with a broken profile link `…/applicants/undefined`.
  - Tenant users never see them.
- **`GET /workflows`, `_count.assignments`** (`pipeline.service.ts:53`): counts every tenant's assignments, orphans included. This is a pre-existing cross-tenant **aggregate** (a count, no rows), independent of the orphans. It is recorded here for completeness.
- **Dashboard approval rate** (`reports.service.ts:1735-1749`): filters by `candidate: { tenantId }`, so orphans are left out for tenants.

### 4.3 Cross-tenant access

- **Tenant users:** no path shows one tenant's orphan rows to another tenant's users.
  - Workflow assignments are filtered through the parent person (`workflow-access.policy.ts:166-174`), which an orphan never matches. Tenant users therefore see none.
  - Attendance and contracts are reached only through an existing, access-checked employee.
  - Reports and document ownership use the row's own `tenantId` stamp. An orphan stays with the tenant that created it.
- **Platform administrators** see orphan workflow rows (§4.2).
- **`employee_stage_approvals`** has no `tenantId` at all; its rows are reachable only through a visible workflow assignment.
- **Payroll-lock gap (pre-existing, highest risk).** `payroll-lock.enforcement.ts:135-149` finds the attendance row with an **inner** join to `employees`. For an orphan it finds nothing and skips the lock check (`if (!r) return;`). However, `document-access.policy.ts:365-366` (`ownerOf`) still treats the row as owned by its stamped tenant.
  - Result: users of that tenant can upload, change or delete **attachments** of an orphan attendance row in a locked payroll month.
  - The attendance row itself cannot be changed (§4.1).
  - The scope is that tenant's own historical rows, not another tenant's. The fix needs approval (F-5).

### 4.4 What the foreign keys change, validated or `NOT VALID`

- **Hard delete of an employee** (`hard-delete.service.ts:145-181`, the recycle bin's "delete permanently"):
  - attendance, stage approvals and workflow assignments are deleted by the database (CASCADE). Today they become orphans; this code path is where the historical orphans came from.
  - The delete is **refused** while the employee has a contract (RESTRICT). Measured: `violates RESTRICT setting of foreign key constraint "employment_contracts_employeeId_fkey"`.
  - The exception filters map only `P2002` and `P2025` (`http-exception.filter.ts:36-44`, `i18n-exception.filter.ts:38-46`), so the user sees **HTTP 500** instead of a clear refusal (F-3).
- **Hard delete of a document or document type** (`:247-286`): the contract's `documentId` is set to NULL by the database (measured). Today it dangles.
- **Hard delete of an applicant** (`:106-138`): their candidate workflow assignments are deleted (CASCADE). Today they become orphans.
- **System Admin cleanup** (`database-cleanup.service.ts:146-167`): deleting all employees is refused while any contract exists (RESTRICT), again shown as HTTP 500.
- **Approving a stage for one of the 3 orphan employee workflow assignments** (platform only, `pipeline.service.ts:1589-1594`):
  - Today it creates a **new orphan** `employee_stage_approvals` row, because `employeeId` comes from the URL and is never checked.
  - With the key it is refused with `P2003`, which is HTTP 500. The key thus stops the only API path that still creates orphans on these tables.

These are the release's tested semantics (A-7). A `NOT VALID` key behaves the same way as a validated one here.

## 5. Proposed design (requirements 4, 5 and 6)

### 5.1 Scope, fixed in the repository

There is one new reviewed file, `backend/prisma/release/fk-validation-exceptions.json`. It holds exactly six entries:

```json
{ "version": 1, "approval": "F-1",
  "exceptions": [
    { "constraint": "attendance_records_employeeId_fkey", "table": "attendance_records", "column": "employeeId",
      "check": "R1-074/orphans/attendance_records(employeeId)", "maxRows": 152, "maxMissingKeys": 5 },
    "… five more, with 4/4, 6/5, 3/3, 1/1, 1/1 …" ] }
```

- No other constraint can ever be accepted as unvalidated. The list cannot grow without a reviewed commit, and therefore a new release candidate.
- The maxima are the approved counts (F-1). The file holds no identifiers. It enters `release-manifest.json` like every other release file.

### 5.2 R1 plan (read-only)

- For the six listed checks, the plan reports for each constraint:
  - `rows`, `missingKeys`, `rowsWithoutTenant`;
  - `setDigest`: sha256 over the sorted row hashes; each row hash is a truncated sha256 of constraint, row id and missing key.
- It still prints **no ids**, only counts and digests. The values enter `planSha256`, so an approval binds to exactly this set.
- **The plan blocks**, as today, when:
  - any other orphan check is non-zero; or
  - a listed check exceeds `maxRows` or `maxMissingKeys`; or
  - the six keys appear in any other state.
- A non-zero listed check shows under `exceptions`, not `blockers`.

### 5.3 R1 apply (inside its single transaction)

- Under the same locks, the checks run again and must match the approved plan; otherwise apply refuses, as today.
- For each listed constraint:
  - **0 violations:** `ADD CONSTRAINT …` (validated), no exception record.
  - **> 0 violations:** `ADD CONSTRAINT … NOT VALID`, then `COMMENT ON CONSTRAINT … IS 'tempworks:fk-exception:v1 {json}'`. The JSON holds:
    - the spec sha, plan sha and release sha;
    - the counts and `setDigest`;
    - the sorted row hashes (32 hex characters each, about 5.5 KB for the 152 attendance rows);
    - the approval reference.
- A copy goes to `tempworks_reconciliation.r1_fk_exceptions` (the A-12 schema, outside `public`), for audit.
- The comment travels with every `pg_dump` (§2.2) and is readable without extra grants. No permission change is needed.
- No row is changed, deleted, created or reassigned.

### 5.4 R1 recognition

`RECONCILED` accepts `<expected definition> NOT VALID` **only** for a listed constraint with a well-formed record. Every other definition is compared exactly, as today. The doubled suffix is normalised in `lib/catalog.mjs` and in readiness.

### 5.5 Readiness: release tool and application startup, one implementation

In `schema-readiness.ts`, the constraint loop changes only for an unvalidated constraint:

- **Not in the list:** `CONSTRAINT_NOT_VALIDATED`, a failure, as today.
- **In the list:** all of the following must hold:
  - the definition, without `NOT VALID`, equals the expected one;
  - the comment record parses and matches the list entry;
  - the live violation query, run read-only, gives a row-hash set that is a **subset** of the recorded set.

  If they hold, the constraint goes to a new `validationPending` list with:
  - the constraint name;
  - the recorded and live counts;
  - `validated: false`.

  Otherwise readiness fails with one of three codes:
  - `CONSTRAINT_EXCEPTION_EXCEEDED`: a new or different violating row;
  - `CONSTRAINT_EXCEPTION_RECORD_INVALID`: the record is missing, altered or does not match;
  - `CONSTRAINT_INCOMPATIBLE`: wrong definition.
- The result carries `ready`, the unchanged `failures`, and the new fields `fullyValidated: false` and `validationPending: [...]`. **Nothing reports these six as validated.**
- **Release tool (`release-migrate verify` / `upgrade`):**
  - the outcome becomes **`OK_PENDING_VALIDATION`** instead of `OK`;
  - it is accepted only if the operator passes `--expect-pending-validation=<n>` with the exact number;
  - otherwise it refuses with `UNEXPECTED_PENDING_VALIDATION`. An unexpected pending item cannot pass unnoticed.
- **Application startup:** starts, and logs one structured warning with the six names and counts (no ids). Every other readiness failure still stops the server.
- A shrinking set, where a row was repaired or removed by an approved action, is allowed and shown as `live < recorded`. **New violations always fail.** This includes a `replica`-mode insert, which PostgreSQL itself does not stop (§2.2).

### 5.6 What stays exactly as strict

- The guarded executor, migration preflight/VERIFY, R1's other 161 checks, the A-items, and every other readiness rule are unchanged.
- No global switch, environment variable or flag relaxes validation.
- The exception exists only for the six named constraints, only up to the approved counts, and only for the recorded rows.

## 6. Effect of each `ON DELETE` action (requirement 9)

The rules below apply equally to validated and `NOT VALID` keys. They act only when an **existing** parent is deleted. Historical orphans have no parent, so no action ever reaches them. They are only affected if a parent with the same id were re-created, in which case they would attach to it again (see §7).

| Constraint | Action (release definition) | Effect when an existing parent is hard-deleted (measured) | Soft delete (`deletedAt`) |
|---|---|---|---|
| `attendance_records.employeeId` | `ON DELETE CASCADE` | **All of that employee's attendance rows are deleted.** Measured: 4,917 rows went to 0 and the 152 orphans were untouched. Payroll history for that person is lost on a permanent delete. Today these rows are kept as orphans. | no effect |
| `candidate_workflow_assignments.candidateId` | `CASCADE` | The candidate's workflow assignments are deleted, with their progress rows if those cascade from the assignment. | no effect |
| `employee_stage_approvals.employeeId` | `CASCADE` | The employee's stage approvals are deleted. | no effect |
| `employee_workflow_assignments.employeeId` | `CASCADE` | The employee's single workflow assignment is deleted. | no effect |
| `employment_contracts.employeeId` | `ON DELETE RESTRICT` | **The employee cannot be hard-deleted while any contract exists.** Measured: the delete was refused. The recycle bin and System Admin cleanup currently surface this as HTTP 500 (F-3). Contracts are never lost implicitly. | no effect |
| `employment_contracts.documentId` | `ON DELETE SET NULL` | Deleting the contract document keeps the contract and clears its link (measured). The contract then shows "document unavailable". `RESTRICT` would be the alternative (F-2). | no effect |

The soft delete, which is the normal "delete" in the user interface, never triggers any of these.

## 7. Limitations

1. **The exception only covers what is recorded.** Production keeps running without these keys until cut-over, and `hardDeleteEmployee`, `hardDeleteApplicant` and System Admin cleanup still create orphans there. If the cut-over copy has more rows than approved, the plan blocks and needs a new decision (F-7).
2. **Superuser bypass.** `session_replication_role = replica` and disabled triggers bypass every foreign key, validated or not. Readiness catches the result at the next `verify` or application start, not at the moment of the write.
3. **The record is protected only by DDL privileges.** Anyone able to change the comment can also drop the constraint. Readiness checks the record's consistency, and the audit copy in `tempworks_reconciliation` allows comparison. It is not cryptographic tamper-proofing.
4. **Row hashes are unkeyed sha256 of random ids.** They reveal nothing without the ids. Someone who already holds the ids could confirm membership, which needs database access anyway.
5. **Re-created parents.** If a missing employee, candidate or document were re-created with the same id, its orphans would attach to it again and the CASCADE/RESTRICT rules would then apply to them. Restoration from the audit log is excluded unless explicitly approved (F-10).
6. **Application behaviours in §4 remain** until F-3 to F-6 are decided. In particular, the attendance report totals and the payroll-lock attachment gap.
7. **Two to six extra read-only queries at each readiness run**, of about 7 ms on the synthetic sizes.
8. **The DR drill and doc 99 runbook expectations change** (`OK_PENDING_VALIDATION`, the expected count of 6).

## 8. Path to full validation (requirement 10)

For each of the 10 missing parents, one business decision (F-10) from these options:

- **(a) keep** the rows as permanent history, so the constraint stays pending;
- **(b) restore the parent** as an archived record from the audit history. Excluded now; needs its own approval and a separate, reviewed tool;
- **(c) move the rows** to an archive table outside the live schema. They are kept, but no longer in the live table;
- **(d) delete** them under a separate retention decision. Excluded by this request.

When a constraint's live set reaches 0, a guarded command (`reconcile-production-schema.mjs validate-exceptions`, part of the implementation) does the following:

1. re-checks under lock;
2. runs `ALTER TABLE … VALIDATE CONSTRAINT …` (SHARE UPDATE EXCLUSIVE: reads and writes continue);
3. removes the comment record;
4. marks the audit row resolved.

Readiness then reports the constraint as validated. Once all six are validated, the exception file can be emptied in a later release, and readiness is back to a plain `OK`.

## 9. Affected files (implementation scope, once approved)

| File | Change |
|---|---|
| `backend/prisma/release/fk-validation-exceptions.json` (new) and `release-manifest.json` | the six entries; manifest hash |
| `backend/scripts/release/build-reconciliation-spec.mjs` and `prisma/release/reconciliation/production-r1.json` | exception metadata on the six ADD_FOREIGN_KEY operations (new spec sha) |
| `backend/scripts/release/reconcile-production-schema.mjs` | plan: exception reporting. Apply: `NOT VALID` plus record. Recognition. `validate-exceptions` command. |
| `backend/scripts/release/lib/reconciliation.mjs`, `lib/catalog.mjs` | violation query, row hashes, set digest; doubled-suffix normalisation |
| `backend/src/schema/schema-readiness.ts` | `validationPending`, the three new failure codes, `fullyValidated` |
| `backend/scripts/release/lib/readiness-check.mjs`, `release-migrate.mjs` | `OK_PENDING_VALIDATION`, `--expect-pending-validation` |
| `backend/src/main.ts` | one warning log line for pending validation |
| `backend/scripts/dr/tests/secure-restore-drill.mjs` | report pending items separately (F-11) |
| `backend/scripts/release/tests/reconciliation-selftest.mjs`, release-tool self-tests | tests X-1 to X-15 below |
| docs 95, 96, 97, 99, PROGRESS | runbook expectations |
| optional, only if F-3 / F-5 are approved: `http-exception.filter.ts`, `i18n-exception.filter.ts` (`P2003` → 409); `payroll-lock.enforcement.ts` (fail closed for orphan rows) | application fixes |

**Not changed:** the 14 migrations, the guarded executor, `schema.prisma`, every `ON DELETE` rule, permissions, and the data.

**Tests (requirement 8)**, on PostgreSQL 18.3 with the six synthetic distributions (`synthetic-production-shape-orphans.sql`):

| Test | Expected result |
|---|---|
| X-1 | the plan gives `PLANNED`, with 6 exceptions and no ids in the output |
| X-2 | a seventh orphaned relation → `BLOCKED` |
| X-3 | one row above `maxRows` → `BLOCKED` |
| X-4 | apply → six `NOT VALID` with records; every other key validated; compare `IDENTICAL` |
| X-5 | 14 migrations → `OK_PENDING_VALIDATION` with `--expect-pending-validation=6` |
| X-6 | the same without the flag → refused |
| X-7 | new orphan inserted in `replica` mode → `CONSTRAINT_EXCEPTION_EXCEEDED`, and the server refuses to start |
| X-8 | an orphan row's key swapped for another missing id → `CONSTRAINT_EXCEPTION_EXCEEDED` |
| X-9 | one recorded row removed → still ready; pending count shrinks |
| X-10 | comment altered or removed → `CONSTRAINT_EXCEPTION_RECORD_INVALID` |
| X-11 | `NOT VALID` on an unlisted key → `CONSTRAINT_NOT_VALIDATED` |
| X-12 | `pg_dump` / `pg_restore` → identical rows, same readiness |
| X-13 | `validate-exceptions` after resolution → validated, record removed, plain `OK` |
| X-14 | application start → starts, with one warning |
| X-15 | apply again → `ALREADY_RECONCILED` |

Each test also has a negative control.

## 10. Decisions required before implementation

| # | Decision | Recommendation |
|---|---|---|
| **F-1** | Allow `NOT VALID` for exactly the six constraints, capped at 152/5, 4/4, 6/5, 3/3, 1/1, 1/1 (rows / missing parents), as measured on the restored backup. | approve |
| **F-2** | Keep the release's `ON DELETE` rules (§6): CASCADE for attendance and the three workflow tables, RESTRICT for `contracts.employeeId`, SET NULL for `contracts.documentId`. Changing any rule, for example attendance to RESTRICT to protect payroll history, changes `schema.prisma` and needs a new migration and RC. | keep for this release; review attendance separately |
| **F-3** | Hard-delete refusals (`P2003`) currently give HTTP 500. Map them to 409 with a clear message, or accept 500 for now. | small fix, 409 |
| **F-4** | Attendance reports count stamped orphan rows, while the sheet and payroll export do not. Keep, exclude or flag. | keep for now (equals today); decide with F-10 |
| **F-5** | Payroll-lock gap for attachments on orphan attendance rows (§4.3). Fix it fail-closed, using the row's own stamp, or accept it. | fix |
| **F-6** | Platform visibility of orphan workflow rows, and a guard against unguarded parent dereferences in new code (lint or review rule). | accept visibility; add the review rule |
| **F-7** | Orphan growth before cut-over: freeze "delete permanently" and System Admin cleanup until cut-over, or accept re-approval if the cut-over plan shows more rows. | freeze, and re-run the plan on the cut-over copy |
| **F-8** | Store the exception record as a constraint comment plus an audit row in `tempworks_reconciliation` (A-12), with hashed row ids. | approve |
| **F-9** | The outcome `OK_PENDING_VALIDATION` with `--expect-pending-validation=6`, and application start with a warning. | approve |
| **F-10** | Long-term handling of each of the 10 missing parents (§8: keep / restore as archived / archive the rows / retention deletion), plus an owner and a target date. | decide after go-live |
| **F-11** | The DR drill and runbooks (docs 95 – 99) report the six as pending, not validated. | approve |

## 11. Alternatives considered

| Alternative | Why not preferred |
|---|---|
| Leave the six keys out (as in production) plus a readiness exception for "missing constraint" | No protection at all against new orphans. The hard-delete paths keep producing them. Weaker than `NOT VALID`. |
| Trigger-based checks | Duplicates what PostgreSQL does natively. Triggers are not in the release catalog and are also bypassed in `replica` mode. |
| Partial or filtered constraint | PostgreSQL has no partial foreign keys. |
| Move the orphan rows to an archive table before R1 | Preserves the data but removes it from the live tables; this is a data decision (F-10 option c), not a schema one. |
| Restore or fabricate the missing parents | Excluded by the request. |
| Relax the orphan check or the readiness rule globally | Excluded by the request. |

## 12. Evidence (`evidence/orphan-fk-proposal/`, synthetic only)

| File | Content |
|---|---|
| `00-plan-production-shape-six-orphan-sets.json` | R1 plan on the production shape with the six distributions: `BLOCKED`, the six blockers |
| `00b-exception-fingerprint-production-shape.txt` | prototype fingerprint on that database |
| `01-plan-before-orphan-injection.json` | plan `PLANNED` on the seeded copy used for the full path |
| `02-upgrade-14-migrations.json` | 14 / 14 `APPLIED_VERIFIED`; outcome refused only on readiness |
| `03-verify-readiness.json` | `NOT_READY`: exactly six `CONSTRAINT_NOT_VALIDATED` |
| `04-compare-before-after-upgrade.json` | `IDENTICAL` (87 tables; `system_settings` allowed) |
| `05-exception-fingerprint-prototype.txt` | fingerprint after the upgrade |
| `synthetic-production-shape-orphans.sql`, `synthetic-orphan-fixture.sql`, `exception-fingerprint-prototype.sql` | the fixtures and the prototype query |
