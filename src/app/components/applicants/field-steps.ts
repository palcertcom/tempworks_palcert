// Which step of the applicant form holds a field (UI report, partial item 2).
// A server validation error names a field; the form moves to the first
// visible step that holds one, so the highlighted input is on screen instead
// of a bare "Validation failed" on the last step. Step 10 (documents) and
// 11 (review) hold no fields of their own.
//
// The lists mirror the `d.<field>` reads of each step component in
// ApplicantFormSteps.tsx; a test checks that every field a step reads is
// listed for that step.
export const STEP_FIELDS: Readonly<Record<number, readonly string[]>> = {
  1: [
    'abroadAddress', 'abroadCountry', 'abroadDateFrom', 'abroadDateTo', 'citizenship', 'cityOfBirth',
    'countryOfBirth', 'currentAddress', 'dateOfBirth', 'firstName', 'gender', 'homeAddress', 'jobTypeId',
    'lastName', 'livedAbroadRecently', 'middleName', 'otherCitizenships', 'sameAsHomeAddress',
  ],
  2: [
    'email', 'emailConfirm', 'emergencyEmail', 'emergencyFirstName', 'emergencyLastName', 'emergencyPhone',
    'emergencyPhoneCode', 'emergencyRelation', 'phone', 'phoneCode', 'phoneIsWhatsApp', 'whatsapp', 'whatsappCode',
  ],
  3: [
    'euCriminalRecordCountry', 'euCriminalRecordDate', 'euResidenceCity', 'euResidenceCountry',
    'euResidenceExpiryDate', 'euResidenceIssueDate', 'euResidenceNoExpiry', 'euResidenceNumber', 'euVisaCountry',
    'euVisaExpiryDate', 'euVisaNoExpiry', 'euVisaNumber', 'euVisaType', 'hasEuCriminalRecord', 'hasEuResidence',
    'hasEuVisa', 'hasHomeCriminalRecord', 'hasIdCard', 'hasWorkPermit', 'homeCriminalRecordCountry',
    'homeCriminalRecordDate', 'idCardCountry', 'idCardExpiryDate', 'idCardNoExpiry', 'idCardNumber',
    'passportCountry', 'passportExpiryDate', 'passportIssueDate', 'passportNoExpiry', 'passportNumber',
    'purposeOfIssue', 'workPermitCountry', 'workPermitExpiryDate', 'workPermitIssueDate', 'workPermitNoExpiry',
    'workPermitNumber', 'workPermitType',
  ],
  4: [
    'hasDrivingLicense', 'licenseCategories', 'licenseCountry', 'licenseExpiryDate', 'licenseFirstIssueDate',
    'licenseIssueDate', 'licenseNoExpiry', 'licenseNumber', 'qualifications',
  ],
  5: [
    'accidentDescription', 'domesticExpCountry', 'domesticExpKm', 'domesticExpYears', 'drivingExpType',
    'euExpCountries', 'euExpKm', 'euExpYears', 'gearboxType', 'mostUsedTrailer', 'selectedGpsSystems',
    'trafficAccidents', 'trailerTypes', 'transportTypes', 'truckBrands',
  ],
  6: ['education'],
  7: ['workHistory'],
  8: ['firstAidExpiry', 'firstAidNoExpiry', 'hasFirstAid', 'languages', 'skills', 'toolsDescription'],
  9: [
    'additionalNotes', 'availability', 'howDidYouHear', 'nightDriving', 'preferredStartDate',
    'salaryExpectation', 'weekendDriving', 'willingToRelocate',
  ],
};

/** The tab (1..11) holding a field, or null. `applicationData.x`, `x.0.y` and `x.<id>.y` resolve to `x`. */
export function stepForField(field: string): number | null {
  const root = field.replace(/^applicationData\./, '').split('.')[0];
  for (const [tab, fields] of Object.entries(STEP_FIELDS)) if (fields.includes(root)) return Number(tab);
  return null;
}

/**
 * The 1-based position, among the visible tabs, of the first visible tab that
 * holds one of the error fields; null when none does (the caller then stays
 * where it is). The form's `currentStep` counts visible tabs the same way.
 */
export function firstErrorStep(errors: Record<string, unknown>, visibleTabs: readonly number[]): number | null {
  const tabs = new Set(Object.keys(errors).map(stepForField).filter((t): t is number => t !== null));
  const index = visibleTabs.findIndex((t) => tabs.has(t));
  return index < 0 ? null : index + 1;
}

/**
 * The job category picker's placeholder key (UI report, partial item 3):
 * "loading" only while the list is being fetched, "none" once it came back
 * empty (or failed), otherwise the normal prompt. `loaded` left undefined
 * keeps the old behaviour for a caller that does not track loading.
 */
export function jobCategoryPlaceholderKey(count: number, loaded?: boolean): 'loadingCategories' | 'noCategories' | 'jobCategoryPh' {
  if (count > 0) return 'jobCategoryPh';
  return loaded === true ? 'noCategories' : 'loadingCategories';
}

/**
 * Where to send the user after a server validation error: the step of the
 * first visible tab that holds an error field, and that field's message for
 * the toast (the generic "Validation failed" names nothing).
 */
export function validationFocus(errors: Record<string, string>, visibleTabs: readonly number[]): { step: number | null; message: string | null } {
  const step = firstErrorStep(errors, visibleTabs);
  const tab = step === null ? null : visibleTabs[step - 1];
  const keys = Object.keys(errors);
  const key = keys.find((k) => tab !== null && stepForField(k) === tab) ?? keys[0];
  return { step, message: key ? errors[key] : null };
}

/**
 * Why an applicant or candidate edit page could not load its record (UI
 * report, partial item 4). "notFound": the record is not (or no longer)
 * reachable as an applicant, e.g. it was converted to an employee or
 * archived; "failed": any other error. The page shows a message with a way
 * back instead of an empty form with a Save button.
 */
export function loadErrorKind(err: unknown): 'notFound' | 'failed' {
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown } | null;
  const status = Number(e?.statusCode ?? e?.status);
  const code = typeof e?.code === 'string' ? e.code : '';
  return status === 404 || code.endsWith('NOT_FOUND') ? 'notFound' : 'failed';
}
