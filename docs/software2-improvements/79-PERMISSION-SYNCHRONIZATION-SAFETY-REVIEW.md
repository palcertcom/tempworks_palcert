# 79 — Permission Synchronization Safety Review (REV-078)

**Status:** review and proposal only. Nothing here was executed. No permission synchronization was run against any database other than the disposable local fixture. No production permission was read or changed.
**Date:** 2026-12-06.
**Finding:** REV-078 (independent review): `backend/prisma/sync-permissions.ts` deletes a system role's existing grants and then re-inserts the default set.
**Decision status:** the safe design in §4 is a **proposal**. Changing the synchronization behaviour, and any grant it would make, needs explicit approval (decision D-07, `08`). BD-07 itself remains approved and implemented. This review does not change it.

## 1. What the tool does today

`npm run db:sync-permissions` (`ts-node prisma/sync-permissions.ts`) is run by hand, typically after a release that adds permissions. Nothing in the repository calls it automatically:
- no container entrypoint calls it;
- no start-up path calls it;
- no CI step calls it.

The only automated caller is the disposable security fixture (`test/security/fixture/build.mjs`, step B7). `prisma/seed.ts` contains the same pattern (`rolePermission.deleteMany` followed by `createMany`, lines 232 – 245) for the same roles.

For each of the eight system roles (System Admin, HR Manager, Compliance Officer, Recruiter, Agency Manager, Agency User, Finance, Read Only), the tool does three things:

1. **Registers the permission definitions.** It upserts the 76 + 23 permission rows (`INSERT … ON CONFLICT (name) DO UPDATE`). This is safe and idempotent.
2. **Deletes the role's grants.** It runs `DELETE FROM role_permissions WHERE "roleId" = $1 AND NOT ("permissionId" = ANY(<explicit-only ids>))`. Every grant of the role is deleted except `finance:bulk-create`.
3. **Re-inserts the default set** from the code (`rolePermissionSets`, "all except explicit-only" for System Admin, every `:read` for Read Only).

Each statement runs on its own pooled connection, so it commits on its own: **there is no transaction**.

### Context that determines the impact

- **Roles are platform-wide.** `roles.name` is unique and there is no tenant column. A role's `role_permissions` therefore apply in **every tenant**: for example, the HR Manager role of tenant A and that of tenant B are the same row.
- **Who can change a role's grants.** Only a platform OPERATOR, through `PATCH /roles/:id` (`@PlatformOnly('OPERATOR')`, `roles:update`). Since Phase 7A E3 that update is one transaction.
- **Effective permissions** (`resolveEffectivePermissions`) are the role's `role_permissions`, plus agency permission overrides (`agency_permission_overrides`) for the home role. `membership_permission_overrides` exists in the schema, but effective-permission resolution does not read it.
- **Since BD-07** a route needs the role **and** the permission. A grant or a revocation on a role row now changes access directly; there is no role-name fallback any more.

## 2. Answers to the review questions

| Question | Answer | Evidence |
|---|---|---|
| Can it **restore previously revoked permissions**? | **Yes.** A revocation made through the Roles UI deletes a default grant, and the next sync re-inserts it. Example: a platform operator removes `logs:read` from HR Manager. The next sync gives it back to every HR Manager in every tenant, silently and without an audit entry. | step 3 re-inserts the code's default set, whatever the current state |
| Can it **remove customized role grants**? | **Yes.** Any grant on a system role that is not in the default set is deleted. Example: `documents:revert-verification` given to HR Manager, or `workflow:create` given to Recruiter. The only survivor is `finance:bulk-create` (`EXPLICIT_ONLY_PERMISSIONS`). The approvals of D-02 (`78`) would also be undone by the next sync if they were made only in the database. | step 2 deletes everything except the explicit-only ids |
| Does it **undermine BD-07**? | **Yes, operationally.** BD-07 (approval 1.4) requires that a revoked permission be effectively revoked. The sync re-grants it and leaves no trace. The code rule (role AND permission) stays intact, but its data is rewritten. | 1.4: "إلغاء الصلاحية يجب أن يكون مؤثرًا فعليًا" |
| Does it **affect tenant-specific authorization**? | **Indirectly, and in every tenant at once.** A sync changes the global role rows, so every tenant's holders of the role gain or lose permissions together. It does not touch agency permission overrides or membership roles (`membership_roles`). Two consequences follow: an agency override that denied a permission still denies it, and a tenant-specific role assignment still points to the same global role. A tenant cannot keep a different grant set for a system role, because the model has no such concept. | schema: `Role` without a tenant; `resolveEffectivePermissions` |
| Can it **leave partially synchronized role permissions** if it fails? | **Yes.** There is no transaction. (a) A failure between the DELETE and the INSERT of one role leaves that role with only its explicit-only grants: its holders lose access everywhere. This fails closed, but it is an outage. (b) A failure mid-loop leaves some roles synchronized and others not. (c) Concurrent requests during a run can observe a role with no grants: a transient denial. A second run converges, but it again overwrites customizations. | `pool.query` per statement |
| Other observations | (1) `prisma/seed.ts` has the same delete-and-replace behaviour and must follow the same design. (2) Read Only receives **every** `:read` permission, including `roles:read`, `users:read`, `logs:read`, `finance:read` and `settings:read`; this follows from the current design and is listed for the RBAC decision (`78` §2). (3) System Admin receives every permission except the explicit-only ones, so a newly added sensitive permission is granted to System Admin automatically unless it is listed as explicit-only. | code |

**Severity.** This is a release-relevant **operational** risk, not an exposure in the code under test. It turns into a security problem only when the tool is run against a database whose grants were deliberately changed. That is exactly the situation after D-02 is decided, and possibly already the case in production: the production grants are unknown (Phase 7B item 11, `74`). Until the tool is redesigned, the rule is: **never run `db:sync-permissions` or `prisma db seed` against an existing installation** (recorded in `76` G-O-09 and in `69` §6).

## 3. Phase 7A treatment

- **Not changed in Phase 7A.** The fix changes what the tool grants and preserves, which is an authorization-policy question (1.4: "documenting any existing exception requires a separate decision"; D-02 is pending). This document proposes the design; implementing it needs approval D-07.
- **Not run against anything but the disposable fixture.** The fixture runs it once, on a fresh database, before the deterministic security seed. There, the delete-and-replace behaviour is harmless and the result is the documented default.
- **Registered.** Pending decision D-07 (`08`); release blocker `76` §4.3; operator rule in `74` item 11 (read only; no sync).

## 4. Proposed safe design (for approval)

The operations are separated and each has its own guard. Nothing deletes a grant unless an explicit, reviewed change asks for it.

| Operation | When | What it may do | What it must never do |
|---|---|---|---|
| **P1 Fresh installation** | Empty database (`release-migrate install` + seed) | Create the permission rows and the system roles **with their approved default sets** (`78` final matrix, once approved) | Run against a database that already has role grants: refuse if `role_permissions` is non-empty for the role |
| **P2 Permission-definition registration** | Every release that adds permissions | Upsert permission **rows** only (name, module, action) | Grant or revoke anything. A new permission is held by **nobody** until P4 or P5 grants it, System Admin included. This also makes "all permissions for System Admin" an explicit, reviewed list instead of an implicit wildcard |
| **P3 Default-role initialization** | A system role row that does not exist yet (new role) | Create the role with its approved default set | Touch an existing role |
| **P4 Existing-role reconciliation** | On request, as a **report first** | **Dry-run** (default): compare each role's grants with the approved defaults and list missing defaults, extra grants and recorded revocations. **Apply** only with `--apply`, a named change set, `--release-sha` and a confirmation, in **one transaction** per run with an audit-log entry per change. It may **add** missing defaults only where no revocation is recorded | Delete an extra grant (a customization) or re-add a recorded revocation unless the change set names that exact (role, permission) |
| **P5 Explicitly authorized grant changes** | An approved decision (e.g. D-02 items) | A versioned change set (`prisma/release/permission-changes/<id>.json`: role, permission, grant/revoke, approval reference) applied by the same transactional tool, recorded in a `permission_change_log` | Run without an approval reference |
| **P6 Preservation of custom grants and revocations** | Always | Record every grant and revocation made through the Roles UI (`PATCH /roles/:id` writes an audit entry today; P6 adds a durable "revoked default" marker so P4 can tell a revocation from a missing default) | Infer intent from absence alone |

### Supporting rules

- **Transaction.** P1, P4 (apply) and P5 run in one transaction with `SET LOCAL lock_timeout`. A failure changes nothing. Only P2 is idempotent outside a transaction.
- **Local-only by default.** The same refusals as `release-migrate`: no `--local-only` on a non-loopback host, `NODE_ENV=production` refused unless an explicit release-authorization flag is passed. Production use is a separate authorization (Phase 7C or the release).
- **Evidence.** Every run writes a JSON report: before and after grant sets per role, the change set id and the operator. A dry-run report is the input for the product owner.
- **Seed.** `prisma/seed.ts` uses P1 and P3 only, never delete-and-replace.
- **Tests (to add with the change).** (a) A revocation survives a reconciliation. (b) A custom grant survives. (c) An injected failure mid-run leaves the role unchanged. (d) A new permission is not granted to System Admin by P2. (e) An apply without an approval reference is refused. (f) The dry-run changes nothing (catalog hash before and after).

### Data-model note (no change proposed now)

There is no tenant-specific grant set for a system role. If a tenant must ever hold a different permission set for "HR Manager", the supported way is a **tenant-specific custom role** assigned through `membership_roles`, not an edit of the global role. Whether tenant system administrators may create such roles is part of D-01 (`78` §5).

## 5. Decision requested (D-07)

Approve (or amend):
1. the separation P1 – P6;
2. that a new permission is granted to nobody automatically, System Admin included;
3. that reconciliation is a dry-run report by default and never removes customizations or re-adds revocations without a named, approved change set;
4. the transactional, audited, local-only-by-default execution.

Until D-07 is approved, `db:sync-permissions` and `prisma db seed` must not be run against any existing installation.

## Closure (Phase 7A-RBAC, 2026-12-06)

D-07 / REV-078 was approved and implemented: the operational runbook (P1 – P6, change sets, history, refusals) is `82`. The unsafe behaviours reviewed above are closed in code and guarded by the permission-safety tests (A7 1 – 16) and negative controls NC-45, NC-31, NC-32 and NC-42 (`84`).
