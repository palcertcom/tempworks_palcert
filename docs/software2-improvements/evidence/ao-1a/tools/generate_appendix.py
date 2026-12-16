#!/usr/bin/env python3
"""AO-1A: final A-F classification of every release-migration statement and the
generated appendix tables (doc 102A). Inputs: the R1 spec (traceability only),
the analysis outputs of analyse.mjs / prisma-diff.mjs. Read-only."""
import json, re, sys, collections, hashlib, os

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', '..'))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.getcwd(), 'ao-1a-out')
spec_path = f'{REPO}/backend/prisma/release/reconciliation/production-r1.json'
spec = json.load(open(spec_path))
spec_sha = hashlib.sha256(open(spec_path, 'rb').read()).hexdigest()
S = json.load(open(f'{OUT}/statements.json' if os.path.exists(f'{OUT}/statements.json') else f'{OUT}/statements-classified.json'))
P = json.load(open(f'{OUT}/prod-shaped-full-catalog.json'))
PC = json.load(open(f'{OUT}/prod-shaped-catalog.json'))
E = json.load(open(f'{REPO}/backend/prisma/release/expected-schema.json'))
ptables = {k.split(':', 1)[1] for k in P if k.startswith('rel:') and '#' not in k}

def md(s):
    return str(s).replace('|', '\\|').replace('\n', ' ')

def short(sql, n=110):
    s = re.sub(r'\s+', ' ', sql).strip()
    return s if len(s) <= n else s[:n - 1] + '…'

def ids(comment):
    m = re.search(r'\[(S\d+(?:, S\d+)*)\]', comment)
    if not m: return ''
    l = m.group(1).split(', ')
    return l[0] if len(l) == 1 else f'{l[0]}–{l[-1]}'

def classify(r):
    sql = re.sub(r'\s+', ' ', r['sql'])
    mig = r['migration']
    changes = [c for c in r['catalog'] if not c['path'].endswith(('#attnum', '#owner'))]
    data_ins = any(d['rowsNotInOriginal'] for d in r['data'])
    data_mod = any(d['originalRowsGone'] for d in r['data'])
    observed = 'no change' if not changes and not r['data'] else ''
    if r['data']:
        observed = '; '.join(f"{d['table']}: +{d['rowsNotInOriginal']} rows / {d['originalRowsGone']} original rows changed" for d in r['data'])
    if changes:
        cnt = collections.Counter(c['kind'] + ' ' + c['path'].split(':')[0] for c in changes)
        observed = (observed + '; ' if observed and observed != 'no change' else '') + ', '.join(f'{v}× {k}' for k, v in sorted(cnt.items()))
    if r['status'] == 'error':
        observed = 'not run alone (LOCK TABLE needs the migration transaction)' if 'LOCK TABLE' in sql else 'ERROR ' + r.get('error', '')
    # ---- consolidation: every object it creates already exists in production ----
    if mig.startswith('saas_p7a_1'):
        if re.search(r'\bUPDATE "vehicles"', sql) or re.search(r'ALTER COLUMN "\w+" TYPE', sql):
            return 'D+E', observed, 'Converts existing enum columns to text and rewrites historical values when the guard matches. No-op on the verified production shape; prohibited code. Excluded from AO-1.'
        if re.search(r'DROP CONSTRAINT|DROP INDEX', sql):
            return 'D', observed, 'Drops existing constraints or indexes when present. No-op on the verified production shape; prohibited code. Excluded from AO-1.'
        if 'ADD VALUE' in sql:
            return 'D', observed, 'Adds labels to an existing enum when missing. No-op on production (the labels exist); prohibited code. Excluded from AO-1.'
        if re.match(r'INSERT INTO "system_settings"', sql):
            return 'E', observed, 'Inserts a historical settings row when the key is missing. Prohibited auto-insert. Excluded; the application treats a missing key as its built-in default (read-only fallback).'
        if re.match(r'INSERT INTO "financial_record_deductions"', sql):
            return 'E', observed, 'Historical backfill derived from financial_records. Prohibited. Excluded.'
        if re.match(r'INSERT INTO', sql):
            return 'E', observed, 'Seeds reference rows into an existing table when it is empty. Prohibited auto-insert. Excluded; empty-table defaults become an application read fallback.'
        return 'A', observed, 'Existing object, already present in production with its production definition. No change. Excluded from AO-1 and replaced by a read-only recognition check.'
    # ---- SEC-35 ----
    if mig.startswith('saas_sec35'):
        if 'LOCK TABLE' in sql: return 'A', observed, 'Table lock only.'
        if sql.startswith('DO $$'): return 'A', observed, 'Read-only guard or verification (raises an exception, changes nothing).'
        if re.search(r'DROP CONSTRAINT|DROP INDEX', sql):
            return 'D', observed, 'Removes an existing attendance-lock uniqueness constraint or index. Prohibited. Replaced by the additive lock-extension table (doc 102 §9).'
        if 'CREATE UNIQUE INDEX' in sql:
            return 'F', observed, 'New uniqueness on existing columns of an existing table. Constrains existing data and behaviour. Replaced by the uniqueness of the new extension table.'
        if 'CREATE INDEX' in sql:
            return 'C', observed, 'Non-unique lookup index on existing columns. Not needed by the redesign; not part of AO-1.'
        return 'A', observed, 'Read-only guard or verification.'
    # ---- the twelve feature migrations ----
    tags = set(); notes = []
    for c in changes:
        typ, name = c['path'].split(':', 1)
        after = c['after'] or ''
        if c['kind'] != 'added':
            if c['path'] in P: tags.add('D'); notes.append(f'modifies existing {c["path"]}')
            continue
        if typ == 'rel':
            tags.add('B'); continue
        if typ == 'col':
            t, col = name.split('.', 1)
            if t in ptables:
                if 'NOT NULL' in after and 'DEFAULT' in after:
                    tags.add('F'); notes.append(f'{t}.{col} NOT NULL DEFAULT fills every historical row')
                elif 'NOT NULL' in after:
                    tags.add('F'); notes.append(f'{t}.{col} NOT NULL')
                else:
                    tags.add('B')
            continue
        if typ == 'type': tags.add('B'); continue
        if typ == 'idx':
            t = re.search(r' ON public\.(\w+)', after).group(1)
            tags.add('C' if t in ptables else 'B')
            if t in ptables: notes.append(f'index {name} on existing table {t}')
            continue
        if typ == 'con':
            t, cn = name.split('.', 1)
            ref = re.search(r'REFERENCES (\w+)\(', after)
            if t in ptables:
                tags.add('C'); notes.append(f'{"FK" if after.startswith("f:") else "constraint"} {cn} on existing table {t}')
            elif ref and ref.group(1) in ptables:
                tags.add('C'); notes.append(f'FK {cn} → existing {ref.group(1)} ({re.search(r"ON DELETE (SET NULL|CASCADE|RESTRICT|NO ACTION)", after).group(1)})')
            else:
                tags.add('B')
            continue
        tags.add('C'); notes.append(c['path'])
    if data_mod: tags.add('E')
    if not tags:
        return 'A', observed, 'Read-only guard or verification; no change.'
    order = ['F', 'E', 'D', 'C', 'B']
    cls = next(x for x in order if x in tags)
    return cls, observed, '; '.join(dict.fromkeys(notes)) or 'New structure only.'

rows = []
for r in S:
    cls, observed, note = classify(r)
    rows.append({'migration': r['migration'], 'n': r['n'], 'line': r['line'], 'ids': ids(r['comment']) if 'comment' in r else r.get('ids', ''), 'comment': r.get('comment', ''), 'error': r.get('error'), 'class': cls, 'status': r['status'], 'observed': observed, 'note': note, 'sql': r['sql'], 'catalog': r['catalog'], 'data': r['data']})
json.dump(rows, open(f'{OUT}/statements-classified.json', 'w'), indent=1)

lines = []
w = lines.append
w('# 102A — AO-1A appendices (generated)\n')
w('Generated by `evidence/ao-1a/tools/generate_appendix.py` from the R1 spec (traceability only, sha256 `%s`), the committed `expected-schema.json` and the AO-1A analysis outputs in `evidence/ao-1a/`. **Not executable. Nothing here is approved for execution.** Production definitions are those of the verified production-shaped catalog (doc 102 §0.2; evidence tier S, doc 102 §0.7).\n' % spec_sha)
w('**Revision 1 (2026-12-16).** B.1 counts hard deletes at the running production revision `1a0280f` as well as at the RC; C.1 and C.2 carry the revision-1 disposition of doc 102 (private notes isolated, termination link moved to a new table, outbox deferral staged, FKs to existing tables reassessed individually). A, B.2–B.4 and D are unchanged: they describe the 14 pending migrations and R1 as they are.\n')

# ---- Appendix A: 65 column changes ----
ops = [o for o in spec['operations'] if o['kind'] == 'ALTER_COLUMN']
w('## A. The 65 existing column changes proposed by R1 (all prohibited under AO-1)\n')
w('Production definition = the authoritative definition that stays. R1 proposal = the rejected change. AO-1 handling = how the application adapts instead (doc 102 §7).\n')
w('| # | R1 id | Table.column | Production definition (kept) | R1 proposed (rejected) | Change | AO-1 handling |')
w('|---|---|---|---|---|---|---|')
def parse(d):
    m = re.match(r'^(.*?)( NOT NULL)?( DEFAULT (.*))?$', d); return m.group(1), bool(m.group(2)), m.group(4)
handling_count = collections.Counter()
for i, o in enumerate(ops, 1):
    bt, bn, bd = parse(o['before']); at, an, ad = parse(o['after'])
    ch = []
    if bt != at: ch.append(f'type {bt} → {at}')
    if bn != an: ch.append('SET NOT NULL' if an else 'DROP NOT NULL')
    if bd != ad: ch.append('default ' + ('added' if bd is None else 'removed' if ad is None else f'{bd} → {ad}'))
    if bt != at and bt.startswith('timestamp'):
        h = f'Prisma `DateTime @db.{"Timestamptz" if "with time zone" in bt else "Timestamp"}({re.search(r"\((\d)\)", bt).group(1) if re.search(r"\((\d)\)", bt) else 6})`; values read and written as instants; sub-millisecond values never rewritten unless the field itself is edited'
        if bd != ad: h += '; default stays the production default'
    elif bt != at and bt == 'uuid':
        h = 'Prisma `String @db.Uuid`; application generates RFC 4122 ids (or uses the production default) and validates the uuid format'
    elif bt != at and at.startswith('"'):
        h = f'Prisma `String`; application-level validation against the {at.strip(chr(34))} label set; no DB conversion'
    elif bn != an:
        h = 'Prisma field optional (`?`) and null-safe reads; application writes a value' if not bn else 'Prisma field required; application never writes NULL; reads tolerate NULL defensively'
        if not bn and an: h = 'Prisma field optional; reads treat NULL as the documented default; writes always set a value'
    else:
        h = 'Prisma `@default(dbgenerated(...))` matching the production default, or the application sets the value explicitly'
    handling_count[h.split(';')[0]] += 1
    w(f'| {i} | {o["id"]} | `{o["table"]}.{o["object"]}` | `{md(o["before"])}` | `{md(o["after"])}` | {md(", ".join(ch))} | {md(h)} |')
w('')

# ---- Appendix B: constraints and indexes ----
def act(d, k):
    m = re.search(rf'ON {k} (SET NULL|SET DEFAULT|NO ACTION|CASCADE|RESTRICT)', d or ''); return m.group(1) if m else 'NO ACTION'
w('## B. Existing constraints and indexes affected by R1 (all prohibited under AO-1)\n')
w('### B.1 40 foreign keys absent in production (R1 `ADD_FOREIGN_KEY`)\n')
w('The relationship exists in the data model but production has no database foreign key. Under AO-1 none is added (an FK on an existing column is a constraint on an existing structure). The integrity guarantee is provided by the application (doc 102 §8.3).\n')
w('"Parent hard-deleted?" counts `<model>.delete(` / `<model>.deleteMany(` call sites in `backend/src` (tests excluded) at the running production revision `1a0280f` and at the analysed RC.\n')
w('| # | R1 id | Table | Column | → Parent | Dev ON DELETE | Parent hard-deleted? (1a0280f · RC) | Guarantee lost at DB level | AO-1 replacement |')
w('|---|---|---|---|---|---|---|---|---|')
import subprocess
schema = open(f'{REPO}/backend/prisma/schema.prisma').read()
t2m = {}
for m in re.finditer(r'^model (\w+) \{(.*?)^\}', schema, re.S | re.M):
    mm = re.search(r'@@map\("([^"]+)"\)', m.group(2)); t2m[mm.group(1) if mm else m.group(1)] = m.group(1)
# Revision 1: the running production image is 1a0280f (doc 97 §1). Hard
# deletes are counted there (the legacy application that a rollback would
# restore) and on the analysed RC (HEAD), with the model names of each
# revision's own schema.prisma. Raw `DELETE FROM` of these tables does not
# occur in either revision's backend/src (checked separately, doc 102 §0.6).
LEGACY_REV = '1a0280f'
def _models(rev):
    s = subprocess.run(['git', '-C', REPO, 'show', f'{rev}:backend/prisma/schema.prisma'], capture_output=True, text=True).stdout
    out = {}
    for m in re.finditer(r'^model (\w+) \{(.*?)^\}', s, re.S | re.M):
        mm = re.search(r'@@map\("([^"]+)"\)', m.group(2)); out[mm.group(1) if mm else m.group(1)] = m.group(1)
    return out
t2m_rev = {'HEAD': t2m, LEGACY_REV: _models(LEGACY_REV)}
def deleted_count(table, rev):
    mdl = t2m_rev[rev].get(table)
    if not mdl: return None
    acc = mdl[0].lower() + mdl[1:]
    r = subprocess.run(['git', '-C', REPO, 'grep', '-nE', rf'\b{acc}\.(delete|deleteMany)\(', rev, '--', 'backend/src'], capture_output=True, text=True).stdout.strip().splitlines()
    return len([x for x in r if '.spec.' not in x])
def deleted(table):
    parts = []
    for rev, label in ((LEGACY_REV, '1a0280f'), ('HEAD', 'RC')):
        n = deleted_count(table, rev)
        parts.append(f'{label}: ' + ('n/a' if n is None else (f'yes ({n})' if n else 'no')))
    return ' · '.join(parts)
for i, o in enumerate([o for o in spec['operations'] if o['kind'] == 'ADD_FOREIGN_KEY'], 1):
    d = o['after']; ref = re.search(r'REFERENCES (\w+)\(', d).group(1); col = re.search(r'FOREIGN KEY \(([^)]*)\)', d).group(1).replace('"', '')
    dl = act(d, 'DELETE')
    lost = {'CASCADE': 'children not removed with the parent', 'SET NULL': 'reference not cleared when the parent is removed', 'RESTRICT': 'parent removable while referenced'}[dl] + '; any value accepted on insert/update'
    repl = {'CASCADE': 'existence check of the parent row under `FOR KEY SHARE` in the writing transaction; explicit, transactional removal of dependants (or soft delete) where the parent may be deleted', 'SET NULL': 'existence check under `FOR KEY SHARE` on write; explicit clearing in the parent-delete transaction; null-safe reads', 'RESTRICT': 'existence check under `FOR KEY SHARE` on write; reference check under `FOR UPDATE` of the parent before delete (409)'}[dl]
    w(f'| {i} | {o["id"]} | `{o["table"]}` | `{col}` | `{ref}` | {dl} | {deleted(ref)} | {lost} | {repl} |')
w('')
w('### B.2 39 foreign keys whose production definition differs (R1 `REPLACE_FOREIGN_KEY`)\n')
w('Production keeps its definition. In 36 of 39 the only behavioural difference is `ON UPDATE NO ACTION` (production) versus `ON UPDATE CASCADE` (dev); primary keys are never updated by the application, so there is no runtime effect. Name differences (lower-case production names) do not matter to the application. The three rows with a different `ON DELETE` are marked ⚠.\n')
w('| # | R1 id | Table | Production name | Production definition (kept) | Dev definition (rejected) | ON DELETE prod → dev |')
w('|---|---|---|---|---|---|---|')
for i, o in enumerate([o for o in spec['operations'] if o['kind'] == 'REPLACE_FOREIGN_KEY'], 1):
    a, b = act(o['before'], 'DELETE'), act(o['after'], 'DELETE')
    w(f'| {i} | {o["id"]} | `{o["table"]}` | `{o["from"]}` | `{md(o["before"])}` | `{md(o["after"])}` | {a} → {b}{" ⚠" if a != b else ""} |')
w('')
w('### B.3 Renames, new indexes on existing tables, enum changes\n')
w('| # | R1 id | Kind | Table | Production object (kept) | Dev object (rejected) | AO-1 handling |')
w('|---|---|---|---|---|---|---|')
k = 0
for o in spec['operations']:
    if o['kind'] in ('RENAME_CONSTRAINT', 'RENAME_INDEX'):
        k += 1; w(f'| {k} | {o["id"]} | {o["kind"]} | `{o["table"]}` | `{o["from"]}` | `{o["object"]}` | Name kept. No application dependency on the name (no constraint-name matching in code paths that would change; verified in phase AO-1B). |')
for o in spec['operations']:
    if o['kind'] == 'ADD_INDEX':
        k += 1; w(f'| {k} | {o["id"]} | ADD_INDEX | `{o["table"]}` | (absent) | `{md(o["after"])}` | Not added to existing columns by AO-1 (would only be permitted as a reviewed performance index; none is needed for correctness). If a unique index, uniqueness is enforced by the application under a transaction-scoped advisory lock. |')
for o in spec['operations']:
    if o['kind'].startswith('ENUM'):
        k += 1; w(f'| {k} | {o["id"]} | {o["kind"]} | `{o["object"]}` | `{md(", ".join(o["before"]))}` | `{md(", ".join(o["after"]))}` | {"Order kept; the application never relies on enum sort order (explicit ordering where needed)." if o["kind"] == "ENUM_REORDER" else "Labels not added; vehicle notifications are stored in the new table `vehicle_notifications` (doc 102 §12, AO-D4 option b)."} |')
w('')
w('### B.4 32 production-only objects (R1 `retained`)\n')
w('Kept unchanged, as in R1. They are part of the AO-1 compatibility baseline.\n')
w('| # | Path | Production definition |')
w('|---|---|---|')
for i, r in enumerate(spec['retained'], 1):
    w(f'| {i} | `{r["path"]}` | `{md(r["observed"] if isinstance(r["observed"], str) else ", ".join(r["observed"]))}` |')
w('')

# ---- Appendix C: new columns / tables ----
w('## C. Genuinely new structures (independently counted)\n')
newt = [t for t in E['tables'] if t not in PC['tables']]
w(f'Production-shaped catalog: **{len(PC["tables"])} tables**. Post-release expected catalog: **{len(E["tables"])} tables**. New tables: **{len(newt)}**, with **{sum(len(E["tables"][t]["columns"]) for t in newt)} fields**. New columns on existing tables: listed in C.1.\n')
w('### C.1 New columns on existing tables\n')
w('"AO-1 class" is the classification of the column as the 14 migrations define it. "Revision 1 disposition" is the corrected design of doc 102 (revision 1).\n')
w('| # | Table | Column | Definition | Migration | AO-1 class | Revision 1 disposition |')
w('|---|---|---|---|---|---|---|')
REV1_COL = {
    'profile_notes.isPrivate': '**Withdrawn.** Not added. Private notes are stored in new tables (102 §4.5); the old application can never list them.',
    'profile_notes.sourceType': 'Added nullable, no default; NULL read as `PROFILE` (102 §4.2).',
    'employment_contracts.terminationDocumentId': '**Withdrawn.** Moved to the new table `employment_contract_termination_links` (102 §4.6). No column, index, CHECK or FK on `employment_contracts`.',
    'notification_email_outbox.notBefore': 'AO-D15: recommended **not added**; deferred e-mails wait in a new staging table and enter the outbox only when due (102 §4.7).',
    'notification_email_outbox.deferredReason': 'AO-D15: as `notBefore`.',
    'notification_email_outbox.claimToken': 'Added nullable (B). The old worker ignores it; mixed-version claim test (102 §4.7, T-17).',
    'notification_email_outbox.claimedAt': 'Added nullable (B). As `claimToken`.',
    'notification_email_outbox.documentId': 'Added nullable (B). The old worker ignores it (102 §4.7).',
    'notification_email_outbox.eventClass': 'Added nullable (B). The old worker ignores it (102 §4.7).',
    'financial_records.batchId': 'Added nullable (B). FK to the **new** table `financial_batches` kept: the old application only deletes the child row, which an FK never blocks (102 §4.4).',
}
col_mig = {}
for r in rows:
    for c in r['catalog']:
        if c['kind'] == 'added' and c['path'].startswith('col:') and not c['path'].endswith(('#attnum',)):
            col_mig[c['path'][4:]] = r['migration']
k = 0
for t in PC['tables']:
    if t not in E['tables']: continue
    for c, v in E['tables'][t]['columns'].items():
        if c not in PC['tables'][t]['columns']:
            k += 1
            cls = 'F (redesign: nullable, no default; application supplies the default on read)' if ('NOT NULL' in v) else 'B'
            disp = REV1_COL.get(f'{t}.{c}', 'Added as listed: nullable, no default (B).')
            w(f'| {k} | `{t}` | `{c}` | `{md(v)}` | `{col_mig.get(f"{t}.{c}", "?")}` | {cls} | {disp} |')
w('')
w('### C.2 New tables\n')
w('Revision 1 disposition of each foreign key to an existing table (doc 102 §4.4): **kept** only where the action is RESTRICT (a refusal can never remove history) and neither the running production revision `1a0280f` nor the RC ever hard-deletes the parent row, so no previously permitted operation can be refused; otherwise **O3** (no database FK; application-level integrity, tenant authorization, `FOR KEY SHARE`, immutable reference and snapshot).\n')
w('| # | Table | Fields | Migration | Foreign keys to existing tables (ON DELETE) | Revision 1 disposition |')
w('|---|---|---|---|---|---|')
FK_KEEP = {('appointments', 'tenantId'), ('profile_note_reminders', 'tenantId'), ('financial_batches', 'tenantId'), ('profile_note_reminders', 'noteId')}
tab_mig = {}
for r in rows:
    for c in r['catalog']:
        if c['kind'] == 'added' and c['path'].startswith('rel:') and '#' not in c['path']: tab_mig[c['path'][4:]] = r['migration']
for i, t in enumerate(newt, 1):
    fks, disp = [], []
    for cn, d in sorted(E['tables'][t]['constraints'].items()):
        if d.startswith('f:'):
            ref = re.search(r'REFERENCES (\w+)\(', d).group(1)
            if ref in PC['tables']:
                col = re.search(r'FOREIGN KEY \(([^)]*)\)', d).group(1).replace('"', '')
                fks.append(f'`{col}`→`{ref}` ({act(d, "DELETE")})')
                disp.append(f'`{col}`: ' + ('kept (RESTRICT)' if (t, col) in FK_KEEP else 'O3'))
    w(f'| {i} | `{t}` | {len(E["tables"][t]["columns"])} | `{tab_mig.get(t, "?")}` | {", ".join(fks) or "none"} | {"; ".join(disp) or "—"} |')
w('')

# ---- Appendix D: every statement ----
w('## D. Classification of every statement of the 14 pending migrations\n')
w('Class: **A** existing object, no change · **B** safe additive · **C** conditional additive (compatibility testing) · **D** prohibited modification of an existing object · **E** historical data modification (prohibited) · **F** requires an alternative implementation. "Observed" = the measured effect on the synthetic production-shaped database (doc 102 §0.2): catalog entries added/removed/modified and rows inserted or changed in original tables. A conditional statement that is a no-op on the production shape is still classified by what its code can do.\n')
cnt = collections.Counter((r['migration'], r['class']) for r in rows)
migs = list(dict.fromkeys(r['migration'] for r in rows))
w('### D.1 Summary\n')
w('| Migration | Statements | A | B | C | D | D+E | E | F |')
w('|---|---|---|---|---|---|---|---|---|')
tot = collections.Counter()
for m in migs:
    n = sum(1 for r in rows if r['migration'] == m)
    w(f'| `{m}` | {n} | ' + ' | '.join(str(cnt[(m, c)] or '') for c in ['A', 'B', 'C', 'D', 'D+E', 'E', 'F']) + ' |')
    for c in ['A', 'B', 'C', 'D', 'D+E', 'E', 'F']: tot[c] += cnt[(m, c)]
w(f'| **Total** | **{len(rows)}** | ' + ' | '.join(f'**{tot[c]}**' for c in ['A', 'B', 'C', 'D', 'D+E', 'E', 'F']) + ' |')
w('')
for m in migs:
    w(f'### D.{migs.index(m) + 2} `{m}`\n')
    w('| # | Line | Ids | Class | Statement | Observed on the production shape | Assessment |')
    w('|---|---|---|---|---|---|---|')
    for r in rows:
        if r['migration'] != m: continue
        w(f'| {r["n"]} | {r["line"]} | {r["ids"]} | **{r["class"]}** | `{md(short(r["sql"]))}` | {md(r["observed"])} | {md(r["note"])} |')
    w('')
open(f'{OUT}/102A.md', 'w').write('\n'.join(lines) + '\n')
print(json.dumps({'statements': len(rows), 'totals': tot, 'handling': handling_count.most_common()}, indent=0, default=str))
