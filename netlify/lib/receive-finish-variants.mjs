/**
 * Receive Wrong-photo finish cycling.
 * When the carton omits color (Finish: UV-Resistant, Model: V81281), clerks tap
 * Wrong photo to walk Oil Rubbed Bronze → Matte Black → White siblings of the
 * same model instead of inventing a finish from silhouette alone.
 */
import { searchProductImages } from "./visual-product-search.mjs";
import { finishSkuSuffix, stockModelKey } from "./receive-stock-avenues.mjs";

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

/** Drop finish/color words so sibling queries stay on the same product family. */
export function baseTitleWithoutFinish(title) {
  return String(title || "")
    .replace(/\b(oil[\s-]*rubbed[\s-]*bronze|matte\s*black|brushed\s*nickel|powder[\s-]*coat|orb|bronze|black|white|nickel|gold|brass)\b/gi, " ")
    .replace(/\bV?\d{3,}[A-Z]{0,4}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function finishVariantSearchQueries({ brand, title, model } = {}) {
  const stem = stemModelCode(model);
  const maker = String(brand || "").trim();
  const base = baseTitleWithoutFinish(title);
  return RECEIVE_FINISH_VARIANTS.map((finish) => ({
    finish: finish.phrase,
    suffix: finish.id,
    query: [maker, stem ? `${stem}${finish.id}` : "", finish.phrase, base || maker]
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

function pickHitForFinish(hits, suffix, stem) {
  const list = Array.isArray(hits) ? hits : [];
  const cue = finishCue(suffix);
  const stemKey = stockModelKey(stem);
  const ranked = list
    .map((hit) => {
      const blob = `${hit?.title || ""} ${hit?.url || ""} ${hit?.image || ""}`;
      let score = Number(hit?.text_score) || 0;
      if (cue.test(blob)) score += 4;
      if (stemKey.length >= 4 && stockModelKey(blob).includes(stemKey)) score += 3;
      // Reject obvious conflicting finishes.
      if (suffix === "BR" && /\bwhite\b|\bwht\b/i.test(blob) && !cue.test(blob)) score -= 6;
      if (suffix === "WH" && /\bbronze\b|\bblack\b/i.test(blob) && !cue.test(blob)) score -= 6;
      if (suffix === "BK" && /\bwhite\b|\bbronze\b/i.test(blob) && !cue.test(blob)) score -= 6;
      return { hit, score };
    })
    .filter((row) => row.score > 0.3)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.hit || null;
}

/**
 * One stock photo per finish for Wrong-photo cycling.
 * @returns {Promise<Array<{ url: string, source: string, title: string, finish: string, finish_suffix: string }>>}
 */
export async function lookupFinishVariantPhotos({
  brand, title, model,
} = {}, deps = {}) {
  const stem = stemModelCode(model);
  if (!stem && !String(title || "").trim() && !String(brand || "").trim()) return [];
  const search = deps.searchProductImages || searchProductImages;
  const queries = finishVariantSearchQueries({ brand, title, model: stem || model });
  const rows = await Promise.all(queries.map(async (row) => {
    try {
      const hits = await search(row.query);
      const best = pickHitForFinish(hits, row.suffix, stem);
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
