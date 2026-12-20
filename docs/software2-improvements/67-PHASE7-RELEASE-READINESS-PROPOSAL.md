# 67 — Phase 7 Release-Readiness Proposal (proposal only)

| Field | Value |
|---|---|
| Status | **PROPOSAL ONLY. This document does not authorize Phase 7 or any part of it.** |
| Requested by | Phase 6 authorization, §15 "Phase 7 Preparation and Operational Release Blockers" (sections A – I) |
| Repository state read | Branch `claude/tempworks-software2-improvements` (draft PR #1, unmerged, not deployed), HEAD `b69695f`, plus the uncommitted Phase 6 completion work in the working tree |
| Executed for this document | Nothing against any database, bucket, CDN, host or production system. Only read-only repository reading (`git log`, file reading, `grep`) and one offline `npm ls` of installed versions (§3.3) |
| Related | `04` §7 (release criteria), `10` §6 and `15` (migration findings), `11` (dependencies), `18` (auth deployment), `24` / `26` (storage), `36` (release gate), `37` (readiness), `44` / `47` (SEC-35), `52` (Phase 4 migrations), `57` (Phase 5 migrations), `60` / `66` (Phase 6), `08` (decision register) |

> **This is not authorization to begin Phase 7.** Phase 7 requires an independent review of this proposal and an explicit, written authorization by the product owner. Every step below is *proposed*. None of them has been executed: no migration, preflight, backfill, reconciliation, permission synchronization, dependency upgrade, storage or ACL change, staging provisioning, deployment or production connection was made while preparing it. A step that reads production data or configuration needs its own authorization even when the step itself is read-only.

Roles used below: **product owner** (decides and authorizes), **independent reviewer** (reviews proposals and evidence), **operator** (the only role with production or provider access), **engineering** (code, tests, tooling on the branch), **security reviewer** (signs the security gates in §10), **customer acceptance representative** (final acceptance in §9). No step is assigned to a named person.

Markers: **UNKNOWN** means the fact is not recorded in the repository; the line names the read-only step that would establish it. Script paths such as `scripts/saas/…`, `scripts/dr/…` and `test/security/…` are relative to `backend/`.

---

## 1. Summary

| § | Area (authorization §15) | State on the branch | What Phase 7 must establish before release |
|---|---|---|---|
| 2 | A. Historical migration chain | `prisma migrate deploy` cannot build an empty database (MIG-01); recorded since Phase 1.0, never repaired | A product-owner decision on the repair strategy; fresh-install and upgrade-path tests that pass |
| 3 | B. Dependencies | Lockfiles unchanged since the imported snapshot; recorded findings root 12 (runtime 3), backend 60 (runtime 43) | Current re-triage; BD-14 approval; a regression-gated upgrade |
| 4 | C. Authorization decisions | BD-07, BD-08, BD-45 and the historical global-lock remainder of BD-41 are pending | Kept pending here; their release impact is stated |
| 5 | D. Production configuration | BD-02 and BD-44 unverified | A read-only, value-free confirmation by the operator |
| 6 | E. Historical data (BD-09) | No production row has been read or changed | Read-only reports on a production copy; a reviewed remediation decision per class |
| 7 | F. Private storage (SEC-16) | Code side done; historical objects still `public-read`; no provider-bucket verification | Provider verification, inventory, conversion, CDN invalidation, retrieval and backup checks |
| 8 | G. Migration inventory | Twelve migrations validated locally only | Preflight, ordered application with history reconciliation, verified recovery |
| 9 | H. Staging validation | No staging environment exists for this work | A full release rehearsal in an isolated environment |
| 10 | I. Go / no-go | `04` §7 and `36` define the security gates | The objective gate list in §10, with non-waivable gates |

---

## 2. A — Historical migration chain

### 2.1 MIG-01: root cause

- **Finding** (`10` §6, `15` §1): `prisma migrate deploy` on an empty database fails at the first folder migration, `profile_notes`, with `P3018` / `42P01 relation "users" does not exist`. Zero migrations are applied.
- **Root cause** (from the migration files and `03` §2d):
  1. The folder migrations under `backend/prisma/migrations/<name>/migration.sql` are **incremental patches on top of a base schema that no folder migration creates**. `profile_notes/migration.sql` declares foreign keys to `"users"("id")` (lines 48 and 50), but no folder migration creates `users`.
  2. The base schema exists only through three other mechanisms that live outside Prisma's migration history: `prisma db push` from `schema.prisma`; 28 loose `.sql` files in `backend/prisma/migrations/` run by `prisma/run-all-migrations.ts`; and boot-time DDL (`main.ts` `runStartupMigrations()` and `healAdditiveDrift()`, which applied 120 / 120 statements on a fresh database, FIX-03).
  3. Existing environments were **baselined** with `prisma migrate resolve --applied <folder>` (`03` §2d; `backend/scripts/ci/image-checks.sh`). There is no `migration_lock.toml` and no baseline migration.
- **Consequence:** the production start command alone cannot build a fresh environment. Fresh installs and the DR drill (`scripts/dr/drill/drill.sh`) depend on the recipe `db push` → hand-written SQL → `migrate resolve --applied` → `migrate deploy`.

### 2.2 The existing failed fresh-database migration (evidence)

| Where recorded | Result |
|---|---|
| Phase 1.0 fixture, Mode A (`10` §6, `15` §1, `PROGRESS.md` 2026-12-04) | `[EXIT 1]`, blocked at `profile_notes` |
| SEC-35 validation K1 (`47` §5) | Recorded, not a gate; same failure |
| Phase 4 validation K1 (`52` §6) | Same failure, `P3018` |
| Phase 5 (`57` §5), release gate (`36` §9, §10) | Same failure; "not repaired" |
| Phase 6 working-session security-suite log (`suite-final.log`, not committed to the repository) | `Mode A … [EXIT 1] A: prisma migrate deploy on an empty database → migrate deploy exit 1; blocking migration: profile_notes`. Mode B (the recipe) built the fixture with all 25 folder migrations, including the twelve pending ones (§8), and reported `Fixture status: qualified` |

### 2.3 Other known migration-chain limitations

| ID | Limitation | Source | Release relevance |
|---|---|---|---|
| MIG-02 | `saas_phase249_attendance_locked_period_tenant` is not idempotent against a `db push` base; the partial NULL-tenant unique index may be missing. Whether production has it is **UNKNOWN** | `10` §6, `15` §3 | The SEC-35 preflight lists the current indexes (`47` §1); SEC-35 replaces the old uniques |
| FIX-01 | Boot DDL for `finance_transaction_types` fails on a fresh database (`updatedAt` NOT NULL); default finance types may be missing on fresh installs. Still present in the Phase 6 fixture log (`qualification B5:finance_transaction_types`) | `10` §6, `15` §3 | Bulk finance (TW-026) uses the existing transaction types (`66` BD-39) |
| FIX-02 | `schema.prisma` differs from the production-shaped schema: +615 / −10 lines in Phase 1.0 (`10` §6; `15` records +616 / −10); +697 / −25 lines in the Phase 6 working-session log | `10`, `15`, log | `prisma migrate diff` is not a trustworthy drift signal |
| FIX-03 | Part of the schema exists only through boot DDL and `healAdditiveDrift` | `10` §6 | A migration-only install is incomplete |
| MRB-07 | 28 hand-written SQL files are outside `_prisma_migrations` | `15` §4 | History does not describe the full schema |
| L-1 | `backend/docker-entrypoint.sh` runs `prisma migrate deploy` on **every container start** unless `SKIP_MIGRATIONS=1` | entrypoint, `03` §2d | Deploying the release image would apply all twelve pending migrations automatically, without their mandatory preflights (§8.4) |
| L-2 | The guarded executor (`scripts/saas/migrate/guarded-executor.mjs`) is **local only**: it refuses `NODE_ENV=production`, non-loopback hosts and non-disposable database names. The Phase 4 preflight and the document-type reconciliation also refuse non-loopback hosts | executor header, `phase4-preflight.mjs:240`, `reconcile.mjs` | No production-capable application tool exists. `57` §7 step 3 ("apply … with the guarded executor") cannot be followed against production as written |
| L-3 | `notification_email_outbox` and `notification_preferences.preferences` are still created by boot DDL; TW-021 uses `CREATE TABLE IF NOT EXISTS` for the outbox | `57` §5 | Recovery of TW-021 never drops the outbox |
| L-4 | Production `_prisma_migrations` content (which folders are recorded, checksums, failed or rolled-back rows) is **UNKNOWN** | — | Establish read-only on a production copy (§2.5 step 1) |

### 2.4 Proposed repair strategy (not executed)

Two options for the product owner:

- **Option 1 — keep the recipe** as the only supported fresh-install path (the current handling, `10` §6). No change to history. MIG-01 stays a documented limitation; every fresh install and DR rehearsal must use the recipe.
- **Option 2 — baseline migration (recommended; MRB-01).** Ordered steps, each a separate reviewable change:
  1. **MRB-05, read-only catalogue comparison** (operator): `pg_dump --schema-only` of a production copy (no data), or the SELECT-only postconditions of `test/security/fixture/postconditions.mjs`, compared with the Mode B catalogue. Output: a written difference list.
  2. **MRB-01, baseline** (engineering): one new folder migration generated from the reconciled production-shaped schema, named so that it sorts **before** `profile_notes`. Existing environments record it with `prisma migrate resolve --applied` (no DDL runs on them). **No applied migration file is edited**: the executor refuses a changed checksum (`MIGRATION_REWRITTEN`), and Prisma would report it.
  3. **MRB-02** (engineering): a new forward migration for the MIG-02 partial index, if step 1 shows it missing anywhere and if SEC-35 does not already supersede it.
  4. **MRB-06 / MRB-07** (engineering): move boot DDL, `healAdditiveDrift` statements and the 28 loose SQL files into tracked migrations; the heal step stays as a no-op safety net.
  5. **MRB-04** (engineering): reconcile `schema.prisma` with the result.
  6. **MRB-08** (engineering): run the fixture builder in CI and fail on `degraded` / `failed`.
- In both options, MIG-01 and MIG-02 must not be made worse (`04` §7 rule 8).

### 2.5 Required authorization

1. Product-owner decision between Option 1 and Option 2 (a schema-process change, `10` §6 and `15` §4).
2. Operator authorization for the read-only catalogue export and `_prisma_migrations` read on a production copy (MRB-05, L-4).
3. For Option 2: approval of each change in §2.4 after independent review; a separate authorization for `migrate resolve --applied` of the baseline in each existing environment.

### 2.6 Fresh-install and upgrade-path tests (proposed acceptance criteria)

| Test | Pass condition |
|---|---|
| T-A1 Fresh install, production command only | Option 2: `prisma migrate deploy` on an empty database exits 0 (fixture Mode A reaches `ok`). Option 1: the recipe builds the database and the DR drill passes |
| T-A2 Upgrade from a production copy | All twelve pending migrations (§8) apply in the required order; every preflight is clear; every expected catalogue matches; pre-existing row counts and content hashes are unchanged |
| T-A3 Upgrade from the Mode B shape and from a `db push` shape | Same catalogue as T-A2 (the executor's P1 check and `52` U2 already show this locally) |
| T-A4 Fresh install equals upgraded install | Catalogue difference between T-A1 and T-A2 limited to a reviewed, documented list |
| T-A5 Idempotency | A second run changes nothing (`ALREADY_APPLIED_VERIFIED`) |
| T-A6 History | One finished `_prisma_migrations` row per migration, checksum = sha256 of `migration.sql`; no failed or rolled-back row left unexplained |
| T-A7 Boot after migration | The release boots; boot DDL creates no Phase 5 or Phase 6 object; `healAdditiveDrift` reports what it applied (target 0 under Option 2) |
| T-A8 Security suite on each built shape | Suite exit 0 with the gates of §10 |

---

## 3. B — Dependencies (no upgrade proposed for execution here)

### 3.1 Recorded high and critical findings

Source: `11` §1 (baseline), re-run unchanged in Phase 1.3 (`11` §6, `35` §6) and re-verified in Phase 2 (`40` §6). Phases 3 – 6 changed no manifest or lockfile (`36` §8 – §10, `60` §12). `git log` confirms that the four manifests and lockfiles have not changed since the imported snapshot `4a90a8d`.

| Package set | Tree | Critical | High | Moderate | Low | Total |
|---|---|---|---|---|---|---|
| Root (frontend) | full | 1 | 8 | 2 | 1 | 12 |
| Root (frontend) | runtime | 0 | 2 | 1 | 0 | 3 |
| `backend/` | full | 2 | 32 | 22 | 4 | 60 |
| `backend/` | runtime | 2 | 27 | 13 | 1 | 43 |

Critical entries: backend `cross-spawn` (B1) and `proxy-addr` (B2), both runtime; root `tar` (R1), dev-only (`11` §3).

**UNKNOWN:** the current figures. Advisory databases change over time, and `npm audit` needs network access, which this proposal did not use. Establish by re-running the four commands of `11` §2 on the release commit (engineering).

### 3.2 Runtime versus development-only

- Backend: 43 runtime entries ship in the production image; 17 are dev-only. Root: 3 runtime entries may reach the browser bundle; 9 are dev-only (`11` §4).
- A large share of the backend runtime highs is the Prisma CLI tooling chain (`@prisma/dev` → `hono`, `@hono/node-server`, `mysql2`; `@prisma/config` → `effect`, `defu`, `deepmerge-ts`; `@mrleebo/prisma-ast` → `chevrotain`, `lodash`). It is in the image because the entrypoint runs `migrate deploy`, but it is not request-reachable (`11` §4).

### 3.3 Reachability and actual exposure

| Package | Installed (offline `npm ls`, this tree) | Exposure (`11` §4, §6) |
|---|---|---|
| `multer` | 2.0.2 under `@nestjs/platform-express@10.4.22`; 1.4.5-lts.2 direct | **Reachable (DoS advisories)** on every upload route, including the public application upload (behind the SEC-15 HMAC capability). The async-`fileFilter` size bypass does not apply (the filter is synchronous) |
| `path-to-regexp` | 0.1.12 (Express 4), 3.3.0 (Nest), 8.3.0 (under `swagger-ui-express` → `express@5.2.1`) | Low: no route has two parameters in one segment (route review, `11` §6) |
| `body-parser` | 1.20.4 (and 2.2.2 under `express@5.2.1`) | Not reachable: no custom `limit` |
| `proxy-addr` (critical) | 2.0.7 | Not reachable while no `trust proxy` is set (none is, `main.ts`); **re-check with BD-44** |
| `@nestjs/core` | 10.4.22 | Needs review against the error rendering (`11` §5 c) |
| `@nestjs/swagger` | 7.4.2 | Reachable surface: `/api/docs` is mounted in production (`main.ts`); input not attacker-controlled. Whether to serve it is a product decision |
| `cross-spawn` (critical) | — | Not reachable: Windows-only, Linux container |
| `compression`, `nodemailer` | — | Declared, never imported (dead dependencies) |

### 3.4 Proposed minimum compatible security upgrades (for BD-14; not executed)

Ordered by exposure (`11` §5, §6):

1. An npm `overrides` pin of the nested `multer` to the latest 2.x (≥ 2.5.0 per `11` §6), regression-tested with every upload test, **before** any framework upgrade.
2. The direct `multer` 1.4.5-lts.2 copy (only `memoryStorage` is imported): upgrade to 2.x or remove the direct declaration.
3. Remove the dead `compression` and `nodemailer` dependencies.
4. In-range fixes that `npm audit` reports without a major change (`11` §3 "in range"), applied as one reviewed lockfile change.
5. Product decision on Swagger UI in production.
6. Separately: the NestJS major upgrade (10 → 11 first) that resolves `path-to-regexp`, `body-parser` and `@nestjs/core`. This is the largest change and the last in the order.

Version targets beyond step 1 must be taken from the re-run of §3.1; the "major" versions listed in `11` §3 were `npm audit` suggestions at the time.

### 3.5 Required BD-14 approval

BD-14 is open (`08`, `66` §3). The approval request must name: the packages and target versions from the re-run; the order above; that each step is a separate commit; the regression gate (§3.6); and who may approve a rollback. Without it, the dependency findings remain a release blocker (`36` §2 item 6).

### 3.6 Regression and recovery plan

- Gate per step: full security suite exit 0; every upload test (`13`, `21`, `25` in `11` §6); builds and `tsc`; the browser acceptance scripts; the four `npm audit` runs recorded before and after.
- The audit totals may not increase in the runtime trees.
- Recovery: each step is a single lockfile commit and is reverted by reverting that commit. A revert must not reintroduce a version with a request-reachable advisory unless the product owner records a time-limited risk acceptance (`04` §7 rule 3).

---

## 4. C — Authorization decisions kept pending

These decisions are **not** decided or proposed for decision by this document. The table records their effect on a release so that the go / no-go review can see it.

| Decision | Current behaviour on the branch | Release consequence (`36`) | Read-only information Phase 7 could collect (each needs authorization) |
|---|---|---|---|
| **BD-07** permission semantics | `@Roles` OR `@RequirePermission`: revoking a permission from a built-in role has no effect (SEC-17 OPEN; probe `BD07-PERMISSION-REVOKE` OBSERVED) | Blocker for any customer that relies on permission revocation; otherwise a documented risk the product owner must accept in writing (`36` §1) | Inventory of custom role grants and revocations in a production copy |
| **BD-08** platform notification-recipient policy | Platform digest recipients keep the existing semantics (`platformDigestRecipients()`, `60` §11); historical cross-tenant notification rows remain (SEC-06) | Not a blocker by itself (`36` §1, SEC-06); historical rows are a BD-09-family data item (§6.6) | Count of historical notification rows whose recipient is not a member of the subject's tenant |
| **BD-45** legacy tenantless users | Tenantless non-platform sessions are refused in finance, fleet and job ads; elsewhere a session without a tenant still exists (SEC-03 PARTIALLY_REMEDIATED) | **Blocker** until decided (`36` §2 item 3) | The two read-only counts of `19` §6 (users of tenantless agencies; agencies without a tenant); `agency-tenant-audit.ts` and `user-tenant-membership-audit.ts` in their default read-only mode only |
| **BD-41 remainder** historical global-lock semantics | `LEGACY_GLOBAL` rows (no tenant, no employee) are kept, are platform-only, are not reinterpreted by the financial lock check, and since Phase 2C do not block per-employee writes (`44` §9, `64`, `66` BD-41-C) | SEC-35 stays a blocker until its migration is applied and verified; the remainder needs a decision before those rows can be changed | SEC-35 preflight legacy-row list; `attendance-lock-scope-audit.ts` (read-only by default) |

---

## 5. D — Production configuration: read-only checklist for BD-02 and BD-44

Rules:

- Run by the **operator** only, under a separate authorization, by reading the hosting platform's configuration and the running deployment. Nobody connects the branch, a test or a developer machine to production.
- Answers are **yes / no / value class**. No secret value is requested, displayed, copied, pasted into a ticket or logged. For a secret the only question is "set, and meets the rules of `18` §1" (length, distinctness, not a placeholder), which the operator checks without revealing it.
- Answers are recorded in the release record and reviewed by the security reviewer.

| # | Item | Expected for this release | Source | Decision |
|---|---|---|---|---|
| D-1 | `NODE_ENV` | `production` | `08` BD-02 | BD-02 |
| D-2 | `TENANT_LOGIN_REQUIRED` | Value reported (SEC-01 severity depends on it) | `08` BD-02, `07` §8 | BD-02 |
| D-3 | `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES` | Values reported. The suite runs with the pilot flags **absent** as the production setting (`36` §1 SEC-03) | `08`, `36` | BD-02 |
| D-4 | `JWT_SECRET`, `JWT_REFRESH_SECRET` | Set and meet `18` §1 rules (yes / no only) | `18` §1 | BD-02 |
| D-5 | `JWT_REFRESH_DIGEST_SECRET` | To be **added** before deployment; also keys the SEC-15 capability (`26` §1 #7) | `18` §1 | BD-02 |
| D-6 | `UPLOAD_STORAGE_DRIVER` and whether `DO_SPACES_PUBLIC_URL` / `STORAGE_LEGACY_PUBLIC_URLS` are set | Driver named; legacy bases listed (as host names, not credentials) so the inventory classifies locators correctly | `24` §3 | BD-02 |
| D-7 | CDN or reverse proxy in front of the bucket and of `/uploads` | Named; confirm it does not cache confidential paths (`26` §1 #8) | `26`, `36` §3 | BD-02 |
| D-8 | `SKIP_MIGRATIONS`, `DATABASE_TLS_STRICT_MIGRATIONS` | Current values reported (§8.4 depends on them) | entrypoint | BD-02 |
| D-9 | Application version currently deployed (image digest or commit) | Reported. **UNKNOWN** in the repository whether production runs the imported snapshot | — | BD-02 |
| D-10 | Number of application instances and whether cron jobs run on each | Reported (digest runs, reminder ticks and the in-memory throttler are per instance) | `19` §5, `62` | BD-02 / BD-44 |
| D-11 | Load-balancer / proxy chain in front of the API: number of hops and the address range of the last trusted hop | Documented topology | `08` BD-44 | BD-44 |
| D-12 | `trust proxy` | Not set in code (`main.ts`); confirm no platform-level equivalent rewrites `req.ip` | `19` §5, `11` §6 | BD-44 |
| D-13 | Throttler store | In code: `ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])`, in-memory, per instance (`app.module.ts`); confirm there is no external store | `19` §5 | BD-44 |
| D-14 | E-mail delivery key (`RESEND_API_KEY`) | Set: yes / no only; the delivery domain named | `56` §7 | BD-02 |
| D-15 | `PlatformAdmin` rows | Count and levels only (no names or e-mails) — SEC-11 operational prerequisite | `36` §1 SEC-11 | BD-02 |

BD-44 itself stays pending: after D-11 – D-13 the product owner decides whether to set `trust proxy` for the known hop and introduce a shared throttler store; `proxy-addr` (critical, §3.3) is re-assessed at that moment.

---

## 6. E — BD-09 historical-data reconciliation plan

Rules for every step:

1. Reports run on a **production copy restored into the isolated environment of §9**, after a separate authorization that also covers the handling of the personal data in that copy. No report runs on the production primary.
2. Only the existing read-only tools are used. Several of them refuse non-loopback hosts (L-2); they are run on the isolated host against the local copy. Loosening a tool's host guard is a code change that needs review, not an operator option.
3. Tools that have a gated remediation mode (`agency-tenant-audit.ts`, `user-tenant-membership-audit.ts`, `reports-tenant-backfill-audit.ts`) are run in their default read-only mode only.
4. Outputs contain ids, counts and tenant ids only. They are stored access-controlled.
5. For each class, the product owner decides: leave as is (the code fails closed or attributes at read time), correct by a reviewed script, or review manually. **No production remediation or backfill is part of this plan**; each correction is a later, separately authorized operation with its own dry run, backup and verification.

| # | Class | Read-only tool | What it reports | Current code behaviour while uncorrected |
|---|---|---|---|---|
| E-1 | **Tenant-stamp conflicts** | `scripts/saas/document-tenant-inconsistency-report.ts`; `workflow-tenant-inconsistency-report.ts`; `notes/note-attribution-report.sql`; `rev060/conversion-integrity-report.sql` (per candidate); `reports-tenant-backfill-audit.ts`; `agency-tenant-audit.ts` | Documents whose stored tenant disagrees with the owner or whose owner is missing; workflow assignments with conflicting or NULL tenant metadata; notes with more than one tenant attribution; conversion blockers; reports without a tenant | Fail closed for conflicts; NULL stamps attributed to the owner's tenant at read time (`36` SEC-13, `50` §5); conflicting rows excluded from reports (SEC-08); NULL audit rows platform-only (SEC-30) |
| E-2 | **Historical contract termination links** | `scripts/saas/tw006/termination-link-report.sql` | Candidate contracts whose termination overwrote or replaced the contract's document link | Historical contracts keep `terminationDocumentId = NULL`; nothing is linked automatically (`52` §8) |
| E-3 | **Historical stage notes** | `phase4/phase4-preflight.mjs` (`STAGE_NOTES_NOT_YET_UNIFIED`); `notes/stage-notes-backfill.mjs` **without** `--apply` (dry run); `notes/bd32-recovery-preflight.sql` | Stage notes not yet carried into `profile_notes`; notes that can never be carried because their author no longer exists | Read through the union view; the backfill is needed only to retire the legacy store (`36` §9, `52` §4, §8) |
| E-4 | **Required-document name → id** | `document-type-refs/reconcile.mjs --report` | Per source (job type, job ad, stage template): resolved, ambiguous, unresolved, deleted-type, malformed and duplicate entries; tenant conflicts (job ad of another tenant, ad without a tenant) | Sources without references keep the Phase 4 / 5 name rules; unresolved entries fail closed (`60` §3). `--apply` is local-only; a production apply needs a reviewed tool change and its own authorization |
| E-5 | **Legacy payroll-lock attribution** | `sec35/attendance-lock-preflight.mjs` (runs in `BEGIN READ ONLY … ROLLBACK`); `attendance-lock-scope-audit.ts` | Duplicate employee-month, tenant-month and legacy-month groups (S2 – S4, **migration blockers**); attribution classes TENANT / LEGACY / CONFLICT / FOREIGN; locks of missing or deleted employees; legacy global rows; current indexes | All employee locks enforced; CONFLICT removable by platform only; legacy global rows platform-only (`44` §2, §9). Duplicates are never deleted or merged automatically (`47` §3) |
| E-6 | **Other identified integrity inconsistencies** | As listed | — | — |
| E-6a | Legacy foreign approver lists (SEC-34) | `workflow-tenant-inconsistency-report.ts` | Approvers that are not current tenant members | Fail closed |
| E-6b | Historical cross-tenant notification rows (SEC-06, BD-08) | **No dedicated tool in the repository**; a SELECT-only count would have to be written and reviewed | — | Rows remain; no deletion proposed (`08` BD-08) |
| E-6c | Users and agencies without a tenant (BD-45) | `19` §6 counts; `user-tenant-membership-audit.ts` | — | See §4 |
| E-6d | Storage references: `MISSING`, `MULTI_REFERENCED`, `UNRECOGNIZED`, `SYMLINK` | `storage-asset-inventory.ts` | — | Refused by the reader; no automatic deletion (`24` §3) |
| E-6e | Default finance transaction types possibly missing on environments built fresh (FIX-01) | SELECT on `finance_transaction_types` | — | Bulk finance offers only existing active types |
| E-6f | Notification ledger catch-up: one possible repeat reminder per document at the first scan after deployment (R-1) | — | — | Accept, or authorize a ledger backfill (`56` §6, `57` §7 step 4) |
| E-6g | A Phase 5 `notifications.documentDigestDeferredUntil` setting left in a database is no longer read; a weekend deferral pending under it at cut-over would not run | SELECT on `system_settings` for that key | — | `60` §10 item 9 |
| E-6h | Soft-deleted documents still referenced by contracts; no storage purge or retention (SEC-24) | `document-tenant-inconsistency-report.ts` plus a reviewed SELECT | — | Documented, not a blocker (`36` §1) |

Order: E-5 first (its duplicates block the SEC-35 migration), then E-2, E-3 and E-4 (they feed the Phase 4 / 6 preflights), then E-1 and E-6. A report that cannot run on the copy is recorded as UNKNOWN, not as clear.

---

## 7. F — Private storage: SEC-16 stays operationally pending

SEC-16 remains **PARTIALLY_REMEDIATED** and a release blocker (`36` §1, §2 item 4). The code side is complete (BD-46, BD-47, REV-040); historical production objects are still `public-read`, there has been no provider-bucket verification, and CDN caches are unknown. Nothing below has been executed, and production storage is not to be modified under this proposal.

### 7.1 Prerequisites

1. Written product-owner authorization for each production storage step (`24` §5).
2. BD-02 answers D-6 and D-7 (§5).
3. The release with the authorised file routes deployed and verified (`26` §3), so that private objects stay usable.
4. Bucket versioning or a bucket-level backup enabled; the recovery of `24` §7 rehearsed on the isolated bucket.
5. **New finding RR-01 resolved** (§7.4).

### 7.2 Provider-bucket verification (isolated, non-production bucket at the production provider)

Steps 1 – 2 of `36` §3 and `24` §6, operator, with stop conditions:

1. Deploy the release build in the staging environment (§9) against a disposable bucket.
2. Upload one synthetic object of each class: confidential document, finance / vehicle / work-history / profile-note attachment, application-draft document, personal image, logo.
3. `GetObjectAcl`: confidential objects and personal images **private**; logos and branding `public-read`. Stop on any public confidential object.
4. Anonymous `GET` of each object through the bucket URL and the CDN URL: 403 / 404. Stop on any 200.
5. `storage-asset-inventory.ts --remote-check --confirm-non-production` on the disposable bucket: `REMOTE_PUBLIC_CONFIDENTIAL = 0`.

### 7.3 Historical confidential-object migration plan (production; separately authorized)

| Step | Content | Pass / stop |
|---|---|---|
| 1 Inventory | `storage-asset-inventory.ts --allow-remote --ids` on the production copy (§6 rule 1). Sources (`24` §2): `documents`, `financial_record_attachments`, `vehicle_documents`, `employee_work_history_attachments`, `profile_note_attachments`, photo columns of `users`, `employees`, `applicants`, `application_drafts`, `application_drafts.documents[].url`, logos and branding | Counts reconcile with the rows; stop if unclassifiable keys exceed the agreed threshold |
| 2 Rehearsal | Convert a copy of the bucket in the isolated environment | Every converted object anonymously denied |
| 3 Conversion list | Class `confidential` **and** `personal-image` (BD-46), formats `CURRENT_BASE` / `LEGACY_BASE`; de-duplicate `MULTI_REFERENCED`; exclude `public-asset` | List reviewed by the security reviewer |
| 4 Conversion | `PutObjectAcl ACL=private` in batches (for example 500), no copy, move or rename, so every stored locator stays valid; rollback list written first (`26` §5) | Stop on an error rate above threshold or any application read failure |
| 5 Bucket policy | No policy grants anonymous read on the confidential prefixes of `24` §5 step 6 | Stop if one does |
| 6 CDN cache invalidation | Invalidate every converted key and any cached listing | An anonymous request through the CDN fails for a sample of converted keys |
| 7 Authorized retrieval | As tenant users of several tenants: open documents, images and every attachment type through the application | Streams succeed with `Cache-Control: no-store`; no storage locator in any response (REV-040); cross-tenant requests refused |
| 8 Backup compatibility | Back up and restore a sample into the isolated environment | Backup reads private objects with its own credentials; **restore keeps ACLs private** (REV-033) |
| 9 Record | Batch log, stored access-controlled | — |

Recovery: never `public-read` on converted keys (`24` §7, `26` §5). Roll forward, a previously reviewed secure build (none exists yet), coordinated backend and frontend recovery, or maintenance mode.

Residual limit (`24` §8): links already copied out of the system keep working until their object is converted.

### 7.4 New finding RR-01 (found while preparing this proposal; not fixed)

`backend/scripts/dr/spaces-sync.mjs`, function `upload` (line 119 ff.), which `restore.sh` calls when the storage driver is Spaces (`restore.sh:325`), re-uploads **every** restored object with `ACL: 'public-read'` (line 129). A DR restore would therefore re-expose every confidential document and personal image, which contradicts REV-033 and step 8 of §7.3. The file is unchanged since the imported snapshot, and no earlier document records this. Classification proposed under `04` §7 rule 7: a **privacy regression risk on restore and a release blocker** for SEC-16 until the restore path writes objects with the class-correct ACL (as `StorageService.uploadFile` does) and a restore test proves it. The fix is a code change that needs its own review and authorization.

---

## 8. G — Approved migration inventory and required order

### 8.1 Inventory, in required dependency order

Twelve migrations are pending. All were validated on disposable local databases only; none has been applied to production, and none is authorized for production.

| # | Migration | Phase / decision | Objects (summary) | Hard prerequisite | Preflight | Local validation |
|---|---|---|---|---|---|---|
| 1 | `saas_sec35_attendance_lock_isolation` | Phase 3, BD-41-A (SEC-35) | Index changes on `attendance_locked_periods` only; three partial unique indexes; no row changed | Zero S2 – S4 duplicate groups (E-5) | `sec35/attendance-lock-preflight.mjs` | 62 / 62 (`47` §5), re-run in Phase 4 (`49` §6) |
| 2 | `saas_tw006_contract_termination_document` | Phase 4, TW-006-SCHEMA | `employment_contracts.terminationDocumentId`, unique index, FK, CHECK | — | `phase4-preflight.mjs` (mandatory: X3 is not detected by the migration, `52` §3) | 99 / 99 (`52`), 102 / 102 (`57` §3) |
| 3 | `saas_bd32_unified_profile_notes` | Phase 4, BD-32 | Ten `profile_notes` columns, two attachment columns, three indexes, three CHECKs | — | `phase4-preflight.mjs` | as #2 |
| 4 | `saas_tw005_document_procurement` | Phase 4, TW-005-SCHEMA | Enum `DocumentProcurementStatus`, table `document_procurements` | — | `phase4-preflight.mjs` (X6, X7) | as #2 |
| 5 | `saas_tw023_document_notification_mute` | Phase 5, P5-NOTIFICATION-SCHEMA | Three `documents` columns, index, CHECK | — | Executor preflight | 74 / 74 executor self-test (`57` §2) |
| 6 | `saas_tw022_expiry_reminder_intervals` | Phase 5 | `document_types.expiryReminderDays`, CHECK | A stored global interval list must already be valid | Executor preflight (`GLOBAL_REMINDER_DAYS_INVALID`) | as #5 |
| 7 | `saas_tw021_notification_delivery_controls` | Phase 5 | Six outbox columns, `notification_dedup_ledger`, indexes, CHECKs | Outbox rows have known statuses | Executor preflight (`OUTBOX_UNKNOWN_STATUS`) | as #5 |
| 8 | `saas_twp6_1_notification_reliability` | Phase 6, P6-NOTIFICATION-SCHEMA | `notification_digest_runs`, `notification_digest_items`, `notification_subject_ledger` | **#7** (FK to `notification_dedup_ledger`; preflight `DEPENDENCY_MISSING`) | Executor preflight | Reported in `65` |
| 9 | `saas_twp6_2_document_requirement_refs` | Phase 6, P6-DOCUMENT-TYPE-SCHEMA | `document_requirement_refs` | `job_types`, `job_ads`, `stage_templates`, `document_types` | Executor preflight | Reported in `65` |
| 10 | `saas_twp6_3_note_reminders` | Phase 6, P6-SCHEMA | `profile_note_reminders`, `profile_note_reminder_events` | `profile_notes`, `tenants`, `users`; the application also needs #3 (note privacy) and #8 (subject ledger) | Executor preflight | Reported in `65` |
| 11 | `saas_twp6_4_appointments` | Phase 6, P6-SCHEMA | `appointments`, `appointment_events` | `tenants`, `applicants`, `employees`, `users` | Executor preflight | Reported in `65` |
| 12 | `saas_twp6_5_financial_batches` | Phase 6, P6-SCHEMA | `financial_batches`, `financial_records.batchId` | `tenants`, `users`, `financial_records`; the BD-41-C payroll-lock check uses the SEC-35 lock model (#1) | Executor preflight | Reported in `65` |

Basis of the order: SEC-35 first (earliest authorized; BD-41-B and BD-41-C rely on its indexes, `47` §7, `66`); then the executor manifest order (`scripts/saas/migrate/manifest.mjs`), which is the order the executor self-test applies "in order" and which `57` §7 prescribes for Phase 5 (TW-023 → TW-022 → TW-021). The only schema-level hard dependency inside the set is #8 on #7.

**Note on `65`.** `60` and `66` refer to `65` for the Phase 6 migration details and validation evidence. `65` is not in the repository at the time of writing and `docs/software2-improvements/evidence/phase6/` is empty, so this proposal cites no Phase 6 validation count. It must exist and be reviewed before any Phase 6 migration is proposed for production.

### 8.2 Preflight requirements

1. Each preflight runs on the production copy in the isolated environment first, then — under the operation's authorization — immediately before application. A blocker stops the operation; it is never resolved by automatic deletion or merging (`47` §3).
2. The Phase 4 preflight is mandatory: the migrations alone do not detect X3, X6 and X7 (`52` §3).
3. The executor's generic preflight compares every already-present object with the committed expected catalogue (`expected/<name>.json`); a same-named object of another shape is a blocker.
4. Preflight reports are archived with the release record.

### 8.3 Migration-history requirements

1. Before: a read-only list of `_prisma_migrations` (L-4). The thirteen pre-existing folders must be recorded as finished; any failed or rolled-back row stops the plan.
2. After each migration: exactly one finished row with checksum = sha256 of `migration.sql` (the executor writes the same checksum that `prisma migrate resolve --applied` computes, `57` §2).
3. SEC-35 is not in the executor manifest. If it is applied with `psql -v ON_ERROR_STOP=1 -f migration.sql` (never with `-1`, `47` §4), its history row must then be recorded with `prisma migrate resolve --applied saas_sec35_attendance_lock_isolation`; otherwise the next container start would run it again through the entrypoint.
4. No migration file is edited after validation (the BD-32 header's wrong backfill file name is deliberately left, `52` §2.2).

### 8.4 Execution mechanism (requires a decision)

- **Hazard (L-1):** with the current entrypoint, the first start of the release image runs `prisma migrate deploy`, which would apply all twelve migrations at start-up, without preflights, in Prisma's folder order (the fixture applies the folders in directory-name order: `saas_bd32…`, `saas_sec35…`, `saas_tw005…`, `saas_tw006…`, `saas_tw021…`, `saas_tw022…`, `saas_tw023…`, `saas_twp6_1…` – `saas_twp6_5…`, per the Phase 6 suite log). That order happens to satisfy #8 → #7, but it bypasses the mandatory preflights. The exact order `migrate deploy` uses against production is to be confirmed in the rehearsal (§9).
- **Proposal:** the release deployment sets `SKIP_MIGRATIONS=1`. The migrations are applied beforehand, in §8.1 order, by an authorized operator in a maintenance window, each followed by its verification. Because L-2 leaves no production-capable executor, the product owner must choose one of: (a) a reviewed, separately authorized production mode of the guarded executor (same steps, explicit production confirmation); or (b) `psql` application per file plus `migrate resolve --applied` plus the read-only verification queries. Option (a) is recommended because it verifies the catalogue and the pre-existing row hashes inside the transaction.
- **Permission synchronization:** `finance:bulk-create` is registered in `prisma/sync-permissions.ts` and added to no role (`64` §3); the synchronization is a separate authorized step after the migrations.
- **Post-migration data steps** (each separately authorized, none required for correctness): BD-32 stage-notes backfill (E-3), document-type reconciliation apply (E-4), ledger catch-up acceptance (E-6f).

### 8.5 Backup compatibility

1. A verified backup (`scripts/dr/backup.sh` or the snapshot engine) and a **tested restore** of the production database immediately before the first migration (`47` §3).
2. A backup taken **before** the migrations restores the old schema. The release code must not run against it (`52` §7 step 7), and the pre-SEC-35 release must not be run against a migrated database (`47` §4 step 5, §6). Recovery from a pre-migration backup is therefore: restore, then re-apply the migrations (roll forward), then the release.
3. A backup taken **after** the migrations must restore with the new objects and their `_prisma_migrations` rows; the restore test of §9 proves it.
4. Storage restore: RR-01 (§7.4) must be fixed first.

### 8.6 Safe recovery

| Migration | Recovery script behaviour (from the files) | Rule |
|---|---|---|
| #1 SEC-35 | `migration.down.sql` drops only the three new unique indexes | Maintenance mode **before** and until re-applied and verified (`47` §6); never recreate a pre-SEC-35 unique; never roll back to a pre-SEC-35 release |
| #2 TW-006, #4 TW-005 | Down scripts have **no** refusal guard; TW-005 recovery **drops procurement data** (`52` §7) | Export first; maintenance mode; prefer roll forward |
| #3 BD-32 | Refuses without maintenance confirmation and whenever BD-32 data exists (REV-064) | Roll forward once data exists |
| #5 – #7 | Refuse without `tempworks.recovery_confirmed` and whenever dependent data exists (muted documents, type overrides, deferred / claimed outbox rows, non-empty ledger) | Roll forward (`57` §7 step 5) |
| #8 – #12 | Refuse without maintenance confirmation and whenever their data exists (digest runs, subject ledger, references, reminders, appointments, financial batches) | Roll forward |

General rule: once the release has written data, recovery is **roll forward**. A recovery script is used only in the maintenance window, before data exists, and is followed by the preflight (must be clear) and a re-application.

---

## 9. H — Isolated staging and full release rehearsal (proposal; provisioning not authorized)

### 9.1 Environment

- Separate account or project, network, database cluster, bucket, CDN distribution and e-mail sandbox; **no** credential, network path or bucket shared with production. Production secrets are not copied; staging has its own.
- Data: either (i) synthetic production-shaped data (`scripts/dr/perf/perf-env.sh`), or (ii) a restored production copy for §6 and the migration rehearsal. Option (ii) needs a separate authorization that covers personal data, access control equal to production, and deletion at the end. Outbound e-mail to real recipients is blocked in both.
- Owner: operator (provisioning, after authorization); engineering (build and tests); independent reviewer (evidence).

### 9.2 Rehearsal steps (in order)

| # | Area | Content | Pass condition |
|---|---|---|---|
| H-1 | Application build | Backend and frontend build from the release commit; `tsc`; static checks; container image build and `backend/scripts/ci/verify-production-image.sh` (not executed in Phase 0, `07` E-7; no later run is recorded) | All exit 0; image digest recorded |
| H-2 | Migration rehearsal | On the copy: §2.6 T-A2 – T-A7; §8 preflights, ordered application, verification, history; one recovery rehearsal per migration before data exists; maintenance-window duration measured (SEC-35 holds `SHARE ROW EXCLUSIVE`, `47` §2) | Every preflight clear; catalogues equal; row hashes unchanged; recovery and re-apply succeed |
| H-3 | Data reconciliation | §6 reports on the copy; product-owner review of each class | Each class decided or recorded as UNKNOWN with a reason |
| H-4 | Authentication | Secrets per `18` §1 (staging values); forced re-login of every pre-existing session (BD-11); 2FA; refresh rotation; tenant switch | `18` §2 behaviour observed; no session survives |
| H-5 | Tenant isolation | The production-mode security suite against the staging-built database shape; `*-CROSS-*` probes against the deployed staging instance with at least three tenants; BD-45 behaviour recorded | Suite gates of §10; no cross-tenant read or write |
| H-6 | Private storage | §7.2 on the staging bucket; §7.3 steps 2 and 6 – 8 on a copy; RR-01 fix verified | All pass conditions of §7 |
| H-7 | Notification delivery | Sandbox provider; outbox claim / lease / retry; weekend deferral (Monday 08:00 Europe/Bratislava); digest runs across two instances; mute; intervals; note and appointment reminders; at-least-once semantics (`56` §7) | No duplicate logical reminder; no delivery to an unauthorized recipient; runs resume after a worker stop |
| H-8 | Payroll locks | `47` §4 steps 6 – 7 smoke test; tenant-wide lock blocks the tenant's employees only (BD-41-B); finance mutations refused in locked months (BD-41-C); legacy global rows unchanged | As `44` / `48` §2 / `64` §8 |
| H-9 | Financial atomicity | Bulk preview, stale-token refusal, one-transaction commit, idempotency under concurrency, full rollback on one failure, aggregate and per-record audit (`64`); interrupted-commit test | No partial batch; totals equal the preview; no orphan `batchId` |
| H-10 | Backup and restore | Full backup after migrations; restore onto a clean server (`restore.sh`); post-restore check; storage restore with RR-01 fixed | Restored application passes H-4, H-5 smoke tests; restored objects keep their ACL class |
| H-11 | Performance | Migration durations on production-sized data; digest bounded scans (REV-069); bulk finance at its 500-record limit; upload and download limits (`DOCUMENT_BULK_*`); `scripts/dr/perf` measurements | Agreed thresholds (to be set by the product owner before the rehearsal) met |
| H-12 | Roll-forward recovery | Inject a defect after migration and data creation; fix forward and redeploy; confirm that recovery scripts refuse when data exists | Service restored without re-exposure, data loss or rollback to a pre-remediation build |
| H-13 | Final customer acceptance | Browser acceptance in the six languages including Arabic RTL (`60` §10 item 15 for Phase 6); the open Phase 6 items of `60` §10 reviewed; acceptance sign-off | Signed by the customer acceptance representative and the product owner |

---

## 10. I — Final go / no-go criteria

### 10.1 Rules

1. A release is **GO** only when every gate below is met and its evidence is recorded and reviewed by the independent reviewer. Any unmet gate is **NO-GO**.
2. **Non-waivable gates (N).** A known unresolved cross-tenant exposure, financial-integrity defect or privacy regression blocks the release. It **cannot be waived because unrelated tests pass**, and it cannot be accepted as a risk under `04` §7 rule 3. This repeats `24` §7 and `26` §5: an operational gate cannot be waived to accept known unauthorized cross-tenant data exposure.
3. **Accept-in-writing gates (A).** Only the product owner may accept the residual risk, in writing, naming the finding, the reason, the compensating control and an expiry no later than the next release (`04` §7 rule 3).
4. Zero XFAIL is not evidence of production readiness (`36` §8 – §10).

### 10.2 Gates

| # | Gate | Evidence | Type |
|---|---|---|---|
| G-1 | Security suite on the release commit exits 0: 0 FAIL, 0 XFAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR, 0 BLOCKED; every previously-PASS test passes (`04` §7 rule 4). The most recent full-suite log available to this proposal (Phase 6 working session, not committed) shows 703 declared, 697 PASS, **1 FAIL** (`P6-REM-DUE-01`), 5 OBSERVED; the committed result is to be recorded in `61` | Suite output, `61` | N |
| G-2 | Every negative control is caught with assertion evidence, and the restored build is green | Negative-control report | N |
| G-3 | No open cross-tenant finding: SEC-03 / SEC-07 residue closed or BD-45 decided and implemented; SEC-13 data classes decided (§6) | `36`, §4, §6 | N |
| G-4 | SEC-35 migration applied and verified in production; no pre-SEC-35 unique present | §8, `47` §4 | N |
| G-5 | SEC-16: §7 complete, including CDN invalidation and authorized retrieval; RR-01 fixed and verified | §7 | N |
| G-6 | No privacy regression: no storage locator in any response (REV-040); personal images private (BD-46); note privacy (BD-30) and reminder content without note text (BD-34) verified in staging | H-5, H-6, H-7 | N |
| G-7 | Financial integrity: H-8 and H-9 pass; payroll locks enforced for finance; no partial batch | H-8, H-9 | N |
| G-8 | All twelve migrations: preflight clear, applied in §8.1 order, catalogue verified, history reconciled, no failed row | §8 | N |
| G-9 | Backup and restore proven after migration (H-10), including storage ACLs | H-10 | N |
| G-10 | BD-02 checklist answered (§5); JWT secrets meet `18` §1; `JWT_REFRESH_DIGEST_SECRET` present | §5 | N |
| G-11 | Dependencies: BD-14 maintenance done and regression-gated, **or** a written acceptance for each remaining request-reachable advisory | §3 | A |
| G-12 | BD-44 decided; until then, the documented limitation of `19` §5 is accepted in writing | §5 | A |
| G-13 | BD-07: decided, or a written risk acceptance stating that no customer relies on permission revocation (SEC-17) | §4 | A |
| G-14 | BD-08 and the BD-41 remainder: decided, or recorded as pending with the current behaviour accepted | §4 | A |
| G-15 | MIG-01: product-owner decision of §2.5; T-A1 passes for the chosen option | §2 | A |
| G-16 | Final customer acceptance signed (H-13) | H-13 | A |
| G-17 | Deployment runbooks reviewed: `18`, `26`, `47`, `52` §7, `57` §7, `59`, and the Phase 6 migration document `65` | Review record | A |

A gate whose evidence is missing is treated as **not met**.

---

## 11. What this proposal does not do

- It does not authorize Phase 7, staging provisioning, a deployment or any production operation.
- It decides no pending decision (BD-02, BD-07, BD-08, BD-09, BD-14, BD-44, BD-45, the BD-41 remainder, or any other).
- It changes no code, migration, manifest, lockfile, configuration, data or storage. RR-01 is recorded, not fixed.
- It requests no secret value.

## 12. Facts not established in the repository (UNKNOWN)

| Fact | Read-only step that would establish it | Owner |
|---|---|---|
| Current `npm audit` figures | Re-run the four commands of `11` §2 on the release commit (needs network) | Engineering |
| Production `_prisma_migrations` content; presence of the MIG-02 partial index; production catalogue drift | MRB-05 on a production copy | Operator |
| Version deployed in production | D-9 | Operator |
| Production configuration values | §5 | Operator |
| Volumes of every BD-09 class | §6 on a production copy | Operator, product owner |
| ACL state of historical objects; CDN caching | §7.3 step 1, §7.2 | Operator |
| Phase 6 migration validation details | `65` (not present) and `61` | Engineering |
| The order `prisma migrate deploy` uses against production | H-2 | Engineering |
