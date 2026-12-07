# 75 — Phase 7C: Isolated Staging Rehearsal Proposal

> **2026-12-07:** the restore and migration rehearsal of §5 (RB-1 – RB-6) is superseded by `95` §8: an isolated droplet with a local copy. Full staging (R1 – R17) is not required for the release (`95` §8).

**Status:** PROPOSAL ONLY. Nothing was provisioned, deployed or connected. Phase 7C needs its own authorization, and it runs only after the Phase 7B read-only assessment (`74`) has reported.
**Using production-derived data** in any form (copies, dumps, sanitized extracts) needs a separate authorization and an approved handling process. Without that authorization, staging uses synthetic data only.

## 1. Environment

| Requirement | Proposal | Pass condition |
|---|---|---|
| Separate infrastructure | Its own project, account or namespace; no network route to production (deny by default, egress allow-list) | A connection attempt from staging to every production endpoint fails (scripted probe list from `74` items 1, 20, 21) |
| Separate credentials | Newly generated JWT, refresh-digest, `FINANCE_PREVIEW_SECRET` and storage keys; no production secret reused | Fingerprints differ from production (fingerprints compared, never values); the secret store holds only staging keys |
| Isolated database | Its own PostgreSQL of the version found in `74` item 2; the application role without DDL rights; a separate migration role | `rolsuper = false`, no `CREATE` on the schema for the application role; `release-migrate verify` = READY |
| Isolated object storage | Its own bucket at the same provider and with the same bucket-policy model as production; its own CDN distribution if production has one | Bucket policy blocks public listing; only approved public classes are `public-read` (`private-storage-check` invariants, replayed against the real provider) |
| Data | Synthetic by default (`seed`, `seed:dummy`, the security fixture generators). Production-derived data only with the separate authorization. Since Phase 7A-RBAC, the upgrade fixtures must include **customized role grants and revoked permissions** (R16): synthetic ones shaped by the `74` §1A findings (counts and patterns, never names), or a separately authorized sanitized extract | No real personal data or confidential document in staging unless that authorization names it |
| E-mail | Captured transport (SMTP sink, e.g. a MailHog-type capture). The application's mail driver points only at the sink. | Zero messages leave the sink (sink count = application send count; outbound SMTP blocked) |
| Integrations | Every production integration disabled or pointed at a stub (payment, external APIs, webhooks) | Egress log shows no call to a non-allow-listed host |

## 2. Rehearsal programme

Each step lists its tool (already on the branch unless marked new) and an objective pass condition. A step that does not meet its condition stops the rehearsal and is reported; it is not retried with weaker settings.

| # | Step | Tool | Pass condition |
|---|---|---|---|
| R1 | Full migration rehearsal: fresh install | `release-migrate install` | Exit 0; `verify` READY; catalog equal to `expected-schema.json` (the hash recorded in `69` for the 14-migration manifest, Phase 7A-RBAC); P1 fresh install yields exactly the final matrix (`81` §2, 263 grants) |
| R2 | Full migration rehearsal: upgrade from the production-shaped base | `release-migrate upgrade` on a database that has the production migration history found in `74` items 4–6 (synthetic data, production-shaped history) | Exit 0; every manifest checksum checked; `verify` READY; or a documented refusal that names the history defect (then a separate repair authorization) |
| R3 | Schema reconciliation | catalog diff (`scripts/release/lib/catalog.mjs`) | Zero differences against the expected catalog |
| R4 | Data reconciliation | row counts and the Phase 1.2 / 1.3 / 4 / 6 read-only reports before and after upgrade | Counts preserved; no orphan introduced; every reconciliation report equal to or better than before |
| R5 | Start-up safety | start the image against R1 and against a deliberately older schema | Starts on R1; refuses on the older schema with the readiness code, without executing DDL (statement log) |
| R6 | Authentication | security suite auth groups against the staging URL (read the suite's base-URL setting) | All pass; BD-02 configuration assertions of `74` item 8 hold in staging |
| R7 | Tenant isolation | security suite tenant groups + legacy harnesses (22) | All pass; zero cross-tenant read or write |
| R8 | Private storage at the real provider | `private-storage-check`, the DR drill checks C3–C8 replayed against the staging bucket and CDN | Anonymous GET of every confidential class: denied at the bucket **and** through the CDN; approved logos 200 |
| R9 | Financial concurrency | the Phase 6/7A finance concurrency tests run with 2+ application instances | No double write; locks hold across instances; every refusal carries its code; `numeric(10,2)` totals exact |
| R10 | Multi-instance notification processing | run 2–3 instances with the scheduler; inject delivery failures | Each due notification delivered exactly once (dedup keys); retries bounded; failed deliveries recover after the fault is removed; captured mail only |
| R11 | Complete backup and restore | `backup.sh` → `restore.sh` → `spaces-sync` into a new database and bucket | `70` C1–C11 at the real provider (C11: customized grants, revocations, D-07 history and memberships preserved through restore and start-up); recoverability report COMPLETE |
| R12 | Disaster-recovery rehearsal | the runbook end to end, timed, by an operator who did not write it | RTO / RPO measured and within the targets the business sets (targets to be supplied; none are assumed) |
| R13 | Performance and resources | load profile from production metrics (counts only, from `74`) | p95 latency and error rate within the agreed thresholds; no memory growth over a 2-hour soak; the database connection pool never exhausted |
| R14 | User acceptance testing | browser acceptance suites (Phase 3–7A) plus named business users on synthetic data, in all six languages and RTL | All suites pass; UAT sign-off by the business owner, per language |
| R15 | Recovery and roll-forward | rehearse a failed upgrade (injected fault mid-upgrade) | The advisory lock and transaction leave the database at the previous verified state or the new verified state, never between; roll-forward with the fixed release succeeds; no down migration is used (`69` §4) |
| R16 | Customized-authorization upgrade (Phase 7A-RBAC, §13) | `release-migrate upgrade` on an upgrade fixture whose role grants are **customized**: synthetic, or a separately authorized sanitized extract. The fixture carries: custom grants (including explicit-only `finance:bulk-create` / `attendance:lock`), revoked default grants, grants of unknown origin (no history), custom non-catalog roles, agency and membership overrides, tenantless accounts, and tenants with 0, 1 and 2 active administrators. Then the new image starts; then the P4 report (`db:sync-permissions`), the impact inventory and the D-07 permission-safety tests (`scripts/permissions/tests/permission-safety.test.mjs`, A7) run | Grant fingerprints of every role identical before upgrade, after migration and after start-up (no grant, revoke, reset or re-grant by migration, start-up or registration); new definitions registered and held by nobody; `membership_permission_overrides` still inactive; the P4 report classifies every difference (recorded vs unknown) and proposes `NONE_AUTOMATIC`; every function the new release refuses until a change set (`74` item 36) fails closed with its code |
| R17 | Change-set rehearsal | `permission-admin.mjs draft` / `apply` against the R16 staging copy **only if** the 7C authorization names the change set, its approval reference and the staging database; the tool's local-only guards stay as they are (a staging run needs its own, separately approved invocation path — none exists today) | Applied exactly as reviewed (checksum, fingerprint, expected previous states); one history row per entry; a stale or replayed set refused; nothing else changed. If no invocation path is authorized, R17 is reported NOT RUN, not simulated |

## 3. Exit criteria

Phase 7C passes only if every step R1–R16 meets its condition (R17 only where authorized), with the evidence archived (sanitized) and the open operational blockers of `76` updated. A pass is an input to the explicit release authorization; it is not that authorization.

## 4. What this proposal does not authorize

It does not authorize provisioning, deployment, production data, production access, grants, backfills, ACL or CDN changes on production, or a release. Each of these needs its own explicit authorization.

## 5. Separate proposal: isolated backup restore and migration rehearsal (2026-12-07)

The P7B-READ-ONLY approval (`87` §2) excludes backup restoration and migration testing on a restored copy. They are proposed here for a **separate** authorization; nothing below is authorized or executed.

| Step | Content | Pass condition |
|---|---|---|
| RB-1 | Restore the newest production backup into an isolated database (own project / namespace, no route to production, access limited to the named operator), through the RR-01 secure restore (`70`) | restore completes; storage ACLs not touched; no outbound e-mail; the copy is named and its location recorded |
| RB-2 | `74` items 3 – 7, 23 – 35 against the copy (read-only first) | sanitized results; the P4 report fingerprint per role |
| RB-3 | `release-migrate verify`, then `upgrade` on the copy (the 14 release migrations, `90` §2) | READY before; every migration applied with the manifest checksum; post-upgrade catalog = `expected-schema.json` |
| RB-4 | Start the release against the copy with outbound mail and storage writes disabled; P4 report and impact inventory again (`74` item 36) | grant fingerprints unchanged by the upgrade; every fail-closed pair listed (`91` §2) |
| RB-5 | Draft (not apply) the template change sets of `91` §5 against the copy | drafts bound to the copy's fingerprints, for review |
| RB-6 | Destroy the copy and its credentials; evidence sanitized | destruction recorded |

Production-derived data handling, retention of the copy and who may see it need the separate data-handling approval named in this document's header.
