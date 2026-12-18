# 100 — Historical orphan records: six `NOT VALID` foreign keys (F-1 – F-11 approved, implemented)

> **2026-12-16 — BINDING ADDITIVE-ONLY DATABASE POLICY (`101`).** The product owner decided that the existing production database is authoritative (DB-01 … DB-07).
> - **R1 reconciliation (`99`) is NOT APPROVED. A-1 … A-13 are NOT APPROVED** as a migration package.
> - **Do not run** any R1 step (`reconcile-production-schema.mjs plan|apply|validate-exceptions`). Do not run `release-migrate upgrade` with the 14 pending migrations against production or a restored production copy.
> - The additive-only release path **AO-1** replaces R1. Analysis and design: `102` / `102A` (phase AO-1A, for review). Implementation phases are not yet authorized.
> - Every R1, reconciliation, NOT VALID-exception or 14-migration step below is **historical, kept for traceability only: NOT APPROVED – DO NOT RUN**.
> - **F-decisions under AO-1 (`102` §8.2):** F-1 (six `NOT VALID` FKs on existing fields) is **withdrawn** from the release path. F-8 and F-9 are **redesigned** (read-only orphan inventory; readiness `OK` for application-enforced relationships). F-2 … F-7, F-10 and F-11 are **kept**. Actual missing parents on the restored backup are 3 / 4 / 3 / 3 / 1 / 1 (167 references).

**Status: APPROVED 2026-12-13 with binding modifications, and IMPLEMENTED on the branch (not deployed).** The product owner approved F-1 to F-11 with the modifications in §0. They are implemented, tested and documented. The current release candidate is **`ff368fc3991983db1a12d9faf2803ce1fb677dd3`** (2026-12-16, §13.8: X-12 self-test password handling, test tooling only), on top of **`8a130bc51a9e313abdc603863d455528ae0f158b`** (R1 spec sha256 **`25fe37795e06bb1db1807c13ed7b98cb29fbbefdbe000a3255727150be8181d2`**, 173 checks, 172 operations).

- **Not done, by instruction:**
  - no production system was touched and no production data, dump or credential was used;
  - the freeze (F-7) is not activated;
  - no database grant or role was changed (F-8: §15 is a proposal);
  - no historical row was deleted, changed, reassigned or restored, and no parent was fabricated.
- **Still pending:** A-1 to A-13 (doc 99 §5), the actual reconciliation of the restored production copy and of live production. This approval covers the F-decisions only.
- **Scope of the evidence:** synthetic databases only, on local PostgreSQL 18.3 (§14).
- **Sections:**
  - §0 to §1 and §13 to §17 describe the approved, as-built state.
  - §2 to §12 are the proposal-time analysis, kept unchanged as the record of what was approved. Where they describe a behaviour as "today", §13 says what changed.

## 0. Decision register (F-1 – F-11, approved 2026-12-13)

| # | Decision as approved (binding modifications in bold) | Implementation (§13) | Evidence (§14) |
|---|---|---|---|
| **F-1** | Six scoped `NOT VALID` exceptions, capped at 152/5, 4/4, 6/5, 3/3, 1/1, 1/1 (rows / missing parents). **The exact violating set and its deterministic fingerprint are bound to the plan sha256. Any unapproved relationship, and any additional invalid reference, is rejected. A relationship with no violation gets a fully validated key. Every other FK check stays strict.** | `fk-validation-exceptions.json` (in the release manifest); R1 plan / apply / recognition; readiness | X-1, X-1b, X-2, X-3, X-3b, X-4, X-11 |
| **F-2** | **Modified:** an employee with historical employment records is **never permanently deleted**. This covers attendance, absences and leave included; employment contracts; financial records and their transactions, soft-deleted ones included. Soft delete and archiving stay available. **Scope:** recycle bin, direct deletion services, bulk operations and System Admin cleanup. **Transactional and concurrency-safe** (not check-then-delete). The `ON DELETE` rules are unchanged, contract document `SET NULL` included. | `employee-history-protection.ts`; `hard-delete.service.ts` (row lock `FOR UPDATE`, then count, then delete, in one transaction; the only employee permanent-delete path, as no bulk endpoint exists); `database-cleanup.service.ts` (one transaction, table locks); recycle-bin preview shows `blocked`; finance creation re-checks the locked employee. No schema, FK or migration change was needed. | D100-F2-HISTORY-01, -NOHISTORY-01, -RACE-ATTENDANCE-01, -RACE-FINANCE-01, -CLEANUP-01 |
| **F-3** | Foreign-key refusals (`P2003`, `23503`, `23001`) → **HTTP 409** with a localized business message. **No SQL, constraint name, personal data or database detail in the response. Unrelated database failures are not turned into 409.** | `referential-integrity.ts` + `i18n-exception.filter.ts` (`GENERIC.REFERENCED_RECORDS`, 6 locales) | D100-F3-FK-409-01; self-test `historical-orphans` (mapping and non-mapping) |
| **F-4** | **Modified:** every orphan attendance record is kept. **Orphans are excluded from employee-based attendance and payroll totals, and shown separately (count, hours) as historical orphan records with an explanation, never in a payable total. This holds across previews, runs, exports, dashboards and attendance summaries. Records without reliable tenant ownership are never shown to ordinary tenant users.** | `historical-orphans.ts`; `reports.service.ts` (both engines: preview, run, Excel/PDF/Word export); `ReportsDashboard.tsx` note; i18n. Attendance sheet, timesheets and the payroll export already excluded them (§13.4). | D100-F4-REPORT-TENANT-01, -PLATFORM-01, -EXPORT-01 |
| **F-5** | **Fixed fail-closed:** attachments on an orphan attendance record follow the record's **own tenant stamp and date**. Employee, tenant and legacy global locks all apply. **When ownership or lock applicability cannot be established: refused.** Covers create, replace, modify and delete on every path; authorization and tenant isolation are unchanged. | `payroll-lock.enforcement.ts` (`LEFT JOIN`, orphan branch, `ATTENDANCE.HISTORICAL_RECORD_LOCK_UNVERIFIABLE`) | D100-F5-ORPHAN-LOCK-01, -LEGACY-LOCK-01, -UNOWNED-01, -CROSS-01; `attendance-lock` self-test |
| **F-6** | **Modified:** workflow records of a missing person are **visible to platform administrators only**, labelled as a deleted candidate or employee, with **no profile link**. Unauthorized tenant users never see them. Person-dependent operations are **refused with a business error (409), never HTTP 500**. Includes regression coverage and a **review rule against unguarded parent dereferences**. | `workflow-orphan.ts`; `pipeline.service.ts` (board, stage details, candidates, mutations); two frontend pages; `scripts/nullable-parent-deref-check.mjs` (`npm run parent-deref:check`, part of the CI static checks) | D100-F6-BOARD-01, -MUTATION-01; review-rule self-test |
| **F-7** | **Prepared, not activated:** an enforceable backend freeze of permanent deletion and destructive System Admin cleanup. **It is activated only by a separate operational instruction. At cutover the plan is repeated on the fresh final backup; any increase or changed set needs explicit review and approval.** | `destructive-operations-freeze.ts`. Variable `TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS`: shipped unset (off), unknown values fail closed. Procedure in §16. | self-test `historical-orphans` (freeze) |
| **F-8** | Exception record = constraint comment **plus a protected audit row** in `tempworks_reconciliation`, consistent with each other. **Bound to release sha, spec sha, plan sha, constraint definition and approval reference.** The fingerprint detects changes to row identity, missing parent references and tenant ownership: deterministic, sha256, no raw ids or personal data. **The application role must not be able to change it.** A missing, inconsistent or modified record makes readiness fail. Grants or role changes are proposed separately. | R1 apply writes both; readiness checks both, plus the run row. Readiness reports `modifiableByCurrentRole`. **Grant proposal §15 (needs separate approval).** | X-8, X-10, X-10b, X-10r |
| **F-9** | Outcome `OK_PENDING_VALIDATION`. **The operator acknowledges the actual count (6). Start-up only when every pending constraint matches the approved mechanism. Never reported as validated. One structured start-up warning. Unexpected constraints or sets rejected. No global bypass switch. Later guarded validation supported.** | `release-migrate --expect-pending-validation=<n>` (checked before anything is applied, and again after); `main.ts` warning; `validate-exceptions` | X-5, X-6, X-6b, X-7, X-9, X-13, X-13b, X-14; real start §14.3 |
| **F-10** | **Orphans stay unchanged.** The 10 missing parents are **not** restored, deleted, archived or reassigned. Long-term handling is a **post-production follow-up** (§17). | none (by decision) | X-4 / X-5b: every orphan row unchanged |
| **F-11** | **Backup / DR preserve** every record, the `NOT VALID` state, comments, audit records, fingerprints, precision archive and reconciliation history. **SQL export and custom pg formats are validated. A restored database gives the same readiness result.** | `backup.service.ts` (`tempworks_reconciliation` in the in-app restore); DR drill C1 accepts exactly the source's approved pending set | X-12 (4 formats); DR drill §14.6 |

**Unchanged by these decisions:** the 14 release migrations, the guarded executor, `schema.prisma`, every `ON DELETE` rule, permissions and roles, and the data.

## 1. Short answer (as built)

1. **R1 now plans and applies the production shape.** For the six approved relationships only:
   - the plan reports the exact violating set (counts and a set digest, no ids). The set enters `planSha256`, and it blocks above the approved maxima or on any other orphan;
   - apply adds those keys `NOT VALID` with an exception record, and every other key validated;
   - no row is changed.
2. **The release tool and the server both start,** and both report the six as **pending validation**, never as validated:
   - `release-migrate upgrade|verify --expect-pending-validation=6` gives `OK_PENDING_VALIDATION`;
   - the server logs one structured warning (`schema.validation-pending`, count 6).
   - Any new, changed or unrecorded orphan, an altered or missing record, or a seventh unvalidated key stops both, with no switch to bypass them.
3. **The application handles the historical rows safely:**
   - an employee with history can no longer be permanently deleted, also under concurrency (F-2);
   - FK refusals are 409 (F-3);
   - reports keep orphans out of totals and show them separately (F-4);
   - orphan attachments follow payroll locks, fail-closed (F-5);
   - workflow orphans are platform-only, labelled and read-only (F-6).
4. **Before cutover**, the freeze can be switched on by a separate instruction (F-7). At cutover the plan is repeated on the final backup, and an unexpected increase blocks it.
5. **Remaining items for separate approval:**
   - the narrowed application role (F-8, §15);
   - A-1 to A-13 and the actual reconciliation;
   - the follow-up for the 10 missing parents (F-10, §17).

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

> **As built:** this section is the proposal-time inventory. F-3 to F-6 changed the behaviours it describes as "today": the HTTP 500 on refused deletes, report totals, the payroll-lock attachment gap and workflow orphan visibility. See §13.2 – §13.6.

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

> **As built:** implemented as described, with the approved modifications of F-8 (audit row, run binding, definition hash) and F-9 (pre-apply acknowledgement check). See §13.1.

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

## 7. Limitations (at proposal time)

> **As built:** the current limitations are in §18. Items 1 and 6 below are resolved by F-2 to F-7.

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

## 9. Affected files (proposal-time estimate)

> **As built:** the exact changed-file list is in §13.7.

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

## 10. Decisions as proposed (approved 2026-12-13 with modifications: §0)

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

## 13. Implementation (as built, RC `8a130bc51a9e313abdc603863d455528ae0f158b`)

### 13.1 Release tooling (F-1, F-8, F-9, F-11)

- **`backend/prisma/release/fk-validation-exceptions.json`** (new). Holds the six entries, with:
  - the approval reference (`F-1`), approval date and scope;
  - the maxima;
  - ownership columns (the tenant stamp; `stageId` for `employee_stage_approvals`, which has no tenant).

  It is a release file. Its sha256 is in `release-manifest.json`, and readiness refuses a changed file (`RELEASE_FILES_INCONSISTENT`).
- **R1 spec** (`production-r1.json`, regenerated by `build-reconciliation-spec.mjs`; sha256 `25fe3779…81d2`):
  - six `orphan-set` checks next to the six existing `orphans` checks (173 checks);
  - exception metadata on the six `ADD_FOREIGN_KEY` operations (172 operations).
- **`reconcile-production-schema.mjs`:**
  - **`plan`** (read-only) gives, per approved relationship:
    - `rows`, `missingKeys`, `rowsWithoutTenant`;
    - `setDigest`, the sha256 over the sorted row hashes. A row hash is the sha256 of the constraint, row id, missing parent key and ownership columns.

    These values enter `planSha256`. **`BLOCKED`** (`EXCEEDS_APPROVED_MAXIMUM`) applies above `maxRows` or `maxMissingKeys`, or on any orphan in any other relationship. The output carries no id or key.
  - **`apply`** recomputes the plan in its transaction, where the hash must match, and then:
    - adds each of the six keys `NOT VALID` (validated when it has no violation);
    - writes `COMMENT ON CONSTRAINT … IS 'tempworks:fk-exception:v1 {canonical json}'`;
    - writes the identical record to `tempworks_reconciliation.r1_fk_exceptions` with its sha256. The record holds: format, constraint, table, column, referenced table, `definitionSha256`, approval, release sha, spec sha, plan sha, counts, `setDigest` and the sorted row hashes;
    - changes no data row.
  - **`validate-exceptions`** (F-9, later): for one constraint whose live violations are 0, and only with `--approve-validation=<constraint>`, it re-checks under lock, runs `VALIDATE CONSTRAINT`, removes the comment and marks the audit row resolved. While violations remain it changes nothing.
- **`src/schema/schema-readiness.ts`** (shared by the server start-up and the release tool). An unvalidated foreign key is accepted only if **all** of these hold:
  - it is listed;
  - its definition is exactly the expected one;
  - the comment record is present, canonical and bound to the approval, spec, plan, release and definition;
  - exactly one open audit row equals it;
  - its reconciliation run exists;
  - every live violating row hash is in the recorded set.

  Then it is reported in `validationPending` with `validated: false`. Otherwise readiness fails with one of: `CONSTRAINT_EXCEPTION_EXCEEDED`, `CONSTRAINT_EXCEPTION_RECORD_MISSING`, `CONSTRAINT_EXCEPTION_RECORD_INVALID`, `CONSTRAINT_EXCEPTION_AUDIT_MISMATCH`, `CONSTRAINT_EXCEPTION_AUDIT_UNREADABLE`, `CONSTRAINT_NOT_VALIDATED` (unlisted) or `CONSTRAINT_INCOMPATIBLE`. `fullyValidated` is `true` only with no pending item.
- **`release-migrate.mjs`:**
  - `PENDING_VALIDATION_PREFLIGHT` runs before anything is applied;
  - the outcome is `OK_PENDING_VALIDATION` only with `--expect-pending-validation=<exact count>`; otherwise `UNEXPECTED_PENDING_VALIDATION`;
  - plain `OK` is given only when fully validated.
- **`src/main.ts`:** after readiness succeeds, one warning line with the JSON event `schema.validation-pending`. It holds the count and, per constraint, the name, table, `validated:false`, approval, recorded and live rows, and `modifiableByCurrentRole`. No id or key.
- **`src/backup/backup.service.ts`** (F-11): the in-app data restore now also truncates and restores `tempworks_reconciliation`, so a restored database keeps the same records and history.
- **`scripts/dr/tests/secure-restore-drill.mjs`** (F-11), check C1: an unvalidated foreign key on the restored side is accepted only if the source's set is identical and every one is approved. Each comment's md5 must be equal. Before this change C1 required 0.

### 13.2 Permanent deletion (F-2) and its errors (F-3)

- **`src/employees/employee-history-protection.ts`** (new):
  - **`lockEmployeeForPermanentDelete(tx, id)`** takes `SELECT … FOR UPDATE` on the employee row and then counts:
    - attendance records (every status: absences and leave are attendance records);
    - employment contracts;
    - financial records of the employee, soft-deleted included. Deductions and attachments belong to these.

    If any exist it refuses with 409 `EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY`, with counts as parameters. The delete follows **in the same transaction**.
  - **Concurrency:**
    - An attendance or contract insert takes `FOR KEY SHARE` on the employee through its foreign key. That conflicts with `FOR UPDATE`, so a concurrent insert either commits first and is counted, or waits and then fails because the employee is gone. It is never lost silently.
    - Financial records have no foreign key, being polymorphic. Their creation (`financeWrite` → `employeeOwners(…, lock)`) locks the employee row `FOR SHARE` and now refuses a missing employee with 404 `EMPLOYEE.NOT_FOUND`. Before, it could create a record for a deleted employee.
  - **`lockAndAssertNoEmployeeHistory(tx)`** (System Admin cleanup) takes `LOCK TABLE employees, attendance_records, employment_contracts, financial_records IN SHARE ROW EXCLUSIVE MODE` with a 15 s lock timeout. If any employee would lose history it refuses with 409 `RECYCLE_BIN.CLEANUP_PROTECTED_HISTORY`.
- **`src/recycle-bin/hard-delete.service.ts`:** the employee branch locks and checks before its delete. It is the only permanent-delete path for an employee: `DELETE /recycle-bin/EMPLOYEE/:id`. There is no bulk permanent-delete endpoint; the UI deletes one record at a time. The only bulk path is the System Admin cleanup, covered next.
- **`src/recycle-bin/database-cleanup.service.ts`:** the whole cleanup is now **one transaction**: the lock, the check, then the deletes. Before, it ran separate statements and could stop half-way.
- **`src/recycle-bin/recycle-bin.service.ts`:** the hard-delete preview shows `blocked` with the counts (read-only, informational; the guard is the locked check above).
- **No foreign-key, Prisma schema or migration change was needed** (the F-2 condition). The `ON DELETE` rules are unchanged. The CASCADE on `attendance_records.employeeId` can no longer remove history through the application, because the delete is refused first.
- **F-3:**
  - **`src/common/errors/referential-integrity.ts`** recognises only `P2003`, and `P2010` / driver-adapter errors whose original code is `23503` or `23001`. Every other database error keeps its previous handling, 500 included.
  - **`i18n-exception.filter.ts`** maps those to 409 `GENERIC.REFERENCED_RECORDS`: "This change conflicts with related records …". The response carries no constraint, table, SQL or value. Localized in 6 locales.

### 13.3 Freeze (F-7)

`src/common/destructive-operations-freeze.ts`, used by `hard-delete.service.ts` (`permanent-delete`), `database-cleanup.service.ts` (`database-cleanup`) and the recycle-bin preview:

- with `TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS=true|1` it refuses with 409 `GENERIC.DESTRUCTIVE_OPERATIONS_FROZEN`;
- unset, empty, `false` or `0`: off (the default);
- any other value: frozen (fail closed) with a warning.

Soft delete, archive and restore are not affected. Procedure: §16.

### 13.4 Reports (F-4)

- **Inventory:** orphan attendance rows reach totals only through the report engine's `attendance` source, in both engines (legacy and tenant-safe). The attendance sheet, timesheets, the attendance Excel/payroll export and the attendance summaries read employees first and already exclude them. No dashboard widget reads attendance, and no payroll computation reads report totals.
- **`src/reports/historical-orphans.ts`** (new): the orphan rule for `attendance_records` → `employees`, built as `EXISTS` / `NOT EXISTS` on the parent row.
- **`src/reports/reports.service.ts`:** in both engines, for preview, run and export:
  - the rows and totals carry `AND EXISTS (employee)`;
  - a separate aggregate (`count`, `sum(workingHours)`, unstamped count) with `NOT EXISTS (employee)` under the **same tenant scope** is returned as `historicalOrphans`, with the code `REPORT.HISTORICAL_ORPHANS_SEPARATE` and an explanation.
  - **Tenant callers** get only the aggregate of rows stamped with their own tenant: no row, no id.
  - **Unstamped orphans** (no reliable owner) are counted only for platform callers (`withoutTenantOwnership`).
  - Excel, PDF and Word exports add the same note below the table. The values are never in the table or its totals.
- **`src/app/pages/reports/ReportsDashboard.tsx`:** a note under preview and run results (`report-historical-orphans`). i18n is in 6 locales, frontend and backend.

### 13.5 Payroll locks for orphan attachments (F-5)

`guardAttendanceRecordMutation` (`payroll-lock.enforcement.ts`) is called for attachment upload, replace, metadata change and delete (`document-access.policy.ts`, `documents.service.ts`). It now uses a `LEFT JOIN` to `employees`. For an orphan record:

- the employee lock (its `employeeId`), the tenant lock of the **record's own stamp** and the legacy global lock all apply;
- a record **without a stamp** is refused with 409 `ATTENDANCE.HISTORICAL_RECORD_LOCK_UNVERIFIABLE`, even for a platform administrator;
- a failed lookup is refused, as before.

For a live employee, a record stamp that differs from the employee's tenant now adds that tenant's lock; it can only add locks. Document authorization and tenant isolation are unchanged and run before this check.

### 13.6 Workflow orphans (F-6)

- **`src/pipeline/workflow-orphan.ts`** (new): the label (`DELETED_CANDIDATE` / `DELETED_EMPLOYEE`, `profileLink: null`), the visibility rule (platform only) and 409 `WORKFLOW.PERSON_MISSING`.
- **`pipeline.service.ts`:**
  - board, stage details and stage candidates drop orphan rows for tenant callers, and label them for platform callers; counts follow the visible rows;
  - removing an assignment, approving a stage, moving or advancing progress, and removing an employee workflow refuse with `WORKFLOW.PERSON_MISSING` when the person is missing.
- **Frontend:** `WorkflowBoardPage.tsx` and `WorkflowStageDetailsPage.tsx` show the label, with no link and no action buttons.
- **Review rule:** `scripts/nullable-parent-deref-check.mjs` (`npm run parent-deref:check`, part of the CI static checks) flags an unguarded `.candidate.` / `.employee.` / `.applicant.` dereference in the pipeline, attendance, contract and report services. An intended one needs `// @nullable-parent-reviewed: <reason>`.

### 13.7 Exact changed-file list (`742afeb` → `8a130bc`, 56 files, +2,560 / −244)

| | File | Purpose |
|---|---|---|
| A | `backend/prisma/release/fk-validation-exceptions.json` | F-1: the six approved exceptions |
| M | `backend/prisma/release/reconciliation/production-r1.json` | F-1: regenerated spec (orphan-set checks, exception metadata) |
| M | `backend/prisma/release/release-manifest.json` | manifest hashes (spec, exception list, readiness) |
| M | `backend/scripts/dr/tests/secure-restore-drill.mjs` | F-11: C1 pending-set rule |
| M | `backend/scripts/operations/phase7b-readonly/lib/pack.mjs` | read-only pack: same doubled-suffix normalisation |
| M | `backend/scripts/release/build-reconciliation-spec.mjs` | F-1: spec generator |
| M | `backend/scripts/release/lib/catalog.mjs` | `NOT VALID` suffix normalisation |
| M | `backend/scripts/release/reconcile-production-schema.mjs` | F-1/F-8/F-9: plan, apply, recognition, validate-exceptions |
| M | `backend/scripts/release/release-manifest.mjs` | manifest: exception list |
| M | `backend/scripts/release/release-migrate.mjs` | F-9: `--expect-pending-validation`, `OK_PENDING_VALIDATION` |
| A | `backend/scripts/release/tests/orphan-exception-selftest.mjs` | X-1 – X-15 |
| M | `backend/scripts/release/tests/reconciliation-selftest.mjs` | runs X-tests; NC-1 moved; `--pg-bin` |
| M | `backend/scripts/release/tests/reconciliation.test.mjs` | unit tests for the spec changes |
| M | `backend/src/attendance/payroll-lock.enforcement.ts` | F-5 |
| M | `backend/src/backup/backup.service.ts` | F-11: in-app restore includes `tempworks_reconciliation` |
| A | `backend/src/common/destructive-operations-freeze.ts` | F-7 |
| A | `backend/src/common/errors/referential-integrity.ts` | F-3 |
| M | `backend/src/common/i18n/i18n-exception.filter.ts` | F-3 |
| A | `backend/src/employees/employee-history-protection.ts` | F-2 |
| M | `backend/src/finance/finance.service.ts` | F-2: no financial record for a missing employee |
| M | `backend/src/main.ts` | F-9: start-up warning |
| M | `backend/src/pipeline/pipeline.service.ts` | F-6 |
| A | `backend/src/pipeline/workflow-orphan.ts` | F-6 |
| M | `backend/src/recycle-bin/database-cleanup.service.ts` | F-2/F-7: one transaction, history guard, freeze |
| M | `backend/src/recycle-bin/hard-delete.service.ts` | F-2/F-7 |
| M | `backend/src/recycle-bin/recycle-bin.service.ts` | F-2/F-7: preview |
| A | `backend/src/reports/historical-orphans.ts` | F-4 |
| M | `backend/src/reports/reports.service.ts` | F-4 |
| M | `backend/src/schema/schema-readiness.ts` | F-1/F-8/F-9: readiness |
| M | `backend/test/security/manifest.mjs` | test manifest (generated) |
| M | `backend/test/security/run.mjs` | adds the historical-orphans self-test |
| A | `backend/test/security/selftest/historical-orphans.selftest.mjs` | F-3/F-6/F-7 self-test |
| A | `backend/test/security/tests/73-doc100-historical-orphans.test.mjs` | F-2 – F-6 HTTP acceptance (15 tests) |
| M | `package.json` | F-6: `parent-deref:check` script |
| A | `scripts/nullable-parent-deref-check.mjs` | F-6 review rule |
| M | `src/app/pages/pipelines/WorkflowBoardPage.tsx` | F-6 |
| M | `src/app/pages/pipelines/WorkflowStageDetailsPage.tsx` | F-6 |
| M | `src/app/pages/reports/ReportsDashboard.tsx` | F-4 |
| M | `backend/src/common/i18n/locales/{ar,de,en,ru,sk,tr}/exports.json` (6) | F-4: export note |
| M | `src/i18n/locales/{ar,de,en,ru,sk,tr}/errors.json` (6) | F-2/F-3/F-5/F-6/F-7 error messages |
| M | `src/i18n/locales/{ar,de,en,ru,sk,tr}/pages.json` (6) | F-4/F-6 labels |

**Not changed:** `schema.prisma`, every migration, the guarded executor, any `ON DELETE` rule, permissions and roles, `package-lock.json` and dependencies.

### 13.8 Correction 2026-12-16: X-12 password handling (RC `ff368fc3991983db1a12d9faf2803ce1fb677dd3`)

**Report.** The product owner ran doc 99 §8.3 on Windows (PostgreSQL 18.3, password-protected local server) against RC `8a130bc`. The result was `{"pass":69,"fail":1}`, exit 1. Only X-12 failed: `pg_restore: error: connection to server at "127.0.0.1", port 55432 failed: fe_sendauth: no password supplied`.

**Cause.** `backupRoundTrips()` built the environment of `pg_dump`, `pg_restore` and `psql` from the password in the `--server` URL only. The documented procedure uses a URL without a password and `PGPASSWORD` (doc 99 §8.2). The self-test's own connections (node-postgres) read `PGPASSWORD`, which is why the other 69 checks passed. Two calls also lacked `--no-password`, so a missing password could produce a prompt. CI did not catch this because its wrapper put the password in the URL.

**Reproduced here exactly.** The old X-12 was run in the Windows configuration (passwordless URL and `PGPASSWORD`, scram-sha-256 throwaway cluster, PG 18.3). It gave `{"pass":69,"fail":1}`, X-12 only, `fe_sendauth: no password supplied` (`07a-*`).

**Fix (release-test tooling only).**

| File | Change |
|---|---|
| `backend/scripts/release/lib/pg-client-env.mjs` (new) | One environment for the client programs on Linux and Windows. The password comes from the URL, else `PGPASSWORD`, else `PGPASSFILE` or the default pgpass file. It is placed only in the child's environment, never in an argument. Redaction covers the raw and percent-encoded value. The Windows system variables libpq needs are passed through; nothing else is. |
| `backend/scripts/release/tests/orphan-exception-selftest.mjs` | X-12 uses that environment. Every `pg_dump`, `pg_restore` and `psql` call is non-interactive (`--no-password`, placed before positional arguments for the Windows option parser) and has its errors redacted. **Every existing X-12 assertion and the negative control are unchanged.** One assertion is added: each variant must show that its client program reached the server (`connected`). Before, the template-based variants (in-app Full Restore, the negative control) could pass when the restore never connected; `07a` shows exactly that. |
| `backend/scripts/release/tests/reconciliation.test.mjs` | The CI wrapper now runs the full self-test exactly like the Windows procedure: a passwordless URL and `PGPASSWORD` on a scram-sha-256 cluster. The password is no longer a command-line argument, and the test asserts it is absent from the output and the evidence file. |
| `backend/scripts/release/tests/pg-client-env.test.mjs` (new) | PGENV-01 … 08: password resolution order, an empty `PGPASSWORD`, pgpass pass-through, the Windows variables, nothing else leaking, redaction, the no-prompt flags. One live test on a password-protected cluster: dump, restore and psql succeed; without a password they fail at once with no prompt; no password is printed. |
| `backend/scripts/ci/release-gate.sh` | runs `pg-client-env.test.mjs` in the `migrations` step |

**Not changed:** migrations, the Prisma schema, `expected-schema.json`, the R1 spec (`25fe3779…8181d2`), the exception list (`4cfefe37…c865c3b`), application code, and data. `release-manifest.json` was regenerated (`--write`) byte-identical; `verifyManifest()` gives `MANIFEST OK`.

**Validation on `ff368fc` (PostgreSQL 18.3, synthetic):**

| Run | Result |
|---|---|
| Full self-test, Windows configuration (passwordless URL + `PGPASSWORD`, scram-sha-256) | **`{"pass":70,"fail":0}`**. X-12: all six variants `connected`, five identical row by row (5,367 rows), negative control detected (`07b-*`) |
| Full self-test, password only in a pgpass file (`PGPASSFILE`, no `PGPASSWORD`) | **`{"pass":70,"fail":0}`**; password in output or evidence: no (`07e`) |
| `pg-client-env.test.mjs` | 8 / 8 (`07d`) |
| Release-gate steps `static-checks`, `selftests`, `migrations` (check-canonical 6/6, PGENV 8/8, R1 70/70, permission safety 21/21, toolkit 14/14, legacy schema-only), `backup-restore` (drill 11/11) | all pass (`07c-*`) |

`release-migrate` correctly refused the `migrations` step while the fix was uncommitted (`RELEASE_FILES_MODIFIED`); the step passed once committed.

## 14. Validation evidence (synthetic only)

**Where it ran:**
- PostgreSQL **18.3** for:
  - the release tooling (X-tests, 14 migrations, readiness, backup / restore);
  - the real application start;
  - the security suite's second run (§14.4).
- The security suite's standard fixture (PostgreSQL 16, the CI configuration) for its first run.

No production data. Files are in `evidence/orphan-fk-implementation/`.

### 14.1 Mandatory validation (approval list, items 1 – 14)

| # | Required | Result | Evidence |
|---|---|---|---|
| 1 | X-1 – X-15 on the six distributions (maxima 152/5, 4/4, 6/5, 3/3, 1/1, 1/1) | **PASS**: 22 X-checks (X-1, 1b, 2, 3, 3b, 4, 5, 5b, 6, 6b, 7, 8, 9, 10, 10b, 10r, 11, 12, 13, 13b, 14, 15) | `01-reconciliation-selftest-pg18.3.*` |
| 2 | The 48 existing reconciliation self-tests | **PASS** 48 / 48 (F-, P-, Q-, NC- checks; NC-1 now uses a relationship outside the approved list) | same file; total **70 / 70** |
| 3 | Complete plan and apply | **PASS**: X-1 plan `PLANNED` (6 exceptions, no id in the output); X-4 apply `RECONCILED`; X-15 repeat `ALREADY_RECONCILED` | same file |
| 4 | Before / after data integrity, row by row | **PASS**: X-4 compares every row of every table by primary key (canonical projection), plus each of the 167 orphan rows individually, before against after reconciliation. X-5b does the same after the 14 migrations: `system_settings` included, only missing keys added, and every pre-existing row unchanged. No table-level exemption. | same file (`notes.apply`, `notes.afterMigrations`) |
| 5 | All 14 migrations | **PASS**: X-5, 14 / 14 `APPLIED_VERIFIED` | same file |
| 6 | Readiness with 6 acknowledged pending | **PASS**: X-5, X-6, X-6b. `OK_PENDING_VALIDATION` only with `=6`; refused with no count, 5 or 7, before anything is applied | same file |
| 7 | Application start and targeted API acceptance | **PASS**: a real start of `dist/src/main.js` on PostgreSQL 18.3: one warning `schema.validation-pending` (count 6, all `validated:false`, no id), API answers 401 without a token. Negative cases (tampered comment, new orphan in `replica` mode, a seventh `NOT VALID` key) exit 1 with `CONSTRAINT_EXCEPTION_RECORD_INVALID`, `…_EXCEEDED` and `CONSTRAINT_NOT_VALIDATED`. API acceptance: test file 73, 15 tests. | `02-application-start-*`; `04-doc100-acceptance-tests.md` |
| 8 | Permanent-deletion protection, including concurrency | **PASS**: D100-F2-HISTORY-01, -NOHISTORY-01 (positive control), -RACE-ATTENDANCE-01, -RACE-FINANCE-01, -CLEANUP-01 | `04-…`, `03*` |
| 9 | Payroll-lock regression | **PASS**: D100-F5-ORPHAN-LOCK-01 (tenant lock, platform included; unlock allows), -LEGACY-LOCK-01, -UNOWNED-01, -CROSS-01, plus the existing payroll-lock suites (BD-41-B, SEC-35, P6 finance) and the `attendance-lock` self-test | `03*` |
| 10 | Report and export consistency | **PASS**: D100-F4-REPORT-TENANT-01, -PLATFORM-01 (count 3, 18.5 h, 1 without tenant), -EXPORT-01 (Excel note equals preview; orphans not in rows or totals) | `04-…` |
| 11 | Tenant-isolation negative controls | **PASS**: tenant A never sees tenant B's or unstamped orphans (reports, documents, workflow); cross-tenant attachment changes are not found; workflow mutations give no orphan detail to tenants. The full existing isolation suite passes too. | `03*`, `04-…` |
| 12 | Exception tampering and fingerprint mismatch | **PASS**: X-8 (key swapped, tenant stamp added or removed, row identity changed), X-10 (comment altered, not canonical or removed; audit row altered, deleted or closed; run altered; approval mismatch), X-10b, X-10r, X-11; real start refuses (item 7) | `01-…`, `02-…` |
| 13 | Backup / restore round trips | **PASS**: X-12. Formats: custom → `pg_restore --single-transaction`; custom `--no-owner --no-acl`; plain SQL (`--no-owner --no-privileges`) → psql; in-app Full Restore (`--clean`); in-app Clean Data Restore. Every row identical, with the same `NOT VALID` set, comments, audit rows, runs, precision archive, history and readiness. DR drill: 11 / 11 (PG 16 and 18.3), C1 with the new pending-set rule. | `01-…`, `05*` |
| 14 | Existing release-gate CI | **Locally PASS** (`bash backend/scripts/ci/release-gate.sh <step>` on the RC tree): backend-tsc, frontend-tsc, static-checks (28 / 28, including the new `parent-deref:check`), mutation-body, selftests (868 declared, 187 pure self-tests), backend-build, frontend-build, migrations (including the R1 self-test with X-1 – X-15, **70 / 70** on a throwaway cluster, the permission-safety 21 / 21 and toolkit 14 / 14 suites), backup-restore (drill 11 / 11), legacy-harnesses (22 / 22), private-storage (10 + 5 / 5), dependency-audit (OK, no undocumented advisory). The security suites A and B ran directly through the runner (§14.2). GitHub Actions on the pushed head: §14.5. | `06-gate-*.txt`, PR #1 checks |

### 14.2 Security suite

| Run | PostgreSQL | Result |
|---|---|---|
| Profile A, final code | 16.15 (standard fixture, as CI) | **852 PASS, 0 FAIL**, 3 OBSERVED (pre-existing BD-09 observations), 855 / 855 executed |
| Profile A, final code, run 1 | **18.3** | 851 PASS, **1 FAIL: `AGG-PAGINATION-01`** (see below), 3 OBSERVED |
| Profile A, final code, run 2 | **18.3** | **852 PASS, 0 FAIL**, 3 OBSERVED |
| Profile B (default roles), final code | **18.3** | **98 / 98 PASS** |
| First full run on PG 16, before a test-only fix | 16.15 | 851 PASS, 1 FAIL `D100-F6-BOARD-01`. The test cloned a progress row that earlier files of the suite had completed. Its seed now pins the cloned row's state (commit `8a130bc`); no product change. |

**`AGG-PAGINATION-01`** on PostgreSQL 18.3, run 1 only: pages of `GET /employees?limit=1&page=n&sortBy=createdAt` gave 8 distinct rows for a total of 9.
- **Cause:** the employee list orders by `createdAt` alone. Rows with equal timestamps have no defined order, so `OFFSET` pages can repeat or skip one.
- **Not caused by this release:** the employee service is unchanged by this work; the test passes on PG 16, in isolation on 18.3 and in run 2.
- **Status: pre-existing finding, not fixed (out of scope).** Proposed fix for separate approval: add `id` as a tie-breaker to list ordering.

### 14.3 Application start (PostgreSQL 18.3), excerpt

```
LOG  [SchemaReadiness] Schema ready: 27 migrations verified, 99 tables checked (read-only).
WARN [SchemaReadiness] {"event":"schema.validation-pending","count":6,"fullyValidated":false,"constraints":[{"constraint":"attendance_records_employeeId_fkey","table":"attendance_records","validated":false,"approval":"F-1","recordedRows":152,"liveRows":152,"modifiableByCurrentRole":{"constraintAndComment":true,"auditRecord":true}}, … five more …]}
```

`modifiableByCurrentRole: true` because this synthetic start used the owner role. With the role of §15 it is `false`, as X-10r shows.

### 14.4 Evidence files (`evidence/orphan-fk-implementation/`)

| File | Content |
|---|---|
| `01-reconciliation-selftest-pg18.3.json` / `.txt` | 70 / 70 (48 + 22 X), with notes per check |
| `02-application-start-pg18.3.json`, `02-application-start-script.mjs` | real start: 1 accepted, 3 refused (the script's two local paths were replaced by `TW_BACKEND` / `TW_APPSTART_DIR` after the run; nothing else changed) |
| `03a-…-pg16.*`, `03b-…-pg18.3-run1.*`, `03c-…-pg18.3-run2.*`, `03d-…-B-pg18.3.txt`, `03e-…` | security suite runs (§14.2) |
| `04-doc100-acceptance-tests.md` | the 15 D100 tests with their requests and outcomes |
| `05a-dr-drill-pg16.*`, `05b-dr-drill-pg18.3.*` | DR drill 11 / 11 |
| `06-gate-*.txt` | local release-gate steps (absolute paths replaced by `<repo>`; console logs are stored as `.txt` because the repository ignores `*.log`) |
| `07a-x12-before-fix-windows-config.*` | §13.8: the reported failure reproduced on `8a130bc` code (69 / 1, X-12, `fe_sendauth`) |
| `07b-x12-after-fix-windows-config.*` | §13.8: the same configuration on `ff368fc`, 70 / 0 |
| `07c-gate-*-ff368fc.txt`, `07d-pg-client-env-tests.txt`, `07e-selftest-pgpass-only.txt` | §13.8: gate steps, PGENV tests, pgpass-only run |

### 14.5 GitHub Actions

The workflow `release-gate.yml` runs on the pushed head of `claude/tempworks-software2-improvements`. On 2026-12-13, head `e890b9a` (RC `8a130bc` plus docs) passed every gate step 1 – 16 (runs 49158146433 / 49158152859; only the evidence upload was refused by the artifact storage quota). For RC `ff368fc` the head's tree equals the RC except for `docs/` (`git diff --quiet ff368fc <head> -- . ':(exclude)docs'`). The run ids and results are recorded in the description of PR #1. They are not written back into this file, because pushing again would cancel the run (`cancel-in-progress`).

## 15. F-8: proposed database grants (for separate approval; NOT applied)

**Current state:**
- The production application's database role is not known (doc 95 F-95-05; it may be `doadmin`, the owner).
- An owner role can alter the constraint comments and the audit rows.
- Readiness detects any such change at the next start or `verify`, because the comment, audit row, run row and live set must agree.
- The start-up warning reports `modifiableByCurrentRole` for each constraint.

Detection is in place. **Prevention needs a role change**, which is a production change and therefore separate. Proposal **P-100-F8**, extending P-90-2:

```sql
-- Run as the database owner (doadmin) on tempworks_r1, after R1 and the 14 migrations,
-- before DATABASE_URL is switched to the new role. The password is entered by the operator
-- (\password), never written into a file or this script.
CREATE ROLE tw_app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password tw_app_runtime
GRANT CONNECT ON DATABASE tempworks_r1 TO tw_app_runtime;
GRANT USAGE ON SCHEMA public TO tw_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tw_app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tw_app_runtime;
-- read-only on the reconciliation records (readiness, start-up warning, in-app backup):
GRANT USAGE ON SCHEMA tempworks_reconciliation TO tw_app_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA tempworks_reconciliation TO tw_app_runtime;
-- no CREATE on any schema, no ownership, no TRUNCATE, no REFERENCES/TRIGGER, no DDL.
```

**Verification** (read-only, as `tw_app_runtime`):
- `release-migrate verify --expect-pending-validation=6` gives `OK_PENDING_VALIDATION`;
- the start-up warning shows `"modifiableByCurrentRole":{"constraintAndComment":false,"auditRecord":false}` for all six.
- X-10r shows the same on PostgreSQL 18.3: `COMMENT`, audit or run `INSERT` / `UPDATE` / `DELETE`, `VALIDATE`, `DROP CONSTRAINT` and `replica` mode are all refused for such a role, and readiness stays ready.

**Consequences to approve with it:**
1. **The in-app "restore" (System Admin, CLEAN mode) stops working for this role.** It needs `TRUNCATE`, including on `tempworks_reconciliation`. PostgreSQL refuses it as a whole statement, so nothing is truncated. Restores then use `scripts/dr/restore.sh` with the owner role (doc 95 §8), which is the documented DR path. The in-app backup (read) keeps working.
2. Tables created by a later release must be granted again, or the owner sets `ALTER DEFAULT PRIVILEGES … GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tw_app_runtime`.
3. No permission row, application role or membership is changed. This is a database role only.

## 16. F-7: freeze procedure (prepared; activation needs a separate operational instruction)

1. **What exists:** the backend freeze ships **off** with this release.
   - **Activation:** add `TEMPWORKS_FREEZE_DESTRUCTIVE_OPERATIONS=true` to the application's environment and redeploy or restart the component.
   - **Deactivation:** remove it.
   - **Check:** a permanent delete (any entity) or the System Admin cleanup returns 409 `GENERIC.DESTRUCTIVE_OPERATIONS_FROZEN`, while archive and restore from the recycle bin still work.
2. **Limitation, stated plainly:** the production application **currently runs the previous build, which has no freeze and no F-2 protection.** Until cutover:
   - "Delete permanently" (employees, applicants, documents) and the System Admin cleanup remain technically possible there;
   - activating the freeze there requires deploying this release, which is not authorised.

   Until cutover, the protection is therefore:
   - **(a) procedural:** an instruction to System Administrators not to use "Delete permanently" or the database cleanup (needs the separate operational instruction);
   - **(b) the gate in point 3**, which is enforced.
3. **Cutover gate (enforced by the tool):** on the fresh final backup, run R1 `plan` again (doc 99 §8.6).
   - Within the approved maxima, the plan is `PLANNED`. **Any set larger than approved, or any orphan in another relationship, is `BLOCKED`**: stop for explicit review and a new approval.
   - **Additional review rule (approved modification):** compare the plan's `exceptions` with the approved dry-run plan (`03-plan.json`). Any difference in `rows`, `missingParents`, `rowsWithoutTenant` or `setDigest` counts as a changed set, even within the maxima. It needs explicit review and approval before `apply`.
   - The `setDigest` changes when any row identity, missing parent key or tenant stamp changes.
4. **After cutover:** F-2 refuses permanent deletion of any employee with history, and the six keys refuse any new orphan (23503). The freeze is then an extra safety for the first days, not the only protection.

## 17. F-10: post-production follow-up (not in this release)

| Item | Content | Owner / date |
|---|---|---|
| FU-100-1 | Decide, for each of the 10 missing parents, one of: keep as permanent history, restore as an archived record from the audit history, move the rows to an archive table, or retention deletion (§8). Each needs its own approval and, except "keep", a reviewed tool. | product owner, after go-live (date to be set) |
| FU-100-2 | After a set has been resolved by an approved action, run `validate-exceptions --approve-validation=<constraint>` on a verified copy first, then in production under a change authorization. Readiness returns to plain `OK` when all six are validated. | operator, after FU-100-1 |
| FU-100-3 | P-100-F8 / P-90-2 role narrowing (§15). | product owner + operator |

Until then the six constraints stay `NOT VALID`, and every start reports them as pending.

## 18. Remaining limitations and blockers

1. **Blocker (by scope): A-1 to A-13 and the actual reconciliation are not approved.**
   - The restored production copy (`tw_local_cutover`) and live production were **not** reconciled.
   - The procedure is doc 99 §8, extended for the six exceptions. Running it on the restored copy is the next step once authorised.
2. **F-7 before cutover** is procedural plus the plan gate (§16.2), because production runs the previous build.
3. **F-8 prevention needs the role change** of §15. Until then a change to the records is **detected** (readiness fails), not prevented.
4. **The security suite runs on two PostgreSQL versions.** The standard fixture runs on PostgreSQL 16, as in CI; the second run of the same suite uses PostgreSQL 18.3 (§14.4). GitHub CI itself stays on the PostgreSQL 16 fixture.
5. **Superuser bypass** (`session_replication_role = replica`) stays possible for a superuser. Readiness detects the result at the next start or verify (X-7); it does not prevent the write.
6. **Row hashes are unkeyed sha256 values** over ids, keys and stamps. They reveal nothing without the ids. Someone who already has database read access could confirm that a given row is in the set.
7. **In-app restore and the narrowed role** (§15, consequence 1).
8. **`financial_records`** are polymorphic and have no foreign key. They are protected by F-2 (no permanent delete of an employee with records; creation refused for a missing employee). Any historical financial records of the 10 missing parents are outside the six exceptions and outside R1's checks; this is unchanged.
9. **Pre-existing finding (fixed 2026-12-16 for the employee list and every other paged list, see the update at the end of this item; report-engine pagers not changed):** employee list paging orders by `createdAt` alone, so tied timestamps can repeat or skip a row between pages. It was seen once as `AGG-PAGINATION-01` on PostgreSQL 18.3 (§14.2). The proposed fix, `id` as a tie-breaker, needs separate approval. **Update 2026-12-16:** approved by the product owner for the employee list and applied (`employees.service.ts` `findAll`: `orderBy [{ <sortBy>: dir }, { id: dir }]`, query only, no schema change). A second approval extended the tie-breaker to all 41 `skip`-paged list queries and the recycle bin's combined view; the three report-engine raw-SQL pagers are not changed (separate decision). Reproduction, inventory and checks: `evidence/paging-tiebreak/`, `103` §18. **Update 2026-12-17:** design proposal for the report-engine pagers in `104` (findings RP-1 … RP-7, decisions RP-D1 … RP-D8). Step 1 (RP-D1, RP-D2: total order and row-count `total` in the legacy engine's plain reports) approved and implemented the same day (`104` §12). Step 2 (RP-D3: grouped and aggregate-only reports validated with a 400, ordered by the group key, `total` = number of groups) approved and implemented the same day (`104` §13). Step 3 (RP-D4) approved the same day. A truncated export now says so in the file and in `X-Report-Truncated`. The export cap is unchanged: raising it to 10,000 failed its measurement for Word (`104` §14), so the cap became a separate decision, RP-D4b. RP-D4b was decided the same day: exports hold up to 10,000 rows in Excel and PDF and 1,000 in Word, in both engines; run and preview keep 1,000 (`104` §15). Step 4 (RP-D5 … RP-D7, the tenant-safe runtime, flag off) approved and implemented the same day: saved sort keys, the row key, `primaryTotal`, grouped reports refused with a 400, and one SQL builder (`104` §16). Step 4 also found RP-8: the safe runtime could not read stored report filters. RP-D9 (a), the fix, was approved and implemented the same day: the safe runtime now reads stored filters the way the legacy engine does, and a filter it cannot apply is refused with a localized 400 (`104` §17). RP-D8 was approved and implemented the same day: both engines read a report page's count, rows and orphan summary in one `REPEATABLE READ, READ ONLY` transaction, so `total` and the rows agree while other requests write (`104` §18). Every decision of `104` is now decided. The safe runtime's flag stays off until a parity review of both engines. **Update 2026-12-17:** the parity review is `105`: both engines keep every report inside the caller's tenant (test 77, NC-83), and eight differences need a product-owner decision before the flag is enabled; three of them change which rows a user sees (soft-deleted agencies, NULL-stamped rows, the agency restriction). No engine behaviour was changed by the review. **Update 2026-12-17:** PR-01, PR-04 and PR-05 were approved and implemented in the safe runtime (`105` §8); PR-02 and PR-03 remain open, and the flag stays off. **Update 2026-12-18:** PR-02 was approved and implemented (`105` §9): the safe runtime attributes a row whose stored `tenantId` is NULL to its owner's tenant, primary and joined, with the legacy engine's rule, and never more widely than legacy; no row is written. PR-03 remains open, and the flag stays off. **Update 2026-12-18:** PR-03 was decided (option (a), list parity) and implemented (`105` §10): a safe-runtime report applies the same agency restriction as the list page for the same user (employees: own agency plus `canView` grants; applicants: own agency; agencies: tenant-wide for tenant-level roles, own agency for agency-bound roles; vehicles: none; platform users: none). The flag stays off. **Update 2026-12-18:** PR-06 and PR-07 were approved (option (a) each) and implemented, and PR-08 was recorded without implementation (`105` §11). A safe-runtime report's column metadata now carries the legacy types (response only; values, precision and the internal registry unchanged), and `employees_documents` falls back to the legacy order. Every parity finding is now decided. The flag stays off.
