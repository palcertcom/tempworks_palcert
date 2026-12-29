# 113 — Software2 Local Pilot (synthetic data, local only)

| Item | Value |
|---|---|
| Base | `cb0e39a5497f419aff7b5bd125cb9848a8ef44fe` (tree `f9a90f7dfdbdd7b3d8376488834fdd2b184783cf`) |
| Authority | Local Pilot authorization of 2026-12-23: local execution only. Allowed scope: UI, server, regression tests, docs and pilot tooling, only as needed for TW-001 … TW-026 and tenant isolation. |
| Not authorized | Commit, push, merge, deploy, release; R1; the 14 release migrations as an upgrade of the compatibility model; any existing database; enabling `TENANT_SAFE_REPORTS_ENABLED`; extension payroll locks; real mail or messages; real permission changes; accepting exceptions on the owner's behalf |
| Engine | `TENANT_SAFE_REPORTS_ENABLED` absent in every run. The pilot server env comes from `serverEnv()` (no `PILOT_FLAGS`), so the flag is never set. |
| User acceptance | **Not recorded.** Nothing in this document is product-owner acceptance. |

This document covers only work **new in the pilot**. The earlier work on the branch up to `cb0e39a` is described in `01` – `112`. The separate REV-verification copy (doc `112`, tests and docs only) is **not** part of this change set.

## 1. Change log (each change → requirement → evidence)

| # | File(s) | Change | Requirement | Evidence |
|---|---|---|---|---|
| C-1 | `backend/src/reports/reports.service.ts` | **LP-LEAK-01 fix.** The dashboard "recent activity" `auditLog.findMany` had no `where` and returned audit rows of every tenant, including NULL-tenant rows. It is now limited to the caller's active tenant by `dashboardAuditTenantWhere(actor)`. A caller without a tenant gets an empty list (fail closed). | TW-025 (tenant scope); §3 isolation | Failing first: `P-leak-before`, 2 FAIL ("U_A_READONLY: recent activity shows audit rows of B, C, NULL"). After the fix: `P-leak-after`, 2/2. Test 83 `LP-LEAK-01-SINGLE`, `LP-LEAK-01-SWITCH`. |
| C-2 | `backend/src/attendance/attendance.service.ts` | **LP-LEAK-02 fix.** `listEmployeesWithStats` used `callerTenantWhere`, which returns `{}` while the tenant pilot is off, so the attendance employee list included other tenants' employees. It now also applies the session predicate `sessionTenantRecordWhere(caller)`, the same one the other attendance reads already use. | TW-003 / TW-025; §3 | Failing first: `P-leak2-before` ("U_A_HR: attendance employee list shows 2 employee(s) of another tenant"). After the fix: 3/3. Test 83 `LP-LEAK-02-ATTENDANCE-LIST`. |
| C-3 | `backend/test/security/tests/83-pilot-dashboard-activity-isolation.test.mjs`, `backend/test/security/manifest.mjs` | New regression tests for C-1 / C-2: single tenant, tenant switch, attendance list. Three manifest entries. | C-1, C-2 | Profile A suite |
| C-4 | `src/app/pilot.ts`, `src/app/components/PilotBadge.tsx`, `src/app/App.tsx`, `src/i18n/locales/*/common.json` (`pilot.*` key in all six locales) | "Pilot copy — fictional data" badge (`نسخة تجريبية — بيانات وهمية`). Shown **only** when the build sets `VITE_PILOT_MODE=1`. | §6 pilot badge | `PILOT-BADGE-PUBLIC`, `PILOT-BADGE-APP`; tour: badge on every screen |
| C-5 | `src/app/components/ui/ReCaptchaV2.tsx` | In pilot mode **with no site key**: a local confirmation checkbox replaces the Google widget, so no Google script loads. Outside pilot mode nothing changes. The server skips verification without `RECAPTCHA_SECRET_KEY`, as before. | §6 no egress; TW-012 public form usable offline | `PILOT-NO-RECAPTCHA-SCRIPT` |
| C-6 | `vite.config.ts` | Pilot-only Content-Security-Policy meta tag (`'self'` plus the local API). Blocks Google Fonts and flag CDN requests, which the first pilot run had recorded as egress. Normal builds are unchanged. | §6 no egress | `PILOT-NO-EGRESS` PASS; OBSERVED: blocked `fonts.googleapis.com`, `flagcdn.com` |
| C-7 | `backend/test/browser/serve-fixture.mjs` | Opt-in `--pilot`. With it: port pre-check (refuses, BLOCKED, if 39125 / 5173 / 39123 / fixture PG port is busy); STOP on SIGINT / SIGTERM / SIGHUP; SPA built with `VITE_PILOT_MODE=1` and an empty site key; readiness check of the SPA; temporary sign-ins in `LOGINS.txt` (mode 600). On stop it deletes the instance, uploads, child HOME, SPA build and sign-ins, verifies ports closed and nothing left, and writes `CLEANUP.json`. Without `--pilot`, behaviour is unchanged. | §6 start / stop / cleanup | `P-pilot1`, `U18` (§6) |
| C-8 | `backend/test/pilot/cleanup.mjs` | Fallback cleanup after an interrupted run. Deletes only the fixture instance, after `pg-instance.mjs`'s token check, and the pilot files. Stops no foreign service. | §1 cleanup after interruption | `U18` |
| C-9 | `backend/test/pilot/tier-s-boot.mjs` | Path 1 compatibility probe (§5) | §4 path 1 | `P-tiers16`, `P-tiers18` |
| C-10 | `backend/test/browser/pilot-smoke.mjs`, `pilot-isolation-matrix.mjs`, `pilot-tour.mjs` | Pilot checks: badge and egress; independent isolation matrix; manual-tour screenshots | §3, §6 | `P-iso3`, `P-tour1`, `U18` |
| C-11 | `docs/software2-improvements/PROGRESS.md` | Corrected the contradictions with `73` for TW-019, TW-020, TW-026 and phases 6 / 7. The old text is kept, marked "Update 2026-12-23". | §7 | this document §8 |
| C-12 | this document | — | §7 | — |

No dependency, lock file, Prisma schema, migration, permission seed, CI file or environment file was changed.

## 2. Isolation (synthetic)

### 2.1 Independent matrix

`pilot-isolation-matrix.mjs` builds the expected tenant of every returned id **from the database**, independently of the application's policy code:
- the `tenantId` column wherever one exists;
- NULL-stamped rows attributed through their owner (`entityType` / `entityId`, `employeeId`, `applicantId`, `agencyId`);
- stamp-versus-owner conflicts recorded.

The matrix covers:
- 13 accounts × 44 endpoints: lists, search, counters, KPIs, profile, preview, download, archive, notes, workflow, appointments, reminders, notifications, reports, users, audit;
- the same after a tenant switch to B (U_MULTI, U_DIFFROLE);
- after logout, where every endpoint must answer 401.

| Run | PASS | PASS_BD09_ATTRIBUTED | FAIL | OBSERVED | Note |
|---|---|---|---|---|---|
| `P-iso1` (before C-2) | — | — | 20 | — | `/attendance/employees` leak, plus classifier issues |
| `P-iso2` (after C-1, C-2) | 601 | — | 0 | 86 + 1 | — |
| `P-iso3` (with the BD-09 cases) | 587 | 14 | **0** | 86 + 1 | 688 cells |

The 86 OBSERVED cells are the two platform accounts (U_PLATFORM, U_PA_OPERATOR), which see all tenants by their approved platform authority (BD-03 / BD-05). The single OBSERVED_MEMBER_HOME_AGENCY cell: `/users` shows the home agency id of a member from another tenant (decision D-LP-3).

### 2.2 BD-09 cases kept visible

| Case | Seeded | Visible to |
|---|---|---|
| 1. NULL-stamped document whose owner is in A | `LP_BD09_NULL_OWNER_A` | A users and U_PA_OPERATOR |
| 2. NULL-stamped document without an owner | `D_NULL` | nobody (fail closed) |
| 3. Stamp A, owner in B (conflict) | `LP_BD09_CONFLICT_A_B` | nobody (fail closed) |

These are the current approved behaviours. BD-09 itself stays **open**; the pilot changes none of them.

### 2.3 Two verdicts

- **Synthetic isolation:** PASS after C-1 and C-2, on this fixture, these accounts and these endpoints. Not a proof for routes outside the matrix: vehicles and job ads use the same pilot-gated helper (D-LP-5), and `compliance/generate-alerts` is a GET with side effects that was not probed.
- **KLC incident:** **UNRESOLVED.** The pilot used no production data, and the cause is not attributed. Minimum information needed:
  - the affected tenant pair and record type;
  - an approximate time window;
  - the route or screen where it was seen;
  - the deployed image or revision at that time;
  - whether the record had a NULL or conflicting `tenantId`;
  - the relevant audit or access log lines, read-only, from an authorized operator.

  C-1 and C-2 are **candidate** mechanisms (both showed other tenants' data to ordinary tenant users). Whether either applied to the incident is not established.

## 3. TW-001 … TW-026

Columns:
- **Wording:** whether the original request wording is met (✓ met; ◐ met within the approved scope, see the note; ✗ not met).
- **Scope:** approved-scope coverage.
- **Schema:** the release migration the feature needs. "—" means none beyond the historical 13.
- **Pilot UI:** the screen in the pilot tour (`P-tour1`, `U18`).

Behaviour evidence comes from the gated suites on the pilot tree (§7), using the HTTP and browser IDs listed in `73`.

| TW | Title | Wording | Scope | HTTP / browser evidence (`73`) | Schema | Package | Pilot UI |
|---|---|---|---|---|---|---|---|
| 001 | Document search | ✓ | VERIFIED_LOCALLY | `FN-DOCSRCH-*`; Phase 2 | — | A | search |
| 002 | Candidate filter | ✓ | VERIFIED_LOCALLY | `FN-CAND-*`; Phase 2 | — | A | search |
| 003 | Navigation context | ✓ | VERIFIED_LOCALLY (+ C-2) | `FN-NAV-*`; `BR3-NAV-*`, P4BR-18 | — | A | profile |
| 004 | Preview while editing | ✓ | VERIFIED_LOCALLY | `FN-PREVIEW-*`; `BR3-PREV-*` | — | A | preview (fixture document has no file: "not available") |
| 005 | Procurement / required documents | ◐ | VERIFIED_LOCALLY | `P4-RD-*`, `P4-PROC-*`, `P6-DTREF-*`; P6BR-16 | `saas_tw005`, `saas_twp6_2` | B | workflow |
| 006 | Contract / termination documents | ✓ | VERIFIED_LOCALLY | `P3-TERM-*`, `P4-TERM-*` | `saas_tw006` | B | profile |
| 007 | Expiry counter | ✓ | VERIFIED_LOCALLY | `FN-EXPIRY-*`, `P3-DASH-*` | — | A | counter |
| 008 | Archive | ✓ | VERIFIED_LOCALLY | `P3-ARCH-*`; Phase 3 | — | A | archive |
| 009 | Owner preservation / revert | ✓ | VERIFIED_LOCALLY | `FN-VERIFY-*`, `FN-REVERT-*` | — | A | — |
| 010 | Default filters | ✓ | VERIFIED_LOCALLY | `FN-EMPLIST-*` | — | A | search |
| 011 | Status filter | ✓ | VERIFIED_LOCALLY | `FN-EMPSTATUS-*` | — | A | search |
| 012 | Emergency contact optional | ✓ | VERIFIED_LOCALLY | `FN-EMERG-*` | — | A | public form (local captcha, C-5) |
| 013 | Job category filter | ✓ | VERIFIED_LOCALLY | `P3-JOBCAT-*` | — | A | search |
| 014 | Full-name search | ✓ | VERIFIED_LOCALLY | `FN-EMPSRCH-*`, `FN-APPSRCH-*` | — | A | search |
| 015 | Board notes | ✓ | VERIFIED_LOCALLY | `P4-BOARD-*`, `P4-NOTE-*` | `saas_bd32` | B | workflow |
| 016 | Board transitions | ◐ | VERIFIED_LOCALLY | `P4-TRANSITION-*`, `REV042-*` | `saas_twp6_2` (resolver refs) | B | workflow |
| 017 | Stage notes in profile | ✓ | VERIFIED_LOCALLY | `P4-NOTE-*`, `P5-NOTE-*` | `saas_bd32` | B | profile |
| 018 | Conversion keeps history | ✓ | VERIFIED_LOCALLY | `P4-CONVERT-*`, `P6-APT-CONVERSION-*`; P6BR-09 | `saas_bd32`, `saas_twp6_3`, `saas_twp6_4` | B | — |
| 019 | Note reminders | ◐ (no recurrence) | VERIFIED_LOCALLY | `P6-REM-*`; P6BR-01..04 | `saas_twp6_3` | B | notifications |
| 020 | Appointments | ◐ (no external calendar) | VERIFIED_LOCALLY | `P6-APT-*`; P6BR-05..09 | `saas_twp6_4` | B | appointments |
| 021 | Weekend restriction | ◐ (security and in-app notifications **excluded**; the Word file's blanket weekend ban needs decision D-LP-1) | VERIFIED_LOCALLY (backend only; no browser test, no screen) | `P5-OUTBOX-*`, `P5-DIGEST-*`, `P6-DIGEST-*` | `saas_tw021`, `saas_twp6_1` | B | — (OBSERVED `TW021-UI`) |
| 022 | Expiry periods | ✓ | VERIFIED_LOCALLY | `P5-EXPIRY-*`; P5BR-09..12 | `saas_tw022` | B | notifications |
| 023 | Document mute | ✓ | VERIFIED_LOCALLY | `P5-MUTE-*`; P5BR-01..05 | `saas_tw023` | B | notifications |
| 024 | Workflow tenant scope | ✓ | VERIFIED_LOCALLY | `BD06-*`; Phase 4; pilot `TW024-WORKFLOWS-*` | — (historical) | A | workflow (global template visible read-only, BD-06) |
| 025 | Document tenant scope | ◐ (code only; incident unresolved, §2.3) | code VERIFIED_LOCALLY + C-1 / C-2 | `14` – `16`, test 83, pilot matrix | — (historical) | A | all screens |
| 026 | Bulk non-attendance transactions | ◐ (explicit `finance:bulk-create` only; no grant in the pilot) | VERIFIED_LOCALLY | `P6-BULK-*`, `P6-FIN-*`; P6BR-10..14 | `saas_twp6_5` | B | finance (action not available: no grant) |

Every row also depends on `saas_p7a_1_startup_schema_consolidation` and `saas_p7a_rbac_1_role_permission_history` (the readiness check requires all 14; see §5).

## 4. Pilot data and accounts

- The data is the security fixture's (`backend/test/security/fixture/seed-security.mjs`): tenants `sec-tenant-a`, `-b`, `-c`; accounts by role, such as `U_A_HR`, `U_A_READONLY`, `U_MULTI`, `U_PA_OPERATOR`.
- No name, document or image from the reference screenshots was used.
- The password is generated per run and printed only at start. It lives in `LOGINS.txt` (mode 600), which is deleted at stop.
- Role profile **B** (the approved default roles) is the pilot default (`config/pilot.conf`).

## 5. Schema compatibility

### 5.1 Path 1: Tier S, the production-shaped synthetic model

How Tier S is built (`tier-s-boot.mjs`): only from committed project definitions, on a throwaway loopback cluster. No dump, restored copy or existing database is used.
- the original import baseline and reference data;
- the 13 historical `_prisma_migrations` rows with their checksums;
- the exact inverse of the committed R1 spec (`production-r1.json`);
- synthetic seed rows.

What was **not** done: R1 was not run, the 14 release migrations were not applied, and no schema-synchronisation command was used.

The probe then starts the built API (`dist`) against Tier S, records how it ends, and fingerprints again.

| PG | Tables | `_prisma_migrations` | Catalog fingerprint before = after | Data fingerprint before = after | API start |
|---|---|---|---|---|---|
| 16.15 | 88 | 13 | `d4033ffcb657d8dfb9fbc4c923c366a8` = same | `9b9c0cabf8f5cb322437bd418ecf363f` = same | **refused**, exit 1 |
| 18.3 | 88 | 13 | `ca8ab4eb78e6549b56892dfc3a396a4d` = same | `67527cb763dd32c3f109d0c557c6bedd` = same | **refused**, exit 1 |

The refusal comes from `SchemaReadiness`: "Database schema is NOT ready for this release (249 problem(s))". Breakdown:

| Problem | Count |
|---|---|
| MIGRATION_NOT_APPLIED | 14 |
| TABLE_MISSING | 12 |
| COLUMN_MISSING | 24 |
| COLUMN_INCOMPATIBLE | 65 |
| CONSTRAINT_MISSING | 69 |
| CONSTRAINT_INCOMPATIBLE | 28 |
| INDEX_MISSING | 33 |
| ENUM_MISSING | 1 |
| ENUM_INCOMPATIBLE | 3 |

The start changed nothing: 0 catalog and 0 data differences, so there is no start-up DDL.

**Result:** the release candidate is **not compatible** with the production-shaped model without migrations. This is the designed fail-closed behaviour, not a pilot defect. Running Software2 on the current structure needs either an approved migration package (R1 / AO-1, not approved) or a compatibility runtime that works on the existing structure (AO-1D, a decision, see D-LP-2).

### 5.2 Path 2: fresh model through the fixtures

The pilot runs on the security fixture's database B:
- the original imported schema rebuilt with revision `63527e8`'s own recipe;
- then `release-migrate upgrade` with the 14 release migrations;
- then the read-only readiness check and the seeds.

All of this happens inside a throwaway instance. **Label: "works in the pilot model; compatibility with the current structure is not proven."**

### 5.3 Packages

| Package | Contents | Base | Schema | Re-applicable diff | Tested in a clean copy |
|---|---|---|---|---|---|
| A — no schema change | C-1 … C-12 (this pilot) | `cb0e39a` | none | `pilot.patch` (also split: A1 isolation fixes, A2 pilot mode and tools, docs) | clean unzip, `setup.sh`, `apply-patch.sh` tree check; gate on PG 16.15 and 18.3 (§7) |
| B — storage or adapters | **Empty in this delivery.** The schema-dependent TWs (table §3, Package B) rely on the 14 existing release migrations, which are **not** approved as an AO-1 package. No new storage and no adapter were written. | — | — | — | — |

## 6. Pilot package

`TempWorks-Software2-Local-Pilot.zip` contains:
- `base.bundle` (repository up to the base) and `pilot.patch` with `BASE.txt`;
- `scripts/setup.sh`, `apply-patch.sh`, `install.sh`, `start.sh`, `stop.sh`, `reset.sh`, `check.sh`;
- `windows/Pilot.ps1` (PowerShell + WSL2, **not tested**);
- `config/pilot.conf`, `GUIDE-AR.md`, `TOUR-AR.md`, `CHANGED-FILES.txt`, `CHECKSUMS.sha256`.

Tested OS: Ubuntu 24.04.5 LTS, inside a network namespace with loopback only.

Clean-unzip acceptance (`U18`, PG 18.3), all PASS:
- checksums, `setup.sh` offline and tree verified;
- `install.sh` (the only networked step);
- start, with the URL printed only after readiness;
- 127.0.0.1 binds;
- full journey (`check.sh`: smoke, isolation matrix, tour);
- stop, restart, initial data returns, reset;
- final stop: ports closed, data and sign-ins removed.

## 7. Gate on the pilot tree

Run on `P16` / `P18`: clean copies built from `base.bundle` + `pilot.patch`, code tree `9ff76734927f4f4d534d171c7f89e60585979a0f`. Results are in the delivery report. The final tree differs from the gated tree **only under `docs/`**, and that difference is proven in the report.

## 8. Corrections

**`PROGRESS.md` versus `73`** (fixed, history kept):
- TW-019 and TW-020 said "Not started"; TW-026 said "BLOCKED … bulk finance not started";
- phases 6 and 7 said "Not started";
- `73` and PROGRESS §Phase 6 say VERIFIED / VERIFIED_LOCALLY.

**Errata in `73`** (recorded here; `73` not edited):
- `73` TW-021 lists "**Browser:** Phase 5", but no browser test exercises TW-021. Its evidence is backend-only: `P5-OUTBOX-*`, `P5-DIGEST-*`, `P6-DIGEST-*`.
- `73` TW-023 names `EditDocument.tsx` as the mute UI source. The mute UI is in `DocumentsCompliance.tsx` (`notificationsMutedAt`).

## 9. Decisions requested (not resolved by the pilot)

| ID | Decision |
|---|---|
| D-LP-1 | TW-021: the Word file asks for a blanket weekend ban. The approved BD-36 excludes security and in-app notifications. Keep the exclusions, or ban everything? |
| D-LP-2 | Compatibility route for the current structure: AO-1D compatibility runtime, or an approved migration package. Today the release refuses to start on Tier S (§5.1). |
| D-LP-3 | `/users` shows the home agency id of a member from another tenant. Allow, or hide? |
| D-LP-4 | Who may see dashboard "recent activity" audit rows? Today any dashboard user sees their own tenant's activity after C-1. |
| D-LP-5 | Vehicles and job ads use the same pilot-gated `callerTenantWhere`. Apply the session predicate there too (same pattern as C-2)? |
| D-LP-6 | `GET compliance/generate-alerts` has side effects. Change it to POST? (API contract change) |
| D-LP-7 | Who receives `finance:bulk-create` (TW-026)? The pilot grants it to no one. |
| D-LP-8 | Narrow screens (390 px): the sidebar opens expanded and covers about two thirds of the page in EN and AR (screenshots `*-narrow.png`). Pre-existing layout, not a TW item; fix it (collapse by default below a breakpoint) as a separate UI change? |
| D-LP-9 | Dependency audit: on 2026-12-23 a new high advisory, GHSA-f763-mv98-7rv9 (`mysql2` ≤ 3.24.6, transitive through `prisma@7.10.1`), fails the audit step for the base `cb0e39a` as well. Fixing it needs a dependency change, which this authorization does not cover. |
| — | Still open, unchanged: BD-09, 08 §5.2, AO-D19 … AO-D24, REV-03 (JWT units). |

## 10. Observations (not fixed: outside the pilot scope or need a decision)

- The Document Preview page is partly untranslated in Arabic.
- `listEmployeesWithStats`: with `driversOnly` plus search, `where.AND` is overwritten (super predicate; platform only). Pre-existing.
- A platform caller without an active tenant now gets no dashboard activity (fail closed, C-1).
- The automatic tour check measures horizontal overflow, badge, text direction and crash text. It cannot see that the expanded sidebar covers the content on narrow screens (D-LP-8); that was found by looking at the screenshots.
- There are 45 pre-existing literal-string findings in the i18n scan (advisory). None are in pilot files.
