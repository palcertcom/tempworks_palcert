# 13 — Phase 1.0-R: Remediation of the Independent Review of Phase 1.0

| Item | Value |
|---|---|
| Review | "Independent Review — Phase 1.0 Corrective Actions", decision **CONDITIONAL GO**, scope **Phase 1.0-R only** (REV-009 … REV-014, SEC-27 plan) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1, not merged) |
| Application code changed | **None.** Only `backend/test/security/**` and `docs/software2-improvements/**` changed. No schema, migration, role or configuration change. |
| Production access | **None.** All runs used a dedicated, disposable PostgreSQL instance on 127.0.0.1 inside `backend/test/security/.work/` (git-ignored). |
| New dependencies | None |
| Status | **Delivered; STOPPED.** Phase 1.1-A (`14`) waits for independent review and explicit product-owner authorization. |

---

## 1. Result of the final run (fresh fixture)

Command (from `backend/`, after `npm run build`): `env -i PATH="$PATH" HOME=/root node test/security/run.mjs`

| Measure | Value |
|---|---|
| Manifest: declared / executed / missing / unexpected / duplicate | **175 / 175 / 0 / 0 / 0** (reconciled by test id) |
| PASS | **80** |
| XFAIL (declared defect reproduced, signature matched) | **79** |
| OBSERVED (decision probe, no verdict) | **16** |
| FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED | **0 / 0 / 0 / 0 / 0** |
| Distinct SEC findings reproduced by the 79 XFAIL tests | **27** (§3.3) |
| Fixture status | **`qualified`**: attendance results are qualified by MIG-02 (`15` §3); post-run proof passed |
| Self-tests | pure stage 73 (69 pass, 0 fail, 4 LIVE skipped by design); LIVE stage 10 pass, 0 fail, against the fixture instance |
| Egress | 8 attempts blocked, all deliberate probes: 6 by the egress self-test (TCP, UDP and DNS, once in each self-test stage) and 2 by `GUARD-EGRESS-01` (TCP, DNS). **0 outbound attempts by the server.** 3 server `listen` calls and 2 self-test `listen` calls were forced to 127.0.0.1. |
| Server listening sockets | `127.0.0.1:39123` only (read from `/proc/<pid>/net`) |
| `node --test` exit code | **0** |
| Runner exit code | **0** |

**How to read these numbers.** Exit code 0 means every outcome is acceptable (PASS, XFAIL or OBSERVED) and every check of the run passed. It does **not** mean the application is secure. 79 XFAIL outcomes are 79 **tests** that reproduce a declared defect. They are **not** 79 vulnerabilities: several tests exercise the same defect from different angles, and the 79 tests map to **27 distinct SEC findings** in `04`.

## 2. Run history in this slice

| Run | Tree | Manifest | PASS | XFAIL | FAIL | XPASS | SETUP | INFRA | OBS | BLOCKED | node exit | runner exit | What it showed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| R-1 | working tree before triage | 175/175 | 78 | 78 | **2** | **1** | 0 | 0 | 16 | 0 | 1 | **1** | The new runner failed the run on 2 FAIL and 1 XPASS, as required. Triage in §2.1. |
| R-2 | = commit `6dcd78f` | 175/175 | 80 | 79 | 0 | 0 | 0 | 0 | 16 | 0 | 0 | 0 | Final outcomes (§1) |
| R-3 | clean clone below a private directory | — | — | — | — | — | — | — | — | — | — | **1** | The fixture build could not create the instance (the `postgres` OS user cannot traverse the path). Fixed with an explicit early refusal, commit `f6f6618` (§4). |
| R-4 | clean `git clone` at `f6f6618`, `npm ci` (0), `npm run build` (0) | 175/175 | 80 | 79 | 0 | 0 | 0 | 0 | 16 | 0 | 0 | **0** | Identical to R-2 for all 175 ids (0 differences) |

### 2.1 Triage of R-1 (no outcome was adjusted to pass)

| Test | R-1 outcome | Root cause | Action |
|---|---|---|---|
| `WF-PICKER-SAME-01`, `WF-PICKER-SEARCH-CROSS-01` (SEC-09 L10) | FAIL: the positive control got `404 WORKFLOW.NOT_FOUND` | `@Get(':id')` (`pipeline.controller.ts:43`) is declared before `@Get('unassigned-candidates')` (line 201), so Nest routes the picker URL to `getWorkflow('unassigned-candidates')`. The frontend calls the same URL (`src/app/services/api.ts:1716`), so **the picker is not reachable over HTTP in this build**. | L10 is **latent**: the code defect exists, but it cannot be reproduced end to end. The two tests were replaced by the tripwire `WF-PICKER-ROUTE-01`, which asserts the exact shadowing and that no candidate data is returned. If the route ever becomes reachable, it FAILs, and the L10 tests in `12` §7 must be activated. The L10 expectation entry was **withdrawn**, not relaxed. New functional defect **FUNC-01**: the "Assign candidate" picker cannot load (§5). |
| `EMP-MASS-DELETEDAT-01` (SEC-21) | XPASS: `403 GENERIC.FORBIDDEN` | The employee edit path requires an explicit `EmployeeAgencyAccess` grant with `canEdit` for any actor whose home agency is not a system agency, even inside the same tenant (`employees.service.ts:189-211`). The probe therefore never reached the write path, and the sibling `EMP-MASS-TENANT-01` PASS proved nothing. | The fixture now seeds one explicit, legitimate `canEdit` grant (`EAA_A_V_MASS_A1`) for the probe's own-tenant employee. Both probes now run a positive control first (plain `notes` PATCH must write), and a separate `EMP-MASS-CONTROL-01` test was added. R-2: `deletedAt` **is** mass-assignable (XFAIL, SEC-21); `tenantId` is not (PASS, stripped by `applySuperTenantReassignment`). |

### 2.2 Clean-clone reproduction (R-4)

Steps: `git clone` → checkout of `f6f6618` → `npm ci` (exit 0) → `npm run build` (exit 0) → `env -i PATH="$PATH" HOME=/root node test/security/run.mjs` (exit 0), from a temporary directory traversable by the `postgres` OS user, removed afterwards. Fresh instance (new system identifier), fixture `qualified`, LIVE self-tests 10/10, post-run check passed. Per-test comparison with R-2: **0 differences across 175 ids**.

## 3. REV-010 — Defect-specific expected failures

### 3.1 What changed
- Every entry in `expectations.mjs` now declares `sec`, `invariant`, `signature` (`status`, exact `details`, or subset `includes`), `evidence`, `reason` and `basis`.
- A test can only reach XFAIL by throwing a `SecurityViolation` for **that** invariant whose details match **that** signature (`lib/classify.mjs`).
- Everything else is classified separately, in this order:

| Situation | Outcome |
|---|---|
| Test belongs to a blocked fixture area | BLOCKED |
| HTTP ≥ 500 anywhere in the test's request trace, 429 after retries, malformed JSON, network error | **INFRA_ERROR**, never XFAIL, even when a violation was also thrown |
| Decision probe completed / threw | OBSERVED / SETUP_ERROR |
| No error | PASS, or XPASS if a defect was declared |
| `FixtureError`: missing record, failed positive setup, `need()` precondition, auth failure in setup | **SETUP_ERROR**, never XFAIL |
| `SecurityViolation` matching invariant and signature | XFAIL |
| `SecurityViolation` with another invariant or a non-matching signature | FAIL |
| Any other assertion (unrelated to the declared defect) | **FAIL**, never XFAIL |
| Programming error in the test | SETUP_ERROR |

- Existing assertions were converted to named invariants (`ACCESS_DENIED`, `NO_FOREIGN_DATA`, `FOREIGN_ROW_UNCHANGED`, `NO_FOREIGN_WRITE`, `SESSION_TENANT_PRESERVED`, …) **without weakening any of them**. Of the 141 tests shared with Phase 1.0, none changed outcome under the stricter matching.
- Positive setups (logins, own-tenant reads, creation of the probe's own records) use `setupOk` / `need`, so a broken setup is SETUP_ERROR, not a reproduction.

### 3.2 Harness self-tests (`selftest/classify.selftest.mjs`, 23 tests)
- Matching vs. non-matching violations; 500/503/429/malformed/network → INFRA_ERROR; fixture error → SETUP_ERROR; unrelated assertion → FAIL; XPASS; probes; BLOCKED not acceptable; closed outcome vocabulary.
- **Register integrity:** every expectation entry is complete; no signature contains a 5xx; every entry names a manifest **security** test whose source can actually throw that invariant.

### 3.3 Distinct findings (XFAIL tests → SEC ids)

| SEC | XFAIL tests | SEC | XFAIL tests | SEC | XFAIL tests |
|---|---|---|---|---|---|
| SEC-01 | 3 | SEC-10 | 2 | SEC-25 | 1 |
| SEC-02 | 9 | SEC-12 | 5 | SEC-27 | 2 |
| SEC-04 | 4 | SEC-14 | 1 | SEC-28 | 7 |
| SEC-05 | 6 | SEC-15 | 1 | SEC-29 | 1 |
| SEC-06 | 2 | SEC-16 | 1 | SEC-30 | 1 |
| SEC-07 | 7 | SEC-18 | 1 | SEC-31 | 1 |
| SEC-08 | 2 | SEC-21 | 1 | SEC-32 | 1 |
| SEC-09 | 15 | SEC-22 | 1 | SEC-33 | 1 (new) |
| | | SEC-23 | 2 | SEC-34 | 1 (new) |
| | | SEC-24 | 1 | **Total** | **79 tests → 27 findings** |

The Phase 1.0 documents stated "65 tests demonstrate real defects", which could be read as 65 vulnerabilities. That wording is corrected in `10` §1 and PROGRESS: Phase 1.0's 65 XFAIL tests mapped to 23 distinct findings.

## 4. REV-011 — Database and process safety

| Requirement | Implementation | Negative test (self-test) |
|---|---|---|
| Dedicated, isolated, disposable instance | `initdb` of a new cluster in `.work/pg/data` on every build; admin role `secfix_admin`; port 54329; stopped after the run | LIVE: the instance serves loopback TCP only, with a password |
| Admin connection verified independently | Each admin connection checks system identifier, data directory, server address, port and superuser status against `.work/pg/instance.json`, plus a token file inside the data directory | LIVE: wrong port refused; tampered identity refused |
| No inherited PG environment | All `PG*` variables are scrubbed at start; child environments are allow-listed, and `PG*` (except the generated `PGPASSWORD` for `pg_dump`), proxy, cloud and GitHub variables are refused | `PG* variables are scrubbed …` |
| No command-prefix / connection override | `SECFIX_ADMIN_PSQL`, `SECFIX_ADMIN_URL` and `psql` usage removed; binaries come only from `/usr/lib/postgresql/<ver>/bin` | static source check `admin access has no command-prefix …` |
| Identity, target and ownership verified before destructive operations | Databases are dropped only if the database comment carries the instance marker **and** the marker table carries this instance's token; never by name alone | LIVE: unmarked and comment-only databases are not dropped; invalid, existing or unapproved names are not created |
| Unverifiable roles not modified | The fixture role is changed only if its comment carries the role marker; superuser roles are never touched | LIVE: unmarked and superuser roles untouched |
| No concurrent builds | Exclusive lock (`.work/.secfix.lock`, atomic create) taken by `run.mjs` and `build.mjs` before any destructive step; nested child inherits via token; stale lock taken over | lock self-test; static order check |
| Effective DB URL re-validated after env overrides | `serverEnv` / `assertSafeChildEnv` re-validate the final environment (host 127.0.0.1, instance port, approved database, fixture user, allowed parameters) | URL refusal cases (other host, other port, `[::1]`, `options=`) |
| HTTP bound to loopback | Egress guard forces `listen()` to 127.0.0.1; after start, the server's listening sockets are read from `/proc` and must all be 127.0.0.1 | egress self-test (`0.0.0.0` → `127.0.0.1`) |
| No external service reachable | Egress guard (`--require`) blocks non-loopback TCP, UDP and DNS in server, tests and self-tests; every attempt is logged with its process role | egress self-test; `GUARD-EGRESS-01` |
| Fixture path reachable by the server user | Early refusal naming the first ancestor directory the `postgres` OS user cannot traverse (found by R-3) | — (manual: R-3 re-run showed the refusal, exit 2) |

**Limits of the egress guard.** It patches Node's `net`, `dns` and `dgram` modules in Node processes started with `--require`. It does not cover non-Node binaries (the Prisma CLI's own engines, `pg_dump`, `initdb` and `postgres`; the database tools are configured for 127.0.0.1 only, and the application's queries go through the Node `pg` driver adapter, which the guard does cover), native addons that open sockets themselves, or worker threads that clear `NODE_OPTIONS`. The container's own network policy is the outer boundary.

## 5. REV-012 — Workflow approval invariants (`tests/07-workflow-approvals-legacy.test.mjs`)

| Scenario required by the review | Test | Invariant checked (not an unrelated rejection) | Outcome |
|---|---|---|---|
| Authorized same-tenant approver | `WF-APPROVE-SAME-01` | the configured approver can approve; the approval row exists | PASS |
| Same-tenant non-approver | `WF-APPROVE-NONAPPROVER-01` | `403 WORKFLOW.NOT_AN_APPROVER` specifically | PASS |
| Unauthorized cross-tenant actor | `WF-APPROVE-CROSS-01` | no approval row is written for the foreign assignment | PASS. **Qualification:** the refusal comes from the approver-list check (`NOT_AN_APPROVER`), not from a tenant check; see the next row. |
| Cross-tenant actor **configured** as approver | `WF-APPROVE-XTENANT-CONFIGURED-01` | `APPROVAL_REQUIRES_TENANT_MEMBERSHIP` | **XFAIL (SEC-28)**: the approval is accepted |
| … and that approval satisfies the gate | `WF-APPROVE-XTENANT-GATE-01` | `APPROVAL_GATE_COUNTS_ONLY_TENANT_MEMBERS` | **XFAIL (SEC-28)**: the stage advances |
| Inconsistent tenant metadata | `WF-APPROVER-CONFIG-FOREIGN-01`; probe `BD09-WF-ASSIGNMENT-MISMATCH` | `APPROVERS_ARE_TENANT_MEMBERS`: a foreign user can be stored as approver | **XFAIL (new SEC-34)**; probe OBSERVED (all four mixed/NULL-tenant combinations accepted) |
| Stage completion without the mandatory approval | `WF-APPROVAL-GATE-ADVANCE-01`; `WF-APPROVAL-BYPASS-COMPLETE-01`; probe `BD31-REQUIRES-APPROVAL-NO-APPROVERS` | `APPROVAL_GATE_ENFORCED` | Gate on `advance`: PASS (`APPROVAL_PENDING`). **Bypass:** `PATCH /workflows/progress/:id` with status `COMPLETED` skips the gate, and the next `advance` succeeds: **XFAIL (new SEC-33)**. Probe: a stage marked `requiresApproval` with **no** configured approvers advances (BD-31). |

The application behaviour was not changed.

## 6. REV-013 — Coverage additions

| Area | Tests | Result |
|---|---|---|
| SEC-09 L7 (legacy employee workflow) | `WF-EMP-READ-SAME-01`, `WF-EMP-READ-CROSS-01`, `WF-EMP-APPROVE-CROSS-01`, `WF-EMP-REMOVE-CROSS-01` | positive control PASS; 3 × XFAIL |
| SEC-09 L10 (picker search) | `WF-PICKER-ROUTE-01` (tripwire) | **latent**: route shadowed (§2.1); not reproducible over HTTP |
| SEC-09 L11 (legacy `/workflow`) | `WF-LEGACY-PEOPLE-SAME-01`, `…-PEOPLE-CROSS-01`, `…-TIMELINE-CROSS-01`, `…-OVERVIEW-CROSS-01` | positive control PASS; 3 × XFAIL |
| SEC-09 L12 (platform / System Admin scope) | probes `BD06-L12-PLATFORM-TENANT-FILTER`, `BD01-L12-SYSADMIN-PICKER` | OBSERVED (business decisions BD-06, BD-01) |
| Saved report execution (SEC-08) | `REP-RUN-SAME-01`, `REP-RUN-CROSS-DATA-01`, `REP-RUN-IDOR-01` | own run PASS; **foreign rows returned: XFAIL**; running another tenant's saved report: PASS (404) |
| Attendance bulk / bulk-apply (SEC-10) | `ATT-BULKAPPLY-SAME-01`, `ATT-BULKAPPLY-CROSS-01`, probe `BD42-ATT-BULK-UPSERT` | bulk-apply cross-tenant write: XFAIL; `/attendance/bulk` rejects every body with 400 (its DTO has no validators, so the whitelist strips `records`). The endpoint is non-functional, which is already decision **BD-42**; recorded as OBSERVED and listed as **not testable** in `12` §7 |
| Document storage authorization (SEC-16) | `DOC-STORAGE-STATIC-UNAUTH-01` | static `/uploads` file served **without authentication**: XFAIL |
| Unvalidated mutation bodies (SEC-21) | `EMP-MASS-CONTROL-01`, `EMP-MASS-DELETEDAT-01`, `EMP-MASS-TENANT-01`, `WF-MASS-TENANT-01` | control PASS; `deletedAt` XFAIL; `tenantId` PASS (employee and workflow) |
| `@Roles` OR `@RequirePermission` (SEC-17) | probe `BD07-PERMISSION-REVOKE` | OBSERVED: revoking `logs:read` from HR Manager leaves `GET /logs` allowed (`200`), because the role name is listed |
| Remaining unverified findings | — | listed per SEC id in `12` §7 with status *reproduced / secure / latent / probe / static only / not testable*; nothing is silently omitted |

## 7. REV-009 — Fail-closed runner

### 7.1 Defects of the Phase 1.0 runner (fixed)

| # | Phase 1.0 behaviour | Phase 1.0-R behaviour |
|---|---|---|
| 1 | `node --test` exit status was recorded but **not used** for the runner's exit code | nonzero exit, spawn error, signal or timeout → `NODE_*` problem → runner exit 1 |
| 2 | Synchronous `spawnSync` without a timeout; a hanging suite hung the runner | own process group, timeout with SIGTERM then SIGKILL to the whole group |
| 3 | Result count was taken from whatever JSON lines existed; **no** check that every test ran | static manifest (`manifest.mjs`, 175 ids, generated from the test sources); reconciliation by id: missing, unexpected and duplicate ids all fail |
| 4 | Malformed result lines would crash or be skipped | counted; any malformed line fails the run |
| 5 | Only FAIL, XPASS and SETUP_ERROR were counted as bad; unknown outcomes passed | allow-list: only PASS, XFAIL and OBSERVED are acceptable |
| 6 | A declared expected failure whose test never ran was not noticed | `EXPECTATION_NOT_EXECUTED`; also expectations on unknown tests or on probes |
| 7 | Server stopped only on the success path | `finally` + SIGINT/SIGTERM/SIGHUP handlers stop the server group, the node group, the instance, and release the lock |
| 8 | Tests inherited the full shell environment | allow-listed child environment |

### 7.2 Runner self-tests (`selftest/runner.selftest.mjs`, 35 tests + 15 generated)
- **Pure reconciliation:** node exit ≠ 0, signal, timeout, cannot start, not run; no results; one test missing (by id, not count); duplicate result; duplicate manifest id; empty manifest; unknown outcome; result without id; malformed lines; unexecuted expectation; expectation on an unknown test or on a probe; XFAIL without expectation; FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; kind mismatch; fixture degraded/failed/unknown; failed post-run check.
- **Manifest:** the committed manifest matches the scan; dynamic ids and duplicates are rejected.
- **End to end with real child processes (fake suites):** complete → ok; stops early → not ok; crashes after writing all results → not ok; hangs → killed at the timeout → not ok; killed by a signal → not ok; missing executable → not ok; malformed line → not ok; duplicate → not ok; exit 0 with no results → not ok.

Evidence that the runner defects are fixed: R-1 (§2) failed with runner exit 1 and `node --test` exit 1 because of 2 FAIL and 1 XPASS; the self-tests above pass in every run (stage "self-tests (pure)").

## 8. REV-014 — Fixture integrity

Summarised here; details in `15`.
- A failed folder migration is no longer recorded as applied unless independent postconditions prove its effect. `saas_phase249_attendance_locked_period_tenant` fails, and 4 of its 5 postconditions hold. The missing partial unique index is declared `qualify` (attendance) with a post-run proof that no locked period was created. The migration is **not** marked applied, and `migrate deploy` (B4) fails as a linked consequence.
- Fixture status `qualified`; each attendance result carries `qualifiedBy`.
- Modes A (pure `migrate deploy`), B (production-shaped) and C (diagnostic `db push`) are separate databases; only B is tested.
- No production equivalence is claimed. No migration and no Prisma schema was changed. Backlog in `15` §4.

## 9. SEC-27 — Authentication plan

`14` is a **proposal only**: verification before trust, purpose-bound tokens, full-token digest, atomic rotation, replay handling, revocation, disabled/deleted-user rejection, membership re-validation, safe handling of stored tokens (one-time re-login, BD-11), no insecure defaults in production, and a rollback strategy. **Nothing was implemented.** The SEC-27 mechanism description in `04` and `10` was reduced to the defect class, without reproduction detail.

## 10. New findings in this slice

| ID | Severity (proposed) | Finding | Evidence |
|---|---|---|---|
| **SEC-33** | High | Stage approval gate bypass: `PATCH /workflows/progress/:id` (status `COMPLETED`) has no approval check; once the source stage is completed, `advance` skips the gate | `WF-APPROVAL-BYPASS-COMPLETE-01`; `pipeline.service.ts` `updateProgress` / `advanceToStage` |
| **SEC-34** | Medium | `updateStage` stores `approverUserIds` without checking tenant membership, so a foreign user becomes an approver (combines with SEC-28) | `WF-APPROVER-CONFIG-FOREIGN-01` |
| **FUNC-01** | Functional (not security) | `GET /workflows/unassigned-candidates` is shadowed by `GET /workflows/:id`; the "Assign candidate" picker cannot load in this build | `WF-PICKER-ROUTE-01` |
| SEC-09 L10 | (unchanged) | reclassified from "static" to **latent / unreachable over HTTP** | §2.1 |
| SEC-21 | (unchanged) | `deletedAt` mass-assignment on `PATCH /employees/:id` **reproduced**; `tenantId` is stripped | `EMP-MASS-DELETEDAT-01`, `EMP-MASS-TENANT-01` |

Qualifications of earlier PASS results found in this slice:
- `EMP-UPDATE-CROSS-01` (PASS): the `403` comes from the agency edit-grant gate, which also blocks same-tenant edits without a grant. The invariant (foreign row unchanged) holds, but this is not evidence of a tenant check.
- `WF-APPROVE-CROSS-01` (PASS): see §5.

## 11. Limitations
- Mode B is production-shaped, **not** production-equivalent (`15` §5).
- The HTTP suite runs with the pilot OFF and assumes the configuration listed in `09` §4.1. BD-02 (production values) is still open.
- Latent defects (L10) and endpoints that reject every request (`/attendance/bulk`, BD-42) cannot be exercised end to end.
- The egress guard covers Node processes only (§4).
- One sequential run (`--test-concurrency=1`); no load or timing-dependent tests (the refresh race in `14` P5 is future work).

## 12. Stop
Phase 1.0-R is complete. No application change was made. **Phase 1.1-A is not started.** It requires independent review of this slice and explicit product-owner authorization, including decisions BD-11, BD-02 and BD-43 (`14` §6).
