import { useState } from 'react';
import type { OpsBrick } from './opsBrick';

type Props = {
  brick: OpsBrick;
  busy?: boolean;
  error?: string;
  onAck: () => void | Promise<void>;
};

/** Full-screen Floor lock until the due ops brick is acknowledged. */
export function OpsBrickGate({ brick, busy, error, onAck }: Props) {
  const [localBusy, setLocalBusy] = useState(Boolean(0));
  const blocked = busy || localBusy;

  async function ack() {
    if (blocked) return;
    setLocalBusy(Boolean(1));
    try {
      await onAck();
    } finally {
      setLocalBusy(Boolean(0));
    }
  }

  return (
    <main className="auth ops-brick-gate" role="alertdialog" aria-labelledby="ops-brick-title">
      <div className="login ops-brick-card">
        <div className="brand">OPEN BOX <span>INDUSTRIES</span></div>
        <p className="eyebrow">FLOOR LOCKED</p>
        <h1 id="ops-brick-title">{brick.title}</h1>
        <p>{brick.body}</p>
        <p className="hint">Due {brick.due_at} · renew every {brick.renew_days} days · key {brick.key}</p>
        {error ? <p className="error">{error}</p> : null}
        <button type="button" disabled={blocked} onClick={() => void ack()}>
          {blocked ? 'Saving…' : 'OK — I renewed / acknowledged'}
        </button>
      </div>
    </main>
  );
}
