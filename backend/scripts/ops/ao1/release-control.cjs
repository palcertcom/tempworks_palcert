// Explicit single-service operator command. Never loaded by startup, a job or the request path.
// Run in the live Web Service console after confirming a single active deployment.
const { Client } = require('pg');
const { createHash, randomUUID } = require('node:crypto');
const commit = '019ffc0c0ece7b4e08d6677097716c15dd8d1fcc';
const revision = 'c3f33b3824cc8795d8cac02463bed5f40f2e0cff95436f6878bd6047e1936279';
const proof = '526a5acd536e3a92fabcc7337e4964ae94f218a0b3052952f51e767e22e474aa';
const check = (ok, code) => {
  if (!ok) throw Error('CONTROL_' + code);
};
const hash = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
async function run() {
  const [mode, actor, platform, ...rest] = process.argv.slice(2),
    env = process.env;
  check(['check', 'open', 'close'].includes(mode) && !rest.length, 'MODE');
  const action = mode === 'open' ? 'WRITES_ENABLED' : 'WRITES_DISABLED';
  if (mode !== 'check')
    check(/^[a-zA-Z0-9_.-]{3,80}$/.test(actor || '') && platform === 'confirmed-single-live-web', 'PLATFORM');
  check(
    (env.AO1_SERVICE_COMMIT || '')
      .trim()
      .toLowerCase()
      .replace(/^sha1:/, '') === commit,
    'COMMIT',
  );
  check(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && env.DATABASE_CA_CERT, 'TLS');
  const u = new URL(env.DATABASE_URL);
  check(
    /^postgres(ql)?:$/.test(u.protocol) &&
      u.username === 'doadmin' &&
      u.password &&
      !u.hash &&
      u.host + u.pathname === env.AO1_EXPECTED_TARGET &&
      [...u.searchParams.keys()].every((k) => k === 'sslmode'),
    'TARGET',
  );
  u.search = '';
  const { verifyAoSchema, managed18, layoutManifest } = require(process.cwd() + '/dist/src/ao/admission');
  const { releaseRevision } = require(process.cwd() + '/dist/src/ao/release');
  check(releaseRevision() === revision, 'BUILD');
  const client = new Client({
    connectionString: u.href,
    application_name: 'ao1-release-control',
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    options: '-c search_path=public -c lock_timeout=2000',
    ssl: { ca: env.DATABASE_CA_CERT.replace(/\\n/g, '\n'), rejectUnauthorized: true },
  });
  const rows = async (q, v) => (await client.query(q, v)).rows;
  const one = async (q, v) => {
    const a = await rows(q, v);
    check(a.length === 1, 'CARDINALITY');
    return a[0];
  };
  try {
    await client.connect();
    check(client.connection.stream.authorized === true, 'CERT');
    check((await verifyAoSchema(client, true)) === managed18.post, 'SCHEMA');
    const manifest = layoutManifest(managed18.post);
    const e = await one('SELECT * FROM public.release_compatibility_epochs');
    const epoch = e.epoch;
    check(
      /^ao1_[a-f0-9]{32}$/.test(epoch) &&
        e.schemaReleaseId === 'AO1-S' &&
        e.manifestSha256 === manifest &&
        e.buildKinds.length === 1 &&
        e.buildKinds[0] === 'NEW' &&
        e.approvedBuildRevisions.length === 1 &&
        e.approvedBuildRevisions[0] === revision,
      'EPOCH',
    );
    const activity = async () => {
      await rows('SELECT pg_stat_clear_snapshot()');
      const q =
        await rows(`SELECT a.pid,a.application_name AS name,a.backend_type AS kind,a.usename AS owner,a.state,
      a.usename <> current_user AS "foreign",r.rolsuper AS privileged,r.rolreplication AS replication,
      a.backend_xid IS NULL AND a.xact_start IS NULL AS "noXact",
      EXISTS(SELECT FROM pg_locks WHERE pid=a.pid) AS locked,
      EXISTS(SELECT FROM pg_locks WHERE pid=a.pid AND locktype='advisory' AND granted AND mode='ExclusiveLock'
       AND classid=(hashtextextended('tw:ao1:writer-generation',0)>>32)::int::oid
       AND objid=(hashtextextended('tw:ao1:writer-generation',0)&4294967295)::oid AND objsubid=1) AS leased
      FROM pg_stat_activity a LEFT JOIN pg_roles r ON r.oid=a.usesysid
      WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND a.backend_type IS DISTINCT FROM 'autovacuum worker'`);
      const meta =
        await one(`SELECT (SELECT count(*)::int FROM pg_prepared_xacts WHERE database=current_database()) prepared,
      18 AS major,NOT EXISTS(SELECT FROM pg_extension WHERE extname='pg_cron') AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='cron') AS "noCron"`);
      const prefix = 'tw:' + epoch + ':';
      const app = (r) => r.kind === 'client backend' && r.foreign === false;
      const lease = q.filter((r) => app(r) && r.name === prefix + 'lease' && r.leased);
      const others = q.filter(
        (r) => !lease.includes(r) && !(app(r) && r.name === prefix + 'pool' && !r.leased),
      );
      const { classifyDrain } = await import(process.cwd() + '/scripts/ops/ao1/drain.mjs');
      const remaining = classifyDrain(
        (others.length ? others : [{ pid: null }]).map((r) => ({ ...r, ...meta })),
        'managed-18',
      );
      check(lease.length === 1, 'LEASE');
      check(remaining.clear, 'OTHER_SESSIONS');
      return lease[0].pid;
    };
    const initial = mode === 'close' ? null : await activity();
    if (mode === 'open') {
      const health = await fetch('http://127.0.0.1:' + Number(env.PORT || 8080) + '/api/v1/auth/me', {
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      check(health.status === 401, 'WEB');
    }
    await rows(mode === 'check' ? 'BEGIN READ ONLY' : 'BEGIN READ WRITE');
    if (mode !== 'check')
      await rows(
        'LOCK TABLE public.release_compatibility_epochs, public.release_control_events IN SHARE ROW EXCLUSIVE MODE NOWAIT',
      );
    check(hash(await one('SELECT * FROM public.release_compatibility_epochs')) === hash(e), 'CHANGED');
    const history = await rows(
      'SELECT *, "at"<=clock_timestamp() AS valid FROM public.release_control_events ORDER BY "at", id',
    );
    const first = history[0],
      last = history.at(-1);
    check(
      first?.epoch === epoch &&
        first.action === 'WRITES_DISABLED' &&
        first.actor === e.approvedBy &&
        first.detail?.proof === proof &&
        first.valid &&
        first.evidenceSha256 ===
          (
            await one(
              'SELECT "gateEvidenceSha256" FROM public.release_migration_history ORDER BY "migrationName" LIMIT 1',
            )
          ).gateEvidenceSha256,
      'INITIAL_CONTROL',
    );
    for (let i = 1; i < history.length; i++) {
      const h = history[i];
      check(
        h.valid &&
          h.epoch === epoch &&
          h.action === (i % 2 ? 'WRITES_ENABLED' : 'WRITES_DISABLED') &&
          h.detail?.previous === history[i - 1].id &&
          h.detail.revision === revision &&
          h.evidenceSha256 ===
            hash([
              epoch,
              h.actor,
              h.action,
              h.detail.previous,
              revision,
              commit,
              h.detail.lease,
              h.detail.platform,
            ]),
        'CONTROL_HISTORY',
      );
    }
    if (mode !== 'close') check(initial === (await activity()), 'LEASE_CHANGED');
    if (mode === 'check' || last.action === action) {
      await rows('ROLLBACK');
      return { action: last.action, changed: false };
    }
    const detail = { revision, commit, previous: last.id, platform, lease: initial, proof };
    const evidence = hash([epoch, actor, action, last.id, revision, commit, initial, platform]);
    const id = randomUUID();
    await rows(
      `INSERT INTO public.release_control_events(id,epoch,action,actor,"at","evidenceSha256",detail)
    VALUES($1,$2,$3,$4,clock_timestamp(),$5,$6)`,
      [id, epoch, action, actor, evidence, detail],
    );
    check(
      (await one('SELECT id FROM public.release_control_events ORDER BY "at" DESC,id DESC LIMIT 1')).id ===
        id,
      'ORDER',
    );
    if (mode === 'open') check(initial === (await activity()), 'LEASE_CHANGED');
    await rows('COMMIT');
    check(
      (await one('SELECT id FROM public.release_control_events ORDER BY "at" DESC,id DESC LIMIT 1')).id ===
        id,
      'RECHECK',
    );
    return { action, changed: true };
  } finally {
    await client.end().catch(() => {});
  }
}
run()
  .then((r) => console.log('AO1_CONTROL', JSON.stringify(r)))
  .catch((e) => {
    console.error(
      'AO1_CONTROL_STOP',
      /^(CONTROL_|AO_REFUSED_)[A-Z_]+$/.test(e.message) ? e.message : 'CHECK_STATE_BEFORE_RETRY',
    );
    process.exitCode = 1;
  });
