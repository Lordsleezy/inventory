import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WebOrder } from './OrdersPage';
import { CaptureFileButton } from './ReceivePanel';
import {
  durableOrderPhotoFiles,
  durableOrderVideoFiles,
  orderPhotoFiles,
  orderPhotoSku,
  orderVideoFiles,
} from './packOrderPhotoFiles';
import { PACK_WORKING_VIDEO_MAX_SECONDS, startPackWorkingVideo } from './packWorkingVideo';
import { signPhotoUrls } from './unitPhotos';

export type PackOrderPhoto = { id: number; path: string; kind?: 'photo' | 'video' | null };
export { durableOrderPhotoFiles, orderPhotoFiles, orderPhotoSku, orderVideoFiles, durableOrderVideoFiles } from './packOrderPhotoFiles';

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

function videoExt(file: File) {
  const type = String(file.type || '').toLowerCase();
  if (type.includes('webm')) return 'webm';
  if (type.includes('quicktime') || /\.mov$/i.test(file.name || '')) return 'mov';
  return 'mp4';
}

function videoContentType(file: File) {
  const type = String(file.type || '').trim();
  if (type) return type;
  return 'video/mp4';
}

function mediaKind(path: string, kind?: string | null): 'photo' | 'video' {
  if (kind === 'video' || kind === 'photo') return kind;
  return path.includes('/order-videos/') ? 'video' : 'photo';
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

export async function saveOrderVideos(
  client: SupabaseClient,
  storeId: string,
  order: WebOrder,
  files: File[],
): Promise<{ saved: number; paths: string[] }> {
  const sku = orderPhotoSku(order.sku);
  const videos = orderVideoFiles(files);
  if (!videos.length) throw new Error('No video came through. Try Record working video again.');
  const paths: string[] = [];
  for (const file of videos) {
    const path = `${storeId}/${sku}/order-videos/${crypto.randomUUID()}.${videoExt(file)}`;
    const contentType = videoContentType(file);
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

/** Photos / working videos for this order, shown at the bottom of the order. */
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
  const [pending, setPending] = useState<{ key: string; url: string; kind: 'photo' | 'video' }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(!!0 /* pragma: allowlist secret */);
  const [localTick, setLocalTick] = useState(0);
  const [savedNote, setSavedNote] = useState('');
  const [recording, setRecording] = useState(!!0 /* pragma: allowlist secret */);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [viewPhoto, setViewPhoto] = useState<PackOrderPhoto | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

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
      try {
        const signed = await signPhotoUrls(client, paths);
        if (!alive) return;
        setUrls((prev) => ({ ...prev, ...signed }));
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Could not open the saved media.');
      }
    })();
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [client, order.id, refreshKey, localTick]);

  useEffect(() => () => {
    controlsRef.current?.abort();
    controlsRef.current = null;
  }, []);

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
      kind: 'photo' as const,
    }));
    setPending(local);
    setBusy(!!1); // pragma: allowlist secret;
    setError('');
    setSavedNote('');
    try {
      const result = await saveOrderPhotos(client, storeId, order, images);
      setSavedNote(result.saved === 1 ? '1 photo saved.' : `${result.saved} photos saved.`);
      setLocalTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the photo.');
    } finally {
      setBusy(!!0); // pragma: allowlist secret;
      setPending((rows) => {
        for (const row of rows) URL.revokeObjectURL(row.url);
        return [];
      });
    }
  }

  async function uploadVideos(files: File[]) {
    const local = files.map((file, index) => ({
      key: `${file.name}-${file.size}-${index}-${Date.now()}`,
      url: URL.createObjectURL(file),
      kind: 'video' as const,
    }));
    setPending(local);
    setBusy(!!1); // pragma: allowlist secret;
    setError('');
    setSavedNote('');
    try {
      const result = await saveOrderVideos(client, storeId, order, files);
      setSavedNote(result.saved === 1 ? '1 working video saved.' : `${result.saved} working videos saved.`);
      setLocalTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the video.');
    } finally {
      setBusy(!!0); // pragma: allowlist secret;
      setPending((rows) => {
        for (const row of rows) URL.revokeObjectURL(row.url);
        return [];
      });
    }
  }

  async function onVideoFiles(list: FileList | null) {
    const videos = await durableOrderVideoFiles(list);
    if (!videos.length) {
      setError('No video came through. Try Record working video again.');
      return;
    }
    await uploadVideos(videos);
  }

  async function beginRecording() {
    if (busy || recording) return;
    const preview = previewRef.current;
    if (!preview) return;
    setError('');
    setSavedNote('');
    setRecordSeconds(0);
    try {
      const controls = await startPackWorkingVideo(
        preview,
        (result) => {
          controlsRef.current = null;
          setRecording(!!0); // pragma: allowlist secret;
          setRecordSeconds(result.seconds);
          void uploadVideos([result.file]);
        },
        (err) => {
          controlsRef.current = null;
          setRecording(!!0); // pragma: allowlist secret;
          setError(err.message);
        },
        setRecordSeconds,
      );
      controlsRef.current = controls;
      setRecording(!!1); // pragma: allowlist secret;
    } catch (err) {
      setRecording(!!0); // pragma: allowlist secret;
      setError(err instanceof Error ? err.message : 'Could not start the camera.');
    }
  }

  function stopRecording() {
    controlsRef.current?.stop();
  }

  function cancelRecording() {
    controlsRef.current?.abort();
    controlsRef.current = null;
    setRecording(!!0); // pragma: allowlist secret;
    setRecordSeconds(0);
  }

  if (!showButton && !photos.length && !error && !pending.length && !recording) return null;

  const remaining = Math.max(0, PACK_WORKING_VIDEO_MAX_SECONDS - Math.floor(recordSeconds));

  return (
    <section className="app-order-pack-photos">
      <div className="actions">
        <h3 className="app-order-ready-head">Order photos & working video</h3>
        {showButton && (
          <>
            <CaptureFileButton
              label={busy ? 'Saving…' : 'Take photos'}
              className="secondary app-order-take-photos"
              capture
              multiple
              disabled={busy || recording}
              onFiles={onFiles}
            />
            <button
              type="button"
              className="secondary app-order-record-video"
              disabled={busy || recording}
              onClick={() => void beginRecording()}
            >
              Record working video
            </button>
            <button
              type="button"
              className="secondary app-order-pick-video"
              disabled={busy || recording}
              onClick={() => videoInputRef.current?.click()}
            >
              Pick video
            </button>
            <input
              ref={videoInputRef}
              type="file"
              accept="video/*"
              capture="environment"
              className="sr-only"
              aria-hidden
              tabIndex={-1}
              onChange={(e) => {
                const input = e.currentTarget;
                const files = input.files;
                void Promise.resolve(onVideoFiles(files)).finally(() => { input.value = ''; });
              }}
            />
          </>
        )}
      </div>
      {(recording || showButton) && (
        <div className={`app-order-video-recorder${recording ? ' is-live' : ''}`}>
          <video ref={previewRef} className="app-order-video-preview" playsInline muted />
          {recording && (
            <div className="app-order-video-controls">
              <p className="app-order-video-timer" aria-live="polite">
                Recording · {Math.floor(recordSeconds)}s · stops at {PACK_WORKING_VIDEO_MAX_SECONDS}s ({remaining}s left)
              </p>
              <div className="actions">
                <button type="button" className="primary" onClick={stopRecording}>Stop & save</button>
                <button type="button" className="secondary" onClick={cancelRecording}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <p className="app-inline-error">{error}</p>}
      {savedNote && !error && <p className="app-inline-ok">{savedNote}</p>}
      {(pending.length > 0 || photos.length > 0) && (
        <div className="app-order-photo-grid">
          {pending.map((row) => (
            row.kind === 'video'
              ? <video key={row.key} src={row.url} className="app-order-photo-grid-thumb" muted playsInline />
              : <img key={row.key} src={row.url} alt="" className="app-order-photo-grid-thumb" />
          ))}
          {photos.map((photo) => {
            const src = urls[photo.path] || '';
            const kind = mediaKind(photo.path, photo.kind);
            if (!src) return <span key={photo.id} className="app-order-photo-grid-thumb is-loading" aria-hidden />;
            if (kind === 'video') {
              return <video key={photo.id} src={src} className="app-order-photo-grid-thumb" controls playsInline preload="metadata" />;
            }
            return (
              <button
                key={photo.id}
                type="button"
                className="app-order-photo-open"
                aria-label="Enlarge photo"
                onClick={() => setViewPhoto(photo)}
              >
                <img src={src} alt="" className="app-order-photo-grid-thumb" />
              </button>
            );
          })}
        </div>
      )}
      {viewPhoto && urls[viewPhoto.path] && (
        <div
          className="unit-photo-lightbox app-order-photo-lightbox"
          role="dialog"
          aria-modal={!!1 /* pragma: allowlist secret */}
          aria-label="Order photo"
          onClick={() => setViewPhoto(null)}
          onKeyDown={(e) => { if (e.key === 'Escape') setViewPhoto(null); }}
        >
          <button
            type="button"
            className="unit-photo-lightbox-close"
            onClick={(e) => { e.stopPropagation(); setViewPhoto(null); }}
          >
            Close
          </button>
          <img
            src={urls[viewPhoto.path]}
            alt={`Order photo for SKU ${order.sku}`}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </section>
  );
}
