/**
 * Resolve manufacturer carton / Code-128 SKUs for Receive (scan + photo).
 * Returns the same card shape upc-lookup uses so ReceivePanel can fill the form.
 */
import {
  extractManufacturerCodes,
  isManufacturerCode,
  manufacturerCodeCandidates,
  normalizeManufacturerCode,
} from "../../shared/manufacturer-code.mjs";
import { serviceClient } from "./server.mjs";
import { catalogItemByIdentifier, competitivePriceByAsin, parseCatalogItem, marketplaceId, spapiFetch } from "./amazon.mjs";
import { catalogStockPhotos } from "./receive-stock-photos.mjs";
import { isAccessoryListing } from "./stock-photo-match.mjs";

const EMPTY_PKG = () => ({ length_in: null, width_in: null, height_in: null, weight_lb: null });

/** Curated carton codes when Amazon keywords are noisy. Expand as clerks hit more boxes. */
const KNOWN = {
  KF020315: {
    brand: "FUFU&GAGA",
    model: "KF020315-01+02",
    title: "FUFU&GAGA Contemporary Modern White Kitchen Pantry Cabinet",
    description:
      "Freestanding contemporary white pantry / storage cabinet with tempered glass doors and adjustable shelves. Flat-pack furniture; often ships in two cartons.",
    category: "Furniture > Kitchen Storage > Pantries",
    upc: "763704758256",
    package: { length_in: 53.3, width_in: 20.1, height_in: 9.1, weight_lb: 100 },
    note: "Carton code KF020315US… — confirm both packages arrived before assembly.",
  },
  "KF020315US": {
    brand: "FUFU&GAGA",
    model: "KF020315-01+02",
    title: "FUFU&GAGA Contemporary Modern White Kitchen Pantry Cabinet",
    description:
      "Freestanding contemporary white pantry / storage cabinet with tempered glass doors and adjustable shelves. Flat-pack furniture; often ships in two cartons.",
    category: "Furniture > Kitchen Storage > Pantries",
    upc: "763704758256",
    package: { length_in: 53.3, width_in: 20.1, height_in: 9.1, weight_lb: 100 },
    note: "Carton code KF020315US… — confirm both packages arrived before assembly.",
  },
  "KF020315-01": {
    brand: "FUFU&GAGA",
    model: "KF020315-01+02",
    title: "FUFU&GAGA Contemporary Modern White Kitchen Pantry Cabinet",
    description:
      "Freestanding contemporary white pantry / storage cabinet with tempered glass doors and adjustable shelves.",
    category: "Furniture > Kitchen Storage > Pantries",
    upc: "763704758256",
    package: { length_in: 53.3, width_in: 20.1, height_in: 9.1, weight_lb: 100 },
  },
  "KF020315-05": {
    brand: "MOUMON",
    model: "KF020315-05+06",
    title: "MOUMON Large Pantry Cabinet Grey-Greenish (47.2\" W)",
    description: "Large pantry cabinet with drawers and glass doors. Flat-pack; usually two cartons.",
    category: "Furniture > Kitchen Storage > Pantries",
    package: { length_in: 53.3, width_in: 20.1, height_in: 9.1, weight_lb: 100 },
  },
  "KF020315-03": {
    brand: "MOUMON",
    model: "KF020315-03+04",
    title: "MOUMON Large Pantry Cabinet Black (47.2\" W)",
    description: "Large pantry cabinet with drawers and glass doors. Flat-pack; usually two cartons.",
    category: "Furniture > Kitchen Storage > Pantries",
    package: { length_in: 53.3, width_in: 20.1, height_in: 9.1, weight_lb: 100 },
  },
  "HOGA-F2240": {
    brand: "Tribesigns",
    model: "HOGA-F2240",
    title: "Tribesigns 24\" Modern Side Table / End Table (Trapezoid Base)",
    description:
      "Two-tier narrow wooden side table / nightstand with trapezoid base. Flat-pack furniture; carton often labeled HOGA-F2240.",
    category: "Furniture > Living Room > End Tables",
    upc: "078756714694",
    asin: "B0FDWGXTP4",
    package: { length_in: 28.15, width_in: 18.31, height_in: 5.63, weight_lb: 34.17 },
    note: "Carton SKU HOGA-F2240 (Tribesigns / Little Tree). Confirm color and single vs set-of-2 before listing.",
  },
  "F2240": {
    brand: "Tribesigns",
    model: "HOGA-F2240",
    title: "Tribesigns 24\" Modern Side Table / End Table (Trapezoid Base)",
    description:
      "Two-tier narrow wooden side table / nightstand with trapezoid base. Flat-pack furniture; carton often labeled HOGA-F2240.",
    category: "Furniture > Living Room > End Tables",
    upc: "078756714694",
    asin: "B0FDWGXTP4",
    package: { length_in: 28.15, width_in: 18.31, height_in: 5.63, weight_lb: 34.17 },
  },
  "H26004": {
    brand: "oneinmil",
    model: "H26004",
    title: "oneinmil Farmhouse Coffee Table with Storage Organizer, Square",
    description:
      "Square farmhouse coffee table with barn-door storage. Carton compliance label often lists color variants H26004BR / H26004WH / H26004BU.",
    category: "Furniture > Living Room > Coffee Tables",
    upc: "724156457524",
    asin: "B0CJTVC8T5",
    package: { length_in: null, width_in: null, height_in: null, weight_lb: null },
    note: "Confirm color: BR rustic brown, WH white, BU blue/variant. Label may list all three models.",
  },
  "H26004BR": {
    brand: "oneinmil",
    model: "H26004BR",
    title: "oneinmil Farmhouse Coffee Table with Storage Organizer, Rustic Brown",
    description: "Square farmhouse coffee table with barn-door storage, rustic brown.",
    category: "Furniture > Living Room > Coffee Tables",
    upc: "724156457524",
    asin: "B0CJTVC8T5",
  },
  "H26004WH": {
    brand: "oneinmil",
    model: "H26004WH",
    title: "oneinmil Farmhouse Coffee Table with Storage Organizer, White",
    description: "Square farmhouse coffee table with barn-door storage, white.",
    category: "Furniture > Living Room > Coffee Tables",
    upc: "724156457456",
    asin: "B0CJTVSL52",
  },
  "H26004BU01A": {
    brand: "oneinmil",
    model: "H26004BU01A",
    title: "oneinmil Farmhouse Coffee Table with Storage Organizer (H26004BU)",
    description: "Square farmhouse coffee table with barn-door storage; carton model H26004BU01A.",
    category: "Furniture > Living Room > Coffee Tables",
  },
  "CTG-PB-0013": {
    brand: "Seeday",
    model: "CTG-PB-0013",
    title: "Seeday Farmhouse Nightstand with Charging Station, Dark / Black",
    description:
      "Seeday farmhouse nightstand with charging (USB/USB-C/outlets). Carton MODEL CTG-PB-0013; boards in this carton are dark/black — do not use light woodgrain stock photos from sibling SKUs (CTG-PB-0006).",
    category: "Furniture > Bedroom > Nightstands",
    note: "Confirm drawer count and charging station before listing. Wrong Amazon sibling photos are common for CTG-PB-* codes.",
  },
  "PB-0013": {
    brand: "Seeday",
    model: "CTG-PB-0013",
    title: "Seeday Farmhouse Nightstand with Charging Station, Dark / Black",
    description:
      "Seeday farmhouse nightstand with charging. Carton MODEL CTG-PB-0013; finish is dark/black in this carton.",
    category: "Furniture > Bedroom > Nightstands",
  },
  "DZT-70-R3": {
    brand: "NINESTARS",
    model: "DZT-70-R3",
    title: "NINESTARS Dual Compartment Motion Sensor Can, 18.5 Gallon (70L)",
    description:
      "Stainless dual-compartment motion sensor trash can. Carton Model DZT-70-R3 (not bag retention rings or sibling DZT-70-11R).",
    category: "Home > Kitchen > Trash Cans",
  },
  "DZT70R3": {
    brand: "NINESTARS",
    model: "DZT-70-R3",
    title: "NINESTARS Dual Compartment Motion Sensor Can, 18.5 Gallon (70L)",
    description:
      "Stainless dual-compartment motion sensor trash can. Carton Model DZT-70-R3 (not bag retention rings or sibling DZT-70-11R).",
    category: "Home > Kitchen > Trash Cans",
  },
};

function clean(v) {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Finish suffix on carton codes (V81281BR / H26004WH). */
function manufacturerFinishSuffix(code) {
  const want = normalizeManufacturerCode(code);
  const match = want.match(/(BR|WH|BK|BU|BN|GR|GY|OE|NT|WAL|WHT|BLK)\d*[A-Z]?$/i);
  return match ? match[1].toUpperCase().replace(/^WHT$/, "WH").replace(/^BLK$/, "BK") : "";
}

/** Require Amazon MPN/title to mention the scanned carton code (not a sibling SKU). */
function amazonModelMatches(code, item) {
  const want = normalizeManufacturerCode(code);
  if (!want) return !!0;
  const titleBlob = `${item?.title || ""} ${item?.model || ""} ${item?.part_number || ""}`;
  const hay = normalizeManufacturerCode(
    [item?.model, item?.part_number, item?.title, item?.asin].filter(Boolean).join(" "),
  );
  if (!hay) return !!0;
  if (hay.includes(want)) return !!1;
  // Color-suffixed scans: H26004BR may list as H26004 — but never a conflicting finish,
  // and never a finish-less white Amazon default for a bronze carton code.
  const stem = want.replace(/(BR|WH|BK|BU|BN|GR|GY|OE|NT|WAL|WHT|BLK)\d*[A-Z]?$/i, "");
  if (stem.length >= 5 && stem !== want && hay.includes(stem)) {
    const wantFinish = manufacturerFinishSuffix(want);
    if (wantFinish) {
      const sibling = hay.match(new RegExp(`${stem}(BR|WH|BK|BU|BN|WHT|BLK)`, "i"));
      if (sibling) {
        const got = sibling[1].toUpperCase().replace(/^WHT$/, "WH").replace(/^BLK$/, "BK");
        if (got && got !== wantFinish) return !!0;
      }
      if (wantFinish === "BR"
        && /\bwhite\b|\bwht\b|powder[\s-]*coat/i.test(titleBlob)
        && !/\bbronze\b|\borb\b|oil[\s-]*rubbed/i.test(titleBlob)) {
        return !!0;
      }
      if (wantFinish === "WH"
        && /\bbronze\b|\borb\b|oil[\s-]*rubbed|\bblack\b/i.test(titleBlob)
        && !/\bwhite\b/i.test(titleBlob)) {
        return !!0;
      }
      const finishCue = wantFinish === "BR" ? /\bbronze\b|\borb\b|oil[\s-]*rubbed/i
        : wantFinish === "WH" ? /\bwhite\b|\bwht\b|powder/i
        : wantFinish === "BK" ? /\bblack\b|\bmatte/i
        : null;
      // Stem-only hit without finish words → wrong-color MAIN photos (white for V81281BR).
      if (finishCue && !finishCue.test(titleBlob)) return !!0;
    }
    return !!1;
  }
  return !!0;
}


function cardFromKnown(code, known) {
  const merged = {
    title: known.title,
    brand: known.brand,
    model: known.model,
    description: known.description || null,
    category: known.category || null,
    features: [],
    aspects: {
      Brand: known.brand,
      MPN: known.model,
      ...(known.note ? { Notes: known.note } : {}),
    },
    package: { ...EMPTY_PKG(), ...(known.package || {}) },
    images: [],
    asin: known.asin || null,
    msrp_cents: null,
    retail_cents: null,
    retail_source: null,
    retail_as_of: null,
    disagreements: [],
    not_found: !!0,
    manufacturer_code: code,
  };
  return {
    ok: !!1,
    prewarmed: !!0,
    cached: !!0,
    manufacturer_code: code,
    gtin: known.upc
      ? { gtin14: known.upc.padStart(14, "0"), upcA: known.upc.length === 12 ? known.upc : null, ean13: known.upc.length >= 13 ? known.upc.slice(-13) : null }
      : { gtin14: null, upcA: null, ean13: null },
    amazon: { found: !!0, skipped: "manufacturer_code" },
    upcitemdb: { found: !!0, skipped: "manufacturer_code" },
    ebay: null,
    merged,
    stock_photos: [],
    fieldCoverage: {
      title: "manufacturer_code",
      brand: "manufacturer_code",
      model: "manufacturer_code",
      price: null,
      description: merged.description ? "manufacturer_code" : null,
      package: Object.values(merged.package).some((n) => n != null) ? "manufacturer_code" : null,
      images: null,
    },
    looked_up_at: new Date().toISOString(),
  };
}

async function readCache(sb, code) {
  try {
    const { data } = await sb
      .from("manufacturer_code_cache")
      .select("code,payload,looked_up_at")
      .eq("code", code)
      .maybeSingle();
    return data || null;
  } catch {
    return null;
  }
}

async function writeCache(sb, code, aliases, payload) {
  try {
    await sb.from("manufacturer_code_cache").upsert(
      {
        code,
        aliases,
        payload,
        looked_up_at: new Date().toISOString(),
      },
      { onConflict: "code" },
    );
  } catch (err) {
    console.log("manufacturer_code_cache_write_failed", String(err?.message || err));
  }
}

async function amazonByKeywords(storeId, keywords, { code = "" } = {}) {
  const mp = marketplaceId();
  const path =
    `/catalog/2022-04-01/items?marketplaceIds=${mp}` +
    `&keywords=${encodeURIComponent(String(keywords).slice(0, 80))}` +
    `&includedData=summaries,attributes,images,dimensions,identifiers,productTypes&pageSize=5`;
  try {
    const json = await spapiFetch(storeId, "GET", path);
    const items = (json?.items || []).map(parseCatalogItem).filter(Boolean);
    // Prefer the sealed product over "compatible with" rings / lids / refills.
    const matched = items.filter((item) => item?.title && (!code || amazonModelMatches(code, item)));
    return matched.find((item) => !isAccessoryListing(item.title)) || null;
  } catch (err) {
    if (/Unauthorized|403|Access/.test(String(err?.message || err))) throw err;
    return null;
  }
}

function cardFromAmazon(code, item, priceCents) {
  const finish = manufacturerFinishSuffix(code);
  const finishColor = finish === "BR" ? "Oil Rubbed Bronze"
    : finish === "WH" ? "White"
    : finish === "BK" ? "Matte Black"
    : finish === "BU" ? "Blue"
    : "";
  const merged = {
    title: clean(item.title),
    brand: clean(item.brand),
    model: clean(item.model) || clean(item.part_number) || code,
    description: clean(item.description),
    category: clean(item.product_type) || clean(item.category),
    features: Array.isArray(item.features) ? item.features : [],
    aspects: {
      ...(item.brand ? { Brand: item.brand } : {}),
      ...(item.model || item.part_number ? { MPN: item.model || item.part_number } : {}),
      ...(finishColor ? { Color: finishColor } : {}),
    },
    package: item.package || EMPTY_PKG(),
    images: Array.isArray(item.images) ? item.images : [],
    asin: clean(item.asin)?.toUpperCase() || null,
    msrp_cents: null,
    retail_cents: priceCents || null,
    retail_source: priceCents ? "amazon" : null,
    retail_as_of: priceCents ? new Date().toISOString() : null,
    disagreements: [],
    not_found: !!0,
    manufacturer_code: code,
  };
  return {
    ok: !!1,
    prewarmed: !!0,
    cached: !!0,
    manufacturer_code: code,
    gtin: { gtin14: null, upcA: null, ean13: null },
    amazon: { found: !!1, asin: merged.asin, title: merged.title, brand: merged.brand, price_cents: priceCents || null },
    upcitemdb: { found: !!0, skipped: "manufacturer_code" },
    ebay: null,
    merged,
    stock_photos: (merged.images || []).slice(0, 6).map((url) => ({ url, source: "amazon" })),
    fieldCoverage: {
      title: "amazon",
      brand: merged.brand ? "amazon" : null,
      model: "amazon",
      price: priceCents ? "amazon" : null,
      description: merged.description ? "amazon" : null,
      package: Object.values(merged.package || {}).some((n) => n != null) ? "amazon" : null,
      images: merged.images?.length ? "amazon" : null,
    },
    looked_up_at: new Date().toISOString(),
  };
}


async function imagesForAsin(storeId, asin, deps = {}) {
  if (!asin) return [];
  try {
    const byAsin = await (deps.catalogByIdentifier || catalogItemByIdentifier)(storeId, "ASIN", asin);
    const urls = Array.isArray(byAsin?.item?.images) ? byAsin.item.images : [];
    return urls.filter((url) => typeof url === "string" && /^https:\/\//i.test(url)).slice(0, 6);
  } catch {
    return [];
  }
}

/** Fill stock photos for known seeds (empty images) and thin Amazon hits. */
async function enrichManufacturerStockPhotos(storeId, card, deps = {}) {
  if (!card?.merged?.title) return card;
  const existing = [
    ...(Array.isArray(card.stock_photos) ? card.stock_photos.map((row) => row?.url) : []),
    ...(Array.isArray(card.merged?.images) ? card.merged.images : []),
  ].filter((url) => typeof url === "string" && /^https:\/\//i.test(url));
  if (existing.length) {
    const urls = [...new Set(existing)].slice(0, 6);
    return {
      ...card,
      merged: { ...card.merged, images: urls },
      stock_photos: urls.map((url) => ({ url, source: "amazon" })),
      fieldCoverage: { ...(card.fieldCoverage || {}), images: card.fieldCoverage?.images || "amazon" },
    };
  }

  let urls = [];
  const asin = card.merged?.asin || card.amazon?.asin || null;
  if (asin) urls = await imagesForAsin(storeId, asin, deps);
  if (!urls.length) {
    const brand = String(card.merged?.brand || "").trim();
    const title = String(card.merged?.title || "").trim();
    const model = String(card.merged?.model || card.manufacturer_code || "").trim();
    const searchTitle = [title, model].filter(Boolean).join(" ").slice(0, 150);
    try {
      urls = await (deps.catalogStockPhotos || catalogStockPhotos)(storeId, {
        brand,
        title: searchTitle,
        color: String(card.merged?.aspects?.Color || "").trim(),
      });
    } catch {
      urls = [];
    }
  }
  if (!urls.length) return card;
  const unique = [...new Set(urls)].slice(0, 6);
  return {
    ...card,
    merged: { ...card.merged, images: unique, asin: card.merged?.asin || asin || null },
    stock_photos: unique.map((url) => ({ url, source: "amazon" })),
    fieldCoverage: { ...(card.fieldCoverage || {}), images: "amazon" },
  };
}

/**
 * @returns {Promise<object|null>} upc-lookup shaped card, or null when not a manufacturer code / not found
 */
export async function lookupManufacturerCode(storeId, raw, { force = !!0, deps = {} } = {}) {
  const extracted = extractManufacturerCodes(raw);
  if (!extracted.length && !isManufacturerCode(raw)) return null;
  const code = extracted[0] || normalizeManufacturerCode(raw);
  const candidates = manufacturerCodeCandidates(raw);
  const sb = deps.sb || serviceClient();

  if (!force) {
    for (const key of candidates) {
      const hit = await readCache(sb, key);
      if (hit?.payload?.merged?.title) {
        const cachedCard = { ...hit.payload, cached: !!1, manufacturer_code: code, looked_up_at: hit.looked_up_at };
        let card = await enrichManufacturerStockPhotos(storeId, cachedCard, deps);
        card = await fillManufacturerCardEnrich(storeId, card, deps);
        return card;
      }
    }
  }

  for (const key of candidates) {
    if (KNOWN[key]) {
      let card = cardFromKnown(code, KNOWN[key]);
      card = await enrichManufacturerStockPhotos(storeId, card, deps);
      card = await fillManufacturerCardEnrich(storeId, card, deps);
      await writeCache(sb, candidates[0], candidates, card);
      return card;
    }
  }

  // Prefer shorter model-ish tokens for Amazon (KF020315 / F2240 beat long carton strings).
  const searchKeys = [...candidates].sort((a, b) => a.length - b.length);
  let item = null;
  for (const key of searchKeys) {
    const queries = [key];
    if (/^HOGA/i.test(key) || /^F\d{3,}$/i.test(key)) {
      queries.push(`Tribesigns ${key}`);
      queries.push(`Tribesigns ${key.replace(/^HOGA-/i, "")}`);
    }
    queries.push(`${key} furniture OR cabinet OR table OR desk`);
    for (const q of queries) {
      const hit = await (deps.amazonKeywords || amazonByKeywords)(storeId, q, { code });
      if (hit?.title && amazonModelMatches(code, hit)) {
        if (isAccessoryListing(hit.title)) continue;
        item = hit;
        break;
      }
    }
    if (item?.title) break;
  }

  // If known UPC from a partial seed, try Amazon by UPC.
  if (!item) {
    for (const key of candidates) {
      const upc = KNOWN[key]?.upc;
      if (!upc) continue;
      try {
        const byUpc = await (deps.catalogByIdentifier || catalogItemByIdentifier)(storeId, "UPC", upc);
        if (byUpc?.item) {
          item = byUpc.item;
          break;
        }
      } catch { /* keep trying */ }
    }
  }

  if (!item?.title) return null;

  let priceCents = null;
  if (item.asin) {
    try {
      const priced = await (deps.priceByAsin || competitivePriceByAsin)(storeId, item.asin);
      priceCents = priced?.price_cents || null;
    } catch { /* catalog without price is still usable */ }
  }

  let card = cardFromAmazon(code, item, priceCents);
  card = await enrichManufacturerStockPhotos(storeId, card, deps);
  card = await fillManufacturerCardEnrich(storeId, card, deps);
  await writeCache(sb, candidates[0], candidates, card);
  return card;
}

/** System 2: same ask + photo enrich as AI identify when Amazon left gaps. */
async function fillManufacturerCardEnrich(storeId, card, deps = {}) {
  try {
    const { fillLookupCardFromEnrich } = await import("./receive-identify-enrich.mjs");
    return await (deps.fillLookupCardFromEnrich || fillLookupCardFromEnrich)(card, {
      storeId,
      sb: deps.sb || null,
      upc: String(card?.merged?.upc || card?.gtin?.upcA || "").replace(/\D/g, ""),
    }, deps);
  } catch {
    return card;
  }
}

export { KNOWN as KNOWN_MANUFACTURER_CODES };
