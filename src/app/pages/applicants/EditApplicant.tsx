import { saveApplicantWithAgency, agencyFieldRules } from './save-applicant';
import { aoLab } from '../../components/ao/ScreenTools';
import { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { applicantsApi, settingsApi, agenciesApi, documentsApi, getCurrentUser } from '../../services/api';
import { apiError, fieldErrors as resolveFieldErrors, isValidationError } from '../../../i18n/apiError';
import { validationFocus, loadErrorKind } from '../../components/applicants/field-steps';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { ArrowLeft, ChevronRight, ChevronLeft, Save, ShieldOff } from 'lucide-react';
import { SuperUserTenantField, isSuperUser } from '../../components/ui/super-user-tenant-field';
import { toast } from 'sonner';
import { usePermissions } from '../../hooks/usePermissions';

import { ApplicantFormSteps, EMPTY_FORM, getVisibleTabs, StepIndicator, FormSettings, DEFAULT_FORM_SETTINGS, ApplicantFormData } from '../../components/applicants/ApplicantFormSteps';
import { joinPhone } from '../../data/phoneCodes';
import { getProtectedImageUrl, invalidateProtectedImage } from '../../services/protectedImages';

export function EditApplicant() {
  const { t } = useTranslation('pages');
  const { t: tc } = useTranslation('common');
  const navigate = useNavigate();
  const { id } = useParams();
  const { canEdit } = usePermissions();
  const [currentStep, setCurrentStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [formData, setFormData] = useState<ApplicantFormData>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [jobTypes, setJobTypes] = useState<any[]>([]);
  const [jobTypesLoaded, setJobTypesLoaded] = useState(false);
  const [settings, setSettings] = useState<FormSettings>(DEFAULT_FORM_SETTINGS);
  const [uploadedFiles, setUploadedFiles] = useState<any[]>([]);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [existingPhotoUrl, setExistingPhotoUrl] = useState<string | undefined>();
  const [agencies, setAgencies] = useState<any[]>([]);
  const [agencyId, setAgencyId] = useState<string>('');
  // The agency the record carried when it was loaded. It stays selectable
  // even when it falls outside the strict SUPER filter below (e.g. a legacy
  // agency without a company, BD-45), so opening and saving the form never
  // silently drops an existing assignment — it never offers a NEW one.
  const [loadedAgencyId, setLoadedAgencyId] = useState<string>('');
  const [tenantId, setTenantId] = useState<string>('');
  const agencyRules = agencyFieldRules(aoLab(), getCurrentUser()?.agencyIsSystem === true, loadedAgencyId);
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<'notFound' | 'failed' | null>(null);

  const visibleTabs = useMemo(() => getVisibleTabs(formData), [formData.hasDrivingLicense]);

  // UI report, partial item 2: a server validation error moves the form to
  // the step holding the field and names it, instead of a bare "Validation
  // failed" on the current step.
  const focusValidation = (errs: Record<string, string>) => {
    setFieldErrs(errs);
    const focus = validationFocus(errs, visibleTabs);
    if (focus.step !== null) { setCurrentStep(focus.step); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    return focus;
  };

  useEffect(() => {
    Promise.all([
      settingsApi.getJobTypes().then(setJobTypes).catch(() => {}).finally(() => setJobTypesLoaded(true)),
      settingsApi.getAll().then((res: any) => {
        const arr: any[] = Array.isArray(res.form) ? res.form : [];
        if (arr.length > 0) {
          const formSettings = arr.reduce((acc: any, item: any) => {
            const key = String(item.key).replace(/^form\./, '');
            try { acc[key] = JSON.parse(item.value); } catch { acc[key] = item.value; }
            return acc;
          }, {});
          setSettings((prev: any) => ({ ...prev, ...formSettings }));
        }
      }).catch(() => {}),
      agenciesApi.list({ limit: 100 }).then((res: any) => setAgencies(res?.data ?? [])).catch(() => {}),
    ]);
  }, []);

  useEffect(() => {
    if (!id) return;
    applicantsApi.get(id).then((applicant) => {
      const appData = applicant.applicationData || EMPTY_FORM;
      setFormData(appData);
      setAgencyId(applicant.agencyId || '');
      setLoadedAgencyId(applicant.agencyId || '');
      setTenantId(applicant.tenantId || '');
      // Phase 1.2 (BD-46): the photo is private — fetched with the session.
      if ((applicant as any).hasPhoto ?? applicant.photoUrl) {
        getProtectedImageUrl({ kind: 'applicant', id }).then((u) => { if (u) setExistingPhotoUrl(u); });
      }
    }).catch((err) => {
      setLoadError(loadErrorKind(err));
      toast.error(t('applicants.toast.loadFailed'));
    }).finally(() => setLoading(false));
  }, [id]);

  const handleUpdate = (updater: (prev: ApplicantFormData) => ApplicantFormData) => {
    setFormData(updater);
  };

  const handleNext = () => {
    if (currentStep < visibleTabs.length) {
      setCurrentStep(s => s + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep(s => s - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const buildPayload = () => ({
    firstName: formData.firstName,
    middleName: formData.middleName,
    lastName: formData.lastName,
    email: formData.email,
    phone: joinPhone(formData.phoneCode, formData.phone),
    citizenship: formData.citizenship,
    gender: formData.gender,
    dateOfBirth: formData.dateOfBirth,
    countryOfBirth: formData.countryOfBirth,
    cityOfBirth: formData.cityOfBirth,
    hasDrivingLicense: formData.hasDrivingLicense === 'yes',
    preferredStartDate: formData.preferredStartDate || undefined,
    availability: formData.availability || 'Immediate',
    willingToRelocate: formData.willingToRelocate,
    jobTypeId: formData.jobTypeId || undefined,
    agencyId: agencyId && agencyId !== 'none' ? agencyId : null,
    applicationData: formData,
    // SUPER USER only — backend ignores/strips for everyone else.
    ...(isSuperUser() ? { tenantId } : {}),
  });

  const uploadPhotoIfNeeded = async () => {
    if (!photoFile || !id) return;
    try {
      await applicantsApi.uploadPhoto(id, photoFile);
      invalidateProtectedImage({ kind: 'applicant', id });
      const fresh = await getProtectedImageUrl({ kind: 'applicant', id });
      if (fresh) setExistingPhotoUrl(fresh);
      setPhotoFile(null);
    } catch (photoErr: any) {
      toast.error(t('applicants.toast.savedButPhotoFailed', { error: photoErr?.message ?? tc('toast.errorGeneric') }));
      throw photoErr;
    }
  };

  /**
   * Persist any newly attached documents from the Documents step. Each
   * item in `uploadedFiles` with a non-null `file` is treated as a new
   * upload; the user-picked Document Type name is resolved against the
   * settings catalogue and POSTed to /documents/upload. Existing
   * persisted entries (no `file` set) are left alone. Items without a
   * matching documentType (blank picker, unknown name) are skipped
   * with a toast warning so the rest of the save still completes.
   */
  const uploadAttachedDocumentsIfNeeded = async () => {
    if (!id) return;
    const pending = uploadedFiles.filter((f: any) => f && f.file);
    if (pending.length === 0) return;
    let docTypes: any[] = [];
    try { docTypes = await settingsApi.getDocumentTypes(); } catch { docTypes = []; }
    const skipped: string[] = [];
    let uploaded = 0;
    for (const item of pending) {
      const wantedName: string = (item.type || '').trim();
      const docType = docTypes.find((d: any) =>
        d.name?.toLowerCase() === wantedName.toLowerCase()
        || d.name?.toLowerCase().includes(wantedName.toLowerCase())
      );
      if (!docType?.id) { skipped.push(item.file.name); continue; }
      const fd = new FormData();
      fd.append('file', item.file);
      fd.append('name', wantedName || item.file.name);
      fd.append('documentTypeId', docType.id);
      fd.append('entityType', 'APPLICANT');
      fd.append('entityId', id);
      try {
        await documentsApi.upload(fd);
        uploaded++;
      } catch (err: any) {
        skipped.push(item.file.name);
      }
    }
    // Clear the newly-uploaded `file` references so a subsequent save
    // doesn't re-upload them; preserve everything else (sectionKey,
    // type) so the Documents step still shows the row as filled.
    if (uploaded > 0) {
      setUploadedFiles((prev: any[]) =>
        prev.map((f) => (f.file ? { ...f, file: null, savedName: f.file.name } : f)),
      );
      toast.success(t('applicants.toast.documentsUploaded', { count: uploaded, defaultValue: `${uploaded} document(s) uploaded` }));
    }
    if (skipped.length) {
      toast.warning(t('applicants.toast.documentsSkipped', {
        defaultValue: `${skipped.length} document(s) skipped — pick a Document Type for each upload.`,
      }));
    }
  };

  const handleSave = async () => {
    if (!id) return;
    setSubmitting(true);
    try {
      await saveApplicantWithAgency(applicantsApi, id, buildPayload(), loadedAgencyId);
      setLoadedAgencyId(agencyId && agencyId !== 'none' ? agencyId : '');
      await uploadPhotoIfNeeded();
      await uploadAttachedDocumentsIfNeeded();
      toast.success(tc('toast.savedSuccessfully'));
    } catch (err: any) {
      if (!err?.message?.includes('photo upload failed')) {
        const focus = isValidationError(err) ? focusValidation(resolveFieldErrors(err)) : null;
        toast.error(focus?.message ?? apiError(err, tc('toast.saveFailed')));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (!id) return;
    setSubmitting(true);
    try {
      await saveApplicantWithAgency(applicantsApi, id, buildPayload(), loadedAgencyId);
      setLoadedAgencyId(agencyId && agencyId !== 'none' ? agencyId : '');
      await uploadPhotoIfNeeded();
      await uploadAttachedDocumentsIfNeeded();
      toast.success(tc('toast.savedSuccessfully'));
      navigate(`/dashboard/applicants/${id}`);
    } catch (err: any) {
      if (!err?.message?.includes('photo upload failed')) {
        const focus = isValidationError(err) ? focusValidation(resolveFieldErrors(err)) : null;
        toast.error(focus?.message ?? apiError(err, tc('toast.saveFailed')));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center h-64 text-muted-foreground">{tc('states.loading')}</div>;
  }

  // UI report, partial item 4: a record that did not load (converted,
  // archived, removed, or any other error) gets a message and a way back,
  // not an empty form whose Save would fail.
  if (loadError) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground" data-testid="edit-load-error">
        <ShieldOff className="w-12 h-12 opacity-30" />
        <p className="text-lg font-semibold">{t(`applicants.editPage.${loadError}Title`)}</p>
        <p className="text-sm text-center max-w-md">{t(`applicants.editPage.${loadError}Body`)}</p>
        <Button asChild variant="outline"><Link to="/dashboard/applicants"><ArrowLeft className="w-4 h-4 me-2" />{t('applicants.editPage.backToList')}</Link></Button>
      </div>
    );
  }

  if (!canEdit('applicants')) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground">
        <ShieldOff className="w-12 h-12 opacity-30" />
        <p className="text-lg font-semibold">{tc('permissions.accessDenied')}</p>
        <p className="text-sm">{tc('permissions.noPermission')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link to={`/dashboard/applicants/${id}`}>
            <ArrowLeft className="w-5 h-5" />
          </Link>
        </Button>
        <div>
          <h1 className="text-3xl font-semibold">{t('applicants.edit.title')}</h1>
          <p className="text-muted-foreground mt-1">{t('applicants.editPage.applicantSubtitle', { id })}</p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6 pb-6">
          <div className="max-w-sm">
            <div className="mb-4">
              <SuperUserTenantField
                value={tenantId}
                onChange={(v) => {
                  setTenantId(v);
                  // Drop an agency that doesn't belong to the new tenant.
                  const a = agencies.find((x) => x.id === agencyId);
                  if (v && a?.tenantId && a.tenantId !== v) setAgencyId('');
                }}
              />
            </div>
            <Label htmlFor="agencyId" className="mb-2 block">{t('applicants.addPage.agencyLabel')} <span className="text-muted-foreground font-normal">{t('applicants.addPage.agencyOptional')}</span></Label>
            <Select value={agencyId || 'none'} onValueChange={(v) => setAgencyId(v === 'none' ? '' : v)} disabled={agencyRules.locked}>
              <SelectTrigger id="agencyId">
                <SelectValue placeholder={t('applicants.addPage.selectAgencyPh')} />
              </SelectTrigger>
              <SelectContent>
                {agencyRules.offerNone && <SelectItem value="none">{t('applicants.addPage.noAgency')}</SelectItem>}
                {agencies
                  .filter((a) => (isSuperUser() ? (!!tenantId && a.tenantId === tenantId) : true) || (!!loadedAgencyId && a.id === loadedAgencyId))
                  .map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}{!a.tenantId ? ' — (no tenant)' : ''}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <StepIndicator currentStep={currentStep} visibleTabs={visibleTabs} onStepClick={(step) => { setCurrentStep(step); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-8">
          <ApplicantFormSteps
            jobTypesLoaded={jobTypesLoaded}
            currentStep={currentStep}
            visibleTabs={visibleTabs}
            formData={formData}
            onChange={handleUpdate}
            jobTypes={jobTypes}
            uploadedFiles={uploadedFiles}
            onFilesChange={setUploadedFiles}
            settings={settings}
            photoFile={photoFile}
            onPhotoChange={setPhotoFile}
            existingPhotoUrl={existingPhotoUrl}
            fieldErrors={fieldErrs}
          />

          <div className="flex justify-between pt-8 border-t mt-8">
            {currentStep > 1 && (
              <Button variant="outline" onClick={handleBack} className="gap-2">
                <ChevronLeft className="w-4 h-4" />
                Back
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={handleSave}
                disabled={submitting}
                className="gap-2"
              >
                <Save className="w-4 h-4" />
                {submitting ? 'Saving...' : 'Save'}
              </Button>
              {currentStep < visibleTabs.length ? (
                <Button onClick={handleNext} className="gap-2 bg-blue-600 hover:bg-blue-700">
                  Next
                  <ChevronRight className="w-4 h-4" />
                </Button>
              ) : (
                <Button onClick={handleSubmit} disabled={submitting} className="gap-2 bg-green-600 hover:bg-green-700">
                  <Save className="w-4 h-4" />
                  {submitting ? 'Saving...' : 'Save & Close'}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
