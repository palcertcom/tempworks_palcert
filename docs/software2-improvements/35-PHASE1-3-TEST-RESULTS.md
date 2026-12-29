# 35 — Phase 1.3 Test Results

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (PR #1: draft, open, unmerged) |
| Environment | Local disposable fixtures only: a dedicated PostgreSQL instance on loopback with synthetic data, the server in `NODE_ENV=production` with the tenant **pilot flags absent** (production setting), egress guard on. The DB harnesses of §4 ran on a second disposable loopback instance. No production system, credential or data was used |
| Related | `33` (review corrections), `34` (implementation), `36` (release gate), `30` (Phase 1.2 results) |

## 1. Security suite: counts

| Run | Manifest | PASS | XFAIL | FAIL | XPASS | SETUP / INFRA | OBSERVED | Exit |
|---|---|---|---|---|---|---|---|---|
| Phase 1.2 final (authorization baseline) | 358 | 336 | 11 | 0 | 0 | 0 | 11 | 0 |
| Package A runs c2, c3 (REV-038 / 039 / 040 / 042; manifest growing to 382) | 382 at c3 | 356 (c2), 360 (c3) | 11 | 0 | 0 | 0 | 11 | 0 |
| Package B, run c4 (code complete; old expectations) | 410 | 386 | 0 | **2** | **11** | 0 | 11 | 1 |
| **Package B final, run c5** (11 expectations removed, 2 test corrections) | **410** | **399** | **0** | **0** | **0** | **0** | **11** | **0** |

Run c5 reconciles exactly: 410 declared, 410 executed, none missing, none unexpected, no duplicates. Self-tests: pure 77 pass / 0 fail / 5 skipped; live 14 pass / 0 fail. Fixture status `qualified` (attendance qualified by `saas_phase249_attendance_locked_period_tenant`; post-run check clean). Migration-path facts are unchanged (`prisma migrate deploy` on an empty database stops at `profile_notes`; Mode B builds the production-shaped fixture).

**Command** (from `backend/`; about 7 minutes):

```bash
npm run build && node test/security/lib/manifest.mjs --write && env -i PATH="$PATH" HOME=/root node test/security/run.mjs
```

### 1.1 Run c4: the two FAILs (test corrections, not product defects)

| Test | Observation | Classification | Correction |
|---|---|---|---|
| `CP-OWN-01` | `PATCH /company-profiles/:id` with `deletedAt` returned 200 | **Test expectation error.** The allowlist drops unknown keys (the same semantics as the global whitelist pipe; the UI echoes `id` / timestamps). `deletedAt` was **not** written | The test now asserts the security invariant (`deletedAt` unchanged, `FIELD_NOT_WRITABLE`), that an allowed field next to the unknown key is written, and that a wrongly typed known field is refused (400). No assertion was weakened: the original test's real invariant (protected column not writable) is asserted explicitly |
| `LOG-DETAIL-CROSS-01` | 404 for a tenant-B audit entry, but the body contained the id | **Test expectation error.** The 404 echoes the id the caller itself sent. No content of the entry was returned | The test asserts 4xx and that the entry's content (subject id, author email) is absent |

### 1.2 Expected failures removed (XPASS observed in c4, PASS in c5)

| Test | Finding | Fix |
|---|---|---|
| `NOTIF-FANOUT-CROSS-01`, `NOTIF-FANOUT-OWNER-01` | SEC-06 | `7c94bf9` |
| `NOTIF-READ-CROSS-01` | SEC-29 | `7c94bf9` |
| `NOTIF-PREFS-MASS-01` | SEC-25 | `7c94bf9` |
| `REP-PREVIEW-CROSS-01`, `REP-RUN-CROSS-DATA-01` | SEC-08 | `871542b` |
| `ATT-CREATE-CROSS-01`, `ATT-BULKAPPLY-CROSS-01` | SEC-10 | `2d8aed5` |
| `ATT-INVALID-DATE-01` | SEC-22 | `2d8aed5` |
| `LOG-LIST-CROSS-01` | SEC-30 | `de3ea20` |
| `EMP-MASS-DELETEDAT-01` | SEC-21 | `b56fb9f` |

Every entry was removed only after its invariant passed in the full run, with a comment in `expectations.mjs`. **No XFAIL remains. Zero XFAIL is not complete security** (`36`).

### 1.3 The 11 OBSERVED decision probes (unchanged; decisions pending)

`BD06-GLOBAL-TEMPLATE`, `BD06-L12-PLATFORM-TENANT-FILTER`, `BD07-PERMISSION-REVOKE`, `BD08-PLATFORM-NOTIFICATIONS`, `BD09-DOC-MISMATCH`, `BD09-DOC-NULL-TENANT`, `BD09-WF-ASSIGNMENT-MISMATCH`, `BD30-PRIVATE-NOTE-VISIBILITY`, `BD31-REQUIRES-APPROVAL-NO-APPROVERS`, `BD32-NOTE-AUTHOR`, `BD42-ATT-BULK-UPSERT`. They record today's behaviour for a pending decision; they are not passes or failures.

## 2. New tests in Phase 1.3 (52)

| File | Tests | Positive controls | Negative / isolation dimensions |
|---|---|---|---|
| `19-tenant-aggregation-platform-actions` | 16 | `AGG-DEFAULT-SESSION-01`, `AGG-PLATFORM-01`, own-tenant parts of each test | Three tenants, differing roles per tenant, revoked membership, live revocation, narrowing selection, pagination, exports, unsupported aggregation, explicit mutation tenant, platform levels per operation, mixed-tenant bulk |
| `20-confidential-responses` | 4 | Public logo returned; stored note text unchanged | Free text, audit nested JSON, logo holding a confidential locator, historical host |
| `21-workflow-approval-concurrency` | 4 | Each test proves the competing action succeeds when it should | Approval after close, duplicate decisions, revocation vs advance, configuration change vs decision / advance (deterministic: lock held by the test) |
| `22-notification-isolation` | 7 | Own read / unread, valid preference persisted, round trip | Row and outbox recipients, third tenant, tenant role, removed membership, workflow members, cross-tenant unread, mixed bulk, invalid preferences |
| `23-package-b-isolation` | 21 | `REP-JOIN-SAME-01`, `CP-OWN-01`, `CP-OWNER-B-01`, `LOG-PLATFORM-01`, own export / profile / permit / visa updates | Joined report child rows, filter widening, Excel export, counts, invalid date list and range, month reset, foreign export profile, job-type / permit / visa mass assignment, company profile cross-tenant, audit stats / detail / export / `userId` and `?tenantId=` widening / NULL-stamped rows |
| `selftest/confidential-locators` | 10 shapes | — | Component level (arrays, recursion limit, error payloads, export rows) |

Dimensions required by the authorization and where they are covered: tenant (all files), role in tenant (`AGG-*`, `NOTIF-TENANT-ROLE-01`), membership status (`AGG-REVOKED-01`, `AGG-REVOKE-LIVE-01`, `NOTIF-TENANT-ROLE-01`), platform level (`PA-ACTION-*`, `LOG-PLATFORM-01`), concurrency (`REV042-*`), validation (`NOTIF-PREFS-*`, `ATT-*-INVALID-*`, `CP-OWN-01`), export / count / pagination (`AGG-*`, `REP-*`, `LOG-EXPORT-*`).

## 3. Other gates

| Check | Command (directory) | Result |
|---|---|---|
| Backend type check | `npx tsc --noEmit -p tsconfig.json` (`backend/`) | **0** |
| Backend build | `npm run build` (`backend/`) | **0** |
| Frontend build | `npm run build` (root) | **0** (existing chunk / dynamic-import warnings only) |
| Contracts regression harness | `npx ts-node scripts/contracts/contracts-sync-harness.ts` (`backend/`) | **0**: 34 passed, 0 failed |
| SaaS validation | `npm run -s saas:validate` (`backend/`) | **0**: all 6 suites passed |
| Runner and fixture self-tests | part of the runner | pure 77 / 0 (5 skipped), live 14 / 0 |
| Isolated S3 verification | `node test/security/s3/s3-synthetic-verification.mjs --moto <moto_server>` (`backend/`; moto in a scratch venv, test tool only) | **7 PASS**, 0 FAIL, 0 NOT_VERIFIABLE |
| Static checks (26 root scripts incl. the `i18n:check` aggregate) | `npm run -s <check>` (root) | The **same 8 failures as the baseline**: `i18n:check-keys`, `i18n:check-backend`, `i18n:check` (aggregate), `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`. **Output identical** to the Phase 1.2 final state (`87311a8`), compared file by file in a temporary worktree, after one correction (below) |
| Dependency audit | `npm audit --json` / `--omit=dev` (root and `backend/`) | Unchanged: root 12 (runtime 3), backend 60 (runtime 43); no change made (`11` §6) |

**Static-check delta found and corrected.** `tenant-filter:check` reported 3 additional failures (ApplicantsList, CandidatesList, EmployeesList "not wired") since `f72c0f3`: the check matched the literal `useSuperUserTenantFilter()`, and REV-038 calls the hook with `{ aggregate: true }`. The wiring was intact. The check's pattern now accepts an options object; the other two requirements (`TenantFilterSelect`, `applyToParams`) are unchanged (`350a997`). Classification: **obsolete source check**, not a regression. The Package A gate of this phase had not compared static-check output with the baseline; this run does.

**Not executed (and why).**
- `npm run lint`: no ESLint configuration in the repository (`07` §2).
- An S3 run against a real provider bucket: no isolated bucket with disposable credentials (`36` §3 step 1 is an operator task).
- HTTP isolation tests for finance, vehicles, workshops, maintenance and job ads: outside the authorised scope (`36` SEC-03 residue).
- Scheduled (cron) notification jobs end to end: they share the tested audience helpers but were not triggered by time in the fixture.
- DB harnesses other than those listed in §4 (documents, finance and others): outside the scope. Attendance and audit-log legacy harnesses were run but not updated (§4.3).

## 4. DB harnesses (REV-043)

**Environment.** A second disposable PostgreSQL 16 instance on `127.0.0.1:54400` (database `tw_wf_fixture`, classified `SAFE_CLONE` by the harness guard), built with `prisma db push` + `seed` + `seed:dummy`, cloned from a template before each run; stopped and deleted afterwards. The security-suite instance was not touched. `backend/reports` (regenerated by every harness run) was restored after each run and is not committed. Commit: `fed807d`.

**Mechanism.** "Pilot off" calls now run inside the real `WorkflowPrincipalInterceptor` with a principal the auth layer would produce: a tenant principal (session tenant, BD-05) or a platform principal whose authority comes only from a `platform_admins` row (BD-01). A shared helper (`scripts/saas/phase2/lib/workflow-harness.ts`) builds the principal frames and applies each harness's own fixtures, with tenants A / B pinned to the fixture tenants instead of "the first two tenants by name". Every changed expectation carries a `Phase 1.3 REV-043 (BD-xx)` comment at the case.

### 4.1 Workflow / pipeline harnesses (in scope; updated)

| Harness (`npm run …`) | Before (exit, pass / total) | After (exit, pass / total) |
|---|---|---|
| `saas:phase261-pipeline-equivalence` | 1, 11 / 12 | **0, 12 / 12** |
| `saas:phase261-pipeline-isolation` | 1, 7 / 12 | **0, 12 / 12** |
| `saas:phase262-pipeline-mutation-isolation` | 1, 13 / 17 | **0, 17 / 17** |
| `saas:phase263-workflow-config-isolation` | 2, aborted in setup (`TENANT.MUTATION_TENANT_REQUIRED`) | **0, 19 / 19** |
| `saas:phase2-workflow-equivalence` | 3, aborted (`WORKFLOW.STAGE_NOT_FOUND`) | **0, 12 / 12** (one case added) |
| `saas:phase2-workflow-isolation` | 3, aborted (`WORKFLOW.STAGE_NOT_FOUND`) | **0, 11 / 11** |
| `saas:phase2-workflow-mutation-equivalence` | 3, aborted (`EMPLOYEE.NOT_FOUND`) | **0, 11 / 11** |
| `saas:phase2-workflow-mutation-isolation` | 3, aborted (`EMPLOYEE.NOT_FOUND`) | **0, 11 / 11** |

All eight pass on a fresh database and when run back to back on the same database. To separate setup errors from behaviour changes, the **original** versions of the four `phase2-workflow-*` harnesses were also run on a database holding only their fixtures: equivalence 5 / 11, isolation 9 / 11, mutation-isolation 9 / 11, mutation-equivalence aborts at case 1 (no principal). The aborts were therefore fixture errors; the remaining failures are the intentional changes below. **No regression was found.**

### 4.2 Changed expectations, authorising decision and classification

| Harness / case | Was | Now | Classification | Authority |
|---|---|---|---|---|
| pipeline-equivalence 4 | pilot ⊂ no-principal "union" | no principal → 0 rows; pilot ⊂ platform-principal view (ids and count) | intentional | BD-05, BD-01 |
| pipeline-isolation 1, 8 | every row stamped A | stamped A, or NULL-stamped with an owner in A | intentional | BD-05, `28` §2 (owner-derived, read time only; BD-09 not invoked) |
| pipeline-isolation 3 | A excludes the NULL row | A sees its NULL-stamped row; **B never does** (new check) | intentional | BD-05, `28` §2 |
| pipeline-isolation 5 | A active count 2 | 3 (the owner-derived row); B count unchanged | intentional | BD-05, `28` §2 |
| pipeline-isolation 9 | pilot off returns the union (B and NULL) | no principal → 0; tenant-A principal: B hidden, A's NULL row visible, nothing foreign | intentional (stricter) | BD-05 |
| pipeline-mutation-isolation 1, 2 | no-principal read returns rows / all stamped A | no principal → 0; tenant-A reads ≥ 2 rows, none foreign | intentional | BD-05 |
| pipeline-mutation-isolation 12 | A cannot mutate its NULL-stamped row | B refused (`ASSIGNMENT_NOT_FOUND`); A passes the tenant gate | intentional | BD-05, `28` §2 |
| pipeline-mutation-isolation 17 | every create spreads `tenantData()` | every create writes `tenantId: assignmentTenant` derived from the candidate; `TENANT_MISMATCH` refused | obsolete source check (replaced) | BD-03 |
| workflow-config-isolation setup | relied on another harness's fixture | applies `phase261` itself | fixture error | — |
| workflow-config-isolation 1 | pilot off, no principal: create with `tenantId = null` | no principal → 403 `TENANT.MUTATION_TENANT_REQUIRED`, nothing written; tenant A stamped A; `null` kept only for a platform principal with no tenant selected (`31` §2; BD-06 not decided here) | intentional | BD-03, BD-05 |
| workflow-config-isolation 9, 12, 15, 16 | change to a global template → 404 | 403 `WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY`, **template verified untouched** | intentional (stricter) | BD-01, `28` §6 |
| workflow-config-isolation 19 | create spreads `tenantData()` | create spreads `tenantStamp` from `mutationTenant()` → `requireMutationTenant` | obsolete source check (replaced) | BD-03 |
| phase2-workflow-* setup (4 harnesses) | "first two tenants by name"; fixtures absent | fixtures `phase2171`, `phase220`, `phase226` applied; tenants pinned | fixture error | — |
| workflow-equivalence | baseline = no-principal "legacy" | baseline = platform-principal view; new case: no principal fails closed on every tenant-owned read | intentional | BD-01, BD-05 |
| workflow-isolation 10 | pilot off returns the union (2 / 2) | no principal 0; tenant A exactly 1 employee / 1 permit; platform sees both (totals equal the DB) | intentional (stricter) | BD-05, BD-01 |
| workflow-isolation 11, workflow-mutation-isolation 11 | old source patterns (`employee: { tenantId`, `...t`, `legacyPrisma.employeeStage.upsert`) | current patterns (`personWhere`, `employeeStageWhere`, `stampedViaEmployeeWhere`, `visaWhere`, transactional upsert) plus policy `scope()` and owner-stamp checks | obsolete source check (replaced, extended) | — |
| workflow-mutation-equivalence 1 | legacy update with no principal | tenant-A principal; no principal refused, row unchanged | intentional | BD-03, BD-05 |
| workflow-mutation-equivalence 5, 8 | legacy create → `tenantId NULL` | `tenantId` = owner tenant A; no principal refused, no row written | intentional | BD-03, BD-05 |
| workflow-mutation-isolation 10 | pilot off: update on B's permit succeeds ("gate disengages") | refused with no principal and for tenant A; row unchanged | intentional (the old expectation recorded the insecure behaviour) | BD-05 |
| notifications-equivalence / -isolation (`markAsRead`) | `markAsRead(id)` | `markAsRead(id, recipient)`; refusal still asserted in both modes | intentional (signature) | SEC-29 |

No case was removed and no assertion was reduced; four expectations that encoded the old insecure behaviour ("union", "gate disengages", NULL stamp on create) became fail-closed assertions.

### 4.3 Other legacy harnesses (information only; not edited)

These are outside the workflow / pipeline scope of REV-043. They were run at `aef7776` (before Package B) and now:

| Harness group | Before → now | Classification |
|---|---|---|
| Attendance (equivalence, isolation, mutation-isolation, lock-period) | 12/12, 12/12, 17/17, 12/13 → all abort with `ATTENDANCE.CALLER_REQUIRED` | **intentional** (SEC-10; BD-03, BD-05): about 25 mutation calls pass no caller and case 1 expects an unstamped create. Not a small fix; recorded as follow-up (`36` §5) |
| Audit-log reads (read-equivalence, read-isolation, rbac-tenant-binding, export-csv) | 14/14, 10/10, 15/15, 17/17 → 8/14, 5/10, 11/15, 11/17 | **intentional** (SEC-30; BD-05: no session scope → count 0; BD-01: rbac 10 / export 12 expected a role-name global read) |
| Audit-log HTTP (http-endpoints, rate-limit, envelope) | 18/18, 17/17, 17/17 → abort (404 / 403 "requires a selected tenant") | **intentional** (SEC-30; BD-05) |
| notifications-equivalence | 8/11 at both commits (cases 5, 7, 10) | **fixture error, pre-existing** (`phase210` fixture not applied; does not load on the current schema) |
| notifications-isolation | aborts at both commits (invalid event key) | **fixture error, pre-existing** |
| audit-log-tenancy | 3/8 at both commits (7/8 with fixtures; case 1 already out of date at `4a90a8d`) | **fixture error / obsolete expectation, pre-existing** |
| Reports equivalence / isolation / validate, rollout rehearsal, retention preview / enforce / hard-delete, runbook check, attendance-audit backfill | unchanged (all pass; reports-equivalence 1 skipped) | no divergence |

No divergence in this group is a regression: every changed result is a refusal or an empty result where the old harness expected cross-tenant or unscoped access.

**Disposable PG commands** (for reproduction; paths are scratch paths):

```bash
initdb -D $P/data -U postgres --auth=trust -E UTF8   # as the postgres user
pg_ctl -D $P/data -o "-c listen_addresses=127.0.0.1 -p 54400 -k $P/sock" -w start
createdb -h 127.0.0.1 -p 54400 -U postgres tw_wf_fixture
# backend/: DATABASE_URL=postgresql://postgres@127.0.0.1:54400/tw_wf_fixture NODE_ENV=development
npx prisma db push --accept-data-loss && npm run seed && npm run seed:dummy
createdb -h 127.0.0.1 -p 54400 -U postgres -T tw_wf_fixture tw_wf_seedbase_fixture   # template, reset before each run
pg_ctl -D $P/data -m fast -w stop && rm -rf $P
```

## 5. Baseline failures vs new failures vs fixture limitations

| Category | Items |
|---|---|
| Baseline failures (unchanged) | 8 static checks (identical output); `prisma migrate deploy` on an empty database (`profile_notes`); `npm audit` totals |
| New failures introduced by Phase 1.3 | **None** in the security suite, builds, type check, contracts, SaaS validation, S3 verification or static checks (one static-check false failure corrected, §3) |
| Intentional divergences not yet reflected in a harness | Attendance and audit-log legacy DB harnesses (§4.3): they expect unscoped / caller-less access that SEC-10 / SEC-30 removed |
| Fixture limitations | No provider bucket; local storage driver for the HTTP suite; cron jobs not time-triggered; DB harness fixtures differ from the HTTP fixture (§4); pre-existing notification / audit-log-tenancy harness fixture errors (§4.3) |

## 6. Known untested paths (honest list)

- Transition condition C3 (target stage not in workflow / inactive) and the refusal paths of C7, C8, C9 have no dedicated test (`33` §5); they are unchanged code.
- `POST /attendance/bulk` cannot be exercised (BD-42; its DTO strips `records`).
- Notification scheduled vehicle checks (agency-scoped) and expiry tiers run from cron; covered through the shared audience helper only.
- Report sources other than documents / employees + documents / employees are covered by the shared predicate code, not by one test per source.
