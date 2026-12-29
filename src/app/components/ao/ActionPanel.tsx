import { useState } from 'react';
import { apiFetch } from '../../services/api';
import { CompanyTools } from './CompanyTools';
import type { Props } from './ScreenTools';
const post = (action: string, data: object = {}) =>
  apiFetch('/company-tools/' + action, { method: 'POST', body: JSON.stringify({ data }) });
const titles = {
  employee: 'طلبات الوثائق والعقود والتصنيف',
  applicant: 'المواعيد والوثائق ومراحل الطلب',
  agency: 'وصول الوكالة للمواعيد',
  document: 'الاحتفاظ والتنبيهات',
  note: 'تذكير متكرر',
  settings: 'سياسات الشركة',
  type: 'إعدادات هذا النوع',
  finance: 'استيراد دفعة مالية',
  inbox: 'التذكيرات القادمة',
  appointments: 'تخصيص المواعيد',
};
const labels: Record<string, string> = {
  REQUESTED: 'طلب الوثيقة',
  APPLIED: 'تم التقديم',
  IN_PROGRESS: 'قيد المعالجة',
  RECEIVED: 'تم الاستلام',
  CANCELLED: 'إلغاء الطلب',
};
const fmt = (iso: string) => new Date(iso).toLocaleString('ar-EG-u-nu-latn');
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
  const [opened, setOpened] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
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
            if (e.status !== 403) throw e;
          }
        }),
      );
      if (!Object.keys(next).length) throw Error();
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
        setMessage('تعذر عرض المراجعة. تحقق من الصلاحيات.');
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
          window.alert('حُذف السجل وأُدرج الملف في قائمة الإزالة المؤجلة.');
          window.location.replace('/dashboard/documents');
          return;
        }
      }
      await load();
      setOpened(true);
      setMessage(action ? 'تم الحفظ.' : '');
    } catch (e: any) {
      setMessage(
        committed
          ? 'تم الحفظ. أعد فتح القسم لتحديث العرض.'
          : e.status === 409
            ? 'تغيّرت البيانات أو لم تكتمل الشروط. أعد فتح القسم.'
            : e.status === 403
              ? 'لا تملك صلاحية تنفيذ الإجراء.'
              : 'تعذّر تنفيذ الطلب. راجع البيانات وحاول مجددًا.',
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
      setMessage('راجع التاريخ والوقت المحلي.');
    }
  };
  const doc = state.requests?.find((r: any) => r.id === type);
  const alarm = state.series;
  return (
    <section dir="rtl" data-ao={scope} className="twAdd">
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
        {titles[scope]}
      </button>
      <output aria-live="polite">{busy ? 'جارٍ التنفيذ…' : message}</output>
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
                مراجعة ملكية السجلات
              </button>
              {state.review && (
                <p>
                  سجلات تحتاج إلى مراجعة في الشركة الحالية · سير العمل {state.review.workflow} · الوثائق{' '}
                  {state.review.documents}. لا يُعدّل هذا الفحص أي سجل.
                </p>
              )}
            </article>
          )}
          {state.setting && (
            <article>
              تُعرض مواعيد مرشحي هذه الوكالة فقط.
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
                {state.setting.value ? 'إيقاف الوصول' : 'السماح بالعرض'}
              </button>
            </article>
          )}
          {state.retention && (
            <article>
              <div>
                <p>
                  {state.retention.hold ? 'تعليق قانوني ساري' : 'لا يوجد تعليق قانوني'} · {state.retention.mayDestroy ? 'مؤهل للحذف النهائي' : 'الإتلاف غير متاح'}
                </p>
                <p>
                  مدة الاحتفاظ بالأيام {state.retention.days ?? 'غير محددة'}{' '}
                  {state.retention.reviewAt && ' · المراجعة ' + fmt(state.retention.reviewAt)}
                </p>
                <p>
                  أيام التنبيه قبل الانتهاء {state.expiry.days.join('، ')} ·{' '}
                  {state.expiry.due ? 'تنبيه مستحق' : 'لا تنبيه مستحق'}
                </p>
              </div>
              {admin && state.retention.mayDestroy && (
                <form key={state.retention.version} onSubmit={submit((get) => {
                  if (get('reason').trim().length < 8) return setMessage('اكتب سبباً من 8 أحرف على الأقل.');
                  if (window.confirm('حذف سجل هذه الوثيقة نهائياً وإدراج ملفها للإزالة؟ لا يمكن التراجع عن هذا الإجراء.'))
                    run('purge-archive', {document:id,reason:get('reason'),confirmation:get('confirmation'),version:state.retention.version});
                })}>
                  <label>سبب الحذف النهائي<input name="reason" minLength={8} maxLength={300} required /></label>
                  <label>للتأكيد اكتب DELETE<input autoComplete="off" name="confirmation" dir="ltr" pattern="DELETE" required /></label>
                  <button type="submit" style={{background:'#a51e29'}}>حذف الوثيقة نهائياً</button>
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
                  {state.retention.hold ? 'رفع التعليق' : 'فرض تعليق قانوني'}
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
                الفئة الوظيفية الحالية ·{' '}
                {state.catalog.find((i: any) => i.code === state.category.value && i.kind === 'JOB')?.label ??
                  'غير محددة'}
                <select name="job" required defaultValue="">
                  <option value="">اختر فئة نشطة</option>
                  {state.catalog
                    .filter((i: any) => i.kind === 'JOB' && i.active)
                    .map((i: any) => (
                      <option key={i.code} value={i.code}>
                        {i.label}
                      </option>
                    ))}
                </select>
              </label>
              <button>إسناد الفئة</button>
            </form>
          )}
          {state.contracts?.map((c: any) => (
            <div key={c.id}>
              <p>
                العقد بتاريخ {fmt(c.startDate)} ·{' '}
                {c.linkUnavailable
                  ? 'الرابط غير متاح'
                  : c.needsContract || c.needsTermination
                    ? 'مرفقات ناقصة'
                    : 'لا توجد مرفقات ناقصة'}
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
                        {kind === 'CONTRACT' ? 'وثيقة العقد' : 'وثيقة الإنهاء'}
                        <select name="file" required defaultValue="">
                          <option value="">اختر وثيقة موثّقة</option>
                          {state.files.map((f: any) => (
                            <option key={f.id} value={f.id}>
                              {f.type} · {f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <input name="review" type="checkbox" required />
                        تأكدت من تطابق الوثيقة والعقد
                      </label>
                      <button>تأكيد الربط</button>
                    </form>
                  ) : (
                    <p key={kind}>لا توجد وثيقة موثقة متاحة للربط.</p>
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
                طلب وثيقة
                <select required value={type} onChange={(e) => setType(e.target.value)}>
                  <option value="">اختر النوع</option>
                  {state.requests.map((r: any) => (
                    <option key={r.id} value={r.id}>
                      {r.name} {labels[r.status] ?? ''}
                    </option>
                  ))}
                </select>
              </label>
              {doc && (
                <>
                  <label>
                    الخطوة التالية
                    <select key={type} name="status" required>
                      {doc.next.map((k: string) => (
                        <option key={k} value={k}>
                          {labels[k]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    موعد التنبيه المحلي
                    <input name="deadline" type="datetime-local" />
                  </label>
                  <button>تحديث الطلب</button>
                </>
              )}
            </form>
          )}
          {state.visits && (
            <>
              <p>المواعيد المسجلة ({state.visits.length})</p>
              {state.visits.map((v: any) => (
                <p key={v.id}>
                  {fmt(v.startsAt)} · {v.type} · {v.status}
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
                نوع الموعد
                <select required name="visit">
                  {state.types.map((t: any) => (
                    <option key={t.code} value={t.code}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                وقت الموعد المحلي
                <input required name="at" type="datetime-local" />
              </label>
              <button>إضافة موعد</button>
              <small>تذكير قبل 24 ساعة</small>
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
                إعادة فتح مرحلة
                <select name="cycle" required>
                  {state.cycles.map((r: any, i: number) => (
                    <option key={i} value={i}>
                      {r.workflow} · {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                سبب الرجوع
                <input required minLength={5} maxLength={500} name="reason" />
              </label>
              <button>بدء دورة موافقات جديدة</button>
            </form>
          )}
          {scope === 'note' && (
            <>
              <p>{alarm ? 'التذكير الحالي ' + fmt(alarm.due_at) : 'اختر وقت التذكير حسب توقيت جهازك.'}</p>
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
                  الموعد
                  <input name="due" required type="datetime-local" />
                </label>
                <label>
                  التكرار
                  <select name="repeat">
                    <option value="DAILY">يومي</option>
                    <option value="WEEKLY">أسبوعي</option>
                    <option value="MONTHLY">شهري</option>
                    <option value="CUSTOM">عدد أيام مخصص</option>
                  </select>
                </label>
                <label>
                  الفاصل المخصص
                  <input name="days" type="number" min="1" max="365" defaultValue="1" />
                </label>
                <label>
                  نهاية اختيارية
                  <input name="end" type="datetime-local" />
                </label>
                <button>{alarm ? 'تعديل التذكير' : 'حفظ التذكير'}</button>
                {alarm && (
                  <button
                    type="button"
                    onClick={() => run('respond', { id: alarm.id, due: alarm.due_at, action: 'STOP' })}
                  >
                    إيقاف التكرار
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
