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

function nearBottom(el: HTMLElement) {
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
}

/** Blocking job guide — scroll to the end, then continue. Same shell as Receive. */
export function ClerkGuideGate({ guide, onContinue, onBack, backLabel = 'Back' }: Props) {
  const [readAll, setReadAll] = useState(false);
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
  }, [guide.id]);

  return (
    <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby={`clerk-guide-${guide.id}`}>
      <div className="receive-rules-card">
        <h2 id={`clerk-guide-${guide.id}`}>{guide.headline}</h2>
        <p className="receive-rules-sub">{guide.sub} · scroll to the end</p>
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
            disabled={!readAll}
            onClick={onContinue}
          >
            {readAll ? guide.continueLabel : 'Scroll to the bottom first'}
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
