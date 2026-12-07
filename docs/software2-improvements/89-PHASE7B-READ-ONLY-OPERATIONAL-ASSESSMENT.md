# 89 — Phase 7B: Read-Only Operational Assessment — Execution Record

**Authorization:** P7B-READ-ONLY, approved 2026-12-07 (verbatim in `87` §2). The checklist is `74`, items 1 – 36.
**Precondition:** Package A (PD-REV082-01) passed its engineering gate (`88`, `94` §2). Package B started only after that.
**Outcome:** **PHASE_7B_BLOCKED.**
- No already-authorized, restricted read-only access to the operational environment was available to this assessment.
- Nothing was inspected.
- Nothing was changed.
- No credential was created, guessed or substituted.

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
| 29 | Active administrators per tenant | BLOCKED | Q-29 ready (an approximation; the canonical resolver is authoritative). Expected on an existing installation: **0 for every company** until the D-01 change set (`91` §3). |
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

To execute items 1 – 35 within the approved scope, the operator must provide **one** of the following. It must be documented and named in a message to the implementer.

1. **A read-only PostgreSQL role** for the production database:
   - `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
   - `CONNECT` plus `USAGE` on the schema;
   - `SELECT` only, and optionally `default_transaction_read_only = on`.
   It is reachable from an operator-controlled host or an attached machine. The connection must never be placed in the repository, the PR, CI or chat.
2. **Or** an operator who runs the read-only query pack (§5) and the two read-only tools named below, and returns the **sanitized** outputs:
   - `scripts/security/legacy-unlinked-inventory.mjs --json`;
   - `npm run db:sync-permissions -- --out=…` (the P4 report).
3. **And** for items 1, 8, 9 and 19 – 22: read-only (viewer) access to:
   - the App Platform app (spec / deployment / env-var **names and presence**, never values);
   - the Spaces bucket (listing for item 19 classification, bucket policy / CORS / ACL summary);
   - the CDN settings;
   - the backup bucket metadata (newest backup: date, size, checksum, privacy).

When access is provided, steps 9 – 17 of the authorization's execution order resume with the target, identity and privilege verification (Q-00).

## 5. Read-only query pack (prepared, not executed)

Every statement runs in:

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
-- statement
ROLLBACK;
```

The output is counts, catalog facts and identifiers only.

```sql
-- Q-00 target, identity and privilege verification (must pass before any other query)
SELECT current_database(), current_user, inet_server_addr() IS NOT NULL AS remote, current_setting('transaction_read_only') AS ro;
SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user;   -- all must be false
SELECT count(*) AS write_privileges FROM information_schema.role_table_grants
 WHERE grantee = current_user AND privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER');    -- must be 0
SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_schema;                        -- must be false
-- Q-02
SHOW server_version;
-- Q-04 / Q-05 / Q-06 / Q-35
SELECT migration_name, checksum, finished_at IS NOT NULL AS ok, rolled_back_at IS NOT NULL AS rb, applied_steps_count
  FROM "_prisma_migrations" ORDER BY started_at;
-- Q-07
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = current_user;
-- Q-11 / Q-23
SELECT r.name AS role, p.name AS permission FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" ORDER BY 1, 2;
-- Q-13
SELECT count(*) FILTER (WHERE "tenantId" IS NULL) AS global_locks, count(*) AS all_locks FROM attendance_locked_periods;
-- Q-15
SELECT count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND "terminationDocumentId" = "documentId") AS same_doc,
       count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = "terminationDocumentId")) AS missing_doc
  FROM employment_contracts;
-- Q-18
SELECT count(*) FROM system_settings WHERE key = 'notifications.documentDigestDeferredUntil';
-- Q-27
SELECT permission, allow, count(*) FROM agency_permission_overrides GROUP BY 1, 2 ORDER BY 1, 2;
SELECT permission, granted, count(*) FROM agency_user_permissions GROUP BY 1, 2 ORDER BY 1, 2;
SELECT count(*) FROM membership_permission_overrides;   -- REV-080 inactive: expected 0 (the table exists only after the upgrade)
-- Q-29 (approximation of the D-01 definition: home System Admin users and System Admin membership roles;
--        agency overrides and the resolver's precedence are applied by the canonical resolver, which is authoritative)
SELECT EXISTS (SELECT 1 FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId"
                WHERE r.name = 'System Admin' AND p.name = 'tenants:manage-members') AS system_admin_holds_capability;
SELECT t.id AS tenant_id, count(DISTINCT u.id) AS active_system_admin_candidates
  FROM tenants t
  LEFT JOIN agencies g ON g."tenantId" = t.id
  LEFT JOIN users u ON u."agencyId" = g.id AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL
                   AND u."roleId" = (SELECT id FROM roles WHERE name = 'System Admin' AND "deletedAt" IS NULL)
 WHERE t.status = 'ACTIVE' GROUP BY t.id ORDER BY t.id;
-- Q-34
SELECT to_regclass('public.role_permission_changes') IS NOT NULL AS d07_table_present;
```

## 6. Evidence handling

- No production evidence exists, because nothing was inspected.
- When the assessment resumes, restricted raw outputs stay **outside the repository** at the approved Phase 7B evidence location.
- Only sanitized summaries are committed:
  - counts;
  - catalog facts;
  - identifiers without personal data;
  - fingerprints instead of secrets.
- No production credential or operational data is passed to GitHub Actions. CI remains synthetic.
