# Phase 7B read-only assessment — sanitized summary

- Evidence class: **SYNTHETIC_LOCAL**
- Determination (proposal for the reviewer): **PHASE_7B_BLOCKED** — synthetic evidence never completes Phase 7B: it only demonstrates the toolkit
- Toolkit: tempworks-phase7b-readonly v1, revision `5157fbdd2c94adbadbf6e44b78ff23c9ee6862f1`
- Built: 2026-12-07T13:11:00.166Z
- Parts: db complete; provider complete; storage complete; operatorInput incomplete
- Totals: VERIFIED 19, FINDING 12, BLOCKED 3, NOT_APPLICABLE 0, DEFERRED_BY_AUTHORIZATION 1, NOT_EXECUTED 1

| # | Item | Status | Basis | Reason |
|---|---|---|---|---|
| 1 | Deployed application revision | VERIFIED | OBSERVED | production runs the original-import baseline revision (the expected pre-release state) |
| 2 | PostgreSQL version | VERIFIED | OBSERVED | major 16 within 13 – 18 |
| 3 | Actual schema catalog | VERIFIED | OBSERVED | catalog equals the original-import baseline |
| 4 | Migration history | VERIFIED | OBSERVED | H1 – H13 finished; no unknown or release entries |
| 5 | Failed / incomplete migrations | VERIFIED | OBSERVED | no unresolved failed migration |
| 6 | Migration checksums | VERIFIED | OBSERVED | every applied manifest migration has the approved checksum |
| 7 | Database role capabilities | FINDING | OBSERVED | 2 owner / application role(s) with elevated attributes (proposal: narrow; no role is changed in 7B) |
| 8 | BD-02 authentication configuration | FINDING | OBSERVED, MANUAL_ATTESTATION | C-02: FINDING (secret stored as a plain variable: FINANCE_PREVIEW_SECRET — name only, value not copied); C-04 – C-06 compare with the BD-02 decision (pending): VERIFIED only when the operator input marks the decided value as matched |
| 9 | BD-44 throttling / proxy topology | FINDING | MANUAL_ATTESTATION, OBSERVED | in-memory throttling with more than one instance: limits are per instance; behind a proxy without trust proxy: every client shares the ingress IP for throttling |
| 10 | Legacy tenantless accounts and agencies | FINDING | OBSERVED | tenantless accounts / agencies exist (BD-45 case-by-case; none is assigned automatically) |
| 11 | Current role grants and revocations | FINDING | OBSERVED | production grants differ from the pre-RBAC defaults |
| 12 | Required finance:bulk-create grants | VERIFIED | OBSERVED, MANUAL_ATTESTATION | current holders observed; the intended holders are recorded (no grant is made) |
| 13 | Historical global payroll locks | FINDING | OBSERVED | 1 legacy global lock(s): semantics decision pending |
| 14 | Historical tenant-stamp conflicts | VERIFIED | OBSERVED | no tenant-stamp conflict |
| 15 | Historical contract termination links | VERIFIED | OBSERVED | no anomaly; 0 candidate(s) for manual review (TW-006; never linked automatically) |
| 16 | Historical workflow notes | VERIFIED | OBSERVED | no author / attribution problem; 0 legacy stage note(s); backfill needs a separate authorization |
| 17 | Document-type reconciliation | FINDING | OBSERVED | 1 reference(s) that do not resolve to exactly one document type (F-1 reconciliation) |
| 18 | Pending legacy digest deferrals | VERIFIED | OBSERVED | a valid pending deferral exists: adopted once by the release (C3) |
| 19 | Confidential object classification | FINDING | OBSERVED | confidential / personal objects with a public-read ACL: confidential 1 (SEC-16 conversion needs its own authorization) |
| 20 | Provider bucket policy | VERIFIED | OBSERVED | no public bucket-level grant |
| 21 | CDN configuration | FINDING | OBSERVED, MANUAL_ATTESTATION | a CDN fronts the bucket: formerly public objects may stay cached until purged |
| 22 | Backup availability (metadata only) | VERIFIED (restore: DEFERRED_BY_AUTHORIZATION) | OBSERVED | metadata only; no backup was started, downloaded or restored |
| 23 | Real current role grants | VERIFIED | OBSERVED | current grants observed with per-role fingerprints; differences to the final matrix are expected and are applied only by approved change sets |
| 24 | Existing custom grants | FINDING | OBSERVED | custom grants / roles exist: each needs a keep / change decision (item 26); never removed automatically |
| 25 | Existing revocations | FINDING | OBSERVED | revoked defaults exist: never re-granted automatically |
| 26 | Unknown historical grant intent | BLOCKED | OBSERVED | business-owner intent for each unknown-origin entry not recorded |
| 27 | Membership and agency overrides | VERIFIED | OBSERVED | membership overrides empty; agency overrides inventoried |
| 28 | Tenantless accounts | FINDING | OBSERVED | = item 10; tenantless accounts / agencies exist (BD-45 case-by-case; none is assigned automatically) |
| 29 | Active administrators per tenant | VERIFIED | OBSERVED, PROJECTION | current semantics (deployed baseline rule): 0 active tenant(s) without an administrator, 2 with exactly one; projection at cutover: 2 without (expected for every tenant whose administrators lack tenants:manage-members until CS-T1); after CS-T1: 1 without (PROJECTION, not a verification) |
| 30 | Explicit finance:bulk-create grants | VERIFIED | OBSERVED, MANUAL_ATTESTATION | current holders observed; the intended holders are recorded (no grant is made) |
| 31 | Explicit attendance:lock grants | BLOCKED | OBSERVED | product-owner input (who must hold it after the upgrade) not recorded |
| 32 | Restore / membership-management grants | BLOCKED | OBSERVED | product-owner input (who must hold it after the upgrade) not recorded |
| 33 | Proposed production change sets | NOT_EXECUTED | NOT_OBSERVED | change-set proposals are review documents written from items 23 – 32 by the reviewer; permission-admin.mjs is never run against production |
| 34 | D-07 migration status | VERIFIED | OBSERVED | D-07 history absent, as expected before the upgrade |
| 35 | Actual production migration history | VERIFIED | OBSERVED | = items 4 – 6 against the 27-entry manifest |
| 36 | Authorization compatibility before / after cutover (restored copy) | DEFERRED_BY_AUTHORIZATION | NOT_OBSERVED | requires a restored copy, migrations on it and starting the application on it: excluded (doc 87 §2) |

## Manual input still required

- item 26: grantIntentDecisions.recorded + reference (operator-input.json): keep / change / no decision per entry of items 24 and 25
- item 31: explicitGrantPlan["attendance:lock"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["recycle-bin:restore"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["tenants:manage-members"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["company-profiles:read"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["company-profiles:create"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["company-profiles:update"].decided + holders (operator-input.json)
- item 32: explicitGrantPlan["company-profiles:delete"].decided + holders (operator-input.json)

Counts, catalog facts, permission names and pseudonymous identifiers only. Pseudonyms are keyed per assessment; the key and the map stay in the operator's raw area.
