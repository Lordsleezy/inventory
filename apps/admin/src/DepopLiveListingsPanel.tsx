import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { DepopSalePanel } from './DepopSalePanel';

type Row = { sku: string; price_cents: number | null; listing_url: string | null; listed_at: string | null; unit_state: string; do_not_list: boolean; defective: boolean; needs_removal?: boolean };
type Hit = { sku: string; title: string; photo_path: string | null; unit_state: string; do_not_list: boolean; defective: boolean };
const requiresRemoval = (row: Row) => row.needs_removal === true || ['sold', 'replaced', 'given_away'].includes(row.unit_state);
const todayLA = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const startOfWeekLA = () => { const d = new Date(`${todayLA()}T12:00:00`); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toLocaleDateString('en-CA'); };

export function DepopLiveListingsPanel({ client, money, variant }: { client: SupabaseClient; money: (n: number) => string; variant: 'desktop' | 'app' }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [picked, setPicked] = useState<Hit | null>(null);
  const [selected, setSelected] = useState<Row | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState('');
  const [price, setPrice] = useState('');
  const [listedOn, setListedOn] = useState(todayLA());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [swipe, setSwipe] = useState<{ id: string; x: number } | null>(null);
  const touchOrigin = useRef<{ id: string; x: number } | null>(null);
  const load = useCallback(async () => {
    const { data, error: e } = await client.rpc('portal_depop_live_listings');
    if (e) { setError(errText(e)); return; }
    setRows((data || []) as Row[]);
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!query.trim()) { setHits([]); return; }
    let alive = true;
    const timer = setTimeout(() => { void client.rpc('portal_depop_find_listing_units', { p_query: query.trim() }).then(({ data }) => { if (alive) setHits((data || []) as Hit[]); }); }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [client, query]);

  const removalCount = useMemo(() => (rows || []).filter(requiresRemoval).length, [rows]);
  const listedThisWeek = useMemo(() => (rows || []).filter(row => row.listed_at && row.listed_at.slice(0, 10) >= startOfWeekLA()).length, [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rank = (row: Row) => (requiresRemoval(row) ? 0 : 1);
    return (rows || [])
      .filter(row => !q || row.sku.toLowerCase().includes(q) || (row.listing_url || '').toLowerCase().includes(q))
      .slice()
      .sort((a, b) => rank(a) - rank(b) || a.sku.localeCompare(b.sku));
  }, [rows, search]);
  const needsRemoval = shown.filter(requiresRemoval);
  const rest = shown.filter(row => !requiresRemoval(row));
  async function add(e: React.FormEvent) {
    e.preventDefault(); if (!picked) return;
    const cents = Math.round(Number(price) * 100);
    if (!Number.isInteger(cents) || cents < 0) { setError('Enter a valid Depop price.'); return; }
    setBusy(true); setError(''); setNotice('');
    const { error: e2 } = await client.rpc('portal_depop_add_listing', { p_sku: picked.sku, p_url: url.trim(), p_price_cents: cents, p_listed_at: listedOn });
    setBusy(false);
    if (e2) { setError(errText(e2)); return; }
    setNotice(`SKU ${picked.sku} added to the live Depop list.`); setAdding(false); setPicked(null); setQuery(''); setUrl(''); setPrice(''); setListedOn(todayLA()); await load();
  }
  async function remove(row: Row) {
    const label = row.sku ? `SKU ${row.sku}` : 'this listing';
    if (!window.confirm(`Remove ${label} from the live Depop list? Only confirm if it is already off Depop.`)) return;
    setBusy(true); setError('');
    const { error: e } = row.listing_url
      ? await client.rpc('portal_depop_remove_post', { p_url: row.listing_url })
      : await client.rpc('portal_depop_remove_listing', { p_sku: row.sku });
    setBusy(false); if (e) { setError(errText(e)); return; }
    setNotice(`${label} removed from the live Depop list.`); await load();
  }

  const cls = variant === 'app' ? 'depop-live depop-live-app' : 'depop-live';
  return <div className={cls}>
    <section className="panel depop-live-summary">
      <div className="depop-live-top"><strong className="depop-live-count">{rows === null ? '…' : rows.length}</strong><span>live on Depop</span><button type="button" className="text-button" onClick={() => { setAdding(v => !v); setSelected(null); setError(''); }}>{adding ? 'Cancel' : '+ Add'}</button></div>
      <div className="depop-live-metrics"><div className={removalCount ? 'depop-live-sold' : ''}><strong>{removalCount}</strong><span>Needs removal</span></div><div><strong>{listedThisWeek}</strong><span>Listed this week</span></div></div>
      {adding && <form className="depop-form" onSubmit={e => void add(e)}>
        <label>Find SKU<input autoFocus type="search" value={query} placeholder="Search SKU or item" onChange={e => setQuery(e.target.value)} /></label>
        {hits.length > 0 && !picked && <div className="depop-hits">{hits.map(hit => <button type="button" key={hit.sku} onClick={() => { setPicked(hit); setHits([]); }}><strong>SKU {hit.sku}</strong><small>{hit.title} · {hit.unit_state}</small></button>)}</div>}
        {picked && <div className="depop-picked"><strong>SKU {picked.sku}</strong><small>{picked.title}</small><button type="button" className="text-button" onClick={() => setPicked(null)}>change</button></div>}
        <label>Depop listing URL<input type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.depop.com/products/…" /></label>
        <label>Price ($)<input required inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} /></label>
        <label>Listed on<input required type="date" max={todayLA()} value={listedOn} onChange={e => setListedOn(e.target.value)} /></label>
        <button disabled={busy || !picked}>{busy ? 'Saving…' : 'Add live listing'}</button>
      </form>}
      {error && <p className="error" role="alert">{error}</p>}{notice && <p className="hint" role="status">{notice}</p>}
    </section>
    {!adding && !selected && <section className="panel"><label>Search SKU<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search SKU" /></label>
      {rows === null ? <p className="hint">Loading Depop SKUs…</p> : shown.length === 0 ? <div className="empty">No matching live Depop SKUs.</div> : <>
        {needsRemoval.length > 0 && <div className="depop-needs-head">Needs removal</div>}
        {needsRemoval.length > 0 && <p className="hint depop-swipe-hint">Swipe right on a SKU, then tap Delete.</p>}
        {needsRemoval.length > 0 && <div className="depop-sku-list has-needs">{needsRemoval.map(row => <DepopSwipeRow key={row.listing_url || row.sku} row={row} money={money} busy={busy} needsRemoval swipe={swipe} setSwipe={setSwipe} touchOrigin={touchOrigin} onOpen={() => { if (!row.sku) return; setError(''); setSelected(row); }} onDelete={() => void remove(row)} />)}</div>}
        {rest.length > 0 && <div className="depop-sku-list">{rest.map(row => <DepopSwipeRow key={row.listing_url || row.sku} row={row} money={money} busy={busy} swipe={swipe} setSwipe={setSwipe} touchOrigin={touchOrigin} onOpen={() => { if (!row.sku) return; setError(''); setSelected(row); }} onDelete={() => void remove(row)} />)}</div>}
      </>}
    </section>}
    {selected && <section className="depop-mark-sold"><button type="button" className="text-button" onClick={() => setSelected(null)}>‹ Depop SKUs</button>
      <DepopSalePanel key={selected.sku} client={client} money={money} variant={variant} initialSku={selected.sku} initialSaleCents={selected.price_cents} onClose={() => setSelected(null)} onSaved={() => { setSelected(null); void load(); }} />
    </section>}
  </div>;
}

function DepopSwipeRow({
  row, money, busy, needsRemoval, swipe, setSwipe, touchOrigin, onOpen, onDelete,
}: {
  row: Row;
  money: (n: number) => string;
  busy: boolean;
  needsRemoval?: boolean;
  swipe: { id: string; x: number } | null;
  setSwipe: (next: { id: string; x: number } | null) => void;
  touchOrigin: { current: { id: string; x: number } | null };
  onOpen: () => void;
  onDelete: () => void;
}) {
  const id = row.listing_url || row.sku;
  const dx = swipe?.id === id ? swipe.x : 0;
  return (
    <div className={`depop-sku-row depop-swipe${needsRemoval ? ' needs-removal' : ''}`}>
      <button type="button" className="depop-swipe-delete" tabIndex={-1} disabled={busy} onClick={onDelete}>Delete</button>
      <div
        className="depop-swipe-slide"
        style={{ transform: dx > 0 ? `translateX(${dx}px)` : undefined }}
        onTouchStart={(e) => { touchOrigin.current = { id, x: e.touches[0]?.clientX ?? 0 }; }}
        onTouchMove={(e) => {
          const o = touchOrigin.current;
          if (!o || o.id !== id) return;
          const x = (e.touches[0]?.clientX ?? 0) - o.x;
          if (x > 8) setSwipe({ id, x: Math.min(88, x) });
          else if (swipe?.id === id) setSwipe({ id, x: 0 });
        }}
        onTouchEnd={() => {
          if (swipe?.id === id && swipe.x >= 56) setSwipe({ id, x: 80 });
          else setSwipe(null);
          touchOrigin.current = null;
        }}
      >
        <button type="button" className="depop-sku-open" onClick={() => {
          if (swipe?.id === id && swipe.x > 24) { setSwipe(null); return; }
          onOpen();
        }}>
          <strong>{row.sku || 'No SKU'}</strong>
          {row.price_cents != null && <small>{money(row.price_cents)}</small>}
          {needsRemoval && <span className="depop-needs-chip">Needs removal</span>}
          <b aria-hidden={!!1 /* pragma: allowlist secret */}>›</b>
        </button>
      </div>
    </div>
  );
}
