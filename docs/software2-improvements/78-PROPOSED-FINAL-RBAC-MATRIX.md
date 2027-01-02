# 78 — Proposed Final RBAC Matrix (D-02) and Authorization Compatibility Proposals (S-1, D-01, D-03)

**Status:** **proposal only. Nothing here is approved, granted or implemented.** No role grant, decorator or authorization policy was changed for this document. The decisions D-01, D-02, D-03, R-01 – R-11 and D-07 stay **pending** (`08`) until the product owner approves them explicitly.
**Date:** 2026-12-06.
**Input:** the BD-07 compatibility inventory (`71` §2.1) and its route-by-route classification (`evidence/phase7a/authz/gap-classes.json`, produced by a read-only classifier over `role-gaps.json` and the route inventory). The classifier fails if any gap is left unclassified; all 252 are classified.

**What this document does not do** (the review's instructions, verbatim):
- "Restore role OR permission semantics."
- "Restore the System Admin bypass."
- "Automatically grant all missing permissions."
- "Remove permission decorators merely to restore access."

Every proposal below keeps BD-07 (approval 1.4): a route that declares both a role and a permission requires both.

**Default grants are not production grants.** Every figure here is computed from the **default role sets in the code** (`prisma/sync-permissions.ts`). The production role grants are unknown: they may have been edited through the Roles UI and have never been inspected, which is Phase 7B item 11 (`74`). The real impact of BD-07 in production can be stated only after that read-only comparison. Applying the approved matrix to an existing installation is a separate, authorized step (`79` P4 / P5), never a `db:sync-permissions` run.

## 1. How to read the numbers

Under BD-07, a gap is a (route, role) pair where:
- the route lists the role in `@Roles`;
- the role's default grant set holds **none** of the route's permissions.

Before BD-07, such a pair was allowed by the role alone (role OR permission). Now it is refused. The 252 pairs can be counted four ways, and each answers a different question:

| View | Total | 1 Legitimate (grant needed) | 2 Own-account self-service | 3 Intentional denial | 4 Obsolete / incorrect declaration | 5 Unresolved business decision |
|---|---|---|---|---|---|---|
| Route × role pairs | **252** (on 164 routes) | 68 | 24 | 71 | 11 | 78 |
| (Role, missing permission) groups (one grant decision each) | **81** | 21 | 14 | 18 | 11 | 25 |
| Unique permissions involved | **42** | 13 | 3 | 14 | 5 | 21 |
| User-facing functions | — | 18 | 1 | 13 | 4 | 17 |

Notes on the views:
- **Unique permissions overlap between classes.** The same permission can be a legitimate grant for one role and an intentional denial for another. The per-class figures therefore do not add up to 42.
- **Why the group view matters.** Under BD-07, granting permission P to role R opens exactly the routes that list R in `@Roles` and require P. A (role, permission) group is therefore one precise, reviewable decision, which is why §3 is organized by group. Over-granting can only happen on routes that already list the role.

Gaps by role and class (route × role pairs):

| Role | 1 | 2 | 3 | 4 | 5 | Total |
|---|---|---|---|---|---|---|
| HR Manager | 40 | 0 | 12 | 3 | 44 | 99 |
| Recruiter | 16 | 5 | 32 | 0 | 8 | 61 |
| Finance | 5 | 5 | 19 | 3 | 23 | 55 |
| Compliance Officer | 6 | 5 | 8 | 3 | 2 | 24 |
| Agency User | 0 | 5 | 0 | 0 | 1 | 6 |
| Read Only | 0 | 4 | 0 | 1 | 0 | 5 |
| Agency Manager | 1 | 0 | 0 | 0 | 0 | 1 |
| "Officer" (typo, not a role) | 0 | 0 | 0 | 1 | 0 | 1 |
| System Admin | 0 | 0 | 0 | 0 | 0 | 0 |

**Materiality.** Classes 1, 2 and 5 contain regressions that users will meet in daily work:
- Recruiters cannot assign or advance candidates on the pipeline board.
- HR cannot record attendance, run the recruitment pipelines or build reports.
- Five roles cannot open their own profile page or save their preferences.
- Finance cannot lock or unlock payroll periods.

These are **material default-role compatibility regressions** and they are **unresolved**. They fail closed, so there is no data exposure, but in accordance with the review instruction they prevent `ENGINEERING_READY_FOR_PHASE_7B` (`76` §1).

## 2. Proposed final matrix (roles × modules)

The legend separates what exists from what is proposed:

| Mark | Meaning |
|---|---|
| r c u d x | read, create, update, delete, export |
| plain text | the **current default** grant (unchanged) |
| **+ bold** | **class 1 proposed grant** (legitimate; approval D-02) |
| *?R-nn → rec.* | **class 5**: needs the business decision R-nn; the recommendation is shown, nothing is granted |
| S-1 | covered by the own-account policy (§4), **not** by a `users:*` grant |
| — | no access (intentional, class 3 where a route lists the role) |
| (decl.) | resolved by correcting the route declaration (class 4, §3.4) |

| Module | System Admin (tenant) | HR Manager | Recruiter | Compliance Officer | Finance | Agency Manager | Agency User | Read Only |
|---|---|---|---|---|---|---|---|---|
| Dashboard | r | r | r | r | r | — | — | r |
| Employees | r c u d x, agency access | r c u x, agency access | r; contracts / work history — | r | r | r u (own agency) | r u (own agency) | r |
| Applicants | r c u d x, approve, convert, bulk | r c u x, approve, convert, bulk, **+ d (delete, decide deletion requests)** | r c u x, convert, bulk | r; stage / owner —, export — | r; export — | r c u x, bulk, **+ deletion request** | r c u, *?R-10 deletion request → rec. yes* | r |
| Applications | r c u d | r c u | r c u | r | r | — | — | r |
| Documents | r c u d, verify, revert | r c u, verify | r c | r c u, verify | *?R-09 r → rec. no* | — | — | r; bulk download (decl.) |
| Workflows (pipelines) | r c u d | r u **+ c d** | r **+ c u d** | r u; *?R-08 legacy work permit / visa c → rec. yes* | — | — | — | r |
| Agencies | r c u d, permission overrides | r u; *?R-01 c → rec. no*; overrides — | r | **+ r** | r | r u | r | r |
| Compliance | r c u d, resolve | r, resolve, **+ u** | r | r, resolve, **+ u** | — | — | — | r |
| Reports | r c u d x | r x **+ c d**; export (decl.) | r | r x; export (decl.) | r x **+ c d**; export (decl.) | — | — | r |
| Notifications | r c u d | r c | r | r c | r | — | — | r |
| Users (administration) | r c u d, approve, override | r c u, approve, override | S-1 | S-1 | S-1 | r c u d (own agency) | S-1 | r; S-1 |
| Roles | r (edit: platform OPERATOR) | **+ r** (to assign roles) | — | — | — | — | — | r *(see R-11)* |
| Logs | r | r | r | r | r | — | — | r *(see R-11)* |
| Vehicles (fleet) | r c u d x | r; *?R-06 c u d x → decision* | — | r; export — | *?R-06 r x → rec. no* | — | — | r |
| Attendance | r c u d x | r x **+ c u d** | r; *?R-07 c u d → rec. no* | r | r x | — | — | r |
| Payroll locks | (attendance c / d) | **+** (via attendance c / d; R-02) | — | — | **+ lock / unlock** (attendance c / d; R-02) | — | — | — |
| Finance | r c u d x, status; bulk only with explicit `finance:bulk-create` (1.7) | *?R-03 r → rec. read only; c u d x → rec. no* | — | — | r c u d x, status; bulk explicit only (1.7) | — | — | r *(see R-11)* |
| Job ads | r c u d, publish | r c u, publish, **+ d** | r c u; d — | — | — | — | — | r |
| Company profiles | r c u d | r (decl.); *?R-04 c u d → decision* | — | r (decl.) | r (decl.); *?R-04 c u d → decision* | — | — | r |
| Settings (platform-wide) | read; write needs platform OPERATOR | read *?R-04 contract mapping*; write — | — | — | write — | — | — | r |
| Recycle bin | r; restore *R-05*; permanent delete: SUPER | r; restore *R-05* | — | r; restore *R-05* | — | — | — | r |
| Own account | S-1 | S-1 | S-1 | S-1 | S-1 | S-1 | S-1 | S-1 |

**Employees, agency roles (UI finding F-6, decision of 1 January 2027).** The "r (own agency)" cell is now served: the employee list, its counters, the detail and the photo list Agency Manager and Agency User, scoped to their own agency plus `canView` grants in the session tenant (`122` F-6). The "u" cell is served since the decision of 2 January 2027 (`122` F-6b), narrowed: the personal and contact fields and the photo of an employee the agency holds a `canEdit` grant for. Status, contract dates, job category, notes, agency and tenant, creation, deletion, export and the side views stay closed to the agency roles.

### Platform administrator levels (`PlatformAdmin`)

A platform level decides **cross-tenant** scope and the platform-only routes. Under BD-07, a platform administrator still needs the route's role **and** permission: there is no name or level bypass. In the fixture, U_PLATFORM holds System Admin.

| Level | Proposed (= current, no change) |
|---|---|
| SUPPORT | Cross-tenant **reads** (GET and declared read-only POSTs such as report preview and bulk download), and the platform-admin overview. No changes. |
| OPERATOR | SUPPORT plus operational changes, including the 29 `@PlatformOnly('OPERATOR')` routes: global settings (transaction types, work-history event types, contract document-type map, job types), role create / update, and platform notification tools. |
| SUPER | OPERATOR plus the 8 `@PlatformOnly('SUPER')` routes (destructive and platform-wide): role deletion, permanent recycle-bin deletion, backup / restore, log purge, agency hard delete, broadcast administration. It also manages tenant memberships (D-01) and grants platform levels. |

The 14 gaps on platform-only routes, where `@Roles` still lists HR Manager or Finance, are class 3. Those tenant roles can never pass, whatever their grants. Removing the inert names from `@Roles` is an optional clean-up that changes no access.

## 3. Classification by (role, permission) group

The complete route list for every group is in `evidence/phase7a/authz/gap-classes.json`. "Routes" is the number of route × role pairs in the group.

### 3.1 Class 1: legitimate, a grant is proposed (21 groups, 68 pairs)

| Role | Permission | Routes | Function | Reason |
|---|---|---|---|---|
| HR Manager | workflow:create | 14 | workflows: templates, stages, assignment, approval | HR runs the recruitment pipelines |
| HR Manager | workflow:delete | 5 | workflows: remove stages, access, assignments, notes | same ownership; note deletion stays limited by the note policy |
| HR Manager | attendance:create | 4 | attendance: record, bulk, bulk-apply (and lock a period, R-02) | HR records attendance |
| HR Manager | attendance:update | 3 | attendance: edit, clear, remove attachment | HR corrects attendance |
| HR Manager | attendance:delete | 3 | attendance: delete, reset a month (and unlock a period, R-02) | same |
| HR Manager | applicants:delete | 3 | delete applicant; decide deletion requests | HR decides agencies' deletion requests |
| HR Manager | roles:read | 3 | list roles and the matrix (read only) | HR creates users and must see the roles to assign one |
| HR Manager | reports:create | 2 | create / edit report definitions | HR builds its own reports |
| HR Manager | reports:delete | 1 | delete report definitions | same owner |
| HR Manager | compliance:update | 1 | update a compliance alert | HR already holds `compliance:resolve` |
| HR Manager | job-ads:delete | 1 | delete a job ad | HR already creates and publishes |
| Recruiter | workflow:create | 8 | assign, bulk assign, advance, approve, stage notes | core recruitment work |
| Recruiter | workflow:update | 5 | progress, current stage, flag, complete | core recruitment work |
| Recruiter | workflow:delete | 3 | remove assignments, delete notes | pipeline housekeeping, note policy unchanged |
| Compliance Officer | agencies:read | 5 | read agencies and their users | compliance checks agency staff |
| Compliance Officer | compliance:update | 1 | update a compliance alert | core function |
| Finance | attendance:create | 1 | lock a payroll period | Finance closes payroll (the route lists Finance; no other attendance route does) |
| Finance | attendance:delete | 1 | unlock a payroll period | same |
| Finance | reports:create | 2 | create / edit report definitions | financial reports |
| Finance | reports:delete | 1 | delete report definitions | same owner |
| Agency Manager | applicants:delete | 1 | **request** deletion (HR decides) | the route lists the agency roles explicitly |

**Precision check.** For each group, the grant opens only the routes listed in the evidence for that group, because BD-07 also requires the role. One example: Finance + `attendance:create` opens only `POST /attendance/locked-periods`. No other attendance write lists Finance.

**R-02 (pending, not a blocker).** Payroll locks share the attendance permissions. HR (+ `attendance:create`) can therefore also lock periods, and Finance (+ `attendance:create`) can only lock. If locking must be separated from recording attendance, a dedicated `attendance:lock` permission would be introduced. That is a declaration change, decided under R-02.

### 3.2 Class 2: own-account self-service (14 groups, 24 pairs, 1 function)

Affected roles: Recruiter, Compliance Officer, Finance and Agency User, plus Read Only for writes.

| Route | Declared permission | Effect today |
|---|---|---|
| `GET /users/me` | `users:read` | refused for these roles; the profile page falls back to an empty state |
| `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` | `users:update` | refused for these roles |
| `POST /users/me/photo` | `users:create` | refused for these roles |

The fix is **not** a `users:*` grant: that would also open user administration routes that list these roles. The proposal is S-1 (§4).

### 3.3 Class 3: intentional denial (18 groups, 71 pairs)

These stay denied and need no decision beyond confirming the matrix:

| Role | Permission | Routes | Function | Reason |
|---|---|---|---|---|
| Recruiter | employees:update | 11 | contracts and work history | HR records; Recruiter keeps read |
| Recruiter | vehicles:read | 11 | fleet | not recruitment data |
| Recruiter | finance:read | 9 | finance | least privilege |
| Recruiter | job-ads:delete | 1 | delete a job ad | stays with HR |
| Finance | workflow:read | 10 | pipelines | not finance work |
| Finance | job-ads:read | 3 | job ads | not finance work |
| Finance | applicants:export | 2 | bulk applicant export | personal-data export, least privilege |
| Finance | compliance:read | 1 | compliance dashboard | not finance work |
| Finance | settings:create / update / delete | 3 | global transaction types | **platform-only** (OPERATOR); the tenant role never passes |
| HR Manager | settings:create / update | 11 | global job types, transaction types, event types, contract map | **platform-only** (OPERATOR) |
| HR Manager | agencies:manage-permissions | 1 | agency permission overrides | tenant administrator function |
| Compliance Officer | vehicles:export | 3 | fleet exports | export is separate; read stays |
| Compliance Officer | applicants:export | 2 | bulk applicant export | least privilege |
| Compliance Officer | applicants:update | 2 | applicant stage / owner | recruitment work |
| Compliance Officer | finance:read | 1 | employee financial profile | least privilege |

### 3.4 Class 4: obsolete or incorrect route declaration (11 groups, 11 pairs, 5 routes)

These are corrections to the route declaration itself. **None of them removes a permission check.** Each replaces a wrong check with the right one or fixes a typo.

| Route | Problem | Proposed declaration | Effect |
|---|---|---|---|
| `GET /company-profiles` | `@Roles` lists "Officer", which is not a role | replace with "Compliance Officer" (or remove the name) | removes a dead entry |
| `GET /company-profiles/:id` | detail requires `settings:read`; the list requires `attendance:read` | `attendance:read`, the same as the list | HR, Compliance Officer and Finance see the detail of profiles they can already list |
| `POST /documents/bulk-download` | a read (ZIP of documents the caller may read) declared as `documents:create` | `documents:read`; the per-document policy is unchanged | Read Only and anyone with document read can bulk-download what they may read. **For Finance this also depends on R-09** (Finance has no `documents:read`) |
| `POST /reports/:id/export` | declared `reports:create` although `reports:export` exists | `reports:export` | HR, Compliance Officer and Finance, who already hold `reports:export`, can export |
| `POST /recycle-bin/:entityType/:id/restore` | declared `recycle-bin:create` although `recycle-bin:restore` exists (held by no default role) | `recycle-bin:restore` | **after** the correction, who restores is **R-05**. Until R-05 is decided, only roles granted `recycle-bin:restore` restore; recommendation: System Admin only |

### 3.5 Class 5: unresolved business decision (25 groups, 78 pairs)

| Decision | Roles × permissions (routes) | Question | Recommendation |
|---|---|---|---|
| **R-01** | HR × agencies:create (1) | May HR create partner agencies? | No: tenant System Admin only |
| **R-03** | HR × finance:read (10), :create (1), :update (4), :delete (1), :export (1) | Does HR see or change employee and applicant finances? | Read only; changes stay with Finance |
| **R-04** | HR × settings:create / update / delete (3) and settings:read (1, contract mapping); Finance × settings:create / update / delete (3) | Who maintains the company (employer) profiles? Who reads the contract mapping? | Decision needed (HR, Finance, or the tenant System Admin only). Note: these routes use `settings:*`, which also guards platform settings. A dedicated `company-profiles:*` permission would avoid coupling |
| **R-06** | HR × vehicles:create (7), :update (5), :delete (7), :export (3); Finance × vehicles:read (11), :export + read (3) | Who manages the fleet? Does Finance see vehicle costs? | Decision needed for HR; Finance: no until decided |
| **R-07** | Recruiter × attendance:create (3), :update (3), :delete (2) | Do recruiters record attendance? | No (HR) |
| **R-08** | Compliance Officer × workflow:create (2, legacy work permits / visas) | Does the Compliance Officer open work-permit and visa cases? | Yes |
| **R-09** | Finance × documents:read (6) | Does Finance need the document module? | No (it has its own finance attachments) |
| **R-10** | Agency User × applicants:delete (1, deletion request) | May an agency user, not only the manager, request a deletion? | Yes; it is only a request that HR decides |

Two further pending decisions arise from this review but are not gaps:
- **R-02:** a separate payroll-lock permission (§3.1).
- **R-05:** who restores from the recycle bin (§3.4).

**R-11 (new, from `79` §2):** Read Only receives **every** `:read` permission by default, including `users:read`, `roles:read`, `logs:read`, `finance:read` and `settings:read`. Should Read Only be limited to the business modules? The recommendation is to exclude logs, roles, the user directory and finance unless a deployment needs them. This is a narrowing, so it can only reduce access. It is still a decision, because existing Read Only users would lose access.

## 4. S-1: own-account self-service policy (proposal)

**Problem.** The own-account routes are declared like user administration (`users:read`, `users:update`, `users:create`). Under BD-07, five roles can no longer read or edit their own profile. A `users:*` grant would be wrong: it would open the user directory and user administration on every route that lists these roles.

**Proposed policy.** "Own account" becomes its own authorization rule, applied by a dedicated guard on the own-account routes only:

1. **Authenticated and identity-bound.** The target is always the session user (`@CurrentUser('id')`). No route accepts a user id. This is already true today and stays a test invariant.
2. **No `users:*` permission is required, and none is granted.** Instead, `@Roles` and the `users:*` decorators on these routes are replaced by an `@OwnAccount()` policy. This is **not** "removing decorators to restore access": the routes keep an explicit, tested policy (authenticated, identity-bound, tenant rule below, field allowlist), and the user-administration routes keep `users:*` unchanged.
3. **Tenant association (BD-45).** The principal must have an ACTIVE membership in its session tenant, or be a platform administrator. A tenantless non-platform principal stays refused, exactly as today (`AUTH.TENANT_MEMBERSHIP_REQUIRED`). S-1 does not relax BD-45. `/auth/me`, `/auth/change-password`, `/auth/2fa/*` and `/notifications/preferences` keep their current behaviour.
4. **Restricted fields.** `PATCH /users/profile` keeps the server allowlist: phone, date of birth, gender, citizenship, address lines, city, country and postal code. The following are never writable through own-account routes: role, status, tenant, agency, e-mail, platform level and password. Password changes keep the `/auth/change-password` flow.
5. **Preferences validation (finding, to fix with S-1).** `UpdatePreferencesDto` accepts any string for `preferredLanguage` and `timeZone`, and any object for `notificationPrefs` (only `@IsOptional`). Proposed:
   - `preferredLanguage` ∈ {en, ar, de, sk, ru, tr} (the six supported languages);
   - `timeZone` must be a valid IANA zone;
   - `notificationPrefs` is either removed from this DTO (per-event preferences live in `/notifications/preferences`) or validated against the same schema.
   Today these fields can only be written by roles that hold `users:update`, and only for the caller's own record.
6. **Photo.** `POST /users/me/photo` keeps:
   - image MIME types only, 5 MB;
   - the **private** storage class (`users/<id>/avatars`, BD-46);
   - delivery through the authorized, signed path. No public object, no URL in logs.
7. **Legacy route.** `PATCH /users/me/profile` has no frontend caller. Proposal: make it an alias of `PATCH /users/profile` with the same allowlist, or retire it after one release. Either way, it must never accept more fields than `/users/profile`.
8. **Tests to add with the change:**
   - each of the eight roles reads and updates its own profile and preferences and uploads its own photo;
   - a restricted field is rejected or ignored and not stored;
   - another user's record cannot be addressed;
   - a tenantless non-platform principal is refused;
   - a revoked membership is refused on the next request;
   - an invalid language or time zone gets a 400;
   - the photo object is private.

**Approval requested:** S-1 as described, items 1 – 8.

## 5. D-01: who may grant or revoke tenant memberships (proposal)

**Today.** `TenantMembersController.assertCanManage` allows a membership change (GET / POST `/tenants/:id/memberships`, DELETE `/:userId`, PUT `/:userId/role`) for:
- a platform SUPER, or
- a principal whose **role name** is "System Admin" and whose session tenant is the target tenant.

No **permission** is checked. This is the last role-name-only check on a security-relevant mutation. It is consistent with neither BD-07 (role **and** permission) nor 1.4's "System Admin name must not bypass sensitive permissions". It is not an exposure: the action stays inside the caller's own tenant and is refused for other roles. It is recorded as pending item #42 (D-01).

**Proposal.**
1. Introduce `tenants:manage-members`, granted by default to System Admin only, and require it **together with** the System Admin role and the session-tenant match. A revocation of the permission then takes effect (BD-07). Platform SUPER keeps cross-tenant management.
2. Guardrails:
   - Nobody can change their own membership or role.
   - The last active System Admin of a tenant cannot be removed or demoted.
   - Granting the System Admin role requires the caller to be a System Admin.
   - Every change writes an audit entry: actor, target, before and after.
   - A removed membership is refused on the next request (already true, SEC-12).
3. Tests:
   - positive: System Admin with the permission, and SUPER;
   - negative: System Admin without the permission, another role, another tenant, self-change, last admin;
   - audit row present.

**Approval requested:** the permission, the guardrails and its default holder.

## 6. D-03: memberships for bulk-imported users (proposal)

**Today.**
- A single user creation (`users.service` create) **upserts a tenant membership** (best-effort) for the agency's tenant, or else the caller's tenant.
- `POST /users/bulk-import` (System Admin / HR Manager + `users:create`) creates users with status PENDING and an empty password hash, and runs `assertNewUserAssignable`, but **creates no membership**.

Bulk-imported users are therefore tenantless. Under BD-45 they are refused at login until someone adds a membership by hand. This fails closed, so there is no exposure, but the import is unusable.

**Proposal.**
1. Bulk import creates the membership **under the same rules as single creation**:
   - the agency's tenant if an agency is given (the agency must belong to the caller's tenant);
   - otherwise the caller's session tenant;
   - status ACTIVE;
   - the imported role as the membership role, subject to the same role-assignment rules (no System Admin unless the caller is one).
2. User and membership are created **in one transaction per user**. A user without its membership is never committed, and the per-row result reports both.
3. The best-effort `upsert` in single creation becomes transactional too, for the same reason.
4. **No backfill.** Existing historical accounts without a membership are **not** assigned to a tenant automatically, as the review requires. They stay in the read-only legacy report (`evidence/phase7a/legacy-tenantless-report`, BD-45). Any assignment is a separate, explicit, per-account decision by an authorized administrator.
5. Tests:
   - an imported user can log in after activation and sees only its tenant;
   - an import into another tenant's agency is refused;
   - a membership failure rolls back that user;
   - historical tenantless accounts are untouched (count before = after).

**Approval requested:** items 1 – 4.

## 7. Recommended approval package

The product owner can approve these independently. None of them is approved by this document.

| Package | Content | Effect on readiness |
|---|---|---|
| **A** | **D-02 class 1** grants (§3.1, 21 groups) and **class 4** declaration corrections (§3.4, 5 routes) | Removes 68 + 11 regression pairs: pipelines, attendance, reports, payroll locks, report export, company-profile detail |
| **B** | **S-1** own-account policy (§4) | Removes 24 pairs; fixes the preferences validation finding |
| **C** | **R-01 – R-11** decisions (§3.5) | Removes or confirms 78 pairs |
| **D** | **D-01** (§5) and **D-03** (§6) | Closes #42 and makes bulk import usable |
| **E** | **D-07** permission-synchronization design (`79`) | Required **before** any grant from A – D is applied to an existing installation |

**Implementation order after approval:**
1. E, the safe tool;
2. A and B (code and default sets, with tests);
3. C;
4. D.

The application to an existing installation (Phase 7B / 7C) is a P5 change set (`79`) per approved package. It is preceded by the read-only comparison with the real production grants (Phase 7B item 11).
