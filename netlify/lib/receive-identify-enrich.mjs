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
import { finishModelSku, finishSearchPhrase, finishSkuSuffix } from "./receive-stock-avenues.mjs";

const CACHE_PREFIX = "receive-enrich-v3-finish";
const CACHE_TTL_MS = 30 * 86400_000;

/** Carton finish from color, title, or model suffix (V81281BR → BR / Oil Rubbed Bronze). */
export function enrichWantedFinish(identity = {}) {
  const color = String(identity.color || "").trim();
  const title = String(identity.title || "").trim();
  const model = String(identity.model || "").trim().toUpperCase();
  const fromPhrase = finishSearchPhrase(color, title);
  if (fromPhrase) return { phrase: fromPhrase, suffix: finishSkuSuffix(color, title) || finishSkuSuffix(fromPhrase, "") };
  const suffixMatch = model.match(/(BR|WH|BK|NK|GD)$/i);
  if (suffixMatch) {
    const suffix = suffixMatch[1].toUpperCase();
    return { phrase: finishSearchPhrase(suffix, "") || suffix, suffix };
  }
  return { phrase: "", suffix: "" };
}

/** Hard reject white/black/nickel siblings when the carton finish is Oil Rubbed Bronze (BR). */
export function enrichFinishConflicts(identity = {}, candidate = {}) {
  const wanted = enrichWantedFinish(identity);
  if (!wanted.suffix && !wanted.phrase) return !!0; // pragma: allowlist secret
  const got = `${candidate.title || ""} ${candidate.brand || ""} ${candidate.model || ""} ${candidate.url || ""}`;
  const gotSuffix = finishSkuSuffix("", got) || (String(candidate.model || "").toUpperCase().match(/(BR|WH|BK|NK|GD)$/) || [])[1] || "";
  if (wanted.suffix && gotSuffix && wanted.suffix !== gotSuffix) return !!1; // pragma: allowlist secret
  // Text cues when the listing omits WH/BR codes.
  if (wanted.suffix === "BR") {
    if (/\bwhite\b|\bpowder[\s-]*coat|\bwht\b/i.test(got) && !/\bbronze\b|\borb\b|oil[\s-]*rubbed/i.test(got)) {
      return !!1; // pragma: allowlist secret
    }
  }
  if (wanted.suffix === "WH") {
    if (/\bbronze\b|\borb\b|oil[\s-]*rubbed|\bblack\b/i.test(got) && !/\bwhite\b/i.test(got)) {
      return !!1; // pragma: allowlist secret
    }
  }
  if (wanted.suffix === "BK") {
    if (/\bwhite\b|\bbronze\b|\borb\b|oil[\s-]*rubbed/i.test(got) && !/\bblack\b/i.test(got)) {
      return !!1; // pragma: allowlist secret
    }
  }
  return !!0; // pragma: allowlist secret
}

/**
 * Hard reject when a catalog/web hit is a different kind of product.
 * Example: outdoor light fixture carton must not pick up a voltage transformer.
 */
const PRODUCT_TYPE_GROUPS = [
  {
    name: "lighting",
    any: /\b(light|lighting|sconce|lantern|fixture|lamp|chandelier|flush\s*mount|wallchiere|pendant)\b/i,
  },
  {
    name: "transformer",
    any: /\b(transformer|voltage\s*converter|step\s*up\/?down|yinleader|ylg-?\d+)\b/i,
  },
  {
    name: "furniture",
    any: /\b(nightstand|dresser|sofa|cabinet|bookshelf|armoire|headboard|mattress)\b/i,
  },
  {
    name: "plumbing",
    any: /\b(faucet|vanity\s*sink|toilet|shower\s*door|bidet)\b/i,
  },
];

function productTypeHits(text) {
  const blob = String(text || "");
  return PRODUCT_TYPE_GROUPS.filter((group) => group.any.test(blob)).map((group) => group.name);
}

/** Whether candidate brand/title can stand in for the identified carton product. */
export function enrichIdentityAgrees(identity = {}, candidate = {}) {
  const wantBrand = String(identity.brand || "").trim();
  const wantTitle = String(identity.title || "").trim();
  const wantModel = String(identity.model || "").trim();
  const wantBlob = `${wantBrand} ${wantTitle} ${wantModel} ${identity.description || ""} ${identity.item_type || ""}`;
  const gotBrand = String(candidate.brand || "").trim();
  const gotTitle = String(candidate.title || candidate.product_name || "").trim();
  const gotBlob = `${gotBrand} ${gotTitle} ${candidate.category || ""} ${candidate.model || ""}`;
  if (!gotBlob.trim()) return !!0; // pragma: allowlist secret

  const wantTypes = productTypeHits(wantBlob);
  const gotTypes = productTypeHits(gotBlob);
  if (wantTypes.length && gotTypes.length && !wantTypes.some((type) => gotTypes.includes(type))) {
    return !!0; // pragma: allowlist secret
  }

  const wantBrandKey = wantBrand.toLowerCase().split(/[^a-z0-9]+/).find((word) => word.length > 2) || "";
  const gotBrandKey = gotBrand.toLowerCase().split(/[^a-z0-9]+/).find((word) => word.length > 2) || "";
  if (wantBrandKey && gotBrandKey && wantBrandKey !== gotBrandKey) {
    // Different real brands only OK when the model code is clearly shared.
    const modelKey = wantModel.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!(modelKey.length >= 5 && gotBlob.toLowerCase().includes(modelKey))) {
      return !!0; // pragma: allowlist secret
    }
  }

  // Transformer / converter listings are never a wet-location light fixture.
  if (/\btransformer\b|\bvoltage\s*converter\b/i.test(gotBlob)
    && /\b(light|sconce|lantern|fixture|lamp)\b/i.test(wantBlob)) {
    return !!0; // pragma: allowlist secret
  }
  if (enrichFinishConflicts(identity, {
    title: gotTitle,
    brand: gotBrand,
    model: candidate.model || "",
    url: candidate.url || "",
  })) {
    return !!0; // pragma: allowlist secret
  }
  return !!1; // pragma: allowlist secret
}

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
  const wanted = enrichWantedFinish(identity);
  const wantRound = /\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i
    .test(`${identity.title || ""} ${identity.description || ""} ${identity.item_type || ""}`);
  const scored = (Array.isArray(photos) ? photos : [])
    .filter((row) => enrichIdentityAgrees(identity, {
      title: row?.title || "",
      brand: row?.brand || "",
      category: row?.category || "",
      model: row?.model || "",
      url: row?.url || "",
    }))
    .map((row) => {
    const title = String(row?.title || "");
    const blob = `${title} ${row?.url || ""}`.toLowerCase();
    let score = 0;
    if (modelKey.length >= 4 && blob.includes(modelKey)) score += 8;
    if (wanted.suffix && blob.includes(wanted.suffix.toLowerCase())) score += 6;
    if (wanted.phrase && blob.includes(wanted.phrase.toLowerCase())) score += 6;
    if (wanted.suffix === "BR" && /\bbronze\b|\borb\b|oil[\s-]*rubbed/.test(blob)) score += 5;
    if (wanted.suffix === "BR" && /\bwhite\b|\bwht\b/.test(blob)) score -= 12;
    if (wanted.suffix === "WH" && /\bwhite\b/.test(blob)) score += 5;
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
    const amazonOk = !amazon?.asin || enrichIdentityAgrees(identity, {
      brand: amazon.brand || "",
      title: amazon.title || amazon.photos?.[0]?.title || identity.title,
      model: identity.model,
    });
    if (amazonOk) {
      if (amazon?.photos?.length) {
        amazonPhotos = amazon.photos.filter((row) => enrichIdentityAgrees(identity, {
          title: row?.title || "",
          brand: amazon.brand || identity.brand,
        }));
      }
      if (amazon?.asin) amazonAsin = amazon.asin;
      if (amazon?.retail_cents > 0) {
        return {
          retail_cents: amazon.retail_cents,
          source: amazon.source || "amazon",
          asin: amazonAsin,
          photos: amazonPhotos,
        };
      }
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
  const wanted = enrichWantedFinish({ brand, title, model, color });
  const finish = finishSearchPhrase(color, title) || wanted.phrase || String(color || "").trim();
  const sku = finishModelSku(model, finish || wanted.suffix, title) || String(model || "").trim();
  const shape = enrichShapeHint({ title, description, item_type, model });
  // Always put finish SKU + phrase first so white siblings lose to V81281BR / ORB.
  const query = [brand, sku || model, finish, "finish", shape, title]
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
      brand, title, model, color: finish || color, description, item_type,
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
  const wanted = enrichWantedFinish({ brand, title, model, color });
  const finishColor = String(color || "").trim() || wanted.phrase || "";
  const identity = { brand, title, model, upc, color: finishColor, description, item_type };
  const key = enrichCacheKey({ brand, title, model, color: finishColor, upc });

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
    lookupEnrichPrice({ ...identity, color: finishColor, storeId }, deps),
    lookupEnrichPhotos({ ...identity, color: finishColor }, deps),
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

/**
 * System 2 fill for a UPC / manufacturer lookup card when Amazon/UPCitemdb
 * returned a title but left ask and/or stock photos blank.
 * Same enrich path as finish_identify — not Gemini Google Search.
 */
export async function fillLookupCardFromEnrich(card, {
  storeId = null,
  sb = null,
  upc = "",
} = {}, deps = {}) {
  if (!card || typeof card !== "object") return card;
  const merged = card.merged && typeof card.merged === "object" ? card.merged : {};
  const brand = String(merged.brand || "").trim();
  const title = String(merged.title || "").trim();
  const model = String(merged.model || card.manufacturer_code || "").trim();
  if (!title && !brand && !model) return card;
  const color = String(merged.aspects?.Color || merged.aspects?.color || "").trim()
    || finishSearchPhrase("", `${title} ${model} ${card.manufacturer_code || ""}`)
    || "";
  const identity = {
    brand,
    title,
    model: finishModelSku(model, color, title) || model,
    color,
    description: String(merged.description || "").trim(),
    item_type: String(merged.category || "").trim(),
  };

  const haveRetail = Number(merged.retail_cents || card.amazon?.price_cents || 0) > 0
    || Number(card.receive?.manifest_retail_cents || 0) > 0;
  const existingPhotos = [
    ...(Array.isArray(card.stock_photos) ? card.stock_photos : []),
    ...((Array.isArray(merged.images) ? merged.images : []).map((url) => ({ url, source: "catalog" }))),
  ].filter((row) => row?.url && /^https:\/\//i.test(row.url));
  // Drop catalog photos that are a conflicting finish (white MAIN on a BR carton).
  const finishOkPhotos = existingPhotos.filter((row) => enrichIdentityAgrees(identity, {
    brand,
    title: row?.title || title,
    model,
    url: row?.url || "",
  }));
  if (haveRetail && finishOkPhotos.length) {
    if (finishOkPhotos.length !== existingPhotos.length) {
      return {
        ...card,
        stock_photos: finishOkPhotos.slice(0, 6),
        merged: {
          ...merged,
          images: finishOkPhotos.slice(0, 6).map((row) => row.url),
          aspects: {
            ...(merged.aspects || {}),
            ...(color ? { Color: color } : {}),
          },
        },
      };
    }
    return card;
  }

  const enrichIdentify = deps.enrichIdentifyCatalog || enrichIdentifyCatalog;
  let found;
  try {
    found = await enrichIdentify({
      sb: sb || deps.sb || null,
      storeId,
      brand: identity.brand,
      title: identity.title,
      model: identity.model,
      upc: String(upc || card.gtin?.upcA || card.gtin?.ean13 || "").replace(/\D/g, ""),
      color: identity.color,
      description: identity.description,
      item_type: identity.item_type,
    }, deps);
  } catch {
    return card;
  }
  if (!found?.retail_cents && !(found?.photos || []).length) {
    if (finishOkPhotos.length !== existingPhotos.length && finishOkPhotos.length) {
      return {
        ...card,
        stock_photos: finishOkPhotos.slice(0, 6),
        merged: {
          ...merged,
          images: finishOkPhotos.slice(0, 6).map((row) => row.url),
          aspects: {
            ...(merged.aspects || {}),
            ...(color ? { Color: color } : {}),
          },
        },
      };
    }
    return card;
  }

  let next = { ...card, merged: { ...merged } };
  if (color) {
    next.merged = {
      ...next.merged,
      aspects: { ...(next.merged.aspects || {}), Color: color },
      ...(identity.model && identity.model !== model ? { model: identity.model } : {}),
    };
  }
  if (!haveRetail && found.retail_cents > 0) {
    const source = String(found.source || "catalog").slice(0, 40);
    const asOf = new Date().toISOString();
    next.merged = {
      ...next.merged,
      retail_cents: found.retail_cents,
      retail_source: source,
      retail_as_of: asOf,
      not_found: !!0, // pragma: allowlist secret
    };
    next.amazon = {
      ...(next.amazon && typeof next.amazon === "object" ? next.amazon : {}),
      found: (next.amazon?.found || source === "amazon") ? !!1 : !!0, // pragma: allowlist secret
      price_cents: next.amazon?.price_cents || found.retail_cents,
      price_source: next.amazon?.price_source || source,
      price_as_of: next.amazon?.price_as_of || asOf,
      ...(found.asin ? { asin: next.amazon?.asin || found.asin } : {}),
    };
    next.fieldCoverage = {
      ...(next.fieldCoverage || {}),
      price: next.fieldCoverage?.price || source,
    };
  }
  // Replace missing or wrong-finish catalog photos with finish-aware enrich hits.
  if (!finishOkPhotos.length && (found.photos || []).length) {
    const photos = found.photos.slice(0, 6);
    next.stock_photos = photos;
    next.merged = {
      ...next.merged,
      images: photos.map((row) => row.url),
      ...(found.asin ? { asin: next.merged.asin || found.asin } : {}),
    };
    next.fieldCoverage = {
      ...(next.fieldCoverage || {}),
      images: photos[0]?.source || "catalog",
    };
  }
  return next;
}
