# 30 — Phase 1.2 Test Results (Packages A and B)

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (PR #1: draft, open, unmerged) |
| Environment | Local disposable fixture only: dedicated PostgreSQL instance on loopback, synthetic data, server in `NODE_ENV=production` with the tenant **pilot flags absent** (production setting), egress guard on. No production system, credential or data was used |
| Related | `27` (storage corrections), `28` (workflow implementation), `29` (path matrix), `31` (decisions), `32` (images and responses) |

## 1. Security suite: counts

| Run | Manifest | PASS | XFAIL | FAIL | XPASS | SETUP / INFRA | OBSERVED | Exit |
|---|---|---|---|---|---|---|---|---|
| Phase 1.2 starting baseline (authorization) | 291 | 234 | 39 | 0 | 0 | 0 | 18 | 0 |
| **Package A gate** | 337 | 290 | 35 | 0 | 0 | 0 | 12 | 0 |
| Package B, run b1 (code complete; old expectations) | 351 | 305 | 11 | 1 | 23 | 0 | 11 | 1 |
| Package B, run b2 (24 expectations removed) | 352 | 328 | 11 | 1 | 0 | 0 | 12 | 1 |
| Package B, run b3 | 353 | 329 | 11 | 1 | 0 | 0 | 12 | 1 |
| Package B, run b4 (timeline test corrected, §3.3) | 353 | 330 | 11 | **0** | 0 | 0 | 12 | 0 |
| **Package B final (b5, profile notes added)** | **358** | **336** | **11** | **0** | **0** | **0** | **11** | **0** |

The final run reconciles exactly: 358 declared, 358 executed, none missing, none unexpected, no duplicates.

Self-tests (every run):
- pure: 77 pass, 0 fail, 5 skipped;
- live: 14 pass, 0 fail.

The fixture status is `qualified`: the attendance area is qualified by migration `saas_phase249_attendance_locked_period_tenant` and passes the post-run check. Migration-path facts are unchanged from `17` / `21` / `25`: `prisma migrate deploy` on an empty database stops at `profile_notes`, and Mode B builds the production-shaped fixture.

**Command** (from `backend/`; about 6 minutes):

```bash
npm run build && node test/security/lib/manifest.mjs --write && env -i PATH="$PATH" HOME="$HOME" node test/security/run.mjs
```

Evidence: `backend/test/security/.work/evidence/` (git-ignored): `test-results.json`, `test-results.md`, `node-test-output.txt`.

### 1.1 Final run by file

| File | PASS | XFAIL | OBSERVED |
|---|---|---|---|
| 00-safety-guard | 5 | — | — |
| 01-auth | 18 | — | — |
| 02-documents | 40 | — | 2 |
| 03-employees | 11 | — | — |
| 04-workflow | 19 | — | 2 |
| 05-notifications | 5 | 4 | 1 |
| 06-modules | 29 | 4 | — |
| 07-workflow-approvals-legacy | 20 | — | 3 |
| 08-coverage-gaps | 7 | 3 | 2 |
| 09-session-security | 25 | — | — |
| 10-frontend-session | 17 | — | — |
| 11-session-races | 18 | — | — |
| 12-document-policy | 24 | — | — |
| 13-private-storage | 26 | — | — |
| 14-tenant-authority | 25 | — | — |
| 15-images-responses-sharing | 17 | — | — |
| 16-public-upload-concurrency | 4 | — | — |
| 17-workflow-policy (new, B) | 13 | — | 1 |
| 18-profile-notes-policy (new, B7) | 5 | — | — |
| 90-jwt-secrets | 8 | — | — |

## 2. Expected failures (XFAIL)

### 2.1 Removed in Package B: 24, each only after it XPASSed

Run b1 executed the old expectations against the new code. **23 XPASSed** (the declared defect was no longer reproduced). The 24th, `WF-LEGACY-TIMELINE-CROSS-01`, was a FAIL, and is treated in §3.3. All 24 entries were then removed from `expectations.mjs`.

| Finding | Tests |
|---|---|
| SEC-09 (15) | `WF-LIST-CROSS-01` (L1), `WF-BYID-CROSS-01` (L2), `WF-STAGE-DETAILS-CROSS-01` (L3), `WF-CAND-ASSIGN-CROSS-01` (L4), `WF-NOTE-ADD-CROSS-01`, `WF-NOTE-DEL-CROSS-01` (L5), `WF-ASSIGN-DEL-CROSS-01` (L6), `WF-EMP-READ-CROSS-01`, `WF-EMP-APPROVE-CROSS-01`, `WF-EMP-REMOVE-CROSS-01` (L7), `WF-REORDER-CROSS-01` (L8), `WF-ASSIGN-STAMP-01` (L9), `WF-LEGACY-PEOPLE-CROSS-01`, `WF-LEGACY-OVERVIEW-CROSS-01`, `WF-LEGACY-TIMELINE-CROSS-01` (L11) |
| SEC-28 (7) | `WF-ASSIGN-CROSS-01`, `WF-ADVANCE-CROSS-01`, `WF-FLAG-CROSS-01`, `WF-STAGE-UPDATE-CROSS-01`, `WF-UPDATE-CROSS-01`, `WF-APPROVE-XTENANT-CONFIGURED-01`, `WF-APPROVE-XTENANT-GATE-01` |
| SEC-33 (1) | `WF-APPROVAL-BYPASS-COMPLETE-01` |
| SEC-34 (1) | `WF-APPROVER-CONFIG-FOREIGN-01` |

No assertion was weakened. The only test whose body changed is in §3.3. It is **stricter**: it now also requires the request to be refused.

### 2.2 Remaining: 11 tests, 8 distinct findings, all outside Packages A and B

| Test | Finding | Area | Why still open |
|---|---|---|---|
| `NOTIF-FANOUT-CROSS-01`, `NOTIF-FANOUT-OWNER-01` | SEC-06 | notifications | Notification security is excluded by the stop condition; BD-08 pending |
| `REP-PREVIEW-CROSS-01`, `REP-RUN-CROSS-DATA-01` | SEC-08 | reports | Reports security excluded by the stop condition |
| `ATT-CREATE-CROSS-01`, `ATT-BULKAPPLY-CROSS-01` | SEC-10 | attendance | Attendance security excluded by the stop condition |
| `ATT-INVALID-DATE-01` | SEC-22 (attendance part) | attendance | Same. The workflow part of SEC-22 (progress status) is fixed (`WF-PROGRESS-STATUS-INVALID-01`) |
| `EMP-MASS-DELETEDAT-01` | SEC-21 (employee part) | employees | Outside Package B. The workflow part of SEC-21 passes (`WF-MASS-TENANT-01`, stage field whitelist) |
| `NOTIF-PREFS-MASS-01` | SEC-25 | notifications | Notification security excluded |
| `NOTIF-READ-CROSS-01` | SEC-29 | notifications | Notification security excluded |
| `LOG-LIST-CROSS-01` | SEC-30 | logs | Not in the Package A / B scope |

## 3. New and changed tests in Package B

### 3.1 New security tests (23) and one new probe

**Picker (B8, FUNC-01 / SEC-09 L10)**
- `WF-PICKER-SAME-01`, `WF-PICKER-SEARCH-CROSS-01`, `WF-PICKER-FOREIGN-WF-01`: these replace the tripwire `WF-PICKER-ROUTE-01`, as it instructed.
- `WF-PICKER-SYSADMIN-01`: converted from the probe `BD01-L12-SYSADMIN-PICKER`. BD-01 is approved.

**Global templates and transitions (B3, B5)**
- `WF-GLOBAL-READONLY-01`: tenant PATCH, stage, archive and delete of a global template are refused (403); a platform principal is a positive control.
- `WF-GLOBAL-SHARED-CROSS-01`: a global template shows each tenant only its own execution data. The list matches the board and the stats.
- `WF-PROGRESS-STATUS-INVALID-01`: 400, not 500.
- `WF-PROGRESS-SKIP-GATE-01`: SKIPPED through PATCH is gated like completion.
- `WF-PROGRESS-PATCH-CROSS-01`.

**Notes (B7)**
- `WF-NOTE-DELETED-HIDDEN-01`.
- Probe `BD30-PRIVATE-NOTE-VISIBILITY` (§4).

**Concurrency (B9)**
- `WF-CONC-ASSIGN-01`, `WF-CONC-ADVANCE-01`, `WF-ADVANCE-NOOP-01` (§5).

**Responses and integrity (BD-47, B4)**
- `WF-NO-LOCATORS-01`: no `fileUrl` / `photoUrl` / `avatarUrl` and no confidential storage URL in the board, candidates, stage details or the legacy stage view.
- `WF-INCONSISTENCY-REPORT-01`: the report runs read-only against the fixture, lists the deliberately inconsistent rows by id, and changes nothing (row snapshot before and after).
- `WF-MISMATCH-FAILS-CLOSED-01`, `WF-MISMATCH-READ-01`: an assignment with conflicting tenant metadata is neither readable nor writable by either tenant.

**Profile notes (B7, REV-035)**
- `PN-READONLY-NOTE-01`: converted from the probe `BD-ROLE-READONLY-NOTE` (§3.2).
- `PN-WRITE-SAME-01`, `PN-READONLY-ATTACH-01`, `PN-NULL-OWNER-01`, `PN-DELETED-NOTE-01`, `PN-CONC-DELETE-01`.

### 3.2 Converted probes

| Probe | Became | Reason |
|---|---|---|
| `BD01-L12-SYSADMIN-PICKER` | `WF-PICKER-SYSADMIN-01` | BD-01 approved 2026-12-04 |
| `BD-ROLE-READONLY-NOTE` | `PN-READONLY-NOTE-01` | The Phase 1.2 authorization (B7) requires that "read-only users must not gain unauthorized write capabilities". The rule applied is the one the profile pages already enforce (`28` §7.1); no other role semantics change |

### 3.3 `WF-LEGACY-TIMELINE-CROSS-01`: the one changed assertion

- **b1.** FAIL, not XPASS. The refusal was a 404 whose message echoed the tenant-B employee id. The code was changed: the message no longer carries the id.
- **b2 / b3.** Still FAIL. The global `I18nExceptionFilter` adds `path: request.url` to every error body, so the **caller's own request URL**, which contains the id the caller typed, was found by the leak scan.
- **The change.** The test now:
  1. requires the request to be **refused** (`assertDenied`). This is new and stricter: before, a 200 without foreign data would have passed;
  2. excludes from the leak scan only the top-level `path` field, and only when it is **exactly** the URL the harness sent (`/api/v1/workflow/timeline/<id>`);
  3. scans every other field as before.
- **b4 / b5.** PASS.

The filter's echo of the request URL is unchanged. It is not tenant data: it repeats the caller's own input, and every module's errors carry it.

## 4. Decision probes (OBSERVED, never pass / fail)

| Probe | Decision | Observed in the final run |
|---|---|---|
| `BD06-GLOBAL-TEMPLATE` | BD-06 | visible: true; PATCH HTTP 403; modified: false (before Phase 1.2: 200, modified) |
| `BD06-L12-PLATFORM-TENANT-FILTER` | BD-06 | platform `?tenantId=A`: WF_A listed, WF_GLOBAL not, WF_B not |
| `BD07-PERMISSION-REVOKE` | BD-07 | `GET /logs` after revoking `logs:read`: 200 (role OR permission) |
| `BD08-PLATFORM-NOTIFICATIONS` | BD-08 | platform admin notified about a tenant-A upload: true |
| `BD09-DOC-MISMATCH` | BD-09 | both mismatched documents: not listed, detail 404 |
| `BD09-DOC-NULL-TENANT` | BD-09 | detail 404; not listed |
| `BD09-WF-ASSIGNMENT-MISMATCH` | BD-09 | conflicting assignment: 404 for both tenants. NULL-stamped assignment on a tenant-A workflow: tenant A 200, tenant B 404 |
| `BD30-PRIVATE-NOTE-VISIBILITY` | BD-30 / BD-32 | assignment and stage views return the private note inside the tenant; the board hides it (unchanged behaviour) |
| `BD31-REQUIRES-APPROVAL-NO-APPROVERS` | BD-31 | 201, reached stage 2 (unchanged) |
| `BD32-NOTE-AUTHOR` | BD-32 | another author's stage note deleted: 200 (unchanged; no author rule introduced) |
| `BD42-ATT-BULK-UPSERT` | BD-42 | own and cross: 400, 0 rows (BUG-11, outside scope) |

## 5. Concurrency (deterministic, B9)

Each test fires the requests together, with N = 8, against the real HTTP server and database, then checks the database. Sequential tests are not used as evidence of race safety.

| Test | Result |
|---|---|
| `WF-CONC-ASSIGN-01` | 1 accepted, 7 `ALREADY_ASSIGNED`, 0 other; 1 assignment row (ACTIVE, stamped tenant A); 1 progress row |
| `WF-CONC-ADVANCE-01` | 1 accepted, 7 `ALREADY_AT_STAGE`; 2 progress rows (source closed, target open); exactly 1 open stage |
| `WF-ADVANCE-NOOP-01` | advance to the current stage: 409, nothing written |
| `PN-CONC-DELETE-01` | 1 accepted, 7 × 404; the note deleted once |
| `16` public upload (Package A, REV-034) | parallel uploads never exceed the limit; one photo per application |

**Not given a dedicated concurrency test.**
- **Approval vs approval-configuration change.** Approval counting re-reads membership inside the transition transaction; a configuration change is not serialised against it.
- **Stage reorder vs reorder.** Each reorder is one transaction that validates the full id set.
- **Note edit vs delete.** Covered by the conditional write; not raced in a test.

These are listed as untested races. They are not claimed closed.

## 6. DB harnesses (workflow and pipeline): executed in Phase 1.2

Earlier phases did not run them (`21` §4.3). They were run once on a **disposable** loopback PostgreSQL instance:
- a git-ignored data directory, database `tw_wf_fixture`;
- `prisma db push`, then the repository seeds `seed` and `seed:dummy`;
- staging classification, pilot flags set by each harness;
- the instance was stopped and deleted afterwards.

The harnesses write reports into the tracked `backend/reports/`. Those files were restored and are **not** committed.

| Harness | Exit | Result | Classification |
|---|---|---|---|
| `saas:phase261-pipeline-equivalence` | 1 | 11/12 | Case 4 calls the service **without** an authenticated principal ("legacy") and expects the unscoped union. It now fails closed (0 rows). **Intended** (`28` §2: no principal → nothing) |
| `saas:phase261-pipeline-isolation` | 1 | 7/12 (baseline 12/12) | Cases 1, 3, 5, 8: tenant A now also sees the fixture's **NULL-stamped assignment of tenant A's own applicant** on a global workflow (`…aNN`). Tenant B never sees it (case 2 PASS). This is the policy's owner-derived attribution of legacy NULL-stamped rows (`28` §2), which replaces the pilot's stamp-only filter. Case 9 expects the pilot opt-out to return the unscoped union; the policy no longer depends on the pilot. **Intended semantic difference, no cross-tenant exposure** |
| `saas:phase262-pipeline-mutation-isolation` | 1 | 13/17 (baseline 17/17) | Case 1: no principal, fails closed (intended). Cases 2 and 12: the same NULL-stamped tenant-A row is readable and mutable by tenant A (owner-derived, as above). Case 17 is a source-pattern check expecting `tenantData()` at the create site. The create now stamps the candidate's tenant explicitly (`WF-ASSIGN-STAMP-01`, `WF-CONC-ASSIGN-01` verify the stamp). **Intended**; the harness's pattern check is outdated |
| `saas:phase263-workflow-config-isolation` | 2 | aborted in setup | Setup creates a workflow with no session tenant. Package A's `TENANT.MUTATION_TENANT_REQUIRED` (BD-03 / BD-05) now refuses it. At the baseline it also aborted in setup (`WORKFLOW.NOT_FOUND`). **Fixture / harness limitation** |
| `saas:phase2-workflow-equivalence` | 3 | aborted in setup | `WORKFLOW.STAGE_NOT_FOUND`, as at the baseline (`07` §6) |
| `saas:phase2-workflow-isolation` | 3 | aborted in setup | Same as the baseline |
| `saas:phase2-workflow-mutation-equivalence` | 3 | aborted in setup | `EMPLOYEE.NOT_FOUND`, as at the baseline |
| `saas:phase2-workflow-mutation-isolation` | 3 | aborted in setup | Same as the baseline |

**Conclusion.**
- No harness revealed a cross-tenant exposure.
- Every difference from the harnesses' expectations comes from one of two decisions:
  - **(a)** the policy fails closed without a principal;
  - **(b)** a legacy NULL-stamped row is attributed to its owner's tenant (read-time, no rewrite; the same model as documents).
- The harnesses encode the earlier pilot-only design. Updating them to the policy's semantics is a follow-up; they were **not** edited in this phase.
- Whether NULL-stamped legacy rows should be attributed by owner, or corrected in the data, remains BD-09. The report of `28` §5 lists every such row.

## 7. Other gates (final state)

| Check | Command (directory) | Result |
|---|---|---|
| Backend type check | `npx tsc --noEmit -p tsconfig.json` (`backend/`) | **0** |
| Backend build | `npm run build` (`backend/`) | **0** |
| Frontend build | `npm run build` (root) | **0** (the existing chunk-size warning only) |
| Contracts regression harness | `npx ts-node scripts/contracts/contracts-sync-harness.ts` (`backend/`) | **0**: 34 passed, 0 failed |
| SaaS validation | `npm run -s saas:validate` (`backend/`) | **0**: all 6 suites passed |
| Runner and fixture self-tests | part of the runner | pure 77/0 (5 skipped), live 14/0 |
| Isolated S3 verification | `test/security/s3/s3-synthetic-verification.mjs --moto <moto_server>` (Package A) | 7 PASS, 0 FAIL, 0 NOT_VERIFIABLE (`27` §3) |
| Static checks (26 root scripts plus the `i18n:check` aggregate) | `npm run -s <check>` (root) | The **same 8 failures as the baseline** (`25` §5): `i18n:check-keys`, `i18n:check-backend`, `i18n:check` (aggregate), `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check`. The exit codes are identical to the Package A state. Output delta over Phase 1.2: `i18n:check-keys` counts 4 more missing keys in the `pseudo` locale (Package A's new keys; `pseudo` is a generated test locale that was already missing about 4 800 keys). No other difference. Package B adds no static-check delta |

The 8 static-check failures are baseline failures (`07` §2), unchanged.

**Not executed (and why).**
- `npm run lint`: no ESLint configuration in the repository (`07` §2).
- The other `saas:phase2-*` DB harnesses (documents, notifications, attendance, finance, and others): outside the workflow scope of Package B.
- An S3 run against a real provider bucket: no isolated bucket with disposable credentials was available (`27` R6).

## 8. Baseline failures vs new failures vs fixture limitations

| Category | Items |
|---|---|
| Baseline failures (unchanged) | 8 static checks; 11 XFAIL security tests (§2.2); the setup aborts of 5 DB harnesses; `prisma migrate deploy` on an empty database (`profile_notes`) |
| New failures introduced by Phase 1.2 | **None** in the security suite, builds, type check, contracts or SaaS validation. The pipeline harness divergences of §6 are intended semantic changes, documented above. They are not unexplained regressions |
| Fixture limitations | No isolated S3 provider bucket; local storage driver for the HTTP suite (`27` §3); DB harness fixtures that do not match the harnesses' setup (§6) |
| Unexecuted | §7 "Not executed"; the untested races in §5 |

## 9. Package A gate (for reference)

Package A was committed separately (`bb4eee8` … `65e51c7`). Its gate before Package B began:
- security suite: 337 / 290 PASS / 35 XFAIL / 0 FAIL / 0 XPASS / 12 OBSERVED, exit 0;
- `tsc` 0; backend and frontend builds 0;
- contracts 34/34; `saas:validate` 6/6;
- S3 synthetic verification 7 PASS;
- static checks: the baseline 8.

No Package A regression remained when Package B started.
