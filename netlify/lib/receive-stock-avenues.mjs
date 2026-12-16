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
  // Round VIANIS V81281 carton art vs rectangular sibling sconces.
  if (/\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i.test(blob)) {
    bits.push("round globe finial beveled glass lantern");
  } else if (/\blantern\b|\bdusk\s+to\s+dawn\b/i.test(blob)) {
    bits.push("lantern wall sconce");
  }
  if (/\bdual\s+compartment\b|\bmotion\s+sensor\b/i.test(blob)) bits.push("dual compartment motion sensor can");
  if (/\bfinial\b/i.test(blob) && !bits.some((bit) => /finial/.test(bit))) bits.push("traditional finial");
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
  const raw = String(color || "").trim();
  if (/^(br|bk|wh|nk|gd)$/i.test(raw)) return raw.toUpperCase();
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
  const suffix = finishSkuSuffix(color, title) || (/^(br|bk|wh|nk|gd)$/i.test(raw) ? raw.toUpperCase() : "");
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
  // Check more candidates so a marketing collage does not block a MAIN product hero later in the list.
  return filter(rows, clerkB64, "image/jpeg", identity, { limit: 8, deps });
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
    // System 2 enrich seeds already passed enrichIdentityAgrees (brand + product family).
    // Trust them for confirm — Gemini carton-compare across 6 web avenues was timing out
    // finish_identify, so the client kept an empty identify_only card (no ask, no photo).
    const { enrichIdentityAgrees } = await import("./receive-identify-enrich.mjs");
    // Only short-circuit titled System 2 hits (Walmart/eBay/Amazon with a product name).
    // Untitled manufacturer URL seeds still need carton silhouette compare.
    const identityChecked = seed.filter((row) => {
      if (!String(row?.title || "").trim()) return !!0; // pragma: allowlist secret
      return enrichIdentityAgrees(
        {
          brand: brief.brand,
          title: brief.expanded_title || brief.description,
          model: finishModelSku(code, finish, title) || code,
          color: brief.color || finish,
          description: brief.expanded_description,
          item_type: identity?.item_type || "",
        },
        {
          brand: row?.brand || brief.brand,
          title: row?.title || "",
          category: row?.category || "",
          model: row?.model || "",
          url: row?.url || "",
        },
      );
    });
    if (identityChecked.length) {
      return { photos: identityChecked.slice(0, 6), avenue: "enrich_catalog", tried };
    }
    // Untitled Amazon MAIN seeds share the lantern silhouette across finishes — carton
    // compare cannot tell white from Oil Rubbed Bronze. When finish is known, skip to
    // finish_sku web search instead of accepting the wrong-color MAIN.
    const finishKnown = Boolean(
      finishSearchPhrase(finish, title) || finishSkuSuffix(finish, title) || finishSkuSuffix("", title),
    );
    if (!finishKnown) {
      // Manufacturer seed cards often attach a sibling SKU of the same brand — require the carton model in titled rows.
      const seeded = stockModelKey(code).length >= 4 ? candidatesForCartonModel(seed, code) : seed;
      const matched = await matchAgainstCarton(seeded.length ? seeded : seed, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: "seed_card", tried };
    }
  }

  // Google / web image search for the finish SKU first (same as a human image search).
  // Amazon MAIN is only a backup when DuckDuckGo / listing pages miss.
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
      const matched = await matchAgainstCarton(candidates, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: row.id, tried };
    } catch {
      /* try the next avenue */
    }
  }

  // Amazon MAIN only after Google/web avenues miss.
  tried.push("amazon_main");
  try {
    const lookupAmazon = deps.lookupAmazonRetailAndMainPhotos
      || (await import("./identify-web-retail.mjs")).lookupAmazonRetailAndMainPhotos;
    const amazon = await lookupAmazon(storeId, {
      brand,
      title,
      model: finishModelSku(code, finish, title) || code,
      color: finishSearchPhrase(finish, title) || finish,
    }, deps);
    const mains = uniqUrls(amazon?.photos || []);
    if (mains.length) {
      const matched = await matchAgainstCarton(mains, clerkB64, brief, deps);
      if (matched.length) return { photos: matched, avenue: "amazon_main", tried };
      return { photos: mains.slice(0, 3), avenue: "amazon_main", tried };
    }
  } catch {
    /* cleaned clerk fallback handles empty */
  }

  return { photos: [], avenue: null, tried };
}
