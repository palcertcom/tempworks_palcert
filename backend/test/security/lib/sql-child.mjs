#!/usr/bin/env node
// Phase 7A — synchronous SQL execution for the fixture's B1–B3 rebuild of the
// original imported schema (scripts/release/lib/recipe-db.mjs is synchronous).
// Runs in a CHILD process so the caller can wait with spawnSync. It connects
// with the node `pg` driver as the fixture role only: the URL comes from the
// allow-listed child environment and is re-validated here (127.0.0.1, the
// instance port, an approved database, the fixture role). No client binary,
// no PG* variables, no admin access, no connection override.
//
//   node sql-child.mjs scalar   <sql>   → prints the first column of the first row
//   node sql-child.mjs file     <path>  → runs the file (simple query protocol)
//   node sql-child.mjs statements <path> → runs each statement of the file on
//        its own (autocommit), continuing after an error like psql without
//        ON_ERROR_STOP; prints one "ERROR: …" line per failed statement on
//        stderr and exits 0 (the caller verifies postconditions)
//
// Exit 0 on success; 3 on an SQL error (message on stderr); 2 on a safety refusal.
import { readFileSync } from 'node:fs';
import { backendRequire } from './paths.mjs';
import { SafetyError, assertSafeChildEnv, assertSafeDatabaseUrl } from './safety.mjs';

const [mode, arg] = process.argv.slice(2);
try {
  assertSafeChildEnv(process.env);
  assertSafeDatabaseUrl(process.env.DATABASE_URL);
} catch (e) {
  process.stderr.write(`sql-child: ${e.message}\n`);
  process.exit(e instanceof SafetyError ? 2 : 1);
}
if (!['scalar', 'file', 'statements'].includes(mode) || !arg) {
  process.stderr.write('usage: sql-child.mjs scalar <sql> | file <path> | statements <path>\n');
  process.exit(1);
}
/** Split SQL into statements: quotes, quoted identifiers, dollar quotes and comments respected. */
export function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') { const j = sql.indexOf('\n', i); const end = j < 0 ? sql.length : j; cur += sql.slice(i, end); i = end; continue; }
    if (two === '/*') { const j = sql.indexOf('*/', i + 2); const end = j < 0 ? sql.length : j + 2; cur += sql.slice(i, end); i = end; continue; }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      for (;;) { j = sql.indexOf(ch, j); if (j < 0) { j = sql.length; break; } if (sql[j + 1] === ch) { j += 2; continue; } j += 1; break; }
      cur += sql.slice(i, j); i = j; continue;
    }
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) { const tag = m[0]; const j = sql.indexOf(tag, i + tag.length); const end = j < 0 ? sql.length : j + tag.length; cur += sql.slice(i, end); i = end; continue; }
    }
    if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i += 1; continue; }
    cur += ch; i += 1;
  }
  if (cur.replace(/--[^\n]*/g, '').trim()) out.push(cur.trim());
  return out.filter((x) => x.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim());
}

const { Client } = backendRequire('pg');
const c = new Client({ connectionString: process.env.DATABASE_URL, application_name: 'secfix-recipe' });
try {
  await c.connect();
  if (mode === 'statements') {
    for (const st of splitStatements(readFileSync(arg, 'utf8'))) {
      if (/^(BEGIN|COMMIT)$/i.test(st.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim())) continue;
      try { await c.query(st); } catch (e) { process.stderr.write(`ERROR: ${e.message}\n`); }
    }
    await c.end();
    process.exit(0);
  }
  const text = mode === 'file' ? readFileSync(arg, 'utf8') : arg;
  const r = await c.query(text);
  if (mode === 'scalar') {
    const res = Array.isArray(r) ? r[r.length - 1] : r;
    const row = res.rows?.[0];
    const v = row ? Object.values(row)[0] : '';
    process.stdout.write(v === true ? 't' : v === false ? 'f' : v == null ? '' : String(v));
  }
  await c.end();
} catch (e) {
  process.stderr.write(`ERROR: ${e.message}\n`);
  try { await c.end(); } catch { /* already closed */ }
  process.exit(3);
}
