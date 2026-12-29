import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PACK_WORKING_VIDEO_MAX_SECONDS, startPackWorkingVideo } from './packWorkingVideo';

/** Opens the camera recorder. A file input with capture still opens the gallery on the store phone. */
export function PackWorkingVideoButton({
  label,
  className,
  disabled,
  onFile,
  onError,
}: {
  label: string;
  className?: string;
  disabled?: boolean;
  onFile: (file: File) => void | Promise<void>;
  onError?: (message: string) => void;
}) {
  const previewRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [starting, setStarting] = useState(false);

  useEffect(() => () => {
    controlsRef.current?.abort();
    controlsRef.current = null;
  }, []);

  async function begin() {
    const preview = previewRef.current;
    if (!preview || disabled || recording || starting) return;
    setStarting(true);
    setSeconds(0);
    try {
      const controls = await startPackWorkingVideo(
        preview,
        (result) => {
          controlsRef.current = null;
          setRecording(false);
          void onFile(result.file);
        },
        (err) => {
          controlsRef.current = null;
          setRecording(false);
          onError?.(err.message);
        },
        setSeconds,
      );
      controlsRef.current = controls;
      setRecording(true);
    } catch (err) {
      setRecording(false);
      onError?.(err instanceof Error ? err.message : 'Could not start the camera.');
    } finally {
      setStarting(false);
    }
  }

  const remaining = Math.max(0, PACK_WORKING_VIDEO_MAX_SECONDS - Math.floor(seconds));

  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || recording || starting}
        onClick={(e) => {
          e.stopPropagation();
          void begin();
        }}
      >
        {starting ? 'Opening camera…' : label}
      </button>
      {createPortal(
        <div className={`app-order-video-recorder app-order-video-overlay${recording ? ' is-live' : ''}`} hidden={!recording && !starting}>
          <video ref={previewRef} className="app-order-video-preview" playsInline muted />
          {recording && (
            <div className="app-order-video-controls">
              <p className="app-order-video-timer" aria-live="polite">
                Recording · {Math.floor(seconds)}s · stops at {PACK_WORKING_VIDEO_MAX_SECONDS}s ({remaining}s left)
              </p>
              <div className="actions">
                <button type="button" className="primary" onClick={() => controlsRef.current?.stop()}>Stop & save</button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    controlsRef.current?.abort();
                    controlsRef.current = null;
                    setRecording(false);
                    setSeconds(0);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
