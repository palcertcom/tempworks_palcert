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
