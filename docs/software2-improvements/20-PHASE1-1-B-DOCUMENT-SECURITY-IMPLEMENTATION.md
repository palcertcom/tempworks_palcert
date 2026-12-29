# 20 — Phase 1.1-B Document Security Implementation (Package B)

| Field | Value |
|---|---|
| Authorisation | Independent Review, Phase 1.1-B: **CONDITIONAL GO**, Package B (after Package A, `19`) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1). `main` is not modified |
| Base | `49598a1` (end of Package A) |
| Primary finding | SEC-02 |
| Associated findings (document paths only) | SEC-05, SEC-07, SEC-13, SEC-14, SEC-18, SEC-21, SEC-25 |
| Also affected | SEC-24 (document part), SEC-31, SEC-32 (document-derived) |
| Path matrix | `22-DOCUMENT-AUTHORIZATION-PATH-MATRIX.md` |
| Test results | `21-PHASE1-1-B-TEST-RESULTS.md` |
| Status | Implemented on the branch and verified on the synthetic local fixture. **Not merged, not deployed, no production access, no production data change.** |

## 1. Restrictions honoured

| Restriction | How |
|---|---|
| No change to `main`, no merge, no deploy, no production connection | All work is on the feature branch; PR #1 stays a draft. No production host or credential was used. The inconsistency report (§5) refuses non-loopback databases unless an explicit flag is given, and it was run only against the local fixture |
| No Prisma schema change or migration | None. `schema.prisma` and `prisma/migrations` are untouched. Locking uses raw `SELECT … FOR UPDATE / FOR SHARE` on existing tables |
| No insecure authentication fallback | No path authorises an omitted caller. `documentPrincipal()` throws 401 without a user id. Internal work uses an explicit `internalDocumentPrincipal(purpose)` |
| No unnecessary dependencies | None added. S3 `GetObjectCommand` comes from the already-installed `@aws-sdk/client-s3` |
| Legitimate permissions and tenant rules preserved | Guards (`@Roles`/`@RequirePermission`) are unchanged. Same-tenant positive tests still pass (`21` §2). Platform administrators keep by-id access. Agency permission overrides are honoured as before |
| All supported languages preserved | Every new error code has a translation in all six frontend locales (`ar`, `de`, `en`, `ru`, `sk`, `tr`; `src/i18n/locales/*/errors.json`) |
| Document storage compatibility | Historical `/uploads/...` references and keys under the configured Spaces base still resolve. Additional historical bases can be approved with `STORAGE_LEGACY_PUBLIC_URLS` (§6) |
| Test assertions and authorisation controls never weakened | No assertion was relaxed. XFAIL entries were removed only after their exact invariant passed (`21` §3). The three new tests adjusted during the slice were corrected to the real pipe behaviour, and each still asserts a security invariant (`21` §4) |
| Unresolved business decisions kept visible | BD-01, BD-03, BD-05, BD-09, BD-10 and BD-45 remain **Open** (§8) |
| No suppression annotations | Every new query flagged by the tenant scanner is left visible and reviewed in §9. No `@tenant-reviewed` comment was added |

## 2. Central document access policy (section 3.2)

The policy lives in `backend/src/documents/document-access.policy.ts`. It has a pure decision function and a thin database layer.

**Principals**
- `DocumentPrincipal` (`kind: 'user'`), built **only** by `documentPrincipal(req.user)`. It carries `userId`, `role`, `agencyId`, `selectedTenantId` (the session tenant from the verified token; never a client value) and `platform`.
- `platform` is true only for a `PlatformAdmin` row (`agencyIsSystem`), never because of the role name.
- `InternalPrincipal` (`kind: 'internal', purpose`): an explicit trusted principal for the compliance scheduler. It is never inferred from a missing caller.

**Decision** (`decide(caller, doc, owner, action, generalRead)`) checks, in order:
1. existence;
2. lifecycle (live versus deleted-only actions);
3. the internal principal;
4. the attendance-only restriction (callers without general document read reach `ATTENDANCE` documents only);
5. platform authority;
6. owner-authoritative tenant equality with the selected tenant.

Permission (`documents:*`) stays with the existing guards, which run before the service. Grants (`EmployeeAgencyAccess`) never widen access (BD-10).

**Database layer** (`DocumentAccessPolicy`):

| Method | Purpose |
|---|---|
| `authorize(caller, id, action)` | Non-locking check for read paths. Returns document and owner facts |
| `withLockedDocument(caller, id, action, fn)` | Locks the document `FOR UPDATE` and the owner `FOR SHARE`, re-decides, then runs `fn` in the same transaction (§7) |
| `assertCanAttach(caller, type, id, db?, lock?)` | Upload and contract targets: the owner must exist and be in the caller's tenant (platform: any) |
| `listScope(caller)` | List predicate: `tenantId = selected` minus `foreignOwnedIds(selected)` (one SQL join over employees, applicants, agencies, users and attendance) |
| `hasGeneralDocumentRead(caller)` | Built-in reader roles, the `documents:read` role permission, or an agency override |

**Denials are uniform.** A by-id denial is 404 `DOCUMENT.NOT_FOUND`. A lifecycle conflict (409 `DOCUMENT.NOT_DELETED`) is reported only after the tenant decision passes, so a foreign document's state is never disclosed.

## 3. Allow-list DTOs (section 3.1)

| Route | Before | After |
|---|---|---|
| `PATCH /documents/:id` | `Partial<CreateDocumentDto>` spread into `update` | `UpdateDocumentMetadataDto`, limited to `name`, `documentTypeId`, `issueDate`, `expiryDate`, `issueCountry`, `issuer`, `documentNumber`, `notes`. Any other key returns **400 `DOCUMENT.FIELD_NOT_EDITABLE`** naming the keys, and the whole request is refused (`rejectProtectedDocumentFields`; the global pipe would otherwise drop the keys silently). `''`/null clears a date, which the edit form relies on |
| `POST /documents/bulk-download` | inline `{ ids: string[] }` | `BulkDownloadDto`: an array of 1–500 UUIDs |
| `POST /documents/type-permissions/:typeId/:roleId` | inline object | `DocTypePermissionDto` (booleans). UUID params (`ParseUUIDPipe`). An unknown type or role returns 404, where a foreign-key error previously surfaced as 500 |

Protected fields change only through dedicated operations:

| Field | Operation |
|---|---|
| Status and verification fields | `POST /:id/verify` |
| File | `POST /:id/renew` |
| Archive fields | `/:id/archive`, `/:id/unarchive` |
| Deletion fields | `DELETE /:id`, recycle-bin restore and permanent delete |
| Owner and tenant | Never changed after upload; upload sets them from the owner |

The DTO comment in `dto/update-document-metadata.dto.ts` lists the mapping.

**Observation (not changed).** The global `ValidationPipe` runs with `enableImplicitConversion: true`. A scalar of the wrong JSON type is therefore coerced before validation: `42` becomes `"42"` for a string field, and any value becomes a boolean for a boolean field. On the allow-listed fields this is harmless. The security property is the key allow-list, which is enforced. Changing the global pipe would affect every endpoint, so it is out of scope and recorded in `21` §4.

## 4. Path application (section 3.3)

Every document path, and every path that reaches documents through a related entity, now calls the policy. The full list with guards, actions, lifecycle and tests is in `22` §2. The main changes:

- **Documents service.** Highlights:
  - The old `fetchDocumentBuffer`, `assertReadableByCaller`, `isSameTenantAsCaller`, `resolveEntityTenantId` and `assertEntityOwnedByActiveTenant` (pilot-only) are removed, including the "no caller ⇒ allow" branch behind SEC-05.
  - Every public method takes a `DocumentCaller`.
  - Bulk download authorises each id and silently skips denied ones, so their existence is not disclosed.
  - `getExpiringDocuments` clamps `days` to 1..3650.
- **Upload** (`create`).
  - The owner is checked before the file is stored, and again inside the transaction with the owner row locked `FOR SHARE`.
  - `tenantId` is taken **from the owner**; the previous fallback to the caller's tenant is removed (SEC-13, SEC-14).
  - The compliance alert created for an expiring upload is stamped with the owner tenant.
- **Public upload** (`publicCreate`).
  - `entityId` must be a UUID of a live applicant.
  - The tenant is stamped from the applicant instead of NULL.
  - The access-model defect (no application token) is **not** fixed; see §10, SEC-15.
- **Contracts.**
  - `list`, `create`, `update`, `remove`, `createWithDocument` and `updateWithDocument` require access to the employee (`assertEmployeeAccess`).
  - A linked `documentId` must be readable by the caller **and** belong to the same employee: 400 `CONTRACT.DOCUMENT_NOT_LINKABLE` (SEC-18, SEC-31).
- **Compliance.**
  - Dashboard counts, alerts, the employee view, expiring documents and `generateAlerts` are scoped.
  - `updateAlert` checks existence within the scope and writes an explicit field list (SEC-32).
  - The scheduler uses the internal principal.
  - Generated alerts take their tenant from the document.
- **Employee sub-resources** (`/employees/:id/documents|compliance|certifications`). The existing employee visibility check (`findOne(id, actor)`, unchanged) runs first, then the document owner gate.
- **Recycle bin** (DOCUMENT paths only).
  - List, counts, related records and preview are scoped.
  - Restore and permanent delete run under `withLockedDocument` with conditional writes (SEC-07 document part, SEC-24 document part).
  - APPLICANT and EMPLOYEE restore or delete cascades require the caller to be able to attach to that owner.

## 5. Owner authority, inconsistency report and remediation plan (section 3.4)

**Rule.** The owner decides the tenant. A client-supplied tenant is never trusted: no request field, header or query parameter names the tenant of a document. The selected tenant comes from the verified session (Package A).

**Fail-closed behaviour for inconsistent data.**

| Data condition | Tenant user (A) | Platform |
|---|---|---|
| `tenantId = A`, owner in B | Hidden from A's list; detail and mutations 404 | Allowed by id |
| `tenantId = B`, owner in A | A's list does not show it (column filter); detail and mutations **allowed** (owner-authoritative) | Allowed |
| `tenantId = NULL`, owner NULL-tenant (`D_NULL`) | Hidden from A (only an unscoped legacy session sees the NULL pool, BD-45) | Allowed by id |
| Owner missing | Hidden; 404 | Allowed by id |

**Read-only inconsistency report.** `backend/scripts/saas/document-tenant-inconsistency-report.ts`:
- **Read-only by construction.** It runs inside `BEGIN TRANSACTION READ ONLY` with `default_transaction_read_only = on`, always rolls back, and has no repair mode.
- **Categories:** `OWNER_MISSING`, `ENTITY_TYPE_UNKNOWN`, `TENANT_MISMATCH`, `DOC_TENANT_NULL`, `OWNER_TENANT_NULL`, `BOTH_TENANT_NULL`, `ATTENDANCE_SPLIT`, `CONTRACT_FOREIGN_DOC`, `ALERT_TENANT_MISMATCH`.
- **Output:** counts only, or document ids with `--ids`. It never prints names, paths or contents.
- **Database restriction:** loopback only, unless `--allow-remote` is given. Remote connections use verified TLS.
- It was run only against the local synthetic fixture (`21` §5).

**Remediation plan (for review, not executed).** Production data is **not** changed by this phase.
1. **Count.** The product owner authorises a read-only run of the report against a production **replica** or snapshot, executed by operations, never by the implementer.
2. **Triage per category.**
   - `TENANT_MISMATCH` and `DOC_TENANT_NULL`: propose setting `documents.tenantId` to the owner's tenant. This is the BD-09 backfill: dry-run list first, reviewed row by row for high-value documents.
   - `OWNER_TENANT_NULL` and `BOTH_TENANT_NULL`: first assign the owner to a tenant (the existing agency and employee backfill procedures, BD-45). Never guess a tenant from the document.
   - `OWNER_MISSING`: decide per row whether to soft-delete the document, re-attach it to the correct owner, or keep it platform-only. This needs a product-owner decision; nothing is automatic.
   - `CONTRACT_FOREIGN_DOC`: unlink (`documentId = NULL`) after review; the contract row stays.
   - `ALERT_TENANT_MISMATCH`: re-stamp the alert from its document, or regenerate alerts.
3. **Apply.** Operations runs reviewed, idempotent `UPDATE … WHERE id IN (…)` statements in a maintenance window with a backup, then re-runs the report (expected count: 0 for the categories approved).
4. **Visibility in the meantime.** Until step 3, the fail-closed rule above hides inconsistent documents from tenant users. Platform administrators can still reach them by id, which is the intended interim workaround.

## 6. Secure file access (section 3.5)

`StorageService.readStoredFile(ref, {maxBytes, timeoutMs})` is the single reader for preview and download (`22` §4).

- **Verified storage identifiers.**
  - Keys are normalised, and NUL, backslash, `.` and `..` segments are rejected.
  - Remote references must sit under an approved base and are read **by key** through S3 `GetObject` with the configured client. No URL is ever fetched, so there is no SSRF and no redirect following.
  - Any other scheme, or a remote reference while the driver is not S3, is refused.
- **Storage root.** The real path (after `realpath`) must stay inside `./uploads` or `UPLOAD_DEST`. Files are opened with `O_NOFOLLOW` and must be regular files. A symlink escape is refused (`DOCP-STORAGE-SYMLINK-01`).
- **Limits.** `DOCUMENT_READ_MAX_BYTES` (default 50 MiB) and `DOCUMENT_READ_TIMEOUT_MS` (default 20 s, abort signal on the S3 read).
- **Historical compatibility.**
  - `/uploads/<key>` rows and keys under `DO_SPACES_PUBLIC_URL` resolve as before.
  - If production rows reference an older public base, such as a previous CDN host, operations must list it in `STORAGE_LEGACY_PUBLIC_URLS`. Otherwise those files answer 404 `DOCUMENT.FILE_UNAVAILABLE`.
  - **Deployment pre-check:** `SELECT DISTINCT substring("fileUrl" from '^(https?://[^/]+)') FROM documents WHERE "fileUrl" ~ '^https?://'` on a replica.
- **Tests** use synthetic canaries only: a loopback HTTP canary for SSRF, an outside-root file, and a symlink. No production file is fetched.

**SEC-16 (static `/uploads`, public-read objects): OPEN, release blocker.** `main.ts` still serves `/uploads` with `express.static` without authentication, and Spaces uploads are `public-read`. An authorised `GET /documents/:id/file` now exists for every document, but the static route and public object URLs remain a parallel, unauthenticated path for anyone who knows or guesses a file name.

Converting to private storage needs:
1. a private bucket ACL, plus migrating existing object ACLs;
2. removing or authenticating the static route;
3. frontend use of the authorised proxy (or signed URLs) everywhere `fileUrl` is rendered;
4. an operations plan for existing links.

This is a storage-model change outside the authorised scope. **SEC-16 must be resolved before a production release that relies on document confidentiality** (`18` and `04` §7). `DOC-STORAGE-STATIC-UNAUTH-01` remains XFAIL.

## 7. TOCTOU and side effects (section 3.6)

Every document mutation is check-and-write in **one** transaction.

1. `withLockedDocument` locks the document row `FOR UPDATE` and the owner row `FOR SHARE`, then re-runs `decide()` on the locked state.
2. The write is a **conditional** `updateMany` or `deleteMany` that restates the lifecycle condition:
   - update, archive and delete: `deletedAt: null`;
   - verify: `status: PENDING`;
   - restore and permanent delete: `deletedAt: { not: null }`.
3. A count other than 1 answers 404, or 409 `DOCUMENT.STATE_CHANGED` for a concurrent verify.

Upload re-checks the owner inside its transaction with the owner locked `FOR SHARE`, so a concurrent owner move cannot land a document in the wrong tenant.

Side effects are **preserved**:
- **Contract sync** (`ContractsService.syncFromDocument`) runs after commit on upload and on edits of dates or type.
- **Licence auto-fill** (`syncLicenseNumberFromDrivingLicenseDocument`) runs after commit on upload and on edits of the number or type.
- **Notifications** (upload, verify, reject, renew) are unchanged, including their cross-tenant fan-out, which is SEC-06 and outside this package.
- **Tenant audit log entries** (`tenantAuditLog.write`) are unchanged. The `update` entry now records only the allow-listed changes.
- **Compliance alert resolution** on verify happens inside the verify transaction.

## 8. Business decisions (not resolved by this phase)

| Decision | Effect in this phase | Status |
|---|---|---|
| BD-01 ("System Admin" role) | By-id document paths treat only `PlatformAdmin` as platform authority. The `BD01-DOC-DELETE-CROSS` and `BD01-RB-HARD-CROSS` probes now observe **denied**. The list `?tenantId=` override still honours the role name (`isPlatformAuthority`, unchanged) | **Open**, needs a product-owner decision |
| BD-03 (master tenant) | Not modelled; no cross-tenant document view other than platform | **Open** |
| BD-05 ("All Tenants") | Document lists remain session-tenant only, including for platform users without `?tenantId=` | **Open** |
| BD-09 (document tenant backfill) | Owner-authoritative, fail-closed. Read-only report and plan in §5; **no data changed** | **Open** |
| BD-10 (grants, SUPPORT) | Grants do not widen document access; no SUPPORT-specific path | **Open** |
| BD-45 (unscoped legacy sessions) | Such sessions see only the NULL-tenant document pool | **Open** |

## 9. Scanner delta (section 4)

`npm run saas:scan` (report-only mode) reports **397** findings, against a baseline of **389** at `49598a1`. The delta was computed line by line against a worktree of the base: 7 findings removed, 15 added, plus the hardening query in §3, which shows as a `legacyPrisma` usage if the scanner matches it. Every added finding was reviewed. None is a missing tenant predicate; each one's scope is applied through a variable or a prior authorisation that the syntactic scanner cannot see.

| Added finding (file) | Why it is safe |
|---|---|
| `document-access.policy.ts` `import type { PrismaService }` | The policy must see the true owner tenant, so it deliberately reads through the unscoped client |
| `document-access.policy.ts` `user.findUnique`, `agencyPermissionOverride.findMany` | Read the **caller's own** user and agency override rows for `hasGeneralDocumentRead` |
| `contracts.service.ts` `employee.findFirst` | The parent gate; followed by `assertCanAttach(EMPLOYEE)` |
| `documents.service.ts` `document.findMany/count({ where })` (list, two) | `where` is built by `listWhere()` and always contains `listScope(caller)` or the platform override |
| `documents.service.ts` KPI `document.count({ where: and(...) })` (four) | `and()` wraps the scoped base predicate |
| `documents.service.ts` `document.findMany` (by-entity, two) | Runs only after the owner gate; adds the column predicate |
| `documents.service.ts` `document.findFirst` (detail, file) | Runs after `authorize(caller, id, …)` on the same id |
| `documents.service.ts` `document.findMany` (expiring) | `where` includes `listScope` |
| `employees.service.ts` `document.findMany` (two) | After `findOne(id, actor)` and the owner gate |
| `recycle-bin.service.ts` `document.count/findMany` (three) | `AND: [docScope]` where `docScope = listScope(caller)` |

The removed findings are the old `resolveEntityTenantId` look-ups and the old KPI and list queries. No suppression annotation was added in this phase. Existing annotations on lines that were only re-flowed keep their original reason, and the `phase28-pilot-scope` count fell from 24 to 22 because two such lines were rewritten.

## 10. Finding status (document paths)

Status vocabulary: **CLOSED** (closed in code for the stated scope, proven by PASS tests; not deployed), **PARTIALLY_REMEDIATED**, **OPEN**, **BLOCKED**.

| Finding | Status | Evidence | What remains |
|---|---|---|---|
| SEC-02 (PATCH mass-assignment, file read, SSRF) | **CLOSED** (document paths) | DOC-PATCH-CROSS-01, DOC-META-*-01, DOC-STORAGE-TRAVERSAL-01/02, DOC-STORAGE-SSRF-01/02, DOCP-ALLOWLIST-*, DOCP-STORAGE-SYMLINK-01 → PASS | SEC-16 is separate (below) |
| SEC-05 (by-id mutations without caller) | **CLOSED** | DOC-VERIFY/REJECT/RENEW/ARCHIVE/UNARCHIVE-CROSS-01, DOCP-* lifecycle and mismatch → PASS | — |
| SEC-07 (unscoped document reads) | **PARTIALLY_REMEDIATED** | Document, compliance, employee sub-resource and recycle-bin DOCUMENT paths: DOC-EXPIRING/EMP-SUBRES-CROSS-01, COMP-*-CROSS-01, RB-LIST/RESTORE-CROSS-01 → PASS | Non-document recycle-bin types and other modules are not covered |
| SEC-13 (document tenant drift) | **PARTIALLY_REMEDIATED** | Code is owner-authoritative (upload, renew, public upload, alerts); DOCP-ORPHAN-01, DOCP-MISMATCH-MUT-01 → PASS | Existing data: BD-09 backfill (§5), not executed |
| SEC-14 (upload into a foreign entity) | **CLOSED** | DOC-UPLOAD-CROSS-01, DOCP-CANDIDATE-UPLOAD-01 → PASS | — |
| SEC-15 (public upload) | **OPEN** (hardened) | DOC-PUBLIC-UPLOAD-01 still XFAIL | Needs an application token and an apply-flow change |
| SEC-16 (static `/uploads`, public-read) | **OPEN, release blocker** | DOC-STORAGE-STATIC-UNAUTH-01 XFAIL | §6 |
| SEC-18 (contract `documentId` IDOR) | **CLOSED** | DOC-CONTRACT-LINK-CROSS-01, DOCP-CONTRACT-* → PASS | — |
| SEC-21 (unvalidated bodies) | **PARTIALLY_REMEDIATED** | Document bodies (PATCH, bulk, type-permission) are fixed | About 60 other bodies, e.g. EMP-MASS-DELETEDAT-01 (XFAIL) |
| SEC-24 (hard delete) | **PARTIALLY_REMEDIATED** | RB-HARD-LIVE-01 → PASS (deleted-only, locked) | Storage purge, contract reference clean-up, retention |
| SEC-25 (notification preferences) | **OPEN** | NOTIF-PREFS-MASS-01 XFAIL | No document path; out of scope |
| SEC-31 (contracts list) | **CLOSED** | DOC-CONTRACT-LIST-CROSS-01 → PASS | — |
| SEC-32 (compliance alert update) | **CLOSED** | COMP-ALERT-UPDATE-CROSS-01, DOCP-COMP-ALERT-SAME-01 → PASS | — |
| SEC-06, SEC-08 | **OPEN** | XFAIL | Notifications and reports packages |

## 11. Behaviour changes to note before release

1. Tenant users no longer see NULL-tenant (legacy) documents or documents whose owner is missing or foreign, in either lists or detail. Platform administrators still reach them by id.
2. A tenant user whose role is named "System Admin" can no longer delete or permanently delete documents of **another** tenant by id (BD-01).
3. `PATCH /documents/:id` with a key outside the allow-list returns 400. The application's edit form sends only allowed keys (`EditDocument.tsx`, checked).
4. Bulk download silently omits documents the caller may not read (previously included).
5. Remote file references outside the approved bases answer 404 `DOCUMENT.FILE_UNAVAILABLE` (§6 pre-check).
6. New error codes, translated in all six languages:
   - `DOCUMENT.FIELD_NOT_EDITABLE`, `DOCUMENT.FILE_UNAVAILABLE`, `DOCUMENT.STATE_CHANGED`, `DOCUMENT.NOT_DELETED`, `DOCUMENT.ENTITY_NOT_FOUND`, `DOCUMENT.ENTITY_TYPE_INVALID`;
   - `CONTRACT.DOCUMENT_NOT_LINKABLE`, `COMPLIANCE.ALERT_NOT_FOUND`, `AUTH.PRINCIPAL_REQUIRED`.

## 12. Harness scripts

Fourteen DB harness scripts call the changed service signatures:
- `scripts/contracts/contracts-sync-harness.ts`;
- the `scripts/saas/phase2/` `compliance-*`, `documents-*`, `employees-*` and `recycle-bin-*` scripts.

They were updated through one supported helper, `scripts/saas/harness-document-caller.ts`. It builds the principal with the same `documentPrincipal()` the controllers use:
- inside an ALS tenant frame, a tenant user of that tenant;
- outside any frame, a platform principal.

The stub-based contracts harness gained a minimal `$queryRaw` stub, and it **runs**: 34 passed, 0 failed. The phase-2 DB harnesses now **compile** (`tsc` clean). They need a dedicated pilot database and were **not executed** in this phase. Some of their legacy assertions describe the pre-1.1-B unscoped behaviour (for example "pilot OFF legacy union"), and those may now legitimately differ.
