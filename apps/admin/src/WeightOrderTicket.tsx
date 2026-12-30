import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { WEIGHT_TICKET_REASONS, weightTicketBody, type WeightTicketReason } from './weightOrderTicket';

export function WeightOrderTicket({
  client,
  orderId,
  sku,
  title,
  onSubmitted,
}: {
  client: SupabaseClient;
  orderId: string;
  sku: string;
  title?: string | null;
  onSubmitted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<WeightTicketReason>('condition');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const formRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    formRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [open]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { error: rpcError } = await client.rpc('portal_desk_ticket_create', {
        p_kind: 'order_issue',
        p_body: weightTicketBody({ reason, orderId, sku, title, note }),
        p_sku: sku || null,
        p_upc: null,
      });
      if (rpcError) throw rpcError;
      setDone(true);
      setOpen(false);
      setNote('');
      onSubmitted?.();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="weight-order-ticket" ref={formRef}>
      {done ? <p className="weight-order-ticket-done">Ticket submitted</p> : null}
      {!open ? (
        <button type="button" className="weight-order-ticket-open" onClick={() => setOpen(true)}>
          Submit ticket
        </button>
      ) : (
        <div className="weight-order-ticket-form">
          <h3>Submit ticket</h3>
          <p>Tell admins if this order is not in the condition it says, or you cannot find it.</p>
          <div className="weight-order-ticket-reasons" role="group" aria-label="Ticket reason">
            {WEIGHT_TICKET_REASONS.map((row) => (
              <button
                key={row.id}
                type="button"
                className={reason === row.id ? 'active' : undefined}
                aria-pressed={reason === row.id}
                onClick={() => setReason(row.id)}
              >
                {row.label}
              </button>
            ))}
          </div>
          <label>
            Note (optional)
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1500} rows={3} />
          </label>
          {error ? <p className="app-inline-error">{error}</p> : null}
          <div className="weight-order-ticket-actions">
            <button type="button" disabled={busy} onClick={() => void submit()}>
              {busy ? 'Sending…' : 'Submit ticket'}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
