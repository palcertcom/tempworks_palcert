# 27 — Document Storage Final Corrections (Phase 1.2 Package A: REV-033 – REV-037, SEC-16)

| Field | Value |
|---|---|
| Scope | Package A of the Phase 1.2 authorization: independent-review findings REV-033 – REV-037 and the isolated object-storage verification of SEC-16 (A6 – A9). BD-46 / BD-47 are in `32`; BD-01 / 03 / 05 / 10 are in `31` |
| Commits | `9fb5f9a` (REV-033), `354997b` (REV-034, REV-036), `d0075c6` (A9 S3 verification); REV-035: Package B (`28` §7, §7.1) |
| Not done | No deployment, no production access, no production ACL change, no production object conversion, no migration, no backfill |
| Related | `23` (private storage model), `24` (inventory and conversion plan), `26` (deployment and recovery runbook), `30` (test results), `32` (images and responses) |

## 1. Summary

| Finding | Subject | Status | Production closure |
|---|---|---|---|
| REV-033 | Recovery never re-exposes confidential files | **CLOSED_IN_CODE** (runbook correction; documentation is the deliverable) | Applies to every future release; nothing deployed |
| REV-034 | Public application upload: capability, lifecycle, atomic limits, content check, cleanup | **CLOSED_IN_CODE** | Needs a deployment (not authorised) |
| REV-035 | Workflow and profile notes and their attachments | **CLOSED_IN_CODE** for tenant scope, action permission and lifecycle; privacy and author semantics stay pending (BD-30 / BD-32) | Needs a deployment |
| REV-036 | Bulk ZIP: authorisation and locator re-decided before each read | **CLOSED_IN_CODE**; the documented limits remain (§4) | Needs a deployment |
| REV-037 | Confidential File References (= BD-47 confidential response protection). See §2.5 (corrected in Phase 1.3, REV-044) | **CLOSED_IN_CODE** (Phase 1.2 `32` + Phase 1.3 REV-040 completion, `34` §3) | Needs a deployment; historical objects follow SEC-16 |
| SEC-16 | Private object storage | **PARTIALLY_REMEDIATED**: closed in code and verified against an isolated local S3 emulator; historical production objects not converted | Needs the separately authorised conversion of `24` §5, a deployment and an operational verification |

## 2. Corrections

### 2.1 REV-033: secure recovery (`9fb5f9a`)

- `26` §5 no longer offers `public-read` ACLs or a return to unauthenticated `/uploads` as a rollback.
- The safe options, in order:
  1. roll forward;
  2. a previously reviewed secure build — **none exists yet**;
  3. a coordinated backend/frontend recovery of the same reviewed build;
  4. maintenance mode.
- An operational release gate cannot be waived merely to accept known unauthorised cross-tenant data exposure (`26` §5).
- `24` §7 (recovery after a conversion) was corrected the same way.
- The removed `DOCUMENT_LIST_OVERRIDE_AUTHORITY` switch is no longer listed. No environment variable restores a role-name platform authority (BD-01).
- Correction record: `26` §7.

### 2.2 REV-034: public application upload (`354997b`)

- **Capability and lifecycle.** The scoped upload capability is validated, and only a LEAD in status NEW that is not deleted can upload. The document inherits the applicant's tenant exactly.
- **Content.** The real content is checked (magic bytes) before any storage write.
- **Limits.** The per-application document limit is enforced atomically: a transaction-scoped advisory lock, with lifecycle and count re-read under it. A public application gets exactly one photo (a conditional update; losers get 409).
- **Cleanup.** An object created by a request whose database write fails or loses is removed immediately. Historical objects are never deleted.
- **Tests.** `16-public-upload-concurrency`: parallel uploads, the photo race, content and lifecycle (`30`).

### 2.3 REV-035: notes and attachments (Package B)

- **Workflow stage notes:** `28` §7.
- **Profile notes and their attachments:** `28` §7.1. One rule now governs a note and its attachments, so the attachment rule is never weaker than the note rule:
  - **Capability.** Reading needs the owner module's `:read`. Writing (create, edit, delete, attachment upload and removal) needs its `:update`.
  - **Tenant scope.** The owner must be in the caller's selected tenant. This is the same owner check as document upload and note-attachment download.
  - **Lifecycle.** Writes are conditional on the note being live.
- Tests: `06` `PN-READONLY-NOTE-01` (converted probe) and `18-profile-notes-policy` (`30`).

### 2.4 REV-036: bulk ZIP (`354997b`)

- Authorisation and the stored locator are decided again **immediately before each document is read**. A document whose ownership or tenant changed while the archive was being built is left out.
- The existing limits are unchanged: document count, total bytes, per-file bytes and concurrent builds per instance.
- Tests: a documents-bulk component self-test with forced interleavings, plus the bulk tests of `02` / `13`.

### 2.5 REV-037: Confidential File References (corrected by REV-044)

> **Phase 1.3 correction (REV-044).** The original text of this section (kept below, struck through in meaning) stated that REV-037 was undefined. The Phase 1.3 independent review identified it: **REV-037 = Confidential File References**, i.e. the requirement that no API response returns a confidential storage locator. That requirement is **BD-47** (`32`). Its Phase 1.2 implementation is `32` §3; the remaining response shapes (nested data, free text, audit records, unknown hosts, exports, error payloads, validated logo fields) were completed in Phase 1.3 as REV-040 (`34` §3, tests `REV040-*`). Status: **CLOSED_IN_CODE**, consistent with REV-040. Production closure follows SEC-16 (historical objects, deployment). The mapping to A9 / SEC-16 below is withdrawn.

_Original Phase 1.2 text (superseded):_

The Phase 1.2 authorization asks Package A to "address independent review findings REV-033 through REV-037". It defines REV-033, REV-034, REV-035 and REV-036 through its requirements A6, A7, B7 and A8.
- **No requirement, review note or earlier document defines REV-037.** No finding of that number exists in this repository's documentation or in the review material delivered to this branch.
- It is reported as **not defined**, not as fixed.
- The nearest requirement is the remaining Package A item without its own REV number, **A9: SEC-16 isolated object-storage verification**. Its result is in §3.
- If the reviewer meant a different finding, it needs to be named. Nothing in this phase claims to close an undefined finding.

## 3. SEC-16: isolated S3-compatible verification (A9, `d0075c6`)

**Setup.** `backend/test/security/s3/s3-synthetic-verification.mjs --moto <moto_server>` runs the **compiled** `StorageService` against an S3-compatible emulator that the script itself starts:
- on 127.0.0.1, at a random port;
- with a generated bucket `secfix-synthetic-<random>`, dummy credentials and synthetic bytes;
- with no cloud endpoint accepted and no cloud credential read;
- and the emulator is stopped at the end.

The emulator is moto 5.0.28, installed in a scratch virtual environment as a **test tool only**. It is not a project dependency and nothing is added to `package.json`.

| A9 requirement | Check | Result |
|---|---|---|
| Confidential object written private | `S3-CONFIDENTIAL-PRIVATE-ACL` | PASS |
| Personal image written private (BD-46) | `S3-PERSONAL-IMAGE-PRIVATE-ACL` (employee photo and user avatar) | PASS |
| Public logos remain public | `S3-PUBLIC-ASSET-PUBLIC-READ` | PASS |
| Anonymous confidential request denied | `S3-ANONYMOUS-GET-REFUSED`: confidential 403 | PASS |
| Anonymous personal-image request denied | same check: personal image 403 | PASS |
| Positive control for the anonymous check | same check: public logo anonymous GET 200 (the emulator does serve public objects, so the 403s are meaningful) | PASS |
| Authorised retrieval | `S3-AUTHENTICATED-READ` (`readStoredFile` through the S3 API) | PASS |
| Response headers | `S3-CONFIDENTIAL-DISPOSITION` (`Content-Disposition: attachment` on the object); HTTP routes: `Cache-Control: private, no-store` asserted in `13` (`PRIVATE_NO_STORE`) and `15` | PASS |
| Delete | `S3-DELETE` | PASS |
| Cross-tenant retrieval denied | HTTP suite `13` (authorised file routes, cross-tenant matrix) and `15` (image routes). The suite server uses the **local** storage driver; the HTTP authorisation layer is the same for both drivers | PASS (local driver) — not repeated over the S3 emulator |
| Historical key compatibility | HTTP suite `13` (legacy `/uploads` locators refused, recognised keys served through the authorised routes) and the inventory tool (`24`) | PASS (local driver) — the emulator run used current key forms only |
| No confidential locator in client responses | `15` `BD47-NO-LOCATORS-01`, `17` `WF-NO-LOCATORS-01` | PASS |

Summary: **7 PASS, 0 FAIL, 0 NOT_VERIFIABLE, 0 BLOCKED.**

**What this does not prove.**
- It does not prove the ACL behaviour of the production provider. An emulator is not the provider.
- It does not prove that historical production objects are private. They are not converted.

SEC-16 therefore stays **open for production**. It closes only after:
1. the separately authorised conversion of historical confidential objects and personal images (`24` §5);
2. a deployment;
3. an operational verification on the real bucket.

None of these is authorised.

## 4. Residuals (documented, not fixed here)

| # | Residual | Why it stays | Owner / next step |
|---|---|---|---|
| R1 | **Historical production objects** may still be `public-read` (uploaded before Phase 1.1-C) | Converting them is an operational migration that needs separate authorisation (`24` §5). No production ACL was touched | Operational remediation; release blocker |
| R2 | **Agency override `documents:read`.** An agency override that explicitly grants `documents:read` exposes that agency's tenant documents to its users | It is a configured, explicit grant, not an implicit employee share (BD-10 is about implicit sharing) | Review of existing overrides before release; no code change without a decision |
| R3 | **Tenantless public applicants.** With the pilot off, the legacy public-apply flow creates applicants without a tenant. Their documents and photos are reachable only through platform authority until the tenant is known | Assigning a tenant to historical rows is BD-09 / BD-45 | Business decision |
| R4 | **Bulk ZIP is synchronous and in memory.** The concurrency limits are **per instance**, so N instances allow N × the limit | A streaming or queued archive engine is a redesign, not required for a verified release-blocking defect (A8) | Capacity planning; future phase |
| R5 | **Profile-note attachments accept any file type** (15 MB), as before | Restricting types would be new product semantics. Attachments are private, tenant-scoped and served only through the authorised route with `nosniff`, a sandboxing CSP and `no-store` | Product decision if wanted |
| R6 | **S3 verification on an emulator only** | No isolated provider bucket with disposable credentials was available to this phase | Operational verification on an isolated provider bucket before release |

## 5. Separation of concerns

| Category | Content |
|---|---|
| Code remediation | REV-034, REV-035, REV-036; BD-46 / BD-47 (`32`); private ACLs for new objects |
| Documentation correction | REV-033 (`26` §5 / §7, `24` §7) |
| Behavioural verification | Security suite (`30`); S3 emulator run (§3) |
| Operational remediation | Conversion of historical production objects (R1); operational bucket verification (R6). **Not authorised, not done** |
| Historical data migration | None. No backfill, no rewrite of rows or objects |
| Business decisions | BD-09, BD-45 (R3); BD-30 / BD-32 (note privacy) |
| Release blockers | SEC-16 production closure (R1, R6); see `04` and `PROGRESS.md` |
