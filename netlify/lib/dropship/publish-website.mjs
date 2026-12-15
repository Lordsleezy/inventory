import { serviceClient } from "../server.mjs";
import { isDropshipSku } from "./types.mjs";

/**
 * Push a DS- product to the Open Box website catalog.
 * Mirrors into public.units + listings(channel=website) so the existing site can sell it.
 * fulfillment_override=dropship marks it for CJ place on sale.
 */
export async function publishDropshipToWebsite(storeId, productId, opts = {}) {
  const sb = serviceClient();
  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  if (!settings?.enabled) throw fail("dropship_off");
  if (settings.paused) throw fail(`dropship_paused:${settings.pause_reason || ""}`);
  if (!settings.website_channel_on && !opts.forceChannel) throw fail("website_channel_off");

  const { data: product } = await sb
    .from("dropship_products")
    .select("*, catalog:supplier_catalog_items(*)")
    .eq("id", productId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (!product) throw fail("product_not_found");
  if (!isDropshipSku(product.sku)) throw fail("not_ds_sku");

  const cat = product.catalog || {};
  const price = Math.max(100, Number(product.price_cents) || 0);
  const cost = Number(product.cost_cents) || 0;
  const ship = Number(product.shipping_cents) || 0;
  const now = new Date().toISOString();

  const unitPatch = {
    store_id: storeId,
    sku: product.sku,
    title: String(product.title || cat.title || product.sku).slice(0, 180),
    brand: cat.brand || null,
    category: cat.category || null,
    condition: "New",
    state: "available",
    qty_on_hand: 1,
    is_stocked: false,
    ask_cents: price,
    acquisition_cost_cents: cost + ship,
    show_on_website: true,
    shippable: true,
    fulfillment_override: "dropship",
    listed_on: ["website"],
    updated_at: now,
    listing_body: `Ships from a US warehouse via Open Box Industries dropship. SKU ${product.sku}.`,
    listing_specs: {
      dropship: true,
      supplier: cat.supplier || "cj",
      catalog_item_id: cat.id || product.catalog_item_id,
      ship_min_cents: product.ship_min_cents || cat.ship_min_cents || ship,
      ship_max_cents: product.ship_max_cents || cat.ship_max_cents || ship,
      ...(product.listing_meta?.variants?.length
        ? {
            variants: product.listing_meta.variants,
            variesBy: product.listing_meta.variesBy || [],
            isVariation: !!product.listing_meta.isVariation,
          }
        : {}),
    },
  };

  const { data: existing } = await sb.from("units").select("sku").eq("store_id", storeId).eq("sku", product.sku).maybeSingle();
  if (existing) {
    const { error } = await sb.from("units").update(unitPatch).eq("store_id", storeId).eq("sku", product.sku);
    if (error) throw error;
  } else {
    const { error } = await sb.from("units").insert({
      ...unitPatch,
      received_at: now,
    });
    if (error) throw error;
  }

  const gallery = [
    ...((product.listing_meta && Array.isArray(product.listing_meta.gallery) && product.listing_meta.gallery) || []),
    product.image_url,
    cat.image_url,
  ].filter((u) => /^https?:\/\//i.test(String(u || "")));
  const uniqueGallery = [...new Set(gallery)].slice(0, 12);
  if (uniqueGallery.length) {
    const { data: photos } = await sb
      .from("photos")
      .select("id, source_url")
      .eq("store_id", storeId)
      .eq("sku", product.sku)
      .eq("source", "stock");
    const have = new Set((photos || []).map((r) => r.source_url).filter(Boolean));
    let sort = (photos || []).length;
    for (const url of uniqueGallery) {
      if (have.has(url)) continue;
      await sb.from("photos").insert({
        store_id: storeId,
        sku: product.sku,
        source: "stock",
        source_url: url,
        is_primary: sort === 0,
        sort_order: sort,
      });
      sort += 1;
      have.add(url);
    }
  }

  await sb.from("listings").upsert(
    {
      store_id: storeId,
      sku: product.sku,
      channel: "website",
      status: "listed",
      listing_id: product.sku,
      price_cents: price,
      listed_at: now,
      delisted_at: null,
    },
    { onConflict: "store_id,sku,channel" },
  );

  const nextStatus = product.status === "listed" ? "listed" : product.status === "draft" ? "draft" : "listed";
  await sb
    .from("dropship_products")
    .update({
      status: product.ebay_listing_id || product.status === "listed" ? "listed" : nextStatus === "draft" ? "draft" : "listed",
      website_noindex: false,
      listed_at: product.listed_at || now,
      last_error: null,
      updated_at: now,
    })
    .eq("id", product.id);

  return { sku: product.sku, channel: "website", price_cents: price, status: "listed" };
}

function fail(message) {
  const err = new Error(message);
  err.code = "dropship_publish_blocked";
  return err;
}
