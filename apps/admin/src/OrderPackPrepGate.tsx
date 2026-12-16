import { useEffect, useRef, useState } from 'react';
import { ORDER_PACK_GUIDE, setClerkGuideSkippedToday } from './clerkGuides';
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

function distanceFromBottom(el: HTMLElement) {
  return el.scrollHeight - (el.scrollTop + el.clientHeight);
}

/** Latch at the bottom; only unlock after scrolling clearly back up. */
function updateReadAll(el: HTMLElement, wasRead: boolean) {
  const left = distanceFromBottom(el);
  if (wasRead) return left > 72 ? false : true;
  return left <= 28;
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
  const [skipToday, setSkipToday] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setReadAll(false);
    const check = () => setReadAll((was) => updateReadAll(el, was));
    check();
    const t = window.setTimeout(check, 50);
    el.addEventListener('scroll', check, { passive: true });
    return () => {
      window.clearTimeout(t);
      el.removeEventListener('scroll', check);
    };
  }, [orderKey]);

  const canContinue = readAll && gotItem && printedLabel;

  function continuePrep() {
    if (skipToday) setClerkGuideSkippedToday(guide.id);
    markOrderPackPrepDone(orderKey);
    onReady();
  }

  return (
    <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby="order-pack-prep-title">
      <div className="receive-rules-card">
        <h2 id="order-pack-prep-title">{guide.headline}</h2>
        <p className="receive-rules-sub">{guide.sub} · scroll all the way down</p>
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
        </div>
        <div className="receive-rules-footer">
          <button
            type="button"
            className="receive-rules-continue"
            disabled={!canContinue}
            onClick={continuePrep}
          >
            {!readAll
              ? 'Scroll to the bottom first'
              : !gotItem || !printedLabel
                ? 'Check the first two steps'
                : guide.continueLabel}
          </button>
          <label className={`receive-rules-skip-today${readAll ? '' : ' receive-rules-skip-today-reserve'}`}>
            <input
              type="checkbox"
              checked={skipToday}
              disabled={!readAll}
              onChange={(e) => setSkipToday(e.target.checked)}
            />
            Don’t ask again for today
          </label>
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
