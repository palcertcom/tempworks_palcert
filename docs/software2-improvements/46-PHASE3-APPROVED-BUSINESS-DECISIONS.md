# 46 — Phase 3 Approved Business Decisions

**Authorization date:** 2026-12-05
**Approved by:** the product owner, in the Phase 3 authorization ("TempWorks — Phase 3: Authorized Document Management, Functional Completion and Payroll Security"; independent review decision CONDITIONAL GO).
**Reviewed HEAD at authorization:** `fe23b08f056cfd3092abdfc39c60108cf8059a57`.
**Scope of approval:** development on `claude/tempworks-software2-improvements` only. No merge, deployment, production migration, production backfill or other production operation is authorized.

The five decisions below are recorded with the wording of the authorization. Section 6 lists how each was implemented and where it is tested. Section 7 lists what stays pending. The register entries in `08-OPEN-BUSINESS-DECISIONS.md` point here.

---

## 1. Decision 1.1 — Dashboard: authorized document counter aggregation (approved)

> The product owner approves displaying document counters aggregated across all tenants that the user is authorized to access.

Requirements, as approved:

- All Tenants means all tenants authorized for the relevant document-read operation, under BD-05.
- Tenant permissions must be evaluated independently.
- A role in one tenant must not grant document access in another.
- Every counter must clearly identify its tenant scope.
- Counters calculated from different tenant scopes must not be presented as if they represent the same data population.
- An explicit tenant selection must narrow the authorized scope.
- Clicking a document counter must open the corresponding list using exactly the same scope and filtering rules.

Limits: the approval concerns document counters only. It does **not** authorize unrestricted aggregation of employee, applicant, financial, workflow, attendance or audit-log data.

## 2. Decision 1.2 — BD-21: contract and termination documents (approved)

> The original employment-contract document and the termination document must remain independent document records.

Requirements, as approved:

- Uploading a termination document must not overwrite the original contract document.
- Both documents must remain accessible from the relevant contract history.
- Both must appear in authorized Documents & Compliance views.
- Both must follow the existing document verification and approval policy.
- Existing file contents, document identifiers and historical verification records must be preserved.
- Confidential files must remain private.
- Document links must respect tenant, owner and action permissions.

Limits: no new document approval policy, and no schema change outside the SEC-35 migration. Consequence: the contract-history **reference** to the termination document needs an additive column and is blocked pending schema approval (see §6.2 and `42` §3.1).

## 3. Decision 1.3 — BD-23: archived document management (approved)

> Authorized users must be able to view and restore archived documents.

Requirements, as approved:

- Consistent archive management across employees, applicants, candidates and Documents & Compliance.
- Clear active and archived document views.
- Authorization checks for archive and restoration.
- Audit records for relevant operations.
- Archived documents remain excluded from active expiry counters.
- Archived confidential files remain private.

Limits:

- No physical destruction of documents or storage objects before a retention policy is approved.
- No automatic purging of archived or soft-deleted documents.
- Existing historical records are preserved.
- Retention periods, legal holds and permanent destruction policies remain pending.

## 4. Decision 1.4 — BD-28: employee job categories (approved)

> The Employees page must support filtering by job category.

Requirements, as approved:

- Reuse the existing job-category and JobType architecture.
- Add a No Category option.
- Apply the filter server-side before pagination.
- Ensure employee list totals and KPIs respect the selected category.
- Preserve the category when an applicant or candidate is converted into an employee.
- Preserve existing category values.
- Do not execute a historical category backfill without separate approval.

Limits: it does not change global configuration authority, introduce tenant-specific category models, or resolve BD-48.

## 5. Decision 1.5 — BD-41-A: tenant-isolated payroll locks (approved, partial approval of BD-41)

> The product owner approves the payroll-lock isolation portion of BD-41.

Requirements, as approved:

- Payroll locks belonging to one tenant must be independent of every other tenant.
- Support multiple employee-specific locks within the same tenant and calendar month.
- A tenant must never lock, unlock, inspect or affect another tenant's payroll periods without explicitly authorized platform authority.
- Prepare the minimal required database schema and index correction.
- Test the migration locally using isolated synthetic databases.

> **A narrowly scoped Prisma schema change and migration are explicitly authorized for SEC-35 only.**
> No other database migration is authorized.

**BD-41-A is a partial approval. BD-41 as a whole is not approved.** These parts stay pending:

- whether financial transactions must respect attendance payroll locks;
- whether finance needs a separate lock model;
- the business semantics of historical global payroll locks;
- historical NULL-tenant lock attribution and production data remediation;
- every other part of BD-41, including how a tenant-wide lock record is enforced. Phase 3 keeps today's behaviour: the record exists but does not block individual entries.

The migration was validated on disposable local databases only. **A locally successful SEC-35 migration is not authorization to run it against production.** See `44` and `47`.

---

## 6. Implementation and evidence

| Decision | Implemented as | Tests | Status |
|---|---|---|---|
| 1.1 | `GET /documents/counters`: per-tenant document-read authority; modes active / selected / all; each response names its scope. Dashboard cards show the scope label and link to the list with the same parameters (TW-007). | HTTP `30-phase3-dashboard-counters` (7). Browser `BR3-DASH-AGG`, `BR3-DASH-SELECTED`. | Implemented and verified |
| 1.2 | `POST /employees/:id/contracts/:contractId/end`: the termination file becomes a separate EMPLOYEE document (existing upload path, verification policy and private storage). The contract's `documentId` is never touched. The termination type is chosen explicitly or resolved by name; contract and inactive types are refused (TW-006). | HTTP `32-phase3-contract-termination` (6 PASS + probe `P3-TERM-LINK-SCHEMA` OBSERVED `blocked-pending-schema`). Browser `BR3-TERM-DIALOG`. | Independence implemented. The contract-history link is **BLOCKED** pending schema approval (§6.2) |
| 1.3 | Active / Archived / All views on the applicant and candidate profiles and in the Employee Document Explorer (D&C and the employee profile already had them). Archive and restore audited in the same transaction. A restore that would create two active documents in one renewal chain is refused (409 `DOCUMENT.RESTORE_SUPERSEDED`). No purge path exists (TW-008). | HTTP `33-phase3-archive-lifecycle` (9). Browser `BR3-ARCH-APPLICANT`, `-CANDIDATE`, `-ARCHIVE-ACTION`, `-EXPLORER`, `-READONLY`. | Implemented and verified |
| 1.4 | `jobTypeId=<id>|NONE` on `GET /employees`, `/employees/kpis` and `/employees/export/xlsx`, inside the shared list predicate (server-side, before pagination). Unknown, malformed or deleted categories → 400 `EMPLOYEE.JOB_CATEGORY_INVALID`. Writes are validated and `null` clears. The category is copied on conversion; no backfill (TW-013). | HTTP `34-phase3-employee-job-category` (6). Browser `BR3-JOBCAT`, `BR3-JOBCAT-RTL`. | Implemented and verified |
| 1.5 | Caller-aware lock authorization, attribution policy, fail-closed lock checks, advisory-lock serialisation, migration `saas_sec35_attendance_lock_isolation` (SEC-35). | HTTP `29-phase3-payroll-locks` (18), self-test, legacy harness phase249 (13/13), migration validation (62/62). | Implemented and locally verified. Production migration **not** authorized |

### 6.1 Decision 1.1 — scope labels

The dashboard opens on the active tenant ("Active tenant: …"). "All authorized tenants" lists the tenants whose figures are included. A tenant without document-read authority contributes nothing. `reports:read` alone no longer yields document figures.

### 6.2 Decision 1.2 — proposed schema (not applied)

To show the termination document in the contract history from the contract record itself, an additive change would be needed:

```sql
-- PROPOSAL ONLY — not authorized, not in any migration.
ALTER TABLE "employment_contracts" ADD COLUMN "terminationDocumentId" TEXT NULL;
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_terminationDocumentId_fkey"
  FOREIGN KEY ("terminationDocumentId") REFERENCES "documents"("id") ON DELETE SET NULL;
CREATE INDEX "employment_contracts_terminationDocumentId_idx" ON "employment_contracts"("terminationDocumentId");
```

Until it is approved:

- The end-contract response returns `terminationLink: "PENDING_SCHEMA_APPROVAL"`.
- The audit entry `EMPLOYMENT_CONTRACT_ENDED` records both document ids.
- The termination document is reachable from the profile's Documents tab and from D&C.

### 6.3 Decision 1.3 — hard-delete review

No code path deletes document storage objects:

- `hardDeleteDocument` removes only already soft-deleted rows and nulls `renewedFromId` references. It does not touch storage.
- A document type cannot be hard-deleted while non-deleted documents of that type exist; archived documents count.
- The pre-existing platform hard delete of an employee or applicant removes their document rows. It does not delete files, and Phase 3 does not change it.

The test `P3-ARCHIVE-NO-DESTROY-01` checks that archive and restore keep the file and the row.

---

## 7. Pending: not approved by this authorization

These stay pending and must not be treated as approved:

- **Release gates:**
  - BD-02 (production configuration)
  - BD-07 (general permission semantics)
  - BD-09 (historical data remediation)
  - BD-14 (dependency maintenance)
  - BD-44 (distributed authentication throttling)
  - BD-45 (legacy tenantless users)
  - BD-48 (global configuration authority)
- **Production work:**
  - SEC-16 historical private-storage migration
  - real isolated provider-bucket verification
  - the SEC-35 operational migration and its production verification
  - final operational validation
- **Functional decisions:**
  - BD-06, BD-08 (platform notification recipients)
  - BD-20 (required documents)
  - BD-30 to BD-33 (TW-018 note migration under BD-33)
  - BD-34, BD-35
  - BD-36 to BD-38 (digest weekend deferral, configurable intervals, muting)
  - BD-39, BD-40
  - the rest of BD-41
  - BD-42
  - every other decision not listed in `41` or above
- Retention periods, legal holds and permanent destruction of documents.
- The SEC-35 schema is the only schema change. The TW-006 column in §6.2 is a proposal awaiting authorization.

Zero XFAIL is not sufficient evidence of production readiness.
