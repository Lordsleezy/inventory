import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadOpenPayoutRequests,
  markPayoutRequestPaid,
  reviewPayoutRequest,
  type PayoutRequest,
} from './payoutRequests';

const moneyEntry = /^\d*(?:\.\d{0,2})?$/;
const todayLa = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

type Props = {
  client: SupabaseClient;
  money: (cents: number) => string;
  personName: (id: string) => string;
  onChanged?: () => void;
};

/** Admin: staff request a payout. Admin confirms the amount, then staff confirm paid. */
export function PayoutRequestQueue({ client, money, personName, onChanged }: Props) {
  const [rows, setRows] = useState<PayoutRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [payDraft, setPayDraft] = useState<Record<string, { amount: string; date: string }>>({});

  const reload = useCallback(async () => {
    try {
      setRows(await loadOpenPayoutRequests(client));
      setError('');
    } catch (err) {
      setError(String((err as Error).message || err));
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  function draftFor(row: PayoutRequest) {
    return payDraft[row.id] || {
      amount: (row.amount_cents / 100).toFixed(2),
      date: todayLa(),
    };
  }

  async function reject(id: string) {
    setBusyId(id);
    setError('');
    try {
      await reviewPayoutRequest(client, id, 'reject');
      await reload();
      onChanged?.();
    } catch (err) {
      setError(String((err as Error).message || err));
    } finally {
      setBusyId(null);
    }
  }

  async function markPaid(row: PayoutRequest) {
    const draft = draftFor(row);
    const cents = Math.round(Number(draft.amount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      setError('Enter the amount that was paid.');
      return;
    }
    setBusyId(row.id);
    setError('');
    try {
      const paidIso = `${draft.date}T12:00:00`;
      await markPayoutRequestPaid(client, row.id, cents, new Date(paidIso).toISOString());
      await reload();
      onChanged?.();
    } catch (err) {
      setError(String((err as Error).message || err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="payout-request-queue">
      <div className="desk-section-head">
        <h2>Payout requests</h2>
        <button type="button" className="desk-text" onClick={() => void reload()}>Refresh</button>
      </div>
      <p className="desk-quiet">They request a payout. You confirm the amount. They confirm paid.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!rows.length && !error && (
        <p className="desk-quiet">No open requests yet. Jacob or Brooke tap <strong>Request payout</strong> on their Payout tab — then it shows up here.</p>
      )}
      {rows.map((row) => {
        const draft = draftFor(row);
        const busy = busyId === row.id;
        const who = personName(row.employee_id) || (row.slot === 'jacob' ? 'Jacob' : 'Brooke');
        return (
          <div key={row.id} className="payout-request-card">
            <div className="payout-request-top">
              <strong>{who}</strong>
              <span>Requested {money(row.amount_cents)}</span>
            </div>
            <small>
              Requested {new Date(row.requested_at).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })}
            </small>
            {row.status === 'approved' ? (
              <p className="desk-quiet">Waiting on confirmation · {money(row.paid_amount_cents || row.amount_cents)}</p>
            ) : (
              <form
                className="payout-request-pay"
                onSubmit={(e) => {
                  e.preventDefault();
                  void markPaid(row);
                }}
              >
                <input
                  aria-label={`Amount paid to ${who}`}
                  inputMode="decimal"
                  value={draft.amount}
                  onChange={(e) => {
                    if (moneyEntry.test(e.target.value)) {
                      setPayDraft((cur) => ({ ...cur, [row.id]: { ...draft, amount: e.target.value } }));
                    }
                  }}
                  required
                />
                <input
                  aria-label={`Paid date for ${who}`}
                  type="date"
                  value={draft.date}
                  onChange={(e) => setPayDraft((cur) => ({ ...cur, [row.id]: { ...draft, date: e.target.value } }))}
                  required
                />
                <button type="submit" disabled={busy}>Confirm paid</button>
              </form>
            )}
            <button type="button" className="desk-text" disabled={busy} onClick={() => void reject(row.id)}>Reject</button>
          </div>
        );
      })}
    </section>
  );
}
