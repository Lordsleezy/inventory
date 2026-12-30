import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { DeskPulse } from '../deskPulse';
import { orderStage, type StageOrder } from '../orderStage';
import { loadPortalWebOrders } from '../webOrders';
import { displayOrderTitle } from '../orderDisplay';
import { dayPart, firstName } from '../homeGreeting';
import { HomeAccountMenu } from './HomeAccountMenu';

type ShipPreview = {
  id: string;
  buyer: string;
  title: string;
  sku: string;
};

type Props = {
  client: SupabaseClient;
  accessToken: string;
  storeId: string;
  displayName: string | null;
  email: string | null;
  money: (cents: number) => string;
  pulse: DeskPulse;
  storePhone?: boolean;
  onOpenOrders: () => void;
  onOpenTickets: () => void;
  onOpenMissingCost: () => void;
  onOpenLiveSales: () => void;
  onOpenSettings: () => void;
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

export function AppHome({
  client,
  storeId,
  displayName,
  email,
  money,
  pulse,
  storePhone = false,
  onOpenOrders,
  onOpenTickets,
  onOpenMissingCost,
  onOpenLiveSales,
  onOpenSettings,
}: Props) {
  const name = firstName(displayName, email);
  const [tickets, setTickets] = useState<number | null>(null);
  const [missingCost, setMissingCost] = useState<number | null>(null);
  const [nextShip, setNextShip] = useState<ShipPreview[]>([]);
  const [homeKey, setHomeKey] = useState(0);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const { data, error } = await client.rpc('portal_desk_ticket_list', {
          p_status: 'active',
          p_limit: 100,
        });
        if (!alive) return;
        if (error) throw error;
        setTickets(Array.isArray(data) ? data.length : 0);
      } catch {
        if (alive) setTickets(0);
      }
    })();
    return () => { alive = false; };
  }, [client, homeKey]);

  useEffect(() => {
    if (!storeId) return;
    let alive = true;
    setMissingCost(null);
    void (async () => {
      try {
        const res = await client.rpc('portal_units_missing_cost', { p_limit: 1, p_offset: 0 });
        if (!alive) return;
        if (res.error) setMissingCost(0);
        else setMissingCost(Number((res.data as { total?: number } | null)?.total || 0));
      } catch {
        if (alive) setMissingCost(0);
      }
    })();
    return () => { alive = false; };
  }, [client, storeId, homeKey]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const { data, error } = await loadPortalWebOrders(client);
        if (!alive) return;
        if (error) throw error;
        const rows = (Array.isArray(data) ? data : []) as (StageOrder & {
          id?: string;
          buyer_name?: string | null;
          marketplace_title?: string | null;
          payment_env?: string | null;
          order_no?: string | null;
        })[];
        const next = rows
          .filter((o) => o.payment_env !== 'sandbox' && !(o.order_no || '').toLowerCase().startsWith('sandbox'))
          .filter((o) => orderStage(o) === 'toShip')
          .slice(0, 3)
          .map((o) => ({
            id: String(o.id || o.sku || Math.random()),
            buyer: (o.buyer_name || 'Buyer').trim() || 'Buyer',
            title: displayOrderTitle(o.title || o.marketplace_title || 'Order'),
            sku: String(o.sku || ''),
          }));
        setNextShip(next);
      } catch {
        if (alive) setNextShip([]);
      }
    })();
    return () => { alive = false; };
  }, [client, homeKey]);

  const toShip = pulse.toShip;
  const verify = pulse.verifyWeight;

  return (
    <div className="paul-home">
      <header className="paul-home-top">
        <div>
          {storePhone ? (
            <>
              <p className="paul-home-hello">{helloNow()}</p>
              <strong className="paul-home-name">{name}</strong>
            </>
          ) : (
            <>
              <p className="paul-home-brand">Floor</p>
              <p className="paul-home-who">{name}</p>
            </>
          )}
        </div>
        <div className="paul-home-top-actions">
          {storePhone ? <HomeAccountMenu initials={initials(name)} client={client} onOpenSettings={onOpenSettings} /> : null}
          <button type="button" className="paul-home-refresh" onClick={() => setHomeKey((n) => n + 1)} aria-label="Refresh home">
            Refresh
          </button>
        </div>
      </header>

      <section className="paul-home-section">
        <div className="paul-home-section-head paul-home-hero-head">
          <h1>Needs you</h1>
          <p>Here’s what needs your attention.</p>
        </div>
        <div className="paul-needs-grid">
          <button type="button" className="paul-need-card" onClick={onOpenOrders}>
            <span className="paul-need-ico paul-need-ico-ship" aria-hidden />
            <span className="paul-need-label">To ship</span>
            <strong>{toShip == null ? '…' : toShip}</strong>
          </button>
          <button type="button" className="paul-need-card" onClick={onOpenOrders}>
            <span className="paul-need-ico paul-need-ico-scale" aria-hidden />
            <span className="paul-need-label">Verify weight</span>
            <strong>{verify == null ? '…' : verify}</strong>
          </button>
          <button type="button" className="paul-need-card" onClick={onOpenTickets}>
            <span className="paul-need-ico paul-need-ico-ticket" aria-hidden />
            <span className="paul-need-label">Tickets</span>
            <strong>{tickets == null ? '…' : tickets}</strong>
          </button>
          <button type="button" className="paul-need-card" onClick={onOpenMissingCost}>
            <span className="paul-need-ico paul-need-ico-cost" aria-hidden />
            <span className="paul-need-label">Missing cost</span>
            <strong>{missingCost == null ? '…' : missingCost}</strong>
          </button>
        </div>
      </section>

      <section className="paul-home-section">
        <div className="paul-home-section-head">
          <h2>Next to ship</h2>
          <button type="button" className="paul-text-link" onClick={onOpenOrders}>Orders ›</button>
        </div>
        {nextShip.length === 0 ? (
          <p className="paul-home-quiet">Nothing ready to pack.</p>
        ) : (
          <div className="paul-ship-list">
            {nextShip.map((row) => (
              <button key={row.id} type="button" className="paul-ship-row" onClick={onOpenOrders}>
                <span className="paul-ship-avatar" aria-hidden>{initials(row.buyer)}</span>
                <span className="paul-ship-copy">
                  <strong>{row.buyer}</strong>
                  <small>{row.title}</small>
                </span>
                <span className="paul-ship-sku">{row.sku ? `SKU ${row.sku}` : ''}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <button type="button" className="paul-today-bar" onClick={onOpenLiveSales}>
        <span className="paul-today-dollar" aria-hidden>$</span>
        <span className="paul-today-copy">
          <span className="paul-today-label">Today</span>
          <strong>{pulse.salesCents == null ? '…' : money(pulse.salesCents)}</strong>
        </span>
        <span className="paul-today-meta">
          {pulse.salesToday == null ? '' : `${pulse.salesToday} sale${pulse.salesToday === 1 ? '' : 's'}`}
        </span>
        <span className="paul-ship-chevron" aria-hidden>›</span>
      </button>
    </div>
  );
}
