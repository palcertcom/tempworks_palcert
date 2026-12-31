import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { currentRequestContext, newRequestId } from '../saas/context/als';

/**
 * Phase 2B (PHASE2A-PD-1, approved 2026-12-19; doc 107 §6) — audit of
 * platform-wide (cross-tenant) financial reads.
 *
 * Mechanism: the EXISTING platform audit trail, `platform_audit_logs`
 * (Prisma `PlatformAuditLog`), already used for platform-admin grants, tenant
 * administration and the platform path of the tenant-safe report runtime. No
 * table, column, index or configuration is added. The table has no read
 * endpoint: its visibility is restricted to database operators, never to a
 * tenant user. Rows are only ever inserted here (append-only; nothing in this
 * code path updates or deletes an audit row).
 *
 * Fail closed: `recordPlatformFinanceRead` AWAITS the insert and throws
 * `FINANCE.PLATFORM_AUDIT_UNAVAILABLE` (503) when it cannot be recorded. Every
 * caller records BEFORE it releases any global financial result (rows, totals,
 * counts or an export file), so an unaudited platform-wide financial read
 * never leaves the server.
 *
 * Content: actor, time (the row's createdAt), action, outcome, scope, request
 * correlation id and minimal non-sensitive metadata (filter KINDS, page
 * numbers, counts). Never financial rows, amounts, names, credentials, tokens,
 * raw filter values or report definitions.
 */
export const PLATFORM_FINANCE_AUDIT_REASON = 'phase2b-platform-financial-read';

export type PlatformFinanceAction =
  | 'PLATFORM_FINANCIAL_REVIEW_READ'
  | 'PLATFORM_FINANCE_REPORT_PREVIEW'
  | 'PLATFORM_FINANCE_REPORT_RUN'
  | 'PLATFORM_FINANCE_REPORT_EXPORT';

export interface PlatformFinanceAuditEvent {
  actorId: string;
  action: PlatformFinanceAction;
  outcome: 'ALLOWED' | 'DENIED';
  /** The tenant the read was narrowed to (a scope id, not a free-text value); null = every tenant. */
  tenantId?: string | null;
  /** Non-sensitive metadata only: kinds, page numbers, counts. */
  metadata?: Record<string, string | number | boolean | null>;
  ip?: string | null;
  userAgent?: string | null;
}

export interface PlatformFinanceAuditRow {
  actorId: string;
  tenantId: string | null;
  action: PlatformFinanceAction;
  reason: string;
  target: Record<string, string | number | boolean | null>;
  ip: string | null;
  userAgent: string | null;
}

export type AppendFinanceAudit = (row: PlatformFinanceAuditRow) => Promise<void>;

const logger = new Logger('PlatformFinanceAudit');

/** The correlation id of the current request (ALS frame), or a fresh one. */
export function requestCorrelationId(): string {
  const id = currentRequestContext()?.requestId;
  return typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : newRequestId();
}

export function platformAuditUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'FINANCE.PLATFORM_AUDIT_UNAVAILABLE',
    message: 'The access could not be recorded, so no financial data was returned. Try again later.',
  });
}

/** Insert one platform audit row; throws FINANCE.PLATFORM_AUDIT_UNAVAILABLE on any failure. */
export async function recordPlatformFinanceRead(
  prisma: PrismaService,
  event: PlatformFinanceAuditEvent,
  append?: AppendFinanceAudit,
): Promise<void> {
  const requestId = requestCorrelationId();
  try {
    const data: PlatformFinanceAuditRow = {
      actorId: event.actorId,
      tenantId: event.tenantId ?? null,
      action: event.action,
      reason: PLATFORM_FINANCE_AUDIT_REASON,
      target: { outcome: event.outcome, requestId, ...(event.metadata ?? {}) },
      ip: event.ip ?? null,
      userAgent: event.userAgent ? String(event.userAgent).slice(0, 256) : null,
    };
    if (append) {
      await append(data);
    } else {
      // @tenant-reviewed: phase2b-platform-finance-audit (append-only platform audit row)
      await (prisma as any).platformAuditLog.create({ data });
    }
  } catch (err: any) {
    // The error class only: the message may echo values of the statement.
    logger.error(`platform finance audit not recorded (${err?.code ?? err?.name ?? 'error'}); request ${requestId} refused`);
    throw platformAuditUnavailable();
  }
}
