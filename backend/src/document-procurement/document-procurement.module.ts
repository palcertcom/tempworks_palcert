import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { TenantAuditLogModule } from '../saas/audit/tenant-audit-log.module';
import { DocumentProcurementController } from './document-procurement.controller';
import { DocumentProcurementService } from './document-procurement.service';

@Module({
  imports: [PrismaModule, TenantAuditLogModule],
  controllers: [DocumentProcurementController],
  providers: [DocumentProcurementService],
})
export class DocumentProcurementModule {}
