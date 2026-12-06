/**
 * Phase 5 (TW-022, BD-37 / BD-48) — expiry reminder intervals.
 *
 * Rule (enforced by the backend, mirrored here only for early feedback):
 * 1 to 6 different whole numbers of days between 1 and 365. The global
 * default applies to every document type without its own override; the
 * built-in default is 60, 30, 14, 7. Only the closest reached interval
 * produces a reminder. Editing is limited to an authorized PlatformAdmin;
 * everyone else sees the values read-only.
 *
 * This UI only edits configuration; it is NOT evidence that emails are
 * scheduled correctly — that is verified by the backend tests.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { settingsApi } from '../../services/api';
import { apiError } from '../../../i18n/apiError';

export type ReminderParse = { ok: true; days: number[]; error?: undefined } | { ok: false; days?: undefined; error: string };

/** Parse "60, 30, 14" into a canonical descending list, or the rule broken. Empty → []. */
export function parseReminderDays(text: string): ReminderParse {
  const parts = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { ok: true, days: [] };
  if (parts.length > 6) return { ok: false, error: 'TOO_MANY' };
  const days: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return { ok: false, error: 'NOT_AN_INTEGER' };
    const n = Number(p);
    if (n < 1 || n > 365) return { ok: false, error: 'OUT_OF_RANGE' };
    days.push(n);
  }
  if (new Set(days).size !== days.length) return { ok: false, error: 'DUPLICATE' };
  return { ok: true, days: days.sort((a, b) => b - a) };
}

export const formatReminderDays = (days: number[] | null | undefined) => (days ?? []).join(', ');

/** The global default card on the Document Types page. */
export function ReminderDaysCard({ platformManaged }: { platformManaged: boolean }) {
  const { t } = useTranslation('pages');
  const k = (key: string, o?: any) => t(`settings.reminderDays.${key}`, o) as string;
  const [state, setState] = useState<{ days: number[]; source: 'GLOBAL' | 'BUILTIN'; builtin: number[] } | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => settingsApi.getExpiryReminderDays()
    .then((r) => { setState(r); setText(formatReminderDays(r.days)); })
    .catch(() => setState(null));
  useEffect(() => { load(); }, []);

  const parsed = parseReminderDays(text);
  const save = async (days: number[] | null) => {
    setSaving(true);
    try {
      const r = await settingsApi.setExpiryReminderDays(days);
      setState(r); setText(formatReminderDays(r.days));
      toast.success(k('saved'));
    } catch (err: any) {
      toast.error(apiError(err, k('saveFailed')));
    } finally { setSaving(false); }
  };

  return (
    <Card data-testid="reminder-days-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><BellRing className="w-4 h-4" />{k('globalTitle')}</CardTitle>
        <p className="text-sm text-muted-foreground">{k('globalHelp')}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {state && (
          <p className="text-sm" data-testid="reminder-days-current">
            {k('current', { days: formatReminderDays(state.days) })}{' '}
            <span className="text-muted-foreground">({state.source === 'GLOBAL' ? k('sourceGlobal') : k('sourceBuiltin')})</span>
          </p>
        )}
        {platformManaged ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="reminder-days-global">{k('label')}</Label>
              <Input id="reminder-days-global" className="w-64" value={text} onChange={(e) => setText(e.target.value)} placeholder="60, 30, 14, 7" />
            </div>
            <Button disabled={saving || !parsed.ok || !parsed.days.length} onClick={() => parsed.ok && save(parsed.days)}>{k('save')}</Button>
            <Button variant="outline" disabled={saving || state?.source !== 'GLOBAL'} onClick={() => save(null)}>{k('reset')}</Button>
            {!parsed.ok && <p className="w-full text-sm text-destructive" role="alert">{k(`error.${parsed.error}`)}</p>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="reminder-days-readonly">{k('platformOnly')}</p>
        )}
      </CardContent>
    </Card>
  );
}

/** The per-type override field (empty = inherit the global default). */
export function ReminderDaysField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation('pages');
  const k = (key: string, o?: any) => t(`settings.reminderDays.${key}`, o) as string;
  const parsed = parseReminderDays(value);
  return (
    <div className="space-y-2">
      <Label htmlFor="reminder-days-type">{k('typeLabel')}</Label>
      <Input id="reminder-days-type" value={value} onChange={(e) => onChange(e.target.value)} placeholder={k('typePlaceholder')} />
      <p className="text-xs text-muted-foreground">{k('typeHelp')}</p>
      {!parsed.ok && <p className="text-sm text-destructive" role="alert">{k(`error.${parsed.error}`)}</p>}
    </div>
  );
}
