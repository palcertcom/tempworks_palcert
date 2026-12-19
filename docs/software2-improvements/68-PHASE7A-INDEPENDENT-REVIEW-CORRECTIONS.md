# 68 — Phase 7A: Independent Review Corrections

**Phase:** 7A — Authorized Engineering Release Readiness (CONDITIONAL GO, engineering only; authorization date 2026-12-05).
**Reviewed HEAD:** `eff19b76f5dda1fd0c8c848ea4472ed3f60d5dfa`. **Original baseline:** `63527e88f8b4b93c02cddeb78912b69be2028526`.
**Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged).

This document answers every finding of the independent review. It also records the defects Phase 7A found in its own work, because the gates exposed them and they are listed rather than hidden.

The approvals are recorded in `77`. Results are in `72`; the gate states in `76`.

## 1. Findings confirmed by the review

| Id | Finding | Correction | Evidence | Status |
|---|---|---|---|---|
| RR-01 | The DR restore upload wrote every object `public-read`, so a recovery exposed confidential documents and personal images. | The ACL is derived from the application's storage policy and verified after each write; backups are private; archive extraction is safe; a 10-check local drill was added. | `70`; `secure-restore-drill.json` 10/10; the control detects the pre-fix behaviour | VERIFIED_LOCALLY |
| L-1 | The application changed the schema at start-up (211 statements, including one destructive DELETE); the entrypoint ran `prisma migrate deploy`. | No DDL at start-up. A read-only readiness check refuses to start on any schema that is not exactly this release's; no bypass flag. | `69` §2.5; container test 40/40 | VERIFIED_LOCALLY |
| L-2 | No controlled release migration tool. | `release-migrate` (install / upgrade / verify / status): advisory lock, approved manifest, checksums, refusals, evidence. | `69` §2.4; validation 50/50 | VERIFIED_LOCALLY |
| MIG-01 | No supported fresh-install or upgrade path. | Original-import baseline B0, the start-up DDL consolidated into one release migration, an ordered manifest; applied migrations untouched. | `69`; migration paths 50/50; legacy harnesses 22/22 on the release-installed schema | VERIFIED_LOCALLY (local); production history unknown → Phase 7B |
| REV-072 | Payroll locks were not checked on every employee financial write (status change, deletion, restore, deductions; old vs new month; missing or invalid dates treated as "no lock"). | One transaction per write, a single lock order, the old and the new month checked, dates required and validated. | `71` §3; `tests/60` | VERIFIED_LOCALLY |
| REV-073 | Deductions were not atomic and used floating point. | Row lock, exact `numeric(10,2)` arithmetic, audit entry in the transaction, notification after commit. | `71` §3 | VERIFIED_LOCALLY |
| REV-074 | Bulk finance accepted the System Admin role name in place of `finance:bulk-create`. | The permission is required explicitly for every actor; it is never granted automatically (P7-FINANCE-PERMISSION). | `71` §3; browser P7ABR-04 | VERIFIED_LOCALLY |
| REV-075 | The bulk preview could not be verified by the server (replay, swapped request, stale facts). | HMAC-signed `p2` token under a separate secret, bound to actor, tenant, session, membership, request and facts; stale or changed requests are refused. | `71` §3 | VERIFIED_LOCALLY |
| REV-076 | Expiry reminders were not revalidated at delivery against the current interval configuration and document type. | Delivery-time revalidation; an interval removed between scan and delivery is cancelled as `CONFIG_CHANGED`. | `56` Phase 7A section; `tests/61` | VERIFIED_LOCALLY |
| REV-077 | The confirming actor was not revalidated inside the financial transaction. | Membership, role and permission are re-read on the transaction's own connection (`AUTH.CAPABILITY_REVOKED`). | `71` §3 | VERIFIED_LOCALLY |
| BD-07 | The role OR permission semantics, and the System Admin bypass. | Role AND permission; revocation takes effect; no name bypass. | `71` §2.1 | VERIFIED_LOCALLY (default-role grant gaps pending) |
| BD-08 | Company-data notifications reached platform identities without membership. | Membership plus permission per company; platform events check the recipient's own permissions. | `71` §2.3 | VERIFIED_LOCALLY |
| BD-45 | Tenantless non-platform principals reached tenant functionality. | Fail closed with `TENANT.ASSOCIATION_REQUIRED`; a read-only inventory of legacy unlinked accounts and agencies. | `71` §2.2 | VERIFIED_LOCALLY (production report → 7B) |
| BD-14 | Vulnerable dependencies. | Minimal same-major fixes, overrides, removal of the unused `nodemailer`; residuals documented and gated. | `71` §1 | PARTIALLY_REMEDIATED (residuals need major-upgrade approval) |
| E1 | Eight inherited static checks failed. | The code was fixed where an invariant was really violated; assertions were retargeted only where the source moved, with the invariant kept. | `72` §2 | VERIFIED_LOCALLY (26/26 scripts) |
| E2 | Frontend TypeScript errors (no full type check). | A full-project type check: 155 errors → 0, with no suppressions. Six behaviour bugs were found and fixed. | `72` §2 | VERIFIED_LOCALLY |
| E3 | 47 unvalidated mutation bodies were allow-listed without review. | Each was reassessed and validated before any write. Three global settings now require a platform operator. The guard requires a reviewed entry with manifest tests. | `72` §3 | VERIFIED_LOCALLY |
| E4 | The runner could report an incomplete execution as a full pass (skipped, todo or cancelled tests; a missing summary; a failed cleanup; evidence of failed runs deleted). | Each of those now fails the run; failed-run evidence is kept in the history. | `72` §4 | VERIFIED_LOCALLY |
| E5 | Negative controls edited the authoritative build in place. | Disposable copies; artifact hashes recorded; disposal after success, failure, timeout and interruption. | `72` §5 | VERIFIED_LOCALLY |
| NC-07 | The control was "caught" only through an unexplained HTTP 500 from a CHECK constraint (infrastructure evidence). | A dedicated database-invariant test; the application translates the rejection into 409 `CONTRACT.TERMINATION_DOCUMENT_CONFLICT`; the control requires that controlled response. | `72` §5 | VERIFIED_LOCALLY |
| E6 | No re-executable CI gate. | `backend/scripts/ci/release-gate.sh` (16 steps) and `.github/workflows/release-gate.yml`. | `72` §8 | IMPLEMENTED (GitHub Actions execution: see `72` §8) |

## 2. Defects Phase 7A found in its own work (corrected)

| # | Found by | Defect | Correction | Commit |
|---|---|---|---|---|
| S1 | first full negative-control run on disposable copies | Ten test files loaded the compiled application in-process from a hard-coded `backend/dist`. Under a control the server ran the mutated copy, but those tests ran the untouched build. NC-08, NC-09 and NC-10 were reported NOT_CAUGHT without the mutation ever being executed. | `DIST_DIR` / `SECFIX_DIST_DIR` (accepted only for a disposable copy); the runner passes the copy to the tests; a self-test forbids hard-coded `dist` paths. Re-probe: NC-08/09/10 CAUGHT on assertions. The interrupted run is kept as failed-run evidence. | `e2661b0` |
| S2 | E6 legacy harness step on the release-installed schema | The synthetic seed upserted employees by e-mail. That needs the global unique index which `saas_phase34` intentionally dropped, so every supported install failed with `42P10`. Earlier phases installed with `db push` and never saw it. | Look the row up by (tenant, e-mail). The Prisma model drift is recorded (`69` §4.1). | `6fe3a5c` |
| S3 | legacy harness `phase263-workflow-config-isolation` case 19 | The Phase 7A E3 body checks in `updateWorkflow` came before the workflow scope lookup. | The read-only scope lookup runs first, and the type checks still precede every write. Harness 22/22. | `6fe3a5c` |
| S4 | the Phase 6 browser suite under P7-FINANCE-PERMISSION (first run 16/17: P6BR-17 found no bulk button) | P6BR-10..13 and P6BR-17 ran bulk finance as the tenant System Admin, which relied on the removed implicit grant. | An explicit, temporary grant to the role for those checks (revoked after them and at the end); P6BR-14 keeps proving that without the grant the action is absent. | `0610e4c` (`72` §7) |
| S5 | first suite run after E3 (`suite-e3a`) | Two new E3 tests used principals that lacked the permission (HR without `applicants:delete`) or an explicit agency edit grant. | Corrected principals and an explicit synthetic grant; positive controls kept. | `9e276f5` |
| S6 | the first Phase 7A browser run | P7ABR-04 queried a non-existent column (`financial_records."employeeId"`). | Query by `entityType` / `entityId`. | `0610e4c` |
| S7 | E4 | The five LIVE database-safety checks were declared "skipped" in the pure self-test set, which the new rule rightly rejects. | They are declared only in LIVE mode, and the live step requires all of them to pass. | `b63ee81` |

## 3. Infrastructure incidents (not counted as results)

- **NC-03B, accidental run.** A full negative-control run was started by mistake (a module import executes the runner). It was stopped with SIGKILL; its fixture build had already ended with "exit null". The runner classified it as `INVALID_RUN`, never as a catch. The leftover copy was removed by the next run's start-up. A rerun gave CAUGHT.
- **SIGKILL limitation.** An uncatchable SIGKILL cannot dispose a copy at once. The next run removes leftovers before it starts, and the authoritative build is never touched either way: verified by tree hash.

## 4. What this document does not claim

No production system, database, bucket or configuration was inspected or changed. Every VERIFIED_LOCALLY above is local, synthetic evidence. Operational gates remain OPERATIONALLY_PENDING (`76`).
