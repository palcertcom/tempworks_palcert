# 53 — Phase 4 Approved Business Decisions

| Field | Value |
|---|---|
| Authorization | "TempWorks — Phase 4: Authorized Workflow, Required Documents and Unified Notes" |
| Independent review decision | CONDITIONAL GO — authorized for development |
| Reviewed HEAD | `3802023f9ee497e6e4c3add4abe77939d7ffada1` |
| Approval date | 2026-12-05 |
| Attribution | Product owner (Phase 4 authorization) |
| Scope of approval | Development and **local** validation only. No merge, deployment, production migration, production backfill or other production operation is authorized |
| Related | `08` (register), `46` (Phase 3 decisions), `41` (Phase 2 decisions), `48` – `52` |

## Language of the authorization

> **Note (Phase 5, `58` §0).** The product owner's original decisions were expressed in Arabic, although the development authorization received by the implementation agent was in English. "English only" below describes the text the agent received; it does not mean that no approved Arabic wording exists. The distinction between the original product-owner approval and its English implementation interpretation is kept in `58`.

The authorization asks for each decision to be recorded "with their exact approved Arabic wording, faithful English interpretation, approval date and product-owner attribution".

**The authorization was received in English only. No Arabic wording of these decisions was supplied.** This register therefore records the English text as received, verbatim. It does **not** contain an Arabic version of the decisions, because a translation written here would not be the product owner's approved wording. If the product owner has an approved Arabic text, it should be added to this document as received and marked as the official wording.

This applies to the decision register only. The user-interface strings added in Phase 4 are translated into all six supported languages (en, de, sk, ru, tr, ar), and Arabic is checked right-to-left in the browser (`49` §3, check P4BR-19).

## Status vocabulary

| Status | Meaning |
|---|---|
| **Implemented** | Code is on the branch |
| **Verified** | Implemented and covered by passing HTTP tests (production-mode API) and, where listed, real-browser checks |
| **Partially remediated** | Part of the decision is implemented; the remainder is named |
| **Operationally pending** | Needs an operation that is not authorized (production migration, backfill, deployment) |
| **Blocked** | Needs a decision or approval that has not been given |

## 1.1 TW-006-SCHEMA — Contract Termination Document Relationship

**Approved wording (English, verbatim):**

> The product owner authorizes adding `terminationDocumentId` as an optional relationship on the employment contract.
>
> Requirements:
> - Preserve the existing original contract `documentId`.
> - Preserve the original contract document, file and verification history.
> - Store the termination document as an independent Document record.
> - Link the termination document through the new structured relationship.
> - Prepare a separate additive migration.
> - Validate the migration locally on isolated synthetic databases only.
>
> No production migration or historical automatic linking is authorized.

**Status: Verified (locally). The production migration is operationally pending.**
- Migration `saas_tw006_contract_termination_document`: one optional column, a unique index, a foreign key `ON DELETE SET NULL` and a CHECK that the termination document is never the contract document (`52` §2.1).
- Ending a contract with a termination file is one transaction: document row, end date, status, link and audit rows (REV-058, `48` §2).
- Tests: `40-*` (6 tests). Browser: P4BR-16. Negative control NC-07 (`49` §4).
- Historical contracts stay unlinked (NULL). The read-only report `scripts/saas/tw006/termination-link-report.sql` lists candidates for manual review. No automatic linking.

## 1.2 REV-054 — Applicant-to-Employee Conversion Integrity

**Approved wording (English, verbatim):**

> Nationality is mandatory when converting an applicant or candidate into an employee.
>
> It is not a new mandatory field during the initial application stage.
>
> Requirements:
> - Never fabricate missing nationality or other personal information.
> - Validate required employee data before conversion writes begin.
> - Return a localized controlled validation error when nationality is missing.
> - Execute conversion, employee-number allocation and associated data reassignment within one database transaction.
> - Roll back all database changes if conversion fails.
> - Preserve emergency-contact requirements under BD-27.
> - Preserve job category under BD-28.
> - Preserve notes under BD-33.

**Status: Verified.**
- Validation runs before any write. A missing nationality returns 400 `APPLICANT.CONVERT_MISSING_NATIONALITY`, localized in six languages.
- Conversion runs in one transaction with the applicant row locked: number, employee, access, documents, finance, notes, procurement rows, stage-note carry-over and audit.
- Tests: `43-*` (5 tests). Browser: P4BR-13, P4BR-14. Negative control NC-05.
- **For the product owner:** the old code invented a placeholder date of birth when one was missing. Under "never fabricate … other personal information" this placeholder was removed. A candidate without a date of birth is now refused with 400 `APPLICANT.CONVERT_MISSING_DATE_OF_BIRTH` (`P4-CONVERT-DOB-01`). This is a direct consequence of the approved wording, but it is a visible behaviour change and is flagged here for confirmation.

## 1.3 BD-41-B — Tenant-Wide Payroll Lock Enforcement

**Approved wording (English, verbatim):**

> A monthly payroll lock belonging to a tenant prevents attendance modifications for every employee of that tenant during the locked month.
>
> An employee-specific payroll lock affects only that employee.
>
> Requirements:
> - Tenant-wide and employee-specific locks must be independently enforced.
> - A tenant's lock must never affect another tenant's attendance.
> - Existing employee-specific locks remain effective.
> - Preserve tenant isolation, action permissions and audit history.
>
> The following remain pending:
> - Historical global-lock semantics.
> - Historical global-lock attribution.
> - Whether finance transactions must respect attendance payroll locks.
> - Whether finance requires separate lock records.
>
> BD-41-A and BD-41-B are partial approvals of BD-41.
>
> Do not mark all of BD-41 approved.

**Status: Verified (BD-41-B). BD-41 as a whole stays partially approved.**
- One policy (`payroll-lock.enforcement.ts`) applies to every attendance mutation and every mutating action on an attendance supporting document. It fails closed (503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE`).
- No schema change was made for BD-41-B. It uses the SEC-35 table and keys.
- Tests: `41-*` (8 tests) and the rewritten lock self-test. Browser: P4BR-17. Negative controls NC-06A and NC-06B.
- **Pending (not implemented):**
  - historical global-lock semantics and attribution;
  - finance and payroll locks;
  - separate finance lock records.

## 1.4 BD-06 — Shared and Tenant-Owned Workflow Templates

**Approved wording (English, verbatim):**

> Global workflow templates may be used by all tenants authorized to use them.
>
> Requirements:
> - Only an appropriately authorized PlatformAdmin may modify global templates.
> - Each tenant manages its own authorized workflow definitions.
> - Global-template visibility never grants access to another tenant's workflow execution data.
> - Workflow assignments, progress, approvals and notes remain isolated by tenant.
> - No implicit master-tenant authority.
> - No automatic cross-tenant data sharing.

**Status: Verified.**
- The Phase 1.2 foundations already enforced this (`29`). Phase 4 turns the two OBSERVED probes into behavioural tests (`BD06-GLOBAL-TEMPLATE-01`, `BD06-L12-PLATFORM-TENANT-FILTER-01`) and adds `BD06-EXECUTION-ISOLATION-01`.
- A tenant's change to a global template is refused with 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`.

## 1.5 BD-20 — Required Documents

**Approved wording (English, verbatim):**

> Mandatory document requirements are derived from:
> 1. The current workflow stage.
> 2. The applicable job type.
> 3. The applicable job advertisement.
>
> Use the union of these sources without duplicate document requirements.
>
> An approved/VERIFIED document satisfies its requirement only when it is:
> - Owned by the correct applicant, candidate or employee.
> - Within the authorized tenant scope.
> - Not expired.
> - Not archived.
> - Not soft-deleted.
>
> A PENDING document is in review and does not satisfy the requirement.
>
> A missing, rejected or expired document is displayed as an unsatisfied requirement, using a red visual indicator.
>
> An archived or deleted document cannot satisfy the requirement. If no other valid document exists, the requirement remains missing.
>
> Procurement tracking is separate from document verification.
>
> Approved procurement states:
> - REQUESTED.
> - APPLIED.
> - IN_PROGRESS.
> - RECEIVED.
> - CANCELLED.
>
> A procurement state must never automatically verify a document or satisfy a mandatory-document requirement.

**Status: Verified.**
- One resolver (`required-documents.resolver.ts`) is used by stage details, the board, the transition gate, the legacy employee stage gate and the requirements endpoint (`50`).
- Tests: `44-*` (7 tests), `45-*` (7 tests). Browser: P4BR-01 to P4BR-04. Negative control NC-01.

## 1.6 BD-30 — Notes on the Workflow Board

**Approved wording (English, verbatim):**

> The main Workflow Board must display the three latest notes the current principal is authorized to see for each candidate.
>
> Requirements:
> - Display notes directly within the candidate row or card.
> - Provide View All.
> - Include relevant notes from earlier stages.
> - Preserve chronological context.
> - Apply tenant scope and note permissions before selecting the latest three notes.
>
> Private notes are visible only to their author and appropriately authorized administrators of the owning tenant.
>
> Do not grant access to private notes merely because a user can read ordinary workflow data.

**Status: Verified.**
- One batched reader applies scope and privacy before the limit of three (`51` §3).
- "Appropriately authorized administrators of the owning tenant" is implemented as the **System Admin** role of the note's tenant (`51` §2). No other role gains private-note access.
- Tests: `P4-NOTE-BOARD-LATEST3-01`, `P4-NOTE-VIEWALL-01`, `P4-NOTE-PROFILE-PRIVATE-01`. Browser: P4BR-07 to P4BR-09. Negative controls NC-03A and NC-03B.

## 1.7 BD-31 — Workflow Stage Transitions

**Approved wording (English, verbatim):**

> No stage transition may bypass mandatory documents or mandatory approvals.
>
> Requirements:
> - A stage not requiring approval may be completed from the main Workflow Board by an authorized user, according to existing responsibility rules.
> - Stage skipping is prohibited.
> - A stage configured as requiring approval but lacking eligible approvers is improperly configured and cannot be completed.
> - Generic progress updates must not bypass these rules.
> - Preserve historical completed stages.
>
> Backward-transition, reopening and legacy workflow semantics not explicitly covered by this approval remain unchanged or pending.

**Status: Verified for the approved forward-transition rules. Backward transitions, reopening and other legacy semantics are unchanged and pending.**
- See `50` §3 for every path and refusal code.
- Tests: `45-*`, plus the updated `04`, `07` and `17` workflow tests. Browser: P4BR-05, P4BR-06. Negative controls NC-01 and NC-02.

## 1.8 BD-32 — Unified Notes Store

**Approved wording (English, verbatim):**

> Use the existing ProfileNote architecture as the unified notes store.
>
> Preserve:
> - Original note content.
> - Original author.
> - Original creation timestamp.
> - Last-edit metadata and historical revisions where available.
> - Workflow stage and progress source.
> - Original note identifiers or stable provenance references.
> - Attachments.
> - Tenant attribution.
> - Privacy.
> - Existing categories, priorities and statuses.
>
> The author or an appropriately authorized tenant administrator may edit or soft-delete a note.
>
> These author/administrator conditions are required in addition to applicable action permissions and tenant scope.
>
> Do not physically delete historical notes.
>
> Do not duplicate notes during migration or display.
>
> A narrowly scoped additive schema migration for unified notes is authorized for local implementation and testing only.

**Status: Implemented and verified locally. The production migration and the historical backfill are operationally pending.**
- Migration `saas_bd32_unified_profile_notes` (additive, `52` §2.2).
- Backfill script `scripts/saas/notes/stage-notes-backfill.mjs`: loopback only, dry run by default, idempotent. It was run only on synthetic databases (`52` §4).
- Until the backfill runs, historical stage notes are read through a union view without duplicates (`51` §4).
- "Historical revisions where available": no revision history exists in either store, so none could be preserved or invented. Last-edit metadata (`updatedAt`) is kept.

## 1.9 BD-33 — Preserve Notes During Lifecycle Conversion

**Approved wording (English, verbatim):**

> Notes must remain available when an Applicant becomes a Candidate.
>
> When an Applicant or Candidate becomes an Employee:
> - Preserve the notes in the Employee profile.
> - Preserve their authors.
> - Preserve timestamps.
> - Preserve attachments.
> - Preserve original workflow stage and source.
> - Preserve privacy and access restrictions.
> - Perform the reassignment within the same conversion transaction.
>
> Do not delete notes.
>
> Do not broaden access merely because the lifecycle classification changes.

**Status: Verified.**
- Tests: `P4-CONVERT-NOTES-01`, `P4-CONVERT-ROLLBACK-01`, `P4-NOTE-LEAD-TO-CANDIDATE-01`. Browser: P4BR-12, P4BR-15. Negative controls NC-04 and NC-05.

## 1.10 TW-005-SCHEMA — Document Procurement Persistence

**Approved wording (English, verbatim):**

> The product owner authorizes a narrowly scoped additional table for tracking document procurement.
>
> Requirements:
> - Use a separate persistence model.
> - Do not add procurement states to DocumentStatus.
> - Preserve existing verification and approval workflows.
> - Prepare a separate migration.
> - Validate the migration on isolated local databases only.
>
> No production migration is authorized.
>
> The approved procurement states are those listed in BD-20.
>
> Unspecified procurement transition rules and notification policies must not be silently treated as approved.

**Status: Verified locally. The production migration is operationally pending.**
- Separate table `document_procurements` with its own enum. `DocumentStatus` is unchanged, and the migration and the preflight both verify this.
- **No transition order is enforced and nobody is notified.** Any of the five approved states may be recorded; every change is audited with its previous state. Ordering rules and notifications remain **Blocked**: they were not approved and are not treated as approved (`50` §4).
- Tests: `P4-PROC-*` (3 tests). Browser: P4BR-02.

## Earlier decisions that remain binding

BD-01, BD-03, BD-05, BD-10, BD-11, BD-15 – BD-19, BD-21 – BD-29, BD-41-A, BD-43, BD-46, BD-47 and the Phase 3 dashboard aggregation decision (`46` 1.1) are unchanged and still enforced. The full suite contains their tests (`49` §1).

## Still pending (not approved)

- BD-02, BD-07, BD-08, BD-09, BD-14, BD-34 – BD-40.
- The remainder of BD-41: historical global locks, attribution, finance.
- BD-42, BD-44, BD-45, BD-48, and document retention.
- Procurement transition rules and procurement notifications (TW-005-SCHEMA, last sentence).
- Backward transitions and reopening (BD-31, last sentence).

The six OBSERVED records in the suite are BD-07, BD-08, BD-09 ×3 and BD-42. They are pending decisions and are left as observations.
