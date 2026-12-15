import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { ebayFetch } from "../ebay.mjs";
import { suggestPriceCents, DEFAULT_HUNTER } from "./hunter.mjs";
import { enqueueDropshipAlert } from "./alerts.mjs";
import { effectiveCatalogStock } from "./types.mjs";

/**
 * Pull live CJ item + freight band for listed/draft DS products.
 * Auto-raises sell price when all-in (using ship max) goes up.
 * Auto-lower only when settings.auto_lower_on_cost_drop is true.
 */
export async function syncDropshipPrices(storeId, opts = {}) {
  const sb = serviceClient();
  const { data: settingsRow } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  const rules = { ...DEFAULT_HUNTER, ...(settingsRow?.settings || {}) };
  const autoLower = rules.auto_lower_on_cost_drop === true || rules.auto_lower_on_cost_drop === 1;
  const limit = Math.min(40, Number(opts.limit) || 20);
  const zip = String(opts.zip || "90210").replace(/\D/g, "").slice(0, 10) || "90210";

  let query = sb
    .from("dropship_products")
    .select("*, catalog:supplier_catalog_items(*)")
    .eq("store_id", storeId)
    .in("status", ["listed", "draft", "approved"])
    .order("updated_at", { ascending: true })
    .limit(limit);
  if (opts.product_id) query = query.eq("id", opts.product_id);

  const { data: products, error } = await query;
  if (error) throw error;

  const { adapter, ctx } = await openAdapter(storeId, "cj");
  const out = [];

  for (const product of products || []) {
    const cat = product.catalog;
    if (!cat?.supplier_product_id) {
      out.push({ sku: product.sku, skipped: "no_catalog" });
      continue;
    }
    try {
      const detail = await adapter.getProduct(ctx, cat.supplier_product_id, cat.supplier_variant_id);
      if (!detail) {
        out.push({ sku: product.sku, error: "cj_unavailable" });
        continue;
      }
      const est = await adapter.shippingEstimate(ctx, {
        supplierVariantId: detail.supplierVariantId || cat.supplier_variant_id,
        warehouseId: detail.warehouseId || cat.warehouse_id,
        quantity: 1,
        address: { country: "US", postal: zip },
      });
      const cost = Number(detail.costCents) || Number(product.cost_cents) || 0;
      const shipMin = Number(est?.shipMinCents) || Number(est?.shippingCents) || Number(product.ship_min_cents) || 0;
      const shipMax = Number(est?.shipMaxCents) || shipMin;
      const channel = product.channel === "website" ? "website" : "ebay";
      const suggested = suggestPriceCents(cost + shipMax, channel, rules) || product.price_cents;
      let nextPrice = Number(product.price_cents) || suggested;
      let priceAction = "hold";
      if (suggested > nextPrice) {
        nextPrice = suggested;
        priceAction = "raise";
      } else if (autoLower && suggested < nextPrice && suggested > 0) {
        nextPrice = suggested;
        priceAction = "lower";
      }

      const now = new Date().toISOString();
      await sb
        .from("supplier_catalog_items")
        .update({
          cost_cents: cost,
          shipping_cents: shipMin,
          ship_min_cents: shipMin,
          ship_max_cents: shipMax,
          // product/query stock is often empty — never clobber list warehouse stock with 0.
          stock_qty:
            Number(detail.stockQty) > 0
              ? Number(detail.stockQty)
              : effectiveCatalogStock(cat.stock_qty, cat.raw),
          updated_at: now,
        })
        .eq("id", cat.id);

      await sb
        .from("dropship_products")
        .update({
          cost_cents: cost,
          shipping_cents: shipMin,
          ship_min_cents: shipMin,
          ship_max_cents: shipMax,
          price_cents: nextPrice,
          last_cost_sync_at: now,
          last_price_sync_at: priceAction === "hold" ? product.last_price_sync_at : now,
          updated_at: now,
        })
        .eq("id", product.id);

      if (priceAction !== "hold") {
        await reviseChannelPrice(storeId, product, nextPrice);
      }

      out.push({
        sku: product.sku,
        cost,
        shipMin,
        shipMax,
        price_cents: nextPrice,
        priceAction,
      });
    } catch (err) {
      out.push({ sku: product.sku, error: String(err?.message || err).slice(0, 180) });
    }
  }

  return { ok: true, synced: out.filter((r) => !r.error && !r.skipped).length, results: out, autoLower };
}

async function reviseChannelPrice(storeId, product, priceCents) {
  const sb = serviceClient();
  const dollars = (priceCents / 100).toFixed(2);
  if (product.ebay_offer_id) {
    try {
      const offer = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer/${product.ebay_offer_id}`);
      const body = { ...offer, pricingSummary: { price: { value: dollars, currency: "USD" } } };
      delete body.offerId;
      delete body.sku;
      await ebayFetch(storeId, "PUT", `/sell/inventory/v1/offer/${product.ebay_offer_id}`, body);
    } catch (err) {
      await enqueueDropshipAlert(storeId, product.sku, `eBay price revise failed: ${err.message}`, {
        kind_detail: "price_revise_failed",
      });
    }
  }
  await sb
    .from("units")
    .update({ ask_cents: priceCents, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("sku", product.sku);
  await sb
    .from("listings")
    .update({ price_cents: priceCents })
    .eq("store_id", storeId)
    .eq("sku", product.sku)
    .in("channel", ["ebay", "website"]);
}
