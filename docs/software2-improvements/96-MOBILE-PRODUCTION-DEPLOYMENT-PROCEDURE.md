# 96 — Mobile production deployment procedure (existing DigitalOcean infrastructure)

> **2026-12-16 — BINDING ADDITIVE-ONLY DATABASE POLICY (`101`).** The product owner decided that the existing production database is authoritative (DB-01 … DB-07).
> - **R1 reconciliation (`99`) is NOT APPROVED. A-1 … A-13 are NOT APPROVED** as a migration package.
> - **Do not run** any R1 step (`reconcile-production-schema.mjs plan|apply|validate-exceptions`). Do not run `release-migrate upgrade` with the 14 pending migrations against production or a restored production copy.
> - The additive-only release path **AO-1** replaces R1. Analysis and design: `102` / `102A` (phase AO-1A, for review). Implementation phases are not yet authorized.
> - Every R1, reconciliation, NOT VALID-exception or 14-migration step below is **historical, kept for traceability only: NOT APPROVED – DO NOT RUN**.

| | |
|---|---|
| Status | **Executable procedure.** Each step marked **[AP-n]** runs only after that approval. Nothing in this document has been executed. |
| Release | RC code **`ff368fc3991983db1a12d9faf2803ce1fb677dd3`** (2026-12-16, `100` §13.8: the X-12 self-test passes `PGPASSWORD` to pg_dump / pg_restore / psql when the server URL has no password; release-test tooling only, no application, migration, schema or exception-list change). Before it: RC code **`8a130bc51a9e313abdc603863d455528ae0f158b`** (2026-12-13, `100`; supersedes `b73df95`, `99`). Versus `b73df95`, its non-docs changes are the approved historical-orphan handling F-1 … F-11 (`100` §0, changed files `100` §13.7): six scoped `NOT VALID` exceptions in R1 (D-2b, C-6b), readiness `OK_PENDING_VALIDATION` with an acknowledged count (D-4, C-7), and migration-free application changes (no permanent deletion of employees with history, 409 for reference conflicts, orphan attendance separated in reports, payroll-lock fail-closed for orphan rows, workflow orphans for platform admins, a prepared but **inactive** destructive-operations freeze). No migration or Prisma schema change: still 14 migrations. Later commits add documentation only. |
| Replaces | the Gate B infrastructure of `95` §8 (droplet and copy cluster), by the product owner's decision of 2026-12-07. Everything else in `95` stays valid: strategy B, `defaultdb` preserved, strict TLS, no lossless-rollback claim after GO. |
| Risks accepted by the product owner | no droplet; no rehearsal cluster; no separate restore rehearsal; no extra documents backup. The 2026-12-07 SQL backup review (ZIP and SQL checksums PASS; PostgreSQL 18.6; 13/13 historical checksums; 0 failed; 14 pending) agrees with the expected pre-upgrade state. Its restore remains untested. |

> **Superseded in part by `97`** (zero additional cost): the separate worker app of §1 is replaced by temporarily repurposing the existing backend component. The command blocks here are reused.

## 1. Executable mechanism (requirement 2): the gap, and the minimum that closes it

**The gap.** The release has, by design, **no production migration path**:
- the container never migrates;
- `release-migrate.mjs` and `permission-admin.mjs` refuse:
  - any non-loopback database;
  - `NODE_ENV=production`;
  - any database name other than `tw_local_*` / `p<N>_val_*`;
  - any checkout whose HEAD is not the release SHA;
- neither tool is in the runtime image.

They need an operator machine with its own PostgreSQL on `127.0.0.1` and a git checkout of the RC. The phone cannot be that machine, and no other existing environment has these properties. **Without some compute, no safe executable mechanism exists.**

**The minimum (no code change, no tool change).** One temporary **App Platform worker**, in a **separate new app** `tw-cutover`:
- **image:** the official Docker Hub `postgres:18-bookworm`, which contains the PostgreSQL 18 server and client;
- **run command:** `sleep infinity`;
- **operated** from the panel's **Console** tab in the phone's browser.

In it:
- the RC is checked out at the exact SHA;
- a PostgreSQL server runs on `127.0.0.1` only;
- the two tools run **unchanged** against the loopback copy `tw_local_cutover`, with every guard in force.

Production is touched only by:
- `pg_dump` (read only), through `backup.sh`;
- `restore.sh`, into the **new, empty** database `tempworks_r1`.

**Why this is not the options the product owner excluded.** It is not a droplet and not a database cluster. It adds no rehearsal infrastructure.

**Why a separate app.** Archiving or editing the production app never affects it, and adding it never redeploys production.

**Cleanup.** It is deleted at the end (§9). Creating it needs approval **[AP-1]**.

**Rejected alternatives:**

| Alternative | Why rejected |
|---|---|
| An SSH tunnel, or a production mode or `--allow-db` for the tools | bypasses the local-only safeguards |
| `prisma migrate deploy` from the app console | an unsupported path; skips the guarded executor and the preflight |
| Running in GitHub Actions or in this assistant's environment | production data and credentials would leave DigitalOcean |

## 2. Separate database on the existing cluster (requirement 3)

**Feasible.** A managed PostgreSQL cluster holds several databases. `tempworks_r1` is added, empty, in the panel (Users & Databases) on the same cluster, and `restore.sh --no-owner` loads it as the same administrative user. `restore.sh` refuses a non-empty target. **`defaultdb` is never written, never migrated and never deleted.**

| | **Dry run (D, optional, before the window)** | **Cutover data transfer (C, in the window)** |
|---|---|---|
| Production reads | one `pg_dump` of the live `defaultdb`, read only, with the app running | the same, after the freeze (T0) |
| Production writes | **none.** `tempworks_r1` is not created. | only `restore.sh` into the new `tempworks_r1` |
| Downtime | none | yes (§7) |
| Purpose | produces the exact permission entry list and the list of companies without an administrator **before** downtime, and measures timings | the real upgrade |
| If skipped | the same lists are produced inside the window at C-8 and approved there, which makes the downtime longer | — |

The dry run is **not** a separate rehearsal environment. It is the same worker running the same commands.

## 3. Approvals that remain required

| Id | What | Kind |
|---|---|---|
| AP-1 | create `tw-cutover` (temporary worker app) and a **read-only** deploy key | resource |
| AP-2 | the permission entry list (§5), by its logical digest; and a decision for each company without an administrator (PD-95-4) | permission change |
| AP-3 | the four authentication secrets: rotate `JWT_SECRET` and `JWT_REFRESH_SECRET`; add `JWT_REFRESH_DIGEST_SECRET` and `FINANCE_PREVIEW_SECRET` | secret change |
| AP-4 | the window: archive the production app (downtime) and create `tempworks_r1` | operation |
| AP-5 | strict database TLS, or an explicit, time-limited exception (PD-95-10) | configuration |
| AP-6 | **GO** (C-12) | operation |
| AP-7 | each destructive or irreversible action: deleting `tw-cutover`, emergency return after writes (§8), merging PR #1, and ever deleting `defaultdb` (never automatic) | destructive |

## 4. Step 0: read only. This is the first executable action.

In the panel (phone browser). **Change nothing.**

| # | Where | Record (names and yes / no only, never a secret value) |
|---|---|---|
| 0-1 | Apps → the production app → **Settings → App Spec → Download** | keep the file: it is the rollback file (§8). It holds secrets only as encrypted `EV[…]` values. |
| 0-2 | the same spec, or the components' Settings | the backend and frontend component names; the source repository and branch; `deploy_on_push`; whether the backend uses `dockerfile_path: backend/Dockerfile` with **no** `run_command`; whether the frontend is a static site in the same app |
| 0-3 | Activity / Deployments | the active commit of each component. The backend should be `1a0280f`. If `main` has moved past it, say so: the rollback branch must then be created at `1a0280f`. |
| 0-4 | Settings | whether **Archive app** (and maintenance mode) is offered |
| 0-5 | Databases → the cluster → Overview / Settings | region; Trusted Sources (expected: none); the maintenance window. **Do not start the window during the Wednesday 15:00 – 19:00 (GMT+2) patch.** |
| 0-6 | Databases → Connection details | host and port. Download the **CA certificate**: it is public. |

## 5. The permission changes (requirement 5)

**Rules:**
- The upgrade registers the 7 new permission definitions and grants them to **nobody** (P2).
- Nothing is reset or synchronized: no `db:sync-permissions`, no seed.
- Custom grants, revocations, custom roles and overrides are preserved, because P5 touches **only** the listed entries.
- Every entry is drafted on the frozen copy with its `expectedPrevious` state. An entry already in the wanted state on production drops out of the set; it is never forced.

**K: required for current users to keep the functions they use today.** The release moved these functions to new or narrower permissions (`81` §3 – §5).

| Set | Entries | Without it |
|---|---|---|
| K1 (CS-T1) | GRANT System Admin `tenants:manage-members` | no company has an administrator; membership administration is refused |
| K2 (CS-T2) | GRANT System Admin `company-profiles:read`, `:create`, `:update`, `:delete`; GRANT HR Manager, Compliance Officer, Finance `company-profiles:read` | company profiles are refused (previously `settings:read` / `attendance:read`) |
| K3 | GRANT Agency Manager and Agency User `applicants:request-delete` | the agencies' deletion requests are refused (previously `applicants:delete`) |
| K4 | GRANT `attendance:lock` to the roles **the product owner names**: those who lock payroll today (previously `attendance:create` / `delete`) | payroll lock and unlock are refused. No default: until roles are named, it stays refused. |
| K5 | for each re-declared route, `reports:export` (was `reports:create`), `recycle-bin:restore` (System Admin only; was `recycle-bin:create`) and `documents:read` (bulk download; was `documents:create`): GRANT the new permission **only** to roles that hold the old one today and lack the new one (`has_new = f` in D-6). `vehicles:export` is **not** restored: R-06 deliberately closed export-by-read. | that role loses that one function |

**R: recommended, add-only.** These are the approved D-02 completions in CS-T4, other than K3: HR Manager 14, Compliance Officer 3, Recruiter 3, Finance 2 (`91` §2). They extend access to what the approved matrix gives each role, and remove nothing.

**Not in the cutover (deferred, separate approval):**
- CS-T3, the six Read Only revocations: they remove access;
- `finance:bulk-create`: a new function; no current user needs it.

**Approval unit (AP-2):** the logical digest of each set's entries, computed in D-7 or C-8 with:
```
jq -cS '[.entries[] | {role: .role.name, permission, operation, expectedPrevious}] | sort' <set>.json | sha256sum
```

## 6. Production configuration of the backend component (requirement 6)

Values are entered **only** in the panel's encrypted fields. They are never written in chat or in this repository.

| Key | Target | Note |
|---|---|---|
| `NODE_ENV` | `production` | |
| `DATABASE_URL` (SECRET) | `postgresql://<user>:<password>@<host>:25060/tempworks_r1?sslmode=verify-full` | the same user and host as today; only the database name and `sslmode` change |
| `DATABASE_CA_CERT` (plain) | the cluster CA in PEM form, pasted whole. The single-line `\n` form is also accepted. | public |
| `NODE_TLS_REJECT_UNAUTHORIZED` | **delete the variable** | no global TLS exception (AP-5) |
| `JWT_SECRET` (SECRET) | new value | each of the four secrets: ≥ 48 characters from the password manager's generator, all four different. The release refuses to start otherwise. |
| `JWT_REFRESH_SECRET` (SECRET) | new value | as above |
| `JWT_REFRESH_DIGEST_SECRET` (SECRET) | new | as above |
| `FINANCE_PREVIEW_SECRET` (SECRET) | new | as above |
| `STORAGE_LEGACY_PUBLIC_URLS` | only if D-6 finds file URLs on other bases | otherwise unset |
| source branch | `claude/tempworks-software2-improvements`, with `deploy_on_push: false` | the code tree equals the RC |
| run command | **empty**; build from `backend/Dockerfile` | the release entrypoint starts the server after the read-only readiness check |
| everything else | unchanged | Spaces, mail and reCAPTCHA settings, `FRONTEND_URL`, feature flags |

**Frontend** (if a static site in the same app):
- branch: the same branch, with `deploy_on_push: false`;
- build variables: unchanged.

**Every user signs in again once:** the secrets rotate, and sessions end anyway.

## 7. The procedure (requirements 4 and 7 – 10)

Each block below is pasted into the `tw-cutover` Console.
- **Work in `tmux`:** after a disconnect, reopen the Console and run `tmux attach -t tw`.
- **Connection strings are typed only at hidden prompts.** Clear the clipboard afterwards.

### Setup S (after AP-1; no production effect)

**S-1. Panel: create the worker app.**
1. Apps → **Create App** → **Container image** → Docker Hub, repository `library/postgres`, tag `18-bookworm`.
2. Resource type **Worker**; run command `sleep infinity`; 1 instance with ≥ 2 GB memory (4 GB preferred); the **database's region**; name `tw-cutover`.
3. Add the environment variable `DATABASE_CA_CERT` with the PEM text of the CA from 0-6. If the phone cannot open the file as text, leave it out and use the alternative in S-5.
4. Create the app, then open **Console**.

**S-2. Install the tools.**
```bash
apt-get update && apt-get install -y --no-install-recommends tmux git openssh-client curl ca-certificates jq python3 openssl
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
tmux new -s tw
```

**S-3. Read-only deploy key.** Only the **public** key is shown.
```bash
mkdir -p ~/.ssh /srv/tw/log /srv/tw/ev /srv/tw/backups && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -N "" -f ~/.ssh/tw_deploy -C tw-cutover && cat ~/.ssh/tw_deploy.pub
```
GitHub (phone) → the repository → Settings → **Deploy keys** → Add. Paste the line and **leave "Allow write access" off**.

**S-4. Checkout of the exact RC, plus the local PostgreSQL on loopback.**
```bash
cd /srv/tw && export GIT_SSH_COMMAND="ssh -i ~/.ssh/tw_deploy -o StrictHostKeyChecking=accept-new"
git clone git@github.com:palcertcom/tempworks_palcert.git src || git clone ssh://git@ssh.github.com:443/palcertcom/tempworks_palcert.git src
cd src && git checkout --detach ff368fc3991983db1a12d9faf2803ce1fb677dd3 && git rev-parse HEAD
cd backend && npm ci --no-audit --no-fund > /srv/tw/log/npm-ci.log 2>&1; echo "npm ci exit=$?"
DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npx --no-install prisma generate > /srv/tw/log/generate.log 2>&1; echo "generate exit=$?"
install -d -o postgres -g postgres -m 700 /srv/pg
gosu postgres initdb -D /srv/pg -U postgres > /srv/tw/log/initdb.log 2>&1; echo "initdb exit=$?"
gosu postgres pg_ctl -D /srv/pg -l /srv/pg/server.log -o "-c listen_addresses=127.0.0.1 -c dynamic_shared_memory_type=mmap -c max_parallel_workers_per_gather=0 -c max_parallel_maintenance_workers=0" start
LPW=$(openssl rand -hex 24); gosu postgres psql -qc "CREATE ROLE operator LOGIN SUPERUSER PASSWORD '$LPW'"
echo "127.0.0.1:5432:*:operator:$LPW" > ~/.pgpass && chmod 600 ~/.pgpass && unset LPW
```
**Pass:**
- HEAD prints `ff368fc3991983db1a12d9faf2803ce1fb677dd3`;
- all three exits are 0;
- `pg_ctl` reports "server started".

**S-5. Session variables, the CA, the live connection (hidden prompt), and the TLS pre-check (AP-5).**
```bash
cat > /srv/tw/env.sh <<'EOF'
export RC=ff368fc3991983db1a12d9faf2803ce1fb677dd3 LOCAL=postgresql://operator@127.0.0.1:5432
export PG_BIN_PATH=/usr/lib/postgresql/18/bin BACKUP_DIR=/srv/tw/backups PGSSLROOTCERT=/srv/tw/ca.crt
export PA="node scripts/permissions/permission-admin.mjs" RM="node scripts/release/release-migrate.mjs"
digest() { psql "$1" -XAtc "SELECT format('SELECT %L||'':''||count(*)||'':''||coalesce(md5(string_agg(x::text,''|'' ORDER BY x::text)),''-'') FROM public.%I x;', relname, relname) FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY relname" | psql "$1" -XAt | sha256sum; }
writes() { psql "$1" -XAtc "SELECT sum(n_tup_ins+n_tup_upd+n_tup_del) FROM pg_stat_user_tables"; }
cd /srv/tw/src/backend
EOF
. /srv/tw/env.sh
printf '%s' "$DATABASE_CA_CERT" | sed 's/\\n/\n/g' > /srv/tw/ca.crt && openssl x509 -in /srv/tw/ca.crt -noout -subject -enddate
read -rs -p "defaultdb connection string (panel, Connection details): " SRC; echo
export LIVE="${SRC/sslmode=require/sslmode=verify-full}"; unset SRC
export R1="${LIVE/\/defaultdb\?/\/tempworks_r1?}"
psql "$LIVE" -XAtc "select current_database(), current_setting('server_version')"
DATABASE_URL="$LIVE" DATABASE_CA_CERT="$(cat /srv/tw/ca.crt)" node scripts/ops/tls-check.mjs; echo "tls-check exit=$?"
```

**Alternative if `DATABASE_CA_CERT` was not set.** Fetch the chain from the server with `openssl s_client -starttls postgres -connect <host>:25060 -showcerts </dev/null`. This is trust on first use: before production relies on it, compare the CA subject and expiry with the panel's certificate.

**Pass:**
- `defaultdb | 18.x`;
- `tls-check exit=0`.

`verify-full` passing means strict TLS works: AP-5 needs no exception. If only `sslmode=verify-ca` passes, use that mode in §6. Nothing weaker is used without PD-95-10.

**After any reconnect, start with `. /srv/tw/env.sh`.** The connection string is not stored: re-enter it at the S-5 prompt.

### Dry run D (optional; read only to production; no downtime)

| # | Block | Pass |
|---|---|---|
| D-1 | `DATABASE_URL="$LIVE" bash scripts/dr/backup.sh --kind database --label dryrun --no-tar > /srv/tw/log/d1.log 2>&1; echo exit=$?; P=$(ls -d $BACKUP_DIR/tempworks-dr_* \| sort \| tail -1); bash scripts/dr/verify.sh "$P"; df -h /srv` | exit 0; verify OK; free disk ≥ 5 × the package size |
| D-2 | `bash scripts/dr/restore.sh "$P" --target-url "$LOCAL/tw_local_dry" --create-db --no-owner > /srv/tw/log/d2.log 2>&1; echo exit=$?` | exit 0 |
| D-2b | **Schema reconciliation R1** (`99` §8; same commands on Linux): `node scripts/release/reconcile-production-schema.mjs fingerprint --db=$LOCAL/tw_local_dry --local-only --out=/srv/tw/ev/d-fp0.json`, then `… plan --db=$LOCAL/tw_local_dry --local-only --release-sha=$RC --out=/srv/tw/ev/d-r1-plan.json`, review it, then `… apply --db=$LOCAL/tw_local_dry --local-only --release-sha=$RC --approve=<planSha256> --evidence=/srv/tw/ev/d-r1-apply.json`, then `fingerprint … --out=/srv/tw/ev/d-fp1.json` and `… compare --before=/srv/tw/ev/d-fp0.json --after=/srv/tw/ev/d-fp1.json` | plan `PLANNED` with 0 blockers, 173 checks, and **exactly six** `exceptions` rows equal to `99` §8.6 (rows / missing parents 152/5, 4/4, 6/5, 3/3, 1/1, 1/1, each with a `setDigest`); apply `RECONCILED` with exactly those six constraints `NOT VALID` and six open records in `tempworks_reconciliation.r1_fk_exceptions`; compare `IDENTICAL` (every orphan row unchanged). **`BLOCKED`, `EXCEEDS_APPROVED_MAXIMUM`, a seventh relationship, different counts, or `CATALOG_STATE_UNRECOGNISED`: stop** (`99` §8.6, §10; `100` §16). Keep `d-r1-plan.json`: it is the approved reference for C-6b. |
| D-3 | `$RM status --db=$LOCAL/tw_local_dry --local-only --release-sha=$RC --evidence=/srv/tw/ev/d-status.json; echo exit=$?` | H1 – H13 recorded with the approved checksums; R1 – R14 pending; after D-2b VERIFY waits only on `saas_twp6_1` `DEPENDENCY_MISSING` and readiness lists 71 findings (14 + 57, `99` §2), with the six exception constraints listed under `validationPending` (never as validated); exit 0. **Anything else: stop** (`90`). |
| D-4 | `$RM upgrade --db=$LOCAL/tw_local_dry --local-only --release-sha=$RC --expect-pending-validation=6 --evidence=/srv/tw/ev/d-up.json; echo exit=$?; $RM verify --db=$LOCAL/tw_local_dry --local-only --release-sha=$RC --expect-pending-validation=6 --evidence=/srv/tw/ev/d-verify.json; echo exit=$?` | 14 applied; both outcomes `OK_PENDING_VALIDATION` (6), readiness 0 failures, `fullyValidated: false`; exit 0; note the time. Without the flag, or with another number, `upgrade` is refused `UNEXPECTED_PENDING_VALIDATION` before anything is applied (`100` F-9). |
| D-5 | `$PA register --url=$LOCAL/tw_local_dry --local-only --release-sha=$RC; $PA report --url=$LOCAL/tw_local_dry --local-only --out=/srv/tw/ev/d-p4.json` | register grants nobody |
| D-6 | the K5 and URL-base queries below | the K5 holders and the file URL bases |
| D-7 | draft K1 – K5 (+ R) as in C-8, with `--approval-ref=DRYRUN`; print each logical digest; apply them on the **dry copy only**; then run the companies-without-administrator report below | the digests and the companies with 0 administrators: send these to the approver (AP-2, PD-95-4) |
| D-8 | `psql "$LOCAL/postgres" -c "DROP DATABASE tw_local_dry"; rm -rf "$P"` | the dry copy and its package are gone |

**D-6: K5 holders** (on the dry copy; syntax checked on a local PostgreSQL):
```bash
psql "$LOCAL/tw_local_dry" -XAc "SELECT r.name AS role, m.old, m.new, EXISTS (SELECT 1 FROM role_permissions x JOIN permissions q ON q.id=x.\"permissionId\" WHERE x.\"roleId\"=r.id AND q.name=m.new) AS has_new FROM (VALUES ('reports:create','reports:export'),('recycle-bin:create','recycle-bin:restore'),('documents:create','documents:read')) m(old,new) JOIN permissions p ON p.name=m.old JOIN role_permissions rp ON rp.\"permissionId\"=p.id JOIN roles r ON r.id=rp.\"roleId\" AND r.\"deletedAt\" IS NULL ORDER BY 1,2"
```
**D-6: file URL bases:**
```bash
psql "$LOCAL/tw_local_dry" -XAc "SELECT split_part(\"fileUrl\",'/',3) AS host, count(*) FROM documents WHERE \"fileUrl\" LIKE 'http%' GROUP BY 1"
```
**Companies without an administrator** (D-7 and C-9). Run this after the sets are applied on the copy. It uses the release's own local-only report, `administration-impact.ts`, which applies the canonical D-01 definition: the same code the API enforces. The impact transaction is always rolled back. `DB` is `tw_local_dry` in D-7 and `tw_local_cutover` in C-9.
```bash
IDS=$(npx --no-install ts-node --transpile-only scripts/permissions/administration-impact.ts --url=$LOCAL/$DB --local-only --entry="GRANT:System Admin:tenants:manage-members" | jq -r '.tenantsWithoutAdministratorBefore | join(",")')
psql "$LOCAL/$DB" -XAc "SELECT id, name FROM tenants WHERE id = ANY(string_to_array('$IDS', ','))"
```
An empty result means every active company has an authorized administrator.

### Window C (AP-4; AP-2 and AP-3 decided; not overlapping the database patch)

| # | Action | Pass, or stop |
|---|---|---|
| C-1 | Announce the window. Re-run `. /srv/tw/env.sh` and the S-5 hidden prompt if the Console reconnected. | — |
| C-2 | **Freeze. Panel: production app → Settings → Archive app.** Archiving stops every backend instance: HTTP, scheduler, mail worker, digests, reminders, storage purge. **A maintenance page alone is not relied on.** | the panel shows the app archived, with no running instance |
| C-3 | `psql "$LIVE" -XAc "SELECT usename, application_name, client_addr, count(*) FROM pg_stat_activity WHERE datname='defaultdb' AND pid<>pg_backend_pid() GROUP BY 1,2,3"`; wait 5 minutes and repeat; `W0=$(writes "$LIVE"); date -u; echo W0=$W0` | no application session remains. Otherwise stop: a writer still exists. |
| C-4 | **T0 dump:** `DATABASE_URL="$LIVE" bash scripts/dr/backup.sh --kind database --label T0 --no-tar > /srv/tw/log/c4.log 2>&1; echo exit=$?; T0=$(ls -d $BACKUP_DIR/tempworks-dr_* \| sort \| tail -1); bash scripts/dr/verify.sh "$T0"` | exit 0; verify OK |
| C-5 | `[ "$(writes "$LIVE")" = "$W0" ] && echo FROZEN` | `FROZEN`. Otherwise stop, and roll back with §8 R-A. |
| C-6 | `bash scripts/dr/restore.sh "$T0" --target-url "$LOCAL/tw_local_cutover" --create-db --no-owner > /srv/tw/log/c6.log 2>&1; echo exit=$?; [ "$(digest "$LIVE")" = "$(digest "$LOCAL/tw_local_cutover")" ] && echo EQUAL` | exit 0; `EQUAL` |
| C-6b | **Schema reconciliation R1**: D-2b with `tw_local_cutover` and evidence `/srv/tw/ev/c-…`. The cut-over plan hash differs from the dry run (the data differs) and must be reviewed again before `apply`. **Orphan re-plan gate (`100` F-7, §16):** compare each exception's `rows`, `missingKeys`, `rowsWithoutTenant` and `setDigest` with `d-r1-plan.json`. Any increase or changed set, even within the maxima, stops the cut-over for explicit review and approval. | as D-2b, and every exception equal to the dry run |
| C-7 | **The 14 migrations** (§7.1): `$RM status …`, then `$RM upgrade …`, then `$RM verify …`, each with `--db=$LOCAL/tw_local_cutover --local-only --release-sha=$RC --evidence=/srv/tw/ev/c-<step>.json` | status as in D-3; `upgrade` and `verify` with `--expect-pending-validation=6`: exit 0, `OK_PENDING_VALIDATION` (14 applied) |
| C-8 | **Permissions:**<br>1. `$PA register --url=$LOCAL/tw_local_cutover --local-only --release-sha=$RC`;<br>2. `$PA report … --out=/srv/tw/ev/c-p4-before.json`;<br>3. draft each approved set, for example `$PA draft --url=$LOCAL/tw_local_cutover --local-only --release-sha=$RC --id=K1 --approval-ref=<AP-2 ref> --entry="GRANT:System Admin:tenants:manage-members" --out=/srv/tw/ev/K1.json`;<br>4. compute the logical digest (§5) and compare it with the approved one;<br>5. if equal: `$PA apply --url=$LOCAL/tw_local_cutover --local-only --release-sha=$RC --change-set=/srv/tw/ev/K1.json --checksum=$(jq -r .checksum /srv/tw/ev/K1.json)`;<br>6. finally `$PA report … --out=/srv/tw/ev/c-p4-after.json`. | Every digest equals the approved digest. A different digest, or any `expectedPrevious` mismatch, means production changed after approval: **stop** that set and re-review it. P4 after: only the approved entries differ. |
| C-9 | the companies-without-administrator report (below D-8), with `DB=tw_local_cutover` | every company listed has a recorded PD-95-4 decision; otherwise stop |
| C-10 | **U1:** `DATABASE_URL="$LOCAL/tw_local_cutover" bash scripts/dr/backup.sh --kind database --label U1 --no-tar > /srv/tw/log/c10.log 2>&1; U1=$(ls -d $BACKUP_DIR/tempworks-dr_* \| sort \| tail -1); bash scripts/dr/verify.sh "$U1"` | verify OK |
| C-11 | **Transfer.** First, in the panel: Databases → the cluster → **Users & Databases → Add database** `tempworks_r1` (empty; AP-4). Then `bash scripts/dr/restore.sh "$U1" --target-url "$R1" --no-owner > /srv/tw/log/c11.log 2>&1; echo exit=$?; [ "$(digest "$R1")" = "$(digest "$LOCAL/tw_local_cutover")" ] && echo EQUAL; WR=$(writes "$R1"); echo WR=$WR; [ "$(writes "$LIVE")" = "$W0" ] && echo DEFAULTDB-UNTOUCHED` | exit 0; `EQUAL`; `DEFAULTDB-UNTOUCHED`. **Never** `--drop-existing` or `--yes`. |
| C-12 | **GO / NO-GO (AP-6)**, recorded with the time. GO requires: C-3 – C-11 passed; AP-2, AP-3, AP-5 and PD-95-4 settled. | **NO-GO:** §8 R-A, with no loss |
| C-13 | **Deploy (one spec edit).** Panel: production app → Settings → App Spec → **Edit**, then in one save:<br>1. backend: the branch, `deploy_on_push: false`, and the env changes of §6, with each new secret typed as a plain value with `type: SECRET` (encrypted on save);<br>2. frontend (same app): the branch, `deploy_on_push: false`;<br>3. `maintenance: {enabled: true, archive: false}`.<br>Save. | one deployment starts. The old code can never start against `tempworks_r1`, because the source switches in the same save. |
| C-14 | **Backend health (read only):** Runtime Logs | both instances print `Schema ready: 27 migrations verified, …`; no `AuthConfig`, `SchemaReadiness` or TLS error; no restart loop for 10 minutes |
| C-15 | **Frontend:** the deployment is Active, with build variables unchanged. A separately hosted frontend is deployed now, after the backend. | Active |
| C-16 | **Admit users:** Settings → maintenance **off**; then post-GO acceptance A-1 – A-8 (`95` §12.4) with real accounts. Test records are labelled and removed afterwards. | pass |
| C-17 | T + 24 h (or earlier, once stable): §9 cleanup | — |

**If the spec cannot be edited while archived (C-13).** S-1 offers a safe test: archive `tw-cutover`, try an App Spec edit, then restore it. Do this test before the dry run, while nothing is running in the worker.

If editing is refused, **do not unarchive production with its old configuration after T0**: that would resume writes and jobs on `defaultdb`. Stop at C-12 with NO-GO, and decide before the next window.

### 7.1 The 14-migration sequence (requirement 4)

**One `upgrade` call** applies them strictly in the manifest order. Each runs in its own verified transaction, under the advisory lock `tempworks.release-migrate`, after a preflight that is re-checked under the lock.

| | |
|---|---|
| Expected before | H1 – H13 recorded with the approved checksums (`95` §9.2) |
| Sequence | R1 `saas_p7a_1_startup_schema_consolidation` → R2 `saas_sec35_attendance_lock_isolation` → R3 `saas_tw006_contract_termination_document` → R4 `saas_bd32_unified_profile_notes` → R5 `saas_tw005_document_procurement` → R6 `saas_tw023_document_notification_mute` → R7 `saas_tw022_expiry_reminder_intervals` → R8 `saas_tw021_notification_delivery_controls` → R9 `saas_twp6_1_notification_reliability` → R10 `saas_twp6_2_document_requirement_refs` → R11 `saas_twp6_3_note_reminders` → R12 `saas_twp6_4_appointments` → R13 `saas_twp6_5_financial_batches` → R14 `saas_p7a_rbac_1_role_permission_history` |
| Expected after | 27 history rows; the catalogue equals `expected-schema.json` (`verify`), with the six approved exception constraints present as `NOT VALID` and reported as pending validation (`100`). The app logs `Schema ready: 27 migrations verified …` and one `schema.validation-pending` warning (count 6). |
| Failure | the failing migration rolls back alone. Fix the copy and re-run `upgrade`, which continues from the first unrecorded migration. Or abort: nothing has reached production before C-11. |
| Never | `prisma migrate deploy` / `resolve`; `db push`; hand-written history rows; editing an applied migration |

## 8. Rollback (requirement 9)

| Id | When | Action | Data |
|---|---|---|---|
| **R-A** | any point **before C-13**, including NO-GO | Panel: **Restore app** (unarchive). The old app resumes on `defaultdb`, which is unchanged since T0 (`W0`). `tempworks_r1`, if created, is left in place unused; deleting it is an AP-7 decision. | **no loss** |
| **R-B** | after C-13, **before new production writes**: users not yet admitted and `writes "$R1"` = `WR` | Panel: App Spec → Edit → paste the **0-1 spec file** (the original: old branch, `defaultdb`, previous variables) → Save. The old code redeploys on the unchanged `defaultdb`. Check whether any notification was sent: the outbox and mail logs on `tempworks_r1`. | **no loss**, apart from any notification already sent |
| **R-C** | **after new production writes** (users admitted, or `writes "$R1"` ≠ `WR`) | **Roll forward** (preferred): fix, then redeploy the corrected commit on `tempworks_r1`. An emergency return to `defaultdb` is **lossy** and needs AP-7: every change since GO is lost (inserts, updates, deletions, relationship and financial changes), uploads since GO become orphaned objects, and sent e-mails cannot be recalled. `createdAt` / `updatedAt` exports are **not** a reconciliation method. | loss of all post-GO changes |

**Recovery points:**
- `defaultdb` itself, unchanged from T0;
- the provider's backups and point-in-time restore of the cluster;
- the T0 and U1 packages, which live in `tw-cutover` until cleanup;
- the downloaded 2026-12-07 SQL backup, whose restore is untested.

The documents bucket has no separate backup (accepted risk). The cutover itself writes nothing to the bucket.

## 9. Cleanup (after stabilization; AP-7)

1. **Remove the deploy key** in GitHub.
2. **Delete the `tw-cutover` app.** Its disk, the local copies, the packages and the session variables go with it.
3. **Deferred decisions:**
   - merging PR #1, then pointing the components back at `main`;
   - Trusted Sources (C-2 of `95`);
   - scheduled backups;
   - CS-T3;
   - `finance:bulk-create`;
   - the eventual fate of `defaultdb` (never automatic).

## 10. Estimated durations

The database is under 1 GiB (disk use 7 – 8 % of 10 GiB).

| Phase | Estimate |
|---|---|
| Setup S | about 30 minutes |
| Dry run D | about 30 – 60 minutes |
| Window C | about 45 – 90 minutes of downtime; D-1 – D-4 measure the dump, restore and upgrade times |
