import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openPackWorkingCamera, PACK_WORKING_VIDEO_MAX_SECONDS, type PackWorkingCamera } from './packWorkingVideo';

/** Opens the camera. Recording starts only after Start recording. */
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
  const cameraRef = useRef<PackWorkingCamera | null>(null);
  const [phase, setPhase] = useState<'idle' | 'opening' | 'preview' | 'recording'>('idle');
  const [seconds, setSeconds] = useState(0);

  useEffect(() => () => {
    cameraRef.current?.abort();
    cameraRef.current = null;
  }, []);

  async function openCamera() {
    const preview = previewRef.current;
    if (!preview || disabled || phase !== 'idle') return;
    setPhase('opening');
    setSeconds(0);
    try {
      cameraRef.current = await openPackWorkingCamera(preview);
      setPhase('preview');
    } catch (err) {
      cameraRef.current = null;
      setPhase('idle');
      onError?.(err instanceof Error ? err.message : 'Could not start the camera.');
    }
  }

  function startRecording() {
    const camera = cameraRef.current;
    if (!camera || phase !== 'preview') return;
    setSeconds(0);
    camera.start(
      (result) => {
        cameraRef.current = null;
        setPhase('idle');
        void onFile(result.file);
      },
      (err) => {
        cameraRef.current = null;
        setPhase('idle');
        onError?.(err.message);
      },
      setSeconds,
    );
    setPhase('recording');
  }

  function closeCamera() {
    cameraRef.current?.abort();
    cameraRef.current = null;
    setPhase('idle');
    setSeconds(0);
  }

  const remaining = Math.max(0, PACK_WORKING_VIDEO_MAX_SECONDS - Math.floor(seconds));
  const open = phase !== 'idle';

  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || open}
        onClick={(e) => {
          e.stopPropagation();
          void openCamera();
        }}
      >
        {phase === 'opening' ? 'Opening camera…' : label}
      </button>
      {createPortal(
        <div className={`app-order-video-recorder app-order-video-overlay${open ? ' is-live' : ''}`} hidden={!open}>
          <video ref={previewRef} className="app-order-video-preview" playsInline muted />
          {open && (
            <div className="app-order-video-controls">
              <p className="app-order-video-timer" aria-live="polite">
                {phase === 'recording'
                  ? `Recording · ${Math.floor(seconds)}s · stops at ${PACK_WORKING_VIDEO_MAX_SECONDS}s (${remaining}s left)`
                  : 'Camera ready. Tap Start recording.'}
              </p>
              <div className="actions">
                {phase === 'recording' ? (
                  <button type="button" className="primary" onClick={() => cameraRef.current?.stop()}>Stop & save</button>
                ) : (
                  <button type="button" className="primary" disabled={phase !== 'preview'} onClick={startRecording}>Start recording</button>
                )}
                <button type="button" className="secondary" onClick={closeCamera}>Cancel</button>
              </div>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
