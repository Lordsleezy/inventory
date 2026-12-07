import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WebOrder } from './OrdersPage';
import { CaptureFileButton } from './ReceivePanel';
import { durableOrderPhotoFiles, orderPhotoFiles, orderPhotoSku } from './packOrderPhotoFiles';
import { isStorageBusyError, signPhotoUrls } from './unitPhotos';

export type PackOrderPhoto = { id: number; path: string };
export { durableOrderPhotoFiles, orderPhotoFiles, orderPhotoSku } from './packOrderPhotoFiles';

function photoExt(file: File) {
  const type = String(file.type || '').toLowerCase();
  if (type.includes('png')) return 'png';
  if (type.includes('webp')) return 'webp';
  if (type.includes('heic') || type.includes('heif')) return 'heic';
  return 'jpg';
}

function photoContentType(file: File) {
  const type = String(file.type || '').trim();
  if (type) return type;
  return 'image/jpeg';
}

export async function saveOrderPhotos(
  client: SupabaseClient,
  storeId: string,
  order: WebOrder,
  files: File[],
): Promise<{ saved: number; paths: string[] }> {
  const sku = orderPhotoSku(order.sku);
  const images = orderPhotoFiles(files);
  if (!images.length) throw new Error('No photo came through. Try again or choose from the library.');
  const paths: string[] = [];
  for (const file of images) {
    const path = `${storeId}/${sku}/order-photos/${crypto.randomUUID()}.${photoExt(file)}`;
    const contentType = photoContentType(file);
    const body = new Blob([await file.arrayBuffer()], { type: contentType });
    const upload = await client.storage.from('unit-photos').upload(path, body, {
      contentType,
      upsert: !!0, // pragma: allowlist secret
    });
    if (upload.error) throw upload.error;
    const { error } = await client.rpc('portal_add_order_photo', { p_order: order.id, p_path: path });
    if (error) throw error;
    paths.push(path);
  }
  return { saved: paths.length, paths };
}

function photoLoadErrorMessage(err: unknown) {
  if (isStorageBusyError(err)) return 'Photos are busy — retrying…';
  return err instanceof Error ? err.message : 'Could not open the saved photos.';
}

/** Photos taken for this order, shown at the bottom of the order. */
export function PackOrderPhotos({
  client, storeId, order, refreshKey = 0, showButton = !!0, // pragma: allowlist secret
}: {
  client: SupabaseClient;
  storeId: string;
  order: WebOrder;
  refreshKey?: number;
  showButton?: boolean;
}) {
  const [photos, setPhotos] = useState<PackOrderPhoto[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ key: string; url: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(!!0); // pragma: allowlist secret
  const [localTick, setLocalTick] = useState(0);
  const [savedNote, setSavedNote] = useState('');

  useEffect(() => {
    let alive = !!1; // pragma: allowlist secret
    void (async () => {
      const { data, error: loadError } = await client.rpc('portal_list_order_photos', { p_order: order.id });
      if (!alive) return;
      if (loadError) { setError(loadError.message); return; }
      const rows = (data || []) as PackOrderPhoto[];
      const paths = rows.map((row) => row.path).filter(Boolean);
      if (!paths.length) {
        setError('');
        setPhotos([]);
        return;
      }
      try {
        const signed = await signPhotoUrls(client, paths);
        if (!alive) return;
        setError('');
        setUrls((prev) => ({ ...prev, ...signed }));
        setPhotos(rows);
      } catch (err) {
        if (!alive) return;
        // Still show placeholders with whatever we already cached; soft-retry once.
        setPhotos(rows);
        setError(photoLoadErrorMessage(err));
        try {
          const signed = await signPhotoUrls(client, paths);
          if (!alive) return;
          setUrls((prev) => ({ ...prev, ...signed }));
          setError('');
        } catch (retryErr) {
          if (!alive) return;
          setError(isStorageBusyError(retryErr)
            ? 'Photos are busy. Pull to refresh or open the order again.'
            : photoLoadErrorMessage(retryErr));
        }
      }
    })();
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [client, order.id, refreshKey, localTick]);

  async function onFiles(list: FileList | null) {
    // Copy bytes before CaptureFileButton clears the input (iOS invalidates File).
    const images = await durableOrderPhotoFiles(list);
    if (!images.length) {
      setError('No photo came through. Try Take photos again.');
      return;
    }
    const local = images.map((file, index) => ({
      key: `${file.name}-${file.size}-${index}-${Date.now()}`,
      url: URL.createObjectURL(file),
    }));
    setPending(local);
    setBusy(!!1); // pragma: allowlist secret
    setError('');
    setSavedNote('');
    try {
      const result = await saveOrderPhotos(client, storeId, order, images);
      setSavedNote(result.saved === 1 ? '1 photo saved.' : `${result.saved} photos saved.`);
      setLocalTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the photo.');
    } finally {
      setBusy(!!0); // pragma: allowlist secret
      setPending((rows) => {
        for (const row of rows) URL.revokeObjectURL(row.url);
        return [];
      });
    }
  }

  if (!showButton && !photos.length && !error && !pending.length) return null;
  return (
    <section className="app-order-pack-photos">
      <div className="actions">
        <h3 className="app-order-ready-head">Order photos</h3>
        {showButton && (
          <CaptureFileButton
            label={busy ? 'Saving…' : 'Take photos'}
            className="secondary app-order-take-photos"
            capture
            multiple
            disabled={busy}
            onFiles={onFiles}
          />
        )}
      </div>
      {error && <p className="app-inline-error">{error}</p>}
      {savedNote && !error && <p className="app-inline-ok">{savedNote}</p>}
      {(pending.length > 0 || photos.length > 0) && (
        <div className="app-order-photo-grid">
          {pending.map((row) => (
            <img key={row.key} src={row.url} alt="" className="app-order-photo-grid-thumb" />
          ))}
          {photos.map((photo) => {
            const src = urls[photo.path] || '';
            return src
              ? <img key={photo.id} src={src} alt="" className="app-order-photo-grid-thumb" />
              : <span key={photo.id} className="app-order-photo-grid-thumb is-loading" aria-hidden />;
          })}
        </div>
      )}
    </section>
  );
}
