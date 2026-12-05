# 55 — Phase 5 Acceptance Test Results

| Field | Value |
|---|---|
| Scope | Phase 5 Packages A – E (`54`), on branch `claude/tempworks-software2-improvements` |
| Environment | Local only: loopback PostgreSQL 16 instances, the production-mode security fixture (`09`), synthetic data. No production system, credential or real e-mail |
| Evidence | `evidence/phase5/`: `security-suite-results.json`, `negative-controls-p5.json`, `negative-controls-p1-p4.json`, `browser-results.json`, `executor-selftest.json`, `phase4-migration-validation.json`; screenshots `screenshots/phase5/` |
| Not claimed | Production readiness. Exactly-once delivery by the e-mail provider. Scheduling evidence from a UI label |

## 1. Full security suite

`env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

| Item | Result |
|---|---|
| Manifest | 635 declared / 635 executed / missing 0 / unexpected 0 / duplicates 0 |
| PASS | **629** |
| OBSERVED | 6 (pending decisions BD-07, BD-08, BD-09 ×3, BD-42; unchanged from Phase 4) |
| XFAIL / FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED | 0 / 0 / 0 / 0 / 0 / 0 |
| Fixture | qualified (folder migrations executed and resolved, including TW-023 / TW-022 / TW-021; `prisma migrate deploy`; real server boot; seeds) |
| Self-tests | pure 153 pass / 0 fail / 5 skipped; live 14 / 0 |
| Egress guard | 8 attempts blocked |

Phase 4 had 595 tests (589 PASS, 6 OBSERVED). Phase 5 adds 40: 15 in test 46 and 25 in test 47.

**First gate run (disclosed).** The first full run, before two corrections, gave 623 PASS / 5 FAIL / 1 INFRA_ERROR / 6 OBSERVED:
- **5 FAIL**: the test 47 worker tests. Earlier tests leave many due outbox rows and the worker claims the 50 oldest, so the synthetic rows were outside the batch under test. This was a test-isolation defect: the synthetic rows now carry an old `createdAt`, and no assertion changed (`7865936`).
- **1 INFRA_ERROR** (`PN-CONC-DELETE-01`, HTTP 500): a real regression from Package A. Note mutations authorized on a second pool connection inside their transaction, which exhausted the pool under 8 parallel deletes. Fixed in `e65ba56` (`54` §8 item 5).

The second run on the corrected code is the result above. Evidence: `evidence/phase5/security-suite-results.json`.

## 2. Phase 5 HTTP and service tests

**Test 46 — Package A (15).** All PASS.

| Area | Tests |
|---|---|
| REV-060 conversion under lock | `P5-CONVERT-TENANT-CONFLICT-01`, `P5-CONVERT-FOREIGN-RECORDS-01`, `P5-CONVERT-STATE-CHANGED-01`, `P5-CONVERT-TIER-CHANGED-01`, `P5-CONVERT-ACTOR-REVOKED-01` |
| P4-DOB | `P5-CONVERT-DOB-INVALID-01`, `P5-CONVERT-DOB-BULK-01`, `P5-DOB-NOT-AT-APPLICATION-01` |
| Bulk conversion capability | `P5-BULK-CONVERT-CAPABILITY-01` |
| REV-061 / REV-062 notes | `P5-NOTE-CONFLICT-HIDDEN-01`, `P5-NOTE-MUTATION-REVALIDATED-01`, `P5-STAGE-NOTE-CONFLICT-01` |
| REV-063 / P4-DOCUMENT-TYPE-ID | `P5-RD-FAIL-CLOSED-01`, `P5-RD-ID-REFERENCE-01`, `P5-RD-RECHECK-UNDER-LOCK-01` |

**Test 47 — notifications (25).** All PASS. Fixed clocks in 2027; captured transport (no e-mail leaves the process; the test refuses to run when a delivery key is configured).

| Area | Tests | What is asserted |
|---|---|---|
| Policy | `P5-POLICY-CALENDAR-01`, `P5-POLICY-INTERVALS-01`, `P5-POLICY-CLASSES-01` | Bratislava calendar across DST; Monday 08:00; interval validation (no repair); every event classified, unknown = TRANSACTIONAL |
| Expiry scan (BD-37) | `P5-EXPIRY-INTERVALS-01`, `P5-EXPIRY-NO-BURST-01`, `P5-EXPIRY-EXPIRED-01`, `P5-SCAN-BATCHING-01` | Type → global → built-in precedence; only the closest reached interval; one EXPIRED per lifecycle; batches beyond one page |
| Dedup | `P5-DEDUP-CONCURRENT-01` | Concurrent scans: exactly one reminder per key |
| Audience and preferences | `P5-AUDIENCE-01`, `P5-PREF-FAIL-CLOSED-01`, `P5-INAPP-NOT-DEFERRED-01` | Tenant members with the permission only; a preference error means no delivery; in-app never deferred |
| Mute and archive (BD-38) | `P5-MUTE-01`, `P5-MUTE-COMPLIANCE-VIEW-01`, `P5-ARCHIVE-ALERTS-01`, `P5-MUTE-AUTHZ-01`, `P5-MUTE-RENEWAL-01` | Reason required and audited; open alert stays open and listed; alert scan and expiring report still include the document; pending e-mail cancelled; no reminder; not in the digest; unmute resumes; archive resolves alerts with history kept; authorization; renewal clears |
| Outbox (BD-36) | `P5-OUTBOX-CLASSIFY-01`, `P5-OUTBOX-WEEKEND-01`, `P5-OUTBOX-REVALIDATE-01`, `P5-OUTBOX-TRANSPORT-01`, `P5-OUTBOX-CLAIM-01` | Weekend rows held to Monday 08:00 and re-deferred at delivery; security / transactional sent; revalidation cancels with a reason; SENT only on acceptance, FAILED after 3; claim token, lease recovery, a stale worker cannot settle |
| Digest | `P5-DIGEST-WEEKEND-01`, `P5-DIGEST-PREF-01`, `P5-DIGEST-5000-01` | One durable weekend deferral run once on Monday; preference error excludes; 5,200 documents across two tenants all included, none cross-tenant |
| BD-48 | `P5-BD48-GLOBAL-CONFIG-01` | Tenant SA / HRM get 403 on every global write and nothing changes; PlatformAdmin OPERATOR succeeds and is audited |

**Changed existing test.** `23-package-b-isolation` `SET-JOBTYPE-MASS-01` now authenticates as the PlatformAdmin, because BD-48 makes the endpoint platform-only. Its mass-assignment assertion is unchanged. The tenant-admin refusal is asserted by `P5-BD48-GLOBAL-CONFIG-01`. No other existing test was changed.

## 3. Negative controls

`node test/security/negative-controls.mjs` (committed). Each control mutates one compiled guard, runs the guarding test files, and counts as CAUGHT only when a guarding test fails with **assertion or declared-constraint evidence** (A9). The build is then restored and the guarding files must pass again.

**Phase 5 controls (NC-08 – NC-15)** — `evidence/phase5/negative-controls-p5.json`

| Control | Guard removed | Caught by | Counts with the mutation |
|---|---|---|---|
| NC-08 | Ledger claim ignored (reminder created although the key exists) | `P5-DEDUP-CONCURRENT-01`, `P5-EXPIRY-INTERVALS-01` | 4 FAIL / 21 PASS |
| NC-09 | No class is weekend-deferrable | `P5-POLICY-CLASSES-01`, `P5-OUTBOX-CLASSIFY-01`, `P5-OUTBOX-WEEKEND-01` | 3 FAIL / 22 PASS |
| NC-10 | Revalidation always "still valid" | `P5-OUTBOX-REVALIDATE-01` | 2 FAIL / 23 PASS |
| NC-11 | A rejected send recorded as SENT | `P5-OUTBOX-TRANSPORT-01` | 1 FAIL / 24 PASS |
| NC-12 | Preference read error means "deliver" | `P5-PREF-FAIL-CLOSED-01` | 3 FAIL / 22 PASS |
| NC-13 | Expiry scan ignores the mute | `P5-MUTE-01` | 1 FAIL / 24 PASS |
| NC-14 | `PATCH /settings/job-types/:id` loses its platform gate | `P5-BD48-GLOBAL-CONFIG-01` | 1 FAIL / 24 PASS |
| NC-15 | Digest stops after its first batch | `P5-DIGEST-5000-01` | 1 FAIL / 24 PASS |

Restored build: test 47 25 / 25 PASS (green). This run was on the code before `e65ba56` and `7865936`. Neither touches a mutated anchor.

**Phase 4 controls re-run on the Phase 5 code (NC-01 – NC-07B)** — `evidence/phase5/negative-controls-p1-p4.json`

| Control | Guard removed | Verdict | Caught by | Counts with the mutation |
|---|---|---|---|---|
| NC-01 | Required-document enforcement | CAUGHT | `P4-TRANSITION-DOCS-GATE-01` | 3 FAIL / 11 PASS |
| NC-02 | Approval-required stage without approvers | CAUGHT | `P4-TRANSITION-FOREIGN-APPROVER-01` | 1 FAIL / 6 PASS |
| NC-03A | Private-note visibility (API) | CAUGHT | `P4-NOTE-PROFILE-PRIVATE-01`, `P4-CONVERT-NOTES-01` | 4 FAIL / 8 PASS |
| NC-03B | Private-note visibility (board reader) | CAUGHT | `P4-NOTE-BOARD-LATEST3-01`, `P4-NOTE-VIEWALL-01` | 2 FAIL / 5 PASS |
| NC-04 | Note preservation during conversion | CAUGHT | `P4-CONVERT-NOTES-01` | 1 FAIL / 4 PASS |
| NC-05 | Conversion rollback | CAUGHT | `P4-CONVERT-ROLLBACK-01` | 2 FAIL / 3 PASS |
| NC-06A | Tenant-wide payroll lock | CAUGHT | `P4-TLOCK-BLOCKS-ALL-01` | 6 FAIL / 2 PASS |
| NC-06B | Tenant-wide lock isolation | CAUGHT | `P4-TLOCK-ISOLATION-01` | 2 FAIL / 6 PASS |
| NC-07 | Termination overwrites the contract's `documentId` | **NOT_CAUGHT** (by a test) | — (`P4-TERM-LINK-01`: INFRA_ERROR, the TW-006 CHECK constraint refuses the write with HTTP 500) | 4 INFRA_ERROR / 2 SETUP_ERROR |
| NC-07B | Termination clears `documentId` (allowed by the CHECK) | CAUGHT | `P4-TERM-LINK-01` | 2 FAIL / 2 PASS / 2 SETUP_ERROR |

Restored build: 40 / 40 PASS (green). The runner exits 1 because NC-07 is not caught.

**NC-07** is the same situation as in Phase 4 (`49` §4). The database constraint stops the mutated code, but no test assertion observes it: the request ends as HTTP 500, which the runner classes as INFRA_ERROR. Under the A9 evidence rules an INFRA_ERROR is never success, so NC-07 is reported as not caught and is **not** counted. The guard it targets is covered at application level by NC-07B. Making the constraint refusal observable (a declared-constraint expectation in `P4-TERM-LINK-01`) is a possible later test improvement. It was not made here, because Phase 5 does not change that test.

## 4. Browser acceptance (14 / 14)

`backend/test/browser/phase5-acceptance.mjs`, against `test/browser/serve-fixture.mjs` (production-mode API on the security fixture, built SPA). Chromium 1440 × 900 unless stated. The browser run used the build at `ddb795e`, before the note-transaction fix `e65ba56`. That fix changes only which connection the note authorization uses, and no browser check exercises it. Evidence: `evidence/phase5/browser-results.json`, screenshots `screenshots/phase5/p5-*.png`.

| Check | Actor | Result |
|---|---|---|
| P5BR-01 Mute reason required | HR Manager | PASS: Mute disabled for an empty and a blank reason; nothing stored |
| P5BR-02 Mute applied | HR Manager | PASS: toast; badge with the reason in its tooltip; database muted by the actor with the reason; audit row; compliance alert still OPEN |
| P5BR-03 Muted still visible | Compliance Officer | PASS: row listed with the badge; open alert returned by the compliance API |
| P5BR-04 Unmute | HR Manager | PASS: confirmation; badge gone; database cleared; UNMUTED audit row |
| P5BR-05 No mute control without update capability | Read-only role | PASS: row visible, no mute / unmute control |
| P5BR-06 Document types read-only | Tenant System Admin | PASS: no Add, no edit links; intervals card read-only (60, 30, 14, 7 built-in) |
| P5BR-07 Job types read-only | Tenant System Admin | PASS: zero management buttons |
| P5BR-08 Document type view read-only | Tenant System Admin | PASS: no Edit / Deactivate; a forced save is refused with the platform-administrator message; nothing stored |
| P5BR-09 Global intervals invalid | PlatformAdmin | PASS: duplicate and out-of-range messages; Save disabled; nothing stored |
| P5BR-10 Global intervals save and reset | PlatformAdmin | PASS: 90, 30, 7 stored and shown; reset to built-in; two audit rows |
| P5BR-11 Per-type override invalid | PlatformAdmin | PASS: "At most 6 intervals."; nothing stored |
| P5BR-12 Per-type override saved | PlatformAdmin | PASS: `[45, 10]` stored; audit `{from: [], to: [45, 10]}` |
| P5BR-13 Date of birth required at conversion | Tenant System Admin | PASS: refused; not converted; no placeholder date; no employee. See F-1 |
| P5BR-14 Arabic RTL, 390 × 844 | HR Manager | PASS: `dir=rtl`; mute dialog and intervals card in Arabic with no English UI words; dialog inside the viewport |

Two check-definition corrections were made during the run; neither changed what the product must do:
- **P5BR-12** first compared the audit JSON as a string, and the key order differed. It now compares `from` and `to` separately. Same values.
- **P5BR-13** first required the words "date of birth". The toast names the field as `dateOfBirth` (F-1). The check now accepts either and still requires the refusal, no conversion, no placeholder date and no employee.

**F-1 (found, pre-existing, not fixed).**
- `apiFetch` (`src/app/services/api.ts`) builds its error from `message`, `statusCode` and `error` only. It drops the server's `code` and `params`.
- As a result, `apiError` never finds a code, and the six-language error catalogue (`errors.json`, which already has `applicant.CONVERT_MISSING_DATE_OF_BIRTH` in all six languages) is never used for API errors. Users see the server's English message.
- This has been the case since the imported snapshot (`4a90a8d`). It is not a Phase 5 change.
- Fixing it changes the text of every API error in the application. It is therefore proposed separately (`08` Phase 5 proposals) and was not done here.
- The Phase 5 dialogs validate on the client with localized messages (P5BR-01, -09, -11, -14).

## 5. Migrations (local only)

| Check | Result | Evidence |
|---|---|---|
| Guarded executor self-test (TW-006, BD-32, TW-005, TW-023, TW-022, TW-021) | **74 / 74 PASS** | `57` §2, `evidence/phase5/executor-selftest.json` |
| Phase 4 migration validation re-run with Phase 5 code | **102 / 102 PASS** | `57` §3, `evidence/phase5/phase4-migration-validation.json` |
| Security fixture build (folder migrations executed and resolved, including the three Phase 5 migrations, then `prisma migrate deploy`) | qualified | `55` §1 |

`prisma db push` was not used as the evidence of migration correctness.

## 6. Legacy harnesses, contracts, digest, SaaS validation

| Gate | Result |
|---|---|
| Legacy SaaS harnesses (22, fixture rebuilt on the Phase 5 schema, see below) | 22 / 22 harnesses pass (every case) |
| Contracts sync harness | 34 passed, 0 failed |
| Document digest harness | 17 passed, 0 failed (also under `TZ=America/Los_Angeles`) |
| `saas:validate` | All 6 suites passed |
| Backend build and `tsc --noEmit` | Green |

<details><summary>Harness results</summary>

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

</details>

**Harness fixture and fail-closed preferences.** With the Phase 4 recipe (`prisma db push` plus seeds), `saas:phase2-notifications-isolation` gave 10 / 11. That recipe never runs the application's start-up DDL. The production start-up adds `notification_preferences.preferences` and `roles.notificationDefaults`; without them every preference read failed. Before Phase 5 such a failure meant "deliver", so the harness passed. Since REV-059 it means "do not deliver" (`56` §8), and the harness case that expects a delivery to an authorized member failed. That is the intended behaviour on an unhealthy schema, not a regression. The harness fixture now runs the application's own start-up step (`PrismaService.onModuleInit`, idempotent drift-heal) once before the template is taken, as every production start does. The harness itself was not changed.
| Frontend | Vite production build green (not used as a type check). Scoped type check of the changed frontend files: no new errors |

## 7. Static checks: baseline vs new

The same 8 checks fail as at the Phase 0 baseline; **no new failing check**.

| Check | Phase 4 final | Phase 5 final | Note |
|---|---|---|---|
| `i18n:check-keys`, `i18n:check` | 5,083 missing | 5,124 missing | +41, all in the `pseudo` locale, which has no files (every new English key is reported missing there). The six shipped locales have every Phase 5 key. The 32 `settings.directZip.*` keys missing in de / ru / sk / tr are pre-existing |
| `i18n:check-backend` | fail | fail | Pre-existing (`events.employeeContractExpiring.body`) |
| `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` | fail | fail | Pre-existing, unchanged |
| All other checks (19) | pass | pass | — |

## 8. Summary

| Gate | Result |
|---|---|
| Full suite | 635 / 635: 629 PASS, 6 OBSERVED, 0 XFAIL, 0 FAIL, 0 INFRA_ERROR |
| Phase 5 tests | 46: 15 / 15; 47: 25 / 25 |
| Negative controls | 17 of 18 caught with assertion evidence (NC-08 – NC-15: 8 / 8; NC-01 – NC-07B: 9 / 10); NC-07 not caught by a test (refused by the database constraint, reported separately); restored builds green |
| Browser | 14 / 14 |
| Migrations (local) | 74 / 74; 102 / 102 |
| Harnesses | 22 / 22 |
| Static checks | No new failure |

These results are local evidence for the approved scope. They do not authorize a merge, a deployment, or any production migration.
