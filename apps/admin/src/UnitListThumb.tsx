import { useEffect, useRef } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ReactNode } from 'react';
import { derivativePath, signListThumbUrl, signOnePhotoUrl } from './unitPhotos';

type Props = {
  client: SupabaseClient;
  photoPath: string | null | undefined;
  urls: Record<string, string>;
  onUrl?: (path: string, url: string) => void;
  className?: string;
  eager?: boolean;
  placeholder?: ReactNode;
};

/** Fast list thumbnail: 400px WebP when available; signs the original when the map is empty. */
export function UnitListThumb({
  client, photoPath, urls, onUrl, className, eager = false, placeholder = null,
}: Props) {
  const thumbPath = photoPath ? derivativePath(photoPath, 400) : null;
  const src = (thumbPath && urls[thumbPath]) || (photoPath && urls[photoPath]) || '';
  const onUrlRef = useRef(onUrl);
  onUrlRef.current = onUrl;
  const hasSrc = Boolean(src);

  useEffect(() => {
    if (!photoPath || hasSrc) return;
    let alive = true;
    void signListThumbUrl(client, photoPath).then((signed) => {
      if (!alive || !signed) return;
      onUrlRef.current?.(signed.path, signed.url);
    });
    return () => { alive = false; };
  }, [client, photoPath, hasSrc]);

  if (!photoPath) return placeholder;
  if (!src) return placeholder;
  return (
    <img
      className={className}
      src={src}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={eager ? 'high' : 'auto'}
      onError={(e) => {
        const img = e.currentTarget;
        if (!photoPath || img.dataset.fallback === '1') return;
        img.dataset.fallback = '1';
        const original = urls[photoPath];
        if (original && original !== img.src) {
          img.src = original;
          return;
        }
        void signOnePhotoUrl(client, photoPath).then((url) => {
          if (!url) return;
          onUrlRef.current?.(photoPath, url);
          img.src = url;
        });
      }}
    />
  );
}
