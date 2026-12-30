import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { DeskPulse } from '../deskPulse';
import { dayPart, firstName } from '../homeGreeting';
import { loadMyPayoutDue, viewerIsBrooke, viewerIsJacob } from '../homeDesk';
import { formatPayoutDue } from '../homePayoutDue';

type Props = {
  client: SupabaseClient;
  displayName: string | null;
  email: string | null;
  money: (cents: number) => string;
  pulse?: DeskPulse;
  onOpenOrders: () => void;
  onOpenReceive: () => void;
  onOpenRegister: () => void;
  onOpenInventory: () => void;
  onOpenLocations: () => void;
  onOpenPayout?: () => void;
};

function helloNow() {
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    hourCycle: 'h23',
    timeZone: 'America/Los_Angeles',
  }).format(new Date()));
  const part = dayPart(hour);
  if (part === 'morning') return 'Good morning';
  if (part === 'afternoon') return 'Good afternoon';
  return 'Good evening';
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] || ''}${parts[parts.length - 1]![0] || ''}`.toUpperCase();
}

/** Clerk phone Home: work queue, plus current payout for Jacob and Brooke only. */
export function AppClerkHome({
  client,
  displayName,
  email,
  money,
  pulse,
  onOpenOrders,
  onOpenReceive,
  onOpenRegister,
  onOpenInventory,
  onOpenLocations,
  onOpenPayout,
}: Props) {
  const name = firstName(displayName, email);
  const showsOwnPayout = viewerIsJacob(displayName, email) || viewerIsBrooke(displayName, email);
  const [payoutDue, setPayoutDue] = useState<number | null>(null);
  const [hello] = useState(helloNow);

  useEffect(() => {
    if (!showsOwnPayout) return;
    let alive = true;
    void loadMyPayoutDue(client)
      .then((next) => { if (alive) setPayoutDue(next); })
      .catch(() => { if (alive) setPayoutDue(null); });
    return () => { alive = false; };
  }, [client, showsOwnPayout]);

  const verify = pulse?.verifyWeight;
  const toShip = pulse?.toShip;

  return (
    <div className="app-clerk-home">
      <header className="app-clerk-home-top">
        <div>
          <p className="app-clerk-home-hello">{hello}</p>
          <h1>{name}</h1>
        </div>
        <span className="app-clerk-home-avatar" aria-hidden>{initials(name)}</span>
      </header>

      {showsOwnPayout && (
        <button
          type="button"
          className={`app-clerk-payout${payoutDue != null && payoutDue < 0 ? ' is-negative' : ''}`}
          onClick={onOpenPayout}
        >
          <span>Current payout due</span>
          <strong>{payoutDue == null ? '…' : formatPayoutDue(payoutDue, money)}</strong>
        </button>
      )}

      <p className="app-clerk-home-label">Needs you now</p>
      <button type="button" className="app-clerk-hero" onClick={onOpenOrders}>
        <span className="app-clerk-hero-copy">
          <b>{verify == null ? 'Verify weight' : verify === 1 ? 'Weigh 1 item' : `Weigh ${verify} items`}</b>
          <small>Unpacked weight before a label</small>
        </span>
        <span className="app-clerk-hero-go">Open</span>
      </button>
      <button type="button" className="app-clerk-hero" onClick={onOpenOrders}>
        <span className="app-clerk-hero-copy">
          <b>{toShip == null ? 'Ship orders' : toShip === 1 ? 'Ship 1 order' : `Ship ${toShip} orders`}</b>
          <small>Print, pack, and mark shipped</small>
        </span>
        <span className="app-clerk-hero-go">Open</span>
      </button>

      <div className="app-clerk-quick">
        <button type="button" onClick={onOpenReceive}><b>Receive</b><small>Scan a unit in</small></button>
        <button type="button" onClick={onOpenRegister}><b>Sell</b><small>Register</small></button>
        <button type="button" onClick={onOpenInventory}><b>Stock</b><small>Find a unit</small></button>
        <button type="button" onClick={onOpenLocations}><b>Move</b><small>Bays and shelves</small></button>
      </div>
    </div>
  );
}
