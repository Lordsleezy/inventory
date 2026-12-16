import { useEffect, useRef, useState } from 'react';
import { ORDER_PACK_GUIDE } from './clerkGuides';
import './receive-rules-gate.css';

type Props = {
  orderKey: string;
  onReady: () => void;
  onCancel?: () => void;
};

const STORAGE_PREFIX = 'floor:order-pack-prep:';

export function orderPackPrepDone(orderKey: string) {
  try {
    return sessionStorage.getItem(STORAGE_PREFIX + orderKey) === '1';
  } catch {
    return false;
  }
}

export function markOrderPackPrepDone(orderKey: string) {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + orderKey, '1');
  } catch { /* ignore */ }
}

function nearBottom(el: HTMLElement) {
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
}

/**
 * To ship — must confirm grab + print label before packing UI.
 * Checklist is read fully; first two steps require explicit checks.
 */
export function OrderPackPrepGate({ orderKey, onReady, onCancel }: Props) {
  const guide = ORDER_PACK_GUIDE;
  const [readAll, setReadAll] = useState(false);
  const [gotItem, setGotItem] = useState(false);
  const [printedLabel, setPrintedLabel] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () => setReadAll(nearBottom(el));
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', check);
      ro?.disconnect();
    };
  }, [orderKey]);

  const canContinue = readAll && gotItem && printedLabel;

  return (
    <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby="order-pack-prep-title">
      <div className="receive-rules-card">
        <h2 id="order-pack-prep-title">{guide.headline}</h2>
        <p className="receive-rules-sub">{guide.sub}</p>
        <div className="receive-rules-scroll-wrap">
          <div
            className={`receive-rules-scroll${readAll ? ' receive-rules-scroll-done' : ''}`}
            tabIndex={0}
            ref={scrollRef}
          >
            <ol className="receive-rules-list">
              {guide.steps.map((step) => (
                <li key={step.title}>
                  <strong>{step.title}</strong>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
            <div className="clerk-pack-checks">
              <label className="clerk-pack-check">
                <input type="checkbox" checked={gotItem} onChange={(e) => setGotItem(e.target.checked)} />
                <span>I have the correct item in hand</span>
              </label>
              <label className="clerk-pack-check">
                <input type="checkbox" checked={printedLabel} onChange={(e) => setPrintedLabel(e.target.checked)} />
                <span>I printed this order&apos;s shipping label</span>
              </label>
            </div>
            <p className="receive-rules-end-mark">— End of checklist —</p>
          </div>
          {!readAll ? (
            <div className="receive-rules-more" aria-hidden>
              ↓ Scroll for more
            </div>
          ) : null}
        </div>
        <div className="receive-rules-footer">
          <button
            type="button"
            className="receive-rules-continue"
            disabled={!canContinue}
            onClick={() => {
              markOrderPackPrepDone(orderKey);
              onReady();
            }}
          >
            {!readAll
              ? 'Scroll to the bottom first'
              : !gotItem || !printedLabel
                ? 'Check the first two steps'
                : guide.continueLabel}
          </button>
          {onCancel ? (
            <button type="button" className="receive-rules-back" onClick={onCancel}>
              Back to list
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
