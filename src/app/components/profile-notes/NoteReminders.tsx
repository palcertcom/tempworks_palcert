/**
 * Phase 6 (TW-019 / BD-34) — the reminders of one note.
 *
 * One assignee per reminder, one Europe/Bratislava date and time, no
 * recurrence. The server decides every permission (canManage / canComplete
 * per reminder; creating needs the right to change notes on the profile) and
 * the eligible assignees (users who can see the note). The reminder never
 * carries the note text; delivery follows the assignee's notification
 * settings.
 */
import { PausedJobsNotice } from '../ao/PausedJobsNotice';
import { aoLab } from '../ao/ScreenTools';
import { formatAuditTime } from '../../../i18n/formatters';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import {
  noteRemindersApi, isApiError,
  type NoteReminder, type NoteReminderEvent, type NoteReminderUser, type ReminderDisambiguation,
} from '../../services/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DateInput } from '../ui/date-input';
import { Textarea } from '../ui/textarea';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Bell, BellPlus, Check, CalendarClock, History, XCircle } from 'lucide-react';

const STATUS_STYLES: Record<string, string> = {
  SCHEDULED: 'bg-blue-50 text-blue-700 border-blue-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CANCELLED: 'bg-zinc-100 text-zinc-600 border-zinc-300',
};

const ZONE = 'Europe/Bratislava';

function userName(u: NoteReminderUser | null | undefined): string {
  if (!u) return '—';
  return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || '—';
}

interface Props {
  noteId: string;
  reminders: NoteReminder[];
  /** The caller may change notes on this profile (create reminders). */
  canCreate: boolean;
  onChanged: () => void;
}

type Draft = { assigneeId: string; date: string; time: string; disambiguation: ReminderDisambiguation | '' };

export function NoteReminders({ noteId, reminders, canCreate, onChanged }: Props) {
  const { t } = useTranslation('pages');
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<NoteReminder | null>(null);
  const [draft, setDraft] = useState<Draft>({ assigneeId: '', date: '', time: '', disambiguation: '' });
  const [ambiguous, setAmbiguous] = useState(false);
  const [assignees, setAssignees] = useState<NoteReminderUser[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState<NoteReminder | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [historyOf, setHistoryOf] = useState<NoteReminder | null>(null);
  const [history, setHistory] = useState<NoteReminderEvent[] | null>(null);

  const fail = (e: unknown) => toast.error(isApiError(e) ? e.message : t('noteReminders.loadFailed'));

  const loadAssignees = async () => {
    try { setAssignees(await noteRemindersApi.assignees(noteId)); } catch (e) { setAssignees([]); fail(e); }
  };

  const openCreate = () => {
    setEditing(null);
    setDraft({ assigneeId: '', date: '', time: '09:00', disambiguation: '' });
    setAmbiguous(false);
    setEditOpen(true);
    void loadAssignees();
  };

  const openEdit = (r: NoteReminder) => {
    setEditing(r);
    setDraft({ assigneeId: r.assignee?.id ?? '', date: r.localDate, time: r.localTime, disambiguation: '' });
    setAmbiguous(false);
    setEditOpen(true);
    void loadAssignees();
  };

  const save = async () => {
    if (!draft.assigneeId || !draft.date || !draft.time) { toast.error(t('noteReminders.required')); return; }
    setBusy(true);
    try {
      const disambiguation = draft.disambiguation || undefined;
      if (editing) {
        const timeChanged = draft.date !== editing.localDate || draft.time !== editing.localTime;
        await noteRemindersApi.update(editing.id, {
          version: editing.version,
          ...(timeChanged ? { date: draft.date, time: draft.time, disambiguation } : {}),
          ...(draft.assigneeId !== editing.assignee?.id ? { assigneeId: draft.assigneeId } : {}),
        });
        toast.success(t('noteReminders.updated'));
      } else {
        await noteRemindersApi.create(noteId, { assigneeId: draft.assigneeId, date: draft.date, time: draft.time, disambiguation });
        toast.success(t('noteReminders.created'));
      }
      setEditOpen(false);
      onChanged();
    } catch (e) {
      // The autumn DST change: the time exists twice — ask which one.
      if (isApiError(e) && e.code === 'NOTE_REMINDER.TIME_AMBIGUOUS') setAmbiguous(true);
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const complete = async (r: NoteReminder) => {
    try { await noteRemindersApi.complete(r.id, r.version); toast.success(t('noteReminders.completed')); onChanged(); } catch (e) { fail(e); }
  };

  const confirmCancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      await noteRemindersApi.cancel(cancelling.id, { reason: cancelReason.trim() || undefined, version: cancelling.version });
      toast.success(t('noteReminders.cancelled'));
      setCancelling(null);
      onChanged();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const openHistory = async (r: NoteReminder) => {
    setHistoryOf(r);
    setHistory(null);
    try { setHistory(await noteRemindersApi.history(r.id)); } catch (e) { setHistory([]); fail(e); }
  };

  if (!reminders.length && !canCreate) return null;

  return (
    <div className="mt-2 border-t pt-2 space-y-1.5" data-testid="note-reminders">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground inline-flex items-center gap-1">
          <Bell className="w-3 h-3" />{t('noteReminders.title')}
        </span>
        {canCreate && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs ms-auto" onClick={openCreate} data-testid="note-reminder-add">
            <BellPlus className="w-3 h-3 me-1" />{t('noteReminders.add')}
          </Button>
        )}
      </div>
      {reminders.length > 0 && <PausedJobsNotice jobs={['noteReminders']} hint="savedOnly" />}
      {reminders.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2 text-xs bg-muted/40 rounded px-2 py-1" data-testid="note-reminder-row">
          <CalendarClock className="w-3 h-3 shrink-0" />
          <span className="font-medium" dir="ltr">{t('noteReminders.at', { date: r.localDate, time: r.localTime, zone: r.timeZone || ZONE })}</span>
          <span className="text-muted-foreground">{t('noteReminders.assignedTo', { name: userName(r.assignee) })}</span>
          <Badge variant="outline" className={STATUS_STYLES[r.status]} data-testid="note-reminder-status">{t(`noteReminders.status.${r.status}`)}</Badge>
          {r.overdue && !r.deliveredAt && !r.suppressedAt && (
            <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200" data-testid="note-reminder-overdue">{t('noteReminders.overdue')}</Badge>
          )}
          {r.status === 'SCHEDULED' && r.deliveredAt && (
            <Badge variant="outline" className="bg-sky-50 text-sky-700 border-sky-200">{t('noteReminders.delivered')}</Badge>
          )}
          {r.status === 'SCHEDULED' && r.suppressedAt && (
            <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200" data-testid="note-reminder-suppressed">
              {t('noteReminders.suppressed', { reason: t(`noteReminders.suppressedReason.${r.suppressedReason}`, { defaultValue: r.suppressedReason ?? '' }) })}
            </Badge>
          )}
          <span className="ms-auto inline-flex items-center gap-1">
            {r.canComplete && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => complete(r)} data-testid="note-reminder-complete">
                <Check className="w-3 h-3 me-1" />{t('noteReminders.complete')}
              </Button>
            )}
            {r.canManage && (
              <>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => openEdit(r)} data-testid="note-reminder-edit">
                  <CalendarClock className="w-3 h-3 me-1" />{t('noteReminders.reschedule')}
                </Button>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-red-500 hover:text-red-700"
                  onClick={() => { setCancelling(r); setCancelReason(''); }} data-testid="note-reminder-cancel">
                  <XCircle className="w-3 h-3 me-1" />{t('noteReminders.cancelReminder')}
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => openHistory(r)} data-testid="note-reminder-history">
              <History className="w-3 h-3 me-1" />{t('noteReminders.history')}
            </Button>
          </span>
        </div>
      ))}

      {/* Create / reschedule / reassign */}
      <Dialog open={editOpen} onOpenChange={(o) => { if (!o) setEditOpen(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{editing ? t('noteReminders.editTitle') : t('noteReminders.addTitle')}</DialogTitle></DialogHeader>
          <div className="space-y-3 py-2 text-sm">
            <div className="space-y-1.5">
              <Label>{t('noteReminders.assignee')}</Label>
              <Select value={draft.assigneeId || undefined} onValueChange={(v) => setDraft((d) => ({ ...d, assigneeId: v }))}>
                <SelectTrigger data-testid="note-reminder-assignee"><SelectValue placeholder={t('noteReminders.assigneePlaceholder')} /></SelectTrigger>
                <SelectContent>
                  {editing?.assignee && !(assignees ?? []).some((u) => u.id === editing.assignee!.id) && (
                    <SelectItem value={editing.assignee.id}>{userName(editing.assignee)}</SelectItem>
                  )}
                  {(assignees ?? []).map((u) => <SelectItem key={u.id} value={u.id}>{userName(u)}</SelectItem>)}
                </SelectContent>
              </Select>
              {assignees && assignees.length === 0 && <p className="text-xs text-muted-foreground">{t('noteReminders.noAssignees')}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="note-reminder-date">{t('noteReminders.date')}</Label>
                <DateInput id="note-reminder-date" dir="ltr" value={draft.date} data-testid="note-reminder-date"
                  onChange={(e) => { setDraft((d) => ({ ...d, date: e.target.value, disambiguation: '' })); setAmbiguous(false); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="note-reminder-time">{t('noteReminders.time')}</Label>
                <Input id="note-reminder-time" type="time" step={60} dir="ltr" value={draft.time} data-testid="note-reminder-time"
                  onChange={(e) => { setDraft((d) => ({ ...d, time: e.target.value, disambiguation: '' })); setAmbiguous(false); }} />
              </div>
            </div>
            {/* AO-1 sends no reminder (FX5): keep the time zone, drop the promise to send. */}
            <p className="text-xs text-muted-foreground" data-testid="note-reminder-zone">
              {aoLab() ? t('appointments.timeZoneHint', { zone: ZONE }) : t('noteReminders.timeZoneHint', { zone: ZONE })}
            </p>
            <PausedJobsNotice jobs={['noteReminders']} hint="savedOnly" />
            {ambiguous && (
              <div className="space-y-1.5" data-testid="note-reminder-ambiguous">
                <p className="text-xs text-amber-800">{t('noteReminders.ambiguousHint')}</p>
                <Select value={draft.disambiguation || undefined} onValueChange={(v) => setDraft((d) => ({ ...d, disambiguation: v as ReminderDisambiguation }))}>
                  <SelectTrigger><SelectValue placeholder={t('noteReminders.ambiguousPlaceholder')} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="EARLIER">{t('noteReminders.earlier')}</SelectItem>
                    <SelectItem value="LATER">{t('noteReminders.later')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)} disabled={busy}>{t('noteReminders.close')}</Button>
            <Button onClick={save} disabled={busy} data-testid="note-reminder-save">{t('noteReminders.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel */}
      <Dialog open={!!cancelling} onOpenChange={(o) => { if (!o) setCancelling(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{t('noteReminders.cancelTitle')}</DialogTitle></DialogHeader>
          <div className="space-y-1.5 py-2 text-sm">
            <Label htmlFor="note-reminder-cancel-reason">{t('noteReminders.cancelReason')}</Label>
            <Textarea id="note-reminder-cancel-reason" rows={3} maxLength={500} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(null)} disabled={busy}>{t('noteReminders.keep')}</Button>
            <Button variant="destructive" onClick={confirmCancel} disabled={busy} data-testid="note-reminder-cancel-confirm">{t('noteReminders.cancelReminder')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* History */}
      <Dialog open={!!historyOf} onOpenChange={(o) => { if (!o) setHistoryOf(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle>{t('noteReminders.historyTitle')}</DialogTitle></DialogHeader>
          <div className="py-2 text-sm" data-testid="note-reminder-history-list">
            {history === null ? (
              <p className="text-muted-foreground">…</p>
            ) : history.length === 0 ? (
              <p className="text-muted-foreground">{t('noteReminders.historyEmpty')}</p>
            ) : (
              <ul className="space-y-1.5">
                {history.map((e) => (
                  <li key={e.id} className="flex flex-wrap gap-2 text-xs border-b pb-1">
                    <span className="font-medium">{t(`noteReminders.action.${e.action}`)}</span>
                    <span className="text-muted-foreground">{e.actor ? userName(e.actor) : t('noteReminders.systemActor')}</span>
                    {e.action === 'RESCHEDULED' && e.details?.to && (
                      <span dir="ltr">{e.details.from?.localDate} {e.details.from?.localTime} → {e.details.to.localDate} {e.details.to.localTime}</span>
                    )}
                    {e.action === 'SUPPRESSED' && e.details?.reason && (
                      <span>{t(`noteReminders.suppressedReason.${e.details.reason}`, { defaultValue: String(e.details.reason) })}</span>
                    )}
                    {e.action === 'CANCELLED' && e.details?.reason && <span className="italic">{String(e.details.reason)}</span>}
                    <span className="text-muted-foreground ms-auto" dir="ltr">{formatAuditTime(e.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHistoryOf(null)}>{t('noteReminders.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
