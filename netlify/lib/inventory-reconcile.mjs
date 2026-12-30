/**
 * Find inventory that can be sold twice, and sold units that are still listed.
 * Pure shaping lives here so the scheduled function and tests share one definition.
 */

/** Parent DS-00001 or variation DS-00001-Gold2-13. */
function isDropshipSku(sku) {
  return /^DS-\d+(?:-.+)?$/i.test(String(sku || "").trim());
}

/** An empty ActiveList is a failed pull, not proof that every listing ended. */
export function activeListLooksComplete(activeCount, listedCount) {
  const active = Number(activeCount) || 0;
  const listed = Number(listedCount) || 0;
  if (active <= 0) return false;
  if (listed >= 20 && active < listed * 0.5) return false;
  return true;
}

/** Floor says listed on eBay, but the item id is not in ActiveList (ended/sold out). */
export function staleEbayListed({ listings = [], activeItemIds = [] } = {}) {
  const live = new Set((activeItemIds || []).map((id) => String(id)));
  if (!live.size) return [];
  return (listings || [])
    .filter((row) => row?.channel === "ebay" && row?.status === "listed" && row?.listing_id)
    .filter((row) => !isDropshipSku(row.sku))
    .filter((row) => !live.has(String(row.listing_id)))
    .map((row) => ({
      sku: String(row.sku),
      listing_id: String(row.listing_id),
      channel: "ebay",
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku));
}

/**
 * Live eBay rows Floor should mark listed. Sold or zero-qty units stay out,
 * because the reconcile job ends a sold unit that Floor still calls listed.
 */
export function liveEbayListingsToAdopt({ active = [], units = [], listings = [] } = {}) {
  const unitBySku = new Map((units || []).map((unit) => [String(unit.sku), unit]));
  const listingBySku = new Map(
    (listings || [])
      .filter((row) => row?.channel === "ebay" || !row?.channel)
      .map((row) => [String(row.sku), row]),
  );
  const chosen = new Map();
  for (const row of active || []) {
    const sku = String(row?.sku || "").trim();
    const listingId = String(row?.itemId || row?.listing_id || "").trim();
    if (!sku || !listingId || isDropshipSku(sku)) continue;
    const status = String(row?.listingStatus || "Active").toLowerCase();
    if (status && status !== "active") continue;
    const qty = Math.max(0, Number(row?.quantity || 0) - Number(row?.quantitySold || 0));
    const prev = chosen.get(sku);
    if (!prev || qty > prev.qty || (qty === prev.qty && listingId > prev.listing_id)) {
      chosen.set(sku, { sku, listing_id: listingId, qty });
    }
  }
  const adopt = [];
  for (const row of chosen.values()) {
    const unit = unitBySku.get(row.sku);
    if (!unit || unit.state === "sold" || !(Number(unit.qty_on_hand) > 0)) continue;
    const current = listingBySku.get(row.sku);
    if (current?.status === "listed" && String(current.listing_id || "") === row.listing_id) continue;
    adopt.push({ sku: row.sku, listing_id: row.listing_id });
  }
  return adopt.sort((a, b) => a.sku.localeCompare(b.sku));
}

export function reconcileFindings({ units = [], sales = [], orders = [], listings = [] } = {}) {
  const soldSkus = new Set();
  for (const sale of sales) {
    if (!sale?.sku || sale.voided_at) continue;
    if (isDropshipSku(sale.sku)) continue; // DS- never in units / inventory alerts
    soldSkus.add(String(sale.sku));
  }
  for (const order of orders) {
    if (!order?.sku || order.sku === "UNMATCHED") continue;
    if (isDropshipSku(order.sku)) continue;
    if (order.voided || order.status === "canceled" || order.status === "refunded") continue;
    soldSkus.add(String(order.sku));
  }

  const bySku = new Map(units.map((unit) => [String(unit.sku), unit]));
  const soldButAvailable = [];
  for (const sku of soldSkus) {
    const unit = bySku.get(sku);
    // Stocked multi-qty stays available after a partial sale — that is not a double-sell.
    const qty = Number(unit?.qty_on_hand);
    const stockedOk = unit?.is_stocked && Number.isFinite(qty) && qty > 0;
    if (unit && unit.state === "available" && !stockedOk) {
      const sale = sales.find((row) => String(row.sku) === sku && !row.voided_at);
      const order = orders.find((row) => String(row.sku) === sku && row.status !== "canceled" && row.status !== "refunded");
      soldButAvailable.push({
        sku,
        title: unit.title || "",
        floor_state: unit.state,
        channel: sale?.channel || order?.channel || null,
        sold_at: sale?.sold_at || order?.paid_at || null,
        price_cents: sale?.price_cents ?? order?.item_cents ?? null,
      });
    }
  }

  const soldStillListed = [];
  for (const listing of listings) {
    if (listing?.status !== "listed") continue;
    if (isDropshipSku(listing.sku)) continue;
    const unit = bySku.get(String(listing.sku));
    if (!unit || unit.state !== "sold") continue;
    soldStillListed.push({
      sku: String(listing.sku),
      title: unit.title || "",
      floor_state: unit.state,
      channel: listing.channel,
      listing_id: listing.listing_id || null,
    });
  }

  soldButAvailable.sort((a, b) => a.sku.localeCompare(b.sku));
  soldStillListed.sort((a, b) => a.channel.localeCompare(b.channel) || a.sku.localeCompare(b.sku));
  return { soldButAvailable, soldStillListed };
}

export function reconcileAlertText(findings) {
  const lines = ["Floor reconciliation found units that can still be sold twice, or sold units still listed.", ""];
  if (findings.soldButAvailable.length) {
    lines.push("Sold on a channel but still Available in Floor:");
    for (const row of findings.soldButAvailable) {
      lines.push(`- ${row.sku} ${row.title} via ${row.channel || "unknown"} ${row.price_cents != null ? `$${(row.price_cents / 100).toFixed(2)}` : ""}`.trim());
    }
    lines.push("");
  }
  if (findings.soldStillListed.length) {
    lines.push("Marked sold in Floor but a listing row is still live:");
    for (const row of findings.soldStillListed) {
      lines.push(`- ${row.sku} ${row.title} on ${row.channel}${row.listing_id ? ` (${row.listing_id})` : ""}`);
    }
    lines.push("");
  }
  if (findings.staleEbayListed?.length) {
    lines.push("Floor still says eBay-listed, but ActiveList does not have the item (ended / completed):");
    for (const row of findings.staleEbayListed) {
      lines.push(`- ${row.sku} eBay ${row.listing_id}`);
    }
    lines.push("");
  }
  lines.push("eBay listings for sold units are ended by this job when the selling account allows it. Depop and Whatnot have no delist API; an open delist reminder was created for those.");
  return lines.join("\n");
}
