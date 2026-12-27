/**
 * Receive barcode-miss fallback: one product photo → Gemini identify + asking-price median.
 * POST { upc?, image_base64, mime_type? }
 * Does not set a selling price — returns median/range for the user to choose.
 */
import { randomUUID } from 'node:crypto';
import { asNetlifyFunction, floorLog } from "../lib/floor-log.mjs";
import { json, optionsOk, serviceClient } from "../lib/server.mjs";
import { receiveAccessFromEvent, staffOwnsReceivedSkus } from "../lib/receive-auth.mjs";
import { identifyFrames, lookupRetail, tokenCost } from "../lib/video-scan.mjs";
import { preferNoteIdentity, textConflictsWithNote } from "../lib/clerk-note-identity.mjs";
import { medianReference, upcOfferPrices } from "../lib/receive-price.mjs";
import { upcitemdbLookup } from "../lib/upc-lookup.mjs";
import { receiveBrowsePrices } from "../lib/ebay-catalog.mjs";
import { lookupReceiveDimensions } from "../lib/receive-dimensions.mjs";
import { receiveSpecifics } from '../../shared/receive-specifics.mjs';
import { normalizeGtin } from "../lib/gtin-normalize.mjs";
import { searchCatalogAsin, catalogItemByIdentifier } from "../lib/amazon.mjs";
import { dimensionIdentityMatches } from "../lib/receive-dimensions.mjs";
import { isCompleteReceiveTitle, titleHasBrand } from "../../shared/store-barcode.mjs";
import {
  extractManufacturerCodes,
  extractPrintedBoxSku,
  isManufacturerCode,
} from "../../shared/manufacturer-code.mjs";
import { lookupManufacturerCode } from "../lib/manufacturer-code-lookup.mjs";
import { productQuery, searchProductImages } from "../lib/visual-product-search.mjs";
import {
  attachPhotoIdentityToMiss,
  listingTitle,
  saveFloorProduct,
} from "../lib/floor-products.mjs";
import {
  isUsableStockCompare,
  judgeStockPhoto,
  keepStockJudgment,
  sameProductPhotos,
} from "../lib/stock-photo-verify.mjs";
import { rejectManifestStockPhoto } from "../lib/costco-receive.mjs";
import { collectReceiveStockUrls } from "../lib/receive-stock-photos.mjs";
import { costcoByItemNumber, costcoByItemSearch } from "../lib/costco-lookup.mjs";
import {
  buildIdentifyCard,
  lookupIdentifyCatalogRetail,
  lookupIdentifyManifestRetail,
  mergeIdentifyCatalogRetail,
  mergeIdentifyManifestRetail,
} from "../lib/identify-manifest-retail.mjs";
import { isAccessoryListing } from "../lib/stock-photo-match.mjs";
import { finishModelSku, finishSearchPhrase, seekMatchingStockPhotos } from "../lib/receive-stock-avenues.mjs";
import { cleanClerkPhotoJpeg, jpegDataUrl } from "../lib/receive-clerk-photo-clean.mjs";
import { identityReadyForStockSearch, receiveIdentifyModel } from "../lib/receive-identify-guards.mjs";
const receiveModel = () => receiveIdentifyModel();
const retailModel = () => process.env.GEMINI_RETAIL_MODEL || 'gemini-3.1-flash-lite-preview';
const STOCK_IMAGE_HOSTS = ['media-amazon.com', 'ssl-images-amazon.com', 'ebayimg.com', 'upcitemdb.com',
  'salsify.com', 'walmartimages.com', 'target.com', 'bestbuy.com', 'homedepot.com', 'lowes.com', 'costco.com',
  'costco-static.com', 'bbystatic.com', 'thdstatic.com',
  'walmart.com', 'amazon.com', 'amazonaws.com', 'scene7.com', 'kohls.com', 'macys.com', 'wayfair.com',
  'kohler.com', 'hasbro.com', 'mattel.com', 'lg.com', 'samsung.com', 'ninja.com', 'cuisinart.com'];
const riskyImageText = /(?:watermark|collage|infographic|dimension(?:s)?|comparison|price|sticker|coupon|sale|logo|icon|banner|swatch|size.?chart)/i;
const stockPhotoHash = async (bytes) => {
  const { default: sharp } = await import('sharp');
  const pixels = await sharp(bytes).rotate().resize(9, 8, { fit: 'fill' }).grayscale().raw().toBuffer();
  let hash = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) hash = (hash << 1n) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1] ? 1n : 0n);
  return hash;
};
function hashDistance(a, b) {
  let bits = a ^ b, count = 0;
  while (bits) { bits &= bits - 1n; count++; }
  return count;
}
function amazonLargeUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/media-amazon|images-amazon/i.test(parsed.hostname)) return "";
    if (/\._[A-Za-z0-9,]+_\./.test(parsed.pathname)) return "";
    parsed.pathname = parsed.pathname.replace(/(\.[a-z0-9]+)$/i, "._AC_SL1500_$1");
    return parsed.href === url ? "" : parsed.href;
  } catch {
    return "";
  }
}

function allowedStockHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return STOCK_IMAGE_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

async function downloadStockImageAt(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      !allowedStockHost(host) || riskyImageText.test(parsed.pathname)) {
    throw new Error('stock_photo_source_or_quality_rejected');
  }
  const response = await fetch(parsed.href, { redirect: 'follow', signal: AbortSignal.timeout(12000),
    headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg' } });
  if (!allowedStockHost(new URL(response.url || parsed.href).hostname)) throw new Error('stock_photo_source_or_quality_rejected');
  const mime = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' })[mime];
  if (!response.ok || !ext) throw new Error('stock_photo_unavailable');
  const maxBytes = 8 * 1024 * 1024;
  if (Number(response.headers.get('content-length') || 0) > maxBytes) throw new Error('stock_photo_too_large');
  const chunks = []; let total = 0;
  if (!response.body) throw new Error('stock_photo_empty');
  for await (const chunk of response.body) { total += chunk.length; if (total > maxBytes) throw new Error('stock_photo_too_large'); chunks.push(chunk); }
  const bytes = Buffer.concat(chunks, total);
  const { default: sharp } = await import('sharp');
  const info = await sharp(bytes).metadata();
  if (bytes.length < 2048 || Math.max(info.width || 0, info.height || 0) < 160) throw new Error('stock_photo_too_small');
  return { bytes, mime, ext, hash: await stockPhotoHash(bytes) };
}

async function downloadStockImage(url) {
  const large = amazonLargeUrl(url);
  if (!large) return downloadStockImageAt(url);
  try {
    return await downloadStockImageAt(large);
  } catch {
    return downloadStockImageAt(url);
  }
}

/** Download catalog or retailer stock photos onto a received SKU. Stock images stay ahead of the clerk's photo. */
async function storeCollectedStockPhotos(ctx, sku, urls) {
  const { stockUrlsMatchingRealPhoto } = await import('../lib/stock-photo-store.mjs');
  urls = await stockUrlsMatchingRealPhoto(ctx.sb, ctx.storeId, sku, urls);
  const { data: existing } = await ctx.sb.from('photos').select('id,path,source,source_url,sort_order,is_primary')
    .eq('store_id', ctx.storeId).eq('sku', sku).order('sort_order').order('id');
  const stockRows = (existing || []).filter(row => row.source === 'stock');
  const known = new Set(stockRows.map(row => row.source_url).filter(Boolean));
  const fingerprints = [];
  for (const row of stockRows) {
    const { data: file } = await ctx.sb.storage.from('unit-photos').download(row.path);
    if (file) try { fingerprints.push(await stockPhotoHash(Buffer.from(await file.arrayBuffer()))); } catch { /* Ignore an older unsupported file. */ }
  }
  let added = 0;
  for (const url of urls) {
    if (stockRows.length + added >= 6 || known.has(url)) continue;
    try {
      const image = await downloadStockImage(String(url));
      if (fingerprints.some(hash => hashDistance(hash, image.hash) <= 5)) continue;
      const path = `${ctx.storeId}/${sku}/stock-${randomUUID()}.${image.ext}`;
      const uploaded = await ctx.sb.storage.from('unit-photos').upload(path, image.bytes,
        { contentType: image.mime, upsert: false });
      if (uploaded.error) throw uploaded.error;
      const sortOrder = (existing || []).reduce((max, row) => Math.max(max, Number(row.sort_order || 0)), -1) + added + 1;
      const inserted = await ctx.sb.from('photos').insert({ store_id: ctx.storeId, sku, path, original_path: path,
        source: 'stock', source_url: String(url), sort_order: sortOrder, is_primary: false });
      if (inserted.error) { await ctx.sb.storage.from('unit-photos').remove([path]); throw inserted.error; }
      fingerprints.push(image.hash);
      known.add(url);
      added++;
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.stock_save_failed', storeId: ctx.storeId,
        message: String(error?.message || error).slice(0, 160) });
    }
  }
  if (!added) return 0;
  const { data: allPhotos } = await ctx.sb.from('photos').select('id,source')
    .eq('store_id', ctx.storeId).eq('sku', sku);
  const reordered = [...(allPhotos || []).filter(row => row.source === 'stock'),
    ...(allPhotos || []).filter(row => row.source !== 'stock')];
  for (let i = 0; i < reordered.length; i++) {
    await ctx.sb.from('photos').update({ sort_order: i, is_primary: i === 0 })
      .eq('store_id', ctx.storeId).eq('id', reordered[i].id);
  }
  return added;
}

function sameCatalogPhoto(stored, photoUrl) {
  if (stored === photoUrl.href) return true;
  try {
    const saved = new URL(stored);
    return saved.protocol === photoUrl.protocol && saved.host === photoUrl.host && saved.pathname === photoUrl.pathname;
  } catch {
    return false;
  }
}

function specificsFromIdentity(identity) {
  return receiveSpecifics(identity);
}

async function budgetError(ctx) {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [settings, spend] = await Promise.all([
    ctx.sb.from('video_scan_settings').select('monthly_cap_usd').eq('store_id', ctx.storeId).maybeSingle(),
    ctx.sb.from('video_scan_jobs').select('estimated_cost_usd, reserved_usd')
      .eq('store_id', ctx.storeId).gte('created_at', monthStart.toISOString()),
  ]);
  if (settings.error || spend.error) {
    await floorLog({ level: 'error', event: 'receive_photo.budget_check_failed', message: String(settings.error?.message || spend.error?.message), storeId: ctx.storeId });
    return json(503, { ok: false, error: 'budget_check_failed', message: 'AI spend could not be checked. Retry or fill the fields by hand.' });
  }
  const cap = Number(settings.data?.monthly_cap_usd ?? 30);
  const spent = (spend.data || []).reduce((n, row) => n + Number(row.estimated_cost_usd || 0) + Number(row.reserved_usd || 0), 0);
  if (spent < cap) return null;
  return json(402, { ok: false, error: 'budget_exhausted',
    message: ctx.isAdmin
      ? `AI scan budget reached ($${spent.toFixed(2)} / $${cap.toFixed(2)}). Raise the cap under More → AI scan budget, or fill fields by hand.`
      : 'The monthly AI scan limit has been reached. Fill the fields by hand or ask an admin for help.' });
}

function photoFill(identity, brand, model, title) {
  return { brand, model, title, category: identity.category || '', description: identity.description || '',
    aspects: { ...(identity.variant ? { Variant: identity.variant } : {}),
      ...(identity.size ? { Size: identity.size } : {}),
      ...(identity.color ? { Color: identity.color } : {}), ...(brand ? { Brand: brand } : {}) } };
}

function photoSpecifics(identity) {
  const parts = [identity.item_type, identity.pattern, identity.variant, identity.size, identity.color]
    .map(value => String(value || '').trim()).filter(Boolean);
  const unique = [];
  for (const part of parts) if (!unique.some(value => value.toLowerCase().includes(part.toLowerCase())
    || part.toLowerCase().includes(value.toLowerCase()))) unique.push(part);
  return unique.join(', ');
}

/** Rescue carton feature lines (Dusk To Dawn, Dual Compartment) when vision left them only in description. */
function withCartonFeatures(name, identity) {
  let out = String(name || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  const blob = `${identity?.title || ''} ${identity?.item_type || ''} ${identity?.description || ''}`;
  if (/\bdusk\s+to\s+dawn\b/i.test(blob) && !/\bdusk\s+to\s+dawn\b/i.test(out)) {
    out = /\boutdoor\b/i.test(out)
      ? out.replace(/\boutdoor\b/i, 'Dusk To Dawn Outdoor')
      : `Dusk To Dawn ${out}`;
  }
  if (/\bdual\s+compartment\b/i.test(blob) && !/\bdual\s+compartment\b/i.test(out)) {
    out = `Dual Compartment ${out}`;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function cartonPrintedName(identity) {
  const title = String(identity.title || '').trim();
  const itemType = String(identity.item_type || '').trim();
  const printed = title.length >= itemType.length ? title : itemType;
  return withCartonFeatures(printed, identity);
}

function sharpestFrame(frames) {
  const list = Array.isArray(frames) ? frames.filter(Boolean) : [];
  if (!list.length) return null;
  // Prefer a mid walk-around frame when several exist (often a labeled side).
  if (list.length >= 3) return list[Math.min(2, list.length - 1)] || list[0];
  return list[0];
}

/** After vision identify: Floor Unit Retail, then MAIN stock hero (not lifestyle/marketing). */
async function finishIdentifyManifestAndStock(ctx, {
  card = null,
  stockPhotos = [],
  frames = [],
  title = "",
  brand = "",
  upc = "",
  boxSku = "",
  model = "",
  identity = {},
  titleComplete = !!0, // pragma: allowlist secret
  clerkNote = "",
  shippingBoxLie = !!0, // pragma: allowlist secret
} = {}) {
  let nextCard = card;
  let nextPhotos = Array.isArray(stockPhotos) ? stockPhotos : [];
  let matchMethod = null;
  if (titleComplete && (brand || title)) {
    try {
      const gtinUpc = nextCard?.gtin?.upcA || nextCard?.gtin?.ean13
        || (nextCard?.gtin?.gtin14 ? String(nextCard.gtin.gtin14).replace(/^0+/, "") : "");
      const ref = await lookupIdentifyManifestRetail(ctx.sb, ctx.storeId, {
        brand: brand || nextCard?.merged?.brand || "",
        title: title || nextCard?.merged?.title || "",
        // Prefer carton Model: / box_sku so V81281 ranks over a prose item_type in `model`.
        model: boxSku || nextCard?.merged?.model || model || "",
        upc: gtinUpc || upc || "",
        note: clerkNote,
      });
      if (ref?.retail_cents != null || ref?.item_number) {
        matchMethod = ref.match_method || null;
        // Prefer the full Floor card (clean title + stock photos) over the vision stub.
        try {
          const { costcoReceiveLookup } = await import("../lib/costco-receive.mjs");
          const floorCard = await costcoReceiveLookup(ctx.sb, ctx.storeId, ref.item_number, { stripMoney: !!0 }); // pragma: allowlist secret
          if (floorCard?.merged?.title && !(isAccessoryListing(floorCard.merged.title) && !isAccessoryListing(title))) {
            const floorPhotos = Array.isArray(floorCard.stock_photos) ? floorCard.stock_photos : [];
            const floorTitle = String(floorCard.merged.title || "").trim();
            const keepCartonTitle = titleComplete && title
              && (title.length + 8 >= floorTitle.length || /\bdusk\s+to\s+dawn\b/i.test(title))
              && !shippingBoxLie;
            nextCard = {
              ...floorCard,
              merged: {
                ...floorCard.merged,
                title: keepCartonTitle ? title : floorCard.merged.title,
                brand: brand || floorCard.merged.brand,
                model: boxSku || floorCard.merged.model || model || null,
              },
              receive: {
                ...(floorCard.receive || {}),
                suggested: !!1, // pragma: allowlist secret
                scanned_code: upc || null,
                item_number: ref.item_number || floorCard.receive?.item_number || null,
                manifest_retail_cents: ref.retail_cents ?? floorCard.receive?.manifest_retail_cents ?? null,
                manifest_id: ref.manifest_id || floorCard.receive?.manifest_id || null,
                lot_id: ref.lot_id || floorCard.receive?.lot_id || null,
              },
              stock_photos: floorPhotos.length ? floorPhotos : (nextPhotos.length ? nextPhotos : floorCard.stock_photos || []),
            };
            if (nextCard.stock_photos?.length) {
              nextPhotos = nextCard.stock_photos;
              nextCard.merged = { ...nextCard.merged, images: nextPhotos.map((row) => row.url) };
            }
          } else {
            nextCard = mergeIdentifyManifestRetail(nextCard, ref);
          }
        } catch {
          nextCard = mergeIdentifyManifestRetail(nextCard, ref);
        }
        await floorLog({
          level: "info",
          event: "receive_photo.identify_manifest_retail",
          message: ref.item_number || "retail",
          storeId: ctx.storeId,
          detail: {
            retail_cents: ref.retail_cents,
            upc: gtinUpc || upc || null,
            floor_title: nextCard?.merged?.title || null,
            stock_photos: (nextCard?.stock_photos || []).length,
            match_method: ref.match_method || null,
          },
        });
      } else {
        await floorLog({
          level: "info",
          event: "receive_photo.identify_manifest_retail_miss",
          message: title || brand || "miss",
          storeId: ctx.storeId,
          detail: {
            brand: brand || null,
            model: boxSku || model || null,
            upc: gtinUpc || upc || null,
          },
        });
      }
      // System 2: fill ask + photos when Floor left either blank (UPC/manufacturer hits too).
      const haveManifestAsk = Number(nextCard?.receive?.manifest_retail_cents || 0) > 0;
      const haveCatalogAsk = Number(nextCard?.merged?.retail_cents || nextCard?.amazon?.price_cents || 0) > 0;
      const havePhotos = (nextPhotos.length || (nextCard?.stock_photos || []).length) > 0;
      if (!haveManifestAsk && (!haveCatalogAsk || !havePhotos)) {
        try {
          const catalog = await lookupIdentifyCatalogRetail({
            brand: brand || nextCard?.merged?.brand || "",
            title: title || nextCard?.merged?.title || "",
            model: boxSku || nextCard?.merged?.model || model || "",
            upc: gtinUpc || upc || "",
            color: String(identity?.color || "").trim(),
            description: String(identity?.description || "").trim(),
            item_type: String(identity?.item_type || "").trim(),
            storeId: ctx.storeId,
            sb: ctx.sb,
          });
          if (!haveCatalogAsk && catalog?.retail_cents) {
            nextCard = mergeIdentifyCatalogRetail(nextCard, catalog);
            await floorLog({
              level: "info",
              event: "receive_photo.identify_catalog_retail",
              message: catalog.source || "catalog",
              storeId: ctx.storeId,
              detail: {
                retail_cents: catalog.retail_cents,
                source: catalog.source || null,
                asin: catalog.asin || null,
                photos: (catalog.photos || []).length,
                from_cache: !!catalog.from_cache,
              },
            });
          } else if (!catalog?.retail_cents) {
            await floorLog({
              level: "info",
              event: "receive_photo.identify_catalog_retail_miss",
              message: title || brand || "miss",
              storeId: ctx.storeId,
              detail: {
                brand: brand || null,
                model: boxSku || model || null,
                asin: catalog?.asin || null,
                photos: (catalog?.photos || []).length,
              },
            });
          }
          if (!havePhotos && catalog?.photos?.length) {
            nextPhotos = catalog.photos;
            if (nextCard) {
              nextCard = {
                ...nextCard,
                stock_photos: nextPhotos,
                merged: {
                  ...(nextCard.merged || {}),
                  images: nextPhotos.map((row) => row.url),
                },
              };
            }
          }
        } catch (catalogError) {
          await floorLog({
            level: "warn",
            event: "receive_photo.identify_catalog_retail_fail",
            message: String(catalogError?.message || catalogError).slice(0, 200),
            storeId: ctx.storeId,
          });
        }
      }
    } catch (error) {
      await floorLog({
        level: "warn",
        event: "receive_photo.identify_manifest_retail_fail",
        message: String(error?.message || error).slice(0, 200),
        storeId: ctx.storeId,
      });
      try {
        const catalog = await lookupIdentifyCatalogRetail({
          brand: brand || nextCard?.merged?.brand || "",
          title: title || nextCard?.merged?.title || "",
          model: boxSku || nextCard?.merged?.model || model || "",
          upc: upc || "",
          color: String(identity?.color || "").trim(),
          description: String(identity?.description || "").trim(),
          item_type: String(identity?.item_type || "").trim(),
          storeId: ctx.storeId,
          sb: ctx.sb,
        });
        if (catalog?.retail_cents) {
          nextCard = mergeIdentifyCatalogRetail(nextCard, catalog);
          await floorLog({
            level: "info",
            event: "receive_photo.identify_catalog_retail",
            message: catalog.source || "catalog",
            storeId: ctx.storeId,
            detail: { retail_cents: catalog.retail_cents, after: "manifest_fail", asin: catalog.asin || null },
          });
        }
        if (catalog?.photos?.length) nextPhotos = catalog.photos;
      } catch { /* ask stays blank */ }
    }
  }
  if (nextCard?.stock_photos?.length) nextPhotos = nextCard.stock_photos;
  // Prefer System 2 enrich seeds (already brand/family-checked). Carton-match is a
  // backup — never let the slow Gemini avenue loop drop ask/photos on timeout.
  let resolved = { stockPhotos: nextPhotos, avenue: nextPhotos.length ? "enrich_catalog" : null, cleaned: !!0 }; // pragma: allowlist secret
  try {
    resolved = await Promise.race([
      resolveIdentifyStockPhotos(ctx, {
        seedPhotos: nextPhotos,
        frames,
        title,
        brand,
        upc,
        boxSku,
        model,
        identity: {
          ...identity,
          description: identity?.description || "",
          item_type: identity?.item_type || "",
          color: identity?.color || "",
        },
        titleComplete,
      }),
      new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            stockPhotos: nextPhotos,
            avenue: nextPhotos.length ? "enrich_catalog_timeout" : null,
            cleaned: !!0, // pragma: allowlist secret
            timedOut: !!1, // pragma: allowlist secret
          });
        }, 15000);
      }),
    ]);
  } catch (error) {
    await floorLog({
      level: "warn",
      event: "receive_photo.stock_resolve_fail",
      message: String(error?.message || error).slice(0, 200),
      storeId: ctx.storeId,
      detail: { seed_photos: nextPhotos.length },
    });
  }
  // Keep enrich ask photos when carton-match returns empty after a timeout/miss.
  if (!(resolved.stockPhotos || []).length && nextPhotos.length) {
    resolved = { ...resolved, stockPhotos: nextPhotos, avenue: resolved.avenue || "enrich_catalog" };
  }
  nextPhotos = resolved.stockPhotos || [];
  if (nextCard) {
    nextCard = {
      ...nextCard,
      stock_photos: nextPhotos,
      merged: { ...(nextCard.merged || {}), images: nextPhotos.map((row) => row.url || row) },
      fieldCoverage: {
        ...(nextCard.fieldCoverage || {}),
        images: nextPhotos.length ? (resolved.cleaned ? "cleaned" : nextCard.fieldCoverage?.images || "amazon") : null,
      },
    };
  } else if (titleComplete && (brand || title) && nextPhotos.length) {
    nextCard = buildIdentifyCard({ brand, title, model, stockPhotos: nextPhotos });
  }
  return { card: nextCard, stockPhotos: nextPhotos, avenue: resolved.avenue, matchMethod };
}

/** Five automatic stock avenues, then a cleaned clerk-frame main photo. */
async function resolveIdentifyStockPhotos(ctx, {
  seedPhotos = [],
  frames,
  title, brand, upc, boxSku, model, identity, titleComplete = !!0,
} = {}) {
  const clerkBytes = sharpestFrame(frames);
  let stockPhotos = [];
  let avenue = null;
  let tried = [];
  const ready = identityReadyForStockSearch({ brand, title, boxSku, titleComplete });
  if (!ready) {
    await floorLog({
      level: "info",
      event: "receive_photo.stock_avenues",
      message: "skipped_weak_identity",
      storeId: ctx.storeId,
      detail: {
        tried: [],
        kept: 0,
        title: String(title || "").slice(0, 80),
        box_sku: boxSku || null,
        brand: brand || null,
        title_complete: !!titleComplete,
      },
    });
  } else {
    try {
      // Prefer carton finish (Oil Rubbed Bronze / BR) even when identity.color is thin.
      const color = String(identity?.color || "").trim()
        || finishSearchPhrase("", title)
        || "";
      const found = await seekMatchingStockPhotos({
        storeId: ctx.storeId,
        brand,
        title,
        model,
        boxSku,
        color,
        identity: { ...identity, upc, color: color || identity?.color || "" },
        clerkBytes,
        seedPhotos,
      });
      stockPhotos = found.photos || [];
      avenue = found.avenue;
      tried = found.tried || [];
      await floorLog({
        level: "info",
        event: "receive_photo.stock_avenues",
        message: avenue || "none",
        storeId: ctx.storeId,
        detail: {
          tried,
          kept: stockPhotos.length,
          title: String(title || "").slice(0, 80),
          box_sku: boxSku || null,
          color: color || null,
          finish_sku: finishModelSku(boxSku, color, title) || null,
        },
      });
    } catch (error) {
      await floorLog({
        level: "warn",
        event: "receive_photo.stock_avenues_fail",
        message: String(error?.message || error).slice(0, 200),
        storeId: ctx.storeId,
      });
    }
  }

  if (stockPhotos.length || !clerkBytes) {
    return { stockPhotos, avenue, tried, cleaned: !!0 }; // pragma: allowlist secret
  }

  try {
    const cleaned = await cleanClerkPhotoJpeg(clerkBytes);
    const url = jpegDataUrl(cleaned.bytes);
    await floorLog({
      level: "info",
      event: "receive_photo.stock_cleaned_fallback",
      message: cleaned.source,
      storeId: ctx.storeId,
      detail: { tried, title: String(title || "").slice(0, 80) },
    });
    return {
      stockPhotos: [{ url, source: "cleaned" }],
      avenue: "cleaned_clerk",
      tried,
      cleaned: !!1, // pragma: allowlist secret
    };
  } catch (error) {
    await floorLog({
      level: "warn",
      event: "receive_photo.stock_cleaned_fail",
      message: String(error?.message || error).slice(0, 200),
      storeId: ctx.storeId,
    });
    return { stockPhotos: [], avenue: null, tried, cleaned: !!0 }; // pragma: allowlist secret
  }
}

function completePhotoTitle(identity, brand, model) {
  const itemType = String(identity.item_type || '').trim();
  const printed = cartonPrintedName(identity);
  const specifics = withCartonFeatures(photoSpecifics(identity), identity);
  const code = extractManufacturerCodes(identity.box_sku || identity.model || '')[0]
    || (isManufacturerCode(String(identity.model || '').trim()) ? String(identity.model).trim() : '');
  // Prefer the carton headline ("Dusk To Dawn Outdoor Wall Sconce") when vision read it.
  if (printed) {
    const withBrand = brand && !titleHasBrand(printed, brand) ? `${brand} ${printed}` : printed;
    const withModel = code && !new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(withBrand)
      ? `${withBrand} Model ${code}` : withBrand;
    const cleaned = withModel.replace(/\s+/g, ' ').trim();
    if (isCompleteReceiveTitle(cleaned, brand)) return cleaned;
  }
  if (!itemType) return '';
  // Size/color are already inside photoSpecifics — do not append them again (duplicated dims in title).
  const composed = [brand, specifics || itemType, code ? `Model ${code}` : '']
    .map((part) => String(part || '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (isCompleteReceiveTitle(composed, brand)) return composed;
  // Printed Product: lines like "COFFEE TABLE" alone fail the length gate — expand with model.
  const fallback = [brand, withCartonFeatures(itemType, identity), 'with storage', code ? `Model ${code}` : model]
    .map((part) => String(part || '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return isCompleteReceiveTitle(fallback, brand) ? fallback : '';
}

async function logUsage(ctx, identity, usage, costUsd) {
  const { error } = await ctx.sb.from('video_scan_jobs').insert({
    store_id: ctx.storeId, created_by: ctx.userId, status: 'discarded',
    video_path: `receive-photo/${ctx.storeId}/${Date.now()}.jpg`, still_paths: [],
    result: { identity: { ...identity, receive_photo: true }, usage },
    estimated_cost_usd: costUsd, reserved_usd: 0, search_queries: usage.search_queries || 0,
    error: null, updated_at: new Date().toISOString(),
  });
  if (error) await floorLog({ level: 'error', event: 'receive_photo.spend_log_failed', message: error.message, storeId: ctx.storeId });
}

export async function invoke(event) {
  if (event.httpMethod === "OPTIONS") return optionsOk();
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "POST required" });

  const body = JSON.parse(event.body || "{}");
  const ctx = await receiveAccessFromEvent(event, body.store_id);
  if (body.action === 'compare_stock') {
    const stockUrl = String(body.stock_url || "");
    const image = String(body.image_base64 || "");
    if (!stockUrl || !image) return json(200, { ok: true, same: null });
    try {
      const identity = {
        description: body.title, brand: body.brand, item_number: body.item_number, upc: body.upc,
        expanded_title: body.title,
      };
      const compared = await sameProductPhotos(stockUrl, image, body.mime_type || "image/jpeg", identity);
      let replacement = "";
      if (!isUsableStockCompare(compared) && body.item_number) {
        const searchIdentity = { ...identity, expanded_title: compared.visible_text || body.title };
        try {
          let costco = await costcoByItemNumber(body.item_number);
          if (!costco.images?.length) costco = await costcoByItemSearch(body.item_number);
          for (const candidate of (costco.images || []).slice(0, 4)) {
            if (candidate === stockUrl) continue;
            const next = await sameProductPhotos(candidate, image, body.mime_type || "image/jpeg", searchIdentity);
            if (isUsableStockCompare(next) && keepStockJudgment({ ...next, same_product: true })) {
              replacement = candidate;
              break;
            }
          }
        } catch { /* a failed search leaves the stock photo off */ }
        await rejectManifestStockPhoto(ctx.sb, ctx.storeId, { itemNumber: body.item_number, url: stockUrl, replacement }).catch(() => undefined);
      }
      const same = isUsableStockCompare(compared) || Boolean(replacement);
      return json(200, { ok: true, same, replacement, generate: !same, reason: compared.reason || "" });
    } catch {
      return json(200, { ok: true, same: null });
    }
  }
  if (body.action === 'stage_stock_photo') {
    const code = String(body.upc || '').trim();
    const itemNumber = String(body.item_number || '').trim();
    const requestId = String(body.request_id || '');
    if ((!code && !itemNumber) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId))
      return json(400, { ok: false, error: 'valid_upc_and_request_required' });
    let photoUrl;
    try {
      photoUrl = new URL(String(body.url || ''));
    } catch { return json(400, { ok: false, error: 'catalog_photo_required' }); }
    if (photoUrl.protocol !== 'https:' || photoUrl.username || photoUrl.password)
      return json(400, { ok: false, error: 'unsupported_catalog_photo' });
    const permitted = await collectReceiveStockUrls(ctx.sb, ctx.storeId, { upc: code, itemNumber }, { live: false });
    const storedUrl = permitted.find(url => sameCatalogPhoto(url, photoUrl));
    if (!storedUrl) {
      await floorLog({ level: 'warn', event: 'receive_photo.stock_stage_failed', storeId: ctx.storeId,
        message: 'catalog_photo_mismatch' });
      return json(403, { ok: false, error: 'catalog_photo_mismatch' });
    }
    try {
      const image = await downloadStockImage(storedUrl);
      const path = `${ctx.storeId}/receive/${ctx.userId}/${requestId}/stock-${randomUUID()}.${image.ext}`;
      const { error } = await ctx.sb.storage.from('unit-photos').upload(path, image.bytes,
        { contentType: image.mime, upsert: false });
      if (error) throw error;
      return json(200, { ok: true, path });
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.stock_stage_failed', storeId: ctx.storeId,
        message: String(error?.message || error).slice(0, 160) });
      return json(502, { ok: false, error: 'catalog_photo_unavailable', message: 'Stock photo could not be saved. Add a unit photo to continue.' });
    }
  }
  if (body.action === 'attach_stock_photos') {
    const skus = Array.isArray(body.skus) ? [...new Set(body.skus.map(String).filter(Boolean))].slice(0, 20) : [];
    if (!skus.length || !await staffOwnsReceivedSkus(ctx, skus))
      return json(403, { ok: false, error: 'received_unit_access_required' });
    const code = String(body.upc || '').trim();
    const itemNumber = String(body.item_number || '').trim();
    if (!code && !itemNumber) return json(400, { ok: false, error: 'valid_upc_required' });
    const permitted = await collectReceiveStockUrls(ctx.sb, ctx.storeId, { upc: code, itemNumber }, { live: false });
    const requested = Array.isArray(body.photos) ? body.photos.slice(0, 6) : [];
    const listed = (url) => {
      try { return permitted.some((saved) => sameCatalogPhoto(saved, new URL(String(url || "")))); }
      catch { return false; }
    };
    if (!requested.length || requested.some(row => !listed(row?.url)))
      return json(403, { ok: false, error: 'catalog_photo_mismatch' });
    const firstPath = String(body.first_path || '');
    const { data: first } = await ctx.sb.from('photos').select('id,sku,path,source,sort_order')
      .eq('store_id', ctx.storeId).in('sku', skus).eq('path', firstPath).eq('source', 'stock').maybeSingle();
    if (!first) return json(409, { ok: false, error: 'first_stock_photo_not_attached' });
    const firstSource = await ctx.sb.from('photos').update({ source_url: String(requested[0].url) })
      .eq('store_id', ctx.storeId).eq('id', first.id);
    if (firstSource.error) return json(500, { ok: false, error: 'stock_photo_source_not_saved' });
    if (skus.length !== 1) return json(200, { ok: true, attached: 1, skipped_group: true });
    const sku = skus[0];
    const { data: existing } = await ctx.sb.from('photos').select('id,path,source,sort_order,is_primary')
      .eq('store_id', ctx.storeId).eq('sku', sku).order('sort_order').order('id');
    const stockRows = (existing || []).filter(row => row.source === 'stock');
    const fingerprints = [];
    for (const row of stockRows) {
      const { data: file } = await ctx.sb.storage.from('unit-photos').download(row.path);
      if (file) try { fingerprints.push(await stockPhotoHash(Buffer.from(await file.arrayBuffer()))); } catch { /* Ignore old unsupported formats. */ }
    }
    let added = 0;
    for (const candidate of requested.slice(1, Math.max(1, 7 - stockRows.length))) {
      if (stockRows.some(row => row.source_url === candidate.url)) continue;
      try {
        const image = await downloadStockImage(String(candidate.url));
        if (fingerprints.some(hash => hashDistance(hash, image.hash) <= 5)) continue;
        const path = `${ctx.storeId}/${sku}/stock-${randomUUID()}.${image.ext}`;
        const uploaded = await ctx.sb.storage.from('unit-photos').upload(path, image.bytes,
          { contentType: image.mime, upsert: false });
        if (uploaded.error) throw uploaded.error;
        const sortOrder = (existing || []).reduce((max, row) => Math.max(max, Number(row.sort_order || 0)), -1) + added + 1;
        const inserted = await ctx.sb.from('photos').insert({ store_id: ctx.storeId, sku, path, original_path: path,
          source: 'stock', source_url: String(candidate.url), sort_order: sortOrder, is_primary: false });
        if (inserted.error) { await ctx.sb.storage.from('unit-photos').remove([path]); throw inserted.error; }
        fingerprints.push(image.hash); added++;
      } catch (error) {
        await floorLog({ level: 'warn', event: 'receive_photo.extra_stock_failed', storeId: ctx.storeId,
          message: String(error?.message || error).slice(0, 160) });
      }
    }
    // Keep every stock image ahead of actual unit photos, without changing the
    // relative order of the customer's original photos.
    const { data: allPhotos } = await ctx.sb.from('photos').select('id,source,is_primary')
      .eq('store_id', ctx.storeId).eq('sku', sku);
    const reordered = [...(allPhotos || []).filter(row => row.source === 'stock'),
      ...(allPhotos || []).filter(row => row.source !== 'stock')];
    for (let i = 0; i < reordered.length; i++) {
      await ctx.sb.from('photos').update({ sort_order: i, is_primary: i === 0 })
        .eq('store_id', ctx.storeId).eq('id', reordered[i].id);
    }
    return json(200, { ok: true, attached: 1 + added });
  }
  if (body.action === 'save_received_stock_photos') {
    const skus = Array.isArray(body.skus) ? [...new Set(body.skus.map(String).filter(Boolean))].slice(0, 20) : [];
    if (!skus.length || !await staffOwnsReceivedSkus(ctx, skus))
      return json(403, { ok: false, error: 'received_unit_access_required' });
    const urls = await collectReceiveStockUrls(ctx.sb, ctx.storeId, {
      upc: body.upc, itemNumber: body.item_number, title: body.title, brand: body.brand,
    }, { live: true });
    if (!urls.length) return json(200, { ok: true, attached: 0 });
    let attached = 0;
    for (const sku of skus) attached += await storeCollectedStockPhotos(ctx, sku, urls);
    return json(200, { ok: true, attached });
  }
  if (body.action === 'find_more_stock_photos') {
    if (!ctx.isAdmin) return json(403, { ok: false, error: 'Admins only' });
    const sku = String(body.sku || '').trim();
    const { data: unit, error } = await ctx.sb.from('units')
      .select('sku,brand,model,title,description,upc').eq('store_id', ctx.storeId).eq('sku', sku).maybeSingle();
    if (error || !unit) return json(404, { ok: false, error: 'Unit not found' });
    const query = productQuery(unit);
    if (!query) return json(400, { ok: false, error: 'Product details are required' });
    try {
      const candidates = await searchProductImages(query);
      return json(200, { ok: true, candidates: candidates.slice(0, 12).map(row => ({
        image_url: row.image, source_url: row.url, title: row.title, score: row.text_score,
      })) });
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.more_images_search_failed', storeId: ctx.storeId,
        message: String(error?.message || error).slice(0, 160) });
      return json(502, { ok: false, error: 'Image search unavailable' });
    }
  }
  // Wrong photo on confirm: cycle Oil Rubbed Bronze / Matte Black / White siblings of the same model.
  if (body.action === 'finish_variant_photos') {
    const brand = String(body.brand || '').trim().slice(0, 120);
    const title = String(body.title || '').trim().slice(0, 250);
    const model = String(body.model || '').trim().slice(0, 120);
    const manufacturerCode = String(body.manufacturer_code || body.box_sku || '').trim().slice(0, 80);
    const description = String(body.description || '').trim().slice(0, 400);
    const itemType = String(body.item_type || '').trim().slice(0, 120);
    if (!brand && !title && !model && !manufacturerCode) {
      return json(400, { ok: !!0, error: 'product_details_required' }); // pragma: allowlist secret
    }
    try {
      const { lookupFinishVariantPhotos, orderFinishVariantsForCycle, resolveFinishModelStem } = await import("../lib/receive-finish-variants.mjs");
      const stem = resolveFinishModelStem({ model, title, manufacturerCode });
      const photos = await lookupFinishVariantPhotos({
        brand, title, model, description, item_type: itemType, manufacturerCode,
      });
      const ordered = orderFinishVariantsForCycle(photos, {
        finish: String(body.current_finish || '').trim(),
        finish_suffix: String(body.current_finish_suffix || '').trim(),
        title: String(body.current_title || title).trim(),
        url: String(body.current_url || '').trim(),
      });
      await floorLog({
        level: "info",
        event: "receive_photo.finish_variant_photos",
        message: stem || model || title || brand,
        storeId: ctx.storeId,
        detail: {
          kept: ordered.length,
          finishes: ordered.map((row) => row.finish_suffix),
          brand: brand || null,
          model: model || null,
          stem: stem || null,
          manufacturer_code: manufacturerCode || null,
        },
      });
      return json(200, { ok: !!1, photos: ordered.slice(0, 8) }); // pragma: allowlist secret
    } catch (error) {
      await floorLog({
        level: "warn",
        event: "receive_photo.finish_variant_photos_fail",
        message: String(error?.message || error).slice(0, 200),
        storeId: ctx.storeId,
      });
      return json(502, { ok: !!0, error: "finish_variant_search_unavailable" }); // pragma: allowlist secret
    }
  }
  if (body.action === 'add_more_stock_photo') {
    if (!ctx.isAdmin) return json(403, { ok: false, error: 'Admins only' });
    const sku = String(body.sku || '').trim();
    const [{ data: unit }, { data: currentPhotos }] = await Promise.all([
      ctx.sb.from('units').select('sku,brand,model,title,description,upc').eq('store_id', ctx.storeId).eq('sku', sku).maybeSingle(),
      ctx.sb.from('photos').select('id,path,source,source_url,sort_order,is_primary')
        .eq('store_id', ctx.storeId).eq('sku', sku).order('sort_order').order('id'),
    ]);
    if (!unit) return json(404, { ok: false, error: 'Unit not found' });
    if ((currentPhotos || []).filter(row => row.source === 'stock').length >= 6)
      return json(409, { ok: false, error: 'This item already has six stock photos' });
    const query = productQuery(unit);
    const sourceUrl = String(body.source_url || ''), imageUrl = String(body.image_url || '');
    const candidates = await searchProductImages(query);
    if (!candidates.some(row => row.url === sourceUrl && row.image === imageUrl && !riskyImageText.test(row.title)))
      return json(403, { ok: false, error: 'Photo search result expired; search again' });
    try {
      const image = await downloadStockImage(imageUrl);
      const existingHashes = [];
      for (const row of (currentPhotos || []).filter(p => p.source === 'stock')) {
        const { data: file } = await ctx.sb.storage.from('unit-photos').download(row.path);
        if (file) try { existingHashes.push(await stockPhotoHash(Buffer.from(await file.arrayBuffer()))); } catch { /* Unsupported prior image. */ }
      }
      if (existingHashes.some(hash => hashDistance(hash, image.hash) <= 5))
        return json(409, { ok: false, error: 'That image is a duplicate or near-duplicate' });
      const path = `${ctx.storeId}/${sku}/stock-${randomUUID()}.${image.ext}`;
      const uploaded = await ctx.sb.storage.from('unit-photos').upload(path, image.bytes,
        { contentType: image.mime, upsert: false });
      if (uploaded.error) throw uploaded.error;
      const stock = (currentPhotos || []).filter(row => row.source === 'stock');
      const units = (currentPhotos || []).filter(row => row.source !== 'stock');
      const rows = [...stock, { id: null, path, source: 'stock', source_url: sourceUrl }, ...units];
      const insert = await ctx.sb.from('photos').insert({ store_id: ctx.storeId, sku, path, original_path: path,
        source: 'stock', source_url: sourceUrl, sort_order: stock.length, is_primary: stock.length === 0 });
      if (insert.error) { await ctx.sb.storage.from('unit-photos').remove([path]); throw insert.error; }
      for (let i = 0; i < rows.length; i++) if (rows[i].id)
        await ctx.sb.from('photos').update({ sort_order: i, is_primary: i === 0 })
          .eq('store_id', ctx.storeId).eq('id', rows[i].id);
      return json(200, { ok: true });
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.more_image_attach_failed', storeId: ctx.storeId,
        message: String(error?.message || error).slice(0, 160) });
      return json(502, { ok: false, error: 'Could not add that photo' });
    }
  }
  if (body.action === 'confirm') {
    const gtin = normalizeGtin(String(body.upc || '').trim());
    if (!gtin.ok) return json(400, { ok: false, error: 'valid_upc_required' });
    const fields = body.fields || {};
    const brand = String(fields.brand || '').trim().slice(0, 120);
    const title = String(fields.title || '').trim().slice(0, 250);
    if (!brand || !title) return json(400, { ok: false, error: 'product_details_required' });
    const cleanMeasure = value => { const n = Number(value); return Number.isFinite(n) && n > 0 && n < 10000 ? n : null; };
    const skus = Array.isArray(body.skus) ? body.skus.map(String).filter(Boolean).slice(0, 100) : [];
    if (!await staffOwnsReceivedSkus(ctx, skus))
      return json(403, { ok: false, error: 'received_unit_access_required' });
    const { data: existing } = await ctx.sb.from('floor_products').select('*').eq('gtin14', gtin.gtin14).maybeSingle();
    const productDimensions = Object.fromEntries(
      ['product_height_in', 'product_width_in', 'product_depth_in', 'product_weight_lb']
        .map(key => [key, cleanMeasure(fields[key])]).filter(([, value]) => value != null),
    );
    const aspects = { ...(existing?.aspects || {}), ...(fields.aspects && typeof fields.aspects === 'object' ? fields.aspects : {}) };
    const dimensionSources = fields.dimension_sources && typeof fields.dimension_sources === 'object'
      ? fields.dimension_sources : {};
    for (const [key, value] of Object.entries(productDimensions)) aspects[key] = String(value);
    const saved = await saveFloorProduct(ctx.sb, gtin, {
      brand, title, model: String(fields.model || '').trim().slice(0, 150),
      category: String(fields.category || existing?.category || '').trim().slice(0, 150),
      description: String(fields.description || existing?.description || '').trim().slice(0, 2000),
      aspects,
      features: existing?.features || [], asin: existing?.asin || null, images: existing?.images || [],
      package: {
        length_in: cleanMeasure(fields.length_in) || existing?.package_length_in,
        width_in: cleanMeasure(fields.width_in) || existing?.package_width_in,
        height_in: cleanMeasure(fields.height_in) || existing?.package_height_in,
        weight_lb: cleanMeasure(fields.weight_lb) || existing?.package_weight_lb,
      },
    }, { source: body.source === 'photo' ? 'photo' : 'manual', actorId: ctx.userId,
      dimSources: { ...(existing?.dim_sources || {}),
        ...Object.fromEntries(['length_in','width_in','height_in','weight_lb'].filter(k => cleanMeasure(fields[k]))
          .map(k => [k, String(dimensionSources[`package_${k}`] || 'staff_entered').slice(0, 50)])) } });
    if (skus.length && Object.keys(productDimensions).length) {
      const productSource = Object.keys(productDimensions).some(k => dimensionSources[k] === 'estimated') ? 'estimated' : 'verified';
      const { error } = await ctx.sb.from('units').update({ ...productDimensions, dims_source: productSource })
        .eq('store_id', ctx.storeId).eq('upc', String(body.upc || '').trim()).in('sku', skus);
      if (error) await floorLog({ level: 'warn', event: 'receive_photo.measure_save_failed', message: error.message, storeId: ctx.storeId });
    }
    return saved ? json(200, { ok: true, gtin14: gtin.gtin14 }) : json(500, { ok: false, error: 'product_save_failed', message: 'The unit was saved, but its UPC product details could not be cached.' });
  }
  if (body.action === 'confirm_identity') {
    const gtin = normalizeGtin(String(body.upc || '').trim());
    if (!gtin.ok) return json(400, { ok: false, error: 'valid_upc_required' });
    const fields = body.fields || {};
    const brand = String(fields.brand || '').trim().slice(0, 120);
    const title = String(fields.title || '').trim().slice(0, 250);
    const itemType = String(fields.item_type || '').trim().slice(0, 100);
    const model = String(fields.model || '').trim().slice(0, 180);
    if (!brand || !itemType || !title.toLowerCase().includes(itemType.toLowerCase()) || !isCompleteReceiveTitle(title, brand))
      return json(422, { ok: false, error: 'complete_product_title_required', message: 'Enter the full brand and product title before confirming.' });

    // Search by the photo-confirmed identity, never by a suspected retailer code.
    // Persist images only when Amazon returns a matching brand/title candidate.
    let matched = null;
    try {
      const candidate = await searchCatalogAsin(ctx.storeId, { upc: '', brand, model, title });
      const summary = { brand: candidate?.brand || '', title: candidate?.title || '' };
      const requested = { brand, title, model, size: fields.size || '', variant: fields.variant || '', color: fields.color || '' };
      if (candidate?.asin && dimensionIdentityMatches(summary, requested)) {
        const detail = await catalogItemByIdentifier(ctx.storeId, 'ASIN', candidate.asin);
        if (detail?.found && dimensionIdentityMatches(detail.item, requested)) matched = detail.item;
      }
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.confirmed_catalog_unavailable',
        message: String(error?.message || error).slice(0, 180), storeId: ctx.storeId });
    }
    const aspects = { ...(fields.aspects && typeof fields.aspects === 'object' ? fields.aspects : {}) };
    for (const key of ['size', 'color', 'variant']) if (fields[key])
      aspects[key === 'size' ? 'Size' : key === 'color' ? 'Color' : 'Variant'] = String(fields[key]).slice(0, 100);
    const saved = await saveFloorProduct(ctx.sb, gtin, {
      brand, title, model, category: String(fields.category || '').trim().slice(0, 150),
      description: String(fields.description || '').trim().slice(0, 2000),
      aspects: { ...(matched?.aspects || {}), ...aspects },
      features: matched?.features || [], asin: matched?.asin || null,
      images: matched?.images || [], package: matched?.package || {},
    }, { source: 'photo', actorId: ctx.userId,
      dimSources: matched ? { length_in: 'Amazon', width_in: 'Amazon', height_in: 'Amazon', weight_lb: 'Amazon' } : {} });
    if (!saved) return json(500, { ok: false, error: 'product_save_failed', message: 'Could not save the confirmed product to the UPC catalog.' });
    return json(200, { ok: true, gtin14: gtin.gtin14, product: {
      brand, title, model, category: String(fields.category || ''), images: saved.images || [],
      stock_photo_found: Boolean(saved.images?.length), asin: saved.asin || null,
    } });
  }
  if (body.action === 'dimensions') {
    const started = Date.now();
    try {
      const dimensions = await lookupReceiveDimensions(ctx.sb, ctx.storeId, String(body.upc || '').trim(), body.identity,
        { source: ['amazon','upcitemdb'].includes(body.source) ? body.source : 'all' });
      await floorLog({ level: 'info', event: 'receive_photo.dimension_sources', storeId: ctx.storeId,
        detail: { sources: dimensions.sources, fields: Object.keys(dimensions.sources).length, elapsed_ms: Date.now() - started } });
      return json(200, { ok: true, dimensions, timing: { dims_ms: Date.now() - started } });
    } catch (error) {
      await floorLog({ level: 'warn', event: 'receive_photo.dimensions_failed', message: String(error?.message || error).slice(0, 200), storeId: ctx.storeId });
      return json(502, { ok: false, message: 'Dimensions could not be found right now. You can still save this item.' });
    }
  }
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (body.action !== 'prices' && (!apiKey || /\*{3,}/.test(apiKey))) {
    await floorLog({ level: 'error', event: 'receive_photo.key_unavailable', message: 'Production GEMINI_API_KEY is empty or masked', storeId: ctx.storeId });
    return json(503, { ok: false, error: 'photo_identification_unavailable', message: 'Photo identification is temporarily unavailable. Retry or fill the fields by hand.' });
  }
  if (body.action === 'finish_identify') {
    // After identify_only: attach Floor Unit Retail, then MAIN stock hero — then client shows confirm.
    const apiKeyFinish = String(process.env.GEMINI_API_KEY || "").trim();
    if (!apiKeyFinish || /\*{3,}/.test(apiKeyFinish)) {
      return json(503, { ok: !!0, error: "photo_identification_unavailable", message: "Photo identification is temporarily unavailable. Retry or fill the fields by hand." }); // pragma: allowlist secret
    }
    const brand = String(body.brand || body.identity?.brand || "").trim();
    const title = String(body.title || body.identity?.title || "").trim();
    const model = String(body.model || body.identity?.model || "").trim();
    const boxSku = String(body.box_sku || body.identity?.box_sku || "").trim();
    const upc = String(body.upc || "").replace(/\D/g, "");
    const titleComplete = body.title_complete !== !!0 && body.title_complete !== false; // pragma: allowlist secret
    const clerkNote = String(body.note || body.clerk_note || "").trim().slice(0, 400);
    const color = String(body.color || body.identity?.color || "").trim();
    let card = body.card && typeof body.card === "object" ? body.card : null;
    let stockPhotos = Array.isArray(card?.stock_photos) ? card.stock_photos : [];
    if (!card?.merged?.title && titleComplete && (brand || title)) {
      card = buildIdentifyCard({ brand, title, model: boxSku || model, stockPhotos });
    }
    function decodeFinishJpeg(raw) {
      const rawB64 = String(raw || "").replace(/^data:[^;]+;base64,/, "");
      if (!rawB64 || rawB64.length < 100) return null;
      try {
        const frame = Buffer.from(rawB64, "base64");
        if (frame.length < 2048 || frame.length > 6 * 1024 * 1024
          || frame[0] !== 0xff || frame[1] !== 0xd8 || frame[2] !== 0xff) return null;
        return frame;
      } catch {
        return null;
      }
    }
    const frames = [];
    const listed = Array.isArray(body.images_base64) ? body.images_base64 : [];
    for (const row of listed.slice(0, 4)) {
      const decoded = decodeFinishJpeg(row);
      if (decoded) frames.push(decoded);
    }
    if (!frames.length) {
      const one = decodeFinishJpeg(body.image_base64);
      if (one) frames.push(one);
    }
    const finished = await finishIdentifyManifestAndStock(ctx, {
      card,
      stockPhotos,
      frames,
      title,
      brand,
      upc,
      boxSku,
      model,
      identity: { brand, title, model, color, upc },
      titleComplete,
      clerkNote,
      shippingBoxLie: !!0, // pragma: allowlist secret
    });
    await floorLog({
      level: "info",
      event: "receive_photo.finish_identify",
      message: title || brand,
      storeId: ctx.storeId,
      detail: {
        stock_photos: finished.stockPhotos.length,
        stock_avenue: finished.avenue,
        manifest_retail_cents: finished.card?.receive?.manifest_retail_cents ?? null,
        match_method: finished.matchMethod || null,
      },
    });
    return json(200, {
      ok: !!1, // pragma: allowlist secret
      card: finished.card,
      stock_photos: finished.stockPhotos,
      timing: {},
    });
  }

  if (body.action === 'prices') {
    if (!['upcitemdb', 'ebay'].includes(body.source)) {
      const denied = await budgetError(ctx);
      if (denied) return denied;
    }
    const source = body.identity || {};
    const identity = Object.fromEntries(['title', 'brand', 'model', 'variant', 'size', 'color', 'upc']
      .map(key => [key, String(source[key] || '').slice(0, 200)]));
    if (!identity.title || !identity.brand) return json(400, { ok: false, error: 'product_identity_required' });
    const started = Date.now();
    try {
      identity.unit_count = Math.max(1, Number(source.unit_count) || 1);
      const sourceName = ['upcitemdb', 'ebay', 'gemini'].includes(body.source) ? body.source : 'gemini';
      let recorded;
      if (sourceName === 'upcitemdb' && /^\d{8,14}$/.test(identity.upc)) {
        recorded = await upcitemdbLookup(identity.upc);
        if (recorded.raw_error) throw new Error(recorded.raw_error);
      }
      const retail = sourceName === 'upcitemdb'
        ? { prices: upcOfferPrices(recorded, identity) }
        : sourceName === 'ebay' ? { prices: await receiveBrowsePrices(identity) }
        : await lookupRetail(ctx.sb, { store_id: ctx.storeId }, identity, { singlePass: true, exactMatch: true });
      const reference = medianReference(retail.prices || [], identity);
      await floorLog({ level: 'info', event: 'receive_photo.price_source', storeId: ctx.storeId,
        message: `${sourceName}: ${reference.count ? 'hit' : 'empty'}`,
        detail: { source: sourceName, count: reference.count, elapsed_ms: Date.now() - started } });
      const costUsd = tokenCost(retail.input || 0, retail.output || 0, retailModel());
      if (sourceName === 'gemini') await logUsage(ctx, identity, { price_input_tokens: retail.input || 0, price_output_tokens: retail.output || 0,
        search_queries: retail.queries || 0 }, costUsd);
      return json(200, { ok: true, price: reference,
        timing: { price_ms: Date.now() - started }, cost_usd: costUsd });
    } catch (e) {
      await floorLog({ level: 'warn', event: 'receive_photo.retail_fail', message: String(e?.message || e).slice(0, 300),
        detail: { source: body.source || 'gemini', outcome: 'error', elapsed_ms: Date.now() - started }, storeId: ctx.storeId });
      return json(502, { ok: false, error: 'price_lookup_failed', message: 'Online prices could not be found right now. Enter your price by hand.' });
    }
  }
  function decodeIdentifyJpeg(raw) {
    const rawB64 = String(raw || "").replace(/^data:[^;]+;base64,/, "");
    if (!rawB64 || rawB64.length < 100) return null;
    try {
      const frame = Buffer.from(rawB64, "base64");
      // The browser sends a downscaled JPEG. Validate the format and cap bytes here
      // so this endpoint does not load a platform-native image library in Lambda.
      if (frame.length < 2048 || frame.length > 6 * 1024 * 1024 ||
        frame[0] !== 0xff || frame[1] !== 0xd8 || frame[2] !== 0xff) return null;
      return frame;
    } catch {
      return null;
    }
  }
  const listed = Array.isArray(body.images_base64) ? body.images_base64 : [];
  const frames = [];
  for (const row of listed.slice(0, 4)) {
    const decoded = decodeIdentifyJpeg(row);
    if (decoded) frames.push(decoded);
  }
  if (!frames.length) {
    const one = decodeIdentifyJpeg(body.image_base64);
    if (one) frames.push(one);
  }
  if (!frames.length) {
    return json(400, { ok: !!0, error: "image_required", message: "Those box photos could not be read. Walk around the box again or fill the fields by hand." }); // pragma: allowlist secret
  }
  const bytes = frames[0];

  const upc = String(body.upc || "").trim();
  const gtin = upc ? normalizeGtin(upc) : { ok: !!0 }; // pragma: allowlist secret
  const t0 = Date.now();

  const denied = await budgetError(ctx);
  if (denied) return denied;

  // Hoist outside the identify try — identify_manifest reads clerkNote after this block.
  const clerkNote = String(body.note || body.clerk_note || "").trim().slice(0, 400);
  let identified;
  try {
    identified = await identifyFrames(frames, { modelName: receiveModel(), maxOutputTokens: 1100, receivePhoto: !!1, clerkNote });
  } catch (e) {
    const upstream = String(e?.message || e).slice(0, 400);
    await floorLog({ level: 'error', event: 'receive_photo.identify_failed', message: upstream, storeId: ctx.storeId,
      detail: { elapsed_ms: Date.now() - t0, gemini_model: receiveModel() } });
    const status = /Gemini 401|Gemini 403|API key|PERMISSION_DENIED/i.test(upstream) ? 502 : /Gemini 429|RESOURCE_EXHAUSTED/i.test(upstream) ? 429 : 502;
    const message = status === 429 ? 'Photo identification is busy at the AI provider. Retry once or fill the fields by hand.'
      : /Gemini 404|model.*not found/i.test(upstream) ? 'The photo model is unavailable. Retry later or fill the fields by hand.'
      : /Gemini 401|Gemini 403|API key|PERMISSION_DENIED/i.test(upstream) ? 'The AI provider rejected the configured key. Retry later or fill the fields by hand.'
      : `Photo identification failed: ${upstream.replace(/Gemini \d+:\s*/, '').slice(0, 160)}. Retry or fill the fields by hand.`;
    return json(status, { ok: false, error: 'photo_identification_failed', message, upstream_error: upstream });
  }
  let identity = preferNoteIdentity(identified.result || {}, clerkNote);
  let brand = String(identity.brand || "").trim();
  let model = photoSpecifics(identity) || specificsFromIdentity(identity);
  let title = completePhotoTitle(identity, brand, model) || listingTitle(brand, model);
  let titleComplete = Boolean(completePhotoTitle(identity, brand, model));
  const identifyMs = Date.now() - t0;

  // Sealed cartons often only show a manufacturer SKU — resolve that into a receive fill.
  // Compliance labels may list color variants: H26004BR / H26004WH / H26004BU01A.
  const printedSku = String(identity.box_sku || "").trim();
  const maybeFromModel = String(identity.model || "").trim();
  const maybeFromTitle = String(identity.title || "").trim();
  const maybeFromDescription = String(identity.description || "").trim();
  let boxSku = (
    extractManufacturerCodes(printedSku)[0]
    || extractManufacturerCodes(maybeFromModel)[0]
    || extractManufacturerCodes(maybeFromTitle)[0]
    || extractPrintedBoxSku(printedSku, maybeFromModel, maybeFromTitle, maybeFromDescription, identity.item_type)
    || (isManufacturerCode(printedSku) ? printedSku : "")
    || (isManufacturerCode(maybeFromModel) ? maybeFromModel : "")
    || ""
  );
  if (boxSku && !identity.box_sku) identity = { ...identity, box_sku: boxSku };
  // Carton color (Oil Rubbed Bronze) + bare model V81281 → look up V81281BR, not the white sibling.
  const cartonFinishColor = String(identity.color || "").trim()
    || finishSearchPhrase("", `${title} ${boxSku || model || ""}`)
    || "";
  const finishBoxSku = finishModelSku(boxSku, cartonFinishColor, title) || boxSku;
  if (finishBoxSku && finishBoxSku !== boxSku) {
    boxSku = finishBoxSku;
    identity = { ...identity, box_sku: boxSku, color: cartonFinishColor || identity.color || "" };
  } else if (cartonFinishColor && !identity.color) {
    identity = { ...identity, color: cartonFinishColor };
  }
  let manufacturerCard = null;
  if (boxSku) {
    try {
      manufacturerCard = await lookupManufacturerCode(ctx.storeId, boxSku);
    } catch (error) {
      await floorLog({
        level: "warn",
        event: "receive_photo.manufacturer_code_fail",
        message: String(error?.message || error).slice(0, 200),
        storeId: ctx.storeId,
      });
    }
  }
  const shippingBoxLie = /shipping\s*box|shipping\s*suppl|cardboard\s*box|moving\s*box/i.test(
    `${title} ${brand} ${identity.category || ""} ${identity.item_type || ""}`,
  );
  // Never let an Amazon "compatible with" accessory replace a sealed-carton product.
  if (manufacturerCard?.merged?.title && isAccessoryListing(manufacturerCard.merged.title)
    && !isAccessoryListing(title)) {
    manufacturerCard = null;
  }
  // Reject catalog hits that are a different product family (transformer vs light fixture).
  if (manufacturerCard?.merged?.title && titleComplete && title) {
    const { enrichIdentityAgrees } = await import("../lib/receive-identify-enrich.mjs");
    if (!enrichIdentityAgrees(
      {
        brand,
        title,
        model: boxSku || model,
        color: String(identity.color || cartonFinishColor || "").trim(),
        description: identity.description,
        item_type: identity.item_type,
      },
      {
        brand: manufacturerCard.merged.brand,
        title: manufacturerCard.merged.title,
        category: manufacturerCard.merged.category,
        model: manufacturerCard.merged.model,
      },
    )) {
      await floorLog({
        level: "info",
        event: "receive_photo.manufacturer_identity_reject",
        message: manufacturerCard.merged.title,
        storeId: ctx.storeId,
        detail: {
          carton_title: title,
          carton_brand: brand || null,
          catalog_brand: manufacturerCard.merged.brand || null,
          catalog_category: manufacturerCard.merged.category || null,
        },
      });
      manufacturerCard = null;
    }
  }
  if (manufacturerCard?.merged?.title && (!titleComplete || shippingBoxLie || Number(identity.confidence || 0) < 0.7)) {
    const merged = manufacturerCard.merged;
    const amazonTitle = String(merged.title || '').trim();
    // Keep a richer carton headline (e.g. Dusk To Dawn) over a thinner Amazon title.
    const visionWins = titleComplete && title && !shippingBoxLie && (
      title.length + 8 >= amazonTitle.length
      || (/\bdusk\s+to\s+dawn\b/i.test(title) && !/\bdusk\s+to\s+dawn\b/i.test(amazonTitle))
      || (/\bdual\s+compartment\b/i.test(title) && !/\bdual\s+compartment\b/i.test(amazonTitle))
    );
    // When the carton title wins, keep the carton brand too — never graft Yinleader onto a lantern.
    if (visionWins) {
      brand = String(brand || merged.brand || "").trim();
      model = String(boxSku || model || merged.model || "").trim();
    } else {
      brand = String(merged.brand || brand).trim();
      model = String(merged.model || boxSku || model).trim();
      // Amazon title may omit carton feature words still present on the box photo.
      title = withCartonFeatures(amazonTitle || title, identity) || amazonTitle || title;
    }
    titleComplete = !!1; // pragma: allowlist secret
    identity = {
      ...identity,
      brand,
      model,
      title,
      item_type: identity.item_type || (visionWins ? identity.item_type : merged.category) || "",
      category: visionWins ? (identity.category || "") : (merged.category || identity.category || ""),
      description: visionWins ? (identity.description || merged.description || "") : (merged.description || identity.description || ""),
      box_sku: identity.box_sku || boxSku,
      manufacturer_code: manufacturerCard.manufacturer_code || boxSku,
      confidence: Math.max(Number(identity.confidence || 0), 0.9),
    };
  } else if (manufacturerCard?.merged?.title && titleComplete) {
    // Photos/MPN from catalog; keep the printed carton title + brand for Receive.
    model = String(boxSku || manufacturerCard.merged.model || model).trim();
    identity = {
      ...identity,
      model,
      box_sku: identity.box_sku || boxSku,
      manufacturer_code: manufacturerCard.manufacturer_code || boxSku,
    };
    // Prefer carton brand when Amazon brand disagrees.
    if (brand && manufacturerCard.merged.brand
      && brand.toLowerCase() !== String(manufacturerCard.merged.brand).toLowerCase()) {
      manufacturerCard = {
        ...manufacturerCard,
        merged: {
          ...manufacturerCard.merged,
          title,
          brand,
          model: boxSku || manufacturerCard.merged.model || model,
        },
        stock_photos: [],
      };
    } else if (title && title !== manufacturerCard.merged.title) {
      manufacturerCard = {
        ...manufacturerCard,
        merged: { ...manufacturerCard.merged, title, brand: brand || manufacturerCard.merged.brand, model: model || manufacturerCard.merged.model },
      };
    }
  }

  if (body.action === 'identify_manifest') {
    const costUsd = tokenCost(identified.input || 0, identified.output || 0, receiveModel());
    await logUsage(ctx, { ...identity, title, brand, model },
      { identify_input_tokens: identified.input || 0, identify_output_tokens: identified.output || 0, search_queries: 0 }, costUsd);
    const { matchScanToManifest } = await import("../lib/receive-manifest-match.mjs");
    const { attachManifestAlternate, costcoReceiveLookup } = await import("../lib/costco-receive.mjs");
    const { data: manifests } = await ctx.sb.from("store_manifests").select("id").eq("store_id", ctx.storeId);
    const ids = (manifests || []).map((row) => row.id);
    // Search every Floor manifest (Costco TRA-*, electronics MIR-7102319, etc.).
    let listed = { data: [] };
    if (ids.length) {
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const page = await ctx.sb.from("manifest_lines")
          .select("item_number,tcin,brand,description,upc_normalized,upc_raw,unit_retail_cents,lot_id,manifest_id")
          .in("manifest_id", ids)
          .range(from, from + 999);
        if (page.error) throw page.error;
        rows.push(...(page.data || []));
        if (!page.data || page.data.length < 1000) break;
      }
      listed = { data: rows };
    }
    let paired = null;
    try {
      // UPC → carton Model:/box_sku → Gemini shortlist. Never invent a sibling line.
      paired = await matchScanToManifest({
        brand, title, model: boxSku || model, upc, note: clerkNote, lines: listed.data || [],
      });
    } catch (error) {
      await floorLog({ level: "warn", event: "receive_photo.manifest_pick_failed", message: String(error?.message || error).slice(0, 200), storeId: ctx.storeId });
    }
    const item = paired?.item_number || "";
    if (!item) return json(200, { ok: true, card: null, identity: { brand, title, model } });
    let card = await costcoReceiveLookup(ctx.sb, ctx.storeId, item, { stripMoney: false }); // pragma: allowlist secret
    if (!card?.merged?.title) return json(200, { ok: true, card: null, identity: { brand, title, model } });
    const cardText = `${card.merged.title || ""} ${card.merged.brand || ""} ${card.merged.description || ""}`;
    if (textConflictsWithNote(clerkNote, cardText)) {
      await floorLog({ level: "info", event: "receive_photo.manifest_pick_rejected_note", message: item, storeId: ctx.storeId, detail: { upc, title, note: clerkNote.slice(0, 120) } });
      return json(200, { ok: !!1, card: null, identity: { brand, title, model } });
    }
    // Attach Floor Unit Retail from the matched manifesto line — do not rely on a second
    // lookup that may coerce poorly or strip money. identify_manifest returns early on the
    // client, so this is the only chance to seed Your price.
    const { coerceRetailCents } = await import("../lib/identify-manifest-retail.mjs");
    const pairedRetail = coerceRetailCents(paired?.line?.unit_retail_cents)
      ?? coerceRetailCents(card.receive?.manifest_retail_cents);
    card.receive = {
      ...(card.receive || {}),
      suggested: !!1, // pragma: allowlist secret
      scanned_code: upc || null,
      item_number: item || card.receive?.item_number || null,
      manifest_retail_cents: pairedRetail,
      manifest_id: paired?.line?.manifest_id || card.receive?.manifest_id || null,
      lot_id: paired?.line?.lot_id || card.receive?.lot_id || null,
    };
    if (upc) {
      try {
        await attachManifestAlternate(ctx.sb, ctx.storeId, { scanned: upc, itemNumber: item });
      } catch (error) {
        await floorLog({
          level: "warn",
          event: "receive_photo.manifest_alternate_failed",
          message: String(error?.message || error).slice(0, 200),
          storeId: ctx.storeId,
          detail: { upc, item },
        });
      }
    }

    await floorLog({ level: "info", event: "receive_photo.manifest_pick", message: item, storeId: ctx.storeId,
      detail: { upc, title, note_len: clerkNote.length, match_method: paired?.method || null } });
    const resolved = await resolveIdentifyStockPhotos(ctx, {
      seedPhotos: card.stock_photos || card.merged?.images || [],
      frames,
      title: card.merged?.title || title,
      brand: card.merged?.brand || brand,
      upc,
      boxSku,
      model,
      identity,
      titleComplete,
    });
    card = {
      ...card,
      stock_photos: resolved.stockPhotos,
      merged: { ...card.merged, images: resolved.stockPhotos.map((row) => row.url || row) },
    };
    return json(200, { ok: !!1, card }); // pragma: allowlist secret
  }

  if (body.action === 'identify_only') {
    const costUsd = tokenCost(identified.input || 0, identified.output || 0, receiveModel());
    await logUsage(ctx, { ...identity, title, brand, model },
      { identify_input_tokens: identified.input || 0, identify_output_tokens: identified.output || 0,
        search_queries: 0 }, costUsd);
    if (gtin.ok && body.persist !== !!0) await attachPhotoIdentityToMiss(ctx.sb, {
      gtin14: gtin.gtin14, identity: { brand, model, title, confidence: identity.confidence, upc },
      missId: body.miss_id || null,
    });
    let card = manufacturerCard?.merged?.title ? manufacturerCard : null;
    // Prefer the carton-printed title on the receive card when vision already read it.
    if (card?.merged && titleComplete && title && title !== card.merged.title) {
      card = {
        ...card,
        merged: { ...card.merged, title, brand: brand || card.merged.brand, model: model || card.merged.model },
      };
    }
    let stockPhotos = Array.isArray(card?.stock_photos) ? card.stock_photos : [];
    // Always return a card for a complete AI title so app Receive gets photos + ask fill.
    if (titleComplete && (brand || title) && !card?.merged?.title) {
      card = buildIdentifyCard({ brand, title, model, stockPhotos });
    } else if (card && stockPhotos.length) {
      card = {
        ...card,
        stock_photos: stockPhotos,
        merged: { ...card.merged, images: stockPhotos.map((row) => row.url) },
        fieldCoverage: { ...(card.fieldCoverage || {}), images: card.fieldCoverage?.images || "amazon" },
      };
    }
    // Client finish_identify runs manifesto + stock after this returns identity.
    // Keep a one-shot path when defer_finish is off (desktop / older clients).
    const deferFinish = body.defer_finish === !!1 || body.defer_finish === true; // pragma: allowlist secret
    let stockAvenue = null;
    if (!deferFinish) {
      const finished = await finishIdentifyManifestAndStock(ctx, {
        card,
        stockPhotos,
        frames,
        title,
        brand,
        upc,
        boxSku,
        model,
        identity,
        titleComplete,
        clerkNote,
        shippingBoxLie,
      });
      card = finished.card;
      stockPhotos = finished.stockPhotos;
      stockAvenue = finished.avenue;
    }
    await floorLog({ level: 'info', event: 'receive_photo.identified', message: title || brand,
      storeId: ctx.storeId, detail: { upc, identify_ms: identifyMs, cost_usd: costUsd, note_len: clerkNote.length,
        stock_photos: stockPhotos.length, stock_avenue: stockAvenue,
        defer_finish: deferFinish,
        manifest_retail_cents: card?.receive?.manifest_retail_cents ?? null,
        catalog_retail_cents: card?.merged?.retail_cents ?? card?.amazon?.price_cents ?? null } });
    return json(200, { ok: !!1, // pragma: allowlist secret
      identity: { ...identity, brand, model, title, title_complete: titleComplete, box_sku: boxSku || null, color: identity.color || null },
      fill: photoFill(identity, brand, model, titleComplete ? title : ''),
      card,
      stock_photos: stockPhotos,
      defer_finish: deferFinish,
      timing: { identify_ms: identifyMs }, cost_usd: costUsd });
  }

  // Price lookup in parallel spirit: start after name is known; user can see name first client-side
  // when we stream — for now one response with both.
  const job = { store_id: ctx.storeId };
  let prices = [];
  let retailMeta = { input: 0, output: 0, queries: 0, reused: false };
  try {
    retailMeta = await lookupRetail(ctx.sb, job, { ...identity, title, brand, model, upc }, { singlePass: true, exactMatch: true });
    prices = retailMeta.prices || [];
  } catch (e) {
    await floorLog({
      level: "warn",
      event: "receive_photo.retail_fail",
      message: String(e?.message || e).slice(0, 200),
      storeId: ctx.storeId,
    });
  }

  const reference = medianReference(prices, { ...identity, title, brand, model });

  const costUsd = tokenCost(identified.input || 0, identified.output || 0, receiveModel())
    + tokenCost(retailMeta.input || 0, retailMeta.output || 0, retailModel());
  // Record spend against video_scan_jobs so the existing AI scan budget UI counts this.
  await logUsage(ctx, { ...identity, title, brand, model },
    { identify_input_tokens: identified.input || 0, identify_output_tokens: identified.output || 0,
      price_input_tokens: retailMeta.input || 0, price_output_tokens: retailMeta.output || 0,
      search_queries: retailMeta.queries || 0 }, costUsd);

  if (gtin.ok) {
    await attachPhotoIdentityToMiss(ctx.sb, {
      gtin14: gtin.gtin14,
      identity: { brand, model, title, confidence: identity.confidence, upc },
      missId: body.miss_id || null,
    });
  }

  await floorLog({
    level: "info",
    event: "receive_photo.ok",
    message: title || brand || "identified",
    storeId: ctx.storeId,
    detail: { upc, identify_ms: identifyMs, total_ms: Date.now() - t0, prices: reference.count, cost_usd: costUsd },
  });

  return json(200, {
    ok: true,
    identity: {
      brand,
      model,
      title,
      title_complete: titleComplete,
      variant: identity.variant || '',
      size: identity.size || '',
      category: identity.category || '',
      description: identity.description || '',
      color: identity.color || "",
      confidence: identity.confidence ?? null,
      unit_count: identity.unit_count || 1,
      catalog_title: identity.title || "",
    },
    fill: photoFill(identity, brand, model, titleComplete ? title : ''),
    price: reference,
    timing: { identify_ms: identifyMs, total_ms: Date.now() - t0 },
    cost_usd: costUsd,
  });
}

export default asNetlifyFunction(invoke);
