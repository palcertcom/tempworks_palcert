# 60 — Phase 6 Functional Implementation

| Field | Value |
|---|---|
| Authorization | Phase 6 — "Authorized Final Functional Development and Notification Reliability Completion". CONDITIONAL GO, 2026-12-05 |
| Baseline | Reviewed HEAD `799b3cc0f273c727c1d33df9fffcea7adfadd029` |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1; not merged, not deployed) |
| Code commits | 33 commits `799b3cc..5a05873` (29 package and gate commits up to `b69695f`, then `24affb2`, `9fec191`, `d446a7a`, `5a05873`), listed per package and in §7 |
| Decisions | BD-34, BD-35, BD-39, BD-40, BD-41-C, BD-42, P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA, P6-LOCALIZED-ERRORS, P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA (verbatim Arabic approvals and the English interpretation in `66`) |
| Detail documents | `62` (Package A, notification reliability), `63` (Packages C and D, reminders and appointments), `64` (Package E, bulk finance), `65` (migrations), `66` (decisions) |
| Results | `61` (acceptance test results, negative controls, browser evidence). This document states no test results |

**Scope.** The authorization asked for actual implementation of five packages:

| Package | Content |
|---|---|
| A | Notification reliability: REV-066 – REV-071, R-3, R-4 |
| B | B1: F-1, centralized localization of API errors. B2: stable `documentTypeId` references for required-document configuration (completes P4-DOCUMENT-TYPE-ID, TW-005) |
| C | TW-019 note reminders (BD-34) |
| D | TW-020 candidate and employee appointments (BD-35), including conversion continuity |
| E | TW-026 bulk non-attendance financial transactions (BD-39, BD-40, BD-41-C, BD-42) and the `POST /attendance/bulk` input validation (BD-42) |

Every package was implemented. Open items and gaps are listed in §9 and §10; decisions that remain pending are in §11.

---

## 1. Package A — notification reliability

**Commits.** `812bafb` schema · `36db0c5` durable digest, per-row preferences, subject ledger · `a5113b5` platform revalidation, Send All SUPER-only · `c8d6a63` tests.

**What was built** (full design and per-item closure evidence in `62` §2–§4):

| Item | Implementation |
|---|---|
| REV-066 per-event digest preferences | `recipientWantsDigestEmail()` removed. `NotificationsService.channelDecision()` returns `YES` / `NO` / `UNKNOWN` (`UNKNOWN` = the read failed; a malformed stored matrix is `NO`, `5a05873`). Every digest row is filtered on the preference of its own event (`DOCUMENT_EXPIRING_SOON`, `DOCUMENT_EXPIRED`, `DOCUMENT_REJECTED`). An unreadable preference (`UNKNOWN`) never delivers and never consumes the reminder; at delivery it causes a retry |
| REV-067 e-mail intervals and deduplication | `document-reminder-eligibility.ts` computes the due reminder (BD-22 calendar, BD-37 closest reached interval, type override → global → built-in). Each logical e-mail reminder is one `EMAIL` key in the existing `notification_dedup_ledger` (tenant, recipient, document, lifecycle, event, interval, channel). The 60-day dashboard window is no longer used by the scheduled digest. Send Me and Send All are live snapshots that consume no ledger key |
| REV-068 durable digest and weekend deferral | One `notification_digest_runs` row per Bratislava day (`SCHEDULED:<date>`); weekend runs are eligible at Monday 08:00 Europe/Bratislava. The Phase 5 `system_settings` deferral key is no longer read. Runs are never deleted to prevent a duplicate |
| REV-069 bounded processing | Scan batches of 500 with a persisted cursor, flush batches of 100 recipients, at most `DOCUMENT_DIGEST_MAX_ITEMS` rows per e-mail (50–500, default 200), persisted counters, `GET /notifications/admin/document-digest/runs` |
| REV-070 ownership and delivery revalidation | One ownership and eligibility rule (`documentOwnerTenant`, `documentReminderSubject`, `reminderStillCurrent`) used by the in-app scan, the scheduled digest, the manual digest and digest delivery. Recipient, membership, capability, preference, document state and tenant are checked again immediately before the transport (`prepareDigestDelivery`) |
| REV-071 platform authority revalidation | `revalidateActorInTx()` re-reads the caller's `platform_admins` row `FOR SHARE` on the platform branch and refuses with 403 `AUTH.PLATFORM_AUTHORITY_REVOKED` when it is missing or below the level the operation needs. `JwtStrategy` sets `requiredPlatformLevel` on the request user |
| R-3 contract and workflow deadlines | New `notification_subject_ledger`. The old probes (`wasContractTierNotified`, `wasContractEndedNotified`, `wasPipelineDeadlineNotified`) were removed. The contract scan's `LIMIT 5000` was removed (`62` §2.7) |
| R-4 multi-instance execution | Database claim token and lease, a partial unique index allowing one `RUNNING` run, token-conditional writes (`DigestClaimLost`), per-message outbox rows settled with their digest items, 15-minute retry back-off, 30 s provider timeout. E-mail delivery is at least once; exactly-once is not claimed (`62` §3.8) |

**Backend files.** `backend/src/notifications/document-digest.cron.ts`, `document-reminder-eligibility.ts` (new), `notifications.service.ts`, `notification-email-worker.service.ts`, `notifications-admin.controller.ts`, `notifications-scheduler.service.ts`, `notification-audience.ts`, `delivery-policy.ts`, `notification-events.ts`; `backend/src/email/email.service.ts`; `backend/src/auth/actor-revalidation.ts`, `backend/src/auth/strategies/jwt.strategy.ts`; `backend/src/applicants/applicants.controller.ts` (passes `requiredPlatformLevel`).

**Frontend files.** None in Package A.

**Endpoints and permissions.**

| Endpoint | Authority | Change |
|---|---|---|
| `POST /notifications/admin/document-digest/send-all` | `@PlatformOnly('SUPER')` (was the class-level OPERATOR gate) | Durable lock (`notifications.digestSendAllLock`, 409 `NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING`); best-effort `platform_audit_logs` row `NOTIFICATIONS_DIGEST_SEND_ALL` after the send |
| `POST /notifications/admin/document-digest/send-me` | Class-level `@PlatformOnly('OPERATOR')` | Unchanged gate; now a snapshot that consumes nothing |
| `GET /notifications/admin/document-digest/runs` | Class-level `@PlatformOnly('OPERATOR')` | New: the 14 most recent runs with counters and delivery state |

No new permission was added in Package A.

**Schema.** `saas_twp6_1_notification_reliability` (`notification_digest_runs`, `notification_digest_items`, `notification_subject_ledger`). Detail in `65`.

**Tests.** `48-phase6-notification-reliability.test.mjs`, 18 `P6-` ids: `P6-DIGEST-PREF-EVENT-01`, `P6-DIGEST-PREF-UNKNOWN-01`, `P6-DIGEST-PREF-QUEUED-01`, `P6-DIGEST-NO-REPEAT-01`, `P6-DIGEST-WEEKEND-INTERVALS-01`, `P6-DIGEST-MONDAY-EARLY-01`, `P6-DIGEST-INSTANCES-01`, `P6-DIGEST-CRASH-RESUME-01`, `P6-DIGEST-DELIVERY-OUTCOMES-01`, `P6-DIGEST-CALENDAR-01`, `P6-DIGEST-BOUNDED-01`, `P6-DIGEST-REVALIDATE-01`, `P6-INAPP-OWNERSHIP-01`, `P6-SUBJECT-CONTRACT-01`, `P6-SUBJECT-WORKFLOW-01`, `P6-DIGEST-SEND-ALL-AUTH-01`, `P6-PLATFORM-DOWNGRADE-01`, `P6-PLATFORM-REMOVED-01`. Existing tests 35 (`35-phase3-document-digest`) and 47 (`47-phase5-notifications`, including `P5-DIGEST-WEEKEND-01`) were adapted to segmented delivery and the durable run (`62` §1, §2.3). Negative controls NC-16 – NC-21 and NC-30.

**Localization.** No user-facing string was added in Package A other than the error code `NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING` and `AUTH.PLATFORM_AUTHORITY_REVOKED`, both translated in the six locales (§8).

---

## 2. Package B1 — F-1, localized API errors (P6-LOCALIZED-ERRORS)

**Commit.** `1e87c5c`.

**What was built.**

- **Structured error.** `apiFetch` no longer reduces a failed response to its English `message`. `src/app/services/apiErrorEnvelope.ts` (new) parses the server envelope of `I18nExceptionFilter` (`{ statusCode, error, code, message, params?, fields?, timestamp, path }`) and keeps the HTTP status, the stable `code`, safe `params`, the per-field `fields` list and the request path (without the query string). The server's English text is kept only as `serverMessage` for diagnostics.
- **Sanitization.** A code must match `GROUP.KEY`. Parameters are kept only when flat and primitive, with at most 20 keys; a string parameter is dropped when it looks internal (multi-line text, a stack frame, SQL, a driver or Prisma message, an `s3://` / `gs://` / `file://` URL, an S3 host, an `uploads/…` path). Field errors are bounded to 100 and validated.
- **Localization.** `src/i18n/apiError.ts` registers `localizeApiError` with the envelope module (`registerApiErrorLocalizer`); `src/main.tsx` imports it at start-up. Order of resolution:
  1. a legacy handler that threw plain text (the status-derived `GENERIC.*` code, below 500) keeps its controlled server text, as before F-1 — except the framework's own default texts ("Forbidden resource" from a permission guard, "Not Found", "Unauthorized", the throttler's text, "Cannot GET /…"), which are not developer-written and go to rule 3 (`d627034`, found by the browser gate, `61` §4);
  2. a code with a translation in the current language (else English, through i18next's fallback) is shown with its parameters;
  3. anything else (unknown code, missing translation, 5xx, non-JSON or malformed body) shows the localized generic message of the status.
- **Network errors.** A request without a response becomes `NETWORK.OFFLINE` or `NETWORK.UNREACHABLE`; the network library's text is never shown.
- **Existing callers.** `apiError(err)` localizes an `ApiError` through the same function; other error shapes keep the earlier lookup. Authentication flow (token refresh, session expiry, tenant switching) was not redesigned.
- **Catalogue.** The commit added translations for 60 backend codes that had none, in all six languages. Packages B2–E added their own codes (§8).

**Files.** `src/app/services/apiErrorEnvelope.ts` (new), `src/app/services/api.ts`, `src/i18n/apiError.ts`, `src/main.tsx`, `src/i18n/locales/{en,ar,de,sk,ru,tr}/errors.json`, `scripts/api-error-localization-check.mjs` (new). No backend file changed for F-1.

**Endpoints, permissions, schema.** None.

**Tests.** F-1 is a frontend change, so it is not tested by the security suite. `scripts/api-error-localization-check.mjs` bundles the real modules with esbuild (already present as Vite's dependency) and loads the shipped `errors.json` of the six locales. It checks:

- representative codes from authentication, documents, workflow transitions, applicant conversion, payroll locks, notifications and finance, in each of the six languages, including that the non-English text differs from the English text;
- Arabic: the message contains Arabic script and the parameters are interpolated;
- fallbacks: unknown code, a translation missing in the current language, a code missing everywhere, legacy plain text, legacy text that looks internal, 5xx;
- malformed payloads: non-JSON, JSON array, wrong-typed fields, unsafe parameters, empty body, field errors;
- `apiFetch` end to end with a stubbed `fetch`: structured envelope, non-JSON 503, network failure, offline, 2xx unchanged, legacy array message.

The script checks Arabic text, not RTL rendering. RTL rendering of an error in the browser is browser evidence, reported in `61` (§10 item 15).

---

## 3. Package B2 — stable required-document references (P6-DOCUMENT-TYPE-SCHEMA, TW-005)

**Commits.** `db16740` schema · `6b500ea` logic and reconciliation · `c4f50f7` frontend · `fdb2cd2` tests.

**Sources.** Workflow stages already referenced document types by id. The three name-based sources are:

| Source kind | Historical column (unchanged) |
|---|---|
| `JOB_TYPE` | `job_types.requiredDocuments` (text[]) |
| `JOB_AD` | `job_ads.requiredDocuments` (JSON text) |
| `STAGE_TEMPLATE` | `stage_templates.requirementsDocuments` (text[], legacy) |

**What was built** (`backend/src/documents/document-requirement-refs.ts`):

- **Reference rows.** `document_requirement_refs` holds one row per requirement of a source, by `documentTypeId`, with a resolution (`RESOLVED`, `TYPE_DELETED`, `UNRESOLVED`, `AMBIGUOUS`, `MALFORMED`), the original value (`legacyValue`) and its origin.
- **Resolver rule.** A source that has reference rows is resolved from them only, by id: renaming or translating a document type does not change the requirement. An unresolved row, or a referenced type that is later soft-deleted, stays a requirement and fails closed. A source without reference rows keeps the Phase 4/5 name rules. The existing canonical resolver (`required-documents.resolver.ts`) is the only engine; no second engine was created.
- **Configuration writes.** Job types, job ads and stage templates accept `requiredDocumentTypeIds` (`requirementDocumentTypeIds` for stage templates), validated against existing, non-deleted types, in one transaction with the source. A name list sent by an older client is resolved strictly: ambiguous, deleted and unknown names are refused with `DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS`, `…_NAME_DELETED`, `…_NAME_UNRESOLVED`; nothing is written. The historical name list is kept in step with the current names and never cleared.
- **Revert impact** (`documents.service.ts`) finds stage templates by reference.
- **Reconciliation** (`backend/scripts/saas/document-type-refs/reconcile.mjs`):
  - `--report`: read-only, runs in a `READ ONLY` transaction;
  - `--apply --local-only`: idempotent local data migration, guarded like the migration executor (loopback host, disposable database, not production);
  - `--only=KIND:ID,…` limits either mode to named sources;
  - every historical entry becomes one reference row that keeps the original value; a source that already has references is skipped;
  - only an id or a unique, case-insensitive live name is resolved; nothing is guessed;
  - reported: resolved, ambiguous, unresolved, deleted-type, malformed and duplicate entries, and tenant conflicts (a person whose job ad belongs to another tenant; an ad without a tenant).
  - No automatic production backfill exists or was run.

**Backend files.** `backend/src/documents/document-requirement-refs.ts` (new), `required-documents.resolver.ts`, `documents.service.ts`; `backend/src/settings/settings.service.ts`, `settings/dto/create-job-type.dto.ts`; `backend/src/job-ads/job-ads.service.ts`, `job-ads/dto/create-job-ad.dto.ts`; `backend/scripts/saas/document-type-refs/reconcile.mjs` (new).

**Frontend files.** `src/app/pages/settings/JobTypes.tsx` (lists configured document types instead of a fixed name list), `src/app/pages/job-ads/JobAdForm.tsx`, `src/app/utils/requirementSelection.ts` (new), `src/app/components/settings/UnresolvedRequirementsNotice.tsx` (new; shows unresolved legacy or reconciled entries, never guesses). Names are display only. There is no frontend editor for stage-template required documents (`StageDetails.tsx` displays them); stage templates are configured by id through the API.

**Endpoints and permissions.** No new endpoint. Existing endpoints gained the id field. BD-48 is unchanged: `settings/job-types` and `settings/workflow-stages` mutations stay `@PlatformOnly('OPERATOR')`; job ads stay tenant-scoped.

**Schema.** `saas_twp6_2_document_requirement_refs` (`document_requirement_refs`: CHECK, uniqueness per source and type and per source and unresolved key, CASCADE from the source, RESTRICT on the document type). Historical name lists are not altered and the migration writes no data. Detail in `65`.

**Tests.** `49-phase6-document-type-refs.test.mjs`, 8 `P6-` ids: `P6-DTREF-RENAME-01`, `P6-DTREF-LEGACY-NAMES-01`, `P6-DTREF-REFUSE-01`, `P6-DTREF-DEDUP-01`, `P6-DTREF-FAILCLOSED-01`, `P6-DTREF-STAGE-TEMPLATE-01`, `P6-DTREF-BD48-01`, `P6-DTREF-RECONCILE-01`. Negative control NC-22 (the resolver ignores id references; expected catch `P6-DTREF-RENAME-01`).

**Localization.** Five `DOCUMENT_TYPE.*` error codes and the `requirementRefs.*` page keys in six languages.

---

## 4. Package C — TW-019 note reminders (BD-34)

**Commits.** `6f17b69` schema · `fdd790c` delivery logic · `81386b1` API · `bec691a` UI · `2681d59` tests; later `085b47a` and `c695fed` (§7).

**What was built** (full design in `63` Part C):

- A reminder belongs to exactly one unified profile note, with one assignee and one Europe/Bratislava date and time. No recurrence, no second assignee, no escalation, no physical delete.
- Lifecycle `SCHEDULED` → `COMPLETED` or `CANCELLED`. Reschedule or reassignment raises `version`, which is the delivery identity; a delivery claimed for an older version is never sent.
- Times: `bratislavaLocalToInstant` (`delivery-policy.ts`) refuses a spring-skipped time (`TIME_NONEXISTENT`) and an autumn-ambiguous time unless `disambiguation` is `EARLIER` or `LATER` (`TIME_AMBIGUOUS`); past times and times more than 3 × 366 days ahead are refused.
- Authority is built on the canonical note policy (`ProfileNotesService.liveNoteFor`, `note-access.policy.ts`). The assignee must be active, a current member of the reminder's tenant with the owner module's `:read`, and able to read the note; a private note can be assigned only to its author or an owning-tenant System Admin. Assigning never grants note access.
- Delivery: event `NOTE_REMINDER_DUE` (class `SCHEDULED`, category `Reminders`) on the Phase 5/6 engine — per-channel preferences, a subject-ledger claim per channel (subject `NOTE_REMINDER`, lifecycle `v<version>`), re-check inside the claim, weekend e-mail deferral (BD-36), outbox revalidation before the transport, settlement once per version, one-minute reminder tick. An ineligible reminder is suppressed with a reason and never reassigned.
- Content: the notification never contains the note text, the person's name or the note id; it links to the profile.
- History (`profile_note_reminder_events`) and `audit_logs` (`NOTE_REMINDER_<ACTION>`) for every change, without note text.
- Conversion: the note keeps its id through applicant → candidate → employee; the reminder row and history are unchanged.

**Backend files.** `backend/src/profile-notes/note-reminders.controller.ts`, `note-reminders.service.ts`, `note-reminder-eligibility.ts`, `dto/note-reminder.dto.ts` (all new), `profile-notes.module.ts`, `profile-notes.service.ts`; `backend/src/notifications/notifications.service.ts` (`checkNoteReminders`, `deliverDueReminder`), `notifications-scheduler.service.ts`, `delivery-policy.ts`, `notification-events.ts`, `notification-audience.ts`; `backend/src/common/i18n/locales/*/notifications.json`.

**Frontend files.** `src/app/components/profile-notes/NoteReminders.tsx` (new), `ProfileNotesList.tsx`, `src/app/services/api.ts`.

**Endpoints** (prefix `profile-notes`; authority detail in `63` §C.2):

| Method and path | Purpose |
|---|---|
| `GET /profile-notes/reminders?ownerType&ownerId` | Reminders of a profile's readable notes |
| `GET /profile-notes/:noteId/reminders` | Reminders of one note |
| `GET /profile-notes/:noteId/reminder-assignees` | Eligible assignees (id and name only, at most 500) |
| `POST /profile-notes/:noteId/reminders` | Create |
| `PATCH /profile-notes/reminders/:id` | Reschedule and/or reassign |
| `POST /profile-notes/reminders/:id/complete` | Complete |
| `POST /profile-notes/reminders/:id/cancel` | Cancel (optional reason ≤ 500) |
| `GET /profile-notes/reminders/:id/history` | History |

**Permissions.** No new permission. Create, reschedule and cancel need the owner module's `:update` (`employees` or `applicants`); complete needs `:read` and being the assignee, the creator or an owning-tenant System Admin; reschedule and cancel also need being the creator or an owning-tenant System Admin.

**Schema.** `saas_twp6_3_note_reminders` (`profile_note_reminders`, `profile_note_reminder_events`); duplicate prevention reuses `notification_subject_ledger`. Detail in `65`.

**Tests.** `50-phase6-note-reminders.test.mjs`, 13 `P6-` ids: `P6-REM-CREATE-01`, `P6-REM-ASSIGNEE-01`, `P6-REM-FOREIGN-01`, `P6-REM-PRIVATE-01`, `P6-REM-TIME-01`, `P6-REM-DUE-01`, `P6-REM-PREFS-01`, `P6-REM-WEEKEND-01`, `P6-REM-LIFECYCLE-01`, `P6-REM-RETRY-01`, `P6-REM-SUPPRESS-01`, `P6-REM-CONVERSION-01`, `P6-REM-AUDIT-01`. Criterion mapping in `63` ("Test 50"). Negative control NC-23.

**Localization.** 15 `NOTE_REMINDER.*` error codes, `noteReminders.*` page keys and the `NOTE_REMINDER_DUE` notification text (backend `notifications.json`), in six languages. Dates are rendered `dir="ltr"` inside RTL layouts; date fields use the shared `DateInput` (§7).

---

## 5. Package D — TW-020 appointments (BD-35)

**Commits.** `a945fee` schema · `960e1ce` reminder logic · `f096da9` API and conversion carry-over · `9592c5f` UI · `367bb1f` tests; later `b69695f` (§7).

**What was built** (full design in `63` Part D):

- An appointment belongs to one existing applicant/candidate or employee; no separate person record. Fields: type (provisional allowlist `APPOINTMENT_TYPES` plus optional free detail), Europe/Bratislava date and time, location, notes, responsible user, status (`SCHEDULED`, `COMPLETED`, `CANCELLED`), tenant, attribution, history.
- Optional reminder: an explicitly entered date and time at or before the start. No automatic offset.
- Scope: the person must be in the caller's selected tenant (`DocumentAccessPolicy.assertCanAttach`); an existing appointment is in scope only while its person's current tenant equals `appointments.tenantId`. Every scope refusal is 404. An employee-sharing grant gives no access (BD-10). Agency-side roles (`Agency User`, `Agency Manager`) have no appointment capability and cannot be responsible users in this release.
- List: tenant and person-type scope applied before filters and pagination; filters for person, person type, date range, type, status, responsible user and name search; page size 25, maximum 100.
- Concurrency: optimistic `version`; idempotent create keyed by (tenant, creator, `idempotencyKey`) with a partial unique index; per-person advisory lock with an application-level duplicate check (same person, type and instant).
- Reminders: event `APPOINTMENT_REMINDER_DUE` on the same engine path as note reminders (`deliverDueReminder`); `reminderVersion` is raised when the start, reminder time or responsible user changes. Cancel and complete end delivery through the status check. Notification content excludes the type, location, notes and the person's name.
- Conversion: inside the existing atomic conversion (`applicants.service.ts`), `lockConversionAppointments` locks the candidate's appointments and refuses the whole conversion on a foreign tenant stamp (409 `APPOINTMENT.CONVERSION_TENANT_CONFLICT`); `convertAppointmentsInTx` moves them to the employee, keeping identity, fields, reminder state and history, with `applicantId` as provenance and one `CONVERTED` event each.
- `Visa.appointmentDate` is never written or synchronized; visa appointment dates are shown read-only as separate entries (`source: 'VISA'`) to callers with `workflow:read`.
- No calendar view, ICS export or external calendar invitation.

**Backend files.** `backend/src/appointments/appointments.controller.ts`, `appointments.service.ts`, `appointments.module.ts`, `appointment-reminder-eligibility.ts`, `dto/appointment.dto.ts` (all new); `backend/src/app.module.ts`; `backend/src/applicants/applicants.service.ts` (conversion hook); `backend/src/notifications/notifications.service.ts` (`checkAppointmentReminders`), `notification-audience.ts` (`excludeRoles`), `notification-events.ts`, `delivery-policy.ts`; `backend/src/common/i18n/locales/*/notifications.json`.

**Frontend files.** `src/app/pages/appointments/AppointmentsList.tsx`, `src/app/components/appointments/AppointmentDialogs.tsx`, `ProfileAppointments.tsx` (all new); Appointments tab in `src/app/pages/employees/EmployeeProfile.tsx`, `src/app/pages/applicants/CandidateProfile.tsx`, `ApplicantProfile.tsx`; route `/dashboard/appointments` in `src/app/routes.ts`; sidebar entry in `src/app/components/layout/Sidebar.tsx` (new `anyPermission`, hidden for agency roles); `src/app/services/api.ts`.

**Endpoints** (prefix `appointments`; authority detail in `63` §D.5):

| Method and path | Purpose |
|---|---|
| `GET /appointments` | Scoped, filtered, paginated list |
| `GET /appointments/types` | Type catalogue and time zone |
| `GET /appointments/person?ownerType&ownerId` | Appointments of one person, plus read-only visa dates |
| `GET /appointments/responsible-options[?ownerType&ownerId]` | Eligible responsible users (id and name only, at most 500) |
| `POST /appointments` | Create (idempotent with `idempotencyKey`) |
| `GET /appointments/:id`, `GET /appointments/:id/history` | Read, history |
| `PATCH /appointments/:id` | Edit, reschedule, reassign, set or clear the reminder (`version` required) |
| `POST /appointments/:id/complete`, `POST /appointments/:id/cancel` | Close (optional `version`, `reason` ≤ 500) |

There is no DELETE route.

**Permissions.** No new permission. Reads need `employees:read` or `applicants:read` by person type; mutations need the module's `:update`. A tenant System Admin holds every capability in its tenant (BD-01).

**Schema.** `saas_twp6_4_appointments` (`appointments`, `appointment_events`); `visas` is not touched. Detail in `65`.

**Tests.** `51-phase6-appointments.test.mjs`, 13 `P6-` ids: `P6-APT-CREATE-01`, `P6-APT-UPDATE-01`, `P6-APT-LIST-01`, `P6-APT-TIME-01`, `P6-APT-RESPONSIBLE-01`, `P6-APT-FOREIGN-01`, `P6-APT-CONCURRENT-01`, `P6-APT-REMINDER-01`, `P6-APT-REMINDER-02`, `P6-APT-REMINDER-03`, `P6-APT-CONVERSION-01`, `P6-APT-CONVERSION-02`, `P6-APT-VISA-01`. Criterion mapping in `63` ("Test 51"). Negative control NC-24.

**Localization.** 26 `APPOINTMENT.*` error codes, `appointments.*` page keys, the `nav.appointments` label and the `APPOINTMENT_REMINDER_DUE` notification text, in six languages; dates and times `dir="ltr"` inside RTL layouts; date fields and list date filters use the shared `DateInput` (§7).

---

## 6. Package E — TW-026 bulk financial transactions (BD-39, BD-40, BD-41-C, BD-42)

**Commits.** `ddd73c4` schema · `6d0ef40` payroll locks for financial mutations · `eef775b` authorization and bulk service · `b1d4802` attendance/bulk DTO · `9a5db6c` tests · `b8844ab` frontend; later `8d49542` (§7).

**What was built** (full policy in `64`):

- **Scope.** One existing active transaction type, one effective date, one amount (decimal string, exact `Decimal` arithmetic on the server), one currency from the existing list, applied to an explicit selection of at most 200 employees of the session tenant. Each row is an ordinary `FinancialRecord` (`EMPLOYEE`, `PENDING`); no new accounting model, category or balance rule.
- **Preview.** Server-computed: tenant, type, date, amount, currency, employees with status and lock, counts, total = amount × count, lock issues, `canConfirm`, and a `previewToken` (SHA-256 of the request and the material facts). Writes nothing.
- **Confirmation.** One PostgreSQL transaction (60 s timeout, never split): actor revalidation (`revalidateActorInTx`), live permission check, payroll-lock advisory keys, facts recomputed and compared with the token (409 `FINANCE.BULK_PREVIEW_STALE`), `financial_batches` row (batch identity and idempotency state, UNIQUE on actor and key), records, one `FINANCIAL_RECORD_CREATED` audit row per record and one `FINANCIAL_BATCH_COMMITTED` aggregate row. Any failure rolls back everything; a rolled-back batch leaves no idempotency row.
- **Idempotency.** Same key and request → the committed batch with `replayed: true`; same key, different request → 409 `FINANCE.IDEMPOTENCY_KEY_REUSED`.
- **Payroll locks (BD-41-C).** `finance-payroll-lock.ts` reuses the SEC-35 / BD-41-B lock rows and advisory keys and lock order. Employee locks and tenant-wide locks of the employee's authoritative tenant refuse the write (400 `FINANCE.PERIOD_LOCKED`); a lookup failure refuses (503 `FINANCE.LOCK_STATE_UNAVAILABLE`). The same guard (`payrollGuarded`) now covers the individual create, update, soft delete, status change with a deduction, add and remove deduction of an employee record. Historical global locks are not reinterpreted. Every employee record is treated as payroll-affecting because the model has no per-type classification.
- **Notifications.** None per record in a batch; the operator sees the result in the dialog. Individual operations keep their existing notifications.
- **Tenant selection.** A body `tenantId` first passes the BD-05 selection check `assertRequestedTenantExists` (§7); any tenant other than the session tenant is then refused. An aggregate (`?tenantScope=all`) or foreign mutation scope is refused by the guard.
- **Attendance bulk (BD-42).** `BulkUpsertAttendanceDto.records` is `@IsArray() @ArrayNotEmpty() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => UpsertAttendanceDto)`. Before, the global `ValidationPipe` (whitelist) stripped the unvalidated `records` and every request answered 400. Other attendance rules are unchanged.

**Backend files.** `backend/src/finance/bulk-financial.service.ts`, `finance-payroll-lock.ts`, `dto/bulk-financial.dto.ts` (all new), `finance.controller.ts`, `finance.module.ts`, `finance.service.ts`; `backend/src/attendance/dto/attendance.dto.ts`; `backend/prisma/seed.ts`, `backend/prisma/sync-permissions.ts`.

**Frontend files.** `src/app/components/finance/BulkFinancialDialog.tsx` (new; form → server preview → confirm → result), `src/app/pages/employees/EmployeesList.tsx` (button with the count of explicitly selected visible rows; disabled while the list shows an aggregate multi-tenant view), `src/app/pages/roles/PermissionsMatrix.tsx` (action `bulk-create`), `src/app/services/api.ts` (`bulkPreview`, `bulkConfirm`, `getBulk`). The client does no arithmetic.

**Endpoints.**

| Endpoint | Authority |
|---|---|
| `POST /finance/bulk/preview` | `finance:bulk-create` (no `@Roles`; agency-side roles refused) |
| `POST /finance/bulk` | `finance:bulk-create` |
| `GET /finance/bulk/:batchId` | Finance read roles and `finance:read`; batch of the selected tenant only |
| `POST /attendance/bulk` | Unchanged authority; body now validated |

**Permissions.** New `finance:bulk-create`, registered in `prisma/seed.ts` and `prisma/sync-permissions.ts`, added to no role set. `finance:create` does not imply it. A tenant System Admin holds it as every permission. No permission synchronization was run against a shared or production database.

**Schema.** `saas_twp6_5_financial_batches` (`financial_batches`; nullable `financial_records.batchId`). Detail in `65` and `64` §7.

**Tests.** `52-phase6-bulk-finance.test.mjs`, 14 `P6-` ids: `P6-BULK-PREVIEW-01`, `P6-BULK-COMMIT-01`, `P6-BULK-PERMISSION-01`, `P6-BULK-SELECTION-01`, `P6-BULK-VALIDATION-01`, `P6-BULK-STALE-01`, `P6-BULK-LOCK-EMPLOYEE-01`, `P6-BULK-LOCK-TENANT-01`, `P6-BULK-LOCK-CONCURRENT-01`, `P6-FIN-LOCK-INDIVIDUAL-01`, `P6-BULK-ROLLBACK-01`, `P6-BULK-AUDIT-FAIL-01`, `P6-BULK-IDEMPOTENCY-01`, `P6-BULK-IDEMPOTENCY-CONCURRENT-01`. In `08-coverage-gaps.test.mjs`, the decision probe `BD42-ATT-BULK-UPSERT` (OBSERVED) was replaced by `ATT-BULK-UPSERT-SAME-01`, `ATT-BULK-UPSERT-CROSS-01` and `ATT-BULK-UPSERT-VALIDATION-01`. Negative controls NC-25 – NC-29.

**Localization.** 18 `FINANCE.*` error codes and the `finance.bulk.*` dialog strings in six languages; amounts `dir="ltr"` inside RTL layouts.

---

## 7. Late gate fixes

These commits came after the package commits. They were made to pass the full suite and the static gates, or to close a defect found while writing this document.

| Commit | Change |
|---|---|
| `085b47a` | Reminder history records ledger-derived claims. When two scans raced on one due reminder, the scan that claimed nothing could settle first and record `DISPATCHED` with no channel claimed. Delivery was already exactly once; the history entry was wrong. A channel now counts as claimed when its `notification_subject_ledger` key for the version exists (`notifications.service.ts`). Found by `P6-REM-DUE-01` in the full suite. Also corrects the doc reference in the appointment DTO comment to `63` |
| `c695fed` | `P6-REM-RETRY-01` asserts that `DISPATCHED` records both channels when an earlier scan claimed the in-app channel. Adds negative controls NC-16 – NC-29 to `backend/test/security/negative-controls.mjs` |
| `8d49542` | `tenant:check` window: `applicants.service.ts` names the actor shape `ApplicantActor` (the added `requiredPlatformLevel` field had pushed a scope call past the checker's window; the call itself is unchanged). `dto-tenant:check`: a bulk-finance body `tenantId` now goes through the BD-05 helper `assertRequestedTenantExists` before the session-tenant check — a tenant user naming a tenant they may not select gets 403 `TENANT.SELECTION_NOT_AUTHORIZED`; a platform operator naming an unknown tenant gets `TENANT.NOT_FOUND`; a platform operator naming another existing tenant still gets `FINANCE.BULK_TENANT_MISMATCH` |
| `b69695f` | `date:check`: note-reminder dates, appointment and appointment-reminder dates and the appointment list's from/to filters use the shared `DateInput` (display dd.mm.yyyy) instead of native date inputs; values stay ISO `yyyy-mm-dd` |
| `24affb2` | REV-066 at delivery for non-digest e-mail: `revalidateOutboxDelivery` now reads the e-mail preference through `channelDecision`. `UNKNOWN` returns `REVALIDATION_FAILED`, which the worker throws, so the row stays `PENDING` and is retried; only a readable `NO` cancels with `PREFERENCE_OFF`. Closes former §10 item 4 |
| `9fec191` | `schema.prisma`: the `WorkflowStageRequiredDoc` doc comment, displaced by the Phase 6 model insertions, moved back above its model. Comment only |
| `5a05873` | Regression found by the full suite (`61` §1): after `24affb2`, a **malformed** stored preference matrix was reported as `UNKNOWN`, so a non-digest e-mail to such a recipient was retried on every tick instead of being cancelled (`P5-OUTBOX-REVALIDATE-01` FAIL). `channelDecision` now returns `NO` for a stored matrix that is present but not a JSON object (persistent; never permission; retrying cannot change it) and keeps `UNKNOWN` for a failed read |
| `d446a7a` | Tests: `P6-REM-RETRY-01` gains a delivery-time `UNKNOWN` preference step (row stays `PENDING`, nothing sent, then delivered once when readable); `P6-BULK-SELECTION-01` gains the foreign, unknown and platform tenant-selection cases. NC-20 now expects `P6-DIGEST-REVALIDATE-01`; new NC-30. The F-1 check uses `FINANCE.PERIOD_LOCKED` |

---

## 8. Localization coverage

- **Languages.** English, Arabic, German, Slovak, Russian and Turkish. Every key added to `errors.json`, `pages.json` and `nav.json` in Phase 6 exists in all six locales (checked by comparing the key sets against `799b3cc`). The backend `notifications.json` gained the two reminder events in all six locales.
- **Error codes added in Phase 6** (`errors.json`, 127 keys per language): the F-1 backfill of existing backend codes and the Package A codes (groups `agency`, `applicant`, `auth`, `document`, `platform_admin`, `report`, `role`, `storage`, `tenant`, `workflow`, `notifications`, and `network` for the client-side network codes), plus `document_type` (5), `note_reminder` (15), `appointment` (26) and `finance` (18). Every code thrown by the new reminder, appointment, bulk-finance and payroll-lock code has a translation.
- **Arabic and RTL.** The layouts keep the existing RTL handling. Dates, times and amounts are wrapped in `dir="ltr"` inside the new components (`NoteReminders.tsx`, `AppointmentDialogs.tsx`, `ProfileAppointments.tsx`, `AppointmentsList.tsx`, `BulkFinancialDialog.tsx`). RTL rendering in a browser is not demonstrated by the security tests or the F-1 check script; see §10 item 15.

---

## 9. Requirement to implementation

Status in this table is the implementation state. Verification status (VERIFIED, PARTIAL, …) is decided from the acceptance results in `61` and the requirements traceability matrix.

| Requirement | Decision(s) | Implementation | Tests | Detail |
|---|---|---|---|---|
| TW-005 stable references | P6-DOCUMENT-TYPE-SCHEMA (completes P4-DOCUMENT-TYPE-ID) | `document_requirement_refs`; id-based configuration of job types, job ads and stage templates; resolver uses references; strict name resolution; reconciliation script | 49 (8), NC-22 | §3, `65` |
| TW-019 note reminders | BD-34, P6-SCHEMA | Reminder API on the canonical note policy; one assignee; Bratislava time with DST refusal and disambiguation; versioned delivery on the engine; history and audit; UI under each note | 50 (13), NC-23 | §4, `63` Part C |
| TW-020 appointments | BD-35, P6-SCHEMA | Appointment API, list and profile tab; tenant scope before filters; optional explicit reminder; conversion carry-over in the conversion transaction; visa date read-only | 51 (13), NC-24 | §5, `63` Part D |
| TW-026 bulk finance | BD-39, BD-40, BD-41-C, BD-42, P6-SCHEMA | Preview, stale-token confirmation, one transaction, idempotency, payroll locks on bulk and individual paths, aggregate and per-record audit, no per-record notification, `finance:bulk-create`; attendance/bulk DTO | 52 (14), 08 (3), NC-25 – NC-29 | §6, `64` |
| F-1 localized API errors | P6-LOCALIZED-ERRORS | Structured `ApiError`, sanitization, localizer in six languages, safe fallbacks, network codes | `scripts/api-error-localization-check.mjs` | §2 |
| REV-066 | P6-DIGEST-POLICY | Per-row event preference; `UNKNOWN` neither delivers nor consumes, and is retried at delivery (digest and, since `24affb2`, non-digest e-mail) | 48: `P6-DIGEST-PREF-EVENT-01`, `-PREF-UNKNOWN-01`, `-PREF-QUEUED-01`; 50: `P6-REM-RETRY-01`; NC-16 | `62` §2.1 |
| REV-067 | P6-DIGEST-POLICY | `EMAIL` ledger keys per logical reminder; configured intervals; no retrospective reminder; Send Me / Send All snapshots; Send All SUPER-only | 48: `-NO-REPEAT-01`, `-WEEKEND-INTERVALS-01`, `-DELIVERY-OUTCOMES-01`, `-SEND-ALL-AUTH-01`; NC-17 | `62` §2.2 |
| REV-068 | P6-NOTIFICATION-SCHEMA | Durable runs per day; Monday 08:00 eligibility; no deletion of pending work | 48: `-MONDAY-EARLY-01`, `-WEEKEND-INTERVALS-01`, `-INSTANCES-01`, `-CRASH-RESUME-01`, `-DELIVERY-OUTCOMES-01`, `-CALENDAR-01`; NC-18, NC-19 | `62` §2.3 |
| REV-069 | P6-NOTIFICATION-SCHEMA | Bounded scan, flush and segment sizes; persisted cursors and counters; runs endpoint | 48: `-BOUNDED-01`, `-CRASH-RESUME-01` | `62` §2.4 |
| REV-070 | P6-DIGEST-POLICY | One ownership and eligibility rule; revalidation before delivery | 48: `-REVALIDATE-01`, `P6-INAPP-OWNERSHIP-01`, `-PREF-QUEUED-01`; NC-20, NC-30 | `62` §2.5 |
| REV-071 | — (authorization A6) | Platform row re-read `FOR SHARE` with level check in `revalidateActorInTx` | 48: `P6-PLATFORM-DOWNGRADE-01`, `P6-PLATFORM-REMOVED-01`; NC-21 | `62` §2.6 |
| R-3 | P6-NOTIFICATION-SCHEMA | `notification_subject_ledger` for contract and workflow-deadline reminders | 48: `P6-SUBJECT-CONTRACT-01`, `P6-SUBJECT-WORKFLOW-01` | `62` §2.7, §4 |
| R-4 | P6-NOTIFICATION-SCHEMA | Claim, lease, token-conditional settlement, per-message outcomes, retry, provider timeout | 48: `-INSTANCES-01`, `-CRASH-RESUME-01`, `-DELIVERY-OUTCOMES-01`, `-BOUNDED-01`; NC-19 | `62` §2.8 |

**Schema summary.** Five additive migrations, each validated on local synthetic data only; none was run against production. Exact objects, preflight, recovery and validation evidence are in `65`.

| Migration | Objects | Decision |
|---|---|---|
| `saas_twp6_1_notification_reliability` | `notification_digest_runs`, `notification_digest_items`, `notification_subject_ledger` | P6-NOTIFICATION-SCHEMA |
| `saas_twp6_2_document_requirement_refs` | `document_requirement_refs` | P6-DOCUMENT-TYPE-SCHEMA |
| `saas_twp6_3_note_reminders` | `profile_note_reminders`, `profile_note_reminder_events` | P6-SCHEMA |
| `saas_twp6_4_appointments` | `appointments`, `appointment_events` | P6-SCHEMA |
| `saas_twp6_5_financial_batches` | `financial_batches`, `financial_records.batchId` | P6-SCHEMA |

Each has a guarded `migration.down.sql`, an entry in `backend/scripts/saas/migrate/manifest.mjs` and an expected catalogue under `backend/scripts/saas/migrate/expected/`.

**Test summary.** New files 48–52 declare 66 `P6-` test ids (18 + 8 + 13 + 13 + 14), all listed in `backend/test/security/manifest.mjs`. Test 08 replaces one OBSERVED decision probe with three behavioural tests. Fifteen negative controls NC-16 – NC-30. Results of all of these, of the full regression suite and of any browser acceptance are in `61`.

---

## 10. Known limitations and open items

These are facts about the current code or evidence, not decisions.

**Notification engine** (from `62` §2 and §5.3):

1. The persisted `deferred` counter of a digest run is initialized but never incremented; deferral is visible only through `eligibleAt` and the run report's boolean `deferred`.
2. A `FAILED` digest run has no operator reset. Its pending items are flushed by the next successful run.
3. Digest delivery does not re-check the document **type** or the interval configuration; authorization A5 lists "document type" among the delivery-time checks.
4. ~~Non-digest outbox rows cancelled on an unreadable preference.~~ **Fixed in `24affb2`**: `revalidateOutboxDelivery` (R-3 contract and workflow e-mails, note and appointment reminder e-mails) distinguishes `UNKNOWN` and retries; tested by `P6-REM-RETRY-01` (`DELIVERY_RETRIED_NOT_CANCELLED`). Retries of a non-digest row have no back-off: the row is offered again on every worker tick until the preference is readable.
5. The doc comment of the Send Me endpoint still says it "stamps … un-digested document notifications"; the code is a snapshot that consumes nothing.
6. The Send All audit row is written after the send and is best-effort.
7. A6 consumer review is incomplete: the payroll-lock (attendance) and document modules do not call `revalidateActorInTx`, and neither do the individual finance paths (`payrollGuarded` takes the lock keys but does not revalidate the actor). Whether these re-read platform authority by other means was not verified. Test 48 adds no membership-revocation test; that case relies on the earlier tests `PAY-LOCK-REVOKED-RACE-01` and `P5-CONVERT-ACTOR-REVOKED-01`.
8. Not covered by a test: the 30 s provider timeout (the tests replace `sendMail`); stale settlement on an outbox row after its claim was recovered; the foreign-stamp exclusion on the scheduled scan (tested on the in-app path only); a thrown error in the authorization lookup during digest delivery. Process memory was not measured; the manual Send Me / Send All path bounds memory per recipient only.
9. A Phase 5 `notifications.documentDigestDeferredUntil` key left in an existing database is no longer read; a weekend deferral pending under it at cut-over would not be executed.

**Reminders and appointments** (from `63`):

10. Delivery after conversion uses the person's current module: the assignee or responsible user then needs `employees:read`, otherwise the reminder is suppressed with `ASSIGNEE_NOT_AUTHORIZED` / `RESPONSIBLE_NOT_AUTHORIZED`. This follows from the code and has no dedicated test.
11. The appointment duplicate check (same person, type and instant) is application-level under an advisory lock, not a database constraint.
12. The appointment type catalogue is a provisional allowlist; agency-side roles have no appointment access in this release (both pending decisions, §11).

**Bulk finance** (from `64` and the code):

13. Bonuses cannot be represented: the model has no type or record semantics for an amount owed to the employee. No bonus type was added.
14. `64` §10 says an oversized selection is refused "before any database access". Since `8d49542`, the BD-05 tenant check runs first; for a platform caller that names a `tenantId` it reads the tenant row before the size check.

**Evidence scope:**

15. Browser acceptance is not part of tests 48–52 or of the F-1 check script. The authorization asks for English and Arabic browser acceptance of reminders (C7), appointments (D8), bulk finance preview and confirmation (E13) and Arabic RTL rendering of errors (B1). These are covered by `backend/test/browser/phase6-acceptance.mjs` (`P6BR-01` – `P6BR-17`); results and screenshots (`screenshots/phase6/`) are in `61` §4. A screen is not evidence of scheduling, deduplication, delivery or financial atomicity; those rest on tests 48–52.
16. ~~The F-1 check named a non-existent `FINANCE.BULK_PERIOD_LOCKED`.~~ **Corrected in `d446a7a`**: the representative is `FINANCE.PERIOD_LOCKED` with its `month` / `year` parameters (175 checks passed then; 183 after `d627034`, `61` §7).

**Operational.** No production migration, backfill, reconciliation apply or permission synchronization was run. These are Phase 7 matters and need separate authorization (`67`, proposal only).

---

## 11. Pending decisions — not implemented

No further decision was approved implicitly. The following remain pending, and nothing in Phase 6 implements them:

| Decision or matter | Effect on the Phase 6 implementation |
|---|---|
| BD-02 production configuration | Not touched |
| BD-07 general permission AND/OR semantics | Not changed; new endpoints use the existing guards |
| BD-08 platform notification-recipient policy | Platform digest recipients keep the existing semantics (`platformDigestRecipients()`) |
| BD-09 historical production-data remediation | No production data touched; reconciliation is local-only |
| BD-14 dependency maintenance | No dependency change |
| BD-44 distributed authentication throttling | Not touched |
| BD-45 legacy tenantless users | Not touched |
| Remainder of BD-41: historical global locks | `LEGACY_GLOBAL` lock rows are not reinterpreted by the financial lock check |
| Recurring reminders | No recurrence field or logic |
| External calendar synchronization | No ICS, invitation or calendar sync |
| CSV bulk financial import, per-row amounts | One amount per batch; no import |
| Procurement state transitions and notifications | Not touched |
| Backward workflow transitions and reopening | Not touched |
| Retention, legal holds, physical destruction | No physical delete added (reminders, appointments, batches have none) |
| Public-holiday scheduling | Weekend deferral only |
| Tenant-specific notification-rule overrides | Intervals come only from the global default, the type override or the built-in list |

Raised by Phase 6 and recorded as pending in `66` §3: bonus transactions; payroll-exempt transaction types; a default grant of `finance:bulk-create`; aggregate bulk-finance notification recipients; the final appointment type catalogue; appointment access for agency-side roles; automatic appointment reminder offsets (`63`).

---

## 12. Restrictions respected

- No change to any package manifest or lockfile; no dependency added or upgraded. The F-1 check script uses esbuild, which is already installed as Vite's dependency.
- No merge, no deployment, no change to `main`, no production connection, no production data, credentials or confidential files.
- No production migration, backfill, permission synchronization, storage or ACL change.
- No real e-mail: the tests replace the transport with an in-process recorder and refuse to run when a delivery key is configured.
- No real financial transaction: all financial data is synthetic.
- Synthetic test data only (fixture database and synthetic labels such as `P6R_*`).
- No physical destruction of notes or documents; no new delete route for reminders, appointments or batches.
- Schema changes are limited to the five migrations authorized by P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA and P6-NOTIFICATION-SCHEMA.
- All six languages and RTL kept; existing UI components reused.
