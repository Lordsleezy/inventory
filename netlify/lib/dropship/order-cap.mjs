import { serviceClient } from "../server.mjs";
import { enqueueDropshipAlert } from "./alerts.mjs";

const OPEN_STATUSES = [
  "awaiting_place",
  "placing",
  "awaiting_payment",
  "placed",
  "paused",
  "failed",
];

export function orderPauseLimit(settings) {
  const raw = Number(settings?.settings?.order_pause_at ?? settings?.order_pause_at ?? 3);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 3;
}

async function openOrderCount(sb, storeId) {
  const { count, error } = await sb
    .from("dropship_orders")
    .select("id", { count: "exact", head: true })
    .eq("store_id", storeId)
    .in("status", OPEN_STATUSES);
  if (error) throw error;
  return count || 0;
}

async function setListingsHeld(sb, storeId, held) {
  const { data } = await sb.from("dropship_settings").select("settings").eq("store_id", storeId).maybeSingle();
  const next = { ...(data?.settings || {}), listings_held_for_orders: held };
  const { error } = await sb
    .from("dropship_settings")
    .update({ settings: next, updated_at: new Date().toISOString() })
    .eq("store_id", storeId);
  if (error) throw error;
}

async function zeroListedDropshipStock(storeId) {
  const sb = serviceClient();
  const { data: products, error } = await sb
    .from("dropship_products")
    .select("id, sku, status, listing_meta, ebay_offer_id")
    .eq("store_id", storeId)
    .eq("status", "listed");
  if (error) throw error;
  const results = [];
  for (const product of products || []) {
    try {
      const { zeroDropshipEbayStock } = await import("./sync-prices.mjs");
      const pushed = await zeroDropshipEbayStock(storeId, product);
      results.push({ sku: product.sku, ok: true, pushed });
    } catch (err) {
      results.push({ sku: product.sku, ok: false, error: String(err?.message || err).slice(0, 160) });
    }
  }
  return results;
}

/** Hold live dropship listings at quantity 0 once the open-order cap is reached. */
export async function syncOrderCap(storeId) {
  const sb = serviceClient();
  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  if (!settings?.enabled) return { skipped: "off" };
  const open = await openOrderCount(sb, storeId);
  const limit = orderPauseLimit(settings);
  const held = settings.settings?.listings_held_for_orders === true;
  if (open >= limit && !held) {
    const zeroed = await zeroListedDropshipStock(storeId);
    await setListingsHeld(sb, storeId, true);
    await enqueueDropshipAlert(storeId, "DS-", `Paused dropship listings after ${open} open orders.`, {
      kind_detail: "order_cap_hold",
      open,
      limit,
    });
    return { held: true, open, limit, zeroed };
  }
  if (open === 0 && held) {
    await setListingsHeld(sb, storeId, false);
    const { refreshListedDropshipStock } = await import("./listed-stock.mjs");
    const restored = await refreshListedDropshipStock(storeId, { limit: 40, skipSubscriptions: true });
    await enqueueDropshipAlert(storeId, "DS-", "Restored dropship listing quantities after the open orders were fulfilled.", {
      kind_detail: "order_cap_release",
    });
    return { held: false, open, limit, restored: restored.results?.length || 0 };
  }
  if (held) {
    await zeroListedDropshipStock(storeId);
    return { held: true, open, limit, kept: true };
  }
  return { held: false, open, limit };
}

export async function listingsHeldForOrders(storeId) {
  const sb = serviceClient();
  const { data } = await sb.from("dropship_settings").select("settings").eq("store_id", storeId).maybeSingle();
  return data?.settings?.listings_held_for_orders === true;
}
