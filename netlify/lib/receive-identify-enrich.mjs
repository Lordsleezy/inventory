/**
 * Receive identify System 2 — catalog enrich (not Gemini).
 *
 * System 1 (vision) names the carton. This module fills ask + seed stock photos
 * from boring catalog/search APIs in parallel, with a per-SKU cache.
 *
 * Price order: UPCitemdb → eBay Browse → Amazon buy box.
 * Photos: DuckDuckGo image search + Amazon MAIN (parallel with price).
 * No Gemini Google Search on this path — that burned the Netlify timeout.
 */
import { createHash } from "node:crypto";
import { medianReference, upcOfferPrices } from "./receive-price.mjs";
import { finishModelSku, finishSearchPhrase } from "./receive-stock-avenues.mjs";

const CACHE_PREFIX = "receive-enrich-v2";
const CACHE_TTL_MS = 30 * 86400_000;

/** Carton line-art cues → prefer round/finial lanterns over rectangular siblings. */
export function enrichShapeHint({ title, description, item_type, model } = {}) {
  const blob = `${title || ""} ${description || ""} ${item_type || ""} ${model || ""}`;
  const bits = [];
  if (/\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i.test(blob)) {
    bits.push("round globe finial beveled glass lantern");
  } else if (/\blantern\b|\bdusk\s+to\s+dawn\b/i.test(blob)) {
    bits.push("lantern wall sconce");
  }
  return bits.join(" ");
}

/**
 * Rank web hits so VIANIS rectangular siblings lose to the round V81281 carton shape.
 * Prefer model code + round/finial/beveled; demote square/rectangular/farmhouse cage.
 */
export function rankEnrichPhotos(photos, identity = {}) {
  const modelKey = String(identity.model || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const wantRound = /\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i
    .test(`${identity.title || ""} ${identity.description || ""} ${identity.item_type || ""}`);
  const scored = (Array.isArray(photos) ? photos : []).map((row) => {
    const title = String(row?.title || "");
    const blob = `${title} ${row?.url || ""}`.toLowerCase();
    let score = 0;
    if (modelKey.length >= 4 && blob.includes(modelKey)) score += 8;
    if (/\bround\b|\bglobe\b|\bbulbous\b|\bfinial\b|\bbeveled\b/.test(blob)) score += 5;
    if (/\b19\.5\b|\b19 5\b/.test(blob)) score += 3;
    if (/\b(2|3|4)\s*-?\s*pack\b/.test(blob)) score -= 4;
    if (/\brectangular\b|\bsquare\b|\bfarmhouse\b|\bcage\b|\b22\s*"|\b22 in/.test(blob)) score -= 6;
    if (wantRound && /\bsquare\b|\brectangular\b/.test(blob)) score -= 4;
    // Marketing collages / lamp-post bundles are not the carton MAIN hero.
    if (/\bpost\b|\bpillar\b|\bcollage\b|\bbundle\b|\bset of\b/.test(blob)) score -= 5;
    return { row, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.row);
}

export function enrichCacheKey({ brand, title, model, color, upc } = {}) {
  const parts = [brand, model, color, upc, title]
    .map((value) => String(value || "").trim().toLowerCase().replace(/\s+/g, " "));
  if (!parts[0] && !parts[1] && !parts[4]) return null;
  return createHash("sha256").update(JSON.stringify([CACHE_PREFIX, ...parts])).digest("hex");
}

function centsFromPrices(prices, identity) {
  const reference = medianReference(prices || [], identity);
  let cents = reference?.median_cents ?? reference?.low_cents ?? null;
  if (!(cents > 0) && Array.isArray(prices) && prices.length) {
    const sorted = prices
      .map((row) => Math.round(Number(row.price_cents) || 0))
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    if (sorted.length) {
      const mid = Math.floor(sorted.length / 2);
      cents = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    }
  }
  return cents > 0 ? cents : null;
}

/** Catalog asking price only — no Gemini. */
export async function lookupEnrichPrice({
  brand, title, model, upc, color, storeId,
} = {}, deps = {}) {
  const identity = {
    brand: String(brand || "").trim(),
    title: String(title || "").trim(),
    model: String(model || "").trim(),
    upc: String(upc || "").replace(/\D/g, ""),
    color: String(color || "").trim(),
    unit_count: 1,
  };
  if (!identity.title && !identity.brand && !identity.model) {
    return { retail_cents: null, source: null, asin: null, photos: [] };
  }

  if (/^\d{8,14}$/.test(identity.upc)) {
    try {
      const upcitemdbLookup = deps.upcitemdbLookup || (await import("./upc-lookup.mjs")).upcitemdbLookup;
      const recorded = await upcitemdbLookup(identity.upc);
      const cents = centsFromPrices(upcOfferPrices(recorded, identity), identity);
      if (cents > 0) {
        return { retail_cents: cents, source: "upcitemdb", asin: null, photos: [] };
      }
    } catch { /* eBay / Amazon next */ }
  }

  let amazonPhotos = [];
  let amazonAsin = null;
  try {
    const lookupAmazon = deps.lookupAmazonRetailAndMainPhotos
      || (await import("./identify-web-retail.mjs")).lookupAmazonRetailAndMainPhotos;
    const amazon = await lookupAmazon(storeId, {
      brand: identity.brand,
      title: identity.title,
      model: identity.model,
      color: identity.color,
    }, deps);
    if (amazon?.photos?.length) amazonPhotos = amazon.photos;
    if (amazon?.asin) amazonAsin = amazon.asin;
    if (amazon?.retail_cents > 0) {
      return {
        retail_cents: amazon.retail_cents,
        source: amazon.source || "amazon",
        asin: amazonAsin,
        photos: amazonPhotos,
      };
    }
  } catch { /* eBay next */ }

  try {
    const receiveBrowsePrices = deps.receiveBrowsePrices
      || (await import("./ebay-catalog.mjs")).receiveBrowsePrices;
    const prices = await receiveBrowsePrices(identity);
    const cents = centsFromPrices(prices, identity);
    if (cents > 0) {
      return {
        retail_cents: cents,
        source: "ebay",
        asin: amazonAsin,
        photos: amazonPhotos,
      };
    }
  } catch { /* miss */ }

  return {
    retail_cents: null,
    source: amazonPhotos.length ? "amazon_photos_only" : null,
    asin: amazonAsin,
    photos: amazonPhotos,
  };
}

/** Web image search for the finish SKU — same query a human would type. */
export async function lookupEnrichPhotos({
  brand, title, model, color, description, item_type,
} = {}, deps = {}) {
  const finish = finishSearchPhrase(color, title) || String(color || "").trim();
  const sku = finishModelSku(model, finish, title) || String(model || "").trim();
  const shape = enrichShapeHint({ title, description, item_type, model });
  const query = [brand, sku || model, finish, shape, title]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  if (query.length < 6) return [];

  const searchProductImages = deps.searchProductImages
    || (await import("./visual-product-search.mjs")).searchProductImages;
  try {
    const hits = await searchProductImages(query);
    const mapped = (hits || [])
      .map((hit) => ({
        url: hit.image || hit.url,
        source: "web",
        shot: "product",
        title: hit.title || query,
      }))
      .filter((row) => row.url && /^https:\/\//i.test(row.url));
    // Prefer single-unit product shots over multipack collage listings.
    const singles = mapped.filter((row) => !/\b(2|3|4)\s*-?\s*pack\b/i.test(row.title || ""));
    const ranked = rankEnrichPhotos(singles.length ? singles : mapped, {
      title, model, description, item_type,
    });
    return ranked.slice(0, 6);
  } catch {
    return [];
  }
}

/**
 * Parallel catalog enrich: price + photos. Optional store cache.
 * @returns {Promise<{ retail_cents: number|null, source: string|null, photos: object[], asin: string|null, from_cache?: boolean }>}
 */
export async function enrichIdentifyCatalog({
  sb = null,
  storeId = null,
  brand, title, model, upc, color, description, item_type,
} = {}, deps = {}) {
  const identity = { brand, title, model, upc, color, description, item_type };
  const key = enrichCacheKey({ brand, title, model, color, upc });

  if (sb && storeId && key && !deps.skipCache) {
    try {
      const cached = await sb.from("video_scan_product_cache")
        .select("lookup,created_at")
        .eq("store_id", storeId)
        .eq("product_key", key)
        .maybeSingle();
      const row = cached?.data;
      const enrich = row?.lookup?.receive_enrich;
      if (enrich && Date.now() - Date.parse(row.created_at) < CACHE_TTL_MS) {
        return {
          retail_cents: enrich.retail_cents > 0 ? enrich.retail_cents : null,
          source: enrich.source || null,
          photos: Array.isArray(enrich.photos) ? enrich.photos : [],
          asin: enrich.asin || null,
          from_cache: !!1, // pragma: allowlist secret
        };
      }
    } catch { /* live lookup */ }
  }

  const [priced, webPhotos] = await Promise.all([
    lookupEnrichPrice({ ...identity, storeId }, deps),
    lookupEnrichPhotos(identity, deps),
  ]);

  const photos = [];
  const seen = new Set();
  const ranked = rankEnrichPhotos(
    [...(webPhotos || []), ...(priced?.photos || [])],
    identity,
  );
  for (const row of ranked) {
    const url = row?.url;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    photos.push(row);
    if (photos.length >= 6) break;
  }

  const result = {
    retail_cents: priced?.retail_cents > 0 ? priced.retail_cents : null,
    source: priced?.source || (photos.length ? "web_photos_only" : null),
    photos,
    asin: priced?.asin || null,
    from_cache: !!0, // pragma: allowlist secret
  };

  if (sb && storeId && key && (result.retail_cents || result.photos.length)) {
    try {
      await sb.from("video_scan_product_cache").upsert({
        store_id: storeId,
        product_key: key,
        lookup: {
          receive_enrich: {
            retail_cents: result.retail_cents,
            source: result.source,
            photos: result.photos,
            asin: result.asin,
          },
        },
        created_at: new Date().toISOString(),
      });
    } catch { /* cache is best-effort */ }
  }

  return result;
}
