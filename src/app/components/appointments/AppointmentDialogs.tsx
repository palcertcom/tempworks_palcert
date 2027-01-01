/**
 * Phase 6 (TW-020 / BD-35) — appointment dialogs shared by the profile
 * section and the appointment list: create / edit (reschedule, reassign,
 * reminder), cancel, history.
 *
 * Every time is a Europe/Bratislava wall-clock time; on the autumn DST
 * change a time that occurs twice asks which occurrence is meant. A create
 * carries a client key generated when the dialog opens, so a retried or
 * double-submitted save makes one appointment. The server decides every
 * permission and the eligible responsible users.
 */
import { PausedJobsNotice } from '../ao/PausedJobsNotice';
import { aoLab } from '../ao/ScreenTools';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import {
  appointmentsApi, isApiError,
  type Appointment, type AppointmentEvent, type AppointmentOwnerType, type AppointmentUser, type ReminderDisambiguation,
} from '../../services/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DateInput } from '../ui/date-input';
import { Textarea } from '../ui/textarea';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

export const APPOINTMENT_ZONE = 'Europe/Bratislava';
export const APPOINTMENT_TYPE_CODES = [
  'MEDICAL_EXAMINATION', 'POLICE_REGISTRATION', 'VISA_APPOINTMENT', 'EMBASSY', 'INTERVIEW', 'TRAINING', 'DOCUMENT_SUBMISSION', 'OTHER',
];

export const APPOINTMENT_STATUS_STYLES: Record<string, string> = {
  SCHEDULED: 'bg-blue-50 text-blue-700 border-blue-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CANCELLED: 'bg-zinc-100 text-zinc-600 border-zinc-300',
};

export function appointmentUserName(u: AppointmentUser | null | undefined): string {
  if (!u) return '—';
  return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || '—';
}

function newKey(): string {
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

type Draft = {
  type: string; typeDetail: string; date: string; time: string; disambiguation: ReminderDisambiguation | '';
  location: string; notes: string; responsibleUserId: string;
  reminderOn: boolean; reminderDate: string; reminderTime: string; reminderDisambiguation: ReminderDisambiguation | '';
};

const emptyDraft = (): Draft => ({
  type: '', typeDetail: '', date: '', time: '09:00', disambiguation: '', location: '', notes: '', responsibleUserId: '',
  reminderOn: false, reminderDate: '', reminderTime: '08:00', reminderDisambiguation: '',
});

interface FormProps {
  open: boolean;
  onClose: () => void;
  /** The person (for create, and for the responsible-user options). */
  ownerType: AppointmentOwnerType;
  ownerId: string;
  /** Edit this appointment; absent: create. */
  editing?: Appointment | null;
  onSaved: () => void;
}

export function AppointmentFormDialog({ open, onClose, ownerType, ownerId, editing, onSaved }: FormProps) {
  const { t } = useTranslation('pages');
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [ambiguous, setAmbiguous] = useState<{ start: boolean; reminder: boolean }>({ start: false, reminder: false });
  const [options, setOptions] = useState<AppointmentUser[] | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useMemo(() => (open ? newKey() : ''), [open]);

  useEffect(() => {
    if (!open) return;
    setAmbiguous({ start: false, reminder: false });
    if (editing) {
      setDraft({
        type: editing.type, typeDetail: editing.typeDetail ?? '', date: editing.localDate, time: editing.localTime, disambiguation: '',
        location: editing.location ?? '', notes: editing.notes ?? '', responsibleUserId: editing.responsible?.id ?? '',
        reminderOn: !!editing.reminder, reminderDate: editing.reminder?.localDate ?? '', reminderTime: editing.reminder?.localTime ?? '08:00',
        reminderDisambiguation: '',
      });
    } else {
      setDraft(emptyDraft());
    }
  }, [open, editing, ownerType, ownerId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setOptions(null);
    appointmentsApi.responsibleOptions(ownerType, ownerId)
      .then(rows => { if (active) setOptions(rows); })
      .catch((e) => { if (!active) return; setOptions([]); toast.error(isApiError(e) ? e.message : t('appointments.loadFailed')); });
    return () => { active = false; };
  }, [open, ownerType, ownerId, t]);

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    if (!draft.type || !draft.date || !draft.time || !draft.responsibleUserId) { toast.error(t('appointments.required')); return; }
    if (draft.reminderOn && (!draft.reminderDate || !draft.reminderTime)) { toast.error(t('appointments.reminderRequired')); return; }
    setBusy(true);
    try {
      const disambiguation = draft.disambiguation || undefined;
      const reminderDisambiguation = draft.reminderDisambiguation || undefined;
      if (editing) {
        const timeChanged = draft.date !== editing.localDate || draft.time !== editing.localTime;
        const reminderChanged = draft.reminderOn
          ? (draft.reminderDate !== editing.reminder?.localDate || draft.reminderTime !== editing.reminder?.localTime)
          : !!editing.reminder;
        await appointmentsApi.update(editing.id, {
          version: editing.version,
          ...(draft.type !== editing.type ? { type: draft.type } : {}),
          ...(draft.typeDetail !== (editing.typeDetail ?? '') ? { typeDetail: draft.typeDetail.trim() || null } : {}),
          ...(draft.location !== (editing.location ?? '') ? { location: draft.location.trim() || null } : {}),
          ...(draft.notes !== (editing.notes ?? '') ? { notes: draft.notes.trim() || null } : {}),
          ...(timeChanged ? { date: draft.date, time: draft.time, disambiguation } : {}),
          ...(draft.responsibleUserId !== editing.responsible?.id ? { responsibleUserId: draft.responsibleUserId } : {}),
          ...(reminderChanged
            ? (draft.reminderOn ? { reminderDate: draft.reminderDate, reminderTime: draft.reminderTime, reminderDisambiguation } : { clearReminder: true })
            : {}),
        });
        toast.success(t('appointments.updated'));
      } else {
        await appointmentsApi.create({
          ownerType, ownerId, idempotencyKey: key,
          type: draft.type, typeDetail: draft.typeDetail.trim() || undefined, date: draft.date, time: draft.time, disambiguation,
          location: draft.location.trim() || undefined, notes: draft.notes.trim() || undefined, responsibleUserId: draft.responsibleUserId,
          ...(draft.reminderOn ? { reminderDate: draft.reminderDate, reminderTime: draft.reminderTime, reminderDisambiguation } : {}),
        });
        toast.success(t('appointments.created'));
      }
      onClose();
      onSaved();
    } catch (e) {
      // The autumn DST change: the time exists twice — ask which one.
      if (isApiError(e) && e.code === 'APPOINTMENT.TIME_AMBIGUOUS') setAmbiguous((a) => ({ ...a, start: true }));
      if (isApiError(e) && e.code === 'APPOINTMENT.REMINDER_TIME_AMBIGUOUS') setAmbiguous((a) => ({ ...a, reminder: true }));
      toast.error(isApiError(e) ? e.message : t('appointments.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const ambiguityPicker = (value: ReminderDisambiguation | '', onChange: (v: ReminderDisambiguation) => void, testId: string) => (
    <div className="space-y-1.5" data-testid={testId}>
      <p className="text-xs text-amber-800">{t('appointments.ambiguousHint')}</p>
      <Select value={value || undefined} onValueChange={(v) => onChange(v as ReminderDisambiguation)}>
        <SelectTrigger><SelectValue placeholder={t('appointments.ambiguousPlaceholder')} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="EARLIER">{t('appointments.earlier')}</SelectItem>
          <SelectItem value="LATER">{t('appointments.later')}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{editing ? t('appointments.editTitle') : t('appointments.addTitle')}</DialogTitle></DialogHeader>
        <div className="space-y-3 py-2 text-sm" data-testid="appointment-form">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('appointments.type')}</Label>
              <Select value={draft.type || undefined} onValueChange={(v) => set({ type: v })}>
                <SelectTrigger data-testid="appointment-type"><SelectValue placeholder={t('appointments.typePlaceholder')} /></SelectTrigger>
                <SelectContent>
                  {APPOINTMENT_TYPE_CODES.map((c) => <SelectItem key={c} value={c}>{t(`appointments.types.${c}`)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="appointment-type-detail">{t('appointments.typeDetail')}</Label>
              <Input id="appointment-type-detail" maxLength={120} value={draft.typeDetail} onChange={(e) => set({ typeDetail: e.target.value })} data-testid="appointment-type-detail" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="appointment-date">{t('appointments.date')}</Label>
              <DateInput id="appointment-date" dir="ltr" value={draft.date} data-testid="appointment-date"
                onChange={(e) => { set({ date: e.target.value, disambiguation: '' }); setAmbiguous((a) => ({ ...a, start: false })); }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="appointment-time">{t('appointments.time')}</Label>
              <Input id="appointment-time" type="time" step={60} dir="ltr" value={draft.time} data-testid="appointment-time"
                onChange={(e) => { set({ time: e.target.value, disambiguation: '' }); setAmbiguous((a) => ({ ...a, start: false })); }} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground" data-testid="appointment-zone">{t('appointments.timeZoneHint', { zone: APPOINTMENT_ZONE })}</p>
          {ambiguous.start && ambiguityPicker(draft.disambiguation, (v) => set({ disambiguation: v }), 'appointment-ambiguous')}
          <div className="space-y-1.5">
            <Label htmlFor="appointment-location">{t('appointments.location')}</Label>
            <Input id="appointment-location" maxLength={200} value={draft.location} onChange={(e) => set({ location: e.target.value })} data-testid="appointment-location" />
          </div>
          <div className="space-y-1.5">
            <Label>{t('appointments.responsible')}</Label>
            <Select value={draft.responsibleUserId || undefined} onValueChange={(v) => set({ responsibleUserId: v })}>
              <SelectTrigger data-testid="appointment-responsible"><SelectValue placeholder={t('appointments.responsiblePlaceholder')} /></SelectTrigger>
              <SelectContent>
                {editing?.responsible && !(options ?? []).some((u) => u.id === editing.responsible!.id) && (
                  <SelectItem value={editing.responsible.id}>{appointmentUserName(editing.responsible)}</SelectItem>
                )}
                {(options ?? []).map((u) => <SelectItem key={u.id} value={u.id}>{appointmentUserName(u)}</SelectItem>)}
              </SelectContent>
            </Select>
            {options && options.length === 0 && <p className="text-xs text-muted-foreground">{t('appointments.noResponsible')}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appointment-notes">{t('appointments.notes')}</Label>
            <Textarea id="appointment-notes" rows={3} maxLength={2000} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} data-testid="appointment-notes" />
          </div>
          <div className="rounded border p-2 space-y-2">
            <div className="flex items-center gap-2">
              <Switch id="appointment-reminder-on" checked={draft.reminderOn} onCheckedChange={(v) => set({ reminderOn: !!v })} data-testid="appointment-reminder-on" />
              <Label htmlFor="appointment-reminder-on">{t('appointments.reminder')}</Label>
            </div>
            {draft.reminderOn && <PausedJobsNotice jobs={['appointmentReminders']} hint="savedOnly" />}
            {draft.reminderOn && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="appointment-reminder-date">{t('appointments.reminderDate')}</Label>
                    <DateInput id="appointment-reminder-date" dir="ltr" value={draft.reminderDate} data-testid="appointment-reminder-date"
                      onChange={(e) => { set({ reminderDate: e.target.value, reminderDisambiguation: '' }); setAmbiguous((a) => ({ ...a, reminder: false })); }} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="appointment-reminder-time">{t('appointments.reminderTime')}</Label>
                    <Input id="appointment-reminder-time" type="time" step={60} dir="ltr" value={draft.reminderTime} data-testid="appointment-reminder-time"
                      onChange={(e) => { set({ reminderTime: e.target.value, reminderDisambiguation: '' }); setAmbiguous((a) => ({ ...a, reminder: false })); }} />
                  </div>
                </div>
                {/* AO-1 sends no reminder (FX5): the notice above says so instead. */}
                {!aoLab() && <p className="text-xs text-muted-foreground" data-testid="appointment-reminder-hint">{t('appointments.reminderHint')}</p>}
                {ambiguous.reminder && ambiguityPicker(draft.reminderDisambiguation, (v) => set({ reminderDisambiguation: v }), 'appointment-reminder-ambiguous')}
              </>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('appointments.close')}</Button>
          <Button onClick={save} disabled={busy} data-testid="appointment-save">{t('appointments.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AppointmentCancelDialog({ appointment, onClose, onDone }: { appointment: Appointment | null; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('pages');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setReason(''); }, [appointment]);
  const confirm = async () => {
    if (!appointment) return;
    setBusy(true);
    try {
      await appointmentsApi.cancel(appointment.id, { reason: reason.trim() || undefined, version: appointment.version });
      toast.success(t('appointments.cancelled'));
      onClose();
      onDone();
    } catch (e) { toast.error(isApiError(e) ? e.message : t('appointments.saveFailed')); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!appointment} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{t('appointments.cancelTitle')}</DialogTitle></DialogHeader>
        <div className="space-y-1.5 py-2 text-sm">
          <p className="text-xs text-muted-foreground">{t('appointments.cancelHint')}</p>
          <Label htmlFor="appointment-cancel-reason">{t('appointments.cancelReason')}</Label>
          <Textarea id="appointment-cancel-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('appointments.keep')}</Button>
          <Button variant="destructive" onClick={confirm} disabled={busy} data-testid="appointment-cancel-confirm">{t('appointments.cancelAppointment')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AppointmentHistoryDialog({ appointment, onClose }: { appointment: Appointment | null; onClose: () => void }) {
  const { t, i18n } = useTranslation('pages');
  const [events, setEvents] = useState<AppointmentEvent[] | null>(null);
  useEffect(() => {
    if (!appointment) return;
    setEvents(null);
    appointmentsApi.history(appointment.id)
      .then(setEvents)
      .catch((e) => { setEvents([]); toast.error(isApiError(e) ? e.message : t('appointments.loadFailed')); });
  }, [appointment, t]);
  return (
    <Dialog open={!!appointment} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{t('appointments.historyTitle')}</DialogTitle></DialogHeader>
        <div className="py-2 text-sm" data-testid="appointment-history-list">
          {events === null ? (
            <p className="text-muted-foreground">…</p>
          ) : events.length === 0 ? (
            <p className="text-muted-foreground">{t('appointments.historyEmpty')}</p>
          ) : (
            <ul className="space-y-1.5">
              {events.map((e) => (
                <li key={e.id} className="flex flex-wrap gap-2 text-xs border-b pb-1">
                  <span className="font-medium">{t(`appointments.action.${e.action}`)}</span>
                  <span className="text-muted-foreground">{e.actor ? appointmentUserName(e.actor) : t('appointments.systemActor')}</span>
                  {e.action === 'RESCHEDULED' && e.details?.to && (
                    <span dir="ltr">{e.details.from?.localDate} {e.details.from?.localTime} → {e.details.to.localDate} {e.details.to.localTime}</span>
                  )}
                  {e.action === 'UPDATED' && Array.isArray(e.details?.fields) && e.details!.fields.length > 0 && (
                    <span>{e.details!.fields.map((f: string) => t(`appointments.field.${f}`, { defaultValue: f })).join(i18n.dir() === 'rtl' ? '، ' : ', ')}</span>
                  )}
                  {e.action === 'UPDATED' && e.details?.reminder && (
                    <span>{t('appointments.reminderChanged')}</span>
                  )}
                  {e.action === 'REMINDER_SUPPRESSED' && e.details?.reason && (
                    <span>{t(`appointments.suppressedReason.${e.details.reason}`, { defaultValue: String(e.details.reason) })}</span>
                  )}
                  {e.action === 'CANCELLED' && e.details?.reason && <span className="italic">{String(e.details.reason)}</span>}
                  <span className="text-muted-foreground ms-auto" dir="ltr">{new Date(e.createdAt).toLocaleString(i18n.language)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t('appointments.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
