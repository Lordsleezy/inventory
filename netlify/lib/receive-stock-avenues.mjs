/**
 * Up to five automatic stock-photo avenues for Receive identify.
 * Finish/color first (V81281BR / Oil Rubbed Bronze), then model, then title.
 * Each avenue is filtered against the carton walk-around; first match wins.
 * After all miss, callers should clean the clerk photo as the main shot.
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

/**
 * Finish/color from identity or title → short SKU suffix used on cartons (BR / WH / BK).
 * Carton labels print V81281BR next to "Oil Rubbed Bronze".
 */
export function finishSkuSuffix(color, title = "") {
  const blob = `${color || ""} ${title || ""}`.toLowerCase();
  if (!blob.trim()) return "";
  if (/oil[\s-]*rubbed[\s-]*bronze|\borb\b|bronze/.test(blob)) return "BR";
  if (/\bmatte\s*black\b|\bblack\b/.test(blob)) return "BK";
  if (/\bwhite\b|\bpowder[\s-]*coat/.test(blob)) return "WH";
  if (/\bnickel\b|\bbrushed\s*nickel\b/.test(blob)) return "NK";
  if (/\bgold\b|\bbrass\b/.test(blob)) return "GD";
  return "";
}

/** Human finish phrase for search (Oil Rubbed Bronze). */
export function finishSearchPhrase(color, title = "") {
  const raw = String(color || "").trim();
  if (raw && !/^(br|bk|wh|nk|gd)$/i.test(raw)) return raw;
  const suffix = finishSkuSuffix(color, title);
  if (suffix === "BR") return "Oil Rubbed Bronze";
  if (suffix === "BK") return "Matte Black";
  if (suffix === "WH") return "White";
  if (suffix === "NK") return "Brushed Nickel";
  if (suffix === "GD") return "Gold";
  return raw;
}

/** Model + finish SKU when carton has V81281 and finish BR → V81281BR. */
export function finishModelSku(boxSku, color, title = "") {
  const code = String(boxSku || "").trim().toUpperCase();
  if (!code) return "";
  const suffix = finishSkuSuffix(color, title);
  if (!suffix) return code;
  // Already carries the finish suffix (V81281BR / V81121BR).
  if (new RegExp(`${suffix}$`, "i").test(code)) return code;
  return `${code}${suffix}`;
}

/** Prefer listing titles that name the carton finish over sibling colors. */
export function preferFinishCandidates(rows, color, title = "") {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  const phrase = finishSearchPhrase(color, title).toLowerCase();
  const suffix = finishSkuSuffix(color, title).toLowerCase();
  if (!phrase && !suffix) return list;
  const tokens = phrase
    ? phrase.split(/[^a-z0-9]+/).filter((part) => part.length >= 3)
    : [];
  const scored = list.map((row, index) => {
    const blob = `${row?.title || ""} ${row?.url || ""}`.toLowerCase();
    let score = 0;
    if (suffix && blob.includes(suffix)) score += 3;
    for (const token of tokens) if (blob.includes(token)) score += 1;
    // Sibling finishes are demoted hard.
    if (suffix === "br" && /\b(white|matte black|black)\b/.test(blob) && !/\bbronze\b/.test(blob)) score -= 4;
    if (suffix === "wh" && /\b(bronze|black|orb)\b/.test(blob) && !/\bwhite\b/.test(blob)) score -= 4;
    if (suffix === "bk" && /\b(white|bronze|orb)\b/.test(blob) && !/\bblack\b/.test(blob)) score -= 4;
    return { row, score, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const preferred = scored.filter((row) => row.score > 0).map((row) => row.row);
  return preferred.length ? preferred : list;
}

/** Drop sibling listings that never mention the carton Model: / box_sku. */
export function candidatesForCartonModel(rows, boxSku, { allowUntitled = !!1 } = {}) { // pragma: allowlist secret
  const key = stockModelKey(boxSku);
  if (key.length < 4) return Array.isArray(rows) ? rows : [];
  const list = Array.isArray(rows) ? rows : [];
  const withModel = list.filter((row) => {
    const blob = stockModelKey(`${row?.title || ""} ${row?.url || ""} ${typeof row === "string" ? row : ""}`);
    // V81281 matches V81281BR titles/URLs.
    return blob.includes(key) || key.includes(blob.slice(0, key.length));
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

/**
 * Search order mirrors a human: finish SKU → finish phrase + model → model → title.
 */
export function stockSearchQueries({ brand, title, model, boxSku, color, identity } = {}) {
  const code = String(boxSku || model || "").trim();
  const name = String(title || "").trim();
  const maker = String(brand || "").trim();
  const hint = shapeHint(identity);
  const itemType = String(identity?.item_type || "").trim();
  const finish = finishSearchPhrase(color || identity?.color, name);
  const finishSku = finishModelSku(code, color || identity?.color, name);
  const hasCode = stockModelKey(code).length >= 4;
  const hasFinish = Boolean(finish || (finishSku && finishSku !== code.toUpperCase()));

  return [
    // Exact carton finish SKU (V81281BR) — what a human types after reading the label.
    hasCode && hasFinish
      ? { id: "finish_sku", query: [maker, finishSku, finish].filter(Boolean).join(" ").trim() }
      : null,
    hasCode && finish
      ? { id: "finish_web", query: [maker, code, finish, hint || itemType || name].filter(Boolean).join(" ").trim() }
      : null,
    hasCode ? { id: "model_code", query: [maker, finishSku || code, finish].filter(Boolean).join(" ").trim() } : null,
    hasCode ? { id: "web_model", query: [finishSku || code, maker, finish, hint || itemType || name].filter(Boolean).join(" ").trim() } : null,
    hasCode
      ? { id: "brand_model_type", query: [maker, finishSku || code, finish, itemType || hint, name].filter(Boolean).join(" ").trim() }
      : null,
    { id: "web_title", query: [maker, name, finish, hint, code].filter(Boolean).join(" ").trim() },
    { id: "brand_title", query: [maker, name, finish].filter(Boolean).join(" ").trim() },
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
  const finish = String(color || identity?.color || "").trim();
  const brief = {
    brand: brand || "",
    description: title || identity?.description || "",
    expanded_title: title || "",
    expanded_description: identity?.description || "",
    item_number: finishModelSku(code, finish, title) || code,
    upc: identity?.upc || "",
    color: finishSearchPhrase(finish, title) || finish,
  };
  const tried = [];
  const catalog = deps.catalogStockPhotos || catalogStockPhotos;
  const search = deps.searchProductImages || searchProductImages;

  const seed = uniqUrls(seedPhotos);
  if (seed.length) {
    tried.push("seed_card");
    // Manufacturer seed cards often attach a sibling SKU of the same brand — require the carton model in titled rows.
    let seeded = stockModelKey(code).length >= 4 ? candidatesForCartonModel(seed, code) : seed;
    seeded = preferFinishCandidates(seeded.length ? seeded : seed, finish, title);
    const matched = await matchAgainstCarton(seeded.length ? seeded : seed, clerkB64, brief, deps);
    if (matched.length) return { photos: matched, avenue: "seed_card", tried };
  }

  // Finish avenues first — same order a human uses when the carton says Oil Rubbed Bronze.
  const queries = stockSearchQueries({ brand, title, model, boxSku, color: finish, identity }).slice(0, 6);
  for (const row of queries) {
    tried.push(row.id);
    try {
      let candidates = [];
      const useWeb = row.id.startsWith("web_") || row.id === "finish_web" || row.id === "finish_sku";
      if (useWeb) {
        const hits = await search(row.query);
        candidates = uniqUrls((hits || []).map((hit) => ({
          url: hit.image || hit.url,
          source: "web",
          title: hit.title || "",
        }))).slice(0, 8);
        // Also pull official Amazon/Wayfair PDP heroes when the finish query hits a listing page.
        try {
          const catalogUrls = await catalog(storeId, {
            brand,
            title: row.query.slice(0, 150),
            color: finishSearchPhrase(finish, title) || finish,
          }, { search: deps.searchProductImages, catalog: deps.catalogItem });
          candidates = uniqUrls([
            ...(catalogUrls || []).map((url) => ({ url, source: "amazon", title: row.query })),
            ...candidates,
          ]).slice(0, 8);
        } catch {
          /* listing page pull is best-effort */
        }
      } else {
        const urls = await catalog(storeId, {
          brand,
          title: row.query.slice(0, 150),
          color: finishSearchPhrase(finish, title) || finish,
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
      candidates = preferFinishCandidates(candidates, finish, title);
      const matched = await matchAgainstCarton(candidates, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: row.id, tried };
    } catch {
      /* try the next avenue */
    }
  }

  return { photos: [], avenue: null, tried };
}
