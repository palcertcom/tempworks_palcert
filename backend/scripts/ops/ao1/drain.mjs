// The scheduler launcher may be preloaded without a pg_cron installation.
// Identify the backend from PostgreSQL itself, never the client-provided application_name.
export function classifyDrain(rows, profile) {
  if (!rows.length) throw Error('AO1_DRAIN_SAMPLE');
  const { prepared, major, noCron } = rows[0];
  if (!Number.isSafeInteger(prepared) || prepared < 0) throw Error('AO1_DRAIN_SAMPLE');
  const others = rows.filter(r => r.pid !== null);
  const scheduler = profile === 'managed-18' && major === 18 && noCron === true &&
    others.length === 1 && others.every(r =>
      r.kind === 'pg_cron launcher' && r.owner === 'postgres' &&
      r.privileged === true && r.replication === true && r.foreign === true &&
      (r.state === null || r.state === 'idle') && r.noXact === true && r.locked === false
    );
  const sessions = others.length - Number(scheduler);
  return { sessions, prepared, scheduler, clear: sessions === 0 && prepared === 0 };
}

export async function readDrain(c, profile) {
  // The engine also checks inside long transactions. Do not reuse a stats snapshot.
  await c.query('SELECT pg_catalog.pg_stat_clear_snapshot()');
  const { rows } = await c.query(`
    SELECT (SELECT count(*)::int FROM pg_catalog.pg_prepared_xacts WHERE database=current_database()) prepared,
      current_setting('server_version_num')::int / 10000 AS major,
      (NOT EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname='pg_cron')
       AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace WHERE nspname='cron')) AS "noCron",
      a.pid, a.backend_type AS kind, a.usename AS owner, a.state,
      a.usename <> current_user AS "foreign", r.rolsuper AS privileged, r.rolreplication AS replication,
      (a.backend_xid IS NULL AND a.xact_start IS NULL) AS "noXact",
      EXISTS (SELECT FROM pg_catalog.pg_locks l WHERE l.pid=a.pid) AS locked
    FROM (SELECT 1) one_row
    LEFT JOIN pg_catalog.pg_stat_activity a ON a.datname=current_database()
      AND a.pid<>pg_backend_pid() AND a.backend_type IS DISTINCT FROM 'autovacuum worker'
    LEFT JOIN pg_catalog.pg_roles r ON r.oid=a.usesysid`);
  return classifyDrain(rows, profile);
}

// Read-only staging window. No retries once the operator starts.
export async function waitForDrain(c, profile) {
  let samples = 0;
  for (let i=0; i<=30; i++) {
    const result = await readDrain(c, profile);
    samples = result.clear ? samples+1 : 0;
    if (i%5===0 || result.prepared || samples===3)
      console.log('AO1_DRAIN', JSON.stringify({i,...result,samples}));
    if (result.prepared) throw Error('PREPARED');
    if (samples===3) return;
    if (i<30) await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw Error('BUSY');
}
