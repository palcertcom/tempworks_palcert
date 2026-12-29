# 103 — AO-1A revision 2: report

| | |
|---|---|
| Status | **Documentation and architectural design only. For review.** AO-1B and all later phases are **not authorized**. |
| Scope | Task A (security dependency remediation, separate commit) and Task B (AO-1A revision 2), as authorized after the independent review of revision 1 at `7ba6f53eaa2adae959ca098d3693baa57259c5f2`. |
| Design documents | `101` (policy, §3.1 added), `102` (analysis and design, revision 2), `102A` (generated appendices, E and F added), `08` §4 (decision register) |
| Not done, by instruction | AO-1B not started. CRB not implemented. No application-level architectural change, no Prisma schema change, no migration, no change to historical migrations, no trigger, no release-tooling change. No production connection or credential; the operator's restored database was not read or modified. R1 not executed; none of the 14 pending migrations executed against a restored or production database. No infrastructure or environment change, no deployment, PR #1 not merged, `main` not modified, no security check weakened or bypassed. |

## 1. Executive summary

- **Task A.** `semver` 7.7.4 → 7.8.6 in `backend/package-lock.json` only (lockfile-only update within the existing ranges of both dependants; no override, no other package changed). The advisory GHSA-rfgr-cjwv-66j6 no longer appears; the frontend was not affected. Details §17, CI §18.
- **Task B.** Revision 2 applies the product owner's 18 decisions. The four structural consequences:
  1. **AO-D13 rejected → no trigger of any kind on an existing table, and therefore no foreign key touching an existing table.** A PostgreSQL FK installs internal triggers on both tables (verified on 18.3 and 16.15). Revision 1's 4 "kept" FKs, its 3 designed FKs to existing tables and the FK `financial_records.batchId` (wrongly called new → new) are all removed. FKs exist only between new tables (10).
  2. **The protected compatibility rollback build (CRB)** is the rollback architecture: `1a0280f` plus an enumerated patch set (both lock sources, fail closed, tenant isolation, private-note and stage-note confidentiality, no start-up writes, safe jobs, epoch handshake). The plain `1a0280f` image is never an approved target.
  3. **Extension payroll locks stay disabled.** Keeping the plain image off the database is possible only through platform permissions and operations on the current hosting; per the product owner's rule they therefore cannot be enabled until a safe alternative is approved. Existing payroll protection is not weakened.
  4. **Concurrency corrected:** keys before the decision and a recheck after (first-lock race removed); `FOR SHARE` plus write-point revalidation instead of `FOR KEY SHARE` for tenant ownership.
- **Inventory:** 24 new tables, 20 new nullable columns on 6 existing tables, 5 CHECKs and 5 indexes on new columns, 10 FKs (new → new), 84 application-enforced references, 0 triggers, rules, policies or functions.
- **Gate:** 66 negative controls (46 kept or revised, 20 new). Every AO-1 test and control is **designed and pending**; none is implemented or executed.
- **Open decisions:** AO-D19 … AO-D24 (§16).

## 2. AO-D1 … AO-D18: final status

| Id | Decision | Applied in |
|---|---|---|
| AO-D1 | APPROVED WITH CONDITIONS: read-only baseline from the restored local backup by the operator in a later authorized phase (AO-1B2); production ownership, ACLs, grants, roles and unavailable metadata UNVERIFIED; no production connection | `102` §0.7, §14 |
| AO-D2 | APPROVED OPTION B: `release_migration_history`; `_prisma_migrations`, checksums and files preserved; nothing marked applied | `102` §5.1 |
| AO-D3 | CONDITIONALLY APPROVED: application-level RI with complete coverage, concurrency, tenant isolation, transactions, residual limits | `102` §4.4.3, §8.3, §17 |
| AO-D4 | APPROVED OPTION B: `vehicle_notifications`; no ENUM change; no COMPLIANCE | `102` §12 |
| AO-D5 | CONDITIONALLY APPROVED: O3; O2 rejected; the 4 retained FKs assessed in the full inventory (result: not created); no blanket approval | `102` §4.3, §4.4; `102A` F |
| AO-D6 | APPROVED: orphan inventory in protected evidence; exact identities; nothing corrected | `102` §8.2 |
| AO-D7 | APPROVED: review history preserved; 409 with a localized message | `102` §12 |
| AO-D8 | APPROVED: `employment_contract_termination_links`; `employment_contracts` untouched | `102` §4.6 |
| AO-D9 | APPROVED: BD-41-B; legacy global locks for historical orphans only; platform-only; unknown ownership fails closed | `102` §9.3 |
| AO-D10 | REQUIRES REDESIGN → protected compatibility rollback architecture | `102` §9.6, §9.7, §16 |
| AO-D11 | APPROVED WITH CONDITIONS: `CONCURRENTLY`, approved indexes only, recovery, ownership verification, retries, INVALID detection | `102` §11.9 |
| AO-D12 | APPROVED: accurate Prisma modelling of production-only objects; Prisma limits documented | `102` §7.3 |
| AO-D13 | EXPLICITLY REJECTED: no triggers, rules, policies or interception mechanisms on existing tables; F1 is a rejected historical alternative | `101` §3.1; `102` §9.9 |
| AO-D14 | APPROVED WITH CONDITIONS: separate private tables and storage; privacy at creation; explicit publication creating a separate public record | `102` §4.5 |
| AO-D15 | APPROVED OPTION B: `notification_email_deferrals`; no early delivery during a CRB rollback | `102` §4.7 |
| AO-D16 | CONDITIONALLY APPROVED: minimum snapshot, field by field, no PII duplication | `102` §4.4.4 |
| AO-D17 | REJECTED AS PROPOSED: no name restriction; the CRB removes the photo deletion and every destructive start-up operation | `102` §11.8, §16.3 |
| AO-D18 | APPROVED: no overlap of incompatible versions; technically enforced between approved builds and verified | `102` §16.4, §16.5 |

## 3. Revision 1 → revision 2 correction matrix

The full matrix (24 rows, with locations and tests) is `102` §18. Summary:

| # | Revision 1 | Revision 2 |
|---|---|---|
| C2-1 | F1 write fence recommended (subject to AO-D13) | rejected; historical record only (`102` §9.9) |
| C2-2 | 4 FKs to existing tables kept, + `financial_records.batchId`, + 3 designed | none: FKs only between new tables (R-FK-1) |
| C2-3 | digest ledger FK target `notification_subject_ledger` | `notification_dedup_ledger` (from the SQL) |
| C2-4 / C2-5 | 16-row FK list | 94-row relationship inventory, reconciled with all 32 FK clauses of the 14 migrations |
| C2-6 / C2-7 | F2 build supplementary; plain image tolerated | CRB primary; plain image never approved; extension locks disabled |
| C2-8 | fast path before keys (first-lock race) | keys first, recheck after keys, linearization at commit |
| C2-9 | unlock deleted a lock referenced by RESTRICT events | locks released, never deleted |
| C2-10 | `FOR KEY SHARE` | `FOR SHARE` + tenant authorization key + revalidation |
| C2-11 … C2-14 | private stage notes "pre-existing"; automatic conversion copy; publication and caches under-specified | CRB filters; no automatic copy (AO-D21); explicit publication; `no-store` and short-lived links |
| C2-15 | start-up writes "no-ops"; name restriction | complete start-up inventory; CRB has no start-up write; no name restriction |
| C2-16 … C2-24 | deferral release, snapshots, NCs, test status, phases, private-note and termination-link FKs, vehicle columns, generator defect | corrected as listed in `102` §18 |

## 4. Complete proposed database object inventory

Generated in `102A` E from `expected-schema.json`, the production-shaped catalog and the revision-2 design data (`evidence/ao-1a/tools/ao_rev2_inventory.py`): every table with its fields (E.1), every new column (E.2), every new constraint and index on an existing table with its disposition (E.3), and the other objects (E.4).

| Kind | Count |
|---|---|
| New tables | 24 (312 fields) |
| New columns on existing tables | 20 (on 6 tables); 4 withdrawn |
| New CHECK constraints on existing tables (new columns only) | 5 |
| New indexes on existing tables (new columns only) | 5 |
| Objects of the 14 migrations not created (FKs on existing tables 2, mixed objects 2, withdrawn with their columns 2) | 6 |
| New independent ENUM | 1 (`DocumentProcurementStatus`) |
| FKs (all new → new, RESTRICT/RESTRICT) | 10 |
| Triggers, rules, policies, functions, views, sequences, grants, roles, owner changes | 0 |

## 5. Exact count of new tables: **24**

12 re-issued from the 14 pending migrations: `appointments`, `appointment_events`, `document_procurements`, `document_requirement_refs`, `financial_batches`, `notification_dedup_ledger`, `notification_digest_items`, `notification_digest_runs`, `notification_subject_ledger`, `profile_note_reminders`, `profile_note_reminder_events`, `role_permission_changes`.
9 designed in revision 1: `private_profile_notes`, `private_profile_note_attachments`, `private_profile_note_events`, `employment_contract_termination_links`, `notification_email_deferrals`, `vehicle_notifications`, `attendance_period_locks`, `attendance_period_lock_events`, `release_migration_history`.
3 designed in revision 2: `release_compatibility_epochs`, `release_control_events`, `application_instances`.

## 6. Exact count of new columns on existing tables: **20 on 6 tables**

All nullable, without default, NULL in every pre-existing row, none with a database FK:
- `documents` (3): `notificationsMuteReason`, `notificationsMutedAt`, `notificationsMutedById`;
- `document_types` (1): `expiryReminderDays`;
- `financial_records` (1): `batchId`;
- `notification_email_outbox` (4): `claimToken`, `claimedAt`, `documentId`, `eventClass`;
- `profile_note_attachments` (2): `deletedAt`, `deletedById`;
- `profile_notes` (9): `deletedById`, `originalOwnerId`, `originalOwnerType`, `sourceStageNoteId`, `sourceType`, `workflowAssignmentId`, `workflowProgressId`, `workflowStageId`, `workflowStageName`.

Withdrawn (4): `profile_notes.isPrivate`, `employment_contracts.terminationDocumentId`, `notification_email_outbox.notBefore`, `notification_email_outbox.deferredReason`.

## 7. Complete FK / application relationship matrix

The complete matrix is `102A` F: **94 references**, one row each, with child table.column, parent table.column, kind (new/existing), type compatibility, child nullability, mechanism, ON DELETE, ON UPDATE, legacy hard-delete paths (counted from git at `1a0280f` and at the RC), legacy update paths of the parent, historical retention, tenant ownership source, concurrency protection, rollback compatibility, disposition (revision 1 → revision 2) and required tests.

| Mechanism | Count | Kinds |
|---|---|---|
| FK (new → new, RESTRICT/RESTRICT) | 10 | N→N |
| O3 (application-enforced) | 51 | N→E, E+→N, E+→E |
| O3-poly (polymorphic owner) | 5 | N→E |
| O3-actor (authenticated caller) | 28 | N→E, E+→E |

Approved FK list: `appointment_events.appointmentId` → `appointments`; `notification_digest_items.ledgerId` → `notification_dedup_ledger`; `notification_digest_items.runId` → `notification_digest_runs`; `profile_note_reminders.privateNoteId` → `private_profile_notes`; `profile_note_reminder_events.reminderId` → `profile_note_reminders`; `private_profile_note_attachments.noteId` and `private_profile_note_events.noteId` → `private_profile_notes` (composite with `tenantId`); `attendance_period_lock_events.lockId` → `attendance_period_locks`; `release_control_events.epoch` and `application_instances.epoch` → `release_compatibility_epochs`.

Reconciliation (`102A` F.2, F.3), enforced by the generator (it exits non-zero on a mismatch):
- the 14 migrations contain **32** FK clauses: 10 already exist in production (conditional DDL of the excluded `saas_p7a_1`, unchanged), 4 are new → new (kept), 18 touch a pre-existing table (not created: 17 O3, 1 withdrawn with its column);
- revision 1 kept 5 of those 18 (the original 4 + `financial_records.batchId`) and designed 3 more; revision 2 creates none;
- every reference-like column of the 24 tables and 20 columns is either in the inventory or a listed non-reference (14, each with its reason); unmatched: 0.

## 8. Payroll concurrency design

`102` §9.8. Every payroll write (new application and CRB) computes its OLD ∪ NEW (employee, month) tuples, locks rows in a global order (agencies → employees → target rows), re-reads and retries on change, takes the **shared** tenant-month and employee-month keys (never skipped), **rechecks** both lock sources with fresh statements, writes and commits. Lock creation and release take the **exclusive** key, recheck (activation state, duplicates, attribution), write and commit. Linearization: at commit, while the keys are held. READ COMMITTED is asserted at runtime. Coverage includes moves, cross-month date changes, deduction dates, attendance documents, conversion, employee hard delete, transfers, bulk; restore and cleanup are disabled; no job or start-up path writes payroll rows. 14 deterministic two-transaction tests are designed (first lock of a month in both orders, release, concurrent edits, moves, transfers, cross-month, bulk, fail-closed read error, 1,000 randomized interleavings).

## 9. Protected compatibility rollback architecture

`102` §16. CRB = `1a0280f` + patch set P-1 … P-11 (combined lock enforcement and fail closed; tenant isolation and authorization; private notes and storage; historical orphans; no start-up writes; deferred e-mails wait; private stage notes filtered; security backports per AO-D22; jobs only when write-open; epoch handshake; tolerance of all additive structures). Approved builds pass `READINESS` (read-only) → `HANDSHAKE` (own revision approved for the current epoch; no live process of another epoch, by session advisory-lock probe; no unknown session of the application role) → `WRITE_CLOSED` → `WRITE_OPEN` only after `WRITES_ENABLED`, with a 30 s watchdog. Release metadata: `release-compatibility.json`, `release_compatibility_epochs`, `release_control_events`, `application_instances`.

**Feasibility on the current hosting (`102` §16.6, §16.7):** everything concerning approved builds is technically enforceable. Preventing the plain `1a0280f` image (or any unapproved build) from being deployed is **not**: the app is built from GitHub source on DigitalOcean App Platform without image digests, deployments are manual, and no database mechanism may refuse it. That rests on platform permissions and operations (AO-D23). Hence extension payroll locks remain disabled (§9.7 of `102`), with the activation evidence package of `102` §16.8 for a later decision (AO-D20).

## 10. Legacy start-up safety assessment

`102` §11.8: 16 start-up actions of `1a0280f` (S-0 … S-15), including `prisma migrate deploy`, schema healing, ENUM additions, constraint and index drops, the deduction back-fill INSERT, seed and settings inserts, the phantom-photo DELETE, boot-time job runs and the version-watcher notification to all users. **The CRB removes every start-up write**; readiness is read-only and stops the process on failure; legitimate "profile photo" documents are preserved and no name is restricted. The plain image remains destructive on start-up (S-7, S-10, S-14) and is never approved.

## 11. Updated gate

`102` §11: inputs (`ao-spec.json` with the relationship inventory and no exception class; `release-compatibility.json`); static review refusing any trigger, rule, policy, function, view, event trigger, RLS, any FK touching a pre-existing table, mixed objects, privilege statements; execution checks adding trigger and FK identity (internal triggers included), relationship-inventory reconciliation and the CRB start-up replay; kept: SHA-256 fingerprints, microseconds, orphan identity, no auto-population, immutable migration records and definitions, no production credentials in CI, synthetic databases, fail closed, no bypass.

## 12. Updated negative controls

66 in total (`102` §11.5). Revised: AO-NC-24 (any trigger on a pre-existing table, no exception), AO-NC-25 (any new function, rule, policy or event trigger), AO-NC-46. New AO-NC-47 … AO-NC-66: FK to `tenants` (internal triggers); incompatible legacy image as a target; CRB without combined lock enforcement; overlap of epochs; start-up deletion; start-up insertion; first-lock race; unauthorized tenant ownership change; cross-tenant relationship; private stage-note disclosure; premature deferred delivery; unexpected FK on an existing table; relationship inventory mismatch; O3 write path without the helper; unapproved snapshot field; application start-up write; unsafe restore; writes before activation; extension lock while not activated; bypass flag.

## 13. Revised test plan

`102` §14.2: T-1 … T-26 (T-22 tenant and authorization concurrency, T-23 cross-tenant negatives, T-24 stage notes and conversion, T-25 vehicle notifications, T-26 release control are new; T-13 … T-17 rewritten for the CRB). Status taxonomy `102` §11.11 (designed / implemented / executed / passing / pending): **all designed, all pending.** No proposed test is presented as executed.

## 14. Revised phases

`102` §14.1: AO-1B1 gate foundation (tier S) → AO-1B2 operator tier-R baseline ∥ AO-1B3 Prisma mapping → AO-1C additive migrations → AO-1D1 new-application adapters ∥ AO-1D2 CRB → AO-1E1 deployment protection → AO-1E2 full validation → AO-1F production (DB-07) → AO-1G extension-lock activation (later, AO-D20). Each phase lists scope, dependencies, inputs, deliverables, allowed file changes, prohibited operations, validation, completion criteria and rollback implications, and needs its own authorization.

## 15. Remaining risks and limitations

`102` §13.1 (R-1 … R-17). Most significant:
- R-3: SEC-35 stays unresolved in production while extension locks are disabled.
- R-10, R-12: the plain `1a0280f` image is destructive at start-up and cannot be technically excluded on the current hosting; exclusion is operational.
- R-2: all references to existing tables are application-enforced; direct SQL and the plain image bypass them.
- R-15: the CRB is a second code line to maintain.
- R-16: the epoch liveness probe needs session connections (no transaction-mode pooler).
- R-1: production ownership, ACLs and roles remain UNVERIFIED.
- Outside AO-1: the intermittent `AGG-PAGINATION-01` failure (employee paging without a unique tie-breaker, pre-existing, doc `100` §18 item 9) can fail a gate run; fix awaiting a decision (§18).

## 16. Unresolved product-owner decisions

| Id | Question | Recommendation |
|---|---|---|
| AO-D19 | Does AO-D13 cover FK internal triggers on existing tables? | yes (the design assumes it) |
| AO-D20 | Extension payroll locks | keep disabled; activation only with `102` §16.8 and explicit acceptance of the residual risk |
| AO-D21 | Historical stage notes at conversion | by reference, no copy |
| AO-D22 | CRB security scope | compatibility patches + the fixes the CRB needs for its own guarantees |
| AO-D23 | Immutable digest-pinned images | registry + deploy by digest; `deploy_on_push` off; restricted rights |
| AO-D24 | Confirm UNVERIFIED production facts before AO-1F | separate DB-07 authorization |

## 17. Task A results (semver GHSA-rfgr-cjwv-66j6)

Commit **`c3bfe84`** `fix(security): remediate semver GHSA-rfgr-cjwv-66j6` (separate, pushed before this documentation commit).

**Dependency tree before** (`npm ls semver --all`):

| Tree | Path | Version |
|---|---|---|
| backend (prod) | `@nestjs/jwt@10.2.0` → `jsonwebtoken@9.0.2` (`semver ^7.5.4`) | **7.7.4** (vulnerable) |
| backend (dev) | `@nestjs/cli@10.4.9` → `fork-ts-checker-webpack-plugin@9.0.2` (`semver ^7.3.5`) | **7.7.4** (same hoisted copy) |
| frontend (root) | `@vitejs/plugin-react@4.7.0` → `@babel/core@7.29.17` | 6.3.2 (outside `>=7.0.0 <7.8.6`) |

**After:** both backend paths resolve to the single hoisted **`semver@7.8.6`**; the frontend tree is unchanged.

**Change.** The smallest one possible: a lockfile-only update of `node_modules/semver` in `backend/package-lock.json` (version, `resolved` and `integrity`: 3 lines). Both dependants' declared ranges already admit 7.8.6, so no `overrides` entry, no `package.json` change and no other package moved. No `npm audit fix` (forced or not). Node 22 / npm 10.9.9 and `lockfileVersion` 3 unchanged. `dependency-residuals.json`, the audit thresholds and the audit script unchanged (the advisory was **not** added as a residual). `release-manifest.json` records no lockfile hash, so no integrity metadata needed updating.

**Behaviour checks** (isolated, scratch directory):
- The `semver.satisfies` calls `jsonwebtoken` makes (Node-version ranges `>=15.7.0`, `^6.12.0 || >=8.0.0`, `>=16.9.0`) against 9 Node versions: 27 comparisons, identical results on 7.7.4 and 7.8.6.
- `jsonwebtoken` 9.0.2 with 7.8.6: HS256 sign/verify, wrong secret refused, `alg: none` refused, algorithm allow-list enforced, expiry, audience, RS256, PS256, RSA public key used as an HS256 secret refused: all pass.

**Clean install and full release gate** (`backend/scripts/ci/release-gate.sh all`, synthetic local fixtures, PostgreSQL 18.3; no production system or data): every step exit 0.

| Step | Result |
|---|---|
| 01 install (`npm ci`, both trees) | exit 0 |
| 02 – 05 backend and frontend `tsc` / build | exit 0 |
| 06 static checks · 07 mutation body · 08 self-tests | exit 0 |
| 09 security suite | 855 declared / 855 executed; **852 PASS / 0 FAIL / 0 XFAIL / 0 XPASS / 3 OBSERVED**; runner exit 0 |
| 09b Profile B | 98 / 98 PASS |
| 10 legacy harnesses | all PASS (exit 0) |
| 11 migrations | exit 0 (release-migrate install, verify, status; re-install refused) |
| 12 browser acceptance | phases 2 – 6: 14 + 33 + 19 + 14 + 17 pass, 0 fail |
| 13 backup / restore drill | 11 / 11 checks pass |
| 14 private storage | pass |
| 15 dependency audit | **OK, no undocumented advisory** |
| 16 evidence | exit 0 (local `gate-evidence/` deleted, not committed) |

**Audit counts** (from the gate, before = CI run 49815315176 on `7ba6f53`):

| Tree | Before | After |
|---|---|---|
| frontend full / runtime | 0 / 0 | 0 / 0 |
| backend full | 28 (high 2, moderate 23, low 3) incl. GHSA-rfgr-cjwv-66j6 | **27** (high 2, moderate 22, low 3) |
| backend runtime | 17 (high 1, moderate 16) incl. GHSA-rfgr-cjwv-66j6 | **16** (high 1, moderate 15) |

**Remaining findings:** the 25 OPEN residuals already documented in `dependency-residuals.json` and doc 71 (adm-zip, qs, glob, file-type, ajv, uuid, `@nestjs/core`, dev-only minimatch, tmp, webpack) plus the documented `multer` 1.x line. None is new, none was changed, and no unrelated new advisory was found, so no scope extension is requested.

## 18. GitHub Actions results

Workflow `release-gate` (16 gate steps; PostgreSQL 16.16 in CI). Actual results:

| Head | Run | Event | Result | Failed step | Detail |
|---|---|---|---|---|---|
| `7ba6f53` (revision 1) | 49815326602 | `pull_request` | **failure** | 15 dependency audit | `NEW advisory GHSA-rfgr-cjwv-66j6 semver` (backend-full, backend-runtime); all other steps passed |
| `7ba6f53` (revision 1) | 49815315176 | `push` | **failure** | 15 dependency audit | as above; steps 1 – 14 and 16 passed |
| **`c3bfe84`** (Task A) | 49827970337 | `pull_request` | **success** | none | every step passed: security suite 852 PASS / 0 FAIL / 0 XPASS / 3 OBSERVED; Profile B 98/98; legacy harnesses; migrations; browser phases 2 – 7a all pass; backup/restore 11/11; private storage; **dependency audit OK** (backend full 27, runtime 16; frontend 0; no undocumented advisory) |
| **`c3bfe84`** (Task A) | 49827956607 | `push` | **failure** | 9 full HTTP security suite | 851 PASS / **1 FAIL** / 3 OBSERVED: `AGG-PAGINATION-01` ("pages yielded 8 distinct rows, total 9"); steps 10 – 15 skipped after the failure |

**The `push` failure on `c3bfe84` was not bypassed, re-run or suppressed.** Analysis:
- `AGG-PAGINATION-01` pages `GET /employees?limit=1&page=n&sortBy=createdAt` one row at a time. `employees.service.ts` orders by `createdAt` alone. The 13 fixture employees are created one after another with millisecond timestamps, so ties are possible, and with `OFFSET` paging PostgreSQL may return tied rows in a different order on each query: a row can repeat while another is skipped.
- It is a **pre-existing, intermittent defect**, already recorded in doc `100` §14.2 and §18 item 9 ("Pre-existing finding (not fixed, out of scope) … the proposed fix, `id` as a tie-breaker, needs separate approval"). The identical failure ("8 distinct rows, total 9") occurred in a local run on 2026-12-13, before this change.
- It is unrelated to Task A. `semver` is used only by `jsonwebtoken` (Node-version checks) and the dev-time type-checker plugin, not by pagination. The same commit passed the suite in the `pull_request` run and in the local gate (852 / 0).
- **Decision requested (not done, outside the authorized scope):** approve a separate, narrowly scoped fix adding a unique tie-breaker (`id`) to the employee list ordering (and any other `OFFSET`-paged list with a non-unique sort key), or accept the flake as documented. Until then, a gate run can intermittently fail on this test.

**Decision and follow-up (2026-12-16).** The product owner approved the paging fix. Separate commit `fix(employees): deterministic list paging with id tie-breaker`: `employees.service.ts` `findAll` orders by `[{ <sortBy>: dir }, { id: dir }]`. This is a query-only change, with no schema, index or migration change (additive-only policy unaffected), and the API contract is unchanged. Reproduced deterministically on PostgreSQL 18.3 and 16.15 (`evidence/paging-tiebreak/`): with ties, `createdAt` alone yields 8 distinct rows of 9 (one repeated, one skipped); with `id` all 9. A heuristic scan finds 42 other `OFFSET`-paged queries without a unique last sort key (documents, applicants, users, finance, recycle bin, logs and others: `evidence/paging-tiebreak/other-offset-paged-queries.txt`). They were **not changed** in that commit (outside the approved scope).

**Follow-up (2026-12-16): the product owner approved fixing the other paged lists.** Separate commit `fix(lists): deterministic paging with id tie-breaker for all paged lists`. Findings and changes:
- A re-scan that parses each `findMany(...)` argument (the first scan used a 600-character window) finds **41** `skip`-paged queries, 39 without a unique last key. The first scan listed 3 queries that are not paged and missed 1 that is.
- **Change:** each of the 39 now ends its `orderBy` with `id`, in the direction of the primary key (`[{ <field>: dir }, { id: dir }]`, or `{ id }` appended to an existing array). This covers agencies, applicants, candidate delete requests, attendance, backups, compliance alerts, documents, finance, job ads (2), audit logs (2), notifications (3 branches), the recycle bin (17 entity types), tenants, users, vehicles, maintenance records, work permits and visas.
- **Agency users and agency employees** had no `orderBy` at all. They now use creation order, then `id`. This is a visible but deterministic change: their order was undefined before.
- **Recycle bin "all types" view:** its 17 per-type top-50 fetches end with `id`, and the in-memory sort before `slice()` breaks ties by entity type, then `id`.
- **Not changed:** the three report-engine raw-SQL pagers. Appending `id` is invalid with `GROUP BY` and not unique with one-to-many joins, so they need their own design and decision. Design proposal (2026-12-17): `104`, decisions RP-D1 … RP-D8, not implemented.
- **Verification:** every changed query shape (40) ran through the application's Prisma client against a throwaway PostgreSQL 16.15 database installed with `release-migrate install`, and each generated `ORDER BY` ends in `"id"`. The comparator was checked on 400 shuffled tied inputs (identical output). Full local release gate run.
- Evidence: `evidence/paging-tiebreak/other-offset-paged-queries.txt` (inventory and status), `prisma-order-check-result.txt`.

The runs of the documentation commit of this revision are reported in the PR description and in the final report (this file cannot record the result of its own commit).

## 19. Changed files and commit SHAs

| Commit | Message | Files |
|---|---|---|
| `c3bfe84` | `fix(security): remediate semver GHSA-rfgr-cjwv-66j6` | `backend/package-lock.json` |
| documentation commit (SHA in the PR description and the final report; a commit cannot contain its own SHA) | `docs(release): AO-1A revision 2, strict additive-only architecture and protected compatibility rollback` | see below |

Files of the documentation commit:
- `docs/software2-improvements/101-ADDITIVE-ONLY-DATABASE-POLICY.md`: new §3.1 (AO-D13 verbatim, R-FK-1, AO-D17), §4, §5 items 3, 5, 5a.
- `docs/software2-improvements/102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md`: revision 2 (§0.8, §4.3 – §4.8, §9, §11, §13, §14, new §16 – §18).
- `docs/software2-improvements/102A-AO-1A-APPENDICES.md`: regenerated; new E and F; B.1, C.1, C.2 with revision-2 dispositions.
- `docs/software2-improvements/103-AO-1A-REVISION-2-REPORT.md`: this report (new).
- `docs/software2-improvements/08-OPEN-BUSINESS-DECISIONS.md`: §4, PO decisions AO-D1 … AO-D18 and open AO-D19 … AO-D24.
- `docs/software2-improvements/PROGRESS.md`: §6.16 and change log.
- `docs/software2-improvements/evidence/ao-1a/tools/generate_appendix.py`: sections E and F, FK reconciliation, revision-2 dispositions.
- `docs/software2-improvements/evidence/ao-1a/tools/ao_rev2_inventory.py`: design data of the inventory (new).
- `docs/software2-improvements/evidence/ao-1a/rev2/`: `fk-internal-triggers.sql`, `fk-internal-triggers-result.txt`, `session-visibility-and-epoch-probe-result.txt` (new).
- `AGENTS.md`, `CLAUDE.md`: minimal rule updates (no trigger, rule or policy on existing tables, an FK counts; FKs only between new tables; `FOR SHARE` + revalidation; plain `1a0280f` is not a rollback target; extension locks disabled).

Not changed: application code, Prisma schema, migrations (historical or new), release tooling, CI workflow, `dependency-residuals.json`, `backend/reports/`, `main`. PR #1 remains open, draft and unmerged.
