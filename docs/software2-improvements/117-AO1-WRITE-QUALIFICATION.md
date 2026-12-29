# AO-1 • Review of 195 relationship-sensitive writes

The only supported execution context here is the local synthetic AO gate described in [116](116-AO1-R2-INTEGRATION.md). Production remains on hold. This revision contains no SQL installation package and changes no schema, ordinary bootstrap, report engine configuration or recovery binary.

## Evidence and boundaries

The TypeScript inventory in `backend/test/ao/writers.mjs` identifies direct mutations of models with an outgoing application relationship and deletes of models with incoming relationships. The pinned list in `writer-review.json` records the file, line, enclosing method, operation, mapped table, review family and a SHA-256 digest of the enclosing code for each site. The gate refuses missing, duplicated, extra and changed entries. When code moves, inspect the enclosing action before updating its entry. The 195 sites form a subset of 480 direct calls. Dynamic calls, raw SQL, nested writes and side effects require separate review.

| Evidence | Meaning |
| --- | --- |
| 175 write probes | Each uses its mapped model and operation with a synthetic input. For updates, the test prepares the relevant state and verifies changed values. It checks reference refusals and an authorized principal before writing. Individual savepoints and an outer rollback isolate the runs. |
| 20 deletion probes | Inspect actual incoming dependencies while holding the target lock. No direct delete runs. Deletion of a workflow stage has separate positive and negative tests under a restricted command. |
| 195 direct refusals | A real leased application transaction attempts each direct delegate operation outside its specific command context. Every call must fail with `AO_WRITE_NOT_ADMITTED`. The test compares table contents after both sets. |
| 23 sites with a corresponding command family | These have related HTTP coverage. A family association does not imply every branch of the old method ran. The other 172 sites have no positive command association in this review. |
| HTTP and browser evidence | Read `application.guardedWrites`, `application.http`, `application.writeMatrix` and `application.r2.screens` separately. Fixture-only operations cannot authorize a controller or establish business parity. |

## Seven additional commands under the existing writer lease

All commands require an explicit, qualified controller and path in the separate R2 test composition. A second pool serves ordinary reads in read-only mode. The command writer has no user-selectable table, SQL or role input. A single-use table permit narrows the new statements inside the write scope. Only reviewed internal code can use it. It is not a SQL parser or a substitute for database privileges.

| Action | Limits |
| --- | --- |
| Company login | Uses AuthService.loginV2 and the real token issuer. Locks tenant, membership, home agency, role and user. Requires active home membership and an unexpired password. The adapter cannot create memberships, send email or issue a session when two-factor authentication is required. Wrong password attempts and lockout survive the rejected request. Normal tokens and the audit commit together. |
| Logout | Locks the account, revalidates the current session and conditionally clears only that session's credential. |
| Agency manager | System Admin with the agency update permission. Active same-agency user and active membership required. |
| Applicant owner | Active member of this company or explicit clearing. Validates the assignment and the actor after lock waits. |
| Employee profile lock | Boolean only. Requires a locked edit grant for this employee and agency in addition to role and capability. |
| Mute document reminders | Active employee or applicant document, accessible owner and document type. Only this tenant's pending expiry reminders can be cancelled. Compliance alerts remain intact. |
| Unmute document reminders | Clears the mute and records its previous state. Does not republish cancelled mail. |

The test environment suppresses outbound delivery. No worker, cleanup or automatic membership repair is admitted. The command responses are scoped to the lab and do not promise every field or notification produced by the ordinary service.

## Remaining work before general write access

- Review the complete unit of work for workflow transitions, conversions, eligibility, ownership changes and linked record restoration. Preserve the original tenant and re-read both sides of any transfer under lock.
- Preserve F-2 history. Keep bulk cleanup and permanent deletion closed. Verify the full transitive dependency graph, including files and audit effects, before any new deletion command.
- Keep user administration, role changes and membership backfill closed. Test the last-administrator invariant, two-factor delivery in isolation, reset, refresh and delegated sessions before extending access.
- Qualify financial adjustments, contractual transitions, document replacement, storage and delivery paths with atomicity, retry and recovery checks. The guarded batch and reminder tests cover limited actions.
- The normal server still rejects the AO fixture at its existing guard. The separate integrated candidate recognizes only the pinned 228 differences. Complete normal startup, rerun the ordinary suites against AO and independently validate the baseline before a release decision. See [101](101-ADDITIVE-ONLY-DATABASE-POLICY.md) and [102](102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md).
