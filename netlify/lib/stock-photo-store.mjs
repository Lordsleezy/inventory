/**
 * Download retailer/catalog stock images onto a SKU without touching camera photos.
 * Mirrors receive-photo-identify attach rules: max 6 stock, dedupe by URL + hash,
 * reorder stock-first afterward.
 */
import { randomUUID } from "node:crypto";
import { isSameProductCompare, keepStockJudgment, sameProductPhotos } from "./stock-photo-verify.mjs";

/** Keep a stock URL only when it shows the same product as the saved real photo. */
export async function stockUrlsMatchingRealPhoto(sb, storeId, sku, urls, { compare = sameProductPhotos } = {}) {
  const [{ data: unit }, { data: photos }] = await Promise.all([
    sb.from("units").select("title,brand,model,upc").eq("store_id", storeId).eq("sku", sku).maybeSingle(),
    sb.from("photos").select("path,original_path,source,is_primary,sort_order").eq("store_id", storeId).eq("sku", sku),
  ]);
  const real = (photos || [])
    .filter((photo) => photo.source !== "stock")
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order || 0) - (b.sort_order || 0))[0];
  if (!real) return [];
  const path = real.original_path || real.path;
  const downloaded = await sb.storage.from("unit-photos").download(path);
  if (downloaded.error || !downloaded.data) return [];
  const bytes = Buffer.from(await downloaded.data.arrayBuffer());
  const mime = downloaded.data.type || "image/jpeg";
  const identity = { expanded_title: unit?.title, brand: unit?.brand, item_number: unit?.model, upc: unit?.upc };
  const kept = [];
  for (const url of urls || []) {
    try {
      const compared = await compare(url, bytes.toString("base64"), mime, identity);
      if (!isSameProductCompare(compared)) continue;
      if (!keepStockJudgment({ ...compared, same_product: true, low_quality: false })) continue;
      kept.push(url);
    } catch {
      /* an unchecked stock photo is not attached */
    }
  }
  return kept;
}

const STOCK_IMAGE_HOSTS = [
  "media-amazon.com",
  "ssl-images-amazon.com",
  "images-amazon.com",
  "ebayimg.com",
  "upcitemdb.com",
  "salsify.com",
  "walmartimages.com",
  "target.com",
  "bestbuy.com",
  "homedepot.com",
  "lowes.com",
  "costco.com",
  "costco-static.com",
  "bbystatic.com",
  "thdstatic.com",
  "walmart.com",
  "amazon.com",
  "amazonaws.com",
  "scene7.com",
  "kohls.com",
  "macys.com",
  "wayfair.com",
  "kohler.com",
  "hasbro.com",
  "mattel.com",
  "lg.com",
  "samsung.com",
  "ninja.com",
  "cuisinart.com",
  "jbl.com",
  "harmanaudio.com",
  "soundcore.com",
  "philips.com",
  "braun.com",
  "homedics.com",
  "costco-static.com",
  "gdx-assets.costco.com",
  "scene7.com",
];

const riskyImageText =
  /(?:watermark|collage|infographic|dimension(?:s)?|comparison|price|sticker|coupon|sale|logo|icon|banner|swatch|size.?chart)/i;

export function allowedStockHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return STOCK_IMAGE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export async function stockPhotoHash(bytes) {
  const { default: sharp } = await import("sharp");
  const pixels = await sharp(bytes).rotate().resize(9, 8, { fit: "fill" }).grayscale().raw().toBuffer();
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      hash = (hash << 1n) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return hash;
}

export function hashDistance(a, b) {
  let bits = a ^ b;
  let count = 0;
  while (bits) {
    bits &= bits - 1n;
    count++;
  }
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

async function downloadStockImageAt(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !allowedStockHost(host) ||
    riskyImageText.test(parsed.pathname)
  ) {
    throw new Error("stock_photo_source_or_quality_rejected");
  }
  const response = await fetch(parsed.href, {
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
    headers: { Accept: "image/avif,image/webp,image/png,image/jpeg" },
  });
  if (!allowedStockHost(new URL(response.url || parsed.href).hostname)) {
    throw new Error("stock_photo_source_or_quality_rejected");
  }
  const mime = String(response.headers.get("content-type") || "")
    .split(";")[0]
    .toLowerCase();
  const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" }[mime];
  if (!response.ok || !ext) throw new Error("stock_photo_unavailable");
  const maxBytes = 8 * 1024 * 1024;
  if (Number(response.headers.get("content-length") || 0) > maxBytes) throw new Error("stock_photo_too_large");
  const chunks = [];
  let total = 0;
  if (!response.body) throw new Error("stock_photo_empty");
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("stock_photo_too_large");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, total);
  const { default: sharp } = await import("sharp");
  const info = await sharp(bytes).metadata();
  if (bytes.length < 2048 || Math.max(info.width || 0, info.height || 0) < 160) {
    throw new Error("stock_photo_too_small");
  }
  return { bytes, mime, ext, hash: await stockPhotoHash(bytes) };
}

export async function downloadStockImage(url) {
  const large = amazonLargeUrl(url);
  if (!large) return downloadStockImageAt(url);
  try {
    return await downloadStockImageAt(large);
  } catch {
    return downloadStockImageAt(url);
  }
}

/**
 * Copy already-downloaded stock files from sibling SKUs onto `sku`.
 * Prefer this over re-fetching source_url (often a product page, not an image).
 */
export async function copySiblingStockPhotos(sb, storeId, sku, siblingRows, { maxStock = 6 } = {}) {
  const { data: existing, error } = await sb
    .from("photos")
    .select("id,path,source,source_url,sort_order")
    .eq("store_id", storeId)
    .eq("sku", sku);
  if (error) throw error;
  const stockRows = (existing || []).filter((row) => row.source === "stock");
  const fingerprints = [];
  for (const row of stockRows) {
    const { data: file } = await sb.storage.from("unit-photos").download(row.path);
    if (file) {
      try {
        fingerprints.push(await stockPhotoHash(Buffer.from(await file.arrayBuffer())));
      } catch {
        /* ignore */
      }
    }
  }
  let added = 0;
  const errors = [];
  const knownUrls = new Set(stockRows.map((r) => r.source_url).filter(Boolean));
  for (const sib of siblingRows || []) {
    if (stockRows.length + added >= maxStock) break;
    if (!sib?.path) continue;
    try {
      const { data: file, error: dlErr } = await sb.storage.from("unit-photos").download(sib.path);
      if (dlErr || !file) throw dlErr || new Error("sibling_download_failed");
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length < 2048) continue;
      const hash = await stockPhotoHash(bytes);
      if (fingerprints.some((h) => hashDistance(h, hash) <= 5)) continue;
      const ext = String(sib.path).split(".").pop()?.toLowerCase() || "jpg";
      const mime =
        ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "avif" ? "image/avif" : "image/jpeg";
      const path = `${storeId}/${sku}/stock-${randomUUID()}.${ext}`;
      const uploaded = await sb.storage.from("unit-photos").upload(path, bytes, { contentType: mime, upsert: !!0 });
      if (uploaded.error) throw uploaded.error;
      const sourceUrl = sib.source_url && !knownUrls.has(sib.source_url) ? sib.source_url : `sibling:${sib.sku}:${sib.path}`;
      const sortOrder = (existing || []).reduce((max, row) => Math.max(max, Number(row.sort_order || 0)), -1) + added + 1;
      const inserted = await sb.from("photos").insert({
        store_id: storeId,
        sku,
        path,
        original_path: path,
        source: "stock",
        source_url: sourceUrl,
        sort_order: sortOrder,
        is_primary: !!0,
      });
      if (inserted.error) {
        await sb.storage.from("unit-photos").remove([path]);
        throw inserted.error;
      }
      fingerprints.push(hash);
      knownUrls.add(sourceUrl);
      added++;
    } catch (err) {
      errors.push(String(err?.message || err).slice(0, 120));
    }
  }
  if (!added) return { added: 0, errors };
  const { data: allPhotos } = await sb.from("photos").select("id,source").eq("store_id", storeId).eq("sku", sku);
  const reordered = [
    ...(allPhotos || []).filter((row) => row.source === "stock"),
    ...(allPhotos || []).filter((row) => row.source !== "stock"),
  ];
  for (let i = 0; i < reordered.length; i++) {
    await sb
      .from("photos")
      .update({ sort_order: i, is_primary: i === 0 })
      .eq("store_id", storeId)
      .eq("id", reordered[i].id);
  }
  await sb.from("units").update({ has_stock_photos: !!1, updated_at: new Date().toISOString() }).eq("store_id", storeId).eq("sku", sku);
  return { added, errors };
}

/**
 * Insert stock rows for `urls` onto `sku`. Never deletes camera/receive photos.
 * @returns {{ added: number, errors: string[] }}
 */
export async function storeStockPhotoUrls(sb, storeId, sku, urls, { maxStock = 6, compare } = {}) {
  urls = await stockUrlsMatchingRealPhoto(sb, storeId, sku, urls, compare ? { compare } : {});
  const { data: existing, error } = await sb
    .from("photos")
    .select("id,path,source,source_url,sort_order,is_primary")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .order("sort_order")
    .order("id");
  if (error) throw error;

  const stockRows = (existing || []).filter((row) => row.source === "stock");
  const known = new Set(stockRows.map((row) => row.source_url).filter(Boolean));
  const fingerprints = [];
  for (const row of stockRows) {
    const { data: file } = await sb.storage.from("unit-photos").download(row.path);
    if (file) {
      try {
        fingerprints.push(await stockPhotoHash(Buffer.from(await file.arrayBuffer())));
      } catch {
        /* ignore unsupported older files */
      }
    }
  }

  let added = 0;
  const errors = [];
  for (const raw of urls || []) {
    const url = String(raw || "").trim();
    if (!url || stockRows.length + added >= maxStock || known.has(url)) continue;
    try {
      const image = await downloadStockImage(url);
      if (fingerprints.some((hash) => hashDistance(hash, image.hash) <= 5)) continue;
      const path = `${storeId}/${sku}/stock-${randomUUID()}.${image.ext}`;
      const uploaded = await sb.storage.from("unit-photos").upload(path, image.bytes, {
        contentType: image.mime,
        upsert: !!0,
      });
      if (uploaded.error) throw uploaded.error;
      const sortOrder = (existing || []).reduce((max, row) => Math.max(max, Number(row.sort_order || 0)), -1) + added + 1;
      const inserted = await sb.from("photos").insert({
        store_id: storeId,
        sku,
        path,
        original_path: path,
        source: "stock",
        source_url: url,
        sort_order: sortOrder,
        is_primary: !!0,
      });
      if (inserted.error) {
        await sb.storage.from("unit-photos").remove([path]);
        throw inserted.error;
      }
      fingerprints.push(image.hash);
      known.add(url);
      added++;
    } catch (err) {
      errors.push(String(err?.message || err).slice(0, 120));
    }
  }

  if (!added) return { added: 0, errors };

  const { data: allPhotos } = await sb.from("photos").select("id,source").eq("store_id", storeId).eq("sku", sku);
  const reordered = [
    ...(allPhotos || []).filter((row) => row.source === "stock"),
    ...(allPhotos || []).filter((row) => row.source !== "stock"),
  ];
  for (let i = 0; i < reordered.length; i++) {
    await sb
      .from("photos")
      .update({ sort_order: i, is_primary: i === 0 })
      .eq("store_id", storeId)
      .eq("id", reordered[i].id);
  }
  await sb.from("units").update({ has_stock_photos: !!1, updated_at: new Date().toISOString() }).eq("store_id", storeId).eq("sku", sku);
  return { added, errors };
}
