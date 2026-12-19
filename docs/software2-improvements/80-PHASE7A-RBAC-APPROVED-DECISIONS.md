# 80 — Phase 7A-RBAC: Approved Decisions and Authorization

**Authorization:** "TempWorks: Phase 7A-RBAC — Authorized Final Authorization Compatibility and Engineering Closure". Independent review decision: **AUTHORIZED FOR BOUNDED ENGINEERING COMPLETION**.
**Authorization date:** 2026-12-06. **Decisions approved by:** the product owner, explicitly, on 2026-12-06.
**Repository / branch:** `palcertcom/tempworks_palcert`, `claude/tempworks-software2-improvements`. PR #1 stays open, draft and unmerged.
**Original baseline:** `63527e88f8b4b93c02cddeb78912b69be2028526`.
**Reviewed head / starting point:** `9779e196a1eb0477854b03321de15a085d8db121`. On 2026-12-06 the remote branch head was verified to be exactly this commit, with no later commits and a clean working tree.

This is a bounded completion package within Phase 7A. It is **not** a new functional phase, and it is **not** authorization to begin Phase 7B. Documents `78` and `79` remain the original proposals. Where they differ from the approved wording below, **the approved wording takes precedence**.

**Recording rule.** The Arabic text below is the product owner's approved wording, copied programmatically from the authorization message and not retyped. The English interpretation under each item is the authorization's own interpretation, also reproduced unchanged.

## 1. The seventeen approvals (verbatim)

The following seventeen decisions were explicitly approved by the product owner on December 6, 2026.

Record the Arabic approvals verbatim in the approved-decisions register and the new Phase 7A-RBAC authorization document.

Include their faithful English interpretation, authorization date and product-owner attribution.

Do not reconstruct, replace or invent Arabic approval wording.

### 1.1 D-07 / REV-078 — Safe Permission Synchronization

**Approved Arabic wording:**

اعتماد فصل التهيئة الجديدة وتسجيل تعريفات الصلاحيات عن تعديل صلاحيات الأدوار الموجودة. المعاينة دون كتابة هي الوضع الافتراضي، ولا يعاد منح صلاحية غائبة أو ملغاة ولا تحذف صلاحية مخصصة إلا بقرار صريح يحدد التغيير. جميع التغييرات المصرح بها ذرية ومدققة، مع السماح بالتعديلات الإضافية المحدودة اللازمة لحفظ سجل المنح والإلغاء واختبارها محليًا فقط.

**Implementation interpretation:**

Separate fresh initialization, permission-definition registration, read-only reconciliation and explicitly approved permission changes.

Never infer authorization to restore a permission from its absence.

Never remove customized grants automatically.

All approved changes must be transactional and auditable.

Minimal additive schema changes required to preserve grant and revocation history are authorized for isolated local implementation and testing only.

### 1.2 S-1 — Own-Account Authorization

**Approved Arabic wording:**

السماح للمستخدم المصادق عليه والمخول بإدارة ملفه الشخصي وصورته وتفضيلاته من خلال سياسة OwnAccount مستقلة، دون منح users:create أو users:update العامة، ودون تغيير الدور أو الشركة أو البريد أو مستوى المنصة، مع الحفاظ على BD-45 والتحقق من اللغة والتوقيت والتفضيلات.

**Implementation interpretation:**

Introduce a dedicated, identity-bound OwnAccount authorization policy.

Users may manage only their own approved profile fields, preferences and private profile photo.

Do not grant general user-administration permissions merely to support self-service.

Preserve BD-45 and existing account-security controls.

### 1.3 D-01 — Tenant Membership Management

**Approved Arabic wording:**

إضافة صلاحية tenants:manage-members وإخضاع إدارة العضويات للدور والصلاحية ونطاق الشركة. عمليات المنصة تتطلب المستوى والصلاحية المناسبة. منع تعديل العضوية الذاتية أو إزالة آخر مدير فعال، مع سجل تدقيق ومعاملات ذرية.

**Implementation interpretation:**

Introduce `tenants:manage-members`.

Membership administration must satisfy the applicable role, explicit effective permission, tenant scope and platform-level requirements.

Prevent self-membership modification and removal or demotion of the last active tenant administrator.

Membership changes and required audit records must commit atomically.

### 1.4 D-03 — Atomic User and Membership Creation

**Approved Arabic wording:**

إنشاء المستخدم وعضويته المصرح بها في Transaction واحدة، سواء عند الإنشاء الفردي أو الاستيراد الجماعي، مع المحافظة على نتائج الاستيراد لكل سجل ومنع إسناد مستخدم لشركة أخرى دون تصريح. لا إسناد تلقائي للحسابات التاريخية.

**Implementation interpretation:**

Create each new user and its authorized membership within one database transaction.

Apply the same rule to single-user creation and bulk import.

Preserve per-row import results.

Do not assign existing historical accounts automatically.

### 1.5 D-02 — Default-Role Compatibility

**Approved Arabic wording:**

اعتماد الاتجاه الوظيفي للفئة الأولى وتصحيحات الفئة الرابعة في الوثيقة 78، بعد فحص الأثر الكامل لكل صلاحية ومعالجة التعارض مع القرارات R-01 إلى R-11. لا منح شامل للصلاحيات الناقصة، ولا إعادة OR أو تجاوز System Admin. أي توسع إضافي خارج الوظائف المعتمدة يبقى معلقًا.

**Implementation interpretation:**

Implement the authorized functional direction of Class 1 and the applicable Class 4 route corrections from document 78.

Before granting any permission, inspect its complete impact.

Resolve conflicts with R-01 through R-11.

Do not treat approval of the functional direction as blanket authorization to grant every permission listed in document 78.

Where a broad permission would unlock additional unauthorized functionality, narrow the capability or record the exact remaining blocker.

### 1.6 R-01 — Agency Creation

**Approved Arabic wording:**

مدير الشركة المخول فقط، ضمن شركته.

**Implementation interpretation:**

Tenant-level agency creation is limited to the appropriately authorized company administrator acting within that company.

HR Manager does not receive default agency-creation authority.

Preserve separately authorized platform operations.

### 1.7 R-02 — Independent Payroll-Lock Permission

**Approved Arabic wording:**

فصل أقفال الرواتب عن صلاحيات تسجيل الحضور وإضافة attendance:lock، بمنح صريح للمستخدمين المخولين من إدارة الشركة أو HR أو Finance.

**Implementation interpretation:**

Introduce `attendance:lock` as an independent permission.

Attendance creation, modification or deletion must not imply authority to lock or unlock payroll periods.

Company administrators, HR and Finance may exercise payroll-lock authority only with the required explicit grant and applicable role and tenant conditions.

### 1.8 R-03 — HR Financial Access

**Approved Arabic wording:**

قراءة البيانات المالية المصرح بها فقط. التعديلات المالية للمستخدمين الذين يمتلكون الدور والصلاحية المالية المناسبة.

**Implementation interpretation:**

The default HR financial scope is authorized read access.

Financial mutations require an appropriate role and explicit applicable financial permission.

Financial export and bulk creation are separate capabilities and must not be implied by read access.

### 1.9 R-04 — Company Profile Permissions

**Approved Arabic wording:**

استخدام صلاحيات company-profiles مستقلة. إدارة ملفات الشركة لمديرها المخول، وقراءة HR وCompliance وFinance ضمن نطاق الشركة والصلاحية. الإعدادات العامة تبقى للمنصة فقط.

**Implementation interpretation:**

Separate company-profile permissions from global settings permissions.

Company administrators may manage authorized company profiles.

HR, Compliance and Finance may read authorized company profiles.

Global configuration remains platform-controlled under BD-48.

### 1.10 R-05 — Recycle-Bin Restore Authority

**Approved Arabic wording:**

مدير الشركة المخول صراحة بصلاحية recycle-bin:restore يستطيع استعادة السجلات ضمن شركته وفق صلاحيات السجل الأصلي. لا يشمل القرار الحذف المادي.

**Implementation interpretation:**

Tenant restoration requires the company-administrator role, explicit `recycle-bin:restore` permission and authorization over the original record.

Physical destruction is not authorized.

### 1.11 R-06 — Fleet Management

**Approved Arabic wording:**

السماح لـHR المخول بإدارة المركبات ضمن الشركة، مع اشتراط صلاحيات صريحة للعمليات الحساسة. وصول Finance إلى بيانات المركبات يتطلب منحًا صريحًا.

**Implementation interpretation:**

Authorized HR users may manage fleet records within their tenant.

Sensitive fleet operations require their explicit applicable permissions.

Finance receives no automatic fleet access; any such access requires an explicit grant.

### 1.12 R-07 — Recruiter Attendance Access

**Approved Arabic wording:**

القراءة فقط ضمن نطاقه المصرح به، دون تسجيل الحضور أو تعديله أو حذفه.

**Implementation interpretation:**

Recruiter attendance access is read-only within the authorized tenant and record scope.

No attendance creation, update, deletion, reset or payroll-lock authority follows from the Recruiter role.

### 1.13 R-08 — Work Permits and Visas

**Approved Arabic wording:**

السماح لموظف Compliance المخول بإنشاء ومتابعة معاملات تصاريح العمل والتأشيرات ضمن الشركة.

**Implementation interpretation:**

Authorized Compliance Officers may create and follow work-permit and visa cases in their tenant.

This does not grant unrestricted workflow-template administration, unrelated candidate mutations or approval bypasses.

### 1.14 R-09 — Finance Document Access

**Approved Arabic wording:**

لا وصول تلقائي لجميع وثائق الموظفين والمتقدمين. الوصول إلى الملفات المالية ضمن الصلاحيات المخصصة.

**Implementation interpretation:**

Finance does not receive blanket access to employee or applicant documents.

Financial attachments remain accessible through the applicable authorized finance operations and protected-file policy.

### 1.15 R-10 — Applicant Deletion Requests

**Approved Arabic wording:**

صلاحية مستقلة لطلب حذف المتقدم لكل من Agency Manager وAgency User المخولين، دون منح صلاحية الحذف الفعلي. الطلب يخضع للموافقة المعتمدة.

**Implementation interpretation:**

Introduce a narrowly scoped applicant deletion-request permission for authorized Agency Manager and Agency User principals.

Submitting a deletion request must not imply authority to delete the applicant or approve the request.

Preserve existing approval and audit rules.

### 1.16 R-11 — Explicit Read Only Defaults

**Approved Arabic wording:**

استبدال منح كل صلاحيات read تلقائيًا بقائمة صريحة لوحدات العمل المسموح بقراءتها، مع استبعاد المالية وسجلات التدقيق وإدارة المستخدمين والأدوار والإعدادات الحساسة من المنح الافتراضي.

**Implementation interpretation:**

Replace the dynamic grant of every `:read` permission with an explicit reviewed business-module allowlist.

Exclude finance, audit logs, user administration, role administration and sensitive settings from default grants.

New permission definitions must not automatically become Read Only grants.

### 1.17 REV-079–081 — Authorization Engine Completion

**Approved Arabic wording:**

فحص أثر المنح على مسارات Permission-only والخدمات والواجهات، والتحقق من شروط PlatformOnly مع الأدوار والصلاحيات المعلنة. توثيق membership_permission_overrides ووضع مقترح لأولوية المنح والمنع دون تفعيله أو تغيير سلوكه التاريخي قبل اعتماد سياسة منفصلة.

**Implementation interpretation:**

Review all authorization paths affected by permission grants, including permission-only endpoints, service-level checks and frontend capabilities.

Ensure PlatformOnly conditions do not silently bypass other explicitly declared requirements.

Document membership_permission_overrides and propose an effective-permission precedence policy.

Do not activate that model or change its historical behavior without separate authorization.

## 2. Binding earlier decisions

All earlier approvals remain binding. Among them:
- BD-01, BD-03, BD-05, BD-07, BD-08, BD-10;
- BD-41-A/B/C, BD-45, BD-46/47, BD-48;
- P7-FINANCE-PERMISSION and P7-FINANCE-SCOPE;
- the nine Phase 7A approvals (`77`).

No previously removed security bypass is restored.

## 3. Scope limits

- Only isolated, synthetic, local environments.
- Schema: **only** the minimal additive persistence for the D-07 grant and revocation history (1.1). Any other schema need is proposed separately.
- `membership_permission_overrides` is documented and a precedence policy is proposed (1.17), but **not activated**. No schema change is made to it.
- No tenant-specific role grants and no new delegation model.
- **Still pending:**
  - D-04 (incompatible major upgrades);
  - BD-02, BD-09, BD-44;
  - membership override precedence and activation;
  - tenant-specific role-grant architecture;
  - new authorization exceptions;
  - historical global payroll locks;
  - retention and physical destruction;
  - procurement policies;
  - workflow reopening;
  - appointment catalogue changes and agency-side appointment access;
  - bonus and payroll-exempt types;
  - all other deferred features.
- **Prohibited:**
  - merge, deploy, Phase 7B / 7C;
  - production access or inspection;
  - production migrations, backfills, permission synchronization or production grants;
  - assigning historical accounts;
  - storage or ACL changes;
  - physical destruction;
  - real e-mail;
  - real financial transactions.

## 4. Status of the seventeen decisions

The implementation status of each decision is in `86` §2. Evidence is in `evidence/phase7a-rbac/`.
