/**
 * MSRP list + markdown-to-ask math for the annotated price sheet apply.
 * Pure: no network.
 */

const EBAY_RATE = 0.136;
const EBAY_FIXED_CENTS = 40;

/** Gross up handwritten net so buyer pays ~13.6% + 40¢. Ends in .99. */
export function askWithEbayFeePassedThrough(desiredNetCents) {
  const net = Math.round(Number(desiredNetCents) || 0);
  if (!(net > 0)) return 0;
  const raw = Math.ceil((net + EBAY_FIXED_CENTS) / (1 - EBAY_RATE));
  const dollars = Math.floor(raw / 100);
  let ask = dollars * 100 + 99;
  if (ask < raw) ask += 100;
  return Math.max(599, ask);
}

/** First positive MSRP candidate wins. */
export function pickMsrpCents(...candidates) {
  for (const c of candidates) {
    const n = Math.round(Number(c) || 0);
    if (n > 0) return n;
  }
  return null;
}

/** Dollars string for eBay APIs. */
export function centsToEbayAmount(cents) {
  const n = Math.round(Number(cents) || 0);
  if (!(n > 0)) throw new Error("amount must be positive cents");
  return (n / 100).toFixed(2);
}

/**
 * Build one SKU plan: list at MSRP, sale = fee-grossed handwritten ask.
 */
export function planMsrpSaleRow(input) {
  const sku = String(input.sku || "").trim();
  const listingId = String(input.listingId || "").trim();
  const handwrittenCents = Math.round(Number(input.handwrittenCents) || 0);
  const msrpCents = pickMsrpCents(
    input.retailCents,
    input.msrpCents,
    input.siblingMsrpCents,
    input.upcMsrpCents,
    input.currentEbayCents,
  );
  if (!sku || !/^\d+$/.test(listingId)) {
    return { ok: !!0, reason: "missing_sku_or_listing", sku, listingId };
  }
  if (!(handwrittenCents > 0)) {
    return { ok: !!0, reason: "missing_handwritten", sku, listingId };
  }
  if (!(msrpCents > 0)) {
    return { ok: !!0, reason: "missing_msrp", sku, listingId };
  }
  const saleCents = askWithEbayFeePassedThrough(handwrittenCents);
  if (!(saleCents > 0)) {
    return { ok: !!0, reason: "bad_sale", sku, listingId };
  }
  let listCents = msrpCents;
  if (listCents <= saleCents) {
    listCents = saleCents + 1000;
  }
  const amountOffCents = listCents - saleCents;
  const pctOff = Math.round((amountOffCents / listCents) * 1000) / 10;
  return {
    ok: !!1,
    sku,
    listingId,
    handwrittenCents,
    saleCents,
    listCents,
    amountOffCents,
    pctOff,
    saleAmount: centsToEbayAmount(saleCents),
    listAmount: centsToEbayAmount(listCents),
    amountOff: centsToEbayAmount(amountOffCents),
    conditionNote: input.conditionNote || null,
  };
}

/** ISO timestamps for a markdown window (default 45 days, eBay max). */
export function markdownWindow(now = new Date(), days = 45) {
  const start = new Date(now.getTime() + 60_000);
  const end = new Date(start.getTime() + Math.max(1, days) * 24 * 60 * 60 * 1000);
  return {
    startDate: start.toISOString().replace(/\.\d{3}Z$/, "Z"),
    endDate: end.toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

/** Per-listing amount-off cohorts (same dollar off grouped). */
export function markdownAmountOffBodies({ name, description, rows, startDate, endDate, promotionImageUrl }) {
  const byOff = new Map();
  for (const row of rows || []) {
    if (!row?.ok) continue;
    const key = row.amountOff;
    if (!byOff.has(key)) byOff.set(key, []);
    byOff.get(key).push(row.listingId);
  }
  const out = [];
  let i = 0;
  for (const [amountOff, listingIds] of byOff) {
    i += 1;
    out.push({
      name: `${String(name || "Floor MSRP sale").slice(0, 70)} ${i}`.slice(0, 90),
      description: String(description || "MSRP list with sale price").slice(0, 50),
      marketplaceId: "EBAY_US",
      promotionImageUrl: promotionImageUrl || undefined,
      startDate,
      endDate,
      promotionStatus: "SCHEDULED",
      selectedInventoryDiscounts: [
        {
          inventoryCriterion: {
            inventoryCriterionType: "INVENTORY_BY_VALUE",
            listingIds,
          },
          discountBenefit: {
            // Marketing API wants whole dollars for amountOffItem.
            amountOffItem: { currency: "USD", value: String(Math.round(Number(amountOff))) },
          },
        },
      ],
    });
  }
  return out;
}
