import { useTranslation } from 'react-i18next';
import { PILOT_MODE } from '../pilot';

/** "Pilot copy — fictional data", shown on every page of a pilot build only. */
export function PilotBadge() {
  const { t } = useTranslation('common');
  if (!PILOT_MODE) return null;
  return (
    <div
      data-testid="pilot-badge"
      role="status"
      className="pointer-events-none fixed bottom-2 left-1/2 z-[1000] -translate-x-1/2 rounded-full bg-amber-500 px-3 py-1 text-xs font-semibold text-white shadow"
    >
      {t('pilot.badge')}
    </div>
  );
}
