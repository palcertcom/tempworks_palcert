# 63 — Note Reminders and Appointments Design (Phase 6, Packages C and D)

| Field | Value |
|---|---|
| Requirements | TW-019 (note reminders), TW-020 (candidate and employee appointments) |
| Decisions | BD-34 (note reminders), BD-35 (appointments), P6-SCHEMA; preserved: BD-05, BD-10, BD-30, BD-33, BD-36, BD-48, REV-054 |
| Migrations | `saas_twp6_3_note_reminders`, `saas_twp6_4_appointments` (validation in `65`) |
| Backend, Package C | `backend/src/profile-notes/note-reminders.controller.ts`, `note-reminders.service.ts`, `note-reminder-eligibility.ts`, `dto/note-reminder.dto.ts` |
| Backend, Package D | `backend/src/appointments/appointments.controller.ts`, `appointments.service.ts`, `appointment-reminder-eligibility.ts`, `dto/appointment.dto.ts`; conversion hook in `backend/src/applicants/applicants.service.ts` |
| Notification engine | `backend/src/notifications/notifications.service.ts` (`checkNoteReminders`, `checkAppointmentReminders`, `deliverDueReminder`), `delivery-policy.ts`, `notification-events.ts`, `notification-audience.ts`, `notifications-scheduler.service.ts` |
| UI | `src/app/components/profile-notes/NoteReminders.tsx`, `ProfileNotesList.tsx`; `src/app/pages/appointments/AppointmentsList.tsx`; `src/app/components/appointments/AppointmentDialogs.tsx`, `ProfileAppointments.tsx` |
| Tests | `50-phase6-note-reminders` (13), `51-phase6-appointments` (13); negative controls NC-23, NC-24 |
| Commits | C: `6f17b69` schema, `fdd790c` logic, `81386b1` API, `bec691a` UI, `2681d59` tests. D: `a945fee` schema, `960e1ce` logic, `f096da9` API and conversion, `9592c5f` UI, `367bb1f` tests |

## Summary

**Note reminders (BD-34).**
- A reminder belongs to exactly one unified profile note.
- It has one assignee and one Europe/Bratislava date and time.
- There is no recurrence, no second assignee and no escalation.
- Its lifecycle is SCHEDULED, then COMPLETED or CANCELLED. Rows are never deleted.
- It is delivered once per version on the Phase 5 notification engine: in-app and e-mail, according to the assignee's preferences.
- It never weakens the note's privacy. Only a user who may read the note can be assigned, and the notification never carries the note text.

**Appointments (BD-35).**
- An appointment belongs to one existing applicant/candidate or employee. No separate person record is created.
- It has a type, a Europe/Bratislava date and time, a location, notes, a responsible user and a status.
- It may have one optional reminder, entered explicitly by the user.
- It is visible only within the scope of its person's tenant. An employee-sharing grant gives no access.
- On candidate → employee conversion it moves to the employee in the same transaction, with its identity and history.
- `Visa.appointmentDate` is never written. It is shown read-only.
- There is no external calendar integration.

---

## Part C — Note reminders (TW-019, BD-34)

### C.1 Data model

Migration `saas_twp6_3_note_reminders` is additive, idempotent, runs in one transaction and verifies its own objects. It is never run at start-up and writes no data.

**`profile_note_reminders`**

| Column | Meaning |
|---|---|
| `id` | Reminder identity |
| `noteId` | Parent note (`profile_notes`) |
| `tenantId` | Authoritative tenant: the note owner's tenant when the reminder was created |
| `assigneeId` | The single responsible user |
| `remindAt` | The unambiguous scheduled instant (UTC) |
| `localDate`, `localTime`, `timeZone` | The values the user entered. `timeZone` is always `Europe/Bratislava` |
| `status` | `SCHEDULED`, `COMPLETED` or `CANCELLED` |
| `version` | Starts at 1. Every reschedule or reassignment adds 1. It is the delivery identity |
| `dispatchedVersion` | The last version the engine settled, whether delivered or suppressed |
| `deliveredAt` | Delivery outcome of the current version |
| `suppressedAt`, `suppressedReason` | Suppression outcome of the current version |
| `createdById`, `createdAt` | Creation attribution |
| `updatedById`, `updatedAt` | Last-change attribution |
| `completedById`, `completedAt` | Completion attribution |
| `cancelledById`, `cancelledAt`, `cancelReason` | Cancellation attribution |

**`profile_note_reminder_events`** is the append-only history. Each row has `reminderId`, `action`, `actorId` (null for engine events), `version`, `details` (JSONB) and `createdAt`.

**Constraints**

`profile_note_reminders_chk`:
- `status` is one of the three states, and `version >= 1`.
- `dispatchedVersion` is null, or between 1 and `version`.
- `COMPLETED` holds exactly when `completedAt` and `completedById` are both set. The same rule links `CANCELLED` to `cancelledAt` and `cancelledById`.
- `cancelReason` is allowed only on a cancelled reminder and is at most 500 characters.
- `suppressedAt` and `suppressedReason` are both null or both set.
- `localDate` matches `YYYY-MM-DD` and `localTime` matches `HH:MM`.
- `timeZone = 'Europe/Bratislava'`.

`profile_note_reminder_events_chk`:
- `action` is one of CREATED, RESCHEDULED, REASSIGNED, COMPLETED, CANCELLED, DISPATCHED, SUPPRESSED.
- `version >= 1`.

**Foreign keys.** All five are `ON DELETE RESTRICT`:
- `noteId` → `profile_notes`;
- `tenantId` → `tenants`;
- `assigneeId` and `createdById` → `users`;
- `reminderId` → `profile_note_reminders`.

`updatedById`, `completedById` and `cancelledById` have no foreign key.

**Indexes.**
- `(status, remindAt)`: the due scan;
- `(noteId)`;
- `(assigneeId, status)`;
- `(tenantId)`;
- `(reminderId, createdAt)` on the events table.

**Duplicate prevention** reuses the existing `notification_subject_ledger`. No new ledger was created. The subject is `NOTE_REMINDER`, the lifecycle is `v<version>` and the interval is 0. There is one claim per channel.

**Recovery.** `migration.down.sql` is guarded. It refuses unless `tempworks.recovery_confirmed` names this migration. It also refuses while any reminder or reminder event exists: roll forward instead.

### C.2 API and required authority

Controller prefix: `profile-notes`. Every route needs a JWT. Authorization is decided per note and per reminder in `NoteRemindersService`. The rules are built on the canonical note policy (`ProfileNotesService.liveNoteFor`, `assertCapability` and `note-access.policy.ts`).

In the table, "owner module" is `employees` for an employee note and `applicants` for an applicant or candidate note.

| Method and path | Required authority |
|---|---|
| `GET /profile-notes/reminders?ownerType&ownerId` | Reminders of the profile's notes that the caller may read (`listByOwner`). Legacy stage notes are excluded. A reminder is returned only when its tenant equals its note's tenant |
| `GET /profile-notes/:noteId/reminders` | The caller may read the note; otherwise 404 |
| `GET /profile-notes/:noteId/reminder-assignees` | The caller may read the note and holds the owner module's `:update` |
| `POST /profile-notes/:noteId/reminders` | The caller may read the note and holds the owner module's `:update` |
| `PATCH /profile-notes/reminders/:id` (reschedule and/or reassign) | Read the note, the owner module's `:update`, **and** be the reminder's creator or a System Admin of the owning tenant |
| `POST /profile-notes/reminders/:id/complete` | Read the note, the owner module's `:read`, **and** be the assignee, the creator or an owning-tenant System Admin |
| `POST /profile-notes/reminders/:id/cancel` (optional `reason`) | As for PATCH |
| `GET /profile-notes/reminders/:id/history` | Read the note. The reminder's tenant must equal the note owner's tenant |

**There is no DELETE route.** `P6-REM-LIFECYCLE-01` checks that `DELETE` answers 404 and that the row stays.

**Hidden reminders.** A reminder whose note the caller cannot read answers `NOTE_REMINDER.NOT_FOUND` (404). This covers a foreign tenant, a private note and a deleted note. Its existence is never confirmed.

**Capability refusal.** A refused capability check comes from the note service's code. A read-only user trying to create a reminder gets 403 `NOTE.ACTION_NOT_PERMITTED` (`P6-REM-CREATE-01`). A caller who may read but is not allowed to act on a reminder gets 403 `NOTE_REMINDER.NOT_PERMITTED`.

**Server-side action flags.** The response carries `canManage`, `canComplete` and `overdue`, computed on the server. The UI shows only the actions these flags allow.

**Error codes.** There are fifteen `NOTE_REMINDER.*` codes:
- time: `TIME_INVALID`, `TIME_NONEXISTENT`, `TIME_AMBIGUOUS`, `TIME_IN_PAST`, `TIME_TOO_FAR`;
- assignee: `ASSIGNEE_INVALID`, `ASSIGNEE_NOT_AUTHORIZED`;
- access: `NOT_FOUND`, `NOT_PERMITTED`, `TENANT_REQUIRED`;
- state and limits: `CHANGED`, `ALREADY_CLOSED`, `TOO_MANY`, `NOTHING_TO_CHANGE`, `REASON_TOO_LONG`.

### C.3 Assignee rules

`assigneeMayReceive` (`note-reminder-eligibility.ts`) runs when a reminder is created, when it is reassigned, and for the picker. The same rules are re-checked at delivery (C.7).

The assignee must be:
1. an existing user who is `ACTIVE` and not deleted; otherwise `ASSIGNEE_INVALID`, or reason `ASSIGNEE_INACTIVE` at delivery;
2. a **current member of the reminder's tenant** who holds the owner module's `:read` there (`tenantAudience`); otherwise `ASSIGNEE_NOT_AUTHORIZED`;
3. **able to read the note** under the canonical policy (`mayReadNote`); otherwise `ASSIGNEE_NOT_AUTHORIZED`, or reason `ASSIGNEE_NO_NOTE_ACCESS` at delivery.

**Private notes (BD-30).** Only the note's author or a System Admin of the owning tenant may read a private note. So only they can be assigned a reminder on it. An HR user of the same tenant who is neither is refused (`P6-REM-PRIVATE-01`).

**Assigning never grants access.** Assigning a reminder does not grant access to the note. Nothing in the reminder path writes note access.

**No automatic reassignment.** A reminder is never reassigned automatically. An ineligible reminder is suppressed instead (C.7).

**Assignee picker** (`GET :noteId/reminder-assignees`):
- It lists active members of the note's tenant who hold the owner module's `:read`.
- For a private note, it lists only users who may read the note.
- It returns at most 500 users.
- Each entry contains only `id`, `firstName` and `lastName`. `P6-REM-ASSIGNEE-01` checks the exact key set.

The test also checks that the picker excludes all of these:
- users of another tenant;
- inactive users;
- users whose membership was removed;
- a tenant member without a role in that tenant.

### C.4 Time handling

**Entry.** The user enters a date (`YYYY-MM-DD`) and a time (`HH:MM`) in Europe/Bratislava, the only supported zone. `bratislavaLocalToInstant` in `delivery-policy.ts` turns them into an instant without guessing. It tries both possible offsets (UTC+2 and UTC+1) and keeps those whose local rendering is exactly the entered wall-clock time.

| Result | Example (synthetic) | Behaviour |
|---|---|---|
| `OK` | 2027-03-02 09:00 → 08:00Z (CET); 2027-07-01 09:00 → 07:00Z (CEST) | Stored |
| `NONEXISTENT` | 2027-03-28 02:30 (skipped by the spring change) | 400 `TIME_NONEXISTENT` |
| `AMBIGUOUS` | 2027-10-31 02:30 (occurs twice in autumn) | 400 `TIME_AMBIGUOUS`. `params.earlier` and `params.later` name both instants. A repeated request with `disambiguation` set to `EARLIER` or `LATER` selects one. A time is never picked silently |
| `INVALID` | 2027-02-30; 24:00; year outside 1970–9999 | 400 `TIME_INVALID`. A malformed string such as `9:00` is refused earlier by DTO validation |

**Past times.** An instant at or before "now" is refused with `TIME_IN_PAST`. This is checked when a reminder is created or rescheduled.

**Horizon.** An instant more than 3 × 366 days ahead is refused with `TIME_TOO_FAR` (`maxYears: 3`).

**DST changes.** An autumn-ambiguous time and a spring-skipped time are both tested in `P6-REM-TIME-01`.

### C.5 Limits

| Limit | Value | Where enforced |
|---|---|---|
| Open (SCHEDULED) reminders per note | 20 (`TOO_MANY`, 409) | Counted inside the create transaction |
| Scheduling horizon | 3 × 366 days | `resolveTime` |
| Cancellation reason | 500 characters | DTO, service and database CHECK |
| Assignee picker | 500 users | `MAX_ASSIGNEE_OPTIONS` |
| Due reminders per scan | 500 (`NOTE_REMINDER_SCAN_LIMIT`), oldest first | `checkNoteReminders` |

### C.6 Lifecycle

**States.** A reminder is `SCHEDULED` until it becomes `COMPLETED` or `CANCELLED`. There is no reopening, no recurrence, no escalation and no physical delete.

| Action | Effect |
|---|---|
| Create | `SCHEDULED`, version 1, `dispatchedVersion` null. Writes a `CREATED` event and audit `NOTE_REMINDER_CREATED` |
| Reschedule and/or reassign (PATCH) | Version + 1. `deliveredAt`, `suppressedAt` and `suppressedReason` are cleared. Writes `RESCHEDULED` (from/to local values and instant) and/or `REASSIGNED` (from/to user) at the new version. A request with no real change is refused with `NOTHING_TO_CHANGE` |
| Complete | `COMPLETED` with `completedAt` and `completedById`. The version is unchanged |
| Cancel | `CANCELLED` with `cancelledAt`, `cancelledById` and an optional `cancelReason`. The version is unchanged |

**Transactions and locking.** Every mutation runs in one transaction. Locks are taken in the same order as the conversion transaction:
1. owner row (employee or applicant) `FOR SHARE`;
2. note `FOR SHARE`;
3. reminder `FOR UPDATE`.

Inside the transaction:
- note access is decided again on the current rows;
- the caller's account and membership are re-read (`revalidateActorInTx`);
- the assignee is re-checked.

**Concurrency.** `version` is the optimistic-concurrency token. PATCH, complete and cancel accept an optional `version`, and a mismatch answers 409 `NOTE_REMINDER.CHANGED`. Every write is also conditional on `(id, version, status = 'SCHEDULED')`. A closed reminder answers 409 `ALREADY_CLOSED`.

**Stale deliveries.** A reschedule or reassignment raises the version. A delivery claimed for an older version therefore can no longer be sent (C.7). Completion and cancellation end delivery through the `status` check.

**Suppressed reminders.** A suppressed reminder stays `SCHEDULED`. Its creator or an owning-tenant admin may still reschedule or reassign it, which creates a new version that is delivered normally. Its assignee, creator or an owning-tenant admin may complete it, and its creator or an owning-tenant admin may cancel it.

### C.7 History and audit

**History.** Every user change writes one `profile_note_reminder_events` row with the actor. The engine writes `DISPATCHED` or `SUPPRESSED` with a null actor:
- `DISPATCHED` records the per-channel preference decision and, per channel, whether that version's delivery is claimed: a channel counts as claimed when its ledger key for the version exists, whichever scan claimed it (commit `085b47a`; `P6-REM-RETRY-01` HISTORY_RECORDS_DELIVERY);
- `SUPPRESSED` records the reason.

**Audit.** Every user change also writes an `audit_logs` row:
- action `NOTE_REMINDER_<ACTION>`;
- entity `ProfileNoteReminder`;
- tenant: the reminder's tenant.

**No note text.** History and audit never contain the note text. `P6-REM-CREATE-01` and `P6-REM-AUDIT-01` check this.

**Who sees history.** Any user who may read the note sees the history (`GET reminders/:id/history`).

### C.8 Delivery on the notification engine

**Event.** `NOTE_REMINDER_DUE`, category `Reminders`, type `INFO`, delivery class **`SCHEDULED`**. In-app and e-mail are both on by default.

`requiredPermission` is `null`. The recipient's access is not one static permission: it is decided per reminder, by the eligibility rule below.

**Scheduler.**
- A one-minute reminder tick (`REMINDER_TICK_MS = 60 000`) calls `runReminderChecks`.
- A tick that finds the previous one still running is skipped, so ticks never overlap.
- The timer is `unref`'d.
- In legacy mode there is one scan for all tenants.
- When the tenant-aware scheduler is engaged, there is one scan per ACTIVE, non-system tenant inside its tenant context (concurrency 4, 60 s per tenant).
- The same checks also run in the six-hourly `runAllChecks` and `runAllChecksForTenant`.

**Scan** (`checkNoteReminders`). A reminder is due when all of these hold:
- `status = 'SCHEDULED'`;
- `remindAt <= now`;
- `dispatchedVersion` is null or less than `version`.

The scan takes at most 500 reminders, ordered by `remindAt` and then `id`.

**Eligibility** (`noteReminderEligibility`). This one decision is used in three places:
- at scan time;
- inside each channel's claiming transaction, with the reminder row locked `FOR SHARE` (subject validator `NOTE_REMINDER`);
- by the outbox worker immediately before an e-mail is handed to the transport.

Any error fails closed (`CHECK_FAILED`).

| Reason | Meaning | Outcome |
|---|---|---|
| `REMINDER_MISSING` | Row not found | **Transient**: not suppressed, re-read at the next scan |
| `REMINDER_NOT_SCHEDULED` | Completed or cancelled meanwhile | Transient |
| `REMINDER_CHANGED` | The version moved on | Transient |
| `CHECK_FAILED` | The check itself failed | Transient |
| `NOTE_DELETED` | The note was soft-deleted | **Suppressed** |
| `OWNER_UNAVAILABLE` | The owner is missing, deleted or unresolvable | Suppressed |
| `NOTE_TENANT_CONFLICT` | The owner or a note attribution resolves to another tenant (REV-061) | Suppressed |
| `ASSIGNEE_INACTIVE` | The assignee is no longer an ACTIVE user | Suppressed |
| `ASSIGNEE_NOT_AUTHORIZED` | The assignee is no longer a member with the owner module's `:read` | Suppressed |
| `ASSIGNEE_NO_NOTE_ACCESS` | The assignee can no longer read the note (for example, it became private) | Suppressed |

**Per-channel delivery** (`deliverDueReminder`, shared with appointment reminders):
- The assignee's preference is read for `NOTE_REMINDER_DUE` per channel: `YES`, `NO` or `UNKNOWN`.
- Each `YES` channel takes one ledger claim (`IN_APP` or `EMAIL`). The full eligibility decision is repeated inside the claim. If the reminder is no longer eligible, the claim is rolled back.
- An **unreadable preference** (`UNKNOWN`) claims nothing on that channel. The version is left unsettled (pending), so the next scan retries. Channels already claimed are not repeated, because the ledger prevents it.
- A preference of `NO` on both channels still settles the version (`P6-REM-PREFS-01`).

**Settlement.**
- Before settling, the engine decides eligibility once more.
- The settling `UPDATE` is conditional on `(id, version, SCHEDULED, dispatchedVersion < version)`, so each version is settled exactly once.
- A suppressed reminder is settled with its reason and is not delivered.

**Weekend handling (BD-36).**
- In-app notifications are immediate.
- An e-mail queued on a Saturday or Sunday in Europe/Bratislava gets `notBefore` set to Monday 08:00 there and `deferredReason = 'WEEKEND'`. The weekend is decided by the time the e-mail is queued.
- Public holidays are not considered.

**Preferences.** The event appears under the `Reminders` category of the per-event preference matrix (user, then role default, then global default).

### C.9 Notification content

**Title and body.** These are the generic keys `events.noteReminderDue.title` and `events.noteReminderDue.body`, available in six locales.
- English title: "Note reminder due".
- English body: "A note reminder assigned to you is due ({{dueLocal}}, {{timeZone}}). Open the profile to view the note."

**Language.**
- The in-app row stores the English text together with `titleKey`, `messageKey` and `params`, so the client can localize it.
- The e-mail is rendered in the recipient's `preferredLanguage`.

**Parameters:**
- `dueLocal` (the local date and time);
- `timeZone`;
- `reminderId`;
- `subjectType` and `subjectId`;
- `lifecycle` (`v<version>`).

**Link.** `relatedEntity` and `relatedEntityId` point to the **profile**: the employee or applicant.

**Deliberately not included:**
- the note text;
- the person's name;
- the note id.

`P6-REM-DUE-01` checks the in-app row, the outbox row and the sent e-mail for the note text, the person's name and the note id.

**Other surfaces.** No dashboard widget, export, search index or reminder count endpoint was added. In the code, the only readers of `profile_note_reminders` are the reminder service, the eligibility module and the notification service.

### C.10 Conversion continuity

**The note moves with the person.** Unified notes keep their id across applicant → candidate → employee (BD-33, document `51`). The conversion moves the note to the employee, and the reminder keeps its `noteId`.

**Nothing in the reminder changes.** Tier change and conversion leave all of these untouched:
- the reminder row (`version`, `assigneeId`, `tenantId`, `status`);
- its history.

**After conversion** (`P6-REM-CONVERSION-01`):
- The reminder is listed on the candidate profile before conversion and on the employee profile after it.
- When due, it is delivered with `relatedEntity = 'EMPLOYEE'` and the new employee id.

**Delivery after conversion.** Eligibility uses the note's **current** owner type. After conversion the assignee therefore needs `employees:read` in the tenant. Without it the reminder is suppressed with `ASSIGNEE_NOT_AUTHORIZED`. This follows from the code and is not exercised by a dedicated test.

### C.11 User interface

`NoteReminders.tsx` is rendered under each note in `ProfileNotesList.tsx`. Legacy stage notes are excluded.

**Each reminder row shows:**
- the local date, time and zone;
- the assignee;
- the status badge;
- an **overdue** badge: due, and neither delivered nor suppressed;
- a **delivered** badge;
- a **suppressed (reason)** badge.

**Actions.** Complete, Reschedule/Reassign, Cancel (optional reason) and History. Each is shown only when the server's `canComplete` or `canManage` flag allows it. The Add action follows the profile's existing write flag. The overdue badge is informational only: there is no escalation.

**The add/edit dialog:**
- uses the assignee picker;
- has date and time inputs and a "Europe/Bratislava" zone hint;
- on a `TIME_AMBIGUOUS` answer, asks for the **earlier** or **later** occurrence.

**Localization.**
- Six locales.
- Page keys `noteReminders.*`.
- API error keys `note_reminder.*`.
- Dates are rendered `dir="ltr"` inside RTL layouts.

**Browser acceptance (English and Arabic)** is not part of test file 50. It is covered by `backend/test/browser/phase6-acceptance.mjs` (P6BR-01 – P6BR-04, P6BR-09, P6BR-15, P6BR-17): 17 / 17 PASS, `61` §4.

---

## Part D — Appointments (TW-020, BD-35)

### D.1 Data model

Migration `saas_twp6_4_appointments` is additive, idempotent and runs in one transaction. It verifies its own objects and writes no data. It does not touch `visas`.

**`appointments`**

| Column | Meaning |
|---|---|
| `id` | Appointment identity |
| `tenantId` | Authoritative tenant: the person's tenant |
| `ownerType` | `APPLICANT` (an applicant or candidate) or `EMPLOYEE` |
| `applicantId`, `employeeId` | The existing person identity. `applicantId` is kept after conversion as provenance |
| `convertedAt` | Set by the candidate → employee conversion |
| `type`, `typeDetail` | A type code from the catalog (D.2) and optional free text (≤ 120) |
| `startsAt` | The unambiguous instant (UTC) |
| `localDate`, `localTime`, `timeZone` | Entered values. The zone is always `Europe/Bratislava` |
| `location` (≤ 200), `notes` (≤ 2000) | Free text |
| `responsibleUserId` | The responsible user |
| `status` | `SCHEDULED`, `COMPLETED` or `CANCELLED` |
| `version` | Optimistic concurrency. Raised by every change, by complete and cancel, and by conversion |
| `reminderAt`, `reminderLocalDate`, `reminderLocalTime` | One optional, explicitly entered reminder |
| `reminderVersion` | Delivery identity of the reminder (D.7) |
| `reminderDispatchedVersion` | The last reminder version settled |
| `reminderDeliveredAt` | Delivery outcome of the current reminder version |
| `reminderSuppressedAt`, `reminderSuppressedReason` | Suppression outcome of the current reminder version |
| `idempotencyKey` | Client submission key (8–100 characters) |
| `createdById`, `createdAt` | Creation attribution |
| `updatedById`, `updatedAt` | Last-change attribution |
| `completedById`, `completedAt` | Completion attribution |
| `cancelledById`, `cancelledAt`, `cancelReason` (≤ 500) | Cancellation attribution |

**`appointment_events`** is the append-only history. Each row has `appointmentId`, `action`, `actorId`, `version`, `details` and `createdAt`. The allowed actions are CREATED, UPDATED, RESCHEDULED, REASSIGNED, COMPLETED, CANCELLED, CONVERTED, REMINDER_DISPATCHED and REMINDER_SUPPRESSED.

**`appointments_chk`** enforces the following.

Ownership shape:
- An `APPLICANT` row has `applicantId` set, `employeeId` null and `convertedAt` null.
- An `EMPLOYEE` row has `employeeId` set. If `convertedAt` is set, `applicantId` must also be set.

Field shape:
- `type ~ '^[A-Z][A-Z_]{1,39}$'`. The database bounds only the shape, not the catalog.
- The length bounds listed above.

Status and attribution:
- `status` is one of the three states, and `version >= 1`.
- Completion attribution is set exactly when the status is `COMPLETED`; the same for cancellation.
- `cancelReason` is allowed only when cancelled.

Time fields:
- Local date and time formats are checked.
- The zone must be `Europe/Bratislava`.

Reminder fields:
- `reminderAt`, `reminderLocalDate` and `reminderLocalTime` are all null or all set.
- **`reminderAt <= startsAt`**.
- `reminderDispatchedVersion` is null or between 1 and `reminderVersion`.
- The two suppression fields are both null or both set.
- `idempotencyKey` is 8–100 characters.

**Foreign keys.** All six are `ON DELETE RESTRICT`:
- `tenantId` → `tenants`;
- `applicantId` → `applicants`;
- `employeeId` → `employees`;
- `responsibleUserId` and `createdById` → `users`;
- `appointment_events.appointmentId` → `appointments`.

**Indexes.**
- `(tenantId, startsAt)`;
- `(applicantId)`;
- `(employeeId)`;
- `(responsibleUserId, status)`;
- `(status, reminderAt)`: the reminder scan;
- **partial unique** `(tenantId, createdById, idempotencyKey) WHERE idempotencyKey IS NOT NULL`;
- `(appointmentId, createdAt)` on events.

**Recovery.** The guarded `migration.down.sql` refuses unless maintenance is confirmed for this migration. It also refuses while any appointment exists.

### D.2 Type catalog (provisional)

`APPOINTMENT_TYPES` in `dto/appointment.dto.ts`:
- `MEDICAL_EXAMINATION`
- `POLICE_REGISTRATION`
- `VISA_APPOINTMENT`
- `EMBASSY`
- `INTERVIEW`
- `TRAINING`
- `DOCUMENT_SUBMISSION`
- `OTHER`

Each type may carry an optional `typeDetail`.

**This catalog is a provisional, application-level allowlist pending a business decision.** The code says so explicitly. It is not a database enum, so it can change without a migration.

A type outside the list is refused with 400 (`P6-APT-CREATE-01`). `GET /appointments/types` returns the list and the zone.

The examples in the original requirement (medical, police, visa) are covered. Their inclusion does not approve a rigid taxonomy (authorization D1).

### D.3 Responsible user

`responsibleMayAct` (`appointment-reminder-eligibility.ts`) runs on create, on reassignment and for the picker. The same rules are re-checked at reminder delivery.

The responsible user must be:
1. an existing user who is `ACTIVE` and not deleted; otherwise `RESPONSIBLE_INVALID`, or reason `RESPONSIBLE_INACTIVE` at delivery;
2. a **current member of the appointment's tenant** who holds the person module's `:read` there (`employees:read` or `applicants:read`), **in a role that is not agency-side**; otherwise `RESPONSIBLE_NOT_AUTHORIZED`.

`tenantAudience` gained `excludeRoles` for rule 2. The excluded roles are `Agency User` and `Agency Manager`.

**Picker** (`GET /appointments/responsible-options`):
- With a person, it lists eligible users for that person's tenant and module.
- Without one, it lists eligible users of the selected tenant for every person type the caller may read. This is used for the list filter.
- It returns at most 500 users.
- Each entry contains only `id`, `firstName` and `lastName` (`P6-APT-RESPONSIBLE-01`).

### D.4 Agency-side roles

In this release, appointments are internal.

**Caller side.** `AppointmentsService.permissions` gives no appointment capability at all to a caller whose role is `Agency User` or `Agency Manager`. For example, the list answers 403 to such a caller.

**Recipient side.** Such users cannot be chosen as responsible users and are excluded from reminder delivery (D.3).

**Navigation.** The sidebar entry is hidden for agency roles.

**Why.** The code comment gives the reason: agency-side roles see applicants only within their agency, under the applicant module's record-level rules, and appointments do not yet apply those rules. This restriction is an implementation decision of this release (see "Pending decisions").

### D.5 API and required authority

Controller prefix: `appointments`. Every route needs a JWT. "Person module" is `employees` or `applicants` by owner type.

| Method and path | Required authority |
|---|---|
| `GET /appointments` | A selected tenant (`TENANT_REQUIRED` otherwise). At least one of `employees:read` or `applicants:read` (403 otherwise). Only readable person types are returned |
| `GET /appointments/types` | Authenticated |
| `GET /appointments/person?ownerType&ownerId` | The person is in the caller's scope (404 otherwise) and the caller holds the module's `:read`. The response includes `canCreate` |
| `GET /appointments/responsible-options[?ownerType&ownerId]` | As for the person view, or list-level read |
| `POST /appointments` | Person in scope, the module's `:update`, a valid responsible user. Idempotent with `idempotencyKey` |
| `GET /appointments/:id`, `GET /appointments/:id/history` | Person in scope **and** the person's tenant equals `appointments.tenantId` (404 otherwise), plus the module's `:read` |
| `PATCH /appointments/:id` (edit, reschedule, reassign, set or clear the reminder; `version` required) | As for GET, but with `:update` |
| `POST /appointments/:id/complete`, `POST /appointments/:id/cancel` (optional `version`, `reason` ≤ 500) | As for GET, but with `:update` |

**There is no DELETE route.** `P6-APT-UPDATE-01` checks that `DELETE` answers 404 and that the row stays.

**Tenant System Admin.** The tenant `System Admin` role holds every capability inside its tenant (BD-01).

**Error codes** (prefix `APPOINTMENT.`):
- person: `OWNER_TYPE_INVALID`, `OWNER_REQUIRED`, `OWNER_NOT_FOUND`;
- type and tenant: `TYPE_INVALID`, `TENANT_REQUIRED`;
- start time: `TIME_INVALID`, `TIME_NONEXISTENT`, `TIME_AMBIGUOUS`, `TIME_IN_PAST`, `TIME_TOO_FAR`;
- reminder time: `REMINDER_TIME_INVALID`, `REMINDER_TIME_NONEXISTENT`, `REMINDER_TIME_AMBIGUOUS`, `REMINDER_IN_PAST`, `REMINDER_AFTER_START`;
- responsible user: `RESPONSIBLE_INVALID`, `RESPONSIBLE_NOT_AUTHORIZED`;
- access: `NOT_PERMITTED`, `NOT_FOUND`;
- state: `CHANGED`, `ALREADY_CLOSED`, `NOTHING_TO_CHANGE`;
- creation: `DUPLICATE`, `IDEMPOTENCY_KEY_REUSED`;
- other: `REASON_TOO_LONG`, `CONVERSION_TENANT_CONFLICT`.

### D.6 Tenant isolation

**Scope comes first** on every path.

**Person scope.** The person must exist and belong to the caller's selected tenant. This is checked by `DocumentAccessPolicy.assertCanAttach`, the same owner check used for notes and documents. A scope refusal is always **404**, so a foreign id is never confirmed.

**Appointment scope.** An existing appointment is in scope only when its person's current tenant equals `appointments.tenantId`. Otherwise it answers 404.

**Employee-sharing grants (BD-10).** A grant gives **no** appointment access. `P6-APT-FOREIGN-01` inserts an `employee_agency_access` row (`canView`, `canEdit`) for tenant B's agency on a tenant-A employee. It then repeats every probe: GET, history, PATCH, complete, cancel, the person view, responsible options and the list. Every probe still answers 404 or excludes the appointment.

**List ordering.** In the list, the scope is applied **before** filters and pagination. The scope is:
- `tenantId` = the selected tenant;
- only person types the caller may read;
- only appointments whose person currently belongs to that tenant.

`total` counts the scoped and filtered set. A foreign appointment never appears, even when its person id is given as a filter (`P6-APT-LIST-01`).

**Converted appointments on the candidate profile.** The person view also returns appointments that were converted to an employee. Each is shown only when the caller holds `employees:read` and the employee belongs to the appointment's tenant.

**Visa dates.** The person view includes visa appointment dates only when the caller holds `workflow:read`. They are taken from visas of that person in that tenant, or with a null tenant.

### D.7 Concurrency and idempotency

**Optimistic versions.**
- `PATCH` requires `version`. `complete` and `cancel` accept it.
- A mismatch answers 409 `APPOINTMENT.CHANGED`.
- Every write is conditional on `(id, version, status = 'SCHEDULED')`.
- A closed appointment answers 409 `ALREADY_CLOSED`, so there is no reopening.
- Conversion raises `version`. An edit based on the pre-conversion version is therefore refused (`P6-APT-CONVERSION-01`).

**Locking.** Write transactions take the person row `FOR SHARE` (the conversion's order), then the appointment `FOR UPDATE`. Inside the transaction:
- scope and capability are decided again;
- the actor is re-validated;
- the responsible user is re-checked.

**Idempotent create.** A create is keyed by `(tenant, creator, idempotencyKey)`:
- A retry with the same key and the same request returns the first appointment.
- A retry with the same key but a different request (owner, type, start or responsible user) answers 409 `IDEMPOTENCY_KEY_REUSED`.
- Two concurrent requests with one key are decided by the partial unique index. The losing request returns the winning appointment.

**Duplicate submissions with different keys.**
- Creates for one person are serialized by `pg_advisory_xact_lock(hashtext('appointment-person:' || ownerId))`.
- A second SCHEDULED appointment of the same type, for the same person, at the same instant answers 409 `DUPLICATE`.
- This duplicate check is application-level, under the lock. It is not a database constraint.

**UI key.** The UI generates one key each time the create dialog opens (`crypto.randomUUID`, with a fallback). A retried or double-submitted form therefore reuses the key.

`P6-APT-CONCURRENT-01` checks two cases:
- five concurrent submissions with one key create one appointment, and every response names it;
- four concurrent submissions with different keys create one appointment, and the other three get `DUPLICATE`.

### D.8 Time handling

Times use the same resolver as note reminders (C.4). Error prefixes are `TIME_` for the start and `REMINDER_TIME_` for the reminder.

**Start time.**
- It must be in the future.
- It must be at most 3 × 366 days ahead.
- An autumn-ambiguous time needs `disambiguation`; `reminderDisambiguation` does the same for the reminder.

**Reminder time.**
- It is optional.
- Its date and time must both be given.
- It must be in the future.
- It must be **at or before the start** (`REMINDER_AFTER_START`; also a CHECK constraint). A reminder exactly at the start is allowed (`P6-APT-TIME-01`).
- `clearReminder: true` removes it. It cannot be combined with a new reminder time.

**Offsets.** No automatic reminder offset is applied. Only an explicitly entered date and time is used.

### D.9 Lifecycle, history and audit

**States.** An appointment is `SCHEDULED` until it becomes `COMPLETED` or `CANCELLED`. There is no reopening and no recurrence. A cancelled appointment keeps all its data.

**History.** Every change writes one event and one audit row:
- `APPOINTMENT_CREATED`, `_UPDATED`, `_RESCHEDULED`, `_REASSIGNED`, `_COMPLETED`, `_CANCELLED`;
- entity `Appointment`, in the person's tenant.

**No notes or location text.** History and audit never copy these:
- CREATED records `hasLocation` and `hasNotes` as booleans.
- UPDATED records only the **names** of changed fields, plus the type change and the reminder change.

`P6-APT-CREATE-01` and `P6-APT-UPDATE-01` check this.

### D.10 Reminder delivery

**Event.** `APPOINTMENT_REMINDER_DUE`, category `Reminders`, class **`SCHEDULED`**. In-app and e-mail are on by default. `requiredPermission` is `null`; the recipient is decided per appointment. Subject validator: `APPOINTMENT_REMINDER`.

**Engine.** Delivery uses the same engine path as note reminders (`deliverDueReminder`):
- per-channel preferences;
- ledger claim per channel with the lifecycle `v<reminderVersion>`;
- in-claim re-check with the appointment row `FOR SHARE`;
- an unreadable preference leaves the reminder pending;
- settlement is conditional, exactly once per reminder version;
- weekend e-mail deferral to Monday 08:00 Europe/Bratislava;
- outbox revalidation before transport.

`checkAppointmentReminders` runs on the one-minute tick and in the six-hourly runs. It handles at most 500 reminders per scan.

**Reminder versioning.** `reminderVersion` is raised whenever the start, the reminder time or the responsible user changes. A pending delivery of the old schedule or recipient is therefore never sent. Two special cases:
- With no reminder after the change, the new version is marked as already settled, so nothing is pending.
- If only the start or the responsible user changes, and the unchanged reminder was already sent and is in the past, it is not sent again.

**Cancel and complete.** These do not raise `reminderVersion`. The eligibility check requires `SCHEDULED`, and the scan selects only SCHEDULED rows, so a cancelled or completed appointment is never reminded. A queued e-mail is cancelled by the outbox worker with `SUBJECT_INELIGIBLE` (`P6-APT-REMINDER-02`).

**Eligibility** (`appointmentReminderEligibility`). Any error fails closed.

| Reason | Outcome |
|---|---|
| `APPOINTMENT_MISSING`, `APPOINTMENT_NOT_SCHEDULED` (also: no reminder), `REMINDER_CHANGED`, `CHECK_FAILED` | Transient: not suppressed |
| `OWNER_UNAVAILABLE` (the person, by its current owner type, is missing or deleted) | Suppressed |
| `TENANT_CONFLICT` (the person resolves to another tenant) | Suppressed |
| `RESPONSIBLE_INACTIVE` | Suppressed |
| `RESPONSIBLE_NOT_AUTHORIZED` (no longer a member with `:read`, or now in an agency-side role) | Suppressed |

**Suppression.** A suppressed reminder writes `REMINDER_SUPPRESSED` with the reason and is never reassigned. A delivered reminder writes `REMINDER_DISPATCHED`.

**Reminder state in the API.** The API derives one state for the UI:
- `SENT`: delivered;
- `SUPPRESSED`: suppressed with a reason;
- `PENDING`: not settled yet, appointment still SCHEDULED;
- `NOT_SENT`: closed before the reminder was sent.

### D.11 Notification content restrictions

**Title and body.**
- English title: "Appointment reminder".
- English body: "You have an appointment on {{dueLocal}} ({{timeZone}}). Open the profile to view the appointment."
- `dueLocal` is the **appointment's** local date and time, not the reminder time.

**Parameters:** `dueLocal`, `timeZone`, `appointmentId`, `subjectType`, `subjectId` and `lifecycle`.

**Link.** The notification links to the employee or applicant profile.

**Deliberately excluded:**
- **The appointment type.** For example, `MEDICAL_EXAMINATION` would reveal health-related information in an inbox or an e-mail.
- The location.
- The notes.
- The person's name.

`P6-APT-REMINDER-01` checks the in-app row, the outbox row and the sent e-mail for the notes text, the location text, the person's name and the string `MEDICAL`.

### D.12 Candidate → employee conversion

The conversion is atomic (`applicants.service.ts`).

**Step 1: lock and check.** After the existing tenant checks, `lockConversionAppointments`:
- locks every `APPLICANT`-owned appointment of the candidate, `FOR UPDATE` and ordered by id;
- if any appointment is stamped with another tenant, refuses the whole conversion with 409 `APPOINTMENT.CONVERSION_TENANT_CONFLICT`. Nothing is moved across tenants.

**Step 2: move.** After the stage-note carry-over, `convertAppointmentsInTx` sets, for each appointment:
- `ownerType = 'EMPLOYEE'`;
- `employeeId`;
- `convertedAt`;
- `version + 1`.

The update is restricted to the candidate's appointments in the authoritative tenant. If the number of moved rows differs from the number locked, the conversion fails with `APPOINTMENT.CHANGED`. One `CONVERTED` event is appended per appointment, and the conversion audit records `appointmentsConverted`.

**Preserved:** identity, date and time, type, status, responsible user, notes, location, reminder fields and reminder version state, tenant, `applicantId` (as provenance) and the full history. Nothing is duplicated (`P6-APT-CONVERSION-01`).

**Failure handling.**
- A failure later in the conversion (an injected audit failure) rolls back every appointment change and event (`P6-APT-CONVERSION-02`).
- Once the inconsistent tenant stamp is corrected, the conversion completes.

**Reminders after conversion.** `reminderVersion` is **not** raised. A pending reminder is delivered once, linked to the employee (tested). Eligibility then uses the employee module, so the responsible user needs `employees:read`; otherwise the reminder is suppressed with `RESPONSIBLE_NOT_AUTHORIZED`. This follows from the code and is not covered by a dedicated test.

### D.13 Visa compatibility

**No visa writes.** The appointment service never writes `visas`, and there is no synchronization in either direction.

**Read-only display.** The person view returns `visaAppointments` as separate entries. Each entry has:
- `source: 'VISA'`;
- the visa id;
- `visaType`;
- the visa status;
- `appointmentDate`;
- `embassy`.

The UI shows these entries under their own heading with a "from visa record" badge.

`P6-APT-VISA-01` covers three things:
- creating, rescheduling and cancelling a `VISA_APPOINTMENT` leaves the visa row's `appointmentDate`, `updatedAt`, `status` and `embassy` unchanged;
- the visa entry is shown separately;
- a foreign tenant gets 404.

### D.14 List filters

`GET /appointments`. Each filter applies to the scoped set (D.6).

| Parameter | Meaning |
|---|---|
| `ownerType` | `APPLICANT` or `EMPLOYEE` |
| `ownerId` | Matches `employeeId` or `applicantId`, so it also finds converted appointments through the candidate id |
| `from`, `to` | Europe/Bratislava calendar dates, inclusive, compared with `localDate` |
| `type` | A catalog code |
| `status` | One of the three states |
| `responsibleUserId` | The responsible user |
| `search` | Person name. Up to 5 words; every word must match the first or last name, case-insensitive |
| `page`, `limit` | Default page size 25, maximum 100 (400 above). Ordered by `startsAt`, then `id`. The response carries `total` and `totalPages` |

### D.15 User interface

**Navigation.**
- Route `/dashboard/appointments`.
- The sidebar entry shows for `employees:read` or `applicants:read` (new `anyPermission`). It is hidden for agency roles.

**List page** (`AppointmentsList.tsx`):
- filters: person search (debounced), type, status (default `SCHEDULED`), responsible user, date range and person type;
- 25 rows per page;
- links to the person;
- reminder state badges;
- row actions.

**Profiles.** An **Appointments** tab was added to the employee, candidate and applicant profiles (`ProfileAppointments.tsx`). It offers create, edit, complete, cancel (with a reason) and history. Each action is shown only when the server's `canCreate` or `canEdit` flag allows it. The tab also shows the read-only visa dates.

**Dialogs** (`AppointmentDialogs.tsx`):
- type and detail;
- date and time with a zone hint;
- the earlier/later choice for an ambiguous time;
- location and notes;
- the responsible-user picker;
- an optional reminder;
- the idempotency key.

**Localization.** Six locales, RTL preserved.

**No calendar.** There is no calendar view, ICS export or external calendar invitation.

**Browser acceptance (English and Arabic)** is not part of test file 51. It is covered by `backend/test/browser/phase6-acceptance.mjs` (P6BR-05 – P6BR-09, P6BR-17): 17 / 17 PASS, `61` §4.

---

## Acceptance tests → criteria

The `sec` tags are copied from each `secTest`. The criteria are those of authorization §6 C7 and §7 D8, plus the C2/D2–D6 requirements the test also exercises. Results are reported in `61`.

### Test 50 — note reminders

| secTest id | `sec` | Acceptance criterion demonstrated |
|---|---|---|
| `P6-REM-CREATE-01` | TW-019, BD-34 | Authorized reminder creation. The Bratislava wall time is stored as one instant. History and audit are written, without the note text. Readers see the reminder; a read-only user cannot create one |
| `P6-REM-ASSIGNEE-01` | TW-019, BD-34 | Missing or invalid assignee: missing, unknown, inactive, foreign-tenant, removed-membership and role-less assignees are refused and nothing is written. The picker offers eligible users only, names only |
| `P6-REM-FOREIGN-01` | TW-019, BD-34, BD-05 | Foreign note: create, list, history, reschedule, complete, cancel and picker all answer 404 to another tenant. The reminder is not in foreign listings |
| `P6-REM-PRIVATE-01` | TW-019, BD-34, BD-30 | Unauthorized private-note assignee is refused. The picker is limited to the author and owning-tenant admins. A user who cannot read the note cannot see, read history of or complete its reminders |
| `P6-REM-TIME-01` | TW-019, BD-34 | Valid date and time (CET and CEST). Invalid DST time: spring gap refused; autumn overlap refused unless disambiguated, with both instants named and never picked silently. Past and beyond-horizon times refused |
| `P6-REM-DUE-01` | TW-019, BD-34, P6-NOTIFICATION-SCHEMA | No delivery before the due time. Delivery at the due time: one in-app and one e-mail, class SCHEDULED, linked to the profile. Concurrent workers and duplicate prevention. No note text, name or note id (C2) |
| `P6-REM-PREFS-01` | TW-019, BD-34, BD-48 | In-app and e-mail preference combinations: both, in-app only, e-mail only, none. The version settles even when both are off |
| `P6-REM-WEEKEND-01` | TW-019, BD-36 | Weekend e-mail deferral: in-app at once, e-mail at Monday 08:00 Europe/Bratislava |
| `P6-REM-LIFECYCLE-01` | TW-019, BD-34 | Complete. Cancel. Reschedule (the new version is delivered once; the stale schedule never is). Who may act. Stale version refused. A queued e-mail of a completed reminder is cancelled before transport. No physical delete |
| `P6-REM-RETRY-01` | TW-019, R-4, REV-066 | Restart and retry: an unreadable preference claims nothing; a crash inside the claim rolls back; a fresh scan delivers exactly once; the version's history records both channels. An e-mail whose preference is unreadable **at delivery** stays `PENDING` (not cancelled, nothing sent) and is delivered once when the preference is readable again (`24affb2`) |
| `P6-REM-SUPPRESS-01` | TW-019, BD-34, BD-30 | Revoked assignee. Deleted parent note. Privacy changed after scheduling. Deactivated assignee (C5). Each is suppressed with its reason and never reassigned. A queued e-mail of a revoked assignee is cancelled |
| `P6-REM-CONVERSION-01` | TW-019, BD-33, REV-054 | Candidate conversion: through applicant → candidate → employee, the reminder keeps its note, history and assignee. It is listed on the employee profile and delivered with the employee link |
| `P6-REM-AUDIT-01` | TW-019, BD-34, SEC-30 | Audit history: reschedule, reassign and cancel are in the history and the audit log with their actors. An owning-tenant admin may manage a reminder it did not create; a non-creator HR user may not. The reason length is bounded |

Not covered by test 50: browser acceptance in English and Arabic (C7, last item). Demonstrated by the browser checks P6BR-01 – 04, 09, 15, 17 (`61` §4).

### Test 51 — appointments

| secTest id | `sec` | Acceptance criterion demonstrated |
|---|---|---|
| `P6-APT-CREATE-01` | TW-020, BD-35 | Candidate appointment creation and employee appointment creation (CET and CEST instants), with no new person record. History and audit are written without the notes or location text. A read-only user lists but cannot create. A type outside the catalog is refused |
| `P6-APT-UPDATE-01` | TW-020, BD-35 | Valid update: edit, reschedule and reassign, each versioned. Cancellation (data and attribution kept). Completion. No reopening. Stale version refused. No physical delete. The history names changed fields, never their text |
| `P6-APT-LIST-01` | TW-020, BD-35, BD-05 | Authorized list (tenant scope and person-type permission before filters). Search and filters: person name, person id, date range, type, status, responsible user, person type. Pagination: disjoint pages, a total, maximum 100 |
| `P6-APT-TIME-01` | TW-020, BD-35 | Date and timezone validation: invalid, spring-gap and autumn-ambiguous times; past and beyond-horizon times; reminder incomplete, in the past, after the start or ambiguous. Nothing is written on refusal. A reminder exactly at the start is allowed |
| `P6-APT-RESPONSIBLE-01` | TW-020, BD-35 | Unauthorized responsible user: unknown, inactive, foreign-tenant, removed, role-less and agency-side users are refused, on create and on reassignment. The picker offers eligible users, names only |
| `P6-APT-FOREIGN-01` | TW-020, BD-35, BD-05, BD-10 | Foreign-tenant appointment and direct-ID authorization: every route answers 404, also with an employee-sharing grant. Agency-side roles have no appointment access |
| `P6-APT-CONCURRENT-01` | TW-020, BD-35 | Concurrent creation: one appointment per key under concurrency; a retry returns the same appointment; a reused key with another payload is refused; concurrent identical submissions with different keys create one |
| `P6-APT-REMINDER-01` | TW-020, BD-35, P6-NOTIFICATION-SCHEMA | Appointment reminder delivery: nothing before the reminder time; then one in-app and one e-mail to the responsible user; concurrent and repeated scans add nothing. No notes, location, type or name. The state shows SENT. A preference of "none" still settles the version |
| `P6-APT-REMINDER-02` | TW-020, BD-35 | A cancelled appointment produces no obsolete reminder (nor does a completed one or a cleared reminder). Rescheduled appointment: reschedule, new reminder time and reassignment each create a new version, delivered once to the new recipient and schedule. A queued e-mail of a cancelled appointment is cancelled |
| `P6-APT-REMINDER-03` | TW-020, BD-35, R-4 | Current recipient authorization: lost membership and deactivation are suppressed with their reasons and never reassigned. Retry and recovery after a crash inside the claim. Weekend e-mail policy |
| `P6-APT-CONVERSION-01` | TW-020, BD-35, REV-054 | Candidate conversion preserves the appointment and its reminder history: all fields unchanged; moved to the employee with the applicant kept as provenance; no duplicates; CONVERTED event; audit count; stale pre-conversion version refused; reminder delivered with the employee link |
| `P6-APT-CONVERSION-02` | TW-020, BD-35, REV-054 | Failed conversion rolls back the reassignment: appointments and history are untouched. Conflicting tenant ownership refuses the conversion (D5). The conversion succeeds once the data is consistent |
| `P6-APT-VISA-01` | TW-020, BD-35 | The existing `Visa.appointmentDate` remains unchanged (`appointmentDate`, `updatedAt`, `status` and `embassy` identical). It is shown read-only as a separate visa-record entry. A foreign tenant gets 404 |

Not covered by test 51: browser acceptance in English and Arabic (D8, last item). Demonstrated by the browser checks P6BR-05 – 09, 17 (`61` §4).

---

## Negative controls

The controls are defined in `backend/test/security/negative-controls.mjs`. Each one mutates the **compiled** backend (`dist/`), runs the guarding test file against a fresh local fixture, and then restores the file byte for byte (verified by SHA-256). A control counts as caught when one of its expected tests fails on the mutated build. **The result is reported in doc `61`.**

| Control | Gate | Mutation (compiled file) | Guarding file → expected test |
|---|---|---|---|
| **NC-23** — reminder privacy | A reminder of a private note can be assigned only to a user who may read the note (TW-019 / BD-34) | `profile-notes/note-reminder-eligibility.js`: in `assigneeMayReceive`, the `mayReadNote(...)` check that returns `ASSIGNEE_NO_NOTE_ACCESS` becomes `if (false)`. The assignee's note access is no longer checked | `50-phase6-note-reminders.test.mjs` → `P6-REM-PRIVATE-01` |
| **NC-24** — appointment tenant isolation | An appointment is visible and changeable only within the authorized scope of its person (TW-020 / BD-35) | `appointments/appointments.service.js`: in `authorized()`, the `personTenant(...)` scope resolution and the `tenant !== a.tenantId` → 404 check are replaced by `const tenant = a.tenantId;`. The person scope of an existing appointment is skipped; only the capability check remains | `51-phase6-appointments.test.mjs` → `P6-APT-FOREIGN-01` |

**NC-23 scope.** `assigneeMayReceive` is also rule 6 of the delivery-time eligibility. NC-23 therefore also disables the `ASSIGNEE_NO_NOTE_ACCESS` suppression. Only `P6-REM-PRIVATE-01` is declared as the expected catching test.

---

## Pending decisions and open items

Only items that the authorization or the code explicitly leaves open are listed.

| Item | Source | Status |
|---|---|---|
| Recurring reminders | Authorization §2 pending list. BD-34: "no recurrence in the first version" | **Not implemented; pending.** No recurrence field or logic exists |
| External calendar synchronization (ICS, invitations) | Authorization §2 pending list. BD-35; D6 | **Not implemented; pending** |
| Appointment type catalog | Authorization D1 ("document the remaining business decision"). `dto/appointment.dto.ts` marks the allowlist as a pending business decision | **Provisional allowlist** (D.2), pending a business decision. The DTO comment cites "doc 62" for this; the decision belongs in this document and the decision register (`66`) |
| Automatic appointment reminder offsets | Authorization D4 ("record the precise missing decision") | No approved offset exists. Only an explicitly entered reminder date and time is supported. Automatic offsets (for example, "one day before") are not decided |
| Agency-side access to appointments | Code: "appointments are internal in this release" (`appointment-reminder-eligibility.ts`, `appointments.service.ts`) | `Agency User` and `Agency Manager` have no appointment access and cannot be responsible users. Whether agency roles should get record-level appointment access is open |
| Public-holiday scheduling | Authorization §2 pending list | Weekend deferral only (BD-36). Holidays are not considered for reminder e-mails |
| Reopening, escalation, multiple assignees | BD-34 ("do not introduce…"); authorization C4 and D3 | Not implemented. No reopening of completed or cancelled reminders or appointments, and no overdue escalation (the overdue badge is informational) |
| Browser acceptance (English and Arabic) | Authorization C7 and D8 | Not part of tests 50 and 51. Covered by `backend/test/browser/phase6-acceptance.mjs`: 17 / 17 PASS (`61` §4) |
