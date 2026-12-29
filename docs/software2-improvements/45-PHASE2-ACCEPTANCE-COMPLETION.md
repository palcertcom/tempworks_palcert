# 45 — Phase 2 Acceptance Completion (Phase 3 Package B)

**Scope:** the four Phase 2 items that were IMPLEMENTED but not fully accepted at the Phase 2 review: TW-003 (BD-18, REV-052), TW-004 (BD-19), TW-007 (approved decision 1.1), TW-009 (REV-050, REV-051).
**Commits:** `5053158` (TW-007), `002afef` (TW-009), `431b3b2` (TW-003 / TW-004).
**Evidence types:**
- **Browser:** real Playwright runs against the production-mode fixture (`backend/test/browser/phase3-acceptance.mjs`), synthetic data only.
- **HTTP:** the security / functional suite.
- **Source:** a source-pattern check, stated as such. It is never counted as browser acceptance.

The final results of all runs are in `43`. Screenshots: `screenshots/phase3/`.

---

## 1. TW-003: document navigation context (BD-18, REV-052)

### 1.1 Architecture

The opaque-token design of Phase 2 is kept: context lives in `sessionStorage` under `tw.navctx.<token>`, and the URL carries only `?from=<24 hex>`. Phase 3 changed the following:

- **Bound context.** Each context records a one-way digest of the authenticated context that wrote it (user, tenant, session id). It is restored only while that digest matches the current context. When signed out, nothing is stored or restored.
- **History integration.** The origin page's history entry names its context, so browser Back, Forward and refresh restore search, filters, sort and page in the same way as the in-app Back link.
- **Origin-aware edit exits.** Cancel and Save on the edit page return to where the edit was opened from: the document page, or the list or profile with its view.
- **Safety.**
  - Internal-path validation is unchanged, so there is no open redirect.
  - No bearer token or file locator appears in a URL.

### 1.2 Criteria and evidence

| Criterion | Evidence | Type |
|---|---|---|
| Applicant / candidate / employee profile origin, active tab | `BR3-NAV-APPLICANT`, `BR3-NAV-CANDIDATE`, `BR3-NAV-EMPLOYEE` (refresh on the document page, then Back to the profile on the Documents tab) | Browser |
| Search, filters, pagination, sort; browser Back / Forward; refresh | `BR3-NAV-HISTORY` (archive-view filter, sort, page 2; Back, refresh, Forward) | Browser |
| Preview → edit → Cancel → origin | `BR3-NAV-PREVIEW-EDIT` | Browser |
| Cancel and Save return to the origin | `BR3-NAV-EDIT-DIRECT` | Browser |
| Entry points: dashboard, verification queue, contract history | `BR3-NAV-ENTRY` (every document link carries `?from=`; the dashboard widget round-trips) | Browser |
| Entry point: Employee Document Explorer | `BR3-ARCH-EXPLORER` (the document link carries `?from=`) | Browser |
| Entry point: attendance documents | `AttendanceSheet.tsx` builds the link with the same context suffix (`docNav.suffix`) | **Source only, not browser-verified** |
| UI tenant switch | `BR3-NAV-TENANT-UI` | Browser |
| Tenant switch in another tab | `BR3-NAV-TENANT-OTHER-TAB` | Browser |
| Session replacement | `BR3-NAV-SESSION-REPLACED` | Browser |
| Logout in another tab / login by another user | `BR3-NAV-LOGOUT-OTHER-TAB` | Browser |
| Session expiry (server-side end) | `BR3-NAV-EXPIRED` | Browser |
| Revoked membership | `BR3-NAV-REVOKED` | Browser |
| Binding logic | `selftest/navigation-context.selftest.mjs` (11/11) | Self-test |

**Status: VERIFIED.** The only remaining gap is the attendance entry point, which has source evidence only and is recorded in `43` as such.

## 2. TW-004: preview while editing metadata (BD-19)

| Criterion | Evidence |
|---|---|
| PDF / raster image preview | `BR3-PREV-PDF`, `BR3-PREV-IMAGE` (one blob iframe / img; form present; no file input) |
| Unsupported type | `BR3-PREV-UNSUPPORTED` ("Preview not available", no blob) |
| Missing file | `BR3-PREV-MISSING` (explicit error, no blob) |
| Unauthorized / cross-tenant file | `BR3-PREV-UNAUTHORIZED`, `BR3-PREV-CROSS-TENANT` (no form, no blob, no file request) |
| Save while the preview stays open | `BR3-PREV-SAVE` |
| Cancel returns to the origin | `BR3-NAV-PREVIEW-EDIT`, `BR3-NAV-EDIT-DIRECT` |
| Mobile collapse / expand | `BR3-PREV-MOBILE` (collapsed: no blob and no request; expanded: one blob; collapsed again: revoked) |
| Document change; blob revocation | `BR3-PREV-DOC-CHANGE` |
| Logout / session replacement while open | `BR3-PREV-LOGOUT`, `BR3-NAV-SESSION-REPLACED` |

How it works and its limits:

- Previews are keyed to the authenticated session. On login, logout, tenant switch or session replacement (in this or another tab), the blob is revoked.
- File retrieval stays the authorized endpoint; there are no public links.
- File replacement stays in Renew, and no schema change was made.

**Status: VERIFIED.**

## 3. TW-007: authorized dashboard aggregation (decision 1.1)

- **Server:** the new `GET /documents/counters` reuses:
  - the authorized tenant-set resolver
  - the per-tenant `documents:read` authority
  - the Documents & Compliance list predicate, including the BD-22 expiry rule, lifecycle exclusions and deleted owners
- **Scopes:** active, selected, or all authorized tenants. Every response names its scope.
- **Mixed dashboard endpoint:** document figures were removed from it for callers without document authority, so `reports:read` alone no longer yields them.
- **Vehicle documents** stay separate.

| Criterion | Evidence |
|---|---|
| Single-tenant user | `P3-DASH-SINGLE-01` |
| Multi-membership: active, selected, all | `P3-DASH-MULTI-01`, browser `BR3-DASH-AGG`, `BR3-DASH-SELECTED` |
| Different permissions per tenant | `P3-DASH-PERTENANT-01` |
| Authorized platform principal | `P3-DASH-PLATFORM-01` |
| Revoked membership | `P3-DASH-REVOKED-01` |
| Dashboard permission without document permission | `P3-DASH-NODOCS-01` |
| Counter link = list scope, exact totals | `P3-DASH-SCOPES-01`; browser: card number = list total in both browser checks |
| Scope labels; employee/workflow figures labelled with their own (active-tenant) scope | `BR3-DASH-AGG` (`otherLabel`) |

**Status: VERIFIED.**

## 4. TW-009: verification reversal (REV-050, REV-051)

- **REV-050 (workflow impact).** A reversal flags completed stages of the **same owner, inside the owner's tenant,** that required the document type. It covers:
  - candidate workflows (`CandidateWorkflowAssignment` → COMPLETED `CandidateStageProgress` → `WorkflowStage` required documents)
  - the converted candidate of an employee
  - employee workflows
  - legacy stage templates

  These are ignored: optional requirements, active stages, withdrawn assignments, other owners and other tenants. Nothing is rolled back (BD-24). The response carries only the flag and a count; the audit record lists the stages.
- **REV-051 (alerts).** There is one open review alert per document:
  - A repeated reversal updates that alert.
  - Severity is never lowered.
  - The alert is attributed to the owner's tenant.
  - The next decision resolves it.
- **Permission matrix** (`documents:revert-verification`):
  - System Admin
  - an explicitly granted non-admin role, and the same role after removal
  - `documents:update` only
  - a foreign tenant, a revoked member, archived and deleted documents

  The frontend visibility rule, evaluated on `/auth/me`, matches the server's decision. The general AND/OR permission policy is unchanged (BD-07 pending).

| Tests | `31-phase3-revert-verification` (7): `P3-REVERT-WF-CANDIDATE-01`, `-WF-UNRELATED-01`, `-WF-EMPLOYEE-01`, `-ALERT-01`, `-ALERT-02`, `-PERM-01`, `-PERM-02` |
|---|---|

**Status: VERIFIED** (HTTP). The reversal dialog itself was browser-tested in Phase 2 (`39`); Phase 3 did not change it.

## 5. Corrections made during Package B

- Test 27 `FN-NAV-01` (`2d4014b`) now follows the single exit of the document editor (`leave()`: back to the origin with its state, else the preview). The assertion was narrowed to the new code path, not weakened: Save still calls `documentsApi.update` before leaving, and Cancel still leaves without saving.
- `phase2-acceptance.mjs` `BR-NAV-01` starts from a fresh history entry, because reloading D&C now restores its view (TW-003).
