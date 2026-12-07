# 95 — Final Production Deployment Runbook (preparation only)

**Date:** 2026-12-07. **Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged).
**Authority:** deployment **preparation only**. The P7B-READ-ONLY authorization stays valid within its original boundaries. Every other pending decision stays pending.
**Nothing in this document has been executed against production.** No setting, credential, grant, migration, backup, restore, storage ACL or CDN was touched. No production credential reached this repository, this session or CI.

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

## 1. Release identity

| Fact | Value | Marker |
|---|---|---|
| Release candidate (code) | `1ea5ed18c36c9c74b25498e0e597a69f5799cfe4`. Later commits on the branch are documentation only. A later commit qualifies as the RC only if `git diff --quiet 1ea5ed1 <sha> -- . ':(exclude)docs'` succeeds. | VERIFIED (CI green, 17 gate steps) |
| Deployed backend | `1a0280fc614f187a886001e6b44f0248120d24d4`, last deployed 2026-11-01 | PO-EVIDENCE |
| Relation to the original baseline `63527e88…` | `1a0280f` is the **parent** of the baseline. The single commit between them changes only the frontend (`DatabaseBackup.tsx` and two locale files). `git diff --quiet 1a0280f 63527e88 -- backend` passes, so the backend is identical. | VERIFIED |
| Distance to the RC | `1a0280f..1ea5ed1` = 255 commits. It is an ancestor, with no divergence. | VERIFIED |
| Deployed frontend commit | unknown | UNVERIFIED (check M-02) |
| Engineering evidence on the RC | 840 security tests (837 PASS, 3 OBSERVED); Profile B 98/98; browser 122/122; static 27/27; NC 20/20; permission safety 21/21; legacy 22/22; backup / restore 11/11; private storage 5/5; toolkit 14/14; 0 TypeScript errors; all 26 customer requirements verified locally | VERIFIED. **Not repeated here** |

**Phase 7B toolkit note.** The toolkit's `BASELINE_REVISION` is `63527e88…`, but production runs `1a0280f`. As written:
- item 1 evaluates `1a0280f` as an unknown revision, which is a FINDING;
- item 29(a) degrades to an APPROXIMATION.

Both are explained by the verified backend identity above. The reviewer records that explanation, and **no code change is made**. An optional toolkit change, an equivalent-revisions list, is listed in §13 as OPTIONAL_IMPROVEMENT.

## 2. Production facts and what they change

### 2.1 Confirmed findings (from the product owner's evidence)

| Id | Finding | Consequence for this runbook |
|---|---|---|
| F-95-01 | The database accepts connections from **all sources**: no trusted sources are configured | Restrict it to the backend app and the operator host (§11 row 22). The change must not interrupt the app, administration or backups. |
| F-95-02 | `NODE_ENV=development` | Set `production` in the cutover (§11 row 1) |
| F-95-03 | `NODE_TLS_REJECT_UNAUTHORIZED=0`. The deploy log shows Node's warning. | A staged TLS transition (§11 rows 2 – 3). It is not combined with the cutover. |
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

## 3. The chosen cutover strategy: parallel-database cutover

Two strategies were compared:

| | **A. In-place upgrade** (`69` §6 default) | **B. Parallel-database cutover (recommended)** |
|---|---|---|
| Where migrations run | on the production database `defaultdb` | on a **local loopback copy** of the frozen production dump, on the operator host |
| Tool changes needed | **yes**: a production execution mode for `release-migrate` and `permission-admin` (design OPS-EXEC-01, §9.6). Implementation, review and tests are needed under a separate authorization. | **none**. The existing local-only guards are used exactly as designed and are not weakened or bypassed. |
| Production database during the window | modified in place | `defaultdb` is **left untouched**. The upgraded copy is loaded into a **new database** (`tempworks_r1`) on the same cluster. |
| Abort before go-live | restore the T0 backup (DB recovery) | point back to the untouched `defaultdb` and restart the old app. **No restore and no data loss.** |
| Downtime | shorter (migrations only) | longer: dump + local restore + migrate + dump + load. The size is measured in the rehearsal. The data is under 1 GiB (disk 7 – 8 % of 10 GiB). |
| Rehearsal equals cutover | partly | **yes**: the cutover repeats the rehearsal on a fresh frozen dump |

**Recommendation: B.** It needs no new code, keeps the original database intact as the safest rollback target, and makes the rehearsal an exact dress run.
- **Choose A only if** the rehearsal shows the B timings exceed the agreed downtime. A also requires OPS-EXEC-01 to be authorized and implemented first.
- **Forbidden in both:**
  - an SSH tunnel or port-forward that makes the production database look like loopback;
  - `--allow-db` misuse;
  - any local edit of the tool guards.

## 4. Approval gates (four)

| Gate | What the product owner approves | Executes | Changes production? |
|---|---|---|---|
| **A — Panel facts and decisions** | Nothing new. Ten read-only phone checks (M-01 – M-10, §6.3), under P7B-READ-ONLY, plus the decisions in §5 | Product owner, on a phone, about 15 minutes | no |
| **B — Isolated rehearsal and network restriction** | (1) a temporary **rehearsal host** (a DigitalOcean droplet, FRA1, operated from the browser console) with read-only access to the repository; (2) a **copy** of the production database made from the provider's backup into a temporary cluster, then dumped to the host's local PostgreSQL; (3) §8 run on that copy; (4) the DB **trusted-sources** restriction (F-95-01). Everything temporary is destroyed afterwards. | Operator (the product owner from the phone's browser console, or a delegate with a computer) | only the trusted-sources rule; everything else is isolated |
| **C — Cutover** | the window; the freeze; the T0 backup; the upgrade; the change sets (by checksum); the configuration of §11; deploying backend and frontend; making the RC the deployed source; the go / no-go criteria; who may decide rollback | Operator plus product owner | yes |
| **D — Follow-ups** (later, each small) | TLS stage 2, scheduled backups, SEC-16 conversion, CDN, BD-44, retiring `defaultdb` | — | yes, separately |

Merging PR #1, changing `main`, and any production change happen only under **Gate C** (and D).

## 5. Decisions needed (pending, not converted into approvals)

| Id | Decision | Recommendation | Blocks |
|---|---|---|---|
| PD-95-1 | Strategy B (parallel database) or A (in-place, requires OPS-EXEC-01) | B | Gate C |
| PD-95-2 | Holders of `finance:bulk-create` and `attendance:lock` (CS-T5, `91` §4) | name the roles or the users. "None" is valid: the functions then stay refused. | CS-T5 only; not the release |
| PD-95-3 | Which CS-T1 – CS-T4 templates apply at cutover | all four, as reviewed on the rehearsal copy. CS-T3 removes six Read Only permissions: review the holders first. | the functions they unlock |
| PD-95-4 | Companies without an administrator after CS-T1 (`88`, PD-REV082-01 recovery) | accept as a recorded existing deficiency at cutover, then fix by a named-holder change set | no |
| PD-95-5 | BD-02 values: `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_*`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | **keep the current effective values** (M-03). The decision itself stays BD-02. | no |
| PD-95-6 | Emergency return to the pre-release production state after go-live. This means the old build on the old database, which loses post-go-live writes unless they are re-entered, and the old build is the vulnerable path of `18` §5. | approve it in advance as **emergency-only**, by the product owner with a named security sign-off. The default stays roll-forward. | the rollback text of Gate C |
| PD-95-7 | Retention of `defaultdb` after go-live, kept unused as the frozen pre-release copy | keep 14 days, then drop under Gate D | no |
| PD-95-8 | Rotate `JWT_SECRET` and `JWT_REFRESH_SECRET` at cutover. Every session ends anyway (`18` §2), so rotation costs nothing and removes the unknown about whether the current values pass the new validation. | rotate | no |
| PD-95-9 | Off-host location and encryption of the T0 package (§7) | a new **private** bucket used only for backups. The archive is encrypted with `age` before upload, and the passphrase is held offline by the product owner. | Gate C |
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

1. Gate A: M-01 – M-10, and decisions PD-95-1, PD-95-3, PD-95-6, PD-95-8 and PD-95-9.
2. Gate B: the rehearsal of §8. Its output gives items 3 – 7, 10 – 18 and 23 – 36, the timings, and the drafted change sets.
3. Gate B: the trusted-sources restriction (F-95-01).
4. Gate C: secrets in place (§11 rows 4 – 6); the cutover of §12.

Everything else in §13 is either a follow-up or optional.

## 7. Pre-deployment recovery package

### 7.1 Contents

| Component | How it is captured | Integrity | Location | Restore procedure |
|---|---|---|---|---|
| Database at T0 (frozen) | `scripts/dr/backup.sh --kind database` on the operator host, against `defaultdb`, **after** the freeze (S-09) | `MANIFEST.json` plus `CHECKSUMS.sha256` (SHA-256 per file); `verify.sh` (checksums and `pg_restore --list`) | operator host (0600 / 0700), then an `age`-encrypted copy in the private backup bucket (PD-95-9) | `restore.sh <pkg> --target-url <url> --create-db --no-owner` into an **empty** database, then repoint `DATABASE_URL` |
| Database, provider side | the provider's point-in-time restore at time **T0**: restore to a new cluster (if M-06 confirms it) | provider-managed | DigitalOcean | panel → Restore from backup → time T0 → new cluster → repoint |
| The untouched `defaultdb` itself (strategy B) | not modified by the cutover | write counters W0 = W1 (S-09, S-18) | production cluster | point `DATABASE_URL` back to it |
| Documents and uploads (Spaces) | **object manifest** at T0: count, total size and per-object size and ETag. Keys are stored only as SHA-256 hashes. A full mirror (`backup.sh --kind full`, `spaces-sync.mjs`) is **optional** before cutover, because the release does not modify or delete existing objects (purge acts only on queued deletes after a 24 h grace). It is **required before SEC-16**. | manifest checksum | operator host and backup bucket | not needed for the release. If a full mirror exists: `restore.sh … --storage-target-bucket` (RR-01 ACLs) |
| App spec and configuration | App Spec download (M-10). Secrets appear only as `EV[…]` ciphertexts, which restore only within the same app. Plus a **variable-name list** with non-secret values. | file SHA-256 | product owner's phone storage and the backup bucket | re-apply the spec in the panel, then re-enter any changed secret |
| Backend revision | `1a0280f` (deployed); RC `1ea5ed1` | Git | repository and deploy source | deploy the commit from source. The Dockerfile at `1a0280f` pins the Node base image by digest and installs from the lockfile. |
| Frontend revision | from M-02 | Git | repository | redeploy that commit |
| Migration history | inside the database dump (`_prisma_migrations`), plus the `release-migrate status` evidence JSON from the copy | evidence SHA-256 | operator host | comes back with the database |
| Role grants and memberships | inside the dump. The P4 report before and after, plus the grant fingerprint. | fingerprint | operator host | comes back with the database. **Never** run `db:sync-permissions` (except as the read-only report) or `prisma db seed` after a restore (`69` §6, REV-078). |
| Notification state | inside the dump (outbox, digest runs, dedup ledger, mutes). The email outbox is not replayed by the old app. | — | — | comes back with the database. After a restore to T0, some notifications may be sent twice (at-least-once, `56` §7). That is accepted. |

### 7.2 Dependencies and downtime

- **Dependencies:**
  - the operator host, with PostgreSQL 18 client and server, Node 22, and a checkout of `1ea5ed1`;
  - trusted-sources access from that host;
  - `age`;
  - the private backup bucket and a write-only key for it (PD-95-9).
- **Estimated downtime:** **unknown until the rehearsal measures it.** Planning envelope: freeze and verification 10 min, T0 dump, local restore, upgrade and change sets, dump and load, backend build and rollout 10 – 20 min, frontend 5 min, acceptance 30 min. **Book a four-hour window.** The rehearsal (R-12) replaces this with measured times.

## 8. Isolated upgrade rehearsal (Gate B; replaces `75` §5)

**Full staging is not indispensable.** A smaller isolated environment is enough:
- one temporary droplet with a **local** PostgreSQL 18;
- the release run on loopback;
- outbound network blocked while the app runs.

The provider-side copy (a temporary cluster restored from the managed backup) is used only to make the dump, so production is never read for the rehearsal.

**Isolation rules:**
- no connection to the production database or the production bucket;
- `RESEND_API_KEY` and `SMTP_*` are unset;
- `UPLOAD_STORAGE_DRIVER=local`;
- the host firewall denies outgoing traffic except loopback while the app runs;
- locally generated throw-away secrets;
- no production credential in CI or in this repository;
- raw output stays on the host. Only a sanitized summary leaves it: counts, statuses, checksums and timings, with no personal data.
- The host and the temporary cluster are **destroyed** at the end.

| Step | Action **[PREPARED — NOT AUTHORIZED]** | Pass criterion |
|---|---|---|
| R-0 | Panel: create the droplet (FRA1, Ubuntu LTS, ≥ 2 vCPU / 4 GB); give it **read-only** repository access (a deploy key); create a temporary cluster from tempworks-db via **Restore from backup** (the newest backup); trusted source = the droplet only | the copy cluster is online |
| R-1 | Host: install Node 22 and PostgreSQL 18 (PGDG; see `deploy/provision-postgres-client-18.sh` for the client); `git clone` and then `git checkout --detach 1ea5ed18c36c9c74b25498e0e597a69f5799cfe4`; `cd backend && npm ci` | `git rev-parse HEAD` equals the RC; `pg_dump --version` is 18 |
| R-2 | Dump the copy cluster: `read -rs DATABASE_URL; export DATABASE_URL` (typed at a hidden prompt), then `bash scripts/dr/backup.sh --kind database --label rehearsal --no-tar`, then `bash scripts/dr/verify.sh <pkg>` | verify OK; **time recorded** |
| R-3 | Local restore: `bash scripts/dr/restore.sh <pkg> --target-url postgresql://<local-user>@127.0.0.1:5432/tw_local_rehearsal --create-db --no-owner`. Then **delete the temporary cluster**. | restore OK; time recorded |
| R-4 | Read-only assessment on the copy: the toolkit `db` step (`phase7b-readonly/README.md`) with a local read-only role created on the copy; then `node scripts/release/release-migrate.mjs status --db=postgresql://…@127.0.0.1:5432/tw_local_rehearsal --local-only --release-sha=1ea5ed18c36c9c74b25498e0e597a69f5799cfe4 --evidence=ev/status.json` | items 3 – 7, 10 – 18, 23 – 35 produced. **Doc `90` decision table:** H1 – H13 OK and R absent → continue. Anything else → stop and write a repair proposal (no history rewrite). |
| R-5 | `release-migrate.mjs upgrade …` (same arguments), then `release-migrate.mjs verify …` | 14 migrations applied, each in its own transaction; verify OK; time recorded per migration |
| R-6 | Permissions on the copy: `permission-admin.mjs register` (P2), then `report --out=ev/p4-before.json`, then `draft` CS-T1 – CS-T5 per PD-95-2/3 (`--approval-ref=GATE-C-pending`), then `apply` each with its checksum, then `report --out=ev/p4-after.json`; then toolkit Q-29 | P2 grants nobody; custom grants and revocations unchanged (P4 before = after outside the change-set entries); **every active tenant has ≥ 1 administrator** after CS-T1, or is listed under PD-95-4 |
| R-7 | `SELECT DISTINCT` of the base URL of `documents."fileUrl"` (and the other URL columns of `18` §9.2), on the copy | the list of bases. Any base other than `DO_SPACES_PUBLIC_URL` → `STORAGE_LEGACY_PUBLIC_URLS` (§11 row 13) |
| R-8 | Firewall: `ufw default deny outgoing` plus allow `lo`. Start the release: `npm run build`, then `env -i PATH="$PATH" NODE_ENV=production DATABASE_URL=<loopback> JWT_SECRET=$(openssl rand -base64 48) …(four distinct generated secrets) UPLOAD_STORAGE_DRIVER=local PORT=8080 node dist/src/main.js` | log `Schema ready: <n> migrations verified …` (expected 27 history rows); no AuthConfig error; it listens |
| R-9 | Smoke on the copy, with `curl` or a browser over an SSH tunnel to the droplet. Use test logins set on the copy only (copy-local password resets; the copy is destroyed). Run acceptance tests A-1 – A-12 of §12.4 that need no mail or files. | as §12.4 |
| R-10 | Notification first-run volume: after one scheduler tick, count the outbox rows created (no mail is sent) | the count is recorded, and the product owner accepts it, or plans the window so that the first digest (08:00 Europe/Bratislava) is expected |
| R-11 | Integrity: exact row counts per table before R-5 and after R-6, compared | only the deltas the migrations document (`65`, `69`) |
| R-12 | Timings summary: R-2, R-3, R-5, R-6, plus a dump and load of the upgraded copy into a second local database (the stand-in for S-17 / S-18) | the measured downtime replaces §7.2 |
| R-13 | Destroy: stop PostgreSQL, **destroy the droplet** (disk included), remove the deploy key, confirm the temporary cluster is deleted | nothing is left |

**Evidence brought back** (sanitized, via the product owner):
- item statuses;
- the `release-migrate` status, upgrade and verify JSON, which hold names and checksums only;
- P4 counts and fingerprints;
- the drafted change sets: entries plus checksum. They contain role and permission names, no personal data.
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

After the upgrade, history holds these 27 rows, and the catalogue equals `expected-schema.json`. The release readiness check verifies both at every start.

### 9.3 Compatibility, transactions and locks

- **Order:** strictly R1 → R14, the manifest order. `upgrade` refuses until H1 – H13 are recorded with the approved checksums.
- **R1** replays the startup DDL consolidation (162 KEEP, 16 REPLACE, 1 EXCLUDED: the destructive phantom-photo DELETE S081 is **not** run). It is forward-only.
- **Transactions:** each migration runs in its own verified transaction, under the session advisory lock `tempworks.release-migrate` (`RELEASE_LOCKED` if it is already held). The preflight is re-checked under the lock (`PREFLIGHT_CHANGED`).
- **Locks:** DDL takes table locks. In strategy B this happens on the operator host's copy, so there is no contention. In strategy A the app is stopped, so there is no contention either.
- **Old app on the new schema: never.** The old start sequence would run `prisma migrate deploy` and the 211 statements, including the 16 replaced forms and S081, against the upgraded catalogue. Mixed versions are unsupported (`69` §4.4).

### 9.4 Failure, retry and roll-forward

- **A failed migration rolls back its own transaction.** The earlier migrations stay recorded.
- Fix the cause, re-run `upgrade`, and it continues from the first unrecorded migration.
- **In strategy B**, a failure anywhere before S-18 needs no recovery: production `defaultdb` was never touched. Abort (§12.3 row 1), or fix the copy and re-run from S-12 within the window.
- **Reconciliation prerequisites:** the doc `90` decision table must give "H1 – H13 OK, R absent" on the T0 copy. The rehearsal result must equal the window result: the same history rows and the same catalogue comparison result. Otherwise stop.

### 9.5 Backup checkpoints

| Checkpoint | When | What |
|---|---|---|
| CP-0 | M-06 | the newest provider backup exists |
| CP-1 | S-10 | the T0 package (verified), its encrypted off-host copy, and the provider point-in-time timestamp T0 |
| CP-2 | S-17 | the upgraded-copy package U1 (verified), which is exactly what is loaded |
| CP-3 | after go-live, plus 24 h | the first scheduled backup or a manual package of `tempworks_r1` (Gate D) |

### 9.6 OPS-EXEC-01: production execution mode (design only; needed only for strategy A)

**Not implemented. It needs a separate authorization** for development, review and tests. Its design:

1. A new flag, `--production-target`. It is mutually exclusive with `--local-only` and is never the default. `install` is refused in this mode, so only `status`, `upgrade` and `verify` run.
2. The URL is read from a hidden prompt or a file descriptor, never from argv. The flag requires `sslmode=verify-full` together with the CA (`PGSSLROOTCERT`).
3. Required arguments:
   - `--approval-ref`;
   - `--expect-database=<name>`;
   - `--expect-preflight-sha256=<status hash from the rehearsed T0 copy>`, refused if the live preflight differs;
   - `--release-sha` equal to the checked-out HEAD (existing).
4. **Freeze guard:** it refuses while any client backend other than itself (and the provider's own monitoring sessions) is connected to the database.
5. `permission-admin apply --production-target`:
   - re-drafts read-only against production;
   - requires **identical entries and grant fingerprint** to the approved, rehearsed change set (the database OID legitimately differs);
   - then applies under the existing advisory lock.
6. Evidence JSON (names, checksums, timings) and its own negative controls.

## 10. Permission cutover

1. **No automatic defaults and no reset.** Releasing changes only permission **definitions** (P2, which grants nobody). Every grant or revocation goes through a reviewed, checksummed change set (`82` §3).
   - `db:sync-permissions` (except as the read-only report), `prisma db seed` and the retired writers are never run.
   - `restore.sh --no-owner` affects only PostgreSQL object ownership, not application grants: the "role sync" mentioned in the script's help text must **not** be run (REV-078).
2. **Preserved by construction:** custom grants, recorded and unrecorded revocations, custom roles, agency overrides and memberships. P4 before and after the cutover shows them unchanged except for the approved entries (R-6, S-15).
3. **Changes that need approval before deployment** (by checksum, in Gate C), drafted on the rehearsal copy (R-6) and re-drafted identically on the T0 copy (S-15):

   | Change set | Entries | Effect if not applied |
   |---|---|---|
   | CS-T1 | GRANT System Admin `tenants:manage-members` | membership administration refused; **no company has an administrator** under the release rules (PD-REV082-01) |
   | CS-T2 | company-profiles to System Admin (CRUD) and read to HR Manager, Compliance Officer, Finance | company profiles refused |
   | CS-T3 | REVOKE six Read Only permissions | Read Only keeps its pre-release access |
   | CS-T4 | role completions (`91` §2) | the D-02 functions stay refused for those roles |
   | CS-T5 | named holders of `finance:bulk-create` / `attendance:lock` | bulk finance and payroll lock refused |

   Entries whose `expectedPrevious` differs on the observed state are removed or re-classified. None is applied automatically.
4. **Every active tenant keeps an administrator.** This is checked after CS-T1, on the copy, before loading (S-15), and again after go-live (A-6). After CS-T1, global revocations that would leave a company without an administrator are refused by the code. A company with 0 administrators **before** CS-T1 is an existing deficiency (PD-95-4). It is reported and never auto-remediated.
5. **Verified against actual production grants:** the drafts bind to the P4 grant fingerprint of the T0 copy. That copy is the production state at freeze time.
6. The permission tools stay **local-only** in strategy B. Strategy A needs OPS-EXEC-01 (§9.6) and its separate authorization.

## 11. Configuration transition table

Secret values are **never** written here, requested in chat, or copied anywhere other than the provider's encrypted variable field. Secrets are generated by the product owner with a password-manager generator (≥ 48 characters).

| # | Key | Current | Target | Reason | Dependencies | When | Validation | Rollback | Approval |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `NODE_ENV` | `development` (PO-EVIDENCE) | `production` | BD-02 C-01; the destructive-tool safety gate (`env-safety.ts`) | rehearsed with `production` (R-8) | S-19 | app starts; A-1 – A-12 pass | set back to `development` (config rollback) | C |
| 2 | `NODE_TLS_REJECT_UNAUTHORIZED` | `0` | removed | F-95-03 | row 3 done; `scripts/ops/tls-check.mjs` exits 0 **in the running release container** (database, Spaces, Resend, reCAPTCHA) | **follow-up, stage 2**, after acceptance and never in the cutover window | tls-check 0; app starts; one test mail; one upload / preview | re-add `0` | D |
| 3 | `DATABASE_CA_CERT` | not visible | the cluster CA (public PEM, downloaded from the database panel) | verified database TLS. With `sslmode=require` plus a CA, the pool verifies the chain (`prisma/pg-ssl.*`), and the explicit option overrides the global `0` for that connection. | M-03 | **follow-up, stage 1** (T + 1 day), before row 2 | app starts; tls-check database lines ✓ | remove the variable | D |
| 4 | `JWT_REFRESH_DIGEST_SECRET` | not visible at component level | present, encrypted, ≥ 32 characters, distinct | required by the release (AuthConfig) | M-03 | pre-window (S-04). The old app ignores it. | release start shows no `AuthConfig` error | none needed (harmless to the old app) | C |
| 5 | `FINANCE_PREVIEW_SECRET` | not visible | as row 4 | REV-075 | M-03 | S-04 | as row 4 | as row 4 | C |
| 6 | `JWT_SECRET`, `JWT_REFRESH_SECRET` | present, encrypted; the length and distinctness rules are unverified | **rotated** to new values (PD-95-8) | the new validation rules; every session ends anyway (`18` §2) | — | S-19 | as row 4; users sign in again | the old app works with any values: users sign in again | C |
| 7 | `TENANT_LOGIN_REQUIRED` | not visible at component level (app level: M-03) | the current effective value (absent = legacy login route) | BD-02 is pending; do not change behaviour in the release | M-03 | unchanged | login works (A-1) | — | — |
| 8 | `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | not visible (code default `false`; the log shows the legacy PrismaService path) | current effective values | as row 7 | M-03 | unchanged | A-7 – A-9 | — | — |
| 9 | Rate limiting and `trust proxy` | in-memory throttler 100 / 60 s per instance; no `trust proxy` (code) | unchanged at cutover. After the BD-44 decision: P-93-2 (a code and configuration change). | F-95-06 | BD-44 | follow-up | — | — | BD-44 decision, then D |
| 10 | `BACKUP_SCHEDULE_CRON` / `BACKUP_SPACES_*` / `BACKUP_ENGINE` / `BACKUP_RETENTION_COUNT` | schedule unset | daily schedule to a **separate private** backup bucket (never `tempworks-uploads`); retention 14; `BACKUP_SCHEDULE_TZ=Europe/Bratislava` | F-95-07 | bucket and write-only key (PD-95-9); `apply-spec-patch.py --phase 1` parameters (`--component` set to the real name; region choice) | follow-up, T + 1 – 7 days | first run `SUCCEEDED` in `system_backups`; `verify.sh` | unset the cron | D |
| 11 | `UPLOAD_STORAGE_DRIVER`, `DO_SPACES_*`, `MAX_FILE_SIZE` | `spaces`, present, `10485760` | unchanged | — | — | — | A-10 | — | — |
| 12 | `DO_SPACES_PUBLIC_URL` | M-03 | unchanged | historical files are read by key only under an approved base | — | — | A-10 | — | — |
| 13 | `STORAGE_LEGACY_PUBLIC_URLS` | M-03 | set **only** if R-7 finds other bases | otherwise those historical files answer 404 `DOCUMENT.FILE_UNAVAILABLE` (`18` §9.2) | R-7 | S-19 | a historical document from each base opens (A-10) | remove | C |
| 14 | Start-up behaviour (`run_command`, `SKIP_MIGRATIONS`, `DATABASE_TLS_STRICT_MIGRATIONS`) | old entrypoint migrates at boot | the release entrypoint: read-only readiness, no migration. **The component's Run command must be empty** (M-01); otherwise it replaces the server start. | L-1 | M-01 | S-19 | the readiness line in the log | — (never re-enable migrations at start-up) | C |
| 15 | `PG_POOL_MAX` / `PG_POOL_IDLE_MS` / `PG_POOL_CONNECT_MS` | not shown (defaults 5 / 10000 / 5000) | unchanged | the budget fits (§2.2 item 7) | — | — | DB connections ≤ 15 in the panel | — | — |
| 16 | `DATABASE_URL` | encrypted (`defaultdb`) | the same cluster and user, database **`tempworks_r1`** (strategy B) | §3 | S-18 | S-19 | readiness OK | re-enter the `defaultdb` URL (rebuilt from the panel's connection details) | C |
| 17 | `FRONTEND_URL` | M-03 | the frontend origin | CORS and e-mail links | M-03 | unchanged unless absent | A-1, A-11 | — | C if changed |
| 18 | `VITE_API_URL`, `VITE_RECAPTCHA_SITE_KEY` (frontend, build-time) | M-04 | unchanged | the frontend API configuration | — | frontend build S-21 | login page loads; API calls succeed | redeploy the previous frontend commit | C |
| 19 | `JWT_ACCESS_EXPIRES_IN=8h`, `JWT_REFRESH_EXPIRES_IN=7d`, `MAX_LOGIN_ATTEMPTS=3`, `SMTP_PORT`, `PORT=8080` | as observed | unchanged. `8h` is a valid duration; shortening it is optional. The release reads `MAX_LOGIN_ATTEMPTS` from the database system setting (default 3), not from the environment. | — | — | — | — | — | — |
| 20 | Seed administrator password secret | present, encrypted | remove after go-live (the release seeds nothing at start-up) | hygiene | — | follow-up | — | re-add | D |
| 21 | Autodeploy (deploy source) | M-01 | **off** before S-19, then on or off by choice | no accidental deploy while the window is open | M-01 | S-04 | — | toggle back | C |
| 22 | DB trusted sources | none (open to all) | the backend app (App Platform resource) plus the operator / rehearsal host | F-95-01 | M-08: app resources can be added | Gate B, a quiet hour | the app stays healthy; logins work; the operator host connects; another network is refused | remove the rules (back to open) within a minute | B |

## 12. Deployment and rollback sequence (strategy B)

### 12.1 Numbered sequence, in dependency order

| # | Step **[PREPARED — NOT AUTHORIZED]** | Check before moving on |
|---|---|---|
| S-01 | **SHA freeze:** RC `1ea5ed1`. Any later commit must pass `git diff --quiet 1ea5ed1 <sha> -- . ':(exclude)docs'`. | CI green on the RC (done) |
| S-02 | **Approvals:** Gates A, B and C signed; change-set checksums listed in the Gate C record | — |
| S-03 | **Rehearsal** (§8) passed; timings accepted | R-4 … R-12 pass |
| S-04 | **Pre-window**, T − 1 day: add rows 4 – 5 secrets; autodeploy off (row 21); download the App Spec (M-10); confirm the window does not overlap the database maintenance (M-07); announce the window and the one-time sign-in | the old app is redeployed healthy (status quo start) |
| S-05 | Operator host ready (R-1 state, fresh checkout of the RC); the CA saved for `verify-full`; `age` installed | `git rev-parse HEAD` = RC |
| S-06 | **Window start.** Maintenance page on (if M-05 offers it), then **Archive** the backend app. This stops every instance: HTTP, schedulers, email worker, digest, purge. | panel: components stopped |
| S-07 | **Write control:** the frontend shows maintenance or fails to reach the API. No other writer exists: there is no second app, and the database is now reachable only from the trusted sources. | — |
| S-08 | Connect from the operator host (`verify-full`) | — |
| S-09 | **Freeze verification and T0:**<br>• `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid();` must be 0, apart from the provider's own monitoring sessions identified in the rehearsal, for 5 minutes;<br>• record **W0** = `SELECT sum(n_tup_ins + n_tup_upd + n_tup_del) FROM pg_stat_user_tables;`;<br>• record T0 (UTC). | 0 app sessions |
| S-10 | **Verified backup (CP-1):** `backup.sh --kind database --label pre-release-T0` against `defaultdb`, then `verify.sh`; `age`-encrypt and upload to the backup bucket; note the point-in-time timestamp T0 | verify OK; upload OK |
| S-11 | Re-read W: **W1 = W0** | otherwise a writer exists: STOP, then abort (§12.3 row 1) |
| S-12 | Restore the T0 package locally (`tw_local_cutover`) | restore OK; per-table counts equal the T0 package |
| S-13 | **Preflight:** `release-migrate status` on `tw_local_cutover` | identical to R-4: the same history rows and the same catalogue result. Otherwise STOP. |
| S-14 | **Migrations:** `release-migrate upgrade`, then `verify` | 14 applied; verify OK |
| S-15 | **Permission changes:** `register`, then P4, then `draft` the approved change sets; their entries and grant fingerprint must equal the Gate C record; then `apply`; then P4 and Q-29 | administrators ≥ 1 per active tenant, or PD-95-4 list; customizations unchanged |
| S-16 | Integrity: per-table counts before and after (only the documented deltas); release readiness check against the copy (start the app locally on loopback with outbound traffic blocked, as R-8, then stop it) | `Schema ready` |
| S-17 | **CP-2:** `backup.sh --kind database --label release-U1` on the copy, then `verify.sh` | verify OK |
| S-18 | **Load:** `restore.sh <U1> --target-url "<cluster>/tempworks_r1?sslmode=verify-full" --create-db --no-owner`; compare per-table counts with the copy; re-read **W2 = W0** on `defaultdb` (untouched) | counts equal; W2 = W0 |
| S-19 | **Configuration:** with the app archived, edit the spec:<br>• source = the RC commit on the deploy branch;<br>• row 16 (`DATABASE_URL` → `tempworks_r1`);<br>• row 1;<br>• row 6 (rotation);<br>• row 13 if needed;<br>• confirm row 14 (empty run command).<br>If M-05 shows the spec cannot be edited while archived, see §12.2 point 3. | spec saved |
| S-20 | **Backend:** restore the app / deploy | deployment Active; **both** instances log `Schema ready: <n> migrations verified …` (expected 27); no `AuthConfig` error |
| S-21 | **Frontend:** deploy the RC commit, keeping the build variables unchanged (row 18). `26` §2: backend and frontend in the same window. | deployment Active |
| S-22 | **Health / readiness:** no restart loop for 10 min; database connections ≤ 15 | — |
| S-23 | **Smoke:** A-1 – A-5 (§12.4) | pass |
| S-24 | **Integrity and authorization:** A-6 – A-11 | pass |
| S-25 | **Background jobs:** A-12 (logs show the scheduler and outbox ticks on both instances, without duplicate sends) | pass |
| S-26 | **Acceptance and GO:** lift maintenance. From this moment, writes exist only in `tempworks_r1`. | the product owner declares GO |
| S-27 | Post-GO, T + 24 h: CP-3; watch DB memory and CPU; start Gate D follow-ups | — |

### 12.2 Old application and new schema

1. **The old image never connects to `tempworks_r1`.** The old start sequence migrates and runs 211 statements (F-95-04). In strategy B the old image only ever sees `defaultdb`, which is never upgraded, so its status-quo start is safe there.
2. **Old instances must stop all writes before T0** (S-06). The application must be stopped, not merely hidden behind a maintenance page: its schedulers and email worker write too. The test is S-09 / S-11: zero sessions and unchanged write counters.
3. **If Archive is not available** (M-05), or the spec cannot be changed while archived, the freeze mechanism is **unresolved**, and that is a RELEASE_BLOCKER (§13). Options, to be decided after the rehearsal: (a) temporarily remove the backend component from the spec, which the downloaded spec restores; (b) deploy the release to a **new** app and move the domain. A maintenance page alone does **not** satisfy point 2.
4. **"Rollback unavailable" (F-95-08):** recovery never uses the provider's rollback button. The application rollback is a redeploy of commit `1a0280f` from source (its Dockerfile pins the base image by digest) with the saved spec.

### 12.3 Rollback and recovery matrix

| Situation | Kind | Action | Data |
|---|---|---|---|
| Failure in S-06 – S-19 | **abort** | un-archive with the saved spec: old source, `DATABASE_URL` still or again on `defaultdb` (row 16 rollback), NODE_ENV and JWT values as before (or the rotated JWT values: users simply sign in again) | **no loss**: `defaultdb` untouched (W0 = W2) |
| Failure in S-20 – S-25 (before GO; only smoke-test writes exist) | **application + config rollback** | archive; restore the saved spec (old commit, `defaultdb`); deploy | smoke-test writes in `tempworks_r1` are discarded. Notifications sent during the test may repeat later (accepted). |
| After GO: functional defect | **roll-forward** (default, `18` §5) | a fix on top of the RC; or maintenance mode until it is deployed | none |
| After GO: configuration error | **config rollback** | revert the specific row of §11 | none |
| After GO: database corruption or operator error | **DB recovery** | provider point-in-time restore of the cluster to just before the incident, into a new cluster; repoint `DATABASE_URL` | loses writes after the chosen point: **stated explicitly to the product owner**, with an export of affected rows from the damaged database where it is readable |
| After GO: return to the pre-release state | **emergency only** (PD-95-6) | old build plus `defaultdb`, with a named security sign-off | **all post-GO transactions are absent from `defaultdb`**. Before switching, export every row with `createdAt` / `updatedAt` > GO from `tempworks_r1`, and re-enter or reconcile it under the product owner's direction. **Never silent.** |
| Storage problem | **storage recovery** | the release does not modify existing objects; new uploads are private. Restore from the full mirror if one exists (RR-01 ACLs, `restore.sh --storage-target-bucket`). | objects uploaded after T0 stay in the bucket |
| Schema needs a correction after GO | **roll-forward** | a new reviewed migration through the release tool (never by editing an applied one) | none |

### 12.4 Post-deployment acceptance tests

| # | Test (product owner, phone browser) | Expected |
|---|---|---|
| A-1 | Sign in as a System Admin of a company (2FA if enabled) | works; the earlier session was ended once (`18` §2) |
| A-2 | Open employees, applicants, the workflow board and contracts lists | data present; counts plausible against the pre-release state |
| A-3 | Open one document preview and download it | works; `Cache-Control: private, no-store` (`26` §3) |
| A-4 | Upload a small **test** document to a test record, then delete it | stored; object private (public URL → 403) |
| A-5 | Public apply page (a test applicant, then delete it) | application stored, documents accepted |
| A-6 | Company → members: the administrator can manage members (CS-T1) | allowed; every active company has ≥ 1 administrator (S-15 list) |
| A-7 | Sign in as a user of a second company: no data of the first company is visible | isolated |
| A-8 | A Read Only user (if CS-T3 was applied): logs, users and settings are refused | refused |
| A-9 | Bulk finance or payroll lock by a non-holder | refused; holders (CS-T5) allowed |
| A-10 | A historical document from each base found by R-7 | opens |
| A-11 | Password-reset or notification e-mail to the product owner's own test account | received; links point at the frontend |
| A-12 | Logs, 15 min: scheduler and outbox ticks; no repeated identical sends; no `AuthConfig`, `SchemaReadiness` or TLS errors | clean |

## 13. Issue classification

| Issue | Class | Note |
|---|---|---|
| Unknown production migration history, catalogue and checksums (items 3 – 6, 35) | **RELEASE_BLOCKER** | resolved by R-4 (Gate B) |
| Restorable pre-release backup not demonstrated | **RELEASE_BLOCKER** | resolved by R-2 / R-3, then CP-1 |
| Freeze mechanism (Archive, and spec editing while archived) unconfirmed | **RELEASE_BLOCKER** | M-05, then verified in the window by S-09 / S-11. Fallback per §12.2 point 3. |
| Operator host / terminal access | **RELEASE_BLOCKER** | Gate B |
| Permission compatibility on real grants; administrator availability (items 11, 23 – 33, 36) | **RELEASE_BLOCKER** | R-6 |
| `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET` present | REQUIRED_BEFORE_CUTOVER | S-04 |
| Component run command empty; autodeploy off | REQUIRED_BEFORE_CUTOVER | M-01, S-04 |
| DB trusted sources (F-95-01) | REQUIRED_BEFORE_CUTOVER | Gate B |
| Window not overlapping the database patch (F-95-09) | REQUIRED_BEFORE_CUTOVER | M-07 |
| Spec backup; `STORAGE_LEGACY_PUBLIC_URLS` decision (R-7) | REQUIRED_BEFORE_CUTOVER | S-04, R-7 |
| Freeze, T0 backup, upgrade, change sets, load, `NODE_ENV=production`, JWT rotation, backend and frontend in one window | REQUIRED_DURING_CUTOVER | §12 |
| TLS stages 1 and 2 (F-95-03) | POST_DEPLOYMENT_FOLLOW_UP (high) | Gate D; within 7 days |
| Scheduled app backups (F-95-07) | POST_DEPLOYMENT_FOLLOW_UP (high) | Gate D |
| SEC-16 conversion of historical objects; CDN invalidation (G-O-10/12) | POST_DEPLOYMENT_FOLLOW_UP | separate authorization. The release does not worsen today's exposure, and new uploads are private. |
| Storage classification and bucket policy (items 19 – 21) | POST_DEPLOYMENT_FOLLOW_UP | needed for SEC-16 |
| Narrow the application database role; read-only role (F-95-05, P-90-2) | POST_DEPLOYMENT_FOLLOW_UP | — |
| Retire `defaultdb` after retention | POST_DEPLOYMENT_FOLLOW_UP | PD-95-7 |
| Historical data remediation (G-O-05/07/08) | POST_DEPLOYMENT_FOLLOW_UP | reported in R-4 |
| Remove the seed admin password secret | OPTIONAL_IMPROVEMENT | — |
| Toolkit equivalent-revisions list (§1) | OPTIONAL_IMPROVEMENT | — |
| Pool tuning, resize, PgBouncer, replicas (F-95-10) | OPTIONAL_IMPROVEMENT | only with evidence |
| Investigating the 52,222 zero-row `system_backups` UPDATEs and the hot COUNT(*) | OPTIONAL_IMPROVEMENT | the collection period is unknown; it is not a correctness issue |
| OPS-EXEC-01 (§9.6) | OPTIONAL_IMPROVEMENT under strategy B; **RELEASE_BLOCKER only if strategy A is chosen** | — |
| PD-95-1 – PD-95-9; BD-02; BD-09; BD-44 (trust proxy, shared store) | PENDING_BUSINESS_DECISION | BD items do not block the release when the current values are kept |

## 14. Final preparation report

1. **Release candidate SHA:** `1ea5ed18c36c9c74b25498e0e597a69f5799cfe4` (code; CI green). The deployed backend is `1a0280f`, with an identical backend to the baseline, 255 commits behind, and no divergence.
2. **Confirmed production facts:** §2.1 (F-95-01 – F-95-10) and the PO-EVIDENCE rows of §6.1 (items 1, 2, 4, 5, 8, 9, 22, 34 partly).
3. **Remaining mandatory evidence:**
   - M-01 – M-10 (phone);
   - R-4 / R-6 / R-7 on the restored copy: catalogue, history and checksums, grants, administrators, URL bases;
   - backup restorability (R-2 / R-3).
4. **Minimum blockers:** the five RELEASE_BLOCKER rows of §13:
   - migration history;
   - restorable backup;
   - freeze mechanism;
   - operator host;
   - permission compatibility.

   All are resolved through Gate A plus Gate B.
5. **Product-owner approvals needed:** Gates A, B and C (§4); decisions PD-95-1 – PD-95-9 (§5). Gate D comes later.
6. **Backup procedure:** §7. A frozen T0 logical package (checksummed, verified, `age`-encrypted off-host) plus the provider point-in-time timestamp. The original `defaultdb` stays untouched.
7. **Rehearsal procedure:** §8 (R-0 – R-13). A temporary droplet with a local PostgreSQL 18 and a copy made from the provider backup; no mail, no production storage; destroyed after.
8. **Migration sequence:** §9. H1 – H13 verified, then R1 – R14 in order, each in its own transaction, by the unchanged local-only tool on the copy.
9. **Permission cutover:** §10. P2, then P4, then the approved CS-T1 – CS-T5 by checksum, then P4 and the administrator check. No defaults, no reset.
10. **Configuration table:** §11 (22 rows).
11. **Backend / frontend order:** database ready and loaded (S-18), then configuration (S-19), then backend (S-20), then frontend (S-21) in the same window.
12. **Rollback and DR:** §12.3. Abort or application rollback with no data loss before GO; after GO, roll-forward by default. DB recovery uses point-in-time restore. Returning to the pre-release state is emergency-only, never silent.
13. **Post-deployment acceptance tests:** §12.4 (A-1 – A-12).
14. **Shortest safe path:** Gate A (phone, about 15 min), then Gate B (rehearsal; one session of a few hours on the droplet console), then Gate C (one window of about 4 h, after the database patch). TLS, backups and SEC-16 follow under Gate D.
15. **The single next practical action for the product owner:** on the phone, perform the ten read-only checks **M-01 – M-10** (§6.3). Send back only the names and yes/no answers they ask for, together with a yes/no on Gate B.

**Stop.** This document authorizes nothing. The next step needs an explicit operational authorization.
