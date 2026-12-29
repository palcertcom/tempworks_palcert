# 39 — Phase 2 Acceptance Test Results

| Field | Value |
|---|---|
| Tree tested | Branch `claude/tempworks-software2-improvements`, final code commit `0b40fd2` (docs-only commits follow) |
| Baseline | Phase 1.3 final state `d35d69d` (410-test security baseline in the authorization; 474 tests when Phase 2 started after Packages A–D) |
| Environment | Disposable local fixtures only: security-suite PostgreSQL 16 on 127.0.0.1:54329 (production-mode API, egress guard, loopback only); a second disposable PostgreSQL 16 on 127.0.0.1:54400 for the legacy DB harnesses; Moto for the S3 check. No production system, credential, bucket or data |
| Data | Synthetic only (fixture tenants `sec-tenant-a/b/c`, `@secfix.test` / `@phase2.test` addresses, invented names) |
| Related | `38` (implementation), `40` (Package E), `41` (decisions) |

## 1. Security regression suite (complete)

`cd backend && npm run build && node test/security/lib/manifest.mjs --write && env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

| Item | Result |
|---|---|
| Manifest | **494 declared / 494 executed**, missing 0, unexpected 0, duplicates 0 |
| Outcomes | **PASS 483**, OBSERVED 11, XFAIL 0, XPASS 0, FAIL 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0 |
| Runner self-tests | pure 120 pass / 0 fail (5 skipped by design), live 14 / 0 |
| Exit codes | `node --test` 0, runner 0 |

The 11 OBSERVED tests are pre-existing records of accepted behaviour (they assert and report, they do not hide a failure); none is new in Phase 2. Every test that passed in the baseline still passes; no test was removed, skipped or weakened. The intermediate full run on `b086cb1` (493 tests) gave the same picture: 482 PASS + 11 OBSERVED.

## 2. Functional acceptance tests (HTTP, production-mode API)

| File | Requirement(s) | Tests | Result |
|---|---|---|---|
| `24-phase2-search.test.mjs` | TW-001, TW-014 | 19 | 19 PASS |
| `25-phase2-employees.test.mjs` | TW-010, TW-011, TW-012 | 15 | 15 PASS |
| `26-phase2-expiry-verification.test.mjs` | TW-007, TW-009 | 17 | 17 PASS (also run twice on its own: 17 / 17 both times) |
| `27-phase2-candidate-nav-preview.test.mjs` | TW-002, TW-003, TW-004 | 15 | 15 PASS |
| **Total functional** | ten requirements | **66** | **66 PASS** |
| `28-phase2-isolation-hardening.test.mjs` | Package E (REV-045, REV-047, REV-048) | 18 | 18 PASS |

Component self-tests (pure, no network): `name-search` 5, `document-expiry` 9 (fixed clocks: today, yesterday, Bratislava midnight, summer / winter time, both DST transition days), `navigation-context` 8, `notification-subject` 7 (REV-046), `mutation-body-guard` 4 (REV-048) — **33, all pass**.

Per-criterion mapping: `38` (each requirement's "Evidence"). Tests added during the final gate: `FN-VERIFY-OWNER-02` (owner kept for applicant- and candidate-owned documents, also after a reload) and `FN-REVERT-CONCURRENT-02` (revert racing archive, delete, renewal and a new decision; three rounds each).

**Negative controls.** The three REV-048 probes were run against the unfixed services (the two service files restored from `HEAD` before the fix, rebuilt, then put back): `MASS-PUBLIC-APPLICANT-01` and `MASS-STAFF-APPLICANT-01` FAIL (server-owned fields such as `ownerUserId`, `deletedAt`, `approvalStatus`, `convertedToEmployeeId`, `id` written), `MASS-STAGE-TEMPLATE-01` INFRA_ERROR (HTTP 500: the raw body reached Prisma). With the fix all three pass. The REV-047 tests failed against the pre-Package-E code (`40` §3). The browser check BR-NAV-04 observed 4 stored contexts before logout and 0 after.

## 3. Browser acceptance (Playwright, Chromium)

`node test/browser/serve-fixture.mjs <dir>` (fixture API on 127.0.0.1:39125 + `vite build` / `vite preview` of the current tree on 127.0.0.1:5173), then `node test/browser/phase2-acceptance.mjs <dir>/out`. Result: **14 / 14 PASS** (`screenshots/phase2/results.json`).

| Check | Requirement | Observed |
|---|---|---|
| BR-EMP-01 | TW-010, TW-011 | Default "Active"; options All, Active, On Leave, Onboarding, Pending, Terminated; no Inactive / Suspended |
| BR-EMP-02 | TW-014 | `"  ea1    SECFIXSON "` → exactly one row (EA1 Secfixson), KPI Total 1 |
| BR-EMP-03 | TW-010 | All → Reset → Active |
| BR-DOC-01 | TW-001 | Owner full-name search: 15 rows, all owned by the person |
| BR-DOC-02 | TW-002 | Entity options All / Applicant / Candidate / Employee; Candidate lists only candidate-owned rows |
| BR-NAV-01 | TW-003 | URL carries only `?from=<24 hex>`; after a page refresh, Back returns to D&C with the search restored |
| BR-NAV-02 | TW-003 | A tampered external return target produces no external link |
| BR-NAV-03 | TW-003 | Employee profile Documents tab → document → Back → same profile, `?tab=documents` |
| BR-NAV-04 | TW-003 | UI logout clears the stored contexts (4 → 0); an old token restores nothing after a new login |
| BR-EDIT-01 | TW-004 | Desktop: two columns, inline blob preview, no file input |
| BR-EDIT-02 | TW-004 | Mobile (390 × 844): preview collapsed and not loaded; expands on tap |
| BR-VERIFY-01 | TW-009 | Verify 2xx with the owner shown; Return to pending needs a reason; document back to PENDING with the same owner |
| BR-EMERG-01 | TW-012 | Public form shows no emergency-contact section |
| BR-EMERG-02 | TW-012 | Conversion dialog marks the contact as required, explains what is missing, blocks confirmation |

Screenshots (synthetic data, 1×): `screenshots/phase2/` — `tw001-documents-owner-search`, `tw002-entity-filter-options`, `tw002-candidate-filter`, `tw003-preview-with-context`, `tw003-back-to-profile-tab`, `tw004-edit-desktop`, `tw004-edit-mobile-collapsed`, `tw004-edit-mobile-expanded`, `tw009-verified-owner`, `tw009-return-to-pending-dialog`, `tw011-employee-status-options`, `tw012-public-apply`, `tw012-candidate-profile`, `tw012-conversion-dialog`, `tw014-employee-fullname-search`.

**Environment notes.** The API keeps its global throttle (100 requests per minute per IP); the browser run waits for a fresh window between sections rather than changing the server. Each browser context logs in on its own: sharing a refresh token between contexts correctly triggers reuse detection (SEC-27) and ends both sessions. The conversion modal has no `dialog` role (pre-existing accessibility gap; located through its button).

**Not covered in a browser** (listed as pending in `38` §6): Applicant / Candidate profile origins, pagination restore, the browser's own Back button, a UI tenant switch (TW-003); image / unsupported / missing file, save with preview open, Cancel → origin (TW-004); dashboard → list click (TW-007).

## 4. Builds and type checks

| Check | Command | Result |
|---|---|---|
| Backend type check | `npx tsc --noEmit -p tsconfig.json` (`backend/`) | **0 errors** |
| Backend build | `npm run build` (`backend/`) | **exit 0** |
| Frontend build | `npm run build` (root, Vite) | **exit 0** (existing chunk-size / dynamic-import warnings only) |
| Frontend type check (scoped) | `tsc -p` with a strict scratch config over the 24 frontend files Phase 2 changed (the repository has no frontend `tsconfig`; the Vite build does not type-check) | **No new error.** 114 errors remain, all pre-existing and textually identical to the same files at `d35d69d`. Phase 2 had added 8 errors in `DocumentsCompliance.tsx`; typing its translation helper (`99efdbb`, type-only) removed them and the file's 56 older ones (baseline 170 → 114) |
| Existing frontend tests | — | **None exist** in the repository (no test runner, no `*.test.tsx`). Frontend logic is covered by the transpiled component self-test (`navigation-context`) and the browser run |

## 5. Static checks (26 root scripts)

`npm run -s <check>` for every root script whose name contains check / lint / verify / audit; baseline: the same scripts in a temporary worktree at `d35d69d`, outputs compared file by file.

| Result | Checks |
|---|---|
| Pass (18) | `i18n:check-literals`, `rbac:check`, `tenant:check`, `ui:error-check`, `superuser:check`, `date:check`, `phone:check`, `doc:name-check`, `doc:meta-check`, `candidate-conversion:check`, `attendance-calc:check`, `dashboard-counter:check`, `dto-tenant:check`, `reports-phase-a:check`, `reports-phase-c:check`, `reports-phase-d:check`, `reports-phase-e:check`, `applicant-tenant:check` |
| Fail — the **8 documented baseline failures** | `i18n:check-keys`, `i18n:check-backend`, `i18n:check` (aggregate), `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` |
| New failures | **None** |

Details:
- **Identical to the baseline** (byte for byte, paths normalised): `i18n:check-backend`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`.
- **`i18n:check-keys` / `i18n:check`**: same failing lines; the only difference is the dev-only `pseudo` pseudo-localization stub, whose "missing" count rose by 15 (4 803 → 4 818) because it counts every new English key. The six supported locales show exactly the baseline output (de / ru / sk / tr: the same 32 pre-existing `settings.directZip.*` keys); no new key is missing in any supported language.
- **Corrected during the gate** — `rbac:check` failed during the Phase 2 gate (it was passing at the baseline): `documents:revert-verification` was registered in `prisma/sync-permissions.ts` but not in `prisma/seed.ts`, so a freshly seeded database lacked it until the sync ran. Fixed by adding the row to the seed list (`851e731`, data registration only); the check passes. The legacy-harness database built from the seed now contains the permission.
- **Not run**: `npm run lint` (no ESLint configuration in the repository, as in every earlier phase).

## 6. Other backend gates

| Check | Command | Result |
|---|---|---|
| Contracts regression harness | `npx ts-node scripts/contracts/contracts-sync-harness.ts` (`backend/`) | **34 passed, 0 failed** |
| SaaS validation | `npm run -s saas:validate` (`backend/`) | **All 6 suites passed** |
| Mutation-body guard (REV-048) | `node scripts/ci/mutation-body-guard.mjs` (`backend/`) | **OK**: 32 controllers, 166 mutation bodies — 100 class DTO, 19 primitive field, 47 unvalidated, all 47 inventoried with a reason |
| Isolated S3 verification | `node test/security/s3/s3-synthetic-verification.mjs --moto <moto_server>` | **7 PASS**, 0 FAIL, 0 NOT_VERIFIABLE, 0 BLOCKED (Moto only; no provider bucket) |
| Dependency audit | `npm audit --json` / `--omit=dev` (root and `backend/`) | Unchanged from Phase 1.3: root 12 (runtime 3), backend 60 (runtime 43). No manifest or lockfile change (REV-049, BD-14 pending) |
| Manifest / schema diff since `d35d69d` | `git diff --stat` on `package*.json`, `backend/package*.json`, `prisma/schema.prisma`, `prisma/migrations` | **Empty** |

## 7. Legacy DB harnesses (22)

Fresh disposable database per harness (`prisma db push` + `seed` + `seed:dummy`, cloned from a template before each run; `SAFE_CLONE` by the harness guard), final code. `backend/reports` restored after every run; the instance was stopped and deleted afterwards.

| Harness | Cases | Result |
|---|---|---|
| phase2-workflow-equivalence | 12 | 12 / 12 PASS |
| phase2-workflow-isolation | 11 | 11 / 11 PASS |
| phase2-workflow-mutation-equivalence | 11 | 11 / 11 PASS |
| phase2-workflow-mutation-isolation | 11 | 11 / 11 PASS |
| phase261-pipeline-equivalence | 12 | 12 / 12 PASS |
| phase261-pipeline-isolation | 12 | 12 / 12 PASS |
| phase262-pipeline-mutation-isolation | 17 | 17 / 17 PASS |
| phase263-workflow-config-isolation | 19 | 19 / 19 PASS |
| phase247-attendance-equivalence | 12 | 12 / 12 PASS |
| phase247-attendance-isolation | 12 | 12 / 12 PASS |
| phase248-attendance-mutation-isolation | 17 | 17 / 17 PASS |
| phase249-attendance-lock-period-isolation | 13 | 13 / 13 PASS |
| phase252-audit-log-read-equivalence | 14 | 14 / 14 PASS |
| phase252-audit-log-read-isolation | 10 | 10 / 10 PASS |
| phase256-audit-log-rbac-tenant-binding | 15 | 15 / 15 PASS |
| phase258-audit-log-export-csv | 17 | 17 / 17 PASS |
| phase257-audit-log-http-endpoints | 19 | 19 / 19 PASS |
| phase259-audit-log-http-rate-limit | 17 | 17 / 17 PASS |
| phase260-audit-log-http-rate-limit-envelope | 17 | 17 / 17 PASS |
| phase2-notifications-equivalence | 11 | 11 / 11 PASS |
| phase2-notifications-isolation | 11 | 11 / 11 PASS |
| phase230-audit-log-harness | 8 | 8 / 8 PASS |
| **Total** | **298** | **298 PASS** |

The 14 attendance, audit-log and notification harnesses were aligned with the approved semantics in Package E (`96730ca`); before / after and every changed expectation: `40` §5. The 8 workflow / pipeline harnesses are unchanged since Phase 1.3.

## 7a. Status of the gates

| Gate | Status |
|---|---|
| Security suite, functional tests, self-tests, browser run, builds, backend type check, contracts, SaaS validation, guard, S3 (Moto), legacy harnesses | Passed |
| Static checks | **8 known baseline failures remain** (unchanged); no new failure |
| Frontend type check | **114 pre-existing errors remain** in the checked files (identical to the baseline; none new) |
| Dependency audit | **Findings remain** (BD-14 pending; release blocker) |

So not every gate is green: the static-check, frontend type-check and dependency items above are known, pre-existing failures that Phase 2 did not create and did not hide.

## 8. Tests not executed and why

- `npm run lint`: no ESLint configuration.
- Real provider-bucket verification: no isolated bucket or disposable credentials (operator task, `36`).
- Scheduled (cron) notification and document-digest jobs end to end: not time-triggered in the fixture.
- The browser checks listed in §3 as not covered.
- HTTP test of an explicit non-admin grant of `documents:revert-verification`.
