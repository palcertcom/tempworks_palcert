# 58 — Phase 5 Approved Business Decisions

| Field | Value |
|---|---|
| Authorization | Phase 5 — Authorized Notification Engine and Phase 4 Corrections. CONDITIONAL GO, 2026-12-05 |
| Reviewed head | `7f7b24e0e96f169dbcfd73057b71321e8aa331ca` |
| Decisions | BD-36, BD-37, BD-38, BD-48, P5-NOTIFICATION-SCHEMA, P4-DOB, P4-DOCUMENT-TYPE-ID, P4-ADVANCE-DIALOG |
| Not authorized | Merge, deployment, any production operation (migration, backfill, storage, credentials, real e-mail). The stable document-type-reference migration. Every other pending decision |
| Related | `54` (implementation), `55` (test results), `56` (delivery policy), `57` (migrations), `59` (operations), `08` (decision register) |

## 0. Original wording and its interpretation

The product owner's original decisions were written in **Arabic**. The implementation authorization the agent received was in **English**. This document keeps the two apart:

- **§1** records the product owner's approvals **verbatim, in Arabic**. That is the authoritative approval.
- **§2** records the **English implementation interpretation**: how the agent read each decision and what it built. Where the two could differ, the Arabic text prevails. A divergence is a defect in the interpretation, not a change to the decision.

Clarification for the Phase 4 register (`53`), as instructed:

> "The product owner's original decisions were expressed in Arabic, although the development authorization received by the implementation agent was in English. Do not infer that no approved Arabic wording exists. Preserve the distinction between the original product-owner approval and its English implementation interpretation."

`53` recorded the ten Phase 4 decisions "verbatim (English only)". That means only that the English authorization was the text the agent received. It does **not** mean no Arabic approval exists. `53` carries a note pointing here.

## 1. Product-owner approvals (verbatim, Arabic)

<div dir="rtl" lang="ar">

### 1.1 BD-36 — Weekend Notification Policy
تأجيل رسائل البريد المجدولة وإشعارات انتهاء الوثائق التي يحين موعدها السبت أو الأحد إلى الاثنين الساعة 08:00 بتوقيت Europe/Bratislava. تبقى إشعارات داخل النظام فورية، وتستثنى رسائل الأمان والمصادقة والعمليات الفورية. لا تشمل السياسة العطل الرسمية حاليًا.

### 1.2 BD-37 — Configurable Expiry Notification Intervals
فترات افتراضية عامة قابلة للتعديل، مع إمكانية تخصيص الفترات لكل نوع وثيقة. حد أقصى ست فترات بين يوم واحد و365 يومًا، وإرسال إشعار واحد لكل وثيقة ولكل فترة ولكل مستلم مصرح له، دون تكرار غير مبرر.

### 1.3 BD-38 — Per-Document Notification Controls
إيقاف إشعارات وثيقة محددة دون إخفائها من العدادات أو تقارير الامتثال. سبب إلزامي وسجل تدقيق، ويزول الإيقاف عند التجديد. تستبعد الوثائق المؤرشفة من الإشعارات، وتعالج تنبيهاتها المفتوحة مع المحافظة على التاريخ.

### 1.4 BD-48 — Global Configuration Authority
إدارة أنواع الوثائق وفئات الوظائف وقواعد الإشعارات العامة بواسطة PlatformAdmin المخول فقط. لا يستطيع مدير شركة تغيير إعداد عام يؤثر على الشركات الأخرى. إعدادات الشركات الخاصة تبقى ضمن نطاقها المصرح به.

### 1.5 P5-NOTIFICATION-SCHEMA
السماح بإعداد Migrations محددة لإيقاف إشعارات الوثائق، وتخزين الفترات القابلة للتعديل، وتأجيل التسليم ومنع التكرار عند الحاجة، بعد إعادة استخدام الحقول والجداول الموجودة قدر الإمكان. الاختبار محلي فقط.

### 1.6 P4-DOB
تاريخ الميلاد والجنسية إلزاميان عند التحويل إلى موظف فقط، دون اختلاق بيانات بديلة. لا تصبح هذه الحقول إلزامية في التقديم الأولي بسبب هذا القرار.

### 1.7 P4-DOCUMENT-TYPE-ID
اعتماد documentTypeId مرجعًا ثابتًا للوثائق الإلزامية. المحافظة على توافق الإعدادات التاريخية، والإبلاغ عن الأسماء غير القابلة للحل. إعداد أي Migration إضافية لازمة كمقترح مستقل دون تنفيذها حتى اعتمادها.

### 1.8 P4-ADVANCE-DIALOG
إزالة نافذة Advance غير المستخدمة إذا كان زر Complete يغطي وظائفها المعتمدة بالكامل. عدم حذف أي وظيفة لازمة أو تغيير سياسات العودة إلى المراحل السابقة.

</div>

## 2. English implementation interpretation

| Decision | Interpretation implemented | Where |
|---|---|---|
| BD-36 | Scheduled e-mail and document-expiry e-mail that become due on a Saturday or Sunday in Europe/Bratislava are held until Monday 08:00 Europe/Bratislava. In-app notifications are always immediate. Security, authentication and transactional (immediate-operation) e-mail is never deferred. No public holidays. Every notification event has a class (`56` §2); only SCHEDULED, EXPIRY and INFORMATIONAL e-mail is deferred; an unknown event is treated as TRANSACTIONAL (never delayed). | `56` §2–§3, `54` §6 |
| BD-37 | One global default list, editable, plus an optional per-document-type list. A list is 1 to 6 distinct whole numbers of days from 1 to 365. Precedence: type list, else global list, else the built-in 60, 30, 14, 7. One reminder per document, interval and authorized recipient. A document first seen late gets only the closest reached interval ("no unjustified repetition"). | `56` §4, `54` §5 |
| BD-38 | A per-document mute with a mandatory reason, audited. Muting stops reminders (in-app scan, digest row, expiry e-mail) but **does not hide** the document: counters, compliance alerts and compliance reports are unchanged. Renewal ends the mute. Archived documents raise no notifications; on archiving, the document's open compliance alerts are resolved with a note and the rows kept (history preserved). | `56` §5, `54` §4 |
| BD-48 | Creating, changing and deleting global document types, job categories (JobType), global notification rules and the global reminder intervals requires an authorized PlatformAdmin (level OPERATOR). Tenant administrators get 403 and nothing changes. Reads stay available. Tenant-scoped settings are unchanged. | `54` §3.6 |
| P5-NOTIFICATION-SCHEMA | Three narrowly scoped, additive, idempotent migrations: TW-023 (three nullable mute columns on `documents`), TW-022 (one nullable integer array on `document_types`), TW-021 (deferral and claim columns on the existing outbox table, plus the dedup ledger). Existing fields and tables are reused where possible (the outbox already existed). Validated locally only. | `57` |
| P4-DOB | Date of birth and nationality are required when converting a candidate to an employee (single and bulk); no placeholder is ever invented. They stay optional at the initial application. | `54` §2.2 |
| P4-DOCUMENT-TYPE-ID | `documentTypeId` is the canonical reference for required documents. Name-based historical configuration stays readable; a name that cannot be resolved is reported, never silently satisfied. The stable-reference migration is a separate proposal (`57` §6), **not** executed. | `54` §2.5 |
| P4-ADVANCE-DIALOG | The board's Advance dialog was removed: Complete covers every approved function. No backward-transition policy changed. | `54` §2.6 |

## 3. Decisions still pending

Every decision not listed above stays pending. In particular: tenant-scoped notification rules or intervals, public holidays, quiet hours outside the weekend, BD-02, BD-07, BD-09, BD-14, BD-44, BD-45 and the operational part of BD-48 (production configuration ownership), TW-019, TW-020, TW-026 and the BD-31 backward transitions.
