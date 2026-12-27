import { serviceClient } from "../server.mjs";
import { importCatalogChunk } from "./catalog-import.mjs";
import { refreshListedDropshipStock } from "./listed-stock.mjs";

/**
 * Keep the CJ US catalog, saved-product stock, and eBay quantities current.
 * GitHub Actions was the old home for this, but those jobs skip when Actions
 * secrets are empty. Netlify already has the Supabase environment.
 */
export async function runDropshipLiveSync(opts = {}) {
  const sb = serviceClient();
  const { data: stores, error } = await sb.from("dropship_settings").select("store_id, enabled, paused").eq("enabled", true);
  if (error) throw error;
  const results = [];
  for (const settings of stores || []) {
    const storeId = settings.store_id;
    const row = { storeId };
    try {
      row.catalog = await importCatalogChunk(storeId, "cj", {
        maxPages: opts.maxPages || 6,
        pageSize: 50,
      });
    } catch (err) {
      row.catalogError = String(err?.message || err).slice(0, 240);
    }
    if (settings.paused) {
      row.stock = { skipped: "paused" };
      results.push(row);
      continue;
    }
    try {
      row.stock = await refreshListedDropshipStock(storeId, { limit: opts.stockLimit || 20 });
    } catch (err) {
      row.stockError = String(err?.message || err).slice(0, 240);
    }
    results.push(row);
  }
  return { ok: true, results };
}
