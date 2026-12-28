import { ReceiveGroupRow, type GroupedInventory } from './ReceiveGroupRow';
import { useEffect, useRef, useState } from 'react';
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
  inventoryFiltersActive,
  inventoryListRpcExtras,
  type InventoryListFilters,
} from './inventoryFilters';
import {
  INVENTORY_READINESS,
  inventoryBoardQuery,
  inventoryListFromTab,
  inventoryListingState,
  inventoryReadinessFromTab,
  inventoryReadinessLabel,
  inventoryTabFromBoard,
  isInventoryToolTab,
  type InventoryListId,
  type InventoryReadiness,
} from './inventoryBoard';
import type { InventoryTotalsData } from './totalsMath';

type Row = GroupedInventory & {
  sku: string; brand: string; model: string; title: string; condition: string | null;
  ask_cents: number | null; acquisition_cost_cents: number | null; state: string;
  qty_on_hand?: number; is_stocked?: boolean; sold_qty?: number;
  received_at: string; photo_path: string | null; photo_count: number;
  defective?: boolean; not_for_sale?: boolean; missing?: string[];
  sold_at?: string | null; sold_price_cents?: number | null;
  locations?: string; assigned?: number;
  package_weight_lb?: number | null;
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
  canDelete?: boolean;
  associateBrowseOnly?: boolean;
  paulUi?: boolean;
};

const TOOL_TABS: [InventoryTab, string][] = [['left-store', 'Replaced / given away'], ['merge-duplicates', 'Merge duplicates'], ['fix-titles', 'Fix titles'], ['receive', 'Receive'], ['lookup-test', 'Lookup test'], ['products', 'Products'], ['measure-mat', 'Measure mat']];
const MISSING_LABEL: Record<string, string> = { spec: 'weight & box', upc: 'UPC', specifics: 'item specifics', category_review: 'category review' };
const missingText = (m: string[]) => {
  const fields = m.filter(k => !reviewReasonLabel(k));
  const reviews = m.map(reviewReasonLabel).filter((x): x is string => Boolean(x));
  return [fields.length ? `Missing ${fields.map(k => MISSING_LABEL[k] || k).join(', ')}` : '', ...reviews].filter(Boolean).join(' · ');
};
const missingCostRank = (u: { acquisition_cost_cents: number | null; state: string }) =>
  u.acquisition_cost_cents == null ? (u.state === 'sold' ? 0 : 1) : 2;
const name = (u: Row) => displayProductTitle({ title: u.title, brand: u.brand, model: u.model, fallback: 'Untitled unit' });

function moneyOrMissing(cents: number | null | undefined, money: (n: number) => string) {
  return cents == null ? 'Missing' : money(cents);
}

export function InventoryPage({
  client, storeId, accessToken, money, stamp, tab, onTab, attentionSection, onAttentionSection, onCostChanged,
  canDelete = false,
  associateBrowseOnly = false,
  paulUi = false,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [location, setLocation] = useState('all');
  const [locationOptions, setLocationOptions] = useState<LocationChoice[]>([]);
  const [listFilters, setListFilters] = useState<InventoryListFilters>(DEFAULT_INVENTORY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedMissing, setSelectedMissing] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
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
  const [boardTotals, setBoardTotals] = useState<InventoryTotalsData | null>(null);
  const [soldCount, setSoldCount] = useState<number | null>(null);
  const [stockCount, setStockCount] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const staffTabs = associateBrowseOnly;
  const toolTab = isInventoryToolTab(tab) ? tab : null;
  const listId = inventoryListFromTab(tab);
  const readiness = listId === 'in-stock' ? inventoryReadinessFromTab(tab) : 'any';
  const queue = readiness === 'missing_cost' && !associateBrowseOnly && attentionSection !== 'all' ? attentionSection : null;
  const counts = useAttentionCounts(client, readiness === 'missing_cost' && !associateBrowseOnly, refresh);
  const board = inventoryBoardQuery(listId, readiness);
  const tabStatus = staffTabs && listId === 'in-stock' && readiness === 'any' ? 'in_stock' : board.status;
  const pStatus = inventoryListStatus(tabStatus, query);
  const pUnfinished = board.unfinished && !query.trim();
  const hideMoney = associateBrowseOnly && listId === 'sold';
  const effectiveLocation = board.locationUnassigned ? 'unassigned' : location;
  const filterOn = filterOpen || readiness !== 'any' || inventoryFiltersActive(listFilters);

  useEffect(() => {
    if (staffTabs && tab !== 'in-stock' && tab !== 'sold' && tab !== 'defective' && tab !== 'receive') onTab('in-stock');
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
    let active = true;
    void client.rpc('receive_inventory_list', {
      p_query: '', p_status: 'sold', p_unfinished: false, p_sort: 'sku', p_offset: 0, p_limit: 1, p_location: 'all',
    }).then(({ data }) => {
      const totals = (data as List | null)?.totals;
      if (active && totals) setSoldCount(totals.piece_count ?? totals.unit_count ?? null);
    });
    void client.rpc('receive_inventory_list', {
      p_query: '', p_status: 'in_stock', p_unfinished: false, p_sort: 'sku', p_offset: 0, p_limit: 1, p_location: 'all',
    }).then(({ data }) => {
      const totals = (data as List | null)?.totals;
      if (active && totals) setStockCount(totals.piece_count ?? totals.unit_count ?? null);
    });
    return () => { active = false; };
  }, [client, storeId, refresh]);

  useEffect(() => {
    if (toolTab || queue) return;
    let active = true;
    const timer = setTimeout(() => { setLoading(true); setError(''); void (async () => {
      try {
        const filterArgs = inventoryListRpcExtras(listFilters);
        const { data, error: e } = await client.rpc('receive_inventory_list', {
          p_query: query, p_status: pStatus, p_unfinished: pUnfinished,
          p_sort: board.locationUnassigned ? 'sku' : filterArgs.p_sort ?? (listId === 'sold' ? 'date' : 'sku'),
          ...(filterArgs.p_received ? { p_received: filterArgs.p_received, p_price: filterArgs.p_price } : {}),
          p_offset: offset, p_limit: 24, p_location: effectiveLocation,
        });
        if (e) throw e;
        const next = data as List;
        if (active) {
          if (board.locationUnassigned) next.items.sort((a, b) => missingCostRank(a) - missingCostRank(b) || Number(b.state === 'reserved') - Number(a.state === 'reserved') || Number(b.state === 'sold') - Number(a.state === 'sold') || Number(b.sku) - Number(a.sku));
          setList(next);
          setLoading(false);
        }
        const signed = await signListThumbs(client, next.items.map((x) => x.photo_path)).catch(() => ({}));
        if (active) mergeUrls(signed);
      } catch (e) { if (active) setError(errText(e)); }
      finally { if (active) setLoading(false); }
    })(); }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [client, toolTab, queue, query, pStatus, pUnfinished, offset, refresh, effectiveLocation, listFilters, listId, board.locationUnassigned]);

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
  const pickList = (next: InventoryListId) => {
    setOffset(0); setList(null); setSelected(null); setEditing(false);
    onTab(inventoryTabFromBoard(next, 'any'));
  };
  const pickReadiness = (next: InventoryReadiness) => {
    setOffset(0); setList(null);
    if (next === 'missing_cost') onAttentionSection('missing-cost');
    else onTab(inventoryTabFromBoard('in-stock', next));
  };
  const total = list?.totals.row_count ?? list?.totals.unit_count ?? 0;
  const selectedRow = list?.items.find((u) => u.sku === selected) || null;
  const lede = listId === 'sold'
    ? (associateBrowseOnly ? 'Sold units by SKU. Search also finds them from In stock.' : 'Sold units, sale price, cost, and margin.')
    : listId === 'defective'
      ? 'Not-for-sale units and anything graded Defective.'
      : query.trim()
        ? 'Search found a unit. Sold units stay marked sold.'
        : readiness !== 'any'
          ? `In stock, filtered to ${inventoryReadinessLabel(readiness).toLowerCase()}.`
          : 'Sellable units on hand. Sold units stay on Sold, and a sold SKU still shows in search.';

  const exportRows = () => {
    const rows = list?.items || [];
    const header = listId === 'sold'
      ? ['SKU', 'Title', 'Sold', 'Condition', 'Location', 'Sale', 'Cost']
      : ['SKU', 'Title', 'Condition', 'Location', 'Ask', 'Cost'];
    const body = rows.map((u) => listId === 'sold'
      ? [u.sku, name(u), u.sold_at || '', u.condition || '', u.locations || '', u.sold_price_cents ?? '', u.acquisition_cost_cents ?? '']
      : [u.sku, name(u), u.condition || '', u.locations || '', u.ask_cents ?? '', u.acquisition_cost_cents ?? '']);
    const csv = [header, ...body].map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `floor-inventory-${listId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const locationText = (u: Row) => (u.locations
    ? [...locationOptions].sort((a, b) => b.code.length - a.code.length).reduce((text, item) => text.split(item.code).join(locationMenuLabel(item)), u.locations)
    : 'Unassigned').replace(/\s*[×x]\s*\d+/g, '');

  const toolView = toolTab === 'merge-duplicates' ? <StockMergePage client={client} money={money} />
    : toolTab === 'fix-titles' ? <FixTitlesPage client={client} onChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} />
    : toolTab === 'left-store' ? <DispositionsPanel client={client} money={money} stamp={stamp} kind={null} title="Replaced and given away" hint="Undo puts a unit back in stock and reverses its cost and commission effects." refreshKey={refresh} onChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} />
    : toolTab === 'missing-category' ? <CategoryPanel client={client} storeId={storeId} />
    : toolTab === 'lookup-test' ? <LookupTestPage accessToken={accessToken} />
    : toolTab === 'products' ? <FloorProductsPage client={client} />
    : toolTab === 'measure-mat' ? <MarkerMatPage />
    : toolTab === 'receive' ? <GatedReceivePanel client={client} storeId={storeId} accessToken={accessToken} staffMode={staffTabs} onSaved={() => setRefresh(n => n + 1)} paulUi={paulUi} />
    : null;

  const inStockCount = stockCount;
  const defectiveCount = boardTotals?.defective;
  const lists: [InventoryListId, string, number | null | undefined][] = staffTabs
    ? [['in-stock', 'In stock', inStockCount], ['sold', 'Sold', soldCount], ['defective', 'Defective', defectiveCount]]
    : [['in-stock', 'In stock', inStockCount], ['sold', 'Sold', soldCount], ['defective', 'Defective', defectiveCount]];

  return <div className="inv-board">
    <header className="inv-board-head">
      <div>
        <div className="eyebrow">FLOOR INVENTORY</div>
        <h1>Inventory</h1>
        <p>{toolTab ? TOOL_TABS.find(([id]) => id === toolTab)?.[1] : lede}</p>
      </div>
      <div className="inv-board-actions">
        {!staffTabs && <button type="button" className="btn" onClick={() => setToolsOpen((open) => !open)}>Tools</button>}
        {!staffTabs && <button type="button" className="btn" onClick={exportRows}>Export</button>}
        <button type="button" className="btn primary" onClick={() => searchRef.current?.focus()}>Scan</button>
        {toolsOpen && <div className="inv-tools-menu">
          {TOOL_TABS.map(([id, text]) => <button type="button" key={id} onClick={() => { setToolsOpen(false); onTab(id); }}>{text}</button>)}
          <button type="button" onClick={() => { setToolsOpen(false); onTab('in-stock'); }}>Back to inventory</button>
        </div>}
      </div>
    </header>
    {!staffTabs && !toolTab && <>
      <ListingIssuesPanel variant="bar" client={client} onOpen={sku => { setSelected(sku); setSelectedMissing([]); setEditing(false); }} />
      <ReceiveIssueLinks client={client} onOpen={sku => { setSelected(sku); setSelectedMissing([]); setEditing(false); }} />
    </>}
    {!toolTab && <InventoryTotals client={client} variant="desktop" totalOnly={staffTabs} refreshKey={refresh} onTotals={setBoardTotals} onSelect={() => undefined} />}
    {toolView}
    {!toolTab && <>
      {readiness === 'missing_cost' && !associateBrowseOnly && (
        <div className="inventory-tabs report-tabs online-channel-tabs">
          <button type="button" className={!queue ? 'active' : ''} onClick={() => { setOffset(0); setList(null); onAttentionSection('all'); }}>All unfinished</button>
          {ATTENTION_SECTIONS.map(([id, text]) => <button type="button" key={id} className={queue === id ? 'active' : ''} onClick={() => onAttentionSection(id)}>{text}{counts[id] !== undefined && <small>{counts[id]}</small>}</button>)}
        </div>
      )}
      {queue ? <NeedsAttentionPanel client={client} storeId={storeId} money={money} stamp={stamp} section={queue} onCostChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} /> : <div className={`inv-workspace${selected ? ' has-sheet' : ''}`}>
        <section className="inv-panel">
          <div className="inv-toolbar">
            <div className="inv-toolbar-row">
              <div className="inv-seg" role="tablist">
                {lists.map(([id, text, count]) => (
                  <button type="button" key={id} role="tab" className={listId === id ? 'on' : ''} aria-selected={listId === id} onClick={() => pickList(id)}>
                    {text}{count != null ? ` · ${count.toLocaleString('en-US')}` : ''}
                  </button>
                ))}
              </div>
              <button type="button" className="inv-btn" style={{ marginLeft: 'auto' }} onClick={() => setFilterOpen((open) => !open)}>
                Filter{filterOn && (readiness !== 'any' || inventoryFiltersActive(listFilters)) ? ' · On' : ''}
              </button>
            </div>
            <div className="inv-toolbar-row">
              <input ref={searchRef} className="inv-search" type="search" placeholder="Search SKU, title, or UPC" value={query} onChange={e => change(() => setQuery(e.target.value))} />
              <select className="inv-select" value={location} onChange={e => change(() => setLocation(e.target.value))} aria-label="Location">
                <option value="all">All locations</option>
                <option value="unassigned">Unassigned stock</option>
                {locationOptions.map((item) => <option key={item.code} value={item.code}>{locationMenuLabel(item)}</option>)}
              </select>
              <select className="inv-select" value={listFilters.sort} onChange={e => change(() => setListFilters(prev => ({ ...prev, sort: e.target.value as InventoryListFilters['sort'] })))} aria-label="Sort">
                <option value="sku">SKU newest</option>
                {!hideMoney && <option value="price">Price low to high</option>}
                <option value="received">{listId === 'sold' ? 'Sold newest' : 'Recently received'}</option>
              </select>
            </div>
          </div>
          {filterOpen && <div className="inv-filterpanel">
            <div>
              <h3>READINESS</h3>
              <div className="inv-chips">
                {INVENTORY_READINESS.map(([id, text]) => (
                  <button type="button" key={id} className={`inv-chip${readiness === id ? ' on' : ''}`} onClick={() => pickReadiness(readiness === id ? 'any' : id)}>
                    {text}{id === 'in_store' ? ` · ${noLocationCount}` : ''}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <h3>RECEIVED</h3>
              <div className="inv-chips">
                {INVENTORY_RECEIVED_FILTERS.filter(([id]) => id !== 'older90').map(([id, text]) => (
                  <button type="button" key={id} className={`inv-chip${listFilters.received === id ? ' on' : ''}`} onClick={() => change(() => setListFilters(prev => ({ ...prev, received: id })))}>{text.replace('Last ', '').replace('Any time', 'Any time')}</button>
                ))}
              </div>
            </div>
            <div>
              <h3>PRICE</h3>
              <div className="inv-chips">
                {INVENTORY_PRICE_FILTERS.filter(([id]) => id !== '50to100' && id !== 'over100').map(([id, text]) => (
                  <button type="button" key={id} className={`inv-chip${listFilters.price === id || (id === 'any' && listFilters.price === 'any') ? ' on' : ''}`} onClick={() => change(() => setListFilters(prev => ({ ...prev, price: id })))}>{id === 'any' ? 'Any' : text}</button>
                ))}
                <button type="button" className={`inv-chip${listFilters.price === 'over100' || listFilters.price === '50to100' ? ' on' : ''}`} onClick={() => change(() => setListFilters(prev => ({ ...prev, price: 'over100' })))}>$50+</button>
              </div>
            </div>
            {!associateBrowseOnly && <div>
              <h3>COST</h3>
              <div className="inv-chips">
                <button type="button" className={`inv-chip${readiness === 'missing_cost' ? ' on' : ''}`} onClick={() => pickReadiness(readiness === 'missing_cost' ? 'any' : 'missing_cost')}>Missing cost{list?.totals.missing_cost != null ? ` · ${list.totals.missing_cost}` : ''}</button>
                <button type="button" className={`inv-chip${readiness !== 'missing_cost' ? ' on' : ''}`} onClick={() => pickReadiness('any')}>Any cost</button>
              </div>
            </div>}
          </div>}
          {(readiness !== 'any' || inventoryFiltersActive(listFilters)) && <div className="inv-activefilters">
            <span>Showing</span>
            {readiness !== 'any' && <span className="inv-chip on">{inventoryReadinessLabel(readiness)}</span>}
            <button type="button" className="inv-chip" onClick={() => { setListFilters(DEFAULT_INVENTORY_FILTERS); pickReadiness('any'); }}>Clear</button>
          </div>}
          {error && <div className="alert" role="alert">{error}</div>}
          {loading && <p className="hint" style={{ padding: '10px 12px' }}>Loading inventory…</p>}
          {!loading && list?.items.length === 0 && <div className="empty" style={{ padding: 16 }}>{query.trim() ? 'No units match that search.' : 'No units match this filter.'}</div>}
          <div className="inv-tablewrap">
            <table className={`inv-table inv-table-${listId}`}>
              <thead>
                {listId === 'sold' ? <tr><th></th><th>Item</th><th>Sold</th><th>Condition</th><th>Location</th>{!hideMoney && <><th className="num">Sale</th><th className="num">Cost</th><th className="num">Margin</th></>}</tr>
                  : listId === 'defective' ? <tr><th></th><th>Item</th><th>Grade</th><th>Hold</th><th>Location</th><th className="num">Ask</th>{!associateBrowseOnly && <th className="num">Cost</th>}</tr>
                  : readiness === 'not_ready' ? <tr><th></th><th>Item</th><th>Condition</th><th>Location</th><th>Blocker</th><th className="num">Ask</th></tr>
                  : <tr><th></th><th>Item</th><th>Condition</th><th>Location</th><th>Listing</th><th className="num">Ask</th>{!associateBrowseOnly && <th className="num">Cost</th>}</tr>}
              </thead>
              <tbody>
                {list?.items.map((u) => {
                  const showAsSold = listId === 'sold' || inventoryUnitSold(u);
                  const soldMark = inventorySoldLabel(u);
                  const listing = inventoryListingState(u);
                  const sale = u.sold_price_cents;
                  const cost = u.acquisition_cost_cents;
                  const margin = sale != null && cost != null ? sale - cost : null;
                  return <tr key={u.sku} className={selected === u.sku ? 'sel' : ''} onClick={() => { setSelected(u.sku); setSelectedMissing(u.missing || []); setEditing(false); }}>
                    <td><span className={`inv-check${selected === u.sku ? ' on' : ''}`} /></td>
                    <td className="itemcell">
                      {u.group_id && (u.group_total || 0) > 1 ? <ReceiveGroupRow item={u} client={client} admin={canDelete} money={money} onOpen={(sku, missing) => { setSelected(sku); setSelectedMissing(missing || []); }} searchQuery={query} onChanged={() => { setRefresh(n => n + 1); onCostChanged(); }} /> : <div className="inv-item">
                        <span className="inventory-photo"><UnitListThumb client={client} photoPath={u.photo_path} urls={urls} onUrl={(p, url) => mergeUrls({ [p]: url })} eager placeholder="No photo" /></span>
                        <div>
                          <b>{name(u)}</b>
                          <small>SKU {u.sku}{soldMark ? <> · <span className="inv-sold-mark">{soldMark}</span></> : ` · ×${showAsSold ? (u.sold_qty ?? 0) : (u.qty_on_hand ?? 1)}`}</small>
                        </div>
                      </div>}
                    </td>
                    {listId === 'sold' ? <>
                      <td>{u.sold_at ? stamp(u.sold_at) : '—'}</td>
                      <td>{u.condition || 'No grade'}</td>
                      <td>{locationText(u)}</td>
                      {!hideMoney && <>
                        <td className="num">{sale == null ? '—' : money(sale)}</td>
                        <td className={`num${cost == null ? ' inv-miss' : ''}`}>{moneyOrMissing(cost, money)}</td>
                        <td className="num">{margin == null ? '—' : money(margin)}</td>
                      </>}
                    </> : listId === 'defective' ? <>
                      <td>{u.condition || 'No grade'}</td>
                      <td><span className="inv-pill bad">{u.not_for_sale ? 'Not for sale' : 'Defective'}</span></td>
                      <td>{locationText(u)}</td>
                      <td className="num">{u.ask_cents == null ? 'No price' : money(u.ask_cents)}</td>
                      {!associateBrowseOnly && <td className={`num${cost == null ? ' inv-miss' : ''}`}>{moneyOrMissing(cost, money)}</td>}
                    </> : readiness === 'not_ready' ? <>
                      <td>{u.condition || 'No grade'}</td>
                      <td>{locationText(u)}</td>
                      <td><span className="inv-pill warn">{u.missing?.length ? inventoryMissingText(u.missing) : 'Not ready'}</span></td>
                      <td className="num">{u.ask_cents == null ? 'No price' : money(u.ask_cents)}</td>
                    </> : <>
                      <td>{u.condition || 'No grade'}</td>
                      <td>{locationText(u)}</td>
                      <td>{showAsSold ? <span className="inv-pill bad">Sold</span> : <span className={`inv-pill${listing === 'Not ready' ? ' warn' : ' live'}`}>{listing === 'Ready' ? 'Listed' : listing}</span>}</td>
                      <td className="num">{showAsSold ? (sale == null || hideMoney ? '—' : money(sale)) : (u.ask_cents == null ? 'No price' : money(u.ask_cents))}</td>
                      {!associateBrowseOnly && <td className={`num${cost == null ? ' inv-miss' : ''}`}>{moneyOrMissing(cost, money)}</td>}
                    </>}
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          {total > 0 && <div className="inv-foot">
            <span>{offset + 1}–{Math.min(offset + 24, total)} of {total}</span>
            <div className="pager" style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="inv-btn" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - 24))}>Previous</button>
              <button type="button" className="inv-btn" disabled={offset + 24 >= total || loading} onClick={() => setOffset(offset + 24)}>Next</button>
            </div>
          </div>}
        </section>
        {selected && <aside className="inv-sheet">
          {!detail ? <p>Loading…</p> : <>
            <div className="inv-sheet-top">
              <b>SKU {selected}</b>
              <span className={inventoryUnitSold({ state: String(detail.unit.state || ''), qty_on_hand: Number(detail.unit.qty_on_hand), sold_qty: Number(detail.unit.sold_qty), is_stocked: Boolean(detail.unit.is_stocked) }) ? 'inv-sold-mark' : 'inv-sub'}>
                {inventorySoldLabel({ state: String(detail.unit.state || ''), qty_on_hand: Number(detail.unit.qty_on_hand), sold_qty: Number(detail.unit.sold_qty), is_stocked: Boolean(detail.unit.is_stocked) }) || `In stock · ${Number(detail.unit.qty_on_hand ?? 1)} unit`}
              </span>
            </div>
            <div className="gallery">
              {detail.photos[0] ? <img src={urls[detail.photos[0].path] || ''} alt="" /> : <div className="inventory-photo">No photo</div>}
            </div>
            <h2>{displayProductTitle({ title: String(detail.unit.title || ''), brand: String(detail.unit.brand || ''), model: String(detail.unit.model || ''), fallback: 'Untitled unit' })}</h2>
            <div className="inv-sub">{[detail.unit.brand, detail.unit.model, detail.unit.upc ? `UPC ${detail.unit.upc}` : ''].filter(Boolean).join(' · ')}</div>
            {!hideMoney && <div className="inv-moneyrow">
              <div className="inv-moneybox"><span>{listId === 'sold' || inventoryUnitSold(selectedRow || { state: String(detail.unit.state || '') }) ? 'Sale' : 'Ask'}</span><b>{listId === 'sold' || selectedRow && inventoryUnitSold(selectedRow) ? (detail.sales[0] ? money(detail.sales[0].price_cents) : selectedRow?.sold_price_cents != null ? money(selectedRow.sold_price_cents) : '—') : (detail.unit.ask_cents == null ? 'No price' : money(Number(detail.unit.ask_cents)))}</b></div>
              {!associateBrowseOnly && <div className="inv-moneybox"><span>Cost</span><b className={detail.unit.acquisition_cost_cents == null ? 'inv-miss' : undefined}>{detail.unit.acquisition_cost_cents == null ? 'Missing' : money(Number(detail.unit.acquisition_cost_cents))}</b></div>}
            </div>}
            <div className="inv-kv">
              <span>Condition</span><b>{String(detail.unit.condition || selectedRow?.condition || 'No grade')}</b>
              <span>Location</span><b>{selectedRow ? locationText(selectedRow) : String(detail.unit.location_code || 'Unassigned')}</b>
              <span>Listing</span><b>{detail.listings.find((row) => row.status === 'listed' || row.status === 'live') ? `Live on ${detail.listings.find((row) => row.status === 'listed' || row.status === 'live')?.channel}` : 'Not listed'}</b>
              <span>{listId === 'sold' ? 'Sold' : 'Received'}</span><b>{listId === 'sold' && (detail.sales[0]?.sold_at || selectedRow?.sold_at) ? stamp(String(detail.sales[0]?.sold_at || selectedRow?.sold_at)) : selectedRow?.received_at ? stamp(selectedRow.received_at) : '—'}</b>
            </div>
            <div className="inv-sheet-actions">
              <button type="button" className="inv-btn" onClick={() => setEditing(true)}>{listId === 'sold' ? 'View unit' : 'Edit unit'}</button>
              {!associateBrowseOnly && <button type="button" className="inv-btn primary" onClick={() => setEditing(true)}>{detail.unit.acquisition_cost_cents == null ? 'Add cost' : 'Open unit'}</button>}
            </div>
          </>}
        </aside>}
      </div>}
    </>}
    {editing && selected && detail && <UnitEditDrawer
      client={client}
      storeId={storeId}
      sku={selected}
      missingFields={readiness === 'not_ready' ? (list?.items.find(u => u.sku === selected)?.missing || selectedMissing) : selectedMissing}
      unit={detail.unit}
      photos={detail.photos}
      urls={urls}
      accessToken={accessToken}
      canDelete={canDelete}
      onClose={() => setEditing(false)}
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
        setEditing(false);
        setRefresh(n => n + 1);
        onCostChanged();
      }}
    />}
  </div>;
}
