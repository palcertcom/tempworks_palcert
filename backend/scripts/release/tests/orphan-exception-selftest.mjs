// ─────────────────────────────────────────────────────────────────────────────
// orphan-exception-selftest.mjs — doc 100, tests X-1 … X-15 (approved decisions
// F-1, F-8, F-9, F-11). Called by reconciliation-selftest.mjs on its seeded
// synthetic fixture; never run on its own.
//
// The six approved historical orphan sets are injected into a COPY of the
// synthetic fixture with the confirmed production maxima (rows / missing
// parents): attendance_records.employeeId 152/5,
// candidate_workflow_assignments.candidateId 4/4,
// employee_stage_approvals.employeeId 6/5, employee_workflow_assignments.
// employeeId 3/3, employment_contracts.documentId 1/1,
// employment_contracts.employeeId 1/1. Every row is synthetic (copies of
// seeded rows with new ids and non-existent parent keys; some rows keep a
// tenant stamp, the others have none). No production value is used.
//
// Data integrity is proved per row: every row of every table is digested
// (canonical projection, keyed by primary key) before reconciliation, after it,
// after the 14 release migrations and after each backup/restore, and compared
// row by row — not by table-level exemption. The orphan rows are additionally
// compared one by one.
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrompt, pgClientEnv } from '../lib/pg-client-env.mjs';
import { qi, ql } from '../lib/reconciliation.mjs';
import { readinessModule } from '../lib/readiness-check.mjs';
import { canon } from '../reconcile-production-schema.mjs';

export const ORPHAN_TAG = 'x-orphan';
const APP_ROLE = 'tw_local_r1st_app';

/** Copies seeded rows of e.table as orphans: new row id, a non-existent parent key; tenant stamp kept on the first `tenantStamped` rows only. */
export async function injectOrphans(c, e, { rows, keys, from = 0, keyTag = 'p', tenantStamped = 2, siblings = [] }) {
  const reg = `public.${qi(e.table)}`;
  // Source rows: seeded rows with no orphan reference on any approved relationship of this table.
  const clean = [e, ...siblings].filter((y) => y.table === e.table).map((y) => `(t.${qi(y.column)} IS NULL OR EXISTS (SELECT 1 FROM ${qi(y.refTable)} p WHERE p.${qi(y.refColumn)} = t.${qi(y.column)}))`).join(' AND ');
  const src = (await c.query(`SELECT to_jsonb(t) AS r FROM ${qi(e.table)} t WHERE ${clean} ORDER BY ${qi(e.rowKey)}::text`)).rows.map((r) => r.r);
  if (!src.length) throw new Error(`no seeded row in ${e.table} to copy`);
  const idType = (await c.query(`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = $1::regclass AND attname = $2`, [reg, e.rowKey])).rows[0].t;
  const hasDate = (await c.query(`SELECT 1 FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'date' AND NOT attisdropped`, [reg])).rowCount > 0;
  const ids = [];
  for (let i = from; i < from + rows; i++) {
    const r = { ...src[Math.floor(i / keys) % src.length] };
    r[e.rowKey] = idType === 'uuid' ? randomUUID() : `${ORPHAN_TAG}-row-${e.table}-${e.column}-${i}`;
    r[e.column] = `${ORPHAN_TAG}-${keyTag}-${e.refTable}-${i % keys}`;
    if (hasDate) r.date = new Date(Date.UTC(2019, 0, 1 + i)).toISOString().slice(0, 10);
    if (e.tenantColumn && i >= tenantStamped) r[e.tenantColumn] = null;
    await c.query(`INSERT INTO ${qi(e.table)} SELECT * FROM jsonb_populate_record(NULL::${qi(e.table)}, $1::jsonb)`, [JSON.stringify(r)]);
    ids.push(r[e.rowKey]);
  }
  return ids;
}

/** Per-row canonical digests of every public table (keyed by primary key), over `columnsFrom`'s columns when given. */
export async function rowDigests(c, columnsFrom = null) {
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    const reg = `public.${qi(t)}`;
    const live = (await c.query(`SELECT attname AS n, format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attname`, [reg])).rows;
    const want = columnsFrom?.[t]?.columns ?? live.map((k) => k.n);
    const cols = want.map((n) => live.find((k) => k.n === n)).filter(Boolean);
    const missingColumns = want.filter((n) => !live.some((k) => k.n === n));
    const pk = (await c.query(`SELECT a.attname AS n FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY a.attname`, [reg])).rows.map((r) => r.n);
    const chunks = []; for (let i = 0; i < cols.length; i += 50) chunks.push(`jsonb_build_array(${cols.slice(i, i + 50).map((k) => canon(k.n, k.type)).join(', ')})`);
    const row = `md5((${chunks.join(' || ') || `'[]'::jsonb`})::text)`;
    const sql = pk.length
      ? `SELECT jsonb_build_array(${pk.map((n) => `${qi(n)}::text`).join(', ')})::text AS k, ${row} AS h FROM ${qi(t)}`
      : `SELECT h || '#' || row_number() OVER (PARTITION BY h) AS k, h FROM (SELECT ${row} AS h FROM ${qi(t)}) s`;
    out[t] = { columns: want, missingColumns, rows: new Map((await c.query(sql)).rows.map((r) => [r.k, r.h])) };
  }
  return out;
}

/** Row-by-row comparison: every row of `before` must exist in `after` with the same digest. */
export function compareDigests(before, after, { allowAddedIn = [] } = {}) {
  const r = { tables: 0, rowsCompared: 0, changed: {}, missing: {}, added: {}, missingColumns: {}, missingTables: [] };
  for (const [t, b] of Object.entries(before)) {
    const a = after[t];
    if (!a) { r.missingTables.push(t); continue; }
    r.tables++;
    if (a.missingColumns.length) r.missingColumns[t] = a.missingColumns;
    for (const [k, h] of b.rows) { r.rowsCompared++; const x = a.rows.get(k); if (x === undefined) r.missing[t] = (r.missing[t] ?? 0) + 1; else if (x !== h) r.changed[t] = (r.changed[t] ?? 0) + 1; }
    for (const k of a.rows.keys()) if (!b.rows.has(k)) r.added[t] = (r.added[t] ?? 0) + 1;
  }
  r.unexpectedAdded = Object.keys(r.added).filter((t) => !allowAddedIn.includes(t));
  r.identical = !r.missingTables.length && !Object.keys(r.changed).length && !Object.keys(r.missing).length && !Object.keys(r.missingColumns).length && !r.unexpectedAdded.length;
  return r;
}

async function violatingKeys(c, EX) {
  const out = {};
  for (const e of EX) {
    const ks = (await c.query(`SELECT x.${qi(e.rowKey)}::text AS k FROM ${qi(e.table)} x WHERE x.${qi(e.column)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${qi(e.refTable)} p WHERE p.${qi(e.refColumn)} = x.${qi(e.column)})`)).rows;
    out[e.table] ??= new Set();
    for (const r of ks) out[e.table].add(JSON.stringify([r.k]));
  }
  return out;
}
function orphanRowsPreserved(before, after, keys) {
  let rows = 0; let bad = 0;
  for (const [t, set] of Object.entries(keys)) for (const k of set) { rows++; const hb = before[t]?.rows.get(k); if (!hb || hb !== after[t]?.rows.get(k)) bad++; }
  return { rows, bad };
}

export async function runOrphanExceptionTests(x) {
  const { S, TPL, PREFIX, createDb, withDb, dbUrl, check, evidence, tryRun, ST, R, releaseRun, FIXTURE_BUILD, Client, serverUrl, pgBin, adminQ } = x;
  const RM = readinessModule();
  const EX = S.exceptions.exceptions;
  const notes = (evidence.notes.orphanExceptions = {});
  const att = EX.find((e) => e.table === 'attendance_records');
  const inject = (c, e, o) => injectOrphans(c, e, { siblings: EX, ...o });
  const up = (db, command, expect) => releaseRun({ command, url: dbUrl(db), localOnly: true, fixtureBuild: FIXTURE_BUILD, env: { NODE_ENV: 'test' }, expectPendingValidation: expect });
  const readinessAt = async (url) => { const c = new Client({ connectionString: url }); await c.connect(); try { return await RM.runReadOnlyReadiness(c); } finally { await c.end(); } };
  const readiness = (db) => readinessAt(dbUrl(db));
  const codes = (rd) => [...new Set(rd.failures.map((f) => f.code))].sort();
  const rdBrief = (rd) => ({ ready: rd.ready, fullyValidated: rd.fullyValidated, failures: rd.failures.map((f) => `${f.code}:${f.object}`), pending: rd.validationPending.map((p) => ({ constraint: p.constraint, recordedRows: p.recordedRows, liveRows: p.liveRows, recordedMissingKeys: p.recordedMissingKeys, liveMissingKeys: p.liveMissingKeys, liveRowsWithoutTenant: p.liveRowsWithoutTenant, setDigest: p.setDigest, planSha256: p.planSha256 })) });
  const unvalidated = (c) => c.query(`SELECT x.conname FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND NOT x.convalidated ORDER BY 1`).then((r) => r.rows.map((y) => y.conname));
  const replica = async (c, fn) => { await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`); try { const v = await fn(); await c.query('COMMIT'); return v; } catch (e) { await c.query('ROLLBACK'); throw e; } };
  const sqlState = async (fn) => { try { await fn(); return 'OK'; } catch (e) { return e.code ?? 'ERROR'; } };
  const dbState = (db) => withDb(db, async (c) => (await c.query(`SELECT to_regclass('tempworks_reconciliation.r1_fk_exceptions') IS NULL AS missing`)).rows[0].missing ? { missing: 'tempworks_reconciliation' } : ({
    notValid: await unvalidated(c),
    comments: (await c.query(`SELECT t.relname || '.' || x.conname AS k, md5(obj_description(x.oid, 'pg_constraint')) AS v FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND obj_description(x.oid, 'pg_constraint') IS NOT NULL ORDER BY 1`)).rows,
    audit: (await c.query(`SELECT constraint_name, record_sha256, plan_sha256, resolved_at IS NULL AS open, md5(record::text) AS r FROM tempworks_reconciliation.r1_fk_exceptions ORDER BY 1, 2`)).rows,
    runs: (await c.query(`SELECT spec_sha256, plan_sha256, md5(evidence::text) AS e FROM tempworks_reconciliation.r1_runs ORDER BY 1, 2`)).rows,
    archive: (await c.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(md5(a::text), '' ORDER BY md5(a::text)), '')) AS h FROM tempworks_reconciliation.r1_precision_archive a`)).rows[0],
    history: (await c.query(`SELECT count(*)::int AS n, md5(string_agg(migration_name || ':' || checksum, ',' ORDER BY migration_name)) AS h FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)).rows[0],
  }));

  // Fixture: the seeded synthetic database + the six orphan sets at the approved maxima.
  const XB = `${PREFIX}x_before`; await createDb(XB, TPL);
  notes.injected = await withDb(XB, async (c) => { const o = {}; for (const e of EX) o[e.constraint] = (await inject(c, e, { rows: e.maxRows, keys: e.maxMissingKeys })).length; return o; });

  // X-1 plan.
  const p1 = await tryRun(() => R.plan({ ...ST, url: dbUrl(XB) }));
  const ex1 = p1.plan?.exceptions ?? []; const by1 = Object.fromEntries(ex1.map((e) => [e.constraint, e]));
  notes.plan = { outcome: p1.outcome, planSha256: p1.planSha256, blockers: p1.plan?.blockers?.map((b) => b.id), exceptions: ex1.map(({ constraint, rows, missingKeys, rowsWithoutTenant, action }) => ({ constraint, rows, missingKeys, rowsWithoutTenant, action })) };
  check('X-1', 'plan with the six approved orphan sets at their maxima (152/5, 4/4, 6/5, 3/3, 1/1, 1/1): PLANNED, six NOT VALID exceptions, no row id or parent key in the output',
    p1.outcome === 'PLANNED' && p1.plan.blockers.length === 0 && ex1.length === 6 && EX.every((e) => by1[e.constraint]?.rows === e.maxRows && by1[e.constraint]?.missingKeys === e.maxMissingKeys && /NOT VALID/.test(by1[e.constraint]?.action)) && !JSON.stringify(p1).includes(ORPHAN_TAG), notes.plan);
  const p1b = await tryRun(() => R.plan({ ...ST, url: dbUrl(`${PREFIX}unreconciled`) }));
  check('X-1b', 'a relationship without violations gets a fully validated constraint (plan action ADD (validated); no exception record)', p1b.outcome === 'PLANNED' && (p1b.plan.exceptions ?? []).length === 6 && p1b.plan.exceptions.every((e) => e.rows === 0 && e.action === 'ADD (validated)'), { exceptions: p1b.plan?.exceptions?.map((e) => `${e.constraint}:${e.rows}:${e.action}`) });

  // X-2 / X-3 blocked plans (copies; nothing may change).
  const blockedCase = async (name, mutate) => {
    const db = `${PREFIX}${name}`; await createDb(db, XB); await withDb(db, mutate);
    const before = await R.fingerprint({ url: dbUrl(db), localOnly: true });
    const p = await tryRun(() => R.plan({ ...ST, url: dbUrl(db) }));
    const a = await tryRun(() => R.apply({ ...ST, url: dbUrl(db), approve: p.planSha256 ?? 'f'.repeat(64) }));
    const unchanged = R.compareFingerprints(before, await R.fingerprint({ url: dbUrl(db), localOnly: true })).outcome === 'IDENTICAL';
    const archive = await withDb(db, async (c) => (await c.query(`SELECT to_regnamespace('tempworks_reconciliation') IS NOT NULL AS x`)).rows[0].x);
    return { plan: p.outcome, blockers: (p.plan?.blockers ?? []).map((b) => ({ id: b.id, table: b.table, column: b.column, reason: b.reason ?? 'NONZERO' })), apply: a.refusal?.code ?? a.outcome, unchanged, archive, text: JSON.stringify(p) };
  };
  const x2 = await blockedCase('x_2', (c) => c.query(`UPDATE employee_stage_approvals SET "stageId" = $1 WHERE id = (SELECT min(id) FROM employee_stage_approvals WHERE id NOT LIKE $2)`, [`${ORPHAN_TAG}-p-workflow_stages-0`, `${ORPHAN_TAG}%`]));
  check('X-2', 'a seventh orphaned relationship (employee_stage_approvals.stageId, not approved) → plan BLOCKED on exactly that check, apply refused, nothing changed', x2.plan === 'BLOCKED' && x2.blockers.length === 1 && x2.blockers[0].table === 'employee_stage_approvals' && /\(stageId\)$/.test(x2.blockers[0].id) && x2.apply === 'DATA_CHECKS_BLOCK' && x2.unchanged && !x2.archive && !x2.text.includes(ORPHAN_TAG), { ...x2, text: undefined });
  const x3a = await blockedCase('x_3a', (c) => inject(c, att, { rows: 1, keys: att.maxMissingKeys, from: att.maxRows }));
  check('X-3', 'one orphan row above the approved maximum (153 attendance rows, existing missing parent) → BLOCKED (EXCEEDS_APPROVED_MAXIMUM), apply refused, nothing changed', x3a.plan === 'BLOCKED' && x3a.blockers.length >= 1 && x3a.blockers.every((b) => b.table === 'attendance_records' && b.reason === 'EXCEEDS_APPROVED_MAXIMUM') && x3a.apply === 'DATA_CHECKS_BLOCK' && x3a.unchanged && !x3a.archive, { ...x3a, text: undefined });
  const x3b = await blockedCase('x_3b', (c) => c.query(`UPDATE attendance_records SET "employeeId" = $1 WHERE id = $2`, [`${ORPHAN_TAG}-p-employees-${att.maxMissingKeys}`, `${ORPHAN_TAG}-row-attendance_records-employeeId-0`]));
  check('X-3b', 'a sixth missing parent (152 rows, 6 missing employees) → BLOCKED (EXCEEDS_APPROVED_MAXIMUM on the violation set), nothing changed', x3b.plan === 'BLOCKED' && x3b.blockers.length === 1 && /orphan-set/.test(x3b.blockers[0].id) && x3b.blockers[0].reason === 'EXCEEDS_APPROVED_MAXIMUM' && x3b.apply === 'DATA_CHECKS_BLOCK' && x3b.unchanged && !x3b.archive, { ...x3b, text: undefined });

  // X-4 apply.
  const XM = `${PREFIX}x_main`; await createDb(XM, XB);
  const orphanKeys = await withDb(XM, (c) => violatingKeys(c, EX));
  const d0 = await withDb(XM, (c) => rowDigests(c));
  const fp0 = await R.fingerprint({ url: dbUrl(XM), localOnly: true });
  const p4 = await R.plan({ ...ST, url: dbUrl(XM) });
  const a4 = await tryRun(() => R.apply({ ...ST, url: dbUrl(XM), approve: p4.planSha256 }));
  const cat4 = await withDb(XM, async (c) => ({
    notValid: await unvalidated(c),
    comments: (await c.query(`SELECT count(*)::int AS n FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND starts_with(obj_description(x.oid, 'pg_constraint'), $1)`, [RM.FK_EXCEPTION_COMMENT_PREFIX])).rows[0].n,
    audit: (await c.query(`SELECT count(*)::int AS n FROM tempworks_reconciliation.r1_fk_exceptions WHERE resolved_at IS NULL`)).rows[0].n,
    validatedFks: (await c.query(`SELECT count(*)::int AS n FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND x.contype = 'f' AND x.convalidated`)).rows[0].n,
  }));
  const cmp4 = R.compareFingerprints(fp0, await R.fingerprint({ url: dbUrl(XM), localOnly: true }));
  const d1 = await withDb(XM, (c) => rowDigests(c, d0));
  const rc4 = compareDigests(d0, d1); const or4 = orphanRowsPreserved(d0, d1, orphanKeys);
  notes.apply = { outcome: a4.outcome, refusal: a4.refusal, exceptions: a4.steps?.find((s) => s.step === 'EXCEPTIONS'), catalog: cat4, compare: cmp4.outcome, rowsCompared: rc4.rowsCompared, orphanRows: or4 };
  check('X-4', 'apply: RECONCILED; exactly the six approved constraints NOT VALID, each with its constraint-comment record and audit row; every other foreign key validated; fingerprint IDENTICAL; every row (all tables) and each of the 167 orphan rows unchanged',
    a4.outcome === 'RECONCILED' && cat4.notValid.join() === EX.map((e) => e.constraint).sort().join() && cat4.comments === 6 && cat4.audit === 6 && cat4.validatedFks > 0 && cmp4.outcome === 'IDENTICAL' && rc4.identical && or4.rows === EX.reduce((n, e) => n + e.maxRows, 0) && or4.bad === 0,
    { ...notes.apply, digest: { changed: rc4.changed, missing: rc4.missing, added: rc4.added } });

  // X-15 apply again.
  const again = await tryRun(() => R.apply({ ...ST, url: dbUrl(XM), approve: p4.planSha256 }));
  const replan = await tryRun(() => R.plan({ ...ST, url: dbUrl(XM) }));
  check('X-15', 'apply again → ALREADY_RECONCILED; plan → ALREADY_RECONCILED with the six exception records intact; nothing changed', again.outcome === 'ALREADY_RECONCILED' && replan.outcome === 'ALREADY_RECONCILED' && replan.plan.exceptionRecords?.length === 6 && replan.plan.exceptionRecords.every((r) => r.ok) && compareDigests(d0, await withDb(XM, (c) => rowDigests(c, d0))).identical, { again: again.outcome, replan: replan.outcome, records: replan.plan?.exceptionRecords });

  // X-6 (before the upgrade): no / wrong acknowledgement → refused before anything is applied.
  const hist = (db) => withDb(db, async (c) => (await c.query(`SELECT count(*)::int AS n FROM "_prisma_migrations"`)).rows[0].n);
  const h0 = await hist(XM);
  const u0 = await up(XM, 'upgrade'); const u5 = await up(XM, 'upgrade', '5'); const u7 = await up(XM, 'upgrade', '7');
  check('X-6', 'upgrade without --expect-pending-validation, or with 5 or 7 → refused (UNEXPECTED_PENDING_VALIDATION) before any migration is applied', [u0, u5, u7].every((u) => u.outcome === 'REFUSED' && u.refusal?.code === 'UNEXPECTED_PENDING_VALIDATION' && !u.steps.some((s) => s.step === 'APPLY')) && (await hist(XM)) === h0, { refusals: [u0, u5, u7].map((u) => u.refusal?.code), historyRows: h0 });

  // X-5 upgrade with the acknowledged count.
  const u6 = await up(XM, 'upgrade', '6');
  const applied = u6.steps.find((s) => s.step === 'APPLY')?.results ?? [];
  const rd5 = u6.steps.find((s) => s.step === 'READINESS');
  notes.upgrade = { outcome: u6.outcome, refusal: u6.refusal, applied: applied.length, fullyValidated: rd5?.fullyValidated, pending: rd5?.validationPending };
  check('X-5', '14 release migrations with --expect-pending-validation=6 → all APPLIED_VERIFIED, readiness ready, fullyValidated false, outcome OK_PENDING_VALIDATION; six pending with live = recorded rows',
    u6.outcome === 'OK_PENDING_VALIDATION' && applied.length === 14 && applied.every((r) => r.outcome === 'APPLIED_VERIFIED') && rd5?.ok === true && rd5.fullyValidated === false && rd5.failureCount === 0 && rd5.validationPending.length === 6 && rd5.validationPending.every((p) => p.validated === false && p.liveRows === p.recordedRows && p.recordedRows === EX.find((e) => e.constraint === p.constraint).maxRows), notes.upgrade);
  const d2 = await withDb(XM, (c) => rowDigests(c, d0));
  const rc5 = compareDigests(d0, d2, { allowAddedIn: ['system_settings'] }); const or5 = orphanRowsPreserved(d0, d2, orphanKeys);
  notes.afterMigrations = { rowsCompared: rc5.rowsCompared, changed: rc5.changed, missing: rc5.missing, added: rc5.added, orphanRows: or5 };
  check('X-5b', 'after reconciliation + 14 migrations: every pre-existing row of every table (system_settings included) unchanged row by row; the orphan rows unchanged; only missing system_settings keys added', rc5.identical && or5.bad === 0 && or5.rows === 167, notes.afterMigrations);
  const vNo = await up(XM, 'verify'); const v5 = await up(XM, 'verify', '5'); const v7 = await up(XM, 'verify', '7'); const v6 = await up(XM, 'verify', '6');
  check('X-6b', 'verify: no acknowledgement / 5 / 7 → REFUSED (UNEXPECTED_PENDING_VALIDATION); exactly 6 → OK_PENDING_VALIDATION', [vNo, v5, v7].every((v) => v.outcome === 'REFUSED' && v.refusal?.code === 'UNEXPECTED_PENDING_VALIDATION') && v6.outcome === 'OK_PENDING_VALIDATION', { verify: [vNo, v5, v7, v6].map((v) => v.outcome + (v.refusal ? `:${v.refusal.code}` : '')) });

  // X-14 start-up path (the readiness function the server runs; the real start is in doc 100 §X-14 evidence).
  const rd14 = await readiness(XM); const warn = RM.summarizePending(rd14);
  check('X-14', 'start-up readiness: ready, fullyValidated false, exactly one structured warning event (schema.validation-pending, count 6, every constraint validated:false), no row id or key in it', rd14.ready && !rd14.fullyValidated && warn?.event === 'schema.validation-pending' && warn.count === 6 && warn.constraints.every((p) => p.validated === false) && !JSON.stringify(warn).includes(ORPHAN_TAG), { warn });

  // X-7 new orphan (replica mode bypasses the NOT VALID check).
  const X7 = `${PREFIX}x_7`; await createDb(X7, XM);
  const direct = await withDb(X7, (c) => sqlState(() => inject(c, att, { rows: 1, keys: att.maxMissingKeys, from: att.maxRows })));
  await withDb(X7, (c) => replica(c, () => inject(c, att, { rows: 1, keys: att.maxMissingKeys, from: att.maxRows })));
  const rd7 = await readiness(X7); const v7a = await up(X7, 'verify', '6');
  check('X-7', 'new orphan: refused by the NOT VALID constraint (23503); inserted in replica mode → readiness NOT ready (CONSTRAINT_EXCEEDED for attendance only, counts but no ids), verify NOT_READY even with the count acknowledged → the server refuses to start',
    direct === '23503' && !rd7.ready && codes(rd7).join() === 'CONSTRAINT_EXCEPTION_EXCEEDED' && rd7.failures.every((f) => f.object.includes('attendance_records')) && !JSON.stringify(rd7.failures).includes(ORPHAN_TAG) && v7a.outcome === 'NOT_READY', { direct, failures: rd7.failures, verify: v7a.outcome });

  // X-8 changed identity / key / tenant ownership of a recorded orphan row.
  const tamperRow = async (name, fn) => { const db = `${PREFIX}${name}`; await createDb(db, XM); await withDb(db, fn); const rd = await readiness(db); return { ready: rd.ready, codes: codes(rd), failures: rd.failures }; };
  const row0 = `${ORPHAN_TAG}-row-attendance_records-employeeId-0`; const row5 = `${ORPHAN_TAG}-row-attendance_records-employeeId-5`;
  const x8a = await tamperRow('x_8a', (c) => replica(c, () => c.query(`UPDATE attendance_records SET "employeeId" = $1 WHERE id = $2`, [`${ORPHAN_TAG}-p-employees-1`, row0])));
  const x8b = await tamperRow('x_8b', (c) => c.query(`UPDATE attendance_records SET "tenantId" = (SELECT "tenantId" FROM attendance_records WHERE id = $1) WHERE id = $2`, [row0, row5]));
  const x8c = await tamperRow('x_8c', (c) => c.query(`UPDATE attendance_records SET id = $1 WHERE id = $2`, [`${ORPHAN_TAG}-row-renamed`, row5]));
  const x8d = await tamperRow('x_8d', (c) => c.query(`UPDATE attendance_records SET "tenantId" = NULL WHERE id = $1`, [row0]));
  const exceeded = (r) => !r.ready && r.codes.join() === 'CONSTRAINT_EXCEPTION_EXCEEDED';
  check('X-8', 'a recorded orphan row changed → CONSTRAINT_EXCEPTION_EXCEEDED: parent key swapped for another recorded missing id (counts unchanged), tenant stamp added, tenant stamp removed, row identity changed', exceeded(x8a) && exceeded(x8b) && exceeded(x8c) && exceeded(x8d), { keySwap: x8a.codes, tenantAdded: x8b.codes, tenantRemoved: x8d.codes, identity: x8c.codes });

  // X-9 one recorded row removed (synthetic copy).
  const X9 = `${PREFIX}x_9`; await createDb(X9, XM);
  await withDb(X9, (c) => c.query(`DELETE FROM attendance_records WHERE id = $1`, [row5]));
  const rd9 = await readiness(X9); const p9 = rd9.validationPending.find((p) => p.constraint === att.constraint); const v9 = await up(X9, 'verify', '6');
  check('X-9', 'one recorded orphan row removed → still ready; that relationship reports 151 live of 152 recorded; six still pending (NOT VALID until validated); verify 6 → OK_PENDING_VALIDATION', rd9.ready && p9?.liveRows === att.maxRows - 1 && p9.recordedRows === att.maxRows && rd9.validationPending.length === 6 && v9.outcome === 'OK_PENDING_VALIDATION', { pending: p9, verify: v9.outcome });

  // X-10 exception-record tampering.
  const commentOf = (c, e) => c.query(`SELECT obj_description(x.oid, 'pg_constraint') AS v FROM pg_constraint x WHERE x.conname = $1 AND x.conrelid = ('public.' || quote_ident($2))::regclass`, [e.constraint, e.table]).then((r) => r.rows[0].v);
  const setComment = (c, e, text) => c.query(`COMMENT ON CONSTRAINT ${qi(e.constraint)} ON ${qi(e.table)} IS ${text === null ? 'NULL' : ql(text)}`);
  const recordOf = async (c, e) => JSON.parse((await commentOf(c, e)).slice(RM.FK_EXCEPTION_COMMENT_PREFIX.length));
  const rewrite = async (c, e, rec, { audit = true } = {}) => {
    await setComment(c, e, RM.FK_EXCEPTION_COMMENT_PREFIX + RM.canonicalJson(rec));
    if (audit) await c.query(`UPDATE tempworks_reconciliation.r1_fk_exceptions SET record = $1, record_sha256 = $2 WHERE constraint_name = $3 AND resolved_at IS NULL`, [JSON.stringify(rec), RM.fkRecordSha256(rec), e.constraint]);
  };
  const cw = EX.find((e) => e.table === 'candidate_workflow_assignments');
  const t10 = {
    commentAltered: await tamperRow('x_10a', async (c) => { const r = await recordOf(c, cw); r.setDigest = (r.setDigest[0] === 'a' ? 'b' : 'a') + r.setDigest.slice(1); await rewrite(c, cw, r, { audit: false }); }),
    commentRemoved: await tamperRow('x_10b', (c) => setComment(c, cw, null)),
    commentNotCanonical: await tamperRow('x_10c', async (c) => setComment(c, cw, (await commentOf(c, cw)).replace('{', '{ '))),
    auditAltered: await tamperRow('x_10d', (c) => c.query(`UPDATE tempworks_reconciliation.r1_fk_exceptions SET record = jsonb_set(record, '{approval}', '"F-X"') WHERE constraint_name = $1`, [cw.constraint])),
    auditDeleted: await tamperRow('x_10e', (c) => c.query(`DELETE FROM tempworks_reconciliation.r1_fk_exceptions WHERE constraint_name = $1`, [cw.constraint])),
    auditClosed: await tamperRow('x_10f', (c) => c.query(`UPDATE tempworks_reconciliation.r1_fk_exceptions SET resolved_at = now() WHERE constraint_name = $1`, [cw.constraint])),
    runAltered: await tamperRow('x_10g', (c) => c.query(`UPDATE tempworks_reconciliation.r1_runs SET spec_sha256 = repeat('0', 64)`)),
    approvalForgedBoth: await tamperRow('x_10h', async (c) => { const r = await recordOf(c, cw); r.approval = 'F-X'; await rewrite(c, cw, r); }),
    // A consistent forgery (comment + audit + digest recomputed) that admits one more row is still refused: above the approved maximum.
    forgedExtraRow: await tamperRow('x_10i', async (c) => {
      await replica(c, () => inject(c, cw, { rows: 1, keys: cw.maxMissingKeys, from: cw.maxRows }));
      const r = await recordOf(c, cw); const h = (await c.query(RM.fkViolationRowsSql(cw))).rows.map((y) => y.h).sort();
      Object.assign(r, { rowHashes: h, rows: h.length, setDigest: RM.fkSetDigest(h), rowsWithoutTenant: r.rowsWithoutTenant + 1 }); await rewrite(c, cw, r);
    }),
    definitionChanged: await tamperRow('x_10j', async (c) => {
      const com = await commentOf(c, cw);
      await c.query(`ALTER TABLE ${qi(cw.table)} DROP CONSTRAINT ${qi(cw.constraint)}`);
      await c.query(`ALTER TABLE ${qi(cw.table)} ADD CONSTRAINT ${qi(cw.constraint)} FOREIGN KEY (${qi(cw.column)}) REFERENCES ${qi(cw.refTable)}(${qi(cw.refColumn)}) ON DELETE CASCADE NOT VALID`);
      await setComment(c, cw, com);
    }),
  };
  notes.tamper = Object.fromEntries(Object.entries(t10).map(([k, v]) => [k, v.codes]));
  const only = (r, code) => !r.ready && r.codes.join() === code;
  check('X-10', 'exception-record tampering → not ready: comment altered / not canonical → RECORD_INVALID; comment removed → RECORD_MISSING; audit row altered, deleted or closed, or its run altered → AUDIT_MISMATCH; approval forged in both → RECORD_INVALID; consistent forgery admitting a new row → RECORD_INVALID (above the approved maximum); definition changed → CONSTRAINT_INCOMPATIBLE',
    only(t10.commentAltered, 'CONSTRAINT_EXCEPTION_RECORD_INVALID') && only(t10.commentNotCanonical, 'CONSTRAINT_EXCEPTION_RECORD_INVALID') && only(t10.commentRemoved, 'CONSTRAINT_EXCEPTION_RECORD_MISSING')
    && only(t10.auditAltered, 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH') && only(t10.auditDeleted, 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH') && only(t10.auditClosed, 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH')
    && !t10.runAltered.ready && t10.runAltered.codes.join() === 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH' && only(t10.approvalForgedBoth, 'CONSTRAINT_EXCEPTION_RECORD_INVALID')
    && only(t10.forgedExtraRow, 'CONSTRAINT_EXCEPTION_RECORD_INVALID') && only(t10.definitionChanged, 'CONSTRAINT_INCOMPATIBLE'), notes.tamper);
  const ve10 = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(`${PREFIX}x_10a`) }));
  check('X-10b', 'validate-exceptions on a tampered record → refused (EXCEPTION_RECORD_INVALID), nothing validated', ve10.refusal?.code === 'EXCEPTION_RECORD_INVALID' && (await withDb(`${PREFIX}x_10a`, unvalidated)).length === 6, { got: ve10.refusal?.code ?? ve10.outcome });

  // X-10r (F-8): a restricted application role (SELECT/DML on the data, read-only on the records) cannot change
  // records, comments or constraints; readiness reports it; without read access to the audit table it fails closed.
  const XR = `${PREFIX}x_10r`; await createDb(XR, XM);
  const pw = randomBytes(18).toString('base64url');
  await adminQ(`DROP ROLE IF EXISTS ${qi(APP_ROLE)}`);
  await adminQ(`CREATE ROLE ${qi(APP_ROLE)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${ql(pw)}`);
  let role;
  try {
    await withDb(XR, async (c) => {
      await c.query(`GRANT USAGE ON SCHEMA public TO ${qi(APP_ROLE)}`);
      await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${qi(APP_ROLE)}`);
      await c.query(`GRANT USAGE ON SCHEMA tempworks_reconciliation TO ${qi(APP_ROLE)}`);
      await c.query(`GRANT SELECT ON tempworks_reconciliation.r1_fk_exceptions, tempworks_reconciliation.r1_runs TO ${qi(APP_ROLE)}`);
    });
    const u = new URL(dbUrl(XR)); u.username = APP_ROLE; u.password = pw; const appUrl = u.toString();
    const rdApp = await readinessAt(appUrl);
    const tries = await (async () => { const c = new Client({ connectionString: appUrl }); await c.connect(); try {
      const t = async (sql, p) => sqlState(() => c.query(sql, p));
      return {
        comment: await t(`COMMENT ON CONSTRAINT ${qi(cw.constraint)} ON ${qi(cw.table)} IS NULL`),
        auditUpdate: await t(`UPDATE tempworks_reconciliation.r1_fk_exceptions SET resolved_at = now()`),
        auditInsert: await t(`INSERT INTO tempworks_reconciliation.r1_fk_exceptions (constraint_name, table_name, plan_sha256, record, record_sha256) SELECT constraint_name, table_name, plan_sha256, record, md5(record_sha256) FROM tempworks_reconciliation.r1_fk_exceptions LIMIT 1`),
        auditDelete: await t(`DELETE FROM tempworks_reconciliation.r1_fk_exceptions`),
        runsUpdate: await t(`UPDATE tempworks_reconciliation.r1_runs SET spec_sha256 = spec_sha256`),
        validate: await t(`ALTER TABLE ${qi(cw.table)} VALIDATE CONSTRAINT ${qi(cw.constraint)}`),
        dropConstraint: await t(`ALTER TABLE ${qi(cw.table)} DROP CONSTRAINT ${qi(cw.constraint)}`),
        replicaMode: await t(`SET session_replication_role = replica`),
        newOrphan: await sqlState(() => inject(c, att, { rows: 1, keys: att.maxMissingKeys, from: att.maxRows })),
      };
    } finally { await c.end(); } })();
    await withDb(XR, (c) => c.query(`REVOKE SELECT ON tempworks_reconciliation.r1_fk_exceptions FROM ${qi(APP_ROLE)}`));
    const rdNoAudit = await readinessAt(appUrl);
    role = { ready: rdApp.ready, modifiable: [...new Set(rdApp.validationPending.map((p) => JSON.stringify(p.modifiableByCurrentRole)))], tries, withoutAuditRead: codes(rdNoAudit) };
  } finally {
    await withDb(XR, (c) => c.query(`DROP OWNED BY ${qi(APP_ROLE)}`)).catch(() => {});
    await adminQ(`DROP ROLE IF EXISTS ${qi(APP_ROLE)}`).catch(() => {});
  }
  notes.restrictedRole = role;
  const denied = (s) => s === '42501';
  check('X-10r', 'F-8: a restricted application role — readiness ready and reports modifiable {constraintAndComment:false, auditRecord:false}; COMMENT, audit/run UPDATE/INSERT/DELETE, VALIDATE, DROP CONSTRAINT and replica mode all denied (42501); a new orphan refused (23503); without SELECT on the audit table readiness fails closed (AUDIT_UNREADABLE)',
    role.ready && role.modifiable.length === 1 && role.modifiable[0] === JSON.stringify({ constraintAndComment: false, auditRecord: false })
    && ['comment', 'auditUpdate', 'auditInsert', 'auditDelete', 'runsUpdate', 'validate', 'dropConstraint', 'replicaMode'].every((k) => denied(role.tries[k])) && role.tries.newOrphan === '23503'
    && role.withoutAuditRead.join() === 'CONSTRAINT_EXCEPTION_AUDIT_UNREADABLE', role);

  // X-11 NOT VALID on an unlisted foreign key.
  const X11 = `${PREFIX}x_11`; await createDb(X11, XM);
  const fk11 = await withDb(X11, async (c) => {
    const f = (await c.query(`SELECT x.conname, pg_get_constraintdef(x.oid) AS def FROM pg_constraint x WHERE x.conrelid = 'public.vehicle_driver_assignments'::regclass AND x.contype = 'f' AND x.convalidated ORDER BY 1 LIMIT 1`)).rows[0];
    await c.query(`ALTER TABLE vehicle_driver_assignments DROP CONSTRAINT ${qi(f.conname)}`);
    await c.query(`ALTER TABLE vehicle_driver_assignments ADD CONSTRAINT ${qi(f.conname)} ${f.def} NOT VALID`);
    return f.conname;
  });
  const rd11 = await readiness(X11); const v11a = await up(X11, 'verify', '6'); const v11b = await up(X11, 'verify', '7');
  check('X-11', 'NOT VALID on a foreign key outside the approved list → CONSTRAINT_NOT_VALIDATED; verify NOT_READY with 6 or 7 acknowledged (no acknowledgement can admit it)', !rd11.ready && codes(rd11).join() === 'CONSTRAINT_NOT_VALIDATED' && rd11.failures.some((f) => f.object.includes(fk11)) && v11a.outcome === 'NOT_READY' && v11b.outcome === 'NOT_READY', { failures: rd11.failures, verify: [v11a.outcome, v11b.outcome] });

  // X-12 backup / restore in the TempWorks formats.
  const x12 = await backupRoundTrips({ x, XM, d0Cols: d0, readiness, rdBrief, dbState, codes, sqlState, injectOne: (c) => inject(c, att, { rows: 1, keys: att.maxMissingKeys, from: att.maxRows }) });
  notes.backupRestore = x12;
  check('X-12', 'backup/restore (custom pg_dump → pg_restore --exit-on-error --single-transaction; custom → --no-owner --no-acl; plain SQL export --no-owner --no-privileges → psql; in-app data-only restore): every row identical row by row, the same NOT VALID constraints, comments, exception audit rows, runs, precision archive and migration history, the same readiness and pending sets, the constraint still refuses a new orphan',
    x12.ok === true, x12);

  // X-13 guarded validation after a (synthetic) resolution.
  const X13 = `${PREFIX}x_13`; await createDb(X13, XM);
  const all = EX.map((e) => e.constraint).join(',');
  const ve0 = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(X13), approveValidation: all }));
  const veUnknown = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(X13), approveValidation: 'users_pkey' }));
  const doc = EX.find((e) => e.column === 'documentId');
  await withDb(X13, (c) => c.query(`UPDATE ${qi(doc.table)} x SET ${qi(doc.column)} = NULL WHERE ${qi(doc.column)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${qi(doc.refTable)} p WHERE p.${qi(doc.refColumn)} = x.${qi(doc.column)})`));
  const ve1 = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(X13) }));
  const ve2 = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(X13), approveValidation: doc.constraint }));
  const st13 = await withDb(X13, async (c) => ({ notValid: await unvalidated(c), comment: await commentOf(c, doc), audit: (await c.query(`SELECT resolved_at IS NOT NULL AS closed, resolution->>'outcome' AS o FROM tempworks_reconciliation.r1_fk_exceptions WHERE constraint_name = $1`, [doc.constraint])).rows }));
  const v13a = await up(X13, 'verify', '6'); const v13b = await up(X13, 'verify', '5');
  const out = (ev, name) => ev.results?.find((r) => r.constraint === name)?.outcome;
  check('X-13', 'validate-exceptions: with rows left every constraint stays PENDING even when approved (NO_CHANGE); unknown name refused; after the synthetic resolution of one set → READY_TO_VALIDATE, then with approval VALIDATED (constraint validated, comment removed, audit row closed); verify 6 refused, 5 → OK_PENDING_VALIDATION',
    ve0.outcome === 'NO_CHANGE' && EX.every((e) => out(ve0, e.constraint) === 'PENDING') && veUnknown.refusal?.code === 'UNKNOWN_CONSTRAINT'
    && ve1.outcome === 'NO_CHANGE' && out(ve1, doc.constraint) === 'READY_TO_VALIDATE' && ve2.outcome === 'VALIDATED' && out(ve2, doc.constraint) === 'VALIDATED'
    && !st13.notValid.includes(doc.constraint) && st13.notValid.length === 5 && st13.comment === null && st13.audit.length === 1 && st13.audit[0].closed && st13.audit[0].o === 'VALIDATED'
    && v13a.outcome === 'REFUSED' && v13b.outcome === 'OK_PENDING_VALIDATION', { ve0: ve0.outcome, ve1: ve1.results, ve2: ve2.results?.filter((r) => r.outcome === 'VALIDATED'), state: st13, verify: [v13a.outcome, v13b.outcome] });
  await withDb(X13, async (c) => { for (const e of EX.filter((y) => y !== doc)) await c.query(`DELETE FROM ${qi(e.table)} x WHERE ${qi(e.column)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${qi(e.refTable)} p WHERE p.${qi(e.refColumn)} = x.${qi(e.column)})`); });
  const ve3 = await tryRun(() => R.validateExceptions({ ...ST, url: dbUrl(X13), approveValidation: EX.filter((y) => y !== doc).map((e) => e.constraint).join(',') }));
  const rd13 = await readiness(X13); const v13c = await up(X13, 'verify'); const v13d = await up(X13, 'verify', '1');
  const left = await withDb(X13, async (c) => ({ notValid: (await unvalidated(c)).length, comments: (await c.query(`SELECT count(*)::int AS n FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND starts_with(obj_description(x.oid, 'pg_constraint'), $1)`, [RM.FK_EXCEPTION_COMMENT_PREFIX])).rows[0].n, open: (await c.query(`SELECT count(*)::int AS n FROM tempworks_reconciliation.r1_fk_exceptions WHERE resolved_at IS NULL`)).rows[0].n }));
  check('X-13b', 'after every set is resolved (synthetic) and validated: 0 NOT VALID, no exception comment, no open audit row; readiness fullyValidated; verify without a count → plain OK; with a count → refused', ve3.outcome === 'VALIDATED' && left.notValid === 0 && left.comments === 0 && left.open === 0 && rd13.ready && rd13.fullyValidated && v13c.outcome === 'OK' && v13d.outcome === 'REFUSED', { left, verify: [v13c.outcome, v13d.outcome] });
}

const NOT_CONNECTED = /fe_sendauth|no password supplied|password authentication failed|connection to server .* failed|could not connect to server|Password( for user [^:]*)?:/i;

/** X-12: the database backup formats TempWorks produces, restored and compared with the source. */
async function backupRoundTrips({ x, XM, d0Cols, readiness, rdBrief, dbState, codes, sqlState, injectOne }) {
  const { PREFIX, createDb, withDb, dbUrl, R, serverUrl, pgBin } = x;
  // Password: the URL's, else PGPASSWORD of this process (doc 99 §8.2: passwordless URL + PGPASSWORD), else
  // PGPASSFILE / the default pgpass file. Only in the child's environment; every call passes --no-password.
  const { env, redact } = pgClientEnv(serverUrl);
  const tool = (name, args) => { const r = spawnSync(pgBin ? join(pgBin, name) : name, [noPrompt[name], ...args], { env, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 30 * 60 * 1000 }); return { status: r.status, err: redact(String(r.stderr ?? '') + (r.error ? ` ${r.error.message}` : '')).slice(-600) }; };
  const ver = spawnSync(pgBin ? join(pgBin, 'pg_dump') : 'pg_dump', ['--version'], { encoding: 'utf8' });
  const serverMajor = await withDb(XM, async (c) => Math.floor(Number((await c.query(`SHOW server_version_num`)).rows[0].server_version_num) / 10000));
  const clientMajor = Number(/(\d+)\.\d+/.exec(ver.stdout ?? '')?.[1] ?? 0);
  const res = { pgDump: (ver.stdout ?? '').trim() || null, serverMajor, variants: {}, ok: false };
  if (!clientMajor || clientMajor < serverMajor) { res.problem = `pg_dump ${clientMajor || 'not found'} < server ${serverMajor}: pass --pg-bin=<PostgreSQL ${serverMajor}+ bin directory>`; return res; }
  const dir = mkdtempSync(join(tmpdir(), 'tw-x12-'));
  try {
    const custom = join(dir, 'database.dump'); const plain = join(dir, 'database.sql');
    const src = { state: await dbState(XM), rd: rdBrief(await readiness(XM)), fp: await R.fingerprint({ url: dbUrl(XM), localOnly: true }) };
    const srcRows = await withDb(XM, (c) => rowDigests(c, d0Cols));
    // scripts/dr/backup.sh: pg_dump --format=custom.  Direct ZIP export: pg_dump --format=plain --no-owner --no-privileges.
    const dumps = { custom: tool('pg_dump', ['--format=custom', `--file=${custom}`, '--dbname', XM]), plain: tool('pg_dump', ['--format=plain', '--no-owner', '--no-privileges', `--file=${plain}`, '--dbname', XM]) };
    const variants = {
      'custom→pg_restore (scripts/dr/restore.sh)': { db: `${PREFIX}x_12a`, run: (db) => tool('pg_restore', ['--dbname', db, '--exit-on-error', '--single-transaction', custom]) },
      'custom→pg_restore --no-owner --no-acl (restore.sh --no-owner; in-app FULL into an empty database)': { db: `${PREFIX}x_12b`, run: (db) => tool('pg_restore', ['--dbname', db, '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', custom]) },
      'in-app Full Restore over the live database (pg_restore --clean --if-exists --no-owner --no-acl)': { db: `${PREFIX}x_12e`, template: XM, run: (db) => tool('pg_restore', ['--dbname', db, '--no-owner', '--no-acl', '--clean', '--if-exists', custom]), tolerated: [0, 1] },
      // Negative control: the former truncation (public only) duplicates the precision archive — X-12 must detect it.
      'NEGATIVE CONTROL: former Clean Data Restore (public tables only)': { db: `${PREFIX}x_12n`, template: XM, negative: true, prepare: (c) => c.query(`DO $$ DECLARE l text; BEGIN SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY schemaname, tablename) INTO l FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'system_backups'; EXECUTE 'TRUNCATE TABLE ' || l || ' RESTART IDENTITY CASCADE'; END $$`), run: (db) => tool('pg_restore', ['--dbname', db, '--no-owner', '--no-acl', '--data-only', '--disable-triggers', custom]), tolerated: [0, 1] },
      'plain SQL export (direct ZIP database.sql)→psql': { db: `${PREFIX}x_12c`, run: (db) => tool('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-d', db, '-f', plain]) },
      'in-app Clean Data Restore (BackupService.truncateAllTables: public + tempworks_reconciliation, then pg_restore --data-only --disable-triggers --no-owner --no-acl)': { db: `${PREFIX}x_12d`, template: XM, prepare: (c) => c.query(`DO $$ DECLARE l text; BEGIN SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY schemaname, tablename) INTO l FROM pg_tables WHERE (schemaname = 'public' AND tablename <> 'system_backups') OR schemaname = 'tempworks_reconciliation'; EXECUTE 'TRUNCATE TABLE ' || l || ' RESTART IDENTITY CASCADE'; END $$`), run: (db) => tool('pg_restore', ['--dbname', db, '--no-owner', '--no-acl', '--data-only', '--disable-triggers', custom]), tolerated: [0, 1] },
    };
    let ok = dumps.custom.status === 0 && dumps.plain.status === 0 && !NOT_CONNECTED.test(dumps.custom.err) && !NOT_CONNECTED.test(dumps.plain.err);
    res.dumps = Object.fromEntries(Object.entries(dumps).map(([k, v]) => [k, v.status === 0 ? 'OK' : v.err]));
    for (const [name, v] of Object.entries(variants)) {
      await createDb(v.db, v.template ?? null);
      if (v.prepare) await withDb(v.db, v.prepare);
      const r = v.run(v.db);
      // The client must have reached the server: a variant built from a template copy of the source would otherwise
      // compare as identical even when pg_restore never connected (exit 1 is tolerated for --clean / --data-only).
      const connected = !NOT_CONNECTED.test(r.err);
      const statusOk = connected && (v.tolerated ?? [0]).includes(r.status);
      const state = await dbState(v.db); const rd = rdBrief(await readiness(v.db));
      const rows = compareDigests(srcRows, await withDb(v.db, (c) => rowDigests(c, d0Cols)));
      const fp = R.compareFingerprints(src.fp, await R.fingerprint({ url: dbUrl(v.db), localOnly: true }));
      const newOrphan = await withDb(v.db, (c) => sqlState(() => injectOne(c)));
      const same = { state: JSON.stringify(state) === JSON.stringify(src.state), readiness: JSON.stringify(rd) === JSON.stringify(src.rd), rows: rows.identical && rows.rowsCompared > 0, fingerprint: fp.outcome === 'IDENTICAL', enforcing: newOrphan === '23503' };
      const vok = v.negative ? statusOk && !same.state : statusOk && Object.values(same).every(Boolean) && rd.ready && rd.pending.length === 6;
      res.variants[name] = { restoreExit: r.status, connected, ...(statusOk ? {} : { error: r.err }), same, rowsCompared: rows.rowsCompared, notValid: state.notValid?.length, exceptionComments: state.comments?.length, auditRows: state.audit?.length, ready: rd.ready, pending: rd.pending.length, ...(v.negative ? { negativeControlDetected: vok, archiveRows: state.archive?.n, sourceArchiveRows: src.state.archive?.n } : {}), ok: vok };
      ok = ok && vok;
    }
    res.ok = ok;
    return res;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
