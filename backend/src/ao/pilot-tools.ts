// Imported exclusively by the standalone synthetic launcher, before main.
// Never mount this module on the deployment or the AO rehearsal path.
import { Module, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppModule } from '../app.module';
import { AoAccess, Tx } from './access';
import { ToolsRoutes } from './tools';
import { usePilotLayout } from './pilot-layout';
import { MODULE_METADATA } from '@nestjs/common/constants';

export function installPilotTools(instance: string) {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!instance || !process.env.TW_LOCAL_TOKEN || url.host !== '127.0.0.1:54329' ||
      url.pathname !== '/tw_secfix_main' || url.username !== 'tw_secfix' ||
      process.env.UPLOAD_STORAGE_DRIVER !== 'local' || process.env.PORT !== '39125')
    throw new Error('Local synthetic instance required');
  const admission = { kind: "NEW" as const,
    async guard(tx: Tx) {
      const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM public._secfix_marker
        WHERE instance_token=${instance} AND token='tempworks-phase1.0-security-fixture-synthetic-data-only'
        AND current_database()='tw_secfix_main' AND current_user='tw_secfix'
        AND inet_server_addr()='127.0.0.1' AND inet_server_port()=54329
        AND (SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname='public'
        AND tablename IN ('ao_agenda','ao_preferences','ao_catalog','ao_events','ao_contract_files','ao_reopenings')
        AND tableowner=current_user)=6 FOR SHARE`;
      if (rows.length !== 1) throw new ServiceUnavailableException();
      usePilotLayout(tx);
    },
  };
  @Module({
    controllers: [ToolsRoutes],
    providers: [{ provide: AoAccess, inject: [PrismaService],
      useFactory: (db: PrismaService) => new AoAccess(db, admission) }],
  })
  class PilotToolsModule {}
  const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule);
  Module({imports: [...imports, PilotToolsModule]})(AppModule);
}
