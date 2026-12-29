import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  claimAmountCents,
  claimWindow,
  laDay,
  mailedOn,
  missingClaimFields,
  packetStatus,
  serviceFromOrder,
  statusLabel,
  trackingFromOrder,
  type ClaimOrder,
  type ClaimStatus,
  type ClaimType,
} from './claims';
import { errText } from './errText';
import './claims.css';

type ClaimRow = {
  id: string;
  order_id: string;
  order_no: string | null;
  sku: string | null;
  channel: string | null;
  claim_type: ClaimType;
  status: ClaimStatus;
  tracking_number: string | null;
  service: string | null;
  mailed_on: string | null;
  item_title: string | null;
  buyer_name: string | null;
  ship_line1: string | null;
  ship_city: string | null;
  ship_region: string | null;
  ship_postal: string | null;
  sale_cents: number | null;
  postage_cents: number | null;
  claim_cents: number | null;
  label_path: string | null;
  receipt_path: string | null;
  usps_claim_number: string | null;
  note: string | null;
  created_at: string;
  filed_at: string | null;
};

const ORDER_COLS = 'id,order_no,sku,channel,buyer_name,marketplace_title,item_cents,label_cost_cents,tracking_number,marketplace_tracking_number,label_file_name,label_storage_path,label_uploaded_at,shipped_at,packaged_at,paid_at,ship_line1,ship_city,ship_region,ship_postal,carrier';

function todayLa() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

function moneyText(cents: number | null, money: (n: number) => string) {
  return cents == null ? 'Missing' : money(cents);
}

export function ClaimsPage({ client, storeId, money, stamp, variant = 'app', onBack }: {
  client: SupabaseClient;
  storeId: string;
  money: (n: number) => string;
  stamp: (s: string) => string;
  variant?: 'app' | 'desktop';
  onBack?: () => void;
}) {
  const [claims, setClaims] = useState<ClaimRow[] | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ClaimOrder[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [claimNumber, setClaimNumber] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const today = todayLa();

  const load = useCallback(async () => {
    const { data, error: loadError } = await client.from('carrier_claims').select('*').eq('store_id', storeId).order('created_at', { ascending: false }).limit(100); // pragma: allowlist secret
    if (loadError) { setError(loadError.message); return; }
    setClaims((data || []) as ClaimRow[]);
  }, [client, storeId]);

  useEffect(() => { void load(); }, [load]);

  const open = claims?.find((row) => row.id === openId) || null;
  const openWindow = open ? claimWindow(open.claim_type, open.service || 'USPS Ground Advantage', open.mailed_on, today) : null;
  const openMissing = open ? missingClaimFields({
    tracking: open.tracking_number,
    mailedOn: open.mailed_on,
    saleCents: open.sale_cents,
    labelPath: open.label_path,
    receiptPath: open.receipt_path,
  }) : [];

  async function search() {
    const q = query.trim();
    if (!q) return;
    setBusy('search'); setError('');
    const safe = q.replace(/[%_,]/g, '');
    const { data, error: searchError } = await client.from('web_orders')
      .select(ORDER_COLS)
      .eq('store_id', storeId)
      .or(`order_no.ilike.%${safe}%,sku.eq.${safe},tracking_number.eq.${safe},marketplace_tracking_number.eq.${safe},label_file_name.ilike.%${safe}%`)
      .order('created_at', { ascending: false }) // pragma: allowlist secret
      .limit(12);
    setBusy('');
    if (searchError) { setError(searchError.message); return; }
    setHits((data || []) as ClaimOrder[]);
  }

  async function startClaim(order: ClaimOrder, type: ClaimType) {
    setBusy(order.id); setError('');
    const tracking = trackingFromOrder(order);
    const mailed = mailedOn(order);
    const service = serviceFromOrder(order);
    const saleCents = order.item_cents;
    const postage = order.label_cost_cents;
    const missing = missingClaimFields({
      tracking,
      mailedOn: mailed,
      saleCents,
      labelPath: order.label_storage_path,
      receiptPath: null,
    });
    const window = claimWindow(type, service, mailed, today);
    const status = packetStatus({ missing, windowState: window.state, current: 'needs_info' });
    const { data: userData } = await client.auth.getUser();
    const { data, error: insertError } = await client.from('carrier_claims').insert({
      store_id: storeId,
      order_id: order.id,
      order_no: order.order_no,
      sku: order.sku,
      channel: order.channel,
      claim_type: type,
      status,
      tracking_number: tracking,
      service,
      mailed_on: mailed,
      item_title: order.marketplace_title,
      buyer_name: order.buyer_name,
      ship_line1: order.ship_line1,
      ship_city: order.ship_city,
      ship_region: order.ship_region,
      ship_postal: order.ship_postal,
      sale_cents: saleCents,
      postage_cents: postage,
      claim_cents: claimAmountCents(saleCents, postage, type),
      label_path: order.label_storage_path,
      created_by: userData.user?.id || null,
      created_by_name: userData.user?.email || 'Admin',
    }).select('*').single();
    setBusy('');
    if (insertError) {
      if (insertError.code === '23505') {
        const { data: existing } = await client.from('carrier_claims').select('id').eq('store_id', storeId).eq('order_id', order.id).in('status', ['needs_info', 'waiting', 'ready', 'filed']).maybeSingle();
        if (existing?.id) {
          setHits(null);
          setQuery('');
          await load();
          setOpenId(existing.id);
          return;
        }
      }
      setError(insertError.message);
      return;
    }
    setHits(null);
    setQuery('');
    await load();
    setOpenId((data as ClaimRow).id);
  }

  async function saveClaim(patch: Partial<ClaimRow>) {
    if (!open) return;
    setBusy('save'); setError('');
    const next = { ...open, ...patch };
    const missing = missingClaimFields({
      tracking: next.tracking_number,
      mailedOn: next.mailed_on,
      saleCents: next.sale_cents,
      labelPath: next.label_path,
      receiptPath: next.receipt_path,
    });
    const window = claimWindow(next.claim_type, next.service || 'USPS Ground Advantage', next.mailed_on, today);
    const status = packetStatus({ missing, windowState: window.state, current: next.status });
    const { error: saveError } = await client.from('carrier_claims').update({
      ...patch,
      status,
      claim_cents: claimAmountCents(next.sale_cents, next.postage_cents, next.claim_type),
      updated_at: new Date().toISOString(),
      filed_at: status === 'filed' ? (open.filed_at || new Date().toISOString()) : open.filed_at,
    }).eq('id', open.id);
    setBusy('');
    if (saveError) { setError(saveError.message); return; }
    await load();
  }

  async function uploadReceipt(file: File | null) {
    if (!open || !file) return;
    setBusy('receipt'); setError('');
    const safe = file.name.replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'receipt.pdf';
    const path = `${storeId}/${open.id}/${Date.now()}-${safe}`;
    const { error: uploadError } = await client.storage.from('claim-files').upload(path, file, { contentType: file.type || 'application/pdf', upsert: false }); // pragma: allowlist secret
    if (uploadError) { setBusy(''); setError(uploadError.message); return; }
    await saveClaim({ receipt_path: path });
    setBusy('');
  }

  async function openFile(bucket: string, path: string | null) {
    if (!path) return;
    const { data, error: signError } = await client.storage.from(bucket).createSignedUrl(path, 120);
    if (signError || !data?.signedUrl) { setError(signError?.message || 'Could not open that file.'); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  }

  const proof = useMemo(() => {
    if (!open) return '';
    return [
      'Floor proof of value',
      `Order ${open.order_no || open.order_id}`,
      `Channel ${open.channel || ''}`,
      `SKU ${open.sku || ''}`,
      `Item ${open.item_title || ''}`,
      `Buyer ${open.buyer_name || ''}`,
      `Sale amount ${open.sale_cents == null ? '' : (open.sale_cents / 100).toFixed(2)}`,
      `Tracking ${open.tracking_number || ''}`,
      `Ship date ${open.mailed_on || ''}`,
      'Sale completed in Floor.',
    ].join('\n');
  }, [open]);

  return (
    <section className={`claims-page ${variant === 'app' ? 'claims-page-app' : ''}`}>
      {variant === 'app' && onBack ? (
        <div className="app-nav">
          <button type="button" onClick={onBack}>More</button>
          <div className="app-nav-title">Claims</div>
          <span />
        </div>
      ) : (
        <header className="claims-head">
          <h1>Claims</h1>
          <p>USPS lost and damaged packages. Floor fills the claim. Filing on USPS is recorded here.</p>
        </header>
      )}
      {error ? <p className="claims-error" role="alert">{error}</p> : null}

      {open ? (
        <article className="claims-card">
          <button type="button" className="claims-back" onClick={() => setOpenId(null)}>All claims</button>
          <h2>{open.item_title || open.order_no || 'Claim'}</h2>
          <p className="claims-status">{statusLabel(open.status)} · {open.claim_type === 'lost' ? 'Lost' : 'Damaged'}</p>
          <dl className="claims-facts">
            <div><dt>Order</dt><dd>{open.order_no || '—'} · SKU {open.sku || '—'}</dd></div>
            <div><dt>Tracking</dt><dd>{open.tracking_number || 'Missing'}</dd></div>
            <div><dt>Ship date</dt><dd>{open.mailed_on || 'Missing'}</dd></div>
            <div><dt>Service</dt><dd>{open.service || 'USPS Ground Advantage'}</dd></div>
            <div><dt>Buyer</dt><dd>{open.buyer_name || 'Missing'}</dd></div>
            <div><dt>Address</dt><dd>{[open.ship_line1, open.ship_city, open.ship_region, open.ship_postal].filter(Boolean).join(', ') || 'Missing'}</dd></div>
            <div><dt>Proof of value</dt><dd>{moneyText(open.sale_cents, money)} sale price</dd></div>
            <div><dt>Postage</dt><dd>{moneyText(open.postage_cents, money)}</dd></div>
            <div><dt>Claim amount</dt><dd>{moneyText(open.claim_cents, money)}</dd></div>
            <div><dt>Filing window</dt><dd>{openWindow?.opensOn && openWindow.closesOn ? `${openWindow.opensOn} to ${openWindow.closesOn}` : 'Needs a ship date'}</dd></div>
          </dl>
          {openMissing.length ? <p className="claims-missing">Still needed: {openMissing.join(', ')}</p> : null}
          {openWindow?.state === 'waiting' ? <p className="claims-note">USPS will not take this lost claim until {openWindow.opensOn}.</p> : null}
          {openWindow?.state === 'closed' ? <p className="claims-note">The USPS filing window closed on {openWindow.closesOn}.</p> : null}
          <div className="claims-actions">
            <button type="button" onClick={() => void openFile('order-labels', open.label_path)} disabled={!open.label_path}>Open label</button>
            <button type="button" onClick={() => {
              const blob = new Blob([proof], { type: 'text/plain' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = `proof-of-value-${open.order_no || open.id}.txt`;
              link.click();
              URL.revokeObjectURL(url);
            }}>Download proof of value</button>
            <label className="claims-upload">Drop-off receipt<input type="file" accept="application/pdf,image/*" onChange={(e) => { const file = e.target.files?.[0] || null; e.target.value = ''; void uploadReceipt(file); }} /></label>
            {open.receipt_path ? <button type="button" onClick={() => void openFile('claim-files', open.receipt_path)}>Open drop-off receipt</button> : null}
          </div>
          <label className="claims-field">USPS claim number
            <input value={claimNumber || open.usps_claim_number || ''} onChange={(e) => setClaimNumber(e.target.value)} placeholder="After you file on USPS" />
          </label>
          <div className="claims-actions">
            <button type="button" disabled={!!busy || open.status === 'filed' || open.status === 'paid'} onClick={() => void saveClaim({ status: 'filed', usps_claim_number: (claimNumber || open.usps_claim_number || '').trim() || null })}>Mark filed</button>
            <button type="button" disabled={!!busy} onClick={() => void saveClaim({ status: 'paid' })}>Mark paid</button>
            <button type="button" disabled={!!busy} onClick={() => void saveClaim({ status: 'denied' })}>Mark denied</button>
          </div>
          <p className="claims-note">Started {stamp(open.created_at)}. USPS pays Ground Advantage and Priority claims up to $100 of item value unless extra insurance was bought. A lost claim can also include postage.</p>
        </article>
      ) : (
        <>
          <div className="claims-card">
            <label className="claims-field">Find the order
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Order #, SKU, or tracking" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} />
            </label>
            <button type="button" disabled={busy === 'search' || !query.trim()} onClick={() => void search()}>Search</button>
            {hits ? (
              hits.length === 0 ? <p className="claims-note">No order matches.</p> : hits.map((order) => (
                <div key={order.id} className="claims-hit">
                  <strong>{order.marketplace_title || order.order_no}</strong>
                  <small>{order.order_no} · SKU {order.sku} · {order.channel} · {order.buyer_name || 'No buyer name'}</small>
                  <div className="claims-actions">
                    <button type="button" disabled={!!busy} onClick={() => void startClaim(order, 'lost')}>Lost package</button>
                    <button type="button" disabled={!!busy} onClick={() => void startClaim(order, 'damaged')}>Damaged</button>
                  </div>
                </div>
              ))
            ) : null}
          </div>
          <div className="claims-list">
            {claims === null ? <p className="claims-note">Loading…</p> : claims.length === 0 ? <p className="claims-note">No claims yet.</p> : claims.map((row) => (
              <button key={row.id} type="button" className="claims-row" onClick={() => { setOpenId(row.id); setClaimNumber(row.usps_claim_number || ''); }}>
                <span>
                  <strong>{row.item_title || row.order_no}</strong>
                  <small>{row.order_no} · {row.tracking_number || 'No tracking'} · {laDay(row.created_at) || ''}</small>
                </span>
                <em>{statusLabel(row.status)}</em>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
