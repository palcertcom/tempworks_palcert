import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import { documentRequirementsApi, PROCUREMENT_STATUSES, type DocumentRequirement, type ProcurementStatus } from '../../services/api';
import { apiError } from '../../../i18n/apiError';

/**
 * Phase 4 (BD-20 / TW-005): each mandatory document of a person with its
 * state (green verified, amber in review, red missing / rejected / expired),
 * where the requirement comes from (stage, job type, job ad) and — for
 * information only — its procurement state. Changing the procurement state
 * never verifies anything; the server enforces the document permissions.
 */
export function RequirementsList({ ownerType, ownerId, requirements, onChanged }: {
  ownerType: 'APPLICANT' | 'EMPLOYEE';
  ownerId: string;
  requirements: DocumentRequirement[];
  onChanged?: () => void;
}) {
  const { t } = useTranslation('pages');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  if (!requirements?.length) return <p className="text-xs text-muted-foreground">{t('pipelines.requirements.none')}</p>;

  const setProcurement = async (r: DocumentRequirement, status: ProcurementStatus) => {
    if (!r.documentTypeId) return;
    setSaving(r.key);
    setError('');
    try {
      await documentRequirementsApi.setProcurement({ ownerType, ownerId, documentTypeId: r.documentTypeId, status });
      onChanged?.();
    } catch (err: any) {
      setError(apiError(err, t('pipelines.errors.procurementFailed')));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-1.5" data-testid="requirements-list">
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <ul className="space-y-1.5">
        {requirements.map((r) => {
          const tone = r.state === 'SATISFIED' ? 'green' : r.state === 'IN_REVIEW' ? 'amber' : 'red';
          const Icon = tone === 'green' ? CheckCircle2 : tone === 'amber' ? Clock : XCircle;
          const color = tone === 'green' ? 'text-emerald-600' : tone === 'amber' ? 'text-amber-600' : 'text-red-600';
          const stateKey = r.state === 'MISSING' ? `MISSING_${r.reason ?? 'NONE'}` : r.state;
          return (
            <li key={r.key} className="rounded-lg border border-border px-2.5 py-1.5" data-testid="requirement-row" data-state={r.state}>
              <div className="flex items-center gap-1.5 text-sm">
                <Icon className={`w-4 h-4 shrink-0 ${color}`} />
                <span className="font-medium text-foreground" dir="auto">{r.documentTypeName}</span>
                <span className={`ms-auto text-xs ${color}`}>{t(`pipelines.requirements.state.${stateKey}`)}</span>
              </div>
              <div className="mt-0.5 flex flex-wrap gap-1">
                {r.sources.map((s) => (
                  <span key={`${s.kind}:${s.id}`} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground" dir="auto">
                    {t(`pipelines.requirements.source.${s.kind}`, { label: s.label })}
                  </span>
                ))}
              </div>
              {r.documentTypeId && r.state !== 'SATISFIED' && (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground" title={t('pipelines.requirements.procurementHint')}>
                  {t('pipelines.requirements.procurement')}
                  <select
                    className="border border-border rounded px-1 py-0.5 bg-background text-foreground text-[11px]"
                    value={r.procurement?.status ?? ''}
                    disabled={saving === r.key}
                    onChange={(e) => e.target.value && setProcurement(r, e.target.value as ProcurementStatus)}
                    data-testid="procurement-select"
                  >
                    <option value="">{t('pipelines.requirements.procurementNone')}</option>
                    {PROCUREMENT_STATUSES.map((st) => (
                      <option key={st} value={st}>{t(`pipelines.requirements.procurementStatus.${st}`)}</option>
                    ))}
                  </select>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-[10px] text-muted-foreground">{t('pipelines.requirements.procurementHint')}</p>
    </div>
  );
}
