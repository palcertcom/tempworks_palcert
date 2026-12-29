# 21 — Phase 1.1-B Test Results (Package A gate and Package B)

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (draft PR #1) |
| Environment | Local, synthetic. A dedicated PostgreSQL 16 instance on loopback, a `NOSUPERUSER` role and new databases. The compiled server runs with `NODE_ENV=production`, pilot flags absent and the egress guard on (`09`, `13`). **No production system, data or file was used.** |
| Runner | `cd backend && env -i PATH="$PATH" HOME=/root node test/security/run.mjs` (requires `npm run build` first) |
| Related | `19` (Package A), `20` (Package B implementation), `22` (path matrix) |

## 1. Package A gate (head `49598a1`)

This is the full regression gate that closed Package A (REV-020 … REV-025, `19`) before Package B started.

| Item | Result |
|---|---|
| Manifest | 241 declared / 241 executed / missing 0 / unexpected 0 / duplicates 0 |
| Outcomes | **PASS 158, XFAIL 67, OBSERVED 16**; FAIL 0, XPASS 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0 |
| Runner / `node --test` exit | 0 / 0 |
| Self-tests | pure 73 pass / 0 fail / 5 skipped; live 14 pass / 0 fail |
| Distinct findings reproduced (XFAIL) | 23 |
| Static checks (26 scripts) | 19 exit 0. Seven pre-existing failures, unchanged from the baseline: `i18n:check-keys`, `i18n:check-backend`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` |
| `saas:scan` (report-only) | 389 findings |
| Frontend build, backend `tsc`, backend build | exit 0 |

The table above is the final gate run on `49598a1`.

## 2. Package B final results

### 2.1 Commands and exit codes

| Command | Exit | Notes |
|---|---|---|
| `backend: npx tsc --noEmit -p tsconfig.json` | 0 | `src` and `scripts` (harnesses included) |
| `backend: npm run build` | 0 | |
| `root: npm run build` (frontend, Vite) | 0 | Only the existing chunk-size warning |
| `backend: npm run saas:validate` | 0 | All 6 suites passed |
| `backend: npm run saas:scan` | 0 (report-only) | 397 findings; delta reviewed in `20` §9 |
| `backend: npm run saas:scan:annotations` | 0 (warn-only) | `UNKNOWN_REASON=20, WRONG_PATH=1` (base: 21 / 1). No annotation added |
| 26 static check scripts (root) | Same exit codes as §1 | Same 7 pre-existing failures; see §6 for the line-level comparison |
| `npx ts-node scripts/contracts/contracts-sync-harness.ts` | 0 | 34 passed, 0 failed (stub database) |
| Security suite (`run.mjs`) | **0** | §2.2 |

### 2.2 Production-mode security suite

| Item | Package A gate | **Package B final** |
|---|---|---|
| Manifest declared / executed | 241 / 241 | **265 / 265** (missing 0, unexpected 0, duplicates 0) |
| PASS | 158 | **208** |
| XFAIL | 67 | **41** |
| OBSERVED (decision probes) | 16 | **16** |
| FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED | 0 / 0 / 0 / 0 / 0 | **0 / 0 / 0 / 0 / 0** |
| Distinct findings reproduced (XFAIL) | 23 | **15** |
| Runner exit | 0 | **0** |

The change from 158 to 208 PASS breaks down as follows:
- +26 former XFAIL tests now pass (§3);
- +24 new Package B tests (§4).

The XFAIL change, 67 − 26 = 41, is exactly the 26 entries removed.

By area (final run):

| Area | Result |
|---|---|
| AUTH | 69 PASS |
| FE | 17 PASS |
| DOC | 38 PASS, 2 XFAIL (SEC-15, SEC-16) |
| DOCP (new) | 24 PASS |
| RB | 7 PASS |
| COMP | 5 PASS |
| EMP | 9 PASS, 5 XFAIL |
| WF | 13 PASS, 24 XFAIL |
| NOTIF | 5 PASS, 4 XFAIL |
| ATT | 5 PASS, 3 XFAIL |
| LOG | 1 PASS, 1 XFAIL |
| REP | 3 PASS, 2 XFAIL |
| PN, RBAC, GUARD | 4, 3, 5 PASS |

## 3. Former XFAIL → PASS (26 entries removed)

The process for each entry:
1. The first Package B run classified each of these as **XPASS**: the declared defect was no longer reproduced, and the runner exited 1.
2. Each entry was then removed from `backend/test/security/expectations.mjs` in the same change as its fix (release rule 5, `04` §7).
3. In the next runs all 26 are **PASS**.

No assertion was changed.

| Finding | Tests (now PASS) |
|---|---|
| SEC-02 / SEC-05 | DOC-PATCH-CROSS-01 |
| SEC-05 | DOC-VERIFY-CROSS-01, DOC-REJECT-CROSS-01, DOC-RENEW-CROSS-01, DOC-ARCHIVE-CROSS-01, DOC-UNARCHIVE-CROSS-01 |
| SEC-02 (mass-assignment) | DOC-META-TENANT-01, DOC-META-STATUS-01, DOC-META-FILEURL-01, DOC-META-AUDIT-01 |
| SEC-02 (iii) storage | DOC-STORAGE-TRAVERSAL-01, DOC-STORAGE-TRAVERSAL-02, DOC-STORAGE-SSRF-01, DOC-STORAGE-SSRF-02 |
| SEC-07 (document paths) | DOC-EXPIRING-CROSS-01, DOC-EMP-SUBRES-CROSS-01, RB-LIST-CROSS-01, RB-RESTORE-CROSS-01, COMP-ALERTS-CROSS-01, COMP-EXPIRING-CROSS-01, COMP-EMP-CROSS-01 |
| SEC-14 | DOC-UPLOAD-CROSS-01 |
| SEC-18 | DOC-CONTRACT-LINK-CROSS-01 |
| SEC-24 (document part) | RB-HARD-LIVE-01 |
| SEC-31 | DOC-CONTRACT-LIST-CROSS-01 |
| SEC-32 | COMP-ALERT-UPDATE-CROSS-01 |

## 4. New tests, test adjustments and DB harnesses

### 4.1 New tests: `backend/test/security/tests/12-document-policy.test.mjs` (24, all PASS)

These are the section 3.7 cases. Each uses a dedicated synthetic fixture row (`D_P_*`, `CA_A_V`, a symlink under the fixture's `uploads/secfix`) added to `fixture/seed-security.mjs`.

| Case | Tests |
|---|---|
| Insufficient permission (same tenant) | DOCP-PERM-READONLY-01 (Read Only: reads; cannot PATCH, verify, archive or delete), DOCP-PERM-RECRUITER-01, DOCP-PERM-AGENCY-01 |
| Valid platform case | DOCP-PLATFORM-01 (read, file and PATCH of a tenant-B document; tenant unchanged), DOCP-PLATFORM-RB-01 (permanent delete of a soft-deleted tenant-B document) |
| Missing owner / inconsistent tenant | DOCP-ORPHAN-01, DOCP-MISMATCH-MUT-01 |
| Archived / deleted lifecycle | DOCP-DELETED-LIVE-OPS-01 (detail, file, PATCH, verify, archive and renew on a soft-deleted row), DOCP-ARCHIVED-01, DOCP-RB-RESTORE-LIVE-01 |
| Allow-list through the real `ValidationPipe` | DOCP-ALLOWLIST-PROTECTED-01 (400 `DOCUMENT.FIELD_NOT_EDITABLE`, nothing written), DOCP-ALLOWLIST-TYPES-01, DOCP-ALLOWLIST-POSITIVE-01 (type change plus `''` expiry clear), DOCP-ALLOWLIST-BULK-01 |
| Storage | DOCP-STORAGE-SYMLINK-01 (symlink inside the root pointing outside; synthetic canary) |
| Candidate (APPLICANT) documents | DOCP-CANDIDATE-01, DOCP-CANDIDATE-UPLOAD-01 |
| Contracts | DOCP-CONTRACT-OTHER-EMP-01, DOCP-CONTRACT-UPDATE-CROSS-01, DOCP-CONTRACT-CROSS-EMP-01 |
| Compliance | DOCP-COMP-ALERT-SAME-01, DOCP-COMP-DASHBOARD-01 |
| Recycle bin | DOCP-RB-PREVIEW-01 (plus the platform and live-restore tests above) |
| List scope | DOCP-LIST-SCOPE-01 (tenant-B user) |

Together with the existing cross-tenant tests in `02-documents` and `06-modules`, every operation in `22` §2 has a same-tenant positive test and a cross-tenant negative test. Insufficient-permission, platform, inconsistent-owner and lifecycle cases are covered for the by-id operations they apply to.

### 4.2 Adjustments made while the new tests were being written

These were found in the first run of the new file. None weakens an invariant.

| Test | First run | Cause | Correction |
|---|---|---|---|
| (whole file) | Not loaded | An `await` inside a non-async arrow (syntax error) | Arrow made `async` |
| DOCP-ALLOWLIST-TYPES-01 | FAIL on `{ notes: 42 }` (HTTP 200, stored `"42"`) | The global pipe runs with `enableImplicitConversion`, so a number is coerced to a string **before** validation. `notes` is an allowed field, so this is not a protected-field write | The case was replaced by two max-length violations (`name`, `issuer`), which the pipe must reject. The coercion is recorded as an observation in `20` §3; the global pipe is not changed (it affects every endpoint) |
| DOCP-ALLOWLIST-POSITIVE-01 | SETUP_ERROR (400 `VALIDATION.FAILED`) | The fixture row is a Passport, which by an existing business rule requires both dates, so clearing the expiry is refused | The test switches the row to a document type without mandatory dates in the same request, then clears the expiry. It still proves the `''` clear the edit form uses |
| DOCP-ALLOWLIST-BULK-01 | INFRA_ERROR (HTTP 500) | The type-permission route stored a permission for a non-existent role id: a foreign-key error surfaced as 500. A **real defect**; the boolean body value was coerced as above | **Code fixed**: `ParseUUIDPipe` on both ids, and 404 for an unknown type or role (`20` §3). The test now asserts 400 for a malformed id, and 404 with no row written for an unknown id |

### 4.3 DB harness scripts

- **Compilation.** The 14 harness scripts that call changed service signatures were updated through `scripts/saas/harness-document-caller.ts` (`20` §12). `tsc` is clean.
- **Executed.** `contracts-sync-harness.ts` (stub database): 34/34.
- **Not executed.** The `scripts/saas/phase2/*` DB harnesses need a dedicated pilot database (`DATABASE_URL`) and were not run in this phase, as at the baseline (`07` §6) and in Package A (`19`). Some of their assertions describe the pre-1.1-B unscoped behaviour ("pilot OFF legacy union", source-level checks that mutations use `legacyPrisma`). Those must be reviewed when the harnesses are next run against a database, and differences confirmed as intended.

## 5. Read-only inconsistency report (fixture run)

`npx ts-node scripts/saas/document-tenant-inconsistency-report.ts` was run against the **local fixture** database (loopback) during the final suite run.
- Output (before the tests ran): 44 documents (36 live). `OWNER_MISSING` 1, `TENANT_MISMATCH` 3, `BOTH_TENANT_NULL` 1, all other categories 0.
- This matches the deliberately inconsistent synthetic rows exactly: one owner-less row, three mismatched rows (two from Phase 1.0, one from Package B), and the NULL-tenant legacy row.
- **Refusal check.** A non-loopback `DATABASE_URL` without `--allow-remote` is refused before any connection is made (exit 1).
- **Production.** It has **not** been run against production or a replica. That requires product-owner authorisation (`20` §5).

## 6. Baseline failures versus new failures

| Check | Baseline (`49598a1`) | Package B | New failure? |
|---|---|---|---|
| `i18n:check-keys` | 4934 missing keys (pre-existing; `sk`/`tr` pages, `pseudo` namespaces) | 4934 | No. The 9 new error codes were added to all six locales |
| `i18n:check-backend` | Pre-existing notification-catalog misses (`events.documentApproved`, …) | Identical lines | No |
| `doc:license-autofill-check` | 1 failed ("auto-fill is gated to EMPLOYEE entity type") | Identical | No. An intermediate run showed a second miss: the check looks for `'documentNumber' in updateData`. The condition now reads the validated DTO, with the same semantics |
| `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` | Fail | Identical failure lines | No |
| All other 19 static checks | Pass | Pass | — |
| Security suite | 0 FAIL | 0 FAIL | No |

The comparison was made line by line against a worktree of `49598a1`, with each failing check run in both trees.

## 7. Remaining XFAIL (41): findings still open

| Finding | Count | Tests |
|---|---|---|
| SEC-04 | 4 | EMP-SEARCH-SCOPE-01/02, EMP-DRIVERS-SCOPE-01/02 |
| SEC-06 | 2 | NOTIF-FANOUT-CROSS-01, NOTIF-FANOUT-OWNER-01 |
| SEC-08 | 2 | REP-PREVIEW-CROSS-01, REP-RUN-CROSS-DATA-01 |
| SEC-09 | 15 | WF-LIST/BYID/STAGE-DETAILS/CAND-ASSIGN/NOTE-ADD/NOTE-DEL/ASSIGN-DEL/EMP-READ/EMP-APPROVE/EMP-REMOVE/REORDER/ASSIGN-STAMP/LEGACY-PEOPLE/LEGACY-TIMELINE/LEGACY-OVERVIEW |
| SEC-10 | 2 | ATT-CREATE-CROSS-01, ATT-BULKAPPLY-CROSS-01 |
| SEC-15 | 1 | DOC-PUBLIC-UPLOAD-01 |
| SEC-16 | 1 | DOC-STORAGE-STATIC-UNAUTH-01 (**release blocker**) |
| SEC-21 | 1 | EMP-MASS-DELETEDAT-01 |
| SEC-22 | 1 | ATT-INVALID-DATE-01 |
| SEC-25 | 1 | NOTIF-PREFS-MASS-01 |
| SEC-28 | 7 | WF-ASSIGN/ADVANCE/FLAG/STAGE-UPDATE/UPDATE-CROSS-01, WF-APPROVE-XTENANT-CONFIGURED-01, WF-APPROVE-XTENANT-GATE-01 |
| SEC-29 | 1 | NOTIF-READ-CROSS-01 |
| SEC-30 | 1 | LOG-LIST-CROSS-01 |
| SEC-33 | 1 | WF-APPROVAL-BYPASS-COMPLETE-01 |
| SEC-34 | 1 | WF-APPROVER-CONFIG-FOREIGN-01 |

Workflow, attendance, reports and notifications security are **not** part of the Phase 1.1-B authorisation. They stay open and visible.

## 8. Decision probes (OBSERVED; no pass or fail)

| Probe | Before Package B (recorded in `10`) | Package B final | Comment |
|---|---|---|---|
| BD01-DOC-DELETE-CROSS | allowed (matches platform-role alternative) | **denied (matches the tenant-admin alternative)** | By-id paths use `PlatformAdmin` only (`20` §8). BD-01 itself remains open |
| BD01-RB-HARD-CROSS | HTTP 200; permanently deleted | **HTTP 404; not deleted** | As above |
| BD01-SYSADMIN-TENANT-OVERRIDE | HTTP 200; tenant-B document returned | **HTTP 200; tenant-B document returned** | The list `?tenantId=` override still honours the role name. Unchanged on purpose until BD-01 is decided |
| BD09-DOC-MISMATCH | `TA_OWNER_B`: listed, detail 404. `TB_OWNER_A`: not listed, detail 200 (list and detail disagreed) | `TA_OWNER_B`: **not listed**, detail 404. `TB_OWNER_A`: not listed, detail 200 | The foreign-owned row is no longer listed. BD-09 data remediation is open |
| BD09-DOC-NULL-TENANT | detail HTTP 200; not listed | **detail 404; not listed** | List and detail now agree (fail closed, `20` §5) |
| Other probes (BD-06, BD-07, BD-08, BD-09 workflow, BD-31, BD-32, BD-42, read-only note) | — | Unchanged | Not document paths |
