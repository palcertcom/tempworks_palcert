# 66 — Phase 6 Approved Business Decisions

| Field | Value |
|---|---|
| Authorization | Phase 6 — Authorized Final Functional Development and Notification Reliability Completion. CONDITIONAL GO, 2026-12-05 |
| Reviewed head | `799b3cc0f273c727c1d33df9fffcea7adfadd029` |
| Decisions | BD-34, BD-35, BD-39, BD-40, BD-41-C, BD-42, P6-SCHEMA, P6-DOCUMENT-TYPE-SCHEMA, P6-LOCALIZED-ERRORS, P6-DIGEST-POLICY, P6-NOTIFICATION-SCHEMA (eleven) |
| Authorization date | 2026-12-05 |
| Not authorized | Merge, deployment, any production operation (migration, backfill, permission synchronization, storage, credentials, real e-mail, real financial transaction). Phase 7. Every other pending decision |
| Related | `60` (implementation), `61` (test results), `62` (notification reliability), `63` (reminders and appointments), `64` (bulk finance), `65` (migrations), `08` (decision register) |

## 0. Original wording and its interpretation

The product owner's approvals are written in **Arabic**. §1 records them **verbatim**; they are the authoritative approval. §2 records the English implementation interpretation: how each decision was read and what was built. Where the two could differ, the Arabic text prevails; a divergence is a defect in the interpretation, not a change to the decision.

## 1. Product-owner approvals (verbatim, Arabic)

<div dir="rtl" lang="ar">

### 1.1 BD-34 — Note Reminders
مسؤول واحد لكل تذكير، مع تاريخ ووقت محددين بتوقيت Europe/Bratislava، دون تكرار دوري في الإصدار الأول. إشعار داخل النظام وبريد حسب التفضيلات. دعم إكمال التذكير وإلغائه، والمحافظة على خصوصية الملاحظة.

### 1.2 BD-35 — Appointment Management
إضافة مواعيد للمرشحين والموظفين تشمل النوع والتاريخ والوقت والمكان والملاحظات والمسؤول والحالة، مع عرض قائمة المواعيد وتذكيراتها. لا تكامل خارجي مع التقويم في الإصدار الأول، والمحافظة على حقل Visa.appointmentDate الحالي.

### 1.3 BD-39 — Bulk Transaction Scope
المقصود هو المعاملات المالية غير المرتبطة بالحضور، مثل المكافآت والخصومات والسلف، لمجموعة من الموظفين دفعة واحدة، باستخدام أنواع المعاملات الموجودة.

### 1.4 BD-40 — Atomic Bulk Transactions
اختيار الموظفين من قائمتهم، وتطبيق نوع معاملة ومبلغ موحد عليهم، وعرض معاينة قبل التأكيد. تنفيذ العملية بالكامل داخل Transaction واحدة؛ فشل أي سجل يلغي العملية كلها. استيراد مبالغ مختلفة من CSV خارج النطاق الحالي.

### 1.5 BD-41-C — Finance and Payroll Locks
تخضع المعاملات المالية المؤثرة على الرواتب لقفل الموظف وقفل شركته في الشهر المالي المعني. لا تغيير للأقفال العامة التاريخية، ولا إنشاء منظومة أقفال مالية منفصلة دون موافقة أخرى.

### 1.6 BD-42 — Bulk Finance Authorization and Audit
صلاحية مستقلة finance:bulk-create، مع سجل تدقيق إجمالي وسجلات المعاملات الفردية، دون إرسال إشعار منفصل لكل موظف. إصلاح التحقق من مدخلات مسار attendance/bulk الحالي دون تغيير قواعد الحضور الأخرى.

### 1.7 P6-SCHEMA — Functional Schema Authorization
السماح بإعداد Migrations محددة للتذكيرات والمواعيد والمعاملات الجماعية ومنع تكرارها عند الضرورة، وإعادة استخدام الجداول الموجودة قدر الإمكان. الاختبار محلي فقط.

### 1.8 P6-DOCUMENT-TYPE-SCHEMA — Stable Required-Document References
السماح بتعديل مخطط البيانات لدعم documentTypeId كمرجع دائم في إعدادات الوثائق الإلزامية، مع الحفاظ على القيم التاريخية وتقرير التعارضات والأسماء المجهولة. الترحيل والاختبار على بيانات اصطناعية محلية فقط.

### 1.9 P6-LOCALIZED-ERRORS — Centralized API Error Localization
إصلاح مكون معالجة أخطاء API بصورة مركزية للحفاظ على Error Code ومعاملات الرسالة، وترجمة الرسائل وفق لغة المستخدم، مع رسالة آمنة عند غياب الترجمة. اختبار اللغات الست.

### 1.10 P6-DIGEST-POLICY — Scheduled Email Digest Semantics
البريد اليومي المجدول يجمع التذكيرات المستحقة غير المرسلة وفق فترات الإشعار وتفضيلات كل حدث، بدل تكرار جميع الوثائق يوميًا. تبقى المعاينة اليدوية Send Me منفصلة، مع حماية Send All من الاستخدام غير المصرح به.

### 1.11 P6-NOTIFICATION-SCHEMA — Notification Reliability Schema
السماح بالتعديلات المحدودة اللازمة لحفظ حالة تشغيل البريد اليومي ومنع تكراره، وتطبيق سجل منع التكرار على تذكيرات العقود ومواعيد Workflow، وإدارة الاسترداد بعد توقف العامل. الاختبار محلي فقط.

</div>

## 2. English implementation interpretation

| Decision | Interpretation implemented | Where |
|---|---|---|
| BD-34 | One assignee per reminder; a date and time in Europe/Bratislava (nonexistent spring-forward times refused, autumn ambiguous times explicitly disambiguated); no recurrence; in-app notification and e-mail per the assignee's preferences (event `NOTE_REMINDER_DUE`); complete and cancel (no delete); the assignee must be able to read the note (private notes: author and owning-tenant administrators only); reminder content carries no note text. No multiple assignees, no overdue escalation. | `63` §2, test 50 |
| BD-35 | Appointments for candidates (applicants) and employees with type (provisional allowlist plus free detail), date, time (Europe/Bratislava), location, notes, responsible user, status (scheduled / completed / cancelled), history, a filtered list and a profile tab, and optional reminders (`APPOINTMENT_REMINDER_DUE`). Appointments follow the person through conversion. No external calendar. `Visa.appointmentDate` keeps its behaviour: it is never written or synchronized (the person's appointment view only shows it, read-only). | `63` §3, test 51 |
| BD-39 | Bulk non-attendance financial transactions for employees using the existing active transaction types and the existing `FinancialRecord` model; no new category, no parallel accounting. The existing model has advances and amounts owed by the employee but no bonus type or semantics: bonuses are reported as a pending decision. | `64` §1, §12 |
| BD-40 | Explicit selection of visible employees in the Employees list; one type and one amount for all; a server-computed preview with exact decimal total; confirmation in one PostgreSQL transaction; any failure (including a locked payroll month of any selected employee) refuses the whole batch. No per-row amounts, no CSV. | `64` §4–§7, test 52 |
| BD-41-C | **Partial approval of BD-41** (with BD-41-A and BD-41-B). Every financial mutation of an employee record — bulk create and the individual create, update, delete, status / deduction changes — is refused when the financial month is locked for the employee or tenant-wide for the employee's authoritative tenant. The SEC-35 / BD-41-B lock rows, advisory keys and lock order are reused; no financial lock system was added; historical global locks are not reinterpreted. All employee records are treated as payroll-affecting (the model has no per-type classification). BD-41's remaining historical and financial decisions stay pending. | `64` §8, test 52 |
| BD-42 | Independent `finance:bulk-create` permission, granted to no role by default (a tenant System Admin holds every permission); an aggregate `FINANCIAL_BATCH_COMMITTED` audit row plus one `FINANCIAL_RECORD_CREATED` row per record, all in the batch transaction; no notification per record. `POST /attendance/bulk` validates every record with the single-record DTO (max 500); other attendance rules unchanged. | `64` §3, §9, §11; tests 52, 08 |
| P6-SCHEMA | Three additive migrations: `saas_twp6_3_note_reminders`, `saas_twp6_4_appointments`, `saas_twp6_5_financial_batches` (batch identity, traceability and durable idempotency). Existing tables reused (profile notes, notification outbox / ledgers, financial records). Validated locally only. | `65` |
| P6-DOCUMENT-TYPE-SCHEMA | `saas_twp6_2_document_requirement_refs`: stable `documentTypeId` references for required documents of job categories, job ads and stage templates; historical name values preserved as `legacyValue`; a local-only reconciliation tool reports resolved, ambiguous, unresolved, deleted-type and malformed entries and tenant conflicts. No automatic production backfill. | `65`, `60` §3, test 49 |
| P6-LOCALIZED-ERRORS | F-1 corrected centrally: API errors keep the server's code, safe parameters and field errors; the frontend localizes `errors.<group>.<KEY>` in the current language with a safe generic fallback; tested in six languages without changing authentication or authorization behaviour. | `60` §2 |
| P6-DIGEST-POLICY | The scheduled digest sends only due, previously unsent logical reminders (ledger identity: tenant, recipient, document, lifecycle, event, interval, channel), per-event preferences per row, document-type intervals, mute and current authorization. Send Me is separate and consumes no scheduled reminder; Send All requires SUPER platform authority and respects preferences and authorization. | `62`, test 48 |
| P6-NOTIFICATION-SCHEMA | `saas_twp6_1_notification_reliability`: durable digest runs (slot, eligibility, claim token, lease, cursors, attempts), digest items, and the subject ledger for contract and workflow-deadline reminders (also used by note and appointment reminders). Validated locally only. | `62`, `65` |

**BD-41-C is a partial approval of BD-41**, as are BD-41-A and BD-41-B. BD-41 as a whole is **not** approved: historical global-lock semantics and any further financial-lock decision remain pending.

## 3. Decisions still pending

No further decision was approved implicitly. Pending, in particular:

- BD-02 (production configuration);
- BD-07 (general permission AND/OR semantics);
- BD-08 (platform notification-recipient policy);
- BD-09 (historical production-data remediation);
- BD-14 (dependency maintenance);
- BD-44 (distributed authentication throttling);
- BD-45 (legacy tenantless users);
- the remainder of BD-41 (historical global locks);
- procurement state transitions and notifications;
- backward workflow transitions and reopening;
- retention, legal holds and physical destruction;
- public holidays;
- tenant-specific notification-rule overrides;
- recurring reminders;
- external calendar synchronization;
- CSV bulk financial import.

Questions raised by Phase 6 and recorded as **pending** (not decided here):

| Matter | Raised by | Where |
|---|---|---|
| Bonus transactions (no existing type or record semantics for an amount owed to the employee) | BD-39 | `64` §1, §12 |
| Payroll-exempt transaction types (the model has no per-type classification; all employee records are treated as payroll-affecting) | BD-41-C | `64` §1 |
| Default grant of `finance:bulk-create` to any role | BD-42 | `64` §3 |
| Aggregate bulk-finance notification recipients | BD-42 | `64` §9 |
| Final appointment type catalogue (the shipped list is provisional) | BD-35 | `63` |
| Appointment capability for agency-side roles (none in this version) | BD-35 | `63` |
