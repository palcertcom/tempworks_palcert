/**
 * Phase 6 (TW-020 / BD-35) — the appointments of one person's lifecycle on
 * the candidate / applicant and employee profiles, with the person's visa
 * appointment dates shown read-only and identified as coming from the visa
 * record (they are never written or synchronised from here). No calendar,
 * no recurrence, no external calendar integration.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import {
  appointmentsApi, isApiError, type Appointment, type AppointmentOwnerType, type VisaAppointmentEntry,
} from '../../services/api';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Bell, CalendarClock, CalendarPlus, Check, History, MapPin, Pencil, Plane, XCircle } from 'lucide-react';
import {
  APPOINTMENT_STATUS_STYLES, AppointmentCancelDialog, AppointmentFormDialog, AppointmentHistoryDialog, appointmentUserName,
} from './AppointmentDialogs';

export function AppointmentReminderBadge({ a }: { a: Appointment }) {
  const { t } = useTranslation('pages');
  if (!a.reminder) return null;
  const r = a.reminder;
  return (
    <Badge variant="outline" className="bg-sky-50 text-sky-800 border-sky-200 gap-1" data-testid="appointment-reminder">
      <Bell className="w-3 h-3" />
      <span dir="ltr">{r.localDate} {r.localTime}</span>
      <span>· {t(`appointments.reminderState.${r.state}`)}</span>
      {r.state === 'SUPPRESSED' && r.suppressedReason && (
        <span>({t(`appointments.suppressedReason.${r.suppressedReason}`, { defaultValue: r.suppressedReason })})</span>
      )}
    </Badge>
  );
}

export function useAppointmentActions(onChanged: () => void) {
  const { t } = useTranslation('pages');
  const complete = async (a: Appointment) => {
    try { await appointmentsApi.complete(a.id, a.version); toast.success(t('appointments.completed')); onChanged(); }
    catch (e) { toast.error(isApiError(e) ? e.message : t('appointments.saveFailed')); }
  };
  return { complete };
}

interface Props { ownerType: AppointmentOwnerType; ownerId: string }

export function ProfileAppointments({ ownerType, ownerId }: Props) {
  const { t, i18n } = useTranslation('pages');
  const [rows, setRows] = useState<Appointment[] | null>(null);
  const [visas, setVisas] = useState<VisaAppointmentEntry[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [denied, setDenied] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [cancelling, setCancelling] = useState<Appointment | null>(null);
  const [historyOf, setHistoryOf] = useState<Appointment | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await appointmentsApi.forPerson(ownerType, ownerId);
      setRows(res.appointments); setVisas(res.visaAppointments); setCanCreate(res.canCreate);
    } catch (e) {
      setRows([]);
      if (isApiError(e) && e.code === 'APPOINTMENT.NOT_PERMITTED') { setDenied(true); return; }
      toast.error(isApiError(e) ? e.message : t('appointments.loadFailed'));
    }
  }, [ownerType, ownerId, t]);
  useEffect(() => { void load(); }, [load]);
  const { complete } = useAppointmentActions(load);

  return (
    <Card data-testid="profile-appointments">
      <CardHeader className="flex flex-row items-center gap-2 space-y-0">
        <CardTitle className="text-base inline-flex items-center gap-2"><CalendarClock className="w-4 h-4" />{t('appointments.title')}</CardTitle>
        {canCreate && (
          <Button size="sm" className="ms-auto" onClick={() => { setEditing(null); setFormOpen(true); }} data-testid="appointment-add">
            <CalendarPlus className="w-4 h-4 me-1" />{t('appointments.add')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {denied ? (
          <p className="text-sm text-muted-foreground" data-testid="appointments-denied">{t('appointments.notPermitted')}</p>
        ) : rows === null ? (
          <p className="text-sm text-muted-foreground">…</p>
        ) : rows.length === 0 && visas.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="appointments-empty">{t('appointments.empty')}</p>
        ) : null}
        {(rows ?? []).map((a) => (
          <div key={a.id} className="rounded border p-2 text-sm space-y-1" data-testid="appointment-row">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t(`appointments.types.${a.type}`, { defaultValue: a.type })}</span>
              {a.typeDetail && <span className="text-muted-foreground">— {a.typeDetail}</span>}
              <Badge variant="outline" className={APPOINTMENT_STATUS_STYLES[a.status]} data-testid="appointment-status">{t(`appointments.status.${a.status}`)}</Badge>
              {a.overdue && <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200">{t('appointments.overdue')}</Badge>}
              {a.convertedAt && <Badge variant="outline" className="bg-violet-50 text-violet-700 border-violet-200">{t('appointments.fromCandidate')}</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 text-foreground" dir="ltr"><CalendarClock className="w-3 h-3" />{a.localDate} {a.localTime} ({a.timeZone})</span>
              {a.location && <span className="inline-flex items-center gap-1"><MapPin className="w-3 h-3" />{a.location}</span>}
              <span>{t('appointments.responsibleIs', { name: appointmentUserName(a.responsible) })}</span>
              <AppointmentReminderBadge a={a} />
            </div>
            {a.notes && <p className="text-xs whitespace-pre-wrap">{a.notes}</p>}
            {a.status === 'CANCELLED' && a.cancelReason && <p className="text-xs italic text-muted-foreground">{t('appointments.cancelledBecause', { reason: a.cancelReason })}</p>}
            <div className="flex flex-wrap justify-end gap-1">
              {a.canEdit && (
                <>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => complete(a)} data-testid="appointment-complete">
                    <Check className="w-3 h-3 me-1" />{t('appointments.complete')}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => { setEditing(a); setFormOpen(true); }} data-testid="appointment-edit">
                    <Pencil className="w-3 h-3 me-1" />{t('appointments.edit')}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-500 hover:text-red-700" onClick={() => setCancelling(a)} data-testid="appointment-cancel">
                    <XCircle className="w-3 h-3 me-1" />{t('appointments.cancelAppointment')}
                  </Button>
                </>
              )}
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setHistoryOf(a)} data-testid="appointment-history">
                <History className="w-3 h-3 me-1" />{t('appointments.history')}
              </Button>
            </div>
          </div>
        ))}
        {visas.length > 0 && (
          <div className="pt-2 space-y-1" data-testid="visa-appointments">
            <p className="text-xs font-medium text-muted-foreground">{t('appointments.visaSection')}</p>
            {visas.map((v) => (
              <div key={v.visaId} className="flex flex-wrap items-center gap-2 text-xs rounded bg-muted/40 px-2 py-1" data-testid="visa-appointment-row">
                <Plane className="w-3 h-3" />
                <span dir="ltr">{new Date(v.appointmentDate).toLocaleString(i18n.language, { timeZone: 'Europe/Bratislava' })}</span>
                <span>{v.visaType}</span>
                {v.embassy && <span className="text-muted-foreground">{v.embassy}</span>}
                <Badge variant="outline" className="ms-auto">{t('appointments.fromVisaRecord')}</Badge>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      <AppointmentFormDialog open={formOpen} onClose={() => setFormOpen(false)} ownerType={ownerType} ownerId={ownerId} editing={editing} onSaved={load} />
      <AppointmentCancelDialog appointment={cancelling} onClose={() => setCancelling(null)} onDone={load} />
      <AppointmentHistoryDialog appointment={historyOf} onClose={() => setHistoryOf(null)} />
    </Card>
  );
}
