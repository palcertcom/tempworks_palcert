import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, Loader2, ShieldAlert, RotateCcw } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { ErrorBanner } from '../../components/ui/error-banner';
import { useAuthContext } from '../../contexts/AuthContext';
import { useTenantSyncVersion } from '../../contexts/TenantSyncContext';
import {
  getCurrentUser, platformFinancialReviewApi, tenantsApi,
  type FinancialReviewClass, type FinancialReviewResponse, type TenantRecord,
} from '../../services/api';
import { apiError } from '../../../i18n/apiError';
import { formatDate } from '../../../i18n/formatters';

/**
 * Phase 2B (PHASE2A-PD-1, doc 107 §5) — independent platform financial review.
 *
 * Read-only, platform-wide. Visible to platform OPERATOR / SUPER holding
 * finance:read (the API enforces the same; this page only hides itself).
 * The response lives in this component's state only (no shared cache): it is
 * dropped when the signed-in identity, its tenant, its platform level or its
 * finance permission changes, on a tenant switch, and on a 403 (revoked
 * authority). Amounts are shown as the exact decimal text the server returns,
 * with their currency; totals are per currency and never summed across
 * currencies. No edit, approve, reassign, delete, share, schedule or export.
 */
const PAGE_SIZE = 25;
type ClassFilter = 'ALL' | FinancialReviewClass;
const CLASSES: FinancialReviewClass[] = ['MATCHING', 'INFERRED', 'CONFLICT', 'UNRESOLVED'];

export function canSeePlatformFinancialReview(user: { platformAdmin?: { level?: string }; permissions?: string[] } | null | undefined): boolean {
  const level = user?.platformAdmin?.level ?? 'NONE';
  return (level === 'OPERATOR' || level === 'SUPER') && (user?.permissions ?? []).includes('finance:read');
}

const classBadge: Record<FinancialReviewClass, string> = {
  MATCHING: 'bg-green-600',
  INFERRED: 'bg-sky-600',
  CONFLICT: 'bg-red-600',
  UNRESOLVED: 'bg-amber-600',
};

/** An exact decimal string with its currency; LTR inside RTL text. */
function Amount({ value, currency }: { value: string | null | undefined; currency: string }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  return <span dir="ltr" className="tabular-nums whitespace-nowrap">{value} {currency}</span>;
}

export function PlatformFinancialReview() {
  const { user: ctxUser } = useAuthContext();
  const user = ctxUser ?? getCurrentUser();
  const tenantVersion = useTenantSyncVersion();
  const allowed = canSeePlatformFinancialReview(user as any);
  // Everything that defines "who is looking": a change discards the data.
  const identityKey = `${user?.id ?? ''}|${(user as any)?.activeTenantId ?? ''}|${(user as any)?.platformAdmin?.level ?? 'NONE'}|${allowed ? 1 : 0}|${tenantVersion}`;

  // Remount synchronously. A late response for the previous principal
  // cannot populate either the rows or the tenant picker of this view.
  return <ReviewSession key={identityKey} allowed={allowed} />;
}

function ReviewSession({ allowed }: { allowed: boolean }) {
  const { t } = useTranslation('pages');
  const [classFilter, setClassFilter] = useState<ClassFilter>('ALL');
  const [tenantFilter, setTenantFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<FinancialReviewResponse | null>(null);
  const [tenants, setTenants] = useState<TenantRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    tenantsApi.list({ limit: 100 })
      .then(r => { if (active) setTenants(r.data ?? []); })
      .catch(() => { if (active) setTenants([]); });
    return () => { active = false; };
  }, [allowed]);

  const load = useCallback(() => {
    if (!allowed) return;
    const mine = ++seq.current;
    setLoading(true); setError(null); setData(null);
    platformFinancialReviewApi.list({ page, pageSize: PAGE_SIZE, classification: classFilter, tenantId: tenantFilter || undefined })
      .then((res) => { if (mine === seq.current) { setData(res); setDenied(false); } })
      .catch((err: any) => {
        if (mine !== seq.current) return;
        setData(null);
        if (err?.statusCode === 401 || err?.statusCode === 403) { setDenied(true); setError(null); }
        else setError(apiError(err));
      })
      .finally(() => { if (mine === seq.current) setLoading(false); });
  }, [allowed, page, classFilter, tenantFilter]);

  useEffect(() => {
    load();
    return () => { seq.current++; };
  }, [load]);

  const tenantName = useMemo(() => new Map(tenants.map((x) => [x.id, x.name])), [tenants]);
  const nameOf = (id: string | null | undefined, name?: string | null) => (id ? (name ?? tenantName.get(id) ?? t('platformFinancialReview.unknownTenant')) : null);

  if (!allowed || denied) {
    return (
      <div className="space-y-6" data-testid="pfr-denied">
        <Card>
          <CardContent className="py-10 flex flex-col items-center gap-3 text-center">
            <ShieldAlert className="w-10 h-10 text-muted-foreground" aria-hidden />
            <h1 className="text-xl font-semibold">{t('platformFinancialReview.denied.title')}</h1>
            <p className="text-sm text-muted-foreground max-w-xl">{t('platformFinancialReview.denied.body')}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const meta = data?.meta;
  const filtered = classFilter !== 'ALL' || !!tenantFilter;

  return (
    <div className="space-y-6" data-testid="pfr-page">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2"><Globe className="w-6 h-6" aria-hidden />{t('platformFinancialReview.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('platformFinancialReview.subtitle')}</p>
        </div>
        <Badge className="bg-purple-700" data-testid="pfr-platform-badge">{t('platformFinancialReview.platformWide')}</Badge>
      </div>

      <ErrorBanner message={error} onRetry={load} onDismiss={() => setError(null)} />

      <Card>
        <CardContent className="py-4 flex flex-wrap gap-3 items-center">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('platformFinancialReview.filters.classification')}</span>
            <Select value={classFilter} onValueChange={(v) => { setClassFilter(v as ClassFilter); setPage(1); }}>
              <SelectTrigger className="w-56" data-testid="pfr-class-filter"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t('platformFinancialReview.filters.allActive')}</SelectItem>
                {CLASSES.map((c) => <SelectItem key={c} value={c}>{t(`platformFinancialReview.classes.${c}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('platformFinancialReview.filters.tenant')}</span>
            <Select value={tenantFilter || '__all__'} onValueChange={(v) => { setTenantFilter(v === '__all__' ? '' : v); setPage(1); }}>
              <SelectTrigger className="w-64" data-testid="pfr-tenant-filter"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{t('platformFinancialReview.filters.allTenants')}</SelectItem>
                {tenants.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {filtered && (
            <Button variant="outline" onClick={() => { setClassFilter('ALL'); setTenantFilter(''); setPage(1); }} data-testid="pfr-reset">
              <RotateCcw className="w-4 h-4 me-1.5" />{t('platformFinancialReview.filters.reset')}
            </Button>
          )}
          <p className="text-xs text-muted-foreground basis-full">{t('platformFinancialReview.filters.tenantSemantics')}</p>
        </CardContent>
      </Card>

      {data && (
        <Card>
          <CardHeader><CardTitle className="text-base">{t('platformFinancialReview.scope.title')}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm" data-testid="pfr-scope">
              {data.scope.kind === 'platform'
                ? t('platformFinancialReview.scope.platform')
                : t('platformFinancialReview.scope.tenant', { tenant: nameOf(data.scope.tenantId) })}
              {' · '}
              {data.scope.classification === 'ALL'
                ? t('platformFinancialReview.scope.allClasses')
                : t('platformFinancialReview.scope.oneClass', { cls: t(`platformFinancialReview.classes.${data.scope.classification}`) })}
            </p>
            <div className="flex flex-wrap gap-2" data-testid="pfr-counts">
              <Badge variant="outline">{t('platformFinancialReview.counts.scopeTotal', { count: data.counts.scopeTotal })}</Badge>
              {CLASSES.map((c) => (
                <Badge key={c} className={classBadge[c]} data-testid={`pfr-count-${c}`}>
                  {t(`platformFinancialReview.classes.${c}`)}: {data.counts[c]}
                </Badge>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('platformFinancialReview.counts.conflictNote')}</p>
          </CardContent>
        </Card>
      )}

      {data && data.totals.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">{t('platformFinancialReview.totals.title')}</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table data-testid="pfr-totals">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('platformFinancialReview.cols.currency')}</TableHead>
                  <TableHead>{t('platformFinancialReview.totals.bucket')}</TableHead>
                  <TableHead>{t('platformFinancialReview.totals.records')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.disbursed')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.paid')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.deducted')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.totals.flatMap((tot) => (['attributed', 'conflict', 'unresolved'] as const)
                  .filter((b) => tot[b].count > 0)
                  .map((b) => (
                    <TableRow key={`${tot.currency}-${b}`} data-testid={`pfr-total-${tot.currency}-${b}`}>
                      <TableCell>{tot.currency}</TableCell>
                      <TableCell>{t(`platformFinancialReview.totals.buckets.${b}`)}</TableCell>
                      <TableCell>{tot[b].count}</TableCell>
                      <TableCell><Amount value={tot[b].companyDisbursed} currency={tot.currency} /></TableCell>
                      <TableCell><Amount value={tot[b].employeeOrAgencyPaid} currency={tot.currency} /></TableCell>
                      <TableCell><Amount value={tot[b].deducted} currency={tot.currency} /></TableCell>
                    </TableRow>
                  )))}
              </TableBody>
            </Table>
            <p className="text-xs text-muted-foreground px-4 py-2">{t('platformFinancialReview.totals.note')}</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {loading && !data ? (
            <div className="py-10 flex justify-center text-muted-foreground gap-2" data-testid="pfr-loading">
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden />{t('platformFinancialReview.loading')}
            </div>
          ) : data && data.rows.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground" data-testid="pfr-empty">{t('platformFinancialReview.empty')}</div>
          ) : data ? (
            <Table data-testid="pfr-rows">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('platformFinancialReview.cols.reference')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.date')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.status')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.disbursed')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.paid')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.storedTenant')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.derivedTenant')}</TableHead>
                  <TableHead>{t('platformFinancialReview.cols.classification')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r) => (
                  <TableRow key={r.id} data-testid="pfr-row" data-record={r.id} data-class={r.classification}>
                    <TableCell>
                      <span dir="ltr">{r.reference ?? r.id.slice(0, 8)}</span>
                      {r.parentState === 'SOFT_DELETED' && <span className="block text-xs text-muted-foreground">{t('platformFinancialReview.parentSoftDeleted')}</span>}
                    </TableCell>
                    <TableCell>{formatDate(r.transactionDate)}</TableCell>
                    <TableCell>{r.status}</TableCell>
                    <TableCell><Amount value={r.companyDisbursedAmount} currency={r.currency} /></TableCell>
                    <TableCell><Amount value={r.employeeOrAgencyPaidAmount} currency={r.currency} /></TableCell>
                    <TableCell>{nameOf(r.storedTenantId, r.storedTenantName) ?? <span className="text-muted-foreground">{t('platformFinancialReview.notStamped')}</span>}</TableCell>
                    <TableCell>
                      {r.ownerInconsistent
                        ? <span className="text-red-700">{t('platformFinancialReview.ownerInconsistent')}</span>
                        : (nameOf(r.derivedTenantId, r.derivedTenantName) ?? <span className="text-muted-foreground">{t('platformFinancialReview.notDerivable')}</span>)}
                    </TableCell>
                    <TableCell><Badge className={classBadge[r.classification]}>{t(`platformFinancialReview.classes.${r.classification}`)}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>

      {meta && meta.total > 0 && (
        <div className="flex items-center justify-between flex-wrap gap-3" data-testid="pfr-pager">
          <span className="text-sm text-muted-foreground">{t('platformFinancialReview.pager.summary', { page: meta.page, pages: meta.totalPages, total: meta.total })}</span>
          <div className="flex gap-2">
            <Button variant="outline" disabled={loading || meta.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} data-testid="pfr-prev">{t('platformFinancialReview.pager.previous')}</Button>
            <Button variant="outline" disabled={loading || meta.page >= meta.totalPages} onClick={() => setPage((p) => p + 1)} data-testid="pfr-next">{t('platformFinancialReview.pager.next')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
