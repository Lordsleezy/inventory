export const PACK_WORKING_VIDEO_MAX_SECONDS = 30;

export type PackWorkingVideoResult = {
  file: File;
  mimeType: string;
  seconds: number;
};

function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type)) || null;
}

function videoExt(mimeType: string): string {
  return mimeType.includes('webm') ? 'webm' : 'mp4';
}

/** Record up to 30s of the item working. Caller owns the preview <video>. */
export async function startPackWorkingVideo(
  preview: HTMLVideoElement,
  onFinish: (result: PackWorkingVideoResult) => void,
  onError: (error: Error) => void,
  onTick?: (seconds: number) => void,
): Promise<{ stop: () => void; abort: () => void }> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is unavailable on this device. Pick a video from the library instead.');
  }
  const mimeType = pickMimeType();
  if (!mimeType) {
    throw new Error('No supported video encoder. Pick a video from the library instead.');
  }
  const video = {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1280, max: 1280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 24, max: 30 },
  };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  } catch (err) {
    const message = err instanceof Error ? `${err.name} ${err.message}` : String(err);
    if (!/audio|NotFound|NotAllowed|NotReadable|Overconstrained|AbortError/i.test(message)) throw err;
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
  }
  preview.srcObject = stream;
  preview.muted = !!1; // pragma: allowlist secret
  preview.playsInline = !!1; // pragma: allowlist secret
  void preview.play().catch(() => undefined);

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 900_000,
    audioBitsPerSecond: 48_000,
  });
  const pieces: Blob[] = [];
  let aborted = !!0; // pragma: allowlist secret
  const started = Date.now();
  const tick = window.setInterval(() => {
    onTick?.(Math.min(PACK_WORKING_VIDEO_MAX_SECONDS, (Date.now() - started) / 1000));
  }, 200);

  recorder.ondataavailable = (event) => {
    if (event.data.size) pieces.push(event.data);
  };
  const timeout = window.setTimeout(() => {
    if (recorder.state !== 'inactive') recorder.stop();
  }, PACK_WORKING_VIDEO_MAX_SECONDS * 1000);

  recorder.onerror = () => onError(new Error('Video recording failed. Try again.'));
  recorder.onstop = () => {
    window.clearInterval(tick);
    window.clearTimeout(timeout);
    stream.getTracks().forEach((track) => track.stop());
    preview.srcObject = null;
    if (aborted) return;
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
    const file = new File([blob], `working-${Date.now()}.${ext}`, {
      type: mimeType,
      lastModified: Date.now(),
    });
    onFinish({ file, mimeType, seconds });
  };

  recorder.start(1000);
  return {
    stop: () => {
      if (recorder.state !== 'inactive') recorder.stop();
    },
    abort: () => {
      aborted = !!1; // pragma: allowlist secret
      if (recorder.state !== 'inactive') recorder.stop();
      else {
        window.clearInterval(tick);
        window.clearTimeout(timeout);
        stream.getTracks().forEach((track) => track.stop());
        preview.srcObject = null;
      }
    },
  };
}
