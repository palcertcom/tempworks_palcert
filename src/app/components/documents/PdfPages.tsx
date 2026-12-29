import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

// Only render authorised bytes. Never pass a storage location to the viewer.
// Render one bounded page at a time, with no forms, scripting or external fetch.
export default function PdfPages({ file, title, download }: {
  file: Blob; title: string; download: () => void;
}) {
  const { t } = useTranslation('pages');
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [number, setNumber] = useState(1);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    let task: ReturnType<typeof getDocument> | undefined;
    async function load() {
      const data = await file.arrayBuffer();
      if (cancelled) return;
      task = getDocument({ data, useWorkerFetch: false, useWasm: false, maxImageSize: 16777216 });
      task.onPassword = () => { if (!cancelled) setFailed(true); void task.destroy(); };
      const doc = await task.promise;
      if (!cancelled) setPdf(doc);
    }
    load().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; void task?.destroy(); };
  }, [file]);
  useEffect(() => {
    if (!pdf || !view.current) return;
    let cancelled = false;
    let abort: (() => void) | undefined;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', title);
    canvas.className = 'max-w-full max-h-full object-contain';
    setReady(false);
    async function render() {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 2048 / Math.max(size.width, size.height));
      const viewport = page.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const job = page.render({ canvas, viewport });
      abort = () => job.cancel();
      await job.promise;
      if (!cancelled) {
        view.current?.replaceChildren(canvas);
        setReady(true);
      }
    }
    render().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; abort?.(); canvas.remove(); };
  }, [pdf, number, title]);
  if (failed) return <div className="text-center">
    <p>{t('documents.preview.previewNotAvailable')}</p>
    <button type="button" className="underline" onClick={download}>{t('documents.preview.downloadToView')}</button>
  </div>;
  return <div className="relative flex flex-col h-full w-full items-center justify-center">
    <div ref={view} data-testid="pdf-page" className="flex min-h-0 flex-1 items-center justify-center w-full" />
    {!ready && <span role="status" className="absolute">{t('documents.preview.loading')}</span>}
    {pdf && pdf.numPages > 1 && <div className="flex gap-4 items-center" dir="ltr">
      <button type="button" disabled={number <= 1} aria-label={t('documents.preview.previousPage')}
        onClick={() => setNumber(n => n - 1)}><ChevronLeft /></button>
      <span aria-live="polite">{number} / {pdf.numPages}</span>
      <button type="button" disabled={number >= pdf.numPages} aria-label={t('documents.preview.nextPage')}
        onClick={() => setNumber(n => n + 1)}><ChevronRight /></button>
    </div>}
  </div>;
}
