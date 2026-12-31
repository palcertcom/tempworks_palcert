import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { inReportSnapshot } from '../reports/report-snapshot';
import { OWNER_TENANT_CONFLICT, financialRecordOwnershipSql } from '../reports/report-tenant-scope';
import { tenantSelectionDenied } from '../auth/tenant-authority';
import { recordPlatformFinanceRead, type AppendFinanceAudit } from './platform-finance-audit';

/**
 * Phase 2B (PHASE2A-PD-1 = A plus independent financial review, approved
 * 2026-12-19; doc 107 §5) — the independent, read-only platform financial
 * review.
 *
 * Independent of saved reports and of the report builder: no report
 * definition, no query builder, no source selection, no export. It works while
 * the tenant-safe report engine is disabled.
 *
 * Population: every NON-DELETED financial record (`deletedAt IS NULL`, the
 * soft-delete semantics of the finance module and of the report engines). A
 * record whose parent person is soft-deleted, or missing, is kept.
 *
 * Ownership: the derivation the report engines use (`report-tenant-scope.ts`,
 * `financialRecordOwnershipSql`): the STORED tenant (`tenantId`) and the
 * DERIVED owner tenant (the tenant of the employee / applicant / agency /
 * attendance record the row belongs to). Both are shown separately; nothing is
 * written back. Classes (mutually exclusive, every row in exactly one):
 *   MATCHING    stored and derived are both known and equal
 *   INFERRED    stored is empty, derived is known  → attributed to derived
 *   CONFLICT    stored and derived are both known and differ, or the owner
 *               itself is inconsistent (person stamp ≠ its agency's tenant)
 *   UNRESOLVED  the owner tenant cannot be derived (never guessed; a stored
 *               value is shown but not used for attribution)
 * Only MATCHING and INFERRED rows are attributed to a tenant. CONFLICT and
 * UNRESOLVED rows are listed once and are excluded from every tenant figure.
 *
 * Tenant filter T (an existing tenant, validated server-side): rows whose
 * stored tenant OR derived owner tenant is T. A conflict row between T and
 * another tenant therefore appears under both tenants' filters, always as
 * CONFLICT, never in either tenant's attributed totals.
 *
 * Totals: exact decimals (PostgreSQL numeric, returned as strings), per
 * currency, over the WHOLE filtered set (never a page), with attributed,
 * conflict and unresolved sums separated. No cross-currency sum. Counts,
 * totals and the page come from one REPEATABLE READ, READ ONLY snapshot.
 *
 * Audit: recorded (awaited) after the snapshot and BEFORE anything is
 * returned; a failed audit fails the request closed (platform-finance-audit).
 *
 * Fields: no person names, descriptions, notes, attachments, storage
 * locators or payer details — only reference, type, date, status, currency,
 * amounts, stored / derived tenant and parent state.
 */
export const REVIEW_CLASSES = ['MATCHING', 'INFERRED', 'CONFLICT', 'UNRESOLVED'] as const;
export type ReviewClass = typeof REVIEW_CLASSES[number];
export const REVIEW_MAX_PAGE_SIZE = 100;
export const REVIEW_DEFAULT_PAGE_SIZE = 25;

export interface ReviewQuery {
  page?: string | number;
  pageSize?: string | number;
  classification?: string;
  tenantId?: string;
}

export interface ReviewActor {
  id: string;
  ip?: string | null;
  userAgent?: string | null;
}

function invalid(field: string): BadRequestException {
  return new BadRequestException({
    code: 'VALIDATION.INVALID',
    message: 'The request contains an invalid value.',
    params: { field },
  });
}

function intParam(raw: unknown, field: string, def: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') return def;
  const s = String(raw).trim();
  if (!/^\d{1,6}$/.test(s)) throw invalid(field);
  const n = Number(s);
  if (n < min || n > max) throw invalid(field);
  return n;
}

@Injectable()
export class PlatformFinancialReviewService {
  constructor(private readonly prisma: PrismaService) {}

  /** Parse and validate the query; throws 400 / 403 before any financial read. */
  async parse(q: ReviewQuery): Promise<{ page: number; pageSize: number; classification: ReviewClass | null; tenantId: string | null }> {
    const page = intParam(q.page, 'page', 1, 1, 100_000);
    const pageSize = intParam(q.pageSize, 'pageSize', REVIEW_DEFAULT_PAGE_SIZE, 1, REVIEW_MAX_PAGE_SIZE);
    const rawClass = (q.classification ?? '').toString().trim().toUpperCase();
    let classification: ReviewClass | null = null;
    if (rawClass && rawClass !== 'ALL') {
      if (!(REVIEW_CLASSES as readonly string[]).includes(rawClass)) throw invalid('classification');
      classification = rawClass as ReviewClass;
    }
    const rawTenant = (q.tenantId ?? '').toString().trim();
    let tenantId: string | null = null;
    if (rawTenant) {
      if (rawTenant.length > 64 || !/^[A-Za-z0-9-]+$/.test(rawTenant)) throw tenantSelectionDenied();
      // An authorized platform principal may narrow to any existing tenant; a
      // tenant that does not exist is refused without saying more.
      const t = await this.prisma.tenant.findUnique({ where: { id: rawTenant }, select: { id: true } }); // @tenant-reviewed: phase2b-platform-financial-review
      if (!t) throw tenantSelectionDenied();
      tenantId = t.id;
    }
    return { page, pageSize, classification, tenantId };
  }

  async review(q: ReviewQuery, actor: ReviewActor, append?: AppendFinanceAudit) {
    let parsed: Awaited<ReturnType<PlatformFinancialReviewService['parse']>>;
    try {
      parsed = await this.parse(q);
    } catch (e: any) {
      // Only the two expected parse failures of an already authorized
      // principal. Do not persist the supplied filter or mask the denial.
      const tenantDenied = e?.response?.code === 'TENANT.SELECTION_NOT_AUTHORIZED';
      if (tenantDenied || e?.response?.code === 'VALIDATION.INVALID') {
        await recordPlatformFinanceRead(this.prisma, {
          actorId: actor.id, action: 'PLATFORM_FINANCIAL_REVIEW_READ', outcome: 'DENIED', tenantId: null,
          metadata: tenantDenied
            ? { scope: 'tenant', reason: 'tenant-selection-refused' }
            : { scope: 'review', reason: 'invalid-review-query' },
          ip: actor.ip, userAgent: actor.userAgent,
        }, append).catch(() => undefined);
      }
      throw e;
    }
    const { page, pageSize, classification, tenantId } = parsed;

    const own = financialRecordOwnershipSql('fr');
    const conflict = OWNER_TENANT_CONFLICT;
    // Resolve each distinct (type, id) once per request, including missing
    // and soft-deleted parents. Materialization prevents PostgreSQL from
    // expanding correlated ownership lookups into every CASE and aggregate.
    // Only the selected page needs references, labels and transaction details.
    const base = Prisma.sql`
      WITH owners AS MATERIALIZED (
        SELECT fr."entityType", fr."entityId",
               ${Prisma.raw(own.owner)} AS "owner",
               (CASE fr."entityType"::text
                  WHEN 'EMPLOYEE'  THEN (SELECT CASE WHEN x."deletedAt" IS NULL THEN 'ACTIVE' ELSE 'SOFT_DELETED' END FROM "employees" x WHERE x.id = fr."entityId")
                  WHEN 'APPLICANT' THEN (SELECT CASE WHEN x."deletedAt" IS NULL THEN 'ACTIVE' ELSE 'SOFT_DELETED' END FROM "applicants" x WHERE x.id = fr."entityId")
                  WHEN 'AGENCY'    THEN (SELECT CASE WHEN x."deletedAt" IS NULL THEN 'ACTIVE' ELSE 'SOFT_DELETED' END FROM "agencies" x WHERE x.id = fr."entityId")
                  WHEN 'ATTENDANCE' THEN (SELECT 'ACTIVE' FROM "attendance_records" x WHERE x.id = fr."entityId")
                  ELSE NULL END) AS "parentState"
        FROM (
          SELECT DISTINCT "entityType", "entityId"
          FROM "financial_records" WHERE "deletedAt" IS NULL
        ) fr
      ), base AS (
        SELECT fr."id", fr."transactionDate", fr."currency",
               fr."companyDisbursedAmount", fr."employeeOrAgencyPaidAmount", fr."deductionAmount",
               ${Prisma.raw(own.stored)} AS "stored", o."owner", o."parentState"
        FROM "financial_records" fr
        LEFT JOIN owners o ON o."entityType" = fr."entityType" AND o."entityId" = fr."entityId"
        WHERE fr."deletedAt" IS NULL
      ), cls AS (
        SELECT b.*,
               (CASE
                  WHEN b."owner" = ${conflict} THEN 'CONFLICT'
                  WHEN b."stored" IS NOT NULL AND b."owner" IS NOT NULL AND b."stored" <> b."owner" THEN 'CONFLICT'
                  WHEN b."owner" IS NULL THEN 'UNRESOLVED'
                  WHEN b."stored" IS NULL THEN 'INFERRED'
                  ELSE 'MATCHING' END) AS "cls"
        FROM base b
      ), scoped AS MATERIALIZED (
        SELECT c.*, (CASE WHEN c."cls" IN ('MATCHING', 'INFERRED') THEN c."owner" ELSE NULL END) AS "attributed"
        FROM cls c
        WHERE ${tenantId ? Prisma.sql`(c."stored" = ${tenantId} OR c."owner" = ${tenantId})` : Prisma.sql`TRUE`}
      )`;
    const classWhere = classification ? Prisma.sql`s."cls" = ${classification}` : Prisma.sql`TRUE`;

    // Reduce in PostgreSQL. Only the small result sets cross the wire.
    // Numeric amounts are text before JSON encoding, never JS floats.
    type Amounts = { currency: string; n: number; disbursed: string; paid: string; deducted: string };
    type Snapshot = {
      counts: { cls: ReviewClass; n: number }[];
      totals: (Amounts & { bucket: 'ATTRIBUTED' | 'CONFLICT' | 'UNRESOLVED' })[];
      byTenant: (Amounts & { tenantId: string; tenantName: string | null })[];
      rows: { id: string; transactionDate: number; ownerInconsistent: boolean | null }[];
    };
    const [snap] = await inReportSnapshot(this.prisma, db => db.$queryRaw<Snapshot[]>`${base},
      class_counts AS (
        SELECT s."cls" AS cls, count(*)::int AS n FROM scoped s GROUP BY s."cls"
      ), totals AS (
        SELECT s."currency" AS currency,
               (CASE WHEN s."cls" IN ('MATCHING', 'INFERRED') THEN 'ATTRIBUTED' ELSE s."cls" END) AS bucket,
               count(*)::int AS n,
               COALESCE(SUM(s."companyDisbursedAmount"), 0.00)::text AS disbursed,
               COALESCE(SUM(s."employeeOrAgencyPaidAmount"), 0.00)::text AS paid,
               COALESCE(SUM(s."deductionAmount"), 0.00)::text AS deducted
        FROM scoped s WHERE ${classWhere}
        GROUP BY 1, 2
      ), tenant_totals AS (
        SELECT s."attributed" AS "tenantId", t."name" AS "tenantName", s."currency" AS currency, count(*)::int AS n,
               COALESCE(SUM(s."companyDisbursedAmount"), 0.00)::text AS disbursed,
               COALESCE(SUM(s."employeeOrAgencyPaidAmount"), 0.00)::text AS paid,
               COALESCE(SUM(s."deductionAmount"), 0.00)::text AS deducted
        FROM scoped s LEFT JOIN "tenants" t ON t.id = s."attributed"
        WHERE s."attributed" IS NOT NULL AND ${classWhere}
        GROUP BY 1, 2, 3
      ), selected_page AS (
        SELECT * FROM scoped s WHERE ${classWhere}
        ORDER BY s."transactionDate" DESC, s."id" ASC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
      ), page_rows AS (
        SELECT s."id", fr."payrollReference" AS "reference", fr."entityType",
               (EXTRACT(EPOCH FROM s."transactionDate") * 1000)::bigint AS "transactionDate",
               fr."transactionType", fr."status",
               s."currency",
               s."companyDisbursedAmount"::text AS "companyDisbursedAmount",
               s."employeeOrAgencyPaidAmount"::text AS "employeeOrAgencyPaidAmount",
               s."deductionAmount"::text AS "deductionAmount",
               s."stored" AS "storedTenantId", ts."name" AS "storedTenantName",
               (CASE WHEN s."owner" = ${conflict} THEN NULL ELSE s."owner" END) AS "derivedTenantId",
               td."name" AS "derivedTenantName",
               (s."owner" = ${conflict}) AS "ownerInconsistent",
               s."cls" AS "classification", s."attributed" AS "attributedTenantId", s."parentState"
        FROM selected_page s
        JOIN "financial_records" fr ON fr.id = s.id
        LEFT JOIN "tenants" ts ON ts.id = s."stored"
        LEFT JOIN "tenants" td ON td.id = (CASE WHEN s."owner" = ${conflict} THEN NULL ELSE s."owner" END)
      )
      SELECT COALESCE((SELECT json_agg(c) FROM class_counts c), '[]') AS counts,
             COALESCE((SELECT json_agg(t ORDER BY t.currency, t.bucket) FROM totals t), '[]') AS totals,
             COALESCE((SELECT json_agg(t ORDER BY t."tenantName" NULLS LAST, t."tenantId", t.currency)
                       FROM tenant_totals t), '[]') AS "byTenant",
             COALESCE((SELECT json_agg(p ORDER BY p."transactionDate" DESC, p."id") FROM page_rows p), '[]') AS rows`);

    const classCounts: Record<ReviewClass, number> = { MATCHING: 0, INFERRED: 0, CONFLICT: 0, UNRESOLVED: 0 };
    for (const c of snap.counts) if ((REVIEW_CLASSES as readonly string[]).includes(c.cls)) classCounts[c.cls as ReviewClass] = Number(c.n);
    const scopeTotal = REVIEW_CLASSES.reduce((a, k) => a + classCounts[k], 0);
    const total = classification ? classCounts[classification] : scopeTotal;

    const currencies: Record<string, { attributed: Bucket; conflict: Bucket; unresolved: Bucket }> = {};
    for (const t of snap.totals) {
      const cur = currencies[t.currency] ??= { attributed: emptyBucket(), conflict: emptyBucket(), unresolved: emptyBucket() };
      const key = t.bucket === 'ATTRIBUTED' ? 'attributed' : t.bucket === 'CONFLICT' ? 'conflict' : 'unresolved';
      cur[key] = { count: Number(t.n), companyDisbursed: t.disbursed, employeeOrAgencyPaid: t.paid, deducted: t.deducted };
    }

    // Audit BEFORE release; throws (fail closed) when it cannot be recorded.
    await recordPlatformFinanceRead(this.prisma, {
      actorId: actor.id,
      action: 'PLATFORM_FINANCIAL_REVIEW_READ',
      outcome: 'ALLOWED',
      tenantId,
      metadata: {
        scope: tenantId ? 'tenant' : 'platform-all-tenants',
        classFilter: classification ? classification.toLowerCase() : 'all',
        page, pageSize, total, returnedRows: snap.rows.length,
        matching: classCounts.MATCHING, inferred: classCounts.INFERRED, conflict: classCounts.CONFLICT, unresolved: classCounts.UNRESOLVED,
        currencies: Object.keys(currencies).length,
      },
      ip: actor.ip,
      userAgent: actor.userAgent,
    }, append);

    return {
      scope: { kind: tenantId ? 'tenant' : 'platform', tenantId, classification: classification ?? 'ALL' },
      counts: { total, scopeTotal, ...classCounts },
      totals: Object.entries(currencies).sort(([a], [b]) => a.localeCompare(b)).map(([currency, v]) => ({ currency, ...v })),
      byTenant: snap.byTenant.map((t) => ({ tenantId: t.tenantId, tenantName: t.tenantName, currency: t.currency, count: Number(t.n), companyDisbursed: t.disbursed, employeeOrAgencyPaid: t.paid, deducted: t.deducted })),
      rows: snap.rows.map((r) => ({ ...r, transactionDate: new Date(r.transactionDate), ownerInconsistent: !!r.ownerInconsistent })),
      meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  }
}

export interface Bucket { count: number; companyDisbursed: string; employeeOrAgencyPaid: string; deducted: string }
const emptyBucket = (): Bucket => ({ count: 0, companyDisbursed: '0.00', employeeOrAgencyPaid: '0.00', deducted: '0.00' });
