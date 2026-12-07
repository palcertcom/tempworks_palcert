# 73 — Final Requirements Acceptance Matrix: TW-001 to TW-026 (Phase 7A, engineering)

**Basis:**
- the original backlog (`01`; requirement statements quoted verbatim below);
- the traceability matrix (`02`);
- every explicitly approved decision (`41`, `46`, `53`, `58`, `66`, `77`).

**Evidence base:** the Phase 7A final regression (`72`). That covers:
- the full HTTP security suite;
- the legacy harnesses on the release-installed schema;
- the browser acceptance suites;
- the negative controls;
- migration validation.

**Status vocabulary** (Phase 7A): VERIFIED_LOCALLY, IMPLEMENTED, PARTIALLY_REMEDIATED, BLOCKED, OPERATIONALLY_PENDING.
- VERIFIED_LOCALLY means that every acceptance criterion of the **approved scope** was demonstrated on local, synthetic evidence.
- It does not mean production readiness. No requirement is production-ready until the operational gates of `76` close. Phase 7A did not inspect or change production.

Rule applied: a feature is not counted as complete because a related security test passes. Parts of an original request that are outside the approved scope are listed as such. They are not counted, and they are not hidden.

## 1. Summary

| ID | Title | Engineering status (approved scope) | Parts not covered (decision pending or excluded) | Operational status |
|---|---|---|---|---|
| TW-001 | Fix document search | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-002 | Candidate entity filter | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-003 | Document navigation context | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-004 | Preview during editing | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-005 | Required documents tracking | VERIFIED_LOCALLY | procurement transition rules / notifications (not approved) | OPERATIONALLY_PENDING (migrations TW-005, document-requirement refs; reconciliation on real data) |
| TW-006 | Contract attachment integration | VERIFIED_LOCALLY | automatic linking of historical contracts (not authorized) | OPERATIONALLY_PENDING (migration; historical link reconciliation) |
| TW-007 | Expired document counter | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-008 | Archived document management | VERIFIED_LOCALLY | retention, legal hold, destruction (BLOCKED: decision pending) | OPERATIONALLY_PENDING (release) |
| TW-009 | Document approval improvements | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (permission sync of `documents:revert-verification`) |
| TW-010 | Default employee filters | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-011 | Employee status filter | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-012 | Emergency contact | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-013 | Job categories | VERIFIED_LOCALLY | tenant-scoped category management (not approved) | OPERATIONALLY_PENDING (release) |
| TW-014 | Full-name search | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (release) |
| TW-015 | Workflow main page notes | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (note backfill) |
| TW-016 | Workflow stage transition | VERIFIED_LOCALLY (forward transitions) | backward transitions / reopening (BLOCKED: decision pending) | OPERATIONALLY_PENDING (release) |
| TW-017 | Centralized profile notes | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (BD-32 migration, historical note backfill) |
| TW-018 | Notes preservation | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (note backfill) |
| TW-019 | Note reminders | VERIFIED_LOCALLY | recurring reminders (not approved) | OPERATIONALLY_PENDING (migration `saas_twp6_3`) |
| TW-020 | Candidate appointments | VERIFIED_LOCALLY | external calendar; appointment catalog / agency access (decisions pending) | OPERATIONALLY_PENDING (migration `saas_twp6_4`) |
| TW-021 | Weekend notification restrictions | VERIFIED_LOCALLY | holidays; tenant notification rules (decisions pending) | OPERATIONALLY_PENDING (migrations; legacy deferral adoption at first start) |
| TW-022 | Expiry notification periods | VERIFIED_LOCALLY | tenant-scoped intervals (not approved) | OPERATIONALLY_PENDING (migrations) |
| TW-023 | Document-level notification controls | VERIFIED_LOCALLY | — | OPERATIONALLY_PENDING (migrations) |
| TW-024 | Workflow tenant scope | VERIFIED_LOCALLY (security closed in code; §3 isolation matrix) | BD-09 historical attribution (decision pending) | **OPERATIONALLY_PENDING** (BD-09 assessment, production configuration, final operational validation) |
| TW-025 | Document tenant visibility (KLC report) | VERIFIED_LOCALLY (security closed in code; §3 isolation matrix) | BD-09; the root cause of the original KLC report is not established on production evidence | **OPERATIONALLY_PENDING** (SEC-16 historical storage conversion, provider and CDN verification, BD-02 configuration; the KLC incident is **not** operationally resolved) |
| TW-026 | Bulk non-attendance transactions | VERIFIED_LOCALLY (P7-FINANCE-SCOPE) | bonus / payroll-exempt types (approved exclusion, 1.8); CSV bulk; global payroll locks (pending) | OPERATIONALLY_PENDING (migration `saas_twp6_5`; explicit `finance:bulk-create` grants, never automatic) |

**Engineering totals:** 26 of 26 VERIFIED_LOCALLY for their approved scope. Twelve requirements have parts outside that scope (TW-005, 006, 008, 013, 016, 019, 020, 021, 022, 024, 025, 026); the table lists them. Two of those parts are BLOCKED on pending decisions: TW-008 retention and TW-016 reopening.
**Operational totals:** 26 of 26 OPERATIONALLY_PENDING. Nothing has been released, and no production migration, backfill, grant, storage conversion or provider verification has been executed.

## 2. Records

Each record gives:
- **Request:** the original customer request (`01`, verbatim);
- **Scope:** the approved implementation scope;
- **Behaviour:** what was implemented;
- **Source:** the source code paths;
- **HTTP:** functional HTTP test evidence (test ids from `backend/test/security/tests/`);
- **Security:** security regression evidence;
- **Browser:** browser acceptance evidence, where applicable (`72` §7);
- **Migration:** migration evidence, where applicable;
- **Limits:** remaining limitations, unresolved decisions and operational prerequisites.

Frontend paths are relative to `src/app/`; backend paths to `backend/src/`.

### TW-001 — Fix document search
- **Request:** "Fix document search when a specific document type is selected. Ensure owner-name search works correctly in combination with document type, tenant, status, and other filters."
- **Scope:** BD-15, BD-16 (`41`).
- **Behaviour:** server-side owner-name search on every page, combined with type, tenant, status and entity filters; KPIs use the same predicate.
- **Source:** `documents/documents.service.ts` (`buildWhere`, `findAll`, `getKpis`); `pages/documents/DocumentsCompliance.tsx`.
- **HTTP:** `FN-DOCSRCH-*` (14, file 24).
- **Security:** search never widens the tenant scope (`BD05-SEARCH-FILTER-01`, `FN-DOCSRCH-*` cross-tenant cases).
- **Browser:** Phase 2 suite.
- **Migration:** none.
- **Limits:** none in scope.

### TW-002 — Candidate entity filter
- **Request:** "Add Candidate to the entity-type filter in Documents & Compliance."
- **Scope:** BD-17.
- **Behaviour:** Applicant and Candidate are distinguished by the existing tier.
- **Source:** `documents/dto/filter-documents.dto.ts`, `documents.service.ts`; `DocumentsCompliance.tsx`.
- **HTTP:** `FN-CAND-*` (10, file 27).
- **Security:** the same tenant predicate as the list.
- **Browser:** Phase 2.
- **Migration:** none.
- **Limits:** none.

### TW-003 — Document navigation context
- **Request:** "When a document is opened from a candidate profile, closing the document must return the user to the originating profile and tab. Evaluate extending this behavior to other entity profiles."
- **Scope:** BD-18 / BD-19 (`41`), Phase 3 completion (`45`).
- **Behaviour:** a validated return context for every profile origin and for the attendance origin; history, Back / Forward / refresh, tenant switch, and session replacement are handled.
- **Source:** `pages/documents/DocumentPreview.tsx`, `EditDocument.tsx`, the profile pages.
- **HTTP:** `FN-NAV-*` (3).
- **Security:** a context from another session or tenant is not followed.
- **Browser:** `BR3-NAV-*` (Phase 3), P4BR-18 (attendance).
- **Migration:** none.
- **Limits:** none.

### TW-004 — Preview during editing
- **Request:** "Allow users to preview the original document while editing document metadata."
- **Scope:** BD-19.
- **Behaviour:** an inline preview through the authorized file endpoint; image, PDF, unsupported type and missing file are handled; blob URLs are revoked.
- **Source:** `pages/documents/EditDocument.tsx`.
- **HTTP:** `FN-PREVIEW-*`.
- **Security:** the private storage route only (`DOCC-FILE-*`).
- **Browser:** `BR3-PREV-*`.
- **Migration:** none.
- **Limits:** none.

### TW-005 — Required documents tracking
- **Request:** "Display missing mandatory documents in red. Provide a way to record that an application for a required document has been submitted or is in progress. Keep procurement status separate from document approval status."
- **Scope:** BD-20, BD-31, TW-005-SCHEMA (`53`), P4-DOCUMENT-TYPE-ID (`58`), P6-DOCUMENT-TYPE-SCHEMA (`66`).
- **Behaviour:**
  - one resolver over stage, job type and job ad;
  - only VERIFIED documents satisfy a requirement;
  - missing documents shown in red;
  - procurement status recorded separately; it never satisfies a requirement;
  - requirements referenced by `documentTypeId`, and they survive a rename.
- **Source:**
  - `documents/required-documents.resolver.ts`, `document-requirement-refs.ts`;
  - `document-procurement/*`;
  - `components/workflow/RequirementsList.tsx`.
- **HTTP:** `P4-RD-*`, `P4-PROC-*`, `P5-RD-*`, `P6-DTREF-*` (8).
- **Security:** requirement and procurement reads are tenant-scoped.
- **Browser:** P4 suite, P6BR-16.
- **Migration:** `saas_tw005_document_procurement`, `saas_twp6_2_document_requirement_refs`. Both are validated on the release-installed schema (`69`).
- **Limits:**
  - procurement transition rules and notifications are not approved;
  - the production migration and the reconciliation report on real data are pending (`74` item 17).

### TW-006 — Contract attachment integration
- **Request:** "Make employee contract and contract termination attachments accessible from the central Documents & Compliance module without duplicating stored files unnecessarily."
- **Scope:** BD-21, TW-006-SCHEMA.
- **Behaviour:**
  - the termination file is its own document, linked by `terminationDocumentId`;
  - it never overwrites the contract's document;
  - ending a contract is atomic (REV-058);
  - a controlled 409 `CONTRACT.TERMINATION_DOCUMENT_CONFLICT` replaces the former 500 (NC-07).
- **Source:** `contracts/contracts.service.ts`, `contract-constraints.ts`; `components/employees/ContractsTimeline.tsx`.
- **HTTP:** `P3-TERM-*`, `P4-TERM-*`.
- **Security:** `P7A-NC07-DB-CHECK-01`; NC-07 caught (`72` §5).
- **Browser:** Phase 3 / 4.
- **Migration:** `saas_tw006_contract_termination_document`.
- **Limits:**
  - historical rows are not linked automatically (not authorized);
  - the production migration and the historical link reconciliation are pending (`74` item 15).

### TW-007 — Expired document counter
- **Request:** "Fix inconsistencies between the dashboard expired-document counter and the corresponding document list. Investigate whether archived or deleted documents are incorrectly included."
- **Scope:** BD-22, decision 1.1 (`46`).
- **Behaviour:**
  - one Europe/Bratislava day rule across the list, KPIs, dashboard, compliance and reports;
  - archived and deleted documents are excluded;
  - authorized multi-tenant aggregation with scope labels.
- **Source:** `documents/document-expiry.ts`, `reports/reports.service.ts`; `pages/Dashboard.tsx`.
- **HTTP:** `FN-EXPIRY-*`, `P3-DASH-*`.
- **Security:** `P3-DASH-MULTI-01`, `AGG-*`.
- **Browser:** Phase 2 / 3.
- **Migration:** none.
- **Limits:** none.

### TW-008 — Archived document management
- **Request:** "Ensure archived documents are accessible from the relevant employee or candidate profile and central document management screens. Support authorized restoration and investigate safe deletion options consistent with retention policies."
- **Scope:** BD-23 (partial).
- **Behaviour:**
  - Active / Archived / All views on every surface;
  - audited archive and restore;
  - restoring a superseded document is refused.
- **Source:** `documents/documents.service.ts`; `DocumentsCompliance.tsx`, the profile pages.
- **HTTP:** `P3-ARCH-*` (9).
- **Security:** `P3-ARCH-AUTHZ-01`, `RB-RESTORE-CROSS-01`.
- **Browser:** Phase 3.
- **Migration:** none.
- **Limits:**
  - **BLOCKED:** retention, legal hold and destruction depend on a pending decision;
  - no confidential file is physically destroyed.

### TW-009 — Document approval improvements
- **Request:** "Fix the disappearance of document owner information after approval. Provide a controlled mechanism to correct accidental document approval, subject to permissions and audit logging."
- **Scope:** BD-24.
- **Behaviour:**
  - the owner is preserved after verify / reject;
  - the revert requires `documents:revert-verification`, a reason, and creates an audit entry.
- **Source:** `documents/documents.service.ts` (`verify`, revert).
- **HTTP:** `FN-VERIFY-*`, `FN-REVERT-*`, `P3-REVERT-*`.
- **Security:** revert permission and tenant checks.
- **Browser:** Phase 2 / 3.
- **Migration:** none; the permission comes from the seed.
- **Limits:** granting the permission in production is an operational step.

### TW-010 — Default employee filters
- **Request:** "Set the default employee status filter to Active and tenant filter to All Tenants, limited to authorized tenants."
- **Scope:** BD-25, BD-05.
- **Behaviour:** Active, plus all authorized tenants; KPIs follow the filters.
- **Source:** `employees/employees.service.ts`; `pages/employees/EmployeesList.tsx`.
- **HTTP:** `FN-EMPLIST-*`.
- **Security:** `FN-EMPLIST-TENANTS-01`, `BD05-ALL-TENANTS-01`.
- **Browser:** Phase 2.
- **Migration:** none.
- **Limits:** none.

### TW-011 — Employee status filter
- **Request:** "Include Terminated in the employee status filter. Remove Inactive and Suspended from the filter without deleting historical database values or changing existing employee statuses."
- **Scope:** BD-26.
- **Behaviour:** six valid statuses; invalid values are rejected; no data is changed.
- **Source:** `employees/dto/*`, `EmployeesList.tsx`.
- **HTTP:** `FN-EMPSTATUS-*`.
- **Security:** validated query.
- **Browser:** Phase 2.
- **Migration:** none.
- **Limits:** none.

### TW-012 — Emergency contact
- **Request:** "Emergency contact information must not be required during the initial application stage. Evaluate removing this section from the initial application and collecting the information later."
- **Scope:** BD-27.
- **Behaviour:** hidden on the public form, optional for staff, required before conversion.
- **Source:** `components/applicants/ApplicantFormSteps.tsx`, `applicants/applicants.service.ts`.
- **HTTP:** `FN-EMERG-*`.
- **Security:** the public form DTO.
- **Browser:** Phase 2.
- **Migration:** none.
- **Limits:** none.

### TW-013 — Job categories
- **Request:** "Investigate the existing job category implementation and support employee filtering by job category. Confirm the exact business scope before introducing new category-management functionality."
- **Scope:** BD-28, BD-48.
- **Behaviour:**
  - a server-side filter, including No Category;
  - totals and KPIs follow it;
  - the category is copied on conversion;
  - no backfill.
- **Source:** `employees/employees.service.ts`, `EmployeesList.tsx`.
- **HTTP:** `P3-JOBCAT-*`.
- **Security:** tenant-scoped.
- **Browser:** Phase 3.
- **Migration:** none.
- **Limits:** tenant-scoped category management is not approved.

### TW-014 — Full-name search
- **Request:** "Fix employee search by first name, surname, and full name. Support partial matching, case-insensitive matching, and whitespace normalization."
- **Scope:** BD-16, BD-29.
- **Behaviour:** normalized first, last and full-name search, partial and case-insensitive; the agency scope is kept (SEC-04).
- **Source:** `employees/employees.service.ts`, `applicants/applicants.service.ts`.
- **HTTP:** `FN-EMPSRCH-*`, `FN-APPSRCH-*`.
- **Security:** `FN-EMPSRCH-MULTI-01`.
- **Browser:** Phase 2.
- **Migration:** none.
- **Limits:** none.

### TW-015 — Workflow main page notes
- **Request:** "Display previously recorded candidate notes directly on the main workflow page."
- **Scope:** BD-30.
- **Behaviour:** the latest three visible notes per row, plus View All with earlier stages; privacy is applied before the limit.
- **Source:** `pipeline/pipeline.service.ts`, `profile-notes/unified-notes.reader.ts`; `pages/pipelines/WorkflowBoardPage.tsx`.
- **HTTP:** `P4-BOARD-*`, `P4-NOTE-*`.
- **Security:** private and deleted notes are excluded (`PN-*`).
- **Browser:** Phase 4.
- **Migration:** BD-32 notes store (see TW-017).
- **Limits:** historical notes depend on the production backfill.

### TW-016 — Workflow stage transition
- **Request:** "Allow authorized users to complete a workflow stage and move the candidate to the next stage directly from the main workflow page when approval is not required. Preserve all mandatory transition conditions."
- **Scope:** BD-31.
- **Behaviour:**
  - document and approval gates on every forward path;
  - no skipping;
  - atomic approvals;
  - Complete on the board.
- **Source:** `pipeline/pipeline.service.ts`, `workflow-access.policy.ts`.
- **HTTP:** `P4-TRANSITION-*`, `REV042-*`, `P7A-E3-WORKFLOW-01`.
- **Security:** `WF-*`, legacy harness `phase263-workflow-config-isolation` (`72` §6).
- **Browser:** Phase 4.
- **Migration:** none.
- **Limits:** **BLOCKED:** backward transitions and reopening (workflow reopen decision pending).

### TW-017 — Centralized profile notes
- **Request:** "Make notes created in any workflow stage visible in the candidate's profile notes and the relevant workflow stage."
- **Scope:** BD-32.
- **Behaviour:** `profile_notes` is the single store under one note policy.
- **Source:** `profile-notes/*` (`note-access.policy.ts`, `stage-note-carryover.ts`); `components/profile-notes/ProfileNotesList.tsx`.
- **HTTP:** `P4-NOTE-*`, `P5-NOTE-*`.
- **Security:** `PN-*`, `P4-NOTE-PROFILE-PRIVATE-01`.
- **Browser:** Phase 4.
- **Migration:** BD-32 (release-installed schema).
- **Limits:** the production historical backfill is pending (`74` item 16).

### TW-018 — Notes preservation
- **Request:** "Preserve notes, authors, timestamps, source stages, history, and applicable access permissions during profile conversion throughout the recruitment lifecycle."
- **Scope:** BD-33, REV-054.
- **Behaviour:**
  - conversion is atomic;
  - notes, reminders and appointments move inside the conversion transaction, with provenance and privacy.
- **Source:** `applicants/applicants.service.ts`, `profile-notes/note-attribution.ts`.
- **HTTP:** `P4-CONVERT-*`, `P5-CONVERT-*`, `P6-REM-CONVERSION-01`, `P6-APT-CONVERSION-*`.
- **Security:** a failed conversion changes nothing.
- **Browser:** P6BR-09.
- **Migration:** none.
- **Limits:** historical notes depend on the backfill.

### TW-019 — Note reminders
- **Request:** "Support reminders associated with notes, including scheduling, assignment, completion, and cancellation. Reuse the existing notification infrastructure."
- **Scope:** BD-34.
- **Behaviour:**
  - one assignee;
  - Europe/Bratislava date and time, with DST refusal;
  - versioned delivery;
  - the assignee and the note access are revalidated at delivery.
- **Source:** `profile-notes/note-reminders.service.ts`, `note-reminder-eligibility.ts`; `components/profile-notes/NoteReminders.tsx`.
- **HTTP:** `P6-REM-*` (13).
- **Security:** NC-23; `P7A-BD08-*` recipient rules.
- **Browser:** P6BR-01..04, 09, 15, 17.
- **Migration:** `saas_twp6_3_note_reminders`.
- **Limits:** recurring reminders are not approved; the production migration is pending.

### TW-020 — Candidate appointments
- **Request:** "Support appointment management for candidates, including visa appointments, police appointments, medical appointments, and other configurable appointment types."
- **Scope:** BD-35.
- **Behaviour:**
  - appointments API, list and profile tab;
  - an optional reminder to the responsible user;
  - carried over on conversion;
  - the visa date is read-only.
- **Source:**
  - `appointments/*`;
  - `components/appointments/*`;
  - `pages/appointments/AppointmentsList.tsx`.
- **HTTP:** `P6-APT-*` (13).
- **Security:** NC-24; `P7A-E3-APPLICANT-NESTED-01`.
- **Browser:** P6BR-05..09, 17.
- **Migration:** `saas_twp6_4_appointments`.
- **Limits:**
  - external calendar is not approved;
  - the appointment catalog and agency access decisions are pending;
  - the production migration is pending.

### TW-021 — Weekend notification restrictions
- **Request:** "Prevent applicable notifications from being delivered on Saturdays and Sundays. Investigate existing scheduling behavior, time zones, deferred delivery, and necessary exceptions for transactional or security-related notifications before implementation."
- **Scope:** BD-36.
- **Behaviour:**
  - e-mail and digest are deferred to Monday 08:00 Europe/Bratislava;
  - in-app and security notifications are not deferred;
  - the legacy deferral key is adopted once (Phase 7A, `P7A-LEGACY-DEFERRAL-01`).
- **Source:** `notifications/delivery-policy.ts`, `document-digest.cron.ts`, `notification-email-worker.service.ts`.
- **HTTP:** `P5-OUTBOX-*`, `P5-DIGEST-*`, `P6-DIGEST-*`.
- **Security:** NC-09, NC-18.
- **Browser:** Phase 5.
- **Migration:** Phase 5 / 6 notification migrations.
- **Limits:** holidays and tenant notification rules are pending decisions; the production migrations are pending.

### TW-022 — Expiry notification periods
- **Request:** "Allow authorized administrators to configure document-expiry notification intervals. Investigate existing notification settings before designing new configuration models."
- **Scope:** BD-37, BD-48.
- **Behaviour:**
  - global and per-document-type intervals;
  - ledger keys per reminder and interval;
  - delivery revalidates the current configuration (REV-076: `CONFIG_CHANGED`).
- **Source:** `notifications/document-reminder-eligibility.ts`, `notifications.service.ts`; `pages/settings/ReminderDays.tsx`.
- **HTTP:** `P5-EXPIRY-*`, `P5-DEDUP-*`, `P7A-REV076-CONFIG-CHANGED-01`.
- **Security:** NC-08, NC-17.
- **Browser:** P5BR-09..12.
- **Migration:** Phase 5.
- **Limits:** tenant-scoped intervals are not approved.

### TW-023 — Document-level notification controls
- **Request:** "Support disabling notifications for specific documents. Archived documents must not generate applicable expiry notifications. Handle pending notification deliveries safely and prevent duplicate notifications."
- **Scope:** BD-38.
- **Behaviour:**
  - per-document mute;
  - archived documents are excluded;
  - the dedup ledger (AD-1 fixed);
  - `UNKNOWN` neither delivers nor is consumed.
- **Source:** `notifications/notifications.service.ts`, `document-digest.cron.ts`; `EditDocument.tsx`.
- **HTTP:** `P5-MUTE-*`, `P5-ARCHIVE-ALERTS-01`, `P6-DIGEST-*`.
- **Security:** NC-13, NC-16, NC-20, NC-30.
- **Browser:** P5BR-01..05.
- **Migration:** Phase 5 / 6.
- **Limits:** the production migrations are pending.

### TW-024 — Workflow tenant scope
- **Request:** "Investigate and correct workflow tenant filtering and isolation. Distinguish shared workflow templates from tenant-specific configuration and candidate workflow execution."
- **Scope:** BD-05, BD-06, Phase 1.2 Package B; BD-07, BD-45 (`77`).
- **Behaviour:**
  - code-level workflow read and mutate scoping (not the pilot flag);
  - global templates readable by all, modifiable only by a PlatformAdmin;
  - execution data isolated per tenant.
- **Source:** `pipeline/workflow-access.policy.ts`, `pipeline.service.ts`, `workflow/*`.
- **HTTP and security:** the §3 matrix; legacy harnesses 22 / 22 on the release-installed schema.
- **Browser:** Phase 4.
- **Migration:** none (code-level scoping).
- **Limits:**
  - BD-09 (historical attribution of conflicting rows) is a pending decision;
  - the production data assessment (`74` item 14), the production configuration and the final operational validation are pending.

### TW-025 — Document tenant visibility (KLC report)
- **Request:** "Investigate the reported visibility of KLC documents while working within TempWorks. Determine whether the behavior is authorized master-tenant access, a selected-tenant filter defect, or an actual cross-tenant security vulnerability. …" (full text in `01`).
- **Scope:** BD-01, BD-03, BD-05, BD-10, BD-46, BD-47, SEC-16 (code); BD-08, BD-45 (`77`).
- **Behaviour:**
  - no implicit master tenant;
  - server-derived scope;
  - the central document policy;
  - private storage with an authorized file proxy;
  - company-data notifications only to members holding the permission;
  - secure restore (RR-01).
- **Source:** `documents/document-access.policy.ts`, `documents.service.ts`, `common/storage/*`, `saas/*` tenant resolution, `notifications/notification-audience.ts`.
- **HTTP and security:** the §3 matrix; DR drill C3–C8 (`70`).
- **Browser:** Phase 2–6 tenant switches.
- **Migration:** none (code). The historical storage conversion is operational (SEC-16).
- **Limits:**
  - The root cause of the original KLC report needs production evidence (`74` items 8, 14, 19–21).
  - **The KLC incident is not claimed to be operationally resolved.**
  - Pending: the SEC-16 historical conversion, the provider bucket policy and CDN verification, BD-02 and BD-09.

### TW-026 — Bulk non-attendance transactions
- **Request:** "Investigate the existing bulk transaction functionality and its limitations for non-attendance transaction types. Identify supported transaction types and operations before implementing extensions. Preserve financial integrity, authorization, tenant isolation, and auditability."
- **Scope:**
  - BD-39, BD-40, BD-41-C, BD-42;
  - **P7-FINANCE-PERMISSION** and **P7-FINANCE-SCOPE** (`77` 1.7, 1.8).
- **Behaviour:**
  - Bulk creation is available for the transaction types the current financial model supports.
  - Every employee transaction counts as payroll-affecting, so payroll locks are checked on the bulk path and the individual paths, for the old and the new month (REV-072).
  - Exact `numeric(10,2)` arithmetic, row locks and the audit entry inside the transaction (REV-073).
  - The server signs the preview (`p2` HMAC token), which is bound to actor, tenant, session, request and facts (REV-075).
  - The actor is revalidated inside the transaction (REV-077).
  - `finance:bulk-create` is required from **every** actor, including the company System Admin. It is never granted automatically (REV-074).
- **Source:** `finance/bulk-financial.service.ts`, `finance-payroll-lock.ts`, `finance.service.ts`; `attendance/payroll-lock.enforcement.ts`; `pages/employees/EmployeesList.tsx` (bulk dialog).
- **HTTP:** `P6-BULK-*` (13), `P6-FIN-*`, `P7A-REV072..077-*`.
- **Security:** NC-25..29; `P7A-REV074-SYSADMIN-BULK-01`.
- **Browser:**
  - P6BR-10..14 (an explicit, temporary grant; without it the action is absent);
  - P6BR-17;
  - P7ABR-04.
- **Migration:** `saas_twp6_5_financial_batches`.
- **Limits:**
  - **No bonus support is claimed.** Bonuses owed to employees and payroll-exempt types are an approved exclusion (1.8), deferred to independent development.
  - CSV bulk import and global payroll locks are pending decisions.
  - The production migration and the explicit production grants (which need their own authorization) are pending.

## 3. TW-024 / TW-025 engineering-side isolation matrix (§8)

Each dimension is covered by negative tests that check the database or the response body, and by positive controls. All of these are part of the final suite run (`72` §2).

| Dimension | Tests (file) |
|---|---|
| Multiple tenants | `WF-BYID-CROSS-01` (04), `DOCP-MISMATCH-MUT-01` (12), `DOCC-ATT-CROSS-01` (13), `P4-TLOCK-ISOLATION-01` (41), `LOG-DETAIL-CROSS-01` (23), `REP-TENANT-CONFLICT-*` (28) |
| Users with memberships in several tenants | `BD05-MULTI-MEMBERSHIP-01` (14), `BD01-DOC-SCOPE-MATRIX-01` (13), `AGG-DEFAULT-SESSION-01` (19), `NOTIF-THIRD-TENANT-01` (22), `FN-EMPLIST-TENANTS-01` (25), `P3-DASH-MULTI-01` (30) |
| Differing tenant-specific permissions | `BD05-DIFFROLE-01`, `BD05-NOROLE-MEMBER-01`, `BD05-MEMBERSHIP-ROLE-SET-01` (14), `NOTIF-TENANT-ROLE-01` (22), `FN-EMPSRCH-MULTI-01` (24) |
| Revoked permissions and memberships | `AUTH-REVOKE-ACCESS-01`, `AUTH-REVOKE-REFRESH-01` (01), `BD07-PERMISSION-REVOKE` (08), `AGG-REVOKE-LIVE-01` (19), `REV042-REVOKE-VS-ADVANCE-01` (21), `PAY-LOCK-REVOKED-RACE-01` (29), `P7A-BD07-SYSADMIN-NO-BYPASS-01`, `P7A-REV077-ROLE-CHANGE-01` (60) |
| Tenantless principals | `ISO-NOTENANT-SESSION-01` (28), `PAY-LOCK-TENANTLESS-01` (29), `P7A-BD45-TENANTLESS-01`, `P7A-BD45-INVENTORY-01` (60), `BD05-MUTATION-NO-TENANT-01` (14) |
| Restricted platform authority | `BD01-PA-SUPPORT-READ-01`, `BD01-PA-SUPPORT-NOWRITE-01`, `BD01-PA-OPERATOR-ROLES-01` (14), `PA-ACTION-*` (19), `P6-DIGEST-SEND-ALL-AUTH-01` (48), `P7A-BD08-SEND-ALL-01` (61), `P7A-E3-*` platform-only settings (62) |
| Global workflow templates | `BD06-GLOBAL-TEMPLATE-01` (04), `BD06-L12-PLATFORM-TENANT-FILTER-01` (07), `WF-GLOBAL-READONLY-01`, `WF-GLOBAL-SHARED-CROSS-01` (17), `BD06-EXECUTION-*` (44) |
| Conflicting historical ownership | `DOCP-MISMATCH-MUT-01` (12), `DOCC-OWNER-REPORT-01` (13), `WF-INCONSISTENCY-REPORT-01` (17), `REP-TENANT-CONFLICT-01..03` (28), `LOG-NULL-TENANT-01` (23) |
| Direct-id access | `WF-BYID-CROSS-01` (04), `LOG-DETAIL-CROSS-01` (23), `NOTIF-OWN-MANAGE-01` (22), `BD05-MUTATION-BODY-TENANT-01` (14), `RB-RESTORE-CROSS-01` (06) |
| Protected documents and attachments | `DOCC-ATT-SAME-01`, `DOCC-ATT-CROSS-01`, `DOCC-ATT-PATH-01`, `DOCC-STATIC-CONF-01`, `DOCC-FILE-HIST-01` (13), `BD10-ATTENDANCE-ATTACHMENT-01`, `BD46-AVATAR-01` (15), `PN-READONLY-ATTACH-01` (18) |
| Restored confidential files | DR drill (`70`): C3 confidential documents, C4 personal images, C6 cross-tenant retrieval, C8 historical public object restored private; gate step 13 |

Operationally pending for both requirements (not engineering):
- the actual production data reconciliation (BD-09);
- the historical storage conversion (SEC-16);
- verification against the real provider and the CDN.

## 4. Phase 7A-RBAC update (2026-12-06; `80` – `86`)

**What changed for the requirements.** Phase 7A-RBAC added no TW feature. It resolved the default-role gaps that BD-07 had opened, with the final matrix (D-02, R-01 – R-11, S-1; `81`). With the **genuine default grants** (Profile B, `84`), the TW functions are reachable again by the roles that own them:
- recruiters on the pipeline board (TW-015 / TW-016);
- HR attendance, pipelines and reports (TW-003, TW-016, TW-026 reads);
- Compliance work permits and visas;
- every role's own profile, preferences and photo.

Before the final matrix, a functional regression with the default grants (`37` §8) was the reason TW items could not be accepted beyond the explicit-grant fixture. It is resolved locally (`84` §2, §4).

| Requirement | Effect of Phase 7A-RBAC | Evidence |
|---|---|---|
| TW-003, TW-016, TW-026 (attendance, workflow, bulk finance) | HR records attendance (R-07 keeps Recruiter read-only). Recruiter and HR work the pipeline (D2 scopes). Payroll locks need the explicit-only `attendance:lock` (R-02). Bulk finance needs the explicit-only `finance:bulk-create`. | `P7AR-E2-*`, `P7AR-E1-EXPLICIT-*`, `68-*`; browser P7ARBR-03/04/05/06 |
| TW-005, TW-006, TW-008, TW-009 (documents) | Finance no longer reaches document data on any surface, report sources included (R-09). Restore needs System Admin + `recycle-bin:restore` + the original record's permission (R-05). The hard-delete preview remains for System Admin / HR / Compliance. | `P7AR-R09-*`, `P7AR-R05-*`, `DOCP-RB-PREVIEW-01` |
| TW-019, TW-020 (notes, appointments) | No change. The roles that hold the module permissions keep them in the final matrix. | Profile A suite (files 50, 51) |
| TW-021 – TW-023 (notifications) | No delivery rule changed. Recipients follow the final matrix (`56` §12). | Profile A suite (files 47, 48, 61) |
| TW-024 (workflow tenant scope) | Recruiter and Compliance workflow grants open only their routes. No global-template edit. Approver rules are unchanged. | `81` §3 D2; `P7AR-R08-*` |
| TW-025 (document tenant visibility) | Two BD-05 gaps found and closed. Applicant by-id routes (`P7AR-APPLICANT-TENANT-01`, NC-44) and the deletion-request review queue (`P7AR-R10-QUEUE-TENANT-01`, NC-43) leaked across tenants while the TenantPrisma pilot was off. Neither involves documents directly; both are tenant visibility of candidate data. | `81` §10 |

Additional isolation tests, added to §3:

| Dimension | Tests |
|---|---|
| Revoked permissions and memberships | `P7AR-B4-*` (transaction-time revocation), `P7AR-D01-*` (membership removal and last administrator), `P7AR-B6-FRONTEND-CONSISTENCY-01` |
| Restricted platform authority | `P7AR-REV081-*`, `P7AR-E3-PLATFORM-*` |
| Direct-id access | `P7AR-APPLICANT-TENANT-01`, `P7AR-R10-QUEUE-TENANT-01`, `P7AR-B6-FOREIGN-TENANT-ID-01` |
| Restored authorization state | DR drill C11 (`70` §6) |

**Status after Phase 7A-RBAC.**
- The engineering statuses of §1 are unchanged: 26 VERIFIED_LOCALLY for the approved scope, with the out-of-scope parts named.
- They now hold on the **genuine default grants** as well as on the explicit-grant fixture.
- Every requirement stays **OPERATIONALLY_PENDING**.
- After an upgrade, existing installations keep their current grants. Functions that depend on a new permission (`attendance:lock`, `recycle-bin:restore` use, `tenants:manage-members`, `company-profiles:*`, `applicants:request-delete`) fail closed until an approved change set grants it (`81` §9, `74` items 29 – 33, 36).

## 5. PD-REV082-01 and Phase 7B update (2026-12-07; `87` – `94`)

- **No TW requirement changed status.** PD-REV082-01 concerns company administration (D-01), not a TW function. Its tests (`P7AR-PD082-*`, A7-17 – A7-21) run on both profiles; the TW tests of Profiles A and B stay green on `5864a0a` (`94` §2.1).
- **Phase 7B was BLOCKED** (`89`). No production data was observed, so none of the historical-data items that inform TW-006, TW-008, TW-019 – TW-023 and TW-025 (`74` items 13 – 21) has an observed result. Every requirement stays **OPERATIONALLY_PENDING**.
