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

export function stockSearchQueries({ brand, title, model, boxSku, identity } = {}) {
  const code = String(boxSku || model || "").trim();
  const name = String(title || "").trim();
  const maker = String(brand || "").trim();
  const hint = shapeHint(identity);
  const itemType = String(identity?.item_type || "").trim();
  return [
    { id: "model_code", query: [maker, code].filter(Boolean).join(" ").trim() },
    { id: "brand_title", query: [maker, name].filter(Boolean).join(" ").trim() },
    { id: "brand_model_type", query: [maker, code, itemType || hint, name].filter(Boolean).join(" ").trim() },
    { id: "web_model", query: [code, maker, hint || itemType || name].filter(Boolean).join(" ").trim() },
    { id: "web_title", query: [maker, name, hint].filter(Boolean).join(" ").trim() },
  ].filter((row) => row.query.length >= 4);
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
  const brief = {
    brand: brand || "",
    description: title || identity?.description || "",
    expanded_title: title || "",
    expanded_description: identity?.description || "",
    item_number: boxSku || model || "",
    upc: identity?.upc || "",
  };
  const tried = [];
  const catalog = deps.catalogStockPhotos || catalogStockPhotos;
  const search = deps.searchProductImages || searchProductImages;

  const seed = uniqUrls(seedPhotos);
  if (seed.length) {
    tried.push("seed_card");
    const matched = await matchAgainstCarton(seed, clerkB64, brief, deps);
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
      const matched = await matchAgainstCarton(candidates, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: row.id, tried };
    } catch {
      /* try the next avenue */
    }
  }

  return { photos: [], avenue: null, tried };
}
