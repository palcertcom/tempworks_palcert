// Phase 4 Package A1 — TW-006-SCHEMA (BD-21) and REV-058.
//   The contract carries a structured, optional link to its independent
//   termination document (employment_contracts."terminationDocumentId",
//   migration saas_tw006_contract_termination_document). Ending a contract
//   with a termination file inserts the document, sets the end date and the
//   link and writes the audit rows in ONE database transaction; the new
//   storage object is removed when that transaction fails. A retried or
//   concurrent second termination is refused with 409 and changes nothing.
//   The original contract document link (documentId) is never touched.
//   Replaces the Phase 3 decision probe P3-TERM-LINK-SCHEMA.
import { after, before } from 'node:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, tokenFor, multipart, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { SERVER_CWD } from '../lib/paths.mjs';
import { p2id, employee, rowOf, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const PDF = (label) => Buffer.from(`%PDF-1.4\n% phase4 synthetic ${label}\n%%EOF\n`);
const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    P.T_TERM = p2id('P4T_TYPE_TERMINATION');
    await q(`INSERT INTO document_types (id, name, code, category, required, "trackExpiry", "isActive", "updatedAt")
      VALUES ($1, 'P4 Synthetic Termination Letter', 'P4TL', 'Administrative', false, false, true, now()) ON CONFLICT (id) DO NOTHING`, [P.T_TERM]);
    P.E1 = await employee('P4T_E1', { tenant: 'A', agency: 'AG_A1', firstName: 'Linda', lastName: 'Linkova' });
    P.E2 = await employee('P4T_E2', { tenant: 'A', agency: 'AG_A1', firstName: 'Linda', lastName: 'Retryova' });
    P.E3 = await employee('P4T_E3', { tenant: 'A', agency: 'AG_A1', firstName: 'Linda', lastName: 'Paralelna' });
    P.E4 = await employee('P4T_E4', { tenant: 'A', agency: 'AG_A1', firstName: 'Linda', lastName: 'Rollbackova' });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const ok = (r) => r.status >= 200 && r.status < 300;

async function contractWithDocument(employeeId, label) {
  const m = multipart({ startDate: '2026-01-01', contractType: 'Fixed-term' },
    { field: 'file', name: `p4-contract-${label}.pdf`, type: 'application/pdf', content: PDF(`contract-${label}`) });
  const r = await api('POST', `/employees/${employeeId}/contracts/with-document`, { token: await A(), raw: m.raw, headers: m.headers });
  assertOk(r, 'create contract with document');
  const c = payloadOf(r);
  need(c?.id && c?.documentId, 'contract or its document id missing from the response');
  return c;
}
async function endContract(employeeId, contractId, label, { token, endDate = '2026-11-30', extra = {} } = {}) {
  const m = multipart({ endDate, documentTypeId: P.T_TERM },
    label ? { field: 'file', name: `p4-termination-${label}.pdf`, type: 'application/pdf', content: PDF(`termination-${label}`) } : undefined);
  return api('POST', `/employees/${employeeId}/contracts/${contractId}/end`, { token: token ?? await A(), raw: m.raw, headers: m.headers, ...extra });
}
const docCount = async (employeeId) => (await one(`SELECT count(*)::int n FROM documents WHERE "entityType" = 'EMPLOYEE' AND "entityId" = $1`, [employeeId])).n;
function objectsOf(employeeId) {
  const dir = join(SERVER_CWD, 'uploads', 'documents', 'EMPLOYEE', employeeId);
  if (!existsSync(dir)) return 0;
  let n = 0;
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); statSync(p).isDirectory() ? walk(p) : n++; } };
  walk(dir);
  return n;
}
const contractSnapshot = async (id) => {
  const r = await rowOf('employment_contracts', id);
  return { documentId: r.documentId, terminationDocumentId: r.terminationDocumentId, endDate: r.endDate?.toISOString?.() ?? null, status: r.status };
};

secTest('P4-TERM-LINK-01', { area: 'documents', sec: ['TW-006', 'REV-058'], title: 'ending a contract links the independent termination document structurally; the contract document link is unchanged' }, async (ctx) => {
  const c = await contractWithDocument(P.E1, 'link');
  const r = await endContract(P.E1, c.id, 'link');
  assertOk(r, 'end contract with termination document');
  const body = payloadOf(r);
  const term = body?.terminationDocument;
  need(term?.id, 'no termination document returned');
  const row = await contractSnapshot(c.id);
  violation('STRUCTURED_LINK', row.terminationDocumentId === term.id, `contract terminationDocumentId is ${row.terminationDocumentId}, expected the new document`);
  violation('CONTRACT_DOCUMENT_PRESERVED', row.documentId === c.documentId, 'the contract document link changed');
  violation('DISTINCT_RECORDS', term.id !== c.documentId, 'termination document reused the contract document');
  assert.equal(body.terminationLink, 'LINKED');
  assert.equal(body.contract?.terminationDocument?.id, term.id, 'end response does not carry the linked document');
  const doc = await rowOf('documents', term.id);
  violation('NO_AUTO_VERIFY', doc.status === 'PENDING', `termination document status ${doc.status}`);
  // The audit rows were written by the same transaction.
  const ended = await one(`SELECT changes FROM audit_logs WHERE action = 'EMPLOYMENT_CONTRACT_ENDED' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [c.id]);
  violation('END_AUDITED', ended?.changes?.terminationDocumentId === term.id && ended?.changes?.contractDocumentId === c.documentId, 'contract end audit entry missing or incomplete');
  const upload = await one(`SELECT count(*)::int n FROM audit_logs WHERE action = 'UPLOAD' AND "entityId" = $1`, [term.id]);
  violation('UPLOAD_AUDITED', upload.n === 1, `termination document has ${upload.n} UPLOAD audit rows`);
  // History (timeline) shows both, with no storage locator.
  const hist = listOf(await api('GET', `/employees/${P.E1}/contracts`, { token: await A() }));
  const h = hist.find((x) => x.id === c.id);
  violation('TIMELINE_BOTH', h?.document?.id === c.documentId && h?.terminationDocument?.id === term.id, 'contract history does not show both documents');
  violation('NO_LOCATOR', !JSON.stringify(h).includes(doc.fileUrl) && !('fileUrl' in (h?.terminationDocument ?? {})), 'contract history exposes a storage locator');
  ctx.note(`contract ${c.id}: documentId=${c.documentId}, terminationDocumentId=${term.id}`);
  P.LINKED = { contractId: c.id, contractDocumentId: c.documentId, terminationId: term.id };
});

secTest('P4-TERM-RETRY-01', { area: 'documents', sec: ['TW-006', 'REV-058'], title: 'a retried termination is refused with 409 and creates no second document, object or audit row' }, async () => {
  const c = await contractWithDocument(P.E2, 'retry');
  assertOk(await endContract(P.E2, c.id, 'retry-1'), 'first termination');
  const before = { row: await contractSnapshot(c.id), docs: await docCount(P.E2), objects: objectsOf(P.E2),
    audits: (await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1`, [c.id])).n };
  const again = await endContract(P.E2, c.id, 'retry-2');
  violation('RETRY_REFUSED', again.status === 409 && codeOf(again) === 'CONTRACT.TERMINATION_ALREADY_RECORDED', `retry got HTTP ${again.status} ${codeOf(again)}`);
  const afterRow = await contractSnapshot(c.id);
  violation('NO_DUPLICATE_DOCUMENT', (await docCount(P.E2)) === before.docs, 'the retry created a document');
  violation('NO_ORPHAN_OBJECT', objectsOf(P.E2) === before.objects, 'the retry left a storage object');
  violation('CONTRACT_UNCHANGED', JSON.stringify(afterRow) === JSON.stringify(before.row), 'the retry changed the contract', { before: before.row, after: afterRow });
  violation('NO_EXTRA_AUDIT', (await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1`, [c.id])).n === before.audits, 'the retry wrote an audit row');
});

secTest('P4-TERM-CONCURRENT-01', { area: 'documents', sec: ['TW-006', 'REV-058'], title: 'parallel terminations of one contract: exactly one succeeds, one link, no orphan document or object' }, async (ctx) => {
  const c = await contractWithDocument(P.E3, 'conc');
  const docs0 = await docCount(P.E3);
  const objects0 = objectsOf(P.E3);
  const N = 6;
  const results = await Promise.all(Array.from({ length: N }, (_, i) => endContract(P.E3, c.id, `conc-${i}`)));
  const okN = results.filter(ok).length;
  const conflicts = results.filter((r) => r.status === 409 && codeOf(r) === 'CONTRACT.TERMINATION_ALREADY_RECORDED').length;
  ctx.note(`statuses: ${results.map((r) => r.status).join(',')}`);
  violation('ONE_WINNER', okN === 1 && conflicts === N - 1, `${okN} succeeded, ${conflicts} conflicts`);
  const row = await contractSnapshot(c.id);
  const winner = payloadOf(results.find(ok))?.terminationDocument?.id;
  violation('ONE_LINK', row.terminationDocumentId === winner, 'the stored link is not the winning document');
  violation('ONE_DOCUMENT', (await docCount(P.E3)) === docs0 + 1, `documents grew by ${(await docCount(P.E3)) - docs0}`);
  violation('NO_ORPHAN_OBJECT', objectsOf(P.E3) === objects0 + 1, `storage objects grew by ${objectsOf(P.E3) - objects0}`);
  violation('CONTRACT_DOCUMENT_PRESERVED', row.documentId === c.documentId, 'the contract document link changed');
});

secTest('P4-TERM-ROLLBACK-01', { area: 'documents', sec: ['TW-006', 'REV-058'], title: 'a failure inside the termination transaction leaves no document, no link, no end date and no new object' }, async () => {
  const c = await contractWithDocument(P.E4, 'rb');
  const before = { row: await contractSnapshot(c.id), docs: await docCount(P.E4), objects: objectsOf(P.E4) };
  // Injected failure: the contract-end audit insert (the last write of the
  // transaction) is rejected by a test-only trigger scoped to THIS contract.
  const fn = `p4_tw006_fail_${p2id('P4T_FN').replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase()}`;
  await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'EMPLOYMENT_CONTRACT_ENDED' AND NEW."entityId" = '${c.id}' THEN RAISE EXCEPTION 'p4 injected failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${fn}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  let r;
  try {
    // The injected database failure is the answer under test (declared for this request).
    r = await endContract(P.E4, c.id, 'rb', { extra: { app5xxCode: 'GENERIC.UNEXPECTED' } });
  } finally {
    await q(`DROP TRIGGER IF EXISTS ${fn}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
  violation('FAILURE_REPORTED', r.status >= 500, `injected failure answered HTTP ${r.status}`);
  const afterRow = await contractSnapshot(c.id);
  violation('NO_PARTIAL_DOCUMENT', (await docCount(P.E4)) === before.docs, 'a document row survived the failed transaction');
  violation('NO_PARTIAL_CONTRACT', JSON.stringify(afterRow) === JSON.stringify(before.row), 'the contract changed although the transaction failed', { before: before.row, after: afterRow });
  violation('NEW_OBJECT_REMOVED', objectsOf(P.E4) === before.objects, 'the new storage object was not removed');
  // The same request succeeds once the fault is gone (nothing left behind blocks it).
  const retry = await endContract(P.E4, c.id, 'rb-2');
  assertOk(retry, 'termination after the injected failure');
  violation('RECOVERS', (await contractSnapshot(c.id)).terminationDocumentId === payloadOf(retry).terminationDocument?.id, 'link not set after recovery');
});

secTest('P4-TERM-ISOLATION-01', { area: 'documents', sec: ['TW-006'], title: 'the termination link is not usable across tenants or as a contract document, and is withheld from callers who may not read it' }, async () => {
  need(P.LINKED, 'P4-TERM-LINK-01 did not run');
  // Tenant B can neither end the contract nor see its history.
  const cross = await endContract(P.E1, P.LINKED.contractId, 'x', { token: await B() });
  violation('CROSS_TENANT_END', cross.status === 403 || cross.status === 404, `tenant-B caller got HTTP ${cross.status}`);
  const crossList = await api('GET', `/employees/${P.E1}/contracts`, { token: await B() });
  violation('CROSS_TENANT_LIST', crossList.status === 403 || crossList.status === 404, `tenant-B list got HTTP ${crossList.status}`);
  // The termination document cannot be linked as the contract document.
  const asContractDoc = await api('PATCH', `/employees/${P.E1}/contracts/${P.LINKED.contractId}`, { token: await A(), body: { documentId: P.LINKED.terminationId } });
  violation('NOT_CONTRACT_DOCUMENT', asContractDoc.status === 400 && codeOf(asContractDoc) === 'CONTRACT.DOCUMENT_IS_TERMINATION', `got HTTP ${asContractDoc.status} ${codeOf(asContractDoc)}`);
  // The generic update DTO cannot set or clear the link.
  const sneak = await api('PATCH', `/employees/${P.E1}/contracts/${P.LINKED.contractId}`, { token: await A(), body: { terminationDocumentId: null, notes: 'p4 synthetic' } });
  violation('LINK_NOT_WRITABLE', sneak.status === 400 || (await contractSnapshot(P.LINKED.contractId)).terminationDocumentId === P.LINKED.terminationId,
    `generic update cleared the link (HTTP ${sneak.status})`);
  // A soft-deleted termination document is withheld, the link itself is kept.
  await q(`UPDATE documents SET "deletedAt" = now() WHERE id = $1`, [P.LINKED.terminationId]);
  try {
    const hist = listOf(await api('GET', `/employees/${P.E1}/contracts`, { token: await A() }));
    const h = hist.find((x) => x.id === P.LINKED.contractId);
    violation('STALE_WITHHELD', h && h.terminationDocument === null && h.terminationDocumentLinkStatus === 'UNAVAILABLE', 'a deleted termination document is still presented');
    violation('CONTRACT_DOC_STILL_SHOWN', h?.document?.id === P.LINKED.contractDocumentId, 'the contract document vanished with the termination document');
    violation('LINK_KEPT', (await contractSnapshot(P.LINKED.contractId)).terminationDocumentId === P.LINKED.terminationId, 'the stored link was modified by a read');
  } finally {
    await q(`UPDATE documents SET "deletedAt" = NULL WHERE id = $1`, [P.LINKED.terminationId]);
  }
});

secTest('P4-TERM-SCHEMA-01', { area: 'documents', sec: ['TW-006'], title: 'the database refuses a termination document equal to the contract document and a document linked to two contracts' }, async () => {
  need(P.LINKED, 'P4-TERM-LINK-01 did not run');
  let err = null;
  try { await q(`UPDATE employment_contracts SET "terminationDocumentId" = "documentId" WHERE id = $1`, [P.LINKED.contractId]); } catch (e) { err = e; }
  violation('CHECK_CONSTRAINT', err?.code === '23514', `same-document link accepted (${err?.code ?? 'no error'})`);
  const other = await one(`SELECT id FROM employment_contracts WHERE "employeeId" = $1 AND id <> $2 AND "deletedAt" IS NULL LIMIT 1`, [P.E2, P.LINKED.contractId]);
  need(other, 'no second contract to test the unique link');
  err = null;
  try { await q(`UPDATE employment_contracts SET "terminationDocumentId" = $1 WHERE id = $2`, [P.LINKED.terminationId, other.id]); } catch (e) { err = e; }
  violation('UNIQUE_LINK', err?.code === '23505', `document linked to two contracts (${err?.code ?? 'no error'})`);
  const fk = await one(`SELECT confdeltype FROM pg_constraint WHERE conname = 'employment_contracts_terminationDocumentId_fkey'`);
  violation('FK_SET_NULL', fk?.confdeltype === 'n', `FK delete rule ${fk?.confdeltype}`);
});
