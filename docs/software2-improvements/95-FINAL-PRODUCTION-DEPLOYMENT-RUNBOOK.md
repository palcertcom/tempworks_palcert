# 95 — Final Production Deployment Runbook (preparation only)

> **2026-12-16 — BINDING ADDITIVE-ONLY DATABASE POLICY (`101`).** The product owner decided that the existing production database is authoritative (DB-01 … DB-07).
> - **R1 reconciliation (`99`) is NOT APPROVED. A-1 … A-13 are NOT APPROVED** as a migration package.
> - **Do not run** any R1 step (`reconcile-production-schema.mjs plan|apply|validate-exceptions`). Do not run `release-migrate upgrade` with the 14 pending migrations against production or a restored production copy.
> - The additive-only release path **AO-1** replaces R1. Analysis and design: `102` / `102A` (phase AO-1A, for review). Implementation phases are not yet authorized.
> - Every R1, reconciliation, NOT VALID-exception or 14-migration step below is **historical, kept for traceability only: NOT APPROVED – DO NOT RUN**.

**Date:** 2026-12-07. **Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged).
**Authority:** deployment **preparation only**. The P7B-READ-ONLY authorization stays valid within its original boundaries. Every other pending decision stays pending.
**Nothing in this document has been executed against production.** No setting, credential, grant, migration, backup, restore, storage ACL or CDN was touched. No production credential reached this repository, this session or CI.

> **2026-12-07 update:** the product owner chose to proceed without a droplet, a copy cluster, a separate restore rehearsal or an extra documents backup. The executable phone procedure is **`96`**. It keeps strategy B and every safeguard here, and replaces only the Gate B infrastructure of §8.

This is the **single consolidated runbook** for the production release. It reuses, and does not compete with:

| Doc | Used for | Status after this doc |
|---|---|---|
| `69` | release-migration tool, L-1 readiness, migration checksums, recovery rules | authoritative for the tool's behaviour |
| `70`, `scripts/dr/README.md`, `docs/DISASTER_RECOVERY_RUNBOOK.md` | backup / restore packages, RR-01 ACLs, drill | authoritative for the DR toolkit |
| `74`, `89`, toolkit `backend/scripts/operations/phase7b-readonly/` | the 36 read-only checklist items | its procedures are run **on the restored copy** (§8) |
| `75` | staging / restore-rehearsal proposal | §5 (RB-1 – RB-6) is **superseded by §8** here |
| `76` | go / no-go matrix | the gate statuses stay there. §13 here is the release classification |
| `82`, `91` | safe permission tool, CS-T1 – CS-T5 templates | authoritative for change sets. §10 here is the cutover order |
| `18`, `26` | authentication and private-storage deployment notes | their rules on rollback targets and deployment order apply unchanged |
| `90`, `92`, `93`, `94` | reconciliation, historical data, configuration, Phase 7B report | evidence inputs |

**Markers used below:**
- **[VERIFIED]**: established in the repository or by local or CI evidence.
- **[PO-EVIDENCE]**: observed by the product owner in the DigitalOcean panel or logs (2026-12-07). Treated as verified operational evidence.
- **[UNVERIFIED]**: not established.
- **[PREPARED — NOT AUTHORIZED]**: a command or step written out for a future authorized phase. Running it now is outside the authorization.

---

**Revision 2 (2026-12-07): independent review of the runbook.** Strategy B (parallel database, `tempworks_r1`) is provisionally accepted, subject to the rehearsal and explicit operational authorization. Ten targeted corrections were made, documentation only. CI on `d928ec6` was green and is reused; no engineering work was repeated.

| # | Correction | Where |
|---|---|---|
| 1 | `defaultdb` is preserved without modification and is never deleted automatically | §3, §5 PD-95-7, §12 |
| 2 | A recoverable backup of documents and uploads (or a verified equivalent) is required before cutover | §7, §12 S-04 / S-10, §13 |
| 3 | Strict TLS and the CA configuration are rehearsed and enabled before users are admitted. Any insecure exception needs explicit approval. | §8 R-T, §11 rows 2 – 3, 16, §12 |
| 4 | No user write, background job, notification or storage mutation can happen before the final GO. GO is decided **before** the production backend starts. | §12 |
| 5 | No claim of lossless rollback after GO. Roll-forward is preferred. | §12.3 |
| 6 | Companies without authorized administrators are reported and need an explicit decision before cutover | §5 PD-95-4, §10 |
| 7 | Approval of the logical entries is separated from the target-specific checksum of the change set drafted on the frozen state | §10 |
| 8 | Rehearsal authorization (Gate B) does not include the live database's Trusted Sources. That change is a separate line of Gate C. | §4, §11 row 22 |
| 9 | Every local-only safeguard is preserved; no tool production mode is proposed | §3, §9.6 |
| 10 | The rehearsal host is operable from a mobile browser console, with no credential in chat | §8.1 |

---

## 1. Release identity

| Fact | Value | Marker |
|---|---|---|
| Release candidate (code) | **`ff368fc3991983db1a12d9faf2803ce1fb677dd3`** (2026-12-16, `100` §13.8: the X-12 self-test passes `PGPASSWORD` to pg_dump / pg_restore / psql when the server URL has no password; release-test tooling only, no application, migration, schema or exception-list change). Before it: **`8a130bc51a9e313abdc603863d455528ae0f158b`** (2026-12-13, `100`: the approved historical-orphan handling F-1 … F-11, changed files in `100` §13.7). It adds to `b73df95` six scoped `NOT VALID` exceptions in R1 (exception list `backend/prisma/release/fk-validation-exceptions.json`, sha256 `4cfefe37…c865c3b`; spec sha256 `25fe3779…8181d2`), readiness `OK_PENDING_VALIDATION` with `--expect-pending-validation=6`, and migration-free application changes (`100` §13). No migration, expected catalog or Prisma schema changed. The F-7 destructive-operations freeze ships **inactive**. **Previous candidate** `b73df95a30ca579df47f218d8dd901dcfe1adaee` (`99`; revision 2 of R1, `99` §6.1: the read-only plan handles NULL in enum label counts, and every data check has a unique id). Compared with the previous candidate `81878e7` (`98`), its non-docs changes are **release tooling only**: the guarded production schema reconciliation R1 (spec `backend/prisma/release/reconciliation/production-r1.json`, tool `backend/scripts/release/reconcile-production-schema.mjs`, self-test) and the PostgreSQL 18 NOT NULL catalog fix in the guarded executor and `lib/catalog.mjs` (`99` §6). Application source, migrations, expected catalogs, manifest, Prisma schema and dependencies are identical to `81878e7`. **R1 runs on the local restored copy before the 14 migrations** (`96` D-2b / C-6b, `99` §8 – §9); its semantic changes need approval (`99` §5, A-1 – A-13). | CANDIDATE (`100` F-1 … F-11 approved and implemented; approval of `99` §5 A-1 – A-13 pending) |
| Deployed backend | `1a0280fc614f187a886001e6b44f0248120d24d4`, last deployed 2026-11-01 | PO-EVIDENCE |
| Relation to the original baseline `63527e88…` | `1a0280f` is the **parent** of the baseline. The single commit between them changes only the frontend (`DatabaseBackup.tsx` and two locale files). `git diff --quiet 1a0280f 63527e88 -- backend` passes, so the backend is identical. | VERIFIED |
| Distance to the RC | `1a0280f..1ea5ed1` = 255 commits. It is an ancestor, with no divergence. | VERIFIED |
| Deployed frontend commit | unknown | UNVERIFIED (check M-02) |
| Engineering evidence on the RC | **On `8a130bc` (`100` §14):** security suite 868 tests in the manifest, Profile A 855 executed (852 PASS, 3 OBSERVED, 0 FAIL) on PostgreSQL 16.15 and 18.3; Profile B 98/98; R1 self-test with X-1 … X-15 70/70 on PostgreSQL 18.3; backup / restore drill 11/11 on 16 and 18.3; application start with six acknowledged pending constraints 4/4. **On earlier candidates:** 840 security tests (837 PASS, 3 OBSERVED); Profile B 98/98; browser 122/122; static 27/27; NC 20/20; permission safety 21/21; legacy 22/22; backup / restore 11/11; private storage 5/5; toolkit 14/14; 0 TypeScript errors; all 26 customer requirements verified locally | VERIFIED. **Not repeated here** |

**Phase 7B toolkit note.** The toolkit's `BASELINE_REVISION` is `63527e88…`, but production runs `1a0280f`. As written:
- item 1 evaluates `1a0280f` as an unknown revision, which is a FINDING;
- item 29(a) degrades to an APPROXIMATION.

Both are explained by the verified backend identity above. The reviewer records that explanation, and **no code change is made**. An optional toolkit change, an equivalent-revisions list, is listed in §13 as OPTIONAL_IMPROVEMENT.

## 2. Production facts and what they change

### 2.1 Confirmed findings (from the product owner's evidence)

| Id | Finding | Consequence for this runbook |
|---|---|---|
| F-95-01 | The database accepts connections from **all sources**: no trusted sources are configured | Restrict it to the backend app and the operator host (§11 row 22), as its own Gate C item (C-2), never as part of the rehearsal. The change must not interrupt the app, administration or backups. |
| F-95-02 | `NODE_ENV=development` | Set `production` in the cutover (§11 row 1) |
| F-95-03 | `NODE_TLS_REJECT_UNAUTHORIZED=0`. The deploy log shows Node's warning. | Strict TLS (`verify-full` with the cluster CA, no global exception) is rehearsed (R-T), pre-checked on the live cluster (S-04) and **enabled before GO and before users are admitted** (S-19, §11 rows 2 – 3, 16). Any temporary insecure exception needs explicit approval (PD-95-10). |
| F-95-04 | The deployed start sequence runs `prisma migrate deploy` (13 local migrations, "No pending migrations"). The deployed code also runs 211 startup SQL statements on every boot (`69` §1, L-1). | **The old image must never start against an upgraded database** (§12.2). Its history and catalogue still need reconciliation (§9). |
| F-95-05 | The only database user shown is `doadmin`. No read-only account exists. The application's database role is not shown: `DATABASE_URL` is encrypted. | The read-only assessment runs on a **restored copy** (§8), so no new production credential is needed for it. Narrowing the app role (P-90-2) is a follow-up. |
| F-95-06 | Two backend instances. The throttler is in memory, and the release code sets no `trust proxy`. | BD-44 FINDING (`93` §3). This is unchanged by the release and pending a decision. |
| F-95-07 | App-level scheduled backups are disabled (`BACKUP_SCHEDULE_CRON` unset) | The pre-release backup is taken explicitly (§7). Scheduling is a follow-up. |
| F-95-08 | "Rollback unavailable" on the App Platform app | Recovery must not depend on the provider's rollback button (§12.3) |
| F-95-09 | A required PostgreSQL patch upgrade is scheduled in the Wednesday 15:00 – 19:00 GMT+2 window. The next Wednesday is 2026-12-09; the date is still to be confirmed (M-07). | The cutover must not overlap it. Plan the cutover after the patch is done. |
| F-95-10 | Database load 2026-12-01 – 12-07: CPU 20 – 42 %, memory 68 – 86 %, disk 7 – 8 % | No resize, PgBouncer or replica now. Watch memory after go-live (§13). |

### 2.2 Facts from the repository that shape the procedure (VERIFIED)

1. **The release image refuses to start on an un-upgraded database.** Before listening, `main.ts` runs a read-only readiness check against `expected-schema.json`. It has no bypass flag. The new `docker-entrypoint.sh` runs no migration. Consequence: the database must be upgraded **before** the backend is deployed.
2. **The release image refuses to start without the four authentication secrets.** These are `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_REFRESH_DIGEST_SECRET` and `FINANCE_PREVIEW_SECRET` (`src/auth/auth-config.ts`). Each must be at least 32 characters long, contain at least 10 distinct characters, not be a placeholder, and differ from the other three. Two of them are not visible at component level (§11 rows 4 – 5).
3. **`release-migrate.mjs` and `permission-admin.mjs` are local-only.** They refuse a non-loopback host, NODE_ENV=production and non-disposable database names, and they have no production mode. They are also **not in the runtime image**, which copies only `scripts/dr` and `scripts/ops`. They run from a checkout of the RC on an operator host.
4. **The DR toolkit is in both images** (`scripts/dr`, PostgreSQL 18 client). `restore.sh` refuses to restore over a non-empty database unless forced, and supports `--create-db --no-owner` for managed providers.
5. **`scripts/ops/tls-check.mjs` and `deploy/app-platform/apply-spec-patch.py` already exist** in both the deployed and the release code. They are reused for the TLS transition and are not rewritten.
6. **Two-instance coordination of background work** is implemented in the release:
   - the outbox email worker claims rows with `SKIP LOCKED` plus a lease;
   - digest runs are deduplicated by a `slotKey` UNIQUE key plus a lease;
   - storage purge and backups use advisory locks.

   All of this is tested with two instances (`62`, `65` P6-DIGEST-INSTANCES-01). **No new coordination is required.**
7. **Connection budget.** The release creates one pool per instance (`PG_POOL_MAX` default 5) plus one short-lived readiness connection at start. Two instances use about 12 connections, plus at most 3 operator sessions, which is within the limit of 22. No change is needed.
8. **No health endpoint exists.** Health is shown by the App Platform deployment state together with the readiness log line `Schema ready: <n> migrations verified, <m> tables checked (read-only).`

## 3. The chosen cutover strategy: parallel-database cutover (provisionally accepted)

| | **B. Parallel-database cutover (accepted, subject to rehearsal)** |
|---|---|
| Where migrations and permission changes run | on a **local loopback copy** of the frozen production dump on the operator host, with `release-migrate.mjs` and `permission-admin.mjs` exactly as they are |
| Tool changes | **none.** Every local-only safeguard stays in force: `--local-only`; refusal of `NODE_ENV=production`; loopback host and loopback server; disposable database names; release SHA equal to HEAD with unmodified files; advisory locks; checksums; the preflight re-check. |
| Production database `defaultdb` | **preserved unmodified from T0.** It is never migrated, never written by the cutover, and **never deleted automatically**. Deleting it at any time needs a separate, explicit decision (PD-95-7). It is written again only if the product owner decides to resume the old service on it (§12.3). |
| New database | `tempworks_r1` on the same cluster, loaded from the upgraded copy |
| Abort before GO | the old app on the untouched `defaultdb`. No restore and no data loss. |
| Downtime | dump + local restore + migrate + dump + load, measured in the rehearsal. Data is under 1 GiB (disk 7 – 8 % of 10 GiB). |
| Rehearsal equals cutover | yes: the cutover repeats the rehearsal on a fresh frozen dump |

**Strategy A (in place)** is **not** part of this plan. It would require a production execution mode in the release tools, which would be a separately authorized tool change, and no such change is proposed.

**Forbidden:**
- an SSH tunnel or port-forward that makes the production database look like loopback;
- `--allow-db` with a production name;
- running any tool with a production URL;
- any local edit of the tools or their guards;
- `prisma db push` / `migrate deploy` / `migrate resolve`;
- `db:sync-permissions` (except the read-only report);
- `prisma db seed`.

## 4. Approval gates (three)

| Gate | What the product owner approves | Executes | Changes production? |
|---|---|---|---|
| **A — Read-only panel checks** | Nothing new: ten read-only phone checks (M-01 – M-10, §6.3) under P7B-READ-ONLY. Answers are recorded as names and yes/no only. | Product owner, on a phone, about 15 minutes | no |
| **B — Isolated production-derived rehearsal** | Each of these is created only for the rehearsal and **destroyed afterwards**: (1) a temporary **rehearsal host** (a DigitalOcean droplet, FRA1, operated from the browser console, §8.1); (2) a read-only **deploy key** on the repository; (3) a temporary **copy cluster** made from the provider's newest backup of tempworks-db, whose trusted sources are limited to the rehearsal host; (4) §8 run on that copy. **Not included:** any change to the live database, its Trusted Sources, the app, the bucket or any production credential. | Operator: the product owner through the phone's browser console, or a delegate with a computer | **no** |
| **C — Production cutover** | Separately itemized:<br>C-1 the window;<br>C-2 the live DB **Trusted Sources** change (§11 row 22);<br>C-3 the storage-backup key and the private backup bucket;<br>C-4 the pre-window secrets and the spec backup;<br>C-5 the freeze, the T0 full backup, the upgrade and the load into `tempworks_r1`;<br>C-6 the approved logical change-set entries and the administrator decisions;<br>C-7 the configuration of §11;<br>C-8 the GO criteria and who decides GO;<br>C-9 making the RC the deployed source, and the backend and frontend deploy;<br>C-10 who may decide recovery after GO. | Operator plus product owner | yes |

Merging PR #1, changing `main`, and every production change happen only under **Gate C**. Later items (§13 POST_DEPLOYMENT_FOLLOW_UP) are each authorized separately afterwards and are not part of these gates.

## 5. Decisions needed (pending, not converted into approvals)

| Id | Decision | Recommendation | Needed by |
|---|---|---|---|
| PD-95-1 | Confirm strategy B after the rehearsal timings | B | Gate C |
| PD-95-2 | Holders of `finance:bulk-create` and `attendance:lock` (CS-T5, `91` §4) | name the roles or users. "None" is valid: the functions then stay refused. | Gate C (C-6) |
| PD-95-3 | Which CS-T1 – CS-T4 templates apply at cutover | all four, as reviewed on the rehearsal copy. CS-T3 removes six Read Only permissions: review the holders first. | Gate C (C-6) |
| PD-95-4 | **Each active company without an authorized administrator**, after the CS-T1 projection on the rehearsal copy (R-6) and again on the frozen copy (S-15). The companies are reported by id and name, with no personal data. | an explicit per-company decision before cutover: (a) a named holder added by an approved change-set entry; (b) a membership assignment by the platform operator after GO; or (c) explicitly accepted as administrator-less for a stated reason. **Silent acceptance is not allowed.** | Gate C. **Cutover does not proceed while any such company is undecided.** |
| PD-95-5 | BD-02 values: `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_*`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | **keep the current effective values** (M-03). The decision itself stays BD-02. | Gate C (C-7) |
| PD-95-6 | Emergency return to the pre-release state after GO (§12.3) | emergency-only, by the product owner with a named security sign-off (the old build is the vulnerable path of `18` §5), and only after the loss assessment of §12.3. The default is roll-forward. | Gate C (C-10) |
| PD-95-7 | `defaultdb` after GO | **keep it, unmodified and unused, with no automatic deletion.** Any later deletion is a separate, explicit decision. | — |
| PD-95-8 | Rotate `JWT_SECRET` and `JWT_REFRESH_SECRET` at cutover. Every session ends anyway (`18` §2). | rotate | Gate C (C-7) |
| PD-95-9 | Location and encryption of the T0 package (§7) | a new **private** bucket used only for backups; the archive is `age`-encrypted before upload; the passphrase is held offline by the product owner | Gate C (C-3) |
| PD-95-10 | A temporary insecure TLS exception, if strict verification of an external service fails (§11 row 2) | none. If one is needed, it is approved explicitly, time-limited and recorded. | at the time, before GO |
| BD-02, BD-09, BD-44, D-04, D-06 | unchanged (`76` §4.3) | — | not the release |

## 6. The 36-item Phase 7B checklist, populated

### 6.1 Status from the product owner's evidence

Status values:
- VERIFIED;
- PARTIALLY_VERIFIED;
- FINDING (a confirmed problem);
- BLOCKED (no evidence yet);
- DEFERRED_BY_AUTHORIZATION.

"Where" says how the remaining part is obtained:
- **M** = phone panel (§6.3);
- **R** = the restored copy in the Gate B rehearsal (§8);
- **L** = the live preflight in the Gate C window (§12);
- **—** = nothing more needed for the release.

| # | Item | Status | Evidence / remaining part | Where |
|---|---|---|---|---|
| 1 | Deployed revision | PARTIALLY_VERIFIED | Backend `1a0280f` (PO-EVIDENCE); ancestry and backend identity VERIFIED. Frontend commit unknown. | M-02 |
| 2 | PostgreSQL version | VERIFIED (major) | PostgreSQL 18, a single primary. The minor version is unknown, and a patch upgrade is pending. | — |
| 3 | Actual schema catalogue | BLOCKED | Startup logs do not show the catalogue | R (toolkit Q-03, `release-migrate status`) |
| 4 | Migration history | PARTIALLY_VERIFIED | `prisma migrate deploy` found 13 local migrations and "No pending migrations", so the 13 names exist as finished rows. Unknown extra rows and the rows' checksums are not shown. | R, then L |
| 5 | Failed / incomplete migrations | PARTIALLY_VERIFIED | `migrate deploy` refuses to run when a failed row exists (P3009), and it ran. This proves no failed row existed on 2026-11-01. Rolled-back rows are not established. | R |
| 6 | Migration checksums | BLOCKED | `migrate deploy` does not compare checksums | R (against §9.2) |
| 7 | Database role capabilities | FINDING (partial) | Only `doadmin` is shown, and the app role is unverified (F-95-05). Rule P-90-2 applies. | M-08 (role used by the app, name only); follow-up |
| 8 | BD-02 authentication configuration | PARTIALLY_VERIFIED + FINDING | C-01 FINDING (`development`). C-02: `JWT_SECRET` and `JWT_REFRESH_SECRET` are present and encrypted; the two new secrets are not visible. C-03 VERIFIED (`7d`). C-04 – C-06: not visible at component level. C-07 VERIFIED (Spaces driver, encrypted credentials). C-08 FINDING (no schedule). C-09 VERIFIED (Resend key, SMTP port). | M-03 (app-level names) |
| 9 | BD-44 throttling / proxy | FINDING | T-03 = 2 instances (PO-EVIDENCE). T-02 = none and T-04 = no shared store, both from the code. T-01 is unknown. | — (decision BD-44) |
| 10 | Tenantless accounts and agencies | BLOCKED | — | R |
| 11 | Current role grants | BLOCKED | — | R (P4) |
| 12 | Required `finance:bulk-create` holders | BLOCKED | Needs item 11 and PD-95-2 | R + decision |
| 13 | Historical global payroll locks | BLOCKED | — | R |
| 14 | Historical tenant-stamp conflicts | BLOCKED | — | R |
| 15 | Contract termination links | BLOCKED | — | R |
| 16 | Historical workflow notes | BLOCKED | — | R |
| 17 | Document-type reconciliation | BLOCKED | — | R |
| 18 | Pending legacy digest deferrals | BLOCKED | — | R |
| 19 | Confidential object classification | BLOCKED | About 1,148 objects in `tempworks-uploads` (PO-EVIDENCE). Classification is not needed for the cutover, because the release does not modify existing objects. | follow-up (SEC-16) |
| 20 | Bucket policy | BLOCKED | Assume neither public nor private | M-09 (summary only); follow-up |
| 21 | CDN | BLOCKED | — | M-09 |
| 22 | Backup availability (metadata) | PARTIALLY_VERIFIED + FINDING | App-level schedule disabled (F-95-07). Provider backups and point-in-time restore are unverified. | M-06 |
| 23 | Real current grants | BLOCKED | — | R |
| 24 | Custom grants | BLOCKED | — | R |
| 25 | Revocations | BLOCKED | — | R |
| 26 | Unknown historical grant intent | BLOCKED | Needs items 24 – 25 and product-owner input | R + decision |
| 27 | Membership / agency overrides | BLOCKED | — | R |
| 28 | Tenantless accounts | = item 10 | — | R |
| 29 | Administrators per tenant | BLOCKED | (a) current semantics: OBSERVED on the copy, because the backend is identical to the baseline; (b) projection after CS-T1 | R |
| 30 | Explicit `finance:bulk-create` | BLOCKED | — | R |
| 31 | Explicit `attendance:lock` | BLOCKED | — | R |
| 32 | Restore / membership-management grants | BLOCKED | — | R |
| 33 | Proposed production change sets | BLOCKED (observed basis) | Templates are in `91` §5 | R (drafted on the copy) |
| 34 | D-07 migration status | PARTIALLY_VERIFIED | The deployed code predates R14, so `role_permission_changes` is expected to be absent | R |
| 35 | Actual production migration history | = items 4 – 6 | — | R, then L |
| 36 | Authorization compatibility before and after cutover (restored copy) | DEFERRED_BY_AUTHORIZATION | Becomes executable under Gate B | R |

### 6.2 Minimum remaining assessments

| Assessment | Needed for the release? | How | Phone, or terminal? |
|---|---|---|---|
| Effective environment variables: app level plus component; names and presence only | **yes** | M-03, M-04 | phone |
| Deploy source, autodeploy, run command, maintenance / archive availability | **yes** | M-01, M-05 | phone |
| Backup metadata and point-in-time restore availability | **yes** | M-06 | phone |
| Schema catalogue, migration names and checksums | **yes** | toolkit plus `release-migrate status` on the copy | **terminal** (rehearsal host) |
| Role grants, customizations, revocations, overrides | **yes** (change sets) | P4 report on the copy | terminal |
| Tenant memberships and administrator availability | **yes** | toolkit Q-29 on the copy | terminal |
| Historical data conflicts (items 13 – 18) | inform only. They are recorded, and no remediation is part of the release (G-O-05/07/08 stay separate). | toolkit on the copy | terminal |
| Distinct document URL bases (to decide `STORAGE_LEGACY_PUBLIC_URLS`, `18` §9.2) | **yes** | one read-only SQL on the copy (§8 step R-7) | terminal |
| Strict TLS against the provider's database certificates | **yes** | R-T on the copy cluster, then the S-04 pre-check on the live cluster | terminal |
| Recoverable copy of documents and uploads | **yes** (before cutover) | the pre-window and T0 full packages (§7), with storage keys created in C-3 | terminal (Gate C) |
| Storage ACL classification and CDN | no (needed for SEC-16 later) | toolkit `storage` step with a read-only Spaces key | terminal, later |

**Why a terminal is indispensable.** `pg_dump`, `pg_restore`, `release-migrate`, `permission-admin` and the toolkit are command-line programs, and the panel has no equivalent for any of them. The minimum is **one Linux shell with network access to the database**. A DigitalOcean droplet opened through the panel's browser console provides that from a phone. A delegate's computer is equally acceptable.

This engineering session will **not** receive any credential, and CI stays synthetic.

### 6.3 Phone checks for Gate A (read only; record names and yes / no only, never a value)

| # | Where in the panel | Record |
|---|---|---|
| M-01 | Backend app → Settings → the backend component → **Source** | repository (owner/name), branch, **Autodeploy on/off**, and **Run command** (it must be empty) |
| M-02 | Backend app and frontend → **Activity** | the active deployment's commit for each. Is the frontend a component of the backend app or a separate app? |
| M-03 | Backend app → Settings → **App-Level** and component **Environment Variables** | presence (yes / no) of `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET`, `TENANT_LOGIN_REQUIRED`, `DATABASE_CA_CERT`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED`, `FRONTEND_URL`, `DO_SPACES_PUBLIC_URL`, `STORAGE_LEGACY_PUBLIC_URLS`, `SKIP_MIGRATIONS`, `BACKUP_*`, `PG_POOL_*`. For the non-secret flags, record the value. |
| M-04 | Frontend → environment variables | **names only** (`VITE_API_URL`, `VITE_RECAPTCHA_SITE_KEY`, and any other name) |
| M-05 | Backend app → Settings | whether **Maintenance mode** and **Archive app** are offered; the health-check type |
| M-06 | Databases → tempworks-db → **Backups** | newest backup time, retention, and whether **Restore from backup** offers a point in time |
| M-07 | Databases → tempworks-db → **Settings** | the maintenance window date and the pending patch: can it be applied earlier? |
| M-08 | Databases → tempworks-db → **Users & Databases**, plus **Trusted sources** | the databases listed; whether "Apps" can be added as a trusted source. Change nothing. |
| M-09 | Spaces → tempworks-uploads → **Settings** | File listing (Restricted?), **CDN** on/off, CORS origins (host names may be summarised as "app domains only") |
| M-10 | Backend app → Settings → **App Spec** | whether the spec can be downloaded. Downloading it is the S-04 spec backup, done later under Gate C. |

### 6.4 Indispensable actions (the consolidated list)

1. Gate A: M-01 – M-10.
2. Gate B: the isolated rehearsal of §8. Its output gives:
   - items 3 – 7, 10 – 18 and 23 – 36;
   - the strict-TLS result;
   - the timings;
   - the logical change-set entries;
   - the companies without an administrator.
3. Decisions: PD-95-1 – PD-95-10, including every PD-95-4 company.
4. Gate C: the items C-1 – C-10, including the live Trusted Sources change (C-2) and the storage backup (C-3); then the cutover of §12.

Everything else in §13 is either a follow-up or optional.

## 7. Pre-deployment recovery package

### 7.1 Contents

| Component | How it is captured | Integrity | Location | Restore procedure |
|---|---|---|---|---|
| Database at T0 (frozen) | part of the **T0 full package**: `scripts/dr/backup.sh --kind full` on the operator host, against `defaultdb`, **after** the freeze (S-10) | `MANIFEST.json` + `CHECKSUMS.sha256` (SHA-256 per file); `verify.sh` (checksums, `pg_restore --list`, per-file upload hashes) | operator host (0600 / 0700), then an `age`-encrypted copy in the private backup bucket (PD-95-9) | `restore.sh <pkg> --target-url <url> --create-db --no-owner` into an **empty** database, then repoint `DATABASE_URL` |
| Database, provider side | the provider's point-in-time restore at time **T0**, to a new cluster (if M-06 confirms it) | provider-managed | DigitalOcean | panel → Restore from backup → time T0 → new cluster → repoint |
| `defaultdb` itself | preserved unmodified (§3) | write counters W0 = W1 = W2 (S-09, S-11, S-18) | production cluster | point `DATABASE_URL` back to it |
| **Documents and uploads (Spaces `tempworks-uploads`)** | **REQUIRED before cutover.** A full object mirror inside the T0 full package (`backup.sh --kind full` with `UPLOAD_STORAGE_DRIVER=spaces`, via `spaces-sync.mjs`). It has a per-object `uploads.manifest.json` (key, size, SHA-256, DB cross-reference). A **pre-window full package** at T − 1 measures throughput and proves the keys work. **Alternative only if independently verified:** bucket versioning enabled with no expiry of non-current versions, evidenced before T0. Unverified protection does not count. | `verify.sh` per-file SHA-256; object count and total size equal the bucket listing at T0 | operator host, then the encrypted copy in the backup bucket. **Never the upload bucket itself.** | `restore.sh <pkg> … --storage-target-bucket <recovery bucket>`: RR-01 ACLs by storage class, each object verified (size, checksum, ACL) (`70`, drill C1 – C11 green on the RC) |
| App spec and configuration | App Spec download (M-10). Secrets appear only as `EV[…]` ciphertexts, which restore only within the same app. Plus a variable-name list with the non-secret values. | file SHA-256 | product owner's phone storage and the backup bucket | re-apply the spec in the panel; re-enter any changed secret |
| Backend revision | `1a0280f` (deployed); RC `1ea5ed1` | Git | repository and deploy source | deploy the commit from source. The Dockerfile at `1a0280f` pins the Node base image by digest; installs come from the lockfile. |
| Frontend revision | from M-02 | Git | repository | redeploy that commit |
| Migration history | inside the dump (`_prisma_migrations`), plus the `release-migrate status` evidence of the copy | evidence SHA-256 | operator host | comes back with the database |
| Role grants and memberships | inside the dump; P4 before and after; the `role_permissions` digest (S-15 / S-18) | fingerprint, digest | operator host | comes back with the database. **Never** run `db:sync-permissions` (except as the read-only report) or `prisma db seed` after a restore. `restore.sh --no-owner` concerns PostgreSQL object ownership only: the "role sync" in the script's help text must not be run (REV-078). |
| Notification state | inside the dump (outbox, digest runs, dedup ledger, mutes) | — | — | comes back with the database |

**Storage credentials (C-3).** The product owner creates them in the panel:
- a Spaces key limited to **read** on `tempworks-uploads`;
- a key limited to **write** on the new private backup bucket.

The application's own keys are never used. The keys are typed only at the host's hidden prompt (§8.1) and are revoked after the window.

### 7.2 Dependencies and downtime

- **Dependencies:**
  - the operator host (§8.1), with a checkout of `1ea5ed1`;
  - PostgreSQL 18;
  - Node 22;
  - `age`;
  - the storage keys and bucket of C-3;
  - network access from the host to the live database (it is open today; after C-2, through the trusted-sources rule).
- **Estimated downtime:** **unknown until measured.**
  - The database part is measured in the rehearsal (R-12).
  - The storage mirror is measured by the pre-window package (S-04).
  - Planning envelope:
    - freeze and verification: 10 min;
    - T0 full package;
    - local restore, upgrade, change sets and isolated acceptance;
    - dump and load;
    - backend build and rollout: 10 – 20 min;
    - frontend: 5 min;
    - post-GO checks: 30 min.

  **Book a four-hour window**, and confirm it against the measurements.

## 8. Isolated production-derived rehearsal (Gate B; replaces `75` §5)

**Full staging is not indispensable.** A smaller isolated environment is enough:
- one temporary droplet with a **local** PostgreSQL 18;
- the release run on loopback, with its outbound network blocked;
- a temporary **copy cluster** restored from the provider's backup, used only to produce the dump.

The live database, the live bucket and every production credential are **never** used in Gate B.

**Isolation rules:**
- `RESEND_API_KEY` and `SMTP_*` are unset, so no notification can be delivered;
- `UPLOAD_STORAGE_DRIVER=local`;
- the app runs as a separate Linux user whose outbound traffic, other than loopback, is rejected by the firewall;
- throw-away secrets are generated on the host;
- no production credential enters CI or this repository;
- raw output stays on the host. Only a **sanitized summary** leaves it: statuses, counts, checksums, timings, role and permission names, and the ids and names of companies without an administrator. No personal data.
- The host, the copy cluster and the deploy key are **destroyed or removed** at the end.

### 8.1 Operating the host from a phone (no credential in chat)

- **Access.** Panel → Droplets → the rehearsal droplet → **Access → Launch Droplet Console**. It opens in the phone's browser. Each command block below is copied from this document (GitHub, in the phone's browser) and pasted into the console.
- **Sessions.** Work inside `tmux`, so a dropped connection or a phone without power does not stop a running step. Reconnect with `tmux attach -t tw`.
- **Logs.** Each step writes its log to `/srv/tw/log/` and prints one result line. If the console stops responding, reconnect and run `tail -n 5 /srv/tw/log/<step>.log`.
- **Secrets are typed only at hidden prompts** (`read -rs`), which never echo, so they are never visible in the console or its history.
  - **Database URLs:** copied from the panel's *Connection details* of the **copy cluster**, never from the live cluster in Gate B.
  - **Repository access:** the host generates its own deploy key. Only the **public** key is shown, and the product owner adds it as a read-only deploy key in the repository settings, in the phone's browser.
  - **Nothing is ever pasted into chat.** Clear the phone's clipboard after pasting a connection string.
- **Prepared blocks.** Every block is **[PREPARED — NOT AUTHORIZED]** until Gate B is approved.

```bash
# B-1  base tools (Ubuntu LTS droplet, FRA1, >= 2 vCPU / 4 GB)
apt-get update && apt-get install -y tmux git curl ca-certificates postgresql-common age jq
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y && apt-get install -y postgresql-18
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
tmux new -s tw
```

```bash
# B-2  read-only repository access: show the PUBLIC key only, add it as a read-only deploy key
ssh-keygen -t ed25519 -N "" -f ~/.ssh/tw_deploy -C tw-rehearsal && cat ~/.ssh/tw_deploy.pub
```

```bash
# B-3  checkout of the release candidate (exact SHA, detached)
mkdir -p /srv/tw/log /srv/tw/ev /srv/tw/backups && cd /srv/tw
GIT_SSH_COMMAND="ssh -i ~/.ssh/tw_deploy -o StrictHostKeyChecking=accept-new" git clone git@github.com:palcertcom/tempworks_palcert.git src
cd src && git checkout --detach ff368fc3991983db1a12d9faf2803ce1fb677dd3 && git rev-parse HEAD
cd backend && npm ci --no-audit --no-fund > /srv/tw/log/npm-ci.log 2>&1; echo "npm ci exit=$?"
```

```bash
# B-4  local PostgreSQL role (throw-away password kept only in ~/.pgpass) and the app user
LPW=$(openssl rand -hex 24); sudo -u postgres psql -qc "CREATE ROLE operator LOGIN SUPERUSER PASSWORD '$LPW'"
echo "127.0.0.1:5432:*:operator:$LPW" > ~/.pgpass && chmod 600 ~/.pgpass && unset LPW
useradd --system --no-create-home twapp
iptables -A OUTPUT -m owner --uid-owner twapp ! -o lo -j REJECT
export LOCAL=postgresql://operator@127.0.0.1:5432
```

```bash
# B-5  copy-cluster URL and CA: hidden prompt; download the copy cluster's CA from its panel page into /srv/tw/copy-ca.crt
read -rs -p "copy cluster URL: " COPY_URL; echo
export COPY_VF="${COPY_URL/sslmode=require/sslmode=verify-full}"; unset COPY_URL   # strict TLS form of the same URL
```

### 8.2 Rehearsal steps

| Step | Action **[PREPARED — NOT AUTHORIZED]** | Pass criterion |
|---|---|---|
| R-0 | Panel: create the droplet; open the console; B-1 – B-4. Panel: create the copy cluster from tempworks-db with **Restore from backup** (the newest backup), with trusted sources = the droplet only. B-5. | the copy cluster is online; `git rev-parse HEAD` equals the RC |
| R-T | **Strict TLS rehearsal** against the copy cluster (same provider and certificate scheme as the live cluster):<br>• `psql "$COPY_VF&sslrootcert=/srv/tw/copy-ca.crt" -XAtc 'select 1'`;<br>• `DATABASE_URL="$COPY_VF" DATABASE_CA_CERT="$(cat /srv/tw/copy-ca.crt)" DO_SPACES_ENDPOINT=https://fra1.digitaloceanspaces.com node scripts/ops/tls-check.mjs`. This sends **TLS handshakes only**: no request, no credential, no bucket access. | `verify-full` connects; tls-check exit 0: the database chain plus host name verified against the CA, and Spaces, Resend and reCAPTCHA chains trusted by Node's default store. Record the exact `sslmode` that passes (`verify-full` preferred). |
| R-2 | Dump the copy: `DATABASE_URL="$COPY_VF" PGSSLROOTCERT=/srv/tw/copy-ca.crt BACKUP_DIR=/srv/tw/backups bash scripts/dr/backup.sh --kind database --label rehearsal --no-tar`, then `bash scripts/dr/verify.sh <pkg>` | verify OK; time recorded |
| R-3 | Local restore: `bash scripts/dr/restore.sh <pkg> --target-url $LOCAL/tw_local_rehearsal --create-db --no-owner`; then **delete the copy cluster** in the panel; `unset COPY_VF` | restore OK; time recorded |
| R-4 | Read-only assessment on the copy: the toolkit `db` step (`phase7b-readonly/README.md`) with a read-only role created **on the copy**; then `node scripts/release/release-migrate.mjs status --db=$LOCAL/tw_local_rehearsal --local-only --release-sha=1ea5ed18c36c9c74b25498e0e597a69f5799cfe4 --evidence=/srv/tw/ev/status.json` | items 3 – 7, 10 – 18, 23 – 35 produced. **Doc `90` decision table:** H1 – H13 OK and R absent → continue. Anything else → stop and write a repair proposal, without rewriting history. |
| R-5 | `release-migrate.mjs upgrade …` (same arguments), then `release-migrate.mjs verify …`, both after R1 (`99` §8) and with `--expect-pending-validation=6` (`100` F-9) | 14 applied, each in its own transaction; `OK_PENDING_VALIDATION` (6); time per migration |
| R-6 | Permissions on the copy:<br>1. `permission-admin.mjs register` (P2);<br>2. `report --out=/srv/tw/ev/p4-before.json`;<br>3. `draft` CS-T1 – CS-T5 per PD-95-2/3 with `--approval-ref=GATE-B-REHEARSAL`;<br>4. `apply` each with its checksum;<br>5. `report --out=/srv/tw/ev/p4-after.json`;<br>6. toolkit Q-29 (administrators per active company). | P2 grants nobody. Custom grants and revocations are unchanged outside the entries. **The list of active companies without an authorized administrator is reported for PD-95-4.** The logical entry list (§10.2) is produced for approval. |
| R-7 | Distinct base URLs of `documents."fileUrl"` and the other URL columns of `18` §9.2, on the copy | the list of bases → §11 row 13 |
| R-8 | Isolated release start, as user `twapp` (outbound blocked): `npm run build`, then `sudo -u twapp env -i PATH="$PATH" NODE_ENV=production DATABASE_URL=$LOCAL/tw_local_rehearsal JWT_SECRET=$(openssl rand -base64 48) JWT_REFRESH_SECRET=$(openssl rand -base64 48) JWT_REFRESH_DIGEST_SECRET=$(openssl rand -base64 48) FINANCE_PREVIEW_SECRET=$(openssl rand -base64 48) UPLOAD_STORAGE_DRIVER=local PORT=8080 node dist/src/main.js > /srv/tw/log/app.log 2>&1 &` | `Schema ready: <n> migrations verified …` (expected 27); no AuthConfig error; it listens on loopback |
| R-9 | Isolated acceptance on the copy, with `curl` on the host against `127.0.0.1:8080` and test logins set on the copy only: the isolated checks I-1 – I-8 of §12.4 (no mail, no files) | as §12.4 |
| R-10 | First-run notification volume: after one scheduler tick, count the outbox rows created (nothing is sent: no transport, outbound blocked) | count recorded for the product owner |
| R-11 | Integrity: exact per-table row counts before R-5 and after R-6 | only the documented deltas (`65`, `69`) |
| R-12 | Timings: R-2, R-3, R-5, R-6, plus a dump and load of the upgraded copy into a second local database (the stand-in for S-16 / S-18) | the measured downtime replaces the §7.2 envelope |
| R-13 | Destroy: stop the app and PostgreSQL; **destroy the droplet** (disk included); remove the deploy key; confirm the copy cluster is deleted | nothing is left |

**Evidence brought back** (sanitized, via the product owner):
- item statuses;
- the `release-migrate` status, upgrade and verify JSON (names and checksums);
- P4 counts and fingerprints;
- the logical entry list and the rehearsal change-set checksums;
- the companies without an administrator;
- the R-T TLS result;
- timings and the first-run notification count.

These are recorded in a later doc. Nothing raw is committed.

## 9. Migration plan for the 14 release migrations

### 9.1 Do not assume all 14 are pending

The **expected** pre-upgrade state is H1 – H13 finished with the manifest checksums, and R1 – R14 absent. It is confirmed by `release-migrate status` on the copy (R-4), and then again on the T0 copy in the window (S-13). The tool itself refuses:
- an unknown name (`UNKNOWN_MIGRATION_IN_HISTORY`);
- a changed checksum (`MIGRATION_REWRITTEN`);
- an unresolved failed row (`FAILED_MIGRATION_UNRESOLVED`).

Any of these → stop and write a repair proposal (`90`).

**Never:**
- rewrite an applied migration;
- insert or edit a history row by hand;
- run `prisma db push`;
- run `prisma migrate deploy` / `migrate resolve`;
- let any process migrate at start-up.

### 9.2 Expected history (names in order; SHA-256 from `backend/prisma/release/release-manifest.json`)

| # | Name | Checksum |
|---|---|---|
| H1 | `profile_notes` | `ff2c6ef0d70e2a7148008af8b42a341c6f24036ed3c6692428d0d15c0989cd8b` |
| H2 | `saas_phase0_foundations` | `6a299aac0378076d157d8b2626305a7075a40d93ed4dacb0d1cbb4e3c52955bb` |
| H3 | `saas_phase1_tenant_backfill_prepare` | `13948ddf56c7389dd8017ccda2092b3042d80b3859be13f90ba36f42305a4d84` |
| H4 | `saas_phase249_attendance_locked_period_tenant` | `832d534f93f79ef43b490c204a839592d3d824ec682655ce83e13591e0025a93` |
| H5 | `saas_phase263_workflow_tenant_scope` | `5f112e1e5cd2369786b8a4605061e89c1be3067c3c917c2605883f345ecb977c` |
| H6 | `saas_phase29_jobads_tenantid` | `da39961e336696bbd707510f5ee5dae71f61c9d49275b2ebabf55b0ddecc59d5` |
| H7 | `saas_phase2_tenantid_denorm` | `13a255702eddac34a5af6ba49312bcfcffa7b9034ab8b69ddfe3c88137c83ca7` |
| H8 | `saas_phase310_platform_audit_log` | `7f351f6d3fb7d814ac7d1d678efb63e908e6969035e3a31f70cb31a161187e01` |
| H9 | `saas_phase316_jobtype_soft_delete` | `b69ed11782215d5dd7ce49d0de889a978bd6f7bbd35b3b2bff847571657c9875` |
| H10 | `saas_phase319_workshop_tenant_scope` | `36dc8ffae4774359259eed01e9bec8b158f149e4239f89b8ce12020b540fadb2` |
| H11 | `saas_phase33_per_tenant_uniques` | `cb4036813d42395912bef5ef3c51cb97ff00097531c86a05e4d25d56c832eb5b` |
| H12 | `saas_phase34_drop_employee_global_uniques` | `c83bad89781ae352a075cdad1b74e008d815ea60563412c0b852daf03ad82970` |
| H13 | `saas_phase39_drop_agency_is_system` | `fe411ac9871fd805aee706222423c90913552ca669fedf6a40948ea25162cd4f` |
| R1 | `saas_p7a_1_startup_schema_consolidation` | `22b0c10779fa5fadd84c9cc77c262c7018cb9838b386c36a9301e17685b141c7` |
| R2 | `saas_sec35_attendance_lock_isolation` | `3fde0857e25d481e95f709350c3fcf117248b878e9faaf44ad55176549db997d` |
| R3 | `saas_tw006_contract_termination_document` | `64783e9d47b7ff61e1e2c3738a7c516b9949af75157d5340ae80b582bce4505f` |
| R4 | `saas_bd32_unified_profile_notes` | `28d6460655768162b44195e673fb35bf6f7a355cd212dba04d84b26d940490a3` |
| R5 | `saas_tw005_document_procurement` | `519930e29a30c96f38a95f40e276260db0e7559f3ec9a3f4f784c71bd1782e37` |
| R6 | `saas_tw023_document_notification_mute` | `dd094ce3e56ffec79b18e8976f3a37797df329770dca08afa844268485fbd30f` |
| R7 | `saas_tw022_expiry_reminder_intervals` | `c656fbab6f847f3e5d51e1506309df21ce27467ffb5a437584b6338adf56d7a4` |
| R8 | `saas_tw021_notification_delivery_controls` | `0d921fcfda3c7d3fefeeeba3364850d8cd4c10738ce7ff69909c6eb7ebd90387` |
| R9 | `saas_twp6_1_notification_reliability` | `5a7d88bfad2bc9a24a20e49d0f098a336a4b632f8f0ff1bbace7ad1de88cec87` |
| R10 | `saas_twp6_2_document_requirement_refs` | `b249088249b56c90021643d3e916b3c72f852751afe5ab226ee2352f452331c7` |
| R11 | `saas_twp6_3_note_reminders` | `e831d642df6de453a97d9c3d70612349790e1dd2155e1f06124ac94af6eec0df` |
| R12 | `saas_twp6_4_appointments` | `8f5cd963a31f94d108eb7d4d02d11407d42f79bd620c738a2ece844a48a4feee` |
| R13 | `saas_twp6_5_financial_batches` | `100c12de08f4060d657b4d7ca11105dda17739f65f353b77a6ed53d6b4590b6e` |
| R14 | `saas_p7a_rbac_1_role_permission_history` | `f4d61a28e83f102dfa8830add868caaec4e38578c6487437a441e58625403c26` |

After the upgrade, history holds these 27 rows, and the catalogue equals `expected-schema.json`. The release readiness check verifies both at every start. The six approved historical-orphan foreign keys exist as `NOT VALID` with matching protected records (`100`); the app starts with one `schema.validation-pending` warning (count 6) and refuses to start on any unapproved, changed or additional unvalidated constraint.

### 9.3 Compatibility, transactions and locks

- **Order:** strictly R1 → R14, the manifest order. `upgrade` refuses until H1 – H13 are recorded with the approved checksums.
- **R1** replays the startup DDL consolidation (162 KEEP, 16 REPLACE, 1 EXCLUDED: the destructive phantom-photo DELETE S081 is **not** run). It is forward-only.
- **Transactions:** each migration runs in its own verified transaction, under the session advisory lock `tempworks.release-migrate` (`RELEASE_LOCKED` if it is already held). The preflight is re-checked under the lock (`PREFLIGHT_CHANGED`).
- **Locks:** DDL takes table locks. They are taken on the operator host's loopback copy, where nothing else is connected, so there is no contention.
- **Old app on the new schema: never.** The old start sequence would run `prisma migrate deploy` and the 211 statements, including the 16 replaced forms and S081, against the upgraded catalogue. Mixed versions are unsupported (`69` §4.4).

### 9.4 Failure, retry and roll-forward

- **A failed migration rolls back its own transaction.** The earlier migrations stay recorded.
- Fix the cause, re-run `upgrade`, and it continues from the first unrecorded migration.
- **In strategy B**, a failure anywhere before GO (S-20) needs no recovery: `defaultdb` was never touched, and no application has used `tempworks_r1`. Abort (§12.3 row 1), or fix the copy and re-run from S-12 within the window. Nothing reaches production until GO (S-20).
- **Reconciliation prerequisites:** the doc `90` decision table must give "H1 – H13 OK, R absent" on the T0 copy. The rehearsal result must equal the window result: the same history rows and the same catalogue comparison result. Otherwise stop.

### 9.5 Backup checkpoints

| Checkpoint | When | What |
|---|---|---|
| CP-0 | M-06 | the newest provider backup exists |
| CP-0b | S-04 (T − 1) | the pre-window **full** package (database plus objects), verified |
| CP-1 | S-10 | the T0 **full** package (database plus every object, verified), its encrypted off-host copy, and the provider point-in-time timestamp T0 |
| CP-2 | S-16 | the upgraded-copy package U1 (verified), which is exactly what is loaded |
| CP-3 | after GO, plus 24 h | a package of `tempworks_r1` (a separate authorization) |

### 9.6 Local-only safeguards are preserved

No production execution mode is proposed. `release-migrate.mjs` and `permission-admin.mjs` run only against loopback copies (`tw_local_rehearsal`, `tw_local_cutover`), with every guard of `69` §2.4 and `82` §3 in force. The live database is only:
- **read** by `pg_dump`, as part of `backup.sh`;
- **written** by `restore.sh`, into the **new, empty** database `tempworks_r1`. `restore.sh` refuses a non-empty target unless forced, and `--drop-existing` / `--yes` are never used.

## 10. Permission cutover

### 10.1 Rules

1. **No automatic defaults and no reset.** Releasing changes only permission **definitions** (P2, which grants nobody). Every grant or revocation goes through a reviewed, checksummed change set (`82` §3).
   - `db:sync-permissions` (except the read-only report), `prisma db seed` and the retired writers are never run.
   - `restore.sh --no-owner` affects only PostgreSQL ownership: the "role sync" in its help text must not be run (REV-078).
2. **Preserved by construction:** custom grants, recorded and unrecorded revocations, custom roles, agency overrides and memberships. P4 before and after shows them unchanged except for the approved entries.
3. **Every active company keeps an authorized administrator, or carries an explicit decision.**
   - The R-6 and S-15 reports list each active company with 0 authorized administrators after CS-T1, by id and name.
   - **Each needs a decision under PD-95-4 before cutover.** None is accepted silently, and the cutover stops (S-15) while any is undecided or a new one appears.
   - After CS-T1, the code refuses global revocations that would leave a company without an administrator.
4. The permission tool stays **local-only** (§9.6).

### 10.2 Two kinds of approval

| | **Logical approval** (Gate C, C-6) | **Target-specific checksum** (in the window) |
|---|---|---|
| What | the **entry list**: for every entry, role name, permission, operation (GRANT / REVOKE) and `expectedPrevious`. Its digest: `jq -cS '[.entries[] \| {role: .role.name, permission, operation, expectedPrevious}] \| sort' cs.json \| sha256sum`. | the `checksum` of the change set **newly drafted** on `tw_local_cutover`. That copy is the restored **frozen T0 state** of production, so the checksum binds the set to that copy's `databaseOid` and its `grantFingerprint`. |
| Produced | from the rehearsal drafts (R-6), reviewed by the product owner | at S-15 |
| Approves | which changes are wanted | nothing on its own. It is accepted only if its logical digest equals the approved one. |

**S-15 procedure.**
1. `draft` each set on `tw_local_cutover`, with `--approval-ref=<Gate C ref>`.
2. Compute the logical digest. If it differs from the approved one, or if any entry's `expectedPrevious` no longer matches the frozen state, **stop**. That entry needs re-review; production changed after the rehearsal backup.
3. Record the new checksum and the `grantFingerprint` in the cutover log.
4. `apply` with that checksum.
5. P4 after, and the administrator check (§10.1 point 3).

**Bound to what is loaded.** After the load (S-18), the read-only **table digest** of §12.5 (count plus MD5 of every row, for every table, the method of drill C11) is computed on `tw_local_cutover` and on `tempworks_r1`. The two must be identical, which covers `role_permissions`, `role_permission_changes`, memberships and every other table. The tool is not run against production.

### 10.3 Change-set templates (`91` §5)

| Change set | Entries | Effect if not applied |
|---|---|---|
| CS-T1 | GRANT System Admin `tenants:manage-members` | membership administration refused; no company has an administrator under the release rules |
| CS-T2 | company-profiles to System Admin (CRUD) and read to HR Manager, Compliance Officer, Finance | company profiles refused |
| CS-T3 | REVOKE six Read Only permissions | Read Only keeps its pre-release access |
| CS-T4 | role completions (`91` §2) | those D-02 functions stay refused |
| CS-T5 | named holders of `finance:bulk-create` / `attendance:lock` (PD-95-2) | bulk finance and payroll lock refused |

## 11. Configuration transition table

Secret values are **never** written here, requested in chat, or copied anywhere other than the provider's encrypted variable field. Secrets are generated by the product owner with a password-manager generator (≥ 48 characters).

| # | Key | Current | Target | Reason | Dependencies | When | Validation | Rollback | Approval |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `NODE_ENV` | `development` (PO-EVIDENCE) | `production` | BD-02 C-01; the destructive-tool safety gate (`env-safety.ts`) | rehearsed with `production` (R-8) | S-19 | app starts; I-1 – I-8 and A-1 – A-8 pass | set back to `development` (config rollback) | C |
| 2 | `NODE_TLS_REJECT_UNAUTHORIZED` | `0` | **removed** (no global exception) | F-95-03 | rows 3 and 16; R-T passed on the copy cluster; the S-04 live pre-check (`tls-check.mjs` exit 0: database, Spaces, Resend, reCAPTCHA) | **S-19, before GO** | S-21: both instances start, no TLS error; A-4 (upload), A-7 (mail) | a temporary `0` only with an explicit, time-limited, recorded approval (PD-95-10) | C (C-7) |
| 3 | `DATABASE_CA_CERT` | not visible | the live cluster's CA (public PEM from the database panel; paste the PEM, or the single-line `\n`-escaped form, which `prisma/pg-ssl.*` converts) | verified database TLS for the pool and the readiness check | R-T; S-04 pre-check | **S-19, before GO** | `Schema ready` on both instances over verified TLS | remove the variable together with a PD-95-10 exception | C (C-7) |
| 4 | `JWT_REFRESH_DIGEST_SECRET` | not visible at component level | present, encrypted, ≥ 32 characters, distinct | required by the release (AuthConfig) | M-03 | pre-window (S-04). The old app ignores it. | release start shows no `AuthConfig` error | none needed (harmless to the old app) | C |
| 5 | `FINANCE_PREVIEW_SECRET` | not visible | as row 4 | REV-075 | M-03 | S-04 | as row 4 | as row 4 | C |
| 6 | `JWT_SECRET`, `JWT_REFRESH_SECRET` | present, encrypted; the length and distinctness rules are unverified | **rotated** to new values (PD-95-8) | the new validation rules; every session ends anyway (`18` §2) | — | S-19 | as row 4; users sign in again | the old app works with any values: users sign in again | C |
| 7 | `TENANT_LOGIN_REQUIRED` | not visible at component level (app level: M-03) | the current effective value (absent = legacy login route) | BD-02 is pending; do not change behaviour in the release | M-03 | unchanged | login works (I-1, A-1) | — | — |
| 8 | `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | not visible (code default `false`; the log shows the legacy PrismaService path) | current effective values | as row 7 | M-03 | unchanged | I-4 – I-6 | — | — |
| 9 | Rate limiting and `trust proxy` | in-memory throttler 100 / 60 s per instance; no `trust proxy` (code) | unchanged at cutover. After the BD-44 decision: P-93-2 (a code and configuration change). | F-95-06 | BD-44 | follow-up | — | — | BD-44 decision, then D |
| 10 | `BACKUP_SCHEDULE_CRON` / `BACKUP_SPACES_*` / `BACKUP_ENGINE` / `BACKUP_RETENTION_COUNT` | schedule unset | daily schedule to a **separate private** backup bucket (never `tempworks-uploads`); retention 14; `BACKUP_SCHEDULE_TZ=Europe/Bratislava` | F-95-07 | bucket and write-only key (PD-95-9); `apply-spec-patch.py --phase 1` parameters (`--component` set to the real name; region choice) | follow-up, T + 1 – 7 days | first run `SUCCEEDED` in `system_backups`; `verify.sh` | unset the cron | separate authorization |
| 11 | `UPLOAD_STORAGE_DRIVER`, `DO_SPACES_*`, `MAX_FILE_SIZE` | `spaces`, present, `10485760` | unchanged | — | — | — | A-6 | — | — |
| 12 | `DO_SPACES_PUBLIC_URL` | M-03 | unchanged | historical files are read by key only under an approved base | — | — | A-6 | — | — |
| 13 | `STORAGE_LEGACY_PUBLIC_URLS` | M-03 | set **only** if R-7 finds other bases | otherwise those historical files answer 404 `DOCUMENT.FILE_UNAVAILABLE` (`18` §9.2) | R-7 | S-19 | a historical document from each base opens (A-6) | remove | C |
| 14 | Start-up behaviour (`run_command`, `SKIP_MIGRATIONS`, `DATABASE_TLS_STRICT_MIGRATIONS`) | old entrypoint migrates at boot | the release entrypoint: read-only readiness, no migration. **The component's Run command must be empty** (M-01); otherwise it replaces the server start. | L-1 | M-01 | S-19 | the readiness line in the log | — (never re-enable migrations at start-up) | C |
| 15 | `PG_POOL_MAX` / `PG_POOL_IDLE_MS` / `PG_POOL_CONNECT_MS` | not shown (defaults 5 / 10000 / 5000) | unchanged | the budget fits (§2.2 item 7) | — | — | DB connections ≤ 15 in the panel | — | — |
| 16 | `DATABASE_URL` | encrypted (`defaultdb`, `sslmode=require`) | the same cluster and user, database **`tempworks_r1`**, with **`sslmode=verify-full`** (or the strict mode proven in S-04) | §3; correction 3 | S-18; row 3 | S-19 | readiness OK | re-enter the `defaultdb` URL (rebuilt from the panel's connection details) | C (C-7) |
| 17 | `FRONTEND_URL` | M-03 | the frontend origin | CORS and e-mail links | M-03 | unchanged unless absent | A-1, A-7 | — | C if changed |
| 18 | `VITE_API_URL`, `VITE_RECAPTCHA_SITE_KEY` (frontend, build-time) | M-04 | unchanged | the frontend API configuration | — | frontend build S-22 | login page loads; API calls succeed | redeploy the previous frontend commit | C |
| 19 | `JWT_ACCESS_EXPIRES_IN=8h`, `JWT_REFRESH_EXPIRES_IN=7d`, `MAX_LOGIN_ATTEMPTS=3`, `SMTP_PORT`, `PORT=8080` | as observed | unchanged. `8h` is a valid duration; shortening it is optional. The release reads `MAX_LOGIN_ATTEMPTS` from the database system setting (default 3), not from the environment. | — | — | — | — | — | — |
| 20 | Seed administrator password secret | present, encrypted | remove after go-live (the release seeds nothing at start-up) | hygiene | — | follow-up | — | re-add | separate authorization |
| 21 | Autodeploy (deploy source) | M-01 | **off** before S-19, then on or off by choice | no accidental deploy while the window is open | M-01 | S-04 | — | toggle back | C |
| 22 | Live DB **Trusted Sources** | none (open to all) | the backend app (App Platform resource) plus the operator host | F-95-01 | M-08: app resources can be added | **its own Gate C item (C-2)**, at S-04, a quiet hour. **Not part of Gate B.** | the app stays healthy; logins work; the operator host connects; another network is refused | remove the rules (back to open) within a minute | C (C-2) |

## 12. Deployment and recovery sequence (strategy B)

**Principle (correction 4).** Before the final GO (S-20), the only things that happen are the operator's controlled steps. Specifically, before GO there are:
- no user requests;
- no application process connected to `tempworks_r1`;
- no scheduler, email worker, digest, reminder or storage-purge run;
- no notification delivery;
- no storage mutation.

The production backend is **started only after GO**.
- **Maintenance mode alone is not relied on:** a maintenance page leaves instances, and their background jobs, running. The application is **archived**, which stops every instance.
- Acceptance before GO runs on an **isolated disposable copy** of the exact database that will be loaded.

### 12.1 Numbered sequence

| # | Step **[PREPARED — NOT AUTHORIZED]** | Check before moving on |
|---|---|---|
| S-01 | **SHA freeze:** RC `ff368fc` (`100` §13.8; previously `8a130bc`, `b73df95`, `9dc3a29` and `81878e7`). Any later commit must pass `git diff --quiet ff368fc <sha> -- . ':(exclude)docs'`. | Release gate green on the head that contains the RC (`100` §14.1 item 14) |
| S-02 | **Approvals:**<br>• Gates A and B complete;<br>• Gate C items C-1 – C-10 signed;<br>• every PD-95-4 company decided;<br>• the logical entry digests recorded (§10.2). | — |
| S-03 | **Rehearsal** (§8) passed, including R-T (strict TLS); timings accepted | R-T, R-4 … R-12 pass |
| S-04 | **Pre-window, T − 1 day:**<br>• (C-2) live DB **Trusted Sources**: add the backend app and the operator host. The app stays healthy; the operator host connects. Rollback: remove the rules.<br>• (C-3) storage read key, backup bucket and write key.<br>• **Pre-window full package:** `backup.sh --kind full` against the live DB and bucket, then `verify.sh`. This measures throughput and proves the keys work.<br>• (C-4) add §11 rows 4 – 5; autodeploy off; download the App Spec; confirm no overlap with the database maintenance (M-07); announce the window and the one-time sign-in.<br>• **Production TLS pre-check:** download the live cluster's CA (public) from its panel page; `psql` with `sslmode=verify-full`; `tls-check.mjs` with the live URL (`SELECT 1` and handshakes only). | old app redeployed healthy (status-quo start); package verified; TLS pre-check exit 0, or PD-95-10 decided |
| S-05 | Operator host ready (§8.1 B-1 – B-4, fresh RC checkout); the live URL entered at a hidden prompt; storage keys at hidden prompts | `git rev-parse HEAD` = RC |
| S-06 | **Window start.** Maintenance page on, if M-05 offers it (cosmetic only). **Archive** the backend app: this stops every instance, including HTTP, schedulers, the email worker, digest, reminders and purge. | panel: no running backend instance |
| S-07 | **Write, job and storage control.** The archived app was the only writer of the database and the bucket (its keys). The frontend shows maintenance or cannot reach the API. | — |
| S-08 | Connect from the operator host with `sslmode=verify-full` | — |
| S-09 | **Freeze verification and T0** on `defaultdb`:<br>• `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid();` is 0 (apart from the provider monitoring sessions identified in R-0) for 5 minutes;<br>• **W0** = `SELECT sum(n_tup_ins + n_tup_upd + n_tup_del) FROM pg_stat_user_tables;`;<br>• **O0** = bucket object count;<br>• record T0 (UTC). | 0 app sessions |
| S-10 | **T0 full package (CP-1):** `backup.sh --kind full --label pre-release-T0` (database plus every object, with the per-object manifest), then `verify.sh`, `age`-encrypt, upload to the backup bucket; note the provider point-in-time timestamp T0 | verify OK; manifest object count = O0 |
| S-11 | Re-read **W1 = W0** and **O1 = O0** | otherwise a writer exists: STOP, then abort (§12.3) |
| S-12 | Restore the T0 package's database locally (`tw_local_cutover`). Table digest (§12.5) of `defaultdb` (read-only) = table digest of `tw_local_cutover`. | identical |
| S-13 | **Preflight:** `release-migrate status` on `tw_local_cutover` | the same history rows and catalogue result as R-4. Otherwise STOP. |
| S-14 | **Migrations:** `release-migrate upgrade`, then `verify` (local-only) | 14 applied; verify OK |
| S-15 | **Permission changes** per §10.2: draft on the frozen copy; check the logical digest; apply with the new checksum; P4; administrator check | digests equal; customizations unchanged; every active company has an authorized administrator or a recorded PD-95-4 decision |
| S-16 | **CP-2:** `backup.sh --kind database --label release-U1` on `tw_local_cutover`, then `verify.sh`. This **pristine** package is what is loaded. | verify OK |
| S-17 | **Isolated acceptance** on a **disposable** restore of U1 (`tw_local_accept`): the release runs as `twapp`, outbound blocked, local storage, no mail transport; I-1 – I-8 (§12.4); then stop it and drop `tw_local_accept`. Nothing from this run is loaded. | `Schema ready` (expected 27); I-1 – I-8 pass |
| S-18 | **Load:** `restore.sh <U1> --target-url "<cluster>/tempworks_r1?sslmode=verify-full" --create-db --no-owner`. Then:<br>• table digest of `tempworks_r1` = table digest of `tw_local_cutover`;<br>• record **Wr** (write counters of `tempworks_r1`);<br>• re-read **W2 = W0** on `defaultdb`, which is untouched. | digests equal; W2 = W0 |
| S-19 | **Configuration** (app still archived):<br>• source = the RC commit on the deploy branch;<br>• §11 row 16 (`DATABASE_URL` → `tempworks_r1` with the `sslmode` proven in S-04);<br>• row 3 (`DATABASE_CA_CERT`);<br>• row 2 (remove `NODE_TLS_REJECT_UNAUTHORIZED`);<br>• row 1 (`NODE_ENV=production`);<br>• row 6 (rotation);<br>• row 13 if needed;<br>• confirm row 14 (empty run command).<br>If the spec cannot be edited while archived (M-05), see §12.2 point 3. | spec saved, **not yet deployed** |
| S-20 | **FINAL GO / NO-GO** (product owner, C-8). Criteria:<br>• S-09 – S-19 passed;<br>• W and O counters unchanged;<br>• digests equal;<br>• isolated acceptance passed;<br>• strict TLS pre-check passed (or a PD-95-10 exception explicitly approved);<br>• every PD-95-4 company decided;<br>• T0 package verified.<br>**NO-GO = abort with no loss** (§12.3). | written decision with time |
| S-21 | **After GO only:** deploy / un-archive the backend | Active; **both** instances log `Schema ready: <n> migrations verified …`; no `AuthConfig`, `SchemaReadiness` or TLS error |
| S-22 | **Frontend:** deploy the RC commit in the same window (`26` §2), with the build variables unchanged | Active |
| S-23 | Read-only checks, creating no test data: no restart loop for 10 min; DB connections ≤ 15; the login page loads | — |
| S-24 | Lift maintenance: users are admitted | — |
| S-25 | **Post-GO acceptance** A-1 – A-8 (§12.4) with real accounts. Test records are clearly labelled and removed. | pass |
| S-26 | T + 24 h: a CP-3 package of `tempworks_r1`; watch DB memory and CPU; start the §13 follow-ups as separate authorizations | — |

### 12.2 Old application and new schema

1. **The old image never connects to `tempworks_r1`.** Its start sequence migrates and runs 211 statements (F-95-04). It only ever sees `defaultdb`, which is never upgraded.
2. **All old instances, and with them their writes, jobs and notifications, stop before T0** (S-06). This is proven by S-09 / S-11: zero sessions, plus unchanged database write counters and bucket object count.
3. **If Archive is not available** (M-05), or the spec cannot be edited while archived, the freeze mechanism is **unresolved**, and that is a RELEASE_BLOCKER. Options, decided after the rehearsal:
   - (a) temporarily remove the backend component from the spec; the downloaded spec restores it;
   - (b) deploy the release to a **new** app, with the domain moved at GO.

   A maintenance page alone does **not** satisfy point 2.
4. **"Rollback unavailable" (F-95-08):** recovery never relies on the provider's rollback button. The old application is redeployed from commit `1a0280f` with the saved spec. Its Dockerfile pins the base image by digest.

### 12.3 Recovery matrix

| Situation | Kind | Action | Data |
|---|---|---|---|
| NO-GO at S-20, or any failure in S-06 – S-19 | **abort** | Restore the saved spec: old source, `DATABASE_URL` on `defaultdb`, previous NODE_ENV. Un-archive. Resuming service on `defaultdb` is the product owner's abort decision. | **no loss:** `defaultdb` untouched (W0 = W2); `tempworks_r1` was never used by an application |
| S-21 fails to start (readiness, AuthConfig or TLS) and **Wr is unchanged** | **abort** (as above) | archive; saved spec | no loss: no instance ever ran |
| After GO: functional defect | **roll-forward (preferred)** | a fix on top of the RC (`18` §5), or maintenance mode until it is deployed | none |
| After GO: configuration error | **config rollback** | revert the specific §11 row. Re-enabling insecure TLS is a PD-95-10 decision. | none |
| After GO: database corruption or operator error | **DB recovery** | provider point-in-time restore of the cluster to a moment before the incident, into a new cluster; repoint `DATABASE_URL` | **every change after that moment is lost.** Reconstruction from the damaged database is best-effort only (see the next row). |
| After GO: return to the pre-release state | **emergency only** (PD-95-6) | the old build on `defaultdb`, with a named security sign-off (`18` §5: the old build is the vulnerable path) | **Not lossless, and not made lossless by any export.** Everything after T0 is absent from `defaultdb`:<br>• inserts, updates and **deletions**;<br>• **relationship changes** (memberships, assignments, contract and document links, workflow moves);<br>• **financial changes** (transactions, bulk batches, payroll locks);<br>• permission change sets;<br>• **storage mutations**: objects uploaded after GO are orphaned in the bucket, and objects deleted after GO are purged after the 24 h grace, so they are recoverable only if they existed at T0 (from the T0 package);<br>• **external side effects** that cannot be undone: e-mails and notifications sent, documents downloaded, applicants contacted.<br>`createdAt` / `updatedAt` exports miss deletions and many relationship changes, so they are **not** a reconciliation method. Any re-entry is a manual, business-led process with no completeness guarantee. **Roll-forward remains the preferred post-GO strategy.** |
| Storage problem | **storage recovery** | objects as of T0: restore from the T0 package into a recovery bucket (`restore.sh --storage-target-bucket`, RR-01 ACLs, per-object verification). Objects after T0 exist only in the live bucket. | as stated |
| Schema needs a correction after GO | **roll-forward** | a new reviewed migration through the release tool, on a copy first; never an edit of an applied migration | none |

### 12.4 Acceptance tests

**Isolated, before GO** (R-9, S-17; copy-local test logins; no mail, no files):

| # | Test | Expected |
|---|---|---|
| I-1 | Sign in as a company System Admin | works |
| I-2 | Employees, applicants, workflow board, contracts: lists and counts | equal to the pre-upgrade counts |
| I-3 | Company → members as that administrator (CS-T1) | allowed |
| I-4 | A user of another company sees no data of the first | isolated |
| I-5 | A Read Only user, if CS-T3 was applied | logs, users and settings refused |
| I-6 | Bulk finance or payroll lock by a non-holder; by a CS-T5 holder | refused; allowed |
| I-7 | One scheduler tick | outbox rows created, nothing delivered (no transport, outbound blocked) |
| I-8 | Logs | no `AuthConfig` or `SchemaReadiness` error |

**After GO** (product owner, phone browser, real accounts):

| # | Test | Expected |
|---|---|---|
| A-1 | Sign in (2FA if enabled) | works; the earlier session was ended once (`18` §2) |
| A-2 | Main lists | data present |
| A-3 | Preview and download one document | works; `Cache-Control: private, no-store` |
| A-4 | Upload a labelled test document, then delete it | stored; object private (its public URL → 403) |
| A-5 | Public apply page, with a labelled test applicant that is then deleted | stored; documents accepted |
| A-6 | One historical document from each base found by R-7 | opens |
| A-7 | Password-reset e-mail to the product owner's own account | received over verified TLS; links point at the frontend |
| A-8 | Logs, 15 min: scheduler and outbox ticks; no repeated sends; no TLS warning | clean |

### 12.5 Table digest (read-only; the drill C11 method)

```bash
digest() { psql "$1" -XAtc "SELECT format('SELECT %L||'':''||count(*)||'':''||coalesce(md5(string_agg(x::text,''|'' ORDER BY x::text)),''-'') FROM public.%I x;', relname, relname) FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY relname" | psql "$1" -XAt; }
digest "$A" > a.txt; digest "$B" > b.txt; diff a.txt b.txt && echo IDENTICAL
```

## 13. Issue classification

| Issue | Class | Resolved by |
|---|---|---|
| Unknown production migration history, catalogue and checksums (items 3 – 6, 35) | **RELEASE_BLOCKER** | R-4 (Gate B) |
| Restorable pre-release database backup not demonstrated | **RELEASE_BLOCKER** | R-2 / R-3, then CP-1 |
| Freeze mechanism (Archive, and editing the spec while archived) unconfirmed | **RELEASE_BLOCKER** | M-05; proven in the window by S-09 / S-11. Fallback: §12.2 point 3. |
| Operator host / terminal | **RELEASE_BLOCKER** | Gate B (§8.1) |
| Permission compatibility on real grants; companies without an administrator (items 11, 23 – 33, 36) | **RELEASE_BLOCKER** | R-6, then PD-95-4 decisions |
| Recoverable backup of documents and uploads (or a verified equivalent) | REQUIRED_BEFORE_CUTOVER | S-04 pre-window package, S-10 T0 package |
| Strict TLS rehearsed (R-T) and pre-checked on the live cluster (S-04) | REQUIRED_BEFORE_CUTOVER | Gate B, then Gate C |
| `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET` present | REQUIRED_BEFORE_CUTOVER | S-04 |
| Component run command empty; autodeploy off; spec backup | REQUIRED_BEFORE_CUTOVER | M-01, S-04 |
| Live DB Trusted Sources (F-95-01) | REQUIRED_BEFORE_CUTOVER | its own Gate C item (C-2), S-04; **not** part of Gate B |
| Window not overlapping the database patch (F-95-09) | REQUIRED_BEFORE_CUTOVER | M-07 |
| `STORAGE_LEGACY_PUBLIC_URLS` decision | REQUIRED_BEFORE_CUTOVER | R-7 |
| Freeze; T0 full package; upgrade; change sets; load; verified TLS (`DATABASE_CA_CERT`, removal of `NODE_TLS_REJECT_UNAUTHORIZED`); `NODE_ENV=production`; JWT rotation; GO before the backend starts; backend and frontend in one window | REQUIRED_DURING_CUTOVER | §12 |
| Scheduled app backups (F-95-07) | POST_DEPLOYMENT_FOLLOW_UP (high) | a separate authorization |
| SEC-16 conversion of historical objects; CDN invalidation (G-O-10/12) | POST_DEPLOYMENT_FOLLOW_UP | a separate authorization. The release does not worsen today's exposure, and new uploads are private. |
| Storage classification and bucket policy (items 19 – 21) | POST_DEPLOYMENT_FOLLOW_UP | needed for SEC-16 |
| Narrow the application database role; read-only role (F-95-05, P-90-2) | POST_DEPLOYMENT_FOLLOW_UP | — |
| Historical data remediation (G-O-05/07/08) | POST_DEPLOYMENT_FOLLOW_UP | reported in R-4 |
| `defaultdb` | **preserved**: no modification and no automatic deletion (PD-95-7) | — |
| Remove the seed admin password secret | OPTIONAL_IMPROVEMENT | — |
| Toolkit equivalent-revisions list (§1) | OPTIONAL_IMPROVEMENT | — |
| Pool tuning, resize, PgBouncer, replicas (F-95-10) | OPTIONAL_IMPROVEMENT | only with evidence |
| The 52,222 zero-row `system_backups` UPDATEs and the hot COUNT(*) | OPTIONAL_IMPROVEMENT | collection period unknown; not a correctness issue |
| PD-95-1 – PD-95-10; BD-02; BD-09; BD-44 (trust proxy, shared store) | PENDING_BUSINESS_DECISION | BD items do not block the release when the current values are kept |

## 14. Final preparation report (revision 2)

1. **Release candidate SHA:** `1ea5ed18c36c9c74b25498e0e597a69f5799cfe4`. The documentation heads `d928ec6` and this revision have identical non-docs trees. CI was green on `d928ec6`.
2. **Confirmed production facts:** §2.1 (F-95-01 – F-95-10); the PO-EVIDENCE rows of §6.1.
3. **Remaining mandatory evidence:**
   - M-01 – M-10;
   - R-T, R-4, R-6, R-7 on the restored copy;
   - backup restorability (R-2 / R-3);
   - the storage package (S-04 / S-10).
4. **Minimum blockers:** the five RELEASE_BLOCKER rows of §13, resolved through Gates A and B.
5. **Product-owner approvals needed:**
   - Gate A (read-only);
   - Gate B (isolated rehearsal only);
   - Gate C items C-1 – C-10;
   - decisions PD-95-1 – PD-95-10.
6. **Backup procedure:** §7. A T0 **full** package (database plus every object, per-object SHA-256, verified, `age`-encrypted off-host) and the provider point-in-time timestamp. `defaultdb` is preserved.
7. **Rehearsal procedure:** §8. Operable from a phone browser console; strict TLS rehearsed; no live resource touched; destroyed after.
8. **Migration sequence:** §9. H1 – H13 verified, then R1 – R14 in order, each in its own transaction, with the unchanged local-only tool on the frozen copy.
9. **Permission cutover:** §10. Logical entries approved in Gate C; a target-specific checksum drafted on the frozen state; administrator decisions explicit.
10. **Configuration table:** §11. Verified TLS before users are admitted.
11. **Backend / frontend order:** database loaded and verified, then configuration, then **GO**, then backend, then frontend, all in one window.
12. **Rollback and DR:** §12.3. Before GO, abort with no loss. After GO, roll-forward. Returning to the pre-release state is explicitly lossy and emergency-only.
13. **Acceptance tests:** I-1 – I-8 (isolated, before GO); A-1 – A-8 (after GO).
14. **Shortest safe path:** §15.
15. **Next practical action for the product owner:** perform the ten read-only phone checks M-01 – M-10 (§6.3) and send back only the names and yes/no answers they ask for.

## 15. Short execution checklist

**Gate A — read-only phone checks** (product owner, about 15 minutes; no change)
- [ ] M-01 Source, branch, autodeploy, **run command empty**
- [ ] M-02 Active commits (backend, frontend); frontend placement
- [ ] M-03 Environment variable names and presence; non-secret flag values
- [ ] M-04 Frontend variable names
- [ ] M-05 **Archive** and maintenance availability
- [ ] M-06 Backups and point-in-time restore
- [ ] M-07 Database patch date
- [ ] M-08 Databases list; "Apps" as a trusted source (change nothing)
- [ ] M-09 Bucket settings: file listing, CDN, CORS
- [ ] M-10 App Spec downloadable

**Gate B — isolated rehearsal** (separate authorization; nothing live is changed)
- [ ] Droplet and console; B-1 – B-4; read-only deploy key
- [ ] Copy cluster from the provider backup (trusted source = droplet); B-5
- [ ] R-T strict TLS
- [ ] R-2 / R-3 dump, verify, local restore; delete the copy cluster
- [ ] R-4 assessment and preflight (`90` table)
- [ ] R-5 upgrade and verify
- [ ] R-6 change sets, logical entries, companies without an administrator
- [ ] R-7 URL bases
- [ ] R-8 / R-9 / R-10 isolated start, acceptance, notification volume
- [ ] R-11 / R-12 integrity and timings
- [ ] R-13 destroy everything; bring back the sanitized summary

**Between Gate B and C** (product owner)
- [ ] PD-95-1 – PD-95-10 decided; every PD-95-4 company decided; logical entry digests approved

**Gate C — production cutover** (separate authorization, items C-1 – C-10)
- [ ] T − 1: Trusted Sources (C-2); storage keys and bucket (C-3); pre-window full package; secrets, autodeploy off, spec backup (C-4); live TLS pre-check
- [ ] S-06 Archive (not only maintenance)
- [ ] S-09 / S-11 zero sessions; W and O counters unchanged
- [ ] S-10 T0 full package verified and stored
- [ ] S-12 – S-15 local restore (digest equal); preflight; upgrade; change sets (logical digest equal); administrators
- [ ] S-16 / S-17 U1 package; isolated acceptance on a disposable copy
- [ ] S-18 load into `tempworks_r1`; digest equal; `defaultdb` untouched
- [ ] S-19 configuration with verified TLS (not deployed)
- [ ] **S-20 GO / NO-GO.** NO-GO = abort with no loss.
- [ ] S-21 – S-25 backend, frontend, read-only checks, admit users, A-1 – A-8
- [ ] S-26 T + 24 h package; follow-ups each separately authorized

**Stop.** This document authorizes nothing. Each gate needs its own explicit operational authorization.
