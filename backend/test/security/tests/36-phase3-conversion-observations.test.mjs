// Phase 3 Package E — REV-054: candidate → employee conversion observations.
//
// The authorization asks for the missing-nationality failure to be RECORDED
// and a validation / transaction design to be written — not fixed: whether
// nationality becomes mandatory at conversion (or which value an employee
// without one gets) is a product decision, and no data may be fabricated.
// This decision probe records the current behaviour as OBSERVED so the
// future fix has a baseline. The conversion request is sent with a raw
// fetch: the expected unhandled 5xx is the observation, not an
// infrastructure failure of the run (api() would classify it as INFRA).
// All data is synthetic (label P3V_*).
import { after } from 'node:test';
import { decisionProbe, need } from '../lib/harness.mjs';
import { baseUrl, tokenFor } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { applicant } from '../lib/phase2.mjs';

after(closeDb);

decisionProbe('P3-CONVERT-NATIONALITY', {
  area: 'applicants', decision: 'REV-054', sec: ['REV-054'],
  title: 'converting a candidate without a nationality (employees.nationality is NOT NULL; applicants.nationality is nullable)',
  alternatives: {
    'unhandled-500-no-employee': 'HTTP 500 from the database constraint; no employee is created and the candidate is unchanged (an employee number may be consumed)',
    'unhandled-500-partial': 'HTTP 500 and a partial result (employee row or candidate change left behind)',
    'validated-400': 'a structured 400 before any write (the designed outcome; needs the product decision)',
    'converted': 'the conversion succeeded without a nationality',
  },
}, async (ctx) => {
  const address = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' },
    emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 054' };
  const cand = await applicant('P3V_NONAT', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Bez', lastName: 'Narodnosti',
    extra: { nationality: null, applicationData: JSON.stringify(address) } });
  const before = await one(`SELECT tier, "deletedAt", "convertedToEmployeeId", email FROM applicants WHERE id = $1`, [cand]);
  need(before && before.tier === 'CANDIDATE' && !before.deletedAt, 'synthetic candidate not seeded');
  const seqBefore = await q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);

  const res = await fetch(new URL(`/api/v1/applicants/${cand}/convert`, baseUrl()), {
    method: 'POST',
    headers: { authorization: `Bearer ${await tokenFor('U_A_HR')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' }),
  });
  let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
  const after = await one(`SELECT tier, "deletedAt", "convertedToEmployeeId" FROM applicants WHERE id = $1`, [cand]);
  const emp = await one(`SELECT id FROM employees WHERE email = $1`, [before.email]);
  const seqAfter = await q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);
  const consumed = JSON.stringify(seqAfter) !== JSON.stringify(seqBefore);
  const unchanged = after.tier === before.tier && !after.deletedAt && !after.convertedToEmployeeId;
  ctx.note(`HTTP ${res.status} ${body?.code ?? ''}; employee created: ${!!emp}; candidate unchanged: ${unchanged}; employee number consumed: ${consumed}`);
  if (res.status >= 200 && res.status < 300) return 'converted';
  if (res.status === 400) return 'validated-400';
  if (res.status >= 500) return !emp && unchanged ? 'unhandled-500-no-employee' : 'unhandled-500-partial';
  return `other-${res.status}`;
});
