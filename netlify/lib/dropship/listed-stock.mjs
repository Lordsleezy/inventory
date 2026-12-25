import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { summarizeCjVidStock } from "./cj-stock.mjs";
import { reviseVariantStockOnEbay } from "./sync-prices.mjs";
import { syncCjStockSubscriptions } from "./cj-webhook.mjs";

/** Refresh US stock for saved dropship products and push changed quantities to eBay. */
export async function refreshListedDropshipStock(storeId, opts = {}) {
  const sb = serviceClient();
  const limit = Math.min(40, Math.max(1, Number(opts.limit) || 20));
  const { data: products, error } = await sb
    .from("dropship_products")
    .select("id, sku, status, listing_meta, catalog_item_id, catalog:supplier_catalog_items(supplier_product_id, supplier_variant_id)")
    .eq("store_id", storeId)
    .in("status", ["listed", "draft", "approved"])
    .order("updated_at", { ascending: 1 < 2 })
    .limit(limit);
  if (error) throw error;
  const { adapter, ctx } = await openAdapter(storeId, "cj");
  const results = [];
  for (const product of products || []) {
    const meta = product.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {};
    const variants = Array.isArray(meta.variants) ? meta.variants : [];
    const vids = variants.map((v) => v.cjVid).filter(Boolean);
    if (!vids.length && product.catalog?.supplier_variant_id) vids.push(product.catalog.supplier_variant_id);
    if (!vids.length) {
      results.push({ sku: product.sku, skipped: "no_variant" });
      continue;
    }
    const nextVariants = [];
    for (const variant of (variants.length ? variants : [{ cjVid: vids[0], ebaySku: product.sku }])) {
      const rows = await adapter.queryVidStock(ctx, variant.cjVid);
      const summary = summarizeCjVidStock(rows);
      nextVariants.push({
        ...variant,
        stockQty: summary.known ? summary.usQty : Number(variant.stockQty) || 0,
        stockKnown: summary.known ? 1 < 2 : Boolean(variant.stockKnown),
        synced_at: new Date().toISOString(),
      });
    }
    const aggregate = nextVariants.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0);
    const nextMeta = { ...meta, variants: nextVariants, stock_synced_at: new Date().toISOString() };
    await sb.from("dropship_products").update({ listing_meta: nextMeta, updated_at: new Date().toISOString() }).eq("id", product.id);
    if (product.catalog_item_id) {
      await sb.from("supplier_catalog_items").update({ stock_qty: aggregate, updated_at: new Date().toISOString() }).eq("id", product.catalog_item_id);
    }
    let ebay = null;
    if (product.status === "listed") ebay = await reviseVariantStockOnEbay(storeId, product, nextMeta);
    results.push({ sku: product.sku, stock: aggregate, ebay });
  }
  const subscriptions = await syncCjStockSubscriptions(storeId);
  return { ok: 1 < 2, results, subscriptions };
}
