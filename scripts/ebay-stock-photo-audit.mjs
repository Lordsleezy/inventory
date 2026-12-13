/**
 * Audit live eBay listings: stock photo vs camera photo for the same SKU.
 * Flags mismatches (wrong catalog image), then optionally replaces stock + revises eBay.
 *
 *   node --experimental-strip-types scripts/ebay-stock-photo-audit.mjs
 *   node --experimental-strip-types scripts/ebay-stock-photo-audit.mjs --sku=12672
 *   node --experimental-strip-types scripts/ebay-stock-photo-audit.mjs --apply
 *   node --experimental-strip-types scripts/ebay-stock-photo-audit.mjs --apply --limit=40
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { publicPhotoUrl } from "../netlify/lib/ebay-photos.mjs";
import { sameProductPhotos, judgeStockPhoto } from "../netlify/lib/stock-photo-verify.mjs";
import { collectReceiveStockUrls } from "../netlify/lib/receive-stock-photos.mjs";
import { storeStockPhotoUrls, allowedStockHost } from "../netlify/lib/stock-photo-store.mjs";
import { chooseCatalogStockPhotos } from "../netlify/lib/stock-photo-match.mjs";
import { searchProductImages, productQuery } from "../netlify/lib/visual-product-search.mjs";
import { catalogItemByUpc } from "../netlify/lib/amazon.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { photoUrls } from "../netlify/lib/ebay.mjs";
import { isCollectible } from "../netlify/lib/ebay-listing-standards.mjs";

const APPLY = process.argv.includes("--apply");
const LIMIT = Number((process.argv.find((a) => a.startsWith("--limit=")) || "").split("=")[1] || 0) || 0;
const ONLY = (process.argv.find((a) => a.startsWith("--sku=")) || "").split("=")[1] || "";
const PACE_MS = 350;
const EXTRA_SKIP =
  /\b(comic|comics|trading\s*cards?|sports\s*cards?|pokemon|pokémon|signed|autograph|framed\s+(jersey|tank|shirt)|funko|vinyl|lp\b)\b/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

function skipUnit(unit) {
  if (unit?.is_collectible) return !!1;
  if (isCollectible(unit)) return !!1;
  const blob = `${unit?.title || ""} ${unit?.brand || ""} ${unit?.model || ""}`;
  return EXTRA_SKIP.test(blob);
}

async function loadCameraBytes(url) {
  const response = await fetch(url, {
    redirect: "follow",
    headers: { Accept: "image/avif,image/webp,image/png,image/jpeg", "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) return null;
  const mime = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 1500 || bytes.length > 4_000_000) return null;
  const sniffed = /^image\/(jpeg|png|webp|gif)/.test(mime)
    ? mime
    : (/\.png(\?|$)/i.test(url) ? "image/png" : /\.webp(\?|$)/i.test(url) ? "image/webp" : "image/jpeg");
  return { base64: bytes.toString("base64"), mime: sniffed === "image/jpg" ? "image/jpeg" : sniffed };
}

async function resolveReplacementUrls(sb, storeId, unit) {
  const cached = filterHttpsHosts(
    await collectReceiveStockUrls(
      sb,
      storeId,
      { upc: unit.upc || "", title: unit.title || "", brand: unit.brand || "" },
      { live: !!0 },
    ),
  );
  if (cached.length) return { urls: cached.slice(0, 6), source: "upc_or_manifest" };

  const upcDigits = String(unit.upc || "").replace(/\D/g, "");
  if (upcDigits.length >= 12) {
    try {
      const amz = await catalogItemByUpc(storeId, upcDigits.slice(-12));
      const imgs = filterHttpsHosts(amz?.item?.images || []);
      if (amz?.found && imgs.length) return { urls: imgs.slice(0, 6), source: "amazon_upc" };
    } catch {
      /* continue */
    }
  }

  const brand = String(unit.brand || "").trim();
  if (brand.length >= 2 && String(unit.title || unit.model || "").trim().length >= 6) {
    try {
      const hits = await searchProductImages(productQuery(unit));
      const chosen = chooseCatalogStockPhotos({
        brand,
        title: unit.title || unit.model,
        hits,
        catalogs: [],
      });
      const urls = filterHttpsHosts(chosen);
      if (urls.length) return { urls: urls.slice(0, 6), source: "web_search_text_match" };
    } catch {
      /* continue */
    }
  }
  return { urls: [], source: "none" };
}

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY required");
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const listings = [];
  for (let from = 0; ; from += 1000) {
    let q = sb
      .from("listings")
      .select("sku,listing_id,offer_id,ebay_account_id")
      .eq("store_id", storeId)
      .eq("channel", "ebay")
      .eq("status", "listed")
      .not("listing_id", "is", null)
      .range(from, from + 999);
    if (ONLY) q = q.eq("sku", ONLY);
    const { data, error } = await q;
    if (error) throw error;
    listings.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const byListing = Object.fromEntries(listings.map((l) => [l.sku, l]));
  const skus = listings.map((l) => l.sku);

  const units = [];
  const photos = [];
  for (let i = 0; i < skus.length; i += 200) {
    const chunk = skus.slice(i, i + 200);
    const { data: u, error: ue } = await sb
      .from("units")
      .select("sku,title,brand,model,upc,category,is_collectible,condition")
      .eq("store_id", storeId)
      .in("sku", chunk);
    if (ue) throw ue;
    units.push(...(u || []).map((row) => ({ ...row, listing: byListing[row.sku] })));
    const { data: p, error: pe } = await sb
      .from("photos")
      .select("id,sku,source,source_url,path,sort_order")
      .eq("store_id", storeId)
      .in("sku", chunk);
    if (pe) throw pe;
    photos.push(...(p || []));
  }

  const photosBySku = new Map();
  for (const p of photos) {
    if (!photosBySku.has(p.sku)) photosBySku.set(p.sku, []);
    photosBySku.get(p.sku).push(p);
  }

  let candidates = units.filter((u) => {
    if (skipUnit(u)) return !!0;
    const rows = photosBySku.get(u.sku) || [];
    return rows.some((r) => r.source === "stock" && r.path) && rows.some((r) => r.source === "camera" && r.path);
  });
  if (LIMIT > 0) candidates = candidates.slice(0, LIMIT);

  const summary = {
    mode: APPLY ? "apply" : "dry-run",
    listed: units.length,
    with_both: candidates.length,
    checked: 0,
    match: 0,
    mismatch: 0,
    unclear: 0,
    errors: 0,
    fixed: 0,
    ebay_ok: 0,
    ebay_fail: 0,
    mismatches: [],
    fails: [],
  };

  for (const unit of candidates) {
    const rows = photosBySku.get(unit.sku) || [];
    const stock = rows.filter((r) => r.source === "stock" && r.path).sort((a, b) => a.sort_order - b.sort_order)[0];
    const camera = rows.filter((r) => r.source === "camera" && r.path).sort((a, b) => a.sort_order - b.sort_order)[0];
    if (!stock || !camera) continue;

    const stockUrl = stock.source_url && /^https:\/\//i.test(stock.source_url)
      ? stock.source_url
      : publicPhotoUrl(stock.path);
    const cameraUrl = publicPhotoUrl(camera.path);

    summary.checked++;
    let verdict;
    try {
      const cam = await loadCameraBytes(cameraUrl);
      if (!cam) {
        // Fall back to judging stock alone against title identity.
        const alone = await judgeStockPhoto(stockUrl, {
          brand: unit.brand,
          upc: unit.upc,
          expanded_title: unit.title,
          description: `${unit.brand || ""} ${unit.model || ""} ${unit.title || ""}`.trim(),
        });
        verdict = {
          same: alone.same_product === !!1,
          reason: alone.reason || "stock_only_judge",
          mode: "stock_only",
        };
      } else {
        const cmp = await sameProductPhotos(stockUrl, cam.base64, cam.mime, {
          brand: unit.brand,
          upc: unit.upc,
          expanded_title: unit.title,
          description: `${unit.brand || ""} ${unit.model || ""} ${unit.title || ""}`.trim(),
        });
        verdict = { same: cmp.same === !!1, reason: cmp.reason || "", mode: "camera_vs_stock" };
      }
    } catch (err) {
      summary.errors++;
      summary.fails.push({ sku: unit.sku, error: String(err?.message || err).slice(0, 140) });
      await sleep(PACE_MS);
      continue;
    }

    if (verdict.same) {
      summary.match++;
    } else if (!verdict.reason || /unclear|unknown|cannot|can't tell|unsure/i.test(verdict.reason)) {
      summary.unclear++;
    } else {
      summary.mismatch++;
      const row = {
        sku: unit.sku,
        title: String(unit.title || "").slice(0, 60),
        brand: unit.brand,
        model: unit.model,
        upc: unit.upc,
        reason: String(verdict.reason || "").slice(0, 160),
        stock_url: String(stockUrl || "").slice(0, 120),
        mode: verdict.mode,
      };
      summary.mismatches.push(row);

      if (APPLY) {
        try {
          // Drop bad stock rows for this SKU (keep camera).
          const stockIds = rows.filter((r) => r.source === "stock").map((r) => r.id).filter(Boolean);
          if (stockIds.length) {
            const { error: delErr } = await sb.from("photos").delete().in("id", stockIds);
            if (delErr) throw delErr;
          }
          await sb.from("units").update({ has_stock_photos: !!0, updated_at: new Date().toISOString() }).eq("store_id", storeId).eq("sku", unit.sku);

          const repl = await resolveReplacementUrls(sb, storeId, unit);
          let attached = 0;
          if (repl.urls.length) {
            // Prefer replacements that pass a stock-only judge.
            const good = [];
            for (const url of repl.urls.slice(0, 4)) {
              try {
                const j = await judgeStockPhoto(url, {
                  brand: unit.brand,
                  upc: unit.upc,
                  expanded_title: unit.title,
                  description: `${unit.brand || ""} ${unit.model || ""} ${unit.title || ""}`.trim(),
                });
                if (j.same_product === !!1) good.push(url);
              } catch {
                /* skip */
              }
            }
            const use = good.length ? good : [];
            if (use.length) {
              const stored = await storeStockPhotoUrls(sb, storeId, unit.sku, use);
              attached = stored?.added || use.length;
            }
          }

          // Always revise eBay so hero is camera (or new stock) not the old wrong image.
          const images = await photoUrls(storeId, unit.sku);
          const result = await patchEbayListing(storeId, {
            sku: unit.sku,
            imageUrls: images,
            syncFloorAsk: !!0,
          });
          if (result?.ok) {
            summary.ebay_ok++;
            summary.fixed++;
            row.fixed = !!1;
            row.replacement_source = repl.source;
            row.attached = attached;
          } else {
            summary.ebay_fail++;
            row.ebay_error = String(result?.error || result).slice(0, 140);
          }
        } catch (err) {
          summary.ebay_fail++;
          summary.fails.push({ sku: unit.sku, stage: "fix", error: String(err?.message || err).slice(0, 140) });
        }
      }
    }

    if (summary.checked % 25 === 0) {
      console.error(JSON.stringify({
        progress: summary.checked,
        of: candidates.length,
        match: summary.match,
        mismatch: summary.mismatch,
        unclear: summary.unclear,
        errors: summary.errors,
      }));
    }
    await sleep(PACE_MS);
  }

  console.log(JSON.stringify(summary, null, 2));
  if (!APPLY) console.log("Re-run with --apply to delete bad stock, fetch replacements, and revise eBay.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
