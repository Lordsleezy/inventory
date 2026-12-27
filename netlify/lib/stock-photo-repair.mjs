/**
 * When the saved stock photo is the wrong product, make a studio stock photo
 * from the real unit photo and put that stock photo first.
 */
import { randomUUID } from "node:crypto";
import { isUsableStockCompare, sameProductPhotoBytes } from "./stock-photo-verify.mjs";
import { generateStudioStockPhoto } from "./stock-photo-generate.mjs";
import { photoMatchFingerprint } from "./photo-match-check.mjs";

const STOCK = "stock";

function mimeFor(path, type) {
  const value = String(type || "").split(";")[0].toLowerCase();
  if (/^image\/(jpeg|png|webp|gif)$/.test(value)) return value === "image/jpg" ? "image/jpeg" : value;
  if (/\.png$/i.test(path || "")) return "image/png";
  if (/\.webp$/i.test(path || "")) return "image/webp";
  return "image/jpeg";
}

async function downloadPhoto(sb, photo) {
  const path = photo.original_path || photo.path;
  const blob = await sb.storage.from("unit-photos").download(path);
  if (blob.error || !blob.data) throw new Error(blob.error?.message || "photo_download_failed");
  return { bytes: Buffer.from(await blob.data.arrayBuffer()), mime: mimeFor(path, blob.data.type) };
}

export function generatedStockUrl(sku) {
  return `generated:stock:${sku}`;
}

export async function storeGeneratedStockPhoto(sb, storeId, sku, bytes) {
  const path = `${storeId}/${sku}/stock-${randomUUID()}.jpg`;
  const uploaded = await sb.storage.from("unit-photos").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (uploaded.error) throw new Error(uploaded.error.message);
  const inserted = await sb.from("photos").insert({
    store_id: storeId,
    sku,
    path,
    original_path: path,
    source: STOCK,
    source_url: generatedStockUrl(sku),
    sort_order: 0,
    is_primary: true,
  });
  if (inserted.error) {
    await sb.storage.from("unit-photos").remove([path]);
    throw new Error(inserted.error.message);
  }
  const { data: allPhotos, error } = await sb.from("photos").select("id,path,original_path,source,source_url").eq("store_id", storeId).eq("sku", sku);
  if (error) throw new Error(error.message);
  const generatedRows = (allPhotos || []).filter((row) => row.source === STOCK && row.source_url === generatedStockUrl(sku));
  const generated = generatedRows.filter((row) => row.path === path);
  const staleGenerated = generatedRows.filter((row) => row.path !== path);
  const otherStock = (allPhotos || []).filter((row) => row.source === STOCK && row.source_url !== generatedStockUrl(sku)).concat(staleGenerated);
  const real = (allPhotos || []).filter((row) => row.source !== STOCK);
  if (otherStock.length) {
    const removed = await sb.from("photos").delete().eq("store_id", storeId).in("id", otherStock.map((row) => row.id));
    if (removed.error) throw new Error(removed.error.message);
    // Keep the old storage objects so a replaced stock photo can be recovered.
    // Other units may also share the same catalog image.
  }
  const ordered = [...generated, ...real];
  for (let i = 0; i < ordered.length; i++) {
    const saved = await sb.from("photos").update({ sort_order: i, is_primary: i === 0 }).eq("store_id", storeId).eq("id", ordered[i].id);
    if (saved.error) throw new Error(saved.error.message);
  }
  const flagged = await sb.from("units").update({ has_stock_photos: true, updated_at: new Date().toISOString() }).eq("store_id", storeId).eq("sku", sku);
  if (flagged.error) throw new Error(flagged.error.message);
  return { path };
}

async function recordStockMatch(sb, storeId, sku, reason, generated) {
  const [{ data: unit, error: unitError }, { data: savedPhotos, error }] = await Promise.all([
    sb.from("units").select("listing_specs").eq("store_id", storeId).eq("sku", sku).single(),
    sb.from("photos").select("id,path,source").eq("store_id", storeId).eq("sku", sku),
  ]);
  if (unitError) throw new Error(unitError.message);
  if (error) throw new Error(error.message);
  const specs = unit?.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const photo_match = {
    status: "match",
    fingerprint: photoMatchFingerprint(savedPhotos || []),
    rule: "usable-v1",
    reason,
    checked_at: new Date().toISOString(),
    generated,
  };
  const saved = await sb.from("units").update({ listing_specs: { ...specs, photo_match } }).eq("store_id", storeId).eq("sku", sku);
  if (saved.error) throw new Error(saved.error.message);
}

/**
 * If the stock photo does not match the real photo, generate a matching studio shot.
 * A generated photo is saved only after it matches the real photo.
 */
export async function repairUnitStockPhoto(sb, storeId, sku, {
  compare = sameProductPhotoBytes,
  generate = generateStudioStockPhoto,
  knownMismatch = false,
} = {}) {
  const [{ data: unit, error: unitError }, { data: photos, error: photoError }] = await Promise.all([
    sb.from("units").select("sku,title,brand,model,listing_specs").eq("store_id", storeId).eq("sku", sku).single(),
    sb.from("photos").select("id,path,original_path,source,source_url,is_primary,sort_order").eq("store_id", storeId).eq("sku", sku),
  ]);
  if (unitError) throw new Error(unitError.message);
  if (photoError) throw new Error(photoError.message);
  const rows = photos || [];
  const real = rows.filter((photo) => photo.source !== STOCK).sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order || 0) - (b.sort_order || 0));
  if (!real.length) return { sku, status: "no_real_photo" };
  const stock = rows.filter((photo) => photo.source === STOCK).sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order || 0) - (b.sort_order || 0));
  const identity = { title: unit.title, expanded_title: unit.title, brand: unit.brand, model: unit.model, item_number: unit.model };
  const realFile = await downloadPhoto(sb, real[0]);

  if (stock.length && !knownMismatch) {
    const stockFile = await downloadPhoto(sb, stock[0]);
    const compared = await compare(stockFile.bytes, stockFile.mime, realFile.bytes, realFile.mime, identity);
    if (isUsableStockCompare(compared)) {
      await recordStockMatch(sb, storeId, sku, String(compared?.reason || "Real photo matches the stock photo").slice(0, 240), false);
      return { sku, status: "match" };
    }
  }

  const made = await generate(realFile.bytes, realFile.mime, identity);
  const verified = await compare(made.bytes, made.mime, realFile.bytes, realFile.mime, identity);
  if (!isUsableStockCompare(verified)) {
    return { sku, status: "generated_mismatch", reason: String(verified?.reason || "Generated photo did not match the real photo").slice(0, 240) };
  }
  await storeGeneratedStockPhoto(sb, storeId, sku, made.bytes);
  await recordStockMatch(sb, storeId, sku, "Generated stock photo matches the real photo", true);
  return { sku, status: "generated" };
}

export async function repairPendingStockPhotos(sb, { limit = 2, repair = repairUnitStockPhoto } = {}) {
  const { data: stores, error } = await sb.from("stores").select("id");
  if (error) throw new Error(error.message);
  const results = [];
  for (const store of stores || []) {
    for (let offset = 0; results.length < limit; offset += 100) {
      const { data: units, error: unitError } = await sb
        .from("units")
        .select("sku,listing_specs")
        .eq("store_id", store.id)
        .in("state", ["available", "reserved", "repair"])
        .order("sku")
        .range(offset, offset + 99);
      if (unitError) throw new Error(unitError.message);
      if (!units?.length) break;
      for (const unit of units) {
        if (results.length >= limit) return results;
        const mismatch = unit.listing_specs?.photo_match?.status === "mismatch";
        if (unit.listing_specs?.photo_match?.generated && !mismatch) continue;
        const retryAfter = Date.parse(unit.listing_specs?.stock_photo_repair?.retry_after || "");
        if (retryAfter && retryAfter > Date.now()) continue;
        if (!mismatch) {
          const { data: photos } = await sb.from("photos").select("source").eq("store_id", store.id).eq("sku", unit.sku);
          const rows = photos || [];
          const hasReal = rows.some((photo) => photo.source !== STOCK);
          const hasStock = rows.some((photo) => photo.source === STOCK);
          if (!hasReal || hasStock) continue;
        }
        const result = await repair(sb, store.id, unit.sku, { knownMismatch: mismatch }).catch((err) => ({ sku: unit.sku, status: "error", reason: String(err?.message || err).slice(0, 180) }));
        results.push(result);
        // A failed item must not block every later item on the next run.
        if (result?.status === "error" || result?.status === "generated_mismatch") {
          const { data: latest, error: latestError } = await sb.from("units").select("listing_specs").eq("store_id", store.id).eq("sku", unit.sku).single();
          if (latestError) throw new Error(latestError.message);
          const specs = latest?.listing_specs && typeof latest.listing_specs === "object" ? latest.listing_specs : {};
          const deferred = await sb.from("units").update({
            listing_specs: {
              ...specs,
              stock_photo_repair: {
                status: result.status,
                reason: String(result.reason || "").slice(0, 180),
                retry_after: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
              },
            },
          }).eq("store_id", store.id).eq("sku", unit.sku);
          if (deferred.error) throw new Error(deferred.error.message);
        }
      }
      if (units.length < 100) break;
    }
  }
  return results;
}
