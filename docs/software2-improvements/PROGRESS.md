# PROGRESS — TempWorks Software 2 Improvements

| Item | Value |
|---|---|
| Baseline | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Branch | `claude/tempworks-software2-improvements` |
| Current phase | **Phase 6 (authorized 2026-12-05, review decision CONDITIONAL GO): "Authorized Final Functional Development and Notification Reliability Completion" — eleven decisions (BD-34, BD-35, BD-39, BD-40, BD-41-C, BD-42, P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA, P6-LOCALIZED-ERRORS, P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA) and corrections REV-066 – REV-071, R-3, R-4, F-1. Implemented on the branch; stopped. Phase 7 not started (proposal `67` only).** No deployment, no merge, no production migration, backfill or operation |
| Last updated | 2026-12-19 |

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
| 1.1-A | Authentication and session security: SEC-27, SEC-23, SEC-01, SEC-12; REV-015 … REV-019 | **Done on branch; stopped** (not deployed) | `ad357d8`, `6011e70`, `e9d6db9`, `72d0065`, `33af114`, `b13f601`, tests/docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | BD-11 ✔, BD-43 ✔ (Option A); **BD-02 open (deployment gate)**; deployment not authorized |
| 1.1-B A | Package A: auth review corrections REV-020 … REV-025 | **Done on branch; stopped** (not deployed) | `d885fbd`, `e400728`, `de6dbca`, `8a5e7a1`, `9761747`, `5a7ecf7`, `49598a1` | Draft PR #1 (same branch) | Not reviewed | Deployment not authorized |
| 1.1-B B | Package B: document security, SEC-02 (primary) + SEC-05/07/13/14/18/21/25 document paths | **Done on branch; stopped** (not deployed). SEC-16 release blocker, SEC-15 open | `1220da7`, `4dc027d`, `460ed62`, `cb6ca15`, `c141afc`, docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | BD-01/03/05/09/10/45 open; deployment not authorized |
| 1.1-C | Private storage and document completion: REV-026 … REV-032, SEC-15, SEC-16 (partial) | **Done on branch; stopped** (not deployed). SEC-16 and REV-028 remain release blockers | `bf1063d`, `985cbd6`, `678c525`, `efc574b`, `93fc7d2`, `1b5d699`, `295918a`, `b415af5`, `425aa89`, `57e76f5`, docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | BD-01/03/05/09/10/45/46/47 open; deployment and production operations not authorized |
| 1.2 A | Package A: BD-01, BD-03, BD-05, BD-10, BD-46, BD-47 (approved 2026-12-04, product owner); REV-033, REV-034, REV-036; A9 isolated S3 verification | **Done on branch; stopped** (not deployed). SEC-16 production closure remains a release blocker | `bb4eee8`, `b038c80`, `7fe73b2`, `0424782`, `fa1c49f`, `5b70d7b`, `7bb6087`, `354997b`, `d0075c6`, `9fb5f9a`, `65e51c7` | Draft PR #1 (same branch) | Not reviewed | Six decisions ✔ (2026-12-04); BD-02/06/07/08/09/44/45 pending; deployment and production operations not authorized |
| 1.2 B | Package B: workflow and notes security (SEC-09, SEC-28, SEC-33, SEC-34, REV-035; workflow parts of SEC-07/17/21/22); TW-024 secure foundations | **Done on branch; stopped** (not deployed) | `3994927`, `d2d97e6`, `101e4da`, `4235c31`, `ec5764b`, `b0d34ed`, docs commits (§7) | Draft PR #1 (same branch) | Not reviewed | BD-06/09/30/31/32 pending (behaviour kept neutral); deployment not authorized |
| 1.2+ | Attendance, reports, notification security; other fixes | Not started (**not authorized**) | — | — | — | Pending |
| 2 (authorized 2026-12-04) | Functional development: Packages A – D (ten TW items, `38`) and Package E (REV-045 – REV-049, `40`) | **Done on branch; stopped** (not deployed). 7 VERIFIED, 3 IMPLEMENTED; new release blocker SEC-35 | `1bf618e` … `0b40fd2` (§7) | Draft PR #1 (same branch) | Not reviewed | Phase 2 and its 11 decisions approved; release pending |
| 2 (original roadmap) | Core bug fixes | Superseded by the authorized Phase 2 row above | — | — | — | — |
| 3 (authorized 2026-12-05) | Packages A – E: SEC-35 (`44`, `47`), Phase 2 acceptance completion (`45`), TW-006 / TW-008 (`42` §3), TW-013 (`42` §4), REV-053 / REV-054 / TW-005 (`42` §5 – §7); decisions in `46` | **Done on branch; stopped** (not deployed). 12 VERIFIED in total, TW-006 IMPLEMENTED (link blocked pending schema); SEC-35 fixed in code, production migration not authorized | `fdf2433` … `cbffb81` (§7) | Draft PR #1 (same branch) | Not reviewed | Five decisions approved 2026-12-05 (BD-41-A partial); release pending |
| 4 (authorized 2026-12-05) | Packages A – E: TW-006 link + REV-058, BD-41-B + REV-055/056/057, TW-003 entry point (`48` §2); REV-054 conversion, BD-32 unified notes (`48` §3, `51`); BD-06, BD-20, TW-005 procurement (`48` §4, `50`); BD-31 transitions (`48` §5); BD-30, BD-33 (`48` §6); decisions in `53` | **Done on branch; stopped** (not deployed). 18 VERIFIED in total (some limited to the approved scope or local migration validation); three migrations validated locally only; production migrations and backfill not authorized | `ac02376` … docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | Ten decisions approved 2026-12-05 (BD-41-B partial; TW-005 transition rules and notifications not approved); release pending |
| 5 (authorized 2026-12-05) | Package A: REV-060 – REV-065, P4-DOB, P4-DOCUMENT-TYPE-ID, P4-ADVANCE-DIALOG (`54` §2); Packages B – E: notification engine REV-059, BD-48, TW-023 mute, TW-022 intervals, TW-021 weekend deferral (`54` §3 – §7, `56`); decisions in `58` | **Done on branch; stopped** (not deployed). TW-021 / 022 / 023 VERIFIED (migrations local only) | `161aab7` … `6990ccf`, `87b1bbe` … `7865936`, docs commit (§7) | Draft PR #1 (same branch) | Not reviewed | Eight decisions approved 2026-12-05; production not authorized |
| 7A-RBAC (authorized 2026-12-06) | Final authorization compatibility and engineering closure: seventeen approved decisions (`80`): D-07 / REV-078, S-1, D-01, D-03, D-02, R-01 – R-11, REV-079 – REV-081; Packages A – E (`81` – `86`); REV-082 final bounded correction (2026-12-07, `83` §5) | **Done on branch; stopped** (not deployed). Outcome ENGINEERING_READY_FOR_PHASE_7B (`86`); PD-REV082-01 pending | `2f5d4a4` … `2de4c0b`, docs commit (§7) | Draft PR #1 (same branch) | Provisionally accepted subject to REV-082 | Decisions approved 2026-12-06 (`80`); production steps need Phase 7B authorization |
| 6 | New features and enhancements | Done on the branch (Phase 6, 2026-12-05; see §Phase 6) *(Update 2026-12-23: was "Not started", kept as history)* | — | — | — | Pending |
| 7 | Final system validation | 7A engineering closure done (`73` – `77`); 7B BLOCKED (`89`) *(Update 2026-12-23: was "Not started", kept as history)* | — | — | — | Pending |

## 2. Requirement tracker

| ID | Title | Phase 0 status | Target phase | Blocking decisions | Implementation | Commits | Test evidence | Review | PO approval |
|---|---|---|---|---|---|---|---|---|---|
| TW-001 | Fix Document Search | `CONFIRMED_BUG` | 2 | BD-15, BD-16 | VERIFIED (Phase 2 A) | `1bf618e`, `aa02f35` | `FN-DOCSRCH-*` (15), `name-search.selftest.mjs` PASS (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-002 | Candidate Entity Filter | `NEW_FEATURE_REQUIRED` | 3 | BD-17 | VERIFIED (Phase 2 D) | `c1d2dc0`, `eabde94` | `FN-CAND-FILTER-01` – `-09`, `FN-CAND-UI-01` PASS; browser (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-003 | Document Navigation Context | `NEW_FEATURE_REQUIRED` | 3 | BD-18 | VERIFIED (attendance entry point closed in Phase 4 A3, `48` §2) | `c1d2dc0`, `eabde94`, `386f3b3`, `b086cb1`, `431b3b2`, `2d4014b`, `ac02376` | `BR3-NAV-*` (13) PASS (`43`); P4BR-18 PASS (`49`); navigation self-test 11/11; `FN-NAV-01` – `-03` PASS | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-004 | Document Preview During Editing | `NEW_FEATURE_REQUIRED` | 3 | BD-19 | VERIFIED (Phase 3 B, `45` §2) | `c1d2dc0`, `eabde94`, `431b3b2` | `BR3-PREV-*` (10) browser PASS (`43`); `FN-PREVIEW-01`, `-02` PASS | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-005 | Required Documents Tracking | `PARTIALLY_IMPLEMENTED` | 3 | BD-20, TW-005-SCHEMA | VERIFIED for the approved scope (Phase 4 C, `50`); procurement transition rules and notifications **BLOCKED** (not approved); production migration not authorized | `488077f`, `26890e4` | `44-phase4-required-documents` PASS; P4BR-01 – -04 PASS (`49`); migration 99/99 local (`52`) | Not reviewed | BD-20, TW-005-SCHEMA approved 2026-12-05; release pending |
| TW-006 | Contract Attachment Integration | `PARTIALLY_IMPLEMENTED` | 2 (bug) / 3 (integration) | BD-21, TW-006-SCHEMA | VERIFIED for the approved scope (Phase 4 A1: `terminationDocumentId`, atomic end REV-058); historical rows not linked; production migration not authorized | `9abe8dc`, `ac02376`, `26890e4` | `40-phase4-contract-termination-link` PASS; P4BR-16; NC-07/07B (`49`); migration local (`52`) | Not reviewed | BD-21, TW-006-SCHEMA approved 2026-12-05; release pending |
| TW-007 | Expired Document Counter | `CONFIRMED_BUG` | 2 | BD-22 | VERIFIED (Phase 3 B; decision 1.1 approved 2026-12-05) | `9c72c5a`, `7a2c23b`, `5053158` | `FN-EXPIRY-*` (7), `30-phase3-dashboard-counters` (7) PASS; `BR3-DASH-AGG`, `BR3-DASH-SELECTED` PASS (`43`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-008 | Archived Document Management | `PARTIALLY_IMPLEMENTED` | 3 | BD-23 | VERIFIED for the approved scope (Phase 3 C, BD-23 approved 2026-12-05); retention / destruction pending | `a1aec50` | `33-phase3-archive-lifecycle` (9) PASS; `BR3-ARCH-*` (5) PASS (`43`) | Not reviewed | BD-23 approved 2026-12-05; retention pending; release pending |
| TW-009 | Document Approval Improvements | `CONFIRMED_BUG` | 2 (owner bug) / 3 (revert) | BD-24 | VERIFIED (Phase 2 C) | `9c72c5a`, `7a2c23b`, `851e731`, `5f2e8ca`, `0b40fd2` | `FN-VERIFY-OWNER-*` (2), `FN-REVERT-*` (8) PASS (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-010 | Default Employee Filters | `PARTIALLY_IMPLEMENTED` | 2 | BD-05, BD-25 | VERIFIED (Phase 2 B) | `5e5249b`, `c3447d5` | `FN-EMPLIST-*` (9) PASS; browser (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-011 | Employee Status Filter | `CONFIRMED_BUG` | 2 | BD-26 | VERIFIED (Phase 2 B) | `5e5249b`, `c3447d5` | `FN-EMPSTATUS-*` (2), `FN-EMPLIST-STATUS-CHANGE-01` PASS (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-012 | Emergency Contact | `NEW_FEATURE_REQUIRED` | 2 | BD-27 | VERIFIED (Phase 2 B) | `5e5249b`, `c3447d5` | `FN-EMERG-*` (5) PASS; browser (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-013 | Job Categories | `PARTIALLY_IMPLEMENTED` | 2 | BD-28 | VERIFIED for the approved scope (Phase 3 D, BD-28 approved 2026-12-05); no backfill | `5c2e028` | `34-phase3-employee-job-category` (6) PASS; `BR3-JOBCAT`, `BR3-JOBCAT-RTL` PASS (`43`) | Not reviewed | BD-28 approved 2026-12-05; release pending |
| TW-014 | Full-Name Search | `CONFIRMED_BUG` | 2 (after the Phase 1 scope fix SEC-04) | BD-16, BD-29 | VERIFIED (Phase 2 A) | `1bf618e`, `aa02f35` | `FN-DOCSRCH-FIRSTNAME/SURNAME/FULLNAME-01`, `FN-EMPSRCH-*`, `FN-APPSRCH-FULLNAME-01` PASS (`39`) | Not reviewed | Decisions approved 2026-12-04; release pending |
| TW-015 | Workflow Main Page Notes | `PARTIALLY_IMPLEMENTED` | 4 | BD-30 | VERIFIED (Phase 4 E, `51` §3) | `3994927`, `a3e62b2`, `488077f` | `42-phase4-unified-notes` PASS; P4BR-07 – -11 PASS (`49`) | Not reviewed | BD-30 approved 2026-12-05; release pending |
| TW-016 | Workflow Stage Transition | `PARTIALLY_IMPLEMENTED` | 4 | BD-13, BD-31 | VERIFIED for forward transitions (Phase 4 D, `50` §3); backward transitions and reopening pending | `3994927`, `488077f`, `f23e99a` | `45-phase4-transitions` PASS; P4BR-05, -06 PASS; negative controls (`49`) | Not reviewed | BD-31 approved 2026-12-05; release pending |
| TW-017 | Centralized Profile Notes | `PARTIALLY_IMPLEMENTED` | 4 | BD-32 | VERIFIED locally (Phase 4 B, `51`); BD-32 production migration and historical backfill not authorized | `ec5764b`, `b0d34ed`, `a3e62b2`, `26890e4` | `42-phase4-unified-notes` PASS; migration/backfill scenarios (`52` §5) | Not reviewed | BD-32 approved 2026-12-05; release pending |
| TW-018 | Notes Preservation | `CONFIRMED_BUG` | 4 | BD-33 | VERIFIED (Phase 4 B/E; conversion atomic, REV-054) | `a3e62b2` | `43-phase4-conversion`, `42-phase4-unified-notes` PASS; P4BR-12 – -15 PASS; NC-05 (`49`) | Not reviewed | BD-33, REV-054 approved 2026-12-05; release pending |
| TW-019 | Note Reminders | `NEW_FEATURE_REQUIRED` | 6 | BD-34 | VERIFIED_LOCALLY (Phase 6 C, `63` Part C; `73`); migration `saas_twp6_3` not authorized for production *(Update 2026-12-23, local pilot: the cells to the left of this note were "Not started | — | —", written before Phase 6 and contradicted by `73` and §Phase 6 below; kept as history. No user acceptance is recorded here.)* | `6f17b69` – `2681d59` | test 50 (13 PASS); P6BR-01 – 04 | Not reviewed | Pending |
| TW-020 | Candidate Appointments | `NEW_FEATURE_REQUIRED` | 6 | BD-35 | VERIFIED_LOCALLY (Phase 6 D, `63` Part D; `73`); migration `saas_twp6_4` not authorized for production *(Update 2026-12-23, local pilot: the cells to the left of this note were "Not started | — | —", written before Phase 6 and contradicted by `73` and §Phase 6 below; kept as history. No user acceptance is recorded here.)* | `a945fee` – `367bb1f` | test 51 (13 PASS); P6BR-05 – 09 | Not reviewed | Pending |
| TW-021 | Weekend Notification Restrictions | `NEW_FEATURE_REQUIRED` | 5 | BD-36 | VERIFIED for the approved scope (Phase 5 E, `56` §3); TW-021 production migration not authorized | `161aab7`, `87b1bbe` | `P5-OUTBOX-*`, `P5-DIGEST-WEEKEND-01`, `P5-POLICY-*` PASS; NC-09, NC-11 (`55`) | Not reviewed | BD-36 approved 2026-12-05; release pending |
| TW-022 | Expiry Notification Periods | `PARTIALLY_IMPLEMENTED` | 5 | BD-37, BD-48 | VERIFIED for the approved scope (Phase 5 D, `56` §4); TW-022 production migration not authorized | `161aab7`, `87b1bbe`, `bc312f9`, `a679e01` | `P5-EXPIRY-*`, `P5-DEDUP-CONCURRENT-01` PASS; P5BR-06 – 12; NC-08, NC-14 (`55`) | Not reviewed | BD-37, BD-48 approved 2026-12-05; release pending |
| TW-023 | Document-Level Notification Controls | `PARTIALLY_IMPLEMENTED` | 5 (AD-1 fix in 2) | BD-38 | VERIFIED for the approved scope (Phase 5 C, `56` §5); AD-1 fixed by the dedup ledger; TW-023 production migration not authorized | `161aab7`, `432b670`, `a679e01`, `7d638ea` | `P5-MUTE-*`, `P5-ARCHIVE-ALERTS-01` PASS; P5BR-01 – 05, 14; NC-13 (`55`) | Not reviewed | BD-38 approved 2026-12-05; release pending |
| TW-024 | Workflow Tenant Scope | `CONFIRMED_BUG` | 1 | BD-01, BD-06 | **Secure foundations done on branch (1.2 B)**; BD-06 VERIFIED (Phase 4 C) | `3994927`, `d2d97e6`, `101e4da`, `4235c31`, `488077f` | 1.2: 24 workflow XFAIL → PASS; `17-workflow-policy` PASS (`30`); `BD06-*` PASS (`49`) | Not reviewed | BD-06 approved 2026-12-05; release pending |
| TW-025 | Document Tenant Scope | `CONFIRMED_BUG` (code); incident root cause NOT_YET_VERIFIED | 1 | BD-01…BD-05, BD-08…BD-11 | **Code done for the approved decisions (1.1-B, 1.1-C, 1.2 A)**; SEC-16 production closure open; root cause NOT_YET_VERIFIED | see §1 | 1.2: `14`, `15`, `16` PASS; S3 emulator 7/7 (`30`, `27`) | Not reviewed | Pending |
| TW-026 | Bulk Non-Attendance Transactions | `BUSINESS_CLARIFICATION_REQUIRED` | 6 (bugs in 2 / security gating in 1) | BD-39…BD-42 | VERIFIED_LOCALLY (Phase 6 E, `64`; P7-FINANCE-SCOPE, `73`); explicit `finance:bulk-create` grants only, never automatic; migration `saas_twp6_5` not authorized for production *(Update 2026-12-23, local pilot: the cells to the left of this note were "BLOCKED; BD-41-B tenant-wide lock enforced (Phase 4 A2); bulk finance not started | `ac02376` | `41-phase4-tenant-payroll-lock` PASS; NC-06A/B (`49`)", written before Phase 6 and contradicted by `73` and §Phase 6 below; kept as history. No user acceptance is recorded here.)* | `ac02376`, `ddd73c4` – `b8844ab` | `41-phase4-tenant-payroll-lock` PASS; NC-06A/B (`49`); test 52 (14), test 08 (3 new); P6BR-10 – 14 | Not reviewed | BD-41-B approved 2026-12-05 (partial); rest pending |

## 3. Security register tracker (from `04` §4)

| ID | Severity | Target phase | Status | Commits | Test evidence | Review |
|---|---|---|---|---|---|---|
| SEC-01 | Critical (cond.) | 1 | **Closed in code** (1.1-A; not deployed) | `72d0065` | 1.1-A: 3 × XFAIL → PASS (`17` §2.1) | Not reviewed |
| SEC-02 | Critical | 1 | **Closed in code (document paths; 1.1-B; not deployed)** | `1220da7`, `4dc027d` | 1.1-B: 9 × XFAIL → PASS; 16 tagged PASS (`21` §3) | Not reviewed |
| SEC-03 | High | 1 | **PARTIALLY_REMEDIATED** (pilot-independent policies in every module of the authorised scope; residue: finance, fleet, job ads for tenant-less sessions, BD-45) | 1.1-B – 1.3 | Every `*-CROSS-*` test runs with pilot flags absent | `36` §1 |
| SEC-04 | High | 1 | **CLOSED_IN_CODE** (1.2 A; not deployed) | `bb4eee8`, `5b70d7b` | 1.2: XFAIL ×4 → PASS; `BD05-SEARCH-FILTER-01` PASS | Not reviewed |
| SEC-05 | High | 1 | **Closed in code** (1.1-B; not deployed) | `4dc027d` | 1.1-B: 6 × XFAIL → PASS | Not reviewed |
| SEC-06 | High | 1 | **CLOSED_IN_CODE** (Phase 1.3 B1; BD-08 pending) | `7c94bf9` | `NOTIF-FANOUT-*` XFAIL → PASS; 4 new `NOTIF-*` tests | Phase 1.3 review pending |
| SEC-07 | High | 1 | **PARTIALLY_REMEDIATED** (documents 1.1-B; workflow 1.2; attendance, reports, logs, notifications 1.3); residue finance / fleet (`36` §1) | `4dc027d`, `3994927`, Phase 1.3 B | `*-CROSS-*` across modules | `36` §1 |
| SEC-08 | High (cond.) | 1 | **CLOSED_IN_CODE** (Phase 1.3 B3) | `871542b` | `REP-PREVIEW-CROSS-01`, `REP-RUN-CROSS-DATA-01` XFAIL → PASS; `REP-JOIN/FILTER/EXPORT/COUNT-*` | Phase 1.3 review pending |
| SEC-09 | High | 1 | **CLOSED_IN_CODE** for L1–L11 and the BD-01 part of L12 (1.2 B; not deployed); L12 global-template listing = BD-06 | `3994927`, `d2d97e6`, `4235c31` | 1.2: XFAIL ×15 → PASS; L10 picker live and tested | Not reviewed |
| SEC-10 | High | 1 | **CLOSED_IN_CODE** (Phase 1.3 B4; BD-42 pending) | `2d8aed5` | `ATT-CREATE-CROSS-01`, `ATT-BULKAPPLY-CROSS-01` XFAIL → PASS; `ATT-RESET/EXPORT-*` | Phase 1.3 review pending |
| SEC-11 | High (business) | 1 (after BD-01) | **CLOSED_IN_CODE** (1.2 A, BD-01 approved; not deployed) | `bb4eee8`, `b038c80`, `0424782` | 1.2: `BD01-*` probes → tests, PASS | Not reviewed |
| SEC-12 | Medium | 1 | **Closed in code** (1.1-A; not deployed) | `72d0065`, `b13f601` | 1.1-A: 5 × XFAIL → PASS; 2FA/tenant tests (`17` §3) | Not reviewed |
| SEC-13 | Medium | 1 + data | **Partially remediated** (code owner-authoritative; data = BD-09, report only) | `4dc027d`, `cb6ca15` | 1.1-B: DOCP-ORPHAN/MISMATCH PASS; probes OBSERVED | Not reviewed |
| SEC-14 | Medium | 1 | **Closed in code** (1.1-B; not deployed) | `4dc027d` | 1.1-B: 1 × XFAIL → PASS | Not reviewed |
| SEC-15 | Medium | 1 | **Closed in code** (1.1-C: application upload capability) | `4dc027d`, `1b5d699` | 1.1-C: XFAIL → PASS; DOCC-PUBLIC-* PASS | Not reviewed |
| SEC-16 | Medium | 3 (design) / 1 (partial) | **PARTIALLY_REMEDIATED — release blocker.** Code closed (1.1-C + 1.2 A: personal images private, locator-free responses); S3 emulator 7/7; historical production objects not converted (`27` §4) | `bf1063d`, `985cbd6`, `7bb6087`, `fa1c49f`, `d0075c6` | 1.2: `13`, `15` PASS; S3 emulator 7 PASS | Not reviewed |
| SEC-17 | Medium | 1 (after BD-07) | **OPEN** (BD-07 pending; release blocker per `36` §2) | — | `BD07-PERMISSION-REVOKE` OBSERVED | `36` §1 |
| SEC-18 | Medium | 1 | **Closed in code** (1.1-B; not deployed) | `4dc027d` | 1.1-B: 1 × XFAIL → PASS; DOCP-CONTRACT-* PASS | Not reviewed |
| SEC-19 | Medium | 1 | **CLOSED_IN_CODE** (1.2 B7: scope, permission, lifecycle); author rule BD-32 open | `ec5764b` | 1.2: probe → `PN-READONLY-NOTE-01`; 10 `PN-*` PASS | Not reviewed |
| SEC-20 | Medium | 1 | **CLOSED_IN_CODE** (delete paths, 1.2 A) | `b038c80`, `5b70d7b` | 1.2: 4 tests PASS | Not reviewed |
| SEC-21 | Medium | 1 (mutation routes) | **PARTIALLY_REMEDIATED** (documents 1.1-B; workflow 1.2; employees, settings, work permits, visas, company profiles, preferences 1.3; global configuration platform-only under BD-48, Phase 5 `bc312f9`) | `4dc027d`, `3994927`, `b56fb9f` | `EMP-MASS-DELETEDAT-01` XFAIL → PASS; `SET/WP/VISA/CP-*` | Phase 1.3 review pending |
| SEC-22 | Medium | 1 | **CLOSED_IN_CODE** (workflow 1.2; attendance 1.3 B4) | `3994927`, `2d8aed5` | `ATT-INVALID-DATE-01` XFAIL → PASS; `ATT-BULKAPPLY-INVALID-*` | Phase 1.3 review pending |
| SEC-23 | Low (cond.) | 1 | **Closed in code; deployment gated by BD-02** (production values unverified) | `6011e70` | 1.1-A: 2 × XFAIL → PASS; 6 `AUTH-CFG-*` PASS | Not reviewed |
| SEC-24 | Low | 1 / 3 | **Partially remediated** (deleted-only guard; purge and references open) | `4dc027d` | 1.1-B: 1 × XFAIL → PASS | Not reviewed |
| SEC-25 | Low | 1 | **CLOSED_IN_CODE** (Phase 1.3 B2) | `7c94bf9` | `NOTIF-PREFS-MASS-01` XFAIL → PASS; `NOTIF-PREFS-VALIDATION-01` | Phase 1.3 review pending |
| SEC-26 | Info | Backlog | **OPEN (informational)**; no production secret in tracked files | — | not testable | `36` §1 |
| **SEC-27** | **Critical** (new) | 1.1 (first) | **Closed in code** (1.1-A; not deployed) | `e9d6db9` | 1.1-A: 2 × XFAIL → PASS; 25 session tests PASS (`17` §3) | Not reviewed |
| SEC-28 | High (new) | 1 | **CLOSED_IN_CODE** (1.2 B; not deployed) | `3994927` | 1.2: XFAIL ×7 → PASS | Not reviewed |
| SEC-29 | Medium (new) | 1 | **CLOSED_IN_CODE** (Phase 1.3 B2) | `7c94bf9` | `NOTIF-READ-CROSS-01` XFAIL → PASS; `NOTIF-UNREAD-CROSS-01`, `NOTIF-OWN-MANAGE-01` | Phase 1.3 review pending |
| SEC-30 | Medium (new) | 1 | **CLOSED_IN_CODE** (Phase 1.3 B6) | `de3ea20` | `LOG-LIST-CROSS-01` XFAIL → PASS; 6 new `LOG-*` | Phase 1.3 review pending |
| SEC-31 | Medium (new) | 1 | **Closed in code** (1.1-B; not deployed) | `4dc027d` | 1.1-B: 1 × XFAIL → PASS | Not reviewed |
| SEC-32 | Medium (new) | 1 | **Closed in code** (1.1-B; not deployed) | `4dc027d` | 1.1-B: 1 × XFAIL → PASS | Not reviewed |

| **SEC-33** | High (new, 1.0-R) | 1 | **CLOSED_IN_CODE** (1.2 B; not deployed) | `3994927` | 1.2: XFAIL ×1 → PASS; `WF-PROGRESS-SKIP-GATE-01` PASS | Not reviewed |
| **SEC-34** | Medium (new, 1.0-R) | 1 | **CLOSED_IN_CODE** (1.2 B; not deployed) | `3994927` | 1.2: XFAIL ×1 → PASS; `WF-APPROVE-XTENANT-*` PASS | Not reviewed |
| SEC-35 | High (new, Phase 2) | 3 | **Fixed in code (Phase 3 A, BD-41-A; not deployed). Release blocker** until the production migration is separately authorized and verified | `fdf2433`, `8e77e5b`, `7ed6be2`, `c42a7d8`, `bcb4fde` | `29-phase3-payroll-locks` 18 PASS; legacy `phase249` 13/13; migration validation 62/62 (`43`, `47`) | Not reviewed |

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

## 6.2 Review items (independent review of Phase 1.0-R, GO WITH MANDATORY CONDITIONS, scope Phase 1.1-A)

| Item | Requirement | Where addressed |
|---|---|---|
| REV-015 | Fixture lock ownership; non-owners never touch the instance; cleanup failures fail the run; concurrent-run test | `16` §2; `17` §4; `lib/lock.mjs`, `run.mjs`, `selftest/db-safety.selftest.mjs` |
| SEC-27 | Verified refresh; full-token HMAC digest; atomic rotation; all writers and readers | `16` §4 |
| REV-016 | No insecure rollback switch or default-secret bypass | `16` §3, §8; `18` §5; `AUTH-CFG-NO-BYPASS-01` |
| SEC-23 | Validated, centralized secrets; CSPRNG 2FA | `16` §3 |
| SEC-01 | No client tenant or membership; concrete DTOs | `16` §5 |
| SEC-12 / REV-017 | Refresh order; tenant preserved through every flow, including 2FA (no schema change) | `16` §4.3, §6 |
| REV-018 | Atomic single-use rotation; no account-wide revocation; frontend consistency | `16` §4.4, §7; `FE-SESSION-*` |
| REV-019 | Membership, tenant, user and session revocation | `16` §4.5, §6 |
| Session migration | Deployment, user impact, no credential clearing, rollback, rotation, checklist | `18` |

## 6.3 Review items (independent review of Phase 1.1-A, CONDITIONAL GO, scope Phase 1.1-B)

| Item | Requirement | Where addressed |
|---|---|---|
| REV-020 … REV-025 (Package A) | Auth corrections; safe rollback boundary | `19`; `21` §1 (gate) |
| 3.1 Allow-list DTOs | Concrete update DTOs; protected fields only via dedicated operations | `20` §3 |
| 3.2 Central policy | One policy; no omitted-caller authorisation; explicit internal principal | `20` §2 |
| 3.3 Every path | List, KPI, detail, file, bulk, upload, edit, verify, renew, archive, delete, restore, permanent delete, employee/candidate/contract/compliance/public upload, related entities | `22` |
| 3.4 Owner authority | Owner-authoritative; read-only report and remediation plan; BDs unresolved | `20` §5, §8 |
| 3.5 File access | Storage root, traversal, symlink, approved remote bases, no SSRF, limits; SEC-16 release blocker | `20` §6; `18` §9 |
| 3.6 TOCTOU | Locked, conditional, transactional; side effects preserved | `20` §7 |
| 3.7 Tests | Per-operation matrix through the real pipe; synthetic storage canaries | `21` §4 |
| 4 Gates | Scanner delta (no suppression), harnesses, builds, static checks, validate, full suite; baseline vs new | `20` §9; `21` §2, §6 |

## 6.4 Review items (independent review of Phase 1.1-B, CONDITIONAL GO, scope Phase 1.1-C)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| REV-026 / SEC-16 | Private storage, static exposure, authorised streaming, inventory tool, operator procedure | `23` §2, `24`, `26` | Code done; **production conversion pending; SEC-16 open** |
| REV-027 | Action-specific capabilities; attendance-only; purpose-scoped internal principals | `23` §3 | Closed in code |
| REV-028 | List vs by-id tenant authority; compatibility matrix | `23` §4; `25` §7 | **Open — release blocker (BD-01)** |
| REV-029 | Owner-authoritative consistency; read-only report | `23` §5 | Closed in code; data BD-09 |
| REV-030 | Contract link revalidation | `23` §6 | Closed in code |
| REV-031 | Bulk ZIP limits | `23` §7 | Closed in code |
| REV-032 | Races: transactions, locks, conditional writes | `23` §8 | Closed in code |
| SEC-15 | Public upload capability | `23` §9 | Closed in code |
| Tests and gates | Full suite, builds, static checks vs base, scanner delta, harness | `25` | 234 PASS / 39 XFAIL / 18 OBSERVED |

## 6.5 Review items (independent review of Phase 1.1-C, CONDITIONAL GO, scope Phase 1.2)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| BD-01, BD-03, BD-05, BD-10 | Approved 2026-12-04 (product owner) | `31` | Implemented; CLOSED_IN_CODE (not deployed) |
| BD-46, BD-47 | Approved 2026-12-04 (product owner) | `32` | Implemented; CLOSED_IN_CODE. Historical production conversion not authorised |
| REV-033 | Secure recovery, no re-exposure | `26` §5 / §7, `24` §7, `27` §2.1 | CLOSED_IN_CODE (runbook) |
| REV-034 | Public upload concurrency | `27` §2.2 | CLOSED_IN_CODE |
| REV-035 | Notes and attachments | `28` §7, §7.1; `29` §4 | CLOSED_IN_CODE; BD-30 / BD-32 pending |
| REV-036 | Bulk download revalidation | `27` §2.4 | CLOSED_IN_CODE; per-instance limits documented |
| REV-037 | Confidential File References = BD-47 | `27` §2.5 (corrected by REV-044), `32`, `34` §3 | CLOSED_IN_CODE with REV-040 (Phase 1.2 "not defined" statement withdrawn) |
| REV-028 | List vs by-id authority | BD-01 implemented | CLOSED_IN_CODE (switch removed) |
| SEC-16 | Isolated object-storage verification | `27` §3 | Emulator 7/7; production: **release blocker** |
| Tests and gates | Full suite, builds, contracts, SaaS validation, static checks, workflow DB harnesses | `30` | 358 / 336 PASS / 11 XFAIL / 0 FAIL / 0 XPASS / 11 OBSERVED |

**Release blockers after Phase 1.2:**
- SEC-16 production closure: the historical conversion (`24` §5) and an operational provider-bucket verification;
- BD-02 (production configuration);
- BD-44 (throttling / trusted proxy);
- BD-45 (tenantless users and agencies);
- the open High findings outside the scope: SEC-06, SEC-08, SEC-10;
- no deployment authorised.

## 6.6 Review items (independent review of Phase 1.2, CONDITIONAL GO, scope Phase 1.3)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| REV-038 | BD-05 completed: authorized tenant sets with per-tenant capability | `33` §2 | CLOSED_IN_CODE (dashboard aggregation refused: PARTIALLY_REMEDIATED) |
| REV-039 | Operation-specific platform authority | `33` §3 | CLOSED_IN_CODE |
| REV-040 | Complete confidential response protection | `33` §4 | CLOSED_IN_CODE |
| REV-041 | Transition conditions verified and preserved | `33` §5 | CLOSED_IN_CODE for existing conditions; BD-31 rules BLOCKED (documented); TW-016 not complete |
| REV-042 | Atomic approvals sharing the transition locks | `33` §6 | CLOSED_IN_CODE |
| REV-043 | Legacy workflow / pipeline harnesses updated | `fed807d`, `35` §4 | CLOSED_IN_CODE (8 / 8 harnesses exit 0; no regression; attendance / audit-log legacy harnesses follow-up) |
| REV-044 | REV-037 = Confidential File References = BD-47 | `33` §8; `27` §2.5 | CLOSED_IN_CODE (documentation) |
| Package B | SEC-06, 08, 10, 21, 22, 25, 29, 30 | `34` | SEC-21 PARTIALLY_REMEDIATED; the others CLOSED_IN_CODE |
| Register | SEC-01 … SEC-34 with evidence and blocker flags | `36` §1 | 26 CLOSED_IN_CODE, 6 PARTIALLY_REMEDIATED, 2 OPEN |
| Dependencies | Re-triage | `11` §6 | Unchanged; no change made (BD-14 open) |
| Operational gates | SEC-16 checklist; BD-44 / BD-45 documented | `36` §3 – §4 | Not executed; decisions pending |
| Functional readiness | TW-001 … TW-026 | `37` | 0 DONE; Phase 2 order proposed |
| Tests and gates | Full suite and all gates | `35` | 410 / 399 PASS / 0 XFAIL / 0 FAIL / 0 XPASS / 11 OBSERVED |

**Release blockers after Phase 1.3** (`36` §2): BD-02, BD-09, BD-45 (SEC-03 residue), SEC-16 operational conversion, BD-07 (SEC-17), the dependency maintenance item (BD-14), and no deployment authorised. Zero XFAIL is not complete security.

## 6.7 Phase 2 (authorized functional development; `38` – `41`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Package A | TW-001, TW-014 (BD-15, BD-16, BD-29) | `38` §2 | VERIFIED |
| Package B | TW-010, TW-011, TW-012 (BD-25, BD-26, BD-27) | `38` §3 | VERIFIED |
| Package C | TW-007 (BD-22), TW-009 (BD-24) | `38` §4 | TW-009 VERIFIED; TW-007 IMPLEMENTED (dashboard aggregate counter BLOCKED by a product decision) |
| Package D | TW-002 (BD-17), TW-003 (BD-18), TW-004 (BD-19) | `38` §5 | TW-002 VERIFIED; TW-003, TW-004 IMPLEMENTED (browser checks pending) |
| Package E | REV-045 – REV-048 | `40` §2 – §5 | CLOSED_IN_CODE, tested (five REV-047 defects and three REV-048 unsafe bodies fixed) |
| Package E | REV-049 dependencies | `40` §6 | OPEN (BD-14) |
| Legacy harnesses | 22 harnesses aligned and re-run | `40` §7 | 22 / 22 exit 0, 298 cases |
| Decisions | BD-15, 16, 17, 18, 19, 22, 24, 25, 26, 27, 29 | `41`, `08` | Approved (verbatim); implemented |
| Tests and gates | Suite, self-tests, browser, builds, static checks | `39` | 494 / 483 PASS / 0 XFAIL / 0 FAIL / 11 OBSERVED; browser 14 / 14; builds green; 8 static checks fail exactly as at baseline |
| New finding | SEC-35 attendance locks not tenant-scoped | `40` §8, `36` | OPEN, release blocker |
| Readiness | TW-001 … TW-026 | `02` Phase 2 update, `37` §3 | 7 VERIFIED, 3 IMPLEMENTED, 16 unchanged |

**Release blockers after Phase 2** (`36` §2, §7): BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48, SEC-16 operational conversion, real provider-bucket verification, final operational validation, and **SEC-35**. No deployment authorized. Phase 3 not started.

## 6.8 Phase 3 (authorized 2026-12-05; `42` – `47`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Package A | SEC-35 tenant-isolated payroll locks (BD-41-A) | `44`, `47` | Fixed in code and tested. Migration validated locally (62 / 62). Production migration **not authorized**; stays a release blocker |
| Package B | Phase 2 acceptance: TW-003, TW-004, TW-007 (decision 1.1), TW-009 (REV-050, REV-051) | `45` | VERIFIED. One gap: the TW-003 attendance entry point has source evidence only |
| Package C | TW-006 (BD-21) | `42` §3.1 | IMPLEMENTED. The contract-history link is BLOCKED pending schema approval |
| Package C | TW-008 (BD-23) | `42` §3.2 | VERIFIED (approved scope); retention pending |
| Package D | TW-013 (BD-28) | `42` §4 | VERIFIED (approved scope); no backfill |
| Package E | REV-053 digest | `42` §5 | CLOSED_IN_CODE, tested |
| Package E | REV-054 conversion | `42` §6 | Recorded (OBSERVED); design proposed; decision pending |
| Package E | TW-005 | `42` §7 | Documentation only |
| Decisions | 1.1, BD-21, BD-23, BD-28, BD-41-A | `46`, `08` | Approved (verbatim); BD-41-A is a partial approval |
| Tests and gates | Suite, self-tests, browser, migration validation, builds, static checks, harnesses | `43` | **Suite:** 556 / 543 PASS / 13 OBSERVED / 0 XFAIL / 0 FAIL. **Browser:** 33 / 33 and Phase 2 rerun 14 / 14. **Migration:** 62 / 62. **Harnesses:** 22 / 22. **Builds:** green. **Static checks:** 8 fail exactly as at baseline |
| Readiness | TW-001 … TW-026 | `02` Phase 3 update, `37` §4 | 12 VERIFIED, 1 IMPLEMENTED, 13 unchanged |

**Release blockers after Phase 3** (`36` §2, §8):
- BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48
- the SEC-16 historical migration and real provider-bucket verification
- the **SEC-35 operational migration and production verification**
- final operational validation

No deployment or production operation is authorized. Zero XFAIL is not sufficient evidence of production readiness.

## 6.9 Phase 4 (authorized 2026-12-05; `48` – `53`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Package A | A1 TW-006-SCHEMA + REV-058; A2 BD-41-B + REV-055/056/057; A3 TW-003 attendance entry point | `48` §2, `52` §2.1 | VERIFIED (HTTP + browser). TW-006 migration validated locally only |
| Package B | REV-054 atomic conversion; BD-32 unified notes store; one note policy | `48` §3, `51`, `52` §2.2 | VERIFIED. BD-32 migration and backfill validated on synthetic data only |
| Package C | BD-06 templates; BD-20 resolver; TW-005-SCHEMA procurement | `48` §4, `50` | VERIFIED. Procurement transition rules and notifications BLOCKED (not approved) |
| Package D | BD-31 transition policy, document and approval gates, board Complete | `48` §5, `50` §3 | VERIFIED for forward transitions; backward and reopening pending |
| Package E | BD-30 board notes; BD-33 preservation; note-migration verification | `48` §6, `51` §3 – §4, `52` §5 | VERIFIED |
| REV-059 | Digest limits | `48` §9 | Deferred to Phase 5, as instructed; **closed in Phase 5** (`54` §3) |
| Decisions | The ten decisions, verbatim (English only) | `53`, `08` | Approved; BD-41-B is a partial approval |
| Tests and gates | Suite, negative controls, browser, migrations, harnesses, builds, static checks | `49` | **Suite:** 595 / 589 PASS / 6 OBSERVED / 0 XFAIL / 0 FAIL. **Phase 4 HTTP:** 46 PASS. **Negative controls:** 10 / 10 caught. **Browser:** 19 / 19. **Migrations:** Phase 4 99 / 99, SEC-35 62 / 62 (local). **Harnesses:** 22 / 22. **Builds:** green. **Static checks:** the same 8 fail as at baseline |
| Readiness | TW-001 … TW-026 | `02` Phase 4 update, `37` §5 | 18 VERIFIED, 8 not done |

**Corrections disclosed** (`48` §10): tests 04 and 17 were silently skipped in `a3e62b2` (fixed in `488077f`; the runner now reports file-level failures); the lock self-test and legacy harness `phase249` case 11 were moved to the BD-41-B semantics and made stricter; `doc:meta-check` now follows the upload-helper delegation; the date-of-birth placeholder at conversion was removed (flagged for the product owner); the board Advance dialog is unreachable.

**Release blockers after Phase 4** (`36` §9):
- BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48
- the SEC-16 historical migration and real provider-bucket verification
- the SEC-35 / BD-41-B, TW-006, BD-32 and TW-005 production migrations, and the BD-32 historical backfill
- final operational validation

No deployment or production operation is authorized. A locally successful migration is not authorization to run it in production. Zero XFAIL is not sufficient evidence of production readiness.

## 6.10 Phase 5 (authorized 2026-12-05; `54` – `59`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Package A | REV-060 conversion under lock + P4-DOB; REV-061 / 062 note attribution; REV-063 + P4-DOCUMENT-TYPE-ID; P4-ADVANCE-DIALOG; REV-064 safe BD-32 recovery; REV-065 guarded executor; A9 runner self-tests and control evidence | `54` §2, `57` | VERIFIED (test 46: 15 PASS; executor 74 / 74) |
| Package B | Notification inventory; REV-059 (digest batches, revalidation, fail-closed preferences, durable dedup); BD-48 platform-only configuration | `54` §1, §3; `56` | VERIFIED |
| Package C | TW-023 per-document mute (BD-38); archive resolves open alerts | `54` §4, `56` §5 | VERIFIED |
| Package D | TW-022 configurable intervals (BD-37) | `54` §5, `56` §4 | VERIFIED |
| Package E | TW-021 weekend deferral (BD-36); durable outbox (claim, lease, acceptance) | `54` §6, `56` §2 – §3, §7 | VERIFIED |
| Schema | P5-NOTIFICATION-SCHEMA: TW-023, TW-022, TW-021 migrations | `57` | Validated locally only; production not authorized |
| Decisions | The eight decisions, Arabic verbatim + English interpretation | `58`, `08`, note in `53` | Approved |
| Tests and gates | Suite, negative controls, browser, migrations, harnesses, builds, static checks | `55` | **Suite:** 635 / 629 PASS / 6 OBSERVED / 0 XFAIL / 0 FAIL / 0 INFRA. **Phase 5 HTTP:** 46: 15, 47: 25 PASS. **Negative controls:** 17 / 18 caught (NC-07: database constraint, not a test). **Browser:** 14 / 14. **Migrations (local):** executor 74 / 74, Phase 4 102 / 102. **Harnesses:** 22 / 22. **Builds:** green. **Static checks:** the same 8 fail as at baseline |
| Readiness | TW-001 … TW-026 | `02` Phase 5 update, `37` §6 | 21 VERIFIED, 5 not done |

**Corrections disclosed** (`54` §8): ledger conflict target (index, not constraint) caught by test 47 before commit; mute semantics corrected before commit (mute no longer dismisses alerts or hides the document from the alert scan); test 23 `SET-JOBTYPE-MASS-01` runs as the PlatformAdmin (assertion unchanged); an accidental negative-control start was stopped and the build restored; the full gate found a Package A pool-exhaustion regression (fixed, `e65ba56`) and a test 47 isolation defect (fixed, `7865936`); the harness fixture now runs the application's start-up DDL; the Phase 4 "English only" wording is clarified in `58` §0. Found, not fixed: F-1 (`55` §4).

**Release blockers after Phase 5** (`36` §10):
- BD-02, BD-07, BD-09, BD-14, BD-44, BD-45; production configuration ownership (BD-48, operational part)
- the SEC-16 historical migration and real provider-bucket verification
- the SEC-35 / BD-41-B, TW-006, BD-32, TW-005, TW-023, TW-022 and TW-021 production migrations, and the BD-32 historical backfill
- final operational validation

No deployment or production operation is authorized. A locally successful migration is not authorization to run it in production. VERIFIED is not production readiness. Phase 6 has not started.

## 6.11 Phase 6 (authorized 2026-12-05; `60` – `67`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Package A | REV-066 – REV-071, R-3, R-4: per-event digest preferences, no repeat, durable runs, bounded processing, revalidation before delivery, platform level in the transaction, subject ledger, claim / lease / settlement | `60` §1, `62` | VERIFIED (test 48: 18 PASS) |
| Package B | B1 F-1 localized API errors; B2 stable `documentTypeId` references (TW-005) | `60` §2 – §3, `65` | VERIFIED (F-1 check 183 / 0; test 49: 8 PASS; P6BR-15, P6BR-16) |
| Package C | TW-019 note reminders (BD-34) | `60` §4, `63` Part C | VERIFIED (test 50: 13 PASS; P6BR-01 – 04) |
| Package D | TW-020 appointments (BD-35) | `60` §5, `63` Part D | VERIFIED (test 51: 13 PASS; P6BR-05 – 09) |
| Package E | TW-026 bulk finance (BD-39, BD-40, BD-41-C, BD-42); attendance/bulk DTO | `60` §6, `64` | VERIFIED (test 52: 14, test 08: 3 new PASS; P6BR-10 – 14) |
| Schema | Five additive migrations (P6-SCHEMA, P6-NOTIFICATION-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA) | `65` | Validated locally only (executor 157 / 157); production not authorized |
| Decisions | The eleven decisions, Arabic verbatim + English interpretation; BD-41-C is a partial approval of BD-41 | `66`, `08` | Approved |
| Tests and gates | Suite, negative controls, browser, migrations, harnesses, builds, static checks | `61` | **Suite:** 703 / 698 PASS / 5 OBSERVED / 0 XFAIL / 0 FAIL / 0 INFRA. **Negative controls:** 32 / 33 caught (NC-07: database constraint, not a test); restored build green. **Browser:** 17 / 17. **Migrations (local):** executor 157 / 157, SEC-35 62 / 62, Phase 4 102 / 102. **Harnesses:** 22 / 22 (298 cases); contracts 34 / 0; digest 17 / 0 (also under `America/Los_Angeles`); `saas:validate` 6 / 6. **Builds:** green. **Static checks:** the same 8 fail as at baseline |
| Readiness | TW-001 … TW-026 | `02` Phase 6 update, `37` §7 | **24 VERIFIED, 2 OPERATIONALLY_PENDING** (TW-024, TW-025) |
| Phase 7 | Release-readiness proposal | `67` | Proposal only; not started |

**Corrections disclosed** (`61` §10): reminder history on a lost concurrent scan (`085b47a`); `tenant:check`, `dto-tenant:check` and `date:check` regressions (`8d49542`, `b69695f`); an unreadable preference at delivery cancelled non-digest e-mail instead of retrying (`24affb2`), whose first version made a malformed stored matrix retryable (caught by the suite, `5a05873`); the framework's English "Forbidden resource" shown to users (browser gate, `d627034`); NC-20 corrected and NC-30 redesigned; browser script defects in the first runs (no assertion weakened).

**Release blockers after Phase 6** (`36` §11):
- BD-02, BD-07, BD-09, BD-14, BD-44, BD-45; production configuration ownership (BD-48, operational part)
- the SEC-16 historical migration, real provider-bucket verification and the RR-01 restore fix
- the twelve pending production migrations in the order of `67` §8, with preflights and outside start-up (L-1), and the BD-32 historical backfill
- `finance:bulk-create` permission synchronization and role assignment; the document-type reconciliation report on real data
- final operational validation

No deployment or production operation is authorized. A locally successful migration is not authorization to run it in production. VERIFIED is not production readiness. Phase 7 has not started and requires independent review and explicit product-owner authorization.

## 6.12 Phase 7A (Authorized Engineering Release Readiness, CONDITIONAL GO, 2026-12-05; `68` – `77`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Review corrections | Independent review of Phase 6 and self-found defects S1 – S6 | `68` | Corrected, disclosed |
| RR-01 | Secure DR restore: ACL from the storage policy, per-object verification, private backups, safe extraction | `70`; `6302202` | PASS_LOCALLY (drill: 10 / 10 locally after S7 and on CI `d63e8d3`) |
| L-1, L-2, MIG-01 | No DDL at start-up; release migration tool; baseline path; history untouched | `69`; `b2c1c73`, `a7fbe3e`, `84bbc26`, `e12ee6f` | PASS_LOCALLY (paths 50 / 50; container 40 / 40; executor 157 / 157; harnesses 22 / 22 on the release-installed schema) |
| Package B | BD-07, BD-45, REV-072 – REV-075, REV-077, finance scope (1.7, 1.8) | `71` §2 – §3; `0173cc5` – `cd61747` | PASS_LOCALLY (tests 60, 61) |
| Package C | BD-08, REV-076, legacy deferral | `71` §2.3, `56` §11; `0f28b35` | PASS_LOCALLY (test 61) |
| BD-14 | Minimal compatible dependency fixes | `71` §1, `11`; `2e79900` – `63e6bb6` | PASS_LOCALLY (no reachable high / critical; residual majors pending D-04) |
| E1 – E4 | Static checks, full type checks, mutation bodies, runner integrity | `72` §2 – §4 | 27 / 27; 0 tsc errors; guard OK, test 62 (19); runner self-tests |
| E5 | Negative controls on disposable copies; NC-07 controlled 409 | `72` §5 | 33 / 33 CAUGHT; unmutated 131 / 131; artifact unchanged |
| E6 | Re-executable gate and CI workflow | `release-gate.sh`, `.github/workflows/release-gate.yml`; `72` §10 | GitHub check runs success on `342f234` (push and pull_request, 16 steps; `72` §10) |
| E7 | Full regression | `72` §1 | 740 declared, 737 PASS, 3 OBSERVED (BD-09), 0 FAIL / XFAIL / XPASS; browser 102 / 102; harnesses 22 / 22 |
| Requirements | TW-001 … TW-026 | `73` | 26 VERIFIED_LOCALLY (approved scope); TW-008 retention and TW-016 reopen BLOCKED; 26 OPERATIONALLY_PENDING |
| Decisions | Nine approvals (Arabic verbatim) | `77`, `08` | Approved; new pending decisions #42, D-02 grant gaps, bulk-import memberships, residual majors |
| Completion review (2026-12-06) | Proposed final RBAC matrix, self-service policy, D-01 / D-03 proposals; permission-sync safety review (REV-078) | `78`, `79`; `9f5b1ba` (S7) | Proposals only; D-01 – D-04, D-07, S-1, R-01 – R-11 pending |
| Phase 7B / 7C | Read-only checklist; staging rehearsal | `74`, `75` | Proposals; not executed |
| Outcome | Go / no-go | `76` | **ENGINEERING_NOT_READY** (material default-role regressions D-02 / S-1 and REV-078 unresolved, pending decision); superseded by §6.13 |

No deployment, production access, production migration, backfill, permission synchronization, storage or CDN change, real e-mail or financial transaction took place. A local PASS closes no operational gate.

## 6.13 Phase 7A-RBAC (Authorized Final Authorization Compatibility and Engineering Closure, 2026-12-06; `80` – `86`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Decisions | Seventeen approvals recorded verbatim | `80` | Approved; implemented (`86` §2) |
| Package A | D-07 / REV-078: P1 – P6, read-only `db:sync-permissions`, checksummed local-only change sets, history (release migration 14), legacy writers refused | `82`; `6fae546` | PASS_LOCALLY (A7 16/16; change-set examples; drill C11) |
| Package B | REV-079 impact inventory (permission-only paths), REV-081 PlatformOnly by AND, B4 transaction-time authorization; REV-080 proposal only | `85`; `8fc053f` | PASS_LOCALLY (`P7AR-REV081-*`, `P7AR-B4-*`, `P7AR-B6-*`); REV-080 not activated |
| Package C | S-1 own account; D-01 `tenants:manage-members`; D-03 atomic creation / import | `83`; `8fc053f` | PASS_LOCALLY (S-1; D-01 13/13; D-03 11/11) |
| Package D | D-02 final matrix (103 permissions, 263 grants), R-01 – R-11, declarations, 252-gap reconciliation | `81`; `60bb89e` | PASS_LOCALLY; 1 pair PENDING_BLOCKED (HR document-type settings, fails closed) |
| Package E | Profile A / B fixtures, default-role acceptance (HTTP, browser EN + AR/RTL), NC-31 – NC-45, restore drill C11 | `84`, `86`; `3b60e0a` – `3afca7f` | Profile A 811 + 3 OBSERVED of 814; Profile B 72/72; browser 122/122; NC 15/15 CAUGHT; drill 11/11 |
| Final gate | `release-gate.sh all` on `3afca7f` | `86` §4; `evidence/phase7a-rbac/final-gate/` | Every step PASS (legacy 22/22 after the R-02 harness fix) |
| Phase 7B | Read-only operational assessment | `86` §8, `74` | Proposal only; not executed |
| Outcome | Go / no-go | `76` §0, `86` | **ENGINEERING_READY_FOR_PHASE_7B** |
| REV-082 (2026-12-07) | Final bounded correction: last active tenant administrator through `/users/:id` (deactivation, soft delete, role change, agency reassignment) and the agency override of `tenants:manage-members`; one canonical policy; bounded review of indirect paths | `83` §5, `86` §10; `2de4c0b` | PASS_LOCALLY (14 `P7AR-REV082-*` tests on Profiles A and B; NC-46 / NC-47 CAUGHT); global revocation impact recorded; **PD-REV082-01 pending** |

No deployment, production access, production migration, backfill, permission synchronization, role grant, storage or CDN change, real e-mail or financial transaction took place. A local PASS closes no operational gate.

## 6.14 PD-REV082-01 closure and Phase 7B read-only assessment (authorized 2026-12-07; `87` – `94`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Approvals | PD-REV082-01 and P7B-READ-ONLY recorded verbatim | `87` | Approved |
| Package A | Refuse global permission changes (Roles UI, change sets) that remove a company's last authorized administrator; in-transaction; coordinated; deficiency reported, not remediated; no automatic re-grant | `88`; `5864a0a` | PASS_LOCALLY: 18 acceptance items (`P7AR-PD082-*` on Profiles A and B, A7-17 – A7-21); NC-48 – NC-50 new, NC-31 – NC-50 run (`94` §2.2); gate every step PASS |
| `P7AR-REV082-GLOBAL-IMPACT-01` | Updated to the refusal | `88` §8 | Old evidence kept as historical |
| Package B | Phase 7B read-only assessment, `74` items 1 – 36 | `89` – `93` | **BLOCKED** (no read-only mechanism provided); items 1 – 35 BLOCKED; item 22 restore and item 36 DEFERRED_BY_AUTHORIZATION |
| Readiness | Gate matrix | `76` §0A | G-E-24 PASS_LOCALLY incl. global revocations; operational gates unchanged |
| Outcome | — | `94` | **ENGINEERING_READY_FOR_PHASE_7B**; **PHASE_7B_BLOCKED** |
| 7B toolkit | Operator-side read-only assessment toolkit (reviewed DB assessment, configuration checklist, provider / storage guide, sanitized evidence, validation, PowerShell and shell launchers, README) | `89` §7; `backend/scripts/operations/phase7b-readonly/`; `5157fbd` | PREPARED; synthetic verification 14 / 14 pass; **not run against production**; Phase 7B remains **BLOCKED** |

No production connection was opened. No deployment, migration, backfill, permission synchronization, change-set application, grant, storage or CDN change, backup restore or download, real e-mail or financial transaction took place. Phases 7C, 7D and 7E were not begun.

## 6.15 Final production deployment preparation (authorized 2026-12-07, preparation only; `95`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Runbook | One consolidated, executable deployment runbook reusing `69`, `70`, `74`, `75`, `76`, `82`, `89` – `94` | `95` | PREPARED (nothing executed) |
| Production evidence | Product-owner panel and log evidence (2026-12-07) applied to the 36 Phase 7B items | `95` §2, §6.1 | Items 1, 2, 4, 5, 8, 9, 22, 34 PARTIALLY_VERIFIED or VERIFIED; findings F-95-01 – F-95-10 |
| Strategy | Parallel-database cutover (B): migrations on a local copy of the frozen T0 dump with the unchanged local-only tools; `defaultdb` kept untouched | `95` §3 | Recommended; PD-95-1 pending |
| Gates | A (read-only phone checks M-01 – M-10), B (isolated production-derived rehearsal only), C (cutover, items C-1 – C-10, including the live Trusted Sources change) | `95` §4 | Pending |
| Revision 2 | Ten review corrections: `defaultdb` preserved; storage backup required; strict TLS rehearsed and enabled before GO; GO before the backend starts; no lossless-rollback claim; explicit administrator decisions; logical vs target-specific change-set approval; Trusted Sources separated from Gate B; local-only safeguards kept; mobile-console host procedure; short execution checklist (§15) | `95` | PREPARED (documentation only) |
| Next action | Product owner: M-01 – M-10 and a yes/no on Gate B | `95` §14 item 15 | Pending |
| Historical orphans (`100`) | F-1 … F-11 approved 2026-12-13 with binding modifications; implemented: six scoped `NOT VALID` exceptions bound to the plan, protected audit records, `OK_PENDING_VALIDATION` (6), no permanent deletion of employees with history, 409 mapping, orphan-separated reports, fail-closed payroll locks, platform-only workflow orphans, inactive freeze, backup / restore preservation | `100` §0, §13, §14 | IMPLEMENTED; current RC `ff368fc` (X-12 password correction, `100` §13.8); validated locally on PostgreSQL 16.15 and 18.3; nothing run against production |
| Still pending | `99` §5 A-1 – A-13 (actual reconciliation); F-7 freeze activation (separate operational instruction); F-8 role proposal P-100-F8; post-production follow-ups FU-100-1 – 3 | `99` §5, `100` §15 – §18 | Pending |

No production setting, credential, grant, migration, backup, restore, storage ACL or CDN was touched. PR #1 stays open, draft and unmerged.

## 6.16 Strict additive-only database policy and phase AO-1A (decided 2026-12-16; `101`, `102`, `102A`)

| Item | Requirement | Where addressed | Status |
|---|---|---|---|
| Policy | DB-01 … DB-07: the production database is authoritative; additive-only changes; compatibility gate; separate production authorization | `101`; `08` §4; `/CLAUDE.md`, `/AGENTS.md` | **DECIDED** (binding, permanent) |
| R1 | R1 reconciliation and A-1 … A-13 | `99` banner, `08` §4 | **NOT APPROVED**; kept for traceability; runbooks `95` – `100` marked "do not run" |
| AO-1A analysis | Old-vs-new comparison; 65 column changes; affected constraints and indexes; new structures; classification of all 295 statements of the 14 migrations; alternatives; Prisma strategy; orphans; payroll-lock redesign; data preservation; gate design; application changes; risks; phases and test plan | `102`, `102A`, `evidence/ao-1a/` | **DONE, for review** (synthetic production-shaped database on PostgreSQL 18.3 only) |
| Verified counts | 87 production tables; 12 new tables / 177 fields; 24 new columns on 7 existing tables; 65 changed existing columns on 39 tables | `102` §4.1 | Confirmed |
| Classification | A 161 · B 70 · C 19 · D 23 · D+E 2 · E 15 · F 5. Consolidation and SEC-35 excluded; 12 feature migrations to be re-issued as new additive migrations | `102` §5, `102A` §D | Done |
| AO-1A revision 1 | Corrections after the product owner's review of `6cf2ef6`: private notes isolated in new tables (legacy `listByOwner` has no privacy filter); technically enforced fail-closed payroll write fence instead of the operational freeze (needs policy exception AO-D13); the 16 new→existing FKs reassessed one by one (4 kept, 12 O3; O2 withdrawn; `appointment_events` chain); termination link moved to a new table; backup ownership and privileges **UNVERIFIED** (`--no-owner --no-privileges`); `employment_contracts.employeeId` is `text`; BD-41-B global-lock rule corrected; AO-D2 (b) independent history table; AO-D4 (b) `vehicle_notifications`; gate strengthened (SHA-256 framing, microseconds, orphan identity, 46 negative controls, legacy start-up replay, rollback tests, concurrent-index recovery, evidence tiers) | `102` §15 (correction matrix), `101` §5, `102A` | **DONE, for review** |
| Decisions AO-D1 … AO-D18 | Product-owner decisions after the review of `7ba6f53`: approved, conditionally approved or chosen option for 15; AO-D10 requires redesign (→ protected compatibility rollback build); **AO-D13 explicitly rejected** (no trigger, rule, policy or interception mechanism on an existing table; F1 write fence withdrawn); AO-D17 rejected as proposed | `08` §4, `102` §13.2 | **DECIDED** |
| AO-1A revision 2 | Strict additive-only architecture: no FK touching a pre-existing table (an FK installs internal triggers on both tables, verified on PG 18.3 / 16.15, R-FK-1); complete relationship inventory (94 references: 10 FK new → new, 84 application-enforced), reconciled with all 32 FK clauses of the 14 migrations (`102A` F); complete object inventory (24 new tables, 20 new columns on 6 existing tables, `102A` E); protected compatibility rollback build (CRB, `102` §16) with epoch handshake and no start-up writes; hosting feasibility: the plain `1a0280f` image cannot be technically excluded on App Platform → **extension payroll locks stay disabled** (AO-D20); payroll concurrency corrected (keys before the decision, recheck, global order, READ COMMITTED, 14 deterministic tests, `102` §9.8); tenant concurrency (`FOR SHARE` + revalidation, `102` §17); private and stage-note confidentiality in all channels; legacy start-up inventory S-0 … S-15; gate with 66 negative controls (all designed, pending); phases AO-1B1 … AO-1G; correction matrix `102` §18 | `101` §3.1, `102`, `102A` E/F, `103`, `evidence/ao-1a/rev2/` | **DONE, for review** (documentation and design only) |
| Decisions requested | AO-D19 … AO-D24 (FK internal triggers under AO-D13; extension-lock activation; historical stage notes at conversion; CRB security scope; digest-pinned images; confirmation of UNVERIFIED production facts) | `102` §13.2, `08` §4, `103` §16 | Open |
| Next phase | AO-1B1 (gate foundation, tier S) | `102` §14.1 | **Not authorized**. The revision is not an implementation authorization. |

No application code, migration, Prisma schema, release tool or test changed. No production system, credential, data or restored production copy was used. PR #1 stays open, draft and unmerged.

CI on the original AO-1A head `6cf2ef6` (runs 49805739510 `pull_request`, 49805728602 `push`): both **failure**, at step 15 (dependency audit) only. Steps 1 – 14 and 16 passed, including the full HTTP security suite, legacy harnesses, migration validation, browser acceptance, the backup/restore drill and private storage. Cause: a newly published moderate advisory, GHSA-rfgr-cjwv-66j6 (`semver` >=7.0.0 <7.8.6), not yet in `dependency-residuals.json` (backend-full and backend-runtime). It is unrelated to the documentation change. It was not triaged or fixed in this documentation-only revision; it needs a separate decision (BD-14 process).

**Product-owner decision (2026-12-16): fix, not a residual (Task A).** Separate commit `fix(security): remediate semver GHSA-rfgr-cjwv-66j6`: `backend/package-lock.json` only, `semver` 7.7.4 → 7.8.6 (lockfile-only update inside the existing ranges `^7.5.4` of `jsonwebtoken` 9.0.2 and `^7.3.5` of `fork-ts-checker-webpack-plugin` 9.0.2; no override; no other package changed; `dependency-residuals.json` and thresholds unchanged). The frontend has only `semver` 6.3.2 (not affected). Results: `103` §17 – §19.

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
| 2026-12-04 | `0e25a6c` | Docs `13`, `14`, `15`; updates to `04`, `09`, `10`, `12`, PROGRESS |
| 2026-12-04 | `ad357d8` | Phase 1.1-A REV-015: fixture lock ownership and concurrent execution |
| 2026-12-04 | `6011e70` | Phase 1.1-A SEC-23: centralized, validated JWT configuration; CSPRNG 2FA codes |
| 2026-12-04 | `e9d6db9` | Phase 1.1-A SEC-27 (REV-016/017/018): verified refresh, HMAC digest, atomic rotation |
| 2026-12-04 | `72d0065` | Phase 1.1-A SEC-01, SEC-12, REV-019: server-side tenant resolution, per-request membership |
| 2026-12-04 | `33af114` | Phase 1.1-A REV-018: frontend session consistency on refresh |
| 2026-12-04 | `b13f601` | Phase 1.1-A SEC-12: displayed tenant kept in sync across tabs |
| 2026-12-04 | (this commit) | Phase 1.1-A acceptance tests (`09-…`, `10-…`, `90-…`), expectations, manifest; docs `16`, `17`, `18`; updates to `04`, `08`, `12`, `14`, PROGRESS |
| 2026-12-04 | `d885fbd`, `e400728`, `de6dbca`, `8a5e7a1`, `9761747`, `5a7ecf7`, `49598a1` | Phase 1.1-B Package A: REV-020 … REV-025 (`19`) |
| 2026-12-04 | `1220da7` | Phase 1.1-B Package B: safe stored-file reader (SEC-02 iii) |
| 2026-12-04 | `4dc027d` | Phase 1.1-B Package B: central document access policy on every document path |
| 2026-12-04 | `460ed62` | Phase 1.1-B Package B: new error codes translated in 6 locales |
| 2026-12-04 | `cb6ca15` | Phase 1.1-B Package B: read-only document tenant inconsistency report |
| 2026-12-04 | `c141afc` | Phase 1.1-B Package B: document policy tests; 26 fixed expectations removed |
| 2026-12-04 | (this commit) | Docs `20`, `21`, `22`; updates to `02`, `04`, `12`, `18`, PROGRESS |
| 2026-12-04 | `bf1063d`, `985cbd6` | Phase 1.1-C REV-026/SEC-16: asset classes, private uploads, static allow-list, authorised file routes; frontend on authorised fetches |
| 2026-12-04 | `678c525` | Phase 1.1-C REV-027/028/029: action capabilities, list override switch, owner consistency, report categories |
| 2026-12-04 | `efc574b`, `93fc7d2`, `1b5d699` | Phase 1.1-C REV-030/032 contracts, REV-031 bulk limits, SEC-15 public upload capability |
| 2026-12-04 | `295918a`, `b415af5`, `425aa89`, `57e76f5` | Phase 1.1-C storage inventory tool, preview capability fix, tests (`13-private-storage`) |
| 2026-12-04 | (this commit) | Docs `23`–`26`; updates to `02`, `04`, `08`, `12`, `22`, PROGRESS |
| 2026-12-04 | `bb4eee8`, `b038c80`, `7fe73b2`, `0424782`, `fa1c49f`, `5b70d7b`, `7bb6087`, `354997b`, `d0075c6`, `9fb5f9a`, `65e51c7` | Phase 1.2 Package A: BD-01/03/05/10/46/47, REV-033/034/036, A9 S3 verification |
| 2026-12-04 | `3994927`, `d2d97e6`, `101e4da`, `4235c31` | Phase 1.2 Package B: WorkflowAccessPolicy (pipeline and legacy), inconsistency report, workflow tests (24 XFAIL removed after XPASS) |
| 2026-12-04 | `ec5764b`, `b0d34ed` | Phase 1.2 Package B7: profile notes and attachments (REV-035); probe converted |
| 2026-12-04 | `abe927b` | Docs `27`–`32` |
| 2026-12-04 | (this commit) | Updates to `02`, `04`, `08`, `12`, `22`, `24`, `26`, PROGRESS |
| 2026-12-04 | `f72c0f3` | Phase 1.3 REV-038 / REV-039: authorized tenant aggregation; operation-specific platform authority |
| 2026-12-04 | `babde52` | Phase 1.3 REV-040: complete confidential response protection |
| 2026-12-04 | `aef7776` | Phase 1.3 REV-042: atomic approval decisions |
| 2026-12-04 | `7c94bf9`, `871542b`, `2d8aed5`, `de3ea20`, `b56fb9f` | Phase 1.3 Package B: notifications, reports, attendance, audit logs, validated bodies |
| 2026-12-04 | `6088cca`, `350a997` | Package B tests (11 XFAIL removed after XPASS); localized error codes; tenant-filter check |
| 2026-12-04 | `7f9ee6f` | REV-044 documentation correction |
| 2026-12-04 | `fed807d`, docs commits | Legacy harness updates; docs `33` – `37`; updates to `02`, `04`, `08`, `11`, `12`, `18`, `22`, `26`, `29`, PROGRESS |
| 2026-12-04 | `1bf618e`, `aa02f35` | Phase 2 Package A: TW-001 / TW-014 search and tests |
| 2026-12-04 | `5e5249b`, `c3447d5` | Phase 2 Package B: TW-010 / TW-011 / TW-012 and tests |
| 2026-12-04 | `9c72c5a`, `7a2c23b` | Phase 2 Package C: TW-007 expiry rule, TW-009 owner and revert, tests |
| 2026-12-04 | `c1d2dc0`, `eabde94` | Phase 2 Package D: TW-002 / TW-003 / TW-004 and tests |
| 2026-12-04 | `63c903a`, `fcdd204`, `118dac0`, `f31e870`, `96730ca` | Phase 2 Package E: REV-045 – REV-048, mutation-body guard, legacy harnesses |
| 2026-12-04 | `f900bc1`, `b086cb1` | Phase 2 browser acceptance runner and synthetic screenshots |
| 2026-12-04 | `851e731`, `99efdbb`, `5f2e8ca`, `386f3b3`, `0b40fd2` | Phase 2 gate corrections and additional acceptance tests |
| 2026-12-04 | docs commits | Docs `38` – `41`; updates to `02`, `04`, `08`, `36`, `37`, PROGRESS |
| 2026-12-05 | `fdf2433`, `8e77e5b`, `7ed6be2`, `c42a7d8`, `bcb4fde` | Phase 3 Package A: SEC-35 authorization, migration and preflight, serialisation, UI, tests and migration validation |
| 2026-12-05 | `5053158`, `002afef`, `431b3b2`, `2d4014b` | Phase 3 Package B: TW-007 aggregation, TW-009 REV-050/051, TW-003/TW-004 completion, test 27 follows the editor exit |
| 2026-12-05 | `9abe8dc`, `a1aec50` | Phase 3 Package C: TW-006 termination document, TW-008 archive management |
| 2026-12-05 | `5c2e028` | Phase 3 Package D: TW-013 job-category filter |
| 2026-12-05 | `2685aab`, `9325f84` | Phase 3 Package E: REV-053 digest, REV-054 record |
| 2026-12-05 | `2a57ea2`, `cbffb81` | Phase 3 browser checks for Packages C/D; tenant-filter check follows the shared query type |
| 2026-12-05 | docs commit | Docs `42` – `47`; updates to `02`, `04`, `08`, `36`, `37`, `38` (494 correction), PROGRESS; screenshots `screenshots/phase3/` |
| 2026-12-05 | `ac02376` | Phase 4 Package A: termination link (TW-006), tenant-wide payroll locks (BD-41-B), REV-055 – REV-058 |
| 2026-12-05 | `a3e62b2` | Phase 4 Package B: unified notes store (BD-32), one note policy, atomic conversion (REV-054) |
| 2026-12-05 | `488077f` | Phase 4 Packages C + D: required-document resolver (BD-20), procurement (TW-005-SCHEMA), templates (BD-06), transition policy (BD-31) |
| 2026-12-05 | `26890e4` | Phase 4: read-only migration preflight; local migration and backfill validation |
| 2026-12-05 | `f23e99a`, `9217ac2` | Phase 4 gate: lock self-test and legacy harness on BD-41-B, advance refusals shown, negative controls, metadata check delegation |
| 2026-12-05 | `ae69b3b` | Phase 4 browser acceptance (19 checks), screenshots `screenshots/phase4/` |
| 2026-12-05 | `f1ce23e`, docs commit | Docs `48` – `53`; updates to `02`, `04`, `08`, `12`, `29`, `36`, `37`, `44`, `47`, PROGRESS |
| 2026-12-05 | `161aab7` | Phase 5: additive notification migrations TW-023 / TW-022 / TW-021 (P5-NOTIFICATION-SCHEMA) |
| 2026-12-05 | `aa26d0a` | Phase 5 (REV-064 + REV-065; the message names REV-065 only): guarded BD-32 recovery, guarded local migration executor, self-test 74 / 74 |
| 2026-12-05 | `072f82f`, `bce204f`, `428b492`, `fe06ff6`, `6990ccf` | Phase 5 Package A: REV-060 (P4-DOB), REV-061 / 062, REV-063 (P4-DOCUMENT-TYPE-ID), A9 runner self-tests (`fe06ff6`, labelled REV-064), Advance dialog removal, test 46 |
| 2026-12-05 | `87b1bbe` | Phase 5: notification delivery engine (classes, weekend deferral, ledger, outbox claim / lease / acceptance, revalidation, digest batches) |
| 2026-12-05 | `bc312f9` | Phase 5: BD-48 platform-only global configuration; TW-022 reminder intervals |
| 2026-12-05 | `432b670` | Phase 5: TW-023 per-document mute; archive resolves open alerts |
| 2026-12-05 | `a679e01`, `7d638ea` | Phase 5 UI and six-locale text (mute dialog, interval editors, read-only configuration) |
| 2026-12-05 | `1dee4a0` | Phase 5: test 47 (25), negative controls NC-08 – NC-15, test 23 run as PlatformAdmin |
| 2026-12-05 | `ddb795e` | Phase 5 browser acceptance (14 checks), screenshots `screenshots/phase5/` |
| 2026-12-05 | `e65ba56`, `7865936` | Phase 5 gate corrections: note mutations authorize on the transaction connection (pool exhaustion under parallel deletes); test 47 outbox rows inside the worker batch |
| 2026-12-05 | docs commit | Docs `54` – `59`; updates to `02`, `04`, `08`, `12`, `29`, `36`, `37`, `53`, PROGRESS |
| 2026-12-05 | `812bafb` – `c8d6a63` | Phase 6 A: notification reliability (durable digest runs, per-row preferences, subject ledger, platform level in the transaction, Send All SUPER-only); test 48 |
| 2026-12-05 | `1e87c5c`, `db16740` – `fdb2cd2` | Phase 6 B: F-1 localized API errors; stable `documentTypeId` references and reconciliation; test 49 |
| 2026-12-05 | `6f17b69` – `2681d59` | Phase 6 C: TW-019 note reminders; test 50 |
| 2026-12-05 | `a945fee` – `367bb1f` | Phase 6 D: TW-020 appointments; test 51 |
| 2026-12-05 | `ddd73c4` – `b8844ab` | Phase 6 E: TW-026 bulk finance, BD-41-C payroll locks, attendance/bulk DTO; test 52, test 08 |
| 2026-12-05 | `085b47a`, `c695fed` | Phase 6: reminder history per channel; negative controls NC-16 – NC-29 |
| 2026-12-05 | `8d49542`, `b69695f`, `24affb2`, `9fec191`, `d446a7a`, `5a05873`, `d627034` | Phase 6 gate corrections (static checks, delivery-time preference retry, malformed matrix, NC-20 / NC-30, framework error texts) |
| 2026-12-05 | `70d9f73` | Phase 6 browser acceptance (17 checks), screenshots `screenshots/phase6/` |
| 2026-12-05 | `282dd8f`, `ec7ae2d` | Negative controls NC-11, NC-13, NC-15 re-anchored / redesigned for the Phase 6 code; final run 32 / 33 caught |
| 2026-12-05 | docs commits | Evidence `evidence/phase6/`; docs `60` – `67`; updates to `02`, `04`, `08`, `12`, `15`, `29`, `36`, `37`, `44`, `47`, `56`, `59`, `63`, PROGRESS |
| 2026-12-05 | `6302202`, `9ec0f06` | Phase 7A RR-01: secure DR restore and local restore drill; Package A evidence |
| 2026-12-05 | `b2c1c73`, `a7fbe3e`, `84bbc26`, `e12ee6f` | Phase 7A MIG-01 baseline, L-2 release migration tool, L-1 start-up safety, fixture through the release path |
| 2026-12-05 | `0173cc5` – `cd61747` | Phase 7A Package B: BD-07, BD-45, REV-072 – REV-075, REV-077, finance scope; tests |
| 2026-12-05 | `0f28b35` | Phase 7A Package C: BD-08, REV-076, legacy deferral |
| 2026-12-05 | `2e79900` – `63e6bb6` | Phase 7A BD-14 dependency fixes (no `--force`, same majors) |
| 2026-12-06 | `ee0fb36` – `b63ee81` | Phase 7A E1 – E4: static checks, full type checks, mutation bodies, runner integrity |
| 2026-12-06 | `e9f0a33`, `619f0d2`, `e2661b0` | Phase 7A E5: NC-07 controlled 409; negative controls on disposable copies |
| 2026-12-06 | `1f70fe5`, `6fe3a5c`, `734dd6a`, `0610e4c`, `4b604b6` | Phase 7A E6: release gate driver, legacy harnesses on the release schema, CI workflow, browser step, driver fixes |
| 2026-12-06 | `b705630`, `7a02c4e`, `1928862`, docs commits | Evidence `evidence/phase7a/`; docs `68` – `77`; updates to `02`, `04`, `08`, `11`, `12`, `22`, `26`, `29`, `36`, `37`, `56`, `64`, DR runbooks, PROGRESS |
| 2026-12-06 | `500cd9b`, `d63e8d3`, `32b3240`, `f2ed0c5`, `342f234` | Phase 7A CI fixes (history depth, artifact names), drill lock / start, all browser phases in the gate, BD-08 probe → security test, final negative-control evidence |
| 2026-12-06 | `9f5b1ba`, `0298c82`, docs commits | S7: the restore drill builds its own fresh fixture; docs `78` (proposed RBAC matrix, S-1, D-01, D-03) and `79` (REV-078); registers `08`, `76`; final evidence |
| 2026-12-06 | `2f5d4a4` | Phase 7A-RBAC: the authorization and the seventeen approved decisions recorded verbatim (`80`) |
| 2026-12-06 | `6fae546` | Phase 7A-RBAC Package A: D-07 / REV-078 safe permission management |
| 2026-12-06 | `8fc053f` | Phase 7A-RBAC Packages B and C (REV-079 / 081, B4, S-1, D-01, D-03) and R-02 |
| 2026-12-06 | `60bb89e` | Phase 7A-RBAC Package D: final matrix D-02, R-01 – R-11, declarations, gap reconciliation |
| 2026-12-06 | `3b60e0a`, `c54cf0a`, `07c3e7c`, `a78825e`, `33092ba`, `33c4644` | Phase 7A-RBAC Package E: fixture profiles A / B, default-role acceptance, review-queue tenant scope, NC-30 – NC-45, browser 7a-rbac and Profile B CI step, restore drill C11 |
| 2026-12-06 | `b42d6a2`, `7c7faef` | Phase 7A-RBAC evidence (browser, negative controls, change-set examples) and docs `81`, `84`, `86`; register updates |
| 2026-12-06 | `3afca7f` | Phase 7A-RBAC: legacy lock-period harness uses an R-02 lock actor (harness only) |
| 2026-12-06 | `aced603` | Phase 7A-RBAC final gate evidence `evidence/phase7a-rbac/final-gate/`; docs `86`, `76`, `36`, `37`, `70`, `81`, `83`, `84`, PROGRESS |
| 2026-12-07 | `2de4c0b` | Phase 7A-RBAC REV-082: canonical last-administrator policy (`tenant-admin-invariant.ts`); `/users/:id` update / delete in one locked, re-validated transaction; agency override of `tenants:manage-members`; Roles UI impact in the audit; local-only impact tool; tests `P7AR-REV082-*`; NC-46 / NC-47 |
| 2026-12-07 | docs commit | REV-082 gate evidence `evidence/phase7a-rbac/rev-082/`; docs `83`, `86`, `76`, `04`, `08`, PROGRESS |
| 2026-12-07 | `5864a0a` | PD-REV082-01: global permission changes refused when they remove a company's last administrator (Roles UI, change sets); administration lock; change-set guard on the change set's own connection; SUPER agency reassignment locked; tests `P7AR-PD082-*`, A7-17 – A7-21; NC-48 – NC-50 |
| 2026-12-07 | docs commit | PD-REV082-01 gate evidence `evidence/phase7a-rbac/pd-rev082-01/`; Phase 7B record (BLOCKED); docs `87` – `94`; updates to `04`, `08`, `36`, `37`, `69`, `70`, `73`, `74`, `75`, `76`, `83`, `86`, PROGRESS |
| 2026-12-07 | `5157fbd` | Phase 7B operator-side read-only assessment toolkit (`scripts/operations/phase7b-readonly/`); synthetic verification in the release gate |
| 2026-12-07 | docs commit | Toolkit evidence `evidence/phase7b-toolkit/` (synthetic); docs `89` §4 / §5 / §7, `74`, `94`, PROGRESS |
| 2026-12-07 | docs commit | Final production deployment runbook `95` (preparation only); pointers in `76`, `75`; PROGRESS |
| 2026-12-07 | docs commit | `95` revision 2: ten review corrections and the short execution checklist |
| 2026-12-07 | docs commit | `96`: executable mobile procedure. No droplet; a temporary App Platform worker runs the unchanged local-only tools. 14-migration sequence, permission sets K/R, configuration, window, rollback R-A / R-B / R-C |
| 2026-12-07 | docs commit | `97`: zero-additional-cost procedure. The running backend Console cannot host the cutover (blockers B1 – B3). The existing backend component is repurposed as the operator host during the window, which is also the write freeze. For review; nothing provisioned. |
| 2026-12-13 | docs commit | `98`: Windows path compatibility. 26 evidence logs renamed (`:` → `_`, `git mv`, contents byte-identical); no code change; the non-docs tree equals `1ea5ed1` |
| 2026-12-13 | test fixture + docs | `39670dc`: the two expiring fixture documents are anchored to the run date (a dated fixture failed 2 security tests from 2026-12-11; `1ea5ed1` fails the same way). The gate is green except the dependency audit: new advisory GHSA-2756-j7rr-9464 (`unzipper` via `exceljs`), decision pending (`98` §8 – §9). New RC candidate `39670dc`. |
| 2026-12-13 | dependency + docs | `81878e7`: GHSA-2756-j7rr-9464 / CVE-2026-59972 fixed (product-owner decision: fix, not a residual). Scoped override `exceljs` → `unzipper` 0.12.5; `exceljs` stays 4.4.0. Excel exports of all six modules verified; local security suite 837 / 0. Release gate: **every gate step passes**, 1 – 16 including 9b (security suite 837 PASS / 0 FAIL / 0 XPASS; Profile B 98 / 0; legacy harnesses, migrations, browser, backup-restore, private storage; **dependency audit OK, no undocumented advisory**). The workflow runs are marked failed only because the post-gate *Upload evidence* step was refused by GitHub: "Artifact storage quota has been hit" (an account storage limit, not a test result; the gate output is in the run logs). New RC `81878e7` (`98` §9 – §10). |
| 2026-12-13 | release tooling + docs | `9dc3a29` (new RC): production schema drift. The restored 2026-12-13 backup reproduces 29 R1 preflight blockers / 249 readiness findings = 14 history + 57 created by the 14 migrations + 178 genuine pre-existing differences. Root cause: the release baseline was reconstructed with `prisma db push` first, while production was built by start-up DDL. Fix: guarded, local-only, single-transaction reconciliation R1 to the baseline definitions (172 operations, 32 production-only objects retained, 167 fail-closed data checks, sub-millisecond originals archived, fingerprint before/after) plus the PostgreSQL 18 NOT NULL catalog fix. Validated on PG 18.3 (production schema + synthetic data): RECONCILED, data IDENTICAL, 14/14 APPLIED_VERIFIED, readiness 0; self-tests 34/34 on PG18 and PG16. Approval items A-1 – A-13 in `99` §5. Docs `95`/`96`/`97`/`98` point to the new RC; `96` D-2b / C-6b. |
| 2026-12-13 | release tooling + docs | `b73df95` (new RC, R1 revision 2): the read-only R1 plan on the restored production data failed with `field name must not be null`. The enum label-count check used `jsonb_object_agg` over nullable `attendance_records.interruptionStatus` (4,911 of 4,919 rows NULL). Fix: label counts report `{labels, nulls, total}`; unique check ids `<operation>/<kind>/<subject>` with table and column(s); `CHECK_FAILED` diagnostics; error messages redacted; duplicate ids refused. Spec regenerated deterministically (sha256 `60de9121…b25b`); only the 3 label-count queries and the check ids changed. Old RC reproduces the reported error exactly; new RC on PG 18.3 with the production distribution: PLANNED, RECONCILED, IDENTICAL, 14/14, readiness 0; self-test 48/48 on PG18 and PG16 (new Q-1 – Q-11). Decisions A-1 – A-13 still pending. |
| 2026-12-13 | docs (proposal only) | `100`: historical orphan records block R1 (six FK orphan checks, 167 rows, 10 missing parents). Reproduced on a synthetic production-shaped copy (`BLOCKED`, the same six). Proposal: six `NOT VALID` FKs with a repository allow-list, a database exception record holding counts and a row-hash fingerprint, and readiness reporting `validationPending` (never "validated"); new violations fail. Feasibility on PG 18.3: 14 / 14 migrations `APPLIED_VERIFIED`; readiness refuses only on the six (today's rule); pg_dump/pg_restore preserve rows and the unvalidated state; compare `IDENTICAL`. App inventory: no HTTP 500 on orphans; report/payroll-export inconsistency and a payroll-lock attachment gap are pre-existing. Decisions F-1 – F-11 pending; A-1 – A-13 pending; no code changed |
| 2026-12-13 | application + release tooling + docs | `d1c9a01` … `8a130bc` (new RC `8a130bc51a9e313abdc603863d455528ae0f158b`): doc 100 F-1 … F-11 approved with modifications and implemented. R1 spec sha256 `25fe3779…8181d2` (173 checks), exception list `4cfefe37…c865c3b` (six relationships, maxima 152/5, 4/4, 6/5, 3/3, 1/1, 1/1, set digests bound to the plan); readiness `OK_PENDING_VALIDATION` with `--expect-pending-validation=6`; protected `tempworks_reconciliation.r1_fk_exceptions` records with a constraint comment; employee permanent deletion refused when history exists (recycle bin, direct, cleanup; transactional, row-locked); P2003 / 23503 / 23001 → localized 409; orphan attendance separated in reports, previews and exports; payroll locks fail closed for orphan rows; workflow orphans platform-admin only; F-7 freeze prepared and inactive; DR drill keeps the pending set. Validation (`100` §14): R1 self-test 70/70 (48 + X-1 … X-15) on PG 18.3; security suite 852 PASS / 0 FAIL / 3 OBSERVED on PG 16.15 and 18.3, Profile B 98/98; app start 4/4; DR drill 11/11. No migration, Prisma schema or dependency change; no production change. Docs `95` – `100` updated (`99` §8 revision 3). |
| 2026-12-16 | release-test tooling + docs | `ff368fc` (new RC `ff368fc3991983db1a12d9faf2803ce1fb677dd3`): the Windows run of `99` §8.3 on `8a130bc` gave `{"pass":69,"fail":1}`. X-12 passed only the URL's password to pg_dump / pg_restore / psql, not `PGPASSWORD` (`fe_sendauth: no password supplied`). Fix: `lib/pg-client-env.mjs` (URL → PGPASSWORD → pgpass; child environment only; redaction; Windows variables), `--no-password` on every client call, plus an added X-12 assertion that each variant's client connected. The CI wrapper now uses a passwordless URL + PGPASSWORD (no password in arguments); new PGENV-01 … 08 run in the migrations gate step. Reproduced before the fix (69/1), 70/0 after (also with pgpass only); gate steps static-checks, selftests, migrations, backup-restore pass. No migration, schema, spec, exception-list or application change; manifest byte-identical. `100` §13.8, `99` §8 revision 3.1. |
| 2026-12-16 | docs only (policy + analysis) | Product-owner decision: **strict additive-only database development** (DB-01 … DB-07, `101`). R1 and A-1 … A-13 **not approved**. Phase AO-1A analysis and design: `102` + generated `102A`; evidence `evidence/ao-1a/`. Production-shaped synthetic database rebuilt from the committed baseline and the exact inverse of the R1 spec: 87 tables. The 14 migrations were executed statement by statement on that synthetic copy only (295 statements), with a full catalog and exact data comparison after each statement. Counts verified (12 tables / 177 fields; 24 columns / 7 tables; 65 columns / 39 tables). The Prisma diff against production contains 5 `DROP TABLE` and 17 `DROP COLUMN` statements. Payroll-lock redesign: additive extension table. Gate design: `102` §11. Decisions AO-D1 … AO-D12 open (`08` §4). Banners in `95` – `100`; new `/CLAUDE.md`, `/AGENTS.md`. No code, migration, schema or tooling change. |
| 2026-12-16 | docs only (AO-1A revision 1) | Revision of the AO-1A analysis after the product owner's review of `6cf2ef6`. `102` rewritten with the correction matrix (§15, C-1 … C-14), legacy facts from the running revision `1a0280f` (§0.6), evidence tiers S/R/U (§0.7), private-note isolation (§4.5), FK reassessment (§4.4), termination link table (§4.6), outbox review (§4.7), the fail-closed payroll write fence design (§9.6 – §9.8), the strengthened gate (§11) and tests T-13 … T-21. `101` §5 made more precise (DB-01 … DB-07 unchanged). `102A` regenerated (parent hard-deletes at `1a0280f` and RC, revision-1 dispositions). `08` §4: AO-D1 … AO-D18. No code, migration, schema or tooling change; no production access; AO-1B not authorized. |
| 2026-12-16 | dependency (Task A) | `c3bfe84`: GHSA-rfgr-cjwv-66j6 / CVE-2026-137201 fixed (product-owner decision: fix, not a residual). `backend/package-lock.json` only: `semver` 7.7.4 → 7.8.6, lockfile-only inside the existing ranges of `jsonwebtoken` 9.0.2 and `fork-ts-checker-webpack-plugin` 9.0.2; no override; frontend not affected (`semver` 6.3.2). `jsonwebtoken` behaviour checks pass. Local release gate: all 16 steps exit 0 (security suite 852 PASS / 0 FAIL / 3 OBSERVED, Profile B 98/98, browser, backup/restore 11/11, dependency audit OK). Residuals and thresholds unchanged. CI on `c3bfe84`: run 49827970337 (`pull_request`) **success**, every step; run 49827956607 (`push`) **failure** at step 9, one test `AGG-PAGINATION-01` (pre-existing intermittent employee-paging defect, `100` §18 item 9; unrelated; not bypassed; fix awaiting a decision). `103` §17 – §18. |
| 2026-12-16 | docs only (AO-1A revision 2) | Product-owner decisions AO-D1 … AO-D18 applied (AO-D13 rejected, AO-D10 redesigned, AO-D17 rejected as proposed). `102` revision 2: no FK touching a pre-existing table (R-FK-1; FK internal triggers verified on PG 18.3 / 16.15), 94-row relationship inventory, protected compatibility rollback build (§16), hosting feasibility (extension payroll locks stay disabled), payroll concurrency (§9.8), tenant concurrency (§17), start-up inventory (§11.8), 66 negative controls, phases AO-1B1 … AO-1G, correction matrix (§18). `102A` regenerated with E and F. `101` §3.1. `08` §4: decisions recorded; AO-D19 … AO-D24 open. Report `103`. No code, migration, schema or tooling change; no production access; AO-1B not authorized. |
| 2026-12-16 | application (paging fix) | Product-owner approval of the `AGG-PAGINATION-01` fix (`103` §18). `employees.service.ts` `findAll`: `id` added as the unique last sort key (`orderBy [{ <sortBy>: dir }, { id: dir }]`). Query-only: no schema, index, migration or API-contract change. Deterministic reproduction on PG 18.3 and 16.15 (`evidence/paging-tiebreak/`): `createdAt` alone gives 8 distinct rows of 9 with ties, `createdAt, id` gives 9. 42 other `OFFSET`-paged queries without a unique last key were listed and **not changed** (separate decision). `100` §18 item 9 updated. |
| 2026-12-16 | application (paging, all lists) | Product-owner approval to fix the other paged lists (`103` §18). An exact re-scan finds 41 `skip`-paged `findMany` queries; the 39 without a unique last key now end their `orderBy` with `id` (agencies, applicants, attendance, backups, compliance, documents, finance, job ads, audit logs, notifications, recycle bin ×17, tenants, users, vehicles, maintenance, work permits, visas). Agency users and agency employees had no order: now creation order, then `id`. Recycle-bin combined view: per-type fetches and the in-memory sort tie-break on type and `id`. Query-only, no schema, index or API change. The three report-engine raw-SQL pagers are not changed (separate decision). All 40 changed shapes executed through the app's Prisma client on a throwaway PG 16.15 install, each `ORDER BY` ending in `"id"`. |
| 2026-12-17 | docs only (report paging design) | `104`: design proposal for the three report-engine pagers, on request ("Draft pager design"). Findings, reproduced on synthetic data on throwaway PG 16.15 and 18.3 clusters (identical results): RP-1 legacy default order not total (a row repeated in 888 of 2,418 combinations; 0 with `id`); RP-2 one-to-many sources report `total` = distinct primary rows (9 of 12 rows reachable); RP-3 grouped and aggregate-only reports fail with SQLSTATE 42803 (HTTP 500) unless sorted on a grouped column; RP-4 exports silently capped at 1,000 rows (legacy) or 10,000 (safe runtime); RP-5 safe runtime emits no ORDER BY for 23 of 24 sources and ignores the saved sort (8 of 9 rows reachable after one edit); RP-6 safe runtime ignores grouping; RP-7 unwired duplicate builder. Proposal: row key from existing primary keys, `COUNT(*)` totals plus additive `primaryTotal`, grouped-report validation (400, stored reports never rewritten), truncation marker, safe-runtime parity. Query and validation only, no database change. Decisions RP-D1 … RP-D8 open. Evidence: `evidence/report-paging/`. |
| 2026-12-17 | application (report paging, step 1) | Product-owner approval of `104` step 1 (RP-D1, RP-D2). Legacy report engine `executeReport`: plain reports (no grouped or aggregated column) order by their sort keys (or `createdAt DESC`) and then the row key (primary `id`, then each joined `id`, in the first key's direction); `total` = `COUNT(*)` of the data query, with the former distinct primary count as the additive `primaryTotal`. Grouped and aggregate-only reports, the safe runtime and the frontend are unchanged; RP-D3 … RP-D8 remain open. Query-only, no schema, migration, index or stored-report change. New security tests `74-doc104-report-paging` (4, manifest 872) and negative controls NC-51 and NC-52, both CAUGHT; the unmutated build passed 4/4. `104` §12. |
| 2026-12-17 | application (report paging, step 2) | Product-owner approval of `104` step 2 (RP-D3, "Start step 2"). Legacy report engine: grouped and aggregate-only reports are validated at save, preview, run and export (every column and sort key grouped or aggregated, aggregation from the allow-list COUNT/SUM/AVG/MIN/MAX); invalid definitions get `400 REPORT.GROUPING_INVALID`, `REPORT.SORT_NOT_GROUPED` or `REPORT.AGGREGATION_INVALID` (localized in the six catalogs) instead of a database error (HTTP 500); stored reports are never rewritten. Grouped reports order by their sort keys (aggregated columns by their aggregate expression) and then the group key; `total` is the number of groups. Aggregate-only reports have no ORDER BY and `total` 1. Safe runtime, exports and the builder UI unchanged; RP-D4 … RP-D8 open. Query and validation only, no schema, migration, index or stored-report change. Security tests `74-doc104-report-paging` now 8 (5 new RP-D3 tests replace the step-1 grouped test; manifest 876); negative controls NC-51 … NC-56 all CAUGHT, unmutated 8/8. `104` §13. |
| 2026-12-17 | application (report paging, step 3) | Product-owner approval of `104` step 3 (RP-D4, "Start step 3"). The measurement that option (b) required came first (`evidence/report-paging/export-cost-result.txt`, one CPU, against 1 GiB production instances). Word at 10,000 rows adds 1.7–4.1 GB, so the export cap is **not** raised; the cap per format is a new open decision, RP-D4b (`104` §14.1). Implemented, with today's caps: an export that leaves rows out carries a localized marker line (Excel row 4, the PDF and Word header) and `X-Report-Truncated: <returned>/<total>`; a complete export carries neither. Caps, run, preview, the safe runtime and the UI unchanged; no schema, migration, index or stored-report change. The measurement also shows two existing risks, not changed: Word at 1,000 × 25 already adds 409 MB, and the safe runtime's 10,000-row export cap would exhaust an instance on Word if its flag were enabled. Security tests `74-doc104-report-paging` now 10 (2 new RP-D4 tests; manifest 878); negative controls NC-51 … NC-60 all CAUGHT, unmutated 10/10. `104` §14. |
| 2026-12-17 | application (report paging, RP-D4b) | Product-owner decision on the export cap per format (`104` §14.1 option (b′), "Excel PDF 10000"). Each export holds at most the cap of its format: Excel and PDF 10,000 rows, Word 1,000, in both the legacy engine and the safe runtime (a Word export there drops from 10,000 to 1,000). Run and preview keep 1,000 and 50; the cap is set only by the server. The new test found that row 10000 wrapped in the PDF's fixed 24 pt row-number column; the column now widens only when the highest row number needs it. Truncation marker and `X-Report-Truncated` unchanged, now showing the format's cap. No schema, migration, index or stored-report change. `D104-RPD4-EXPORT-TRUNCATED-01` reworked for 10,003 rows (manifest 878); negative controls NC-51 … NC-64 all CAUGHT (NC-63 after its first mutation, a single clamp default, was not caught because run clamps twice; replaced by the run-cap mutation), unmutated 10/10. Static check `reports-phase-a:check` updated for the new clamp call and now also asserts both defaults are the run cap. `104` §15. |
| 2026-12-17 | application (report paging, step 4) | Product-owner approval of `104` step 4 ("Start step 4": RP-D5, RP-D6 (a), RP-D7 (a)), the tenant-safe runtime behind `TENANT_SAFE_REPORTS_ENABLED` (off by default and in production; nothing user-visible changes). The composer orders by the saved sort keys (they were dropped), else the source default, else `createdAt DESC`, and ends every statement with the row key; the count returns `n` and `primaryTotal`. A grouped or aggregate-only report is refused with `400 REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED` before any SQL (it came back ungrouped; localized in six catalogs). The unwired `TenantSafeReportsService` now builds its statement with the same composer. Legacy engine, tenant terms, caps, registry unchanged; no schema, migration, index or stored-report change. New security tests `75-doc104-safe-runtime-paging` (7, in-process against the fixture because the suite's server refuses the flag; manifest 885); negative controls NC-65 … NC-71 all CAUGHT as assertion failures, unmutated 7/7, authoritative `dist` unchanged. New finding RP-8: the safe adapter cannot read a stored report filter (every saved report with a filter fails with a 500 when the flag is on), so the flag must stay off; decision RP-D9 open. `104` §16. |
| 2026-12-17 | application (report paging, RP-D9) | Product-owner approval of `104` RP-D9 (a) ("Fix safe filters"), fixing finding RP-8: the tenant-safe runtime (flag `TENANT_SAFE_REPORTS_ENABLED`, off by default and in production; nothing user-visible changes) now reads stored report filters the way the legacy engine does. New `safe-report-filters.ts` maps `fieldName` and the operators `eq` … `lte`, `like` (`ILIKE '%v%'`), `in` (comma list), `between` (`value`, `value2`), `is_null`, `is_not_null`, with values cast by `valueType`. A filter it cannot apply refuses the report before any SQL with a localized 400 (`REPORT.FILTER_FIELD_UNKNOWN`, `FILTER_OPERATOR_UNSUPPORTED`, `FILTER_VALUE_INVALID`; six catalogs) instead of a 500, and is never dropped. Where the legacy engine skips such a filter silently, the safe runtime refuses (listed in `104` §17.2). Legacy engine, composer, tenant terms, registry, caps unchanged; no schema, migration, index or stored-report change. Test file `75` now 9 tests (two new, step 4 tests now use the stored format; each RP-D9 filter case is compared with the legacy engine's rows; manifest 887); negative controls NC-72 … NC-77 all CAUGHT as assertion failures, unmutated 9/9, authoritative `dist` unchanged. RP-D8 open; the flag stays off until a parity review of both engines. `104` §17. |
| 2026-12-17 | application (report paging, RP-D8) | Product-owner approval of `104` RP-D8 ("Start RP-D8"), as proposed in §5.8. Both report engines (legacy and tenant-safe) now run every statement of a report page (the count, the rows, and for `attendance` the doc 100 F-4 orphan summary) in one `REPEATABLE READ, READ ONLY` transaction (new `report-snapshot.ts`, `inReportSnapshot`), so `total`, `primaryTotal` and the rows, and an export's truncation marker, agree even when another request writes between them. The transaction waits for a connection as long as the pool does (`PG_POOL_CONNECT_MS`) and has a 300 s limit (Node's default request timeout; Prisma's 5 s default is not used). SQL text, parameters, tenant terms, caps and flags unchanged; no schema, migration, index, role or setting change. New test file `76-doc104-report-snapshot` (2 tests: both engines run in one snapshot, as PostgreSQL itself reports; a committed insert, soft delete or new group between the count and the rows changes neither; manifest 889); test 75 now records statements inside transactions through the shared `lib/report-recording.mjs`. Negative controls NC-78 … NC-82 all CAUGHT as assertion failures (NC-82, no transaction, reproduces `total` 6 against 7 rows), unmutated 2/2, authoritative `dist` unchanged. Every decision of `104` §10 is now decided; the safe runtime's flag stays off until a parity review. `104` §18. |
| 2026-12-17 | docs and tests only (report engine parity review) | On request ("Start parity review", `104` §17.5): `105` compares the tenant-safe runtime with the legacy report engine before `TENANT_SAFE_REPORTS_ENABLED` is enabled anywhere. Static registry comparison (`evidence/report-parity/registry-diff.cjs`, 25 sources, 24 READY) and a behavioural differential, new test 77 (`77-doc105-engine-parity.test.mjs`): one security test (every READY source runs in both engines; no tenant-B row; NC-83 CAUGHT) and eight decision probes (OBSERVED). Findings: PR-01 the safe `agencies` source shows soft-deleted agencies; PR-02 rows with a NULL stored `tenantId` are hidden by the safe runtime (legacy attributes them to the owner's tenant; under DB-02/DB-05 they stay NULL); PR-03 the safe agency restriction differs from both legacy reports and the list pages; PR-04 an unknown stored column is a 500 (`agencies.contactPerson`); PR-05 headings ignore the report's `displayName`; PR-06 … PR-08 types, one default sort, builder metadata. Decisions requested in `105` §5; production counts listed in §6 need separate authorization. No engine behaviour, schema, migration or stored report changed; manifest 898. |
| 2026-12-17 | application (report engine parity, PR-01/PR-04/PR-05) | Product-owner approval of `105` PR-01, PR-04 and PR-05, option (a) each ("Fix PR-01 PR-04 PR-05"). Tenant-safe runtime only (flag `TENANT_SAFE_REPORTS_ENABLED` off by default and in production; nothing user-visible changes): the `agencies` source excludes soft-deleted agencies (PR-01) and gains `contactPerson` (PR-04); a stored column the source does not know is refused with 400 `REPORT.COLUMN_UNKNOWN` (six catalogs) instead of a 500 (PR-04); column headings are the stored `displayName` when non-blank, else the registry label, on screen and in every export (PR-05). Test 77: the three probes became security tests (4 PASS, 5 OBSERVED; manifest 898). NC-84 … NC-87 CAUGHT, NC-83 rerun CAUGHT. Legacy engine, schema, migrations and stored reports unchanged. PR-02, PR-03, PR-06 … PR-08 open; `105` §8. |
| 2026-12-18 | application (report engine parity, PR-02) | Product-owner approval of `105` PR-02, option (a) ("Fix PR-02 only"). Tenant-safe runtime only (flag `TENANT_SAFE_REPORTS_ENABLED` off by default and in production; nothing user-visible changes): a row whose stored `tenantId` is NULL counts for its owner's tenant, primary and joined, with the legacy engine's `TENANT_EXPR` rule (`where-builder.ts` `attributedTenantSql`, `join-builder.ts` attribution, `compose-sql.ts`, the adapter's `ownerTenantTerm`). Never wider than legacy: owner in another tenant or missing is excluded by the builder's own term, and the REV-045 consistency terms stay as a second guard. `TenantSafeReportsService` stays stamp-only. Test 77: two probes became security tests and two never-wider tests were added (8 PASS, 3 OBSERVED; every source total equal; manifest 900); `saas:validate` +6 checks. NC-88 … NC-92 CAUGHT, NC-83 … NC-87 rerun CAUGHT. No row written; legacy engine, schema, migrations and stored reports unchanged. PR-03, PR-06 … PR-08 open; `105` §9. |
| 2026-12-18 | application (report engine parity, PR-03) | Product-owner decision on `105` PR-03: option (a), list parity ("Implement PR-03 (a)"). Tenant-safe runtime only (flag `TENANT_SAFE_REPORTS_ENABLED` off; nothing user-visible changes). A report's agency restriction now mirrors the list page for the same user: employees own agency plus `canView` grants; applicants own agency; agencies tenant-wide for tenant-level roles, own agency for Agency Manager / Agency User (none without an agency); vehicles unrestricted; platform users and users without an agency unrestricted. Decided from the authenticated caller (`report-agency-scope.ts`; `ReportCaller.role` passed by preview, run and export), no longer from the optional `UserContext`; `where-builder.ts` `agencyScope`. Fails closed: a caller without a role is agency-bound on `agencies`; an unknown future agency-scoped source is own-agency. Test 77: the two probes became security tests, one of them comparing the report with the four list endpoints over HTTP (12 pairs equal); 10 PASS, 1 OBSERVED; manifest 900; `saas:validate` +5. NC-93 … NC-100 added. Legacy engine, schema, migrations and stored reports unchanged. PR-06 … PR-08 open; `105` §10. |
| 2026-12-18 | application (report engine parity, PR-06/PR-07; PR-08 recorded) | Product-owner decisions on `105`: "Approve PR-06 option (a)", "Approve PR-07 option (a)", "PR-08: Record only, no implementation". Tenant-safe runtime only (flag `TENANT_SAFE_REPORTS_ENABLED` off; nothing user-visible changes). PR-06: a safe report's response metadata `columns[].type` is the legacy registry's type (`report-column-type.ts`; an id `string`, an amount `number`); the safe registry keeps `uuid`/`decimal` internally, and values, decimal precision and calculations are unchanged. PR-07: `employees_documents` no longer has a safe-only default sort; without sort keys it falls back to the legacy order (`createdAt DESC`, then the row key), and explicit sort keys are applied as before. PR-08: no code change; condition recorded (align builder metadata before the builder ever reads the safe registry). Test 77: the last probe became a test, plus decimal-precision, export-compatibility (Excel, PDF and Word byte-identical in both engines) and default-order tests; 14 PASS, 0 OBSERVED; manifest 903; `saas:validate` +3. NC-101 … NC-105 added, all caught (NC-103 corrected after its first selector proved an equivalent mutant). Observation, not changed: exports print an amount as the `Decimal`'s JSON text (`"0.1"` for 0.10) in both engines (`105` §11.5). Legacy engine, schema, migrations and stored reports unchanged; `105` §11. |
| 2026-12-18 | application (financial export formatting, Phase 1) | Product-owner approval: "I approve Phase 1 ONLY — Financial Amount Export Formatting Fix" (reference `105` §11.5). An independent improvement of the export layer, affecting both report engines: Excel, PDF and Word exports wrote an amount as the `Decimal`'s JSON text (`"0.1"` for 0.10: quotes, no trailing zeros, text cells). New `report-money-format.ts`: the inventory of money columns (finance ×3 and job-ad salaries ×2, `Decimal(10,2)`; maintenance costs ×3, `Float`), checked against both registries and `schema.prisma`; classification from the report's source and stored columns (COUNT of an amount is a counter); exact formatting via `Prisma.Decimal.isDecimal` and `toFixed` (never rounds). Excel: native numbers with `0.00`, NULL an empty cell, exact text when a number cannot hold the value (more than 15 significant digits). PDF: exact text, right-aligned, shrink-to-fit instead of an ellipsis. Word: exact text, right-aligned, kept on one line. Every other cell is unchanged. Test 78 (10 tests) and an updated test 77 export test; `saas:validate` +10 (41); NC-106 … NC-120. Results: tests 77/78 24/24 and the regression files (28, 52, 60, 73–78) 104/104 PASS; NC-106 … NC-120 15/15 CAUGHT (NC-115 needed a stronger stored-value check, see `105` §12.9). Local release gate (all 16 steps passed): tsc and build (backend and frontend); static checks 28/28, including API-error localization 183/183; mutation-body guard OK; self-tests; Profile A 900 executed (897 PASS, 3 OBSERVED, 0 FAIL); Profile B 98/98; legacy harnesses; migrations; browser in 7 phases with 0 failures; backup/restore; private storage; dependency audit OK (25 of 25 documented residuals still reported, no undocumented advisory). Manifest: 913 tests. Synthetic before/after samples, renders and a spreadsheet recalculation are in `evidence/financial-export/`. No database, schema, migration, stored value or stored report changed; flag off. `105` §12. |
| 2026-12-18 | application (financial export formatting, Phase 1): acceptance | **Phase 1: COMPLETED, VERIFIED AND APPROVED** by the Product Owner on 2026-12-18, as delivered at commit `f132e0e` ("Approve Phase 1"; final acceptance recorded on instruction). CI: push run 50331531090 and pull_request run 50331545240 succeeded on `f132e0e`. This record is documentation only. No code, database, schema, migration or stored data changed. `TENANT_SAFE_REPORTS_ENABLED` stays off, and PR #1 stays open, draft and unmerged. The acceptance does not authorize Phase 2. The Product Owner will conduct the restored-database compatibility review independently. `105` §12.11. |
| 2026-12-19 | docs and tests only (Phase 2A: synthetic report compatibility and historical data preservation) | Authorized "Phase 2A — Synthetic Report Compatibility and Historical Data Preservation Testing ONLY". `106`. A synthetic fixture (`lib/phase2a-fixture.mjs`) reproduces the aggregate inventory of 2026-12-13 exactly (ownership categories of 10 tables, document and finance conflicts, six stored-report patterns, 167 orphan references); new test 79 (34 tests) compares the historical engine of `1a0280f` (loaded from Git, `lib/historical-engine.mjs`), the default engine with the flag OFF and the tenant-safe runtime called directly. Results: 31 PASS, 3 OBSERVED (decision probes), 0 FAIL. The platform creator of the stored finance report gets 68 with the flag OFF (as historically); tenant users get 52; the safe runtime returns 52 for every caller of the report tenant, platform included (PHASE2A-PD-1); no cross-tenant row reached a tenant-scoped caller; amounts and Phase 1 formats unchanged; the 152 orphan attendance records preserved and reported separately; schema metadata and full-row hashes of 27 tables equal before and after. Negative controls NC-121 … NC-138: 18/18 CAUGHT. Regression of files 28, 52, 60, 73 … 79: 135 PASS, 3 OBSERVED; tsc, `saas:validate`, static checks 28/28, mutation-body guard OK. Decisions requested: PHASE2A-PD-1, PD-2, PD-4 (`08` §5). No application, schema, migration, configuration or flag change; no database other than disposable synthetic instances; `TENANT_SAFE_REPORTS_ENABLED` stays off; PR #1 stays open, draft and unmerged; Phase 2B not started. |
| 2026-12-19 | application (Phase 2B: report access decisions and independent platform financial review) | Authorized "TempWorks Phase 2B — Report access and independent platform financial review" (product-owner approval 2026-12-19 of PHASE2A-PD-1 = A plus independent financial review, PD-2 = B, PD-4 = B; PD-3 withdrawn). `107`. **PD-1:** the tenant-safe engine always uses the selected authorized tenant, platform callers included; its fallback to the default engine without tenant context is removed (400 `REPORT.TENANT_CONTEXT_REQUIRED`). New read-only `GET /platform/financial-review` and page `/dashboard/platform/financial-review` (OPERATOR/SUPER + effective `finance:read`, SUPPORT excluded: documented assumption). It covers every non-deleted financial record, showing stored and derived tenant and the classes MATCHING / INFERRED / CONFLICT / UNRESOLVED, exact per-currency totals over the whole filtered set with conflicts separate, one snapshot, server paging, a tenant filter (stored OR derived), six locales and AR RTL. Every review read and every unscoped platform finance preview/run/export is audited through the existing `platform_audit_logs` before release and fails closed (503 `FINANCE.PLATFORM_AUDIT_UNAVAILABLE`). **PD-2:** share visibility fenced to the selected tenant in the query; no tenant → no share branch; platform tenant override validated; all share rows kept. **PD-4:** the default engine applies the PR-03(a) agency scope (partner-agency HR: 6 in both engines; 49 historical). The legacy unscoped platform path (68, flag OFF) stays, audited; its replacement is the open decision PHASE2B-CUTOVER. Results (synthetic fixtures only): default platform creator 68, tenant users 52 / 2, safe engine 52 / 2 with missing context refused, review 68 synthetic active records with exactly 14 CONFLICT, conflicts-only exactly those 14. New test 80 (14) and test 79 (34, the 3 probes now binding): all PASS. Negative controls NC-121 … NC-156: 36/36 CAUGHT. Browser `--phases=2b`: 12/12. Release gate PG 18.3: all 16 steps exit 0 (Profile A 945 PASS + 3 pre-existing OBSERVED, Profile B 98, browser 122). PG 16.15: all 16 steps exit 0, same counts (a first PG16 attempt failed at step 11 because of the harness isolation, not a defect, and was re-run in full). No schema, migration, database object, stored permission, configuration or flag change; `TENANT_SAFE_REPORTS_ENABLED` stays OFF; PR #1 stays draft and unmerged; nothing deployed; no later phase started. |

### 2026-12-19 · Phase 2C development checkpoint

[108 — report compatibility and cutover readiness](108-PHASE-2C-REPORT-COMPATIBILITY-AND-CUTOVER-READINESS.md) records the inactive grouped composer, exact monetary checks, review denial handling, isolated verification and scale findings. Operational HOLD. The existing authenticated default route remains unchanged. See [evidence](evidence/phase-2c/) for the measured scope and open checks. No migration, activation, merge or release.

### 2026-12-19 · Phase 2C financial review and regression verification

[109](109-PHASE-2C-FINANCIAL-REVIEW-VERIFICATION.md) records the shared financial review query. All 33 paired service responses matched. At 100,000 fictional records the first-page median was 425 ms across 20 paired samples. Both PostgreSQL versions passed the 953-case Profile A with three existing observations and 98/98 Profile B. All 47 distinct server controls and the separate delayed-response browser control detected the intended regression. [Evidence](evidence/phase-2c-r2/). Operational HOLD. No switch, database changes, merge or deployment.

### 2026-12-19 · Phase 2C engineering acceptance and BD-14 follow-up

Phase 2C accepted at `fb13d62` for engineering purposes. [110](110-DEPENDENCY-MAINTENANCE.md) records removal of the high-severity findings from both backend audits, the manual Multer item and the remaining eight distinct moderate advisories. Five apply to runtime. Incompatible upgrades, risk acceptance and operations remain on hold.

### 2026-12-20 · BD-14 major dependency upgrade

[111](111-NEST11-DEPENDENCY-VERIFICATION.md) records the Nest 11 and Express 5 compatibility work, the explicit in-memory upload fix, ExcelJS checks and zero findings in both runtime and full npm audits of both workspaces. [Evidence](evidence/bd14-2026-12-20.json). Operational HOLD continues.

### 2026-12-20 · Verification of review findings REV-01 … REV-07

[112](112-VERIFICATION-REV-01-07.md) adds tests and documentation only, for REV-02, REV-04, REV-05, REV-06 and REV-07. REV-01 evidence is recorded in the verification report, not in the repository. REV-03 and the policy decisions (js-yaml override, error-code rename, request cancellation) stay open. No application, configuration, dependency, lock file, schema, migration or CI change. `TENANT_SAFE_REPORTS_ENABLED` stays off. Operational HOLD continues.

### 2026-12-30 · Staff access and password recovery

[121](121-STAFF-ACCESS-RECOVERY.md) records the policy (SP-1 … SP-4), six reproduced defects (H-1 … H-6) with failing-first tests and minimal fixes on `claude/kind-sagan-eq13k0` over PR 49: a restricted session for expired passwords, recovery with any active membership, checked and recorded provider acceptance, mail logs without personal data, a recovery answer that does not wait for the provider, and reset mail in the account language. No schema or data change. Not merged, not deployed.
