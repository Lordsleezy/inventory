import { serviceClient } from "../server.mjs";
import { enrichCatalogQuotes, fetchEbayActiveComps, compQueryFromTitle } from "./enrich-quotes.mjs";
import { pickCredibleLogistic } from "./cj-stock.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { parseMoneyToCents } from "./types.mjs";
import { readCjVariantStock } from "./cj-variants.mjs";

export const MIN_COMPARABLE_LISTINGS = 3;
export const MIN_MARGIN_BPS = 4000;

export function significantTokens(title) {
  return compQueryFromTitle(title)
    .toLowerCase()
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token.length >= 3);
}

const COMP_BRANDS = ["kendra scott", "laurel burch", "pandora", "tiffany", "swarovski", "alex and ani"];

const PRODUCT_TYPES = [
  ["anklet", /\banklets?\b/i],
  ["necklace", /\bnecklaces?\b/i],
  ["earring", /\bearrings?\b|\bear\s+clips?\b/i],
  ["bracelet", /\bbracelets?\b|\bbangles?\b/i],
  ["ring", /\brings?\b/i],
  ["keychain", /\bkey\s*chains?\b|\bkeychains?\b/i],
];

/** Product type named in a title, when the title says what the item is. */
export function titleProductType(title) {
  const text = String(title || "");
  const hits = PRODUCT_TYPES.filter(([, re]) => re.test(text)).map(([name]) => name);
  return hits.length === 1 ? hits[0] : null;
}

/** Pack size named in a title, such as "50 Pcs" or "20PCS". Null when the title is one item. */
export function titlePackCount(title) {
  const text = String(title || "");
  const match = text.match(/\b(\d+)\s*(?:pcs|pc|pieces|pack|pairs?)\b/i) || text.match(/\b(\d+)pcs\b/i);
  if (!match) return null;
  const count = Number(match[1]);
  return count >= 2 ? count : null;
}

/** Keep eBay hits that share the catalog title's main words. */
export function comparableSamples(catalogTitle, samples) {
  const tokens = significantTokens(catalogTitle);
  // Two shared words let a vague title such as "Hot Stamping Pattern" match stamp tools.
  if (tokens.length < 3) return [];
  const need = 3;
  const minRatio = tokens.length >= 5 ? 0.5 : 0;
  const catalogPack = titlePackCount(catalogTitle);
  const catalogType = titleProductType(catalogTitle);
  return (Array.isArray(samples) ? samples : []).filter((sample) => {
    const hay = String(sample?.title || "").toLowerCase();
    const hits = tokens.filter((token) => hay.includes(token)).length;
    if (!(hits >= need && hits / tokens.length >= minRatio && Number(sample?.price_cents) > 0)) return false;
    const sampleType = titleProductType(sample?.title);
    // An anklet cannot take a necklace price just because the rest of the title matches.
    if (catalogType && sampleType && sampleType !== catalogType) return false;
    const catalogHay = String(catalogTitle || "").toLowerCase();
    const sampleHay = String(sample?.title || "").toLowerCase();
    if (COMP_BRANDS.some((brand) => sampleHay.includes(brand) && !catalogHay.includes(brand))) return false;
    const samplePack = titlePackCount(sample?.title);
    // A single CJ item cannot take a multipack price.
    if (!catalogPack && samplePack) return false;
    if (catalogPack && samplePack && samplePack !== catalogPack) return false;
    const catalogColor = titleColor(catalogTitle);
    const sampleHayColor = String(sample?.title || "").toLowerCase();
    // A gold item cannot take a silver listing's price, even when the clone title still says gold.
    if (catalogColor === "gold" && /\bsilver\b/.test(sampleHayColor)) return false;
    if (catalogColor === "silver" && /\bgold\b/.test(sampleHayColor) && !/\bsilver\b/.test(sampleHayColor)) return false;
    return true;
  });
}

export function medianCents(values) {
  const nums = (values || []).map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  // An even set used to take the higher middle price. Average the two middles instead.
  if (nums.length % 2 === 0) return Math.round((nums[mid - 1] + nums[mid]) / 2);
  return nums[mid];
}

function titleColor(title) {
  const text = String(title || "").toLowerCase();
  const gold = /\bgold\b/.test(text);
  const silver = /\bsilver\b/.test(text);
  if (gold && !silver) return "gold";
  if (silver && !gold) return "silver";
  return null;
}

/** Drop prices far from the middle so one bad match cannot set the ask. */
export function withoutPriceOutliers(samples) {
  const list = Array.isArray(samples) ? samples : [];
  const mid = medianCents(list.map((sample) => sample.price_cents));
  if (!mid) return [];
  return list.filter((sample) => {
    const price = Number(sample.price_cents) || 0;
    return price >= mid * 0.45 && price <= mid * 2.2;
  });
}

export function ebayProfit({ priceCents, landedCents, feePct = 13.25, flatCents = 30, promotedPct = 0 } = {}) {
  const price = Math.max(0, Math.round(Number(priceCents) || 0));
  const landed = Math.max(0, Math.round(Number(landedCents) || 0));
  const fee = Math.round(price * ((Number(feePct) || 0) + (Number(promotedPct) || 0)) / 100) + (Number(flatCents) || 0);
  const profit = price - fee - landed;
  const marginBps = price > 0 ? Math.round((profit / price) * 10000) : 0;
  return { priceCents: price, landedCents: landed, feeCents: fee, profitCents: profit, marginBps };
}

export function decideMedianListPrice({ catalogTitle, samples, landedCents, fees } = {}) {
  const matched = withoutPriceOutliers(comparableSamples(catalogTitle, samples));
  if (matched.length < MIN_COMPARABLE_LISTINGS) {
    return {
      ok: false,
      reason: "no_comparable_price",
      compCount: matched.length,
      priceCents: null,
    };
  }
  const priceCents = medianCents(matched.map((sample) => sample.price_cents));
  const profit = ebayProfit({
    priceCents,
    landedCents,
    feePct: fees?.pct ?? 13.25,
    flatCents: fees?.flat_cents ?? 30,
    promotedPct: fees?.promoted_pct ?? 0,
  });
  if (!(profit.marginBps > MIN_MARGIN_BPS)) {
    return {
      ok: false,
      reason: "below_40_percent",
      compCount: matched.length,
      ...profit,
    };
  }
  return { ok: true, reason: "median_clears_40", compCount: matched.length, ...profit };
}

export function landedCostCents(cat) {
  const cost = Number(cat?.cost_cents) || 0;
  const options = cat?.raw?._floor?.freight_options;
  const credible = pickCredibleLogistic(Array.isArray(options) ? options : []);
  // Price the method order placement will buy, not the most expensive quote.
  const ship =
    Number(credible?.cents) ||
    Number(cat?.shipping_cents) ||
    Number(cat?.ship_min_cents) ||
    Number(cat?.ship_max_cents) ||
    0;
  return cost + ship;
}

/** Highest CJ variant cost we might actually ship. Range prices store only the low end. */
export function maxSellableVariantCost(product) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  let best = null;
  for (const variant of variants) {
    const cost = parseMoneyToCents(variant?.variantSellPrice ?? variant?.nowPrice ?? variant?.sellPrice ?? 0);
    if (!(cost > 0)) continue;
    const stock = readCjVariantStock(variant, product);
    if (stock.known && !(stock.qty > 0)) continue;
    if (!best || cost > best.costCents) {
      best = { costCents: cost, vid: variant?.vid ? String(variant.vid) : null };
    }
  }
  return best;
}

/** Price one catalog row from a live CJ freight quote and eBay comparable median. */
export async function priceCatalogItemForEbay(storeId, catalogItemId, settings = {}) {
  const sb = serviceClient();
  await enrichCatalogQuotes(storeId, {
    ids: [catalogItemId],
    limit: 1,
    force: true,
    includeComps: false,
  });
  const { data: cat, error } = await sb
    .from("supplier_catalog_items")
    .select("id, title, cost_cents, shipping_cents, ship_min_cents, ship_max_cents, supplier_product_id, supplier_variant_id, raw")
    .eq("id", catalogItemId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (error) throw error;
  if (!cat) return { ok: false, reason: "catalog_missing" };
  if (cat.supplier_product_id) {
    const { adapter, ctx } = await openAdapter(storeId, "cj");
    const detail = await adapter.getProduct(ctx, cat.supplier_product_id, cat.supplier_variant_id);
    const product = detail?.raw?.product;
    if (!product) return { ok: false, reason: "cj_product_unavailable" };
    const expensive = maxSellableVariantCost(product);
    if (expensive?.costCents > 0) cat.cost_cents = expensive.costCents;
    if (expensive?.vid) {
      const est = await adapter.shippingEstimate(ctx, {
        supplierVariantId: expensive.vid,
        supplierProductId: cat.supplier_product_id,
        quantity: 1,
        address: { country: "US", postal: "90210" },
      });
      const credible = pickCredibleLogistic(est?.options || []);
      const ship = Number(credible?.cents) || Number(est?.shippingCents) || 0;
      if (!(ship > 0)) return { ok: false, reason: "shipping_quote_missing", landedCents: Number(cat.cost_cents) || 0 };
      cat.shipping_cents = ship;
      cat.ship_min_cents = ship;
      cat.ship_max_cents = Number(est?.shipMaxCents) || ship;
      const rawShip = cat.raw && typeof cat.raw === "object" ? { ...cat.raw } : {};
      const floorShip = rawShip._floor && typeof rawShip._floor === "object" ? { ...rawShip._floor } : {};
      floorShip.freight_options = Array.isArray(est?.options) ? est.options : [];
      rawShip._floor = floorShip;
      cat.raw = rawShip;
    }
  }
  const landed = landedCostCents(cat);
  if (!(Number(cat.cost_cents) > 0) || !(landed > Number(cat.cost_cents))) {
    return { ok: false, reason: "shipping_quote_missing", landedCents: landed };
  }
  const best = await fetchEbayActiveComps(storeId, cat.title, { limit: 50 });
  const cheap = await fetchEbayActiveComps(storeId, cat.title, { limit: 50, sort: "price" });
  const seen = new Set();
  const samples = [];
  for (const sample of [...(best.sample || []), ...(cheap.sample || [])]) {
    const key = sample.url || `${sample.title}|${sample.price_cents}`;
    if (seen.has(key)) continue;
    seen.add(key);
    samples.push(sample);
  }
  const comps = { ...best, sample: samples };
  const fees = settings?.channel_fees?.ebay || {};
  const decision = decideMedianListPrice({
    catalogTitle: cat.title,
    samples: comps.sample || [],
    landedCents: landed,
    fees,
  });
  const raw = cat.raw && typeof cat.raw === "object" ? { ...cat.raw } : {};
  const floor = raw._floor && typeof raw._floor === "object" ? { ...raw._floor } : {};
  floor.comp_median_cents = decision.priceCents;
  floor.comp_count = decision.compCount;
  floor.comp_query = comps.query;
  floor.comp_at = new Date().toISOString();
  floor.list_price_reason = decision.reason;
  raw._floor = floor;
  await sb.from("supplier_catalog_items").update({ raw, updated_at: new Date().toISOString() }).eq("id", cat.id);
  return { ...decision, landedCents: landed, query: comps.query, title: cat.title };
}
