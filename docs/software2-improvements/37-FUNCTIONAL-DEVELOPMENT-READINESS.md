# 37 — Functional Development Readiness (TW-001 … TW-026)

| Field | Value |
|---|---|
| Purpose | State, per requirement, what the security phases (1.0 – 1.3) changed, what functional work remains, which decisions and dependencies block it, and the acceptance criteria — so that Phase 2 can start from facts |
| Rule | **Security preparation is not functional completion.** A requirement is DONE only when its functional acceptance criteria pass. VERIFIED is the Phase 2 name for DONE. Before Phase 2 no TW item was DONE; after Phase 2 seven are VERIFIED (§3) |
| Related | `01` (backlog), `02` (traceability, Part B detail per TW), `05` (roadmap), `08` (decisions), `36` (release gate) |

Status values: **VERIFIED** (every approved acceptance criterion demonstrated), **IMPLEMENTED** (the change is in the code and tested, at least one approved criterion not yet demonstrated), **NOT_STARTED** (no functional work), **SECURITY_PREPARED** (the security part touching this requirement is closed in code; the functional change is not done), **PARTIAL** (part of the functional behaviour exists), **BLOCKED** (a pending decision prevents the design).

## 1. Readiness table

| TW | Title | Actual status | Security work done (phases) | Remaining functional change | Required BDs | Dependencies | Migration? (`02`) | Acceptance criteria (summary; full in `02` Part B) |
|---|---|---|---|---|---|---|---|---|
| TW-001 | Fix document search | **VERIFIED** (Phase 2, `38` §2) — was SECURITY_PREPARED | Document list / KPIs scoped by the policy and the authorized tenant set (1.1-B, 1.3 REV-038) | Server-side owner-name filter; KPI count must use the same predicate as the list; remove client-side page filtering | BD-15, BD-16 | TW-014 (shared name matching) | No | Searching an owner's full name returns all matching documents across pages; KPI equals list total |
| TW-002 | Candidate entity filter | **VERIFIED** (Phase 2, `38` §5) — was NOT_STARTED | Document scope as TW-001 | Filter value "Candidate" (`Applicant.tier=CANDIDATE`) in the documents filter; enum labels in 6 locales | BD-17 | TW-001 | No | Filter "Candidate" returns only candidate-owned documents; counts agree |
| TW-003 | Document navigation context | **VERIFIED** (Phase 3, `45` §1; the attendance entry point has source evidence only) — was IMPLEMENTED (Phase 2) | — | Return-to context (profile / list) for preview and edit | BD-18 | — | No | Opening a document from a profile returns to that profile |
| TW-004 | Document preview during editing | **VERIFIED** (Phase 3, `45` §2) — was IMPLEMENTED (Phase 2) | Authorised file streaming without locators (1.1-C, BD-47, REV-040) — the preview must use the streaming endpoint | Preview pane on the edit page | BD-19 | SEC-16 streaming endpoint (done) | No | Edit page shows the file via the authorised stream; no locator in the page |
| TW-005 | Required documents tracking | PARTIAL / BLOCKED (Phase 3: architecture and design documented only, `42` §7; BD-20 / BD-31 pending) | Required-doc computation reachable only inside the tenant (workflow policy, 1.2) | Unified required-documents resolver; red display everywhere; procurement concept | BD-20, BD-31 (uploaded vs verified), BD-48 (global document types) | TW-016 | Yes (procurement table) | One resolver drives every tab; missing documents shown consistently |
| TW-006 | Contract attachment integration | **IMPLEMENTED** (Phase 3, `42` §3.1; BD-21 approved): termination document is an independent record. The contract-history link is **BLOCKED** pending schema approval (`46` §6.2) — was SECURITY_PREPARED / PARTIAL | Contract ↔ document links validated and revalidated (SEC-18, 1.1-B/C) | Stop the termination upload overwriting the contract's document link; unify work-history attachments | BD-21 | — | Yes (additive link columns) | Termination upload keeps the original contract document; both visible |
| TW-007 | Expired document counter | **VERIFIED** (Phase 3, `45` §3; decision 1.1 approved) — was IMPLEMENTED (Phase 2) | Dashboard tenant-scoped; aggregation refused rather than mixed (1.3 REV-038 residual) | Exclude archived / renewed documents; one predicate for dashboard, widget and list; optional aggregated dashboard for multi-tenant users | BD-22, BD-05 (approved) | TW-008 | No | Dashboard count = list count with the same filter |
| TW-008 | Archived document management | **VERIFIED** for the approved scope (Phase 3, `42` §3.2; BD-23 approved): view and restore. Retention, legal hold and destruction stay pending — was SECURITY_PREPARED / PARTIAL | Permanent delete only for soft-deleted documents; restore / purge race safe (SEC-24 partial) | Archive UI for candidates / applicants; storage purge; retention model | BD-23, BD-09 family (retention) | SEC-24 residue | Only if retention is modelled | Archive / unarchive on every profile type; purge removes the object |
| TW-009 | Document approval improvements | **VERIFIED** (Phase 2, `38` §4) — was SECURITY_PREPARED | Uncontrolled revert closed (protected fields; 1.1-B) | Verify response with owner fields; controlled revert with permission | BD-24 | — | No (permission seed) | After verify the row keeps its owner; revert needs the new permission |
| TW-010 | Default employee filters | **VERIFIED** (Phase 2, `38` §3) — was SECURITY_PREPARED | Server-derived authorized tenant set; selection narrows (BD-05, 1.2 + 1.3 REV-038) | Default status filter; default tenant selection UX | BD-25 | — | No | Default view = agreed status and tenant default; KPIs agree |
| TW-011 | Employee status filter | **VERIFIED** (Phase 2, `38` §3) — was NOT_STARTED | Employee list scoped (SEC-04) | Status list aligned with the Prisma enum; validated query | BD-26 | — | No | Every enum status filterable; invalid status 400 |
| TW-012 | Emergency contact | **VERIFIED** (Phase 2, `38` §3) — was NOT_STARTED | — | Make optional / required per BD-27; review step rendering | BD-27 | — | No | Wizard and review behave as decided |
| TW-013 | Job categories | **VERIFIED** for the approved scope (Phase 3, `42` §4; BD-28 approved): filter with No Category, copy on conversion. Tenant-scoped categories, backfill and BD-48 stay pending — was NOT_STARTED / BLOCKED | Global job types protected from mass assignment (SEC-21, 1.3) | Employee category filter; copy category on conversion | BD-28, BD-48 | — | No (optional backfill) | Filter by category on employees; conversion keeps it |
| TW-014 | Full-name search | **VERIFIED** (Phase 2, `38` §2) — was SECURITY_PREPARED | Search can no longer widen scope (SEC-04, 1.2) | Multi-token name matching, whitespace normalisation on employees, applicants, candidates | BD-29, BD-16 | TW-001 | No | "First Last" finds the person on all three lists |
| TW-015 | Workflow main page notes | SECURITY_PREPARED | Stage notes tenant-scoped; deleted notes hidden (1.2) | Render notes on the board; remove dead modals or wire them; private-note semantics | BD-30 | TW-017 | No | Board shows the agreed notes; private notes per BD-30 |
| TW-016 | Workflow stage transition | SECURITY_PREPARED / BLOCKED | One transition gate (SEC-33), tenant-member approvals (SEC-34), atomic approvals (REV-042); conditions inventoried (`33` §5) | Required-document enforcement, stage order, "no approvers" rule, who may complete; UI advance flow | **BD-31** | TW-005 | No | Each BD-31 rule enforced on advance and PATCH; refusal messages localized |
| TW-017 | Centralized profile notes | SECURITY_PREPARED | Notes policy (SEC-19, REV-035) | One notes view across profile and workflow notes | BD-32 | TW-018 | Yes for the single-store option | Notes from both stores shown on the profile |
| TW-018 | Notes preservation | NOT_STARTED | Notes scoped by owner tenant | Re-link notes on applicant → employee conversion | BD-33 | TW-017 | Optional (revision history) | Converted employee shows the applicant's notes |
| TW-019 | Note reminders | NOT_STARTED | Notification audience model ready (SEC-06, 1.3) — reminders must use it | Reminder model, endpoint, cron | BD-34 | Notification audience (done) | **Yes** (new table; separate approval) | Reminder fires once to the note's authorised audience |
| TW-020 | Candidate appointments | NOT_STARTED | — | Appointment types (global vs tenant, as BD-06) and appointments | BD-35, BD-06 | — | **Yes** (2 tables + seed) | Create / list appointments per candidate in the tenant |
| TW-021 | Weekend notification restrictions | NOT_STARTED | Notification audience model (SEC-06) | Quiet hours / weekend deferral | BD-36 | — | Yes if deferral (`notBefore`) | No notification delivered in the restricted window; deferred delivery happens |
| TW-022 | Expiry notification periods | NOT_STARTED / BLOCKED | Global rules protected from mass assignment (SEC-21) | Configurable tiers (global or per tenant) | BD-37, BD-48 | — | No (global) / Yes (per tenant) | Tiers follow configuration; one notification per tier |
| TW-023 | Document-level notification controls | NOT_STARTED | Notification dedup / audience reworked (SEC-06) — the dedup key bug AD-1 remains | Fix dedup key; per-document mute | BD-38 | — | Yes (2 nullable columns) | Muted document sends nothing; dedup works per document |
| TW-024 | Workflow tenant scope | **SECURITY work CLOSED_IN_CODE** (functional parts open) | L1–L11 and BD-01 part of L12 (1.2); aggregation and platform actions (1.3) | Global template semantics; platform tenant filter for templates | BD-06, BD-09 (NULL-stamped assignments) | — | No | As `29`; global template behaviour per BD-06 |
| TW-025 | Document tenant scope | **SECURITY work largely CLOSED_IN_CODE** | D1–D25 (1.1-B), storage (1.1-C), BD-01/03/05/10/46/47 (1.2), REV-038/040 (1.3) | Data correction of drifted / NULL-stamped documents; SEC-16 production conversion | BD-09, BD-02 | SEC-16 checklist (`36` §3) | Data backfill (dry run first) | Dry run reviewed; production objects private; no cross-tenant document in any view |
| TW-026 | Bulk non-attendance transactions | SECURITY_PREPARED / BLOCKED | Attendance tenant gate, strict dates, all-or-nothing bulk validation (SEC-10/22, 1.3) | Bulk finance transactions; fix or remove `POST /attendance/bulk`; lock unique-key fix | BD-39, BD-40, BD-41, **BD-42** | Finance isolation tests (SEC-03 residue) | Yes (lock unique-key fix) | Bulk run creates one row per employee/date in one tenant; refused as a whole when any row is invalid |

Summary (26) after Phase 2: **7 VERIFIED** (TW-001, 002, 009, 010, 011, 012, 014); **3 IMPLEMENTED** with acceptance criteria still open (TW-003, TW-004 browser checks; TW-007 dashboard aggregate counter, BLOCKED by a product decision); 2 with their security part closed in code but functional or data work open (TW-024, TW-025); 6 SECURITY_PREPARED, some also PARTIAL or BLOCKED (TW-006, 008, 015, 016, 017, 026); 1 PARTIAL / BLOCKED (TW-005); 7 NOT_STARTED (TW-013, 018, 019, 020, 021, 022, 023). Items blocked by a pending decision: TW-005, TW-013, TW-016, TW-022, TW-026 (and TW-024 / TW-025 for their remaining parts, TW-007 for the dashboard aggregate).

Before Phase 2 the summary was: 0 DONE; 2 security closed (TW-024, TW-025); 11 SECURITY_PREPARED (TW-001, 006, 007, 008, 009, 010, 014, 015, 016, 017, 026); 1 PARTIAL / BLOCKED (TW-005); 12 NOT_STARTED (TW-002, 003, 004, 011, 012, 013, 018, 019, 020, 021, 022, 023).

## 2. Recommended order (Phase 2 proposal input)

1. **Quick, decision-light fixes** (bugs with approved or simple decisions, no migration): TW-001 + TW-014 (shared search), TW-011, TW-007, TW-009, TW-010, TW-012, TW-002, TW-003, TW-004.
2. **Workflow and notes** once BD-30 / BD-31 / BD-32 / BD-33 are decided: TW-016 → TW-005 → TW-015 → TW-017 → TW-018.
3. **Notifications** (BD-36 / BD-37 / BD-38 / BD-48): TW-023 (dedup bug first) → TW-022 → TW-021.
4. **Records and archive**: TW-006, TW-008, TW-013.
5. **New modules needing migrations** (separate approval): TW-019, TW-020, TW-026.
6. **Production readiness of TW-024 / TW-025**: BD-09 dry run, SEC-16 checklist, BD-02 — operations, not development.

Prerequisites for any Phase 2 work: the release blockers of `36` §2 are tracked separately; Phase 2 does not need them resolved to develop on the branch, but none of its output can be released before them.

## 3. Phase 2 update (`38` – `41`)

Phase 2 implemented the ten authorized requirements (TW-001, 002, 003, 004, 007, 009, 010, 011, 012, 014) under the eleven approved decisions (`41`). Seven are VERIFIED. TW-003 and TW-004 are IMPLEMENTED: the remaining criteria are browser checks (`38` §6, `39`). TW-007 is IMPLEMENTED: the dashboard-level aggregate counter for multi-tenant users needs a product decision on a mixed-scope dashboard (`08`, Phase 2 status). No other requirement changed status. A new release-blocking security finding, SEC-35 (attendance payroll locks not tenant-scoped), was recorded (`40` §8, `36`); it touches TW-026 and needs BD-41.

Recommended next order (input for a Phase 3 proposal; not authorized):

1. **SEC-35 mitigation without a migration**: refuse a foreign `employeeId` on lock creation and hide `lockedBy` across tenants; the full fix waits for BD-41 and the B4 index migration.
2. **Close the open Phase 2 criteria**: the remaining TW-003 / TW-004 browser checks; the TW-007 dashboard aggregation decision and its implementation.
3. **Workflow and notes** once BD-30 – BD-33 are decided: TW-016 → TW-005 → TW-015 → TW-017 → TW-018.
4. **Notifications** (BD-36 / BD-37 / BD-38 / BD-48), with the digest cron predicate aligned to the BD-22 expiry rule: TW-023 → TW-022 → TW-021.
5. **Records and archive**: TW-006, TW-008, TW-013.
6. **Release-gate operations** (BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48, SEC-16, provider-bucket verification, final operational validation): operations, not development.

## 4. Phase 3 update (`42` – `47`)

Phase 3 implemented the five approved decisions (`46`): decision 1.1 (TW-007 aggregation), BD-21 (TW-006), BD-23 (TW-008), BD-28 (TW-013) and BD-41-A (SEC-35). It also completed the open Phase 2 acceptance criteria (`45`), fixed REV-053 (digest), recorded REV-054 (conversion) and documented TW-005.

Summary (26) after Phase 3:
- **12 VERIFIED:** TW-001, 002, 003, 004, 007, 008, 009, 010, 011, 012, 013, 014. TW-008 and TW-013 are verified for their approved scope only.
- **1 IMPLEMENTED with a blocked part:** TW-006 (the contract-history link needs a schema approval).
- **1 PARTIAL / BLOCKED:** TW-005 (documentation only; BD-20 / BD-31).
- **2 with security work closed:** TW-024, TW-025.
- **The rest are unchanged.**

Recommended next order (input for a later proposal; not authorized):

1. **REV-054**: decide the missing-nationality behaviour and implement the proposed atomic conversion (`42` §6.2).
2. **TW-006**: approve the additive `terminationDocumentId` column (`46` §6.2).
3. **Workflow and notes** once BD-20 and BD-30 – BD-33 are decided: TW-016 → TW-005 → TW-015 → TW-017 → TW-018.
4. **Notifications** (BD-36 / BD-37 / BD-38 / BD-48): TW-023 → TW-022 → TW-021.
5. **New modules needing migrations** (separate approval): TW-019, TW-020, TW-026.
6. **Release-gate operations:** BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48, the SEC-16 historical migration, provider-bucket verification, the SEC-35 operational migration and production verification, and final operational validation. These are operations, not development.

## 5. Phase 4 update (`48` – `53`)

Phase 4 implemented the ten approved decisions (`53`):
- TW-006-SCHEMA, REV-054, BD-41-B;
- BD-06, BD-20, BD-30, BD-31, BD-32, BD-33;
- TW-005-SCHEMA.

Items 1–3 of the Phase 3 recommendation are done.

Summary (26) after Phase 4:
- **18 VERIFIED:** TW-001 – TW-018. Some are verified for their approved scope or with local-only migration validation:
  - TW-005, TW-006 and TW-017 need their production migrations (and, for TW-017, the historical backfill);
  - TW-016 covers forward transitions only;
  - TW-008 and TW-013 cover their approved scope only.
- **2 with security work closed and operational blockers:** TW-024 and TW-025.
- **6 not started or blocked:** TW-019, TW-020, TW-021, TW-022, TW-023 and TW-026. Their decisions are pending, and Phase 4 explicitly excluded them.

**Recommended Phase 5 scope** (input for a proposal; not authorized):

1. **REV-059 (notifications).**
   - Remove the 5,000-document scan limit of the digest (paginate).
   - Add per-event e-mail preferences.
   - Re-check recipient authorization immediately before delivery.
   - Deduplicate.
   - Define scheduled behaviour.
   
   Then TW-023 → TW-022 → TW-021 once BD-36 / BD-37 / BD-38 / BD-48 are decided.
2. **Decisions surfaced in Phase 4** (`08` Phase 4 status):
   - confirm the date-of-birth refusal at conversion;
   - procurement transition rules and notifications;
   - required-document lists by type id;
   - the board Advance dialog (remove or wire);
   - backward transitions and reopening (BD-31 remainder).
3. **New modules needing migrations** (separate approval): TW-019 (note reminders, BD-34), TW-020 (appointments, BD-35) and TW-026 (bulk finance; BD-39 – BD-42 and the BD-41 remainder).
4. **Release-gate operations** (operations, not development; each needs its own authorization):
   - BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48;
   - the SEC-16 historical migration and provider-bucket verification;
   - the production preflights and migrations for SEC-35, TW-006, BD-32 and TW-005;
   - the BD-32 backfill;
   - final operational validation.
5. **Repository health:** the fresh migration chain fails at `profile_notes` (MIG-01). Repairing it needs its own approval, because it touches migration history.

## 6. Phase 5 update (`54` – `59`)

Phase 5 implemented the eight decisions approved on 2026-12-05 (`58`: BD-36, BD-37, BD-38, BD-48, P5-NOTIFICATION-SCHEMA, P4-DOB, P4-DOCUMENT-TYPE-ID, P4-ADVANCE-DIALOG) and the Phase 4 review corrections REV-059 – REV-065.

| TW | Status after Phase 5 | Evidence | What remains |
|---|---|---|---|
| TW-021 Weekend notification restrictions | **VERIFIED** (approved scope; migration local only) | Event classes; deferrable e-mail enqueued on a Bratislava weekend is held to Monday 08:00 and re-checked at delivery; in-app immediate; security / transactional never deferred; weekend digest deferred once (`56` §2–§3). `P5-OUTBOX-WEEKEND-01`, `P5-DIGEST-WEEKEND-01`, `P5-INAPP-NOT-DEFERRED-01`, `P5-POLICY-*`; NC-09 | TW-021 production migration (not authorized). Public holidays not in scope (BD-36). The UI is not evidence of scheduling; the evidence is the outbox tests |
| TW-022 Expiry notification periods | **VERIFIED** (approved scope; migration local only) | Global and per-type lists, 1–6 values 1..365, precedence type → global → built-in, closest reached interval only, one reminder per document / lifecycle / interval / recipient (`56` §4, §6). `P5-EXPIRY-*`, `P5-DEDUP-CONCURRENT-01`; P5BR-09 – 12; NC-08 | TW-022 production migration. Tenant-scoped intervals not approved |
| TW-023 Document-level notification controls | **VERIFIED** (approved scope; migration local only) | Mute with a mandatory audited reason; nothing hidden from counters or compliance; renewal clears; archived documents excluded and their open alerts resolved with history kept (`56` §5). The dedup key defect AD-1 is fixed by the ledger. `P5-MUTE-*`, `P5-ARCHIVE-ALERTS-01`; P5BR-01 – 05, 14; NC-13 | TW-023 production migration |

Other requirements:
- **TW-005, TW-015, TW-016, TW-017, TW-018** keep VERIFIED. Phase 5 Package A made them stricter (REV-060 – REV-063): conversion decided under lock, one note ownership policy, required documents fail closed and are referenced by type id.
- **TW-013**: BD-48 makes job categories platform-managed. The approved TW-013 scope is unchanged.

Summary (26) after Phase 5:
- **21 VERIFIED:** TW-001 – TW-018 and TW-021 – TW-023. Several are verified for their approved scope only, or with local-only migration validation (TW-005, TW-006, TW-017, TW-021, TW-022, TW-023).
- **2 with security work closed and operational blockers:** TW-024 and TW-025.
- **3 not started or blocked:** TW-019 (BD-34), TW-020 (BD-35) and TW-026 (BD-39 – BD-42).

VERIFIED means the approved acceptance criteria were demonstrated locally. It does **not** mean production ready: the production migrations, the release gates (`36` §10) and final operational validation remain.

## 7. Phase 6 update (`60` – `67`)

Phase 6 implemented the eleven decisions approved on 2026-12-05 (`66`: BD-34, BD-35, BD-39, BD-40, BD-41-C, BD-42, P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA, P6-LOCALIZED-ERRORS, P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA) and the Phase 5 review corrections REV-066 – REV-071, R-3, R-4 and F-1.

| TW | Status after Phase 6 | Evidence | What remains |
|---|---|---|---|
| TW-019 Note reminders | **VERIFIED** (approved scope; migration local only) | `63` Part C; test 50 (13); NC-23; P6BR-01 – 04, 09, 15, 17 | Production migration. Recurring reminders not approved |
| TW-020 Appointments | **VERIFIED** (approved scope; migration local only) | `63` Part D; test 51 (13); NC-24; P6BR-05 – 09, 17 | Production migration. External calendar not approved |
| TW-026 Bulk non-attendance transactions | **VERIFIED** (approved scope; migration local only) | `64`; tests 52 (14), 08 (3); NC-25 – NC-29; P6BR-10 – 14, 17 | Production migration; permission synchronization and role assignment; historical global locks (rest of BD-41); CSV import not approved |

Strengthened, not counted again: TW-005 (id references, test 49, NC-22, P6BR-16), TW-016 (stage-template gates use the same references), TW-018 (reminders and appointments move inside the conversion transaction), TW-021 – TW-023 (REV-066 – REV-070, R-3, R-4; test 48).

Summary (26) after Phase 6:
- **24 VERIFIED:** TW-001 – TW-023 and TW-026. Several are verified for their approved scope only, or with local-only migration validation (TW-005, TW-006, TW-017, TW-019 – TW-023, TW-026).
- **2 OPERATIONALLY_PENDING:** TW-024 and TW-025 (security closed in code; release gates `36` §11 not yet demonstrated).

VERIFIED means the approved acceptance criteria were demonstrated locally. It does **not** mean production ready. Phase 7 (`67`) is a proposal only and needs independent review and explicit product-owner authorization.

## 8. Phase 7A update (`68` – `77`)

Phase 7A added no functional feature. It closed engineering release blockers and changed behaviour only where an approval required it:
- BD-07: role and permission are both required. System Admin no longer bypasses permissions.
- BD-45: users without a tenant are refused.
- BD-08: notifications that carry company data go to permitted members only.
- 1.7: `finance:bulk-create` must be granted explicitly to every actor.
- 1.8: the bulk finance types are scoped as approved.

The full matrix is `73`.

| Result (26 TW) | Count |
|---|---|
| VERIFIED_LOCALLY for the approved scope | 26 (12 of them with out-of-scope parts named in `73`) |
| BLOCKED parts (pending decisions) | TW-008 retention / destruction; TW-016 reopen |
| OPERATIONALLY_PENDING | 26: no requirement is production ready until the operational gates of `76` §3 pass |

**Functional regression (pending decision D-02).** With the default role grants, BD-07 refuses some self-service routes for five roles: the `/users/me` profile, preferences and photo. The refusal fails closed. The product owner decides which grants to add (`71` §2.1, `08`). Nothing is granted automatically. The completion review classified all 252 affected pairs and proposed a final matrix and an own-account policy S-1 (`78`). The gaps also affect daily functions beyond self-service: recruiters on the pipeline board, HR attendance and pipelines, and Finance payroll locks. These functional regressions are unresolved, so Phase 7A is ENGINEERING_NOT_READY (`76` §1).

Nothing here is PRODUCTION_READY. Phase 7B (`74`) and Phase 7C (`75`) are proposals that need separate authorization.

## 9. Phase 7A-RBAC update (`80` – `86`)

Phase 7A-RBAC added no TW feature. It resolved the functional regression of §8 by implementing the approved final default matrix (D-02, R-01 – R-11) and the own-account policy S-1 (`81`, `83`). It made permission changes on existing installations safe (D-07, `82`), and made membership administration and user creation atomic (D-01, D-03, `83`).

| Item of §8 | State after Phase 7A-RBAC |
|---|---|
| Self-service profile, preferences and photo for five roles | **Resolved.** `OwnAccount` serves every standard role (`P7AR-S1-*`; browser P7ARBR-01/02 as Read Only). |
| Recruiters on the pipeline board | **Resolved.** Recruiter holds `workflow:create/update/delete`, scoped to the assignment, transition, note and approval routes (D2). |
| HR attendance and pipelines | **Resolved.** HR records attendance and works the pipeline. Recruiter attendance is read-only (R-07). |
| Finance payroll locks | **Changed by decision R-02.** Locking needs the explicit-only `attendance:lock`, which no role holds by default. Fails closed until granted; proven by `P7AR-E1-EXPLICIT-*` and P7ARBR-05/06. |
| The other 252 gap pairs | Reconciled. 1 pair remains PENDING_BLOCKED (`81` §8). |

Functional status of the 26 TW requirements:
- unchanged in scope (`73` §4);
- accepted on the **genuine default grants** (Profile B, `84`) as well as on the explicit-grant fixture;
- all still OPERATIONALLY_PENDING.

**Existing installations.** An upgrade changes no grant. Functions that need a new permission stay closed until an approved change set grants it (`74` §1A). Phase 7A-RBAC outcome: **ENGINEERING_READY_FOR_PHASE_7B** (`86`). Nothing here is PRODUCTION_READY.

## 10. PD-REV082-01 and Phase 7B update (2026-12-07; `87` – `94`)

No TW feature changed. One administration behaviour changed:
- Removing `tenants:manage-members` from a role, or revoking it by change set, is **refused** when it would leave an active company without its last authorized administrator (`88`). Administrators see a 409 with a localized message; nothing is applied.
- A safe revocation (every company keeps another administrator) is applied as before and is not restored by any report or seed.
- Companies that already have no administrator are reported, not repaired. Their recovery is a pending decision.

**Existing installations.** After an upgrade, every company is in that "no administrator" state until the D-01 change set (CS-T1, addition-only) grants System Admin `tenants:manage-members` (`91` §3). Membership administration fails closed until then.

Phase 7B (read-only) was blocked by access (`89`), so the functional status of the 26 TW requirements is unchanged: VERIFIED_LOCALLY for the approved scope, all **OPERATIONALLY_PENDING**.
