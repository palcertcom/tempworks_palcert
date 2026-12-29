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
w('**Revision 2 (2026-12-16).** New sections E (complete proposed database object inventory) and F (final relationship inventory, reconciled with every `FOREIGN KEY` clause of the 14 migrations; the generator fails on a mismatch). B.1, C.1 and C.2 carry the revision-2 dispositions: no foreign key touches a pre-existing table (R-FK-1, AO-D13); references are revalidated under `FOR SHARE` at the write point (doc 102 §17).\n')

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
    repl = {'CASCADE': 'existence and tenant check of the parent row under `FOR SHARE` in the writing transaction, revalidated at the write point (doc 102 §17); explicit, transactional removal of dependants (or soft delete) where the parent may be deleted', 'SET NULL': 'existence and tenant check under `FOR SHARE` on write (doc 102 §17); explicit clearing in the parent-delete transaction; null-safe reads', 'RESTRICT': 'existence and tenant check under `FOR SHARE` on write (doc 102 §17); reference check under `FOR UPDATE` of the parent before delete (409)'}[dl]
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
w('"AO-1 class" is the classification of the column as the 14 migrations define it. "Revision 2 disposition" is the design of doc 102 (revision 2).\n')
w('| # | Table | Column | Definition | Migration | AO-1 class | Revision 2 disposition |')
w('|---|---|---|---|---|---|---|')
REV1_COL = {
    'profile_notes.isPrivate': '**Withdrawn.** Not added. Private notes are stored in new tables (102 §4.5); the old application can never list them.',
    'profile_notes.sourceType': 'Added nullable, no default; NULL read as `PROFILE` (102 §4.2).',
    'employment_contracts.terminationDocumentId': '**Withdrawn.** Moved to the new table `employment_contract_termination_links` (102 §4.6). No column, index, CHECK or FK on `employment_contracts`.',
    'notification_email_outbox.notBefore': '**Withdrawn** (AO-D15 option B, approved): deferred e-mails wait in the new table `notification_email_deferrals` and enter the outbox only when due (102 §4.7).',
    'notification_email_outbox.deferredReason': 'AO-D15: as `notBefore`.',
    'notification_email_outbox.claimToken': 'Added nullable (B). The old worker ignores it; mixed-version claim test (102 §4.7, T-17).',
    'notification_email_outbox.claimedAt': 'Added nullable (B). As `claimToken`.',
    'notification_email_outbox.documentId': 'Added nullable (B). The old worker ignores it (102 §4.7).',
    'notification_email_outbox.eventClass': 'Added nullable (B). The old worker ignores it (102 §4.7).',
    'financial_records.batchId': 'Added nullable (B). **No database FK**: `financial_records` is a pre-existing table, and an FK would add internal triggers to it (R-FK-1; revision 1 wrongly kept it as new → new). O3 (appendix F).',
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
w('Revision 2 disposition of each foreign key to an existing table (doc 102 §4.3, §4.4): **none is created** (R-FK-1, AO-D13: a foreign key installs internal triggers on both tables). Each becomes **O3** (application-level integrity, tenant authorization under `FOR SHARE` with write-point revalidation, immutable reference, snapshot where approved; appendix F). Revision 1 kept 4 of them (marked below).\n')
w('| # | Table | Fields | Migration | Foreign keys to existing tables (ON DELETE) | Revision 2 disposition |')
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
                disp.append(f'`{col}`: O3' + (' (rev. 1: kept)' if (t, col) in FK_KEEP else ''))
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
# ---- Revision 2: Appendix E (object inventory) and F (relationship inventory) ----
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ao_rev2_inventory as INV
problems = []
w('## E. Complete proposed database object inventory (revision 2)\n')
w('Everything AO-1 would add, as designed in doc 102 revision 2. Nothing here is implemented. "Origin": the 14 pending migrations (re-issued as new additive migrations in AO-1C), or a design of revision 1 / 2 (no SQL exists yet). Foreign keys follow rule R-FK-1: only between two new tables (doc 102 §4.3).\n')
w('### E.1 New tables\n')
w('| # | Table | Origin | Fields | Database FKs (all new → new) | Revision 2 changes / design reference |')
w('|---|---|---|---|---|---|')
rel_fk = collections.defaultdict(list)
for r in INV.RELATIONSHIPS:
    if r['mech'] == 'FK': rel_fk[r['child']].append(f'`{r["col"]}`→`{r["parent"]}`')
k = 0; total_fields = 0
for t in newt:
    k += 1; n = len(E['tables'][t]['columns']) + len(INV.REISSUE_ADD_COLUMNS.get(t, [])); total_fields += n
    w(f'| {k} | `{t}` | `{tab_mig.get(t, "?")}` | {n} | {", ".join(rel_fk[t]) or "none"} | {INV.REISSUE_NOTES.get(t, "unchanged")} |')
for t, (origin, ref, cols) in INV.DESIGNED_TABLES.items():
    k += 1; total_fields += len(cols)
    w(f'| {k} | `{t}` | design, {origin} | {len(cols)} | {", ".join(rel_fk[t]) or "none"} | {ref} |')
n_new_tables = k
w(f'\n**Total: {n_new_tables} new tables** ({len(newt)} from the 14 migrations, {len(INV.DESIGNED_TABLES)} designed in revisions 1 and 2), **{total_fields} fields**.\n')
w('Designed tables, column by column:\n')
for t, (origin, ref, cols) in INV.DESIGNED_TABLES.items():
    w(f'- `{t}`: ' + ', '.join(f'`{c}` {md(d)}' for c, d in cols))
w('')
w('### E.2 New columns on existing tables\n')
REV2_WITHDRAWN = {'profile_notes.isPrivate': 'private notes in new tables (§4.5)', 'employment_contracts.terminationDocumentId': 'link table (§4.6)',
                  'notification_email_outbox.notBefore': 'AO-D15 (b): deferral table (§4.7)', 'notification_email_outbox.deferredReason': 'AO-D15 (b)'}
w('| # | Table | Column | Definition in AO-1 | Revision 2 disposition |')
w('|---|---|---|---|---|')
k = 0; kept_cols = []
for t in PC['tables']:
    if t not in E['tables']: continue
    for c, v in E['tables'][t]['columns'].items():
        if c in PC['tables'][t]['columns']: continue
        key = f'{t}.{c}'
        if key in REV2_WITHDRAWN:
            w(f'| — | `{t}` | `{c}` | — | **withdrawn**: {REV2_WITHDRAWN[key]} |'); continue
        k += 1; kept_cols.append((t, c))
        base = re.sub(r'\s+NOT NULL.*$', '', re.sub(r'\s+DEFAULT .*$', '', v))
        rel = [r for r in INV.RELATIONSHIPS if r['child'] == t and c in r['col'].split('/')]
        disp = 'added; nullable, no default; NULL in every pre-existing row' + (f'; reference, {rel[0]["mech"]} (F)' if rel else '')
        w(f'| {k} | `{t}` | `{c}` | `{md(base)}` (nullable, no default) | {disp} |')
n_new_cols = k
n_tables_with_cols = len({t for t, _ in kept_cols})
w(f'\n**Total: {n_new_cols} new columns on {n_tables_with_cols} existing tables**, all nullable without default. Withdrawn: 4.\n')
w('### E.3 New constraints and indexes on existing tables\n')
w('Every constraint and index that the 14 migrations add to a pre-existing table and that involves at least one new column, with its revision-2 disposition. Objects on pre-existing columns only are R1 changes (appendix B), rejected and not listed here. Allowed objects reference new columns only (doc 102 §4.3).\n')
w('| # | Table | Object | Definition | Revision 2 disposition |')
w('|---|---|---|---|---|')
k = 0
for t in PC['tables']:
    if t not in E['tables']: continue
    newcols = {c for c in E['tables'][t]['columns'] if c not in PC['tables'][t]['columns']}
    allcols = set(E['tables'][t]['columns'])
    for kind in ('constraints', 'indexes'):
        for n, d in sorted(E['tables'][t].get(kind, {}).items()):
            if n in PC['tables'][t].get(kind, {}): continue
            body = d.split(' USING ')[-1] if kind == 'indexes' else d.split(':', 1)[-1]
            body = re.sub(r'\bREFERENCES\b.*$', ' ', body, flags=re.S)       # FK: the parent's columns are not this table's
            body = re.sub(r"'(?:[^']|'')*'", ' ', body)                  # string literals
            body = re.sub(r'::\s*"?[A-Za-z_][A-Za-z0-9_ ]*"?(\[\])?', ' ', body)  # casts (::text, ::"Enum")
            used = {x for x in re.findall(r'"?([A-Za-z_][A-Za-z0-9_]*)"?', body) if x in allcols}
            if not (used & newcols): continue   # only existing columns: an R1 item (appendix B), not an AO object
            if not used <= newcols:
                disp = '**refused**: mixed object (new and pre-existing columns, §4.3)' + (' ; withdrawn with its column(s)' if any(x in used for x in ('isPrivate', 'terminationDocumentId', 'notBefore', 'deferredReason')) else '')
            elif d.startswith('f:'): disp = '**not created**: a foreign key on an existing table adds internal triggers to it (R-FK-1, AO-D13); O3 (appendix F)'
            elif any(x in used for x in ('isPrivate', 'terminationDocumentId', 'notBefore', 'deferredReason')): disp = '**withdrawn** with its column(s)'
            elif kind == 'indexes': disp = 'allowed: index on new columns only; `CREATE INDEX CONCURRENTLY` where AO-D11 applies'
            else: disp = 'allowed: CHECK on new columns only, NULL-tolerant (a legacy row with all-NULL new columns always passes)'
            k += 1; w(f'| {k} | `{t}` | `{n}` | `{md(short(d.split(":", 1)[-1] if kind == "constraints" else d, 150))}` | {disp} |')
w('')
w('### E.4 Other new objects\n')
w('- New independent ENUM `DocumentProcurementStatus` (no existing ENUM is changed or extended).')
w('- No new trigger, rule, policy, view, function, sequence, role, grant or ownership change on any pre-existing object. AO-D13 rejected the payroll write fence (doc 102 §9.7).')
w('- No row is inserted into, updated in or deleted from any pre-existing table by an AO-1 migration. Rows in new tables at release time: `release_migration_history` and `release_compatibility_epochs` only.\n')

w('## F. Final relationship inventory (revision 2)\n')
w('One row per reference held by a new table or by a new column of an existing table. Pre-existing relationships between pre-existing tables are unchanged and are listed in appendix B (production keeps its definitions). Mechanisms: **FK** database foreign key, only between two new tables (R-FK-1), `ON DELETE RESTRICT ON UPDATE RESTRICT`; **O3** application-enforced reference (doc 102 §4.4, §17); **O3-poly** polymorphic O3; **O3-actor** the authenticated caller\'s user id.\n')
w('"Parent hard-deleted" counts `<model>.delete(` / `deleteMany(` call sites at the running production revision `1a0280f` and at the RC (computed from git). "Rollback" describes the protected compatibility rollback build (CRB, doc 102 §16) and the unmodified `1a0280f` image.\n')
def ptype(p, pc):
    if p in PC['tables']: return PC['tables'][p]['columns'].get(pc, '?')
    if p in E['tables']: return E['tables'][p]['columns'].get(pc, '?')
    if p in INV.DESIGNED_TABLES: return dict(INV.DESIGNED_TABLES[p][2]).get(pc, '?')
    return '?'
def ctype(t, c):
    if t in INV.DESIGNED_TABLES: return dict(INV.DESIGNED_TABLES[t][2]).get(c, '?')
    if t in E['tables'] and c in E['tables'][t]['columns']: return E['tables'][t]['columns'][c]
    for a, d in INV.REISSUE_ADD_COLUMNS.get(t, []):
        if a == c: return d
    return '?'
def base(d): return re.sub(r'\s+(NOT NULL|DEFAULT|CHECK|UNIQUE|\(PK\)).*$', '', d or '?').strip()
counts = collections.Counter()
w('| # | Child table.column | Parent table.column | Kind | Types (child → parent) | Child null? | Mechanism | ON DELETE | ON UPDATE | Parent hard-deleted (1a0280f · RC) | Legacy update paths of the parent | Historical retention | Tenant ownership source | Concurrency protection | Rollback compatibility | Disposition (rev. 1 → rev. 2) | Tests |')
w('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
for i, r in enumerate(INV.RELATIONSHIPS, 1):
    counts[r['mech']] += 1; counts['kind ' + r['kind']] += 1
    cols = r['col'].split('/'); parents = [p.strip() for p in r['parent'].split('|')]
    ct = ' / '.join(base(ctype(r['child'], c)) for c in cols)
    pts = ' / '.join(sorted({base(ptype(p, r['pcol'])) for p in parents}))
    cnull = 'NOT NULL' if all('NOT NULL' in ctype(r['child'], c) for c in cols) else 'NULL'
    if r['child'] == 'profile_note_reminders' and r['col'] == 'noteId': cnull = 'NULL (rev. 2; XOR)'
    tcomp = 'identical' if all(base(ctype(r['child'], cols[-1])) == base(ptype(p, r['pcol'])) for p in parents) else 'differs: compared as text'
    if r['mech'] == 'FK':
        od, ou = 'RESTRICT', 'RESTRICT'
        hd = 'new parent: no legacy writer; no delete path (static check)'
        ret = 'parent never deleted; children kept'
        conc = 'database FK + parent row `FOR SHARE` where authorization reads it'
        rb = 'neither table is known to the CRB or `1a0280f`'
    else:
        od, ou = '— (no DB action)', '— (no DB action)'
        hd = ' / '.join(deleted(p) if p in PC['tables'] else 'new parent: no legacy writer' for p in parents)
        ret = 'reference (and snapshot, if any) kept after an authorized parent delete; never cleared or cascaded'
        conc = 'actor = caller; membership revalidated at the write point (§17.4)' if r['mech'] == 'O3-actor' else 'parent (and owner chain) `FOR SHARE` + revalidation at the write point (§17)'
        rb = 'CRB and `1a0280f` may delete the parent: the reference stays (dangling by design); no FK error, no trigger' if any(p in PC['tables'] for p in parents) else 'parent is new; CRB never deletes it'
    if r['kind'] == 'E+→N': rb = 'CRB and `1a0280f` write the existing table without the new column (NULL); no internal trigger on it'
    upd = '; '.join(INV.PARENT_UPDATES.get(p, 'new table: written only by the new application') for p in parents)
    note = f' ({r["note"]})' if r['note'] else ''
    w(f'| {i} | `{r["child"]}.{r["col"]}` | `{r["parent"]}`.`{r["pcol"]}` | {r["kind"]} | `{ct}` → `{pts}` ({tcomp}) | {cnull} | **{r["mech"]}** | {od} | {ou} | {hd} | {md(upd)} | {ret} | {md(r["tenant"])} | {conc} | {rb} | {r["rev1"]} → **{r["mech"]}**{md(note)} | {r["tests"]} |')
w('')
w('### F.1 Summary\n')
w('| | Count |')
w('|---|---|')
w(f'| Relationships in the inventory | **{len(INV.RELATIONSHIPS)}** |')
for m in ('FK', 'O3', 'O3-poly', 'O3-actor'): w(f'| mechanism {m} | {counts[m]} |')
for kd in ('N→N', 'N→E', 'E+→N', 'E+→E'): w(f'| kind {kd} | {counts["kind " + kd]} |')
w('')
# Reconciliation 1: every FK in the SQL of the 14 migrations is in the inventory (or withdrawn with its column).
mig_dirs = sorted(d for d in os.listdir(f'{REPO}/backend/prisma/migrations') if d.split('_', 1)[-1] in set(migs) or d in set(migs))
sql_fks = []
for d in mig_dirs:
    s_ = open(f'{REPO}/backend/prisma/migrations/{d}/migration.sql').read()
    # Every FOREIGN KEY clause, whatever the layout (plain ALTER, inside DO blocks, inline in CREATE TABLE).
    for m in re.finditer(r'CONSTRAINT "(\w+)"\s+FOREIGN KEY \("(\w+)"\)\s+REFERENCES "(\w+)"\("?(\w+)"?\)([^;,]*?)(?=;|,\s*\n|\n\s*\)|\s*$)', s_):
        n, c, p, pc, tail = m.groups()
        tm = list(re.finditer(r'(?:ALTER TABLE|CREATE TABLE(?: IF NOT EXISTS)?)\s+"(\w+)"', s_[:m.start()]))
        t = tm[-1].group(1)
        od = (re.search(r'ON DELETE (SET NULL|NO ACTION|CASCADE|RESTRICT)', tail) or [None, 'NO ACTION'])[1]
        ou = (re.search(r'ON UPDATE (SET NULL|NO ACTION|CASCADE|RESTRICT)', tail) or [None, 'NO ACTION'])[1]
        sql_fks.append((d, t, n, c, p, pc, od, ou))
n_parsed = sum(len(re.findall(r'FOREIGN KEY', open(f'{REPO}/backend/prisma/migrations/{d}/migration.sql').read())) for d in mig_dirs)
if n_parsed != len(sql_fks): problems.append(f'FK parser matched {len(sql_fks)} of {n_parsed} FOREIGN KEY clauses')
w('### F.2 Reconciliation with the SQL of the 14 pending migrations\n')
w(f'Every `FOREIGN KEY` clause in the 14 migration files (**{n_parsed}**, plain `ALTER TABLE`, inside `DO` blocks, or inline in `CREATE TABLE`) is matched against the inventory, or recognised as a foreign key that already exists in production with the same definition (those are created only conditionally by the excluded `saas_p7a_1` and are never created by AO-1). The generator fails if one is unaccounted for.\n')
w('| # | Migration | Child.column | → Parent | SQL action | Status | Revision 2 |')
w('|---|---|---|---|---|---|---|')
n_existing = 0
for i, (d, t, n, c, p, pc, od, ou) in enumerate(sql_fks, 1):
    hit = [r for r in INV.RELATIONSHIPS if r['child'] == t and c in r['col'].split('/') and p in [x.strip() for x in r['parent'].split('|')]]
    wd = INV.WITHDRAWN_SQL_FKS.get((t, c, p))
    prodc = PC['tables'].get(t, {}).get('constraints', {}).get(n, '')
    in_prod = prodc.startswith('f:') and f'("{c}")' in prodc and f'REFERENCES {p}(' in prodc
    if in_prod:
        n_existing += 1; status = 'already in production (same name, column, parent)'; disp = 'pre-existing; unchanged (appendix B); `saas_p7a_1` excluded (§5.2)'
    elif hit:
        status = 'new → new' if (t not in PC['tables'] and p not in PC['tables']) else 'touches a pre-existing table'
        disp = '**' + hit[0]['mech'] + '**'
    elif wd:
        status = 'touches a pre-existing table'; disp = 'withdrawn: ' + wd
    else:
        status = '?'; disp = '?'; problems.append(f'SQL FK {t}.{c} -> {p} ({d}) is neither in the relationship inventory, withdrawn, nor pre-existing')
    w(f'| {i} | `{d.split("_", 1)[-1]}` | `{t}.{c}` | `{p}.{pc}` | ON DELETE {od} / ON UPDATE {ou} | {status} | {disp} |')
w('')
n_touch = sum(1 for (d, t, n, c, p, pc, od, ou) in sql_fks if (t in PC['tables'] or p in PC['tables'])) - n_existing
n_nn = len(sql_fks) - n_existing - n_touch
w(f'Of the {len(sql_fks)}: **{n_existing}** already exist in production (unchanged); **{n_nn}** are new → new and are kept as database FKs; **{n_touch}** would touch a pre-existing table and are **not created** in revision 2 (O3, or withdrawn with their column). Revision 1 kept 5 of the {n_touch}: the "original 4" (`appointments.tenantId`, `financial_batches.tenantId`, `profile_note_reminders.tenantId`, `profile_note_reminders.noteId`) and `financial_records.batchId`, which revision 1 wrongly listed as a foreign key between new tables although its child, `financial_records`, is a pre-existing table. Revision 1 also designed 3 further FKs to existing tables (`private_profile_notes.tenantId`, `employment_contract_termination_links.contractId` and `.tenantId`). Revision 2 creates none of these 8 (R-FK-1). Revision 1 also named the parent of `notification_digest_items.ledgerId` as `notification_subject_ledger`; the SQL references `notification_dedup_ledger` (row 13).\n')
w('')
# Reconciliation 2: every reference-like column of every new table / new column is in the inventory.
covered = {(r['child'], c) for r in INV.RELATIONSHIPS for c in r['col'].split('/')}
cand = []
for t in newt:
    for c in list(E['tables'][t]['columns']) + [a for a, _ in INV.REISSUE_ADD_COLUMNS.get(t, [])]: cand.append((t, c))
for t, (_, _, cols) in INV.DESIGNED_TABLES.items():
    for c, _ in cols: cand.append((t, c))
cand += kept_cols
unmatched = [(t, c) for t, c in cand if c != 'id' and re.search(r'(Id|Key|Type)$|^epoch$', c) and (t, c) not in covered and (t, c) not in INV.NON_REFERENCES and (t, c) not in INV.POLY_PARTS
             and not c.endswith('Snapshot') and c not in ('eventType', 'ownerType', 'mimeType', 'subjectType', 'sourceType', 'originalOwnerType', 'buildKind')]
for t, c in unmatched: problems.append(f'reference-like column {t}.{c} is neither in the inventory nor in NON_REFERENCES')
w('### F.3 Completeness check\n')
w(f'Every column of the {n_new_tables} new tables and the {n_new_cols} new columns whose name marks a reference (`…Id`, `…Key`, polymorphic `…Type`/`…Id` pairs, `epoch`) is either in the inventory or listed as a non-reference with its reason. Unmatched: **{len(unmatched)}**.\n')
w('| Table.column | Why it is not a reference |')
w('|---|---|')
for (t, c), why in sorted(INV.NON_REFERENCES.items()): w(f'| `{t}.{c}` | {why} |')
w('')
w('### F.4 The gate\'s approved relationship list\n')
w('The AO-1B gate (doc 102 §11.3) loads this inventory as `ao-spec.json` → `relationships`. Its rules:\n')
w('1. The set of foreign keys whose child **or** parent is a pre-existing table must be **identical** before and after (no addition, no removal, no change): `pg_constraint` with `contype = \'f\'`.')
w('2. The set of `pg_trigger` rows on every pre-existing table, **internal triggers included**, must be identical before and after.')
w('3. Every foreign key between new tables must appear in this inventory with mechanism FK and `RESTRICT`/`RESTRICT`. Approved list: ' + ', '.join(f'`{r["child"]}.{r["col"]}`→`{r["parent"]}`' for r in INV.RELATIONSHIPS if r['mech'] == 'FK') + '.')
w('4. A relationship in the code that is not in the inventory (static scan of the new application and the CRB), or an inventory row without its O3 helper and test, fails the gate (AO-NC-59, AO-NC-60).\n')
if problems:
    print('INVENTORY RECONCILIATION FAILED:\n  ' + '\n  '.join(problems), file=sys.stderr); sys.exit(2)

open(f'{OUT}/102A.md', 'w').write('\n'.join(lines) + '\n')
print(json.dumps({'statements': len(rows), 'totals': tot, 'handling': handling_count.most_common()}, indent=0, default=str))
