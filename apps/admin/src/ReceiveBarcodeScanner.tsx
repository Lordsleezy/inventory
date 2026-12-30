import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { scannerLifecycle } from './scannerLifecycle';
import { normalizeUpc } from './upcValidate';
import { acceptReceiveScanCode, isManufacturerCode } from '../../../shared/manufacturer-code.mjs';
import { IDENTIFY_SCAN_SECONDS, startIdentifyWalkaround, type IdentifyWalkaround } from './receiveIdentifyCapture';

const FORMATS = ['UPC-A', 'UPC-E', 'EAN-13', 'EAN-8', 'Code128', 'QRCode'] as const;

function checkDigitOk(code: string) {
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += Number(code[i]) * weight;
  }
  return Number(code.at(-1)) === (10 - (sum % 10)) % 10;
}

/** UPC/EAN digits, or manufacturer carton Code-128 / QR SKUs. */
export function acceptedBarcode(raw: string): string | null {
  const manufacturer = acceptReceiveScanCode(raw);
  if (manufacturer && isManufacturerCode(manufacturer)) return manufacturer;
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 8 && digits[0] !== '0') return checkDigitOk(digits) ? digits : null;
  const parsed = normalizeUpc(digits);
  return parsed.ok ? digits : null;
}

function beep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.07);
    osc.onended = () => void ctx.close();
  } catch { /* a silent read is still a read */ }
  navigator.vibrate?.(60);
}

function cameraErrorMessage(e: unknown) {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera permission is blocked. On the Moto: Settings → Apps → Chrome (or Floor) → Permissions → Camera → Allow, then open Receive again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera found on this phone.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is in use by another app. Close it, then tap Tap to start camera.';
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return 'This browser has no camera.';
  }
  return 'Camera unavailable. Type the digits under the barcode, or tap Tap to start camera.';
}

export function ReceiveBarcodeScanner({ onDetect, onClose, mode = 'barcode', onPhoto, onDefective, onSkip, skipLabel, banner, identifying = !!0, identifyingStatus = '', noteStorageKey }: {
  onDetect: (code: string) => void;
  onClose: () => void;
  mode?: 'barcode' | 'photo';
  /** One or more walk-around stills from the live camera. */
  onPhoto?: (files: File[], note?: string) => void;
  onSkip?: () => void;
  skipLabel?: string;
  /** Photo mode: skip the Gemini scan and save a title as do-not-list defective. */
  onDefective?: () => void;
  banner?: ReactNode;
  /** Set while No-barcode photo identify is in flight. */
  identifying?: boolean;
  identifyingStatus?: string;
  /** Persist the clerk description across camera remounts during identify. */
  noteStorageKey?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const detect = useRef(onDetect);
  detect.current = onDetect;
  const photoMode = useRef(mode === 'photo');
  photoMode.current = mode === 'photo';
  const [err, setErr] = useState('');
  const [typed, setTyped] = useState('');
  const [clerkNote, setClerkNote] = useState(() => {
    if (mode !== 'photo' || !noteStorageKey) return '';
    try { return sessionStorage.getItem(noteStorageKey) || ''; } catch { return ''; }
  });
  const [noteOpen, setNoteOpen] = useState(() => {
    if (mode !== 'photo' || !noteStorageKey) return !!0;
    try { return Boolean((sessionStorage.getItem(noteStorageKey) || '').trim()); } catch { return !!0; }
  });
  useEffect(() => {
    if (mode !== 'photo' || !noteStorageKey) return;
    try {
      if (clerkNote.trim()) sessionStorage.setItem(noteStorageKey, clerkNote);
      else sessionStorage.removeItem(noteStorageKey);
    } catch { /* private mode */ }
  }, [clerkNote, mode, noteStorageKey]);
  const [torchOn, setTorchOn] = useState(false);
  const [torchOk, setTorchOk] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [starting, setStarting] = useState(true);
  const [recording, setRecording] = useState(!!0); // pragma: allowlist secret
  const [recordSeconds, setRecordSeconds] = useState(0);
  const track = useRef<MediaStreamTrack | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const walkaround = useRef<IdentifyWalkaround | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const stopCamera = useRef<((dismiss: boolean) => void) | null>(null);
  const startScanLoop = useRef<(() => void) | null>(null);

  useEffect(() => () => { walkaround.current?.abort(); walkaround.current = null; }, []);

  useEffect(() => {
    document.body.classList.add('receive-scanner-open');
    return () => { document.body.classList.remove('receive-scanner-open'); };
  }, []);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let busy = false;
    let last = '';
    let hits = 0;
    let frame = 0;
    const userClose = { current: false };
    const halt = () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
      stream?.getTracks().forEach(item => item.stop());
      stream = null;
      streamRef.current = null;
      const el = video.current;
      if (el) {
        el.pause();
        el.srcObject = null;
      }
    };
    const lifecycle = scannerLifecycle(document, window, video.current, () => {
      halt();
      if (userClose.current) close.current();
    });
    stopCamera.current = dismiss => {
      userClose.current = dismiss;
      lifecycle.stop();
    };

    const wireVideo = async (next: MediaStream) => {
      const el = video.current;
      if (!el) throw new Error('Camera view is missing.');
      el.srcObject = next;
      el.muted = true;
      el.defaultMuted = true;
      el.playsInline = true;
      el.setAttribute('playsinline', 'true');
      el.setAttribute('webkit-playsinline', 'true');
      el.setAttribute('autoplay', 'true');
      try {
        await el.play();
        setNeedsTap(false);
      } catch {
        // Android Chrome often needs a tap after getUserMedia; show an explicit start control.
        setNeedsTap(true);
      }
      const videoTrack = next.getVideoTracks()[0];
      track.current = videoTrack || null;
      try {
        const caps = videoTrack?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
        // iPhone Safari has no torch API — Light stays hidden. Moto/Chrome expose caps.torch.
        setTorchOk(Boolean(caps?.torch));
      } catch {
        setTorchOk(false);
      }
    };

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    type ReadBarcodes = typeof import('zxing-wasm/reader').readBarcodes;
    let readBarcodes: ReadBarcodes | null = null;
    const scan = async () => {
      const el = video.current;
      if (stopped || lifecycle.stopped || photoMode.current || !el) return;
      frame = window.requestAnimationFrame(() => void scan());
      if (busy || !el.videoWidth || !ctx || !readBarcodes) return;
      busy = true;
      try {
        canvas.width = el.videoWidth;
        canvas.height = el.videoHeight;
        ctx.drawImage(el, 0, 0);
        const found = await readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), {
          formats: [...FORMATS],
          tryHarder: true,
          maxNumberOfSymbols: 1,
        });
        const code = acceptedBarcode(found.find(row => row.isValid !== false)?.text || '');
        if (!code || stopped) { if (!code) { last = ''; hits = 0; } return; }
        if (code === last) hits += 1;
        else { last = code; hits = 1; }
        if (hits >= 2 && !stopped) {
          beep();
          stopCamera.current?.(false);
          detect.current(code);
        }
      } catch { /* keep scanning */ }
      finally { busy = false; }
    };
    startScanLoop.current = () => {
      if (stopped || lifecycle.stopped || photoMode.current) return;
      frame = window.requestAnimationFrame(() => void scan());
    };

    void (async () => {
      try {
        setStarting(true);
        setErr('');
        const zxing = await import('zxing-wasm/reader');
        await zxing.prepareZXingModule({ fireImmediately: true });
        readBarcodes = zxing.readBarcodes;
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera.');
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (stopped) { stream.getTracks().forEach(item => item.stop()); return; }
        // attach() releases tracks when the page is already backgrounded. Never fail silently —
        // Android Chrome shows a gray play icon on an empty <video> with no error text.
        if (!lifecycle.attach(stream)) {
          stream = null;
          streamRef.current = null;
          setStarting(false);
          setNeedsTap(true);
          setErr('Camera paused. Tap Tap to start camera, or type the UPC below.');
          return;
        }
        streamRef.current = stream;
        if (stopped) { stream.getTracks().forEach(item => item.stop()); return; }
        await wireVideo(stream);
        setStarting(false);
        startScanLoop.current?.();
      } catch (e) {
        setStarting(false);
        setNeedsTap(true);
        setErr(cameraErrorMessage(e));
      }
    })();
    return () => {
      userClose.current = false;
      halt();
      lifecycle.stop();
    };
  }, []);

  async function startFromTap() {
    setErr('');
    const el = video.current;
    const existing = streamRef.current;
    try {
      if (existing && el) {
        el.srcObject = existing;
        el.muted = true;
        el.playsInline = true;
        await el.play();
        setNeedsTap(false);
        startScanLoop.current?.();
        return;
      }
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = next;
      if (!el) throw new Error('Camera view is missing.');
      el.srcObject = next;
      el.muted = true;
      el.defaultMuted = true;
      el.playsInline = true;
      el.setAttribute('playsinline', 'true');
      el.setAttribute('webkit-playsinline', 'true');
      await el.play();
      const videoTrack = next.getVideoTracks()[0];
      track.current = videoTrack || null;
      try {
        const caps = videoTrack?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
        setTorchOk(Boolean(caps?.torch));
      } catch {
        setTorchOk(false);
      }
      setNeedsTap(false);
      startScanLoop.current?.();
    } catch (e) {
      setNeedsTap(true);
      setErr(cameraErrorMessage(e));
    }
  }

  async function toggleTorch() {
    const videoTrack = track.current;
    if (!videoTrack || !torchOk) return;
    const next = !torchOn;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      // iPhone / browsers without a torch — hide Light instead of leaving a dead button.
      setTorchOn(false);
      setTorchOk(false);
    }
  }

  /** Always dismiss: lifecycle.stop() is a no-op when the camera already halted (iOS visibility blip). */
  function dismissScanner() {
    walkaround.current?.abort();
    walkaround.current = null;
    stopCamera.current?.(!!1); // pragma: allowlist secret
    close.current();
  }

  function startWalkaround() {
    if (identifying || walkaround.current) return;
    const el = video.current;
    if (!el?.videoWidth) { setErr('Camera is not ready yet.'); return; }
    setErr('');
    setRecordSeconds(0);
    try {
      walkaround.current = startIdentifyWalkaround(el, {
        onTick: (seconds) => setRecordSeconds(seconds),
        onFinish: (stills) => {
          walkaround.current = null;
          setRecording(!!0); // pragma: allowlist secret
          setRecordSeconds(0);
          const files = stills.map((blob, index) => new File([blob], `item-${index + 1}.jpg`, { type: 'image/jpeg' }));
          onPhoto?.(files, clerkNote.trim() || undefined);
        },
        onError: (error) => {
          walkaround.current = null;
          setRecording(!!0); // pragma: allowlist secret
          setRecordSeconds(0);
          setErr(error.message || 'Scan failed. Try again.');
        },
      });
      setRecording(!!1); // pragma: allowlist secret
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Camera is not ready yet.');
    }
  }

  function submitTyped() {
    const raw = typed.trim();
    // Empty Look up / Bluetooth Enter with no digits must not show a validation error.
    if (!raw) { setErr(''); return; }
    const code = acceptedBarcode(raw);
    if (!code) { setErr('That is not a valid UPC or EAN.'); return; }
    beep();
    stopCamera.current?.(false);
    onDetect(code);
  }

  return createPortal(
    <div className={`receive-scanner${mode === 'photo' ? ' receive-scanner-photo' : ''}`} role="dialog" aria-modal={!!1} aria-label={mode === 'photo' ? 'Scan item box' : 'Scan barcode'}>
      <video ref={video} playsInline muted autoPlay />
      <div className="receive-scanner-shade" />
      {mode === 'barcode' && (
        <div className="receive-scanner-frame" aria-hidden={!!1}>
          <i className="receive-scanner-corner is-tl" />
          <i className="receive-scanner-corner is-tr" />
          <i className="receive-scanner-corner is-bl" />
          <i className="receive-scanner-corner is-br" />
          <span className="receive-scanner-line" />
        </div>
      )}
      {mode === 'barcode' && <p className="receive-scanner-hint">Align the barcode in the frame</p>}
      <div className="receive-scanner-bar">
        <button type="button" onClick={dismissScanner}>Close</button>
        {torchOk ? (
          <button type="button" onClick={() => void toggleTorch()}>{torchOn ? 'Light off' : 'Light'}</button>
        ) : null}
        {mode === 'photo' && (
          <button type="button" className={clerkNote.trim() ? 'is-on' : undefined} onClick={() => setNoteOpen(!!1)}>
            {clerkNote.trim() ? 'Description · added' : 'Description'}
          </button>
        )}
      </div>
            {mode === 'photo' && noteOpen && (
        <div className="receive-scanner-note" role="dialog" aria-label="Item description for AI">
          <label>
            Note for photo identify
            <textarea
              value={clerkNote}
              autoFocus
              rows={4}
              maxLength={400}
              placeholder="PawGiant 40 inch dog fence — brand, what it is, size, color"
              onChange={event => setClerkNote(event.target.value)}
            />
          </label>
          <p className="receive-scanner-note-hint">This is not a search. After you save the note, tap scan — a 20 second walk-around captures every side.</p>
          <div className="receive-scanner-note-actions">
            <button type="button" className="secondary" onClick={() => { setClerkNote(''); setNoteOpen(!!0); }}>Clear</button>
            <button type="button" onClick={() => setNoteOpen(!!0)}>Done — then scan the box</button>
          </div>
        </div>
      )}
      {identifying && (
        <p className="receive-scanner-status" role="status">{identifyingStatus || 'Identifying product… Keep this screen open.'}</p>
      )}
      {banner}
      {starting && !err && !needsTap && <p className="receive-scanner-status" role="status">Starting camera…</p>}
      {needsTap && (
        <button type="button" className="receive-scanner-start" onClick={() => void startFromTap()}>
          Tap to start camera
        </button>
      )}
      {err && <p className="receive-scanner-error" role="alert">{err}</p>}
      {mode === 'photo' && recording && (
        <p className="receive-scanner-status" role="status">
          {`Walk every side of the box… ${Math.max(0, Math.ceil(IDENTIFY_SCAN_SECONDS - recordSeconds))}s`}
        </p>
      )}
      {mode === 'photo' && (
        <div className="receive-scanner-shutter-bar">
          {onDefective ? (
            <button type="button" className="receive-scanner-defective" disabled={recording || identifying} onClick={() => { walkaround.current?.abort(); stopCamera.current?.(!!1); onDefective(); }}>Defective</button>
          ) : <span />}
          <button
            type="button"
            className={`receive-scanner-shutter${recording ? ' is-recording' : ''}`}
            aria-label={recording ? 'Scanning box' : 'Start 20 second box scan'}
            onClick={startWalkaround}
            disabled={identifying || recording}
          />
          <span />
        </div>
      )}
      {mode === 'barcode' && <form className="receive-scanner-type" onSubmit={event => { event.preventDefault(); submitTyped(); }}>
        <label>Type UPC<input inputMode="numeric" autoComplete="off" value={typed} onChange={event => { setTyped(event.target.value); if (err) setErr(''); }} /></label>
        <button type="submit">Look up</button>
        {onSkip && <button type="button" className="receive-scanner-skip" onClick={onSkip}>{skipLabel || 'Skip'}</button>}
      </form>}
    </div>,
    document.body,
  );
}
