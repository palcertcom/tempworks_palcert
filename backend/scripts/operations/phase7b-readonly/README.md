# TempWorks Phase 7B — operator-side read-only assessment toolkit

This toolkit collects the operational evidence for checklist items 1 – 36 (docs 74, 89 – 93) **from the product owner's own
authorized computer**. It reads production **read-only**, writes raw evidence **outside the repository**, and produces a
**sanitized bundle** (counts, non-sensitive assertions, pseudonymous identifiers) that can be handed to the reviewer.

> **Status.** Preparing and testing this toolkit does **not** complete Phase 7B. Phase 7B stays **`PHASE_7B_BLOCKED`** until an
> authorized operator runs it against production with a dedicated read-only role, and the reviewer accepts the sanitized bundle.
> Synthetic test bundles always report `PHASE_7B_BLOCKED`.

| | |
|---|---|
| **Run it** | on the product owner's own computer, with read-only credentials that the account owner provides |
| **Never** | from CI, from a shared server, from a cloud session or by anyone who is not authorized for production |
| **It never** | writes to the database, takes a row lock, runs DDL / DML, migrations, backfills, seeds, permission sync or change sets, starts or loads the application, downloads an object or backup, restores anything, or changes a provider setting |

## Contents

| File | What it is |
|---|---|
| `phase7b.ps1` | **Windows PowerShell launcher** (5.1 or 7+): prerequisite checks, hidden credential prompts, typed target confirmation |
| `phase7b.sh` | portable shell launcher (Linux, macOS, WSL, Git Bash): the same steps |
| `assess-db.mjs` | database assessment: `identify` (identity only) → `assess` (effective-privilege preflight, then the query pack) |
| `assess-provider.mjs` | reduces the provider exports you made (PROVIDER-CHECKLIST.md) to a sanitized summary; makes no network call |
| `assess-storage.mjs` | object-storage **metadata** (list, policy, ACL, CORS) through a client that can only send five read commands |
| `build-bundle.mjs` | evaluates items 1 – 36 and writes the sanitized bundle with a manifest |
| `validate-bundle.mjs` | checks the bundle (structure, rules, leaks) before it leaves your computer |
| `lib/` | `core` (credentials, sessions, statement guard, pseudonyms), `preflight` (identity, effective privileges), `schema`, `pack` (queries), `admin` (administrator availability), `items` (status rules) |
| `QUERIES.md` | every query: purpose, items, expected output, limits, required objects (generated from the code) |
| `ITEM-MAP.md` | items 1 – 36 → method, and the items that need your input (generated from the code) |
| `PROVIDER-CHECKLIST.md` | read-only provider console / CLI steps (items 1, 8, 9, 19 – 22) |
| `CONFIG-ASSERTIONS.md` | assertions C-01 – C-09, FE-01 and topology questions T-01 – T-04 (items 8, 9) |
| `target.example.json`, `storage-target.example.json`, `operator-input.template.json` | templates: copy them **outside** the repository and fill them in there |
| `test/phase7b-toolkit.test.mjs` | synthetic verification on a throwaway local PostgreSQL (developers only; never production) |

The toolkit reuses existing read-only code from the repository:

- `scripts/release/lib/catalog.mjs`: catalog and diff;
- the application's own `schema-readiness.ts` check, transpiled in memory;
- `scripts/security/legacy-unlinked-inventory.mjs`;
- `scripts/saas/document-type-refs/reconcile.mjs`;
- the read-only P4 reconciliation of `prisma/permissions/permission-core.cjs`;
- `storage-asset-policy.ts`.

It does **not** load the application (no Nest, no Prisma client, no startup code). It does not call the local-only release
migration tool, the permission administration tool or `administration-impact.ts`, and leaves their local-only restrictions as they are.

---

## 1. Prerequisites

### 1.1 On your computer

- **Git checkout** of this branch (the toolkit revision is recorded in the bundle), at a path you control.
- **Node.js 20 or newer** (`node -v`).
- **Backend dependencies:** in the checkout's `backend` folder run `npm ci` once. The toolkit needs `pg`, `typescript` and `@aws-sdk/client-s3`.
- **Evidence folder outside the checkout**, for example `D:\phase7b-evidence`, on an encrypted disk (BitLocker / FileVault). The toolkit refuses a folder inside the repository.
- **Provider CA certificate** for the database (DigitalOcean: database → *Overview* → *Download CA certificate*), saved in the evidence folder.
- **Provider CLI** with a **read-only** token (DigitalOcean: `doctl`, token scope `*:read`), only for the provider step. The console alone also works.
- **No session recording** while you type credentials (no `Start-Transcript`, no screen recording or sharing).

### 1.2 A dedicated read-only database role (provided by the database administrator)

The toolkit **never creates or changes an account**. It refuses the application's role, the provider's default administrator and any
role that can write. The database administrator (the account owner) creates the role beforehand, for example with the provider's
SQL console. This is a template; the password is set by them and given to you through their usual secure channel:

```sql
CREATE ROLE tw_phase7b_ro LOGIN PASSWORD '<chosen by the DBA>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 2 VALID UNTIL '<a date a few days ahead>';
GRANT CONNECT ON DATABASE <database> TO tw_phase7b_ro;
GRANT USAGE ON SCHEMA public TO tw_phase7b_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO tw_phase7b_ro;     -- or, PostgreSQL 14+: GRANT pg_read_all_data TO tw_phase7b_ro;
ALTER ROLE tw_phase7b_ro SET default_transaction_read_only = on;
ALTER ROLE tw_phase7b_ro SET statement_timeout = '30s';
-- After the assessment: DROP ROLE tw_phase7b_ro;  (or let VALID UNTIL expire)
```

**What the role must not have:**

- membership in a role that can write;
- ownership of anything;
- `CREATE` on the database or a schema;
- write-capable predefined roles (`pg_write_all_data` and so on).

The preflight checks all of this (§3). If no such role is available, **stop**: the assessment cannot proceed. Using the
application's or an administrator's credentials instead is refused, both by policy and by the toolkit (`APPLICATION_ROLE_NOT_ALLOWED`,
`ROLE_SUPERUSER`, `DATABASE_OWNER`, …).

**Managed PostgreSQL (DigitalOcean):**

- Connect to the **direct** port (25060). The pool port does not keep the session settings.
- On PostgreSQL < 15, `PUBLIC` still holds `CREATE` on schema `public`, so every role inherits it. The preflight refuses this unless
  `acknowledge.publicSchemaCreateFromPublic` is `true` in the target file. It is then reported as an item 7 finding.

### 1.3 Read-only object-storage key (provided by the account owner)

This key is used only for the storage step. It must be limited to the application bucket (and the backup bucket) with read
permission. It must not have write or delete permission. See PROVIDER-CHECKLIST.md P-04.

### 1.4 Credential handling (all steps)

| Where a credential may be | Where it must never be |
|---|---|
| the launcher's hidden prompt (`Read-Host -AsSecureString` / `read -s`), passed to **one** node process in its environment, removed afterwards | source code, command-line arguments, repository files, the target / input files, PR descriptions, logs, screenshots, CI artifacts, generated evidence |
| your own `pgpass.conf` (`-UsePgpass`) | this conversation or any chat, e-mail or ticket |
| `doctl`'s own credential store (read-only token, removed at the end) | |

**How the toolkit enforces this:**

- It ignores `PGPASSWORD`, `DATABASE_URL` and `PGSERVICE`.
- It refuses arguments named like a password, secret, token, key or URL.
- It refuses target files that contain a credential field or a connection string.
- It never prints a connection string.
- It scrubs the password out of every error message.
- The validator can prove that a given value appears in no bundle file (`--probe-env`).

---

## 2. Windows PowerShell — step by step

Open **Windows PowerShell** (not as administrator) and set the two folders:

```powershell
$Repo = 'C:\src\tempworks_palcert'                    # your checkout
$Out  = 'D:\phase7b-evidence'                         # OUTSIDE the checkout
cd "$Repo\backend\scripts\operations\phase7b-readonly"
```

If PowerShell refuses to run the script (execution policy), allow it for this window only:
`Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`.

**Step 1 — prerequisites.**

```powershell
.\phase7b.ps1 -Step check -Out $Out
```

Expected: `OK: Node v2x…; dependencies present; evidence folder … is outside the repository.`

**Step 2 — target file.** Copy the template into the evidence folder and fill it in (Notepad is fine):

```powershell
Copy-Item .\target.example.json "$Out\target.json"
Copy-Item .\operator-input.template.json "$Out\operator-input.json"
Copy-Item .\storage-target.example.json "$Out\storage-target.json"
notepad "$Out\target.json"
```

Fill in:

- `host`, `port` (25060), `database`, `user` (the read-only role);
- `sslmode` `verify-full`, `sslRootCert` (the CA file path);
- `expected.database`, `expected.user`, `expected.serverMajor`;
- `applicationRoles`: the role the application connects as, e.g. `doadmin` (name only).

Leave `expected.fingerprint` as `null`. **No password.**

**Step 3 — identify the target.** You are asked for the read-only role's password (hidden):

```powershell
.\phase7b.ps1 -Step identify -Target "$Out\target.json" -Out $Out
```

The output shows `target: … database=… user=… server=16 recovery=false tls=true` and `fingerprint: <16 hex>`. No application
table is read. Check that the database, user and server match the target you were authorized to assess. If not, **stop**.

**Step 4 — assess the database.**

```powershell
.\phase7b.ps1 -Step assess-db -Target "$Out\target.json" -Out $Out
```

The launcher identifies again, then asks you to **type the fingerprint** (anything else stops). Then:

- **`preflight: REFUSED — <codes>`** (exit 3): the role can write or administer something. No operational query was run. Give the
  codes to the database administrator (§3). Do not work around it with another account.
- **`preflight: ACCEPTED`**: the query pack runs. Each line shows `Q-xx OK` or another status. It ends with
  `assess: COMPLETE — 16/16` (exit 0) or `INCOMPLETE` (exit 2; see §5).

To retry single query groups later: `-Only Q-13,Q-29`.

**Step 5 — provider metadata.** Follow PROVIDER-CHECKLIST.md: write the exports into `$Out\raw\provider\`
(`New-Item -ItemType Directory "$Out\raw\provider" -Force`), then:

```powershell
.\phase7b.ps1 -Step provider -Out $Out -Bucket <application-bucket-name>
```

**Step 6 — storage metadata.** Fill in `storage-target.json` (endpoint, region, bucket, backup bucket / prefix; **no key**), then:

```powershell
.\phase7b.ps1 -Step storage -StorageTarget "$Out\storage-target.json" -Out $Out
```

You are asked for the read-only key id and secret (hidden).

**Step 7 — your answers.** Edit `$Out\operator-input.json` (see ITEM-MAP.md *manual input* and CONFIG-ASSERTIONS.md).

- Use `true` / `false` only for what you actually checked. Use `null` for "not answered".
- Holder lists contain role names only; they are reduced to counts.

**Step 8 — build and validate the bundle.**

```powershell
.\phase7b.ps1 -Step bundle   -Out $Out -OperatorInput "$Out\operator-input.json"
.\phase7b.ps1 -Step validate -Out $Out
```

`bundle VALID` (exit 0) is required before anything leaves your computer. For a stronger check, prove that the database password
(or any other secret) appears in no bundle file. Type it at the hidden prompt; it is passed to the validator only through its environment:

```powershell
.\phase7b.ps1 -Step validate -Out $Out -ProbePassword
```

The validator's built-in leak rules run in any case.

**Step 9 — hand over.**

- Share **only** `$Out\sanitized\` (for example as a zip) with the reviewer, through the channel agreed with them. Do **not** commit it to the repository yourself.
- Keep `$Out\raw\` and `$Out\parts\` on your computer. They contain the pseudonym key and map, the operator files and the raw provider exports.
- Delete them when the reviewer confirms they are no longer needed.
- Ask the database administrator to drop the read-only role, and the account owner to revoke the read-only token and key.

### Linux / macOS / WSL

The same steps with `./phase7b.sh <step> --out=… --target=… --storage=… --input=… --bucket=… --only=… --use-pgpass --probe-password`.

---

## 3. Database preflight (before any operational query)

1. **Target file checks.** Production requires TLS (`require` / `verify-ca` / `verify-full`) and a non-loopback host; a synthetic target must be loopback. There must be no credential fields, and the timeout must be at most 30 s.
2. **Session.** The session is opened with `default_transaction_read_only=on`, `statement_timeout`, `lock_timeout=2s` and `idle_in_transaction_session_timeout=60s`. The application name is `tempworks-phase7b-readonly`.
3. **Identity** (`identify`): the database, session user, server version, recovery state, read-only settings and superuser flag. The fingerprint is sha256(system identifier | database oid | database name), cut to 16 characters. If the role may not read the system identifier, the output says which basis was used.
4. **Confirmation:** the typed fingerprint, or `expected.fingerprint`, must match. Any mismatch in database, user, fingerprint or server major refuses the run (`TARGET_MISMATCH`, `TARGET_NOT_CONFIRMED`, `TARGET_FINGERPRINT_NOT_CONFIRMED`).
5. **Effective privileges.** These are checked against **every role the session can reach**: its own role, every role it inherits from and every role it could `SET ROLE` to. The checks use `has_*_privilege` / `pg_has_role`, so privileges through membership or `PUBLIC` count. `information_schema` grant views are not relied on. Refusal codes:

| Code | Meaning |
|---|---|
| `ROLE_SUPERUSER`, `ROLE_CREATEROLE`, `ROLE_CREATEDB`, `ROLE_REPLICATION`, `ROLE_BYPASSRLS` | administrative attribute on a reachable role (BYPASSRLS = row-level security bypass) |
| `PREDEFINED_ROLE_NOT_READ_ONLY` | member of e.g. `pg_write_all_data`, `pg_signal_backend`, `pg_execute_server_program` (allowed: `pg_read_all_data`, `pg_read_all_settings`, `pg_read_all_stats`, `pg_stat_scan_tables`, `pg_monitor`) |
| `DATABASE_OWNER`, `SCHEMA_OWNER`, `RELATION_OWNER`, `FUNCTION_OWNER` | owns something |
| `DATABASE_CREATE`, `SCHEMA_CREATE` | can create objects |
| `TABLE_WRITE_PRIVILEGE` | INSERT / UPDATE / DELETE / TRUNCATE / REFERENCES / TRIGGER (/ MAINTAIN) on a table or column, directly, inherited, via `SET ROLE` or via `PUBLIC` |
| `SEQUENCE_WRITE_PRIVILEGE` | USAGE / UPDATE on a sequence (`nextval` / `setval`) |
| `SECURITY_DEFINER_EXECUTE` | can execute a SECURITY DEFINER function in an application schema |
| `APPLICATION_ROLE_NOT_ALLOWED` | the session or a reachable role is a declared application role |
| `SESSION_NOT_READ_ONLY` | the server did not apply `default_transaction_read_only` |

Warnings (the run continues): `ROLE_DEFAULT_NOT_READ_ONLY`, `DATABASE_TEMPORARY` (temporary tables only), `NO_SELECT_PRIVILEGE`,
`SCHEMA_CREATE_FROM_PUBLIC_ACKNOWLEDGED`.

## 4. The query pack

Sixteen query groups; QUERIES.md documents each one.

- **Statement guard.** Every statement passes a guard: `SELECT` / `WITH` / `SHOW` only. It blocks `FOR UPDATE` / `FOR SHARE`, multiple statements, and functions with side effects (`nextval`, `set_config`, advisory locks, `pg_sleep`, `dblink`, large objects, `pg_terminate_backend`, …).
- **Transactions.** Every statement runs in its own `REPEATABLE READ READ ONLY` transaction with `SET LOCAL statement_timeout` and `lock_timeout`, and ends with ROLLBACK.
- **Schema awareness.** The catalog is read first. Each query checks the tables and columns it needs and returns `ABSENT_OBJECT` for an older schema. Nothing is ever created.
- **Administrator availability (item 29)** gets two separate results:
  - the **current deployed semantics** (the baseline `assertCanManage` rule): OBSERVED only when item 1 confirms the baseline revision is deployed, otherwise APPROXIMATION and the item stays BLOCKED;
  - the **projected release semantics** (D-01: the System Admin role in that tenant **and** `tenants:manage-members`, with membership-role precedence, home-tenant fallback and home-source agency overrides) at cutover and after CS-T1: PROJECTION, never a verification.

  `membership_permission_overrides` is only counted. It is inactive (REV-080), and the toolkit never interprets or activates it.

## 5. Evidence layout, statuses and exit codes

```
<Out>\
  target.json, storage-target.json, operator-input.json     your files (no secrets)
  raw\        CONFIDENTIAL — stays on your computer
    db\identify.json, db\preflight.json, db\Q-xx.json        unsanitized query results (counts, ids, names)
    provider\…                                               your provider exports
    pseudonym.key, pseudonym-map.json                        HMAC key and map: pseudonym → real id
  parts\      db.json, provider.json, storage.json          sanitized parts
  sanitized\  run.json, preflight.json, items.json, 7b-01.json … 7b-36.json, operator-input.sanitized.json, SUMMARY.md, manifest.json
```

**What a sanitized file contains:**

- counts;
- catalog facts (table and column names, migration names);
- permission and catalog role names;
- non-secret allow-listed configuration values;
- pseudonyms (`user-…`, `tenant-…`, `dbrole-…`, `role-…`): HMAC-SHA256 with a per-assessment key that never leaves `raw\`.

**What it never contains:**

- e-mail addresses, names or real database ids;
- host names or connection details;
- object keys, document contents, photos or note bodies;
- secret values or their fingerprints.

**Item status:**

| Status | Meaning |
|---|---|
| `VERIFIED` | completely observed and as expected |
| `FINDING` | observed; it needs a decision or action before the release (never fixed by the toolkit) |
| `BLOCKED` | not completely observed: absent object, timeout, permission or missing input |
| `NOT_APPLICABLE` | the item does not apply |
| `DEFERRED_BY_AUTHORIZATION` | item 36, and the restore part of item 22 |
| `NOT_EXECUTED` | item 33: change sets are review documents |

**Basis:**

- `OBSERVED` and `MANUAL_ATTESTATION` count as evidence.
- `PROJECTION` and `APPROXIMATION` never make an item VERIFIED.
- `NOT_OBSERVED` means nothing was observed.

**Query status:** `OK`, `ABSENT_OBJECT`, `PERMISSION_DENIED`, `TIMEOUT` (with cause `statement_timeout` or `lock_timeout`),
`ERROR`, `REFUSED`, `REFUSED_BY_SERVER_READ_ONLY`.

- A TIMEOUT or other failure affects only its own group: the remaining groups still run.
- Groups left out with `-Only` are listed as `skipped`.
- Any group that is not OK, or any skipped group, marks the run incomplete, and the affected items are BLOCKED.

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | complete |
| `2` | incomplete (some groups not OK or skipped; exports missing) |
| `3` | refused (target, credentials, privileges, folder) |
| `4` | error |

`validate-bundle.mjs` exits 0 (valid) or 1 (invalid).

**Determination** (in `run.json`, a **proposal** for the reviewer):

- `PHASE_7B_BLOCKED` for synthetic evidence or for operational evidence with blocked items;
- `PHASE_7B_PARTIALLY_COMPLETED_PROPOSED` or `PHASE_7B_COMPLETED_PROPOSED` only for complete operational read-only evidence.

The reviewer decides.

## 6. Exclusions (doc 87 §2, authorization §9)

- **Item 22** is backup *metadata* only. Its restore part is `DEFERRED_BY_AUTHORIZATION`.
- **Item 36** is `DEFERRED_BY_AUTHORIZATION`.
- **Item 33** is `NOT_EXECUTED`.
- The toolkit never downloads a backup or creates a restored database. It never runs migrations on restored data, uses staging, or starts the application against production-derived data.

## 7. Information the reviewer needs to resume

Send the reviewer the following:

1. The `sanitized\` folder and the `bundle VALID` line.
2. The launcher output lines for `identify` and `assess`, minus the `target:` line if you prefer. They hold only the fingerprint, the preflight verdict, the per-query statuses and the summary line.
3. If refused: the refusal **codes** only. The fix is a database-administrator change to the read-only role, never another account.
4. If incomplete: which query groups timed out or were absent, and whether a retry (`-Only …`) is possible.
5. Your answers for the manual items (ITEM-MAP.md), already inside the bundle as `operator-input.sanitized.json`.
6. The provider confirmation (P-00) and, if the provider is not DigitalOcean, which steps were replaced.

**Never send:** a password, token, key, connection string, the `raw\` folder, the pseudonym key or map, screenshots, or provider exports.

## 8. Troubleshooting

| Message | Cause / action |
|---|---|
| `REFUSED: TLS_REQUIRED` / `CA_CERTIFICATE_REQUIRED` | production needs `sslmode` `verify-full` (or `require`) and, for `verify-*`, `sslRootCert` |
| `REFUSED: TARGET_FILE_CONTAINS_CREDENTIAL_FIELD` | remove the password / URL field from the target file |
| `REFUSED: OUTPUT_INSIDE_REPOSITORY` | choose an evidence folder outside the checkout |
| `ERROR: CONNECTION_FAILED` | host, port 25060, trusted sources (the provider's firewall must allow your IP: an account-owner change), or certificate |
| `preflight: REFUSED — …` | §3; the database administrator narrows the role |
| `Q-xx TIMEOUT (lock_timeout)` | another session holds a conflicting lock; retry later with `-Only Q-xx` |
| `Q-xx TIMEOUT (statement_timeout)` | the query took longer than `statementTimeoutMs` (maximum 30 s); retry at a quieter time |
| `Q-xx ABSENT_OBJECT` | the production schema is older than the query needs; reported as BLOCKED, nothing to fix in 7B |

## 9. For developers: synthetic verification

```bash
cd backend
node --test --test-concurrency=1 --test-reporter=spec scripts/operations/phase7b-readonly/test/phase7b-toolkit.test.mjs
node scripts/operations/phase7b-readonly/gen-docs.mjs --check
```

The test suite:

- starts a throwaway PostgreSQL cluster (initdb in a temporary folder, loopback only, deleted afterwards);
- runs the release gate's `migrations()` stage;
- uses **synthetic data only**;
- never contacts a provider or production.

Set `PHASE7B_SAMPLE_OUT=<dir>` to keep the sample sanitized bundle. After changing `lib/pack.mjs` or `lib/items.mjs`, run
`node gen-docs.mjs`.
