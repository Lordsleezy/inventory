import { useEffect, useRef, useState } from 'react';
import type { ClerkGuide } from './clerkGuides';
import './receive-rules-gate.css';

type Props = {
  guide: ClerkGuide;
  onContinue: () => void;
  /** Optional secondary action (e.g. Back). */
  onBack?: () => void;
  backLabel?: string;
};

function distanceFromBottom(el: HTMLElement) {
  return el.scrollHeight - (el.scrollTop + el.clientHeight);
}

/** Latch at the bottom; only unlock after scrolling clearly back up. */
function updateReadAll(el: HTMLElement, wasRead: boolean) {
  const left = distanceFromBottom(el);
  if (wasRead) return left > 72 ? false : true;
  return left <= 28;
}

/** Blocking job guide — scroll to the end, then continue. Same shell as Receive. */
export function ClerkGuideGate({ guide, onContinue, onBack, backLabel = 'Back' }: Props) {
  const [readAll, setReadAll] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setReadAll(false);
    const check = () => setReadAll((was) => updateReadAll(el, was));
    // Layout may settle after paint — re-check so short/tall guides both lock correctly.
    check();
    const t = window.setTimeout(check, 50);
    el.addEventListener('scroll', check, { passive: true });
    return () => {
      window.clearTimeout(t);
      el.removeEventListener('scroll', check);
    };
  }, [guide.id]);

  return (
    <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby={`clerk-guide-${guide.id}`}>
      <div className="receive-rules-card">
        <h2 id={`clerk-guide-${guide.id}`}>{guide.headline}</h2>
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
            <p className="receive-rules-end-mark">— End of checklist —</p>
          </div>
        </div>
        <div className="receive-rules-footer">
          <button
            type="button"
            className="receive-rules-continue"
            disabled={!readAll}
            onClick={onContinue}
          >
            {readAll ? guide.continueLabel : 'Scroll to bottom to continue'}
          </button>
          {onBack ? (
            <button type="button" className="receive-rules-back" onClick={onBack}>
              {backLabel}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
