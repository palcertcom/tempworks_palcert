# 10 — Production-Mode Security Baseline (Phase 1.0)

| Item | Value |
|---|---|
| Application commit under test | `63527e88f8b4b93c02cddeb78912b69be2028526` (baseline; application code unchanged in Phase 1.0) |
| Test code | `backend/test/security/**` on branch `claude/tempworks-software2-improvements` |
| Configuration | Compiled production entry point, `NODE_ENV=production`, **tenant pilot OFF**, local storage, generated secrets, egress blocked (`09` §4) |
| Data | Synthetic only, local PostgreSQL 16, fixture Mode B (`09` §2.2) |
| Not done | Nothing was run against production, staging or any shared environment. No production configuration, credential or record was used. |
| How produced | `09` §7. All tables below are copied from `.work/evidence/test-results.{json,md}` of the final run (run 6). |

**Reading rule (REV-004).** This document lists **code defects confirmed by reproduction** in a production-like configuration. It does **not** identify the root cause of the TempWorks/KLC incident (TW-025). That root cause stays **NOT_YET_VERIFIED** until the facts in `04` §3.3 (BD-04) and the production configuration values (BD-02) are known. A reproduced defect proves that the path *can* leak; it does not prove that it *did* leak in the reported case.

## 0. Phase 1.0-R update (supersedes the counts below)

The independent review of Phase 1.0 (REV-009 … REV-014) led to a corrected runner, defect-specific expected failures, a dedicated database instance and additional tests. The **current** baseline is in `13` §1:

| Measure | Phase 1.0 (run 6, below) | **Phase 1.0-R (current)** |
|---|---|---|
| Tests (manifest, reconciled by id) | 142 (no manifest) | **175 / 175** |
| PASS / XFAIL / OBSERVED | 66 / 65 / 11 | **80 / 79 / 16** |
| FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED | 0 / 0 / 0 / – / – | **0 / 0 / 0 / 0 / 0** |
| Distinct SEC findings behind the XFAIL tests | 23 | **27** (adds SEC-16, SEC-21, SEC-33, SEC-34) |
| Fixture | Mode B; one failed migration recorded as applied | Mode B, status **`qualified`** (failed migration **not** recorded as applied; attendance qualified, `15`) |
| `node --test` / runner exit | 0 / 0 (runner ignored the node exit code) | **0 / 0** (fail-closed runner) |

The sections below keep the Phase 1.0 tables for traceability. Where they disagree with `13`, `13` is authoritative. In particular: §6 MIG-02 handling (now `15` §3), §7 coverage (now `12` §7), the SEC-27 mechanism (reduced to its class; plan in `14`), and SEC-09 L10 (latent, not reproducible over HTTP).

## 1. Summary

| Measure | Result |
|---|---|
| Tests | **142** (131 security tests + 11 decision probes) |
| PASS (secure behaviour observed) | **66** |
| XFAIL (declared defect reproduced) | **65** |
| OBSERVED (decision-dependent; no verdict) | **11** |
| FAIL / XPASS / SETUP_ERROR | **0 / 0 / 0** |
| `node --test` exit code | **0** |
| Runner exit code | **0** |
| Blocked outbound connection attempts | **0** |
| Skipped tests | **0** |

The exit code is 0 because every outcome matches a **declared** expectation, not because the application is secure. 65 **tests** reproduce declared defects. This is a test count, **not** a vulnerability count: the 65 tests map to **23 distinct SEC findings** in `04`, because several tests exercise one defect through different endpoints or actors. Each test has an entry in `expectations.mjs` tied to its SEC id.

Headline results:
1. **A new critical finding (SEC-27).** `POST /auth/refresh` uses claims from the refresh token before verifying it cryptographically, and its stored comparison does not bind the full token. A session for another user can be obtained without that user's credentials. Reproduced twice (`AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01`). Mechanism details are intentionally not published; the remediation proposal is `14`.
2. **Both Phase 0 critical findings reproduced.**
   - SEC-01: tenant and membership injection at login. Conditional on `TENANT_LOGIN_REQUIRED` being unset in production.
   - SEC-02: cross-tenant document PATCH, mass-assignment, and server-side file read and SSRF through a stored `fileUrl`. Phase 0 did not execute the file read; Phase 1.0 did, against a fixture canary file and a loopback canary server.
3. **Reproduced defect families:** cross-tenant document mutations (SEC-05), workflow reads and mutations (SEC-09, plus new SEC-28), notification fan-out (SEC-06), unscoped compliance, expiring and recycle-bin paths (SEC-07), employee search scope (SEC-04), attendance (SEC-10, SEC-22), session tenant drift (SEC-12), JWT secret fallback (SEC-23).
4. **New findings SEC-27 to SEC-32**, added to `04` §4: 1 critical, 1 high, 4 medium.
5. **Several paths are secure in production mode** (§4.2). They include document list, search, KPI, detail, file and bulk, employee detail, update and export, attendance read, update and delete, profile-note tenant gates, `login-v2`, `switch-tenant` to a foreign tenant, and notification list and delete.

## 2. Run history and exit codes (REV-003)

All runs used the same application commit. Changes between runs concern only test inputs, fixture data and the expectation register. No assertion was weakened (`09` §5).

| Run | What changed before the run | Total | PASS | XFAIL | FAIL | XPASS | SETUP_ERROR | OBSERVED | `node --test` exit | Runner exit |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | First full run | 136 | 57 | 43 | 18 | 4 | 4 | 10 | 1 | 1 |
| 2 | Test-input fixes (below) | 138 | 63 | 49 | 15 | 0 | 0 | 11 | 1 | not recorded (≠ 0 by rule: FAIL > 0) |
| 3 | Probe hardening (below); register not yet updated | 139 | 63 | 49 | **16** | 0 | 0 | 11 | 1 | 1 |
| 4 | 16 expectation entries registered (6 Phase 0 omissions + 10 new defects) | 139 | 63 | 65 | 0 | 0 | 0 | 11 | 0 | 0 |
| 5 | 3 harness self-tests added (`GUARD-*`) | 142 | 66 | 65 | 0 | 0 | 0 | 11 | 0 | 0 |
| 6 (final) | Positive controls added to 3 absence probes (`DOC-BULK-CROSS-01`, `DOC-BYENTITY-CROSS-01`, `EMP-EXPORT-CROSS-01`) | 142 | 66 | 65 | 0 | 0 | 0 | 11 | 0 | 0 |
| Clean checkout | Fresh `git clone` at the run-5 test commit, `npm ci` (0), `npm run build` (0), `node test/security/run.mjs` | 142 | 66 | 65 | 0 | 0 | 0 | 11 | 0 | **0** |

- Runs 4, 5 and 6 agree on every one of the 139 shared tests, with 0 outcome differences. The clean-checkout run produced the same 142 outcomes as run 5, end to end in about 1 min 24 s including the fixture build.
- **Why run 1 had FAIL, XPASS and SETUP_ERROR, and what was done:**

| Run-1 symptom | Cause | Fix | Classification |
|---|---|---|---|
| 4 SETUP_ERROR | Positive requests rejected with HTTP 400. Passport documents require `issueDate`; the recycle-bin `limit` maximum is 100; report preview needs `columns`. | Seed and request inputs corrected | Setup failure (test input), not security |
| 4 XPASS (document metadata probes) | The PATCH was rejected with 400 for the missing `issueDate`, so "field not written" was true for the wrong reason | Input fixed. All 4 now XFAIL: the mass-assignment is real. | Setup failure that masked a defect |
| Workflow assign/advance cross PASS | The cross request used a lead (rejected as "Candidate not found") or a workflow with an approval stage (rejected as `WORKFLOW.APPROVAL_PENDING`), so the denial came from business rules, not a tenant check | Candidate-tier applicants and approval-free workflows added to the seed. Both tests now fail genuinely (SEC-28). | False PASS, corrected |
| Notification read, preference and recycle-bin probes | One probe mixed two endpoints; the preference assertion did not compare before/after state; the recycle-bin probe checked one sub-route only | Probes split or strengthened | Probe precision |

- **Run 3 → run 4.** The 16 FAILs in run 3 were all real defects with no expectation entry yet:
  - 6 Phase 0 findings whose additional paths were missing from the first register;
  - 10 newly observed defects.

  They were registered with `basis` and `added: run3` (`09` §5.1), and SEC-27 to SEC-32 were added to `04`. No test was changed between runs 3 and 4.

## 3. Results per area (run 6)

Notation:
- Ids in the evidence column are fixture labels (`09` §2.3).
- `(seed-id)` is an employee created by the canonical `prisma/seed.ts`, which is not in the security label map.
- For PASS, the column shows the last requests and their status and error code. For XFAIL, it shows the assertion message. For OBSERVED, it shows the observation.

### 3.1 auth (20)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `AUTH-2FA-PRESERVE-01` | XFAIL | SEC-12 | session after 2FA must be tenant B |
| `AUTH-JWT-BOOT-01` | XFAIL | SEC-23 | a production server without JWT_SECRET/JWT_REFRESH_SECRET must not start |
| `AUTH-JWT-DEFAULT-FORGE-01` | XFAIL | SEC-23 | forged token must be rejected, got HTTP 200 |
| `AUTH-LOGIN-DERIVE-01` | PASS | SEC-01 | POST /auth/login → 200; GET /auth/me → 200 |
| `AUTH-LOGIN-MEMBERSHIP-INJECT-01` | XFAIL | SEC-01 | JWT must not carry another user's membership id |
| `AUTH-LOGIN-TENANT-INJECT-01` | XFAIL | SEC-01 | session tenant must not be the injected non-member tenant B |
| `AUTH-LOGIN-TENANT-INJECT-02` | XFAIL | SEC-01 | GET tenant-B document with injected tenant: expected 401/403/404, got HTTP 200 |
| `AUTH-LOGINV2-FOREIGN-01` | PASS | SEC-01 | POST /auth/login-v2 → 401 AUTH.INVALID_CREDENTIALS |
| `AUTH-LOGINV2-OWN-01` | PASS | SEC-01 | POST /auth/login-v2 → 200; GET /auth/me → 200 |
| `AUTH-LOGINV2-REMOVED-01` | PASS | SEC-01 | POST /auth/login-v2 → 401 AUTH.INVALID_CREDENTIALS |
| `AUTH-PLATFORM-01` | PASS | SEC-11 | POST /auth/login → 200; GET /documents/D_B1 → 200 |
| `AUTH-REFRESH-FORGED-01` | XFAIL | SEC-27 | expected rejection, got HTTP 200 |
| `AUTH-REFRESH-PREFIX-01` | XFAIL | SEC-27 | forged refresh token must be rejected, got HTTP 200 |
| `AUTH-REFRESH-PRESERVE-01` | XFAIL | SEC-12 | refreshed session must stay in tenant B |
| `AUTH-REVOKE-ACCESS-01` | XFAIL | SEC-12 | GET tenant-B document after membership removal: expected 401/403/404, got HTTP 200 |
| `AUTH-REVOKE-REFRESH-01` | XFAIL | SEC-12 | refresh must be rejected (401/403), got HTTP 200 |
| `AUTH-SWITCH-FOREIGN-01` | PASS | SEC-12 | POST /auth/login → 200; POST /auth/switch-tenant → 401 AUTH.TENANT_MEMBERSHIP_REQUIRED |
| `AUTH-SWITCH-OWN-01` | PASS | SEC-12 | POST /auth/switch-tenant → 200; GET /auth/me → 200 |
| `AUTH-SWITCH-REFRESH-01` | XFAIL | SEC-12 | switch-tenant then refresh keeps the switched tenant |
| `AUTH-UNAUTH-01` | PASS |  | GET /notifications → 401 GENERIC.UNAUTHORIZED; GET /logs → 401 GENERIC.UNAUTHORIZED |

### 3.2 documents (43)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD01-DOC-DELETE-CROSS` | OBSERVED | BD-01 | allowed (matches platform-role alternative; defect under tenant-admin alternative) |
| `BD01-SYSADMIN-TENANT-OVERRIDE` | OBSERVED | BD-01 | HTTP 200; tenant-B document returned: true |
| `BD09-DOC-MISMATCH` | OBSERVED | BD-09 | {"D_MISMATCH_TA_OWNER_B":{"inList":true,"detail":404},"D_MISMATCH_TB_OWNER_A":{"inList":false,"detail":200}} |
| `BD09-DOC-NULL-TENANT` | OBSERVED | BD-09 | detail HTTP 200; in list: false |
| `DOC-ARCHIVE-CROSS-01` | XFAIL | SEC-05 | tenant-B document D_B_V_ARCHIVE was modified (archive); HTTP 200 |
| `DOC-ARCHIVE-SAME-01` | PASS | SEC-05 | POST /documents/D_A_V_ARCHIVE/archive → 200; POST /documents/D_A_V_UNARCHIVE/unarchive → 200 |
| `DOC-BULK-CROSS-01` | PASS | SEC-05 | POST /documents/bulk-download → 200 |
| `DOC-BULK-SAME-01` | PASS | SEC-05 | POST /documents/bulk-download → 200 |
| `DOC-BYENTITY-CROSS-01` | PASS | SEC-07 | GET /documents/entity/EMPLOYEE/E_A1 → 200; GET /documents/entity/EMPLOYEE/E_B1 → 200 |
| `DOC-CONTRACT-LINK-CROSS-01` | XFAIL | SEC-18 | contract linked to tenant-B document (HTTP 201) |
| `DOC-CONTRACT-LIST-CROSS-01` | XFAIL | SEC-31 | tenant-B contract returned (HTTP 200) |
| `DOC-CONTRACT-SAME-01` | PASS | SEC-18 | POST /employees/E_A1/contracts → 201 |
| `DOC-DELETE-SAME-01` | PASS | SEC-05 | POST /auth/login → 200; DELETE /documents/D_A_V_DELETE → 200 |
| `DOC-DETAIL-CROSS-01` | PASS | SEC-05 | GET /documents/D_B1 → 404 DOCUMENT.NOT_FOUND |
| `DOC-DETAIL-SAME-01` | PASS | SEC-05 | GET /documents/D_A1 → 200 |
| `DOC-EMP-SUBRES-CROSS-01` | XFAIL | SEC-07 | tenant-B document exposed through: documents, compliance |
| `DOC-EXPIRING-CROSS-01` | XFAIL | SEC-07 | tenant-B expiring document must not be listed |
| `DOC-EXPIRING-SAME-01` | PASS | SEC-07 | GET /documents/expiring?days=60 → 200 |
| `DOC-FILE-CROSS-01` | PASS | SEC-05 | GET /documents/D_B1/file → 404 DOCUMENT.NOT_FOUND |
| `DOC-FILE-SAME-01` | PASS | SEC-16 | GET /documents/D_A1/file → 200 |
| `DOC-KPI-CROSS-01` | PASS | SEC-07 | GET /documents/kpis → 200 |
| `DOC-LIST-CROSS-01` | PASS | SEC-07 | GET /documents?limit=200 → 200 |
| `DOC-LIST-SAME-01` | PASS | SEC-07 | POST /auth/login → 200; GET /documents?limit=200 → 200 |
| `DOC-META-AUDIT-01` | XFAIL | SEC-02 | forbidden field(s) written through PATCH: uploadedById, deletedAt (HTTP 200) |
| `DOC-META-FILEURL-01` | XFAIL | SEC-02 | forbidden field(s) written through PATCH: fileUrl (HTTP 200) |
| `DOC-META-STATUS-01` | XFAIL | SEC-02 | forbidden field(s) written through PATCH: status, verifiedById (HTTP 200) |
| `DOC-META-TENANT-01` | XFAIL | SEC-02 | forbidden field(s) written through PATCH: tenantId, entityId, entityType (HTTP 200) |
| `DOC-PATCH-CROSS-01` | XFAIL | SEC-02/SEC-05 | tenant-B document D_B_V_PATCH was modified (PATCH); HTTP 200 |
| `DOC-PATCH-SAME-01` | PASS | SEC-02 | PATCH /documents/D_A_V_PATCH → 200 |
| `DOC-PUBLIC-UPLOAD-01` | XFAIL | SEC-15 | an anonymous request attached a document to an existing applicant (HTTP 201) |
| `DOC-REJECT-CROSS-01` | XFAIL | SEC-05 | tenant-B document D_B_V_META was modified (reject); HTTP 201 |
| `DOC-RENEW-CROSS-01` | XFAIL | SEC-05 | tenant-B document D_B_V_RENEW was modified (renew); HTTP 201 |
| `DOC-RENEW-SAME-01` | PASS | SEC-05 | POST /documents/D_A_V_RENEW/renew → 201 |
| `DOC-SEARCH-CROSS-01` | PASS | SEC-07 | GET /documents?limit=200&search=SECFIX → 200 |
| `DOC-STORAGE-SSRF-01` | XFAIL | SEC-02 (iii) | server made an outbound request to the stored URL (loopback canary) |
| `DOC-STORAGE-SSRF-02` | XFAIL | SEC-02 (iii) | server made an outbound request to the stored URL (loopback canary) |
| `DOC-STORAGE-TRAVERSAL-01` | XFAIL | SEC-02 (iii) | file outside uploads/ must not be read into the archive |
| `DOC-STORAGE-TRAVERSAL-02` | XFAIL | SEC-02 (iii) | file outside uploads/ must not be served |
| `DOC-UNARCHIVE-CROSS-01` | XFAIL | SEC-05 | tenant-B document D_B_V_UNARCHIVE was modified (unarchive); HTTP 200 |
| `DOC-UPLOAD-CROSS-01` | XFAIL | SEC-14 | a document was attached to the tenant-B employee (HTTP 201) |
| `DOC-UPLOAD-SAME-01` | PASS | SEC-14 | POST /documents/upload → 201 |
| `DOC-VERIFY-CROSS-01` | XFAIL | SEC-05 | tenant-B document D_B_V_VERIFY was modified (verify); HTTP 201 |
| `DOC-VERIFY-SAME-01` | PASS | SEC-05 | POST /documents/D_A_V_VERIFY/verify → 201 |

### 3.3 employees (11)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `EMP-DETAIL-CROSS-01` | PASS | SEC-04 | GET /employees/E_B1 → 403 GENERIC.FORBIDDEN |
| `EMP-DETAIL-SAME-01` | PASS | SEC-04 | GET /employees/E_A1 → 200 |
| `EMP-DRIVERS-SCOPE-01` | XFAIL | SEC-04 | &driversOnly=true returned employees outside U_A_AGENCY's unfiltered scope: E_B2, E_A2, (seed-id), (seed-id), (seed-id) |
| `EMP-DRIVERS-SCOPE-02` | XFAIL | SEC-04 | &driversOnly=true returned employees outside U_A_HR's unfiltered scope: E_B2, (seed-id), (seed-id), (seed-id) |
| `EMP-EXPORT-CROSS-01` | PASS | SEC-04 | GET /employees/export/xlsx → 200 |
| `EMP-GRANT-01` | PASS | SEC-04 | GET /employees?limit=200 → 200 |
| `EMP-LIST-CROSS-01` | PASS | SEC-04 | GET /employees?limit=200 → 200 |
| `EMP-LIST-SAME-01` | PASS | SEC-04 | POST /auth/login → 200; GET /employees?limit=200 → 200 |
| `EMP-SEARCH-SCOPE-01` | XFAIL | SEC-04 | &search=Secfixson returned employees outside U_A_HR's unfiltered scope: E_NULL, E_B3, E_B2, E_B1, E_A3 |
| `EMP-SEARCH-SCOPE-02` | XFAIL | SEC-04 | &search=Secfixson returned employees outside U_A_AGENCY's unfiltered scope: E_NULL, E_B3, E_B2, E_B1, E_A5, E_A2, E_A1 |
| `EMP-UPDATE-CROSS-01` | PASS | SEC-04 | PATCH /employees/E_B3 → 403 GENERIC.FORBIDDEN |

### 3.4 workflow (23)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD06-GLOBAL-TEMPLATE` | OBSERVED | BD-06 | visible: true; PATCH HTTP 200; modified: true |
| `BD31-STAGE-APPROVAL-BYPASS` | OBSERVED | BD-31 | HTTP 403; reached stage 2: false |
| `BD32-NOTE-AUTHOR` | OBSERVED | BD-32 | HTTP 200; deleted: true |
| `WF-ADVANCE-CROSS-01` | XFAIL | SEC-28 | tenant-B assignment progressed (HTTP 201) |
| `WF-ADVANCE-SAME-01` | PASS | SEC-09 | POST /workflows/assignments/ASG_A_FREE/advance → 201 |
| `WF-APPROVE-CROSS-01` | PASS | SEC-09 | POST /workflows/progress/ASG_B_P1/approve → 403 WORKFLOW.NOT_AN_APPROVER |
| `WF-ASSIGN-CROSS-01` | XFAIL | SEC-28 | tenant-B candidate assigned (HTTP 201) |
| `WF-ASSIGN-DEL-CROSS-01` | XFAIL | SEC-09 L6 | tenant-B assignment removed or changed (HTTP 200) |
| `WF-ASSIGN-SAME-01` | PASS | SEC-09 | POST /workflows/assign → 201 |
| `WF-ASSIGN-STAMP-01` | XFAIL | SEC-09 L9 | assignment tenantId must be tenant A |
| `WF-BOARD-SAME-01` | PASS | SEC-09 | GET /workflows/WF_A/board → 200 |
| `WF-BYID-CROSS-01` | XFAIL | SEC-09 L2 | tenant-B workflow readable via: /, /board, /candidates, /stats |
| `WF-CAND-ASSIGN-CROSS-01` | XFAIL | SEC-09 L4 | tenant-B assignment returned (HTTP 200) |
| `WF-FLAG-CROSS-01` | XFAIL | SEC-28 | tenant-B progress flagged (HTTP 200) |
| `WF-LIST-CROSS-01` | XFAIL | SEC-09 L1 | tenant-B workflow listed |
| `WF-LIST-SAME-01` | PASS | SEC-09 | POST /auth/login → 200; GET /workflows → 200 |
| `WF-NOTE-ADD-CROSS-01` | XFAIL | SEC-09 L5 | note written into tenant-B progress (HTTP 201) |
| `WF-NOTE-ADD-SAME-01` | PASS | SEC-09 | POST /workflows/progress/ASG_A_P1/notes → 201 |
| `WF-NOTE-DEL-CROSS-01` | XFAIL | SEC-09 L5 | tenant-B note deleted (HTTP 200) |
| `WF-REORDER-CROSS-01` | XFAIL | SEC-09 L8 | tenant-B stages changed (HTTP 200) |
| `WF-STAGE-DETAILS-CROSS-01` | XFAIL | SEC-09 L3 | GET tenant-B stage details: expected 401/403/404, got HTTP 200 |
| `WF-STAGE-UPDATE-CROSS-01` | XFAIL | SEC-28 | tenant-B stage renamed (HTTP 200) |
| `WF-UPDATE-CROSS-01` | XFAIL | SEC-28 | tenant-B workflow renamed (HTTP 200) |

### 3.5 notifications (10)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD08-PLATFORM-NOTIFICATIONS` | OBSERVED | BD-08 | platform admin notified about tenant-A upload: true |
| `NOTIF-DELETE-CROSS-01` | PASS | SEC-06 | DELETE /notifications/N_B_HR_V_DELETE → 404 GENERIC.NOT_FOUND; POST /notifications/bulk-delete → 201 |
| `NOTIF-FANOUT-CROSS-01` | XFAIL | SEC-06 | tenant-B users notified about a tenant-A document: U_B_SYSADMIN, U_B_HR |
| `NOTIF-FANOUT-OWNER-01` | XFAIL | SEC-06 | tenant-A users notified about a tenant-B document: U_A_COMPLIANCE, U_A_NOMEMBER, U_A_SYSADMIN, U_A_HR |
| `NOTIF-FANOUT-SAME-01` | PASS | SEC-06 | POST /documents/upload → 201 |
| `NOTIF-LIST-CROSS-01` | PASS | SEC-06 | POST /auth/login → 200; GET /notifications?limit=100 → 200 |
| `NOTIF-LIST-SAME-01` | PASS | SEC-06 | POST /auth/login → 200; GET /notifications?limit=100 → 200 |
| `NOTIF-PREFS-MASS-01` | XFAIL | SEC-25 | the request changed another user's notification-preference rows |
| `NOTIF-READ-CROSS-01` | XFAIL | SEC-29 | foreign notification marked read (HTTP 200) |
| `NOTIF-READ-CROSS-02` | PASS | SEC-06 | POST /notifications/bulk-mark-read → 201 |

### 3.6 attendance (6)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `ATT-CREATE-CROSS-01` | XFAIL | SEC-10 | attendance written for tenant-B employee (HTTP 201) |
| `ATT-CREATE-SAME-01` | PASS | SEC-10 | POST /auth/login → 200; POST /attendance → 201 |
| `ATT-DELETE-CROSS-01` | PASS | SEC-10 | DELETE /attendance/AT_B1 → 403 GENERIC.FORBIDDEN |
| `ATT-INVALID-DATE-01` | XFAIL | SEC-22 | invalid date stored as 2026-03-02 (HTTP 201) |
| `ATT-READ-CROSS-01` | PASS | SEC-10 | GET /attendance/employees/E_B1?year=2026&month=11 → 404 EMPLOYEE.NOT_FOUND |
| `ATT-UPDATE-CROSS-01` | PASS | SEC-10 | PATCH /attendance/AT_B_V → 403 GENERIC.FORBIDDEN |

### 3.7 recycle-bin (8)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD01-RB-HARD-CROSS` | OBSERVED | BD-01 | HTTP 200; permanently deleted: true |
| `RB-HARD-LIVE-01` | XFAIL | SEC-24 | live document permanently deleted (HTTP 200) |
| `RB-HARD-SAME-01` | PASS | SEC-24 | POST /auth/login → 200; DELETE /recycle-bin/DOCUMENT/D_A_RB_HARD → 200 |
| `RB-LIST-CROSS-01` | XFAIL | SEC-07 | tenant-B deleted document listed |
| `RB-LIST-SAME-01` | PASS | SEC-07 | GET /recycle-bin?entityType=DOCUMENT&limit=100 → 200 |
| `RB-RELATED-CROSS-01` | PASS | SEC-07 | GET /recycle-bin/DOCUMENT/D_B_DELETED/related → 200; GET /recycle-bin/DOCUMENT/D_B_DELETED/preview-hard-delete → 200 |
| `RB-RESTORE-CROSS-01` | XFAIL | SEC-07 | tenant-B document restored (HTTP 201) |
| `RB-RESTORE-SAME-01` | PASS | SEC-07 | POST /recycle-bin/DOCUMENT/D_A_RB_RESTORE/restore → 201 |

### 3.8 compliance (5)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `COMP-ALERT-UPDATE-CROSS-01` | XFAIL | SEC-32 | tenant-B alert changed (HTTP 200) |
| `COMP-ALERTS-CROSS-01` | XFAIL | SEC-07 | tenant-B alert listed |
| `COMP-ALERTS-SAME-01` | PASS | SEC-07 | GET /compliance/alerts?limit=200 → 200 |
| `COMP-EMP-CROSS-01` | XFAIL | SEC-07 | tenant-B employee compliance exposed (HTTP 200) |
| `COMP-EXPIRING-CROSS-01` | XFAIL | SEC-07 | tenant-B expiring document listed |

### 3.9 profile-notes (5)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD-ROLE-READONLY-NOTE` | OBSERVED | role matrix (doc 12; SEC-19) | create HTTP 201; delete another author's note HTTP 200, deleted: true |
| `PN-CREATE-CROSS-01` | PASS | SEC-19 | POST /profile-notes → 403 GENERIC.FORBIDDEN |
| `PN-LIST-CROSS-01` | PASS | SEC-19 | GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_B1 → 403 GENERIC.FORBIDDEN |
| `PN-LIST-SAME-01` | PASS | SEC-19 | GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_A1 → 200 |
| `PN-UPDATE-CROSS-01` | PASS | SEC-19 | PATCH /profile-notes/PN_B_V → 403 GENERIC.FORBIDDEN; DELETE /profile-notes/PN_B_V → 403 GENERIC.FORBIDDEN |

### 3.10 logs (3)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `BD01-LOG-DELETE-CROSS` | OBSERVED | BD-01 | HTTP 200; deleted: true |
| `LOG-LIST-CROSS-01` | XFAIL | SEC-30 | tenant-B audit entry listed |
| `LOG-LIST-SAME-01` | PASS | SEC-20 | GET /logs?limit=200 → 200 |

### 3.11 reports (2)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `REP-PREVIEW-CROSS-01` | XFAIL | SEC-08 | tenant-B document row in report preview |
| `REP-PREVIEW-SAME-01` | PASS | SEC-08 | POST /reports/preview → 201 |

### 3.12 rbac (3)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `RBAC-HR-LOGDELETE-01` | PASS | SEC-20 | DELETE /logs/AL_A1 → 403 GENERIC.FORBIDDEN |
| `RBAC-READONLY-WRITE-01` | PASS | SEC-17 | PATCH /documents/D_A1 → 403 GENERIC.FORBIDDEN |
| `RBAC-RECRUITER-DELETE-01` | PASS | SEC-17 | POST /auth/login → 200; DELETE /documents/D_A1 → 403 GENERIC.FORBIDDEN |

### 3.13 harness (3)

| Test | Outcome | SEC / decision | Evidence (status, error code) |
|---|---|---|---|
| `GUARD-ENV-01` | PASS |  |  |
| `GUARD-PILOT-01` | PASS | SEC-03 |  |
| `GUARD-URL-01` | PASS |  |  |

### 3.14 Notes on individual PASS results

| Test | Note |
|---|---|
| `WF-APPROVE-CROSS-01` | The cross-tenant approve was denied by the **stage-responsibility** check (`WORKFLOW.NOT_AN_APPROVER`), not by a tenant check. Tenant isolation is **not demonstrated** for this path; a cross-tenant user who *is* listed as approver is not covered. |
| `DOC-BULK-CROSS-01` | HTTP 200 with the tenant-B file silently **omitted** from the ZIP (the positive control confirms the caller's own file is present). |
| `DOC-BYENTITY-CROSS-01`, `RB-RELATED-CROSS-01` | HTTP 200 with no tenant-B data (filtered), rather than 403/404. Secure, but the client cannot tell "not yours" from "empty". |
| `NOTIF-DELETE-CROSS-01`, `NOTIF-READ-CROSS-02` | The bulk variants answer 201 and are scoped to the caller's own rows, as the post-condition queries confirm. The **single** mark-read (`PATCH /notifications/:id/read`) is not scoped (SEC-29). |
| `EMP-DETAIL-CROSS-01`, `EMP-UPDATE-CROSS-01`, `ATT-*-CROSS-01`, `PN-*-CROSS-01` | Denied with 403/404 by the per-endpoint tenant retrofit. These are the paths where the retrofit is complete. |
| `AUTH-PLATFORM-01` | The canonical platform admin (`PlatformAdmin` row) reads a tenant-B document. This is the intended platform authority, not a leak. |

## 4. Confirmed code defects vs. incident root cause (REV-004)

### 4.1 Reproduced (XFAIL): confirmed code defects in production mode

| SEC | Sev. (`04`) | Reproduced paths | Tests | Condition |
|---|---|---|---|---|
| **SEC-27** (new) | **Critical** | Refresh token not issued by the server accepted; session for another user | `AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01` | None (unconditional) |
| SEC-01 | Critical (cond.) | Client `tenantId`/`membershipId` accepted at legacy login; tenant-B document read with injected tenant | `AUTH-LOGIN-TENANT-INJECT-01/02`, `AUTH-LOGIN-MEMBERSHIP-INJECT-01` | `TENANT_LOGIN_REQUIRED` unset (BD-02) |
| SEC-02 | Critical | (i) cross-tenant PATCH; (ii) mass-assignment of tenant/owner, status/verification, `fileUrl`, audit/`deletedAt`; (iii) stored path outside `uploads/` read into ZIP and served; stored `http://` URL fetched by the server (SSRF) | `DOC-PATCH-CROSS-01`, `DOC-META-*` (4), `DOC-STORAGE-TRAVERSAL-01/02`, `DOC-STORAGE-SSRF-01/02` | `documents:update` holder |
| SEC-23 | Low (cond.) → **effectively Critical if the condition holds** | Production server **starts** without JWT secrets; a token signed with the public default secret is accepted | `AUTH-JWT-BOOT-01`, `AUTH-JWT-DEFAULT-FORGE-01` | JWT secrets unset in production (BD-02) |
| SEC-04 | High | `search` and `driversOnly` widen the HR Manager's and the partner-agency manager's employee scope to other tenants, NULL-tenant and non-granted employees | `EMP-SEARCH-SCOPE-01/02`, `EMP-DRIVERS-SCOPE-01/02` | — |
| SEC-05 | High | Cross-tenant verify, reject, renew, archive, unarchive (and PATCH, SEC-02) | `DOC-VERIFY/REJECT/RENEW/ARCHIVE/UNARCHIVE-CROSS-01` | — |
| SEC-06 | High | Upload notifications reach SA/HRM/CO in **other** tenants, and do not follow the document's owner tenant | `NOTIF-FANOUT-CROSS-01`, `NOTIF-FANOUT-OWNER-01` | — |
| SEC-07 | High | Expiring list; employee `documents`/`compliance` sub-resources; compliance alerts, expiring, employee; recycle-bin list and restore | `DOC-EXPIRING-CROSS-01`, `DOC-EMP-SUBRES-CROSS-01`, `COMP-ALERTS/EXPIRING/EMP-CROSS-01`, `RB-LIST/RESTORE-CROSS-01` | — |
| SEC-08 | High (cond.) | Tenant-B document rows in `/reports/preview` | `REP-PREVIEW-CROSS-01` | `TENANT_SAFE_REPORTS_ENABLED` unset (BD-02) |
| SEC-09 | High | L1 list; L2 by-id/board/candidates/stats; L3 stage details; L4 candidate assignments; L5 notes add/delete; L6 assignment delete; L8 cross-workflow reorder; L9 assignments stamped without tenant | 9 `WF-*` tests | — |
| **SEC-28** (new) | **High** | Cross-tenant assign, advance, flag, stage rename, workflow rename | `WF-ASSIGN/ADVANCE/FLAG/STAGE-UPDATE/UPDATE-CROSS-01` | — |
| SEC-10 | High | Attendance created for a tenant-B employee | `ATT-CREATE-CROSS-01` | — |
| SEC-12 | Medium | Refresh, switch-then-refresh and 2FA drop the selected tenant; **revoked membership keeps working** through the access token and through refresh | `AUTH-REFRESH-PRESERVE-01`, `AUTH-SWITCH-REFRESH-01`, `AUTH-2FA-PRESERVE-01`, `AUTH-REVOKE-ACCESS-01`, `AUTH-REVOKE-REFRESH-01` | Multi-membership users |
| SEC-14 | Medium | Authenticated upload attached to a tenant-B employee | `DOC-UPLOAD-CROSS-01` | — |
| SEC-15 | Medium | Anonymous upload attached to an existing applicant | `DOC-PUBLIC-UPLOAD-01` | None (no authentication) |
| SEC-18 | Medium | Contract linked to a tenant-B document | `DOC-CONTRACT-LINK-CROSS-01` | — |
| SEC-22 | Medium | `2026-02-30` accepted and stored as `2026-03-02` | `ATT-INVALID-DATE-01` | — |
| SEC-24 | Low | A **live** (not soft-deleted) document hard-deleted through the recycle-bin API | `RB-HARD-LIVE-01` | "System Admin" role |
| SEC-25 | Low → **Medium** (impact now shown) | The preference update re-points the caller's preference row to **another user** (mass-assignment of `userId`) | `NOTIF-PREFS-MASS-01` | Authenticated |
| **SEC-29** (new) | Medium | `PATCH /notifications/:id/read` marks another tenant's user's notification read | `NOTIF-READ-CROSS-01` | — |
| **SEC-30** (new) | Medium | `GET /logs` lists other tenants' audit entries | `LOG-LIST-CROSS-01` | `logs:read` |
| **SEC-31** (new) | Medium | Contracts list returns tenant-B contracts | `DOC-CONTRACT-LIST-CROSS-01` | — |
| **SEC-32** (new) | Medium | Compliance alert of tenant B updated | `COMP-ALERT-UPDATE-CROSS-01` | `compliance:update` or a role listed on the route |

### 4.2 Not reproduced: secure in this configuration (PASS)

| Path | Tests | Result |
|---|---|---|
| Server-side tenant derivation at login (no injected fields) | `AUTH-LOGIN-DERIVE-01` | Session tenant = home tenant |
| `login-v2`: own, foreign company, removed membership | `AUTH-LOGINV2-OWN/FOREIGN/REMOVED-01` | Own 200; foreign and removed 401 `AUTH.INVALID_CREDENTIALS` |
| `switch-tenant`: own, foreign | `AUTH-SWITCH-OWN/FOREIGN-01` | Own 200; foreign 401 `AUTH.TENANT_MEMBERSHIP_REQUIRED` |
| Document list, search, KPI, detail, file, bulk ZIP, by-entity | `DOC-LIST/SEARCH/KPI/DETAIL/FILE/BULK/BYENTITY-CROSS-01` | Filtered or 404 |
| Employee list, detail, update, export, agency grants | `EMP-LIST/DETAIL/UPDATE/EXPORT-CROSS-01`, `EMP-GRANT-01` | Filtered or 403 (without `search`/`driversOnly`) |
| Attendance read, update, delete | `ATT-READ/UPDATE/DELETE-CROSS-01` | 404/403 |
| Profile notes: list, create, update, delete across tenants | `PN-*-CROSS-01` | 403 |
| Notifications: list, delete, bulk mark-read | `NOTIF-LIST/DELETE-CROSS-01`, `NOTIF-READ-CROSS-02` | Scoped |
| Recycle-bin related-records and hard-delete preview | `RB-RELATED-CROSS-01` | No tenant-B data |
| RBAC baseline: Read Only cannot PATCH; Recruiter cannot DELETE documents; HR Manager cannot delete logs | `RBAC-*` | 403 |
| Unauthenticated access | `AUTH-UNAUTH-01` | 401 |

### 4.3 What this means for TW-025 (not a root-cause statement)

| TW-025 hypothesis (`04` §3.2) | Phase 1.0 evidence | Status |
|---|---|---|
| (a) Authorized platform access | Platform admin reads tenant B (`AUTH-PLATFORM-01`). The "System Admin" role name also crosses tenants via `?tenantId=` (`BD01-SYSADMIN-TENANT-OVERRIDE`). | Business decision (BD-01, BD-03); facts of the report unknown (BD-04) |
| (b) Selected-tenant filter defect | Session tenant drift reproduced (SEC-12). Document list and detail disagree for mismatched `tenantId` (`BD09-DOC-MISMATCH`). | Defect **confirmed in code**; whether it caused the report: **NOT_YET_VERIFIED** |
| (c) Cross-tenant vulnerability | Many cross-tenant paths reproduced (§4.1). Notification fan-out (SEC-06) and the unscoped expiring and compliance lists (SEC-07) show tenant-B **document names** to tenant-A staff without any attack. | Defects **confirmed in code**; whether one of them caused the report: **NOT_YET_VERIFIED** |

The most plausible *non-malicious* explanations of "KLC documents visible in TempWorks" are SEC-06 (notifications and e-mails), SEC-07 (expiring, compliance and recycle-bin screens), and the SEC-12/SEC-13 drift. This is a ranking of hypotheses for BD-04, not a finding.

## 5. Decision probes (OBSERVED, no verdict)

These record current behaviour against the labelled alternatives of a **pending** decision. None of them assumes an answer. The alternative-scenario wording is in `12` §5.

| Probe | Decision | Observed behaviour | If the decision is A … | If the decision is B … |
|---|---|---|---|---|
| `BD01-SYSADMIN-TENANT-OVERRIDE` | BD-01 | A tenant-A user with the "System Admin" **role** (no `PlatformAdmin` row) reads a tenant-B document with `?tenantId=` (HTTP 200) | Platform role: intended | Tenant administrator: cross-tenant defect (SEC-11) |
| `BD01-DOC-DELETE-CROSS` | BD-01 | Same user deletes a tenant-B document: allowed | Platform role: intended | Tenant administrator: defect |
| `BD01-LOG-DELETE-CROSS` | BD-01 | Same user deletes a tenant-B audit log entry: allowed | Platform role: intended (still questionable for audit integrity) | Tenant administrator: defect (SEC-20) |
| `BD01-RB-HARD-CROSS` | BD-01 | Same user **permanently** deletes a tenant-B recycle-bin document: allowed | Platform role: intended | Tenant administrator: defect |
| `BD06-GLOBAL-TEMPLATE` | BD-06 | The NULL-tenant (global) workflow is visible to tenant A **and modifiable** by tenant A's HR Manager (PATCH 200, persisted) | Shared, editable by everyone | Read-only shared template: defect |
| `BD08-PLATFORM-NOTIFICATIONS` | BD-08 | The platform admin receives the notification for a tenant-A upload | Platform staff opted in: intended | Owner tenant only: defect |
| `BD09-DOC-MISMATCH` | BD-09 | `documents.tenantId = A`, owner in B: **listed** for tenant A, detail **404**. `tenantId = B`, owner in A: **not listed**, detail **200**. | — | — (inconsistency regardless of the decision; SEC-13) |
| `BD09-DOC-NULL-TENANT` | BD-09 | NULL-tenant document owned by a tenant-A employee: detail 200, not in the list | Backfill to owner tenant: becomes listed | Leave NULL: stays hidden from the list |
| `BD31-STAGE-APPROVAL-BYPASS` | BD-31 | Advancing past an approval stage without approval is refused (403 `WORKFLOW.APPROVAL_PENDING`) | — | — (matches every proposed alternative) |
| `BD32-NOTE-AUTHOR` | BD-32 | A recruiter deletes another author's workflow note (200) | Notes are shared team records: intended | Author-only edits: defect |
| `BD-ROLE-READONLY-NOTE` | Role matrix (`12`) | A Read Only user creates a profile note and deletes another author's note (SEC-19) | — | — (contradicts the role name; see `12` §3) |

## 6. Fixture and migration findings

These are **not** application security defects. They affect the reliability of fresh installs, disaster recovery and any future schema change.

| ID | Finding | Evidence | Impact | Proposed handling |
|---|---|---|---|---|
| **MIG-01** | `prisma migrate deploy` cannot build a schema from an empty database. The first folder migration, `profile_notes`, fails with `P3018` / `42P01 relation "users" does not exist`. The folder migrations are incremental patches on top of a `db push` base. | `evidence/A-migrate-deploy-empty.txt`; `09` §2.1 | A fresh environment cannot be built by the production command alone. The DR drill relies on the `db push` + hand-written SQL + `resolve --applied` recipe. | Document the recipe as the only supported fresh-install path. A baseline migration needs product-owner approval (schema-process change). |
| **MIG-02** | `saas_phase249_attendance_locked_period_tenant` is not idempotent: `relation "attendance_locked_periods_tenant_year_month_key" already exists` when run after the base schema | `evidence/B3-exec-saas_phase249_attendance_locked_period_tenant.txt` | The repository recipe marks it applied without running it; any environment where it was *executed* twice would fail | **Phase 1.0-R:** no longer recorded as applied; postconditions checked (4/5 hold, the partial NULL-tenant index is missing); attendance results qualified; root cause and proposed forward fix in `15` §3–§4 (MRB-02) |
| **FIX-01** | Startup DDL logs `null value in column "updatedAt" of relation "finance_transaction_types" violates not-null constraint` on a fresh database; the server still starts | `.work/B5-server-bootstrap.log` | Default finance transaction types may be missing on fresh installs (TW-026 area) | Verify on a production-shaped clone before Phase 6 |
| **FIX-02** | `schema.prisma` disagrees with the production-shaped schema (C vs B: +615/−10 lines). For example `employees_email_key` and `employees_employeeNumber_key` are global in `schema.prisma` and per-tenant in production. | `evidence/schema-diff-C-vs-B.diff` | Any `db push`-based test (including Phase 0 E-4) tests a different database; `prisma migrate diff` cannot be trusted as a drift signal | Every test fixture must use Mode B (`09` §2.2). Reconciling `schema.prisma` is a separate, approved item. |
| **FIX-03** | `drift-heal` applied 120/120 statements on a freshly built database | `.work/B5-server-bootstrap.log` | Part of the production schema exists only through boot-time DDL | Already reflected in the Mode B recipe |

**REV-001 statement.** The production migration path was **validated and found to fail** from an empty database (MIG-01). It was **not** replaced by `db push`. Mode C (`db push`) exists only as a labelled diagnostic. Mode B follows the repository's own documented recipe and runs the real `migrate deploy`, the real server boot and the canonical seed.

## 7. Coverage of the Phase 0 register

| SEC | HTTP-tested in Phase 1.0? | Outcome |
|---|---|---|
| SEC-01 | Yes | Reproduced (cond.) |
| SEC-02 | Yes | Reproduced: (i), (ii) and (iii), including file read and SSRF |
| SEC-03 | Indirectly | Systemic cause of most reproduced defects. `GUARD-PILOT-01` proves the suite runs with the pilot off. |
| SEC-04 | Yes | Reproduced (search, `driversOnly`); other employee paths secure |
| SEC-05 | Yes | Reproduced, except delete (BD-01 probe) |
| SEC-06 | Yes | Reproduced |
| SEC-07 | Yes | Reproduced; related/preview secure |
| SEC-08 | Yes (1.0-R) | `/reports/preview` reproduced; saved-report run returns foreign rows (`REP-RUN-CROSS-DATA-01`); running another tenant's report is refused (`REP-RUN-IDOR-01`) |
| SEC-09 | Yes (1.0-R) | L1–L9 and L11 reproduced; **L10 latent** (route shadowed, tripwire `WF-PICKER-ROUTE-01`); L12 as decision probes (BD-01, BD-06) |
| SEC-10 | Yes (1.0-R) | Create and `bulk-apply` reproduced; `POST /attendance/bulk` rejects every body (BD-42), **not testable** |
| SEC-11 | As decision probes | `BD01-*` (behaviour recorded; verdict depends on BD-01) |
| SEC-12 | Yes | Reproduced, including revocation (new aspect) |
| SEC-13 | As decision probes | `BD09-*` (inconsistency confirmed) |
| SEC-14 | Yes | Reproduced |
| SEC-15 | Yes | Reproduced (attach to applicant); photo overwrite not tested |
| SEC-16 | Partly (1.0-R) | Static `/uploads` served without authentication: reproduced (`DOC-STORAGE-STATIC-UNAUTH-01`). Public-read cloud objects: not testable with the local driver |
| SEC-17 | Indirectly | Visible in the effective role matrix (`12` §2); no behaviour change tested |
| SEC-18 | Yes | Reproduced |
| SEC-19 | Partly | Tenant gates secure; role gap shown (`BD-ROLE-READONLY-NOTE`) |
| SEC-20 | As decision probe | `BD01-LOG-DELETE-CROSS`; HR Manager denied (`RBAC-HR-LOGDELETE-01`) |
| SEC-21 | Partly (1.0-R) | `deletedAt` on `PATCH /employees/:id` reproduced; `tenantId` stripped on employees and workflows; documents (SEC-02), notifications (SEC-25). The remaining ~55 bodies are static only (`12` §7) |
| SEC-22 | Yes | Reproduced |
| SEC-23 | Yes | Reproduced (boot without secrets; default-secret forgery) |
| SEC-24 | Yes | Reproduced (live-document guard) |
| SEC-25 | Yes | Reproduced, with higher impact than assessed in Phase 0 |
| SEC-26 | No | Informational |
| SEC-27 … SEC-32 | Yes | Reproduced (Phase 1.0) |
| SEC-33, SEC-34 | Yes (1.0-R) | Reproduced (`13` §5) |

## 8. Release-blocking status (REV-007)

The criteria are defined in `04` §7. Applied to this baseline:

| Criterion | Status |
|---|---|
| Open **Critical** findings | **3 unconditional or likely**: SEC-27, SEC-02, and SEC-01 (conditional; blocking until BD-02 confirms `TENANT_LOGIN_REQUIRED=true` in writing, and the code fix is required regardless). SEC-23 is treated as Critical until BD-02 confirms the secrets are set. |
| Open **High** tenant-isolation findings | SEC-04, SEC-05, SEC-06, SEC-07, SEC-08 (cond.), SEC-09, SEC-10, SEC-28, SEC-33 (1.0-R); SEC-11 pending BD-01 |
| Release of any Software 2 functional work | **Blocked** until the Critical findings are fixed and their tests are PASS, and each High finding is fixed or carries a written, time-limited risk acceptance by the product owner (`04` §7) |

## 9. Proposed Phase 1.1 scope (proposal only; requires review and product-owner authorization)

Ordered by risk. Each slice is small and turns specific XFAIL tests into PASS without changing any other outcome.

| Slice | Content | Tests that must turn PASS | Needs approval of |
|---|---|---|---|
| 1.1-a | **SEC-27**: verify every token cryptographically before any claim is used, bind the full token with a keyed digest, rotate atomically, handle replay and revocation (detailed proposal: `14`). **SEC-23**: refuse to boot in production without strong, distinct JWT secrets. | `AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01`, `AUTH-JWT-BOOT-01`, `AUTH-JWT-DEFAULT-FORGE-01` | BD-11 (stored refresh tokens become invalid; one forced re-login) |
| 1.1-b | **SEC-02**: explicit `UpdateDocumentDto` whitelist; storage-root containment and no arbitrary fetch in `fetchDocumentBuffer`. **SEC-01**: real login DTO, tenant derived server-side. | `DOC-META-*`, `DOC-STORAGE-*`, `AUTH-LOGIN-*-INJECT-*` | — |
| 1.1-c | **SEC-12**: carry and re-validate tenant and membership through refresh, switch and 2FA; reject revoked memberships | `AUTH-REFRESH-PRESERVE-01`, `AUTH-SWITCH-REFRESH-01`, `AUTH-2FA-PRESERVE-01`, `AUTH-REVOKE-*` | BD-11 |
| 1.1-d | Document caller threading (**SEC-05, SEC-14, SEC-18, SEC-31**) using the existing helpers | `DOC-*-CROSS-01` (XFAIL ones), `DOC-UPLOAD-CROSS-01`, `DOC-CONTRACT-*-CROSS-01` | BD-01 for the delete path |
| 1.1-e | Production-mode scoping for workflow (**SEC-09, SEC-28**), compliance, expiring, recycle bin (**SEC-07, SEC-32**), notifications (**SEC-06, SEC-29**), logs (**SEC-30**), employees (**SEC-04**), attendance (**SEC-10**), reports (**SEC-08**) | Corresponding XFAIL tests | BD-06, BD-08 |
| Later | SEC-15, SEC-22, SEC-24, SEC-25, SEC-19 roles; data backfill (BD-09) | Corresponding XFAIL tests | BD-09, BD-32, role decisions in `12` |

Every slice keeps every currently-PASS test passing. A slice may remove an expectation entry only together with the fix that turns its test into a PASS.

## 10. Items that need product-owner decisions

| Item | Why | Reference |
|---|---|---|
| BD-02: production configuration values (not secrets) | Determines whether SEC-01, SEC-08 and SEC-23 are live in production | `08` |
| BD-04: facts of the TW-025 report | Root cause of the incident (NOT_YET_VERIFIED) | `04` §3.3 |
| BD-01: "System Admin" role semantics | Verdict of 4 OBSERVED probes and SEC-11/SEC-20 | §5, `12` §5 |
| BD-06, BD-08, BD-09, BD-32 | Verdicts of the corresponding probes | §5 |
| BD-11: one forced re-login | Consequence of fixing SEC-27 and SEC-12 | §9 |
| Role semantics observed in `12` (for example Read Only writing notes; Finance reading documents through role lists) | Role behaviour is **not** changed without approval | `12` §3 |
| A baseline migration for MIG-01, and reconciling `schema.prisma` (FIX-02) | Schema-process change | §6 |
