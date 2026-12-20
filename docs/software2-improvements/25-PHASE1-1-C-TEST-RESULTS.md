# 25 — Phase 1.1-C Test Results

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (draft PR #1) |
| Tested head | `57e76f5` (code and tests; the documentation commit that follows changes no code) |
| Baseline | reviewed head `4b7cdb8`: 265 tests — PASS 208, XFAIL 41, OBSERVED 16 |
| Environment | Local, synthetic. Dedicated PostgreSQL 16 on loopback, `NOSUPERUSER` role, fresh databases; compiled server with `NODE_ENV=production`, pilot flags absent, egress guard on; **local storage driver** with synthetic files (`09`, `13`). **No production system, object, credential or document was used.** |
| Runner | `cd backend && npm run build && env -i PATH="$PATH" HOME=/root node test/security/run.mjs` |

## 1. Commands and exit codes

| Command | Exit | Result |
|---|---|---|
| `backend: npm run build` | 0 | — |
| `backend: npx tsc --noEmit -p tsconfig.json` | 0 | — |
| `backend: node test/security/run.mjs` (full suite) | 0 | 291/291 executed; **PASS 234, XFAIL 39, OBSERVED 18; FAIL 0, XPASS 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0** |
| `backend: npx ts-node scripts/contracts/contracts-sync-harness.ts` | 0 | 34 passed, 0 failed |
| `backend: npm run saas:validate` | 0 | All 6 suites passed |
| `backend: npm run saas:scan` (report-only) | 0 | 397 findings (base 397); delta §6 |
| `backend: npm run saas:scan:annotations` (warn-only) | 0 | `UNKNOWN_REASON=19, WRONG_PATH=1` (base 20 / 1); no annotation added |
| root: `npm run build` (Vite) | 0 | chunk-size warnings only (pre-existing) |
| root: 26 static checks | 18 pass, 8 fail | all 8 failures identical to the base (§5) |

Frontend type checking: the repository has no root `tsconfig.json`; the Vite build does not type-check (unchanged from the base).

## 2. Suite runs during the phase (transparency)

| Run | Result | Cause | Fix |
|---|---|---|---|
| 1 | PASS 228, XFAIL 38, FAIL 3, XPASS 3, INFRA 1, OBSERVED 18 | (a) `DOC-PUBLIC-UPLOAD-01`, `DOC-STORAGE-STATIC-UNAUTH-01` XPASS — genuine; (b) `REP-PREVIEW-SAME-01` FAIL + `REP-PREVIEW-CROSS-01` XPASS — **spurious**: the new fixture rows pushed both marker rows out of the 50-row preview window; (c) `DOCP-RB-PREVIEW-01` FAIL — the hard-delete **preview** demanded the System-Admin-only permanent-delete capability, breaking a legitimate HR / Compliance workflow; (d) `DOCC-STATIC-CONF-01` INFRA — HEAD refusal carried a JSON content type with no body; (e) `DOCC-CAP-ATTENDANCE-01` — test false positive (the 404 body echoes the requested id) | (a) expectations removed; (b) the probes filter on their two marker rows (invariant unchanged, CROSS is XFAIL again); (c) preview uses the recycle-bin capability (`restore` action), the delete still requires permanent-delete; (d) empty 404 for HEAD; (e) id check only on 2xx |
| 2 | PASS 233, XFAIL 39, SETUP_ERROR 1 | `DOCC-CAP-ATTENDANCE-01`: the ZIP parser was given the 403 JSON body | archive inspected only on 2xx |
| 3 (final) | **PASS 234, XFAIL 39, OBSERVED 18, nothing else** | — | — |

## 3. Former XFAIL → PASS (2 expectations removed)

| Test | Finding | Invariant | Why it passes now |
|---|---|---|---|
| `DOC-PUBLIC-UPLOAD-01` | SEC-15 | `PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN` | the upload needs the application capability (`23` §9) |
| `DOC-STORAGE-STATIC-UNAUTH-01` | SEC-16 (local static part only) | `FILES_REQUIRE_AUTHORIZATION` | static allow-list (`23` §2.2) |

SEC-16 is **not** closed by this: historical public-read remote objects, personal images (BD-46) and `fileUrl` in responses (BD-47) remain (`23` §2.4).

Accounting: 265 + 26 new = 291. PASS 208 + 24 new + 2 former XFAIL = 234. XFAIL 41 − 2 = 39. OBSERVED 16 + 2 new probes = 18.

## 4. New tests: `backend/test/security/tests/13-private-storage.test.mjs` (24 PASS, 2 OBSERVED)

| Test | Proves |
|---|---|
| `DOCC-STATIC-CONF-01` | GET and HEAD of confidential files (new key format, historical `/uploads/secfix`, finance, vehicle, profile-note, work-history) via the anonymous static route → 404, no bytes |
| `DOCC-STATIC-TRAVERSAL-01` | encoded / double-encoded traversal through a public prefix, encoded slashes → no bytes |
| `DOCC-STATIC-PUBLIC-01` | agency logo still public (200, nosniff); POST refused |
| `DOCC-FILE-SAME-01` | same-tenant authorised read: bytes, `private, no-store`, nosniff, sandbox CSP, inline PDF; `?download=1` → attachment; no locator in the filename |
| `DOCC-FILE-HIST-01` | historical `/uploads/<path>` and bare-key locators readable through the authorised route |
| `DOCC-FILE-ACTIVE-01` | stored HTML is never served as HTML, always an attachment |
| `DOCC-FILE-CROSS-01` | cross-tenant and anonymous reads refused; tenant B positive control |
| `DOCC-FILE-MISSING-01` | missing file → generic 404, locator not echoed |
| `DOCC-ATT-SAME-01` | finance, vehicle, work-history and profile-note attachments: same-tenant read with private headers |
| `DOCC-ATT-CROSS-01` | tenant-B attachments refused for tenant A; anonymous refused |
| `DOCC-ATT-PATH-01` | an attachment cannot be fetched through another parent (own employee / vehicle + foreign child) |
| `DOCC-CAP-ATTENDANCE-01` | `attendance:read`-only principal reads own-tenant attendance documents only; not employee / applicant / other-tenant documents, not the list, not via bulk |
| `DOCC-CAP-ATTENDANCE-MUT-01` | same principal cannot edit, verify, archive, delete or upload (row unchanged) |
| `DOCC-CAP-EMPREADER-01` | `employees:read`-only principal: no documents in employee detail or `/employees/:id/documents`, no file |
| `DOCC-OWNER-ATT-SPLIT-01` | attendance record tenant ≠ employee tenant → document denied to both tenants (platform reaches it) |
| `DOCC-OWNER-MOVE-01` | after the owner moves to another tenant (documented fixture step), the old tenant loses file, detail and list; the new tenant does not gain the conflicting row |
| `DOCC-OWNER-REPORT-01` | inconsistency report finds the synthetic `ATTENDANCE_SPLIT`, `CONTRACT_FOREIGN_DOC` (other tenant, other employee) and `CONTRACT_DOC_DELETED` rows; data hash unchanged |
| `DOCC-INVENTORY-01` | storage inventory: `MISSING_LOCAL`, `SYMLINK_LOCAL`, `UNRECOGNIZED` (SSRF canary URL, traversal), `MULTI_REFERENCED`, logo = public-asset, photo = personal-image, historical formats, attachment sources confidential; no file names or locators in the output; data hash unchanged; non-loopback DB and unconfirmed ACL probe refused |
| `DOCC-CONTRACT-LINKS-01` | existing links to another employee's, another tenant's and a soft-deleted document → `UNAVAILABLE`, ids withheld; no `fileUrl` in contract responses; stored links not rewritten |
| `DOCC-BULK-LIMITS-01` | 413 for file count, aggregate (stored sizes), per-file (stored size) and per-file (actual bytes, understated stored size); a valid archive succeeds right after (counters released); private headers |
| `DOCC-RACE-RESTORE-PURGE-01` | concurrent restore and permanent delete: never both succeed, the row state matches the winner |
| `DOCC-PUBLIC-UPLOAD-01` | public upload refused (403, no row) with no token, another application's token, a tampered, an expired and a malformed token |
| `DOCC-PUBLIC-UPLOAD-OK-01` | the application's own token uploads to that application (apply flow preserved) |
| `DOCC-PUBLIC-PHOTO-01` | another applicant's photo cannot be replaced, with or without a foreign token |
| `BD46-PERSONAL-IMAGE-STATIC` (OBSERVED) | profile photo served anonymously (HTTP 200) — current public-read model, BD-46 |
| `BD01-DOC-SCOPE-MATRIX` (OBSERVED) | §7 |

Fixture additions (`seed-security.mjs`, all synthetic): custom roles `SECFIX Attendance Clerk` (`attendance:read`) and `SECFIX Employee Reader` (`employees:read`) with users `U_A_ATTCLERK`, `U_A_EMPREADER`; `E_C_A`, `E_C_A2`, `E_C_MOVE`; `D_C_*` documents and files; finance records, vehicles, work-history entries, profile-note attachments in both tenants; contracts `C_C_*`; a split attendance record; a public logo and a personal photo. The suite server runs with test-scale bulk limits (20 files, 100 000 B per file, 200 000 B total).

Not behaviourally tested (documented, code-reviewed): bulk timeout, cancellation and concurrency (not deterministic over HTTP with small files); the S3/Spaces private ACL (no isolated object store, `24` §6); contract create / update concurrency with document deletion (guaranteed by `FOR SHARE` / `FOR UPDATE`, `23` §8).

## 5. Baseline failures versus new failures (static checks)

Each failing check was run in a worktree of the reviewed head `4b7cdb8` and its output compared line by line (paths normalised):

| Check | Base `4b7cdb8` | Head | Differing lines | New failure? |
|---|---|---|---|---|
| `i18n:check-keys` | fail | fail | 0 | No (all new error codes are in all six locales) |
| `i18n:check-backend` | fail | fail | 0 | No |
| `i18n:check` (aggregate of the i18n checks) | fail | fail | 0 | No — note: `21` counted 7 failing checks and omitted this aggregate; it failed there too |
| `doc:license-autofill-check` | fail | fail | 0 | No |
| `agency-tenant:check` | fail | fail | 0 | No |
| `reports-phase-b:check` | fail | fail | 0 | No |
| `tenant-filter:check` | fail | fail | 0 | No |
| `phase1:check` | fail | fail | 0 | No |
| other 18 checks | pass | pass | — | — |

## 6. Scanner delta (`saas:scan`, report-only)

Total 397 at base and head. Line-number-normalised diff:

- **+1** `IMPORT src/common/storage/confidential-file.ts` — a type-only `PrismaService` import; the helper's only query path is `DocumentAccessPolicy.assertCanAttach` (owner tenant gate).
- **−1** `USAGE src/documents/documents.service.ts` `this.prisma.document.findFirst` — replaced by the policy's `withSharedDocument('download')`.
- Annotations: one `contracts-pilot-scope` annotation disappeared with the rewritten contract query (transactional, policy-gated). **No suppression annotation was added.**

## 7. Decision probes (OBSERVED; no pass or fail)

`BD01-DOC-SCOPE-MATRIX` (REV-028), observed:

| Caller | Request | Observed |
|---|---|---|
| PlatformAdmin | list, no filter (All Tenants view of the selected tenant) | 200; tenant-B document not listed (platform session tenant is the owner tenant) |
| PlatformAdmin | list `?tenantId=B` | 200; listed |
| PlatformAdmin | by-id tenant-B document (authorised cross-tenant) | 200 |
| Tenant user with role "System Admin" (A) | list `?tenantId=B` | 200; **listed** (legacy role-name override) |
| Tenant user with role "System Admin" (A) | by-id tenant-B document | 404 |
| Multi-membership user, tenant A selected | list | not listed |
| Tenant HR (A) | list `?tenantId=B` | filter ignored; not listed |
| Tenant HR (A) | by-id tenant-B document (unauthorised cross-tenant) | 404 |

The list/by-id disagreement for the "System Admin" role name is the REV-028 release blocker (BD-01). `DOCUMENT_LIST_OVERRIDE_AUTHORITY=platform-admin` removes it; it is not the default.

The 16 earlier probes are unchanged in outcome.

## 8. Remaining XFAIL (39): findings still open

Runner tally: SEC-04 ×4, SEC-06 ×2, SEC-08 ×2, SEC-09 ×15, SEC-10 ×2, SEC-21 ×1, SEC-22 ×1, SEC-25 ×1, SEC-28 ×7, SEC-29 ×1, SEC-30 ×1, SEC-33 ×1, SEC-34 ×1 (the tally counts a test under its expectation's finding).

| Area | Tests |
|---|---|
| Employees (SEC-04) | EMP-SEARCH-SCOPE-01/02, EMP-DRIVERS-SCOPE-01/02 |
| Notifications (SEC-06, SEC-25) | NOTIF-FANOUT-CROSS-01, NOTIF-FANOUT-OWNER-01, NOTIF-READ-CROSS-01, NOTIF-PREFS-MASS-01 |
| Reports (SEC-08) | REP-PREVIEW-CROSS-01, REP-RUN-CROSS-DATA-01 |
| Workflow (SEC-09, SEC-28, SEC-33, SEC-34) | WF-* (24 tests) |
| Attendance (SEC-10, SEC-22) | ATT-BULKAPPLY-CROSS-01, ATT-CREATE-CROSS-01, ATT-INVALID-DATE-01 |
| Logs (SEC-20) | LOG-LIST-CROSS-01 |
| Mass assignment (SEC-21) | EMP-MASS-DELETEDAT-01 |

None of them is a document path. They are out of the Phase 1.1-C scope (workflow security and the other slices are not authorised).
