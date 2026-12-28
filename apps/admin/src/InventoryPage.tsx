import { ReceiveGroupRow, type GroupedInventory } from './ReceiveGroupRow';
import { useEffect, useState } from 'react';
import { displayProductTitle } from '@floor/store';
import type { SupabaseClient } from '@supabase/supabase-js';
import { GatedReceivePanel } from './GatedReceivePanel';
import { ATTENTION_SECTIONS, NeedsAttentionPanel, useAttentionCounts } from './NeedsAttentionPanel';
import { UnitEditDrawer } from './UnitEditDrawer';
import { LookupTestPage } from './LookupTestPage';
import { FloorProductsPage } from './FloorProductsPage';
import { MarkerMatPage } from './MarkerMatPage';
import { CategoryPanel } from './CategoryPanel';
import type { AttentionSection, InventoryTab } from './navigation';
import { errText } from './errText';
import { reviewReasonLabel } from './inventoryReview';
import { DispositionsPanel } from './DispositionDialogs';
import { inventoryMissingText } from './inventoryMissing';
import { InventoryTotals } from './InventoryTotals';
import { ListingIssuesPanel } from './ChannelCheckboxes';
import { ReceiveIssueLinks } from './ReceiveWorkStatus';
import { INVENTORY_BUCKET_LABELS, inventoryBucketStatus, type InventoryBucket } from './totalsMath';
import { StockMergePage } from './StockMergePage';
import { FixTitlesPage } from './FixTitlesPage';
import { hydratePhotoUrlCache, persistPhotoUrlCache, signListThumbs, signPhotoUrls } from './unitPhotos';
import { UnitListThumb } from './UnitListThumb';
import { locationMenuLabel, sortLocationChoices, type LocationChoice } from './locationPlace';
import { inventoryListStatus } from './inventoryListStatus';
import { inventorySoldLabel, inventoryUnitSold } from './inventorySoldMark';
import {
  DEFAULT_INVENTORY_FILTERS,
  INVENTORY_PRICE_FILTERS,
  INVENTORY_RECEIVED_FILTERS,
  INVENTORY_SORTS,
  inventoryFiltersActive,
  inventoryListRpcExtras,
  type InventoryListFilters,
} from './inventoryFilters';

type Row = GroupedInventory & {
  sku: string; brand: string; model: string; title: string; condition: string | null;
  ask_cents: number | null; acquisition_cost_cents: number | null; state: string;
  qty_on_hand?: number; is_stocked?: boolean; sold_qty?: number;
  received_at: string; photo_path: string | null; photo_count: number;
  defective?: boolean; not_for_sale?: boolean; missing?: string[];
  sold_at?: string | null; sold_price_cents?: number | null;
  locations?: string; assigned?: number;
};
type Listing = { channel: string; status: string; listing_id: string | null };
type Photo = { id: number; path: string; is_primary: boolean };
type Sale = { sold_at: string; price_cents: number; actor_name: string; receipt_no: string };
type Detail = { unit: Record<string, unknown>; photos: Photo[]; listings: Listing[]; sales: Sale[] };
type List = { items: Row[]; totals: { unit_count: number; row_count?: number; piece_count?: number; cost_cents?: number; missing_cost?: number } };
type Props = {
  client: SupabaseClient; storeId: string; accessToken: string; money: (n: number) => string; stamp: (s: string) => string;
  tab: InventoryTab; onTab: (t: InventoryTab) => void;
  attentionSection: AttentionSection; onAttentionSection: (s: AttentionSection) => void;
  onCostChanged: () => void;
  /** Portal admin / manager — show Delete in the unit editor. */
  canDelete?: boolean;
  /** Associates: list tabs only (no Receive / fix queues / Lookup test). The server also withholds sold prices and cost. */
  associateBrowseOnly?: boolean;
  /** Admin paper receive behavior. */
  paulUi?: boolean;
};

/** Unit-list subtabs, in this order. Everything after them is an admin tool. */
const LIST_TABS: [InventoryTab, string][] = [['in-stock', 'In stock'], ['listed', 'Listed'], ['not-ready', 'Not ready'], ['sold', 'Sold'], ['needs-check', 'Needs check'], ['no-location', 'In store'], ['dns', 'DNS'], ['defective', 'Defective'], ['never-list', 'Never list']];
/** Associates: browse stock + sold; search still finds any SKU via inventoryListStatus. */
const STAFF_LIST_TABS: [InventoryTab, string][] = [['in-stock', 'In stock'], ['sold', 'Sold']];
const CARD_TABS: Partial<Record<InventoryTab, InventoryBucket>> = { total: 'total', listed: 'listed', 'not-listed': 'not_listed', 'not-ready': 'not_ready', dns: 'dns', defective: 'defective' };
const TOOL_TABS: [InventoryTab, string][] = [['left-store', 'Replaced / given away'], ['merge-duplicates', 'Merge duplicates'], ['fix-titles', 'Fix titles'], ['receive', 'Receive'], ['lookup-test', 'Lookup test'], ['products', 'Products'], ['measure-mat', 'Measure mat']];
const MISSING_LABEL: Record<string, string> = { spec: 'weight & box', upc: 'UPC', specifics: 'item specifics', category_review: 'category review', photo_match: 'stock photo match' };
const missingText = (m: string[]) => {
  const fields = m.filter(k => !reviewReasonLabel(k));
  const reviews = m.map(reviewReasonLabel).filter((x): x is string => Boolean(x));
  return [fields.length ? `Missing ${fields.map(k => MISSING_LABEL[k] || k).join(', ')}` : '', ...reviews].filter(Boolean).join(' · ');
};

const label = (s: string) => s === 'available' ? 'In stock' : s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
/** Sold units with no cost first, then any other missing cost, ahead of the tab's own order. */
const missingCostRank = (u: { acquisition_cost_cents: number | null; state: string }) =>
  u.acquisition_cost_cents == null ? (u.state === 'sold' ? 0 : 1) : 2;
const name = (u: Row) => displayProductTitle({ title: u.title, brand: u.brand, model: u.model, fallback: 'Untitled unit' });

export function InventoryPage({
  client, storeId, accessToken, money, stamp, tab, onTab, attentionSection, onAttentionSection, onCostChanged,
  canDelete = false,
  associateBrowseOnly = false,
  paulUi = false,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('in_stock');
  const [location, setLocation] = useState('all');
  const [locationOptions, setLocationOptions] = useState<LocationChoice[]>([]);
  const [sort, setSort] = useState('sku');
  const [listFilters, setListFilters] = useState<InventoryListFilters>(DEFAULT_INVENTORY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedMissing, setSelectedMissing] = useState<string[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>(() => {
    hydratePhotoUrlCache(storeId);
    return {};
  });
  const mergeUrls = (extra: Record<string, string>) => {
    if (!Object.keys(extra).length) return;
    setUrls((prev) => {
      const next = { ...prev, ...extra };
      persistPhotoUrlCache(storeId, next);
      return next;
    });
  };
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [detailKey, setDetailKey] = useState(0);
  const [noLocationCount, setNoLocationCount] = useState(0);
  const staffTabs = associateBrowseOnly;
  const listTab = staffTabs
    ? (tab === 'receive' ? null : tab === 'sold' ? 'sold' : 'in-stock')
    : ((LIST_TABS.some(([id]) => id === tab) || CARD_TABS[tab] || tab === 'unfinished') ? tab : null);
  const queue = listTab === 'unfinished' && !associateBrowseOnly && attentionSection !== 'all' ? attentionSection : null;
  const counts = useAttentionCounts(client, listTab === 'unfinished' && !associateBrowseOnly, refresh);
  // Status only narrows In stock; the other subtabs have a fixed status.
  const cardBucket = listTab ? CARD_TABS[listTab] : undefined;
  const tabStatus = staffTabs && listTab === 'in-stock' ? 'in_stock' : listTab === 'never-list' ? 'inventory_never_list' : cardBucket ? inventoryBucketStatus(cardBucket) : listTab === 'no-location' ? 'in_stock' : listTab === 'sold' ? 'sold' : listTab === 'defective' ? 'defective' : listTab === 'dns' ? 'dns' : listTab === 'unfinished' ? 'all' : listTab === 'needs-check' ? 'needs_check' : status;
  // Typed search looks across every state so a sold SKU still resolves without switching tabs.
  const pStatus = inventoryListStatus(tabStatus, query);
  const pUnfinished = listTab === 'unfinished' && !query.trim();
  // Associates still open sold units; the server withholds sold prices / cost.
  const hideMoney = associateBrowseOnly && listTab === 'sold';
  const effectiveLocation = listTab === 'no-location' ? (query.trim() ? 'all' : 'unassigned') : location;

  useEffect(() => {
    if (staffTabs && tab !== 'in-stock' && tab !== 'sold' && tab !== 'receive') onTab('in-stock');
  }, [staffTabs, tab, onTab]);

  useEffect(() => {
    let active = true;
    void client.rpc('portal_unassigned_inventory_count').then(({ data }) => {
      if (active && typeof data === 'number') setNoLocationCount(data);
    });
    return () => { active = false; };
  }, [client, storeId, refresh]);

  useEffect(() => {
    let active = true;
    void client.rpc('portal_bay_list').then(({ data }) => {
      if (active) setLocationOptions(sortLocationChoices(((data as { locations?: LocationChoice[] } | null)?.locations) || []));
    });
    return () => { active = false; };
  }, [client, storeId]);

  useEffect(() => {
    if (!listTab || queue) return;
    let active = true;
    const timer = setTimeout(() => { setLoading(true); setError(''); void (async () => {
      try {
        const filterArgs = inventoryListRpcExtras(listFilters);
        const { data, error: e } = await client.rpc('receive_inventory_list', {
          p_query: query, p_status: pStatus, p_unfinished: pUnfinished,
          p_sort: listTab === 'no-location' ? 'sku' : filterArgs.p_sort ?? sort,
          ...(filterArgs.p_received ? { p_received: filterArgs.p_received, p_price: filterArgs.p_price } : {}),
          p_offset: offset, p_limit: 24, p_location: effectiveLocation,
        });
        if (e) throw e;
        const next = data as List;
        if (active) {
          if (listTab === 'no-location') next.items.sort((a, b) => missingCostRank(a) - missingCostRank(b) || Number(b.state === 'reserved') - Number(a.state === 'reserved') || Number(b.state === 'sold') - Number(a.state === 'sold') || Number(b.sku) - Number(a.sku));
          setList(next);
          setLoading(false);
        }
        const signed = await signListThumbs(client, next.items.map((x) => x.photo_path)).catch(() => ({}));
        if (active) mergeUrls(signed);
      } catch (e) { if (active) setError(errText(e)); }
      finally { if (active) setLoading(false); }
    })(); }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [client, listTab, queue, query, pStatus, pUnfinished, sort, offset, refresh, effectiveLocation, listFilters]);

  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    let active = true; setDetail(null);
    void (async () => {
      try {
        const { data, error: e } = await client.rpc(associateBrowseOnly ? 'staff_inventory_detail' : 'portal_inventory_detail', { p_sku: selected });
        if (e) throw e;
        if (!data) throw new Error('Unit not found');
        const next = data as Detail;
        const signed = await signPhotoUrls(client, next.photos.map((x) => x.path)).catch(() => ({}));
        if (active) {
          setDetail(next);
          setUrls(prev => ({ ...prev, ...signed }));
        }
      } catch (e) { if (active) setError(errText(e)); }
    })();
    return () => { active = false; };
  }, [client, selected, detailKey, associateBrowseOnly]);

  if (staffTabs && tab === 'receive') {
    return <>
      <header><div><div className="eyebrow">RECEIVE</div><h1>Receive</h1><p>Scan a UPC to look up product data, then receive with a real photo.</p></div></header>
      <GatedReceivePanel client={client} storeId={storeId} accessToken={accessToken} staffMode onSaved={() => setRefresh(n => n + 1)} paulUi={paulUi} />
    </>;
  }

  const change = (set: () => void) => { set(); setOffset(0); setList(null); };
  const pickTab = (t: InventoryTab) => { setOffset(0); setList(null); onTab(t); };
  const total = list?.totals.row_count ?? list?.totals.unit_count ?? 0;
  return <>
    <header><div><div className="eyebrow">FLOOR INVENTORY</div><h1>Inventory</h1><p>{listTab === 'in-stock' ? (staffTabs ? 'Units in stock. Search finds any SKU, including sold.' : 'For-sale units on hand. Click a unit to edit details, price, cost, package size, and photos.') : listTab === 'dns' ? 'Store / website pickup only. Never listed on eBay, Amazon, TikTok Shop, Depop or Mercari.' : listTab === 'sold' ? (associateBrowseOnly ? 'Sold units by SKU. Search also finds them from In stock.' : 'Sold units and what they sold for.') : listTab === 'defective' ? 'Not-for-sale units and anything graded Defective. These only need a brand.' : listTab === 'needs-check' ? 'Complete units with no channel checked yet. Open one and tick eBay, Amazon or TikTok Shop.' : listTab === 'unfinished' && queue === 'missing-cost' ? 'What we paid for each unit. Sold units are first. Saving a cost updates that sale’s payout.' : listTab === 'unfinished' ? 'For-sale units missing a photo, price, or other required info.' : tab === 'left-store' ? 'Units that left the store without a sale: replacements sent to customers and items given away. Their cost counts against profit and expenses.' : tab === 'receive' ? 'Scan a UPC to look up product data, then receive with a real photo.' : tab === 'lookup-test' ? 'Read-only UPC accuracy test — Amazon vs UPCitemdb. Does not create inventory.' : tab === 'products' ? 'Shared UPC product database — edits stick for future scans. Price/condition stay on each unit.' : tab === 'measure-mat' ? 'Printable 50 mm scale mat for Receive photo measuring.' : ''}</p></div></header>
    {!staffTabs && (listTab ?? tab) !== 'receive' && <>
      <ListingIssuesPanel variant="bar" client={client} onOpen={sku => { setSelected(sku); setSelectedMissing([]); }} />
      <ReceiveIssueLinks client={client} onOpen={sku => { setSelected(sku); setSelectedMissing([]); }} />
    </>}
    <InventoryTotals client={client} variant="desktop" totalOnly={staffTabs} refreshKey={refresh} selected={cardBucket} onSelect={bucket => {
      if (staffTabs) return;
      setQuery(''); setLocation('all');
      pickTab(bucket === 'not_listed' ? 'not-listed' : bucket === 'not_ready' ? 'not-ready' : bucket);
    }} />
    <div className="inventory-tabs">
      {(staffTabs ? STAFF_LIST_TABS : [...LIST_TABS, ...TOOL_TABS]).map(([id, text]) => <button type="button" key={id} className={(listTab ?? tab) === id ? 'active' : ''} onClick={() => pickTab(id)}>{text}{id === 'no-location' && <small className="inventory-tab-count">{noLocationCount}</small>}</button>)}
    </div>
    {listTab === 'unfinished' && !associateBrowseOnly && (
      <div className="inventory-tabs report-tabs online-channel-tabs">
        <button type="button" className={!queue ? 'active' : ''} onClick={() => { setOffset(0); setList(null); onAttentionSection('all'); }}>All unfinished</button>
        {ATTENTION_SECTIONS.map(([id, text]) => <button type="button" key={id} className={queue === id ? 'active' : ''} onClick={() => onAttentionSection(id)}>{text}{counts[id] !== undefined && <small>{counts[id]}</small>}</button>)}
      </div>
    )}
    {!listTab && tab === 'merge-duplicates' ? <StockMergePage client={client} money={money} /> : !listTab && tab === 'fix-titles' ? <FixTitlesPage client={client} onChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} /> : !listTab && tab === 'left-store' ? <DispositionsPanel client={client} money={money} stamp={stamp} kind={null} title="Replaced and given away" hint="Undo puts a unit back in stock and reverses its cost and commission effects." refreshKey={refresh} onChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} /> : !listTab && tab === 'missing-category' ? <CategoryPanel client={client} storeId={storeId} /> : !listTab && tab === 'lookup-test' ? <LookupTestPage accessToken={accessToken} /> : !listTab && tab === 'products' ? <FloorProductsPage client={client} /> : !listTab && tab === 'measure-mat' ? <MarkerMatPage /> : !listTab && tab === 'receive' ? <GatedReceivePanel client={client} storeId={storeId} accessToken={accessToken} staffMode={staffTabs} onSaved={() => setRefresh(n => n + 1)} paulUi={paulUi} /> : queue ? <NeedsAttentionPanel client={client} storeId={storeId} money={money} stamp={stamp} section={queue} onCostChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} /> : <>
    {cardBucket && <h2>{INVENTORY_BUCKET_LABELS[cardBucket]}</h2>}
    <div className="inventory-controls">
      <label>Search<input type="search" placeholder="SKU, brand, model or title" value={query} onChange={e => change(() => setQuery(e.target.value))} /></label>
      {listTab === 'in-stock' && !staffTabs && <label>Status<select value={status} onChange={e => change(() => setStatus(e.target.value))}>
        <option value="in_stock">In stock</option><option value="inventory_listed">Listed</option>
        <option value="reserved">Reserved</option><option value="repair">Repair</option>
        <option value="delisted">Delisted listing</option><option value="all">All statuses</option><option value="voided">Voided</option>
        <option value="scrapped">Scrapped</option><option value="lost">Lost</option>
      </select></label>}
      <label>Location<select value={location} onChange={e => change(() => setLocation(e.target.value))}>
        <option value="all">All locations</option><option value="unassigned">Unassigned stock</option>
        {locationOptions.map((item) => <option key={item.code} value={item.code}>{locationMenuLabel(item)}</option>)}
      </select></label>
      <label>Sort<select value={sort} onChange={e => change(() => setSort(e.target.value))}>
        <option value="sku">SKU (newest)</option>{!hideMoney && <option value="price">Price (low to high)</option>}
        <option value="date">{listTab === 'sold' ? 'Date sold (newest)' : 'Date added (newest)'}</option>
      </select></label>
      <button type="button" className={inventoryFiltersActive(listFilters) ? undefined : 'secondary'} onClick={() => setFilterOpen(open => !open)}>
        Filter{inventoryFiltersActive(listFilters) ? ' · On' : ''}
      </button>
    </div>
    {filterOpen && <div className="inventory-controls">
      <label>Received<select value={listFilters.received} onChange={e => change(() => setListFilters(prev => ({ ...prev, received: e.target.value as InventoryListFilters['received'] })))}>
        {INVENTORY_RECEIVED_FILTERS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>
      <label>Price<select value={listFilters.price} onChange={e => change(() => setListFilters(prev => ({ ...prev, price: e.target.value as InventoryListFilters['price'] })))}>
        {INVENTORY_PRICE_FILTERS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>
      <label>Filter sort<select value={listFilters.sort} onChange={e => change(() => setListFilters(prev => ({ ...prev, sort: e.target.value as InventoryListFilters['sort'] })))}>
        {INVENTORY_SORTS.filter(([id]) => !hideMoney || (id !== 'price' && id !== 'price_desc')).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select></label>
      {inventoryFiltersActive(listFilters) && <button type="button" className="secondary" onClick={() => change(() => setListFilters(DEFAULT_INVENTORY_FILTERS))}>Clear filters</button>}
    </div>}
    {error && <div className="alert" role="alert">{error}</div>}
    <div className={`stats inventory-stats${(list?.totals.piece_count != null && list.totals.piece_count !== total) || (!associateBrowseOnly && list?.totals.missing_cost != null) ? '' : ' inventory-stats-one'}`}>
      <div className="stat"><span>Units</span><strong>{list?.totals.piece_count ?? total}</strong></div>
      {list?.totals.piece_count != null && list.totals.piece_count !== total && <div className="stat"><span>Items (rows)</span><strong>{total}</strong></div>}
      {!associateBrowseOnly && list?.totals.missing_cost != null && <button type="button" className="stat stat-button" onClick={() => onAttentionSection('missing-cost')}><span>Missing cost</span><strong>{list.totals.missing_cost}</strong></button>}
    </div>
    <section className="panel inventory-panel">
      {loading && <p className="hint">Loading inventory…</p>}
      {!loading && list?.items.length === 0 && <div className="empty">{query.trim() ? 'No units match that search.' : staffTabs && listTab === 'in-stock' ? 'No in-stock units match.' : listTab === 'in-stock' ? 'No for-sale units match. Not-for-sale and defective units are under Defective.' : 'No units match this filter.'}</div>}
      {list?.items.map((u, idx) => { if(!query.trim() && listTab !== 'not-listed' && u.group_id && (u.group_total || 0) > 1) return <ReceiveGroupRow key={u.group_id} item={u} client={client} admin={canDelete} money={money} onOpen={(sku,missing)=>{setSelected(sku);setSelectedMissing(missing||[])}} searchQuery={query} onChanged={()=>{setRefresh(n=>n+1);onCostChanged()}} />;
      const showAsSold = listTab === 'sold' || inventoryUnitSold(u);
      const soldMark = inventorySoldLabel(u);
      return <button type="button" className="inventory-row" key={u.sku} onClick={() => { setSelected(u.sku); setSelectedMissing(u.missing||[]); }}>
        <span className="inventory-photo"><UnitListThumb client={client} photoPath={u.photo_path} urls={urls} onUrl={(p, url) => mergeUrls({ [p]: url })} eager={idx < 16} placeholder="No photo" /></span>
        <span className="inventory-identity"><strong>{name(u)}</strong><small>SKU {u.sku}{u.title && u.title !== name(u) ? ` · ${u.title}` : ''}</small>{soldMark ? <small className="inv-sold-mark">{soldMark}</small> : null}</span>
        <span className="inventory-meta">{u.condition || 'No grade'}<small>{u.not_for_sale ? 'Not for sale' : showAsSold && u.sold_at ? `Sold ${stamp(u.sold_at)}` : label(u.state)}{(u.is_stocked || (u.qty_on_hand ?? 1) > 1) && <b className="stock-quantity-badge">×{showAsSold ? (u.sold_qty ?? 0) : u.qty_on_hand}</b>}</small>{listTab === 'unfinished' && !!u.missing?.length && <small className="inventory-missing">{missingText(u.missing)}</small>}</span>
        <span className="inventory-location">{u.locations ? [...locationOptions].sort((a, b) => b.code.length - a.code.length).reduce((text, location) => text.split(location.code).join(locationMenuLabel(location)), u.locations) : 'Unassigned'}</span>
        {hideMoney || (associateBrowseOnly && showAsSold)
          ? <span className="inventory-money" />
          : showAsSold
          ? <span className="inventory-money"><strong>{u.sold_price_cents == null ? '—' : money(u.sold_price_cents)}</strong><small className={u.acquisition_cost_cents == null ? 'inventory-missing' : undefined}>{u.acquisition_cost_cents == null ? 'Cost missing' : `Cost ${money(u.acquisition_cost_cents)}`}</small></span>
          : <span className="inventory-money">{listTab === 'not-ready' && !!u.missing?.length && <small className="inventory-missing">{inventoryMissingText(u.missing)}</small>}<strong>{u.ask_cents == null ? 'No price' : money(u.ask_cents)}</strong>{!associateBrowseOnly && <small className={u.acquisition_cost_cents == null ? 'inventory-missing' : undefined}>{u.acquisition_cost_cents == null ? 'Cost missing' : `Cost ${money(u.acquisition_cost_cents)}`}</small>}</span>}
      </button>; })}
    </section>
    {total > 24 && <div className="inventory-pagination"><button className="secondary" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - 24))}>Previous</button><span>{offset + 1}–{Math.min(offset + 24, total)} of {total}</span><button className="secondary" disabled={offset + 24 >= total || loading} onClick={() => setOffset(offset + 24)}>Next</button></div>}
    {selected && detail && <UnitEditDrawer
      client={client}
      storeId={storeId}
      sku={selected}
      missingFields={listTab === 'not-ready' ? (list?.items.find(u => u.sku === selected)?.missing || selectedMissing) : selectedMissing}
      unit={detail.unit}
      photos={detail.photos}
      urls={urls}
      accessToken={accessToken}
      canDelete={canDelete}
      onClose={() => {setSelected(null);setSelectedMissing([])}}
      onSaved={(unit) => {
        setDetail(d => d ? { ...d, unit } : d);
        setRefresh(n => n + 1);
        onCostChanged();
      }}
      onPhotosChanged={() => setDetailKey(k => k + 1)}
      onReadinessChanged={() => { setRefresh(n => n + 1); setDetailKey(k => k + 1); }}
      locationLabel={detail.unit.location_code ? String(detail.unit.location_code) : undefined}
      onDeleted={() => {
        setSelected(null);
        setDetail(null);
        setRefresh(n => n + 1);
        onCostChanged();
      }}
    />}
    {selected && !detail && <div className="inventory-backdrop"><section className="inventory-detail"><p>Loading…</p></section></div>}
    </>}
  </>;
}
