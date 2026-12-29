// Programmatic entry for a forked, disposable compatibility rehearsal.
// No flag, environment switch or client module path in the release entry.
import { Client } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import type { AuthConfig } from '../auth/auth-config';
import { applicationClient } from './client';
import { AoAdmission } from './admission';
import { prepareR2 } from './r2-application';
import { projectFields } from './legacy-fields';
export interface RehearsalClients {
  NativeClient: any;
  ReadClient: any;
}
export async function startRehearsal({ NativeClient, ReadClient }: RehearsalClients, config: AuthConfig) {
  const url = process.env.DATABASE_URL ?? '';
  const match =
    /^postgresql:\/\/postgres:[\w-]{24}@127\.0\.0\.1:\d{1,5}\/ao_lab_(16|18)\?sslmode=disable$/.exec(url);
  if (!match || !process.send || !process.connected || process.env.PORT !== '0')
    throw Error('AO_REHEARSAL_TARGET');
  const revision = 'ao1-lab-' + match[1] + '-NEW';
  const connection = { connectionString: url, application_name: 'tw:one:pool' };
  const control = new Client(connection);
  const lock = new Client({ ...connection, application_name: 'tw:one:lease' });
  const lease = new AoAdmission(lock, 'NEW', revision);
  const writer = applicationClient(NativeClient, url, 'one');
  const reader = new ReadClient({
    adapter: new PrismaPg({ ...connection, options: '-c default_transaction_read_only=on' }),
  });
  let app: Awaited<ReturnType<typeof prepareR2>>['app'] | undefined;
  async function close() {
    try {
      await app?.close();
    } finally {
      await Promise.all([reader.$disconnect(), writer.$disconnect(), lease.stop(), control.end()]);
    }
  }
  try {
    await control.connect();
    await lock.connect();
    const result = await prepareR2(control, lease, projectFields(reader), writer, config);
    app = result.app;
    await app.listen(0, '127.0.0.1');
    return {
      origin: await app.getUrl(),
      diagnostics: result.diagnostics,
      controllers: result.controllers,
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}
