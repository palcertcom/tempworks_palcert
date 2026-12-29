# 76 — Release Go / No-Go Matrix and Release-Blocker Register (Phase 7A, updated by Phase 7A-RBAC)

**Date:** 2026-12-06. **Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged).
**Status vocabulary:** PASS_LOCALLY, FAIL, BLOCKED, NOT_EXECUTED, OPERATIONALLY_PENDING.

A local test never closes an operational gate. Nothing below is a production GO decision. The highest outcome Phase 7A can report is **ENGINEERING_READY_FOR_PHASE_7B**.

## 0B. Deployment preparation (2026-12-07; `95`)

The consolidated production runbook is `95`. It populates the Phase 7B items from the product owner's panel evidence and classifies every open issue (`95` §13). The gate statuses below are unchanged: nothing was executed. The remaining release blockers are:
- the production migration history and catalogue;
- a restorable pre-release backup;
- the write-freeze mechanism;
- operator host access;
- permission compatibility on the real grants.

All five are resolved through `95` Gates A and B. The cutover is Gate C (`95` §4, §15).

## 0A. PD-REV082-01 and Phase 7B update (2026-12-07; `87` – `94`) — supersedes the rows named below

**Package A (PD-REV082-01): ENGINEERING_READY_FOR_PHASE_7B** on code `5864a0a` (`88`, `94` §2). **Package B (Phase 7B): PHASE_7B_BLOCKED** (`89`, `94` §4). No operational fact was observed, so no operational gate advanced.

| Gate | Status | Evidence |
|---|---|---|
| G-E-24 Membership administration | **PASS_LOCALLY, including global revocations.** PD-REV082-01 is approved (`87`) and implemented: the Roles UI and change sets refuse a global change that leaves an active company without its last administrator, in-transaction and coordinated with the tenant-local paths. Existing deficiencies are reported, not remediated. The "impact recorded" behaviour of §0 is **superseded** (its evidence is kept as historical). Recovery of companies with no administrator remains pending. | `88`; `P7AR-PD082-*` (12 tests, Profiles A and B); A7-17 – A7-21; NC-48 – NC-50 |
| G-E-15 / 16 / 19 / 21 / 22 / 23 / 25 / 26 | PASS_LOCALLY. Re-run on `5864a0a`: every gate step; Profile A 837 + 3 OBSERVED of 840; Profile B 98/98; A7 21/21; legacy 22/22; browser 122/122; drill 11/11; NC-31 – NC-50 (`94` §2.2). GitHub Actions: `94` §2.3. | `94` §2 |
| G-O-01, 02, 03, 05, 06, 09, 10, 11, 13, 14 | OPERATIONALLY_PENDING — **BLOCKED (Phase 7B access)**. The read-only mechanism of `89` §4 was not provided. G-O-14 restore part and item 36: DEFERRED_BY_AUTHORIZATION | `89` – `93` |
| G-O-04, 07, 08, 12 | OPERATIONALLY_PENDING (separate authorizations; not part of 7B) | — |
| G-O-15 – 17 | NOT_EXECUTED | `75` §5 (restore rehearsal proposal) |

**Decisions:** PD-REV082-01 is **approved and implemented** (the last bullet of §0 is superseded), except the recovery of companies without an administrator, which remains pending. P7B-READ-ONLY is approved; its execution is blocked by access. Every other decision of §0 and §4.3 is unchanged.

## 0. Phase 7A-RBAC update (2026-12-06; `80` – `86`) — supersedes §1 and the rows named below

**Phase 7A-RBAC outcome: ENGINEERING_READY_FOR_PHASE_7B** (`86` §1, §5), confirmed after the REV-082 final bounded correction (2026-12-07, `86` §10, `83` §5).

The three engineering items that held Phase 7A at ENGINEERING_NOT_READY were implemented under the seventeen approvals of `80`:
1. default-role compatibility (D-02, S-1, R-01 – R-11);
2. permission-synchronization safety (D-07 / REV-078);
3. membership authority and import memberships (D-01, D-03).

| Gate | Status after Phase 7A-RBAC | Evidence |
|---|---|---|
| G-E-22 Default-role compatibility | PASS_LOCALLY (Profile B 72/72; 86/86 with REV-082; browser 7a-rbac 20/20). Final matrix: 263 default grants. 252 gaps reconciled: 87 approved grants, 121 intentional denials, 24 own-account, 11 corrected declarations, 8 narrower, **1 PENDING_BLOCKED**, HR `GET /contracts/settings/document-types`, which fails closed. Accepted on the genuine default fixture (Profile B) and in the browser. | `81`, `84`, `86` §4 |
| G-E-23 Permission-synchronization safety | PASS_LOCALLY. P1 – P6; local-only change sets; history (release migration 14); every legacy writer refused. | `82`; A7 16/16 (final gate); drill C11 |
| G-E-24 Membership administration (D-01) and atomic creation / import (D-03) — new | PASS_LOCALLY (D-01 13/13, D-03 11/11 on both profiles). **REV-082:** the last-administrator invariant now also covers `/users/:id` deactivation, soft deletion, role change and agency reassignment, and the agency override of `tenants:manage-members`, with one canonical policy and the D-01 lock (`P7AR-REV082-*` 14/14 on both profiles). Global revocations: impact recorded, PD-REV082-01 pending | `83` §5; `P7AR-D01-*`, `P7AR-D03-*`, `P7AR-REV082-*`; NC-35/36/46/47 |
| G-E-25 Authorization engine (REV-079 / 081, B4; REV-080 not activated) — new | PASS_LOCALLY (REV-080 remains a proposal, not activated) | `85` |
| G-E-26 Authorization state across backup / restore — new | PASS_LOCALLY (drill 11/11 on `3afca7f`) | `70` §6 (C11) |
| G-E-15 / 16 / 19 / 21 | PASS_LOCALLY. Re-run on the REV-082 code (`2de4c0b`): every gate step; Profile A 825 + 3 OBSERVED of 828; Profile B 86/86; static checks 27/27; legacy 22/22; browser 122/122; A7 16/16; drill 11/11; NC-31 – NC-47 17/17 CAUGHT. GitHub Actions success on `2de4c0b` (push, pull_request). Earlier run of record on `3afca7f`: `86` §4. | `86` §4, §10.3 |
| G-O-09 Permissions | OPERATIONALLY_PENDING. Now: the read-only P4 analysis and reviewed, checksummed change sets (`74` §1A items 23 – 36). No reset tool exists. Release migration 14 joins G-O-04. | `74`, `82` |
| G-O-15 Staging rehearsal | NOT_EXECUTED. Now R1 – R17, including the customized-grant upgrade, R16. | `75` |

**Decisions of §4.3:**
- D-01, D-02, D-03, D-07, S-1 and R-01 – R-11 are **approved** (`80`) and implemented.
- D-04 and D-05 (BD-02, BD-09, BD-44) remain pending.
- D-06 remains pending, as do the new items of the authorization's §12: membership override precedence, tenant-specific role grants and new authorization exceptions.
- PD-REV082-01 (REV-082, new) is pending: whether a deliberate global revocation of `tenants:manage-members` that leaves companies without an administrator must be refused, or allowed with its impact recorded (current behaviour) (`83` §5.5, `08`).

**Release blockers:** unchanged in kind (§3, §4.2). The register additionally contains the production change sets that grant the new permissions. Until those change sets are applied, upgraded installations fail closed on restore, payroll lock, membership administration, company profiles and deletion requests (`81` §9).

## 1. Phase 7A outcome

**ENGINEERING_NOT_READY.**

The engineering work authorized by approvals 1.1 – 1.9 is implemented and verified locally:
- RR-01, L-1, L-2 and MIG-01;
- REV-072 – REV-077;
- BD-07, BD-08 and BD-45;
- the finance permission and scope;
- the quality gate.

The final local evidence for these items is green (§2).

Phase 7A nevertheless does **not** reach ENGINEERING_READY_FOR_PHASE_7B, because material engineering items remain unresolved and each needs a decision that has not been taken:

1. **Default-role compatibility (G-E-22, decisions D-02 and S-1).** BD-07 makes 252 (route × role) pairs fail closed with the default grants. Classes 1, 2 and 5 are material functional regressions in daily work:
   - recruiters cannot work the pipeline board;
   - HR cannot record attendance or run pipelines;
   - Finance cannot lock payroll periods;
   - five roles cannot open or edit their own profile.

   The review instructed: "Do not declare ENGINEERING_READY_FOR_PHASE_7B if material default-role compatibility regressions remain unresolved." The proposal is `78`; nothing has been granted.
2. **Permission-synchronization safety (G-E-23, REV-078, decision D-07).** The only tool that applies role grants restores revocations, removes custom grants and is not transactional (`79`). No approved grant can be applied safely to an existing installation until it is redesigned.
3. **Membership authority and bulk-import memberships (D-01, D-03).** These are proposed in `78` §5 – §6 and pending.

None of these is a data exposure: every gap fails closed. When the decisions are approved and implemented, the gate run in `72` must be repeated on the new head before ENGINEERING_READY_FOR_PHASE_7B can be considered.

## 2. Engineering gates (targeted by Phase 7A)

| Gate | Required condition | Status | Evidence | Remaining blocker | Required authorization | Responsible role |
|---|---|---|---|---|---|---|
| G-E-01 RR-01 | A restore never exposes confidential objects; ACL from the storage policy, verified per object; private backups; safe extraction | PASS_LOCALLY (drill 10 / 10, `controlDetectsRR01` true; after the S7 fix also directly after a suite run) | `70`; drill C1 – C10 (gate step 13) | Real provider / CDN behaviour → G-O-11, G-O-12 | — | Engineering |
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
| G-E-12 Type checks and builds | Backend and full frontend tsc 0 errors; builds OK | PASS_LOCALLY (backend 0, frontend 0 errors; both builds OK) | gate steps 2 – 5 | — | — | Engineering |
| G-E-13 Mutation bodies | Every unvalidated body reviewed and tested | PASS_LOCALLY | gate step 7; test 62 | — | — | Engineering |
| G-E-14 Runner integrity | Incomplete executions fail; self-tests pass | PASS_LOCALLY (pure and live self-tests, 0 skipped) | gate step 8 | — | — | Engineering |
| G-E-15 Full security suite | Every declared test executed; zero unexpected failures; zero silent skips; only approved OBSERVED results | PASS_LOCALLY (740 declared, 737 PASS, 3 OBSERVED [BD-09 probes, pending decision], 0 FAIL / XFAIL / XPASS / SETUP / INFRA) | gate step 9; `72` §1 | — | — | Engineering |
| G-E-16 Negative controls | Every control caught with assertion evidence on a disposable copy; artifact unchanged; final unmutated run green | PASS_LOCALLY (33 / 33 CAUGHT; unmutated run 131 / 131; artifact unchanged) | `72` §5 | — | — | Engineering |
| G-E-17 Legacy harnesses | 22 / 22 on the release-installed schema | PASS_LOCALLY | `72` §6 | — | — | Engineering |
| G-E-18 Migration validation | Canonical schema tests; schema-only install / verify; refusals | PASS_LOCALLY | gate step 11; `72` §8 | — | — | Engineering |
| G-E-19 Browser acceptance | Every suite exits 0, ≥ 1 PASS, no FAIL | PASS_LOCALLY (102 / 102 in six suites) | gate step 12; `72` §7 | — | — | Engineering |
| G-E-20 Private storage | Structural invariants (5) and locator self-test | PASS_LOCALLY | gate step 14 | Real provider → G-O-11 | Phase 7B / 7C | Engineering |
| G-E-21 CI | A re-executable gate; check runs on GitHub | PASS (GitHub: `342f234` push and pull_request check runs 146013526453 / 146013553466 success, all 16 steps; the final head: PR description and final report) | `.github/workflows/release-gate.yml`; `72` §10 | Branch protection / required checks are a repository-owner setting (not changed) | — | Engineering / repository owner |
| G-E-22 Default-role compatibility | The default role grants let every role perform its intended functions under BD-07, with no material regression | **BLOCKED** (material regressions unresolved) | `78`; `71` §2.1; `evidence/phase7a/authz/gap-classes.json` | 252 pairs: class 1 (68), 2 (24), 4 (11) and 5 (78) need decisions D-02, S-1, R-01 – R-11 | Business decision | Product owner |
| G-E-23 Permission-synchronization safety (REV-078) | Grants can be applied to an existing installation without restoring revocations, removing customizations or leaving partial state | **BLOCKED** (design proposed, not approved) | `79` | Decision D-07, then implementation and tests | Business decision | Product owner / engineering |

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
| G-O-09 Permissions | Production grants compared read-only with the approved matrix; authorized grants applied as an approved change set (`finance:bulk-create`; D-02) — never by the current sync tool | OPERATIONALLY_PENDING | `74` items 11, 12; `79` | D-02, D-07 | Separate approval | Product owner / operations |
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
| Static, type-check and CI gates | Static checks, type checks and runner integrity: closed and verified locally. CI: see G-E-21 | G-E-11 – 14, 21 |
| Local acceptance evidence | Suite, negative controls, legacy harnesses, migrations, browser, drill: green locally on the final code (`72`) | G-E-15 – 19 |

### 4.2 Operational blockers outside Phase 7A

BD-02 verification (G-O-02); BD-09 assessment and remediation (G-O-05); BD-44 (G-O-13); the actual production migration history (G-O-03); production preflights and all applicable production migrations (G-O-04); the note backfill (G-O-07); document-type and contract-link reconciliation (G-O-08); permission synchronization and authorized grants (G-O-09); SEC-16 historical conversion (G-O-10); provider verification (G-O-11); CDN invalidation (G-O-12); the staging rehearsal (G-O-15); final operational acceptance (G-O-16); the explicit release authorization (G-O-17).

An engineering-side correction is **not** operational closure.

### 4.3 Decisions that block the release (pending, not converted into approvals; `08`, `77` §10)

| Id | Decision | Effect while pending |
|---|---|---|
| D-01 | #42: membership administration authority (System Admin role name, no permission); proposal `78` §5 | Behaviour unchanged |
| D-02 | Default-role grants under BD-07: 252 (route × role) gaps, including the self-service profile, preferences and photo routes of five roles; matrix proposal `78` | Those routes refuse those roles (fail closed); a functional regression with the default grants |
| D-03 | Bulk user import does not create memberships; proposal `78` §6 (no backfill) | Imported users are refused (fail closed) |
| D-04 | Residual dependency majors | Open, not reachable |
| D-07 | REV-078: permission-synchronization design (`79`) | `db:sync-permissions` and `prisma db seed` must not be run against an existing installation |
| S-1 | Own-account self-service policy (`78` §4) | Five roles cannot open or edit their own profile with the default grants |
| R-01 – R-11 | Business decisions of the D-02 classification (`78` §3.5) | The affected routes refuse the role (fail closed) |
| D-05 | BD-02, BD-09, BD-44 | G-O-02, G-O-05, G-O-13 |
| D-06 | Historical global payroll locks; retention / destruction; holidays; tenant notification rules; recurring reminders; calendar; CSV bulk finance; bonus / payroll-exempt types; appointment catalogue and agency access; procurement; workflow reopen | Features absent (scoped out) |

### 4.4 Known limitations (not release blockers by themselves)

- The Finance Transaction Types settings page is untranslated in the five non-English locales. This is pre-existing (`72` §7).
- The Prisma model / canonical schema drift on employee uniques (`69` §4.1). `db push` is not a supported install path.
- The non-existent role name `Officer` appears in `company-profiles.controller.ts` (pre-existing; harmless).
- No down migrations: recovery is roll-forward or restore (`69` §6).
- The KLC incident (TW-025) is not operationally resolved (`73`).
