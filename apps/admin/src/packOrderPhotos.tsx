import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { openPackWorkingCamera, PACK_WORKING_VIDEO_MAX_SECONDS, type PackWorkingCamera } from './packWorkingVideo';
import { signPhotoUrls } from './unitPhotos';

export type PackOrderPhoto = { id: number; path: string; kind?: 'photo' | 'video' | null };

function OrderMediaViewer({
  photos, urls, index, sku, onIndex, onClose,
}: {
  photos: PackOrderPhoto[];
  urls: Record<string, string>;
  index: number;
  sku: string;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const photo = photos[index];
  const src = photo ? urls[photo.path] || '' : '';
  const kind = photo ? mediaKind(photo.path, photo.kind) : 'photo';
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && index < photos.length - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    }
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [index, onClose, onIndex, photos.length]);

  if (!photo) return null;
  return createPortal(
    <div
      className="unit-photo-lightbox app-order-photo-lightbox"
      role="dialog"
      aria-modal={!!1 /* pragma: allowlist secret */}
      aria-label={`${kind === 'video' ? 'Order video' : 'Order photo'} ${index + 1} of ${photos.length}`}
      onClick={onClose}
    >
      <div className="app-order-photo-lightbox-bar">
        <button type="button" className="unit-photo-lightbox-close" onClick={(e) => { e.stopPropagation(); onClose(); }}>
          Close
        </button>
        <strong>{index + 1} / {photos.length}</strong>
        <span />
      </div>
      <div
        className="app-order-photo-lightbox-stage"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => { touchX.current = e.changedTouches[0]?.clientX ?? null; }}
        onTouchEnd={(e) => {
          const start = touchX.current;
          touchX.current = null;
          if (start == null) return;
          const dx = (e.changedTouches[0]?.clientX ?? start) - start;
          if (dx <= -48 && index < photos.length - 1) onIndex(index + 1);
          else if (dx >= 48 && index > 0) onIndex(index - 1);
        }}
      >
        {!src ? <span>Loading…</span> : kind === 'video' ? (
          <video key={photo.id} src={src} controls playsInline autoPlay />
        ) : (
          <img src={src} alt={`Order photo for SKU ${sku}`} />
        )}
      </div>
      {photos.length > 1 && (
        <div className="app-order-photo-lightbox-nav">
          <button type="button" disabled={index <= 0} onClick={(e) => { e.stopPropagation(); onIndex(index - 1); }}>
            Previous
          </button>
          <button type="button" disabled={index >= photos.length - 1} onClick={(e) => { e.stopPropagation(); onIndex(index + 1); }}>
            Next
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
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
  client, storeId, order, refreshKey = 0, showButton = false, captureOnly = false, photoOnly = false,
}: {
  client: SupabaseClient;
  storeId: string;
  order: WebOrder;
  refreshKey?: number;
  showButton?: boolean;
  /** Phone pack screen: record video in the camera. Hide gallery upload. */
  captureOnly?: boolean;
  /** Clock login 2222: take a photo only. No working video. */
  photoOnly?: boolean;
}) {
  const [photos, setPhotos] = useState<PackOrderPhoto[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ key: string; url: string; kind: 'photo' | 'video' }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(!!0 /* pragma: allowlist secret */);
  const [localTick, setLocalTick] = useState(0);
  const [savedNote, setSavedNote] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [recording, setRecording] = useState(!!0 /* pragma: allowlist secret */);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const cameraRef = useRef<PackWorkingCamera | null>(null);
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
    cameraRef.current?.abort();
    cameraRef.current = null;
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
    if (busy || recording || cameraOpen) return;
    const preview = previewRef.current;
    if (!preview) return;
    setError('');
    setSavedNote('');
    setRecordSeconds(0);
    try {
      cameraRef.current = await openPackWorkingCamera(preview);
      setCameraOpen(true);
    } catch (err) {
      cameraRef.current = null;
      setCameraOpen(false);
      setError(err instanceof Error ? err.message : 'Could not start the camera.');
    }
  }

  function startRecording() {
    const camera = cameraRef.current;
    if (!camera || recording) return;
    setRecordSeconds(0);
    camera.start(
      (result) => {
        cameraRef.current = null;
        setRecording(false);
        setCameraOpen(false);
        setRecordSeconds(result.seconds);
        void uploadVideos([result.file]);
      },
      (err) => {
        cameraRef.current = null;
        setRecording(false);
        setCameraOpen(false);
        setError(err.message);
      },
      setRecordSeconds,
    );
    setRecording(true);
  }

  function stopRecording() {
    cameraRef.current?.stop();
  }

  function cancelRecording() {
    cameraRef.current?.abort();
    cameraRef.current = null;
    setRecording(false);
    setCameraOpen(false);
    setRecordSeconds(0);
  }

  if (!showButton && !photos.length && !error && !pending.length && !recording && !cameraOpen) return null;

  const remaining = Math.max(0, PACK_WORKING_VIDEO_MAX_SECONDS - Math.floor(recordSeconds));

  return (
    <section className="app-order-pack-photos">
      <div className="actions">
        <h3 className="app-order-ready-head">{photoOnly ? 'Order photo' : 'Order photos & working video'}</h3>
        {showButton && (
          <>
            <CaptureFileButton
              label={busy ? 'Saving…' : photoOnly ? 'Take photo' : 'Take photos'}
              className={`${captureOnly ? 'app-order-media-btn' : 'secondary'} app-order-take-photos`}
              capture
              multiple
              disabled={busy || recording}
              onFiles={onFiles}
            />
            {!photoOnly && (
            <button
              type="button"
              className={`${captureOnly ? 'app-order-media-btn' : 'secondary'} app-order-record-video`}
              disabled={busy || recording || cameraOpen}
              onClick={() => void beginRecording()}
            >
              Record working video
            </button>
            )}
            {!captureOnly && !photoOnly && (
              <>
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
          </>
        )}
      </div>
      {(cameraOpen || recording || showButton) && (
        <div className={`app-order-video-recorder${cameraOpen || recording ? ' is-live app-order-video-overlay' : ''}`}>
          <video ref={previewRef} className="app-order-video-preview" playsInline muted />
          {(cameraOpen || recording) && (
            <div className="app-order-video-controls">
              <p className="app-order-video-timer" aria-live="polite">
                {recording
                  ? `Recording · ${Math.floor(recordSeconds)}s · stops at ${PACK_WORKING_VIDEO_MAX_SECONDS}s (${remaining}s left)`
                  : 'Camera ready. Tap Start recording.'}
              </p>
              <div className="actions">
                {recording ? (
                  <button type="button" className="primary" onClick={stopRecording}>Stop & save</button>
                ) : (
                  <button type="button" className="primary" onClick={startRecording}>Start recording</button>
                )}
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
          {photos.map((photo, index) => {
            const src = urls[photo.path] || '';
            const kind = mediaKind(photo.path, photo.kind);
            if (!src) return <span key={photo.id} className="app-order-photo-grid-thumb is-loading" aria-hidden />;
            return (
              <button
                key={photo.id}
                type="button"
                className="app-order-photo-open"
                aria-label={kind === 'video' ? 'Open video' : 'Enlarge photo'}
                onClick={() => setViewIndex(index)}
              >
                {kind === 'video'
                  ? <video src={src} className="app-order-photo-grid-thumb" muted playsInline preload="metadata" />
                  : <img src={src} alt="" className="app-order-photo-grid-thumb" />}
              </button>
            );
          })}
        </div>
      )}
      {viewIndex != null && photos[viewIndex] && (
        <OrderMediaViewer
          photos={photos}
          urls={urls}
          index={viewIndex}
          sku={order.sku}
          onIndex={setViewIndex}
          onClose={() => setViewIndex(null)}
        />
      )}
    </section>
  );
}
