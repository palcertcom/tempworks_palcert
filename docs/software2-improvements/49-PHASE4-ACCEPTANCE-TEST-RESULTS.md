# 49 — Phase 4 Acceptance Test Results

| Field | Value |
|---|---|
| Tree tested | Branch `claude/tempworks-software2-improvements`, code as of the Phase 4 gate commits (application code unchanged since `f23e99a`; later commits add the browser script, the negative-control script, a static-check and a legacy-harness correction, evidence and docs) |
| Baseline | Reviewed HEAD `3802023` (Phase 3 final: 556 declared / 556 executed, 543 PASS, 13 OBSERVED) |
| Environment | Disposable local fixtures only:<br>• security-suite PostgreSQL 16 on 127.0.0.1:54329, with a production-mode API on 127.0.0.1:39123 (loopback, egress guard on);<br>• a second disposable PostgreSQL 16 on 127.0.0.1:54400, used for the legacy harnesses and the migration validations;<br>• the browser fixture on 127.0.0.1 (API + `vite build`/`vite preview`).<br>No production system, credential or data was used |
| Data | Synthetic only: fixture tenants, `*.example.test` / `@secfix.test` addresses, invented names |
| Evidence | `evidence/phase4/security-suite-results.json`, `negative-controls.json`, `browser-results.json`, `migration-validation.json`; screenshots in `screenshots/phase4/` |

**Evidence types are kept apart:**
- **Browser check:** a real Chromium run (Playwright) driving the UI.
- **HTTP test:** a real request to the production-mode API.
- **Source-pattern static check:** reads source code only. It is never counted as browser or HTTP verification.

Zero XFAIL is not sufficient evidence of complete system security or production readiness.

## 1. Security regression suite (complete)

`cd backend && npm run build && node test/security/lib/manifest.mjs --write && env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

| Item | Result |
|---|---|
| Manifest | **595 declared / 595 executed**, missing 0, unexpected 0, duplicates 0 |
| Outcomes | **PASS 589**, OBSERVED 6, XFAIL 0, XPASS 0, FAIL 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0 |
| Fixture | Mode A recorded: `migrate deploy` on an empty database fails at `profile_notes` (pre-existing, `52` §6). Mode B: built from the folder migrations including the three Phase 4 migrations and SEC-35, then `prisma migrate deploy`, a real server boot, the canonical seed and permission sync. Status **qualified** |
| Runner self-tests | pure 133 pass / 0 fail (5 skipped by design), live 14 / 0 |
| Egress guard | 8 outbound attempts blocked (5 listen rebinds), as in the guard self-test |
| Exit codes | `node --test` 0, runner 0 |

**OBSERVED (6).** All are pending decisions and are deliberately left as observations: BD07, BD08, BD09 ×3, BD42.

**Changes from Phase 3 (556 → 595):**
- **7 OBSERVED probes of now-approved decisions became behavioural tests:**
  - `BD06-GLOBAL-TEMPLATE-01`, `BD06-L12-PLATFORM-TENANT-FILTER-01`;
  - `BD30-PRIVATE-NOTE-VISIBILITY-01`;
  - `BD31-REQUIRES-APPROVAL-NO-APPROVERS-01`;
  - `BD32-NOTE-AUTHOR-01`;
  - `P3-CONVERT-NATIONALITY-01`;
  - `P3-TERM-LINK-SCHEMA`, which is replaced by the `P4-TERM-*` tests.
- **40 new tests** in files `40` – `45` (§2).
- **Expectations updated to approved decisions, and made stricter, never weaker:**
  - `WF-PROGRESS-SKIP-GATE-01` now expects 409 `WORKFLOW.STAGE_SKIP_NOT_ALLOWED`;
  - one Phase 3 payroll-lock expectation now follows BD-41-B;
  - the attendance-lock self-test follows the approved BD-41-B predicate.
- **No test was removed, skipped or weakened.**

**Correction recorded.** In commit `a3e62b2`, tests `04` and `17` had syntax errors and were silently skipped by the local runner. They were fixed in `488077f` and run in this suite (`48` §10).

## 2. Phase 4 HTTP tests (production-mode API)

| File | Item | Tests | Result |
|---|---|---|---|
| `40-phase4-contract-termination-link` | TW-006-SCHEMA, REV-058: link, retry, concurrency, injected-failure rollback, isolation, schema constraints | 6 | 6 PASS |
| `41-phase4-tenant-payroll-lock` | BD-41-B, REV-055 / 056: blocks all, isolation, authoritative tenant, independence, both race orders, audit atomicity, fail-closed document uploads | 8 | 8 PASS |
| `42-phase4-unified-notes` | BD-30, BD-32: stage-note write, delete rule, latest 3, View All, private profile notes, lead → candidate, assignment removal | 7 | 7 PASS |
| `43-phase4-conversion` | REV-054, BD-33: notes, rollback, concurrency, date of birth, bulk | 5 | 5 PASS |
| `44-phase4-required-documents` | BD-20, TW-005, BD-06: union, states, foreign ad, procurement never satisfies, procurement isolation, procurement on conversion, template execution isolation | 7 | 7 PASS |
| `45-phase4-transitions` | BD-31: documents gate, job-type gate, no skipping, foreign approver, board complete rules, document race, legacy auto-complete | 7 | 7 PASS |
| Converted decision tests (in `04`, `07`, `17`, `36`) | BD-06 ×2, BD-30, BD-31, BD-32, REV-054 | 6 | 6 PASS |
| **Total Phase 4 functional HTTP tests** | | **46** | **46 PASS** |

`P3-TERM-LINK-SCHEMA` is not counted in that table, because the `40-*` tests replace it.

## 3. Browser acceptance (Playwright, Chromium): 19 / 19 PASS

`node test/browser/serve-fixture.mjs <dir>` starts the fixture API and a `vite build` / `vite preview` of the current tree. Then `node test/browser/phase4-acceptance.mjs <out>`.

The committed results come from **one complete run** of the committed script: **19 / 19 PASS** (`evidence/phase4/browser-results.json`, 33 screenshots in `screenshots/phase4/`).

| # | Check | Observed |
|---|---|---|
| 1 | Missing mandatory documents | Badge red; Complete disabled; 2 requirements MISSING ("Not provided") |
| 2 | APPLIED procurement | Requirement stays MISSING (red) with procurement "Applied" shown |
| 3 | PENDING documents | Badge amber; Complete disabled; both IN_REVIEW |
| 4 | Verified documents | Badge green; Complete enabled; both SATISFIED |
| 5 | Board stage completion | The candidate moves to the next stage (UI + DB); another candidate is unaffected |
| 6 | Approval-required stage without approvers | Board: no Complete button, link to the stage page. Profile move refused with "requires approval but has no eligible approver"; candidate unchanged |
| 7 | Latest three notes | Author sees 3 notes, newest first, including their private one |
| 8 | View All | 6 notes including "note 1 (earlier stage)" with its stage name |
| 9 | Private-note visibility | Other member: no private note in row or View All (the row shows the next three). Tenant System Admin: shown with the Private badge |
| 10 | Note create / edit | Created on the board as a WORKFLOW_STAGE note; edited on the profile; one row, new text |
| 11 | Attachment preview | Opened as a `blob:` URL through `/profile-notes/attachments/:id/file` (no locator) |
| 12 | Applicant → Candidate | Tier CANDIDATE; the lead's note is listed on the candidate profile |
| 13 | Candidate → Employee | Confirm Conversion → redirected to the new employee; applicant linked |
| 14 | Missing nationality | Toast names the missing nationality; not converted; no employee row |
| 15 | Notes kept after conversion | Author: both notes, attachment and origin badge. Other member: shared note only. DB: owner EMPLOYEE, original CANDIDATE |
| 16 | Contract + termination document | Both documents linked on the contract; `terminationDocumentId` set and different from the unchanged `documentId` |
| 17 | Payroll locks | Tenant-wide lock shown as "whole organisation" for both employees; employee lock as "this employee"; tenant B unlocked; a write into the locked month refused (`ATTENDANCE.PERIOD_LOCKED`, scope TENANT) |
| 18 | Attendance supporting-document navigation | Document opened with an opaque context; Back after a refresh returns to the same sheet and month (TW-003 gap closed) |
| 19 | Arabic RTL | `dir=rtl`; board header, View All dialog and requirements list in Arabic with no English UI strings |

**Setup and verification.**
- HTTP calls are used only for synthetic fixture setup and for the server-side checks named in a row: the database state in checks 5, 15 and 16, and the refused write in check 17.
- Every visible behaviour is driven and read through the UI.
- No source assertion is counted as a browser check.

## 4. Negative controls (mutation checks)

`env -i PATH="$PATH" HOME=/root node test/security/negative-controls.mjs` (committed). For each control:
1. one approved gate is broken in the **compiled** build;
2. a fresh fixture is built and the real server starts on the mutated build;
3. the guarding test files run;
4. the original file is restored byte-for-byte (SHA-256 verified).

A final run of all guarding files on the restored build must be green. Result: `evidence/phase4/negative-controls.json`.

| Control | Priority | Mutation | Caught by | Outcome counts |
|---|---|---|---|---|
| NC-01 | Required-document enforcement | Resolver always reports "complete" | `P4-TRANSITION-DOCS-GATE-01`, `P4-TRANSITION-JOBTYPE-GATE-01` (FAIL) | 6 FAIL / 8 PASS |
| NC-02 | Approval-required stage without approvers | Eligible-approver check disabled | `P4-TRANSITION-FOREIGN-APPROVER-01` (FAIL) | 1 FAIL / 6 PASS |
| NC-03A | Private-note visibility (API) | Privacy predicate and where-fragments removed | `P4-NOTE-PROFILE-PRIVATE-01`, `P4-CONVERT-NOTES-01` (FAIL) | 4 FAIL / 8 PASS |
| NC-03B | Private-note visibility (board reader) | Privacy clauses removed from the reader SQL | `P4-NOTE-BOARD-LATEST3-01`, `P4-NOTE-VIEWALL-01` (FAIL) | 2 FAIL / 5 PASS |
| NC-04 | Note preservation during conversion | Note re-ownership matches no row | `P4-CONVERT-NOTES-01` (FAIL) | 1 FAIL / 4 PASS |
| NC-05 | Conversion rollback | Conversion run on the non-transactional client | `P4-CONVERT-ROLLBACK-01` (FAIL) | 2 FAIL / 3 PASS |
| NC-06A | Tenant-wide payroll lock | Tenant-wide clause removed | `P4-TLOCK-BLOCKS-ALL-01` (FAIL) | 6 FAIL / 2 PASS |
| NC-06B | Tenant-wide lock isolation | Tenant restriction dropped from the tenant-wide clause | `P4-TLOCK-ISOLATION-01` (FAIL) | 2 FAIL / 6 PASS |
| NC-07 | Original contract document preservation | Termination overwrites `documentId` | `P4-TERM-LINK-01` (INFRA_ERROR: the migration's CHECK constraint refuses the write, HTTP 500, before any assertion) | 4 INFRA_ERROR / 2 SETUP_ERROR |
| NC-07B | Original contract document preservation | Termination clears `documentId` (allowed by the CHECK) | `P4-TERM-LINK-01` (FAIL: `CONTRACT_DOCUMENT_PRESERVED`) | 2 FAIL / 2 PASS / 2 SETUP_ERROR |
| Restored | — | — | — | **40 / 40 PASS** |

- **All ten mutations are detected.**
- NC-07 is reported separately: it is caught by the database constraint, which is a second line of defence, not by a test assertion. NC-07B reaches the application-level assertion.
- After the run, the compiled tree is byte-identical to the build (SHA-256 of every `dist` file).

**Static check.** The updated `doc:meta-check` was also mutation-tested: removing `assertDocumentMetadata` from `prepareAuthenticatedUpload` makes it fail (`48` §10).

## 5. Legacy harnesses (disposable PostgreSQL on :54400)

The template was rebuilt from the current schema (`db push`, canonical seed, dummy seed). Each harness runs on a fresh copy.

| Harness | Result |
|---|---|
| workflow equivalence / isolation / mutation-equivalence / mutation-isolation | 12/12, 11/11, 11/11, 11/11 |
| pipeline equivalence / isolation / mutation-isolation; workflow-config isolation | 12/12, 12/12, 17/17, 19/19 |
| attendance equivalence / isolation / mutation-isolation | 12/12, 12/12, 17/17 |
| attendance lock-period isolation (phase249) | **13/13** after the case 11 update below |
| audit-log read-equivalence / read-isolation / RBAC binding / CSV / HTTP / rate limit / envelope / tenancy | 14/14, 10/10, 15/15, 17/17, 19/19, 17/17, 17/17, 8/8 |
| notifications equivalence / isolation | 11/11, 11/11 |
| **22 harnesses** | **22 / 22 green** |

**phase249 case 11.**
- **First run: 12/13.** The case asserted that tenant B's own tenant-wide lock in month (Y, M) does not lock tenant B's employee. That is the pre-BD-41-B rule, the same predicate the lock self-test had.
- **The update** follows the approved BD-41-B rule and adds two cross-tenant checks: four concurrent checks instead of two.
- **Re-run: 13/13.**

**Other harnesses:**
- Contracts sync: 34 / 34.
- Document digest: 17 / 17, in both UTC and America/Los_Angeles.
- SaaS validation: all 6 suites passed.

## 6. Migration validations

| Validation | Result |
|---|---|
| Phase 4 (TW-006, BD-32, TW-005): `scripts/saas/phase4/migration-validation.mjs` | **99 / 99 PASS** (`52`) |
| SEC-35: `scripts/saas/sec35/migration-validation.mjs` | **62 / 62 PASS** |
| Clean chain (both) | Recorded: fails at `profile_notes`, as before Phase 4 |

## 7. Builds, type checks and static checks

| Gate | Result |
|---|---|
| Backend `npm run build` | exit 0 |
| Backend `tsc --noEmit -p tsconfig.json` | exit 0 |
| Frontend scoped `tsc` over the 9 changed frontend files and their imports | **5 errors at base `3802023`, 5 at head**. All 5 are pre-existing, in `WorkflowStageDetailsPage.tsx` (2) and `services/api.ts` (3). No new errors. A full frontend type check is not claimed |
| Frontend `vite build` | exit 0 (bundling only; not a type check) |
| Static checks (26) | 18 pass, 8 fail. The same 8 failed in the Phase 3 baseline (pre-existing): `i18n:check-keys`, `i18n:check-backend`, `i18n:check`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`. `tenant-filter` improved from 2 issues to 1. `doc:meta-check` failed on the first run after the REV-058 refactor; the check was corrected (`48` §10) and passes |

**i18n.** `i18n:check-keys` reports 5,083 missing keys against 5,025 in Phase 3. The whole increase is in the `pseudo` test locale (4,890 → 4,948): the 58 new keys are absent there, as are all other keys. The six supported locales are unchanged: en and ar complete; de, sk, ru and tr missing the same 32 pre-existing `settings.directZip.*` keys. Every Phase 4 key exists in all six languages.

## 8. What these results do not show

- Nothing here was run against production, a production-like copy or real data.
- The three migrations are validated **only** on synthetic databases. Their production application, and the BD-32 historical backfill, are not authorized (`52`).
- Zero XFAIL and 589 PASS do not prove the absence of other defects. The remaining security findings and release blockers are listed in `36`.
