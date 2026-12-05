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
