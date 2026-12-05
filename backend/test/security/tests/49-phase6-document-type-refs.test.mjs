// Phase 6 Package B (P6-DOCUMENT-TYPE-SCHEMA; completes P4-DOCUMENT-TYPE-ID).
//   * Job types, job ads and stage templates store their required documents
//     as stable references BY DOCUMENT TYPE ID (document_requirement_refs);
//     renaming or translating a document type never changes a requirement.
//   * A configuration request by id must name existing, non-deleted types; a
//     request that still sends names (older clients) is resolved strictly:
//     ambiguous, deleted and unknown names are refused, never guessed, and
//     nothing is written.
//   * A source without references (not reconciled) keeps the Phase 4/5 name
//     rules; a source with references is resolved from them only.
//   * A referenced type that is soft-deleted later fails closed (missing,
//     transition refused); a requirement imposed by several sources is listed
//     once, with every source kept.
//   * The reconciliation procedure (scripts/saas/document-type-refs/
//     reconcile.mjs) reports read-only, applies idempotently on a local
//     database only, keeps every historical value and never guesses.
//   * BD-48: job types and stage templates are global configuration managed
//     by an authorized PlatformAdmin only; job ads stay tenant-scoped.
// All data is synthetic (label P6R_*).
import { after, before } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync, mkdirSync } from 'node:fs';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { applicant, document, codeOf, p2id } from '../lib/phase2.mjs';
import { docType, jobType, jobAd, workflowWith } from '../lib/phase4.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';
import { BACKEND_DIR, WORK_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const OP = () => tokenFor('U_PA_OPERATOR');
const T = {};
let ready;
async function setup() {
  if (ready) return ready;
  ready = (async () => {
    T.T1 = await docType('P6R_T1', 'P6 Ref Passport');
    T.T2 = await docType('P6R_T2', 'P6 Ref Work Permit');
    T.T3 = await docType('P6R_T3', 'P6 Ref Medical');
    T.T5 = await docType('P6R_T5', 'P6 Ref Safety Card');
    T.TDEL = await docType('P6R_TDEL', 'P6 Ref Withdrawn Licence');
    await q(`UPDATE document_types SET "deletedAt" = now() WHERE id = $1`, [T.TDEL.id]);
    // Two live types whose names differ only in letter case → a name is ambiguous.
    T.DUP1 = await docType('P6R_DUP1', 'P6 Ref Twin Certificate');
    T.DUP2 = await docType('P6R_DUP2', 'p6 ref twin certificate');
    T.WF = await workflowWith('P6R_WF', 'A', [{ name: 'Documents', requiredDocs: [T.T1.id] }, { name: 'Placement', isFinal: true }]);
    return T;
  })();
  return ready;
}
before(setup);

const refsOf = (kind, sourceId) => q(`SELECT "documentTypeId", resolution, "unresolvedKey", "legacyValue", origin, position
  FROM document_requirement_refs WHERE "sourceKind" = $1 AND "sourceId" = $2 ORDER BY position, id`, [kind, sourceId]);
const requirements = async (ownerId) => api('GET', `/document-procurements/requirements?ownerType=APPLICANT&ownerId=${ownerId}`, { token: await HR() });
const byType = (r, typeId) => payloadOf(r)?.requirements?.find((x) => x.documentTypeId === typeId);
async function candidate(label, extra = {}, wf = null) {
  const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ida', lastName: `Ref${label.slice(-3)}`, extra });
  if (wf) assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: wf.id } }), `assign ${label}`);
  return cand;
}
async function createJobType(label, body) {
  const r = await api('POST', '/settings/job-types', { token: await OP(), body: { name: `P6 Ref Job ${label}`, ...body } });
  return r;
}

secTest('P6-DTREF-RENAME-01', { area: 'documents', sec: ['P6-DOCUMENT-TYPE-SCHEMA', 'BD-20'], title: 'a requirement configured by id survives renaming and re-translating the document type (resolver, configuration view)' }, async () => {
  const jt = await createJobType('RENAME', { requiredDocumentTypeIds: [T.T2.id, T.T3.id] });
  assertOk(jt, 'create job type by id');
  const jtId = payloadOf(jt).id;
  const refs = await refsOf('JOB_TYPE', jtId);
  violation('STORED_BY_ID', refs.length === 2 && refs[0].documentTypeId === T.T2.id && refs[1].documentTypeId === T.T3.id
    && refs.every((r) => r.resolution === 'RESOLVED' && r.origin === 'CONFIGURATION' && r.legacyValue === null), `refs: ${JSON.stringify(refs)}`);
  const cand = await candidate('P6R_RENAME', { jobTypeId: jtId });
  // Rename AND translate the type (PlatformAdmin OPERATOR, BD-48).
  const ren = await api('PATCH', `/settings/document-types/${T.T3.id}`, { token: await OP(),
    body: { name: 'P6 Ref Medical Fitness (renamed)', translations: { de: { name: 'P6 Ärztliches Attest' }, ar: { name: 'شهادة طبية P6' } } } });
  assertOk(ren, 'rename document type');
  const r = await requirements(cand);
  assertOk(r, 'requirements');
  violation('REQUIREMENT_KEPT_AFTER_RENAME', !!byType(r, T.T3.id) && byType(r, T.T3.id).state === 'MISSING',
    `the renamed type is no longer required: ${JSON.stringify(payloadOf(r).requirements.map((x) => [x.documentTypeId, x.reason]))}`);
  violation('NO_UNRESOLVED_AFTER_RENAME', payloadOf(r).requirements.every((x) => x.documentTypeId !== null), 'a rename produced an unresolved requirement');
  // The configuration view reports the CURRENT name and the ids.
  const list = await api('GET', '/settings/job-types?includeInactive=true', { token: await OP() });
  assertOk(list, 'list job types');
  const row = payloadOf(list).find?.((x) => x.id === jtId) ?? (Array.isArray(list.body) ? list.body.find((x) => x.id === jtId) : null);
  violation('VIEW_CURRENT_NAME', row && row.requiredDocuments.includes('P6 Ref Medical Fitness (renamed)') && row.requiredDocumentTypeIds.includes(T.T3.id),
    `view: ${JSON.stringify(row && { n: row.requiredDocuments, i: row.requiredDocumentTypeIds })}`);
  // A verified document of the renamed type satisfies the requirement.
  await document('P6R_RENAME_D3', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.T3.id, status: 'VERIFIED' });
  violation('SATISFIED_BY_ID', byType(await requirements(cand), T.T3.id)?.state === 'SATISFIED', 'a verified document of the renamed type does not satisfy');
});

secTest('P6-DTREF-LEGACY-NAMES-01', { area: 'documents', sec: ['P6-DOCUMENT-TYPE-SCHEMA'], title: 'a source without references keeps the name rules; a name-based request from an older client is stored by id' }, async () => {
  // A historical job type (name list, no references): valid name in another letter case resolves.
  const legacy = await jobType('P6R_LEGACY', ['p6 ref passport']);
  const cand = await candidate('P6R_LEGACY', { jobTypeId: legacy });
  const r = await requirements(cand);
  assertOk(r, 'requirements');
  violation('LEGACY_NAME_RESOLVES', byType(r, T.T1.id)?.sources?.some((s) => s.kind === 'JOB_TYPE'), `legacy: ${JSON.stringify(payloadOf(r).requirements)}`);
  assert.equal((await refsOf('JOB_TYPE', legacy)).length, 0, 'reading never writes references');
  // An older client sends names: resolved strictly, then stored by id.
  const up = await api('PATCH', `/settings/job-types/${legacy}`, { token: await OP(), body: { requiredDocuments: ['P6 REF WORK PERMIT', T.T5.id] } });
  assertOk(up, 'update by names');
  const refs = await refsOf('JOB_TYPE', legacy);
  violation('NAMES_STORED_BY_ID', refs.map((x) => x.documentTypeId).join() === [T.T2.id, T.T5.id].join(), `refs: ${JSON.stringify(refs)}`);
  const hist = await one(`SELECT "requiredDocuments" FROM job_types WHERE id = $1`, [legacy]);
  violation('NAME_LIST_IN_STEP', JSON.stringify(hist.requiredDocuments) === JSON.stringify([T.T2.name, T.T5.name]), `name list: ${JSON.stringify(hist.requiredDocuments)}`);
  const after = await requirements(cand);
  violation('REFS_WIN', !byType(after, T.T1.id) && !!byType(after, T.T2.id) && !!byType(after, T.T5.id), 'the old name list still drives the requirement');
});

secTest('P6-DTREF-REFUSE-01', { area: 'documents', sec: ['P6-DOCUMENT-TYPE-SCHEMA'], title: 'ambiguous, deleted, unknown and invalid references are refused with a stable code and nothing is written' }, async () => {
  const jt = await createJobType('REFUSE', { requiredDocumentTypeIds: [T.T1.id] });
  assertOk(jt, 'create');
  const jtId = payloadOf(jt).id;
  const before = JSON.stringify(await refsOf('JOB_TYPE', jtId));
  const beforeRow = JSON.stringify(await one(`SELECT "requiredDocuments", "updatedAt" FROM job_types WHERE id = $1`, [jtId]));
  const cases = [
    ['ambiguous name', { requiredDocuments: ['P6 REF TWIN CERTIFICATE'] }, 'DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS'],
    ['deleted name', { requiredDocuments: ['P6 Ref Withdrawn Licence'] }, 'DOCUMENT_TYPE.REQUIREMENT_NAME_DELETED'],
    ['unknown name', { requiredDocuments: ['P6 Ref Nonexistent Paper'] }, 'DOCUMENT_TYPE.REQUIREMENT_NAME_UNRESOLVED'],
    ['unknown id', { requiredDocumentTypeIds: [T.T1.id, 'p6-no-such-type'] }, 'DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID'],
    ['deleted id', { requiredDocumentTypeIds: [T.TDEL.id] }, 'DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID'],
  ];
  for (const [what, body, code] of cases) {
    const r = await api('PATCH', `/settings/job-types/${jtId}`, { token: await OP(), body });
    violation('REFUSED_WITH_CODE', r.status === 400 && codeOf(r) === code, `${what}: HTTP ${r.status} ${codeOf(r)}`);
    if (code.includes('NAME_')) violation('PARAM_NAME', typeof r.body?.params?.name === 'string', `${what}: no name parameter for localization`);
  }
  const tooMany = await api('PATCH', `/settings/job-types/${jtId}`, { token: await OP(), body: { requiredDocumentTypeIds: Array.from({ length: 51 }, (_, i) => `p6-many-${i}`) } });
  violation('TOO_MANY_REFUSED', tooMany.status === 400, `51 references: HTTP ${tooMany.status}`);
  const malformed = await api('PATCH', `/settings/job-types/${jtId}`, { token: await OP(), body: { requiredDocumentTypeIds: [42] } });
  violation('MALFORMED_REFUSED', malformed.status === 400, `non-string id: HTTP ${malformed.status}`);
  violation('NOTHING_WRITTEN', JSON.stringify(await refsOf('JOB_TYPE', jtId)) === before
    && JSON.stringify(await one(`SELECT "requiredDocuments", "updatedAt" FROM job_types WHERE id = $1`, [jtId])) === beforeRow, 'a refused request changed the configuration');
  // Job ads (tenant configuration) refuse the same way.
  const ad = await api('POST', '/job-ads', { token: await HR(), body: { title: 'P6 Ref Ad Refused', category: 'Synthetic', description: 'synthetic', city: 'Testville', country: 'Testland', requiredDocuments: ['P6 REF TWIN CERTIFICATE'] } });
  violation('AD_REFUSED', ad.status === 400 && codeOf(ad) === 'DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS', `job ad: HTTP ${ad.status} ${codeOf(ad)}`);
  const adRow = await one(`SELECT count(*)::int n FROM job_ads WHERE title = 'P6 Ref Ad Refused'`);
  violation('AD_NOT_CREATED', adRow.n === 0, 'a refused job ad was created');
});

secTest('P6-DTREF-DEDUP-01', { area: 'documents', sec: ['P6-DOCUMENT-TYPE-SCHEMA', 'BD-20'], title: 'a type required by stage, job type and job ad is listed once with every source; duplicate ids in a request are folded' }, async () => {
  const jt = await createJobType('DEDUP', { requiredDocumentTypeIds: [T.T1.id, T.T1.id, T.T2.id] });
  assertOk(jt, 'create');
  const jtId = payloadOf(jt).id;
  violation('DUPLICATE_IDS_FOLDED', (await refsOf('JOB_TYPE', jtId)).map((x) => x.documentTypeId).join() === [T.T1.id, T.T2.id].join(), 'a duplicate id produced two references');
  const ad = await api('POST', '/job-ads', { token: await HR(), body: { title: 'P6 Ref Ad Dedup', category: 'Synthetic', description: 'synthetic', city: 'Testville', country: 'Testland', requiredDocumentTypeIds: [T.T1.id, T.T5.id] } });
  assertOk(ad, 'create job ad by id');
  const adId = payloadOf(ad).id;
  const got = await api('GET', `/job-ads/${adId}`, { token: await HR() });
  assertOk(got, 'get job ad');
  violation('AD_VIEW_IDS', JSON.stringify(payloadOf(got).requiredDocumentTypeIds) === JSON.stringify([T.T1.id, T.T5.id])
    && JSON.stringify(payloadOf(got).requiredDocuments) === JSON.stringify([T.T1.name, T.T5.name]), `ad view: ${JSON.stringify(payloadOf(got).requiredDocumentTypeIds)}`);
  const cand = await candidate('P6R_DEDUP', { jobTypeId: jtId, jobAdId: adId }, T.WF);
  const r = await requirements(cand);
  assertOk(r, 'requirements');
  const reqs = payloadOf(r).requirements;
  const t1 = reqs.filter((x) => x.documentTypeId === T.T1.id);
  violation('LISTED_ONCE', t1.length === 1, `passport listed ${t1.length} times`);
  violation('PROVENANCE_KEPT', t1[0]?.sources?.map((s) => s.kind).sort().join() === 'JOB_AD,JOB_TYPE,STAGE', `sources: ${JSON.stringify(t1[0]?.sources)}`);
  assert.equal(payloadOf(r).total, 3);
});

secTest('P6-DTREF-FAILCLOSED-01', { area: 'workflow', sec: ['P6-DOCUMENT-TYPE-SCHEMA', 'BD-31'], title: 'a referenced type deleted later and an unresolved reconciled entry fail closed: missing, and the stage transition is refused' }, async () => {
  const ad = await api('POST', '/job-ads', { token: await HR(), body: { title: 'P6 Ref Ad Failclosed', category: 'Synthetic', description: 'synthetic', city: 'Testville', country: 'Testland', requiredDocumentTypeIds: [T.T5.id] } });
  assertOk(ad, 'create job ad');
  const adId = payloadOf(ad).id;
  const cand = await candidate('P6R_FAILC', { jobAdId: adId }, T.WF);
  await document('P6R_FAILC_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.T1.id, status: 'VERIFIED' });
  await document('P6R_FAILC_D5', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.T5.id, status: 'VERIFIED' });
  let r = await requirements(cand);
  need(payloadOf(r)?.complete === true, `precondition: requirements complete (${JSON.stringify(payloadOf(r)?.requirements)})`);
  // The referenced type is soft-deleted afterwards.
  const typeId = p2id('P6R_T5_LATE');
  await q(`INSERT INTO document_types (id, name, code, category, "updatedAt") VALUES ($1, 'P6 Ref Late Deleted', 'LATE', 'IDENTITY', now()) ON CONFLICT (id) DO NOTHING`, [typeId]);
  assertOk(await api('PATCH', `/job-ads/${adId}`, { token: await HR(), body: { requiredDocumentTypeIds: [T.T5.id, typeId] } }), 'add the second type');
  await document('P6R_FAILC_DL', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId, status: 'VERIFIED' });
  need(payloadOf(await requirements(cand))?.complete === true, 'precondition: complete with the second type');
  await q(`UPDATE document_types SET "deletedAt" = now() WHERE id = $1`, [typeId]);
  r = await requirements(cand);
  const late = payloadOf(r).requirements.find((x) => x.sources.some((s) => s.kind === 'JOB_AD') && x.state === 'MISSING');
  violation('DELETED_TYPE_FAILS_CLOSED', payloadOf(r).complete === false && !!late, `after deletion: ${JSON.stringify(payloadOf(r).requirements)}`);
  const asg = await one(`SELECT id FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [cand]);
  const p1 = await one(`SELECT id FROM candidate_stage_progress WHERE "assignmentId" = $1 AND status IN ('ACTIVE','IN_PROGRESS')`, [asg.id]);
  const done = await api('POST', `/workflows/progress/${p1.id}/complete`, { token: await HR() });
  // Phase 5 (REV-063): an invalid configuration (here: a deleted referenced
  // type) refuses with the configuration code, never passes.
  violation('TRANSITION_REFUSED', done.status === 409 && codeOf(done) === 'WORKFLOW.REQUIRED_DOCUMENTS_CONFIG_INVALID', `transition: HTTP ${done.status} ${codeOf(done)}`);
  // An unresolved reconciled entry (no type) also blocks.
  await q(`INSERT INTO document_requirement_refs (id, "sourceKind", "sourceId", "jobAdId", resolution, "unresolvedKey", "legacyValue", origin, position)
           VALUES ($1, 'JOB_AD', $2, $2, 'UNRESOLVED', 'p6 ref unknown paper', 'P6 Ref Unknown Paper', 'RECONCILIATION', 9)`, [p2id('P6R_FAILC_UNRES'), adId]);
  await q(`UPDATE document_types SET "deletedAt" = NULL WHERE id = $1`, [typeId]);
  r = await requirements(cand);
  const unres = payloadOf(r).requirements.find((x) => x.documentTypeId === null);
  violation('UNRESOLVED_FAILS_CLOSED', payloadOf(r).complete === false && unres?.state === 'MISSING', `unresolved: ${JSON.stringify(unres)}`);
  const again = await api('POST', `/workflows/progress/${p1.id}/complete`, { token: await HR() });
  violation('TRANSITION_STILL_REFUSED', again.status === 409 && /^WORKFLOW\.REQUIRED_DOCUMENTS_(MISSING|CONFIG_INVALID)$/.test(codeOf(again) ?? ''), `transition with an unresolved entry: HTTP ${again.status} ${codeOf(again)}`);
});

secTest('P6-DTREF-STAGE-TEMPLATE-01', { area: 'workflow', sec: ['P6-DOCUMENT-TYPE-SCHEMA', 'BD-48'], title: 'stage templates store requirements by id (operator); the response shows current names' }, async () => {
  const st = await api('POST', '/settings/workflow-stages', { token: await OP(), body: { name: 'P6 Ref Stage Template', requirementDocumentTypeIds: [T.T2.id] } });
  assertOk(st, 'create stage template');
  const stId = payloadOf(st).id;
  violation('TEMPLATE_BY_ID', (await refsOf('STAGE_TEMPLATE', stId)).map((x) => x.documentTypeId).join() === T.T2.id, 'stage template not stored by id');
  const up = await api('PATCH', `/settings/workflow-stages/${stId}`, { token: await OP(), body: { requirementsDocuments: ['P6 REF TWIN CERTIFICATE'] } });
  violation('TEMPLATE_AMBIGUOUS_REFUSED', up.status === 400 && codeOf(up) === 'DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS', `HTTP ${up.status} ${codeOf(up)}`);
  const list = await api('GET', '/settings/workflow-stages', { token: await OP() });
  const row = (payloadOf(list) ?? []).find?.((x) => x.id === stId);
  violation('TEMPLATE_VIEW', row && JSON.stringify(row.requirementsDocuments) === JSON.stringify([T.T2.name]), `view: ${JSON.stringify(row?.requirementsDocuments)}`);
});

secTest('P6-DTREF-BD48-01', { area: 'settings', sec: ['BD-48', 'P6-DOCUMENT-TYPE-SCHEMA'], title: 'only an authorized PlatformAdmin configures job types and stage templates; job ads stay tenant-scoped' }, async () => {
  const jt = await createJobType('BD48', { requiredDocumentTypeIds: [T.T1.id] });
  assertOk(jt, 'create');
  const jtId = payloadOf(jt).id;
  for (const who of ['U_A_SYSADMIN', 'U_A_HR', 'U_PA_SUPPORT']) {
    const tok = await tokenFor(who);
    const a = await api('PATCH', `/settings/job-types/${jtId}`, { token: tok, body: { requiredDocumentTypeIds: [T.T2.id] } });
    const b = await api('POST', '/settings/workflow-stages', { token: tok, body: { name: `P6 Ref Denied ${who}`, requirementDocumentTypeIds: [T.T2.id] } });
    violation('GLOBAL_CONFIG_DENIED', a.status === 403 && b.status === 403, `${who}: job type HTTP ${a.status}, stage template HTTP ${b.status}`);
  }
  violation('UNCHANGED', (await refsOf('JOB_TYPE', jtId)).map((x) => x.documentTypeId).join() === T.T1.id, 'a denied request changed the references');
  const adA = await api('POST', '/job-ads', { token: await HR(), body: { title: 'P6 Ref Ad Tenant A', category: 'Synthetic', description: 'synthetic', city: 'Testville', country: 'Testland', requiredDocumentTypeIds: [T.T1.id] } });
  assertOk(adA, 'tenant A ad');
  const adId = payloadOf(adA).id;
  const foreign = await api('PATCH', `/job-ads/${adId}`, { token: await tokenFor('U_B_HR'), body: { requiredDocumentTypeIds: [T.T2.id] } });
  violation('FOREIGN_TENANT_DENIED', [403, 404].includes(foreign.status), `tenant B edited a tenant-A ad: HTTP ${foreign.status}`);
  violation('AD_UNCHANGED', (await refsOf('JOB_AD', adId)).map((x) => x.documentTypeId).join() === T.T1.id, 'a foreign request changed the ad references');
});

// ── Reconciliation procedure ────────────────────────────────────────────────
function reconcile(args) {
  const url = dbUrl(readEnvFile(), APPROVED_DATABASES.main);
  const dir = join(WORK_DIR, 'p6-reconcile'); mkdirSync(dir, { recursive: true });
  const out = join(dir, `report-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
  try {
    execFileSync(process.execPath, [join(BACKEND_DIR, 'scripts/saas/document-type-refs/reconcile.mjs'), `--db=${url}`, `--allow-db=${APPROVED_DATABASES.main}`, `--out=${out}`, ...args],
      { cwd: BACKEND_DIR, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    return { code: 0, report: JSON.parse(readFileSync(out, 'utf8')) };
  } catch (e) {
    return { code: e.status ?? 1, err: String(e.stderr ?? '') };
  }
}
const histHash = () => one(`SELECT md5(string_agg(x, '|' ORDER BY x)) h FROM (
  SELECT id || coalesce("requiredDocuments"::text, '') x FROM job_types UNION ALL
  SELECT id || coalesce("requiredDocuments", '') FROM job_ads UNION ALL
  SELECT id || coalesce("requirementsDocuments"::text, '') FROM stage_templates) s`).then((r) => r.h);

secTest('P6-DTREF-RECONCILE-01', { area: 'documents', sec: ['P6-DOCUMENT-TYPE-SCHEMA'], title: 'reconciliation: read-only report, idempotent local apply, every historical value kept, ambiguous/deleted/unknown/malformed never guessed' }, async () => {
  const jt = await jobType('P6R_REC_JT', ['p6 ref passport', 'P6 Ref Withdrawn Licence', 'P6 Ref Twin Certificate', 'P6 Ref Unknown Paper', 'P6 REF PASSPORT']);
  const ad = await jobAd('P6R_REC_AD', 'A', ['P6 Ref Work Permit']);
  const adBad = p2id('P6R_REC_ADBAD');
  await q(`INSERT INTO job_ads (id, title, slug, category, description, city, country, "requiredDocuments", "tenantId", "updatedAt")
           VALUES ($1, 'P6 Ref Malformed Ad', 'p6-ref-malformed-ad', 'Synthetic', 'synthetic', 'Testville', 'Testland', 'not a list', $2, now()) ON CONFLICT (id) DO NOTHING`, [adBad, ids.T_A]);
  // A person of tenant B linked to tenant A's ad → reported tenant conflict.
  await applicant('P6R_REC_FOREIGN', { tenant: 'B', agency: 'AG_B1', tier: 'CANDIDATE', firstName: 'Ola', lastName: 'Konflikt', extra: { jobAdId: ad } });
  const only = `--only=JOB_TYPE:${jt},JOB_AD:${ad},JOB_AD:${adBad}`;
  const h0 = await histHash();
  const rep = reconcile(['--report', only]);
  need(rep.code === 0, `report failed: ${rep.err?.slice(0, 300)}`);
  const codes = (rep.report.findings ?? []).map((f) => f.code).sort();
  violation('REPORT_CLASSIFIES', rep.report.summary.RESOLVED === 2 && rep.report.summary.TYPE_DELETED === 1 && rep.report.summary.AMBIGUOUS === 1
    && rep.report.summary.UNRESOLVED === 1 && rep.report.summary.MALFORMED === 1 && rep.report.summary.DUPLICATE === 1, `summary: ${JSON.stringify(rep.report.summary)}`);
  violation('REPORT_TENANT_CONFLICT', codes.includes('PERSON_TENANT_CONFLICT'), `findings: ${codes.join()}`);
  violation('REPORT_READ_ONLY', (await refsOf('JOB_TYPE', jt)).length === 0 && (await histHash()) === h0, 'the report wrote data');
  // Apply is refused without --local-only.
  const refused = reconcile(['--apply', only]);
  violation('APPLY_NEEDS_LOCAL_ONLY', refused.code !== 0 && /LOCAL_ONLY_FLAG_MISSING/.test(refused.err), `apply without --local-only: exit ${refused.code}`);
  const a1 = reconcile(['--apply', '--local-only', only]);
  need(a1.code === 0, `apply failed: ${a1.err?.slice(0, 300)}`);
  const refs = await refsOf('JOB_TYPE', jt);
  violation('APPLY_ROWS', refs.length === 4 && refs.every((r) => r.origin === 'RECONCILIATION' && r.legacyValue)
    && refs.map((r) => r.resolution).join() === 'RESOLVED,TYPE_DELETED,AMBIGUOUS,UNRESOLVED'
    && refs[0].documentTypeId === T.T1.id && refs[1].documentTypeId === T.TDEL.id && refs[2].documentTypeId === null, `refs: ${JSON.stringify(refs)}`);
  const bad = await refsOf('JOB_AD', adBad);
  violation('MALFORMED_KEPT', bad.length === 1 && bad[0].resolution === 'MALFORMED' && bad[0].legacyValue === 'not a list', `malformed: ${JSON.stringify(bad)}`);
  violation('HISTORY_UNCHANGED', (await histHash()) === h0 && a1.report.historicalValuesUnchanged === true, 'a historical name list changed');
  const a2 = reconcile(['--apply', '--local-only', only]);
  violation('IDEMPOTENT', a2.code === 0 && a2.report.inserted === 0 && a2.report.summary.skippedAlreadyReferenced === 3
    && (await refsOf('JOB_TYPE', jt)).length === 4, `second apply: ${JSON.stringify(a2.report?.summary)} inserted=${a2.report?.inserted}`);
  // The reconciled job type now resolves from its references: the ambiguous,
  // deleted and unknown entries fail closed; the valid one is required by id.
  const cand = await candidate('P6R_REC_CAND', { jobTypeId: jt });
  const r = await requirements(cand);
  assertOk(r, 'requirements');
  violation('RECONCILED_RESOLVES', !!byType(r, T.T1.id) && payloadOf(r).requirements.filter((x) => x.state === 'MISSING').length === 4 && payloadOf(r).complete === false,
    `after reconciliation: ${JSON.stringify(payloadOf(r).requirements.map((x) => [x.documentTypeId, x.reason]))}`);
});
