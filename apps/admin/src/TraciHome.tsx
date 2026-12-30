import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  TRACI_TICKET_KINDS,
  createTraciTicket,
  loadTraciOrderCounts,
  traciDateLine,
  traciHello,
  traciTicketError,
  type TraciOrderCounts,
  type TraciQueue,
  type TraciTicketKind,
} from './traciHome';

type Props = {
  client: SupabaseClient;
  displayName: string | null;
  email: string | null;
  desktop?: boolean;
  onOpenOrders: (queue: TraciQueue) => void;
};

const ROWS: { id: TraciQueue; title: string; hint: string }[] = [
  { id: 'verifyWeight', title: 'Need weighing', hint: 'Confirm the unpacked item weight' },
  { id: 'toShip', title: 'Ready to ship', hint: 'Weight is saved, not packaged yet' },
  { id: 'packaged', title: 'Packaged', hint: 'Waiting to be marked shipped' },
];

/** Orders-desk home for clock login 2222. */
export function TraciHome({ client, displayName, email, desktop = false, onOpenOrders }: Props) { // pragma: allowlist secret
  const [hello] = useState(() => traciHello(displayName, email));
  const [date] = useState(() => traciDateLine());
  const [counts, setCounts] = useState<TraciOrderCounts | null>(null);
  const [countError, setCountError] = useState('');
  const [composing, setComposing] = useState(false); // pragma: allowlist secret
  const [kind, setKind] = useState<TraciTicketKind>('other');
  const [body, setBody] = useState('');
  const [sku, setSku] = useState('');
  const [busy, setBusy] = useState(false); // pragma: allowlist secret
  const [ticketError, setTicketError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true; // pragma: allowlist secret
    void loadTraciOrderCounts(client)
      .then((next) => { if (alive) { setCounts(next); setCountError(''); } })
      .catch((err) => { if (alive) setCountError(traciTicketError(err)); });
    return () => { alive = false; }; // pragma: allowlist secret
  }, [client]);

  async function submitTicket() {
    if (busy || !body.trim()) return;
    setBusy(true); // pragma: allowlist secret
    setTicketError('');
    try {
      await createTraciTicket(client, { kind, body: body.trim(), sku });
      setBody('');
      setSku('');
      setKind('other');
      setComposing(false); // pragma: allowlist secret
      setNotice('Ticket submitted.');
    } catch (err) {
      setTicketError(traciTicketError(err));
    } finally {
      setBusy(false); // pragma: allowlist secret
    }
  }

  const kindHint = TRACI_TICKET_KINDS.find((row) => row.id === kind)?.hint || '';

  return (
    <div id="traci-home" className={`traci-home${desktop ? ' is-desktop' : ''}`}>
      {composing ? (
        <section className="traci-ticket" aria-labelledby="traci-ticket-title">
          <div className="traci-ticket-nav">
            <button type="button" className="traci-back" onClick={() => { setComposing(false); setTicketError(''); }}>Home</button>{/* pragma: allowlist secret */}
            <h1 id="traci-ticket-title">New ticket</h1>
            <span />
          </div>
          <div className="traci-kinds" role="group" aria-label="Ticket type">
            {TRACI_TICKET_KINDS.map((row) => (
              <button
                key={row.id}
                type="button"
                className={kind === row.id ? 'is-on' : undefined}
                aria-pressed={kind === row.id}
                onClick={() => setKind(row.id)}
              >
                {row.label}
              </button>
            ))}
          </div>
          <p className="traci-hint">{kindHint}</p>
          <label className="traci-field">
            <span>What happened</span>
            <textarea
              value={body}
              maxLength={2000}
              placeholder="Short note for whoever picks this up"
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <label className="traci-field">
            <span>SKU (optional)</span>
            <input value={sku} placeholder="Floor SKU" autoCapitalize="characters" onChange={(e) => setSku(e.target.value)} />
          </label>
          {ticketError ? <p className="traci-error" role="alert">{ticketError}</p> : null}
          <button type="button" className="traci-submit" disabled={busy || !body.trim()} onClick={() => void submitTicket()}>
            {busy ? 'Submitting…' : 'Submit ticket'}
          </button>
        </section>
      ) : (
        <>
          <h1 className="traci-hello">{hello}</h1>
          <p className="traci-date">{date}</p>
          <div className="traci-box">
            {ROWS.map((row) => (
              <button key={row.id} type="button" className="traci-row" onClick={() => onOpenOrders(row.id)}>
                <span>
                  <strong>{row.title}</strong>
                  <small>{row.hint}</small>
                </span>
                <b>{counts ? counts[row.id] : '…'}</b>
              </button>
            ))}
          </div>
          {countError ? <p className="traci-error" role="alert">{countError}</p> : null}
          <button type="button" className="traci-submit" onClick={() => { setNotice(''); setComposing(true); }}>Submit ticket</button>{/* pragma: allowlist secret */}
          <p className="traci-hint">A general note, not only an order problem.</p>
          {notice ? <p className="traci-notice" role="status">{notice}</p> : null}
        </>
      )}
    </div>
  );
}
