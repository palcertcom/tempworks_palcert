import { sniffContent } from '../common/storage/content-sniff';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const extensions = new Map<string, string[]>([
  ['application/pdf', ['pdf']],
  ['image/jpeg', ['jpg', 'jpeg']],
  ['image/png', ['png']],
  ['image/webp', ['webp']],
  ['image/gif', ['gif']],
  ['image/bmp', ['bmp']],
  ['application/msword', ['doc']],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['docx']],
  ['application/vnd.ms-excel', ['xls']],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx']],
  ['text/plain', ['txt']],
  ['text/csv', ['csv']],
]);
const safeExtensions = new Set(Array.from(extensions.values()).flat());

/**
 * The November download link left the name to the browser: UUID + upload
 * suffix (StorageService.buildKey). Reproduce only that generated filename
 * after authorisation. Never forward a path, query, free-text title or an
 * arbitrary historical object name to Content-Disposition.
 */
export function documentDownloadName(
  doc: { id: string; fileUrl: string | null; mimeType: string | null },
  buffer: Buffer,
): string {
  const path = (doc.fileUrl ?? '').split(/[?#]/, 1)[0];
  const leaf = path.slice(path.lastIndexOf('/') + 1);
  const suffix = /\.([a-z0-9]{1,10})$/i.exec(leaf)?.[1].toLowerCase();
  const stem = suffix ? leaf.slice(0, -suffix.length - 1) : leaf;
  const base = path.includes('/') && UUID.test(stem) ? stem : UUID.test(doc.id) ? doc.id : 'document';

  // A ZIP/OLE signature alone cannot distinguish Word from Excel.
  const type = sniffContent(buffer);
  const mime = (doc.mimeType ?? '').split(';')[0].trim().toLowerCase();
  const choices = type === 'zip' ? ['docx', 'xlsx']
    : type === 'ole' ? ['doc', 'xls']
    : extensions.get(type ?? (mime === 'image/jpg' ? 'image/jpeg' : mime));
  const declared = extensions.get(mime)?.[0];
  const ext = suffix && (choices ? choices.includes(suffix) : safeExtensions.has(suffix)) ? suffix
    : declared && choices?.includes(declared) ? declared
    : type === 'zip' || type === 'ole' ? 'bin' : choices?.[0] ?? 'bin';
  return `${base}.${ext}`;
}
