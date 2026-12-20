# 33 — Phase 1.3 Independent Review Corrections (REV-038 – REV-044)

| Field | Value |
|---|---|
| Authorization | TempWorks — Phase 1.3: Remaining Security Remediation (independent review decision **CONDITIONAL GO**) |
| Branch | `claude/tempworks-software2-improvements` (PR #1: draft, open, unmerged) |
| Baseline / reviewed HEAD | `63527e88` / `87311a84` |
| Binding decisions used | BD-01, BD-03, BD-05, BD-10, BD-11, BD-43, BD-46, BD-47. Every other decision stays **pending** |
| Related | `34` (implementation), `35` (test results), `36` (release gate), `37` (functional readiness), `31` (approved decisions), `32` (image and response policy) |

Status vocabulary: **CLOSED_IN_CODE** (fixed and tested on the branch; nothing deployed), **PARTIALLY_REMEDIATED**, **OPEN**, **BLOCKED** (needs a pending decision or an operational step). Code closure is never production closure.

## 1. Summary

| Finding | Subject | Status | Commit(s) | Evidence |
|---|---|---|---|---|
| REV-038 | BD-05 completed: server-derived authorized tenant sets with per-tenant capability evaluation | **CLOSED_IN_CODE** for documents (list, KPIs), employees (list, export), applicants / candidates (list, exports, bulk actions); other aggregate endpoints refuse `tenantScope=all` explicitly. The tenant dashboard aggregation is **PARTIALLY_REMEDIATED** (refused, not aggregated) | `f72c0f3`, `350a997` | `19-tenant-aggregation-platform-actions` (16 tests) |
| REV-039 | Operation-specific platform authority (not the HTTP method) | **CLOSED_IN_CODE** | `f72c0f3` | `PA-ACTION-*` (4 tests) |
| REV-040 | Complete confidential response protection (BD-47) | **CLOSED_IN_CODE** | `babde52` | `20-confidential-responses` (4 tests), `selftest/confidential-locators` (10 shapes) |
| REV-041 | Every workflow transition condition verified and preserved | **CLOSED_IN_CODE** for the conditions that exist; the open stage rules are **BLOCKED by BD-31** and documented, not invented (§5). TW-016 is **not** complete | — (verification; no code change needed) | §5; tests listed there |
| REV-042 | Atomic approval decisions sharing the transition locks | **CLOSED_IN_CODE** | `aef7776` | `21-workflow-approval-concurrency` (4 deterministic tests) |
| REV-043 | Legacy workflow / pipeline harnesses updated to the approved semantics | **CLOSED_IN_CODE**: 8 / 8 workflow / pipeline harnesses exit 0 on an isolated fixture; each changed expectation commented with its BD and classified (`35` §4.2); no regression. Attendance / audit-log legacy harnesses diverge intentionally and are not updated (`35` §4.3, follow-up) | `fed807d` | isolated fixture run, `35` §4 |
| REV-044 | REV-037 = Confidential File References = BD-47 | **CLOSED_IN_CODE** (documentation correction) | `7f9ee6f` | docs 04, 27, 28, PROGRESS |

## 2. REV-038 — authorized tenant aggregation (BD-05 completed)

**Problem.** Phase 1.2 implemented BD-05 for single-tenant sessions. A user with several ACTIVE memberships could select "All tenants", and the server aggregated over the membership list without checking, tenant by tenant, that the endpoint's capability was held there.

**Correction** (`backend/src/auth/tenant-authority.ts`, guards and the affected services):
- The **authorized tenant set** of a request is derived on the server: the ACTIVE memberships (and the home tenant) in which the caller's **tenant role** holds the endpoint's permission. Each tenant is evaluated separately; a role held in tenant A grants nothing in tenant B.
- An explicit `?tenantId=` selection **narrows** the set; a selection outside it is refused (`TENANT.SELECTION_NOT_AUTHORIZED`). It never widens.
- REMOVED or SUSPENDED memberships drop out immediately (re-checked per request; `AGG-REVOKED-01`, `AGG-REVOKE-LIVE-01`).
- Lists, counts, pagination and exports use the same set (`AGG-PAGINATION-01`, `AGG-EXPORT-SCOPE-01`).
- **Mutations** never use the set: they need the explicit session tenant (BD-03; `AGG-MUTATION-EXPLICIT-01`).
- Endpoints that cannot aggregate refuse `tenantScope=all` with `TENANT.AGGREGATE_NOT_SUPPORTED` (`AGG-NOT-SUPPORTED-01`) instead of silently falling back.

**Defects found and fixed on the way:** the applicant list and exports ignored the session tenant; the employee export by id list had no tenant scope; applicant bulk actions were unscoped and allowed a cross-tenant agency assignment; applicant bulk delete required no delete capability.

**Frontend.** `useSuperUserTenantFilter({ aggregate: true })` shows the tenant filter to any user with more than one authorized tenant, not only to SUPER. `tenant-filter-check` was updated for the options argument (`350a997`); its output is again identical to the Phase 1.2 baseline.

**Residual.** The dashboard (`/reports/dashboard`) refuses an aggregate request (400) rather than aggregating: **PARTIALLY_REMEDIATED**. An aggregating dashboard is a functional item (TW-007), not a security gap.

## 3. REV-039 — operation-specific platform authority

**Problem.** Phase 1.2 mapped "read" to the HTTP method: a platform SUPPORT principal (read-only) could run state-changing GET handlers, and POST read endpoints required OPERATOR.

**Correction.** Each platform-reachable handler declares its operation (`@PlatformAction(level)` / `@PlatformOnly(level)`); `RolesGuard` compares the PlatformAdmin level with the declared operation:
- **SUPPORT**: reads, including POST reads (report preview / run / export, bulk download);
- **OPERATOR**: mutations, including GET handlers that write (compliance alert generation), approvals and restore;
- **SUPER**: permanent deletion and platform-wide destructive actions.

BD-07 (AND/OR of `@Roles` and `@RequirePermission`) is **not** changed. Tests: `PA-ACTION-GET-MUTATION-01`, `PA-ACTION-POST-READ-01`, `PA-ACTION-BULK-DELETE-01`, `PA-ACTION-BULK-MIXED-01`.

## 4. REV-040 — complete confidential response protection (BD-47)

The response sanitiser (`backend/src/common/storage/confidential-locators.ts`, a global interceptor plus a `res.json` hook for handlers that bypass interceptors) now covers:

| Shape | Behaviour |
|---|---|
| Nested objects and arrays, arrays of locator strings | Locator fields removed; `hasFile` flags kept |
| Locators inside free text (notes, messages, descriptions) | Replaced by `[file]`; stored text unchanged |
| Audit records (nested change sets, serialised JSON) | Sanitised in the list, the detail and the CSV export |
| Historical or unknown storage hosts, bare storage keys | Treated as confidential |
| Recursion limit | A subtree past the limit is dropped, never returned unsanitised |
| Custom serialisation (`res.json`, streamed reports) | Covered by the hook; report exports sanitised before rendering |
| Error payloads | Sanitised like successful responses |
| Logo fields (`logoUrl`) | Returned only when they point to an approved public asset; a confidential locator in a logo field is removed |

Stored values are never rewritten (backup, purge and internal reads keep the locator). Tests: `REV040-FREE-TEXT-01`, `REV040-AUDIT-NESTED-01`, `REV040-LOGO-VALIDATED-01`, `REV040-UNKNOWN-HOST-01`, and the 10-shape component self-test.

## 5. REV-041 — workflow transition conditions (verified; BD-31 pending)

Every condition that exists today was re-verified in `pipeline.service.ts` and is preserved by the Phase 1.2 / 1.3 changes. No semantics were invented.

| # | Condition | Where | Applies to | Test evidence |
|---|---|---|---|---|
| C1 | The assignment is reachable by the caller (tenant gate before any write) | `findCandidateAssignmentForMutationOrFail`, `findProgressForMutationOrFail` | advance, PATCH progress, approve | `WF-ADVANCE-CROSS-01`, `WF-*-CROSS-01` (Phase 1.2) |
| C2 | The assignment is ACTIVE | `advanceToStage` (409 `WORKFLOW.ASSIGNMENT_NOT_ACTIVE`); `submitApproval` | advance, approve | `REV042-APPROVAL-AFTER-CLOSE-01` |
| C3 | The target stage belongs to the workflow and is active | `advanceToStage` (400) | advance | Code review only (no dedicated test; listed as a gap in `35` §6) |
| C4 | Not already in the target stage | `advanceToStage` (409 `ALREADY_AT_STAGE`) | advance | `WF-ADVANCE-NOOP-01` |
| C5 | Approval gate on the source stage: configured APPROVER/REVIEWER users; mode ANY needs `minApprovals` (clamped to 1…approvers) distinct approvals, mode ALL needs every approver | `assertMayLeaveStage` | advance, PATCH COMPLETED / SKIPPED | `WF-APPROVAL-BYPASS-COMPLETE-01`, `WF-PROGRESS-SKIP-GATE-01` |
| C6 | Only approvals by **current members of the assignment's tenant** count | `assertMayLeaveStage` | as C5 | `WF-APPROVE-XTENANT-GATE-01`, `WF-APPROVE-XTENANT-CONFIGURED-01` |
| C7 | Without an approval gate: RESPONSIBLE users only, unless the stage is "any responsible" | `assertMayLeaveStage` | as C5 | `WF-ADVANCE-SAME-01` (responsible actor); refusal path code review only |
| C8 | One open stage per assignment (re-opening a closed stage while another is open is refused) | `updateProgress` (409) | PATCH progress | Code review (Phase 1.2 B5); no dedicated test |
| C9 | Completing the final stage completes the assignment | `updateProgress` | PATCH progress | Code review; no dedicated test |
| C10 | Approval decision: stage still open, still requires approval, actor still a configured approver and a tenant member; one decision per approver | `submitApproval` (REV-042) | approve | `REV042-*` |
| C11 | Configuration cannot change under a transition (shared/exclusive configuration lock) | `lockWorkflowConfig` (REV-042) | all of the above vs stage update/delete | `REV042-CONFIG-CHANGE-01` |
| C12 | Progress status must be a known value (400, not 500) | `updateProgress` | PATCH progress | `WF-PROGRESS-STATUS-INVALID-01` |

**Unresolved conditions (BD-31 pending — documented, not implemented):**
- A stage with `requiresApproval = true` and **no configured approver** has no gate (`BD31-REQUIRES-APPROVAL-NO-APPROVERS` OBSERVED).
- **Required documents** (`WorkflowStageRequiredDoc`) are computed for display only; they are not enforced on any transition. "Uploaded" vs "verified" is BD-31.
- **Stage order** is not enforced: a candidate may be moved forwards past stages or backwards.
- **SLA** deadlines are informational.
- `REJECTED` is not a progress status; the "stage rejected" notification branch in `updateProgress` is unreachable (dead code, kept unchanged).

TW-016 therefore remains **PARTIAL**: the security of the transition path is closed in code; the business rules of BD-31 are not.

## 6. REV-042 — atomic approvals

Approval decisions run in one transaction under the per-candidate advisory lock used by advance and PATCH progress, plus a workflow configuration lock (shared for transitions and decisions, exclusive for stage configuration changes and deletion). Everything the decision depends on is re-read under the locks (C10). Deterministic tests hold the lock from the test, commit the competing change and release:
- `REV042-APPROVAL-AFTER-CLOSE-01` — a decision after the stage closed is refused and writes nothing;
- `REV042-DUPLICATE-DECISIONS-01` — eight concurrent decisions by one approver leave one row;
- `REV042-REVOKE-VS-ADVANCE-01` — a revoked approver racing an advance never opens the gate;
- `REV042-CONFIG-CHANGE-01` — a configuration change waits for the in-flight transition and vice versa.

## 7. REV-043 — legacy harnesses

See `35` §4 for every harness, every changed expectation with its authorising BD, and the classification of each divergence (intentional / regression / fixture error / obsolete source check). No check was deleted and no assertion was reduced.

Summary (`fed807d`): the eight workflow / pipeline harnesses went from 3 failing and 5 aborting to **8 / 8 exit 0** (95 / 95 cases). Divergences: fixture errors (missing fixtures and principals; tenants chosen by name), intentional changes under BD-01 / BD-03 / BD-05 (no principal fails closed; legacy creates stamped with the owner tenant; global templates read-only with the template verified untouched; NULL-stamped assignments read as their owner's tenant per `28` §2), and obsolete source checks replaced by checks of the current helpers. **No regression.** Four old expectations that recorded insecure behaviour ("pilot off returns the union", "gate disengages", NULL stamp on create) are now fail-closed assertions. Out of scope, run for information: the attendance and audit-log legacy harnesses diverge intentionally (SEC-10 / SEC-30) and are listed as follow-up; three notification / audit-log-tenancy harnesses have fixture errors that predate Phase 1.3.

## 8. REV-044 — REV-037

Phase 1.2 documents stated that REV-037 was "not defined" and mapped it to A9 / SEC-16. The Phase 1.3 review identified it: **REV-037 = Confidential File References = BD-47**. Docs `04`, `27` (§1, §2.5; original text kept and marked superseded), `28` and `PROGRESS` are corrected. Its status is the same as REV-040: **CLOSED_IN_CODE**; production closure follows SEC-16 (`36`).

## 9. Additional findings fixed in Phase 1.3 (outside the review list)

| Finding | Fix | Test |
|---|---|---|
| Company export profiles: GET / PATCH / DELETE `:id` had no tenant check and no field allowlist | Tenant check (SUPER excepted); allowlisted fields | `CP-OWN-01`, `CP-CROSS-01`, `CP-OWNER-B-01` |
| Attendance Excel export accepted another tenant's company profile | Profile must belong to the caller's tenant | `ATT-EXPORT-PROFILE-CROSS-01` |
| Global settings PATCH bodies (`Partial<>`) allowed `deletedAt`, bypassing the System-Admin-only delete | PartialType DTOs | `SET-JOBTYPE-MASS-01` |
| Work permit and visa updates could re-parent the record to another tenant's person | Owner fields omitted from update DTOs | `WP-MASS-REPARENT-01`, `VISA-MASS-REPARENT-01` |
| Audit CSV export: the `userId` filter replaced the visible-user restriction | Filter narrows only | `LOG-EXPORT-CROSS-01` |
| Critical-action audit alerts and the user bulk-import notification were broadcast to every tenant | Tenant audience, platform recipients for tenant-less events | `NOTIF-*` |
| Attendance create / bulk had no tenant gate with the pilot off | Gate before every mutation | `ATT-*-CROSS-01` |

**Open finding (needs a decision, not fixed):** global job types, document types and notification rules (`tenantId` absent) are editable by tenant HR Managers. This is a global-configuration ownership question in the same family as BD-06; proposed as a new decision in `08` (BD-48).
