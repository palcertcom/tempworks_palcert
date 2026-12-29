# 82 — Safe Permission Management (D-07 / REV-078, Package A)

**Status:** implemented and tested locally (Phase 7A-RBAC Package A). Runs only on synthetic local databases. No production permission was read, synchronized or changed.
**Approval:** 1.1 D-07 (doc 80). The approval allows minimal additive schema for grant and revocation history, for local use.
**Replaces:** the delete-and-reinsert behaviour reviewed in doc 79.

## 1. Inventory: every path that registers, grants, revokes, resets or initializes permissions (A1)

| # | Path | Before | Now |
|---|---|---|---|
| 1 | `prisma/sync-permissions.ts` (`npm run db:sync-permissions`) | Registered definitions. Then, per system role, deleted every grant except `finance:bulk-create` and re-inserted the code default. Not in a transaction. | **Read-only P4 report** in a `READ ONLY` transaction. It does not register definitions. It refuses `--apply`, `--force`, `--sync`, `--reset`, `--write` and `--yes` (exit 3). |
| 2 | `prisma/seed.ts` (`npm run seed`; also the fixture's B6 step and legacy-harness step 3) | Upserted definitions. Then, per role, `deleteMany` + `createMany`. System Admin got "every permission"; Read Only got "every `:read`". | **P2 + P1** on an empty installation. **P2 + P3** otherwise: it creates absent catalog roles only, and existing roles and grants are untouched. |
| 3 | `prisma/seed.js` (legacy JavaScript seed) | `DELETE FROM role_permissions WHERE "roleId"=$1`, then re-inserted, plus users and sample rows | **Retired:** refuses, exit 3 |
| 4 | `prisma/seed-admin.ts` | Created System Admin with 59 permissions | **Retired:** refuses, exit 3 |
| 5 | `prisma/add-logs-permission.ts` | Granted `logs:read` to **every** role, custom and agency roles included | **Retired:** refuses, exit 3 |
| 6 | `scripts/saas/grant-agency-manager-attendance.ts` | Direct INSERT of the attendance grants for Agency Manager | **Retired:** refuses, exit 3. Use an approved change set. |
| 7 | `POST /roles` (`RolesService.create`, platform OPERATOR) | Role and grants created; audit written **after** the commit | One transaction: shared advisory lock, grants, a `ROLE_CREATE` history row per grant, audit **inside** the transaction. Unknown permission ids are refused. |
| 8 | `PATCH /roles/:id` (`RolesService.update`) | Since Phase 7A E3, one transaction, but it **deleted all** grants and re-created them. Audit written after the commit. | **Difference only** (grant what is new, revoke what was removed), under the shared lock and `SELECT … FOR UPDATE` on the role. `ROLES_UI` history rows. Audit inside the transaction, carrying `granted`/`revoked`. An audit failure rolls the change back. |
| 9 | Recycle-bin hard delete of a role (`hard-delete.service.ts`; non-system roles only) | `rolePermission.deleteMany` with no record | Same transaction: shared lock and `ROLE_HARD_DELETE` revocation rows |
| 10 | Platform database cleanup (`database-cleanup.service.ts`) | `rolePermission.deleteMany` for non-preserved roles | History rows and removal in one transaction, under the shared lock |
| 11 | `scripts/seed/modules/02-roles.ts` (`prisma db seed`, dummy data) | Upserts role **rows** by name. Never touches grants. | Unchanged. It grants nothing; a role it creates has no grants. |
| 12 | Security fixture (`test/security/fixture/build.mjs`) | B6 seed (delete/reinsert), then B7 sync (delete/reinsert) | B6 runs `seed.ts` (P1 on its empty installation). B7 runs the read-only report, kept as evidence. The fixture's own synthetic test roles and grants (`seed-security.mjs`, Profile A) are deliberate test conditions written directly. Reconciliation correctly reports them as unknown origin. |
| 13 | Tests that grant or revoke as a fixture step (`08-coverage-gaps`, `52-phase6-bulk-finance`, browser `phase6/phase7a-acceptance`) | Direct SQL on the disposable fixture | Unchanged: test conditions on disposable databases. They never run elsewhere. |
| 14 | Agency permission overrides (`agencies:manage-permissions`) | A per-agency allow/deny list. It is not a role grant. | Unchanged. Out of D-07 scope; documented in doc 85. |
| 15 | Membership roles (`membership_roles`) | Assign a global role in a tenant. They do not change role grants. | Unchanged |
| 16 | `membership_permission_overrides` | Stored, **not applied** to effective permissions | Unchanged. Not activated, not backfilled (REV-080, doc 85). |

Effective-permission resolution (`src/auth/tenant-authority.ts`) is unchanged. It reads `role_permissions` and agency overrides only. It never reads the new history table.

## 2. The supported operations (A2)

**Prohibition.** Destructive synchronization against an existing installation is prohibited. That covers deleting a role's grants and re-inserting defaults, re-granting a revoked permission, removing a custom grant, or "resetting" roles to the catalog. No command for it exists on this branch. Every former writer refuses (A7-15), and none may be added. An existing installation changes only through a reviewed, checksummed, separately authorized change set (§3). Releasing new code changes only permission **definitions** (P2), never grants.

All operations live in **`backend/prisma/permissions/permission-core.cjs`**. Each takes one PostgreSQL connection, so the transaction and the lock share one session.

The approved defaults live in **`backend/prisma/permissions/permission-catalog.json`**. This is a machine-readable catalog of permission definitions, explicit-only permissions, and an **explicit list** per role. It has no wildcard: "System Admin" and "Read Only" hold exactly the permissions their lists name.

Package A's catalog (`matrix: PRE_RBAC_DEFAULTS`) is the pre-existing fixture result written out explicitly. In it, Agency Manager has no attendance permissions, as `sync-permissions.ts` set it. The final matrix (doc 81) is Package D.

| Op | Function | Guard | Writes |
|---|---|---|---|
| **P1** fresh install | `freshInstall` | Refuses (`FRESH_INSTALL_REFUSED`) if any role, any grant or any history row exists. Takes the shared lock. | Definitions; catalog roles with exactly their lists; one `FRESH_INSTALL` history row per grant; one `PERMISSIONS_FRESH_INSTALL` audit row. All in one transaction. |
| **P2** definition registration | `registerDefinitions` | Asserts the grant set is identical before and after (`INVARIANT_GRANTS_CHANGED`) | Permission rows only. A new permission is held by **nobody**, System Admin and Read Only included. Existing rows are never modified; a differing module or action is reported. |
| **P3** new-role init | `initNewRoles` | A role that exists by name, even soft-deleted, is reported as `untouched` | Absent catalog roles with their lists, `ROLE_INIT` history, audit |
| **P4** reconciliation | `reconcile` | `BEGIN … REPEATABLE READ READ ONLY` | Nothing |
| **P5** change set | `draftChangeSet` (read-only) and `applyChangeSet` | See §3 | Listed grants and revokes, `CHANGE_SET` history, one audit row. One transaction. |
| **P6** preservation | All of the above, plus RolesService and the hard-delete paths | Every supported change writes history. Reconciliation never grants or revokes. | — |

### P4 report contents

Per catalog role:
- current grants and approved defaults;
- **missing defaults**, split into those with a recorded revocation (latest history row is `REVOKE`, with its source and change set) and those with **unknown history**;
- **extra grants**, split into recorded custom grants (latest history row is `GRANT`) and grants of **unknown origin**;
- explicit-only permissions held;
- holders (users and membership roles);
- candidate entries, each marked `requiresApproval: true`;
- a grant fingerprint.

The report also lists custom (non-catalog) roles, which it never changes, and definitions that are not registered or lie outside the catalog. It states `proposedChanges: NONE_AUTOMATIC`. A missing default, with or without history, is **never** treated as authorization to grant it.

## 3. Change sets (P5) and the local-only tool

```
node scripts/permissions/permission-admin.mjs draft --url=<loopback url> --local-only \
     --id=<id> --approval-ref=<decision ref> --release-sha=<HEAD> \
     --entry=REVOKE:HR\ Manager:logs:read --entry=GRANT:Recruiter:workflow:create --out=cs.json
node scripts/permissions/permission-admin.mjs apply --url=<loopback url> --local-only \
     --change-set=cs.json --checksum=<reviewed sha256> --release-sha=<HEAD>
```

A change set (`kind: tempworks-permission-change-set`, version 1) contains:
- `id` and `approvalRef`;
- `releaseSha`;
- `target`: `database`, `databaseOid`, `roleIds`, and `grantFingerprint`, the sha256 of the affected roles' grants when the set was drafted;
- `entries`: role `{id, name}`, `permission`, `operation`, `expectedPrevious`, `target`;
- `checksum`: sha256 of the canonical JSON.

`apply` runs as **one transaction**:
1. `SET LOCAL lock_timeout`, then `pg_advisory_xact_lock(hashtextextended('tempworks:role-permissions', 0))`. RolesService and the hard-delete paths take the same lock.
2. Check the target database name and oid (`TARGET_MISMATCH`).
3. Refuse a change set already applied (`CHANGE_SET_ALREADY_APPLIED`).
4. Lock the affected roles `FOR UPDATE`. Check their identity (id and name, not deleted) and fingerprint (`STALE_CHANGE_SET`).
5. Check each entry's expected previous state (`STALE_CHANGE_SET`).
6. Apply each INSERT or DELETE.
7. Write the history rows and one `PERMISSIONS_CHANGE_SET_APPLIED` audit row.

Any failure rolls back everything, an audit-write failure included. The checksum must match the reviewer-confirmed `--checksum` (`CHANGE_SET_CHECKSUM_MISMATCH`), and `--release-sha` must equal the checked-out HEAD, with the catalog and core files unmodified.

**Guards (every command):**
- `--local-only` is required;
- `NODE_ENV` must not be `production`;
- the host must be loopback;
- the database name must be disposable: `p<N>_val_*` or `tw_local_*`, or exactly `--allow-db=<name>` without "prod";
- the connected server itself must be loopback.

**Worked example (evidence, synthetic):** `evidence/phase7a-rbac/package-a/change-set-examples/`, produced by `change-set-examples.mjs` in the same directory on a throwaway cluster. It contains:
- a P1 fresh install;
- a recorded customization (`02` – `03`: a custom grant to Recruiter and a revocation from HR, via a change set);
- two changes made outside every supported path (unknown history);
- the read-only P4 report showing all four classes (`04`);
- a drafted and applied proposal (`05` – `06`);
- the report afterwards (`07`);
- a replay refused `CHANGE_SET_ALREADY_APPLIED` and a set made stale by a concurrent change refused `STALE_CHANGE_SET` (`08`).

**There is no production mode and no override flag.** An approval reference is recorded, never trusted as authorization. Applying anything to production needs a separate authorization (Phase 7B/7C).

## 4. History table (A3) — release migration 14

`saas_p7a_rbac_1_role_permission_history` creates one table, `role_permission_changes`:
- columns: role id and name; permission id and name; `operation` GRANT|REVOKE; `previousState`/`newState`; `source` (FRESH_INSTALL, ROLE_INIT, ROLE_CREATE, ROLES_UI, CHANGE_SET, ROLE_HARD_DELETE); actor; approval ref; change-set id and checksum; release SHA; `scope` (always `GLOBAL_ROLE`); timestamp;
- a CHECK enforcing state consistency, the allowed sources and scope, and, for `CHANGE_SET`, the presence of approval, id, checksum and SHA;
- two indexes;
- **no foreign keys**, so history outlives a hard-deleted role or permission.

It is not a tenant grant model, never read by effective-permission resolution, and does not touch `membership_permission_overrides`.

**No history is invented.** Grants that exist before the migration have no row, and reconciliation reports them as unknown origin. An absence with no row is unknown history. An empty history never authorizes restoring defaults.

**Migration safety (A6):**
- It is additive and idempotent, runs in one transaction and verifies its own objects.
- Its manifest entry carries a read-only preflight (dependencies, shape of a partial table, rows against the CHECK) and `touches` the role tables: their rows must be unchanged.
- The expected catalog was captured (`scripts/saas/migrate/expected/…json`, `expected-schema.json`). It is appended as release migration 14, so all 13 earlier checksums are unchanged.
- It has a Prisma model (`RolePermissionChange`).
- Start-up runs no DDL.
- Recovery is roll-forward: re-run after a failure.
- `validate-migration-paths.mjs` now captures a new migration's catalog and checks counts from the manifest. On the Phase 6 schema, E5 expects the consolidation and this migration to be pending.
- The guarded executor's touched-row digest now handles a table without an `id` column (`role_permissions`).

## 5. Acceptance tests (A7)

File: `backend/scripts/permissions/tests/permission-safety.test.mjs`. It runs on a throwaway cluster, with the schema installed through `release-migrate install`. The Roles UI path is exercised through the **real** `RolesService` via ts-node, against the same database. In CI it is part of gate step 11 (`migrations`).

| A7 | Test | Result |
|---|---|---|
| 1 | Registration grants nothing (grant-set hash unchanged, idempotent) | PASS |
| 2 | A new permission is not granted to System Admin | PASS |
| 3 | A new `:read` permission is not granted to Read Only | PASS |
| 4 | A recorded custom grant survives the report, the `db:sync-permissions` report and `seed.ts` | PASS |
| 5 | A recorded revocation survives the same | PASS |
| 6 | An absence of unknown history is reported (`unknownHistory`) and not restored | PASS |
| 7 | The report changes nothing: hash of grants, definitions, roles, history and audit | PASS |
| 8 | Apply without a change set, without a checksum, with an empty approval ref, tampered, or with a wrong release SHA is refused, and nothing changes | PASS |
| 9 | Stale fingerprint, a change on another database, a replay, or an expected-previous mismatch is refused | PASS |
| 10 | Injected failure after entry 2 of 3 leaves no partial change; the same set then applies cleanly | PASS |
| 11 | A real PostgreSQL error on the audit INSERT (23502) rolls back the grant change | PASS |
| 12 | Real RolesService `update` races a change set and three more UI edits. A concurrent reader never sees an empty role. The change set is either applied first or refused as stale. History replays exactly to the final grants. One audit row per UI update. A UI audit failure rolls back. | PASS |
| 13 | Fresh install creates exactly the catalog lists, with history and one audit row. Explicit-only and legacy baseline definitions are held by nobody. | PASS |
| 14 | Fresh install refuses an installation with grants, and one with only a role row | PASS |
| 15 | `sync --apply/--force`, `seed.js`, `seed-admin.ts`, `add-logs-permission.ts` and `grant-agency-manager-attendance.ts` exit 3 and change nothing. The report and `seed.ts` keep established grants. | PASS |
| 16 | Every command is refused without `--local-only`, under `NODE_ENV=production`, on a non-loopback host, on a production-like or undeclared database name, or with a missing or wrong release SHA. The test-only git bypass is ignored outside `NODE_ENV=test`. The CLI behaves the same end to end. | PASS |
| — | P3 creates the absent role only and leaves existing grants alone | PASS |
| — | The history CHECK rejects inconsistent rows and any non-global scope | PASS |
| NC | **Negative control:** the pre-D-07 `sync-permissions.ts` (git `9779e19`), run on the same state, **restores** the recorded revocation and **removes** the custom grant without history. This shows the checks detect the old behaviour. | PASS (the control reproduces the defect) |

Result: **14/14**. Evidence: `evidence/phase7a-rbac/package-a/a7-permission-safety.log.txt`.

**Correction (Package B review):** the "Package A regression gate" run below used a `dist` built **before** the Package A source changes (the runner does not rebuild). It is kept as history but does not verify Package A. Package A is verified by the later runs on a rebuilt `dist`: B3 (773 tests, 769 PASS) and B4 (791 tests, 787 PASS). In both, every Package A–dependent test passes (fixture P1 fresh install, P4 read-only report, the A7 permission-safety tests 14/14). The one failure in each run is unrelated to Package A (doc 85 §8, doc 83 §4). The final gate on the final head is in Package E (doc 86).

**Package A regression gate (stale `dist`; history only):** fresh fixture, qualified. B6 now runs the P1 fresh install (`Permission definitions: 95 registered, 1 already present`; `Fresh installation (P1, PRE_RBAC_DEFAULTS)`). B7 is the read-only P4 report. Result: 740 declared / 740 executed; **737 PASS**; 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; 3 OBSERVED (the BD-09 probes, permitted to remain OBSERVED). Live self-tests 14/14. Runner exit 0. Evidence: `evidence/phase7a-rbac/package-a/security-suite/` and `fixture/`.

## 6. Observations recorded, not changed

- The baseline reference data registers six `applicants:*` definitions: `bulk_status`, `convert_lead`, `export`, `manage_financial`, `reassign_agency` and `view_financial`. Only `applicants:export` is in the catalog. The other five are used by no code. The old wildcard gave them to System Admin; the explicit catalog does not. Reconciliation lists them under `definitions.outsideCatalog`. They are not deleted.
- `seed.ts` and `sync-permissions.ts` disagreed on Agency Manager: the seed added the attendance permissions, the sync removed them. The fixture result was the sync's. Package A's catalog records that result. Package D decides the final set.
- Production grants are unknown (Phase 7B item 11). Running the read-only report against production is a Phase 7B/7C action under its own authorization.
