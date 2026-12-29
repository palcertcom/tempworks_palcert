import { inventory } from './inventory.mjs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { plan, identify, refuse, digest } from './plan.mjs';
import { fingerprint, lockTables, projection } from './preserve.mjs';
export { refuse };
const require = createRequire(import.meta.url);
const one = async (c, q, args) => (await c.query(q, args)).rows[0];
const build = 'c3f33b3824cc8795d8cac02463bed5f40f2e0cff95436f6878bd6047e1936279';
const proof = '526a5acd536e3a92fabcc7337e4964ae94f218a0b3052952f51e767e22e474aa';
const lease = 'tw:ao1:writer-generation';
const attested = 'WRITES_DISABLED';
async function transaction(c, write, fn) {
  await c.query(write ? 'BEGIN READ WRITE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const result = await fn();
    await c.query(write ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  }
}
async function quiet(c) {
  // Several checks may occur inside a single transaction. Refresh the statistics snapshot.
  await c.query('SELECT pg_catalog.pg_stat_clear_snapshot()');
  const activity = await one(
    c,
    `SELECT EXISTS (SELECT FROM pg_stat_activity
    WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type IS DISTINCT FROM 'autovacuum worker') other,
    EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database()) prepared`,
  );
  refuse(!activity.other && !activity.prepared, 'DRAIN_REQUIRED');
}
async function identity(c, options, emit) {
  const info = await one(
    c,
    `SELECT current_setting('server_version_num')::int/10000 major,
    current_setting('transaction_read_only') ro, current_database() db,
    (SELECT oid FROM pg_database WHERE datname=current_database()) oid,
    pg_is_in_recovery() replica, inet_server_addr()=inet '127.0.0.1' local,
    (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) tls,
    (SELECT count(*)::int FROM pg_event_trigger WHERE evtenabled<>'D') triggers,
    (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
       AND pg_get_userbyid(relowner)<>'postgres') other_owners,
    (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace AND relacl IS NOT NULL) explicit_acl,
    (SELECT count(*)::int FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid WHERE relnamespace='public'::regnamespace
       AND NOT (indisvalid AND indisready AND indislive)) invalid_indexes`,
  );
  const { db, oid, ...publicInfo } = info;
  emit({ phase: 'TARGET', ...publicInfo });
  refuse(
    info.ro === 'on' && !info.replica && [16, 18].includes(info.major) && options.endpoint[2] === '/' + db,
    'TARGET',
  );
  refuse(
    options.local
      ? info.local && db === 'ao_lab_' + info.major
      : info.tls && !info.local && !db.startsWith('ao_lab_'),
    'TRANSPORT',
  );
  refuse(info.triggers === 0 && info.invalid_indexes === 0, 'TRIGGER_OR_INDEX');
  return { major: info.major, target: digest([options.endpoint, oid, info.major]) };
}

async function inspectHistory(c, p, profile, stage, local) {
  const legacy = (
    await c.query(`SELECT migration_name,checksum,finished_at IS NOT NULL AND rolled_back_at IS NULL ok
    FROM public._prisma_migrations`)
  ).rows;
  refuse(
    legacy.length === 13 &&
      p.historical.length === 13 &&
      p.historical.every((h) =>
        legacy.some((r) => r.ok && r.migration_name === h.name && r.checksum === h.checksum),
      ),
    'LEGACY_HISTORY',
  );
  if (!stage) return { complete: false };
  const history = (
    await c.query(
      `SELECT *, "finishedAt">="startedAt" valid_time FROM public.release_migration_history ORDER BY "migrationName"`,
    )
  ).rows;
  const evidence = history[0]?.gateEvidenceSha256;
  refuse(
    history.length === (stage === 102 ? 4 : 2) &&
      /^[a-f0-9]{64}$/.test(evidence) &&
      history.every((r, i) => {
        const s = p.scripts[i];
        return (
          r.id === s.file &&
          r.migrationName === s.file &&
          r.releaseId === 'AO1-S' &&
          r.sqlSha256 === s.hash &&
          r.specSha256 === s.spec &&
          r.status === 'APPLIED' &&
          r.valid_time &&
          r.statementCount === s.count &&
          r.executedBy?.trim() &&
          (local ? r.executedBy === 'lab' : r.executedBy !== 'lab') &&
          r.gateEvidenceSha256 === (i === 3 ? profile.steps[93] : evidence)
        );
      }),
    'HISTORY',
  );
  const epochs = (await c.query('SELECT * FROM public.release_compatibility_epochs LIMIT 2')).rows;
  const events = (await c.query('SELECT * FROM public.release_control_events LIMIT 2')).rows;
  if (!epochs.length && !events.length) return { complete: false, evidence };
  const e = epochs[0],
    v = events[0];
  refuse(
    stage === 102 &&
      epochs.length === 1 &&
      events.length === 1 &&
      e.schemaReleaseId === 'AO1-S' &&
      e.manifestSha256 === profile.manifest &&
      e.approvedBuildRevisions.length === 1 &&
      e.approvedBuildRevisions[0] === p.revision &&
      e.buildKinds.length === 1 &&
      e.buildKinds[0] === 'NEW' &&
      /^ao1_[0-9a-f]{32}$/.test(e.epoch) &&
      e.approvedBy?.trim() &&
      v.actor === e.approvedBy &&
      v.epoch === e.epoch &&
      v.action === attested &&
      v.evidenceSha256 === evidence &&
      v.detail?.proof === proof,
    'EXISTING_APPROVAL',
  );
  return { complete: true, evidence };
}
async function diagnostics(c, p, final) {
  const { checkSchemaReadiness, loadReleaseFiles } = require('../../../dist/src/schema/schema-readiness');
  const files = loadReleaseFiles();
  const d = await checkSchemaReadiness(c, files.manifest, files.expected, files.fkExceptions);
  const keys = d.failures.map((x) => x.code + ' ' + x.object).sort();
  refuse(digest(keys) === digest(final ? p.lock.final : p.lock.initial), 'DIAGNOSTICS');
  if (final) {
    const { resolveOperations } = require('../../../dist/src/ao/resolve');
    const coverage = await resolveOperations(c, keys);
    refuse(coverage.resolved === 228 && coverage.proofDigest === proof, 'COVERAGE');
  }
}
function receipt(ctx, seconds) {
  return (
    seconds +
    '.' +
    digest(['ao1-v1', ctx.target, ctx.signature, ctx.profile.manifest, ctx.revision, ctx.evidence, seconds])
  );
}
async function writeHistory(c, p, index, evidence, started, local) {
  const s = p.scripts[index];
  await c.query(
    `INSERT INTO public.release_migration_history
    (id,"releaseId","migrationName","sqlSha256","specSha256","gateEvidenceSha256","executedBy","startedAt","finishedAt",status,"statementCount")
    VALUES($1,'AO1-S',$1,$2,$3,$4,$5,$6,clock_timestamp(),'APPLIED',$7)`,
    [
      s.file,
      s.hash,
      s.spec,
      evidence,
      local ? 'lab' : (await one(c, 'SELECT current_user AS actor')).actor,
      started,
      s.count,
    ],
  );
}
const clock = async (c) => (await one(c, 'SELECT clock_timestamp()::text t')).t;
const seconds = async (c) =>
  Number((await one(c, 'SELECT floor(extract(epoch FROM clock_timestamp()))::bigint t')).t);

// A receipt binds the target and plan. It does not confer database privileges.
export async function run(c, options, emit = () => {}) {
  const apply = options.mode === 'AO1-APPLY';
  refuse(apply || options.mode === 'AO1-CHECK', 'MODE');
  const p = plan();
  const { catalog, catalogDigest } = require('../../../dist/src/ao/catalog');
  const signature = async () => catalogDigest(await catalog(c));
  const verify = async () => {
    const { checkR2 } = require('../../../dist/src/ao/r2');
    const r = await checkR2(c, true);
    refuse(r.matched === 228 && r.resolved === 228 && r.proofDigest === proof, 'FINAL_R2');
  };
  await c.query(
    "SET default_transaction_read_only=on; SET search_path=public; SET timezone='UTC'; SET datestyle='ISO, MDY'; SET intervalstyle=postgres; SET row_security=off; SET extra_float_digits=3",
  );
  const ctx = await transaction(c, false, async () => {
    const id = await identity(c, options, emit);
    const value = await signature();
    emit({ phase: 'CATALOG', signature: value, revision: p.revision });
    await c.query('SET LOCAL search_path=pg_catalog');
    const counts = await one(c, inventory);
    await c.query('SET LOCAL search_path=public');
    emit({ phase: 'LAYOUT_VS_ORIGINAL', ...counts });
    const { profile, stage } = identify(p, id.major, value);
    refuse(counts.default_acl_entries === '0' && counts.explicit_acls === '0', 'ACCESS_DRIFT');
    const history = await inspectHistory(c, p, profile, stage, options.local);
    if (stage === 0 || stage === 102) await diagnostics(c, p, stage === 102);
    refuse(p.revision === build, 'BUILD');
    return { ...id, profile, stage, signature: value, revision: p.revision, ...history };
  });
  const { profile } = ctx;
  let { stage, evidence } = ctx;
  const now = await seconds(c);
  if (apply) {
    const t = Number(options.ticket?.split('.')[0]);
    refuse(
      Number.isSafeInteger(t) && t <= now && now - t <= 900 && receipt(ctx, t) === options.ticket,
      'STALE_RECEIPT',
    );
    refuse(options.backup && options.actor, 'ATTESTATION');
  }
  const summary = { profile: profile.label, stage };
  if (ctx.complete) {
    await verify();
    return { ...summary, status: 'VERIFIED_NOOP', writes: 'DISABLED', resolved: 228 };
  }
  if (!apply)
    return {
      ...summary,
      status: stage ? 'RESUME_REVIEW' : 'READY_FOR_REVIEW',
      receipt: receipt(ctx, now),
      expiresIn: 900,
    };
  const verifyWindow = async () => {
    if (!options.window) return;
    const remaining = options.window.expires - (await seconds(c));
    refuse(remaining > 0 && remaining <= 3600, 'APPROVAL_WINDOW');
  };
  await verifyWindow();
  const lock = await one(c, 'SELECT pg_try_advisory_lock(hashtextextended($1,0)) ok', [lease]);
  refuse(lock.ok, 'OVERLAP');
  await quiet(c);
  const privilege = await one(
    c,
    `SELECT has_schema_privilege('public','CREATE') AND
    NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
      AND (NOT pg_has_role(relowner,'USAGE') OR NOT has_table_privilege(oid,'SELECT')
          OR relowner<>(SELECT oid FROM pg_roles WHERE rolname=current_user))) approved`,
  );
  refuse(privilege.approved, 'OPERATOR_ROLE');
  const columns = await projection(c, p.scripts);
  let originalRows;
  const seal = async () => {
    const snapshot = await fingerprint(c, columns);
    originalRows = snapshot.total;
    return digest([
      'AO1-S-v1',
      ctx.target,
      ctx.revision,
      profile.pre,
      options.backup,
      options.actor,
      snapshot,
    ]);
  };
  const at = async (expected) => refuse((await signature()) === expected, 'CATALOG_DRIFT');
  const guard = async (expected) => {
    await verifyWindow();
    await quiet(c);
    await lockTables(c, columns);
    await at(expected);
    const h = await inspectHistory(c, p, profile, stage, options.local);
    refuse(!h.complete && h.evidence === evidence, 'RACE');
    if (stage) {
      await unused(c, columns);
      refuse((await seal()) === evidence, 'PRESERVATION');
    }
  };
  await transaction(c, true, async () => {
    await guard(ctx.signature);
    if (stage === 0) {
      evidence = await seal();
      await verifyWindow();
      for (const i of [0, 1]) {
        const started = await clock(c);
        for (const sql of p.scripts[i].commands) {
          await c.query(sql);
          await at(profile.steps[stage++]);
        }
        await writeHistory(c, p, i, evidence, started, options.local);
      }
      refuse((await seal()) === evidence, 'PRESERVATION');
      await quiet(c);
      await verifyWindow();
    }
  });
  emit({ phase: 'BASE_VERIFIED', stage });
  if (stage < 102) {
    const start = await clock(c);
    while (stage < 94) {
      await quiet(c);
      await at(profile.steps[stage - 1]);
      await verifyWindow();
      // PostgreSQL requires one top-level statement per concurrent index.
      await c.query('SET default_transaction_read_only=off');
      try {
        await c.query(p.scripts[2].commands[stage - 89]);
      } finally {
        await c.query('SET default_transaction_read_only=on');
      }
      await at(profile.steps[stage++]);
      emit({ phase: 'INDEX_VERIFIED', stage });
    }
    await transaction(c, true, async () => {
      await guard(profile.steps[93]);
      await writeHistory(c, p, 2, evidence, start, options.local);
      const started = await clock(c);
      for (const sql of p.scripts[3].commands) await c.query(sql);
      await at(profile.post);
      await writeHistory(c, p, 3, profile.steps[93], started, options.local);
      await diagnostics(c, p, true);
      refuse((await seal()) === evidence, 'PRESERVATION');
      await quiet(c);
      await verifyWindow();
    });
    stage = 102;
    emit({ phase: 'EXTENSION_VERIFIED', stage });
  }
  await verify();
  const epoch = 'ao1_' + randomUUID().replaceAll('-', '');
  await transaction(c, true, async () => {
    await guard(profile.post);
    await verifyWindow();
    await c.query(
      `INSERT INTO public.release_compatibility_epochs
      (epoch,"schemaReleaseId","approvedBuildRevisions","buildKinds","manifestSha256","approvedAt","approvedBy")
      VALUES ($1,'AO1-S',ARRAY[$2::text],ARRAY['NEW'],$3,clock_timestamp(),$4)`,
      [epoch, p.revision, profile.manifest, options.actor],
    );
    await c.query(
      `INSERT INTO public.release_control_events
      (id,epoch,action,actor,"at","evidenceSha256",detail)
      VALUES ($1,$2,$3,$4,clock_timestamp(),$5,$6)`,
      [
        randomUUID(),
        epoch,
        attested,
        options.actor,
        evidence,
        { proof, backupRef: options.backup, predeploy: options.window },
      ],
    );
    refuse((await inspectHistory(c, p, profile, stage, options.local)).complete, 'FINAL_HISTORY');
    await quiet(c);
    await verifyWindow();
  });
  return {
    status: 'APPLIED_WRITES_DISABLED',
    profile: profile.label,
    stage,
    resolved: 228,
    originalRows,
    writes: 'DISABLED',
  };
}

// Resume only while all newly added business tables and attributes are unused.
async function unused(c, columns) {
  const rows = (
    await c.query(`SELECT relname,attname FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND attnum>0 AND NOT attisdropped`)
  ).rows;
  const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
  const tables = new Map();
  for (const { relname: t, attname: n } of rows) {
    if (columns.get(t)?.includes(n) || t === 'release_migration_history') continue;
    if (!tables.has(t)) tables.set(t, []);
    if (columns.has(t)) tables.get(t).push(quote(n) + ' IS NOT NULL');
  }
  for (const [t, filters] of tables) {
    const where = filters.length ? ' WHERE ' + filters.join(' OR ') : '';
    refuse(
      !(await one(c, 'SELECT EXISTS(SELECT FROM public.' + quote(t) + where + ') used')).used,
      'ADDITIONS_IN_USE',
    );
  }
}
