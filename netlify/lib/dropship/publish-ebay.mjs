import { serviceClient } from "../server.mjs";
import { ebayFetch, resolveEbayAccount } from "../ebay.mjs";
import { enqueueDropshipAlert } from "./alerts.mjs";
import { isDropshipSku } from "./types.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { buildCjVariationPlan, collectCjGallery } from "./cj-variants.mjs";
import { summarizeCjVidStock } from "./cj-stock.mjs";
import { capDropshipEbayQuantity } from "./listing-quantity.mjs";

/**
 * CJ list/import rarely includes city/state/zip. eBay inventory locations need them.
 * Prefer catalog fields; else map known CJ US hubs; else Ontario CA (common CJ West hub).
 */
/** eBay rejects a later revise when any photo is under 500px on the long side. */
export async function ebayReadyImages(urls) {
  const kept = [];
  for (const url of urls || []) {
    const longSide = await imageLongSide(url);
    if (longSide == null || longSide >= 500) kept.push(url);
  }
  return kept;
}

async function imageLongSide(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return Math.max(buf.readUInt32BE(16), buf.readUInt32BE(20));
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 8) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return Math.max(buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 7));
        }
        if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        i += 2 + len;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export const CJ_US_LOCATION_FALLBACK = {
  city: "Ontario",
  region: "CA",
  postal: "91761",
  warehouseId: "57d5ba2de9904039af38f04948900fea",
};

/** City → default ZIP when CJ warehouse/list omits postal. */
const CJ_US_CITY_ZIP = {
  arcadia: "91006",
  atlanta: "30349",
  austell: "30168",
  burlington: "08016",
  chino: "91710",
  cranbury: "08512",
  cucamonga: "91730",
  "elk grove village": "60007",
  florence: "08518",
  fontana: "92335",
  hamilton: "08619",
  houston: "77032",
  "missouri city": "77459",
  noblesville: "46060",
  ontario: "91761",
  pooler: "31322",
};

const STATE_ABBR = {
  alabama: "AL",
  alaska: "AK",
  arizona: "AZ",
  arkansas: "AR",
  california: "CA",
  colorado: "CO",
  connecticut: "CT",
  delaware: "DE",
  florida: "FL",
  georgia: "GA",
  hawaii: "HI",
  idaho: "ID",
  illinois: "IL",
  indiana: "IN",
  iowa: "IA",
  kansas: "KS",
  kentucky: "KY",
  louisiana: "LA",
  maine: "ME",
  maryland: "MD",
  massachusetts: "MA",
  michigan: "MI",
  minnesota: "MN",
  mississippi: "MS",
  missouri: "MO",
  montana: "MT",
  nebraska: "NE",
  nevada: "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  ohio: "OH",
  oklahoma: "OK",
  oregon: "OR",
  pennsylvania: "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  tennessee: "TN",
  texas: "TX",
  utah: "UT",
  vermont: "VT",
  virginia: "VA",
  washington: "WA",
  "west virginia": "WV",
  wisconsin: "WI",
  wyoming: "WY",
};

/** Leaf category IDs only — parent nodes (e.g. old 67725) fail publish. */
const CATEGORY_HINTS = [
  { re: /\bring/i, id: "137856" }, // Men's Jewelry > Rings
  { re: /\b(necklace|pendant)/i, id: "10985" },
  { re: /\b(earring)/i, id: "10989" },
  { re: /\b(bracelet)/i, id: "10994" },
  { re: /\b(watch)/i, id: "31387" },
  { re: /\b(shoe|sneaker|boot|loafer)/i, id: "93427" },
  { re: /\b(bag|handbag|purse|backpack)/i, id: "169291" },
  { re: /\b(shirt|hoodie|sweater|sweatshirt|pajama|dress)/i, id: "11483" },
  { re: /\b(phone|case|charger|cable)/i, id: "123422" },
  { re: /\b(tool|knife|wrench)/i, id: "11815" },
];

/** Default package for light CJ parcel when catalog has no weight. */
const DEFAULT_PACKAGE = {
  dimensions: { height: 1, length: 6, width: 4, unit: "INCH" },
  weight: { value: 4, unit: "OUNCE" },
};

export function usStateCode(region) {
  const s = String(region || "").trim();
  if (!s) return null;
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return STATE_ABBR[s.toLowerCase()] || s.slice(0, 40);
}

export function resolveUsItemLocation(cat = {}) {
  const city = String(cat.warehouse_city || cat.warehouseCity || "").trim();
  const regionRaw = String(cat.warehouse_region || cat.warehouseRegion || "").trim();
  const postal = String(cat.warehouse_postal || cat.warehousePostal || "").replace(/\D/g, "").slice(0, 10);
  const region = usStateCode(regionRaw);
  if (city && region && postal.length >= 5) {
    return {
      city,
      region,
      postal: postal.slice(0, 5),
      warehouseId: cat.warehouse_id || cat.warehouseId || null,
      source: "catalog",
    };
  }
  if (city) {
    const zip = postal.length >= 5 ? postal.slice(0, 5) : CJ_US_CITY_ZIP[city.toLowerCase()] || null;
    const st = region || "CA";
    if (zip) {
      return {
        city,
        region: st,
        postal: zip,
        warehouseId: cat.warehouse_id || cat.warehouseId || null,
        source: "city_zip",
      };
    }
  }
  return { ...CJ_US_LOCATION_FALLBACK, source: "fallback" };
}

export function guessEbayCategoryId({ title, category, draftCategory, explicit } = {}) {
  if (explicit) return String(explicit);
  const hay = `${draftCategory || ""} ${category || ""} ${title || ""}`;
  for (const row of CATEGORY_HINTS) {
    if (row.re.test(hay)) return row.id;
  }
  // Fashion Jewelry > Rings leaf fallback (not parent 261088 / 67725).
  return "67681";
}

async function suggestEbayCategoryId(storeId, query) {
  const q = String(query || "").trim().slice(0, 80);
  if (q.length < 4) return null;
  try {
    const res = await ebayFetch(
      storeId,
      "GET",
      `/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=${encodeURIComponent(q)}`,
    );
    const id = res?.categorySuggestions?.[0]?.category?.categoryId;
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

async function quietGet(storeId, path) {
  try {
    return await ebayFetch(storeId, "GET", path);
  } catch (err) {
    return {
      _error: err instanceof Error ? err.message : String(err),
      _status: err.status || null,
    };
  }
}

/**
 * eBay publish for DS- items with hard guardrails.
 * opts.mode: "draft" | "active" (default active)
 *   Inventory API "unpublished" offers do NOT appear in mobile Selling Drafts/Inactive.
 *   draft = publish then immediately withdraw → ENDED listing under Selling → Inactive
 *           (skips the sample gate)
 *   active = publish and leave live under Selling → Active (requires the sample gate)
 */
export async function publishDropshipToEbay(storeId, productId, opts = {}) {
  const mode = String(opts.mode || opts.ebay_mode || "active").toLowerCase() === "draft" ? "draft" : "active";
  const sb = serviceClient();
  const { data: settings } = await sb.from("dropship_settings").select("*").eq("store_id", storeId).maybeSingle();
  if (!settings?.enabled) throw fail("dropship_off");
  if (settings.paused) throw fail(`dropship_paused:${settings.pause_reason || ""}`);
  if (!settings.ebay_channel_on && !opts.forceChannel) throw fail("ebay_channel_off");

  const rules = settings.settings || {};
  const { data: product } = await sb
    .from("dropship_products")
    .select("*, catalog:supplier_catalog_items(*)")
    .eq("id", productId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (!product) throw fail("product_not_found");
  if (!isDropshipSku(product.sku)) throw fail("not_ds_sku");
  if (mode === "active") {
    const { listingsHeldForOrders } = await import("./order-cap.mjs");
    if (await listingsHeldForOrders(storeId)) throw fail("listings_held_for_orders");
    const { priceCatalogItemForEbay } = await import("./list-price.mjs");
    const priced = await priceCatalogItemForEbay(storeId, product.catalog_item_id, rules);
    if (!priced.ok) throw fail(`list_price:${priced.reason}`);
    product.price_cents = priced.priceCents;
    await sb.from("dropship_products").update({ price_cents: priced.priceCents, updated_at: new Date().toISOString() }).eq("id", product.id);
  }
  if (
    mode === "active" &&
    settings.sample_gate_required !== false &&
    rules.sample_gate_required !== false &&
    !product.sample_verified
  ) {
    throw fail("sample_gate: order a sample to yourself and mark verified before live publish");
  }

  const cat = product.catalog;
  if (!cat?.ships_from_us) throw fail("not_us_warehouse");
  const itemLoc = resolveUsItemLocation(cat);
  if (!itemLoc.city || !itemLoc.region || !itemLoc.postal) {
    throw fail("warehouse_location_incomplete: city/state/zip required for eBay item location");
  }
  // Persist resolved US hub onto catalog so browse/desk stop looking empty.
  if (
    !cat.warehouse_city ||
    !cat.warehouse_region ||
    !cat.warehouse_postal ||
    itemLoc.source !== "catalog"
  ) {
    await sb
      .from("supplier_catalog_items")
      .update({
        warehouse_city: itemLoc.city,
        warehouse_region: itemLoc.region,
        warehouse_postal: itemLoc.postal,
        warehouse_id: itemLoc.warehouseId || cat.warehouse_id || null,
        warehouse_country: "US",
        updated_at: new Date().toISOString(),
      })
      .eq("id", cat.id);
    cat.warehouse_city = itemLoc.city;
    cat.warehouse_region = itemLoc.region;
    cat.warehouse_postal = itemLoc.postal;
    if (itemLoc.warehouseId) cat.warehouse_id = itemLoc.warehouseId;
  }

  const privileges = await getEbayPrivileges(storeId);
  if (mode === "active" && privileges?.listingLimitRemaining != null && privileges.listingLimitRemaining < 1) {
    throw fail(`ebay_listing_limit:${privileges.listingLimitRemaining}`);
  }

  if (mode === "active") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const { count } = await sb
      .from("dropship_products")
      .select("id", { count: "exact", head: true })
      .eq("store_id", storeId)
      .eq("status", "listed")
      .gte("listed_at", start.toISOString());
    if ((count || 0) >= (settings.daily_publish_cap ?? 5)) {
      throw fail(`daily_publish_cap:${settings.daily_publish_cap}`);
    }
  }

  const handlingDays =
    Math.max(1, Number(product.handling_days) || Number(cat.processing_days) || 5) +
    Number(opts.handlingBufferDays ?? 2);

  const locKey = await ensureWarehouseLocation(storeId, cat, itemLoc);

  const title = String(product.title).slice(0, 80);
  const suggestedId = opts.categoryId
    ? null
    : await suggestEbayCategoryId(storeId, `${opts.draftCategory || cat.category || ""} ${product.title || cat.title || ""}`);
  const categoryId =
    suggestedId ||
    guessEbayCategoryId({
      title: product.title || cat.title,
      category: cat.category,
      draftCategory: opts.draftCategory,
      explicit: opts.categoryId,
    });

  const sizeAspectName = guessSizeAspectName({
    title: product.title || cat.title,
    category: cat.category,
    categoryId,
  });

  // Prefer live CJ product/query for gallery + variants; fall back to stored raw.
  let cjProduct = null;
  let cjOpened = null;
  if (String(cat.supplier || "").toLowerCase() === "cj" && cat.supplier_product_id) {
    try {
      cjOpened = await openAdapter(storeId, "cj");
      const detail = await cjOpened.adapter.getProduct(
        cjOpened.ctx,
        cat.supplier_product_id,
        cat.supplier_variant_id,
      );
      cjProduct = detail?.raw?.product || null;
    } catch {
      cjProduct = null;
    }
  }
  if (!cjProduct && cat.raw?.product && typeof cat.raw.product === "object") cjProduct = cat.raw.product;
  if (!cjProduct && cat.raw && typeof cat.raw === "object" && (cat.raw.variants || cat.raw.bigImage)) {
    cjProduct = cat.raw;
  }

  const plan = buildCjVariationPlan(cjProduct || {}, {
    baseSku: product.sku,
    sizeAspectName,
  });

  // Refresh US sellable qty via queryByVid (product/query often lies / omits inventories).
  if (cjOpened?.adapter?.queryVidStock) {
    const vids = plan.variants.length
      ? plan.variants.map((v) => v.cjVid).filter(Boolean)
      : [cat.supplier_variant_id].filter(Boolean);
    for (const vid of vids) {
      try {
        const rows = await cjOpened.adapter.queryVidStock(cjOpened.ctx, vid);
        const summary = summarizeCjVidStock(rows);
        if (!summary.known) continue;
        const hit = plan.variants.find((v) => String(v.cjVid) === String(vid));
        if (hit) {
          hit.stockQty = summary.usQty;
          hit.stockKnown = true;
        }
      } catch {
        /* keep plan stock */
      }
    }
  }

  const usSellableQty = plan.variants.length
    ? plan.variants.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0)
    : Number(cat.stock_qty) || 0;
  if (mode === "active" && usSellableQty < 1) {
    throw fail(
      "no_us_shippable_stock: Active eBay publish requires US warehouse qty via queryByVid. Draft is allowed for staging.",
    );
  }

  // eBay group keys: keep alphanumeric (SKU hyphens are fine on variant offers).
  if (plan.isVariation) {
    plan.inventoryItemGroupKey = String(product.sku).replace(/[^a-zA-Z0-9]/g, "").slice(0, 50) || "DSGRP";
  }
  const gallery = [
    ...plan.gallery,
    ...(product.image_url ? [product.image_url] : []),
    ...(cat.image_url ? [cat.image_url] : []),
    ...collectCjGallery(cjProduct || {}),
  ];
  const images = await ebayReadyImages(
    [...new Set(gallery.filter((u) => /^https?:\/\//i.test(String(u || ""))))].slice(0, 24),
  );
  if (!images.length) throw fail("no_image");

  const aspects = await buildHonestAspects(storeId, cat, categoryId, product, {
    skipAspects: plan.isVariation ? plan.variesBy.map((v) => v.name) : [],
  });
  if (aspects.missingRequired?.length) {
    throw fail(`missing_required_aspects:${aspects.missingRequired.join(",")}`);
  }

  const weightOz = Number(cat.weight_oz) > 0 ? Number(cat.weight_oz) : DEFAULT_PACKAGE.weight.value;
  const packageWeightAndSize = {
    dimensions: DEFAULT_PACKAGE.dimensions,
    weight: { value: Math.max(1, Math.round(weightOz)), unit: "OUNCE" },
  };
  const description = websiteStyleDescription(product, cat, handlingDays);
  const policies = await resolvePolicies(storeId);
  if (!policies.fulfillment || !policies.payment || !policies.returnP) {
    throw fail("ebay_policies_missing");
  }

  let offerId = product.ebay_offer_id || null;
  let listingMeta = {
    ...(product.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {}),
    gallery: images,
    sizeAspectName,
    updated_at: new Date().toISOString(),
  };

  if (plan.isVariation) {
    const groupKey = plan.inventoryItemGroupKey;
    const varyNames = new Set(plan.variesBy.map((v) => v.name));
    const fallbackQty = Math.max(
      1,
      Number(cat.stock_qty) > 0
        ? Math.max(1, Math.floor(Number(cat.stock_qty) / Math.max(1, plan.variants.length)))
        : 1,
    );
    for (const v of plan.variants) {
      const qty =
        mode === "active"
          ? capDropshipEbayQuantity(v.stockQty)
          : capDropshipEbayQuantity(Math.max(1, Number(v.stockQty) || fallbackQty));
      const itemAspects = { ...aspects.values };
      if (v.color && varyNames.has("Color")) itemAspects.Color = [v.color];
      if (v.size && varyNames.has(sizeAspectName)) itemAspects[sizeAspectName] = [String(v.size)];
      const itemImages = [...new Set([v.image, ...images].filter(Boolean))].slice(0, 12);
      await ebayFetch(storeId, "PUT", `/sell/inventory/v1/inventory_item/${encodeURIComponent(v.ebaySku)}`, {
        availability: {
          shipToLocationAvailability: {
            quantity: qty,
            availabilityDistributions: [{ merchantLocationKey: locKey, quantity: qty }],
          },
        },
        condition: "NEW",
        product: {
          title: `${title}${v.titleSuffix ? ` - ${v.titleSuffix}` : ""}`.slice(0, 80),
          description,
          imageUrls: itemImages.length ? itemImages : images,
          aspects: itemAspects,
        },
        packageWeightAndSize,
      });
    }

    const groupBody = {
      inventoryItemGroupKey: groupKey,
      variantSKUs: plan.variants.map((v) => v.ebaySku),
      title,
      description,
      imageUrls: images,
      // Common (non-varying) aspects belong on the GROUP — eBay rejects publish without Brand here.
      aspects: Object.fromEntries(
        Object.entries(aspects.values || {}).filter(([name]) => !varyNames.has(name)),
      ),
      variesBy: {
        specifications: plan.variesBy.map((row) => ({ name: row.name, values: row.values })),
        aspectsImageVariesBy: plan.variesBy.some((r) => r.name === "Color") ? ["Color"] : [plan.variesBy[0].name],
      },
    };
    await ebayFetch(
      storeId,
      "PUT",
      `/sell/inventory/v1/inventory_item_group/${encodeURIComponent(groupKey)}`,
      groupBody,
    );

    // Variation listings: one offer per variant SKU, then publish_by_inventory_item_group.
    if (offerId) {
      try {
        await ebayFetch(storeId, "DELETE", `/sell/inventory/v1/offer/${offerId}`);
      } catch {
        /* stale parent offer */
      }
      offerId = null;
    }
    const variantOffers = [];
    const dollars = (product.price_cents / 100).toFixed(2);
    for (const v of plan.variants) {
      const qty =
        mode === "active"
          ? capDropshipEbayQuantity(v.stockQty)
          : capDropshipEbayQuantity(Math.max(1, Number(v.stockQty) || fallbackQty));
      const variantOfferBody = {
        sku: v.ebaySku,
        marketplaceId: "EBAY_US",
        format: "FIXED_PRICE",
        availableQuantity: qty,
        categoryId,
        listingDescription: description,
        listingPolicies: {
          fulfillmentPolicyId: policies.fulfillment,
          paymentPolicyId: policies.payment,
          returnPolicyId: policies.returnP,
          bestOfferTerms: { bestOfferEnabled: true },
        },
        merchantLocationKey: locKey,
        listingDuration: "GTC",
        pricingSummary: { price: { value: dollars, currency: "USD" } },
      };
      let variantOfferId = null;
      try {
        const existing = await ebayFetch(
          storeId,
          "GET",
          `/sell/inventory/v1/offer?sku=${encodeURIComponent(v.ebaySku)}`,
        );
        variantOfferId = existing?.offers?.[0]?.offerId || null;
      } catch {
        variantOfferId = null;
      }
      variantOfferId = await upsertEbayOffer(storeId, variantOfferId, variantOfferBody);
      variantOffers.push({ ebaySku: v.ebaySku, offerId: variantOfferId });
    }
    // Keep first variant offer id on the product row for price revises / withdraw helpers.
    offerId = variantOffers[0]?.offerId || null;
    listingMeta = {
      ...listingMeta,
      inventoryItemGroupKey: groupKey,
      isVariation: true,
      variesBy: plan.variesBy,
      variantOffers,
      variants: plan.variants.map((v) => ({
        ebaySku: v.ebaySku,
        cjVid: v.cjVid,
        cjVariantSku: v.cjVariantSku,
        color: v.color,
        size: v.size,
        key: v.key,
        costCents: v.costCents,
        stockQty: v.stockQty,
        image: v.image,
        offerId: variantOffers.find((o) => o.ebaySku === v.ebaySku)?.offerId || null,
      })),
    };

    const primary =
      plan.variants.find((v) => v.stockQty > 0) ||
      plan.variants[0] ||
      null;
    if (primary?.cjVid) {
      await sb
        .from("supplier_catalog_items")
        .update({
          supplier_variant_id: primary.cjVid,
          image_url: images[0] || cat.image_url,
          updated_at: new Date().toISOString(),
        })
        .eq("id", cat.id);
      cat.supplier_variant_id = primary.cjVid;
    }
  } else {
    // Single-SKU path (no multi-option CJ variants).
    const qty = capDropshipEbayQuantity(
      mode === "active"
        ? Math.max(0, usSellableQty || Number(cat.stock_qty) || 0)
        : Math.max(1, usSellableQty || Number(cat.stock_qty) || 1),
    );
    await ebayFetch(storeId, "PUT", `/sell/inventory/v1/inventory_item/${encodeURIComponent(product.sku)}`, {
      availability: {
        shipToLocationAvailability: {
          quantity: qty,
          availabilityDistributions: [{ merchantLocationKey: locKey, quantity: qty }],
        },
      },
      condition: "NEW",
      product: {
        title,
        description,
        imageUrls: images,
        aspects: aspects.values,
      },
      packageWeightAndSize,
    });

    const offerBody = {
      sku: product.sku,
      marketplaceId: "EBAY_US",
      format: "FIXED_PRICE",
      availableQuantity: qty,
      categoryId,
      listingDescription: description,
      listingPolicies: {
        fulfillmentPolicyId: policies.fulfillment,
        paymentPolicyId: policies.payment,
        returnPolicyId: policies.returnP,
        bestOfferTerms: { bestOfferEnabled: true },
      },
      merchantLocationKey: locKey,
      listingDuration: "GTC",
      pricingSummary: {
        price: { value: (product.price_cents / 100).toFixed(2), currency: "USD" },
      },
    };
    offerId = await upsertEbayOffer(storeId, offerId, offerBody);
    listingMeta = {
      ...listingMeta,
      inventoryItemGroupKey: null,
      isVariation: false,
      variesBy: [],
      variants: (plan.variants.length ? plan.variants : [{ cjVid: cat.supplier_variant_id, stockQty: usSellableQty }]).map((v) => ({
        ebaySku: product.sku,
        cjVid: v.cjVid || cat.supplier_variant_id,
        cjVariantSku: v.cjVariantSku || null,
        color: v.color || null,
        size: v.size || null,
        key: v.key || null,
        costCents: v.costCents || 0,
        stockQty: v.stockQty,
        image: v.image || images[0],
      })),
    };
    if (plan.variants[0]?.cjVid && !cat.supplier_variant_id) {
      await sb
        .from("supplier_catalog_items")
        .update({ supplier_variant_id: plan.variants[0].cjVid, updated_at: new Date().toISOString() })
        .eq("id", cat.id);
    }
  }

  // Publish so eBay assigns a listingId. Unpublished Inventory offers never show in the
  // mobile Selling app. Draft mode then withdraws → ENDED → Selling → Inactive.
  let listingId = product.ebay_listing_id || null;
  try {
    if (plan.isVariation) {
      const groupKey = listingMeta.inventoryItemGroupKey || plan.inventoryItemGroupKey;
      const published = await ebayFetch(storeId, "POST", "/sell/inventory/v1/offer/publish_by_inventory_item_group", {
        inventoryItemGroupKey: groupKey,
        marketplaceId: "EBAY_US",
      });
      listingId = published.listingId || published.listing?.listingId || listingId;
    } else {
      const published = await ebayFetch(storeId, "POST", `/sell/inventory/v1/offer/${offerId}/publish`);
      listingId = published.listingId || published.listing?.listingId || listingId;
    }
  } catch (err) {
    await sb
      .from("dropship_products")
      .update({
        status: "error",
        last_error: String(err.message || err).slice(0, 500),
        ebay_offer_id: offerId,
        listing_meta: listingMeta,
      })
      .eq("id", product.id);
    throw err;
  }

  let floorStatus = "listed";
  let listingStatus = "listed";
  let listedAt = new Date().toISOString();
  let delistedAt = null;
  if (mode === "draft") {
    try {
      if (plan.isVariation) {
        const groupKey = listingMeta.inventoryItemGroupKey || plan.inventoryItemGroupKey;
        await ebayFetch(storeId, "POST", "/sell/inventory/v1/offer/withdraw_by_inventory_item_group", {
          inventoryItemGroupKey: groupKey,
          marketplaceId: "EBAY_US",
        });
      } else {
        await ebayFetch(storeId, "POST", `/sell/inventory/v1/offer/${offerId}/withdraw`, {});
      }
    } catch (err) {
      await sb
        .from("dropship_products")
        .update({
          status: "error",
          last_error: `published_but_withdraw_failed:${String(err.message || err).slice(0, 400)}`,
          ebay_offer_id: offerId,
          ebay_listing_id: listingId,
          listing_meta: listingMeta,
        })
        .eq("id", product.id);
      throw err;
    }
    floorStatus = "draft";
    listingStatus = "delisted";
    delistedAt = new Date().toISOString();
  }

  const productPatch = {
    status: floorStatus,
    channel: "ebay",
    ebay_offer_id: offerId,
    ebay_listing_id: listingId,
    ebay_item_location: {
      city: itemLoc.city,
      state: itemLoc.region,
      postal: itemLoc.postal,
      country: "US",
      merchantLocationKey: locKey,
      source: itemLoc.source,
    },
    handling_days: handlingDays,
    listing_meta: listingMeta,
    image_url: images[0] || product.image_url,
    listed_at: mode === "active" ? listedAt : product.listed_at || null,
    last_error: null,
    updated_at: new Date().toISOString(),
  };
  let { error: productErr } = await sb.from("dropship_products").update(productPatch).eq("id", product.id);
  if (productErr && mode === "draft" && /status|check/i.test(productErr.message || "")) {
    // Migration not applied yet — keep approved until draft status exists.
    ({ error: productErr } = await sb
      .from("dropship_products")
      .update({ ...productPatch, status: "approved" })
      .eq("id", product.id));
  }
  if (productErr && /listing_meta/i.test(productErr.message || "")) {
    const { listing_meta: _omit, ...withoutMeta } = productPatch;
    ({ error: productErr } = await sb.from("dropship_products").update(withoutMeta).eq("id", product.id));
  }
  if (productErr) throw productErr;

  // Dual-write variant map onto catalog.raw so place/sync work before listing_meta migration.
  try {
    const raw = cat.raw && typeof cat.raw === "object" ? { ...cat.raw } : {};
    raw.dropshipListingMeta = listingMeta;
    await sb
      .from("supplier_catalog_items")
      .update({ raw, updated_at: new Date().toISOString() })
      .eq("id", cat.id);
  } catch {
    /* non-fatal */
  }

  // DS- SKUs are not numeric, and live sku_ledger only accepts numeric SKUs.
  // Floor tracks these listings on dropship_products. A listings upsert raises
  // unknown_sku after eBay has already published, which made a live listing look failed.
  if (!isDropshipSku(product.sku)) {
    const listingWrite = await sb.from("listings").upsert(
      {
        store_id: storeId,
        sku: product.sku,
        channel: "ebay",
        status: listingStatus,
        listing_id: listingId,
        offer_id: offerId,
        listed_at: mode === "active" ? listedAt : null,
        delisted_at: delistedAt,
      },
      { onConflict: "store_id,sku,channel" },
    );
    if (listingWrite.error) throw listingWrite.error;
  }

  return {
    sku: product.sku,
    offerId,
    listingId,
    handlingDays,
    locKey,
    mode,
    status: floorStatus,
    ebayListingStatus: mode === "draft" ? "ENDED" : "PUBLISHED",
    variation: plan.isVariation,
    variantCount: plan.isVariation ? plan.variants.length : 1,
    imageCount: images.length,
    inventoryItemGroupKey: plan.isVariation ? plan.inventoryItemGroupKey : null,
  };
}

async function upsertEbayOffer(storeId, offerId, offerBody, opts = {}) {
  const wantsGroup = Boolean(offerBody?.inventoryItemGroupKey);
  if (offerId && !opts.forceNew) {
    try {
      if (wantsGroup) {
        // Existing offer may be SKU-based; PUT cannot switch to a group key.
        const existing = await quietGet(storeId, `/sell/inventory/v1/offer/${offerId}`);
        if (existing?.sku && !existing?.inventoryItemGroupKey) {
          throw new Error("sku_offer_cannot_become_group");
        }
      }
      await ebayFetch(storeId, "PUT", `/sell/inventory/v1/offer/${offerId}`, offerBody);
      return offerId;
    } catch {
      /* create fresh below */
    }
  }
  if (offerId && (opts.forceNew || wantsGroup)) {
    try {
      await ebayFetch(storeId, "DELETE", `/sell/inventory/v1/offer/${offerId}`);
    } catch {
      /* already gone / ended */
    }
  }
  const created = await ebayFetch(storeId, "POST", "/sell/inventory/v1/offer", offerBody);
  return created.offerId;
}

export function guessSizeAspectName({ title, category, categoryId } = {}) {
  const hay = `${categoryId || ""} ${category || ""} ${title || ""}`;
  if (/\bring/i.test(hay) || String(categoryId) === "137856" || String(categoryId) === "67681") {
    return "Ring Size";
  }
  if (/\b(shoe|sneaker|boot|loafer)/i.test(hay)) return "US Shoe Size";
  return "Size";
}

export async function endAllDropshipEbayListings(storeId) {
  const sb = serviceClient();
  const { data: rows } = await sb
    .from("dropship_products")
    .select("id, sku, ebay_offer_id, listing_meta")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed");
  const results = [];
  for (const row of rows || []) {
    try {
      const groupKey = row.listing_meta?.inventoryItemGroupKey;
      if (row.listing_meta?.isVariation && groupKey) {
        await ebayFetch(storeId, "POST", "/sell/inventory/v1/offer/withdraw_by_inventory_item_group", {
          inventoryItemGroupKey: groupKey,
          marketplaceId: "EBAY_US",
        });
      } else if (row.ebay_offer_id) {
        await ebayFetch(storeId, "POST", `/sell/inventory/v1/offer/${row.ebay_offer_id}/withdraw`, {
          listingId: undefined,
        });
      }
      await sb
        .from("dropship_products")
        .update({ status: "ended", ended_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", row.id);
      await sb
        .from("listings")
        .update({ status: "delisted", delisted_at: new Date().toISOString() })
        .eq("store_id", storeId)
        .eq("sku", row.sku)
        .eq("channel", "ebay");
      results.push({ sku: row.sku, ok: true });
    } catch (err) {
      results.push({ sku: row.sku, ok: false, error: err.message });
    }
  }
  await enqueueDropshipAlert(storeId, "DS-", `Ended ${results.filter((r) => r.ok).length} dropship eBay listings.`, {
    kind_detail: "end_all",
    results,
  });
  return results;
}

async function getEbayPrivileges(storeId) {
  try {
    const data = await ebayFetch(storeId, "GET", "/sell/account/v1/privilege");
    return {
      listingLimitRemaining: data?.sellingLimit?.quantity?.value ?? data?.sellingLimitRemaining ?? null,
      raw: data,
    };
  } catch {
    return { listingLimitRemaining: null };
  }
}

async function ensureWarehouseLocation(storeId, cat, loc = null) {
  const itemLoc = loc || resolveUsItemLocation(cat);
  const key = `ds_cj_${String(itemLoc.warehouseId || cat.warehouse_id || itemLoc.postal || "us")}`
    .replace(/[^a-zA-Z0-9_]/g, "")
    .slice(0, 36);
  const existing = await quietGet(storeId, `/sell/inventory/v1/location/${encodeURIComponent(key)}`);
  if (existing && !existing._error) return key;
  await ebayFetch(storeId, "POST", `/sell/inventory/v1/location/${encodeURIComponent(key)}`, {
    location: {
      address: {
        city: itemLoc.city,
        stateOrProvince: itemLoc.region,
        postalCode: itemLoc.postal,
        country: "US",
      },
    },
    name: `CJ ${itemLoc.city}`,
    merchantLocationStatus: "ENABLED",
    locationTypes: ["WAREHOUSE"],
  });
  return key;
}

async function resolvePolicies(storeId) {
  // Business policies live on ebay_accounts (selling), not store_settings keys.
  try {
    const selling = await resolveEbayAccount(storeId, { role: "selling" });
    if (selling?.payment_policy_id && selling?.return_policy_id && selling?.fulfillment_policy_id) {
      return {
        payment: String(selling.payment_policy_id),
        returnP: String(selling.return_policy_id),
        fulfillment: String(selling.fulfillment_policy_id),
      };
    }
  } catch (err) {
    if (err?.code !== "ebay_not_connected" && err?.code !== "ebay_account_not_found") throw err;
  }
  const sb = serviceClient();
  const { data } = await sb
    .from("store_settings")
    .select("key, value")
    .eq("store_id", storeId)
    .in("key", ["ebay_fulfillment_policy_id", "ebay_payment_policy_id", "ebay_return_policy_id"]);
  const map = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
  const out = {
    fulfillment: map.ebay_fulfillment_policy_id || null,
    payment: map.ebay_payment_policy_id || null,
    returnP: map.ebay_return_policy_id || null,
  };
  if (!out.fulfillment || !out.payment || !out.returnP) {
    throw fail("ebay_policies_missing: connect selling eBay account business policies");
  }
  return out;
}

function websiteStyleDescription(product, cat, handlingDays) {
  return [
    `<p>${escapeHtml(product.title)}</p>`,
    `<p>Ships from a US warehouse. Estimated handling about ${handlingDays} business days before tracking.</p>`,
    `<p>Sold by Open Box Industries. Dropship SKU ${escapeHtml(product.sku)}.</p>`,
  ].join("\n");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fail(message) {
  const err = new Error(message);
  err.code = "dropship_publish_blocked";
  return err;
}

const ASPECT_DEFAULTS = {
  Brand: "Unbranded",
  "Ring Size": "10",
  Size: "One Size",
  Color: "Multicolor",
  Material: "Metal",
  Metal: "Titanium",
  Style: "Fashion",
  Department: "Men",
};

async function buildHonestAspects(storeId, cat, categoryId, product = null, opts = {}) {
  const skip = new Set((opts.skipAspects || []).map(String));
  const values = {};
  if (cat.brand) values.Brand = [String(cat.brand)];
  else values.Brand = ["Unbranded"];
  if (cat.category) values.Type = [String(cat.category)];
  if (cat.upc) values.UPC = [String(cat.upc)];
  const title = `${product?.title || ""} ${cat.title || ""}`;
  if (/\bring/i.test(title) && !values["Ring Size"] && !skip.has("Ring Size")) {
    values["Ring Size"] = ["10"];
  }

  const missingRequired = [];
  let requiredNames = [];
  if (categoryId) {
    try {
      const { loadStoredAspects } = await import("../ebay-catalog.mjs");
      const defs = await loadStoredAspects(categoryId);
      requiredNames = (defs || []).filter((a) => a.required && a.name).map((a) => a.name);
    } catch {
      /* cache optional */
    }
    if (!requiredNames.length) {
      try {
        const tax = await ebayFetch(
          storeId,
          "GET",
          `/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=${encodeURIComponent(categoryId)}`,
        );
        requiredNames = (tax?.aspects || [])
          .filter((a) => a.aspectConstraint?.aspectRequired)
          .map((a) => a.localizedAspectName)
          .filter(Boolean);
      } catch {
        /* taxonomy optional */
      }
    }
  }
  for (const name of requiredNames) {
    if (skip.has(name)) continue;
    if (values[name]?.length) continue;
    if (ASPECT_DEFAULTS[name]) {
      values[name] = [ASPECT_DEFAULTS[name]];
      continue;
    }
    missingRequired.push(name);
  }
  return { values, missingRequired };
}

export { getEbayPrivileges };
