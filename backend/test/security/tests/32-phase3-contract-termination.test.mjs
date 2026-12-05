// Phase 3 Package C — TW-006 (BD-21): contract and termination documents are
// independent records.
//   Ending a contract with a termination file creates its own Document (own
//   id, stored file, verification status, audit trail, normal approval
//   policy). The contract keeps its original contract document: the
//   contract's documentId, the original document's file, status and audit
//   history are unchanged. Both documents are listed in Documents &
//   Compliance with the correct owner, tenant and type, and both files are
//   served only through the protected file route.
//   A structured contract → termination-document link needs a new column
//   (schema proposal in docs/software2-improvements/42); that migration is
//   not authorized, so the relationship is recorded by a decision probe and
//   TW-006 is not marked VERIFIED.
import { after, before } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, listOf, containsId, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, rowOf, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const PDF = (label) => Buffer.from(`%PDF-1.4\n% phase3 synthetic ${label}\n%%EOF\n`);
const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const contractType = await one(`SELECT id FROM document_types WHERE name = 'Employment Contract' AND "deletedAt" IS NULL`);
    need(contractType, 'canonical seed document type "Employment Contract" missing');
    P.T_CONTRACT = contractType.id;
    // A synthetic, active, non-contract termination type (document types are global).
    P.T_TERM = p2id('P3T_TYPE_TERMINATION');
    await q(`INSERT INTO document_types (id, name, code, category, required, "trackExpiry", "isActive", "updatedAt")
      VALUES ($1, 'P3 Synthetic Termination Notice', 'P3TN', 'Administrative', false, false, true, now()) ON CONFLICT (id) DO NOTHING`, [P.T_TERM]);
    P.EA = await employee('P3T_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Tereza', lastName: 'Terminova' });
    P.EA2 = await employee('P3T_EA2', { tenant: 'A', agency: 'AG_A1', firstName: 'Tereza', lastName: 'Terminovska' });
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const ok = (r) => r.status >= 200 && r.status < 300;

/** Create a contract with its contract document through the product path. */
async function contractWithDocument(employeeId, label) {
  const m = multipart({ startDate: '2026-01-01', contractType: 'Fixed-term' },
    { field: 'file', name: `p3-contract-${label}.pdf`, type: 'application/pdf', content: PDF(`contract-${label}`) });
  const r = await api('POST', `/employees/${employeeId}/contracts/with-document`, { token: await A(), raw: m.raw, headers: m.headers });
  assertOk(r, 'create contract with document');
  const c = payloadOf(r);
  need(c?.id && c?.documentId, 'contract or its document id missing from the response');
  return c;
}
async function endContract(employeeId, contractId, label, fields = {}, token) {
  const m = multipart({ endDate: '2026-11-30', ...fields },
    label ? { field: 'file', name: `p3-termination-${label}.pdf`, type: 'application/pdf', content: PDF(`termination-${label}`) } : undefined);
  return api('POST', `/employees/${employeeId}/contracts/${contractId}/end`, { token: token ?? await A(), raw: m.raw, headers: m.headers });
}
const docSnapshot = async (id) => {
  const d = await rowOf('documents', id);
  return d && { id: d.id, name: d.name, fileUrl: d.fileUrl, status: d.status, verifiedAt: d.verifiedAt?.toISOString?.() ?? null,
    entityType: d.entityType, entityId: d.entityId, documentTypeId: d.documentTypeId, tenantId: d.tenantId,
    deletedAt: d.deletedAt, archivedAt: d.archivedAt, issueDate: d.issueDate?.toISOString?.() ?? null, expiryDate: d.expiryDate?.toISOString?.() ?? null };
};
const auditCount = async (entityId) => (await one(`SELECT count(*)::int n FROM audit_logs WHERE "entityId" = $1`, [entityId])).n;

secTest('P3-TERM-INDEPENDENT-01', { area: 'documents', sec: ['TW-006'], title: 'ending a contract with a termination file creates an independent document and preserves the original contract document' }, async (ctx) => {
  const c = await contractWithDocument(P.EA, 'indep');
  const originalId = c.documentId;
  const before = await docSnapshot(originalId);
  need(before?.documentTypeId === P.T_CONTRACT, 'contract document was not filed under the contract type');
  const contractsBefore = (await one(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1 AND "deletedAt" IS NULL`, [P.EA])).n;
  const auditsBefore = await auditCount(originalId);

  const r = await endContract(P.EA, c.id, 'indep', { documentTypeId: P.T_TERM });
  assertOk(r, 'end contract with termination document');
  const body = payloadOf(r);
  const term = body?.terminationDocument;
  violation('TERMINATION_DOCUMENT_CREATED', !!term?.id, 'no termination document was created');
  violation('INDEPENDENT_RECORD', term.id !== originalId, 'the termination document reused the contract document record');

  const contract = await rowOf('employment_contracts', c.id);
  violation('CONTRACT_DOCUMENT_PRESERVED', contract.documentId === originalId, `contract documentId changed from the original to ${contract.documentId === term.id ? 'the termination document' : contract.documentId}`);
  assert.equal(contract.endDate?.toISOString().slice(0, 10), '2026-11-30', 'contract end date not set');
  assert.equal(contract.status, 'ENDED');
  const after = await docSnapshot(originalId);
  violation('ORIGINAL_UNCHANGED', JSON.stringify(after) === JSON.stringify(before), 'the original contract document changed', { before, after });
  assert.equal(await auditCount(originalId), auditsBefore, 'the original document gained audit entries');

  const t = await docSnapshot(term.id);
  violation('TERMINATION_OWNER', t.entityType === 'EMPLOYEE' && t.entityId === P.EA && t.tenantId === ids.T_A, 'termination document has the wrong owner or tenant', t);
  violation('TERMINATION_TYPE', t.documentTypeId === P.T_TERM, 'termination document has the wrong type', t);
  violation('NO_AUTO_VERIFY', t.status === 'PENDING' && !t.verifiedAt, `termination document was not left pending (status ${t.status})`);
  violation('DISTINCT_FILE', t.fileUrl !== before.fileUrl, 'termination document shares the contract document file');
  const contractsAfter = (await one(`SELECT count(*)::int n FROM employment_contracts WHERE "employeeId" = $1 AND "deletedAt" IS NULL`, [P.EA])).n;
  violation('NOT_A_CONTRACT', contractsAfter === contractsBefore, 'the termination document created or removed a contract record');
  const linked = (await one(`SELECT count(*)::int n FROM employment_contracts WHERE "documentId" = $1`, [term.id])).n;
  violation('NOT_A_CONTRACT', linked === 0, 'a contract record points at the termination document');
  const upload = await one(`SELECT "tenantId" FROM audit_logs WHERE "entityId" = $1 ORDER BY "createdAt" LIMIT 1`, [term.id]);
  violation('TERMINATION_AUDITED', !!upload, 'the termination document has no audit trail of its own');
  const ended = await one(`SELECT changes FROM audit_logs WHERE action = 'EMPLOYMENT_CONTRACT_ENDED' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [c.id]);
  violation('END_AUDITED', ended?.changes?.terminationDocumentId === term.id && ended?.changes?.contractDocumentId === originalId, 'contract end audit entry missing or incomplete');
  assert.equal(body.terminationLink, 'PENDING_SCHEMA_APPROVAL');
  ctx.note(`contract ${c.id} keeps ${originalId}; termination ${term.id}`);
  P.FIRST = { contractId: c.id, originalId, terminationId: term.id };
});

secTest('P3-TERM-LISTED-01', { area: 'documents', sec: ['TW-006'], title: 'both documents are listed in Documents & Compliance and the employee profile; the contract history keeps the contract document' }, async () => {
  need(P.FIRST, 'P3-TERM-INDEPENDENT-01 did not run');
  const tok = await A();
  const dc = listOf(await api('GET', `/documents?entityType=EMPLOYEE&entityId=${P.EA}&limit=100`, { token: tok }));
  for (const [label, id] of [['contract', P.FIRST.originalId], ['termination', P.FIRST.terminationId]]) {
    const row = dc.find((d) => d.id === id);
    violation('LISTED_IN_DC', !!row, `${label} document missing from Documents & Compliance`);
    violation('DC_OWNER_TYPE', row.entityId === P.EA && row.documentTypeId === (label === 'contract' ? P.T_CONTRACT : P.T_TERM), `${label} document listed with the wrong owner or type`);
  }
  const search = listOf(await api('GET', `/documents?search=${encodeURIComponent('p3-termination-indep')}&limit=50`, { token: tok }));
  violation('DC_SEARCH', containsId(search, P.FIRST.terminationId), 'existing D&C search does not find the termination document');
  const typeFilter = listOf(await api('GET', `/documents?documentTypeId=${P.T_TERM}&limit=100`, { token: tok }));
  violation('DC_FILTER', containsId(typeFilter, P.FIRST.terminationId) && !containsId(typeFilter, P.FIRST.originalId), 'existing D&C type filter does not separate the two documents');
  const profile = listOf(await api('GET', `/documents/entity/EMPLOYEE/${P.EA}?limit=100`, { token: tok }));
  violation('LISTED_ON_PROFILE', containsId(profile, P.FIRST.originalId) && containsId(profile, P.FIRST.terminationId), 'employee profile documents do not list both');
  const history = listOf(await api('GET', `/employees/${P.EA}/contracts`, { token: tok }));
  const row = history.find((c) => c.id === P.FIRST.contractId);
  violation('HISTORY_CONTRACT_DOC', row?.document?.id === P.FIRST.originalId, 'contract history no longer shows the original contract document');
});

secTest('P3-TERM-VERIFY-01', { area: 'documents', sec: ['TW-006'], title: 'verification of the two documents stays independent' }, async () => {
  need(P.FIRST, 'P3-TERM-INDEPENDENT-01 did not run');
  const tok = await A();
  assertOk(await api('POST', `/documents/${P.FIRST.terminationId}/verify`, { token: tok, body: { action: 'VERIFY' } }), 'verify termination document');
  violation('VERIFY_INDEPENDENT', (await rowOf('documents', P.FIRST.originalId)).status === 'PENDING', 'verifying the termination document changed the contract document');
  assertOk(await api('POST', `/documents/${P.FIRST.originalId}/verify`, { token: tok, body: { action: 'REJECT', reason: 'synthetic rejection' } }), 'reject contract document');
  violation('VERIFY_INDEPENDENT', (await rowOf('documents', P.FIRST.terminationId)).status === 'VERIFIED', 'rejecting the contract document changed the termination document');
  violation('CONTRACT_DOCUMENT_PRESERVED', (await rowOf('employment_contracts', P.FIRST.contractId)).documentId === P.FIRST.originalId, 'verification changed the contract link');
});

secTest('P3-TERM-FILES-01', { area: 'documents', sec: ['TW-006'], title: 'both files are served only through the protected file route, to authorized callers' }, async () => {
  need(P.FIRST, 'P3-TERM-INDEPENDENT-01 did not run');
  for (const id of [P.FIRST.originalId, P.FIRST.terminationId]) {
    const own = await api('GET', `/documents/${id}/file`, { token: await A() });
    assertOk(own, 'authorized preview');
    const dl = await api('GET', `/documents/${id}/file?download=1`, { token: await A() });
    assertOk(dl, 'authorized download');
    const foreign = await api('GET', `/documents/${id}/file`, { token: await B() });
    violation('FILE_CROSS_TENANT', foreign.status === 403 || foreign.status === 404, `tenant-B caller got HTTP ${foreign.status}`);
    const anon = await api('GET', `/documents/${id}/file`, {});
    violation('FILE_UNAUTHENTICATED', anon.status === 401, `unauthenticated caller got HTTP ${anon.status}`);
    const det = payloadOf(await api('GET', `/documents/${id}`, { token: await A() }));
    violation('NO_LOCATOR', !JSON.stringify(det ?? {}).includes((await rowOf('documents', id)).fileUrl), 'document response exposes the storage locator');
  }
});

secTest('P3-TERM-DENY-01', { area: 'documents', sec: ['TW-006'], title: 'invalid termination requests are refused without creating documents or changing the contract' }, async () => {
  const c = await contractWithDocument(P.EA2, 'deny');
  const docsOf = async () => (await one(`SELECT count(*)::int n FROM documents WHERE "entityId" = $1`, [P.EA2])).n;
  const n0 = await docsOf();
  // A contract type is refused: it would be auto-synced into a contract record.
  const asContract = await endContract(P.EA2, c.id, 'deny-ct', { documentTypeId: P.T_CONTRACT });
  violation('CONTRACT_TYPE_REFUSED', asContract.status === 400 && codeOf(asContract) === 'CONTRACT.TERMINATION_TYPE_INVALID', `contract type accepted (HTTP ${asContract.status} ${codeOf(asContract)})`);
  // Cross-tenant: tenant B cannot end a tenant-A contract or attach a file to it.
  const cross = await endContract(P.EA2, c.id, 'deny-x', { documentTypeId: P.T_TERM }, await B());
  violation('CROSS_TENANT_END', cross.status === 403 || cross.status === 404, `tenant-B caller got HTTP ${cross.status}`);
  // Another employee's contract id under this employee: not found.
  need(P.FIRST, 'P3-TERM-INDEPENDENT-01 did not run');
  const wrongEmp = await endContract(P.EA2, P.FIRST.contractId, 'deny-emp', { documentTypeId: P.T_TERM });
  violation('CONTRACT_OWNER', wrongEmp.status === 404, `contract of another employee accepted (HTTP ${wrongEmp.status})`);
  const early = await endContract(P.EA2, c.id, 'deny-early', { documentTypeId: P.T_TERM, endDate: '2025-06-01' });
  violation('END_BEFORE_START', early.status === 400 && codeOf(early) === 'CONTRACT.END_BEFORE_START', `end before start accepted (HTTP ${early.status})`);
  const noAuth = await endContract(P.EA2, c.id, 'deny-ro', { documentTypeId: P.T_TERM }, await tokenFor('U_A_READONLY'));
  violation('END_REQUIRES_WRITE', noAuth.status === 403, `read-only caller got HTTP ${noAuth.status}`);
  violation('NO_DOCUMENT_ON_REFUSAL', (await docsOf()) === n0, 'a refused request left a document behind');
  const row = await rowOf('employment_contracts', c.id);
  violation('CONTRACT_UNCHANGED', row.documentId === c.documentId && row.endDate === null, 'a refused request changed the contract');
  // Without a file the contract is simply ended; nothing is uploaded.
  const plain = await endContract(P.EA2, c.id, null);
  assertOk(plain, 'end without a file');
  assert.equal(payloadOf(plain).terminationDocument, null);
  violation('NO_DOCUMENT_WITHOUT_FILE', (await docsOf()) === n0, 'ending without a file created a document');
  violation('CONTRACT_DOCUMENT_PRESERVED', (await rowOf('employment_contracts', c.id)).documentId === c.documentId, 'ending without a file changed the contract link');
});

secTest('P3-TERM-HISTORICAL-01', { area: 'documents', sec: ['TW-006'], title: 'existing contract links stay valid and the default termination type is resolved by name' }, async () => {
  // Fixture contract with a valid historical link (REV-030) still resolves.
  const tok = await A();
  const hist = listOf(await api('GET', `/employees/${ids.E_C_A}/contracts`, { token: tok }));
  const okRow = hist.find((c) => c.id === ids.C_C_OK);
  violation('HISTORICAL_LINK', okRow?.document?.id === ids.D_C_NEWKEY, 'historical contract link no longer resolves');
  // Default type: with no documentTypeId the synthetic "Termination" type is chosen.
  const c = await contractWithDocument(P.EA2, 'auto');
  const r = await endContract(P.EA2, c.id, 'auto');
  assertOk(r, 'end with the default termination type');
  violation('DEFAULT_TYPE', payloadOf(r).terminationDocument?.documentTypeId === P.T_TERM, 'default termination type not resolved');
  violation('CONTRACT_DOCUMENT_PRESERVED', (await rowOf('employment_contracts', c.id)).documentId === c.documentId, 'contract link changed');
});

decisionProbe('P3-TERM-LINK-SCHEMA', {
  area: 'documents', decision: 'BD-21', sec: ['TW-006'],
  title: 'contract history link to the termination document (needs an additive column; migration not authorized)',
  alternatives: {
    'blocked-pending-schema': 'the contract record carries no termination-document reference; the termination document is reachable from D&C and the profile only',
    'linked': 'the contract response references the termination document',
  },
}, async (ctx) => {
  need(P.FIRST, 'P3-TERM-INDEPENDENT-01 did not run');
  const cols = await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'employment_contracts' AND column_name ILIKE '%terminat%'`);
  const hist = listOf(await api('GET', `/employees/${P.EA}/contracts`, { token: await A() }));
  const row = hist.find((c) => c.id === P.FIRST.contractId);
  const linked = JSON.stringify(row ?? {}).includes(P.FIRST.terminationId);
  const observed = linked ? 'linked' : 'blocked-pending-schema';
  ctx.note(`termination columns: ${cols.length}; contract response references termination document: ${linked}`);
  return observed;
});
