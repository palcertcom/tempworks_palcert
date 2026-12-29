# 29 — Workflow Authorization Path Matrix (Phase 1.2, Package B)

Every HTTP path of the workflow area and how it is decided after Phase 1.2. All rows are enforced with the tenant Prisma **pilot OFF** (the production setting). Implementation details are in `28`; evidence is in `30`.

## Legend

**Gate.** The endpoint gates are unchanged:
- `@Roles` + `@RequirePermission` (OR semantics, BD-07 pending);
- **ALL** = SA, HRM, CO, Recruiter, Finance, Read Only;
- **WRITE** = SA, HRM, Recruiter;
- **ADMIN** = SA, HRM.

The role is the one held **in the selected tenant** (BD-01/BD-05).

**Scope.** The `WorkflowAccessPolicy` predicate (`backend/src/pipeline/workflow-access.policy.ts`). `t` is the caller's session tenant. A platform principal (PlatformAdmin row with the level required for the method) has no tenant predicate. A non-platform caller without a tenant matches nothing.

| Predicate | Meaning |
|---|---|
| `wfRead(t)` | own-tenant workflows + NULL-tenant global templates |
| `wfMutate(t)` | own-tenant workflows only (a global template → 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`) |
| `asg(t)` | an assignment whose stamp, person and workflow are each `t` or unknown, with at least one equal to `t`. Conflicting metadata matches **no** tenant. |
| `person(t)` | an applicant / employee stamped `t`, or unstamped with an agency in `t` |
| `member(t)` | a user who is ACTIVE, not deleted, with an ACTIVE membership in `t` (or, with no membership row, a home agency in `t`) |

**Status.** The status vocabulary of the authorization is used:
- **CLOSED_IN_CODE** (code and a behavioural test);
- **PARTIALLY_REMEDIATED**;
- **OPEN**.

## 1. `/workflows` (pipeline)

| # | Method and path | Gate | Scope / rule after Phase 1.2 | Before (pilot off) | Test(s) | Status |
|---|---|---|---|---|---|---|
| 1 | `GET /workflows` | ALL | `wfRead(t)`; a platform `?tenantId=` filter narrows (unchanged; BD-06 probe) | every tenant's workflows | `WF-LIST-SAME-01`, `WF-LIST-CROSS-01` | CLOSED_IN_CODE |
| 2 | `GET /workflows/unassigned-candidates` | WRITE | **Route fixed (B8)**: declared before `:id`. Pool = `person(t)`; `workflowId` must be `wfRead(t)` (else 404); platform: the workflow's tenant; search AND-ed | unreachable (shadowed → 404) | `WF-PICKER-SAME-01`, `WF-PICKER-SEARCH-CROSS-01`, `WF-PICKER-FOREIGN-WF-01`, `WF-PICKER-SYSADMIN-01` | CLOSED_IN_CODE |
| 3 | `GET /workflows/:id` | ALL | `wfRead(t)` | any id | `WF-BYID-CROSS-01` | CLOSED_IN_CODE |
| 4 | `GET /workflows/:id/board` | ALL | workflow `wfRead(t)`; columns: progress via `asg(t)`; employee counts via `asg(t)`; notes: not deleted, not private (unchanged board rule) | every tenant's candidates | `WF-BOARD-SAME-01`, `WF-BYID-CROSS-01`, `WF-GLOBAL-SHARED-CROSS-01` | CLOSED_IN_CODE |
| 5 | `GET /workflows/:id/candidates` | ALL | workflow `wfRead(t)`; ACTIVE assignments `asg(t)` | every tenant | `WF-BYID-CROSS-01`, `WF-GLOBAL-SHARED-CROSS-01`, `WF-MISMATCH-READ-01` | CLOSED_IN_CODE |
| 6 | `GET /workflows/:id/stats` | ALL | workflow `wfRead(t)`; every count via `asg(t)` (same predicate as the lists) | every tenant | `WF-BYID-CROSS-01`, `WF-GLOBAL-SHARED-CROSS-01` | CLOSED_IN_CODE |
| 7 | `POST /workflows` | ADMIN | tenant principal: its session tenant; platform: the selected tenant or none (global template, existing semantics, BD-06); no principal tenant → 403 `TENANT.MUTATION_TENANT_REQUIRED` | the caller's tenant or NULL | `14-*` mutation tests | CLOSED_IN_CODE |
| 8 | `PATCH /workflows/:id` | ADMIN | `wfMutate(t)`; default-flag reset only inside the workflow's own tenant; `tenantId` in the body ignored | any workflow | `WF-UPDATE-CROSS-01`, `WF-MASS-TENANT-01`, `WF-GLOBAL-READONLY-01`, `BD06-GLOBAL-TEMPLATE` | CLOSED_IN_CODE |
| 9 | `PATCH /workflows/:id/archive` | ADMIN | `wfMutate(t)` | any | `WF-GLOBAL-READONLY-01` | CLOSED_IN_CODE |
| 10 | `POST /workflows/:id/copy` | ADMIN | source `wfRead(t)`; copy written to the mutation tenant; stage users and access users filtered to `member(copy tenant)` | any source; foreign users copied | (code review; `28` §3) | CLOSED_IN_CODE (no dedicated HTTP test) |
| 11 | `DELETE /workflows/:id` | SA | `wfMutate(t)` (soft delete) | any | (shares row 8's gate) | CLOSED_IN_CODE |
| 12 | `GET /workflows/:id/access-users` | ALL | workflow `wfRead(t)` | any | — | CLOSED_IN_CODE (no dedicated test) |
| 13 | `POST /workflows/:id/access-users/:userId` | ADMIN | `wfMutate(t)` + the user is `member(workflow tenant)` (400 `WORKFLOW.USER_NOT_TENANT_MEMBER`) | any user, any workflow | (code; `28` §3) | CLOSED_IN_CODE (no dedicated test) |
| 14 | `DELETE /workflows/:id/access-users/:userId` | ADMIN | `wfMutate(t)` | any | — | CLOSED_IN_CODE |
| 15 | `POST /workflows/:id/stages` | ADMIN | `wfMutate(t)`; fields whitelisted (`pickStageFields`); users `member`; order shift + create in one transaction | mass assignment; foreign users | `WF-GLOBAL-READONLY-01` | CLOSED_IN_CODE |
| 16 | `PATCH /workflows/:id/stages/reorder` | ADMIN | `wfMutate(t)`; every id unique and in THIS workflow (400 `WORKFLOW.STAGE_NOT_IN_WORKFLOW`) | other workflows' stages moved | `WF-REORDER-CROSS-01` | CLOSED_IN_CODE |
| 17 | `GET /workflows/stages/:stageId/details` | ALL | stage's workflow `wfRead(t)`; people via `asg(t)`; notes: **not deleted** (new), private-note behaviour unchanged (BD-30) | any stage; every tenant's people; deleted notes | `WF-STAGE-DETAILS-CROSS-01`, `WF-GLOBAL-SHARED-CROSS-01`, `WF-NOTE-DELETED-HIDDEN-01` | CLOSED_IN_CODE |
| 18 | `PATCH /workflows/stages/:stageId` | ADMIN | parent `wfMutate(t)`; fields whitelisted; responsible / approver / access users `member(workflow tenant)`; one transaction | any stage; foreign approvers stored | `WF-STAGE-UPDATE-CROSS-01`, `WF-APPROVER-CONFIG-FOREIGN-01` | CLOSED_IN_CODE |
| 19 | `DELETE /workflows/stages/:stageId` | ADMIN | parent `wfMutate(t)` | any | — | CLOSED_IN_CODE (pre-existing gate) |
| 20 | `POST /workflows/assign` | WRITE | candidate `person(t)`; workflow `wfRead(t)`; candidate tenant = workflow tenant (global template: the candidate's) else 400 `WORKFLOW.TENANT_MISMATCH`; stamped with the candidate's tenant; check + withdraw + insert in one transaction under a per-candidate advisory lock | cross-tenant link; NULL stamp; race | `WF-ASSIGN-SAME-01`, `WF-ASSIGN-CROSS-01`, `WF-ASSIGN-STAMP-01`, `WF-CONC-ASSIGN-01` | CLOSED_IN_CODE |
| 21 | `POST /workflows/assign-bulk` | WRITE | each candidate through row 20; the result notification goes to the workflow's tenant (never a platform-wide broadcast) | broadcast with the pilot off | (row 20 tests) | CLOSED_IN_CODE |
| 22 | `GET /workflows/candidate/:candidateId/assignments` | ALL | `asg(t)`; notes not deleted (unchanged private behaviour) | any candidate | `WF-CAND-ASSIGN-CROSS-01` | CLOSED_IN_CODE |
| 23 | `DELETE /workflows/candidate/:candidateId/assignments/:assignmentId` | WRITE | `asg(t)`; delete under the per-candidate lock; audited | any | `WF-ASSIGN-DEL-CROSS-01` | CLOSED_IN_CODE |
| 24 | `POST /workflows/assign-employee` | WRITE | always 400 (workflows are candidate-only; unchanged) | — | — | n/a |
| 25 | `GET /workflows/employee/:employeeId/assignments` | ALL | legacy employee assignment `asg(t)` (employee relation); approvals returned only with a visible assignment | any | `WF-EMP-READ-SAME-01`, `WF-EMP-READ-CROSS-01` | CLOSED_IN_CODE |
| 26 | `PATCH /workflows/employee/:employeeId/current-stage` | WRITE | always 400 (unchanged) | — | — | n/a |
| 27 | `POST /workflows/employee/:employeeId/stages/:stageId/approve` | WRITE | `asg(t)` + approver `member(assignment tenant)` (403 `WORKFLOW.APPROVER_NOT_TENANT_MEMBER`); stage in the workflow | no check at all | `WF-EMP-APPROVE-CROSS-01` | CLOSED_IN_CODE |
| 28 | `DELETE /workflows/employee/:employeeId/assignments/:workflowId` | WRITE | `asg(t)` | any | `WF-EMP-REMOVE-CROSS-01` | CLOSED_IN_CODE |
| 29 | `POST /workflows/assignments/:assignmentId/advance` | WRITE | `asg(t)`; **transition policy (B5)**; assignment ACTIVE (409); target in workflow and active; "already at stage" 409 **before** any write; one transaction under the per-candidate lock | write-before-409; race | `WF-ADVANCE-SAME-01`, `WF-ADVANCE-CROSS-01`, `WF-APPROVAL-GATE-ADVANCE-01`, `WF-APPROVE-XTENANT-GATE-01`, `WF-CONC-ADVANCE-01`, `WF-ADVANCE-NOOP-01` | CLOSED_IN_CODE |
| 30 | `PATCH /workflows/progress/:progressId` | WRITE | progress via `asg(t)`; status ∈ enum (400 `WORKFLOW.INVALID_PROGRESS_STATUS`); COMPLETED / SKIPPED from an open stage → **transition policy**; re-opening refused while another stage is open (409); final stage completes the assignment only on a real exit; audited | approval bypass (SEC-33) | `WF-APPROVAL-BYPASS-COMPLETE-01`, `WF-PROGRESS-SKIP-GATE-01`, `WF-PROGRESS-STATUS-INVALID-01`, `WF-PROGRESS-PATCH-CROSS-01` | CLOSED_IN_CODE |
| 31 | `POST /workflows/progress/:progressId/notes` | WRITE | progress via `asg(t)`; audited | any progress | `WF-NOTE-ADD-SAME-01`, `WF-NOTE-ADD-CROSS-01` | CLOSED_IN_CODE |
| 32 | `DELETE /workflows/notes/:noteId` | WRITE | note → progress → `asg(t)`; already-deleted → 404; audited. **Who** may delete whose note: unchanged (BD-32 probe) | any note | `WF-NOTE-DEL-CROSS-01`, `BD32-NOTE-AUTHOR` | CLOSED_IN_CODE (tenant); BD-32 OPEN (author rule) |
| 33 | `PATCH /workflows/progress/:progressId/flag` | WRITE | progress via `asg(t)` | any | `WF-FLAG-CROSS-01`, `WF-MISMATCH-FAILS-CLOSED-01` | CLOSED_IN_CODE |
| 34 | `POST /workflows/progress/:progressId/approve` | WRITE | progress via `asg(t)`; stage requires approval; progress open (409 `WORKFLOW.PROGRESS_NOT_OPEN`); a configured approver; **approver `member(assignment tenant)`** (B6) | foreign listed approver accepted | `WF-APPROVE-SAME-01`, `WF-APPROVE-NONAPPROVER-01`, `WF-APPROVE-CROSS-01`, `WF-APPROVE-XTENANT-CONFIGURED-01` | CLOSED_IN_CODE |

## 2. `/workflow` (legacy module, StageTemplate / EmployeeStage)

| # | Method and path | Gate | Scope / rule after Phase 1.2 | Before (pilot off) | Test(s) | Status |
|---|---|---|---|---|---|---|
| 35 | `GET /workflow/stages` | ALL − Finance | global catalog (no tenant column) | same | — | unchanged (global catalog) |
| 36 | `GET /workflow/overview` | ALL − Finance | counts via employee `person(t)` and applicant `person(t)` | every tenant counted | `WF-LEGACY-OVERVIEW-CROSS-01` | CLOSED_IN_CODE |
| 37 | `GET /workflow/stages/:stageId/people` | ALL − Finance | applicants and employee stages via `person(t)` | every tenant | `WF-LEGACY-PEOPLE-SAME-01`, `WF-LEGACY-PEOPLE-CROSS-01` | CLOSED_IN_CODE |
| 38 | `GET /workflow/analytics` | ALL − Finance | via `person(t)` | every tenant | — | CLOSED_IN_CODE (no dedicated test) |
| 39 | `GET /workflow/timeline/:employeeId` | ALL − Finance | employee `person(t)`; the 404 no longer echoes the id | any employee | `WF-LEGACY-TIMELINE-CROSS-01` | CLOSED_IN_CODE |
| 40 | `PATCH /workflow/employees/:id/workflow-stage/:stageId` | SA, HRM, CO | employee `person(t)`; `assignedToId` must be `member(employee tenant)` | any assignee | — | CLOSED_IN_CODE (no dedicated test) |
| 41 | `PATCH /workflow/employees/:id/current-stage` | SA, HRM, CO, Rec | employee `person(t)`; complete-current + open-new in one transaction under a per-employee lock | two IN_PROGRESS possible | — | CLOSED_IN_CODE (no dedicated test) |
| 42 | `GET/POST/PATCH /workflow/work-permits…` | as declared | permit stamped `t`, or a legacy NULL stamp whose employee is `person(t)`; create stamps the employee's tenant | every tenant with the pilot off | — | PARTIALLY_REMEDIATED (no dedicated test; outside TW-024) |
| 43 | `GET/POST/PATCH /workflow/visas…` | as declared | visa stamped `t`, or a NULL stamp whose owner (employee / applicant) is `person(t)`; create stamps the owner's tenant | every tenant with the pilot off | — | PARTIALLY_REMEDIATED (no dedicated test; outside TW-024) |

## 3. Other stage-changing paths (B5 coverage)

| Path | Model | Transition policy applies? | Note |
|---|---|---|---|
| `POST /workflows/assignments/:id/advance` | CandidateStageProgress | **Yes** | row 29 |
| `PATCH /workflows/progress/:id` (COMPLETED / SKIPPED) | CandidateStageProgress | **Yes** | row 30 |
| `PATCH /applicants/:id/stage` (`setCurrentStage`) | legacy `Applicant.currentWorkflowStageId` (StageTemplate) | n/a: the legacy StageTemplate model has no approvers or responsible users | Tenant scope by the applicants module. Stage-order rules are BD-31 (open). |
| Document verification auto-advance (`documents.service` `checkAndAutoCompleteStage`) | legacy EmployeeStage / Applicant (StageTemplate) | n/a: same reason | Runs inside an authorised document request. No approval concept exists there. |
| `PATCH /workflow/employees/:id/…` | legacy EmployeeStage | n/a: same reason | rows 40, 41 |

The approval and responsibility gate exists only in the candidate pipeline (`WorkflowStage` + `WorkflowStageUser`). Every path that leaves a candidate stage now goes through the single `assertMayLeaveStage` (`28` §4).

## 4. `/profile-notes` (B7, REV-035)

The controller has no `@Roles` / `@RequirePermission` gate (JWT only). Phase 1.2 decides every path in the service with one rule (`28` §7.1). In the table:
- **cap** = the owner module's permission (`employees:*` for EMPLOYEE, `applicants:*` for APPLICANT / CANDIDATE), resolved like RolesGuard. The tenant "System Admin" role holds every capability inside its tenant.
- **scope** = the owner exists and is in the caller's selected tenant. A PlatformAdmin of the required level may act on any tenant. Scope is checked first; a refusal is a 404.

| # | Method and path | Rule after Phase 1.2 | Before (pilot off) | Test(s) | Status |
|---|---|---|---|---|---|
| 44 | `GET /profile-notes?ownerType&ownerId` | scope + cap `:read`; deleted notes never listed | tenant check fails open when the owner or caller has no tenant; no capability | `PN-LIST-SAME-01`, `PN-LIST-CROSS-01`, `PN-NULL-OWNER-01`, `PN-READONLY-NOTE-01` (read positive) | CLOSED_IN_CODE |
| 45 | `POST /profile-notes` | scope + cap `:update`; stamped with the **owner's** tenant (never the caller's session tenant) | any authenticated user, including Read Only; NULL-tenant owners reachable | `PN-CREATE-CROSS-01`, `PN-READONLY-NOTE-01`, `PN-NULL-OWNER-01`, `PN-WRITE-SAME-01` | CLOSED_IN_CODE |
| 46 | `PATCH /profile-notes/:id` | live note + scope + cap `:update`; conditional write (`deletedAt IS NULL`), so a deleted note is a 404 | any user; an edit could land on a note deleted concurrently | `PN-UPDATE-CROSS-01`, `PN-READONLY-NOTE-01`, `PN-DELETED-NOTE-01` | CLOSED_IN_CODE |
| 47 | `DELETE /profile-notes/:id` | live note + scope + cap `:update`; conditional soft delete, so of N concurrent deletes exactly one succeeds. No author rule (BD-32) | any user; repeated deletes all "succeed" | `PN-UPDATE-CROSS-01`, `PN-READONLY-NOTE-01`, `PN-CONC-DELETE-01` | CLOSED_IN_CODE (tenant, capability, lifecycle); BD-32 OPEN (author rule) |
| 48 | `POST /profile-notes/:id/attachments` | live note + scope + cap `:update`, checked **before** the upload; the row is written only if the note is still live (row lock); otherwise the object just created is removed | any user; could attach to a note deleted concurrently | `PN-READONLY-ATTACH-01`, `PN-DELETED-NOTE-01`, `PN-WRITE-SAME-01` | CLOSED_IN_CODE |
| 49 | `GET /profile-notes/attachments/:id/file` | live note + scope + cap `:read`; private, `no-store`, `nosniff`, sandbox CSP; every refusal the same 404 | scope only (Phase 1.1-C) | `13` profile-note file matrix, `PN-READONLY-ATTACH-01`, `PN-DELETED-NOTE-01` | CLOSED_IN_CODE |
| 50 | `DELETE /profile-notes/attachments/:id` | same rule as the parent note (live note + scope + cap `:update`); conditional delete | weaker than the note: worked on a deleted note's attachments; any user | `PN-READONLY-ATTACH-01`, `PN-DELETED-NOTE-01` | CLOSED_IN_CODE |

## 7. Phase 1.3 changes (`33` §5 – §6)

| Path | Change | Tests |
|---|---|---|
| `POST /workflows/progress/:id/approve` (approval decision) | One transaction under the per-candidate lock and the shared workflow configuration lock; stage still open, assignment active, stage still requires approval, actor still a configured approver and tenant member; one decision per approver (REV-042) | `REV042-APPROVAL-AFTER-CLOSE-01`, `REV042-DUPLICATE-DECISIONS-01`, `REV042-REVOKE-VS-ADVANCE-01` |
| `POST …/advance`, `PATCH …/progress/:id` | Also take the shared configuration lock | `REV042-CONFIG-CHANGE-01` |
| `PATCH` / `DELETE` stage configuration | Exclusive configuration lock (waits for in-flight transitions and decisions) | `REV042-CONFIG-CHANGE-01` |
| Platform principals on workflow paths | Level per operation: approvals and state-changing actions need OPERATOR, reads SUPPORT (REV-039) | `PA-ACTION-*` |
| Transition conditions | Inventoried and preserved; BD-31 rules documented as unresolved (`33` §5) | as listed there |
| `PATCH /workflow/work-permits/:id`, `PATCH /workflow/visas/:id` (legacy module) | Validated DTOs; the owner cannot be changed | `WP-MASS-REPARENT-01`, `VISA-MASS-REPARENT-01` |
| Workflow notifications | Recipients restricted to members of the candidate's tenant | `NOTIF-WORKFLOW-MEMBERS-01` |

## 8. Phase 4 changes (BD-06, BD-20, BD-30, BD-31, BD-32; `50`, `51`)

| Path | Guard (route) | Change | Tests |
|---|---|---|---|
| `POST /workflows/progress/:progressId/complete` (**new**, board "Complete stage") | `WRITE_ROLES` + `workflow:update`, tenant gate on the progress | The server picks the next active stage (no skipping by construction). The full forward gate applies: approvals, eligible approvers, responsibility, mandatory documents (share-locked). It applies only if the candidate is still in that stage, so a double submit moves exactly once | `P4-BOARD-COMPLETE-RULES-01`, P4BR-05 |
| `POST /workflows/assignments/:assignmentId/advance` | unchanged | Adds the mandatory-documents gate. A jump over open stages is refused (`WORKFLOW.STAGE_SKIP_NOT_ALLOWED`). A `requiresApproval` stage without eligible approvers is refused (`WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS`) | `P4-TRANSITION-*`, `BD31-REQUIRES-APPROVAL-NO-APPROVERS-01` |
| `PATCH /workflows/progress/:progressId` | unchanged | `COMPLETED` goes through the same full gate. A new `SKIPPED` is refused. Historical `SKIPPED` / `COMPLETED` rows are untouched | `WF-PROGRESS-SKIP-GATE-01`, `P4-TRANSITION-NO-SKIP-01` |
| Legacy stage-template auto-complete (`/workflow` module, documents service) | internal | No longer completes a stage whose approvals or required actions are outstanding. Requirements come from the shared resolver | `P4-LEGACY-AUTOCOMPLETE-01` |
| `GET /workflows/:id/board` | unchanged | Rows add `requiredDocs` (resolver summary), `recentNotes` (latest 3 visible notes, privacy applied before the limit) and `notesTotal` | `P4-NOTE-BOARD-LATEST3-01`, P4BR-01 – 07 |
| `GET /workflows/candidate/:candidateId/notes` (**new**, View All) | `ALL_ROLES` + `workflow:read`, candidate scope | Every note of the candidate the caller may read, across stages and assignments, newest first | `P4-NOTE-VIEWALL-01`, P4BR-08 |
| `POST /workflows/progress/:progressId/notes` | unchanged | Writes a `WORKFLOW_STAGE` profile note with provenance (BD-32) | `P4-NOTE-STAGE-WRITE-01` |
| `DELETE /workflows/notes/:noteId` | unchanged | Author or a System Admin of the note's tenant only (BD-32). Soft delete. A carried copy is deleted with its legacy original | `P4-NOTE-STAGE-DELETE-RULE-01`, `BD32-NOTE-AUTHOR-01` |
| Assignment removal | unchanged | Carries the assignment's historical stage notes first. Refused (`WORKFLOW.ASSIGNMENT_HAS_UNMIGRATABLE_NOTES`) when a note cannot be carried | `P4-NOTE-ASSIGNMENT-REMOVE-01` |
| `GET /workflows/stages/:stageId/details` | unchanged | Requirements list from the resolver (sources, state, reason, procurement). Notes through the unified reader (privacy) | `P4-RD-*`, `BD30-PRIVATE-NOTE-VISIBILITY-01` |
| Global template configuration (`PATCH` / `DELETE` workflow or stage of a `tenantId NULL` workflow) | unchanged | Tenants: 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`. PlatformAdmin (platform-configuration authority) only (BD-06) | `BD06-GLOBAL-TEMPLATE-01` |
| Execution data on a global template | unchanged | Assignments, progress, approvals and notes are tenant-stamped and isolated per tenant (BD-06) | `BD06-EXECUTION-ISOLATION-01` |

**Unchanged (pending, BD-31):** backward transitions and reopening keep the Phase 1.2 / 1.3 gate without the documents check.

## 9. Phase 5 changes (`54` §2)

| Path | Guard (route) | Change | Tests |
|---|---|---|---|
| Candidate → employee conversion (single and bulk) | unchanged | Decided on the candidate row locked `FOR UPDATE`: tenant unresolved or conflicting → 409 `APPLICANT.CONVERT_TENANT_CONFLICT` (nothing created, no number consumed); state or tier changed → refused; the actor's capability revalidated; date of birth and nationality required (P4-DOB) | `P5-CONVERT-*`, `P5-DOB-*`, P5BR-13 |
| Note reads and mutations (profile, stage, board, View All) | unchanged | One ownership policy on every path; a note attributed to more than one tenant is foreign everywhere; mutations revalidated under lock (REV-061) | `P5-NOTE-*` |
| Stage-note carry-over and BD-32 backfill | internal | Conflicting attribution is refused, never coalesced (REV-062) | `P5-STAGE-NOTE-CONFLICT-01` |
| Required-documents resolver (stage, job type, job ad) | unchanged | Fails closed on configuration problems with explicit reasons; `documentTypeId` canonical; foreign stage / job ad flagged without its name; re-checked under the transition locks (REV-063, P4-DOCUMENT-TYPE-ID) | `P5-RD-*` |
| Board Advance dialog | — | Removed (P4-ADVANCE-DIALOG). Complete covers every approved function; backward transitions unchanged | Test 45 |

## 10. Phase 6 changes (`60` §3, §5)

| Path | Guard (route) | Change | Tests |
|---|---|---|---|
| Required-documents resolver (stage template, job type, job ad) | unchanged | A source with `document_requirement_refs` rows is resolved from them by `documentTypeId` only: a rename or translation of the type does not change the requirement; an unresolved or soft-deleted reference stays a requirement and fails closed. Sources without reference rows keep the Phase 4 / 5 name rules. The transition gate uses the same resolver (TW-016) | `P6-DTREF-RENAME-01`, `-FAILCLOSED-01`, `-STAGE-TEMPLATE-01`; NC-22; P6BR-16 |
| `PATCH` / `POST` stage templates (`settings/workflow-stages`) with `requirementDocumentTypeIds` | unchanged (`@PlatformOnly('OPERATOR')`, BD-48) | Ids validated against existing, non-deleted types in the source's transaction; a legacy name list is resolved strictly (ambiguous, deleted, unknown → refused, nothing written) | `P6-DTREF-REFUSE-01`, `P6-DTREF-BD48-01` |
| Candidate → employee conversion (single and bulk) | unchanged | Appointments of the candidate are locked inside the conversion transaction; a foreign tenant stamp refuses the whole conversion (409 `APPOINTMENT.CONVERSION_TENANT_CONFLICT`); appointments move to the employee with identity, schedule, reminder state and history kept. Note reminders follow their note (same id). On the platform branch the actor's platform row is re-read `FOR SHARE` (REV-071) | `P6-APT-CONVERSION-01`, `-02`, `P6-REM-CONVERSION-01`, `P6-PLATFORM-*`; P6BR-09 |
| Workflow deadline reminders | internal (scheduler) | Deduplicated by `notification_subject_ledger` (R-3) instead of the notification-table probe | `P6-SUBJECT-WORKFLOW-01` |

**Unchanged (pending):** backward transitions and reopening (BD-31 remainder); procurement transitions and notifications.

## 11. Phase 7A changes (`71` §2, `72` §3, `77`)

| Path or rule | Change | Approval | Tests |
|---|---|---|---|
| Every workflow route with `@Roles` and `@RequirePermission` | The role must be listed **and** the permission held. The `System Admin` name is no bypass | BD-07 | `P7A-BD07-*`, workflow suites 04, 17, 21, 45 |
| Workflow update, copy, stage update, bulk assign, flag | Typed bodies are validated before any write: `"yes"` no longer clears other defaults, and `"false"` no longer flags | P7A E3 | `P7A-E3-WORKFLOW-01` |
| Stage templates (create, update, reorder) | Platform operator only; typed bodies; reorder is all-or-nothing | P7A E3 | `P7A-E3-SETTINGS-PLATFORM-01` |
| `updateWorkflow` order | The read-only scope lookup (`findMutableWorkflowOrFail`) runs before the type checks, so an out-of-scope id gets the scope refusal. Every check still precedes every write (`6fe3a5c`) | — | legacy harness `phase263-workflow-config-isolation` 22 / 22 |
| Tenantless callers | 403 `TENANT.ASSOCIATION_REQUIRED` | BD-45 | `P7A-BD45-TENANTLESS-01` |
| Global templates | Unchanged: readable by every tenant, modifiable only by a PlatformAdmin (BD-06) | — | `BD06-*`, `WF-GLOBAL-*` |

**Default grants (PENDING).** By default the HR Manager role lacks `workflow:create` / `workflow:delete`, and the Recruiter role lacks `workflow:create` / `workflow:update` / `workflow:delete`. Under BD-07 the workflow routes that list these roles now refuse them (`evidence/phase7a/authz/default-role-grant-gaps.md`). The test fixture grants them explicitly. The product decision is pending (`08`).

## Phase 7A-RBAC changes (`81` §3, D2)

- Recruiter holds `workflow:create / update / delete` by default; those open only routes that list the Recruiter role (assignments, transitions, notes, approvals), which keep their per-stage approver rules (REV-041 / REV-042). No template route lists the Recruiter.
- Compliance Officer holds `workflow:create` for work-permit and visa cases (R-08); template administration stays System Admin / HR (`ADMIN_ROLES`), template deletion System Admin only.
- The frontend template controls (`WorkflowsPage`, `WorkflowSettingsPage`) are gated on role AND the workflow permission (no longer `settings:*`).
- Verified with the actual default roles (Profile B): `P7AR-E2-RECRUITER-01`, `P7AR-E2-COMPLIANCE-01`, browser `P7ARBR-04`, `P7ARBR-09`.
