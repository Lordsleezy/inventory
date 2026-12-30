import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { ebayFetch } from "../ebay.mjs";
import { ebayInventoryQuantityBody } from "../channel-qty-sync.mjs";
import { suggestPriceCents, DEFAULT_HUNTER } from "./hunter.mjs";
import { enqueueDropshipAlert } from "./alerts.mjs";
import { decideEbayVariantStockPush, effectiveCatalogStock } from "./types.mjs";
import { buildCjVariationPlan } from "./cj-variants.mjs";
import { summarizeCjVidStock } from "./cj-stock.mjs";
import { capDropshipEbayQuantity } from "./listing-quantity.mjs";

/**
 * Pull live CJ item + freight band for listed/draft DS products.
 * Auto-raises sell price when all-in (using ship max) goes up.
 * Auto-lower only when settings.auto_lower_on_cost_drop is true.
 * Also refreshes every variant's stock (+ eBay inventory qty) and listing_meta costs.
 */
export async function syncDropshipPrices(storeId, opts = {}) {
  const sb = serviceClient();
  const { data: settingsRow } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  const rules = { ...DEFAULT_HUNTER, ...(settingsRow?.settings || {}) };
  const autoLower = rules.auto_lower_on_cost_drop === true || rules.auto_lower_on_cost_drop === 1;
  const limit = Math.min(40, Number(opts.limit) || 20);
  const zipClean = String(opts.zip || "90210").replace(/\D/g, "").slice(0, 10) || "90210";

  let query = sb
    .from("dropship_products")
    .select("*, catalog:supplier_catalog_items(*)")
    .eq("store_id", storeId)
    .in("status", ["listed", "draft", "approved"])
    .order("updated_at", { ascending: false })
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
      const cjProduct = detail.raw?.product || null;
      const sizeAspectName =
        product.listing_meta?.sizeAspectName ||
        (/\bring/i.test(`${product.title || ""} ${cat.title || ""}`) ? "Ring Size" : "Size");
      const plan = buildCjVariationPlan(cjProduct || {}, {
        baseSku: product.sku,
        sizeAspectName,
      });

      // Prefer /product/stock/queryByVid US sellable qty over product/query inventories.
      if (typeof adapter.queryVidStock === "function" && plan.variants.length) {
        for (const v of plan.variants) {
          if (!v.cjVid) continue;
          try {
            const rows = await adapter.queryVidStock(ctx, v.cjVid);
            const summary = summarizeCjVidStock(rows);
            if (summary.known) {
              v.stockQty = summary.usQty;
              v.stockKnown = true;
              v.usQty = summary.usQty;
              v.cnQty = summary.cnQty;
            }
          } catch {
            /* keep plan stock from product/query */
          }
        }
      } else if (typeof adapter.liveStock === "function" && !plan.variants.length) {
        try {
          const live = await adapter.liveStock(
            ctx,
            cat.supplier_product_id,
            cat.supplier_variant_id || detail.supplierVariantId,
          );
          if (live && live.stockUnknown !== true && live.usQty != null) {
            detail.stockQty = Number(live.usQty) || 0;
            detail.shipsFromUs = !!live.shipsFromUs;
          }
        } catch {
          /* keep detail */
        }
      }

      const primaryVid =
        plan.variants.find((v) => String(v.cjVid) === String(cat.supplier_variant_id))?.cjVid ||
        plan.variants.find((v) => v.stockQty > 0)?.cjVid ||
        detail.supplierVariantId ||
        cat.supplier_variant_id;

      const est = await adapter.shippingEstimate(ctx, {
        supplierVariantId: primaryVid || detail.supplierVariantId || cat.supplier_variant_id,
        supplierProductId: cat.supplier_product_id,
        warehouseId: detail.warehouseId || cat.warehouse_id,
        quantity: 1,
        address: { country: "US", postal: zipClean },
      });

      // Parent sell price from primary (or cheapest in-stock) variant cost + ship max.
      const variantCosts = plan.variants.length
        ? plan.variants.map((v) => v.costCents).filter((c) => c > 0)
        : [Number(detail.costCents) || 0];
      const cost =
        (primaryVid && plan.variants.find((v) => v.cjVid === String(primaryVid))?.costCents) ||
        Number(detail.costCents) ||
        (variantCosts.length ? Math.min(...variantCosts) : 0) ||
        Number(product.cost_cents) ||
        0;
      const shipMin = Number(est?.shipMinCents) || Number(est?.shippingCents) || Number(product.ship_min_cents) || 0;
      const shipMax = Number(est?.shipMaxCents) || shipMin;
      const channel = product.channel === "website" ? "website" : "ebay";
      const suggested = suggestPriceCents(cost + shipMax, channel, rules) || product.price_cents;
      let nextPrice = Number(product.price_cents) || suggested;
      let priceAction = "hold";
      const compMedian = Number(cat?.raw?._floor?.comp_median_cents) || 0;
      // List price comes from the eBay comparable median. A cost-based raise
      // must not push a live listing back above that median.
      if (suggested > nextPrice && compMedian > 0 && suggested <= compMedian && nextPrice < compMedian) {
        nextPrice = Math.min(suggested, compMedian);
        priceAction = "raise";
      } else if (autoLower && suggested < nextPrice && suggested > 0) {
        nextPrice = suggested;
        priceAction = "lower";
      }

      const aggregateStock = plan.variants.length
        ? plan.variants.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0)
        : Number(detail.stockQty) > 0
          ? Number(detail.stockQty)
          : effectiveCatalogStock(cat.stock_qty, cat.raw);

      const now = new Date().toISOString();
      const prevMeta = product.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {};
      const nextMeta = {
        ...prevMeta,
        sizeAspectName,
        isVariation: plan.isVariation || !!prevMeta.isVariation,
        inventoryItemGroupKey: prevMeta.inventoryItemGroupKey || (plan.isVariation ? plan.inventoryItemGroupKey : null),
        variesBy: plan.isVariation ? plan.variesBy : prevMeta.variesBy || [],
        variants: ((prevMeta.variants || []).length ? prevMeta.variants : plan.variants).map((v) => {
          const live = plan.variants.find((p) => String(p.cjVid || "") === String(v.cjVid || ""));
          const known = live ? live.stockKnown === true : v.stockKnown === true;
          return {
            ebaySku: v.ebaySku || live?.ebaySku,
            cjVid: v.cjVid || live?.cjVid,
            cjVariantSku: v.cjVariantSku || live?.cjVariantSku || null,
            color: v.color ?? live?.color ?? null,
            size: v.size ?? live?.size ?? null,
            key: v.key || live?.key || null,
            costCents: Number(live?.costCents) || Number(v.costCents) || 0,
            stockQty: known ? Number(live?.stockQty ?? v.stockQty) || 0 : Number(v.stockQty) || 0,
            stockKnown: known,
            image: v.image || live?.image || null,
            synced_at: now,
          };
        }),
        stock_synced_at: now,
        updated_at: now,
      };

      await sb
        .from("supplier_catalog_items")
        .update({
          cost_cents: cost,
          shipping_cents: shipMin,
          ship_min_cents: shipMin,
          ship_max_cents: shipMax,
          // product/query stock is often empty — never clobber list warehouse stock with 0.
          stock_qty:
            aggregateStock > 0
              ? aggregateStock
              : Number(detail.stockQty) > 0
                ? Number(detail.stockQty)
                : effectiveCatalogStock(cat.stock_qty, cat.raw),
          supplier_variant_id: primaryVid || cat.supplier_variant_id,
          updated_at: now,
        })
        .eq("id", cat.id);

      const productPatch = {
        cost_cents: cost,
        shipping_cents: shipMin,
        ship_min_cents: shipMin,
        ship_max_cents: shipMax,
        price_cents: nextPrice,
        listing_meta: nextMeta,
        last_cost_sync_at: now,
        last_price_sync_at: priceAction === "hold" ? product.last_price_sync_at : now,
        updated_at: now,
      };
      let { error: productErr } = await sb.from("dropship_products").update(productPatch).eq("id", product.id);
      if (productErr && /listing_meta/i.test(productErr.message || "")) {
        const { listing_meta: _omit, ...withoutMeta } = productPatch;
        ({ error: productErr } = await sb.from("dropship_products").update(withoutMeta).eq("id", product.id));
      }
      if (productErr) throw productErr;

      if (priceAction !== "hold") {
        await reviseChannelPrice(storeId, product, nextPrice);
      }

      const catalogStock = effectiveCatalogStock(cat.stock_qty, cat.raw);
      // Push known variant stock (including zeros). If list warehouse is an
      // explicit 0, zero eBay — never keep stale Active qty. Only keep prior
      // when inventories are unknown (query omitted them) and list isn't zero.
      const decision = decideEbayVariantStockPush({
        variants: nextMeta.variants,
        catalogRaw: cat.raw,
      });
      let pushMeta = nextMeta;
      if (decision.forceZero) {
        pushMeta = {
          ...nextMeta,
          variants: (nextMeta.variants || []).map((v) => ({
            ...v,
            stockQty: 0,
            stockKnown: true,
          })),
        };
      }
      const websiteQty = decision.push
        ? Number(decision.aggregateStock) || 0
        : catalogStock;
      if (websiteQty >= 0) {
        await sb
          .from("units")
          .update({ qty_on_hand: Math.max(0, websiteQty), updated_at: now })
          .eq("store_id", storeId)
          .eq("sku", product.sku)
          .eq("fulfillment_override", "dropship");
      }

      const stockPush = decision.push
        ? await reviseVariantStockOnEbay(storeId, product, pushMeta)
        : { updated: 0, skipped: decision.reason };
      if (decision.forceZero && pushMeta !== nextMeta) {
        await sb
          .from("dropship_products")
          .update({ listing_meta: pushMeta, updated_at: now })
          .eq("id", product.id);
      }

      out.push({
        sku: product.sku,
        cost,
        shipMin,
        shipMax,
        price_cents: nextPrice,
        priceAction,
        variantCount: nextMeta.variants?.length || 0,
        aggregateStock: decision.aggregateStock ?? aggregateStock,
        stockPush,
        stockDecision: decision.reason,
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
      delete body.inventoryItemGroupKey;
      // Keep identity: PUT body must match offer type.
      if (offer.inventoryItemGroupKey) {
        body.inventoryItemGroupKey = offer.inventoryItemGroupKey;
      } else if (offer.sku) {
        body.sku = offer.sku;
      }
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

/**
 * eBay quantity targets for a dropship product.
 * Variation listings keep one inventory SKU per CJ variant.
 * A single listing is published as the parent DS SKU, even when CJ has several variants.
 */
export function ebayQuantityTargets(product, listingMeta) {
  return uncappedEbayQuantityTargets(product, listingMeta).map((target) => ({
    ...target,
    stockQty: capDropshipEbayQuantity(target.stockQty),
  }));
}

function uncappedEbayQuantityTargets(product, listingMeta) {
  const meta = listingMeta && typeof listingMeta === "object" ? listingMeta : {};
  const variants = Array.isArray(meta.variants) ? meta.variants : [];
  const variation = Boolean(meta.isVariation || meta.inventoryItemGroupKey);
  if (variation) {
    return variants
      .filter((v) => v?.ebaySku)
      .map((v) => ({
        ebaySku: String(v.ebaySku),
        offerId: v.offerId || null,
        stockQty: Math.max(0, Math.trunc(Number(v.stockQty) || 0)),
      }));
  }
  const aggregate = variants.length
    ? variants.reduce((sum, v) => sum + (Math.max(0, Math.trunc(Number(v.stockQty) || 0))), 0)
    : Math.max(0, Math.trunc(Number(meta.aggregateStock) || 0));
  if (!product?.sku) return [];
  return [{
    ebaySku: String(product.sku),
    offerId: product.ebay_offer_id || null,
    stockQty: aggregate,
  }];
}

/**
 * Push CJ stock onto the eBay inventory items and offers that are actually published.
 * Updates quantity only. Does not republish an ended offer.
 */
export async function reviseVariantStockOnEbay(storeId, product, listingMeta) {
  const { listingsHeldForOrders } = await import("./order-cap.mjs");
  const held = await listingsHeldForOrders(storeId);
  const sourceMeta = held
    ? {
        ...(listingMeta || {}),
        variants: (Array.isArray(listingMeta?.variants) ? listingMeta.variants : []).map((variant) => ({
          ...variant,
          stockQty: 0,
        })),
        aggregateStock: 0,
      }
    : listingMeta;
  const targets = ebayQuantityTargets(product, sourceMeta);
  if (!targets.length) return { updated: 0 };
  let updated = 0;
  const errors = [];
  const quantities = [];
  for (const target of targets) {
    const ebaySku = target.ebaySku;
    const qty = Math.max(0, Math.trunc(Number(target.stockQty) || 0));
    try {
      const inv = await ebayFetch(storeId, "GET", `/sell/inventory/v1/inventory_item/${encodeURIComponent(ebaySku)}`);
      const currentInv = inv?.availability?.shipToLocationAvailability;
      const distributionsMatch = !Array.isArray(currentInv?.availabilityDistributions) ||
        currentInv.availabilityDistributions.every((d) => Number(d.quantity) === qty);
      if (target.offerId && currentInv?.quantity === qty && distributionsMatch) {
        const currentOffer = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer/${target.offerId}`);
        if (String(currentOffer?.status || "").toUpperCase() === "PUBLISHED" && currentOffer?.availableQuantity === qty) {
          updated += 1;
          quantities.push({
            ebaySku,
            qty,
            offerQty: currentOffer.availableQuantity,
            listingStatus: currentOffer?.listing?.listingStatus || currentOffer?.status || null,
            offerId: target.offerId,
          });
          continue;
        }
      }
      await ebayFetch(
        storeId,
        "PUT",
        `/sell/inventory/v1/inventory_item/${encodeURIComponent(ebaySku)}`,
        ebayInventoryQuantityBody(inv, qty),
      );
      let offerId = target.offerId;
      if (!offerId) {
        const found = await ebayFetch(
          storeId,
          "GET",
          `/sell/inventory/v1/offer?sku=${encodeURIComponent(ebaySku)}&marketplace_id=EBAY_US`,
        ).catch(() => null);
        offerId = found?.offers?.[0]?.offerId || null;
      }
      let offerQty = null;
      let listingStatus = null;
      if (offerId) {
        const offer = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer/${offerId}`);
        listingStatus = offer?.listing?.listingStatus || offer?.status || null;
        if (String(offer?.status || "").toUpperCase() === "PUBLISHED") {
          // Variation offers omit inventoryItemGroupKey on GET. A full offer PUT
          // then fails with missing variation specifics. Quantity-only bulk update
          // leaves the live variation listing intact.
          await ebayFetch(storeId, "POST", "/sell/inventory/v1/bulk_update_price_quantity", {
            requests: [{
              sku: ebaySku,
              shipToLocationAvailability: { quantity: qty },
              offers: [{ offerId, availableQuantity: qty }],
            }],
          });
          const fresh = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer/${offerId}`);
          offerQty = fresh?.availableQuantity ?? null;
          listingStatus = fresh?.listing?.listingStatus || fresh?.status || listingStatus;
        } else {
          throw new Error(`offer_not_published:${offer?.status || "unknown"}`);
        }
      } else {
        throw new Error("no_ebay_offer");
      }
      updated += 1;
      quantities.push({ ebaySku, qty, offerQty, listingStatus, offerId });
    } catch (err) {
      errors.push({ ebaySku, error: String(err?.message || err).slice(0, 160) });
    }
  }
  if (errors.length) {
    await enqueueDropshipAlert(
      storeId,
      product.sku,
      `Variant stock sync partial: ${updated} ok, ${errors.length} failed`,
      { kind_detail: "variant_stock_sync", errors: errors.slice(0, 8) },
    );
  }
  return { updated, errors: errors.length, errorDetails: errors.slice(0, 8), quantities };
}

/** Force one (or all) variant qty to 0 on eBay after CJ warehouse OOS. */
export async function zeroDropshipEbayStock(storeId, product, { ebaySku = null } = {}) {
  const prev = product?.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {};
  const variants = Array.isArray(prev.variants) ? prev.variants : [];
  const variation = Boolean(prev.isVariation || prev.inventoryItemGroupKey);
  const nextVariants = variants.length
    ? variants.map((v) => {
        if (variation && ebaySku && v.ebaySku !== ebaySku) return v;
        return { ...v, stockQty: 0, stockKnown: true };
      })
    : [{ ebaySku: ebaySku || product.sku, stockQty: 0, stockKnown: true }];
  const listingMeta = { ...prev, variants: nextVariants, stock_synced_at: new Date().toISOString() };
  const pushed = await reviseVariantStockOnEbay(storeId, product, listingMeta);
  const sb = serviceClient();
  await sb
    .from("dropship_products")
    .update({ listing_meta: listingMeta, updated_at: new Date().toISOString() })
    .eq("id", product.id);
  return pushed;
}
