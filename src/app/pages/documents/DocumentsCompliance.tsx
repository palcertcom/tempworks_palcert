import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useNavigationOrigin, useRestoredView } from '../../hooks/useNavigationContext';
import { useTranslation } from 'react-i18next';
import {
  Search, AlertTriangle, CheckCircle, Clock, FileText,
  Download, Upload, RefreshCw, Edit, Trash2, CheckCircle2, XCircle, Eye,
  ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ArrowUpDown, Filter, X, ArrowLeft,
  Columns2, Check, Archive, ArchiveRestore,
  Undo2, BellOff, Bell,
} from 'lucide-react';
import { useColumnWidths, ResizeHandle } from '../../hooks/useColumnWidths';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Label } from '../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../../components/ui/dialog';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '../../components/ui/table';
import { toast } from 'sonner';
import { confirm } from '../../components/ui/ConfirmDialog';
import { documentsApi, settingsApi } from '../../services/api';
import { downloadProtectedDocument } from '../../services/protectedFiles';
import { apiError } from '../../../i18n/apiError';
import { usePermissions } from '../../hooks/usePermissions';
import { formatDate } from '../../../i18n/formatters';
import { getDocumentDisplayName } from '../../utils/documentDisplay';
import { DateInput } from '../../components/ui/date-input';
import { Checkbox } from '../../components/ui/checkbox';
import { useTenantSyncVersion } from '../../contexts/TenantSyncContext';
import { useSuperUserTenantFilter } from '../../hooks/useSuperUserTenantFilter';
import { TenantFilterSelect } from '../../components/ui/tenant-filter-select';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { daysUntilExpiry } from '../../utils/documentExpiry';



// `labelKey` is resolved against `documents.compliance.statusOptions.<KEY>`
// at render time. Keeping value as the canonical enum string preserves the
// API contract; only the dropdown label is translated.
const STATUS_OPTIONS: { value: string; labelKey: string }[] = [
  { value: 'PENDING',       labelKey: 'PENDING' },
  { value: 'VERIFIED',      labelKey: 'VERIFIED' },
  { value: 'REJECTED',      labelKey: 'REJECTED' },
  { value: 'EXPIRED',       labelKey: 'EXPIRED' },
  { value: 'EXPIRING_SOON', labelKey: 'EXPIRING_SOON' },
];

const COMPLIANCE_OPTIONS: { value: string; labelKey: string }[] = [
  { value: 'COMPLIANT',     labelKey: 'COMPLIANT' },
  { value: 'AT_RISK',       labelKey: 'AT_RISK' },
  { value: 'NON_COMPLIANT', labelKey: 'NON_COMPLIANT' },
  { value: 'PENDING',       labelKey: 'PENDING' },
];

// ── Sorting ─────────────────────────────────────────────────────────────────
type SortField =
  | 'docId' | 'ownerName' | 'name' | 'typeName' | 'status'
  | 'expiryDate' | 'verifiedAt' | 'createdAt'
  | 'documentNumber' | 'issueDate';
type SortOrder = 'asc' | 'desc';

const SERVER_SORT_FIELDS: SortField[] = [
  'docId', 'name', 'status', 'expiryDate', 'verifiedAt',
  'createdAt', 'documentNumber', 'issueDate',
];

// ── Column visibility ───────────────────────────────────────────────────────
type ColKey =
  | 'docId' | 'owner' | 'document' | 'type' | 'status'
  | 'expiry' | 'verifiedBy' | 'compliance'
  | 'createdAt' | 'documentNumber' | 'issueDate' | 'entityType';

const ALL_COLUMNS: { key: ColKey; labelKey: string }[] = [
  { key: 'docId',          labelKey: 'documents.list.cols.docId' },
  { key: 'owner',          labelKey: 'documents.list.cols.owner' },
  { key: 'document',       labelKey: 'documents.list.cols.document' },
  { key: 'type',           labelKey: 'documents.list.cols.type' },
  { key: 'status',         labelKey: 'documents.list.cols.status' },
  { key: 'expiry',         labelKey: 'documents.list.cols.expiry' },
  { key: 'verifiedBy',     labelKey: 'documents.list.cols.verifiedBy' },
  { key: 'compliance',     labelKey: 'documents.list.cols.compliance' },
  { key: 'createdAt',      labelKey: 'documents.list.cols.createdAt' },
  { key: 'documentNumber', labelKey: 'documents.list.cols.documentNumber' },
  { key: 'issueDate',      labelKey: 'documents.list.cols.issueDate' },
  { key: 'entityType',     labelKey: 'documents.list.cols.entityType' },
];

const DEFAULT_VISIBLE: Record<ColKey, boolean> = {
  docId: true, owner: true, document: true, type: true, status: true,
  expiry: true, verifiedBy: true, compliance: true,
  createdAt: false, documentNumber: false, issueDate: false, entityType: false,
};

const DEFAULT_COL_WIDTHS: Record<ColKey | 'actions', number> = {
  docId: 160, owner: 180, document: 280, type: 150, status: 130,
  expiry: 110, verifiedBy: 160, compliance: 130,
  createdAt: 110, documentNumber: 160, issueDate: 110, entityType: 120,
  actions: 220,
};

const STORAGE_KEY = 'documents-compliance-table-columns';

function loadVisibleColumns(): Record<ColKey, boolean> {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? { ...DEFAULT_VISIBLE, ...JSON.parse(saved) } : DEFAULT_VISIBLE;
  } catch {
    return DEFAULT_VISIBLE;
  }
}

/** Phase 2 (TW-003, BD-18): the list view saved in a navigation context. */
interface DocumentsListView extends Record<string, unknown> {
  search: string; status: string; documentTypeId: string; entityType: string;
  docId: string; documentNumber: string; expiryDateFrom: string; expiryDateTo: string;
  issueDateFrom: string; issueDateTo: string; compliance: string;
  ownerSearch: string; verifierSearch: string; archived: 'active' | 'archived' | 'all';
  sortBy: string; sortOrder: string; page: number; tenantFilter: string;
}

// Phase 2 (BD-17): an APPLICANT-owned document whose applicant has tier
// CANDIDATE is shown (and filtered) as a Candidate; other applicants stay
// Applicant. No new entity type — the server sends the owner's tier.
function ownerKind(doc: { entityType: string; ownerTier?: string | null }): string {
  return doc.entityType === 'APPLICANT' && doc.ownerTier === 'CANDIDATE' ? 'CANDIDATE' : doc.entityType;
}
const OWNER_KIND_BADGE: Record<string, string> = {
  APPLICANT: 'bg-purple-100 text-purple-700',
  CANDIDATE: 'bg-amber-100 text-amber-700',
  EMPLOYEE:  'bg-blue-100 text-blue-700',
};

export function DocumentsCompliance() {
  const { t } = useTranslation('pages');
  const { t: tc } = useTranslation('common');
  const { t: tEnums } = useTranslation('enums');
  // Type-only: every documents.compliance key is a plain string (no returnObjects).
  const tDC = (key: string, opts?: any): string => t(`documents.compliance.${key}`, opts) as string;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { canCreate, canEdit, canDelete, can } = usePermissions();
  const tenantVersion = useTenantSyncVersion();
  // Phase 2 (TW-003, BD-18): coming back from a document restores the view
  // the user left (search, filters, sort, page, tenant) from this tab's
  // session storage — none of it is put in the URL.
  const restored = useRestoredView<DocumentsListView>();
  const rv = <K extends keyof DocumentsListView>(k: K): DocumentsListView[K] | undefined => restored?.[k];
  const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
  // SPIKE-010 Phase F2/F3 — SUPER USER per-list tenant override.
  // Phase 2 (TW-007): a dashboard card passes the tenant it counted.
  // Phase 3 (TW-007): a dashboard card computed over all authorized tenants
  // links with ?tenantScope=all; the list then opens on the same scope.
  const tenant = useSuperUserTenantFilter({ aggregate: true, defaultAll: searchParams.get('tenantScope') === 'all', initialTenantId: searchParams.get('tenantId'), restoreTenantFilter: restored ? str(rv('tenantFilter'), '') : null });

  // ── Server-driven state ──────────────────────────────────────────────────
  const [documents,  setDocuments]  = useState<any[]>([]);
  const [meta,       setMeta]       = useState({ total: 0, page: 1, limit: 30, totalPages: 1 });
  const [kpis,       setKpis]       = useState({ valid: 0, expiringSoon: 0, expired: 0, pending: 0, total: 0 });
  const [loading,    setLoading]    = useState(true);
  const [docTypes,   setDocTypes]   = useState<{ id: string; name: string; code?: string }[]>([]);

  // ── Filters ──────────────────────────────────────────────────────────────
  const [search,           setSearch]           = useState(str(rv('search'), searchParams.get('search')   ?? ''));
  const [statusFilter,     setStatusFilter]     = useState(str(rv('status'), searchParams.get('status')   ?? ''));
  const [typeFilter,       setTypeFilter]       = useState(str(rv('documentTypeId'), searchParams.get('documentTypeId') ?? ''));
  const [entityTypeF,      setEntityTypeF]      = useState(str(rv('entityType'), searchParams.get('entityType')  ?? ''));
  const [docIdFilter,      setDocIdFilter]      = useState(str(rv('docId'), searchParams.get('docId')   ?? ''));
  const [docNumFilter,     setDocNumFilter]     = useState(str(rv('documentNumber'), searchParams.get('documentNumber') ?? ''));
  const [expFrom,          setExpFrom]          = useState(str(rv('expiryDateFrom'), searchParams.get('expiryDateFrom') ?? ''));
  const [expTo,            setExpTo]            = useState(str(rv('expiryDateTo'), searchParams.get('expiryDateTo') ?? ''));
  const [issueFrom,        setIssueFrom]        = useState(str(rv('issueDateFrom'), ''));
  const [issueTo,          setIssueTo]          = useState(str(rv('issueDateTo'), ''));
  const [complianceFilter, setComplianceFilter] = useState(str(rv('compliance'), ''));
  const [ownerFilter,      setOwnerFilter]      = useState(str(rv('ownerSearch'), ''));
  const [verifierFilter,   setVerifierFilter]   = useState(str(rv('verifierSearch'), ''));
  // Archive view: active (default) | archived | all.
  const [archivedView,     setArchivedView]     = useState<'active' | 'archived' | 'all'>(
    (['active', 'archived', 'all'] as const).find((v) => v === rv('archived')) ?? 'active');
  const [sortBy,           setSortBy]           = useState<SortField>((str(rv('sortBy'), '') || searchParams.get('sortBy') || 'createdAt') as SortField);
  const [sortOrder,        setSortOrder]        = useState<SortOrder>(rv('sortOrder') === 'asc' || rv('sortOrder') === 'desc' ? rv('sortOrder') as SortOrder : ((searchParams.get('sortOrder') as SortOrder) ?? 'desc'));
  const [page,             setPage]             = useState(1);
  const limit = 30;

  // ── Column visibility ─────────────────────────────────────────────────────
  const [visibleColumns, setVisibleColumns] = useState<Record<ColKey, boolean>>(loadVisibleColumns);

  const { headStyle, startResize } = useColumnWidths('docs-compliance-col-widths-v1', DEFAULT_COL_WIDTHS);
  const [showColPicker,  setShowColPicker]  = useState(false);
  const colPickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showColPicker) return;
    const handler = (e: MouseEvent) => {
      if (colPickerRef.current && !colPickerRef.current.contains(e.target as Node)) {
        setShowColPicker(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showColPicker]);

  const toggleColumn = (key: ColKey) => {
    setVisibleColumns(prev => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  };

  const col = (key: ColKey) => visibleColumns[key];
  const hiddenCount  = ALL_COLUMNS.filter(c => !visibleColumns[c.key]).length;
  const visibleCount = ALL_COLUMNS.filter(c =>  visibleColumns[c.key]).length;

  // ── Dialog state ──────────────────────────────────────────────────────────
  const [verifying,       setVerifying]      = useState<string | null>(null);
  const [rejectDialog,    setRejectDialog]   = useState<{ open: boolean; docId: string; docName: string }>({ open: false, docId: '', docName: '' });
  const [rejectionReason, setRejectionReason]= useState('');
  // Phase 2 (BD-24): "Return to pending" confirmation with a mandatory reason.
  const [revertDialog,    setRevertDialog]   = useState<{ open: boolean; doc: any | null }>({ open: false, doc: null });
  const [revertReason,    setRevertReason]   = useState('');
  const [renewDialog,     setRenewDialog]    = useState<{ open: boolean; doc: any | null }>({ open: false, doc: null });
  // Phase 5 (TW-023): per-document notification mute (reason mandatory).
  const [muteDialog,      setMuteDialog]     = useState<{ open: boolean; doc: any | null }>({ open: false, doc: null });
  const [muteReason,      setMuteReason]     = useState('');
  const [muting,          setMuting]         = useState(false);
  const [renewForm,       setRenewForm]      = useState({ name: '', issueDate: '', expiryDate: '', documentNumber: '', issueCountry: '', issuer: '', notes: '' });
  const [renewing,        setRenewing]       = useState(false);
  const [renewFile,       setRenewFile]      = useState<File | null>(null);
  // "Open-ended" toggle for the Renew dialog (work contracts etc.).
  // When ticked, expiryDate is omitted from the renewal payload.
  const [renewNoExpiry,   setRenewNoExpiry]  = useState(false);

  // ── Load document types ────────────────────────────────────────────────────
  useEffect(() => {
    settingsApi.getDocumentTypes().then(setDocTypes).catch(() => {});
  }, []);

  // ── Fetch documents ───────────────────────────────────────────────────────
  // Phase 2 (TW-001, BD-15/16): every filter is applied by the server before
  // pagination (search incl. owner name, owner, verifier, compliance, issue
  // dates — formerly filtered on the current page only). Free-text inputs
  // are debounced; a response for an older filter combination is ignored.
  const qSearch   = useDebouncedValue(search);
  const qOwner    = useDebouncedValue(ownerFilter);
  const qVerifier = useDebouncedValue(verifierFilter);
  const qDocId    = useDebouncedValue(docIdFilter);
  const qDocNum   = useDebouncedValue(docNumFilter);
  const requestSeq = useRef(0);

  const load = useCallback(async (p = 1) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const useServerSort = SERVER_SORT_FIELDS.includes(sortBy);
      const params: Record<string, any> = tenant.applyToParams({
        page: p, limit,
        ...(useServerSort ? { sortBy, sortOrder } : { sortBy: 'createdAt', sortOrder: 'desc' }),
        ...(qSearch.trim()   ? { search: qSearch }                 : {}),
        ...(statusFilter     ? { status: statusFilter }            : {}),
        ...(typeFilter       ? { documentTypeId: typeFilter }      : {}),
        ...(entityTypeF      ? { entityType: entityTypeF }         : {}),
        ...(qDocId.trim()    ? { docId: qDocId.trim() }            : {}),
        ...(qDocNum.trim()   ? { documentNumber: qDocNum.trim() }  : {}),
        ...(qOwner.trim()    ? { ownerSearch: qOwner }             : {}),
        ...(qVerifier.trim() ? { verifierSearch: qVerifier }       : {}),
        ...(complianceFilter ? { compliance: complianceFilter }    : {}),
        ...(expFrom          ? { expiryDateFrom: expFrom }         : {}),
        ...(expTo            ? { expiryDateTo:   expTo }           : {}),
        ...(issueFrom        ? { issueDateFrom: issueFrom }        : {}),
        ...(issueTo          ? { issueDateTo:   issueTo }          : {}),
        ...(archivedView !== 'active' ? { archived: archivedView } : {}),
      });
      // KPI tiles reflect the full filtered collection (same server-side
      // predicate), except the status-like filters each tile applies itself.
      const { status: _ignoredStatus, compliance: _ignoredCompliance, page: _p, limit: _l, sortBy: _sb, sortOrder: _so, ...kpiParams } = params as any;
      const [res, k] = await Promise.all([
        documentsApi.list(params) as Promise<any>,
        documentsApi.kpis(kpiParams).catch(() => null),
      ]);
      if (seq !== requestSeq.current) return; // a newer request superseded this one
      setDocuments(res.data ?? []);
      setMeta(res.meta ?? { total: 0, page: p, limit, totalPages: 1 });
      if (k) setKpis(k);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      toast.error(apiError(err, tc('toast.loadFailed')));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [qSearch, statusFilter, typeFilter, entityTypeF, qDocId, qDocNum, qOwner, qVerifier, complianceFilter, expFrom, expTo, issueFrom, issueTo, sortBy, sortOrder, archivedView, tenantVersion, tenant.tenantFilter]);

  // Phase 2 (TW-003): the first load after a return reopens the page the user
  // left; any later filter change starts again from page 1.
  const filterKey = JSON.stringify([qSearch, statusFilter, typeFilter, entityTypeF, qDocId, qDocNum, qOwner, qVerifier, complianceFilter, expFrom, expTo, issueFrom, issueTo, sortBy, sortOrder, archivedView, tenant.tenantFilter]);
  const restoredPage = useRef<{ key: string; page: number } | null>(
    Number.isInteger(rv('page')) && (rv('page') as number) > 1 ? { key: filterKey, page: rv('page') as number } : null,
  );
  useEffect(() => {
    const rp = restoredPage.current;
    const p = rp && rp.key === filterKey ? rp.page : 1;
    if (rp && rp.key !== filterKey) restoredPage.current = null;
    setPage(p); load(p);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qSearch, statusFilter, typeFilter, entityTypeF, qDocId, qDocNum, qOwner, qVerifier, complianceFilter, expFrom, expTo, issueFrom, issueTo, sortBy, sortOrder, archivedView, tenant.tenantFilter]);

  // Phase 2 (TW-003, BD-18): the context document links carry (kept in
  // session storage under an opaque token; the URL shows only the token).
  const docView: DocumentsListView = {
    search, status: statusFilter, documentTypeId: typeFilter, entityType: entityTypeF,
    docId: docIdFilter, documentNumber: docNumFilter, expiryDateFrom: expFrom, expiryDateTo: expTo,
    issueDateFrom: issueFrom, issueDateTo: issueTo, compliance: complianceFilter,
    ownerSearch: ownerFilter, verifierSearch: verifierFilter, archived: archivedView,
    sortBy, sortOrder, page, tenantFilter: tenant.tenantFilter,
  };
  const docNav = useNavigationOrigin(docView);

  const handlePage = (p: number) => { setPage(p); load(p); };

  const handleSort = (field: SortField) => {
    if (sortBy === field) setSortOrder(o => o === 'asc' ? 'desc' : 'asc');
    else { setSortBy(field); setSortOrder('asc'); }
  };

  const clearFilters = () => {
    setSearch(''); setStatusFilter(''); setTypeFilter('');
    setEntityTypeF(''); setDocIdFilter(''); setDocNumFilter('');
    setExpFrom(''); setExpTo('');
    setIssueFrom(''); setIssueTo('');
    setComplianceFilter(''); setOwnerFilter(''); setVerifierFilter('');
  };

  const hasFilters = !!(search || statusFilter || typeFilter || entityTypeF
    || docIdFilter || docNumFilter || expFrom || expTo
    || issueFrom || issueTo || complianceFilter || ownerFilter || verifierFilter);

  // ── Client-side sort of derived columns (current page) ──────────────────

  const displayData = useMemo(() => {
    let data = documents;
    // Phase 2 (TW-001): no client-side filtering — owner, verifier,
    // compliance and issue-date filters are applied by the server before
    // pagination, so totals, pages and KPI tiles describe the same set.

    // Client-side sort for derived fields (server handles the rest)
    if (!SERVER_SORT_FIELDS.includes(sortBy)) {
      data = [...data].sort((a, b) => {
        let aVal: any = '', bVal: any = '';
        if (sortBy === 'ownerName') {
          aVal = (a.ownerName ?? '').toLowerCase();
          bVal = (b.ownerName ?? '').toLowerCase();
        } else if (sortBy === 'typeName') {
          aVal = (a.documentType?.name ?? '').toLowerCase();
          bVal = (b.documentType?.name ?? '').toLowerCase();
        }
        const cmp = aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
        return sortOrder === 'asc' ? cmp : -cmp;
      });
    }

    return data;
  }, [documents, sortBy, sortOrder]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const handleApprove = async (doc: any) => {
    setVerifying(doc.id);
    try {
      const updated = await documentsApi.verify(doc.id, { action: 'VERIFY' });
      setDocuments(prev => prev.map(d => d.id === doc.id ? updated : d));
      toast.success(tc('toast.approvedNamed', { name: doc.name }));
    } catch (err: any) {
      toast.error(apiError(err, tc('toast.operationFailed')));
    } finally { setVerifying(null); }
  };

  const handleReject = async () => {
    if (!rejectionReason.trim()) { toast.error(tc('toast.rejectionReasonRequired')); return; }
    setVerifying(rejectDialog.docId);
    try {
      const updated = await documentsApi.verify(rejectDialog.docId, { action: 'REJECT', reason: rejectionReason.trim() });
      setDocuments(prev => prev.map(d => d.id === rejectDialog.docId ? updated : d));
      toast.success(tc('toast.rejectedNamed', { name: rejectDialog.docName }));
      setRejectDialog({ open: false, docId: '', docName: '' });
    } catch (err: any) {
      toast.error(apiError(err, tc('toast.operationFailed')));
    } finally { setVerifying(null); }
  };

  const handleRevert = async () => {
    const doc = revertDialog.doc;
    if (!doc) return;
    if (!revertReason.trim()) { toast.error(tDC('revert.reasonRequired')); return; }
    setVerifying(doc.id);
    try {
      const updated = await documentsApi.revertVerification(doc.id, { reason: revertReason.trim() });
      setDocuments(prev => prev.map(d => d.id === doc.id ? updated : d));
      toast.success(tDC('revert.done', { name: doc.name }));
      setRevertDialog({ open: false, doc: null });
      // KPI tiles and the filtered list follow the new status.
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, tc('toast.operationFailed')));
    } finally { setVerifying(null); }
  };

  const handleDelete = async (doc: any) => {
    if (!(await confirm({
      title: tc('confirm.deleteDocumentTitle'),
      description: tc('confirm.deleteDocumentBodyNamed', { name: doc.name }),
      confirmText: tc('actions.delete'), tone: 'destructive',
    }))) return;
    try {
      await documentsApi.delete(doc.id);
      setDocuments(prev => prev.filter(d => d.id !== doc.id));
      toast.success(t('documents.compliancePage.deleteSuccess'));
    } catch (err: any) {
      toast.error(apiError(err, t('documents.compliancePage.deleteFailed')));
    }
  };

  const handleArchive = async (doc: any) => {
    if (!(await confirm({
      title: t('documents.compliancePage.archiveTitle', { defaultValue: 'Archive document?' }),
      description: t('documents.compliancePage.archiveBody', {
        defaultValue: '"{{name}}" will be marked No Longer Valid — kept in history but removed from the active list and compliance alerts.',
        name: doc.name,
      }),
      confirmText: t('documents.compliancePage.archive', { defaultValue: 'Archive' }),
    }))) return;
    try {
      await documentsApi.archive(doc.id);
      toast.success(t('documents.compliancePage.archiveSuccess', { defaultValue: 'Document archived' }));
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, t('documents.compliancePage.archiveFailed', { defaultValue: 'Failed to archive' })));
    }
  };

  const handleMute = async () => {
    const doc = muteDialog.doc;
    if (!doc || !muteReason.trim()) return;
    setMuting(true);
    try {
      await documentsApi.muteNotifications(doc.id, muteReason.trim());
      toast.success(tDC('mute.success'));
      setMuteDialog({ open: false, doc: null });
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, tDC('mute.failed')));
    } finally {
      setMuting(false);
    }
  };

  const handleUnmute = async (doc: any) => {
    if (!(await confirm({
      title: tDC('mute.unmuteTitle'),
      description: tDC('mute.unmuteBody', { name: doc.docId ?? doc.name }),
      confirmText: tDC('mute.unmute'),
    }))) return;
    try {
      await documentsApi.unmuteNotifications(doc.id);
      toast.success(tDC('mute.unmuteSuccess'));
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, tDC('mute.failed')));
    }
  };

  const handleUnarchive = async (doc: any) => {
    try {
      await documentsApi.unarchive(doc.id);
      toast.success(t('documents.compliancePage.unarchiveSuccess', { defaultValue: 'Document restored to active' }));
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, t('documents.compliancePage.unarchiveFailed', { defaultValue: 'Failed to restore' })));
    }
  };

  const openRenewDialog = (doc: any) => {
    setRenewForm({ name: `${doc.name} (Renewal)`, issueDate: '', expiryDate: '', documentNumber: doc.documentNumber ?? '', issueCountry: doc.issueCountry ?? '', issuer: doc.issuer ?? '', notes: '' });
    setRenewFile(null);
    setRenewDialog({ open: true, doc });
  };

  const handleRenew = async () => {
    // The new file is mandatory — renewal replaces the old document with
    // the fresh copy and archives the old one.
    if (!renewFile) {
      toast.error(t('documents.compliancePage.renewFileRequired', { defaultValue: 'Please attach the new document file.' }));
      return;
    }
    setRenewing(true);
    try {
      const fd = new FormData();
      fd.append('file', renewFile);
      if (renewForm.name)           fd.append('name', renewForm.name);
      if (renewForm.issueDate)      fd.append('issueDate', renewForm.issueDate);
      // Skip expiryDate when the operator ticked "No expiry date"
      // (open-ended renewal — e.g. a new indefinite work contract).
      if (!renewNoExpiry && renewForm.expiryDate) fd.append('expiryDate', renewForm.expiryDate);
      if (renewForm.documentNumber) fd.append('documentNumber', renewForm.documentNumber);
      if (renewForm.issueCountry)   fd.append('issueCountry', renewForm.issueCountry);
      if (renewForm.issuer)         fd.append('issuer', renewForm.issuer);
      if (renewForm.notes)          fd.append('notes', renewForm.notes);
      const renewed = await documentsApi.renew(renewDialog.doc.id, fd);
      toast.success(tc('toast.renewalCreated', { id: renewed.docId ?? renewed.id }));
      setRenewDialog({ open: false, doc: null });
      setRenewNoExpiry(false);
      setRenewFile(null);
      load(page);
    } catch (err: any) {
      toast.error(apiError(err, tc('toast.operationFailed')));
    } finally { setRenewing(false); }
  };

  // ── Helpers ───────────────────────────────────────────────────────────────

  const getStatusBadge = (status: string) => {
    const map: Record<string, string> = {
      VERIFIED: 'bg-emerald-100 text-emerald-700',
      EXPIRING_SOON: 'bg-amber-100 text-amber-700',
      EXPIRED: 'bg-red-100 text-red-700',
      REJECTED: 'bg-red-100 text-red-700',
      PENDING: 'bg-gray-100 text-gray-700',
    };
    return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${map[status] ?? 'bg-gray-100 text-gray-700'}`}>{tEnums(`documentStatus.${status}`, { defaultValue: status })}</span>;
  };

  const getComplianceBadge = (status: string) => {
    if (status === 'VERIFIED')      return <span className="px-2 py-0.5 rounded-full text-xs border border-emerald-400 text-emerald-600 bg-emerald-50">{t('documents.compliance.complianceBadge.compliant')}</span>;
    if (status === 'EXPIRING_SOON') return <span className="px-2 py-0.5 rounded-full text-xs border border-amber-400  text-amber-600  bg-amber-50">{t('documents.compliance.complianceBadge.atRisk')}</span>;
    if (status === 'PENDING')       return <span className="px-2 py-0.5 rounded-full text-xs border border-gray-300   text-gray-600   bg-gray-50">{t('documents.compliance.complianceBadge.pending')}</span>;
    return <span className="px-2 py-0.5 rounded-full text-xs border border-red-400 text-red-600 bg-red-50">{t('documents.compliance.complianceBadge.nonCompliant')}</span>;
  };

  const SortableHead = ({ label, field, colKey, className }: {
    label: string;
    field: SortField;
    colKey: string;
    className?: string;
  }) => {
    const active = sortBy === field;
    return (
      <TableHead
        className={`relative whitespace-normal align-top ${className ?? ''}`}
        style={headStyle(colKey)}
      >
        <button
          onClick={() => handleSort(field)}
          className="flex items-center gap-1 hover:text-foreground font-medium group text-start break-words"
        >
          <span className="break-words">{label}</span>
          {active
            ? sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-primary shrink-0" /> : <ArrowDown className="w-3 h-3 text-primary shrink-0" />
            : <ArrowUpDown className="w-3 h-3 opacity-30 group-hover:opacity-60 shrink-0" />}
        </button>
        <ResizeHandle onMouseDown={(e) => startResize(colKey, e)} />
      </TableHead>
    );
  };

  // ── Stats ─────────────────────────────────────────────────────────────────
  // Sourced from /documents/kpis so the tiles reflect the entire
  // filtered collection (not just the current page) and so
  // expiringSoon / expired are computed from expiryDate.
  const validDocs    = kpis.valid;
  const expiringDocs = kpis.expiringSoon;
  const expiredDocs  = kpis.expired;
  const pendingDocs  = kpis.pending;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <h1 className="text-3xl font-semibold text-[#0F172A]">{t('documents.compliance.title')}</h1>
          </div>
          <p className="text-muted-foreground mt-1">{t('documents.compliance.subtitle')}</p>
        </div>
        {canCreate('documents') && (
          <Button asChild>
            <Link to="/dashboard/documents/upload">
              <Upload className="w-4 h-4 me-2" />{tDC('uploadDocument')}
            </Link>
          </Button>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { key: 'valid',     icon: <CheckCircle className="w-6 h-6 text-emerald-500" />, bg: 'bg-emerald-50', count: validDocs,    label: tDC('statsValid'),         filter: 'VERIFIED' },
          { key: 'expiring',  icon: <Clock       className="w-6 h-6 text-amber-500"  />, bg: 'bg-amber-50',   count: expiringDocs, label: tDC('statsExpiringSoon'),  filter: 'EXPIRING_SOON' },
          { key: 'expired',   icon: <AlertTriangle className="w-6 h-6 text-red-500" />, bg: 'bg-red-50',      count: expiredDocs,  label: tDC('statsExpired'),       filter: 'EXPIRED' },
          { key: 'pending',   icon: <FileText    className="w-6 h-6 text-gray-500"  />, bg: 'bg-gray-50',     count: pendingDocs,  label: tDC('statsPending'),       filter: 'PENDING' },
        ].map(({ key, icon, bg, count, label, filter }) => (
          <Card key={key} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => setStatusFilter(f => f === filter ? '' : filter)}>
            <CardContent className="p-5">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-lg ${bg} flex items-center justify-center flex-shrink-0`}>{icon}</div>
                <div><p className="text-2xl font-semibold">{count}</p><p className="text-xs text-muted-foreground leading-tight">{label}</p></div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Compliance alert banner */}
      {(expiringDocs > 0 || expiredDocs > 0) && (
        <Card className="border-amber-400 bg-amber-50">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-500 mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <p className="font-medium text-amber-700">{t('documents.compliance.complianceAlerts')}</p>
              <p className="text-sm text-muted-foreground mt-0.5">
                {tDC('alertCombined', { expired: expiredDocs, expiring: expiringDocs })}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setStatusFilter('EXPIRING_SOON')}>{tDC('viewAction')}</Button>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2"><Filter className="w-4 h-4" /> {t('documents.compliance.filterTitle')}</CardTitle>
            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="text-muted-foreground">
                <X className="w-3 h-3 me-1" /> {tDC('clearFilters')}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Row 1: search + status + type */}
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder={tDC('searchPh')}
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="ps-9"
              />
            </div>
            {tenant.showTenantFilter && (
              <TenantFilterSelect value={tenant.tenantFilter} onChange={tenant.setTenantFilter} options={tenant.tenantOptions} />
            )}
            <Select value={statusFilter || '__all__'} onValueChange={v => setStatusFilter(v === '__all__' ? '' : v)}>
              <SelectTrigger className="w-44"><SelectValue placeholder={t('documents.compliance.allStatuses')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{tDC('allStatuses')}</SelectItem>
                {STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{tDC(`statusOptions.${o.labelKey}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={typeFilter || '__all__'} onValueChange={v => setTypeFilter(v === '__all__' ? '' : v)}>
              <SelectTrigger className="w-48"><SelectValue placeholder={t('documents.compliance.allTypes')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{t('documents.compliance.allTypes')}</SelectItem>
                {docTypes.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={entityTypeF || '__all__'} onValueChange={v => setEntityTypeF(v === '__all__' ? '' : v)}>
              <SelectTrigger className="w-36"><SelectValue placeholder={t('documents.compliance.allEntities')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{tDC('allEntities')}</SelectItem>
                <SelectItem value="APPLICANT">{tEnums('entityType.APPLICANT')}</SelectItem>
                <SelectItem value="CANDIDATE">{tEnums('entityType.CANDIDATE')}</SelectItem>
                <SelectItem value="EMPLOYEE">{tEnums('entityType.EMPLOYEE')}</SelectItem>
              </SelectContent>
            </Select>
            {/* Archive view */}
            <Select value={archivedView} onValueChange={v => setArchivedView(v as 'active' | 'archived' | 'all')}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t('documents.compliancePage.viewActive', { defaultValue: 'Active only' })}</SelectItem>
                <SelectItem value="archived">{t('documents.compliancePage.viewArchived', { defaultValue: 'Archived only' })}</SelectItem>
                <SelectItem value="all">{t('documents.compliancePage.viewAll', { defaultValue: 'Active + Archived' })}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* Row 2: docId + docNumber + owner + verifier + compliance */}
          <div className="flex flex-wrap gap-2">
            <Input
              placeholder={tDC('docIdPh')}
              value={docIdFilter}
              onChange={e => setDocIdFilter(e.target.value)}
              className="w-52"
            />
            <Input
              placeholder={tDC('docNumPh')}
              value={docNumFilter}
              onChange={e => setDocNumFilter(e.target.value)}
              className="w-44"
            />
            <Input
              placeholder={tDC('ownerPh')}
              value={ownerFilter}
              onChange={e => setOwnerFilter(e.target.value)}
              className="w-44"
            />
            <Input
              placeholder={tDC('verifierPh')}
              value={verifierFilter}
              onChange={e => setVerifierFilter(e.target.value)}
              className="w-40"
            />
            <Select value={complianceFilter || '__all__'} onValueChange={v => setComplianceFilter(v === '__all__' ? '' : v)}>
              <SelectTrigger className="w-40"><SelectValue placeholder={t('documents.compliance.allCompliance')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">{tDC('allCompliance')}</SelectItem>
                {COMPLIANCE_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{tDC(`complianceOptions.${o.labelKey}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {/* Row 3: expiry range + issue range + column picker */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground whitespace-nowrap">{tDC('expiryFrom')}</span>
              <DateInput value={expFrom} onChange={e => setExpFrom(e.target.value)} className="w-36" />
              <span className="text-xs text-muted-foreground">{tDC('expiryToLabel')}</span>
              <DateInput value={expTo} onChange={e => setExpTo(e.target.value)} className="w-36" />
            </div>
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground whitespace-nowrap">{tDC('issueFrom')}</span>
              <DateInput value={issueFrom} onChange={e => setIssueFrom(e.target.value)} className="w-36" />
              <span className="text-xs text-muted-foreground">{tDC('issueToLabel')}</span>
              <DateInput value={issueTo} onChange={e => setIssueTo(e.target.value)} className="w-36" />
            </div>

            {/* Column picker */}
            <div className="relative ms-auto" ref={colPickerRef}>
              <Button
                variant="outline" size="sm"
                onClick={() => setShowColPicker(v => !v)}
                className={showColPicker ? 'border-primary text-primary' : ''}
              >
                <Columns2 className="w-4 h-4 me-1.5" />{tDC('columnsButton')}
                {hiddenCount > 0 && (
                  <span className="ms-1.5 bg-primary text-primary-foreground text-[10px] font-bold rounded-full w-4 h-4 flex items-center justify-center leading-none">
                    {hiddenCount}
                  </span>
                )}
              </Button>

              {showColPicker && (
                <div className="absolute end-0 top-full mt-1.5 z-50 bg-white border rounded-lg shadow-lg p-3 min-w-[200px]">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 px-1">{t('documents.compliance.toggleColumns')}</p>
                  <div className="space-y-0.5 max-h-72 overflow-y-auto">
                    {ALL_COLUMNS.map(c => (
                      <button
                        key={c.key}
                        onClick={() => toggleColumn(c.key)}
                        className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-gray-50 text-sm text-start"
                      >
                        <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${visibleColumns[c.key] ? 'bg-primary border-primary' : 'border-gray-300'}`}>
                          {visibleColumns[c.key] && <Check className="w-2.5 h-2.5 text-primary-foreground" />}
                        </span>
                        {t(c.labelKey)}
                      </button>
                    ))}
                  </div>
                  <div className="border-t mt-2 pt-2 flex gap-1.5">
                    <button
                      onClick={() => {
                        const all = Object.fromEntries(ALL_COLUMNS.map(c => [c.key, true])) as Record<ColKey, boolean>;
                        setVisibleColumns(all);
                        localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
                      }}
                      className="flex-1 text-xs text-center text-primary hover:underline py-0.5"
                    >{t('documents.compliance.showAll')}</button>
                    <span className="text-gray-300">|</span>
                    <button
                      onClick={() => {
                        setVisibleColumns(DEFAULT_VISIBLE);
                        localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_VISIBLE));
                      }}
                      className="flex-1 text-xs text-center text-gray-500 hover:underline py-0.5"
                    >{tDC('reset')}</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Reject dialog */}
      <Dialog open={rejectDialog.open} onOpenChange={open => !open && setRejectDialog(s => ({ ...s, open: false }))}>
        <DialogContent>
          <DialogHeader><DialogTitle>{tDC('rejectDialog.title')}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">{tDC('rejecting')} <span className="font-medium text-foreground">{rejectDialog.docName}</span></p>
            <div className="space-y-2">
              <Label htmlFor="reject-reason">{tDC('rejectionReason')} <span className="text-destructive">*</span></Label>
              <Textarea id="reject-reason" placeholder={tDC('rejectDialog.reasonPh')} value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} rows={4} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectDialog(s => ({ ...s, open: false }))}>{tc('actions.cancel')}</Button>
            <Button className="bg-red-500 hover:bg-red-600 text-white" onClick={handleReject} disabled={!!verifying || !rejectionReason.trim()}>
              <XCircle className="w-4 h-4 me-2" />{verifying ? tDC('rejectDialog.rejecting') : tDC('rejectDialog.confirmAction')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Phase 2 (BD-24): Return to pending — confirmation + mandatory reason */}
      <Dialog open={revertDialog.open} onOpenChange={open => !open && setRevertDialog({ open: false, doc: null })}>
        <DialogContent>
          <DialogHeader><DialogTitle>{tDC('revert.title')}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              {tDC('revert.body', { name: revertDialog.doc?.docId ?? revertDialog.doc?.name ?? '', status: revertDialog.doc ? tEnums(`documentStatus.${revertDialog.doc.status}`, { defaultValue: revertDialog.doc.status }) : '' })}
            </p>
            <div className="space-y-2">
              <Label htmlFor="revert-reason">{tDC('revert.reasonLabel')} <span className="text-destructive">*</span></Label>
              <Textarea id="revert-reason" placeholder={tDC('revert.reasonPh')} value={revertReason} maxLength={1000} onChange={e => setRevertReason(e.target.value)} rows={4} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevertDialog({ open: false, doc: null })}>{tc('actions.cancel')}</Button>
            <Button className="bg-amber-500 hover:bg-amber-600 text-white" onClick={handleRevert} disabled={!!verifying || !revertReason.trim()}>
              <Undo2 className="w-4 h-4 me-2 rtl:-scale-x-100" />{verifying ? tDC('revert.reverting') : tDC('revert.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Phase 5 (TW-023): mute dialog — the reason is mandatory and audited */}
      <Dialog open={muteDialog.open} onOpenChange={open => !open && setMuteDialog({ open: false, doc: null })}>
        <DialogContent>
          <DialogHeader><DialogTitle>{tDC('mute.title')}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">{tDC('mute.body', { name: muteDialog.doc?.docId ?? muteDialog.doc?.name ?? '' })}</p>
            <div className="space-y-2">
              <Label htmlFor="mute-reason">{tDC('mute.reasonLabel')} <span className="text-destructive">*</span></Label>
              <Textarea id="mute-reason" placeholder={tDC('mute.reasonPh')} value={muteReason} maxLength={500} onChange={e => setMuteReason(e.target.value)} rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMuteDialog({ open: false, doc: null })}>{tc('actions.cancel')}</Button>
            <Button onClick={handleMute} disabled={muting || !muteReason.trim()}>
              <BellOff className="w-4 h-4 me-2" />{muting ? tDC('mute.muting') : tDC('mute.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Renew dialog */}
      <Dialog open={renewDialog.open} onOpenChange={open => !open && setRenewDialog(s => ({ ...s, open: false }))}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{tDC('renewDialog.title')}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground -mt-2">
            {tDC('renewDialog.bodyPrefix')}<span className="font-medium text-foreground">{renewDialog.doc?.docId ?? renewDialog.doc?.name}</span>{tDC('renewDialog.bodySuffix')}
          </p>
          <div className="space-y-3">
            {/* New document file — required. Replaces the old copy; the
                original is auto-archived on renewal. */}
            <div>
              <Label>{t('documents.compliancePage.renewFileLabel', { defaultValue: 'New document file' })} *</Label>
              <Input
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
                onChange={e => setRenewFile(e.target.files?.[0] ?? null)}
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                {t('documents.compliancePage.renewFileHelp', { defaultValue: 'Upload the renewed document. The previous document will be archived automatically.' })}
              </p>
            </div>
            <div><Label>{tDC('renewDialog.nameLabel')}</Label><Input value={renewForm.name} onChange={e => setRenewForm(p => ({ ...p, name: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>{tDC('renewDialog.issueDateLabel')}</Label><DateInput value={renewForm.issueDate} onChange={e => setRenewForm(p => ({ ...p, issueDate: e.target.value }))} /></div>
              <div>
                <Label>{tDC('renewDialog.expiryDateLabel')}</Label>
                <DateInput
                  value={renewNoExpiry ? '' : renewForm.expiryDate}
                  disabled={renewNoExpiry}
                  onChange={e => setRenewForm(p => ({ ...p, expiryDate: e.target.value }))}
                />
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none mt-1">
                  <Checkbox
                    checked={renewNoExpiry}
                    onCheckedChange={(v) => {
                      const on = !!v;
                      setRenewNoExpiry(on);
                      if (on) setRenewForm(p => ({ ...p, expiryDate: '' }));
                    }}
                  />
                  {tDC('renewDialog.noExpiry', { defaultValue: 'No expiry date (open-ended)' })}
                </label>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>{tDC('renewDialog.docNumberLabel')}</Label><Input value={renewForm.documentNumber} onChange={e => setRenewForm(p => ({ ...p, documentNumber: e.target.value }))} /></div>
              <div><Label>{tDC('renewDialog.issueCountryLabel')}</Label><Input value={renewForm.issueCountry} onChange={e => setRenewForm(p => ({ ...p, issueCountry: e.target.value }))} /></div>
            </div>
            <div><Label>{tDC('renewDialog.issuerLabel')}</Label><Input value={renewForm.issuer} onChange={e => setRenewForm(p => ({ ...p, issuer: e.target.value }))} /></div>
            <div><Label>{tDC('renewDialog.notesLabel')}</Label><Input value={renewForm.notes} onChange={e => setRenewForm(p => ({ ...p, notes: e.target.value }))} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenewDialog(s => ({ ...s, open: false }))}>{tc('actions.cancel')}</Button>
            <Button onClick={handleRenew} disabled={renewing || !renewFile}>
              <RefreshCw className="w-4 h-4 me-2" />{renewing ? tDC('renewDialog.creating') : tDC('renewDialog.createAction')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Documents table */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">{tDC('documentsCount', { count: meta.total })}</CardTitle>
            {meta.totalPages > 1 && (
              <div className="flex items-center gap-1 text-sm text-muted-foreground">
                <span>{tDC('pageOf', { page: meta.page, totalPages: meta.totalPages })}</span>
                <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => handlePage(page - 1)}><ChevronLeft className="w-4 h-4" /></Button>
                <Button variant="ghost" size="sm" disabled={page >= meta.totalPages} onClick={() => handlePage(page + 1)}><ChevronRight className="w-4 h-4" /></Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table className="table-fixed">
              <TableHeader className="bg-muted/40">
                <TableRow>
                  {col('docId')          && <SortableHead colKey="docId"          label={t('documents.list.cols.docId')}          field="docId" />}
                  {col('owner')          && <SortableHead colKey="owner"          label={t('documents.list.cols.owner')}          field="ownerName" />}
                  {col('document')       && <SortableHead colKey="document"       label={t('documents.list.cols.document')}       field="name" />}
                  {col('type')           && <SortableHead colKey="type"           label={t('documents.list.cols.type')}           field="typeName" />}
                  {col('status')         && <SortableHead colKey="status"         label={t('documents.list.cols.status')}         field="status" />}
                  {col('expiry')         && <SortableHead colKey="expiry"         label={t('documents.list.cols.expiry')}         field="expiryDate" />}
                  {col('verifiedBy')     && <SortableHead colKey="verifiedBy"     label={t('documents.list.cols.verifiedBy')}     field="verifiedAt" />}
                  {col('compliance')     && <SortableHead colKey="compliance"     label={t('documents.list.cols.compliance')}     field="status" />}
                  {col('createdAt')      && <SortableHead colKey="createdAt"      label={t('documents.list.cols.createdAt')}      field="createdAt" />}
                  {col('documentNumber') && <SortableHead colKey="documentNumber" label={t('documents.list.cols.documentNumber')} field="documentNumber" />}
                  {col('issueDate')      && <SortableHead colKey="issueDate"      label={t('documents.list.cols.issueDate')}      field="issueDate" />}
                  {col('entityType')     && <SortableHead colKey="entityType"     label={t('documents.list.cols.entityType')}     field="ownerName" />}
                  <TableHead
                    className="text-end whitespace-normal align-top relative"
                    style={headStyle('actions')}
                  >
                    {tDC('actionsHeader')}
                    <ResizeHandle onMouseDown={(e) => startResize('actions', e)} />
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&_td]:whitespace-normal [&_td]:break-words [&_td]:align-top">
                {loading ? (
                  <TableRow><TableCell colSpan={visibleCount + 1} className="p-8 text-center text-muted-foreground">{t('documents.compliance.loading')}</TableCell></TableRow>
                ) : displayData.length === 0 ? (
                  <TableRow><TableCell colSpan={visibleCount + 1} className="p-8 text-center text-muted-foreground">{t('documents.compliance.noDocuments')}</TableCell></TableRow>
                ) : displayData.map(doc => {
                  const daysLeft = doc.expiryDate
                    ? daysUntilExpiry(doc.expiryDate)
                    : null;
                  const verifierName = doc.verifiedBy
                    ? `${doc.verifiedBy.firstName} ${doc.verifiedBy.lastName}`
                    : null;
                  return (
                    <TableRow key={doc.id}>
                      {col('docId') && (
                        <TableCell>
                          {doc.docId
                            ? <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono">{doc.docId}</code>
                            : <span className="text-xs text-muted-foreground italic">—</span>}
                          {doc.renewedFrom && (
                            <div className="text-xs text-blue-500 mt-0.5">{t('documents.compliance.renewalSuffix')}</div>
                          )}
                        </TableCell>
                      )}
                      {col('owner') && (
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <button
                              className="text-start text-sm font-medium hover:text-primary break-words whitespace-normal max-w-[200px]"
                              onClick={() => setEntityTypeF(ownerKind(doc))}
                            >
                              {doc.ownerName ?? doc.entityId.slice(0, 8) + '…'}
                            </button>
                            {doc.ownerSystemId && (
                              <span className="text-xs text-muted-foreground font-mono">{doc.ownerSystemId}</span>
                            )}
                            <span className={`text-xs px-1.5 py-0.5 rounded w-fit font-medium ${OWNER_KIND_BADGE[ownerKind(doc)] ?? OWNER_KIND_BADGE.EMPLOYEE}`}>
                              {tEnums(`entityType.${ownerKind(doc)}`, { defaultValue: ownerKind(doc) })}
                            </span>
                          </div>
                        </TableCell>
                      )}
                      {col('document') && (
                        <TableCell>
                          <p className="font-medium break-words whitespace-normal max-w-[220px]" title={getDocumentDisplayName(doc.name, doc.documentType?.name)}>{getDocumentDisplayName(doc.name, doc.documentType?.name)}</p>
                          {doc.notificationsMutedAt && (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={doc.notificationsMuteReason ?? ''} data-testid="doc-muted-badge">
                              <BellOff className="w-3 h-3" />{tDC('mute.badge')}
                            </span>
                          )}
                          <p className="text-xs text-muted-foreground">{(doc.fileSize / 1024).toFixed(1)} KB</p>
                        </TableCell>
                      )}
                      {col('type') && (
                        <TableCell className="text-muted-foreground">{doc.documentType?.name ?? '—'}</TableCell>
                      )}
                      {col('status') && (
                        <TableCell>
                          {getStatusBadge(doc.status)}
                          {doc.archivedAt && (
                            <span className="ms-1 inline-block px-2 py-0.5 rounded-full text-xs border border-slate-300 text-slate-600 bg-slate-100">
                              {t('documents.compliancePage.archivedBadge', { defaultValue: 'Archived' })}
                            </span>
                          )}
                          {doc.rejectionReason && (
                            <p className="text-xs text-red-500 mt-0.5 max-w-[200px] break-words whitespace-normal" title={doc.rejectionReason}>
                              ✕ {doc.rejectionReason}
                            </p>
                          )}
                        </TableCell>
                      )}
                      {col('expiry') && (
                        <TableCell>
                          {doc.expiryDate
                            ? <>
                                <p className="text-sm">{formatDate(doc.expiryDate)}</p>
                                {/* Phase 2 (BD-22): 0 = expires today, still valid. */}
                                {daysLeft !== null && daysLeft >= 0 && <p className="text-xs text-muted-foreground">{tDC('daysLeft', { count: daysLeft })}</p>}
                                {daysLeft !== null && daysLeft < 0  && <p className="text-xs text-red-500">{tDC('daysAgo', { count: Math.abs(daysLeft) })}</p>}
                              </>
                            : <span className="text-muted-foreground text-xs">{tDC('naAbbreviation')}</span>}
                        </TableCell>
                      )}
                      {col('verifiedBy') && (
                        <TableCell className="text-xs text-muted-foreground">
                          {verifierName ? (
                            <>
                              <p>{verifierName}</p>
                              {doc.verifiedAt && <p>{formatDate(doc.verifiedAt)}</p>}
                            </>
                          ) : '—'}
                        </TableCell>
                      )}
                      {col('compliance') && (
                        <TableCell>{getComplianceBadge(doc.status)}</TableCell>
                      )}
                      {col('createdAt') && (
                        <TableCell className="text-sm text-muted-foreground">
                          {doc.createdAt ? formatDate(doc.createdAt) : '—'}
                        </TableCell>
                      )}
                      {col('documentNumber') && (
                        <TableCell className="text-sm font-mono">{doc.documentNumber ?? '—'}</TableCell>
                      )}
                      {col('issueDate') && (
                        <TableCell className="text-sm">
                          {doc.issueDate ? formatDate(doc.issueDate) : '—'}
                        </TableCell>
                      )}
                      {col('entityType') && (
                        <TableCell>
                          <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${OWNER_KIND_BADGE[ownerKind(doc)] ?? OWNER_KIND_BADGE.EMPLOYEE}`}>
                            {tEnums(`entityType.${ownerKind(doc)}`, { defaultValue: ownerKind(doc) })}
                          </span>
                        </TableCell>
                      )}
                      <TableCell>
                        <div className="flex items-center justify-end gap-1 flex-wrap">
                          {doc.status === 'PENDING' && can('documents', 'update') && (
                            <>
                              <Button size="sm" className="bg-emerald-500 hover:bg-emerald-600 text-white h-7 px-2" onClick={() => handleApprove(doc)} disabled={verifying === doc.id}>
                                <CheckCircle2 className="w-3 h-3 me-1" />{verifying === doc.id ? '…' : tDC('approve')}
                              </Button>
                              <Button size="sm" variant="outline" className="text-red-500 border-red-300 hover:bg-red-50 h-7 px-2" onClick={() => { setRejectDialog({ open: true, docId: doc.id, docName: doc.name }); setRejectionReason(''); }} disabled={verifying === doc.id}>
                                <XCircle className="w-3 h-3 me-1" />{tDC('reject')}
                              </Button>
                            </>
                          )}
                          {(doc.status === 'VERIFIED' || doc.status === 'REJECTED') && !doc.archivedAt && can('documents', 'revert-verification') && (
                            <Button size="sm" variant="outline" className="text-amber-600 border-amber-300 hover:bg-amber-50 h-7 px-2" onClick={() => { setRevertDialog({ open: true, doc }); setRevertReason(''); }} disabled={verifying === doc.id}>
                              <Undo2 className="w-3 h-3 me-1 rtl:-scale-x-100" />{tDC('revert.action')}
                            </Button>
                          )}
                          {(doc.status === 'EXPIRED' || doc.status === 'EXPIRING_SOON' || doc.status === 'VERIFIED') && canCreate('documents') && (
                            <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => openRenewDialog(doc)}>
                              <RefreshCw className="w-3 h-3 me-1" />{tDC('renew')}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title={tDC('download')} aria-label={tDC('download')} onClick={() => downloadProtectedDocument(doc)}>
                            <Download className="w-3.5 h-3.5" />
                          </Button>
                          {can('documents', 'read') && (
                            <Button size="sm" variant="ghost" className="h-7 w-7 p-0" asChild title={tDC('view')}>
                              <Link to={`/dashboard/documents/${doc.id}${docNav.suffix}`} aria-label={tDC('viewDocument')}>
                                <Eye className="w-3.5 h-3.5" />
                              </Link>
                            </Button>
                          )}
                          {canEdit('documents') && (
                            <Button size="sm" variant="ghost" className="h-7 w-7 p-0" asChild title={tDC('edit')}>
                              <Link to={`/dashboard/documents/${doc.id}/edit${docNav.suffix}`} aria-label={tDC('edit')}><Edit className="w-3.5 h-3.5" /></Link>
                            </Button>
                          )}
                          {canEdit('documents') && (
                            doc.archivedAt ? (
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-emerald-500 hover:text-emerald-700 hover:bg-emerald-50" onClick={() => handleUnarchive(doc)} title={t('documents.compliancePage.unarchive', { defaultValue: 'Restore to active' })} aria-label={t('documents.compliancePage.unarchive', { defaultValue: 'Restore to active' })}>
                                <ArchiveRestore className="w-3.5 h-3.5" />
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-amber-500 hover:text-amber-700 hover:bg-amber-50" onClick={() => handleArchive(doc)} title={t('documents.compliancePage.archive', { defaultValue: 'Archive (No longer valid)' })} aria-label={t('documents.compliancePage.archive', { defaultValue: 'Archive' })}>
                                <Archive className="w-3.5 h-3.5" />
                              </Button>
                            )
                          )}
                          {canEdit('documents') && !doc.archivedAt && !doc.deletedAt && (
                            doc.notificationsMutedAt ? (
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => handleUnmute(doc)} title={tDC('mute.unmute')} aria-label={tDC('mute.unmute')} data-testid="doc-unmute">
                                <Bell className="w-3.5 h-3.5" />
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-slate-500" onClick={() => { setMuteDialog({ open: true, doc }); setMuteReason(''); }} title={tDC('mute.action')} aria-label={tDC('mute.action')} data-testid="doc-mute">
                                <BellOff className="w-3.5 h-3.5" />
                              </Button>
                            )
                          )}
                          {canDelete('documents') && (
                            <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-400 hover:text-red-600 hover:bg-red-50" onClick={() => handleDelete(doc)} title={tDC('delete')} aria-label={tDC('delete')}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {/* Pagination footer */}
          {meta.totalPages > 1 && (
            <div className="px-4 py-3 border-t flex items-center justify-between text-sm text-muted-foreground">
              <span>{tDC('paginationFooter', { total: meta.total, page: meta.page, totalPages: meta.totalPages })}</span>
              <div className="flex gap-1">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => handlePage(page - 1)}><ChevronLeft className="w-4 h-4" /> {tDC('prev')}</Button>
                <Button variant="outline" size="sm" disabled={page >= meta.totalPages} onClick={() => handlePage(page + 1)}>{tDC('next')} <ChevronRight className="w-4 h-4" /></Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
