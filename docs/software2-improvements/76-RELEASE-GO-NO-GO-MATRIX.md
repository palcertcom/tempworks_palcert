# 76 — Release Go / No-Go Matrix and Release-Blocker Register (Phase 7A)


> **DRAFT — final results pending.** The final security-suite, restore-drill, negative-control, browser (phases 3 – 5) and GitHub Actions runs were still executing when this version was committed. Empty result cells are filled in by the next commit; nothing here is a result yet.
**Date:** 2026-12-06. **Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged).
**Status vocabulary:** PASS_LOCALLY, FAIL, BLOCKED, NOT_EXECUTED, OPERATIONALLY_PENDING.

A local test never closes an operational gate. Nothing below is a production GO decision. The highest outcome Phase 7A can report is **ENGINEERING_READY_FOR_PHASE_7B**.

## 1. Phase 7A outcome

<!-- OUTCOME -->

## 2. Engineering gates (targeted by Phase 7A)

| Gate | Required condition | Status | Evidence | Remaining blocker | Required authorization | Responsible role |
|---|---|---|---|---|---|---|
| G-E-01 RR-01 | A restore never exposes confidential objects; ACL from the storage policy, verified per object; private backups; safe extraction | <!-- G-E-01 --> | `70`; drill C1 – C10 (gate step 13) | Real provider / CDN behaviour → G-O-11, G-O-12 | — | Engineering |
| G-E-02 L-1 | No DDL at start-up; a mismatched schema refuses to start; no bypass | PASS_LOCALLY | `69` §2.5; container test 40 / 40 | — | — | Engineering |
| G-E-03 L-2 | Controlled release migration tool (lock, manifest, checksums, refusals, evidence) | PASS_LOCALLY | `69` §2.4; migration paths 50 / 50 | Production use → G-O-04 | Phase 7C / release | Engineering |
| G-E-04 MIG-01 | Supported fresh install and upgrade path; applied migrations untouched; history not falsified | PASS_LOCALLY | `69`; schema-only install; legacy harnesses 22 / 22 on the release-installed schema | Production history unknown → G-O-03 | Phase 7B | Engineering |
| G-E-05 REV-072 – REV-077 | Locks on every financial write; exact atomic deductions; explicit bulk permission; bound preview; delivery revalidation; actor revalidation | PASS_LOCALLY | `71` §3, `56` §11; tests 60, 61 | — | — | Engineering |
| G-E-06 BD-07 | Role AND permission; revocation effective; no System Admin bypass | PASS_LOCALLY | `71` §2.1; tests 60, 08 | Default-role grant gaps (decision D-02) | Business decision | Product owner |
| G-E-07 BD-08 | Company-data notifications only to permitted members | PASS_LOCALLY | `71` §2.3; test 61 | — | — | Engineering |
| G-E-08 BD-45 | Tenantless non-platform principals refused; read-only legacy report | PASS_LOCALLY | `71` §2.2; test 60 | Production report → G-O-06 | Phase 7B | Engineering |
| G-E-09 P7-FINANCE-PERMISSION | `finance:bulk-create` explicit for every actor; never granted automatically | PASS_LOCALLY | REV-074; test 60; P6BR-14, P7ABR-04 | Production grants → G-O-09 | Separate approval | Product owner |
| G-E-10 Dependencies | No reachable unresolved high / critical advisory | PASS_LOCALLY | `71` §1; gate step 15 | Residual majors (D-04): open, not reachable | Major-upgrade approval | Product owner |
| G-E-11 Static checks | All check scripts pass, none weakened | PASS_LOCALLY (27 / 27) | gate step 6 | — | — | Engineering |
| G-E-12 Type checks and builds | Backend and full frontend tsc 0 errors; builds OK | <!-- G-E-12 --> | gate steps 2 – 5 | — | — | Engineering |
| G-E-13 Mutation bodies | Every unvalidated body reviewed and tested | PASS_LOCALLY | gate step 7; test 62 | — | — | Engineering |
| G-E-14 Runner integrity | Incomplete executions fail; self-tests pass | <!-- G-E-14 --> | gate step 8 | — | — | Engineering |
| G-E-15 Full security suite | Every declared test executed; zero unexpected failures; zero silent skips; only approved OBSERVED results | <!-- G-E-15 --> | gate step 9; `72` §1 | — | — | Engineering |
| G-E-16 Negative controls | Every control caught with assertion evidence on a disposable copy; artifact unchanged; final unmutated run green | <!-- G-E-16 --> | `72` §5 | — | — | Engineering |
| G-E-17 Legacy harnesses | 22 / 22 on the release-installed schema | PASS_LOCALLY | `72` §6 | — | — | Engineering |
| G-E-18 Migration validation | Canonical schema tests; schema-only install / verify; refusals | PASS_LOCALLY | gate step 11; `72` §8 | — | — | Engineering |
| G-E-19 Browser acceptance | Every suite exits 0, ≥ 1 PASS, no FAIL | <!-- G-E-19 --> | gate step 12; `72` §7 | — | — | Engineering |
| G-E-20 Private storage | Structural invariants (5) and locator self-test | PASS_LOCALLY | gate step 14 | Real provider → G-O-11 | Phase 7B / 7C | Engineering |
| G-E-21 CI | A re-executable gate; check runs on GitHub | <!-- G-E-21 --> | `.github/workflows/release-gate.yml`; `72` §10 | <!-- G-E-21-B --> | — | Engineering / repository owner |

## 3. Operational gates (outside Phase 7A)

None of these can be passed by a local test.

| Gate | Required condition | Status | Evidence / tool | Remaining blocker | Required authorization | Responsible role |
|---|---|---|---|---|---|---|
| G-O-01 Deployed revision | The production revision and image are known | OPERATIONALLY_PENDING | `74` item 1 | Not inspected | Phase 7B | Operations |
| G-O-02 BD-02 | The production authentication configuration has been verified | OPERATIONALLY_PENDING | `74` item 8 | Decision + verification | Phase 7B + decision | Operations / product owner |
| G-O-03 Migration history | Production migration history, failed migrations and checksums established | OPERATIONALLY_PENDING | `74` items 3 – 6 | Not inspected | Phase 7B | Database operator |
| G-O-04 Production migrations | Preflights, then the release migration through `release-migrate upgrade` | OPERATIONALLY_PENDING | `69` §6 | G-O-03, G-O-15 | Release authorization | Database operator |
| G-O-05 BD-09 | Historical tenant-stamp conflicts assessed, with remediation approved | OPERATIONALLY_PENDING | `74` item 14 | Decision pending | Phase 7B + decision | Product owner |
| G-O-06 BD-45 report | Legacy unlinked accounts and agencies reported; case-by-case decisions | OPERATIONALLY_PENDING | `74` item 10 | — | Phase 7B | Operations / product owner |
| G-O-07 Note backfill | Historical workflow notes in the unified store | OPERATIONALLY_PENDING | `74` item 16 | — | Separate authorization | Database operator |
| G-O-08 Reconciliations | Document-type references and contract links | OPERATIONALLY_PENDING | `74` items 15, 17 | — | Separate authorization | Database operator |
| G-O-09 Permissions | Production permission sync; authorized grants (`finance:bulk-create`; default-role gaps D-02) | OPERATIONALLY_PENDING | `74` items 11, 12 | D-02 | Separate approval | Product owner / operations |
| G-O-10 SEC-16 | Historical confidential objects converted to private | OPERATIONALLY_PENDING | `74` item 19 | — | Separate authorization | Operations |
| G-O-11 Provider | The real bucket policy and object ACLs have been verified | OPERATIONALLY_PENDING | `74` item 20, `75` R8 | — | Phase 7B / 7C | Operations |
| G-O-12 CDN | CDN invalidation of formerly public objects | OPERATIONALLY_PENDING | `74` item 21 | — | Separate authorization | Operations |
| G-O-13 BD-44 | Throttling and trusted-proxy topology verified | OPERATIONALLY_PENDING | `74` item 9 | Decision pending | Phase 7B + decision | Operations |
| G-O-14 Backups | Production backup available and restorable in isolation | OPERATIONALLY_PENDING | `74` item 22, `75` R11 – R12 | — | Phase 7B / 7C | Operations |
| G-O-15 Staging rehearsal | `75` R1 – R15 pass | NOT_EXECUTED | `75` | Not provisioned | Phase 7C | Operations / engineering |
| G-O-16 Operational acceptance | UAT sign-off and operational acceptance | NOT_EXECUTED | `75` R14 | — | — | Product owner |
| G-O-17 Release authorization | An explicit release decision | NOT_EXECUTED | — | All gates above | Product owner | Product owner |

## 4. Release-blocker register

**Non-waivable** (they can never be accepted as a risk): known cross-tenant data exposure, incorrect financial mutations, confidentiality regressions, unsafe migration execution. None is known on the local evidence. Whether any exists in production data or storage is established only by G-O-03, G-O-05, G-O-10 and G-O-11.

### 4.1 Engineering blockers targeted by Phase 7A

| Blocker | State | Gate |
|---|---|---|
| RR-01 | Closed in code, verified locally | G-E-01 |
| L-1 | Closed in code, verified locally | G-E-02 |
| L-2 | Closed in code, verified locally | G-E-03 |
| MIG-01 and the migration-chain inconsistencies | Closed in code, verified locally. Recorded drift: the Prisma model still declares global `Employee.email` / `employeeNumber` uniques that the canonical schema does not have (`69` §4.1) | G-E-04 |
| REV-072 – REV-077 | Closed in code, verified locally | G-E-05 |
| BD-07, BD-08, BD-45 implementation | Closed in code, verified locally | G-E-06 – 08 |
| P7-FINANCE-PERMISSION | Closed in code, verified locally | G-E-09 |
| Reachable high / critical dependency vulnerabilities | None reachable; residuals open (D-04) | G-E-10 |
| Static, type-check and CI gates | <!-- R-GATES --> | G-E-11 – 14, 21 |
| Local acceptance evidence | <!-- R-EVIDENCE --> | G-E-15 – 19 |

### 4.2 Operational blockers outside Phase 7A

BD-02 verification (G-O-02); BD-09 assessment and remediation (G-O-05); BD-44 (G-O-13); the actual production migration history (G-O-03); production preflights and all applicable production migrations (G-O-04); the note backfill (G-O-07); document-type and contract-link reconciliation (G-O-08); permission synchronization and authorized grants (G-O-09); SEC-16 historical conversion (G-O-10); provider verification (G-O-11); CDN invalidation (G-O-12); the staging rehearsal (G-O-15); final operational acceptance (G-O-16); the explicit release authorization (G-O-17).

An engineering-side correction is **not** operational closure.

### 4.3 Decisions that block the release (pending, not converted into approvals; `08`, `77` §10)

| Id | Decision | Effect while pending |
|---|---|---|
| D-01 | #42: membership administration authority (System Admin role name, no permission) | Behaviour unchanged |
| D-02 | Default-role grants under BD-07: 252 (route × role) gaps, including the self-service profile, preferences and photo routes of five roles | Those routes refuse those roles (fail closed); a functional regression with the default grants |
| D-03 | Bulk user import does not create memberships | Imported users are refused (fail closed) |
| D-04 | Residual dependency majors | Open, not reachable |
| D-05 | BD-02, BD-09, BD-44 | G-O-02, G-O-05, G-O-13 |
| D-06 | Historical global payroll locks; retention / destruction; holidays; tenant notification rules; recurring reminders; calendar; CSV bulk finance; bonus / payroll-exempt types; appointment catalogue and agency access; procurement; workflow reopen | Features absent (scoped out) |

### 4.4 Known limitations (not release blockers by themselves)

- The Finance Transaction Types settings page is untranslated in the five non-English locales. This is pre-existing (`72` §7).
- The Prisma model / canonical schema drift on employee uniques (`69` §4.1). `db push` is not a supported install path.
- The non-existent role name `Officer` appears in `company-profiles.controller.ts` (pre-existing; harmless).
- No down migrations: recovery is roll-forward or restore (`69` §6).
- The KLC incident (TW-025) is not operationally resolved (`73`).
