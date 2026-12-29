# 28 — Phase 1.2 Workflow Security Implementation (Package B)

| Field | Value |
|---|---|
| Scope | Package B of the Phase 1.2 authorization. Findings SEC-09, SEC-28, SEC-33, SEC-34, REV-035, and the workflow portions of SEC-07, SEC-17, SEC-21 and SEC-22. Requirement TW-024 (secure foundations); related TW-015 – TW-018 |
| Branch | `claude/tempworks-software2-improvements` (PR #1 stays draft, open, unmerged) |
| Not done | No deployment, no production access, no migration, no Prisma schema change, no backfill, no new runtime dependency |
| Related | `29` (path matrix), `30` (test results), `31` (BD-01/03/05/10), `12` (role and tenant matrix), `04` (risk register), `27` (storage corrections, REV-033 – REV-037; REV-037 = Confidential File References = BD-47, corrected by REV-044) |

## 1. Problem

The workflow area took every tenant predicate from the tenant Prisma **pilot** (`getPilotScope`), and that pilot is **inactive in production**. With the flag off every `tenantWhere()` was `{}`, so every tenant could read and change every other tenant's workflow data (SEC-09 L1–L11, SEC-28). Independently of tenancy:
- `PATCH /workflows/progress/:id {status: COMPLETED}` bypassed the approval gate (SEC-33);
- approver lists accepted users from other tenants (SEC-34);
- the unassigned-candidate picker was unreachable, shadowed by `GET /workflows/:id` (FUNC-01, SEC-09 L10).

## 2. B1 — `WorkflowAccessPolicy`

New module `backend/src/pipeline/workflow-access.policy.ts`.

**Principal.** `WorkflowPrincipalInterceptor` is applied to both workflow controllers (`/workflows`, `/workflow`). It captures the authenticated request user in an `AsyncLocalStorage` frame for the whole handler.
- Platform authority = `hasPlatformAuthority(user)`: the PlatformAdmin level resolved for this HTTP method (BD-01). A role name never counts.
- Every other principal is confined to its session tenant (BD-05).

**Pilot independence.** `resolveWorkflowScope(pilot)`:
- with an **active** pilot scope, the pilot's tenant is used (the request's tenant, as before);
- otherwise the principal decides.

In both cases the **policy's** predicates below apply. They are not the pilot's stamp-only filter, so with the pilot on, a legacy NULL-stamped row of the tenant's own candidate is now visible to that tenant (see "Predicates" and `30` §6):

| Principal | Scope |
|---|---|
| none (code outside an authenticated workflow request) | **fail closed** (a nil tenant id that matches no row) |
| platform | all tenants (a list selection narrows, unchanged) |
| non-platform without a tenant | **fail closed** |
| non-platform with a session tenant | that tenant |

**Internal principals.** `runAsInternalWorkflowPrincipal(purpose, tenantId, fn)` accepts only a **registered** purpose with an explicit tenant. The registry is empty: no scheduler or other module calls the workflow services (verified: neither `WorkflowService` is imported outside its own module).

**Predicates** (Prisma `where` fragments, used by both services):
- `personWhere(t)`: an applicant / employee stamped `t`, or unstamped with an agency in `t`.
- `workflowReadWhere(t)`: own workflows plus NULL-tenant global templates.
- `workflowMutateWhere(t)`: own workflows only.
- `candidateAssignmentWhere(t)` / `employeeAssignmentWhere(t)`: the assignment's stamp, its person's tenant and its workflow's tenant must each be `t` or unknown, and at least one must be `t`. A NULL-stamped legacy assignment is therefore attributed to its candidate's or employee's tenant (owner-derived), the same model documents use since Phase 1.1-C. This is a read-time attribution: no row is rewritten. **Conflicting metadata matches no tenant** (fail closed). Such rows are left to platform authority and the read-only report (§5). This choice deliberately does **not** pick a BD-09 alternative: neither tenant acts on such a row.
- `tenantMemberIds(db, t, users)`: the users who are not deleted, ACTIVE, and either hold an ACTIVE membership in `t` or (with no membership row for `t`) have a home agency in `t`. A SUSPENDED / REMOVED membership always excludes.

## 3. B2 — tenant isolation of every workflow path

Every path of `29` uses the policy predicates. Highlights:
- **Lists, board, candidates, stats, stage details.** Same predicate for lists and counts, so a KPI cannot disagree with its list (BD-05). A global template shows each tenant only its own people.
- **Workflow and stage configuration.**
  - `findMutableWorkflowOrFail` uses `wfMutate`.
  - `updateStage` / `addStage` take only whitelisted stage fields (`pickStageFields`; no mass assignment of `workflowId` or ids) and run in a transaction.
  - `reorderStages` requires unique ids that all belong to the workflow.
- **Users on configuration.** Responsible users, approvers and access users must be members of the workflow's tenant. Violations return 400 `WORKFLOW.USER_NOT_TENANT_MEMBER`. `copyWorkflow` copies only users who are members of the copy's tenant.
- **Default flag.** Resetting "default workflow" happens only inside the workflow's own tenant.
- **Bulk-assign notification.** Goes to the workflow's tenant. With no tenant, only the actor is notified, never a platform-wide broadcast.
- **Legacy employee workflow** (`/workflows/employee/...`, SEC-09 L7): read, approve and remove are scoped. The approver must be a member of the assignment's tenant.
- **Legacy `/workflow` module** (SEC-09 L11):
  - overview, analytics, stage people, timeline and the mutation parent gates use `personWhere`;
  - the timeline 404 no longer echoes the id;
  - work permits and visas keep legacy NULL-stamped rows visible to the owner's tenant, and new rows are stamped with the owner's tenant (`29` rows 42–43).

## 4. B5 / B6 — one transition policy and approver eligibility

`assertMayLeaveStage(source, actor, assignmentTenant)` is the only place that decides whether a candidate may **leave** a stage. It applies the existing rules unchanged:
1. if approvers are configured, the approval gate (ANY: `minApprovals` distinct configured approvers; ALL: every configured approver);
2. otherwise, unless the stage is "any responsible", only a RESPONSIBLE user may move the candidate.

**Callers.**
- `advanceToStage`. Leaving the ACTIVE / IN_PROGRESS stage, or a BLOCKED one: leaving a blocked stage is gated the same way.
- `updateProgress`, when the status becomes COMPLETED or SKIPPED from an open stage. **This closes SEC-33**: completing through PATCH no longer skips the gate, so the "complete, then advance" bypass is gone.

**B6 (SEC-34).** An approval counts only if its author is a **current member** of the assignment's tenant. `submitApproval` refuses a non-member (403 `WORKFLOW.APPROVER_NOT_TENANT_MEMBER`), even when the user is listed. A legacy approver list that still contains a foreign user therefore cannot open the gate. With mode ALL such a stage cannot be left until the list is corrected: the stage fails closed, and the report lists it.

**Transition integrity.**
- `advanceToStage`:
  - reads, gates, closes the source and opens the target in **one transaction**, serialised by a per-candidate advisory lock (`tw:wf-assign:<candidateId>`, the same lock as assignment);
  - refuses a non-ACTIVE assignment (409) and an inactive target stage (400);
  - returns "already at stage" (409) **before** any write. Previously it closed the source first.
- `updateProgress`:
  - validates the status against the enum (400, previously a 500);
  - refuses re-opening a closed stage while another stage is open (409);
  - completes the assignment only on a real exit from the final stage;
  - is audited.
- `submitApproval` refuses a closed progress (409).

**Unchanged on purpose (pending decisions).**
- **BD-31.** A stage flagged `requiresApproval` with **no** approver configured can still be left (probe `BD31-REQUIRES-APPROVAL-NO-APPROVERS`). Who may complete a stage and whether stages may be skipped or moved backwards also stay as they are.
- **Legacy paths.** The legacy StageTemplate paths (`PATCH /applicants/:id/stage`, document-verification auto-advance, `/workflow/employees/...`) have no approval concept, so the gate does not apply there (`29` §3). The legacy `current-stage` change is now a single transaction.

## 5. B4 — assignment integrity, no backfill

**New assignments.**
- Stamped with the **candidate's** tenant (else the workflow's), never NULL because the pilot is off.
- A candidate and workflow of different tenants → 400 `WORKFLOW.TENANT_MISMATCH`.
- Check, withdrawal of the previous assignment (reassignment) and insert run in one transaction under the per-candidate lock.

**Existing rows are not changed.** The new read-only `backend/scripts/saas/workflow-tenant-inconsistency-report.ts`:
- runs in a `READ ONLY` transaction that is always rolled back;
- connects to loopback databases unless `--allow-remote` is passed;
- reports ids only;
- counts:
  - assignments without a stamp;
  - stamp ≠ person and stamp ≠ workflow;
  - candidates with several ACTIVE assignments;
  - assignments with several open stages;
  - progress on a foreign stage;
  - non-member stage users / access users / approvals;
  - legacy multiple IN_PROGRESS stages;
  - NULL-stamped visas and work permits.

It was run only against the synthetic fixture (`30`). **Running it in production needs separate authorisation. Correcting what it finds is a separate, reviewed decision (BD-09).**

## 6. B3 — global templates (BD-06 pending)

No new semantics. Global templates (`tenantId` NULL) stay **readable** by every tenant, and candidates can still be assigned to them; the assignment is stamped with the candidate's tenant. What is new: a tenant can no longer **modify** global configuration (rename, archive, delete, stages, access users). The response is 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`, and a platform principal is unaffected. The platform `?tenantId=` list filter is unchanged: today it lists only that tenant's own workflows; probe `BD06-L12-PLATFORM-TENANT-FILTER` records it.

## 7. B7 — notes (REV-035)

**Tenant scope.** Every note path is tenant-scoped through progress → assignment:
- add and delete use the same gate as the other progress mutations;
- both are audited;
- deleting an already deleted note is a 404.

**Reads.** A soft-deleted note is never returned. The stage-detail view used to return deleted notes.

**No new privacy semantics.**
- *Who may see a private note* is BD-30 / BD-32 (open). Each path keeps its existing behaviour, and probe `BD30-PRIVATE-NOTE-VISIBILITY` records it: the board hides private notes; the assignment and stage views return them inside the tenant.
- *Who may delete another author's note* is BD-32 (probe `BD32-NOTE-AUTHOR`, unchanged).

**Attachments.** The pipeline has no note attachments; candidate stage notes have no attachment model, and none was added. Profile-note attachments belong to the profile-notes module (§7.1).

### 7.1 Profile notes and their attachments (REV-035)

`/profile-notes` had only the JWT guard. Every authenticated user, Read Only included, could create, edit and delete notes and attachments (probe `BD-ROLE-READONLY-NOTE`). The tenant check let a request through whenever the owner **or the caller** had no tenant. Removing an attachment did not check that its note was still live.

`ProfileNotesService` now applies **one rule to a note and to its attachments**, so the attachment rule can never be weaker than the note rule:

1. **Tenant scope first.**
   - The owning employee / applicant must exist and be in the caller's selected tenant.
   - This is the same owner check as document upload and note-attachment download: `DocumentAccessPolicy.assertCanAttach`.
   - A PlatformAdmin whose level covers the request may act on any tenant (BD-01).
   - A NULL-tenant owner is not reachable from a tenant session.
   - A refusal is a 404, so a foreign id is never confirmed.
2. **Action permission.**
   - Reading needs the owner module's `:read`; every write needs its `:update`.
   - The modules are `employees` for EMPLOYEE and `applicants` for APPLICANT / CANDIDATE.
   - Resolved exactly like RolesGuard: the role held in the selected tenant plus the home agency's overrides. The tenant "System Admin" role holds every capability inside its tenant.
   - This is the rule the profile pages already applied before offering the note editor (`canEdit('employees' | 'applicants')`). The backend now enforces what the UI promised, so an authorised workflow is not removed.
   - A Read Only user keeps reading notes and downloading attachments, but can no longer write (403 `NOTE.ACTION_NOT_PERMITTED`).
   - Roles without the owner module's `:update` lose the write path that the UI never offered them: Compliance Officer and Finance on employee notes, and Read Only.
3. **Lifecycle and concurrency.**
   - Edit and delete are conditional writes (`deletedAt IS NULL`). An edit racing a delete cannot touch a deleted note. Of N concurrent deletes exactly one succeeds; the others get 404.
   - An attachment is written only if its note is still live under a row lock. Otherwise the object this request just uploaded is removed; a historical object is never removed.
   - Attachments of a deleted note cannot be removed or downloaded.
4. **Tenant stamp.** A new note is stamped with its **owner's** tenant, never the caller's session tenant (BD-03).

**Not changed.**
- No author rule: who may edit or delete another author's note is BD-32, still pending.
- No privacy flag. No schema change. Historical notes are untouched.
- No restriction on attachment file types: that would be new product semantics (`27` §4 R5).

New error codes: `NOTE.NOT_FOUND`, `NOTE.OWNER_NOT_FOUND`, `NOTE.ATTACHMENT_NOT_FOUND`, `NOTE.ACTION_NOT_PERMITTED`. They are localised in all six languages.

Paths: `29` §4. Tests: `06` `PN-READONLY-NOTE-01` (converted from the probe `BD-ROLE-READONLY-NOTE`) and `18-profile-notes-policy` (`30`).

## 8. B8 — candidate picker (FUNC-01, SEC-09 L10)

`GET /workflows/unassigned-candidates` is now declared before `GET /workflows/:id`, so the picker works for the first time. The pool is decided by the policy, not by a client id:
- a `workflowId` must be readable (a foreign id gets a 404);
- a platform principal is narrowed to that workflow's tenant;
- the search is AND-ed with the tenant predicate (it used to overwrite it);
- the "System Admin sees all tenants" branch is gone (BD-01).

The response shape is unchanged; the frontend's existing call works as is. The tripwire `WF-PICKER-ROUTE-01` was replaced, as it instructed, by the L10 tests. The probe `BD01-L12-SYSADMIN-PICKER` became the security test `WF-PICKER-SYSADMIN-01`.

## 9. B9 — deterministic concurrency

| Test | Setup | Result (`30`) |
|---|---|---|
| `WF-CONC-ASSIGN-01` | 8 parallel `POST /workflows/assign` of one candidate | 1 accepted, 7 `ALREADY_ASSIGNED`; 1 row, ACTIVE, stamped tenant A; 1 progress row |
| `WF-CONC-ADVANCE-01` | 8 parallel advances of one assignment | 1 accepted, 7 `ALREADY_AT_STAGE`; exactly one stage-2 row and one open stage |
| `WF-ADVANCE-NOOP-01` | advance to the current stage | 409, nothing written |

The guarantee comes from PostgreSQL transaction-scoped advisory locks, so it holds across processes and instances that share the database.

## 10. Other findings in scope

| Finding | Workflow portion | Result |
|---|---|---|
| SEC-07 (unscoped by-id paths) | workflow by-id reads and mutations | covered by the policy (`29`) |
| SEC-17 (`@Roles` OR permissions) | workflow controllers | unchanged: BD-07 pending; roles are now the ones held in the selected tenant (Package A) |
| SEC-21 (mass assignment) | `PATCH /workflows/:id` (`tenantId`), stage bodies | workflow fields explicit; stage fields whitelisted; `WF-MASS-TENANT-01` PASS. The remaining SEC-21 XFAIL is `EMP-MASS-DELETEDAT-01` (employees, outside Package B) |
| SEC-22 (unvalidated input) | progress status | validated against the enum (400). The remaining SEC-22 XFAIL is attendance (out of scope) |

## 11. Residuals and limits

- **Mismatched legacy rows.** Rows with conflicting tenant metadata fail closed for every tenant. Making them usable again is the BD-09 correction, which is not authorised (the report lists them).
- **Legacy foreign approvers.** A stage whose legacy approver list contains a foreign user in mode ALL cannot be left until an administrator fixes the list (fail closed).
- **Profile notes.** Roles without the owner module's `:update` no longer write notes. The UI never offered them the editor, but an external API client that relied on the gap is refused (§7.1).
- **No dedicated HTTP test** for some paths: copy, access users, legacy analytics, the legacy assignee and current-stage mutations, work permits and visas. They are covered by the shared policy code and by type checking; listed in `29` and `30`.
- **The pilot.** When the pilot is active its scope is used unchanged. All Phase 1.2 tests run with the pilot off, the production setting.
