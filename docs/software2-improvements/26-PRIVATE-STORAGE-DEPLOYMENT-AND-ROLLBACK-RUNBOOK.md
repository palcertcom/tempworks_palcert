# 26 — Private Storage Deployment and Recovery Runbook (Phase 1.1-C, corrected in Phase 1.2 for REV-033)

| Field | Value |
|---|---|
| Applies to | The Phase 1.1-C changes on `claude/tempworks-software2-improvements` (`23`) |
| Status | **Prepared, not executed.** Nothing has been deployed. Deployment requires independent review and explicit product-owner authorisation. |
| Correction | Phase 1.2 (REV-033): §5 no longer offers `public-read` or a return to unauthenticated `/uploads` as a rollback. See §5 and §7. |
| Related | `18` (auth deployment and rollback; still applies), `23`, `24`, `25`, `27` (final corrections), `32` (personal-image and response policy) |

## 1. Pre-deployment checklist

| # | Check | Owner |
|---|---|---|
| 1 | Independent review of Phase 1.1-C completed; product owner authorises deployment | Product owner |
| 2 | BD-01 / BD-03 / BD-05 decided (approved 2026-12-04, product owner) and implemented (Phase 1.2, `31`) | Engineering |
| 3 | BD-46 (personal images private) and BD-47 (no locators in responses) decided (approved 2026-12-04, product owner) and implemented (Phase 1.2, `32`) | Engineering |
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

## 5. Recovery (never to an unauthenticated or vulnerable path — REV-033)

**Rule.** A problem after deployment is never answered by re-exposing confidential files. Two actions are **not recovery options** and this runbook does not describe them:

- changing object ACLs to `public-read` (or any other public grant) on confidential documents or personal images;
- returning to a build that serves confidential paths from unauthenticated static `/uploads`, or to any build without the complete authorised-file and tenant-authority remediation (it would reopen SEC-16, SEC-02, SEC-05, SEC-14 and the BD-05 cross-tenant paths).

An operational release gate **cannot be waived merely to accept known unauthorized cross-tenant data exposure.** Accepting such exposure is not a recovery decision; it would need the same explicit security sign-off as shipping a known Critical finding, and this document provides no such path.

The safe options, in order of preference:

| # | Option | When | Notes |
|---|---|---|---|
| 1 | **Roll forward**: fix on top of the deployed remediation and redeploy | Default for any defect in the new routes | Backend and frontend stay on builds that both contain the remediation |
| 2 | **Previously reviewed secure build**: return to an earlier release that already contains the complete authorised-file, private-storage and tenant-authority remediation and has passed independent review | Only once such a reviewed release exists | **No such release exists today** (nothing of Phase 1.1-C / 1.2 has been released). Until one does, this option is unavailable. |
| 3 | **Coordinated backend + frontend recovery**: redeploy the matching pair of the same reviewed build | When only one side was deployed or the pair is mismatched | Never pair a new frontend with an old backend or the reverse (§2) |
| 4 | **Maintenance mode**: take the affected function (or the application) offline | When none of the above is possible in time | Files stay private; availability is reduced, confidentiality is not |

Configuration-level adjustments that **do not** weaken access control remain available:

| Situation | Action | Effect |
|---|---|---|
| Bulk limits too strict | Raise `DOCUMENT_BULK_*` (restart, no code change) | — |
| Public apply uploads refused | Check the frontend is the new build; `PUBLIC_APPLICATION_UPLOAD_TTL_MS`, `PUBLIC_APPLICATION_MAX_UPLOADS` | — |
| Capability issues for a custom role | Grant the documented permission (`23` §3) through the role or an agency override | No code change; the grant is an explicit authorisation decision |

**Removed (Phase 1.2):** the former `DOCUMENT_LIST_OVERRIDE_AUTHORITY` switch no longer exists. No environment variable restores a role-name or override-based platform authority (BD-01).

No database rollback is needed: Phase 1.1-C and Phase 1.2 have no migration and do not rewrite rows.

## 6. Monitoring after deployment

- Rate of `404 FILE.NOT_FOUND` on `/uploads` (broken links still in circulation).
- `403 DOCUMENT.ACTION_NOT_PERMITTED` by role (custom roles that relied on same-tenant access).
- `403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED` (stale apply pages, expired tokens).
- `413/429 DOCUMENT.BULK_*` (limits sizing).
- Server log `stored file refused (<reason>)` (historical locators the reader rejects; compare with the inventory `UNRECOGNIZED` list).

## 7. Phase 1.2 correction record (REV-033)

| Item | Before | After |
|---|---|---|
| §5 row "Authorised file routes fail" | Roll back to the previous release; static `/uploads` serves files again (SEC-16 re-opened) | Removed. Roll forward, a previously reviewed secure build (none exists yet), coordinated recovery or maintenance mode |
| §5 row "Private uploads must be readable by the previous release" | `PutObjectAcl ACL=public-read` on new uploads | Removed. Re-exposing confidential objects is not a recovery option |
| §5 row "REV-028 switch" | Unset `DOCUMENT_LIST_OVERRIDE_AUTHORITY` | Removed with the switch (BD-01) |
| `24` §7 "Rollback of a conversion" | `public-read` on converted keys | Corrected the same way (`24` §7) |
| `24` §6 step 2 / §8 | Profile photos public-read (BD-46 pending) | Personal images are private (BD-46 approved); only logos and branding are public |

## 8. Phase 1.3 additions

- **Response protection (REV-040).** After deployment, verify in the smoke step (§3) that no response contains a storage locator: document detail, profile notes containing pasted links, audit log list and CSV, report exports, error responses. The sanitiser does not change stored values, so backup, recovery (§5) and purge are unaffected.
- **Operator checklist.** The SEC-16 production steps — isolated bucket test, anonymous denial, inventory, ACL conversion, CDN invalidation, authorised retrieval, backup compatibility — are consolidated with stop conditions in `36` §3. They are **not** executed and need the separate authorisation of `24` §5.
- BD-02 (configuration values) and BD-09 (data correction) remain pending and are prerequisites of the conversion.

## 9. Phase 7A additions (RR-01)

- **Disaster-recovery restores keep objects private.** Before Phase 7A the DR restore upload wrote every object `public-read` (RR-01), which would have undone this runbook on any recovery. It now derives each ACL from the storage policy and verifies it after the write (`70`). A recovery or rollback never requires making a confidential object public; if a restore reports FAILED, re-run it.
- **Gate.** Every release-gate run checks the private-storage invariants on the compiled policy and the source (`backend/scripts/ci/private-storage-check.mjs`), plus the confidential-locator self-test (`72` §8, step 14).
- **Still not executed:** the production ACL conversion, CDN invalidation and bucket inspection of §3 / `36` §3. They are Phase 7B (read-only inspection) and 7C (staging rehearsal) items (`74`, `75`).

