/**
 * UPC / GTIN product lookup for Floor ("scan to list").
 *
 * Sources (in order of trust): Amazon SP-API Catalog + Pricing → UPCitemdb (fills gaps only)
 * → optional eBay sold comps. eBay catalog images are separately checked by exact GTIN.
 *
 * Cache: public.upc_lookup_cache (service_role only), keyed by gtin14. A hit returns the stored
 * result with cached:true and makes NO external calls unless { force: true }.
 *
 * Read-only: this module never lists anything.
 */
import { serviceClient } from "./server.mjs";
import { normalizeGtin } from "./gtin-normalize.mjs";
import { keepStockPhoto } from "./stock-photo.mjs";
import { isStoreLabelBarcode } from "../../shared/store-barcode.mjs";
import {
  catalogItemByIdentifier,
  competitivePriceByAsin,
  amazonNeverListReason,
  itemSpecificsFromLookup,
  usableModelNumber,
} from "./amazon.mjs";
import {
  logUpcMiss,
  productToMerged,
  readFloorProduct,
  saveFloorProduct,
} from "./floor-products.mjs";

const UPCITEMDB_TRIAL = "https://api.upcitemdb.com/prod/trial/lookup";
const UPCITEMDB_PAID = "https://api.upcitemdb.com/prod/v1/lookup";
const FETCH_TIMEOUT_MS = 8000;

const EMPTY_PKG = () => ({ length_in: null, width_in: null, height_in: null, weight_lb: null });
const PKG_KEYS = ["length_in", "width_in", "height_in", "weight_lb"];

const norm = (v) => String(v ?? "").trim().toLowerCase();
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// ---------------------------------------------------------------------------
// UPCitemdb
// ---------------------------------------------------------------------------

const UNIT_IN = { in: 1, inch: 1, inches: 1, '"': 1, ft: 12, feet: 12, cm: 1 / 2.54, mm: 1 / 25.4 };
const UNIT_LB = { lb: 1, lbs: 1, pound: 1, pounds: 1, oz: 1 / 16, ounce: 1 / 16, ounces: 1 / 16, g: 0.00220462, gram: 0.00220462, grams: 0.00220462, kg: 2.20462, kilogram: 2.20462, kilograms: 2.20462 };
const r2 = (n) => Math.round(n * 100) / 100;

/** "10.2 x 5 x 3 inches" → {length_in,width_in,height_in}; null parts when not clearly parseable. */
export function parseUpcitemdbDimension(str) {
  const out = { length_in: null, width_in: null, height_in: null };
  const m = String(str || "")
    .toLowerCase()
    .match(/(\d+(?:\.\d+)?)\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)\s*([a-z"]+)?/);
  if (!m) return out;
  const f = UNIT_IN[m[4] || ""];
  if (!f) return out; // no/unknown unit: refuse to guess
  out.length_in = r2(Number(m[1]) * f);
  out.width_in = r2(Number(m[2]) * f);
  out.height_in = r2(Number(m[3]) * f);
  return out;
}

/** "1.5 lbs" / "22 Ounces" → pounds, or null. */
export function parseUpcitemdbWeight(str) {
  const m = String(str || "")
    .toLowerCase()
    .match(/(\d+(?:\.\d+)?)\s*([a-z]+)/);
  const f = m && UNIT_LB[m[2]];
  return f ? r2(Number(m[1]) * f) : null;
}

export function parseUpcitemdbItem(item) {
  if (!item) return null;
  const offers = Array.isArray(item.offers) ? item.offers : [];
  const newPrices = offers
    .filter((o) => /^new$/i.test(String(o?.condition || "")))
    .map((o) => Math.round(Number(o.price) * 100))
    .filter((c) => Number.isFinite(c) && c > 0);
  const listPrices = offers.map((o) => Math.round(Number(o.list_price) * 100)).filter((c) => Number.isFinite(c) && c > 0);
  const updated = offers.map((o) => Number(o.updated_t)).filter((t) => Number.isFinite(t) && t > 0);
  const dims = parseUpcitemdbDimension(item.dimension);
  return {
    title: clean(item.title),
    brand: clean(item.brand),
    // Drop retailer digit codes (same rule as Amazon parse) — not usable as item specifics.
    model: usableModelNumber(clean(item.model)),
    description: clean(item.description),
    category: clean(item.category),
    asin: clean(item.asin)?.toUpperCase() || null,
    images: (Array.isArray(item.images) ? item.images : []).filter((u) => typeof u === "string" && /^https?:/i.test(u)),
    package: { ...dims, weight_lb: parseUpcitemdbWeight(item.weight) },
    dimension_raw: clean(item.dimension),
    weight_raw: clean(item.weight),
    price_cents: median(newPrices),
    price_source: newPrices.length ? "upcitemdb_new_offers_median" : null,
    price_as_of: updated.length ? new Date(Math.max(...updated) * 1000).toISOString() : null,
    msrp_cents: median(listPrices),
    offer_count: offers.length,
    // Keep merchant offers for retail audits (Walmart / Best Buy / etc.).
    offers: offers
      .map((o) => ({
        merchant: clean(o.merchant) || clean(o.domain),
        domain: clean(o.domain),
        title: clean(o.title),
        currency: clean(o.currency),
        price: o.price,
        list_price: o.list_price,
        condition: clean(o.condition),
        link: clean(o.link) || clean(o.url),
      }))
      .filter((o) => o.merchant || o.domain),
  };
}

const recentUpcResponses = new Map();
/** Short warm-function cache shares a barcode request between price and dimensions. */
export async function upcitemdbLookup(code, options = {}) {
  if (options.fetchImpl) return fetchUpcitemdb(code, options);
  const cacheKey = String(code);
  const prior = recentUpcResponses.get(cacheKey);
  if (prior && prior.until > Date.now()) return prior.promise;
  const entry = { until: Date.now() + 60_000, promise: null };
  entry.promise = fetchUpcitemdb(code, options).then(result => {
    if (result.raw_error) recentUpcResponses.delete(cacheKey);
    else entry.until = Date.now() + (result.found ? 900_000 : 60_000);
    return result;
  });
  if (recentUpcResponses.size > 500) recentUpcResponses.delete(recentUpcResponses.keys().next().value);
  recentUpcResponses.set(cacheKey, entry);
  return entry.promise;
}

/** @returns {Promise<object>} { found, ...parsed } or { found:false, raw_error } */
async function fetchUpcitemdb(code, { fetchImpl = fetch, key = process.env.UPCITEMDB_KEY } = {}) {
  const useKey = Boolean(key && String(key).trim());
  const url = `${useKey ? UPCITEMDB_PAID : UPCITEMDB_TRIAL}?upc=${encodeURIComponent(code)}`;
  const headers = { Accept: "application/json" };
  if (useKey) {
    headers.user_key = String(key).trim();
    headers.key_type = "3scale";
  }
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    const tier = useKey ? "keyed" : "trial";
    if (res.status === 429) return { found: false, tier, raw_error: "upcitemdb_rate_limited" };
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // INVALID_UPC / NOT_FOUND style answers are a clean "not found", not an outage.
      if (res.status === 400 || res.status === 404) return { found: false, tier, code: body?.code || null };
      return { found: false, tier, raw_error: `upcitemdb_${res.status}: ${String(body?.message || body?.code || "").slice(0, 200)}` };
    }
    const parsed = parseUpcitemdbItem(body?.items?.[0]);
    return {
      found: Boolean(parsed && (parsed.title || parsed.brand || parsed.model)),
      tier,
      rate_remaining: remaining != null ? Number(remaining) : null,
      ...(parsed || {}),
    };
  } catch (e) {
    return { found: false, raw_error: `upcitemdb_${e?.name === "TimeoutError" ? "timeout" : "fetch_failed"}` };
  }
}

// ---------------------------------------------------------------------------
// Amazon (catalog + price)
// ---------------------------------------------------------------------------

function emptyAmazon(extra = {}) {
  return {
    found: false,
    asin: null,
    title: null,
    brand: null,
    model: null,
    description: null,
    features: [],
    aspects: {},
    package: EMPTY_PKG(),
    item: EMPTY_PKG(),
    images: [],
    category: null,
    product_type: null,
    msrp_cents: null,
    price_cents: null,
    price_source: null,
    price_as_of: null,
    ...extra,
  };
}

async function amazonLookup(storeId, gtin, deps) {
  const isUpc = gtin.gtin14.startsWith("00");
  const attempts = [];
  const tryId = async (type, value) => {
    if (!value) return null;
    try {
      const res = await deps.catalogByIdentifier(storeId, type, value);
      attempts.push({ type, value, found: Boolean(res?.found), alt: (res?.alternatives || []).length });
      return res;
    } catch (e) {
      attempts.push({ type, value, found: false, error: String(e?.message || e).slice(0, 200) });
      throw e;
    }
  };
  let res;
  try {
    // UPC-A → EAN-13 (leading 0) → GTIN-14 so padded codes don't silently miss.
    if (isUpc) {
      res = await tryId("UPC", gtin.upcA);
      if (!res?.found) res = await tryId("EAN", gtin.ean13);
      if (!res?.found) res = await tryId("GTIN", gtin.gtin14);
    } else if (gtin.gtin14.startsWith("0")) {
      res = await tryId("EAN", gtin.ean13);
      if (!res?.found) res = await tryId("GTIN", gtin.gtin14);
      if (!res?.found && gtin.upcA) res = await tryId("UPC", gtin.upcA);
    } else {
      res = await tryId("GTIN", gtin.gtin14);
      if (!res?.found) res = await tryId("EAN", gtin.ean13);
    }
  } catch (e) {
    return emptyAmazon({ raw_error: String(e?.message || e).slice(0, 300), amazon_attempts: attempts });
  }
  if (!res?.found || res.identifier_match === false) {
    return emptyAmazon({ alternatives: res?.alternatives || [], amazon_attempts: attempts, identifier_match: false });
  }

  const it = res.item;
  const out = emptyAmazon({
    found: true,
    identifier_match: res.identifier_match !== false,
    asin: it.asin,
    title: it.title,
    brand: it.brand,
    model: it.model,
    description: it.description,
    features: it.features || [],
    aspects: it.aspects && typeof it.aspects === "object" ? it.aspects : {},
    package: it.package || EMPTY_PKG(),
    item: it.item || EMPTY_PKG(),
    images: it.images || [],
    category: it.category,
    product_type: it.product_type,
    msrp_cents: it.msrp_cents,
    alternatives: res.alternatives || [],
  });

  const price = deps.skipPrice ? {} : await deps.priceByAsin(storeId, it.asin).catch((e) => ({
    price_cents: null,
    raw_error: String(e?.message || e).slice(0, 300),
    price_pending: /429|rate.?limit|QuotaExceeded/i.test(String(e?.message || e?.status || "")),
  }));
  out.price_cents = price.price_cents ?? null;
  out.price_source = price.price_cents ? `amazon_${price.source}` : null;
  out.price_as_of = price.price_cents ? price.as_of : null;
  if (price.price_pending) out.price_pending = true;
  if (price.raw_error) out.price_error = price.raw_error;
  out.amazon_attempts = attempts;
  // Rate-limited pricing must never fail the whole lookup — catalog data still stands.
  return out;
}

// ---------------------------------------------------------------------------
// eBay sold comps (best effort)
// ---------------------------------------------------------------------------

/**
 * eBay's sold-item data lives in the Marketplace Insights API, which eBay only grants to approved apps.
 * If the connection or scope is missing, this returns null (never throws, never blocks a lookup).
 */
export async function ebaySoldComps(storeId, gtin) {
  try {
    const ebay = await import("./ebay.mjs");
    const status = await ebay.ebayConnectionStatus(storeId);
    if (!status?.connected || status?.disabled) return null;
    const q = gtin.upcA && gtin.gtin14.startsWith("00") ? gtin.upcA : gtin.ean13;
    const json = await ebay.ebayFetch(storeId, "GET", `/buy/marketplace_insights/v1_beta/item_sales/search?gtin=${encodeURIComponent(q)}&limit=20`);
    const sold = (json?.itemSales || [])
      .map((s) => ({
        title: clean(s.title),
        price_cents: Math.round(Number(s.lastSoldPrice?.value) * 100) || null,
        condition: clean(s.condition),
        sold_at: s.lastSoldDate || null,
      }))
      .filter((s) => s.price_cents);
    return {
      found: sold.length > 0,
      sold_comps: sold.slice(0, 20),
      median_cents: median(sold.map((s) => s.price_cents)),
      count: sold.length,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

function mergePackage(a, u) {
  const out = EMPTY_PKG();
  const from = {};
  for (const k of PKG_KEYS) {
    if (a?.[k] != null) {
      out[k] = a[k];
      from[k] = "amazon";
    } else if (u?.[k] != null) {
      out[k] = u[k];
      from[k] = "upcitemdb";
    }
  }
  const srcs = new Set(Object.values(from));
  const coverage = srcs.size === 0 ? null : srcs.size === 1 ? [...srcs][0] : "mixed";
  return { package: out, coverage };
}

function wordTokens(value) {
  return new Set(norm(value).split(/[^a-z0-9]+/).filter((token) => token.length > 3));
}

/** Brand and title share no real word — a mattress topper and a baseball tee, for example. */
function unrelatedProduct(a, b) {
  const brandA = clean(a?.brand);
  const brandB = clean(b?.brand);
  const titleA = clean(a?.title);
  const titleB = clean(b?.title);
  if (!brandA || !brandB || !titleA || !titleB) return false;
  if (norm(brandA) === norm(brandB)) return false;
  const left = wordTokens(titleA);
  const right = wordTokens(titleB);
  if (!left.size || !right.size) return false;
  for (const token of left) if (right.has(token)) return false;
  return true;
}

/**
 * Amazon search can return a different product for a barcode. Use that hit only when
 * its identifiers were accepted and its brand/title does not contradict the UPC lookup.
 */
function amazonAgrees(amazon, upc) {
  if (!amazon?.found) return false;
  if (amazon.identifier_match === false) return false;
  if (upc?.found && unrelatedProduct(amazon, upc)) return false;
  return true;
}

function titlesOverlap(a, b) {
  const left = norm(a);
  const right = norm(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

/** A saved catalog row that repeats an Amazon hit the UPC lookup contradicted. */
function savedCatalogContradicts(owned, payload) {
  if (!owned?.title || !payload?.amazon || !payload?.upcitemdb) return false;
  if (!unrelatedProduct(payload.amazon, payload.upcitemdb)) return false;
  return titlesOverlap(owned.title, payload.amazon.title) || norm(owned.brand) === norm(payload.amazon.brand);
}

export function mergeLookup(amazon, upc) {
  const A = amazonAgrees(amazon, upc) ? amazon : null;
  const U = upc?.found ? upc : null;
  const pick = (field) => {
    const a = clean(A?.[field]);
    if (a) return [a, "amazon"];
    const u = clean(U?.[field]);
    return u ? [u, "upcitemdb"] : [null, null];
  };

  const [title, titleSrc] = pick("title");
  const [brand, brandSrc] = pick("brand");
  // Prefer a real MPN; never keep bare digit retailer codes in merged.model.
  const pickModel = () => {
    const a = usableModelNumber(clean(A?.model));
    if (a) return [a, "amazon"];
    const u = usableModelNumber(clean(U?.model));
    return u ? [u, "upcitemdb"] : [null, null];
  };
  const [model, modelSrc] = pickModel();
  const [description, descSrc] = pick("description");
  const [category] = pick("category");
  const [asin, asinSrc] = A?.asin ? [A.asin, "amazon"] : U?.asin ? [U.asin, "upcitemdb"] : [null, null];
  const { package: pkg, coverage: pkgSrc } = mergePackage(A?.package, U?.package);

  const useAmazonImages = Boolean(A?.images?.length);
  const images = useAmazonImages ? A.images : U?.images || [];
  const imagesSrc = images.length ? (useAmazonImages ? "amazon" : "upcitemdb") : null;

  let retail_cents = null;
  let retail_source = null;
  let retail_as_of = null;
  if (A?.price_cents) {
    retail_cents = A.price_cents;
    retail_source = A.price_source;
    retail_as_of = A.price_as_of;
  } else if (U?.price_cents) {
    retail_cents = U.price_cents;
    retail_source = U.price_source;
    retail_as_of = U.price_as_of;
  }
  const msrp_cents = A?.msrp_cents || U?.msrp_cents || null;

  const disagreements = [];
  if (A && U) {
    for (const field of ["title", "brand", "model"]) {
      const a = clean(A[field]);
      const u = clean(U[field]);
      if (a && u && norm(a) !== norm(u)) disagreements.push({ field, amazon: a, upcitemdb: u });
    }
    if (A.asin && U.asin && norm(A.asin) !== norm(U.asin)) disagreements.push({ field: "asin", amazon: A.asin, upcitemdb: U.asin });
    for (const k of PKG_KEYS) {
      const a = A.package?.[k];
      const u = U.package?.[k];
      if (a != null && u != null && Math.abs(a - u) > Math.max(0.5, 0.15 * Math.max(a, u))) {
        disagreements.push({ field: `package.${k}`, amazon: a, upcitemdb: u });
      }
    }
  }

  const aspects = A?.aspects && typeof A.aspects === "object" && Object.keys(A.aspects).length
    ? A.aspects
    : U?.aspects && typeof U.aspects === "object" && Object.keys(U.aspects).length
      ? U.aspects
      : {};

  return {
    amazonAccepted: Boolean(A),
    merged: {
      title,
      brand,
      model,
      description,
      features: A?.features || [],
      aspects,
      package: pkg,
      images,
      category,
      asin,
      msrp_cents,
      retail_cents,
      retail_source,
      retail_as_of,
      disagreements,
      // True when neither source returned a usable catalog hit.
      not_found: !A && !U,
    },
    fieldCoverage: {
      title: titleSrc,
      brand: brandSrc,
      model: modelSrc,
      price: retail_cents ? (A?.price_cents ? "amazon" : "upcitemdb") : null,
      description: descSrc,
      package: pkgSrc,
      images: imagesSrc,
      asin: asinSrc,
      aspects: Object.keys(aspects).length ? (A?.aspects && Object.keys(A.aspects).length ? "amazon" : "upcitemdb") : null,
    },
  };
}

/** True when Amazon alone filled every field we care about (so UPCitemdb's free quota can be spared). */
export function amazonIsComplete(a) {
  return Boolean(
    a?.found &&
      a.title &&
      a.brand &&
      a.model &&
      a.description &&
      a.images?.length &&
      a.price_cents &&
      PKG_KEYS.every((k) => a.package?.[k] != null),
  );
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

async function readCache(sb, gtin14) {
  try {
    const { data, error } = await sb.from("upc_lookup_cache").select("*").eq("gtin14", gtin14).maybeSingle();
    if (error || !data?.payload) return null;
    // A stored lookup is the result. A later scan does not spend another paid call.
    return data;
  } catch {
    return null;
  }
}

async function writeCache(sb, gtin14, result) {
  try {
    const { cached: _c, ...payload } = result;
    const { error } = await sb.from("upc_lookup_cache").upsert(
      {
        gtin14,
        payload,
        amazon: result.amazon,
        upcitemdb: result.upcitemdb,
        ebay: result.ebay,
        looked_up_at: result.looked_up_at,
      },
      { onConflict: "gtin14" },
    );
    if (error) console.log("upc_cache_write_failed", error.message);
    return !error;
  } catch (e) {
    console.log("upc_cache_write_failed", String(e?.message || e));
    return false;
  }
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/**
 * @param {string} storeId
 * @param {string} rawCode  scanned barcode (UPC-A, UPC-E, EAN-13, GTIN-14)
 * @param {{ force?: boolean, compareUpcitemdb?: boolean, skipEbay?: boolean, deps?: object }} [opts]
 *   force: bypass cache. compareUpcitemdb: call UPCitemdb even if Amazon is complete (to detect disagreements).
 */
export async function lookupUpc(storeId, rawCode, opts = {}) {
  const gtin = normalizeGtin(rawCode);
  if (!gtin.ok) {
    throw Object.assign(new Error(`invalid_gtin: ${gtin.issue}`), { status: 400, code: "invalid_gtin" });
  }
  const gtinOut = { gtin14: gtin.gtin14, upcA: gtin.upcA, ean13: gtin.ean13 };
  const deps = {
    catalogByIdentifier: catalogItemByIdentifier,
    priceByAsin: competitivePriceByAsin,
    upcitemdb: upcitemdbLookup,
    ebayComps: ebaySoldComps,
    sb: null,
    ...(opts.deps || {}),
  };
  const sb = deps.sb || serviceClient();

  // Background dimension enrichment must not rewrite a staff-confirmed Floor product.
  // Catalog and UPCitemdb run together; Amazon pricing and eBay are irrelevant here.
  if (opts.dimensionsOnly) {
    deps.skipPrice = true;
    const code = gtin.gtin14.startsWith("00") ? gtin.upcA : gtin.ean13;
    const [amazon, upcitemdb] = await Promise.all([
      amazonLookup(storeId, gtin, deps), deps.upcitemdb(code),
    ]);
    return { gtin: gtinOut, amazon, upcitemdb };
  }

  // Own product DB first (shared across stores) — permanent edits beat cache/API.
  // A saved row that repeats a contradicted Amazon hit is left in place and not shown.
  let preserveContradictedSave = false;
  let cachedHit = null;
  if (!opts.force) {
    const owned = await readFloorProduct(sb, gtin.gtin14);
    cachedHit = await readCache(sb, gtin.gtin14);
    preserveContradictedSave = savedCatalogContradicts(owned, cachedHit?.payload);
    if (!preserveContradictedSave && owned && (owned.brand || owned.model || owned.title)) {
      const merged = productToMerged(owned);
      if (!merged.images?.length && !cachedHit?.payload?.stock_photo_checked) {
        try {
          const { catalogStockPhotos, stockPhotoSearchTimed } = await import("./receive-stock-photos.mjs");
          const foundPhotos = await stockPhotoSearchTimed(catalogStockPhotos(storeId, { brand: merged.brand, title: merged.title }), 20000);
          const images = foundPhotos.images || [];
          if (images.length) {
            merged.images = images;
            await sb.from("floor_products").update({ images, updated_at: new Date().toISOString() }).eq("gtin14", gtin.gtin14);
          } else if (!foundPhotos.timedOut && cachedHit?.payload) {
            await sb.from("upc_lookup_cache").update({
              payload: { ...cachedHit.payload, stock_photo_checked: true },
            }).eq("gtin14", gtin.gtin14);
          }
        } catch { /* a product with no catalog photo still receives */ }
      }
      return {
        gtin: gtinOut,
        cached: false,
        floor_product: true,
        amazon: { found: false, skipped: "floor_product" },
        upcitemdb: { found: false, skipped: "floor_product" },
        ebay: null,
        merged,
        stock_photos: (merged.images || []).slice(0, 6).map((url) => ({ url, source: "catalog" })),
        fieldCoverage: {
          title: "floor_product",
          brand: "floor_product",
          model: "floor_product",
          price: null,
          description: merged.description ? "floor_product" : null,
          package: PKG_KEYS.some((k) => merged.package?.[k] != null) ? "floor_product" : null,
          images: merged.images?.length ? "floor_product" : null,
          asin: merged.asin ? "floor_product" : null,
          aspects: Object.keys(merged.aspects || {}).length ? "floor_product" : null,
        },
        looked_up_at: owned.updated_at || new Date().toISOString(),
      };
    }
  }

  // A store label can collide with an unrelated manufacturer's UPC in public
  // catalogs. Trust an explicit Floor correction above; otherwise require a
  // photo/manufacturer barcode instead of returning a plausible wrong product.
  if (isStoreLabelBarcode(rawCode)) {
    return {
      gtin: gtinOut,
      cached: false,
      store_label: true,
      true_miss: true,
      warning: "This looks like a store sticker. Scan the manufacturer barcode if there is one.",
      merged: { not_found: true },
      amazon: { found: false, skipped: "store_label_barcode" },
      upcitemdb: { found: false, skipped: "store_label_barcode" },
      ebay: null,
    };
  }

    if (!opts.force && !preserveContradictedSave && cachedHit) {
    let payload = { ...cachedHit.payload, gtin: gtinOut, cached: !!1, /* pragma: allowlist secret */ looked_up_at: cachedHit.looked_up_at || cachedHit.payload?.looked_up_at || null };
    const havePhotos = (payload.stock_photos || payload.merged?.images || []).length > 0;
    if (!havePhotos && (payload.merged?.title || payload.merged?.brand) && !payload.stock_photo_checked) {
      try {
        const { catalogStockPhotos, stockPhotoSearchTimed } = await import("./receive-stock-photos.mjs");
        const foundPhotos = await stockPhotoSearchTimed(
          catalogStockPhotos(storeId, { brand: payload.merged?.brand, title: payload.merged?.title }),
          12000,
        );
        const images = foundPhotos.images || [];
        if (images.length) {
          const stock_photos = images.slice(0, 6).map((url) => ({ url, source: "amazon" })).filter((row) => keepStockPhoto(row));
          if (stock_photos.length) {
            payload.stock_photos = stock_photos;
            payload.merged = { ...(payload.merged || {}), images: stock_photos.map((row) => row.url) };
            payload.fieldCoverage = { ...(payload.fieldCoverage || {}), images: "amazon" };
            await sb.from("upc_lookup_cache").update({ payload: { ...cachedHit.payload, stock_photos, merged: payload.merged, fieldCoverage: payload.fieldCoverage } }).eq("gtin14", gtin.gtin14);
          }
        } else if (!foundPhotos.timedOut) {
          await sb.from("upc_lookup_cache").update({
            payload: { ...cachedHit.payload, stock_photo_checked: !!1 /* pragma: allowlist secret */ },
          }).eq("gtin14", gtin.gtin14);
        }
      } catch { /* cached catalog without a photo still receives */ }
    }
    payload = await fillUpcLookupCardEnrich(storeId, sb, payload, rawCode, opts);
    return payload;
  }

  const amazon = await amazonLookup(storeId, gtin, deps);

  let upcitemdb;
  const code = gtin.gtin14.startsWith("00") ? gtin.upcA : gtin.ean13;
  if (amazonIsComplete(amazon) && !opts.compareUpcitemdb) {
    upcitemdb = { found: false, skipped: "amazon_complete" };
  } else {
    upcitemdb = await deps.upcitemdb(code);
  }

  const ebay = opts.skipEbay ? null : await deps.ebayComps(storeId, gtin).catch(() => null);

  // ePID images are keyed by the scanned GTIN and take precedence over Amazon
  // catalog alternates. A result without one unambiguous ePID contributes none.
  let ebayCatalog = null;
  if (!opts.skipEbay) {
    try {
      const { catalogProductByGtin } = await import("./ebay-catalog.mjs");
      ebayCatalog = await catalogProductByGtin(gtin.upcA || gtin.ean13 || gtin.gtin14);
    } catch { /* Catalog image lookup is optional; the barcode catalog still resolves normally. */ }
  }

  const { merged, fieldCoverage, amazonAccepted } = mergeLookup(amazon, upcitemdb);
  const acceptedAmazon = amazonAccepted ? amazon : {
    ...amazon,
    found: false,
    skipped: amazon?.found ? "unrelated_product" : amazon?.skipped,
  };

  // Costco club packs / 4999 stickers: fill gaps Amazon + UPCitemdb missed.
  let costco = null;
  const needsCostco =
    opts.costco !== false &&
    (!amazonAccepted || !amazon.found || !merged.title || !merged.images?.length || /^4999/.test(gtin.upcA || ""));
  if (needsCostco && (opts.costcoItemNumber || opts.costcoBrand || opts.costcoDescription || merged.title || merged.brand)) {
    try {
      const { resolveCostcoPack } = await import("./costco-lookup.mjs");
      costco = await resolveCostcoPack({
        itemNumber: opts.costcoItemNumber || null,
        brand: opts.costcoBrand || merged.brand,
        description: opts.costcoDescription || merged.title,
        title: merged.title,
        upc: gtin.upcA || gtin.ean13,
      });
      if (costco?.found) {
        if (!merged.title && costco.title) {
          merged.title = costco.title;
          fieldCoverage.title = costco.via || "costco";
        }
        if (!merged.brand && costco.brand) {
          merged.brand = costco.brand;
          fieldCoverage.brand = costco.via || "costco";
        }
        if (!merged.model && costco.model) {
          merged.model = costco.model;
          fieldCoverage.model = costco.via || "costco";
        }
        if (!merged.description && costco.description) {
          merged.description = costco.description;
          fieldCoverage.description = costco.via || "costco";
        }
        if ((!merged.images || !merged.images.length) && costco.images?.length) {
          merged.images = costco.images;
          fieldCoverage.images = costco.via || "costco";
        }
        if (costco.aspects && typeof costco.aspects === "object") {
          merged.aspects = { ...costco.aspects, ...(merged.aspects || {}) };
          if (!fieldCoverage.aspects) fieldCoverage.aspects = costco.via || "costco";
        }
        merged.not_found = !(merged.title || merged.brand);
        if (costco.manufacturer_upc) merged.manufacturer_upc = costco.manufacturer_upc;
      }
    } catch {
      costco = { found: false, raw_error: "costco_lookup_failed" };
    }
  }

  const photoRows = [
    ...(ebayCatalog?.epid ? (ebayCatalog.imageUrls || []).map((url) => ({ url, source: "ebay_catalog" })) : []),
    ...(acceptedAmazon.found ? (acceptedAmazon.images || []).map((url) => ({ url, source: "amazon" })) : []),
    ...(upcitemdb.images || []).map((url) => ({ url, source: "upcitemdb" })),
    ...(costco?.found ? (costco.images || []).map((url) => ({ url, source: costco.via || "costco" })) : []),
  ];
  const seenPhotoUrls = new Set();
  let stock_photos = photoRows.filter((row) => {
    if (!row.url || seenPhotoUrls.has(row.url) || !keepStockPhoto(row)) return false;
    seenPhotoUrls.add(row.url);
    return true;
  }).slice(0, 6);
  if (stock_photos.length) {
    merged.images = stock_photos.map((row) => row.url);
    fieldCoverage.images = stock_photos[0].source;
  } else if (merged.title || merged.brand) {
    // Barcode catalog hit with no GTIN images (common for some ASINs) — search by title.
    try {
      const { catalogStockPhotos, stockPhotoSearchTimed } = await import("./receive-stock-photos.mjs");
      const foundPhotos = await stockPhotoSearchTimed(
        catalogStockPhotos(storeId, { brand: merged.brand, title: merged.title }),
        12000,
      );
      const images = foundPhotos.images || [];
      if (images.length) {
        for (const url of images.slice(0, 6)) {
          if (!url || seenPhotoUrls.has(url) || !keepStockPhoto({ url, source: "amazon" })) continue;
          seenPhotoUrls.add(url);
          stock_photos.push({ url, source: "amazon" });
        }
        if (stock_photos.length) {
          merged.images = stock_photos.map((row) => row.url);
          fieldCoverage.images = "amazon";
        }
      }
    } catch { /* receive still works without a catalog photo */ }
  }
  // Prefer pack/variant phrase over bare digit retailer codes for item specifics.
  const specifics = itemSpecificsFromLookup({
    model: merged.model,
    aspects: merged.aspects,
    title: merged.title,
    brand: merged.brand,
  });
  if (specifics) merged.model = specifics;
  const never = amazonNeverListReason({ title: merged.title, brand: merged.brand, model: merged.model, category: merged.category });
  if (never) merged.never_list_reason = never;

  const result = {
    gtin: gtinOut,
    cached: false,
    amazon: acceptedAmazon,
    upcitemdb,
    ebay,
    ebay_catalog: ebayCatalog,
    costco,
    stock_photos,
    merged,
    fieldCoverage,
    looked_up_at: new Date().toISOString(),
  };

  // True miss → log for paid-DB evaluation / photo fallback. Transient errors skipped.
  const catalogHit = Boolean((amazonAccepted && amazon.found) || upcitemdb.found || costco?.found);
  if (!amazon.found && !upcitemdb.found && !costco?.found) {
    const missId = await logUpcMiss(sb, {
      gtin,
      rawCode,
      storeId,
      amazon,
      upcitemdb,
      amazonAttempts: amazon.amazon_attempts || null,
    });
    if (missId) result.miss_id = missId;
    result.true_miss = !amazon.raw_error && !upcitemdb.raw_error;
  } else if (!preserveContradictedSave && (merged.title || merged.brand)) {
    const src = amazonAccepted && amazon.found ? "amazon" : upcitemdb.found ? "upcitemdb" : "lookup";
    await saveFloorProduct(sb, gtin, merged, { source: src });
  }

  // Don't cache hard failures. Pricing rate-limits are OK to cache catalog without price
  // (price_pending) so the next scan still gets title/dims instantly.
  const hardFail = Boolean(amazon.raw_error && !amazon.found) || Boolean(upcitemdb.raw_error && !upcitemdb.found && !amazon.found && !costco?.found);
  const pricingOnlyPending = Boolean(amazon.price_pending || amazon.price_error === "amazon_pricing_rate_limited");
  if (!preserveContradictedSave && !hardFail && catalogHit) {
    if (pricingOnlyPending && !amazon.price_cents) {
      // Cache catalog; leave price null so a later force can refresh pricing.
      const toCache = {
        ...result,
        amazon: { ...amazon, price_pending: true },
        merged: { ...merged, retail_cents: merged.retail_cents || upcitemdb.price_cents || null },
      };
      await writeCache(sb, gtin.gtin14, toCache);
    } else if (!amazon.price_error || pricingOnlyPending || costco?.found) {
      await writeCache(sb, gtin.gtin14, result);
    } else {
      result.cache_skipped = "transient_error";
    }
  } else if (!catalogHit) {
    result.cache_skipped = "transient_error";
  }

  // System 2: same ask + photo enrich as AI identify when barcode catalog left gaps.
  return fillUpcLookupCardEnrich(storeId, sb, result, rawCode, opts);
}

/** System 2 fill for thin UPC catalog hits (title without ask and/or photos). */
async function fillUpcLookupCardEnrich(storeId, sb, result, rawCode, opts = {}) {
  if (!result?.merged?.title && !result?.merged?.brand) return result;
  const haveRetail = Number(result.merged?.retail_cents || result.amazon?.price_cents || 0) > 0
    || Number(result.receive?.manifest_retail_cents || 0) > 0;
  const havePhotos = (result.stock_photos || []).length > 0 || (result.merged?.images || []).length > 0;
  if (haveRetail && havePhotos) return result;
  try {
    const { fillLookupCardFromEnrich } = await import("./receive-identify-enrich.mjs");
    const deps = opts.deps && typeof opts.deps === "object" ? opts.deps : {};
    const fill = opts.fillLookupCardFromEnrich || deps.fillLookupCardFromEnrich || fillLookupCardFromEnrich;
    return await fill(result, {
      storeId,
      sb,
      upc: String(rawCode || result.gtin?.upcA || "").replace(/\D/g, ""),
    }, { ...opts, ...deps });
  } catch {
    return result;
  }
}
