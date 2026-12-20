# 61 — Phase 6 Acceptance Test Results

| Field | Value |
|---|---|
| Scope | Phase 6 Packages A – E (`60`), on branch `claude/tempworks-software2-improvements`; final backend commit `5a05873`, final frontend commit `d627034` (F-1 framework texts; no backend change) |
| Environment | Local only: loopback PostgreSQL 16 instances, the production-mode security fixture (`09`), synthetic data. No production system, credential or real e-mail; no real financial transaction |
| Evidence | `evidence/phase6/`: `security-suite-results.json`, `negative-controls-*.json`, `browser-results.json`, `executor-selftest.json`, `gates-summary.json`; screenshots `screenshots/phase6/` |
| Not claimed | Production readiness. Exactly-once delivery by the e-mail provider. Scheduling, deduplication, delivery or financial atomicity from a screen or a UI label |

## 1. Full security suite

`env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

Final run on the final code (`5a05873`), fresh fixture, `2026-12-05T13:32Z`; evidence `evidence/phase6/security-suite-results.json`.

| Item | Result |
|---|---|
| Manifest | 703 declared, 703 executed; none missing, unexpected or duplicated |
| Outcomes | **698 PASS**, **5 OBSERVED** (`BD07-PERMISSION-REVOKE`, `BD08-PLATFORM-NOTIFICATIONS`, `BD09-DOC-MISMATCH`, `BD09-DOC-NULL-TENANT`, `BD09-WF-ASSIGNMENT-MISMATCH`: decision probes whose decisions are still pending), **0** XFAIL, FAIL, XPASS, SETUP_ERROR, INFRA_ERROR, BLOCKED |
| Runner self-tests | pure 153 passed / 0 failed (5 skipped by design); live 14 / 0 |
| Egress guard | 8 outbound attempts blocked (self-test and test probes); no external connection |
| Fixture | `qualified`; the one qualification is the pre-existing `B5:finance_transaction_types` (no tested area) |

**First final run (disclosed):** on `24affb2` the suite gave 697 PASS / **1 FAIL** / 5 OBSERVED. The failure was `P5-OUTBOX-REVALIDATE-01` (a malformed stored preference matrix was retried instead of cancelled), a regression introduced by `24affb2` itself. It was fixed in `5a05873` (§10) and the full suite was re-run from a fresh fixture with the result above. No assertion was changed.

Zero XFAIL is not a claim that the system is secure as a whole: it means every test in the manifest that encodes a known defect now passes against the fixed code.

## 2. Phase 6 HTTP and service tests (66 new test ids)

Fixed clocks in 2027 – 2028; captured transport (no e-mail leaves the process; the tests refuse to run when a delivery key is configured); synthetic tenants, users and financial data.

| File | Tests | Result | What is asserted (detail and per-criterion mapping) |
|---|---|---|---|
| `48-phase6-notification-reliability` | 18 | **18 PASS** | REV-066 – REV-071, R-3, R-4: per-event digest preferences, `UNKNOWN` not consumed, no repeat, weekend intervals, Monday eligibility, two instances, crash resume, delivery outcomes, calendar, bounded processing, delivery revalidation, in-app ownership, contract and workflow subject ledger, Send All authority, platform downgrade and removal (`62` §2) |
| `49-phase6-document-type-refs` | 8 | **8 PASS** | Rename, legacy names, strict refusal, deduplication, fail closed, stage templates, BD-48, reconciliation (`60` §3) |
| `50-phase6-note-reminders` | 13 | **13 PASS** | TW-019 / BD-34 criteria C1 – C7 except the browser item (`63` "Test 50") |
| `51-phase6-appointments` | 13 | **13 PASS** | TW-020 / BD-35 criteria D1 – D8 except the browser item (`63` "Test 51") |
| `52-phase6-bulk-finance` | 14 | **14 PASS** | TW-026 / BD-39 – BD-42, BD-41-C: preview, commit, permission, tenant selection, validation, stale preview, employee / tenant / concurrent locks, individual-path locks, rollback, audit failure, idempotency (sequential and concurrent) (`64`) |
| `08-coverage-gaps` (changed) | 3 new | **3 PASS** | `ATT-BULK-UPSERT-SAME-01`, `-CROSS-01`, `-VALIDATION-01` replace the OBSERVED probe `BD42-ATT-BULK-UPSERT` (BD-42 approved the fix) |

**Changed existing tests** (assertions kept or strengthened, never weakened):
- `35-phase3-document-digest` and `47-phase5-notifications`: adapted to segmented digest delivery and the durable run (`62` §1, §2.3). `P5-DIGEST-5000-01` counts rows across several segment e-mails of one recipient; the per-tenant and no-truncation assertions are unchanged.
- `08-coverage-gaps`: one OBSERVED decision probe converted into three behavioural tests (only because BD-42 was approved).
- No other existing test was changed. The 5 remaining OBSERVED probes (BD-07, BD-08, BD-09 ×3) are untouched: their decisions are still pending.

**Tests strengthened during the gates** (`d446a7a`):
- `P6-REM-RETRY-01`: step `DELIVERY_RETRIED_NOT_CANCELLED` — an e-mail whose preference is unreadable at delivery stays `PENDING` with `lastError` "revalidation failed" and nothing sent; step `DELIVERED_WHEN_READABLE` — delivered exactly once afterwards.
- `P6-BULK-SELECTION-01`: a tenant user naming another or an unknown tenant gets 403 `TENANT.SELECTION_NOT_AUTHORIZED`; a platform operator naming another tenant gets 400 `FINANCE.BULK_TENANT_MISMATCH`, an unknown tenant 400 `TENANT.NOT_FOUND`.

## 3. Negative controls

`node test/security/negative-controls.mjs` (committed). Each control mutates one compiled guard in `dist/`, runs the guarding test files on a fresh fixture, and counts as CAUGHT only when an expected test fails with **assertion or declared-constraint evidence**. An HTTP 500, INFRA_ERROR or SETUP_ERROR is never counted as a catch. The build is then restored byte for byte (SHA-256 verified per file; `restore()` throws on any mismatch) and the guarding files must pass again.

Final run on the final build (backend `5a05873`; control definitions `ec7ae2d`), `2026-12-05T14:33Z` – `15:17Z`, every control from NC-01 to NC-30 in one run; evidence `evidence/phase6/negative-controls-final.json`.

**Result: 32 of 33 controls CAUGHT with assertion evidence; NC-07 NOT_CAUGHT; restored build GREEN** (the 12 guarding files, 131 / 131 PASS after the last restore). The runner exits 1 because NC-07 is not caught; that is the expected, reported state.

| Control | Gate | Mutation | Caught by (assertion evidence) | Verdict |
|---|---|---|---|---|
| NC-01 | resolver reports a stage complete only when every mandatory document is SATISFIED (BD-20 / BD-31) | resolver always reports complete = true | `P4-TRANSITION-DOCS-GATE-01` | **CAUGHT** |
| NC-02 | a stage requiring approval with no eligible approver cannot be completed (BD-31) | eligible-approver check disabled | `P4-TRANSITION-FOREIGN-APPROVER-01` | **CAUGHT** |
| NC-03A | private profile notes are readable only by the author and note administrators of the owning tenant (BD-30 / BD-32) | privacy predicate and privacy where-fragments removed (profile-note API) | `P4-NOTE-PROFILE-PRIVATE-01`, `P4-CONVERT-NOTES-01` | **CAUGHT** |
| NC-03B | the board latest-3 / View All reader applies privacy before the limit (BD-30) | privacy clauses removed from the unified notes reader SQL | `P4-NOTE-BOARD-LATEST3-01`, `P4-NOTE-VIEWALL-01` | **CAUGHT** |
| NC-04 | candidate notes move to the employee inside the conversion transaction (BD-33) | note re-ownership statement matches no row | `P4-CONVERT-NOTES-01` | **CAUGHT** |
| NC-05 | candidate-to-employee conversion runs in one transaction (REV-054) | conversion statements run on the non-transactional client (each statement autocommits) | `P4-CONVERT-ROLLBACK-01` | **CAUGHT** |
| NC-06A | a tenant-wide lock (employeeId NULL) blocks every employee of that tenant (BD-41-B) | tenant-wide clause removed from the lock lookups | `P4-TLOCK-BLOCKS-ALL-01` | **CAUGHT** |
| NC-06B | a tenant-wide lock of one tenant never blocks another tenant (BD-41-B / SEC-35) | tenant restriction dropped from the tenant-wide clause | `P4-TLOCK-ISOLATION-01` | **CAUGHT** |
| NC-07 | ending a contract with a termination document never replaces the original contract document (TW-006) | termination upload also overwrites contract.documentId | — (only infrastructure / setup evidence (not accepted)) | **NOT_CAUGHT** |
| NC-07B | ending a contract never clears the original contract document link (TW-006) | termination upload clears contract.documentId (allowed by the CHECK constraint) | `P4-TERM-LINK-01` | **CAUGHT** |
| NC-08 | one reminder per document, interval and recipient: the in-app row is created only when the ledger key was claimed (TW-021 / BD-37) | the reminder is created even when the ledger key already existed | `P5-DEDUP-CONCURRENT-01`, `P5-EXPIRY-INTERVALS-01` | **CAUGHT** |
| NC-09 | scheduled / expiry / informational e-mail due on Saturday or Sunday waits for Monday 08:00 Europe/Bratislava (BD-36) | no event class is weekend-deferrable | `P5-POLICY-CLASSES-01`, `P5-OUTBOX-CLASSIFY-01`, `P5-OUTBOX-WEEKEND-01` | **CAUGHT** |
| NC-10 | a queued e-mail is re-checked (membership, permission, preference, address, subject tenant, document) right before delivery (TW-021) | the worker treats every queued row as still valid | `P5-OUTBOX-REVALIDATE-01` | **CAUGHT** |
| NC-11 | an outbox row becomes SENT only when the transport accepted the message (TW-021) | a rejected send is recorded as SENT | `P5-OUTBOX-TRANSPORT-01` | **CAUGHT** |
| NC-12 | an unreadable preference is never permission to deliver (TW-021) | a preference read error means "deliver" | `P5-PREF-FAIL-CLOSED-01` | **CAUGHT** |
| NC-13 | a muted document produces no expiry reminder (TW-023 / BD-38) | the expiry scan ignores the mute (its query filter and the shared reminder-subject rule) | `P5-MUTE-01` | **CAUGHT** |
| NC-14 | only an authorized PlatformAdmin changes a global job category (BD-48) | PATCH /settings/job-types/:id loses its platform gate | `P5-BD48-GLOBAL-CONFIG-01` | **CAUGHT** |
| NC-15 | the digest reads every alert document in cursor batches (REV-059) | the digest stops after its first batch | `P5-DIGEST-5000-01` | **CAUGHT** |
| NC-16 | every digest row is filtered on the recipient's e-mail preference for ITS event (REV-066) | a "no" preference for an event no longer excludes its rows | `P6-DIGEST-PREF-EVENT-01` | **CAUGHT** |
| NC-17 | one EMAIL ledger key per (tenant, recipient, document, lifecycle, event, interval): a sent reminder is not sent again (REV-067) | the digest claims a fresh, never-conflicting ledger key every run | `P6-DIGEST-NO-REPEAT-01` | **CAUGHT** |
| NC-18 | a deferred (weekend) digest run is never consumed before it becomes eligible on Monday 08:00 Europe/Bratislava (REV-068 / BD-36) | a run is claimed whatever its eligibility time | `P6-DIGEST-MONDAY-EARLY-01`, `P6-DIGEST-WEEKEND-INTERVALS-01` | **CAUGHT** |
| NC-19 | only the worker holding the run's current claim token writes to it; a recovered (stale) worker is refused (REV-068 / R-4) | the run lock no longer checks the claim token | `P6-DIGEST-CRASH-RESUME-01` | **CAUGHT** |
| NC-20 | a reminder follows the authoritative owner tenant; a document stamped with another tenant reminds nobody (REV-070) | the document's own tenant stamp wins over its owner | `P6-DIGEST-REVALIDATE-01` | **CAUGHT** |
| NC-30 | a document whose tenant stamp conflicts with its owner reminds nobody in-app (REV-070) | the document-stamp / owner-tenant conflict check is skipped (the owner tenant wins silently) | `P6-INAPP-OWNERSHIP-01` | **CAUGHT** |
| NC-21 | a removed or downgraded PlatformAdmin is refused inside the write transaction (REV-071) | the in-transaction platform level re-check always passes | `P6-PLATFORM-REMOVED-01`, `P6-PLATFORM-DOWNGRADE-01` | **CAUGHT** |
| NC-22 | a job category requirement configured by documentTypeId survives renaming the document type (TW-005 / P6-DOCUMENT-TYPE-SCHEMA) | the resolver ignores the stored id references and falls back to names | `P6-DTREF-RENAME-01` | **CAUGHT** |
| NC-23 | a reminder of a private note can be assigned only to a user who may read the note (TW-019 / BD-34) | the assignee's note access is no longer checked | `P6-REM-PRIVATE-01` | **CAUGHT** |
| NC-24 | an appointment is visible and changeable only within the authorized scope of its person (TW-020 / BD-35) | the person scope check of an existing appointment is skipped | `P6-APT-FOREIGN-01` | **CAUGHT** |
| NC-25 | bulk financial transactions need the independent finance:bulk-create permission; finance:create is not bulk authority (BD-42) | the bulk permission is the ordinary finance:create | `P6-BULK-PERMISSION-01` | **CAUGHT** |
| NC-26 | the aggregate batch audit is written in the batch transaction: an audit failure leaves no batch and no record (BD-40 atomicity, BD-42 audit; authorization §8 E6, E9) | the aggregate audit is written best-effort outside the transaction | `P6-BULK-AUDIT-FAIL-01` | **CAUGHT** |
| NC-27 | one committed batch per (actor, idempotency key): a retried submission replays it (authorization §8 E7) | the stored idempotency key is no longer the client's key | `P6-BULK-IDEMPOTENCY-01`, `P6-BULK-IDEMPOTENCY-CONCURRENT-01` | **CAUGHT** |
| NC-28 | a financial write into a month locked for the employee is refused (BD-41-C) | employee-specific locks are not reported | `P6-BULK-LOCK-EMPLOYEE-01`, `P6-FIN-LOCK-INDIVIDUAL-01` | **CAUGHT** |
| NC-29 | a financial write into a month locked tenant-wide for the employee's tenant is refused (BD-41-C / BD-41-B) | tenant-wide locks are not reported | `P6-BULK-LOCK-TENANT-01` | **CAUGHT** |

**NC-07 (reported separately, as in Phase 5).** The mutation removes the code guard that keeps the original contract document, but the database constraint added by the TW-006 migration still refuses the write. The guarding tests therefore see HTTP 500 (`INFRA_ERROR`), not an assertion failure. An HTTP 500 is never counted as a catch, so NC-07 stays NOT_CAUGHT: the invariant is held by the database, not demonstrated by a test. NC-07B (the same invariant one layer up) is caught.

**How this result was reached (disclosed).**
- The first full run on the final build stopped at NC-11: its anchor occurred twice in the compiled worker because Phase 6 added a second transport-acceptance check (the digest path). The runner refuses an ambiguous anchor before writing anything.
- After re-anchoring NC-11 and NC-15 (`282dd8f`), the second run reported NC-13 and NC-15 NOT_CAUGHT. NC-13: Phase 6 (REV-070) added a second, independent mute guard (the shared reminder-subject rule), so removing only the scan filter was masked. NC-15: the re-anchor had targeted the durable-run scan, while the guarding test drives `runOnce`. Both were redesigned to mutate the paths their tests exercise (`ec7ae2d`); no product code and no assertion changed. That run was stopped by the session's background time limit during NC-30, leaving NC-30's mutation in `dist`; `dist` was rebuilt from source, every anchor was verified intact (38 / 38), and the full set was run again with the result above.
- Earlier evidence kept for the record: `negative-controls-nc16-nc29-first-run.json` (older build; NC-20 first NOT_CAUGHT), `negative-controls-nc20-corrected.json`, `negative-controls-nc30.json`.

Zero XFAIL and 32 caught controls are not a claim that the system is secure as a whole: a negative control shows that one named guard is observed by one named test.

## 4. Browser acceptance

`backend/test/browser/phase6-acceptance.mjs` (committed, `70d9f73`) against the production-mode fixture: the real API and the Vite production build of the SPA, synthetic tenants and users, fixed future dates. Each check acts in the browser and then reads the database; a check passes only if both the screen and the stored rows are right. Evidence: `evidence/phase6/browser-results.json`, 29 screenshots in `screenshots/phase6/`.

**Result: 17 / 17 PASS** (final run on `d627034`, a fresh fixture).

| Check | Criterion | What the browser did and what was verified |
|---|---|---|
| P6BR-01 | C7 (TW-019) | Create a reminder under a note: one assignee, 06.03.2027 09:00 Europe/Bratislava → stored `08:00Z`, local date / time kept, `CREATED` event; the zone hint and row shown |
| P6BR-02 | C7 | Reassign from the picker to the tenant administrator: version 2, `REASSIGNED` by the HR user, time unchanged, row shows the new assignee |
| P6BR-03 | C2, C7 | Private note: the picker offers only users who may read it (author, administrators), never the non-author HR Manager; a forged request naming one is refused 400 `NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED`; controlled toast; nothing stored |
| P6BR-04 | C7 | Complete one reminder and cancel another with a reason: statuses, actors, reason and events stored; badges and history shown; nothing deleted |
| P6BR-05 | D8 (TW-020) | Candidate appointment with a reminder from the candidate profile: APPLICANT-owned, `08:30Z`, reminder `07:00Z`, responsible HR, `CREATED` |
| P6BR-06 | D8 | Employee appointment from the employee profile, no reminder, responsible the administrator |
| P6BR-07 | D8 | Reschedule and change location (version 2), then cancel with a reason (version 3); events kept; row kept |
| P6BR-08 | D8 | Appointment list: search by person; the default status filter (Scheduled) hides the cancelled one; All, Cancelled, Scheduled and person-type filters give the exact counts |
| P6BR-09 | D8, TW-018 | Convert the candidate in the browser: the appointment keeps id, schedule, reminder, responsible user, notes and status (version + 1, `CONVERTED`), the note reminder is unchanged; both shown on the new employee profile |
| P6BR-10 | E13 (TW-026) | Select 3 employees; the bulk button counts them and is disabled with none selected |
| P6BR-11 | E13 | Server preview shown: 3 of 3 eligible, total 37.02 EUR equal to the server's; nothing written |
| P6BR-12 | E13 | Confirm: 3 records sharing one batch (total 37.02, 3 employees, actor), one aggregate audit row; the result names the batch |
| P6BR-13 | E13, BD-41-C | A payroll lock on one employee: the preview names 06.2027, Confirm stays disabled; a direct confirmation is refused 400 `FINANCE.PERIOD_LOCKED`; nothing written |
| P6BR-14 | E13, BD-39 | Without `finance:bulk-create` no bulk button; the permission revoked after a preview → confirmation refused 403 (the route guard's `GENERIC.FORBIDDEN`), shown as the localized message, not the framework text; nothing written |
| P6BR-15 | B1 (F-1) | The forged-assignee refusal in German and Arabic: the toast equals `errors.json` of that language, no English, no code; Arabic `dir=rtl`; nothing stored |
| P6BR-16 | TW-005 | A document type required by a job type is renamed in the browser: the job type shows the new name, the stored reference is the same row and id (`RESOLVED`), a candidate of the job type still requires the type |
| P6BR-17 | C7, D8, E13 | Arabic: reminder row, appointment card, appointment list and bulk preview are in Arabic with no English UI words, `dir=rtl` on desktop and on a 390 px phone screen; the bulk dialog fits the screen; nothing committed |

**First runs (disclosed).** The first run gave 6 / 17 and the second 15 / 17. The failures were script defects, corrected without weakening an assertion: one note text was a prefix of another, so the locator picked the wrong note; an API token cached at the start of the run expired (fresh login per setup call); the bulk check queried a non-existent `employeeId` column (records are keyed by `entityType` / `entityId`); the employee search placeholder was matched in English in the Arabic run; the list check ignored the product's default status filter (it now asserts it); the conversion check expected an unchanged version although conversion increments it by design (`P6-APT-CONVERSION-01`; it now asserts version + 1). One failure was a **product defect**: P6BR-14 showed the framework's English "Forbidden resource" to the user. Fixed in `d627034` (§10); the expected code was also corrected to the route guard's `GENERIC.FORBIDDEN` (the service's `FINANCE.BULK_NOT_PERMITTED` is accepted too).

A screen is not evidence of scheduling, deduplication, delivery or financial atomicity; those rest on tests 48 – 52.

## 5. Migrations (local only)

| Check | Result | Evidence |
|---|---|---|
| Guarded executor self-test (all 11 managed migrations: TW-006, BD-32, TW-005, TW-023, TW-022, TW-021 and the five Phase 6 ones; environment refusals, guarded apply in order, exact catalogue, idempotency, constraints, 20 conflict scenarios X16 – X25, recovery and re-apply, `db push` shape, never at start-up) | **157 / 157 PASS** | `65` §8, `evidence/phase6/executor-selftest.json` |
| SEC-35 migration validation (`scripts/saas/sec35/migration-validation.mjs`, scratch PostgreSQL 16) | **62 / 62 PASS** | `evidence/phase6/sec35-migration-validation.json` |
| Phase 4 migration validation (`scripts/saas/phase4/migration-validation.mjs`) | **102 / 102 PASS** | `evidence/phase6/phase4-migration-validation.json` |
| Security fixture build (all 25 folder migrations executed and resolved, including the five Phase 6 ones, then `prisma migrate deploy` and a real server boot) | qualified | §1 |
| Document-type reconciliation (`reconcile.mjs --report`, `--apply --local-only` twice) on a scratch database | report read-only; apply idempotent; nothing guessed | `65` §3.8, `P6-DTREF-RECONCILE-01` |

`prisma db push` was not used as the evidence of migration correctness.

## 6. Legacy harnesses, contracts, digest, SaaS validation

All re-run on the final code (`5a05873`); evidence `evidence/phase6/gates-summary.json`.

| Gate | Result |
|---|---|
| 22 legacy SaaS harnesses (workflow, pipeline, attendance, audit-log, notifications equivalence and isolation; rebuilt scratch database) | **22 / 22 exit 0; 298 / 298 cases PASS** |
| Contracts sync harness | **34 passed · 0 failed** |
| Document digest harness | **17 passed · 0 failed**; with `TZ=America/Los_Angeles` **17 / 0** |
| `npm run saas:validate` | **All 6 suites passed** (feature-flags 6, als-context 7, rls-helpers 7, tenant-scoped-models 5, tenant-aware-job-processor 3, reports-scaffolding 17) |
| Targeted re-runs of the changed existing files `35`, `47` with `48`, `50`, `51` | 76 PASS |

## 7. Builds and type checks

| Check | Result |
|---|---|
| Backend `tsc --noEmit` | Clean |
| Backend `nest build` | Green (rebuilt after `5a05873`) |
| Frontend Vite production build | Green (not used as a type check) |
| Scoped frontend type check (`tsc` over the changed frontend files, re-run after `d627034`) | One error, pre-existing at the baseline: `src/app/services/api.ts` `skipContentType` (line 2640). No new error |
| Mutation-body guard (`node scripts/ci/mutation-body-guard.mjs`) | **OK**: 35 controllers, 180 mutation bodies — 114 class DTO, 19 single primitive field, 47 unvalidated, all 47 inventoried (Phase 5: 32 / 166 / 100 / 19 / 47). Every new Phase 6 body is a class DTO |
| API error localization check (`node scripts/api-error-localization-check.mjs`, F-1) | **183 passed, 0 failed** after `d627034` (six languages, Arabic script and parameters, fallbacks, framework default texts, malformed payloads, `apiFetch` end to end); 175 / 0 before it |

## 8. Static checks: baseline vs new

The same 8 checks fail as at the Phase 0 baseline and at Phase 5; **no new failing check** on the final code (re-run after the last backend commit; `i18n:check-literals`, `ui:error-check` and `i18n:check-keys` re-run after `d627034` with the same results).

| Check | Phase 5 final | Phase 6 final | Note |
|---|---|---|---|
| `i18n:check-keys`, `i18n:check` | 5,124 missing | 5,345 missing | +221. The non-`pseudo` lines are unchanged: only the 32 pre-existing `settings.directZip.*` keys in each of de / ru / sk / tr. Every other missing key is in the `pseudo` locale, which has no files (every new English key is reported missing there). The six shipped locales have every Phase 6 key |
| `i18n:check-backend` | fail | fail | Pre-existing (contract-expiry event keys); 12 findings, the same as at baseline |
| `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` | fail | fail | Pre-existing, unchanged |
| All other checks (19) | pass | pass | — |

**Regressions found by the static gate and fixed** (`8d49542`, `b69695f`; disclosed):
- `tenant:check`: the added `requiredPlatformLevel` field pushed a scope call past the checker's 6,000-character window (offset 6,005). The actor shape is now a named type; the call is unchanged (offset 5,873).
- `dto-tenant:check`: the bulk-finance service read a body `tenantId` without the BD-05 helper. It now calls `assertRequestedTenantExists` first (a behaviour change, tested by `P6-BULK-SELECTION-01`).
- `date:check`: native date inputs in the reminder and appointment dialogs and the appointment list filters were replaced by the shared `DateInput`.

## 9. Baseline limitations (reported separately, not Phase 6 regressions)

| Limitation | State after Phase 6 |
|---|---|
| Historical migration chain (MIG-01) | Unchanged: Mode A of the fixture (`prisma migrate deploy` on an empty database) still fails at `profile_notes` (`[EXIT 1]`), as since Phase 1.0. Not repaired (forbidden in Phase 6); repair proposed in `67` §A |
| 8 failing static checks | Unchanged (§8) |
| Frontend TypeScript | The one pre-existing scoped error remains (§7) |
| OBSERVED decision probes | 6 → **5**: `BD42-ATT-BULK-UPSERT` converted (BD-42 approved); BD-07, BD-08, BD-09 ×3 kept |
| GitHub CI | No CI check runs exist for the PR; every result here is local |
| Dependency vulnerabilities | Unchanged; no dependency changed (BD-14 pending; `67` §B) |
| FIX-01 / FIX-02 | `qualification B5:finance_transaction_types` still in the fixture log; schema diagnostic diff +697 / −25 lines |

## 10. Defects found and fixed during the gates (disclosed)

| Found by | Defect | Fix |
|---|---|---|
| Full suite (`P6-REM-DUE-01`) | Reminder history recorded `DISPATCHED` with no channel when a losing concurrent scan settled first (delivery itself was exactly once) | `085b47a` |
| Static gate | `tenant:check`, `dto-tenant:check`, `date:check` regressions | `8d49542`, `b69695f` (§8) |
| Code review while writing `60` | An unreadable preference at delivery **cancelled** non-digest e-mail (R-3, note and appointment reminders) instead of retrying it (REV-066 requirement) | `24affb2`; test `P6-REM-RETRY-01` strengthened (`d446a7a`) |
| Full suite (first final run) | `24affb2` also made a **malformed** stored preference matrix retryable, so `P5-OUTBOX-REVALIDATE-01` failed (expected `CANCELLED` / `PREFERENCE_OFF`) | `5a05873`: malformed stored matrix = `NO`; failed read = `UNKNOWN` |
| Negative controls | NC-20 named a test that two further independent guards keep passing; NC-30's first design was masked by a third guard | NC-20 corrected, NC-30 redesigned (§3); no product code changed |
| Negative controls (final build) | NC-11 and NC-15 anchors no longer matched the Phase 6 code; NC-13 was masked by the REV-070 mute guard; NC-15 first re-anchored on the wrong path | `282dd8f`, `ec7ae2d`: controls re-anchored or redesigned; no product code or assertion changed (§3) |
| Browser gate (P6BR-14) | A permission refusal by a route guard was shown as the framework's English text "Forbidden resource" in every language: F-1 kept any plain 4xx text as developer-written | `d627034`: framework default texts (guard, built-in HTTP exceptions, throttler, unknown route) fall through to the localized generic message; F-1 check +8 cases (183 / 0; the 8 fail with the branch disabled). Frontend only; the backend and its suite are unchanged |
| Browser gate (script) | Six script defects in the first runs (§4) | Script corrected; no assertion weakened |
| Doc review | `schema.prisma` doc comment displaced by the Phase 6 insertion | `9fec191` (comment only) |

## 11. Summary

| Gate | Result |
|---|---|
| Security suite | 703 / 703: **698 PASS**, 5 OBSERVED, **0** XFAIL / FAIL / XPASS / SETUP_ERROR / INFRA_ERROR (first final run: 1 FAIL, fixed in `5a05873`) |
| Phase 6 tests | 48: 18, 49: 8, 50: 13, 51: 13, 52: 14, 08: 3 new — 69 PASS |
| Negative controls | **32 / 33 CAUGHT** with assertion evidence; NC-07 NOT_CAUGHT (database constraint, reported separately); restored build GREEN (131 / 131) |
| Browser | **17 / 17 PASS** (English, German, Arabic RTL; desktop and 390 px) |
| Migrations (local only) | Executor self-test 157 / 157; SEC-35 62 / 62; Phase 4 102 / 102; fixture qualified with all 25 folder migrations |
| Harnesses | 22 / 22 (298 cases); contracts 34 / 0; digest 17 / 0 (also `America/Los_Angeles`); `saas:validate` 6 / 6 |
| Builds and checks | Backend build and `tsc` green; Vite build green; no new scoped frontend type error; mutation-body guard OK; F-1 check 183 / 0; static checks: the same 8 fail as at baseline |

Requirement status (`02` Phase 6 update): **24 of 26 VERIFIED** for their approved scope (TW-001 – TW-023, TW-026), **TW-024 and TW-025 OPERATIONALLY_PENDING**. Defects found by the gates were fixed and are disclosed in §10; pre-existing limitations are reported separately in §9.

These results are local evidence for the approved scope. They do not authorize a merge, a deployment, or any production migration, backfill or operation.
