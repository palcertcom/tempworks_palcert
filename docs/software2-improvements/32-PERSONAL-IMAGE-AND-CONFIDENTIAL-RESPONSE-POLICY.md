# 32 — Personal Image and Confidential Response Policy (BD-46, BD-47)

| Field | Value |
|---|---|
| Decided | 2026-12-04, by the product owner (Phase 1.2 implementation authorization) |
| Implemented | Phase 1.2, Package A (A4, A5); commits `7bb6087` (backend), `fa1c49f` (frontend) |
| Not authorised | No production ACL change, no production object migration, no database backfill, no deployment |
| Related | `23` (private storage model), `24` (asset inventory and the historical conversion plan), `26` (deployment and recovery runbook), `27` (final storage corrections), `30` (test results) |

## 1. Decisions

| ID | Decision (product owner, 2026-12-04) |
|---|---|
| **BD-46** | Personal images (employee, applicant and candidate photos, user avatars, application-draft photos) are **private**. They are served only by authenticated retrieval; a placeholder is shown when an image is unavailable. Only logos and branding stay public. No production ACL changes. |
| **BD-47** | API responses carry no confidential locator: `fileUrl`, `photoUrl` and `avatarUrl` are replaced by `hasFile`, `hasPhoto` and `hasAvatar`. The database fields stay. The rule covers nested relations, exports, audit payloads and errors. Public logos stay. Frontend compatibility is preserved. |

## 2. Asset classes (server-derived only)

`backend/src/common/storage/storage-asset-policy.ts` derives the class **only** from the server-built object key. No request field can choose it, and an unrecognised key is treated as confidential (fail closed).

| Class | Examples | Stored | Served |
|---|---|---|---|
| `confidential` | Documents, finance / vehicle / note attachments, draft documents | private | Authorised `…/file` routes only |
| `personal-image` | `employees/<id>/photos/…`, `applicants/<id>/photos/…`, `users/<id>/avatars/…`, historical local `avatars/…`, draft photos | **private (BD-46)** | Authenticated image routes only; never the static `/uploads` route |
| `public-asset` | `agencies/<id>/logos/…`, `tenants/<id>/branding/…`, `settings/branding/…` | public-read | Static route and public URL (by design) |

## 3. Authenticated image retrieval (BD-46)

| Route | Who may read |
|---|---|
| `GET /employees/:id/photo` | Same rule as reading the employee (tenant scope, BD-05) |
| `GET /applicants/:id/photo` | Same rule as reading the applicant or candidate |
| `GET /users/:id/avatar` | Self, or an active member of the same selected tenant |
| `GET /application-drafts/mine/photo` | The draft owner (draft capability) |

`sendPersonalImage` (`common/storage/personal-image.ts`) does the following:
- reads only a locator whose key is a personal image, through the single safe reader;
- checks the bytes are an image (magic bytes), and takes the MIME type from the content;
- sends `Cache-Control: private, no-store`, `nosniff` and a sandboxing CSP;
- otherwise answers one generic `404 IMAGE.NOT_FOUND`, so the frontend shows a placeholder and a caller cannot probe stored locators.

On the frontend:
- `ProtectedImage`, `useProtectedImage` and `protectedImageDataUrl` (for PDF exports) fetch with the session and render Blob URLs.
- The cache is keyed by session and cleared on logout and on a session change.
- Phase 1.2 also converted the edit pages (employee, applicant, candidate, user) and the profile. After an upload the cache entry is invalidated and the photo re-fetched.

## 4. Locator-free responses (BD-47)

`ConfidentialLocatorInterceptor` (global) walks every JSON response:
- nested relations;
- ORM rows (record-like instances: `isWalkableRecord`, fixed in Phase 1.2);
- audit payloads.

It replaces `fileUrl` with `hasFile`, `photoUrl` with `hasPhoto`, and `avatarUrl` with `hasAvatar`. It also replaces any other value that is a confidential storage URL. `logoUrl` is kept (public asset). Error messages and error params are redacted by the exception filter.

Frontend compatibility:
- types use `hasPhoto` / `hasFile`;
- a legacy locator is still accepted as a fallback, so an old payload cannot break a page;
- create DTOs no longer accept a client-supplied `photoUrl`.

## 5. What is verified, and what is not

| Aspect | Status | Evidence |
|---|---|---|
| Code: private personal images, image routes, no locators in responses | **CLOSED_IN_CODE** | `7bb6087`, `fa1c49f` |
| Behaviour on the local suite (pilot off, production mode) | **Verified** | `15-images-responses-sharing` (`BD46-*`; `BD47-NO-LOCATORS-01` over employees, applicants, users, `/auth/me`, documents, drafts, contracts, attendance, logs, dashboard); `17` `WF-NO-LOCATORS-01` over the workflow board, candidates, stage details and the legacy stage view (Phase 1.2 B); static personal-image block (`30`) |
| Behaviour against S3 semantics | **Verified on an isolated local S3 emulator only** | `test/security/s3/s3-synthetic-verification.mjs`: 7 checks PASS, including anonymous GET 403 with a public-logo positive control (`27` §3) |
| Historical production objects | **OPEN — operational** | Objects uploaded before Phase 1.1-C may still be `public-read` in production. Converting them is the separately authorised procedure of `24` §5. Not executed; no production ACL was touched. |
| SEC-16 overall | **PARTIALLY_REMEDIATED** | Closed in code; production closure needs the historical conversion and a deployment, neither authorised |

## 6. Residuals

- **Employees with a NULL tenant.** Their image is answered with the placeholder for every non-platform caller, consistent with the tenant scope. It is fixed by the agency/tenant backfill (BD-45), not by this policy.
- **Tenantless public applicants.** The legacy public-apply flow with the pilot off creates applicants without a tenant; their photos are readable only by platform authority until the tenant is known (`27` §4).
- **External API clients.** Any client that read `fileUrl` / `photoUrl` must switch to the authorised routes. This is a breaking change approved with BD-47.
