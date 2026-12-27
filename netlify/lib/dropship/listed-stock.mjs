import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { summarizeCjVidStock } from "./cj-stock.mjs";
import { buildCjVariationPlan } from "./cj-variants.mjs";
import { reviseVariantStockOnEbay } from "./sync-prices.mjs";
import { syncCjStockSubscriptions } from "./cj-webhook.mjs";

async function liveVariantRows(adapter, ctx, product, meta) {
  const prior = Array.isArray(meta.variants) ? meta.variants : [];
  const catalog = product.catalog || {};
  let plan = null;
  // Live listings already have a saved variant mapping; refreshing stock does
  // not require fetching the full product again.
  const hasSavedMapping = product.status === "listed" && prior.length > 0 && prior.every((v) => v.cjVid);
  if (!hasSavedMapping && catalog.supplier_product_id && typeof adapter.getProduct === "function") {
    try {
      const detail = await adapter.getProduct(ctx, catalog.supplier_product_id, catalog.supplier_variant_id);
      plan = buildCjVariationPlan(detail?.raw?.product || {}, { baseSku: product.sku });
    } catch {
      plan = null;
    }
  }
  const source = plan?.variants?.length
    ? plan.variants
    : prior.length
      ? prior
      : catalog.supplier_variant_id
        ? [{ cjVid: catalog.supplier_variant_id, ebaySku: product.sku }]
        : [];
  const isVariation = Boolean(plan ? plan.isVariation : meta.isVariation || meta.inventoryItemGroupKey);
  let productStock = null;
  if (source.length > 1 && catalog.supplier_product_id && typeof adapter.queryProductStock === "function") {
    productStock = await adapter.queryProductStock(ctx, catalog.supplier_product_id);
  }
  const nextVariants = [];
  for (const variant of source) {
    const priorHit = prior.find((row) => String(row.cjVid || "") === String(variant.cjVid || ""));
    let summary = { known: false, usQty: 0 };
    if (variant.cjVid && typeof adapter.queryVidStock === "function") {
      const bulkRows = productStock?.get(String(variant.cjVid));
      const rows = bulkRows || await adapter.queryVidStock(ctx, variant.cjVid);
      summary = summarizeCjVidStock(rows);
    }
    nextVariants.push({
      ...(priorHit || {}),
      ebaySku: isVariation ? priorHit?.ebaySku || variant.ebaySku || null : product.sku,
      cjVid: variant.cjVid || priorHit?.cjVid || null,
      cjVariantSku: variant.cjVariantSku || priorHit?.cjVariantSku || null,
      color: variant.color ?? priorHit?.color ?? null,
      size: variant.size ?? priorHit?.size ?? null,
      key: variant.key || priorHit?.key || null,
      costCents: Number(variant.costCents) || Number(priorHit?.costCents) || 0,
      image: variant.image || priorHit?.image || null,
      offerId: priorHit?.offerId || variant.offerId || null,
      stockQty: summary.known ? summary.usQty : Number(priorHit?.stockQty ?? variant.stockQty) || 0,
      stockKnown: summary.known ? true : Boolean(priorHit?.stockKnown),
      synced_at: new Date().toISOString(),
    });
  }
  return { variants: nextVariants, isVariation, plan };
}

/** Refresh US stock for saved dropship products and push changed quantities to live eBay listings. */
export async function refreshListedDropshipStock(storeId, opts = {}) {
  const sb = serviceClient();
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 20));
  const baseQuery = () => sb
    .from("dropship_products")
    .select("id, sku, status, ebay_offer_id, listing_meta, catalog_item_id, catalog:supplier_catalog_items(supplier_product_id, supplier_variant_id)")
    .eq("store_id", storeId)
    .order("updated_at", { ascending: true });
  let products = [];
  if (opts.product_id || opts.sku) {
    let query = baseQuery().in("status", ["listed", "draft", "approved"]).limit(limit);
    if (opts.product_id) query = query.eq("id", opts.product_id);
    if (opts.sku) query = query.eq("sku", opts.sku);
    const { data, error } = await query;
    if (error) throw error;
    products = data || [];
  } else {
    // Live listings take priority over saved products that are not on eBay.
    const listed = await baseQuery().eq("status", "listed").limit(limit);
    if (listed.error) throw listed.error;
    products = listed.data || [];
    if (products.length < limit) {
      const saved = await baseQuery().in("status", ["draft", "approved"]).limit(limit - products.length);
      if (saved.error) throw saved.error;
      products.push(...(saved.data || []));
    }
  }
  const { adapter, ctx } = await openAdapter(storeId, "cj");
  const results = [];
  const started = Date.now();
  for (const product of products || []) {
    if (opts.timeBudgetMs && Date.now() - started >= opts.timeBudgetMs) {
      results.push({ sku: product.sku, skipped: "time_budget" });
      break;
    }
    const meta = product.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {};
    const live = await liveVariantRows(adapter, ctx, product, meta);
    if (!live.variants.length) {
      results.push({ sku: product.sku, skipped: "no_variant" });
      continue;
    }
    const aggregate = live.variants.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0);
    const nextMeta = {
      ...meta,
      isVariation: live.isVariation,
      inventoryItemGroupKey: live.isVariation
        ? meta.inventoryItemGroupKey || live.plan?.inventoryItemGroupKey || null
        : null,
      variants: live.variants,
      stock_synced_at: new Date().toISOString(),
    };
    await sb.from("dropship_products").update({ listing_meta: nextMeta, updated_at: new Date().toISOString() }).eq("id", product.id);
    if (product.catalog_item_id) {
      await sb.from("supplier_catalog_items").update({ stock_qty: aggregate, updated_at: new Date().toISOString() }).eq("id", product.catalog_item_id);
    }
    let ebay = null;
    if (product.status === "listed") ebay = await reviseVariantStockOnEbay(storeId, product, nextMeta);
    results.push({ sku: product.sku, stock: aggregate, ebay });
  }
  const subscriptions = opts.skipSubscriptions ? null : await syncCjStockSubscriptions(storeId);
  return { ok: true, results, subscriptions };
}
