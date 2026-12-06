# 56 — Notification Delivery Policy (Phase 5)

| Field | Value |
|---|---|
| Decisions | BD-36 (weekend), BD-37 (intervals), BD-38 (per-document mute), BD-48 (global configuration authority), BD-22 (expiry calendar) — verbatim in `58` |
| Code | `backend/src/notifications/delivery-policy.ts` (pure policy), `notifications.service.ts` (scan, audience, preferences, enqueue, revalidation), `notification-email-worker.service.ts` (outbox), `document-digest.cron.ts` (digest), `documents.service.ts` (mute, archive) |
| Evidence | Test 47 (`55` §2), negative controls NC-08 – NC-15 (`55` §3) |
| Not claimed | Exactly-once delivery by the e-mail provider. Delivery is **at-least-once** from the outbox to the transport; see §7 |

## 1. Time and calendar

- All calendar decisions use **Europe/Bratislava** (CET / CEST, DST-safe), as BD-22 already does for expiry: "today", "days until expiry", "Saturday", "Monday 08:00".
- A document is valid through its expiry day. It is EXPIRED from the next Bratislava calendar day, or when its status is EXPIRED.
- Every scheduling component takes an **injected clock** (`Clock`; `systemClock` in production, `fixedClock(at)` in tests). No test sleeps or waits for a real timer.

## 2. Event classes

Every notification event has exactly one class (`EVENT_CLASS` in `delivery-policy.ts`; test P5-POLICY-CLASSES-01 fails if an event is unclassified).

| Class | Meaning | E-mail on Saturday / Sunday | In-app |
|---|---|---|---|
| SECURITY | Security and access events (e.g. `PIPELINE_ACCESS_CHANGED`, `SYSTEM_AUDIT_ALERT`) | Sent immediately | Immediate |
| TRANSACTIONAL | The direct result of a user's operation (approvals, rejections, assignments, job results, …) | Sent immediately | Immediate |
| SCHEDULED | Produced by a schedule, not by a user (`FINANCIAL_HIGH_BALANCE`, `EMPLOYEE_BIRTHDAY_REMINDER`, `PIPELINE_DEADLINE_NEAR`) | Deferred to Monday 08:00 | Immediate |
| EXPIRY | Expiry reminders (`DOCUMENT_EXPIRING_SOON`, `DOCUMENT_EXPIRED`, `EMPLOYEE_CONTRACT_EXPIRING`) | Deferred to Monday 08:00 | Immediate |
| INFORMATIONAL | Informational broadcasts (`DOCUMENT_UPLOADED`, `SYSTEM_MAINTENANCE`, `SYSTEM_VERSION_UPDATED`) | Deferred to Monday 08:00 | Immediate |

- An event that is not in the table is treated as **TRANSACTIONAL**. An unknown event is never silently delayed.
- Authentication e-mail (activation, password reset, two-factor code, password changed / expired, account locked, welcome) and the application confirmation do **not** go through the notification outbox. They are sent directly by the authentication flows and are never deferred.
- The full event inventory with classes, permissions and defaults is in `54` §1.

## 3. Weekend deferral (BD-36)

- When a deferrable e-mail is enqueued on a Bratislava Saturday or Sunday, its outbox row gets `notBefore` = the next Monday 08:00 Europe/Bratislava and `deferredReason` = `WEEKEND`.
- The worker claims only rows that are due (`notBefore` is null or has passed).
- A deferrable row that becomes due on a weekend anyway (for example a retry) is put back to PENDING with a new Monday `notBefore`. No attempt is counted for it.
- The scheduled document digest does not run on a weekend. It stores one durable deferral (`system_settings` key `notifications.documentDigestDeferredUntil`). A 5-minute check runs it once when Monday 08:00 has passed; the key is consumed with `DELETE … RETURNING`, so only one instance runs it. "Send me" and "Send to all" are explicit operator actions and are not deferred.
- No public holidays (BD-36: "not currently").
- In-app notifications are never deferred.

## 4. Reminder intervals (BD-37)

| Rule | Implementation |
|---|---|
| List | 1 to 6 **distinct whole numbers** from 1 to 365 (days before expiry). Stored in descending order. An invalid list is refused (400 `SETTINGS.REMINDER_DAYS_INVALID` with the reason: `EMPTY`, `TOO_MANY`, `NOT_AN_INTEGER`, `OUT_OF_RANGE`, `DUPLICATE`, `NOT_A_LIST`). Nothing is rounded or repaired. The database also enforces the rule (CHECK constraint, `57` §2) |
| Precedence | Document-type list (`document_types.expiryReminderDays`, when non-empty) → global list (`system_settings` `notifications.expiryReminderDays`) → built-in 60, 30, 14, 7 |
| Invalid stored global list | Ignored (the built-in list applies) and reported by the read endpoint as `storedInvalid`. It is never rewritten automatically |
| Due interval | The **smallest interval already reached**: with 60, 30, 14, 7 and 12 days left the due interval is 14. A document first seen 5 days before expiry gets only the 7-day reminder, never a burst of the missed 60 / 30 / 14 |
| Expired | One `DOCUMENT_EXPIRED` per expiry lifecycle (interval 0) |
| Uniqueness | One reminder per document, expiry lifecycle, event, interval, recipient and channel (§6) |
| Who edits | Only an authorized PlatformAdmin (OPERATOR), audited with the previous and new list (BD-48) |
| `renewalPeriodDays` | Not reused. It keeps its existing meaning (compliance-alert lead time) |

## 5. Per-document mute and archived documents (BD-38)

**Mute.** `POST /documents/:id/notifications/mute` with `{ reason }`; `DELETE /documents/:id/notifications/mute` lifts it.

- **Who:** the document's update capability in its owner's tenant: System Admin, HR Manager or Compliance Officer with `documents:update`. It is decided under the document row lock. Another tenant gets 404. A read-only role or a Recruiter gets 403. No role grant was added.
- **Reason:** 1 to 500 characters after trimming. A missing or blank reason gets 400 `DOCUMENT.MUTE_REASON_REQUIRED`. The database enforces the same rule with a CHECK constraint.
- **Archived or deleted documents:** cannot be muted (409 `DOCUMENT.MUTE_NOT_ACTIVE`). They raise no reminders anyway.
- **Effect:** the expiry scan, the digest and the e-mail worker skip the document. PENDING expiry e-mail rows for it are CANCELLED; the rows are kept.
- **Not hidden:** the document stays in counters, lists, compliance alerts, the compliance alert scan and the expiring-documents report. Muting is not hiding. The previous implementation draft dismissed open alerts and excluded muted documents from the alert scan; both were removed before commit because they hid the document from compliance (`54` §8).
- **Audit:** `DOCUMENT_NOTIFICATIONS_MUTED` (reason, time, previous mute, open alerts kept, pending e-mail cancelled) and `DOCUMENT_NOTIFICATIONS_UNMUTED` (cause `MANUAL` or `RENEWED`, with the previous mute). History is never deleted.
- **Renewal:** the new document is never muted. The original's mute is cleared and audited with cause `RENEWED`; the original is archived by the renewal anyway.

**Archived documents.**

- They are excluded from the scan, the digest and delivery.
- When a document is archived (manually or by renewal), its OPEN / ACKNOWLEDGED compliance alerts are set to RESOLVED in the same transaction, with the note "Document archived" or "Document renewed and archived". The rows and their history are kept.
- Its PENDING expiry e-mail is CANCELLED (kept).

## 6. Deduplication

- **Ledger:** `notification_dedup_ledger`, unique on (tenant key, recipient, document, expiry lifecycle, event, interval, channel). The tenant key is the tenant id, or `PLATFORM`. The expiry lifecycle is the Bratislava date of the expiry date, so a corrected expiry date is a new lifecycle.
- **Atomicity:** the ledger insert (`ON CONFLICT DO NOTHING RETURNING`) and the in-app notification are written in **one transaction**. Concurrent scans on several instances therefore produce exactly one row per key (P5-DEDUP-CONCURRENT-01; executor check C5: 20 concurrent emitters, one winner).
- **E-mail:** expiry e-mail is digest-only (one digest per recipient per run), so the `EMAIL` channel of the ledger is reserved and currently unused.
- **Deployment catch-up:** the ledger starts empty. On the first scan after deployment, a document whose current interval was already notified under the old probe can receive that interval once more. There is no backfill (no production backfill is authorized); `59` §4.
- **Out of scope:** the contract-expiry and pipeline-deadline checks still use their earlier notification probes (`54` §8, residual R-3).

## 7. Outbox delivery

| Step | Rule |
|---|---|
| Claim | `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`: due PENDING rows → SENDING with `claimedAt` and a random `claimToken` |
| Settle | Every later update is conditional on `id`, `claimToken` and `status = 'SENDING'`. A worker that lost its claim cannot overwrite the row |
| Lease | A claim older than 10 minutes is recovered to PENDING (the worker died). Delivery is therefore **at-least-once**: a worker that stalls after the transport accepted, but before it settled, can lead to a second send after recovery. No exactly-once guarantee is claimed for the provider |
| Revalidation | Immediately before the transport call: recipient still active with the same address; still a current member of the row's tenant with the event's permission; e-mail preference still on; the subject still resolves to the same tenant; the document still exists and, for EXPIRY, is neither archived nor muted. A failure cancels the row and records the reason (`RECIPIENT_INACTIVE`, `RECIPIENT_REVOKED`, `PREFERENCE_OFF`, `SUBJECT_CHANGED`, `DOCUMENT_INELIGIBLE`). A revalidation error is retried, never treated as permission |
| Attempts | `attemptCount` is incremented only immediately before a real transport call (not for re-deferrals or cancellations). Three failed attempts → FAILED (final) |
| SENT | Only when the transport accepted the message (`sendMail` returns true on a 2xx response; false on an error or rejection). In local tests the transport is an in-memory recorder; with no delivery key the service logs instead of sending |
| States | PENDING, SENDING, SENT, FAILED, CANCELLED, SKIPPED_DIGEST (digest-only events) |

## 8. Preferences

- Per-event, per-channel preferences (user matrix → role default → registry default) are unchanged.
- For a **delivery decision** they now fail closed: an unreadable or malformed matrix (a read error, or a value that is not an object) means "do not deliver", logged. Before Phase 5 it fell back to the defaults (deliver).
- The digest uses the same rule: a preference error excludes the recipient.

## 9. Global configuration authority (BD-48)

Create, update and delete of global document types, job categories and notification rules, and the global reminder intervals, require `@PlatformOnly('OPERATOR')` in addition to the existing role and permission. A tenant System Admin or HR Manager gets 403 `AUTH.PLATFORM_ADMIN_REQUIRED` and nothing is written (P5-BD48-GLOBAL-CONFIG-01, NC-14). Reads are unchanged. The UI shows these screens read-only to everyone else (`55` §4, browser checks 06–08). Tenant-specific settings (for example the documents ↔ contracts mapping) keep their tenant authorization.

## 10. Phase 6 changes (`62`, `63`; decisions P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA, BD-34, BD-35)

Phase 6 changes several rules above. Where this section differs from §3, §6 or §8, this section applies.

| Topic | Rule after Phase 6 | Replaces |
|---|---|---|
| Preference decision | `channelDecision` returns `YES`, `NO` or `UNKNOWN` (the read failed). A stored matrix that is present but malformed is `NO` (persistent, fail closed, final for that message). `NO` excludes; `UNKNOWN` never delivers and never consumes a reminder | §8 (fail closed without telling an opt-out from a read failure) |
| Preference at delivery | Digest: `UNKNOWN` → the outbox row is retried after 15 min, items stay `QUEUED`. Other e-mail (R-3 contract and workflow reminders, note and appointment reminders): `UNKNOWN` → `REVALIDATION_FAILED`, the row stays `PENDING` and is retried on the next worker tick (`24affb2`). Only a readable `NO` cancels with `PREFERENCE_OFF` | §7 "Revalidation" for the preference step |
| Digest preference | Per row, on that row's own event (`DOCUMENT_EXPIRING_SOON`, `DOCUMENT_EXPIRED`, `DOCUMENT_REJECTED`), in the scheduled digest, Send Me and Send All | "Any digest event enabled" (REV-066) |
| Scheduled digest content | Only due, previously unsent logical reminders by the BD-37 intervals; one `EMAIL` key per logical reminder in `notification_dedup_ledger` | The daily digest of all visible alerts (REV-067); §6 "the `EMAIL` channel … unused" |
| Send Me / Send All | Live snapshots that write no ledger key or item. Send All needs **PlatformAdmin SUPER**; it has a durable lock (409 while running) | — |
| Weekend digest | One durable run per Bratislava day in `notification_digest_runs`; a weekend run becomes eligible at Monday 08:00 Europe/Bratislava. The `system_settings` key `notifications.documentDigestDeferredUntil` is no longer read | §3 (deferral key) |
| Multi-instance | Claim token and lease on runs and outbox rows, one `RUNNING` run (partial unique index), token-conditional writes; delivery **at least once**, exactly-once not claimed | — |
| Bounded processing | Scan batches of 500 with a persisted cursor; flush batches of 100 recipients; at most `DOCUMENT_DIGEST_MAX_ITEMS` (50–500, default 200) rows per e-mail | — |
| Ownership | One rule (`documentOwnerTenant`, `documentReminderSubject`, `reminderStillCurrent`) for the in-app scan, the scheduled digest, the manual digest and delivery. A document whose tenant stamp conflicts with its owner reminds nobody | — |
| Contract and workflow deadlines (R-3) | Deduplicated in `notification_subject_ledger`; the contract scan's `LIMIT 5000` removed | §6 "Out of scope" |
| Note reminders (BD-34) | Event `NOTE_REMINDER_DUE`, class `SCHEDULED` (e-mail deferred on weekends; in-app immediate), category `Reminders`; one ledger claim per channel and reminder version; the assignee's eligibility re-checked at delivery; an ineligible reminder is suppressed with a reason, never reassigned; no note text, person name or note id in the content | — |
| Appointment reminders (BD-35) | Event `APPOINTMENT_REMINDER_DUE`, same path and rules; sent only at the explicitly entered reminder time; content excludes type, location, notes and the person's name | — |
| Bulk finance (BD-42) | No notification per record in a batch | — |

**Still not done:** public holidays and quiet hours; tenant-specific rules and intervals; recurring reminders; a back-off for non-digest retries; a re-check of the document type and interval configuration at digest delivery (`60` §10). BD-08 (platform recipients) pending.

## 11. Phase 7A changes (`0f28b35`; approvals 1.1 P7A and 1.5 BD-08, `77`)

Where this section differs from §10 or earlier sections, this section applies.

| Topic | Rule after Phase 7A | Replaces |
|---|---|---|
| Company-data recipients (BD-08) | A notification that carries company data goes only to **current members of that company who hold the permission there**. The document digest (scheduled, Send Me, Send All) computes recipients per company from current memberships with a digest role **and** `documents:read`. Platform authority (PlatformAdmin at any level) gives **no** automatic blanket access: a platform administrator without a membership receives no company rows; an operator receives only the rows of companies it is a permitted member of | Platform administrators could receive company rows by platform authority |
| Platform events (BD-08) | Platform-wide events are delivered to recipients whose **own effective permissions** contain the event's permission; the `System Admin` role name is no bypass (BD-07). The unused `audit:read` requirement of `SYSTEM_AUDIT_ALERT` is now the existing `logs:read` | Role-name shortcut |
| Delegation | No cross-company delegation mechanism exists; none is created or implied. An explicit, specific delegation (the approval's alternative to membership) would need its own design and approval | — |
| Expiry reminder at delivery (REV-076) | An `EXPIRING_SOON` reminder is revalidated at delivery against the **current** interval configuration (the document-type override, else the global default) and the document's current type. An interval that was removed (configuration changed, document re-typed) between scan and delivery is **cancelled as `CONFIG_CHANGED`**, not delivered | §10 "Still not done: a re-check of the document type and interval configuration at delivery" |
| Legacy weekend deferral (C3) | The Phase 5 key `notifications.documentDigestDeferredUntil` is adopted **once** as a durable digest run (`SCHEDULED:<Bratislava date>` slot) in the same transaction that removes it (`DELETE … RETURNING`, one instance wins); the regular run of that day and the adopted run are the same run. An invalid value is left in place and reported, never guessed. Nothing is written at start-up | §10 weekend digest note on the legacy key |

**Tests.** `61-phase7a-notifications`: `P7A-BD08-SEND-ALL-01`, `P7A-REV076-CONFIG-CHANGED-01`, `P7A-LEGACY-DEFERRAL-01`; `35` `P3-DIGEST-PLATFORM-01` rewritten as a behavioural BD-08 test; the pure recipient self-test models role permissions.

**Operational.** Whether production holds a pending legacy deferral key is a Phase 7B read-only item (`74` item 18). Recipients after release depend on the production role grants (`74` item 11).

**Still not done (unchanged by Phase 7A):** public holidays and quiet hours; tenant-specific notification rules and intervals; recurring reminders; back-off for non-digest retries; an operator reset for a `FAILED` digest run; ledger retention.

## 12. Phase 7A-RBAC (2026-12-06 authorization; `80`, `81`, `83`, `85`)

No delivery rule of §1 – §11 changed. What changed is **who holds the permissions** the recipient rules read, and the safety of changing them.

| Topic | Rule after Phase 7A-RBAC |
|---|---|
| Recipient permissions follow the final matrix | Recipients are still computed from each user's **effective** permissions in the company (BD-07 / BD-08). Those now come from the final matrix (`81` §2). Document digests still need a digest role (System Admin, HR Manager, Compliance Officer) **and** `documents:read` in that company; R-09 keeps Finance away from document data, and Finance is not a digest role. Read Only keeps `notifications:read` (R-11 allowlist), so it still reads its own in-app notifications; it receives no audit or system-log alerts (`logs:read` is outside the Read Only allowlist) |
| Existing installations | Notification audiences change only when grants change, and grants change only through a reviewed change set (D-07, `82` §3). Start-up, seeding and definition registration grant nobody, so an upgrade alone does not add or remove a recipient. The audience after release depends on the production grants (`74` items 23 – 27) |
| Own preferences (S-1) | Every standard role may change its **own** notification preferences through `PATCH /users/preferences` (`OwnAccount`, `83` §1). The value must be an object of known keys with boolean values (`VALIDATION.*` otherwise; `P7AR-S1-PREFS-VALIDATION-01`) |
| Membership changes (D-01) | A removed or demoted member stops being a recipient at the next audience computation: audiences are computed from current memberships and the role held there, and the membership change is atomic and audited (`83` §2). Already queued notifications are revalidated at delivery as before (Phase 5/6) |
| Import notification (D-03) | The bulk user-import result notification is sent after the rows have committed, never for a rolled-back row (`83` §3.4) |
| `membership_permission_overrides` | Not read by any recipient computation (REV-080; proposal only, `85` §5) |

**Tests.** The Phase 5–7A notification groups (including `61-phase7a-notifications`) are unchanged and pass under Profile A (explicit-grant fixture). They are not part of the Profile B run (`84` §1); the default-role notification surface is covered there by the R-11 Read Only and R-09 Finance checks and by the browser default-role acceptance (`84` §4).

**Still not done:** as in §11.
