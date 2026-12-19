import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createPayoutRequest,
  isOpenPayoutRequest,
  isPayoutRequestNudgeDay,
  loadMyPayoutRequests,
  payoutRequestStatusLabel,
  type PayoutRequest,
} from './payoutRequests';

type Props = {
  client: SupabaseClient;
  money: (cents: number) => string;
  dueCents: number | null;
  compact?: boolean;
  onChanged?: () => void;
};

/** Jacob / Brooke: request payout + confirm got paid. Paul always marks paid. */
export function StaffPayoutActions({ client, money, dueCents, compact, onChanged }: Props) {
  const [rows, setRows] = useState<PayoutRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  const reload = useCallback(async () => {
    try {
      const next = await loadMyPayoutRequests(client);
      setRows(next);
      setError('');
    } catch (err) {
      const msg = String((err as Error).message || err);
      if (/portal_payout_requests|PGRST202|404|does not exist/i.test(msg)) {
        setRows([]);
        setError('');
      } else {
        setError(msg);
      }
    } finally {
      setReady(true);
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = rows.find((r) => isOpenPayoutRequest(r.status)) || null;
  const nudge = isPayoutRequestNudgeDay() && !open && (dueCents == null || dueCents > 0);

  async function request() {
    setBusy(true);
    setError('');
    try {
      await createPayoutRequest(client);
      await reload();
      onChanged?.();
    } catch (err) {
      setError(String((err as Error).message || err));
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;

  return (
    <div className={compact ? 'staff-payout-actions is-compact' : 'staff-payout-actions'}>
      {nudge && (
        <p className="staff-payout-nudge">Friday payout window — request when you&apos;re ready.</p>
      )}
      {open ? (
        <>
          <p className="staff-payout-status">
            <strong>{payoutRequestStatusLabel(open.status)}</strong>
            <span> · {money(open.amount_cents)} requested</span>
          </p>
          <p className="desk-quiet">Waiting for Paul to confirm it was paid.</p>
        </>
      ) : (
        <button
          type="button"
          disabled={busy || dueCents == null || dueCents <= 0}
          onClick={() => void request()}
        >
          Request payout{dueCents != null && dueCents > 0 ? ` · ${money(dueCents)}` : ''}
        </button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
