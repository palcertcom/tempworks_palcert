# 24 — Storage Asset Inventory and Historical Object Migration Plan

| Field | Value |
|---|---|
| Phase | 1.1-C (REV-026 / SEC-16) |
| Tool | `backend/scripts/saas/storage-asset-inventory.ts` (compiled: `dist/scripts/saas/storage-asset-inventory.js`) |
| Related | `23` §2 (storage model), `26` (deployment and rollback), `25` §4 (`DOCC-INVENTORY-01`) |
| Status | Tool implemented and verified on the **synthetic** fixture only. **It has never been run against production.** The conversion procedure below has **not** been executed anywhere. |

## 1. Why an inventory is needed

Phase 1.1-C makes **new** confidential uploads private and stops serving confidential files through the anonymous static route. It does not touch objects that already exist:

- objects uploaded to Spaces before this phase keep their `public-read` ACL and stay reachable by their URL directly from the bucket;
- rows reference files in several historical formats;
- some rows may point at files that no longer exist, at the same object as another row, or at locations no code path recognises.

SEC-16 is **not closed** until the historical confidential objects are converted (§5) and verified (§6).

## 2. What the tool reads

Every column that stores a file locator:

| Source | Column |
|---|---|
| `documents` | `fileUrl` |
| `financial_record_attachments` | `fileUrl` |
| `vehicle_documents` | `fileUrl` |
| `employee_work_history_attachments` | `fileUrl` |
| `profile_note_attachments` | `fileUrl` |
| `users`, `employees`, `applicants`, `application_drafts` | `photoUrl` |
| `application_drafts` | `documents[].url` (JSON) |
| `agencies`, `company_export_profiles` | `logoUrl` |
| `tenants` | `branding.*Url` (JSON) |
| `system_settings` | `branding.*url` keys |

A source whose table does not exist is reported as `skipped: table absent`.

## 3. What it reports

Per source: number of rows and references, then counts (and, with `--ids`, row references) by:

- **Locator format**: `CURRENT_BASE` (`DO_SPACES_PUBLIC_URL`), `LEGACY_BASE` (`STORAGE_LEGACY_PUBLIC_URLS`), `UPLOADS_PATH` (`/uploads/…`), `BARE_KEY`, `DATA_URI`, `EXTERNAL_URL`, `INVALID`, `EMPTY`.
- **Asset class**: `confidential`, `personal-image`, `public-asset` (from the key, `classifyStorageKey`; unknown → confidential).
- **Local presence** (local driver roots, `lstat` only): `PRESENT`, `MISSING`, `SYMLINK` (never followed), `NOT_LOCAL`.
- **Remote state** (only with `--remote-check --confirm-non-production` against an isolated store): `PRIVATE`, `PUBLIC_READ`, `ACL_UNKNOWN`, `MISSING`.

Findings across sources:

| Finding | Meaning | Action |
|---|---|---|
| `CONFIDENTIAL_PUBLIC_LOCATION` | a confidential object whose locator is a bucket URL (uploaded before 1.1-C unless converted) | **conversion work list** (§5) |
| `REMOTE_PUBLIC_CONFIDENTIAL` | confirmed by ACL probe: confidential and public-read | conversion work list (verified) |
| `MISSING_LOCAL` / `REMOTE_MISSING` | row without an object | product-owner review; no automatic deletion |
| `SYMLINK_LOCAL` | a symlink in the upload root (never served or followed) | operator review |
| `MULTI_REFERENCED` | one object referenced by several rows | convert once; review before any purge |
| `UNRECOGNIZED` | `INVALID` or `EXTERNAL_URL` locators (outside every approved location) | refused by the reader; product-owner review |

Output is JSON on stdout. It contains counts and row ids only — **never file names, keys, URLs or contents**.

## 4. Safety properties

- No repair mode. It never writes a row, an object, an ACL or a bucket policy.
- SQL runs in `BEGIN TRANSACTION READ ONLY` with `default_transaction_read_only = on` and is rolled back.
- Refuses a non-loopback database unless `--allow-remote` is given (TLS verified).
- The remote probe uses `HeadObject` and `GetObjectAcl` only, needs `--confirm-non-production`, and reads credentials **only** from the dedicated `INVENTORY_S3_*` variables (never the application's `DO_SPACES_*`), so it cannot pick up production credentials from an `.env` by accident.
- Verified on the fixture (`DOCC-INVENTORY-01`): expected findings for synthetic missing, symlinked, duplicate, invalid and external locators; public logo and personal photo classified; a data hash of documents, contracts and agencies is unchanged after the run; refusal of a non-loopback URL and of `--remote-check` without confirmation.

Usage (synthetic / authorised environments only):

```bash
cd backend && npm run build
DATABASE_URL=postgres://user@127.0.0.1:5432/db node dist/scripts/saas/storage-asset-inventory.js --ids --local-root ./uploads
```

## 5. Operator procedure — converting historical objects (NOT executed)

Preconditions (all required):

1. Explicit written product-owner authorisation for **this** production operation (the Phase 1.1-C authorisation does not cover it).
2. The Phase 1.1-C backend and frontend are deployed and verified (`26` §3): every confidential consumer reads through the authorised routes, so private objects remain usable.
3. A bucket-level backup or versioning is enabled, and the rollback in §7 has been rehearsed on the isolated store.
4. ~~BD-47 is decided~~ **Met:** BD-47 was approved on 2026-12-04 (product owner). Responses no longer carry `fileUrl` / `photoUrl` / `avatarUrl` (`32`).

Steps:

1. **Inventory (read-only).** Run the tool against a read replica or a production snapshot restored into an isolated environment, with authorisation, `--allow-remote --ids`. Keep the JSON as the change record.
2. **Remote verification on an isolated copy.** With `--remote-check --confirm-non-production` against an isolated copy of the bucket (never the production bucket), confirm the ACL state of the `CONFIDENTIAL_PUBLIC_LOCATION` set and rehearse the conversion there.
3. **Conversion list.** From the inventory: every reference with class `confidential` and format `CURRENT_BASE` or `LEGACY_BASE`. De-duplicate `MULTI_REFERENCED` objects. Exclude `public-asset`. `personal-image` is **included** (BD-46 approved 2026-12-04: personal images are private) — the conversion itself remains a separately authorised production operation, not part of Phase 1.2.
4. **Convert in batches.** For each object key: `PutObjectAcl` with `ACL=private` (no copy, no move, no rename — the key and every stored locator stay valid). Small batches (e.g. 500), with a pause and a spot check between batches.
5. **Verify each batch.** Anonymous `GET` of the public URL must return 403; the authorised route must still return the bytes for a sample of rows; re-run the inventory in remote-check mode on the batch.
6. **Bucket policy.** Confirm no bucket policy grants anonymous read on confidential prefixes (`documents/`, `finance/`, `vehicles/`, `profile-notes/`, `employees/*/work-history/`, `application-drafts/*/docs/`). CDN caches of formerly public objects must be purged.
7. **Record.** Store the batch log (keys are not personal data, but keep the log access-controlled).

Local driver deployments: no conversion is needed — the static route no longer serves confidential files. Files outside the upload root are never read.

## 6. Synthetic S3 verification still required before release

**Phase 1.2 (A9).** The compiled `StorageService` was verified against an **isolated local S3 emulator** (moto, loopback, synthetic bucket, dummy credentials): 7/7 PASS, including anonymous GET 403 for a confidential object and a personal image, with a public-logo positive control (`27` §3). An emulator is not the provider. The provider-bucket steps below are therefore still required before release.

Before release, an operator must, on an **isolated, non-production** bucket:

1. upload a confidential document through the API and confirm the object ACL is private (`GetObjectAcl`) and the public URL returns 403;
2. upload a logo and confirm it is public-read; upload a profile photo and confirm it is **private** (BD-46, approved 2026-12-04) and readable only through the authenticated image route;
3. read the document through `GET /documents/:id/file` (bytes, `no-store`);
4. run the inventory with `--remote-check --confirm-non-production` and check `REMOTE_PUBLIC_CONFIDENTIAL = 0` for the new upload.

## 7. Recovery after a conversion (corrected in Phase 1.2, REV-033)

A conversion is **not** rolled back by making objects public again: `PutObjectAcl ACL=public-read` on converted (confidential) keys is not a recovery option. Keys and rows are never changed by a conversion, so the authorised routes keep serving the objects whatever their ACL. If the authorised routes fail, apply `26` §5: roll forward, a previously reviewed secure build (none exists yet), coordinated backend/frontend recovery, or maintenance mode. An operational release gate cannot be waived merely to accept known unauthorized cross-tenant data exposure.

## 8. Residual limits

- Links already copied out of the system (e-mails, exports, browser history) keep working for unconverted objects until step 4.
- Signed URLs are not used, so there is nothing to revoke beyond the session; an authorised download already completed cannot be recalled.
- Personal images are private (BD-46, approved 2026-12-04): new uploads are written private and served only through the authenticated image routes; static serving of personal-image paths is blocked. Historical personal-image objects uploaded `public-read` to Spaces keep that ACL until the separately authorised conversion of §5 (no production ACL change in Phase 1.2).
