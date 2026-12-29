# Phase 7B — provider console and storage: read-only checklist

Covers checklist items **1, 8, 9 (instance count), 19, 20, 21 and 22 (metadata)**. Use it together with `README.md`.

> **The provider has not been confirmed.** The repository's configuration (`.do/`, `DO_SPACES_*`, `doctl` in `docs/70`) points to
> DigitalOcean App Platform, Managed PostgreSQL and Spaces. Docs 89 and 93 record this as **UNVERIFIED**. The operator confirms the
> provider in **P-00** before anything else. If it is not DigitalOcean, follow the same steps with that provider's read-only
> equivalents, and record it as `provider.name` in `operator-input.json`. In that case skip the `doctl` commands; the files under
> `raw/provider/` can then be left out, and the affected items stay `BLOCKED` with a manual-input note.

## Rules for every step

| Rule | Detail |
|---|---|
| Read only | Do not change a setting, scale, redeploy or restart anything. Do not purge the CDN, change an ACL or policy, or create, start, download or restore a backup. |
| No secret values | Never reveal, copy, export, photograph or paste a secret value. Some console pages show values: leave them hidden (••••). Record only that a secret is present and its type. |
| No confidential content | Do not open, preview or download objects (documents, photos, contracts) or backup archives. |
| Least privilege | Use a **read-only** provider token or a **viewer** console account. The account owner provides it; the toolkit never creates one. Never use the application's own keys or a full-access token. |
| Where files go | Exports go to `<evidence folder>\raw\provider\` on your computer, **outside the repository**. They are raw evidence: never commit, upload, e-mail or paste them. Only `sanitized\` leaves your computer. |
| No screenshots in the bundle | Screenshots can show hosts, ids and values. If you take any for yourself, keep them in `raw\` and never share them. |

## P-00 — confirm the provider (all items)

1. In the provider console, open the project that hosts TempWorks.
2. Confirm that the backend API, the frontend, PostgreSQL and object storage run there.
3. Record the result in `operator-input.json`: `"provider": { "name": "DigitalOcean", "confirmed": true }`.

## doctl setup (read-only token, DigitalOcean only)

The account owner creates a personal access token with **read scope only** (custom scopes: `*:read`; never `*:create`, `*:update` or
`*:delete`). They give it to you through their usual secure channel. **Never through this repository, a PR, a chat or e-mail.**

```powershell
doctl auth init --context phase7b-readonly          # paste the token at doctl's own hidden prompt
doctl auth switch --context phase7b-readonly
doctl account get                                    # shows the account e-mail and status; nothing is changed
```

`doctl` stores the token in its own configuration file. Remove it at the end: `doctl auth remove --context phase7b-readonly`.

## P-01 — deployment revision (item 1)

```powershell
doctl apps list                                      # find <app-id>; note it only on your computer
doctl apps get <app-id> -o json > "$Out\raw\provider\app.json"
doctl apps list-deployments <app-id> -o json > "$Out\raw\provider\deployments.json"
```

**Console alternative:** App Platform → the app → *Activity* → the active deployment → its commit. Record the full commit hash
in `operator-input.json` as `deployedRevision.sha`, with `deployedRevision.method` (for example `"App Platform console"`).

**Expected:** the original-import **baseline** revision `63527e88f8b4b93c02cddeb78912b69be2028526`. The release is not deployed and PR #1 is unmerged.
Any other revision is a finding. The release revision `5864a0ae…` is a finding too: the release must not be in production yet.

## P-02 — backend and frontend configuration (items 8, 9)

`app.json` (from P-01) already holds the app spec. `assess-provider.mjs` reduces it as follows:

- **Allow-listed names** (`NODE_ENV`, `TENANT_*`, `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED`, `UPLOAD_STORAGE_DRIVER`, `JWT_*_EXPIRES_IN`, `BACKUP_*` settings, `PG_BIN_PATH`, …): the value is kept.
- **Secret names** (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET`, `DATABASE_URL`, `DO_SPACES_*_KEY`, `RESEND_API_KEY`, …): only *present* and the provider type are kept. Type `SECRET` means encrypted. A secret of type `GENERAL` (plain text) is a **finding**.
- **Every other backend name:** the name only.
- **Frontend (static site):** variable names only. Build-time variables are shipped to every browser, so a secret-looking name there is a **finding** (FE-01).
- **Instance count and autoscaling** of the services: these feed item 9.

**Console checks that the export cannot answer.** Answer them in `operator-input.json`; `CONFIG-ASSERTIONS.md` explains each one.

- **C-02:** are the four secrets each long enough and pairwise different?
  - Compare them only inside the console's reveal dialog, or with the person who set them.
  - Do not copy them anywhere, including into a text editor or the clipboard history.
  - If you cannot compare them without copying, leave `null` (the item stays `BLOCKED`).
- **C-04 – C-06:** do the recorded values match the BD-02 decision? BD-02 is still pending, so `null` is expected until the product owner records it.
- **T-01 – T-04:** the proxy chain, `trust proxy`, the instance count and a shared throttling store. Answer from the app spec and your own knowledge. Never test throttling against production.

## P-03 — PostgreSQL service (items 2, 22)

```powershell
doctl databases list --format ID,Name,Engine,Version,NumNodes,Region,Status,Size --no-header > "$Out\raw\provider\databases.txt"
doctl databases backups <database-id> -o json > "$Out\raw\provider\db-backups.json"
```

- **Never** run `doctl databases list` without `--format`, `doctl databases list -o json`, `doctl databases get …` or `doctl databases connection …`. Their output contains the **connection URI with credentials**.
- The `--format` list above leaves them out. If doctl rejects a column name, stop: do not fall back to the default output. `assess-provider.mjs` drops the ID and Name columns.
- `databases backups` lists the date and size of each managed backup. Nothing is downloaded or restored.
- **Expected:** the engine is `pg`, version 13 – 18 (it must agree with item 2); a managed backup no older than 48 h.
- **Integrity:** the managed service does not expose a checksum for its backups.
  - The application's own backup register (`system_backups`, query Q-22) records a checksum and a verification result.
  - Item 22 uses both. No archive is downloaded to recompute anything. The restore part stays `DEFERRED_BY_AUTHORIZATION`.

## P-04 — object storage bucket policy and ACL classes (items 19, 20, 22)

The `storage` step does this with a **read-only Spaces key**. The account owner creates the key: the bucket only, *Read* permission, no write or delete.

- The toolkit sends only `ListObjectsV2`, `GetBucketPolicy`, `GetBucketAcl`, `GetBucketCors` and `GetObjectAcl`. Any other command is refused **before** a request is made, including `GetObject`, `HeadObject`, `Put*`, `Delete*` and `Copy*`.
- The object keys are classified in memory with the application's own `storage-asset-policy.ts`. Only counts per class × ACL leave the process. **No object key is written, not even to `raw\`.**
- If the key may list objects but not read policies or ACLs, the affected results come back as unknown. The item is then `BLOCKED`, never assumed private.

**Console cross-check (optional, read only):** Spaces → the bucket → *Settings*.

- *File Listing* should be **Restricted**.
- *CORS* should name only the application's origins.
- Do not change anything.

## P-05 — CDN (item 21)

```powershell
doctl compute cdn list -o json > "$Out\raw\provider\cdn.json"
```

- The toolkit records whether an endpoint fronts the application bucket, its TTL and whether a custom domain is set. The origin and endpoint host names are not copied.
- Then answer in `operator-input.json` with `cdn.formerlyPublicObjectsMayBeCached`:
  - `true` if objects were public-read while the CDN served them (they can stay cached until a purge);
  - `false` if you know they were not;
  - `null` if unknown.
- **Do not purge the CDN.** A purge is a change and needs its own authorization (SEC-16 conversion plan).

## P-06 — backups in object storage (item 22)

Done by the `storage` step when `backupBucket` and `backupPrefix` are set in `storage-target.json`. It reports:

- the object count;
- the newest object's age and size;
- whether any backup object is public-read.

No backup archive is opened or downloaded.

## After the checklist

```powershell
.\phase7b.ps1 -Step provider -Out $Out -Bucket <application-bucket-name>
doctl auth remove --context phase7b-readonly
```

Exit 2 means some exports are missing; the items that need them stay `BLOCKED`. Continue with `bundle` and `validate`. Then delete
`raw\provider\` when the reviewer no longer needs it.
