# 62 — Notification Reliability Completion (Phase 6, Package A)

Package A completes the notification reliability items REV-066 to REV-071, R-3 and R-4. The scheduled document digest is now a durable, resumable run stored in the database. It sends each due, previously unsent e-mail reminder once, filters every row on the recipient's preference for that row's event, and checks every reminder again immediately before delivery. Contract and workflow deadline reminders use a durable subject ledger instead of the earlier probes. Platform authority is read again inside sensitive write transactions. All evidence is local: the tests use a fixture database and a captured e-mail transport. No production migration was run and no real e-mail was sent.

## 1. Scope and evidence

| Field | Value |
|---|---|
| Authorization | Phase 6 authorization, §4 "Package A — Complete Notification Reliability" (A1–A8); decisions P6-DIGEST-POLICY (§1.10) and P6-NOTIFICATION-SCHEMA (§1.11) |
| Commits | `812bafb` schema · `36db0c5` digest, preferences, subject ledger · `a5113b5` platform revalidation, Send All · `c8d6a63` tests |
| Migration | `backend/prisma/migrations/saas_twp6_1_notification_reliability/` (`migration.sql`, guarded `migration.down.sql`) |
| Code | `backend/src/notifications/document-digest.cron.ts`, `document-reminder-eligibility.ts`, `notifications.service.ts`, `notification-email-worker.service.ts`, `notifications-admin.controller.ts`; `backend/src/email/email.service.ts`; `backend/src/auth/actor-revalidation.ts`, `auth/strategies/jwt.strategy.ts` |
| Tests | `backend/test/security/tests/48-phase6-notification-reliability.test.mjs`: **18** `secTest` ids, all listed in `backend/test/security/manifest.mjs`. Tests 35 and 47 were adapted to segmented delivery and the durable run, with the same assertions |
| Negative controls | NC-16 – NC-21 and NC-30 in `backend/test/security/negative-controls.mjs` (added after Package E, commit `c695fed`; NC-20 corrected and NC-30 added in the gate work). Their results are reported in doc 61, not here |
| Not claimed | Exactly-once e-mail delivery. Delivery from the outbox to the provider is **at least once** (§3.8) |

**Traceability note.** The commit messages of `36db0c5` and `a5113b5` number some items differently from the authorization. For example, they label the ownership rule "REV-069" and the Send All protection "REV-070". This document follows the authorization's numbering, which the test file's `sec:` tags also use.

---

## 2. Items

### 2.1 REV-066 — Per-event digest preferences

**Defect (authorization A1).** `recipientWantsDigestEmail()` returned true if *any* digest event was enabled, and the recipient then received the whole visible alert table. An enabled preference for one event therefore allowed delivery of unrelated events. The authorization also requires an explicit opt-out to be told apart from a temporary lookup failure: "An unreadable preference must never become permission to deliver, but temporary failure must not permanently consume a valid reminder."

**Change.**

- `recipientWantsDigestEmail()` was removed.
- `NotificationsService.channelDecision(userId, event, channel)` was added. It returns `YES`, `NO` or `UNKNOWN`. `UNKNOWN` means the preference could not be read (a database error). A stored matrix that is present but malformed (not a JSON object) is `NO` since `5a05873`: it is a persistent state, never permission to deliver, and retrying cannot change it; this keeps the Phase 5 rule of `P5-OUTBOX-REVALIDATE-01` (cancelled `PREFERENCE_OFF`). Before that commit it was `UNKNOWN`; the full suite caught the resulting regression (`61` §1).
- Scheduled digest scan (`DocumentDigestCron.scanBatch`). Each candidate reminder is assigned its event (`DOCUMENT_EXPIRING_SOON`, `DOCUMENT_EXPIRED` or `DOCUMENT_REJECTED`) and checked against the preference for that event:
  - `NO`: the reminder is skipped and counted as `skippedPreference`.
  - `UNKNOWN`: the reminder is skipped and counted as `unknownPreference`. No ledger key or item is written, so the next run finds the reminder again.
- Delivery (`prepareDigestDelivery`). The preference for each event in the message is read again:
  - `UNKNOWN` throws, and the outbox row is retried after `DIGEST_RETRY_MS` (15 min).
  - Any value other than `YES` cancels the item as `PREFERENCE_OFF`.
- Manual digest (`runOnce`, used by Send Me and Send All). A row is included only when the recipient's preference for that row's event is `YES`. An unreadable preference excludes the row (fail closed).
- In-app expiry scan (`emitDocumentExpiry`). It uses `channelDecision(...) !== 'YES'` and skips the reminder without claiming the ledger key.

**Closure evidence (test 48).**

| Test id | What it asserts |
|---|---|
| `P6-DIGEST-PREF-EVENT-01` | Five recipients with different preference sets: expiring only, expired only, rejected only, expiring + rejected, all off. Each receives exactly the rows for the events they enabled. The all-off recipient gets no e-mail and no digest items. Digest items exist only for wanted reminders and are `SENT`. Send Me applies the same per-row rule |
| `P6-DIGEST-PREF-UNKNOWN-01` | `channelDecision` is patched to `UNKNOWN` for one recipient. Nothing is sent. No digest item and no `EMAIL` ledger key exist. The run report shows `unknownPreference ≥ 1`. On the next day, with the preference readable, the reminder is delivered once and its item is `SENT` |
| `P6-DIGEST-PREF-QUEUED-01` | The reminder is queued for two recipients. Recipient 1 turns the preference off: its item is `CANCELLED` / `PREFERENCE_OFF` and nothing is sent. Recipient 2's preference is unreadable at delivery: its item stays `QUEUED`. After the 15-minute back-off it is delivered once and becomes `SENT` |

Negative control (result reported in doc 61): **NC-16**. With this mutation, a `NO` preference still counts the skip but no longer excludes the row. Guarding test: `P6-DIGEST-PREF-EVENT-01`.

### 2.2 REV-067 — E-mail reminder intervals and deduplication

**Defect (authorization A2).** "The existing expiry reminder ledger protects the IN_APP channel, while EMAIL remains unused. The current daily digest also uses a fixed 60-day alert window." P6-DIGEST-POLICY requires the scheduled digest to aggregate only eligible, due, previously unsent logical reminders. It must use configured intervals, type overrides, event preferences, current authorization and durable duplicate prevention. Send Me must stay separate from scheduled delivery history, and Send All must be protected by explicit authorization.

**Change.**

- **Shared reminder rule.** `document-reminder-eligibility.ts` provides `dueDocumentReminder()` and `lifecycleOf()`. The due reminder is computed at the run's `scheduledFor` instant:
  - BD-22 calendar in Europe/Bratislava.
  - BD-37 closest reached interval: type override, else global default, else the built-in 60/30/14/7.
  - `REJECTED` and `EXPIRED` use interval 0.
  - The scan no longer uses the 60-day dashboard window. Its document read is bounded by `MAX_REMINDER_DAY` (365 days ahead), plus all `REJECTED` and `EXPIRED` documents.
- **EMAIL ledger.** Each logical e-mail reminder is one `EMAIL` key in the existing Phase 5 `notification_dedup_ledger`. The key is unique on `(tenantKey, recipientUserId, documentId, expiryLifecycle, eventType, intervalDays, channel)`. The key and its `notification_digest_items` row are written in one set-based statement inside the scan batch's transaction (`INSERT … ON CONFLICT DO NOTHING`).
- **No retrospective reminder.** A candidate is not inserted if the same tenant, recipient, document, lifecycle and event already holds a key with a *smaller* interval. A larger interval that was missed is never sent late. Distinct intervals reached on different days (Saturday 10, Sunday 9) are still kept, because each day's run evaluates at its own `scheduledFor`.
- **Delivery states.** See §3.6. An item becomes `SENT` only in the transaction that records the transport's acceptance.
- **Send Me and Send All** (`runOnce`) are a live snapshot that uses the dashboard's 60-day window (`EXPIRING_SOON_DAYS`). They consume no ledger key and write no digest item.
- **Send All authorization** (`notifications-admin.controller.ts`):
  - requires `@PlatformOnly('SUPER')`;
  - runs under a durable lock (`system_settings` key `notifications.digestSendAllLock`, 30 min expiry); a concurrent request gets 409 `NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING`;
  - writes a `platform_audit_logs` row with action `NOTIFICATIONS_DIGEST_SEND_ALL` and the result counts. The audit write happens after the send and is best-effort: a failed audit insert does not undo the send.
- **Send Me** keeps the controller's class-level `@PlatformOnly('OPERATOR')` gate.
- **Send All compatibility review** (requested by A2). Send All does not bypass recipient preferences or authorization:
  - It uses the same per-row preference rule as the scheduled digest.
  - Recipients are each tenant's current members with a digest role and `documents:read`, plus the existing platform recipients (BD-08 pending).
  - It does not read or write the scheduled ledger. A recipient can therefore receive in a Send All snapshot documents that the scheduled digest already reported. This is the existing "manual snapshot" behaviour. No new policy was introduced.

**Closure evidence (test 48).**

| Test id | What it asserts |
|---|---|
| `P6-DIGEST-NO-REPEAT-01` | Day 1: an expired document and an expiring document are both e-mailed. Send Me shows the live state and does not change the `EMAIL` ledger count. Day 2: the expired document is not e-mailed again. The expiring document is e-mailed again only because it reached its next interval. Its items are `30:SENT, 14:SENT` |
| `P6-DIGEST-WEEKEND-INTERVALS-01` | A type with intervals 10 and 9. Interval 10 is reached on Saturday and interval 9 on Sunday. Nothing goes out on the weekend. On Monday 08:00 both items are `SENT` in the same outbox message. The e-mail contains one table row (the most urgent). All three runs are `COMPLETED` |
| `P6-DIGEST-DELIVERY-OUTCOMES-01` | Right after the flush, the item is `QUEUED` and the outbox row is `PENDING`: an outbox row is not counted as delivery. Items reach `SENT` only with acceptance (detail in §2.3) |
| `P6-DIGEST-SEND-ALL-AUTH-01` | Send All by a platform OPERATOR, a tenant System Admin or an HR Manager → 403. With the lock held → 409 `NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING`. As SUPER: succeeds, writes an audit row with a numeric `emailsSent`, and releases the lock. Send Me as OPERATOR → 200/201. Neither changes the `EMAIL` ledger count. `GET …/document-digest/runs` is readable by an OPERATOR and returns runs with `slotKey` and `remaining` |

Negative control (result reported in doc 61): **NC-17**. The mutated digest inserts a fresh, never-conflicting ledger interval every run. Guarding test: `P6-DIGEST-NO-REPEAT-01`.

### 2.3 REV-068 — Durable digest execution and weekend deferral

**Defect (authorization A3).** "The current deferred digest deletes its deferral record before completing delivery. An ordinary weekday run can also consume the weekend deferral prematurely." The Phase 5 mechanism was the `system_settings` key `notifications.documentDigestDeferredUntil`, consumed with `DELETE … RETURNING`.

**Change.**

- The `system_settings` deferral key and its check were removed. The current code no longer reads that key.
- Each scheduled day is one row in `notification_digest_runs`, keyed `SCHEDULED:<Bratislava date>`. On Saturday and Sunday the row's `eligibleAt` is Monday 08:00 Europe/Bratislava. Runs are never deleted to prevent a duplicate.
- Runs are claimed with a token and a lease. At most one run is `RUNNING`, enforced by a partial unique index.
- Progress (phase, scan cursor, flush cursor, counters) is persisted, so a crashed run resumes where it stopped.
- A worker whose lease expired and was recovered can no longer write (`DigestClaimLost`).
- Earlier weekend runs delegate their items to the last eligible run, so Monday produces one e-mail per recipient.
- The full design is in §3.

**Closure evidence (test 48).** The table maps each A3 acceptance case to its test.

| A3 acceptance case | Test id | What it asserts |
|---|---|---|
| Monday run before 08:00 | `P6-DIGEST-MONDAY-EARLY-01` | A Monday 07:00 run sends the Monday reminder. The Saturday run stays `PENDING` with `eligibleAt` 08:00. At 08:00 the Saturday run executes once and becomes `COMPLETED`. It sends nothing further: its interval 10 is superseded by the 9 already recorded, so the items show only `9` |
| Scheduled and deferred coinciding at 08:00 | `P6-DIGEST-WEEKEND-INTERVALS-01` | The Saturday, Sunday and Monday runs are all eligible at Monday 08:00. The result is one e-mail with both intervals kept, and all three runs `COMPLETED` |
| Two concurrent instances | `P6-DIGEST-INSTANCES-01` | Two `scheduledRun` calls at the same instant create one run (same `runId`, `executed` total 1, `COMPLETED`). Draining both workers sends one e-mail |
| Worker crash before delivery | `P6-DIGEST-CRASH-RESUME-01` (mid-scan); `P6-DIGEST-DELIVERY-OUTCOMES-01` (outbox row claimed, then abandoned) | Crash resumes: see the next row. Abandoned outbox claim: the row is left `SENDING` with a dead token, is not touched before its 10-minute lease ends, then is recovered and delivered exactly once (`RECOVERED_DELIVERED_ONCE`) |
| Worker crash during partial recipient delivery | `P6-DIGEST-CRASH-RESUME-01` | Batch sizes are set to SCAN 20 and FLUSH 3 recipients. Worker A stops after 2 scan steps. The run is `RUNNING` / `SCAN` with a durable cursor. Another instance cannot take the run before the lease expires. After expiry the run is recovered and resumed at the same cursor (`attemptCount` 2). That worker drives the run into `FLUSH` and stops after one flush step. Worker A's later attempt fails with `DigestClaimLost` and writes no item. A third worker completes the run (`attemptCount` 3). Each document has exactly one item, which is `SENT`, and appears exactly once in the delivered mail. The crash is simulated between flush batches (outbox creation). A crash inside the transport is covered by `DELIVERY-OUTCOMES-01` |
| Crash after provider acceptance | `P6-DIGEST-DELIVERY-OUTCOMES-01` | The transport throws after recording the message. The message is handed over again on each attempt (3 times). The row ends `FAILED` and the item ends `FAILED`. This is the documented at-least-once boundary |
| Provider rejection | `P6-DIGEST-DELIVERY-OUTCOMES-01` | Attempt 1 is rejected: row `PENDING`, `attemptCount` 1, item still `QUEUED`. After 3 attempts at 15-minute back-off: row `FAILED`, `attemptCount` 3, item `FAILED` |
| Restart and recovery; expired lease; stale worker | `P6-DIGEST-CRASH-RESUME-01` | As above. Recovery happens at the run level (`recoverExpiredRuns`) and the stale worker is refused |
| DST weekend; year boundary | `P6-DIGEST-CALENDAR-01` | Saturday 2027-03-27 → `eligibleAt` 2027-03-29T06:00Z (08:00 CEST, after the DST change). Friday 2027-12-31 is not deferred. Saturday 2028-01-01 → 2028-01-03T07:00Z. All three runs then execute to `COMPLETED` |

Test 47 `P5-DIGEST-WEEKEND-01` was rewritten for the durable run. It checks one `PENDING` run per weekend day with `eligibleAt` Monday 08:00, nothing executed or sent at 07:59, both runs executed once at 08:00 by two concurrent callers, and one e-mail per recipient.

**Not covered by test 48.** Stale settlement on an *outbox* row (a worker settling after its outbox claim was recovered) is protected by the Phase 5 claim-token condition in `settle()`. No test-48 case exercises it directly.

Negative controls (results reported in doc 61):

- **NC-18**: a run is claimed whatever its `eligibleAt`. Guarding tests: `P6-DIGEST-MONDAY-EARLY-01`, `P6-DIGEST-WEEKEND-INTERVALS-01`, `P6-DIGEST-CALENDAR-01`.
- **NC-19**: the run lock no longer checks the claim token. Guarding test: `P6-DIGEST-CRASH-RESUME-01`.

### 2.4 REV-069 — End-to-end bounded digest processing

**Defect (authorization A4).** "The existing cursor-based query removes the former 5,000-record limit but accumulates all pages in memory." A4 requires bounds through the whole pipeline, no silent truncation, durable progress, and observable counts for scanned, eligible, queued, deferred, delivered, cancelled, failed and remaining. It also requires a test with a population larger than 5,200 documents.

**Change.** The bounds below are configurable implementation safeguards, not product rules.

| Stage | Bound | Where |
|---|---|---|
| Document read (scheduled scan) | `SCAN_BATCH` = 500 per batch, id-ordered cursor persisted in `scanCursor` | `DocumentDigestCron.scanBatch` |
| Owner enrichment | One `reminderOwners()` call per scan batch (≤ 500 documents) | `NotificationsService.reminderOwners` |
| In-memory accumulation | Candidates exist for one batch only; ledger keys and items are written in that batch's transaction | `scanBatch` |
| Recipient processing | `FLUSH_BATCH` = 100 recipients per flush step, keyset cursor persisted in `flushCursor` | `flushBatch` |
| Rows per e-mail | `MAX_ITEMS_PER_EMAIL`: env `DOCUMENT_DIGEST_MAX_ITEMS`, accepted range 50–500, default 200. Each segment is its own transaction | `flushBatch`, manual `runOnce` |
| HTML size | Bounded indirectly by rows per e-mail. No byte limit is enforced | — |
| Provider calls | One row at a time per worker pass; at most 50 rows claimed per pass (`BATCH_SIZE`); one pass per instance at a time (`running` flag); claims across instances use `FOR UPDATE SKIP LOCKED` | `NotificationEmailWorker.runOnce` |
| Provider timeout | `EmailService.PROVIDER_TIMEOUT_MS` = 30 s; a timeout is a failed attempt | `email.service.ts` |
| Run resources | Lease 10 min, renewed every batch; scan transaction timeout 120 s; flush segment 60 s; `MAX_RUN_ATTEMPTS` 5 | `document-digest.cron.ts` |

**Counters.**

- Persisted in `notification_digest_runs.counters`: `scanned`, `eligible`, `queued`, `skippedPreference`, `unknownPreference`, `messages`, and `deferred` (see §5.3).
- `runReport()` adds, from the items: `delivered` (SENT), `cancelled`, `failed`, and `remaining` (PENDING + QUEUED).
- `runReport()` also returns a boolean `deferred`: a run that is `PENDING` with `eligibleAt` > `scheduledFor`.
- `GET /notifications/admin/document-digest/runs` returns the 14 most recent runs with this report.

**Closure evidence (test 48).**

| Test id | What it asserts |
|---|---|
| `P6-DIGEST-BOUNDED-01` | 6,000 alert documents: 3,500 in tenant A and 2,500 in tenant B. Every `document.findMany` of the run is observed through a proxy. The number of reads is ≥ ⌈6000 / `SCAN_BATCH`⌉ and every `take` is ≤ `SCAN_BATCH`. Each tenant's HR recipient receives all of its own rows (3,500 and 2,500) and none of the other tenant's. Tenant A's rows arrive in ≥ ⌈3500 / `MAX_ITEMS_PER_EMAIL`⌉ segments, none larger than `MAX_ITEMS_PER_EMAIL`. Report: `scanned` and `queued` ≥ 6,000, `delivered` ≥ 6,000, `remaining` 0, `messages` ≥ the segment count |
| `P6-DIGEST-CRASH-RESUME-01` | The scan cursor is durable: progress survives a crash and is resumed, not restarted (also tagged REV-069) |

**Limit of the evidence.** The test proves the read batch size and the segment size, as A4 asks ("verify actual memory-processing bounds and message segmentation"). It does not measure process memory. The manual Send Me / Send All path bounds memory **per recipient**: each recipient's buffer is flushed at `MAX_ITEMS_PER_EMAIL` rows. Total memory in that path grows with the number of recipients. This is a code-reading observation and was not measured.

No negative control in NC-16 – NC-21 targets REV-069. NC-15 (Phase 5) guards the cursor read in test 47.

### 2.5 REV-070 — Document ownership and delivery revalidation

**Defect (authorization A5).** Document eligibility and authorization were not unified across the expiry scanner, in-app reminder creation, scheduled digest, manual digest, e-mail outbox, deferred delivery and retry. A5 requires:

- verifying owner attribution and rejecting conflicting or unresolvable ownership, without inferring a platform event;
- immediately before delivery, revalidating the recipient (existence, active, address, membership, capability, preference) and the document (ownership, tenant, type, lifecycle, event, mute, archive, deletion, renewal);
- separating temporary failures from permanent ineligibility.

**Change.**

- **One rule.** `document-reminder-eligibility.ts`:
  - `documentOwnerTenant()`: the owner's tenant stamp and its agency's tenant must agree, and the document's own stamp, when set, must agree with the owner. Anything else returns `null`.
  - `documentReminderSubject()` rejects, in this order: `DOCUMENT_DELETED`, `DOCUMENT_ARCHIVED` (a renewal archives the original), `DOCUMENT_MUTED`, `OWNER_UNSUPPORTED`, `OWNER_MISSING`, `OWNER_DELETED`, `TENANT_MISSING`, `TENANT_CONFLICT`.
  - `reminderStillCurrent()` returns `LIFECYCLE_CHANGED` (the expiry date was corrected) or `STATE_CHANGED` (the document is no longer in the announced state).
  - The rule is used by the in-app scanner, the scheduled scan, the manual digest and digest delivery.
- **In-app creation.** `checkDocumentExpiry` applies the rule per batch. `emitDocumentExpiry` also requires the audience tenant to equal the authoritative tenant. Inside the ledger-claiming transaction, `documentStillReminderSubject()` reads the document again `FOR SHARE` together with its owner. If the document is no longer the same subject, `ReminderIneligible` rolls the claim back and nothing is consumed.
- **Digest delivery** (`prepareDigestDelivery`), immediately before the transport. Results by condition:

| Condition | Outcome |
|---|---|
| Recipient missing, deleted, not `ACTIVE`, no e-mail, or e-mail different from the queued address | Whole message `RECIPIENT_INACTIVE` |
| Recipient no longer a current member with a digest role and `documents:read` in the item's tenant, and not a platform digest recipient | Item `RECIPIENT_REVOKED` |
| Preference for the item's event not `YES` | Item `PREFERENCE_OFF` |
| Preference unreadable | Exception → retry |
| Document fails `documentReminderSubject()` | Item cancelled with that reason |
| Authoritative tenant differs from the item's tenant | Item `TENANT_CHANGED` |
| Lifecycle or state changed | Item `LIFECYCLE_CHANGED` / `STATE_CHANGED` |
| No item left | Message `NO_ELIGIBLE_ITEMS` |

  Item cancellations are conditional on the worker still holding the outbox claim.
- **Other outbox rows that carry a `documentId`** (`revalidateOutboxDelivery`). The ownership rule is applied in addition to the Phase 5 checks. A document whose authoritative tenant is not the row's tenant becomes `DOCUMENT_INELIGIBLE`.
- **Send All** became SUPER-only (§2.2).

**Closure evidence (test 48).**

| A5 test case | Test id | Assertion |
|---|---|---|
| Foreign-stamped document | `P6-INAPP-OWNERSHIP-01` | A document stamped with tenant B but owned by a tenant-A employee: no in-app notification and no `IN_APP` ledger key |
| Concurrent scheduler and document mutation | `P6-INAPP-OWNERSHIP-01` | The in-app claim waits on the document row lock while the test archives the document and commits. Result: no notification and no ledger key (`RECHECKED_IN_TX`). Control: an ordinary tenant-A document in the same scan is reminded |
| Owner reassignment | `P6-DIGEST-REVALIDATE-01` | The owner moves to tenant B after queuing → `TENANT_CONFLICT` or `TENANT_CHANGED` |
| Tenant membership revocation | `P6-DIGEST-REVALIDATE-01` | Membership `REMOVED` → `RECIPIENT_REVOKED`, no e-mail |
| Permission removal | `P6-DIGEST-REVALIDATE-01` | Role changed to Recruiter → `RECIPIENT_REVOKED`, no e-mail |
| Preference change | `P6-DIGEST-PREF-QUEUED-01` | `PREFERENCE_OFF` (§2.1) |
| E-mail address change | `P6-DIGEST-REVALIDATE-01` | `RECIPIENT_INACTIVE`; nothing sent to either the old or the new address |
| Muted / archived / renewed after queuing | `P6-DIGEST-REVALIDATE-01` | `DOCUMENT_MUTED`, `DOCUMENT_ARCHIVED`, `DOCUMENT_ARCHIVED` (renewal) |
| Expiry date corrected after queuing | `P6-DIGEST-REVALIDATE-01` | `LIFECYCLE_CHANGED` |
| Deleted after queuing | `P6-DIGEST-REVALIDATE-01` | `DOCUMENT_DELETED` |
| Temporary lookup failure | `P6-DIGEST-REVALIDATE-01` | Every preference read returns `UNKNOWN` on the first delivery pass: the control item stays `QUEUED` and nothing is sent. After the back-off it is `SENT`. Captured content: no cancelled document appears in the delivered e-mail |

**Limits of the evidence.**

- The transient failure is simulated at the preference lookup. A thrown error in the authorization lookup (`tenantAudience`) inside `prepareDigestDelivery` would follow the same path (exception → retry). This was confirmed by reading the code, not by a test.
- The scheduled scan's foreign-stamp exclusion uses the same `documentReminderSubject()` call. The foreign-stamp case is tested on the in-app path only.

Negative controls (results reported in doc 61):
- **NC-20**. The document's own tenant stamp wins over its owner. Guarding test: `P6-DIGEST-REVALIDATE-01` (step `OWNER_MOVED`). The in-app path keeps two further independent checks (the audience tenant is derived from the owner and compared with the subject tenant in `emitDocumentExpiry` and again in `documentStillReminderSubject`), so `P6-INAPP-OWNERSHIP-01` correctly still passes under this single mutation; NC-20 first named it as the guard and was corrected.
- **NC-30**. The conflict rule (`if (docTenant && docTenant !== ownerTenant)`) in `document-reminder-eligibility` is disabled, so a document whose tenant stamp conflicts with its owner's tenant is silently treated as a reminder subject of the owner's tenant instead of reminding nobody. Guarding test: `P6-INAPP-OWNERSHIP-01`.

### 2.6 REV-071 — Platform authority revalidation

**Defect (authorization A6).** "The platform branch of `actor-revalidation.ts` currently verifies unchanged agency identity without fully revalidating the actual PlatformAdmin record and required privilege level."

**Change.**

- `revalidateActorInTx()` keeps the unchanged-agency check. On the platform branch it now also reads the caller's `platform_admins` row `FOR SHARE`. It refuses with 403 `AUTH.PLATFORM_AUTHORITY_REVOKED` when the row is missing or its level is below the level the operation needs.
- The needed level is `opts.platformLevel` if given, otherwise the request's `requiredPlatformLevel`, otherwise `OPERATOR`.
- `JwtStrategy` now puts `requiredPlatformLevel` (from `requiredPlatformLevelFor(req)`) on the request user.
- The applicants controller passes it through for bulk actions and conversion. Those callers build an explicit actor object rather than passing `req.user`.
- The tenant branch (membership and tenant `FOR SHARE`, optional capability requirement) is unchanged.

**Helper call sites in the working tree at the time of writing.** Several were added later by Packages C–E.

- `profile-notes.service.ts` (`liveNoteFor`, `create`)
- `pipeline.service.ts` (`addNote`, `deleteNote`)
- `applicants.service.ts` (`revalidateConversionInTx`)
- `note-reminders.service.ts`
- `appointments.service.ts`
- `finance/bulk-financial.service.ts` (`confirm`)

A grep finds no call to this helper in the documents or payroll-lock modules. Whether those paths re-read platform authority inside their transactions by some other means was **not verified** for this document.

**Closure evidence (test 48).** Both tests have a platform OPERATOR edit a profile note while the owner row is locked. The authority is changed while the edit waits on that lock.

| Test id | What it asserts |
|---|---|
| `P6-PLATFORM-DOWNGRADE-01` | Level lowered to `SUPPORT` while the edit waits → 403 `AUTH.PLATFORM_AUTHORITY_REVOKED`; the note is unchanged. With the level restored, the same edit succeeds (200) |
| `P6-PLATFORM-REMOVED-01` | The `platform_admins` row is deleted while the edit waits → 403 `AUTH.PLATFORM_AUTHORITY_REVOKED`; the note is unchanged |

A6 also asks for deterministic tests of membership revocation. Test 48 adds none. That case is covered by the earlier tests `PAY-LOCK-REVOKED-RACE-01` (test 29) and `P5-CONVERT-ACTOR-REVOKED-01` (test 46), which exercise the unchanged tenant branch.

Negative control (result reported in doc 61): **NC-21**. The in-transaction level check always passes. Guarding tests: `P6-PLATFORM-REMOVED-01`, `P6-PLATFORM-DOWNGRADE-01`.

### 2.7 R-3 — Contract and workflow deadline deduplication

**Defect (authorization A7).** "The existing contract-expiry and workflow deadline reminders still use older duplicate-detection probes." The removed probes were `wasContractTierNotified`, `wasContractEndedNotified` and `wasPipelineDeadlineNotified`. They searched `notifications` by `eventType` and a `params` field. The code comment in `notifications.service.ts` records that the rows the fan-out wrote carried no `eventType`, so the probes did not match them. The contract scan was also capped at `LIMIT 5000`.

**Change.** Both reminder types now use `notification_subject_ledger`, described in §4.

Negative controls: none of NC-16 – NC-21 targets R-3.

**Closure evidence (test 48).**

| A7 acceptance case | Test id | Assertion |
|---|---|---|
| Concurrent scans; multiple recipients; independent channels | `P6-SUBJECT-CONTRACT-01` | Two concurrent `checkEmployeeContracts` calls: one in-app row per recipient, with `eventType` `EMPLOYEE_CONTRACT_EXPIRING` and `tierDays` 14 (10 days left). One `IN_APP` key and one `EMAIL` key. A second scan adds nothing |
| Recipient revocation | `P6-SUBJECT-CONTRACT-01` | A recipient whose membership is `REMOVED` gets no row and no key |
| Changed contract expiry | `P6-SUBJECT-CONTRACT-01` | The end date changes after the e-mail was queued: the outbox row is `CANCELLED` with `SUBJECT_INELIGIBLE`. The next scan reminds again (new lifecycle) |
| Retry after failure | `P6-SUBJECT-CONTRACT-01` | `subjectStillValid` throws inside the claim: no key remains. The next scan claims both channels |
| Cut-over | `P6-SUBJECT-CONTRACT-01` | A pre-ledger in-app notification of the same tier is honoured: no second notification, and the `IN_APP` key is recorded |
| Ended contract | `P6-SUBJECT-CONTRACT-01` | An ended contract is reminded once (`EMPLOYEE_CONTRACT_ENDED`, over two daily scans). A `TERMINATED` employee's ended contract reminds nobody |
| Concurrent scans; rescheduled deadline | `P6-SUBJECT-WORKFLOW-01` | Two concurrent `checkPipelineDeadlines` calls: one `PIPELINE_DEADLINE_NEAR` with `tierHours` 4 (3 h left). Moving the deadline to 2 h is a new lifecycle → a second reminder |
| Closed or cancelled assignments | `P6-SUBJECT-WORKFLOW-01` | Stage completed after the e-mail was queued → outbox `CANCELLED` with `SUBJECT_INELIGIBLE`. A `WITHDRAWN` assignment is not reminded |

### 2.8 R-4 — Durable digest execution across instances

**Defect.** The authorization lists R-4 together with REV-068 under A3 ("REV-068 and R-4 — Durable Digest Execution Across Instances") and gives no separate defect text. This document reads R-4 as the multi-instance and resumable-delivery part of A3:

- one logical run across instances;
- database claims and leases, not in-memory flags only;
- recovered claims that cannot be settled by the old worker;
- persisted per-recipient and per-message outcomes;
- retry without resending completed batches;
- provider timeouts and bounded concurrency;
- the documented delivery boundary.

**Change.**

- Run claim and lease, partial unique index, token-conditional writes (§3.2–§3.3).
- Per-message outbox rows. Each digest item settles in the same transaction as its outbox row (`NotificationEmailWorker.settle`).
- Digest-message retry back-off `DIGEST_RETRY_MS` = 15 min.
- `reconcileDigestItems()`: an item still `QUEUED` on an outbox row that is already terminal takes that row's outcome.
- Provider timeout of 30 s.
- The at-least-once boundary is documented in code (`document-digest.cron.ts` header, `email.service.ts`) and in §3.8.

**Closure evidence (test 48).**

| Test id | Assertion |
|---|---|
| `P6-DIGEST-INSTANCES-01` | One run and one e-mail with two concurrent instances (§2.3) |
| `P6-DIGEST-CRASH-RESUME-01` | Lease respected, resume at the cursor, stale worker refused, no duplicate reminder (§2.3) |
| `P6-DIGEST-DELIVERY-OUTCOMES-01` | `SENT` only with acceptance, rejection → retry → `FAILED`, abandoned claim recovered and delivered once, re-send after a post-acceptance failure (§2.3) |
| `P6-DIGEST-BOUNDED-01` | Segmentation and counters (§2.4) |

**Not covered by a test.** The 30 s provider timeout: the tests replace `sendMail` with a recorder, so the real HTTP request path never runs.

Negative control (result reported in doc 61): **NC-19** (claim token, §2.3).

---

## 3. Durable digest design

### 3.1 Runs

Table `notification_digest_runs`:

| Column | Meaning |
|---|---|
| `slotKey` | `SCHEDULED:<YYYY-MM-DD>`, the **Europe/Bratislava** date of the cron tick. `UNIQUE`; `CHECK` on the format. `ensureRun()` inserts with `ON CONFLICT ("slotKey") DO NOTHING`, so two instances whose cron fires together share one run |
| `scheduledFor` | The tick instant. The reminder rule is evaluated at this instant, even when the run executes later (weekend deferral) |
| `eligibleAt` | `weekendDeferralUntil(now)` on Saturday or Sunday (next Monday 08:00 Europe/Bratislava, DST-aware), otherwise `scheduledFor`. `CHECK eligibleAt >= scheduledFor` |
| `status` | `PENDING` → `RUNNING` → `COMPLETED`, or `FAILED` |
| `phase` | `SCAN` → `FLUSH` → `DONE` |
| `scanCursor`, `flushCursor` | Last document id scanned; last recipient id flushed |
| `claimToken`, `claimedAt`, `leaseUntil` | Present exactly when `status = 'RUNNING'` (`CHECK`) |
| `attemptCount` | Incremented by every claim |
| `counters` | JSONB, persisted after every batch |
| `lastError` | Last recovery or failure note; `DELEGATED` on a delegated completion |
| `startedAt`, `completedAt` | `COMPLETED` ⇔ `phase = 'DONE'` and `completedAt` set (`CHECK`) |

### 3.2 Claim, lease and the single running run

- **Execution triggers.** The cron tick calls `scheduledRun()`, which runs `ensureRun()` and then `executeDueRuns()`. A 5-minute timer on every instance (`DUE_CHECK_MS`) also calls `executeDueRuns()`, which picks up deferred runs and runs whose worker died.
- **Claim.** `claimNextRun()` takes the earliest `PENDING` run with `eligibleAt <= now` (ordered by `scheduledFor`, `FOR UPDATE SKIP LOCKED`). It sets `RUNNING`, a fresh random `claimToken`, `claimedAt`, `leaseUntil = now + 10 min`, and `attemptCount + 1`.
- **One running run.** The partial unique index `notification_digest_runs_one_running ON (status) WHERE status = 'RUNNING'` refuses a second `RUNNING` row. The resulting unique violation is read as "nothing to claim". The migration verifies this index definition.
- **Token-conditional writes.** Every write of a claimed run is conditional on `id`, `claimToken` and `status = 'RUNNING'`: cursor, counters, items, outbox rows, phase change and completion. Scan and flush batches first lock the run row with that condition (`lockRun`, `FOR UPDATE`). If the condition fails, the step throws `DigestClaimLost` and writes nothing.
- **Lease renewal.** Each batch renews the lease.

### 3.3 Recovery and maximum attempts

- `recoverExpiredRuns()` runs before every claim. It moves a `RUNNING` run whose `leaseUntil` has passed back to `PENDING`, or to `FAILED` once `attemptCount >= MAX_RUN_ATTEMPTS` (5). It clears the claim and sets `lastError` = `lease expired; recovered (resumes at its persisted cursor)`.
- An error inside the worker (`releaseRun`) does the same immediately and records the error text, truncated to 1,000 characters.
- A recovered run resumes at its persisted `phase`, `scanCursor` and `flushCursor`, with its persisted counters.

### 3.4 Scan, delegation and flush

1. **SCAN.** Documents are read in id order, `SCAN_BATCH` at a time. A document is read if it is active, not muted, owned by an employee or applicant, and is `REJECTED`, `EXPIRED`, or expires within `MAX_REMINDER_DAY` days of `scheduledFor`. For each document:
   - ownership and lifecycle are checked with `documentReminderSubject()` on current data;
   - the due reminder is computed with `dueDocumentReminder(…, scheduledFor, …)`;
   - recipients are the owner tenant's current members with a digest role (System Admin, HR Manager, Compliance Officer) and `documents:read`, plus the platform digest recipients (existing semantics, BD-08 pending);
   - each recipient's preference for the event is applied (§3.7);
   - surviving candidates get ledger keys and `PENDING` items in the batch transaction (§3.5).
2. **Delegation.** When the scan finishes and another eligible run is still `PENDING`, the current run completes with `lastError = 'DELEGATED'` and leaves its items `PENDING`. On Monday 08:00 the Saturday run executes first, then Sunday's, then Monday's. Only the last run flushes, so each recipient gets one e-mail and keeps the intervals reached on Saturday and Sunday.
3. **FLUSH.** Recipients with `PENDING` items (from any run) are processed in keyset order, `FLUSH_BATCH` at a time:
   - An inactive or deleted recipient, or one without an e-mail address, has its items cancelled as `RECIPIENT_INACTIVE`.
   - Otherwise each segment of up to `MAX_ITEMS_PER_EMAIL` items becomes one outbox row in its own transaction: `eventType` `DOCUMENT_DIGEST`, `eventClass` `SCHEDULED`, `params` `{digestRunId, segment}`, and `notBefore` set to the flush instant (or Monday 08:00 on a weekend).
   - The segment's items become `QUEUED` with the `outboxId`.
4. **Deliver.** The outbox worker calls `prepareDigestDelivery()` (§2.5), then `sendPreparedDigest()`. The rendered table has one row per (document, event), showing the most urgent interval.

### 3.5 Ledger identity

| Element | Column in `notification_dedup_ledger` |
|---|---|
| Authoritative tenant | `tenantKey` (the owner tenant from `documentReminderSubject`) |
| Recipient | `recipientUserId` |
| Document | `documentId` |
| Expiry lifecycle | `expiryLifecycle`: the Bratislava expiry date `YYYY-MM-DD`, or `NO_EXPIRY`. A corrected expiry date starts a new lifecycle |
| Event | `eventType` |
| Interval | `intervalDays` (0 for EXPIRED and REJECTED) |
| Channel | `channel` = `EMAIL` (the in-app scanner uses `IN_APP` in the same table) |

- The unique index `notification_dedup_ledger_key` covers all seven columns.
- Each `EMAIL` key has exactly one `notification_digest_items` row: unique `ledgerId`, FK `ON DELETE RESTRICT`.
- The item also references its run (FK `ON DELETE RESTRICT`).

### 3.6 Delivery states

| A2 state | Representation |
|---|---|
| Logical reminder created | `EMAIL` ledger key + item `PENDING` |
| Pending delivery | Item `QUEUED` + outbox row `PENDING` |
| Claimed | Outbox row `SENDING` with `claimToken` (item stays `QUEUED`) |
| Sent / accepted by transport | Outbox `SENT` and item `SENT`, in one transaction, only after the transport returned acceptance |
| Retryable failure | Outbox back to `PENDING` with `lastError` and `notBefore` = now + 15 min; item stays `QUEUED` |
| Permanent failure | Outbox `FAILED` after `MAX_ATTEMPTS` (3) transport attempts; item `FAILED` |
| Cancelled / obsolete | Item `CANCELLED` with `cancelReason` (`CHECK`: reason required). The outbox row is `CANCELLED` when no item is left |

- The item `CHECK` constraint also requires an `outboxId` for `QUEUED` and `SENT`, and `settledAt` exactly for `SENT`, `CANCELLED` and `FAILED`.
- `attemptCount` counts only real transport calls: it is incremented just before `sendPreparedDigest`. A revalidation exception (for example an unreadable preference) does not count as an attempt.

### 3.7 Preference handling

| Decision | Scan | Delivery |
|---|---|---|
| `YES` | Candidate kept | Item kept |
| `NO` | Skipped, counted `skippedPreference`; no key written | Item `CANCELLED` / `PREFERENCE_OFF` |
| `UNKNOWN` | Skipped, counted `unknownPreference`; **not consumed**, so the next run finds it again | Exception: the outbox row is retried after 15 min; items stay `QUEUED` |
| `UNKNOWN` on a non-digest e-mail row (since `24affb2`) | — | `REVALIDATION_FAILED`: the row stays `PENDING` and is retried on the next worker tick |

### 3.8 Send Me and Send All

| | Scheduled digest | Send Me | Send All |
|---|---|---|---|
| Content | Due, previously unsent reminders | Live snapshot (dashboard 60-day window) | Live snapshot (dashboard 60-day window) |
| Ledger / items | Written | Not touched | Not touched |
| Recipients | Digest roles + `documents:read` per owner tenant; platform digest recipients | The caller only, with `documents:read` per tenant (any role) | Digest roles + `documents:read` per tenant; platform digest recipients |
| Per-row preference | Yes | Yes | Yes |
| Authorization | System schedule | `@PlatformOnly('OPERATOR')` (class level) | `@PlatformOnly('SUPER')` |
| Concurrency | One `RUNNING` run | — | Durable lock, 409 while held, 30-min expiry |
| Audit | Run row and counters | — | `platform_audit_logs` `NOTIFICATIONS_DIGEST_SEND_ALL` (best-effort, after the send) |
| Delivery | Outbox, revalidated, retried | Direct transport call, bounded segments | Direct transport call, bounded segments |
| Weekend | Deferred to Monday 08:00 | Not deferred | Not deferred |

**Delivery boundary.** If the provider accepts a message and the worker dies or fails before recording `SENT`, the claim is recovered and the message may be sent again. `DELIVERY-OUTCOMES-01` shows the same message handed over three times. No exactly-once guarantee exists with the provider. A provider timeout is a failed attempt, and the provider may still have accepted the message.

---

## 4. Subject ledger (R-3)

Table `notification_subject_ledger`:

- **Unique key** `notification_subject_ledger_key` on `(tenantKey, recipientUserId, subjectType, subjectId, lifecycle, eventType, interval, channel)`.
- **`CHECK` constraints:** `channel` is `IN_APP` or `EMAIL`; `subjectType` is `CONTRACT`, `WORKFLOW_PROGRESS`, `NOTE_REMINDER` or `APPOINTMENT_REMINDER` (the last two belong to Packages C and D); `interval >= 0`; `subjectId` and `lifecycle` are non-empty; `outboxId` is set only for `EMAIL`.
- **No fake document ids.** The subject has its own type and id.
- The migration verifies the index definition.

| Element | Contract (`CONTRACT`) | Workflow (`WORKFLOW_PROGRESS`) |
|---|---|---|
| Tenant | Audience tenant from `resolveAudience` (`'PLATFORM'` when null) | Same |
| Subject | Employee id | `candidate_stage_progress` id |
| Lifecycle | `contractEndDate` as an ISO instant (a changed end date is a new lifecycle) | `slaDeadline` as an ISO instant (a rescheduled deadline is a new lifecycle) |
| Event | `EMPLOYEE_CONTRACT_EXPIRING`, or `EMPLOYEE_CONTRACT_ENDED` (interval 0, not for `TERMINATED` employees) | `PIPELINE_DEADLINE_NEAR` |
| Tier | Unchanged 30 / 14 / 7 days; the closest reached tier is due | Unchanged 24 / 4 hours; the closest reached tier is due |
| Recipients | Roles System Admin, HR Manager, Recruiter (unchanged) | The stage's `RESPONSIBLE` users (unchanged) |
| Channel | `IN_APP` and `EMAIL`, separate keys | Same |
| Scan | Employees in id-ordered batches of 500 (the earlier `LIMIT 5000` is removed) | Progress rows in id-ordered batches of 500 |

**Mechanics** (`emitSubjectReminder`, `withSubjectLedgerClaim`):

1. For each recipient and channel whose preference is `YES`, the key is inserted with `ON CONFLICT DO NOTHING`.
2. Only a new claim runs the effect, inside the same transaction:
   - the subject is re-validated (`subjectStillValid`);
   - then the in-app row is created, or the outbox row is inserted and its id stored in the ledger row's `outboxId`.
3. If the effect raises `ReminderIneligible` or any error, the transaction rolls back and the key is released, so the next scan retries.
4. An unreadable preference (`channelDecision` ≠ `YES`) claims nothing.

**Validators.**

- `CONTRACT`: employee exists and is not deleted; `contractEndDate` equals the lifecycle; for `ENDED`, the employee is not `TERMINATED`.
- `WORKFLOW_PROGRESS`: progress `IN_PROGRESS` or `ACTIVE`; assignment `ACTIVE`; deadline equals the lifecycle; recipient is still `RESPONSIBLE` on the stage.
- At delivery, `revalidateOutboxDelivery` runs the Phase 5 checks and then the validator. A failing validator gives `SUBJECT_INELIGIBLE`.

**Cut-over.** `legacyNotificationExists()` treats an equivalent in-app notification written by the pre-ledger code as already delivered. It matches the recipient, subject, title key, `eventType IS NULL` and the tier params, and deleted rows count. The ledger key is still recorded, but no new row is written.

---

## 5. Operational notes

### 5.1 What an operator observes

- `GET /notifications/admin/document-digest/runs` (platform OPERATOR or higher) lists the 14 most recent runs. Each entry includes `slotKey`, `scheduledFor`, `eligibleAt`, `status`, `phase`, `attemptCount`, `counters`, `lastError`, `startedAt`, `completedAt`, `delivered`, `cancelled`, `failed`, `remaining` and `deferred`.

| What is seen | Meaning |
|---|---|
| `PENDING` with `deferred: true` | A weekend run waiting for Monday 08:00 |
| `PENDING` with `lastError` = `lease expired; recovered …` | A crashed run waiting to be resumed by the next due-run check (≤ 5 min) |
| `RUNNING` | Being processed; `leaseUntil` (in the table) shows when it can be recovered |
| `COMPLETED` with `lastError` = `DELEGATED` | A weekend run whose items were flushed by a later run. Its `remaining` count can stay above 0 until that later run flushes and the worker delivers |
| `COMPLETED` with `remaining` > 0 | Messages queued but not yet delivered by the outbox worker |
| `FAILED` | Five claims without completion. `lastError` holds the last error |

- Item-level reasons are in `notification_digest_items.cancelReason`. Outbox-level reasons are in `notification_email_outbox.lastError`, for example `not delivered: RECIPIENT_INACTIVE` or `… SUBJECT_INELIGIBLE`.
- Log lines are prefixed `[document-digest]`: tick result, due-run check failure, `claim lost`, run failure.
- `DOCUMENT_DIGEST_MAX_ITEMS` (50–500, default 200) is the only new environment setting. A value outside the range falls back to 200 without a warning.

### 5.2 Operationally pending

- **No production run.** The migration `saas_twp6_1_notification_reliability` has been applied only to the local fixture database. P6-NOTIFICATION-SCHEMA authorizes no production migration.
- **No real e-mail.** Every test uses a captured transport (an in-memory recorder that replaces `sendMail`). The harness refuses to run when a delivery key is configured. Test instants are in 2027–2028 so the fixture server's own background workers never claim a test run or message.
- **Provider behaviour not exercised.** The real HTTP request, the 30 s timeout and provider error responses were not exercised.
- **Leftover Phase 5 key.** A `notifications.documentDigestDeferredUntil` key from Phase 5 in an existing database is no longer read. A weekend deferral pending under that key when the new code starts would not be executed. The following Monday run evaluates reminders at its own instant. This is a code-reading observation.
- **The down script refuses to run** while any run, item or subject-ledger row exists ("roll forward instead").

### 5.3 Observations from code reading

These are facts about the current code, not decisions.

- The `deferred` field in the persisted `counters` is initialized but never incremented, so it is always 0. Deferral is visible only through the run's `eligibleAt` and the boolean `deferred` in the run report.
- A `FAILED` run has no operator action to reset it. Its `PENDING` items are flushed by the next successful run, because the flush selects `PENDING` items from any run. Documents it did not scan are evaluated again by later runs at their own instants.
- Digest delivery does not re-check the document **type** or the interval configuration. A reminder stays valid while its lifecycle and event state are unchanged. A5 lists "document type" among the delivery-time checks.
- ~~For non-digest outbox rows an unreadable preference at delivery cancelled the row as `PREFERENCE_OFF`.~~ **Fixed in `24affb2`**: `revalidateOutboxDelivery` (R-3 subject reminders, note and appointment reminders, other non-digest e-mail) reads the e-mail preference through `channelDecision`; `UNKNOWN` returns `REVALIDATION_FAILED`, the worker throws, and the row stays `PENDING` for the next tick (no back-off for non-digest rows; the throw path does not count an attempt). Only a readable `NO` cancels. Evidence: `P6-REM-RETRY-01` step `DELIVERY_RETRIED_NOT_CANCELLED` (`61` §2).
- The doc comment of the Send Me endpoint in `notifications-admin.controller.ts` still says it "stamps … un-digested document notifications". The code is a snapshot that consumes nothing (verified by `P6-DIGEST-NO-REPEAT-01` and `P6-DIGEST-SEND-ALL-AUTH-01`).
- **Not verified (A6 consumer review).** The payroll-lock and document modules do not call `revalidateActorInTx`. Whether they re-read platform authority inside their transactions by other means was not checked for this document (§2.6).

---

## 6. Open items / pending decisions

Only items that the authorization or the code explicitly leaves pending are listed.

1. **BD-08 (platform notification-recipient policy) stays pending.** Platform digest recipients keep the existing semantics: active PlatformAdmin, no home tenant, a digest role. Code: `platformDigestRecipients()`; A5: "Preserve BD-08 as pending".
2. **Production migration not authorized** (P6-NOTIFICATION-SCHEMA: "No production migration is authorized").
3. **Public-holiday scheduling stays pending.** Weekend deferral covers Saturday and Sunday only (§2 of the authorization; BD-36).
4. **Tenant-specific notification-rule overrides and recurring reminders stay pending** (§2 of the authorization). Intervals come only from the global default, the document-type override, or the built-in list.
