# 59 — Notification Operations Runbook (Phase 5)

| Field | Value |
|---|---|
| Scope | Operating the Phase 5 notification engine: outbox, weekend deferral, digest deferral, dedup ledger, mute, configuration |
| Status | Written for a **future** authorized deployment. No deployment, production migration, backfill or real e-mail is authorized. Every query below is read-only unless marked otherwise, and was exercised only on the local fixture |
| Related | `56` (policy), `57` (migrations), `55` (evidence) |

## 1. Components and schedules

| Component | Schedule | Notes |
|---|---|---|
| Expiry scan (`NotificationsService.checkDocumentExpiry`, part of `runAllChecks`) | At boot and every 6 hours | Cursor batches of 500. In-app reminders only (expiry e-mail is delivered by the digest) |
| E-mail outbox worker (`NotificationEmailWorker`) | Every 60 seconds | Up to 50 due rows per tick. Lease 10 minutes. 3 attempts |
| Document digest (`DocumentDigestCron`) | Daily at the configured Bratislava time (`system.documentDigestSchedule`); plus a 5-minute check for a weekend deferral | Cursor batches of 1,000 |
| Compliance alert scan | On demand (`GET /compliance/generate-alerts`) | Unchanged by Phase 5, except that archived documents' open alerts are resolved when they are archived |

Several application instances may run these at the same time. The ledger, the claim token and the digest deferral key keep that safe; the daily digest itself has no cross-instance lock (residual R-4, §6).

## 2. Outbox: reading the state

```sql
-- Overview (read-only)
SELECT status, "eventClass", "deferredReason", count(*)
  FROM notification_email_outbox GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- Weekend-deferred rows and when they become due
SELECT id, "eventType", "notBefore" FROM notification_email_outbox
 WHERE status = 'PENDING' AND "deferredReason" = 'WEEKEND' ORDER BY "notBefore" LIMIT 50;

-- Claims held longer than the lease (should be recovered on the next tick)
SELECT id, "claimedAt", "attemptCount" FROM notification_email_outbox
 WHERE status = 'SENDING' AND "claimedAt" < now() - interval '10 minutes';

-- Why rows were not delivered
SELECT "lastError", count(*) FROM notification_email_outbox
 WHERE status IN ('CANCELLED', 'FAILED') GROUP BY 1 ORDER BY 2 DESC;
```

| State | Meaning | Action |
|---|---|---|
| PENDING with a future `notBefore` | Weekend-deferred (Monday 08:00 Bratislava) | None |
| SENDING older than 10 minutes | A worker stopped mid-delivery | None; the next tick recovers it. The message may be sent twice (at-least-once) |
| CANCELLED `not delivered: <REASON>` | Revalidation refused delivery (recipient, permission, preference, address, subject tenant, document) | None. This is the intended protection |
| CANCELLED `document notifications muted` / `document archived` / `document renewed` | Cancelled by a mute or an archive | None |
| FAILED | Three transport refusals | Check the provider and `lastError`. Re-queueing a FAILED row is a manual, audited operation that needs authorization; it is not provided as a tool |
| SKIPPED_DIGEST | Digest-only event (sent in the digest) | None |

**Never** set `status = 'SENT'` by hand, and never clear `notBefore` to force a weekend send.

**Preferences fail closed.** Log lines `preference unavailable for <user>/<event>/<channel>; not delivering` or `readMatrix failed` mean that the preference read failed, so **nothing is delivered** to that user (`56` §8). The usual cause is a schema without the start-up columns `notification_preferences.preferences` and `roles.notificationDefaults`. The application's start-up drift-heal adds them; it logs `drift-heal: N/N statements applied`. Check the start-up log before anything else. Do not work around a failed read by treating it as consent.

## 3. Weekend digest deferral

```sql
SELECT key, value FROM system_settings WHERE key = 'notifications.documentDigestDeferredUntil';
```

- **Present on a weekend:** expected; it holds Monday 08:00 Bratislava as an ISO instant. The 5-minute check runs the digest once after that time and deletes the key.
- **Present on a Monday afternoon:** no instance ran the check. Look at the application logs for `document-digest`. Deleting the key cancels that one deferred digest; the next daily run is unaffected.

## 4. Dedup ledger

```sql
SELECT "eventType", "intervalDays", count(*) FROM notification_dedup_ledger GROUP BY 1, 2 ORDER BY 1, 2;
-- One document's reminder history
SELECT "recipientUserId", "expiryLifecycle", "eventType", "intervalDays", "createdAt"
  FROM notification_dedup_ledger WHERE "documentId" = $1 ORDER BY "createdAt";
```

- **After the first deployment** the ledger is empty. The first scan can send each document's current interval once more (§6 R-1). This is expected, and a backfill is not authorized.
- Never delete ledger rows to "re-send": that re-sends to every recipient. A deliberate re-send is a separate, authorized operation.
- Rows are small and are never deleted by the application. A retention rule (for example: delete rows of documents deleted more than N months ago) is a product decision, not yet taken.

## 5. Configuration and mute

| Task | How | Who |
|---|---|---|
| Change global reminder intervals | Settings → Document Types → "Expiry reminder intervals", or `PUT /settings/notifications/expiry-reminder-days` `{ "days": [90, 30, 7] }` (`null` resets to the built-in list) | PlatformAdmin OPERATOR (BD-48), audited |
| Per-type intervals | Document type → Edit → "Reminder intervals for this type" (empty = inherit) | PlatformAdmin OPERATOR, audited |
| Find invalid stored global list | `GET /settings/notifications/expiry-reminder-days` → `storedInvalid: true` | Read: any settings reader |
| Mute / resume one document | Documents & Compliance → bell icon; reason mandatory | Document update capability in its tenant, audited |
| List muted documents | `SELECT id, "docId", "notificationsMutedAt", "notificationsMuteReason" FROM documents WHERE "notificationsMutedAt" IS NOT NULL AND "deletedAt" IS NULL;` | Read-only |

## 6. Known residuals (not defects introduced by Phase 5; tracked in `54` §8)

| Id | Residual | Effect |
|---|---|---|
| R-1 | Ledger starts empty | Possibly one repeat reminder per document at its current interval after deployment |
| R-2 | At-least-once delivery | A crash between the provider's acceptance and the SENT update can send a message twice. The provider gives no idempotency guarantee in this integration |
| R-3 | Contract-expiry and pipeline-deadline checks keep their earlier notification probes | Their dedup was not reworked in Phase 5 (out of the approved scope) |
| R-4 | Daily digest has no cross-instance lock | Two instances at the same scheduled minute can each send a digest (pre-existing). The weekend deferral run is single-instance |
| R-5 | Role defaults read `users.roleId`, not the membership role | Pre-existing preference default resolution |
| R-6 | No public holidays, no quiet hours | As decided (BD-36) |

## 7. Phase 6 additions (`62` §5, `63`)

Phase 6 replaces §3 and changes §6. Still written for a **future** authorized deployment; every query was run only on the local fixture.

### 7.1 Components (updated)

| Component | Schedule | Notes |
|---|---|---|
| Document digest (`DocumentDigestCron`) | Daily run slot per Bratislava day (`SCHEDULED:<date>`), plus a 5-minute due-run check that also resumes recovered runs | Scan batches of 500 (persisted cursor), flush batches of 100 recipients, `DOCUMENT_DIGEST_MAX_ITEMS` per e-mail (50–500, default 200). Claim token and 10-minute lease; one `RUNNING` run at a time; 5 claims → `FAILED` |
| Reminder tick (`checkNoteReminders`, `checkAppointmentReminders`) | Every minute | Due note and appointment reminders; one ledger claim per channel and version in `notification_subject_ledger` |
| Contract and workflow deadline checks | Unchanged schedule | Dedup in `notification_subject_ledger` (R-3) |
| E-mail outbox worker | Unchanged | Since `24affb2`, an unreadable preference at delivery leaves a non-digest row `PENDING` (retried each tick) instead of cancelling it |

### 7.2 Digest runs (replaces §3)

```sql
-- Recent runs (or GET /notifications/admin/document-digest/runs as PlatformAdmin OPERATOR)
SELECT "slotKey", status, phase, "eligibleAt", "attemptCount", "leaseUntil", "lastError", counters
  FROM notification_digest_runs ORDER BY "scheduledFor" DESC LIMIT 14;
-- Items of one run by state
SELECT status, "cancelReason", count(*) FROM notification_digest_items WHERE "runId" = $1 GROUP BY 1, 2;
```

| Observation | Action |
|---|---|
| `PENDING`, `deferred: true` on a weekend | Expected; eligible Monday 08:00 Europe/Bratislava |
| `PENDING` with `lease expired; recovered …` | A crashed run; the next due-run check (≤ 5 min) resumes it. Do nothing |
| `RUNNING` past `leaseUntil` | Will be recovered by the next check; investigate the instance logs (`[document-digest]`) |
| `FAILED` | Five claims without completion. No reset action exists (`60` §10 item 2); its `PENDING` items are flushed by the next successful run. Investigate `lastError` |
| Items `QUEUED` for a long time | Preference unreadable at delivery (retried every 15 min) or outbox backlog |

- **Never delete runs, items or ledger rows** to force a re-send: the run row is what prevents a duplicate digest.
- The Phase 5 key `notifications.documentDigestDeferredUntil` is no longer read. Before cut-over, check that it is absent; a deferral pending under it would not be executed (`62` §5.2).
- **Send All** needs PlatformAdmin **SUPER**; a second request while one runs gets 409 `NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING`. Send Me and Send All are snapshots and consume nothing.

### 7.3 Note and appointment reminders

```sql
SELECT status, count(*) FROM profile_note_reminders GROUP BY 1;
SELECT "reminderId", action, version, details, "createdAt" FROM profile_note_reminder_events WHERE "reminderId" = $1 ORDER BY "createdAt";
SELECT status, "reminderAt" IS NOT NULL AS with_reminder, count(*) FROM appointments GROUP BY 1, 2;
```

- A reminder history entry `SUPPRESSED` with a reason (`ASSIGNEE_INACTIVE`, `ASSIGNEE_NOT_AUTHORIZED`, `ASSIGNEE_NO_NOTE_ACCESS`, `RESPONSIBLE_NOT_AUTHORIZED`, …) means the recipient lost eligibility; the reminder is never reassigned automatically. A manager reassigns it in the UI.
- After a conversion the recipient needs `employees:read`; otherwise the reminder is suppressed (`60` §10 item 10).
- Reminders and appointments have no delete; cancel keeps the row and history.

### 7.4 Residuals (updates §6)

| Id | Status after Phase 6 |
|---|---|
| R-1 | Unchanged (ledger catch-up after deployment) |
| R-2 | Unchanged: at-least-once; `P6-DIGEST-DELIVERY-OUTCOMES-01` shows a re-send after a lost settlement |
| R-3 | **Closed in code**: subject ledger |
| R-4 | **Closed in code**: durable runs with claim and lease (`P6-DIGEST-INSTANCES-01`, `-CRASH-RESUME-01`) |
| R-5, R-6 | Unchanged |
| R-7 (new) | Non-digest retries after an unreadable preference have no back-off (every worker tick) |
| R-8 (new) | Real provider behaviour (30 s timeout, error responses) not exercised in any test |
