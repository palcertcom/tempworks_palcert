# 43 — Phase 3 Acceptance Test Results

| Field | Value |
|---|---|
| Tree tested | Branch `claude/tempworks-software2-improvements`, final code commit `cbffb81` (docs-only commits follow) |
| Baseline | Reviewed HEAD `fe23b08` (Phase 2 final: 494 declared / 494 executed) |
| Environment | Disposable local fixtures only. Security-suite PostgreSQL 16 on 127.0.0.1:54329: production-mode API, egress guard, loopback only. A second disposable PostgreSQL 16 on 127.0.0.1:54400 for the legacy DB harnesses and the SEC-35 migration validation. No production system, credential or data was used |
| Data | Synthetic only: fixture tenants, `@secfix.test` and `@*.example.test` addresses, invented names |
| Related | `42` (implementation), `44` / `47` (SEC-35), `45` (Phase 2 acceptance completion), `46` (decisions) |

**Evidence types are kept apart.** A browser check is a real Playwright run against the fixture. An HTTP test is a real request to the production-mode API. A source-pattern check reads the source only and is **never** counted as browser acceptance.

Zero XFAIL is not sufficient evidence of production readiness.

## 1. Security regression suite (complete)

`cd backend && npm run build && node test/security/lib/manifest.mjs --write && env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

| Item | Result |
|---|---|
| Manifest | **556 declared / 556 executed**, missing 0, unexpected 0, duplicates 0 (Phase 2: 494; Phase 3 adds 62) |
| Outcomes | **PASS 543**, OBSERVED 13, XFAIL 0, XPASS 0, FAIL 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0 |
| Fixture | Built from the folder migrations, including `saas_sec35_attendance_lock_isolation`; `prisma migrate deploy`; real server boot; status **qualified** |
| Runner self-tests | pure 133 pass / 0 fail (5 skipped by design), live 14 / 0 |
| Egress guard | 8 outbound attempts blocked (5 listen rebinds), as in the guard self-test |
| Exit codes | `node --test` 0, runner 0 |

**OBSERVED (13):**
- 11 pre-existing records of pending decisions, unchanged from Phase 2: BD06 ×2, BD07, BD08, BD09 ×3, BD30, BD31, BD32, BD42.
- 2 new Phase 3 records: `P3-TERM-LINK-SCHEMA` and `P3-CONVERT-NATIONALITY` (§2).

Every test that passed at `fe23b08` still passes.

No test was removed, skipped or weakened. One existing assertion was moved to follow a changed code path: test 27 `FN-NAV-01` follows the single exit of the document editor. It still requires Save to call the update before leaving, and Cancel to leave without saving (`45` §5).

## 2. Phase 3 HTTP tests (62 new, production-mode API)

| File | Item | Tests | Result |
|---|---|---|---|
| `29-phase3-payroll-locks.test.mjs` | SEC-35 (BD-41-A) | 18 | 18 PASS |
| `30-phase3-dashboard-counters.test.mjs` | TW-007 (decision 1.1) | 7 | 7 PASS |
| `31-phase3-revert-verification.test.mjs` | TW-009 (REV-050, REV-051) | 7 | 7 PASS |
| `32-phase3-contract-termination.test.mjs` | TW-006 (BD-21) | 7 | 6 PASS, 1 OBSERVED (`P3-TERM-LINK-SCHEMA`) |
| `33-phase3-archive-lifecycle.test.mjs` | TW-008 (BD-23) | 9 | 9 PASS |
| `34-phase3-employee-job-category.test.mjs` | TW-013 (BD-28) | 6 | 6 PASS |
| `35-phase3-document-digest.test.mjs` | REV-053 | 7 | 7 PASS |
| `36-phase3-conversion-observations.test.mjs` | REV-054 | 1 | 1 OBSERVED (`P3-CONVERT-NATIONALITY`) |
| **Total** | | **62** | **60 PASS, 2 OBSERVED** |

The OBSERVED Phase 3 records are deliberate. They report, and do not hide, a state that needs a decision:
- `P3-TERM-LINK-SCHEMA`: `blocked-pending-schema`. The contract-history reference to the termination document needs the column proposed in `46` §6.2.
- `P3-CONVERT-NATIONALITY`: `unhandled-500-no-employee`. HTTP 500 `GENERIC.UNEXPECTED`; no employee is created; the candidate is unchanged; an employee number is consumed. This is REV-054, recorded and not fixed (`42` §6).

**Negative controls**, run against the unfixed code during development:
- **REV-053:** the old digest fails 5 of the 7 tests in `35`. Removing only the owner-tenant consistency check fails `EXCLUSIONS-01`.
- **SEC-35:** no separate run of test `29` against `fe23b08` is recorded. The defect itself (cross-tenant lock and unlock, locker identity disclosed) was confirmed at runtime in Phase 2 (`40` §8). The migration's guard and recovery have their own negative scenarios (D1, W1, R1 in §4).

## 3. Browser acceptance (Playwright, Chromium): 33 / 33 PASS

`node test/browser/serve-fixture.mjs <dir>` starts the fixture API on 127.0.0.1:39125 and a `vite build` / `vite preview` of the current tree on 127.0.0.1:5173. Then `node test/browser/phase3-acceptance.mjs <out>`. The final run on this tree gave **33 / 33 PASS** (`screenshots/phase3/browser-results-phase3.json`).

| Check | Requirement | What it shows | Result |
|---|---|---|---|
| BR3-NAV-APPLICANT | TW-003 | applicant profile origin + tab restored after a refresh of the document page | PASS |
| BR3-NAV-CANDIDATE | TW-003 | candidate profile origin + tab restored after a refresh of the document page | PASS |
| BR3-NAV-EMPLOYEE | TW-003 | employee profile origin + tab restored after a refresh of the document page | PASS |
| BR3-NAV-HISTORY | TW-003 | archive-view filter, sort (same first row) and page 2 restored by browser Back and after a refresh; Forward reopens the document | PASS |
| BR3-NAV-PREVIEW-EDIT | TW-003 | preview → edit → Cancel → same preview URL → Back → D&C with search restored | PASS |
| BR3-NAV-EDIT-DIRECT | TW-003 | Cancel → D&C (search + status kept); Save → D&C (search + status kept) | PASS |
| BR3-NAV-ENTRY | TW-003 | every document link found on these pages carries ?from=<token>; the dashboard widget round-trips | PASS |
| BR3-NAV-TENANT-UI | TW-003 | after switching to tenant B the old document URL's Back restores nothing (empty search) | PASS |
| BR3-NAV-TENANT-OTHER-TAB | TW-003 | tab 1 still holds its context in sessionStorage but restores nothing after tab 2 switched tenant | PASS |
| BR3-NAV-SESSION-REPLACED | TW-003 | old preview blob revoked; Back after the replacement restores no search | PASS |
| BR3-NAV-LOGOUT-OTHER-TAB | TW-003 | tab 1 leaves the preview for /login; after another user signs in, the old URL restores no search | PASS |
| BR3-NAV-EXPIRED | TW-003 | redirect to /login; contexts dropped; no restore after the next sign-in | PASS |
| BR3-NAV-REVOKED | TW-003 | requests in the revoked tenant end the session (login page) and the stored contexts are dropped | PASS |
| BR3-PREV-PDF | TW-004 | one blob iframe; form present; no file input | PASS |
| BR3-PREV-IMAGE | TW-004 | one blob <img> | PASS |
| BR3-PREV-UNSUPPORTED | TW-004 | no iframe / img / blob; "Preview not available" | PASS |
| BR3-PREV-MISSING | TW-004 | error panel; no blob | PASS |
| BR3-PREV-CROSS-TENANT | TW-004 | load error instead of a form; no blob; no file request | PASS |
| BR3-PREV-UNAUTHORIZED | TW-004 | no editable form; no blob | PASS |
| BR3-PREV-SAVE | TW-004 | preview visible while editing; notes saved; file fields unchanged | PASS |
| BR3-PREV-DOC-CHANGE | TW-004 | first blob revoked after the change; second blob revoked after leaving | PASS |
| BR3-PREV-MOBILE | TW-004 | false/0 → true/1 → false/0 | PASS |
| BR3-PREV-LOGOUT | TW-004 | login page; old blob URL no longer readable | PASS |
| BR3-DASH-AGG | TW-007 (1.1) | labels name active tenant then all authorized tenants; link has status=EXPIRED&tenantScope=all; list total = card number; tenant-B row present | PASS |
| BR3-DASH-SELECTED | TW-007 (1.1) | label names tenant B; link tenantId=B; list total = card; no tenant-A expired row | PASS |
| BR3-TERM-DIALOG | TW-006 (BD-21) | contract endDate set; contract documentId unchanged; one termination document of the chosen type; original document active; termination listed | PASS |
| BR3-ARCH-APPLICANT | TW-008 (BD-23) | applicant profile: hidden in Active; shown with badge in Archived; restored → Active; DB archivedAt cleared; UNARCHIVE audit row | PASS |
| BR3-ARCH-CANDIDATE | TW-008 (BD-23) | candidate profile: hidden in Active; shown with badge in Archived; restored → Active; DB archivedAt cleared; UNARCHIVE audit row | PASS |
| BR3-ARCH-ARCHIVE-ACTION | TW-008 (BD-23) | confirmation shown; gone from Active; listed under Archived; ARCHIVE audit row | PASS |
| BR3-ARCH-EXPLORER | TW-008 (BD-23) | archived document absent from the Active view; present with badge in the Archived view; its link carries ?from=<token> | PASS |
| BR3-ARCH-READONLY | TW-008 (BD-23) | archived document listed in Active + Archived; zero archive/restore buttons | PASS |
| BR3-JOBCAT | TW-013 (BD-28) | All = 4 synthetic rows; Forklift = the two CAT1 rows; No Category = the CATN row; the request carries jobTypeId | PASS |
| BR3-JOBCAT-RTL | TW-013 (BD-28) | dir=rtl; first and last options translated (no English fallback) | PASS |

Screenshots (synthetic data, 2×): `screenshots/phase3/` (`tw003-*`, `tw004-*`, `tw006-*`, `tw007-*`, `tw008-*`, `tw013-*`). `browser-results-package-b.json` is the earlier Package B run (25 checks), kept for history.

**Phase 2 browser regression.** `node test/browser/phase2-acceptance.mjs` was rerun on the final tree against a fresh fixture: **14 / 14 PASS** (BR-EMP-01 – 03, BR-DOC-01 – 02, BR-NAV-01 – 04, BR-EDIT-01 – 02, BR-VERIFY-01, BR-EMERG-01 – 02). Results: `screenshots/phase3/browser-results-phase2-rerun.json`. The Phase 2 screenshots in `screenshots/phase2/` were not replaced.

**Not covered in a browser:** the attendance entry point of TW-003. `AttendanceSheet.tsx` builds the document link with the same context suffix, but that is source evidence only (`45` §1).

## 4. SEC-35 migration validation (local, disposable databases): 62 / 62 PASS

`node scripts/saas/sec35/migration-validation.mjs --admin=<loopback cluster>`; scenarios U1–U3, D1, W1, I1, R1 and C1 (`47` §5). K1 is recorded, not a gate: the pre-existing chain fails at `profile_notes` long before SEC-35. `prisma db push` was not used as evidence.

## 5. Builds and type checks

| Check | Result |
|---|---|
| `backend`: `npm run build` | exit 0 |
| `backend`: `tsc --noEmit -p tsconfig.json` | exit 0, 0 errors |
| Frontend: `vite build` | exit 0. This is a bundle build, **not** a type check |
| Frontend: scoped `tsc` over the 17 changed frontend files (and the files they pull in, 20 reported) | 109 errors at `fe23b08`, 109 on the branch, identical per file. Phase 3 introduced none; the pre-existing errors remain |

## 6. Static checks (26 root scripts)

- **18 pass.**
- **8 fail. These are the documented baseline failures** (`39` §5): `i18n:check-keys`, `i18n:check-backend`, `i18n:check`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`. Each output was compared with the stored baseline output, paths normalised:
  - Identical: `i18n:check-backend`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`.
  - `i18n:check-keys` / `i18n:check`: the only difference is the dev-only `pseudo` stub, whose "missing" count rose from 4 803 to 4 890 because it counts every new English key. **The six supported locales show exactly the baseline output; no key is missing in any supported language.**
- **Correction during the gate:** `tenant-filter:check` had gained a second failure, `findAll query type missing tenantId`. TW-013 had moved the query type into the shared `EmployeeListQuery`, which still declares `tenantId`. The check now follows the type that `findAll` uses (`cbffb81`). Its output is identical to the baseline, and it still fails when `tenantId` is removed from the type (checked on a copy).

## 7. Other backend gates

| Gate | Result |
|---|---|
| Contracts harness (`scripts/contracts/contracts-sync-harness.ts`) | 34 passed, 0 failed |
| `npm run saas:validate` | All 6 suites passed |
| Document-digest rules harness (`scripts/notifications/document-digest-harness.ts`) | 17 / 17, also under `TZ=America/Los_Angeles` |
| Runner self-tests | pure 133 / 0 (5 skipped by design), live 14 / 0 |

**Report-only static scans**, compared with `fe23b08` (both exit 0; they do not gate):

| Scan | `fe23b08` | Branch | Difference |
|---|---|---|---|
| `scan-tenant-safe` | 367 | 368 | Only `document-digest.cron.ts`: the REV-053 rewrite replaced 4 direct reads with 5. Owner, tenant and user lookups are made by id after the tenant audience is resolved |
| `scan-annotations` | 50 | 75 | +25 `UNKNOWN_REASON`: new annotated, reviewed sites whose reason tags are not in the scanner policy. These are `sec35-lock-*` (11, attendance), `phase3-*` (13, documents and employees) and one `contracts-pilot-scope` (the new end-contract path). None removed; no new `WRONG_PATH` |
| `scan-raw-sql` | 89 (BLOCKER 61, HIGH 12, MEDIUM 16) | 97 (BLOCKER 64, HIGH 12, MEDIUM 21) | +8, all in `attendance.service.ts` (SEC-35): the transaction-scoped advisory locks (`pg_advisory_xact_lock[_shared]`, parameterised tagged templates, no table access) and two parameterised row-lock reads (lock attribution and tenant status). None removed |

The scanner policy files were not edited to make these figures go away.

## 8. Legacy DB harnesses (22 / 22 PASS)

Run against the disposable PostgreSQL on 127.0.0.1:54400 (template `tw_wf_seedbase_fixture`, with the SEC-35 indexes):

| Harness | Result |
|---|---|
| `saas:phase2-workflow-equivalence` | workflow-equivalence: 12/12 cases PASS |
| `saas:phase2-workflow-isolation` | workflow-isolation: 11/11 cases PASS |
| `saas:phase2-workflow-mutation-equivalence` | workflow-mutation-equivalence: 11/11 cases PASS |
| `saas:phase2-workflow-mutation-isolation` | workflow-mutation-isolation: 11/11 cases PASS |
| `saas:phase261-pipeline-equivalence` | [pipeline-equivalence] 12/12 PASS |
| `saas:phase261-pipeline-isolation` | [pipeline-isolation] 12/12 PASS |
| `saas:phase262-pipeline-mutation-isolation` | [pipeline-mutation-isolation] 17/17 PASS |
| `saas:phase263-workflow-config-isolation` | [workflow-config-isolation] 19/19 PASS |
| `saas:phase247-attendance-equivalence` | [attendance-equivalence] 12/12 PASS |
| `saas:phase247-attendance-isolation` | [attendance-isolation] 12/12 PASS |
| `saas:phase248-attendance-mutation-isolation` | [attendance-mutation-isolation] 17/17 PASS |
| `saas:phase249-attendance-lock-period-isolation` | [attendance-lock-period-isolation] 13/13 PASS |
| `saas:phase252-audit-log-read-equivalence` | [audit-log-read-equivalence] 14/14 PASS |
| `saas:phase252-audit-log-read-isolation` | [audit-log-read-isolation] 10/10 PASS |
| `saas:phase256-audit-log-rbac-tenant-binding` | [audit-log-rbac-tenant-binding] 15/15 PASS |
| `saas:phase258-audit-log-export-csv` | [audit-log-export-csv] 17/17 PASS |
| `saas:phase257-audit-log-http-endpoints` | [audit-log-http-endpoints] 19/19 PASS |
| `saas:phase259-audit-log-http-rate-limit` | [audit-log-http-rate-limit] 17/17 PASS |
| `saas:phase260-audit-log-http-rate-limit-envelope` | [audit-log-http-rate-limit-envelope] 17/17 PASS |
| `saas:phase2-notifications-equivalence` | notifications-equivalence: 11/11 cases PASS |
| `saas:phase2-notifications-isolation` | notifications-isolation: 11/11 cases PASS |
| `saas:phase230-audit-log-harness` | [audit-log-tenancy-harness] 8/8 PASS |

## 9. Status of the gates

| Gate | Status |
|---|---|
| Security suite, Phase 3 HTTP tests, self-tests, browser runs (Phase 3 33 / 33, Phase 2 rerun 14 / 14), migration validation (62 / 62), backend build and type check, Vite build, contracts, SaaS validation, digest harness, legacy harnesses (22 / 22) | Passed |
| Static checks | **8 known baseline failures remain** (unchanged); no new failure |
| Frontend type check | **109 pre-existing errors remain** in the checked files (identical to `fe23b08`; none new) |
| Dependency audit | **Findings remain** (BD-14 pending; release blocker). No dependency, manifest or lockfile changed |

So not every gate is green. The static-check, frontend type-check and dependency items above are known, pre-existing failures. Phase 3 did not create them and did not hide them.

## 10. Tests not executed and why

- **Production:** any production preflight, migration, backfill, storage or ACL operation is not authorized.
- **Real provider-bucket verification:** no isolated bucket or disposable credentials (operator task, `36`).
- **The scheduled digest end to end, time-triggered:** `35` calls the same `runOnce` with fixed instants and captured e-mail. No real e-mail is sent.
- **The TW-003 attendance entry point in a browser** (§3).
- **`npm run lint`:** there is no ESLint configuration.
- **The clean migration chain (`prisma migrate deploy` on an empty database):** recorded as K1, a pre-existing failure, not repaired (`47` §5).
