import { Injectable } from '@nestjs/common';
import { hasPlatformLevel } from '../auth/tenant-authority';
import { PLATFORM_FINANCE_AUDIT_REASON, type PlatformFinanceAuditRow } from '../finance/platform-finance-audit';
import type { PlatformReviewAudit } from '../finance/platform-financial-review.controller';
import { AoAccess, type Actor } from './access';
import { namedWrite } from './client';

@Injectable()
export class AoReviewAudit implements PlatformReviewAudit {
  constructor(private readonly access: AoAccess) {}

  async append(user: Actor, row: PlatformFinanceAuditRow) {
    if (
      !hasPlatformLevel(user, 'OPERATOR') ||
      row.actorId !== user.id ||
      row.action !== 'PLATFORM_FINANCIAL_REVIEW_READ' ||
      row.reason !== PLATFORM_FINANCE_AUDIT_REASON
    ) throw new Error('AO_REVIEW_AUDIT_SCOPE');

    // Revalidate the session, platform level and finance grant under locks.
    // AoAccess checks the write lease on both sides of this single insert.
    await this.access.run(user, true, 'finance:read', async (tx) => {
      const n = await namedWrite(
        'audit-platform',
        () => tx.$executeRaw`INSERT INTO platform_audit_logs("actorId","tenantId",action,reason,target,ip,"userAgent")
          VALUES(${user.id},${row.tenantId},${row.action},${row.reason},${JSON.stringify(row.target)}::jsonb,${row.ip},${row.userAgent})`,
      );
      if (n !== 1) throw new Error('AO_REVIEW_AUDIT_COUNT');
    });
  }
}
