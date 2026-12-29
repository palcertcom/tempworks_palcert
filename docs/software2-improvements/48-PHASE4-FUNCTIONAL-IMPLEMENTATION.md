# 48 — Phase 4 Functional Implementation

| Field | Value |
|---|---|
| Authorization | Phase 4, "Authorized Workflow, Required Documents and Unified Notes" — CONDITIONAL GO, 2026-12-05 (`53`) |
| Baseline | Reviewed HEAD `3802023f9ee497e6e4c3add4abe77939d7ffada1` |
| Branch | `claude/tempworks-software2-improvements` (PR #1 stays draft and unmerged) |
| Code commits | `ac02376` (A), `a3e62b2` (B), `488077f` (C + D), `26890e4` (migration preflight and validation), `f23e99a` (gate fixes), `ae69b3b` (browser acceptance), followed by the gate, evidence and documentation commits |
| Results | `49` (tests), `52` (migrations) |
| Policies | `50` (required documents and transitions), `51` (notes and conversion) |

**Scope.**
- No merge, deployment, production connection, production migration or production backfill was performed.
- No package manifest or lockfile changed, and no dependency was upgraded.
- All six languages and RTL are kept, and the existing UI components are reused.

## 1. Outcome by package

| Package | Content | Outcome |
|---|---|---|
| **A** | A1 TW-006-SCHEMA + REV-058; A2 BD-41-B + REV-055 / 056 / 057; A3 TW-003 attendance entry point | **Verified** (HTTP + browser). Migration TW-006 validated locally only |
| **B** | REV-054 atomic conversion; BD-32 unified store + migration; one note policy | **Verified**. Migration BD-32 validated locally; historical backfill run on synthetic data only |
| **C** | BD-06 templates; BD-20 resolver; TW-005-SCHEMA procurement | **Verified**. Migration TW-005 validated locally only. Procurement transition rules and notifications: **Blocked** (not approved) |
| **D** | BD-31 transition policy, document and approval gates, board Complete action | **Verified** for forward transitions. Backward and reopening: unchanged / pending |
| **E** | BD-30 board notes and View All; BD-33 lifecycle preservation; note-migration verification | **Verified** |

## 2. Package A

### A1 — TW-006-SCHEMA and REV-058 (contract termination document)

- **Schema.** Optional `employment_contracts."terminationDocumentId"`: unique, FK `ON DELETE SET NULL`, and a CHECK that it differs from `documentId` (`52` §2.1).
- **Ending a contract (REV-058) is one transaction.**
  - Steps: lock the contract row `FOR UPDATE` → insert the independent termination document → set the end date, status and link → write the UPLOAD and EMPLOYMENT_CONTRACT_ENDED audit rows.
  - If the transaction fails, the storage object created by this request is removed. Existing objects are never touched.
  - A retried or concurrent second termination is refused with 409 `CONTRACT.TERMINATION_ALREADY_RECORDED`.
  - The termination document is created **PENDING** and is not auto-verified.
- **The original contract `documentId` is never changed.** The contract document, its file and its verification history are untouched.
- **Shared upload steps.** `DocumentsService` exposes the authenticated-upload steps (`prepareAuthenticatedUpload`, `storeNewUploadObject`, `insertUploadedDocumentInTx`), so the transactional caller uses exactly the rules of a normal upload: type, per-type metadata, capability, owner checks.
- **History.** The contract history returns both documents after revalidation, with no storage locator. The timeline shows them side by side (P4BR-16).
- **Historical rows.** They stay unlinked. A read-only report, `scripts/saas/tw006/termination-link-report.sql`, supports later manual review.

### A2 — BD-41-B, REV-055, REV-056, REV-057 (payroll locks)

- **REV-055: one effective lock policy** (`attendance/payroll-lock.enforcement.ts`).
  - A month is locked for an employee when there is an employee lock, or a tenant-wide lock (`employeeId` NULL) of the employee's **authoritative tenant**: the employee's tenant, else its agency's, resolved server-side.
  - It applies to every attendance mutation (single, bulk, delete, month fill) and to every mutating action on an attendance supporting document (upload, edit, delete, archive).
  - It fails closed: if the owner lookup fails, the answer is 503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE`.
  - It has one documented advisory-lock order: tenant-month keys, then employee-month keys. A write and a lock change cannot interleave in either order (`P4-TLOCK-RACE-*`).
- **REV-056.** Lock and unlock audit rows are written in the same transaction as the lock change.
- **REV-057.** Docs `44` / `47` are corrected:
  - recovery requires maintenance mode before constraints are removed;
  - the `psql -1` example is replaced, because the migration file is already one transaction.
- **UI.** The attendance sheet returns the effective lock per month and shows "Locked (whole organisation)" or "Locked (this employee)" (P4BR-17).
- **Schema.** No change for BD-41-B; it reuses the SEC-35 table and indexes.

### A3 — TW-003 attendance entry point

The last open TW-003 gap was that the attendance supporting-document entry point had source evidence only. It is now covered in the browser: attendance sheet → supporting document → document page → back to the same sheet and month (P4BR-18).

## 3. Package B

- **REV-054 conversion.**
  - Validation runs before any write: nationality, date of birth, address and the emergency contact (BD-27).
  - One transaction locks the applicant row and covers: number, employee, access, documents, finance, notes, procurement, stage-note carry-over and audit.
  - Notifications are sent after commit.
  - The bulk agency override runs inside the transaction.
  - The job category is kept (BD-28).
  - A missing nationality returns 400 `APPLICANT.CONVERT_MISSING_NATIONALITY`, localized in six languages (`51` §4.2).
- **BD-32 unified store.**
  - New stage notes are written to `profile_notes` as `WORKFLOW_STAGE` notes, with provenance.
  - Historical stage notes are carried at most once: on conversion, before an assignment is removed, or by the local backfill.
  - Additive migration (`52` §2.2). Attachments are soft-deleted.
- **One note policy.** Private notes are visible only to their author and the System Admins of the owning tenant. Edit and delete require the author or such an administrator (`51` §2).

## 4. Package C

- **BD-06.** Global templates are usable by all tenants and modifiable only with PlatformAdmin authority. Execution data is isolated (`50` §4).
- **BD-20.** One resolver over the union of stage, job type and job ad. Only an owned, in-tenant, unexpired, unarchived, undeleted VERIFIED document satisfies a requirement. PENDING means in review. Missing, rejected and expired are red (`50` §1).
- **TW-005-SCHEMA.**
  - `document_procurements` with the five approved states, with read, write and requirements endpoints and audit on every change.
  - Rows move with conversion. They never verify or satisfy a requirement.
  - No transition order and no notifications are implemented, because neither was approved (`50` §2).
- **UI.**
  - `RequirementsList` in stage details: sources, state, reason, expiry, procurement selector.
  - `RequiredDocsBadge` on the board.

## 5. Package D

- **Forward-transition gate:** approvals, eligible approvers, responsibility, then mandatory documents, which are share-locked in the transaction (`50` §3.1).
- **Stage skipping.** It is refused on every path; historical rows are preserved.
- **Generic progress updates** are held to the same gate.
- **Legacy template auto-complete** no longer bypasses approvals or actions.
- **Board Complete stage** (`POST /workflows/progress/:progressId/complete`): the server chooses the next active stage, and a double submission moves exactly once.
- **Refusals in the UI.**
  - Every refusal is shown with its localized message: on the board row, the stage page and the candidate profile.
  - The board's Advance dialog no longer swallows errors. The dialog itself has no opener (finding below).

## 6. Package E

- **BD-30.**
  - Latest three visible notes in each board row, and View All across earlier stages.
  - One batched reader applies scope and privacy before the limit (`51` §3).
- **BD-33.** Notes are preserved on applicant → candidate promotion (same row) and moved inside the conversion transaction on candidate → employee, with author, timestamps, attachments, stage provenance and privacy preserved (`51` §4).
- **Note-migration verification.** BD-32 migration and backfill scenarios U1, U2, I1, R1, X4, X5 and B1 (`52` §5).

## 7. Review items REV-054 – REV-059

| Item | Subject | Status |
|---|---|---|
| REV-054 | Conversion integrity (nationality, one transaction, rollback) | **Verified** (`43-*`, P4BR-13/14, NC-05) |
| REV-055 | One effective payroll-lock policy including supporting documents | **Verified** (`41-*`, lock self-test, NC-06A/B) |
| REV-056 | Lock and unlock audit atomic with the lock change | **Verified** (`P4-TLOCK-AUDIT-ATOMIC-01`) |
| REV-057 | Recovery and `psql -1` corrections in `44` / `47` | **Implemented** (documentation) |
| REV-058 | Atomic contract end with the termination document | **Verified** (`40-*`, P4BR-16, NC-07/07B) |
| REV-059 | Notification digest limits | **Deferred to Phase 5**, as instructed (§9) |

## 8. Schema changes

Exactly the three authorized changes; nothing else changed in `schema.prisma`:
1. `EmploymentContract.terminationDocumentId` and its relation.
2. The `ProfileNote` additive fields and the `ProfileNoteAttachment` soft-delete fields.
3. The `DocumentProcurement` model and the `DocumentProcurementStatus` enum.

BD-41-B needed no schema change.

## 9. Not implemented, as instructed (deferred or pending)

- **REV-059** (Phase 5). The document digest scans at most 5,000 documents per run. Still to do:
  - pagination;
  - per-event e-mail preferences;
  - recipient authorization immediately before delivery;
  - deduplication;
  - scheduled-notification behaviour.
- **Other features not built:**
  - weekend notification suppression (TW-021);
  - expiry intervals (TW-022);
  - document muting (TW-023);
  - note reminders (TW-019);
  - appointments (TW-020);
  - bulk finance (TW-026).
- **Production work not done:**
  - production migrations and backfills;
  - storage migration;
  - dependency upgrades.
- **BD-31:** backward transitions and reopening.
- **BD-41:** historical global locks, attribution and finance.
- **TW-005:** procurement transition rules and notifications.

## 10. Corrections and findings disclosed

1. **Tests 04 and 17 (correction).** In commit `a3e62b2` both files had syntax errors introduced while converting the OBSERVED probes. The local runner silently skipped them, so that commit's local result over-stated coverage.
   - Fixed in `488077f`.
   - The runner now reports file-level failures.
   - The full suite in `49` runs both files (595 / 595 executed).
2. **Date of birth.** The placeholder date of birth at conversion was removed: "never fabricate". Candidates without a date of birth are now refused. Flagged for the product owner (`53` 1.2).
3. **Board Advance dialog.** `AdvanceModal` on the board has no opener: `setAdvanceState` is never called with a value. It is dead code. Its error handling was fixed, but it is unreachable. Remove it or wire it in Phase 5.
4. **Lock self-test.** `selftest/attendance-lock` asserted the Phase 3 predicate. It was rewritten to the approved BD-41-B semantics and made stricter.
5. **Legacy harness `phase249` case 11** asserted the pre-BD-41-B rule: "tenant B's own tenant-wide lock does not lock tenant B's employee". It was updated to BD-41-B and made stricter: four concurrent checks, including both cross-tenant directions. Result: 13 / 13 (`49` §5).
6. **Static check `doc:meta-check`** looked for the metadata assertion textually inside `create()`. After the REV-058 refactor, `create()` delegates to `prepareAuthenticatedUpload()`. The check now accepts that delegation only if the helper calls `assertDocumentMetadata` before storage and `create()` calls the helper before storing. Removing the call from the helper makes the check fail again (verified).
7. **BD-32 migration comment.** It names the backfill as `.sql` instead of `.mjs`. It is left unedited so that the validated file stays byte-identical (`52` §2.2).
8. **Migration gaps.** The migrations alone do not detect conflicts X3, X6 and X7. The preflight does, and it is mandatory (`52` §3).
9. **Clean chain.** The fresh migration chain still fails at `profile_notes` ("relation users does not exist"). This is pre-existing and not repaired (`52` §6).
