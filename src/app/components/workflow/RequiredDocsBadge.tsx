import { useTranslation } from 'react-i18next';
import { CheckCircle2, Clock, XCircle } from 'lucide-react';

/**
 * Phase 4 (BD-20): the mandatory-document state of one candidate at its stage,
 * as the canonical resolver reports it. Green = every requirement satisfied
 * (VERIFIED, owned, in tenant, not expired / archived / deleted); amber = the
 * rest are in review (PENDING); red = something is missing, rejected or
 * expired. Procurement never counts as satisfied.
 */
export interface RequiredDocsSummary {
  total: number;
  satisfied: number;
  inReview: number;
  missing: number;
  complete: boolean;
  pending?: Array<{ name: string; state: string; reason: string | null }>;
}

export function requiredDocsTone(s: RequiredDocsSummary | null | undefined): 'green' | 'amber' | 'red' | 'none' {
  if (!s || s.total === 0) return 'none';
  if (s.complete) return 'green';
  if (s.missing > 0) return 'red';
  return 'amber';
}

export function RequiredDocsBadge({ summary }: { summary: RequiredDocsSummary | null | undefined }) {
  const { t } = useTranslation('pages');
  const tone = requiredDocsTone(summary);
  if (tone === 'none') {
    return <span className="text-xs text-muted-foreground">{t('pipelines.requirements.none')}</span>;
  }
  const cls = tone === 'green'
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : tone === 'amber'
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-red-50 text-red-700 border-red-200';
  const Icon = tone === 'green' ? CheckCircle2 : tone === 'amber' ? Clock : XCircle;
  const pending = (summary?.pending ?? []).map((p) => `${p.name} — ${t(`pipelines.requirements.state.${p.state === 'MISSING' ? `MISSING_${p.reason ?? 'NONE'}` : p.state}`)}`);
  return (
    <span className="inline-flex flex-col items-start gap-1"><span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}
      title={pending.join('\n') || undefined}
      data-testid="required-docs-badge"
      data-tone={tone}
    >
      <Icon className="w-3.5 h-3.5" />
      {t('pipelines.requirements.countSatisfied', { satisfied: summary!.satisfied, total: summary!.total })}
    </span>
      {pending.map((label, index) => <span key={index} className="text-xs text-muted-foreground">{label}</span>)}
    </span>
  );
}
