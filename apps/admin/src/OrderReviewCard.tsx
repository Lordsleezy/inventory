import { useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { shipmentQueue, type StageOrder } from './orderStage';
import { dropInflightWebOrders } from './webOrders';
import { parseWeightTicket } from './weightOrderTicket';

function reported(name?: string | null, at?: string | null) {
  const when = at
    ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })
    : '';
  return [name ? `Reported by ${name}` : '', when].filter(Boolean).join(' · ');
}

/** Admin view of why an order sits in Needs review. */
export function OrderReviewCard({
  client,
  orders,
  onReleased,
}: {
  client: SupabaseClient;
  orders: (StageOrder & { marketplace_title?: string | null })[];
  onReleased: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(!!0);
  const [error, setError] = useState('');
  if (shipmentQueue(orders) !== 'needsReview') return null;
  const rows = orders.flatMap((order) => (order.weight_reviews || [])
    .filter((review) => review.ticket_id)
    .map((review) => ({ review, ...parseWeightTicket(review.body, [order.title, order.marketplace_title]) })));
  if (!rows.length) return null;

  async function release() {
    if (busy) return;
    setBusy(!!1);
    setError('');
    try {
      for (const { review } of rows) {
        const { error: rpcError } = await client.rpc('portal_desk_ticket_set_status', {
          p_id: review.ticket_id,
          p_status: 'done',
        });
        if (rpcError) throw rpcError;
      }
      dropInflightWebOrders();
      await onReleased();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(!!0);
    }
  }

  return (
    <section className="order-review-card" aria-label="Needs review">
      <h3>Needs review</h3>
      {rows.map(({ review, reason, note }) => (
        <div key={review.ticket_id} className="order-review-item">
          <p className="order-review-reason">{reason}</p>
          {note ? <p className="order-review-note">{note}</p> : null}
          <p className="order-review-meta">{reported(review.created_by_name, review.created_at)}</p>
          {(review.followups || []).map((f, i) => (
            <div key={f.id || i} className="order-review-followup">
              <p className="order-review-note">{f.body}</p>
              <p className="order-review-meta">{reported(f.created_by_name, f.created_at).replace('Reported by', 'Follow-up from')}</p>
            </div>
          ))}
        </div>
      ))}
      {error ? <p className="app-inline-error">{error}</p> : null}
      <button type="button" className="order-review-release" disabled={busy} onClick={() => void release()}>
        {busy ? 'Sending back…' : 'Send back to Weigh'}
      </button>
    </section>
  );
}
