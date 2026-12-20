# 50 — Workflow Required-Documents and Transition Policy

| Field | Value |
|---|---|
| Decisions | BD-20, BD-31, BD-06, TW-005-SCHEMA (`53`) |
| Code | `backend/src/documents/required-documents.resolver.ts`, `backend/src/pipeline/pipeline.service.ts`, `backend/src/workflow/workflow.service.ts`, `backend/src/document-procurement/*` |
| UI | `src/app/components/workflow/RequiredDocsBadge.tsx`, `RequirementsList.tsx`, `pages/pipelines/WorkflowBoardPage.tsx`, `WorkflowStageDetailsPage.tsx` |
| Tests | `44-phase4-required-documents`, `45-phase4-transitions`, updated `04`, `07`, `17`; browser P4BR-01 – 06 |

## 1. One resolver

Before Phase 4 there were five unrelated "required documents" sources, and each screen evaluated them differently (`42` §7). Archived documents also satisfied stage requirements.

Phase 4 has **one** function, `resolveRequiredDocuments(db, subjects)`. Every consumer calls it, so they agree by construction:
- stage details;
- the workflow board badge;
- the forward-transition gate;
- the legacy employee stage gate (`documents.service.ts`, `workflow.service.ts`);
- `GET /document-procurements/requirements`.

The resolver is batched: one call resolves a whole board.

### 1.1 Sources (union, no duplicates)

| Source | Where it is read | Kind |
|---|---|---|
| Current workflow stage | `workflow_stage_required_docs` with `isRequired = true` | `STAGE` |
| Legacy stage template (old pipeline only) | `StageTemplate.requirementsDocuments` (names) | `STAGE_TEMPLATE` |
| The person's job type | `JobType.requiredDocuments` (names) | `JOB_TYPE` |
| The person's job ad | `JobAd.requiredDocuments` (JSON names); only an ad of the person's tenant or a global ad | `JOB_AD` |

- A requirement is keyed by document type.
- Names are matched to document types case-insensitively; document-type names are unique.
- A document type required by two sources appears **once**, with **both** sources listed (provenance).
- A name that matches no live document type is **kept** as `UNRESOLVED` and shown as missing. It is never dropped silently.
- A job ad of another tenant is ignored (`P4-RD-FOREIGN-AD-01`).

### 1.2 States

| State | Rule | Display |
|---|---|---|
| `SATISFIED` | A **VERIFIED** document of that type that is (1) owned by the person (`entityType` + `entityId`), (2) of the person's tenant (or unstamped), (3) not expired, (4) not archived, (5) not soft-deleted | green |
| `IN_REVIEW` | No satisfying document, but a live **PENDING** one. **Does not satisfy** | amber, "in review" |
| `MISSING` / `NONE` | Nothing on file | **red** |
| `MISSING` / `REJECTED` | The latest document of that type is rejected | **red** |
| `MISSING` / `EXPIRED` | The latest document is expired (Europe/Bratislava rule of `document-expiry.ts`; a stored `EXPIRED` status counts too) | **red** |
| `MISSING` / `UNRESOLVED` | The required name matches no document type | **red** |

- `complete` is true only when **every** requirement is `SATISFIED`.
- An archived or deleted document never counts, even if it is VERIFIED. If no other valid document exists, the requirement stays missing (`P4-RD-STATES-01`).

### 1.3 Procurement is information only

The procurement state (`REQUESTED`, `APPLIED`, `IN_PROGRESS`, `RECEIVED`, `CANCELLED`) is attached to each requirement for display. **No procurement state verifies a document or satisfies a requirement.**
- `P4-PROC-NEVER-SATISFIES-01`: every state is recorded in turn, and the requirement stays missing and the transition is refused.
- Browser P4BR-02: `APPLIED` is shown next to a red requirement.

`RECEIVED` is labelled "Received (not verified)" in the UI so that nobody reads it as verification.

## 2. Procurement tracking (TW-005-SCHEMA)

| Item | Behaviour |
|---|---|
| Table | `document_procurements` (`52` §2.3). One row per (owner type, owner, document type) |
| Owners | `APPLICANT` (applicant or candidate) and `EMPLOYEE` only (CHECK constraint and DTO) |
| Tenant | The owner's authoritative tenant, resolved server-side. An owner without a resolvable tenant cannot be tracked (`PROCUREMENT.OWNER_TENANT_UNRESOLVED`; fail closed) |
| Read | `GET /document-procurements?ownerType=&ownerId=` and `GET /document-procurements/requirements?ownerType=&ownerId=`: `documents:read` plus the document policy's owner check |
| Write | `PUT /document-procurements`: the document `update` capability for the owner type and the owner attach check of the document policy, re-checked inside the write transaction |
| Audit | Every change writes an audit row with the previous and the new state, in the same transaction |
| Conversion | Rows move from the applicant to the new employee inside the conversion transaction (own tenant only; `P4-PROC-CONVERSION-01`) |
| Isolation | Another tenant cannot read or write a person's rows (`P4-PROC-ISOLATION-01`) |

**Not implemented, because it is not approved:**
- **Transition rules:** any of the five states may be set from any state. No order is enforced.
- **Notifications:** nobody is notified of a procurement change.

The authorization says these "must not be silently treated as approved". They are listed as pending in `53` and `08`.

## 3. Transition policy (BD-31)

"No stage transition may bypass mandatory documents or mandatory approvals."

### 3.1 The forward gate

Every **forward** transition calls one gate, in its own database transaction:

1. **Approvals.** A stage with approvers needs the configured number of approvals from approvers who are members of the assignment's tenant (`ANY` / `ALL` / `minApprovals`). Otherwise the transition is refused with 403 `WORKFLOW.APPROVAL_PENDING`.
2. **Eligible approvers.** A stage with `requiresApproval` that has **no eligible approver** (none configured, or none a member of the tenant) is improperly configured and cannot be completed. It is refused with 409 `WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS`, whose message names the stage.
3. **Responsibility.** The existing rule is unchanged: if the stage has responsible users and is not "any responsible", only they may move the candidate (403 `WORKFLOW.RESPONSIBLE_ONLY`).
4. **Mandatory documents.** The resolver runs inside the transaction. If anything is not `SATISFIED`, the transition is refused with 409 `WORKFLOW.REQUIRED_DOCUMENTS_MISSING`. The error carries the stage name, the count and a structured `missing` list.
   - The satisfying documents are then locked `FOR SHARE` and re-checked. A concurrent archive, delete or revert cannot slip between the decision and the commit (`P4-TRANSITION-DOC-RACE-01`).

### 3.2 Paths covered

| Path | Before Phase 4 | Phase 4 |
|---|---|---|
| `POST /workflows/…/advance` (advance to a stage) | Approval gate; no documents | Full gate; a jump over open stages is refused (`WORKFLOW.STAGE_SKIP_NOT_ALLOWED`) |
| `PATCH` progress → `COMPLETED` | Gated like advance since Phase 1.2 | Full gate |
| `PATCH` progress → `SKIPPED` | Gated like advance | **Refused**: 409 `WORKFLOW.STAGE_SKIP_NOT_ALLOWED` (stage skipping is prohibited) |
| Board **Complete stage** (`POST /workflows/progress/:progressId/complete`, new) | — | The server picks the next active stage by order, so skipping is impossible by construction. On a final stage it completes the stage (and the assignment). Full gate. Applied only if the candidate is still in that stage, so a double click moves exactly once (`P4-BOARD-COMPLETE-RULES-01`) |
| Legacy stage-template auto-complete | Completed stages without approvals or actions | No longer bypasses approvals or required actions (`P4-LEGACY-AUTOCOMPLETE-01`) |
| Legacy employee stage gate | Own document rule (archived counted) | Uses the resolver |

**Historical rows are preserved.** Existing `COMPLETED` and `SKIPPED` progress rows are not changed or re-validated. Only new writes are gated.

### 3.3 What is unchanged (pending)

Backward transitions (moving a candidate to an earlier stage), reopening a completed stage, and other legacy workflow semantics are **unchanged**. The authorization keeps them "unchanged or pending". They keep the pre-Phase-4 rules, which are the Phase 1.2 / 1.3 gate without the documents check.

### 3.4 User interface

- **Board.** Each candidate row shows a required-documents badge (red when incomplete), the three latest notes, View All, Add note, and one action:
  - On a stage **without** approval: a **Complete stage** button. It is disabled with a localized tooltip while mandatory documents are incomplete.
  - On a stage **with** approval: a "requires approval" label in the stage column and a link to the stage page, where approvers decide. Approval stages are never completed from the board.
  - The server decides in every case; a refusal (for example responsibility, or a concurrent move) is shown under the row with its localized message (P4BR-05).
- **Stage details.** Lists each requirement with its sources, state, reason, expiry and procurement state (P4BR-01 – 04).
- **Candidate profile, Workflow tab.** A refusal such as "requires approval but has no eligible approver" is shown as a toast with the stage name (P4BR-06).
- **Board Advance dialog.** It now shows a refused transition with its localized message instead of swallowing it.
  - Finding: this dialog has **no opener** on the current board (`setAdvanceState` is never called with a value), so it is dead code. It is kept because removing it is outside the approved scope. It should be removed or wired in Phase 5.
- **Languages.** All new strings are in en, de, sk, ru, tr and ar. Arabic is checked right-to-left (P4BR-19).

## 4. Global templates (BD-06)

- A global workflow template (`tenantId` NULL) is readable and assignable by every tenant.
- Only a PlatformAdmin with the platform-configuration authority may change it. Tenants get 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`.
- Assignments, progress, approvals and notes of a shared template are tenant-stamped and isolated. `BD06-EXECUTION-ISOLATION-01`: two tenants on one global template each see only their own candidates.
- There is no master tenant and no automatic sharing.

## 5. Known limits

- The resolver reads `JobType.requiredDocuments` and `JobAd.requiredDocuments` as **names**. A renamed document type therefore turns into `UNRESOLVED` (shown red, never dropped). Moving these lists to type ids is a schema change that was not authorized.
- `DocumentType.required` (a global "always required" flag) is **not** a BD-20 source and is not used by the resolver. The approved sources are stage, job type and job ad.
- A document is "of the person's tenant" when its tenant stamp equals the person's effective tenant or is NULL (unstamped legacy rows). Unstamped rows exist only where the historical backfill of `documents.tenantId` has not run (BD-09, pending).
