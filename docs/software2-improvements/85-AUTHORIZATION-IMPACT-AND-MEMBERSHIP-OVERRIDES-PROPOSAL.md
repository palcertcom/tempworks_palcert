# 85 — Phase 7A-RBAC Package B: Grant Impact, Global Roles, PlatformOnly Composition, Transaction-Time Authorization, Membership Overrides

**Decisions:** REV-079, REV-080 and REV-081 (approval 1.17 in `80`), and B4 (transaction-time authorization).
**Scope limits:**
- Local and synthetic only.
- No schema change. No change to `membership_permission_overrides`.
- No production grant, inspection or synchronization.

## 1. B1 / REV-079 — Grant impact inventory

### 1.1 Tool

`backend/scripts/security/permission-impact-inventory.mjs` is read-only. It compares two permission catalogs:
- `--from` defaults to `prisma/permissions/permission-catalog.pre-rbac.json`, the Package A baseline;
- `--to` defaults to the live catalog.

For **every** role/permission pair whose default changes, it reports the following.

| Field | Content |
|---|---|
| `operation`, `approval` | GRANT or REVOKE, and the approval reference recorded in the catalog's `approvals` map. A missing reference is listed under `summary.withoutApproval`. |
| `holders` | Holder roles of the permission before and after the change, and newly affected roles. |
| `tenantScope` | Roles are global (§2). A default change reaches the role's holders in every tenant. |
| `routes` | Every route the permission newly opens for the role. The route inventory is used, including controller-inherited metadata. The analysis is not limited to a role-gap group. |
| route `markers` | `EXPORT`, `REPORT`, `PROTECTED_FILE`, `FINANCIAL`, `CONFIDENTIAL`, `AGGREGATE_TENANT_READ`, `NEEDS_PLATFORM_<level>` (REV-081: the grant alone does not open it) and `MUTATION`. |
| `routesWhereRoleNotListed` | Routes declaring the permission but not listing the role. The grant does **not** open these (role AND permission). |
| `backend` | Service-level references outside controllers. They are categorised as: notification audience, background job/notification, report data-source gate, protected-file policy, financial service, service capability check, other reference. |
| `frontend` | Navigation entries (`Sidebar.tsx` `permission` / `anyPermission`), action checks (`can`, `canView`, `canCreate`, `canEdit`, `canDelete`) and **dynamic** checks whose module comes from a variable. |
| `implications` | Booleans: confidential, financial, export, notification audience, background, protected file. |
| `uncertainty` | What a static scan cannot prove. Examples: dynamic frontend checks, service checks that are conditional on data, and routes inherited from controller metadata. |

The route inventory (`route-authorization-inventory.mjs`) now also records, per route:
- the `composition`;
- the source of inherited metadata (`handler` or `class`);
- `aggregateRead`, `tenantIndependent` and `platformAction`.

Summary at this commit:

| Composition | Routes |
|---|---|
| role+permission | 279 |
| authenticated | 94 |
| platform(OPERATOR)+role+permission | 27 |
| platform(SUPER)+role | 18 |
| platform(OPERATOR)+role | 11 |
| role | 8 |
| platform(SUPER)+role+permission | 6 |
| permission | 6 |
| **Total** | **449** |

Also:
- 9 aggregate tenant reads;
- 6 tenant-independent routes;
- 28 routes whose metadata is inherited from the controller class.

### 1.2 Results

The inventory of the Package D matrix (`81`) against the pre-RBAC baseline is in `evidence/phase7a-rbac/package-d/permission-impact-inventory.{json,md}`. Its summary is in `81` §5.

## 2. B2 — Roles are global

- `roles`, `role_permissions` and `permissions` have no tenant column.
- A role is referenced by:
  - `users.roleId` (the home role);
  - `membership_roles.roleId` (the role held in a tenant other than home).
- `resolveEffectivePermissions` reads the grants of that role, whichever tenant is selected. Changing the grants of a standard role therefore changes effective permissions for **every holder in every tenant**.
- Consequences applied in this package:
  - The Roles UI mutations stay `@PlatformOnly`: create/update at OPERATOR, delete at SUPER. They now also need the System Admin role AND the `roles:*` permission (§3), and are revalidated in the transaction (§4).
  - The history table records `scope = 'GLOBAL_ROLE'` and rejects any other value (`82` §3).
  - Tenant-specific role grants, custom-role delegation to tenants and tenant-scoped role administration are **not introduced**. They are pending decisions (`80` §3).
  - The approved default matrix (`81`) applies to fresh installations (P1) and to reviewed local change sets (P5). An existing deployment needs a read-only comparison (P4) and explicit operational approval (Phase 7B/7C).

## 3. B3 / REV-081 — PlatformOnly composition

### 3.1 Finding and fix

Before this package, `RolesGuard.decide()` returned `true` right after checking the `@PlatformOnly` level. The `@Roles` and `@RequirePermission` declarations on the same route were ignored.

Now, `backend/src/auth/guards/roles.guard.ts` works as follows:
1. The level check stays first and keeps its error, `AUTH.PLATFORM_ADMIN_REQUIRED`.
2. The guard then continues to the same `requirementSatisfied()` evaluation as every other route. Roles and permissions are resolved for the role the principal holds in this request (`resolveTenantRole`).
3. The tenant-association check (BD-45) is skipped only on PlatformOnly routes, where the platform level was just verified.

| Declarations | Requirement now enforced |
|---|---|
| PlatformOnly alone | platform level |
| Roles alone | role |
| Permission alone | effective permission |
| Role + permission | both |
| PlatformOnly + role | level AND role |
| PlatformOnly + permission | level AND permission |
| PlatformOnly + role + permission | all three |

No name-based bypass exists. "System Admin" satisfies a role condition only where it is listed, and never satisfies a permission condition (BD-07).

### 3.2 Route review

`backend/scripts/security/platform-only-composition.mjs` evaluates every PlatformOnly route against a catalog's role defaults. It is read-only; `--check` fails on an unusable route.

**Result: 62 PlatformOnly routes.**
- Compositions: 6 platform(SUPER)+role+permission, 18 platform(SUPER)+role, 27 platform(OPERATOR)+role+permission, 11 platform(OPERATOR)+role.
- All 62 declare a role, and 33 also declare a permission. Before REV-081 the level alone opened all 62.
- **0 routes become unusable.** System Admin satisfies every one, both under the pre-RBAC defaults and under the final matrix (`81`).
- **No exception or new decision is required.** A platform administrator whose own role is not System Admin (or, where listed, HR Manager or Finance), or whose role lacks the declared permission, is now refused. This is the intended effect.

Fixture platform principals (`U_PLATFORM`, `U_PA_SUPPORT`, `U_PA_OPERATOR`, `U_PA_NOTENANT`, `U_PA_SUPPORT_NT`) all hold System Admin. Evidence: `evidence/phase7a-rbac/package-b/platform-only-composition.{json,md}`.

## 4. B4 — Transaction-time authorization

`revalidateActorInTx` (`backend/src/auth/actor-revalidation.ts`) is the shared helper. It runs on the **transaction's own connection**, so no second pool connection is used while a transaction is held (the earlier pool-exhaustion pattern).

Changes:
- **Platform principals** (previously checked only for agency and PlatformAdmin level):
  - The role the request was authorized with is re-resolved on the transaction connection, using the users row (FOR SHARE), the membership role of the selected tenant, and the PlatformAdmin level re-read FOR SHARE.
  - A changed role → `AUTH.CAPABILITY_REVOKED`.
  - The declared requirement (roles AND permissions) is re-checked against the **current** grants.
  - The level is necessary, never sufficient (REV-081).
- **Both branches** lock the role row FOR SHARE before reading its grants. `RolesService.update/remove` and the permission tools lock the same row FOR UPDATE. A concurrent grant change or revocation therefore either commits first (and is seen) or waits until the sensitive transaction commits.
- **Roles UI** (`RolesService.create/update/remove`): after the role-permission advisory lock, the caller is revalidated (status, role, permission `roles:create|update|delete`, System Admin role, PlatformAdmin level OPERATOR/SUPER) before anything is written. `remove` is now one transaction (soft delete + revalidation + audit). The controller passes the request principal.

Already covered by existing call sites, which now inherit the platform re-check:
- bulk finance (with requirement);
- pipeline;
- applicants;
- note reminders;
- profile notes;
- appointments.

Each checks:
- status;
- membership and tenant (FOR SHARE);
- record tenant (ownership);
- role equality.

D-01 and D-03 (`83`) use the same helper.

## 5. B5 / REV-080 — `membership_permission_overrides` (documentation and proposal only)

### 5.1 Facts

- **Schema:**
  - Columns: `id` TEXT PK; `membershipId` TEXT NOT NULL, FK → `tenant_memberships(id)` ON DELETE CASCADE; `permissionId` TEXT NOT NULL (**no FK** to `permissions`); `effect` BOOLEAN NOT NULL DEFAULT true (`true` = grant, `false` = deny).
  - Two identical unique indexes on (`membershipId`, `permissionId`): `mem_perm_overrides_unique` from `saas_phase1_tenant_backfill_prepare`, and `…_membershipId_permissionId_key` from `saas_phase0_foundations`.
  - Prisma model `MembershipPermissionOverride` (classified GLOBAL in `tenant-scoped-models.ts`).
  - Captured unchanged in `expected-schema.json`.
- **Rows:**
  - **0** in every synthetic fixture: the security fixture, the A7 databases (asserted in A7-history) and Profile B.
  - Production: unknown, and not inspected (Phase 7B item).
- **Writers:**
  - No runtime writer. No API, service or job writes the table.
  - The only writer is the Phase 1 **dry-run** backfill `scripts/saas/phase1/dry-run-tenant-backfill.ts` (step 6d). It selects from `agency_user_permission` (singular) with a `"permissionId"` column. That shape exists only in its own `__fixture__/seed.sql`; the real table is `agency_user_permissions` with a `permission` name column. It also maps **every** row to `effect = true`, which loses explicit revocations. It is not run by any release path.
- **Readers:**
  - None at runtime. `resolveEffectivePermissions`, `RolesGuard`, `/auth/me`, the reports source gate and the revalidation helper do **not** read it.
  - Readers exist only in audit and inventory scripts (`05-permissions.audit.ts`, `schema-lint.ts`) and in the A7 test.
- **Current runtime behaviour:** the table is **inert**. Its rows have no effect on any decision.
- **Relationship to membership roles:**
  - `membership_roles` decides the role held in a non-home tenant.
  - Overrides would be per membership, so per tenant and per user, on top of that role.
  - Today only the role decides. More than one membership role fails closed.
- **Relationship to agency overrides:**
  - `agency_permission_overrides` (`allow` true/false, per agency) **is** applied today. It applies only when the role is the home or unscoped role, and is applied after the role grants (allow adds, deny removes).
  - It never travels into another tenant.
- **Related, also inert:**
  - Per-user overrides `agency_user_permissions` are written by `POST/DELETE /users/:id/permissions` and listed by `GET /users/:id/permissions`.
  - They are **not applied** by any resolver.
  - No frontend component calls these API methods; they are present in `api.ts` but unused.
  - This is recorded, not changed. Changing it would create a new precedence policy, which is prohibited.

### 5.2 Conflicts and risks if activated without a policy

1. A membership grant on a tenant whose role lacks the permission would widen a single user beyond their role. With role AND permission (BD-07) it opens only routes that list the role, but permission-only routes (6) and service-level checks would open.
2. A deny versus an agency allow, or a grant versus an agency deny: there is no defined order.
3. Multi-membership: the same user could hold different overrides per tenant. Aggregate reads (REV-038) evaluate per tenant and would then differ per tenant within one request. That is correct, but untested.
4. Explicit-only permissions (`finance:bulk-create`, `attendance:lock`) could be granted per user without the explicit role grant the approvals require.
5. Platform authority: an override must never confer a platform level, and PlatformOnly routes must stay unaffected.
6. History:
   - The dry-run mapping loses denies.
   - `permissionId` has no FK, so dangling ids are possible.
   - There is no grant/revocation history table for overrides. Adding one is a schema change needing separate approval.
   - The duplicate unique index is harmless but redundant.

### 5.3 Proposed precedence truth table (**proposal only, not implemented**)

Inputs for one (user, tenant, permission):
- **P**: platform authority at the required level;
- **R**: role grant (membership role, else home role in the home tenant);
- **A**: agency override (home role in home tenant only: allow / deny / none);
- **M**: membership override (allow / deny / none);
- **X**: whether the permission is explicit-only.

Proposed rule: **most specific wins, explicit deny is final at its own level, and nothing widens explicit-only or platform conditions.**

| # | R | A | M | Proposed effective | Note |
|---|---|---|---|---|---|
| 1 | held | none | none | **granted** | today's behaviour |
| 2 | not held | none | none | denied | today |
| 3 | held | deny | none | denied | today (agency deny) |
| 4 | not held | allow | none | granted | today (agency allow), not for X |
| 5 | held | any | deny | **denied** | membership deny beats role and agency |
| 6 | not held | any | allow | granted **only if not X**, and only within the membership's tenant | membership grant |
| 7 | held | deny | allow | granted (not X) | the more specific membership allow beats the agency deny |
| 8 | not held | deny | allow | granted (not X) | as 7 |
| 9 | any | any | allow, X | **denied unless R holds it** | explicit-only needs a role grant |
| 10 | any | any | any | role conditions (`@Roles`) unaffected | overrides concern permissions only |
| 11 | P | any | any | P widens tenant reach only. PlatformOnly still needs level AND role AND permission (REV-081). An override never grants P. | |

Activation prerequisites (each needs a separate decision):
- the policy above, or an alternative;
- an override history table with the same atomicity as `82` (schema change);
- a corrected, deny-preserving mapping from `agency_user_permissions` (`permission` name → id) with a dry-run and approval;
- the de-duplication of the unique index;
- resolver changes in **all** of the guard, `/auth/me`, the reports source gate, the revalidation helper and the aggregate read scope at once;
- truth-table tests mirroring the table.

**Non-activation proof:**
- The resolver code that reads overrides is unchanged: only the agency override table is read.
- No writer or migration touches the table, and its expected catalog is unchanged.
- A7-history asserts 0 rows after every A7 operation.
- `P7AR-B6-*` decisions are unaffected by the table.

## 6. Other finding (fixed): reports source gate used the home role

Before this package, `ReportsService.resolveCallerPermissions` (the per-data-source gate on report build, run and export) read `users.role`, which is the **home** role, plus the home agency overrides, whatever tenant was selected. A multi-membership user with a different role in the selected tenant was therefore checked against the wrong role's permissions.

It now resolves through `resolveEffectivePermissions` with the request principal's tenant role, exactly as the guard and `/auth/me` do. Internal callers without a request principal keep the home-role resolution.

## 7. B6 — Acceptance tests

File: `backend/test/security/tests/64-phase7a-rbac-authz.test.mjs`. It contains 13 tests in the security suite (`753` declared at this commit).

| Id | Row of the truth table |
|---|---|
| `P7AR-REV081-TRUTH-TABLE-01` | PlatformOnly + role + permission: all three → allowed. Level + role without permission, level + permission under an unlisted role, level alone, and role + permission without the level → refused. Refusals write nothing. |
| `P7AR-REV081-ROLE-ONLY-01` | PlatformOnly + role: unlisted role refused with the level |
| `P7AR-REV081-TENANTLESS-PLATFORM-01` | tenantless PlatformAdmin: allowed with role + permission, refused without the permission |
| `P7AR-B4-PERMISSION-REVOKED-IN-TX-01` | revocation while a Roles UI update waits → `AUTH.CAPABILITY_REVOKED`, nothing written, no audit; positive control |
| `P7AR-B4-PLATFORM-DOWNGRADE-IN-TX-01` | PlatformAdmin downgraded while waiting → `AUTH.PLATFORM_AUTHORITY_REVOKED` |
| `P7AR-B4-ROLE-CHANGED-IN-TX-01` | role changed / account deactivated while waiting → refused |
| `P7AR-B4-ROLE-ROW-ORDERING-01` | tenant bulk-finance confirmation versus a concurrent revocation on the role row → ordered, refused, nothing written |
| `P7AR-B6-PERMISSION-ONLY-01` | permission-only route follows grant and removal |
| `P7AR-B6-ROLE-ONLY-01` | role-only route: listed versus unlisted |
| `P7AR-B6-PLATFORM-WITHOUT-GRANT-01` | PlatformAdmin without the grant refused (no permission bypass) |
| `P7AR-B6-FOREIGN-TENANT-ID-01` | role + permission do not reach a foreign-tenant record by id |
| `P7AR-B6-MULTI-MEMBERSHIP-01` | membership role decides in tenant B; `/auth/me` equals that role's permissions |
| `P7AR-B6-FRONTEND-CONSISTENCY-01` | `/auth/me` and the guard change together on revocation |

Already covered and still passing:
- System Admin without the grant (`P7A-BD07-SYSADMIN-NO-BYPASS-01`);
- tenantless non-platform principals (`P7A-BD45-TENANTLESS-01`);
- an unlisted role holding the permission (`P7A-BD07-UNLISTED-ROLE-01`);
- REV-077 role change in a transaction.

Multiple permission keys in one declaration keep their approved "any of" semantics.

Results: §8.

## 8. Results

**Suite runs on a rebuilt `dist`** (the runner uses the existing build, so every run below followed `npm run build`):

| Run | Tree | Declared / executed | PASS | FAIL | OBSERVED | Notes |
|---|---|---|---|---|---|---|
| B1 | Package B first cut | 753 / 753 | 742 | 3 | 3 | Found the REV-081 defect: a platform caller with System Admin but **without** `roles:update` passed (`HTTP 200`). Fixed by composing PlatformOnly by AND (§3). |
| B2 | Package B + S-1 | 760 / 760 | 756 | 1 | 3 | `P7AR-B6-PERMISSION-ONLY-01`: a test-input defect (below). |
| B3 | B + S-1 + D-01 | 773 / 773 | 769 | 1 | 3 | Same test: guard refusals carry `GENERIC.FORBIDDEN` from the error filter, not "no code". Test recognition corrected. |
| B4 | B + C (S-1, D-01, D-03) + R-02 | 791 / 791 | 787 | 1 | 3 | All Package B tests PASS. The one failure is in D-03 (`P7AR-D03-BULK-01`, doc 83 §4). |

In every run: 0 XFAIL, XPASS, SETUP_ERROR, INFRA_ERROR or BLOCKED; live self-tests 14/14; manifest complete. The 3 OBSERVED are the BD-09 probes, which are permitted to remain OBSERVED. Evidence of B4: `evidence/phase7a-rbac/suite-B4/`. The PlatformOnly composition report (`--check`, exit 0: 62 routes, each declaring a role or permission; none where the level alone suffices; none unusable; none that System Admin cannot satisfy) is `evidence/phase7a-rbac/package-b/platform-only-composition.{json,md}`. The REV-079 impact inventory for the final matrix is generated in Package D (doc 81).

**`P7AR-B6-PERMISSION-ONLY-01` (test corrected, product unchanged).** The test chose `POST /document-procurement/...`, a route declared permission-only (`documents:read`, no role list). With the grant, the custom role passed the route guard, but the document policy then answered `DOCUMENT.ACTION_NOT_PERMITTED`, because that policy is role-gated. The test now checks what B6 asks: the **guard** decision. With the grant, the request is not a guard refusal; after the removal it is (`403`, no service code or `GENERIC.FORBIDDEN`). U_A_HR is the positive control (2xx).

**Recorded declaration inconsistency (for Package D / doc 81):** the procurement routes are permission-only at the route but role-gated in the document policy. The effective rule is the narrower one, so there is no exposure. The declaration and the policy should state the same rule. This is listed in the reconciliation report rather than changed here, because no approved decision names it.
