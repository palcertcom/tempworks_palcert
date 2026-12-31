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

Harness: the AO-1 suite now hands the legacy application the field projection,
as `ao/release.ts` does in production (`projectFields`). Before, the suite
read through the bare reader and could not see FX1.

## Not changed: decisions needed

| ID | Operation | Why not |
|----|-----------|---------|
| FX3a | `POST /agencies/bulk-assign-unassigned-tenant` | Re-stamps the tenant of existing agency rows in bulk. CLAUDE.md lists "re-stamp tenants" among the data changes that are never made; blocked in AO-1 on purpose |
| FX3b | `POST /recycle-bin/cleanup/execute` | Deletes every tenant's business data (doc 100 F-7 freeze). Blocked in AO-1 on purpose |
| FX5 | Background jobs (scheduled backups, staleness alert, contract status sweep, notification scheduler, e-mail worker, document digest) | Suspended in AO-1. Turning them on means automatic data changes and real notifications in production: a separate AO-1 phase that needs its own authorization |
| — | `POST /workflows/assign-employee`, `PATCH /workflows/employee/:id/current-stage`, `POST /backup/:id/restore`, SaaS diagnostics | Unused by the UI or blocked on purpose (restore is a separate operational step) |
