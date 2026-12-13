import {
  Injectable, ForbiddenException, BadRequestException, Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../logs/audit-log.service';
import { ExecuteCleanupDto } from './dto/cleanup.dto';
import { lockAndAssertNoEmployeeHistory } from '../employees/employee-history-protection';
import { assertDestructiveOperationsAllowed } from '../common/destructive-operations-freeze';
import { foreignKeyViolationOf, referencedRecordsConflict } from '../common/errors/referential-integrity';

const REQUIRED_CONFIRM_PHRASE = 'CLEAN DATABASE';

// Roles that survive the cleanup
const PRESERVED_ROLE_NAMES = ['System Admin', 'Super Admin'];

export interface CleanupPreview {
  willRemove: Record<string, number | string>;
  willPreserve: {
    users: number;
    roles: string[];
    agencies: number;
    systemSettings: number;
    workflowStages: number;
    jobTypes: number;
    documentTypes: number;
    permissions: number;
  };
  totalToRemove: number;
}

export interface CleanupResult {
  success: boolean;
  removed: Record<string, number>;
  preserved: Record<string, number>;
  warnings: string[];
  auditLogId?: string;
}

@Injectable()
export class DatabaseCleanupService {
  private readonly logger = new Logger(DatabaseCleanupService.name);

  constructor(
    private prisma: PrismaService,
    private auditLog: AuditLogService,
  ) {}

  // ── Preview ─────────────────────────────────────────────────────────────────

  async preview(): Promise<CleanupPreview> {
    const { preservedUserIds, preservedAgencyIds, preservedRoleIds } = await this.resolvePreservedEntities();

    const [
      applicants, employees, documents, financialRecords, financialAttachments,
      jobAds, agencies, users, roles, notifications, notificationRules,
      complianceAlerts, workPermits, visas, reports, workflowStages,
      employeeWorkflowStages, identifierSequences, auditLogs,
    ] = await Promise.all([
      this.prisma.applicant.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.employee.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.document.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.financialRecord.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.financialRecordAttachment.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.jobAd.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.agency.count({ where: { id: { notIn: preservedAgencyIds } } }), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.user.count({ where: { id: { notIn: preservedUserIds } } }), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.role.count({ where: { id: { notIn: preservedRoleIds } } }), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.notification.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.notificationRule.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.complianceAlert.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.workPermit.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.visa.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.report.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.employeeStage.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.employeeStage.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.identifierSequence.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      this.prisma.auditLog.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
    ]);

    const preservedRoles = await this.prisma.role.findMany({ // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      where: { id: { in: preservedRoleIds } },
      select: { name: true },
    });

    const willRemove: Record<string, number | string> = {
      applicants, employees, documents, financialRecords, financialAttachments,
      jobAds, agencies, users, roles, notifications, notificationRules,
      complianceAlerts, workPermits, visas, reports, employeeWorkflowStages,
      identifierSequences, auditLogs: `${auditLogs} (optional — preserved by default)`,
    };

    const totalToRemove = applicants + employees + documents + financialRecords + financialAttachments
      + jobAds + agencies + users + roles + notifications + notificationRules
      + complianceAlerts + workPermits + visas + reports + employeeWorkflowStages + identifierSequences;

    return {
      willRemove,
      willPreserve: {
        users: preservedUserIds.length,
        roles: preservedRoles.map(r => r.name),
        agencies: preservedAgencyIds.length,
        systemSettings: await this.prisma.systemSetting.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        workflowStages: await this.prisma.stageTemplate.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        jobTypes: await this.prisma.jobType.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        documentTypes: await this.prisma.documentType.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        permissions: await this.prisma.permission.count(), // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      },
      totalToRemove,
    };
  }

  // ── Execute ─────────────────────────────────────────────────────────────────

  async execute(actorId: string, dto: ExecuteCleanupDto): Promise<CleanupResult> {
    if (dto.confirmPhrase !== REQUIRED_CONFIRM_PHRASE) {
      throw new BadRequestException(`Invalid confirmation phrase. You must type exactly: "${REQUIRED_CONFIRM_PHRASE}"`);
    }
    // Doc 100 (F-7): the destructive cleanup can be frozen by the backend (off by default).
    assertDestructiveOperationsAllowed('database-cleanup');

    this.logger.warn(`⚠️  DATABASE CLEANUP initiated by user ${actorId}`);

    const { preservedUserIds, preservedAgencyIds, preservedRoleIds } = await this.resolvePreservedEntities();
    const removed: Record<string, number> = {};
    const warnings: string[] = [];

    try {
      // Doc 100 (F-2): one transaction. The tables holding employee history are
      // locked first and the cleanup is refused (409, nothing removed) when any
      // employee has attendance, contracts or financial records; otherwise every
      // step below commits together (no partial cleanup).
      await this.prisma.$transaction(async (tx) => { // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        await lockAndAssertNoEmployeeHistory(tx);
        // ── Step 1: Delete in dependency order (children before parents) ───────

        // 1. Compliance alerts (FK to documents — must go before documents)
        removed.complianceAlerts = (await tx.complianceAlert.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 2. Notifications (cascade from users, but delete explicitly)
        removed.notifications = (await tx.notification.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 3. Notification rules (standalone)
        removed.notificationRules = (await tx.notificationRule.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 4. Financial attachments (FK to financialRecords)
        removed.financialAttachments = (await tx.financialRecordAttachment.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 5. Financial records
        removed.financialRecords = (await tx.financialRecord.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 6. Document type permissions for non-preserved roles
        removed.documentTypePermissions = (await tx.documentTypePermission.deleteMany({ // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
          where: { roleId: { notIn: preservedRoleIds } },
        })).count;

        // 7. Documents
        removed.documents = (await tx.document.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 8. Work permits (FK to employees)
        removed.workPermits = (await tx.workPermit.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 9. Visas
        removed.visas = (await tx.visa.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 10. Employee workflow stages (FK to employees)
        removed.employeeWorkflowStages = (await tx.employeeStage.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 11. Employees
        removed.employees = (await tx.employee.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 12. Applicant agency history (cascade from applicants, explicit for count)
        removed.applicantAgencyHistory = (await tx.applicantAgencyHistory.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 13. Applicant financial profiles (cascade from applicants)
        removed.applicantFinancialProfiles = (await tx.applicantFinancialProfile.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 14. Applicants
        removed.applicants = (await tx.applicant.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 15. Job ads (after applicants since applicants have FK to job_ads)
        removed.jobAds = (await tx.jobAd.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 16. Reports (cascades filters/columns/sorting)
        removed.reportFilters = (await tx.reportFilter.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        removed.reportColumns = (await tx.reportColumn.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        removed.reportSorting = (await tx.reportSorting.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        removed.reports = (await tx.report.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 17. Non-preserved users
        removed.users = (await tx.user.deleteMany({ where: { id: { notIn: preservedUserIds } } })).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 18. Non-preserved agencies
        // First null out any preserved-user agency references that may now be invalid
        // (preserved users' agencies are in preservedAgencyIds so this is safe)
        removed.agencies = (await tx.agency.deleteMany({ where: { id: { notIn: preservedAgencyIds } } })).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 19. Non-preserved roles (role_permissions cascade)
        // Phase 7A-RBAC (D-07 / P6): history rows and the grant removal commit
        // together, under the shared role-permission lock.
        removed.rolePermissions = await (async () => { // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('tempworks:role-permissions', 0))`; // @tenant-reviewed: phase7a-rbac global role-permission lock (no tenant data)
          const grants = await tx.rolePermission.findMany({ where: { roleId: { notIn: preservedRoleIds } }, select: { roleId: true, permissionId: true, role: { select: { name: true } }, permission: { select: { name: true } } } }); // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
          if (grants.length) {
            await tx.rolePermissionChange.createMany({ // @tenant-reviewed: phase7a-rbac global role-permission history
              data: grants.map((g) => ({ roleId: g.roleId, roleName: g.role.name, permissionId: g.permissionId, permissionName: g.permission.name, operation: 'REVOKE', previousState: 'GRANTED', newState: 'ABSENT', source: 'ROLE_HARD_DELETE', actorId: actorId ?? null })),
            });
          }
          return (await tx.rolePermission.deleteMany({ where: { roleId: { notIn: preservedRoleIds } } })).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
        })();
        removed.roles = (await tx.role.deleteMany({ where: { id: { notIn: preservedRoleIds } } })).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 20. Identifier sequences (reset counters)
        removed.identifierSequences = (await tx.identifierSequence.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)

        // 21. Audit logs (optional)
        if (dto.clearAuditLogs) {
          removed.auditLogs = (await tx.auditLog.deleteMany({})).count; // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
          warnings.push('Audit logs were cleared as requested.');
        } else {
          warnings.push('Audit logs were preserved (clearAuditLogs was false).');
        }

      }, { maxWait: 15_000, timeout: 600_000 });

      // ── Step 2: Audit log the cleanup ─────────────────────────────────────
      // Only log if audit logs weren't cleared, or log before clearing
      const totalRemoved = Object.values(removed)
        .filter(v => typeof v === 'number')
        .reduce((s: number, n) => s + (n as number), 0);

      await this.auditLog.log({
        userId: actorId,
        action: 'DATABASE_CLEANUP',
        entity: 'SYSTEM',
        entityId: 'database',
        changes: {
          removed,
          preserved: { userIds: preservedUserIds, agencyIds: preservedAgencyIds, roleIds: preservedRoleIds },
          reason: dto.reason ?? null,
          totalRemoved,
        },
      }).catch(() => {});

      this.logger.warn(`✅  DATABASE CLEANUP complete. ${totalRemoved} records removed by user ${actorId}`);

      return {
        success: true,
        removed,
        preserved: {
          users: preservedUserIds.length,
          agencies: preservedAgencyIds.length,
          roles: preservedRoleIds.length,
        },
        warnings,
      };
    } catch (err) {
      this.logger.error('DATABASE CLEANUP FAILED', err);
      // Doc 100 (F-3): a foreign-key refusal is a business conflict (409); the transaction rolled back.
      if (foreignKeyViolationOf(err)) throw referencedRecordsConflict();
      throw err;
    }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private async resolvePreservedEntities() {
    const preservedRoles = await this.prisma.role.findMany({ // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      where: { name: { in: PRESERVED_ROLE_NAMES } },
      select: { id: true },
    });
    const preservedRoleIds = preservedRoles.map(r => r.id);

    // Preserve users whose current (non-deleted) role is a preserved role
    const preservedUsers = await this.prisma.user.findMany({ // @tenant-reviewed: phase211-excluded-platform (System Admin global cleanup)
      where: { roleId: { in: preservedRoleIds } },
      select: { id: true, agencyId: true },
    });
    const preservedUserIds = preservedUsers.map(u => u.id);
    const preservedAgencyIds = [...new Set(preservedUsers.map(u => u.agencyId))];

    return { preservedUserIds, preservedAgencyIds, preservedRoleIds };
  }
}
