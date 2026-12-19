/** eBay price, shipping mode, and payout-fee math. Pure: no network. */
import { aspectAllowsCustom } from "./ebay-aspects.mjs";

export function roundUpEnding(cents, ending = 99) {
  const amount = Math.max(0, Number(cents) || 0);
  const end = Math.min(99, Math.max(0, Math.round(Number(ending) || 0)));
  const dollars = Math.floor(amount / 100);
  let candidate = dollars * 100 + end;
  if (candidate + 1e-9 < amount) candidate = (dollars + 1) * 100 + end;
  return candidate;
}

/**
 * Hard store rule: live ask under $30 is always buyer-pays shipping.
 * Free shipping is only allowed at $30.00 and above (label baked into ask).
 */
export const MIN_FREE_SHIP_ASK_CENTS = 3000;

export function allowsFreeShipping(askCents) {
  return Number(askCents) >= MIN_FREE_SHIP_ASK_CENTS;
}

export function shippingModeForLabel(labelCents, cutoffCents) {
  if (!(Number(labelCents) >= 0)) return null;
  return Number(labelCents) <= Number(cutoffCents) ? "free" : "calculated";
}

/**
 * Under $30: always buyer-pays.
 * $30+: always free shipping (label baked into ask). Label cutoff no longer
 * keeps expensive packages on calculated once the ask clears $30.
 */
export function shippingModeForAskAndLabel(askCents, labelCents, cutoffCents) {
  if (!allowsFreeShipping(askCents)) return "calculated";
  return "free";
}

/**
 * Free shipping: (floor + label + buffer) / (1 - fee) + per-order fee, then round up to the ending.
 * Calculated: floor / (1 - fee) + per-order fee, same rounding. Label is not in the price.
 */
export function priceQuotes(floorCents, labelCents, settings) {
  if (labelCents == null || !(Number(labelCents) >= 0) || !(Number(floorCents) > 0)) return null;
  const common = {
    floorCents,
    labelCents,
    bufferCents: settings.bufferCents,
    feePct: settings.feePct,
    perOrderCents: settings.perOrderCents,
    ending: settings.ending,
  };
  return {
    free: ebayPriceCents({ ...common, mode: "free" }),
    calculated: ebayPriceCents({ ...common, mode: "calculated" }),
  };
}

export function ebayPriceCents({ floorCents, labelCents = 0, bufferCents = 0, mode, feePct, perOrderCents = 0, ending = 99 }) {
  const fee = Number(feePct) / 100;
  if (!(fee >= 0 && fee < 1)) throw new Error("eBay fee percent must be between 0 and 100.");
  const floor = Math.max(0, Math.round(Number(floorCents) || 0));
  const label = Math.max(0, Math.round(Number(labelCents) || 0));
  const buffer = Math.max(0, Math.round(Number(bufferCents) || 0));
  const base = mode === "free" ? floor + label + buffer : floor;
  const raw = base / (1 - fee) + Math.max(0, Number(perOrderCents) || 0);
  return roundUpEnding(raw, ending);
}

export function ebayFeeCents(itemCents, feePct, perOrderCents = 0) {
  const item = Math.max(0, Math.round(Number(itemCents) || 0));
  return Math.round(item * (Number(feePct) / 100)) + Math.max(0, Math.round(Number(perOrderCents) || 0));
}

function toCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Item price for the Floor sale. Buyer-paid shipping stays out of the item price. */
export function ebayOrderAmounts(order) {
  const line = order?.lineItems?.[0] || {};
  const item =
    line.lineItemCost?.value ??
    order?.pricingSummary?.priceSubtotal?.value ??
    line.total?.value ??
    order?.pricingSummary?.total?.value;
  const ship = order?.pricingSummary?.deliveryCost?.value ?? 0;
  return { itemCents: toCents(item), shipCents: toCents(ship) };
}

/** Fill blank buyer / ship-to fields on an eBay order that was saved from a thin payload. */
export function ebayBuyerFillPatch(row, order) {
  const ship = ebayShipTo(order);
  const username = String(order?.buyer?.username || "").trim();
  const orderId = String(order?.orderId || row?.order_no || "").trim();
  const title = String(order?.lineItems?.[0]?.title || "").trim();
  const patch = {};
  if (!String(row?.buyer_name || "").trim()) {
    const name = String(ship.name || username || "").trim();
    if (name) patch.buyer_name = name;
  }
  if (!String(row?.buyer_email || "").trim() && ship.email) patch.buyer_email = ship.email;
  if (!String(row?.buyer_phone || "").trim() && ship.phone) patch.buyer_phone = ship.phone;
  if (!String(row?.ship_line1 || "").trim() && ship.line1) {
    patch.ship_line1 = ship.line1;
    patch.ship_line2 = ship.line2 || null;
    patch.ship_city = ship.city || null;
    patch.ship_region = ship.region || null;
    patch.ship_postal = ship.postal || null;
  }
  const fallbackTitle = orderId ? `eBay order ${orderId}` : "";
  if (title && (!String(row?.marketplace_title || "").trim() || row.marketplace_title === fallbackTitle)) {
    patch.marketplace_title = title.slice(0, 250);
  }
  return patch;
}

export function ebayShipTo(order) {
  const step = order?.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo;
  const buyer = order?.buyer?.buyerRegistrationAddress;
  const who = step || buyer || {};
  const addr = who.contactAddress || who;
  return {
    name: who.fullName || who.name || order?.buyer?.username || "",
    email: who.email || order?.buyer?.email || "",
    phone: who.primaryPhone?.phoneNumber || who.phone || "",
    line1: addr.addressLine1 || "",
    line2: addr.addressLine2 || "",
    city: addr.city || "",
    region: addr.stateOrProvince || "",
    postal: addr.postalCode || "",
  };
}

/** True when the eBay order is local pickup (pickup step / pickup instruction, no ship-to). */
export function ebayOrderIsLocalPickup(order) {
  const steps = order?.fulfillmentStartInstructions || [];
  if (!steps.length) return false;
  for (const step of steps) {
    const type = String(step?.fulfillmentInstructionsType || "").toUpperCase();
    const service = String(step?.shippingStep?.shippingServiceCode || "");
    // Ship + pickup policies offer a $0 "Pickup" service. Buyer choice is that code.
    if (/^pickup$/i.test(service)) return true;
    if (/PICK.?UP|PREPARE_FOR_PICKUP|SELLER_DEFINED_PICKUP/i.test(type)) return true;
    if (step?.pickupStep) return true;
    if (step?.shippingStep && !step?.pickupStep) return false;
  }
  const hasShip = steps.some((s) => s?.shippingStep);
  const hasPickup = steps.some((s) => s?.pickupStep);
  if (hasPickup && !hasShip) return true;
  return false;
}

/** East-coast quote address for a ZIP. City is only so Shippo will rate the ZIP. */
export function farZoneAddress(zip) {
  const z = String(zip || "10001").replace(/\D/g, "").slice(0, 5).padStart(5, "0");
  const places = [
    [/^02/, "Boston", "MA"],
    [/^19/, "Philadelphia", "PA"],
    [/^20/, "Washington", "DC"],
    [/^30/, "Atlanta", "GA"],
    [/^33/, "Miami", "FL"],
  ];
  const hit = places.find(([re]) => re.test(z));
  const city = hit ? hit[1] : "New York";
  const region = hit ? hit[2] : "NY";
  return { name: "Rate quote", line1: "100 Main St", city, region, postal: z, phone: "2125550100", email: "" };
}

/** Weight/dim estimate when Shippo is down. Used only to choose free vs calculated and to bake a label. */
export function fallbackLabelCents(pkg) {
  const lb = Number(pkg?.weight_lb);
  const l = Number(pkg?.length_in);
  const w = Number(pkg?.width_in);
  const h = Number(pkg?.height_in);
  if (!(lb > 0) || !(l > 0) || !(w > 0) || !(h > 0)) return null;
  const dim = (l * w * h) / 139;
  const billed = Math.max(lb, dim);
  if (billed <= 1) return 900;
  if (billed <= 3) return 1200;
  if (billed <= 5) return 1500;
  if (billed <= 10) return 2200;
  if (billed <= 20) return 3500;
  if (billed <= 40) return 5500;
  return 8000;
}

import { ebayIdentifiers } from "./ebay-product.mjs";

export function draftReadiness(draft) {
  const items = [];
  const need = (ok, label) => items.push({ ok: Boolean(ok), label });
  const photos = Array.isArray(draft?.photo_paths) ? draft.photo_paths.filter(Boolean) : [];
  const box = draft?.box || {};
  const boxOk = [box.length_in, box.width_in, box.height_in, box.weight_lb].every((n) => Number(n) > 0);
  need(photos.length > 0, "At least one photo");
  const title = String(draft?.title || "");
  need(title.trim().length > 0 && title.length <= 80, "Title, 80 characters or less");
  need(String(draft?.description || "").trim(), "Description");
  need(draft?.category_id, "eBay category");
  need(draft?.condition_not_supported || draft?.condition_id, draft?.condition_not_supported ? "This category does not use a condition field" : "Condition this category allows");
  need(boxOk, boxOk ? "Box size and weight" : "Needs box size");
  need(Number(draft?.price_cents) > 0, "eBay price");
  need(draft?.shipping_mode === "free" || draft?.shipping_mode === "calculated", "Shipping mode");
  const identifiers = ebayIdentifiers({ brand: draft?.unit_brand, model: draft?.unit_model, upc: draft?.unit_upc }, draft?.aspects);
  need(identifiers.validBrand, "Brand needed");
  need(Boolean(identifiers.mpn), "MPN or Does not apply");
  need(!identifiers.upcIssue, identifiers.upcIssue
    ? `UPC from the scan looks wrong (${identifiers.upcIssue}); check the barcode or leave blank`
    : "UPC valid or blank");
  const defs = Array.isArray(draft?.aspect_defs) ? draft.aspect_defs : [];
  if (!draft?.category_id) need(false, "eBay item specifics");
  else if (!defs.length) need(false, "eBay item specifics loaded");
  else {
    const aspects = draft?.aspects || {};
    for (const def of defs.filter((d) => d.required)) {
      const identifier = { brand: identifiers.brand, mpn: identifiers.mpn, upc: identifiers.upc || "Does not apply" }[String(def.name).toLowerCase()];
      const value = String(aspects[def.name] || identifier || "").trim();
      const allowed = Array.isArray(def.allowed) ? def.allowed : [];
      const known = aspectAllowsCustom(def) || !allowed.length || allowed.includes(value);
      need(value && known, `Required: ${def.name}`);
    }
  }
  return { ready: items.every((item) => item.ok), items };
}
