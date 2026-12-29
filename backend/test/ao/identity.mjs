// Read-only evidence for the pre-existing objects, including implicit FK triggers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fullCatalog } from '../../../docs/software2-improvements/evidence/ao-1a/tools/lib.mjs';

export const sha = (x) => createHash('sha256').update(x).digest('hex');
export const digest = (obj) =>
  sha(JSON.stringify(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
export const qi = (n) => '"' + n.replaceAll('"', '""') + '"';
const frame = (s) => (s === null ? 'N;' : 'V' + Buffer.byteLength(s) + ':' + s + ';');
const frames = (row) => row.map(frame).join('');
const rows = async (c, sql, params) => (await c.query(sql, params)).rows;

export async function catalog(c) {
  const map = await fullCatalog(c);
  for (const { k, v } of await rows(
    c,
    `
    SELECT 'sort:'||t.typname||'.'||e.enumlabel AS k, e.enumsortorder::text AS v
    FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typnamespace='public'::regnamespace
    UNION ALL
    SELECT 'attr:'||relname||'.'||attname, concat_ws('/',attcompression,attstattarget,atthasmissing)
    FROM pg_attribute JOIN pg_class ON attrelid=oid
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND attnum>0 AND NOT attisdropped
    UNION ALL
    SELECT 'live:'||relname, indislive::text FROM pg_index JOIN pg_class ON indexrelid=oid
    WHERE relnamespace='public'::regnamespace
    UNION ALL
    SELECT 'comment:'||relname||'.'||objsubid, description FROM pg_description JOIN pg_class ON objoid=oid
    WHERE classoid='pg_class'::regclass AND relnamespace='public'::regnamespace
    UNION ALL
    SELECT 'notnull:'||relname||'.'||conname, pg_get_constraintdef(x.oid)
    FROM pg_constraint x JOIN pg_class r ON x.conrelid=r.oid
    WHERE r.relnamespace='public'::regnamespace AND x.contype='n'`,
  ))
    map[k] = v;
  return map;
}

export async function layout(c) {
  const out = {};
  for (const r of await rows(
    c,
    `SELECT relname,attname, format_type(atttypid,atttypmod) AS type,
      array_position(i.indkey,attnum) AS pk
    FROM pg_attribute a JOIN pg_class t ON a.attrelid=t.oid
    LEFT JOIN pg_index i ON i.indrelid=t.oid AND i.indisprimary
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND attnum>0 AND NOT attisdropped
    ORDER BY relname COLLATE "C", attnum`,
  ))
    (out[r.relname] ??= []).push(r);
  return out;
}

// Convert to text in PostgreSQL, before pg can round timestamps or numerics.
// Compare the complete original projection, even on tables without keys.
export async function fingerprint(c, original, exceptions) {
  const tables = {},
    orphans = {};
  let microseconds = 0,
    count = 0;
  for (const [name, cols] of Object.entries(original)) {
    const names = cols.map((r) => r.attname);
    const pk = cols
      .filter((r) => r.pk !== null)
      .sort((a, b) => a.pk - b.pk)
      .map((r) => names.indexOf(r.attname));
    const times = cols.flatMap((r, i) => (r.type.startsWith('timestamp') ? [i] : []));
    const data = (
      await c.query({
        rowMode: 'array',
        text: 'SELECT ' + names.map((n) => qi(n) + '::text').join(',') + ' FROM public.' + qi(name),
      })
    ).rows;
    const hashes = data
      .map((values) => {
        const hash = sha(frames(values));
        const key = pk.length ? frames(pk.map((i) => values[i])) : hash;
        for (const i of times) if (/\.\d{3}\d{1,3}/.test(values[i] ?? '')) microseconds++;
        return key + '=' + hash;
      })
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    tables[name] = sha(frame(name) + frames(names) + frame(String(data.length)) + hashes.join('\n'));
    count += data.length;
  }
  for (const e of exceptions) {
    const data = await rows(
      c,
      `SELECT x.${qi(e.rowKey)}::text AS id,x.${qi(e.column)}::text AS missing
      FROM ${qi(e.table)} x WHERE x.${qi(e.column)} IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM ${qi(e.refTable)} p WHERE p.${qi(e.refColumn)}=x.${qi(e.column)})`,
    );
    orphans[e.constraint] = {
      count: data.length,
      sha256: sha(
        data
          .map((r) => frames([e.constraint, r.id, r.missing]))
          .sort()
          .join('\n'),
      ),
    };
  }
  const triggers = await rows(
    c,
    `SELECT t.* FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid
    WHERE r.relnamespace='public'::regnamespace AND relname=ANY($1::text[]) ORDER BY t.oid`,
    [Object.keys(original)],
  );
  const sequences = await rows(
    c,
    "SELECT sequencename,last_value FROM pg_sequences WHERE schemaname='public' ORDER BY 1",
  );
  return {
    count,
    microseconds,
    tables,
    orphans,
    triggers: sha(JSON.stringify(triggers)),
    triggerCount: triggers.length,
    sequences,
  };
}

export async function assertAdditions(c, spec, old) {
  const all = await layout(c);
  assert.deepEqual(Object.keys(all).sort(), [...Object.keys(old), ...Object.keys(spec.tables)].sort());
  const cols = (t) => all[t].map((r) => r.attname).sort();
  for (const [t, list] of Object.entries(spec.tables)) {
    assert.deepEqual(cols(t), [...list].sort(), t);
    if (t !== 'release_migration_history')
      assert.equal((await c.query('SELECT 1 FROM ' + qi(t) + ' LIMIT 1')).rowCount, 0, t);
  }
  for (const [t, list] of Object.entries(old)) {
    const extra = spec.additions[t] ?? [];
    assert.deepEqual(cols(t), [...list.map((r) => r.attname), ...extra].sort(), t);
    if (!extra.length) continue;
    assert.equal(
      (
        await c.query(
          'SELECT 1 FROM ' + qi(t) + ' WHERE num_nonnulls(' + extra.map(qi).join(',') + ')>0 LIMIT 1',
        )
      ).rowCount,
      0,
      t,
    );
    assert.equal(
      (
        await c.query(
          `SELECT 1 FROM pg_attribute WHERE attrelid=$1::regclass AND attname=ANY($2)
      AND (attnotnull OR atthasdef OR atthasmissing OR attidentity<>'' OR attgenerated<>'')`,
          [t, extra],
        )
      ).rowCount,
      0,
      t,
    );
  }
  const fresh = Object.keys(spec.tables);
  const actual = await rows(
    c,
    `SELECT conrelid::regclass::text AS child,confrelid::regclass::text AS parent,
    ARRAY(SELECT attname::text FROM unnest(conkey) WITH ORDINALITY a(k,ord) JOIN pg_attribute ON attrelid=conrelid AND attnum=k ORDER BY ord) AS cols,
    ARRAY(SELECT attname::text FROM unnest(confkey) WITH ORDINALITY a(k,ord) JOIN pg_attribute ON attrelid=confrelid AND attnum=k ORDER BY ord) AS refs,
    confupdtype::text||confdeltype::text AS actions, convalidated AS valid
    FROM pg_constraint WHERE contype='f' AND (conrelid::regclass::text=ANY($1) OR confrelid::regclass::text=ANY($1))`,
    [fresh],
  );
  const expected = spec.relationships
    .filter((r) => r.mech === 'FK')
    .map((r) => {
      const more = r.parent === 'private_profile_notes' ? ['tenantId'] : [];
      return {
        child: r.child,
        parent: r.parent,
        cols: [r.col, ...more],
        refs: [r.pcol, ...more],
        actions: 'rr',
        valid: true,
      };
    });
  assert.equal(expected.length, 10);
  const byKey = (r) => JSON.stringify(r);
  assert.deepEqual(actual.map(byKey).sort(), expected.map(byKey).sort());
  assert.equal(
    (await c.query(`SELECT 1 FROM pg_index WHERE NOT (indisvalid AND indisready AND indislive)`)).rowCount,
    0,
  );
}
