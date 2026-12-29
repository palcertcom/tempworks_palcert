import { useToolsLocale, type ToolKey } from './useToolsLocale';
// The host must remount on a session change.
import { useState } from 'react';
import { apiFetch } from '../../services/api';

const send = <T,>(action: string, data: object = {}) =>
  apiFetch<T>('/company-tools/' + action, { method: 'POST', body: JSON.stringify({ data }) });
type Entry = { kind: 'JOB' | 'APPOINTMENT'; label: string; code: string; revision: number; active: boolean };
type Alarm = { id: string; kind: string; due: boolean; due_at: string };
type Settings = { zone: string; from: string; until: string; holidays: string[] };
type Preview = {
  previewToken: string;
  canConfirm: boolean;
  employeeCount: number;
  transactionType: string;
  transactionDate: string;
  totalAmount: string;
  currency: string;
  amountPerEmployee: string;
};
const tabs = {
  inbox: 'reminders',
  JOB: 'jobCategories',
  APPOINTMENT: 'appointmentTypes',
  CALENDAR: 'deliveryTimes',
  EXPIRY: 'expiryAlerts',
  RETENTION: 'retention',
  money: 'financialImport',
} as const;
type Tab = keyof typeof tabs;
const empty = { code: '', label: '', revision: 0, active: true };
const defaults = { zone: 'Europe/Bratislava', from: '08:00', until: '18:00', holidays: [] };
export function CompanyTools({ only, subject }: { only?: Tab[]; subject?: string } = {}) {
  const { tr, lang, dir, fmt, appointmentName } = useToolsLocale();
  const [tab, setTab] = useState<Tab>();
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState<ToolKey | ''>('');
  const [catalog, setCatalog] = useState<Entry[]>([]),
    [entry, setEntry] = useState(empty);
  const [loaded, setLoaded] = useState(false);
  const [alarms, setAlarms] = useState<Alarm[]>([]);
  const [calendar, setCalendar] = useState<Settings>(defaults),
    [days, setDays] = useState(''),
    [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<{ result: Preview; csv: string; key: string }>();
  const [file, setFile] = useState<File>();
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      await work();
    } catch (e: any) {
      setStatus(e.statusCode === 403 ? 'noAccess' : e.statusCode === 409 ? 'conflict' : 'requestFailed');
    } finally {
      setBusy(false);
    }
  }
  async function load(k: Tab) {
    setTab(k);
    setLoaded(false);
    setPreview(undefined);
    setFile(undefined);
    setEntry(empty);
    if (k === 'JOB' || k === 'APPOINTMENT')
      setCatalog((await send<Entry[]>('catalog')).filter((x) => x.kind === k));
    else if (k === 'inbox') setAlarms(await send<Alarm[]>('inbox'));
    else if (k !== 'money') {
      const setting = await send<{ revision: number; value: any }>('settings', { kind: k, subject });
      setRevision(setting.revision);
      if (k === 'CALENDAR') setCalendar(setting.value ?? defaults);
      else setDays(Array.isArray(setting.value) ? setting.value.join(', ') : String(setting.value ?? ''));
    }
    setLoaded(true);
  }
  const save = (data: object) =>
    run(async () => {
      await send('configure', subject ? { ...data, subject } : data);
      await load(tab!);
      setStatus('changesSaved');
    });
  const displayName = (i: Entry) => (i.kind === 'APPOINTMENT' ? appointmentName(i.code, i.label) : i.label);
  return (
    <section className="aoTools" dir={dir} lang={lang}>
      <style>{`.aoTools{font:16px/1.75 system-ui;color:#16344b;max-width:920px;margin:1rem auto;background:#f5f8fa;padding:clamp(10px,3vw,28px);border-radius:18px;overflow-wrap:anywhere}
 .aoTools *{box-sizing:border-box;min-width:0}.aoTools fieldset{margin:0;padding:0;border:0}
 .aoTools nav,.aoTools form,.aoTools article{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
 .aoTools form,.aoTools article{background:white;border:1px solid #d7e2e8;border-radius:12px;padding:14px;margin:10px 0}
 .aoTools label{display:grid;flex:1 1 140px;gap:4px}.aoTools input,.aoTools button{font:inherit;border:1px solid #bbced8;padding:7px 12px;border-radius:9px;max-width:100%;color:inherit;background:white}
 .aoTools button{cursor:pointer}.aoTools button[aria-pressed=true],.aoTools button.primary{background:#12665f;border-color:#12665f;color:white}.aoTools button:disabled{opacity:.6;cursor:default}
 .aoTools article span{flex:1 1 140px}.aoTools h2{margin:0 0 14px}.aoTools output{display:block;margin-top:12px;font-weight:600}.aoTools bdi{overflow-wrap:anywhere}`}</style>
      <h2>{tr('companyTools')}</h2>
      <fieldset disabled={busy}>
        <nav aria-label={tr('companyTools')}>
          {(only ?? (Object.keys(tabs) as Tab[])).map((k) => (
            <button key={k} aria-pressed={tab === k} onClick={() => run(() => load(k))}>
              {tr(tabs[k])}
            </button>
          ))}
        </nav>
        <output aria-live="polite">{busy ? tr('busy') : status && tr(status)}</output>
        {!tab && <p>{tr('chooseSection')}</p>}
        {loaded && tab === 'inbox' && (
          <>
            {!alarms.length && <p>{tr('noReminders')}</p>}
            {alarms.map((a) => (
              <article key={a.id}>
                <span>
                  {a.kind === 'NOTE'
                    ? tr('note')
                    : a.kind === 'PROCUREMENT'
                      ? tr('documentRequest')
                      : tr('appointment')}{' '}
                  · {fmt(a.due_at)}
                </span>
                {(a.due ? ['DONE', 'STOP'] : ['STOP']).map((action) => (
                  <button
                    key={action}
                    onClick={() =>
                      run(async () => {
                        await send('respond', { id: a.id, due: a.due_at, action });
                        await load('inbox');
                      })
                    }
                  >
                    {action === 'DONE' ? tr('done') : tr('stop')}
                  </button>
                ))}
              </article>
            ))}
          </>
        )}
        {loaded && (tab === 'JOB' || tab === 'APPOINTMENT') && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save({ ...entry, kind: tab });
              }}
            >
              <label>
                {tr('code')}
                <input
                  required
                  dir="ltr"
                  maxLength={39}
                  pattern="[A-Z][A-Z_]{1,38}"
                  disabled={catalog.some((i) => i.code === entry.code) && 'kind' in entry}
                  value={entry.code}
                  onChange={(e) => setEntry({ ...entry, code: e.target.value.toUpperCase() })}
                />
              </label>
              <label>
                {tr('name')}
                <input
                  required
                  maxLength={120}
                  value={entry.label}
                  onChange={(e) => setEntry({ ...entry, label: e.target.value })}
                />
              </label>
              <button className="primary">{tr('save')}</button>
              <button type="button" onClick={() => setEntry(empty)}>
                {tr('clearFields')}
              </button>
            </form>
            {catalog.map((i) => (
              <article key={i.code}>
                <span>
                  <bdi>{displayName(i)}</bdi>
                  {displayName(i) !== i.code && (
                    <>
                      {' '}
                      · <bdi>{i.code}</bdi>
                    </>
                  )}
                  {!i.active && ' · ' + tr('disabled')}
                </span>
                <button onClick={() => setEntry(i)}>{tr('edit')}</button>
                <button onClick={() => save({ ...i, active: !i.active })}>
                  {i.active ? tr('disable') : tr('enable')}
                </button>
              </article>
            ))}
          </>
        )}
        {loaded && tab === 'CALENDAR' && (
          <>
            <p>{tr('mailWindow')}</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save({ kind: tab, revision, value: calendar });
              }}
            >
              {(['zone', 'from', 'until'] as const).map((k) => (
                <label key={k}>
                  {{ zone: tr('timeZone'), from: tr('from'), until: tr('until') }[k]}
                  <input
                    required
                    type={k === 'zone' ? 'text' : 'time'}
                    dir="ltr"
                    value={calendar[k]}
                    onChange={(e) => setCalendar({ ...calendar, [k]: e.target.value })}
                  />
                </label>
              ))}
              <label>
                {tr('holidays')}
                <input
                  dir="ltr"
                  placeholder="2027-01-01"
                  value={calendar.holidays.join(',')}
                  onChange={(e) =>
                    setCalendar({
                      ...calendar,
                      holidays: e.target.value ? e.target.value.split(/[,،]/).map((x) => x.trim()) : [],
                    })
                  }
                />
              </label>
              <button className="primary">{tr('save')}</button>
            </form>
          </>
        )}
        {loaded && (tab === 'EXPIRY' || tab === 'RETENTION') && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save({
                kind: tab,
                revision,
                value: tab === 'RETENTION' ? Number(days) : days.split(/[,،]/).map(Number),
              });
            }}
          >
            <label>
              {tab === 'EXPIRY' ? tr('expiryDays') : tr('archiveDays')}
              <input dir="ltr" required value={days} onChange={(e) => setDays(e.target.value)} />
            </label>
            <button className="primary">{tr('save')}</button>
          </form>
        )}
        {loaded && tab === 'money' && (
          <>
            <p>{tr('batchInfo')}</p>
            <bdi dir="ltr">employeeId,transactionType,transactionDate,amount,currency</bdi>
            <article>
              <input
                aria-label={tr('batchFile')}
                type="file"
                accept=".csv"
                onChange={(e) => {
                  setPreview(undefined);
                  setFile(e.target.files?.[0]);
                  setStatus('');
                }}
              />
              <button
                disabled={!file || !!preview}
                onClick={() =>
                  run(async () => {
                    if (!file || file.size > 64000) throw Error();
                    const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
                    const result = await send<Preview>('preview', { csv });
                    setPreview({ csv, result, key: crypto.randomUUID() });
                  })
                }
              >
                {tr('preview')}
              </button>
            </article>
            {preview && (
              <article>
                <span>
                  <bdi>{preview.result.transactionType}</bdi> · {preview.result.transactionDate} ·{' '}
                  {tr('staffCount')} {preview.result.employeeCount} · {tr('total')}{' '}
                  <bdi>
                    {preview.result.totalAmount} {preview.result.currency}
                  </bdi>
                </span>
                <button
                  className="primary"
                  disabled={!preview.result.canConfirm}
                  onClick={() =>
                    run(async () => {
                      await send('confirm', {
                        csv: preview.csv,
                        previewToken: preview.result.previewToken,
                        key: preview.key,
                      });
                      setPreview(undefined);
                      setFile(undefined);
                      setStatus('batchSaved');
                      setLoaded(false);
                    })
                  }
                >
                  {tr('confirmBatch')}
                </button>
              </article>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
