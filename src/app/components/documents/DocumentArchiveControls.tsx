/**
 * Phase 3 (TW-008, BD-23) — shared archive controls for document lists that
 * are not Documents & Compliance or the employee profile (applicant and
 * candidate profiles, Employee Document Explorer).
 *
 *   ArchiveViewSelect  Active / Archived / All — the value is sent to the
 *                      server (`archived=archived|all`), which filters before
 *                      pagination, so counts and pages stay consistent.
 *   ArchivedBadge      marks an archived row.
 *   useDocumentArchive archive / restore through the existing lifecycle
 *                      endpoints (server-side authorization and audit); the
 *                      buttons are shown only with documents:update, the
 *                      permission the server checks.
 */
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Archive, ArchiveRestore } from 'lucide-react';
import { documentsApi } from '../../services/api';
import { apiError } from '../../../i18n/apiError';
import { confirm } from '../ui/ConfirmDialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { usePermissions } from '../../hooks/usePermissions';

export type ArchiveView = 'active' | 'archived' | 'all';

/** Query parameters for documentsApi.getByEntity / list for a view. */
export function archiveParams(view: ArchiveView): Record<string, string> {
  return view === 'active' ? {} : { archived: view };
}

export function ArchiveViewSelect({ value, onChange, testId = 'doc-archive-view' }: {
  value: ArchiveView; onChange: (v: ArchiveView) => void; testId?: string;
}) {
  const { t } = useTranslation('pages');
  return (
    <Select value={value} onValueChange={(v) => onChange(v as ArchiveView)}>
      <SelectTrigger className="h-8 w-40 text-xs" data-testid={testId} aria-label={t('documents.archiveView.label')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="active">{t('documents.archiveView.viewActive')}</SelectItem>
        <SelectItem value="archived">{t('documents.archiveView.viewArchived')}</SelectItem>
        <SelectItem value="all">{t('documents.archiveView.viewAll')}</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function ArchivedBadge({ doc }: { doc: { archivedAt?: string | null } }) {
  const { t } = useTranslation('pages');
  if (!doc?.archivedAt) return null;
  return (
    <Badge variant="outline" className="border-slate-300 text-slate-600 bg-slate-100" data-testid="doc-archived-badge">
      {t('documents.archiveView.archivedBadge')}
    </Badge>
  );
}

export function useDocumentArchive(reload: () => void) {
  const { t } = useTranslation('pages');
  const { can } = usePermissions();
  const allowed = can('documents', 'update');
  const archive = async (doc: { id: string; name?: string }) => {
    if (!(await confirm({
      title: t('documents.archiveView.archiveTitle'),
      description: t('documents.archiveView.archiveBody', { name: doc.name ?? '' }),
      confirmText: t('documents.archiveView.archive'),
    }))) return;
    try {
      await documentsApi.archive(doc.id);
      toast.success(t('documents.archiveView.archived'));
      reload();
    } catch (err) {
      toast.error(apiError(err, t('documents.archiveView.archiveFailed')));
    }
  };
  const restore = async (doc: { id: string }) => {
    try {
      await documentsApi.unarchive(doc.id);
      toast.success(t('documents.archiveView.unarchived'));
      reload();
    } catch (err) {
      toast.error(apiError(err, t('documents.archiveView.unarchiveFailed')));
    }
  };
  return { allowed, archive, restore };
}

/** Archive / restore button for one row (nothing without documents:update). */
export function ArchiveToggleButton({ doc, actions }: {
  doc: { id: string; name?: string; archivedAt?: string | null; deletedAt?: string | null };
  actions: ReturnType<typeof useDocumentArchive>;
}) {
  const { t } = useTranslation('pages');
  if (!actions.allowed || doc.deletedAt) return null;
  return doc.archivedAt ? (
    <Button variant="ghost" size="sm" className="text-emerald-600 hover:text-emerald-700" data-testid="doc-restore"
      onClick={() => actions.restore(doc)} title={t('documents.archiveView.unarchive')} aria-label={t('documents.archiveView.unarchive')}>
      <ArchiveRestore className="w-4 h-4" />
    </Button>
  ) : (
    <Button variant="ghost" size="sm" className="text-amber-600 hover:text-amber-700" data-testid="doc-archive"
      onClick={() => actions.archive(doc)} title={t('documents.archiveView.archiveHint')} aria-label={t('documents.archiveView.archiveHint')}>
      <Archive className="w-4 h-4" />
    </Button>
  );
}
