import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { UnitListThumb } from './UnitListThumb';
import type { WebOrder } from './OrdersPage';

export type PackOrderPhoto = { id: number; path: string };

export async function saveOrderPhotos(
  client: SupabaseClient,
  storeId: string,
  order: WebOrder,
  files: File[],
): Promise<void> {
  const sku = String(order.sku || '').trim();
  if (!/^\d{5}$/.test(sku)) throw new Error('This order has no SKU to attach photos to.');
  for (const file of files) {
    if (file.type && !file.type.startsWith('image/')) continue;
    const path = `${storeId}/${sku}/order-photos/${crypto.randomUUID()}.jpg`;
    const body = new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
    const upload = await client.storage.from('unit-photos').upload(path, body, {
      contentType: file.type || 'image/jpeg',
      upsert: false,
    });
    if (upload.error) throw upload.error;
    const { error } = await client.rpc('portal_add_order_photo', { p_order: order.id, p_path: path });
    if (error) throw error;
  }
}

/** Photos taken for this order, shown at the bottom of the order. */
export function PackOrderPhotos({
  client, storeId, order, refreshKey = 0, showButton = true,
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
  const [busy, setBusy] = useState(false);
  const [localTick, setLocalTick] = useState(0);

  useEffect(() => {
    let alive = true;
    void client.rpc('portal_list_order_photos', { p_order: order.id }).then(({ data, error: loadError }) => {
      if (!alive) return;
      if (loadError) { setError(loadError.message); return; }
      setError('');
      setPhotos((data || []) as PackOrderPhoto[]);
    });
    return () => { alive = false; };
  }, [client, order.id, refreshKey, localTick]);

  async function onFiles(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    setError('');
    try {
      await saveOrderPhotos(client, storeId, order, Array.from(list));
      setLocalTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the photo.');
    } finally {
      setBusy(false);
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
            />
          ))}
        </div>
      )}
    </section>
  );
}
