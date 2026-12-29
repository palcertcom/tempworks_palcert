# 84 — Phase 7A-RBAC Package E: Default-Role Acceptance Results

**Decisions:** D-02, R-01..R-11, S-1, D-01, D-03, REV-081 (approved 2026-12-06; texts in `80`).
**Scope:**
- Local, synthetic fixtures only.
- No production access, grant, migration or synchronization.
- No real e-mail or financial transaction.

This document records how the approved default roles were accepted:
- **E1:** two fixture profiles.
- **E2:** business scenarios per role.
- **E3:** platform levels.
- **E4:** browser, English and Arabic / RTL.
- **E5:** negative controls.

It also records what the acceptance found and how each finding was closed. Final-gate numbers are in `86`.

## 1. E1 — two fixture profiles

| Profile | Built-in grants | Identity check | Executes |
|---|---|---|---|
| **A** — explicit-grant fixture | Catalog defaults plus the documented `FIXTURE_EXPLICIT_GRANTS` (`backend/test/security/fixture/seed-security.mjs`). 268 built-in grants, sha256 `15d38b6f…`. Not equal to the approved defaults, by design. | Grant set hashed and reported in every run. | The complete regression suite except the Profile-B-only file (814 tests). |
| **B** — genuine default-role fixture | Exactly the fresh-installation defaults of the final catalog: 263 built-in grants (SA 100, HR 59, Compliance 24, Recruiter 26, Finance 20, Agency Manager 14, Agency User 7, Read Only 13). | Persisted grants equal the catalog by name **and** by hash `1d19d7e5fd6d10b7d8a4c4b5432021c597e531113c0642cd5dff253d077f6dd7`. The fixture build refuses otherwise. | Test 70 (default roles) plus the files that need no explicit grant: 00, 65, 66, 67, 69 (72 tests). |

Profile B rules:
- No undocumented grant. `explicitGrants` is empty, and the browser suite checks this again (`P7ARBR-00-PROFILE`).
- An explicit-only permission (`attendance:lock`, `finance:bulk-create`) is **first proved refused** on the defaults (`P7AR-E1-EXPLICIT-ONLY-REFUSED-01`, browser `P7ARBR-05`).
- Only then, in a separately identified test, is the grant introduced deliberately. That test shows the grant opens exactly that operation, revokes the grant, and checks the refusal returns (`P7AR-E1-EXPLICIT-GRANT-01`, browser `P7ARBR-06`).

Selection: `backend/test/security/lib/profiles.mjs`. The runner reconciles the manifest per profile, so no test is missing, duplicated or unexpected. CI runs **both** profiles as separate required steps: `security-suite` (Profile A) and `security-suite-profile-b`.

## 2. E2 — business scenarios per role (HTTP, Profile B)

| Test | Role | Accepted |
|---|---|---|
| `P7AR-E2-HR-01` | HR Manager | applicants; workflow templates and assignment; attendance create / correction; reports create / export; compliance; finance **read**; fleet per grants. No finance mutation (R-03); no platform settings. |
| `P7AR-E2-RECRUITER-01` | Recruiter | candidates; pipeline assignment and progression; notes; attendance **read**. No attendance write (R-02); no finance; no fleet. |
| `P7AR-E2-COMPLIANCE-01` | Compliance Officer | documents and verification; compliance operations; work permits and visas; agency reads. No finance. |
| `P7AR-E2-FINANCE-01` | Finance | finance operations and finance reports. No documents (R-09); no fleet (R-06); no bulk finance without `finance:bulk-create`; no payroll lock without `attendance:lock`. |
| `P7AR-E2-AGENCY-01` | Agency Manager / Agency User | own-agency candidates and the deletion request (R-10). No direct deletion; no decision; no internal finance, workflow or documents. |
| `P7AR-E2-READ-ONLY-01` | Read Only | the R-11 business reads and own-account self-service (S-1). No mutation; no finance, logs, users, roles or sensitive settings. |
| `P7AR-E2-SYSTEM-ADMIN-01` | System Admin | tenant administration. No implicit platform authority; explicit-only permissions enforced; a revocation takes effect at once (BD-07). |

## 3. E3 — platform levels

| Test | Accepted |
|---|---|
| `P7AR-E3-PLATFORM-LEVELS-01` | SUPPORT reads across tenants and changes nothing; OPERATOR performs operator actions and no SUPER ones; SUPER performs SUPER actions (REV-039). |
| `P7AR-E3-PLATFORM-NEEDS-ROLE-AND-PERMISSION-01` | A platform level is necessary, never sufficient: an OPERATOR without the declared permission, or without a listed role, is refused (REV-081). |
| `P7AR-E3-PLATFORM-CONFIDENTIAL-01` | Found the applicant by-id tenant gap (§6.1). |

## 4. E4 — browser acceptance (actual default roles, English and Arabic / RTL)

Suite: `backend/test/browser/phase7a-rbac-acceptance.mjs`, run by `run-acceptance.mjs --phases=7a-rbac`. That run builds its own fresh Profile B fixture: `SECFIX_RBAC_PROFILE=B` is set by the runner for this phase only, and the suite refuses any other profile. Every forbidden operation is also checked over direct HTTP, not only by the absence of a control. Screenshots: `screenshots/phase7a-rbac/` (`rbac-*.png`).

| Check | Scenario | What is verified |
|---|---|---|
| P7ARBR-00 | Profile guard | Fixture is Profile B by hash; no explicit fixture grant. |
| P7ARBR-01 | Own profile / preferences (Read Only) | Pages open; own city and time zone saved; another user's record refused; a body `userId` never retargets (S-1). |
| P7ARBR-02 | Own photo (Read Only) | Upload own photo (OwnAccount); another user's refused; no anonymous read; page shows a private `blob:` URL, never a storage locator. |
| P7ARBR-03 | HR Manager workflow | Working modules plus read-only roles / logs views; finds and edits its employee. Agency creation (R-01), finance writes (R-03), user deletion and role changes refused. No settings / members navigation. |
| P7ARBR-04 | Recruiter pipeline | Candidates and workflow board. Template creation (D2), payroll lock (R-02) and user administration refused. |
| P7ARBR-05 | HR attendance | No lock control; lock API 403; nothing stored (R-02). |
| P7ARBR-06 | Explicit lock grant | With the deliberate grant: control shown, lock 2xx. After revocation: control gone, API 403, default matrix back. |
| P7ARBR-07 | HR finance read-only | Page and API 200; no create control; create, export and bulk refused; nothing stored (R-03). |
| P7ARBR-08 | Finance restrictions | No document / fleet navigation; document list, detail, ZIP and fleet refused; report sources exclude document-joined sources (R-09, R-06). |
| P7ARBR-09 | Compliance | Work-permit and visa boards; documents read. Template creation (R-08) and finance refused. |
| P7ARBR-10 | Agency deletion request | Direct delete 403; request 2xx PENDING; no decision by the requester; candidate stays live; **System Admin sees the request in the review page** (R-10). |
| P7ARBR-11 | Company profiles | System Admin sees "New Profile" and creates. HR reads without a create control and its create is refused. Recruiter refused the list (R-04). |
| P7ARBR-12 | Recycle-bin restore | HR lists without a restore control and its restore is refused (record stays deleted). System Admin restores (R-05). |
| P7ARBR-13 | Read Only navigation | Only the R-11 business modules (Vehicles group included); no create control; every write and every excluded module refused over HTTP; reads 200. |
| P7ARBR-14 | Membership | System Admin has the members page and lists. HR has no navigation and is refused list and removal (nothing changes). Another tenant's members refused (D-01). |
| P7ARBR-15 | Bulk-imported user | PENDING with its tenant-A membership, cannot sign in. Once activated: Recruiter defaults, tenant A only, no tenant-B record (D-03). |
| P7ARBR-16 | System Admin revocation | Default "Add Agency" shown. After `agencies:create` is revoked: control gone and API 403, with no role-name bypass (BD-07). Grant restored. |
| P7ARBR-17 | PlatformOnly | OPERATOR with role + permission succeeds. Without the declared permission it is refused. A tenant System Admin without a platform level is refused (REV-081). |
| P7ARBR-18 | Multi-tenant | Switch via the menu; in tenant B only tenant-B records, tenant-A record hidden; the reverse in tenant A. Active tenant confirmed by `/auth/me`. |
| P7ARBR-19 | Arabic / RTL | Five default-role screens and a 390 px phone render RTL with Arabic navigation. The new RBAC error codes have Arabic texts distinct from English. |

Result: see §7.

## 5. E5 — negative controls (disposable builds)

Every control mutates a **disposable copy**, never the authoritative artifact:
- **Dist mode:** a copy of `dist/`.
- **Source mode:** a copy of `prisma/`, `scripts/`, `src/` and the configuration; `node_modules` is symlinked.

Each control must be **CAUGHT** by the named tests failing with an assertion (`ERR_ASSERTION`). A crash, HTTP 500, setup failure or infrastructure error is **not** counted as caught. The unmutated dist and unmutated source must both be green in the same run.

| Control | Gate | Mutation | Expected to fail |
|---|---|---|---|
| NC-45 | Reconciliation restores grants (A7) | P3 writes instead of reporting | A7-4/5/6/7 |
| NC-31 | Reconciliation deletes nothing | P3 deletes extras | A7-4/5/6/7 |
| NC-32 | Registration grants nobody | P2 grants each new permission to System Admin (invariant off) | A7-1/2/3 |
| NC-33 | Own-account identity binding (S-1) | Preferences retarget a body `userId` | P7AR-S1-IDENTITY-01 |
| NC-34 | Own-account field allowlist (S-1) | Profile accepts roleId / status / agencyId / email | P7AR-S1-RESTRICTED-FIELDS-01 |
| NC-35 | Membership administration permission (D-01) | `users:read` instead of `tenants:manage-members` | P7AR-D01-NO-PERMISSION-01 |
| NC-36 | Last-administrator guard (D-01) | Shared advisory lock | P7AR-D01-CONCURRENT-01 |
| NC-37 | Atomic user + membership (D-03) | Membership not created | P7AR-D03-BULK-01, -SINGLE-01 |
| NC-38 | PlatformOnly composition (REV-081) | Platform level alone suffices | REV081 ROLE-ONLY, TRUTH-TABLE, TENANTLESS |
| NC-39 | Payroll lock is explicit-only (R-02) | `attendance:create` accepted for locking | P7AR-R02-CREATE-NOT-LOCK-01, -ADMIN-WITHOUT-GRANT-01 |
| NC-40 | Finance cannot reach documents (R-09) | Document entity guard removed | P7AR-R09-FINANCE-DOCUMENTS-01 |
| NC-41 | A deletion request never deletes (R-10) | Submission soft-deletes | P7AR-R10-SUBMIT-01 |
| NC-42 | Read Only allowlist (R-11, A7-3) | P2 auto-grants every new `:read` to Read Only (invariant off) | A7-1/2/3 |
| NC-43 | Deletion-request queue tenant scope (BD-05; §6.2) | Session-tenant predicate dropped | P7AR-R10-QUEUE-TENANT-01 |
| NC-44 | Applicant by-id tenant gate (BD-05; §6.1) | Interceptor never refuses | P7AR-APPLICANT-TENANT-01 |
| NC-46 | Last administrator through user administration (REV-082) | The account transaction skips the invariant | P7AR-REV082-DEACTIVATE-LAST-01, -DELETE-LAST-01, -ROLE-LAST-01, -MULTI-TENANT-01 |
| NC-47 | Last administrator through user administration under concurrency (REV-082) | The account transaction takes no tenant lock | P7AR-REV082-CONCURRENT-MEMBERSHIP-01, -CONCURRENT-USERS-01 |

Result: see §7.

## 6. Findings of the acceptance and their closure

Each finding below breaks an **existing, approved** rule. No new decision, grant, exception or schema change was introduced to obtain a green result.

### 6.1 Applicant by-id routes without a tenant predicate (E3, BD-05)

A platform OPERATOR working in tenant A soft-deleted a tenant-B candidate by id. A tenant System Admin or HR Manager could do the same on every `/applicants/:id` route while the TenantPrisma pilot is off.

Closed by `ApplicantTenantInterceptor`: a record of another tenant now gets 404 `APPLICANT.NOT_FOUND`. Regression `P7AR-APPLICANT-TENANT-01`; negative control NC-44. Details: `81` §10.

### 6.2 Deletion-request review queue lists every tenant (E4, BD-05)

`POST /applicants/delete-requests` filtered by tenant only with the pilot on. A tenant's reviewer therefore saw all tenants' requests: candidate names, requester names and e-mails, reasons. This was reproduced on the fixture: a tenant-A System Admin listed a tenant-B request.

Closed with the session-tenant predicate on the candidate. Regression `P7AR-R10-QUEUE-TENANT-01`; negative control NC-43. Details: `81` §10.

### 6.3 Review queue unreachable from the SPA (E4, functional)

The SPA called `GET /applicants/delete-requests`, which `GET /applicants/:id` captured and answered with 404. The R-10 review page was therefore always empty.

Closed by having the SPA use the existing `POST` contract. No new route was added. Browser regression: `P7ARBR-10`.

### 6.4 Harness corrections (not product defects)

Recorded so that the browser results can be audited:

- **Throttle.** A default-role run signs in about 40 times from one address. After the global throttle (100 requests per 60 s) was reached, `/auth/me` was refused. The SPA then kept the permission-less login payload and showed an empty navigation. This is fail-closed, so not a security defect, but it made the later scenarios measure the throttle rather than the role. The suite now spreads browser API traffic over loopback source addresses, the same harness-only pattern as phases 3 – 6. The API throttle is unchanged.
- **Scenario 03 expectation.** The first draft expected no roles / logs navigation for HR. The approved matrix (`81`) gives HR `roles:read` and `logs:read`, so the scenario now expects these read-only views and proves that a role change is refused.
- **Fleet navigation.** The Vehicles entry is an expandable group, not a link, so it is matched by its localized label.
- **Restore set-up.** The restore employee receives the same agency-access share as the scenario's other employee. This is BD-10 set-up, not a permission grant. A System Admin's browser sign-in ends its earlier API session, so the restore uses a fresh token.
- **Multi-tenant scenario.** `U_MULTI`'s employee visibility is agency-based, and its home agency has no grant to tenant-B employees (BD-05 / BD-10, by design; see test 24). The scenario therefore proves tenant scoping on the agencies list and on by-id employee reads.

## 7. Results

Final-gate run of record: `86` §4 (`release-gate.sh all` on `3afca7f`). In summary:

| Run | Result |
|---|---|
| Security suite, Profile A (explicit-grant fixture, 268 grants) | 814 / 814 executed; **811 PASS, 3 OBSERVED** (BD-09 probes); 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED |
| Security suite, Profile B (genuine defaults, 263 grants, sha256 `1d19d7e5…`, equals the approved defaults) | **72 / 72 PASS** |
| Browser 7a-rbac (Profile B, EN + AR/RTL) | **20 / 20 PASS** (all browser phases: 122 / 122) |
| Negative controls NC-31 – NC-45 (separate run on the final product code) | **15 / 15 CAUGHT** |
| REV-082 (2026-12-07): negative controls NC-31 – NC-47 on `2de4c0b` (NC-35 / NC-36 re-pointed to the canonical module) | **17 / 17 CAUGHT** (`83` §5.7) |

Evidence: `evidence/phase7a-rbac/final-gate/` (`suiteA/`, `suiteB/` with `rbac-profile.json`, `browser/`).
