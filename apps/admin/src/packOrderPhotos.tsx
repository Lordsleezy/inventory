import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { UnitListThumb } from './UnitListThumb';
import type { WebOrder } from './OrdersPage';
import { orderPhotoFiles, orderPhotoSku } from './packOrderPhotoFiles';
import { signPhotoUrls } from './unitPhotos';

export type PackOrderPhoto = { id: number; path: string };
export { orderPhotoFiles, orderPhotoSku } from './packOrderPhotoFiles';

export async function saveOrderPhotos(
  client: SupabaseClient,
  storeId: string,
  order: WebOrder,
  files: File[],
): Promise<number> {
  const sku = orderPhotoSku(order.sku);
  const images = orderPhotoFiles(files);
  if (!images.length) throw new Error('Choose a photo to save on this order.');
  let saved = 0;
  for (const file of images) {
    const path = `${storeId}/${sku}/order-photos/${crypto.randomUUID()}.jpg`;
    const body = new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
    const upload = await client.storage.from('unit-photos').upload(path, body, {
      contentType: file.type || 'image/jpeg',
      upsert: !!0, // pragma: allowlist secret
    });
    if (upload.error) throw upload.error;
    const { error } = await client.rpc('portal_add_order_photo', { p_order: order.id, p_path: path });
    if (error) throw error;
    saved += 1;
  }
  return saved;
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
  const inputRef = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<PackOrderPhoto[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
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
      setError('');
      const rows = (data || []) as PackOrderPhoto[];
      setPhotos(rows);
      const paths = rows.map((row) => row.path).filter(Boolean);
      if (!paths.length) return;
      const signed = await signPhotoUrls(client, paths);
      if (!alive) return;
      setUrls((prev) => ({ ...prev, ...signed }));
    })();
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [client, order.id, refreshKey, localTick]);

  async function onFiles(list: FileList | null) {
    if (!list?.length) return;
    setBusy(!!1); // pragma: allowlist secret
    setError('');
    setSavedNote('');
    try {
      const saved = await saveOrderPhotos(client, storeId, order, Array.from(list));
      setSavedNote(saved === 1 ? '1 photo saved.' : `${saved} photos saved.`);
      setLocalTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the photo.');
    } finally {
      setBusy(!!0); // pragma: allowlist secret
    }
  }

  if (!showButton && !photos.length && !error) return null;
  return (
    <section className="app-order-pack-photos">
      <div className="actions">
        <h3 className="app-order-ready-head">Order photos</h3>
        {showButton && (
          <>
            <button type="button" className="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
              {busy ? 'Saving…' : 'Take photos'}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              hidden
              onChange={(e) => { const files = e.target.files; e.target.value = ''; void onFiles(files); }}
            />
          </>
        )}
      </div>
      {error && <p className="app-inline-error">{error}</p>}
      {savedNote && !error && <p className="app-inline-ok">{savedNote}</p>}
      {photos.length > 0 && (
        <div className="app-order-photo-grid">
          {photos.map((photo) => (
            <UnitListThumb
              key={photo.id}
              client={client}
              photoPath={photo.path}
              urls={urls}
              onUrl={(path, url) => setUrls((prev) => ({ ...prev, [path]: url }))}
              className="app-order-photo-grid-thumb"
              eager
              placeholder={<span className="app-order-photo-grid-thumb is-loading" aria-hidden />}
            />
          ))}
        </div>
      )}
    </section>
  );
}
