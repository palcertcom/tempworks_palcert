// Ordinary entry for AO-1. There is no option to inject a runtime client or
// revision. Approval is a separate operator action, never a startup write.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { Client } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { resolvePoolSsl } from '../../prisma/pg-ssl';
import type { AuthConfig } from '../auth/auth-config';
import { AoAdmission, layoutManifest, schemaId, verifyAoSchema } from './admission';
import { catalogDigest, catalog, hash } from './catalog';
import { fencedClient } from './client';
import { projectFields } from './legacy-fields';
import { compareDiagnostics } from './r2';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DocumentDigestCron } from '../notifications/document-digest.cron';
import { cutoff, AoMailDelivery } from './mail-delivery';
import { prepareR2 } from './r2-application';

const dist = join(__dirname, '../..');
const approved = JSON.parse(readFileSync('prisma/release/ao/tier-s.lock.json', 'utf8'));
export function releaseRevision() {
  const digest = createHash('sha256');
  function include(name: string, data: Buffer) {
    digest.update(JSON.stringify([name, data.length])).update(data);
  }
  function tree(path: string) {
    for (const file of readdirSync(join(dist, path), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const name = path + '/' + file.name;
      if (file.isDirectory()) tree(name);
      else if (!file.isFile()) throw Error('AO_BUILD_FILE');
      else if (!name.endsWith('.map') && !name.endsWith('.d.ts'))
        include(name, readFileSync(join(dist, name)));
    }
  }
  for (const path of ['src', 'prisma', 'ao-clients']) tree(path);
  include('package-lock.json', readFileSync('package-lock.json'));
  return digest.digest('hex');
}

function load(name: string, expected: string) {
  const dir = join(dist, 'ao-clients', name);
  if (hash(readFileSync(join(dir, 'schema.prisma'), 'utf8')) !== expected) throw Error('AO_BUILD_CLIENT');
  return require(dir).PrismaClient;
}
export function connectionFor(url: string) {
  const u = new URL(url);
  const local = u.hostname === '127.0.0.1' && /^\/ao_lab_(16|18)$/.test(u.pathname) && !!u.port;
  if (
    !/^postgres(ql)?:$/.test(u.protocol) ||
    !u.hostname ||
    !u.username ||
    !u.pathname.slice(1) ||
    u.hash ||
    u.search !== (local ? '?sslmode=disable' : '?sslmode=verify-full')
  )
    throw Error('AO_CONNECTION');
  const ssl = resolvePoolSsl(url);
  // Do not let URL parameters override pool options or TLS verification.
  u.search = '';
  return { connectionString: u.href, ssl, connectionTimeoutMillis: 5000 };
}
export async function startRelease(control: Client, keys: string[], config: AuthConfig) {
  compareDiagnostics(keys);
  const base = connectionFor(process.env.DATABASE_URL ?? '');
  const signature = await verifyAoSchema(control, true);
  const epoch = (
    await control.query(`SELECT epoch,"approvedBuildRevisions" revisions,
    "schemaReleaseId" schema,"manifestSha256" digest,"buildKinds" kinds,"approvedBy" actor
    FROM public.release_compatibility_epochs ORDER BY "approvedAt" DESC, epoch DESC LIMIT 1`)
  ).rows[0];
  const revision = releaseRevision();
  if (
    !epoch ||
    !/^[A-Za-z0-9_-]{1,48}$/.test(epoch.epoch) ||
    !epoch.actor?.trim() ||
    epoch.schema !== schemaId ||
    epoch.digest !== layoutManifest(signature) ||
    epoch.revisions?.length !== 1 ||
    epoch.revisions[0] !== revision ||
    epoch.kinds?.length !== 1 ||
    epoch.kinds[0] !== 'NEW'
  )
    throw Error('AO_REFUSED_BUILD');
  const Native = load('generated-ao-client', approved.application);
  const Read = load('read-client', 'b3613621664efe839e37094c3813f1119b20ccba90b8793fc7f819962368d46d');
  const prefix = 'tw:' + epoch.epoch + ':';
  const lock = new Client({ ...base, application_name: prefix + 'lease', options: '-c search_path=public' });
  const lease = new AoAdmission(lock, 'NEW', revision, epoch.epoch);
  const connection = {
    ...base,
    max: 2,
    application_name: prefix + 'pool',
    options: '-c timezone=UTC -c search_path=public',
  };
  const reader = new Read({
    adapter: new PrismaPg({
      ...connection,
      options: connection.options + ' -c default_transaction_read_only=on',
    }),
  });
  const writer = fencedClient(Native, connection);
  let app: Awaited<ReturnType<typeof prepareR2>>['app'] | undefined;
  let delivery: AoMailDelivery | undefined;
  let closing: Promise<unknown> | undefined;
  function drain() {
    return (closing ??= (async () => {
      await delivery?.stop();
      await Promise.allSettled([reader.$disconnect(), writer.$disconnect()]);
      await lease.stop();
    })());
  }
  try {
    await lock.connect();
    const result = await prepareR2(control, lease, projectFields(reader), writer, config);
    app = result.app;
    if (result.diagnostics.resolved !== keys.length || catalogDigest(await catalog(control)) !== signature)
      throw Error('AO_CONCURRENT_DRIFT');
    // Shut down Nest before releasing the writer lease.
    const server = app.getHttpServer();
    // A fixed operator-selected UTC boundary survives restarts. Do not replay
    // pre-cutover mail, start a second scheduler or dispatch on recovery builds.
    const from = cutoff(process.env.TW_MAIL_FROM_UTC);
    const mail = app.get(EmailService);
    if (from) {
      if (!mail.configured) console.warn('TW_MAIL_WORKER_INACTIVE', 'PROVIDER_NOT_CONFIGURED');
      delivery = new AoMailDelivery(
        writer,
        lease,
        app.get(NotificationsService),
        mail,
        from,
        app.get(DocumentDigestCron),
      );
      server.once('listening', () => delivery.start());
    } else {
      console.warn('TW_MAIL_WORKER_INACTIVE', 'CUTOFF_REQUIRED');
    }
    server.once('close', () => void drain());
    const stop = () => {
      if (!closing) void app?.close().finally(drain);
    };
    lock.once('error', stop);
    lock.once('end', stop);
    return {
      app,
      diagnostics: result.diagnostics,
      close: async () => {
        try {
          await app?.close();
        } finally {
          await drain();
        }
      },
    };
  } catch (e) {
    try {
      await app?.close();
    } finally {
      await drain();
    }
    throw e;
  }
}
