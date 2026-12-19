# 23 — Phase 1.1-C Private Storage and Document Security Completion

| Field | Value |
|---|---|
| Phase | 1.1-C ("Private Storage and Document Security Completion"), after the Phase 1.1-B independent review (CONDITIONAL GO) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1); reviewed base `4b7cdb8` |
| Scope | REV-026 (SEC-16), REV-027, REV-028, REV-029, REV-030, REV-031, REV-032, SEC-15 |
| Related | `24` (storage inventory and migration plan), `25` (test results), `26` (deployment and rollback runbook), `22` (path matrix), `12` (role and tenant matrix), `04` (risk register) |
| Status | Implemented on the branch and verified on the **synthetic** local fixture only. **Not deployed. No production system, object, credential or document was accessed.** |

## 0. How to read the status words in this document

| Word | Meaning |
|---|---|
| **Code remediation** | The code on the branch implements the control. |
| **Behaviourally verified** | A production-mode HTTP test (`25`) proves the control on the synthetic fixture. |
| **Synthetic storage integration** | Verified with the LOCAL storage driver and synthetic files. The S3/Spaces path is verified by code review and build only (no isolated object store is available to this environment). |
| **Production operational remediation** | Work that only an operator can do in production (convert historical objects, set ACLs, verify the bucket policy). **Not done. Not attempted.** |
| **Pending BD** | A business decision the product owner has not taken. This phase does not resolve it. |
| **Release blocker** | Must be closed before any release that relies on document confidentiality. |

## 1. Restrictions honoured

- `main` not modified; PR #1 not merged; nothing deployed; no production connection, document, credential, bucket permission or object ACL touched; no production object deleted or moved; no data remediation executed.
- **No schema change, no migration.** The SEC-15 capability is stateless (HMAC); all new limits are environment variables.
- **No new runtime dependency.** (`@aws-sdk/client-s3`, `adm-zip`, `pg` were already dependencies.)
- Six languages preserved: every new error code is translated in `ar`, `de`, `en`, `ru`, `sk`, `tr` (`src/i18n/locales/*/errors.json`).
- Existing authorisation controls and tests are not weakened. No XFAIL was removed without an observed XPASS (`25` §3).
- Pending business decisions are not resolved silently: BD-01, BD-03, BD-05, BD-09, BD-10, BD-45 stay open; BD-46 and BD-47 are new (`08`).

## 2. REV-026 / SEC-16 — private storage

### 2.1 Storage consumer inventory (code)

| Consumer | Writes key prefix | Class | Read path after 1.1-C |
|---|---|---|---|
| Documents (employee, applicant/candidate, agency, user, attendance; upload, renew, contract `with-document`, public apply, draft migration) | `documents/…` | confidential | `GET /documents/:id/file` (authorised), bulk ZIP |
| Finance record attachments | `finance/…` | confidential | **new** `GET /finance/:id/attachments/:attachmentId/file` |
| Vehicle documents | `vehicles/…` | confidential | **new** `GET /vehicles/:vehicleId/documents/:docId/file` |
| Employee work-history attachments | `employees/<id>/work-history/…` | confidential | **new** `GET /employees/:employeeId/work-history/:entryId/attachments/:attachmentId/file` |
| Profile-note attachments | `profile-notes/…` | confidential | **new** `GET /profile-notes/attachments/:attachmentId/file` |
| Application-draft documents | `application-drafts/<id>/docs/…` | confidential | moved into Documents on submit (existing flow) |
| Agency logos | `agencies/<id>/logos/…` | public-asset | static / public URL (unchanged) |
| Tenant / system branding | `tenants/<id>/branding/…`, `settings/branding/…` | public-asset | static / public URL (unchanged) |
| User avatars, employee / applicant / draft photos | `users/<id>/avatars/…`, `employees/<id>/photos/…`, `applicants/<id>/photos/…`, `application-drafts/<id>/photo/…`, legacy `avatars/…` | personal-image | static / public URL (unchanged; **BD-46**) — *superseded in Phase 1.2: private, authenticated image routes (`32`)* |
| Anything else (unknown, malformed) | — | **confidential** (fail closed) | authorised routes only |

The class is derived **only** from the server-built object key (`backend/src/common/storage/storage-asset-policy.ts`, `classifyStorageKey`). No request field or header can choose it, so a client cannot select visibility.

### 2.2 What changed

| Area | Change | File(s) |
|---|---|---|
| Upload ACL | `StorageService.uploadFile` writes `ACL: private` for confidential keys and `public-read` only for public assets and personal images. Private objects get `Content-Disposition: attachment`. The stored `fileUrl` format is unchanged: it is a **locator**, no longer a capability. | `storage.service.ts` |
| Static route | `/uploads` is behind an allow-list: only GET/HEAD of a public-asset or personal-image path is served; everything else (documents, attachments, any historical flat file such as `/uploads/secfix/…`, unknown paths, encoded traversal, dotfiles) answers `404 FILE.NOT_FOUND`. `nosniff` + sandboxing CSP on what is served; no directory index, no redirects. | `main.ts` |
| Authorised streaming | Bytes go through one response helper: `Cache-Control: private, no-store`, `Pragma: no-cache`, `nosniff`, sandboxing CSP, `CORP: same-site`, RFC 6266 filename (never the locator). Inline only for PDF and raster images; HTML/SVG/XML/JS are sent as `application/octet-stream` attachments. | `common/storage/file-response.ts` |
| Attachment routes | Four new authorised `…/file` routes (table §2.1). Each re-checks the parent record in the caller's tenant (finance record, vehicle, owning employee via `DocumentAccessPolicy.assertCanAttach`) and the attachment's link to that parent; any failure is one generic `404 FILE.NOT_FOUND`. | `confidential-file.ts`, finance / vehicles / employees / profile-notes controllers and services |
| Frontend | Confidential files are fetched with the Bearer session (`apiFetch` blob mode) and shown through short-lived `blob:` URLs (inline only for inert types, revoked after use). Every consumer was moved: document preview and download, employee document explorer, compliance, employee / candidate / applicant profiles, attendance sheet, agency documents, vehicle detail, work history, finance records, profile notes, employee PDF export. Photos and logos keep their URLs. | `src/app/services/protectedFiles.ts`, `api.ts`, 14 components |
| Signed URLs | **Not used.** Authenticated backend streaming was chosen (preferred by the authorisation). `SignedUrlService` remains unused. |  |

### 2.3 Compatibility

- **Historical locators** — `/uploads/<path>`, bare keys and full URLs under `DO_SPACES_PUBLIC_URL` or `STORAGE_LEGACY_PUBLIC_URLS` — are all still read by the authorised routes through `StorageService.readStoredFile` (tested: `DOCC-FILE-HIST-01`). No row has to be rewritten.
- Preview, single download, bulk ZIP, contract attachments, attendance documents, archived documents and renewed documents keep working through the authorised routes.
- Public branding stays reachable anonymously (`DOCC-STATIC-PUBLIC-01`).

### 2.4 What is NOT closed (SEC-16 remains OPEN — release blocker)

1. **Historical remote objects are still `public-read`.** Objects uploaded to Spaces before this phase keep their ACL; anyone holding an old URL can still fetch them **directly from the bucket**. Converting them is a production operation (`24` §5, `26` §4). Not done.
2. **Document API responses still contain `fileUrl`** for authorised callers (contracts no longer do). For a historical public object that string is still a working URL until conversion. Removing the field from responses is BD-47 (`08`).
3. **Personal images** (avatars, profile photos) remain public-read and statically served — BD-46. *Superseded in Phase 1.2 (BD-46 approved 2026-12-04): private, not statically served, authenticated image routes; see `32`.*
4. The S3 path (private ACL on upload, read by key) is verified by code review and build only; no isolated object store was available. `24` §6 describes the synthetic S3 verification an operator must run before release.

## 3. REV-027 — action-specific capabilities

`DocumentAccessPolicy` now decides **tenant AND capability** for every action:

| Action | Roles (built-in) | Permission (role permissions + agency overrides) |
|---|---|---|
| read, download | System Admin, HR Manager, Compliance Officer, Recruiter, Finance, Read Only | `documents:read` |
| upload, renew | System Admin, HR Manager, Compliance Officer, Recruiter | `documents:create` |
| update, verify, archive, unarchive | System Admin, HR Manager, Compliance Officer | `documents:update` |
| delete | System Admin | `documents:delete` |
| restore | System Admin, HR Manager, Compliance Officer | `recycle-bin:create` |
| hard-delete | System Admin | `recycle-bin:delete` |
| link (contract) | System Admin, HR Manager, Recruiter | `employees:update` **and** read on the document |

- `attendance:read` grants **read and download of ATTENDANCE documents only** — never list, never other owners, never a mutation.
- Being in the same tenant never authorises a mutation by itself.
- Internal principals are purpose-scoped: `internalDocumentPrincipal(purpose)` only accepts a registered purpose (`compliance-scheduler` → `read`); any other purpose throws.
- A capability denial on a document the caller can read is `403 DOCUMENT.ACTION_NOT_PERMITTED`; otherwise the generic 404 (no existence disclosure).
- Indirect paths (employee documents, compliance per employee, recycle bin, contracts) use the same capability-aware `listScope`, so an `employees:read`-only principal sees no documents through the employee view.
- The permanent-delete **preview** (`GET /recycle-bin/DOCUMENT/:id/preview-hard-delete`) is read-only and checks the recycle-bin capability (`restore` action: same tenant rule, soft-deleted lifecycle); the permanent delete itself still requires the System-Admin-only `hard-delete` capability. (The first suite run showed the stricter check broke the HR / Compliance preview workflow; `25` §2.)

Tests: `DOCC-CAP-ATTENDANCE-01`, `DOCC-CAP-ATTENDANCE-MUT-01`, `DOCC-CAP-EMPREADER-01` (new); `DOCP-PERM-*` (existing, unchanged).

## 4. REV-028 — tenant scope (BD-01 stays open)

The by-id paths treat only a `PlatformAdmin` row as platform authority; the **list** override (`?tenantId=`) still honours the "System Admin" role name. This inconsistency is a **release blocker** until BD-01 is decided.

Prepared minimal implementation (no default change): `DOCUMENT_LIST_OVERRIDE_AUTHORITY=platform-admin` makes the list override require a `PlatformAdmin` row too. The switch only **narrows**; the default (`legacy-role-name`) is unchanged so nothing is decided silently.

Compatibility matrix (observed by the decision probe `BD01-DOC-SCOPE-MATRIX`, `25` §5):

| Caller | List, no filter | List `?tenantId=B` | By-id, tenant-B document | With `platform-admin` switch |
|---|---|---|---|---|
| PlatformAdmin | All Tenants | tenant B | allowed (authorised cross-tenant) | unchanged |
| Tenant user with role "System Admin" (tenant A) | tenant A | **tenant B returned** (legacy) | denied (404) | list filter ignored → tenant A |
| Tenant admin / HR (tenant A) | tenant A | filter ignored → tenant A | denied (unauthorised cross-tenant) | unchanged |
| Multi-membership user, tenant A selected | tenant A | filter ignored | denied | unchanged |
| Legacy unscoped session (BD-45) | NULL-tenant pool | ignored | only NULL-tenant documents | unchanged |

BD-01, BD-03, BD-05 and BD-10 remain pending. **TW-025 is not marked complete.**

## 5. REV-029 — owner-authoritative consistency

One rule for list, KPI, search, detail, file, bulk, employee view, compliance and contracts: the **owner** decides the tenant; a document is never authorised on conflicting metadata.

| Case | Behaviour (non-platform caller) | Report category |
|---|---|---|
| Owner missing | denied everywhere | `OWNER_MISSING` |
| Owner tenant NULL, document tenant set | the document column decides (legacy) | `OWNER_TENANT_NULL` |
| Document tenant NULL, owner tenant set | owner decides (visible to the owner tenant via `unstampedOwnedIds`) | `DOC_TENANT_NULL` |
| Document tenant ≠ owner tenant | denied for both tenants | `TENANT_MISMATCH` |
| Attendance record tenant ≠ its employee's tenant | denied for both tenants (conflict) | `ATTENDANCE_SPLIT` |
| Owner soft-deleted | unchanged 1.1-B behaviour; reported | `OWNER_SOFT_DELETED` |
| Legacy unscoped session | NULL-tenant pool only (BD-45) | — |

The read-only report `backend/scripts/saas/document-tenant-inconsistency-report.ts` gained `OWNER_SOFT_DELETED`, `ATTENDANCE_EMPLOYEE_MISSING`, `CONTRACT_DOC_DELETED`, `CONTRACT_DOC_MISSING`. It never modifies data (`DOCC-OWNER-REPORT-01` verifies an unchanged data hash). BD-09 and BD-45 remain separate decisions.

## 6. REV-030 — contract links

- Every contract read revalidates its linked document: shown only if it exists, is live, is owned by **this contract's employee**, and the caller may read it. Otherwise `documentId: null`, `document: null`, `documentLinkStatus: 'UNAVAILABLE'`; the stored link is **not rewritten**, the contract record is preserved.
- Contract responses never include `fileUrl` or any storage locator (document `id`, `docId`, `name`, `documentTypeId` only).
- Inconsistencies are reported by the read-only report (`CONTRACT_FOREIGN_DOC`, `CONTRACT_DOC_DELETED`, `CONTRACT_DOC_MISSING`).
- Test: `DOCC-CONTRACT-LINKS-01` (existing foreign-tenant, other-employee and deleted links).

## 7. REV-031 — bulk ZIP limits

| Variable | Default | Meaning |
|---|---|---|
| `DOCUMENT_BULK_MAX_FILES` | 500 (ceiling 500 = DTO maximum) | documents per request → `413 DOCUMENT.BULK_TOO_MANY_FILES` |
| `DOCUMENT_BULK_MAX_FILE_BYTES` | 25 MiB | per file (stored size pre-check, then actual bytes) → `413 DOCUMENT.BULK_FILE_TOO_LARGE` |
| `DOCUMENT_BULK_MAX_TOTAL_BYTES` | 100 MiB | uncompressed total (stored, then actual) → `413 DOCUMENT.BULK_TOO_LARGE` |
| `DOCUMENT_BULK_TIMEOUT_MS` | 120 000 | wall time → `503 DOCUMENT.BULK_TIMEOUT` |
| `DOCUMENT_BULK_MAX_CONCURRENT` | 2 per instance, 1 per user | → `429 DOCUMENT.BULK_BUSY` |

- Memory bound per instance ≈ `MAX_CONCURRENT × 2 × MAX_TOTAL_BYTES` (buffers plus ZIP).
- Cancellation: a client disconnect aborts the build between files (`499 DOCUMENT.BULK_CANCELLED`, logged only).
- Cleanup: nothing is written to disk; counters are released in `finally` on every path (`DOCC-BULK-LIMITS-01` proves a valid request succeeds right after four refused ones).
- The archive carries the private no-store headers.
- Not behaviourally tested: timeout, cancellation and concurrency (not deterministic over HTTP with small synthetic files); covered by code review (`25` §4).

## 8. REV-032 — races

| Operation | Guarantee | Mechanism |
|---|---|---|
| Contract create | Employee live and in scope, document linkable, at the moment of insert | one transaction: employee `FOR SHARE`, document `FOR SHARE` (`withSharedDocument('link')`), insert |
| Contract update | as create, plus no lost update | transaction; contract `FOR UPDATE` |
| Contract delete | no double delete | conditional `updateMany`, `count === 1` |
| File access after an ownership change | decided on every request from the current owner; no cache | `withSharedDocument('download')` loads the locator under `FOR SHARE`; responses `no-store` |
| Employee / attendance document queries | single owner predicate per query | `listScope` joins owner rows in the same statement |
| Restore vs permanent delete | exactly one wins | both under `withLockedDocument` (`FOR UPDATE`) with conditional `updateMany` / `deleteMany` (1.1-B) — now behaviourally tested (`DOCC-RACE-RESTORE-PURGE-01`) |
| Compliance alert update | scope and write atomic | transaction, `updateMany` with the alert scope in the WHERE, `count === 1` else 404 |

Limits: an authorised download already in flight completes after a concurrent ownership change (the decision was taken under `FOR SHARE` at its start). Storage objects are not deleted by permanent delete (SEC-24 remainder, unchanged).

## 9. SEC-15 — public application upload

- `POST /applicants/public/submit` returns `uploadToken` and `uploadTokenExpiresAt`.
- Token: `v1.<exp>.<base64url HMAC-SHA256>` over `v1|<applicantId>|<exp>`, keyed by a purpose-separated subkey of the existing `JWT_REFRESH_DIGEST_SECRET` (`tw:public-application-upload:v1`) — no new secret, no schema change.
- `POST /documents/public/upload` verifies it (constant-time) **before any database or storage work**; missing, malformed, expired, tampered or foreign tokens → `403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED`.
- **Photo replacement** goes through the same check (it was the overwrite vector).
- Per-applicant cap for documents attached through the public path: `PUBLIC_APPLICATION_MAX_UPLOADS` (default 30) → `429 DOCUMENT.PUBLIC_UPLOAD_LIMIT`.
- TTL `PUBLIC_APPLICATION_UPLOAD_TTL_MS` (default 2 h, max 24 h).
- Frontend: the public apply page passes the token it received from submit (kept in memory only).
- Limits: the token cannot be revoked before expiry; rotating `JWT_REFRESH_DIGEST_SECRET` invalidates all outstanding tokens (and refresh credentials, see `18`). `publicSubmit` itself remains unauthenticated (reCAPTCHA when configured) — unchanged.
- Tests: `DOCC-PUBLIC-UPLOAD-01`, `DOCC-PUBLIC-UPLOAD-OK-01`, `DOCC-PUBLIC-PHOTO-01`; the former XFAIL `DOC-PUBLIC-UPLOAD-01` now passes (`25` §3).

## 10. New configuration (all optional)

| Variable | Default | Section |
|---|---|---|
| `DOCUMENT_BULK_MAX_FILES`, `…_MAX_FILE_BYTES`, `…_MAX_TOTAL_BYTES`, `…_TIMEOUT_MS`, `…_MAX_CONCURRENT` | see §7 | REV-031 |
| `DOCUMENT_LIST_OVERRIDE_AUTHORITY` | `legacy-role-name` | REV-028 (only `platform-admin` changes behaviour) |
| `PUBLIC_APPLICATION_UPLOAD_TTL_MS` | 7 200 000 | SEC-15 |
| `PUBLIC_APPLICATION_MAX_UPLOADS` | 30 | SEC-15 |
| `INVENTORY_S3_ENDPOINT`, `…_REGION`, `…_BUCKET`, `…_ACCESS_KEY`, `…_SECRET_KEY`, `…_FORCE_PATH_STYLE` | unset | inventory tool `--remote-check` only (isolated store) |

## 11. Finding status after 1.1-C

| Finding | Code remediation | Behaviourally verified | Production operation | Status |
|---|---|---|---|---|
| SEC-16 | new uploads private; static allow-list; authorised streaming for all confidential consumers | yes (local driver) | **historical object conversion not done**; S3 path unverified on an isolated store | **OPEN — release blocker** |
| SEC-15 | capability required | yes | none needed | **Closed in code** |
| REV-026 | as SEC-16 | yes | as SEC-16 | partially done (see SEC-16) |
| REV-027 | yes | yes | — | Closed in code |
| REV-028 | switch prepared; default unchanged | observed only | — | **Open — release blocker (BD-01)** |
| REV-029 | yes | yes | report run in production needs authorisation | Closed in code; data remediation pending (BD-09) |
| REV-030 | yes | yes | — | Closed in code |
| REV-031 | yes | partially (count, sizes, recovery) | tune limits per instance size | Closed in code |
| REV-032 | yes | partially (restore vs purge) | — | Closed in code (guarantees in §8) |

## 12. Gates

Full suite 291 tests: PASS 234, XFAIL 39, OBSERVED 18, nothing else; builds, `tsc`, contracts harness 34/34, `saas:validate` pass; static checks: 8 failures, all identical to the base; scanner 397 → 397 (+1/−1, no annotation added). Details in `25`.

## 13. Behaviour changes to note before release

- Direct links to `/uploads/<confidential path>` now return 404 (bookmarks, e-mails, exports that embedded such links stop working). Remote historical URLs keep working until conversion.
- Clients other than the SPA that fetched `fileUrl` directly must call the authorised routes.
- Role / permission combinations that previously relied on "same tenant" for mutations now get 403/404 (e.g. a custom role with `attendance:read` only).
- Contracts may now show `documentLinkStatus: 'UNAVAILABLE'` for historical inconsistent links.
- Bulk archives above the limits return 413/429.
- The public apply page must be deployed together with the backend (old page + new backend = uploads refused; see `26` §2).
