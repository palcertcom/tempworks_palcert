import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Loader2, Lock } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DateInput } from '../ui/date-input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { financeApi, type BulkFinancialPreview, type BulkFinancialRequest, type BulkFinancialResult } from '../../services/api';
import { isApiError } from '../../services/apiErrorEnvelope';
import { apiError } from '../../../i18n/apiError';
import { formatDate } from '../../../i18n/formatters';

/**
 * Phase 6 (TW-026 / BD-39, BD-40, BD-42) — bulk financial transaction of the
 * explicitly selected employees. Three steps:
 *
 *   1. form     — ONE existing transaction type, ONE date, ONE amount (a
 *                 decimal string, never parsed to a float), ONE currency;
 *   2. preview  — computed by the SERVER (target tenant, employees, exact
 *                 total, payroll-lock issues); the client does no arithmetic;
 *   3. confirm  — sends the previewToken and a per-confirmation idempotency
 *                 key; the server revalidates everything and commits the whole
 *                 batch atomically (a retry with the same key never creates a
 *                 second batch). A stale preview must be refreshed.
 */
export interface BulkFinancialDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Explicitly selected, visible employee ids. */
  employeeIds: string[];
  onCommitted?: (result: BulkFinancialResult) => void;
}

type Step = 'form' | 'preview' | 'done';
const AMOUNT_RE = /^\d{1,8}(\.\d{1,2})?$/;

function newIdempotencyKey(): string {
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function BulkFinancialDialog({ open, onOpenChange, employeeIds, onCommitted }: BulkFinancialDialogProps) {
  const { t } = useTranslation('pages');
  const [constants, setConstants] = useState<{ transactionTypes: string[]; currencies: string[] } | null>(null);
  const [step, setStep] = useState<Step>('form');
  const [form, setForm] = useState({ transactionType: '', transactionDate: todayIso(), amount: '', currency: 'EUR', description: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BulkFinancialPreview | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [result, setResult] = useState<BulkFinancialResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('form'); setPreview(null); setResult(null); setError(null); setIdempotencyKey('');
    financeApi.getConstants().then((c) => setConstants(c)).catch(() => setConstants(null));
  }, [open]);

  const request: BulkFinancialRequest = useMemo(() => ({
    employeeIds,
    transactionType: form.transactionType,
    transactionDate: form.transactionDate,
    amount: form.amount.trim(),
    currency: form.currency,
    ...(form.description.trim() ? { description: form.description.trim() } : {}),
  }), [employeeIds, form]);

  const formError = (): string | null => {
    if (!employeeIds.length) return t('finance.bulk.errors.noSelection');
    if (!form.transactionType) return t('finance.bulk.errors.typeRequired');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.transactionDate)) return t('finance.bulk.errors.dateRequired');
    if (!AMOUNT_RE.test(request.amount) || /^0+(\.0+)?$/.test(request.amount)) return t('finance.bulk.errors.amountInvalid');
    if (!form.currency) return t('finance.bulk.errors.currencyRequired');
    return null;
  };

  const runPreview = async () => {
    const fe = formError();
    if (fe) { setError(fe); return; }
    setBusy(true); setError(null);
    try {
      const p = await financeApi.bulkPreview(request);
      setPreview(p);
      // One idempotency key per previewed request: a retried confirmation of
      // this preview replays the committed batch instead of creating another.
      setIdempotencyKey(newIdempotencyKey());
      setStep('preview');
    } catch (err) {
      setError(apiError(err, t('finance.bulk.errors.previewFailed')));
    } finally { setBusy(false); }
  };

  const runConfirm = async () => {
    if (!preview || !preview.canConfirm) return;
    setBusy(true); setError(null);
    try {
      const r = await financeApi.bulkConfirm({ ...request, previewToken: preview.previewToken, idempotencyKey });
      setResult(r);
      setStep('done');
      onCommitted?.(r);
    } catch (err) {
      setError(apiError(err, t('finance.bulk.errors.confirmFailed')));
      // A changed fact invalidates the preview: the operator must refresh it.
      if (isApiError(err) && err.code === 'FINANCE.BULK_PREVIEW_STALE') setPreview((p) => (p ? { ...p, canConfirm: false } : p));
    } finally { setBusy(false); }
  };

  const personName = (e: { firstName: string | null; lastName: string | null; id: string }) =>
    [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id;
  const lockLabel = (l: { scope: 'EMPLOYEE' | 'TENANT'; year: number; month: number }) =>
    t(l.scope === 'TENANT' ? 'finance.bulk.preview.lockTenant' : 'finance.bulk.preview.lockEmployee', {
      period: `${String(l.month).padStart(2, '0')}.${l.year}`,
    });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="bulk-finance-dialog">
        <DialogHeader>
          <DialogTitle>{t('finance.bulk.title')}</DialogTitle>
          <DialogDescription>
            {step === 'form' && t('finance.bulk.formDescription', { n: employeeIds.length })}
            {step === 'preview' && t('finance.bulk.previewDescription')}
            {step === 'done' && t('finance.bulk.doneDescription')}
          </DialogDescription>
        </DialogHeader>

        {step === 'form' && (
          // Phase 7A (P7-FINANCE-SCOPE, approved 2026-12-05): every employee
          // transaction affects payroll and is checked against payroll locks;
          // employee bonuses are out of scope (separate development).
          <p className="text-xs text-muted-foreground" data-testid="bulk-finance-payroll-scope">{t('finance.bulk.payrollScope')}</p>
        )}

        {step === 'form' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1 md:col-span-2">
              <Label className="text-xs">{t('finance.bulk.fields.transactionType')}</Label>
              <Select value={form.transactionType} onValueChange={(v) => setForm((f) => ({ ...f, transactionType: v }))}>
                <SelectTrigger data-testid="bulk-finance-type"><SelectValue placeholder={t('finance.bulk.fields.selectType')} /></SelectTrigger>
                <SelectContent>
                  {(constants?.transactionTypes ?? []).map((tt) => <SelectItem key={tt} value={tt}>{tt}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('finance.bulk.fields.transactionDate')}</Label>
              <DateInput value={form.transactionDate} data-testid="bulk-finance-date"
                onChange={(e) => setForm((f) => ({ ...f, transactionDate: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('finance.bulk.fields.currency')}</Label>
              <Select value={form.currency} onValueChange={(v) => setForm((f) => ({ ...f, currency: v }))}>
                <SelectTrigger data-testid="bulk-finance-currency"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(constants?.currencies ?? ['EUR']).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('finance.bulk.fields.amount')}</Label>
              <Input inputMode="decimal" dir="ltr" placeholder="0.00" value={form.amount} data-testid="bulk-finance-amount"
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
              <p className="text-[11px] text-muted-foreground">{t('finance.bulk.fields.amountHelp')}</p>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('finance.bulk.fields.description')}</Label>
              <Input maxLength={500} value={form.description} data-testid="bulk-finance-description"
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
            </div>
          </div>
        )}

        {step === 'preview' && preview && (
          <div className="space-y-4" data-testid="bulk-finance-preview">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t('finance.bulk.preview.tenant')}</dt>
              <dd className="font-medium">{preview.tenant.name ?? preview.tenant.id}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.fields.transactionType')}</dt>
              <dd className="font-medium">{preview.transactionType}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.fields.transactionDate')}</dt>
              <dd className="font-medium">{formatDate(preview.transactionDate)}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.preview.amountPerEmployee')}</dt>
              <dd className="font-medium" dir="ltr">{preview.amount} {preview.currency}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.preview.employees')}</dt>
              <dd className="font-medium">{t('finance.bulk.preview.eligibleOf', { eligible: preview.eligibleCount, n: preview.employeeCount })}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.preview.total')}</dt>
              <dd className="font-semibold" dir="ltr" data-testid="bulk-finance-total">{preview.totalAmount} {preview.currency}</dd>
            </dl>

            {preview.issues.length > 0 && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 space-y-1" data-testid="bulk-finance-issues">
                <p className="font-medium flex items-center gap-1.5"><Lock className="w-4 h-4" />{t('finance.bulk.preview.lockedTitle')}</p>
                {preview.issues.map((i) => (
                  <p key={`${i.scope}-${i.year}-${i.month}`}>{lockLabel(i)} — {t('finance.bulk.preview.affected', { n: i.employeeIds.length })}</p>
                ))}
                <p className="text-xs">{t('finance.bulk.preview.allOrNothing')}</p>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 sticky top-0">
                  <tr>
                    <th className="text-start px-3 py-2 font-medium">{t('finance.bulk.preview.employee')}</th>
                    <th className="text-start px-3 py-2 font-medium">{t('finance.bulk.preview.amount')}</th>
                    <th className="text-start px-3 py-2 font-medium">{t('finance.bulk.preview.state')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.employees.map((e) => (
                    <tr key={e.id} className="border-t">
                      <td className="px-3 py-1.5">{personName(e)}</td>
                      <td className="px-3 py-1.5" dir="ltr">{preview.amount} {preview.currency}</td>
                      <td className="px-3 py-1.5">
                        {e.eligible
                          ? <Badge variant="outline" className="text-green-700 border-green-300">{t('finance.bulk.preview.eligible')}</Badge>
                          : <Badge variant="outline" className="text-red-700 border-red-300">{e.lock ? lockLabel(e.lock) : t('finance.bulk.preview.notEligible')}</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {step === 'done' && result && (
          <div className="space-y-3 text-sm" data-testid="bulk-finance-result">
            <p className="flex items-center gap-2 font-medium text-green-700">
              <CheckCircle2 className="w-5 h-5" />
              {result.replayed ? t('finance.bulk.result.replayed') : t('finance.bulk.result.committed', { n: result.batch.employeeCount })}
            </p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">{t('finance.bulk.result.batchId')}</dt>
              <dd className="font-mono text-xs break-all" dir="ltr">{result.batch.id}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.preview.total')}</dt>
              <dd className="font-semibold" dir="ltr">{result.batch.totalAmount} {result.batch.currency}</dd>
              <dt className="text-muted-foreground">{t('finance.bulk.result.records')}</dt>
              <dd>{result.records.length}</dd>
            </dl>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert" data-testid="bulk-finance-error">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /><span>{error}</span>
          </div>
        )}

        <DialogFooter className="gap-2">
          {step === 'form' && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>{t('finance.bulk.actions.cancel')}</Button>
              <Button onClick={runPreview} disabled={busy || !employeeIds.length} data-testid="bulk-finance-preview-btn">
                {busy && <Loader2 className="w-4 h-4 me-2 animate-spin" />}{t('finance.bulk.actions.preview')}
              </Button>
            </>
          )}
          {step === 'preview' && (
            <>
              <Button variant="outline" onClick={() => { setStep('form'); setError(null); }} disabled={busy}>{t('finance.bulk.actions.back')}</Button>
              <Button variant="outline" onClick={runPreview} disabled={busy}>{t('finance.bulk.actions.refresh')}</Button>
              <Button onClick={runConfirm} disabled={busy || !preview?.canConfirm} data-testid="bulk-finance-confirm-btn">
                {busy && <Loader2 className="w-4 h-4 me-2 animate-spin" />}{t('finance.bulk.actions.confirm', { n: preview?.employeeCount ?? 0 })}
              </Button>
            </>
          )}
          {step === 'done' && (
            <Button onClick={() => onOpenChange(false)}>{t('finance.bulk.actions.close')}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
