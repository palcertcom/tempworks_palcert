import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi, type AuthUser } from '../../services/api';
import { useTenantSyncVersion } from '../../contexts/TenantSyncContext';
import { apiError } from '../../../i18n/apiError';
import { Button } from '../../components/ui/button';
import { MembersTab } from './TenantDetails';

// Phase 3.17 — dedicated "Tenant Members" page for System Admins so a
// tenant manager can add/remove users from their own tenant without
// needing PlatformAdmin authority. The MembersTab component is shared
// with the PlatformAdmin tenant details page.
// @tenant-reviewed: phase317-multi-tenant-login
export function MyTenantMembers() {
  const version = useTenantSyncVersion();
  return <SessionMembers key={version} />;
}

function SessionMembers() {
  const { t } = useTranslation('pages');
  const [me, setMe] = useState<AuthUser | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  // Never guess a tenant from the primary agency or the first membership.
  useEffect(() => {
    let current = true;
    authApi.me()
      .then((fresh) => {
        if (!current) return;
        if (!fresh) throw new Error();
        setMe(fresh);
      })
      .catch((err) => { if (current) setError(apiError(err)); });
    return () => { current = false; };
  }, [attempt]);

  if (error) return (
    <div className="p-6 space-y-3">
      <p role="alert">{error}</p>
      <Button variant="outline" onClick={() => { setError(''); setAttempt(n => n + 1); }}>
        {t('errors:banner.retry')}
      </Button>
    </div>
  );
  const tenantId = me?.activeTenantId;
  const tenantName =
    me?.memberships?.find((m) => m.tenantId === tenantId)?.name ?? null;

  if (!me) return <div className="p-6 text-muted-foreground">{t('tenants.list.loading')}</div>;
  if (!tenantId) {
    return (
      <div className="p-6 space-y-2">
        <h1 className="text-2xl font-semibold">
          {t('tenants.myMembers.title', { defaultValue: 'Tenant Members' })}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t('tenants.myMembers.noTenant', {
            defaultValue: 'You are not associated with a tenant yet. Contact a platform administrator.',
          })}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">
          {t('tenants.myMembers.title', { defaultValue: 'Tenant Members' })}
        </h1>
        <p className="text-sm text-muted-foreground">
          {tenantName
            ? t('tenants.myMembers.subtitleNamed', { defaultValue: 'Manage who can sign in to {{tenant}}.', tenant: tenantName })
            : t('tenants.myMembers.subtitle', { defaultValue: 'Manage who can sign in to your tenant.' })}
        </p>
      </div>
      <MembersTab key={tenantId} tenantId={tenantId} canManage={
        me.role === 'System Admin' && !!me.permissions?.includes('tenants:manage-members') &&
        (me.platformAdmin?.level === 'SUPER' || !!me.memberships?.some(m => m.tenantId === tenantId && m.status === 'ACTIVE'))
      } />
    </div>
  );
}
