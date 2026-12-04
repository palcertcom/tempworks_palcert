# 01 — Requirements Backlog

Inspected commit: `63527e88f8b4b93c02cddeb78912b69be2028526`. This backlog restates the 26 requirements of the initial scope exactly as the product owner wrote them, and adds the Phase 0 classification, the proposed target phase and the priority. The evidence for every classification is in `02-REQUIREMENTS-TRACEABILITY-MATRIX.md`.

Priority legend:
- **Critical path:** security or tenant isolation; blocks other phases.
- **High:** a customer-visible defect or a data-integrity problem.
- **Medium:** functional improvement.

## 1. Summary

| ID | Area | Title | Phase 0 status (primary) | Secondary | Target phase | Priority | Depends on |
|---|---|---|---|---|---|---|---|
| TW-001 | Documents and Compliance | Fix Document Search | `CONFIRMED_BUG` | + PARTIALLY_IMPLEMENTED (field text search works) | 2 | High | TW-025, TW-002 |
| TW-002 | Documents and Compliance | Candidate Entity Filter | `NEW_FEATURE_REQUIRED` | + BUSINESS_CLARIFICATION (meaning of "Applicant") | 3 | Medium | TW-001 |
| TW-003 | Documents and Compliance | Document Navigation Context | `NEW_FEATURE_REQUIRED` | — | 3 | Medium | TW-004 |
| TW-004 | Documents and Compliance | Document Preview During Editing | `NEW_FEATURE_REQUIRED` | — | 3 | Medium | TW-025 (file proxy), TW-003 |
| TW-005 | Documents and Compliance | Required Documents Tracking | `PARTIALLY_IMPLEMENTED` | + NEW_FEATURE (procurement status) + BUSINESS_CLARIFICATION (source of "mandatory") | 3 | High | TW-016, TW-006 |
| TW-006 | Documents and Compliance | Contract Attachment Integration | `PARTIALLY_IMPLEMENTED` | + CONFIRMED_BUG (termination doc overwrites contract link) | 2 (bug) / 3 (integration) | Medium | TW-005, TW-008 |
| TW-007 | Documents and Compliance | Expired Document Counter | `CONFIRMED_BUG` | — | 2 | High | TW-008, TW-025 |
| TW-008 | Documents and Compliance | Archived Document Management | `PARTIALLY_IMPLEMENTED` | + NEW_FEATURE / BUSINESS_CLARIFICATION (retention, deletion) | 3 | Medium | TW-007, TW-023, TW-025 |
| TW-009 | Documents and Compliance | Document Approval Improvements | `CONFIRMED_BUG` | owner loss = CONFIRMED_BUG; controlled revert = NEW_FEATURE_REQUIRED | 2 (owner bug) / 3 (revert) | High | TW-016 (stage auto-complete), SEC-02 |
| TW-010 | Employees and Applicants | Default Employee Filters | `PARTIALLY_IMPLEMENTED` | + BUSINESS_CLARIFICATION ("All Tenants" for non-platform users) | 2 | Medium | TW-011, TW-024/025 (tenant semantics) |
| TW-011 | Employees and Applicants | Employee Status Filter | `CONFIRMED_BUG` | — | 2 | Medium | TW-010 |
| TW-012 | Employees and Applicants | Emergency Contact | `NEW_FEATURE_REQUIRED` | + BUSINESS_CLARIFICATION (remove vs optional, where to collect later) | 2 | Medium | TW-018 (conversion) |
| TW-013 | Employees and Applicants | Job Categories | `PARTIALLY_IMPLEMENTED` | + BUSINESS_CLARIFICATION (taxonomy, tenant scope) | 2 | Medium | TW-011 (shared filter DTO) |
| TW-014 | Employees and Applicants | Full-Name Search | `CONFIRMED_BUG` | — | 2 (after the Phase 1 scope fix SEC-04) | High | SEC-04 |
| TW-015 | Workflow, Notes and Appointments | Workflow Main Page Notes | `PARTIALLY_IMPLEMENTED` | — | 4 | Medium | TW-017, TW-024 |
| TW-016 | Workflow, Notes and Appointments | Workflow Stage Transition | `PARTIALLY_IMPLEMENTED` | + CONFIRMED_BUG (approval bypass, non-atomic transition, required docs not enforced) | 4 | High | TW-024, TW-015, TW-005 |
| TW-017 | Workflow, Notes and Appointments | Centralized Profile Notes | `PARTIALLY_IMPLEMENTED` | — | 4 | Medium | TW-018, TW-015, TW-024 |
| TW-018 | Workflow, Notes and Appointments | Notes Preservation | `CONFIRMED_BUG` | — | 4 | High | TW-017 |
| TW-019 | Workflow, Notes and Appointments | Note Reminders | `NEW_FEATURE_REQUIRED` | — | 6 | Medium | TW-017, TW-018, TW-021 |
| TW-020 | Workflow, Notes and Appointments | Candidate Appointments | `NEW_FEATURE_REQUIRED` | — | 6 | Medium | TW-018, TW-019, TW-024 |
| TW-021 | Notifications | Weekend Notification Restrictions | `NEW_FEATURE_REQUIRED` | — | 5 | Medium | TW-022, TW-023 (shared scheduler changes) |
| TW-022 | Notifications | Expiry Notification Periods | `PARTIALLY_IMPLEMENTED` | — | 5 | Medium | TW-021, TW-023 |
| TW-023 | Notifications | Document-Level Notification Controls | `PARTIALLY_IMPLEMENTED` | + CONFIRMED_BUG (dedup never matches, AD-1) | 5 (AD-1 fix in 2) | High | TW-008, TW-022 |
| TW-024 | Multi-Tenancy and Security | Workflow Tenant Scope | `CONFIRMED_BUG` | security (cross-tenant workflow reads/mutations in production) | 1 | Critical path | SEC-03 |
| TW-025 | Multi-Tenancy and Security | Document Tenant Scope | `CONFIRMED_BUG` | root cause of the specific customer report = NOT_YET_VERIFIED; master-tenant semantics = BUSINESS_CLARIFICATION | 1 | Critical path | SEC-01..SEC-08, SEC-11..SEC-16 |
| TW-026 | Attendance and Transactions | Bulk Non-Attendance Transactions | `BUSINESS_CLARIFICATION_REQUIRED` | + CONFIRMED_BUG (`POST /attendance/bulk` always 400; lock key collision) | 6 (bugs in 2 / security gating in 1) | Medium | SEC-10, SEC-22 |

### Classification totals (primary status)

| Status | Count | Requirements |
|---|---|---|
| `ALREADY_IMPLEMENTED` | 0 | — |
| `PARTIALLY_IMPLEMENTED` | 10 | TW-005, TW-006, TW-008, TW-010, TW-013, TW-015, TW-016, TW-017, TW-022, TW-023 |
| `CONFIRMED_BUG` | 8 | TW-001, TW-007, TW-009, TW-011, TW-014, TW-018, TW-024, TW-025 |
| `NEW_FEATURE_REQUIRED` | 7 | TW-002, TW-003, TW-004, TW-012, TW-019, TW-020, TW-021 |
| `BUSINESS_CLARIFICATION_REQUIRED` | 1 | TW-026 |
| `NOT_YET_VERIFIED` | 0 | — |

`ALREADY_IMPLEMENTED` = 0: no requirement is fully satisfied by the current code. `NOT_YET_VERIFIED` = 0 as a primary status, but individual facts are still unverified. Most importantly, the root cause of the specific TW-025 customer report depends on production data and configuration (see `04`).

Several requirements also contain **confirmed bugs** in one of their paths (TW-006, TW-016, TW-023, TW-026); they are counted under their primary status above and are listed in `03-CURRENT-IMPLEMENTATION-AUDIT.md` §5.

## 2. Requirement statements (verbatim)


### A. Documents and Compliance

#### TW-001: Fix Document Search

> Fix document search when a specific document type is selected. Ensure owner-name search works correctly in combination with document type, tenant, status, and other filters.

- Phase 0 status: `CONFIRMED_BUG` + PARTIALLY_IMPLEMENTED (field text search works)
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-001.

#### TW-002: Candidate Entity Filter

> Add Candidate to the entity-type filter in Documents & Compliance.

- Phase 0 status: `NEW_FEATURE_REQUIRED` + BUSINESS_CLARIFICATION (meaning of "Applicant")
- Target phase: 3. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-002.

#### TW-003: Document Navigation Context

> When a document is opened from a candidate profile, closing the document must return the user to the originating profile and tab. Evaluate extending this behavior to other entity profiles.

- Phase 0 status: `NEW_FEATURE_REQUIRED` 
- Target phase: 3. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-003.

#### TW-004: Document Preview During Editing

> Allow users to preview the original document while editing document metadata.

- Phase 0 status: `NEW_FEATURE_REQUIRED` 
- Target phase: 3. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-004.

#### TW-005: Required Documents Tracking

> Display missing mandatory documents in red. Provide a way to record that an application for a required document has been submitted or is in progress. Keep procurement status separate from document approval status.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + NEW_FEATURE (procurement status) + BUSINESS_CLARIFICATION (source of "mandatory")
- Target phase: 3. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-005.

#### TW-006: Contract Attachment Integration

> Make employee contract and contract termination attachments accessible from the central Documents & Compliance module without duplicating stored files unnecessarily.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + CONFIRMED_BUG (termination doc overwrites contract link)
- Target phase: 2 (bug) / 3 (integration). Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-006.

#### TW-007: Expired Document Counter

> Fix inconsistencies between the dashboard expired-document counter and the corresponding document list. Investigate whether archived or deleted documents are incorrectly included.

- Phase 0 status: `CONFIRMED_BUG` 
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-007.

#### TW-008: Archived Document Management

> Ensure archived documents are accessible from the relevant employee or candidate profile and central document management screens. Support authorized restoration and investigate safe deletion options consistent with retention policies.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + NEW_FEATURE / BUSINESS_CLARIFICATION (retention, deletion)
- Target phase: 3. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-008.

#### TW-009: Document Approval Improvements

> Fix the disappearance of document owner information after approval. Provide a controlled mechanism to correct accidental document approval, subject to permissions and audit logging.

- Phase 0 status: `CONFIRMED_BUG` owner loss = CONFIRMED_BUG; controlled revert = NEW_FEATURE_REQUIRED
- Target phase: 2 (owner bug) / 3 (revert). Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-009.


### B. Employees and Applicants

#### TW-010: Default Employee Filters

> Set the default employee status filter to Active and tenant filter to All Tenants, limited to authorized tenants.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + BUSINESS_CLARIFICATION ("All Tenants" for non-platform users)
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-010.

#### TW-011: Employee Status Filter

> Include Terminated in the employee status filter. Remove Inactive and Suspended from the filter without deleting historical database values or changing existing employee statuses.

- Phase 0 status: `CONFIRMED_BUG` 
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-011.

#### TW-012: Emergency Contact

> Emergency contact information must not be required during the initial application stage. Evaluate removing this section from the initial application and collecting the information later.

- Phase 0 status: `NEW_FEATURE_REQUIRED` + BUSINESS_CLARIFICATION (remove vs optional, where to collect later)
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-012.

#### TW-013: Job Categories

> Investigate the existing job category implementation and support employee filtering by job category. Confirm the exact business scope before introducing new category-management functionality.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + BUSINESS_CLARIFICATION (taxonomy, tenant scope)
- Target phase: 2. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-013.

#### TW-014: Full-Name Search

> Fix employee search by first name, surname, and full name. Support partial matching, case-insensitive matching, and whitespace normalization.

- Phase 0 status: `CONFIRMED_BUG` 
- Target phase: 2 (after the Phase 1 scope fix SEC-04). Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-014.


### C. Workflow, Notes and Appointments

#### TW-015: Workflow Main Page Notes

> Display previously recorded candidate notes directly on the main workflow page.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` 
- Target phase: 4. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-015.

#### TW-016: Workflow Stage Transition

> Allow authorized users to complete a workflow stage and move the candidate to the next stage directly from the main workflow page when approval is not required. Preserve all mandatory transition conditions.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + CONFIRMED_BUG (approval bypass, non-atomic transition, required docs not enforced)
- Target phase: 4. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-016.

#### TW-017: Centralized Profile Notes

> Make notes created in any workflow stage visible in the candidate's profile notes and the relevant workflow stage.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` 
- Target phase: 4. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-017.

#### TW-018: Notes Preservation

> Preserve notes, authors, timestamps, source stages, history, and applicable access permissions during profile conversion throughout the recruitment lifecycle.

- Phase 0 status: `CONFIRMED_BUG` 
- Target phase: 4. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-018.

#### TW-019: Note Reminders

> Support reminders associated with notes, including scheduling, assignment, completion, and cancellation. Reuse the existing notification infrastructure.

- Phase 0 status: `NEW_FEATURE_REQUIRED` 
- Target phase: 6. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-019.

#### TW-020: Candidate Appointments

> Support appointment management for candidates, including visa appointments, police appointments, medical appointments, and other configurable appointment types.

- Phase 0 status: `NEW_FEATURE_REQUIRED` 
- Target phase: 6. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-020.


### D. Notifications

#### TW-021: Weekend Notification Restrictions

> Prevent applicable notifications from being delivered on Saturdays and Sundays. Investigate existing scheduling behavior, time zones, deferred delivery, and necessary exceptions for transactional or security-related notifications before implementation.

- Phase 0 status: `NEW_FEATURE_REQUIRED` 
- Target phase: 5. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-021.

#### TW-022: Expiry Notification Periods

> Allow authorized administrators to configure document-expiry notification intervals. Investigate existing notification settings before designing new configuration models.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` 
- Target phase: 5. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-022.

#### TW-023: Document-Level Notification Controls

> Support disabling notifications for specific documents. Archived documents must not generate applicable expiry notifications. Handle pending notification deliveries safely and prevent duplicate notifications.

- Phase 0 status: `PARTIALLY_IMPLEMENTED` + CONFIRMED_BUG (dedup never matches, AD-1)
- Target phase: 5 (AD-1 fix in 2). Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-023.


### E. Multi-Tenancy and Security

#### TW-024: Workflow Tenant Scope

> Investigate and correct workflow tenant filtering and isolation. Distinguish shared workflow templates from tenant-specific configuration and candidate workflow execution.

- Phase 0 status: `CONFIRMED_BUG` security (cross-tenant workflow reads/mutations in production)
- Target phase: 1. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-024.

#### TW-025: Document Tenant Scope

> Investigate the reported visibility of KLC documents while working within TempWorks. Determine whether the behavior is authorized master-tenant access, a selected-tenant filter defect, or an actual cross-tenant security vulnerability. Do not assume that cross-tenant access is either authorized or unauthorized without examining the existing architecture and business rules. Validate listing, searching, previewing, downloading, editing, approval, archiving, deletion, reporting, and notification paths.

- Phase 0 status: `CONFIRMED_BUG` root cause of the specific customer report = NOT_YET_VERIFIED; master-tenant semantics = BUSINESS_CLARIFICATION
- Target phase: 1. Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-025.


### F. Attendance and Transactions

#### TW-026: Bulk Non-Attendance Transactions

> Investigate the existing bulk transaction functionality and its limitations for non-attendance transaction types. Identify supported transaction types and operations before implementing extensions. Preserve financial integrity, authorization, tenant isolation, and auditability.

- Phase 0 status: `BUSINESS_CLARIFICATION_REQUIRED` + CONFIRMED_BUG (`POST /attendance/bulk` always 400; lock key collision)
- Target phase: 6 (bugs in 2 / security gating in 1). Details: `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` § TW-026.

