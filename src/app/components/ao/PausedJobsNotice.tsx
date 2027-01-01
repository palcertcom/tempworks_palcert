import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { aoLab } from './ScreenTools';
import type { PausedJob } from './paused-jobs';

// Shown only in AO-1, where these background jobs do not run.
export function PausedJobsNotice({ jobs, hint }: { jobs: readonly PausedJob[]; hint?: 'manualBackup' | 'savedOnly' }) {
  const { t } = useTranslation('ui');
  if (!aoLab()) return null;
  return (
    <div role="note" data-testid="paused-jobs" className="mt-2 flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
      <Info className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-1">
        <p className="font-medium">{t('pausedJobs.title')}</p>
        <ul className="list-disc ps-4">
          {jobs.map((j) => <li key={j}>{t(`pausedJobs.job.${j}`)}</li>)}
        </ul>
        {hint && <p>{t(`pausedJobs.hint.${hint}`)}</p>}
      </div>
    </div>
  );
}
