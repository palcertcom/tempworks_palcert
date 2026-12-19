import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, X } from 'lucide-react';
import { workflowApi, type WorkflowCandidateNote } from '../../services/api';
import { apiError } from '../../../i18n/apiError';

/** Author, time, stage and privacy of one note — shared by the board row and "View All". */
export function NoteLine({ note, compact = false }: { note: WorkflowCandidateNote; compact?: boolean }) {
  const { t, i18n } = useTranslation('pages');
  const when = new Date(note.createdAt).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const author = note.author ? `${note.author.firstName} ${note.author.lastName}`.trim() : t('pipelines.notes.unknownAuthor');
  return (
    <div className={`text-start ${compact ? 'text-xs' : 'text-sm'}`} data-testid="candidate-note">
      <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
        <span className="font-medium text-foreground">{author}</span>
        <span>·</span>
        <span dir="auto">{when}</span>
        {note.stageName && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{t('pipelines.notes.stage', { stage: note.stageName })}</span>
        )}
        {note.sourceType === 'PROFILE' && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{t('pipelines.notes.profileNote')}</span>
        )}
        {note.isPrivate && (
          <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700" data-testid="note-private">
            <Lock className="w-3 h-3" />{t('pipelines.notes.private')}
          </span>
        )}
      </div>
      <p className={`whitespace-pre-wrap break-words text-foreground ${compact ? 'line-clamp-2' : ''}`} dir="auto">{note.content}</p>
    </div>
  );
}

/**
 * Phase 4 (BD-30) "View All": every note of the candidate the viewer may read,
 * newest first, across all stages (earlier stages included), with the stage
 * each note was written in. The server applies scope and privacy.
 */
export function CandidateNotesDialog({ candidateId, candidateName, onClose }: { candidateId: string; candidateName: string; onClose: () => void }) {
  const { t } = useTranslation('pages');
  const { t: tc } = useTranslation('common');
  const [notes, setNotes] = useState<WorkflowCandidateNote[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    workflowApi.getCandidateNotes(candidateId)
      .then((r) => { if (!cancelled) setNotes(r?.notes ?? []); })
      .catch((e) => { if (!cancelled) setError(apiError(e, t('pipelines.notes.loadFailed'))); });
    return () => { cancelled = true; };
  }, [candidateId, t]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="dialog" aria-modal="true" aria-label={t('pipelines.notes.allTitle', { name: candidateName })}>
      <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 max-h-[80vh] flex flex-col" data-testid="notes-view-all">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-semibold text-foreground">{t('pipelines.notes.allTitle', { name: candidateName })}</h3>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-muted" aria-label={tc('actions.close')}><X className="w-4 h-4" /></button>
        </div>
        {error && <p className="text-sm text-destructive mb-2">{error}</p>}
        <div className="overflow-y-auto space-y-3 pe-1">
          {notes === null && !error && <p className="text-sm text-muted-foreground">{t('pipelines.notes.loading')}</p>}
          {notes?.length === 0 && <p className="text-sm text-muted-foreground">{t('pipelines.notes.empty')}</p>}
          {notes?.map((n) => (
            <div key={n.id} className="border-b border-border pb-2 last:border-b-0"><NoteLine note={n} /></div>
          ))}
        </div>
      </div>
    </div>
  );
}
