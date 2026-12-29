import { createHash } from 'node:crypto';
import { refuse, digest } from './plan.mjs';
const qi = (s) => '"' + s.replaceAll('"', '""') + '"';

// Derive the historical projection only from the pinned additions. Never infer a
// missing column or relax an owner, trigger, index, ACL, type or order check.
export async function projection(c, scripts) {
  const newTables = [...scripts[0].commands, ...scripts[3].commands].flatMap(
    (sql) => sql.match(/^CREATE TABLE "?(\w+)"?\s*\(/)?.[1] ?? [],
  );
  const additions = new Set();
  for (const sql of scripts[1].commands) {
    const [, table] = sql.match(/^ALTER TABLE "?(\w+)"?/);
    for (const [, name] of sql.matchAll(/ADD COLUMN "(\w+)"/g)) additions.add(table + '.' + name);
  }
  refuse(newTables.length === 30 && additions.size === 20, 'PROJECTION_SPEC');
  const result = await c.query(`SELECT relname,attname FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND attnum>0 AND NOT attisdropped
    ORDER BY relname COLLATE "C",attnum`);
  const columns = new Map();
  for (const { relname: t, attname: n } of result.rows) {
    if (newTables.includes(t) || additions.has(t + '.' + n)) continue;
    if (!columns.has(t)) columns.set(t, []);
    columns.get(t).push(n);
  }
  refuse(columns.size === 88 && [...columns.values()].flat().length === 1118, 'PROJECTION');
  return columns;
}
export async function lockTables(c, columns) {
  await c.query(
    'LOCK TABLE ' + [...columns.keys()].map((t) => 'public.' + qi(t)).join(',') + ' IN SHARE MODE NOWAIT',
  );
}

// Only fixed-width digests leave PostgreSQL. Sort on bytes, preserve duplicate
// rows and NULLs, and stream hashes in bounded batches. Never print a row/hash.
export async function fingerprint(c, columns) {
  const acc = createHash('sha256');
  let total = 0;
  for (const [name, fields] of columns) {
    const row = 'ROW(' + fields.map(qi).join(',') + ')::text';
    await c.query(`DECLARE ao_rows NO SCROLL CURSOR FOR
      SELECT sha256(convert_to(${row},'UTF8')) AS h FROM public.${qi(name)} ORDER BY 1`);
    let n = 0;
    for (;;) {
      const { rows } = await c.query('FETCH FORWARD 2048 FROM ao_rows');
      for (const { h } of rows) acc.update(h);
      n += rows.length;
      if (rows.length < 2048) break;
    }
    await c.query('CLOSE ao_rows');
    acc.update(digest([name, fields, n]));
    total += n;
  }
  const sequences = await c.query(
    `SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='S' ORDER BY relname COLLATE "C"`,
  );
  for (const { relname } of sequences.rows) {
    const { rows } = await c.query('SELECT last_value::text,is_called FROM public.' + qi(relname));
    acc.update(digest([relname, rows]));
  }
  return { total, sha: acc.digest('hex') };
}
