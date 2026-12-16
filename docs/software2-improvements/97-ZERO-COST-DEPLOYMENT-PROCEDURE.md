# 97 — Zero additional cost deployment procedure (for review)

> **2026-12-16 — BINDING ADDITIVE-ONLY DATABASE POLICY (`101`).** The product owner decided that the existing production database is authoritative (DB-01 … DB-07).
> - **R1 reconciliation (`99`) is NOT APPROVED. A-1 … A-13 are NOT APPROVED** as a migration package.
> - **Do not run** any R1 step (`reconcile-production-schema.mjs plan|apply|validate-exceptions`). Do not run `release-migrate upgrade` with the 14 pending migrations against production or a restored production copy.
> - The additive-only release path **AO-1** replaces R1. Analysis and design: `102` / `102A` (phase AO-1A, for review). Implementation phases are not yet authorized.
> - Every R1, reconciliation, NOT VALID-exception or 14-migration step below is **historical, kept for traceability only: NOT APPROVED – DO NOT RUN**.

| | |
|---|---|
| Status | **For review. Nothing provisioned, merged or deployed.** Steps marked **[AP-n]** need that approval (`96` §3; AP-1 is now "repurpose the backend component during the window"). |
| Release | RC **`ff368fc3991983db1a12d9faf2803ce1fb677dd3`** (2026-12-16, `100` §13.8: the X-12 self-test passes `PGPASSWORD` to pg_dump / pg_restore / psql when the server URL has no password; release-test tooling only, no application, migration, schema or exception-list change). Before it: RC **`8a130bc51a9e313abdc603863d455528ae0f158b`** (`100`: approved historical-orphan handling; `upgrade` / `verify` need `--expect-pending-validation=6` and report `OK_PENDING_VALIDATION`, `96` D-4 / C-7; the F-7 freeze ships inactive). Before it: RC `b73df95a30ca579df47f218d8dd901dcfe1adaee` (`99`; the schema reconciliation R1 runs on the restored local copy before the 14 migrations, `96` D-2b / C-6b). Previous candidate: `81878e72922d1b25086b2ed7a0e113d0e5489ab8` (`98`). Compared with the previously approved `1ea5ed18c36c9c74b25498e0e597a69f5799cfe4`, its non-docs changes are two security-test fixture dates and the `unzipper` 0.12.5 dependency override (GHSA-2756-j7rr-9464); application, migrations, policies and tools are identical. Later commits add documentation only. |
| Constraint | **No billable resource:** no droplet, worker, job, cluster or paid resize. `tempworks_r1` is a database **inside the existing cluster**: no charge, and under 1 GiB of the 10 GiB disk (7 – 8 % used). |
| Supersedes | `96` §1 (the separate worker app). Every command block and rule of `96` that is not changed here still applies. |

## 1. Can the existing backend Console do it? **No: three exact blockers**

The running backend is the old image from commit `1a0280f`, inspected from its `backend/Dockerfile` and `docker-entrypoint.sh`.

| # | Blocker | Why it cannot be worked around safely |
|---|---|---|
| B1 | **No place for the local-only tools to run.** `release-migrate.mjs` and `permission-admin.mjs` require a PostgreSQL **server on 127.0.0.1**, a **git checkout** whose HEAD is the RC with unmodified files, and the RC's dev dependencies. The old image (and also the RC image) has only the PostgreSQL 18 *client*, no git and none of the two tools. It runs as the unprivileged user `node` with read-only `node_modules`. | Installing a server and git without root, inside the container that serves production, would share its memory and could take the live app down. Giving the tools a remote database, or faking the git check, **bypasses the guards**. |
| B2 | **The Console lives inside the writer.** A Console exists only while a backend instance runs. That instance is the process that writes the database, sends notifications and runs the schedulers. | A consistent T0 needs all writers stopped. Stopping the app process ends the container, and the Console with it. Maintenance mode leaves the jobs running. |
| B3 | **The only migration command in the old image is `prisma migrate deploy`.** | That is an unsupported path: it skips the guarded executor, the preflight and the checksum checks. It is excluded (`96` §7.1). |

**Conclusion.** A safe, zero-cost deployment **cannot be done from the running backend Console**.

## 2. Minimum zero-cost alternative: repurpose the backend component for the window

During the maintenance window, the **existing** backend component stops running the old app and temporarily runs as the operator host, with the official `postgres:18-bookworm` image and **1 instance**. Today it runs 2 or more, so this costs the same or less.

- **No new resource.** It is the same component and the same instance size, inside the existing app.
- **This switch is the write freeze.** The old instances are replaced, so no app writes, schedulers, mail or storage changes can happen. The unchanged write counters prove it (C-3, C-5).
- **The guards stay intact.** In that container, as root, the tools are installed. The RC is checked out with git at the exact SHA, a PostgreSQL server runs on 127.0.0.1, and the two tools run unchanged against the loopback copy. Exactly as in `96`, production is only read by `pg_dump` and written by `restore.sh` into the new, empty `tempworks_r1`.
- **`defaultdb` is never modified** by the procedure.
- **Health check.** A 3-line `perl` responder answers `200 maintenance` on `$PORT`. `perl` is part of the PostgreSQL image. The responder was tested locally.
- **If the swap deploy fails**, App Platform keeps the old app running: no harm, no data change.
- **Ending the window.** One App Spec edit returns the component to its GitHub source, now the RC.

**Costs of this choice (accepted with the zero-cost requirement):**
- **Longer downtime.** The tools are installed inside the window: about 20 – 30 minutes extra.
- **No dry run before the window.** No operator host exists outside it. The permission list is therefore approved as **logical entries in advance** (§4), and the data-dependent parts are decided inside the window.
- **Memory.** The instance needs **at least 1 GB** of memory (2 GB comfortable). With 512 MB the npm install may fail. That failure is harmless, but it is a blocker: resizing is the minimum alternative, and is cost-neutral only if it replaces a second instance.
- **Ephemeral disk.** The packages and the local copy vanish with the container when the window ends. The recovery points are `defaultdb` (unchanged), the provider's backups and point-in-time restore, and the downloaded 2026-12-07 backup.

**Fallback if App Platform refuses an image source for this component:** add one 3-line file, `deploy/cutover/Dockerfile` (`FROM postgres:18-bookworm` plus the same responder), and point the component's `dockerfile_path` at it for the window. That is the only development this procedure could need. It is not in the release image and needs separate approval.

## 3. Step 0 (read only; first action)

As in `96` §4, plus:
- the backend's **instance size and count**;
- whether the app has **other components** that write to the database, such as workers or jobs. They must be included in the freeze.

**Keep the downloaded App Spec file:** it is the rollback.

## 4. Approve before the window

| Item | What to approve |
|---|---|
| AP-2 (logical entries, from `96` §5) | K1, K2, K3; K4 with the named roles; R (optional). In the window, an entry already in its wanted state drops out automatically, and anything with an unexpected `expectedPrevious` stops for review. K5 and companies without an administrator are **data-dependent**: they are decided in the window (C-8, C-9), or that function stays refused until decided. |
| AP-3 | the four new secrets, generated in a password manager |
| AP-4 | the window, avoiding the Wednesday 15:00 – 19:00 (GMT+2) database patch |
| AP-5 | strict TLS |

## 5. Procedure (phone)

**W-1. Freeze: one App Spec edit [AP-1, AP-4].** Panel → app → Settings → App Spec → Edit.

In the **backend** service:
1. **delete** the `github:` block, `dockerfile_path`, `source_dir` and any `build_command` / `run_command`;
2. **add** the block below;
3. add the env `DATABASE_CA_CERT` (the cluster CA PEM, plain).

At app level, add `maintenance: {enabled: true}`.

Save. Do not touch the other components or the env vars.
```yaml
    image:
      registry_type: DOCKER_HUB
      registry: library
      repository: postgres
      tag: 18-bookworm
    instance_count: 1
    run_command: >-
      perl -MIO::Socket::INET -e '$s=IO::Socket::INET->new(LocalPort=>$ENV{PORT}||8080,Listen=>8,ReuseAddr=>1) or die $!; while($c=$s->accept){<$c>; print $c "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 11\r\nConnection: close\r\n\r\nmaintenance"; close $c}'
```
**Pass:** the deployment is Active, the maintenance page shows, and Runtime Logs no longer show the old app. If the deployment fails, the old app is still serving: stop here and use the §2 fallback.

**W-2. Console** (backend component → Console). Run blocks `96` S-2, S-3 (add the public key as a **read-only** deploy key in GitHub) and S-4. Then S-5 with **two changes**:
- the connection string is already in the component's environment, so there is no prompt. Replace the `read -rs …` line with `SRC="$DATABASE_URL"`;
- add `unset NODE_TLS_REJECT_UNAUTHORIZED` to `/srv/tw/env.sh`, so the TLS check is strict.

**Never run `env` or `printenv`:** the component's secrets would show on screen.

**Pass:**
- HEAD = RC;
- npm / generate / initdb exit 0;
- `tls-check exit=0` (AP-5);
- `df -h /srv` shows at least 3 GB free.

**W-3. Window steps `96` C-3 to C-11, unchanged.**

| Step | What |
|---|---|
| C-3 / C-5 | no application session; write counter frozen |
| C-4 | T0 package |
| C-6 | local restore; digest equal |
| C-6b | R1 schema reconciliation (`99` §8), including the doc 100 orphan re-plan gate: the six exceptions must equal the approved dry-run plan (`96` C-6b); any increase or changed set: **stop** for review |
| C-7 | the 14 migrations: `status` → `upgrade` → `verify`, the last two with `--expect-pending-validation=6` (`96` C-7; outcome `OK_PENDING_VALIDATION`) |
| C-8 | approved permission sets. Show the K5 query and the drafted digests; decide K5 now. |
| C-9 | companies without an administrator: each needs a decision now, or **stop** |
| C-10 | U1 package |
| C-11 | add the empty `tempworks_r1` in the panel; restore U1 into it; digest equal; `DEFAULTDB-UNTOUCHED` |

**W-4. GO / NO-GO [AP-6]** (`96` C-12).
- **NO-GO:** paste the Step 0 spec file back (App Spec → Edit → Save). The old app returns on the unchanged `defaultdb`, with no loss.

**W-5. Deploy: one App Spec edit.** Start from the Step 0 file.

In the **backend** service:
1. restore its `github:` block, with `branch: claude/tempworks-software2-improvements` and `deploy_on_push: false`;
2. restore `dockerfile_path: backend/Dockerfile` and `source_dir`, with **no** `run_command`;
3. restore the original `instance_count`;
4. apply the env changes of `96` §6:
   - `NODE_ENV=production`;
   - `DATABASE_URL` → `tempworks_r1` with `sslmode=verify-full`;
   - `DATABASE_CA_CERT`;
   - delete `NODE_TLS_REJECT_UNAUTHORIZED`;
   - the four secrets as `type: SECRET`.

Also:
- **frontend** (if in the same app): the same branch, `deploy_on_push: false`;
- keep `maintenance: {enabled: true}`.

Save. **The operator container disappears with this deployment.** Make sure C-11 passed before saving.

**W-6. Checks** (`96` C-14 – C-16):
1. both instances log `Schema ready: 27 migrations verified`, with no AuthConfig or TLS error;
2. the frontend is Active;
3. Settings → maintenance **off**;
4. acceptance checks A-1 – A-8 with real accounts.

**W-7. After stabilization [AP-7]:**
1. remove the deploy key;
2. later, separately: merge PR #1 and point the components at `main`; the deferred permission sets; Trusted Sources; scheduled backups. **`defaultdb` is kept; it is never deleted automatically.**

## 6. Rollback

| When | Action | Data |
|---|---|---|
| any time **before W-5** | paste the Step 0 spec file | no loss |
| after W-5, **before new writes**: users not admitted and the `tempworks_r1` write counter = `WR` | paste the Step 0 spec file. Old code on `defaultdb`. | no loss, apart from any notification already sent |
| **after new writes** | **roll forward** (fix, then redeploy on `tempworks_r1`). Returning to `defaultdb` loses every post-GO change and leaves post-GO uploads orphaned; it needs AP-7. | lossy |

## 7. Unchanged guarantees

- No code or tool change. All local-only guards are active.
- No `prisma migrate deploy` / `db push`, no hand-made history, no permission sync or seed.
- Only approved, checksummed permission entries are applied. Custom grants and revocations are preserved.
- Documents are untouched: the procedure never writes to the bucket.
- No production credential or data in GitHub Actions or in this repository.
- Duration: about 1.5 – 2 hours of downtime in total.
