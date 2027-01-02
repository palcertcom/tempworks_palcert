# 122 — AO-1 operations fixes (from the operations status table)

Scope: the operations that the operations status table (31 December 2026)
marked "does not work" or "works incorrectly" in the AO-1 (production) build.
No schema change, no migration, no data change. Every fix stays inside the
additive-only policy (101): new code paths only, no new table or column.

## Fixed

| ID | Operation | Cause | Fix | Test (AO-1 suite) |
|----|-----------|-------|-----|-------------------|
| FX1 | Workflow board, stage details, candidate assignments, candidate notes (500) | `readCandidateNotes` selected `profile_notes."isPrivate"`, which the production schema does not have; private notes live in `private_profile_notes` | On the AO projection the reader takes public notes from `profile_notes` and private notes from `private_profile_notes` with the same visibility rule (author, or tenant note administrator for `AUTHOR_AND_TENANT_ADMINS`); stage notes already carried into a private note are not listed twice | `workflow-notes-http.mjs` W1-W8 |
| FX2 | `GET /users/:id/activation-link` (500) | The legacy service stores a token through the read-only reader | `ActivationLinkIssuer` (optional) → `AoActivationLink`: the recovery command `link` under the same locks, tenant and status checks as a resend, through the writer; recorded as `ACTIVATION_LINK_ISSUED` | `activation-link-http.mjs` L1-L6 |
| FX4 | Attendance list and single-employee view | No session-tenant filter when the tenant pilot is off; members did not see their own agency's employees (the employee list does) | Session tenant predicate (as the Excel export and every attendance write), platform principals unchanged; own agency OR granted, as `EmployeesService`. A call without a caller (internal only: the phase 2.47 legacy harnesses; HTTP always has one) keeps main's behaviour. The reviewed write-site lines are unchanged | `attendance-scope-http.mjs` T1-T4; legacy harnesses 22/22 |
| FX6 | Eight frontend wrappers to routes that do not exist | Dead code | Removed (no caller in the UI) | frontend type check |
| FX7 | `GET /backup/:id/download` left no audit record | The audit insert failed on the read-only reader and was swallowed | `BackupDownloadAudit` (optional) → `BackupCompletion.record`: the record is written by the writer for a current SUPER operator before the file is served; a failure refuses the download | `backup-http.mjs` (download section) |

## Fixed after the UI test (1 January 2027)

The UI test of the AO-1 build in Chromium on synthetic data found these.

| ID | Operation | Cause | Fix | Test (AO-1 suite) |
|----|-----------|-------|-----|-------------------|
| F-1 | `GET /employees/:id/workflow`, `/training`, `/performance`, `/financial-profile`, `/agency-access`; `GET /applicants/:id/financial`, `/agency-history` | The handlers read the record without the caller: no agency check and no session-tenant check (the detail `GET /employees/:id` has both). HR of tenant B read a tenant A employee's stages, performance, banking profile and access grants (200), and another agency of the same tenant read them without a grant | Every per-employee read goes through the detail's check (`EmployeesController.readable`: own agency or a view grant, then the session tenant; another tenant answers 404 as the detail). The agency-access list stays with the employee's own agency, as the grant writes. The two applicant reads first run the applicant detail's check | `employee-read-scope-http.mjs` R1-R6 |
| F-2 | Add User (`POST /users` from the screen) | The screen always sent `sendActivationEmail`, which is not in `CreateUserDto`. The AO-1 application validates with `forbidNonWhitelisted` → 400 for every Add User. Neither server ever read the flag: both decide from the password (none → PENDING and an activation e-mail; a password → that password, no e-mail) | The screen's body is built by `create-user-payload.ts` with DTO fields only; the checkbox only decides whether the password is sent. Server validation unchanged (still strict). A SUPER user sends `tenantId` only when it differs from the session tenant, and the server then refuses it instead of creating the account in the session tenant | `add-user-http.mjs` U1-U5 (posts the body the screen's own module builds) |
| F-3 | Add Agency / Edit Agency with the optional website left empty | The form sends `website: ""` and `@IsOptional @IsUrl` refuses the empty string (400 "website must be a URL address"), so the optional field was required in practice | `CreateAgencyDto` (and so `UpdateAgencyDto`) turns a blank website into `null` before validation: no website, and on update the website is cleared. Any other value is still validated as a URL. No schema change (`agencies.website` is already nullable) | `ui-findings-http.mjs` U1-U3 |
| F-4 | Changing the agency of an applicant or candidate (Edit Applicant, Edit Candidate) | The forms put the new agency in the ordinary update, which AO-1 refuses ("Use agency reassignment"); the dedicated route `PATCH /applicants/:id/agency` (`reassignAgency`, which records the agency history) had no caller | `save-applicant.ts`: the other fields are saved first without the agency, then the agency goes through the dedicated route, so a refused save changes nothing. In AO-1 the agency field is locked for anyone the server would refuse (no platform access), and an agency, once set, can be changed but not removed. Server rules unchanged | `ui-findings-http.mjs` U4-U7b |
| F-5 | Finance buttons on the employee, candidate, applicant and agency profiles | Add / edit / delete / attachments followed the profile's entity permission (`employees:update`, `applicants:update`) or the role alone (agency profile), not the finance permission the server checks. The Finance role (with `finance:create`) saw no Add Transaction; an HR Manager without it saw the button and got 403 | `finance-access.ts`: each button needs the route's role list (the server's `FINANCE_WRITE_ROLES` / `FINANCE_STATUS_ROLES`) and its own permission (`finance:create`, `:update`, `:delete`, `:status`), as the server does | `ui-findings-http.mjs` U8-U10 (screen lists = server lists; the permission matrix; the server's 403 without `finance:create`) |
| F-6 | Employees menu for Agency User / Agency Manager | The role catalogue gives them `employees:read`, so the menu showed the list, but `GET /employees` did not list the agency roles (403) and the page stayed empty | **Decision of 1 January 2027: the agency roles may list their employees.** `GET /employees`, `/employees/kpis`, `/employees/:id` and `/employees/:id/photo` now list Agency Manager and Agency User (`AGENCY_READ_ROLES`). The scope is the existing partner-agency rule: own agency plus `canView` grants, inside the session tenant. An agency role is always scoped this way, even from the root agency or with platform access, and with no agency it sees nothing (fail closed). Read only: the exports, the per-employee side views (documents, workflow, compliance, certifications, training, contracts, notes) and every write keep their role lists without the agency roles. The screens follow: the menu shows Employees again; the list hides Edit / Delete / Export; the profile shows the Overview and Application tabs only and does not call the side views. No permission grant, no schema or data change: the role catalogue already gives both roles `employees:read` | `ui-findings-http.mjs` U11-U11f, U12; security suite `P7A-BD07-UNLISTED-ROLE-01` (updated: a role that is not listed is still refused; Agency Manager sees E_A3 and E_A4 only) |
| F-6b | Agency edits of employees | After F-6 the agency roles read their employees only; doc `78` proposes "u (own agency)" | **Decision of 2 January 2027: the agency roles edit the personal and contact details of an employee their agency holds a `canEdit` grant for.** `PATCH /employees/:id` and `PATCH /employees/:id/photo` (AO-1) list Agency Manager and Agency User; the save path (`saveEmployee`) and the photo path require the grant of the caller's own agency, and do so for an agency role even from the root agency or with platform access. The same-agency auto-grant covers viewing only, as before. Editable: first and last name, email, phone, nationality, date of birth, licence number and category, years of experience, address, emergency contact (`AGENCY_EDITABLE_FIELDS`, `backend/src/employees/employee-agency-edit.ts`). A request that carries status, contract dates, job category, notes, agency or tenant is refused as a whole (403, nothing saved). Creating, deleting, status changes, the profile lock, exports and the side views stay closed. `GET /employees/:id` adds `viewerCanEdit` for the agency roles (computed, not stored); the profile shows Edit Profile only with it, and the edit page locks the HR fields and sends the editable ones only. Every save writes its `EMPLOYEE_UPDATED` audit row as before. No schema, data or permission change: the catalogue already gives both roles `employees:update`, and grants are managed by HR on the employee's agency-access panel. Employees with no grant (for example older rows) stay read only for the agency until HR grants one | `ui-findings-http.mjs` U13-U13e, U12 (field and role lists on both sides, route role metadata) |

Harness: the AO-1 suite now hands the legacy application the field projection,
as `ao/release.ts` does in production (`projectFields`). Before, the suite
read through the bare reader and could not see FX1.

## Fixed after the UI test: partial items (2 January 2027)

The seven items the UI test (1 January 2027) marked "works with a problem".
No server rule is widened, no permission, schema or data change. Of the
two server changes, P7-2 refuses earlier what the server already refused,
and P7-8 adds a read-only count in the caller's existing scope.

| ID | Operation | Cause | Fix | Test (AO-1 suite) |
|----|-----------|-------|-----|-------------------|
| P7-1 | Add Agency as a System Admin of an ordinary agency | After the save the screen always opened the new agency, which such an admin may not read (`GET /agencies/:id` 403), so the page said "Agency not found" although the agency was created | `agency-after-create.ts`: the screen opens the new agency only when the caller may read it by the server's rule (no agency, the root agency, or that agency); otherwise it returns to the agency list. Server rule unchanged | `ui-partials-http.mjs` P1 (the screen's rule matches the `GET` status for three callers and three agencies) |
| P7-2 | Add / Edit Applicant, Edit Candidate: a document that needs an expiry date saved without one | The draft attach step sent the document to the document service, which refused it with the document's own field names (`expiryDate`, `issueDate`) and the generic "Validation failed"; the form could not map them to a field or a step | `draft-routes.ts` checks the document metadata with the document service's own rules (`validateDocumentMetadata`) before the attach and names the form's fields (`passportExpiryDate`, …) with the same codes (`VALIDATION.EXPIRY_DATE_REQUIRED`, …). `field-steps.ts` maps every field to its step: the form opens that step, marks the field and shows its message. Nothing is saved, as before | `draft-http.mjs` (field names and codes); `ui-partials-http.mjs` P2 (field-to-step map checked against the form's fields) |
| P7-3 | Job category picker on a tenant with no job categories | The placeholder said "Loading categories…" whenever the list was empty, also after it had loaded | The picker knows when the list has loaded; an empty loaded list says "No job categories are set up yet" (four screens: Add / Edit Applicant, Edit Candidate, public application) | `ui-partials-http.mjs` P3 |
| P7-4 | Edit page of a converted, archived or deleted applicant or candidate | The read answered 404 and the page showed an empty form with Save | The page shows "can no longer be edited" with a way back to the list, no form; another load error shows "could not be loaded" | `ui-partials-http.mjs` P4 |
| P7-5 | Reports (dashboard, builder, saved reports) in Arabic and other languages | Most labels were written in English in the page; 18 keys had English text in every language | All labels through `reports.dashboard.*`, translated in the six languages; status names in the charts through the shared status labels | `ui-partials-http.mjs` P5 (every key the page uses is translated; Arabic in Arabic script; the old English strings are gone) |
| P7-6 | Settings denial message | The key `settings.index.noAccess` was missing, so the English fallback showed | Key added in the six languages | `ui-partials-http.mjs` P6 |
| P7-7 | Vehicle form on a tenant with no vehicle types or statuses | The two pickers were empty with no hint, and the vehicle type is required | `vehicle-lookups.ts`: a hint above the form. A platform operator (who may edit Vehicle Settings) gets a link to it; anyone else is told that a platform administrator adds them. No list is seeded (DB policy: no auto-inserted settings) | `ui-partials-http.mjs` P7 (hint rule; the settings edit stays platform-only) |
| P7-8 | Reports dashboard chart "Employees by status" | Always empty: the screen reads `employees.byStatus`, which the server never returned (also not in `1a0280f`). Found during the P7 UI check | **Decision of 2 January 2027: fix it.** `GET /reports/dashboard` adds `employees.byStatus` (`[{status, count}]`), counted over the same scope as the employee total beside it (`employeeScope`: session tenant, and for an agency-side caller its own agency plus `canView` grants), so the bars add up to the card. Read only. The bar's tooltip label is translated (`reports.dashboard.employeesCount`) | `ui-partials-http.mjs` P8 (HR of tenant A, HR of tenant B, System Admin, Agency User: bars = total, the ACTIVE bar = the active card, no count beyond the caller's tenant) |

Negative controls: each of the seven UI changes undone in a copy → its
P-case fails (7/7); the P7-2 server check removed → `draft-http` fails on
the field names; `employees.byStatus` removed → P8 fails. Browser check in Chromium on synthetic data: 17/17 for P7-1 … P7-7;
for P7-8 the chart of HR in tenant A (English and Arabic) and tenant B
draws one bar per status, adding up to the employee card, on a
whole-number axis.

## Decided (1 January 2027)

The owner accepted the recommendation for each of these.

| ID | Operation | Decision | Change |
|----|-----------|----------|--------|
| FX3a | `POST /agencies/bulk-assign-unassigned-tenant` | Stays blocked in AO-1. It re-stamps the tenant of existing agency rows in bulk, and CLAUDE.md lists "re-stamp tenants" among the data changes that are never made. An agency without a tenant is handled as a separate operational step with its own explicit authorization | None |
| FX3b | `POST /recycle-bin/cleanup/execute` | Stays blocked in AO-1. It deletes every tenant's business data (doc 100 F-7 freeze) | None |
| FX5 | Background jobs | Option A: the legacy schedulers stay suspended, and the application says so. Turning any of them on means automatic data changes and real notifications in production: a separate AO-1 phase, with its own authorization per job | See below |

FX5 option A, what changed:

- `ao/paused-jobs.ts` lists the effects a user can notice: scheduled backups,
  the no-recent-backup alert, repair of backups stuck in RUNNING, the deferred
  storage purge, ending employees when their contract ends, and the notifications
  for contract expiry, note reminders, appointment reminders, workflow stage
  deadlines, vehicles, compliance, birthdays and new versions.
- `GET /backup/schedule` in AO-1 answers `active: false`, `nextRun: null`,
  `pausedInRelease: true` and the paused backup jobs. Its access is unchanged
  (platform only).
- The screens show a notice in AO-1 only (`PausedJobsNotice`, the same list in
  `src/app/components/ao/paused-jobs.ts`, in all six languages):
  - backups page: the four backup jobs;
  - notification settings: the paused notifications and the contract sweep;
  - note reminders (existing reminders; AO-1 already hides creating one) and
    the appointment reminder switch: "saved, but no notification is sent".
  - the appointment dialog no longer shows "Sent once, at this time or later…"
    in AO-1, and the note reminder dialog shows only the time zone there
    instead of "The reminder is sent once…"; outside AO-1 both texts stay.
- Not in the list, because AO-1 runs them itself when the operator sets the
  mail cut-off (`TW_MAIL_FROM_UTC`, `ao/release.ts`): e-mail delivery of queued
  notifications and the document expiry digest.
- Test: `paused-jobs-http.mjs` P1-P5 (screen list = server list, every entry
  translated, access unchanged, the schedule answer, no cron job or interval
  registered in the running application).

## Not changed

| Operation | Why not |
|-----------|---------|
| `POST /workflows/assign-employee`, `PATCH /workflows/employee/:id/current-stage`, `POST /backup/:id/restore`, SaaS diagnostics | Unused by the UI or blocked on purpose (restore is a separate operational step) |
