/**
 * When Floor manifesto has no line, Google the identified product the way a human would:
 * Gemini + Google Search → retailer prices; Amazon catalog → MAIN hero + buy-box when possible.
 */
import { medianReference } from "./receive-price.mjs";

const api = "https://generativelanguage.googleapis.com/v1beta/models/";
const model = () => process.env.GEMINI_RECEIVE_MODEL || process.env.GEMINI_VIDEO_MODEL || "gemini-3.8-flash";

const pricesSchema = {
  type: "object",
  properties: {
    prices: {
      type: "array",
      items: {
        type: "object",
        properties: {
          store: { type: "string" },
          price_cents: { type: "integer" },
          url: { type: "string" },
          pack_size: { type: "integer" },
          approximate: { type: "boolean" },
          product_name: { type: "string" },
        },
        required: ["store", "price_cents", "url", "pack_size", "approximate", "product_name"],
      },
    },
  },
  required: ["prices"],
};

function searchName({ brand, title, model, color } = {}) {
  return [brand, title, model, color]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

/**
 * Gemini Google Search for current US retailer asking prices of this exact SKU/finish.
 * @returns {Promise<{ retail_cents: number, source: string, prices?: object[] }|null>}
 */
export async function lookupGeminiWebRetail({ brand, title, model, color } = {}, deps = {}) {
  const name = searchName({ brand, title, model, color });
  if (name.length < 8) return null;

  const fetchGemini = deps.fetchGemini || (async (parts, { schema } = {}) => {
    const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey || /\*{3,}/.test(apiKey)) throw new Error("gemini_key_unavailable");
    const response = await fetch(`${api}${encodeURIComponent(model())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        tools: [{ googleSearch: {} }],
        generationConfig: {
          ...(schema ? { responseMimeType: "application/json", responseJsonSchema: schema } : {}),
          maxOutputTokens: schema ? 800 : 1100,
          thinkingConfig: { thinkingLevel: "LOW" },
        },
      }),
      signal: AbortSignal.timeout(45000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || `gemini_${response.status}`);
    const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
    const sources = (body.candidates?.[0]?.groundingMetadata?.groundingChunks || [])
      .map((chunk) => ({ title: chunk.web?.title || "", url: chunk.web?.uri || "" }))
      .filter((row) => row.url);
    return { text, sources, value: schema && text ? JSON.parse(text) : text };
  });

  const grounded = await fetchGemini([{
    text: `Search the web ONCE for US retail prices of this exact product: ${JSON.stringify(name)}. Prefer Amazon, Walmart, Lowes, Home Depot, Wayfair, or the brand site for a NEW single unit (not a 2-pack unless the product is only sold as a pack). List current product-page dollar prices with links. Do not invent a price or URL. Keep the answer short.`,
  }]);
  if (!grounded?.text && !grounded?.sources?.length) return null;

  const parsed = await fetchGemini([{
    text: `Extract verified US retail prices from these Google-grounded findings. Product: ${JSON.stringify({ brand, title, model, color })}. Findings: ${String(grounded.text || "").slice(0, 9000)}. Sources: ${JSON.stringify(grounded.sources || []).slice(0, 4000)}. Use only linked product pages and observed prices for this exact finish/model. Prefer 1-pack over multi-packs. If no priced product page, return an empty prices array. Do not invent a URL or price.`,
  }], { schema: pricesSchema });

  const prices = Array.isArray(parsed?.value?.prices) ? parsed.value.prices : [];
  const cleaned = prices
    .map((row) => ({
      store: String(row.store || "").slice(0, 80),
      price_cents: Math.round(Number(row.price_cents) || 0),
      url: String(row.url || ""),
      pack_size: Math.max(1, Math.round(Number(row.pack_size) || 1)),
      approximate: !!row.approximate,
      product_name: String(row.product_name || "").slice(0, 200),
    }))
    .filter((row) => (
      row.price_cents > 0
      && row.price_cents < 10_000_000
      && row.pack_size === 1
      && !row.approximate
      && /^https:\/\//i.test(row.url)
    ));
  // Prefer brand/model-comparable listings; Gemini already grounded these to the SKU,
  // so fall back to a simple median when title-line matching is too strict (lighting titles).
  const identity = { brand, title, model, unit_count: 1 };
  const reference = medianReference(cleaned, identity);
  let cents = reference?.median_cents ?? reference?.low_cents ?? null;
  if (!(cents > 0) && cleaned.length) {
    const sorted = cleaned.map((row) => row.price_cents).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    cents = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  if (!(cents > 0)) return null;
  return { retail_cents: cents, source: "gemini_web", prices: cleaned };
}

/**
 * Amazon keyword/ASIN path: buy-box cents + MAIN catalog images.
 * @returns {Promise<{ retail_cents: number|null, source: string|null, photos: object[], asin: string|null }>}
 */
export async function lookupAmazonRetailAndMainPhotos(storeId, { brand, title, model, color } = {}, deps = {}) {
  const empty = { retail_cents: null, source: null, photos: [], asin: null };
  if (!storeId) return empty;
  const searchCatalogAsin = deps.searchCatalogAsin
    || (await import("./amazon.mjs")).searchCatalogAsin;
  const catalogItemByIdentifier = deps.catalogItemByIdentifier
    || (await import("./amazon.mjs")).catalogItemByIdentifier;
  const competitivePriceByAsin = deps.competitivePriceByAsin
    || (await import("./amazon.mjs")).competitivePriceByAsin;

  const keywords = [brand, model, color, title].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (keywords.length < 6) return empty;

  let match = null;
  try {
    match = await searchCatalogAsin(storeId, {
      brand,
      model: model || "",
      title: keywords.slice(0, 120),
    });
  } catch {
    return empty;
  }
  const asin = String(match?.asin || "").trim().toUpperCase();
  if (!/^B0[A-Z0-9]{8}$/i.test(asin)) return empty;

  let photos = [];
  try {
    const item = await catalogItemByIdentifier(storeId, "ASIN", asin);
    const urls = Array.isArray(item?.images) ? item.images : [];
    photos = urls.filter((url) => /^https:\/\//i.test(url)).slice(0, 4).map((url) => ({
      url,
      source: "amazon",
      shot: "product",
      title: item?.title || keywords,
    }));
  } catch { /* price may still work */ }

  let retail_cents = null;
  let source = null;
  try {
    const priced = await competitivePriceByAsin(storeId, asin);
    if (priced?.price_cents > 0) {
      retail_cents = priced.price_cents;
      source = `amazon_${priced.source || "buybox"}`;
    }
  } catch { /* Gemini web can still price it */ }

  return { retail_cents, source, photos, asin };
}
