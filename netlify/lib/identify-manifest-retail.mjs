/**
 * After AI / carton identify, attach Floor Unit Retail so Receive can auto-fill ask.
 * identify_manifest already returns a full Costco card; identify_only needs this lighter attach.
 * When no Floor line matches, callers may fall back to online catalog retail for ask.
 */
import { textConflictsWithNote } from "./clerk-note-identity.mjs";
import { findManifestLine } from "./costco-receive.mjs";
import { coerceRetailCents } from "./manifest-retail-cents.mjs";
import { matchScanToManifest } from "./receive-manifest-match.mjs";
import { medianReference, upcOfferPrices } from "./receive-price.mjs";

export { coerceRetailCents } from "./manifest-retail-cents.mjs";

/** Merge Unit Retail (+ item # / UPC) onto an identify card without replacing catalog fields. */
export function mergeIdentifyManifestRetail(card, ref) {
  if (!ref || (!ref.retail_cents && !ref.item_number)) return card;
  const base = card && typeof card === "object" ? card : {};
  const retail = coerceRetailCents(ref.retail_cents);
  const receive = {
    ...(base.receive || {}),
    suggested: !!1, // pragma: allowlist secret
    item_number: ref.item_number || base.receive?.item_number || null,
    manifest_retail_cents: retail != null ? retail : (coerceRetailCents(base.receive?.manifest_retail_cents) ?? null),
    manifest_id: ref.manifest_id || base.receive?.manifest_id || null,
    lot_id: ref.lot_id || base.receive?.lot_id || null,
  };
  let gtin = base.gtin && typeof base.gtin === "object" ? { ...base.gtin } : { gtin14: null, upcA: null, ean13: null };
  const upc = String(ref.upc_normalized || "").replace(/\D/g, "");
  if (upc && !gtin.upcA && !gtin.ean13 && !gtin.gtin14) {
    gtin = {
      gtin14: upc.padStart(14, "0"),
      upcA: upc.length === 12 ? upc : null,
      ean13: upc.length >= 13 ? upc.slice(-13) : null,
    };
  }
  return { ...base, receive, gtin };
}

async function loadStoreManifestLines(sb, storeId) {
  const { data: manifests } = await sb.from("store_manifests").select("id").eq("store_id", storeId);
  const ids = (manifests || []).map((row) => row.id);
  if (!ids.length) return [];
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await sb.from("manifest_lines")
      .select("item_number,tcin,brand,description,upc_normalized,upc_raw,unit_retail_cents,lot_id,manifest_id")
      .in("manifest_id", ids)
      .range(from, from + 999);
    if (page.error) throw page.error;
    rows.push(...(page.data || []));
    if (!page.data || page.data.length < 1000) break;
  }
  return rows;
}

function retailFromLine(line, item) {
  if (!line) return null;
  return {
    item_number: String(line.tcin || line.item_number || item),
    retail_cents: coerceRetailCents(line.unit_retail_cents),
    upc_normalized: line.upc_normalized ? String(line.upc_normalized) : null,
    manifest_id: line.manifest_id || null,
    lot_id: line.lot_id || null,
  };
}

/**
 * Best-effort Floor Unit Retail for an identified product.
 * Deterministic UPC / carton model first; Gemini only on a scored shortlist.
 * @returns {Promise<{ item_number: string, retail_cents: number|null, upc_normalized: string|null, manifest_id: string|null, lot_id: string|null, match_method?: string }|null>}
 */
export async function lookupIdentifyManifestRetail(sb, storeId, { brand, title, model, upc, note } = {}, deps = {}) {
  const findLine = deps.findManifestLine || findManifestLine;
  const loadLines = deps.loadStoreManifestLines || loadStoreManifestLines;
  const match = deps.matchScanToManifest || matchScanToManifest;
  const lines = await loadLines(sb, storeId);
  if (!lines.length) return null;

  let paired = null;
  try {
    paired = await match({ brand, title, model, upc, note, lines, pick: deps.pickManifestItem });
  } catch {
    return null;
  }
  if (!paired?.item_number) return null;
  const item = paired.item_number;

  // Prefer the in-memory Floor line (includes unit_retail_cents) before a second DB round-trip.
  const fromList = paired.line
    || lines.find((row) => String(row.item_number || row.tcin || "") === String(item));
  if (fromList && coerceRetailCents(fromList.unit_retail_cents) != null) {
    const cardText = `${fromList.description || ""} ${fromList.brand || ""}`;
    if (textConflictsWithNote(note, cardText)) return null;
    return { ...retailFromLine(fromList, item), match_method: paired.method };
  }

  const found = await findLine(sb, storeId, item);
  const line = found?.line;
  if (!line) return null;
  const cardText = `${line.description || ""} ${line.brand || ""}`;
  if (textConflictsWithNote(note, cardText)) return null;
  return { ...retailFromLine(line, item), match_method: paired.method };
}

/** Attach Amazon/catalog asking price onto an identify card (not Floor Unit Retail). */
export function mergeIdentifyCatalogRetail(card, ref) {
  const cents = Math.round(Number(ref?.retail_cents) || 0);
  if (!(cents > 0)) return card;
  const base = card && typeof card === "object" ? card : {};
  const source = String(ref?.source || "catalog").slice(0, 40);
  const asOf = new Date().toISOString();
  return {
    ...base,
    // Do not set receive.suggested — that label means a Floor manifest pick.
    receive: { ...(base.receive || {}) },
    amazon: {
      ...(base.amazon && typeof base.amazon === "object" ? base.amazon : {}),
      found: (base.amazon?.found || source === "amazon") ? !!1 : !!0, // pragma: allowlist secret
      price_cents: base.amazon?.price_cents || cents,
      price_source: base.amazon?.price_source || source,
      price_as_of: base.amazon?.price_as_of || asOf,
    },
    merged: {
      ...(base.merged || {}),
      retail_cents: base.merged?.retail_cents || cents,
      retail_source: base.merged?.retail_source || source,
      retail_as_of: base.merged?.retail_as_of || asOf,
      not_found: !!0, // pragma: allowlist secret
    },
  };
}

/**
 * Best-effort online asking price for an AI-identified product (no Floor Unit Retail).
 * Order: UPC offers → Gemini Google Search (literally google it) → Amazon buy box → eBay Browse.
 */
export async function lookupIdentifyCatalogRetail({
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
  if (!identity.title && !identity.brand) return null;

  if (/^\d{8,14}$/.test(identity.upc)) {
    try {
      const upcitemdbLookup = deps.upcitemdbLookup || (await import("./upc-lookup.mjs")).upcitemdbLookup;
      const recorded = await upcitemdbLookup(identity.upc);
      const reference = medianReference(upcOfferPrices(recorded, identity), identity);
      const cents = reference?.median_cents ?? reference?.low_cents ?? null;
      if (cents > 0) return { retail_cents: cents, source: "upcitemdb" };
    } catch { /* try Gemini / Amazon / eBay next */ }
  }

  let seedPhotos = [];
  let amazonAsin = null;

  // Google first — same thing a human would do. Do not wait on Amazon SP-API.
  try {
    const lookupGemini = deps.lookupGeminiWebRetail
      || (await import("./identify-web-retail.mjs")).lookupGeminiWebRetail;
    const web = await lookupGemini({
      brand: identity.brand,
      title: identity.title,
      model: identity.model,
      color: identity.color,
    }, deps);
    if (web?.photos?.length) seedPhotos = web.photos;
    if (web?.retail_cents > 0) {
      return {
        retail_cents: web.retail_cents,
        source: web.source || "gemini_web",
        photos: seedPhotos,
        asin: null,
        prices: web.prices,
      };
    }
  } catch (error) {
    if (deps.onGeminiError) {
      try { deps.onGeminiError(error); } catch { /* logging must not break retail */ }
    }
  }

  try {
    const lookupAmazon = deps.lookupAmazonRetailAndMainPhotos
      || (await import("./identify-web-retail.mjs")).lookupAmazonRetailAndMainPhotos;
    const amazon = await lookupAmazon(storeId, {
      brand: identity.brand,
      title: identity.title,
      model: identity.model,
      color: identity.color,
    }, deps);
    if (amazon?.photos?.length && !seedPhotos.length) seedPhotos = amazon.photos;
    if (amazon?.asin) amazonAsin = amazon.asin;
    if (amazon?.retail_cents > 0) {
      return {
        retail_cents: amazon.retail_cents,
        source: amazon.source || "amazon",
        photos: seedPhotos.length ? seedPhotos : (amazon.photos || []),
        asin: amazonAsin,
      };
    }
  } catch { /* try eBay */ }

  try {
    const receiveBrowsePrices = deps.receiveBrowsePrices || (await import("./ebay-catalog.mjs")).receiveBrowsePrices;
    const prices = await receiveBrowsePrices(identity);
    const reference = medianReference(prices || [], identity);
    const cents = reference?.median_cents ?? reference?.low_cents ?? null;
    if (cents > 0) {
      return {
        retail_cents: cents,
        source: "ebay",
        photos: seedPhotos,
        asin: amazonAsin,
      };
    }
  } catch { /* leave ask blank */ }

  if (seedPhotos.length) {
    return {
      retail_cents: null,
      source: "web_photos_only",
      photos: seedPhotos,
      asin: amazonAsin,
    };
  }
  return null;
}

/** Build a minimal identify card so app Receive can show title, photos, and ask. */
export function buildIdentifyCard({ brand, title, model, stockPhotos = [] } = {}) {
  const photos = (Array.isArray(stockPhotos) ? stockPhotos : [])
    .filter((row) => row?.url && /^https:\/\//i.test(row.url))
    .slice(0, 6);
  return {
    ok: !!1, // pragma: allowlist secret
    // suggested stays off until a real Floor manifest line is attached.
    receive: {},
    amazon: { found: !!0 }, // pragma: allowlist secret
    upcitemdb: { found: !!0 }, // pragma: allowlist secret
    merged: {
      title: String(title || "").trim() || null,
      brand: String(brand || "").trim() || null,
      model: String(model || "").trim() || null,
      images: photos.map((row) => row.url),
      retail_cents: null,
      not_found: !!0, // pragma: allowlist secret
    },
    stock_photos: photos,
    fieldCoverage: {
      title: title ? "photo" : null,
      brand: brand ? "photo" : null,
      model: model ? "photo" : null,
      images: photos.length ? "amazon" : null,
      price: null,
    },
  };
}
