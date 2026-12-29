# 70 — Secure Backup and Restore Validation (RR-01)

**Phase:** 7A, Package A (A1). **Approval:** P7A (1.1), 2026-12-05 (`77`).
**Commit:** `6302202`. **Evidence:** `evidence/phase7a/secure-restore-drill.json`; the E6 gate step 13 re-run is listed in `72` §8.
**Scope:** local only. The drill uses an ACL-enforcing local S3 simulator and disposable PostgreSQL databases. No real bucket, CDN, backup or database was read or written.

## 1. Finding RR-01

Restore → upload (`scripts/dr/spaces-sync.mjs`) wrote every restored object with `ACL: 'public-read'`. A disaster recovery would therefore have made every confidential document, and every personal photo or avatar, anonymously readable under its storage URL. This silently undid the private-storage model of Phase 1.1-C (`23`, `26`).

The drill has a built-in control. It runs the pre-Phase-7A `spaces-sync.mjs` (from `eff19b7`) on the same package, and that version serves the confidential document anonymously (HTTP 200). This control confirms the drill detects RR-01.

## 2. Remediation

| Area | Change |
|---|---|
| ACL source | `spaces-sync` upload takes each object's ACL from the application's compiled storage policy (`classifyStorageKey` → `aclForClass`), the same code the running application uses. Only approved public assets (agency logos, tenant branding) are `public-read`. Everything else is `private`: confidential documents, personal images, unknown keys and malformed keys. |
| Historical public objects | An object that was public in the source because of pre-Phase-1 history is restored according to its class, not its source ACL. A confidential document therefore comes back private. |
| Verification | After each write, the object's size, its checksum and its effective ACL are read back and compared. The restore stops at the first failure and reports the restore as FAILED. |
| Target | The recovery bucket must be named explicitly; the tool never defaults to a target. In local mode, a non-loopback endpoint is refused. |
| Backups | Backup archives and snapshot objects are written private. `backup.sh` creates owner-only files (archive mode 600, directory 700). |
| Extraction | `restore.sh` refuses unsafe archive members: absolute paths, `..`, links leaving the target. |
| Drill | `scripts/dr/drill/acl-s3-sim.mjs` is a local S3 simulator that enforces ACLs on anonymous GET. `scripts/dr/tests/secure-restore-drill.mjs` is the drill (10 checks in Phase 7A; 11 since Phase 7A-RBAC, §6). |

Phase 7A gate step 14 also checks the structural private-storage invariants on every run (`scripts/ci/private-storage-check.mjs`, 5 checks):
- classes;
- ACL per class;
- the anonymous `/uploads` route serves public assets only;
- one ACL source;
- the `main.ts` gate.

The same step runs the confidential-locator self-test.

## 3. Drill result (local)

`node scripts/dr/tests/secure-restore-drill.mjs --out <file>`.

The drill builds a synthetic source: the security fixture database plus 5 objects. Two of them are a historical confidential object that was public in the source (HTTP 200 before the backup) and an unknown key. The drill then backs up through `backup.sh`, restores into a new database and a new bucket, and runs these checks:

| Check | Result | Evidence |
|---|---|---|
| C1 database rows and relationships preserved | PASS | 99 tables compared, none differing; foreign keys 142/0 = 142/0 |
| C2 file bytes and checksums preserved | PASS | 5/5 objects restored, none differing |
| C3 anonymous access to restored confidential documents denied | PASS | 403, ACL private, including the historically public one |
| C4 anonymous access to restored personal images denied | PASS | 403, private |
| C5 authorized protected-file retrieval succeeds | PASS | document and avatar 200, bytes match |
| C6 cross-tenant retrieval denied | PASS | tenant B: 404 / 404; anonymous API 401; no bytes or locator in the denials |
| C7 approved public logo remains anonymously accessible | PASS | 200, public-read |
| C8 unknown object and historical public confidential object restored private | PASS | 403 / private (source was 200) |
| C9 a failure is never reported as success; ambiguous or unsafe restores refused | PASS | injected object fault: exit 1, not reported OK; no target bucket: exit 1, no database created; target mismatch, non-loopback endpoint in local mode, unsafe archive: all exit 1, no file escaped |
| C10 backup archive not publicly exposed | PASS | local archive 600, directory 700; offsite anonymous GET 403, ACL private, checksum verified |

The backup's own recoverability report was `COMPLETE`: 79 referenced files, 0 missing. Before the backup, the drill removed 3 fixture document rows that deliberately point to missing files; the evidence notes this.

## 4. What this does not prove

- The real object store's ACL and CDN behaviour. The simulator enforces ACLs the way S3 / Spaces document them, but provider-specific behaviour (CDN caching of formerly public objects, bucket policies overriding object ACLs) must be checked in the Phase 7C staging rehearsal (`75`).
- That existing production backups and objects are private. Inspecting them is a Phase 7B read-only task (`74`) and needs its own authorization.
- Restore time and size at production scale.

## 5. Runbook changes (storage and DR)

- `docs/DISASTER_RECOVERY_RUNBOOK.md` and `scripts/dr/README.md`: the restore upload never sets `public-read` by itself; the ACL comes from the storage policy. Never pass an ACL override, and never restore into a bucket that has not been named explicitly. A restore that reports FAILED is not usable: re-run it, never "fix" ACLs by hand.
- `26-PRIVATE-STORAGE-DEPLOYMENT-AND-ROLLBACK-RUNBOOK.md`: a rollback must not restore public ACLs. Rolling the application back never requires making confidential objects public.
- The database restore is followed by the start-up readiness check (`69` §2.5). An image whose schema expectations do not match the restored database refuses to start, instead of migrating it.

## 6. Phase 7A-RBAC: authorization state across backup and restore (C11)

**Requirement:** §11 criterion 17 of the 2026-12-06 authorization ("secure backup and restore preserve authorization state"). **Commit:** `33c4644` (first run, 11/11); confirmed by the final gate on `3afca7f` (step 13, 11/11). **Evidence:** `evidence/phase7a-rbac/backup-restore/secure-restore-drill.json`.

C1 already compared every public table (count and content digest). C11 makes the authorization part explicit and adds the two things C1 cannot see: a **customized** installation, and the **start-up** of the restored application.

| Step | What the drill does |
|---|---|
| Customize the source | On the source copy, **before** the source application first boots, the role of `U_A_READONLY` (Read Only) loses one default grant and gains one explicit-only grant. Both changes have a D-07 history row (`source = ROLES_UI`). In the recorded run, `agencies:read` was revoked and `attendance:lock` granted. |
| Source boot | The source application starts on the customized copy and writes the drill objects. Its start-up must not re-grant the revoked permission or remove the custom grant. |
| Backup → restore | `backup.sh` → `restore.sh` into a fresh database (as C1). |
| Restored boot | The restored application starts. This runs the readiness check and permission-definition registration (P2). |
| Check | Ten authorization tables are compared before and after: `permissions`, `roles`, `role_permissions`, `role_permission_changes`, `tenant_memberships`, `membership_roles`, `agency_memberships`, `membership_permission_overrides`, `agency_permission_overrides`, `agency_user_permissions`. The custom grant must be present and the revoked grant absent, in the source after boot and in the restored database after boot. The history rows must be preserved. `GET /auth/me` of `U_A_READONLY` on the restored application must include the custom grant and exclude the revoked one. |

**Result (local, synthetic):** C11 PASS, 11/11 checks.
- 10 tables compared, none differing.
- Row counts include 270 `role_permissions`, 265 `role_permission_changes`, 34 memberships and 0 rows in each override table.
- The custom grant was present and the revoked grant absent at every point, including the API.
- The recoverability report was COMPLETE.
- The RR-01 control still detects the defect.

What C11 shows:
- Neither restore nor start-up synchronizes, resets or re-grants permissions.
- A restored installation is treated as an existing one: P1 fresh install refuses it (`82` §2, A7-14).

What C11 does not show:
- The behaviour of a production backup (Phase 7B item 22) or of the real provider (Phase 7C R11, R16).

Runbook addition: after a restore, run the read-only P4 report (`npm run db:sync-permissions -- --out=…`) and compare each role's grant fingerprint with the pre-incident report, if one exists. Never "repair" differences by hand or by a reset. A difference needs a reviewed change set (`82` §3).

## 7. PD-REV082-01 and Phase 7B (2026-12-07)

- The local synthetic drill was re-run in the PD-REV082-01 engineering gate (`94` §2).
- Production backup metadata (Phase 7B item 22, metadata only) was **not** observed: no read-only access to the backup storage was provided (`89`, `92` §5). Restoring a production backup, downloading or copying it and validating on a restored copy are **excluded** by the authorization (DEFERRED_BY_AUTHORIZATION); the separate proposal is `75` §5. Backup availability, once observed, will not by itself prove recoverability.
