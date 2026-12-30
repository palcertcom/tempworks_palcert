# AO-1 mail delivery

This branch includes the recovery UI and server changes from PR 49. Manual deployment only. No schema changes.

## Before enabling

* Retain a verified sending address in SMTP_FROM, a secret RESEND_API_KEY, the correct FRONTEND_URL and the recovery verification keys. Confirm that the domain and API key belong to the same Resend team. Never include keys, recipient addresses or reset links in evidence.
* Review aggregate counts of the existing notification_email_outbox and notification_email_deferrals by status, age and event. Leave historical messages for separate review. Do not reset attempts, requeue uncertain deliveries, or start the incompatible legacy cron or worker.
* For a planned deployment choose one explicit UTC instant at the approved start of delivery. Set TW_MAIL_FROM_UTC once in the backend runtime, using YYYY-MM-DDTHH:mm:ssZ, and preserve it on subsequent deployments. An invalid or absent boundary disables the worker and both document jobs. A missing provider disables email but leaves the in-app scan available. Direct account email has no backlog and uses the provider independently. Removing this setting and restarting stops the worker. An in-flight submission can still finish.
* AO-1 NEW runs one poll every 15 seconds, up to 10 claims per pass. Admission must allow writes for every transaction. No transport runs in a transaction. Recheck membership, email, event permissions and preferences before delivery. Weekend deferral follows Europe/Bratislava. Older entries remain unmodified.
* Check TW_MAIL_WORKER_INACTIVE, TW_MAIL_PASS_PAUSED, TW_MAIL_NOT_ACCEPTED, TW_MAIL_UNCONFIGURED and TW_MAIL_CLAIM_LOST. Confirm acceptance and delivery separately in Resend. HTTP success on the public recovery endpoint remains deliberately neutral. With operational approval, use a controlled test mailbox and a single new event to verify one accepted message and one delivery. Verify both successful password recovery and tenant separation.
* SENT records provider acceptance. A failed or interrupted send may already have been accepted. Each outbox row uses a stable Resend key, with at most three transport attempts and an age limit on retries. Check FAILED rows manually before any resubmission. Direct transient retries reuse their original key. See [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).

## Boundaries

Ordinary notifications, eligible deferred messages, document upload, renewal and approval, employee conversion and account recovery are covered here. Digest-only events remain excluded from individual sends. The AO worker runs the expiry scan on startup and six hours after each completed scan. It checks 25 active documents per transaction. An independent scheduled run uses the saved local time (default 08:00 Europe/Bratislava). A slot before TW_MAIL_FROM_UTC is skipped. Weekend runs are eligible Monday at 08:00 Bratislava time and evaluate current documents. The unique daily slot and per-channel ledger protect against restarts. Item grouping is by tenant and recipient, with the existing maximum items per message. A digest is sent only for newly due reminder intervals, expired or rejected documents. Renewals, changed ownership, revoked rights and preference changes are checked again before submission. No empty daily message is sent. Legacy schedulers stay disabled.

A completed run indicates that scanning and queueing finished. Check delivery separately in notification_digest_items and notification_email_outbox. Monitor TW_EXPIRY_PAUSED, TW_DIGEST_PAUSED and TW_REMINDER_PREFERENCE_UNAVAILABLE. An unreadable preference is skipped without consuming its ledger key. No historic mail replay or role grants are part of this change.

The isolated AO suite runs test/ao/mail-delivery.mjs from test/ao/runtime.mjs with a synthetic provider. It covers denied writes, cross-tenant recipients, opt-outs, concurrent polling, safe retries, weekend release, cutoff and uncertain expired claims.

The digest fixture covers schedule, weekend deferral, the in-app channel without a provider, renewal before dispatch, ownership mismatch, disabled membership, archived and muted documents, deep links and repeated polling.
