import { floorCloud, stripCostFromUnit, webDerivativePath } from '@floor/cloud';
import {
  ONLINE_ORDER_RESERVED_MESSAGE,
  isOnlineOrderHeld,
  type OnlineOrderHold,
} from './onlineHold';

export type RegisterUnit = {
  sku: string;
  title: string;
  brand: string | null;
  model: string | null;
  category: string | null;
  condition: string | null;
  askCents: number | null;
  state: string;
  qtyOnHand: number;
  photoUrl: string | null;
};

export {
  ONLINE_ORDER_RESERVED_MESSAGE,
  isOnlineOrderHeld,
  type OnlineOrderHold,
} from './onlineHold';

/**
 * Ask the server whether this SKU is reserved for an open online order.
 * Fails open (not held) if the RPC is missing or errors — register must keep working.
 */
export async function fetchOnlineOrderHold(skuOrQuery: string): Promise<OnlineOrderHold> {
  const q = skuOrQuery.trim();
  if (!q) return { held: false };
  try {
    const { data, error } = await floorCloud().rpc('portal_register_online_hold', { p_sku: q });
    if (error || data == null) return { held: false };
    const row = data as Record<string, unknown>;
    return {
      held: row.held === true,
      sku: typeof row.sku === 'string' ? row.sku : undefined,
      orderNo: typeof row.order_no === 'string' ? row.order_no : null,
      channel: typeof row.channel === 'string' ? row.channel : null,
      fulfillment: typeof row.fulfillment === 'string' ? row.fulfillment : null,
    };
  } catch {
    return { held: false };
  }
}

/** Alert + return true when the SKU must not be added to the register ticket. */
export async function denyOnlineOrderReserved(skuOrQuery: string): Promise<boolean> {
  const hold = await fetchOnlineOrderHold(skuOrQuery);
  if (!isOnlineOrderHeld(hold)) return false;
  window.alert(ONLINE_ORDER_RESERVED_MESSAGE);
  return true;
}

const BASE_COLUMNS = 'sku, title, brand, model, category, condition, ask_cents, state';
const SELECT = `${BASE_COLUMNS}, qty_on_hand`;

function toUnit(row: Record<string, unknown>): RegisterUnit {
  const clean = stripCostFromUnit(row);
  const qty = row.qty_on_hand;
  // Missing qty (legacy one-of-ones) means 1. Explicit 0 is out of stock — never sell it.
  const qtyOnHand = typeof qty === 'number' ? qty : 1;
  return {
    sku: String(clean.sku ?? ''),
    title: String(clean.title ?? ''),
    brand: clean.brand ? String(clean.brand) : null,
    model: clean.model ? String(clean.model) : null,
    category: clean.category ? String(clean.category) : null,
    condition: clean.condition ? String(clean.condition) : null,
    askCents: typeof clean.ask_cents === 'number' ? clean.ask_cents : null,
    state: String(clean.state ?? 'available'),
    qtyOnHand,
    photoUrl: null,
  };
}

function inStock(unit: RegisterUnit): boolean {
  return unit.state === 'available' && unit.qtyOnHand > 0;
}

function escapeIlike(value: string): string {
  return value.replace(/[%_,]/g, c => `\\${c}`);
}

/** Lightweight warm list — never pull thousands of rows (freezes phones). */
export async function loadAvailableUnits(limit = 80): Promise<RegisterUnit[]> {
  const sb = floorCloud();
  const first = await sb
    .from('units_pos')
    .select(SELECT)
    .eq('state', 'available')
    .gt('qty_on_hand', 0)
    .order('sku', { ascending: false })
    .limit(limit);
  if (!first.error) return (first.data ?? []).map(row => toUnit(row as Record<string, unknown>)).filter(inStock);
  const fallback = await sb
    .from('units_pos')
    .select(BASE_COLUMNS)
    .eq('state', 'available')
    .gt('qty_on_hand', 0)
    .order('sku', { ascending: false })
    .limit(limit);
  if (fallback.error) throw fallback.error;
  return (fallback.data ?? []).map(row => toUnit(row as Record<string, unknown>)).filter(inStock);
}

/** Server-side search for scan / typeahead. Prefer exact SKU, then ilike. */
export async function queryAvailableUnits(query: string, limit = 16): Promise<RegisterUnit[]> {
  const q = query.trim();
  if (!q) return [];
  const sb = floorCloud();

  // Retired barcode stickers remain usable after a stock merge. Alias lookup is
  // server scoped to the signed-in store and returns the current canonical SKU.
  let canonical = q;
  const alias = await sb.rpc('portal_resolve_stock_sku', { p_sku: q });
  if (!alias.error && typeof alias.data === 'string') canonical = alias.data;

  const exact = await sb
    .from('units_pos')
    .select(SELECT)
    .eq('state', 'available')
    .gt('qty_on_hand', 0)
    .eq('sku', canonical)
    .maybeSingle();
  if (!exact.error && exact.data) {
    const unit = toUnit(exact.data as Record<string, unknown>);
    return inStock(unit) ? [unit] : [];
  }

  if (exact.error) {
    const exactFallback = await sb
      .from('units_pos')
      .select(BASE_COLUMNS)
      .eq('state', 'available')
      .gt('qty_on_hand', 0)
      .eq('sku', canonical)
      .maybeSingle();
    if (!exactFallback.error && exactFallback.data) {
      const unit = toUnit(exactFallback.data as Record<string, unknown>);
      return inStock(unit) ? [unit] : [];
    }
  }

  const pattern = `%${escapeIlike(q)}%`;
  const fuzzy = await sb
    .from('units_pos')
    .select(SELECT)
    .eq('state', 'available')
    .gt('qty_on_hand', 0)
    .or(`sku.ilike.${pattern},title.ilike.${pattern},brand.ilike.${pattern},model.ilike.${pattern},upc.ilike.${pattern}`)
    .order('sku', { ascending: false })
    .limit(limit);
  if (!fuzzy.error) return (fuzzy.data ?? []).map(row => toUnit(row as Record<string, unknown>)).filter(inStock);

  const fuzzyFallback = await sb
    .from('units_pos')
    .select(BASE_COLUMNS)
    .eq('state', 'available')
    .gt('qty_on_hand', 0)
    .or(`sku.ilike.${pattern},title.ilike.${pattern},brand.ilike.${pattern},model.ilike.${pattern}`)
    .order('sku', { ascending: false })
    .limit(limit);
  if (fuzzyFallback.error) throw fuzzyFallback.error;
  return (fuzzyFallback.data ?? []).map(row => toUnit(row as Record<string, unknown>)).filter(inStock);
}

/** Local filter kept for any already-loaded rows (Refresh warm list). */
export function searchUnits(units: RegisterUnit[], query: string): RegisterUnit[] {
  const q = query.trim().toLowerCase();
  const rows = units.filter(inStock);
  if (!q) return rows;
  return rows.filter(u =>
    [u.sku, u.title, u.brand, u.model, u.category].some(v => String(v || '').toLowerCase().includes(q)));
}

const thumbCache = new Map<string, string | null>();

export async function unitThumbUrl(sku: string): Promise<string | null> {
  if (thumbCache.has(sku)) return thumbCache.get(sku) ?? null;
  try {
    const sb = floorCloud();
    const { data } = await sb
      .from('photos')
      .select('path, is_primary')
      .eq('sku', sku)
      .order('is_primary', { ascending: false })
      .limit(1)
      .maybeSingle();
    const path = data?.path ? String(data.path) : '';
    if (!path) {
      thumbCache.set(sku, null);
      return null;
    }
    let signed = await sb.storage.from('unit-photos').createSignedUrl(webDerivativePath(path, 400), 3600);
    if (!signed.data?.signedUrl) signed = await sb.storage.from('unit-photos').createSignedUrl(path, 3600);
    const url = signed.data?.signedUrl ?? null;
    thumbCache.set(sku, url);
    return url;
  } catch {
    thumbCache.set(sku, null);
    return null;
  }
}
