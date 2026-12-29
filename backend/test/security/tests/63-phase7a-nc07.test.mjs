// Phase 7A (NC-07) — the TW-006 invariant "a contract's termination document
// is never its contract document", shown at TWO independent levels:
//
//   database     the CHECK constraint
//                employment_contracts_termination_not_contract_doc_chk
//                exists with the expected definition and refuses the state
//                (SQLSTATE 23514) on INSERT and on UPDATE — evidence that does
//                not depend on any application code;
//   application  the API never reaches that state (CONTRACT.DOCUMENT_IS_
//                TERMINATION; ending a contract keeps its contract document —
//                P4-TERM-LINK-01), and if a regression ever let the write
//                through, the CHECK rejection is answered with a controlled
//                409 CONTRACT.TERMINATION_DOCUMENT_CONFLICT (the NC-07
//                negative control drives exactly that regression; its
//                evidence is recorded separately from this database test).
//
// Every write here runs in a transaction that is rolled back.
import { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assert, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { one, closeDb, txClient } from '../lib/db.mjs';

after(closeDb);
const CHECK = 'employment_contracts_termination_not_contract_doc_chk';

/** Run `sql` in its own rolled-back transaction; return the database error (or null). */
async function refusal(setup, sql, params) {
  const tx = await txClient();
  try {
    await setup(tx);
    await tx.query('SAVEPOINT probe');
    try { await tx.query(sql, params); return null; } catch (e) { return e; }
  } finally { await tx.rollback(); }
}

secTest('P7A-NC07-DB-CHECK-01', { area: 'documents', sec: ['TW-006', 'NC-07', 'REV-058'], title: 'database level: the CHECK constraint refuses a contract whose termination document is its contract document (INSERT and UPDATE), independent of the application' }, async (ctx) => {
  const def = await one(`SELECT pg_get_constraintdef(c.oid) AS def, c.convalidated AS valid FROM pg_constraint c
    WHERE c.conname = $1 AND c.conrelid = '"employment_contracts"'::regclass`, [CHECK]);
  need(def, `constraint ${CHECK} is missing from the fixture database (migration not applied?)`);
  violation('DB_CHECK_PRESENT', def.valid === true && /"terminationDocumentId" IS NULL/.test(def.def) && /"documentId" IS NULL/.test(def.def) && /"terminationDocumentId" <> "documentId"/.test(def.def),
    `unexpected constraint definition: ${def.def} (validated ${def.valid})`);

  const docId = ids.D_A1;
  need(docId, 'fixture document D_A1 missing');
  const contractId = randomUUID();
  const insertContract = (tx) => tx.query(`INSERT INTO employment_contracts (id, "employeeId", "startDate", "documentId", "tenantId", "updatedAt")
    VALUES ($1, $2, '2036-01-01', $3, $4, now())`, [contractId, ids.E_A1, docId, ids.T_A]);

  const upd = await refusal(insertContract, `UPDATE employment_contracts SET "terminationDocumentId" = "documentId" WHERE id = $1`, [contractId]);
  violation('DB_REFUSES_UPDATE', upd?.code === '23514' && upd?.constraint === CHECK, `UPDATE to the same document: ${upd ? `${upd.code} ${upd.constraint}` : 'accepted'}`);

  const ins = await refusal(async () => {}, `INSERT INTO employment_contracts (id, "employeeId", "startDate", "documentId", "terminationDocumentId", "tenantId", "updatedAt")
    VALUES ($1, $2, '2036-01-01', $3, $3, $4, now())`, [randomUUID(), ids.E_A1, docId, ids.T_A]);
  violation('DB_REFUSES_INSERT', ins?.code === '23514' && ins?.constraint === CHECK, `INSERT with the same document twice: ${ins ? `${ins.code} ${ins.constraint}` : 'accepted'}`);

  // Positive controls: the states the constraint must still allow.
  const other = await refusal(insertContract, `UPDATE employment_contracts SET "terminationDocumentId" = $2 WHERE id = $1`, [contractId, ids.D_A_CAND ?? ids.D_A_EXP]);
  assert.equal(other, null, `a different termination document must be allowed: ${other?.message}`);
  const cleared = await refusal(insertContract, `UPDATE employment_contracts SET "documentId" = NULL, "terminationDocumentId" = $2 WHERE id = $1`, [contractId, docId]);
  assert.equal(cleared, null, `no contract document + a termination document must be allowed: ${cleared?.message}`);
  ctx.note(`database evidence: ${upd.code} ${upd.constraint} (UPDATE), ${ins.code} ${ins.constraint} (INSERT)`);
});
