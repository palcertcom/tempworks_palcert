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
| 2 | `user.role === 'System Admin'` | **Universal bypass**, independent of the role's permissions and of the tenant. **Phase 1.2 (BD-01 approved):** the bypass now applies only to the role held **in the selected tenant**, so it is a tenant-administrator capability. It never grants platform authority, which comes only from a `PlatformAdmin` row whose level covers the request (§9) |
| 3 | `user.role` is in the route's `@Roles(...)` list | Access, **even if the role lacks the route's permission** |
| 4 | The user holds one of the route's `@RequirePermission(...)` keys (role permissions merged with agency overrides, resolved per request) | Access |

Consequences:
- `@Roles` and `@RequirePermission` are **OR**-combined (SEC-17, BD-07). Revoking a permission from a role that is named in a route's `@Roles` list has no effect on that route.
- Rule 2 is tied to the role **name**. A tenant that has a user with the "System Admin" role gets the bypass, whatever its permission rows say.
- Tenant isolation is **not** part of `RolesGuard`. It is enforced (or not) per service method (`04` §2).
- **Phase 1.1-B (documents only).** After the guard, every document path, and every path that reaches documents through employees, contracts, compliance or the recycle bin, goes through the central `DocumentAccessPolicy`.
  - The owner decides the tenant.
  - A non-platform caller must have that tenant selected.
  - Only a `PlatformAdmin` row is platform authority on by-id paths. The "System Admin" role name still bypasses the guard (rule 2) and still drives the list `?tenantId=` override (BD-01, open).
  - Full matrix: `22`.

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
| `POST/PATCH/DELETE /contracts…` | `employees:update` | Recruiter (employees R) | Controller |
| `PATCH /reports/:id/visibility`, `POST /reports/:id/share` | `reports:read` | Not an OR case: a **read** permission guards a sharing mutation, so every role that can read reports can share them | Controller |
| `/profile-notes` (all methods) | none | Every authenticated user, including Read Only and agency users | **Observed (Phase 1.0)**: `BD-ROLE-READONLY-NOTE` (create 201; delete another author's note 200). **Phase 1.2 (B7):** the service now requires the owner module's `:read` / `:update`, the rule the profile pages already applied. Read Only reads but no longer writes (`PN-READONLY-NOTE-01`) |

Routes where only the permission path applies (roles not in the list): Agency Manager and Agency User, whose access comes from permissions alone (for example `users` C R U D for Agency Manager).

**No role behaviour is changed in Phase 1.0.** Whether these grants are intended is a product decision (BD-07 for the OR rule; the role rows above for the individual grants).

## 4. Tenant access matrix per actor (observed in production mode, pilot OFF)

| Actor (fixture) | Identification | Session tenant | Own tenant | Other tenant | Notes |
|---|---|---|---|---|---|
| Tenant staff, single membership (`U_A_HR`, `U_A_RECRUITER`, …) | Role name + permissions | JWT `tenantId` ?? home agency's tenant | Full role access | Denied on the retrofitted paths (`10` §4.2); **reachable through the defects** in `10` §4.1 | |
| Partner-agency manager (`U_A_AGENCY`, agency A2 in tenant A) | Agency Manager role | Tenant A | Own agency's employees + granted employees (`EmployeeAgencyAccess`) | Phase 1.0: through `search`/`driversOnly` (SEC-04). **Phase 1.2: denied** (SEC-04 closed in code). Employee sharing never shares documents (BD-10) | `EMP-GRANT-01` PASS: `canView` grant honoured, `canView=false` grant hidden |
| User with the "System Admin" **role**, no `PlatformAdmin` row (`U_A_SYSADMIN`) | Role **name** | Tenant A | Everything (guard bypass) | Phase 1.0: `?tenantId=` override, delete, log delete, hard delete across tenants (`BD01-*`). **Phase 1.2: denied**; tenant administrator only (BD-01 approved 2026-12-04; `14-tenant-authority`, `WF-PICKER-SYSADMIN-01`) | |
| Multi-membership user (`U_MULTI`, `U_REVOKE`, `U_2FA`) | Memberships in A and B | Selected at `login-v2` / `switch-tenant` | Per selected tenant | Foreign switch denied (401) | Phase 1.0: selection lost after refresh and 2FA, and revocation not enforced until the next login (SEC-12). **Phase 1.1-A (code):** selection kept through refresh, switch and 2FA; a removed or suspended membership or a suspended tenant is rejected at the next request (`16` §6) |
| User with only a REMOVED membership in B (`U_A_NOMEMBER`) | Home tenant A | Tenant A | Tenant A | `login-v2` to B denied (401) | Still received a tenant-B document notification (SEC-06 fan-out) |
| Platform admin (`U_PLATFORM`, `PlatformAdmin` SUPER) | `PlatformAdmin` row | Home agency's tenant | — | Cross-tenant reads (`AUTH-PLATFORM-01`) | Receives document notifications of customer tenants (`BD08-*`; BD-08 open) |
| Anonymous | — | — | — | **Phase 1.1-C:** public upload only with the capability issued for that application (SEC-15 closed in code); static `/uploads` serves public assets and personal images only | All other tested routes: 401 |
| Attendance-only principal (`U_A_ATTCLERK`, custom role with `attendance:read`) | Permission | Tenant A | Read / download of tenant-A **attendance** documents only; no list, no mutation, no upload | Denied | Phase 1.1-C (REV-027), `DOCC-CAP-ATTENDANCE-*` |
| Employees-read-only principal (`U_A_EMPREADER`, custom role with `employees:read`) | Permission | Tenant A | Employee records; **no** documents, directly or through the employee view | Denied | Phase 1.1-C (REV-027), `DOCC-CAP-EMPREADER-01` |

Legacy **NULL-tenant** records:

| Record | Observed | Decision |
|---|---|---|
| Employee with `tenantId NULL` (`E_NULL`) | Returned by tenant-A employee search (part of SEC-04). **Phase 1.2:** not returned; its profile notes are not reachable from a tenant session (`PN-NULL-OWNER-01`) | BD-09 (backfill) |
| Document with `tenantId NULL`, owner in tenant A | Detail 200 for tenant A, absent from the list. **Phase 1.1-B:** an owner with a tenant decides (owner-authoritative); a NULL-tenant owner (`D_NULL`) is hidden from tenant users (detail 404, not listed) | BD-09 |
| Document with `tenantId` ≠ owner tenant (both directions) | List and detail disagree (`BD09-DOC-MISMATCH`). **Phase 1.1-B:** a foreign-owned row is neither listed nor readable; an own-owned row with a foreign column is readable by id, not listed (fail closed) | BD-09; SEC-13 |
| Workflow with `tenantId NULL` (global template) | Visible to tenant A, **and modifiable** by tenant A's HR Manager. **Phase 1.2:** still visible and assignable; modification by a tenant refused (403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`); each tenant sees only its own execution data on it | BD-06 (still pending) |

## 5. Evidence for the pending business decisions BD-01 … BD-10

The alternatives below are labelled. The suite records behaviour; it does not choose. Tests listed under "Probe" report OBSERVED and are never PASS or FAIL. If a decision is taken, its probes become ordinary tests with the decided expectation.

| ID | Question (`08`) | Phase 1.0 evidence | Alternative A and its consequence | Alternative B and its consequence | Probe(s) | Status |
|---|---|---|---|---|---|---|
| BD-01 | "System Admin" role: platform-wide or tenant administrator? | The role name crosses tenants for read, delete, log delete and permanent delete | **A: platform-wide.** Current behaviour is intended. Every customer tenant that has a "System Admin" user has platform power, which needs the BD-04 facts to assess. | **B: tenant administrator.** The 4 probes are defects; SEC-11 and SEC-20 move into the fix scope; platform authority comes only from `PlatformAdmin`. | `BD01-SYSADMIN-TENANT-OVERRIDE`, `BD01-DOC-DELETE-CROSS`, `BD01-LOG-DELETE-CROSS`, `BD01-RB-HARD-CROSS` | Decided 2026-12-04 (product owner): alternative **B**, tenant administrator |
| BD-02 | Production configuration values | The baseline assumes `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED` unset and JWT secrets set (`09` §4.1) | Values as assumed: SEC-01 and SEC-08 are live in production | `TENANT_LOGIN_REQUIRED=true` / `TENANT_SAFE_REPORTS_ENABLED=true`: SEC-01 / SEC-08 are latent (code fix still required) | — (configuration) | Open |
| BD-03 | Master tenant over customer tenants? | No master-tenant model exists. The suite did **not** grant the owner tenant `tempworks` any extra rights, and no path that does so was found. | **A: no master tenant.** Matches the code. | **B: master tenant.** New, explicitly designed and audited feature; not an interpretation of current behaviour. | — | Decided 2026-12-04 (product owner): alternative **A**, no master tenant |
| BD-04 | Facts of the TW-025 report | `10` §4.3 ranks the hypotheses. The root cause is **NOT_YET_VERIFIED**. | — | — | — | Open |
| BD-05 | Meaning of "All Tenants" | Not HTTP-tested (UI filter semantics). Platform admin cross-tenant read by id: `AUTH-PLATFORM-01`. | Platform users: all tenants | Platform users: selected tenant only | — | Decided 2026-12-04 (product owner): authorised tenants, server-derived; a selection narrows only (`31` §3) |
| BD-06 | Global workflow templates | Visible to every tenant and **modifiable** by a tenant HR Manager | **A: shared and editable by all.** Current behaviour is intended. One tenant's edit changes every tenant's template. | **B: shared read-only, copied before use.** The modification is a defect. | `BD06-GLOBAL-TEMPLATE` | Open |
| BD-07 | `@Roles` + `@RequirePermission`: AND or OR? | §3: 6 observed and 3 controller-level cases where a role list grants more than the permission matrix | **A: keep OR.** The matrix in §2 is not the effective access. | **B: AND.** Every row of §3 loses access unless the matrix is extended first. Needs a permission audit **before** the switch. | — (§3 rows) | Open |
| BD-08 | Cross-tenant notification recipients | Tenant-B staff receive tenant-A document notifications (`NOTIF-FANOUT-CROSS-01`). The platform admin receives them too. | **A: platform staff opted in.** The platform-admin notification is intended. | **B: owner tenant only.** It is a defect. In both cases, notifying *another customer tenant's* staff is a defect (SEC-06): neither alternative makes tenant B's staff recipients of tenant A's documents. | `BD08-PLATFORM-NOTIFICATIONS` | Open |
| BD-09 | Document tenant backfill | Mismatched and NULL-tenant documents behave inconsistently (§4) | **A: backfill to the owner tenant** (dry-run first; operations runs it). List and detail agree. | **B: leave the data.** The code must then choose one tenant notion for both list and detail. | `BD09-DOC-MISMATCH`, `BD09-DOC-NULL-TENANT` | Open |
| BD-10 | SUPPORT-level platform admins; documents of shared employees | Only `PlatformAdmin` SUPER was tested. Agency grants govern employee visibility (`EMP-GRANT-01`). Documents of shared employees were not tested. | SUPPORT read-only with audit | SUPPORT without document access | — (not covered; candidate for a later probe) | Open |

Additional decision-dependent observations, outside BD-01…BD-10:

| Probe | Decision | Observation |
|---|---|---|
| `BD31-STAGE-APPROVAL-BYPASS` | BD-31 | Advancing past an approval stage is refused (403 `WORKFLOW.APPROVAL_PENDING`), consistent with every proposed alternative |
| `BD32-NOTE-AUTHOR` | BD-32 | Any write role can delete another author's workflow note |
| `BD-ROLE-READONLY-NOTE` | Role semantics (§3) | Read Only could create profile notes and delete other authors' notes. **Converted in Phase 1.2** to `PN-READONLY-NOTE-01` (PASS): the authorization requires that read-only users gain no write capability |

## 6. Proposals that need product-owner approval (none implemented)

1. ~~Decide BD-01.~~ **Decided 2026-12-04 (product owner)** and implemented in Phase 1.2; the `BD01-*` probes became tests (§9).
2. Decide BD-07. If AND semantics are chosen, first extend the permission matrix for every row in §3 that should keep access. Otherwise users lose access on the day of the switch.
3. Decide whether note deletion is author-only (BD-32). The Read Only part is resolved by the Phase 1.2 authorization (B7: read-only users gain no write capability). Agency users write notes only if their role grants the owner module's `:update` (§9).
4. Decide whether Finance should read documents, and Read Only should bulk-download documents (§3 rows granted only by role lists).
5. Decide BD-06. Phase 1.2 scoped the workflow area **without** choosing an alternative: global templates stay readable and assignable, and only their modification by a tenant is refused (`28` §6).

## 7. Coverage matrix (Phase 1.0-R, REV-013; auth rows updated in Phase 1.1-A)

**Phase 1.1-A update.** Rows SEC-01, SEC-12, SEC-23 and SEC-27 come from the Phase 1.1-A final run (211 tests, `17`); all other rows are unchanged from Phase 1.0-R. SEC-11 now has 2 PASS / 0 / 5 OBSERVED (`AUTH-PLATFORM-REFRESH-01` added).

**Phase 1.1-B update.** The document rows (SEC-02, SEC-05, SEC-07, SEC-13, SEC-14, SEC-15, SEC-16, SEC-18, SEC-21, SEC-24, SEC-25, SEC-29 … SEC-32) come from the Phase 1.1-B final run (265 tests, `21` §2). "Secure here" is limited to the document paths listed in `22`. Nothing is deployed.

Source: `.work/evidence/test-results.json` of the final run (`13` §1). Counts are **tests tagged** with the SEC id. A test can carry several tags, so the counts do not add up to 175. Status vocabulary:
- **reproduced**: at least one XFAIL;
- **secure here**: tested, PASS only;
- **latent**: defective code that is not reachable over HTTP in this build;
- **probe**: business decision pending, OBSERVED only;
- **static only**: no HTTP test, with the reason given;
- **not testable**: the endpoint cannot be exercised end to end.

**Missing tests stay listed here. They are never dropped.**

| SEC | Tagged tests PASS / XFAIL / OBSERVED | Status | Not covered (and why) |
|---|---|---|---|
| SEC-01 | 7 / 0 / 0 | **secure here (Phase 1.1-A)**; was reproduced ×3 | — |
| SEC-02 | 16 / 0 / 0 | **secure here (Phase 1.1-B, document paths)**; was reproduced ×9 | static `/uploads` is SEC-16 |
| SEC-03 | 1 / 0 / 0 | indirect (systemic cause); `GUARD-PILOT-01` proves pilot OFF | not a single endpoint |
| SEC-04 | 7 / 4 / 0 | reproduced (search, `driversOnly`) | — |
| SEC-05 | 19 / 0 / 1 | **secure here (Phase 1.1-B)**; was reproduced ×6. Delete = probe (BD-01), now observed **denied** | — |
| SEC-06 | 5 / 3 / 1 | reproduced | e-mail channel (egress blocked; in-app rows only) |
| SEC-07 | 23 / 0 / 1 | **secure here for the document, compliance, employee-sub-resource and recycle-bin DOCUMENT paths (Phase 1.1-B)**; was reproduced ×8 | non-document recycle-bin types: no HTTP test (not document paths; outside Phase 1.1-B) |
| SEC-08 | 3 / 2 / 0 | reproduced (`/reports/preview`, saved-report run) | `TENANT_SAFE_REPORTS_ENABLED=true` path (production value unknown, BD-02); data sources other than `documents` |
| SEC-09 L1–L6, L8, L9 | (part of 12 / 20 / 5) | reproduced (Phase 1.0) | — |
| SEC-09 L7 | 1 / 3 / 0 | reproduced (read, approve, remove) | — |
| SEC-09 **L10** | 1 / 0 / 1 | **latent**: `GET /workflows/unassigned-candidates` is shadowed by `GET /workflows/:id` (FUNC-01). Tripwire `WF-PICKER-ROUTE-01`. | The search-widening check cannot run. **Tests to activate when the route becomes reachable:** (a) own-tenant positive control: picker without search lists `AP_A_CAND5`, not `AP_B_CAND5`; (b) `?search=Secfixson` must still exclude `AP_B_CAND5` (`NO_FOREIGN_DATA`) |
| SEC-09 L11 | 1 / 3 / 0 | reproduced (people, timeline, overview) | — |
| SEC-09 L12 | 0 / 0 / 2 | probe (BD-01, BD-06) | verdict depends on the decisions |
| SEC-10 | 5 / 2 / 1 | reproduced (create, bulk-apply) | **`POST /attendance/bulk`: not testable.** Every body is rejected with 400 because its DTO has no validators and the whitelist strips `records` (probe `BD42-ATT-BULK-UPSERT`; decision BD-42) |
| SEC-11 | 2 / 0 / 5 | probe (BD-01); PlatformAdmin access preserved after refresh (Phase 1.1-A) | — |
| SEC-12 | 13 / 0 / 0 | **secure here (Phase 1.1-A)**; was reproduced ×5 | cross-tab `/auth/me` sync: no browser test (manual check `18` §7) |
| SEC-13 | 2 / 0 / 3 | code owner-authoritative and fail-closed (Phase 1.1-B: `DOCP-ORPHAN-01`, `DOCP-MISMATCH-MUT-01`); data = probe (BD-09) | production data volume: read-only report prepared, not run on production (`20` §5) |
| SEC-14 | 3 / 0 / 0 | **secure here (Phase 1.1-B)**; was reproduced ×1 | — |
| SEC-15 | 0 / 1 / 0 | reproduced (attach to an applicant); Phase 1.1-B hardening (live applicant UUID, tenant stamp) does not close it | **photo overwrite path not tested**: it was not in the REV-013 list and has no test yet; it is testable in the fixture and is proposed for the Phase 1.1 storage slice |
| SEC-16 | 1 / 1 / 0 | reproduced (static `/uploads` without auth). **Release blocker** (`20` §6) | **public-read cloud objects: not testable** (local storage driver; external storage is out of bounds) |
| SEC-17 | 2 / 0 / 1 | probe `BD07-PERMISSION-REVOKE`: OR semantics confirmed (`200` after revoking `logs:read`) | verdict depends on BD-07 |
| SEC-18 | 6 / 0 / 0 | **secure here (Phase 1.1-B)**; was reproduced ×2 (incl. SEC-31) | — |
| SEC-19 | 4 / 0 / 1 | tenant gates secure; role gap = probe | — |
| SEC-20 | 2 / 1 / 1 | reproduced (`LOG-*`); cross-tenant delete = probe (BD-01) | — |
| SEC-21 | 6 / 1 / 1 | reproduced (`deletedAt` on employees); `tenantId` stripped (employees, workflows); **document bodies validated (Phase 1.1-B)** | **about 55 other unvalidated `@Body()` parameters: static only.** The class is listed in `04` (SEC-21); each body needs a tailored probe with a positive control. Proposed for the Phase 1.1 static guard (`04` §6 step 1) rather than one HTTP test per body |
| SEC-22 | 0 / 1 / 0 | reproduced | — |
| SEC-23 | 8 / 0 / 0 | **secure here (Phase 1.1-A)**; was reproduced ×2 | 2FA code generation now uses `crypto.randomInt`: static only (not observable over HTTP). Production secret values: BD-02 (not testable here) |
| SEC-24 | 4 / 0 / 0 | live-document guard **secure here (Phase 1.1-B)**; was reproduced ×1 | storage purge and contract references: static only (still open) |
| SEC-25 | 0 / 1 / 0 | reproduced | — |
| SEC-26 | — | static only (informational) | — |
| SEC-27 | 27 / 0 / 0 | **secure here (Phase 1.1-A)**; was reproduced ×2 | token-family replay detection: not implemented (Option A, `18` §8) |
| SEC-28 | 1 / 2 / 1 (+ tests tagged SEC-09) | reproduced | — |
| SEC-29 … SEC-32 | (tagged under SEC-06/07/20 and the document tests) | SEC-29, SEC-30 reproduced; **SEC-31, SEC-32 secure here (Phase 1.1-B)** | — |
| SEC-33 | 0 / 1 / 0 | reproduced (approval bypass via progress PATCH) | — |
| SEC-34 | 0 / 1 / 0 | reproduced (foreign approver configuration) | — |

**Modules outside the suite** (no HTTP test at all; listed so the gap stays visible): vehicles, finance (including TW-026 bulk transactions), job ads, agencies administration, applicants (except the public upload of SEC-15), backups, platform-admin management, i18n administration. The Phase 0 audit (`03`) covers them statically.

**Approval tests (REV-012)** are listed in `13` §5. Two PASS results in this matrix are qualified there: `WF-APPROVE-CROSS-01` (denied by the approver-list check, not by a tenant check) and `EMP-UPDATE-CROSS-01` (denied by the agency edit-grant gate, which also blocks same-tenant edits without a grant).

## 8. Phase 1.1-C: document capabilities per action (REV-027)

Document access now requires the tenant rule **and** the action capability (`23` §3). Built-in roles keep their previous effective access; custom roles and agency overrides need the listed permission.

| Action | Built-in roles | Permission |
|---|---|---|
| read, download | System Admin, HR Manager, Compliance Officer, Recruiter, Finance, Read Only | `documents:read` (attendance documents also with `attendance:read`) |
| upload, renew | System Admin, HR Manager, Compliance Officer, Recruiter | `documents:create` |
| update, verify, archive, unarchive | System Admin, HR Manager, Compliance Officer | `documents:update` |
| delete | System Admin | `documents:delete` |
| restore, permanent-delete preview | System Admin, HR Manager, Compliance Officer | `recycle-bin:create` |
| permanent delete | System Admin | `recycle-bin:delete` |
| link to a contract | System Admin, HR Manager, Recruiter | `employees:update` + read on the document |

"System Admin" is still a role-name bypass for capabilities **within** the caller's tenant; its cross-tenant list override is BD-01 (REV-028, release blocker; observed matrix in `25` §7).

## 9. Phase 1.2: approved decisions and workflow / note access

The product owner approved BD-01, BD-03, BD-05 and BD-10 on 2026-12-04 (`31`). All other decisions in this document stay pending.

| Subject | Before | After Phase 1.2 (code, not deployed) | Evidence (`30`) |
|---|---|---|---|
| Platform authority | "System Admin" role name, `PlatformAdmin` row | Only a `PlatformAdmin` row whose level covers the request: GET needs SUPPORT, DELETE needs SUPER, other methods OPERATOR. `@PlatformOnly(level)` on platform-wide endpoints | `14-tenant-authority`, `BD01-*` |
| "System Admin" role | Universal, cross-tenant | Tenant administrator: every capability inside the **selected** tenant, nothing outside it | `BD01-SYSADMIN-TENANT-OVERRIDE-01`, `BD01-TENANT-ADMIN-OWN-01` |
| Role of a multi-membership user | Home role travelled into every tenant | The role held **in the selected tenant** (membership role); a home role never applies in another tenant | `BD05-DIFFROLE-01`, `BD05-MEMBERSHIP-ROLE-SET-01` |
| Tenant selection | Could widen | Narrows only; a foreign selection is 403; creates need an explicit session tenant | `BD05-*` |
| Workflow area | Pilot-dependent (open in production) | `WorkflowAccessPolicy` for every path, pilot off. Configured approvers, responsible users and access users must be members of the workflow's tenant | `29`, `17-workflow-policy` |
| Profile notes | Any authenticated user; tenant check fails open | Read: owner module `:read`. Write: owner module `:update`. Tenant scope like documents | `29` §4, `18-profile-notes-policy` |

**Write access to profile notes, by built-in role** (the rule the profile pages already applied in the UI):

| Role | Employee notes | Applicant / candidate notes |
|---|---|---|
| System Admin (tenant) | write | write |
| HR Manager | write | write |
| Recruiter | read | write |
| Compliance Officer | read | read |
| Finance | read | read |
| Read Only | read | read |
| Agency Manager / Agency User | write (their roles grant `employees:update`) | write (`applicants:update`) |

Rows derive from `prisma/sync-permissions.ts`. An agency override can add or remove the permissions, as for every other permission.

**Not changed:** BD-07 (role OR permission, SEC-17); the author rule for notes (BD-32); the workflow controllers' role lists.


## 10. Phase 1.3: authorized tenant sets, platform operations, remaining modules (`33`, `34`)

**Authorized tenant set (REV-038, BD-05 completed).** For an aggregate read, the server derives the tenants in which the caller's **tenant role** holds the endpoint's permission (ACTIVE memberships and the home tenant; SUSPENDED / REMOVED never). A role in one tenant grants nothing in another. `?tenantId=` narrows the set or is refused; mutations use only the explicit session tenant.

| Actor | Aggregate list (documents, employees, applicants) | Mutation | Endpoint without aggregation |
|---|---|---|---|
| Single-tenant user | Session tenant | Session tenant | Session tenant |
| Multi-tenant user (HR Manager in A, Read Only in B) | Tenants where the endpoint's permission is held (A, plus B for reads Read Only may do) | Session tenant only | `tenantScope=all` → 400 `TENANT.AGGREGATE_NOT_SUPPORTED` |
| Membership revoked during a session | Drops out on the next request | Refused in that tenant | — |
| Platform SUPPORT | Cross-tenant reads, incl. POST reads | Refused | Platform scope |
| Platform OPERATOR | As SUPPORT | Mutations incl. state-changing GETs, approvals, restore | Platform scope |
| Platform SUPER | As OPERATOR | Plus permanent deletion and platform-wide destructive actions | Platform scope |

**Modules closed in Phase 1.3 (tenant callers; platform principals keep their level-checked cross-tenant view):**

| Module | Read | Write | Notes |
|---|---|---|---|
| Notifications | Own rows only | Own rows only (read, unread, delete, bulk) | Recipients: members of the subject's tenant with the tenant role and permission (BD-08 pending) |
| Reports | Session tenant on every primary and joined table | Saved-report rules unchanged | Tenant caller without a tenant: 403 |
| Attendance | Session tenant | Session tenant + agency, every mutation | Invalid dates 400; bulk all-or-nothing |
| Audit logs | Session tenant (list, stats, detail, export, retention preview) | Unchanged (SEC-20) | NULL-stamped rows: platform only |
| Company export profiles | Session tenant (SUPER: any) | Session tenant (SUPER: any) | Allowlisted fields |
| Global settings (job / document types, notification rules) | Global | **Tenant HR Managers can edit global rows** (proposed BD-48). **Closed in Phase 5** (BD-48 approved): PlatformAdmin OPERATOR only, §12 | Mass-assignment closed |

The "System Admin" role **name** grants nothing cross-tenant in any of these modules (BD-01).

## 11. Phase 4: notes, transitions, procurement and payroll locks (`48` – `53`)

Every row requires the tenant scope and the action permission listed in §9 / §10 **in addition** to the rule shown.

| Action | Who may do it | Refusal |
|---|---|---|
| Read a non-private note (profile, stage, board, View All) | Any caller who may read the owner in its tenant (`employees:read` / `applicants:read`, or the workflow capability) | Owner out of scope: 404 |
| Read a **private** note | Its **author**, or a **System Admin of the note's owning tenant** (active membership in that tenant). Platform authority, a role in another tenant, or ordinary workflow access do **not** grant it | 404 (existence not revealed) |
| Edit, soft-delete, or add / remove an attachment on a note | Its author, or a System Admin of the owning tenant | 403 `NOTE.AUTHOR_OR_ADMIN_REQUIRED` |
| Physically delete a note | Nobody (soft delete only) | — |
| Complete a stage from the board | A caller with the workflow transition capability who meets the stage's responsibility rule; stage without approval; mandatory documents complete | 409 `WORKFLOW.REQUIRED_DOCUMENTS_MISSING`, 403 `WORKFLOW.RESPONSIBLE_ONLY`, 409 `WORKFLOW.STAGE_NOT_OPEN` |
| Complete or advance a stage that requires approval | The configured approvers (tenant members), then the transition capability | 403 `WORKFLOW.APPROVAL_PENDING`; 409 `WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS` when no eligible approver exists |
| Skip a stage | Nobody | 409 `WORKFLOW.STAGE_SKIP_NOT_ALLOWED` |
| Modify a global workflow template | PlatformAdmin with platform-configuration authority only | 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY` |
| Read procurement tracking and requirements | `documents:read` and the document policy's owner check | 403 / 404 |
| Record a procurement state | Document `update` capability and the owner check; the row takes the owner's authoritative tenant | 400 `PROCUREMENT.OWNER_TENANT_UNRESOLVED` (fail closed) |
| Convert a candidate to an employee | Unchanged permission (`applicants:convert` route rules); nationality, date of birth, address and emergency contact required | 400 `APPLICANT.CONVERT_MISSING_NATIONALITY` / `…_DATE_OF_BIRTH` |
| End a contract with a termination document | Unchanged contract permission plus the document upload capability for the employee | 409 `CONTRACT.TERMINATION_ALREADY_RECORDED` on a second termination |
| Write attendance in a locked month | Nobody: an employee lock, or a tenant-wide lock of the employee's **own** tenant, blocks every writer, including supporting-document changes | 400 `ATTENDANCE.PERIOD_LOCKED` (`params.scope` = `EMPLOYEE` / `TENANT`); 503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE` if the lock state cannot be read |
| Lock or unlock a month | Unchanged (SEC-35): the caller's own tenant only; the audit row is written in the same transaction | 403 / 404 across tenants |

## 12. Phase 5: notifications, mute and global configuration (`54` – `59`)

Every row requires the tenant scope and the action permission of §9 / §10 **in addition** to the rule shown.

| Action | Who may do it | Refusal |
|---|---|---|
| Create, update, delete a global document type, job category (JobType) or notification rule | **PlatformAdmin OPERATOR** (or SUPER) only (BD-48), in addition to the existing role and permission | Tenant System Admin / HR Manager: 403 `AUTH.PLATFORM_ADMIN_REQUIRED`, nothing written |
| Read global document types, job categories, notification rules | Unchanged (settings readers) | — |
| Read the global reminder intervals (`GET /settings/notifications/expiry-reminder-days`) | Settings readers | — |
| Change the global or per-type reminder intervals | PlatformAdmin OPERATOR only, audited `{from, to}` | 403 `AUTH.PLATFORM_ADMIN_REQUIRED`; invalid list 400 `SETTINGS.REMINDER_DAYS_INVALID` |
| Mute / unmute a document's notifications | The document `update` capability in the document's tenant (System Admin, HR Manager, Compliance Officer with `documents:update`), decided under the row lock. No new grant | Read-only role, Recruiter: 403; another tenant: 404; blank reason: 400 `DOCUMENT.MUTE_REASON_REQUIRED`; archived / deleted: 409 `DOCUMENT.MUTE_NOT_ACTIVE` |
| See a muted document, its alerts and counters | Unchanged: anyone who could see them before (muting is not hiding) | — |
| Receive an e-mail from the outbox | Re-checked immediately before delivery: active, same address, current member of the row's tenant with the event's permission, preference on, subject unchanged, document eligible | Row CANCELLED with the reason |
| Tenant-specific settings (for example the documents ↔ contracts mapping) | Unchanged tenant authorization | — |

## 13. Phase 6: reminders, appointments, bulk finance, platform revalidation (`60` – `66`)

Every row requires the tenant scope and the action permission of §9 / §10 **in addition** to the rule shown. "Owner module" is `employees` for an employee and `applicants` for an applicant or candidate. No new permission was added except `finance:bulk-create`.

| Action | Who may do it | Refusal |
|---|---|---|
| List or read a note's reminders, read their history | A caller who may read the note under the canonical note policy (§11) | 404 `NOTE_REMINDER.NOT_FOUND` (foreign tenant, private note, deleted note; existence not revealed) |
| Create a note reminder; list eligible assignees | Read the note **and** the owner module's `:update` | 403 `NOTE.ACTION_NOT_PERMITTED` |
| Reschedule, reassign or cancel a reminder | As create, **and** the reminder's creator or a System Admin of the owning tenant | 403 `NOTE_REMINDER.NOT_PERMITTED` |
| Complete a reminder | Read the note, the owner module's `:read`, **and** the assignee, the creator or an owning-tenant System Admin | 403 `NOTE_REMINDER.NOT_PERMITTED` |
| Be assigned a reminder | Active user, current member of the reminder's tenant with the owner module's `:read`, **able to read the note** (private note: author or owning-tenant System Admin only). Assignment never grants note access | 400 `NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED`; at delivery the reminder is suppressed, never reassigned |
| Delete a reminder | Nobody (no route) | 404 |
| List appointments | A selected tenant and `employees:read` and/or `applicants:read`; only readable person types; scope applied before filters and pagination | 403 without either read permission |
| Read a person's appointments, an appointment or its history | Person in the caller's selected tenant **and** the person's current tenant equals the appointment's tenant; the module's `:read` | 404 (existence not revealed). Employee-sharing grants (BD-10) give no access |
| Create, edit, reschedule, reassign, complete or cancel an appointment | As read, with the module's `:update` | 403 `APPOINTMENT.NOT_PERMITTED`; 404 outside scope |
| Be the responsible user | Active current member of the appointment's tenant with the module's `:read`; agency-side roles (Agency User, Agency Manager) excluded in this release | 400 `APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED` |
| See visa appointment dates on the person view | `workflow:read`; read-only, never written | Omitted |
| Delete an appointment | Nobody (no route) | 404 |
| Preview or confirm a bulk financial transaction | **`finance:bulk-create`** (granted to no role by default; a tenant System Admin holds every permission). `finance:create` does not imply it. Agency-side roles refused. Session tenant only: a body `tenantId` first passes the BD-05 selection check | 403 `FINANCE.BULK_NOT_PERMITTED`; 403 `TENANT.SELECTION_NOT_AUTHORIZED` (tenant user naming another or unknown tenant); platform operator: 400 `TENANT.NOT_FOUND` / `FINANCE.BULK_TENANT_MISMATCH`; aggregate scope refused |
| Read a financial batch | Finance read roles and `finance:read`; a batch of the selected tenant only | 404 |
| Create, update, delete, change status or deductions of an employee financial record in a locked month | Nobody: an employee lock or a tenant-wide lock of the employee's authoritative tenant blocks it (BD-41-C) | 400 `FINANCE.PERIOD_LOCKED`; 503 `FINANCE.LOCK_STATE_UNAVAILABLE` |
| Write attendance through `POST /attendance/bulk` | Unchanged authority; every record validated with the single-record DTO (at most 500) | 400 on any invalid record; nothing written |
| Send the document digest to all recipients (Send All) | **PlatformAdmin SUPER** only (was OPERATOR) | 403 `AUTH.PLATFORM_ADMIN_REQUIRED` |
| Send Me digest snapshot; read digest runs | PlatformAdmin OPERATOR (unchanged class gate) | 403 |
| A platform operation inside a transaction that calls `revalidateActorInTx` (conversion, bulk finance, …) | The caller's `platform_admins` row is re-read `FOR SHARE` and must still meet the operation's level | 403 `AUTH.PLATFORM_AUTHORITY_REVOKED`. Attendance-lock, document and individual finance paths do not call it (`60` §10 item 7) |
| Change a document type's name | Unchanged (BD-48: PlatformAdmin OPERATOR). Requirements referencing the type by id are unaffected | 403 |

## 14. Phase 7A: role AND permission, tenantless principals, notification recipients (`71` §2, `77`)

| Rule | After Phase 7A | Approval | Tests |
|---|---|---|---|
| Role + permission on one route | Both are required: the role must be listed **and** the permission held (`requirementSatisfied`, `auth/tenant-authority.ts`; used by `RolesGuard`, the document policy, dashboard figures and in-service checks) | BD-07 (1.4) | `P7A-BD07-*`, `BD07-PERMISSION-REVOKE` |
| `System Admin` role name | Satisfies no permission by itself. Revoking a permission from the role takes effect for every holder at the next request | BD-07 | `P7A-BD07-SYSADMIN-NO-BYPASS-01` |
| Unlisted role holding the permission | Refused | BD-07 | `P7A-BD07-PERMISSION-WITHOUT-ROLE-01`, `-UNLISTED-ROLE-01` |
| Tenantless non-platform principal | 403 `TENANT.ASSOCIATION_REQUIRED` on company functions (`@Public` / `@TenantIndependent` routes excepted). A missing scope is never read as unrestricted | BD-45 (1.6) | `P7A-BD45-TENANTLESS-01` |
| Legacy unlinked accounts and agencies | Read-only report (`scripts/security/legacy-unlinked-inventory.mjs`). Nothing is linked, moved or deleted | BD-45 | `P7A-BD45-INVENTORY-01` |
| Company-data notifications | Current members holding the permission in that company only. No blanket platform access | BD-08 (1.5) | `P7A-BD08-SEND-ALL-01` |
| `finance:bulk-create` | Explicit grant only, for every actor including System Admin. Never granted or removed by seed or sync | 1.7 | `P7A-REV074-SYSADMIN-BULK-01` |
| Platform-wide settings (global transaction / work-history types, stage templates, vehicle lists, contract document types, announcements) | Tenant roles, tenant System Admin included, are refused. A platform operator is needed | P7A E3 | `P7A-E3-*` (62) |
| Membership administration (`/tenants/:id/memberships`) | **Unchanged, PENDING (#42):** PlatformAdmin SUPER, or a session role named `System Admin` in that tenant. No permission is checked | — | `P7A-E3-TENANT-MEMBERS-01` (body only) |

**Default grants.** The stricter rule exposes 252 (route × role) pairs where a route lists a role that the default sync does not grant the route's permission. Each fails closed. Among them are the self-service profile, preferences and photo routes for Compliance Officer, Recruiter, Finance, Read Only and Agency User. The full list is `evidence/phase7a/authz/default-role-grant-gaps.md`. The decision is PENDING (`08`). Nothing was granted.

**Route inventory.** `backend/scripts/security/route-authorization-inventory.mjs` lists 449 routes with their roles, permission and platform requirement. It is read-only.

## Phase 7A-RBAC — final default-role matrix (D-02, approved 2026-12-06)

The authoritative role × permission grid is the catalog (`backend/prisma/permissions/permission-catalog.json`, matrix `D02_FINAL_2026_12_06`), rendered in `evidence/phase7a-rbac/package-d/final-matrix.md`; the decisions are in `81`.

| Role | Default grants | Notes |
|---|---|---|
| System Admin | 100 | not `attendance:lock`, `finance:bulk-create` (explicit-only) nor `applicants:request-delete`; holds `tenants:manage-members`, `company-profiles:*`, `recycle-bin:restore` |
| HR Manager | 59 | finance read-only (R-03); fleet create / update (R-06); no agency creation (R-01), no restore (R-05) |
| Compliance Officer | 24 | `workflow:create` for work permits / visas only (R-08) |
| Recruiter | 26 | workflow assignments / transitions (D2); attendance read-only (R-07) |
| Finance | 20 | no document or fleet access (R-09, R-06) |
| Agency Manager | 14 | `applicants:request-delete` (R-10) |
| Agency User | 7 | `applicants:request-delete` (R-10) |
| Read Only | 13 | exactly the reviewed business-module allowlist (R-11) |

Rules that did not change: a listed role AND a listed permission (BD-07); platform level AND role AND permission on PlatformOnly routes (REV-081); own-account routes need only the authenticated identity (S-1); membership administration is System Admin + `tenants:manage-members` in the session tenant (D-01). Tenant scope: every `/applicants/:id` route now applies the BD-05 session-tenant rule (`81` §10). Verified on a fixture holding exactly these defaults (RBAC Profile B, `84`).
