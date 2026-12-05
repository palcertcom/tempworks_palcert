// Phase 4 Package C — BD-20 and TW-005-SCHEMA (approved 2026-12-05).
//   * ONE resolver of a person's required documents: the union, without
//     duplicates, of the current stage's, the job type's and the job ad's
//     requirements, each with its provenance; a name that matches no
//     document type is kept (UNRESOLVED, missing).
//   * A requirement is SATISFIED only by a VERIFIED document owned by the
//     person, of the person's tenant, not expired (Europe/Bratislava), not
//     archived and not deleted. PENDING is IN_REVIEW (not satisfied); missing,
//     rejected and expired are MISSING.
//   * Procurement (REQUESTED … CANCELLED) is a separate record that never
//     verifies or satisfies anything; it is tenant-isolated and audited, and
//     it follows the person through Candidate → Employee conversion.
// All data is synthetic (label P4R_*).
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { applicant, document, codeOf } from '../lib/phase2.mjs';
import { docType, jobType, jobAd, workflowWith, bratislavaDay } from '../lib/phase4.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const T = {};
let ready;
async function setup() {
  if (ready) return ready;
  ready = (async () => {
    T.T1 = await docType('P4R_T1', 'P4 Synthetic Passport');
    T.T2 = await docType('P4R_T2', 'P4 Synthetic Work Permit');
    T.T3 = await docType('P4R_T3', 'P4 Synthetic Medical');
    T.T4 = await docType('P4R_T4', 'P4 Synthetic Contract');
    // Job type names in another letter case, one duplicate of the stage, one unknown name.
    T.JT = await jobType('P4R_JT', ['p4 synthetic passport', 'P4 Synthetic Work Permit', 'P4 Synthetic Unknown Licence']);
    T.AD = await jobAd('P4R_AD', 'A', ['P4 Synthetic Work Permit', 'P4 Synthetic Medical']);
    T.AD_B = await jobAd('P4R_AD_B', 'B', ['P4 Synthetic Contract']);
    T.WF = await workflowWith('P4R_WF', 'A', [{ name: 'Documents', requiredDocs: [T.T1.id], optionalDocs: [T.T4.id] }, { name: 'Placement', isFinal: true }]);
    return T;
  })();
  return ready;
}
before(setup);

async function candidateOnWf(label, extra = {}) {
  const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Rena', lastName: `Req${label.slice(-3)}`,
    extra: { jobTypeId: T.JT, jobAdId: T.AD, ...extra } });
  assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: T.WF.id } }), `assign ${label}`);
  return cand;
}
const requirements = async (ownerType, ownerId, token) =>
  api('GET', `/document-procurements/requirements?ownerType=${ownerType}&ownerId=${ownerId}`, { token: token ?? await HR() });
const byType = (r, typeId) => payloadOf(r)?.requirements?.find((x) => x.documentTypeId === typeId);

secTest('P4-RD-UNION-01', { area: 'documents', sec: ['BD-20'], title: 'requirements are the union of stage, job type and job ad (deduplicated, with provenance); unknown names stay visible as missing; optional stage docs are not required' }, async () => {
  const cand = await candidateOnWf('P4R_UNION');
  const r = await requirements('APPLICANT', cand);
  assertOk(r, 'requirements');
  const reqs = payloadOf(r).requirements;
  const kinds = (x) => (x?.sources ?? []).map((s) => s.kind).sort().join(',');
  violation('NO_DUPLICATES', new Set(reqs.map((x) => x.key)).size === reqs.length, 'a requirement is listed twice');
  violation('UNION_STAGE_JOBTYPE', kinds(byType(r, T.T1.id)) === 'JOB_TYPE,STAGE', `passport sources: ${kinds(byType(r, T.T1.id))}`);
  violation('UNION_JOBTYPE_AD', kinds(byType(r, T.T2.id)) === 'JOB_AD,JOB_TYPE', `work permit sources: ${kinds(byType(r, T.T2.id))}`);
  violation('UNION_AD', kinds(byType(r, T.T3.id)) === 'JOB_AD', `medical sources: ${kinds(byType(r, T.T3.id))}`);
  const unknown = reqs.find((x) => x.documentTypeId === null);
  violation('UNRESOLVED_KEPT', unknown && unknown.state === 'MISSING' && unknown.reason === 'UNRESOLVED', 'an unknown required name was dropped');
  violation('OPTIONAL_NOT_REQUIRED', !byType(r, T.T4.id), 'an optional stage document was made required');
  assert.equal(payloadOf(r).total, 4);
  assert.equal(payloadOf(r).complete, false);
});

secTest('P4-RD-STATES-01', { area: 'documents', sec: ['BD-20', 'BD-22'], title: 'only a VERIFIED, owned, in-tenant, unexpired, unarchived, undeleted document satisfies; PENDING is in review; rejected / expired are missing' }, async () => {
  const cand = await candidateOnWf('P4R_STATES');
  const doc = (label, typeId, status, extra = {}) => document(label, { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId, status, ...extra });
  // T1: valid through the end of today (Bratislava) → satisfied.
  await doc('P4R_STATES_D1', T.T1.id, 'VERIFIED', { expiryDate: bratislavaDay(0) });
  // T2: in review.
  await doc('P4R_STATES_D2', T.T2.id, 'PENDING');
  // T3: every non-satisfying variant of a VERIFIED document, then a rejected one (latest).
  await doc('P4R_STATES_D3_EXP', T.T3.id, 'VERIFIED', { expiryDate: bratislavaDay(-1), extra: { createdAt: new Date(Date.now() - 5000) } });
  await doc('P4R_STATES_D3_ARC', T.T3.id, 'VERIFIED', { extra: { archivedAt: new Date(), createdAt: new Date(Date.now() - 4000) } });
  await doc('P4R_STATES_D3_DEL', T.T3.id, 'VERIFIED', { extra: { deletedAt: new Date(), createdAt: new Date(Date.now() - 3000) } });
  await document('P4R_STATES_D3_FOREIGN', { tenant: 'B', ownerType: 'APPLICANT', ownerId: cand, typeId: T.T3.id, status: 'VERIFIED', extra: { createdAt: new Date(Date.now() - 2000) } });
  await doc('P4R_STATES_D3_OTHEROWNER', T.T3.id, 'VERIFIED', { ownerId: ids.AP_A_CAND });
  let r = await requirements('APPLICANT', cand);
  assertOk(r, 'requirements');
  violation('VERIFIED_SATISFIES', byType(r, T.T1.id)?.state === 'SATISFIED', `passport: ${byType(r, T.T1.id)?.state}`);
  violation('PENDING_IN_REVIEW', byType(r, T.T2.id)?.state === 'IN_REVIEW', `work permit: ${byType(r, T.T2.id)?.state}`);
  violation('NON_QUALIFYING_VERIFIED_MISSING', byType(r, T.T3.id)?.state === 'MISSING',
    `medical (expired / archived / deleted / foreign-tenant / other owner verified copies): ${byType(r, T.T3.id)?.state}`);
  assert.equal(byType(r, T.T3.id)?.reason, 'EXPIRED', 'the latest qualifying-by-owner document is the expired one');
  await doc('P4R_STATES_D3_REJ', T.T3.id, 'REJECTED', { extra: { createdAt: new Date() } });
  r = await requirements('APPLICANT', cand);
  violation('REJECTED_MISSING', byType(r, T.T3.id)?.state === 'MISSING' && byType(r, T.T3.id)?.reason === 'REJECTED', `medical after rejection: ${JSON.stringify(byType(r, T.T3.id))}`);
  assert.equal(payloadOf(r).satisfied, 1);
  assert.equal(payloadOf(r).inReview, 1);
  // The stage details view uses the same resolver (counts agree).
  const sd = await api('GET', `/workflows/stages/${T.WF.stages[0]}/details`, { token: await HR() });
  assertOk(sd, 'stage details');
  const person = payloadOf(sd).people.find((p) => p.personId === cand);
  violation('STAGE_VIEW_AGREES', person && person.requiredDocsTotal === 4 && person.requiredDocsVerified === 1 && person.requiredDocsUploaded === 2
    && person.requiredDocsComplete === false && person.requirements?.length === 4, `stage view: ${JSON.stringify({ t: person?.requiredDocsTotal, v: person?.requiredDocsVerified, u: person?.requiredDocsUploaded })}`);
});

secTest('P4-RD-FOREIGN-AD-01', { area: 'documents', sec: ['BD-20', 'BD-06'], title: "another tenant's job ad never imposes requirements" }, async () => {
  const cand = await candidateOnWf('P4R_FOREIGNAD', { jobAdId: T.AD_B });
  const r = await requirements('APPLICANT', cand);
  assertOk(r, 'requirements');
  // Phase 5 (REV-063): the foreign ad imposes NO document requirement and is
  // reported as a configuration conflict (fail closed: never complete),
  // without disclosing the other tenant's ad title.
  const p = payloadOf(r);
  const adEntries = p.requirements.filter((x) => x.sources.some((s) => s.kind === 'JOB_AD'));
  violation('FOREIGN_AD_IGNORED', !byType(r, T.T4.id) && adEntries.every((x) => x.documentTypeId === null),
    'a tenant-B job ad added a requirement to a tenant-A candidate');
  violation('FOREIGN_AD_FLAGGED', adEntries.length === 1 && adEntries[0].state === 'MISSING' && adEntries[0].reason === 'SOURCE_TENANT_CONFLICT' && p.complete === false,
    `foreign ad not flagged as a conflict: ${JSON.stringify(adEntries)} complete=${p.complete}`);
  violation('FOREIGN_AD_NOT_DISCLOSED', adEntries.every((x) => !x.documentTypeName && x.sources.every((s) => !s.label)),
    `the other tenant's ad title was disclosed: ${JSON.stringify(adEntries)}`);
});

secTest('P4-PROC-NEVER-SATISFIES-01', { area: 'documents', sec: ['TW-005', 'BD-20'], title: 'procurement states are recorded, audited and tenant-stamped, but never verify a document or satisfy a requirement' }, async () => {
  const cand = await candidateOnWf('P4R_PROC');
  const docsBefore = (await one(`SELECT count(*)::int n FROM documents WHERE "entityId" = $1`, [cand])).n;
  for (const status of ['REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED']) {
    const s = await api('PUT', '/document-procurements', { token: await HR(), body: { ownerType: 'APPLICANT', ownerId: cand, documentTypeId: T.T3.id, status } });
    assertOk(s, `set ${status}`);
    const r = await requirements('APPLICANT', cand);
    violation('PROCUREMENT_NOT_SATISFYING', byType(r, T.T3.id)?.state === 'MISSING' && byType(r, T.T3.id)?.procurement?.status === status,
      `${status}: ${JSON.stringify(byType(r, T.T3.id))}`);
  }
  const row = await one(`SELECT id, "tenantId", status, "createdById", "updatedById" FROM document_procurements WHERE "ownerId" = $1 AND "documentTypeId" = $2`, [cand, T.T3.id]);
  violation('TENANT_STAMPED', row?.tenantId === ids.T_A && row?.status === 'RECEIVED', 'procurement row missing or not stamped with the owner tenant');
  const audits = await q(`SELECT changes FROM audit_logs WHERE action = 'DOCUMENT_PROCUREMENT_SET' AND "entityId" = $1 ORDER BY "createdAt"`, [row.id]);
  const ch = audits.map((a) => (typeof a.changes === 'string' ? JSON.parse(a.changes) : a.changes));
  violation('AUDITED', ch.length === 4 && ch[0].from === null && ch[0].to === 'REQUESTED' && ch[3].from === 'IN_PROGRESS' && ch[3].to === 'RECEIVED',
    `audit trail: ${JSON.stringify(ch.map((c) => [c.from, c.to]))}`);
  violation('NO_DOCUMENT_TOUCHED', (await one(`SELECT count(*)::int n FROM documents WHERE "entityId" = $1`, [cand])).n === docsBefore, 'procurement created a document');
  const bad = await api('PUT', '/document-procurements', { token: await HR(), body: { ownerType: 'APPLICANT', ownerId: cand, documentTypeId: T.T3.id, status: 'VERIFIED' } });
  violation('NO_VERIFIED_STATE', bad.status === 400, `status VERIFIED accepted: HTTP ${bad.status}`);
  const badOwner = await api('PUT', '/document-procurements', { token: await HR(), body: { ownerType: 'AGENCY', ownerId: cand, documentTypeId: T.T3.id, status: 'APPLIED' } });
  violation('OWNER_TYPE_LIMITED', badOwner.status === 400, `owner type AGENCY accepted: HTTP ${badOwner.status}`);
});

secTest('P4-PROC-ISOLATION-01', { area: 'documents', sec: ['TW-005', 'BD-20'], title: "another tenant cannot read a person's requirements or procurement, nor record procurement for them (404, nothing written)" }, async () => {
  const cand = await candidateOnWf('P4R_ISO');
  const before = (await one(`SELECT count(*)::int n FROM document_procurements WHERE "ownerId" = $1`, [cand])).n;
  const rq = await requirements('APPLICANT', cand, await B());
  violation('REQUIREMENTS_404', rq.status === 404, `tenant B read requirements: HTTP ${rq.status}`);
  const ls = await api('GET', `/document-procurements?ownerType=APPLICANT&ownerId=${cand}`, { token: await B() });
  violation('LIST_404', ls.status === 404, `tenant B listed procurement: HTTP ${ls.status}`);
  const st = await api('PUT', '/document-procurements', { token: await B(), body: { ownerType: 'APPLICANT', ownerId: cand, documentTypeId: T.T1.id, status: 'REQUESTED' } });
  violation('SET_404', st.status === 404, `tenant B recorded procurement: HTTP ${st.status} ${codeOf(st) ?? ''}`);
  violation('NOTHING_WRITTEN', (await one(`SELECT count(*)::int n FROM document_procurements WHERE "ownerId" = $1`, [cand])).n === before, 'a row was written');
  // Positive control.
  assertOk(await requirements('APPLICANT', cand), 'own tenant reads requirements');
});

secTest('P4-PROC-CONVERSION-01', { area: 'applicants', sec: ['TW-005', 'REV-054'], title: 'procurement rows follow the candidate to the employee inside the conversion transaction' }, async () => {
  const cand = await applicant('P4R_CONV', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Rena', lastName: 'Konverzna',
    extra: { nationality: 'Testland', dateOfBirth: new Date('1989-02-03T00:00:00Z'), jobTypeId: T.JT,
      applicationData: JSON.stringify({ homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' },
        emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 077' }) } });
  assertOk(await api('PUT', '/document-procurements', { token: await HR(), body: { ownerType: 'APPLICANT', ownerId: cand, documentTypeId: T.T2.id, status: 'APPLIED' } }), 'procurement');
  const c = await api('POST', `/applicants/${cand}/convert`, { token: await HR(), body: { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } });
  assertOk(c, 'convert');
  const emp = await one(`SELECT "convertedToEmployeeId" id FROM applicants WHERE id = $1`, [cand]);
  need(emp?.id, 'employee not created');
  const row = await one(`SELECT "ownerType", "ownerId", status, "tenantId" FROM document_procurements WHERE "documentTypeId" = $1 AND ("ownerId" = $2 OR "ownerId" = $3)`, [T.T2.id, cand, emp.id]);
  violation('PROCUREMENT_MOVED', row && row.ownerType === 'EMPLOYEE' && row.ownerId === emp.id && row.status === 'APPLIED' && row.tenantId === ids.T_A,
    `procurement after conversion: ${JSON.stringify(row)}`);
  const r = await requirements('EMPLOYEE', emp.id);
  assertOk(r, 'employee requirements');
  violation('EMPLOYEE_VIEW', byType(r, T.T2.id)?.procurement?.status === 'APPLIED' && byType(r, T.T2.id)?.state === 'MISSING', 'employee requirement view lost the procurement state');
});

secTest('BD06-EXECUTION-ISOLATION-01', { area: 'workflow', sec: ['BD-06', 'SEC-09'], title: 'a global template is usable by every tenant while its execution data stays isolated: each tenant sees only its own candidates on the shared template' }, async () => {
  const a = await applicant('P4R_GLOBAL_A', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Gita', lastName: 'Globalna' });
  const b = await applicant('P4R_GLOBAL_B', { tenant: 'B', agency: 'AG_B1', tier: 'CANDIDATE', firstName: 'Gita', lastName: 'Globalbe' });
  assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: a, workflowId: ids.WF_GLOBAL } }), 'tenant A uses the global template');
  assertOk(await api('POST', '/workflows/assign', { token: await B(), body: { candidateId: b, workflowId: ids.WF_GLOBAL } }), 'tenant B uses the global template');
  const seen = async (token) => {
    const r = await api('GET', `/workflows/${ids.WF_GLOBAL}/board`, { token });
    assertOk(r, 'board');
    return (payloadOf(r)?.columns ?? []).flatMap((c) => (c.candidates ?? []).map((x) => x.candidate?.id));
  };
  const sa = await seen(await HR());
  const sb = await seen(await B());
  violation('A_SEES_OWN_ONLY', sa.includes(a) && !sb.includes(a) && !sa.includes(b), 'tenant A sees a tenant-B execution on the shared template (or misses its own)');
  violation('B_SEES_OWN_ONLY', sb.includes(b) && !sa.includes(b), 'tenant B sees a tenant-A execution on the shared template (or misses its own)');
  const stA = await api('GET', `/workflows/stages/${ids.WF_GLOBAL_S1}/details`, { token: await HR() });
  assertOk(stA, 'stage details');
  const people = (payloadOf(stA)?.people ?? []).map((p) => p.personId);
  violation('STAGE_VIEW_ISOLATED', people.includes(a) && !people.includes(b), 'the global stage view mixes tenants');
  const asg = await one(`SELECT "tenantId" FROM candidate_workflow_assignments WHERE "candidateId" = $1 AND "workflowId" = $2`, [b, ids.WF_GLOBAL]);
  violation('EXECUTION_STAMPED', asg?.tenantId === ids.T_B, 'the execution on the global template is not stamped with its own tenant');
});
