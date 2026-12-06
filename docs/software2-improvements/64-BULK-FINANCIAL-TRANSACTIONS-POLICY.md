# 64 — Bulk Financial Transactions Policy (Phase 6, Package E)

TW-026 lets an authorized operator apply **one existing transaction type, one effective date, one amount and one currency** to an explicit selection of employees of the selected tenant, after a server-calculated preview, in **one** database transaction. It implements BD-39, BD-40, BD-41-C and BD-42 (verbatim approvals in `66`). Package E also corrects the input validation of `POST /attendance/bulk` (BD-42).

Nothing here is a new accounting engine. Every row of a batch is an ordinary `FinancialRecord` with the same columns, balance semantics and per-record audit action as a record created one at a time.

All evidence is local and synthetic (`61`). No production data, migration, permission synchronization or financial transaction was touched.

## 1. Existing finance architecture (E1)

| Aspect | What exists (unchanged) | How the bulk operation uses it |
|---|---|---|
| Record | `financial_records`: `entityType` (`EMPLOYEE` / `APPLICANT` / `AGENCY`), `entityId`, `applicantId` (stable person id), `transactionDate`, `transactionType` (text), `currency` (text), `companyDisbursedAmount` and `employeeOrAgencyPaidAmount` (`DECIMAL(10,2)`), `status` (`PENDING` / `PARTIAL` / `DEDUCTED`), deductions | One `EMPLOYEE` record per employee: `companyDisbursedAmount` = the amount, `employeeOrAgencyPaidAmount` = 0, `status` = `PENDING`, `stageAtCreation` = `EMPLOYEE`, `applicantId` from the conversion origin (as an individual create) |
| Balance | Balance = Σ `companyDisbursedAmount` − Σ deductions; recovered through payroll deductions (`payrollReference`) | Unchanged; a bulk record enters the balance exactly as an individual one |
| Transaction types | `finance_transaction_types` (Settings → Finance → Transaction Types), or the built-in `TRANSACTION_TYPES` while none is configured (`Cash Advance`, `Visa Fee`, `Work Permit Fee`, `Accommodation Cost`, `Translation Fees`, `Other Official Documents Fees`, `Insurance Fees`, `Medical Report Fees`, `Transport Cost`, `Fine/Penalty`, `Equipment`, `Other`) | Only an **active** configured type (or a built-in type while none is configured), the same list as `GET /finance/constants` |
| Currency | Per-record currency, `COMMON_CURRENCIES` (`EUR`, `GBP`, `USD`, `PLN`, `CZK`, `HUF`, `RON`, `BGN`, `HRK`); no conversion | One currency per batch from the same list; no conversion is performed or implied |
| Money | `Prisma.Decimal` / PostgreSQL `DECIMAL` | Amount is a decimal **string** (`^\d{1,8}(\.\d{1,2})?$`, > 0). A JSON number is refused (never implicitly converted). Totals are `Decimal` multiplications on the server; the client does no arithmetic |
| Effective date | `transactionDate` stored as UTC midnight of the entered calendar date | Same; the **financial month** for payroll locks is the month of `transactionDate` |
| Permissions | Existing finance permissions and roles (`FINANCE_READ_ROLES`, `FINANCE_WRITE_ROLES`) | New independent `finance:bulk-create` (§3) |
| Notifications | Individual paths keep their existing notifications | None per record in a batch (BD-42, §9) |

### Payroll impact — the ambiguity and how it is resolved

The finance model has **no per-type payroll classification**. It defines payroll impact uniformly: every employee record enters the balance that payroll deductions recover. The implementation therefore treats **every `EMPLOYEE` financial record as payroll-affecting, whatever its type** — the conservative reading, which refuses rather than bypasses. Exempting any type would be a new classification; that remains a pending business decision (§12). Records of applicants (no payroll) and agencies are not subject to payroll locks.

### Bonuses

BD-39 names bonuses, deductions and advances "using the existing transaction types". The existing model has advances (`Cash Advance`) and amounts the employee owes (`Fine/Penalty` and the fee types). It has **no bonus type, and no record semantics for a payment owed TO the employee**: `companyDisbursedAmount` is always an amount the company recovers. A bonus can therefore not be represented without a new category or new balance semantics, which §8 forbids. It is reported as a pending decision (§12); no bonus type was added.

## 2. Endpoints

| Endpoint | Authority | Purpose |
|---|---|---|
| `POST /finance/bulk/preview` | `finance:bulk-create` (effective permission in the selected tenant) | Server preview; writes nothing |
| `POST /finance/bulk` | `finance:bulk-create` | Confirm: revalidate and commit atomically, once per idempotency key |
| `GET /finance/bulk/:batchId` | Finance read roles + `finance:read` | Batch summary of the caller's selected tenant (404 otherwise) |

The routes have no `@Roles`: a role name alone never grants bulk authority. A mutation carrying `?tenantScope=all` or a foreign `?tenantId` is refused by the guard (aggregate read views never become a mutation scope).

## 3. Independent permission (E2)

- `finance:bulk-create` is registered in `prisma/seed.ts` and `prisma/sync-permissions.ts` (the existing seed and synchronization architecture). It is **not added to any role set**. A tenant System Admin holds it as every permission (BD-01: tenant administrator of the selected tenant); every other role needs an explicit grant.
- Agency-side roles (`Agency User`, `Agency Manager`) are refused (`FINANCE.BULK_NOT_PERMITTED`); finance is internal.
- The permission is resolved live (`resolveEffectivePermissions`) at preview, at confirmation, and again **inside** the batch transaction after `revalidateActorInTx` (active user, membership, tenant).
- `finance:create` is not bulk authority (`P6-BULK-PERMISSION-01`: an HR Manager who still creates individual records gets 403 on preview and confirm. A Finance user explicitly granted the permission previews; once the grant is removed, both preview and the confirmation of the earlier preview get 403 at once, nothing is written, and individual `finance:create` keeps working. After the permission is granted again, the same user confirms.
- No synchronization was run against any shared or production database.

## 4. Selection (E3)

- The Employees list offers **Bulk financial transaction** only to holders of `finance:bulk-create`. It submits only rows that are **explicitly selected and visible**, and shows that count on the button. There is no hidden "select all": the header checkbox selects the visible rows only, as before.
- The button is disabled while the list shows an aggregate multi-tenant view; it works only on the session's own tenant.
- The server validates the ids: empty → `FINANCE.BULK_EMPTY`; more than 200 → `FINANCE.BULK_TOO_LARGE`; an empty id → `FINANCE.BULK_EMPLOYEE_INVALID`; duplicates → `FINANCE.BULK_DUPLICATE_EMPLOYEES`; a body `tenantId` is never authority: it first passes the BD-05 selection check used by every finance route (`assertRequestedTenantExists`: a tenant the caller may not select, or an unknown one, → `403 TENANT.SELECTION_NOT_AUTHORIZED` for a tenant user; an unknown tenant → `TENANT.NOT_FOUND` for a platform operator), and any tenant other than the session tenant is then refused with `FINANCE.BULK_TENANT_MISMATCH` (a platform operator naming another tenant); no session tenant → `FINANCE.BULK_TENANT_REQUIRED`.
- Unknown, deleted, foreign-tenant or conflicting employees, and applicant ids, give **one non-revealing 404** (`FINANCE.BULK_EMPLOYEES_NOT_FOUND`). A mixed selection is refused as a whole. Ownership is authoritative: `employees.tenantId`, else the agency's tenant; a stamp and agency tenant that disagree are a conflict.

## 5. Preview (E4)

The preview returns: target tenant (id, name); type; effective date; amount per employee (canonical, 2 decimals); currency; description; each selected employee (name, status, eligible, lock); employee count; eligible count; **total = amount × employee count** (`Decimal`); lock issues (`FINANCE.PERIOD_LOCKED` with scope, year, month, employees); `canConfirm` (no lock issue); a `previewToken`; the maximum batch size.

- Client-supplied totals are never read.
- The batch is all-or-nothing: if any selected employee is locked, `canConfirm` is false and the UI tells the operator to remove the affected employees or have the period unlocked.
- The preview authorizes nothing. It returns a token that the confirmation must present (§6).

## 6. Confirmation and stale-preview protection (E5)

`previewToken` = SHA-256 of the **request hash** (actor, tenant, sorted employee ids, type, date, amount, currency, description) and the **material facts**: the tenant, whether the type is active, every employee's owner, deletion, conflict and status, and the lock findings.

At confirmation, inside the transaction, the server recomputes the facts **after** taking the payroll-lock keys and the employee rows `FOR SHARE`. If the token differs, nothing is written and the answer is `409 FINANCE.BULK_PREVIEW_STALE`. The UI then requires a refreshed preview.

- Changing the amount, tenant, type, date, currency or employee set while reusing a token is stale (`P6-BULK-STALE-01`, including a forged token).
- A deleted employee is stale; so is a newly locked month.

## 7. Atomic batch (E6) and idempotency (E7)

One interactive PostgreSQL transaction (timeout 60 s, never split):

1. `revalidateActorInTx`, then the bulk permission.
2. Payroll-lock keys (§8).
3. Facts, token check, owners, type, locks.
4. `financial_batches` row: the batch identity **and** the durable idempotency state. It is UNIQUE on (`actorId`, `idempotencyKey`) and carries the `requestHash`.
5. Records (`createMany`, `batchId` set).
6. One `FINANCIAL_RECORD_CREATED` audit row per record (the same action as an individual create, with `batchId`).
7. One `FINANCIAL_BATCH_COMMITTED` aggregate audit row.

Any failure rolls everything back: no batch row, no records, no audit. A rolled-back batch leaves no idempotency row, so the same key can be retried.

| Situation | Result |
|---|---|
| Same key, same request, already committed | The committed batch summary with `replayed: true`; nothing new |
| Same key, different request | `409 FINANCE.IDEMPOTENCY_KEY_REUSED` |
| Concurrent identical submissions | The UNIQUE index serializes them: one commits, the others replay it (`P6-BULK-IDEMPOTENCY-CONCURRENT-01`: 6 parallel → 1 batch, exactly one `replayed: false`) |
| Failure mid-batch (a record insert fails) | Complete rollback; retry with the same key succeeds (`P6-BULK-ROLLBACK-01`) |
| Aggregate audit fails | Complete rollback (`P6-BULK-AUDIT-FAIL-01`) |

The key is client-generated per previewed request (`crypto.randomUUID`). Duplicate prevention does **not** rely on disabling the button.

### Schema (P6-SCHEMA, `65` §6)

Migration `saas_twp6_5_financial_batches`:

- Table `financial_batches`, with:
  - CHECK `financial_batches_chk`: key length 8–100; hash is 64 hex characters; type length 1–200; `^[A-Z]{3}$` currency; amount > 0; count ≥ 1; **total = amount × count**; description ≤ 500 characters;
  - foreign keys (RESTRICT) to `tenants` and `users`;
  - UNIQUE `financial_batches_idempotency_key`;
  - index (`tenantId`, `createdAt`).
- Nullable `financial_records.batchId` (FK RESTRICT, indexed).
- The down migration refuses while any batch or batch-linked record exists, and requires an explicit recovery confirmation.

## 8. Payroll locks — BD-41-C (E8)

The SEC-35 / BD-41-B mechanism is reused unchanged: the same lock rows (`attendance_locked_periods`) and the same advisory keys (`tw:attendance-tenant-lock:<tenant>:<yyyy-mm>` and `tw:attendance-lock:<employee>:<yyyy-mm>`). No separate financial lock system exists.

| Rule | Implementation (`backend/src/finance/finance-payroll-lock.ts`) |
|---|---|
| Employee-specific lock of the financial month | An `EMPLOYEE` lock row of the employee (whatever its tenant stamp, BD-41-A) refuses |
| Tenant-wide lock of the employee's company | A tenant-wide row (`employeeId` NULL) of the employee's **authoritative** tenant refuses; another tenant's lock has no effect (`P6-BULK-LOCK-TENANT-01`) |
| Historical global locks | `LEGACY_GLOBAL` rows are **not** reinterpreted (BD-41 remainder pending) |
| Lock order (deadlock freedom) | Tenant-month keys SHARED (months ascending), then employee-month keys SHARED (employees ascending, months ascending) — identical to attendance writes. Lock and unlock take one EXCLUSIVE key, so a financial write and a concurrent lock change on the same month are strictly serialized (`P6-BULK-LOCK-CONCURRENT-01`) |
| Read after keys | The lock rows are read after the keys are held; a lookup failure refuses the write (`503 FINANCE.LOCK_STATE_UNAVAILABLE`, fail closed) |
| Error | `400 FINANCE.PERIOD_LOCKED` with `{year, month, scope}`; nothing is written |

**Individual paths are covered as well** (`finance.service.ts`, `payrollGuarded`). For an `EMPLOYEE` record, each change takes the keys and checks the locks of the month(s) concerned, in the same transaction as the write:

| Path | Month(s) checked |
|---|---|
| create | `transactionDate` |
| update | old and new `transactionDate` |
| delete (soft) | `transactionDate` |
| status change with a deduction | old and new `deductionDate` |
| add deduction | `deductionDate` |
| remove deduction | `deductionDate` |

An employee whose stamp and agency tenant disagree is refused (`409 FINANCE.EMPLOYEE_TENANT_CONFLICT`). `P6-FIN-LOCK-INDIVIDUAL-01` demonstrates each path. No new reversal or cancellation semantics were introduced.

## 9. Audit (E9) and notifications (E10)

The aggregate audit row (`FINANCIAL_BATCH_COMMITTED`, stamped with the batch tenant) carries:

- batch id, actor and authoritative tenant;
- type, effective date, currency and amount per employee;
- the employee ids, the employee count and the total;
- the record ids;
- `committedAt`, and outcome `COMMITTED`.

Each record has its own `FINANCIAL_RECORD_CREATED` row with the `batchId`. `GET /finance/:id` and `GET /finance/:id/history` trace a record to its batch, and `GET /finance/bulk/:id` lists the batch (`P6-BULK-COMMIT-01`).

Audit rows are tenant-stamped and are never visible in another tenant's audit log. A failed batch leaves no success audit. Refused operations are recorded only through the existing safe diagnostics (HTTP error envelope and server log); no audit row claims a financial operation that did not happen.

No notification is created per record in a bulk operation (`P6-BULK-COMMIT-01` asserts zero new notifications). Individual operations keep their existing notification semantics. The operator sees the result in the dialog (batch id, total, number of records).

## 10. Resource bound (E11)

- **Maximum: 200 employees per batch.** The transaction then takes about 400 advisory keys, one owner read, one lock read and three set-based inserts.
- The request shape is bounded at 1,000 ids (body size). Above 200 the service refuses with `FINANCE.BULK_TOO_LARGE` before reading any employee, lock or financial row (only a body `tenantId`, when present, is first checked by the BD-05 selection helper, which may read the tenant row).
- A batch is never split into independently committed sub-batches.

## 11. `POST /attendance/bulk` (BD-42, E12)

The endpoint accepted an unvalidated body. `BulkUpsertAttendanceDto.records` is now: `@IsArray() @ArrayNotEmpty() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => UpsertAttendanceDto)`. Every row is validated with the same DTO as a single upsert.

Attendance semantics are unchanged: tenant authorization, employee ownership, date validation, payroll-lock enforcement (SEC-35 / BD-41-B) and the existing bulk behaviour.

The former decision probe `BD42-ATT-BULK-UPSERT` (OBSERVED) is replaced by three behavioural tests in `08-coverage-gaps`:

| Test | Shows |
|---|---|
| `ATT-BULK-UPSERT-SAME-01` | Rows of one tenant are written (SICK keeps 0 hours) |
| `ATT-BULK-UPSERT-CROSS-01` | A mixed-tenant request is refused; nothing is written |
| `ATT-BULK-UPSERT-VALIDATION-01` | 8 invalid shapes → 400; nothing is written |

## 12. Pending decisions (not implemented)

| Matter | Why it is pending |
|---|---|
| Bonus transactions | No existing type or record semantics for an amount owed to the employee (§1) |
| Payroll-exempt transaction types | The model has no per-type classification; every employee record is treated as payroll-affecting |
| Per-employee amounts, CSV import | Out of scope (BD-40) |
| Historical global locks | BD-41 remainder |
| Aggregate notification to an operator or finance group | No approved recipient policy (E10) |
| Default grant of `finance:bulk-create` to a role | Not approved; holders must be granted explicitly |

## 13. Frontend

- `src/app/components/finance/BulkFinancialDialog.tsx`: form → server preview → confirm → result.
- `EmployeesList.tsx`: button and selection.
- `PermissionsMatrix.tsx`: the new action, `bulk-create`.
- `api.ts`: `bulkPreview`, `bulkConfirm`, `getBulk`.
- The `FINANCE.*` error codes and the dialog strings are translated in all six languages.
- Amounts are displayed left-to-right inside RTL layouts. The client does no arithmetic.

## 14. Known limitations (recorded, not fixed in Phase 6)

- **Individual finance writes and actor revalidation.** The bulk batch re-validates the actor (active user, membership, tenant, `finance:bulk-create`) inside its transaction (`revalidateActorInTx`). The individual finance paths (create, update, delete, deductions) take the same payroll-lock advisory keys and re-check the locks inside their transaction (BD-41-C, §8), but they do **not** re-validate the caller's account and authority inside the transaction; they rely on the request-time guard. A permission or membership revoked in the instant between the guard and the commit is therefore not re-checked on those paths. This is the pre-existing behaviour of the individual paths; it is listed for Phase 7 review (`67`).
- Bonus transactions remain a pending decision (§1, §12).

## 15. Phase 7A changes (approvals 1.1, 1.7 P7-FINANCE-PERMISSION, 1.8 P7-FINANCE-SCOPE; `77`, `71` §3)

Where this section differs from earlier sections, this section applies.

| Topic | Rule after Phase 7A |
|---|---|
| Permission (REV-074, 1.7) | Preview, confirmation and replay require **`finance:bulk-create` explicitly from every actor, the company System Admin included**. The role name grants nothing. The seed and the permission sync (`prisma/sync-permissions.ts`, `EXPLICIT_ONLY_PERMISSIONS`) neither grant nor remove it: only an explicit grant (Roles UI) gives it. Production grants need their own approval and are not made by any tool |
| Scope (1.8) | Bulk transactions for the transaction types the current financial model supports. **Every current employee transaction is payroll-affecting** and is checked against the payroll locks. Bonuses owed to the employee and any lock-exempt types are **not** supported: they are deferred to separate development. The dialog says so in all six languages |
| Preview token (REV-075) | `p2.<exp>.<factsHash>.<HMAC>`, signed with `FINANCE_PREVIEW_SECRET` (required in production, distinct from the JWT secrets), bound to actor, tenant, session, membership, request hash and facts hash. A different request → 409 `FINANCE.BULK_PREVIEW_INVALID`; changed facts (employees, lifecycle, locks, type, currency) → `FINANCE.BULK_PREVIEW_STALE`; a non-p2 token → 400; replay only by the same actor |
| Actor revalidation (REV-077) | Membership, role and permission of the confirming actor are re-read on the transaction's own connection before any write; a change since the preview → `AUTH.CAPABILITY_REVOKED`, nothing written |
| Individual financial writes (REV-072) | One transaction and one lock order for create, update, status change, deletion, deductions and recycle-bin restore: record row `FOR UPDATE` → employee row `FOR SHARE` → tenant-month then employee-month advisory keys → data rows. The payroll locks of the **old and the new** month are checked; a missing or invalid date is refused (`FINANCE.DATE_REQUIRED` / `FINANCE.INVALID_DATE`), never read as "no lock" |
| Deductions (REV-073) | Row lock, exact `numeric(10,2)` arithmetic (no floating point; more than two decimals refused); the audit entry in the same transaction; the notification after commit |
| Disabled types | A disabled configured transaction type is refused and never returns through the built-in default list (`P7A-REV075-DISABLED-TYPE-01`) |

**Tests.** `60-phase7a-authz-finance` (`P7A-REV072..077-*`, `P7A-REV074-SYSADMIN-BULK-01`); browser P6BR-10..14, P6BR-17 (explicit temporary grant), P7ABR-04, P7ABR-05.

**Still pending (not approved):** bonus and payroll-exempt types (deferred by 1.8); CSV bulk import; historical global payroll locks (BD-41 remainder); an aggregate batch notification; the production migration `saas_twp6_5_financial_batches` and the production grants of `finance:bulk-create`.

## 16. Phase 7A-RBAC (2026-12-06 authorization; `80`, `81`, `82`)

Where this section differs from §15 or earlier sections, this section applies.

| Topic | Rule after Phase 7A-RBAC |
|---|---|
| `finance:bulk-create` (explicit-only) | Unchanged meaning: required from every actor of preview, confirmation and replay. It is now listed as **explicit-only** in the machine-readable catalog (`prisma/permissions/permission-catalog.json`); `validateCatalog` refuses a role default that contains it, P1 fresh install grants it to nobody, P2 registration grants it to nobody. `db:sync-permissions` is the read-only P4 report (§15's reference to its `EXPLICIT_ONLY_PERMISSIONS` list is superseded). A grant is made only through the Roles UI (audited, with a D-07 history row) or an approved change set |
| HR Manager (R-03) | HR receives **`finance:read` only**: no create, update, delete, export, status change or bulk. Finance and System Admin keep their pre-RBAC finance grants (`81` §2) |
| Payroll locks (R-02) | Locking and unlocking a payroll period require the explicit-only **`attendance:lock`** (with a lock role: System Admin, Finance, HR Manager), re-checked inside the lock transaction; `attendance:create` / `attendance:delete` no longer suffice. Nobody holds it by default |
| Restore of a financial record (R-05) | `POST /recycle-bin/FINANCIAL_RECORD/:id/restore` needs System Admin + `recycle-bin:restore`, **and** the original record's permission `finance:delete` (`RECYCLE_BIN.ORIGINAL_RECORD_FORBIDDEN` otherwise); the payroll-lock guard of REV-072 still applies |
| Finance and documents (R-09) | Finance holds no `documents:*` and no `compliance:read`. Financial attachments stay on `finance:read` routes; report sources joining documents/compliance/agencies need those permissions too |
| Existing installations | `attendance:lock` is a new definition: after the upgrade nobody can lock or unlock a payroll period until an approved change set grants it (fails closed). The same holds for any role that should run bulk finance. Both lists are Phase 7B items (`74` items 30 – 31) |

**Tests.** `68-*` (R-02, 7 tests), `P7AR-R09-*`, `P7AR-R05-*`, the finance groups of `60-phase7a-authz-finance`; on Profile B (genuine defaults, `84`): `P7AR-E1-EXPLICIT-ONLY-REFUSED-01` (payroll lock and bulk preview refused to System Admin, HR and Finance on the defaults) and `P7AR-E1-EXPLICIT-GRANT-01` (a deliberate explicit grant opens exactly that operation; its revocation closes it). No real financial transaction was executed.

**Still pending:** as in §15, plus the production grants of `attendance:lock`.
