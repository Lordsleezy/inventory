/**
 * Twice-daily autopilot: tracking pulls + health.
 * Catalog import and hourly stock refresh run on Netlify dropship-live-sync.
 * Ships no-op when DROPSHIP master switch is off.
 */
import { serviceClient, json } from "../lib/server.mjs";
import { netlifyHandler } from "../lib/floor-log.mjs";
import { isNetlifyScheduleEvent } from "../lib/schedule.mjs";
import { pullTrackingAndUpload, recomputeHealth } from "../lib/dropship/autopilot.mjs";
import { checkKeepAlive } from "../lib/dropship/alerts.mjs";
import { syncDropshipPrices } from "../lib/dropship/sync-prices.mjs";
import { refreshListedDropshipStock } from "../lib/dropship/listed-stock.mjs";

async function handle(event) {
  if (!isNetlifyScheduleEvent(event) && event.httpMethod && event.httpMethod !== "POST") {
    return json(405, { error: "method" });
  }
  const sb = serviceClient();
  const { data: stores } = await sb.from("dropship_settings").select("*").eq("enabled", true);
  const results = [];
  for (const settings of stores || []) {
    const storeId = settings.store_id;
    if (settings.paused) {
      results.push({ storeId, skipped: "paused" });
      continue;
    }
    const { data: open } = await sb
      .from("dropship_orders")
      .select("id")
      .eq("store_id", storeId)
      .in("status", ["placed", "tracking"])
      .limit(30);
    for (const o of open || []) {
      try {
        results.push({ storeId, orderId: o.id, ...(await pullTrackingAndUpload(storeId, o.id)) });
      } catch (err) {
        results.push({ storeId, orderId: o.id, error: err.message });
      }
    }
    try {
      // Continuous CJ → Floor/eBay stock + price refresh for every variant.
      const priceSync = await syncDropshipPrices(storeId, { limit: 15 });
      results.push({ storeId, priceSync: { synced: priceSync.synced, results: priceSync.results?.slice(0, 8) } });
    } catch (err) {
      results.push({ storeId, priceSyncError: err.message });
    }
    try {
      const stock = await refreshListedDropshipStock(storeId, { limit: 20 });
      results.push({ storeId, stock: { ok: stock.ok, subscriptions: stock.subscriptions } });
    } catch (err) {
      results.push({ storeId, stockError: err.message });
    }
    try {
      const { syncOrderCap } = await import("../lib/dropship/order-cap.mjs");
      results.push({ storeId, orderCap: await syncOrderCap(storeId) });
    } catch (err) {
      results.push({ storeId, orderCapError: err.message });
    }
    try {
      await recomputeHealth(storeId);
      await checkKeepAlive(storeId, settings);
    } catch (err) {
      results.push({ storeId, healthError: err.message });
    }
  }
  return json(200, { ok: true, results });
}

export default netlifyHandler("dropship-autopilot", handle);
