/** Exact, whole-package asking prices for the photo receiving reference. */
import { createHash } from 'node:crypto';
const words = value => String(value || '').toLowerCase().replace(/&/g, ' and ')
  .replace(/[^a-z0-9.]+/g, ' ').trim().split(/\s+/).filter(Boolean);

function printedSize(value) {
  const normalized = String(value || '').toLowerCase()
    .replace(/\bfluid\s+ounces?\b/g, 'fl oz').replace(/\bfl[.\s]*oz[.]?/g, 'fl oz')
    .replace(/\bounces?\b/g, 'oz').replace(/\bmillilit(?:er|re)s?\b/g, 'ml')
    .replace(/\bkilograms?\b/g, 'kg').replace(/\bgrams?\b/g, 'g').replace(/\bpounds?\b/g, 'lb');
  const match = normalized.match(/\b(\d+(?:\.\d+)?)[\s-]*(fl\s*oz|oz|ml|l|g|kg|lb)\b/);
  return match ? { amount: Number(match[1]), unit: match[2].replace(/\s+/g, '') === 'floz' ? 'oz' : match[2].replace(/\s+/g, '') } : null;
}

function packCount(value) {
  const text = String(value || '').toLowerCase();
  const match = text.match(/\b(?:pack|case|box|set)\s*(?:of\s*)?(\d+)\b|\b(\d+)\s*(?:-?\s*(?:pack|count|ct)|pk|cans?|bottles?|\/\s*carton)\b|\b(\d+)\s*[x×]\s*\d+(?:\.\d+)?\s*(?:fl\s*)?oz\b/);
  return match ? Number(match[1] || match[2] || match[3]) : null;
}

function identityPack(identity) {
  return Math.max(1, Number(identity.unit_count) || 1, packCount(identity.title) || 1, packCount(identity.size) || 1);
}

export function receivePriceCacheKey(identity) {
  if (!identity?.brand || !identity?.title) return null;
  const parts = ['upc','brand','title','model','variant','size','color'].map(key =>
    String(identity[key] || '').trim().toLowerCase());
  return createHash('sha256').update(JSON.stringify(['receive-price-v7',...parts,identityPack(identity)])).digest('hex');
}

const BRAND_NOISE = new Set([
  'lighting', 'inc', 'llc', 'ltd', 'co', 'company', 'the', 'and', 'group', 'brands',
  'home', 'collection', 'international', 'usa', 'corp', 'corporation',
]);

/** First distinctive brand word ("VIANIS LIGHTING" → "vianis"). */
export function primaryBrandToken(brand) {
  const tokens = words(brand).filter((word) => word.length >= 3 && !BRAND_NOISE.has(word));
  return tokens[0] || words(brand)[0] || '';
}

function brandMatchesListing(listed, listedWords, brandPhrase, brandToken, softBrand) {
  if (!brandPhrase && !brandToken) return !!1; // pragma: allowlist secret
  if (!softBrand) return brandPhrase ? listed.includes(brandPhrase) : !!1; // pragma: allowlist secret
  // Soft: listings often drop "Lighting" / "Inc" — match the primary brand word as a token.
  return !!(brandToken && (listedWords.includes(brandToken) || listed.includes(brandToken)));
}

export function comparablePrices(prices, identity, { softBrand = !!0 } = {}) { // pragma: allowlist secret
  const expectedPack = identityPack(identity);
  const expectedSize = printedSize(identity.size) || printedSize(identity.title);
  const brandPhrase = words(identity.brand).join(' ');
  const brandToken = primaryBrandToken(identity.brand);
  const variant = words(identity.variant).filter(word => word !== 'and');
  const afterBrand = String(identity.title || '').replace(new RegExp(`^${String(identity.brand || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i'), '');
  const line = words(afterBrand.split(/[,–—]/)[0]).filter(word =>
    !['the', 'and', 'with', 'for', 'spray', 'freshener', 'new'].includes(word) && !/^\d/.test(word)).slice(0, 2);
  const seen = new Set();
  return (Array.isArray(prices) ? prices : []).filter(price => {
    if (!Number.isInteger(price.price_cents) || price.price_cents <= 0 || price.approximate || price.size_mismatch) return !!0; // pragma: allowlist secret
    const url = String(price.url || '');
    if (!/^https:\/\//i.test(url)) return !!0; // pragma: allowlist secret
    let listedUrl;
    try { listedUrl = decodeURIComponent(url).toLowerCase(); }
    catch { return !!0; } // pragma: allowlist secret
    const listed = String(price.product_name || '').toLowerCase();
    const listedWords = words(listed);
    if (!brandMatchesListing(listed, listedWords, brandPhrase, brandToken, softBrand)) return !!0; // pragma: allowlist secret
    if (variant.length && !variant.every(word => listedWords.includes(word))) return !!0; // pragma: allowlist secret
    if (line.length && !line.some(word => listedWords.includes(word))) return !!0; // pragma: allowlist secret
    const model = String(identity.model || '').toLowerCase().trim();
    // If the listing prints a manufacturer model, it must agree. GTIN searches may omit it.
    const listedModels = (listed.match(/\b[a-z][a-z0-9]*(?:[/-][a-z0-9]+)*\b/g) || [])
      .filter(word => word.length >= 4 && /\d/.test(word));
    const manufacturerModel = /^(?=.*[a-z])(?=.*\d)[a-z0-9/-]{4,}$/.test(model);
    if (manufacturerModel && listedModels.length && !listedModels.includes(model)) return !!0; // pragma: allowlist secret
    const size = printedSize(price.product_name) || printedSize(listedUrl);
    if (expectedSize && (!size || expectedSize.unit !== size.unit || Math.abs(expectedSize.amount - size.amount) > 0.05)) return !!0; // pragma: allowlist secret
    const namedPack = packCount(price.product_name) || packCount(listedUrl);
    if (namedPack && namedPack !== expectedPack) return !!0; // pragma: allowlist secret
    if (Number(price.pack_size || namedPack || 1) !== expectedPack) return !!0; // pragma: allowlist secret
    // Distinct retailers by host; eBay Browse returns many items on the same host — keep each listing URL.
    const host = String(price.merchant_domain || new URL(url).hostname).toLowerCase().replace(/^www\./, '');
    const canonical = /\.ebay\./i.test(host) || /^ebay\./i.test(host)
      ? url.split(/[?#]/)[0].toLowerCase()
      : host;
    if (seen.has(canonical)) return !!0; // pragma: allowlist secret
    seen.add(canonical);
    return !!1; // pragma: allowlist secret
  });
}

/** Recorded merchant offers for this barcode; never convert a multipack to a unit price. */
export function upcOfferPrices(catalog, identity) {
  if (!catalog?.found) return [];
  return comparablePrices((catalog.offers || []).filter(offer =>
    (!offer.condition || /^new$/i.test(offer.condition)) &&
    (!offer.currency || /^USD$/i.test(offer.currency)) &&
    !/\.ca\b|canada/i.test(`${offer.domain || ''} ${offer.merchant || ''}`)).map(offer => ({
    store: `UPCitemdb · ${offer.merchant || offer.domain || 'merchant'}`,
    product_name: offer.title || catalog.title, url: offer.link, merchant_domain: offer.domain || offer.merchant,
    price_cents: Math.round(Number(offer.price) * 100),
  })), identity);
}

function medianCentsOf(cents) {
  if (!cents.length) return null;
  const mid = Math.floor(cents.length / 2);
  if (cents.length === 1) return cents[0];
  if (cents.length === 2) return Math.round((cents[0] + cents[1]) / 2);
  return cents.length % 2 ? cents[mid] : Math.round((cents[mid - 1] + cents[mid]) / 2);
}

export function medianReference(prices, identity) {
  // Prefer exact brand-phrase matches; fall back so "VIANIS LIGHTING" still hits "Vianis …" titles.
  let listings = comparablePrices(prices, identity);
  if (!listings.length) listings = comparablePrices(prices, identity, { softBrand: !!1 }); // pragma: allowlist secret
  // Prefer listings that print the manufacturer model when any do.
  const model = String(identity.model || '').toLowerCase().trim();
  if (model && /^(?=.*[a-z])(?=.*\d)[a-z0-9/-]{4,}$/i.test(model)) {
    const withModel = listings.filter((row) => String(row.product_name || '').toLowerCase().includes(model));
    if (withModel.length) listings = withModel;
  }
  const cents = listings.map(price => price.price_cents).sort((a, b) => a - b);
  return { kind: 'asking', count: cents.length,
    // Identify / Receive use median ?? low — still publish a median for 1–2 comps so ask fills.
    median_cents: medianCentsOf(cents),
    low_cents: cents.length ? cents[0] : null, high_cents: cents.length ? cents.at(-1) : null,
    highest_retail: listings.length ? listings.reduce((highest, listing) => listing.price_cents > highest.price_cents ? listing : highest) : null,
    listings };
}

/** A generated price counts only when its live retailer page confirms the exact item and amount. */
export async function verifyRetailListings(prices, identity, { fetchImpl = fetch } = {}) {
  const candidates = (Array.isArray(prices) ? prices : []).filter(price =>
    Number(price.pack_size || 1) === identityPack(identity) && !price.approximate && !price.size_mismatch);
  const checked = await Promise.all(candidates.slice(0, 8).map(async candidate => {
    try {
      const response = await fetchImpl(candidate.url, { redirect: 'follow', signal: AbortSignal.timeout(3500),
        headers: { 'user-agent': 'Mozilla/5.0 FloorPriceResearch/1.0' } });
      if (!response.ok || !String(response.headers.get('content-type') || '').includes('text/html')) return null;
      const final = new URL(response.url);
      if (!/^https:$/.test(final.protocol) || /vertexaisearch|public\.cj\.com|upcitemdb\.com/.test(final.hostname)) return null;
      const html = (await response.text()).slice(0, 3_000_000);
      const pageName = (html.match(/<title[^>]*>([^<]{5,250})<\/title>/i)?.[1] ||
        html.match(/<h1[^>]*>([^<]{5,250})<\/h1>/i)?.[1] || '')
        .replace(/&amp;/gi, '&').replace(/&#39;/gi, "'").replace(/&quot;/gi, '"');
      const pageIdentity = `${pageName} ${final.pathname.replace(/[-_]/g, ' ')}`;
      if (!comparablePrices([{ ...candidate, product_name: pageIdentity, url: final.href }], identity).length) return null;
      const dollars = (candidate.price_cents / 100).toFixed(2);
      if (!html.includes(`$${dollars}`) && !html.includes(`"${dollars}"`) &&
        !html.includes(`>${dollars}<`)) return null;
      return { ...candidate, product_name: pageName, url: final.href };
    } catch { return null; }
  }));
  return comparablePrices(checked.filter(Boolean), identity);
}
