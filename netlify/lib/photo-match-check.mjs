import { sameProductPhotoBytes, isUsableStockCompare } from "./stock-photo-verify.mjs";

const STOCK = "stock";

export function photoMatchFingerprint(photos) {
  return (photos || [])
    .map((photo) => `${photo.id}:${photo.source || ""}:${photo.path || ""}`)
    .sort()
    .join("|");
}

export function needsPhotoMatch(photos) {
  const rows = photos || [];
  return rows.some((photo) => photo.source === STOCK) && rows.some((photo) => photo.source !== STOCK);
}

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
  const bytes = Buffer.from(await blob.data.arrayBuffer());
  return { bytes, mime: mimeFor(path, blob.data.type) };
}

/** Read the real photo and the stock photo. A mismatch, or a check that has not finished, is not ready to list. */
export async function checkUnitPhotoMatch(sb, storeId, sku, { compare = sameProductPhotoBytes } = {}) {
  const [{ data: unit, error: unitError }, { data: photos, error: photoError }] = await Promise.all([
    sb.from("units").select("sku,title,brand,model,listing_specs").eq("store_id", storeId).eq("sku", sku).single(),
    sb.from("photos").select("id,path,original_path,source,is_primary,sort_order").eq("store_id", storeId).eq("sku", sku),
  ]);
  if (unitError) throw new Error(unitError.message);
  if (photoError) throw new Error(photoError.message);
  const rows = photos || [];
  const fingerprint = photoMatchFingerprint(rows);
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  if (!needsPhotoMatch(rows)) {
    if (specs.photo_match) {
      const next = { ...specs };
      delete next.photo_match;
      const saved = await sb.from("units").update({ listing_specs: next }).eq("store_id", storeId).eq("sku", sku);
      if (saved.error) throw new Error(saved.error.message);
    }
    return { sku, status: "not_applicable" };
  }
  if (specs.photo_match?.fingerprint === fingerprint && specs.photo_match.rule === "usable-v1" && (specs.photo_match.status === "match" || specs.photo_match.status === "mismatch")) {
    return { sku, status: specs.photo_match.status, cached: true };
  }

  const stock = rows.filter((photo) => photo.source === STOCK).sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order || 0) - (b.sort_order || 0))[0];
  const real = rows.filter((photo) => photo.source !== STOCK).sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order || 0) - (b.sort_order || 0));
  const stockFile = await downloadPhoto(sb, stock);
  let matched = null;
  let reason = "Stock photo does not match the real photo";
  for (const photo of real.slice(0, 3)) {
    const realFile = await downloadPhoto(sb, photo);
    const compared = await compare(stockFile.bytes, stockFile.mime, realFile.bytes, realFile.mime, {
      expanded_title: unit.title,
      brand: unit.brand,
      item_number: unit.model,
    });
    if (isUsableStockCompare(compared)) {
      matched = compared;
      break;
    }
    if (compared?.same && compared?.shot && compared.shot !== "product" && compared.shot !== "box_front") {
      reason = "Stock photo is the right product but not a usable main photo";
    } else if (compared?.reason) {
      reason = String(compared.reason).slice(0, 240);
    }
  }
  const status = matched ? "match" : "mismatch";
  const photo_match = {
    status,
    fingerprint,
    rule: "usable-v1",
    reason: matched ? String(matched.reason || "Real photo matches the stock photo").slice(0, 240) : reason,
    checked_at: new Date().toISOString(),
  };
  const saved = await sb.from("units").update({ listing_specs: { ...specs, photo_match } }).eq("store_id", storeId).eq("sku", sku);
  if (saved.error) throw new Error(saved.error.message);
  return { sku, status, reason: photo_match.reason };
}

export async function checkPendingPhotoMatches(sb, { limit = 12, compare } = {}) {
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
        const status = unit.listing_specs?.photo_match?.status;
        const { data: photos } = await sb.from("photos").select("id,source,path").eq("store_id", store.id).eq("sku", unit.sku);
        if (!needsPhotoMatch(photos || [])) continue;
        if ((status === "match" || status === "mismatch") && unit.listing_specs?.photo_match?.rule === "usable-v1" && unit.listing_specs.photo_match.fingerprint === photoMatchFingerprint(photos || [])) continue;
        results.push(await checkUnitPhotoMatch(sb, store.id, unit.sku, { compare }));
      }
      if (units.length < 100) break;
    }
  }
  return results;
}
