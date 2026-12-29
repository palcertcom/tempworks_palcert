# 06 — Test and Acceptance Plan

Baseline: `63527e88f8b4b93c02cddeb78912b69be2028526`. This plan defines how each phase proves its changes. Per-requirement acceptance criteria and required tests are in `02` (fields 16 and 17 of each record). This document defines the test infrastructure, the cross-cutting suites and the evidence rules.

## 1. Current test infrastructure (verified)

| Asset | What it covers | Limitation |
|---|---|---|
| 26 static Node checks (`scripts/*.mjs`, root `package.json`) | Source-pattern assertions: i18n keys and literals, RBAC seeding, tenant/DTO patterns, dashboard counters, date/phone formats, report phases, conversion | Pattern checks, not behaviour; 7 failing at baseline (`07` §3) |
| `backend/src/saas/__validation__/*` (`saas:validate`) | Feature flags, ALS, RLS, registry, jobs, reports scaffolding | Passing |
| Scanners (`saas:scan*`, `saas:schema-lint`) | Unscoped Prisma usage (390), raw SQL (53), annotations (22) | Report-only except `--strict` |
| ~30 DB harnesses (`backend/scripts/saas/phase2/*`) | Pilot-ON isolation, equivalence and mutation per module | **Pilot-ON only**; 20 of 29 failing on the fixture (`07` §6); they write tracked report files |
| **Phase 1.0 production-mode security suite** (`backend/test/security/**`, added in Phase 1.0) | 142 HTTP tests against the compiled app, **pilot OFF**, on a production-shaped synthetic fixture; expected-failure accounting (`09`, `10`) | Covers the paths in `09` §6 only. Runs with `node test/security/run.mjs`; no npm script and no new dependency were added. |
| Unit / e2e tests (other than the suite above) | — | **None exist.** `@nestjs/testing`, `ts-node` and `typescript` are available in `backend/`; jest, vitest and supertest are not installed. |
| Frontend type check / lint | — | No frontend `tsconfig.json`; no lint configuration |

## 2. Test infrastructure proposal (requires product-owner approval in Phase 1)

> **Phase 1.0 status.** Items 2–5 are implemented for the security suite, with these deviations, all documented in `09`:
> - Item 2: the suite starts the **compiled production entry point** as a separate process (`node dist/src/main.js`), not an in-process Nest module. This exercises the real bootstrap, global pipes, guards and throttler.
> - Item 3: the database guard is **independent** of the application's own `classifyRuntimeEnv` (`09` §3), because the server under test is classified as production. Approved database names are `tw_secfix_*`.
> - Item 4: `prisma migrate deploy` **cannot** build a schema from an empty database (MIG-01, `10` §6). The fixture therefore uses the repository's documented fresh-database recipe, followed by the real `migrate deploy`, the real boot (DDL + heal) and the canonical seed (Mode B, `09` §2.2). `db push` is used only as a labelled diagnostic.
>
> Item 1 (unit tests) and item 6 (frontend) are not started.

**Pilot-ON vs pilot-OFF (REV-002).** Two kinds of isolation tests exist and must never be reported together:

| Suite | Configuration | What a PASS means |
|---|---|---|
| `backend/scripts/saas/phase2/*` harnesses | Pilot **ON**, SAFE classification forced | The Prisma pilot scope would isolate tenants **if it were enabled**; says nothing about production today |
| `backend/test/security/**` (Phase 1.0) | Pilot **OFF**, `NODE_ENV=production` | Production behaviour at this commit, under the configuration assumptions in `09` §4.1 |

A security fix is accepted on the pilot-OFF suite. Pilot-ON harness results are reported separately and never count as evidence for production.

The aim is the smallest addition that gives repeatable behavioural tests **without new runtime dependencies**:

1. **Backend unit and integration tests with Node's built-in runner** (`node:test` + `node:assert`), executed through the already-installed `ts-node`, using `@nestjs/testing` (already declared) to build modules with real services and a Prisma client pointed at the local fixture.
   - This adds **no new package**. Test files live in `backend/test/**` and run via a new npm script `test` (for example `node --test -r ts-node/register 'test/**/*.test.ts'`).
   - If the reviewer prefers jest, that is a dev-only dependency and needs explicit approval (governance: no unnecessary dependencies).
2. **HTTP-level e2e** for security slices. Boot the Nest application in-process on the fixture and call it with Node's built-in `fetch`, so supertest is not needed. Tokens are issued through the real login flow for synthetic seed users.
3. **Production-mode classification for isolation tests.** The existing harnesses refuse to run unless the environment is SAFE and they force the pilot ON. The new suite must instead:
   - keep `TENANT_PRISMA_PILOT_ENABLED` unset (pilot OFF);
   - exercise the per-endpoint retrofit, which is what production uses;
   - still refuse any database URL that is not a local `*_fixture`/`*_test` database (reusing `classifyRuntimeEnv` / `autoLoadEnv` safety helpers).
4. **Fixture built through the production path.** Run `prisma migrate deploy`, then boot the app once (`healAdditiveDrift` plus main.ts DDL), then seed. The fixture must not use `prisma db push` (see `07` E-4).
5. **Report files.** New tests write nothing into tracked paths. Existing harnesses keep their behaviour; after running them, the tracked reports are restored with `git checkout -- backend/reports` unless a phase decides to refresh them.
6. **Frontend.**
   - Keep the existing static-check pattern (`scripts/*.mjs`) for UI wiring assertions, such as status lists matching the Prisma enum, i18n keys in all 6 locales, and the return-to-origin helper.
   - Adding a frontend `tsconfig.json` with type checking would surface pre-existing errors. It is proposed as a separate, approved item and is not bundled with functional work.

## 3. Cross-cutting suites

### 3.1 Tenant isolation suite (production mode). Built in Phase 1, re-run in every later phase

Fixture: tenants **A** and **B**, plus legacy NULL-tenant rows. Users:
- a tenant-A HR Manager;
- a tenant-A Recruiter;
- a tenant-A Read Only user;
- a tenant-A "System Admin" (role name);
- a multi-membership user (A and B);
- a PlatformAdmin (SUPER).

| Suite | Cases (each: actor × target in the other tenant ⇒ 404/empty/403; own tenant ⇒ success) |
|---|---|
| Documents D1–D25 (`04` §3.1) | list, search, KPIs, detail, file bytes, bulk ZIP, by-entity, employee documents/compliance/certifications, update, verify, renew, archive, unarchive, delete, upload, public upload binding, expiring, compliance endpoints, dashboard, reports preview/run, notifications fan-out, digest, recycle bin list/restore/hard delete, workflow document reads |
| Auth | login ignores the client tenant; refresh preserves the tenant; switch → refresh keeps the switched tenant; 2FA keeps the selected tenant; revoked membership ⇒ refresh rejected; JWT tenant ∈ ACTIVE memberships |
| Workflow/pipeline L1–L12 | list, by-ID reads, stage details, notes add/delete, assignment delete, reorder across workflows, assignment tenant stamping, picker search, legacy `/workflow` counts, global-template visibility per BD-06 |
| Employees/applicants | search with an external actor (scope never widened), status/tenant filters, `driversOnly` |
| Attendance/finance | create, upsert, bulk-apply and bulk across tenants; lock periods; overflow dates rejected |
| Notes/logs | `/profile-notes` RBAC and tenant; `DELETE /logs` tenant |
| Platform authority | PlatformAdmin keeps cross-tenant access; "System Admin" behaviour per BD-01 |

### 3.2 Input validation suite

- For every mutation route touched by a phase: unknown and forbidden keys (`tenantId`, `entityId`, `fileUrl`, `status`, `verifiedById`, `deletedAt`, …) are rejected or stripped. This is asserted through the real global `ValidationPipe`, using the same technique as the Phase 0 probe.
- `fetchDocumentBuffer`: paths escaping the storage root and foreign hosts are refused.

### 3.3 Regression gate (every phase)

| Gate | Pass condition |
|---|---|
| `07` §2 builds | Frontend build 0; backend `tsc --noEmit` 0; backend build 0 |
| `07` §3 static checks | No **new** failures; failures fixed by the phase are recorded. Phase 1 is expected to fix `tenant-filter:check` (SEC-11, slice 1.8, after BD-01); i18n additions keep all 6 production locales complete for new keys. |
| `07` §4 scanners | `saas:scan` count must not increase; new Prisma calls in tenant-scoped modules carry `@tenant-reviewed` with a valid reason or use scoped helpers |
| `07` §6 harnesses | No harness that passed at baseline may fail |
| New suites | 100% of the phase's tests pass |
| `npm audit` | No new high/critical vulnerabilities introduced by the phase |

## 4. Acceptance per phase

| Phase | Acceptance evidence required |
|---|---|
| 1 | Tenant isolation suite (§3.1) green in production mode (the Phase 1.0 suite: runner exit 0, with the XFAIL entries of each fixed SEC turned into PASS); release-blocking criteria of `04` §7 met; validation suite (§3.2) green; SEC items scheduled for Phase 1 closed or deferred in writing; dry-run data report delivered (fixture) and the backfill script reviewed |
| 2 | Per requirement: acceptance criteria from `02` demonstrated by automated tests; UI changes shown with screenshots in the PR (all 6 locales for new strings; RTL check for `ar`) |
| 3 | As above, plus migration up/down tested on the fixture; no file duplication for TW-006 (the same storage key is referenced); restore/delete audit rows present |
| 4 | Transition guard matrix tests (no approvers / ANY / ALL / min approvals / required documents); conversion preserves notes (count, author, timestamps); atomicity on failure |
| 5 | Scheduler tests with a controlled clock (Saturday/Sunday/Monday, DST boundaries); dedup (no duplicate per document and tier); mute and archive exclusion; outbox failure is retried |
| 6 | CRUD + RBAC + tenant isolation for reminders and appointments; bulk transactions are all-or-nothing (or per BD-40) with audit and lock handling |
| 7 | Full regression; security register re-test; product-owner UAT sign-off |

## 5. Evidence recording

For every change set, `PROGRESS.md` records:
- the commit SHA(s);
- the exact commands run and their exit codes / pass counts;
- whether each test was **executed** or only statically verified (never reported as passed if not executed);
- the reviewer status (Not reviewed / In review / Changes requested / Approved);
- the product-owner approval (Pending / Approved / Rejected, with date).

## 6. UAT guidance for the product owner (from Phase 2 onward)

UAT runs on a staging copy, never on production. Each requirement's acceptance criteria in `02` are written to be checked manually as well. The PR for each phase will list UAT steps per requirement, with the synthetic accounts and the locale/RTL views to check.
