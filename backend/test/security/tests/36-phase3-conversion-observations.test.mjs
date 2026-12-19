// Phase 3 Package E recorded REV-054 (candidate → employee conversion without
// a nationality) as an OBSERVED decision probe. Phase 4 (REV-054, approved
// 2026-12-05): nationality is mandatory at conversion and is never invented.
// The probe P3-CONVERT-NATIONALITY is replaced by this behavioural test: a
// localized, controlled 400 BEFORE any write — no employee row, no employee
// number allocated, the candidate unchanged.
// All data is synthetic (label P3V_*).
import { after } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, assert, need, violation } from '../lib/harness.mjs';
import { api, tokenFor } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { applicant, codeOf } from '../lib/phase2.mjs';
import { BACKEND_DIR } from '../lib/paths.mjs';

after(closeDb);

secTest('P3-CONVERT-NATIONALITY-01', { area: 'applicants', sec: ['REV-054'], title: 'converting a candidate without a nationality: localized 400 before any write (no employee, no employee number, candidate unchanged)' }, async (ctx) => {
  const address = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' },
    emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 054' };
  const cand = await applicant('P3V_NONAT', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Bez', lastName: 'Narodnosti',
    extra: { nationality: null, dateOfBirth: new Date('1990-05-06T00:00:00Z'), applicationData: JSON.stringify(address) } });
  const before = await one(`SELECT tier, "deletedAt", "convertedToEmployeeId", "updatedAt", email, nationality FROM applicants WHERE id = $1`, [cand]);
  need(before && before.tier === 'CANDIDATE' && !before.deletedAt, 'synthetic candidate not seeded');
  const seqBefore = await q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);

  for (const nationality of [null, '   ']) {
    if (nationality !== null) await q(`UPDATE applicants SET nationality = $2 WHERE id = $1`, [cand, nationality]);
    const r = await api('POST', `/applicants/${cand}/convert`, { token: await tokenFor('U_A_HR'),
      body: { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } });
    const after = await one(`SELECT tier, "deletedAt", "convertedToEmployeeId", nationality FROM applicants WHERE id = $1`, [cand]);
    const emp = await one(`SELECT id FROM employees WHERE email = $1`, [before.email]);
    const seqAfter = await q(`SELECT prefix, year, month, current FROM identifier_sequences WHERE prefix = 'E' ORDER BY year, month`);
    ctx.note(`nationality ${nationality === null ? 'NULL' : 'blank'}: HTTP ${r.status} ${codeOf(r) ?? ''}`);
    violation('VALIDATED_400', r.status === 400 && codeOf(r) === 'APPLICANT.CONVERT_MISSING_NATIONALITY', `HTTP ${r.status} ${codeOf(r)}`);
    assert.deepEqual(r.body?.params?.missing, ['nationality'], 'the refusal names the missing field');
    violation('NO_EMPLOYEE', !emp, 'an employee row was created');
    violation('NO_NUMBER_CONSUMED', JSON.stringify(seqAfter) === JSON.stringify(seqBefore), 'an employee number was allocated');
    violation('CANDIDATE_UNCHANGED', after.tier === 'CANDIDATE' && !after.deletedAt && !after.convertedToEmployeeId, 'the candidate changed');
    violation('NOT_FABRICATED', after.nationality === nationality, 'a nationality was written to the candidate');
  }
  for (const lng of ['en', 'ar', 'de', 'sk', 'ru', 'tr']) {
    const errs = JSON.parse(readFileSync(join(BACKEND_DIR, '..', 'src', 'i18n', 'locales', lng, 'errors.json'), 'utf8'));
    assert.ok(errs.applicant?.CONVERT_MISSING_NATIONALITY, `${lng}: localized refusal message missing`);
  }
});
