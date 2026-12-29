# 86 — Phase 7A-RBAC: Final Engineering Report

**Authorization:** "TempWorks: Phase 7A-RBAC — Authorized Final Authorization Compatibility and Engineering Closure", 2026-12-06. The seventeen approvals are recorded verbatim in `80`.
**Branch:** `claude/tempworks-software2-improvements`. PR #1 is open, draft and unmerged.
**Starting HEAD:** `9779e19`. **Final code HEAD:** `3afca7f`; after the REV-082 final bounded correction (2026-12-07, §10): **`2de4c0b`**. **Final HEAD (docs and evidence):** the commit that adds this text (documentation and evidence only; no code). A commit cannot record its own CI result: the check runs of that exact commit are recorded in the PR description and the final report.
**Scope:**
- Local, synthetic environments only.
- Nothing was deployed, merged, migrated, synchronized or granted in production.
- Production was not inspected.
- No real e-mail was sent, and no real financial transaction was executed.

This report separates two things:
- **verified behaviour:** local evidence on the final code;
- **proposed future operational work:** Phase 7B / 7C. Proposed work is labelled as a proposal.

## 1. Outcome

**ENGINEERING_READY_FOR_PHASE_7B** — confirmed after REV-082 (§10). Every §11 criterion is met with local evidence on the final code (§5), and GitHub Actions succeeded on the final code HEAD (§4). This outcome authorizes nothing in production: Phase 7B needs its own authorization (§8), and every operational gate stays open (§7.2).

## 2. Status of the seventeen approved decisions

| # | Decision | Status | Implementation | Evidence |
|---|---|---|---|---|
| 1.1 | D-07 / REV-078 safe permission management | IMPLEMENTED, VERIFIED_LOCALLY | P1 – P6 in `permission-core.cjs`; explicit catalog; read-only `db:sync-permissions`; local-only change-set tool; history table (release migration 14); every legacy writer refused | `82`; A7 16/16 (A7-1 – A7-16, P3, history table, pre-D-07 negative control) and canonical CHECK 6/6; restore drill C11 (`70` §6); NC-45, NC-31, NC-32, NC-42 |
| 1.2 | S-1 own account | IMPLEMENTED, VERIFIED_LOCALLY | `OwnAccount` policy for `/users/me*`, profile, preferences and photo; field allowlist; one preference validator | `83` §1; `P7AR-S1-*`; browser P7ARBR-01/02 |
| 1.3 | D-01 tenant membership management | IMPLEMENTED, VERIFIED_LOCALLY | `tenants:manage-members`; System Admin role + permission + tenant scope; platform level by method; advisory lock per tenant; no self-change; last active administrator protected; audit in the transaction | `83` §2; `P7AR-D01-*` (13); NC-35, NC-36 |
| 1.4 | D-03 atomic user creation | IMPLEMENTED, VERIFIED_LOCALLY | One assignment policy; one transaction per user (user, membership, role, agency, audit); bulk rows independent; `USER.*` codes | `83` §3; `P7AR-D03-*` (11) |
| 1.5 | D-02 default-role compatibility | IMPLEMENTED, VERIFIED_LOCALLY | Final matrix: 103 permissions, 263 default grants (`81` §2); declarations corrected; 252 gaps reconciled | `81`; `final-matrix.*`, `gap-reconciliation.*`; Profile B suite and browser (`84`) |
| 1.6 | R-01 agency creation | IMPLEMENTED | System Admin + `agencies:create` | `P7AR-R01-AGENCY-CREATE-01` |
| 1.7 | R-02 payroll lock | IMPLEMENTED | `attendance:lock`, explicit-only, re-checked in the transaction | `68-*` (7); `P7AR-E1-EXPLICIT-*`; NC-39 |
| 1.8 | R-03 HR financial access | IMPLEMENTED | HR receives `finance:read` only | reconciliation; finance tests |
| 1.9 | R-04 company profiles | IMPLEMENTED | `company-profiles:*`, tenant-owned rows | `P7AR-R04-*`, `CP-*` |
| 1.10 | R-05 restore | IMPLEMENTED | System Admin + `recycle-bin:restore` + permission on the original record | `P7AR-R05-*` |
| 1.11 | R-06 fleet | IMPLEMENTED | HR create/update; export and delete explicit; duplicate export decorators fixed | `P7AR-R06-FLEET-EXPORT-01` |
| 1.12 | R-07 recruiter attendance | IMPLEMENTED | Recruiter reads only | `P7AR-R07-*` |
| 1.13 | R-08 work permits and visas | IMPLEMENTED | Compliance `workflow:create` on the work-permit and visa routes only | `P7AR-R08-*` |
| 1.14 | R-09 finance documents | IMPLEMENTED | No `documents:*` for Finance on any surface, including the report sources that join documents | `P7AR-R09-*`; NC-40/41 |
| 1.15 | R-10 deletion requests | IMPLEMENTED | `applicants:request-delete`; atomic request; review queue scoped to the tenant (E4 finding) | `P7AR-R10-*` (9); NC-43; P7ARBR-10 |
| 1.16 | R-11 Read Only | IMPLEMENTED | Reviewed allowlist of 13 entries, enforced by the catalog validator | `P7AR-R11-*`; R-11 unit test |
| 1.17 | REV-079 – 081 | IMPLEMENTED (REV-080: proposal only, not activated) | Impact inventory; PlatformOnly composition by AND; transaction-time revalidation | `85`; `permission-impact-inventory.*`; `platform-only-composition.*`; `P7AR-REV081-*`, `P7AR-B4-*`, `P7AR-B6-*` |

## 3. Package outcomes

| Package | Outcome | Document |
|---|---|---|
| A: D-07 / REV-078 | Complete. The destructive synchronization is gone, and no command can reset production permissions. New definitions are granted to nobody. Custom grants and revocations are preserved, with history. Change sets are checksummed, fingerprinted and atomic, and run local-only. | `82` |
| B: REV-079 / 080 / 081, B4 | Complete. Impact inventory includes permission-only and service-level paths. PlatformOnly composes by AND (B1 defect fixed). Transaction-time authorization covers grants, platform levels and role changes. REV-080 remains a proposal and is not activated. | `85` |
| C: S-1, D-01, D-03 | Complete. The B4 D-03 failure was fixed with `USER.AGENCY_REQUIRED` and verified in the final run (§4). | `83` |
| D: D-02, R-01 – R-11 | Complete except one PENDING_BLOCKED pair (§7.1). 252 gaps reconciled. Declarations corrected. | `81` |
| E: acceptance | Profile A and Profile B fixtures; HTTP, browser and negative controls. Three real defects found and fixed (applicant by-id tenant scope, review-queue tenant scope, SPA review-queue method); restore drill C11 added. | `84`, this document |

**Permission definitions** (7 added, none removed or changed): `applicants:request-delete`, `attendance:lock`, `tenants:manage-members`, `company-profiles:read`, `company-profiles:create`, `company-profiles:update`, `company-profiles:delete`. `attendance:lock` joins `finance:bulk-create` as **explicit-only**.

## 4. Final gate (run of record)

`backend/scripts/ci/release-gate.sh all` ran on `3afca7f` with fresh fixtures (local disposable clusters, synthetic data). Sanitized evidence is in `evidence/phase7a-rbac/final-gate/`.

| Step | Result |
|---|---|
| 01 install, 02 backend tsc, 03 backend build, 04 frontend tsc, 05 frontend build | PASS (0 type errors in backend and frontend) |
| 06 static checks | PASS (all static checks) |
| 07 mutation bodies | PASS |
| 08 runner self-tests | PASS |
| 09 security suite, Profile A (explicit-grant fixture) | PASS: 814 declared / 814 executed; **811 PASS, 3 OBSERVED** (BD-09 probes); 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; live self-tests 14/14; 268 grants, sha256 `15d38b6f…` |
| 09b security suite, Profile B (genuine defaults) | PASS: 72 declared / 72 executed; **72 PASS**; 263 grants, sha256 `1d19d7e5…`, equals the approved defaults |
| 10 legacy harnesses | PASS: **22/22** (on the release schema). The R-02 lock-period harness was adapted first (§6) |
| 11 migrations (A7 permission safety, canonical schema, release path) | PASS: canonical CHECK 6/6; **A7 16/16** (A7-1 – A7-16, P3, history table, pre-D-07 negative control); release install + verify + status, re-install refused |
| 12 browser (phases 2, 3, 4, 5, 6, 7a, 7a-rbac) | PASS: **122/122** (14, 33, 19, 14, 17, 5, 20); 7a-rbac runs on Profile B, in English and Arabic / RTL |
| 13 backup / restore drill | PASS: **11/11** (C1 – C11); the RR-01 control is detected |
| 14 private storage | PASS: 5/5 (S1 – S5) |
| 15 dependency audit | PASS: no undocumented advisory. Open advisories are the documented residuals (D-04 / BD-14, `71` §1), unchanged by this package |
| 16 evidence | PASS |

**Negative controls** (separate run on the final code, before docs): NC-31 – NC-45 **15/15 CAUGHT** by assertion.
- Unmutated baselines are green: dist 74 tests, source 16, source copy 16.
- The authoritative `dist` is unchanged and the copies were disposed.
- Evidence: `evidence/phase7a-rbac/negative-controls/`. The per-control table is in `84` §5.

**GitHub Actions on the final code HEAD `3afca7f`:** release-gate workflow, all steps (01 – 16 and 9b) **success** on both events: push (run 47707410747, check run 146265032577) and pull_request (run 47707418904, check run 146265056628). The CI logs show the same results as the local run (Profile A 811 PASS, Profile B 72/72, legacy 22/22, browser 122/122). The earlier head `7c7faef` failed at step 10 (the legacy harness of §6); it is not counted. The final HEAD (this documentation commit) is checked separately; see the header.

**Release artifact hashes** (local build on `3afca7f`; nothing published): `backend/dist` tree `9ff087a5…` (1566 files), `backend/dist/src/main.js` `6ac6be3b…`, frontend `dist` tree `aad54dee…` (54 files). Full values: `evidence/phase7a-rbac/final-gate/artifact-hashes.txt`.

The first final-gate run (on `33c4644`) stopped at step 10: one legacy harness failed (§6). After the harness fix, the run above passed every step. No product code changed between the two runs.

## 5. Acceptance criteria (§11 of the authorization)

| # | Criterion | Met? | Evidence |
|---|---|---|---|
| 1 | D-07 implemented and tested | MET | A7 16/16 (gate step 11); `82` |
| 2 | Customized grants and revocations preserved | MET | A7-4/5/6/12; drill C11 |
| 3 | S-1 for all intended standard roles | MET | `P7AR-S1-*` on both profiles; P7ARBR-01/02 |
| 4 | D-01 authorized and atomic | MET | `P7AR-D01-*` (13), NC-35/36 |
| 5 | D-03 preserves membership integrity | MET | `P7AR-D03-*` (11), including `P7AR-D03-BULK-01` after the `USER.AGENCY_REQUIRED` fix |
| 6 | Every original D-02 gap reconciled | MET (1 pair PENDING_BLOCKED, fails closed; §7.1) | 252 rows, 0 problems; 1 PENDING_BLOCKED (§7.1) |
| 7 | Intentional denials effective | MET | 121 INTENTIONAL_DENIAL pairs unreachable by default (reconciliation check); Profile B suite |
| 8 | R-01 – R-11 within approved scope | MET | `81` §3 |
| 9 | REV-079 includes permission-only paths | MET | `85` §1 |
| 10 | REV-080 proposal only | MET | `85` §5 non-activation proof; C11: 0 override rows |
| 11 | REV-081 enforces combined platform requirements | MET | `P7AR-REV081-*`; composition report |
| 12 | No unresolved material default-role regression | MET | Profile B suite; browser 7a-rbac |
| 13 | No unauthorized permission expansion | MET | Every APPROVED_GRANT carries its approval; explicit-only never default; nothing granted to existing installations |
| 14 | Both fixtures pass | MET | Profile A 811 PASS + 3 OBSERVED of 814; Profile B 72/72; browser 7a-rbac 20/20 |
| 15 | Previous gates still pass | MET | §4: every step; legacy 22/22; browser 122/122 |
| 16 | New migration tests pass | MET | gate step 11: A7 16/16, canonical 6/6 |
| 17 | Backup / restore preserve authorization state | MET | drill 11/11, C11 (`70` §6) |
| 18 | Final HEAD CI succeeds | MET on the final code HEAD `3afca7f` (push and pull_request); the documentation-only final HEAD is checked separately (header) | §4 |
| 19 | Blockers documented | MET | §7, `76` |

## 6. Findings of this package that changed the product

| Finding | Fix | Regression |
|---|---|---|
| PlatformOnly composed by OR (a platform caller without the permission passed) | AND composition (REV-081) | `P7AR-REV081-*` |
| The reports source gate used the home role, not the selected tenant's | Resolve from the request principal | `85` §6 |
| `db:sync-permissions` restored revocations and removed custom grants, outside a transaction | Read-only report. Change sets only. | A7; NC-45 |
| D-03 row without an agency failed with a generic code | `USER.AGENCY_REQUIRED` before any write | `P7AR-D03-BULK-01` |
| R-09 indirect path: report sources joining documents | `reportSourceRequirements` | `P7AR-R09-REPORT-SOURCES-01` |
| R-06 duplicate export decorators let any reader export | One `vehicles:export` | `P7AR-R06-*` |
| Applicant by-id routes had no tenant predicate while the pilot was off (BD-05) | `ApplicantTenantInterceptor` | `P7AR-APPLICANT-TENANT-01`; NC-44 |
| Deletion-request review queue listed every tenant's requests while the pilot was off | Session-tenant predicate | `P7AR-R10-QUEUE-TENANT-01`; NC-43 |
| SPA read the review queue with `GET` (always empty) | SPA uses the declared `POST` | P7ARBR-10 |

Harness and gate corrections (no product change, no test weakened):
- the browser throttle spread;
- the source copies include the test fixture directory;
- the NC-30 → NC-45 identifier collision;
- the restore drill builds a customized source (C11);
- the report static-check windows were widened, with the same assertions, each re-proved to fail on mutation;
- the legacy lock-period harness (`saas:phase249-attendance-lock-period-isolation`) failed in the first final-gate run and on CI for `7c7faef` (`AUTH.TENANT_ACCESS_REVOKED`). Cause: R-02 re-checks the lock actor inside the transaction, and the harness locked as a synthetic principal with no user, which no longer holds (correct, fail-closed product behaviour). Fix (`3afca7f`, harness only): lock management runs as a real lock-role user of the fixture agency (a synthetic HR Manager on the disposable harness database). A new case 0 proves that without the explicit `attendance:lock` the lock is refused (`AUTH.CAPABILITY_REVOKED`) and nothing is written; the explicit grant is then made as a documented fixture grant on that disposable database only and removed before exit. Cases 6 and 13 now require the specific refusal (404 `ATTENDANCE.LOCK_NOT_FOUND`, 409 `ATTENDANCE.PERIOD_ALREADY_LOCKED`) instead of any error. Result 14/14; every isolation assertion unchanged.

Details: `84` §6 and the commit messages.

## 7. Remaining blockers

### 7.1 Engineering

| Item | State |
|---|---|
| HR `GET /contracts/settings/document-types` (`settings:read`) | PENDING_BLOCKED: global platform configuration (BD-48); no approved decision names it. Fails closed. |
| Deletion-request status read for the submitter | BLOCKED: no read exists, and adding one is new functionality. |
| Procurement declarations: permission-only at the route, role-gated in the policy | Recorded; the narrower rule is effective; no exposure. |
| ~~D-01 residual: `/users/:id` deactivation and role change do not take the membership lock~~ | **Corrected by REV-082** (§10, `83` §5): deactivation, soft deletion, role change and agency reassignment run under the D-01 lock with the canonical invariant. |
| Deliberate global revocation of `tenants:manage-members` from System Admin (Roles UI or change set) can leave companies without an administrator | Not refused, not restored; impact computed and audited; local-only impact report. **PD-REV082-01 pending** (`83` §5.5). |
| D-04 residual major dependency upgrades | Pending; no reachable high or critical advisory. |
| Legacy lock-period harness locked as a synthetic principal | Fixed in the harness (`3afca7f`, §6); 14/14. Not a product defect. |

### 7.2 Operational (unchanged by this package; `76` §3)

Production:
- revision, configuration (BD-02) and migration history;
- release migrations (including the new release migration 14);
- current grants and the reviewed change sets (`74` §1A).

Data and storage:
- BD-09, BD-44, BD-45 reports;
- backfills and reconciliations;
- SEC-16 conversion, provider and CDN.

Process:
- backups;
- staging rehearsal (`75`, now R1 – R17);
- UAT;
- release authorization.

### 7.3 Pending decisions (§12 of the authorization)

- BD-02, BD-09, BD-44.
- D-04.
- Membership override precedence and activation (proposal `85` §5).
- PD-REV082-01: whether a deliberate global revocation of `tenants:manage-members` that would leave a company without an administrator must be refused, or allowed with its impact recorded (current behaviour); recovery of a company without an administrator (`83` §5.5). The extension of D-01 to user administration is no longer pending: REV-082 applied it.
- Tenant-specific role grants.
- New authorization exceptions.
- Historical global payroll locks.
- Retention and physical destruction.
- Procurement transitions and notifications.
- Workflow reopening.
- Appointment catalogue and agency access.
- Bonus and payroll-exempt finance types.
- Other deferred features.

The three BD-09 probes remain OBSERVED.

## 8. Proposed Phase 7B authorization (proposal only; not executed)

> **Phase 7B — read-only operational assessment.**
> Execute `74` items 1 – 36 against production:
> - with a database role that has `SELECT` only, inside `BEGIN READ ONLY` transactions;
> - with read-only provider and CDN console access;
> - without secret values.
>
> Items 22 and 36 run against an isolated **restored copy** of the latest backup, at a location the authorization names.
>
> Deliver sanitized evidence: counts, identifiers, fingerprints. Also deliver the reviewed per-role difference analysis and the **draft** production change sets (`74` item 33) for separate approval.
>
> **Excluded:**
> - any migration, backfill or grant;
> - any change-set application or permission synchronization;
> - assigning historical accounts to tenants;
> - ACL or CDN changes, deployment, staging provisioning;
> - e-mail, financial transactions.

## 9. Engineering decision

**ENGINEERING_READY_FOR_PHASE_7B.**

- All seventeen approved decisions are implemented and verified locally (§2). REV-080 is, as approved, a proposal only and is not activated.
- All nineteen §11 criteria are met (§5). The final gate passed every step on `3afca7f`, and GitHub Actions succeeded on that commit for push and pull_request.
- REV-082 (§10): the final gate passed every step on the corrected code `2de4c0b` (Profile A 825 + 3 OBSERVED of 828, Profile B 86/86, NC-31 – NC-47 17/17 CAUGHT), and GitHub Actions succeeded on that commit for push and pull_request.
- The open engineering items (§7.1) are recorded with their exact blockers. Each fails closed or is a documented residual; none needs a change to the seventeen approvals:
  - the HR document-type settings read is PENDING_BLOCKED on BD-48 (global platform configuration);
  - the deletion-request status read for the submitter is new functionality;
  - the `/users/:id` residual is **closed by REV-082** (§10); what remains is PD-REV082-01, a product-owner decision about deliberate global revocations, which engineering did not decide (§7.3).
- This is not a production GO. No production system was accessed. Phase 7B (§8) is a proposal and was not started.

## 10. REV-082 — final bounded correction (2026-12-07)

The reviewer provisionally accepted Phase 7A-RBAC subject to REV-082. REV-082 completes the already approved D-01 protection; it authorizes no new business policy, and none was added. Design, transaction order, deadlock review and the bounded review of indirect paths: `83` §5.

### 10.1 Completed corrections (code `2de4c0b`)

- **One canonical policy:** `backend/src/tenants/tenant-admin-invariant.ts` (D-01 lock, unchanged administrator definition, invariant, impact report). `TenantsService` uses it; its behaviour is unchanged.
- **User administration:** `PATCH /users/:id` (status suspension / deactivation, role change, agency reassignment) and `DELETE /users/:id` (soft delete) run in one transaction: D-01 locks of every related tenant in ascending order → user row locks in id order → actor re-validated → target re-read → mutation → invariant for every tenant the target stops administering → audit with `tx` → commit. Session revocation (`refreshToken = null`) and the `SESSIONS_TERMINATED` audit are preserved. A multi-tenant administrator is protected in each company.
- **Foreign company:** a target of another company is 404 `USER.NOT_FOUND`; a reassignment into another company's agency is 403 `AGENCY.CROSS_TENANT` (the rule of the `/users/:id` sub-resources).
- **Agency override of `tenants:manage-members`** (set / remove): one transaction with the company's lock, actor re-validation and the invariant.
- **Global revocation (Roles UI):** not refused and not restored; the companies it leaves without an administrator are computed in the same transaction and written to the role audit row. Change sets: a local-only, always-rolled-back impact report (`scripts/permissions/administration-impact.ts`). No change set was applied.
- Not added: automatic replacement administrators, recovery accounts, platform bypasses, schema, activation of `membership_permission_overrides`.

### 10.2 Residual policy decisions (not decided by engineering)

- **PD-REV082-01** (new): refuse, or allow with recorded impact (current), a deliberate global revocation of `tenants:manage-members` that leaves companies without an administrator; recovery of such a company (`83` §5.5, `08`).
- Still pending and unchanged: HR access to the global contract document-type mapping (BD-48); the deletion-request status read for the submitter; membership override activation and precedence (`85` §5); D-04 residual major dependency upgrades; every other decision of §7.3.

### 10.3 Gate of record on `2de4c0b`

`backend/scripts/ci/release-gate.sh all` ran on `2de4c0b` with fresh fixtures (local disposable clusters, synthetic data). Sanitized evidence: `evidence/phase7a-rbac/rev-082/final-gate/`. The REV-082 negative controls: `evidence/phase7a-rbac/rev-082/negative-controls/`.

| Check | Baseline (`3afca7f`, §4) | REV-082 (`2de4c0b`) |
|---|---|---|
| 01 – 05 install, type checks, builds | PASS | PASS (0 type errors) |
| 06 static checks | 27/27 | **27/27** |
| 07 mutation bodies, 08 runner self-tests | PASS | PASS (pure 181/181, live 14/14) |
| 09 Profile A (explicit-grant fixture, 268 grants, `15d38b6f…`) | 814 executed: 811 PASS, 3 OBSERVED | **828 executed: 825 PASS, 3 OBSERVED** (BD-09 probes); 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED. +14 `P7AR-REV082-*`, all PASS |
| 09b Profile B (genuine defaults, 263 grants, `1d19d7e5…` = approved defaults) | 72/72 | **86/86** (+14 `P7AR-REV082-*`) |
| 10 legacy harnesses | 22/22 | **22/22** |
| 11 migrations: canonical CHECK, A7 permission safety, release path | 6/6, A7 16/16 | **6/6, A7 16/16**; release install + verify + status; re-install refused |
| 12 browser (2, 3, 4, 5, 6, 7a, 7a-rbac) | 122/122 | **122/122** (14, 33, 19, 14, 17, 5, 20) |
| 13 backup / restore drill | 11/11 | **11/11** (C1 – C11; RR-01 control detected) |
| 14 private storage | 5/5 | **5/5** |
| 15 dependency audit | no undocumented advisory | **no undocumented advisory** (D-04 / BD-14 residuals unchanged) |
| 16 evidence | PASS | PASS |
| Negative controls (disposable build copies) | NC-31 – NC-45 15/15 | **NC-31 – NC-47 17/17 CAUGHT** (new NC-46, NC-47; NC-35 / NC-36 re-pointed); unmutated baselines green (dist 88, source 16, source copy 16); authoritative `dist` unchanged |

**GitHub Actions on the code HEAD `2de4c0b`:** release-gate workflow **success** on push (run 47746579984) and pull_request (run 47746588893). The final HEAD (the documentation commit that adds this text; no code) is checked separately: PR description and final report.

**Release artifact hashes** (local build on `2de4c0b`; nothing published): `backend/dist` tree `042aa35d…` (1572 files), `backend/dist/src/main.js` `6ac6be3b…` (unchanged), frontend `dist` tree `aad54dee…` (54 files, unchanged). Full values: `evidence/phase7a-rbac/rev-082/final-gate/artifact-hashes.txt`.

### 10.4 Revised engineering determination

**ENGINEERING_READY_FOR_PHASE_7B** (unchanged; the REV-082 condition is met). The D-01 residual of §7.1 is closed in code and verified on both profiles, under concurrency and with negative controls. PD-REV082-01 and the other decisions of §10.2 remain pending; none blocks Phase 7B (a read-only assessment), and none was decided by engineering. This is not a production GO. Phase 7B was not started; nothing was merged, deployed, migrated, synchronized, backfilled or applied.


## 11. PD-REV082-01 closure and Phase 7B (2026-12-07)

The product owner approved PD-REV082-01 and P7B-READ-ONLY (`87`, verbatim).

- **PD-REV082-01** (the residual of §10.2) is implemented on `5864a0a`: global revocations that would remove a company's last authorized administrator are refused on the Roles UI and on change sets, in-transaction and coordinated (`88`). The "impact recorded" behaviour of §10.1 (fifth bullet) is **superseded**; its evidence stays as a historical record. Recovery of companies without an administrator remains pending.
- **Gate of record on `5864a0a`:** every step PASS; Profile A 837 + 3 OBSERVED of 840; Profile B 98/98; A7 21/21; browser 122/122; drill 11/11; NC-31 – NC-50 (`94` §2).
- **Phase 7B:** BLOCKED by access (`89`); nothing observed, nothing changed.

Determination: **ENGINEERING_READY_FOR_PHASE_7B** (unchanged) and **PHASE_7B_BLOCKED**. Final report: `94`.
