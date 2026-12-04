# PROGRESS — TempWorks Software 2 Improvements

| Item | Value |
|---|---|
| Baseline | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Branch | `claude/tempworks-software2-improvements` |
| Current phase | **Phase 0 complete; awaiting independent review and product-owner authorization for Phase 1** |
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
| 0 | Repository audit and requirements validation | **Done (documentation only)** | Phase 0 docs commit (this branch) | Draft PR to `main` | Not reviewed | Pending |
| 1 | Security and tenant isolation | Not started (not authorized) | — | — | — | Pending |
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
| TW-024 | Workflow Tenant Scope | `CONFIRMED_BUG` | 1 | BD-01, BD-06 | Not started | — | — | Not reviewed | Pending |
| TW-025 | Document Tenant Scope | `CONFIRMED_BUG` | 1 | BD-01…BD-05, BD-08…BD-11 | Not started | — | — | Not reviewed | Pending |
| TW-026 | Bulk Non-Attendance Transactions | `BUSINESS_CLARIFICATION_REQUIRED` | 6 (bugs in 2 / security gating in 1) | BD-39…BD-42 | Not started | — | — | Not reviewed | Pending |

## 3. Security register tracker (from `04` §4)

| ID | Severity | Target phase | Status | Commits | Test evidence | Review |
|---|---|---|---|---|---|---|
| SEC-01 | Critical (cond.) | 1 | Open | — | — | Not reviewed |
| SEC-02 | Critical | 1 | Open | — | — | Not reviewed |
| SEC-03 | High | 1 | Open | — | — | Not reviewed |
| SEC-04 | High | 1 | Open | — | — | Not reviewed |
| SEC-05 | High | 1 | Open | — | — | Not reviewed |
| SEC-06 | High | 1 | Open | — | — | Not reviewed |
| SEC-07 | High | 1 | Open | — | — | Not reviewed |
| SEC-08 | High (cond.) | 1 | Open | — | — | Not reviewed |
| SEC-09 | High | 1 | Open | — | — | Not reviewed |
| SEC-10 | High | 1 | Open | — | — | Not reviewed |
| SEC-11 | High (business) | 1 (after BD-01) | Open | — | — | Not reviewed |
| SEC-12 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-13 | Medium | 1 + data | Open | — | — | Not reviewed |
| SEC-14 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-15 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-16 | Medium | 3 (design) / 1 (partial) | Open | — | — | Not reviewed |
| SEC-17 | Medium | 1 (after BD-07) | Open | — | — | Not reviewed |
| SEC-18 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-19 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-20 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-21 | Medium | 1 (mutation routes) | Open | — | — | Not reviewed |
| SEC-22 | Medium | 1 | Open | — | — | Not reviewed |
| SEC-23 | Low (cond.) | 1 | Open | — | — | Not reviewed |
| SEC-24 | Low | 1 / 3 | Open | — | — | Not reviewed |
| SEC-25 | Low | 1 | Open | — | — | Not reviewed |
| SEC-26 | Info | Backlog | Open | — | — | Not reviewed |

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

## 5. Change log

| Date | Commit | Description |
|---|---|---|
| 2026-12-04 | (Phase 0 commit) | Phase 0 documentation set `docs/software2-improvements/` (00–08, PROGRESS) |
