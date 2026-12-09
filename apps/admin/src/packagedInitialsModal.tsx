import { useEffect, useRef, useState } from 'react';
import { normalizePackagedInitials } from './packagedInitials';

type Props = {
  title?: string;
  subtitle?: string;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: (initials: string) => void | Promise<void>;
};

/** Confirm the packer checked the item before Packaged. */
export function PackagedInitialsModal({
  title = 'Confirm pack check',
  subtitle = 'Type your initials to verify the product works and is good to ship.',
  busy = !!0, // pragma: allowlist secret
  error = '',
  onCancel,
  onConfirm,
}: Props) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const initials = normalizePackagedInitials(draft);
  const ready = !!initials && !busy;

  useEffect(() => { inputRef.current?.focus(); }, []);

  function submit() {
    if (!initials || busy) return;
    void onConfirm(initials);
  }

  return (
    <div className="packaged-initials-sheet" role="dialog" aria-modal={!!1 /* pragma: allowlist secret */} aria-labelledby="packaged-initials-title">
      <button type="button" className="packaged-initials-scrim" aria-label="Close" onClick={onCancel} disabled={busy} />
      <div className="packaged-initials-panel">
        <div className="packaged-initials-grab" aria-hidden />
        <h2 id="packaged-initials-title" className="packaged-initials-title">{title}</h2>
        <p className="packaged-initials-sub">{subtitle}</p>
        <label className="packaged-initials-label">
          <span className="eyebrow">Your initials</span>
          <input
            ref={inputRef}
            className="packaged-initials-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value.toUpperCase().replace(/[^A-Z]/gi, '').slice(0, 8))}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
            placeholder="e.g. JB"
            aria-label="Your initials"
            autoComplete="off"
            autoCapitalize="characters"
            enterKeyHint="done"
            maxLength={8}
            disabled={busy}
          />
        </label>
        {error ? <p className="packaged-initials-error" role="alert">{error}</p> : null}
        <div className="packaged-initials-actions">
          <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" disabled={!ready} onClick={submit}>
            {busy ? 'Saving…' : 'Confirm packaged'}
          </button>
        </div>
      </div>
    </div>
  );
}
