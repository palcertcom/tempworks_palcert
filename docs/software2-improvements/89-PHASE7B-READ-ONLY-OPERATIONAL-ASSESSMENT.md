# 89 — Phase 7B: Read-Only Operational Assessment — Execution Record

**Authorization:** P7B-READ-ONLY, approved 2026-12-07 (verbatim in `87` §2). The checklist is `74`, items 1 – 36.
**Precondition:** Package A (PD-REV082-01) passed its engineering gate (`88`, `94` §2). Package B started only after that.
**Outcome:** **PHASE_7B_BLOCKED.**
- No already-authorized, restricted read-only access to the operational environment was available to this assessment.
- Nothing was inspected.
- Nothing was changed.
- No credential was created, guessed or substituted.

**Update 2026-12-07 — operator toolkit prepared (§7).** An operator-side read-only assessment toolkit is now in
`backend/scripts/operations/phase7b-readonly/`. The product owner reviews it and runs it from their own authorized computer.
It is tested on synthetic local PostgreSQL only. **Preparing the toolkit does not complete Phase 7B:** no operational evidence
exists yet, and the outcome stays **PHASE_7B_BLOCKED**.

## 1. Scope and rules applied

The rules are `74` §0, `87` §2 and the exclusions of `87` §3:
- **Read only.**
- Every query in `BEGIN READ ONLY; SET LOCAL statement_timeout = '30s'; … ROLLBACK;`.
- No application start or initialization against the environment.
- Bounded queries.
- No secret values.
- Sanitized output.
- `release-migrate`, `administration-impact.ts` and `permission-admin apply` are **local-only tools** and are never run against the operational environment.
- Item 22 is limited to backup **metadata** and existing evidence.
- Item 36 is **DEFERRED_BY_AUTHORIZATION**.

## 2. Access verification (step 9 of the authorization's execution order)

The first step was to establish whether an authorized, restricted read-only mechanism exists. If one did, the target, identity and privileges would have been verified before any query. The result:

| Check | Result |
|---|---|
| Read-only database credential or connection for the operational PostgreSQL (role with `SELECT` only; no INSERT, UPDATE, DELETE, TRUNCATE, CREATE, DDL, superuser) | **Not provided.** None is configured for this session; none is referenced by the authorization; none exists in the repository (by design). |
| Operator host or attached machine with such access | **None.** No computer or folder is attached to this session (Remote Control folder list empty). |
| Provider console / API read-only access (application platform, object storage, CDN, backups) | **Not provided.** The repository shows the deployment target: a DigitalOcean App Platform spec tool (`deploy/app-platform/`), `DO_SPACES_*` object storage and `BACKUP_SPACES_*` backups. No read-only token for it is available. |
| Deployed-revision or health endpoint of the production service | **Not provided.** No production URL is designated for this assessment; none was guessed. |
| Other credentials present in the execution environment | Generic cloud credential **variable names** exist in this execution environment. They are **not** designated as the Phase 7B read-only mechanism, and their scope and owner are unknown. They were **not used**, their values were **not read**, and they are **not** a substitute (`87` §3). |
| Network hosts connected to this session | None belongs to the TempWorks operational environment. None was used. |

Because the access precondition is not met, the target identity, the role identity and the read-only privileges **could not be verified**. Per the authorization, no query was run.

## 3. Checklist status (items 1 – 36)

Statuses used: VERIFIED, FINDING, BLOCKED, NOT_APPLICABLE, DEFERRED_BY_AUTHORIZATION, NOT_EXECUTED.

The statuses below are unchanged by the toolkit. Each item's collection method is now defined in the toolkit's `ITEM-MAP.md` (§7.3).
The "ready" notes refer to the preliminary pack of §5, which the toolkit supersedes.

| # | Item (`74`) | Status | Reason / what is ready |
|---|---|---|---|
| 1 | Deployed application revision | BLOCKED | no provider / health access. The expected comparison is the release SHA (`94` §5). |
| 2 | PostgreSQL version | BLOCKED | no DB access. Query Q-02 is ready (§5). The expected major is 16 – 18 (`69`, `deploy/provision-postgres-client-18.sh`). |
| 3 | Actual schema catalog | BLOCKED | the catalog export runs against a restored copy (preferred, not authorized here) or with a read-only role (not available). Expected: `prisma/release/expected-schema.json`. See `90`. |
| 4 | Migration history | BLOCKED | Q-04 ready; `90` §3 |
| 5 | Failed / incomplete migrations | BLOCKED | Q-05 ready |
| 6 | Migration checksums | BLOCKED | Q-04 against the 13 historical + 14 release entries (`90` §2) |
| 7 | Database role capabilities | BLOCKED | Q-07 ready |
| 8 | BD-02 authentication configuration | BLOCKED | no configuration access; assertion list ready (`93` §2) |
| 9 | BD-44 throttling / proxy topology | BLOCKED | no provider access; questions ready (`93` §3) |
| 10 | Legacy tenantless accounts and agencies | BLOCKED | `legacy-unlinked-inventory.mjs --json` (READ ONLY) ready; `92` §2 |
| 11 | Current role grants and revocations | BLOCKED | Q-11 / P4 report; `91` |
| 12 | Required `finance:bulk-create` grants | BLOCKED | needs item 11 and product-owner input; `91` §4 |
| 13 | Historical global payroll locks | BLOCKED | Q-13 ready; `92` §3 |
| 14 | Historical tenant-stamp conflicts | BLOCKED | Phase 1.2 / 1.3 reports; `92` §3 |
| 15 | Historical contract termination links | BLOCKED | Q-15 ready |
| 16 | Historical workflow notes | BLOCKED | `92` §3 |
| 17 | Document-type reconciliation | BLOCKED | `92` §3 |
| 18 | Pending legacy digest deferrals | BLOCKED | Q-18 ready |
| 19 | Confidential object classification | BLOCKED | no storage listing access; `92` §4 |
| 20 | Provider bucket policy | BLOCKED | no provider access; `92` §4 |
| 21 | CDN configuration | BLOCKED | no provider access; `92` §4 |
| 22 | Backup availability (**metadata only**) | BLOCKED (metadata) / **DEFERRED_BY_AUTHORIZATION** (restore + `release-migrate verify`) | no backup-storage access. Restoring the backup or running migrations on a restored copy is excluded until separately authorized. |
| 23 | Real current role grants | BLOCKED | P4 report or Q-11; `91` §2 |
| 24 | Existing custom grants | BLOCKED | `91` §2 |
| 25 | Existing revocations | BLOCKED | `91` §2 |
| 26 | Unknown historical grant intent | BLOCKED | needs items 24 / 25 and business-owner input |
| 27 | Membership and agency overrides | BLOCKED | Q-27 ready |
| 28 | Tenantless accounts | BLOCKED | = item 10 |
| 29 | Active administrators per tenant | BLOCKED | toolkit Q-29 reports two separate results. (a) The **current deployed** semantics (the baseline `assertCanManage` rule): OBSERVED only when item 1 confirms the baseline revision, otherwise an APPROXIMATION and the item stays BLOCKED. (b) The **projected release** D-01 semantics at cutover and after CS-T1: PROJECTION, never a verification. Expected for (b) at cutover: 0 for every company whose administrators lack `tenants:manage-members` (`91` §3). |
| 30 | Explicit `finance:bulk-create` grants | BLOCKED | `91` §4 |
| 31 | Explicit `attendance:lock` grants | BLOCKED | `91` §4 |
| 32 | Restore / membership-management grants | BLOCKED | `91` §4 |
| 33 | Proposed production change sets | BLOCKED (observed basis) | The **template proposals** derived from the approved matrix are in `91` §5. They are **not** derived from production data, and **no change set was drafted with the tool against any production target**. |
| 34 | D-07 migration status | BLOCKED | Q-34 ready. Expected: absent before the upgrade. |
| 35 | Actual production migration history | BLOCKED | = items 4 – 6 against the 27-entry manifest (`90`) |
| 36 | Authorization compatibility before / after cutover (restored copy) | **DEFERRED_BY_AUTHORIZATION** | requires a restored copy and migrations on it. Excluded by `87` §2. |

**Totals:**
- VERIFIED 0;
- FINDING 0;
- BLOCKED 35 (item 22 counted here for its metadata part);
- DEFERRED_BY_AUTHORIZATION 1 (item 36) plus the restore part of item 22;
- NOT_APPLICABLE 0;
- NOT_EXECUTED 0.

## 4. Request to the operator (access blocker)

The access blocker is unchanged: no authorized read-only mechanism has been used. The way to resolve it is now the toolkit (§7).
**Credentials are never pasted into a conversation, the repository, the PR or CI.**

The product owner runs the toolkit on their own computer. Before that, the account owner and database administrator provide:

1. **A dedicated read-only PostgreSQL role** (template in the toolkit's `README.md` §1.2):
   - `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
   - `CONNECT`, `USAGE`, `SELECT` only;
   - `default_transaction_read_only = on`;
   - no membership in any role that can write.

   The toolkit verifies all of this with effective-privilege checks and refuses otherwise. **Application or administrator
   credentials are not a substitute.** If no such role can be provided, Phase 7B stays BLOCKED.
2. **A read-only provider token** (DigitalOcean `*:read`) or viewer console access, for items 1, 8, 9, 21 and 22 (`PROVIDER-CHECKLIST.md`).
3. **A read-only object-storage key**, limited to the application and backup buckets, for items 19, 20 and 22.
4. **Product-owner answers** for the manual items (`ITEM-MAP.md`): C-02, C-04 – C-06, T-01 – T-04, the explicit-grant plan for
   items 12 and 30 – 32, the grant-intent decisions for item 26, and the CDN cache question for item 21.

## 5. Read-only query pack — superseded by the toolkit

The preliminary pack previously listed here is **superseded and must not be run**. Use the toolkit's schema-aware pack, documented
query by query in `backend/scripts/operations/phase7b-readonly/QUERIES.md` (generated from the code). Changes compared with the
preliminary pack:

| Preliminary pack | Toolkit |
|---|---|
| Q-00 counted write grants in `information_schema.role_table_grants` filtered by `current_user`. That misses privileges inherited through role membership, reachable with `SET ROLE`, or granted to `PUBLIC`. | The effective-privilege preflight checks **every reachable role**: session, inherited and `SET ROLE` memberships, plus `PUBLIC`. It uses `has_*_privilege` / `pg_has_role` on tables, columns, sequences, schemas, the database and SECURITY DEFINER functions, together with ownership, role attributes, predefined roles and declared application roles. It refuses before any operational query. |
| Fixed statements referenced columns that an older schema may lack (e.g. `employment_contracts."terminationDocumentId"`, `membership_permission_overrides`). | Every query checks the catalog first and returns `ABSENT_OBJECT`. Nothing is created. |
| Q-29 was one approximation without a basis label. | Current deployed semantics and projected release semantics are reported separately, labelled OBSERVED / APPROXIMATION / PROJECTION. |
| Role grants and identifiers were listed raw. | Only counts, catalog names and pseudonyms (HMAC, per-assessment key kept by the operator). |
| Only the target and timeout were enforced. | Typed fingerprint confirmation, a read-only session, `REPEATABLE READ READ ONLY` transactions with statement and lock timeouts, a statement guard, and per-query statuses including TIMEOUT. |

## 6. Evidence handling

- No production evidence exists, because nothing was inspected.
- When the assessment resumes, restricted raw outputs stay **outside the repository** in the operator's evidence folder (`raw\`, `parts\`, the pseudonym key and map).
- Only the validated `sanitized\` bundle is handed to the reviewer.
- Only sanitized summaries are committed:
  - counts;
  - catalog facts;
  - identifiers without personal data;
  - fingerprints instead of secrets.
- No production credential or operational data is passed to GitHub Actions. CI remains synthetic.

## 7. Operator toolkit (prepared 2026-12-07; not executed against production)

### 7.1 Location and contents

The toolkit lives in `backend/scripts/operations/phase7b-readonly/` (code commit `5157fbd`):

| File | Purpose |
|---|---|
| `assess-db.mjs`, `lib/preflight.mjs`, `lib/schema.mjs`, `lib/pack.mjs`, `lib/admin.mjs` | reviewed database assessment: identify → typed confirmation → effective-privilege preflight → schema-aware query pack (16 groups) → administrator availability |
| `CONFIG-ASSERTIONS.md` | configuration assertion checklist (C-01 – C-09, FE-01, T-01 – T-04) |
| `PROVIDER-CHECKLIST.md`, `assess-provider.mjs`, `assess-storage.mjs` | provider and storage metadata guide; reduction of the exports; storage metadata through a client limited to five read commands |
| `build-bundle.mjs`, `lib/items.mjs`, `lib/core.mjs` (pseudonyms) | sanitized evidence generation |
| `validate-bundle.mjs` | result validation: manifest, rules, leak scan, probe values |
| `phase7b.ps1` | Windows PowerShell launcher |
| `phase7b.sh` | portable shell launcher |
| `README.md` | operator guide: prerequisites, Windows step by step, statuses, resume information |
| `QUERIES.md`, `ITEM-MAP.md` | per-query and per-item documentation, generated from the code by `gen-docs.mjs` and checked by the tests |
| `test/phase7b-toolkit.test.mjs` | synthetic verification; it runs in the release gate's `migrations` stage |

**Reused read-only code:**

- `catalog.mjs`;
- the application's `schema-readiness.ts` check;
- the `legacy-unlinked-inventory.mjs` queries and classification;
- the F-1 `reconcile.mjs` classification;
- the P4 `reconcile` of `permission-core.cjs`;
- `storage-asset-policy.ts`.

**Not loaded or called:**

- the application (Nest, Prisma client, startup code);
- `release-migrate`;
- `permission-admin`;
- `administration-impact.ts`.

Their local-only restrictions are unchanged.

### 7.2 Synthetic verification (authorization §10)

Throwaway local PostgreSQL 16, synthetic data only, no provider or production contact.
Log: `evidence/phase7b-toolkit/phase7b-toolkit-tests.log.txt`. **14 / 14 pass.**

| Requirement | Test | Result |
|---|---|---|
| Refuses a write-capable account | T01 | **Refused:** superuser; direct INSERT; column UPDATE; schema CREATE; BYPASSRLS; CREATEROLE; CREATEDB; `pg_write_all_data`; table owner; sequence USAGE; the declared application role (also an owner). No operational query ran (`queries: {}`). |
| Refuses inherited write privileges | T01 | **Refused:** UPDATE inherited from a group (INHERIT); DELETE reachable through `SET ROLE` (NOINHERIT); INSERT granted to `PUBLIC`. Each is attributed to a pseudonymous role. **Accepted:** the SELECT-only role. |
| Refuses an unexpected target | T02 | Wrong database, wrong user, pinned fingerprint mismatch, missing or wrong typed fingerprint. Also refused: credential arguments, credential fields and connection strings in target files, production without TLS, production on loopback, synthetic off loopback, timeout out of range. |
| Handles absent tables and columns | T04 | Older schema: `ABSENT_OBJECT` per group, with the missing objects named. Exit 2. Items BLOCKED. Database state identical; nothing created. |
| Correct sanitized outputs | T03, T07 | Every expected count observed on the seeded baseline. The bundle holds no raw id, e-mail, database or role name, object key, or secret value. The validator passes, also with the passwords and a plaintext secret as probe values. |
| Preserves database state | T01, T03, T04 | sha256 over the catalog, all table contents, roles, role settings and ACLs: identical before and after. |
| Does not print credentials | T06 (after-hook), T07 | No password appears in any CLI output or in any file of the evidence folder, raw area included. |
| Reports timeouts and incomplete runs accurately | T05 | ACCESS EXCLUSIVE lock held: `TIMEOUT` (cause `lock_timeout`). 500 ms limit: `TIMEOUT` (cause `statement_timeout`). In both cases the run is incomplete, exit 2, item 13 is BLOCKED with the TIMEOUT reason, and skipped groups are BLOCKED. |
| Distinguishes verified results from projections | T07, T08, T09 | Item 29 is VERIFIED only on the observed current semantics, with basis `OBSERVED, PROJECTION`. Without the deployed revision it is BLOCKED (`APPROXIMATION, PROJECTION`). Thirteen administrator-resolution cases are tested. The validator rejects a projection-only VERIFIED and a non-BLOCKED synthetic determination. |
| Other checks | T09 – T15 | Tampering and leaks are detected (checksum, e-mail, connection string, UUID, cuid, credential key/value, JWT, provider-encrypted value, IP, probe value, item 22 / 33 / 36 rules). Only five storage metadata commands can be sent. Provider exports keep no secret value (frontend: names only). Evidence folder inside the repository is refused. Statement guard: 21 rejected forms. No application or local-only tool module is imported. Generated docs are in sync. |

**Launchers:** `phase7b.ps1` parses with PowerShell 7.4 and was driven end to end through a pseudo-terminal: check; in-repo folder refused;
identify; wrong typed fingerprint refused; assess with the read-only role; write-capable role refused (`TABLE_WRITE_PRIVILEGE`); bundle;
`validate -ProbePassword` VALID. `phase7b.sh` was driven the same way, with the same fingerprint, and refuses credential arguments.
Hidden prompts echo `*` or nothing. Log: `evidence/phase7b-toolkit/launchers-e2e.log.txt`. PowerShell was run on Linux, not on
Windows; Windows-specific behaviour (paths, execution policy) is covered by the README but **not executed here**.

### 7.3 Sample sanitized bundle and item map

`evidence/phase7b-toolkit/sample-sanitized-bundle/` is the bundle from test T07. It combines:

- the seeded baseline database;
- synthetic provider exports;
- a fake bucket;
- synthetic operator answers.

It is **SYNTHETIC_LOCAL**, and its determination is **PHASE_7B_BLOCKED** by rule. Its findings are properties of the synthetic
seed, not of production. Its totals (19 VERIFIED, 12 FINDING, 3 BLOCKED, 1 DEFERRED, 1 NOT_EXECUTED) only demonstrate the
evaluation. The item → method mapping and the manual-input list are in `ITEM-MAP.md`.

### 7.4 Information needed to resume

The toolkit's `README.md` §7 lists what the operator returns:

- the validated `sanitized\` bundle;
- the `identify` and `assess` summary lines;
- refusal codes or timeout details, if any;
- the provider confirmation.

It also lists what is never returned: credentials, raw evidence, the pseudonym key or map, screenshots and exports.

With that, the reviewer re-evaluates items 1 – 35 and proposes the Phase 7B determination. The bundle's determination value is only
a proposal. Items 22 (restore part) and 36 stay DEFERRED_BY_AUTHORIZATION. Item 33 stays a reviewer document.

