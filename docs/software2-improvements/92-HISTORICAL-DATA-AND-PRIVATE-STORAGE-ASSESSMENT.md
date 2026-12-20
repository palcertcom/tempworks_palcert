# 92 — Historical Data and Private Storage Assessment (Phase 7B items 10, 13 – 22, 27, 28)

**Status:** BLOCKED. No authorized read-only access to the operational database, the object storage, the CDN or the backup storage was available (`89` §2). Nothing was listed, read, downloaded or changed. In particular:
- no storage object;
- no ACL, bucket policy or CDN setting;
- no backup.

This document records the prepared method and the decision each observation feeds.

## 1. What was observed

Nothing.

## 2. Accounts and agencies without a company (items 10, 28; BD-45)

**Method:** `node backend/scripts/security/legacy-unlinked-inventory.mjs --json`. It runs one READ ONLY transaction and outputs identifiers and counts only.

**Feeds:** BD-45 case-by-case decisions (pending). No account is assigned to a company automatically (D-03, `83` §3.5).

## 3. Historical inconsistencies (items 13 – 18; BD-09 and reconciliations)

| Item | Method (read-only) | Decision it feeds |
|---|---|---|
| 13 Global payroll locks | Q-13 | historical global payroll-lock semantics (pending) |
| 14 Tenant-stamp conflicts | Phase 1.2 / 1.3 read-only reports (`28` §5, `30` §6) | BD-09 remediation (pending). The BD-09 probes in the suite stay OBSERVED |
| 15 Contract termination links | Q-15 | TW-006 reconciliation (separate authorization) |
| 16 Workflow notes not in unified notes | `92`-pending count query on the legacy note columns | Phase 4 note backfill (separate authorization) |
| 17 Document-type references by name | F-1 report (`60`) | F-1 reconciliation (separate authorization) |
| 18 Legacy digest deferrals | Q-18 | adopted once by the release (C3) |

## 4. Private storage (items 19 – 21; SEC-16)

| Item | Method | Output (sanitized) |
|---|---|---|
| 19 Confidential object classification | `scripts/saas/storage-asset-inventory.ts` in report mode against a read-only bucket listing; keys are classified by the compiled storage policy | counts per class × ACL. **No key of a confidential object is printed** |
| 20 Bucket policy | provider console / exported JSON (viewer) | policy / CORS / public-access summary, account ids redacted |
| 21 CDN | provider console (viewer) | whether a CDN fronts the bucket; TTL; whether formerly public objects may still be cached |

**Feeds:**
- the SEC-16 conversion of historical confidential objects to private (separate authorization);
- the CDN invalidation (separate authorization);
- G-O-10 / 11 / 12.

## 5. Backups (item 22 — metadata only)

- **Authorized now:** metadata of the newest full backup (date, size, checksum, whether its location is private), read from the backup storage with viewer access. That access was not available, so this part is **BLOCKED**.
- **Excluded (DEFERRED_BY_AUTHORIZATION):**
  - restoring the backup;
  - downloading or copying it;
  - creating an isolated restored database;
  - running `release-migrate verify` or any migration on a restored copy.
- **Existing evidence (local, synthetic):** the backup / restore drill passes locally (`70` §6, gate step 13; re-run in the Package A gate, `94` §2). It shows the restore procedure is safe (RR-01). It says nothing about the production backup itself.

## 6. Proposals (not executed)

- **P-92-1.** Grant the operator viewer access to the backup bucket metadata and the storage listing, so that items 19 – 22 (metadata) can be completed within the approved scope.
- **P-92-2.** A separate authorization for a restore into an isolated location. That restore is the basis for items 3 and 36, for the change-set drafting of `91` §5, and for the Phase 7C rehearsal (`75`).
