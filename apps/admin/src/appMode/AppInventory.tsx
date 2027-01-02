import { ReceiveGroupRow, type GroupedInventory } from '../ReceiveGroupRow';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { displayProductTitle } from '@floor/store';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AttentionSection } from '../navigation';
import { ATTENTION_SECTIONS, NeedsAttentionPanel, useAttentionCounts } from '../NeedsAttentionPanel';
import { reviewReasonLabel } from '../inventoryReview';
import { shortError } from './shortError';
import { InventoryTotals } from '../InventoryTotals';
import { inventoryMissingText } from '../inventoryMissing';
import { skuSortKey } from '../skuSort';
import { INVENTORY_BUCKET_LABELS, inventoryBucketStatus, type InventoryBucket, type InventoryTotalsData } from '../totalsMath';
import { MissingCostList } from './MissingCostList';
import { hydratePhotoUrlCache, listThumbStoragePath, persistPhotoUrlCache, signListThumbs } from '../unitPhotos';
import { UnitListThumb } from '../UnitListThumb';
import { locationMenuLabel, sortLocationChoices, type LocationChoice } from '../locationPlace';
import { inventoryListStatus } from '../inventoryListStatus';
import { inventorySoldLabel, inventoryUnitSold } from '../inventorySoldMark';
import {
  DEFAULT_INVENTORY_FILTERS,
  INVENTORY_PRICE_FILTERS,
  INVENTORY_RECEIVED_FILTERS,
  inventoryFiltersActive,
  inventoryListRpcExtras,
  type InventoryListFilters,
} from '../inventoryFilters';
import {
  INVENTORY_READINESS,
  inventoryBoardQuery,
  inventoryListingState,
  inventoryReadinessLabel,
  type InventoryListId,
  type InventoryReadiness,
} from '../inventoryBoard';

function soldDayLabel(iso: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' }).format(new Date(iso));
}

/** Phone lists match desktop: In stock, Sold, Defective. Readiness lives in Filter. */
type Filter = InventoryListId | 'unfinished' | 'needs_check' | 'no_location' | 'missing_cost' | 'ebay_fix' | 'dns' | 'never_list' | 'listed' | 'not_ready' | InventoryBucket;

type EbayFix = { count: number; items: { sku: string; title: string; issue: string }[] };

type Row = GroupedInventory & {
  sku: string;
  brand: string;
  model: string;
  title: string;
  condition: string | null;
  ask_cents: number | null;
  state: string;
  qty_on_hand?: number; is_stocked?: boolean; sold_qty?: number;
  photo_path: string | null;
  photo_count: number;
  package_weight_lb?: number | null;
  not_for_sale?: boolean;
  defective?: boolean;
  missing?: string[];
  sold_at?: string | null;
  sold_price_cents?: number | null;
  acquisition_cost_cents?: number | null;
};

type List = { items: Row[]; totals: { unit_count: number; row_count?: number; piece_count?: number } };

type Props = {
  client: SupabaseClient;
  storeId: string;
  /** Admin / owner / manager. Clerks get no fix queues, and the server sends them no sold prices. */
  fullAccess: boolean;
  staffMode?: boolean;
  money: (n: number) => string;
  stamp: (s: string) => string;
  onOpen: (sku: string, missingFields?: string[]) => void;
  refreshKey?: number;
  onPullReady?: () => void;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** Deep-link from Paul Home (e.g. missing-cost). */
  attentionSection?: string | null;
  /** Paul: fewer filters, pill segments. */
  paulUi?: boolean;
  storePhone?: boolean;
};

const CACHE_PREFIX = 'floor_inv_cache_v7_';
const PAGE = 40;

function cacheKey(scope: string, filter: Filter, query: string, offset: number, listFilters: InventoryListFilters, readiness: InventoryReadiness = 'any') {
  return `${CACHE_PREFIX}${scope}:${filter}:${readiness}:${query.trim().toLowerCase()}:${offset}:${listFilters.received}:${listFilters.price}:${listFilters.sort}`;
}

function readCache(scope: string, filter: Filter, query: string, offset: number, listFilters: InventoryListFilters, readiness: InventoryReadiness = 'any'): List | null {
  try {
    const raw = sessionStorage.getItem(cacheKey(scope, filter, query, offset, listFilters, readiness));
    if (!raw) return null;
    return JSON.parse(raw) as List;
  } catch {
    return null;
  }
}

function writeCache(scope: string, filter: Filter, query: string, offset: number, listFilters: InventoryListFilters, list: List, readiness: InventoryReadiness = 'any') {
  try {
    sessionStorage.setItem(cacheKey(scope, filter, query, offset, listFilters, readiness), JSON.stringify(list));
  } catch { /* quota */ }
}

function name(u: Row) {
  return displayProductTitle({ title: u.title, brand: u.brand, model: u.model });
}

const MISSING_LABEL: Record<string, string> = {
  photo: 'No photos', price: 'No price', brand: 'No brand', condition: 'No condition', category: 'No category',
  upc: 'No UPC', spec: 'Package size for shipping', model: 'No model', specifics: 'eBay item specifics', description: 'No description',
};

const missingCostRank = (u: Row) => u.acquisition_cost_cents == null ? (u.state === 'sold' ? 0 : 1) : 2;

function needs(u: Row): string | null {
  // Not-for-sale units only ever need a brand.
  if (u.not_for_sale) return u.brand?.trim() ? null : 'No brand';
  if (u.missing) {
    const review = u.missing.find((k) => reviewReasonLabel(k));
    if (review) return reviewReasonLabel(review);
    const first = u.missing.find((k) => MISSING_LABEL[k] || reviewReasonLabel(k));
    if (first) return MISSING_LABEL[first] || reviewReasonLabel(first);
  }
  if (u.state === 'sold' || u.defective) return null;
  if (!u.photo_count) return 'No photos';
  if (u.ask_cents == null) return 'No price';
  if (u.package_weight_lb == null || Number(u.package_weight_lb) <= 0) return 'Needs weight';
  return null;
}

export function AppInventory({ client, storeId, fullAccess, staffMode = !!0, money, stamp, onOpen, scrollRef, refreshKey = 0, onPullReady, attentionSection = null , paulUi = !!0, storePhone = false }: Props) {
  const cacheScope = `${storeId}:${staffMode ? 'staff' : 'admin'}`;
  const openMissing = attentionSection === 'missing-cost';
  const [filter, setFilter] = useState<Filter>(() => (openMissing ? 'in-stock' : 'in-stock'));
  const [readiness, setReadiness] = useState<InventoryReadiness>(() => (openMissing ? 'missing_cost' : 'any'));
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [listFilters, setListFilters] = useState<InventoryListFilters>(DEFAULT_INVENTORY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const [list, setList] = useState<List | null>(() => readCache(cacheScope, 'in-stock', '', 0, DEFAULT_INVENTORY_FILTERS, openMissing ? 'missing_cost' : 'any'));
  const [urls, setUrls] = useState<Record<string, string>>(() => {
    hydratePhotoUrlCache(cacheScope);
    return {};
  });
  const [loading, setLoading] = useState(!!0);
  const [error, setError] = useState('');
  const [queue, setQueue] = useState<Exclude<AttentionSection, 'all'> | null>(() => (openMissing ? 'missing-cost' : null));
  const [queueRefresh, setQueueRefresh] = useState(0);
  useEffect(() => {
    if (attentionSection === 'missing-cost') {
      setFilter('in-stock');
      setReadiness('missing_cost');
      setQueue('missing-cost');
      setOffset(0);
    }
  }, [attentionSection]);

  const [noLocationCount, setNoLocationCount] = useState(0);
  const [cardTotals, setCardTotals] = useState<InventoryTotalsData | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tabRowRef = useRef<HTMLDivElement>(null);
  const [missingCostCount, setMissingCostCount] = useState<number | null>(null);
  const [ebayFix, setEbayFix] = useState<EbayFix | null>(null);
  const [noLocSelecting, setNoLocSelecting] = useState(false);
  const [noLocSelected, setNoLocSelected] = useState<Set<string>>(() => new Set());
  const [noLocBins, setNoLocBins] = useState<LocationChoice[]>([]);
  const [noLocBin, setNoLocBin] = useState('');
  const [noLocBulkBusy, setNoLocBulkBusy] = useState(false);
  const counts = useAttentionCounts(client, fullAccess && filter === 'unfinished', queueRefresh);
  const urlsRef = useRef(urls);
  urlsRef.current = urls;
  const pullReadyRef = useRef(onPullReady);
  pullReadyRef.current = onPullReady;
  const settlePull = useRef(false);
  useEffect(() => {
    if (refreshKey) settlePull.current = true;
  }, [refreshKey]);
  useEffect(() => {
    let active = true;
    void client.rpc('portal_unassigned_inventory_count').then(({ data }) => {
      if (active && typeof data === 'number') setNoLocationCount(data);
    });
    if (fullAccess) {
      void client.rpc('portal_units_missing_cost', { p_limit: 1, p_offset: 0 }).then(({ data, error }) => {
        if (!active || error) return;
        const total = (data as { total?: number } | null)?.total;
        if (typeof total === 'number') setMissingCostCount(total);
      });
    }
    return () => { active = false; };
  }, [client, storeId, refreshKey, fullAccess]);

  useEffect(() => {
    if (filter !== 'no_location') {
      setNoLocSelecting(false);
      setNoLocSelected(new Set());
    }
  }, [filter]);

  useEffect(() => {
    let active = true;
    void client.rpc('portal_bay_list').then(({ data, error: e }) => {
      if (!active || e) return;
      setNoLocBins(sortLocationChoices((data?.locations || []) as LocationChoice[]));
    });
    return () => { active = false; };
  }, [client]);

  async function bulkAssignNoLocation() {
    const skus = [...noLocSelected];
    const bin = noLocBin.trim();
    if (!skus.length || !bin) return;
    setNoLocBulkBusy(true);
    setError('');
    try {
      const { data, error: e } = await client.rpc('portal_bulk_assign_unassigned', { p_skus: skus, p_to: bin });
      if (e) throw e;
      const summary = data as { assigned?: number; skipped?: number; failed?: unknown[] };
      setNoLocSelected(new Set());
      setNoLocSelecting(false);
      setList(null);
      setOffset(0);
      void client.rpc('portal_unassigned_inventory_count').then(({ data: count }) => {
        if (typeof count === 'number') setNoLocationCount(count);
      });
      if ((summary.failed as unknown[])?.length) {
        setError(`Assigned ${summary.assigned ?? 0}; ${(summary.failed as unknown[]).length} failed.`);
      }
    } catch (err) {
      setError(shortError(String((err as Error).message || err)));
    } finally {
      setNoLocBulkBusy(false);
    }
  }

  function mergeUrls(extra: Record<string, string>) {
    if (!Object.keys(extra).length) return;
    setUrls((prev) => {
      const next = { ...prev, ...extra };
      persistPhotoUrlCache(cacheScope, next);
      return next;
    });
  }

  async function signItemPhotos(items: Row[], apply: (urls: Record<string, string>) => void) {
    const need = items.map((x) => x.photo_path).filter((path): path is string => {
      if (!path) return false;
      const thumb = listThumbStoragePath(path);
      return !urlsRef.current[path] && !(thumb && urlsRef.current[thumb]);
    });
    if (!need.length) return;
    apply(await signListThumbs(client, need).catch(() => ({})));
  }

  useEffect(() => {
    let alive = true;
    const apply = (extra: Record<string, string>) => {
      if (alive) mergeUrls(extra);
    };
    if (filter === 'missing_cost' || filter === 'ebay_fix') {
      setLoading(false);
      return;
    }
    const cached = readCache(cacheScope, filter, query, offset, listFilters, readiness);
    if (cached) {
      setList(cached);
      // Warm cache: start signing immediately — don't wait on the revalidate RPC.
      void signItemPhotos(cached.items, apply);
    }

    const t = setTimeout(() => {
      // Only show the full-page spinner when we have nothing to paint.
      if (!cached) setLoading(true);
      setError('');
      void (async () => {
        try {
          const listId: InventoryListId = filter === 'sold' ? 'sold' : filter === 'defective' ? 'defective' : 'in-stock';
          const board = inventoryBoardQuery(listId, filter === 'in-stock' || filter === 'sold' || filter === 'defective' ? readiness : 'any');
          const tabStatus = filter === 'unfinished' ? 'all' : filter === 'no_location' ? 'in_stock' : filter === 'never_list' ? 'inventory_never_list' : filter === 'listed' || filter === 'not_ready' || filter in INVENTORY_BUCKET_LABELS ? inventoryBucketStatus((filter === 'listed' ? 'listed' : filter === 'not_ready' ? 'not_ready' : filter) as InventoryBucket) : (filter === 'in-stock' || filter === 'sold' || filter === 'defective' ? board.status : filter === 'needs_check' || filter === 'dns' ? filter : 'in_stock');
          // Typed search looks across every state so sold SKUs still resolve without switching tabs.
          const status = inventoryListStatus(tabStatus, query);
          const unfinished = filter === 'unfinished' || (filter === 'in-stock' && readiness === 'missing_cost');
          const filterArgs = inventoryListRpcExtras(listFilters);
          const { data, error: e } = await client.rpc('receive_inventory_list', {
            p_query: query, p_status: status, p_unfinished: query.trim() ? false : unfinished,
            p_sort: filterArgs.p_sort ?? (staffMode && filter === 'sold' ? 'date' : 'sku'),
            ...(filterArgs.p_received ? { p_received: filterArgs.p_received, p_price: filterArgs.p_price } : {}),
            p_offset:offset,p_limit:PAGE,p_location:(filter==='no_location' || (filter === 'in-stock' && readiness === 'in_store')) && !query.trim()?'unassigned':'all',
          });
          if (e) throw e;
          const next = data as List;
          if (!alive) return;
          if (filter === 'no_location') next.items.sort((a, b) => missingCostRank(a) - missingCostRank(b) || Number(b.state === 'reserved') - Number(a.state === 'reserved') || Number(b.state === 'sold') - Number(a.state === 'sold') || skuSortKey(b.sku) - skuSortKey(a.sku));
          setList(next);
          writeCache(cacheScope, filter, query, offset, listFilters, next, readiness);
          setLoading(false);
          await signItemPhotos(next.items, apply);
        } catch (err) {
          if (!alive) return;
          setError(shortError(err));
          if (!cached) setList({ items: [], totals: { unit_count: 0 } });
          setLoading(false);
        } finally {
          if (alive && settlePull.current) {
            settlePull.current = false;
            pullReadyRef.current?.();
          }
        }
      })();
    }, query.trim() ? 180 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [client, filter, readiness, query, offset, staffMode, cacheScope, refreshKey, queueRefresh, listFilters]);

  useEffect(() => {
    let alive = true;
    void client.rpc('portal_ebay_needs_fix').then(({ data, error: e }) => {
      if (!alive) return;
      if (e) setError(e.message);
      else setEbayFix((data || { count: 0, items: [] }) as EbayFix);
    });
    return () => { alive = false; };
  }, [client, refreshKey]);

  const total = list?.totals.unit_count ?? 0;
  // Physical pieces (a row of 12 bottles counts 12); falls back to rows until the DB returns piece_count.
  const pageRows = list?.totals.row_count ?? total;
  const pieces = list?.totals.piece_count ?? total;
  const rowsNote = pieces !== total ? ` (${total} ${total === 1 ? 'item' : 'items'})` : '';
  const footer = useMemo(() => {
    if (filter in INVENTORY_BUCKET_LABELS) return `${pieces} units · ${INVENTORY_BUCKET_LABELS[filter as InventoryBucket]}${rowsNote}`;
    if (filter === 'unfinished') return `${pieces} units unfinished${rowsNote}`;
    if (filter === 'needs_check') return `${pieces} units need to be checked${rowsNote}`;
    if (filter === 'no_location') return `${pieces} in-stock units need a location${rowsNote}`;
    if (filter === 'missing_cost') return `${missingCostCount ?? 0} units missing a cost`;
    if (filter === 'ebay_fix') return `${ebayFix?.count ?? 0} need eBay fixes`;
    if (filter === 'sold') return `${pieces} units sold${rowsNote}`;
    if (filter === 'in-stock' && query.trim()) return `${pieces} ${pieces === 1 ? 'match' : 'matches'}${rowsNote}`;
    if (filter === 'dns') return `${pieces} units DNS / Do not ship${rowsNote}`;
    if (filter === 'defective') return `${pieces} units defective / not for sale${rowsNote}`;
    if (filter === 'in-stock' && readiness !== 'any') return `${pieces} units · ${inventoryReadinessLabel(readiness)}${rowsNote}`;
    return `${pieces} units in stock${rowsNote}`;
  }, [filter, total, pieces, rowsNote, missingCostCount, ebayFix?.count, query]);

  function setFilterTab(next: Filter) {
    setFilter(next);
    if (next === 'in-stock' || next === 'sold' || next === 'defective') setReadiness('any');
    setQueue(null);
    setOffset(0);
    const hit = readCache(cacheScope, next, query, 0, listFilters, next === 'in-stock' || next === 'sold' || next === 'defective' ? 'any' : readiness);
    setList(hit);
  }

  if (queue) {
    return (
      <div className="app-stack">
        <div className="app-nav">
          <button type="button" onClick={() => { setQueue(null); setQueueRefresh((n) => n + 1); }}>‹ Unfinished</button>
          <div className="app-nav-title">{ATTENTION_SECTIONS.find(([id]) => id === queue)?.[1]}</div>
          <button type="button" style={{ visibility: 'hidden' }}>·</button>
        </div>
        <div className="app-embed-soft">
          <NeedsAttentionPanel client={client} storeId={storeId} money={money} stamp={stamp} section={queue} onCostChanged={() => undefined} />
        </div>
      </div>
    );
  }


  const phoneLists: [InventoryListId, string][] = [['in-stock', 'In stock'], ['sold', 'Sold'], ['defective', 'Defective']];
  const showMissingCost = fullAccess && filter === 'in-stock' && readiness === 'missing_cost';
  void paulUi;
  void tabRowRef;
  void ATTENTION_SECTIONS;
  void NeedsAttentionPanel;
  void counts;
  void inventoryMissingText;
  void needs;
  void Fragment;

  return (
    <div className="inv-phone" ref={scrollRef as React.RefObject<HTMLDivElement>}>
      <div className="inv-phone-head">
        <div>
          {storePhone ? null : <p className="eyebrow">FLOOR INVENTORY</p>}
          <h1>Inventory</h1>
          {storePhone ? (
            <p className="inv-retail-sub">
              {filter === 'sold' ? 'Sold units' : filter === 'defective' ? 'Defective units' : 'In stock on the floor'}
            </p>
          ) : null}
        </div>
        <button type="button" className="inv-btn primary" onClick={() => searchRef.current?.focus()}>Scan</button>
      </div>
      <div className="inv-seg" role="tablist">
        {phoneLists.map(([id, label]) => (
          <button key={id} type="button" role="tab" className={filter === id ? 'on' : ''} aria-selected={filter === id} onClick={() => setFilterTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="inv-phone-tools">
        <div className="inv-phone-searchrow">
          <input
            ref={searchRef}
            className="inv-search"
            type="search"
            placeholder="Search SKU, title, or UPC"
            value={query}
            enterKeyHint="search"
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
          <button type="button" className={`inv-btn${inventoryFiltersActive(listFilters) || readiness !== 'any' ? ' primary' : ''}`} onClick={() => setFilterOpen((open) => !open)}>
            Filter{inventoryFiltersActive(listFilters) || readiness !== 'any' ? ' · On' : ''}
          </button>
        </div>
      </div>
      {filterOpen && (
        <div className="inv-filterpanel">
          <div>
            <h3>READINESS</h3>
            <div className="inv-chips">
              {INVENTORY_READINESS.map(([id, label]) => (
                <button type="button" key={id} className={`inv-chip${readiness === id ? ' on' : ''}`} onClick={() => { setFilter('in-stock'); setReadiness(readiness === id ? 'any' : id); setOffset(0); setList(null); }}>{label}</button>
              ))}
            </div>
          </div>
          <div>
            <h3>RECEIVED</h3>
            <div className="inv-chips">
              {INVENTORY_RECEIVED_FILTERS.filter(([id]) => id !== 'older90').map(([id, label]) => (
                <button type="button" key={id} className={`inv-chip${listFilters.received === id ? ' on' : ''}`} onClick={() => { setListFilters((prev) => ({ ...prev, received: id })); setOffset(0); }}>{label}</button>
              ))}
            </div>
          </div>
          <div>
            <h3>PRICE</h3>
            <div className="inv-chips">
              {INVENTORY_PRICE_FILTERS.map(([id, label]) => (
                <button type="button" key={id} className={`inv-chip${listFilters.price === id ? ' on' : ''}`} onClick={() => { setListFilters((prev) => ({ ...prev, price: id })); setOffset(0); }}>{label}</button>
              ))}
            </div>
          </div>
          {fullAccess && (
            <div>
              <h3>COST</h3>
              <div className="inv-chips">
                <button type="button" className={`inv-chip${readiness === 'missing_cost' ? ' on' : ''}`} onClick={() => { setFilter('in-stock'); setReadiness(readiness === 'missing_cost' ? 'any' : 'missing_cost'); setQueue(null); setOffset(0); }}>Missing cost</button>
                <button type="button" className={`inv-chip${readiness !== 'missing_cost' ? ' on' : ''}`} onClick={() => { setReadiness('any'); setQueue(null); setOffset(0); }}>Any cost</button>
              </div>
            </div>
          )}
          {(inventoryFiltersActive(listFilters) || readiness !== 'any') && (
            <button type="button" className="inv-chip" onClick={() => { setListFilters(DEFAULT_INVENTORY_FILTERS); setReadiness('any'); setQueue(null); setOffset(0); }}>Clear</button>
          )}
        </div>
      )}

      {showMissingCost && (
        <MissingCostList
          client={client}
          query={query}
          stamp={stamp}
          refreshKey={refreshKey}
          onOpen={sku => onOpen(sku)}
          onCount={setMissingCostCount}
        />
      )}

      {!showMissingCost && error && <p className="app-inline-error">{error}</p>}
      {!showMissingCost && loading && !list && <p className="app-footer-count">Loading…</p>}
      {!showMissingCost && loading && list ? <p className="app-footer-count">Updating…</p> : null}

      {!showMissingCost && <div className="inv-cards">
        {(list?.items || []).map((u, idx) => {
          const rawLocation = (u as Row & { locations?: string }).locations || '';
          const bay = [...noLocBins].sort((a, b) => b.code.length - a.code.length)
            .reduce((text, location) => text.split(location.code).join(locationMenuLabel(location)), rawLocation)
            .split(',')[0]?.trim().replace(/\s*[×x]\s*\d+/g, '');
          const showAsSold = filter === 'sold' || inventoryUnitSold(u);
          const soldMark = inventorySoldLabel(u);
          const listing = inventoryListingState(u);
          const soldDay = u.sold_at ? soldDayLabel(u.sold_at) : '';
          return (
            <button key={u.sku} type="button" className="inv-card" onClick={() => onOpen(u.sku, readiness === 'not_ready' ? u.missing : undefined)}>
              <span className="app-thumb">
                <UnitListThumb
                  client={client}
                  photoPath={u.photo_path}
                  urls={urls}
                  onUrl={(p, url) => mergeUrls({ [p]: url })}
                  eager={idx < 12}
                  placeholder="No photo"
                />
              </span>
              <span>
                <b>{name(u)}</b>
                <small>
                  {u.sku}
                  {showAsSold && soldDay ? ` · Sold ${soldDay}` : ` · ${u.not_for_sale ? 'Not for sale' : u.condition || 'No grade'}`}
                  {bay ? ` · ${bay}` : showAsSold ? ' · Unassigned' : ''}
                </small>
                {soldMark && filter !== 'sold' ? <small className="inv-sold-mark">{soldMark}</small> : null}
              </span>
              {showAsSold
                ? (staffMode
                  ? <span className="price">Sold<small>{u.condition || 'No grade'}</small></span>
                  : <span className="price">{u.sold_price_cents == null ? 'Sold' : money(u.sold_price_cents)}<small>{u.condition || 'No grade'}</small></span>)
                : <span className="price">{u.ask_cents == null ? '—' : money(u.ask_cents)}<small>{filter === 'defective' ? (u.not_for_sale ? 'Not for sale' : 'Defective') : listing === 'Ready' ? 'Listed' : listing}</small></span>}
            </button>
          );
        })}
        {!loading && list && list.items.length === 0 && (
          <div className="app-empty-row">
            {error ? 'Couldn’t load inventory — reopen the tab to retry.' : 'Nothing matches this filter.'}
          </div>
        )}
      </div>}

      {!showMissingCost && <div className="app-footer-count">{footer}</div>}
      {!showMissingCost && pageRows > PAGE && (
        <div className="app-actions" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
          <button type="button" disabled={offset + PAGE >= pageRows || loading} onClick={() => setOffset(offset + PAGE)}>Next</button>
        </div>
      )}
    </div>
  );
}
