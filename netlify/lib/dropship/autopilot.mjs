import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { enqueueDropshipAlert, checkKeepAlive } from "./alerts.mjs";
import { isDropshipSku, parseDropshipSku } from "./types.mjs";
import { resolveCjVariantFromEbaySku } from "./cj-variants.mjs";
import { pickCredibleLogistic } from "./cj-stock.mjs";

/**
 * Order autopilot for DS- sales.
 * First 10 orders: require manual Place order.
 * Never auto-cancel or refund. Fail closed on missing blind-shipping / address / stock / balance.
 */
export async function syncDropshipSale(storeId, sale) {
  const sku = String(sale?.sku || "");
  if (!isDropshipSku(sku)) return { skipped: true, reason: "not_ds" };

  const sb = serviceClient();
  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  if (!settings?.enabled) return { skipped: true, reason: "off" };

  const existing = await sb
    .from("dropship_orders")
    .select("id")
    .eq("store_id", storeId)
    .eq("channel_order_id", String(sale.channel_order_id || sale.order_id || ""))
    .eq("sku", sku)
    .maybeSingle();
  if (existing.data) return { skipped: true, reason: "already_tracked" };

  let product = (
    await sb
      .from("dropship_products")
      .select("*, catalog:supplier_catalog_items(*)")
      .eq("store_id", storeId)
      .eq("sku", sku)
      .maybeSingle()
  ).data;
  // Variation line SKUs (DS-00001-Gold2-13) map back to parent DS-00001 product.
  if (!product) {
    const parsed = parseDropshipSku(sku);
    if (parsed?.baseSku && parsed.baseSku !== sku) {
      product = (
        await sb
          .from("dropship_products")
          .select("*, catalog:supplier_catalog_items(*)")
          .eq("store_id", storeId)
          .eq("sku", parsed.baseSku)
          .maybeSingle()
      ).data;
    }
  }

  const handlingDays = Number(product?.handling_days || 5);
  const deadline = new Date(Date.now() + handlingDays * 86400_000);

  const { data: order, error } = await sb
    .from("dropship_orders")
    .insert({
      store_id: storeId,
      dropship_product_id: product?.id || null,
      sku,
      channel: sale.channel || "ebay",
      channel_order_id: String(sale.channel_order_id || sale.order_id || ""),
      sale_id: sale.sale_id || null,
      status: "awaiting_place",
      supplier: product?.catalog?.supplier || "cj",
      buyer_name: sale.buyer_name || null,
      ship_address: sale.ship_address || null,
      handling_deadline_at: deadline.toISOString(),
      raw: sale,
    })
    .select("*")
    .single();
  if (error) throw error;

  await enqueueDropshipAlert(storeId, sku, `New dropship order ${order.id} — awaiting place.`, {
    kind_detail: "new_order",
    order_id: order.id,
  });

  try {
    const { syncOrderCap } = await import("./order-cap.mjs");
    await syncOrderCap(storeId);
  } catch (err) {
    await enqueueDropshipAlert(storeId, sku, `Order cap check failed: ${String(err?.message || err).slice(0, 140)}`, {
      kind_detail: "order_cap_failed",
      order_id: order.id,
    });
  }

  if ((settings.manual_place_remaining ?? 0) <= 0 && !settings.settings?.force_manual_place) {
    return placeSupplierOrder(storeId, order.id, { autopilot: true });
  }
  return { ok: true, orderId: order.id, needsManualPlace: true };
}

export async function placeSupplierOrder(storeId, orderId, opts = {}) {
  const sb = serviceClient();
  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  if (!settings?.enabled) throw new Error("dropship_off");
  if (settings.paused) throw new Error(`dropship_paused:${settings.pause_reason || ""}`);

  const { data: order } = await sb
    .from("dropship_orders")
    .select("*")
    .eq("id", orderId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (!order) throw new Error("order_not_found");
  if (!["awaiting_place", "paused", "failed"].includes(order.status)) {
    throw new Error(`bad_status:${order.status}`);
  }

  const rules = settings.settings || {};

  const addr = order.ship_address || {};
  if (!addr.line1 || !addr.city || !addr.region || !addr.postal || !addr.name) {
    return pauseOrder(order, "bad_address");
  }

  const { data: product } = await sb
    .from("dropship_products")
    .select("*, catalog:supplier_catalog_items(*)")
    .eq("id", order.dropship_product_id)
    .maybeSingle();
  const cat = product?.catalog;
  const allowChinaEarly =
    rules.allow_china_fulfillment === true ||
    rules.allow_china_fulfillment === 1 ||
    opts.allowChinaFulfillment === true ||
    opts.forceSampleBuy === true;
  if (!cat?.ships_from_us && !allowChinaEarly) return pauseOrder(order, "not_us_warehouse");

  const listingMeta =
    product?.listing_meta ||
    product?.catalog?.raw?.dropshipListingMeta ||
    null;
  const mapped = resolveCjVariantFromEbaySku(order.sku, listingMeta);
  const supplierVariantId =
    mapped?.cjVid || cat.supplier_variant_id || null;
  const supplierVariantSku =
    mapped?.cjVariantSku || cat.raw?.variant?.sku || cat.raw?.sku || undefined;

  const supplier = order.supplier || cat.supplier || "cj";
  const { adapter, ctx } = await openAdapter(storeId, supplier);

  // Live stock via queryByVid when available — US sellable only unless China is gated on.
  const stock = await adapter.liveStock(ctx, cat.supplier_product_id, supplierVariantId);
  const stockUnknown = stock.stockUnknown || stock.inStock == null;
  const usQty = stock.usQty != null ? Number(stock.usQty) : stock.shipsFromUs ? Number(stock.stockQty) || 0 : 0;
  const cnQty = Number(stock.cnQty) || 0;
  const allowChina =
    rules.allow_china_fulfillment === true ||
    rules.allow_china_fulfillment === 1 ||
    opts.allowChinaFulfillment === true ||
    opts.forceSampleBuy === true;
  let fulfillFrom = "US";
  let placeWarehouseId = cat.warehouse_id || stock.warehouse?.id || null;
  if (!stockUnknown && usQty < 1) {
    if (allowChina && cnQty > 0) {
      fulfillFrom = "CN";
      placeWarehouseId = null;
    } else {
      return pauseOrder(order, "out_of_stock");
    }
  } else if (stockUnknown && !cat.ships_from_us && !stock.shipsFromUs) {
    return pauseOrder(order, "out_of_stock");
  } else if (!stockUnknown && usQty > 0) {
    const usHub = Array.isArray(stock.warehouses) ? stock.warehouses.find((w) => Number(w.qty) > 0) : null;
    if (usHub?.areaId) placeWarehouseId = String(usHub.areaId);
  }

  // Live freight for the real ship-to zip — fail closed if over the quoted max band.
  const quotedMax =
    Number(product.ship_max_cents) > 0
      ? Number(product.ship_max_cents)
      : Number(cat.ship_max_cents) > 0
        ? Number(cat.ship_max_cents)
        : Number(product.shipping_cents) || Number(cat.shipping_cents) || 0;
  const quotedItem = Number(mapped?.costCents) || Number(product.cost_cents) || Number(cat.cost_cents) || 0;
  const bufferCents = Math.max(0, Number(rules.place_overage_buffer_cents) || 300);
  let liveShip = quotedMax;
  let liveItem = quotedItem;
  let logisticName = null;
  try {
    const stockDetail = await adapter.getProduct?.(ctx, cat.supplier_product_id, supplierVariantId);
    if (stockDetail?.costCents > 0) liveItem = stockDetail.costCents;
    if (fulfillFrom === "US" && !placeWarehouseId) {
      placeWarehouseId = cat.warehouse_id || stockDetail?.warehouseId || null;
    }
    const est = await adapter.shippingEstimate(ctx, {
      supplierVariantId,
      supplierProductId: cat.supplier_product_id,
      sku: supplierVariantSku,
      warehouseId: fulfillFrom === "US" ? placeWarehouseId : null,
      quantity: 1,
      address: { country: addr.country || "US", postal: addr.postal },
      fallbackShippingCents: null,
      startCountryCode: fulfillFrom,
    });
    const options = Array.isArray(est?.options) ? est.options : [];
    // Prefer a real US method (Jewel / non-VIP). CJ's USPS+VIP can quote pennies.
    const credible = pickCredibleLogistic(options);
    if (credible?.method) {
      logisticName = String(credible.method);
      liveShip = Number(credible.cents) || liveShip;
    } else if (Number(est?.shippingCents) > 0) {
      liveShip = Number(est.shippingCents);
      logisticName = est.method || null;
    } else if (Number(est?.shipMaxCents) > 0) {
      liveShip = Number(est.shipMaxCents);
      logisticName = est.methodMax || est.method || null;
    }
  } catch (err) {
    return pauseOrder(order, `freight_requote_failed:${String(err?.message || err).slice(0, 120)}`);
  }
  const liveAllIn = liveItem + liveShip;
  const allowedAllIn = quotedItem + quotedMax + bufferCents;
  if (!(liveShip > 0)) return pauseOrder(order, "freight_requote_empty");
  if (!logisticName) return pauseOrder(order, "logistic_name_required");
  if (liveAllIn > allowedAllIn) {
    return pauseOrder(
      order,
      `freight_over_max:live_${liveAllIn}_allowed_${allowedAllIn}_buffer_${bufferCents}`,
    );
  }

  const payMode = String(rules.cj_pay_mode || "unpaid").toLowerCase() === "balance" ? "balance" : "unpaid";
  const payType = payMode === "balance" ? 2 : 3;

  if (payMode === "balance") {
    const bal = await adapter.getBalance(ctx);
    if (bal.balanceCents != null && bal.balanceCents < liveAllIn) {
      return pauseOrder(order, "balance_too_low");
    }
  }

  await sb.from("dropship_orders").update({ status: "placing", updated_at: new Date().toISOString() }).eq("id", order.id);

  try {
    const placed = await adapter.placeOrder(ctx, {
      externalOrderId: order.channel_order_id || order.id,
      supplierProductId: cat.supplier_product_id,
      supplierVariantId,
      sku: supplierVariantSku,
      quantity: 1,
      warehouseId: fulfillFrom === "US" ? placeWarehouseId : null,
      fromCountryCode: fulfillFrom,
      payType,
      logisticName,
      address: {
        name: addr.name,
        phone: addr.phone || null,
        line1: addr.line1,
        line2: addr.line2 || null,
        city: addr.city,
        region: addr.region,
        postal: addr.postal,
        country: addr.country || "US",
      },
      storeName: rules.cj_store_name || undefined,
      remark: "Blind ship. Packing slip and invoice: Open Box Industries only. No supplier branding. Fulfil this order only; no marketing use of buyer data.",
    });

    const charged = Number(placed.chargedCents) || 0;
    if (payMode === "balance" && charged > 0 && charged > allowedAllIn) {
      await enqueueDropshipAlert(
        storeId,
        order.sku,
        `CJ charged ${charged}¢ over allowed ${allowedAllIn}¢ for order ${order.id} — review wallet.`,
        { kind_detail: "charge_over_max", order_id: order.id, charged, allowedAllIn },
      );
    }

    const awaitingPayment = payMode === "unpaid";
    const patch = {
      status: awaitingPayment ? "awaiting_payment" : "placed",
      supplier_order_id: placed.supplierOrderId,
      placed_at: new Date().toISOString(),
      cost_cents: charged || liveAllIn,
      pause_reason: awaitingPayment
        ? "pay_on_cj: open My CJ → Awaiting Payment → Pay with debit/PayPal, then Mark paid here"
        : null,
      updated_at: new Date().toISOString(),
      raw: {
        ...(order.raw || {}),
        place: placed.raw,
        cj_pay_mode: payMode,
        freight_guard: { liveItem, liveShip, liveAllIn, quotedItem, quotedMax, bufferCents, allowedAllIn },
      },
    };
    if (opts.userId) patch.placed_by = opts.userId;
    await sb.from("dropship_orders").update(patch).eq("id", order.id);

    if ((settings.manual_place_remaining ?? 0) > 0) {
      await sb
        .from("dropship_settings")
        .update({
          manual_place_remaining: settings.manual_place_remaining - 1,
          last_supplier_order_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("store_id", storeId);
    } else {
      await sb
        .from("dropship_settings")
        .update({ last_supplier_order_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("store_id", storeId);
    }

    return {
      ok: true,
      supplierOrderId: placed.supplierOrderId,
      awaiting_payment: awaitingPayment,
      cj_pay_mode: payMode,
    };
  } catch (err) {
    return pauseOrder(order, err.message || "place_failed");
  }
}

/** After Paul pays an unpaid CJ order with debit in My CJ, mark Floor placed. */
export async function markCjOrderPaid(storeId, orderId, opts = {}) {
  const sb = serviceClient();
  const { data: order } = await sb
    .from("dropship_orders")
    .select("*")
    .eq("id", orderId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (!order) throw new Error("order_not_found");
  if (order.status !== "awaiting_payment") throw new Error(`bad_status:${order.status}`);
  if (!order.supplier_order_id) throw new Error("missing_supplier_order_id");

  const patch = {
    status: "placed",
    pause_reason: null,
    updated_at: new Date().toISOString(),
    raw: {
      ...(order.raw || {}),
      cj_paid_at: new Date().toISOString(),
      cj_paid_by: opts.userId || null,
      cj_paid_note: "Marked paid after My CJ debit/PayPal",
    },
  };
  await sb.from("dropship_orders").update(patch).eq("id", order.id);
  return { ok: true, supplierOrderId: order.supplier_order_id };
}

async function pauseOrder(order, reason) {
  const sb = serviceClient();
  const why = String(reason || "");
  await sb
    .from("dropship_orders")
    .update({
      status: "paused",
      pause_reason: why.slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id);
  await enqueueDropshipAlert(order.store_id, order.sku, `Dropship order paused: ${why}`, {
    kind_detail: "order_paused",
    order_id: order.id,
    reason: why,
  });
  // CJ warehouse OOS / confirm blocked → zero that variant on eBay so we stop selling air.
  if (/out_of_stock|insufficient inventory|warehouse/i.test(why)) {
    try {
      const { data: product } = await sb
        .from("dropship_products")
        .select("id, sku, listing_meta")
        .eq("id", order.dropship_product_id)
        .maybeSingle();
      if (product) {
        const { zeroDropshipEbayStock } = await import("./sync-prices.mjs");
        await zeroDropshipEbayStock(order.store_id, product, { ebaySku: order.sku });
      }
    } catch (err) {
      await enqueueDropshipAlert(
        order.store_id,
        order.sku,
        `Failed to zero eBay qty after CJ OOS: ${String(err?.message || err).slice(0, 120)}`,
        { kind_detail: "ebay_qty_zero_failed", order_id: order.id },
      );
    }
  }
  return { ok: false, paused: true, reason: why };
}

export async function pullTrackingAndUpload(storeId, orderId) {
  const sb = serviceClient();
  const { data: order } = await sb.from("dropship_orders").select("*").eq("id", orderId).eq("store_id", storeId).maybeSingle();
  if (!order?.supplier_order_id) return { skipped: true };
  const { adapter, ctx } = await openAdapter(storeId, order.supplier || "cj");
  const track = await adapter.getTracking(ctx, order.supplier_order_id);
  if (!track.trackingNumber) {
    // Late watch
    if (order.handling_deadline_at && new Date(order.handling_deadline_at).getTime() < Date.now()) {
      await enqueueDropshipAlert(storeId, order.sku, `Tracking missing past handling deadline for ${order.supplier_order_id}`, {
        kind_detail: "late_tracking",
        order_id: order.id,
      });
    }
    return { ok: true, tracking: null };
  }

  await sb
    .from("dropship_orders")
    .update({
      tracking_number: track.trackingNumber,
      tracking_carrier: track.carrier,
      status: "tracking",
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id);
  try {
    const { syncOrderCap } = await import("./order-cap.mjs");
    await syncOrderCap(storeId);
  } catch {
    /* tracking already saved */
  }

  if (order.channel === "ebay" && order.channel_order_id && !order.tracking_uploaded_at) {
    try {
      // Minimal fulfillment upload — rely on existing ebay order helpers when available.
      await ebayUploadTracking(storeId, order, track);
      await sb
        .from("dropship_orders")
        .update({
          tracking_uploaded_at: new Date().toISOString(),
          status: "shipped",
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id);
    } catch (err) {
      await enqueueDropshipAlert(storeId, order.sku, `Failed to upload tracking to eBay: ${err.message}`, {
        kind_detail: "tracking_upload_failed",
        order_id: order.id,
      });
    }
  }
  return { ok: true, tracking: track.trackingNumber };
}

async function ebayUploadTracking(storeId, order, track) {
  const { pushEbayTracking } = await import("../shipping/marketplace-tracking.mjs");
  const result = await pushEbayTracking(
    storeId,
    { order_no: order.channel_order_id },
    { trackingNumber: track.trackingNumber, carrier: track.carrier || "Other" },
  );
  if (!result?.ok) throw new Error(result?.error || "ebay_fulfillment_failed");
  const sb = serviceClient();
  const trackingNumber = String(track.trackingNumber).slice(0, 80);
  const carrier = String(track.carrier || "Other").slice(0, 80);
  const now = new Date().toISOString();
  // CJ ships the parcel. Mark the Floor order shipped so clerks are not asked to weigh or pack it.
  await sb
    .from("web_orders")
    .update({
      tracking_number: trackingNumber,
      marketplace_tracking_number: trackingNumber,
      carrier,
      shipped_at: now,
      updated_at: now,
    })
    .eq("store_id", storeId)
    .eq("order_no", order.channel_order_id)
    .is("shipped_at", null);
}

export async function recomputeHealth(storeId) {
  const sb = serviceClient();
  const { data: orders } = await sb
    .from("dropship_orders")
    .select("status, tracking_number, tracking_uploaded_at, handling_deadline_at, created_at")
    .eq("store_id", storeId)
    .order("created_at", { ascending: false })
    .limit(200);
  const sample = orders || [];
  const n = sample.length || 1;
  let late = 0;
  let tracked = 0;
  let defects = 0; // reserved — filled when returns mark DS- defects
  for (const o of sample) {
    if (o.tracking_number) tracked += 1;
    if (
      o.handling_deadline_at &&
      !o.tracking_uploaded_at &&
      new Date(o.handling_deadline_at).getTime() < Date.now()
    ) {
      late += 1;
    }
  }
  const latePct = (late / n) * 100;
  const trackingPct = (tracked / n) * 100;
  const defectPct = (defects / n) * 100;

  const { count: returnLinks } = await sb
    .from("dropship_return_links")
    .select("id", { count: "exact", head: true })
    .eq("store_id", storeId);
  const returnPct = sample.length ? ((returnLinks || 0) / Math.max(sample.length, 1)) * 100 : 0;

  await sb.from("dropship_health").upsert({
    store_id: storeId,
    late_pct: latePct,
    tracking_pct: trackingPct,
    defect_pct: defectPct,
    return_pct: returnPct,
    orders_sample: sample.length,
    computed_at: new Date().toISOString(),
  });

  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  const ap = settings?.settings?.auto_pause || { late_pct: 3, tracking_pct_min: 96, defect_pct: 0.8 };
  const returnPause = Number(settings?.settings?.return_rate_pause_pct ?? 8);
  if (settings?.enabled && sample.length >= 10) {
    let reason = null;
    if (latePct >= Number(ap.late_pct ?? 3)) reason = `late_pct ${latePct.toFixed(2)}%`;
    if (trackingPct < Number(ap.tracking_pct_min ?? 96)) reason = `tracking_pct ${trackingPct.toFixed(2)}%`;
    if (defectPct >= Number(ap.defect_pct ?? 0.8)) reason = `defect_pct ${defectPct.toFixed(2)}%`;
    if (returnPct >= returnPause) reason = `return_pct ${returnPct.toFixed(2)}%`;
    if (reason && !settings.paused) {
      await sb
        .from("dropship_settings")
        .update({ paused: true, pause_reason: reason, updated_at: new Date().toISOString() })
        .eq("store_id", storeId);
      await enqueueDropshipAlert(storeId, "DS-", `Dropship auto-paused: ${reason}`, { kind_detail: "auto_pause" });
    }
  }
  if (settings) await checkKeepAlive(storeId, settings);
  try {
    const { refreshTikTokShopHealth } = await import("./tiktok-health.mjs");
    await refreshTikTokShopHealth(storeId);
  } catch {
    /* optional */
  }
  try {
    const { recomputeSupplierReliability, flagHighReturnProducts } = await import("./reliability.mjs");
    await recomputeSupplierReliability(storeId);
    await flagHighReturnProducts(storeId);
  } catch {
    /* optional */
  }
  return { latePct, trackingPct, defectPct, returnPct, sample: sample.length };
}

/** Hard-block: Depop / Mercari must never list DS- SKUs. */
export function assertChannelAllowsDropship(channel, sku) {
  if (!isDropshipSku(sku)) return;
  const ch = String(channel || "").toLowerCase();
  if (ch === "depop" || ch === "mercari") {
    const err = new Error(`dropship_blocked_on_${ch}`);
    err.code = "dropship_channel_blocked";
    throw err;
  }
}
