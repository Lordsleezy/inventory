import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type CatalogItem = {
  id: string;
  title: string;
  category?: string | null;
  image_url: string | null;
  cost_cents: number;
  shipping_cents: number;
  landed_cents: number;
  item_cents?: number;
  ship_cents?: number;
  all_in_cents?: number;
  ship_estimated?: boolean;
  ship_missing?: boolean;
  ship_quoted?: boolean;
  quoted_ship_cents?: number | null;
  freight_method?: string | null;
  freight_error?: string | null;
  freight_days?: number | null;
  comp_median_cents?: number | null;
  comp_count?: number | null;
  price_from_comps?: boolean;
  ships_from_us: boolean;
  stock_qty: number;
  processing_days: number | null;
  ebay_ok: boolean;
  ebay_skip: string | null;
  suggested_price_cents: number | null;
  profit_cents: number | null;
  selection: { id: string; channels: string[]; status: string } | null;
};

type CategoryOpt = { name: string; count: number };

type HubRow = {
  id: string;
  catalog_item_id: string;
  channels: string[];
  status: string;
  catalog?: {
    title?: string;
    image_url?: string | null;
    landed_cents?: number;
    stock_qty?: number;
  } | null;
};

const CHANNELS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'ebay', label: 'eBay', hint: 'Primary channel — Floor lists via API' },
  { id: 'website', label: 'Website', hint: 'openboxindustries.com when channel is on' },
  { id: 'tiktok', label: 'TikTok Shop', hint: 'Stage now — publish after TikTok unlock' },
  { id: 'amazon', label: 'Amazon', hint: 'Stage now — checklist still locks live push' },
  { id: 'etsy', label: 'Etsy', hint: 'Stage now — API wiring next' },
];

type Step = 'browse' | 'stores' | 'done';

type DeskBits = {
  enabled?: boolean;
  paused?: boolean;
  ebay_channel_on?: boolean;
  website_channel_on?: boolean;
  tiktok_channel_on?: boolean;
  amazon_channel_on?: boolean;
  settings?: Record<string, any>;
};

type Props = {
  call: (action: string, body?: Record<string, unknown>) => Promise<any>;
  money: (n: number) => string;
  busy: string;
  run: (label: string, fn: () => Promise<void>) => void;
  catalogCount: number;
  stagedCount: number;
  onChanged: () => void;
  desk?: DeskBits | null;
  onOpenSettings?: () => void;
};

function shipDaysLabel(item: { freight_days?: number | null; processing_days?: number | null }) {
  const d = Number(item.freight_days ?? item.processing_days);
  if (!(d > 0)) return null;
  return `${d}d`;
}

function channelChip(
  id: string,
  desk?: DeskBits | null,
): { label: string; tone: 'ok' | 'stage' | 'lock' } {
  const settings = desk?.settings || {};
  const verified = settings.cj_blind_shipping_verified === !!1;
  if (id === 'ebay') {
    if (!desk?.ebay_channel_on) return { label: 'Channel off', tone: 'lock' };
    if (!verified) return { label: 'Locked', tone: 'lock' };
    return { label: 'Ready', tone: 'ok' };
  }
  if (id === 'website') {
    if (!desk?.website_channel_on) return { label: 'Channel off', tone: 'lock' };
    return { label: 'Ready', tone: 'ok' };
  }
  if (id === 'tiktok') {
    if (!desk?.tiktok_channel_on) return { label: 'Stage only', tone: 'stage' };
    return { label: 'Stage only', tone: 'stage' };
  }
  if (id === 'amazon') return { label: 'Stage only', tone: 'stage' };
  return { label: 'Stage only', tone: 'stage' };
}

export function BrowseHub({
  call,
  money,
  busy,
  run,
  catalogCount,
  stagedCount,
  onChanged,
  desk,
  onOpenSettings,
}: Props) {
  const [step, setStep] = useState<Step>('browse');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [channels, setChannels] = useState<Record<string, boolean>>({ ebay: !!1 });
  const [hub, setHub] = useState<HubRow[]>([]);
  const [usOnly, setUsOnly] = useState(!!1);
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState<CategoryOpt[]>([]);
  const [lastPushed, setLastPushed] = useState(0);
  const [quoteNote, setQuoteNote] = useState('');
  const [quotingIds, setQuotingIds] = useState<Record<string, boolean>>({});
  const quoteGenRef = useRef(0);

  const loadBrowse = useCallback(
    async (
      nextOffset = 0,
      query = q,
      cat = category,
      {
        enrich = !!0,
        maxQuote = 48,
        forceQuotes = !!0,
      }: { enrich?: boolean; maxQuote?: number; forceQuotes?: boolean } = {},
    ) => {
      const browseBody = {
        q: query,
        offset: nextOffset,
        limit: 48,
        usOnly,
        pricedOnly: !!1,
        maxShipDays: 14,
        category: cat || undefined,
      };
      const r = await call('browse_catalog', browseBody);
      let nextItems: CatalogItem[] = r.items || [];
      setItems(nextItems);
      setTotal(r.total || 0);
      setOffset(nextOffset);

      // Freeze this page's cards, quote every visible row in sync batches, merge by id (no reshuffle).
      if (enrich && nextItems.length) {
        const gen = ++quoteGenRef.current;
        const frozen = nextItems;
        const need = frozen
          .filter((it) => forceQuotes || (!it.ship_quoted && !(Number(it.shipping_cents) > 0)))
          .map((it) => it.id)
          .slice(0, Math.max(1, maxQuote));
        if (!need.length) {
          setQuotingIds({});
          setQuoteNote('All cards on this page already have CJ freight');
          return;
        }
        const pending: Record<string, boolean> = {};
        for (const id of need) pending[id] = !!1;
        setQuotingIds(pending);
        setQuoteNote(`Quoting CJ freight for all ${need.length} on this page…`);

        const mergeQuotes = (quotes: Array<Record<string, unknown>>) => {
          const byId = new Map(quotes.map((row) => [String(row.id), row]));
          setItems((prev) =>
            prev.map((it) => {
              const row = byId.get(it.id);
              if (!row) return it;
              const ship = Number(row.shipping_cents) || 0;
              const cost = Number(row.cost_cents ?? it.item_cents ?? it.cost_cents) || 0;
              const err = (row.freight_error as string) || (row.error as string) || null;
              const daysRaw = row.freight_days ?? row.processing_days;
              const days = Number(daysRaw) > 0 ? Number(daysRaw) : null;
              if (!(ship > 0) && !err) return it;
              return {
                ...it,
                cost_cents: cost,
                item_cents: cost,
                shipping_cents: ship > 0 ? ship : it.shipping_cents,
                quoted_ship_cents: ship > 0 ? ship : it.quoted_ship_cents ?? null,
                ship_cents: ship > 0 ? ship : it.ship_cents,
                all_in_cents: ship > 0 ? cost + ship : it.all_in_cents,
                ship_quoted: ship > 0,
                ship_estimated: ship > 0 ? !!0 : it.ship_estimated,
                ship_missing: ship > 0 ? !!0 : it.ship_missing,
                freight_method: (row.freight_method as string) || it.freight_method || null,
                freight_error: ship > 0 ? null : err || it.freight_error || null,
                freight_days: days ?? it.freight_days ?? null,
                processing_days: days ?? it.processing_days,
              };
            }),
          );
        };

        let done = 0;
        let failed = 0;
        for (let i = 0; i < need.length; i += 4) {
          if (gen !== quoteGenRef.current) return;
          const batch = need.slice(i, i + 4);
          setQuoteNote(`Quoting CJ freight ${i + 1}–${i + batch.length} of ${need.length}…`);
          try {
            const enr = await call('enrich_quotes', {
              ids: batch,
              limit: batch.length,
              force: !!1,
              sync: !!1,
            });
            if (gen !== quoteGenRef.current) return;
            const results = Array.isArray(enr?.results) ? enr.results : [];
            mergeQuotes(results);
            done += results.filter((row: any) => Number(row.shipping_cents) > 0).length;
            failed += results.filter((row: any) => row.freight_error || row.error).length;
          } catch (err) {
            if (gen !== quoteGenRef.current) return;
            setQuotingIds({});
            setQuoteNote(`Quote batch failed: ${err instanceof Error ? err.message : String(err)}`);
            return;
          }
          try {
            const st = await call('quote_status', { ids: batch });
            if (gen !== quoteGenRef.current) return;
            if (Array.isArray(st?.quotes)) mergeQuotes(st.quotes);
          } catch {
            /* ignore status glitch */
          }
          setQuotingIds((prev) => {
            const next = { ...prev };
            for (const id of batch) delete next[id];
            return next;
          });
        }
        if (gen !== quoteGenRef.current) return;
        setQuotingIds({});
        setQuoteNote(
          done
            ? `CJ freight on ${done}/${need.length}${failed ? ` · ${failed} failed` : ''}`
            : failed
              ? `CJ freight failed on ${failed} — tap Refresh quotes`
              : 'No CJ freight rates returned — tap Refresh quotes',
        );
      }
    },
    [call, q, usOnly, category],
  );

  const loadCategories = useCallback(async () => {
    const r = await call('list_categories', { usOnly });
    setCategories(r.categories || []);
  }, [call, usOnly]);

  const loadHub = useCallback(async () => {
    const r = await call('list_hub', { status: 'staged' });
    setHub(r.selections || []);
  }, [call]);

  useEffect(() => {
    if (catalogCount > 0) {
      void loadBrowse(0, q, category, { enrich: !!1, maxQuote: 48 }).catch(() => undefined);
      void loadCategories().catch(() => undefined);
    }
    void loadHub().catch(() => undefined);
  }, [catalogCount, loadBrowse, loadCategories, loadHub, usOnly, category]);

  const selectedIds = useMemo(() => Object.keys(selected).filter((id) => selected[id]), [selected]);
  const selectedForStores = useMemo(() => {
    const fromPage = items.filter((item) => selected[item.id]);
    const seen = new Set(fromPage.map((i) => i.id));
    // Prefer items we still have loaded; otherwise synthesize minimal cards
    const extras = selectedIds
      .filter((id) => !seen.has(id))
      .map(
        (id): CatalogItem => ({
          id,
          title: 'Selected item',
          image_url: null,
          cost_cents: 0,
          shipping_cents: 0,
          landed_cents: 0,
          item_cents: 0,
          ship_cents: 0,
          all_in_cents: 0,
          ship_estimated: !!0,
          ship_missing: !!1,
          ships_from_us: !!1,
          processing_days: null,
          suggested_price_cents: null,
          profit_cents: null,
          stock_qty: 0,
          ebay_ok: !!1,
          ebay_skip: null,
          selection: null,
        }),
      );
    return [...fromPage, ...extras];
  }, [items, selected, selectedIds]);

  const channelList = CHANNELS.map((c) => c.id).filter((id) => channels[id]);
  const cjTotal = selectedForStores.reduce(
    (sum, item) => sum + (item.all_in_cents ?? (item.cost_cents || 0) + (item.shipping_cents || 0)),
    0,
  );
  const estProfit = selectedForStores.reduce((sum, item) => sum + (item.profit_cents || 0), 0);

  const toggleAllVisible = (on: boolean) => {
    const next = { ...selected };
    for (const item of items) next[item.id] = on;
    setSelected(next);
  };

  if (step === 'stores') {
    const focus = selectedForStores[0];
    const settings = desk?.settings || {};
    const verified = settings.cj_blind_shipping_verified === !!1;
    const returnPolicy =
      settings.return_policies?.ebay?.label ||
      settings.return_policies?.ebay?.name ||
      '30 Day Buyer Pays';
    const focusDays = focus ? shipDaysLabel(focus) : null;
    const focusShip = focus
      ? Number(focus.quoted_ship_cents ?? focus.shipping_cents ?? focus.ship_cents) || 0
      : 0;
    const focusItem = focus ? Number(focus.item_cents ?? focus.cost_cents) || 0 : 0;
    const focusAllIn = focus
      ? Number(focus.all_in_cents) || focusItem + focusShip
      : 0;

    return (
      <div className="ds-shop ds-review">
        <div className="ds-shop-head">
          <button type="button" className="ds-link" onClick={() => setStep('browse')}>
            ← Back to browse
          </button>
          <h2 className="ds-shop-title">Review &amp; stage</h2>
          <p className="dropship-muted">
            Check the listing, pick channels, jump into settings — then stage to the hub.
          </p>
          <div className="ds-steps" aria-hidden>
            <span className="ds-step done">1 Browse</span>
            <span className="ds-step on">2 Review</span>
            <span className="ds-step">3 Push</span>
          </div>
        </div>

        <div className="ds-review-grid">
          <section className="ds-panel ds-preview-panel">
            <div className="ds-panel-label">Listing preview</div>
            {focus?.image_url ? (
              <img src={focus.image_url} alt="" className="ds-preview-img" />
            ) : (
              <div className="ds-preview-img empty" />
            )}
            <h3 className="ds-preview-title">{focus?.title || 'Selected item'}</h3>
            {focus?.category ? <div className="ds-preview-cat">{focus.category}</div> : null}
            <div className="ds-preview-rows">
              <div>
                <span>Item</span>
                <b>{money(focusItem)}</b>
              </div>
              <div>
                <span>Ship</span>
                <b>
                  {focusShip > 0 ? money(focusShip) : '—'}
                  {focus?.freight_method ? ` · ${focus.freight_method}` : ''}
                </b>
              </div>
              <div>
                <span>All-in</span>
                <b>{focusAllIn > 0 ? money(focusAllIn) : '—'}</b>
              </div>
              <div>
                <span>Sell / Make</span>
                <b>
                  {focus?.suggested_price_cents != null ? money(focus.suggested_price_cents) : '—'}
                  {focus?.profit_cents != null ? ` · ${money(focus.profit_cents)}` : ''}
                </b>
              </div>
              <div>
                <span>Ship time</span>
                <b>{focusDays || '—'}{focusDays ? ' (CJ freight)' : ''}</b>
              </div>
              <div>
                <span>Stock</span>
                <b>
                  {focus?.stock_qty ?? '—'}
                  {focus?.ships_from_us ? ' · US' : ''}
                </b>
              </div>
            </div>
            {selectedForStores.length > 1 ? (
              <div className="ds-thumb-strip ds-thumb-strip-wide">
                {selectedForStores.slice(0, 12).map((item) =>
                  item.image_url ? (
                    <img key={item.id} src={item.image_url} alt="" className="ds-thumb" title={item.title} />
                  ) : (
                    <div key={item.id} className="ds-thumb empty" />
                  ),
                )}
              </div>
            ) : null}
            <p className="dropship-muted">
              {selectedIds.length} selected · All-in ~{money(cjTotal)}
              {estProfit > 0 ? ` · Est. make ~${money(estProfit)}` : ''}
            </p>
          </section>

          <section className="ds-panel ds-listing-panel">
            <div className="ds-panel-label">Listing review</div>
            <dl className="ds-listing-dl">
              <div>
                <dt>Title</dt>
                <dd>{focus?.title || '—'}</dd>
              </div>
              <div>
                <dt>Condition</dt>
                <dd>New</dd>
              </div>
              <div>
                <dt>Shipping</dt>
                <dd>
                  {focusShip > 0
                    ? `CJ freight ${money(focusShip)}${focus?.freight_method ? ` (${focus.freight_method})` : ''}${
                        focusDays ? ` · ${focusDays}` : ''
                      }`
                    : 'Freight not quoted yet — go back and Refresh quotes'}
                </dd>
              </div>
              <div>
                <dt>Returns</dt>
                <dd>{String(returnPolicy)}</dd>
              </div>
              <div>
                <dt>SKU</dt>
                <dd>DS-… assigned on publish</dd>
              </div>
            </dl>
            {!verified ? (
              <div className="ds-banner warn">
                <div>
                  <strong>eBay publish locked</strong>
                  <p className="dropship-muted">Packing slip still unverified — stage is fine; live push waits.</p>
                </div>
                {onOpenSettings ? (
                  <button type="button" className="dropship-btn outline" onClick={onOpenSettings}>
                    Open checklist
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="ds-banner ok">
                <strong>Packing slip verified</strong>
                <p className="dropship-muted">Blind shipping confirmed for Open Box Industries.</p>
              </div>
            )}
          </section>

          <section className="ds-panel ds-side-panel">
            <div className="ds-panel-label">Channels</div>
            <div className="ds-channel-list">
              {CHANNELS.map((ch) => {
                const chip = channelChip(ch.id, desk);
                return (
                  <label key={ch.id} className={`ds-channel-row ${channels[ch.id] ? 'on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={Boolean(channels[ch.id])}
                      onChange={(e) => setChannels((c) => ({ ...c, [ch.id]: e.target.checked }))}
                    />
                    <span className="ds-channel-copy">
                      <span className="ds-channel-top">
                        <strong>{ch.label}</strong>
                        <span className={`ds-chip ${chip.tone}`}>{chip.label}</span>
                      </span>
                      <span className="dropship-muted">{ch.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="ds-settings-card">
              <div className="ds-panel-label">Dropship settings</div>
              <div className="ds-settings-rows">
                <div>
                  <span>Autopilot</span>
                  <b>{desk?.enabled ? (desk.paused ? 'Paused' : 'On') : 'Off'}</b>
                </div>
                <div>
                  <span>Min make</span>
                  <b>${((Number(settings.min_profit_cents) || 500) / 100).toFixed(0)}</b>
                </div>
                <div>
                  <span>Return reserve</span>
                  <b>{((Number(settings.return_reserve_bps) || 500) / 100).toFixed(0)}%</b>
                </div>
                <div>
                  <span>Refund-keep under</span>
                  <b>${((Number(settings.refund_keep_threshold_cents) || 2500) / 100).toFixed(0)}</b>
                </div>
              </div>
              {onOpenSettings ? (
                <button type="button" className="dropship-btn outline ds-settings-btn" onClick={onOpenSettings}>
                  Open settings →
                </button>
              ) : null}
            </div>
          </section>
        </div>

        <div className="ds-dock">
          <button
            type="button"
            className="dropship-btn outline"
            disabled={!!busy}
            onClick={() =>
              run('save later', async () => {
                await call('stage_hub', {
                  catalog_item_ids: selectedIds,
                  channels: channelList.length ? channelList : ['ebay'],
                });
                setLastPushed(selectedIds.length);
                setSelected({});
                await loadHub();
                onChanged();
                setStep('done');
              })
            }
          >
            Save for later
          </button>
          <button
            type="button"
            className="dropship-btn ds-primary"
            disabled={!!busy || !selectedIds.length || !channelList.length}
            onClick={() =>
              run('push hub', async () => {
                await call('stage_hub', { catalog_item_ids: selectedIds, channels: channelList });
                setLastPushed(selectedIds.length);
                setSelected({});
                await loadHub();
                onChanged();
                setStep('done');
              })
            }
          >
            Stage to hub
          </button>
        </div>
      </div>
    );
  }

  if (step === 'done') {
    return (
      <div className="ds-shop ds-done">
        <h2 className="ds-shop-title">Queued {lastPushed || 'items'} to the hub</h2>
        <p className="dropship-muted">
          Staged for the marketplaces you picked. Live listing push is next once eBay channel + packing slip are
          unlocked — nothing placed with CJ yet.
        </p>
        <div className="dropship-actions">
          <button type="button" className="dropship-btn" onClick={() => setStep('browse')}>
            Keep browsing
          </button>
          <button
            type="button"
            className="dropship-btn outline"
            onClick={() => {
              void loadHub();
              setStep('browse');
            }}
          >
            View staged ({hub.length || stagedCount})
          </button>
        </div>
        {hub.length ? (
          <div className="ds-staged-mini">
            {hub.slice(0, 8).map((row) => (
              <div key={row.id} className="ds-staged-chip">
                {row.catalog?.image_url ? <img src={row.catalog.image_url} alt="" /> : <div className="empty" />}
                <span>{(row.channels || []).join(', ')}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="ds-shop">
      <div className="ds-shop-head">
        <h2 className="ds-shop-title">Browse CJ</h2>
        <p className="dropship-muted">
          Item = CJ buy. Ship/All-in = that variant’s CJ freight (carrier shown). Every card on this
          page gets quoted (batches of 4) — cards stay put, no reshuffle. Refresh re-pulls rates.
        </p>
        {quoteNote ? <p className="dropship-muted">{quoteNote}</p> : null}
      </div>

      {catalogCount <= 0 ? (
        <div className="ds-empty">
          <p className="dropship-muted">Catalog is empty. Import a US chunk from CJ (API points only — not wallet).</p>
          <button
            type="button"
            className="dropship-btn"
            disabled={!!busy}
            onClick={() =>
              run('import catalog', async () => {
                await call('import_chunk', { maxPages: 8 });
                onChanged();
                await loadBrowse(0);
              })
            }
          >
            Import US catalog chunk
          </button>
        </div>
      ) : (
        <>
          <div className="ds-toolbar">
            <input
              className="dropship-input ds-search"
              placeholder="Search CJ titles…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void loadBrowse(0, q, category, { enrich: !!1, maxQuote: 48 });
                }
              }}
            />
            <select
              className="dropship-input ds-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Category"
            >
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.count})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy}
              onClick={() =>
                run('search', () => loadBrowse(0, q, category, { enrich: !!1, maxQuote: 48 }))
              }
            >
              Search
            </button>
            <label className="ds-toggle">
              <input type="checkbox" checked={usOnly} onChange={(e) => setUsOnly(e.target.checked)} />
              US only
            </label>
            {category ? (
              <button type="button" className="dropship-btn outline" onClick={() => setCategory('')}>
                Clear category
              </button>
            ) : null}
            <button type="button" className="dropship-btn outline" onClick={() => toggleAllVisible(!!1)}>
              Select page
            </button>
            <button type="button" className="dropship-btn outline" onClick={() => toggleAllVisible(!!0)}>
              Clear
            </button>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy}
              onClick={() =>
                run('more catalog', async () => {
                  await call('import_chunk', { maxPages: 5 });
                  onChanged();
                  await loadCategories();
                  await loadBrowse(0, q, category);
                })
              }
            >
              Import more
            </button>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy || !items.length}
              onClick={() =>
                run('refresh quotes', () =>
                  loadBrowse(offset, q, category, { enrich: !!1, maxQuote: 48, forceQuotes: !!1 }),
                )
              }
            >
              Refresh quotes
            </button>
          </div>

          <div className="ds-grid">
            {items.map((item) => {
              const on = Boolean(selected[item.id]);
              const toggle = () => setSelected((s) => ({ ...s, [item.id]: !s[item.id] }));
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={on}
                  className={`ds-card ${on ? 'on' : ''} ${item.selection ? 'staged' : ''}`}
                  onClick={toggle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggle();
                    }
                  }}
                >
                  <span className={`ds-check ${on ? 'on' : ''}`} aria-hidden />
                  {item.image_url ? (
                    <img src={item.image_url} alt="" className="ds-card-img" loading="lazy" draggable={!!0} />
                  ) : (
                    <div className="ds-card-img empty" />
                  )}
                  <span className="ds-card-title">{item.title}</span>
                  {item.category ? <span className="ds-card-cat">{item.category}</span> : null}
                  <span className="ds-card-cost">
                    Item {money(item.item_cents ?? item.cost_cents ?? 0)}
                    {' · '}
                    {item.ship_quoted || Number(item.shipping_cents) > 0 ? (
                      <>
                        Ship {money(item.quoted_ship_cents ?? item.shipping_cents ?? 0)}
                        {item.freight_method ? ` (${item.freight_method})` : ''}
                        {' · '}
                        All-in{' '}
                        {money(
                          (item.item_cents ?? item.cost_cents ?? 0) +
                            (item.quoted_ship_cents ?? item.shipping_cents ?? 0),
                        )}
                      </>
                    ) : item.freight_error ? (
                      <>Ship unavailable · All-in —</>
                    ) : quotingIds[item.id] ? (
                      <>Ship quoting… · All-in …</>
                    ) : (
                      <>Ship queued… · All-in …</>
                    )}
                  </span>
                  {item.suggested_price_cents != null && item.profit_cents != null ? (
                    <span className={item.ebay_ok ? 'ds-card-make' : 'ds-card-warn'}>
                      Sell {money(item.suggested_price_cents)}
                      {item.price_from_comps ? ' comps' : ''}
                      {' · '}
                      Make {money(item.profit_cents)}
                      {shipDaysLabel(item) ? ` · ${shipDaysLabel(item)}` : ''}
                      {!item.ebay_ok && item.ebay_skip ? ` · ${item.ebay_skip}` : ''}
                    </span>
                  ) : (
                    <span className="ds-card-warn">
                      {item.ebay_skip || 'No clear eBay margin'}
                      {shipDaysLabel(item) ? ` · ${shipDaysLabel(item)}` : ''}
                    </span>
                  )}
                  <span className="ds-card-meta">
                    Stock {item.stock_qty}
                    {item.freight_method && (item.ship_quoted || Number(item.shipping_cents) > 0)
                      ? ` · ${item.freight_method}`
                      : ''}
                  </span>
                  {item.selection ? <span className="ds-card-badge">In hub</span> : null}
                </div>
              );
            })}
          </div>

          <div className="ds-pager">
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy || offset <= 0}
              onClick={() =>
                run('prev', () =>
                  loadBrowse(Math.max(0, offset - 48), q, category, { enrich: !!1, maxQuote: 48 }),
                )
              }
            >
              Prev
            </button>
            <span className="dropship-muted">
              {Math.min(offset + 1, total)}–{Math.min(offset + items.length, total)} of {total}
            </span>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy || offset + items.length >= total}
              onClick={() =>
                run('next', () => loadBrowse(offset + 48, q, category, { enrich: !!1, maxQuote: 48 }))
              }
            >
              Next
            </button>
          </div>
        </>
      )}

      {hub.length || stagedCount ? (
        <div className="ds-staged-bar">
          <span className="dropship-muted">Staged in hub: {hub.length || stagedCount}</span>
        </div>
      ) : null}

      {selectedIds.length > 0 ? (
        <div className="ds-dock sticky">
          <div className="ds-dock-copy">
            <strong>{selectedIds.length} selected</strong>
            <span className="dropship-muted"> · All-in ~{money(cjTotal)}</span>
            {estProfit > 0 ? <span className="dropship-muted"> · profit ~{money(estProfit)}</span> : null}
          </div>
          <button type="button" className="dropship-btn ds-primary" onClick={() => setStep('stores')}>
            Add to stores →
          </button>
        </div>
      ) : null}
    </div>
  );
}
