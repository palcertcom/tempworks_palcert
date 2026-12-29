# 31 — Approved Tenant Authorization Decisions (BD-01, BD-03, BD-05, BD-10)

| Field | Value |
|---|---|
| Decided | 2026-12-04, by the product owner (Phase 1.2 implementation authorization, "CONDITIONAL GO") |
| Implemented | Phase 1.2, Package A (A1–A3) and Package B (B1, workflow area), branch `claude/tempworks-software2-improvements` |
| Not authorised by these decisions | Deployment, production changes, production file migration, production database backfill |
| Related | `08` (decision register), `12` (role and tenant access matrix), `28` (workflow implementation), `29` (workflow path matrix), `30` (test results), `32` (personal images and responses) |

The approval of these decisions is a **business decision**. It does not authorise deployment, any change to production, the migration of production files, or a database backfill. Each section below separates:
- **code remediation** (done on the branch);
- **behavioural verification** (what the local security suite proves);
- **what remains open**.

## 1. BD-01 — "System Admin" is a tenant administrator

**Decision.** System Admin is a tenant administrator. Platform authority comes only from a `PlatformAdmin` record, and its level is respected. Every role-name bypass is removed. A `PlatformAdmin` row does not by itself grant unrestricted permissions.

**Code remediation.**
- `agencyIsSystem` (the platform flag on the request user) is computed from the `PlatformAdmin` row and the **level the request needs**:
  - GET needs SUPPORT;
  - DELETE needs SUPER;
  - any other method needs OPERATOR.

  A role name never counts. `hasPlatformAuthority(caller)` is the single test (`backend/src/auth/tenant-authority.ts`).
- `@PlatformOnly(level)` guards the platform-wide endpoints: backup/restore, database cleanup, global settings, roles, stage templates, notification administration, contract sweep, clearing all logs, and agency tenant assignment.
- Roles and permissions are the ones held **in the selected tenant** (membership role). A home role never travels into another tenant.
- Frontend: platform-wide controls appear only with the required PlatformAdmin level. This is a UI affordance only; the backend enforces every rule.
- Workflow area (Package B):
  - the `WorkflowAccessPolicy` takes platform authority from `hasPlatformAuthority`, never from a role name;
  - the unassigned-candidate picker's "System Admin sees every tenant" branch is gone.
  - Reassigning a candidate to another workflow is still reserved to the System Admin role. That role is now explicitly a **tenant** role: the assignment it acts on is already confined to the caller's tenant.

**Behavioural verification.**
- `14-tenant-authority`: platform levels, the tenant administrator and memberships.
- `07` `WF-PICKER-SYSADMIN-01`: converted from the probe `BD01-L12-SYSADMIN-PICKER`. A tenant-A System Admin without a PlatformAdmin row sees only tenant-A candidates.
- See `30`.

**Open.**
- BD-07 (`@Roles` OR `@RequirePermission`) remains a pending decision. The workflow controllers keep their existing tenant-role gates.

## 2. BD-03 — no implicit master tenant

**Decision.** No tenant acts over another. Cross-tenant access exists only through PlatformAdmin authority.

**Code remediation.**
- No code path derives a "master" or default tenant.
- Creates require an explicit session tenant (`requireMutationTenant` → 403 `TENANT.MUTATION_TENANT_REQUIRED`). The request body never supplies the tenant.
- New workflow assignments are stamped with the **candidate's** tenant, never left NULL, never an implicit tenant.
- A workflow created by a platform principal without a selected tenant is a global template. That is the existing semantics; BD-06 is pending.

**Behavioural verification.**
- `14-tenant-authority` (mutations).
- `04` `WF-ASSIGN-STAMP-01`.
- `17` `WF-CONC-ASSIGN-01` (the stamp under concurrency).

## 3. BD-05 — "All Tenants" is server-derived

**Decision.**
- "All Tenants" means the tenants the principal is authorised for, derived on the server.
- A client selection can only narrow. An unauthorised selection is rejected.
- A role in one tenant grants nothing in another.
- Mutations need an explicit, unambiguous tenant.
- List and KPI results must be consistent.

**Code remediation.**
- `narrowTenantSelection` / `canReachTenantRecord`: an own-tenant selection works; a foreign selection is rejected with 403 `TENANT.SELECTION_NOT_AUTHORIZED`.
- `sessionTenantRecordWhere`: a non-platform caller's employee list, detail and dashboard KPI follow the tenant the caller works in. Home-agency visibility and agency grants do not follow a multi-membership user into another tenant.
- Workflow area (Package B): every workflow list, board, stats count, stage detail, candidate list and picker uses the same policy predicate, so list and KPI cannot disagree (`17` `WF-GLOBAL-SHARED-CROSS-01`).
- Approvers, responsible users and access users must be **current members** of the workflow's tenant:
  - checked when they are configured;
  - checked again when an approval is submitted or counted.

**Behavioural verification.**
- `14-tenant-authority` (selection, "All Tenants", KPI/list, multi-membership).
- `15` `BD05-MULTI-MEMBERSHIP-01`.
- `07` `WF-APPROVE-XTENANT-*`, `WF-APPROVER-CONFIG-FOREIGN-01`.
- `17` (`30`).

**Open.**
- BD-45 (sessions of users whose agency has no tenant).
- Users without any tenant scope are listed in `12`.

## 4. BD-10 — employee sharing does not imply document sharing

**Decision.** Sharing an employee with another agency or tenant (`EmployeeAgencyAccess`) does not share the employee's documents.

**Code remediation.**
- The document policy ignores employee-sharing grants for document actions.
- A contract response no longer carries a document reference that the caller cannot read.

**Behavioural verification.**
- `15` `BD10-*`. For example, `BD10-CONTRACT-REFERENCE-01` uses the agency user, with an HR positive control.

**Residual.**
- An agency override that explicitly grants `documents:read` still exposes that agency's tenant documents. This is a configured grant, not an implicit share; it is recorded in `27` §4.

## 5. Status of every decision touched by Phase 1.2

| ID | Status after Phase 1.2 | Note |
|---|---|---|
| BD-01 | **Approved 2026-12-04 (product owner); implemented** | Code: CLOSED_IN_CODE for the paths in `12` and `29` |
| BD-03 | **Approved 2026-12-04 (product owner); implemented** | No master tenant anywhere |
| BD-05 | **Approved 2026-12-04 (product owner); implemented** | Includes the workflow area (Package B) |
| BD-10 | **Approved 2026-12-04 (product owner); implemented** | Residual: explicit agency override (`27` §4) |
| BD-46 | **Approved 2026-12-04 (product owner); implemented** | See `32` |
| BD-47 | **Approved 2026-12-04 (product owner); implemented** | See `32` |
| BD-11, BD-43 | Approved earlier (Phase 1.1-A); still valid | — |
| BD-02, BD-06, BD-07, BD-08, BD-09, BD-44, BD-45 | **Pending — not resolved by Phase 1.2** | Phase 1.2 introduced no semantics for them; see `28` §6 for how the workflow code stays neutral on BD-06 and BD-09 |
| BD-30, BD-31, BD-32 | Pending (workflow product decisions) | Phase 1.2 keeps today's behaviour (`28` §6) |
