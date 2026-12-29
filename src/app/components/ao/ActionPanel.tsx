import { useToolsLocale, type ToolKey } from './useToolsLocale';
import { useState } from 'react';
import { apiFetch } from '../../services/api';
import { CompanyTools } from './CompanyTools';
import type { Props } from './ScreenTools';
const post = (action: string, data: object = {}) =>
  apiFetch('/company-tools/' + action, { method: 'POST', body: JSON.stringify({ data }) });
const titles = {
  employee: 'employeeTools',
  applicant: 'applicantTools',
  agency: 'agencyAccess',
  document: 'retentionAlerts',
  note: 'recurring',
  settings: 'companyPolicies',
  type: 'typeSettings',
  finance: 'importBatch',
  inbox: 'upcoming',
  appointments: 'customizeAppointments',
} as const;
const labels: Record<string, ToolKey> = {
  REQUESTED: 'requested',
  APPLIED: 'applied',
  IN_PROGRESS: 'processing',
  RECEIVED: 'received',
  CANCELLED: 'cancelRequest',
};
function local(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(+date)) throw Error();
  const check = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  if (check !== value) throw Error();
  return date.toISOString();
}
export default function ActionPanel({
  scope,
  id,
  admin,
  agency,
}: Props & { admin: boolean; agency: boolean }) {
  const { tr, lang, dir, fmt, appointmentName, appointmentStatus } = useToolsLocale();
  const [opened, setOpened] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<ToolKey | ''>(''),
    [state, setState] = useState<any>({});
  const [type, setType] = useState('');
  const owner = { ownerType: scope === 'employee' ? 'EMPLOYEE' : 'APPLICANT', ownerId: id };
  async function load() {
    const next: any = {};
    if (scope === 'employee' || scope === 'applicant') {
      const jobs: Record<string, object> =
        scope === 'employee'
          ? {
              category: { employee: id },
              catalog: {},
              contracts: { employee: id },
              files: { employee: id },
              requests: owner,
            }
          : agency
            ? { visits: { applicant: id } }
            : {
                visits: { applicant: id },
                types: { applicant: id },
                cycles: { applicant: id },
                requests: owner,
              };
      await Promise.all(
        Object.entries(jobs).map(async ([k, v]) => {
          try {
            next[k] = await post(k, v);
          } catch (e: any) {
            if (e.statusCode !== 403) throw e;
            next.partialAccess = true;
          }
        }),
      );
      if (!Object.keys(next).some((k) => k !== 'partialAccess')) throw { statusCode: 403 };
    }
    if (scope === 'document') {
      next.retention = await post('retention', { document: id });
      next.expiry = await post('expiry', { document: id, at: new Date().toISOString() });
    }
    if (scope === 'agency') next.setting = await post('settings', { kind: 'AGENCY', subject: id });
    if (scope === 'note')
      next.series = (await post('inbox')).find((i: any) => i.kind === 'NOTE' && i.subject === id);
    setState(next);
  }
  async function run(action?: string, data: object = {}) {
    if (busy) return;
    if (action === 'review') {
      setBusy(true);
      setMessage('');
      try {
        setState({ ...state, review: await post('review') });
      } catch {
        setState({});
        setMessage('reviewFailed');
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setMessage('');
    let committed = false;
    try {
      if (action) {
        await post(action, data);
        committed = true;
        if (action === 'purge-archive') {
          window.alert(tr('recordDeleted'));
          window.location.replace('/dashboard/documents');
          return;
        }
      }
      await load();
      setOpened(true);
      setMessage(action ? 'saved' : '');
    } catch (e: any) {
      setMessage(
        committed
          ? 'savedRefresh'
          : e.statusCode === 409
            ? 'reload'
            : e.statusCode === 403
              ? 'forbidden'
              : 'retry',
      );
      setOpened(false);
      setState({});
    } finally {
      setBusy(false);
    }
  }
  const submit = (work: (get: (key: string) => string) => void) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      work((key) => String(f.get(key) ?? ''));
    } catch {
      setMessage('checkDate');
    }
  };
  const doc = state.requests?.find((r: any) => r.id === type);
  const alarm = state.series;
  return (
    <section dir={dir} lang={lang} data-ao={scope} className="twAdd">
      <style>{`.twAdd{font:14px/1.7 system-ui;color:#13354e;background:#f5f9fb;border:1px solid #d9e7ec;border-radius:12px;padding:12px;margin:8px 0;overflow-wrap:anywhere}.twAdd :is(input,button,select){font:inherit;max-width:100%;padding:6px 10px;border:1px solid #bacfdc;border-radius:8px;color:inherit;background:white}.twAdd button{cursor:pointer}.twAdd button:disabled{opacity:.6;cursor:default}.twAdd>button,.twAdd form>button{background:#12665f;color:white}.twAdd fieldset{min-width:0}.twAdd form,.twAdd article{display:flex;flex-wrap:wrap;align-items:end;background:white;border-radius:10px;padding:10px;gap:10px;margin-top:10px}.twAdd label{display:grid;gap:4px;max-width:100%}.twAdd output{padding:0 8px;font-weight:600}.twAdd :is(select,input){min-width:0}.twAdd p{margin:6px 0}`}</style>
      <button
        type="button"
        disabled={busy}
        aria-expanded={opened}
        onClick={() => {
          if (opened) {
            setOpened(false);
            setState({});
            setMessage('');
          } else run();
        }}
      >
        {tr(titles[scope])}
      </button>
      {opened && state.partialAccess && <p>{tr('partialAccess')}</p>}
      <output aria-live="polite">{busy ? tr('busy') : message && tr(message)}</output>
      {opened && (
        <fieldset disabled={busy}>
          {scope === 'settings' && (
            <CompanyTools only={['JOB', 'APPOINTMENT', 'CALENDAR', 'EXPIRY', 'RETENTION']} />
          )}
          {scope === 'type' && <CompanyTools only={['EXPIRY', 'RETENTION']} subject={id} />}
          {scope === 'finance' && <CompanyTools only={['money']} />}
          {scope === 'appointments' && <CompanyTools only={['APPOINTMENT']} />}
          {scope === 'inbox' && <CompanyTools only={['inbox']} />}
          {scope === 'settings' && (
            <article>
              <button type="button" onClick={() => run('review')}>
                {tr('ownership')}
              </button>
              {state.review && (
                <p>
                  {tr('reviewCounts')} {state.review.workflow} · {tr('documents')} {state.review.documents}.{' '}
                  {tr('noChanges')}
                </p>
              )}
            </article>
          )}
          {state.setting && (
            <article>
              {tr('agencyOnly')}
              <button
                type="button"
                onClick={() =>
                  run('configure', {
                    kind: 'AGENCY',
                    subject: id,
                    value: !state.setting.value,
                    revision: state.setting.revision,
                  })
                }
              >
                {state.setting.value ? tr('revokeAccess') : tr('allowView')}
              </button>
            </article>
          )}
          {state.retention && (
            <article>
              <div>
                <p>
                  {state.retention.hold ? tr('holdActive') : tr('noHold')} ·{' '}
                  {state.retention.mayDestroy ? tr('eligible') : tr('unavailable')}
                </p>
                <p>
                  {tr('retentionDays')} {state.retention.days ?? tr('unset')}{' '}
                  {state.retention.reviewAt && ' · ' + tr('review') + ' ' + fmt(state.retention.reviewAt)}
                </p>
                <p>
                  {tr('alertDays')} {state.expiry.days.join(lang === 'ar' ? '، ' : ', ')} ·{' '}
                  {state.expiry.due ? tr('due') : tr('notDue')}
                </p>
              </div>
              {admin && state.retention.mayDestroy && (
                <form
                  key={state.retention.version}
                  onSubmit={submit((get) => {
                    if (get('reason').trim().length < 8) return setMessage('reasonTooShort');
                    if (window.confirm(tr('confirmDelete')))
                      run('purge-archive', {
                        document: id,
                        reason: get('reason'),
                        confirmation: get('confirmation'),
                        version: state.retention.version,
                      });
                  })}
                >
                  <label>
                    {tr('deleteReason')}
                    <input name="reason" minLength={8} maxLength={300} required />
                  </label>
                  <label>
                    {tr('typeDelete')}
                    <input autoComplete="off" name="confirmation" dir="ltr" pattern="DELETE" required />
                  </label>
                  <button type="submit" style={{ background: '#a51e29' }}>
                    {tr('deleteDocument')}
                  </button>
                </form>
              )}
              {admin && (
                <button
                  type="button"
                  onClick={() =>
                    run('hold', {
                      document: id,
                      active: !state.retention.hold,
                      revision: state.retention.revision,
                    })
                  }
                >
                  {state.retention.hold ? tr('releaseHold') : tr('applyHold')}
                </button>
              )}
            </article>
          )}
          {state.category && state.catalog && (
            <form
              onSubmit={submit((g) =>
                run('assign', { employee: id, code: g('job'), revision: state.category.revision }),
              )}
            >
              <label>
                {tr('category')} ·{' '}
                {state.catalog.find((i: any) => i.code === state.category.value && i.kind === 'JOB')?.label ??
                  tr('unset')}
                <select name="job" required defaultValue="">
                  <option value="">{tr('chooseCategory')}</option>
                  {state.catalog
                    .filter((i: any) => i.kind === 'JOB' && i.active)
                    .map((i: any) => (
                      <option key={i.code} value={i.code}>
                        {i.label}
                      </option>
                    ))}
                </select>
              </label>
              <button>{tr('assignCategory')}</button>
            </form>
          )}
          {state.contracts?.map((c: any) => (
            <div key={c.id}>
              <p>
                {tr('contractDate')} {fmt(c.startDate)} ·{' '}
                {c.linkUnavailable
                  ? tr('linkUnavailable')
                  : c.needsContract || c.needsTermination
                    ? tr('missing')
                    : tr('complete')}
              </p>
              {['CONTRACT', 'TERMINATION']
                .filter((k) => (k === 'CONTRACT' ? c.needsContract : c.needsTermination))
                .map((kind) =>
                  state.files?.length ? (
                    <form
                      key={kind}
                      onSubmit={submit((g) =>
                        run('link', {
                          contract: c.id,
                          document: g('file'),
                          kind,
                          confirmed: g('review') === 'on',
                        }),
                      )}
                    >
                      <label>
                        {kind === 'CONTRACT' ? tr('contract') : tr('termination')}
                        <select name="file" required defaultValue="">
                          <option value="">{tr('chooseDocument')}</option>
                          {state.files.map((f: any) => (
                            <option key={f.id} value={f.id}>
                              {f.type} · {f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <input name="review" type="checkbox" required />
                        {tr('match')}
                      </label>
                      <button>{tr('confirmLink')}</button>
                    </form>
                  ) : (
                    <p key={kind}>{tr('noDocument')}</p>
                  ),
                )}
            </div>
          ))}
          {state.requests && (
            <form
              onSubmit={submit((g) =>
                run('procurement', {
                  ...owner,
                  type,
                  status: g('status'),
                  deadline: g('deadline') ? local(g('deadline')) : undefined,
                }),
              )}
            >
              <label>
                {tr('documentRequest')}
                <select required value={type} onChange={(e) => setType(e.target.value)}>
                  <option value="">{tr('selectType')}</option>
                  {state.requests.map((r: any) => (
                    <option key={r.id} value={r.id}>
                      {r.name} {labels[r.status] ? tr(labels[r.status]) : ''}
                    </option>
                  ))}
                </select>
              </label>
              {doc && (
                <>
                  <label>
                    {tr('nextStep')}
                    <select key={type} name="status" required>
                      {doc.next.map((k: string) => (
                        <option key={k} value={k}>
                          {labels[k] ? tr(labels[k]) : k}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {tr('localAlert')}
                    <input name="deadline" type="datetime-local" />
                  </label>
                  <button>{tr('updateRequest')}</button>
                </>
              )}
            </form>
          )}
          {state.visits && (
            <>
              <p>
                {tr('appointments')} ({state.visits.length})
              </p>
              {state.visits.map((v: any) => (
                <p key={v.id}>
                  {fmt(v.startsAt)} ·{' '}
                  {appointmentName(v.type, state.types?.find((item: any) => item.code === v.type)?.label)} ·{' '}
                  {appointmentStatus(v.status)}
                </p>
              ))}
            </>
          )}
          {state.types && (
            <form
              onSubmit={submit((g) =>
                run('appointment', {
                  applicant: id,
                  type: g('visit'),
                  at: local(g('at')),
                  key: crypto.randomUUID(),
                }),
              )}
            >
              <label>
                {tr('type')}
                <select required name="visit">
                  {state.types.map((t: any) => (
                    <option key={t.code} value={t.code}>
                      {appointmentName(t.code, t.label)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr('localAppointment')}
                <input required name="at" type="datetime-local" />
              </label>
              <button>{tr('addAppointment')}</button>
              <small>{tr('oneDay')}</small>
            </form>
          )}
          {!!state.cycles?.length && (
            <form
              onSubmit={submit((g) => {
                const { assignment, previous, target } = state.cycles[Number(g('cycle'))];
                run('reopen', { assignment, previous, target, reason: g('reason') });
              })}
            >
              <label>
                {tr('reopen')}
                <select name="cycle" required>
                  {state.cycles.map((r: any, i: number) => (
                    <option key={i} value={i}>
                      {r.workflow} · {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr('reopenReason')}
                <input required minLength={5} maxLength={500} name="reason" />
              </label>
              <button>{tr('approval')}</button>
            </form>
          )}
          {scope === 'note' && (
            <>
              <p>{alarm ? tr('currentReminder') + ' ' + fmt(alarm.due_at) : tr('chooseTime')}</p>
              <form
                onSubmit={submit((g) =>
                  run('schedule', {
                    note: id,
                    due: local(g('due')),
                    repeat: g('repeat'),
                    days: g('repeat') === 'CUSTOM' ? Number(g('days')) : undefined,
                    end: g('end') ? local(g('end')) : undefined,
                    previous: alarm?.id,
                    previousDue: alarm?.due_at,
                  }),
                )}
              >
                <label>
                  {tr('when')}
                  <input name="due" required type="datetime-local" />
                </label>
                <label>
                  {tr('recurrence')}
                  <select name="repeat">
                    <option value="DAILY">{tr('daily')}</option>
                    <option value="WEEKLY">{tr('weekly')}</option>
                    <option value="MONTHLY">{tr('monthly')}</option>
                    <option value="CUSTOM">{tr('customDays')}</option>
                  </select>
                </label>
                <label>
                  {tr('interval')}
                  <input name="days" type="number" min="1" max="365" defaultValue="1" />
                </label>
                <label>
                  {tr('end')}
                  <input name="end" type="datetime-local" />
                </label>
                <button>{alarm ? tr('editReminder') : tr('saveReminder')}</button>
                {alarm && (
                  <button
                    type="button"
                    onClick={() => run('respond', { id: alarm.id, due: alarm.due_at, action: 'STOP' })}
                  >
                    {tr('stopRepeating')}
                  </button>
                )}
              </form>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
