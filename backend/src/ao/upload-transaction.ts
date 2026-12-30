import { AsyncLocalStorage } from 'node:async_hooks';
import type { StorageService, UploadOptions } from '../common/storage/storage.service';

type Pending = { aborted: boolean; files: Array<() => Promise<void>> };
const uploads = new AsyncLocalStorage<Pending>();
// The service allocates a new UUID key. Never enqueue an old URL or an
// externally supplied filename for deletion, including on a late timeout.
export async function trackedUpload(storage: StorageService, bytes: Buffer, options: UploadOptions) {
  const pending = uploads.getStore();
  if (!pending || options.filename) throw new Error('AO_UPLOAD_SCOPE');
  const item = await storage.uploadFile(bytes, options);
  const discard = async () => {
    await storage.deleteFileByUrlOrKey(item.key || item.url);
  };
  if (pending.aborted) {
    await discard();
    throw new Error('AO_UPLOAD_ABORTED');
  }
  pending.files.push(discard);
  return item;
}
export async function withUploads<T>(transaction: (ready: () => void) => Promise<T>) {
  const pending: Pending = { aborted: false, files: [] };
  let completed = false;
  try {
    return await uploads.run(pending, () =>
      transaction(() => {
        completed = true;
      }),
    );
  } catch (error: any) {
    // If COMMIT was sent and the connection died we cannot infer rollback.
    // Keep the referenced object unless the abort is known.
    if (
      !completed ||
      ['P2034', 'P2028', '40001', '40P01'].includes(error?.code) ||
      ['40001', '40P01'].includes(error?.meta?.code)
    ) {
      pending.aborted = true;
      await Promise.allSettled(pending.files.map((discard) => discard()));
    }
    throw error;
  }
}
