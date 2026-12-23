import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { labelCostDraft, parseLabelCostCents } from './labelCost';

type Props = {
  orderLabel: string;
  currentCents?: number | null;
  busy?: boolean;
  error?: string;
  onSave: (cents: number) => void | Promise<void>;
};

/** Required after a label upload. The order flow waits until the price is saved. */
export function LabelCostModal({ orderLabel, currentCents, busy = !!0, error = '', onSave }: Props) { // pragma: allowlist secret
  const [draft, setDraft] = useState(() => labelCostDraft(currentCents));
  const [localError, setLocalError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cents = parseLabelCostCents(draft);

  useEffect(() => { inputRef.current?.focus(); }, []);

  function submit() {
    if (busy) return;
    if (cents == null) {
      setLocalError('Enter the label price in dollars, from $0 to $500.');
      return;
    }
    setLocalError('');
    void onSave(cents);
  }

  const sheet = (
    <div className="packaged-initials-sheet label-cost-sheet" role="dialog" aria-modal={!!1 /* pragma: allowlist secret */} aria-labelledby="label-cost-title">
      <div className="packaged-initials-scrim" aria-hidden />
      <div className="packaged-initials-panel">
        <div className="packaged-initials-grab" aria-hidden />
        <h2 id="label-cost-title" className="packaged-initials-title">Label price</h2>
        <p className="packaged-initials-sub">The label uploaded. Enter what this label cost before continuing. {orderLabel}</p>
        <label className="packaged-initials-label">
          <span className="eyebrow">Price paid (USD)</span>
          <input
            ref={inputRef}
            className="packaged-initials-input label-cost-input"
            inputMode="decimal"
            value={draft}
            onChange={(e) => { setDraft(e.target.value); setLocalError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
            placeholder="0.00"
            aria-label="Label price in dollars"
            autoComplete="off"
            enterKeyHint="done"
            disabled={busy}
          />
        </label>
        {(localError || error) ? <p className="packaged-initials-error" role="alert">{localError || error}</p> : null}
        <div className="packaged-initials-actions">
          <button type="button" className="primary" disabled={busy || cents == null} onClick={submit}>
            {busy ? 'Saving…' : 'Save label price'}
          </button>
        </div>
      </div>
    </div>
  );
  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}
