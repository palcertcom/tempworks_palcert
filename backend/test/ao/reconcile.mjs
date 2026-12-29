import assert from 'node:assert/strict';
import { catalog, digest, qi } from './identity.mjs';

// A finding can disappear, be covered by a preserved native definition, or
// have an explicit replacement. Unknown findings stop the test.
export function reconcile(initial, final, ops, before, after, spec) {
  const decisions = [];
  const lookup = new Map(ops.map((o) => [(o.table ? o.table + '.' : '') + o.object, o]));
  const fk = (t, name) => spec.relationships.find((r) => r.child === t && name === t + '_' + r.col + '_fkey');
  for (const item of new Set([...initial, ...final])) {
    const [code, obj] = item.split(' '),
      [table, name] = obj.split('.');
    const phase = !initial.includes(item) ? 'revealed' : final.includes(item) ? 'retained' : 'cleared';
    const op = lookup.get(obj);
    let action, target;
    if (phase === 'cleared') {
      const path = {
        TABLE_MISSING: 'rel:' + obj,
        ENUM_MISSING: 'type:' + obj,
        COLUMN_MISSING: 'col:' + obj,
        CONSTRAINT_MISSING: 'con:' + obj,
        INDEX_MISSING: 'idx:' + name,
      }[code];
      assert.ok(after[path] && !before[path], item);
      action = 'add';
      target = path;
    } else if (op) {
      const path = code.startsWith('INDEX')
        ? 'idx:' + (op.from ?? name)
        : code.startsWith('CONSTRAINT')
          ? 'con:' + table + '.' + (op.from ?? name)
          : code.startsWith('ENUM')
            ? 'type:' + obj
            : 'col:' + obj;
      assert.equal(before[path], after[path], path);
      if (op.kind.startsWith('ADD_')) {
        assert.equal(after[path], undefined, path);
        action = op.kind === 'ADD_FOREIGN_KEY' ? 'application-parent' : 'omit-old-index';
        target = op.after;
      } else {
        assert.ok(after[path], path);
        action = table === 'NotificationType' ? 'vehicle-side-table' : 'preserve';
        target = table === 'NotificationType' ? 'vehicle_notifications' : path;
      }
    } else if (code === 'MIGRATION_NOT_APPLIED') {
      action = 'development-only';
      target = 'release_migration_history';
    } else if (code === 'CONSTRAINT_MISSING' && fk(table, name)) {
      const r = fk(table, name);
      assert.ok(r.mech.startsWith('O3'));
      action = 'application-reference';
      target = r.child + '.' + r.col + ' -> ' + r.parent;
    } else if (code === 'CONSTRAINT_INCOMPATIBLE' && fk(table, name)?.mech === 'FK') {
      action = 'restrict';
      target = 'con:' + obj;
      assert.match(after[target], /ON UPDATE RESTRICT ON DELETE RESTRICT/);
    } else if (obj === 'profile_notes.sourceType') {
      action = 'nullable-no-default';
      target = 'col:' + obj;
      assert.doesNotMatch(after[target], /NOT NULL|DEFAULT/);
    } else if (obj === 'profile_note_reminders.noteId') {
      action = 'exclusive-note';
      target = 'con:profile_note_reminders.reminder_exactly_one_note';
      assert.ok(after[target]);
    } else {
      const side = {
        profile_notes: 'private_profile_notes',
        employment_contracts: 'employment_contract_termination_links',
        notification_email_outbox: 'notification_email_deferrals',
        attendance_locked_periods: 'attendance_period_locks',
      };
      action = 'separate-storage';
      target = side[table];
      assert.ok(target && after['rel:' + target], item);
    }
    decisions.push({ code, object: obj, phase, action, target, reference: op?.id });
  }
  assert.equal(decisions.filter((d) => d.phase === 'cleared').length, 43);
  assert.equal(decisions.filter((d) => d.phase === 'retained').length, 206);
  assert.equal(decisions.filter((d) => d.phase === 'revealed').length, 22);
  return decisions;
}

export async function readHistory(c) {
  return (
    await c.query({
      rowMode: 'array',
      text: `SELECT id,"releaseId","migrationName","sqlSha256",
    "specSha256","gateEvidenceSha256","executedBy","startedAt"::text,"statementCount"
    FROM release_migration_history WHERE status='APPLIED' AND "finishedAt">="startedAt" ORDER BY id`,
    })
  ).rows;
}

// Restricted to the test contract. Never a production boot path.
export async function readiness(c, post, history, original, verify) {
  await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    assert.equal(digest(await catalog(c)), post, 'catalog mismatch');
    assert.deepEqual(await readHistory(c), history, 'AO history mismatch');
    assert.equal((await c.query('SELECT 1 FROM release_migration_history')).rowCount, history.length);
    assert.equal((await c.query('SELECT 1 FROM _prisma_migrations')).rowCount, 13);
    assert.deepEqual(await verify(), original);
    return 'PASS';
  } finally {
    await c.query('ROLLBACK');
  }
}

export async function parentProbes(c, ops, spec) {
  const absent = ops.filter((o) => o.kind === 'ADD_FOREIGN_KEY');
  assert.equal(absent.length, 40);
  const parents = [];
  for (const op of absent) {
    const m = /FOREIGN KEY \("?([^")]+)"?\) REFERENCES "?(\w+)"?\("?([^")]+)"?\)/.exec(op.after);
    assert.ok(m, op.id);
    parents.push([m[2], m[3]]);
  }
  for (const r of spec.relationships.filter((r) => r.mech !== 'FK')) {
    for (const t of r.parent.split(' | ')) parents.push([t, r.pcol]);
  }
  let populated = 0;
  await c.query('BEGIN');
  try {
    for (const [t, k] of parents) {
      const query =
        'SELECT ' + qi(k) + '::text AS ref FROM ' + qi(t) + ' WHERE ' + qi(k) + '::text=$1 FOR SHARE';
      assert.equal((await c.query(query, ['missing-probe'])).rowCount, 0);
      const id = (await c.query('SELECT ' + qi(k) + '::text AS ref FROM ' + qi(t) + ' LIMIT 1')).rows[0]?.ref;
      if (id !== undefined) {
        assert.equal((await c.query(query, [id])).rowCount, 1);
        populated++;
      }
    }
  } finally {
    await c.query('ROLLBACK');
  }
  return { paths: parents.length, found: populated, missing: parents.length };
}

// FOR SHARE must conflict with both a key change/delete and a non-key
// ownership update. Use the precise PostgreSQL row locks, no historical DML.
export async function contention(writer, other, ops) {
  const tested = [];
  for (const rule of ['CASCADE', 'SET NULL', 'RESTRICT', 'O3']) {
    const op = ops.find((o) => o.kind === 'ADD_FOREIGN_KEY' && o.after.includes('ON DELETE ' + rule));
    const t = rule === 'O3' ? 'employees' : /REFERENCES "?(\w+)"?\(/.exec(op.after)[1];
    const table = qi(t);
    for (const mode of ['UPDATE', 'NO KEY UPDATE']) {
      await writer.query('BEGIN');
      await other.query('BEGIN');
      let id,
        done = false;
      try {
        id = (await writer.query('SELECT id FROM ' + table + ' ORDER BY id LIMIT 1 FOR SHARE')).rows[0].id;
        const conflict = {
          text: 'SELECT id FROM ' + table + ' WHERE id=$1 FOR ' + mode + ' NOWAIT',
          values: [id],
        };
        await assert.rejects(other.query(conflict), (e) => e.code === '55P03');
        await other.query('ROLLBACK');
        await writer.query('COMMIT');
        done = true;
        assert.equal((await other.query(conflict)).rowCount, 1);
        tested.push(rule + ' / ' + mode);
      } finally {
        if (!done) {
          await writer.query('ROLLBACK');
          await other.query('ROLLBACK');
        }
      }
    }
  }
  return tested;
}
