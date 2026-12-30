import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadMyPayoutDue } from '../homeDesk';
import { formatPayoutDue } from '../homePayoutDue';
import { StaffPayoutActions } from '../StaffPayoutActions';

type Props = {
  client: SupabaseClient;
  money: (cents: number) => string;
};

/** Jacob / Brooke phone tab: owed amount + request / confirm got paid. */
export function AppCommission({ client, money }: Props) {
  const [cents, setCents] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    void loadMyPayoutDue(client)
      .then((next) => {
        if (!alive) return;
        setCents(next);
      })
      .catch((err) => {
        if (!alive) return;
        setCents(null);
        setError(String((err as Error).message || err));
      });
    return () => { alive = false; };
  }, [client]);

  return (
    <div className="app-commission">
      {error ? (
        <p className="app-commission-error" role="alert">{error}</p>
      ) : (
        <>
          <p
            className={`app-commission-amount${cents != null && cents < 0 ? ' is-negative' : ''}`}
            aria-live="polite"
          >
            {cents == null ? '…' : formatPayoutDue(cents, money)}
          </p>
          <StaffPayoutActions
            client={client}
            money={money}
            dueCents={cents}
            onChanged={() => {
              void loadMyPayoutDue(client).then(setCents).catch(() => undefined);
            }}
          />
        </>
      )}
    </div>
  );
}
