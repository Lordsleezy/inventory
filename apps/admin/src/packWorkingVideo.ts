export const PACK_WORKING_VIDEO_MAX_SECONDS = 30;

export type PackWorkingVideoResult = {
  file: File;
  mimeType: string;
  seconds: number;
};

export type PackWorkingCamera = {
  start: (
    onFinish: (result: PackWorkingVideoResult) => void,
    onError: (error: Error) => void,
    onTick?: (seconds: number) => void,
  ) => void;
  stop: () => void;
  abort: () => void;
};

function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type)) || null;
}

function videoExt(mimeType: string): string {
  return mimeType.includes('webm') ? 'webm' : 'mp4';
}

async function openCameraStream(): Promise<MediaStream> {
  const video = {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1280, max: 1280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 24, max: 30 },
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true, video });
  } catch (err) {
    const message = err instanceof Error ? `${err.name} ${err.message}` : String(err);
    if (!/audio|NotFound|NotAllowed|NotReadable|Overconstrained|AbortError/i.test(message)) throw err;
    return navigator.mediaDevices.getUserMedia({ audio: false, video });
  }
}

/** Open the camera preview. Recording starts only when the caller taps Start. */
export async function openPackWorkingCamera(preview: HTMLVideoElement): Promise<PackWorkingCamera> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is unavailable on this device. Pick a video from the library instead.');
  }
  const mimeType = pickMimeType();
  if (!mimeType) {
    throw new Error('No supported video encoder. Pick a video from the library instead.');
  }
  const stream = await openCameraStream();
  preview.srcObject = stream;
  preview.muted = true;
  preview.playsInline = true;
  void preview.play().catch(() => undefined);

  let recorder: MediaRecorder | null = null;
  let tick = 0;
  let timeout = 0;
  let aborted = false;

  const release = () => {
    if (tick) window.clearInterval(tick);
    if (timeout) window.clearTimeout(timeout);
    tick = 0;
    timeout = 0;
    stream.getTracks().forEach((track) => track.stop());
    preview.srcObject = null;
  };

  return {
    start(onFinish, onError, onTick) {
      if (recorder && recorder.state !== 'inactive') return;
      aborted = false;
      const pieces: Blob[] = [];
      const started = Date.now();
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 900_000,
        audioBitsPerSecond: 48_000,
      });
      recorder.ondataavailable = (event) => {
        if (event.data.size) pieces.push(event.data);
      };
      tick = window.setInterval(() => {
        onTick?.(Math.min(PACK_WORKING_VIDEO_MAX_SECONDS, (Date.now() - started) / 1000));
      }, 200);
      timeout = window.setTimeout(() => {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
      }, PACK_WORKING_VIDEO_MAX_SECONDS * 1000);
      recorder.onerror = () => onError(new Error('Video recording failed. Try again.'));
      recorder.onstop = () => {
        const wasAborted = aborted;
        release();
        if (wasAborted) return;
        const seconds = (Date.now() - started) / 1000;
        if (seconds < 2) {
          onError(new Error('Record at least a couple seconds of the item working.'));
          return;
        }
        const blob = new Blob(pieces, { type: mimeType });
        if (blob.size < 1024) {
          onError(new Error('That video came through empty. Try again.'));
          return;
        }
        const ext = videoExt(mimeType);
        onFinish({
          file: new File([blob], `working-${Date.now()}.${ext}`, { type: mimeType, lastModified: Date.now() }),
          mimeType,
          seconds,
        });
      };
      recorder.start(1000);
    },
    stop() {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    },
    abort() {
      aborted = true;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      else release();
    },
  };
}
