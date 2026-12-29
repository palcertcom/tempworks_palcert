# 88 — PD-REV082-01: Global Last-Administrator Protection

**Decision:** PD-REV082-01, approved 2026-12-07 (verbatim in `87` §1).
**Supersedes:** the REV-082 interim behaviour (`83` §5.5). Under that behaviour a deliberate global revocation of `tenants:manage-members` was applied and its impact recorded. Now it is **refused** whenever a company would lose its last administrator.
**Scope:** local engineering only. The work was tested on synthetic data, on the local fixture and on throwaway clusters. No production system was touched.

## 1. The invariant

A global role-permission change must not leave a company without an administrator. It must not cause any **ACTIVE** company that had at least one active authorized administrator before the change to have none after it. This applies to both:
- a Roles UI update (`PATCH /roles/:id`);
- a permission change set (`permission-admin.mjs apply`, P5).

An administrator is defined once, in `backend/src/tenants/tenant-admin-invariant.ts` (D-01, `83` §2.5). It is an ACTIVE, non-deleted user who meets all of the following for the company:
- authorized for the company, either by an ACTIVE membership in an ACTIVE company (the membership role wins) or by being homed there through `agency.tenantId`;
- holds the effective role **System Admin**;
- holds `tenants:manage-members` according to the authoritative resolver (role grants plus home-agency overrides).

The protection reuses this definition everywhere:
- `countActiveTenantAdmins`, `administrationOfActiveTenants` and `guardGlobalAdministration` are all built on `isActiveTenantAdmin`;
- the change-set path evaluates the **same TypeScript module** on the change set's own connection (§4).

There is no second SQL copy of the definition. The following do **not** count as an administrator:
- membership permission overrides (REV-080 stays inactive);
- platform authority.

## 2. One coordination protocol

Every operation that can change who administers a company takes its locks in this order:

| # | Lock | Taken by |
|---|---|---|
| 1 | **Administration lock** — the advisory key `tempworks:role-permissions` (the same key as the D-07 role-permission lock). **EXCLUSIVE** for global grant changes; **SHARED** for tenant-local administration changes. | exclusive: `RolesService.create/update/remove`, `permission-core` P1/P3/P5, recycle-bin role hard-delete, database cleanup. Shared: `lockTenantMembers` (its first statement). |
| 2 | Per-company D-01 locks `tempworks:tenant-members:<id>`, ascending id | `lockTenantMembers` (users, memberships, agency overrides, SUPER agency reassignment) |
| 3 | Row locks: user rows in id order (target FOR UPDATE, actor FOR SHARE), the role row FOR UPDATE | users service, Roles UI |
| 4 | Actor revalidation on the transaction's connection | `revalidateActorInTx` |

Consequences:
- **A global change and a tenant-local removal cannot interleave.** The global change waits for every running tenant-local change and is then evaluated on the committed state. A tenant-local change that starts later waits for the global change, then re-evaluates the D-01 invariant on the state after it.
- **No deadlock cycle exists.**
  - The administration lock is always taken first.
  - Global changes take no company lock.
  - Shared holders do not block each other, so tenant-local changes of different companies still run in parallel.
- **Additions need no coordination.** An addition cannot remove administration, and running it concurrently is equivalent to running it after the guarded change. Addition-only paths:
  - user activation;
  - `approveAgencyUser`;
  - user create / import;
  - login membership auto-create;
  - recycle-bin restore;
  - company activation.
- **New or reactivated relationships** (a new membership, a new SA user, a reactivated company) are read by the evaluation under the exclusive lock. An addition that commits while the evaluation runs can only:
  - raise the count measured after the change;
  - or add a company that was not in the "before" set, which is therefore not protected and cannot be "lost".
  It can never make a company count as lost.
- **Archiving a company** (status ≠ ACTIVE) is not a deficiency: the invariant covers only ACTIVE companies.
- **Account lockout** (`lockedAt`) is not part of the administrator definition and is not evaluated.

## 3. Roles UI (`RolesService.update`)

All of the following happens inside one transaction (`maxWait` 10 s, `timeout` 30 s):

1. `SET LOCAL lock_timeout = '15s'` and the administration lock, EXCLUSIVE.
2. Revalidate the actor: PlatformOnly OPERATOR level, the System Admin role and `roles:update`. A caller revoked meanwhile is refused with 403 before anything is written.
3. Lock the role row (FOR UPDATE) and re-read it; a deleted role gives 404.
4. Compute the difference between the current grants and the requested set:
   - **revoked** = held, not requested;
   - **granted** = requested, not held.
5. If the revoked set contains `tenants:manage-members`, run `guardGlobalAdministration(tx, applyGrants)`:
   - (a) read the administered ACTIVE companies and the companies already without an administrator (the existing deficiency);
   - (b) apply the **complete** requested difference;
   - (c) re-check every company that was administered before;
   - (d) if any has none, throw `GlobalAdministrationRefused` carrying the impact.
6. Otherwise, apply the difference.
7. Write the D-07 history rows (`ROLES_UI`), the role update, and the `UPDATE` audit row. The audit records:
   - `granted`, `revoked`;
   - `administrationImpact` = `{evaluated, administeredBefore, existingDeficiency, tenantsLeftWithoutAdministrator: []}`, when evaluated.
8. Commit.

**On refusal:**
- The transaction rolls back everything: grants, history, role update and audit.
- The requested set is **never silently reduced**. A request that also grants other permissions is refused as a whole.
- Outside the rolled-back transaction, one platform-level diagnostic row is written:
  - `audit_logs`, action `ROLE_PERMISSIONS_REFUSED`, **`tenantId` NULL**, so it is never part of a company's audit view;
  - changes `{reason: 'TENANT.LAST_ADMINISTRATOR', decision: 'PD-REV082-01', administrationImpact}`;
  - the same precedent as `REFRESH_REJECTED`.
- The caller receives HTTP 409 with the existing localized code `TENANT.LAST_ADMINISTRATOR`. The response names no company.

`create` and `remove` cannot reduce administration, so they only take the exclusive lock:
- a new role adds grants;
- system roles (System Admin included) cannot be renamed or deleted;
- the role name is unique, so no custom role can become "System Admin".

## 4. Permission change sets (`permission-core.cjs` P5)

`applyChangeSet` runs on one `pg` connection inside its own transaction, under the exclusive administration lock. PD-REV082-01 changes it as follows:

- **The guard is mandatory and fails closed.** Without an `administrationGuard` function the apply is refused (`ADMINISTRATION_GUARD_REQUIRED`) before anything is read. A checksum, approval reference, release SHA, fingerprint or impact report is **not** a substitute.
- **The canonical definition runs on the change set's own connection.** `backend/src/tenants/tenant-admin-pg-guard.ts` binds a Prisma client to that connection (`ConnectionBoundPool`):
  - every query goes to `client.query`;
  - so it sees the uncommitted entries and holds the same locks;
  - a nested transaction is refused.
  `permission-admin.mjs` loads the guard from `src`, through ts-node, or from the compiled `dist`. It is listed in the CLI's guarded files.
- **The complete change set is evaluated on its final state.**
  1. Every entry is applied inside `guardChangeSetAdministration`.
  2. The invariant is evaluated **once, after the last entry** (A7-17 asserts that every entry ran before the decision).
  3. History and audit are written after that.
- **On refusal:**
  - `PermissionRefusal('TENANT_LAST_ADMINISTRATOR', {decision, changeSetId, tenantsLeftWithoutAdministrator, existingDeficiency})`;
  - the transaction rolls back every entry and writes no history and no audit;
  - so the change set is **not marked applied** (the applied mark is the history rows for its id) and stays eligible for a retry after an approved correction (A7-17).
- **On success:** the change-set audit row (`PERMISSIONS_CHANGE_SET_APPLIED`) and the command result carry `administrationImpact`.
- **Local only.** The tool still refuses non-loopback hosts, `NODE_ENV=production` and non-disposable database names. No production mode exists or was added.

**Final-state note (A5).**
- The administrator definition depends only on:
  - the System Admin role's `tenants:manage-members` grant;
  - home-agency overrides;
  - users;
  - memberships.
- A change set changes only role grants, and duplicate role/permission entries are refused. So no change-set entry ordering can produce an intermediate administrator state that differs from the final one.
- The implementation still evaluates the final state only, never per entry, and never "repairs" the requested change. It also never invents a replacement grant.

## 5. Other administration paths reviewed

| Path | Effect on administration | Protection |
|---|---|---|
| `/users/:id` deactivation, deletion, role change, agency reassignment | removal | REV-082 (`83` §5), now also holds the administration lock SHARED |
| Membership revocation / role change | removal | REV-082, shared lock |
| Agency override of `tenants:manage-members` | removal (deny) | REV-082, shared lock |
| **SUPER agency → company reassignment** (`PATCH /agencies/:id` `tenantId`) | **removal**: the home company of every user of the agency changes | **new**: shared lock, D-01 locks of both companies, re-read under the locks, `keepTenantAdministrators` on the old company, audit in the transaction (`P7AR-PD082-AGENCY-REASSIGN-01`) |
| Roles UI create / remove | none (§3) | exclusive lock |
| Role hard-delete, database cleanup | only non-system roles; neither touches System Admin | exclusive lock |
| Activation, approval, create/import, login auto-membership, restore, company activation | addition only | none needed (§2) |
| `scripts/permissions/administration-impact.ts` | none (preview, always rolled back) | **local only**; not an operational tool; never run against production |

## 6. Existing deficiency (A7)

Companies that already have no active authorized administrator are:
- **reported** in `existingDeficiency` of every evaluation (refusal diagnostic, success audit, change-set refusal and result);
- **never remediated**: no replacement administrator, restore, recovery account, role change, membership or platform exception.

A global change cannot be refused because of a pre-existing deficiency: only companies administered **before** the change are protected. Recovering administration for such companies remains a pending decision (`87` §4).

## 7. Audit and history (A8)

- **Success** (Roles UI): the D-07 history rows plus one `UPDATE` audit row in the same transaction. It records:
  - the actor, the role and the granted / revoked names;
  - `administrationImpact` (before count, existing deficiency, empty loss list);
  - the timestamp.
- **Success** (change set): the history rows (change-set id, checksum, approval reference, release SHA) plus `PERMISSIONS_CHANGE_SET_APPLIED` with `administrationImpact`.
- **Refusal**: no history and no success audit. The Roles UI writes the protected platform-level diagnostic. The change set returns the refusal with the impact to the local operator.
- An audit-write failure rolls back the change (`P7AR-PD082-AUDIT-ROLLBACK-01`, A7-17).
- **No new schema.** No migration was added or changed.

## 8. Acceptance tests (A9) — 18 required items

HTTP suite (Profiles A and B): `backend/test/security/tests/72-pd-rev082-01-global-admin.test.mjs`.
Change-set tests (throwaway cluster): `backend/scripts/permissions/tests/permission-safety.test.mjs` (A7-17 … A7-21).

| # | Requirement | Test(s) |
|---|---|---|
| 1 | Global revocation of the last admin refused | `P7AR-PD082-ROLES-UI-REFUSED-01`; `P7AR-REV082-GLOBAL-IMPACT-01` (updated) |
| 2 | Multi-company refusal | `P7AR-PD082-ROLES-UI-REFUSED-01` (G1, G2, H, K named) |
| 3 | Safe revocation allowed | `P7AR-PD082-SAFE-REVOCATION-01`; A7-17 (retry once safe); A7-18 |
| 4 | Safe revocation effective, not restored | `P7AR-PD082-SAFE-REVOCATION-01`; A7-17 (report + seed do not restore) |
| 5 | Existing deficiency reported, not remediated | `P7AR-PD082-ROLES-UI-REFUSED-01`, `-SAFE-REVOCATION-01`; A7-17 |
| 6 | Prohibited change set fully rolled back | A7-17 (state hash: grants, history, audit; not marked applied) |
| 7 | Safe change set succeeds | A7-17 (retry), A7-18, A7-20 |
| 8 | Atomic change set evaluated on final state | A7-17 (every entry ran before the decision) |
| 9 | Concurrent global revocation vs deactivation | `P7AR-PD082-CONCURRENT-DEACTIVATION-01`; `-GLOBAL-FIRST-01`; A7-19 |
| 10 | … vs membership revocation | `P7AR-PD082-CONCURRENT-MEMBERSHIP-01` |
| 11 | … vs agency override | `P7AR-PD082-CONCURRENT-OVERRIDE-01`; A7-19 (override removal vs change set, both orders) |
| 12 | Concurrent change sets | A7-20 (serialized; identical second revocation STALE) |
| 13 | Actor revoked before the mutation boundary | `P7AR-PD082-REVOKED-ACTOR-01` |
| 14 | Audit failure rolls back | `P7AR-PD082-AUDIT-ROLLBACK-01`; A7-17 (change set) |
| 15 | Tenant-local protections still effective | `P7AR-PD082-TENANT-LOCAL-01`, `-GLOBAL-FIRST-01`; file 71 unchanged |
| 16 | Unauthorized caller gets no impact details | `P7AR-PD082-UNAUTHORIZED-01`; `-ROLES-UI-REFUSED-01` (`NO_LEAK`) |
| 17 | Membership overrides stay inactive | `P7AR-PD082-MEMBERSHIP-OVERRIDES-INACTIVE-01`; A7-17 |
| 18 | No automatic restore | `P7AR-PD082-SAFE-REVOCATION-01`; A7-17 |

**Additional tests:**
- `P7AR-PD082-AGENCY-REASSIGN-01` (new removal path);
- A7-21 (the guard is mandatory).

**`P7AR-REV082-GLOBAL-IMPACT-01`** now expects the refusal. The interim behaviour it first verified (revocation applied, impact audited) is **superseded**. Its evidence under `evidence/phase7a-rbac/rev-082/` stays as a historical record.

## 9. Negative controls (A10)

Each control is run on a disposable copy. A 500 or a timeout is not counted as a catch.

| NC | Mutation | Must fail |
|---|---|---|
| NC-48 | Roles UI invariant removed (the guard call replaced by a plain apply) | `P7AR-PD082-ROLES-UI-REFUSED-01` |
| NC-49 | Change-set invariant removed (the guard bypassed in `permission-core.cjs`) | A7-17 |
| NC-50 | Coordination removed (the SHARED administration lock taken out of `lockTenantMembers`) | `P7AR-PD082-CONCURRENT-DEACTIVATION-01` |

Results: §10.

## 10. Results

**Exact final engineering HEAD:** `5864a0a` (code). Local, synthetic data only.

| Check | Result |
|---|---|
| Full gate (`release-gate.sh all`) | every step PASS (`94` §2.1) |
| Profile A | 837 PASS + 3 OBSERVED of 840 (12 `P7AR-PD082-*` PASS; `P7AR-REV082-GLOBAL-IMPACT-01` PASS with the refusal) |
| Profile B | 98/98 |
| A7 permission safety | 21/21 (A7-17 – A7-21 new) |
| Negative controls | NC-48, NC-49, NC-50 CAUGHT by assertion; NC-31 – NC-50 in one run: `94` §2.2 |
| GitHub Actions on `5864a0a` | success (push 47783206159; pull_request 47783215835) |

Evidence: `evidence/phase7a-rbac/pd-rev082-01/`.
