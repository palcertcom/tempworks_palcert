import type { ImgHTMLAttributes, ReactNode } from 'react';
import { useProtectedImage, type PersonalImageRef } from '../../services/protectedImages';

/**
 * Phase 1.2 (BD-46): renders a private personal image (photo / avatar)
 * fetched with the session; shows `fallback` while loading, when the record
 * has no image (`has === false`) or when the image is unavailable / refused.
 */
export function ProtectedImage({
  imageRef, has = true, fallback = null, ...img
}: { imageRef: PersonalImageRef | null; has?: boolean; fallback?: ReactNode } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>) {
  const url = useProtectedImage(imageRef, has);
  if (!url) return <>{fallback}</>;
  return <img {...img} src={url} />;
}
