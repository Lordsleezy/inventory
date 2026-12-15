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
  ship_min_cents?: number | null;
  ship_max_cents?: number | null;
  all_in_max_cents?: number | null;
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
  { id: 'website', label: 'Website', hint: 'openboxindustries.com — check this, stage, then Push' },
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
    // Active live eBay needs packing-slip verify. Draft push is available now — never say "Locked".
    if (!verified) return { label: 'Draft OK', tone: 'ok' };
    if (!desk?.ebay_channel_on) return { label: 'On at push', tone: 'stage' };
    return { label: 'Ready', tone: 'ok' };
  }
  if (id === 'website') {
    // hub-push flips website_channel_on when you push — not a hard block.
    if (!desk?.website_channel_on) return { label: 'On at push', tone: 'stage' };
    return { label: 'Ready', tone: 'ok' };
  }
  if (id === 'tiktok') return { label: 'Stage only', tone: 'stage' };
  if (id === 'amazon') return { label: 'Stage only', tone: 'stage' };
  return { label: 'Stage only', tone: 'stage' };
}

type ListingDraft = {
  title: string;
  description: string;
  sell_dollars: string;
  condition: string;
  category: string;
  brand: string;
  returns_note: string;
};

function defaultDescription(item: CatalogItem) {
  const days = shipDaysLabel(item);
  const bits = [
    item.title || 'Item',
    'New condition.',
    item.ships_from_us ? 'Ships from a US warehouse.' : null,
    days ? `Estimated handling about ${days} before tracking.` : null,
    'Sold by Open Box Industries.',
  ].filter(Boolean);
  return bits.join(' ');
}

function draftFromItem(item: CatalogItem, returnPolicy: string): ListingDraft {
  return {
    title: (item.title || '').slice(0, 80),
    description: defaultDescription(item),
    sell_dollars:
      item.suggested_price_cents != null ? (item.suggested_price_cents / 100).toFixed(2) : '',
    condition: 'New',
    category: item.category || '',
    brand: '',
    returns_note: returnPolicy,
  };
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
  const [channels, setChannels] = useState<Record<string, boolean>>({ ebay: !!1, website: !!1 });
  const [hub, setHub] = useState<HubRow[]>([]);
  const [usOnly, setUsOnly] = useState(!!1);
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState<CategoryOpt[]>([]);
  const [lastPushed, setLastPushed] = useState(0);
  const [quoteNote, setQuoteNote] = useState('');
  const [quotingIds, setQuotingIds] = useState<Record<string, boolean>>({});
  const [focusId, setFocusId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ListingDraft>>({});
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
              const shipMin = Number(row.ship_min_cents) > 0 ? Number(row.ship_min_cents) : ship;
              const shipMax = Number(row.ship_max_cents) > 0 ? Number(row.ship_max_cents) : shipMin;
              const cost = Number(row.cost_cents ?? it.item_cents ?? it.cost_cents) || 0;
              const err = (row.freight_error as string) || (row.error as string) || null;
              const daysRaw = row.freight_days ?? row.processing_days;
              const days = Number(daysRaw) > 0 ? Number(daysRaw) : null;
              if (!(ship > 0 || shipMin > 0) && !err) return it;
              return {
                ...it,
                cost_cents: cost,
                item_cents: cost,
                shipping_cents: shipMin > 0 ? shipMin : it.shipping_cents,
                quoted_ship_cents: shipMin > 0 ? shipMin : it.quoted_ship_cents ?? null,
                ship_min_cents: shipMin > 0 ? shipMin : it.ship_min_cents,
                ship_max_cents: shipMax > 0 ? shipMax : it.ship_max_cents,
                ship_cents: shipMin > 0 ? shipMin : it.ship_cents,
                all_in_cents: shipMin > 0 ? cost + shipMin : it.all_in_cents,
                all_in_max_cents: shipMax > 0 ? cost + shipMax : it.all_in_max_cents,
                ship_quoted: shipMin > 0 || ship > 0,
                ship_estimated: shipMin > 0 ? !!0 : it.ship_estimated,
                ship_missing: shipMin > 0 ? !!0 : it.ship_missing,
                freight_method: (row.freight_method as string) || it.freight_method || null,
                freight_error: shipMin > 0 ? null : err || it.freight_error || null,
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
            const enr = await Promise.race([
              call('enrich_quotes', {
                ids: batch,
                limit: batch.length,
                force: !!1,
                sync: !!1,
              }),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('quote_timeout_20s')), 20_000),
              ),
            ]);
            if (gen !== quoteGenRef.current) return;
            const results = Array.isArray(enr?.results) ? enr.results : [];
            mergeQuotes(results);
            done += results.filter(
              (row: any) => Number(row.shipping_cents) > 0 || Number(row.ship_min_cents) > 0,
            ).length;
            failed += results.filter((row: any) => row.freight_error || row.error).length;
          } catch (err) {
            if (gen !== quoteGenRef.current) return;
            // Clear this batch so cards leave "Ship quoting…" even on timeout.
            setQuotingIds((prev) => {
              const next = { ...prev };
              for (const id of batch) delete next[id];
              return next;
            });
            failed += batch.length;
            setQuoteNote(`Quote batch failed: ${err instanceof Error ? err.message : String(err)}`);
            continue;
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

  const returnPolicyDefault =
    (desk?.settings as any)?.return_policies?.ebay?.label ||
    (desk?.settings as any)?.return_policies?.ebay?.name ||
    '30 Day Buyer Pays';

  const openReview = () => {
    const nextDrafts: Record<string, ListingDraft> = { ...drafts };
    for (const item of selectedForStores) {
      if (!nextDrafts[item.id]) nextDrafts[item.id] = draftFromItem(item, String(returnPolicyDefault));
    }
    setDrafts(nextDrafts);
    setFocusId(selectedForStores[0]?.id || selectedIds[0] || null);
    setStep('stores');
  };

  const patchDraft = (id: string, patch: Partial<ListingDraft>) => {
    setDrafts((prev) => {
      const base =
        prev[id] ||
        draftFromItem(
          selectedForStores.find((it) => it.id === id) ||
            ({
              id,
              title: '',
              image_url: null,
              cost_cents: 0,
              shipping_cents: 0,
              landed_cents: 0,
              ships_from_us: !!1,
              stock_qty: 0,
              processing_days: null,
              ebay_ok: !!1,
              ebay_skip: null,
              suggested_price_cents: null,
              profit_cents: null,
              selection: null,
            } as CatalogItem),
          String(returnPolicyDefault),
        );
      return { ...prev, [id]: { ...base, ...patch } };
    });
  };

  const draftsPayload = () => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const id of selectedIds) {
      const d = drafts[id];
      if (!d) continue;
      const sell = Math.round(Number(d.sell_dollars) * 100);
      out[id] = {
        title: d.title,
        description: d.description,
        condition: d.condition,
        category: d.category,
        brand: d.brand,
        returns_note: d.returns_note,
        sell_cents: Number.isFinite(sell) && sell > 0 ? sell : undefined,
      };
    }
    return out;
  };

  const stageSelected = async (chs: string[]) => {
    await call('stage_hub', {
      catalog_item_ids: selectedIds,
      channels: chs.length ? chs : ['ebay'],
      drafts: draftsPayload(),
    });
    setLastPushed(selectedIds.length);
    setSelected({});
    setDrafts({});
    setFocusId(null);
    await loadHub();
    onChanged();
    setStep('done');
  };

  if (step === 'stores') {
    const focus =
      selectedForStores.find((it) => it.id === focusId) || selectedForStores[0] || null;
    const draft = focus
      ? drafts[focus.id] || draftFromItem(focus, String(returnPolicyDefault))
      : null;
    const settings = desk?.settings || {};
    const verified = settings.cj_blind_shipping_verified === !!1;
    const focusDays = focus ? shipDaysLabel(focus) : null;
    const quotedShip = focus
      ? Number(focus.quoted_ship_cents ?? focus.shipping_cents) || 0
      : 0;
    const estShip = focus ? Number(focus.ship_cents) || 0 : 0;
    const focusShip = quotedShip > 0 ? quotedShip : estShip;
    const shipQuoted = quotedShip > 0 || Boolean(focus?.ship_quoted);
    const focusItem = focus ? Number(focus.item_cents ?? focus.cost_cents) || 0 : 0;
    const focusAllIn = focusShip > 0 ? focusItem + focusShip : Number(focus?.all_in_cents) || 0;
    const sellCents = draft ? Math.round(Number(draft.sell_dollars) * 100) : 0;
    const makeCents =
      Number.isFinite(sellCents) && sellCents > 0 && focusAllIn > 0 ? sellCents - focusAllIn : null;

    return (
      <div className="ds-shop ds-review">
        <div className="ds-shop-head">
          <button type="button" className="ds-link" onClick={() => setStep('browse')}>
            ← Back to browse
          </button>
          <h2 className="ds-shop-title">Review &amp; stage</h2>
          <p className="dropship-muted">
            Edit the listing, then tap <strong>Continue to Push</strong> at the bottom — that is how you publish.
          </p>
          <div className="ds-steps" aria-hidden>
            <span className="ds-step done">1 Browse</span>
            <span className="ds-step on">2 Review</span>
            <span className="ds-step">3 Push</span>
          </div>
          <button
            type="button"
            className="dropship-btn ds-primary ds-review-top-cta"
            disabled={!!busy || !selectedIds.length || !channelList.length}
            onClick={() => run('push hub', () => stageSelected(channelList))}
          >
            Continue to Push →
          </button>
        </div>

        <div className="ds-review-grid">
          <section className="ds-panel ds-preview-panel">
            <div className="ds-panel-label">Listing preview</div>
            {focus?.image_url ? (
              <img src={focus.image_url} alt="" className="ds-preview-img" />
            ) : (
              <div className="ds-preview-img empty" />
            )}
            <h3 className="ds-preview-title">{draft?.title || focus?.title || 'Selected item'}</h3>
            {(draft?.category || focus?.category) ? (
              <div className="ds-preview-cat">{draft?.category || focus?.category}</div>
            ) : null}
            <div className="ds-preview-rows">
              <div>
                <span>Item</span>
                <b>{money(focusItem)}</b>
              </div>
              <div>
                <span>Ship</span>
                <b>
                  {focusShip > 0
                    ? Number(focus?.ship_max_cents) > focusShip
                      ? `${money(focusShip)}–${money(Number(focus?.ship_max_cents))}`
                      : money(focusShip)
                    : '—'}
                  {focusShip > 0 && !shipQuoted ? ' est.' : ''}
                  {focus?.freight_method ? ` · ${focus.freight_method}` : ''}
                </b>
              </div>
              <div>
                <span>All-in</span>
                <b>
                  {focusAllIn > 0
                    ? Number(focus?.all_in_max_cents) > focusAllIn
                      ? `${money(focusAllIn)}–${money(Number(focus?.all_in_max_cents))}`
                      : money(focusAllIn)
                    : '—'}
                </b>
              </div>
              <div>
                <span>Sell / Make</span>
                <b>
                  {sellCents > 0 ? money(sellCents) : '—'}
                  {makeCents != null ? ` · ${money(makeCents)}` : ''}
                </b>
              </div>
              <div>
                <span>Ship time</span>
                <b>
                  {focusDays || '—'}
                  {focusDays ? (shipQuoted ? ' (CJ freight)' : ' (list)') : ''}
                </b>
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
                {selectedForStores.slice(0, 12).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`ds-thumb-btn ${focus?.id === item.id ? 'on' : ''}`}
                    onClick={() => setFocusId(item.id)}
                    title={item.title}
                  >
                    {item.image_url ? (
                      <img src={item.image_url} alt="" className="ds-thumb" />
                    ) : (
                      <div className="ds-thumb empty" />
                    )}
                  </button>
                ))}
              </div>
            ) : null}
            <p className="dropship-muted">
              {selectedIds.length} selected · All-in ~{money(cjTotal)}
              {estProfit > 0 ? ` · Est. make ~${money(estProfit)}` : ''}
            </p>
          </section>

          <section className="ds-panel ds-listing-panel">
            <div className="ds-panel-label">Edit listing</div>
            {focus && draft ? (
              <div className="ds-edit-form">
                <label className="ds-field">
                  <span>Title</span>
                  <input
                    className="dropship-input"
                    value={draft.title}
                    maxLength={80}
                    onChange={(e) => patchDraft(focus.id, { title: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>Sell price ($)</span>
                  <input
                    className="dropship-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={draft.sell_dollars}
                    onChange={(e) => patchDraft(focus.id, { sell_dollars: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>Condition</span>
                  <select
                    className="dropship-input"
                    value={draft.condition}
                    onChange={(e) => patchDraft(focus.id, { condition: e.target.value })}
                  >
                    <option>New</option>
                    <option>New with box</option>
                    <option>Open box</option>
                    <option>Used - Like New</option>
                    <option>Used - Good</option>
                  </select>
                </label>
                <label className="ds-field">
                  <span>Category</span>
                  <input
                    className="dropship-input"
                    value={draft.category}
                    onChange={(e) => patchDraft(focus.id, { category: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>Brand</span>
                  <input
                    className="dropship-input"
                    value={draft.brand}
                    placeholder="Unbranded / brand name"
                    onChange={(e) => patchDraft(focus.id, { brand: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>Description</span>
                  <textarea
                    className="dropship-input ds-textarea"
                    rows={5}
                    value={draft.description}
                    onChange={(e) => patchDraft(focus.id, { description: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>Returns note</span>
                  <input
                    className="dropship-input"
                    value={draft.returns_note}
                    onChange={(e) => patchDraft(focus.id, { returns_note: e.target.value })}
                  />
                </label>
                <div className="ds-field readonly">
                  <span>Shipping (CJ)</span>
                  <b>
                    {focusShip > 0
                      ? `${money(focusShip)}${shipQuoted ? '' : ' est.'}${
                          focus.freight_method ? ` · ${focus.freight_method}` : ''
                        }${focusDays ? ` · ${focusDays}` : ''}`
                      : 'Not quoted — Refresh quotes on browse'}
                  </b>
                </div>
                <div className="ds-field readonly">
                  <span>SKU</span>
                  <b>DS-… assigned on publish</b>
                </div>
              </div>
            ) : (
              <p className="dropship-muted">Select an item to edit.</p>
            )}
            <div className={`ds-banner ${verified ? 'ok' : 'info'}`}>
              <div>
                <strong>{verified ? 'Packing slip verified' : 'Ready to push eBay draft + website'}</strong>
                <p className="dropship-muted">
                  {verified
                    ? 'Blind shipping confirmed for Open Box Industries.'
                    : 'Tap Continue below. Next screen publishes. Live eBay (public listing) waits on packing-slip verify — draft does not.'}
                </p>
              </div>
              {!verified && onOpenSettings ? (
                <button type="button" className="dropship-btn outline" onClick={onOpenSettings}>
                  Live eBay checklist
                </button>
              ) : null}
            </div>
          </section>

          <section className="ds-panel ds-side-panel">
            <div className="ds-panel-label">Channels</div>
            <p className="dropship-muted ds-channel-help">
              Keep eBay + Website checked. Continue opens the Push screen — that is the publish button.
            </p>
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

        <div className="ds-dock sticky ds-review-dock">
          <div className="ds-dock-copy">
            <strong>Next step</strong>
            <span className="dropship-muted">
              Saves the draft, then opens Push (eBay draft + website).
            </span>
          </div>
          <div className="ds-dock-actions">
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy}
              onClick={() =>
                run('save later', () => stageSelected(channelList.length ? channelList : ['ebay']))
              }
            >
              Save for later
            </button>
            <button
              type="button"
              className="dropship-btn ds-primary"
              disabled={!!busy || !selectedIds.length || !channelList.length}
              onClick={() => run('push hub', () => stageSelected(channelList))}
            >
              Continue to Push →
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (step === 'done') {
    const packingOk = desk?.settings?.cj_blind_shipping_verified === !!1;
    return (
      <div className="ds-shop ds-done">
        <h2 className="ds-shop-title">Queued {lastPushed || 'items'} to the hub</h2>
        <p className="dropship-muted">
          Staged — nothing placed with CJ yet. Check <strong>Website</strong> below to list on
          openboxindustries.com. eBay draft works without packing-slip verify; active eBay needs the sample.
        </p>
        <HubPushPanel
          call={call}
          run={run}
          busy={busy}
          loadHub={loadHub}
          onChanged={onChanged}
          verified={packingOk}
        />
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
          Item = CJ buy. Ship/All-in = CJ freight band (min–max when CJ returns multiple methods). Every card on this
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
                    {item.ship_quoted || Number(item.shipping_cents) > 0 || Number(item.ship_min_cents) > 0 ? (
                      <>
                        Ship{' '}
                        {Number(item.ship_max_cents) > Number(item.ship_min_cents || item.quoted_ship_cents || item.shipping_cents || 0)
                          ? `${money(Number(item.ship_min_cents || item.quoted_ship_cents || item.shipping_cents || 0))}–${money(Number(item.ship_max_cents))}`
                          : money(item.quoted_ship_cents ?? item.shipping_cents ?? 0)}
                        {item.freight_method ? ` (${item.freight_method})` : ''}
                        {' · '}
                        All-in{' '}
                        {Number(item.all_in_max_cents) >
                        (item.item_cents ?? item.cost_cents ?? 0) +
                          (item.ship_min_cents ?? item.quoted_ship_cents ?? item.shipping_cents ?? 0)
                          ? `${money(
                              (item.item_cents ?? item.cost_cents ?? 0) +
                                (item.ship_min_cents ?? item.quoted_ship_cents ?? item.shipping_cents ?? 0),
                            )}–${money(Number(item.all_in_max_cents))}`
                          : money(
                              (item.item_cents ?? item.cost_cents ?? 0) +
                                (item.quoted_ship_cents ?? item.shipping_cents ?? 0),
                            )}
                      </>
                    ) : item.freight_error ? (
                      <>
                        Ship{' '}
                        {String(item.freight_error).includes('points')
                          ? 'paused (CJ points)'
                          : String(item.freight_error).includes('vid')
                            ? 'needs variant'
                            : 'unavailable'}{' '}
                        · All-in —
                      </>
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
        <div className="ds-staged-bar ds-hub-push">
          <span className="dropship-muted">Staged in hub: {hub.length || stagedCount}</span>
          <HubPushPanel
            call={call}
            run={run}
            busy={busy}
            loadHub={loadHub}
            onChanged={onChanged}
            verified={Boolean(desk?.settings?.cj_blind_shipping_verified)}
            selectionIds={hub.map((h) => h.id)}
          />
        </div>
      ) : null}

      {selectedIds.length > 0 ? (
        <div className="ds-dock sticky">
          <div className="ds-dock-copy">
            <strong>{selectedIds.length} selected</strong>
            <span className="dropship-muted"> · All-in ~{money(cjTotal)}</span>
            {estProfit > 0 ? <span className="dropship-muted"> · profit ~{money(estProfit)}</span> : null}
          </div>
          <button type="button" className="dropship-btn ds-primary" onClick={openReview}>
            Add to stores →
          </button>
        </div>
      ) : null}
    </div>
  );
}

function HubPushPanel({
  call,
  run,
  busy,
  loadHub,
  onChanged,
  verified,
  selectionIds,
}: {
  call: (action: string, body?: Record<string, unknown>) => Promise<any>;
  run: (label: string, fn: () => Promise<void>) => void;
  busy: string;
  loadHub: () => Promise<void>;
  onChanged: () => void;
  verified: boolean;
  selectionIds?: string[];
}) {
  const [ebayMode, setEbayMode] = useState<'none' | 'draft' | 'active'>('draft');
  const [website, setWebsite] = useState(!!1);
  const [note, setNote] = useState('');

  async function push() {
    let ids = selectionIds || [];
    if (!ids.length) {
      const hub = await call('list_hub', { status: 'staged', limit: 40 });
      ids = (hub.selections || hub.rows || []).map((r: { id: string }) => r.id);
    }
    if (!ids.length) {
      setNote('No staged hub items to push.');
      return;
    }
    const r = await call('push_hub', {
      selection_ids: ids,
      ebay_mode: ebayMode,
      website,
    });
    const bits = Array.isArray(r.results)
      ? r.results.slice(0, 5).map((row: any) => {
          if (!row.ok) return row.error || 'failed';
          if (row.ebay?.listingId) {
            const where =
              row.ebay?.ebayListingStatus === 'ENDED' || row.ebay?.mode === 'draft'
                ? 'Inactive'
                : 'Active';
            return `${row.sku} · eBay ${where} ${row.ebay.listingId}`;
          }
          const offer = row.ebay?.offerId || row.ebay?.offer_id;
          if (offer) return `${row.sku} · eBay offer ${offer}`;
          if (row.website) return `${row.sku} · website`;
          return row.sku;
        })
      : [];
    setNote(
      `Pushed ${r.pushed || 0}` +
        (r.failed ? ` · ${r.failed} failed` : '') +
        (bits.length ? `: ${bits.join(' · ')}` : ''),
    );
    await loadHub();
    onChanged();
  }

  return (
    <div className="ds-push-panel">
      <div className="ds-panel-label">Push from hub</div>
      <div className="ds-push-options">
        <label className="ds-channel-row">
          <span>eBay</span>
          <select
            className="dropship-input"
            value={ebayMode}
            disabled={!!busy}
            onChange={(e) => setEbayMode(e.target.value as 'none' | 'draft' | 'active')}
          >
            <option value="none">Don’t push eBay</option>
            <option value="draft">eBay Inactive (publish then end — visible on mobile)</option>
            <option value="active" disabled={!verified}>
              eBay Active live listing{!verified ? ' (needs packing slip verified)' : ''}
            </option>
          </select>
        </label>
        <p className="dropship-muted ds-push-hint">
          Draft/Inactive: Floor publishes briefly then ends the listing so it shows under Selling →
          <strong> Inactive</strong> (search DS-…). Mobile Drafts is a different folder and stays empty.
          Active stays live for buyers.
        </p>
        <label className="ds-channel-row on">
          <input
            type="checkbox"
            checked={website}
            disabled={!!busy}
            onChange={(e) => setWebsite(e.target.checked)}
          />
          <span className="ds-channel-copy">
            <strong>Website · openboxindustries.com</strong>
            <span className="dropship-muted">Store listing — does not need packing-slip verify</span>
          </span>
        </label>
      </div>
      <button
        type="button"
        className="dropship-btn ds-primary"
        disabled={!!busy || (ebayMode === 'none' && !website)}
        onClick={() => run('push channels', () => push())}
      >
        Push to {ebayMode !== 'none' ? 'eBay' : ''}{ebayMode !== 'none' && website ? ' + ' : ''}{website ? 'website' : ''}{ebayMode === 'none' && !website ? 'channels' : ''}
      </button>
      {note ? <p className="dropship-muted">{note}</p> : null}
    </div>
  );
}
