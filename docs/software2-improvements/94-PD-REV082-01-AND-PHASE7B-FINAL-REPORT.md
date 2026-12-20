# 94 — PD-REV082-01 Closure and Phase 7B Read-Only Assessment: Final Report

**Date:** 2026-12-07. **Branch:** `claude/tempworks-software2-improvements`. PR #1 stays open, draft and unmerged.
**Authorization:** "TempWorks: Final REV-082 Policy Closure and Phase 7B — Authorized Read-Only Operational Assessment". The two approvals are recorded verbatim in `87`.

## 1. Executive summary

| Package | Outcome |
|---|---|
| A — PD-REV082-01 (local engineering) | **ENGINEERING_READY_FOR_PHASE_7B** |
| B — Phase 7B read-only operational assessment (`74` items 1 – 36) | **PHASE_7B_BLOCKED** |

**Package A.** A global permission change that would leave an active company without its last authorized administrator is now refused. This holds on both global paths:
- the Roles UI;
- permission change sets.

The decision runs inside the change's own transaction, on its final state, coordinated with every tenant-local administration path. Existing deficiencies are reported, never remediated. Revoked permissions are never re-granted automatically. Everything was implemented and tested locally on synthetic data only (`88`).

**Package B.** No read-only access mechanism to the operational environment was provided:
- no read-only database role or connection;
- no provider viewer access (application platform, object storage, CDN, backups);
- no operator-run session.

The authorization forbids creating credentials, and forbids using write-capable credentials as a substitute. So **no operational fact was observed.** 35 items are BLOCKED. Item 36 is DEFERRED_BY_AUTHORIZATION, and so is the restore part of item 22. The operator request and a complete, bounded, read-only query pack are ready (`89` §4, §5).

**Nothing in this report is a verified production fact.** §3 separates the kinds of evidence.

## 2. Package A — PD-REV082-01

**Design:** `88`. **Code:** commit `5864a0a` (the exact final engineering HEAD).

| Requirement | Result |
|---|---|
| A1 Roles UI refusal | `RolesService.update` evaluates the canonical D-01 definition before and after the change, inside its transaction. A prohibited revocation returns 409 `TENANT.LAST_ADMINISTRATOR` and writes a platform-level diagnostic audit row (`ROLE_PERMISSIONS_REFUSED`). No company identifier is returned to the caller. |
| A2 Change-set refusal | `applyChangeSet` requires the administration guard (`ADMINISTRATION_GUARD_REQUIRED` otherwise). The guard runs the canonical TypeScript definition on the change set's own connection, after every entry has been applied. A refusal rolls back everything: grants, history, audit, applied marker. The change set stays eligible. |
| A3 Coordination | One administration lock: EXCLUSIVE for global changes, SHARED for tenant-local changes, taken before the per-company locks. The order is fixed: administration lock → company locks (ascending) → rows → actor revalidation. |
| A4 Existing deficiency | Reported as `existingDeficiency`; never remediated; no permission is re-granted. |
| A5 Audit / D-07 history | Success: history and audit include the administration impact. Refusal: no history; Roles UI diagnostic only. An audit-write failure rolls the change back. |
| A6 Other paths | SUPER agency reassignment between companies is now locked and checked (`P7AR-PD082-AGENCY-REASSIGN-01`). Addition-only paths need no guard. |
| A7 Acceptance tests (18 required items) | All covered on Profiles A and B, plus A7-17 – A7-21 (`88` §8). |
| A8 `P7AR-REV082-GLOBAL-IMPACT-01` | Now expects the refusal. The earlier evidence under `evidence/phase7a-rbac/rev-082/` is kept as a historical record of the superseded behaviour. |
| A9 Negative controls | NC-48 (Roles UI invariant), NC-49 (change-set invariant) and NC-50 (coordination) are new. Together with NC-31 – NC-47, all 20 are CAUGHT (§2.2). |
| A10 No schema | No migration was added or changed. Release migration count unchanged (14). |
| A11 No recovery | Recovery of companies that have no administrator at all remains a **pending decision** (`87` §4). |

### 2.1 Gate of record on `5864a0a`

`backend/scripts/ci/release-gate.sh all`, fresh local disposable clusters, synthetic data. Evidence: `evidence/phase7a-rbac/pd-rev082-01/final-gate/`.

| Check | REV-082 (`2de4c0b`, historical) | PD-REV082-01 (`5864a0a`) |
|---|---|---|
| 01 – 05 install, type checks, builds | PASS | **PASS** (0 type errors) |
| 06 static checks | 27/27 | **27/27** |
| 07 mutation bodies, 08 runner self-tests | PASS | **PASS** (pure 181/181) |
| 09 Profile A (explicit-grant fixture) | 825 PASS + 3 OBSERVED of 828 | **837 PASS + 3 OBSERVED of 840** (BD-09 probes stay OBSERVED); 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED. +12 `P7AR-PD082-*` |
| 09b Profile B (genuine default grants) | 86/86 | **98/98** |
| 10 legacy harnesses | 22/22 | **22/22** |
| 11 migrations, A7 permission safety, release path | 6/6, A7 16/16 | **6/6, A7 21/21**; release install + verify + status; re-install refused |
| 12 browser (2, 3, 4, 5, 6, 7a, 7a-rbac) | 122/122 | **122/122** (14, 33, 19, 14, 17, 5, 20) |
| 13 backup / restore drill | 11/11 | **11/11** (RR-01 control detected) |
| 14 private storage | 5/5 | **5/5** |
| 15 dependency audit | no undocumented advisory | **no undocumented advisory** (multer residual, D-04 / BD-14, unchanged) |
| 16 evidence | PASS | **PASS** |

**Release artifact hashes** (local build on `5864a0a`; nothing published):
- `backend/dist` tree `3bce3774…` (1575 files; +3 for the new guard module);
- `backend/dist/src/main.js` `6ac6be3b…` (unchanged);
- frontend `dist` tree `aad54dee…` (54 files, unchanged).

Full values: `evidence/phase7a-rbac/pd-rev082-01/final-gate/artifact-hashes.txt`.

### 2.2 Negative controls

Every control runs on a disposable copy. Only an assertion failure of the named test counts as a catch; a 500 or a timeout does not.

**Result: NC-31 – NC-50, 20/20 CAUGHT**, every catch an assertion failure of the named test:
- NC-48 by `P7AR-PD082-ROLES-UI-REFUSED-01`;
- NC-49 by A7-17;
- NC-50 by `P7AR-PD082-CONCURRENT-DEACTIVATION-01`, `-CONCURRENT-MEMBERSHIP-01` and `-CONCURRENT-OVERRIDE-01`;
- NC-31 – NC-47 by the same tests as before (coverage preserved).

Unmutated baselines green: dist 100/100, source 21/21, source copy 21/21. The authoritative `dist` was unchanged, and every copy was disposed. Evidence: `evidence/phase7a-rbac/pd-rev082-01/negative-controls/`.

### 2.3 GitHub Actions on the exact final engineering HEAD `5864a0a`

The release-gate workflow succeeded on `5864a0a`:
- push: run 47783206159, **success**;
- pull_request: run 47783215835, **success**.

The final branch HEAD is the documentation commit that adds this report. It changes no code; its CI result is reported in the PR description and the final report.

CI uses only synthetic, isolated fixtures. No production credential or operational data was passed to GitHub Actions.

## 3. Evidence classes (what this report can and cannot claim)

| Class | Examples in this package | Production claim? |
|---|---|---|
| **Verified production facts** | **none** (Phase 7B was blocked) | — |
| **Synthetic local evidence** | gate on `5864a0a`; Profiles A / B; A7; browser; drill; NC-31 – NC-50 | No. It shows the code's behaviour on synthetic data |
| **Historical evidence** | `evidence/phase7a-rbac/rev-082/` (superseded GLOBAL-IMPACT behaviour); earlier phases | No. Kept unchanged |
| **Offline projections** | `90` §2 expected baseline (from the repository); `91` §2 – §3 expected state of an upgraded installation (from the code) | No. Expectations to compare observations against |
| **Unexecuted proposals** | `89` §5 query pack; `90` – `93` proposals; `91` §5 change-set templates; `75` §5 restore rehearsal | No. Nothing was executed |

## 4. Package B — Phase 7B read-only assessment

**Record:** `89`. **Topic reports:** `90` (schema and migrations), `91` (RBAC compatibility and template change sets), `92` (historical data, storage, backup metadata), `93` (BD-02 / BD-44 configuration).

### 4.1 Access verification

| Check | Result |
|---|---|
| Read-only database role / connection designated for this work | **not provided** |
| Provider viewer access (platform, storage, CDN, backup metadata) | **not provided** |
| Operator machine or operator-run session | **not available** (no connected computer) |
| Generic cloud credentials present in the engineering container | **not used.** They were not designated for this assessment, and their values were not read. Using them would breach the access rule ("Do not use write-capable production credentials as a substitute…") |
| Unrelated connected hosts | **not used** (out of scope) |

Target, identity and read-only privileges could not be verified, so **no query ran**. Once access exists, the mandatory first step
is the toolkit's identify and effective-privilege preflight (`89` §7). The preliminary Q-00 of `89` §5 is superseded.

### 4.2 Status of items 1 – 36

| Status | Items |
|---|---|
| VERIFIED | — |
| FINDING | — |
| BLOCKED | 1 – 21, 22 (metadata part), 23 – 35 |
| NOT_APPLICABLE | — |
| DEFERRED_BY_AUTHORIZATION | 22 (restore and `release-migrate verify` on a restored copy), 36 |
| NOT_EXECUTED | — (every item that was not blocked by access is deferred) |

Per-item detail: `89` §3.

### 4.3 Operator request (the only way to unblock 7B)

*Superseded on 2026-12-07 by the operator-side toolkit (`89` §4 and §7).*

- The product owner runs `backend/scripts/operations/phase7b-readonly/` from their own authorized computer. It needs a dedicated read-only database role, a read-only provider token and a read-only storage key, all provided by the account owner. Engineering creates no credential.
- Credentials are never pasted into a conversation, the repository, the PR or CI.
- The toolkit has been tested on synthetic data only. Preparing it **does not** complete Phase 7B; the status stays **PHASE_7B_BLOCKED**.

## 5. Revised release-readiness matrix (summary; full matrix `76` §0A)

| Gate | Status |
|---|---|
| G-E-24 Membership administration incl. global revocations | **PASS_LOCALLY.** PD-REV082-01 implemented and verified locally; it is no longer a pending decision. |
| G-E-15 / 16 / 19 / 21 / 22 / 23 / 25 / 26 | PASS_LOCALLY (re-run on `5864a0a`) |
| G-O-01 – G-O-14 (operational) | **OPERATIONALLY_PENDING.** Phase 7B is BLOCKED, so none advanced; the Phase 7B gates (G-O-01 – 03, 05, 06, 09 – 11, 13, 14) are additionally marked BLOCKED (7B) |
| G-O-15 – G-O-17 (rehearsal, acceptance, release authorization) | NOT_EXECUTED |
| Production GO | **No.** Not requested and not possible |

**Release revision for a later phase:** the code of `5864a0a`. The documentation commit that adds this report changes no code.

## 6. Pending decisions (not decided by engineering)

- **Recovery of companies without any administrator** (part of PD-REV082-01, explicitly left pending).
- **BD-02** (authentication configuration), **BD-09** (historical tenant stamps; the probes stay OBSERVED), **BD-44** (throttling and proxy topology), **BD-45** (tenantless accounts, case by case).
- **D-04** residual major dependency upgrades (multer 2.x and others), **D-06**.
- HR access to the global contract document-type mapping (BD-48; the one PENDING_BLOCKED pair of `81`).
- Activation and precedence of membership permission overrides (`85` §5); tenant-specific role grants; new authorization exceptions.
- The holders of the explicit-only permissions `finance:bulk-create` and `attendance:lock` (`91` §4).
- Per-entry decisions on unknown-origin grants and unknown-history absences (items 24 – 26), once observed.

## 7. Future authorizations needed (none requested to be executed here)

| # | Authorization | Why |
|---|---|---|
| F-1 | **Operator read-only access** (§4.3) and a re-run of Phase 7B within the existing approval | unblocks items 1 – 35 (item 22: metadata) |
| F-2 | **Restore rehearsal into an isolated location** (`75` §5, RB-1 – RB-6) | items 22 (restore), 36; the catalog diff of item 3; drafting real change sets (`91` §5) |
| F-3 | **Production change sets** CS-T1 – CS-T5 after review (`91` §5) | membership administration, company profiles, payroll locks, bulk finance and deletion requests fail closed until granted |
| F-4 | Role narrowing (P-90-2), `trust proxy` / shared throttler (P-93-2), SEC-16 storage conversion and CDN invalidation (`92` §6) | separate change authorizations, after the facts are observed |

## 8. Proposed Phase 7C scope (proposal only; not started)

Phase 7C should start only after Phase 7B has completed with observed facts. Proposed scope:
1. Restore the newest backup into an isolated, access-controlled location (F-2), without exporting it.
2. Run `release-migrate verify`, then `upgrade` on that copy only. Compare with `expected-schema.json`.
3. Run the P4 read-only report on the restored copy and draft CS-T1 – CS-T5 with `permission-admin.mjs` bound to that copy.
4. Run the authorization comparison before / after the cutover (item 36).
5. Run the staging rehearsal R1 – R17 of `75`, including the customized-grant upgrade (R16).
6. Produce the go / no-go input for the release; no production change.

Phases 7C, 7D and 7E were **not** begun.

## 9. Separate restore-rehearsal proposal

See `75` §5 (RB-1 – RB-6). It is a proposal only: no backup was restored, downloaded or copied, and no isolated database was created.

## 10. Confirmation of prohibitions

None of the following happened:
- main modified, or PR #1 merged;
- any deployment, restart, or change to production environment variables or settings;
- production database roles created or changed;
- production DDL / DML, migrations, backfills, seeds or `prisma db push`;
- permission synchronization, change sets applied, grants or revocations;
- historical accounts assigned to companies;
- storage objects, ACLs, bucket policies or CDN caches changed;
- a backup restored, downloaded or copied, or a restored database created or migrated;
- staging infrastructure provisioned;
- real e-mails sent or financial transactions performed;
- active exploit, stress or penetration tests run against production;
- credentials or unnecessary personal information exposed.

No production connection of any kind was opened.
