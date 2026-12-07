# 36 — Security Release Gate Status (after Phase 1.3)

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (PR #1: draft, open, unmerged; nothing deployed) |
| Suite | 410 declared, 399 PASS, **0 XFAIL**, 0 FAIL, 0 XPASS, 11 OBSERVED (`35` §1) |
| Related | `04` (risk register), `33` / `34` (Phase 1.3), `11` (dependencies), `24` / `26` (storage), `08` (decisions) |

> **Zero XFAIL is not complete security.** The suite proves the invariants it tests, on a synthetic fixture, with the production flag set. It says nothing about production data (NULL-stamped or drifted rows), production configuration (BD-02), production storage objects (SEC-16) or untested paths (`35` §6). Every CLOSED_IN_CODE below is code closure on the branch, not production closure.

## 1. Register SEC-01 … SEC-34

Columns: **status**; **code evidence** (where the control lives); **behavioural evidence** (tests); **gaps**; **operational prerequisite** before the item is closed in production; **release blocker** (must be resolved before a production release of this branch).

| ID | Status | Code evidence | Behavioural evidence | Gaps | Operational prerequisite | Blocker |
|---|---|---|---|---|---|---|
| SEC-01 | CLOSED_IN_CODE | `LoginDto` whitelist; server-side tenant / membership resolution (`auth.service.ts`) | 3 `AUTH-*` tenant tests PASS | Sessions of users whose agency has no tenant (BD-45) | BD-45 decision; BD-02 values | No (BD-45 is) |
| SEC-02 | CLOSED_IN_CODE | `UpdateDocumentMetadataDto`; safe storage reader | `DOC-PATCH-CROSS-01`, `DOC-META-*`, traversal / SSRF tests | — | Deployment | No |
| **SEC-03** | **PARTIALLY_REMEDIATED** | Session-tenant policies independent of the pilot for documents, compliance, employees, applicants, workflow / pipeline, notes, notifications, reports, attendance, audit logs, company profiles, recycle bin (caller-scoped `recycleTenantWhere`) | Every `*-CROSS-*` test runs with the pilot flags **absent** (production setting) | Finance, vehicles / workshops / maintenance and job ads use `activeTenantWhere(caller)` (`{tenantId}` for a caller with a tenant, `{}` without one) on top of the pilot: correct for tenant sessions, **unscoped for a session without a tenant** (BD-45). No HTTP isolation tests for finance and fleet (out of the authorised scope) | BD-45 (refuse tenant-less sessions or backfill agencies); BD-02 confirms the pilot flags | **Yes** until BD-45 is decided and finance / fleet isolation is tested |
| SEC-04 | CLOSED_IN_CODE | AND-ed visibility predicate (employees) | `EMP-SEARCH-SCOPE-*`, `EMP-DRIVERS-SCOPE-*` | — | Deployment | No |
| SEC-05 | CLOSED_IN_CODE | `DocumentAccessPolicy` on every by-id mutation | `DOC-*-CROSS-01` mutations, `DOCP-*` | — | Deployment | No |
| SEC-06 | CLOSED_IN_CODE | `notification-audience.ts` (subject tenant, membership, tenant role, permission) | `NOTIF-FANOUT-CROSS-01`, `NOTIF-FANOUT-OWNER-01`, `NOTIF-ATTRIBUTION-01`, `NOTIF-THIRD-TENANT-01`, `NOTIF-TENANT-ROLE-01`, `NOTIF-WORKFLOW-MEMBERS-01` | Platform recipients for tenant events (BD-08); historical cross-tenant rows remain; cron paths tested through shared helpers only | BD-08 decision; optional clean-up of historical rows (data change, needs approval) | No |
| **SEC-07** | **PARTIALLY_REMEDIATED** | Document, compliance, employee sub-resources, recycle bin, workflow, attendance, reports and logs scoped | `DOC-*`, `COMP-*`, `RB-*`, `WF-*`, `ATT-*`, `REP-*`, `LOG-*` CROSS tests | Finance and fleet reads not behaviourally tested; the global soft-deleted report count in the recycle bin is not tenant-scoped (count only, no content) | As SEC-03 | Covered by SEC-03 |
| SEC-08 | CLOSED_IN_CODE | `report-tenant-scope.ts`; predicate in `executeReport` for primary and joined tables | `REP-PREVIEW-CROSS-01`, `REP-RUN-CROSS-DATA-01`, `REP-JOIN-CROSS-01`, `REP-FILTER-WIDEN-01`, `REP-EXPORT-CROSS-01`, `REP-COUNT-CROSS-01` | Rows without a resolvable tenant are excluded (BD-09 data) | BD-09 dry run shows how many rows disappear from tenant reports | No |
| SEC-09 | CLOSED_IN_CODE (L1–L11, BD-01 part of L12) | `WorkflowAccessPolicy` | 15 former XFAILs, `17-workflow-policy` | L12 platform filter for global templates (BD-06) | BD-06 | No |
| SEC-10 | CLOSED_IN_CODE | `findEmployeeForMutationOrFail` before every attendance mutation | `ATT-CREATE-CROSS-01`, `ATT-BULKAPPLY-CROSS-01`, `ATT-UPDATE/DELETE-CROSS-01`, `ATT-RESET-CROSS-01`, `ATT-EXPORT-PROFILE-CROSS-01` | `POST /attendance/bulk` unusable (BD-42) | BD-42 | No |
| SEC-11 | CLOSED_IN_CODE | Platform authority only from a `PlatformAdmin` row (BD-01), per operation (REV-039) | `BD01-*`, `PA-ACTION-*` | — | Inventory of production PlatformAdmin rows before release | No |
| SEC-12 | CLOSED_IN_CODE | Tenant preserved through refresh, switch, 2FA; per-request membership | 5 `AUTH-*` tests | — | Deployment | No |
| **SEC-13** | **PARTIALLY_REMEDIATED** | Owner-authoritative tenant on write; fail closed on inconsistent rows on read | `DOCP-ORPHAN-01`, `DOCP-MISMATCH-MUT-01`, `DOCC-OWNER-*`; `BD09-DOC-MISMATCH` / `BD09-DOC-NULL-TENANT` OBSERVED | Existing drifted and NULL-stamped production rows are not corrected | **BD-09**: read-only dry run on a production copy, reviewed correction plan; no backfill without approval | **Yes** (data correctness of tenant views) |
| SEC-14 | CLOSED_IN_CODE | Owner checked before storage and in the transaction | `DOC-UPLOAD-CROSS-01` | — | Deployment | No |
| SEC-15 | CLOSED_IN_CODE | HMAC capability for public uploads | `DOC-PUBLIC-UPLOAD-01`, `DOCC-PUBLIC-*` | — | Capability secret configured (BD-02) | No |
| **SEC-16** | **PARTIALLY_REMEDIATED** | Confidential uploads private; static `/uploads` allow-list; authorised streaming; BD-46 images; BD-47 / REV-040 responses | `13`, `15`, `20` tests; isolated S3 emulator 7/7 (`27` §3) | Historical production objects are `public-read`; no provider-bucket verification; CDN caches | §3 checklist (operator-run, separately authorised) | **Yes** |
| **SEC-17** | **OPEN** | `@Roles` OR `@RequirePermission` unchanged | `BD07-PERMISSION-REVOKE` OBSERVED | Revoking a permission from a built-in role has no effect | **BD-07** decision, then implementation behind a flag | **Yes** for any customer relying on permission revocation; otherwise documented risk (product owner) |
| SEC-18 | CLOSED_IN_CODE | Contract links revalidated | `DOC-CONTRACT-LINK-CROSS-01`, `DOCC-CONTRACT-LINKS-01` | — | Deployment | No |
| SEC-19 | CLOSED_IN_CODE | Profile notes policy | 10 `PN-*` tests | Privacy / author semantics (BD-30 / BD-32) | BD-30, BD-32 | No |
| SEC-20 | CLOSED_IN_CODE | Clear all logs: SUPER; foreign entry 404 | 4 tests | — | Deployment | No |
| **SEC-21** | **PARTIALLY_REMEDIATED** | DTOs for documents, workflow, employees, settings, work permits, visas, company profiles, notification preferences | `EMP-MASS-*`, `WF-MASS-*`, `SET-JOBTYPE-MASS-01`, `WP/VISA-MASS-REPARENT-01`, `CP-OWN-01`, `NOTIF-PREFS-*` | Platform-only stage template body (`any`); global settings editable by tenant HR Managers (proposed BD-48); no exhaustive automated check for new `Partial<>` bodies | BD-48; a CI check for untyped bodies (maintenance) | No |
| SEC-22 | CLOSED_IN_CODE | Strict dates in attendance; progress status validation | `ATT-INVALID-DATE-01`, `ATT-BULKAPPLY-INVALID-*`, `WF-PROGRESS-STATUS-INVALID-01` | — | Deployment | No |
| SEC-23 | CLOSED_IN_CODE | Boot-time secret validation; CSPRNG 2FA | `AUTH-JWT-*`, `AUTH-CFG-*` | Production values unverified | **BD-02** | **Yes** (until BD-02 confirms) |
| **SEC-24** | **PARTIALLY_REMEDIATED** | Permanent delete only of soft-deleted documents, locked; restore/purge race verified | `RB-HARD-LIVE-01`, `DOCC-RACE-RESTORE-PURGE-01` | No storage purge of the object; contract references not nulled; no retention policy | Retention decision; purge job design (BD-09 family) | No (documented) |
| SEC-25 | CLOSED_IN_CODE | Typed preference allowlist | `NOTIF-PREFS-MASS-01`, `NOTIF-PREFS-VALIDATION-01` | — | Deployment | No |
| **SEC-26** | **OPEN (informational)** | — | not testable | (a) public job-type counts unauthenticated (intended for the public job board; confirm); (b) root `.env` has public `VITE_*` values only; (c) historical docs / seeds contain **localhost development** passwords for synthetic accounts; (d) the document-type permission matrix is stored but not enforced | Rotate nothing (no production secret found); remove dev passwords from docs in a maintenance item; decide (a) and (d) | No |
| SEC-27 | CLOSED_IN_CODE | Verified refresh, HMAC digest, atomic rotation | `AUTH-REFRESH-*` | — | Deployment (existing refresh tokens are invalidated, `18`) | No |
| SEC-28 | CLOSED_IN_CODE | Workflow mutation policy | 7 former XFAILs | — | Deployment | No |
| SEC-29 | CLOSED_IN_CODE | Recipient-only read / unread / bulk | `NOTIF-READ-CROSS-01`, `NOTIF-UNREAD-CROSS-01`, `NOTIF-OWN-MANAGE-01` | — | Deployment | No |
| SEC-30 | CLOSED_IN_CODE | `auditTenantPredicate` on list, stats, detail, export, retention preview | `LOG-LIST-CROSS-01`, `LOG-STATS-CROSS-01`, `LOG-DETAIL-CROSS-01`, `LOG-EXPORT-CROSS-01`, `LOG-FILTER-WIDEN-01`, `LOG-NULL-TENANT-01`, `LOG-PLATFORM-01` | NULL-stamped audit rows visible to platform only | BD-09 (whether to attribute) | No |
| SEC-31 | CLOSED_IN_CODE | Contract list requires employee access | `DOC-CONTRACT-LIST-CROSS-01` | — | Deployment | No |
| SEC-32 | CLOSED_IN_CODE | Alert update within the caller's alert scope | `COMP-ALERT-UPDATE-CROSS-01` | — | Deployment | No |
| SEC-33 | CLOSED_IN_CODE | One transition gate; atomic approvals (REV-042) | `WF-APPROVAL-BYPASS-COMPLETE-01`, `WF-PROGRESS-SKIP-GATE-01`, `REV042-*` | Stage rules (BD-31) | BD-31 | No |
| SEC-34 | CLOSED_IN_CODE | Approvers checked at configuration and counted only as current members | `WF-APPROVER-CONFIG-FOREIGN-01`, `WF-APPROVE-XTENANT-*` | Legacy foreign approver lists fail closed until corrected (data) | BD-09 family | No |
| **SEC-35** (new, Phase 2) | **OPEN** | — (attendance lock routes pass no caller; locks stored without a tenant when the pilot is off) | Runtime probe in the production-mode fixture, not committed (`40` §8) | Tenant stamping and caller scoping of lock / list / unlock; `lockedBy` disclosed across tenants | BD-41; B4 index migration (separate approval) | **Yes** |

Totals (35, after Phase 2): CLOSED_IN_CODE 26; OPEN 3 with SEC-35 (below). Totals (34) after Phase 1.3: CLOSED_IN_CODE 26; PARTIALLY_REMEDIATED 6 (SEC-03, 07, 13, 16, 21, 24); OPEN 2 (SEC-17, SEC-26). SEC-01's dependency on BD-45 is counted under SEC-03. No item is BLOCKED in code; the release blockers are decisions and operations (§2). Phase 1.3 moved SEC-06, 08, 10, 22, 25, 29 and 30 to CLOSED_IN_CODE (they were OPEN or PARTIALLY_REMEDIATED after Phase 1.2, `04`).

### 1.1 Focus items (Section 4 of the authorization)

- **SEC-03** — the systemic pilot dependence is gone from every module in the authorised scope; the residue (finance, fleet, job ads) is correct for every session that has a tenant. The remaining risk is a session **without** a tenant (BD-45). Release blocker until BD-45 is decided and finance / fleet get HTTP isolation tests.
- **SEC-07** — partially remediated for the same residue; no known unscoped content read in the tested modules.
- **SEC-13** — the code no longer creates drift and fails closed on drifted rows; production data is unknown. BD-09 dry run is the next step.
- **SEC-16** — the code side is complete (BD-46, BD-47, REV-040); the production side needs the §3 checklist.
- **SEC-17** — unchanged by design (BD-07 pending).
- **SEC-21** — all confirmed cases fixed; a structural guard (CI check) is a maintenance proposal.
- **SEC-24** — storage purge and retention are open.
- **SEC-26** — informational; no production secret in tracked files.

## 2. Release blockers (summary)

1. **BD-02** — production configuration values confirmed (`NODE_ENV`, JWT secrets set, pilot flags, storage driver, capability secret, `trust proxy`).
2. **BD-09** — dry run of NULL-stamped / drifted rows (documents, assignments, audit rows) on a production copy; approved correction plan (SEC-13, SEC-08 visibility).
3. **BD-45** — tenant-less sessions (SEC-03 residue).
4. **SEC-16** — the §3 operational checklist, separately authorised.
5. **BD-07** — decision on permission revocation semantics (SEC-17).
6. **Dependencies** — `11` §6: request-exposed packages (`multer`, `path-to-regexp`, `body-parser` via `@nestjs/platform-express`) need a separately approved framework upgrade (BD-14).
7. **Deployment runbooks** — `18` (auth), `26` (storage); refresh tokens issued before the release become invalid (`18`).
8. **SEC-35** (new in Phase 2) — attendance payroll locks are not tenant-scoped (`40` §8); needs BD-41 and a migration for the full fix; a migration-free mitigation is recommended first.

## 3. SEC-16 operator checklist (not executed — separately authorised operation)

Run by an operator with provider access, in this order. Every step has a stop condition; nothing here may run against production without the separate authorisation named in `24` §5 / `26`.

| # | Step | Pass condition | Stop if |
|---|---|---|---|
| 1 | **Isolated bucket test**: create a disposable bucket at the production provider, deploy the branch build to a staging host pointing at it, upload one synthetic document of each class | Confidential objects are created `private`; public assets (logos) `public-read` | Any confidential object is public |
| 2 | **Anonymous denial**: request each synthetic confidential object URL without credentials (direct bucket URL and CDN URL) | 403 / 404 from bucket and CDN | Any 200 |
| 3 | **Inventory** (read-only) of the production bucket with the inventory tool (`24` §3): count objects per class and ACL | Inventory complete; counts reconcile with `documents`, photos and attachments rows | Unclassifiable keys above the agreed threshold |
| 4 | **ACL conversion** of historical confidential objects to `private`, in batches, with the rollback list written first (`26` §5) | Every converted object anonymously denied (sample + full re-inventory) | Error rate above threshold; any application read failure |
| 5 | **CDN invalidation** of every converted key (and of any cached listing) | Cached copies gone (anonymous request through the CDN fails) | Invalidation incomplete |
| 6 | **Authorised retrieval**: as a tenant user, open documents, images and attachments through the application | Streams succeed with `Cache-Control: no-store`; no locator in any response | Any failure or any locator returned |
| 7 | **Backup compatibility**: run the existing backup and one restore of a sample into an isolated environment | Backup reads private objects with its own credentials; restore keeps ACLs private (REV-033) | Restore re-exposes an object |

BD-02 and BD-09 remain pending and are not decided by this checklist.

## 4. Decisions documented, not approved

| Decision | Question | Recommendation (for the product owner) | Status |
|---|---|---|---|
| BD-44 | Production rate limiting: is the API behind a proxy whose client address must be trusted (`trust proxy`), and should the throttler use a shared store? | Confirm the platform topology first (BD-02); only then enable `trust proxy` for the known proxy hop and move the throttler to a shared store; re-check `proxy-addr` exposure (`11`) at that point | **Pending** |
| BD-45 | Users whose agency has no tenant still receive a session without a tenant. Refuse such sessions, or assign the agencies first? | Run the read-only count; assign remaining agencies (data change, separately approved), then refuse tenant-less non-platform sessions | **Pending** |
| BD-48 (new) | Global job types, document types and notification rules are editable by tenant HR Managers | Make global configuration platform-only (OPERATOR) and offer tenant overrides as a functional item; until then document the risk | **Proposed** (added to `08`) |

## 5. Maintenance proposals (not part of Phase 1.3)

- A CI static check that refuses new `@Body()` parameters typed `Partial<…>`, `any` or inline objects (SEC-21 structural guard).
- HTTP isolation tests for finance, vehicles, workshops, maintenance and job ads (SEC-03 / SEC-07 residue).
- Remove localhost development passwords from historical docs and seed comments (SEC-26 c).
- The dependency maintenance item of `11` §6 (BD-14).
- Update the attendance and audit-log legacy DB harnesses to the Phase 1.3 semantics (caller / session scope), and repair the pre-existing notification and audit-log-tenancy harness fixtures (`35` §4.3). Their divergences are intentional, not regressions; the HTTP suite covers the behaviour.

## 7. Phase 2 update (`38` – `41`)

Phase 2 (functional development) did not reopen the security programme; its security scope was REV-045 – REV-049 (`40`). Effect on this gate:

- **Suite**: 494 declared, 483 PASS, 11 OBSERVED, **0 XFAIL**, 0 FAIL, 0 XPASS (`39` §1). The header row above is the Phase 1.3 figure.
- **New release blocker SEC-35** (§1 register, §2 item 8). Not fixed in Phase 2: Package E was bounded, and the full fix needs BD-41 and a migration.
- **SEC-03 / SEC-07**: the finance, vehicles, workshops, maintenance and job-ads residue now has production-mode HTTP isolation tests; five real defects were fixed (REV-047). Status stays PARTIALLY_REMEDIATED because BD-45 is pending; tenantless non-platform sessions are now refused in those modules rather than given every tenant's rows.
- **SEC-08**: conflicting stored-tenant / ownership rows are excluded from reports (REV-045).
- **SEC-06**: notification subjects that cannot be resolved notify nobody (REV-046).
- **SEC-21**: the structural guard of §5 exists (REV-048, run in the suite); three unsafe bodies fixed, including the public applicant form. 47 reviewed allowlisted bodies remain; status stays PARTIALLY_REMEDIATED.
- **§5 maintenance proposals**: guard — done; HTTP isolation tests — done; legacy harnesses — done (all 22 pass, `40` §7); SEC-26 c and the dependency item (BD-14, REV-049) — open.
- **Release blockers otherwise unchanged**: BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48, SEC-16 (operator checklist), real provider-bucket verification and final operational validation remain pending and are not approved by the Phase 2 authorization.

## 8. Phase 3 update (`42` – `47`)

Phase 3 implemented the SEC-35 remediation under the partial approval BD-41-A (`46` §5). Effect on this gate:

- **Suite:** 556 declared / 556 executed: 543 PASS, 13 OBSERVED (11 pre-existing + 2 Phase 3 records), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR (`43` §1). The header row above is still the Phase 1.3 figure.
- **SEC-35 — code fixed, release blocker stays.**
  - Lock, unlock, list and enforcement now carry the caller and refuse cross-tenant operations.
  - Lock checks fail closed (503 `ATTENDANCE.LOCK_STATE_UNAVAILABLE`).
  - Locks are serialised against attendance writes with transaction-scoped advisory locks.
  - The locker identity is no longer shown across tenants.
  - The boot-time DDL that recreated `UNIQUE (year, month)` is removed.
  - The uniqueness migration `saas_sec35_attendance_lock_isolation` was validated on disposable local databases only (62/62, `47` §5).
  - **Still pending:** the production preflight, migration and verification (not authorized), and the historical NULL-tenant / global semantics (BD-41 remainder, BD-09).
  - Details are in `44`; the runbook is in `47`.
- **Notifications (REV-053):** the document digest now uses the shared tenant audience: membership, per-tenant `documents:read` and owner-tenant consistency. It no longer reads every document for every recipient (`42` §5).
- **Documents:**
  - Archive and restore are audited, and a restore that would create two active documents in one renewal chain is refused.
  - No path destroys storage objects (`46` §6.3). SEC-24 (retention, storage purge) stays PARTIALLY_REMEDIATED.
- **Dashboard:** document figures now need per-tenant document-read authority. `reports:read` alone no longer yields them (`45` §3).
- **Schema:** the SEC-35 migration is the only schema change. No dependency, manifest or lockfile change.
- **Release blockers unchanged otherwise:**
  - BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48
  - SEC-16 historical migration (§3 checklist) and real provider-bucket verification
  - the SEC-35 operational migration and its production verification
  - final operational validation

Zero XFAIL is not sufficient evidence of production readiness.

## 9. Phase 4 update (`48` – `53`)

Phase 4 implemented the ten decisions of 2026-12-05 (`53`). Effect on this gate:

- **Suite:** 595 declared / 595 executed: **589 PASS**, 6 OBSERVED (pending decisions BD-07, BD-08, BD-09 ×3, BD-42), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR (`49` §1). The header row above is still the Phase 1.3 figure.
- **Negative controls:** 10 / 10 deliberate gate removals were detected by the suite, and the restored build is green (`49` §4).
- **Closed in code and verified:**
  - REV-054 (atomic conversion, no invented data);
  - REV-055 / REV-056 (one fail-closed payroll-lock policy, atomic lock audit);
  - REV-058 (atomic contract end; contract document never overwritten);
  - private-note visibility (BD-30 / BD-32);
  - forward-transition gates (BD-31);
  - global-template isolation (BD-06).
- **SEC-35:** code fixed under BD-41-A **and** BD-41-B. **It is still a release blocker** until its production migration is authorized, applied and verified.
- **New operational release blockers** (Phase 4 code depends on them):
  - the production migrations `saas_tw006_contract_termination_document`, `saas_bd32_unified_profile_notes` and `saas_tw005_document_procurement`. Each must be preceded by its read-only preflight, which is **mandatory**: the migrations alone do not detect conflicts X3, X6 and X7 (`52` §3);
  - the BD-32 historical stage-notes backfill. It is not required for correctness, because the union view reads unmigrated notes, but it is required to retire the legacy store.
  - None of these is authorized.
- **Deferred to Phase 5:** REV-059 (digest scan limit of 5,000 documents, pagination, per-event e-mail preferences, recipient authorization immediately before delivery, deduplication, scheduled behaviour).
- **Schema:** exactly the three authorized changes. No dependency, manifest or lockfile change.
- **Pre-existing:** the fresh migration chain still fails at `profile_notes` (MIG-01). It is recorded, not repaired.
- **Release blockers otherwise unchanged:**
  - BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48;
  - SEC-16 historical migration and real provider-bucket verification;
  - the SEC-35 operational migration and its production verification;
  - final operational validation.

Zero XFAIL is not sufficient evidence of production readiness.

## 10. Phase 5 update (`54` – `59`)

Phase 5 implemented the eight decisions of 2026-12-05 (`58`). Effect on this gate:

- **Suite:** 635 declared / 635 executed: **629 PASS**, 6 OBSERVED (pending decisions, unchanged), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR (`55` §1).
- **Negative controls:** 17 of 18 caught with assertion evidence (NC-08 – NC-15: 8 / 8; NC-01 – NC-07B: 9 / 10); NC-07 not caught by a test (refused by the database constraint, reported separately); restored builds green (`55` §3).
- **Browser:** 14 / 14 (`55` §4).
- **Closed in code and verified:**
  - REV-059 (digest without a scan ceiling; per-event preferences fail closed; recipient revalidation before delivery; durable dedup);
  - REV-060 – REV-063 (conversion under lock, note ownership, stage-note conflicts, required documents fail closed);
  - REV-064 (safe BD-32 recovery: refuses whenever privacy or provenance data would be lost) and REV-065 (guarded local migration executor);
  - A9 (negative-control verdicts need assertion evidence; runner self-tests);
  - **SEC-21 / BD-48:** global document types, job categories, notification rules and reminder intervals are PlatformAdmin-only (`P5-BD48-GLOBAL-CONFIG-01`, NC-14). BD-48 leaves the list of pending **decisions**; production configuration ownership stays an operational item.
- **New operational release blockers:** the production migrations `saas_tw023_document_notification_mute`, `saas_tw022_expiry_reminder_intervals` and `saas_tw021_notification_delivery_controls` (preflight, then apply with the guarded executor outside start-up; `57` §7). None is authorized.
- **Delivery:** at-least-once from the outbox; exactly-once delivery by the provider is not claimed (`56` §7).
- **Schema:** exactly the three authorized notification migrations. No dependency, manifest or lockfile change.
- **Pre-existing:** the fresh migration chain still fails at `profile_notes` (MIG-01), not repaired. The boot DDL for the outbox is unchanged and creates no Phase 5 object.
- **Found, not fixed** (pre-existing, outside the scope): `apiFetch` drops error codes, so API errors are shown in the server's English (`55` §4 F-1).
- **Release blockers:**
  - BD-02, BD-07, BD-09, BD-14, BD-44, BD-45; production configuration ownership (BD-48, operational part);
  - the SEC-16 historical migration and real provider-bucket verification;
  - the SEC-35 / BD-41-B, TW-006, BD-32, TW-005, TW-023, TW-022 and TW-021 production migrations, and the BD-32 historical backfill;
  - final operational validation.

Zero XFAIL is not sufficient evidence of production readiness.

## 11. Phase 6 update (`60` – `67`)

Phase 6 implemented the eleven decisions of 2026-12-05 (`66`) and the Phase 5 review corrections REV-066 – REV-071, R-3, R-4 and F-1. Effect on this gate:

- **Suite:** 703 declared / 703 executed: **698 PASS**, 5 OBSERVED (BD-07, BD-08, BD-09 ×3: decisions pending, unchanged), **0 XFAIL**, 0 FAIL, 0 XPASS, 0 SETUP_ERROR, 0 INFRA_ERROR (`61` §1). One OBSERVED probe (`BD42-ATT-BULK-UPSERT`) was converted into three behavioural tests because BD-42 was approved.
- **Negative controls:** 32 of 33 caught with assertion evidence in one run of NC-01 – NC-30 on the final build; NC-07 not caught by a test (refused by the database constraint, reported separately); restored build green, 131 / 131 (`61` §3). NC-11, NC-13 and NC-15 were re-anchored or redesigned for the Phase 6 code (disclosed).
- **Browser:** 17 / 17 (`61` §4).
- **Closed in code and verified:**
  - REV-066 (per-event digest preferences; `UNKNOWN` neither delivers nor is consumed, and is retried at delivery), REV-067 (no repeated or retrospective reminders; Send All restricted), REV-068 (durable digest runs, Monday eligibility), REV-069 (bounded processing, persisted cursors), REV-070 (one ownership and eligibility rule, revalidated before delivery), REV-071 (platform authority re-read with its level inside the transaction);
  - R-3 (subject ledger for contract and workflow-deadline reminders), R-4 (claim, lease, token-conditional settlement, per-message outcomes);
  - F-1 (API errors shown in the user's language from stable codes; internal and framework texts never shown);
  - the attendance bulk upsert DTO (BD-42) and the payroll locks on every financial mutation of an employee (BD-41-C, partial approval of BD-41).
- **Defects found and fixed by the gates** (disclosed in `61` §10): reminder history on a lost concurrent scan (`085b47a`); static-gate regressions (`8d49542`, `b69695f`); an unreadable preference cancelling non-digest e-mail (`24affb2`) and its follow-on regression on malformed matrices (`5a05873`); the framework's English "Forbidden resource" shown to users (`d627034`).
- **Schema:** exactly the five authorized Phase 6 migrations (`65`), validated locally only. No dependency, manifest or lockfile change.
- **Pre-existing, unchanged:** the fresh migration chain still fails at `profile_notes` (MIG-01; repair proposed in `67` §A); the same 8 static checks fail as at baseline; one pre-existing scoped frontend type error.
- **New finding, not fixed:** RR-01 — the DR storage restore (`backend/scripts/dr/spaces-sync.mjs`) re-uploads every object as `public-read` (`67` §7.4). It is a release blocker for SEC-16.
- **Hazard recorded:** L-1 — the container entrypoint runs `prisma migrate deploy` on every start, which would apply all twelve pending migrations without their preflights (`67` §2).
- **Release blockers:**
  - BD-02, BD-07, BD-09, BD-14, BD-44, BD-45; production configuration ownership (BD-48, operational part);
  - the SEC-16 historical migration, real provider-bucket verification and the RR-01 fix;
  - the twelve pending production migrations in the order of `67` §8 (SEC-35 / BD-41-A, TW-006, BD-32, TW-005, TW-023, TW-022, TW-021 and the five Phase 6 ones), with their preflights and outside start-up (L-1), and the BD-32 historical backfill;
  - the `finance:bulk-create` permission synchronization and role assignment, and the document-type reconciliation report on real data;
  - final operational validation (`67` §9 – §10).
- **TW-024 and TW-025** stay **OPERATIONALLY_PENDING** until these gates are demonstrated.

Zero XFAIL is not sufficient evidence of production readiness, and is not a claim that the system is secure as a whole.

## 12. Phase 7A update (`68` – `77`)

Phase 7A (Authorized Engineering Release Readiness, CONDITIONAL GO, engineering only, 2026-12-05) implemented the nine approvals of `77` and the corrections of the independent review (`68`). The detailed gate matrix and the release-blocker register are in `76`; this section summarises them.

- **Closed in code and verified locally:**
  - RR-01: a restore never exposes confidential objects (`70`);
  - L-1: no DDL at start-up; refusal to start on an unready schema (`69` §2.5);
  - L-2 and MIG-01: the release migration tool and the baseline path. Applied migrations and history are untouched (`69`);
  - REV-072 – REV-077 (`71` §3);
  - BD-07, BD-08, BD-45 and P7-FINANCE-PERMISSION (`71` §2);
  - BD-14: no reachable high or critical advisory remains (`71` §1).
- **Quality gate (approval 1.9):**
  - 27 / 27 static checks;
  - 0 type errors in the backend and in the whole frontend;
  - every unvalidated mutation body reviewed and tested;
  - incomplete runs fail;
  - negative controls run on disposable copies;
  - one re-executable gate (`backend/scripts/ci/release-gate.sh`) and its GitHub Actions workflow.
- **Final local results:** full HTTP suite 740 declared, 737 PASS, 3 OBSERVED (BD-09), 0 FAIL / XFAIL / XPASS; negative controls 33 / 33 caught; legacy harnesses 22 / 22; browser 102 / 102; restore drill 10 / 10; migrations PASS (`72` §1). CI: `72` §10
- **New pending decisions** (not converted into approvals, `08`):
  - #42;
  - the default-role grant gaps under BD-07 (252 route × role pairs fail closed, `71` §2.1);
  - bulk-import memberships;
  - residual dependency majors;
  - from the completion review of 2026-12-06: the proposed final RBAC matrix and the own-account policy S-1 (`78`), the D-01 and D-03 proposals (`78` §5 – §6), decisions R-01 – R-11, and the permission-synchronization design D-07 (REV-078, `79`).
- **Engineering items blocking readiness:** `76` G-E-22 (material default-role regressions) and G-E-23 (REV-078).
- **Release blockers:** the operational gates G-O-01 – G-O-17 of `76` §3, among them:
  - BD-02, BD-09, BD-44;
  - production migration history and the release migration;
  - backfills and reconciliations;
  - permission synchronization and grants;
  - SEC-16 conversion;
  - provider and CDN verification;
  - the staging rehearsal (`75`);
  - operational acceptance;
  - the release authorization.
- **TW-024 and TW-025** stay **OPERATIONALLY_PENDING**.

Phase 7A ends at **ENGINEERING_NOT_READY** (`76` §1). The material default-role regressions (D-02, S-1) and REV-078 (D-07) are unresolved and pending decision; nothing is exposed (all fail closed). Even ENGINEERING_READY_FOR_PHASE_7B would not be a production GO. That is not a production GO. Production access, even read-only, requires a separate Phase 7B authorization (`74`).

## 13. Phase 7A-RBAC update (`80` – `86`)

Phase 7A-RBAC (2026-12-06) implemented the seventeen approved decisions of `80`. The status of each is in `86` §2, and the gate matrix is in `76`.

**Closed in code and verified locally:**
- **G-E-23, REV-078 / D-07:** no destructive synchronization remains; P1 – P6; change sets; history (release migration 14) (`82`).
- **G-E-22, D-02 / S-1 / R-01 – R-11:** the final matrix; 252 gaps reconciled; 1 pair PENDING_BLOCKED (`81`).
- **D-01:** membership administration, atomic (`83`).
- **D-03:** atomic creation and import (`83`).
- **REV-079 / REV-081 / B4:** impact inventory, PlatformOnly composed by AND, transaction-time authorization (`85`).
- **REV-080:** proposal only; not activated.

**Security findings of this package, fixed:**
- PlatformOnly OR composition;
- reports source gate on the home role;
- R-09 indirect document path through report sources;
- duplicate fleet-export decorators;
- applicant by-id tenant gap (BD-05);
- deletion-request review-queue tenant leak (BD-05).

Each has a regression test, and the last two also have negative controls (NC-44, NC-43).

**Final local results:** `86` §4. These cover:
- Profile A and Profile B suites;
- negative controls NC-31 – NC-45, 15/15 caught;
- the browser suites, including 7a-rbac on genuine defaults;
- the legacy harnesses;
- migrations, including A7 permission safety;
- the restore drill, 11/11 including C11 authorization state.

**Pending decisions:** `86` §7.3 (§12 of the authorization).

**Release blockers:** the operational gates of `76` §3. They now include the reviewed production change sets (`74` §1A) and release migration 14.

Phase 7A-RBAC outcome: **ENGINEERING_READY_FOR_PHASE_7B** (`86` §1). This is not a production GO. Production access, even read-only, requires a separate Phase 7B authorization (`74`).

## 14. PD-REV082-01 and Phase 7B update (2026-12-07; `87` – `94`)

**PD-REV082-01 (approved, `87`), closed in code and verified locally (`88`):**
- A global permission change that would leave an active company without its last authorized administrator is refused, on the Roles UI (409 `TENANT.LAST_ADMINISTRATOR`, platform-level diagnostic audit) and on change sets (`TENANT_LAST_ADMINISTRATOR`, full rollback, still eligible).
- The decision runs on the final state inside the change's own transaction, under one administration lock shared with every tenant-local path.
- Existing deficiencies are reported, never remediated; no revoked permission is re-granted.
- An additional removal path found in the review, SUPER agency reassignment between companies, is now locked and checked.

**Security properties verified:**
- an unauthorized caller learns nothing about other companies (`P7AR-PD082-UNAUTHORIZED-01`; the refusal carries no company identifier);
- an actor revoked before the mutation boundary is refused (`P7AR-PD082-REVOKED-ACTOR-01`);
- an audit failure rolls the change back (`P7AR-PD082-AUDIT-ROLLBACK-01`, A7-17);
- membership overrides stay inactive (REV-080).

**Negative controls:** NC-48 (Roles UI invariant), NC-49 (change-set invariant), NC-50 (coordination) are new; NC-31 – NC-47 are preserved (`94` §2.2).

**Gate of record:** `5864a0a`, every step PASS (`94` §2.1).

**Phase 7B:** BLOCKED. No read-only access mechanism was provided, so no production security configuration (BD-02, BD-44, storage ACLs, bucket policy, CDN, database role capabilities) was observed (`89`, `93`). The operational security gates are unchanged.

Outcome: **ENGINEERING_READY_FOR_PHASE_7B** (Package A) and **PHASE_7B_BLOCKED** (Package B). Not a production GO.
