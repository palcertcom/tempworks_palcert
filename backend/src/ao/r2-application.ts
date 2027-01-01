import { RecycleRoutes } from './recycle-routes';
import { BackupCompletion, BackupRoutes } from './backup-routes';
import { LocksRoutes } from './locks-routes';
import { BroadcastRoutes } from './broadcast-routes';
import { DirectoryRoutes } from './directory-routes';
import { RoleRoutes } from './role-routes';
import { TenantRoutes } from './tenant-routes';
import { AccountRoutes } from './account-routes';
import { DraftRoutes } from './draft-routes';
import { ConversionRoutes } from './conversion-routes';
import { ApplicantRoutes } from './applicant-routes';
import { MoveRoutes } from './move-routes';
import { PipelineRoutes } from './pipeline-routes';
import { AgencyRoutes } from './agency-routes';
import { PermitRoutes } from './permit-routes';
import { StaffRoutes } from './staff-routes';
import { MoneyRoutes } from './money-routes';
import { DocumentRoutes } from './document-routes';
import { ContractRoutes } from './contract-routes';
import { HistoryRoutes } from './history-routes';
import { ReportRoutes } from './report-routes';
import { FleetRoutes } from './fleet-routes';
import { RequirementRoutes } from './requirement-routes';
import { SettingsRoutes } from './settings-routes';
import { OperationsRoutes } from './operations-routes';
import { CompanyRoutes } from './company-routes';
import { CalendarRoutes } from './calendar-routes';
import { InboxRoutes } from './inbox-routes';
import { R2WriteRoutes, R2Writes } from './write-routes';
// Both AO entry paths require validated physical clients. The ordinary Prisma pool never becomes
// writable here. Only the existing authorized writers get a second pool.
import { Global, Module, ValidationPipe, DynamicModule, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory, ModulesContainer } from '@nestjs/core';
import { AppModule } from '../app.module';
import { AO_LAB_READER } from '../prisma/prisma.module';
import { ManualExpiryScan } from '../compliance/compliance.controller';
import { AoExpiryScan } from './expiry-scan';
import { PlatformReviewAudit } from '../finance/platform-financial-review.controller';
import { AoReviewAudit } from './review-audit';
import { ActivationLinkIssuer } from '../users/users.controller';
import { AoActivationLink } from './activation-link';
import { BackupDownloadAudit } from '../backup/backup.service';
import { AoAccess } from './access';
import { AoAdmission } from './admission';
import { AoApplication } from './application';
import { AoNotes } from './notes';
import { AoSideTables } from './side-tables';
import { GuardedAttendance } from './attendance';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { TenantPrismaService } from '../saas/prisma/tenant-prisma.service';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { ConfidentialLocatorInterceptor } from '../common/interceptors/confidential-locator.interceptor';
import { sanitizeLocators } from '../common/storage/confidential-locators';
import { I18nExceptionFilter } from '../common/i18n/i18n-exception.filter';
import type { AuthConfig } from '../auth/auth-config';
import type { PrismaService } from '../prisma/prisma.service';
import type { Request, Response, NextFunction } from 'express';
import { checkR2 } from './r2';
import { pausedSchedule } from './paused-jobs';
import type { Client } from 'pg';

const suspended = [
  'ContractStatusCron',
  'VersionWatcherService',
  'NotificationsSchedulerService',
  'NotificationEmailWorker',
  'DocumentDigestCron',
  'BackupService',
  'BackupScheduleService',
  'ScheduleExplorer',
  'SchedulerOrchestrator',
];
@Global()
@Module({})
class IsolatedR2 {}

export async function prepareR2(
  c: Client,
  lease: AoAdmission,
  reader: PrismaService,
  writer: PrismaService,
  config: AuthConfig,
) {
  const diagnostics = await checkR2(c, lease.releaseEpoch !== undefined);
  const signature = await reader.$queryRaw<
    any[]
  >`SELECT current_database() AS db,current_setting('transaction_read_only') AS ro,inet_server_addr()::text AS host,inet_server_port() AS port`;
  const expected = (
    await c.query(
      'SELECT current_database() AS db,inet_server_port() AS port,inet_server_addr()::text AS host',
    )
  ).rows[0];
  const [r] = signature;
  if (!r || r.ro !== 'on' || r.host !== expected.host || r.db !== expected.db || r.port !== expected.port)
    throw new Error('AO_READER_TARGET');
  const [w] = await writer.$queryRaw<
    any[]
  >`SELECT current_database() AS db,inet_server_addr()::text AS host,inet_server_port() AS port`;
  if (!w || w.host !== expected.host || w.db !== expected.db || w.port !== expected.port)
    throw new Error('AO_WRITER_TARGET');
  const def = await AoApplication.admit(lease, writer, config);
  const root: DynamicModule = {
    module: IsolatedR2,
    imports: [AppModule],
    controllers: [...def.controllers, R2WriteRoutes, InboxRoutes, CalendarRoutes, CompanyRoutes, OperationsRoutes, SettingsRoutes, RequirementRoutes, FleetRoutes, ReportRoutes, HistoryRoutes, ContractRoutes, DocumentRoutes, MoneyRoutes, StaffRoutes, PermitRoutes, AgencyRoutes, PipelineRoutes, MoveRoutes, ApplicantRoutes, ConversionRoutes, DraftRoutes, AccountRoutes, TenantRoutes, RoleRoutes, DirectoryRoutes, BroadcastRoutes, LocksRoutes, BackupRoutes, RecycleRoutes],
    exports: [AO_LAB_READER, PlatformReviewAudit, ManualExpiryScan, ActivationLinkIssuer, BackupDownloadAudit],
    providers: [
      { provide: AO_LAB_READER, useValue: reader },
      { provide: AoAdmission, useValue: lease },
      { provide: R2Writes, useValue: new R2Writes(writer, lease) },
      { provide: AoAccess, useValue: new AoAccess(writer, lease) },
      { provide: PlatformReviewAudit, useClass: AoReviewAudit },
      { provide: ManualExpiryScan, useClass: AoExpiryScan },
      { provide: ActivationLinkIssuer, useClass: AoActivationLink },
      { provide: BackupCompletion, useValue: new BackupCompletion(writer, lease) },
      { provide: BackupDownloadAudit, useExisting: BackupCompletion },
      AoNotes,
      AoSideTables,
      {
        provide: GuardedAttendance,
        inject: [PilotPrismaAccessor, TenantAuditLogService],
        useFactory: (pilot: PilotPrismaAccessor, audit: TenantAuditLogService) =>
          new GuardedAttendance(writer, pilot, audit, lease),
      },
      PilotPrismaAccessor,
      TenantAuditLogService,
      TenantPrismaService,
      FeatureFlagsService,
    ],
  };
  const app = await NestFactory.create(root, { abortOnError: false, logger: false });
  try {
    const controllers = new Set<string>(),
      seen = new Set<string>();
    for (const mod of app.get(ModulesContainer).values()) {
      for (const ctrl of mod.controllers.values()) controllers.add(String(ctrl.name));
      for (const p of mod.providers.values()) {
        const name = String(p.name);
        if (!suspended.includes(name) || !p.instance) continue;
        for (const hook of ['onModuleInit', 'onApplicationBootstrap'])
          if (typeof (p.instance as any)[hook] === 'function') (p.instance as any)[hook] = () => {};
        if (name === 'BackupScheduleService')
          (p.instance as any).status = pausedSchedule((p.instance as any).status.bind(p.instance));
        seen.add(name);
      }
    }
    if (
      seen.size !== suspended.length ||
      !controllers.has('ToolsRoutes') ||
      !controllers.has('EmployeesController')
    )
      throw Error('AO_MODULE_SET');
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new I18nExceptionFilter());
    app.useGlobalInterceptors(new ConfidentialLocatorInterceptor());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    const qualified = new Set([...def.controllers, R2WriteRoutes, InboxRoutes, CalendarRoutes, CompanyRoutes, OperationsRoutes, SettingsRoutes, RequirementRoutes, FleetRoutes, ReportRoutes, HistoryRoutes, ContractRoutes, DocumentRoutes, MoneyRoutes, StaffRoutes, PermitRoutes, AgencyRoutes, PipelineRoutes, MoveRoutes, ApplicantRoutes, ConversionRoutes, DraftRoutes, AccountRoutes, TenantRoutes, RoleRoutes, DirectoryRoutes, BroadcastRoutes, LocksRoutes, BackupRoutes, RecycleRoutes]);
    app.useGlobalGuards({
      canActivate(context) {
        const req = context.switchToHttp().getRequest<Request>();
        if (context.getClass().name==='ApplicationDraftsController') throw new ServiceUnavailableException('AO_LEGACY_DRAFT');
        if (!['GET', 'HEAD'].includes(req.method) && !qualified.has(context.getClass()))
          throw new ServiceUnavailableException('AO_WRITER_NOT_QUALIFIED');
        return true;
      },
    });
    app.use((req: Request, res: Response, next: NextFunction) => {
      const send = res.json.bind(res);
      res.json = ((body: unknown) => {
        const me = req.method === 'GET' && req.path === '/api/v1/auth/me' && res.statusCode === 200;
        return send(
          sanitizeLocators(
            me && body && typeof body === 'object' ? { ...body, companyTools: 'AO1-S' } : body,
          ),
        );
      }) as typeof res.json;
      if (
        // Preflight continues only to the CORS policy. The controller guard
        // still denies unqualified operations independently of this check.
        !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        !(req.method==='POST' && /^\/api\/v1\/recycle-bin\/[^/]+\/[^/]+\/restore$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/recycle-bin\/[^/]+\/[^/]+$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/backup(?:\/(?:direct-download|legacy-inventory|reconcile|storage-purge|[^/]+\/verify))?$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/backup\/[^/]+$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/logs(?:\/[^/]+)?$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/notifications\/admin\/(?:document-digest\/send-(?:me|all)|maintenance|audit-alert|bulk-job-result|version-updated)$/.test(req.path)) &&
        !(req.method==='PUT' && /^\/api\/v1\/notifications\/admin\/(?:document-digest\/schedule|role-defaults\/[^/]+)$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/users(?:\/bulk-import)?$/.test(req.path)) &&
        !(['DELETE','PATCH'].includes(req.method) && /^\/api\/v1\/users\/[^/]+$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/auth\/(?:activate|reset-password|forgot-password|(?:admin\/reset-password|resend-activation)\/[^/]+)$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/(?:roles|_platform\/admin\/grants|users\/[^/]+\/permissions)$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/roles\/[^/]+$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/(?:roles\/[^/]+|_platform\/admin\/grants\/[^/]+|users\/[^/]+\/permissions\/[^/]+)$/.test(req.path)) &&
        !(req.method==='PUT' && /^\/api\/v1\/users\/[^/]+\/platform-admin-level$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/tenants(?:\/[^/]+\/(?:archive|activate|restore|memberships))?$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/tenants\/[^/]+$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/tenants\/[^/]+(?:\/memberships\/[^/]+)?$/.test(req.path)) &&
        !(req.method==='PUT' && /^\/api\/v1\/tenants\/[^/]+\/memberships\/[^/]+\/role$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/(?:auth\/(?:2fa\/(?:enable|disable)|change-password|switch-tenant)|users\/[^/]+\/(?:photo|unlock|approve|manager-override))$/.test(req.path)) &&
        !(req.method==='PATCH' && ['/api/v1/settings','/api/v1/settings/system-info'].includes(req.path)) &&
        !(req.method==='POST' && req.path==='/api/v1/settings/branding/logo') &&
        !(req.method==='PUT' && req.path==='/api/v1/application-drafts/mine') &&
        !(req.method==='POST' && /^\/api\/v1\/application-drafts\/mine\/(submit|photo|documents)$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/application-drafts\/mine(?:\/photo|\/documents\/[^/]+)?$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/applicants\/(?:bulk-action|[^/]+\/convert)$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/applicants(?:\/delete-requests|\/[^/]+\/(?:approve|reject|convert-to-candidate|delete-request))?$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/applicants\/(?:delete-requests\/[^/]+|[^/]+(?:\/photo|\/status|\/stage|\/agency|\/financial)?)$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/applicants\/[^/]+$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/workflows\/(?:assign-bulk|employee\/[^/]+\/stages\/[^/]+\/approve|assignments\/[^/]+\/advance|progress\/[^/]+\/(?:complete|notes|approve))$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/workflows\/progress\/[^/]+(?:\/flag)?$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/workflows\/(?:(?:candidate|employee)\/[^/]+\/assignments\/[^/]+|notes\/[^/]+)$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/workflows(?:\/[^/]+\/(?:copy|access-users\/[^/]+|stages))?$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/workflows\/(?:[^/]+(?:\/archive|\/stages\/reorder)?|stages\/[^/]+)$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/workflows\/[^/]+(?:\/access-users\/[^/]+)?$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/agencies(?:\/[^/]+\/permission-overrides)?$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/agencies\/[^/]+(?:\/logo)?$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/agencies\/[^/]+(?:\/permission-overrides\/[^/]+)?$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/workflow\/(?:work-permits|visas)$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/workflow\/(?:(?:work-permits|visas)\/[^/]+|employees\/[^/]+\/(?:current-stage|workflow-stage\/[^/]+))$/.test(req.path)) &&
        !(req.method==='POST' && /^\/api\/v1\/employees\/[^/]+\/agency-access$/.test(req.path)) &&
        !(req.method==='PATCH' && /^\/api\/v1\/employees\/[^/]+\/(?:status|photo|agency-access\/[^/]+)$/.test(req.path)) &&
        !(req.method==='DELETE' && /^\/api\/v1\/employees\/[^/]+(?:\/agency-access\/[^/]+)?$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/finance(?:\/[^/]+\/(?:deductions|attachments))?$/.test(req.path)) &&
        !(req.method === 'PATCH' && /^\/api\/v1\/finance\/[^/]+(?:\/status)?$/.test(req.path)) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/finance\/(?:[^/]+(?:\/attachments\/[^/]+)?|deductions\/[^/]+)$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/documents\/(?:upload|bulk-download|type-permissions\/[^/]+\/[^/]+|[^/]+\/(?:renew|verify|revert-verification|archive|unarchive))$/.test(req.path)) &&
        !(['DELETE','PATCH'].includes(req.method) && /^\/api\/v1\/documents\/[^/]+$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/(?:employees\/[^/]+\/contracts(?:\/with-document|\/[^/]+\/end)?|contracts\/settings\/run-status-sweep)$/.test(req.path)) &&
        !(req.method === 'PATCH' && /^\/api\/v1\/employees\/[^/]+\/contracts\/[^/]+(?:\/with-document)?$/.test(req.path)) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/employees\/[^/]+\/contracts\/[^/]+$/.test(req.path)) &&
        !(req.method === 'PUT' && req.path==='/api/v1/contracts/settings/document-types') &&
        !(req.method === 'POST' && /^\/api\/v1\/(?:employees\/[^/]+\/work-history(?:\/[^/]+\/attachments)?|profile-notes\/[^/]+\/attachments)$/.test(req.path)) &&
        !(['PATCH','DELETE'].includes(req.method) && /^\/api\/v1\/employees\/[^/]+\/work-history\/[^/]+$/.test(req.path)) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/(?:employees\/[^/]+\/work-history\/[^/]+|profile-notes)\/attachments\/[^/]+$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/reports(?:\/preview|\/[^/]+\/(?:run|export|share))?$/.test(req.path)) &&
        !(['PUT','DELETE'].includes(req.method) && /^\/api\/v1\/reports\/[^/]+$/.test(req.path)) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/reports\/[^/]+\/share\/[^/]+$/.test(req.path)) &&
        !(req.method === 'PATCH' && /^\/api\/v1\/reports\/[^/]+\/visibility$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/vehicles(?:\/(?:workshops|maintenance\/(?:types|records|records\/[\w-]+\/attachments)|[\w-]+\/(?:drivers|documents)))?$/.test(req.path)) &&
        !(['PATCH','DELETE'].includes(req.method) && /^\/api\/v1\/vehicles\/(?:(?:workshops|maintenance\/(?:types|records)|[\w-]+\/documents)\/)?[\w-]+$/.test(req.path)) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/vehicles\/(?:maintenance\/attachments|[\w-]+\/drivers)\/[\w-]+$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/(job-ads|settings\/(job-types|workflow-stages))$/.test(req.path)) &&
        !(['DELETE','PATCH'].includes(req.method) && /^\/api\/v1\/(job-ads|settings\/(job-types|workflow-stages))\/[\w-]+$/.test(req.path)) &&
        !(req.method === 'POST' && /^\/api\/v1\/settings\/(transaction-types|work-history-event-types|notification-rules|document-types)$/.test(req.path)) &&
        !(['PATCH', 'DELETE'].includes(req.method) && /^\/api\/v1\/settings\/(transaction-types|work-history-event-types|notification-rules|document-types)\/[\w-]+$/.test(req.path)) &&
        !(req.method === 'PATCH' && /^\/api\/v1\/settings\/(vehicle\/[\w-]+|workflow-stages\/reorder)$/.test(req.path)) &&
        !(req.method === 'PUT' && req.path === '/api/v1/settings/notifications/expiry-reminder-days') &&
        !(req.method === 'POST' && ['/api/v1/finance/bulk', '/api/v1/finance/bulk/preview'].includes(req.path)) &&
        !(req.method === 'PUT' && req.path === '/api/v1/document-procurements') &&
        !(req.method === 'PATCH' && /^\/api\/v1\/compliance\/alerts\/[\w-]+$/.test(req.path)) &&
        !(req.method === 'POST' && req.path === '/api/v1/company-profiles') &&
        !(['PATCH', 'DELETE'].includes(req.method) && /^\/api\/v1\/company-profiles\/[\w-]+$/.test(req.path)) &&
        !(
          req.method === 'PATCH' &&
          ['/api/v1/users/profile', '/api/v1/users/me/profile', '/api/v1/users/preferences'].includes(
            req.path,
          )
        ) &&
        !(
          req.method === 'POST' &&
          /^\/api\/v1\/(appointments|profile-notes\/[\w-]+\/reminders|(appointments|profile-notes\/reminders)\/[\w-]+\/(cancel|complete))$/.test(
            req.path,
          )
        ) &&
        !(
          req.method === 'PATCH' &&
          /^\/api\/v1\/(appointments|profile-notes\/reminders)\/[\w-]+$/.test(req.path)
        ) &&
        !(
          req.method === 'POST' &&
          /^\/api\/v1\/notifications\/(mark-all-read|bulk-(delete|mark-read|mark-unread))$/.test(req.path)
        ) &&
        !(
          req.method === 'PATCH' &&
          /^\/api\/v1\/notifications\/(read-all|[\w-]+\/(read|unread))$/.test(req.path)
        ) &&
        !(req.method === 'DELETE' && /^\/api\/v1\/notifications\/[\w-]+$/.test(req.path)) &&
        !(['PATCH', 'PUT'].includes(req.method) && req.path === '/api/v1/notifications/preferences') &&
        !(
          req.method === 'POST' &&
          [
            '/api/v1/workflows/assign',
            '/api/v1/employees',
            '/api/v1/applicants/public/submit',
            '/api/v1/documents/public/upload',
          ].includes(req.path)
        ) &&
        !(req.method === 'PATCH' && /^\/api\/v1\/employees\/[\w-]+$/.test(req.path)) &&
        !/^\/api\/v1\/(?:agencies\/[\w-]+\/manager|applicants\/[\w-]+\/owner|employees\/[\w-]+\/profile-lock|documents\/[\w-]+\/notifications\/mute|auth\/(?:logout|login-v2|login|refresh|2fa\/(?:verify|resend)))$/.test(
          req.path,
        ) &&
        !/^\/api\/v1\/(company-tools\/(?:[a-z]+|purge-archive)|attendance(?:\/[a-zA-Z0-9-]+)*|workflows\/stages\/[a-zA-Z0-9-]+|profile-notes(?:\/[a-zA-Z0-9-]+)?)$/.test(
          req.path,
        )
      ) {
        res.status(503).json({ code: 'AO_WRITER_NOT_QUALIFIED' });
        return;
      }
      next();
    });
    return { app, diagnostics, controllers: [...controllers].sort(), suspended: [...seen].sort() };
  } catch (err) {
    await app.close();
    throw err;
  }
}
