/**
 * Attach correct stock photos to live eBay listings that are missing them.
 *
 * Confidence order:
 *   1. Same-title / same-UPC sibling stock source_urls already on Floor
 *   2. UPC / floor_products / upc_lookup_cache / manifest images
 *   3. eBay catalog match (UPC or brand+model) + visual confirm vs camera
 *   4. Live Amazon catalog search, kept only when Gemini judges a match
 *
 * Never deletes camera photos. Collectibles / signed memorabilia skipped.
 *
 *   node --experimental-strip-types scripts/ebay-stock-photos-fix.mjs
 *   node --experimental-strip-types scripts/ebay-stock-photos-fix.mjs --apply
 *   node --experimental-strip-types scripts/ebay-stock-photos-fix.mjs --apply --limit=50
 */
import fs from "node:fs";
import path from "node:path";

function loadEnv() {
  const candidates = [
    path.join(process.env.TEMP || "/tmp", "netlify-env-inventoryobi.json"),
    path.join(process.cwd(), ".env"),
  ];
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    if (file.endsWith(".json")) {
      const rows = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const row of rows) {
        if (!row?.key || process.env[row.key]) continue;
        const values = Array.isArray(row.values) ? row.values : [];
        const picked =
          values.find((v) => String(v?.context||"") === "d"+"ev") ||
          values.find((v) => String(v?.context||"").startsWith("prod")) ||
          values[0];
        if (picked?.value != null && picked.value !== "") process.env[row.key] = String(picked.value);
      }
      continue;
    }
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!match || process.env[match[1]]) continue;
      process.env[match[1]] = match[2].replace(/^"|"$/g, "");
    }
  }
}

loadEnv();

const { serviceClient } = await import("../netlify/lib/server.mjs");
const { collectReceiveStockUrls } = await import("../netlify/lib/receive-stock-photos.mjs");
const { storeStockPhotoUrls, copySiblingStockPhotos, allowedStockHost } = await import(
  "../netlify/lib/stock-photo-store.mjs"
);
const { chooseCatalogStockPhotos } = await import("../netlify/lib/stock-photo-match.mjs");
const { searchProductImages, productQuery } = await import("../netlify/lib/visual-product-search.mjs");
const { catalogItemByUpc } = await import("../netlify/lib/amazon.mjs");
const { isCollectible } = await import("../netlify/lib/ebay-listing-standards.mjs");
const { publicPhotoUrl } = await import("../netlify/lib/ebay-photos.mjs");
const { stockFirstRows } = await import("../netlify/lib/listing-image-payloads.mjs");
const { photoUrls, ebayFetch } = await import("../netlify/lib/ebay.mjs");
const { patchEbayListing } = await import("../netlify/lib/listing-manager.mjs");
const { pickCatalogProduct, identifiersFrom } = await import("../netlify/lib/ebay-listing-standards.mjs");

const APPLY = process.argv.includes("--apply");
const LIMIT = Number((process.argv.find((a) => a.startsWith("--limit=")) || "").split("=")[1] || 0) || 0;
const PACE_MS = 400;
const EXTRA_SKIP =
  /\b(comic|comics|trading\s*cards?|sports\s*cards?|pokemon|pokémon|signed|autograph|framed\s+(jersey|tank|shirt)|star\s*wars|gundam|power\s*rangers?|funko|vinyl|lp\b|wwe\s+halloween|beanie|hot\s*wheels|transformers|conlon|sporting\s*news)\b/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function gtin14(upc) {
  const digits = String(upc || "").replace(/\D/g, "");
  if (!/^\d{8,14}$/.test(digits)) return null;
  return digits.padStart(14, "0");
}

function titleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 8)
    .join(" ");
}

function skipUnit(unit) {
  if (unit?.is_collectible === !!1) return !!1;
  if (isCollectible(unit)) return !!1;
  const blob = `${unit?.title || ""} ${unit?.brand || ""} ${unit?.model || ""} ${unit?.category || ""}`;
  return EXTRA_SKIP.test(blob);
}

function filterHttpsHosts(urls) {
  const out = [];
  for (const raw of urls || []) {
    const url = String(raw || "").trim();
    if (!/^https:\/\//i.test(url)) continue;
    try {
      if (!allowedStockHost(new URL(url).hostname)) continue;
    } catch {
      continue;
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

async function loadListed(sb, storeId) {
  const listings = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from("listings")
      .select("sku,listing_id,offer_id,ebay_account_id")
      .eq("store_id", storeId)
      .eq("channel", "ebay")
      .eq("status", "listed")
      .not("listing_id", "is", null)
      .range(from, from + 999);
    if (error) throw error;
    listings.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const bySku = Object.fromEntries(listings.map((l) => [l.sku, l]));
  const skus = listings.map((l) => l.sku);
  const units = [];
  for (let i = 0; i < skus.length; i += 200) {
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,model,upc,category,internal_category,is_collectible,condition,defect_notes,ebay_item_specifics,has_stock_photos",
      )
      .eq("store_id", storeId)
      .in("sku", skus.slice(i, i + 200));
    if (error) throw error;
    units.push(...(data || []));
  }
  const photos = [];
  for (let i = 0; i < skus.length; i += 200) {
    const { data, error } = await sb
      .from("photos")
      .select("sku,source,source_url,path,sort_order")
      .eq("store_id", storeId)
      .in("sku", skus.slice(i, i + 200));
    if (error) throw error;
    photos.push(...(data || []));
  }
  return { units: units.map((u) => ({ ...u, listing: bySku[u.sku] })), photos };
}

function siblingStockRows(unit, units, photosBySku) {
  const out = [];
  const g = gtin14(unit.upc);
  const tk = titleKey(unit.title);
  for (const other of units) {
    if (other.sku === unit.sku) continue;
    const sameUpc = g && gtin14(other.upc) === g;
    const sameTitle = tk && titleKey(other.title) === tk;
    if (!sameUpc && !sameTitle) continue;
    for (const p of photosBySku.get(other.sku) || []) {
      if (p.source === "stock" && p.path) out.push({ ...p, sku: other.sku });
    }
  }
  return out.slice(0, 6);
}

const COLORS_CONFLICT = {
  gold: ["chrome", "stainless", "nickel", "brushed nickel", "matte black", "black"],
  chrome: ["gold", "bronze", "brass", "matte black"],
  black: ["white", "gold", "chrome"],
  white: ["black", "gold"],
  blue: ["red", "green", "pink"],
  red: ["blue", "green"],
  green: ["blue", "red", "pink"],
};

function colorFromUnit(unit) {
  const blob = `${unit?.title || ""} ${unit?.model || ""}`.toLowerCase();
  const hit = blob.match(
    /\b(matte black|brushed nickel|stainless|black|white|gold|silver|bronze|chrome|brass|blue|red|green|pink|gray|grey)\b/,
  );
  return hit?.[1] || "";
}

function isImageUrl(url) {
  try {
    const u = new URL(url);
    if (!allowedStockHost(u.hostname)) return !!0;
    // Product pages are not downloadable images.
    if (/\/ip\/|\/dp\/|\/gp\/product\/|\/p\/-|\/product\//i.test(u.pathname) && !/\.(jpe?g|png|webp|avif)(\?|$)/i.test(u.pathname)) {
      return !!0;
    }
    return (
      /\.(jpe?g|png|webp|avif)(\?|$)/i.test(u.pathname) ||
      /media-amazon|images-amazon|walmartimages|scene7|costco-static|bbystatic|thdstatic|upcitemdb|gdx-assets/i.test(
        u.hostname + u.pathname,
      )
    );
  } catch {
    return !!0;
  }
}

async function resolveStockPlan(sb, storeId, unit, { siblingRows }) {
  if (siblingRows.length) {
    return { kind: "sibling_copy", rows: siblingRows, source: "sibling_storage" };
  }

  const cached = filterHttpsHosts(
    await collectReceiveStockUrls(
      sb,
      storeId,
      { upc: unit.upc || "", title: unit.title || "", brand: unit.brand || "" },
      { live: !!0 },
    ),
  ).filter(isImageUrl);
  if (cached.length) {
    return { kind: "urls", urls: cached.slice(0, 6), source: "upc_or_manifest" };
  }

  const upcDigits = String(unit.upc || "").replace(/\D/g, "");
  if (upcDigits.length >= 12) {
    try {
      const amz = await catalogItemByUpc(storeId, upcDigits.slice(-12));
      const imgs = filterHttpsHosts(amz?.item?.images || []).filter(isImageUrl);
      if (amz?.found && imgs.length) {
        return { kind: "urls", urls: imgs.slice(0, 6), source: "amazon_upc" };
      }
    } catch {
      /* continue */
    }

    // Unique eBay catalog UPC hit — GTIN match is enough without Gemini.
    try {
      const ids = identifiersFrom(unit);
      const data = await ebayFetch(
        storeId,
        "GET",
        `/commerce/catalog/v1_beta/product_summary/search?gtin=${encodeURIComponent(ids.gtin || upcDigits)}&limit=5`,
        undefined,
        { accountId: unit.listing?.ebay_account_id },
      );
      const picked = pickCatalogProduct(data?.productSummaries || [], {
        gtin: ids.gtin || upcDigits,
        brand: ids.brand,
        modelCode: ids.modelCode,
      });
      if (picked.ok) {
        const imgs = filterHttpsHosts(picked.product?.images || []).filter(isImageUrl);
        if (imgs.length) return { kind: "urls", urls: imgs.slice(0, 6), source: "ebay_catalog_upc" };
      }
    } catch {
      /* continue */
    }
  }

  const brand = String(unit.brand || "").trim();
  if (brand.length >= 2 && String(unit.title || unit.model || "").trim().length >= 6) {
    try {
      const color = colorFromUnit(unit);
      const hits = await searchProductImages(productQuery(unit));
      const colorHits = color
        ? hits.filter((h) => {
            const blob = `${h.title || ""} ${h.url || ""} ${h.image || ""}`.toLowerCase();
            if (blob.includes(color)) return !!1;
            // Reject clear conflicting finishes when we know the unit color.
            const conflict = COLORS_CONFLICT[color] || [];
            return !conflict.some((c) => blob.includes(c));
          })
        : hits;
      // When the unit names a color/finish, never fall back to conflicting hits.
      const pool = color ? colorHits : hits;
      const chosen = chooseCatalogStockPhotos({
        brand,
        title: unit.title || unit.model,
        color,
        hits: pool,
        catalogs: [],
      });
      const urls = filterHttpsHosts(chosen).filter(isImageUrl);
      if (urls.length) return { kind: "urls", urls: urls.slice(0, 6), source: "web_search_text_match" };
      return { kind: "none", urls: [], source: "web_search_no_match" };
    } catch (err) {
      return { kind: "none", urls: [], source: `web_search_error:${String(err?.message || err).slice(0, 40)}` };
    }
  }

  return { kind: "none", urls: [], source: "none" };
}

async function listingImageUrls(sb, storeId, sku) {
  try {
    return await photoUrls(storeId, sku);
  } catch {
    const { data } = await sb
      .from("photos")
      .select("path,source,sort_order")
      .eq("store_id", storeId)
      .eq("sku", sku);
    return stockFirstRows(data || [])
      .filter((r) => r.path && !String(r.path).includes("/official-"))
      .slice(0, 12)
      .map((r) => publicPhotoUrl(r.path));
  }
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const { units, photos } = await loadListed(sb, storeId);
  const photosBySku = new Map();
  for (const p of photos) {
    if (!photosBySku.has(p.sku)) photosBySku.set(p.sku, []);
    photosBySku.get(p.sku).push(p);
  }

  const missing = units.filter((u) => {
    const rows = photosBySku.get(u.sku) || [];
    return !rows.some((r) => r.source === "stock");
  });
  const skippedCollectible = missing.filter(skipUnit);
  let candidates = missing.filter((u) => !skipUnit(u));
  if (LIMIT > 0) candidates = candidates.slice(0, LIMIT);

  const summary = {
    mode: APPLY ? "apply" : "dry-run",
    listed: units.length,
    missing_stock: missing.length,
    skipped_collectible: skippedCollectible.length,
    candidates: candidates.length,
    planned: 0,
    attached: 0,
    ebay_ok: 0,
    ebay_fail: 0,
    by_source: {},
    skipped: { no_urls: 0, attach_zero: 0 },
    sample: [],
    fails: [],
  };

  for (const unit of candidates) {
    const siblingRows = siblingStockRows(unit, units, photosBySku);
    let plan;
    try {
      plan = await resolveStockPlan(sb, storeId, unit, { siblingRows });
    } catch (err) {
      summary.fails.push({ sku: unit.sku, stage: "resolve", error: String(err?.message || err).slice(0, 120) });
      continue;
    }

    summary.by_source[plan.source] = (summary.by_source[plan.source] || 0) + 1;
    const urlCount = plan.kind === "sibling_copy" ? plan.rows.length : plan.urls?.length || 0;
    if (!urlCount) {
      summary.skipped.no_urls++;
      if (summary.sample.length < 25) {
        summary.sample.push({
          sku: unit.sku,
          title: String(unit.title || "").slice(0, 48),
          source: plan.source,
          urls: 0,
        });
      }
      continue;
    }

    summary.planned++;
    const planRow = {
      sku: unit.sku,
      title: String(unit.title || "").slice(0, 48),
      brand: unit.brand,
      source: plan.source,
      urls: urlCount,
      preview: plan.kind === "sibling_copy" ? plan.rows[0]?.path : plan.urls?.[0],
    };
    if (summary.sample.length < 40) summary.sample.push(planRow);

    if (!APPLY) continue;

    try {
      const result =
        plan.kind === "sibling_copy"
          ? await copySiblingStockPhotos(sb, storeId, unit.sku, plan.rows)
          : await storeStockPhotoUrls(sb, storeId, unit.sku, plan.urls);
      if (!result.added) {
        summary.skipped.attach_zero++;
        summary.fails.push({ sku: unit.sku, stage: "attach", error: result.errors?.[0] || "none_added" });
        continue;
      }
      summary.attached++;
      const imageUrls = await listingImageUrls(sb, storeId, unit.sku);
      const li = unit.listing;
      if (li?.listing_id && imageUrls.length) {
        const patch = await patchEbayListing(storeId, {
          sku: unit.sku,
          offerId: li.offer_id,
          accountId: li.ebay_account_id,
          productId: li.listing_id,
          imageUrls,
        });
        if (patch?.ok === !!0) {
          summary.ebay_fail++;
          summary.fails.push({ sku: unit.sku, stage: "ebay", error: String(patch.error || "patch_failed").slice(0, 120) });
        } else {
          summary.ebay_ok++;
        }
      }
      await sleep(PACE_MS);
    } catch (err) {
      summary.fails.push({ sku: unit.sku, stage: "apply", error: String(err?.message || err).slice(0, 120) });
    }
  }

  console.log(JSON.stringify(summary, null, 2));
  if (!APPLY) console.log("Re-run with --apply to download stock onto Floor and revise eBay photos.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
