# 77 — Phase 7A Approved Business Decisions

**Phase:** 7A — Authorized Engineering Release Readiness (CONDITIONAL GO, engineering only)
**Authorized by:** the product owner
**Authorization date:** 2026-12-05
**Branch:** `claude/tempworks-software2-improvements` (PR #1: open, draft, unmerged)
**Reviewed HEAD at authorization:** `eff19b76f5dda1fd0c8c848ea4472ed3f60d5dfa`; original baseline `63527e88f8b4b93c02cddeb78912b69be2028526`

This document records the nine product-owner approvals of Section 1 of the Phase 7A authorization. For each one it gives:

- the Arabic wording, **verbatim**;
- the English implementation interpretation;
- what was implemented;
- what the approval does **not** cover.

The same entries appear in the decision register (`08-OPEN-BUSINESS-DECISIONS.md`).

No approval below is read as approving any exception or unresolved decision that it does not name. The decisions that remain pending are listed in §10.

---

## 1. P7A — Engineering Release Readiness

**Approved Arabic wording (verbatim):**

> السماح بإصلاح RR-01 وL-1 وREV-072 إلى REV-077، واستكمال الاختبارات وإزالة موانع الإصدار البرمجية، محليًا وعلى الفرع المعزول فقط.

**English interpretation.** The approval authorizes the code, tests, tooling and documentation needed for:

- RR-01;
- L-1;
- REV-072 to REV-077;
- the related incomplete acceptance criteria;
- confirmed software release blockers within that scope.

All work stays on the isolated branch and in local synthetic environments. It is not blanket authorization for unrelated schema changes, new business features or operational actions.

**Implemented.**
- RR-01: `70`.
- L-1 and L-2: `69`.
- REV-072 to REV-077: `71` and `72`.
- Tests and gates: `72`.

Nothing was deployed, run against production, or executed outside local disposable instances.

**Not covered.**
- Any production action: deployment, migration, backfill, permission synchronization, storage ACL change, e-mail, or real finance.
- Staging provisioning.

---

## 2. P7-MIG-01 — Historical Migration Chain

**Approved Arabic wording (verbatim):**

> اعتماد مسار Baseline Migration مدروس، وترحيل تعديلات المخطط التاريخية إلى مسار مضبوط، مع عدم تعديل الترحيلات المطبقة سابقًا أو حذف البيانات أو تزوير سجل الترحيلات. الاختبار محلي فقط.

**English interpretation.**
- Build a carefully designed baseline and a controlled migration process.
- Repair MIG-01, with supported fresh-installation and upgrade paths.
- Reconcile the historical migration mechanisms.
- Preserve the checksums of previously applied migrations.
- Never fabricate migration history, and never mark a migration applied without verified postconditions.
- Preserve existing data.
- Test only on isolated synthetic databases.

**Implemented** (`69`):
- original-import baseline B0, rebuilt reproducibly from `63527e8`;
- the start-up DDL moved into one guarded, idempotent release migration (`saas_p7a_1_startup_schema_consolidation`);
- an ordered release manifest with checksums (13 historical and 13 release migrations);
- the `release-migrate` tool (install / upgrade / verify / status);
- read-only start-up readiness.

No previously applied migration file was edited. The historical files' checksums are recorded and verified.

**Not covered.** Production baselining, migration-history synchronization, production migrations and backfills each need separate authorization (`74`, `75`).

---

## 3. BD-14 — Dependency Security Maintenance

**Approved Arabic wording (verbatim):**

> إعادة تدقيق التبعيات ومعالجة الثغرات باستخدام أقل تحديثات متوافقة ممكنة، والسماح بتعديل package manifests وlockfiles ضمن هذا النطاق. التحديثات الرئيسية غير المتوافقة تحتاج موافقة منفصلة.

**English interpretation.**
- Re-audit the frontend and backend dependencies.
- Apply the smallest compatible security updates.
- Manifests and lockfiles may change only within this remediation scope.
- No unrelated upgrades.
- Breaking or incompatible major upgrades need separate approval.

**Implemented** (`71` §1). Four topic commits:
- frontend same-major fixes;
- `npm audit fix` without `--force`;
- same-major overrides for request-reachable and tooling advisories;
- removal of the unused `nodemailer` dependency.

Frontend after the fixes: 0 advisories. Backend after: 28 in the full tree, 17 in the runtime tree, with high only `adm-zip` (runtime) and `tmp` (dev). Each residual is documented, and the CI gate fails on any undocumented advisory.

**Not covered.** The major upgrades that would clear the residuals (e.g. multer 2.x for the 1.4.5-lts chain, the `adm-zip` major, the Nest CLI chain) need a separate decision (`71` §1.4).

---

## 4. BD-07 — Role and Permission Semantics

**Approved Arabic wording (verbatim):**

> عند وجود شرط دور وشرط صلاحية معًا يجب تحقيق الشرطين. إلغاء الصلاحية يجب أن يكون مؤثرًا فعليًا، ولا يجوز لاسم System Admin تجاوز الصلاحيات الحساسة. توثيق أي استثناء قائم يحتاج قرارًا منفصلًا.

**English interpretation.**
- When an operation declares both a role and a permission requirement, both must be met: role AND permission.
- Revoking a permission must take effect.
- The System Admin role name must not bypass sensitive permission checks.
- Existing exceptions are inventoried and documented; none is silently approved.
- The semantics of a multi-permission declaration are not reinterpreted.

**Implemented** (`71` §2.1):
- `requirementSatisfied` (`auth/tenant-authority.ts`), used by `RolesGuard`, the document access policy, the dashboard document figures and the in-service checks;
- the System Admin name shortcut removed;
- the frontend `usePermissions` mirrors the rule;
- the route authorization inventory (`scripts/security/`);
- the `BD07-PERMISSION-REVOKE` probe converted into a behavioral test.

**Not covered — pending.**
- The default-role grant gaps the stricter rule exposes. No permission was granted automatically.
- Whether a tenant System Admin role name alone may grant memberships (#42, `71` §2.4).
- Any other authorization exception not named by this approval.

---

## 5. BD-08 — Platform Notification Recipients

**Approved Arabic wording (verbatim):**

> إشعارات المنصة العامة تُرسل للمستلمين المخولين. أما الإشعارات التي تحتوي على بيانات شركة فتتطلب عضوية وصلاحية مناسبة في الشركة أو تفويضًا صريحًا ومحددًا للوصول إلى بياناتها، دون وصول شامل تلقائي.

**English interpretation.**
- Genuine platform events go to authorized recipients.
- A notification that carries company data requires either:
  - a current membership in that company and the applicable permission there; or
  - an existing, explicitly verified authorization for that company and operation.
- Platform identity alone gives no blanket access.
- No new cross-tenant delegation model is created. Where none exists, the system fails closed.

**Implemented** (`71` §2.3; `56`):
- The document digest (scheduled, Send Me, Send All) computes recipients per company from current memberships with a digest role AND `documents:read`.
- Platform events check the event permission on the recipient's own effective permissions.
- The BD-08 observation was converted into a behavioral test.

**Not covered.** A cross-tenant delegation model; tenant-specific notification rules (still pending).

---

## 6. BD-45 — Tenantless Principals

**Approved Arabic wording (verbatim):**

> منع المستخدم غير المخول بصلاحيات المنصة من الدخول إلى وظائف الشركات دون ارتباط مصرح به. إعداد تقرير للحسابات والوكالات القديمة غير المرتبطة بشركة، دون حذفها أو ربطها تلقائيًا أو تعديل الإنتاج.

**English interpretation.**
- A non-platform principal without an authorized tenant association cannot use tenant-owned functionality.
- The system fails closed: a missing scope never means unrestricted access.
- Platform-only operations and explicitly public endpoints are preserved.
- A controlled tenant-association error is returned.
- Read-only reports list the unresolved historical accounts and agencies.

**Implemented** (`71` §2.2):
- `RolesGuard` refuses such a principal with 403 `TENANT.ASSOCIATION_REQUIRED`, localized in 6 languages, except on `@Public` and `@TenantIndependent` routes.
- `scripts/security/` provides a read-only inventory of legacy unlinked accounts and agencies: no linking, moving or deleting.

**Not covered.** Assigning tenants, creating memberships, deleting accounts, or running the report against production. Running it in production is a Phase 7B read-only task (`74`) and needs its own authorization.

---

## 7. P7-FINANCE-PERMISSION — Explicit Bulk Finance Permission

**Approved Arabic wording (verbatim):**

> اشتراط finance:bulk-create صراحةً لكل منفذ للمعاملات الجماعية، بما في ذلك مدير الشركة. لا منح تلقائي للصلاحية أو مزامنتها على الإنتاج دون موافقة.

**English interpretation.**
- Every bulk-finance operator, System Admin included, must hold the explicit effective permission `finance:bulk-create`.
- Role-name exceptions and implicit all-permission mechanisms are removed.
- The permission is never granted automatically.
- Explicit grants in synthetic fixtures are allowed for tests.
- No production permission synchronization.

**Implemented** (REV-074, `71` §3):
- preview, confirm and replay require the permission;
- `EXPLICIT_ONLY_PERMISSIONS`: the seed and the permission sync neither grant nor remove it;
- the fixtures grant it explicitly and temporarily: security tests, and Phase 6 browser checks P6BR-10..13, which keep the P6BR-14 negative control.

**Not covered.** Granting the permission to any real role, and synchronizing it in production.

---

## 8. P7-FINANCE-SCOPE — Final Supported Financial Scope

**Approved Arabic wording (verbatim):**

> اعتماد المعاملات الجماعية للأنواع التي يدعمها النموذج المالي الحالي، واعتبار جميع معاملات الموظفين الحالية مؤثرة على الرواتب. تأجيل المكافآت المستحقة للموظف وأي أنواع معفاة من الأقفال إلى تطوير مستقل.

**English interpretation.**
- TW-026 is limited to the transaction types the existing financial model represents correctly.
- Every existing employee financial transaction affects payroll and respects the employee-specific and tenant-wide payroll locks.
- Bonuses owed to employees are not represented as recoverable debt.
- Bonus semantics, payroll-exempt types and a new accounting model are deferred.

**Implemented** (REV-072, REV-073, B8; `64`, `71` §3):
- payroll locks are checked on every employee financial write, for both the old and the new month;
- deductions are atomic;
- the bulk dialog states the scope in all six languages;
- the limitation is recorded in `73` (TW-026).

**Not covered.** Bonuses, payroll-exempt types, a new accounting model, CSV bulk finance.

---

## 9. P7-QUALITY-GATE — Final Engineering Quality

**Approved Arabic wording (verbatim):**

> معالجة الفحوص الثابتة الثمانية وأخطاء TypeScript المتبقية وتصحيح الاختبارات الناقصة، وتأسيس بوابة CI قابلة لإعادة التنفيذ دون إخفاء الأخطاء أو إضعاف التحقق.

**English interpretation.**
- Resolve the inherited static-check failures and the TypeScript errors.
- Complete the missing functional and security evidence.
- Establish a reproducible CI gate.
- Do not weaken tests, suppress real errors, or report skipped checks as passing.

**Implemented** (`72`):
- E1: 26/26 static check scripts.
- E2: full frontend type check, 155 errors → 0 with no suppressions.
- E3: 47 mutation bodies validated and reviewed.
- E4: the runner refuses incomplete executions.
- E5: negative controls run on disposable copies; NC-07 has its own database invariant.
- E6: `release-gate.sh` plus the GitHub Actions workflow.
- E7: the final regression.

**Not covered.** A green CI run in GitHub Actions. Whether it ran is reported in `72` §8 strictly from Check Run evidence.

---

## 10. Decisions that remain PENDING (not approved by Phase 7A)

| Decision | Subject | Where recorded |
|---|---|---|
| BD-02 | production configuration values confirmed by operations (`NODE_ENV`, tenant flags, JWT / digest / finance-preview secrets present, storage driver, `trust proxy`) | `08`; Phase 7B (`74`) |
| BD-09 | the document tenant backfill (dry-run report first; operations runs it) — the suite keeps its OBSERVED probes, not forced to zero | `08`, `72` |
| BD-44 | production rate limiting: trusted proxy chain, shared throttler store, per-endpoint limits | `08`; Phase 7B/7C (`74`, `75`) |
| Global payroll locks | locks spanning all tenants | `08`, `64` |
| Retention / destruction | document and note retention and physical destruction | `08` |
| Holiday scheduling | holiday calendar for notification deferral | `08`, `56` |
| Tenant notification rules | tenant-specific recipient / event rules | `08`, `56` |
| Recurring reminders | repeated note reminders | `08`, `63` |
| Calendar | calendar view / integration | `08`, `63` |
| CSV bulk finance | importing bulk transactions from CSV | `08`, `64` |
| Bonus / payroll-exempt types | deferred by P7-FINANCE-SCOPE | `08`, `64`, `73` |
| Appointment catalog and agency access | catalogue and partner-agency visibility | `08`, `63` |
| Procurement | TW-005 procurement workflow decisions | `08`, `50` |
| Workflow reopen | reopening completed workflows | `08`, `50` |
| #42 (D-01) | whether a tenant System Admin role name alone may grant memberships; proposal: an explicit `tenants:manage-members` permission | `71` §2.4, `78` §5, `08` |
| Default-role grant gaps (D-02) | permissions the stricter BD-07 rule withholds from default roles; proposed final matrix and classification | `71` §2.1, `78`, `08` |
| Other authorization exceptions | anything BD-07 does not name | `71`, `08` |
| Residual dependency majors | the major upgrades that would clear the BD-14 residuals | `71` §1.4 |
| S-1 | own-account self-service policy instead of `users:*` grants | `78` §4, `08` |
| D-03 | memberships for bulk-imported users (no backfill of historical accounts) | `78` §6, `08` |
| D-07 (REV-078) | permission-synchronization design; until approved, no `db:sync-permissions` or `prisma db seed` against an existing installation | `79`, `08` |
| R-01 – R-11 | business decisions of the D-02 classification | `78` §3.5, `08` |

None of these was converted into an approval to obtain a green result.
