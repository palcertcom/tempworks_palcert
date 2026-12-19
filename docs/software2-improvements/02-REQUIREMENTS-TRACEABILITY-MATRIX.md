# 02 — Requirements Traceability Matrix (TW-001 … TW-026)

| Item | Value |
|---|---|
| Inspected commit | `63527e88f8b4b93c02cddeb78912b69be2028526` (equal to `origin/main` at audit time) |
| Method | Static reading of the current source (frontend `src/app`, backend `backend/src`, `backend/prisma/schema.prisma`, migrations, scripts) for each requirement. Claims taken from historical documentation were re-checked against the code. Runtime facts come only from the local disposable fixture (see `07`). An in-memory probe ran the compiled controllers through the real global `ValidationPipe`. |
| Fact markers | `[V]` = verified at the cited file:line; `[A]` = assumption / inference; `NOT_YET_VERIFIED` = needs production data, configuration or a customer click path. |
| Path notation | Paths are repository-relative. Bare names like `documents.service.ts:312` refer to the module named in the same section (for example `backend/src/documents/documents.service.ts`). Bare frontend page names refer to `src/app/pages/<area>/`. |

## How to read this document

- **Part A** is the one-page matrix: status, the main files, models, the migration need and the target phase for every requirement.
- **Part B** is the full 18-field record for each requirement:
  - **Field 1** (ID and description) is the section heading plus the quoted requirement text.
  - In most sections the audit notes number the remaining fields from `1. Status` to `17. Open business decisions`. These correspond one-to-one to the product owner's fields 2–18: status, existing logic, frontend files, backend files, DB models, permissions and tenant controls, existing tests, verified gaps, root cause, proposed minimal implementation, migration, security, regression risks, dependencies, acceptance criteria, required tests, and open business decisions.
  - TW-021…TW-023 use the same fields with a slightly different order: they add a "probes" field and keep the subject names.
  - TW-025 and TW-026 are security- and finance-heavy, so they use named sub-sections (path table, classification, root cause, minimal fix, migration, security and regressions, dependencies, acceptance, tests, decisions). Together these cover the same 18 fields.
- **Source notes.** Part B was assembled from seven working audit notes (`A1`…`A7`, one per functional area) written during Phase 0. Only the heading levels were normalised, and exploit-ready payload strings were replaced with neutral descriptions. The working notes themselves are not committed: this document is the published record, and the "Source" line under each heading gives the note and line range for the reviewer's reference.
- **Errata** (applies to Part B): the audit notes were written during a read-only pass. Where a note says a DB harness was "not run" (for example "DB forbidden"), that is superseded: Phase 0 later ran all relevant harnesses against a disposable local fixture database. `07-BASELINE-VALIDATION-REPORT.md` is the authoritative execution record. No production database was used at any time.
- Security findings referenced as `C-*`, `H-*`, `M-*`, `L-*`, `I-*`, `X-*`, `AD-*`, `B*` and `L1..L11` in Part B map to the consolidated `SEC-xx` register in `04-SECURITY-AND-TENANT-RISK-ASSESSMENT.md` §4.

## Part A — Matrix summary

| ID | Primary status (secondary) | Key frontend | Key backend (symbols) | DB models | Migration? | Root cause (short, evidence in Part B) | Phase |
|---|---|---|---|---|---|---|---|
| TW-001 | `CONFIRMED_BUG` (+ PARTIAL) | `documents/DocumentsCompliance.tsx` (owner filter applied client-side to the current page, L267-312); `services/api.ts:737-759` | `documents.service.ts` `buildWhere` L312-371, `findAll` L375-454, `getKpis` L467-507 (literal `OR:` overwrites the search `OR` at L497/L501) | `Document`, `Employee`, `Applicant`, `Agency` | No | Owner name is not a server-side filter; the client filters one page only; the KPI count overwrites the search predicate | 2 |
| TW-002 | `NEW_FEATURE_REQUIRED` (+ BC) | `DocumentsCompliance.tsx` L141, L573-580; `enums.json` (6 locales) | `buildWhere` L348; `dto/filter-documents.dto.ts:16-19` | `Document.entityType`, `Applicant.tier` | No | Candidates are `Applicant` rows with `tier=CANDIDATE`; the filter only knows `entityType` | 3 |
| TW-003 | `NEW_FEATURE_REQUIRED` | `DocumentPreview.tsx`, `EditDocument.tsx`, `CandidateProfile.tsx`, `ApplicantProfile.tsx`, `EmployeeProfile.tsx` | none required | none | No | Preview/edit always navigate back to the global list; no return context exists | 3 |
| TW-004 | `NEW_FEATURE_REQUIRED` | `EditDocument.tsx`, `DocumentPreview.tsx` (extract the preview pane) | optional reuse of `GET /documents/:id/file` | `Document.fileUrl/mimeType` | No | The edit page has no preview component | 3 |
| TW-005 | `PARTIAL` (+ NEW, BC) | `CandidateProfile.tsx` 1539-1560, `ApplicantProfile.tsx`, `EmployeeProfile.tsx`, `workflow/StageDetails.tsx`, `pipelines/WorkflowStageDetailsPage.tsx` | `pipeline.service.ts:1716-1785`, `workflow.service.ts:263-266`, `documents.service.ts` `checkAndAutoCompleteStage` | `DocumentType.required`, `JobAd/JobType.requiredDocuments`, `StageTemplate.requirementsDocuments`, `WorkflowStageRequiredDoc` | Yes (procurement table) | Five unrelated "required documents" sources, no unified resolver; red display only on one tab; no procurement concept | 3 |
| TW-006 | `PARTIAL` (+ BUG) | `employees/ContractsTimeline.tsx`, `WorkHistoryTimeline.tsx`, `EmployeeProfile.tsx` | `contracts.service.ts`, `employee-work-history/*`, `documents.service.ts` (`renew` has no contract sync) | `EmploymentContract.documentId`, `EmployeeWorkHistoryAttachment` | Yes (additive link columns) | Termination upload reuses `EmploymentContract.documentId`, overwriting the contract's document link; work-history attachments are a separate store | 2 (bug) / 3 |
| TW-007 | `CONFIRMED_BUG` | `pages/Dashboard.tsx` L157-176, L575-633; `DocumentsCompliance.tsx` L206-236 | `reports.service.ts` `getDashboard` L1488-1750 (L1587: no `archivedAt` filter) | `Document.archivedAt/deletedAt/status/expiryDate/tenantId` | No | The dashboard counts archived (renewed) documents and uses a different tenant predicate from the list; the widget uses a third predicate | 2 |
| TW-008 | `PARTIAL` (+ NEW, BC) | `DocumentsCompliance.tsx`, `EmployeeProfile.tsx` (archive UI exists); missing in `CandidateProfile.tsx:128`, `ApplicantProfile.tsx:135`, `EmployeeDocumentExplorer.tsx`; `recycle-bin/DeletedRecords.tsx` | `documents.service.ts` archive/unarchive; `recycle-bin/hard-delete.service.ts` (no `deletedAt` check, no storage purge) | `Document.archivedAt/archivedBy/deletedAt`, `storage_purge_queue` | Only if retention is modelled | Archive UI was built for employees only; hard delete is unsafe; no retention model | 3 |
| TW-009 | `CONFIRMED_BUG` (owner) + NEW (revert) | `DocumentsCompliance.tsx:317-337`, `DocumentPreview.tsx:69-100` | `documents.service.ts` `verify` L1175-1290 (returns `docInclude` without owner enrichment) | `Document.status/verifiedById/verifiedAt/notes` | No (revert: permission seed only) | The verify response lacks `ownerName/ownerSystemId`; the frontend replaces the enriched row. There is no controlled revert, but an **uncontrolled** revert path exists via `PATCH /documents/:id` (SEC-02) | 2 / 3 |
| TW-010 | `PARTIAL` (+ BC) | `employees/EmployeesList.tsx` L135-145; `hooks/useSuperUserTenantFilter.ts` (used by 21 pages) | `employees.service.ts:94-166`; `saas/prisma/super-user-tenant-filter.ts` | `Employee.status/tenantId`, `TenantMembership` | No | Status defaults to "All"; tenant defaults to the active tenant; non-platform users have no "all my authorized tenants" concept | 2 |
| TW-011 | `CONFIRMED_BUG` | `EmployeesList.tsx:36` (`STATUSES` contains `SUSPENDED`, lacks `TERMINATED`) | `employees.controller.ts:31-36` (unvalidated query); unused `dto/employee-filter.dto.ts` | `EmployeeStatus` enum (no `SUSPENDED`) | No | The UI list diverged from the Prisma enum; the query is not validated | 2 |
| TW-012 | `NEW_FEATURE_REQUIRED` (+ BC) | `components/applicants/ApplicantFormSteps.tsx` L157-162, L1262-1298; `public/PublicEmployeeApplication.tsx` | `applicants.service.ts` conversion L1520-1600 | `applicants.applicationData`, `employees.emergencyContact/Phone` | No | Mandatory in the wizard validation; the Review step shows an empty block | 2 |
| TW-013 | `PARTIAL` (+ BC) | `EmployeesList.tsx` (no category filter); pattern `ApplicantsList.tsx:241, 623-629` | `employees.service.ts:94-140` (no `jobTypeId` filter); conversion drops `jobTypeId` (`applicants.service.ts:1570-1615`) | `JobType`, `employees.jobTypeId` (exists, indexed) | No (optional data backfill) | Filter never added for employees; conversion does not copy the category | 2 |
| TW-014 | `CONFIRMED_BUG` | `EmployeesList.tsx:137,175`, `ApplicantsList.tsx`, `CandidatesList.tsx` | `employees.service.ts:126` (single-token `contains` per column); `applicants.service.ts:336-388` | name columns | No | "First Last" never matches a single column; no whitespace normalisation; **the search `OR` also overwrites the agency scope (SEC-04)** | 1 (scope) / 2 |
| TW-015 | `PARTIAL` | `pipelines/WorkflowBoardPage.tsx:269-324` (notes never rendered; `NoteModal`/`AdvanceModal` dead code), `WorkflowStageDetailsPage.tsx` | `pipeline.service.ts` `getWorkflowBoardView` L1218-1287, `getWorkflowStageDetails` L1651-1899 (no `deletedAt`/`isPrivate` filter) | `CandidateStageNote`, `ProfileNote` | No | Backend returns notes; the UI never renders them; the details payload leaks deleted and private notes | 4 |
| TW-016 | `PARTIAL` (+ BUG) | `WorkflowBoardPage.tsx` (dead `AdvanceModal`), `WorkflowStageDetailsPage.tsx` | `pipeline.service.ts` `advanceToStage` L1289-1469, `updateProgress` L1471-1535 (sets COMPLETED without the approval gate) | `CandidateStageProgress`, `CandidateStageApproval`, `WorkflowStage` | No | The approval gate exists in only one path; the transition is non-atomic; required documents are not enforced | 4 |
| TW-017 | `PARTIAL` | `components/profile-notes/*`, profile pages | `profile-notes/*` (no RBAC), `pipeline.service.ts` notes | `ProfileNote`, `CandidateStageNote` | Yes for the single-store option | Two disjoint note stores with no linkage | 4 |
| TW-018 | `CONFIRMED_BUG` | profile notes tab | `applicants.service.ts` `convertToEmployee` (documents re-linked at L1655-1658, notes are not); workflow disconnect hard-deletes stage notes | `ProfileNote.ownerType/ownerId`, `CandidateStageNote` | Optional (revision history) | Conversion re-links documents but not notes; the APPLICANT/CANDIDATE `ownerType` is split | 4 |
| TW-019 | `NEW_FEATURE_REQUIRED` | profile notes UI | `notifications.service.ts` (reuse), new reminder service plus cron | new `note_reminders` | Yes (new table) | No reminder model or endpoint exists | 6 |
| TW-020 | `NEW_FEATURE_REQUIRED` | candidate profile | new appointments module (pattern from TW-024 global vs tenant config) | new `appointment_types`, `candidate_appointments`; existing `Visa.appointmentDate` | Yes (2 tables plus seed) | Only a visa-specific date exists | 6 |
| TW-021 | `NEW_FEATURE_REQUIRED` (+ BC) | `notifications/NotificationSettings.tsx` | `notifications-scheduler.service.ts`, `document-digest.cron.ts`, `notification-email-worker.service.ts`, `compliance.cron.ts` | `notification_email_outbox` (raw DDL), `system_settings` | Yes if deferral is required (`notBefore`) | No weekend, holiday or quiet-hours logic anywhere | 5 |
| TW-022 | `PARTIAL` (+ BC) | `settings/DocumentType*.tsx` (single `expiryWarningDays`) | `notifications.service.ts` `DOC_EXPIRY_TIERS=[60,30,14,7]` (hard-coded); unused `NotificationRule` model | `DocumentType.renewalPeriodDays`, `SystemSetting`, `NotificationRule` | No (global) / Yes (per tenant) | Each feature stage introduced its own constant; the rules model was never wired | 5 |
| TW-023 | `PARTIAL` (+ BUG AD-1) | `EditDocument.tsx` / `DocumentPreview.tsx` (mute toggle location) | `notifications.service.ts` `wasExpiryTierNotified` L1810-1825 vs writer using `entityId` L1913-1922 | `Document` (no mute field), `notifications`, outbox | Yes (2 nullable columns) | Dedup key mismatch (`documentId` vs `entityId`), so dedup never matches; no per-document flag | 5 (AD-1 in 2) |
| TW-024 | `CONFIRMED_BUG` (security) | `pipelines/*`, `workflow/*` pages | `pipeline.service.ts:158-216` (`workflowReadWhere()` / `workflowMutateWhere()` inert in production); `workflow.service.ts` | `Workflow.tenantId` (NULL = global template), `CandidateWorkflowAssignment` | No (code-level scoping); data attribution decision | Workflow scoping relies only on the pilot scope, which is `{}` in production | 1 |
| TW-025 | `CONFIRMED_BUG` (security; specific report root cause `NOT_YET_VERIFIED`) | `DocumentsCompliance.tsx`, `services/api.ts` refresh, `Topbar.tsx`, `useSuperUserTenantFilter.ts` | `documents.service.ts` (D1-D25 path table), `auth.service.ts:221-224, 569`, `jwt.strategy.ts:127`, `notifications.service.ts:1522-1595`, `reports.service.ts` | `Document.tenantId` (nullable, denormalised), `TenantMembership` | Data backfill (dry-run first) | Tenant isolation was designed as an opt-in pilot that is disabled in production; per-endpoint retrofits are incomplete; the document tenant drifts; the session tenant drifts | 1 |
| TW-026 | `BUSINESS_CLARIFICATION_REQUIRED` (+ BUG) | `attendance/AttendanceSheet.tsx` (bulk apply), finance pages | `attendance.service.ts` `bulkApply`/`bulkUpsert`; `POST /attendance/bulk` (always 400); finance module (no bulk) | `AttendanceRecord`, `attendance_locked_periods`, `FinancialRecord`, `FinanceTransactionType` | Yes (lock unique-key fix) | Bulk was built as a per-employee month-fill helper; lock unique constraints collide; no caller threading for tenant checks | 6 (bugs 2, security 1) |

Legend: PARTIAL = `PARTIALLY_IMPLEMENTED`, NEW = `NEW_FEATURE_REQUIRED`, BC = `BUSINESS_CLARIFICATION_REQUIRED`, BUG = `CONFIRMED_BUG`.

### Phase 1.1-B status update (document security; `20`, `21`, `22`)

Phase 1.1-B Package B changed **security controls on document paths only**. It did **not** implement any TW feature. The Part A statuses above remain the Phase 0 record; the effect on each requirement is listed here. Nothing is deployed.

| ID | Effect of Phase 1.1-B | Status after Phase 1.1-B |
|---|---|---|
| TW-025 | The confirmed code defects on the document paths are remediated in code. These are D1–D25, which correspond to SEC-02, SEC-05, SEC-07 (document part), SEC-13 (code), SEC-14, SEC-18, SEC-31 and SEC-32. The central owner-authoritative policy covers list, detail, file, bulk, upload, mutations, contracts, compliance, employee sub-resources and the recycle bin (`22`). Phase 1.1-C (`23`): SEC-15 closed in code; action capabilities (REV-027), owner consistency (REV-029), contract link revalidation (REV-030), bulk limits (REV-031) and race guarantees (REV-032) in code; SEC-16 partially remediated in code (private uploads, static allow-list, authorised streaming). Still open: SEC-16 historical public-read objects, personal images (BD-46) and `fileUrl` in responses (BD-47) (**release blocker**), REV-028 list override (BD-01, **release blocker**), SEC-06 notification fan-out, SEC-08 reports. The root cause of the specific customer report is still `NOT_YET_VERIFIED`; BD-01, BD-03, BD-04, BD-05, BD-09 and BD-10 are open | `CONFIRMED_BUG`: **partially remediated in code** |
| TW-009 | The **uncontrolled** revert path (`PATCH /documents/:id` writing `status` or verification fields) is closed: those fields are protected and change only through `POST /:id/verify` (`DOC-META-STATUS-01` → PASS). A concurrent verify now answers 409 `DOCUMENT.STATE_CHANGED`. The owner-enrichment bug and the controlled-revert feature are **not** addressed | `CONFIRMED_BUG` (owner) + NEW (revert): unchanged; the security part is closed |
| TW-008 | Permanent delete through the recycle bin is limited to soft-deleted documents (`RB-HARD-LIVE-01` → PASS); restore and delete are tenant-checked. The archive UI work is not addressed | Unchanged (feature); safety guard added |
| TW-006 | Contract ↔ document links must now belong to the same employee and be readable by the caller (SEC-18). Contract sync after upload and edit is preserved. The renew → contract sync gap is **not** addressed | Unchanged (feature) |
| TW-001, TW-002, TW-003, TW-004, TW-007 | Lists, KPIs and the expiring view are tenant-scoped by the policy. Search, filters and the UI are unchanged. Tenant users no longer see NULL-tenant or foreign-owned documents (`20` §11) | Unchanged (feature) |
| TW-021, TW-022, TW-023 | Compliance alert scope and tenant stamping are corrected (the scheduler uses an explicit internal principal). Notification tiers and digests are unchanged | Unchanged (feature) |
| TW-024, TW-026 | Not in scope (workflow and attendance security excluded by the authorisation) | Unchanged |

### Phase 1.2 status update (approved tenant decisions and workflow / notes security; `27` – `32`)

Phase 1.2 implemented the six business decisions approved on 2026-12-04 (BD-01, BD-03, BD-05, BD-10, BD-46, BD-47; `31`, `32`) and the **secure foundations** of TW-024. No functional notes, reminders or appointments feature was built. Nothing is deployed.

| ID | Effect of Phase 1.2 | Status after Phase 1.2 |
|---|---|---|
| TW-024 | Every workflow and pipeline path is decided by the `WorkflowAccessPolicy`, independent of the pilot (`28`, `29`): lists, board, stats, stage details, candidates, picker, assignment, advance, progress, approvals, notes, configuration and the legacy `/workflow` module. One transition gate (SEC-33); approvers must be tenant members (SEC-34); transactional, locked assignment and advance; new rows tenant-stamped; read-only inconsistency report, no backfill. Global templates stay readable and assignable; tenants can no longer modify them (BD-06 pending) | **Secure foundations CLOSED_IN_CODE** (SEC-09 L1–L11, SEC-28, SEC-33, SEC-34). Functional workflow requirements unchanged |
| TW-015, TW-016 | Built on the TW-024 foundations: board and stage details are tenant-scoped and never show deleted notes; completing or skipping a stage through PATCH is gated like advancing. The main-page features, the private-note semantics (BD-30) and the stage rules (BD-31) are unchanged | Unchanged (feature); prerequisites met |
| TW-017, TW-018 | Profile notes and attachments: tenant scope, action permission (Read Only cannot write) and lifecycle under one rule (REV-035, `28` §7.1). No note migration, no schema change, no author or privacy rule (BD-32, BD-33) | Unchanged (feature); prerequisites met |
| TW-010 | "All Tenants" is server-derived (BD-05); a selection narrows only; list and KPI agree; employee search cannot widen scope (SEC-04) | Security part CLOSED_IN_CODE; UI filter feature unchanged |
| TW-025 | Platform authority only from `PlatformAdmin` (BD-01); no master tenant (BD-03); employee sharing does not share documents (BD-10); personal images private (BD-46); no confidential locators in responses (BD-47). SEC-16 production closure still needs the historical conversion (`27` §4) | Code CLOSED_IN_CODE for the approved decisions; **release blocker SEC-16** remains |
| TW-026, notifications, reports | Not in scope (excluded by the stop condition) | Unchanged |

### Phase 1.3 status update (remaining security remediation; `33` – `37`)

Phase 1.3 closed the remaining security packages in code (REV-038 – REV-044; SEC-06, 08, 10, 21, 22, 25, 29, 30). **No functional requirement was implemented**; security preparation is not functional completion. The per-requirement readiness (actual status, security work done, remaining change, required decisions, dependencies, acceptance criteria and recommended order) is in **`37`**.

| ID | Effect of Phase 1.3 | Status after Phase 1.3 |
|---|---|---|
| TW-001, TW-007, TW-010, TW-014 | Authorized tenant sets for lists, KPIs and exports (REV-038); aggregate dashboard refused rather than mixed | SECURITY_PREPARED; functional changes open |
| TW-016 | Atomic approvals (REV-042); every existing transition condition verified (REV-041, `33` §5) | SECURITY_PREPARED; **BLOCKED by BD-31** for the stage rules |
| TW-019, TW-021, TW-022, TW-023 | Notification recipients derived from the subject's tenant, recipient-only management, validated preferences (SEC-06/25/29) | Foundations ready; functional items NOT_STARTED |
| TW-026 | Attendance tenant gate, strict dates, all-or-nothing bulk validation (SEC-10/22) | SECURITY_PREPARED; **BLOCKED by BD-42** (and BD-39 – BD-41) |
| TW-013, TW-022 | Global settings protected from mass assignment (SEC-21); ownership of global configuration proposed as BD-48 | Functional items NOT_STARTED / BLOCKED (BD-48) |
| TW-024, TW-025 | Security parts CLOSED_IN_CODE; production data (BD-09) and storage (SEC-16) open | Release blocked by `36` §2 |

### Phase 2 status update (approved functional development; `38` – `41`)

Phase 2 implemented the ten authorized requirements under the eleven approved decisions (BD-15, 16, 17, 18, 19, 22, 24, 25, 26, 27, 29; verbatim in `41`). Implementation per requirement is in `38`, test evidence in `39`, review and maintenance in `40`. Part B below keeps the Phase 0 analysis unchanged; where it differs from what was built, `38` is authoritative.

Status values: NOT_STARTED, SECURITY_PREPARED, IN_PROGRESS, PARTIAL, BLOCKED, IMPLEMENTED (in the code and tested; at least one approved criterion not yet demonstrated), VERIFIED (all approved criteria demonstrated).

| ID | Title | Status after Phase 2 | Evidence / what remains |
|---|---|---|---|
| TW-001 | Fix document search | **VERIFIED** | `38` §2; server-side owner name search on all pages (BD-15, BD-16) |
| TW-002 | Candidate entity filter | **VERIFIED** | `38` §5; Applicant / Candidate by the existing tier (BD-17) |
| TW-003 | Document navigation context | **IMPLEMENTED** | `38` §5; open: browser checks for applicant / candidate profile origins, pagination, browser Back, UI tenant switch (`38` §6) |
| TW-004 | Preview during editing | **IMPLEMENTED** | `38` §5; open: browser checks for image preview, unsupported type, missing file, save with preview open, Cancel, blob revocation (`38` §6) |
| TW-005 | Required documents tracking | PARTIAL / BLOCKED | Unchanged (BD-20, BD-31) |
| TW-006 | Contract attachment integration | SECURITY_PREPARED / PARTIAL | Unchanged (BD-21) |
| TW-007 | Expired document counter | **IMPLEMENTED** | `38` §4; one Bratislava-day expiry rule for list, KPIs, dashboard, compliance, reports (BD-22). **BLOCKED part**: dashboard-level aggregate counter for multi-tenant users (product decision, `08` Phase 2 status). Follow-up: digest cron predicate |
| TW-008 | Archived document management | SECURITY_PREPARED / PARTIAL | Unchanged (BD-23, BD-09) |
| TW-009 | Document approval improvements | **VERIFIED** | `38` §4; owner kept after verify / reject; controlled revert with `documents:revert-verification` (BD-24) |
| TW-010 | Default employee filters | **VERIFIED** | `38` §3; Active + all authorized tenants; KPIs follow filters (BD-25) |
| TW-011 | Employee status filter | **VERIFIED** | `38` §3; six statuses, invalid values rejected (BD-26) |
| TW-012 | Emergency contact | **VERIFIED** | `38` §3; hidden on public form, optional for staff, required before conversion (BD-27) |
| TW-013 | Job categories | NOT_STARTED / BLOCKED | Unchanged (BD-28, BD-48) |
| TW-014 | Full-name search | **VERIFIED** | `38` §2; first / last / full name, partial, normalized (BD-16, BD-29) |
| TW-015 | Workflow main page notes | SECURITY_PREPARED | Unchanged (BD-30) |
| TW-016 | Workflow stage transition | SECURITY_PREPARED / BLOCKED | Unchanged (BD-31) |
| TW-017 | Centralized profile notes | SECURITY_PREPARED | Unchanged (BD-32) |
| TW-018 | Notes preservation | NOT_STARTED | Unchanged (BD-33) |
| TW-019 | Note reminders | NOT_STARTED | Unchanged (BD-34; migration) |
| TW-020 | Candidate appointments | NOT_STARTED | Unchanged (BD-35, BD-06; migration) |
| TW-021 | Weekend notification restrictions | NOT_STARTED | Unchanged (BD-36) |
| TW-022 | Expiry notification periods | NOT_STARTED / BLOCKED | Unchanged (BD-37, BD-48) |
| TW-023 | Document-level notification controls | NOT_STARTED | Unchanged (BD-38) |
| TW-024 | Workflow tenant scope | Security CLOSED_IN_CODE; functional open | Unchanged; REV-047 harnesses re-run green (`40` §7) |
| TW-025 | Document tenant scope | Security largely CLOSED_IN_CODE | Unchanged; release blocker SEC-16 remains |
| TW-026 | Bulk non-attendance transactions | SECURITY_PREPARED / BLOCKED | Unchanged (BD-39 – BD-42); **new SEC-35** (attendance locks not tenant-scoped, `40` §8) is release-blocking |

Totals: 7 VERIFIED, 3 IMPLEMENTED, 0 IN_PROGRESS, 16 unchanged.

### Phase 3 status update (approved decisions 1.1 – 1.5; `42` – `47`)

Phase 3 implemented the five approved decisions recorded verbatim in `46`:
- 1.1: dashboard document-counter aggregation
- BD-21: contract and termination documents
- BD-23: archived documents
- BD-28: job-category filter
- BD-41-A: tenant-isolated payroll locks (a partial approval)

It also completed the open Phase 2 acceptance criteria (`45`), and handled the review items of Package E:
- REV-053 fixed
- REV-054 recorded
- TW-005 documented

Test results are in `43`. Only the requirements whose status changed are listed below; every other row of the Phase 2 table is unchanged.

| ID | Title | Status after Phase 3 | Evidence / what remains |
|---|---|---|---|
| TW-003 | Document navigation context | **VERIFIED** | `45` §1. Browser checks `BR3-NAV-*` cover the profile origins, history, Back / Forward / refresh, tenant switch, session replacement, expiry and revocation. One gap: the attendance entry point has source evidence only |
| TW-004 | Preview during editing | **VERIFIED** | `45` §2; browser checks `BR3-PREV-*` |
| TW-005 | Required documents tracking | PARTIAL / BLOCKED | Architecture and proposed design in `42` §7 (documentation only). Finding: archived documents still satisfy stage requirements (not changed; BD-20 / BD-31) |
| TW-006 | Contract attachment integration | **IMPLEMENTED** (part BLOCKED) | `42` §3.1. The termination file is a separate document and never overwrites the contract's document (BD-21). **BLOCKED:** the contract-history reference needs an additive column, proposed in `46` §6.2 and not authorized |
| TW-007 | Expired document counter | **VERIFIED** | `45` §3. Authorized aggregation with explicit scope labels (decision 1.1) |
| TW-008 | Archived document management | **VERIFIED** (approved scope) | `42` §3.2. Active / Archived / All views on every surface; audited archive and restore; superseded restores refused. Retention, legal hold and destruction stay pending (BD-23 remainder, BD-09) |
| TW-013 | Job categories | **VERIFIED** (approved scope) | `42` §4. Server-side filter with No Category, totals and KPIs follow it, category copied on conversion, no backfill. Tenant-scoped categories and BD-48 stay pending |
| TW-026 | Bulk non-attendance transactions | SECURITY_PREPARED / BLOCKED | Unchanged (BD-39 – BD-42). **SEC-35 is fixed in code** under BD-41-A (`44`); its production migration is not authorized, so it stays a release blocker |

Totals after Phase 3: 12 VERIFIED, 1 IMPLEMENTED (TW-006, part blocked), 0 IN_PROGRESS, 13 unchanged.

### Phase 4 status update (ten approved decisions of 2026-12-05; `48` – `53`)

Phase 4 implemented the ten decisions recorded in `53`:
- TW-006-SCHEMA, REV-054, BD-41-B;
- BD-06, BD-20, BD-30, BD-31, BD-32, BD-33;
- TW-005-SCHEMA.

Results:
- **Tests (`49`):** 595 / 595 executed, 589 PASS, 6 OBSERVED; 46 Phase 4 HTTP tests; 19 / 19 browser checks; 10 / 10 negative controls caught.
- **Migrations:** the three are validated **locally only** (`52`). Production application is not authorized.

Only the rows whose status changed are listed.

| ID | Title | Status after Phase 4 | Evidence / what remains |
|---|---|---|---|
| TW-003 | Document navigation context | **VERIFIED** (gap closed) | The attendance entry point now has browser evidence (P4BR-18) |
| TW-005 | Required documents tracking | **VERIFIED** (approved scope; migration local only) | One resolver over stage + job type + job ad; VERIFIED-only satisfaction; red display; procurement tracking that never satisfies (`50`). **Blocked:** procurement transition rules and notifications (not approved). **Operationally pending:** the TW-005 production migration |
| TW-006 | Contract attachment integration | **VERIFIED** (approved scope; migration local only) | Structured `terminationDocumentId`; atomic end (REV-058); the original contract document preserved (`48` §2). **Operationally pending:** production migration. Historical rows are not linked automatically (not authorized) |
| TW-015 | Workflow main page notes | **VERIFIED** | Latest three visible notes per row, View All with earlier stages, privacy before the limit (BD-30, `51` §3) |
| TW-016 | Workflow stage transition | **VERIFIED** (forward transitions) | Documents and approval gates on every forward path, no skipping, board Complete, eligible approvers (BD-31, `50` §3). **Pending:** backward transitions and reopening (unchanged by decision) |
| TW-017 | Centralized profile notes | **VERIFIED** (locally; migration and backfill pending) | `profile_notes` is the single store; one note policy (BD-32, `51`). **Operationally pending:** BD-32 production migration and historical backfill |
| TW-018 | Notes preservation | **VERIFIED** | Notes kept on Applicant → Candidate; moved inside the conversion transaction on → Employee with author, time, attachments, provenance and privacy (BD-33). Conversion is atomic (REV-054) |
| TW-024 | Workflow tenant scope | Security CLOSED_IN_CODE; **BD-06 VERIFIED** | Global templates usable by all and modified only by PlatformAdmin; execution data isolated (`BD06-*`) |
| TW-026 | Bulk non-attendance transactions | SECURITY_PREPARED / BLOCKED | **BD-41-B** is enforced: a tenant-wide lock blocks every employee of that tenant only (`41-*`). Bulk finance and the rest of BD-41 (historical global locks, finance locks) stay pending; BD-39, BD-40 and BD-42 are open. The SEC-35 / BD-41 production migration is still not authorized |

Totals after Phase 4: **18 VERIFIED** (some limited to the approved scope or to local migration validation, as stated), 0 IMPLEMENTED-only, **8 not done**:
- TW-019, TW-020, TW-021, TW-022 and TW-023: features not started; their decisions are pending (BD-34 – BD-38) and the features are excluded from Phase 4.
- TW-024 and TW-025: security closed in code; release blockers BD-09 and SEC-16 remain.
- TW-026: blocked.

### Phase 5 status update (eight approved decisions of 2026-12-05; `54` – `59`)

Phase 5 implemented the decisions recorded in `58` (Arabic verbatim, with the English interpretation): BD-36, BD-37, BD-38, BD-48, P5-NOTIFICATION-SCHEMA, P4-DOB, P4-DOCUMENT-TYPE-ID, P4-ADVANCE-DIALOG.

Results:
- **Tests (`55`):** 635 declared / 635 executed: **629 PASS**, 6 OBSERVED (pending decisions, unchanged), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR; 15 Package A HTTP tests (46) and 25 notification tests (47); 14 / 14 browser checks; 17 of 18 caught with assertion evidence (NC-08 – NC-15: 8 / 8; NC-01 – NC-07B: 9 / 10); NC-07 not caught by a test (refused by the database constraint, reported separately); restored builds green.
- **Migrations:** TW-023, TW-022 and TW-021 are validated **locally only** (`57`; executor self-test 74 / 74, Phase 4 validation 102 / 102). Production application is not authorized.

Only the rows whose status changed are listed.

| ID | Title | Status after Phase 5 | Evidence / what remains |
|---|---|---|---|
| TW-021 | Weekend notification restrictions | **VERIFIED** (approved scope; migration local only) | `56` §2–§3; `P5-OUTBOX-WEEKEND-01`, `P5-DIGEST-WEEKEND-01`, `P5-INAPP-NOT-DEFERRED-01`; NC-09. **Pending:** production migration; holidays (not in scope) |
| TW-022 | Expiry notification periods | **VERIFIED** (approved scope; migration local only) | `56` §4; `P5-EXPIRY-*`, `P5-DEDUP-CONCURRENT-01`, P5BR-09 – 12; NC-08. **Pending:** production migration; tenant-scoped intervals (not approved) |
| TW-023 | Document-level notification controls | **VERIFIED** (approved scope; migration local only) | `56` §5; AD-1 fixed by the ledger; `P5-MUTE-*`, `P5-ARCHIVE-ALERTS-01`, P5BR-01 – 05; NC-13. **Pending:** production migration |

Totals after Phase 5: **21 VERIFIED** (some limited to the approved scope or to local migration validation, as stated), **5 not done**:
- TW-019 and TW-020: not started; BD-34 and BD-35 pending;
- TW-024 and TW-025: security closed in code; release blockers BD-09 and SEC-16 remain;
- TW-026: blocked.

VERIFIED is not production readiness.

### Phase 6 status update (eleven approved decisions of 2026-12-05; `60` – `67`)

Phase 6 implemented the decisions recorded in `66` (Arabic verbatim, with the English interpretation): BD-34, BD-35, BD-39, BD-40, BD-41-C (a **partial** approval of BD-41), BD-42, P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA, P6-LOCALIZED-ERRORS, P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA; and the review corrections REV-066 – REV-071, R-3, R-4 and F-1.

Results (`61`):
- **Suite:** 703 declared / 703 executed: **698 PASS**, 5 OBSERVED (pending decisions, unchanged), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR. Phase 6 files: 48: 18, 49: 8, 50: 13, 51: 13, 52: 14, 08: 3 new, all PASS.
- **Browser:** 17 / 17 (`61` §4), English and Arabic RTL, desktop and phone width.
- **Negative controls:** 32 of 33 caught with assertion evidence (NC-01 – NC-30, one run on the final build); NC-07 not caught by a test (refused by the database constraint, reported separately); restored build green (`61` §3).
- **Migrations:** the five Phase 6 migrations are validated **locally only** (`65`; executor self-test 157 / 157 over all 11 managed migrations). Production application is not authorized.

Only the rows whose status changed or was strengthened are listed. A requirement verified in an earlier phase is not counted again.

| ID | Title | Status after Phase 6 | Evidence / what remains |
|---|---|---|---|
| TW-019 | Note reminders | **VERIFIED** (approved scope BD-34; migration local only) | One assignee, Europe/Bratislava date and time with DST refusal, versioned delivery on the notification engine, revalidation of the assignee and note access at delivery, history and audit, conversion continuity (`63` Part C). Test 50 (13), NC-23, P6BR-01 – 04, 09, 15, 17. **Pending:** production migration `saas_twp6_3_note_reminders`. Recurring reminders not approved |
| TW-020 | Candidate and employee appointments | **VERIFIED** (approved scope BD-35; migration local only) | Appointment API, list, profile tab, optional explicit reminder to the responsible user, tenant scope before filters, conversion carry-over in the conversion transaction, visa date read-only (`63` Part D). Test 51 (13), NC-24, P6BR-05 – 09, 17. **Pending:** production migration `saas_twp6_4_appointments`. External calendar integration not approved |
| TW-026 | Bulk non-attendance transactions | **VERIFIED** (approved scope BD-39, BD-40, BD-41-C, BD-42; migration local only) | Server preview, stale-token confirmation, one transaction, idempotency, payroll locks on the bulk and the individual paths, aggregate and per-record audit, `finance:bulk-create` (`64`). Tests 52 (14) and 08 (3), NC-25 – NC-29, P6BR-10 – 14, 17. **Pending:** production migration `saas_twp6_5_financial_batches`; production permission synchronization and role assignment (separate operations); historical global locks and the rest of BD-41; CSV import (not approved) |
| TW-005 | Required documents tracking | **VERIFIED** (strengthened; migration local only) | Required documents referenced by `documentTypeId` (`document_requirement_refs`): a rename keeps the requirement, legacy names resolve strictly, unknown names fail closed, reconciliation guesses nothing (`60` §3). Test 49 (8), NC-22, P6BR-16. **Pending:** production migration `saas_twp6_2_document_requirement_refs` and the reconciliation report on real data (Phase 7) |
| TW-016 | Workflow stage transition | **VERIFIED** (forward transitions; strengthened) | Stage-template requirements use the same id references, so a renamed type cannot silently drop a transition gate (`P6-DTREF-*`). Backward transitions and reopening unchanged by decision |
| TW-018 | Notes preservation | **VERIFIED** (strengthened) | Note reminders and appointments move with the person inside the conversion transaction; a failed conversion leaves them untouched (`P6-REM-CONVERSION-01`, `P6-APT-CONVERSION-01`, `-02`, P6BR-09) |
| TW-021 | Weekend notification restrictions | **VERIFIED** (strengthened; migrations local only) | Durable digest runs with Monday 08:00 eligibility; weekend intervals not lost (REV-068; `P6-DIGEST-MONDAY-EARLY-01`, `-WEEKEND-INTERVALS-01`, `-CALENDAR-01`; NC-18) |
| TW-022 | Expiry notification periods | **VERIFIED** (strengthened; migrations local only) | E-mail ledger keys per logical reminder and interval: no repeat, no retrospective reminder (REV-067; `P6-DIGEST-NO-REPEAT-01`; NC-17) |
| TW-023 | Document-level notification controls | **VERIFIED** (strengthened; migrations local only) | Per-event preference per digest row; `UNKNOWN` neither delivers nor is consumed and is retried; one ownership and eligibility rule revalidated before delivery (REV-066, REV-070; NC-16, NC-20, NC-30) |
| TW-024 | Workflow tenant scope | **OPERATIONALLY_PENDING** | Security closed in code and verified; release gates not yet demonstrated (BD-09 dry run, production configuration, final operational validation; `36` §11) |
| TW-025 | Document tenant visibility | **OPERATIONALLY_PENDING** | Security closed in code and verified; release gates not yet demonstrated (SEC-16 historical migration and real provider-bucket verification; `36` §11) |

Totals after Phase 6: **24 VERIFIED** (TW-001 – TW-023 and TW-026; several for the approved scope only or with local-only migration validation, as stated) and **2 OPERATIONALLY_PENDING** (TW-024, TW-025). This is a development result, not production readiness: the production migrations, the release gates (`36` §11) and final operational validation remain.

### Phase 7A status update (engineering release readiness; `68` – `77`)

Phase 7A added no new features. It closed the engineering release blockers under the nine approvals of 2026-12-05 (`77`) and re-accepted every requirement against its original request. The authoritative final record is **`73`**. It gives, for every requirement:
- the original request;
- the approved scope;
- the implemented behaviour;
- source paths;
- HTTP, security, browser and migration evidence;
- limitations, pending decisions and operational prerequisites.

Phase 7A uses its own status vocabulary: VERIFIED_LOCALLY, IMPLEMENTED, PARTIALLY_REMEDIATED, BLOCKED, OPERATIONALLY_PENDING.

| Change in Phase 7A | Requirements affected |
|---|---|
| P7-FINANCE-PERMISSION / P7-FINANCE-SCOPE (1.7, 1.8): explicit `finance:bulk-create` for every actor; every employee transaction payroll-affecting; bonuses and lock-exempt types excluded | TW-026 (no bonus support is claimed) |
| REV-072 – REV-075, REV-077: lock, decimal, token and actor-revalidation corrections | TW-026 |
| REV-076: expiry reminders revalidated at delivery; legacy deferral adopted once | TW-021, TW-022, TW-023 |
| BD-07, BD-08, BD-45 (1.4 – 1.6) | TW-024, TW-025 (isolation matrix `73` §3) |
| NC-07 controlled 409 | TW-006 |
| MIG-01 / L-1 / L-2 (1.2): every feature migration is installed by `release-migrate` and verified at start-up | TW-005, 006, 017, 019 – 023, 026 |
| RR-01 secure restore | TW-025 (restored confidential files) |

**Totals after Phase 7A (`73` §1):**
- **26 / 26 VERIFIED_LOCALLY** for their approved scope.
- Twelve of them have parts outside the approved scope. Two of those parts are BLOCKED on pending decisions: TW-008 retention, TW-016 reopening.
- **26 / 26 OPERATIONALLY_PENDING** for release.

TW-024 and TW-025 remain OPERATIONALLY_PENDING. The KLC report of TW-025 is not claimed to be operationally resolved. VERIFIED_LOCALLY is not production readiness.

### Phase 7A-RBAC status update (authorization compatibility; `80` – `86`)

Phase 7A-RBAC added no business feature. It implemented the seventeen authorization decisions of 2026-12-06 (`80`):
- D-07 / REV-078;
- S-1, D-01, D-02, D-03;
- R-01 – R-11;
- REV-079 – REV-081.

It then re-accepted the roles **with the actual default grants** (Profile B fixture, `84`). No requirement changed status. The changes below affect who may use a requirement's behaviour, not the behaviour itself.

| Change in Phase 7A-RBAC | Requirements affected |
|---|---|
| D-02 final default matrix: a fresh installation grants every role exactly the catalog (`81`); no wildcard for System Admin or Read Only | all (role access); TW-024 |
| R-01 – R-11: agency creation, payroll lock (explicit), HR finance read-only, company profiles, restore, fleet, workflow templates, Finance without documents, agency deletion requests, Read Only allowlist | TW-005, TW-006, TW-008, TW-026; TW-024 |
| S-1 own-account routes (profile, preferences, password, own photo) for every role | TW-024 |
| D-01 membership administration (`tenants:manage-members`, last-administrator guard) and D-03 user + membership atomic | TW-024, TW-025 |
| D-07 / REV-078 safe permission management (P1 – P6, change sets, history); no automatic grant to an existing installation | operational prerequisite for every requirement (Phase 7B change set) |
| BD-05 corrections found by the default-role acceptance: applicant by-id routes; deletion-request queue (`84` §6) | TW-024, TW-025 |

**Totals after Phase 7A-RBAC:**
- Unchanged from `73`: 26 / 26 VERIFIED_LOCALLY for their approved scope.
- 26 / 26 OPERATIONALLY_PENDING.

An existing installation receives none of the new default grants automatically. Applying them is a reviewed Phase 7B change set (`82`, `81` §9).

## Part B — Detailed traceability records

### TW-001 — Fix Document Search

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 57-207, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-001, as stated by the product owner):** Fix document search when a specific document type is selected. Ensure owner-name search works correctly in combination with document type, tenant, status, and other filters.


##### 1. Status: **CONFIRMED_BUG** (owner search is not server-side; client-side owner filter on a single page) + **PARTIALLY_IMPLEMENTED** (text search over doc fields works). Exact customer click-path still to be reproduced [A].

##### 2. Existing business logic [V]
Frontend `src/app/pages/documents/DocumentsCompliance.tsx` (route `/dashboard/documents-compliance`, `routes.ts:180`; title "Documents & Compliance"):
- Filter state L138-155. Server-sent params (L210-222):
  ```ts
  ...(search ? { search } : {}), ...(statusFilter ? { status: statusFilter } : {}),
  ...(typeFilter ? { documentTypeId: typeFilter } : {}), ...(entityTypeF ? { entityType: entityTypeF } : {}),
  ...(docIdFilter ? { docId } ...), ...(docNumFilter ? { documentNumber } ...),
  ...(expFrom ? { expiryDateFrom } ...), ...(expTo ? { expiryDateTo } ...),
  ...(archivedView !== 'active' ? { archived: archivedView } : {}),
  ```
  plus `tenantId` via `tenant.applyToParams` and `page`, `limit: 30` (L156).
- **Client-only filters** applied to the *current page only* (`displayData`, L267-312):
  ```ts
  if (ownerFilter) {
    const q = ownerFilter.toLowerCase();
    data = data.filter(d => (d.ownerName ?? '').toLowerCase().includes(q)
      || (d.ownerSystemId ?? '').toLowerCase().includes(q));
  }
  ```
  Same for `complianceFilter` (L271), `verifierFilter` (L277-284), `issueFrom/issueTo` (L285-293). `ownerFilter`, `verifierFilter`, `complianceFilter`, `issueFrom/To` are **not** in the `load` deps (L236) nor sent to the server.
- Owner input: L605-610 placeholder `ownerPh` = "Owner name / ID" (`src/i18n/locales/en/pages.json:2402`). Main search placeholder `searchPh` = "Search name, doc number, business ID, issuer…" (`pages.json:2399`).
- Header count uses server total: `documentsCount { count: meta.total }` (L781) and pagination `meta.totalPages` (L782-788, L986-994) — unaffected by client filters.
- No debounce / no stale-response guard: every keystroke triggers `load(1)` (L238); no AbortController or request sequence (grep: none in file). `setSearchParams` is never called (only read at init, L124/L138-154) → filters are not reflected in the URL.

Backend `backend/src/documents/documents.service.ts`:
- `buildWhere(filter)` L312-371:
  ```ts
  const where: any = { deletedAt: null };
  if (filter.archived === 'archived') where.archivedAt = { not: null };
  else if (filter.archived === 'all') { }
  else where.archivedAt = null;
  if (filter.search) {
    where.OR = [
      { name: { contains: filter.search, mode: 'insensitive' } },
      { documentNumber: { contains: ... } }, { docId: { contains: ... } }, { issuer: { contains: ... } },
    ];
  }
  if (filter.status === 'EXPIRING_SOON') { where.expiryDate = { not: null, gt: now, lte: fwd60 }; }
  else if (filter.status === 'EXPIRED') { where.AND = [...(where.AND ?? []), { OR: [{ status: 'EXPIRED' }, { expiryDate: { lt: new Date() } }] }]; }
  else if (filter.status) { where.status = filter.status; }
  if (filter.documentTypeId) where.documentTypeId = filter.documentTypeId;
  if (filter.entityType)     where.entityType     = filter.entityType;
  ...
  if (filter.expiryDateFrom || filter.expiryDateTo) { where.expiryDate = {}; ... }   // L364-368
  ```
  → **Search never touches owner name** (owner is polymorphic `entityType`+`entityId`; no relation to join).
- `findAll` L375-454: `where = { ...buildWhere(filter), ...t, ...(superTenantPredicate ? {} : activeTenantWhere(caller)) }` (L390-393); SUPER override pushes `{ OR: [superTenantPredicate, ...entityOr] }` into `where.AND` (L394-413) — this does **not** clobber the search `OR` (verified). Owner names are resolved **after** paging for the returned items only (L431-451: `ownerName`, `ownerSystemId` = employeeNumber / candidateNumber ?? leadNumber; AGENCY/USER/ATTENDANCE → `ownerName: null`).
- DTO `backend/src/documents/dto/filter-documents.dto.ts` extends `PaginationDto` (`search`, `page`, `limit≤1000`, `sortBy`, `sortOrder` — `backend/src/common/dto/pagination.dto.ts`). Has `status`, `documentTypeId`, `entityType` (plain `@IsString`, no enum check), `entityId`, `docId`, `documentNumber`, `issueDateFrom/To`, `expiryDateFrom/To`, `uploadedById`, `verifiedById`, `tenantId`, `archived`. **No owner-name field.**

##### 3. Frontend files
- `src/app/pages/documents/DocumentsCompliance.tsx` (main; L138-155, L206-238, L267-312, L546-624, L781)
- `src/app/services/api.ts:737-759` (`documentsApi.list`, `documentsApi.kpis`; drop empty params)
- Secondary: `src/app/pages/documents/EmployeeDocumentExplorer.tsx:458-503` (`filterAndSortDocs`: client-side search over name/documentNumber/docId only; type filter is free-text "contains" on `documentType.name`), `src/app/pages/documents/DocumentsDashboard.tsx:22-27` (loads `limit: 200`, no search).

##### 4. Backend files
- `backend/src/documents/documents.service.ts` (`buildWhere` L312-371, `findAll` L375-454, `getKpis` L467-507)
- `backend/src/documents/dto/filter-documents.dto.ts`
- `backend/src/documents/documents.controller.ts:41-63`
- Tenant helpers: `backend/src/saas/prisma/active-tenant-where.ts`, `super-user-tenant-filter.ts`

##### 5. DB models/fields
`Document.{name, documentNumber, docId, issuer, documentTypeId, entityType, entityId, status, expiryDate, archivedAt, deletedAt, tenantId}`; `Employee.{firstName, lastName, employeeNumber, tenantId, deletedAt}`; `Applicant.{firstName, middleName, lastName, candidateNumber, leadNumber, tier, tenantId, deletedAt}`; `Agency.name`; `User.{firstName,lastName}`.

##### 6. Permissions & tenant controls [V]
`documents:read` (+ role list). Tenant: non-platform → strict `Document.tenantId = caller.tenantId` (L392); platform with selected tenant → `OR(Document.tenantId = T, owner ∈ T's employees/applicants/agencies)` (L394-413). Pilot scope `t` normally `{}`.

##### 7. Existing tests
None for search/filters (see 0.5).

##### 8. Verified gaps [V]
1. **Owner-name search is not implemented server-side.** Main `search` covers `name|documentNumber|docId|issuer` only (L322-329).
2. **"Owner name / ID" filter is client-side over the current 30-row page** (L272-276). Results beyond page 1 are never found; `meta.total` and pagination remain those of the unfiltered server query (L781-788), producing "Documents (N)" with an empty table and empty "next" pages.
3. Same page-only defect for `verifierFilter`, `complianceFilter`, `issueFrom/issueTo` (L271-293) even though the backend already supports `issueDateFrom/issueDateTo` and `verifiedById` (DTO; `buildWhere` L350-363).
4. `ownerSystemId` match uses the *current* person number; main search over `docId` uses the number *at creation* (0.2) → searching a candidate/employee number misses docs created under the lead/candidate number.
5. **KPI tiles drop the search predicate** — `getKpis` L497 and L501:
   ```ts
   this.prisma.document.count({ where: { ...where, status: 'VERIFIED' as any, OR: [{ expiryDate: null }, { expiryDate: { gt: fwd60 } }] } }),
   this.prisma.document.count({ where: { ...where, OR: [{ status: 'EXPIRED' as any }, { expiryDate: { lt: now } }] } }),
   ```
   The literal `OR:` key overwrites `where.OR` set by `buildWhere` (L323) when `search` is present → "Valid" and "Expired" tiles ignore the search text while the list honours it.
6. `getKpis` L499 `{ ...where, expiryDate: { not: null, gt: now, lte: fwd60 } }` overwrites a user `expiryDateFrom/To` range (L364-368) → "Expiring soon" tile ignores the expiry-range filter.
7. List: `status=EXPIRING_SOON` + `expiryDateFrom/To` — L336 sets `where.expiryDate`, then L365 replaces it with `{}`+range → 60-day window silently lost.
8. "Valid" tile (L497: VERIFIED and expiry null or >60d) ≠ list for `status=VERIFIED` (L344-345: stored status only, includes expired/expiring VERIFIED rows) → clicking the tile (D&C L505) shows more rows than the tile count.
9. No debounce and no stale-response protection (L206-238) → out-of-order responses can render results for a previous filter combination (e.g. typed text before the type was selected).
10. `entityType` DTO is unvalidated `@IsString` → unknown value (e.g. `CANDIDATE`) is passed to Prisma enum filter → runtime error (500) [V code path; HTTP status ASSUMPTION].
11. Document-type dropdown lists only `isActive: true` types (`backend/src/settings/settings.service.ts:564-570`), localized names (`settings.controller.ts:211-221`); does not filter `deletedAt` — minor.

##### 9. Root cause (evidence-backed)
- Owner is polymorphic (`entityType`+`entityId`, schema L810-811) so Prisma cannot `contains` on owner name; the implementation compensated with a **client-side** filter over one page (`DocumentsCompliance.tsx:272-276`) instead of resolving owners server-side. Any server-side filter (documentTypeId, status, tenant, entityType) changes which 30 rows form page 1, so owner matches outside that page disappear. Selecting a document type is the typical trigger because it re-partitions/re-sorts the paged set (newest 30 of that type) [mechanism V; that this is the customer's exact path = A].
- Counter inconsistencies come from object-spread key collisions in `getKpis` (L497, L499, L501).
- Note: the backend combination `search OR` + `documentTypeId` + tenant `AND` in `findAll` is syntactically correct [V]; a pure `search`+`documentTypeId` failure on doc-name/number/docId/issuer text could not be demonstrated from code — if the customer typed owner names into the main search box, that never worked (with or without type).

##### 10. Proposed minimal implementation (reuse existing code)
Backend (`documents.service.ts`):
1. Add `ownerSearch?: string` to `FilterDocumentsDto` (or reuse `search` and extend its OR — recommended: keep a dedicated `ownerSearch` so the UI's existing two inputs keep their meaning; additionally include owner matches in the main `search` OR for convenience — product decision).
2. New private `async resolveOwnerPredicate(term, caller, superTenantPredicate)`:
   - Tokenize term on whitespace; each token must match (AND) `firstName|lastName|middleName contains insensitive` OR the person number (`employeeNumber` / `candidateNumber` / `leadNumber`).
   - Query `employee.findMany` and `applicant.findMany` with the **same tenant predicate as the list** (`activeTenantWhere(caller)` or the selected SUPER tenant) and `select: { id: true }`, cap (e.g. 5 000 ids) with a 400 "refine search" if exceeded.
   - Return `{ OR: [{ entityType: 'EMPLOYEE', entityId: { in: empIds } }, { entityType: 'APPLICANT', entityId: { in: appIds } }] }` (reuse the exact shape already used at L405-408). Optionally `AGENCY` by `agency.name`.
   - Push into `where.AND` (never assign `where.OR`) — same pattern as L340-343/L409-412.
3. Convert `buildWhere` usage so both `findAll` and `getKpis` call a shared `async buildScopedWhere(filter, caller)` (tenant + owner + filters) to remove the duplicated L378-413 / L468-490 blocks.
4. Fix KPI collisions: `count({ where: { AND: [where, { status: 'VERIFIED', OR: [...] }] } })`, `count({ where: { AND: [where, { OR: [EXPIRED…] }] } })`, `count({ where: { AND: [where, { expiryDate: { not: null, gt: now, lte: fwd60 } }] } })`.
5. Fix L336 vs L364: build `expiryDate` as merged object (or push range into `AND`).
6. Validate `entityType` with `@IsIn([...EntityType values, 'CANDIDATE', 'LEAD'])` (ties to TW-002).
Frontend (`DocumentsCompliance.tsx`):
7. Send `ownerSearch` (and `issueDateFrom/To`) to server; add them to `load` deps; remove the client-side filters for those; debounce text inputs (~300 ms) and ignore stale responses (request counter or AbortController in `apiFetch` call).
8. Keep KPI params in sync (L229 already strips only status/paging, so new params flow automatically).

##### 11. DB migration needed?
No (for the id-list approach). Optional: trigram/`unaccent` indexes on `employees(first_name,last_name)`/`applicants(...)` only if performance or accent-insensitive search is required → would need a migration + Postgres extension (business decision).

##### 12. Security implications
- Owner id resolution MUST use the same tenant predicate as the list; otherwise names from other tenants could influence results (no direct leakage of names since only ids are used, but timing/count side channel) [V design].
- Platform authority path must keep `assertRequestedTenantExists` (L383).
- Agency-scoped visibility: `findAll` currently applies no agency/EmployeeAgencyAccess restriction for external agency users holding `documents:read` (not touched by this change; flagged for the security owner) [V absence; impact A].
- Cap id-list size to avoid DoS via very short terms (e.g. 1 letter).

##### 13. Regression risks
- Changing `getKpis` predicate shape changes tile numbers (they become correct but different from today).
- Large `IN` lists (already used by SUPER path) — query plan/perf on big tenants [A].
- `search` semantics if owner names are added to the main search: more results.
- Removing client-side filters changes pagination behaviour (now correct).

##### 14. Dependencies
- TW-002 (CANDIDATE virtual entity type should be resolved by the same owner-resolution helper).
- TW-007 (shared `buildScopedWhere` + KPI fix are the same code).

##### 15. Acceptance criteria
- Owner full name (any order of first/last tokens, case-insensitive) or person number returns all matching docs across **all pages**, with correct `meta.total`.
- Owner search combined with each of: documentTypeId, status (incl. EXPIRED/EXPIRING_SOON), entityType (incl. CANDIDATE), tenant (SUPER override), archived view, expiry/issue ranges → result = intersection; tiles reflect the same intersection (except status).
- Main search (`name|documentNumber|docId|issuer`) still works combined with every filter; KPI tiles honour it.
- No cross-tenant owner matches.

##### 16. Required automated tests
- Backend unit tests (introduce jest or a ts-node harness like `documents-isolation.ts`) for `buildScopedWhere`: produced Prisma `where` never has a top-level `OR` overwritten; search + EXPIRED + SUPER-tenant all present under `AND`.
- DB harness (extend `backend/scripts/saas/phase2/documents-isolation.ts` / fixture `__fixture__/phase220-documents-seed.sql`): owner search across >1 page; owner search + type; owner in other tenant not returned; KPI counts == list totals for each status with search active.
- Static check script (`scripts/*.mjs` style) asserting `getKpis` contains no `{ ...where, OR:` pattern.
- Frontend: if a test runner is introduced, test that owner filter is sent as a query param (otherwise a static grep check that `ownerFilter` no longer filters `documents` client-side).

##### 17. Open business decisions
- Should the main search box also match owner names, or only the dedicated "Owner" field?
- Accent-insensitive matching for Slovak/German names (requires `unaccent`)?
- Should owner search include agencies/users/attendance owners?
- Include soft-deleted owners' documents?

### TW-002 — Candidate Entity Filter

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 208-264, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-002, as stated by the product owner):** Add Candidate to the entity-type filter in Documents & Compliance.


##### 1. Status: **NEW_FEATURE_REQUIRED** (with BUSINESS_CLARIFICATION on what "Applicant" should then mean)

##### 2. Existing business logic [V]
- Entity select `DocumentsCompliance.tsx:573-580` offers only `__all__`, `APPLICANT` ("Applicant"), `EMPLOYEE` ("Employee") (labels from `src/i18n/locales/en/enums.json:290-295`: APPLICANT/EMPLOYEE/VEHICLE/AGENCY).
- "Applicant" option sends `entityType=APPLICANT` → backend `where.entityType = 'APPLICANT'` (`documents.service.ts:348`) → returns docs of **both LEAD and CANDIDATE** tiers (0.2). In this product the UI word "Applicant" means LEAD tier (`ApplicantsList` tier LEAD), so the current option label is misleading.
- No tier information is returned for documents: `findAll` applicant enrichment selects `id, firstName, lastName, candidateNumber, leadNumber` (L436) — no `tier`.
- Owner badge/entity column hard-code two values: L853 (`APPLICANT` purple else blue) and L921-925 (`doc.entityType === 'APPLICANT' ? 'Applicant' : 'Employee'` — literal English, and ATTENDANCE/AGENCY/USER docs are mislabelled "Employee").
- `EntityType` enum has no CANDIDATE (schema L131-142); passing `CANDIDATE` today → Prisma enum validation error (DTO only `@IsString`, filter-documents.dto.ts:16-19).

##### 3. Frontend files
`src/app/pages/documents/DocumentsCompliance.tsx` (L141, L573-580, L846, L853-855, L920-926); i18n `src/i18n/locales/{en,de,sk,ar,ru,tr,pseudo}/enums.json` (`entityType`, `applicantTier.CANDIDATE` = "Candidate" exists at en L39-42).

##### 4. Backend files
`backend/src/documents/documents.service.ts` (`buildWhere` L348, `findAll` L432-451, `getKpis`), `backend/src/documents/dto/filter-documents.dto.ts:16-19`.

##### 5. DB models/fields
`Document.entityType/entityId`, `Applicant.tier/candidateNumber/leadNumber/tenantId/deletedAt`.

##### 6. Permissions / tenant
Same as TW-001 (`documents:read`; tenant predicate). Candidate-id resolution must use the same tenant scope.

##### 7. Existing tests
None.

##### 8. Verified gaps
No CANDIDATE option; no backend support for tier-based filtering; no tier in list payload; entity labels hard-coded.

##### 9. Root cause
Feature never built; tier lives on `Applicant`, not on `Document`, and the owner is polymorphic.

##### 10. Proposed minimal implementation
- Backend: accept virtual values `entityType=CANDIDATE` (and optionally `LEAD`) in `FilterDocumentsDto` (`@IsIn`). In the shared scoped-where builder (TW-001 §10.3): `CANDIDATE` → `AND: [{ entityType: 'APPLICANT' }, { entityId: { in: <applicant ids with tier=CANDIDATE in tenant scope> } }]` (reuse the id-list pattern of L400-408). Applies to `findAll` and `getKpis`.
- Add `tier` to the applicant `select` at L436 and return `ownerTier` in the enrichment (L446-449) so the UI can label/link correctly.
- Frontend: add `<SelectItem value="CANDIDATE">{tEnums('applicantTier.CANDIDATE')}</SelectItem>` (L577-578); decide whether the existing "Applicant" option should become `LEAD`; replace hard-coded labels at L853/L921-925 with `ownerTier`/`tEnums('entityType.*')`.
- i18n: add `entityType.CANDIDATE` (or reuse `applicantTier`) for all locales (`npm run i18n:check-keys` enforces parity).

##### 11. DB migration? No.
##### 12. Security
Candidate id list must be tenant-scoped (and, if required, agency-scoped for external agency users). No new endpoint, no new permission.
##### 13. Regression risks
If "Applicant" is redefined to LEAD-only, saved bookmarks/deep links with `entityType=APPLICANT` change meaning; KPI tile numbers for APPLICANT change.
##### 14. Dependencies
TW-001 (shared owner/tier resolution + scoped where). TW-003 (needs `ownerTier` to route to `/candidates/:id` vs `/applicants/:id`).
##### 15. Acceptance criteria
- Entity filter shows "Candidate"; selecting it lists only documents whose owner is an Applicant with `tier=CANDIDATE` in the caller's tenant; combined with type/status/search/owner/tenant filters; KPI tiles consistent.
- Lead documents are not returned for "Candidate"; converted employees' docs appear under Employee.
##### 16. Required tests
DB harness: tenant A has 1 lead doc + 1 candidate doc + tenant B candidate doc → CANDIDATE filter returns exactly A's candidate doc; KPIs match. DTO validation test for unknown entityType → 400.
##### 17. Open business decisions
- Should the current "Applicant" option be renamed/narrowed to LEAD ("Applicant" in UI) and a separate "Candidate" added, or should "Applicant" stay as "all applicant-table people"?
- Add Agency/User/Attendance options too?
- Leads promoted to candidates: docs follow automatically (tier is read live) — confirm that is desired.

### TW-003 — Document Navigation Context

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 265-322, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-003, as stated by the product owner):** When a document is opened from a candidate profile, closing the document must return the user to the originating profile and tab. Evaluate extending this behavior to other entity profiles.


##### 1. Status: **NEW_FEATURE_REQUIRED** (current behaviour verified: always returns to the global list)

##### 2. Existing business logic [V]
- Candidate profile Documents tab links: `src/app/pages/applicants/CandidateProfile.tsx:1327` `<Link to={`/dashboard/documents/${doc.id}`}>` (view) and L1334 `.../edit` — no `state`, no query param.
- Tab state is local: `CandidateProfile.tsx:78` `useState<string>('overview')`, `<Tabs value={activeTab} ...>` L819; tab values `overview|application|documents|workflow|compliance|financial|history|notes` (L821-837). No `?tab=` reading anywhere in `src/app` (grep `get('tab')` → none). Same in `ApplicantProfile.tsx:78,819,1331,1338` and `EmployeeProfile.tsx:46,498,901` (tab `documents` at L502/L760).
- `DocumentPreview.tsx` (route `documents/:id`, `routes.ts:177`):
  - Back arrow hard-coded `<Link to="/dashboard/documents-compliance">` L134-138 (error state) and L157-161 (normal).
  - After delete `navigate('/dashboard/documents-compliance')` L112.
  - Edit button → `/dashboard/documents/${id}/edit` L171.
- `EditDocument.tsx` (route `documents/:id/edit`, `routes.ts:176`): back L132/L150 and Cancel L281 → `/dashboard/documents/${id}`; after save `navigate(`/dashboard/documents/${id}`)` L113.
- `DocumentsCompliance.tsx:481` uses `navigate(-1)` for its own back arrow; owner name click (L844-849) only sets the entity filter (no link to profile).
- Other entry points to `DocumentPreview` (all without context): `EmployeeProfile.tsx:901`, `ApplicantProfile.tsx:1331`, `components/employees/ContractsTimeline.tsx:262`, `pages/attendance/AttendanceSheet.tsx:703,1650`, `Dashboard.tsx:607`, `EmployeeDocumentExplorer.tsx:983`, `DocumentVerification.tsx:252`, `DocumentsDashboard.tsx:172`, `DocumentsCompliance.tsx:951`.
- Entities that cannot reach `DocumentPreview`: **Vehicles** (separate `VehicleDocument` model, managed inline in `pages/vehicles/VehicleDetail.tsx:550+` with `defaultValue="overview"` tabs L420) and **Agency** (`AgencyProfile.tsx` has no document UI; `Tabs defaultValue="employees"` L201).
- Router: `react-router` 7.13.0 (`package.json:94`) — supports `Link state` / `useLocation().state` [V version; API behaviour A].

##### 3. Frontend files
`DocumentPreview.tsx`, `EditDocument.tsx`, `CandidateProfile.tsx`, `ApplicantProfile.tsx`, `EmployeeProfile.tsx`, `ContractsTimeline.tsx`, `AttendanceSheet.tsx`, `routes.ts`.
##### 4. Backend files
None required. (`findOne` already returns `entityType`, `entityId`, `ownerName`, L509-546; adding `ownerTier` would allow a "go to owner" fallback link.)
##### 5. DB models
None.
##### 6. Permissions / tenant
Unchanged. Return target is a page the user just came from.
##### 7. Existing tests
None.
##### 8. Verified gaps
No context propagation; tab not URL-addressable; edit flow loses context; delete always goes to global list.
##### 9. Root cause
Hard-coded return routes in `DocumentPreview.tsx` (L112, L135, L158) and `EditDocument.tsx` (L113, L132, L150, L281); profile tabs held in component state only.

##### 10. Proposed minimal implementation
1. Profiles: initialise `activeTab` from `useSearchParams().get('tab')` (whitelisted values) and write it back on change (`setSearchParams({ tab }, { replace: true })`). Applies to `CandidateProfile`, `ApplicantProfile`, `EmployeeProfile` (same 2-line pattern each).
2. Links: pass return context, preferably as router state (not user-forgeable via URL): `<Link to={`/dashboard/documents/${doc.id}`} state={{ returnTo: `${location.pathname}?tab=documents` }}>` (also for the `/edit` links). If deep-link/refresh survival is required, use `?returnTo=` query instead (then validate).
3. `DocumentPreview`/`EditDocument`: small shared helper `getSafeReturnTo(location)` → accept only strings starting with `/dashboard/` and not `//`; default to `/dashboard/documents-compliance`. Use it for back arrows, Cancel, post-delete navigate; propagate `state` from Preview → Edit → back to Preview → profile.
4. Optional fallback when no context: "Back to owner" link computed from `entityType/entityId(+ownerTier)`: EMPLOYEE → `/dashboard/employees/:id?tab=documents`, APPLICANT+CANDIDATE → `/dashboard/candidates/:id?tab=documents`, APPLICANT+LEAD → `/dashboard/applicants/:id?tab=documents`, ATTENDANCE → attendance sheet (needs date/employee, harder), AGENCY → `/dashboard/agencies/:id` (no docs tab).
##### 11. DB migration? No.
##### 12. Security
Open-redirect / path-injection if `returnTo` comes from query string → strict whitelist (`/dashboard/` prefix, no scheme, no `//`). Router state is safer. [A: exact react-router handling of absolute URLs in `navigate()`; whitelist removes the question.]
##### 13. Regression risks
Profiles currently always open on Overview; making tab URL-driven changes initial tab when `?tab=` present only. Quick-nav `scrollToSection` (CandidateProfile L79-86) sets tab to overview — must keep working with URL sync.
##### 14. Dependencies
TW-002 (`ownerTier` for candidate vs applicant fallback routing); TW-004 (edit page gets return-context handling at the same time).
##### 15. Acceptance criteria
- From Candidate profile → Documents tab → view doc → back arrow returns to `/dashboard/candidates/:id` with Documents tab active. Same via Edit → Save/Cancel → Preview → back. After delete from that context → back to the profile Documents tab.
- Same for Applicant (lead) and Employee profiles (and Employee Contracts tab via `ContractsTimeline`).
- Opening a doc from Documents & Compliance still returns there (ideally preserving filters — currently filters are not URL-synced, TW-001 gap).
- Malicious `returnTo=https://evil` or `//evil` is ignored.
##### 16. Required tests
Unit test for `getSafeReturnTo`; static check script asserting `DocumentPreview.tsx` contains no hard-coded `to="/dashboard/documents-compliance"` without the helper; E2E (if introduced) for candidate→doc→back.
##### 17. Open business decisions
- Should context survive page refresh / shared links (query param) or only in-session (router state)?
- Scope of extension: Employee (yes, same mechanism), Applicant/Lead (yes), Attendance sheet (needs date), Agency (no doc UI), Vehicle (different module — would need its own preview page; out of scope unless requested).
- Should D&C list filters be preserved on return (requires URL-syncing filters)?

### TW-004 — Document Preview During Editing

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 323-372, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-004, as stated by the product owner):** Allow users to preview the original document while editing document metadata.


##### 1. Status: **NEW_FEATURE_REQUIRED**

##### 2. Existing business logic [V]
- `EditDocument.tsx` loads the doc (`documentsApi.get(id)` L57) but keeps only form fields (L58-68); `fileUrl`/`mimeType` discarded; layout is a single `max-w-2xl` form column (L158-285). No preview.
- Preview rendering exists only in `DocumentPreview.tsx:194-221`: `img` for `image/*`, `iframe` for `application/pdf`, otherwise download prompt; URL via local `getFileUrl` (L32-40) using the stored **public** `fileUrl`.
- `getFileUrl` duplicated in `DocumentPreview.tsx:32-40` and `DocumentsCompliance.tsx:35-41`.
- Storage uploads with `ACL: 'public-read'` and inline disposition for PDF/images (`backend/src/common/storage/storage.service.ts:147,162-163`).
- An authenticated same-origin proxy already exists: `GET /documents/:id/file` (`documents.controller.ts:97-108` → `readDocumentBytes` `documents.service.ts:553-575`, enforces caller permission + entity-tenant gate). Precedent of blob fetch with bearer token: `src/app/components/applicants/ApplicantPdfExport.tsx:451-457`.

##### 3. Frontend files
`src/app/pages/documents/EditDocument.tsx`, `src/app/pages/documents/DocumentPreview.tsx` (extract preview pane).
##### 4. Backend files
None required (optionally use existing `GET /documents/:id/file`).
##### 5. DB models
`Document.fileUrl`, `mimeType`, `name`.
##### 6. Permissions / tenant
Edit page reachable only via `canEdit('documents')` links; PATCH requires `documents:update` (+role). The page already calls `GET /documents/:id` (`documents:read`/role). Proxy endpoint applies `assertReadableByCaller` + `isSameTenantAsCaller` (L566-571).
##### 7. Existing tests
None.
##### 8. Verified gaps
No preview in edit; preview component not reusable; the doc object is not retained in `EditDocument` state.
##### 9. Root cause
Feature not built.
##### 10. Proposed minimal implementation
- Extract `DocumentFilePreview({ doc })` from `DocumentPreview.tsx:194-221` (+ shared `getFileUrl` into `src/app/utils/`), use it in both pages.
- `EditDocument`: keep `doc` in state; render a 2-column grid (preview left, form right — same `grid-cols-3`/`col-span-2` layout as Preview) with responsive stacking; preview is read-only, no file replacement (replacement remains the Renew flow).
- Preferred (security): load bytes via `GET /documents/:id/file` with bearer token into a `blob:` URL (pattern from `ApplicantPdfExport.tsx`), revoke on unmount. Minimal alternative: reuse current public `fileUrl` exactly like `DocumentPreview` does today (no new exposure).
##### 11. DB migration? No.
##### 12. Security
- Reusing public `fileUrl` adds no new exposure but perpetuates public-read objects (pre-existing risk: anyone with URL can fetch). Using the proxy keeps the tenant/permission gate.
- iframe of a cross-origin PDF: CSP `frame-src` must allow the Spaces host (already works in `DocumentPreview`) [A].
- **Pre-existing mass-assignment risk on the edit endpoint (relevant because TW-004 touches the edit flow):** `PATCH /documents/:id` is declared `update(@Param('id') id, @Body() dto: Partial<CreateDocumentDto>, ...)` (`documents.controller.ts:239-241`). `Partial<...>` is a TS type alias, so the emitted runtime metatype is `Object` and Nest's global `ValidationPipe({ whitelist: true, transform: true })` (`backend/src/main.ts:687-690`) does not validate/strip it [framework behaviour — A, high confidence; confirm at runtime]. `DocumentsService.update` then does `const data: any = { ...updateData }; delete data.docId;` and passes it to `legacyPrisma.document.update` (`documents.service.ts:1010-1025`) [V]. A caller with `documents:update` could therefore set `fileUrl`, `status: 'VERIFIED'` (bypassing the verify flow), `verifiedById`, `entityType/entityId` (move a doc to another owner/tenant), `tenantId`, `archivedAt`, `deletedAt`. The frontend payload (EditDocument L100-110) only sends metadata, but the API is the trust boundary. Recommend a dedicated `UpdateDocumentDto` (class with the 7 editable fields) as part of TW-004/hardening. `CreateDocumentDto` itself (`dto/create-document.dto.ts`) has no `fileUrl`.
##### 13. Regression risks
Layout change on edit page; large PDFs load on every edit open (performance) — lazy-load or toggle.
##### 14. Dependencies
TW-003 (edit-page navigation context touched simultaneously).
##### 15. Acceptance criteria
- Opening Edit shows the original file (image/PDF inline; other types show download link) next to the form; preview persists while typing; Save/Cancel unchanged; no preview when load fails (error banner as today).
- User without document read access to that doc (other tenant) sees 404 for both metadata and file.
##### 16. Required tests
Static check that `EditDocument.tsx` renders the shared preview component; harness/HTTP test that `/documents/:id/file` returns 404 cross-tenant (already partly covered by `documents-download-isolation.ts` for pilot mode only).
##### 17. Open business decisions
- Side-by-side vs collapsible/modal preview? Mobile layout?
- Should the edit page also allow replacing the file (currently only via Renew)?
- Use authenticated proxy (recommended) vs public URL?

### TW-005 — Required Documents Tracking

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 53-136, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-005, as stated by the product owner):** Display missing mandatory documents in red. Provide a way to record that an application for a required document has been submitted or is in progress. Keep procurement status separate from document approval status.


##### 1. Status
**PARTIALLY_IMPLEMENTED** (red "missing" display exists only in one place; no unified computation; procurement status is **NEW_FEATURE_REQUIRED**; the source of truth for "mandatory" needs **BUSINESS_CLARIFICATION_REQUIRED**).

##### 2. Existing business logic — five independent, inconsistent definitions of "required" [V]
| # | Definition | Storage | Consumers |
|---|---|---|---|
| R1 | `DocumentType.required` boolean | `schema.prisma:786` (global, no tenant) | Settings UI only (`src/app/pages/settings/DocumentTypeNew.tsx:190`, `DocumentTypeEdit.tsx:205,348`) and report column (`backend/src/reports/reports.service.ts:432`). **No backend logic and no candidate/employee screen uses it.** |
| R2 | `JobAd.requiredDocuments` — JSON string of document-type **names** | `schema.prisma:1325`; migration `add_job_ads_required_documents.sql`; parsed in `backend/src/job-ads/job-ads.service.ts:290,296,340,364`, written 406/466 | Public apply only: `src/app/pages/public/PublicEmployeeApplication.tsx:25-36,83-100,144-149` (client-side "missing" toast), red required block in `src/app/components/applicants/ApplicantFormSteps.tsx:2492-2509`, `getStepErrors` 625-635. Not enforced server-side; not re-evaluated after submission. |
| R3 | `JobType.requiredDocuments String[]` (names) | `schema.prisma:596` | Settings only (`src/app/pages/settings/JobTypes.tsx:52-161,330-334,460`). No computation. |
| R4 | `StageTemplate.requirementsDocuments String[]` (names, legacy employee stages) | `schema.prisma` StageTemplate | `WorkflowService.getStageDetails` builds `docChecklist` with `status: doc?.status ?? 'MISSING'` (`backend/src/workflow/workflow.service.ts:260-271`); `DocumentsService.checkAndAutoCompleteStage` auto-completes stage when all names VERIFIED (`documents.service.ts:1550-1594`). UI `src/app/pages/workflow/StageDetails.tsx:326-351` renders MISSING as **grey/muted "Not uploaded"**, not red. |
| R5 | `WorkflowStageRequiredDoc` (stageId, documentTypeId, isRequired) — new pipeline | `schema.prisma:1568-1579` | `PipelineService` stage detail summary counts only (`backend/src/pipeline/pipeline.service.ts:1716-1785`: requiredDocsTotal/Uploaded/Verified + `documentStatus` APPROVED/PENDING_REVIEW/REJECTED/NOT_STARTED); UI `src/app/pages/pipelines/WorkflowStageDetailsPage.tsx:237-249`. **Candidate profile workflow tab shows a red "Missing" badge**: `src/app/pages/applicants/CandidateProfile.tsx:1539-1560` and `ApplicantProfile.tsx:1543-1557` (`<Badge ... className="... border-red-400 text-red-500">missing`). |

Computation defects in the existing red display [V]:
- `CandidateProfile.tsx:1547` `documents.find(d => d.documentTypeId === rd.documentTypeId)` — any document of that type counts as "uploaded", including REJECTED/EXPIRED ones.
- `documents` comes from `documentsApi.getByEntity('APPLICANT', id)` (`CandidateProfile.tsx:128`) with no `archived` param → default active only (correct), but paginated default limit 50 (`documents.service.ts:578`) [V] — >50 docs could hide a matching doc [A, edge case].
- Pipeline summary (`pipeline.service.ts:1729-1749`) and StageDetails checklist (`workflow.service.ts:263-266`) do **not** filter `archivedAt: null` → an archived (superseded) document still satisfies the requirement.
- Employee profile: workflow assignment is fetched and discarded (`src/app/pages/employees/EmployeeProfile.tsx:87-88` `const [, setAssignment]`, 169) → **no required/missing view for employees at all**.
- Compliance module (`backend/src/compliance/compliance.service.ts:178-215`) has no missing-document computation; `ComplianceAlert.alertType` is free text (`schema.prisma:1013`), no `MISSING_DOCUMENT` type used.

##### 3. Frontend files
`src/app/pages/applicants/CandidateProfile.tsx`, `ApplicantProfile.tsx`, `src/app/pages/employees/EmployeeProfile.tsx`, `src/app/pages/workflow/StageDetails.tsx`, `src/app/pages/pipelines/WorkflowStageDetailsPage.tsx`, `WorkflowSettingsPage.tsx` (stage requiredDocs editor 44,124,247,626,692), `src/app/pages/compliance/EmployeeCompliance.tsx`, `src/app/pages/documents/DocumentsCompliance.tsx`, `EmployeeDocumentExplorer.tsx`, `src/app/pages/job-ads/JobAdForm.tsx:60-148,392-416`, `src/app/pages/settings/DocumentType*.tsx`, `JobTypes.tsx`, `src/app/services/api.ts` (documentsApi 740-800).

##### 4. Backend files
`backend/src/pipeline/pipeline.service.ts`, `backend/src/workflow/workflow.service.ts`, `backend/src/documents/documents.service.ts` (checkAndAutoCompleteStage), `backend/src/compliance/compliance.service.ts`, `backend/src/job-ads/job-ads.service.ts`, `backend/src/settings/*` (document-types endpoints `settings.controller.ts:211-247`).

##### 5. DB models/fields
`DocumentType.required`, `JobAd.requiredDocuments`, `JobType.requiredDocuments`, `StageTemplate.requirementsDocuments`, `WorkflowStageRequiredDoc`, `Document.status/archivedAt/deletedAt`, `Applicant.jobAdId/jobTypeId/currentWorkflowStageId`, `Employee.jobTypeId`, `CandidateWorkflowAssignment`/`EmployeeWorkflowAssignment`.

##### 6. Permissions / tenant controls
- Read endpoints: `documents:read` (`documents.controller.ts:41-89`), `employees:read` (employee docs `employees.controller.ts:131-137`), pipeline/workflow `workflow:*` [A — not re-read for this item].
- `DocumentType`, `JobType`, `StageTemplate` are global catalogs (no tenantId) [V schema] → a mandatory flag on them is cross-tenant. `WorkflowStage`/`JobAd` carry `tenantId` (`prisma.service.ts` heal list, `saas_phase263_workflow_tenant_scope`) [V].

##### 7. Existing tests/check scripts
None cover required/missing logic [V: no script name or header mentions it]. `scripts/document-metadata-check.mjs` covers per-type metadata (dates) only.

##### 8. Verified gaps
1. No single server-side "required vs present" computation per candidate/employee; each screen re-derives (or not).
2. `DocumentType.required` is dead data.
3. Missing docs shown red only in candidate/applicant workflow tab; grey in legacy StageDetails; absent on employee profile, Documents & Compliance, compliance dashboard.
4. REJECTED/EXPIRED/archived docs can satisfy the requirement in UI checks.
5. No procurement status anywhere (`grep -i procure` → 0 hits). Only analogue: `Visa.status`/`WorkPermit.status` with `APPLIED` (`schema.prisma:65-71, 908-929`) — separate entities, not linked to document types.
6. Job-ad requirements only enforced client-side at public apply time.

##### 9. Root cause
Feature grew in layers (job-type → job-ad → legacy stage templates → new pipeline stages) without a shared requirement resolver; status semantics of `Document.status` were never extended to "not yet received" states (a missing document has no row to carry a status).

##### 10. Proposed minimal implementation (reuse)
1. **Backend resolver** `RequiredDocumentsService.getChecklist(entityType, entityId, caller)` (new file in `backend/src/documents/`): union of (a) current-stage `WorkflowStageRequiredDoc` where `isRequired` (pipeline assignment), (b) applicant's `JobAd.requiredDocuments` (names → DocumentType via existing name lookup), (c) optionally `DocumentType.required` — the set to include is a business decision (§17). For each type return `{documentTypeId, name, source[], state: MISSING|PENDING|VERIFIED|REJECTED|EXPIRED, documentId?, procurement?}` using only `deletedAt:null, archivedAt:null` docs, newest non-rejected wins. Reuse `findByEntity` tenant gate logic (`documents.service.ts:584-599`) and `activeTenantWhere`.
2. Endpoint `GET /documents/entity/:entityType/:entityId/required` with `@RequirePermission('documents:read')` + same roles as `findByEntity`.
3. **Procurement status kept separate from approval**: new table `document_requirement_procurements` (id, tenantId, entityType, entityId, documentTypeId, status `REQUESTED|APPLIED|IN_PROGRESS|RECEIVED|CANCELLED` as TEXT, expectedDate?, note?, updatedById, timestamps, deletedAt) unique on (entityType, entityId, documentTypeId) where deletedAt null. Do **not** add values to `DocumentStatus` (it drives KPIs/compliance — `documents.service.ts:467-506`, `compliance.service.ts:75-81`). Endpoint `PUT .../required/:documentTypeId/procurement` with `documents:update`, audit `DOCUMENT_PROCUREMENT_UPDATED` via `TenantAuditLogService`.
4. **Frontend**: one shared `RequiredDocumentsChecklist` component (red badge/text for MISSING, amber with procurement label when MISSING+procurement set) used in CandidateProfile/ApplicantProfile workflow tab (replace the inline logic at 1539-1560/1543-1557), EmployeeProfile documents tab, and optionally a "Missing required" filter/KPI in DocumentsCompliance. Fix StageDetails grey→red.
5. Fix the archived-doc leak in `pipeline.service.ts:1729-1749` and `workflow.service.ts:263-266` (add `archivedAt: null`).

##### 11. Migration needed?
Yes for procurement (new table; SQL file + `run-document-procurement-migration.ts` + npm script + heal entry). No migration for the red display/resolver.

##### 12. Security implications
Endpoint must apply the entity tenant gate (pass `caller`, unlike current mutations). Procurement writes must verify entity ownership (reuse `assertEntityOwnedByActiveTenant` + an explicit caller tenant check, because pilot is off in prod). Global catalog `DocumentType.required` would impose the same mandatory list on all tenants.

##### 13. Regression risks
Changing what counts as "satisfied" alters pipeline `documentStatus` and `checkAndAutoCompleteStage` behaviour (stage auto-advance). KPIs must remain unaffected (keep procurement out of `Document`). Candidate profile pagination (limit 50).

##### 14. Dependencies
TW-008 (archived docs must not satisfy requirements; archive view consistency), TW-009 (un-approve changes VERIFIED-ness and therefore checklist/stage completion).

##### 15. Acceptance criteria
- For a candidate/employee with N required types and M valid (non-archived, non-deleted, non-rejected) docs, checklist shows N−M rows in red "Missing".
- Setting procurement status on a missing type shows it (e.g. "Applied 12.03.") while still flagged as not received; document approval status unchanged; uploading the document does not erase procurement history (audit retained).
- Archived/rejected/deleted docs do not satisfy requirements.
- Cross-tenant entity id → 404/empty.

##### 16. Required automated tests
Unit tests for resolver (union of sources, state precedence, archived/rejected exclusion); static check script `scripts/required-docs-check.mjs` asserting the shared component is used in the profile pages and red classes for MISSING; isolation harness case in `backend/scripts/saas/phase2/documents-isolation.ts` style for the new endpoints; procurement audit-log assertion.

##### 17. Open business decisions
- Which sources define "mandatory": current pipeline stage only, all stages up to current, job ad, job type, global `DocumentType.required`? Per employee vs candidate?
- Does REJECTED or EXPIRED count as missing? Does PENDING count as present?
- Procurement state list, who may set it, whether it has a due date/reminders.
- Should missing docs generate ComplianceAlerts / notifications?

### TW-006 — Contract Attachment Integration

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 137-221, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-006, as stated by the product owner):** Make employee contract and contract termination attachments accessible from the central Documents & Compliance module without duplicating stored files unnecessarily.


##### 1. Status
**PARTIALLY_IMPLEMENTED**, with a **CONFIRMED_BUG** (data-integrity) in the "End contract + termination document" path.

##### 2. Existing business logic [V]
- Contract file uploaded from the Contract Timeline is **already stored as a `Document` row** (no duplication): `ContractsService.createWithDocument` / `updateWithDocument` (`backend/src/contracts/contracts.service.ts:176-200`) → `uploadContractDocument` (150-173) → `DocumentsService.create(..., { skipContractSync: true })` with `entityType: 'EMPLOYEE'`, `documentTypeId = resolveContractDocumentTypeId()` (131-146: first configured id from system setting `contracts.documentTypeIds`, else a type whose name contains "employment contract"/"work contract"). Contract row links via `documentId`.
- Reverse sync: uploading/editing a Document of a contract type auto-creates/updates an `EmploymentContract` keyed by `documentId` (`syncFromDocument`, 288-344; called from `documents.service.ts:901` (create) and `:1048` (update when dates/type change)).
- Because contract docs are ordinary EMPLOYEE documents, they **already appear** in Documents & Compliance (`findAll`), Employee profile documents tab (`employees.service.ts:666-698`) and Document Explorer (`findByEntity`). ContractsTimeline links to them (`src/app/components/employees/ContractsTimeline.tsx:260-266` → `/dashboard/documents/:id`).
- Termination attachments live in **two** places:
  a) Contract Timeline "End contract" dialog file (`ContractsTimeline.tsx:173-196, 369-376`) → `PATCH /employees/:id/contracts/:contractId/with-document` → creates a Document **typed as the contract document type** and **relinks the contract's `documentId` to it**.
  b) Work History TERMINATED / END_OF_CONTRACT entries (`CONTRACT_ENDING_EVENT_TYPES`, `backend/src/employee-work-history/dto/work-history.dto.ts:20`) with attachments in `employee_work_history_attachments` (`employee-work-history.service.ts:203-241`, key prefix `employees/<id>/work-history/<entryId>/attachments`). These are **not** Document rows and are **not visible** in the Documents module.

##### 3. Frontend files
`src/app/components/employees/ContractsTimeline.tsx`, `src/app/components/employees/WorkHistoryTimeline.tsx` (attachments render 321-329 via raw `fileUrl`), `src/app/pages/employees/EmployeeProfile.tsx`, `src/app/pages/documents/DocumentsCompliance.tsx`, `EmployeeDocumentExplorer.tsx`, `src/app/services/api.ts` (`contractsApi` 1854+, `employeeWorkHistoryApi` ~1800-1833).

##### 4. Backend files
`backend/src/contracts/contracts.service.ts`, `contracts.controller.ts`, `contracts-admin.controller.ts`, `dto/contract.dto.ts`, `contract-status.cron.ts` (daily auto-terminate sweep; no attachment logic), `backend/src/employee-work-history/*`, `backend/src/documents/documents.service.ts`, `backend/src/common/storage/storage.service.ts`, `storage-purge.service.ts`.

##### 5. DB models/fields
`EmploymentContract.documentId/source/deletedAt`, `Document.*`, `EmployeeWorkHistory.eventType/effectiveDate`, `EmployeeWorkHistoryAttachment.fileUrl/name/mimeType/fileSize/deletedAt/tenantId`, `system_settings['contracts.documentTypeIds']`.

##### 6. Permissions / tenant controls [V]
- Contracts: `@Roles(READ_ROLES)` + `employees:read` for list; `WRITE_ROLES` + `employees:update` for writes (`contracts.controller.ts:15-16, 25-99`). Admin mapping: `settings:read/update` (`contracts-admin.controller.ts:20-34`); sweep: System Admin + `employees:update`.
- Work history attachments: `employees:update` (`employee-work-history.controller.ts:69-100`).
- Tenant: contracts/work-history use pilot scope only (`contracts.service.ts:52-54,72-78`) → in prod, by-id lookups are not tenant-filtered [V per §0.2]; `assertEmployeeExists` checks only existence.
- **Unvalidated `documentId`** [V]: `CreateContractDto.documentId` / `UpdateContractDto.documentId` (`dto/contract.dto.ts:25-28,52-56`, only `@IsUUID`) are written as-is (`contracts.service.ts:110, 214`) — no check that the document belongs to the same employee/tenant or is a contract type; `list()` then returns `document.fileUrl` (include at 56-62). A user with `employees:update` can link any document UUID and read its public URL through `employees:read` — bypasses `documents:read` and the Documents tenant gate.

##### 7. Existing tests/check scripts
None for contracts or work-history attachments [V: no matching script names/headers; no spec files].

##### 8. Verified gaps
1. Work-history termination attachments are a parallel file store invisible to Documents & Compliance.
2. **Bug — termination document replaces the contract link and is mis-typed** (see §9).
3. Contract docs uploaded via Documents → Renew do not sync a contract (`renew()` has no `this.contracts` call; only lines 901 and 1048 call it) [V].
4. Soft-deleting a contract leaves its Document active; soft-deleting the Document leaves `EmploymentContract.documentId` pointing to a deleted doc and `include.document` has no `deletedAt` filter (`contracts.service.ts:56-62`) [V].
5. `removeAttachment` for work-history queues the **physical file** for purge immediately on soft delete (`employee-work-history.service.ts:258-260`) — attachment cannot be restored with its file; if TW-006 shares the file with a Document row, the purge worker keeps it (url reference check) but then **drops the purge request** (`storage-purge.service.ts:79-83`) [V], so the file persists — safe but leaves orphans if later unreferenced.

##### 9. Root cause / CONFIRMED_BUG evidence
`ContractTimeline` "End contract" with a file (`ContractsTimeline.tsx:181-187`) calls `contractsApi.updateWithDocument`. Server:
```ts
// contracts.service.ts:195-199
const startForDoc = dto.startDate ?? (await ...findUnique({ where:{id:contractId}, select:{startDate:true} }))?.startDate?.toISOString?.() ?? ...;
const documentId = await this.uploadContractDocument(employeeId, file, startForDoc, dto.endDate, actorId);
return this.update(employeeId, contractId, { ...dto, documentId }, actorId);
// contracts.service.ts:214
if (dto.documentId !== undefined) data.documentId = dto.documentId ?? null;
```
Effects (code-path verified, not runtime-tested):
- The termination letter becomes a Document of the **contract** type (via `resolveContractDocumentTypeId`) with issueDate = contract start and expiryDate = termination date — so in Documents & Compliance it is indistinguishable from an employment contract and may raise expiry alerts (`documents.service.ts:904-917`).
- The contract's `documentId` is **overwritten**: the original contract document is no longer linked from the timeline.
- Follow-on: the original contract document is still a contract-type doc; if anyone later edits its issue/expiry date in the Documents module, `update()` → `syncFromDocument` (`documents.service.ts:1046-1049`) finds no contract with that `documentId` (`contracts.service.ts:307-310`) and **creates a duplicate `EmploymentContract` (source DOCUMENT)** (321-334), which then re-drives `refreshEmployeeContractDates` and auto-termination evaluation (362-383, 417-444).

##### 10. Proposed minimal implementation
1. **Termination via contract timeline**: add `terminationDocumentId String?` to `EmploymentContract` (or reuse `notes`-free approach: keep `documentId` for the contract and add the new column); `updateWithDocument` gets a `kind: 'contract'|'termination'` flag; termination uploads use a configurable termination document type (new system setting `contracts.terminationDocumentTypeIds`, same pattern as `SETTING_KEY` at `contracts.service.ts:34`) and **do not** overwrite `documentId`.
2. **Work-history attachments in Documents without duplicating files**: preferred minimal = on `addAttachment` for contract-ending event types, *instead of* writing `employee_work_history_attachments`, create a `Document` (EMPLOYEE, termination type) via `DocumentsService.create` and store a link row (`employee_work_history_attachments.documentId TEXT NULL`) — one storage object, one Document. For legacy attachments: one-off backfill creating `Document` rows whose `fileUrl` reuses the existing attachment `fileUrl` (no re-upload; purge worker is reference-safe — §0.5). Alternative (read-only aggregation): extend `findByEntity` EMPLOYEE branch (`documents.service.ts:600-624`, precedent: ATTENDANCE union) and `employees.service.getDocuments` to append work-history attachments as virtual rows (`source: 'WORK_HISTORY'`) — no migration, but they can't be verified/archived/renewed.
3. Validate `dto.documentId` in contracts create/update: must be same `entityType='EMPLOYEE'`, `entityId=employeeId`, `deletedAt:null`, same tenant.
4. Optionally add `source/linkedContractId` display on Document rows ("Linked to contract …") using `employmentContracts` relation (already in schema `Document.employmentContracts`).

##### 11. Migration needed?
Yes if (1)/(2) preferred route: `employment_contracts.terminationDocumentId TEXT NULL` + index; `employee_work_history_attachments.documentId TEXT NULL`; optional backfill script (ts-node, dry-run default) — follow §0.6 (also add to `healAdditiveDrift`, since `employment_contracts` itself is heal-managed). No migration for the aggregation alternative.

##### 12. Security implications
Documents become reachable under `documents:read` instead of only `employees:read` — confirm role intent. Fix the unvalidated `documentId` IDOR. Spaces objects are `public-read` (§0.5): any file URL leaked through either module is downloadable without auth — out of scope but relevant for termination letters (sensitive) [V ACL; impact A].

##### 13. Regression risks
`syncFromDocument` coupling (duplicates/overwrites contract dates, auto-termination via `evaluateEmployeeStatusFromContracts`); `refreshEmployeeContractDates` updates `Employee.contractStartDate/EndDate` used by contract-expiry cron; expiry alerts for termination docs if typed with `trackExpiry`. Backfill must not trigger `syncFromDocument` (use `skipContractSync`) and must not create notifications.

##### 14. Dependencies
TW-008 (archive/delete of a contract-linked doc must be consistent with contract record); TW-005 (if contract is a required document type); TW-009 (approval of contract docs).

##### 15. Acceptance criteria
- Ending a contract with a termination file: contract keeps its original contract document link; termination file is a separate Document of the termination type, visible in Documents & Compliance with owner, linked from the contract.
- Work-history termination attachments appear in Employee documents tab and Documents & Compliance; storage contains exactly one object per file (no re-upload).
- Editing the original contract document's dates never creates a second contract.
- Contracts cannot link a document of another employee/tenant (400/404).

##### 16. Required automated tests
Harness for contracts: end-with-document keeps `documentId`; edit original doc dates → contract count unchanged; foreign `documentId` rejected; backfill dry-run counts; static check that `uploadContractDocument` uses `skipContractSync`.

##### 17. Open business decisions
Termination document type(s); whether termination docs require approval; whether manual contracts without a file should show as "missing contract document" (TW-005); whether work-history attachments of non-termination events should also be surfaced.

### TW-007 — Expired Document Counter

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 373-480, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-007, as stated by the product owner):** Fix inconsistencies between the dashboard expired-document counter and the corresponding document list. Investigate whether archived or deleted documents are incorrectly included.


##### 1. Status: **CONFIRMED_BUG** (archived documents counted by dashboard but excluded by list; plus tenant-predicate and widget-predicate divergence)

##### 2. Existing business logic — exact WHERE comparison [V]

**Dashboard tile** "Expired Documents" — `src/app/pages/Dashboard.tsx:197` `expiredUnrenewed = documents.expiredUnrenewedCount`, tile L328-348, link `"/dashboard/documents-compliance?status=EXPIRED"` (L329, no `tenantId`, no `archived`). Data from `GET /reports/dashboard` → `ReportsService.getDashboard` (`backend/src/reports/reports.service.ts:1488+`):
```ts
// L1526-1539 docTenantWhere (only when actor.tenantId)
const entityOr = [{ tenantId: T }, {entityType:'EMPLOYEE', entityId:{in: emps(T)}}, {entityType:'APPLICANT', ...}, {entityType:'AGENCY', ...}];
docTenantWhere = { OR: entityOr };
// L1587 expired counter
this.prisma.document.count({ where: { deletedAt: null, AND: [ ...(docTenantWhere?.OR ? [{ OR: docTenantWhere.OR }] : []),
  { OR: [{ status: 'EXPIRED' }, { expiryDate: { lt: now } }] } ] } })
```
- `now = new Date()` L1489 (server clock).
- **No `archivedAt` predicate.** Comment L1583-1586 says renewed docs are intentionally not excluded "because the documents list shows them" — no longer true (see below).
- Controller tenant: `effectiveTenantId = (isSuper && ?tenantId) ? query : user.tenantId` (`reports.controller.ts:47-48`).

**List** `GET /documents?status=EXPIRED` (`DocumentsCompliance` initial `statusFilter` from URL L139; `archivedView` default `'active'` L152, so no `archived` param):
```ts
// buildWhere L313-320, L337-343
{ deletedAt: null, archivedAt: null, AND: [{ OR: [{ status: 'EXPIRED' }, { expiryDate: { lt: new Date() } }] }] }
// findAll L390-413
non-platform caller:   ...activeTenantWhere(caller)  => tenantId: caller.tenantId   (strict, Document.tenantId only)
platform + tenantId:   AND += { OR: [{ tenantId: T }, owner ∈ T employees/applicants/agencies] }
```

**D&C page KPI tile** `GET /documents/kpis` (`getKpis` L467-507): `where` = same base as list without status (so `archivedAt: null` included) + `{ ...where, OR: [{status:'EXPIRED'},{expiryDate:{lt:now}}] }` (L501) — overwrites `where.OR` from search (TW-001 gap 5).

**Dashboard widget list** "Expired Documents (not yet renewed)" (`Dashboard.tsx:575-633`; subtitle `"{{count}} expired with no renewal"` `src/i18n/locales/en/dashboard.json:76`) from `reports.service.ts:1660-1665`:
```ts
where: { deletedAt: null, expiryDate: { lt: now }, renewals: { none: {} }, ...(actor?.tenantId ? { tenantId: actor.tenantId } : {}) }
```
— different from the counter on 3 axes (no `status: EXPIRED` branch, excludes renewed, strict tenantId without entity fallback) and also no `archivedAt` filter.

**Dashboard "Expiring soon"** `reports.service.ts:1582`: `{ deletedAt: null, expiryDate: { not: null, gt: now, lte: fwd60 }, ...docTenantWhere }` — also no `archivedAt` filter (list for `EXPIRING_SOON` has `archivedAt: null`).

**Compliance service** (`backend/src/compliance/compliance.service.ts:57-99`, `GET /compliance/dashboard`): expired = `{ deletedAt: null, archivedAt: null, expiryDate: { lt: now }, status: { not: 'EXPIRED' }, ...t }` (L77-79) — yet another definition; tenant `t` is `{}` when the pilot is off (no `activeTenantWhere`) → cross-tenant counts. Frontend `/dashboard/compliance` page (`src/app/pages/compliance/ComplianceDashboard.tsx:7,13-15`) renders **mock data** (`mockDocuments`), not this endpoint.

**Renewal auto-archives the original**: `documents.service.ts:1345-1353`:
```ts
// Auto-archive the superseded original in the same transaction —
if (!alreadyArchived) { await tx.document.update({ where: { id: originalId }, data: { archivedAt: new Date(), archivedBy: renewedById } }); }
```
(UI copy confirms: `DocumentsCompliance.tsx:735` "The previous document will be archived automatically.")

##### 3. Frontend files
`src/app/pages/Dashboard.tsx` (L157-176 load, L185, L196-197, L328-370, L575-633), `src/app/pages/documents/DocumentsCompliance.tsx` (L139, L152, L206-236, L497-514), `src/app/services/api.ts:1337-1348` (`dashboardApi.getOverview`), `src/app/pages/compliance/ComplianceDashboard.tsx` (mock).
##### 4. Backend files
`backend/src/reports/reports.service.ts` (`getDashboard` L1488-1750, esp. L1526-1539, L1582, L1587, L1660-1665), `backend/src/reports/reports.controller.ts:34-55`, `backend/src/documents/documents.service.ts` (`buildWhere`, `findAll`, `getKpis`, `renew` L1292-1400, `archive` L1405-1420), `backend/src/compliance/compliance.service.ts:57-99`.
##### 5. DB models/fields
`Document.{deletedAt, archivedAt, status, expiryDate, renewedFromId, tenantId, entityType, entityId}`; Employee/Applicant/Agency `.tenantId`.
##### 6. Permissions / tenant
Dashboard requires `reports:read`; list requires `documents:read` (a user may see the counter but get 403 on the list) [V]. Tenant scoping differs as shown above.
##### 7. Existing tests
`scripts/dashboard-counter-tenant-check.mjs` checks only pipeline/approval counters; nothing for document counters or archived exclusion.

##### 8. Verified gaps (counter vs list deltas)
| # | Axis | Dashboard counter (L1587) | List `?status=EXPIRED` | Effect |
|---|------|---------------------------|------------------------|--------|
| 1 | Archived | **not filtered** | `archivedAt: null` | counter > list by every archived expired doc (incl. all renewed originals) |
| 2 | Deleted | `deletedAt: null` | `deletedAt: null` | equal — **deleted docs are NOT the cause** |
| 3 | Tenant (non-platform user) | `OR(doc.tenantId=T, owner∈T)` | `doc.tenantId=T` strict (L392) | counter ≥ list when legacy/mis-stamped `Document.tenantId` exists [magnitude A — data dependent] |
| 3b | Tenant (SUPER/System Admin) | selected tenant on dashboard (query) | D&C page re-initialises filter to *active* tenant (hook L44-49); deep link L329 carries no tenantId | different tenants if SUPER changed selection on dashboard |
| 4 | Status/date | `status=EXPIRED OR expiryDate<now` | same | equal |
| 5 | Entity types | all | all | equal |
| 6 | Time | `new Date()` at request | `new Date()` at request | equal (ms skew only) |
| 7 | Renewed | included | included only if not archived (renew archives) | see #1 |

Additional: widget list (L1660-1665) and its "{{count}} expired with no renewal" subtitle use the counter's number but a different predicate; dashboard "Expiring soon" (L1582) also lacks `archivedAt: null`; D&C KPI "expired" tile drops search (L501).

##### 9. Root cause (evidence-backed)
Primary: `reports.service.ts:1587` (and L1582, L1661) omit `archivedAt: null`, while the list defaults to `archivedAt = null` (`documents.service.ts:318-320`). Because `renew()` auto-archives the superseded original (L1345-1353), every renewed expired document (plus every manually archived one) remains in the dashboard count but disappears from the list it links to. Secondary: tenant predicate divergence for non-platform callers (`findAll` strict `Document.tenantId` via `activeTenantWhere` vs dashboard entity-fallback OR) and SUPER tenant selection not propagated by the deep link.

Time zone note [V + A]: dates are submitted as `YYYY-MM-DD` and stored via `new Date(dto.expiryDate)` (`documents.service.ts:861`, `update` L1018-1020) → UTC midnight; `expiryDate < now` makes a document "expired" from 00:00 UTC **on** its expiry day (01:00/02:00 Bratislava). Same comparison in counter and list, so not a mismatch source, but a business-rule question (inclusive expiry date).

##### 10. Proposed minimal implementation
1. Extract one shared predicate (e.g. `backend/src/documents/document-expiry-predicates.ts`): `expiredDocumentWhere(now)`, `expiringSoonWhere(now)`, `activeDocumentBase = { deletedAt: null, archivedAt: null }`; use it in `buildWhere`, `getKpis`, `reports.getDashboard` L1582/L1587/L1661 and (optionally) `compliance.getDashboard`.
2. Add `archivedAt: null` to dashboard L1582, L1587, L1661.
3. Tenant: make the dashboard and list use the same tenant predicate — either (a) list adopts the entity-fallback OR for non-platform callers (expands list to match dashboard; matches the "documents inherit tenant from owner" rule stated in `documents.service.ts:125-130` and `findOne`'s entity gate L529-532), or (b) dashboard uses strict `tenantId` like the list. Recommend (a) via a shared `buildDocumentTenantWhere(caller, requestedTenantId)` helper, after confirming `Document.tenantId` backfill state with `backend/scripts/saas/phase2/verify-entity-tenantids.ts` (not run).
4. Deep link: include the SUPER-selected `tenantId` in the Dashboard tile URLs and have `DocumentsCompliance` honour `?tenantId=` on init.
5. Widget list: use the same expired predicate (+ `archivedAt: null`, which already excludes renewed originals) and drop `renewals: { none: {} }`, or relabel the subtitle; make "N more" consistent.
6. Fix `getKpis` OR overwrite (TW-001 §10.4).
##### 11. DB migration? No.
##### 12. Security
Unifying tenant predicate must not widen cross-tenant visibility: the entity-fallback OR only adds rows whose owner is in the caller's tenant (same rule already used for SUPER and `findOne`). `compliance.getDashboard` currently has no active-tenant predicate when pilot is off → cross-tenant aggregate counts exposure [V code; whether any UI consumes it: the `/compliance` page uses mock data, so endpoint is API-only].
##### 13. Regression risks
Dashboard numbers drop (archived excluded) — users will notice; option (a) increases list totals for tenants with mis-stamped docs; other consumers of these counters (notifications digest `notifications/document-digest.cron.ts:374` uses its own predicate — not changed).
##### 14. Dependencies
TW-001 (shared scoped-where/KPI fix). TW-002 (entity filter semantics in the same builder).
##### 15. Acceptance criteria
- For any caller/tenant selection, dashboard "Expired" count == `meta.total` of the list opened by clicking the tile == D&C "Expired" KPI tile (no other filters).
- Archived and deleted documents are excluded from all three; archived visible only with `archived=archived|all`.
- Renewing an expired doc decreases the dashboard expired count by 1 (original archived; new doc pending).
- Same parity for "Expiring soon".
##### 16. Required automated tests
- DB harness (pattern of `documents-isolation.ts`): seed tenant A with: expired active, expired archived, expired deleted, expired renewed (archived), expired with null `tenantId` but owner in A, expired in tenant B; assert `getDashboard().documents.expiredUnrenewedCount === findAll({status:'EXPIRED'}).meta.total === getKpis().expired` for an HR user of A and for SUPER with tenant A selected.
- Static check (extend `scripts/dashboard-counter-tenant-check.mjs`): every `document.count`/`findMany` in `reports.service.ts#getDashboard` contains `archivedAt: null`; `getKpis` has no `{ ...where, OR:` pattern.
##### 17. Open business decisions
- Is a document valid through the end of its expiry date (inclusive) and in which time zone (tenant TZ vs UTC)?
- Should documents of soft-deleted owners (recycle bin) count?
- Should vehicle documents (`VehicleDocument`) be part of "Expired Documents"?
- Should the dashboard tile be "expired" or "expired and not renewed" (label vs predicate)? With archive-on-renew these converge if `archivedAt: null` is applied.
- Should `REJECTED` expired docs count as expired?

### TW-008 — Archived Document Management

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 222-300, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-008, as stated by the product owner):** Ensure archived documents are accessible from the relevant employee or candidate profile and central document management screens. Support authorized restoration and investigate safe deletion options consistent with retention policies.


##### 1. Status
**PARTIALLY_IMPLEMENTED** (archive/unarchive exists and works in central screen + employee profile; missing for candidates/explorer; deletion/retention is **NEW_FEATURE_REQUIRED** + **BUSINESS_CLARIFICATION_REQUIRED**; recycle bin has verified safety gaps).

##### 2. Existing business logic [V]
- Two distinct concepts: **archive** (`archivedAt/archivedBy`, "No longer valid", stays visible in history) vs **soft delete** (`deletedAt/deletedBy/deletionReason`, goes to recycle bin). Schema comment `schema.prisma:833-839`.
- Archive: `POST /documents/:id/archive` and `/unarchive` (`documents.controller.ts:245-261`, `documents:update`, roles System Admin/HR Manager/Compliance Officer) → `DocumentsService.archive/unarchive` (`documents.service.ts:1405-1437`), audit `ARCHIVE_DOCUMENT`/`UNARCHIVE_DOCUMENT` (only when actorId present). Renew auto-archives the original in the same transaction (1329-1361).
- List filters: `FilterDocumentsDto.archived` 'active'|'archived'|'all' (`dto/filter-documents.dto.ts:72-76`), applied in `buildWhere` (315-320) and `findByEntity` (580-586); employee endpoint `GET /employees/:id/documents?archived=` (`employees.controller.ts:131-137`, `employees.service.ts:666-698`).
- Archived excluded from: compliance dashboard/expiring/alert generation (`compliance.service.ts:75-81, 187, 224, 259`), `getExpiringDocuments` (`documents.service.ts:1516-1525`).
- Soft delete: `DELETE /documents/:id` System Admin + `documents:delete` (`documents.controller.ts:265-272`) → `remove` (1440-1461). Note dead guard: `if (status === 'VERIFIED') { /* Allow System Admin via service ... */ }` (1443-1446) does nothing.
- Recycle bin: list/counts/related/preview (`recycle-bin:read`; roles System Admin/HR Manager/Compliance Officer), restore (`recycle-bin:create`), hard delete (System Admin + `recycle-bin:delete`) — `recycle-bin.controller.ts:33-95`. `restoreDocument` checks `deletedAt` set and warns if parent deleted (`restore.service.ts:237-251`). Employee/Applicant restore-with-related also undeletes their documents (`restore.service.ts:173-188`). `hardDeleteDocument` nulls `renewedFromId` refs, deletes compliance alerts, deletes row (`hard-delete.service.ts:227-241`).

##### 3. Frontend files
- `src/app/pages/documents/DocumentsCompliance.tsx`: archive view selector (151-152, 221, 582-586), archived badge (871-873), archive/unarchive buttons gated `canEdit('documents')` (962-969), handlers 357-380.
- `src/app/pages/employees/EmployeeProfile.tsx`: view selector (80, 172-177, 766-770), badge (872-874), archive/unarchive gated `canEdit('employees')` (885-893), handlers 181-205.
- **Missing**: `src/app/pages/applicants/CandidateProfile.tsx:128` and `ApplicantProfile.tsx:135` call `getByEntity('APPLICANT', id)` with no `archived` param and contain no archive UI (grep 'archive' → 0 hits) → archived candidate docs are invisible from the candidate profile. `src/app/pages/documents/EmployeeDocumentExplorer.tsx:320-371` likewise has no archive view.
- `src/app/pages/documents/DocumentPreview.tsx` shows no archived state/actions (grep 'archive' → 0 hits).
- `src/app/pages/recycle-bin/DeletedRecords.tsx` (restore 265-286, hard delete 294-298).

##### 4. Backend files
`backend/src/documents/documents.service.ts`, `documents.controller.ts`, `dto/filter-documents.dto.ts`, `backend/src/employees/employees.service.ts`, `backend/src/recycle-bin/{recycle-bin.service.ts, restore.service.ts, hard-delete.service.ts, tenant-scope-map.ts, recycle-bin.controller.ts}`, `backend/src/common/storage/{storage.service.ts, storage-purge.service.ts}`, `backend/src/compliance/compliance.service.ts`.

##### 5. DB models/fields
`Document.archivedAt/archivedBy` (heal-managed only, `prisma.service.ts:369-374`, partial index `WHERE archivedAt IS NULL`), `Document.deletedAt/deletedBy/deletionReason`, `storage_purge_queue` (heal-managed, 405-417). No retention fields exist; no document retention policy anywhere (`grep -i retention` → only audit-log and backup retention) [V].

##### 6. Permissions / tenant controls
- Archive/unarchive: `documents:update` (backend) vs UI gates: `canEdit('documents')` in DocumentsCompliance but **`canEdit('employees')` in EmployeeProfile** (885) → a user with employees:update but without documents:update and not in the 3 roles sees buttons that 403 [V].
- Tenant: archive/unarchive/remove call `findOne(id)` without caller → no tenant gate in prod (§0.2) [V].
- Recycle bin: tenant filtering only under pilot (§0.2) → cross-tenant list/restore/hard-delete for HR Manager/Compliance Officer roles in prod [V].
- `GET /employees/:id/compliance` (`employees.service.ts:708-714`) returns documents **including archived** (no `archivedAt` filter) — inconsistent with compliance module [V].

##### 7. Existing tests/check scripts
`backend/scripts/saas/phase2/recycle-bin-equivalence.ts`, `recycle-bin-isolation.ts` (pilot-mode isolation), `documents-mutation-isolation.ts` (remove cross-tenant in pilot). Nothing covers archive/unarchive or the archived filter [V by header/grep].

##### 8. Verified gaps
1. No archived view on candidate/applicant profiles, Document Explorer, or document detail page.
2. UI permission mismatch on EmployeeProfile archive buttons.
3. `hardDeleteDocument` does **not** enqueue the file for purge (no StorageService in `HardDeleteService` constructor, `hard-delete.service.ts:20-25`) → orphaned public objects; same for employee/applicant hard delete of their documents (132-160).
4. `HardDeleteService.execute` (52-80) never checks `deletedAt` → API allows hard-deleting a **live or archived** document (UI only lists deleted ones) [V].
5. Hard delete of a Document referenced by `EmploymentContract.documentId` — whether a DB FK exists is unknown: heal-step DDL creates no FK (`prisma.service.ts:333-350`), fresh `prisma db push` would [A] → possible FK error or dangling link.
6. No retention policy (minimum keep period, legal hold) before hard delete; no "reason required"; recycle-bin `RESTORE`/`HARD_DELETE` audit via `AuditLogService` without tenantId.
7. Recycle-bin restore of a document does not re-check archived state, contract linkage, or tenant (prod).
8. Pipeline/workflow required-doc checks treat archived docs as present (see TW-005).

##### 9. Root cause
Archive was added later (heal-step only) and wired into the two screens that existed then (central list + employee profile); candidate pages and explorer were not updated. Recycle bin/hard delete predate deferred storage purge and the tenant gate; they rely on the pilot scope that is off in prod.

##### 10. Proposed minimal implementation
1. Frontend: add the same `active|archived|all` selector + badge + archive/unarchive buttons to CandidateProfile/ApplicantProfile documents tab (pass `{ archived: view }` to `documentsApi.getByEntity`, backend already supports it), Document Explorer, and an "Archived" banner + Restore button on DocumentPreview. Gate on `canEdit('documents')` everywhere (fix EmployeeProfile 885).
2. Backend authorized restoration: keep `unarchive` but pass `caller` into `findOne` for all mutations (one-line change per method + controller passes `user`), so the entity tenant gate applies; require `reason` optionally and log `{previousArchivedAt, previousArchivedBy}`.
3. Safe deletion: in `HardDeleteService` (a) require `record.deletedAt != null` for DOCUMENT (and generally); (b) after transaction, `storage.deleteFileByUrlOrKey(record.fileUrl)` (deferred, reference-safe); (c) null `employment_contracts.documentId` refs in the same transaction; (d) add a retention guard (e.g. `DOCUMENT_HARD_DELETE_MIN_AGE_DAYS` env or per-type setting) — exact policy per §17; (e) require caller tenant match (pass caller like documents).
4. Fix `employees.service.getCompliance` to exclude archived.

##### 11. Migration needed?
Not for the visibility/restore fixes. Only if retention is modelled in DB (e.g. `document_types.retentionDays INT NULL`, or `documents.legalHold BOOLEAN`), following §0.6.

##### 12. Security implications
Cross-tenant mutation/restore/hard-delete in prod (§0.2) is the main risk; adding more archived visibility must use the existing entity gate. Hard delete is irreversible; storage objects are public-read until purged. Audit must capture actor, reason, before-state.

##### 13. Regression risks
Passing `caller` into `findOne` for mutations: `assertReadableByCaller` would start applying to writes (attendance-only callers) — intended; contracts' `uploadContractDocument` calls `documents.create` without caller (unaffected). `documents-mutation-isolation.ts` meta-regex assertions on tags must still match. Purge on hard-delete must not remove files still referenced by renewals/work-history rows (purge worker already protects by URL reference).

##### 14. Dependencies
TW-006 (contract-linked documents and shared files), TW-009 (restore/un-approve share the audit/permission pattern), TW-005 (archived excluded from required checks).

##### 15. Acceptance criteria
- Archived docs visible (badge) and restorable from employee profile, candidate profile, Document Explorer, Documents & Compliance, and document detail, only for users with documents:update in the same tenant.
- Archive/unarchive/restore write audit entries with actor, before/after and (optional) reason.
- Hard delete only for soft-deleted docs older than the retention threshold, by System Admin, same tenant; file queued for purge; contract links cleared.

##### 16. Required automated tests
Static check (`scripts/document-archive-check.mjs`) that profile pages pass `archived` and render the toggle; harness: cross-tenant archive/unarchive/hard-delete rejected with pilot OFF; hard delete of live doc rejected; purge queue row created; contract link nulled.

##### 17. Open business decisions
Retention rules per document type/jurisdiction (e.g. contracts/payroll legal minimums), legal hold, who may hard-delete, whether archived docs may be deleted directly, whether restore of a renewed (superseded) original should re-archive the renewal.

### TW-009 — Document Approval Improvements

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 301-386, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-009, as stated by the product owner):** Fix the disappearance of document owner information after approval. Provide a controlled mechanism to correct accidental document approval, subject to permissions and audit logging.


##### 1. Status
- Owner info disappearing: **CONFIRMED_BUG**.
- Controlled un-approve/revert: **NEW_FEATURE_REQUIRED** (no transition out of VERIFIED/REJECTED exists).

##### 2. Existing business logic [V]
- `POST /documents/:id/verify` (`documents.controller.ts:219-231`; roles System Admin/HR Manager/Compliance Officer OR `documents:update`) → `DocumentsService.verify` (`documents.service.ts:1175-1279`):
  - only from PENDING (1178-1184, error `DOCUMENT.ALREADY_VERIFIED`);
  - updates `status`, `verifiedById`, `verifiedAt`, `rejectionReason`, appends `[Approved]/[Rejected] reason` to `notes` (1189-1201);
  - on approve resolves OPEN compliance alerts for the doc (1203-1207) and may auto-complete the legacy workflow stage + advance (`checkAndAutoCompleteStage`, 1208, 1550-1594);
  - audit `VERIFY_DOCUMENT`/`REJECT_DOCUMENT` with `{status, docId, reason}` (1211-1218) — no previous status;
  - notifications (1225-1276);
  - **returns `updated`** (1278) built with `include: this.docInclude` (1200).
- `docInclude` (`documents.service.ts:301-308`) = documentType, uploadedBy, verifiedBy, renewedFrom — **no owner fields**. Owner (`ownerName`, `ownerSystemId`) is computed only in `findAll` (431-451) and `findOne` (533-545) and merged into the response object; it is not a DB column.
- No dedicated un-approve/revert endpoint. **However an uncontrolled path exists**: `update()` (`PATCH /documents/:id`, 990-1053) spreads `updateData` into Prisma `data` (`const data: any = { ...updateData }`, 1011; only `docId` is deleted, 1023). The controller types the body as `@Body() dto: Partial<CreateDocumentDto>` (`documents.controller.ts:239`). The global pipe is `new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true })` (`backend/src/main.ts:687-690`) [V], but `Partial<T>` is a TS-only type: emitted `design:paramtypes` metatype is `Object`, which Nest's ValidationPipe does not validate/whitelist [V by framework semantics; not runtime-tested]. ⇒ a caller with `documents:update` (or the 3 roles) can PATCH `status`, `verifiedById`, `verifiedAt`, `entityType`, `entityId`, `tenantId`, `fileUrl` etc. directly; audit records only `action: 'UPDATE', changes: updateData` (1025-1033) with no before-image, no alert/stage handling. This is effectively an unaudited un-approve (and owner/tenant reassignment) path that the new controlled mechanism must close (use a real `UpdateDocumentDto extends PartialType(CreateDocumentDto)` without status/owner/tenant fields).

##### 3. Frontend files (handlers) [V]
- `src/app/pages/documents/DocumentsCompliance.tsx:317-325` `handleApprove`: `const updated = await documentsApi.verify(...); setDocuments(prev => prev.map(d => d.id === doc.id ? updated : d));` — same in `handleReject` 327-337. Owner cell renders `doc.ownerName ?? doc.entityId.slice(0, 8) + '…'` and `doc.ownerSystemId` (844-852); filter/sort by owner (274-275, 299-301).
- `src/app/pages/documents/DocumentPreview.tsx:69-80` `handleApprove`: `setDocument(updated)`; reject 82-100 same. Owner block rendered only `{document.ownerName && (...)}` (239-246).
- `src/app/pages/applicants/CandidateProfile.tsx:372-395` and `ApplicantProfile.tsx:379-402` replace the row with the response (no owner shown there, so no visible loss).
- `src/app/pages/documents/DocumentVerification.tsx:58-96` removes the row (no issue).
- API client `src/app/services/api.ts:772-773`.

##### 4. Backend files
`backend/src/documents/documents.service.ts` (verify, update, docInclude, findOne/findAll owner enrichment, checkAndAutoCompleteStage), `documents.controller.ts`, `dto/verify-document.dto.ts` (`VerifyActionEnum` VERIFY|REJECT only), `backend/src/saas/audit/tenant-audit-log.service.ts`, `backend/src/logs/*` (audit log viewer; `LogsDashboard.tsx:573` has a VERIFY filter).

##### 5. DB models/fields
`Document.status/verifiedById/verifiedAt/rejectionReason/notes`, `ComplianceAlert.status/resolvedAt/resolvedById`, `EmployeeStage`/`Applicant.currentWorkflowStageId` (auto-advance side effects), `AuditLog`.

##### 6. Permissions / tenant controls [V]
- Backend: `documents:update` (+3 roles). Seeded special `documents:verify` exists but is **not** enforced by the backend.
- Frontend inconsistency: DocumentsCompliance (929) and DocumentPreview (320) gate on `can('documents','update')`; CandidateProfile (1315), ApplicantProfile (1319), DocumentVerification (126, 257) gate on `can('documents','verify')` → button visibility ≠ capability for custom roles.
- Tenant: `verify` uses `findOne(id)` without caller → no tenant gate in prod (§0.2).

##### 7. Existing tests/check scripts
`backend/scripts/saas/phase2/documents-mutation-isolation.ts` (cases 4 & meta-regex line 269 on `verify`), `documents-mutation-equivalence.ts` [V by header]. None assert the response shape (owner) or un-approve.

##### 8. Verified gaps
1. Verify response lacks `ownerName/ownerSystemId` (and `renewals`, which `findOne` adds at 517-520) → UI loses owner after approve/reject.
2. No revert path; once VERIFIED/REJECTED, only Renew or delete remain.
3. Audit lacks before-state; `notes` is mutated by approve/reject (append) which makes reverting notes non-trivial.
4. Approve side effects (alert resolution, stage auto-complete/advance) are not reversible.
5. Permission key inconsistency (`documents:verify` vs `documents:update`).
6. `PATCH /documents/:id` body is effectively unvalidated (`Partial<CreateDocumentDto>` → metatype Object) → status/owner/tenant/fileUrl can be overwritten; must be fixed together with the revert feature (otherwise the controlled mechanism is bypassable). The "polymorphic owner fields overwritten" hypothesis is therefore *possible via PATCH* but is NOT the cause of the approve-time owner loss (verify does not touch `entityType/entityId`).

##### 9. Root cause (CONFIRMED_BUG)
Mechanism, fully code-traced:
1. Lists/detail get owner via post-query enrichment (`documents.service.ts:442-451` `return { ...doc, ownerName: ..., ownerSystemId: ... }`; `findOne` 545).
2. `verify()` returns the raw Prisma `update` result with `include: this.docInclude` (1189-1201, 1278) — `docInclude` (301-308) contains no owner data.
3. Frontend replaces the enriched row/object with that response (`DocumentsCompliance.tsx:320, 332`; `DocumentPreview.tsx:73, 93`).
4. Rendering then falls back: `DocumentsCompliance.tsx:848` shows `entityId.slice(0,8)+'…'` and drops `ownerSystemId`; `DocumentPreview.tsx:239` hides the Owner block entirely. A page reload restores it (owner is not overwritten in DB — `entityType/entityId` are untouched by `verify`).
Same latent defect exists for `update()` (returns `docInclude` only, 1024) but EditDocument navigates away [A — not traced].

##### 10. Proposed minimal implementation
1. **Bug fix (backend, preferred)**: at the end of `verify()` (and `update()`), `return this.findOne(id, caller)` (or factor a private `enrichOwner(doc)` reused by `findAll`/`findOne`) so every mutation response has the same shape as reads. Keep the `legacyPrisma.document.update` line and its `@tenant-reviewed` tag (meta-assertion in harness).
2. **Defensive frontend fix**: merge instead of replace — `prev.map(d => d.id === doc.id ? { ...d, ...updated } : d)` and `setDocument(prev => ({ ...prev, ...updated }))` in DocumentsCompliance, DocumentPreview, CandidateProfile, ApplicantProfile.
3. **Un-approve**: new endpoint `POST /documents/:id/revert-verification` body `{ reason: string (required) }`; new permission key `documents:revert-verification` (seed + `sync-permissions.ts` + Roles UI; `rbac-check.mjs` will require it seeded) — or reuse `documents:verify` with a System Admin/HR Manager role restriction (business decision). Service: load with `findOne(id, caller)` (tenant gate), allow only VERIFIED/REJECTED → PENDING, clear `verifiedById/verifiedAt/rejectionReason`, append `[Reverted] reason` to notes, optional time window (e.g. within N days of `verifiedAt`), not allowed when archived/deleted. Audit `REVERT_DOCUMENT_VERIFICATION` with `{ previousStatus, previousVerifiedById, previousVerifiedAt, reason }`. Do **not** auto-reopen compliance alerts or roll back stage progression; instead return warnings (or re-run alert generation for that doc) — per §17. Notify uploader + DOC_NOTIFY_ROLES (new NOTIF_EVENT + i18n keys; `i18n:check-backend` will enforce keys).
4. Frontend: "Revert approval" action on DocumentPreview and DocumentsCompliance row menu, gated on the new key, with mandatory reason dialog; refresh row via merged response.
5. Align frontend gating: use one key for approve buttons (`documents:update` today) across CandidateProfile/ApplicantProfile/DocumentVerification.

##### 11. Migration needed?
No schema change required (status transitions + audit JSON). Permission seed change only (via `backend/prisma/sync-permissions.ts`/`seed.ts`, run with existing scripts). Optional: `documents.verificationRevertedAt/By` columns if history must be queryable outside audit log (then §0.6 convention).

##### 12. Security implications
Revert must be tenant-gated (pass caller — current mutations are not, §0.2), permission-restricted, reason-mandatory, and audited with before-state; prevent self-revert loops (rate/time window). Fixing the response via `findOne(id, caller)` adds an extra read but also enforces the gate on the response.

##### 13. Regression risks
Response shape change (additive fields) — safe for consumers; `DocumentVerification` ignores response. `checkAndAutoCompleteStage` already advanced stages — revert leaves workflow ahead of documents (documented decision). Notification/i18n checks. Harness regex on `verify()`.

##### 14. Dependencies
TW-005 (checklist state changes on revert), TW-008 (shared mutation-tenant-gate fix and audit pattern), TW-006 (contract docs approval if contracts become approval-gated).

##### 15. Acceptance criteria
- After approve or reject from Documents & Compliance or document detail, Owner name + system id remain displayed without reload.
- Authorized user can revert VERIFIED/REJECTED → PENDING with a mandatory reason; unauthorized user gets 403; cross-tenant id gets 404; audit log shows actor, reason, previous status/verifier/time; uploader notified.
- Reverted document can be approved again through the normal flow.

##### 16. Required automated tests
Harness/unit: `verify()` response contains `ownerName/ownerSystemId`; revert transitions + audit payload; revert rejected for PENDING/archived/deleted; cross-tenant revert rejected with pilot OFF; static check that the four frontend handlers merge rather than replace and that revert button is permission-gated; `rbac:check` passes with the new key.

##### 17. Open business decisions
Who may revert (System Admin only? HR Manager? the original approver?), time window, whether REJECTED is revertible, whether revert reopens compliance alerts / rolls back workflow stage auto-advance, whether notes history should be kept as a separate field instead of appended text, whether `documents:verify` should become the canonical approve permission.

### TW-010 — Default Employee Filters

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 56-120, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-010, as stated by the product owner):** Set the default employee status filter to Active and tenant filter to All Tenants, limited to authorized tenants.


**1. Status: PARTIALLY_IMPLEMENTED + BUSINESS_CLARIFICATION_REQUIRED** (tenant filter exists for platform/System-Admin users only and defaults to the *active tenant*; status defaults to *All*; no "all my authorized tenants" concept for non-platform multi-tenant users).

**2. Existing business logic [V]**
- `src/app/pages/employees/EmployeesList.tsx:135-138`: `initialStatus = searchParams.get('status') ?? ''` → `useState(initialStatus)`; empty = "All Statuses". Dashboard KPI deep-link `src/app/pages/Dashboard.tsx:288` → `/dashboard/employees?status=ACTIVE`.
- `EmployeesList.tsx:143` `const tenant = useSuperUserTenantFilter();` → hook `src/app/hooks/useSuperUserTenantFilter.ts`:
  - `isPlatformSuper` = `platformAdmin.level === 'SUPER'` OR role `System Admin` (lines 40-44).
  - Default: `tenantFilter = isPlatformSuper ? (activeTenantId ?? primaryTenantId ?? memberships[0].tenantId ?? '') : ''` (lines 46-52). Doc comment line 13: "Defaults to the active tenant (never 'All Tenants')" — an explicit earlier product decision that TW-010 reverses.
  - Options: SUPER → `tenantsApi.list({limit:500})` = every tenant (lines 60-68); otherwise (or on 403) → `currentUser.memberships` (lines 53-57).
  - `applyToParams` sends `tenantId` only when `isPlatformSuper && tenantFilter` (lines 82-85). `''` = All Tenants.
- `TenantFilterSelect` (`src/app/components/ui/tenant-filter-select.tsx:12-35`) renders "All Tenants" (`__all__` → `''`) + options; rendered only when `tenant.isPlatformSuper` (`EmployeesList.tsx:422-424`).
- Backend `employees.service.ts:136-140`: `assertRequestedTenantExists` + `buildSuperUserTenantWhere` → `{ OR: [{tenantId}, {agency:{tenantId}}] }` pushed to `where.AND`, platform authority only; non-platform callers' `tenantId` ignored.
- Non-platform users: scope = their own `User.agencyId` + `EmployeeAgencyAccess` grants (lines 109-124). The JWT active tenant (`user.tenantId`, set by `/auth/switch-tenant`, `backend/src/auth/auth.service.ts:1100-1137`) is **not used** by `employees.findAll`; `switchTenant` does not change `agencyId`. So a multi-tenant (membership) user sees the same agency-scoped list regardless of selected tenant, and never sees other membership tenants' employees **[V]**. `activeTenantWhere()` (`backend/src/saas/prisma/active-tenant-where.ts`) exists but is used only by finance/notifications/documents, not employees **[V]**.
- `TenantSyncContext` bumps `tenantVersion` on switch → refetch (`EmployeesList.tsx:144,188`), but `tenantFilter` state is not reset after a switch **[V]**.

**3. Frontend files**: `src/app/pages/employees/EmployeesList.tsx` (L36 STATUSES, L135-145 filter state, L171-193 fetch, L339-345 clear/KPIs, L383-400 KPI cards, L414-424 selects); `src/app/hooks/useSuperUserTenantFilter.ts` (used by **21** pages — grep `useSuperUserTenantFilter()`); `src/app/components/ui/tenant-filter-select.tsx`; `src/app/contexts/TenantSyncContext.tsx`; `src/app/services/api.ts:70-95` (CurrentUser: `platformAdmin`, `memberships`, `activeTenantId`), `:418-422` (`employeesApi.list`).

**4. Backend files**: `backend/src/employees/employees.controller.ts:27-36`; `employees.service.ts:94-166`; `backend/src/saas/prisma/super-user-tenant-filter.ts`; `backend/src/auth/strategies/jwt.strategy.ts:97-128`; `backend/src/auth/auth.service.ts:1100-1137`; `backend/src/tenants/tenants.controller.ts` + `platform-tenant.guard.ts`.

**5. DB**: `Employee.status EmployeeStatus @default(PENDING)`, `Employee.tenantId String?`, `Employee.agencyId`, `@@index([tenantId, status])` (`schema.prisma:420-525`); `Tenant`, `TenantMembership (userId, tenantId, status MembershipStatus)` (`schema.prisma:2469-2510`); `PlatformAdmin`.

**6. Permissions & tenant controls**: `@Roles(ALL_ROLES)` + `@RequirePermission('employees:read')`; RolesGuard lets `System Admin` through unconditionally (`roles.guard.ts` ~L45) [V]. Tenant isolation for employees today = agency scope (external actors) + optional pilot; see X-1/X-4.

**7. Tests/checks**: `scripts/tenant-filter-check.mjs` (static; currently FAILING, X-3); `scripts/super-user-check.mjs` (passes); `backend/scripts/saas/phase2/employees-isolation.ts`, `employees-equivalence.ts` (DB-backed, pilot-mode only). No test asserts default filter values.

**8. Verified gaps**
- G1 Status default is All, not Active (L138).
- G2 Tenant default for platform users = active tenant, not All (hook L52).
- G3 Non-platform users have no tenant filter and the backend has no notion of "all tenants I am a member of"; employee visibility is agency-based, not membership-based.
- G4 KPI cards (`EmployeesList.tsx:343-345, 383-400`) are computed client-side from the *filtered* result set — with default `status=ACTIVE`, "Total" = active count and Onboarding/Pending will always show 0 (regression unless KPIs are fetched unfiltered).
- G5 `clearFilters` (L340) resets status to `''` (All); semantics vs. new default undefined. `hasActiveFilters` (L339) would be true on first load.
- G6 List fetches `page:1, limit:500` only (L174) — counts/visibility beyond 500 rows truncated (pre-existing, out of scope).

**9. Root cause**: Earlier product decision ("never All Tenants" default) + filter defaults hard-coded to empty; multi-tenant membership model (Phase 3.17) never wired into employees list scoping.

**10. Minimal implementation**
- FE: `useState(initialStatus || 'ACTIVE')` in `EmployeesList.tsx:138`; `clearFilters` → reset to `'ACTIVE'` (or to All — decision).
- FE: add an optional arg to the hook, `useSuperUserTenantFilter({ defaultAllTenants: true })`, used only by `EmployeesList` → initial `tenantFilter = ''`. Do NOT change the hook default (21 pages).
- FE: KPI cards — either derive from a separate unfiltered-by-status request or relabel; minimal: request counts via an extra `employeesApi.list({limit:1,status:X})` per card, or add a tiny `/employees/stats` endpoint reusing `findAll` scoping (prefer: reuse the same `where` builder).
- BE (only if business wants multi-tenant non-platform users to see all their tenants): resolve `TenantMembership` ACTIVE tenantIds for the caller and AND `{ OR: [{tenantId: {in: ids}}, {agency: {tenantId: {in: ids}}}] }`; accept `tenantId` from non-platform callers only if it ∈ their memberships. This is a material scoping change — gate behind decision.
- Fix X-1 in the same PR (precondition for safely defaulting to "All").

**11. DB migration**: No.

**12. Security**: Defaulting to "All Tenants" widens the default result set for platform users only (they are already authorized). For tenant users "All Tenants" must be **membership-bound and server-enforced**; never trust client options. X-1 must be fixed first, otherwise "All + search" is a cross-tenant leak path for tenant users. X-4 (role-name authority) should be reviewed.

**13. Regression risks**: KPI cards (G4); bookmarked/deep links (`?status=` keeps working); 21 hook consumers if the hook default is changed globally; employee export uses only selected ids (L315-321) — unaffected; tests/harnesses asserting default params none.

**14. Dependencies**: TW-011 (status option list must contain ACTIVE/TERMINATED before default is set), TW-014 (same `findAll` where-builder; X-1 fix), TW-013 (adds another filter param to same DTO/where-builder).

**15. Acceptance criteria**
- Opening `/dashboard/employees` with no query → status select shows "Active", request contains `status=ACTIVE`.
- Platform SUPER: tenant select shows "All Tenants", request has no `tenantId`; list shows all tenants.
- Tenant user: sees only employees of tenants/agencies they are authorized for; supplying a foreign `tenantId` via API has no effect / 403.
- `?status=PENDING` deep link overrides the default.
- Reset/clear restores defaults (Active + All Tenants) — pending decision.
- KPI cards show correct totals independent of the status filter.

**16. Required automated tests**: unit test for the extracted `buildEmployeeListWhere(query, actor)` (external actor + search keeps agency scope; platform + no tenantId → no tenant predicate; non-platform + foreign tenantId → ignored); FE component test (Vitest/RTL — none exists today; or a static `.mjs` check in `scripts/`) asserting default `'ACTIVE'` and `defaultAllTenants`; fix + extend `scripts/tenant-filter-check.mjs`; DB harness case with pilot OFF.

**17. Open business decisions**: (a) Does "All Tenants" apply to non-platform multi-tenant members (requires backend change) or only to platform users? (b) Should a tenant-level "System Admin" be treated as platform authority (X-4)? (c) Clear/Reset → Active or All Statuses? (d) Should KPI cards reflect current filters or global counts? (e) Persist last-used filter per user?

### TW-011 — Employee Status Filter

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 121-176, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-011, as stated by the product owner):** Include Terminated in the employee status filter. Remove Inactive and Suspended from the filter without deleting historical database values or changing existing employee statuses.


**1. Status: CONFIRMED_BUG (filter offers a non-existent value and omits a real one) + small NEW work.**

**2. Existing business logic [V]**
- Prisma enum `EmployeeStatus { ACTIVE, INACTIVE, PENDING, ONBOARDING, TERMINATED, ON_LEAVE }` — `backend/prisma/schema.prisma:29-36`. **There is no `SUSPENDED` employee status** (SUSPENDED exists only in `UserStatus` L9-15, `AgencyStatus` L23-27, `TenantStatus` L2446, `MembershipStatus` L2450-2455).
- Backend DTO enum mirror `EmployeeStatusEnum` — `backend/src/employees/dto/create-employee.dto.ts:6-13` (same 6 values), used by `CreateEmployeeDto.status` (L36-37) and the unused `EmployeeFilterDto` (L8).
- Frontend filter: `src/app/pages/employees/EmployeesList.tsx:36` `const STATUSES = ['ACTIVE','PENDING','ONBOARDING','INACTIVE','SUSPENDED','ON_LEAVE'];` rendered at L414-419. **TERMINATED missing; SUSPENDED invalid.**
- Selecting "Suspended": FE sends `status=SUSPENDED` (L176) → BE `where.status = status` (service L134, unvalidated per X-2) → Prisma rejects invalid enum → non-HttpException → HTTP 500 (`main.ts:613-619`) → FE `catch { setEmployees([]) }` (L184-185) shows an empty list silently. Static proof; runtime 500 **[A: Prisma throws PrismaClientValidationError for invalid enum literal — standard behaviour]**.
- Badge colour helper `getStatusColor` (L38-46) has no TERMINATED case (falls to gray) — cosmetic.
- Status writes (where each value originates) [V]:
  - `ACTIVE/PENDING/ONBOARDING/INACTIVE` — manual: Add form `AddEmployee.tsx:288-295` (PENDING, ONBOARDING, ACTIVE, INACTIVE); Edit form `EditEmployee.tsx:449-458` (PENDING, ONBOARDING, ACTIVE, INACTIVE, ON_LEAVE, TERMINATED); `PATCH /employees/:id/status` (`employees.service.ts:636-664`, emits `EMPLOYEE_STATUS_CHANGED`).
  - default `PENDING` on create (`employees.service.ts:349`) and Prisma default.
  - `ONBOARDING` on candidate→employee conversion (`applicants.service.ts:1597`).
  - `TERMINATED` automatically: `ContractsService.evaluateEmployeeStatusFromContracts` (`backend/src/contracts/contracts.service.ts:417-445`) and daily sweep `runStatusSweep` (L453-470) via `backend/src/contracts/contract-status.cron.ts:35` (`@Cron … 'contract-status-sweep'`); audit `EMPLOYEE_AUTO_TERMINATED_CONTRACT_ENDED`.
  - Readers: `notifications.service.ts:2254` skips TERMINATED; `agencies.service.ts:500-501` counts ACTIVE/PENDING; `reports.service.ts:1569` counts ACTIVE; `EmployeeProfile.tsx:354` ON_LEAVE colour.
  - Other employee status filters with the same wrong list: `src/app/pages/documents/EmployeeDocumentExplorer.tsx:197` (`['ACTIVE','PENDING','INACTIVE','SUSPENDED']`) and L676-684 (client-side filter, SUSPENDED never matches, TERMINATED missing) — not in TW-011 scope, but same defect.
- i18n `enums.employeeStatus.TERMINATED` exists in all 6 locales (ar/de/en/ru/sk/tr) [V]; `SUSPENDED` key also exists (harmless).
- Row counts per status in DB: **NOT_YET_VERIFIED** (no DB access allowed).

**3. Frontend files**: `src/app/pages/employees/EmployeesList.tsx` (L36, L38-46, L414-419); optionally `src/app/pages/documents/EmployeeDocumentExplorer.tsx` (L197, L676-684); `AddEmployee.tsx`, `EditEmployee.tsx` (unchanged — they are *edit* status pickers, not filters).

**4. Backend files**: `employees.controller.ts:31-36` (unvalidated query), `employees/dto/employee-filter.dto.ts` (unused), `employees/dto/create-employee.dto.ts:6-13`, `employees.service.ts:134`.

**5. DB**: `EmployeeStatus` enum, `employees.status`, index `(tenantId, status)`. No change.

**6. Permissions**: unchanged (`employees:read`).

**7. Tests/checks**: `employees-equivalence.ts` case 6 filters `status:'PENDING'` (DB/pilot). No check on the option list.

**8. Verified gaps**: TERMINATED not selectable; SUSPENDED selectable but invalid (500 → empty list); INACTIVE selectable (to be removed per requirement); no server-side enum validation for the filter.

**9. Root cause**: FE option list hard-coded and drifted from the Prisma enum (likely copied from User/Agency statuses); controller uses an intersection type instead of `EmployeeFilterDto`, so no 400 is returned.

**10. Minimal implementation**
- FE: `STATUSES = ['ACTIVE','PENDING','ONBOARDING','ON_LEAVE','TERMINATED']` (order per business); add TERMINATED colour (e.g., red) in `getStatusColor`.
- BE: validate the filter: wire `EmployeeFilterDto` into `findAll`/`exportExcel` **after adding `tenantId?` (and `jobTypeId?` for TW-013) to it**, keeping `@IsEnum(EmployeeStatusEnum)` (still accepts INACTIVE for API/back-compat — requirement says remove from filter UI only) → SUSPENDED gets a 400, not 500. Alternatively a local `@IsIn` check in the service if the DTO swap is judged risky.
- Do NOT touch the enum, existing rows, or Add/Edit status pickers.
- Optional consistency: same list in `EmployeeDocumentExplorer.tsx`.

**11. DB migration**: No (explicitly none; enum and data untouched).

**12. Security**: Swapping to a real DTO with `whitelist:true` strips undeclared params — must declare `tenantId`, `driversOnly`, `jobTypeId`, `search`, etc., else the SUPER tenant filter silently disappears (shows all tenants to platform users). `scripts/dto-tenant-whitelist-check.mjs` does not cover `employees` (UNTRUSTED/TRUSTED lists L41-54) — adding `tenantId` to the employee DTO is compatible with that check.

**13. Regression risks**: Employees currently `INACTIVE` are only visible under "All Statuses" after the change (and invisible under the new default Active from TW-010) — users may think they are "lost". URL `?status=INACTIVE` must still work if backend keeps accepting it. Export by filter (`exportExcel` → `findAll`) shares the DTO.

**14. Dependencies**: TW-010 (default ACTIVE), TW-013/TW-014 (same DTO/where-builder).

**15. Acceptance criteria**: filter shows exactly Active, Pending, Onboarding, On Leave, Terminated (+ All); "Terminated" returns contract-auto-terminated employees; no "Inactive"/"Suspended" options; `GET /employees?status=SUSPENDED` → 400 with validation code; `?status=INACTIVE` still returns historical inactive rows (API); no DB row changes (count by status before/after identical).

**16. Required tests**: DTO validation unit test (SUSPENDED → 400; TERMINATED/INACTIVE → OK); static `.mjs` check that `STATUSES` ⊆ Prisma `EmployeeStatus` values and contains TERMINATED but not INACTIVE/SUSPENDED; service test `status=TERMINATED` with tenant/agency scope intact.

**17. Open decisions**: (a) Should ON_LEAVE and ONBOARDING/PENDING stay in the filter? (b) How should users find INACTIVE employees (only via "All")? Should INACTIVE eventually be migrated (e.g., to TERMINATED)? — explicitly out of scope now. (c) Apply the same list to the Employee Document Explorer? (d) Should the Edit form still allow setting INACTIVE?

### TW-012 — Emergency Contact

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 177-234, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-012, as stated by the product owner):** Emergency contact information must not be required during the initial application stage. Evaluate removing this section from the initial application and collecting the information later.


**1. Status: CONFIRMED (requirement not met: emergency contact is mandatory on the public & staff "Add Applicant" wizard) → NEW_FEATURE_REQUIRED (small) + BUSINESS_CLARIFICATION_REQUIRED** (remove section vs. make optional; where to collect later).

**2. Existing business logic [V]**
- Shared wizard `src/app/components/applicants/ApplicantFormSteps.tsx` (3015 lines):
  - Data model `ApplicantFormData` emergency fields L157-162: `emergencyFirstName, emergencyLastName, emergencyRelation, emergencyPhoneCode, emergencyPhone, emergencyEmail`; empty defaults L278-283.
  - **Mandatory validation** in `getStepErrors` (exported L403), Tab 2 Contact, L465-468:
    `emergencyFirstNameRequired`, `emergencyLastNameRequired`, `emergencyRelationRequired`, `emergencyPhoneRequired` (email optional, format-checked L1201).
  - UI: `Step2Contact` L1193-1300, emergency sub-section L1262-1298 with `*` labels.
  - `getStepErrors` is called by **`src/app/pages/public/PublicEmployeeApplication.tsx:109`** (public /apply) and **`src/app/pages/applicants/AddApplicant.tsx:190`** (staff/agency create, draft-based). `EditApplicant.tsx` / `EditCandidate.tsx` render the same wizard **without** step validation (so staff can fill emergency later) [V].
  - Side bug: Review step and printable summary reference non-existent `d.emergencyContact` (L2638, L2788) — the field is not in `ApplicantFormData` (no frontend tsconfig, so no type check). Review shows emergency contact as empty and phone without country code **[V]** (minor CONFIRMED_BUG).
- Backend: **no server-side requirement**. Public route `POST /applicants/public/submit` (`applicants.controller.ts:54-58`) takes `@Body() dto: any` (unvalidated); emergency data lives only inside `applicationData` JSON (`publicSubmit`, `applicants.service.ts:692-760`). Drafts: `SubmitDraftDto extends CreateApplicantDto` with `@IsObject() applicationData` (`backend/src/application-drafts/dto/submit-draft.dto.ts`); no emergency validation. `grep emergency backend/src` → only employee DTO/convert DTO/conversion code [V].
- Storage:
  - Applicant: no columns; JSON `Applicant.applicationData` (`schema.prisma` Applicant comment "…emergency contact…").
  - Employee: `emergencyContact String?`, `emergencyPhone String?` (`schema.prisma` Employee model), plus copied `applicationData` JSON.
- Conversion candidate→employee:
  - Single: `convertToEmployee` copies `dto.emergencyContact/emergencyPhone` only (`applicants.service.ts:1593-1594`); FE prefills from `applicationData` in `CandidateProfile.tsx:493-494` (`emergencyFirstName+LastName`, `PhoneCode+Phone`), optional in payload (L516-517); `ApplicantProfile.tsx:110, 492` (no prefill). `ConvertToEmployeeDto` marks both optional (`convert-to-employee.dto.ts:15-16`).
  - Bulk: derived from `applicationData` (`applicants.service.ts:1261-1262, 1275-1276`).
  - Both tolerate missing values (→ NULL) [V]. Relation & email are not carried to Employee columns (only inside `applicationData`).
- Later collection surfaces that already exist: `EditCandidate.tsx`/`EditApplicant.tsx` (full wizard, no validation), Candidate convert dialog, `AddEmployee.tsx:185-195` / `EditEmployee.tsx:266-280` (free-text emergencyContact/Phone). Display: `ApplicationDataView.tsx:196`, `ApplicantPdfExport.tsx:181`.

**3. Frontend files**: `src/app/components/applicants/ApplicantFormSteps.tsx` (L157-162, L278-283, L465-468, L1262-1298, L2638, L2788); `src/app/pages/public/PublicEmployeeApplication.tsx` (L109-118, payload L154-176); `src/app/pages/applicants/AddApplicant.tsx:190`; `CandidateProfile.tsx:485-517`; `ApplicantProfile.tsx:110,492`; `EditEmployee.tsx`; locales `src/i18n/locales/*/pages.json` (`applicants.form.step2.emergency*`, `validation.emergency*Required`).

**4. Backend files**: `applicants.controller.ts:54-58`; `applicants.service.ts:692+, 1235-1280, 1520-1600`; `application-drafts/*` (no validation); `employees/dto/create-employee.dto.ts:33-34`; `applicants/dto/convert-to-employee.dto.ts:15-16`.

**5. DB**: `applicants.applicationData` JSON; `employees.emergencyContact`, `employees.emergencyPhone` (nullable). No change needed.

**6. Permissions**: public route `@Public()` + reCAPTCHA (if `RECAPTCHA_SECRET_KEY` set); drafts restricted to `ROLES_THAT_CREATE_APPLICANTS`.

**7. Tests/checks**: `scripts/candidate-conversion-check.mjs` (address prefill only; passes); none for emergency.

**8. Verified gaps**: emergency fields mandatory at step 2 for public and staff create; no "collect later" step/flag; Review/summary display bug; relation/email not mapped to employee.

**9. Root cause**: Single shared step validator hard-codes emergency as required for every create flow.

**10. Minimal implementation**
- Option A (lowest risk, recommended first): make the 4 checks conditional — add an optional param/flag to `getStepErrors` (e.g., `{ requireEmergencyContact?: boolean }`, default false) and drop the `*` markers; keep the section visible but optional. No backend change.
- Option B (per requirement "evaluate removing"): hide the emergency sub-section in `Step2Contact` when a new prop `context='public'` (and optionally AddApplicant) is passed through `ApplicantFormSteps`; keep it in Edit flows. Collect later via existing EditCandidate wizard / convert dialog / EditEmployee.
- Fix Review/summary to render `[emergencyFirstName, emergencyLastName]` and `emergencyPhoneCode + emergencyPhone`.
- Optional (later stage enforcement): require emergency contact at conversion (convert dialog) or onboarding workflow stage — business decision.

**11. DB migration**: No.

**12. Security/privacy**: Positive (data minimisation — GDPR: emergency contact is third-party PII; not collecting it pre-screening reduces exposure). Ensure hidden section does not leave stale values from older drafts in `applicationData` (drafts persist JSON — `ApplicationDraft.formData`).

**13. Regression risks**: Existing drafts with partially filled emergency data; PDF/ApplicationDataView must handle empty; bulk conversion already tolerant; i18n keys for removed validation become unused (`scripts/i18n-check-keys.mjs` may flag — check).

**14. Dependencies**: None hard; touches candidate conversion (shared with A-other audits on conversion).

**15. Acceptance criteria**: public applicant can complete step 2 and submit with emergency fields empty (or section absent); backend accepts it (already true); staff can add emergency contact later in Edit Candidate / Convert dialog / Edit Employee; converted employee gets values when present, NULL otherwise; Review step displays emergency data correctly when present.

**16. Required tests**: unit test for `getStepErrors(2, …)` with empty emergency → no emergency errors (in public context); static check that `PublicEmployeeApplication` does not enforce emergency; conversion test with/without emergency data (single & bulk).

**17. Open decisions**: remove vs. optional on public form; also relax on staff `AddApplicant`? at which stage must it become mandatory (candidate, conversion, onboarding stage, first contract)? should relation/email be stored on Employee (new columns would need migration — avoid unless required)?

### TW-013 — Job Categories

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 235-283, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-013, as stated by the product owner):** Investigate the existing job category implementation and support employee filtering by job category. Confirm the exact business scope before introducing new category-management functionality.


**1. Status: PARTIALLY_IMPLEMENTED** (model + FK + admin CRUD + applicant/candidate filter exist; employee filter missing on BE and FE; data population gap) → small NEW_FEATURE_REQUIRED + BUSINESS_CLARIFICATION (taxonomy/tenant scope).

**2. Existing business logic [V]**
- "Job Category" == `JobType` model (`schema.prisma:592-616`): `name @unique`, `isActive`, `translations Json?`, soft-delete `deletedAt/deletedBy/deletionReason` (Phase 3.16, migration `backend/prisma/migrations/saas_phase316_jobtype_soft_delete/migration.sql`), relations `applicants`, `employees`. **No `tenantId` → global, shared by all tenants.**
- `Employee.jobTypeId String?` + relation (`schema.prisma` Employee); column/FK/index created by `backend/prisma/add-employee-job-type.sql` (`ADD COLUMN IF NOT EXISTS "jobTypeId"`, FK `ON DELETE SET NULL`, index `employees_jobTypeId_idx`), runner `npm run db:migrate:employee-job-type` (`backend/package.json:34`).
- Settings API: `GET /settings/job-types` is `@Public()` (`settings.controller.ts:79-93`), localized names, `includeInactive`; service `findJobTypes` (`settings.service.ts:296-309`) includes `_count.applicants` (global count exposed publicly — minor info disclosure). CRUD `POST/PATCH` (System Admin, HR Manager), `DELETE` (System Admin). FE page `src/app/pages/settings/JobTypes.tsx`.
- Applicants/Candidates: filter exists — `FilterApplicantsDto.jobTypeId` (`filter-applicants.dto.ts:31-34`), `where.jobTypeId = jobTypeId` (`applicants.service.ts:368`); FE selects `ApplicantsList.tsx:184,222,241,623-629`, `CandidatesList.tsx:179,217,682-688` (labels via `tEnums('jobCategory.<name>')`). Public form requires `jobTypeId` (`ApplicantFormSteps.tsx:434`).
- Employees: BE `findAll` returns `jobType {id,name}` (service L157-160) but **has no `jobTypeId` filter** (L94-140) and the controller type lacks it (L32). FE `EmployeesList.tsx` has no job category column or filter (grep `jobType` → none). `EditEmployee.tsx:41,53,78,142,343-350` can set it; **`AddEmployee.tsx` cannot** (grep: no jobType). Export includes job type column (`employees.service.ts:816, 845`).
- **Data gap [V]**: `convertToEmployee` does **not** copy `applicant.jobTypeId` to the new Employee (`applicants.service.ts:1570-1615` data block has no `jobTypeId`; grep `jobTypeId` in the service shows only L339/L368). So every converted employee has `jobTypeId = NULL` unless edited manually → an employee job-category filter would return almost nothing for converted hires. Backfill path exists: `Applicant.convertedToEmployeeId` is set at conversion (`applicants.service.ts:1684`).
- Job ads use a separate free-text `JobAd.category String` (`schema.prisma:1314`), populated from JobType *localized names* (`JobAdForm.tsx:71-73`, `JobAdsList.tsx:172-176`), filter `where.category = category` (`job-ads.service.ts:152,244`); backend still exposes a hard-coded `JOB_CATEGORIES` constant (`backend/src/job-ads/constants.ts`, `job-ads.service.ts:488`). Two taxonomies, linked only by name string (and possibly a localized one) [V]; risk noted, not in scope.

**3. Frontend files**: `src/app/pages/employees/EmployeesList.tsx` (add filter/column), `src/app/pages/employees/AddEmployee.tsx` (optional picker), `src/app/services/api.ts:660, 1216` (`settingsApi.getJobTypes`), reuse pattern from `ApplicantsList.tsx:241, 623-629`.

**4. Backend files**: `employees.controller.ts:32,45`; `employees.service.ts:94-140, 763-790`; `employees/dto/employee-filter.dto.ts`; `applicants.service.ts:1570-1615` (conversion copy).

**5. DB**: `employees.jobTypeId` + index already exist (no schema change). Optional data backfill: `UPDATE employees e SET "jobTypeId" = a."jobTypeId" FROM applicants a WHERE a."convertedToEmployeeId" = e.id AND e."jobTypeId" IS NULL AND a."jobTypeId" IS NOT NULL;` (idempotent; run with dry-run count first) — **[A] row counts unknown**.

**6. Permissions/tenant**: JobType is global, so a `jobTypeId` filter cannot leak cross-tenant data by itself as long as the existing employee scope is preserved (X-1 must be fixed). Validate `jobTypeId` as UUID.

**7. Tests/checks**: none for employee job type.

**8. Verified gaps**: no BE param, no FE filter, conversion drops jobTypeId, AddEmployee lacks picker, two category taxonomies.

**9. Root cause**: Employee job type added later (`add-employee-job-type.sql`) without wiring into list filter or conversion.

**10. Minimal implementation**
- BE: `jobTypeId?: string` in employee filter DTO (`@IsOptional() @IsUUID()`), `if (jobTypeId) where.jobTypeId = jobTypeId;` (AND semantics, no OR). Optionally `jobTypeId=__none__` → `where.jobTypeId = null` for "Uncategorised".
- BE: in `convertToEmployee` add `jobTypeId: applicant.jobTypeId ?? undefined` (and bulk path inherits it).
- FE: copy the ApplicantsList select (load `settingsApi.getJobTypes()`, send `params.jobTypeId`); optional "Job Category" column.
- Data: optional one-off backfill (above) — script, not schema migration.

**11. DB migration**: Schema: No. Data backfill: optional/recommended (business decision).

**12. Security**: keep filter additive (AND); public `_count.applicants` leak on `/settings/job-types` is pre-existing (consider removing `_count` from public response — separate item).

**13. Regression risks**: conversion change affects new employees only; backfill touches historical rows (reversible only by audit) — must be approved; inactive/soft-deleted job types: filter dropdown should include inactive ones if employees still reference them (`includeInactive=true`).

**14. Dependencies**: TW-010/011/014 share DTO & where-builder.

**15. Acceptance criteria**: selecting a category returns only employees with that `jobTypeId`, within the caller's normal scope; combined with status/tenant/search filters (AND); newly converted employees inherit the candidate's job category; (if approved) historical converted employees backfilled.

**16. Required tests**: service unit test for jobTypeId + external actor + search; conversion test asserting `jobTypeId` copied; static check for FE param wiring.

**17. Open decisions**: (a) Should JobType become tenant-scoped (today global)? (b) Backfill historical employees from applicants? (c) Multi-select? (d) Include "No category" option? (e) Reconcile `JobAd.category` (string) with `JobType` (FK)?

### TW-014 — Full-Name Search

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 284-343, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-014, as stated by the product owner):** Fix employee search by first name, surname, and full name. Support partial matching, case-insensitive matching, and whitespace normalization.


**1. Status: CONFIRMED_BUG** (employees and applicants/candidates).

**2. Existing logic & proof [V]**
- Employees `backend/src/employees/employees.service.ts:125-132`: `search` → `OR` of `contains` + `mode:'insensitive'` on `firstName`, `lastName`, `email`, `licenseNumber` separately. No trim, no tokenisation. Query `"John Smith"` → `firstName ILIKE '%John Smith%' OR lastName ILIKE '%John Smith%' OR …` → no row has "John Smith" inside a single column → **0 results**. Also fails for `"  John"` (leading spaces kept), `"John  Smith"` (double space), `"Smith John"`.
- Case-insensitivity and partial match on a single token **already work** (`mode:'insensitive'`, `contains`).
- Frontend `EmployeesList.tsx:175` sends `searchTerm` raw (no trim); whitespace-only input is truthy → filters on `"   "`. Debounce 300 ms (L190-193).
- Placeholder `employees.list.search` = "Search by name, email, citizenship…" (`src/i18n/locales/en/pages.json:7`) but backend does not search nationality/citizenship (and not `employeeNumber`/phone) — UI/BE mismatch.
- Applicants/Candidates `applicants.service.ts:354-363`: same pattern (`firstName`, `lastName`, `email`, `leadNumber`, `candidateNumber`); `middleName` not searched; same full-name failure. Here the external scope uses `where.agencyId` so no leak.
- Counter-example in repo: `EmployeeDocumentExplorer.tsx:404-407` does client-side `${firstName} ${lastName}`.includes(q) — full-name works there (but no reverse order / whitespace normalisation).
- Security defect in the same block: X-1 (search replaces external-actor scope).

**3. Frontend files**: `EmployeesList.tsx:137,175,411`; `ApplicantsList.tsx:179,217,521`; `CandidatesList.tsx:174,212,580`; i18n `employees.list.search`.

**4. Backend files**: `employees.service.ts:94-166` (also used by `exportExcel` L786-789); `applicants.service.ts:336-388`; `common/dto/pagination.dto.ts:21-24` (`search` `@IsString`, no max length).

**5. DB**: `employees.firstName/lastName/email/licenseNumber/employeeNumber`; `applicants.firstName/middleName/lastName/email/leadNumber/candidateNumber`. No trigram indexes (ILIKE `%x%` = seq scan; fine at current scale [A]).

**6. Permissions/tenant**: search must be ANDed with existing scope (agency/grant, tenant pilot, SUPER tenant predicate).

**7. Tests/checks**: `employees-equivalence.ts` case 7 / `employees-isolation.ts` case 4 (search "B" under tenant A; DB + pilot only). No test for full-name.

**8. Verified gaps**: full-name / reversed / multi-space queries fail; no trimming; scope overwrite (X-1); placeholder promises citizenship search.

**9. Root cause**: single-string `contains` per column OR'ed together; assignment to `where.OR` instead of composing with `AND`.

**10. Minimal implementation (shared helper, reused by both services)**
```ts
// backend/src/common/search/name-search.ts (new, small)
export function normalizeSearch(raw?: string): string[] {
  const s = (raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
  return s ? s.split(' ').slice(0, 5).map(t => t.slice(0, 100)) : [];
}
// Each token must match at least one name/identifier field (AND of ORs)
export function buildTokenSearch(tokens: string[], fields: string[]) {
  return { AND: tokens.map(tok => ({ OR: fields.map(f => ({ [f]: { contains: tok, mode: 'insensitive' } })) })) };
}
```
- Employees: `const tokens = normalizeSearch(search); if (tokens.length) where.AND = [...(where.AND ?? []), buildTokenSearch(tokens, ['firstName','lastName','email','licenseNumber','employeeNumber'])];` — and change `driversOnly` to `where.AND.push({ OR: [...] })`. This fixes X-1 at the same time.
- Applicants: same with `['firstName','middleName','lastName','email','leadNumber','candidateNumber']`.
- FE: `params.search = searchTerm.trim()` only when non-empty; optionally fix placeholder text or add `nationality` to fields (decision).
- "John Smith" → tokens [John, Smith] → (first|last|… ∋ John) AND (first|last|… ∋ Smith) → matches; "Smith John", "jo sm", "  JOHN   smith " also match.

**11. DB migration**: No. (Optional later: `pg_trgm` GIN indexes on name columns if performance requires — separate decision.)

**12. Security**: Fix X-1 (critical). Bound token count/length to avoid expensive queries. Prisma parameterises values (no SQL injection); `%`/`_` literal handling inside `contains` **[A]** — verify Prisma escaping in a test.

**13. Regression risks**: AND-of-tokens is stricter for multi-word *email/licence* queries (e.g. a query with a space that previously matched nothing still matches nothing — acceptable); export-by-filter path shares `findAll`; external-actor result sets shrink back to correct scope (users who relied on the leak will "lose" results — intended).

**14. Dependencies**: TW-010 (scope must be correct before "All Tenants" default), TW-011/TW-013 (same where-builder/DTO).

**15. Acceptance criteria**: given employee John Smith: queries `john`, `SMITH`, `john smith`, `Smith John`, `  john   smith  `, `jo sm` all return him; `john doe` does not; empty/whitespace search returns unfiltered list; for a tenant user, any search never returns employees outside their agency/grants/tenant; same behaviour on Applicants and Candidates lists.

**16. Required tests**: unit tests for `normalizeSearch`/`buildTokenSearch`; service tests (mock Prisma, assert `where` keeps external `OR` scope inside `AND` when `search`/`driversOnly` set); DB harness case with pilot OFF verifying no cross-tenant results for an external actor searching; FE trim test.

**17. Open decisions**: include middleName (employees have none), employeeNumber, phone, nationality in search? Diacritics-insensitive (`unaccent`) needed for SK/TR/DE names (would need extension/migration)? Ordering by relevance?

### TW-015 — Workflow Main Page Notes

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 39-72, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-015, as stated by the product owner):** Display previously recorded candidate notes directly on the main workflow page.


**Status: PARTIALLY_IMPLEMENTED** (backend data exists; UI does not render it) [V]

2. Existing logic
- `GET /workflows/:id/board` → `pipeline.service.ts:1218-1287 getWorkflowBoardView` already returns per stage `columns[].candidates[]` with `recentNotes` = last 3 non-private, non-deleted `CandidateStageNote` rows of the **current stage progress only** (`:1251`, `:1275`).
- `GET /workflows/stages/:stageId/details` → `:1651-1899 getWorkflowStageDetails` returns `people[].recentNotes` = last 5 notes with author (`:1692-1696`, `:1842`) — **without** `deletedAt: null` and **without** `isPrivate` filtering (soft-deleted and private notes leak into this payload) [V].
- Notes are created via `POST /workflows/progress/:progressId/notes` (`pipeline.controller.ts:306-312`, `pipeline.service.ts:1538-1545`).

3. Frontend
- `WorkflowBoardPage.tsx:269-324 StageCard` renders only stage name / count / progress / "View details" link. It never renders `col.candidates` nor `recentNotes` [V].
- `WorkflowBoardPage.tsx:28-74 NoteModal` and `:78-123 AdvanceModal` exist but are **dead code**: `setNoteProgressId` / `setAdvanceState` are only declared (`:338-339`) and reset to null (`:491`, `:497`); nothing opens them [V].
- `WorkflowStageDetailsPage.tsx:138-320` (expanded candidate panel) has a quick-note input (`:147-162`, `:214-232`) but does **not display** any existing notes; `grep recentNotes src` → 0 hits [V].
- `CandidateProfile.tsx`/`ApplicantProfile.tsx` workflow tab shows only `latestApproval.notes` (`CandidateProfile.tsx:1579`), never `progress.notes` [V].

4. Backend: `backend/src/pipeline/pipeline.service.ts`, `pipeline.controller.ts`.
5. DB: `CandidateStageNote` (`schema.prisma:1662-1677`), `ProfileNote` (`:2670-2694`).
6. Permissions/tenant: board/details guarded by `workflow:read` (ALL_ROLES incl. Read Only). Stage-details has **no tenant filter** (see TW-024 L3).
7. Tests/scripts: none cover notes rendering. `backend/scripts/saas/phase2/pipeline-isolation.ts` / `pipeline-equivalence.ts` are DB harnesses (not run; DB forbidden).
8. Verified gaps: (a) no notes rendered on board or stage page; (b) only the current progress's notes are returned (prior stages' notes and ProfileNotes are not); (c) details payload includes deleted/private notes.
9. Root cause: UI was built as a stage-summary grid; the candidate list/notes payload was never wired. Private/deleted filters were omitted in `getWorkflowStageDetails`.
10. Minimal implementation:
   - Backend: in `getWorkflowStageDetails` notes include add `where: { deletedAt: null, OR: [{ isPrivate: false }, { authorId: actorId }] }` (actorId needs to be passed from controller); optionally expand the include to all progress rows of the assignment (`assignment.stageProgress.notes`) or add `GET /workflows/assignments/:id/notes` returning notes across all stages + (after TW-017) ProfileNotes.
   - Frontend: render `recentNotes` (author, timestamp, stage name, "View all" link to profile notes tab) inside the expanded candidate panel of `WorkflowStageDetailsPage` and, if the board is the "main page", add a candidate list under each `StageCard` using `col.candidates[].recentNotes`. Reuse `ProfileNotesList` formatting helpers (`formatUser`, `formatDateTime`).
11. Migration: No (unless combined with TW-017 option A).
12. Security: must not surface private notes of other authors; must inherit TW-024 tenant fixes or the main page would display cross-tenant notes.
13. Regression risk: low; payload shape additive. Stage-details already consumed by one page.
14. Dependencies: TW-017 (which notes count as "candidate notes"), TW-024 (tenant isolation of board/details), TW-016 (same page).
15. Acceptance: on the main workflow page each candidate shows the N most recent notes (text, author, timestamp, source stage); deleted notes never shown; private notes only to author (or per decision); notes of other tenants never shown; empty state when none.
16. Tests: service unit test for `getWorkflowStageDetails`/board notes filters (deleted/private excluded); tenant-isolation harness case (tenant B note not visible to A); frontend component test rendering notes + empty state.
17. Open decisions: which page is "main workflow page" (board `/workflows/:id` vs stage page vs list); how many notes; include ProfileNotes and prior-stage notes?; semantics of `isPrivate` (author-only? internal-only vs agency?).

### TW-016 — Workflow Stage Transition

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 73-120, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-016, as stated by the product owner):** Allow authorized users to complete a workflow stage and move the candidate to the next stage directly from the main workflow page when approval is not required. Preserve all mandatory transition conditions.


**Status: PARTIALLY_IMPLEMENTED + CONFIRMED_BUG (transition conditions are bypassable / inconsistent)** [V]

2. Existing logic — endpoints
- `POST /workflows/assignments/:assignmentId/advance` → `advanceToStage` (`pipeline.controller.ts:288-294`, `pipeline.service.ts:1289-1469`). Roles `WRITE_ROLES` (System Admin, HR Manager, Recruiter) OR `workflow:create`.
- `PATCH /workflows/progress/:progressId` → `updateProgress` (`controller:296-302`, `service:1471-1535`) — sets any status.
- `POST /workflows/progress/:progressId/approve` → `submitApproval` (`controller:338-344`, `service:1610-1648`).
- Employee (legacy) approvals: `POST /workflows/employee/:employeeId/stages/:stageId/approve` → `approveEmployeeStage` (`service:1122-1140`) writes `EmployeeStageApproval`; employee advance is disabled (`setEmployeeCurrentStage` throws, `:1142-1149`; `assignEmployee` throws, `:1039-1048`). Legacy `/workflow/employees/:id/current-stage` (`workflow.service.ts:183-216`) completes all IN_PROGRESS `EmployeeStage` rows with **no conditions**.

Server-side conditions enforced in `advanceToStage` [V]:
- Tenant parent gate `findCandidateAssignmentForMutationOrFail` (`:1291`) — no-op in pilot-off.
- Target stage must belong to the workflow (`:1308-1309`).
- Rule 1 approval gate (`:1330-1356`): if source stage has ≥1 APPROVER/REVIEWER, require `ALL` approvers or `minApprovals` distinct APPROVED decisions.
- Rule 2 responsibility gate (`:1361-1371`): when `responsibleAny=false` and responsibles exist, actor must be RESPONSIBLE.
- Duplicate active stage → 409 (`:1380-1384`).
- **NOT enforced:** required documents (`WorkflowStageRequiredDoc`) — `advanceToStage` never loads `requiredDocs`; doc status is only computed for display in `getWorkflowStageDetails:1716-1786`. No stage-order rule (can jump forward/backward to any stage). `isActive` of target stage not checked.

Confirmed defects:
- **D16-1 Approval bypass via `updateProgress`.** `updateProgress` (`:1471-1491`) accepts any `status` (DTO `create-pipeline.dto.ts:37-42` is `@IsString()`), with no approval/responsible/doc check. Setting the current progress to `COMPLETED` then calling `advance` skips all gates because the gate block runs only `if (sourceProgress)` (`:1315-1318`) and `sourceProgress` is found only among `IN_PROGRESS|ACTIVE` rows. If the stage `isFinal`, `updateProgress` also completes the whole assignment (`:1486-1491`) without approvals.
- **D16-2 Approver/requiresApproval deadlock.** Rule 1 triggers on `srcApprovers.length > 0` regardless of `requiresApproval` (`:1330`), but `submitApproval` rejects when `!requiresApproval` (`:1618` `WORKFLOW.APPROVAL_NOT_REQUIRED`). The settings UI lets admins set approvers independently of the checkbox (`WorkflowSettingsPage.tsx:294` sends `approverUserIds`; `:470`, `:943` separate `requiresApproval` checkbox). Result: a stage with approvers and `requiresApproval=false` can never be advanced legitimately. Conversely Rule 2 uses `srcApprovers.length > 0 && srcStage.requiresApproval` (`:1361`) — inconsistent definitions.
- **D16-3 Required docs not enforced** (see above).
- **D16-4 Non-atomic transition.** Source progress is set COMPLETED (`:1374-1377`) before the duplicate-target check (`:1380-1384`) and the target create (`:1388-1399`); no `$transaction`. A 409 or failure leaves the candidate with no active stage.
- **D16-5 `submitApproval` open when stage has no approvers**: `approvers.length > 0 && ...` (`:1624`) means any WRITE role can approve when no approver list exists.
- D16-6 `approveEmployeeStage` has no approver-role check and no tenant gate (`:1122-1140`).

3. Frontend: main board has a dead `AdvanceModal` (`WorkflowBoardPage.tsx:78-123`, never opened). Stage details page offers Approve/Reject only (`WorkflowStageDetailsPage.tsx:30-120`, `:760-770`), no "complete & move next". Advancing is only possible from the profile pages (`CandidateProfile.tsx:329-341`, `ApplicantProfile.tsx:~336-348` call `workflowApi.advanceToStage`). Incidental bug: `WorkflowStageDetailsPage.tsx:167` calls `workflowApi.toggleFlag(progressId, !flagged, reason)` but the client signature is `toggleFlag(progressId, { flagged, reason })` (`api.ts:1777-1778`) → body becomes a bare boolean; flagging from this page is broken [V code; runtime effect A].
4. Backend files: `pipeline.service.ts`, `pipeline.controller.ts`, `dto/create-pipeline.dto.ts`.
5. DB: `WorkflowStage.requiresApproval/responsibleAny/minApprovals/approvalMode/isFinal` (`schema.prisma:1510-1553`), `WorkflowStageUser.role` (`:1555-1565`), `WorkflowStageRequiredDoc` (`:1568-1579`), `CandidateStageProgress`, `CandidateStageApproval`, `EmployeeStageApproval` (`:1703-1717`).
6. Permissions: WRITE_ROLES for advance/progress/approve; RolesGuard OR-semantics means any user holding `workflow:create` passes even if role not listed [V].
7. Tests/scripts: `backend/scripts/saas/phase2/pipeline-mutation-isolation.ts` (tenant only, DB). No unit tests for gates.
8. Gaps: no "complete and move to next stage" action on main page; doc requirement unenforced; bypass via progress PATCH; deadlock; non-atomic.
9. Root cause: gates implemented only inside `advanceToStage`; `updateProgress` predates the gates; two different predicates for "stage requires approval".
10. Minimal implementation:
   - Extract `assertCanLeaveStage(progress, actorId)` from `:1318-1371`, add required-doc check (reuse the doc query in `getWorkflowStageDetails:1716-1748`; rule: every `isRequired` doc type has ≥1 VERIFIED (or non-rejected — decision) document for the candidate), and normalise "requires approval" to one predicate (`requiresApproval && approvers.length>0`, or treat approvers as implying approval — decision).
   - Add `POST /workflows/progress/:progressId/complete-and-advance` (or `advance` with `stageId` optional → next active stage by `order`) that calls the shared guard, refuses when approval required and not satisfied, runs source-complete + target-create in one `prisma.$transaction`.
   - Make `updateProgress` call the same guard for `COMPLETED` (and restrict to allowed statuses via `@IsIn`).
   - Frontend: wire a "Complete stage → next" button on the main workflow page/stage panel shown only when the candidate's stage does not require approval (or approvals satisfied), hiding it otherwise; reuse `workflowApi.advanceToStage`.
11. Migration: No.
12. Security: closing D16-1 removes an approval bypass; guard must also run the TW-024 tenant gate (pilot-off currently none).
13. Regression: existing profile-page advance (free stage jumps, backward moves) may be relied upon; required-doc enforcement could block in-flight candidates → feature-flag or per-stage toggle.
14. Depends on TW-024 (tenant gates), TW-015 (same page).
15. Acceptance: authorized user can complete a non-approval stage from the main page and candidate lands IN_PROGRESS in next stage; approval-required stage shows no direct action until approvals met; missing required docs → 4xx with list; `PATCH progress COMPLETED` cannot bypass; failure leaves state unchanged; audit row `STAGE_ADVANCE` written; notifications as today.
16. Tests: unit tests for guard matrix (no approvers / ANY / ALL / minApprovals / responsibleAny / required docs present/missing/rejected), bypass regression (`updateProgress` COMPLETED blocked), transaction rollback on conflict, deadlock config, RBAC (Read Only 403), tenant B assignment → 404.
17. Decisions: Is required-doc completeness "uploaded" or "verified"? May users skip/move backwards? Is "approval not required" defined by the flag or by having approvers? Who may complete (responsible only vs any WRITE role)? Should employees (legacy EmployeeStage) be in scope?

### TW-017 — Centralized Profile Notes

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 121-153, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-017, as stated by the product owner):** Make notes created in any workflow stage visible in the candidate's profile notes and the relevant workflow stage.


**Status: PARTIALLY_IMPLEMENTED (two disjoint note stores; no linkage)** [V]

2. Existing logic
- Stage notes: `CandidateStageNote { progressId, content, isPrivate, authorId, createdAt, updatedAt, deletedAt }` (`schema.prisma:1662-1677`) — **no tenantId, no candidateId, no stageId** (derived via `progress.stageId` / `progress.assignment.candidateId`). Create `pipeline.service.ts:1538-1545`; soft-delete `:1547-1552`; no edit endpoint.
- Profile notes: `ProfileNote { ownerType EMPLOYEE|APPLICANT|CANDIDATE, ownerId, text, category, priority, status, tenantId, createdById, updatedById, createdAt, updatedAt, deletedAt }` (`schema.prisma:2637-2694`); service `profile-notes.service.ts:127-231`; controller `profile-notes.controller.ts:17-72`. No source-stage fields.
- Other note-ish fields: `Applicant.notes`/`Employee.notes` free text (copied on conversion, `applicants.service.ts:1595`), `CandidateWorkflowAssignment.notes`, `CandidateStageApproval.notes`, `EmployeeStageApproval.notes`, `Visa.notes`.
- Profile notes UI lists only `ProfileNote` (`ProfileNotesList.tsx:87`). Stage notes are never shown in profile (see TW-015 §3).
- **Owner-type split**: `ApplicantProfile.tsx:1788` uses `ownerType="APPLICANT"` while `CandidateProfile.tsx:1791` uses `ownerType="CANDIDATE"` for the same Applicant row; `ApplicantProfile` also renders CANDIDATE-tier records (`:592`, `:621`) and the stage-details "profile" link points to `/dashboard/applicants/:id` (`pipeline.service.ts:1844`). The same person therefore has two disjoint ProfileNote sets depending on which route was used [V].
3. Frontend: `ProfileNotesList.tsx`, `CandidateProfile.tsx`, `ApplicantProfile.tsx`, `EmployeeProfile.tsx:1064`, `WorkflowStageDetailsPage.tsx`.
4. Backend: `profile-notes/*`, `pipeline/*`.
5. DB: as above.
6. Permissions: **ProfileNotes controller has no `@Roles`/`@RequirePermission`** (`profile-notes.controller.ts:17`) → any authenticated user incl. Read Only and agency users can list/create/update/delete/attach notes for any profile in their tenant (or any profile whose tenantId is null) [V]. No author check on update/delete (`:156-190`). Tenant check `assertCanReachEntity` (`:119-125`) passes when either side's tenantId is null; bypass only for `agencyIsSystem`. No audit logging in ProfileNotesService. Stage notes: `addNote`/`deleteNote` have no tenant gate and no author check (`pipeline.service.ts:1538-1552`).
7. Tests: none.
8. Gaps: stage notes not visible in profile; profile notes not visible in stage; APPLICANT vs CANDIDATE split; no source-stage metadata; inconsistent privacy model.
9. Root cause: notes features developed independently (pipeline vs profile notes); ownerType chosen per page instead of per person.
10. Minimal implementation (preferred, Option A — single store):
   - Migration: `ALTER TABLE profile_notes ADD COLUMN "sourceWorkflowId" text NULL, "sourceStageId" text NULL, "sourceProgressId" text NULL, "isPrivate" boolean NOT NULL DEFAULT false` + index on `sourceProgressId`.
   - `POST /workflows/progress/:id/notes` writes a `ProfileNote` (ownerType CANDIDATE, ownerId = assignment.candidateId, category RECRUITMENT, tenantId from assignment/candidate, source* fields) — via `ProfileNotesService.create` to reuse tenant checks. Stage views query ProfileNote by `sourceProgressId`/`sourceStageId`; profile view lists all.
   - Backfill existing `candidate_stage_notes` into `profile_notes` (idempotent, keep createdAt/authorId) or read-union until backfilled.
   - Normalise APPLICANT/CANDIDATE: treat both as one person key in `listByOwner` (`ownerType: { in: ['APPLICANT','CANDIDATE'] }`) — no migration needed.
   - Option B (no migration, interim): profile notes tab additionally fetches `getCandidateAssignments(...).stageProgress[].notes` and renders them read-only with stage label.
11. Migration: Yes for Option A (additive, nullable); No for Option B.
12. Security: add RBAC to `/profile-notes` (e.g. `applicants:read/update`, `employees:read/update`), author-or-admin for edit/delete, honour isPrivate; agency users scoped to their agency's profiles; tenant gate on stage notes.
13. Regression: existing stage note IDs used by `DELETE /workflows/notes/:id`; frontend reading `recentNotes` shape; backfill duplicates if re-run without idempotency key.
14. Depends on TW-018 (owner key across lifecycle), TW-015, TW-024, TW-019 (reminders attach to the unified note).
15. Acceptance: note added in stage X appears in candidate profile notes tab with stage label, and in stage X view; note added in profile (optionally tagged to a stage) appears in that stage; same set visible at `/applicants/:id` and `/candidates/:id`; private notes per policy; cross-tenant never.
16. Tests: service tests for create-from-stage → ProfileNote with source fields; list by owner unions APPLICANT/CANDIDATE; RBAC (Read Only cannot create), author-only delete; backfill idempotency script check; tenant isolation.
17. Decisions: single store vs federated view; stage-tagging of profile-created notes; who can see private notes; edit window/rights; should approval notes/assignment notes surface as notes?

### TW-018 — Notes Preservation

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 154-189, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-018, as stated by the product owner):** Preserve notes, authors, timestamps, source stages, history, and applicable access permissions during profile conversion throughout the recruitment lifecycle.


**Status: CONFIRMED_BUG** [V]

2. Existing logic
- Candidate→Employee: `applicants.service.ts:1497-1721 convertToEmployee`. Re-links `Document` (`:1655-1658`), `FinancialRecord` (`:1664-1671`), `ApplicantFinancialProfile` (`:1677-1680`); copies `Applicant.notes` free text (`:1595`); soft-deletes the applicant with `convertedToEmployeeId` (`:1683-1690`). **No handling of `ProfileNote`, `CandidateStageNote`, `CandidateWorkflowAssignment`, `Visa`** [V].
  - `EmployeeProfile.tsx:1064` lists `ownerType=EMPLOYEE, ownerId=<employee.id>` → all candidate/applicant ProfileNotes become invisible after conversion (they remain in DB under the soft-deleted applicant id).
  - Stage notes remain attached to the candidate's `CandidateWorkflowAssignment`, which is **not** completed/withdrawn on conversion (stays `ACTIVE` on a soft-deleted applicant); no employee-side view exists.
  - Whole conversion is not wrapped in a transaction (multiple independent writes `:1574-1690`) [V].
- Lead→Candidate: `convertLeadToCandidate` (`:964-1069`) keeps the same row id but UI owner type flips APPLICANT→CANDIDATE between pages (TW-017 §2) → lead notes visible only at `/applicants/:id`, not at `/candidates/:id` [V].
- Assignment "Disconnect": `removeCandidateAssignment` (`pipeline.service.ts:1028-1035`) **hard-deletes** the assignment; `CandidateStageProgress.assignment` and `CandidateStageNote.progress` are `onDelete: Cascade` (`schema.prisma:1633`, `:1674`) → all stage notes, approvals and progress history are destroyed. Triggered from `CandidateProfile.tsx:313-327`. Admin reassignment instead WITHDRAWs (keeps history, `:719-731`) — inconsistent [V].
- History: ProfileNote update overwrites `text` (keeps only last `updatedById/updatedAt`, `profile-notes.service.ts:156-175`); no revision table, no audit log writes [V].
- `SAAS_PHASE232_APPLICANTS_CONVERT_TO_EMPLOYEE_AUDIT.md` contains no mention of notes (grep "note" → 0 hits) — consistent with the code: notes were never in scope of that phase [V].
3. Frontend: `EmployeeProfile.tsx`, `CandidateProfile.tsx`, `ApplicantProfile.tsx`, `ProfileNotesList.tsx`.
4. Backend: `applicants/applicants.service.ts`, `profile-notes/profile-notes.service.ts`, `pipeline/pipeline.service.ts`; `finance.service.ts:210-269, 1132-1134` shows an existing read-side pattern using `convertedToEmployeeId` that can be copied.
5. DB: `ProfileNote`, `ProfileNoteAttachment`, `CandidateStageNote`, `CandidateWorkflowAssignment`, `Applicant.convertedToEmployeeId`.
6. Permissions/tenant: re-link must be tenant-narrowed like documents (`...tWhere`, `:1653`) and keep `ProfileNote.tenantId`.
7. Tests/scripts: `backend/scripts/saas/phase2/applicants-conversion-isolation.ts`, `applicants-conversion-equivalence.ts` (DB harness), `scripts/candidate-conversion-check.mjs` (static; no notes checks — grep "note" 0 hits).
8. Gaps: notes not re-linked; owner-type split; assignment not closed at conversion; hard delete on disconnect; no note history; non-transactional conversion.
9. Root cause: ProfileNote is polymorphic (`ownerType/ownerId`) without a stable person key; conversion code enumerates only documents/finance.
10. Minimal implementation:
   - In `convertToEmployee`, inside a `$transaction`, re-link notes **preserving timestamps**: `$executeRaw UPDATE profile_notes SET "ownerType"='EMPLOYEE', "ownerId"=$emp WHERE "ownerId"=$app AND "ownerType" IN ('APPLICANT','CANDIDATE') AND "deletedAt" IS NULL [AND tenant predicate]` (Prisma `updateMany` would bump `@updatedAt`). Alternatively (no data move, zero-risk): in `listByOwner('EMPLOYEE', id)` also include notes whose owner is the applicant with `convertedToEmployeeId = id`, returning `originOwnerType` — mirrors finance pattern.
   - Mark active `CandidateWorkflowAssignment` as `COMPLETED` (not delete) on conversion and expose stage notes read-only on employee profile (or via TW-017 unification).
   - Change `removeCandidateAssignment` to soft-withdraw (`status: WITHDRAWN`) like reassignment.
   - History: add `profile_note_revisions` (noteId, text/category/priority/status snapshot, editedById, editedAt) or write `TenantAuditLogService` entries on update/delete.
   - Lead→Candidate: unify APPLICANT/CANDIDATE owner key (TW-017).
11. Migration: Not required for re-link (data UPDATE only) or read-union; Yes for revision history table; optional `originOwnerType/originOwnerId` columns.
12. Security: re-link must not move foreign-tenant rows (tenant predicate); permissions on employee notes may differ from candidate notes (HR vs Recruiter) — decision.
13. Regression: employee notes count changes; existing EMPLOYEE notes interleave with imported ones; bulk conversion path (`applicants.service.ts:1236-1290`) must get the same behaviour (it calls `convertToEmployee`, so yes).
14. Depends on TW-017 (unified store/owner key), TW-020 (appointments must be re-linked too), TW-019 (reminders follow notes).
15. Acceptance: after Lead→Candidate→Employee every note (text, author, createdAt, updatedBy/updatedAt, attachments, source stage, privacy) is visible on the employee profile, ordered by original createdAt, labelled with origin lifecycle; nothing deleted; disconnect workflow keeps notes; conversion is atomic.
16. Tests: conversion test asserting notes count/author/createdAt unchanged and visible via EMPLOYEE owner; bulk-convert same; tenant-narrowing test (foreign note with same ownerId not moved); disconnect → assignment WITHDRAWN, notes intact; static check in `candidate-conversion-check.mjs` that conversion touches profile notes.
17. Decisions: move vs federate; who can see pre-hire notes on the employee (e.g. medical/legal categories); employee → other lifecycle conversions (rehire, delete/restore via recycle bin) in scope?

### TW-019 — Note Reminders

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 190-212, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-019, as stated by the product owner):** Support reminders associated with notes, including scheduling, assignment, completion, and cancellation. Reuse the existing notification infrastructure.


**Status: NEW_FEATURE_REQUIRED** [V — no reminder model/endpoint exists]

2. Existing: no `Reminder` model; grep of `schema.prisma` for reminder/remindAt/dueAt → none (only `ComplianceAlert.dueDate`, `Visa.appointmentDate`). "Reminders" in code are notification events (birthday, document expiry tiers, contract expiry, `PIPELINE_DEADLINE_NEAR`).
Reusable infrastructure [V]:
- `NotificationsService.notifyUsers(userIds, eventKey, title, message, relatedEntity, relatedEntityId, i18n, priority)` (`notifications.service.ts:1662-1717`) — tenant narrowing, permission gate, preferences matrix, in-app dedup, email queue.
- Event registry `notifications/notification-events.ts` (`NOTIF_EVENTS`, catalog entries with category/type, e.g. Pipeline `:56-62`, `:232-258`).
- Scheduling: `@nestjs/schedule` `@Cron` pattern with dedupe (`birthday-notification.cron.ts:45-66`); configurable cron (`document-digest.cron.ts:107-239`); 6-hour checker (`notifications-scheduler.service.ts:25-80`) with tenant-aware path; deadline scan with SQL dedupe (`notifications.service.ts:2012-2112`).
3/4/5. New: model `NoteReminder` (id, tenantId, noteId → ProfileNote, assigneeUserId, dueAt, status PENDING|COMPLETED|CANCELLED, notifiedAt, createdById, completedById/At, cancelledById/At, createdAt/updatedAt); endpoints under `/profile-notes/:id/reminders` (create/list/complete/cancel) + `/reminders/mine`; cron every N minutes selecting `status=PENDING AND dueAt<=now AND notifiedAt IS NULL` → `notifyUsers([assignee], NOTE_REMINDER_DUE, …, 'PROFILE_NOTE', noteId)` and set `notifiedAt`. New event key + i18n keys (checked by `scripts/i18n-check-*.mjs`). Frontend: reminder controls in `ProfileNotesList.tsx`; notification bell already exists.
6. Permissions: assignee must be a user in the note's tenant (notifyUsers already filters by `agency.tenantId` when tenant-aware; explicit check required in pilot-off); only creator/assignee/admin complete or cancel.
7. Tests: none.
10. Minimal implementation as above; reuse ProfileNotesService tenant checks; dedupe via `notifiedAt`.
11. Migration: Yes (new table).
12. Security: cross-tenant assignee injection; reminder text in notification must respect note privacy.
13. Regression: low (additive); cron load.
14. Depends on TW-017 (which note entity), TW-018 (reminders must follow note re-link; reference noteId so they follow automatically), TW-020 (appointment reminders could reuse).
15. Acceptance: create reminder (date/time, assignee) on a note; assignee gets in-app (+email per prefs) at due time exactly once; complete/cancel stops it; list of my reminders; visible on note; tenant-isolated.
16. Tests: unit tests for state machine; cron picks due only once; cancelled not sent; cross-tenant assignee rejected; RBAC.
17. Decisions: recurrence? multiple assignees? time zone (birthday cron uses Europe/Bratislava)? email vs in-app only? overdue escalation?

### TW-020 — Candidate Appointments

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 213-231, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-020, as stated by the product owner):** Support appointment management for candidates, including visa appointments, police appointments, medical appointments, and other configurable appointment types.


**Status: NEW_FEATURE_REQUIRED** (only a visa-specific appointment date exists) [V]

2. Existing: `Visa.appointmentDate` + `VisaStatus.APPOINTMENT_SCHEDULED` (`schema.prisma:74-82`, `:908-929`), CRUD at `/workflow/visas` (`workflow.controller.ts:125-150`, `workflow.service.ts:361-421`), page `src/app/pages/workflow/VisaTracking.tsx` (legacy route, not in sidebar). No police/medical/other appointment, no appointment type configuration, no calendar/event model.
3/4/5. New: `AppointmentType` (id, tenantId NULL = system default seeded VISA/POLICE/MEDICAL/OTHER, name, translations, isActive, order) and `CandidateAppointment` (id, tenantId, entityType APPLICANT|EMPLOYEE, entityId, typeId, scheduledAt, endAt?, location, status SCHEDULED|COMPLETED|CANCELLED|NO_SHOW, notes, createdById, updatedById, timestamps, deletedAt). Module `appointments` with tenant-scoped CRUD following `activeTenantWhere` + SUPER override pattern; UI tab on candidate profile and (optional) column on workflow stage page.
6. Permissions: new permissions `appointments:read/create/update/delete` (rbac-check script expects decorators: `scripts/rbac-check.mjs`, `scripts/apply-permission-decorators.mjs`); tenant gate on entity.
7. Tests: none.
10. Minimal: as above; reuse TW-019 reminders for appointment reminders; add appointment re-link in `convertToEmployee` (same pattern as documents `:1655-1658`).
11. Migration: Yes (2 tables + seed of system types).
12. Security: medical/police appointment data is sensitive (special-category data) → restrict visibility; tenant isolation; types: system rows (tenantId NULL) must be read-only to tenants (same Strategy A as workflows, see TW-024).
13. Regression: Visa appointment duplication — decide whether Visa.appointmentDate is migrated or kept.
14. Depends on TW-018 (preserve on conversion), TW-019 (reminders), TW-024 (global vs tenant config pattern).
15. Acceptance: tenant admin configures types (adds "Driving test"), recruiter schedules/reschedules/cancels appointment for a candidate, list/filter by date/type/status, visible after conversion, tenant-isolated.
16. Tests: CRUD + RBAC + tenant isolation + conversion re-link + system type immutability.
17. Decisions: calendar view needed? link to workflow stage (e.g. "Medical" stage auto-requires appointment)? employees too? ICS/email invites? relation to existing Visa record?

### TW-021 — Weekend Notification Restrictions

> **Phase 5 (2026-12-05):** VERIFIED for the approved scope, migration validated locally only (Part A, Phase 5 status update; `56` §2–§3, `54` §6). The audit record below is the Phase 0 baseline and is kept unchanged.

> Source: Phase 0 audit notes `A5-notifications.md` lines 88-154, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-021, as stated by the product owner):** Prevent applicable notifications from being delivered on Saturdays and Sundays. Investigate existing scheduling behavior, time zones, deferred delivery, and necessary exceptions for transactional or security-related notifications before implementation.


1. **Status: NEW_FEATURE_REQUIRED** (plus BUSINESS_CLARIFICATION_REQUIRED on scope/TZ). No weekend/holiday/quiet-hours logic anywhere in `backend/src/notifications`, `compliance`, `email` (grep `weekend|Saturday|Sunday|getDay|isWeekend|businessDay` → only attendance module). [V]

2. **Existing business logic** [V]
   - Scan interval: boot-relative 6h `setInterval` (`notifications-scheduler.service.ts:61-72`) — fires on Saturday/Sunday, at arbitrary hours, and on every deploy/restart.
   - Digest: `${m} ${h} * * *` in configurable IANA TZ (`document-digest.cron.ts:201-217`) — daily including weekends.
   - Birthday: `0 9 * * *` Europe/Bratislava — daily including weekends.
   - Compliance cron: `0 */6 * * *` process TZ — daily (and off by flag in prod).
   - Outbox worker: drains every 60s, 24/7, no scheduled-send column.
   - Event-driven notifications: immediate.
   - Transactional/security mails: separate direct path (good: naturally exempt if the restriction is implemented at outbox/scheduler level).

3. **Time zones** [V]
   - Hard-coded/env `Europe/Bratislava` in three places (digest default, birthday, contract status); process TZ for compliance cron and for all `new Date()` arithmetic (expiry day counts use UTC ms math, `Math.ceil(.../msPerDay)`).
   - No tenant timezone field (`Tenant` model L2469-2485 has `region` default `"eu"` but no TZ). `User.timeZone` exists (default "UTC") but unused by notifications.
   - Server TZ: Dockerfile sets no `TZ` → container default UTC [A].

4. **Deferred delivery** [V]: Outbox has **no** `notBefore`/`scheduledFor` column; claim query orders by `createdAt` only. In-app rows have no visibility/deliver-after column (`notifications.createdAt` only). Therefore "defer to Monday" requires a schema addition (raw-SQL `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` via `healAdditiveDrift` is the established pattern for the outbox).

5. **Frontend files**: `src/app/pages/notifications/NotificationSettings.tsx` (digest schedule card L210-275, matrix L280+); `src/app/services/api.ts:1051-1078` (digest admin API). Nothing for weekend rules. [V]

6. **Backend files**: `notifications-scheduler.service.ts`, `document-digest.cron.ts`, `birthday-notification.cron.ts`, `notification-email-worker.service.ts`, `notifications.service.ts` (`enqueueEmail` L860, fanout helpers L1522-1769), `notification-events.ts` (registry), `prisma/prisma.service.ts` (outbox DDL), `compliance/compliance.cron.ts`.

7. **DB models**: `notifications`, `notification_email_outbox` (raw), `system_settings`, `notification_preferences`, `roles.notificationDefaults`, `tenants`.

8. **Permissions & tenant controls**: setting must be per tenant (requirement is multi-tenant); today only global `SystemSetting` or `Tenant.branding` JSON overlay exist. Admin endpoints gate on `@Roles('System Admin')` which tenant admins also satisfy (AD-7).

9. **Existing tests/check scripts**: none cover time-of-day/day-of-week. Relevant harnesses: `scripts/saas/phase2/notifications-scheduler-harness.ts` (dispatch path), `scripts/notifications/document-digest-harness.ts` (stubbed, no DB; drives `runOnce`), `scripts/saas/phase2/compliance-cron-framework.ts` (source-level meta-assertions on cron file — **would need updating** if cron expression/guard changes). No Jest `*.spec.ts` under notifications. [V]

10. **Verified gaps**: (a) no weekend predicate; (b) no TZ per tenant; (c) no deferred-send column; (d) no event classification flag for "exempt"; (e) scan scheduler not wall-clock aligned so it cannot be "Mon–Fri at 08:00" without changing mechanism; (f) in-app rows have no deferral concept.

11. **Root cause**: feature never specified; schedulers built as daily/interval jobs.

12. **Proposed MINIMAL implementation (reuse existing infra)**
    - Registry: add `weekendPolicy?: 'SUPPRESS' | 'DEFER' | 'ALLOW'` (or boolean `transactional`) to `NotifEventMeta` in `notification-events.ts`; default for operational events per business decision; SYSTEM_MAINTENANCE / SYSTEM_AUDIT_ALERT likely `ALLOW`. Transactional auth emails need no change (they never enter the outbox) — add a comment + test asserting they stay off the outbox.
    - Helper `isWeekendIn(tz, now)` in a new small util (e.g. `src/notifications/weekend-policy.ts`) using `Intl.DateTimeFormat(..., {weekday:'short', timeZone})` — same technique as `birthday-notification.cron.ts:178-187`.
    - TZ source: tenant setting (new) → fallback `DOCUMENT_DIGEST_TZ`/`Europe/Bratislava`. Minimal storage: a `SystemSetting` key `notifications.weekendPolicy` (global) for v1, or per-tenant JSON (see 17).
    - **Digest**: simplest — change cron to `${m} ${h} * * 1-5` when the policy is on (still one global job; `reschedule()` L199). Monday digest is a live scan so nothing is lost.
    - **Birthday**: on weekend tick, skip; on Monday also cover Sat/Sun target days (lookahead set {+7,+8,+9}) so reminders are not lost; dedup key already per-year.
    - **6h scans** (doc/contract/pipeline): gate `runAllChecks` per event: on weekend skip emit (the probes re-evaluate on Monday; tiers are "smallest unfired" so catch-up works) — but only after AD-1 is fixed, otherwise Monday catch-up = duplicates as today.
    - **Outbox**: add `"notBefore" TIMESTAMP(3)` (raw DDL in `healAdditiveDrift`, index `(status, notBefore)`), set in `enqueueEmail` to next Monday 00:00/08:00 tenant-TZ when policy = DEFER; claim query adds `AND ("notBefore" IS NULL OR "notBefore" <= NOW())`. Worker re-checks preference at dispatch already (L156) → late opt-outs still honored.
    - **In-app event-driven**: business decision — in-app bell is pull-based; recommend ALLOW in-app, restrict email only [A].
    - Admin UI: add a toggle (+TZ) card to `NotificationSettings.tsx` next to the digest card.

13. **DB migration needed?** Yes if DEFER is required (outbox `notBefore` column — raw SQL via `healAdditiveDrift`, consistent with existing outbox lifecycle). Per-tenant settings need either a new `tenant_settings` table / `Tenant.settings Json` column or a SystemSetting key namespace (`tenant:<id>:notifications.weekend`). SUPPRESS-only for crons can be done with no migration.

14. **Security implications**: must never defer/suppress password reset, 2FA, account-locked, activation, password-changed (time-boxed tokens; 2FA codes expire). Today they are safe because they bypass the outbox — the risk is a future refactor routing them through the outbox; add a guard test. SYSTEM_AUDIT_ALERT (security-relevant) should be exempt [A]. Tenant admins must not be able to change other tenants' policy (AD-7).

15. **Regression risks**: digest harness expectations; compliance cron meta-assertions (`compliance-cron-framework.ts`); Monday burst (backlog of deferred emails + catch-up tiers) — 50/tick batch means 60s × N drain; AD-1 duplicates amplified by catch-up; DST edges in tenant TZ; boot-time scan on a weekend deploy.

16. **Dependencies**: AD-1 fix (dedup) before any catch-up logic; AD-2 (sendMail always resolves) if relying on worker retries; tenant settings storage decision (shared with TW-022); event classification (shared with TW-023).

17. **Acceptance criteria**
    - With policy ON and tenant TZ T, no operational email is dispatched and no scheduled in-app reminder is created when local day in T is Sat/Sun.
    - Deferred emails are sent on Monday (configurable hour) exactly once.
    - Password reset / 2FA / account lock / activation / password-changed emails are delivered on weekends unchanged.
    - Birthday/expiry reminders whose trigger date falls on a weekend are delivered on the following Monday (or per decision), not lost and not duplicated.
    - Policy is per tenant; tenant A's setting does not affect tenant B.
    - Policy OFF ⇒ byte-identical behaviour to today.

18. **Required automated tests**: unit `isWeekendIn` across TZs and DST boundaries (e.g. Sun 23:30 UTC = Mon in Europe/Bratislava); worker claim respects `notBefore`; enqueue sets `notBefore` only for DEFER events; transactional email path untouched (spy on `EmailService` + assert no outbox insert); digest cron expression contains `1-5` when on; birthday Monday catch-up covers Sat/Sun; tenant isolation of policy; harness extension of `document-digest-harness.ts`.

19. **Open business decisions**: Which events are "applicable" (operational only? event-driven too? in-app too or only email)? Suppress vs defer? Which TZ (tenant, recipient `User.timeZone`, or fixed Europe/Bratislava)? Public holidays in scope? Monday send hour? Are SYSTEM_MAINTENANCE / SYSTEM_AUDIT_ALERT / FINANCIAL_HIGH_BALANCE exempt? Per-tenant or platform-wide toggle? Who may change it (tenant System Admin vs platform SUPER)?

### TW-022 — Expiry Notification Periods

> **Phase 5 (2026-12-05):** VERIFIED for the approved scope, migration validated locally only (Part A, Phase 5 status update; `56` §4, `54` §5). The audit record below is the Phase 0 baseline and is kept unchanged.

> Source: Phase 0 audit notes `A5-notifications.md` lines 155-212, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-022, as stated by the product owner):** Allow authorized administrators to configure document-expiry notification intervals. Investigate existing notification settings before designing new configuration models.


1. **Status: PARTIALLY_IMPLEMENTED** — a *single* per-document-type lead time (`DocumentType.renewalPeriodDays`) is admin-configurable and honored by compliance alerts and upload-time emission; the multi-interval reminder scan uses **hard-coded** tiers and ignores it. Plus BUSINESS_CLARIFICATION_REQUIRED (global vs per-tenant vs per-type). [V]

2. **Existing business logic — where intervals live** [V]
   | Path | Interval source | Location |
   |---|---|---|
   | Scheduled reminder scan (in-app) | hard-coded `DOC_EXPIRY_TIERS = [60, 30, 14, 7]` | `notifications.service.ts:1793`, horizon `:1882`, loop `:1949` |
   | Daily digest "expiring soon" window | hard-coded `EXPIRING_WINDOW_DAYS = 60` | `document-digest.cron.ts:63`, `:246` |
   | Compliance alert generation | `DocumentType.renewalPeriodDays ?? 30` (per type, single threshold); severity 7/14 hard-coded | `compliance.service.ts:245-284` |
   | Upload-time alert + notification | `renewalPeriodDays ?? 30` | `documents.service.ts:908-912` |
   | Compliance dashboard tiles | hard-coded 30/7 | `compliance.service.ts:60-81` |
   | `getExpiringDocuments(days=30)` | query param | `compliance.service.ts:217` |
   | Registry description text | "Tiered reminders 60/30/14/7" | `notification-events.ts` DOCUMENT_EXPIRING_SOON entry |
   | Contracts (not documents) | hard-coded `[30,14,7]` | `notifications.service.ts:2150` |
   | Vehicles | per-user `NotificationPreference.complianceDaysBefore` | `notifications.service.ts:966` |
   | `NotificationRule.daysBeforeExpiry` | stored, **never read** | `schema.prisma:1055`, `settings.service.ts:791-830` |

3. **Frontend files**: `src/app/pages/settings/DocumentTypeEdit.tsx:65-93`, `DocumentTypeNew.tsx:72-73`, `DocumentTypeView.tsx:124-150` (single "expiryWarningDays"); `src/app/pages/settings/NotificationRules.tsx` (redirect stub); `src/app/pages/notifications/NotificationSettings.tsx` (matrix + digest card; natural home for tier editor); `src/app/services/api.ts:1299-1305` (unused notification-rules client).

4. **Backend files**: `notifications.service.ts` (`DOC_EXPIRY_TIERS`, `checkDocumentExpiry`, `wasExpiryTierNotified`), `document-digest.cron.ts`, `compliance.service.ts`, `documents.service.ts`, `settings.controller.ts/settings.service.ts` (document types, notification-rules, SystemSetting batch update), `notifications-admin.controller.ts` (pattern for admin endpoints).

5. **DB models**: `DocumentType` (global), `SystemSetting` (global), `NotificationRule` (global, unused), `Tenant.branding` (per-tenant JSON precedent), `notifications.params.tierDays` (dedup key).

6. **Permissions & tenant controls** [V]: document-type edits = `System Admin | HR Manager | settings:update` (OR) on a **global** table → a tenant's HR Manager changing `renewalPeriodDays` changes behaviour for every tenant. Notification admin endpoints = `System Admin` role name only. No tenant-scoped settings service exists.

7. **Existing tests**: none exercise tiers or `renewalPeriodDays`. `notifications-internal-scan-dedup.ts` covers vehicle checks only (cases 2-5), not `checkDocumentExpiry`. `document-digest-harness.ts` uses the 60-day window implicitly.

8. **Verified gaps**: tiers hard-coded; three inconsistent windows (AD-6); no tenant-level storage; `NotificationRule` dead; tier dedup broken (AD-1) so changing tiers today would not change user-visible frequency (every 6h anyway); `trackExpiry` ignored (AD-5).

9. **Root cause**: incremental feature stages each introduced their own constant; settings model (`NotificationRule`) was built without engine wiring.

10. **Proposed MINIMAL implementation**
    - Storage (pick one, see 17): (a) **global** `SystemSetting` key `notifications.documentExpiryTiers` = JSON `[90,60,30,7]` (zero migration; same pattern as `system.documentDigestSchedule`, `document-digest.cron.ts:111-193`); or (b) per-tenant (requires tenant settings storage); optional per-type override reusing `DocumentType.renewalPeriodDays` as the *outermost* tier.
    - `NotificationsService.getDocExpiryTiers(tenantId?)`: read + validate (ints 1..365, unique, desc, ≤ N entries), cache per tick, fallback `[60,30,14,7]`.
    - Replace `DOC_EXPIRY_TIERS` uses at L1882/L1949 with the resolved tiers; set digest window = `max(tiers)` (L63/L246) so dashboard/digest/scan agree.
    - Admin endpoints `GET/PUT /notifications/admin/document-expiry-tiers` mirroring the digest schedule endpoints (L76-110), audit-logged, with tenant-scope check.
    - UI card in `NotificationSettings.tsx` (chips editor), gated like digest card.
    - Update registry description text to be generic.
    - **Must fix AD-1 first** (use `params->>'documentId'` or `relatedEntityId`-consistent key and drop/align tenant predicate), otherwise configurable tiers are meaningless.
    - Decide whether to deprecate `NotificationRule` or repurpose it (it already has `daysBeforeExpiry`, `recipientRoles`, `channels`) — repurposing needs tenantId + engine wiring = larger.

11. **DB migration needed?** No for global SystemSetting option. Yes for per-tenant (new table or `tenants.settings JSONB` via raw DDL) or for per-tenant `NotificationRule.tenantId`.

12. **Security implications**: input validation (DoS via 10,000 tiers / negative values); tenant isolation of the setting; audit trail of changes (`tenantAuditLog`/`auditLog` pattern used in `settings.service.ts:583-603`); AD-7 role-name bypass.

13. **Regression risks**: changing tier set changes `params.tierDays` keys → a tier removed/added mid-window can re-fire (e.g. adding 90 fires for docs 61–90 days out on first run — intended) or a renamed tier (14→15) re-fires once; digest content changes if window grows to 90; per-type `renewalPeriodDays` semantics vs tiers must be documented; compliance dashboard 30/7 tiles stay hard-coded unless included.

14. **Dependencies**: AD-1 fix; tenant settings storage decision (shared with TW-021); TW-023 (per-document mute uses same scan).

15. **Acceptance criteria**: authorized admin sets `[90,60,30,7]`; next scan emits exactly one DOCUMENT_EXPIRING_SOON per (document, tier) per recipient when the doc crosses each tier; no re-emission on later scans/boots; invalid configs rejected with 400; non-admins get 403; tenant A's config does not affect tenant B (if per-tenant); digest "expiring soon" window equals the max configured tier; defaults unchanged when nothing configured; change is audit-logged.

16. **Required automated tests**: unit for tier validation/resolution; scan test with stub Prisma: doc at 89/59/29/6 days → correct tier, second run → zero emits (regression test for AD-1); config change test; tenant isolation test; controller guard tests; digest window follows config (extend `document-digest-harness.ts`).

17. **Open business decisions**: global vs per-tenant vs per-document-type intervals (and precedence with `renewalPeriodDays`)? Max number of tiers and allowed range? Does "expired" (day 0) and post-expiry repeat reminders count? Who is "authorized admin" (tenant System Admin, HR Manager, Compliance Officer, platform SUPER)? Should contract tiers (`[30,14,7]`) be configurable too? Should the compliance-alert severity cut-offs follow?

### TW-023 — Document-Level Notification Controls

> **Phase 5 (2026-12-05):** VERIFIED for the approved scope, migration validated locally only (Part A, Phase 5 status update; `56` §5, `54` §4). The audit record below is the Phase 0 baseline and is kept unchanged.

> Source: Phase 0 audit notes `A5-notifications.md` lines 213-283, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-023, as stated by the product owner):** Support disabling notifications for specific documents. Archived documents must not generate applicable expiry notifications. Handle pending notification deliveries safely and prevent duplicate notifications.


1. **Status: PARTIALLY_IMPLEMENTED** — archived-document exclusion is implemented in every expiry/digest scan [V]; per-document disable flag is **NEW_FEATURE_REQUIRED** [V absent]; duplicate prevention for document expiry is a **CONFIRMED_BUG** (AD-1) [V].

2. **Existing business logic — exact where clauses** [V]
   - `checkDocumentExpiry` (`notifications.service.ts:1891-1898`):
     ```ts
     where: { deletedAt: null, archivedAt: null, expiryDate: { not: null, lte: horizon },
              status: { not: 'REJECTED' as any }, ...(tid ? { tenantId: tid } : {}) }
     ```
   - Digest scan (`document-digest.cron.ts:366-377`):
     ```ts
     where: { deletedAt: null, archivedAt: null,
              OR: [ {status:'REJECTED'}, {status:'EXPIRED'}, {expiryDate:{not:null, lt: now}},
                    {expiryDate:{not:null, gt: now, lte: fwd}} ] }
     ```
   - `generateAlerts` (`compliance.service.ts:257-261`): `{ deletedAt: null, archivedAt: null, expiryDate: { not: null, lte: farFuture, gte: now }, ...scope.tenantWhere() }`
   - Compliance dashboard/expiring lists (`compliance.service.ts:75-81, 187, 223-224`) and `documents.service.ts:1521` all include `archivedAt: null`.
   - Upload-time emission (`documents.service.ts:903-956`) fires on create (a new doc is never archived).
   - Archive/unarchive: `documents.service.ts:1405-1435`, endpoints `documents.controller.ts:245-261` (`System Admin | HR Manager | Compliance Officer | documents:update`), audit-logged. Renewal auto-archives original (`documents.service.ts:1345-1370`).
   - Archive does **not**: resolve open `ComplianceAlert`s for the doc, soft-delete existing in-app notifications, or touch the outbox. [V]

3. **Pending deliveries today** [V]
   - Expiry/expired/rejected are `digestOnly` → `enqueueEmail` returns before insert (`notifications.service.ts:871-876`); legacy PENDING rows are dropped at dispatch as `SKIPPED_DIGEST` (`notification-email-worker.service.ts:133-159` (guard at L145)). So there are no per-row pending expiry emails to cancel.
   - Digest is a live scan at send time → archiving before the digest hour already removes the doc from tomorrow's email (no stale queue).
   - Non-expiry document events (UPLOADED/APPROVED/RENEWED) DO enqueue outbox rows with `params.documentId` (`documents.service.ts:967-980`) and `relatedEntityId = entityId` (person).
   - Existing cancel pattern: `UPDATE notification_email_outbox SET status='CANCELLED' ... WHERE status='PENDING' AND ...` (`notifications.service.ts:631-641`) + dispatch-time recheck (`worker:161-168`).

4. **Frontend files**: `src/app/pages/documents/DocumentsCompliance.tsx` (archive view filter L151-236), `src/app/pages/employees/EmployeeProfile.tsx:189-199` (archive/unarchive buttons), `src/app/pages/documents/DocumentPreview.tsx`, `EditDocument.tsx` (where a "Mute notifications" toggle would live), `src/app/services/api.ts:778-782`.

5. **Backend files**: `notifications.service.ts` (`checkDocumentExpiry`, probes), `document-digest.cron.ts` (`scanAndEnrich`), `compliance.service.ts` (`generateAlerts`), `documents.service.ts` (create/update/archive/renew), `documents.controller.ts`, `dto/create-document.dto.ts` (update uses `Partial<CreateDocumentDto>`, L236-240), `notification-email-worker.service.ts`.

6. **DB models**: `Document` (`schema.prisma:805-860`: `archivedAt`, `archivedBy`, `deletedAt`, `status`, `tenantId`) — **no notification-mute field**; `DocumentType.trackExpiry` (type-level, ignored — AD-5); `ComplianceAlert.documentId`; `notifications`; outbox.

7. **Permissions & tenant controls**: archive uses tenant-scoped `findOne` pre-check (`documents.service.ts:1406`). A mute toggle should reuse the same guard set (`documents:update`) and `findOne` tenant check + audit log.

8. **Existing tests**: none for archive→notification interaction or document-expiry dedup. `document-digest-harness.ts` has a fixture model with `status`, `expiryDate` — no `archivedAt` case found in header (stub). `notifications-internal-scan-dedup.ts` covers only vehicle scans.

9. **Verified gaps**
   - G1: no per-document disable flag.
   - G2: **duplicate in-app expiry notifications every 6h + every boot** (AD-1) — directly violates "prevent duplicates".
   - G3: archiving leaves OPEN `ComplianceAlert` rows (still counted on alerts list) and existing unread bell rows. [V]
   - G4: `trackExpiry=false` ignored (AD-5).
   - G5: unarchive re-enters scan; with AD-1 fixed, already-fired tiers stay suppressed (desired) — with AD-1 unfixed it re-spams immediately.

10. **Root cause**: G2 — `relatedEntityId` changed to person id for the digest without updating `wasExpiryTierNotified/wasExpiredNotified`; plus tenant predicate mismatch between legacy NULL-tenant writes and `doc.tenantId`. G1 — not specified previously.

11. **Proposed MINIMAL implementation**
    - Fix AD-1: change probes to `("params"->>'documentId') = $1` (params already carry `documentId` at L1930 & L1969 and upload L948) and replace the tenant predicate with `($3::text IS NULL OR "tenantId" IS NULL OR "tenantId" = $3)` or drop it (documentId is globally unique UUID). Optionally add expression index `notifications ((params->>'documentId'), "eventType") WHERE "deletedAt" IS NULL` via `healAdditiveDrift`. Align `checkDocumentExpiry` to probe per (documentId, tier) *globally* not per recipient (current semantics).
    - Per-document flag: add `Document.notificationsDisabledAt DateTime?` + `notificationsDisabledBy String?` (nullable, additive; Prisma schema + raw DDL like `applicants.ownerUserId` pattern `prisma.service.ts:305-309`). Add `notificationsDisabledAt: null` to the four where clauses above (scan, digest, generateAlerts — decision — and upload path guard).
    - Endpoints `POST /documents/:id/notifications/disable|enable` mirroring archive (guards, `findOne`, `tenantAuditLog.write`). On disable/archive: `UPDATE notification_email_outbox SET status='CANCELLED', lastError='document notifications disabled' WHERE status='PENDING' AND params->>'documentId' = $1`; optionally resolve OPEN compliance alerts (decision).
    - Worker dispatch-time recheck: if `params.documentId` present, skip if doc archived/muted/deleted (mirrors existing preference recheck L161).
    - Honor `DocumentType.trackExpiry=false` in the same where clauses (`documentType: { trackExpiry: true }`) — decision.
    - UI: toggle on document preview/edit + badge in `DocumentsCompliance` list.

12. **DB migration needed?** Yes for per-document flag (2 nullable columns on `documents`). AD-1 fix needs none (optional index).

13. **Security implications**: tenant-scoped pre-check mandatory (IDOR across tenants); audit log required (muting a work-permit expiry is a compliance-risk action — consider restricting to Compliance Officer/System Admin and requiring a reason); muted docs must still show as expired on compliance dashboards (mute ≠ compliant) [A, decision].

14. **Regression risks**: fixing AD-1 will sharply reduce in-app volume (users may perceive "missing" notifications); existing backlog of duplicate rows untouched (cleanup script optional, dry-run default like `scripts/notifications/cancel-pending-document-digest-emails.ts`); probes switching to params JSON need the documentId present — rows created before params carried `documentId` (upload-time rows for older docs) would not match → one extra emission per doc after deploy [A, data-dependent]; digest harness fixtures need the new field.

15. **Dependencies**: TW-022 (same scan), TW-021 (Monday catch-up relies on correct dedup), AD-1.

16. **Acceptance criteria**: archived documents produce no new expiry in-app rows, no digest rows, no compliance alerts (already true — keep regression tests); authorized user can disable/enable notifications for a single document within their tenant; disabled docs produce no expiry/expired notifications or digest rows; any PENDING outbox row for that document becomes CANCELLED at toggle time and is not sent if it races the toggle; enabling again does not re-send already-fired tiers; each (document, tier) fires at most once across scans and restarts; action audit-logged; cross-tenant toggle → 404.

17. **Required automated tests**: regression for AD-1 (two consecutive `checkDocumentExpiry` runs → second emits 0; boot+tick → 0 duplicates); archived doc excluded from scan/digest/generateAlerts; muted doc excluded; outbox cancel on mute; worker skips muted-doc row claimed mid-toggle; tenant isolation of toggle endpoint; unarchive does not re-emit fired tiers; `trackExpiry=false` excluded (if adopted).

18. **Open business decisions**: Should muting suppress only notifications or also compliance alerts/dashboard counts? Should mute expire automatically (e.g. until next renewal)? Who may mute (role) and is a reason mandatory? On archive, should OPEN compliance alerts be auto-resolved and unread bell rows dismissed? Should `DocumentType.trackExpiry=false` act as a type-level mute? Should muting also stop DOCUMENT_REJECTED in digest?

### TW-024 — Workflow Tenant Scope (functional and isolation analysis)

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 232-278, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-024, as stated by the product owner):** Investigate and correct workflow tenant filtering and isolation. Distinguish shared workflow templates from tenant-specific configuration and candidate workflow execution.


**Status: CONFIRMED_BUG** (multiple concrete cross-tenant read/mutation paths in pilot-off production mode, plus several that are unscoped even with the pilot on) [V for code; production flag state A but strongly indicated]

Design as implemented [V]:
- Workflow config: `Workflow.tenantId` nullable (`schema.prisma:1499-1503`; migration `backend/prisma/migrations/saas_phase263_workflow_tenant_scope/migration.sql`: add nullable column + index, **no backfill**; down migration drops it). NULL = "global template", read-only to tenants (`workflowReadWhere`/`workflowMutateWhere`, `pipeline.service.ts:158-172`). WorkflowStage derives tenant via workflow.
- Execution: `CandidateWorkflowAssignment.tenantId`, `EmployeeWorkflowAssignment.tenantId` (denorm). Progress/approval/notes have no tenantId (derive via assignment).
- Legacy `StageTemplate`/`EmployeeStage`: global, no tenantId (`workflow.service.ts:20-26`).
- createWorkflow/copyWorkflow stamp `callerTenantId` when pilot off (`:236-257`, `:306-322`) — but **no read path uses caller.tenantId**.

Concrete defects:
- **L1 (list leak).** `listWorkflows` (`:199-216`): `where = { deletedAt: null, ...workflowReadWhere() }` → `{}` in pilot-off; `buildSuperUserTenantWhereDirect` returns `null` for non-platform callers (`super-user-tenant-filter.ts:87-95`). Result: every tenant user (HR Manager/Recruiter/…; any role with `workflow:read`) sees **all tenants' workflows**, including `stages.assignedUsers.user` (names + emails of other tenants' staff) via `WORKFLOW_INCLUDE` (`:19-29`). Frontend sends `tenantId` only for platform/System Admin (`hooks/useSuperUserTenantFilter.ts:42-44, 82-85`; `WorkflowsPage.tsx:302`), so nothing narrows it. The Phase 2.63 harness (`workflow-config-isolation.ts` cases 4-5) only covers pilot-ON.
- **L2 (by-id reads).** `getWorkflow` (`:218-226`), `getWorkflowBoardView` (`:1218-1287`), `getWorkflowCandidates` (`:1202-1216`), `getWorkflowStats` (`:1902-1929`), `listAccessUsers` (`:440-448`): pilot-off → no tenant gate; for a shared/global (NULL) workflow, candidates of all tenants are returned in board/candidates/stats.
- **L3 (stage details, unscoped even with pilot ON).** `getWorkflowStageDetails` (`:1651-1700`) queries `workflowStage.findUnique`, `candidateStageProgress.findMany({ where: { stageId, status } })` and `employeeWorkflowAssignment.findMany({ where: { currentStageId } })` with **no tenant predicate and no parent-workflow read check**. Returns candidate PII (name, email, nationality, photo), approvals, notes (incl. private + soft-deleted), employees. Stage IDs are enumerable from L1.
- **L4.** `getCandidateAssignments` (`:993-1026`) — no tenant gate (pilot on or off), returns all notes including `isPrivate` ones.
- **L5.** `addNote`/`deleteNote` (`:1538-1552`) — no tenant gate even with pilot on; no author check.
- **L6.** `removeCandidateAssignment` (`:1028-1035`) — no tenant gate (pilot on or off), hard delete cascading progress/approvals/notes.
- **L7.** `approveEmployeeStage` (`:1122-1140`), `getEmployeeWorkflows` (`:1092-1120`), `removeEmployeeWorkflow` (`:1190-1200`) — no tenant gate.
- **L8 (cross-workflow mutation).** `reorderStages` (`:665-683`) gates only the parent `workflowId`, then updates `workflowStage` by arbitrary `orderedIds[i]` (`:673`, `:677`) without checking `workflowId` → a tenant admin can reorder stages of another tenant's workflow or a global template (pilot ON too). `updateStage`/`deleteStage` correctly gate via parent.
- **L9 (assignment tenant).** `assignCandidate` stamps only `...this.scope().tenantData()` (`:750`) → in pilot-off every new assignment has `tenantId = NULL` (unlike createWorkflow's caller fallback), so pilot-on filters by `assignment.tenantId` would later hide them; and there is no check that `candidate.tenantId === workflow.tenantId` → cross-tenant assignment possible.
- **L10 (picker leak).** `listUnassignedCandidates` (`:825-886`): tenant clause is built as `{ OR: [...] }` (`:849-858`) and spread into `where` (`:860-867`), then **overwritten** by `where.OR = [...search...]` (`:868-876`) whenever `search` is non-empty → non-admin users searching in the Assign dialog get unassigned candidates from all tenants. Also `scopedTenantId` comes from an unchecked `workflow.findUnique` (`:834-839`).
- **L11 (legacy /workflow module, pilot-off).** `getStages` `_count.employeeStages` cross-tenant (`workflow.service.ts:73-79`); `getOverview`/`getAnalytics`/`getStageDetails` counts + applicant/employee lists (`:81-134`, `:240-300`); `findWorkPermits`/`findVisas` (`:303-371`) — all `tenantWhere()` → `{}`; routes still reachable (`routes.ts:189-195`).
- **L12 (SUPER filter semantics).** SUPER selecting tenant X gets `{ tenantId: X }` → global NULL templates (usable by X) disappear from the list; `stats` calls ignore the selected tenant (`WorkflowsPage.tsx:304`, `workflowApi.stats` has no tenant param) → counts are all-tenant. `isPlatformAuthority` treats any `System Admin` role user as platform authority (`super-user-tenant-filter.ts:60-67`; also `listUnassignedCandidates:847`, `RolesGuard:45`) — if tenants have their own "System Admin" users, they get cross-tenant reach [A — needs role model confirmation].
- Not a bug (verified): topbar tenant switch navigates to `/dashboard` (`Topbar.tsx:566-567`), so the stale `useState` initial tenant filter in `useSuperUserTenantFilter.ts:52` is re-initialised on remount.

Root cause: Phase 2.61-2.63 tenant scoping relies solely on `getPilotScope().tenantWhere()`, which is inert in production; the pilot-off fallback `activeTenantWhere(caller)` adopted elsewhere was never applied to pipeline/workflow; several methods were never annotated/gated at all (stage details, notes, assignment delete, reorder).

Minimal implementation:
1. Add a pipeline-local helper `workflowVisibleWhere(caller, tenantIdQuery)`: platform authority → existing SUPER override (decide whether to OR `{tenantId:null}`); otherwise `{ OR: [{ tenantId: caller.tenantId }, { tenantId: null }] }` (same as pilot Strategy A, but driven by `caller.tenantId`). Use it in list/get/board/candidates/stats/access-users and pass `req.user` from controller.
2. Assignment-level predicate for execution reads: `assignment: { OR: [{ tenantId: caller.tenantId }, { tenantId: null, candidate: { tenantId: caller.tenantId } }] }` (covers NULL-stamped legacy assignments) in board/candidates/stats/stage-details/getCandidateAssignments.
3. Gate mutations by loading the progress/assignment/note with the same predicate (`addNote`, `deleteNote`, `removeCandidateAssignment`, `approveEmployeeStage`, `submitApproval`, `updateProgress`, `toggleProgressFlag`, `advanceToStage`).
4. `reorderStages`: verify `count({ where: { id: { in: orderedIds }, workflowId } }) === orderedIds.length`.
5. `assignCandidate`: stamp `tenantId: candidate.tenantId ?? workflow.tenantId ?? caller.tenantId`; reject when workflow.tenantId is set and differs from candidate tenant.
6. `listUnassignedCandidates`: push tenant clause and search clause into `AND: [...]`.
7. Legacy `/workflow` service: apply `activeTenantWhere(caller)` on applicant/employee/permit/visa reads and relation filter on EmployeeStage counts (or retire the legacy routes).
8. Optional data fix: backfill `candidate_workflow_assignments.tenantId` from `applicants.tenantId` (script under `backend/scripts/saas/`), and decide per pre-2.63 NULL workflow whether it is a true global template or belongs to one tenant (Strategy A doc says no backfill).

DB migration: No schema migration required for the fixes; optional data backfill for `candidate_workflow_assignments.tenantId` and NULL workflows.
Security: fixes close cross-tenant PII exposure (candidate names/emails/notes, staff emails) and cross-tenant mutations (reorder, notes delete, assignment delete).
Regression risks: tenants currently using another tenant's (non-NULL) workflow would lose it; NULL-tenant legacy workflows become shared templates and read-only? (mutations already refuse NULL only under pilot; in pilot-off they're mutable by anyone) → decide before enabling mutate gate in pilot-off; SUPER "All tenants" view unchanged.
Dependencies: TW-015/016/017 pages consume these endpoints; TW-020 types should follow the same NULL=system pattern.
Acceptance: tenant A user sees only A workflows + global templates; cannot read/mutate B's workflows, stages, assignments, progress, notes by id (404); board/stage/stats for a global template show only A's candidates; SUPER with tenant filter sees X's (+ templates per decision); picker search never returns other tenants; reorder with foreign stage ids → 400/404.
Required tests: extend `backend/scripts/saas/phase2/workflow-config-isolation.ts` / `pipeline-isolation.ts` / `pipeline-mutation-isolation.ts` with **pilot-OFF + caller.tenantId** cases; unit tests for each predicate; static check (like `scripts/tenant-filter-check.mjs`) asserting every `pipeline.service.ts` Prisma call on tenant-derived models carries a tenant predicate; frontend test that non-SUPER list shows no tenant filter and SUPER sends `tenantId`.
Open decisions: Are NULL-tenant workflows real global templates (visible to all, assignable by all) or legacy data to be attributed? Can tenants assign candidates directly to a global template or must they copy it first? Should SUPER tenant filter include global templates? Is "System Admin" a platform or tenant role?

#### TW-024 — Security addendum (production-mode path table)

> Source: Phase 0 audit notes `A6-security-tenancy.md` lines 215-231, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


All pipeline/workflow scoping relies on `workflowReadWhere()/workflowMutateWhere()/scope().tenantWhere()` which are `{}` in production (`pipeline.service.ts:158-172, 178-195`).

| Path | Location | Prod behaviour | Status / Sev |
|---|---|---|---|
| List workflows `GET /workflows` | `pipeline.controller.ts:31-41`, `pipeline.service.ts:199-216` | Non-platform: **all tenants' workflows** (no `activeTenantWhere`); platform `?tenantId=` adds `{tenantId}` filter (excludes NULL global templates) | CONFIRMED_BUG, Medium (config + stage names, assigned users via `WORKFLOW_INCLUDE`) |
| Get / board / candidates / stats `GET /workflows/:id[/board\|/candidates\|/stats]` | `pipeline.controller.ts:43-73`, `pipeline.service.ts:218-226, 1202-1240` | by-id, no tenant check; candidates list includes names, email, phone, nationality | CONFIRMED_BUG, **High** (PII) |
| Update / archive / copy `PATCH /workflows/:id`, `/archive`, `POST /:id/copy` | `pipeline.controller.ts:83-105`, `pipeline.service.ts:388-421` | `findMutableWorkflowOrFail` with `{}` ⇒ any HRM/SA of any tenant can modify/archive another tenant's (or global) workflow | CONFIRMED_BUG, High |
| Delete `DELETE /workflows/:id` | `pipeline.service.ts:423-430` | same, SA role or `workflow:delete` | CONFIRMED_BUG, Medium |
| Stage mutations `POST /:id/stages`, `PATCH stages/:stageId` (body `Partial<CreateWorkflowStageDto>` ⇒ unvalidated), reorder, delete | `pipeline.controller.ts:143-180` | parent gate inert ⇒ cross-tenant | CONFIRMED_BUG, High (needs per-endpoint confirmation by TW-024 agent) |
| Legacy workflow module `GET /workflow/stages\|overview\|stages/:id/people\|analytics\|timeline/:employeeId\|work-permits\|visas` | `workflow/workflow.controller.ts:23-132`, `workflow.service.ts:73-370` | no caller passed; all tenants' employees/applicants per stage, counts, work permits, visas | CONFIRMED_BUG, High |
| Create workflow | `pipeline.service.ts:228-…` | stamps caller tenant (fix for NULL ⇒ global) | ALREADY_IMPLEMENTED |
| Existing tests | `backend/scripts/saas/phase2/workflow-*-isolation.ts`, `pipeline-*-isolation.ts`, `workflow-config-isolation.ts` | pilot/staging mode only | do not cover prod |

Minimal fix: same pattern as documents — pass caller; `workflowReadWhere(caller)` = `OR[{tenantId: caller.tenantId}, {tenantId: null}]` (read) / `{tenantId: caller.tenantId}` (mutate) independent of pilot; candidate/employee assignment queries filtered by `tenantId`; typed update DTOs. Business decision: are NULL-tenant global templates visible/copyable by all tenants (Strategy A per `SAAS_PHASE2_WORKFLOW_SYSTEM_TEMPLATE_DECISION.md`)?

### TW-025 — Document Tenant Scope

> Source: Phase 0 audit notes `A6-security-tenancy.md` lines 68-212, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-025, as stated by the product owner):** Investigate the reported visibility of KLC documents while working within TempWorks. Determine whether the behavior is authorized master-tenant access, a selected-tenant filter defect, or an actual cross-tenant security vulnerability. Do not assume that cross-tenant access is either authorized or unauthorized without examining the existing architecture and business rules. Validate listing, searching, previewing, downloading, editing, approval, archiving, deletion, reporting, and notification paths.


##### 2.1 Document model
`backend/prisma/schema.prisma:805-862` — polymorphic owner `entityType` (EMPLOYEE/APPLICANT/APPLICATION/AGENCY/USER/ATTENDANCE) + `entityId` (no FK), denormalised **nullable** `tenantId` (no FK, no NOT NULL, no consistency constraint with owner). Storage key `documents/<entityType>/<entityId>/<Type>/<uuid>.<ext>` — no tenant segment.

Two **different** tenant notions are used:
- **List/KPIs** filter on `Document.tenantId` (`documents.service.ts:390-393, 474-477`).
- **Detail/file/bulk/by-entity** gate on the **owning entity's** tenant (`isSameTenantAsCaller` 190-196, `resolveEntityTenantId` 198-226, `findByEntity` 592-599).
Any drift between the two produces "visible in list, 404 on open" or vice-versa.

##### 2.2 Path-by-path trace (production behaviour: pilot inactive ⇒ `t = {}`)

| # | Path | Endpoint / symbol | Permission | Tenant scope actually applied in prod | Client tenantId validated? | Bypass / gap | Status |
|---|---|---|---|---|---|---|---|
| D1 | List | `GET /documents` → `DocumentsService.findAll` (`documents.controller.ts:41-47`, `documents.service.ts:375-454`) | `@Roles(SA,HRM,CO,Rec,Fin,RO)` OR `documents:read` | Non-platform: `Document.tenantId = caller.tenantId` (l.392). Platform authority + `?tenantId=X`: `OR[ tenantId=X, entity ∈ X's employees/applicants/agencies ]` (l.394-413). Platform + no tenantId ("All"): falls back to **session tenant only**, not all tenants. Caller without tenantId ⇒ **no filter** | Non-platform value ignored (VERIFIED); platform value existence-checked (`assertRequestedTenantExists`) but not membership-checked | (i) Docs with `tenantId=TW` but KLC owner are listed under TW (drift, §2.3). (ii) Docs with `tenantId=NULL` invisible to non-platform users (renewals/public uploads). (iii) Any "System Admin" role holder can list any tenant via `?tenantId=`. (iv) Forged JWT tenant via C-1 | PARTIALLY_IMPLEMENTED / CONFIRMED_BUG |
| D2 | Search | same as D1 (`buildWhere` 312-371: `search`, `docId`, `documentNumber`, `entityId`, `uploadedById`… ) | same | same as D1 (search ANDed with tenant predicate) | same | `filter.entityId` lets a user target a foreign entity but tenant predicate still applies | as D1 |
| D3 | KPI counters | `GET /documents/kpis` → `getKpis` (`controller:57-63`, `service:467-507`) | same | identical to D1 | same | same drift | as D1 |
| D4 | Detail / preview metadata | `GET /documents/:id` → `findOne` (`controller:81-89`, `service:509-546`) | Roles OR `documents:read` OR `attendance:read` | By-id, then `isSameTenantAsCaller`: entity tenant == caller tenant; **passes when entity tenantId is NULL, when caller has no tenantId, or caller is PlatformAdmin** (l.191-195) | n/a | Entity-null pass-through; owner via `resolveEntityTenantId` returns `null` for `APPLICATION` and unknown types ⇒ pass | PARTIALLY_IMPLEMENTED |
| D5 | File bytes (preview/download proxy) | `GET /documents/:id/file` → `readDocumentBytes` (`controller:97-109`, `service:553-575`) → `fetchDocumentBuffer` (92-107) | same as D4 | same gate as D4 | n/a | **Public-read object URL returned in every list/detail payload** — once listed (e.g. via D1 drift, D11-D15 leaks) the file is permanently retrievable without auth; `fetchDocumentBuffer` trusts `fileUrl` (http fetch or `join(cwd,'uploads',rel)` with no traversal check) ⇒ C-2 | CONFIRMED_BUG |
| D6 | Bulk ZIP download | `POST /documents/bulk-download` → `createBulkDownloadArchive` (`controller:113-125`, `service:1464-1512`) | Roles OR **`documents:create`** (odd key) | per-doc `isSameTenantAsCaller` (l.1479-1481) | n/a | same entity-null pass; foreign ids silently dropped (good) | PARTIALLY_IMPLEMENTED |
| D7 | By entity (profile tab, explorer) | `GET /documents/entity/:type/:id` → `findByEntity` (`controller:65-79`, `service:577-632`) | Roles OR `documents:read` | Non-platform: returns `[]` when entity tenant ≠ caller tenant; **passes when either is null**; PlatformAdmin bypass | n/a | ATTENDANCE docs pulled via employee's attendance rows (OK) | PARTIALLY_IMPLEMENTED |
| D8 | Employee documents (2nd path) | `GET /employees/:id/documents` → `EmployeesService.getDocuments` (`employees.controller.ts:131-137`, `employees.service.ts:666-699`) | `@Roles(ALL_ROLES)` OR `employees:read` | `findOne(id)` called **without actor** ⇒ by-id only in prod; no tenant check | n/a | **Any tenant user can list another tenant's employee documents (incl. public fileUrl) by employee UUID**. Same for `/employees/:id/compliance` (`employees.service.ts:710-717`) and `/certifications` (719-725) | CONFIRMED_BUG (High) |
| D9 | Edit metadata | `PATCH /documents/:id` → `update` (`controller:235-241`, `service:990-1052`) | Roles(SA,HRM,CO) OR `documents:update` | `findOne(id)` **without caller** ⇒ `isSameTenantAsCaller` returns true (l.191) ⇒ **no tenant check**; body `Partial<CreateDocumentDto>` ⇒ metatype `Object` (`dist/.../documents.controller.js:292`) ⇒ **no validation**, `data = {...updateData}` (l.1010) | — | **C-2**: cross-tenant write by id; mass-assignment of `tenantId`, `entityType/entityId`, `fileUrl`, `status`, `verifiedById`, `uploadedById`, `deletedAt`, `archivedAt`…; `fileUrl` ⇒ arbitrary file read / SSRF via D5/D6 | CONFIRMED_BUG (Critical) |
| D10 | Approve / reject | `POST /documents/:id/verify` → `verify` (`controller:219-231`, `service:1175-1290`) | Roles(SA,HRM,CO) OR `documents:update` | `findOne(id)` without caller ⇒ none | — | cross-tenant approval by id; triggers `checkAndAutoCompleteStage` (cross-tenant workflow side effect) and notifications | CONFIRMED_BUG (High) |
| D11 | Renew | `POST /documents/:id/renew` → `renew` (`controller:199-215`, `service:1292-1400`) | Roles(SA,HRM,CO,Rec) OR `documents:create` | `findOne(originalId)` without caller ⇒ none; new row `...tdataRenew` = `{}` ⇒ **renewal row `tenantId = NULL`** (l.1318,1341) | — | cross-tenant renew + archive original; renewed docs vanish from non-platform lists (D1) | CONFIRMED_BUG |
| D12 | Archive / unarchive | `POST /documents/:id/archive\|unarchive` (`controller:245-261`, `service:1405-1436`) | Roles(SA,HRM,CO) OR `documents:update` | `findOne(id)` without caller ⇒ none (comment "tenant-scoped lookup" is false in prod) | — | cross-tenant archive by id | CONFIRMED_BUG (High) |
| D13 | Delete (soft) | `DELETE /documents/:id` → `remove` (`controller:265-272`, `service:1440-1460`) | Roles(SA) OR `documents:delete` | `findOne(id)` without caller ⇒ none | — | cross-tenant soft-delete by id for custom roles granted `documents:delete` | CONFIRMED_BUG (High) |
| D14 | Upload (authenticated) | `POST /documents/upload` → `create` (`controller:164-195`, `service:805-986`) | Roles(SA,HRM,CO,Rec) OR `documents:create` | `assertEntityOwnedByActiveTenant` (228-275) uses `scope().tenantWhere()` ⇒ **by-id only in prod** | entityType/entityId validated by DTO, not by tenant | Cross-tenant upload into a foreign person's profile; `tenantId = entityTenant ?? callerTenant` (l.870-872) — caller fallback when owner tenant NULL creates drift | CONFIRMED_BUG (Medium) |
| D15 | Public upload | `POST /documents/public/upload` (`@Public`, `controller:134-160`, `service:651-801`) | none | none (scope inactive); `tenantId` not set (`tdataPub={}`) | — | Unauthenticated: attach a document to **any** applicant UUID (any tenant), or overwrite any applicant's `photoUrl` (l.670-688); docs created with `tenantId NULL`. With local storage driver, `entityId` with `../` reaches `join(localRoot,key)` (storage.service.ts:179) | CONFIRMED_BUG (Medium) |
| D16 | Expiring list | `GET /documents/expiring` → `getExpiringDocuments` (`controller:49-55`, `service:1516-1525`) | Roles OR `documents:read` | **none** (no caller passed) | — | All tenants' expiring documents incl. `fileUrl`, uploader names | CONFIRMED_BUG (High) — not called by current UI (API-reachable) |
| D17 | Compliance dashboard counters / expiring / alerts / per-employee | `GET /compliance/dashboard\|expiring-documents\|alerts\|employees/:id`, `GET generate-alerts` (`compliance.controller.ts:21-67`, `compliance.service.ts:56-260`) | Roles OR `compliance:read` | **none** in prod (only `scope().tenantWhere()`) | — | Cross-tenant counters + document lists; `generate-alerts` (a GET that mutates) scans all tenants | CONFIRMED_BUG (High) — `complianceApi` not used by current pages (API-reachable) |
| D18 | Main dashboard counters | `GET /reports/dashboard` → `ReportsService.getDashboard` (`reports.controller.ts:34-55`, `reports.service.ts:1488-1590`) | Roles OR `reports:read` | `OR[doc.tenantId = T, owner ∈ T]` with T = session tenant or platform `?tenantId` (l.1526-1538, 1582-1587); caller w/o tenant ⇒ all | platform-authority gated (`isPlatformAuthority`), existence not checked | Drifted docs (tenantId=TW, owner KLC) counted in TW | PARTIALLY_IMPLEMENTED |
| D19 | Reports (saved run + inline preview) | `POST /reports/preview`, `POST /reports/:id/run` → `executeReport` legacy engine (`reports.service.ts:1181-1220, 1320-1450`); sources `documents`, `documents_with_type`, `employees_documents`, `applicants_documents`, `work_permits`, `visas` (l.43-57,175-480) | `reports:*` + per-source `documents:read` | **No tenant predicate in legacy SQL** (WHERE = soft-delete + user filters only). Tenant-safe engine only when `TENANT_SAFE_REPORTS_ENABLED=true` (default false) | — | Any reports user with documents:read can query all tenants' documents | CONFIRMED_BUG (High) if flag off in prod (flag value NOT_YET_VERIFIED) |
| D20 | Notifications on upload/verify/expiry/renew | `NotificationsService.notifyUploaderAndRoles` (`notifications.service.ts:1522-1595`) called from `documents.service.ts:926,960,1228,1248,1376` | event permission filter (`filterByEventPermission`) | `tid = narrowingTenantId()` ⇒ **always null in prod** (requires staging, l.62-68) ⇒ recipients = **all ACTIVE users with role SA/HRM/CO in every tenant**; rows written with `tenantId NULL`; emails enqueued too | — | Title/message contain document name + person name; params contain `documentId`, `entityId`, `entityName`, `expiryDate`. Non-platform notification list/badge include `tenantId IS NULL` rows (`notifications.service.ts:199-211` list, `~347-361` unread count) | CONFIRMED_BUG (High) — strong TW-025 candidate |
| D21 | Daily document digest | `DocumentDigestCron.runOnce` (`notifications/document-digest.cron.ts:240-344, 361-442`); manual `POST /notifications/admin/document-digest/send-me\|send-all` (`notifications-admin.controller.ts:56-75`, `@Roles('System Admin')`) | System Admin role for manual triggers | Owner-entity tenant (fallback doc.tenantId); recipient scoped to **home agency tenant** only (l.276-284); role "System Admin" with no home tenant ⇒ all tenants | — | Correct isolation by owner; multi-membership users only get their home tenant; docs with owner tenant NULL **and** doc.tenantId NULL are dropped for tenant users | ALREADY_IMPLEMENTED (minor gaps) |
| D22 | Recycle bin list / counts / related / restore | `GET /recycle-bin`, `/counts`, `/:type/:id/related`, `POST /:type/:id/restore` (`recycle-bin.controller.ts:33-80`; `recycle-bin.service.ts:165-168,172-308,719-725`; `restore.service.ts:37-45,237-250`) | Roles(SA,HRM,CO) OR `recycle-bin:*` | `tenantWhereFor` = pilot scope ⇒ **none**; restore ownership pre-check "returns true iff pilot inactive" | — | HR Manager/Compliance Officer of tenant A lists and restores tenant B's deleted documents | CONFIRMED_BUG (High) |
| D23 | Hard delete / cleanup | `DELETE /recycle-bin/:type/:id`, `cleanup/*` | Roles(SA) OR `recycle-bin:delete/create` | none | — | cross-tenant hard delete for SA or permission holders | CONFIRMED_BUG (Medium, SA-only by default) |
| D24 | Doc-type permission matrix | `GET/POST /documents/type-permissions/...` (`controller:276-294`, `service:1529-1546`) | Roles(SA,HRM) OR `documents:read`/**`documents:create`** | global catalog | — | Body untyped (mass-assign incl. `roleId`/`documentTypeId` override in `create`); matrix is **never enforced** (`checkDocTypePermission` has no callers) | Info / Low |
| D25 | Workflow/pipeline doc reads | `workflow.service.ts:264`, `pipeline.service.ts:1731,1742`, `workflow/stages/:id/people` | `workflow:read` | none in prod | — | see Part 3 | CONFIRMED_BUG |

##### 2.3 Where `Document.tenantId` diverges from the owner's tenant (VERIFIED code paths)
1. `create()` fallback `entityTenantId ?? callerTenantId` (`documents.service.ts:870-872`) when owner has NULL tenant.
2. Tenant reassignment of Employee / Applicant / Agency (`saas/platform-admin/super-tenant-edit.ts:39-76`, callers `employees.service.ts:439`, `applicants.service.ts:553`, `agencies.service.ts:292`) **never updates `documents.tenantId`** (no `document.updateMany` outside documents module except applicant conversion `applicants.service.ts:1651` and recycle-bin restore). A person moved TW→KLC keeps TW-stamped documents ⇒ listed in TempWorks Documents list though owned by a KLC person.
3. `PATCH /documents/:id` mass-assignment can rewrite `tenantId` / `entityId` freely (D9).
4. `renew()` and `publicCreate()` write `tenantId NULL` in prod (D11, D15).
5. Backfill scripts / historical data (cannot verify without DB) — ASSUMPTION.

##### 2.4 Session-tenant drift (VERIFIED)
- `auth.service.ts:569` `refreshTokens` → `generateTokens(user.id, email, role)` (no tenantId/membershipId).
- `jwt.strategy.ts:127` falls back to `user.agency.tenantId`.
- Frontend `src/app/services/api.ts:177-195` `refreshAccessToken` stores new tokens but does **not** refresh `current_user`; `Topbar.tsx:412-418` fetches `/auth/me` only on mount; `useSuperUserTenantFilter.ts:46-52` seeds from cached `activeTenantId`.
- Effect: a user whose home agency is in KLC who switched to TempWorks will, after ≤15 min (preemptive refresh), be served **KLC** data by every `activeTenantWhere`/`isSameTenantAsCaller` path while the UI still says TempWorks. Same after 2FA login (`verifyTwoFactor` → `finalizeLogin` without session, l.424). Exactly matches the TW-025 symptom if the reporter is a multi-membership user (ASSUMPTION about the reporter).

##### 2.5 TW-025 classification

| Hypothesis | Evidence | Verdict |
|---|---|---|
| (a) Authorized master/multi-tenant access | No master-tenant model. Authorized cross-tenant views: PlatformAdmin any level (`isSameTenantAsCaller`/`findByEntity` bypass), "System Admin" role via `?tenantId=` (D1/D3/D18), multi-membership users after switch | Possible only if reporter is PlatformAdmin/System Admin, then "seeing KLC" is by design → **BUSINESS_CLARIFICATION_REQUIRED** (should "System Admin" be platform-wide? should TempWorks be a master over KLC?) |
| (b) Selected-tenant filter defect | Session drift after refresh/2FA (2.4); "All Tenants" for platform users actually = session tenant on Documents (D1) but = all tenants on Employees; list filters doc.tenantId while detail filters owner tenant (2.1); doc.tenantId drift (2.3) | **CONFIRMED_BUG** (multiple) |
| (c) Real cross-tenant vulnerability | C-1 login tenant injection; C-2 PATCH mass-assignment; D8, D9-D13, D16, D17, D19, D20, D22 | **CONFIRMED_BUG** (code paths shown) |

Overall status for TW-025: **CONFIRMED_BUG** (security + functional), root cause for the specific customer report **NOT_YET_VERIFIED** (needs: reporter's user id, role, PlatformAdmin row, memberships, home agency tenant, the specific doc ids and their `tenantId` vs owner tenant, and prod values of `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `NODE_ENV`).

##### 2.6 Findings register (Documents + auth)

| ID | Sev | Title | Evidence | V/A |
|---|---|---|---|---|
| C-1 | **Critical** (cond.) | Legacy `/auth/login` accepts client `tenantId`/`membershipId` into JWT without membership check | `auth.controller.ts:43,61` (intersection body ⇒ `Object`, confirmed `dist/src/auth/auth.controller.js:118`); `auth.service.ts:221-224, 465, 476-480`; `jwt.strategy.ts:127`. Mechanism: a login request body that carries a foreign tenantId (non-2FA account) ⇒ `activeTenantWhere`/`isSameTenantAsCaller`/`findByEntity`/dashboard all treat caller as KLC | Code VERIFIED; exploitable iff `TENANT_LOGIN_REQUIRED!=='true'` in prod (NOT_YET_VERIFIED). Tenant UUIDs are not secret (Agency.id reused as Tenant.id; tenantId returned in many payloads) |
| C-2 | **Critical** | `PATCH /documents/:id` unvalidated mass-assignment ⇒ arbitrary file read / SSRF + cross-tenant write | `documents.controller.ts:239` (`Partial<…>` ⇒ `Object`, `dist/.../documents.controller.js:292`); `documents.service.ts:991,1010,1024`; read via `553-575` → `92-107` (`join(process.cwd(),'uploads',rel)` with `rel` containing `../`; or `fetch(http…)`). Needs `documents:update` (HR Manager / Compliance Officer by default) | VERIFIED (static); not executed |
| H-1 | High | Document notifications broadcast to SA/HRM/CO of all tenants (in-app + email) | `notifications.service.ts:62-68, 89-92, 1532-1592`; callers `documents.service.ts:926,960,1228,1248,1376` | VERIFIED for `NODE_ENV=production` |
| H-2 | High | By-id document mutations (verify/update/renew/archive/unarchive/delete) have no tenant check | `findOne(id)` without caller ⇒ `isSameTenantAsCaller` returns true (`documents.service.ts:191`); controller passes only `user.id` (`documents.controller.ts:214,230,240,251,260,271`) | VERIFIED |
| H-3 | High | Unscoped document reads: `/documents/expiring`, `/compliance/*`, `/employees/:id/documents\|compliance\|certifications`, recycle-bin | D8, D16, D17, D22 | VERIFIED (prod) |
| H-4 | High (cond.) | Legacy report engine/preview has no tenant predicate | `reports.service.ts:1320-1450`, `792-801` | VERIFIED; exposure depends on `TENANT_SAFE_REPORTS_ENABLED` (default false) |
| H-5 | High (business-dependent) | Role name "System Admin" = platform authority (RolesGuard bypass + `?tenantId=` override on documents/dashboard/workflows) | `roles.guard.ts:45`, `super-user-tenant-filter.ts:30-37` | Code VERIFIED; severity depends on whether customer tenants have "System Admin" users (ASSUMPTION/BUSINESS) |
| M-1 | Medium | Session tenant drift after refresh / 2FA | 2.4 | VERIFIED |
| M-2 | Medium | Document.tenantId drift (reassignment no cascade, caller fallback, NULL on renew/public) + list vs detail use different tenant notions | 2.1, 2.3 | VERIFIED |
| M-3 | Medium | Cross-tenant authenticated upload into foreign entity | D14 | VERIFIED |
| M-4 | Medium | Public upload endpoint: unauthenticated document injection / photo overwrite for any applicant id | D15 | VERIFIED |
| M-5 | Medium | Files stored `public-read`; `fileUrl` returned to clients; `/uploads` static without auth; SignedUrlService unused | `storage.service.ts:163,175`; `main.ts:705`; `DocumentPreview.tsx:177-205` | VERIFIED |
| M-6 | Medium | `@Roles` OR-semantics: permission revocation ineffective for built-in roles | `roles.guard.ts:47` | VERIFIED |
| L-1 | Low | JWT secrets fall back to hard-coded defaults; no boot assertion | `jwt.strategy.ts:40`, `auth.service.ts:1159,1163` | Code VERIFIED; prod env NOT_YET_VERIFIED |
| L-2 | Low | 2FA code via `Math.random()` | `auth.service.ts:353` | VERIFIED |
| L-3 | Low | `isSameTenantAsCaller` passes when owner tenant NULL or caller tenant missing; `resolveEntityTenantId` returns NULL for APPLICATION | `documents.service.ts:190-226` | VERIFIED |
| I-1 | Info | Doc-type permission matrix never enforced; editable via `documents:create` with untyped body | D24 | VERIFIED |
| I-2 | Info | Pilot isolation harnesses don't exercise production mode | `backend/scripts/saas/phase2/documents-*-isolation.ts` all run under `TENANT_PRISMA_PILOT_ENABLED='true'` + staging classification | VERIFIED |
| I-3 | Info | `scripts/dto-tenant-whitelist-check.mjs` premise ("whitelist strips tenantId") is false for every `@Body() x: Partial<Dto>` / intersection / inline-object handler (≈60 such params across controllers, incl. employees/roles/pipeline/workflow updates) | grep of `*.controller.ts` | VERIFIED |

##### 2.7 Root cause (systemic)
Tenant isolation was designed as an opt-in Prisma "pilot" that is hard-disabled in production; production protection was later retrofitted per endpoint (`activeTenantWhere`, entity-tenant gates) and is incomplete: many service methods are invoked without the caller, by-id mutations reuse `findOne(id)` with "no caller ⇒ internal ⇒ allow", the denormalised `Document.tenantId` is neither authoritative nor kept consistent, the session tenant is not preserved across refresh/2FA, and several controllers accept unvalidated bodies.

##### 2.8 Minimal fix (proposal — do not implement in Phase 0)
1. **Auth (C-1, M-1)**: type `/auth/login` body as a real DTO class (no intersection); ignore/strip `tenantId`/`membershipId` from body; resolve tenant server-side (home agency or require `company`), or set `TENANT_LOGIN_REQUIRED=true`. Embed `tenantId`+`membershipId` in the refresh token and re-validate ACTIVE membership in `refreshTokens` (and in `JwtStrategy` per request or with short cache). Carry loginV2 tenant through the 2FA challenge (store on `TwoFactorChallenge`). Frontend: refresh `current_user` (`/auth/me`) after token refresh; assert JWT tenant == displayed tenant.
2. **Single document access helper** `assertDocumentAccess(doc, caller, action)` used by findOne/file/bulk/update/verify/renew/archive/unarchive/remove; controllers must pass `user`; remove the "no caller ⇒ allow" branch (internal callers pass an explicit system principal). Treat owner tenant NULL as deny for non-platform callers.
3. **Authoritative tenant = owner entity's tenant.** Make list/KPIs/dashboard use one predicate (`OR[tenantId = T AND owner-consistent]` or, preferably, fix data then filter on `Document.tenantId` only). Stamp `tenantId` from owner in `renew`, `publicCreate`, `create` (no caller fallback; reject if owner tenant NULL for non-platform). Cascade `documents.tenantId` (and compliance alerts) in `applySuperTenantReassignment` callers.
4. **PATCH /documents/:id (C-2)**: introduce `UpdateDocumentDto` class (whitelist: name, documentTypeId, issueDate, expiryDate, issuer, issueCountry, documentNumber, notes); never allow `fileUrl`, `tenantId`, `entityType/entityId`, status/verification/audit fields. Harden `fetchDocumentBuffer`: accept only keys under the storage root/bucket host (`path.resolve` + prefix check; allow-list Spaces host); never `fetch` arbitrary URLs.
5. **Unscoped endpoints**: pass caller and apply tenant predicate in `getExpiringDocuments`, `ComplianceService.*`, `EmployeesService.getDocuments/getCompliance/getCertifications` (`findOne(id, actor)` + entity tenant check), recycle-bin list/counts/related/restore/hard-delete, legacy report engine (inject tenant clause per source or enable tenant-safe engine and refuse non-ready sources).
6. **Notifications (H-1)**: compute recipient tenant from the document owner (not ALS) and restrict role fan-out to users with ACTIVE membership in that tenant (plus platform admins); stamp `notifications.tenantId`.
7. **Upload/public**: in `create`, check owner tenant == caller tenant (non-platform). In `publicCreate`, require a server-issued apply token bound to the applicant (or verify the applicant was created by the same public session and is < N minutes old) and stamp tenant.
8. **Storage (M-5)**: switch to private ACL + signed URLs / API proxy; stop returning raw `fileUrl`.

##### 2.9 Migration needs
- Data backfill: `UPDATE documents d SET "tenantId" = owner.tenantId` for EMPLOYEE/APPLICANT/AGENCY/USER/ATTENDANCE owners; report rows where owner tenant is NULL (manual triage). Dry-run report first (count of mismatches per tenant pair, esp. TW↔KLC).
- Same for `compliance_alerts.tenantId`, `notifications.tenantId` (historical cross-tenant notifications may need purge/re-scope — business decision).
- Optional: NOT NULL on `documents.tenantId` after backfill; consider trigger or app-level invariant check job.
- If moving to private ACL: re-ACL existing Spaces objects (DR/backups interplay — see `scripts/dr`).
- No schema change needed for C-1/C-2 fixes.

##### 2.10 Security implications / regression risks
- Tightening `findOne` to require caller will break internal callers (contracts sync, attendance, license sync) unless they pass a system principal — enumerate callers of `DocumentsService.findOne/update` (`contracts.service.ts`, `attendance.service.ts`).
- Strict tenant filters will hide renewal/public-upload docs with NULL tenant until backfilled — backfill must precede enforcement.
- Platform users relying on "All Tenants" will see behaviour change if "All" becomes truly all tenants (currently session tenant).
- Refresh-token change invalidates existing sessions (forced re-login) — acceptable, communicate.
- Notification scoping change will reduce what TempWorks HQ staff receive — confirm expectation (business).
- Report engine scoping may change saved-report results for platform users.

##### 2.11 Dependencies
- TW-024 (workflow tenant scope) shares `checkAndAutoCompleteStage` side effects from document verify.
- Notifications agent (A5) for H-1.
- Decision on "System Admin" semantics and master-tenant expectations (business).
- Prod config facts: `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `JWT_SECRET` set, storage driver.

##### 2.12 Acceptance criteria
1. A non-platform user in tenant A cannot list, search, count, open, stream, bulk-download, edit, verify, renew, archive, unarchive, delete, restore, report on, or be notified about a document whose owner belongs to tenant B — through any endpoint listed in §2.2 (all return 404/empty).
2. A user with memberships in A and B sees only the tenant shown in the topbar, before and after token refresh and after 2FA login; JWT `tenantId` always equals an ACTIVE membership.
3. `POST /auth/login` ignores client-supplied `tenantId`/`membershipId`.
4. `PATCH /documents/:id` rejects/strips non-whitelisted fields; `fileUrl` cannot be changed by any API; file streaming refuses paths outside the storage root and foreign hosts.
5. Every document row has `tenantId` equal to its owner's tenant (invariant check returns 0 mismatches); tenant reassignment of a person moves their documents.
6. Platform authority behaviour (who, which levels, what "All Tenants" means) matches the documented business decision.

##### 2.13 Required automated tests
- Production-mode (pilot OFF, `NODE_ENV=production` classification) two-tenant HTTP-level e2e for every row of §2.2 (A-user vs B-doc ⇒ 404/empty; platform user with/without `?tenantId`).
- Auth: login with injected `tenantId` ⇒ JWT tenant = home tenant; refresh preserves tenant; switch → refresh → still switched; 2FA + company preserves tenant; revoked membership ⇒ refresh fails.
- PATCH whitelist test (fileUrl/tenantId/entityId/status ignored or 400) and `fetchDocumentBuffer` traversal/SSRF unit tests.
- Data-invariant test/script: documents.tenantId == owner tenant; reassignment cascade test.
- Notification fan-out test: upload in tenant A notifies only A members (+platform per decision).
- Static guard (extend `scripts/dto-tenant-whitelist-check.mjs`): fail on `@Body()` params typed as `Partial<…>`, intersections, inline object types or `any` on mutation routes; fail on service calls in tenant-scoped controllers that don't pass `user`.

##### 2.14 Open business decisions
1. Is there meant to be a **master tenant** (TempWorks over KLC)? If yes: read-only or full? Documents only or all modules? (Currently not modelled.)
2. Should the **"System Admin" role** be platform-wide (cross-tenant) or tenant-admin? Should PlatformAdmin **SUPPORT** level get cross-tenant document read?
3. Should **multi-membership** users see one tenant at a time (current intent) or a merged view?
4. What should "All Tenants" mean on the Documents page for platform users?
5. Should employees shared cross-tenant via `EmployeeAgencyAccess` expose their documents to the grantee tenant (currently hidden by `findByEntity`)?
6. Should TempWorks HQ receive notifications/digests for customer tenants?

### TW-026 — Bulk Non-Attendance Transactions

> Source: Phase 0 audit notes `A7-attendance-audit-i18n-tests.md` lines 10-227, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

**Field 1 — Requirement (TW-026, as stated by the product owner):** Investigate the existing bulk transaction functionality and its limitations for non-attendance transaction types. Identify supported transaction types and operations before implementing extensions. Preserve financial integrity, authorization, tenant isolation, and auditability.


##### 1.0 How to read "non-attendance transaction types"

The codebase has two unrelated concepts that could be called "transaction types":

| Concept | Where | What it is |
|---|---|---|
| **Attendance status**, i.e. the "type" of an attendance day | `AttendanceStatus` Prisma enum (`backend/prisma/schema.prisma:1440-1458`) and the DTO lists (`backend/src/attendance/dto/attendance.dto.ts:12-15`) | PRESENT, ABSENT, VACATION, SICK, UNPAID_LEAVE, PAID_LEAVE, HOLIDAY. Legacy values: OFF, LATE, ON_LEAVE, HALF_DAY |
| **Finance transaction type** | `FinanceTransactionType` table (`schema.prisma:623-634`, global, no `tenantId`). Defaults are in `backend/src/finance/constants.ts:11-24`. `FinancialRecord.transactionType` is a free `String` (`schema.prisma:1262`) | Cash Advance, Visa Fee, Work Permit Fee, Accommodation Cost, Translation Fees, Other Official Documents Fees, Insurance Fees, Medical Report Fees, Transport Cost, Fine/Penalty, Equipment, Other. Admins can add more in Settings → Transaction Types |

The only "bulk transaction" feature in the code is **attendance** bulk (`POST /attendance/bulk-apply`, plus a broken `POST /attendance/bulk`). The most likely meaning of TW-026 is: "bulk exists for attendance; extend it to the non-attendance (finance) transaction types", for example adding Accommodation Cost or Transport Cost to many employees at once. A second possible meaning is "bulk-apply non-working attendance statuses (leave, sick, etc.)". That part is already supported, with limits listed below. **Status per meaning:**

| Interpretation | Status |
|---|---|
| Bulk create of finance transactions (non-attendance types) for many people | **NEW_FEATURE_REQUIRED**. No bulk endpoint exists in finance (`finance.controller.ts` has only single-record CRUD). |
| Bulk apply of non-working attendance statuses (VACATION/SICK/PAID_LEAVE/…) | **PARTIALLY_IMPLEMENTED**: single employee only, no interruption fields, several bugs (see 1.6) |
| Overall TW-026 | **BUSINESS_CLARIFICATION_REQUIRED** (which meaning) + **NEW_FEATURE_REQUIRED** (finance bulk), with **CONFIRMED_BUG**s in the existing bulk/lock code that should be fixed first or together |

##### 1.1 Existing bulk operations (inventory)

| Endpoint | Controller | Service | DTO | Frontend use |
|---|---|---|---|---|
| `POST /attendance/bulk` (bulk upsert of an arbitrary list of rows, multi-employee in principle) | `backend/src/attendance/attendance.controller.ts:96-103` | `attendance.service.ts:644-685` `bulkUpsert` | `BulkUpsertAttendanceDto` `attendance.dto.ts:69-71` | **None** (no caller in `src/`) |
| `POST /attendance/bulk-apply` (one status+time template → many dates, **one employee**) | `attendance.controller.ts:105-113` | `attendance.service.ts:1806-1887` `bulkApply` | `BulkApplyAttendanceDto` `attendance.dto.ts:76-96` | `src/app/services/api.ts:1985-1998`; `src/app/pages/attendance/AttendanceSheet.tsx:266-418` (`BulkFillModal`), opened at `:1159` |
| `DELETE /attendance/employees/:employeeId/month/:year/:month` (bulk reset of one employee-month) | `attendance.controller.ts:188-210` | `attendance.service.ts:837-885` `resetEmployeeMonth` | params | AttendanceSheet "Reset month" |
| Finance | none | none | none | Finance UI (`src/app/components/finance/FinancialRecordsTab.tsx`, `src/app/pages/finance/FinanceDashboard.tsx`) creates one record per entity (`FinancialRecordsTab.tsx:338-353`) |

The other bulk features in the system are unrelated to transactions: applicants bulk-action, documents bulk-download, notifications bulk-mark, users bulk-import, workflows assign-bulk, agencies bulk-assign-tenant.

##### 1.2 Which statuses or types bulk supports, and why others are excluded

**Attendance bulk-apply accepts every attendance status, legacy ones included.** It does not filter non-working statuses:

```ts
// attendance.dto.ts:12-15
export const ATTENDANCE_STATUSES = ['PRESENT','ABSENT','VACATION','SICK','UNPAID_LEAVE','PAID_LEAVE','HOLIDAY'] as const;
export const LEGACY_ATTENDANCE_STATUSES = ['OFF','LATE','ON_LEAVE','HALF_DAY'] as const;
export const ALL_ATTENDANCE_STATUSES = [...ATTENDANCE_STATUSES, ...LEGACY_ATTENDANCE_STATUSES] as const;
// attendance.dto.ts:78
@ApiProperty({ enum: ALL_ATTENDANCE_STATUSES }) @IsIn(ALL_ATTENDANCE_STATUSES as unknown as string[]) status: string;
```

For non-working statuses the times are nulled and hours set to 0 by the shared normalizer:

```ts
// attendance.service.ts:31-34, 98-107
export const NON_WORKING_STATUSES = ['OFF','VACATION','SICK','ABSENT','HOLIDAY','ON_LEAVE','UNPAID_LEAVE','PAID_LEAVE'];
if (isNonWorkingStatus(status)) { return { status, checkIn: null, ..., interruptionStatus: null, workingHours: 0 }; }
```

The frontend `BulkFillModal` offers the 7 canonical statuses (`AttendanceSheet.tsx:61-69` `STATUS_OPTIONS`). It sends times only for PRESENT (`:309-318` `isWorkStatus ? checkIn : undefined`).

**What bulk-apply does not support**, by construction of `BulkApplyAttendanceDto` (`attendance.dto.ts:76-96`) and the service call at `attendance.service.ts:1863-1872`:
- Interruption fields (`interruptionIn/Out/Status`) are not in the DTO and are not forwarded.
- Only one `employeeId` per call. There is no multi-employee bulk in the UI. `POST /attendance/bulk` would be multi-employee but is broken (1.6 B1).
- Public holidays: the backend has no holiday calendar. The frontend has a Slovak holiday table (`AttendanceSheet.tsx` `SLOVAK_PUBLIC_HOLIDAYS`, ~`:200-264`), but `BulkFillModal` does not use it to skip days. It filters only weekends and existing rows (`:293-297`).
- Workflow: no draft or preview step, no idempotency key, no transaction.

**Finance transaction types are excluded from bulk entirely.** No finance bulk code exists, and nothing excludes them on purpose: the feature was simply never built. Things a finance bulk path would have to respect:
- `create()` is per entity and has side effects per record: notification fan-out to FINANCE_ROLES (`finance.service.ts:405-425`) and a high-balance check (`:428-430`). A naive bulk would send N notifications.
- `transactionType` is **not validated** against the configured catalog. The DTO says "Must match an active name" (`create-financial-record.dto.ts:26-31`) but only enforces `@IsString() @IsNotEmpty()`. The service writes it verbatim (`finance.service.ts:378`).

##### 1.3 Lock-period enforcement

- Model: `AttendanceLockedPeriod` (`schema.prisma:1766-1798`): `year, month, tenantId?, employeeId?`, `@@unique([tenantId, year, month])`. The `employeeId` column is added only by boot-time DDL (`backend/src/prisma/prisma.service.ts:148-149`). No migration adds it.
- Check: `isPeriodLocked(year, month, employeeId)` (`attendance.service.ts:1709-1736`). It looks for a row with **exactly** that `employeeId`. When an employeeId is passed, **legacy global locks (`employeeId IS NULL`) are ignored**:
  ```ts
  where.employeeId = employeeId ? employeeId : null;   // :1725
  ```
  Every write path passes an employeeId: upsert `:551`, update `:693`, delete `:771`, reset `:863`, bulkApply `:1848`. A global lock therefore blocks nothing. This is intended per the code comment and the frontend mirrors it (`AttendanceSheet.tsx:1084-1091` `isLocked = !!employeeLock`). It contradicts the schema doc comment (`schema.prisma:1761-1764` "global … no attendance record … can be created", `:1791` "isPeriodLocked() ORs the two paths") and `backend/scripts/saas/attendance-lock-scope-audit.ts:5-8` ("existing global rows … keep blocking writes"). **Business decision needed.**
- **Fail-open:** any Prisma error returns `false` (unlocked) (`:1730-1735`).
- bulkApply checks the lock **per date** and reports `skipped_locked` (`:1848-1851`). bulkUpsert relies on the `upsertRecord` assert (`:551`).
- Lock/unlock roles: `LOCK_ROLES = ['System Admin','Finance','HR Manager']` with `attendance:create` / `attendance:delete` permissions (`controller.ts:31,124-140`).
- Finance has **no lock concept**. Financial records and deductions can be created, edited or deleted for any date regardless of attendance or payroll locks.

##### 1.4 Amount and data validation

Attendance:
- Hours are always recomputed on the server (`normalizeAttendancePayload`, `:81-121`). Any client `workingHours` is ignored, which is good.
- Time strings are only `@IsString()` (`dto.ts:43-50, 87-90`). Malformed input such as `"abc"` makes `toMin()` return null, so hours become 0 **silently**.
- Date validation is only the regex `^\d{4}-\d{2}-\d{2}$` plus `isNaN`. JS rolls over impossible dates: `new Date('2025-02-30T00:00:00.000Z')` gives `2025-03-02`, which I verified with node. This is the lock bypass in 1.6 B3.
- bulkApply caps the date list at 366 (`:1839`). Explicit `dates` are deduped and **silently dropped** if malformed (`:1821`). bulkUpsert has no size cap and runs with unbounded `Promise.all` concurrency (`:653`).

Finance:
- `companyDisbursedAmount`: `@IsNumber() @Min(0)` (`create-financial-record.dto.ts:53`). There is no maximum and no 2-decimal rule, while the column is `Decimal(10,2)`, so oversize values fail at the DB with a 500.
- `employeeOrAgencyPaidAmount` has `@Min(0)` (`:60`).
- `currency` is a free string; `COMMON_CURRENCIES` is not enforced.
- `paymentMethod` is a free string.
- Deductions: `addDeduction` enforces `sum ≤ disbursed` (`finance.service.ts:597-605`), but the create and the update are separate, non-atomic statements (`:613-633`, no `$transaction`). Concurrent requests can therefore over-deduct.
- `update()` can lower `companyDisbursedAmount` below the deductions already taken. There is no check (`:434-466`).
- `updateStatus` caps `deductionAmount ≤ disbursed` (`:522-535`) but does not reconcile with the deductions table.

##### 1.5 Audit logging and tenant checks on bulk paths

Audit:
- `bulkApply` writes one `ATTENDANCE_UPSERTED` row per date via `upsertRecord` (`:633`), plus one summary `ATTENDANCE_BULK_APPLY` with `entity='AttendanceRecord'` but `entityId = employeeId` (`:1885`). The entity name and id do not match.
- `bulkUpsert` writes per-row `ATTENDANCE_UPSERTED` and no summary.
- The upsert audit stores only `{employeeId, date, status}`, without before-state or times. An overwrite through bulk loses the previous values from the audit trail.
- All rows go through `TenantAuditLogService.write` (`:1889-1903`). That call is **fire-and-forget and swallows errors** (`saas/audit/tenant-audit-log.service.ts:79-104`), so it is not atomic with the data write.
- `tenantId` is stamped from the ALS frame, set unconditionally from the JWT by `TenantContextAuthBridgeInterceptor` (`saas/tenancy/auth-bridge.interceptor.ts:36-60`).
- Stale comment: the service header (`attendance.service.ts:175-180`) still says audit goes through `legacyPrisma.auditLog.create`.

Tenant and agency isolation:
- Mutation parent gate: `findEmployeeForMutationOrFail(employeeId)` (`:229-237`) uses `scope().tenantWhere()` **only**. That is `{}` unless the pilot is active, and the pilot needs `TENANT_PRISMA_PILOT_ENABLED=true` **and** a SAFE_CLONE/SAFE_STAGING env (`saas/prisma/pilot-prisma.accessor.ts:75-87`, `tenant-pilot-scope.ts`). `NODE_ENV=production` is always classified UNSAFE_PRODUCTION (`saas/tenancy/env-safety.ts:63-66`). **In production, upsert, bulkUpsert and bulkApply therefore do no tenant check and no agency check.** New rows get `tenantId = NULL` because `tenantData()` is `{}` (`:593`).
- The controller does not pass `caller` to `upsertRecord`, `bulkUpsert` or `bulkApply` (`controller.ts:92-93,101-102,111-112`). The agency-grant check that the read paths enforce (`EmployeeAgencyAccess.canView`, `:441-452`, `:293-304`) and the agency check in `findRecordForMutationOrFail` (`:240-260`, update/delete only) are **not applied** to create or bulk paths.
- Seed grants **Agency Manager** `attendance:create/update/delete` (`backend/prisma/seed.ts:177-180`, `backend/scripts/saas/grant-agency-manager-attendance.ts:25-32`). `RolesGuard` passes on role **or** permission (`auth/guards/roles.guard.ts`). An Agency Manager can therefore bulk-apply, with overwrite, to any employee UUID, including employees of other agencies and, in production, other tenants. The seed comment "Backend re-enforces tenant/agency match" is false for create and bulk.
- The DB-backed harnesses (`attendance-isolation.ts` case 10, `attendance-mutation-isolation.ts` cases 11-12) test isolation **only with the pilot active**, so they do not cover the production path.

##### 1.6 Confirmed bugs and risks found

| # | Status | Finding | Evidence |
|---|---|---|---|
| B1 | **CONFIRMED_BUG** (verified in-process) | `POST /attendance/bulk` always returns 400. `records` has no class-validator decorator, so the global `ValidationPipe({whitelist:true})` (`main.ts:686-693`) strips it. Running `BulkUpsertAttendanceDto` through the pipe returned `{}`. Nested rows are never validated (no `@ValidateNested/@Type/@IsArray`). | `attendance.dto.ts:69-71`; `attendance.service.ts:645-647` |
| B2 | **CONFIRMED_BUG** (static) | Create and bulk paths have no agency or tenant authorization in production (see 1.5) | `attendance.controller.ts:92,101,111`; `attendance.service.ts:229-237` |
| B3 | **CONFIRMED_BUG** (static plus node date check) | Lock bypass through overflow dates: `date: '2025-02-30'` passes validation, the lock is checked for **2025-02**, and the row is stored on **2025-03-02**. This works in upsert (`:540-551`) and bulkApply (`:1821,1846-1856`). | node: `new Date('2025-02-30T00:00:00.000Z')` = `2025-03-02` |
| B4 | **CONFIRMED_BUG** (static; DB state NOT_YET_VERIFIED) | Per-employee locks clash with unique indexes. Schema and migration 2.49 define `UNIQUE(tenantId, year, month)` (`schema.prisma:1793`, `migrations/saas_phase249_attendance_locked_period_tenant/migration.sql:41-50`). The partial `UNIQUE(year, month) WHERE tenantId IS NULL` (`:56-59`) and boot-time `CREATE UNIQUE INDEX IF NOT EXISTS attendance_locked_periods_year_month_key ON (year, month)` (`backend/src/main.ts:243-246`) re-create the global unique that 2.49 dropped. Locking a second employee for the same month therefore raises P2002 and returns 409 `GENERIC.UNIQUE_VIOLATION`. `lockPeriod`'s pre-check (`:1771-1774`) only compares the same employeeId. | see paths |
| B5 | Risk | `isPeriodLocked` fails open on any error (`:1730-1735`) | — |
| B6 | Business ambiguity | Global (employeeId NULL) locks no longer block writes. Code and frontend agree; schema comment and audit script disagree. | 1.3 |
| B7 | UX bug | `BulkFillModal` ignores the backend `summary` (`skipped_locked`, `errors`) and always toasts "Filled N days" (`AttendanceSheet.tsx:319`). The modal strings are hard-coded English (`:266-418`). `i18n-check-literals` lists 21 literals in `src/app/pages/attendance`. | — |
| B8 | Risk | bulkApply and bulkUpsert are not transactional, so a partial failure leaves a partial state. bulkUpsert has unbounded parallelism and a race between its own `findUnique` precheck and the upsert for created/updated counts. | `:653-680` |
| B9 | Risk (finance) | Finance by-id mutations (`update/remove/updateStatus/addDeduction/attachments`) call `findOne(id)` **without** `caller` (`finance.controller.ts:167,182,194,209,245,260`), so `activeTenantWhere(undefined) = {}` applies. With the pilot off, tenant isolation is the pilot scope only, which in production is none. A finance bulk feature must not copy this pattern. | `finance.service.ts:309-318,434-435,493,521` |
| B10 | Risk (finance) | `FinanceTransactionType` is a **global** catalog (no tenantId). Any tenant's `System Admin/HR Manager/Finance` with `settings:create/update` can rename or deactivate types for all tenants. | `schema.prisma:623-634`; `settings.controller.ts:132-160,200`; `settings.service.ts:416-560` |
| B11 | Risk (finance) | Deduction over-allocation races; `update()` can push disbursed below the deducted amount (1.4) | — |
| B12 | i18n gap | `ATTENDANCE.*` codes thrown (`ATTENDANCE.PERIOD_LOCKED`, `YEAR_INVALID`, `MONTH_INVALID`, `EMPLOYEE_REQUIRED`, `:844-869`) are neither registered in `backend/src/common/errors/error-codes.ts` nor present in `src/i18n/locales/*/errors.json` (groups there: banner, generic, auth, user, applicant, document, workflow, employee, agency, validation, job_ad). The frontend falls back to English. Most attendance and finance errors are plain-string `BadRequestException`s. | — |

##### 1.7 Root cause

1. Bulk was built narrowly as a per-employee month-fill UI helper (`bulkApply`) on top of `upsertRecord`. The generic `bulkUpsert` was never wired to the UI or decorated for validation.
2. Tenant isolation for attendance and finance writes was implemented as a staging-only pilot (`getPilotScope`). Production relies on that pilot being off and on `callerTenantWhere`/`activeTenantWhere`, which are not applied to create or bulk paths. The `caller` object is not threaded into those service methods.
3. The per-employee lock model (Phase 2C) was added on top of the 2.49 tenant-unique model without changing the unique constraints, and with runtime DDL that recreates the old global unique.
4. The finance module has no bulk concept, no period lock and no catalog validation. Transaction types are a global, free-string catalog.

##### 1.8 Minimal implementation (proposal, not implemented)

**Phase A: fix what exists. Prerequisite for any extension.**
1. Thread `caller` (`req.user`) into `upsertRecord`, `bulkUpsert` and `bulkApply`. Add a mutation gate that applies `activeTenantWhere(caller)` (or `callerTenantWhere`), the `EmployeeAgencyAccess` grant check (`canEdit` if that exists, else `canView`) for non-system agencies, and `deletedAt: null`. Stamp `tenantId` on create from `caller.tenantId` when `tenantData()` is empty, the same pattern as finance create (`finance.service.ts:391`).
2. Strict date validation: round-trip the date (`toISOString().slice(0,10) === input`) and reject otherwise, in upsert and bulkApply. Use `@Matches(/^([01]\d|2[0-3]):[0-5]\d$/)` for time fields.
3. Fix `BulkUpsertAttendanceDto`: `@IsArray() @ArrayNotEmpty() @ArrayMaxSize(N) @ValidateNested({each:true}) @Type(() => UpsertAttendanceDto)`. Alternatively deprecate or remove the unused endpoint (decision).
4. Lock uniqueness: replace `UNIQUE(tenantId, year, month)` and the global partial index with partial uniques `(tenantId, year, month, employeeId)` and `(tenantId, year, month) WHERE employeeId IS NULL`, or use `NULLS NOT DISTINCT`. Remove the `CREATE UNIQUE INDEX … year_month_key` from `main.ts:243-246`. Add the `employeeId` column through a real migration.
5. Decide the global-lock semantics (B6) and make `isPeriodLocked` fail closed, or at least log loudly.
6. `BulkFillModal`: render the per-outcome summary and move strings into `pages.attendance.sheet.bulkFill.*`.

**Phase B: the new finance bulk (TW-026 proper, if confirmed).**
- `POST /finance/bulk` with roles `FINANCE_WRITE_ROLES`, a new permission `finance:bulk-create` (or reuse `finance:create`), and `caller` passed through.
- DTO: `{ entityType: 'EMPLOYEE'|'APPLICANT'|'AGENCY', entityIds: string[] (1..N, unique, UUID), transactionType, transactionDate, currency (IsIn COMMON_CURRENCIES or ISO-4217), companyDisbursedAmount (IsNumber({maxDecimalPlaces:2}), Min(0.01)?, Max(99_999_999.99)), employeeOrAgencyPaidAmount?, paymentMethod (IsIn PAYMENT_METHODS)?, description?, notes?, dryRun?: boolean, idempotencyKey?: string }`.
- Service:
  - Validate `transactionType` against the active `FinanceTransactionType`.
  - Resolve every entity with an explicit tenant filter (`activeTenantWhere(caller)` plus the agency grant). On any foreign or missing id, reject the whole batch (all-or-nothing), or report per row if the business chooses partial mode.
  - Insert all rows in one `prisma.$transaction` (`createMany` or a loop) with `tenantId = caller.tenantId`, then write the audit rows.
  - Send one aggregated notification instead of N, and run high-balance checks per entity after commit.
  - Return a per-entity result plus a `batchId`.
- Audit: one `FINANCIAL_RECORD_CREATED` per record (keeps `getHistory` working, since it is keyed by recordId) with `changes.batchId`, plus one `FINANCIAL_RECORD_BULK_CREATED` summary (`entity:'FinancialRecordBatch'`, `entityId: batchId`, counts, totals, the actor, the type). Use `TenantAuditLogService.write` with an explicit `tenantId`.
- Optional, depending on the business decision: block finance transactions dated inside a locked payroll period.
- Frontend: a multi-select on `AttendanceList` or `EmployeesList` (both already have checkbox selection, `AttendanceList.tsx:208-240`), or a new "Bulk add transaction" dialog in `FinanceDashboard`. Show a preview (count × amount = total) and a confirmation. Add i18n keys in `pages.finance.bulk.*` and `errors.finance.*` across all 6 locales.

##### 1.9 Migration needs

- Phase A lock fix: a **new migration folder** (e.g. `backend/prisma/migrations/saas_phase4xx_attendance_lock_employee_unique/migration.sql` + `migration.down.sql`). Make it idempotent: drop `attendance_locked_periods_tenant_year_month_key`, `attendance_locked_periods_global_year_month_uq` and `attendance_locked_periods_year_month_key`; formally `ADD COLUMN IF NOT EXISTS "employeeId"`; create the new partial uniques. Also edit `main.ts` so boot DDL stops re-creating the old unique. Update `schema.prisma` `@@unique`. Pre-check for duplicates before creating uniques (read-only report first).
- Finance bulk: none required if `batchId` lives only in audit `changes`. An optional `FinancialRecord.batchId String?` with an index needs an additive migration.
- If the transaction-type catalog becomes tenant-scoped: add `FinanceTransactionType.tenantId`, change unique `name` to `(tenantId, name)`, and backfill. This is a larger change and needs a business decision.

##### 1.10 Security considerations

- Every bulk endpoint must authorize per target: tenant, agency grant and soft-delete. Reject the whole batch if any id is foreign, to avoid an existence oracle and partial cross-tenant writes. Return 404 rather than 403 for foreign ids, consistent with existing code.
- Cap the batch size (e.g. 200 employees or 366 dates) and rate-limit (Throttler is available: `@nestjs/throttler`).
- Idempotency key, so a double-submit cannot create duplicate money transactions.
- Use server-computed totals only. Never trust client totals.
- Monetary values: Decimal(10,2), at most 2 decimal places, an upper bound, currency allow-list.
- Audit atomicity: `TenantAuditLogService.write` swallows failures. For financial bulk, consider writing audit rows inside the same `$transaction` with `tx.auditLog.create`, or at least make audit failure observable.

##### 1.11 Regression risks

- Threading `caller` into upsert may break internal callers. Known callers: `bulkApply` (`:1863`), `bulkUpsert` (`:666`), and the harnesses in `backend/scripts/saas/phase2/attendance-*.ts`, which call `svc.bulkApply(dto, undefined)`.
- Tightening tenant filters in production can hide legacy `tenantId = NULL` attendance and employee rows (`activeTenantWhere` docs warn about this, `saas/prisma/active-tenant-where.ts:19-22`). Coordinate with the backfill (`saas:phase2-backfill-entity-tenantids`).
- Changing lock uniqueness or global-lock semantics changes payroll behavior for existing global lock rows (`scripts/saas/attendance-lock-scope-audit.ts` reports them).
- Static checks pin current code shapes and may need updating: `scripts/attendance-calc-check.mjs` (normalizer/upsert regexes), `scripts/tenant-ownership-check.mjs`, `scripts/dto-tenant-whitelist-check.mjs` (lists `backend/src/finance` and `backend/src/attendance`), `scripts/rbac-check.mjs` (finance:read gating).
- Notification volume if finance bulk reuses `create()` per row.

##### 1.12 Dependencies

`TenantAuditLogService` (`backend/src/saas/audit`), `activeTenantWhere` / `callerTenantWhere`, the `EmployeeAgencyAccess` model, `FinanceTransactionType` (Settings), `NotificationsService.notifyUsersByRoles`, `I18nExceptionFilter` + `ErrorCodes`, the frontend `apiError()` and i18n catalogs, and permission seeds (`backend/prisma/seed.ts`, `backend/prisma/sync-permissions.ts`) for any new permission key.

##### 1.13 Acceptance criteria (proposed)

1. A user with finance create rights can create one transaction of an allowed type for N (≤ cap) selected employees in one action. One record per employee is created with identical type, date, amount and currency.
2. Any target outside the caller's tenant, or outside the agency grant for agency users, rejects the batch with no rows written and no audit or notification side effects.
3. An inactive or unknown transaction type, an invalid currency, a negative amount, more than 2 decimals, or an over-max amount is rejected with coded errors (`FINANCE.*`) that are translated in all 6 locales.
4. Each created record has a `FINANCIAL_RECORD_CREATED` audit row with `batchId`, plus one batch summary audit row, all stamped with the caller's tenantId. `/finance/:id/history` shows the creation.
5. A retried request with the same idempotency key does not duplicate records.
6. Attendance: a date like `2025-02-30` is rejected. A locked month cannot be written by any path (single, bulk, bulk-apply) for that employee. Two employees can be locked in the same month.
7. An Agency Manager cannot create or bulk-apply attendance for an employee without an agency grant.
8. The UI shows the backend's per-row outcome (created/updated/skipped_locked/errors). No hard-coded English remains in the new dialogs.

##### 1.14 Required automated tests

DB-free first, because there is no jest/vitest infrastructure (see Task 2c):
- A new static check `scripts/attendance-bulk-check.mjs` (pattern of `attendance-calc-check.mjs`), plus `finance-bulk-check.mjs`. Assert that `BulkUpsertAttendanceDto` has `@ValidateNested/@Type`, that the bulk endpoints pass `req.user`, that the strict date validator exists, and that `main.ts` no longer creates `attendance_locked_periods_year_month_key`.
- An in-process ts-node unit harness, without DB (pattern of `src/saas/__validation__/runner.ts`): ValidationPipe transforms for the new DTOs (as done in this audit), date round-trip validation, amount rules, and transaction-type allow-list logic with a stubbed Prisma.
- DB-backed (staging or fixture only), extending `backend/scripts/saas/phase2/attendance-mutation-isolation.ts`, `attendance-lock-period-isolation.ts` and `finance-mutation-isolation.ts`. Cases: cross-tenant and cross-agency bulk rejection **with the pilot OFF** (the production path), lock uniqueness for two employees in the same month, Feb-30 bypass, all-or-nothing finance batch, audit rows per record and batch, idempotency.
- i18n: `npm run i18n:check-keys` after adding `errors.attendance.*`, `errors.finance.*` and `pages.finance.bulk.*`.

##### 1.15 Open business decisions

1. Does TW-026 mean finance transactions in bulk, attendance leave types in bulk, or both?
2. Should a finance bulk be all-or-nothing or partial-success with a per-row report?
3. Which entity types: EMPLOYEE only, or APPLICANT and AGENCY too? The selection source: attendance list, employees list, or a finance dashboard?
4. Same amount for everyone, or a per-row amount (CSV import)?
5. Should finance transactions respect attendance payroll locks? Should there be a separate finance period lock?
6. Should legacy global attendance locks block writes again, or be migrated to per-employee locks?
7. Should transaction types become tenant-scoped (currently global)?
8. Notifications for a bulk: one summary, or none?
9. Is a new permission (`finance:bulk-create`) needed, or is `finance:create` enough? Should Recruiter or Agency Manager ever bulk-write?
10. Remove the unused `POST /attendance/bulk`, or fix it for a multi-employee attendance bulk?
11. Should bulk-apply skip public holidays (backend calendar)? Should it support interruption fields?

