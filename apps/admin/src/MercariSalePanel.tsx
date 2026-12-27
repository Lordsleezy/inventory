import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { displayProductTitle } from '@floor/store';
import { errText } from './errText';
import { parseDollars } from './dispositions';
import { dollarsText, mercariFeeDefault, mercariPayoutDefault, type MercariEntry } from './mercariMath';
import { withdrawListingsAfterSale } from './register/sale';

type Money = (n: number) => string;
type UnitHit = { sold_no_sale?: boolean; sku: string; brand: string; model: string; title: string; ask_cents: number | null; acquisition_cost_cents: number | null; state: string; condition: string | null };

const todayLA = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const unitName = (u: Pick<UnitHit, 'brand' | 'model' | 'title'>) =>
  displayProductTitle({ title: u.title, brand: u.brand, model: u.model, fallback: 'Untitled unit' });

/** Mercari sales are typed in by hand: sale price, Mercari fee, and payout. A label you paid is reimbursed and is not part of the sale. */
export function MercariSalePanel({ client, money, variant, initialSku, initialSaleCents, onClose, onSaved }: {
  client: SupabaseClient; money: Money; variant: 'desktop' | 'app';
  initialSku?: string; initialSaleCents?: number | null; onClose?: () => void; onSaved?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<UnitHit[]>([]);
  const [unit, setUnit] = useState<UnitHit | null>(null);
  const [editing, setEditing] = useState<MercariEntry | null>(null);
  const [sale, setSale] = useState('');
  const [fee, setFee] = useState('');
  const [feeTouched, setFeeTouched] = useState(false);
  const [payout, setPayout] = useState('');
  const [payoutTouched, setPayoutTouched] = useState(false);
  const [day, setDay] = useState(todayLA());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [entries, setEntries] = useState<MercariEntry[] | null>(null);

  const loadEntries = useCallback(async () => {
    const { data, error: e } = await client.rpc('portal_mercari_entries', { p_limit: 50 });
    if (e) { setError(e.message); return; }
    setEntries((data || []) as MercariEntry[]);
  }, [client]);
  useEffect(() => { void loadEntries(); }, [loadEntries]);

  useEffect(() => {
    if (!initialSku) return;
    let alive = true;
    void client.rpc('portal_mercari_find_units', { p_query: initialSku }).then(({ data, error: e }) => {
      if (!alive) return;
      const exact = ((data || []) as UnitHit[]).find(row => row.sku === initialSku);
      if (e) setError(e.message);
      else if (!exact) setError(`SKU ${initialSku} could not be loaded.`);
      else {
        setUnit(exact);
        if (initialSaleCents != null) setSale(dollarsText(initialSaleCents));
      }
    });
    return () => { alive = false; };
  }, [client, initialSku, initialSaleCents]);

  useEffect(() => {
    if (unit || editing || query.trim().length < 2) { setHits([]); return; }
    let alive = true;
    const timer = setTimeout(() => {
      void Promise.resolve(client.rpc('portal_mercari_find_units', { p_query: query.trim() })).then(({ data }) => {
        if (alive) setHits((data || []) as UnitHit[]);
      });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [client, query, unit, editing]);

  const saleCents = parseDollars(sale);
  const suggestedFee = mercariFeeDefault(saleCents, 0);
  const shownFee = feeTouched ? fee : suggestedFee == null ? '' : dollarsText(suggestedFee);
  const feeCents = parseDollars(shownFee);
  const suggestedPayout = mercariPayoutDefault(saleCents, 0, feeCents, 0);
  const shownPayout = payoutTouched ? payout : suggestedPayout == null ? '' : dollarsText(suggestedPayout);
  const payoutCents = parseDollars(shownPayout);
  const maxPayout = saleCents;
  const valid = !!(unit || editing) && !!saleCents && saleCents > 0 && feeCents != null && payoutCents != null
    && maxPayout != null && payoutCents <= maxPayout && !!day;

  function reset() {
    setUnit(null); setEditing(null); setQuery(''); setSale('');
    setFee(''); setFeeTouched(false); setPayout(''); setPayoutTouched(false); setDay(todayLA());
  }
  function startEdit(e: MercariEntry) {
    setEditing(e); setUnit(null);
    setSale(dollarsText(e.sale_cents));
    setFee(dollarsText(e.fee_cents)); setFeeTouched(true);
    setPayout(dollarsText(e.payout_cents)); setPayoutTouched(true); setDay(e.sold_on); setNotice(''); setError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    if (!valid || saleCents == null || feeCents == null || payoutCents == null) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (editing) {
        const { error: e } = await client.rpc('portal_mercari_update_sale', {
          p_id: editing.id, p_sale_cents: saleCents, p_fee_cents: feeCents, p_payout_cents: payoutCents,
          p_sold_on: day, p_note: null, p_buyer_shipping_cents: 0, p_label_cost_cents: 0,
        });
        if (e) throw e;
        setNotice('Saved. The sale and its commission were recalculated.');
      } else if (unit) {
        const { data, error: e } = await client.rpc('portal_mercari_record_sale', {
          p_sku: unit.sku, p_sale_cents: saleCents, p_fee_cents: feeCents, p_payout_cents: payoutCents,
          p_sold_on: day, p_note: null, p_buyer_shipping_cents: 0, p_label_cost_cents: 0,
        });
        if (e) throw e;
        const r = data as { cost_missing: boolean };
        const delistFailed = await withdrawListingsAfterSale([unit.sku]);
        const delistNote = delistFailed.length ? ' The eBay listing did not end yet. The hourly eBay check will try again.' : '';
        setNotice(r.cost_missing
          ? `Saved. SKU ${unit.sku} is recorded, but it has no cost yet, so Paul's payout waits until you enter one.${delistNote}`
          : `Saved. The Mercari sale for SKU ${unit.sku} is recorded.${delistNote}`);
      }
      reset();
      await loadEntries();
      onSaved?.();
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }

  async function remove(e: MercariEntry) {
    if (!window.confirm(`Delete this Mercari sale of SKU ${e.sku}? The sale comes out of the books and the unit goes back in stock.`)) return;
    setBusy(true); setError(''); setNotice('');
    const { error: err } = await client.rpc('portal_mercari_delete_sale', { p_id: e.id });
    setBusy(false);
    if (err) { setError(errText(err)); return; }
    if (editing?.id === e.id) reset();
    setNotice(`Deleted. SKU ${e.sku} is back in stock.`);
    await loadEntries();
  }

  const cls = variant === 'app' ? 'depop-panel depop-app' : 'depop-panel';
  return <div className={cls}>
    <section className="panel">
      <h2>{initialSku ? 'Mark sold' : editing ? `Edit Mercari sale · SKU ${editing.sku}` : 'Record a Mercari sale'}</h2>
      <form className="depop-form" onSubmit={e => void save(e)}>
        {!editing && (unit
          ? <div className="depop-picked"><strong>{unitName(unit)}</strong><small>SKU {unit.sku}{unit.sold_no_sale ? ' · Sold, no sale recorded' : ''}{unit.acquisition_cost_cents == null ? ' · no cost yet' : ` · cost ${money(unit.acquisition_cost_cents)}`}</small>
              <button type="button" className="text-button" onClick={() => { setUnit(null); setQuery(''); }}>change</button></div>
          : <label>Item (SKU or search)<input type="search" autoFocus value={query} placeholder="SKU, brand, model or title" onChange={e => setQuery(e.target.value)} />
              {hits.length > 0 && <div className="depop-hits">{hits.map(h => <button type="button" key={h.sku} onClick={() => { setUnit(h); setHits([]); if (!sale && h.ask_cents) setSale(dollarsText(h.ask_cents)); }}>
                <strong>{unitName(h)}</strong><small>SKU {h.sku} · {h.sold_no_sale ? 'Sold, no sale recorded' : h.condition || 'No grade'}{h.ask_cents != null ? ` · ${money(h.ask_cents)}` : ''}</small></button>)}</div>}
            </label>)}
        <label>Sale price ($)<input inputMode="decimal" value={sale} onChange={e => { setSale(e.target.value); setFeeTouched(false); setPayoutTouched(false); }} placeholder="0.00" /></label>
        <label>Mercari fee ($)<input inputMode="decimal" value={shownFee} onChange={e => { setFeeTouched(true); setFee(e.target.value); setPayoutTouched(false); }} placeholder="0.00" />
          <small className="hint">Defaults to 10% of the sale price. Type the fee Mercari shows if it is different.</small></label>
        <label>Payout, what Mercari paid me ($)<input inputMode="decimal" value={shownPayout} onChange={e => { setPayoutTouched(true); setPayout(e.target.value); }} placeholder="0.00" /></label>
        <label>Sale date<input type="date" value={day} max={todayLA()} onChange={e => setDay(e.target.value)} /></label>
        {payoutCents != null && maxPayout != null && payoutCents > maxPayout && <p className="error" role="alert">The payout can&apos;t be more than the sale price.</p>}
        {(sale && saleCents == null) || (shownFee && feeCents == null) || (shownPayout && payoutCents == null) ? <p className="error" role="alert">Enter amounts as dollars, like 24.99.</p> : null}
        <div className="actions"><button disabled={busy || !valid}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Save sale'}</button>
          {(editing || unit) && <button type="button" className="secondary" disabled={busy} onClick={reset}>Cancel</button>}</div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="hint" role="status">{notice}</p>}
      <p className="hint">Commission uses the sale price, the Mercari fee, and the item cost. A label you paid is reimbursed on Payouts and is not part of this sale. Saving marks the unit sold, removes it from the live Mercari list, opens delist tasks for other channels, and puts the order in Orders → To ship.</p>
      {initialSku && onClose && <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>}
    </section>
    {!initialSku && <section className="panel">
      <h2>Recent Mercari entries</h2>
      {entries === null ? <p className="hint">Loading…</p> : entries.length === 0 ? <div className="empty">No Mercari sales entered yet.</div> : <div className="ticket-list">
        {entries.map(e => <div className="ticket" key={e.id}>
          <div className="ticket-top"><strong>{e.item}</strong><span>{money(e.sale_cents)}</span></div>
          <small>SKU {e.sku} · {e.sold_on} · fee {money(e.fee_cents)} · payout {money(e.payout_cents)} · {e.cost_missing || e.profit_cents == null ? 'cost missing, payout waits' : `profit ${money(e.profit_cents)}`}</small>
          <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => startEdit(e)}>Edit</button>
            <button type="button" className="text-button danger" disabled={busy} onClick={() => void remove(e)}>Delete</button></div>
        </div>)}
      </div>}
    </section>}
  </div>;
}
