# 115 — Customer additions in the isolated AO application

**Release decision remains HOLD.** This branch is a local engineering candidate. The new entry points exist only on the controlled loopback application. Nothing here enables the new workflow engine, changes the production bootstrap, exposes a public URL or installs a migration on a running system.

See [requirements](73-FINAL-REQUIREMENTS-ACCEPTANCE-MATRIX.md), [policy](101-ADDITIVE-ONLY-DATABASE-POLICY.md), [design](102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md) and the [gate](../../backend/test/ao/README.md). These are additions to the approved baseline. Use the per-run JSON evidence, especially application.customer, application.extensions and application.fullApplication, to distinguish scoped tests from deployment acceptance.

## Database boundary

The three Tier S descriptors are unchanged. The fourth descriptor adds six independent tables and two explicit unique indexes on those tables only. It does not link back to older tables through database constraints. No historical keys are inferred or copied. The lab installer admits only a loopback throwaway target and compares both schema and data fingerprints after each statement. It records the descriptor in the separate history. Repetition verifies the complete digest and recorded statement set without running SQL mutations. The extended client is generated separately and checked with a read-only Prisma diff. Scalar ownership checks and row locks remain the responsibility of the writers. Recovery verifies the additional descriptor and never serves these actions.

## Scope by requirement

| TW | Implemented in the isolated candidate | Limit |
|---|---|---|
| 005 | Validate requested, applied, in-progress, received and cancelled states. Optional deadline in the creator's inbox. | Receipt does not verify a document. No outbound delivery. |
| 006 | Per-employee report and explicit attachment of a verified file for an existing contract or termination. Reread access at display. | Never auto-attach, overwrite or disclose a file locator. |
| 008 | Retention defaults and type overrides, review date, per-document legal hold and audit. | No automatic destruction or production retention job. |
| 013 | Company catalog with active status, revision checks and employee assignment. | Keep historical associations. No global category edits. |
| 016 | Prior completed candidate stage, mandatory reason, current progress, ownership, document and fresh approval checks. | No automatic advance, employee workflow rewrite or engine activation. |
| 019 | Daily, weekly, monthly and interval reminders with end time, atomic rescheduling, stop and acknowledgement. | Own reminders only. Next occurrence after acknowledgement. Local recurrence uses Europe/Bratislava. |
| 020 | Appointment types, candidate visits, 24-hour notice and explicitly authorized agency reads for that agency's own candidates. | Google and Outlook integration deferred. |
| 021 | Time zone, weekday window, holidays, deferral and release checks. | Normal scheduled mail only. No remote mail transport. |
| 022 | Company and company/type overrides, original type and system fallback, existing eligibility calculation and mute check. | Preview in restricted runtime. No production scheduler. |
| 024 | Aggregate workflow attribution conflicts plus refusal on inconsistent ownership. | Synthetic only. No restamping. |
| 025 | Aggregate document attribution and locator checks, company mismatch refusal and role/type denial. | No real KLC evidence or storage provider access. |
| 026 | UTF-8 simple CSV, at most 200 employees, preview, confirm, active built-in type, role and month checks, atomic records and audit. | One type, date, amount and currency per batch. No quoted fields, bonuses, payroll-exempt semantics or new global lock policy. |

The controller accepts POST /api/v1/company-tools/{action} with a data object and an authenticated session. The service derives tenant and principal from the session. Actions are explicitly enumerated in backend/src/ao/tools.ts. Never supply an external database URL. The isolated React panel covers settings, catalogs, inbox and financial batches. Other actions are tested at the API level. The panel remains outside production navigation.

## Release blockers

The normal R2 bootstrap must still refuse incompatible metadata. The 228 diagnostics are classified in the compatibility report. No bypass is permitted. Before a release, complete the compatibility work for ordinary modules and remaining writers, validate real acceptance flows in an approved isolated environment, and resolve the operational and accounting questions above. A historical image is not an authorized rollback. The independent CRB artifact uses a limited set of operations with separate admission checks. No merge or deployment is authorized.
