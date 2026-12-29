// Only test known structures on the newly provisioned fixture. All test DML rolls back.
import assert from 'node:assert/strict';
import { sha, qi, layout } from './identity.mjs';
export function sqlReview(scripts, lock) {
  assert.deepEqual(
    scripts.map(({ file, hash, commands }) => ({ file, hash, count: commands.length })),
    lock.descriptors,
  );
  for (const [i, s] of scripts.entries()) {
    assert.equal(sha(s.raw), lock.descriptors[i].hash);
    for (const sql of s.commands) {
      assert.match(
        sql,
        /^(?:CREATE (?:TYPE|TABLE|(?:UNIQUE )?INDEX) |ALTER TABLE [^ ]+ ADD (?:COLUMN|CONSTRAINT) )/,
      );
      assert.doesNotMatch(
        sql,
        /\b(?:DROP|RENAME|EXECUTE|TRUNCATE|INSERT|ALTER COLUMN|IF NOT EXISTS|ON DELETE CASCADE|ON UPDATE CASCADE)\b/i,
      );
    }
  }
}
export function mutations(scripts, lock) {
  const prohibited = [
    'DROP TABLE employees',
    'ALTER TABLE employees DROP COLUMN id',
    'ALTER TABLE users RENAME TO old',
    'ALTER TABLE applicants ALTER COLUMN id TYPE uuid',
    'ALTER TYPE "AttendanceStatus" ADD VALUE \'OTHER\'',
    'UPDATE users SET "timeZone"=NULL',
    'TRUNCATE users',
    'DELETE FROM documents',
    'INSERT INTO settings DEFAULT VALUES',
    'UPDATE _prisma_migrations SET checksum=NULL',
    "ALTER TABLE employees ADD COLUMN x text NOT NULL DEFAULT 'x'",
    'CREATE INDEX x ON documents (id,"notificationsMutedAt")',
    'CREATE UNIQUE INDEX x ON users (id)',
    'CREATE TRIGGER x',
    'CREATE FUNCTION x()',
    'GRANT ALL ON users TO public',
    "DO $$ BEGIN EXECUTE 'DROP TABLE users'; END $$",
    'ALTER TABLE appointments ADD FOREIGN KEY ("tenantId") REFERENCES tenants(id)',
    'ALTER TABLE financial_records ADD FOREIGN KEY ("batchId") REFERENCES financial_batches(id)',
    'CREATE TABLE reports_name_owner_unique (id text)',
    'ALTER TABLE appointments ADD COLUMN "nameSnapshot" text',
    'ALTER TABLE users ADD CHECK (false)',
    'ALTER SEQUENCE x RESTART',
    'CREATE POLICY p ON users USING(false)',
  ];
  for (const statement of prohibited) {
    const changed = structuredClone(scripts);
    changed[0].raw += '\n' + statement + ';';
    assert.throws(() => sqlReview(changed, lock), assert.AssertionError);
  }
  return prohibited.length;
}

export async function behavior(c, spec, major) {
  const checks = [];
  async function rejected(label, sql, code) {
    await c.query('SAVEPOINT probe');
    await assert.rejects(
      c.query(sql),
      (e) =>
        e.code === code &&
        (!label.startsWith('protected note') || e.constraint === 'profile_note_reminders_privateNoteId_fkey'),
      label,
    );
    await c.query('ROLLBACK TO probe');
    checks.push(label);
  }
  await c.query('BEGIN');
  try {
    const count = async (t) => (await c.query('SELECT count(*)::int n FROM ' + qi(t))).rows[0].n;
    const oldCounts = async () => [
      await count('profile_notes'),
      await count('notification_email_outbox'),
      await count('notifications'),
    ];
    const original = await oldCounts();
    await c.query(`INSERT INTO private_profile_notes
      (id,"tenantId","ownerType","ownerId","authorId",visibility,"text","sourceType","createdAt","updatedAt")
      VALUES ('n','t','EMPLOYEE','e','a','AUTHOR','synthetic','PROFILE',now(),now())`);
    await rejected(
      'event tenant',
      `INSERT INTO private_profile_note_events VALUES ('a','n','wrong','SAVE','a',now(),null)`,
      '23503',
    );
    await rejected(
      'attachment tenant',
      `INSERT INTO private_profile_note_attachments VALUES
      ('a','n','wrong','k','f','text/plain',1,'s',now(),'a',null,null)`,
      '23503',
    );
    const reminder = (note, priv, tenant = 't') => `INSERT INTO profile_note_reminders
      (id,"noteId","privateNoteId","tenantId","assigneeId","remindAt","localDate","localTime","createdById")
      VALUES ('r',${note},${priv},'${tenant}','a',now(),'2026-12-28','10:00','a')`;
    await rejected('reminder tenant', reminder('NULL', "'n'", 'wrong'), '23503');
    await rejected('both notes', reminder("'p'", "'n'"), '23514');
    await rejected('neither note', reminder('NULL', 'NULL'), '23514');
    await c.query(reminder('NULL', "'n'"));
    const restrict = major === '18' ? '23001' : '23503';
    await rejected('protected note deletion', "DELETE FROM private_profile_notes WHERE id='n'", restrict);
    await rejected('protected note key', "UPDATE private_profile_notes SET id='x' WHERE id='n'", restrict);
    const link = (id, doc) => `INSERT INTO employment_contract_termination_links
      ("contractId","documentId","tenantId","linkedById","linkedAt") VALUES
      ('00000000-0000-0000-0000-00000000000${id}','${doc}','t','a',now())`;
    await c.query(link(1, 'd'));
    await rejected('contract uniqueness', link(1, 'e'), '23505');
    await rejected('document uniqueness', link(2, 'd'), '23505');
    await c.query('UPDATE employment_contract_termination_links SET "unlinkedAt"=now()');
    await c.query(link(2, 'd'));
    await c.query(`INSERT INTO notification_email_deferrals
      ("userId",email,"eventType",title,message,"notBefore",reason,"createdAt")
      VALUES ('u','u@example.invalid','TEST','sample','sample',now()+interval '1 day','WEEKEND',now())`);
    assert.equal(
      (await c.query('SELECT 1 FROM notification_email_deferrals WHERE "notBefore"<=now()')).rowCount,
      0,
    );
    const vehicle = `INSERT INTO vehicle_notifications VALUES ('v','t','car','u','VEHICLE_MOT_EXPIRING','title','msg',null,'k',null,now())`;
    await c.query(vehicle);
    await rejected('vehicle duplicate', vehicle.replace("'v'", "'v2'"), '23505');
    assert.deepEqual(await oldCounts(), original);
    checks.push('legacy isolation', 'deferred until due', 'relink after release');
    // Exercise new CHECKs on isolated copies, never update legacy rows.
    for (const [t, col, value] of [
      ['document_types', 'expiryReminderDays', 'ARRAY[3,7]'],
      ['documents', 'notificationsMuteReason', "'alone'"],
      ['profile_notes', 'sourceType', "'UNKNOWN'"],
      ['profile_notes', 'sourceType', "'WORKFLOW_STAGE'"],
      ['profile_notes', 'originalOwnerId', "'alone'"],
    ]) {
      const check = (
        await c.query(
          `SELECT pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint
        WHERE conrelid=$1::regclass AND contype='c' AND conname=ANY($2)`,
          [
            t,
            [
              'document_types_expiry_reminder_days_chk',
              'documents_notification_mute_chk',
              'profile_notes_source_type_chk',
              'profile_notes_stage_source_chk',
              'profile_notes_original_owner_chk',
            ],
          ],
        )
      ).rows;
      const probe = 'probe_' + checks.length;
      await c.query(
        `CREATE TEMP TABLE ${probe} AS SELECT ${spec.additions[t].map(qi).join(',')} FROM ${qi(t)} WITH NO DATA`,
      );
      for (const { expr } of check) await c.query(`ALTER TABLE ${probe} ADD CHECK (${expr})`);
      await c.query(`INSERT INTO ${probe} DEFAULT VALUES`);
      await rejected(
        t + '.' + col + ' ' + value,
        `INSERT INTO ${probe} (${qi(col)}) VALUES (${value})`,
        '23514',
      );
    }
    return checks;
  } finally {
    await c.query('ROLLBACK');
  }
}

// Validate every relationship endpoint. This is not authorization of an O3 write.
export async function inventory(c, spec) {
  const all = await layout(c);
  const ids = new Set(),
    counts = {};
  for (const r of spec.relationships) {
    const id = r.child + '.' + r.col;
    assert.ok(!ids.has(id), id);
    ids.add(id);
    for (const col of r.col.split('/'))
      assert.ok(
        all[r.child].some((x) => x.attname === col),
        id,
      );
    for (const parent of r.parent.split(' | '))
      assert.ok(
        all[parent]?.some((x) => x.attname === r.pcol),
        parent + '.' + r.pcol,
      );
    counts[r.mech] = (counts[r.mech] ?? 0) + 1;
  }
  assert.deepEqual(counts, { FK: 10, O3: 51, 'O3-poly': 5, 'O3-actor': 28 });
  return counts;
}
