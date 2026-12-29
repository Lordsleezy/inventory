import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { floorFunctionUrl } from './floorApi';
import { errText } from './errText';
import './packingLabels.css';

type OrderRow = {
  id: string;
  order_no: string | null;
  sku: string | null;
  channel: string | null;
  buyer_name: string | null;
  ship_city: string | null;
  ship_region: string | null;
  weight_on_file_lb: number | null;
  pack_condition: string | null;
  marketplace_title: string | null;
};

type Job = {
  id: string;
  status: string;
  cheapest_carrier: string | null;
  cheapest_service: string | null;
  cheapest_cents: number | null;
  tracking_number: string | null;
  error: string | null;
};

type Props = {
  client: SupabaseClient;
  accessToken: string;
  money: (n: number) => string;
  admin: boolean;
  variant?: 'app' | 'desktop';
  onBack?: () => void;
};

export function PackingLabelsPage({ client, accessToken, money, admin, variant = 'desktop', onBack }: Props) {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<OrderRow | null>(null);
  const [weight, setWeight] = useState('');
  const [length, setLength] = useState('');
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [online, setOnline] = useState(false);
  const [statusText, setStatusText] = useState('Checking the label computer…');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [setupSecret, setSetupSecret] = useState('');

  async function call(action: string, extra: Record<string, unknown> = {}) {
    const res = await fetch(floorFunctionUrl('packing-labels'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Shipping labels request failed.');
    return body;
  }

  async function refreshStatus() {
    try {
      const body = await call('status');
      setOnline(Boolean(body.online));
      setStatusText(body.online ? 'Label computer is online.' : (body.detail || 'Label computer is offline. Pirate Ship stays hidden until that computer is logged in.'));
    } catch (e) {
      setOnline(false);
      setStatusText(errText(e));
    }
  }

  async function loadOrders() {
    const body = await call('list');
    setOrders(body.orders || []);
  }

  useEffect(() => {
    void refreshStatus();
    void loadOrders().catch((e) => setError(errText(e)));
    const timer = setInterval(() => { void refreshStatus(); }, 15000);
    return () => clearInterval(timer);
  }, [accessToken]);

  useEffect(() => {
    if (!job || job.status === 'quoted' || job.status === 'bought' || job.status === 'failed') return;
    const timer = setInterval(() => {
      void call('job', { job_id: job.id }).then((body) => setJob(body.job)).catch((e) => setError(errText(e)));
    }, 1500);
    return () => clearInterval(timer);
  }, [job?.id, job?.status]);

  const shown = orders.filter((order) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [order.sku, order.order_no, order.buyer_name, order.marketplace_title].some((value) => String(value || '').toLowerCase().includes(q));
  });

  async function confirmMatch() {
    if (!open) return;
    setBusy('match');
    setError('');
    try {
      const { error: rpcErr } = await client.rpc('portal_set_pack_condition', { p_order: open.id, p_status: 'ok' });
      if (rpcErr) throw rpcErr;
      setOpen({ ...open, pack_condition: 'ok' });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy('');
    }
  }

  async function quote() {
    if (!open) return;
    setBusy('quote');
    setError('');
    setJob(null);
    try {
      const body = await call('quote', {
        order_id: open.id,
        weight_lb: Number(weight),
        length_in: Number(length),
        width_in: Number(width),
        height_in: Number(height),
      });
      setJob(body.job);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy('');
    }
  }

  async function buy() {
    if (!job) return;
    setBusy('buy');
    setError('');
    try {
      await call('buy', { job_id: job.id });
      setJob({ ...job, status: 'buying' });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy('');
    }
  }

  async function setupWorker() {
    setBusy('setup');
    setError('');
    try {
      const body = await call('setup_worker');
      setSetupSecret(body.secret || '');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <section className={`packing-page ${variant === 'app' ? 'packing-page-app' : ''}`}>
      {variant === 'app' && onBack ? (
        <div className="app-nav">
          <button type="button" onClick={onBack}>More</button>
          <div className="app-nav-title">Shipping labels</div>
          <span />
        </div>
      ) : null}
      <header className="packing-head">
        <h1>Shipping labels</h1>
        <p>Enter the package. Floor gets only the cheapest Pirate Ship label. Packers do not open Pirate Ship.</p>
        <p className={online ? 'packing-online' : 'packing-offline'}>{statusText}</p>
      </header>
      {error ? <p className="packing-error" role="alert">{error}</p> : null}
      {admin ? (
        <div className="packing-setup">
          <button type="button" disabled={!!busy} onClick={() => void setupWorker()}>Create label computer key</button>
          {setupSecret ? (
            <p>
              Save this key on the label computer. It is shown once: <code>{setupSecret}</code>.
              That computer stays logged into Pirate Ship and runs the shipping label worker. Packers never see that screen.
            </p>
          ) : null}
        </div>
      ) : null}
      {!open ? (
        <>
          <label className="packing-search">Find an order
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="SKU, order #, or buyer" />
          </label>
          <div className="packing-list">
            {shown.map((order) => (
              <button type="button" key={order.id} className="packing-card" onClick={() => {
                setOpen(order);
                setWeight(order.weight_on_file_lb ? String(order.weight_on_file_lb) : '');
                setJob(null);
                setError('');
              }}>
                <strong>{order.marketplace_title || order.sku || 'Order'}</strong>
                <small>{order.order_no || order.id} · SKU {order.sku || '—'} · {order.buyer_name || 'Buyer'} · {order.ship_city || ''} {order.ship_region || ''}</small>
              </button>
            ))}
            {shown.length === 0 ? <p>No orders waiting for a label.</p> : null}
          </div>
        </>
      ) : (
        <div className="packing-open">
          <button type="button" className="packing-back" onClick={() => { setOpen(null); setJob(null); }}>All orders</button>
          <h2>{open.marketplace_title || open.sku}</h2>
          <p>{open.order_no} · {open.buyer_name} · {open.ship_city} {open.ship_region}</p>
          {open.pack_condition !== 'ok' ? (
            <button type="button" disabled={!!busy} onClick={() => void confirmMatch()}>Item matches the listing</button>
          ) : null}
          <div className="packing-dims">
            <label>Weight lb<input inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} /></label>
            <label>Length in<input inputMode="decimal" value={length} onChange={(e) => setLength(e.target.value)} /></label>
            <label>Width in<input inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} /></label>
            <label>Height in<input inputMode="decimal" value={height} onChange={(e) => setHeight(e.target.value)} /></label>
          </div>
          {!job || job.status === 'failed' ? (
            <button type="button" disabled={!!busy || open.pack_condition !== 'ok'} onClick={() => void quote()}>
              {busy === 'quote' ? 'Asking Pirate Ship…' : 'Get cheapest label'}
            </button>
          ) : null}
          {job && (job.status === 'queued' || job.status === 'quoting') ? <p>Getting the cheapest Pirate Ship rate…</p> : null}
          {job?.status === 'quoted' && job.cheapest_cents != null ? (
            <div className="packing-rate">
              <strong>{job.cheapest_carrier} {job.cheapest_service}</strong>
              <b>{money(job.cheapest_cents)}</b>
              <button type="button" disabled={!!busy} onClick={() => void buy()}>{busy === 'buy' ? 'Buying…' : `Buy ${money(job.cheapest_cents)} label`}</button>
            </div>
          ) : null}
          {job?.status === 'buying' ? <p>Buying the label…</p> : null}
          {job?.status === 'bought' ? <p>Bought. Tracking {job.tracking_number}. The label cost is on the sale.</p> : null}
          {job?.status === 'failed' ? <p className="packing-error">{job.error}</p> : null}
        </div>
      )}
    </section>
  );
}
