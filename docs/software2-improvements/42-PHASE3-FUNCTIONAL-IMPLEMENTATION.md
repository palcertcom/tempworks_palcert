# 42 — Phase 3 Functional Implementation

**Authorization:** 2026-12-05, CONDITIONAL GO (reviewed HEAD `fe23b08`). Approved decisions: `46`.
**Branch:** `claude/tempworks-software2-improvements` (PR #1 stays draft and unmerged; nothing deployed).
**Constraints honoured:**
- The only schema change is SEC-35.
- No package manifest or lockfile changes; no dependency upgrade (BD-14 pending).
- Six languages and RTL kept.
- Synthetic data only; no production access.

Test results: `43`. SEC-35: `44` and `47`. Phase 2 acceptance items: `45`.

| Package | Item | Commit(s) | Status |
|---|---|---|---|
| A | SEC-35 payroll lock isolation (BD-41-A) | `fdf2433`, `8e77e5b`, `7ed6be2`, `c42a7d8`, `bcb4fde` | Implemented; migration validated locally; production steps not authorized (still a release blocker) |
| B | TW-007 dashboard aggregation | `5053158` | VERIFIED |
| B | TW-009 REV-050 / REV-051 | `002afef` | VERIFIED |
| B | TW-003 / TW-004 | `431b3b2`, `2d4014b` | VERIFIED (attendance entry point: source evidence only) |
| C | TW-006 contract / termination documents (BD-21) | `9abe8dc` | IMPLEMENTED. The contract-history link is BLOCKED pending schema approval |
| C | TW-008 archived documents (BD-23) | `a1aec50` | VERIFIED |
| D | TW-013 employee job category (BD-28) | `5c2e028` | VERIFIED |
| E | REV-053 digest expiry rule and audience | `2685aab` | Implemented and tested |
| E | REV-054 conversion integrity | `9325f84` (observation), §6 design | Recorded and designed; not fixed (needs a product decision) |
| E | TW-005 required documents | §7 design | Documentation only (BD-20, BD-31 pending) |

---

## 1. Package A — SEC-35

See `44` for the full account: defect, root cause, authorization changes, schema, SQL, constraints, concurrency, tests and release status. See `47` for validation and recovery.

## 2. Package B — Phase 2 acceptance

See `45`.

## 3. Package C

### 3.1 TW-006: contract and termination documents (BD-21)

**Backend**

- `POST /employees/:employeeId/contracts/:contractId/end`:
  - Guards: WRITE_ROLES + `employees:update`, multipart, file optional.
  - Body: `EndContractDto { endDate (ISO date), documentTypeId? (UUID) }`.
  - Checks employee access and that the contract exists. An end date before the start date gives 400 `CONTRACT.END_BEFORE_START`.
- **The termination file is stored as a new EMPLOYEE document** through the existing `DocumentsService.create`:
  - private storage
  - status PENDING (existing verification policy)
  - `issueDate` = end date
  - contract sync skipped
- **Termination type:**
  - An explicit `documentTypeId` must be an active, non-contract type; otherwise 400 `CONTRACT.TERMINATION_TYPE_INVALID`.
  - Otherwise a type is resolved by the termination names of the six languages.
  - If none exists, 400 `CONTRACT.TERMINATION_TYPE_REQUIRED`.
- **The contract's `documentId` is never changed.** The end date goes through the existing contract update.
- Audit `EMPLOYMENT_CONTRACT_ENDED` with `{contractDocumentId, terminationDocumentId}`.
- Response: `{ contract, terminationDocument, terminationLink: 'PENDING_SCHEMA_APPROVAL' | null }`.

**Frontend:** `ContractsTimeline` end dialog.
- It always uses the new endpoint (FormData).
- Once a file is chosen, a termination-type select offers "Configured termination type" plus the document types.
- Help text explains that the file is saved as a separate document.
- Six languages.

**Blocked part.** The contract-history reference from the contract record to its termination document needs an additive column. The proposed SQL is in `46` §6.2; it is not authorized. Until then the termination document is reachable:
- from the employee's Documents tab and from D&C
- in the audit entry

Decision probe `P3-TERM-LINK-SCHEMA` records `blocked-pending-schema`.

**Tests:** `32-phase3-contract-termination` (6 PASS + 1 OBSERVED) and browser `BR3-TERM-DIALOG`.
- **Checks:**
  - independence
  - listing in D&C
  - existing verification policy
  - file contents and ids preserved
  - foreign-tenant denial
  - historical contracts untouched
- **Mutation check:** relinking `documentId` fails the tests.

### 3.2 TW-008: archived documents (BD-23)

**Backend**

- `archive` and `unarchive` write their audit record (`ARCHIVE_DOCUMENT` / `UNARCHIVE_DOCUMENT`, with previous and new state and the owner tenant) **inside the same locked transaction** as the change.
- `unarchive` refuses with 409 `DOCUMENT.RESTORE_SUPERSEDED` when the restore would leave two active documents in one renewal chain (an active successor or an active predecessor).
- The responses carry `{ id, changed }`.

**Frontend:** the shared `DocumentArchiveControls`:
- an Active only / Archived only / Active + Archived select (server-side `archived=` filter, before pagination)
- an Archived badge
- Archive (with confirmation) and Restore buttons, shown only with `documents:update`, the permission the server checks

These are used on the applicant and candidate profiles and in the Employee Document Explorer. D&C and the employee profile already had views. The missing archive keys were filled in all six languages.

**Hard-delete review:** `46` §6.3. Nothing destroys files, and no purge exists.

**Tests:** `33-phase3-archive-lifecycle` (9; the old code fails 4). Browser `BR3-ARCH-APPLICANT`, `-CANDIDATE`, `-ARCHIVE-ACTION`, `-EXPLORER`, `-READONLY`. Covered:
- owners, views, preview, authorization, audit
- expiry counters (archived excluded)
- renewal chains
- concurrency
- no destruction

## 4. Package D — TW-013 job category (BD-28)

**Server (`EmployeesService`)**

- `jobTypeId` is part of the shared list predicate used by `GET /employees`, `/employees/kpis` and `/employees/export/xlsx`. It is AND-ed with the tenant and agency scope, before pagination:
  - `NONE` gives `jobTypeId IS NULL`.
  - A UUID must name a live JobType.
  - Anything else gives 400 `EMPLOYEE.JOB_CATEGORY_INVALID`. An unknown value is never read as "all".
- **Writes:**
  - `create` and `update` validate the category.
  - `null` clears it (DTO `@ValidateIf(v !== null) @IsUUID()`).
  - The Edit page sends `null` for "none".
- **Conversion:** candidate → employee copies the candidate's `jobTypeId`. Existing employees are not touched (no backfill).

**Frontend:** an Employees list select (`employees-job-category`) offers All, the categories (translated through the existing `enums.jobCategory.*`) and No Category. Reset and the active-filter indicator include it. Six languages; RTL verified in the browser (`BR3-JOBCAT-RTL`).

**Not changed:**
- JobType stays a global catalog (BD-48 pending).
- There is no tenant-specific category model.

**Tests:** `34-phase3-employee-job-category` (6; the old code fails 4 plus one INFRA error). Browser `BR3-JOBCAT`, `BR3-JOBCAT-RTL`.

## 5. Package E — REV-053 document digest

`DocumentDigestCron.runOnce({ onlyUserId?, now? })`:

- **Expiry.** It uses the shared BD-22 rule (`document-expiry.ts`) for the scan and for the reason column:
  - "expired" means the expiry date is before today in Europe/Bratislava.
  - "expiring soon" means today … today + 60, the same window as the dashboard.
  - DST-safe.
  - The expiry date is shown as its Bratislava calendar date.
- **Exclusions** (fail closed):
  - archived and soft-deleted documents
  - documents whose owner is missing or soft-deleted
  - owner kinds other than employee or applicant
  - owners whose own tenant and agency tenant disagree
  - documents whose stamped tenant disagrees with the owner's tenant
  - documents with no tenant at all
- **Recipients, per tenant, through `tenantAudience`:**
  - current members only: ACTIVE membership or home agency; SUSPENDED and REMOVED memberships excluded
  - a document-notify role **in that tenant**
  - `documents:read` there

  A global role or home agency alone no longer qualifies. A member of several tenants gets one e-mail with every row labelled by tenant.
- **Platform recipients keep the existing semantics** (BD-08 pending): an active PlatformAdmin with no home tenant and a notify role sees every tenant. No new platform rule was added.
- **Send Me** keeps ignoring the role, but tenant rows still need current membership and `documents:read`.
- **Unchanged:** preferences (per-event e-mail channel), deep links and the template.
- **Not implemented** (pending): weekend deferral, configurable intervals, muting (BD-36 to BD-38).

**Tests:**
- `35-phase3-document-digest` (7) drives the compiled cron in-process against the fixture database, with the real preference resolver and the real e-mail template.
  - **Delivery is captured:** the transport is replaced in memory, and the run refuses to start if a delivery key is configured.
  - **Injected instants:** 23:30 and 00:00 Bratislava on the day DST starts, plus the day after.
  - **Mutation checks:** the old code fails 5 of 7; removing the tenant-conflict check fails EXCLUSIONS-01.
- The former stub harness `scripts/notifications/document-digest-harness.ts` cannot model memberships. It now tests the database-free rules (17 cases, including both DST changes and the tenant rule) and lists where each former case moved.

## 6. Package E — REV-054 conversion integrity

### 6.1 Recorded defects

1. **Missing nationality.** `employees.nationality` is NOT NULL and `applicants.nationality` is nullable. Converting a candidate without a nationality fails in `employee.create`. Decision probe `P3-CONVERT-NATIONALITY` observes the current behaviour (`unhandled-500-no-employee`):
   - HTTP 500 `GENERIC.UNEXPECTED`
   - no employee row
   - the candidate unchanged
   - **an employee number consumed** from `identifier_sequences`
2. **Not one transaction.** `ApplicantsService.convertToEmployee` performs, as separate statements:
   - the identifier allocation
   - `employee.create`
   - the `employeeAgencyAccess` upsert
   - the document re-assignment (`document.updateMany`)
   - the financial-record re-assignment
   - the applicant soft-delete / conversion stamp
   - the audit entry

   A failure after `employee.create` leaves a partial conversion: an employee exists while the candidate stays active or keeps documents, or the reverse.

**Done in Phase 3** (independently safe and needed for BD-28): the job category is copied on conversion. Nothing else was changed. The nationality rule is a product decision, no data may be fabricated, and note migration belongs to TW-018 / BD-33.

### 6.2 Proposed minimal design (for approval)

1. **Validation before any write** (alongside the existing address and emergency-contact checks). If `applicant.nationality` (or its successor `citizenship`) is empty, refuse with 400 `APPLICANT.CONVERT_MISSING_NATIONALITY` (`params.missing = ['nationality']`) and let the dialog tell the user to complete the profile. Nothing is fabricated and no new applicant field becomes mandatory at entry. **Decision needed:** confirm that nationality is required at conversion (it is already mandatory on employees), or approve an explicit "unknown" value.
2. **One transaction** (`prisma.$transaction`, `ReadCommitted`, with a `SELECT … FOR UPDATE` on the applicant row first):
   - re-check the tier, approval state and `convertedToEmployeeId IS NULL` inside the transaction, which makes it idempotent against double clicks
   - allocate the employee number
   - create the employee
   - upsert agency access
   - re-assign documents and financial records
   - stamp and soft-delete the applicant
   - write the audit entry

   Notifications run after commit. A failure rolls everything back, including the identifier allocation: the sequence upsert runs inside the same transaction.
3. **Tests:** a missing nationality gives 400 with no rows and no consumed number. An injected failure after `employee.create` leaves no employee and the candidate unchanged. Two parallel conversions give exactly one employee.
4. **Out of scope:** note migration (TW-018 / BD-33) and the bulk conversion path, which needs the same treatment in a later step.

## 7. Package E — TW-005 required documents (documentation only)

TW-005 is not authorized for functional implementation; BD-20 and BD-31 are pending. No procurement state, applied-for tracking, resolver, completion semantics or stage requirement was added.

### 7.1 Current architecture (re-inspected for the Phase 3 corrections)

Five independent sources of "required" exist (`02` §TW-005):
- `DocumentType.required`, which no code uses
- `JobAd.requiredDocuments`, by name, enforced only on the client at public apply
- `JobType.requiredDocuments`, which is settings only
- `StageTemplate.requirementsDocuments`, the legacy employee stages
- `WorkflowStageRequiredDoc`, the modern pipeline

Phase 3 touched this area only where TW-009 and TW-008 required it:
- REV-050 reads `WorkflowStageRequiredDoc` and the legacy templates to flag completed stages.
- **Finding, not changed:** the modern pipeline summary (`pipeline.service.ts`), the legacy checklist (`workflow.service.ts`) and the stage auto-completion check (`documents.service.ts`, VERIFIED + not deleted) do not exclude **archived** documents. An archived document can therefore still satisfy a stage requirement. Changing this changes completion semantics, which is reserved for BD-20 / BD-31; it is recorded here.

### 7.2 Remaining decisions

- **BD-20:**
  - Which sources define "mandatory": current stage, earlier stages, job ad, job type, `DocumentType.required`?
  - Do REJECTED, EXPIRED or **archived** documents count as missing?
  - Does PENDING count as present?
  - Which procurement states exist, and who may set them?
  - Should a missing document raise an alert or notification?
- **BD-31:**
  - Does completeness mean uploaded or verified?
  - Skipping and moving backwards.
  - Who may complete a stage.
  - Is the legacy employee workflow in scope?
- **Tenant model:** the global `DocumentType`, `JobType` and `StageTemplate` catalogs are shared across tenants (BD-48).

### 7.3 Proposed design (for the later phase)

1. **One server-side resolver**, `RequiredDocumentsService.getChecklist(entityType, entityId, caller)`, behind `DocumentAccessPolicy`.
   - It takes the union of the approved sources.
   - It considers only active documents: not deleted, not archived, not expired by the BD-22 rule.
   - Each required type gets a state: MISSING | PENDING | VERIFIED | REJECTED | EXPIRED, with the satisfying document id.
2. **Endpoint:** `GET /documents/entity/:type/:id/required` (`documents:read`, the same roles as `findByEntity`).
3. **Procurement status** in a separate table, keyed by `(tenantId, entityType, entityId, documentTypeId)`, with statuses REQUESTED / APPLIED / IN_PROGRESS / RECEIVED / CANCELLED. It is set with `documents:update` and audited. **No new `DocumentStatus` values**, because those drive the KPIs. This needs a schema authorization.
4. **One shared UI checklist** (red = missing; amber = missing with procurement) on the candidate, applicant and employee profiles. The inline logic at `CandidateProfile.tsx` / `ApplicantProfile.tsx` would be replaced, and the legacy StageDetails would show red instead of grey.
5. **Stage completion** reads the resolver once BD-31 is decided.
6. **Tests:** resolver per source; archived, expired and rejected handling; tenant isolation of the checklist and of procurement; browser display.

## 8. Localization and UI

Every new string exists in en, ar, de, sk, ru and tr. The key-parity check is in `43`. The existing design system components were used: Select, Badge, Dialog, AlertDialog, Button. Arabic RTL was checked in the browser for the job-category filter (`BR3-JOBCAT-RTL`); the other new controls use the same components and `dir` handling.
