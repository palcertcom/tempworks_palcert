# 26 — Private Storage Deployment and Rollback Runbook (Phase 1.1-C)

| Field | Value |
|---|---|
| Applies to | The Phase 1.1-C changes on `claude/tempworks-software2-improvements` (`23`) |
| Status | **Prepared, not executed.** Nothing has been deployed. Deployment requires independent review and explicit product-owner authorisation. |
| Related | `18` (auth deployment and rollback; still applies), `23`, `24`, `25` |

## 1. Pre-deployment checklist

| # | Check | Owner |
|---|---|---|
| 1 | Independent review of Phase 1.1-C completed; product owner authorises deployment | Product owner |
| 2 | BD-01 decided (REV-028 release blocker) or the release explicitly accepts the documented inconsistency | Product owner |
| 3 | BD-46 (personal images) and BD-47 (`fileUrl` in responses) decided or explicitly deferred | Product owner |
| 4 | Full regression on the release commit: security suite (0 FAIL, 0 XPASS, 0 INFRA/SETUP errors), builds, `tsc`, static checks, SaaS validation, contracts harness (`25`) | Engineering |
| 5 | Synthetic S3 verification on an isolated bucket (`24` §6) | Operations |
| 6 | Bulk limits sized for the instance memory (`DOCUMENT_BULK_*`, `23` §7) | Operations |
| 7 | Secrets of `18` in place (`JWT_REFRESH_DIGEST_SECRET` also keys the SEC-15 capability) | Operations |
| 8 | Any reverse proxy / CDN in front of `/uploads` must not cache or serve confidential paths itself | Operations |

## 2. Deployment order

The backend and the frontend **must be deployed together** (same release window):

- the new frontend fetches confidential files from the new authorised routes; an old backend has no attachment `…/file` routes;
- the new backend refuses public uploads without the capability; the old public apply page does not send it, so applicant documents and photos would be refused (the application itself is still created).

Recommended order:

1. Deploy the backend (no migration, no schema change).
2. Deploy the frontend immediately after.
3. Smoke tests (§3).
4. Only later, separately authorised: historical object conversion (`24` §5).

## 3. Post-deployment verification (smoke)

| # | Check | Expected |
|---|---|---|
| 1 | Open a document preview and download (employee, candidate, attendance, archived) | works; response `Cache-Control: private, no-store` |
| 2 | Bulk ZIP of a few documents | works |
| 3 | Finance, vehicle, work-history and profile-note attachments | open / download |
| 4 | Contract with linked document | link shown; no `fileUrl` in the contract response |
| 5 | Public apply with photo and documents | application, photo and documents stored |
| 6 | Agency logo and branding before sign-in | shown |
| 7 | Anonymous `GET /uploads/documents/<anything>` | 404 |
| 8 | New upload on Spaces | object ACL private; public URL 403 |

## 4. What changes for users and integrations

See `23` §12. Most visible: direct `/uploads/<confidential path>` links return 404; external clients must use the authorised routes; contracts may show "document unavailable" for historically inconsistent links.

## 5. Rollback

| Situation | Action | Effect |
|---|---|---|
| Authorised file routes fail | Roll back backend **and** frontend together to the previous release | Previous behaviour: static `/uploads` serves files again (SEC-16 re-opened); objects uploaded private in the meantime are **not** readable through their public URL — the previous frontend opens `fileUrl` directly, so those files fail to open until the ACL is changed. |
| Private uploads must be readable by the previous release | `PutObjectAcl ACL=public-read` on objects uploaded since the deployment (list them with the inventory, `CURRENT_BASE` + `confidential`, filtered by creation date) | Re-exposes those objects; product-owner decision |
| Bulk limits too strict | Raise `DOCUMENT_BULK_*` (no redeploy of code; restart) | — |
| Public apply uploads refused | Check the frontend is the new build; `PUBLIC_APPLICATION_UPLOAD_TTL_MS` | — |
| Capability issues for a custom role | Grant the documented permission (`23` §3) through the role or an agency override | No code change |
| REV-028 switch causes problems | Unset `DOCUMENT_LIST_OVERRIDE_AUTHORITY` | Back to legacy list override |

No database rollback is needed: Phase 1.1-C has no migration and does not rewrite rows.

## 6. Monitoring after deployment

- Rate of `404 FILE.NOT_FOUND` on `/uploads` (broken links still in circulation).
- `403 DOCUMENT.ACTION_NOT_PERMITTED` by role (custom roles that relied on same-tenant access).
- `403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED` (stale apply pages, expired tokens).
- `413/429 DOCUMENT.BULK_*` (limits sizing).
- Server log `stored file refused (<reason>)` (historical locators the reader rejects; compare with the inventory `UNRECOGNIZED` list).
