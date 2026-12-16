/**
 * Up to five automatic stock-photo avenues for Receive identify.
 * Each avenue is filtered against the carton walk-around; first match wins.
 * After all five miss, callers should clean the clerk photo as the main shot.
 */
import { catalogStockPhotos } from "./receive-stock-photos.mjs";
import { searchProductImages } from "./visual-product-search.mjs";
import { filterStockPhotosAgainstCarton } from "./stock-photo-verify.mjs";

function uniqUrls(list) {
  const out = [];
  const seen = new Set();
  for (const row of list || []) {
    const url = typeof row === "string" ? row : row?.url;
    if (!url || !/^https:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(typeof row === "string" ? { url, source: "catalog" } : { ...row, url });
  }
  return out;
}

function shapeHint(identity = {}) {
  const blob = `${identity.item_type || ""} ${identity.description || ""} ${identity.title || ""}`;
  const bits = [];
  if (/\blantern\b|\ffinial\b|\bdusk\s+to\s+dawn\b/i.test(blob)) bits.push("lantern wall sconce");
  if (/\bdual\s+compartment\b|\bmotion\s+sensor\b/i.test(blob)) bits.push("dual compartment motion sensor can");
  if (/\bfinial\b/i.test(blob)) bits.push("traditional finial");
  return bits.join(" ");
}

/** Alphanumeric model key (V81281 / DZT-70-R3). */
export function stockModelKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Drop sibling listings that never mention the carton Model: / box_sku. */
export function candidatesForCartonModel(rows, boxSku, { allowUntitled = !!1 } = {}) { // pragma: allowlist secret
  const key = stockModelKey(boxSku);
  if (key.length < 4) return Array.isArray(rows) ? rows : [];
  const list = Array.isArray(rows) ? rows : [];
  const withModel = list.filter((row) => {
    const blob = stockModelKey(`${row?.title || ""} ${row?.url || ""} ${typeof row === "string" ? row : ""}`);
    return blob.includes(key);
  });
  if (withModel.length) return withModel;
  // Catalog URLs often omit the model in the path — keep untitled URL-only rows for vision,
  // except on brand_title where untitled siblings are the failure mode.
  if (!allowUntitled) return [];
  return list.filter((row) => {
    const title = String(row?.title || "").trim();
    return !title && /^https:\/\//i.test(row?.url || (typeof row === "string" ? row : ""));
  });
}

export function stockSearchQueries({ brand, title, model, boxSku, identity } = {}) {
  const code = String(boxSku || model || "").trim();
  const name = String(title || "").trim();
  const maker = String(brand || "").trim();
  const hint = shapeHint(identity);
  const itemType = String(identity?.item_type || "").trim();
  // Model-bearing avenues first. brand_title last — it finds sibling SKUs of the same brand.
  // Skip model_code / web_model when box_sku is missing — empty-code searches invent sibling sconces.
  const hasCode = stockModelKey(code).length >= 4;
  return [
    hasCode ? { id: "model_code", query: [maker, code].filter(Boolean).join(" ").trim() } : null,
    hasCode ? { id: "web_model", query: [code, maker, hint || itemType || name].filter(Boolean).join(" ").trim() } : null,
    hasCode ? { id: "brand_model_type", query: [maker, code, itemType || hint, name].filter(Boolean).join(" ").trim() } : null,
    { id: "web_title", query: [maker, name, hint, code].filter(Boolean).join(" ").trim() },
    { id: "brand_title", query: [maker, name].filter(Boolean).join(" ").trim() },
  ].filter((row) => row && row.query.length >= 4);
}

async function matchAgainstCarton(rows, clerkB64, identity, deps) {
  const filter = deps.filterStockPhotosAgainstCarton || filterStockPhotosAgainstCarton;
  if (!clerkB64 || !rows.length) return [];
  return filter(rows, clerkB64, "image/jpeg", identity, { limit: 3, deps });
}

/**
 * @returns {Promise<{ photos: object[], avenue: string|null, tried: string[] }>}
 */
export async function seekMatchingStockPhotos({
  storeId,
  brand,
  title,
  model,
  boxSku,
  color,
  identity,
  clerkBytes,
  seedPhotos = [],
  deps = {},
} = {}) {
  const clerkB64 = clerkBytes && Buffer.isBuffer(clerkBytes)
    ? clerkBytes.toString("base64")
    : String(clerkBytes || "");
  const code = String(boxSku || model || "").trim();
  const brief = {
    brand: brand || "",
    description: title || identity?.description || "",
    expanded_title: title || "",
    expanded_description: identity?.description || "",
    item_number: code,
    upc: identity?.upc || "",
    color: String(color || identity?.color || "").trim(),
  };
  const tried = [];
  const catalog = deps.catalogStockPhotos || catalogStockPhotos;
  const search = deps.searchProductImages || searchProductImages;

  const seed = uniqUrls(seedPhotos);
  if (seed.length) {
    tried.push("seed_card");
    // Manufacturer seed cards often attach a sibling SKU of the same brand — require the carton model in titled rows.
    const seeded = stockModelKey(code).length >= 4 ? candidatesForCartonModel(seed, code) : seed;
    const matched = await matchAgainstCarton(seeded.length ? seeded : seed, clerkB64, brief, deps);
    if (matched.length) return { photos: matched, avenue: "seed_card", tried };
  }

  const queries = stockSearchQueries({ brand, title, model, boxSku, identity }).slice(0, 5);
  for (const row of queries) {
    tried.push(row.id);
    try {
      let candidates = [];
      if (row.id.startsWith("web_")) {
        const hits = await search(row.query);
        candidates = uniqUrls((hits || []).map((hit) => ({
          url: hit.image || hit.url,
          source: "web",
          title: hit.title || "",
        }))).slice(0, 6);
      } else {
        const urls = await catalog(storeId, {
          brand,
          title: row.query.slice(0, 150),
          color: color || "",
        }, { search: deps.searchProductImages, catalog: deps.catalogItem });
        candidates = uniqUrls((urls || []).map((url) => ({ url, source: "amazon" }))).slice(0, 6);
      }
      // brand_title without the model in results → sibling SKUs. Prefer cleaned clerk photo.
      if (row.id === "brand_title" && stockModelKey(code).length >= 4) {
        const modelHits = candidatesForCartonModel(candidates, code, { allowUntitled: !!0 }); // pragma: allowlist secret
        if (!modelHits.length) continue;
        candidates = modelHits;
      } else if (stockModelKey(code).length >= 4) {
        const modelHits = candidatesForCartonModel(candidates, code);
        if (modelHits.length) candidates = modelHits;
      }
      const matched = await matchAgainstCarton(candidates, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: row.id, tried };
    } catch {
      /* try the next avenue */
    }
  }

  return { photos: [], avenue: null, tried };
}
