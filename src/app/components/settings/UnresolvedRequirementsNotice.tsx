import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import type { UnresolvedEntry } from '../../utils/requirementSelection';

/**
 * Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): configured required-document entries that
 * do not refer to exactly one active document type. They are never guessed:
 * the related step stays blocked until an administrator chooses the document
 * types; saving the selection replaces them.
 */
export function UnresolvedRequirementsNotice({ entries, compact = false }: { entries: UnresolvedEntry[]; compact?: boolean }) {
  const { t } = useTranslation('pages');
  if (!entries.length) return null;
  return (
    <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900" data-testid="unresolved-requirements">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-sm font-medium">{t('requirementRefs.unresolvedTitle', { count: entries.length })}</p>
          {!compact && <p className="text-xs">{t('requirementRefs.unresolvedHelp')}</p>}
          <ul className="flex flex-wrap gap-1.5 pt-1">
            {entries.map((e, i) => (
              <li key={`${e.kind}-${e.value}-${i}`} className="text-xs rounded border border-amber-300 bg-white px-2 py-0.5">
                <bdi>{e.value || '—'}</bdi>
                <span className="text-amber-700"> · {t(`requirementRefs.kind.${e.kind}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
