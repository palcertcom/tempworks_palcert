# PROGRESS — TempWorks Software 2 Improvements

| Item | Value |
|---|---|
| Baseline | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Branch | `claude/tempworks-software2-improvements` |
| Current phase | **Phase 1.0-R (corrective slice after the independent review of Phase 1.0) delivered; stopped. Awaiting independent review and explicit product-owner authorization before Phase 1.1-A (`14`).** |
| Last updated | 2026-12-04 |

Status columns:
- **Phase 0 status:** the classification from `02`.
- **Implementation:** Not started / In progress / Done.
- **Review:** Not reviewed / In review / Changes requested / Approved.
- **PO approval:** Pending / Approved / Rejected (with date).
- **Test evidence:** an executed command and its result, or "—" while nothing is implemented. Evidence is never reported for tests that were not executed.

## 1. Phase tracker

| Phase | Scope | Status | Commits | PR | Review | PO approval |
|---|---|---|---|---|---|---|
| 0 | Repository audit and requirements validation | **Done (documentation only)** | `14e0fa5` | Draft PR #1 to `main` | Conditional GO (independent review) | Pending |
| 1.0 | Production-like security test infrastructure (no application change) | **Done; stopped** | `24313c0`, `117c7b2`, `6b6ae88`, docs commits (§5) | Draft PR #1 (same branch) | Not reviewed | Pending |
| 1.0-R | Review corrections REV-009 … REV-014 (runner, harness, DB safety, approval tests, coverage, fixture integrity); SEC-27 plan | **Done; stopped** | `9ee5c97`, `01b9b67`, `1062f2c`, `5713bce`, `6dcd78f`, `f6f6618`, docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | Pending |
| 1.1-A | Authentication and session security (SEC-27, SEC-23, SEC-12): **proposal only** (`14`) | Not started (**not authorized**) | — | — | — | Pending (BD-11, BD-02, BD-43) |
| 1.1+ | Other security and tenant-isolation fixes | Not started (**not authorized**) | — | — | — | Pending |
| 2 | Core bug fixes | Not started | — | — | — | Pending |
| 3 | Document management | Not started | — | — | — | Pending |
| 4 | Workflow and notes | Not started | — | — | — | Pending |
| 5 | Notification engine | Not started | — | — | — | Pending |
| 6 | New features and enhancements | Not started | — | — | — | Pending |
| 7 | Final system validation | Not started | — | — | — | Pending |

## 2. Requirement tracker

| ID | Title | Phase 0 status | Target phase | Blocking decisions | Implementation | Commits | Test evidence | Review | PO approval |
|---|---|---|---|---|---|---|---|---|---|
| TW-001 | Fix Document Search | `CONFIRMED_BUG` | 2 | BD-15, BD-16 | Not started | — | — | Not reviewed | Pending |
| TW-002 | Candidate Entity Filter | `NEW_FEATURE_REQUIRED` | 3 | BD-17 | Not started | — | — | Not reviewed | Pending |
| TW-003 | Document Navigation Context | `NEW_FEATURE_REQUIRED` | 3 | BD-18 | Not started | — | — | Not reviewed | Pending |
| TW-004 | Document Preview During Editing | `NEW_FEATURE_REQUIRED` | 3 | BD-19 | Not started | — | — | Not reviewed | Pending |
| TW-005 | Required Documents Tracking | `PARTIALLY_IMPLEMENTED` | 3 | BD-20 | Not started | — | — | Not reviewed | Pending |
| TW-006 | Contract Attachment Integration | `PARTIALLY_IMPLEMENTED` | 2 (bug) / 3 (integration) | BD-21 | Not started | — | — | Not reviewed | Pending |
| TW-007 | Expired Document Counter | `CONFIRMED_BUG` | 2 | BD-22 | Not started | — | — | Not reviewed | Pending |
| TW-008 | Archived Document Management | `PARTIALLY_IMPLEMENTED` | 3 | BD-23 | Not started | — | — | Not reviewed | Pending |
| TW-009 | Document Approval Improvements | `CONFIRMED_BUG` | 2 (owner bug) / 3 (revert) | BD-24 | Not started | — | — | Not reviewed | Pending |
| TW-010 | Default Employee Filters | `PARTIALLY_IMPLEMENTED` | 2 | BD-05, BD-25 | Not started | — | — | Not reviewed | Pending |
| TW-011 | Employee Status Filter | `CONFIRMED_BUG` | 2 | BD-26 | Not started | — | — | Not reviewed | Pending |
| TW-012 | Emergency Contact | `NEW_FEATURE_REQUIRED` | 2 | BD-27 | Not started | — | — | Not reviewed | Pending |
| TW-013 | Job Categories | `PARTIALLY_IMPLEMENTED` | 2 | BD-28 | Not started | — | — | Not reviewed | Pending |
| TW-014 | Full-Name Search | `CONFIRMED_BUG` | 2 (after the Phase 1 scope fix SEC-04) | BD-16, BD-29 | Not started | — | — | Not reviewed | Pending |
| TW-015 | Workflow Main Page Notes | `PARTIALLY_IMPLEMENTED` | 4 | BD-30 | Not started | — | — | Not reviewed | Pending |
| TW-016 | Workflow Stage Transition | `PARTIALLY_IMPLEMENTED` | 4 | BD-13, BD-31 | Not started | — | — | Not reviewed | Pending |
| TW-017 | Centralized Profile Notes | `PARTIALLY_IMPLEMENTED` | 4 | BD-32 | Not started | — | — | Not reviewed | Pending |
| TW-018 | Notes Preservation | `CONFIRMED_BUG` | 4 | BD-33 | Not started | — | — | Not reviewed | Pending |
| TW-019 | Note Reminders | `NEW_FEATURE_REQUIRED` | 6 | BD-34 | Not started | — | — | Not reviewed | Pending |
| TW-020 | Candidate Appointments | `NEW_FEATURE_REQUIRED` | 6 | BD-35 | Not started | — | — | Not reviewed | Pending |
| TW-021 | Weekend Notification Restrictions | `NEW_FEATURE_REQUIRED` | 5 | BD-36 | Not started | — | — | Not reviewed | Pending |
| TW-022 | Expiry Notification Periods | `PARTIALLY_IMPLEMENTED` | 5 | BD-37 | Not started | — | — | Not reviewed | Pending |
| TW-023 | Document-Level Notification Controls | `PARTIALLY_IMPLEMENTED` | 5 (AD-1 fix in 2) | BD-38 | Not started | — | — | Not reviewed | Pending |
| TW-024 | Workflow Tenant Scope | `CONFIRMED_BUG` | 1 | BD-01, BD-06 | Not started (baseline tests only) | — | Phase 1.0: 14 workflow defects reproduced as XFAIL (`10` §3.4) | Not reviewed | Pending |
| TW-025 | Document Tenant Scope | `CONFIRMED_BUG` (code); incident root cause NOT_YET_VERIFIED | 1 | BD-01…BD-05, BD-08…BD-11 | Not started (baseline tests only) | — | Phase 1.0: document-path defects reproduced (`10` §4.1); root cause not established (`10` §4.3) | Not reviewed | Pending |
| TW-026 | Bulk Non-Attendance Transactions | `BUSINESS_CLARIFICATION_REQUIRED` | 6 (bugs in 2 / security gating in 1) | BD-39…BD-42 | Not started | — | — | Not reviewed | Pending |

## 3. Security register tracker (from `04` §4)

| ID | Severity | Target phase | Status | Commits | Test evidence | Review |
|---|---|---|---|---|---|---|
| SEC-01 | Critical (cond.) | 1 | Open | — | 1.0-R: XFAIL ×3 | Not reviewed |
| SEC-02 | Critical | 1 | Open | — | 1.0-R: XFAIL ×9 | Not reviewed |
| SEC-03 | High | 1 | Open | — | 1.0-R: indirect | Not reviewed |
| SEC-04 | High | 1 | Open | — | 1.0-R: XFAIL ×4 | Not reviewed |
| SEC-05 | High | 1 | Open | — | 1.0-R: XFAIL ×6 | Not reviewed |
| SEC-06 | High | 1 | Open | — | 1.0-R: XFAIL ×2 | Not reviewed |
| SEC-07 | High | 1 | Open | — | 1.0-R: XFAIL ×7 | Not reviewed |
| SEC-08 | High (cond.) | 1 | Open | — | 1.0-R: XFAIL ×2 (preview, saved-report run) | Not reviewed |
| SEC-09 | High | 1 | Open | — | 1.0-R: XFAIL ×15 (L1–L9, L11; L10 latent) | Not reviewed |
| SEC-10 | High | 1 | Open | — | 1.0-R: XFAIL ×2 (create, bulk-apply) | Not reviewed |
| SEC-11 | High (business) | 1 (after BD-01) | Open | — | 1.0-R: OBSERVED (BD-01 probes) | Not reviewed |
| SEC-12 | Medium | 1 | Open | — | 1.0-R: XFAIL ×5 | Not reviewed |
| SEC-13 | Medium | 1 + data | Open | — | 1.0-R: OBSERVED (BD-09 probes) | Not reviewed |
| SEC-14 | Medium | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-15 | Medium | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-16 | Medium | 3 (design) / 1 (partial) | Open | — | 1.0-R: XFAIL ×1 (static uploads) | Not reviewed |
| SEC-17 | Medium | 1 (after BD-07) | Open | — | 1.0-R: `12` §3 | Not reviewed |
| SEC-18 | Medium | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-19 | Medium | 1 | Open | — | 1.0-R: OBSERVED (role probe); tenant gates PASS | Not reviewed |
| SEC-20 | Medium | 1 | Open | — | 1.0-R: OBSERVED (BD-01 probe) | Not reviewed |
| SEC-21 | Medium | 1 (mutation routes) | Open | — | 1.0-R: XFAIL ×1 (`deletedAt`) | Not reviewed |
| SEC-22 | Medium | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-23 | Low (cond.) | 1 | Open | — | 1.0-R: XFAIL ×2 | Not reviewed |
| SEC-24 | Low | 1 / 3 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-25 | Low | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-26 | Info | Backlog | Open | — | 1.0-R: not tested | Not reviewed |
| **SEC-27** | **Critical** (new) | 1.1 (first) | Open | — | 1.0-R: XFAIL ×2 | Not reviewed |
| SEC-28 | High (new) | 1 | Open | — | 1.0-R: XFAIL ×7 | Not reviewed |
| SEC-29 | Medium (new) | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-30 | Medium (new) | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-31 | Medium (new) | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |
| SEC-32 | Medium (new) | 1 | Open | — | 1.0-R: XFAIL ×1 | Not reviewed |

| **SEC-33** | High (new, 1.0-R) | 1 | Open | — | 1.0-R: XFAIL ×1 (approval bypass via progress PATCH) | Not reviewed |
| **SEC-34** | Medium (new, 1.0-R) | 1 | Open | — | 1.0-R: XFAIL ×1 (foreign approver configuration) | Not reviewed |

"Open" means the defect is still in the code. Test evidence counts refer to the Phase 1.0-R final run (`13` §1). They count XFAIL **tests** per primary SEC id (79 tests → 27 findings), not vulnerabilities. A fix closes an entry only when its XFAIL tests become PASS (`04` §7). Functional defect found in 1.0-R: **FUNC-01**, the candidate picker route is shadowed (`13` §10).

## 4. Phase 0 evidence log

| Date | Activity | Evidence | Executed? |
|---|---|---|---|
| 2026-12-04 | Repository verification (origin, branches, baseline = `origin/main`, clean tree, CI workflows) | `03` §1 | Yes |
| 2026-12-04 | Branch `claude/tempworks-software2-improvements` created from `63527e8` | `git branch` | Yes |
| 2026-12-04 | Architecture review and per-requirement code audit (TW-001…TW-026) | `02`, `03` | Yes (static reading) |
| 2026-12-04 | Validation-pipe probe of compiled controllers (`PATCH /documents/:id`, `POST /auth/login`, `POST /attendance/bulk`) | `07` §5.2 | Yes (in-process, no network) |
| 2026-12-04 | Builds and type checks: frontend build 0; backend tsc 0; backend build 0; frontend tsc impossible (no tsconfig); backend lint 2 (no config) | `07` §2 | Yes |
| 2026-12-04 | 26 static checks: 19 pass, 7 fail (pre-existing) | `07` §3 | Yes |
| 2026-12-04 | Backend validation and scanners: 7 exit 0, `saas:scan:strict` exit 1 (390 findings) | `07` §4 | Yes |
| 2026-12-04 | 29 DB harness scripts on a disposable local fixture (synthetic data): 9 pass, 20 fail (mostly fixture/harness setup) | `07` §6 | Yes |
| 2026-12-04 | `npm audit`: root 3 vulnerabilities (0 critical); backend 43 (2 critical) | `07` §5.1 | Yes |
| 2026-12-04 | GitHub Actions: runs refused (billing) | `07` §7 E-1 | Blocked |
| 2026-12-04 | Tracked `backend/reports/**` restored after the harness runs; Phase 0 commit contains documentation only | `git status` | Yes |

## 5. Phase 1.0 evidence log

| Date | Activity | Evidence | Executed? |
|---|---|---|---|
| 2026-12-04 | Fixture Mode A: `prisma migrate deploy` on an empty DB → exit 1, blocked at `profile_notes` (P3018 / 42P01) | `09` §2.1, `10` §6 MIG-01 | Yes |
| 2026-12-04 | Fixture Mode B (production-shaped): recipe + real `migrate deploy` (0) + real boot (heal 120/120) + canonical seed + security seed | `09` §2.2 | Yes |
| 2026-12-04 | Fixture Mode C (`db push`, diagnostic only) and schema diff C vs B: +615/−10 lines | `09` §2.2, `10` §6 FIX-02 | Yes |
| 2026-12-04 | Production-mode HTTP suite, pilot OFF, runs 1–6. Final: 142 tests, 66 PASS, 65 XFAIL tests (23 distinct findings, not 65 vulnerabilities), 11 OBSERVED, 0 FAIL/XPASS/SETUP_ERROR; `node --test` exit 0; runner exit 0; 0 blocked egress attempts | `10` §1–§2 | Yes |
| 2026-12-04 | Clean-checkout reproduction (`git clone`, `npm ci` 0, `npm run build` 0, runner 0): identical 142 outcomes | `10` §2 | Yes |
| 2026-12-04 | `npm audit` full and runtime trees, root and backend; register of 72 entries; no dependency changed | `11` | Yes |
| 2026-12-04 | Effective role/permission matrix read from the fixture DB; route role lists read from controllers | `12` | Yes |
| 2026-12-04 | Secret scan of test code and all evidence for every generated secret: 0 occurrences | `09` §8 | Yes |
| 2026-12-04 | `backend/reports/**` and all application code unchanged | `git status` | Yes |

### 5.1 Phase 1.0-R evidence log

| Date | Activity | Evidence | Executed? |
|---|---|---|---|
| 2026-12-04 | Pure self-tests (classifier 23, runner 35 + 15 generated, DB safety 6 + 4 LIVE skipped): 69 pass, 0 fail | `13` §3.2, §7.2 | Yes |
| 2026-12-04 | LIVE DB-safety self-tests against the dedicated instance: 10 pass, 0 fail | `13` §4 | Yes |
| 2026-12-04 | R-1 full run: 78 PASS / 78 XFAIL / 2 FAIL / 1 XPASS / 16 OBSERVED; node exit 1; **runner exit 1** (fail-closed behaviour shown). Triage: L10 route shadowed (latent), mass-assignment probe lacked a positive control | `13` §2.1 | Yes |
| 2026-12-04 | R-2 full run on a fresh instance: manifest 175/175; 80 PASS / 79 XFAIL / 16 OBSERVED; 0 FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; 27 distinct findings; fixture `qualified` (post-run proof passed); 0 server egress; node exit 0; runner exit 0 | `13` §1 | Yes |
| 2026-12-04 | R-3 clean clone below a private directory: fixture refused → early, explicit refusal added (`f6f6618`) | `13` §2 | Yes |
| 2026-12-04 | R-4 clean clone at `f6f6618`: `npm ci` 0, build 0, runner 0; identical per-test outcomes to R-2 (0 differences across 175 ids) | `13` §2.2 | Yes |
| 2026-12-04 | Secret scan of all changed/new files and all evidence for every generated secret: 0 occurrences | `09` §8 | Yes |
| 2026-12-04 | `backend/reports/**`, application code, Prisma schema and migrations unchanged | `git status` | Yes |

## 6. Review items (independent review of Phase 0, CONDITIONAL GO)

| Item | Requirement | Where addressed |
|---|---|---|
| REV-001 | `db push` vs production migration path | `09` §2, `10` §6, `07` (E-4 note), `06` §2 |
| REV-002 | Pilot-ON vs pilot-OFF tests | `09` §4, `06` §2 |
| REV-003 | Reproducible commands and sanitized evidence | `09` §7–§8, `10` §2 |
| REV-004 | Confirmed code defects vs unverified incident root cause | `04` §1 item 4 and §3.2, `10` §4 |
| REV-005 | Dependency triage register, no upgrades | `11` |
| REV-006 | TW-026 decision reference | Erratum below |
| REV-007 | Explicit release-blocking criteria | `04` §7, `10` §8 |
| REV-008 | Role/permission compatibility matrix, no role changes | `12` |

**Erratum (REV-006).** The Phase 0 chat summary named **BD-26** as the decision blocking TW-026. That was wrong: TW-026 is blocked by **BD-39 … BD-42** (BD-39 first: finance transactions vs attendance leave types), as the delivery documents (`08` §2, this file §2) already state. BD-26 belongs to TW-011 (employee status filter). No delivery document contained the wrong reference, so no document text changed.

## 6.1 Review items (independent review of Phase 1.0, CONDITIONAL GO, scope Phase 1.0-R)

| Item | Requirement | Where addressed |
|---|---|---|
| REV-009 | Fail-closed runner, manifest reconciliation by id, process handling, cleanup, self-tests | `13` §7; `run.mjs`, `lib/reconcile.mjs`, `lib/run-node-tests.mjs`, `selftest/runner.selftest.mjs` |
| REV-010 | Defect-specific XFAIL; infra/setup errors never count; harness self-tests; corrected "65 XFAIL" wording | `13` §3; `lib/classify.mjs`, `expectations.mjs`; `10` §0–§1 |
| REV-011 | Dedicated disposable instance, verified admin, no PG env/prefix overrides, markers, lock, loopback, egress; negative tests | `13` §4; `09` §0; `lib/pg-instance.mjs`, `lib/lock.mjs`, `selftest/db-safety.selftest.mjs` |
| REV-012 | Independent approval invariants | `13` §5; `tests/07-…` |
| REV-013 | Coverage of L7/L10/L11/L12, report run, attendance bulk, storage, mutation bodies; visible gaps | `13` §6; `12` §7; `tests/07-…`, `tests/08-…` |
| REV-014 | Fixture integrity, modes, qualification, migration backlog | `13` §8; `15` |
| SEC-27 | Phase 1.1-A proposal only | `14` |

## 7. Change log

| Date | Commit | Description |
|---|---|---|
| 2026-12-04 | `14e0fa5` | Phase 0 documentation set `docs/software2-improvements/` (00–08, PROGRESS) |
| 2026-12-04 | `24313c0` | Phase 1.0: fail-closed local fixture and harness libraries (`backend/test/security/lib`, `fixture`) |
| 2026-12-04 | `117c7b2` | Phase 1.0: production-mode HTTP security suite, expectations and runner |
| 2026-12-04 | `6b6ae88` | Phase 1.0: positive controls for three absence probes (outcomes unchanged) |
| 2026-12-04 | `6feca4a` | Docs `09` (infrastructure) and `10` (baseline) |
| 2026-12-04 | `0f7180a` | Doc `11` (dependency triage) |
| 2026-12-04 | `0039fc5`, `99eee53` | Doc `12` (role and tenant access matrix) |
| 2026-12-04 | `867cbc9` | Updates to `04` (SEC-27…32, REV-004 wording, §7 release criteria), `06`, `07`, PROGRESS |
| 2026-12-04 | `9ee5c97` | Phase 1.0-R REV-011: dedicated loopback PostgreSQL instance, identity-verified admin, lock, egress guard |
| 2026-12-04 | `01b9b67` | Phase 1.0-R REV-010: defect-specific expected failures and classifier |
| 2026-12-04 | `1062f2c` | Phase 1.0-R REV-009: manifest reconciliation and fail-closed runner |
| 2026-12-04 | `5713bce` | Phase 1.0-R REV-014: fixture integrity, qualified/blocked areas, extra seed |
| 2026-12-04 | `6dcd78f` | Phase 1.0-R REV-012/013: approval invariants and coverage-gap tests |
| 2026-12-04 | `f6f6618` | Phase 1.0-R REV-011: early refusal when the postgres OS user cannot reach the fixture |
| 2026-12-04 | (this commit) | Docs `13`, `14`, `15`; updates to `04`, `09`, `10`, `12`, PROGRESS |
