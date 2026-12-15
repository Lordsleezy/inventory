import { titleScore } from "./visual-product-search.mjs";

const COLORS = ["matte black", "brushed nickel", "brushed steel", "stainless", "black", "white", "gold", "silver", "bronze", "nickel", "chrome", "brass", "gray", "grey", "blue", "red", "green", "pink"];

function colorsIn(text) {
  const lower = String(text || "").toLowerCase();
  return COLORS.filter((color) => lower.includes(color));
}

function colorConflict(wanted, title) {
  const want = String(wanted || "").toLowerCase();
  if (!want) return !!0;
  const found = colorsIn(title);
  if (!found.length) return !!0;
  return !found.some((color) => want.includes(color));
}

/** Placeholder brands mean title-only matching — do not treat them as real brand agreement. */
export function realBrand(brand) {
  const token = String(brand || "").trim().toLowerCase();
  if (!token || /^(unbranded|generic|unknown|n\/?a|none|null)$/i.test(token)) return "";
  return String(brand || "").trim();
}

function brandAgrees(brand, text) {
  const cleaned = realBrand(brand);
  const token = cleaned.toLowerCase().split(/[^a-z0-9]+/).find((word) => word.length > 2);
  return Boolean(token) && String(text || "").toLowerCase().includes(token);
}

function accessoryMismatch(candidate, unitTitle) {
  const bad = /\b(compatible|replacement|refill|cartridge)\b/i;
  return bad.test(candidate || "") && !bad.test(unitTitle || "");
}

const MODEL_MARKERS = [/\b2[\s-]*in[\s-]*1\b/i];

function modelCodes(text) {
  return [...String(text || "").toUpperCase().matchAll(/\bGS\d{2,3}[A-Z]{0,3}\b/g)].map((match) => match[0]);
}

/** A 2-in-1 iron and a plain handheld are different products even when the brand matches. */
function modelConflict(title, candidate) {
  for (const marker of MODEL_MARKERS) {
    if (marker.test(String(candidate || "")) !== marker.test(String(title || ""))) return !!1;
  }
  const wanted = modelCodes(title);
  const found = modelCodes(candidate);
  if (wanted.length && found.length && !wanted.some((code) => found.includes(code))) return !!1;
  return !!0;
}

const GENERIC = new Set("with and for the led light lamp pack black white wireless motion security vanity mirror filtered shower set new pro item green tree home outdoor indoor decor decoration artificial plant plants".split(" "));

function distinctiveTokens(title) {
  return String(title || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 4 && !GENERIC.has(word));
}

function titleTokenAgrees(title, candidate, { requireTwo = !!0 } = {}) {
  const tokens = distinctiveTokens(title);
  if (!tokens.length) return !!0;
  const text = String(candidate || "").toLowerCase();
  const matched = tokens.filter((token) => text.includes(token));
  if (requireTwo) return matched.length >= Math.min(2, tokens.length);
  return matched.length > 0;
}

function usableImage(url, page = "") {
  if (!/^https:\/\//i.test(url || "") || /aplus-media|ebayimg|depop|mercari|poshmark|etsy|facebook|fbcdn/i.test(url)) return !!0;
  if (/media-amazon|images-amazon|walmartimages|scene7|costco|bbystatic|thdstatic|lowes\.com|images\.philips|goepson/i.test(url)) return !!1;
  return /instacart\.com\/assets\/domains\/product-image/i.test(url) && /costco/i.test(page);
}

function minTitleScore(brand) {
  return realBrand(brand) ? 0.55 : 0.75;
}


const TITLE_COLORS = ["magenta", "cyan", "yellow", "ivory", "navy", "cream", "charcoal", "black", "white", "gold", "silver", "blue", "red", "green", "pink", "gray", "grey", "orange", "purple", "brown"];

function canonColor(color) {
  return color === "grey" ? "gray" : color;
}

/** Colors written in the title. "Blackout" is a fabric, not the color black. */
function titleColors(text) {
  const lower = String(text || "").toLowerCase().replace(/\bblackout\b/g, " ");
  return TITLE_COLORS.filter((color) => new RegExp(`\\b${color}\\b`).test(lower)).map(canonColor);
}

function namedColorConflict(title, candidate) {
  const left = titleColors(title);
  const right = titleColors(candidate);
  if (!left.length || !right.length) return !!0;
  return !left.some((color) => right.includes(color));
}

const PRODUCT_KINDS = [[/\bear\s*buds?\b|\bearbuds?\b/i, "earbuds"], [/\bheadphones?\b/i, "headphones"]];

function productKindConflict(title, candidate) {
  const kinds = (value) => PRODUCT_KINDS.filter(([marker]) => marker.test(String(value || ""))).map(([, name]) => name);
  const left = kinds(title);
  const right = kinds(candidate);
  if (!left.length || !right.length) return !!0;
  return !left.some((kind) => right.includes(kind));
}

function sameProduct(brand, title, color, candidate) {
  if (accessoryMismatch(candidate, title)) return !!0;
  if (modelConflict(title, candidate)) return !!0;
  if (namedColorConflict(title, candidate)) return !!0;
  if (productKindConflict(title, candidate)) return !!0;
  if (colorConflict(color, candidate)) return !!0;
  const hasBrand = Boolean(realBrand(brand));
  if (hasBrand && !brandAgrees(brand, candidate)) return false;
  // "Artificial Topiary Tree, Green" only leaves one distinctive token after
  // stopwords — too vague to auto-attach Home Depot lookalikes.
  if (!hasBrand && distinctiveTokens(title).length < 2) return !!0;
  if (!brandAgrees(brand, candidate) && !titleTokenAgrees(title, candidate, { requireTwo: !hasBrand })) return !!0;
  return titleScore(`${realBrand(brand)} ${title || ""}`.trim(), candidate) >= minTitleScore(brand);
}

function productPageKey(url) {
  try {
    const parsed = new URL(String(url || ""));
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return String(url || "");
  }
}

/** Official catalog images for this product. A compatible accessory or a different color is left out. */
export function chooseCatalogStockPhotos({ brand, title, color = "", hits = [], catalogs = [] } = {}) {
  for (const item of catalogs) {
    const blob = `${item?.brand || ""} ${item?.title || ""}`.trim();
    const images = (item?.images || []).filter((url) => usableImage(url));
    if (images.length && sameProduct(brand, title, color, blob)) return images.slice(0, 4);
  }

  // Image search returns many similar-but-different products. Keep only the
  // single best-matching product page so we never mix a cone topiary with a spiral.
  let best = null;
  for (const hit of hits) {
    const candidate = hit?.title || "";
    if (!sameProduct(brand, title, color, candidate)) continue;
    if (!usableImage(hit?.image, hit?.url)) continue;
    const score = titleScore(`${realBrand(brand)} ${title || ""}`.trim(), candidate);
    if (!best || score > best.score) best = { score, page: productPageKey(hit?.url), image: hit.image };
  }
  if (!best) return [];
  const urls = [];
  for (const hit of hits) {
    if (productPageKey(hit?.url) !== best.page) continue;
    if (!sameProduct(brand, title, color, hit?.title || "")) continue;
    if (!usableImage(hit?.image, hit?.url)) continue;
    if (!urls.includes(hit.image)) urls.push(hit.image);
    if (urls.length >= 4) break;
  }
  return urls;
}
