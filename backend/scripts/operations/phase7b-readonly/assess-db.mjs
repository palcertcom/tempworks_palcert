#!/usr/bin/env node
// Phase 7B operator toolkit — database assessment (README §3 – §6).
//
//   node assess-db.mjs identify --target=<target.json> --out=<evidence dir>
//   node assess-db.mjs assess   --target=<target.json> --out=<evidence dir> [--only=Q-02,Q-04]
//
// Two steps, by design:
//   identify  connects, runs only identity statements (no application table
//             is read), prints the target fingerprint and stops.
//   assess    requires the operator's confirmation of that fingerprint
//             (PHASE7B_CONFIRM_FINGERPRINT, set by the launcher after the
//             operator types it, or expected.fingerprint in the target
//             file), refuses on any identity mismatch, runs the EFFECTIVE
//             privilege preflight and refuses a write-capable or
//             administrative role, then runs the read-only query pack.
//
// The password is never an argument: see lib/core.mjs (PHASE7B_PGPASSWORD
// from the launcher's hidden prompt, or the operator's pgpass file).
// This script never loads an application module (no Nest, no Prisma client,
// no startup code) and never writes to the database.
import { join } from 'node:path';
import {
  Refusal, TOOLKIT_NAME, TOOLKIT_VERSION, BASELINE_REVISION, RELEASE_REVISION, toolkitRevision,
  loadTarget, openSession, connectionWarnings, evidenceDir, writeJson, pseudonymizer, parseArgs, scrub,
} from './lib/core.mjs';
import { identify, privilegePreflight } from './lib/preflight.mjs';
import { readSchema } from './lib/schema.mjs';
import { runPack, PACK } from './lib/pack.mjs';

const EXIT = { OK: 0, INCOMPLETE: 2, REFUSED: 3, ERROR: 4 };
const log = (s) => process.stdout.write(`${s}\n`);

function sanitizeIdentity(ident, sess, p) {
  return {
    fingerprint: ident.fingerprint, fingerprintBasis: ident.fingerprintBasis,
    serverMajor: Math.floor(Number(ident.serverVersionNum) / 10000), serverVersionNum: Number(ident.serverVersionNum),
    database: p('database', ident.database), sessionUser: p('dbrole', ident.sessionUser), currentUserIsSessionUser: ident.currentUser === ident.sessionUser,
    inRecovery: ident.inRecovery, transactionReadOnly: ident.transactionReadOnly, sessionDefaultReadOnly: ident.sessionDefaultReadOnly, isSuperuser: ident.isSuperuser,
    passwordSource: sess.passwordSource, tls: sess.tls, mismatches: ident.mismatches,
  };
}

function sanitizePreflight(pf, p) {
  const role = (x) => (x.role ? { ...x, role: x.role.startsWith('pg_') ? x.role : p('dbrole', x.role) } : x);
  return {
    verdict: pf.verdict,
    refusals: pf.refusals.map((r) => { const o = role(r); if (o.examples) o.examples = o.examples.length; return o; }),
    warnings: pf.warnings.map(role),
    facts: {
      reachableRoles: (pf.facts.reachableRoles ?? []).map((r) => ({ role: r.predefined ? r.name : p('dbrole', r.name), session: r.session, inherited: r.inherited, predefined: r.predefined })),
      databasePublicPrivileges: pf.facts.databasePublicPrivileges ?? null, schemas: (pf.facts.schemas ?? []).length, relations: pf.facts.relations ?? null,
      readOnly: pf.facts.readOnly ?? null, rlsTables: pf.facts.rlsTables ?? null,
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!['identify', 'assess'].includes(cmd)) {
    log('usage: assess-db.mjs identify|assess --target=<target.json> --out=<evidence dir outside the repository> [--only=Q-02,...]');
    return EXIT.ERROR;
  }
  for (const k of Object.keys(args)) if (/pass|pwd|secret|token|url|uri|conn/i.test(k)) throw new Refusal('CREDENTIAL_ARGUMENT_REFUSED', { argument: `--${k}`, note: 'credentials are never accepted on the command line' });
  const target = loadTarget(args.target);
  const out = evidenceDir(args.out);
  const p = pseudonymizer(out);
  const warnings = connectionWarnings();
  for (const w of warnings) log(`note: ${w.variable} is set in this shell and is ignored by the toolkit`);
  const evidenceClass = target.environment === 'synthetic' ? 'SYNTHETIC_LOCAL' : 'OPERATIONAL_READ_ONLY';
  const startedAt = new Date().toISOString();
  const sess = await openSession(target);
  const c = sess.client;
  try {
    const ident = await identify(c, target);
    writeJson(join(out, 'raw', 'db', 'identify.json'), { ...ident, host: target.host, port: target.port });
    const sid = sanitizeIdentity(ident, sess, p);
    log(`target: environment=${target.environment} database=${ident.database} user=${ident.sessionUser} server=${sid.serverMajor} recovery=${ident.inRecovery} tls=${sess.tls}`);
    log(`fingerprint: ${ident.fingerprint}  (${ident.fingerprintBasis})`);
    if (ident.mismatches.length) throw new Refusal('TARGET_MISMATCH', { mismatches: ident.mismatches, note: 'the connected database is not the one named in the target file' });
    if (cmd === 'identify') { log('identify: OK — no application data was read. Confirm the fingerprint, then run "assess".'); p.flush(); return EXIT.OK; }

    const confirmed = process.env.PHASE7B_CONFIRM_FINGERPRINT || target.expected.fingerprint;
    delete process.env.PHASE7B_CONFIRM_FINGERPRINT;
    if (!confirmed) throw new Refusal('TARGET_NOT_CONFIRMED', { note: 'run identify first and confirm the fingerprint (launcher prompt, or expected.fingerprint in the target file)' });
    if (confirmed !== ident.fingerprint) throw new Refusal('TARGET_FINGERPRINT_NOT_CONFIRMED', { note: 'the confirmed fingerprint differs from the connected database' });

    const pf = await privilegePreflight(c, target, ident);
    writeJson(join(out, 'raw', 'db', 'preflight.json'), pf);
    const spf = sanitizePreflight(pf, p);
    const base = { kind: 'tempworks-phase7b-part', part: 'db', toolkit: { name: TOOLKIT_NAME, version: TOOLKIT_VERSION, revision: toolkitRevision() }, baselineRevision: BASELINE_REVISION, releaseRevision: RELEASE_REVISION, evidenceClass, startedAt, identity: sid, preflight: spf };
    if (pf.verdict !== 'ACCEPTED') {
      writeJson(join(out, 'parts', 'db.json'), { ...base, finishedAt: new Date().toISOString(), complete: false, refused: true, queries: {} });
      p.flush();
      log(`preflight: REFUSED — ${pf.refusals.map((r) => r.code).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`);
      log('No operational data query was run. Use a dedicated read-only role (README §3); never an application or administrator credential.');
      return EXIT.REFUSED;
    }
    log(`preflight: ACCEPTED (${pf.warnings.length} warning(s): ${pf.warnings.map((w) => w.code).join(', ') || 'none'})`);

    const schema = await readSchema(c, { timeoutMs: target.statementTimeoutMs });
    log(`schema: ${schema.tableCount} relation(s) in public`);
    const only = args.only ? String(args.only).split(',') : null;
    const results = await runPack(c, { schema, timeoutMs: target.statementTimeoutMs, p, target, secrets: sess.secrets }, { only, onProgress: (id, s) => { if (s !== 'start') log(`  ${id.padEnd(5)} ${s}`); } });
    for (const r of results) writeJson(join(out, 'raw', 'db', `${r.id}.json`), { id: r.id, status: r.status, parts: r.parts, raw: r.raw });
    const queries = Object.fromEntries(results.map((r) => [r.id, { items: r.items, title: r.title, status: r.status, ms: r.ms, parts: r.parts, out: r.out }]));
    const skipped = only ? PACK.filter((q) => !only.includes(q.id)).map((q) => q.id) : [];
    const complete = !only && results.every((r) => r.status === 'OK');
    writeJson(join(out, 'parts', 'db.json'), { ...base, finishedAt: new Date().toISOString(), complete, refused: false, skipped, schema: { relations: schema.tableCount }, queries });
    p.flush();
    const bad = results.filter((r) => r.status !== 'OK');
    log(`assess: ${complete ? 'COMPLETE' : 'INCOMPLETE'} — ${results.length - bad.length}/${results.length} query group(s) OK${bad.length ? `; not OK: ${bad.map((r) => `${r.id} ${r.status}`).join(', ')}` : ''}${skipped.length ? `; skipped: ${skipped.join(',')}` : ''}`);
    return complete ? EXIT.OK : EXIT.INCOMPLETE;
  } finally {
    await c.end().catch(() => {});
  }
}

main().then((code) => { process.exitCode = code; }).catch((e) => {
  if (e instanceof Refusal) { log(`REFUSED: ${e.code}${Object.keys(e.detail).length ? ` ${scrub(JSON.stringify(e.detail))}` : ''}`); process.exitCode = EXIT.REFUSED; return; }
  log(`ERROR: ${scrub(e?.code ?? '')} ${scrub(e?.message ?? e)}`.trim());
  process.exitCode = EXIT.ERROR;
});
