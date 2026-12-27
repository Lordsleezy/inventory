import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

type CategoryOpt = { name: string; count: number };

type CatalogItem = {
  id: string;
  title: string;
  category?: string | null;
  image_url: string | null;
  cost_cents: number;
  stock_qty: number;
  selection?: { id: string } | null;
};

type Props = {
  call: (action: string, body?: Record<string, unknown>) => Promise<any>;
  money: (n: number) => string;
  busy: string;
  run: (label: string, fn: () => Promise<void>) => void;
  catalogCount: number;
  onChanged: () => void;
  onScreen: (screen: { title: string; backLabel: string; onBack: (() => void) | null }) => void;
};

export function CatalogBrowse({ call, money, busy, run, catalogCount, onChanged, onScreen }: Props) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [usOnly, setUsOnly] = useState(true);
  const [inStock, setInStock] = useState(false);
  const [under15, setUnder15] = useState(false);
  const [priceSort, setPriceSort] = useState(false);
  const [categories, setCategories] = useState<CategoryOpt[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(() => 1 > 2);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const showProducts = Boolean(category || search);

  const filters = {
    usOnly,
    inStock,
    maxCostCents: under15 ? 1500 : undefined,
    pricedOnly: true,
    maxShipDays: 14,
  };

  const loadCategories = useCallback(async () => {
    const result = await call('list_categories', filters);
    setCategories(result.categories || []);
  }, [call, usOnly, inStock, under15]);

  const loadProducts = useCallback(async (offset = 0) => {
    const result = await call('browse_catalog', {
      ...filters,
      q: search,
      category: category || undefined,
      limit: 48,
      offset,
    });
    const next = [...(result.items || [])] as CatalogItem[];
    setItems((current) => {
      const merged = offset > 0 ? [...current, ...next] : next;
      if (priceSort) merged.sort((a, b) => (a.cost_cents || 0) - (b.cost_cents || 0));
      return merged;
    });
    setTotal(result.total || next.length);
    setHasMore(Boolean(result.hasMore) || offset + next.length < (result.total || 0));
  }, [call, usOnly, inStock, under15, search, category, priceSort]);

  useEffect(() => {
    if (!showProducts) {
      void loadCategories().catch((err) => setNote(err instanceof Error ? err.message : String(err)));
      return;
    }
    void loadProducts().catch((err) => setNote(err instanceof Error ? err.message : String(err)));
  }, [showProducts, loadCategories, loadProducts, catalogCount]);

  useEffect(() => {
    if (category) {
      onScreen({
        title: category,
        backLabel: 'Catalog',
        onBack: () => {
          setCategory('');
          setSearch('');
          setQ('');
          setSelected({});
        },
      });
      return;
    }
    if (search) {
      onScreen({
        title: 'Search',
        backLabel: 'Catalog',
        onBack: () => {
          setSearch('');
          setQ('');
          setSelected({});
        },
      });
      return;
    }
    onScreen({ title: 'Catalog', backLabel: '', onBack: null });
  }, [category, search, onScreen]);

  const selectedIds = Object.keys(selected).filter((id) => selected[id]);

  useEffect(() => {
    const page = document.querySelector('.dropship-app');
    page?.classList.toggle('has-catalog-bulk', selectedIds.length > 0);
    return () => page?.classList.remove('has-catalog-bulk');
  }, [selectedIds.length]);

  function submitSearch() {
    setSearch(q.trim());
    setSelected({});
  }

  return (
    <div className={`ds-catalog${selectedIds.length ? ' has-bulk' : ''}`}>
      <form
        className="ds-catalog-search"
        onSubmit={(event) => {
          event.preventDefault();
          submitSearch();
        }}
      >
        <input
          className="dropship-input"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder={category ? 'Search in this category' : 'Search CJ products'}
          aria-label={category ? 'Search in this category' : 'Search CJ products'}
        />
      </form>

      <div className="ds-catalog-filters">
        <button type="button" className={usOnly ? 'on' : ''} onClick={() => setUsOnly((value) => !value)}>
          US warehouse
        </button>
        <button type="button" className={inStock ? 'on' : ''} onClick={() => setInStock((value) => !value)}>
          In stock
        </button>
        {showProducts ? (
          <button type="button" className={priceSort ? 'on' : ''} onClick={() => setPriceSort((value) => !value)}>
            Price
          </button>
        ) : (
          <button type="button" className={under15 ? 'on' : ''} onClick={() => setUnder15((value) => !value)}>
            Under $15
          </button>
        )}
      </div>

      {note ? <p className="dropship-error">{note}</p> : null}

      {catalogCount === 0 ? (
        <div className="ds-empty">
          <p className="dropship-muted">Catalog is empty. Import a US chunk from CJ.</p>
          <button
            type="button"
            className="dropship-btn"
            disabled={!!busy}
            onClick={() =>
              run('import catalog', async () => {
                await call('import_chunk', { maxPages: 8 });
                onChanged();
              })
            }
          >
            Import US catalog chunk
          </button>
        </div>
      ) : null}

      {catalogCount > 0 && !showProducts ? (
        <>
          <p className="ds-catalog-hint">Shop by category</p>
          <div className="ds-catalog-group">
            {categories.map((row) => (
              <button
                key={row.name}
                type="button"
                className="ds-catalog-line"
                onClick={() => {
                  setCategory(row.name);
                  setSelected({});
                }}
              >
                <span>
                  <strong>{row.name}</strong>
                  <small>{row.count} products</small>
                </span>
                <span aria-hidden>›</span>
              </button>
            ))}
            {!categories.length ? <p className="dropship-muted">No categories match these filters.</p> : null}
          </div>
        </>
      ) : null}

      {catalogCount > 0 && showProducts ? (
        <div className="ds-catalog-products">
          {items.map((item) => {
            const on = Boolean(selected[item.id]);
            return (
              <button
                key={item.id}
                type="button"
                className={`ds-catalog-pick ${on ? 'on' : ''}`}
                aria-pressed={on}
                onClick={() => setSelected((current) => ({ ...current, [item.id]: !current[item.id] }))}
              >
                <span className={`ds-catalog-check ${on ? 'on' : ''}`} aria-hidden>{on ? '✓' : ''}</span>
                {item.image_url ? <img src={item.image_url} alt="" /> : <span className="ds-catalog-photo" />}
                <span className="ds-catalog-copy">
                  <strong>{item.title}</strong>
                  <small>
                    {money(item.cost_cents || 0)} · {item.stock_qty > 0 ? `${item.stock_qty} left` : 'Stock unknown'}
                    {item.selection ? ' · Saved' : ''}
                  </small>
                </span>
              </button>
            );
          })}
          {!items.length ? <p className="dropship-muted">No products found.</p> : null}
          {total > items.length ? <p className="dropship-muted">{items.length} of {total}</p> : null}
          {hasMore ? (
            <button type="button" className="dropship-btn outline" onClick={() => void loadProducts(items.length)}>
              Show more
            </button>
          ) : null}
        </div>
      ) : null}

      {showProducts && selectedIds.length > 0
        ? createPortal(
            <div className="ds-catalog-bulk">
              <span>{selectedIds.length} selected</span>
              <button
                type="button"
                className="dropship-btn"
                disabled={!!busy || selectedIds.length === 0}
                onClick={() =>
                  run('save products', async () => {
                    await call('stage_hub', {
                      catalog_item_ids: selectedIds,
                      channels: ['ebay', 'website'],
                    });
                    setSelected({});
                    setNote(`${selectedIds.length} added to saved products`);
                    onChanged();
                    await loadProducts();
                  })
                }
              >
                Add to saved products
              </button>
              <button
                type="button"
                className="dropship-btn"
                disabled={!!busy || selectedIds.length === 0}
                onClick={() =>
                  run('list on eBay', async () => {
                    const batch = selectedIds.slice(0, 3);
                    const result = await call('list_catalog', { catalog_item_ids: batch });
                    const failed = Array.isArray(result.results)
                      ? result.results.filter((row: { ok?: boolean; error?: string }) => !row.ok)
                      : [];
                    const listed = Number(result.pushed) || 0;
                    setNote(
                      failed.length
                        ? `Listed ${listed}. Declined ${failed.length}: ${failed.slice(0, 3).map((row: { error?: string }) => row.error || 'declined').join('; ')}`
                        : `Listed ${listed} on eBay`,
                    );
                    setSelected({});
                    onChanged();
                    await loadProducts();
                  })
                }
              >
                List on eBay
              </button>
            </div>,
            document.querySelector('.app-mode-root') || document.body,
          )
        : null}
    </div>
  );
}
