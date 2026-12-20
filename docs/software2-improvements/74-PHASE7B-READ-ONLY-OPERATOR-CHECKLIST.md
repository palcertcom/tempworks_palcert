# 74 — Phase 7B: Read-Only Operational Assessment — Operator Checklist

**Status:** PREPARED, NOT EXECUTED. Phase 7A did not inspect production. Production access needs a separate Phase 7B authorization, and that applies even to read-only access.
**Toolkit (2026-12-07):** the items are collected with the operator-side read-only toolkit `backend/scripts/operations/phase7b-readonly/` (`README.md`, `ITEM-MAP.md`; `89` §7), run from the product owner's own authorized computer. It was prepared and tested on synthetic data only; Phase 7B remains BLOCKED until it is run with authorized read-only access.
**Purpose:** establish, without changing anything, the facts that the release decisions depend on and that the implementer cannot know (`76`, operational blockers).

## 0A. Execution constraints of the 2026-12-07 authorization (P7B-READ-ONLY, `87` §2) — take precedence over this checklist

- **Read-only only, through already authorized restricted access.** No credential is created, guessed or substituted by a write-capable one. Without such access the item is BLOCKED (`89` records the execution: BLOCKED).
- **Item 3:** the catalog is compared with reviewed read-only catalog queries only; the local-only `release-migrate` tool is **never** run against production, and a restore is **not** a workaround.
- **Item 22:** restricted to **backup metadata and existing evidence** (date, schedule, size, type, integrity metadata, retention, confidentiality, completion status). Starting a backup, downloading, copying, extracting or restoring one, creating a restored database or validating on a restored copy is excluded (DEFERRED_BY_AUTHORIZATION).
- **Item 33:** draft change sets are **review documents only**; `permission-admin.mjs` (draft / apply / register) is local-only and is not run against production.
- **Item 36:** **DEFERRED_BY_AUTHORIZATION** in full (restored copy, migrations on it, starting the application on it).
- **Local-only tools are never executed against production:** `release-migrate` (all commands), `permission-admin.mjs` (all commands), `administration-impact.ts` (it simulates writes inside a rolled-back transaction: not a SELECT-only tool), seeds, backfills.
- **Production permission comparison stays read-only:** the P4 report in its READ ONLY transaction, or the reviewed SELECT queries of `89` §5. Where the rows below say "restored copy", that path needs a separate authorization.
- No application start, Prisma initialization, stress, exploit or penetration test against production. Bounded queries; no raised statement timeouts.

## 0. Rules for the operator

1. **Read only.**
   - Use a database role that has `SELECT` only. Run every statement inside `BEGIN READ ONLY; SET LOCAL statement_timeout = '30s'; … ROLLBACK;`.
   - Never run `release-migrate install|upgrade`, `prisma migrate`, `db push`, a seed, or any `scripts/saas/*` backfill.
   - Do not change ACLs, the CDN, permissions or settings.
2. **No secret values.** Report presence, length class or fingerprints only (e.g. "set, ≥ 32 chars, distinct from X"), never the value.
3. **Sanitized output.**
   - Report identifiers, counts and catalog facts.
   - No names, e-mail addresses, document contents or storage locators of confidential objects. Report object keys only as counts per class.
4. **Stop conditions.** Stop and report immediately if any of these happens:
   - a statement would need more than `SELECT`;
   - the tool refuses to run;
   - a secret value appears in output;
   - evidence shows a live cross-tenant exposure.
5. **Evidence.**
   - Each item produces one JSON or Markdown file named `7b-<item>.json`.
   - Record the tool version (git SHA of this branch) and the UTC time of the run.
   - Store the files under the approved Phase 7B evidence location, never in the repository unless sanitized.

## 1. Checklist

Every tool referenced below exists on the branch and is read-only. "Query" means a read-only catalog or data query to run inside the transaction above.

| # | Item | How (read-only) | Reported as | Feeds |
|---|---|---|---|---|
| 1 | Deployed application revision | image tag / digest of the running service; `GET /api/health` version field if exposed | SHA + digest | `76` G-OP-01 |
| 2 | PostgreSQL version | `SHOW server_version` | version | `69` |
| 3 | Actual schema catalog | `node backend/scripts/release/release-migrate.mjs status` is LOCAL-ONLY by design (it refuses non-loopback hosts). The read-only catalog export must therefore be run as a separately authorized variant, or through `scripts/release/lib/catalog.mjs` from an operator host against a **restored copy** of the latest backup (preferred). | catalog JSON + diff vs `expected-schema.json` | MIG-01 |
| 4 | Actual migration history | `SELECT migration_name, checksum, finished_at IS NOT NULL ok, rolled_back_at IS NOT NULL rb, applied_steps_count FROM "_prisma_migrations" ORDER BY started_at` | table | MIG-01 |
| 5 | Failed or incomplete migrations | the rows of item 4 with `finished_at IS NULL` or `rolled_back_at IS NOT NULL` | list | MIG-01 |
| 6 | Current migration checksums | item 4 `checksum` compared with `prisma/release/release-manifest.json` (13 historical) | match / mismatch per name | MIG-01; `release-migrate upgrade` refuses a mismatch |
| 7 | Database role capabilities | `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = current_user`; table privileges of the application role (`information_schema.role_table_grants`) | table | L-1 (the app needs no DDL any more; a role without DDL rights is now possible) |
| 8 | BD-02 authentication configuration | configuration assertions only: `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`; JWT, refresh-digest and `FINANCE_PREVIEW_SECRET` present and distinct (fingerprint comparison); storage driver | present / absent / distinct | BD-02 |
| 9 | BD-44 throttling and proxy topology | load-balancer / proxy chain description; `trust proxy` value; throttler store (in-memory vs shared); instance count | description | BD-44 |
| 10 | Legacy tenantless accounts and agencies | `node backend/scripts/security/legacy-unlinked-inventory.mjs --json` (one READ ONLY transaction; identifiers and counts only) | counts per class + ids | BD-45 |
| 11 | Current role grants and revocations | `SELECT r.name, p.name FROM role_permissions rp JOIN roles r … JOIN permissions p …`; agency and membership overrides (§4 item 27) | role × permission matrix, compared with the **final** matrix (`81`); superseded in detail by §4 items 23 – 26 (Phase 7A-RBAC). Since D-07, `db:sync-permissions` is the read-only P4 report (`82` §2) and is the preferred tool. | BD-07 / D-02 (`81`) |
| 12 | Required `finance:bulk-create` grants | which roles / users hold it today (item 11); list of the people who are expected to run bulk finance (product owner input) | list; **no grant is made** | P7-FINANCE-PERMISSION |
| 13 | Historical global payroll locks | `SELECT count(*) FROM attendance_locked_periods WHERE "tenantId" IS NULL` (and by month) | counts | pending global-lock decision |
| 14 | Historical tenant-stamp conflicts | the Phase 1.2 / 1.3 read-only reports (`28` §5, `30` §6): documents, workflow assignments and notes whose stamped tenant differs from their owner's | counts per table | BD-09 |
| 15 | Historical contract termination links | `employment_contracts` rows with a termination document equal to the contract document, or a link to a missing document | counts | TW-006 / NC-07 |
| 16 | Historical workflow notes | rows still in the legacy note columns that the unified profile notes (BD-32) did not take over | counts | Phase 4 note backfill |
| 17 | Stable document-type reconciliation | required-document references stored by name that do not resolve to exactly one `document_types` id (`60` F-1 report) | counts + ambiguous names | F-1 |
| 18 | Pending legacy digest deferrals | `SELECT count(*) FROM system_settings WHERE key = 'notifications.documentDigestDeferredUntil'` + its value validity | count / valid? | C3 (adopted once by the new release) |
| 19 | Confidential object classification | `scripts/saas/storage-asset-inventory.ts` in its report mode against the bucket listing (keys classified by the compiled storage policy; counts per class; **no keys of confidential objects printed**) | counts per class × ACL | SEC-16, RR-01 |
| 20 | Provider bucket policy | the bucket policy / CORS / public-access settings as configured at the provider (screenshots or exported JSON with account ids redacted) | policy summary | SEC-16 |
| 21 | CDN configuration | whether a CDN fronts the bucket; cache TTL; whether formerly public objects may still be cached | description | SEC-16 conversion + invalidation |
| 22 | Backup availability and restore compatibility | the newest full backup: date, size, checksum, location (private?); a restore into an **isolated** scratch database followed by `release-migrate verify` (read-only) | facts + readiness result | `70`, `69` |

## 1A. Phase 7A-RBAC additions (§13 of the 2026-12-06 authorization; `80` – `86`)

These items are added by Phase 7A-RBAC. They are prepared, not executed: Phase 7A-RBAC did not inspect production. The §0 rules apply to every item. **No item grants, revokes, registers, synchronizes or resets anything.** In particular:

- there is no production mode in `scripts/permissions/permission-admin.mjs` (it refuses non-loopback hosts, `NODE_ENV=production` and non-disposable database names; `82` §3), and none is to be added for 7B;
- `npm run db:sync-permissions` is the read-only P4 reconciliation report (a `READ ONLY` transaction; every "apply" argument is refused). It is the only permission tool on this checklist, and it is to be run against a **restored copy** of the latest backup (preferred) or with the read-only role of §0;
- no blanket permission-reset command exists or is to be prepared. Every difference found is resolved, if at all, by a reviewed, checksummed, separately authorized change set (`82` §3) in a later phase.

| # | Item | How (read-only) | Reported as | Feeds |
|---|---|---|---|---|
| 23 | Real current role grants | P4 report (`db:sync-permissions -- --out=7b-23.json`): per catalog role, current grants vs the approved defaults of `permission-catalog.json` (the final matrix, `81` §2), with the grant fingerprint | role × permission matrix + fingerprint per role | D-02, D-07 |
| 24 | Existing custom grants | P4 "extra grants": recorded custom grants (latest D-07 history row = `GRANT`) vs grants of **unknown origin** (no history row; every grant made before the D-07 migration) | list per role, split recorded / unknown | D-07 (custom grants are preserved; never removed automatically) |
| 25 | Existing revocations | P4 "missing defaults": recorded revocations (latest history row = `REVOKE`, with source and change set) vs missing defaults with **unknown history** | list per role, split recorded / unknown | D-07 (a missing default is never re-granted automatically) |
| 26 | Unknown historical grant intent | items 24 and 25 entries without history, plus custom (non-catalog) roles and their holders; for each, the business owner states the intent (keep / change / no decision) | decision worksheet; **no decision is inferred from the data** | change-set proposals (item 33) |
| 27 | Existing membership and agency overrides | counts and (role, permission) pairs of `agency_permission_overrides`, `agency_user_permissions` and `membership_permission_overrides` (the latter is **inactive**: REV-080, `85` §5) | counts + pairs, no names | REV-080 precedence decision (pending); BD-07 |
| 28 | Tenantless accounts | `node backend/scripts/security/legacy-unlinked-inventory.mjs --json` (item 10) | counts per class + ids | BD-45 (pending); D-03 (`83` §3.5: no historical account is assigned automatically) |
| 29 | Current active administrators per tenant | per tenant: ACTIVE, non-deleted users authorized for the tenant whose effective role there is System Admin **and** who hold `tenants:manage-members` (the reviewed definition, `83` §2.5). Before the R-04 / D-01 change set is applied, existing System Admin roles do not hold `tenants:manage-members` (it is new and granted to nobody on an existing installation, `81` §9), so the count is expected to be 0 for every tenant — report it as found | count per tenant (tenant id only); tenants with 0 or 1 listed | D-01 change set; the `/users/:id` residual of `83` §2.6 |
| 30 | Required explicit `finance:bulk-create` grants | current holders (item 23) + the people the business expects to run bulk finance (product owner input) | list; **no grant is made** | P7-FINANCE-PERMISSION; explicit-only (`81` §2) |
| 31 | Required explicit `attendance:lock` grants | current holders + the people expected to lock/unlock payroll periods. Before a change set, nobody holds it on an existing installation, so payroll locking fails closed after the upgrade (`81` §9) | list; **no grant is made** | R-02; explicit-only |
| 32 | Required explicit restore and membership-management grants | holders of `recycle-bin:restore` and `tenants:manage-members` (both new, granted to nobody on an existing installation; `81` §9) and of `company-profiles:*`; who must hold them after the upgrade | list | R-05, D-01, R-04 change sets |
| 33 | Proposed production permission change sets | from items 23 – 32, a **draft** list of entries (`GRANT`/`REVOKE`, role, permission, expected previous state, approval reference), written as a document. `permission-admin.mjs draft` is local-only and is **not** run against production; the draft can be produced against the restored copy of item 22 | proposal document for separate approval | a later authorized change-set application |
| 34 | D-07 migration status | item 4 rows for `saas_p7a_rbac_1_role_permission_history` (expected: absent before the upgrade); whether a `role_permission_changes` table exists | present / absent; checksum if present | release migration 14 (`69`, `82` §4) |
| 35 | Actual production migration history | items 4 – 6, compared with the 14-entry release manifest | table + match per name | MIG-01; `release-migrate upgrade` |
| 36 | Authorization compatibility before and after cutover | on the restored copy only: (a) run the P4 report before the upgrade; (b) apply the release migrations to the **copy** (local, `release-migrate upgrade`); (c) start the new image against the copy; (d) run the P4 report again and the impact inventory (`scripts/security/permission-impact-inventory.mjs`). Pass: grant fingerprints identical before and after; every route-level change listed in the impact inventory with its approval; every pair the new release refuses to a role that used to have it (e.g. restore, payroll lock, membership administration, company profiles) listed as "fails closed until change set" | before/after fingerprints; list of fail-closed pairs | the cutover change-set plan; Phase 7C R2 / R16 |

## 2. Expected outputs → decisions

| Output | Decision it enables |
|---|---|
| Items 3 – 6 | whether production is on a supported base for `release-migrate upgrade`; or which history repair needs its own authorization |
| Items 8, 9 | closing BD-02 and BD-44 |
| Items 10 – 12 | BD-45 case-by-case decisions; the explicit bulk-finance grants to authorize |
| Items 13 – 18 | the backfill and reconciliation plan (BD-09, notes, document types, contract links) |
| Items 19 – 22 | the SEC-16 conversion plan, the CDN invalidation and DR readiness |
| Items 23 – 36 | the reviewed difference analysis per role; the explicit grants and change sets to authorize; whether the D-07 migration is pending; the cutover compatibility plan (which functions fail closed until a change set is applied) |

## 3. Authorization proposal (to be granted separately)

- **Phase 7B — read-only operational assessment.** Execute this checklist with a read-only database role, read-only provider and CDN console access and no secret values. Deliver sanitized evidence. No change of any kind.
- It does **not** cover migrations, backfills, grants, ACL or CDN changes, deployment, or staging provisioning. Those belong to Phase 7C and later authorizations (`75`).
- Phase 7A-RBAC adds items 23 – 36 (§1A). They do not widen the read-only scope: no permission tool runs in a writing mode, no change set is applied, no historical account is assigned to a tenant. Item 36 runs on a restored **copy** only, and only if the 7B authorization names the copy and its isolated location.
