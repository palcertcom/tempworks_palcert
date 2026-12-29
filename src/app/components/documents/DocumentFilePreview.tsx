import { lazy, Suspense, useState } from 'react';
import { PILOT_MODE } from '../../pilot';
import { useTranslation } from 'react-i18next';
import { Download, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import { openProtectedFile, useProtectedFileUrl } from '../../services/protectedFiles';
import { apiError } from '../../../i18n/apiError';
import { getDocumentDisplayName } from '../../utils/documentDisplay';

const PdfPages = lazy(() => import('./PdfPages'));

/**
 * Phase 2 (TW-004, BD-19) — read-only preview of a document's original file,
 * shared by the document page and the edit page.
 *
 * Bytes come only from the authorised file route (`GET /documents/:id/file`,
 * same permission and tenant checks as the metadata) into a `blob:` URL that
 * `useProtectedFileUrl` revokes on change and unmount. The stored storage
 * locator is never used. PDFs and common images render inline; any other
 * type offers a download instead. File replacement is not offered here — it
 * stays in the Renew flow.
 */
export interface PreviewableDocument {
  id: string;
  name?: string | null;
  mimeType?: string | null;
  hasFile?: boolean;
  documentType?: { name?: string | null } | null;
}

export function documentHasFile(doc: PreviewableDocument | null | undefined): boolean {
  return !!(doc?.hasFile ?? !!(doc as any)?.fileUrl);
}

export function isInlinePreviewType(mime: string | null | undefined): boolean {
  const m = String(mime ?? '');
  return m === 'application/pdf' || m.startsWith('image/');
}

export function DocumentFilePreview({ doc, enabled = true, className = '' }: {
  doc: PreviewableDocument;
  /** False defers the download (e.g. a collapsed panel on a small screen). */
  enabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation('pages');
  const [localPdf, setLocalPdf] = useState(PILOT_MODE);
  const hasFile = documentHasFile(doc);
  const previewable = enabled && hasFile && isInlinePreviewType(doc.mimeType);
  const preview = useProtectedFileUrl(previewable ? { kind: 'document', id: doc.id } : null);
  const displayName = getDocumentDisplayName(doc.name ?? '', doc.documentType?.name ?? undefined);
  const isImage = String(doc.mimeType ?? '').startsWith('image/');

  const downloadFile = () => {
    openProtectedFile({ kind: 'document', id: doc.id }, { download: true, filename: doc.name ?? undefined })
      .catch((e) => toast.error(apiError(e)));
  };

  return (
    <div className={`flex items-center justify-center overflow-hidden ${className}`} data-testid="document-file-preview">
      {preview.url && isImage ? (
        <img src={preview.url} alt={displayName} className="max-h-full max-w-full object-contain" />
      ) : preview.url && doc.mimeType === 'application/pdf' ? (
        localPdf && preview.pdf ? (
          <Suspense fallback={<span>{t('documents.preview.loading')}</span>}>
            <PdfPages key={preview.url} file={preview.pdf} title={displayName} download={downloadFile} />
          </Suspense>
        ) : (
          <div className="flex flex-col h-full w-full">
            <iframe src={preview.url} title={displayName} className="w-full min-h-0 flex-1" />
            {preview.pdf && <button type="button" className="underline text-sm py-2" onClick={() => setLocalPdf(true)}>
              {t('documents.preview.renderHere')}
            </button>}
          </div>
        )
      ) : preview.loading ? (
        <p className="text-muted-foreground">{t('documents.preview.loading')}</p>
      ) : preview.error ? (
        // Phase 3 (TW-004): the authorised file route refused or could not
        // find the file (missing object, no access, other tenant): say so,
        // show nothing else of the file.
        <div className="text-center p-4" data-testid="document-file-preview-error" role="alert">
          <FileText className="w-24 h-24 mx-auto text-muted-foreground mb-4" />
          <p className="text-muted-foreground">{t('documents.preview.fileLoadFailed')}</p>
          <p className="text-sm text-muted-foreground mt-2 break-words">{apiError(preview.error)}</p>
        </div>
      ) : (
        <div className="text-center p-4">
          <FileText className="w-24 h-24 mx-auto text-muted-foreground mb-4" />
          <p className="text-muted-foreground">
            {hasFile ? t('documents.preview.previewNotAvailable') : t('documents.preview.noFile')}
          </p>
          <p className="text-sm text-muted-foreground mt-2 break-words">{displayName}</p>
          {hasFile && (
            <Button type="button" variant="outline" className="mt-4" onClick={downloadFile}>
              <Download className="w-4 h-4 me-2" />{t('documents.preview.downloadToView')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
