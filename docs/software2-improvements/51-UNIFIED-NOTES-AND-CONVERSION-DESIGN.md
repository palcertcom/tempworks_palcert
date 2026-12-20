# 51 — Unified Notes and Lifecycle Conversion Design

| Field | Value |
|---|---|
| Decisions | BD-30, BD-32, BD-33, REV-054 (`53`) |
| Code | `backend/src/profile-notes/note-access.policy.ts`, `unified-notes.reader.ts`, `stage-note-carryover.ts`, `profile-notes.service.ts`; `backend/src/pipeline/pipeline.service.ts` (stage notes); `backend/src/applicants/applicants.service.ts` (conversion) |
| Migration | `saas_bd32_unified_profile_notes` (`52` §2.2) |
| Backfill | `backend/scripts/saas/notes/stage-notes-backfill.mjs` (local only) |
| UI | `src/app/components/workflow/CandidateNotesDialog.tsx` (View All), `components/profile-notes/ProfileNotesList.tsx`, `pages/pipelines/WorkflowBoardPage.tsx` |
| Tests | `42-phase4-unified-notes` (7), `43-phase4-conversion` (5); browser P4BR-07 – 15 |

## 1. One store

Before Phase 4 there were two disjoint stores:
- `profile_notes`: notes on the employee, applicant and candidate profiles;
- `candidate_stage_notes`: notes written on a workflow stage.

They had different privacy rules, and conversion moved neither (`02` TW-017, TW-018).

**`profile_notes` is now the single store (BD-32).**

| Note | Where it is written now | `sourceType` | Provenance kept |
|---|---|---|---|
| Profile note | `profile_notes` (unchanged) | `PROFILE` | — |
| New workflow stage note | `profile_notes` (since Phase 4) | `WORKFLOW_STAGE` | `workflowAssignmentId`, `workflowProgressId`, `workflowStageId`, `workflowStageName` |
| Historical stage note | stays in `candidate_stage_notes` until carried | `WORKFLOW_STAGE` once carried | the above plus `sourceStageNoteId` (the original id; UNIQUE) |

The additive columns are listed in `52` §2.2:
- `isPrivate`, `sourceType` and the four `workflow*` provenance columns;
- `sourceStageNoteId` and `originalOwnerType` / `originalOwnerId`;
- `deletedById`, plus `deletedAt` / `deletedById` on attachments.

Nothing is dropped. `candidate_stage_notes` is never modified by the migration or the backfill.

### 1.1 Carrying historical stage notes

A historical stage note is copied into `profile_notes` at most once. `sourceStageNoteId` is UNIQUE and the insert is `ON CONFLICT DO NOTHING`. The copy preserves:
- content, author, `createdAt` and `updatedAt`;
- the soft-delete mark and privacy;
- the tenant: assignment tenant, else the candidate's, else its agency's;
- the assignment, progress and stage ids and the stage name.

The owner is the candidate. If the candidate has already been converted, the owner is the employee, with the candidate kept as the original owner.

Three places use the same mapping:

| Where | When |
|---|---|
| `carryOverStageNotes(tx, { candidateId })` | Inside the conversion transaction (BD-33) |
| `carryOverStageNotes(tx, { assignmentId })` | Inside the transaction that removes a workflow assignment. The notes are carried **before** the assignment is removed. If a note cannot be carried, the removal is refused with 409 `WORKFLOW.ASSIGNMENT_HAS_UNMIGRATABLE_NOTES`, so no note is lost (`P4-NOTE-ASSIGNMENT-REMOVE-01`) |
| `stage-notes-backfill.mjs` | Operator script for all history. **Local synthetic databases only in Phase 4**; the production backfill is not authorized (`52` §4) |

**Notes without an author.** A profile note requires an author, and none is invented. A stage note whose author no longer exists stays in the legacy table, where the readers still show it. The backfill reports it as "not migratable".

### 1.2 No duplicates

Readers use a union view: `profile_notes`, plus legacy stage notes that **no** `profile_notes` row names in `sourceStageNoteId`. A carried note is therefore shown exactly once, before and after the backfill. Deleting a legacy stage note also soft-deletes any copy carried meanwhile.

## 2. One note policy

`note-access.policy.ts` is used by:
- every profile-note and attachment endpoint;
- the workflow stage-note endpoints;
- the board, stage details and View All;
- conversion.

A principal may act on a note only when **all** of these hold:

1. **Tenant scope.** The note's owner (employee, applicant or candidate) is reachable in the caller's selected tenant.
2. **Action permission.** The owner module's `:read` or `:update` permission, or the workflow capability on workflow endpoints.
3. **Note rule:**

| Action | Non-private note | Private note |
|---|---|---|
| Read | Anyone who passed 1 and 2 | The **author**, or a **System Admin of the note's owning tenant** |
| Edit, soft-delete, add or remove an attachment | The author, or a System Admin of the owning tenant | Same |

- **Administrators.** "Appropriately authorized administrators of the owning tenant" means an active **System Admin** role membership in that tenant, resolved server-side (`authorizedTenantRoles`).
- **What does not grant access:** platform authority, a role in another tenant, and the ability to read ordinary workflow data. None of them grants access to a private note (BD-30, BD-01, BD-03).
- **Tenantless notes.** A note without a tenant has no tenant administrator; only its author can act on it.
- **Hidden private notes.** A private note the caller may not read is answered as **not found**, so its existence is not revealed.
- **Wrong actor.** Editing or deleting someone else's note without admin authority returns 403 `NOTE.AUTHOR_OR_ADMIN_REQUIRED`.
- **Deletes are soft.** Notes and attachments get `deletedAt` and `deletedById`. No note or attachment row is physically deleted.

## 3. Board notes (BD-30)

One batched reader, `readCandidateNotes(db, scope, principal, limit)`, serves:
- the board: latest 3 per candidate;
- stage details;
- a candidate's assignments;
- `GET /workflows/candidate/:candidateId/notes`, which backs View All (no limit).

It builds one SQL query:
- **Scope and permissions come first.** The caller's candidate scope, the note-tenant check and the privacy rule are in the `WHERE` clause, **before** `row_number() … <= 3`. A private note the caller may not see never takes one of the three slots (`P4-NOTE-BOARD-LATEST3-01`).
- **Earlier stages are included.** Notes from every stage and assignment of the candidate are included, each labelled with its stage name.
- **Order.** Newest first, ties by id.
- **Profile notes.** These are included only for callers with `applicants:read`. Workflow-only users see stage notes only.
- **Totals.** The total count is computed under the same rules, so "View All (n)" never counts notes the caller cannot open.

**UI:**
- Each board row shows the latest three notes: author, date, stage and a private marker.
- **View All** opens a dialog with the full chronological list across stages (P4BR-07, P4BR-08).
- Notes can be added from the row.
- Strings are in six languages, and the dialog is right-to-left in Arabic (P4BR-19).

## 4. Lifecycle

### 4.1 Applicant → Candidate (BD-33)

Promotion keeps the same applicant row (`tier` changes). Notes are listed by lifecycle: an applicant's and a candidate's notes are read together (owner types `APPLICANT` and `CANDIDATE`). Promotion therefore loses nothing and changes no privacy (`P4-NOTE-LEAD-TO-CANDIDATE-01`, P4BR-12).

### 4.2 Applicant / Candidate → Employee (REV-054, BD-33)

`convertToEmployee` (single and bulk):

1. **Validation before any write.** Nationality and date of birth are required (`missingConversionFields`), along with the BD-27 emergency contact. A missing value returns 400:
   - `APPLICANT.CONVERT_MISSING_NATIONALITY`, localized: "Cannot convert candidate: required employee data is missing (nationality)…";
   - `APPLICANT.CONVERT_MISSING_DATE_OF_BIRTH`.
   
   Nothing is written and no employee number is consumed (`P4-CONVERT-DOB-01`, P4BR-14). No value is ever invented: the old placeholder date of birth `1990-01-01` is removed (flagged in `53` 1.2).
2. **One transaction** with the applicant row locked `FOR UPDATE`:
   - employee number;
   - employee row, including job category (BD-28) and emergency contact (BD-27);
   - access rows, documents, financial records;
   - **profile notes**: owner moves to the employee and the original owner is recorded (only notes of the applicant's own tenant or unstamped; a note stamped with another tenant is never moved);
   - **procurement rows**;
   - **stage-note carry-over**;
   - audit row (`notesReassigned`, `stageNotesCarried`, `stageNotesNotCarried`).
   
   The bulk agency override is applied inside the same transaction.
3. **After commit.** Notifications are sent only once the transaction has committed.

**What is preserved on the notes:**
- text, author, `createdAt`, `updatedAt`, privacy and tenant;
- `sourceType` and the stage provenance;
- attachments (same rows; they follow the note);
- soft-deleted notes, which move but stay deleted.

Privacy is unchanged: a private note stays visible only to its author and the tenant's System Admins (`P4-CONVERT-NOTES-01`: `PRIVACY_PRESERVED`; P4BR-15).

**Atomicity.** `P4-CONVERT-ROLLBACK-01` injects a database failure at the last statement of the transaction (the audit insert). Afterwards:
- there is no employee;
- the employee-number counter is unchanged;
- the candidate is unchanged;
- notes are unchanged and nothing was carried;
- the document was not moved.

A retry then converts the candidate, consuming exactly one number. Negative control NC-05 runs the conversion without the transaction, and this test fails (`49` §4).

**Concurrency.** Six parallel conversions of one candidate give exactly one employee and one number (`P4-CONVERT-CONCURRENT-01`).

## 5. Limits and open items

- **Revision history.** There is none in either store, so none is preserved or invented. `updatedAt` (last edit) is kept.
- **Categories, priorities, statuses.** `profile_notes` has none to preserve, and stage notes had none. No new categories were added.
- **Production.** The historical backfill and the BD-32 migration are **operationally pending** (`52`). Until the backfill runs, historical stage notes are read from the legacy table through the union view.
- **Out of scope.** Note reminders (TW-019, BD-34) and appointments (TW-020, BD-35) are not implemented, as instructed.
