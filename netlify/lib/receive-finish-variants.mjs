/**
 * Receive Wrong-photo finish cycling.
 * When the carton omits color (Finish: UV-Resistant, Model: V81281), clerks tap
 * Wrong photo to walk Oil Rubbed Bronze → Matte Black → White siblings of the
 * same model — never a different silhouette (rectangular farmhouse vs round finial).
 */
import { searchProductImages } from "./visual-product-search.mjs";
import { finishSkuSuffix, stockModelKey } from "./receive-stock-avenues.mjs";
import {
  extractManufacturerCodes,
  extractPrintedBoxSku,
  isManufacturerCode,
} from "../../shared/manufacturer-code.mjs";
export const RECEIVE_FINISH_VARIANTS = [
  { id: "BR", phrase: "Oil Rubbed Bronze" },
  { id: "BK", phrase: "Matte Black" },
  { id: "WH", phrase: "White" },
  { id: "NK", phrase: "Brushed Nickel" },
  { id: "GD", phrase: "Gold" },
];

/** Strip finish suffix so V81281BR → V81281 for sibling searches. */
export function stemModelCode(model) {
  const code = String(model || "").trim().toUpperCase();
  if (!code) return "";
  const stripped = code.replace(/(BR|WH|BK|BU|BN|NK|GD|WHT|BLK)\d*[A-Z]?$/i, "");
  return stripped || code;
}

/**
 * Resolve a short carton model (V81281) from manufacturer_code / model / title.
 * Never treat a full listing title as the model stem — that drifts into wrong shapes.
 */
export function resolveFinishModelStem({ model, title, manufacturerCode } = {}) {
  const fromKnown = extractManufacturerCodes(manufacturerCode || "")[0]
    || extractManufacturerCodes(model || "")[0]
    || extractPrintedBoxSku(model || "", title || "")
    || "";
  if (fromKnown) return stemModelCode(fromKnown);
  const raw = String(model || "").trim();
  if (raw && raw.length <= 24 && isManufacturerCode(raw)) return stemModelCode(raw);
  return "";
}

/** Drop finish/color words so sibling queries stay on the same product family. */
export function baseTitleWithoutFinish(title) {
  return String(title || "")
    .replace(/\b(oil[\s-]*rubbed[\s-]*bronze|matte\s*black|brushed\s*nickel|powder[\s-]*coat|orb|bronze|black|white|nickel|gold|brass)\b/gi, " ")
    .replace(/\bV?\d{3,}[A-Z]{0,4}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function shapeSearchHint({ title, description, item_type, model } = {}) {
  const blob = `${title || ""} ${description || ""} ${item_type || ""} ${model || ""}`;
  if (/\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i.test(blob)) {
    return "round globe finial beveled glass lantern";
  }
  if (/\blantern\b|\bdusk\s+to\s+dawn\b/i.test(blob)) return "lantern wall sconce";
  return "";
}

export function finishVariantSearchQueries({
  brand, title, model, description, item_type, manufacturerCode,
} = {}) {
  const stem = resolveFinishModelStem({ model, title, manufacturerCode }) || stemModelCode(model);
  const maker = String(brand || "").trim();
  const shape = shapeSearchHint({ title, description, item_type, model: stem });
  // Prefer model+finish SKU. Do not append the long product title — that pulls
  // every "dusk to dawn wall sconce" sibling of the wrong shape.
  return RECEIVE_FINISH_VARIANTS.map((finish) => ({
    finish: finish.phrase,
    suffix: finish.id,
    query: [maker, stem ? `${stem}${finish.id}` : "", finish.phrase, shape]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160),
  })).filter((row) => row.query.length >= 6);
}

function finishCue(suffix) {
  if (suffix === "BR") return /\bbronze\b|\borb\b|oil[\s-]*rubbed|\bv?\d+[a-z]*br\b/i;
  if (suffix === "BK") return /\bmatte\s*black\b|\bblack\b|\bv?\d+[a-z]*bk\b/i;
  if (suffix === "WH") return /\bwhite\b|\bwht\b|powder[\s-]*coat|\bv?\d+[a-z]*wh\b/i;
  if (suffix === "NK") return /\bnickel\b|\bv?\d+[a-z]*nk\b/i;
  if (suffix === "GD") return /\bgold\b|\bbrass\b|\bv?\d+[a-z]*gd\b/i;
  return /.^/;
}

function wantsRoundSilhouette({ title, description, item_type, model } = {}) {
  return /\bfinial\b|\bbeveled\b|\bround\b|\bglobe\b|\bbulbous\b|\b19\.5\b/i
    .test(`${title || ""} ${description || ""} ${item_type || ""} ${model || ""}`);
}

export function pickHitForFinish(hits, suffix, stem, identity = {}) {
  const list = Array.isArray(hits) ? hits : [];
  const cue = finishCue(suffix);
  const stemKey = stockModelKey(stem);
  const wantRound = wantsRoundSilhouette(identity);
  const ranked = list
    .map((hit) => {
      const blob = `${hit?.title || ""} ${hit?.url || ""} ${hit?.image || ""}`;
      const blobKey = stockModelKey(blob);
      let score = Number(hit?.text_score) || 0;
      if (cue.test(blob)) score += 4;
      if (stemKey.length >= 4 && blobKey.includes(stemKey)) score += 8;
      // Hard reject: no carton model in the listing → wrong SKU family / shape.
      if (stemKey.length >= 4 && !blobKey.includes(stemKey)) score -= 20;
      // Reject obvious conflicting finishes.
      if (suffix === "BR" && /\bwhite\b|\bwht\b/i.test(blob) && !cue.test(blob)) score -= 6;
      if (suffix === "WH" && /\bbronze\b|\bblack\b/i.test(blob) && !cue.test(blob)) score -= 6;
      if (suffix === "BK" && /\bwhite\b|\bbronze\b/i.test(blob) && !cue.test(blob)) score -= 6;
      // Carton silhouette: round/finial lantern must not pick rectangular farmhouse cages.
      if (/\brectangular\b|\bsquare\b|\bfarmhouse\b|\bcage\b|\b22\s*"|\b22 in/.test(blob)) score -= 8;
      if (wantRound && /\bsquare\b|\brectangular\b|\bfarmhouse\b|\bcage\b/.test(blob)) score -= 10;
      if (wantRound && /\bround\b|\bglobe\b|\bbulbous\b|\bfinial\b|\bbeveled\b|\b19\.5\b/.test(blob)) score += 5;
      return { hit, score };
    })
    .filter((row) => row.score > 0.3)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best) return null;
  // Still refuse hits that never mention the carton model when we know it.
  if (stemKey.length >= 4) {
    const blob = `${best.hit?.title || ""} ${best.hit?.url || ""}`;
    if (!stockModelKey(blob).includes(stemKey)) return null;
  }
  return best.hit;
}

/**
 * One stock photo per finish for Wrong-photo cycling.
 * @returns {Promise<Array<{ url: string, source: string, title: string, finish: string, finish_suffix: string }>>}
 */
export async function lookupFinishVariantPhotos({
  brand, title, model, description, item_type, manufacturerCode,
} = {}, deps = {}) {
  const stem = resolveFinishModelStem({ model, title, manufacturerCode });
  if (!stem && !String(title || "").trim() && !String(brand || "").trim()) return [];
  const search = deps.searchProductImages || searchProductImages;
  const identity = { title, description, item_type, model: stem || model };
  const queries = finishVariantSearchQueries({
    brand, title, model: stem || model, description, item_type, manufacturerCode,
  });
  const rows = await Promise.all(queries.map(async (row) => {
    try {
      const hits = await search(row.query);
      const best = pickHitForFinish(hits, row.suffix, stem, identity);
      const url = best?.image || best?.url || "";
      if (!url || !/^https:\/\//i.test(url)) return null;
      return {
        url,
        source: "finish_variant",
        title: best.title || row.query,
        finish: row.finish,
        finish_suffix: row.suffix,
      };
    } catch {
      return null;
    }
  }));

  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (!row?.url || seen.has(row.url)) continue;
    seen.add(row.url);
    out.push(row);
  }
  return out;
}

/** Prefer finishes that differ from the photo currently on screen. */
export function orderFinishVariantsForCycle(photos, current = {}) {
  const currentSuffix = String(current.finish_suffix || "").toUpperCase()
    || finishSkuSuffix(current.finish || "", `${current.title || ""} ${current.url || ""}`);
  const list = Array.isArray(photos) ? [...photos] : [];
  list.sort((a, b) => {
    const aSame = String(a?.finish_suffix || "").toUpperCase() === currentSuffix ? 1 : 0;
    const bSame = String(b?.finish_suffix || "").toUpperCase() === currentSuffix ? 1 : 0;
    if (aSame !== bSame) return aSame - bSame;
    const order = RECEIVE_FINISH_VARIANTS.map((row) => row.id);
    return order.indexOf(a?.finish_suffix) - order.indexOf(b?.finish_suffix);
  });
  return list;
}
