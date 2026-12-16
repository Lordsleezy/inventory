import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadOpenPayoutRequests,
  markPayoutRequestPaid,
  payoutRequestStatusLabel,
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

/** Paul: review queue. Mark paid is always the final step. */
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

  async function review(id: string, action: 'approve' | 'hold' | 'reject') {
    setBusyId(id);
    setError('');
    try {
      await reviewPayoutRequest(client, id, action);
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
      setError('Enter a valid paid amount.');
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
      <p className="desk-quiet">You review, tell Steve yourself, then mark paid when they confirm — you are always the final step.</p>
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
              <span>{payoutRequestStatusLabel(row.status)}</span>
              <b>{money(row.amount_cents)}</b>
            </div>
            <small>
              Requested {new Date(row.requested_at).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })}
              {row.staff_confirmed_at ? ' · Staff confirmed paid' : ''}
            </small>
            {(row.status === 'requested' || row.status === 'held') && (
              <div className="payout-request-actions">
                <button type="button" disabled={busy} onClick={() => void review(row.id, 'approve')}>
                  Approve (tell Steve)
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => void review(row.id, 'hold')}>
                  Hold
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => void review(row.id, 'reject')}>
                  Reject
                </button>
              </div>
            )}
            {row.status === 'approved' && (
              <p className="desk-quiet">Approved. Tell Steve to pay {money(row.amount_cents)}. Waiting for them to confirm.</p>
            )}
            {(row.status === 'staff_confirmed' || row.status === 'approved' || row.status === 'requested') && (
              <form
                className="payout-request-pay"
                onSubmit={(e) => {
                  e.preventDefault();
                  void markPaid(row);
                }}
              >
                <input
                  aria-label={`Paid amount for ${who}`}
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
                <button type="submit" disabled={busy}>Mark paid</button>
              </form>
            )}
          </div>
        );
      })}
    </section>
  );
}
