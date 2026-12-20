import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import { getAuthConfig } from '../auth/auth-config';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import { assertRequestedTenantExists } from '../saas/prisma/super-user-tenant-filter';
import { COMMON_CURRENCIES, TRANSACTION_TYPES } from './constants';
import { BulkFinancialConfirmDto, BulkFinancialPreviewDto, MAX_BULK_FINANCE_EMPLOYEES } from './dto/bulk-financial.dto';
import {
  EmployeeOwner, LockFinding, employeeOwners, financeEmployeesNotFound, financePeriodLockedError, findFinanceLocks, monthOf, takeFinanceKeys,
} from './finance-payroll-lock';

/** Agency-side roles: finance is internal (no finance permission in any agency role set). */
const BULK_EXCLUDED_ROLES = ['Agency User', 'Agency Manager'];
export const BULK_FINANCE_PERMISSION = 'finance:bulk-create';
/**
 * The whole batch runs in ONE interactive transaction. 200 employees take
 * ~400 advisory keys, one owner read, one lock read and three bulk inserts;
 * locally that is well below a second. The timeout leaves a wide margin and
 * the batch is never split: above it the transaction rolls back completely.
 */
const BATCH_TX_TIMEOUT_MS = 60_000;
/**
 * Phase 7A (REV-075): how long a preview may be confirmed. After this the
 * operator previews again (the facts are re-read and re-shown).
 */
export const PREVIEW_TTL_MS = 15 * 60_000;
const PREVIEW_TOKEN_VERSION = 'p2';

const fail = (status: 'bad' | 'conflict' | 'forbidden' | 'notfound', code: string, message: string, params?: Record<string, unknown>) => {
  const body = { code: `FINANCE.${code}`, message, ...(params ? { params } : {}) };
  if (status === 'bad') return new BadRequestException(body);
  if (status === 'conflict') return new ConflictException(body);
  if (status === 'forbidden') return new ForbiddenException(body);
  return new NotFoundException(body);
};

interface Normalized {
  tenantId: string;
  employeeIds: string[]; // sorted, unique
  transactionType: string;
  transactionDate: string; // YYYY-MM-DD
  date: Date; // UTC midnight
  amount: Prisma.Decimal;
  amountText: string; // canonical, 2 decimals
  currency: string;
  description: string | null;
}

interface Facts {
  tenant: { id: string; name: string | null; status: string | null };
  owners: EmployeeOwner[];
  typeActive: boolean;
  locks: LockFinding[];
}

class ReplayMarker extends Error { constructor() { super('idempotency key already committed'); } }

/**
 * Phase 6 (TW-026 / BD-39, BD-40, BD-41-C, BD-42) — bulk non-attendance
 * financial transactions for employees.
 *
 * No accounting engine of its own: every row is an ordinary FinancialRecord
 * (same columns, same balance semantics: companyDisbursedAmount enters the
 * balance, status PENDING, no deduction), created with the same per-record
 * audit action as an individual record, plus the batch identity and an
 * aggregate audit entry. Preview and confirmation are computed on the
 * server with exact decimals; the preview authorizes nothing.
 *
 * Confirmation, in ONE database transaction:
 *   actor revalidated (active user, membership, tenant) → bulk permission
 *   re-resolved → payroll-lock keys (tenant-month, then employee-months in
 *   ascending employee order; BD-41-C) → employees FOR SHARE → current
 *   facts; refused when they differ from the confirmed preview (stale) or a
 *   payroll month is locked → batch row (durable idempotency: unique per
 *   actor and key, bound to the request hash) → records → per-record audit
 *   → aggregate audit. Any failure rolls everything back; a rolled-back
 *   batch leaves no row, so its key stays usable. No notification is sent
 *   per record (BD-42); the operator sees the result in the UI.
 */
@Injectable()
export class BulkFinancialService {
  private readonly logger = new Logger(BulkFinancialService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ── Validation ────────────────────────────────────────────────────────────

  private static validDate(s: string): Date | null {
    const d = new Date(`${s}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
    return d;
  }

  /**
   * A body tenantId is never authority: it goes through the BD-05 selection
   * check first (a tenant the caller may not select: 403
   * TENANT.SELECTION_NOT_AUTHORIZED; an unknown tenant: TENANT.NOT_FOUND),
   * and normalize() then refuses any tenant other than the session tenant.
   */
  private async assertTenantSelection(caller: any, dto: BulkFinancialPreviewDto) {
    await assertRequestedTenantExists(caller, dto.tenantId, this.prisma.tenant);
  }

  /** Shape, size, duplicates, tenant, amount, currency and date (no database). */
  private normalize(caller: any, dto: BulkFinancialPreviewDto): Normalized {
    const tenantId: string | null = caller?.tenantId ?? null;
    if (!tenantId) throw fail('bad', 'BULK_TENANT_REQUIRED', 'Select a tenant before creating a bulk financial transaction');
    if (dto.tenantId && dto.tenantId !== tenantId) {
      throw fail('bad', 'BULK_TENANT_MISMATCH', 'A bulk financial transaction runs in the selected tenant only');
    }
    const ids = (dto.employeeIds ?? []).map((x) => String(x).trim());
    if (!ids.length) throw fail('bad', 'BULK_EMPTY', 'Select at least one employee');
    if (ids.length > MAX_BULK_FINANCE_EMPLOYEES) {
      throw fail('bad', 'BULK_TOO_LARGE', `At most ${MAX_BULK_FINANCE_EMPLOYEES} employees per bulk transaction`, { max: MAX_BULK_FINANCE_EMPLOYEES, count: ids.length });
    }
    const seen = new Set<string>(); const dup = new Set<string>();
    for (const id of ids) { if (!id) throw fail('bad', 'BULK_EMPLOYEE_INVALID', 'An employee id is empty'); if (seen.has(id)) dup.add(id); seen.add(id); }
    if (dup.size) throw fail('bad', 'BULK_DUPLICATE_EMPLOYEES', 'An employee was selected more than once', { employeeIds: [...dup].sort() });

    if (!/^\d{1,8}(\.\d{1,2})?$/.test(dto.amount ?? '')) throw fail('bad', 'BULK_AMOUNT_INVALID', 'Enter an amount greater than zero with at most two decimals');
    const amount = new Prisma.Decimal(dto.amount);
    if (amount.lte(0)) throw fail('bad', 'BULK_AMOUNT_INVALID', 'Enter an amount greater than zero with at most two decimals');

    const currency = String(dto.currency ?? '');
    if (!(COMMON_CURRENCIES as readonly string[]).includes(currency)) {
      throw fail('bad', 'BULK_CURRENCY_UNSUPPORTED', 'This currency is not supported for financial records', { currency, supported: [...COMMON_CURRENCIES] });
    }
    const date = BulkFinancialService.validDate(dto.transactionDate ?? '');
    if (!date) throw fail('bad', 'BULK_DATE_INVALID', 'Enter a valid effective date');
    const description = dto.description?.trim() ? dto.description.trim() : null;
    return {
      tenantId, employeeIds: [...seen].sort(), transactionType: String(dto.transactionType ?? '').trim(),
      transactionDate: dto.transactionDate, date, amount, amountText: amount.toFixed(2), currency, description,
    };
  }

  /** Bulk authority in the selected tenant (re-resolved, never cached). */
  private async assertBulkPermission(caller: any, db: any): Promise<void> {
    if (!caller?.id) throw new ForbiddenException('Authentication required');
    if (BULK_EXCLUDED_ROLES.includes(caller?.role)) throw fail('forbidden', 'BULK_NOT_PERMITTED', 'You are not permitted to create bulk financial transactions');
    // Phase 7A (REV-074, P7-FINANCE-PERMISSION approved 2026-12-05): the
    // explicit finance:bulk-create grant is required of EVERY actor — the
    // "System Admin" role name (company administrator) included. No role
    // name implies it and nothing grants it automatically.
    const eff = await resolveEffectivePermissions(db, caller);
    if (!eff.has(BULK_FINANCE_PERMISSION)) throw fail('forbidden', 'BULK_NOT_PERMITTED', 'You are not permitted to create bulk financial transactions');
  }

  private async activeTypes(db: any): Promise<string[]> {
    const rows: Array<{ name: string; isActive: boolean }> = await db.financeTransactionType.findMany({ // @tenant-reviewed: phase216-global (FinanceTransactionType is a global catalog)
      select: { name: true, isActive: true },
    });
    // Same catalog as GET /finance/constants. Phase 7A (REV-075): the
    // built-in defaults apply ONLY while the catalog is empty (never
    // configured). A configured catalog whose types are all disabled offers
    // nothing — a disabled type never comes back through the fallback.
    return rows.length ? rows.filter((r) => r.isActive).map((r) => r.name) : [...TRANSACTION_TYPES];
  }

  private static requestHash(actorId: string, n: Normalized): string {
    return createHash('sha256').update(JSON.stringify({
      v: 1, actorId, tenantId: n.tenantId, employeeIds: n.employeeIds, transactionType: n.transactionType,
      transactionDate: n.transactionDate, amount: n.amountText, currency: n.currency, description: n.description,
    })).digest('hex');
  }

  /**
   * Phase 7A (REV-075) — the material facts a preview showed and a
   * confirmation must still see: tenant (and its status), every selected
   * employee (existence, deletion, tenant, attribution conflict, lifecycle
   * status), whether the type is active, and every payroll lock found.
   */
  private static factsHash(f: Facts): string {
    return createHash('sha256').update(JSON.stringify({
      v: 2, tenant: [f.tenant.id, f.tenant.status], typeActive: f.typeActive,
      owners: f.owners.map((o) => [o.id, o.exists, o.deleted, o.tenantId, o.conflict, o.status ?? null]),
      locks: f.locks.map((l) => [l.year, l.month, l.scope, l.employeeIds]),
    })).digest('hex');
  }

  /**
   * Phase 7A (REV-075) — a server-verifiable preview token:
   *   p2.<expiresAt ms>.<factsHash>.<HMAC-SHA256(FINANCE_PREVIEW_SECRET, binding)>
   * where the binding is the actor, the session tenant, the login session,
   * the membership, the request (selection, type, date, amount, currency,
   * description — requestHash), the facts hash and the expiry. Only the
   * server can issue it (separate secret); a client cannot construct one for
   * a request it never previewed, and it is bound to the session it was
   * issued to. Confirmation re-reads the facts in its transaction and
   * requires the same facts hash and an unexpired, authentic token.
   */
  private static binding(caller: any, requestHash: string, factsHash: string, expiresAt: number): string {
    return [PREVIEW_TOKEN_VERSION, String(caller?.id ?? ''), String(caller?.tenantId ?? ''), String(caller?.sessionId ?? ''),
      String(caller?.membershipId ?? ''), requestHash, factsHash, String(expiresAt)].join('|');
  }

  private static sign(binding: string): string {
    return createHmac('sha256', getAuthConfig().financePreviewSecret).update(binding, 'utf8').digest('base64url');
  }

  static issuePreviewToken(caller: any, requestHash: string, f: Facts, now = Date.now()): string {
    const factsHash = BulkFinancialService.factsHash(f);
    const expiresAt = now + PREVIEW_TTL_MS;
    return `${PREVIEW_TOKEN_VERSION}.${expiresAt}.${factsHash}.${BulkFinancialService.sign(BulkFinancialService.binding(caller, requestHash, factsHash, expiresAt))}`;
  }

  /** Authentic for this actor, session and request? Returns its parts (expiry not checked here). */
  static readPreviewToken(caller: any, requestHash: string, token: string): { expiresAt: number; factsHash: string } | null {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 4 || parts[0] !== PREVIEW_TOKEN_VERSION) return null;
    const [, exp, factsHash, sig] = parts;
    if (!/^\d{10,16}$/.test(exp) || !/^[0-9a-f]{64}$/.test(factsHash) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;
    const expected = Buffer.from(BulkFinancialService.sign(BulkFinancialService.binding(caller, requestHash, factsHash, Number(exp))));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return { expiresAt: Number(exp), factsHash };
  }

  private static previewInvalid() {
    return fail('conflict', 'BULK_PREVIEW_INVALID', 'This confirmation does not match a preview issued to you; preview the transaction again');
  }

  private static previewExpired() {
    return fail('conflict', 'BULK_PREVIEW_EXPIRED', 'The preview has expired; preview the transaction again');
  }

  private async facts(db: any, n: Normalized, lock: boolean): Promise<Facts> {
    const tenantRows: Array<{ id: string; name: string | null; status: string | null }> = await db.$queryRaw(Prisma.sql`SELECT "id", "name", "status"::text AS "status" FROM "tenants" WHERE "id" = ${n.tenantId}`);
    if (!tenantRows[0]) throw fail('bad', 'BULK_TENANT_REQUIRED', 'Select a tenant before creating a bulk financial transaction');
    const owners = [...(await employeeOwners(db, n.employeeIds, lock)).values()];
    const typeActive = (await this.activeTypes(db)).includes(n.transactionType);
    const locks = await findFinanceLocks(db, n.tenantId, n.employeeIds, [monthOf(n.date)]);
    return { tenant: tenantRows[0], owners, typeActive, locks };
  }

  /** Unknown, deleted, foreign or conflicting employees: one non-revealing 404. */
  private static assertOwners(n: Normalized, f: Facts): void {
    const bad = f.owners.filter((o) => !o.exists || o.deleted || o.conflict || o.tenantId !== n.tenantId).map((o) => o.id);
    if (bad.length) throw financeEmployeesNotFound(bad.sort());
  }

  /**
   * Phase 7A (REV-075): a tenant that is not ACTIVE (suspended, archived)
   * receives no new financial records — refused at preview and, re-read
   * under the transaction, at confirmation (also via REV-077 revalidation).
   */
  private static assertTenantActive(f: Facts): void {
    if (f.tenant.status !== 'ACTIVE') throw fail('conflict', 'BULK_TENANT_INACTIVE', 'The selected company is not active; no financial records can be created');
  }

  private static assertType(f: Facts, n: Normalized): void {
    if (!f.typeActive) throw fail('bad', 'BULK_TYPE_INVALID', 'Choose an existing, active transaction type', { transactionType: n.transactionType });
  }

  // ── Preview ───────────────────────────────────────────────────────────────

  async preview(caller: any, dto: BulkFinancialPreviewDto) {
    await this.assertTenantSelection(caller, dto);
    const n = this.normalize(caller, dto);
    await this.assertBulkPermission(caller, this.prisma);
    const f = await this.facts(this.prisma, n, false);
    BulkFinancialService.assertTenantActive(f);
    BulkFinancialService.assertOwners(n, f);
    BulkFinancialService.assertType(f, n);
    const requestHash = BulkFinancialService.requestHash(caller.id, n);
    const lockedBy = new Map<string, LockFinding>();
    for (const l of f.locks) for (const e of l.employeeIds) if (!lockedBy.has(e) || l.scope === 'EMPLOYEE') lockedBy.set(e, l);
    const employees = f.owners.map((o) => {
      const l = lockedBy.get(o.id);
      return {
        id: o.id, firstName: o.firstName ?? null, lastName: o.lastName ?? null, status: o.status ?? null,
        eligible: !l, lock: l ? { scope: l.scope, year: l.year, month: l.month } : null,
      };
    });
    const eligible = employees.filter((e) => e.eligible).length;
    return {
      tenant: { id: f.tenant.id, name: f.tenant.name },
      transactionType: n.transactionType,
      transactionDate: n.transactionDate,
      amount: n.amountText,
      currency: n.currency,
      description: n.description,
      employees,
      employeeCount: employees.length,
      eligibleCount: eligible,
      // Exact decimal: amount × number of selected employees (the batch is all-or-nothing).
      totalAmount: n.amount.mul(employees.length).toFixed(2),
      issues: f.locks.map((l) => ({ code: 'FINANCE.PERIOD_LOCKED', scope: l.scope, year: l.year, month: l.month, employeeIds: l.employeeIds })),
      canConfirm: f.locks.length === 0,
      previewToken: BulkFinancialService.issuePreviewToken(caller, requestHash, f),
      previewExpiresInSeconds: Math.floor(PREVIEW_TTL_MS / 1000),
      maxEmployees: MAX_BULK_FINANCE_EMPLOYEES,
    };
  }

  // ── Confirmation ──────────────────────────────────────────────────────────

  private async existingBatch(actorId: string, key: string) {
    return (this.prisma as any).financialBatch.findUnique({ // @tenant-reviewed: p6-bulk-finance (own idempotency row of the actor; tenant checked by the request hash)
      where: { actorId_idempotencyKey: { actorId, idempotencyKey: key } },
    });
  }

  private async replay(caller: any, key: string, requestHash: string) {
    const b = await this.existingBatch(caller.id, key);
    if (!b) return null;
    if (b.requestHash !== requestHash) {
      throw fail('conflict', 'IDEMPOTENCY_KEY_REUSED', 'This submission key was already used for a different bulk transaction');
    }
    return { ...(await this.summary(b.id, b.tenantId)), replayed: true };
  }

  async confirm(caller: any, dto: BulkFinancialConfirmDto) {
    await this.assertTenantSelection(caller, dto);
    const n = this.normalize(caller, dto);
    await this.assertBulkPermission(caller, this.prisma);
    // An unknown or inactive type is refused as such (and re-checked as a
    // preview fact inside the transaction).
    if (!(await this.activeTypes(this.prisma)).includes(n.transactionType)) {
      throw fail('bad', 'BULK_TYPE_INVALID', 'Choose an existing, active transaction type', { transactionType: n.transactionType });
    }
    const requestHash = BulkFinancialService.requestHash(caller.id, n);
    // REV-075: the token must have been issued by this server to this actor,
    // session and membership for exactly this request — also for a replay
    // (an idempotent retry resends the same token; its expiry and facts are
    // not re-checked then, the batch already exists).
    const token = BulkFinancialService.readPreviewToken(caller, requestHash, dto.previewToken);
    if (!token) throw BulkFinancialService.previewInvalid();
    const replayed = await this.replay(caller, dto.idempotencyKey, requestHash);
    if (replayed) return replayed;
    if (Date.now() > token.expiresAt) throw BulkFinancialService.previewExpired();

    const batchId = randomUUID();
    try {
      await this.prisma.$transaction(async (tx) => {
        // REV-077: actor, membership, tenant AND the role re-resolved on this
        // transaction's connection; the bulk permission is then re-checked
        // against that current role (permission-only endpoint: BD-07).
        await revalidateActorInTx(tx, caller, { recordTenantId: n.tenantId, requirement: { permissions: [BULK_FINANCE_PERMISSION] } });
        await this.assertBulkPermission(caller, tx);
        // BD-41-C: tenant-month key, then employee-month keys (ascending), SHARED.
        await takeFinanceKeys(tx, n.tenantId, n.employeeIds, [monthOf(n.date)]);
        const f = await this.facts(tx, n, true);
        if (Date.now() > token.expiresAt) throw BulkFinancialService.previewExpired();
        if (BulkFinancialService.factsHash(f) !== token.factsHash) {
          throw fail('conflict', 'BULK_PREVIEW_STALE', 'The selection or its financial facts changed since the preview; review the refreshed preview and confirm again');
        }
        BulkFinancialService.assertTenantActive(f);
        BulkFinancialService.assertOwners(n, f);
        BulkFinancialService.assertType(f, n);
        if (f.locks.length) {
          const l = f.locks.find((x) => x.scope === 'EMPLOYEE') ?? f.locks[0];
          throw financePeriodLockedError(l.year, l.month, l.scope, l.employeeIds);
        }

        const total = n.amount.mul(n.employeeIds.length);
        try {
          await (tx as any).financialBatch.create({ // @tenant-reviewed: p6-bulk-finance (tenant = session tenant, every employee verified above)
            data: {
              id: batchId, tenantId: n.tenantId, actorId: caller.id, idempotencyKey: dto.idempotencyKey, requestHash,
              transactionType: n.transactionType, transactionDate: n.date, currency: n.currency,
              amountPerEmployee: n.amount, employeeCount: n.employeeIds.length, totalAmount: total, description: n.description,
            },
          });
        } catch (e: any) {
          if (e?.code === 'P2002') throw new ReplayMarker();
          throw e;
        }

        // Stable person identity, as in an individual create (resolvePersonIdentity).
        const origins: Array<{ id: string; convertedToEmployeeId: string }> = await tx.$queryRaw(Prisma.sql`
          SELECT "id", "convertedToEmployeeId" FROM "applicants" WHERE "convertedToEmployeeId" IN (${Prisma.join(n.employeeIds)}) ORDER BY "id"`);
        const originOf = new Map<string, string>();
        for (const o of origins) if (!originOf.has(o.convertedToEmployeeId)) originOf.set(o.convertedToEmployeeId, o.id);

        const records = n.employeeIds.map((employeeId) => ({
          id: randomUUID(),
          entityType: 'EMPLOYEE', entityId: employeeId, applicantId: originOf.get(employeeId) ?? null, stageAtCreation: 'EMPLOYEE',
          transactionDate: n.date, currency: n.currency, transactionType: n.transactionType, description: n.description,
          companyDisbursedAmount: n.amount, employeeOrAgencyPaidAmount: new Prisma.Decimal(0), status: 'PENDING',
          createdById: caller.id, tenantId: n.tenantId, batchId,
        }));
        await tx.financialRecord.createMany({ data: records }); // @tenant-reviewed: p6-bulk-finance (tenant = session tenant, every employee verified above)

        // Per-record audit (the same action as an individual create) + the
        // aggregate batch audit, in the same transaction: no audit, no batch.
        await tx.auditLog.createMany({ // @tenant-reviewed: p6-bulk-finance (audit rows stamped with the batch tenant)
          data: records.map((r) => ({
            userId: caller.id, action: 'FINANCIAL_RECORD_CREATED', entity: 'FinancialRecord', entityId: r.id, tenantId: n.tenantId,
            changes: {
              entityType: 'EMPLOYEE', entityId: r.entityId, applicantId: r.applicantId, stageAtCreation: 'EMPLOYEE',
              transactionType: n.transactionType, companyDisbursedAmount: n.amountText, currency: n.currency, batchId,
            },
          })),
        });
        await tx.auditLog.create({ // @tenant-reviewed: p6-bulk-finance (audit row stamped with the batch tenant)
          data: {
            userId: caller.id, action: 'FINANCIAL_BATCH_COMMITTED', entity: 'FinancialBatch', entityId: batchId, tenantId: n.tenantId,
            changes: {
              batchId, actorId: caller.id, tenantId: n.tenantId, transactionType: n.transactionType, transactionDate: n.transactionDate,
              currency: n.currency, amountPerEmployee: n.amountText, employeeIds: n.employeeIds, employeeCount: n.employeeIds.length,
              totalAmount: total.toFixed(2), recordIds: records.map((r) => r.id), committedAt: new Date().toISOString(), outcome: 'COMMITTED',
            },
          },
        });
      }, { timeout: BATCH_TX_TIMEOUT_MS, maxWait: 10_000 });
    } catch (e: any) {
      if (e instanceof ReplayMarker || e?.code === 'P2002') {
        // A concurrent submission with the same key committed first.
        const again = await this.replay(caller, dto.idempotencyKey, requestHash);
        if (again) return again;
      }
      throw e;
    }
    this.logger.log(`financial batch ${batchId} committed: ${n.employeeIds.length} records`);
    return { ...(await this.summary(batchId, n.tenantId)), replayed: false };
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  private async summary(batchId: string, tenantId: string) {
    const b = await (this.prisma as any).financialBatch.findFirst({ // @tenant-reviewed: p6-bulk-finance (tenant-scoped)
      where: { id: batchId, tenantId },
      include: { actor: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!b) throw fail('notfound', 'BULK_BATCH_NOT_FOUND', 'Bulk transaction not found');
    const records = await this.prisma.financialRecord.findMany({ // @tenant-reviewed: p6-bulk-finance (records of a tenant-scoped batch)
      where: { batchId: b.id, tenantId } as any,
      orderBy: { entityId: 'asc' },
      select: { id: true, entityId: true, companyDisbursedAmount: true, currency: true, status: true, deletedAt: true },
    });
    const emps = await this.prisma.employee.findMany({ // @tenant-reviewed: p6-bulk-finance (employees of the batch's own records)
      where: { id: { in: records.map((r) => r.entityId) }, tenantId },
      select: { id: true, firstName: true, lastName: true },
    });
    const name = new Map(emps.map((e) => [e.id, e]));
    return {
      batch: {
        id: b.id, tenantId: b.tenantId, transactionType: b.transactionType, transactionDate: (b.transactionDate as Date).toISOString().slice(0, 10),
        currency: b.currency, amountPerEmployee: new Prisma.Decimal(b.amountPerEmployee).toFixed(2), employeeCount: b.employeeCount,
        totalAmount: new Prisma.Decimal(b.totalAmount).toFixed(2), description: b.description, createdAt: b.createdAt,
        actor: b.actor ? { id: b.actor.id, firstName: b.actor.firstName, lastName: b.actor.lastName } : null,
      },
      records: records.map((r) => ({
        id: r.id, employeeId: r.entityId, firstName: name.get(r.entityId)?.firstName ?? null, lastName: name.get(r.entityId)?.lastName ?? null,
        amount: new Prisma.Decimal(r.companyDisbursedAmount as any).toFixed(2), currency: r.currency, status: r.status, deleted: !!r.deletedAt,
      })),
    };
  }

  /** A committed batch of the caller's selected tenant (finance read). */
  async get(caller: any, id: string) {
    const tenantId: string | null = caller?.tenantId ?? null;
    if (!tenantId) throw fail('notfound', 'BULK_BATCH_NOT_FOUND', 'Bulk transaction not found');
    return this.summary(id, tenantId);
  }
}
