# 07 — Baseline Validation Report

| Item | Value |
|---|---|
| Commit under test | `63527e88f8b4b93c02cddeb78912b69be2028526` (unmodified working tree) |
| Date | 2026-12-04 |
| Environment | Isolated cloud container, Linux, Node v22.23.5, npm 10.9.9 |
| Dependencies | `npm install` in the repository root and in `backend/` (exit 0 for both) |
| Database | Disposable local PostgreSQL 16 cluster: role `tw_fixture`, database `tempworks_fixture`, **synthetic data only**. The schema was created with `prisma db push` from `schema.prisma` (**not** the production migration path, see §6). It was seeded with the repository's own `npm run seed` and `npm run seed:dummy`. It was stopped at the end of Phase 0. **REV-001 note:** `db push` is *schema creation*, not validation of the production migration path. Phase 1.0 validated that path separately (it fails on an empty database, MIG-01) and built a production-shaped fixture (`09` §2, `10` §6). |
| Production access | **None.** No production URL, credential or database was used. |
| Side effects | Several scanners and harnesses rewrite tracked files under `backend/reports/saas/**`. After every run these were restored with `git checkout -- backend/reports`; the Phase 0 commit contains no such changes. |

Rules followed: a check is reported as **PASS** only if it was executed and exited 0 with no failing case. "Not executed" means it was not run (with the reason). Exit codes were recorded from the actual runs.

## 1. Summary

| Category | Executed | Pass (exit 0) | Fail | Not executed |
|---|---|---|---|---|
| Builds and type checks | 4 | 3 (frontend build, backend `tsc --noEmit`, backend build) | 1 (frontend type check impossible: no `tsconfig.json`) | — |
| Lint | 1 | 0 | 1 (backend lint: no ESLint configuration) | Frontend: no lint script |
| Prisma | 2 | 2 | 0 | — |
| Frontend/static Node checks (root `package.json`) | 26 | 19 | 7 | — |
| Backend static validation and scanners | 8 | 7 (3 of them report-only with findings) | 1 (`saas:scan:strict`) | — |
| DB-backed harnesses (fixture) | 29 npm scripts (the pilot-regression aggregate wraps 12 sub-harnesses) | 9 | 20 | Live HTTP probe `saas:phase2-diagnostics` (needs a deployed app and a JWT) |
| Security (`npm audit`) | 2 | — | Root: 3 vulnerabilities; backend: 43 vulnerabilities | — |
| CI (GitHub Actions) | 0 | — | — | **Blocked:** runs refused (billing/spending limit); the workflow is manual-only anyway |
| Unit / e2e test suites | — | — | — | **None exist** (no jest/vitest config, no spec files) |

## 2. Builds, type checks, lint, Prisma

| Command | Location | Exit | Result |
|---|---|---|---|
| `npm run build` (Vite) | root | **0** | Built in ~15.5 s. Warning: some chunks larger than 500 kB (`build.chunkSizeWarningLimit`). |
| `npx tsc --noEmit -p tsconfig.json` | root | **1** | No `tsconfig.json` exists for the frontend, so the frontend is **never type-checked** (Vite only transpiles). This is a pre-existing gap, not a code error. The audit found at least one type-level defect that a type check would catch (BUG-13, BUG-14 in `03`). |
| `npx tsc --noEmit -p tsconfig.json` | backend | **0** | No type errors. |
| `npm run build` (Nest) | backend | **0** | — |
| `npm run lint` | backend | **2** | ESLint is not a project dependency and there is no ESLint configuration in the repository. The script resolved to an ESLint 10.1.0 installed globally in the environment, which aborts with "couldn't find an eslint.config.(js\|mjs\|cjs) file". **Lint is effectively not configured.** |
| `npx prisma generate` | backend | 0 | Prisma Client 7.5.0 generated. |
| `npx prisma validate` | backend | 0 | "The schema at prisma/schema.prisma is valid". There is also an update notice for a newer Prisma version (not acted upon). |

## 3. Static checks (root `package.json` scripts)

| Script | Exit | Result / failing items |
|---|---|---|
| `i18n:check-keys` | **1** | `de`, `ru`, `sk`, `tr` `pages.json`: each missing 32 keys (`settings.directZip.*`). `pseudo` (dev-only) locale: `pages.json` missing 4,799 keys; namespace files `auth`, `common`, `dashboard`, `enums`, `errors`, `public`, `ui` missing. 12 findings in total. |
| `i18n:check-literals` | 0 | Heuristic, warn-only: 46 suspicious hard-coded JSX literals (several are false positives from type annotations; 21 in `src/app/pages/attendance`). |
| `i18n:check-backend` | **1** | 6 notification event keys (12 title/body entries) have no EN catalog entry: `events.documentApproved`, `events.documentRenewed` (`documents.service.ts`), `events.financeDeductionProcessed` (`finance.service.ts`), `events.pipelineDeadlineNear`, `events.employeeContractEnded`, `events.employeeContractExpiring` (`notifications.service.ts`). |
| `rbac:check` | 0 | All 49 frontend permission keys are seeded; finance flow consistent. |
| `tenant:check` | 0 | — |
| `ui:error-check` | 0 | — |
| `superuser:check` | 0 | — |
| `date:check` | 0 | — |
| `phone:check` | 0 | — |
| `doc:name-check` | 0 | — |
| `doc:meta-check` | 0 | — |
| `doc:license-autofill-check` | **1** | 1 failing assertion: "auto-fill is gated to EMPLOYEE entity type". |
| `candidate-conversion:check` | 0 | — |
| `agency-tenant:check` | **1** | 2 failing: `EditApplicant.tsx` and `EditCandidate.tsx` still use the lax agency dropdown filter (a platform user without a selected tenant would see all agencies). |
| `attendance-calc:check` | 0 | — |
| `attendance-calc:unit` | 0 | — |
| `dashboard-counter:check` | 0 | — |
| `dto-tenant:check` | 0 | Passes, but see SEC-21: its premise does not cover `Partial<>`/intersection bodies. |
| `reports-phase-a:check` | 0 | — |
| `reports-phase-b:check` | **1** | 3 failing: missing partial unique index `(tenantId, createdById, name) WHERE deletedAt IS NULL` in the heal step; `create()` and `update()` name-conflict checks not scoped as expected. |
| `reports-phase-c:check` | 0 | — |
| `reports-phase-d:check` | 0 | — |
| `reports-phase-e:check` | 0 | — |
| `tenant-filter:check` | **1** | 1 failing: `super-user-tenant-filter.ts` helper "missing or not gated on `agencyIsSystem`". This corroborates SEC-11: platform authority is also granted by the "System Admin" role name. |
| `applicant-tenant:check` | 0 | — |
| `phase1:check` | **1** | 1 failing: Topbar Settings gear not linked to `/dashboard/settings`. |

**Totals:** 26 scripts; 19 exit 0, 7 exit 1. All 7 failures are pre-existing at the baseline. None were caused by Phase 0, because no code was changed.

## 4. Backend static validation and scanners

| Script | Exit | Result |
|---|---|---|
| `saas:validate` | 0 | "All 6 suites passed" (feature-flags, ALS, RLS, registry, jobs, reports; reports-scaffolding 17/17). |
| `saas:scan` | 0 | Report-only mode: **390** tenant-scoping findings (Prisma usages outside the allow-list without `@tenant-reviewed`). |
| `saas:scan:strict` | **1** | Same 390 findings, enforced, so it fails. Expected at the baseline; documents the size of the unscoped surface. |
| `saas:schema-lint` | 0 | 0 issues. |
| `saas:scan:raw-sql` | 0 | 53 raw-SQL findings (BLOCKER 38, HIGH 9, MEDIUM 6); 47 unreviewed "block Phase 2 enforcement". |
| `saas:scan:annotations` | 0 | Warn-only: 22 annotation findings (UNKNOWN_REASON 21, WRONG_PATH 1). |
| `saas:phase2-reports-validate` | 0 | 25 report sources: READY 0, NEEDS_DECISION 15, BLOCKED 10 (relevant to SEC-08). |
| `saas:phase255-audit-retention-runbook-check` | 0 | 22/22 PASS. |

## 5. Security checks

### 5.1 `npm audit` (no automatic fixes applied)

| Package set | Critical | High | Moderate | Low | Total |
|---|---|---|---|---|---|
| Root | 0 | 2 | 1 | 0 | 3 |
| `backend/` | 2 | 27 | 13 | 1 | 43 |

- Root highs: `lodash` (code injection via `_.template` imports), `react-router` (vendored turbo-stream deserialization).
- Backend criticals: `cross-spawn` (command injection on Windows batch files), `proxy-addr` (IP spoofing via IPv4-mapped IPv6 trust subnet).
- Backend highs include `@nestjs/platform-express`, `@nestjs/config`, `@nestjs/swagger`, `body-parser`, `compression`, `multer`, `nodemailer`, `path-to-regexp`, `js-yaml`, `adm-zip`, `tmp`, `defu`, `hono`/`@hono/node-server`, `mysql2` (transitive) and the `prisma` toolchain packages.

Assessment and recommendation: `04` §4.2 and BD-14.

### 5.2 Validation-pipe probe (in-process, compiled `dist`, no network)

| Endpoint | Reflected body type | Keys that survived the global `ValidationPipe` | Conclusion |
|---|---|---|---|
| `PATCH /documents/:id` | `Object` | `name`, `status`, `tenantId`, `fileUrl`, `entityId` | Body is neither validated nor whitelisted (SEC-02) |
| `POST /auth/login` | `Object`, `Object` | `email`, `password`, `tenantId` | Client tenant reaches the service (SEC-01) |
| `POST /attendance/bulk` (`BulkUpsertAttendanceDto`) | class DTO | `records` stripped → `{}` | Endpoint always returns 400 (BUG-11) |

## 6. DB-backed harnesses (disposable fixture)

These harnesses refuse to run unless the database URL classifies as SAFE (`localhost`, database name ending in `_fixture`/`_test`). They were run twice:
- **Run 1:** schema only, no data. Most harnesses stopped on fixture preconditions ("need two tenants with documents", "need a tenant").
- **Run 2:** after the repository's own seed scripts, which create synthetic tenants `acme`, `rint` and a platform tenant. This run is authoritative and is reported below.

| npm script | Exit | Result (run 2) | Failure type |
|---|---|---|---|
| `saas:phase2-context-smoke` | 0 | 7/7 PASS | — |
| `saas:phase2-job-context-harness` | 0 | 11/11 PASS | — |
| `saas:phase2-employees-isolation` | 0 | 11/11 PASS | — |
| `saas:phase247-attendance-isolation` | 0 | 12/12 PASS | — |
| `saas:phase248-attendance-mutation-isolation` | 0 | 17/17 PASS | — |
| `saas:phase252-audit-log-read-isolation` | 0 | 10/10 PASS | — |
| `saas:phase256-audit-log-rbac-tenant-binding` | 0 | 15/15 PASS | — |
| `saas:phase261-pipeline-isolation` | 0 | 12/12 PASS (pilot-ON mode) | — |
| `saas:phase262-pipeline-mutation-isolation` | 0 | 17/17 PASS (pilot-ON mode) | — |
| `saas:phase249-attendance-lock-period-isolation` | 1 | 12/13. Failing: "8. tenant A lock blocks tenant A mutation" (UNEXPECTED) | Assertion. Consistent with B4/B6: global locks no longer block writes (TW-026). |
| `saas:phase2-applicants-isolation` | 2 | 9/10. Failing: "pilot OFF: legacy findAll includes tenants A AND B" (count=38) | Assertion vs fixture data volume (seeded rows beyond the harness's own) |
| `saas:phase2-applicants-mutation-isolation` | 2 | 10/11. Failing: "pilot OFF: legacy update on tenant B applicant still succeeds" (UNEXPECTED) | Assertion. The harness asserts that legacy mode is **un**scoped; the result differs. Not analysed further in Phase 0. |
| `saas:phase2-compliance-isolation` | 2 | 4/7. Failing: dashboard alert totals 0 (expected 3); legacy union not observed | Fixture: the seeded alerts are not created |
| `saas:phase2-finance-isolation` | 2 | 5/7. Failing: "fixture missing tenant B row"; legacy union count 0 | Fixture precondition |
| `saas:phase2-pilot-regression` (aggregate of 12) | 2 | 3/12 sub-harnesses PASS. Failing: employee-work-history equivalence (11/12) and isolation (5/8), compliance equivalence (10/12) and isolation (4/7), job-ads equivalence (11/13) and isolation (6/9), notifications equivalence (8/11), notifications isolation (crash), recycle-bin isolation (crash) | Mixed: fixture data assumptions and harness crashes |
| `saas:phase2-documents-isolation` | 3 | Aborted: "need two tenants with documents" | Fixture precondition: the seed creates no documents in two tenants |
| `saas:phase2-documents-mutation-isolation` | 3 | Aborted: same | Fixture precondition |
| `saas:phase2-documents-download-isolation` | 3 | Aborted: same | Fixture precondition |
| `saas:phase2-workflow-isolation` | 3 | Aborted: `WORKFLOW.STAGE_NOT_FOUND` during setup | Harness setup vs fixture |
| `saas:phase2-workflow-mutation-isolation` | 3 | Aborted: `EMPLOYEE.NOT_FOUND` during setup | Harness setup vs fixture |
| `saas:phase263-workflow-config-isolation` | 2 | Aborted: `WORKFLOW.NOT_FOUND` during setup | Harness setup vs fixture |
| `saas:phase2-employees-mutation-isolation` | 2 | Crashed: `TypeError: Cannot read properties of null (reading 'phone')` | Harness expects a fixture row |
| `saas:phase232-applicants-conversion-isolation` | 2 | Crashed: Prisma `P2003` foreign-key violation in setup | Harness setup vs the `db push` schema (FKs exist that heal DDL would not create) |
| `saas:phase2-finance-mutation-isolation` | 3 | Crashed: FK violation `financial_record_deductions_financialRecordId_fkey` | Same |
| `saas:phase2-recycle-bin-isolation` | 3 | Crashed: `operator does not exist: text = uuid` (42883) | Column type differs between the `db push` schema and the raw-DDL production schema [A] |
| `saas:phase2-notifications-isolation` | 3 | Crashed: "Unknown notification event key: document.uploaded" | **Harness drift**: the harness uses an event key that is no longer in the registry |
| `saas:phase245-notifications-dedup` | 2 | Crashed: same unknown event key | Harness drift |
| `saas:phase246-notifications-internal-scan-dedup` | 2 | Crashed: Prisma `P2003` in setup | Harness setup vs fixture |
| `saas:phase2-notifications-scheduler-harness` | 3 | Crashed after failing assertions. Its legacy-mode case "notifyUsersByRoles(HR Manager) reaches B-tenant users (cross-tenant fanout preserved)" shows that the cross-tenant fan-out (SEC-06) is the **expected** legacy behaviour in the harness's own design. | Mixed |

**Interpretation (facts only):**
- 9 of 29 harness scripts pass. The 20 failures are pre-existing at the baseline. Most are **fixture or harness-setup problems**: missing preconditions, FK and type differences caused by building the fixture with `prisma db push` instead of the production migration and heal path, and one harness referencing a removed event key. They are not, by themselves, evidence of product defects.
- Two failures are relevant to the requirements: the `phase249` lock case (TW-026) and the scheduler fan-out case (SEC-06).
- **All passing isolation harnesses exercise pilot-ON (staging) mode.** No existing harness proves tenant isolation in the production configuration (pilot OFF). This gap is the main test-infrastructure finding (I-2), addressed in `06` §3.

## 7. Environmental blockers and limitations

| # | Blocker / limitation | Impact | Mitigation |
|---|---|---|---|
| E-1 | GitHub Actions runs refused (billing/spending limit). The only workflow (`backend-image.yml`) is manual. | No CI evidence; the Docker image verification script was not run | Product owner to restore Actions billing, or accept local evidence; consider a PR-triggered lint/build/check workflow later (requires approval) |
| E-2 | No production configuration values available | Severity of SEC-01, SEC-08 and SEC-23 is conditional | BD-02 |
| E-3 | No production data access (by rule) | TW-025 root cause, `Document.tenantId` drift volume, lock data state: NOT_YET_VERIFIED | BD-04, BD-09 (read-only dry-run reports run by operations) |
| E-4 | Fixture schema created via `prisma db push`, not via `migrate deploy` + `healAdditiveDrift` | Some harness crashes (FK and type mismatches) may not reproduce on a production-shaped schema | Phase 1: build the fixture through the production path (migrate deploy + boot heal) for harness runs. **Phase 1.0:** done for the security suite (Mode B, `09` §2.2). `migrate deploy` alone fails from empty (MIG-01). The `db push` schema differs from the production-shaped one by +615/−10 schema lines (FIX-02). The Phase 0 harness crashes have **not** been re-run on Mode B (out of Phase 1.0 scope). |
| E-5 | No unit/e2e framework; no frontend type check; no lint config | New behaviour cannot be regression-tested with existing tooling | `06` §2 proposes a minimal test setup (needs approval: it adds dev dependencies) |
| E-6 | Live HTTP probe `saas:phase2-diagnostics` needs a deployed instance and a JWT | Not executed | Phase 1 e2e against a locally booted app on the fixture. **Phase 1.0:** done by the production-mode suite (`10`); the deployed-instance probe is still not run (no deployment access, by rule). |
| E-7 | Docker image verification (`backend/scripts/ci/verify-production-image.sh`) not executed | Container build not validated in Phase 0 | Run when CI is available, or locally in a later phase |

## 8. Reproduction commands (fixture only)

```bash
# root
npm install && npm run build
for s in i18n:check-keys i18n:check-literals i18n:check-backend rbac:check tenant:check ui:error-check superuser:check date:check phone:check doc:name-check doc:meta-check doc:license-autofill-check candidate-conversion:check agency-tenant:check attendance-calc:check attendance-calc:unit dashboard-counter:check dto-tenant:check reports-phase-a:check reports-phase-b:check reports-phase-c:check reports-phase-d:check reports-phase-e:check tenant-filter:check applicant-tenant:check phase1:check; do npm run -s "$s"; echo "$s=$?"; done

# backend
cd backend && npm install && npx prisma generate && npx prisma validate
npx tsc --noEmit -p tsconfig.json && npm run build && npm run lint
npm run saas:validate && npm run saas:scan && npm run saas:scan:strict && npm run saas:schema-lint
npm run saas:scan:raw-sql && npm run saas:scan:annotations && npm run saas:phase2-reports-validate
npm run saas:phase255-audit-retention-runbook-check

# DB harnesses: DATABASE_URL must point at a LOCAL *_fixture database with synthetic data only
npm run seed && npm run seed:dummy
npm run saas:phase2-employees-isolation   # …and the other saas:phase2*/phase24x/25x/26x scripts listed in §6

# afterwards: discard regenerated tracked reports
cd .. && git checkout -- backend/reports
```
