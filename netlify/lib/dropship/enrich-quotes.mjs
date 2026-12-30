/**
 * Pull real CJ freight + eBay active-listing comps onto catalog rows.
 * CJ list import has product price only; freight needs a variant id from product query.
 * Marketplace Insights (sold) is not granted — Browse active listings are the comps we can use.
 */
import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { ebayFetch } from "../ebay.mjs";
import { CJ_POINTS } from "./throttle.mjs";
import { effectiveCatalogStock } from "./types.mjs";

export const DEFAULT_FREIGHT_ZIP = "90210";

function floorMeta(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const floor = r._floor && typeof r._floor === "object" ? { ...r._floor } : {};
  return { raw: r, floor };
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.floor(a.length / 2)];
}

const QUERY_STOP = /\b(for|with|and|the|new|hot|sale|free|shipping|high|quality|wholesale|dropship|cj|cifbuy|tiktok|temu|tememu)\b/gi;

/** Short query from CJ title — drop supplier prefixes and packing noise. */
export function compQueryFromTitle(title) {
  return String(title || "")
    .replace(/[（(][^）)]*[）)]/g, " ")
    .replace(/[^\w\s-]/g, " ")
    .replace(QUERY_STOP, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word.length >= 3)
    .slice(0, 8)
    .join(" ");
}

export async function fetchEbayActiveComps(storeId, title, { limit = 40, sort = "" } = {}) {
  const q = compQueryFromTitle(title);
  if (q.length < 4) return { count: 0, median_cents: null, sample: [] };
  const filter = encodeURIComponent("buyingOptions:{FIXED_PRICE},conditions:{NEW}");
  const sortQ = sort ? `&sort=${encodeURIComponent(sort)}` : "";
  const json = await ebayFetch(
    storeId,
    "GET",
    `/buy/browse/v1/item_summary/search?q=${encodeURIComponent(q)}&limit=${Math.min(50, Math.max(1, limit))}&filter=${filter}${sortQ}`,
  );
  const items = json?.itemSummaries || [];
  const sample = items
    .filter((i) => String(i.seller?.username || "").toLowerCase() !== "ikonikdeals2026")
    .map((i) => {
      const itemCents = Math.round(Number(i.price?.value) * 100) || 0;
      const shipCents = Math.round(Number(i.shippingOptions?.[0]?.shippingCost?.value || 0) * 100) || 0;
      return {
        title: String(i.title || "").slice(0, 120),
        // Our listings ship free, so compare against what the other buyer pays.
        price_cents: itemCents > 0 ? itemCents + shipCents : null,
        item_cents: itemCents || null,
        shipping_cents: shipCents,
        condition: i.condition || null,
        url: i.itemWebUrl || null,
      };
    })
    .filter((s) => s.price_cents);
  return {
    count: sample.length,
    median_cents: median(sample.map((s) => s.price_cents)),
    sample: sample.slice(0, 50),
    query: q,
  };
}

/**
 * Enrich up to `limit` catalog rows with CJ freight and/or eBay comps.
 * Prefer ids from the current browse page. Skips rows refreshed in the last 12h unless force.
 */
export async function enrichCatalogQuotes(storeId, opts = {}) {
  const sb = serviceClient();
  const limit = Math.min(30, Math.max(1, Number(opts.limit) || 12));
  const force = Boolean(opts.force);
  // Freight first — comps are optional (slow / separate). Default off so Ship fills fast.
  const includeComps = opts.includeComps === !!1 || opts.comps === !!1;
  const zip = String(opts.zip || DEFAULT_FREIGHT_ZIP).replace(/\D/g, "").slice(0, 10) || DEFAULT_FREIGHT_ZIP;
  const ids = Array.isArray(opts.ids) ? opts.ids.filter(Boolean).slice(0, limit) : [];

  let query = sb
    .from("supplier_catalog_items")
    .select(
      "id, title, cost_cents, shipping_cents, supplier_product_id, supplier_variant_id, stock_qty, raw, ships_from_us",
    )
    .eq("store_id", storeId)
    .eq("ships_from_us", !!1)
    .gt("cost_cents", 0)
    .limit(limit);

  if (ids.length) query = query.in("id", ids);
  else query = query.or("shipping_cents.eq.0,shipping_cents.is.null").order("landed_cents", { ascending: !!1 });

  const { data: rows, error } = await query;
  if (error) throw error;

  const { adapter, ctx } = await openAdapter(storeId, "cj");
  if (!adapter?.enabled) return { ok: !!0, error: "adapter_disabled", enriched: 0 };

  const out = [];
  const staleBefore = Date.now() - 12 * 3600 * 1000;

  for (const row of rows || []) {
    const { raw, floor } = floorMeta(row.raw);
    const freightAt = floor.freight_at ? Date.parse(floor.freight_at) : 0;
    const compsAt = floor.comp_at ? Date.parse(floor.comp_at) : 0;
    const needFreight = force || !(Number(row.shipping_cents) > 0) || freightAt < staleBefore;
    const needComps =
      includeComps && (force || !floor.comp_median_cents || compsAt < staleBefore);

    if (!needFreight && !needComps) {
      out.push({ id: row.id, skipped: "fresh" });
      continue;
    }

    const patch = {};
    let vid = row.supplier_variant_id || floor.vid || null;
    let sku = raw.sku || null;

    try {
      let warehouseId = floor.warehouse_id || null;
      // FreightCalculate only needs vid. Skip product/query when we already have one —
      // calling getProduct on every card burns CJ points and often returns null at the
      // soft floor, which used to mark Ship unavailable even though CJ still quotes.
      const needDetail = !vid || (needFreight && force && !warehouseId);
      if (needDetail) {
        const detail = await adapter.getProduct(ctx, row.supplier_product_id, vid);
        if (!detail) {
          if (!vid) {
            floor.freight_error =
              ctx.queue && !ctx.queue.canSpend(CJ_POINTS.QUERY)
                ? "cj_points_budget"
                : "cj_product_unavailable";
            floor.freight_at = new Date().toISOString();
          }
        } else {
          if (detail.supplierVariantId) {
            vid = detail.supplierVariantId;
            floor.vid = vid;
            patch.supplier_variant_id = vid;
          }
          if (detail.costCents > 0) patch.cost_cents = detail.costCents;
          if (detail.shippingCents > 0) floor.product_shipping_cents = detail.shippingCents;
          if (detail.warehouseId) {
            warehouseId = detail.warehouseId;
            floor.warehouse_id = warehouseId;
          }
          // Only trust positive detail stock. Empty product/query inventory used to
          // overwrite good listV2 warehouseInventoryNum with 0 and blank the desk.
          if (Number(detail.stockQty) > 0) patch.stock_qty = Number(detail.stockQty);
          if (detail.weightOz != null) patch.weight_oz = detail.weightOz;
          if (detail.processingDays != null) patch.processing_days = detail.processingDays;
        }
      }

      // Restore list stock when column was zeroed by an older enrich pass.
      if (!(Number(patch.stock_qty) > 0)) {
        const restored = effectiveCatalogStock(row.stock_qty, raw);
        if (restored > 0 && restored !== Number(row.stock_qty)) patch.stock_qty = restored;
      }

      if (needFreight && vid) {
        const est = await adapter.shippingEstimate(ctx, {
          supplierVariantId: vid,
          supplierProductId: row.supplier_product_id,
          sku,
          warehouseId,
          quantity: 1,
          address: { country: "US", postal: zip },
          fallbackShippingCents: null,
        });
        let ship = Number(est?.shippingCents) || 0;
        let method = est?.method || null;
        if (!(ship > 0) && Number(floor.product_shipping_cents) > 0) {
          ship = Number(floor.product_shipping_cents);
          method = method || "listed";
        }
        if (ship > 0) {
          const shipMin = Number(est?.shipMinCents) > 0 ? Number(est.shipMinCents) : ship;
          const shipMax = Number(est?.shipMaxCents) > 0 ? Number(est.shipMaxCents) : shipMin;
          patch.shipping_cents = shipMin;
          // Columns added in 20261231122000 — also mirrored on raw._floor for older DBs.
          patch.ship_min_cents = shipMin;
          patch.ship_max_cents = shipMax;
          floor.freight_cents = shipMin;
          floor.freight_min_cents = shipMin;
          floor.freight_max_cents = shipMax;
          floor.freight_method = method;
          floor.freight_method_max = est?.methodMax || method;
          floor.freight_zip = zip;
          floor.freight_at = new Date().toISOString();
          floor.freight_options = Array.isArray(est?.options)
            ? est.options.slice(0, 20).map((o) => ({
                cents: o.cents,
                days: o.days,
                method: o.method,
              }))
            : undefined;
          const days =
            Number(est?.daysMin) > 0
              ? Number(est.daysMin)
              : Number(est?.daysMax) > 0
                ? Number(est.daysMax)
                : null;
          if (days != null) {
            floor.freight_days = days;
            floor.freight_days_min = Number(est?.daysMin) || days;
            floor.freight_days_max = Number(est?.daysMax) || days;
            // Prefer live logistic aging over stale list deliveryCycle.
            patch.processing_days = days;
          }
          delete floor.freight_error;
        } else {
          floor.freight_error = est?.error || "cj_freight_zero";
          floor.freight_at = new Date().toISOString();
        }
      } else if (needFreight && !vid) {
        floor.freight_error = floor.freight_error || "vid_missing";
        floor.freight_at = new Date().toISOString();
      }

      if (needComps) {
        try {
          const comps = await fetchEbayActiveComps(storeId, row.title);
          floor.comp_median_cents = comps.median_cents;
          floor.comp_count = comps.count;
          floor.comp_query = comps.query;
          floor.comp_sample = comps.sample;
          floor.comp_at = new Date().toISOString();
          delete floor.comp_error;
        } catch (err) {
          floor.comp_error = String(err?.message || err).slice(0, 200);
          floor.comp_at = new Date().toISOString();
        }
      }

      patch.raw = { ...raw, _floor: floor };
      patch.updated_at = new Date().toISOString();
      let uerr = (await sb.from("supplier_catalog_items").update(patch).eq("id", row.id)).error;
      if (uerr && /ship_min_cents|ship_max_cents/i.test(uerr.message || "")) {
        const { ship_min_cents: _a, ship_max_cents: _b, ...legacy } = patch;
        uerr = (await sb.from("supplier_catalog_items").update(legacy).eq("id", row.id)).error;
      }
      if (uerr) throw uerr;
      out.push({
        id: row.id,
        shipping_cents: patch.shipping_cents ?? row.shipping_cents,
        ship_min_cents: floor.freight_min_cents ?? patch.ship_min_cents ?? null,
        ship_max_cents: floor.freight_max_cents ?? patch.ship_max_cents ?? null,
        cost_cents: patch.cost_cents ?? row.cost_cents,
        processing_days: patch.processing_days ?? row.processing_days ?? floor.freight_days ?? null,
        freight_days: floor.freight_days ?? null,
        comp_median_cents: floor.comp_median_cents ?? null,
        freight_method: floor.freight_method ?? null,
        freight_error: floor.freight_error ?? null,
      });
    } catch (err) {
      out.push({ id: row.id, error: String(err?.message || err).slice(0, 240) });
    }
  }

  return {
    ok: !!1,
    enriched: out.filter((r) => !r.error && !r.skipped).length,
    zip,
    results: out,
  };
}
