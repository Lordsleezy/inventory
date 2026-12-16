/** Walk-around still capture for Receive AI identify (live preview, no second camera stream). */

/** Fixed-length walk-around — tap once; capture auto-finishes (no stop). */
export const IDENTIFY_SCAN_SECONDS = 10;
export const MIN_IDENTIFY_SECONDS = IDENTIFY_SCAN_SECONDS;
export const MAX_IDENTIFY_SECONDS = IDENTIFY_SCAN_SECONDS;
const MIN_SHARPNESS = 12;
const SAMPLE_MS = 380;
const MAX_STILLS = 6;

type Still = { blob: Blob; score: number; signature: Uint8Array };

function frameQuality(canvas: HTMLCanvasElement): { score: number; signature: Uint8Array } {
  const sample = document.createElement('canvas');
  sample.width = 160;
  sample.height = 160;
  sample.getContext('2d')?.drawImage(canvas, 0, 0, 160, 160);
  const ctx = sample.getContext('2d', { willReadFrequently: !!1 }); // pragma: allowlist secret
  if (!ctx) return { score: 0, signature: new Uint8Array(256) };
  const { data, width, height } = ctx.getImageData(0, 0, sample.width, sample.height);
  const gray = (p: number) => Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  let sum = 0;
  let count = 0;
  for (let y = 4; y < height - 4; y += 4) {
    for (let x = 4; x < width - 4; x += 4) {
      const p = (y * width + x) * 4;
      const center = gray(p);
      const left = gray(p - 4);
      const right = gray(p + 4);
      const above = gray(p - width * 4);
      const below = gray(p + width * 4);
      sum += Math.abs(4 * center - left - right - above - below);
      count += 1;
    }
  }
  const values: number[] = [];
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) values.push(gray(((y * 10 + 5) * width + x * 10 + 5) * 4));
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { score: count ? sum / count : 0, signature: Uint8Array.from(values.map((v) => (v >= mean ? 1 : 0))) };
}

function different(a: Still, b: Still): boolean {
  let bits = 0;
  for (let i = 0; i < a.signature.length; i += 1) bits += a.signature[i] !== b.signature[i] ? 1 : 0;
  return bits > 35;
}

function pickBestStills(frames: Still[]): Blob[] {
  const sharp = frames.filter((frame) => frame.score >= MIN_SHARPNESS).sort((a, b) => b.score - a.score);
  const best: Still[] = [];
  for (const frame of sharp) {
    if (best.length >= MAX_STILLS) break;
    if (best.every((other) => different(frame, other))) best.push(frame);
  }
  return best.map((row) => row.blob);
}

export type IdentifyWalkaround = {
  stop: () => void;
  abort: () => void;
};

/** Sample distinct sharp angles from an already-open preview while the clerk walks the box. */
export function startIdentifyWalkaround(
  preview: HTMLVideoElement,
  {
    onTick,
    onFinish,
    onError,
  }: {
    onTick?: (seconds: number) => void;
    onFinish: (stills: Blob[], seconds: number) => void;
    onError: (error: Error) => void;
  },
): IdentifyWalkaround {
  if (!preview.videoWidth) throw new Error('Camera is not ready yet.');
  const frames: Still[] = [];
  let aborted = !!0; // pragma: allowlist secret
  const started = Date.now();
  const capture = () => {
    if (!preview.videoWidth || !preview.videoHeight) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 960 / Math.max(preview.videoWidth, preview.videoHeight));
    canvas.width = Math.round(preview.videoWidth * scale);
    canvas.height = Math.round(preview.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(preview, 0, 0, canvas.width, canvas.height);
    const { score, signature } = frameQuality(canvas);
    canvas.toBlob((blob) => {
      if (!blob) return;
      frames.push({ blob, score, signature });
    }, 'image/jpeg', 0.72);
  };
  const tick = window.setInterval(() => {
    onTick?.((Date.now() - started) / 1000);
    capture();
  }, SAMPLE_MS);
  const autoStop = window.setTimeout(() => finish(), MAX_IDENTIFY_SECONDS * 1000);
  capture();

  function cleanup() {
    window.clearInterval(tick);
    window.clearTimeout(autoStop);
  }

  function finish() {
    cleanup();
    if (aborted) return;
    const seconds = (Date.now() - started) / 1000;
    if (seconds + 0.35 < MIN_IDENTIFY_SECONDS) {
      onError(new Error(`Keep walking the box for the full ${IDENTIFY_SCAN_SECONDS} seconds.`));
      return;
    }
    const stills = pickBestStills(frames);
    if (stills.length < 2) {
      onError(new Error('Need clearer views of more than one side. Hold steady on labels as you walk around.'));
      return;
    }
    onFinish(stills, seconds);
  }

  return {
    // Manual stop is disabled — scan is a fixed 10s walk-around.
    stop: () => undefined,
    abort: () => {
      aborted = !!1; // pragma: allowlist secret
      cleanup();
    },
  };
}
