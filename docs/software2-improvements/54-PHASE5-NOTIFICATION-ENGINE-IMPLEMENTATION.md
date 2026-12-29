# 54 — Phase 5 Implementation: Notification Engine and Phase 4 Corrections

| Field | Value |
|---|---|
| Authorization | Phase 5 — Authorized Notification Engine and Phase 4 Corrections. CONDITIONAL GO, 2026-12-05 (reviewed head `7f7b24e`) |
| Decisions | BD-36, BD-37, BD-38, BD-48, P5-NOTIFICATION-SCHEMA, P4-DOB, P4-DOCUMENT-TYPE-ID, P4-ADVANCE-DIALOG (verbatim in `58`) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1; not merged, not deployed) |
| Commits | Package A `161aab7` … `6990ccf` (7 commits); Packages B–E `87b1bbe`, `bc312f9`, `432b670`, `a679e01`, `1dee4a0`, `7d638ea`, `ddb795e`; gate corrections `e65ba56`, `7865936`; documentation and evidence after that (`PROGRESS` §7) |
| Evidence | `55` (tests, controls, browser), `57` (migrations), `56` (policy), `59` (operations) |

## 1. Notification inventory (Package B)

**Producers.**

- **Expiry scan** (`checkDocumentExpiry`, every 6 hours and at boot): in-app reminders only.
- **Other scheduled checks** (`runAllChecks`): compliance, service due, maintenance, overdue, pipeline deadlines, employee contracts.
- **Event fan-outs** (`notifyUsers`, `notifyUsersByRoles`, `notifyUploaderAndRoles`, `notifyAllUsers`, `notifyPlatformRecipients`): an in-app row plus an e-mail outbox row when the recipient wants e-mail and the event is not digest-only.
- **Document digest** (daily).
- **Compliance → notification coupling** (feature flag, off by default).

**Delivery paths.**

- In-app: the `notifications` table.
- E-mail: `notification_email_outbox` → the worker → `EmailService.sendNotificationEmail`.
- The digest: `EmailService.sendDocumentDigestEmail`, sent directly per recipient.
- Authentication and application-confirmation e-mail: sent directly by their flows and never deferred (`56` §2).

**Event catalogue** (36 events; class from `delivery-policy.ts`; "deferred" = e-mail weekend deferral; permission = the event's required permission in the recipient's tenant; defaults = in-app / e-mail):

| Event | Category | Class | Deferred | Permission | Defaults |
|---|---|---|---|---|---|
| DOCUMENT_EXPIRING_SOON | Documents | EXPIRY | yes | documents:read | on / on (digest only) |
| DOCUMENT_EXPIRED | Documents | EXPIRY | yes | documents:read | on / on (digest only) |
| DOCUMENT_UPLOADED | Documents | INFORMATIONAL | yes | documents:read | on / on |
| DOCUMENT_APPROVED | Documents | TRANSACTIONAL | no | documents:read | on / on |
| DOCUMENT_REJECTED | Documents | TRANSACTIONAL | no | documents:read | on / on (digest only) |
| DOCUMENT_RENEWED | Documents | TRANSACTIONAL | no | documents:read | on / on |
| FINANCIAL_RECORD_CREATED | Financial | TRANSACTIONAL | no | finance:read | on / on |
| FINANCIAL_RECORD_UPDATED | Financial | TRANSACTIONAL | no | finance:read | on / on |
| FINANCIAL_RECORD_DELETED | Financial | TRANSACTIONAL | no | finance:read | on / on |
| FINANCIAL_RECORD_DEDUCTED | Financial | TRANSACTIONAL | no | finance:read | on / on |
| FINANCIAL_DEDUCTION_PROCESSED | Financial | TRANSACTIONAL | no | finance:read | on / on |
| FINANCIAL_HIGH_BALANCE | Financial | SCHEDULED | yes | finance:read | on / on |
| APPLICANT_NEW_LEAD | Applicants | TRANSACTIONAL | no | applicants:read | on / on |
| APPLICANT_AGENCY_PENDING | Applicants | TRANSACTIONAL | no | applicants:read | on / on |
| APPLICANT_APPROVAL_DECISION | Applicants | TRANSACTIONAL | no | applicants:read | on / on |
| APPLICANT_LEAD_CONVERTED | Applicants | TRANSACTIONAL | no | applicants:read | on / on |
| APPLICANT_ASSIGNED_TO_ME | Applicants | TRANSACTIONAL | no | applicants:read | on / on |
| APPLICANT_PROFILE_COMPLETED | Applicants | TRANSACTIONAL | no | applicants:read | on / off |
| EMPLOYEE_ONBOARDED | Employees | TRANSACTIONAL | no | employees:read | on / on |
| EMPLOYEE_CONTRACT_EXPIRING | Employees | EXPIRY | yes | employees:read | on / on |
| EMPLOYEE_CONTRACT_ENDED | Employees | TRANSACTIONAL | no | employees:read | on / on |
| EMPLOYEE_CONTRACT_RENEWED | Employees | TRANSACTIONAL | no | employees:read | on / on |
| EMPLOYEE_STATUS_CHANGED | Employees | TRANSACTIONAL | no | employees:read | on / on |
| EMPLOYEE_PROFILE_LOCKED | Employees | TRANSACTIONAL | no | employees:read | on / off |
| EMPLOYEE_BIRTHDAY_REMINDER | Employees | SCHEDULED | yes | employees:read | on / off |
| PIPELINE_STAGE_ENTERED | Pipeline | TRANSACTIONAL | no | workflow:read | on / on |
| PIPELINE_AWAITING_APPROVAL | Pipeline | TRANSACTIONAL | no | workflow:read | on / on |
| PIPELINE_STAGE_ADVANCED | Pipeline | TRANSACTIONAL | no | workflow:read | on / on |
| PIPELINE_STAGE_REJECTED | Pipeline | TRANSACTIONAL | no | workflow:read | on / on |
| PIPELINE_DEADLINE_NEAR | Pipeline | SCHEDULED | yes | workflow:read | on / on |
| PIPELINE_FLAGGED | Pipeline | TRANSACTIONAL | no | workflow:read | on / on |
| PIPELINE_ACCESS_CHANGED | Pipeline | SECURITY | no | workflow:read | on / on |
| SYSTEM_MAINTENANCE | System | INFORMATIONAL | yes | — | on / on |
| SYSTEM_BULK_JOB_RESULT | System | TRANSACTIONAL | no | — | on / on |
| SYSTEM_AUDIT_ALERT | System | SECURITY | no | audit:read | on / on |
| SYSTEM_VERSION_UPDATED | System | INFORMATIONAL | yes | — | on / off |

**Defects found by the inventory** (all fixed in Phase 5 unless marked):

| # | Finding | Fix |
|---|---|---|
| I-1 | The expiry tier dedup probes filtered a column fan-out never writes, and the wrong entity id. They never matched, so every 6-hour scan re-emitted reminders | Durable ledger (§6) |
| I-2 | Every tier was emitted at once for a late document (a burst) | Closest reached interval only (§5) |
| I-3 | `EmailService.sendMail` never reported failure; the worker marked every row SENT | `sendMail` returns acceptance; SENT only when accepted (§7) |
| I-4 | No recovery for rows stuck in SENDING | Claim token and 10-minute lease (§7) |
| I-5 | Digest read at most 5,000 documents (REV-059) | Cursor batches, no ceiling (§3) |
| I-6 | Preference read errors meant "deliver" (digest: `.catch(() => true)`) | Fail closed (§3) |
| I-7 | Recipients were checked only when the row was queued | Revalidation before delivery (§7) |
| I-8 | Global document types, job types and notification rules were writable by any tenant System Admin / HR Manager (BD-48) | Platform-only (§3.6) |
| I-9 | `NotificationRule.daysBeforeExpiry` and `compliance.expiry*` settings are read by nothing | Not changed; documented. The intervals of BD-37 live in `document_types.expiryReminderDays` and `system_settings` |
| I-10 | Contract and pipeline deadline probes have the same pattern as I-1 | **Residual R-3** (outside the approved scope) |

## 2. Package A — Phase 4 corrections

| Item | Change | Evidence |
|---|---|---|
| 2.1 REV-060 conversion tenant integrity | The conversion re-reads the candidate `FOR UPDATE` and re-makes every decision on the locked row: tenant unresolved or conflicting → 409 `APPLICANT.CONVERT_TENANT_CONFLICT`, nothing created, no number consumed; a NULL tenant is never "unrestricted"; state / tier change since the dialog → refused; records of another tenant are reported as counts only; the actor's capability is revalidated in the tenant | Test 46 `P5-CONVERT-*` (6) |
| 2.2 P4-DOB | Date of birth and nationality are required at conversion (single and bulk), never invented; an invalid (future / before 1900) date is refused; not required at application | `P5-CONVERT-DOB-*`, `P5-DOB-NOT-AT-APPLICATION-01`, browser P5BR-13 |
| 2.3 REV-061 | One note / attachment ownership policy on every read and mutation path; a note whose attributions name more than one tenant is foreign everywhere; mutations revalidated under lock | `P5-NOTE-*` |
| 2.4 REV-062 | Stage-note carry-over and the BD-32 backfill refuse conflicting attribution instead of coalescing; reconciliation compares every attribution | `P5-STAGE-NOTE-CONFLICT-01`, migration validation B1 |
| 2.5 REV-063 / P4-DOCUMENT-TYPE-ID | Required documents fail closed on a configuration problem: a deleted, missing or ambiguous type, invalid configuration, a missing source or another tenant's source all give explicit reasons and never count as complete. `documentTypeId` is canonical; names stay compatible and an unresolvable name is reported. Another tenant's stage or job ad is flagged without disclosing its name. Re-checked under the transition locks. No migration (`57` §6) | `P5-RD-*`, updated `P4-RD-FOREIGN-AD-01` (stricter) |
| 2.6 P4-ADVANCE-DIALOG | The unused board Advance dialog was removed; Complete covers every approved function; no backward-transition rule changed | Test 45 unchanged and passing |
| 2.7 A9 runner self-tests and mutation evidence classes (commit `fe06ff6`, labelled "REV-064" in its message; see §8) | Negative controls count only CAUGHT verdicts backed by assertion or declared-constraint evidence; invalid runs are reported separately. Runner self-tests for syntax-invalid, never-starting, nonzero-exit, missing-manifest, duplicate and unexpected outcomes; setup / infrastructure outcomes are never success | Runner self-tests; `55` §3 |
| 2.8 REV-065 guarded executor and REV-064 safe BD-32 recovery (commit `aa26d0a`) | Guarded local migration executor (environment checks, advisory lock, manifest, expected catalog, history checksum, preflight, apply + verify + reconcile in one transaction, evidence); guarded BD-32 recovery that refuses whenever it would lose privacy or provenance data | Executor self-test 74 / 74 (`57`) |

## 3. Package B — engine corrections

| # | Change | Code | Tests |
|---|---|---|---|
| 3.1 | REV-059 digest: cursor batches of 1,000 with no ceiling; owner lookups chunked; sorted by expiry and id; muted documents excluded | `document-digest.cron.ts` | P5-DIGEST-5000-01 (5,200 documents, two tenants), NC-15 |
| 3.2 | Expiry scan in cursor batches of 500 (was `take: 5000`) | `checkDocumentExpiry` | P5-SCAN-BATCHING-01 |
| 3.3 | Recipient revalidation before delivery (`revalidateOutboxDelivery`) | worker + service | P5-OUTBOX-REVALIDATE-01, NC-10 |
| 3.4 | Per-event preferences fail closed for delivery (scan, worker, digest) | `readMatrix(strict)`, `userWantsChannel` | P5-PREF-FAIL-CLOSED-01, P5-DIGEST-PREF-01, NC-12 |
| 3.5 | Durable dedup ledger (§6) | `withLedgerClaim` | P5-DEDUP-CONCURRENT-01, NC-08 |
| 3.6 | BD-48: `@PlatformOnly('OPERATOR')` on POST / PATCH / DELETE of `settings/job-types`, `settings/document-types`, `settings/notification-rules`; new `GET` / `PUT settings/notifications/expiry-reminder-days` (PUT platform-only). Frontend: add / edit / activate / delete controls and the reminder editor appear only for a PlatformAdmin OPERATOR; the contracts mapping card (tenant configuration) is unchanged | `settings.controller.ts`, `DocumentTypes.tsx`, `DocumentTypeView.tsx`, `JobTypes.tsx` | P5-BD48-GLOBAL-CONFIG-01, NC-14, browser 06–08 |

## 4. Package C — TW-023 per-document mute (BD-38)

- **API:** `POST` / `DELETE /documents/:id/notifications/mute` (DTO `MuteDocumentNotificationsDto`, reason 1–500).
- **Who:** SA / HRM / CO with `documents:update`, decided by the existing document policy under the row lock. No new role grant.
- **Effect:** `56` §5. Muting is not hiding: counters, alerts, alert scan and reports are unchanged.
- **Renewal:** clears the mute (audited, cause `RENEWED`); the new document is not muted.
- **Archive:** archive and renewal-archive resolve the document's open alerts (rows kept) and cancel its pending expiry e-mail.
- **UI** (Documents & Compliance):
  - a bell icon for users who can edit documents;
  - a mute dialog with a mandatory reason;
  - a "Notifications muted" badge whose tooltip shows the reason;
  - "Resume notifications" with confirmation.
  - Six locales.
- **Tests:** P5-MUTE-01, P5-MUTE-AUTHZ-01, P5-MUTE-RENEWAL-01, P5-MUTE-COMPLIANCE-VIEW-01, P5-ARCHIVE-ALERTS-01, NC-13; browser 01–05 and 14.

## 5. Package D — TW-022 configurable intervals (BD-37)

- **Validation:** `validateReminderDays` (1–6 distinct integers 1..365, canonical descending; nothing repaired) in the DTOs, the service and the database CHECK.
- **Precedence:** type list → global → built-in (`effectiveReminderDays`). Only the closest reached interval is due (`dueInterval`). All in Bratislava calendar days.
- **Audit:** global changes on `SystemSetting / notifications.expiryReminderDays`; per-type changes on `DocumentType` with `{from, to}`.
- **UI:** "Expiry reminder intervals" card on Document Types (read-only text for non-platform users); a per-type field on the New and Edit pages (empty = inherit). The UI is not evidence of scheduling.
- **Tests:** P5-POLICY-INTERVALS-01, P5-EXPIRY-INTERVALS-01, P5-EXPIRY-NO-BURST-01, P5-EXPIRY-EXPIRED-01; browser 06, 09–12.

## 6. Package E — TW-021 weekend deferral and durable delivery (BD-36)

- **Classification:** every event class is in the table in §1; an unknown event is TRANSACTIONAL.
- **Enqueue:** `enqueueEmail` stores `eventClass`, `notBefore` (Monday 08:00 Bratislava when enqueued on a weekend and deferrable), `deferredReason = 'WEEKEND'` and `documentId`. In-app rows are unaffected.
- **Worker:** due rows only; claim, attempt and state are separated (`claimedAt` / `claimToken`, `attemptCount` / `lastAttemptAt`, `status`); token-conditional settle; lease recovery; weekend re-deferral at delivery; revalidation; SENT only on acceptance.
- **Digest:** a weekend scheduled run stores one durable deferral; a 5-minute check runs it once after Monday 08:00.
- **Injected clock:** `Clock` in all three services. Tests use fixed instants in 2027 (after the fixture server's own clock), so the server's background worker never claims a test row.
- **Captured mail:** the in-process tests replace the transport with a recorder and refuse to run when a delivery key is configured. No e-mail leaves the process.
- **Tests:** P5-POLICY-CALENDAR-01, P5-POLICY-CLASSES-01, P5-OUTBOX-CLASSIFY-01, P5-OUTBOX-WEEKEND-01, P5-OUTBOX-TRANSPORT-01, P5-OUTBOX-CLAIM-01, P5-DIGEST-WEEKEND-01, P5-INAPP-NOT-DEFERRED-01; NC-09, NC-11.

## 7. Delivery guarantees (what is and is not claimed)

- **In-app expiry reminders:** exactly one per ledger key. This is database-enforced, in one transaction with the notification row.
- **E-mail:** at-least-once from the outbox to the provider. The provider's own delivery is not claimed exactly-once.
- **Weekend deferral:** guaranteed by `notBefore`, the claim filter and the delivery-time re-check. It is not inferred from a UI label.

## 8. Corrections and disclosures made during Phase 5

1. **Ledger conflict target.**
   - The first draft used `ON CONFLICT ON CONSTRAINT "notification_dedup_ledger_key"`, but the key is a unique **index**, not a constraint. Every reminder insert therefore failed and was logged as a warning, and the scan emitted nothing.
   - Test 47 caught it before commit (11 failures on the first run).
   - Fixed with an explicit conflict column list.
2. **Mute semantics corrected before commit.**
   - The first draft dismissed the document's open compliance alerts on mute and excluded muted documents from the compliance alert scan.
   - BD-38 says the mute must not hide the document from counters or compliance reports, and the "handle open alerts while preserving history" clause concerns **archived** documents.
   - Final behaviour:
     - mute keeps alerts open, and the alert scan still covers muted documents;
     - archiving resolves open alerts, with the rows kept.
   - Tests P5-MUTE-01, P5-MUTE-COMPLIANCE-VIEW-01 and P5-ARCHIVE-ALERTS-01 encode this.
   - The dialog text was corrected in six locales.
3. **Test 23 `SET-JOBTYPE-MASS-01`** now runs as the PlatformAdmin, because BD-48 makes the endpoint platform-only.
   - The mass-assignment assertion itself is unchanged, so this is not a weakening.
   - The tenant-admin denial is asserted by P5-BD48-GLOBAL-CONFIG-01.
4. **Accidental negative-control start.**
   - While checking the new control anchors, a command imported `negative-controls.mjs`, which runs on import. It started the full control run (NC-01 and NC-02 completed and were caught).
   - The run was stopped. `dist/` was rebuilt from source so no mutated compiled file could remain, the security PostgreSQL instance was stopped, and the stale lock was removed.
   - No source file and no non-fixture database was affected. The controls were then run properly (`55` §3).
5. **Connection-pool regression in Package A, found by the full suite and fixed.**
   - REV-061 moved note mutations into a transaction that re-decides authorization on the locked note. Inside it, `authorize()` ran on the root client, so each request held one pool connection and waited for a second.
   - With the default pool of 5, eight parallel deletes of one note exhausted the pool and returned HTTP 500 (`PN-CONC-DELETE-01`: INFRA_ERROR). `create()` had the same pattern.
   - Fixed: the whole authorization (owner scope, effective permissions) now runs on the transaction's own client. The Package A runs had used selected files only, so this was first seen in the full Phase 5 gate run.
   - A scan of every transaction body in the files changed by Phase 5 found no other call on the root client.
6. **Test 47 isolation in the full suite.**
   - In the full suite, the five worker tests failed: earlier tests leave many due outbox rows, and the worker claims the 50 oldest, so the synthetic rows were not in the batch under test.
   - The synthetic rows are now inserted with an old `createdAt`. No assertion and no worker code changed.
7. **Commit labels.**
   - In the authorization, REV-064 is the safe BD-32 migration recovery, REV-065 the guarded executor, and A9 the runner self-tests and mutation evidence classes.
   - Commit `fe06ff6` (A9) says "REV-064" in its message, and `aa26d0a` (REV-064 + REV-065) says only "REV-065".
   - The pushed history was not rewritten. The documents use the authorization's numbering.
8. **Phase 4 register wording.** `53` says "verbatim (English only)"; the clarification is recorded in `58` §0.

**Residuals:** R-1 – R-6 in `59` §6.
