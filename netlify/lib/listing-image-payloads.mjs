const isHttps = value => typeof value === 'string' && /^https:\/\//i.test(value);

/** Actual unit photos first, then catalog stock. Prevents mismatched stock from
 * leading the gallery; still keeps a real unit photo when stock is present. */
export function orderedListingImages(stockUrls, unitUrls, limit = 9) {
  const own = [...new Set((unitUrls || []).filter(isHttps))];
  if (!own.length) throw new Error('actual_unit_photo_required');
  const all = [...new Set([...own, ...(stockUrls || []).filter(isHttps)])];
  const selected = all.slice(0, Math.max(1, Number(limit) || 9));
  if (!selected.some(url => own.includes(url))) selected[0] = own[0];
  return selected;
}

/** @deprecated Prefer cameraFirstRows — kept for scripts that still attach stock. */
export function stockFirstRows(rows) {
  return [...(rows || [])].sort((a, b) => {
    const rank = (row) => row?.source === "stock" ? 0 : 1;
    return rank(a) - rank(b) || Number(a?.sort_order || 0) - Number(b?.sort_order || 0);
  });
}

/** Camera/receive unit photos first, then catalog stock, each group in saved order. */
export function cameraFirstRows(rows) {
  return [...(rows || [])].sort((a, b) => {
    const rank = (row) => (row?.source === "camera" || row?.source === "receive" ? 0 : 1);
    return rank(a) - rank(b) || Number(a?.sort_order || 0) - Number(b?.sort_order || 0);
  });
}

function isGeneratedStock(row) {
  return row?.source === "stock" && String(row?.source_url || "").startsWith("generated:stock:");
}

/** True when the saved check says the stock photo matches. False when it says mismatch. Null when unchecked. */
export function listingStockMatch(status) {
  if (status === "match") return true;
  if (status === "mismatch") return false;
  return null;
}

/** Matching stock leads the listing. A wrong stock photo stays off. An unchecked stock photo stays behind the real photos. */
export function listingPhotoRows(rows, stockMatches) {
  const list = rows || [];
  const generated = list.filter(isGeneratedStock).sort((a, b) => Number(a?.sort_order || 0) - Number(b?.sort_order || 0));
  if (generated.length && stockMatches !== false) {
    const real = cameraFirstRows(list.filter((row) => row?.source !== "stock"));
    return [...generated, ...real];
  }
  if (stockMatches === true) return stockFirstRows(list);
  if (stockMatches === false) return cameraFirstRows(list).filter((row) => row?.source !== "stock");
  return cameraFirstRows(list);
}

export function amazonImageLocatorPatches(urls, marketplaceId) {
  const keys = ['main_product_image_locator', ...Array.from({ length: 8 }, (_, i) => `other_product_image_locator_${i + 1}`)];
  const safe = (urls || []).filter(isHttps).slice(0, keys.length);
  if (!safe.length) throw new Error('https_image_required');
  return keys.map((key, i) => safe[i]
    ? { op: 'replace', path: `/attributes/${key}`, value: [{ media_location: safe[i], marketplace_id: marketplaceId }] }
    : { op: 'delete', path: `/attributes/${key}` });
}

export function tiktokMainImagePayload(uris) {
  return (uris || []).filter(uri => typeof uri === 'string' && uri.trim()).slice(0, 9).map(uri => ({ uri }));
}
