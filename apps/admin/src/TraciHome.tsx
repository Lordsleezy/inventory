import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadTraciOrderCounts,
  traciDateLine,
  traciHello,
  traciTicketError,
  type TraciOrderCounts,
  type TraciQueue,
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
  { id: 'needsLabel', title: 'Need a label', hint: 'Get the label, then tap Next' },
  { id: 'toShip', title: 'Ready to ship', hint: 'Weight is saved, not packaged yet' },
  { id: 'packaged', title: 'Packaged', hint: 'Waiting to be marked shipped' },
];

/** Orders-desk home for clock login 2222. */
export function TraciHome({ client, displayName, email, desktop = false, onOpenOrders }: Props) {
  const [hello] = useState(() => traciHello(displayName, email));
  const [date] = useState(() => traciDateLine());
  const [counts, setCounts] = useState<TraciOrderCounts | null>(null);
  const [countError, setCountError] = useState('');

  useEffect(() => {
    let alive = true;
    void loadTraciOrderCounts(client)
      .then((next) => { if (alive) { setCounts(next); setCountError(''); } })
      .catch((err) => { if (alive) setCountError(traciTicketError(err)); });
    return () => { alive = false; };
  }, [client]);

  return (
    <div id="traci-home" className={`traci-home${desktop ? ' is-desktop' : ''}`}>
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
    </div>
  );
}
