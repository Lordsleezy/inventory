import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  claimAmountCents,
  claimOrderMatches,
  claimOrdersFromPortal,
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
import { loadPortalWebOrders } from './webOrders';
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
  updated_at: string | null;
  filed_at: string | null;
};

function todayLa() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

function moneyText(cents: number | null, money: (n: number) => string) {
  return cents == null ? 'Missing' : money(cents);
}

function dollarsInput(cents: number | null) {
  return cents == null ? '' : (cents / 100).toFixed(2);
}

function centsFromDollars(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

type DraftFields = {
  tracking_number: string;
  mailed_on: string;
  service: string;
  item_title: string;
  buyer_name: string;
  ship_line1: string;
  ship_city: string;
  ship_region: string;
  ship_postal: string;
  sale: string;
  postage: string;
  note: string;
};

function draftFromClaim(row: ClaimRow): DraftFields {
  return {
    tracking_number: row.tracking_number || '',
    mailed_on: row.mailed_on || '',
    service: row.service || 'USPS Ground Advantage',
    item_title: row.item_title || '',
    buyer_name: row.buyer_name || '',
    ship_line1: row.ship_line1 || '',
    ship_city: row.ship_city || '',
    ship_region: row.ship_region || '',
    ship_postal: row.ship_postal || '',
    sale: dollarsInput(row.sale_cents),
    postage: dollarsInput(row.postage_cents),
    note: row.note || '',
  };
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
  const [draft, setDraft] = useState<DraftFields | null>(null);
  const [saved, setSaved] = useState('');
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
  useEffect(() => {
    if (!open) { setDraft(null); return; }
    setDraft(draftFromClaim(open));
    setClaimNumber(open.usps_claim_number || '');
  }, [open?.id, open?.updated_at, open?.receipt_path, open?.status]);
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
    const { data, error: searchError } = await loadPortalWebOrders(client);
    setBusy('');
    if (searchError) { setError(searchError.message); return; }
    setHits(claimOrdersFromPortal(data).filter((order) => claimOrderMatches(order, q)).slice(0, 12));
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
      item_title: order.marketplace_title || order.title || null,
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

  function draftPatch(): Partial<ClaimRow> {
    if (!draft) return {};
    return {
      tracking_number: draft.tracking_number.trim() || null,
      mailed_on: draft.mailed_on.trim() || null,
      service: draft.service.trim() || null,
      item_title: draft.item_title.trim() || null,
      buyer_name: draft.buyer_name.trim() || null,
      ship_line1: draft.ship_line1.trim() || null,
      ship_city: draft.ship_city.trim() || null,
      ship_region: draft.ship_region.trim() || null,
      ship_postal: draft.ship_postal.trim() || null,
      sale_cents: centsFromDollars(draft.sale),
      postage_cents: centsFromDollars(draft.postage),
      note: draft.note.trim() || null,
      usps_claim_number: (claimNumber || '').trim() || null,
    };
  }

  async function saveClaim(patch: Partial<ClaimRow>) {
    if (!open) return;
    setBusy('save'); setError(''); setSaved('');
    const fields = { ...draftPatch(), ...patch };
    const next = { ...open, ...fields };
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
      ...fields,
      status,
      claim_cents: claimAmountCents(next.sale_cents, next.postage_cents, next.claim_type),
      updated_at: new Date().toISOString(),
      filed_at: status === 'filed' ? (open.filed_at || new Date().toISOString()) : open.filed_at,
    }).eq('id', open.id);
    setBusy('');
    if (saveError) { setError(saveError.message); return; }
    await load();
    setSaved(status === 'needs_info' ? 'Incomplete draft saved.' : 'Draft saved.');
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
          <p className="claims-note">Order {open.order_no || '—'} · SKU {open.sku || '—'} · Claim amount {moneyText(open.claim_cents, money)}</p>
          {draft ? (
            <div className="claims-form">
              <label className="claims-field">Item
                <textarea value={draft.item_title} onChange={(e) => setDraft({ ...draft, item_title: e.target.value })} rows={2} />
              </label>
              <label className="claims-field">Tracking
                <input value={draft.tracking_number} onChange={(e) => setDraft({ ...draft, tracking_number: e.target.value })} />
              </label>
              <label className="claims-field">Ship date
                <input type="date" value={draft.mailed_on} onChange={(e) => setDraft({ ...draft, mailed_on: e.target.value })} />
              </label>
              <label className="claims-field">Service
                <input value={draft.service} onChange={(e) => setDraft({ ...draft, service: e.target.value })} />
              </label>
              <label className="claims-field">Buyer
                <input value={draft.buyer_name} onChange={(e) => setDraft({ ...draft, buyer_name: e.target.value })} />
              </label>
              <label className="claims-field">Street
                <input value={draft.ship_line1} onChange={(e) => setDraft({ ...draft, ship_line1: e.target.value })} />
              </label>
              <label className="claims-field">City
                <input value={draft.ship_city} onChange={(e) => setDraft({ ...draft, ship_city: e.target.value })} />
              </label>
              <label className="claims-field">State
                <input value={draft.ship_region} onChange={(e) => setDraft({ ...draft, ship_region: e.target.value })} />
              </label>
              <label className="claims-field">ZIP
                <input value={draft.ship_postal} onChange={(e) => setDraft({ ...draft, ship_postal: e.target.value })} />
              </label>
              <label className="claims-field">Sale price
                <input inputMode="decimal" value={draft.sale} onChange={(e) => setDraft({ ...draft, sale: e.target.value })} />
              </label>
              <label className="claims-field">Postage
                <input inputMode="decimal" value={draft.postage} onChange={(e) => setDraft({ ...draft, postage: e.target.value })} />
              </label>
              <label className="claims-field">Note
                <textarea value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} rows={3} />
              </label>
            </div>
          ) : null}
          <p className="claims-note">Filing window {openWindow?.opensOn && openWindow.closesOn ? `${openWindow.opensOn} to ${openWindow.closesOn}` : 'needs a ship date'}.</p>
          {openMissing.length ? <p className="claims-missing">Still needed: {openMissing.join(', ')}</p> : null}
          {saved ? <p className="claims-saved">{saved}</p> : null}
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
            <label className="claims-upload">Upload documentation<input type="file" accept="application/pdf,image/*" onChange={(e) => { const file = e.target.files?.[0] || null; e.target.value = ''; void uploadReceipt(file); }} /></label>
            {open.receipt_path ? <button type="button" onClick={() => void openFile('claim-files', open.receipt_path)}>Open documentation</button> : null}
          </div>
          <label className="claims-field">USPS claim number
            <input value={claimNumber} onChange={(e) => setClaimNumber(e.target.value)} placeholder="After you file on USPS" />
          </label>
          <div className="claims-actions">
            <button type="button" disabled={!!busy} onClick={() => void saveClaim({})}>Save draft</button>
            <button type="button" disabled={!!busy || open.status === 'filed' || open.status === 'paid'} onClick={() => void saveClaim({ status: 'filed' })}>Mark filed</button>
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
                  <strong>{order.marketplace_title || order.title || order.order_no}</strong>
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
