# 72 — Phase 7A: Acceptance and Regression Results

**Phase:** 7A — Authorized Engineering Release Readiness (engineering only; authorization date 2026-12-05).
**Code under test:** branch `claude/tempworks-software2-improvements`. The application source is final at `6fe3a5c`. Later commits change only tests, the gate driver, the CI workflow, the restore drill and docs: `0610e4c`, `734dd6a`, `4b604b6`, `500cd9b`, `d63e8d3`, `32b3240`, `f2ed0c5` (BD-08 probe → test) and `9f5b1ba` (S7).
**Evidence:** `evidence/phase7a/` (sanitized: local paths shown as `<repo>`, `<work>`, `<tmp>`); screenshots in `screenshots/phase7a/`.
**Environment:**
- local, disposable PostgreSQL clusters;
- synthetic data;
- egress guard;
- no production system, database, bucket, credential or e-mail transport.

Every number below comes from a run on the final code unless the row says otherwise. Failed runs are listed with the successful ones.

## 1. Summary

All results below come from the final code (application source `6fe3a5c`).

| Gate step | Result (local) |
|---|---|
| 1 install | OK |
| 2 – 5 backend / frontend type checks and builds | 0 / 0 errors; both builds OK |
| 6 static checks | 27 / 27 |
| 7 mutation-body guard | OK |
| 8 runner self-tests | OK (pure and live, 0 skipped) |
| 9 full HTTP security suite | **740 declared, 737 PASS, 3 OBSERVED, 0 FAIL / XFAIL / XPASS / SETUP / INFRA**; egress guard: 8 blocked attempts, none allowed |
| 10 legacy harnesses | 22 / 22 |
| 11 migration validation | canonical tests 6 / 6; release install / verify / status / re-install refused |
| 12 browser acceptance | 102 / 102 in six suites |
| 13 secure restore drill | 10 / 10, `controlDetectsRR01` true |
| 14 private storage | OK |
| 15 dependency audit | OK, no undocumented advisory |
| Negative controls (separate) | 33 / 33 CAUGHT; unmutated run 131 / 131 |

**The 3 OBSERVED results** are the BD-09 decision probes. BD-09 is pending and is not converted into an approval.

**BD-08 conversion.** The former decision probe `BD08-PLATFORM-NOTIFICATIONS` is a security test since `f2ed0c5` (approval 1.5). The run before the conversion had 736 PASS and 4 OBSERVED. It is kept in `evidence/phase7a/security-suite-final/before-bd08-conversion/`. The final run is in `evidence/phase7a/security-suite-final/`.

**Defect S7 (found by the final local run, fixed in `9f5b1ba`).** Run directly after the suite, the restore drill copied the post-suite fixture. That copy holds suite-created rows whose files the tests had removed. `backup.sh` correctly reported the package DEGRADED (exit 6) and the drill stopped before any check. CI was not affected, because its browser step rebuilds the fixture before the drill. The drill now builds its own fresh fixture under the fixture lock. No check was relaxed: any backup exit other than 0 still fails the drill. The failed run is kept in `evidence/phase7a/secure-restore-drill-failed-run-after-suite/`. The run after the fix, again directly after a suite run, passed 10 / 10 (`secure-restore-drill-final/`, `secure-restore-drill.json`).

**What these results do not show.** They do not show default-role compatibility. The suite tests the approved BD-07 rule with explicit fixture grants (`FIXTURE_EXPLICIT_GRANTS`), and the 252 default-grant gaps are a pending decision (`78`, `76` G-E-22). Green results here do not make Phase 7A ready (`76` §1).

## 2. E1 static checks and E2 type checks (P7-QUALITY-GATE, 1.9)

| Check | Before Phase 7A | After | Evidence |
|---|---|---|---|
| Static check scripts (root `package.json`) | 8 failing | **27 / 27 PASS** (26 package scripts + the API error localization check) | gate step 6, `evidence/phase7a/gate/` |
| Backend type check (`tsc --noEmit`, TypeScript 5.9.3) | 0 errors | **0 errors** | gate step 2 |
| Frontend full type check (whole `src/`, no exclusions, no suppressions) | 155 errors (no full check existed) | **0 errors** on the pinned 5.9.3 | gate step 4 |
| Frontend production build | OK | **OK** | gate step 5 |

**E1 (`ee0fb36`).** The code was fixed wherever a check's invariant was really violated:
- six notification events had no text in any language;
- 32 `settings.directZip` keys were missing in four languages;
- agency pickers offered other tenants' agencies to platform users;
- the top bar had no permission-gated settings link.

Assertions were retargeted only where the source had moved. In those cases the invariant was kept, and strengthened where possible (`68` E1).

**E2 (`634ca11`).** The full type check exposed six behaviour bugs, which were fixed:
- blank dates in the PDF exports;
- the workflow flag toggle never worked from the stage details page;
- destructive confirmations rendered as neutral;
- a DOM `indeterminate` misuse;
- the emergency contact review read non-existent fields;
- a wrong mock document type id.

**Gate driver defects found by the final run (`4b604b6`):**
- frontend-tsc used `npx tsc`, which downloaded TypeScript 6.x and failed with TS5101;
- the function steps could not run under `timeout` (exit 127).

Both are fixed. The failed run is kept: `evidence/phase7a/gate/failed-run-1-light-steps.md`.

## 3. E3 unvalidated mutation bodies

- **Review.** All 47 inventoried bodies were reassessed: 9 UNSAFE, 28 weak validation, 7 safe without a test, 3 safe with evidence. Each is now type- and range-checked before any write or side effect (`bf773cd`, shared guards in `common/validation/body-guards.ts`; a 400 with a stable `VALIDATION.*` code and the field).
- **Platform-only settings.** Three global configuration writes needed only a tenant permission: transaction types, work-history event types, and the contract document-type map. They now require a platform operator (`bb18911`).
- **Guard.** The mutation-body guard requires a reviewed entry, with its finding, remediation and the security tests that show it, for every remaining unvalidated body. The tests must be in the manifest (`9e276f5`, gate step 7: **OK**).
- **Tests.** `62-phase7a-mutation-bodies` has 19 tests. Each checks that malformed input gets a 400 naming the field, that an unauthorized principal is refused, that nothing is written (checked in the database) and that a positive control succeeds.
- **Self-found defect S5.** Two new tests first used principals without the needed grant; they were corrected (`68` §2).

## 4. E4 runner integrity

A run is never reported as successful when it is incomplete (`b63ee81`). The runner fails on:
- skipped, todo or cancelled tests;
- failed subtests;
- a missing `node --test` summary;
- a self-test step with any skipped test;
- a failed or unreported cleanup.

The evidence of earlier runs is moved to `evidence/history/<start>-exit<code>` instead of being deleted. Self-tests cover each problem code with fake suites that exit 0 under node.

## 5. E5 negative controls

**Final run:** `evidence/phase7a/negative-controls/final/` (`nc-final.json`), on the final code, run from 07:50:50 to 08:25:46 UTC.

- **33 / 33 CAUGHT.** Every control executed its mutation on a disposable copy of the build and was caught by the named assertion, with evidence of the assertion layer.
- **NC-07** was caught through 409 `CONTRACT.TERMINATION_DOCUMENT_CONFLICT`, with evidence layer `DATABASE_CONSTRAINT_TRANSLATED_BY_APPLICATION`.
- **Unmutated run:** GREEN, 131 / 131.
- **Artifact unchanged.** The source tree hash (`dd68d80f…`) and `dist/src/main.js` (`6ac6be3b…`) are identical before and after (`dist-main-before-final-nc.sha`, `dist-main-after-final-nc.sha`).
- Every disposable copy was removed. `testsDist` was recorded for all 33 controls.

**Earlier runs (kept, not counted).** `evidence/phase7a/negative-controls/earlier-runs/README.md`:
- probe NC-03B / NC-04: CAUGHT;
- the SIGTERM disposal test;
- the first full run: **INVALID**. NC-08/09/10 were reported NOT_CAUGHT without executing the mutation. This was defect S1, fixed by `e2661b0`;
- probe NC-08/09/10 after the fix: CAUGHT.

**NC-07 (`e9f0a33`).** The database CHECK rejection is translated into 409 `CONTRACT.TERMINATION_DOCUMENT_CONFLICT`. The control requires that controlled response, so an HTTP 500 is never counted as a catch. The database invariant is tested on its own (`P7A-NC07-DB-CHECK-01`: INSERT and UPDATE refused with 23514 inside rolled-back transactions, plus positive controls).

## 6. Legacy harnesses on the release-installed schema

The 22 legacy harnesses run on a schema installed **only** by `release-migrate install`, then `seed` and `seed:dummy`, a template database, and each harness on a fresh copy. Each one must exit 0 and print a complete N/N PASS line.

| Run | Result | Evidence |
|---|---|---|
| Failed run 1 | `seed:dummy` failed with `42P10`: the employee upsert by e-mail needs the global unique index that `saas_phase34` dropped (S2) | `evidence/phase7a/legacy-harnesses/failed-run-1-seed-42P10/` |
| Failed run 2 | `phase263-workflow-config-isolation` case 19: the E3 body checks in `updateWorkflow` preceded the scope lookup (S3) | `…/failed-run-2-phase263/` |
| **Final** (after `6fe3a5c`) | **22 / 22 harnesses PASS**, each with its own per-case report | `…/final-22of22/` (`summary.txt`, `reports/`) |

## 7. Browser acceptance (Playwright, synthetic fixture, gate step 12)

Each suite runs on its own fresh fixture (`test/browser/run-acceptance.mjs`).

| Suite | Checks | Result | Evidence |
|---|---|---|---|
| Phase 2 | 14 | **14 PASS, 0 FAIL** (exit 0) | `evidence/phase7a/browser/phase2/` |
| Phase 3 | 33 | **33 PASS, 0 FAIL** (exit 0) | `…/phase3/` |
| Phase 4 | 19 | **19 PASS, 0 FAIL** (exit 0) | `…/phase4/` |
| Phase 5 | 14 | **14 PASS, 0 FAIL** (exit 0) | `…/phase5/` |
| Phase 6 | 17 | **17 PASS, 0 FAIL** (exit 0; after the S4 fix) | `…/phase6/` |
| Phase 7A | 5 | **5 PASS, 0 FAIL** (exit 0; after the S6 fix) | `…/phase7a/`, `screenshots/phase7a/` |
| **Total** | **102** | **102 PASS, 0 FAIL**; every suite exit 0 with at least one PASS | `summary.json`, `summary-phases-2to5.json` |

Phase 7A checks (`test/browser/phase7a-acceptance.mjs`). Each check also reads the server or the database, not just the screen:
- **P7ABR-01:** the global finance transaction types and work-history event types are read-only for a tenant System Admin. The server refuses the write (403) and nothing is stored (E3).
- **P7ABR-02:** a platform OPERATOR still manages them (positive control).
- **P7ABR-03:** the contract document-type mapping is read-only for a tenant System Admin and editable for the OPERATOR (E3).
- **P7ABR-04:** bulk finance requires `finance:bulk-create` explicitly, also from the System Admin (1.7). With the permission, the dialog states the approved scope (1.8).
- **P7ABR-05:** the scope statement and the settings page render RTL in Arabic, and the NC-07 error text exists in all six languages.

This run's screenshots of phases 2 – 6 are not committed; the screenshots of earlier runs of the same checks are in `screenshots/phaseN/`.

**Failed run 1 (kept).** Phase 7A: 4 / 5. P7ABR-04 queried a non-existent column (S6). Phase 6: 16 / 17. P6BR-17 found no bulk button, because the System Admin no longer holds `finance:bulk-create` implicitly (S4, approval 1.7). Both were fixed in `0610e4c`: the query was corrected, and P6BR-17 uses the same explicit temporary grant as P6BR-10..13. P6BR-14 still proves the action is absent without the grant. Evidence: `evidence/phase7a/browser/failed-run-1/`.

**Observation (pre-existing, not fixed).** The Finance Transaction Types settings page is not translated: header, description, KPI labels and the types card. All five non-English locales hold the English text, and one description is hard-coded in `TransactionTypesSettings.tsx`. This is unchanged since the baseline `63527e88` (screenshot `p7a-05-ar-transaction-types.png`: RTL layout, English text). The i18n static checks compare keys, not translated values, so they do not detect it. It is recorded as a known limitation (`76`).

## 8. Migrations, start-up safety and restore

| Check | Result | Evidence |
|---|---|---|
| Migration paths (fresh install, upgrade from each supported base, refusals) | 50 / 50 | `migration-paths-validation.json` (`69`) |
| Canonical schema tests | 6 / 6 PASS | `check-canonical-tests.tap`; final run in gate step 11 (`gate/step11-migrations/`) |
| Schema-only release install / verify / status / re-install refused | PASS (final code, gate step 11) | `gate/step11-migrations/migrations/`; earlier run `migrations-schema-only/` |
| Baseline B0 reproducibility | identical hashes | `baseline-repro.log`, `baseline-verify.log` |
| Start-up safety in the container (no DDL, refusal on mismatch) | 40 / 40 | `startup-safety-container.json` |
| Guarded executor self-test | 157 / 157 | `guarded-executor-selftest.json` |
| Secure restore drill C1 – C10 | **10 / 10 PASS**, `controlDetectsRR01` true. This is the final local run after S7, directly after a suite run. CI on `d63e8d3` also gave 10 / 10. The failed run before S7 is kept | `secure-restore-drill.json` (`70`) |

## 9. Dependencies (BD-14)

Gate step 15: **OK, no undocumented advisory**. Frontend: 0. Backend runtime: 17 (0 critical, 1 high, not reachable). Before/after audit JSON: `evidence/phase7a/dependency-audit/` (`71` §1).

## 10. CI (E6)

Workflow `.github/workflows/release-gate.yml`. One job runs `release-gate.sh` steps 1 – 16 on a GitHub-hosted runner, with no secrets, disposable local databases and the egress guard. Results are taken from the GitHub Check Runs API and job logs only.

| Commit | Run (event) | Check run | Result | Notes |
|---|---|---|---|---|
| `4b604b6` | push 47623207687 / pull_request 47623208940 | — | cancelled | superseded by a newer push (`concurrency: cancel-in-progress`); no result |
| `1928862` | push 47623411563 / pull_request 47623415916 | — | **failure** (step 9 and the evidence upload) | `git archive 63527e88` failed in the shallow clone, and an artifact file name contained `:`. Both were fixed in `500cd9b` (`fetch-depth: 0`, renamed logs) |
| `500cd9b` | push 47624152064 / pull_request 47624157341 | — | cancelled | superseded by a newer push; no result |
| `d63e8d3` | push 47625042624 / pull_request 47625046496 | 146004564427 / 146004569452 | **success** / **success** | all 16 steps; the browser step then ran phases 6 and 7a only (fixed in `32b3240`) |
| `32b3240` | push 47626909752 / pull_request 47626918085 | — | cancelled | superseded by the push of `342f234`; **no result is claimed for this commit** |
| **`342f234`** | **push 47627895052 / pull_request 47627901031** | **146013526453 / 146013553466** | **success / success** | all 16 steps, 08:26:51 – 09:07:45 UTC; details below |

**`342f234` (push run, job log).**
- Suite: 737 PASS, 0 XFAIL, 0 FAIL, 0 XPASS, 3 OBSERVED.
- Legacy harnesses: 22 / 22 PASS.
- Migrations: PASS.
- Browser: phase 2 14 / 14, phase 3 33 / 33, phase 4 19 / 19, phase 5 14 / 14, phase 6 17 / 17, phase 7a 5 / 5 = **102 / 102**.
- Drill: 10 / 10, `controlDetectsRR01` true.
- Private storage and dependency audit: OK.
- Evidence artifact: `release-gate-evidence-47627895052-1` (id 15980265545).

**Later commits.** The commits after `342f234` change only the restore drill (S7, `9f5b1ba`) and docs and evidence. A green result on `342f234` is **not** claimed for them. The run on the final head is recorded in the PR description and in the final Phase 7A report, from its own Check Runs.
