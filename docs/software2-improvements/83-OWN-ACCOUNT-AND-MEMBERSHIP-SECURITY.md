# 83 — Phase 7A-RBAC Package C: Own Account (S-1), Membership Administration (D-01), Atomic User Creation (D-03)

**Decisions:** S-1, D-01 and D-03, approved on 2026-12-06 (`80` §1.1, §1.3, §1.4).
**Scope limits:**
- Local and synthetic only.
- No schema change.
- No historical account is linked, reassigned or backfilled.
- No production permission is granted: `tenants:manage-members` is a fresh-install default for System Admin only (§2.2).

## 1. S-1 — Own-account policy

### 1.1 Before

The five self-service routes carried a list of eight roles plus a `users:*` permission. That rule is wrong for a person's own account in two ways:
- a role missing from the list could not edit its own profile;
- a permission meant for administering **other** users was needed to edit one's **own** data.

### 1.2 Policy

`@OwnAccount()` (`src/auth/decorators/own-account.decorator.ts`) replaces both decorators on:
- `GET /users/me`
- `PATCH /users/profile` (legacy alias, same policy)
- `PATCH /users/preferences`
- `PATCH /users/me/profile`
- `POST /users/me/photo`

What `RolesGuard` does for these routes:
- It admits an authenticated principal after JwtStrategy has run (active account, live session, tenant / membership checks) and after BD-45.
- A route that combines `@OwnAccount()` with any role, permission or PlatformOnly requirement is refused as `AUTH.POLICY_MISCONFIGURED`.
- The route inventory reports such a combination as a problem.

What the target is:
- always the principal's own id;
- the handlers take no target id.

### 1.3 Field allowlist

Writable fields:
- `UpdateProfileDto`: phone, citizenship, address, city, country, postal code, each with a length bound;
- `UpdatePreferencesDto`: language, time zone, notification preferences.

Unknown body keys are stripped by the global `whitelist` pipe.

Never writable on these routes:
- role, status, tenant, agency, email;
- platform level, permissions, memberships;
- password hash, authentication or session state.

### 1.4 Preferences

All preference writes go through one canonical validator, `src/users/own-account-preferences.ts`:

| Preference | Rule |
|---|---|
| Language | One of the six supported languages: en, ar, de, sk, ru, tr. The English names used by the existing frontend map to the same codes. |
| Time zone | A valid IANA zone (pattern plus `Intl.DateTimeFormat`). |
| Notification preferences | An object of known keys with boolean values only. |

Errors are 400 `VALIDATION.*`.

No weaker path remains. The frontend language list now offers all six languages, with Slovak, Russian and Turkish labels added in every locale.

### 1.5 Photo

The photo route checks:
- the declared MIME type (image types only);
- the size;
- that the content matches the declared type (`contentMatchesDeclared`), otherwise 400 `GENERIC.FILE_CONTENT_MISMATCH`.

The photo goes to private storage (BD-46).

### 1.6 Tests

`test/security/tests/65-phase7a-rbac-own-account.test.mjs`:

| Test | Checks |
|---|---|
| P7AR-S1-ROLES-01 | Every standard role (8) reads and edits its own profile. |
| P7AR-S1-IDENTITY-01 | Another user's id in the body or query never changes the target. |
| P7AR-S1-RESTRICTED-FIELDS-01 | Role, status, tenant, agency, email and platform level stay unchanged. |
| P7AR-S1-PREFS-VALIDATION-01 | Language, time zone and notification structure are validated; no weaker path exists. |
| P7AR-S1-PHOTO-VALIDATION-01 | MIME type, size and content mismatch. |
| P7AR-S1-ELIGIBILITY-01 | Inactive account and revoked session are refused. |
| P7AR-S1-NO-ADMIN-01 | The own-account policy grants no administration of other users. |

## 2. D-01 — Tenant membership administration

### 2.1 Before

`TenantMembersController.assertCanManage` admitted:
- a PlatformAdmin SUPER, or
- any principal whose **role name** was "System Admin" in the session tenant.

No permission was checked. In addition:
- grant had no transaction;
- the audit was written outside the transaction, and its errors were swallowed;
- there was no last-administrator or self-change guard on role changes.

### 2.2 Permission

`tenants:manage-members` is registered in the catalog.

| Installation | Effect |
|---|---|
| Fresh installation (P1) | Its **only** default holder is System Admin. |
| Existing installation (P2) | Receives the definition only. Nothing grants it to an existing role (Package A). An operator grants it explicitly through the Roles UI, which records the change in the grant history. |

### 2.3 Authorization

All four routes (`GET/POST /tenants/:id/memberships`, `DELETE /:userId`, `PUT /:userId/role`) carry:

```
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('System Admin') @RequirePermission('tenants:manage-members') @PlatformAction('SUPER')
```

| Caller | Requirement |
|---|---|
| Tenant caller | System Admin role AND the permission in the selected tenant (BD-07), current ACTIVE membership or home tenant (JwtStrategy), AND the path tenant equals the session tenant (`TENANT.NOT_A_MEMBER`). |
| Platform caller | PlatformAdmin level SUPER AND the same role and permission (REV-081). The PlatformAdmin identity alone is not sufficient. OPERATOR and SUPPORT do not have platform authority for these routes, so they are treated as tenant callers. |

### 2.4 Transaction

Each mutation runs `TenantsService.inMembershipTx`, in one transaction:

1. `pg_advisory_xact_lock('tempworks:tenant-members:<tenantId>')` serializes all membership changes of the tenant.
2. `revalidateActorInTx` runs with the requirement and level SUPER on the same connection:
   - active account;
   - membership and session tenant, or the PlatformAdmin row locked FOR SHARE;
   - same role, with the role row locked FOR SHARE;
   - the requirement is checked against the **current** grants.

   A revocation or downgrade that commits first refuses the change with `AUTH.CAPABILITY_REVOKED`.
3. Guardrails, in this order:

   | Guardrail | Refusal |
   |---|---|
   | Self-modification. Nobody changes their own membership or role. | `TENANT.SELF_REVOKE_FORBIDDEN` / `TENANT.SELF_MODIFICATION_FORBIDDEN` |
   | SUPER hierarchy (Phase 3.17, extended to role changes). Only a SUPER may revoke or re-role a SUPER member. | `TENANT.SUPER_REVOKE_REQUIRES_SUPER`, `TENANT.SUPER_ROLE_CHANGE_REQUIRES_SUPER` |
   | Role validity. The role exists and is not deleted. | `ROLE.NOT_FOUND` |
   | No escalation. The role the target ends up with grants no permission the caller does not hold. This covers an assigned role, a reactivated membership's role and a home role exposed by clearing a tenant role. Assigning System Admin therefore needs a System Admin caller, and a role holding an explicit-only permission the caller lacks cannot be handed out. | `TENANT.ROLE_ASSIGNMENT_FORBIDDEN` |
   | Last active administrator, evaluated after the change in the same transaction. | 409 `TENANT.LAST_ADMINISTRATOR` |
4. The audit row is written with `tx.platformAuditLog.create`. A failure rolls the change back. The row records:
   - actor and timestamp;
   - tenant and target user;
   - previous and new state: membership status, tenant role ids and effective role with its source;
   - authority (`TENANT_ADMIN` / `PLATFORM`);
   - reason (the existing default `tenant-mgmt-ui`).

### 2.5 Active administrator (reviewed definition)

An active administrator of tenant T is a user who meets all of these:
- the account is ACTIVE and not deleted;
- the user is authorized for T by the same rules as a session there (`authorizedTenantRoles`): an ACTIVE membership in an ACTIVE tenant, or the home tenant;
- the effective role in T is System Admin AND the user holds `tenants:manage-members` there, so they can still perform membership administration.

There is no platform recovery exception. A platform caller is bound by the same invariant. No existing recovery path requires an exception, so no pending decision is opened.

### 2.6 Residual — superseded by REV-082 (§5)

| Path | Status after REV-082 |
|---|---|
| Deactivating, soft-deleting, changing the role or the agency of a user through `/users/:id` | **Corrected (REV-082, §5).** The same D-01 lock and the same last-administrator invariant now apply, in every tenant the user administers. |
| An agency override of `tenants:manage-members` | **Corrected (REV-082, §5.4).** Tenant-local; the invariant applies under the agency tenant's lock. |
| Removing `tenants:manage-members` from the System Admin role (Roles UI, change set) | **Not prevented — pending product-owner decision PD-REV082-01 (§5.5).** Its impact (the companies left without an administrator) is now computed with the canonical definition and recorded. |

### 2.7 Frontend

`TenantDetails.tsx` shows membership controls only when:
- `/auth/me` lists the System Admin role AND `tenants:manage-members`, and
- the tenant is selected with an ACTIVE membership, or the viewer is SUPER.

The viewer's own row has no revoke or role control. The server remains the authority.

### 2.8 Legacy harness

`scripts/saas/phase3/multi-tenant-login.ts` now makes its membership changes through a synthetic tenant-C administrator. Before, the member changed its own membership, which is now refused. The harness never grants the permission, so it needs a baseline where System Admin holds it (the fresh-install default).

### 2.9 Tests

`test/security/tests/66-phase7a-rbac-members.test.mjs`. The tests use synthetic tenants X, Y and Z with synthetic users. The shared fixture tenants are never left without an administrator.

| Test | Acceptance item |
|---|---|
| P7AR-D01-AUTHORIZED-01 | Authorized company administrator: list, grant, role, revoke; audit content |
| P7AR-D01-NO-PERMISSION-01 | Company administrator without the permission; other role; platform SUPER without the permission |
| P7AR-D01-PLATFORM-01 | Platform level plus permission; insufficient level (OPERATOR, SUPPORT) |
| P7AR-D01-FOREIGN-TENANT-01 | Foreign tenant |
| P7AR-D01-SELF-01 | Self-modification (tenant admin and SUPER) |
| P7AR-D01-LAST-ADMIN-01 | Last active administrator (removal and demotion, also by SUPER) |
| P7AR-D01-ADMIN-DEFINITION-01 | An inactive co-administrator does not count |
| P7AR-D01-CONCURRENT-01 | Concurrent administrator removal: platform double removal, and mutual removal |
| P7AR-D01-AUDIT-ROLLBACK-01 | Audit failure rollback |
| P7AR-D01-REVOCATION-EFFECT-01 | Membership revocation takes effect; re-grant audited |
| P7AR-D01-ROLE-ASSIGNMENT-01 | Unauthorized role assignment (escalation, deleted role) |
| P7AR-D01-STALE-PERMISSION-01 | Stale permission (revoked while parked behind the lock) |
| P7AR-D01-HIERARCHY-01 | Existing SUPER hierarchy |

The existing tests `BD01-TENANT-MEMBERS-FOREIGN-01`, `BD01-TENANT-ADMIN-OWN-01` and `BD05-MEMBERSHIP-ROLE-SET-01` pass unchanged on the fresh-install default.

## 3. D-03 — Atomic single and bulk user creation

### 3.1 Before

There are two creation paths: `POST /users` and `POST /users/bulk-import`. No other path calls `user.create`.

| Path | Problem |
|---|---|
| `POST /users` | Wrote the user, then upserted a membership as a "best effort" outside any transaction, swallowing its error. A platform caller without an agency was attached to whatever tenant it had selected. |
| `POST /users/bulk-import` | Created **no membership at all**. Raw database errors went into the row errors. |

### 3.2 One assignment policy

`src/users/new-user-assignment.ts` (`resolveNewUserAssignment`) is used by both paths, inside the transaction:

| Item | Rule | Refusal |
|---|---|---|
| Role | Exists and is not deleted. | `USER.ROLE_INVALID` |
| System Admin role | Assigned by a System Admin only. | `USER.SYSTEM_ADMIN_ONLY_CREATE` |
| Agency | Exists and is not deleted (read FOR SHARE). | `AGENCY.NOT_FOUND` |
| Agency's tenant | The agency must belong to a tenant. | `USER.TARGET_TENANT_UNRESOLVED` |
| Agency of another tenant | Refused for a non-platform caller. | `AGENCY.CROSS_TENANT` |
| Agency (required) | `users.agencyId` is `NOT NULL`: every new user names its agency. A platform caller without one is told to name the target. Any other caller is refused before any write. | `USER.TARGET_TENANT_REQUIRED` (platform) / `USER.AGENCY_REQUIRED` |
| Target tenant | The agency's tenant. The tenant must be ACTIVE. | `USER.TARGET_TENANT_UNRESOLVED` |
| Import row with its own `tenantId` | Refused if it differs from the agency's tenant (conflicting attribution). | `USER.TENANT_CONFLICT` |

Exactly one membership is created, in that tenant. There is no implicit membership in another tenant.

The Agency Manager rules are kept: own agency and the "Agency User" role are forced, and the per-agency user limit is now counted inside the transaction.

### 3.3 Transaction per user

`UsersService.createUserInTx` runs these steps, then commits:

1. `revalidateActorInTx` with the route requirement:
   - create: System Admin or Agency Manager, AND `users:create`;
   - import: System Admin or HR Manager, AND `users:create`.
2. The assignment policy (§3.2).
3. E-mail uniqueness check.
4. Create the user.
5. Create the membership.
6. `auditLog.logInTx` (CREATE User, with `tenantId`, `agencyId` and `membershipId`).

Any failure rolls the user back, including:
- a membership or audit failure;
- a concurrent duplicate e-mail (`P2002` → 409 `USER.EMAIL_EXISTS`).

The user number comes from the existing sequence. A rolled-back creation leaves a gap in the number sequence, which is harmless.

### 3.4 Bulk import

| Aspect | Behaviour |
|---|---|
| Atomicity | Per row. Each row is its own transaction; the import is not all-or-nothing. |
| Response | Keeps `{ success, failed, errors }` and adds `rows: [{ row, ok, userId? , code? }]`. |
| Rejected rows | Report a controlled code and message. Unexpected errors report `USER.IMPORT_ROW_FAILED` without technical detail. |
| Activation | Unchanged. Imported users are PENDING with no password and cannot sign in until activated. No activation e-mail is sent by the import (as before). |
| After the import | The summary audit (`BULK_IMPORT`) and the result notification run after the rows have committed. |

Single creation keeps its activation e-mail. It is now sent **after** commit, and only for a committed user.

### 3.5 Historical accounts

Unchanged:
- No tenantless user is linked, reassigned or backfilled.
- The read-only BD-45 inventory (`scripts/security/legacy-unlinked-inventory.mjs`) keeps reporting them.
- A test checks the inventory is unchanged across creations.

### 3.6 Tests

`test/security/tests/67-phase7a-rbac-user-creation.test.mjs`:

| Test | Acceptance item |
|---|---|
| P7AR-D03-SINGLE-01 | Valid single creation; authorized membership; audit |
| P7AR-D03-AGENCY-MANAGER-01 | Agency Manager forced assignment |
| P7AR-D03-BULK-01 | Valid bulk creation (own and partner agency); per-row results; foreign agency, invalid role, System Admin from HR, duplicate, tenant conflict and a row without an agency rejected and absent |
| P7AR-D03-FOREIGN-AGENCY-01 | Foreign agency refused |
| P7AR-D03-INVALID-ROLE-01 | Unknown and deleted role refused |
| P7AR-D03-PLATFORM-TARGET-01 | Platform caller needs an explicit target; membership in that tenant only |
| P7AR-D03-MEMBERSHIP-ROLLBACK-01 | Membership failure rolls the user back (single and bulk row) |
| P7AR-D03-AUDIT-ROLLBACK-01 | Audit failure rolls the user back |
| P7AR-D03-DUPLICATE-01 | Duplicate submission (concurrent and repeated) |
| P7AR-D03-ACTIVATED-SCOPE-01 | PENDING cannot sign in; the activated imported user sees only its tenant |
| P7AR-D03-HISTORICAL-UNCHANGED-01 | Historical unlinked-account inventory unchanged |

## 4. Results

**Suite B4** (`npm run build`, then the full security suite; tree: Packages B and C plus R-02): 791 declared / 791 executed; **787 PASS**; 1 FAIL; 3 OBSERVED (BD-09); 0 XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; live self-tests 14/14. Evidence: `evidence/phase7a-rbac/suite-B4/`.

- **S-1:** every `P7AR-S1-*` test PASS (they had already passed in B2 and B3).
- **D-01:** all 13 `P7AR-D01-*` tests PASS (already in B3). That covers the concurrent last-administrator race, the audit-failure rollback and the stale-permission revocation behind the lock.
- **D-03:** 10 of 11 PASS. `P7AR-D03-BULK-01` FAILED. The row without an agency was expected to succeed in the caller's tenant, but it returned `USER.IMPORT_ROW_FAILED`, a generic code. **Cause:** `users.agencyId` is `NOT NULL`, so a user without an agency can never be written, and the insert failed inside the row transaction. The row was rolled back (no user, no membership), but its reason was not controlled. **Fix:** the assignment policy refuses a missing agency before any write. A platform caller still gets `USER.TARGET_TENANT_REQUIRED`; any other caller gets **`USER.AGENCY_REQUIRED`** (400, field `agencyId`). The test now has two rows instead: a valid row in the tenant's partner agency, which must commit with its membership, and a row without an agency, which must be refused with `USER.AGENCY_REQUIRED` and leave nothing behind. The fix is verified by the final gate (`86` §4, `3afca7f`): all 11 `P7AR-D03-*` tests PASS on Profile A and on Profile B, `P7AR-D03-BULK-01` included.

**D-01 residual:** superseded by REV-082 (§5). The `/users/:id` paths now take the D-01 lock and keep the invariant; the global role-permission revocation remains a pending product-owner decision (§5.5).

## 5. REV-082 — Last active administrator through user administration (final bounded correction, 2026-12-07)

REV-082 completes the already approved D-01 protection. It authorizes no new business policy and no schema change; none was added.

### 5.1 Problem

`PATCH /users/:id` (status, role, agency) and `DELETE /users/:id` (soft delete) ran outside any transaction, without the D-01 tenant-membership lock and without the last-administrator invariant. A company's last active administrator could be suspended, deleted or demoted there, and a multi-tenant administrator's deactivation was never evaluated for its other companies. The routes also did not check the target's company: a tenant System Admin could change a user of another company.

### 5.2 One canonical policy

`backend/src/tenants/tenant-admin-invariant.ts` is the only implementation. It holds:

- the D-01 lock key `tempworks:tenant-members:<tenantId>` and `lockTenantMembers` (distinct ids, ascending order);
- the unchanged administrator definition (§2.5): `isActiveTenantAdmin`, `adminTenantsOf`, `countActiveTenantAdmins`. It uses `authorizedTenantRoles` and the existing effective-permission resolver; membership permission overrides are not read (not activated);
- the invariant: `assertTenantsKeepAdministrator`, `assertAdministrationKept` (every tenant the user administered before and no longer administers must keep one), `keepTenantAdministrators` (a tenant-scoped change);
- `relatedTenantsOf` (home tenant and every membership tenant, any status — the lock set of an account change) and `activeTenantsWithoutAdministrator` (impact report).

`TenantsService` (membership grant / role / revocation) now uses it; its behaviour is unchanged.

### 5.3 Operations covered and their transaction

| Operation | Affected tenants | Guard |
|---|---|---|
| `PATCH /users/:id` with `status` (any non-ACTIVE value), `roleId` or `agencyId` | every tenant the target administers (home role, membership roles) | invariant, 409 `TENANT.LAST_ADMINISTRATOR` |
| `DELETE /users/:id` (soft delete) | same | same |
| Membership role change / revocation | the membership's tenant | same (unchanged) |
| Agency override of `tenants:manage-members` (set or remove) | the agency's tenant | same (§5.4) |
| Other `PATCH /users/:id` fields | none | same transaction, no tenant lock |

`UsersService.inUserAccountTx`, in this order:

1. the D-01 lock of every tenant related to the target, ascending, **before any row lock** (the same order as the membership transaction);
2. the actor (FOR SHARE) and target (FOR UPDATE) user rows, in ascending id order;
3. the actor re-validated (`revalidateActorInTx`): active account, session tenant or platform authority, same role, the route requirement against the current grants (`users:update` with System Admin / HR Manager; `users:delete` with System Admin);
4. the target re-read; a target of another company is **404 `USER.NOT_FOUND`** (the rule of the `/users/:id` sub-resources); an agency reassignment into another company is **403 `AGENCY.CROSS_TENANT`** (platform callers excepted); the related tenants re-read — if one appeared since the lock set was computed, the transaction restarts with the new set (bounded, then 409 `USER.CONCURRENT_CHANGE`);
5. the mutation (a non-ACTIVE status still nulls the refresh token);
6. the invariant for every tenant the target no longer administers;
7. the `UPDATE` / `SESSIONS_TERMINATED` / `DELETE` audit rows written with `tx` (an audit failure rolls everything back);
8. commit.

Deadlock review: the advisory locks are always taken first and in one order; row locks follow in id order; `RolesService` takes its global role-permission lock and the role row FOR UPDATE without any tenant lock or user row lock, and the actor re-validation only takes FOR SHARE locks on the role row, so no wait cycle is possible between the three families. No automatic replacement administrator, recovery account or platform bypass was added: a platform SUPER is refused like anyone else.

### 5.4 Agency permission override (tenant-local)

An agency override applies to the home role of every user of that agency, so `allow=false` for `tenants:manage-members` (or removing an `allow=true`) can remove every administrator of the agency's company. It is a change of one company and D-01 applies directly: the override of **this permission only** now runs in one transaction with the company's lock, the actor re-validated (System Admin + `agencies:manage-permissions`), the invariant, and the audit row written with `tx`. A company that already had no administrator is not made worse and is not "recovered". Overrides of other permissions keep their existing path.

### 5.5 Bounded review of indirect paths (§4 of the instruction)

| Path | Can it leave a company without an administrator? | Result |
|---|---|---|
| Revoking `tenants:manage-members` from a shared role in the Roles UI | Yes, globally: every company whose administrators hold it only through the System Admin role (all, except home-role administrators of an agency with an `allow=true` override). Only the role named System Admin matters (definition §2.5). | **Not refused, not restored** — a deliberate, audited D-07 revocation. Its impact is computed in the same transaction with the canonical definition and recorded in the role audit row (`changes.administrationImpact.tenantsLeftWithoutAdministrator`). **PD-REV082-01 pending.** |
| Applying a permission change set (`permission-admin.mjs apply`) | Same as above (same effect, offline tool). | Not changed. A reviewer runs the local-only, always-rolled-back impact report `scripts/permissions/administration-impact.ts --change-set=<file>` (or `--entry=REVOKE:<role>:<permission>`) before approval; it names the companies the change would leave without an administrator and writes nothing. **PD-REV082-01 pending.** No change set was applied. |
| Editing an agency permission override | Yes, for one company. | **Corrected** (§5.4). |
| Roles UI grant changes other than that permission | No: the definition depends only on the System Admin role and `tenants:manage-members`. | No change. |
| Role lifecycle (create, rename, delete) | No: System Admin is a system role (cannot be renamed or deleted); deleting or renaming a custom role cannot remove a System Admin. Renaming a custom role to System Admin only adds. | No change. |

**PD-REV082-01 (pending, product owner).** D-01 protects the last active administrator of each company; D-07 makes a deliberate, reviewed global revocation of a role permission possible and forbids silently restoring it. Revoking `tenants:manage-members` from System Admin satisfies D-07 and breaks D-01 in every company that depends on that grant. Engineering does not choose: such a revocation is neither refused nor reverted, and no permanent exception was added. The product owner decides whether it must be refused while it would leave a company without an administrator, or allowed with the impact recorded (current behaviour). Recovery of a company that already has no administrator is not defined and was not invented.

### 5.6 Tests and negative controls

`test/security/tests/71-phase7a-rbac-rev082-last-admin.test.mjs`, 14 tests, on **Profile A and Profile B**:

| Test | Shows |
|---|---|
| `P7AR-REV082-DEACTIVATE-LAST-01` | SUSPENDED / INACTIVE / TERMINATED of the last administrator refused (platform SUPER and self); no session terminated, nothing audited |
| `P7AR-REV082-DELETE-LAST-01` | soft deletion refused |
| `P7AR-REV082-ROLE-LAST-01` | role change and agency reassignment refused |
| `P7AR-REV082-NON-LAST-01` | a non-last administrator is suspended (session terminated, UPDATE + SESSIONS_TERMINATED audited), demoted and restored; the now-last one is protected |
| `P7AR-REV082-LEGIT-USER-MGMT-01` | existing user management unchanged (HR edit / suspend / reactivate, System Admin delete, HR cannot delete) |
| `P7AR-REV082-MULTI-TENANT-01` | a two-company administrator is protected in each company; a home-role change affecting the other company only is allowed |
| `P7AR-REV082-CONCURRENT-MEMBERSHIP-01` | deactivation + membership removal of the last two administrators wait on the same lock; one wins |
| `P7AR-REV082-CONCURRENT-USERS-01` | two concurrent account changes (platform; mutual) wait on the lock; one wins |
| `P7AR-REV082-FOREIGN-TENANT-01` | foreign-company edit / suspend / delete 404; reassignment into a foreign agency 403 |
| `P7AR-REV082-REVOKED-ACTOR-01` | an actor suspended while its request waits is refused in the transaction |
| `P7AR-REV082-AUDIT-ROLLBACK-01` | a failing UPDATE / SESSIONS_TERMINATED / DELETE audit rolls the change back |
| `P7AR-REV082-MEMBERSHIP-01` | membership administration unchanged on the canonical policy |
| `P7AR-REV082-AGENCY-OVERRIDE-01` | override protection (§5.4) |
| `P7AR-REV082-GLOBAL-IMPACT-01` | global revocation applied, not restored, impact audited; impact tool reports and writes nothing |

Negative controls on disposable build copies: **NC-46** (the account transaction skips the invariant → caught by the deactivate / delete / role / multi-tenant tests) and **NC-47** (the account transaction takes no tenant lock → caught by both concurrency tests). NC-35 and NC-36 were re-pointed to the code's new location (the mutation is the same).

### 5.7 Results

Full release gate on `2de4c0b` (`86` §10.3), every step PASS:
- `P7AR-REV082-*`: **14/14 PASS on Profile A** (828 executed: 825 PASS, 3 OBSERVED BD-09 probes) and **14/14 PASS on Profile B** (86/86, genuine defaults `1d19d7e5…`).
- D-01 13/13 and D-03 11/11 still PASS on both profiles (membership administration unchanged).
- Negative controls NC-31 – NC-47: **17/17 CAUGHT**; NC-46 caught by DEACTIVATE-LAST, DELETE-LAST, ROLE-LAST and MULTI-TENANT; NC-47 by CONCURRENT-MEMBERSHIP and CONCURRENT-USERS.
- GitHub Actions success on `2de4c0b` (push and pull_request).

Evidence: `evidence/phase7a-rbac/rev-082/`.

## 6. PD-REV082-01 — global last-administrator protection (approved 2026-12-07)

The interim behaviour of §5.5 (a deliberate global revocation of `tenants:manage-members` applied, not restored, impact recorded) is **superseded**. A Roles UI change or a permission change set that would leave a previously administered active company without an active authorized administrator is refused in its transaction (409 `TENANT.LAST_ADMINISTRATOR` / `TENANT_LAST_ADMINISTRATOR`), with full rollback and no automatic restore; companies that already had no administrator are reported, never remediated. Tenant-local changes now take the administration lock shared before the D-01 company locks (one protocol, `88` §2); the SUPER agency → company reassignment is protected like the other removals. Implementation and evidence: `88`. The §5 results remain the historical REV-082 record; `P7AR-REV082-GLOBAL-IMPACT-01` now verifies the refusal.
