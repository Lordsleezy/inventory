import { useCallback, useEffect, useState } from 'react';

type CatalogItem = {
  id: string;
  title: string;
  image_url: string | null;
  cost_cents: number;
  shipping_cents: number;
  landed_cents: number;
  ships_from_us: boolean;
  stock_qty: number;
  processing_days: number | null;
  ebay_ok: boolean;
  ebay_skip: string | null;
  suggested_price_cents: number | null;
  profit_cents: number | null;
  selection: { id: string; channels: string[]; status: string } | null;
};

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

const CHANNELS: Array<{ id: string; label: string; hint?: string }> = [
  { id: 'ebay', label: 'eBay' },
  { id: 'website', label: 'Website' },
  { id: 'tiktok', label: 'TikTok', hint: 'stage only' },
  { id: 'amazon', label: 'Amazon', hint: 'stage only' },
  { id: 'etsy', label: 'Etsy', hint: 'stage only' },
];

type Props = {
  call: (action: string, body?: Record<string, unknown>) => Promise<any>;
  money: (n: number) => string;
  busy: string;
  run: (label: string, fn: () => Promise<void>) => void;
  catalogCount: number;
  stagedCount: number;
  onChanged: () => void;
};

export function BrowseHub({ call, money, busy, run, catalogCount, stagedCount, onChanged }: Props) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [channels, setChannels] = useState<Record<string, boolean>>({ ebay: !!1 });
  const [hub, setHub] = useState<HubRow[]>([]);
  const [loaded, setLoaded] = useState(!!0);

  const loadBrowse = useCallback(
    async (nextOffset = 0, query = q) => {
      const r = await call('browse_catalog', { q: query, offset: nextOffset, limit: 40, usOnly: !!1 });
      setItems(r.items || []);
      setTotal(r.total || 0);
      setOffset(nextOffset);
      setLoaded(!!1);
    },
    [call, q],
  );

  const loadHub = useCallback(async () => {
    const r = await call('list_hub', { status: 'staged' });
    setHub(r.selections || []);
  }, [call]);

  useEffect(() => {
    if (catalogCount > 0) {
      void loadBrowse(0).catch(() => undefined);
    }
    void loadHub().catch(() => undefined);
  }, [catalogCount, loadBrowse, loadHub]);

  const selectedIds = Object.keys(selected).filter((id) => selected[id]);
  const channelList = CHANNELS.map((c) => c.id).filter((id) => channels[id]);

  const toggleAllVisible = (on: boolean) => {
    const next = { ...selected };
    for (const item of items) next[item.id] = on;
    setSelected(next);
  };

  return (
    <div className="dropship-browse">
      <p className="dropship-muted">
        Browse CJ stock, check products, check marketplaces, then <b>Save to hub</b>. No publish and no supplier
        orders yet — infrastructure only.
      </p>

      {catalogCount <= 0 ? (
        <div className="dropship-actions col">
          <p className="dropship-muted">Catalog is empty. Import a US chunk from CJ (uses API points, not wallet).</p>
          <button
            type="button"
            className="dropship-btn"
            disabled={!!busy}
            onClick={() =>
              run('import catalog', async () => {
                await call('import_chunk', { maxPages: 5 });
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
          <div className="dropship-browse-bar">
            <input
              className="dropship-input"
              placeholder="Search title…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadBrowse(0, q);
              }}
            />
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy}
              onClick={() => run('search', () => loadBrowse(0, q))}
            >
              Search
            </button>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy}
              onClick={() =>
                run('more catalog', async () => {
                  await call('import_chunk', { maxPages: 3 });
                  onChanged();
                  await loadBrowse(0, q);
                })
              }
            >
              Import more
            </button>
          </div>

          <div className="dropship-browse-bar">
            <button type="button" className="dropship-btn outline" onClick={() => toggleAllVisible(!!1)}>
              Check page
            </button>
            <button type="button" className="dropship-btn outline" onClick={() => toggleAllVisible(!!0)}>
              Clear
            </button>
            <span className="dropship-muted">
              {selectedIds.length} selected · {total} in catalog
              {loaded ? '' : ''}
            </span>
          </div>

          <div className="dropship-browse-grid">
            {items.map((item) => {
              const checked = Boolean(selected[item.id] || item.selection);
              return (
                <label key={item.id} className={`dropship-card ${checked ? 'on' : ''}`}>
                  <div className="dropship-card-top">
                    <input
                      type="checkbox"
                      checked={Boolean(selected[item.id])}
                      onChange={(e) => setSelected((s) => ({ ...s, [item.id]: e.target.checked }))}
                    />
                    {item.image_url ? (
                      <img src={item.image_url} alt="" className="dropship-card-img" loading="lazy" />
                    ) : (
                      <div className="dropship-card-img empty" />
                    )}
                  </div>
                  <div className="dropship-card-title">{item.title}</div>
                  <div className="dropship-muted">
                    Landed {money(item.landed_cents)} · stock {item.stock_qty}
                    {item.suggested_price_cents != null ? ` · ask ${money(item.suggested_price_cents)}` : ''}
                  </div>
                  {!item.ebay_ok ? <div className="dropship-card-warn">{item.ebay_skip}</div> : null}
                  {item.selection ? (
                    <div className="dropship-muted">In hub: {(item.selection.channels || []).join(', ')}</div>
                  ) : null}
                </label>
              );
            })}
          </div>

          <div className="dropship-browse-bar">
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy || offset <= 0}
              onClick={() => run('prev', () => loadBrowse(Math.max(0, offset - 40), q))}
            >
              Prev
            </button>
            <button
              type="button"
              className="dropship-btn outline"
              disabled={!!busy || offset + items.length >= total}
              onClick={() => run('next', () => loadBrowse(offset + 40, q))}
            >
              Next
            </button>
          </div>

          <div className="dropship-channels">
            <div className="dropship-list-title">Marketplaces for selection</div>
            {CHANNELS.map((ch) => (
              <label key={ch.id} className="dropship-check">
                <input
                  type="checkbox"
                  checked={Boolean(channels[ch.id])}
                  onChange={(e) => setChannels((c) => ({ ...c, [ch.id]: e.target.checked }))}
                />
                <span>
                  {ch.label}
                  {ch.hint ? <span className="dropship-muted"> · {ch.hint}</span> : null}
                </span>
              </label>
            ))}
          </div>

          <div className="dropship-actions">
            <button
              type="button"
              className="dropship-btn"
              disabled={!!busy || !selectedIds.length || !channelList.length}
              onClick={() =>
                run('save hub', async () => {
                  await call('stage_hub', { catalog_item_ids: selectedIds, channels: channelList });
                  setSelected({});
                  await loadHub();
                  await loadBrowse(offset, q);
                  onChanged();
                })
              }
            >
              Save {selectedIds.length || ''} to hub
            </button>
          </div>
        </>
      )}

      <div className="dropship-hub-list">
        <div className="dropship-list-title">Staged in hub ({hub.length || stagedCount})</div>
        {!hub.length ? <p className="dropship-muted">Nothing staged yet.</p> : null}
        {hub.map((row) => (
          <div key={row.id} className="dropship-list-row">
            <div>
              <div className="dropship-list-title">{row.catalog?.title || row.catalog_item_id}</div>
              <div className="dropship-muted">
                {(row.channels || []).join(', ')}
                {row.catalog?.landed_cents != null ? ` · landed ${money(row.catalog.landed_cents)}` : ''}
              </div>
            </div>
            <button
              type="button"
              className="dropship-btn outline danger"
              disabled={!!busy}
              onClick={() =>
                run('remove hub', async () => {
                  await call('remove_hub', { selection_ids: [row.id] });
                  await loadHub();
                  onChanged();
                })
              }
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
