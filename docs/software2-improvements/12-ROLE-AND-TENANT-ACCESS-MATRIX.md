# 12 — Role and Tenant Access Matrix (REV-008)

| Item | Value |
|---|---|
| Commit | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Sources | Permission data: the Mode B fixture database after the canonical `prisma/seed.ts` and `prisma/sync-permissions.ts` (`09` §2.2). Route rules: `@Roles` / `@RequirePermission` in the controllers. Behaviour: the Phase 1.0 HTTP suite (`10`). |
| Changes made | **None.** No role, permission, guard or role-name check was changed. Every "observation" below is a statement of current behaviour, not a decision. |
| Pending decisions | BD-01 … BD-10 stay **Open** (`08`). This document gives evidence for them and does not assume an answer. |

## 1. How access is decided today

`RolesGuard` (`backend/src/auth/guards/roles.guard.ts`) grants access to a route when **any** of these is true:

| # | Rule | Effect |
|---|---|---|
| 1 | The route declares neither `@Roles` nor `@RequirePermission` | Any authenticated user (for example `/profile-notes`, `/notifications`) |
| 2 | `user.role === 'System Admin'` | **Universal bypass**, independent of the role's permissions and of the tenant |
| 3 | `user.role` is in the route's `@Roles(...)` list | Access, **even if the role lacks the route's permission** |
| 4 | The user holds one of the route's `@RequirePermission(...)` keys (role permissions merged with agency overrides, resolved per request) | Access |

Consequences:
- `@Roles` and `@RequirePermission` are **OR**-combined (SEC-17, BD-07). Revoking a permission from a role that is named in a route's `@Roles` list has no effect on that route.
- Rule 2 is tied to the role **name**. A tenant that has a user with the "System Admin" role gets the bypass, whatever its permission rows say.
- Tenant isolation is **not** part of `RolesGuard`. It is enforced (or not) per service method (`04` §2).

## 2. Effective permission matrix (built-in roles, from the database)

99 permissions in total. `C R U D` = create, read, update, delete; other words are named permissions of the module.

| Module | System Admin | HR Manager | Compliance Officer | Recruiter | Agency Manager | Agency User | Finance | Read Only |
|---|---|---|---|---|---|---|---|---|
| agencies | manage-permissions C R U D | R U | — | R | R U | R | R | R |
| applicants | approve bulk-action bulk_status convert convert_lead export manage_financial reassign_agency view_financial C R U D | approve bulk-action convert export C R U | R | bulk-action convert export C R U | bulk-action export C R U | C R U | R | R |
| applications | C R U D | C R U | R | C R U | — | — | R | R |
| attendance | export C R U D | export R | R | R | — | — | export R | R |
| compliance | resolve C R U D | resolve R | resolve R | R | — | — | — | R |
| dashboard | C R U D | R | R | R | — | — | R | R |
| documents | verify C R U D | verify C R U | verify C R U | C R | — | — | — | R |
| employees | export manage-agency-access C R U D | export manage-agency-access C R U | R | R | R U | R U | R | R |
| finance | export status C R U D | — | — | — | — | — | export status C R U D | R |
| job-ads | publish C R U D | publish C R U | — | C R U | — | — | — | R |
| logs | C R U D | R | R | R | — | — | R | R |
| notifications | C R U D | C R | C R | R | — | — | R | R |
| recycle-bin | restore C R U D | R | R | — | — | — | — | R |
| reports | export C R U D | export R | export R | R | — | — | export R | R |
| roles | C R U D | — | — | — | — | — | — | R |
| settings | C R U D | — | — | — | — | — | — | R |
| users | approve override C R U D | approve override C R U | — | — | C R U D | — | — | R |
| vehicles | export C R U D | R | R | — | — | — | — | R |
| workflow | C R U D | R U | R U | R | — | — | — | R |
| **Count** | **99** | **44** | **20** | **23** | **13** | **6** | **17** | **19** |

Agency overrides (`AgencyPermissionOverride`) can add or remove permissions per agency. None exist in the fixture.

## 3. Where route role lists grant more than the permission matrix (OR semantics)

Each row is a route where a role is listed in `@Roles` but **does not** hold the route's permission. Under the current OR rule, the role has access anyway. Rows marked **observed** were exercised by the Phase 1.0 suite (same-tenant, positive tests). The others come from reading the controllers.

| Route | Required permission | Role(s) granted only by the `@Roles` list | Evidence |
|---|---|---|---|
| `POST /recycle-bin/:type/:id/restore` | `recycle-bin:create` | HR Manager, Compliance Officer (both hold only `recycle-bin` R) | **Observed**: `RB-RESTORE-SAME-01` as HR Manager → 201 |
| `POST /attendance` (and `bulk`, `bulk-apply`) | `attendance:create` | HR Manager (export R), Recruiter (R) | **Observed**: `ATT-CREATE-SAME-01` as HR Manager → 201 |
| `POST /workflows/assign`, `POST /workflows/assignments/:id/advance`, `POST /workflows/progress/:id/notes` | `workflow:create` | HR Manager (R U), Recruiter (R) | **Observed**: `WF-ASSIGN-SAME-01`, `WF-ADVANCE-SAME-01` as HR Manager → 201 |
| `DELETE /workflows/notes/:id` | `workflow:delete` | Recruiter (R) | **Observed**: `BD32-NOTE-AUTHOR` as Recruiter → 200 |
| `PATCH /compliance/alerts/:id` | `compliance:update` | HR Manager, Compliance Officer (resolve R) | **Observed** cross-tenant: `COMP-ALERT-UPDATE-CROSS-01` as HR Manager (SEC-32) |
| `GET /documents`, `/:id`, `/:id/file`, `/kpis`, `/entity/…` | `documents:read` | Finance (no `documents` permission) | Controller |
| `POST /documents/bulk-download` | `documents:create` | Read Only, Finance | Controller |
| `GET /logs` | `logs:read` | — (all listed roles hold it) | Controller |
| `POST/PATCH/DELETE /contracts…` | `employees:update` | Recruiter (employees R) | Controller |
| `PATCH /reports/:id/visibility`, `POST /reports/:id/share` | `reports:read` | — (a read permission guards a sharing mutation) | Controller |
| `/profile-notes` (all methods) | none | Every authenticated user, including Read Only and agency users | **Observed**: `BD-ROLE-READONLY-NOTE` (create 201; delete another author's note 200) |

Routes where only the permission path applies (roles not in the list): Agency Manager and Agency User, whose access comes from permissions alone (for example `users` C R U D for Agency Manager).

**No role behaviour is changed in Phase 1.0.** Whether these grants are intended is a product decision (BD-07 for the OR rule; the role rows above for the individual grants).

## 4. Tenant access matrix per actor (observed in production mode, pilot OFF)

| Actor (fixture) | Identification | Session tenant | Own tenant | Other tenant | Notes |
|---|---|---|---|---|---|
| Tenant staff, single membership (`U_A_HR`, `U_A_RECRUITER`, …) | Role name + permissions | JWT `tenantId` ?? home agency's tenant | Full role access | Denied on the retrofitted paths (`10` §4.2); **reachable through the defects** in `10` §4.1 | |
| Partner-agency manager (`U_A_AGENCY`, agency A2 in tenant A) | Agency Manager role | Tenant A | Own agency's employees + granted employees (`EmployeeAgencyAccess`) | Through `search`/`driversOnly` (SEC-04) | `EMP-GRANT-01` PASS: `canView` grant honoured, `canView=false` grant hidden |
| User with the "System Admin" **role**, no `PlatformAdmin` row (`U_A_SYSADMIN`) | Role **name** | Tenant A | Everything (guard bypass) | `?tenantId=` override, delete, log delete, hard delete across tenants (`BD01-*`) | Platform-wide or tenant-only: **BD-01, open** |
| Multi-membership user (`U_MULTI`, `U_REVOKE`, `U_2FA`) | Memberships in A and B | Selected at `login-v2` / `switch-tenant` | Per selected tenant | Foreign switch denied (401) | Selection lost after refresh and 2FA; **revocation not enforced** until the user logs in again (SEC-12) |
| User with only a REMOVED membership in B (`U_A_NOMEMBER`) | Home tenant A | Tenant A | Tenant A | `login-v2` to B denied (401) | Still received a tenant-B document notification (SEC-06 fan-out) |
| Platform admin (`U_PLATFORM`, `PlatformAdmin` SUPER) | `PlatformAdmin` row | Home agency's tenant | — | Cross-tenant reads (`AUTH-PLATFORM-01`) | Receives document notifications of customer tenants (`BD08-*`; BD-08 open) |
| Anonymous | — | — | — | Public upload attaches documents to any applicant (SEC-15) | All other tested routes: 401 |

Legacy **NULL-tenant** records:

| Record | Observed | Decision |
|---|---|---|
| Employee with `tenantId NULL` (`E_NULL`) | Returned by tenant-A employee search (part of SEC-04) | BD-09 (backfill) |
| Document with `tenantId NULL`, owner in tenant A | Detail 200 for tenant A, absent from the list | BD-09 |
| Document with `tenantId` ≠ owner tenant (both directions) | List and detail disagree (`BD09-DOC-MISMATCH`) | BD-09; SEC-13 |
| Workflow with `tenantId NULL` (global template) | Visible to tenant A, **and modifiable** by tenant A's HR Manager | BD-06 |

## 5. Evidence for the pending business decisions BD-01 … BD-10

The alternatives below are labelled. The suite records behaviour; it does not choose. Tests listed under "Probe" report OBSERVED and are never PASS or FAIL. If a decision is taken, its probes become ordinary tests with the decided expectation.

| ID | Question (`08`) | Phase 1.0 evidence | Alternative A and its consequence | Alternative B and its consequence | Probe(s) | Status |
|---|---|---|---|---|---|---|
| BD-01 | "System Admin" role: platform-wide or tenant administrator? | The role name crosses tenants for read, delete, log delete and permanent delete | **A: platform-wide.** Current behaviour is intended. Every customer tenant that has a "System Admin" user has platform power, which needs the BD-04 facts to assess. | **B: tenant administrator.** The 4 probes are defects; SEC-11 and SEC-20 move into the fix scope; platform authority comes only from `PlatformAdmin`. | `BD01-SYSADMIN-TENANT-OVERRIDE`, `BD01-DOC-DELETE-CROSS`, `BD01-LOG-DELETE-CROSS`, `BD01-RB-HARD-CROSS` | Open |
| BD-02 | Production configuration values | The baseline assumes `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED` unset and JWT secrets set (`09` §4.1) | Values as assumed: SEC-01 and SEC-08 are live in production | `TENANT_LOGIN_REQUIRED=true` / `TENANT_SAFE_REPORTS_ENABLED=true`: SEC-01 / SEC-08 are latent (code fix still required) | — (configuration) | Open |
| BD-03 | Master tenant over customer tenants? | No master-tenant model exists. The suite did **not** grant the owner tenant `tempworks` any extra rights, and no path that does so was found. | **A: no master tenant.** Matches the code. | **B: master tenant.** New, explicitly designed and audited feature; not an interpretation of current behaviour. | — | Open |
| BD-04 | Facts of the TW-025 report | `10` §4.3 ranks the hypotheses. The root cause is **NOT_YET_VERIFIED**. | — | — | — | Open |
| BD-05 | Meaning of "All Tenants" | Not HTTP-tested (UI filter semantics). Platform admin cross-tenant read by id: `AUTH-PLATFORM-01`. | Platform users: all tenants | Platform users: selected tenant only | — | Open |
| BD-06 | Global workflow templates | Visible to every tenant and **modifiable** by a tenant HR Manager | **A: shared and editable by all.** Current behaviour is intended. One tenant's edit changes every tenant's template. | **B: shared read-only, copied before use.** The modification is a defect. | `BD06-GLOBAL-TEMPLATE` | Open |
| BD-07 | `@Roles` + `@RequirePermission`: AND or OR? | §3: 6 observed and 5 controller-level cases where a role list grants more than the permission matrix | **A: keep OR.** The matrix in §2 is not the effective access. | **B: AND.** Every row of §3 loses access unless the matrix is extended first. Needs a permission audit **before** the switch. | — (§3 rows) | Open |
| BD-08 | Cross-tenant notification recipients | Tenant-B staff receive tenant-A document notifications (`NOTIF-FANOUT-CROSS-01`). The platform admin receives them too. | **A: platform staff opted in.** The platform-admin notification is intended. | **B: owner tenant only.** It is a defect. In both cases, notifying *another customer tenant's* staff is a defect (SEC-06): neither alternative makes tenant B's staff recipients of tenant A's documents. | `BD08-PLATFORM-NOTIFICATIONS` | Open |
| BD-09 | Document tenant backfill | Mismatched and NULL-tenant documents behave inconsistently (§4) | **A: backfill to the owner tenant** (dry-run first; operations runs it). List and detail agree. | **B: leave the data.** The code must then choose one tenant notion for both list and detail. | `BD09-DOC-MISMATCH`, `BD09-DOC-NULL-TENANT` | Open |
| BD-10 | SUPPORT-level platform admins; documents of shared employees | Only `PlatformAdmin` SUPER was tested. Agency grants govern employee visibility (`EMP-GRANT-01`). Documents of shared employees were not tested. | SUPPORT read-only with audit | SUPPORT without document access | — (not covered; candidate for a later probe) | Open |

Additional decision-dependent observations, outside BD-01…BD-10:

| Probe | Decision | Observation |
|---|---|---|
| `BD31-STAGE-APPROVAL-BYPASS` | BD-31 | Advancing past an approval stage is refused (403 `WORKFLOW.APPROVAL_PENDING`), consistent with every proposed alternative |
| `BD32-NOTE-AUTHOR` | BD-32 | Any write role can delete another author's workflow note |
| `BD-ROLE-READONLY-NOTE` | Role semantics (§3) | Read Only can create profile notes and delete other authors' notes |

## 6. Proposals that need product-owner approval (none implemented)

1. Decide BD-01. Until then, Phase 1.1 must not change "System Admin" behaviour, and the `BD01-*` probes stay OBSERVED.
2. Decide BD-07. If AND semantics are chosen, first extend the permission matrix for every row in §3 that should keep access. Otherwise users lose access on the day of the switch.
3. Decide whether Read Only and agency users may write profile notes (SEC-19), and whether note deletion is author-only (BD-32).
4. Decide whether Finance should read documents, and Read Only should bulk-download documents (§3 rows granted only by role lists).
5. Decide BD-06 before any workflow-scoping fix, because the fix differs between the two alternatives.
