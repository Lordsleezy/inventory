/**
 * Stock photos for a receive: catalog and manifest images first.
 * A live catalog search runs only when those sources have none.
 */
import { marketplaceId, parseCatalogItem, spapiFetch } from "./amazon.mjs";
import { chooseCatalogStockPhotos } from "./stock-photo-match.mjs";
import { searchProductImages } from "./visual-product-search.mjs";
import { normalizeGtin } from "./gtin-normalize.mjs";
import { manifestStockPhotoUrls } from "./costco-receive.mjs";
import { costcoByItemNumber, costcoByItemSearch } from "./costco-lookup.mjs";

async function catalogItem(storeId, asin) {
  const json = await spapiFetch(storeId, "GET",
    `/catalog/2022-04-01/items/${encodeURIComponent(asin)}?marketplaceIds=${marketplaceId()}&includedData=summaries,images`);
  return parseCatalogItem(json);
}

/** Find catalog images when the barcode itself has none. A slow search returns nothing
 * so Receive can still save the unit photo. */
export async function catalogStockPhotos(storeId, { brand, title, color = "" } = {}, deps = {}) {
  const query = [brand, title].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 150);
  if (query.length < 8) return [];
  const search = deps.search || searchProductImages;
  const load = deps.catalog || ((asin) => catalogItem(storeId, asin));
  let hits = [];
  try { hits = await search(query); } catch { hits = []; }
  const asins = [];
  for (const hit of hits) {
    const asin = String(hit?.url || "").match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)?.[1]?.toUpperCase();
    if (asin && !asins.includes(asin)) asins.push(asin);
  }
  const catalogs = [];
  for (const asin of asins.slice(0, 2)) {
    try {
      const item = await load(asin);
      if (item) catalogs.push(item);
    } catch { /* the next product page may still be this item */ }
  }
  return chooseCatalogStockPhotos({ brand, title, color, hits, catalogs });
}

export function stockPhotoSearchTimed(work, ms = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => finish({ images: [], timedOut: true }), ms);
    Promise.resolve(work).then(
      (images) => finish({ images: images || [], timedOut: false }),
      () => finish({ images: [], timedOut: false }),
    );
  });
}

export function httpsStockUrls(list) {
  const urls = [];
  for (const row of list || []) {
    const url = typeof row === "string" ? row : row?.url;
    if (typeof url === "string" && /^https:\/\//i.test(url)) urls.push(url);
  }
  return [...new Set(urls)];
}

function catalogUrls(product, payload) {
  const body = payload && typeof payload === "object" ? payload : {};
  return httpsStockUrls([
    ...(product?.images || []),
    ...(body.stock_photos || []).map((row) => row?.url),
    ...(body.merged?.images || []),
    ...(body.amazon?.images || []),
    ...(body.upcitemdb?.images || []),
    ...(body.ebay_catalog?.imageUrls || []),
  ]);
}

export async function collectReceiveStockUrls(sb, storeId, { upc = "", itemNumber = "", title = "", brand = "" } = {}, { live = false } = {}) {
  const code = String(upc || "").trim();
  const item = String(itemNumber || "").trim();
  const gtin = code ? normalizeGtin(code) : { ok: false };
  const found = [];
  const push = (list) => { found.push(...httpsStockUrls(list)); };
  if (code) push(await manifestStockPhotoUrls(sb, storeId, code).catch(() => []));
  if (item && item !== code) push(await manifestStockPhotoUrls(sb, storeId, item).catch(() => []));
  if (gtin.ok) {
    const [product, cached] = await Promise.all([
      sb.from("floor_products").select("images").eq("gtin14", gtin.gtin14).maybeSingle(),
      sb.from("upc_lookup_cache").select("payload").eq("gtin14", gtin.gtin14).maybeSingle(),
    ]);
    push(catalogUrls(product.data, cached.data?.payload));
  }
  const stored = [...new Set(found)].slice(0, 6);
  if (stored.length || !live) return stored;
  if (item) {
    try {
      let costco = await costcoByItemNumber(item);
      if (!costco.images?.length) costco = await costcoByItemSearch(item);
      push(costco.images);
    } catch { /* a blocked Costco page leaves the catalog search */ }
  }
  const fromCostco = [...new Set(found)].slice(0, 6);
  if (fromCostco.length) return fromCostco;
  // Title-only fuzzy search mixes lookalikes (cone vs spiral topiary). Auto-attach
  // only when a barcode, retailer item number, or manufacturer carton code anchors it.
  const manufacturerCode = /[A-Za-z]/.test(code) && !/^\d{4,14}$/.test(code.replace(/[\s,-]/g, ""));
  if (!code && !item) return [];
  if (!item && !gtin.ok && !manufacturerCode) return [];
  const query = [brand, title].filter(Boolean).join(" ").trim();
  if (query.length < 8) return [];
  try {
    const foundPhotos = await stockPhotoSearchTimed(catalogStockPhotos(storeId, { brand, title }), 12000);
    return httpsStockUrls(foundPhotos.images);
  } catch {
    return [];
  }
}
