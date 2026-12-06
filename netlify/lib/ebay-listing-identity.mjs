/**
 * Listing identity helpers: clean model names, buyer-facing titles,
 * camera-first photos, and high-confidence model resolution from UPC + manifests.
 */
import { shortProductLine, EBAY_MODEL_MAX } from "./ebay-aspects.mjs";

/** Prefer real unit photos ahead of catalog stock. */
export function cameraFirstRows(rows) {
  return [...(rows || [])].sort((a, b) => {
    const rank = (row) => (row?.source === "camera" || row?.source === "receive" ? 0 : 1);
    return rank(a) - rank(b) || Number(a?.sort_order || 0) - Number(b?.sort_order || 0);
  });
}

/** Why a Floor model is not eBay-ready. */
export function modelNeedsFix(unit = {}) {
  const m = String(unit.model || "").trim();
  const t = String(unit.title || "").trim();
  if (!m) return "missing";
  if (t && m.toLowerCase() === t.toLowerCase()) return "title_dump";
  if (m.length > EBAY_MODEL_MAX) return "over_65";
  if (m.length > 48) return "long";
  if (/^(portable|bluetooth|wireless|unbranded|speaker|headphones?)\b/i.test(m)) return "generic";
  return null;
}

/**
 * Hard model tokens we will only assign when they appear in UPC/manifest text.
 * Keep this list product-code shaped — never a marketing sentence.
 */
export const KNOWN_MODEL_RE =
  /\b((?:Charge|Flip|Clip|Pulse|Go|Boom|Tune|Live|Quantum|Space|Liberty|SoundLink|Stockwell|Willen|Middleton|Kilburn|Emberton|Acton|Woburn|Motion)\s*(?:\+|Boom(?:\s*Plus)?|[0-9]+(?:\s*Wi-?Fi(?:\s*SE)?)?|[0-9]+BT|[0-9]+\s*NC|One|I{1,3}|V2|3i)?|(?:WH|WF|WI)-[A-Z0-9-]+|Px\d\s*S\d|GR-[A-Z0-9-]+|NC\d+|Series\s*\d000)\b/i;

/** Drop junk model strings that are just the whole title or color fluff. */
export function cleanModelName(model, { brand = "", title = "" } = {}) {
  let m = String(model || "").trim();
  if (!m) return "";
  const brandRe = brand ? new RegExp(`^${escapeRe(brand)}\\s+`, "i") : null;
  if (brandRe) m = m.replace(brandRe, "").trim();
  m = m
    .replace(/\s*[—|-]\s*(black|white|blue|cream|pink|brass|matte black).*$/i, "")
    .replace(/\s*,\s*(black|white|blue|cream|pink).*$/i, "")
    .replace(/^portable\s+bluetooth\s+speaker\b.*$/i, "")
    .replace(/\s+portable bluetooth speaker.*$/i, "")
    .replace(/\s+bluetooth speaker.*$/i, "")
    .replace(/\s+wireless.*headphones?.*$/i, "")
    .replace(/\s+over-?ear.*$/i, "")
    .replace(/\s+on-?ear.*$/i, "")
    .trim();
  if (!m || /^(portable|speaker|headphones?)$/i.test(m)) return "";
  const known = extractKnownModel(m);
  if (known) return known;
  if (norm(m) === norm(title) || m.length > 48) return "";
  return m.slice(0, EBAY_MODEL_MAX);
}

export function extractKnownModel(text) {
  const hit = String(text || "").match(KNOWN_MODEL_RE);
  return hit ? hit[1].replace(/\s+/g, " ").trim() : "";
}

export function listingIdentityTitle({ brand, model, itemType, color }) {
  const parts = [brand, model, itemType, color].map((x) => String(x || "").trim()).filter(Boolean);
  const deduped = [];
  for (const p of parts) {
    if (deduped.length && norm(deduped[deduped.length - 1]) === norm(p)) continue;
    if (deduped.length && norm(p).startsWith(norm(deduped.join(" ")))) continue;
    deduped.push(p);
  }
  return deduped.join(" ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function ebayAspectsFromIdentity({ brand, model, color, type }) {
  const aspects = {};
  if (brand) aspects.Brand = [String(brand)];
  if (model) aspects.Model = [String(model)];
  if (color) aspects.Color = [String(color)];
  if (type) aspects.Type = [String(type)];
  return aspects;
}

/** Titles / brands pulled from upc_lookup_cache + manifest_lines. */
export function evidenceTexts({ unit = {}, upcRow = null, manifestLines = [] } = {}) {
  const amazon = upcRow?.amazon || upcRow?.payload?.amazon || {};
  const upcitemdb = upcRow?.upcitemdb || upcRow?.payload?.upcitemdb || {};
  const texts = [];
  if (amazon.title) texts.push({ source: "upc_amazon", text: String(amazon.title), brand: unit.brand || "" });
  if (upcitemdb.title) texts.push({ source: "upc_upcitemdb", text: String(upcitemdb.title), brand: unit.brand || "" });
  for (const line of manifestLines || []) {
    if (line?.description) {
      texts.push({
        source: "manifest",
        text: String(line.description),
        brand: String(line.brand || unit.brand || "").trim(),
      });
    }
  }
  return texts;
}

function brandAgrees(unitBrand, evidenceBrand, evidenceText) {
  const ub = norm(unitBrand);
  if (!ub || ub === "unbranded") return !!1;
  const eb = norm(evidenceBrand);
  if (eb && (eb.includes(ub) || ub.includes(eb))) return !!1;
  const et = norm(evidenceText);
  return et.includes(ub);
}

/**
 * Resolve a model only from UPC / manifest / same-UPC siblings.
 * Never invents a model that is not present in those sources.
 */
export function resolveConfidentModel({
  unit = {},
  upcRow = null,
  manifestLines = [],
  siblingModels = [],
} = {}) {
  const why = modelNeedsFix(unit);
  const current = String(unit.model || "").trim();
  const brand = String(unit.brand || "").trim();

  // 1) Hard model token from UPC or manifest text.
  for (const ev of evidenceTexts({ unit, upcRow, manifestLines })) {
    if (!brandAgrees(brand, ev.brand, ev.text)) continue;
    const known = extractKnownModel(ev.text);
    if (!known) continue;
    if (norm(known) === norm(current) && !why) continue;
    return {
      model: known.slice(0, EBAY_MODEL_MAX),
      brand: brand && !/^unbranded$/i.test(brand) ? brand : pickBrand(ev, brand),
      confidence: "known_token",
      source: ev.source,
      evidence: ev.text.slice(0, 160),
      why,
    };
  }

  // 2) Same-UPC sibling already has a clean model.
  for (const sib of siblingModels || []) {
    const m = cleanModelName(sib.model, { brand: sib.brand || brand, title: sib.title || "" });
    if (!m || modelNeedsFix({ model: m, title: sib.title || "" })) continue;
    if (extractKnownModel(m) || m.length <= 40) {
      return {
        model: m.slice(0, EBAY_MODEL_MAX),
        brand: brand && !/^unbranded$/i.test(brand) ? brand : String(sib.brand || brand || "").trim(),
        confidence: "sibling_upc",
        source: `sibling:${sib.sku || "?"}`,
        evidence: m,
        why,
      };
    }
  }

  // 3) Short product-line Model from UPC/manifest when current model is junk/too long.
  //    Only when evidence brand agrees — this is still grounded in UPC/manifest text.
  if (why) {
    for (const ev of evidenceTexts({ unit, upcRow, manifestLines })) {
      if (!brandAgrees(brand, ev.brand, ev.text)) continue;
      const line = shortProductLine(ev.text, pickBrand(ev, brand) || brand);
      if (!line || /^see title$/i.test(line)) continue;
      if (line.length < 3) continue;
      if (norm(line) === norm(current)) continue;
      // Refuse short lines that are still generic fluff.
      if (/^(portable|bluetooth|wireless|speaker|headphones?)$/i.test(line)) continue;
      return {
        model: line.slice(0, EBAY_MODEL_MAX),
        brand: brand && !/^unbranded$/i.test(brand) ? brand : pickBrand(ev, brand),
        confidence: "upc_short_line",
        source: ev.source,
        evidence: ev.text.slice(0, 160),
        why,
      };
    }
  }

  return null;
}

function pickBrand(ev, fallback) {
  const b = String(ev.brand || "").trim();
  if (b && !/^unbranded$/i.test(b)) return b;
  // Try leading brand words from evidence title for Unbranded units.
  const text = String(ev.text || "");
  const hit = text.match(
    /^(JBL|Sony|Bose|Marshall|Soundcore|Anker|Beats|Google|Apple|Samsung|Philips|Cuisinart|Brita|Tramontina|Threshold|Room Essentials|Holiday Living|Grüns|Gruns)\b/i,
  );
  return hit ? hit[1] : String(fallback || "").trim();
}

export function titleWithModel(unit = {}, model) {
  const brand = String(unit.brand || "").trim();
  const title = String(unit.title || "").trim();
  const m = String(model || "").trim();
  if (!m) return title;
  if (title && norm(title).includes(norm(m))) return title.slice(0, 80);
  // Only rewrite titles when we have a hard model token — product-line shorts keep the existing title.
  if (!extractKnownModel(m)) return title.slice(0, 80) || listingIdentityTitle({ brand, model: m });
  const color =
    title.match(/\b(black|white|blue|cream|pink|grey|gray|silver|brass|navy|red|green)\b/i)?.[1] || "";
  const type =
    title.match(/\b(portable bluetooth speaker|bluetooth speaker|speaker|on-ear headphones|over-ear headphones|headphones|earbuds|pitcher|rug)\b/i)?.[0] ||
    "";
  return listingIdentityTitle({ brand, model: m, itemType: type, color }) || title.slice(0, 80);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
