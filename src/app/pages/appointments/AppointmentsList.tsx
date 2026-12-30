import { ScreenTools } from '../../components/ao/ScreenTools';
/**
 * Phase 6 (TW-020 / BD-35) — the appointment list of the selected
 * organisation. The server applies the tenant scope and the caller's
 * person-type permissions BEFORE the filters (person name, date range,
 * type, status, responsible user) and before pagination. Appointments are
 * created from the candidate / applicant and employee profiles. No calendar
 * view, no external calendar.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { CalendarClock, Check, ChevronLeft, ChevronRight, History, Pencil, Search, XCircle } from 'lucide-react';
import {
  appointmentsApi, isApiError, type Appointment, type AppointmentListQuery, type AppointmentUser,
} from '../../services/api';
import { Card, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { DateInput } from '../../components/ui/date-input';
import { Label } from '../../components/ui/label';
import { Badge } from '../../components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import {
  APPOINTMENT_STATUS_STYLES, APPOINTMENT_TYPE_CODES, AppointmentCancelDialog, AppointmentFormDialog, AppointmentHistoryDialog,
  appointmentUserName,
} from '../../components/appointments/AppointmentDialogs';
import { AppointmentReminderBadge, useAppointmentActions } from '../../components/appointments/ProfileAppointments';

const ALL = '__all__';
const PAGE_SIZE = 25;

function personPath(a: Appointment): string | null {
  if (!a.person) return null;
  if (a.ownerType === 'EMPLOYEE') return `/dashboard/employees/${a.person.id}`;
  return a.person.isCandidate ? `/dashboard/candidates/${a.person.id}` : `/dashboard/applicants/${a.person.id}`;
}

export function AppointmentsList() {
  const { t } = useTranslation('pages');
  const [filters, setFilters] = useState<AppointmentListQuery>({ status: 'SCHEDULED' });
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Appointment[] | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [responsibles, setResponsibles] = useState<AppointmentUser[]>([]);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [cancelling, setCancelling] = useState<Appointment | null>(null);
  const [historyOf, setHistoryOf] = useState<Appointment | null>(null);

  const requestId = useRef(0);
  const load = useCallback(async () => {
    const current = ++requestId.current;
    try {
      const res = await appointmentsApi.list({ ...filters, page, limit: PAGE_SIZE });
      if (current !== requestId.current) return;
      setRows(res.data); setTotal(res.total); setTotalPages(res.totalPages);
    } catch (e) {
      if (current !== requestId.current) return;
      setRows([]); setTotal(0); setTotalPages(1);
      toast.error(isApiError(e) ? e.message : t('appointments.loadFailed'));
    }
  }, [filters, page, t]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { appointmentsApi.responsibleOptions().then(setResponsibles).catch(() => setResponsibles([])); }, []);
  // Debounced person search.
  useEffect(() => {
    const h = setTimeout(() => { setPage(1); setFilters((f) => ({ ...f, search: searchText.trim() || undefined })); }, 300);
    return () => clearTimeout(h);
  }, [searchText]);
  const { complete } = useAppointmentActions(load);

  const setFilter = (patch: Partial<AppointmentListQuery>) => { setPage(1); setFilters((f) => ({ ...f, ...patch })); };
  const sel = (v: string | undefined) => v ?? ALL;
  const unsel = (v: string) => (v === ALL ? undefined : v);

  return (
    <div className="space-y-6" data-testid="appointments-page">
      <div>
        <h1 className="text-3xl font-semibold text-[#0F172A] inline-flex items-center gap-2"><CalendarClock className="w-7 h-7" />{t('appointments.listTitle')}</h1>
        <p className="text-muted-foreground mt-1">{t('appointments.listSubtitle')}</p>
      </div>
      <ScreenTools scope="appointments" />

      <Card>
        <CardContent className="pt-6 grid gap-3 md:grid-cols-3 lg:grid-cols-6">
          <div className="space-y-1.5 lg:col-span-2">
            <Label htmlFor="appointments-search">{t('appointments.filters.person')}</Label>
            <div className="relative">
              <Search className="w-4 h-4 absolute start-2 top-2.5 text-muted-foreground" />
              <Input id="appointments-search" className="ps-8" value={searchText} onChange={(e) => setSearchText(e.target.value)}
                placeholder={t('appointments.filters.personPlaceholder')} data-testid="appointments-search" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>{t('appointments.filters.type')}</Label>
            <Select value={sel(filters.type)} onValueChange={(v) => setFilter({ type: unsel(v) })}>
              <SelectTrigger data-testid="appointments-filter-type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('appointments.filters.all')}</SelectItem>
                {APPOINTMENT_TYPE_CODES.map((c) => <SelectItem key={c} value={c}>{t(`appointments.types.${c}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t('appointments.filters.status')}</Label>
            <Select value={sel(filters.status)} onValueChange={(v) => setFilter({ status: unsel(v) })}>
              <SelectTrigger data-testid="appointments-filter-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('appointments.filters.all')}</SelectItem>
                {(['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const).map((s) => <SelectItem key={s} value={s}>{t(`appointments.status.${s}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 lg:col-span-2">
            <Label>{t('appointments.filters.responsible')}</Label>
            <Select value={sel(filters.responsibleUserId)} onValueChange={(v) => setFilter({ responsibleUserId: unsel(v) })}>
              <SelectTrigger data-testid="appointments-filter-responsible"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('appointments.filters.all')}</SelectItem>
                {responsibles.map((u) => <SelectItem key={u.id} value={u.id}>{appointmentUserName(u)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appointments-from">{t('appointments.filters.from')}</Label>
            <DateInput id="appointments-from" dir="ltr" value={filters.from ?? ''} onChange={(e) => setFilter({ from: e.target.value || undefined })} data-testid="appointments-from" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appointments-to">{t('appointments.filters.to')}</Label>
            <DateInput id="appointments-to" dir="ltr" value={filters.to ?? ''} onChange={(e) => setFilter({ to: e.target.value || undefined })} data-testid="appointments-to" />
          </div>
          <div className="space-y-1.5">
            <Label>{t('appointments.filters.personType')}</Label>
            <Select value={sel(filters.ownerType)} onValueChange={(v) => setFilter({ ownerType: unsel(v) as any })}>
              <SelectTrigger data-testid="appointments-filter-owner-type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('appointments.filters.all')}</SelectItem>
                <SelectItem value="APPLICANT">{t('appointments.ownerType.APPLICANT')}</SelectItem>
                <SelectItem value="EMPLOYEE">{t('appointments.ownerType.EMPLOYEE')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button variant="outline" onClick={() => { setSearchText(''); setPage(1); setFilters({}); }} data-testid="appointments-clear">{t('appointments.filters.clear')}</Button>
          </div>
          <p className="text-xs text-muted-foreground md:col-span-3 lg:col-span-6">{t('appointments.timeZoneHint', { zone: 'Europe/Bratislava' })}</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <div className="border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('appointments.col.when')}</TableHead>
                  <TableHead>{t('appointments.col.person')}</TableHead>
                  <TableHead>{t('appointments.col.type')}</TableHead>
                  <TableHead>{t('appointments.col.location')}</TableHead>
                  <TableHead>{t('appointments.col.responsible')}</TableHead>
                  <TableHead>{t('appointments.col.status')}</TableHead>
                  <TableHead>{t('appointments.col.reminder')}</TableHead>
                  <TableHead className="text-end">{t('appointments.col.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-testid="appointments-rows">
                {rows === null ? (
                  <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">…</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground" data-testid="appointments-none">{t('appointments.none')}</TableCell></TableRow>
                ) : rows.map((a) => {
                  const path = personPath(a);
                  return (
                    <TableRow key={a.id} data-testid="appointments-row">
                      <TableCell className="whitespace-nowrap" dir="ltr">{a.localDate} {a.localTime}</TableCell>
                      <TableCell>
                        {path ? <Link className="text-blue-600 hover:underline" to={path}>{appointmentUserName(a.person)}</Link> : '—'}
                        <div className="text-xs text-muted-foreground">{t(`appointments.ownerType.${a.ownerType}`)}</div>
                      </TableCell>
                      <TableCell>
                        {t(`appointments.types.${a.type}`, { defaultValue: a.type })}
                        {a.typeDetail && <div className="text-xs text-muted-foreground">{a.typeDetail}</div>}
                      </TableCell>
                      <TableCell>{a.location ?? '—'}</TableCell>
                      <TableCell>{appointmentUserName(a.responsible)}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={APPOINTMENT_STATUS_STYLES[a.status]}>{t(`appointments.status.${a.status}`)}</Badge>
                        {a.overdue && <Badge variant="outline" className="ms-1 bg-amber-50 text-amber-800 border-amber-200">{t('appointments.overdue')}</Badge>}
                      </TableCell>
                      <TableCell>{a.reminder ? <AppointmentReminderBadge a={a} /> : '—'}</TableCell>
                      <TableCell className="text-end whitespace-nowrap">
                        {a.canEdit && (
                          <>
                            <Button size="icon" variant="ghost" title={t('appointments.complete')} aria-label={t('appointments.complete')} onClick={() => complete(a)}><Check className="w-4 h-4" /></Button>
                            <Button size="icon" variant="ghost" title={t('appointments.edit')} aria-label={t('appointments.edit')} onClick={() => setEditing(a)}><Pencil className="w-4 h-4" /></Button>
                            <Button size="icon" variant="ghost" title={t('appointments.cancelAppointment')} aria-label={t('appointments.cancelAppointment')} onClick={() => setCancelling(a)}><XCircle className="w-4 h-4 text-red-500" /></Button>
                          </>
                        )}
                        <Button size="icon" variant="ghost" title={t('appointments.history')} aria-label={t('appointments.history')} onClick={() => setHistoryOf(a)}><History className="w-4 h-4" /></Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between mt-4 text-sm" data-testid="appointments-pagination">
            <span className="text-muted-foreground">{t('appointments.totalCount', { count: total })}</span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label={t('appointments.prev')}>
                <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
              </Button>
              <span>{t('appointments.pageOf', { page, pages: totalPages })}</span>
              <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} aria-label={t('appointments.next')}>
                <ChevronRight className="w-4 h-4 rtl:rotate-180" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {editing && (
        <AppointmentFormDialog open={!!editing} onClose={() => setEditing(null)} ownerType={editing.ownerType} ownerId={editing.ownerId} editing={editing} onSaved={load} />
      )}
      <AppointmentCancelDialog appointment={cancelling} onClose={() => setCancelling(null)} onDone={load} />
      <AppointmentHistoryDialog appointment={historyOf} onClose={() => setHistoryOf(null)} />
    </div>
  );
}
