import { useSyncExternalStore, lazy, Suspense } from 'react';
import { currentSessionContext, onSessionTokensChanged, getCurrentUser } from '../../services/api';
const Panel = lazy(() => import('./ActionPanel'));
const subscribe = (fn: () => void) => {
  const off = onSessionTokensChanged(fn);
  window.addEventListener('storage', fn);
  return () => {
    off();
    window.removeEventListener('storage', fn);
  };
};
const session = () => JSON.stringify(currentSessionContext());
export type Scope =
  | 'settings'
  | 'agency'
  | 'employee'
  | 'applicant'
  | 'document'
  | 'note'
  | 'finance'
  | 'inbox'
  | 'type'
  | 'appointments';
export type Props = { scope: Scope; id?: string };
export function aoLab() {
  return import.meta.env.VITE_AO_LAB === '1' && ['localhost', '127.0.0.1'].includes(location.hostname);
}
export function ScreenTools(props: Props) {
  const standalone = import.meta.env.VITE_PILOT_MODE === '1' && import.meta.env.VITE_PILOT_COMPANY_TOOLS === '1'
    && location.origin === 'http://127.0.0.1:5173';
  if (!aoLab() && !standalone)
    return null;
  return <Bound {...props} />;
}
function Bound({ scope, id }: Props) {
  const key = useSyncExternalStore(subscribe, session);
  const current = currentSessionContext(),
    user = getCurrentUser();
  if (!current?.tenantId || current.userId !== user?.id) return null;
  if (!id && !['settings', 'inbox', 'finance', 'appointments'].includes(scope)) return null;
  const admin = user.role === 'System Admin',
    agency = ['Agency Manager', 'Agency User'].includes(user.role);
  if (['settings', 'type', 'agency', 'appointments'].includes(scope) && !admin) return null;
  if (agency && scope !== 'applicant') return null;
  if (scope === 'finance' && !admin && !user.permissions?.includes('finance:bulk-create')) return null;
  if (['document', 'employee'].includes(scope) && !admin && user.role !== 'HR Manager') return null;
  return (
    <Suspense fallback={null}>
      <Panel key={key + scope + id} scope={scope} id={id} agency={agency} admin={admin} />
    </Suspense>
  );
}
