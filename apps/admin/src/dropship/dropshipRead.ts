import type { SupabaseClient } from '@supabase/supabase-js';

function effectiveCatalogStock(stockQty: unknown, raw: unknown) {
  const col = Number(stockQty);
  if (Number.isFinite(col) && col > 0) return Math.trunc(col);
  if (!raw || typeof raw !== 'object') return 0;
  let best = 0;
  for (const key of ['warehouseInventoryNum', 'totalVerifiedInventory', 'inventoryNum'] as const) {
    const n = Number((raw as Record<string, unknown>)[key]);
    if (Number.isFinite(n) && n > best) best = Math.trunc(n);
  }
  return best;
}

type CatalogFilters = {
  q?: string;
  offset?: number;
  limit?: number;
  usOnly?: boolean;
  pricedOnly?: boolean;
  category?: string;
  inStock?: boolean;
  maxCostCents?: number;
  maxShipDays?: number;
};

function flag(value: unknown, fallback: boolean) {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 'true' || value === 1;
}

function categoriesFrom(rows: Array<{ category?: string | null }>) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = String(row.category || '').trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
}

/** Read-only dropship data when the functions host cannot reach Supabase. */
export async function readDropshipFallback(
  client: SupabaseClient,
  action: string,
  body: Record<string, unknown> = {},
) {
  if (action === 'desk') {
    const { data, error } = await client.rpc('portal_dropship_desk');
    if (error) throw new Error(error.message);
    return data;
  }

  if (action === 'list_categories') {
    const rows: Array<{ category?: string | null }> = [];
    for (let from = 0; from < 20000; from += 1000) {
      let query = client
        .from('supplier_catalog_items')
        .select('category')
        .not('category', 'is', null)
        .gt('cost_cents', 0)
        .range(from, from + 999);
      if (flag(body.usOnly, true)) query = query.eq('ships_from_us', true);
      if (flag(body.inStock, false)) query = query.gt('stock_qty', 0);
      const maxCost = body.maxCostCents != null ? Number(body.maxCostCents) : null;
      if (maxCost != null && Number.isFinite(maxCost)) query = query.lte('cost_cents', maxCost);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return { categories: categoriesFrom(rows) };
  }

  if (action === 'browse_catalog') {
    const filters = body as CatalogFilters;
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 40));
    const offset = Math.max(0, Number(filters.offset) || 0);
    const maxShipDays = Math.min(14, Math.max(1, Number(filters.maxShipDays ?? 14) || 14));
    let query = client
      .from('supplier_catalog_items')
      .select(
        'id, supplier, supplier_product_id, title, brand, category, image_url, cost_cents, shipping_cents, landed_cents, ships_from_us, processing_days, stock_qty, raw',
        { count: 'exact' },
      )
      .lte('processing_days', maxShipDays)
      .order('landed_cents', { ascending: true })
      .range(offset, offset + limit - 1);
    if (flag(filters.usOnly, true)) query = query.eq('ships_from_us', true);
    if (flag(filters.pricedOnly, true)) query = query.gt('cost_cents', 0);
    if (filters.category) query = query.eq('category', String(filters.category));
    if (flag(filters.inStock, false)) query = query.gt('stock_qty', 0);
    const maxCost = filters.maxCostCents != null ? Number(filters.maxCostCents) : null;
    if (maxCost != null && Number.isFinite(maxCost)) query = query.lte('cost_cents', maxCost);
    const q = String(filters.q || '').trim().replace(/[%_]/g, '');
    if (q) query = query.ilike('title', `%${q}%`);
    const { data, error, count } = await query;
    if (error) throw new Error(error.message);
    const items = (data || []).map((row) => {
      const { raw: _raw, ...publicRow } = row;
      return {
        ...publicRow,
        item_cents: row.cost_cents,
        stock_qty: effectiveCatalogStock(row.stock_qty, row.raw),
      };
    });
    return {
      items,
      total: count ?? items.length,
      limit,
      offset,
      hasMore: offset + items.length < (count ?? 0),
    };
  }

  if (action === 'stage_hub') {
    const ids = Array.isArray(body.catalog_item_ids) ? body.catalog_item_ids.map(String) : [];
    if (!ids.length) throw new Error('catalog_item_ids_required');
    const channels = Array.isArray(body.channels) && body.channels.length ? body.channels.map(String) : ['ebay'];
    const { data: settings, error: settingsError } = await client
      .from('dropship_settings')
      .select('store_id')
      .limit(1)
      .maybeSingle();
    if (settingsError) throw new Error(settingsError.message);
    if (!settings?.store_id) throw new Error('store_required');
    const { data: existing, error: existingError } = await client
      .from('dropship_hub_selections')
      .select('catalog_item_id, status')
      .in('catalog_item_id', ids);
    if (existingError) throw new Error(existingError.message);
    const locked = new Set(
      (existing || [])
        .filter((row) => row.status === 'published' || row.status === 'ready')
        .map((row) => row.catalog_item_id),
    );
    const fresh = ids.filter((id) => !locked.has(id));
    if (fresh.length) {
      const now = new Date().toISOString();
      const { error } = await client.from('dropship_hub_selections').upsert(
        fresh.map((id) => ({
          store_id: settings.store_id,
          catalog_item_id: id,
          channels,
          status: 'staged',
          updated_at: now,
        })),
        { onConflict: 'store_id,catalog_item_id' },
      );
      if (error) throw new Error(error.message);
    }
    return { ok: true, staged: fresh.length };
  }

  if (action === 'list_orders') {
    const { data, error } = await client
      .from('dropship_orders')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(80);
    if (error) throw new Error(error.message);
    return { orders: data || [] };
  }

  return null;
}
