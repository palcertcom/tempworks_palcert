import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { ManualExpiryScan } from '../compliance/compliance.controller';
import { Actor, AoAccess } from './access';
import { authorize } from './document-lifecycle';
import { documentCommand } from './fence';
import { audit, hr } from './options';

type Candidate = {
  id: string; tenantId: string | null; entityId: string; entityType: string;
  documentTypeId: string; expiryDate: Date;
};

@Injectable()
export class AoExpiryScan implements ManualExpiryScan {
  constructor(private readonly access: AoAccess) {}

  generate(user: Actor) {
    return this.access.run(user, true, 'compliance:read', async (tx) => {
      const now = new Date();
      // Serialize concurrent scans in document order. Under READ COMMITTED
      // the subsequent lookup sees an alert committed while we waited.
      const candidates = await tx.$queryRaw<Candidate[]>`
        SELECT d.id,d."tenantId",d."entityId",d."entityType"::text AS "entityType",d."documentTypeId",d."expiryDate"
        FROM documents d JOIN document_types t ON t.id=d."documentTypeId"
        WHERE (d."tenantId"=${user.tenantId} OR d."tenantId" IS NULL)
          AND d."deletedAt" IS NULL AND d."archivedAt" IS NULL AND t."deletedAt" IS NULL
          AND d."expiryDate" >= ${now}
          AND d."expiryDate" <= ${now}::timestamp + GREATEST(30,COALESCE(t."renewalPeriodDays",30)) * interval '1 day'
        ORDER BY d.id FOR UPDATE OF d`;
      let created = 0;
      let total = 0;
      for (const doc of candidates) {
        let type;
        try {
          // Recheck owner, agency, document capability and type visibility.
          // Platform operators also write only in the selected tenant.
          type = await authorize(tx, user, doc, 'download');
        } catch (error) {
          if (error instanceof NotFoundException || error instanceof ForbiddenException) continue;
          throw error;
        }
        total++;
        const days = Math.floor((doc.expiryDate.getTime() - now.getTime()) / 86400000);
        if (days > Math.max(1, type.renewalPeriodDays ?? 30)) continue;
        const existing = await tx.complianceAlert.findFirst({
          where: {
            documentId: doc.id, alertType: 'DOCUMENT_EXPIRY', status: { in: ['OPEN', 'ACKNOWLEDGED'] },
            OR: [{ tenantId: user.tenantId }, { tenantId: null }],
          },
          select: { id: true },
        });
        if (existing) continue;
        await documentCommand(tx, user.tenantId, doc.id, 'complianceAlert', 'create', {
          data: {
            documentId: doc.id, tenantId: user.tenantId, entityId: doc.entityId, entityType: doc.entityType,
            alertType: 'DOCUMENT_EXPIRY', severity: days <= 7 ? 'CRITICAL' : days <= 14 ? 'HIGH' : 'MEDIUM',
            status: 'OPEN', dueDate: doc.expiryDate, message: 'Document expires in ' + days + ' days',
          },
        });
        await audit(tx, user, 'GENERATE_DOCUMENT_EXPIRY_ALERT', doc.id);
        created++;
      }
      return { message: 'Generated ' + created + ' new compliance alerts', total };
    }, [...hr, 'Compliance Officer'], 'ReadCommitted');
  }
}
