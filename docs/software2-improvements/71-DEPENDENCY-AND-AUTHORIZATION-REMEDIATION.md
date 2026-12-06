# 71 — Dependency and Authorization Remediation (BD-14, BD-07, BD-45, BD-08, REV-072 … REV-077)

**Phase:** 7A, Packages B, C and D. **Approvals:** BD-14 (1.3), BD-07 (1.4), BD-08 (1.5), BD-45 (1.6), P7-FINANCE-PERMISSION (1.7), P7-FINANCE-SCOPE (1.8), all dated 2026-12-05 (`77`).
**Scope:** code and local verification only. No permission was synchronized and no account was linked, moved or deleted. Nothing in production was read or written.

---

## 1. BD-14 — dependency security remediation (Package D)

### 1.1 Audit before remediation (D1)

The audit ran `npm audit` on clean `npm ci` trees.

| Tree | Total | Critical | High |
|---|---|---|---|
| Frontend (root), full | 12 | 1 | 8 |
| Frontend, runtime (`--omit=dev`) | 3 | 0 | 2 (react-router, lodash) |
| Backend, full | 64 | 2 | 32 |
| Backend, runtime | 48 | 2 | 27 |

### 1.2 Triage and minimal compatible fixes (D2, D3)

The remediation ran in four topic commits. None of them used `npm audit fix --force` or upgraded a parent package to a new major.

| Commit | Change | Why it is minimal |
|---|---|---|
| `2e79900` frontend | react-router 7.13.0 → 7.18.7 (runtime); vite 6.3.5 → 6.4.6, tailwindcss and @tailwindcss/vite 4.1.12 → 4.1.18 (dev); lockfile-only transitive patch and minor updates | same major; the pnpm override for vite was kept in step |
| `5d820d5` backend | `npm audit fix` without `--force`; the prisma CLI moved to 7.10.1 within `^7`, and @prisma/client and @prisma/adapter-pg were aligned to `^7.10.1` | semver-compatible only. A client/engine mismatch is refused at generate time, so the three were kept on one version. |
| `8637c15` backend | same-major overrides: multer 2.0.2 → 2.5.0 (under @nestjs/platform-express; 8 high DoS advisories), body-parser 1.20.4 → 1.20.9, js-yaml 4.1.0 → 4.3.2, lodash 4.17.21 → 4.18.1, effect 3.20.0 → 3.22.6 (prisma config loader), glob 10.4.5 → 10.5.0 (dev), picomatch 4.0.1 → 4.0.7 (dev) | each override pins a security release of the major the parent already uses; `npm ls` confirms every instance |
| `63e6bb6` backend | removed the unused `nodemailer` and `@types/nodemailer` (3 high and 12 moderate advisories; the fix is a major) | Non-use was established: there is no import or require in src, dist, scripts, prisma, test or the frontend. E-mail goes through `EmailService` over the provider's HTTPS API. |

D4 (build and runtime validation) passed:
- `npm ci` produced a clean, unchanged lockfile;
- backend tsc (tsconfig and build config): 0 errors; `nest build` OK;
- the full frontend type check and the vite build: OK;
- the container image built, and the start-up safety test passed on it;
- the full HTTP suite on the remediated tree: `72`.

### 1.3 Audit after remediation

| Tree | Total | Critical | High |
|---|---|---|---|
| Frontend, full | **0** | 0 | 0 |
| Frontend, runtime | **0** | 0 | 0 |
| Backend, full | **28** | 0 | 2 (adm-zip; tmp — dev only) |
| Backend, runtime | **17** | 0 | 1 (adm-zip) |

Evidence: `evidence/phase7a/dependency-audit/` (before/after JSON summaries and the gate output).

### 1.4 Residual vulnerabilities (D5)

Every remaining advisory is listed in `backend/scripts/ci/dependency-residuals.json` with its status and reason. Gate step 15 (`scripts/ci/dependency-audit.mjs`) fails in any of these cases:
- a frontend advisory;
- a backend advisory that is **not** listed;
- a listed advisory whose severity got worse.

It prints every residual on each run. A residual is **open**: it is not accepted and not hidden.

| Package | Advisories | Severity | Tree | Reason it remains | Fix requires |
|---|---|---|---|---|---|
| adm-zip | GHSA-7q85-xj36-vmfc, -8238-w5pm-2374, -j5f4-cc29-5x44, -rcw4-f5rp-g42v, -xcpc-8h2w-3j85 (high); -c6fg-446q-cg94, -p634-w6r4-rjp2, -vwc7-r8mq-g2x9 (moderate) | high | runtime | used only to **write** archives the application builds itself (backup/export); never parses an untrusted ZIP | adm-zip 0.6.x, a 0.x major → **separate approval** |
| multer 1.4.5-lts.2 (direct; also listed manually because npm audit does not flag the lts prerelease line) | published multer DoS advisories | high | runtime | only `memoryStorage` with size limits is used | multer 2.x for the direct use → **separate approval** |
| @nestjs/core | GHSA-36xv-jgw5-4q75 | moderate | runtime | fixed only in a newer @nestjs/core than the installed 11.x line allows without lifting every @nestjs/* package together | coordinated Nest upgrade → separate approval |
| qs | GHSA-4mjr-xmp4-gh2g, -6pq8-jhm2-2vcw, -q8mj-m7cp-5q26, -x5fp-wj9c-mxmx | moderate | runtime | transitive via express / body-parser, at the newest version their ranges allow; the stringify paths with comma arrays are not used | parent majors |
| file-type | GHSA-5v7r-6r5c-r473, -j47w-4g3g-c36v | moderate | runtime | transitive; upload type detection does not parse ASF | parent major |
| glob | GHSA-3g3m-2fjr-6pw4, -c6wh-w8c3-cv3g | moderate | runtime | transitive via archiver / rimraf; no untrusted AbortSignal or brace-root use | parent majors |
| ajv | GHSA-2g4f-4pwh-qvx6 | moderate | runtime | schema tooling; `$data` is not used with untrusted schemas | parent major |
| uuid | GHSA-w5hq-g745-h8pq | moderate | runtime | only v4 without a caller buffer is used | uuid major → separate approval |
| tmp | GHSA-ph9p-34f9-6g65 (high), -52f5-9888-hmc6 (low) | high | **dev only** | external-editor / inquirer under @nestjs/cli | @nestjs/cli major |
| minimatch | GHSA-c859-jr93-m5j4, -g3hv-75wg-m249 | moderate | dev only | development tooling | parent majors |
| webpack | GHSA-38r7-794h-5758, -8fgc-7cc6-rx7x | low | dev only | `buildHttp` is not enabled | @nestjs/cli major |

**Reachability of the remaining high advisories** (release-blocker register, `76`):

- **multer 1.4.5-lts.2.** The direct dependency is imported in exactly one place (`src/common/storage/multer.config.ts`) and contributes only the `memoryStorage()` storage engine. All multipart request parsing — where the multer DoS advisories live — is done by the multer that `@nestjs/platform-express` loads, which the override pins to **2.5.0** (`npm ls` verified). The 1.x parser is therefore not reachable from a request.
- **adm-zip.** The application constructs archives only (`documents.service.ts`: `new AdmZip()` with no input, then `addFile`). It never opens a ZIP it did not build. The advisories concern reading and extracting crafted archives; reading occurs only in local test and drill scripts, on archives the application produced.
- **tmp.** Development only.

No unresolved high or critical advisory is reachable from a request in the runtime tree. The residuals stay open until the major upgrades are approved.

**Approval required.** A product-owner decision on the major upgrades: adm-zip, multer (direct), the coordinated @nestjs/* lift, uuid and @nestjs/cli. Each needs its own compatibility work and is not part of BD-14.

---

## 2. Authorization (Package B and C)

### 2.1 BD-07 — role AND permission (`0173cc5`, tests `cd61747`)

**Rule.** When a route declares both a role list and a permission, the caller's role must be listed **and** the permission must be held. The rule is `requirementSatisfied()` in `auth/tenant-authority.ts`, and it is used by:
- `RolesGuard`;
- the document access policy;
- the dashboard document figures;
- the remaining in-service checks.

The `System Admin` role name no longer satisfies a permission by itself, so revoking a permission takes effect for every holder of the role. The frontend `usePermissions` mirrors the rule, with no admin shortcut. Revert-verification is permission-only (BD-24 reconciliation). The unused `audit:read` requirement of `SYSTEM_AUDIT_ALERT` is now the existing `logs:read`.

**Truth table (tested in `tests/60-phase7a-authz-finance`):**

| Role listed | Permission held | Result |
|---|---|---|
| yes | yes | allowed |
| yes | no | **403** (previously allowed for System Admin) |
| no | yes | **403** (unlisted roles holding a permission are refused) |
| no | no | 403 |

Effective revocation is tested behaviorally. The former `BD07-PERMISSION-REVOKE` probe now removes a permission from the role and shows that the next request is refused.

**Compatibility, not weakening.** Existing tests that relied on the System Admin shortcut were adapted to the approved rule and kept their positive controls:
- a listed role without the permission now expects 403;
- positive controls use a listed role that holds the permission;
- explicit 403 assertions were added for unlisted roles.

The security fixture documents its explicit test grants (`FIXTURE_EXPLICIT_GRANTS`) instead of relying on a bypass.

**Inventory.** `scripts/security/route-authorization-inventory.mjs` lists every route with its roles, permission and platform requirement. It is read-only.

**Pending, not decided here.**
- The default-role grant gaps exposed by the stricter rule: no permission was granted automatically, and the gaps are listed for a decision (`08`). The complete list is `evidence/phase7a/authz/default-role-grant-gaps.md`, generated read-only from `prisma/sync-permissions.ts` and the route inventory. It has 252 (route × role) pairs on 312 routes that declare both a role list and a permission. By role: HR Manager 99, Recruiter 61, Finance 55, Compliance Officer 24, Agency User 6, Read Only 5, Agency Manager 1, and 1 for the non-existent role name `Officer` (a pre-existing typo in `company-profiles.controller.ts`, unchanged).
  - Each gap fails closed: nothing is exposed.
  - Several gaps are **functional regressions** for the default grants. They have to be decided before release:
    - the self-service routes `GET /users/me`, `PATCH /users/profile`, `PATCH /users/preferences` and `POST /users/me/photo` declare `users:read` / `users:update` / `users:create`. Compliance Officer, Recruiter, Finance, Read Only and Agency User therefore can no longer open the user profile page, edit their own profile or preferences, or upload their own photo with the default grants (the core session uses `/auth/me` and is unaffected);
    - HR Manager loses finance, attendance write, vehicle write, report create and workflow create / delete;
    - Finance loses document, workflow and vehicle reads.
  - Production grants may differ from the defaults: Phase 7B item 11 establishes them.
  - Fixing this is either a grant decision or a route-declaration exception, and approval 1.4 reserves both for a separate decision.
- Every authorization exception that BD-07 does not name (`77` §10).

**Classification and proposals (2026-12-06, `78`).** All 252 pairs were classified (read-only classifier; `evidence/phase7a/authz/gap-classes.json`):

| Class | Meaning | Pairs | Groups |
|---|---|---|---|
| 1 | legitimate, grant needed | 68 | 21 |
| 2 | own-account self-service | 24 | 14 |
| 3 | intentional denial | 71 | 18 |
| 4 | incorrect route declaration | 11 | 11 |
| 5 | unresolved business decision | 78 | 25 |

`78` proposes:
- the final matrix;
- the own-account policy S-1, instead of a `users:*` grant;
- five declaration corrections, none of which removes a check;
- decisions R-01 – R-11.

Membership authority (D-01) and bulk-import memberships (D-03) are proposed in `78` §5 – §6. The default-grant tool itself would undo approved grants and restore revocations (REV-078, `79`, decision D-07). **All of this is pending; nothing was granted or changed.**

### 2.2 BD-45 — tenantless principals (`0173cc5`)

`RolesGuard` refuses a principal that has neither platform authority nor an authorized tenant association, with 403 `TENANT.ASSOCIATION_REQUIRED` (localized in six languages). The exceptions are `@Public` and `@TenantIndependent` routes. A missing tenant scope is never read as unrestricted access. The fail-closed behaviour is tested with the tenant pilot flag off (the default configuration).

**Read-only report.** `scripts/security/legacy-unlinked-inventory.mjs` lists the user accounts and agencies that have no tenant association. It never links, moves or deletes anything. Running it against production is a Phase 7B task (`74`) and needs its own authorization.

**Known gap (functional, recorded).** `POST /users/bulk-import` creates users without the tenant membership that a single `POST /users` creates. Imported users are therefore refused with `TENANT.ASSOCIATION_REQUIRED` until a membership is granted. This fails closed: it is safe, but it is a usability gap. Changing import semantics was not authorized, so it is left as a decision (`08`).

### 2.3 BD-08 — notification recipients (`0f28b35`)

A notification that carries company data goes only to current members of that company who hold the permission there; platform authority gives no blanket access.
- The document digest (scheduled, Send Me and Send All) computes its recipients per company from current memberships with a digest role **and** `documents:read`.
- Platform events check the event permission on the recipient's own effective permissions, with no System Admin bypass.
- No cross-tenant delegation model was created.
- The BD-08 observation (`35` P3-DIGEST-PLATFORM-01) was rewritten as a behavioral test.
- The former decision probe `BD08-PLATFORM-NOTIFICATIONS` is now a security test (`f2ed0c5`). A tenant-A document upload must not notify the platform administrator, who has no tenant-A membership. The positive side is `NOTIF-FANOUT-SAME-01`. The suite now reports 737 PASS and 3 OBSERVED (the BD-09 probes), against 736 / 4 before.

Details: `56` (Phase 7A section).

### 2.4 #42 — membership grants by role name (PENDING decision D-01; proposal `78` §5)

`POST/GET /tenants/:id/memberships` (`tenant-members.controller.ts`, `assertCanManage`) accepts a PlatformAdmin SUPER, or a caller whose session role in the target tenant is named `System Admin`. No permission is checked on that second path.

BD-07 forbids the System Admin *name* from bypassing a sensitive permission. Here, however, no permission is declared at all, so requiring one (e.g. `users:manage` or a new `tenants:members`) would be a new authorization rule.

The Phase 7A E3 change validated only the body (`userId` must be text). The authority question is recorded as a **pending decision** (#42): whether a tenant System Admin role name alone may grant memberships, or whether an explicit permission must be required. The behaviour is unchanged until it is decided.

### 2.5 Platform-wide settings (`bb18911`, E3)

Three mutation bodies wrote **global** configuration (rows without a tenant column) on a tenant permission alone, so a tenant System Admin could change lists that every tenant sees:
- transaction types;
- work-history event types;
- the contract document-type mapping.

They now require `@PlatformOnly('OPERATOR')`, like the other global catalogues (BD-48). The settings pages show these lists read-only to tenant users, which the browser check confirms (`72` §7). The pages' own headings and buttons were untranslated English in every locale before Phase 7A; this is recorded in `72` §7 and not changed here.

---

## 3. Financial integrity (REV-072 … REV-075, REV-077)

| Id | Change | Tests |
|---|---|---|
| REV-072 (`6327d6b`) | Every employee financial write runs in one transaction with one documented lock order: record row FOR UPDATE → employee row FOR SHARE → tenant-month then employee-month advisory keys → data rows. Covered writes: create, update, status change, deletion, deductions and recycle-bin restore. The record is reloaded under the lock, and the payroll locks of **both** the old and the new month are checked. A missing or invalid date is refused (`FINANCE.DATE_REQUIRED` / `FINANCE.INVALID_DATE`), never treated as "no lock". An impossible calendar date (2035-02-31) is refused by the DTO and by the service. | status change without a date, delete / restore into a locked month, old and new month, impossible date |
| REV-073 (`6327d6b`) | A deduction locks the record row and computes the running total with exact decimals: `numeric(10,2)`, no floating point, more than two decimals refused. The audit entry is written in the same transaction, and the notification goes out only after commit. | exact decimals, concurrent deductions, audit in the transaction |
| REV-074 (`3e9a402`) | Preview, confirm and replay of a bulk transaction require `finance:bulk-create` explicitly for every actor, company administrators included. `EXPLICIT_ONLY_PERMISSIONS`: the seed and the permission sync neither grant nor remove it. | without the grant: absent / 403; with an explicit fixture grant: allowed; revoked after the preview: refused |
| REV-075 (`3e9a402`) | The preview token is `p2.<exp>.<factsHash>.<HMAC>`, signed with a separate `FINANCE_PREVIEW_SECRET`: required in production and distinct from the JWT secrets. It is bound to actor, tenant, session, membership, request hash and facts hash. A different request → 409 `FINANCE.BULK_PREVIEW_INVALID`. Changed facts (employees, lifecycle, locks, type, currency) → `FINANCE.BULK_PREVIEW_STALE`. A non-p2 token → 400. Replay requires the same actor. | binding, staleness, expiry, replay |
| REV-077 (`3e9a402`) | The confirming actor's membership, role and permission are re-read on the transaction's own connection before any write (`AUTH.CAPABILITY_REVOKED`). | revocation between preview and commit |
| Scope (B8, `48d5b02`) | The bulk dialog states the approved scope in all six languages: every employee transaction affects payroll and is checked against locked periods; employee bonuses are not part of bulk transactions. | browser P7ABR-04 / -05 |

Policy text: `64` (Phase 7A section).
