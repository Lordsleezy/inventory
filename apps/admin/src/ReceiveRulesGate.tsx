import { useEffect, useRef, useState } from 'react';
import { useHideClerkGuides } from './clerkGuideVisibility';
import { checklistReachedEnd } from './checklistScroll';
import './receive-rules-gate.css';

export type ReceiveEntryMethod = 'barcode' | 'video' | 'manual';

const SKIP_DAY_KEY = 'floor:receive-rules-skip-day';

/** Local calendar day YYYY-MM-DD for “don’t ask again today”. */
export function receiveRulesDayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isReceiveRulesSkippedToday(now = new Date()) {
  try {
    return localStorage.getItem(SKIP_DAY_KEY) === receiveRulesDayKey(now);
  } catch {
    return false;
  }
}

export function setReceiveRulesSkippedToday(now = new Date()) {
  try {
    localStorage.setItem(SKIP_DAY_KEY, receiveRulesDayKey(now));
  } catch {
    /* private mode */
  }
}

export const RECEIVE_CHECKLIST: { title: string; body: string }[] = [
  {
    title: '1. Find the UPC',
    body: 'Look on the box for a barcode with a number under it. A real UPC is only digits (no letters), usually 12 numbers. Example: 885909950824. If it has letters, or it’s a model like V81281BR, that is not a UPC.',
  },
  {
    title: '2. If you found a UPC',
    body: 'Use Barcode scan, or type those digits in. Do not use video scan when there is a UPC.',
  },
  {
    title: '3. If there is no UPC',
    body: 'Choose Video scan. You will do a video scan next.',
  },
  {
    title: '4. How to do the video scan',
    body: 'The scan lasts 20 seconds. You can move the camera the whole time. Point it at every useful part of the box: product pictures, model numbers, brand, and any other identifiers. Keep it clear and steady — not blurry, not dark.',
  },
  {
    title: '5. Check the photo on screen',
    body: 'Ask: does this look like the same item on the box (same shape, same color/finish)? If yes → keep going. If no → tap Wrong photo. Keep tapping until it’s right, or until no photos are left.',
  },
  {
    title: '6. If the title is right but there is still no good photo',
    body: 'Take the item out of the box. Take one clear photo yourself — fill the frame, plain background, no blur, no hand covering it.',
  },
  {
    title: '7. No photo or wrong photo? Use the notes on Review',
    body: 'On every item with no photo or a wrong photo: on the last step (Review), write notes. Put the color/finish, and any other important details. If it was used, say how it was used. If anything is missing, say that too.',
  },
  {
    title: '8. Missing parts',
    body: 'If parts are missing: on the last step (Review), write “missing parts” and list what is missing if you know. Mark the item Used.',
  },
  {
    title: '9. Don’t confuse ratings with the model',
    body: 'Numbers like 110-120V, 100W, or E26 are not the model. Only use the real model printed on the box.',
  },
  {
    title: '10. Set condition and price',
    body: 'Clear use (worn, dirty from use, obviously used) → mark Used → 50% off. Unused / open box (new or nearly new, even if the box was opened) → 30% off. Small defects only (tiny scratch, light scuff) → do not mark Used.',
  },
  {
    title: '11. Do not list / do not ship',
    body: 'Heavy boxes cost a lot to ship (example: a 50 lb box can be $100+). Still receive the item. Only turn on Do not list / Do not ship when shipping would eat most of the money — like shipping about $100 on a cheap item. If the item is worth a lot (example: about $1000) and shipping is only a small part, do not mark Do not list / Do not ship.',
  },
  {
    title: '12. Can’t identify the item',
    body: 'If scan and video still can’t tell what it is: take it out of the box, assemble it if needed, take several clear photos, then enter it by hand (manual entry).',
  },
  {
    title: '13. Still unsure? Do not guess',
    body: 'If you still can’t tell what the product is, or you’re not sure: do not guess. Put it aside in an organized pile you know where to find. File a Receive issue ticket (or Can’t scan / Other if that fits better).',
  },
];

type Props = {
  onPick: (method: ReceiveEntryMethod) => void;
  /** Optional: start on the method list (skip rules for this visit). */
  startAt?: 'rules' | 'choose';
  /** Store phone uses the Receive home instead of the method chooser. */
  skipChoose?: boolean;
  onSkipChoose?: () => void;
};

/** Blocking Receive training sheet, then Barcode / Video / Manual chooser. */
export function ReceiveRulesGate({ onPick, startAt = 'rules', skipChoose = false, onSkipChoose }: Props) {
  const hideGuides = useHideClerkGuides();
  const [selectedStep, setStep] = useState<'rules' | 'choose'>(startAt);
  const step = hideGuides ? 'choose' : selectedStep;
  const [readAll, setReadAll] = useState(false);
  const [skipToday, setSkipToday] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step !== 'rules') return;
    const el = scrollRef.current;
    if (!el) return;
    const check = () => setReadAll((was) => checklistReachedEnd(el, was));
    check();
    el.addEventListener('scroll', check, { passive: true });
    return () => {
      el.removeEventListener('scroll', check);
    };
  }, [step]);

  useEffect(() => {
    if (skipChoose && step === 'choose') onSkipChoose?.();
  }, [skipChoose, step, onSkipChoose]);

  function continueFromRules() {
    if (skipToday) setReceiveRulesSkippedToday();
    setStep('choose');
  }

  if (step === 'choose') {
    if (skipChoose) return null;
    return (
      <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby="receive-entry-title">
        <div className="receive-rules-card receive-entry-card">
          <h2 id="receive-entry-title">How are you receiving this item?</h2>
          <p className="receive-rules-sub">Pick one to start.</p>
          <div className="receive-entry-list">
            <button type="button" className="receive-entry-row" onClick={() => onPick('barcode')}>
              <span>
                <strong>Barcode scan</strong>
                <small>Use when the box has a UPC</small>
              </span>
              <span aria-hidden="true">›</span>
            </button>
            <button type="button" className="receive-entry-row" onClick={() => onPick('video')}>
              <span>
                <strong>Video scan</strong>
                <small>Use when there is no UPC</small>
              </span>
              <span aria-hidden="true">›</span>
            </button>
            <button type="button" className="receive-entry-row" onClick={() => onPick('manual')}>
              <span>
                <strong>Manual entry</strong>
                <small>Type it in by hand</small>
              </span>
              <span aria-hidden="true">›</span>
            </button>
          </div>
          {!hideGuides && !isReceiveRulesSkippedToday() ? (
            <button type="button" className="receive-rules-back" onClick={() => setStep('rules')}>
              Back to checklist
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="receive-rules-gate" role="dialog" aria-modal="true" aria-labelledby="receive-rules-title">
      <div className="receive-rules-card">
        <h2 id="receive-rules-title">READ BEFORE DOING INVENTORY</h2>
        <div className="receive-rules-scroll-wrap">
          <div
            className={`receive-rules-scroll${readAll ? ' receive-rules-scroll-done' : ''}`}
            tabIndex={0}
            ref={scrollRef}
          >
            <ol className="receive-rules-list">
              {RECEIVE_CHECKLIST.map((rule) => (
                <li key={rule.title}>
                  <strong>{rule.title}</strong>
                  <p>{rule.body}</p>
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
            onClick={continueFromRules}
          >
            {readAll ? 'Continue' : 'Scroll to bottom to continue'}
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
        </div>
      </div>
    </div>
  );
}
