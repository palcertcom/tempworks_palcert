// No environment override. An AO build needs a
// verified native catalog AND both migration histories before it can listen.
import { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { catalog, catalogDigest, hash } from './catalog';

export type Kind = 'NEW' | 'CRB';
type Tx = Prisma.TransactionClient;
export const schemaId = 'AO1-S';
const key = 'tw:ao1:writer-generation';
const check = (condition: unknown, why: string) => {
  if (!condition) throw new Error('AO_REFUSED_' + why);
};
const read = (file: string) => readFileSync(join(process.cwd(), 'prisma/release', file), 'utf8');
const lock = JSON.parse(read('ao/tier-s.lock.json'));
const extra = read('ao/extensions/lock.json');
const extension = JSON.parse(extra);
const spec = read('ao/ao-spec.json');
export const manifestHash = hash(
  JSON.stringify([
    schemaId,
    lock.application,
    lock.descriptors,
    hash(spec),
    hash(extra),
    lock['16'].post,
    lock['18'].post,
  ]),
);
const historical = JSON.parse(read('release-manifest.json')).historical;
const newest = `SELECT epoch,"approvedBuildRevisions","buildKinds","schemaReleaseId","manifestSha256"
 FROM release_compatibility_epochs ORDER BY "approvedAt" DESC,epoch DESC LIMIT 1`;

// Exact PG18 synthetic reproduction of the reviewed 24-table layout.
// Pin all catalog entries (including attnum). Never learn a digest from a target.
// A distinct manifest prevents authorization for one layout crossing to the other.
export const ordered18 = Object.freeze({
  pre: '2f074b885e03eda2fb652fdf14d467c0ba860aef701cdf3dd2d383f88b65304e',
  base: '3ad950d3c2a5090a6b395d56e42906cd570ee8e86fba3703f1d4284fad02f528',
  post: '1afab6a96d70b742e787e9158c580692b2b946cf54b3bbcea0d4b4818bede7c2',
});
// Independent PG18 synthetic layout with the managed owner, one legacy gap
// and six fast defaults. No catalog attributes are normalized or ignored.
export const managed18 = Object.freeze({
  pre: '085b25b4f9501b22203e647d12c9a1b2dd5d0ad4ca7af3b3fd5bbb152104c2ea',
  base: '66ea6a8bcc0827d3d666ec87375438b652f877e74eda8870820ee1b12619909a',
  post: '816477f8573aafcc1425824f436d0e28a3967efbb1ad49f76cff2c2168a1aa70',
});
export function layoutManifest(signature: string): string {
  if (signature === managed18.post) return hash(JSON.stringify([manifestHash, 'managed-18', managed18]));
  if (signature === ordered18.post) return hash(JSON.stringify([manifestHash, 'ordered-18', ordered18]));
  if (signature === extension['16'].post || signature === extension['18'].post) return manifestHash;
  throw new Error('AO_REFUSED_CATALOG');
}

export async function verifyAoSchema(c: Client, release = false) {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await c.query("SET LOCAL statement_timeout='15s'");
    await c.query("SET LOCAL lock_timeout='2s'");
    await c.query('SET LOCAL search_path=public');
    const { major, db, local } = (
      await c.query(`SELECT current_setting('server_version_num')::int/10000 major,
     current_database() db,inet_server_addr()=inet '127.0.0.1' AS local`)
    ).rows[0];
    const fixture = local && db === 'ao_lab_' + major;
    const secure =
      release &&
      !local &&
      !db.startsWith('ao_lab_') &&
      (await c.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]?.ssl === true;
    check((fixture || secure) && [16, 18].includes(major), 'TARGET');
    check(
      hash(spec) === lock.spec &&
        hash(read('ao/tier-s.prisma')) === lock.prisma &&
        hash(read('ao/application.prisma')) === lock.application,
      'SPEC',
    );
    const actual = catalogDigest(await catalog(c));
    const layout = major === 18 ? [ordered18, managed18].find((entry) => entry.post === actual) : undefined;
    check(layout || actual === extension[major].post, 'CATALOG');
    const expectedBase = layout?.base ?? lock[major].post;
    check(hash(read('ao/extensions/004-customer.sql')) === extension[major].sql, 'EXTENSION');
    const history = (
      await c.query('SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations')
    ).rows;
    check(
      history.length === 13 &&
        historical.length === 13 &&
        historical.every((h) =>
          history.some(
            (x) =>
              x.migration_name === h.name && x.checksum === h.checksum && x.finished_at && !x.rolled_back_at,
          ),
        ),
      'LEGACY',
    );
    const ao = (await c.query('SELECT * FROM release_migration_history ORDER BY "migrationName"')).rows;
    check(
      ao.length === 4 &&
        ao[3].id === 'extensions/004-customer.sql' &&
        ao[3].id === ao[3].migrationName &&
        ao[3].releaseId === schemaId &&
        ao[3].status === 'APPLIED' &&
        ao[3].finishedAt &&
        ao[3].finishedAt >= ao[3].startedAt &&
        ao[3].statementCount === extension[major].count &&
        (fixture ? ao[3].executedBy === 'lab' : !!ao[3].executedBy?.trim() && ao[3].executedBy !== 'lab') &&
        ao[3].specSha256 === hash(extra) &&
        ao[3].sqlSha256 === extension[major].sql &&
        ao[3].gateEvidenceSha256 === expectedBase &&
        lock.descriptors.every((s, i) => {
          const r = ao[i];
          return (
            r.status === 'APPLIED' &&
            r.releaseId === schemaId &&
            r.migrationName === s.file &&
            r.id === s.file &&
            r.sqlSha256 === s.hash &&
            hash(read('ao/' + s.file)) === s.hash &&
            r.statementCount === s.count &&
            r.specSha256 === lock.spec &&
            r.finishedAt &&
            r.finishedAt >= r.startedAt &&
            r.executedBy &&
            /^[a-f0-9]{64}$/.test(r.gateEvidenceSha256) &&
            r.gateEvidenceSha256 === ao[0].gateEvidenceSha256
          );
        }),
      'AO_HISTORY',
    );
    return actual;
  } finally {
    await c.query('ROLLBACK');
  }
}

// One process at a time in this rehearsal. Drain requests before releasing
// the lease. Every mutation takes the same generation fence in its own tx.
export class AoAdmission {
  private live = false;
  private approvedManifest: string;
  private epoch: string;
  private pid: number;
  constructor(
    private readonly client: Client,
    readonly kind: Kind,
    private readonly revision: string,
    readonly releaseEpoch?: string,
  ) {
    client.on('error', () => {
      this.live = false;
    });
    client.on('end', () => {
      this.live = false;
    });
  }
  async start() {
    const c = this.client;
    const signature = await verifyAoSchema(c, this.releaseEpoch !== undefined);
    check(!this.live, 'DUPLICATE');
    const lease = (
      await c.query('SELECT pg_backend_pid() pid,pg_try_advisory_lock(hashtextextended($1,0)) ok', [key])
    ).rows[0];
    check(lease.ok, 'OVERLAP');
    this.pid = lease.pid;
    const r = (await c.query(newest)).rows[0];
    check(
      r &&
        (this.releaseEpoch === undefined || this.releaseEpoch === r.epoch) &&
        r.schemaReleaseId === schemaId &&
        r.manifestSha256 === layoutManifest(signature) &&
        r.approvedBuildRevisions.length === 1 &&
        r.approvedBuildRevisions[0] === this.revision &&
        r.buildKinds.length === 1 &&
        r.buildKinds[0] === this.kind,
      'BUILD',
    );
    this.approvedManifest = r.manifestSha256;
    this.epoch = r.epoch;
    this.live = true;
    return signature;
  }
  async guard(tx: Tx, write: boolean) {
    if (!this.live) throw new ServiceUnavailableException('AO_LEASE');
    const state = await tx.$queryRaw<any[]>`
    SELECT e.epoch,e."manifestSha256",e."approvedBuildRevisions",e."buildKinds",e."schemaReleaseId",
       (SELECT action FROM release_control_events WHERE epoch=e.epoch AND action IN ('WRITES_ENABLED','WRITES_DISABLED','RECOVERY')
         ORDER BY "at" DESC,id DESC LIMIT 1) AS action,
       EXISTS(SELECT 1 FROM pg_locks WHERE pid=${this.pid} AND locktype='advisory' AND granted AND mode='ExclusiveLock'
         AND classid=(hashtextextended(${key},0)>>32)::int::oid AND objid=(hashtextextended(${key},0)&4294967295)::oid AND objsubid=1) AS leased,
       EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user
        AND backend_type='client backend' AND application_name NOT IN (${'tw:' + this.epoch + ':pool'},${'tw:' + this.epoch + ':lease'})) AS unknown
      FROM release_compatibility_epochs e ORDER BY e."approvedAt" DESC,e.epoch DESC LIMIT 1 FOR SHARE`;
    const r = state[0];
    if (
      !this.live ||
      !r?.leased ||
      r.epoch !== this.epoch ||
      r.manifestSha256 !== this.approvedManifest ||
      r.schemaReleaseId !== schemaId ||
      r.approvedBuildRevisions.length !== 1 ||
      r.approvedBuildRevisions[0] !== this.revision ||
      r.buildKinds.length !== 1 ||
      r.buildKinds[0] !== this.kind
    )
      throw new ServiceUnavailableException('AO_STALE');
    if (write && (r.unknown || r.action !== 'WRITES_ENABLED'))
      throw new ServiceUnavailableException('AO_CLOSED');
  }
  async stop() {
    this.live = false;
    await this.client.end();
  }
}
