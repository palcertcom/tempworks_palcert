# 74 — Phase 7B: Read-Only Operational Assessment — Operator Checklist

**Status:** PREPARED, NOT EXECUTED. Phase 7A did not inspect production. Production access needs a separate Phase 7B authorization, and that applies even to read-only access.
**Purpose:** establish, without changing anything, the facts that the release decisions depend on and that the implementer cannot know (`76`, operational blockers).

## 0. Rules for the operator

1. **Read only.**
   - Use a database role that has `SELECT` only. Run every statement inside `BEGIN READ ONLY; SET LOCAL statement_timeout = '30s'; … ROLLBACK;`.
   - Never run `release-migrate install|upgrade`, `prisma migrate`, `db push`, a seed, or any `scripts/saas/*` backfill.
   - Do not change ACLs, the CDN, permissions or settings.
2. **No secret values.** Report presence, length class or fingerprints only (e.g. "set, ≥ 32 chars, distinct from X"), never the value.
3. **Sanitized output.**
   - Report identifiers, counts and catalog facts.
   - No names, e-mail addresses, document contents or storage locators of confidential objects. Report object keys only as counts per class.
4. **Stop conditions.** Stop and report immediately if any of these happens:
   - a statement would need more than `SELECT`;
   - the tool refuses to run;
   - a secret value appears in output;
   - evidence shows a live cross-tenant exposure.
5. **Evidence.**
   - Each item produces one JSON or Markdown file named `7b-<item>.json`.
   - Record the tool version (git SHA of this branch) and the UTC time of the run.
   - Store the files under the approved Phase 7B evidence location, never in the repository unless sanitized.

## 1. Checklist

Every tool referenced below exists on the branch and is read-only. "Query" means a read-only catalog or data query to run inside the transaction above.

| # | Item | How (read-only) | Reported as | Feeds |
|---|---|---|---|---|
| 1 | Deployed application revision | image tag / digest of the running service; `GET /api/health` version field if exposed | SHA + digest | `76` G-OP-01 |
| 2 | PostgreSQL version | `SHOW server_version` | version | `69` |
| 3 | Actual schema catalog | `node backend/scripts/release/release-migrate.mjs status` is LOCAL-ONLY by design (it refuses non-loopback hosts). The read-only catalog export must therefore be run as a separately authorized variant, or through `scripts/release/lib/catalog.mjs` from an operator host against a **restored copy** of the latest backup (preferred). | catalog JSON + diff vs `expected-schema.json` | MIG-01 |
| 4 | Actual migration history | `SELECT migration_name, checksum, finished_at IS NOT NULL ok, rolled_back_at IS NOT NULL rb, applied_steps_count FROM "_prisma_migrations" ORDER BY started_at` | table | MIG-01 |
| 5 | Failed or incomplete migrations | the rows of item 4 with `finished_at IS NULL` or `rolled_back_at IS NOT NULL` | list | MIG-01 |
| 6 | Current migration checksums | item 4 `checksum` compared with `prisma/release/release-manifest.json` (13 historical) | match / mismatch per name | MIG-01; `release-migrate upgrade` refuses a mismatch |
| 7 | Database role capabilities | `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = current_user`; table privileges of the application role (`information_schema.role_table_grants`) | table | L-1 (the app needs no DDL any more; a role without DDL rights is now possible) |
| 8 | BD-02 authentication configuration | configuration assertions only: `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`; JWT, refresh-digest and `FINANCE_PREVIEW_SECRET` present and distinct (fingerprint comparison); storage driver | present / absent / distinct | BD-02 |
| 9 | BD-44 throttling and proxy topology | load-balancer / proxy chain description; `trust proxy` value; throttler store (in-memory vs shared); instance count | description | BD-44 |
| 10 | Legacy tenantless accounts and agencies | `node backend/scripts/security/legacy-unlinked-inventory.mjs --json` (one READ ONLY transaction; identifiers and counts only) | counts per class + ids | BD-45 |
| 11 | Current role grants and revocations | `SELECT r.name, p.name FROM role_permissions rp JOIN roles r … JOIN permissions p …`; user overrides (`user_permissions`) | role × permission matrix, compared with the proposed final matrix (`78`); **read only: never run `db:sync-permissions` (REV-078, `79`)** | BD-07 default-role gaps (`71` §2.1, `78`) |
| 12 | Required `finance:bulk-create` grants | which roles / users hold it today (item 11); list of the people who are expected to run bulk finance (product owner input) | list; **no grant is made** | P7-FINANCE-PERMISSION |
| 13 | Historical global payroll locks | `SELECT count(*) FROM attendance_locked_periods WHERE "tenantId" IS NULL` (and by month) | counts | pending global-lock decision |
| 14 | Historical tenant-stamp conflicts | the Phase 1.2 / 1.3 read-only reports (`28` §5, `30` §6): documents, workflow assignments and notes whose stamped tenant differs from their owner's | counts per table | BD-09 |
| 15 | Historical contract termination links | `employment_contracts` rows with a termination document equal to the contract document, or a link to a missing document | counts | TW-006 / NC-07 |
| 16 | Historical workflow notes | rows still in the legacy note columns that the unified profile notes (BD-32) did not take over | counts | Phase 4 note backfill |
| 17 | Stable document-type reconciliation | required-document references stored by name that do not resolve to exactly one `document_types` id (`60` F-1 report) | counts + ambiguous names | F-1 |
| 18 | Pending legacy digest deferrals | `SELECT count(*) FROM system_settings WHERE key = 'notifications.documentDigestDeferredUntil'` + its value validity | count / valid? | C3 (adopted once by the new release) |
| 19 | Confidential object classification | `scripts/saas/storage-asset-inventory.ts` in its report mode against the bucket listing (keys classified by the compiled storage policy; counts per class; **no keys of confidential objects printed**) | counts per class × ACL | SEC-16, RR-01 |
| 20 | Provider bucket policy | the bucket policy / CORS / public-access settings as configured at the provider (screenshots or exported JSON with account ids redacted) | policy summary | SEC-16 |
| 21 | CDN configuration | whether a CDN fronts the bucket; cache TTL; whether formerly public objects may still be cached | description | SEC-16 conversion + invalidation |
| 22 | Backup availability and restore compatibility | the newest full backup: date, size, checksum, location (private?); a restore into an **isolated** scratch database followed by `release-migrate verify` (read-only) | facts + readiness result | `70`, `69` |

## 2. Expected outputs → decisions

| Output | Decision it enables |
|---|---|
| Items 3 – 6 | whether production is on a supported base for `release-migrate upgrade`; or which history repair needs its own authorization |
| Items 8, 9 | closing BD-02 and BD-44 |
| Items 10 – 12 | BD-45 case-by-case decisions; the explicit bulk-finance grants to authorize |
| Items 13 – 18 | the backfill and reconciliation plan (BD-09, notes, document types, contract links) |
| Items 19 – 22 | the SEC-16 conversion plan, the CDN invalidation and DR readiness |

## 3. Authorization proposal (to be granted separately)

- **Phase 7B — read-only operational assessment.** Execute this checklist with a read-only database role, read-only provider and CDN console access and no secret values. Deliver sanitized evidence. No change of any kind.
- It does **not** cover migrations, backfills, grants, ACL or CDN changes, deployment, or staging provisioning. Those belong to Phase 7C and later authorizations (`75`).
