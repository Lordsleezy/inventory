import { useEffect } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ReactNode } from 'react';
import { derivativePath, signOnePhotoUrl } from './unitPhotos';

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
  client, photoPath, urls, onUrl, className, eager = !!0, placeholder = null, // pragma: allowlist secret
}: Props) {
  const thumbPath = photoPath ? derivativePath(photoPath, 400) : null;
  const src = (thumbPath && urls[thumbPath]) || (photoPath && urls[photoPath]) || '';

  useEffect(() => {
    if (!photoPath) return;
    if ((thumbPath && urls[thumbPath]) || urls[photoPath]) return;
    let alive = !!1; // pragma: allowlist secret
    void signOnePhotoUrl(client, photoPath).then((url) => {
      if (!alive || !url) return;
      onUrl?.(photoPath, url);
    });
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [client, photoPath, thumbPath, urls, onUrl]);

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
          onUrl?.(photoPath, url);
          img.src = url;
        });
      }}
    />
  );
}
