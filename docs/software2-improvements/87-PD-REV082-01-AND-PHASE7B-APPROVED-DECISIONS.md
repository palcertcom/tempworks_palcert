# 87 — PD-REV082-01 and Phase 7B: Approved Decisions

**Authorization:** "TempWorks: Final REV-082 Policy Closure and Phase 7B — Authorized Read-Only Operational Assessment", **2026-12-07**.
**Independent review decision:** ENGINEERING_READY_FOR_PHASE_7B, subject to completion of the newly approved PD-REV082-01 correction before the operational assessment.
**Reviewed HEAD:** `7210110ab92e743769cacacf01813e6c3fb24bfb`. **Original baseline (main):** `63527e88f8b4b93c02cddeb78912b69be2028526`. PR #1 open, draft, unmerged.

The product owner explicitly approved the two decisions below. The Arabic wording is recorded verbatim, as given; the English text is the implementation interpretation given in the authorization. Where an earlier document proposes broader operational activity than these approvals, these approvals take precedence.

The authorization has two strictly separated packages:
- **Package A** — local engineering implementation and verification of PD-REV082-01 (narrow code changes; isolated synthetic local tests).
- **Package B** — Phase 7B read-only operational assessment of the actual operational environment, only through already authorized, suitably restricted read-only access.

Neither package authorizes production changes, migration execution, restoration of production backups, staging provisioning, deployment or merging. Package B starts only after Package A passed its engineering gate.

## 1. PD-REV082-01 — Protect the last active tenant administrator during global permission changes

**Approved Arabic wording (verbatim):**

> رفض أي تعديل لصلاحيات الأدوار العامة أو تطبيق Permission Change Set يؤدي إلى فقدان شركة فعالة آخر مدير مخول بإدارة عضوياتها. تطبيق الحماية داخل المعاملة نفسها مع ضمان سلامتها عند التزامن، وتسجيل الأثر دون إعادة منح الصلاحيات الملغاة تلقائيًا. تبقى استعادة إدارة الشركات التي لا يوجد فيها مدير أصلًا معلقة. التنفيذ والاختبار محليًا فقط.

**Implementation interpretation:**

Reject any modification of global role permissions or application of a permission change set that would cause an active tenant to lose its last administrator authorized to manage memberships. The invariant is enforced:
- inside the same transaction as the proposed permission modification;
- against the current authoritative authorization state;
- with concurrency-safe coordination;
- before the change commits;
- with appropriate impact reporting and audit evidence.

Revoked permissions are not restored automatically. No recovery rule is invented for tenants that already have no active authorized administrator (recovery remains pending). All implementation and testing of this correction is local and synthetic.

This decision supersedes the interim behaviour of REV-082 (`83` §5.5), under which a deliberate global revocation was allowed with its impact recorded.

## 2. P7B-READ-ONLY — Operational assessment

**Approved Arabic wording (verbatim):**

> السماح بتنفيذ التقييم التشغيلي للبيئة الفعلية وفق الوثيقة 74 باستخدام صلاحيات قراءة فقط، ومراجعة إعدادات التشغيل ومخطط قاعدة البيانات وسجل الترحيلات والصلاحيات والتخزين والنسخ الاحتياطية والبيانات التاريخية. إعداد تقارير منقحة ومقترحات للتغييرات دون تنفيذها، ودون كشف الأسرار أو البيانات الشخصية غير اللازمة. تستبعد عملية استرداد النسخة الاحتياطية وتنفيذ الترحيلات على النسخة المستردة حتى تفويض مستقل.

**Implementation interpretation:**

Perform the read-only operational assessment defined in `74`, subject to the explicit exclusions of the authorization. Authorized scope:
- current deployed application revision;
- operational configuration;
- PostgreSQL version and schema catalogue;
- migration history;
- current permission grants and revocations;
- tenant and membership integrity;
- historical data inconsistencies;
- storage and CDN configuration;
- backup availability and metadata;
- release compatibility analysis;
- sanitized reports and proposed future changes.

The assessment must not change the operational environment. Backup restoration and migration rehearsal against a restored production copy are excluded and need a separate authorization: item 22 is limited to backup metadata and existing evidence; item 36 is DEFERRED_BY_AUTHORIZATION.

## 3. Explicit exclusions (both packages)

Modifying main; merging PR #1; deploying; restarting production services; changing production environment variables or settings; creating or modifying production database roles; production DDL or DML, migrations, backfills, `prisma db push`, seeds; synchronizing, granting or revoking production permissions or applying production change sets; assigning historical accounts to tenants; modifying production storage objects, ACLs or bucket policies; CDN invalidation; restoring, downloading or copying production backups or full dumps; creating a restored production database or running migrations on one; provisioning staging; real e-mail; financial transactions; active exploit, stress or penetration tests against production; exposing credentials or unnecessary personal information.

Read-only credentials or provider access that are not available are recorded as blockers; they are not created, guessed, or substituted by write-capable credentials.

## 4. Decisions that remain pending

BD-02 final configuration; BD-09 historical-data remediation; BD-44 distributed throttling and trusted proxy; D-04 incompatible major dependency upgrades; **recovery of companies without an active authorized administrator**; membership permission override precedence and activation (REV-080 stays inactive); tenant-specific role grants; actual production grants and revocations; historical account-to-tenant assignments; historical global payroll-lock semantics; HR access to the global contract document-type mapping; the applicant deletion-request status read for the submitter; retention and physical destruction; procurement rules; workflow reopening; appointment catalogue changes; bonus-payment semantics; payroll-exempt finance types; production-derived data restoration and handling; staging provisioning and deployment; production migrations and backfills; SEC-16 historical storage conversion; CDN invalidation; production cutover.

An operational finding is not approval to correct it; a recommendation remains a recommendation until explicitly approved.
